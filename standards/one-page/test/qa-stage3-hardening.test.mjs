import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { shellFiles } from '../qa-shell/shell-files.mjs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { skipWithoutPlaywright } from './helpers/env.mjs';

function makeProductHtml(lang) {
  const pcSections = [1, 2, 3, 4, 5].map((i) =>
    `<section id="sec-${i}" data-screen="${i}"${i === 1 ? ' class="is-current"' : ''} style="height:100vh;padding:24px"><h1 id="title-${i}">${lang} 第 ${i} 屏</h1><button id="cta-${i}" type="button">操作 ${i}</button></section>`
  ).join('');
  return `<!doctype html><html lang="${lang}" data-data-state="ready"><head><style>[hidden],[data-screen]:not(.is-current){display:none}</style></head><body style="margin:0;background:#0e131c;color:#e6eaf0">
<div data-device="pc">${pcSections}</div>
<div data-device="mobile" hidden><section id="mob-1" data-screen="1" class="is-current" style="height:100vh;padding:24px"><h1 id="mtitle-1">${lang} Mobile 第 1 屏</h1></section></div>
<script>
window.OnePageConfig = { actions: {} };
const activeList = () => {
  const dev = document.querySelector('[data-device]:not([hidden])');
  return [...(dev?.querySelectorAll('[data-screen]:not([hidden])') ?? [])];
};
function syncDevice() {
  const mobile = window.matchMedia('(max-width: 1024px)').matches;
  document.querySelector('[data-device="pc"]').hidden = mobile;
  document.querySelector('[data-device="mobile"]').hidden = !mobile;
}
window.addEventListener('resize', syncDevice);
syncDevice();
document.body.addEventListener('keydown', (e) => {
  if (e.key !== 'PageDown' && e.key !== 'PageUp') return;
  const items = activeList();
  const idx = items.findIndex((n) => n.classList.contains('is-current'));
  const next = e.key === 'PageDown' ? Math.min(items.length - 1, idx + 1) : Math.max(0, idx - 1);
  if (next === idx) return;
  items.forEach((n, i) => n.classList.toggle('is-current', i === next));
});
</script></body></html>`;
}

function makeConfig({ commentApi = null } = {}) {
  const nodes = [];
  const cases = [];
  for (let i = 1; i <= 5; i += 1) {
    nodes.push({ domId: 'sec-' + i, role: 'sec', end: 'pc', nodeId: 'm-' + i, module: 'm-' + i });
    nodes.push({ domId: 'title-' + i, role: 'text', end: 'pc', nodeId: 'm-' + i, module: 'm-' + i });
    nodes.push({ domId: 'cta-' + i, role: 'btn', end: 'pc', nodeId: 'm-' + i, module: 'm-' + i });
    cases.push({ caseId: 'case-' + i, screen: 'sec-' + i, selectedTabs: [] });
  }
  nodes.push({ domId: 'mob-1', role: 'sec', end: 'mobile', nodeId: 'm-1', module: 'm-1' });
  nodes.push({ domId: 'mtitle-1', role: 'text', end: 'mobile', nodeId: 'm-1', module: 'm-1' });
  cases.push({ caseId: 'case-m1', screen: 'mob-1', selectedTabs: [] });
  return {
    entry: 'zh-CN.html',
    language: 'zh-CN',
    languages: ['zh-CN', 'en-US'],
    guide: {},
    fingerprint: 'stage3-hardening-test',
    base: 'demo',
    ...(commentApi ? { commentApi, commentPageId: 'stage3-shared-page', siteRound: 1 } : {}),
    nodes,
    states: [
      { id: 'real', label: '真实配置' },
      { id: 'empty-list', label: '空列表' },
    ],
    cases,
    dataContract: {
      fields: [{ path: 'hero.title', tokens: ['hero', 'title'], kind: 'text', types: ['string'] }],
      links: [],
    },
  };
}

async function startFixtureServer(options = {}) {
  const state = {
    failConfig: Boolean(options.failConfig),
    failLang: options.failLang ?? null,
    commentMode: options.commentMode ?? 'ok',
    holdPost: null,
    savedComments: [],
  };
  const files = shellFiles({ remote: false, entry: 'zh-CN.html' });
  const config = makeConfig({ commentApi: options.commentApi });
  const mime = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.mjs': 'application/javascript; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml' };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/qa-preview/' || url.pathname === '/qa-preview/index.html') {
      res.writeHead(200, { 'Content-Type': mime['.html'] }); return res.end(files.get('index.html'));
    }
    if (url.pathname === '/qa-preview/config.json') {
      if (state.failConfig) { res.writeHead(503, { 'Content-Type': 'text/plain' }); return res.end('Service Unavailable'); }
      res.writeHead(200, { 'Content-Type': mime['.json'] }); return res.end(JSON.stringify(config));
    }
    if (url.pathname === '/api/comments') {
      if (req.method === 'GET') {
        if (state.commentMode === '503') { res.writeHead(503, { 'Content-Type': mime['.json'] }); return res.end(JSON.stringify({ durable: false })); }
        if (state.commentMode === '401') { res.writeHead(401, { 'Content-Type': mime['.json'] }); return res.end(JSON.stringify({ error: 'unauthorized' })); }
        res.writeHead(200, { 'Content-Type': mime['.json'] });
        return res.end(JSON.stringify({ durable: true, pollIntervalMs: 60000, comments: state.savedComments }));
      }
      if (req.method === 'POST') {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (state.holdPost) await state.holdPost;
        if (state.commentMode === '401') { res.writeHead(401, { 'Content-Type': mime['.json'] }); return res.end(JSON.stringify({ error: 'unauthorized' })); }
        if (state.commentMode === '503') { res.writeHead(503, { 'Content-Type': mime['.json'] }); return res.end(JSON.stringify({ durable: false })); }
        const now = Date.now();
        const stored = {
          commentId: body.id,
          text: body.body,
          lang: body.context?.lang || 'zh-CN',
          end: body.context?.region || 'pc',
          screen: body.context?.composition || 'sec-1',
          location: body.meta?.location ?? null,
          resolved: Boolean(body.resolved),
          replies: body.replies ?? [],
          createdAt: now,
          updatedAt: now,
        };
        const idx = state.savedComments.findIndex((c) => c.commentId === stored.commentId);
        if (idx >= 0) state.savedComments[idx] = stored;
        else state.savedComments.push(stored);
        res.writeHead(200, { 'Content-Type': mime['.json'] });
        return res.end(JSON.stringify({ durable: true, comment: stored }));
      }
    }
    if (url.pathname.startsWith('/qa-preview/')) {
      const name = url.pathname.slice('/qa-preview/'.length);
      const body = files.get(name);
      if (!body) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'Content-Type': mime[path.extname(name)] || 'application/octet-stream' });
      return res.end(body);
    }
    if (url.pathname.endsWith('/data.json')) {
      res.writeHead(200, { 'Content-Type': mime['.json'] });
      return res.end(JSON.stringify({ hero: { title: '初始标题' } }));
    }
    if (url.pathname.startsWith('/product/')) {
      const lang = url.pathname.split('/').at(-1).replace(/\.html$/, '');
      if (state.failLang && lang === state.failLang) {
        res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end('<!doctype html><html><body>500 error</body></html>');
      }
      res.writeHead(200, { 'Content-Type': mime['.html'] });
      return res.end(makeProductHtml(lang));
    }
    res.writeHead(404); res.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, state, url: `http://127.0.0.1:${server.address().port}/qa-preview/` };
}

test('阶段 3 Chromium：启动 503 与 file:// 锁定顶栏不暴露无响应控件，语言失败禁用与重试恢复', { skip: skipWithoutPlaywright() }, async () => {
  const { browser } = await launchChromium();
  const failSrv = await startFixtureServer({ failConfig: true });
  const langSrv = await startFixtureServer({ failLang: 'en-US' });
  try {
    // 1. config.json 503：顶栏保持 inert、#portrait 非 aria-pressed="true"
    const pFail = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await pFail.goto(failSrv.url);
    await pFail.waitForTimeout(150);
    const failState = await pFail.evaluate(() => ({
      barInert: document.querySelector('.bar')?.hasAttribute('inert'),
      portraitPressed: document.getElementById('portrait')?.getAttribute('aria-pressed'),
      status: document.getElementById('status')?.textContent,
    }));
    assert.equal(failState.barInert, true);
    assert.equal(failState.portraitPressed, 'false');
    assert.match(failState.status, /503|预览配置不可用/);
    await pFail.close();

    // 2. file:// 直接打开：顶栏保持 inert 且给出不支持 file:// 提示
    const pFile = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await pFile.goto(pathToFileURL(path.resolve('qa-shell/index.html')).href);
    await pFile.waitForTimeout(100);
    const fileState = await pFile.evaluate(() => ({
      barInert: document.querySelector('.bar')?.hasAttribute('inert'),
      status: document.getElementById('status')?.textContent,
    }));
    assert.equal(fileState.barInert, true);
    assert.match(fileState.status, /file:\/\//);
    await pFile.close();

    // 3. 语言加载失败禁用工具控件 + 点击重试恢复
    const pLang = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await pLang.goto(langSrv.url);
    await pLang.locator('#product[data-locale-state=ready]').waitFor();
    assert.equal(await pLang.evaluate(() => document.querySelector('.bar')?.hasAttribute('inert')), false);

    await pLang.locator('#languages').selectOption('en-US');
    await pLang.locator('#product[data-locale-state=error]').waitFor({ state: 'attached' });
    const errControls = await pLang.evaluate(() => ({
      retryHidden: document.getElementById('retry-language').hidden,
      retryDisabled: document.getElementById('retry-language').disabled,
      locateDisabled: document.getElementById('locate').disabled,
      tileDisabled: document.getElementById('tile').disabled,
      shareDisabled: document.getElementById('share').disabled,
      fitDisabled: document.getElementById('fit').disabled,
      visualDisabled: document.getElementById('visual-edit').disabled,
      debugDisabled: document.getElementById('debug-data').disabled,
      screenDisabled: document.getElementById('screen-trigger').disabled,
    }));
    assert.deepEqual(errControls, {
      retryHidden: false,
      retryDisabled: false,
      locateDisabled: true,
      tileDisabled: true,
      shareDisabled: true,
      fitDisabled: true,
      visualDisabled: true,
      debugDisabled: true,
      screenDisabled: true,
    });

    langSrv.state.failLang = null;
    await pLang.locator('#retry-language').click();
    await pLang.locator('#product[data-locale-state=ready]').waitFor();
    assert.equal(await pLang.locator('#retry-language').isHidden(), true);
    assert.equal(await pLang.locator('#share').isDisabled(), false);
    assert.equal(await pLang.locator('#screen-trigger').isDisabled(), false);
    await pLang.close();
  } finally {
    await browser.close();
    await new Promise((r) => failSrv.server.close(r));
    await new Promise((r) => langSrv.server.close(r));
  }
});

test('阶段 3 Chromium：Alt+方向键作用域、listbox ARIA、模式互斥、逐层 Escape 与收起抽屉焦点隔离', { skip: skipWithoutPlaywright() }, async () => {
  const { browser } = await launchChromium();
  const srv = await startFixtureServer();
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(srv.url);
    await page.locator('#product[data-locale-state=ready]').waitFor();

    // 1. listbox / option / aria-selected 核对
    const ariaCheck = await page.evaluate(() => {
      const box = document.getElementById('screens');
      const opts = [...box.querySelectorAll('button')];
      return {
        role: box.getAttribute('role'),
        optRoles: opts.map((b) => b.getAttribute('role')),
        selected: opts.map((b) => b.getAttribute('aria-selected')),
      };
    });
    assert.equal(ariaCheck.role, 'listbox');
    assert.deepEqual(ariaCheck.optRoles, ['option', 'option', 'option', 'option', 'option']);
    assert.deepEqual(ariaCheck.selected, ['true', 'false', 'false', 'false', 'false']);

    // 2. Alt+ArrowRight 在 body、输入框、评论框、调试面板内不得拦截或切屏
    const preventedOutside = await page.evaluate(() => {
      const targets = [
        document.body,
        document.getElementById('viewport-width'),
        document.getElementById('comment'),
      ];
      return targets.map((el) => {
        const ev = new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, bubbles: true, cancelable: true });
        el.dispatchEvent(ev);
        return ev.defaultPrevented;
      });
    });
    assert.deepEqual(preventedOutside, [false, false, false]);
    assert.equal(await page.locator('#screen-readout').textContent(), '第 1 屏 / 共 5 屏');

    // isComposing 时即使在 .screen-stepper 内也不得触发切屏
    const preventedComposing = await page.evaluate(() => {
      const trigger = document.getElementById('screen-trigger');
      trigger.focus();
      const ev = new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, isComposing: true, bubbles: true, cancelable: true });
      trigger.dispatchEvent(ev);
      return ev.defaultPrevented;
    });
    assert.equal(preventedComposing, false);
    assert.equal(await page.locator('#screen-readout').textContent(), '第 1 屏 / 共 5 屏');

    // 焦点位于 .screen-stepper 内时 Alt+ArrowRight 连续切屏并保留焦点在选择器内
    await page.locator('#screen-trigger').focus();
    await page.keyboard.press('Alt+ArrowRight');
    await page.waitForFunction(() => document.getElementById('screen-readout')?.textContent === '第 2 屏 / 共 5 屏');
    await page.keyboard.press('Alt+ArrowRight');
    await page.waitForFunction(() => document.getElementById('screen-readout')?.textContent === '第 3 屏 / 共 5 屏');
    assert.equal(await page.evaluate(() => Boolean(document.activeElement?.closest('.screen-stepper'))), true);

    // 3. 模式互斥：画布直编 <-> 评论选区 <-> 数据调试
    await page.locator('#more-trigger').click();
    await page.locator('#visual-edit').click();
    assert.equal(await page.locator('#visual-edit').getAttribute('aria-pressed'), 'true');
    await page.locator('#locate').click();
    assert.equal(await page.locator('#visual-edit').getAttribute('aria-pressed'), 'false');
    assert.equal(await page.locator('#locate').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('#picking-banner').isVisible(), true);

    await page.locator('#exit-picking').click();
    assert.equal(await page.locator('#locate').getAttribute('aria-pressed'), 'false');
    assert.equal(await page.locator('#picking-banner').isHidden(), true);

    await page.locator('#more-trigger').click();
    await page.locator('#debug-data').click();
    assert.equal(await page.locator('#debug-panel').getAttribute('aria-hidden'), 'false');
    assert.equal(await page.evaluate(() => document.getElementById('debug-panel').inert), false);
    await page.locator('#locate').click();
    assert.equal(await page.locator('#debug-panel').getAttribute('aria-hidden'), 'true');
    assert.equal(await page.evaluate(() => document.getElementById('debug-panel').inert), true);
    assert.equal(await page.locator('#picking-banner').isVisible(), true);

    await page.locator('#more-trigger').click();
    await page.locator('#debug-data').click();
    assert.equal(await page.locator('#locate').getAttribute('aria-pressed'), 'false');
    assert.equal(await page.locator('#picking-banner').isHidden(), true);
    assert.equal(await page.locator('#debug-panel').getAttribute('aria-hidden'), 'false');

    // 4. 逐层 Escape：打开数据菜单 + 调试抽屉 -> 第 1 次仅关数据菜单，第 2 次关调试抽屉
    await page.locator('#data-menu summary').click();
    assert.equal(await page.evaluate(() => document.getElementById('data-menu').open), true);
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => document.getElementById('data-menu').open), false);
    assert.equal(await page.locator('#debug-panel').getAttribute('aria-hidden'), 'false');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#debug-panel').getAttribute('aria-hidden'), 'true');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'more-trigger');

    // 逐层 Escape：打开评论抽屉 + 页面下拉 -> 第 1 次仅关页面下拉并焦回 #screen-trigger，第 2 次关评论抽屉
    await page.locator('#toggle-comments').click();
    assert.equal(await page.locator('#comment-panel').getAttribute('aria-hidden'), 'false');
    await page.locator('#screen-trigger').click();
    assert.equal(await page.locator('#screen-trigger').getAttribute('aria-expanded'), 'true');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#screen-trigger').getAttribute('aria-expanded'), 'false');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'screen-trigger');
    assert.equal(await page.locator('#comment-panel').getAttribute('aria-hidden'), 'false');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#comment-panel').getAttribute('aria-hidden'), 'true');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'toggle-comments');

    // 5. 收起抽屉焦点隔离
    const focusableWhenClosed = await page.evaluate(() => {
      const commentControls = [...document.querySelectorAll('#comment-panel button, #comment-panel textarea, #comment-panel select, #comment-panel input, #comment-panel summary, #comment-panel a[href]')];
      return {
        commentFocusable: commentControls.filter((el) => el.tabIndex >= 0).map((el) => el.id || el.className),
        debugInert: document.getElementById('debug-panel').inert,
        debugHidden: document.getElementById('debug-panel').hidden,
      };
    });
    assert.deepEqual(focusableWhenClosed, { commentFocusable: [], debugInert: true, debugHidden: true });
    await page.close();
  } finally {
    await browser.close();
    await new Promise((r) => srv.server.close(r));
  }
});

test('阶段 3 Chromium：评论草稿/跨屏跳转/真实同步状态（绝不误报成功）、自定义移动旋转、分享容错与五档视口', { skip: skipWithoutPlaywright() }, async () => {
  const { browser } = await launchChromium();
  const srv = await startFixtureServer({ commentApi: '/api/comments', commentMode: '503' });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    // 1. 无效分享 hash 容错：回落默认视图并提示
    await page.goto(srv.url + '#invalid=1');
    await page.locator('#product[data-locale-state=ready]').waitFor();
    assert.match(await page.locator('#status').textContent(), /分享参数无效，已使用默认视图/);

    // 2. 评论同步 503 失败：顶栏同步指示点显示 warn，且抽屉收起时动态 .qc-sync-retry 也不可 Tab 进入
    await page.waitForFunction(() => !document.getElementById('comment-sync-dot')?.hidden);
    assert.equal(await page.locator('#comment-sync-dot').getAttribute('data-tone'), 'warn');
    assert.equal(await page.evaluate(() => {
      const retry = document.querySelector('#comment-panel .qc-sync-retry');
      return retry ? retry.tabIndex : null;
    }), -1);

    // 3. 切到第 3 屏，在评论框输入草稿，进/退选区模式后草稿保留
    await page.locator('#screen-trigger').click();
    await page.locator('#screens button', { hasText: '第 3 屏' }).click();
    await page.waitForFunction(() => document.getElementById('screen-readout')?.textContent === '第 3 屏 / 共 5 屏');

    await page.locator('#toggle-comments').click();
    await page.locator('#comment').fill('第3屏待提交草稿');
    await page.locator('#locate').click();
    assert.equal(await page.locator('#picking-banner').isVisible(), true);
    await page.locator('#exit-picking').click();
    await page.locator('#toggle-comments').click();
    assert.equal(await page.locator('#comment').inputValue(), '第3屏待提交草稿');

    // 4. 提交评论时 POST 挂起 -> 显示 pending（绝不提前报 ok）-> POST durable 200 后才变为 ok 且隐藏指示点
    let releasePost;
    srv.state.commentMode = 'ok';
    srv.state.holdPost = new Promise((resolve) => { releasePost = resolve; });
    await page.locator('#comments button[type=submit]').click();
    await page.waitForFunction(() => document.getElementById('comment-sync-dot')?.dataset.tone === 'pending');
    assert.match(await page.locator('.qc-sync-bar').textContent(), /正在同步共享评论/);

    releasePost();
    srv.state.holdPost = null;
    await page.waitForFunction(() => document.getElementById('comment-sync-dot')?.hidden === true);
    assert.equal(await page.locator('.qc-sync-bar').getAttribute('data-tone'), 'ok');
    assert.match(await page.locator('.qc-sync-bar').textContent(), /已同步共享评论/);

    // 5. 切回第 1 屏，点击刚才第 3 屏评论 -> 跨屏跳回第 3 屏并同步工具栏读数
    await page.locator('#screen-trigger').click();
    await page.locator('#screens button', { hasText: '第 1 屏' }).click();
    await page.waitForFunction(() => document.getElementById('screen-readout')?.textContent === '第 1 屏 / 共 5 屏');
    await page.locator('#notes .qc-note-jump').first().click();
    await page.waitForFunction(() => document.getElementById('screen-readout')?.textContent === '第 3 屏 / 共 5 屏');

    // 6. 解决评论遇 401 -> 指示点变 warn，不误报成功
    srv.state.commentMode = '401';
    await page.locator('#notes .qc-note-resolve').first().click();
    await page.waitForFunction(() => document.getElementById('comment-sync-dot')?.dataset.tone === 'warn');
    assert.match(await page.locator('.qc-sync-bar').textContent(), /登录已失效/);
    await page.locator('#close-comments').click();

    // 7. 自定义移动端尺寸旋转：390×800 -> 横屏 800×390 -> 竖屏 390×800
    await page.locator('#device-groups button', { hasText: 'iPhone' }).click();
    await page.locator('#viewport-tune-trigger').click();
    await page.locator('#viewport-width').fill('390');
    await page.locator('#viewport-width').dispatchEvent('change');
    await page.locator('#viewport-height').fill('800');
    await page.locator('#viewport-height').dispatchEvent('change');
    await page.locator('#viewport-tune-trigger').click();
    assert.equal(await page.locator('#dimensions').textContent(), '自定义 · 390×800');
    await page.locator('#landscape').click();
    assert.equal(await page.locator('#dimensions').textContent(), '自定义 · 800×390');
    await page.locator('#portrait').click();
    assert.equal(await page.locator('#dimensions').textContent(), '自定义 · 390×800');

    // 切回 PC 第 3 屏并切换语言为 en-US，模拟剪贴板失败触发 #share-fallback，再用生成链接在新页恢复
    await page.locator('#device-groups button', { hasText: 'PC' }).click();
    await page.locator('#languages').selectOption('en-US');
    await page.locator('#product[data-locale-state=ready]').waitFor();
    await page.locator('#screen-trigger').click();
    await page.locator('#screens button', { hasText: '第 3 屏' }).click();
    await page.waitForFunction(() => document.getElementById('screen-readout')?.textContent === '第 3 屏 / 共 5 屏');

    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: () => Promise.reject(new Error('denied')) },
      });
    });
    await page.locator('#share').click();
    await page.locator('#share-fallback').waitFor({ state: 'visible' });
    const sharedHref = await page.locator('#share-fallback-input').inputValue();
    assert.match(sharedHref, /lang=en-US/);
    assert.match(sharedHref, /screen=sec-3/);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#share-fallback').isHidden(), true);

    // 8. 五档外窗 1440/701/700/390/320（含选区横幅与同步指示点显示状态）无水平溢出无截断
    await page.locator('#locate').click();
    assert.equal(await page.locator('#picking-banner').isVisible(), true);
    for (const width of [1440, 701, 700, 390, 320]) {
      await page.setViewportSize({ width, height: width <= 390 ? 640 : 860 });
      await page.waitForTimeout(60);
      const check = await page.evaluate(() => {
        const buttons = [...document.querySelectorAll('.bar button:not([hidden]), #picking-banner button:not([hidden])')].filter((b) => b.offsetWidth > 0);
        const clipped = buttons.filter((b) => b.scrollWidth > b.clientWidth + 1).map((b) => b.id || b.textContent.trim());
        return {
          overflowX: document.documentElement.scrollWidth > window.innerWidth,
          clipped,
        };
      });
      assert.equal(check.overflowX, false, `外窗 ${width}px 不应水平溢出`);
      assert.deepEqual(check.clipped, [], `外窗 ${width}px 不应按钮截断`);
    }
    await page.locator('#exit-picking').click();

    // 9. 用分享链接打开新页，验证语言与屏号恢复
    srv.state.commentMode = 'ok';
    const restored = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await restored.goto(sharedHref);
    await restored.locator('#product[data-locale-state=ready]').waitFor();
    assert.equal(await restored.locator('#languages').inputValue(), 'en-US');
    assert.equal(await restored.locator('#screen-readout').textContent(), '第 3 屏 / 共 5 屏');
    await restored.close();
    await page.close();
  } finally {
    await browser.close();
    await new Promise((r) => srv.server.close(r));
  }
});
