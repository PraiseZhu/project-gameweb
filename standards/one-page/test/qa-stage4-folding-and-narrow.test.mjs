import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { shellFiles } from '../qa-shell/shell-files.mjs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { skipWithoutPlaywright } from './helpers/env.mjs';

function makeProductHtml(lang) {
  const pcSections = [1, 2, 3, 4, 5].map((i) =>
    `<section id="sec-${i}" data-screen="${i}"${i === 1 ? ' class="is-current"' : ''} style="height:100vh;padding:24px"><h1 id="title-${i}">${lang} PC 第 ${i} 屏</h1></section>`
  ).join('');
  return `<!doctype html><html lang="${lang}" data-data-state="ready"><head><style>[hidden],[data-screen]:not(.is-current){display:none}</style></head><body style="margin:0;background:#0e131c;color:#e6eaf0">
<div data-device="pc">${pcSections}</div>
<div data-device="mobile" hidden><section id="mob-1" data-screen="1" class="is-current" style="height:100vh;padding:24px"><h1 id="mtitle-1">${lang} Mobile 第 1 屏</h1></section></div>
<script>
window.OnePageConfig = { actions: {} };
document.documentElement.dataset.bootMark = 'alive';
function syncDevice() {
  const mobile = window.matchMedia('(max-width: 1024px)').matches;
  document.querySelector('[data-device="pc"]').hidden = mobile;
  document.querySelector('[data-device="mobile"]').hidden = !mobile;
}
window.addEventListener('resize', syncDevice);
syncDevice();
document.body.addEventListener('keydown', (e) => {
  if (e.key !== 'PageDown' && e.key !== 'PageUp') return;
  const host = document.querySelector('[data-device]:not([hidden])');
  const items = [...(host?.querySelectorAll('[data-screen]:not([hidden])') ?? [])];
  const idx = items.findIndex((n) => n.classList.contains('is-current'));
  const next = e.key === 'PageDown' ? Math.min(items.length - 1, idx + 1) : Math.max(0, idx - 1);
  if (next === idx) return;
  items.forEach((n, i) => n.classList.toggle('is-current', i === next));
});
</script></body></html>`;
}

async function startFixtureServer() {
  const files = shellFiles({ remote: false, entry: 'zh-CN.html' });
  const nodes = [];
  const cases = [];
  for (let i = 1; i <= 5; i += 1) {
    nodes.push({ domId: 'sec-' + i, role: 'sec', end: 'pc', nodeId: 'm-' + i, module: 'm-' + i });
    cases.push({ caseId: 'c-' + i, screen: 'sec-' + i, selectedTabs: [] });
  }
  nodes.push({ domId: 'mob-1', role: 'sec', end: 'mobile', nodeId: 'm-1', module: 'm-1' });
  cases.push({ caseId: 'cm-1', screen: 'mob-1', selectedTabs: [] });

  const config = {
    entry: 'zh-CN.html',
    language: 'zh-CN',
    languages: ['zh-CN', 'en-US'],
    guide: {},
    fingerprint: 'stage4-folding-test',
    base: 'demo',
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
  const mime = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.mjs': 'application/javascript; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml' };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/qa-preview/' || url.pathname === '/qa-preview/index.html') {
      res.writeHead(200, { 'Content-Type': mime['.html'] }); return res.end(files.get('index.html'));
    }
    if (url.pathname === '/qa-preview/config.json') {
      res.writeHead(200, { 'Content-Type': mime['.json'] }); return res.end(JSON.stringify(config));
    }
    if (url.pathname.startsWith('/qa-preview/')) {
      const name = url.pathname.slice('/qa-preview/'.length);
      const body = files.get(name);
      if (!body) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'Content-Type': mime[path.extname(name)] || 'application/octet-stream' });
      return res.end(body);
    }
    const lang = url.pathname.split('/').at(-1).replace(/\.html$/, '') || 'zh-CN';
    res.writeHead(200, { 'Content-Type': mime['.html'] });
    res.end(makeProductHtml(lang));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, url: `http://127.0.0.1:${server.address().port}/qa-preview/` };
}

test('阶段 4 Chromium：视口微调与更多菜单收折、活跃指示点、1023/1024/1025 断点切换及 320–1440 极简窄屏布局', { skip: skipWithoutPlaywright() }, async () => {
  const { browser } = await launchChromium();
  const srv = await startFixtureServer();
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(srv.url);
    await page.locator('#product[data-locale-state=ready]').waitFor();

    // 1. 默认收折态：W×H/滑块在 #viewport-tune 内隐藏，数据调试/画布直编/多语导览/回到产品在 #more-menu 内隐藏，#states 在 #data-menu 内隐藏
    assert.equal(await page.locator('#viewport-width').isVisible(), false);
    assert.equal(await page.locator('#viewport-range').isVisible(), false);
    assert.equal(await page.locator('#debug-data').isVisible(), false);
    assert.equal(await page.locator('#visual-edit').isVisible(), false);
    assert.equal(await page.locator('#locale-guide-button').isVisible(), false);
    assert.equal(await page.locator('#return').isVisible(), false);
    assert.equal(await page.locator('#states').isVisible(), false);
    assert.equal(await page.locator('#more-active-dot').isHidden(), true);

    // 2. 展开 #viewport-tune -> 校验 1024 刻度 + 1023/1024/1025 跨断点无重载切换 + Escape 收起聚焦回触发器
    await page.locator('#viewport-tune-trigger').click();
    assert.equal(await page.locator('#viewport-width').isVisible(), true);
    assert.equal(await page.locator('#viewport-range').isVisible(), true);

    for (const [w, expectedEnd] of [[1023, 'mobile'], [1024, 'mobile'], [1025, 'pc']]) {
      await page.locator('#viewport-width').fill(String(w));
      await page.locator('#viewport-width').dispatchEvent('change');
      await page.waitForFunction((end) => document.getElementById('dimensions')?.dataset.end === end, expectedEnd);
      const bootMark = await page.frameLocator('#product').locator('html').evaluate((el) => el.dataset.bootMark);
      assert.equal(bootMark, 'alive', `视口 ${w}px 跨断点切换不应重载产品页`);
    }
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => document.getElementById('viewport-tune').open), false);
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'viewport-tune-trigger');

    // 3. 展开 #more-menu -> 点击 #visual-edit 自动收起菜单并点亮 #more-active-dot -> Escape 退出直编并熄灭指示点
    await page.locator('#more-trigger').click();
    assert.equal(await page.locator('#debug-data').isVisible(), true);
    assert.equal(await page.locator('#visual-edit').isVisible(), true);
    assert.equal(await page.locator('#locale-guide-button').isVisible(), true);
    assert.equal(await page.locator('#return').isVisible(), true);

    await page.locator('#visual-edit').click();
    assert.equal(await page.evaluate(() => document.getElementById('more-menu').open), false);
    assert.equal(await page.locator('#more-active-dot').isHidden(), false);

    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#visual-edit').getAttribute('aria-pressed'), 'false');
    assert.equal(await page.locator('#more-active-dot').isHidden(), true);
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'more-trigger');

    // 4. 展开 #more-menu 打开 #debug-data -> 点亮 #more-active-dot -> 关闭抽屉熄灭
    await page.locator('#more-trigger').click();
    await page.locator('#debug-data').click();
    assert.equal(await page.locator('#debug-panel').getAttribute('aria-hidden'), 'false');
    assert.equal(await page.locator('#more-active-dot').isHidden(), false);
    await page.locator('#close-debug').click();
    assert.equal(await page.locator('#debug-panel').getAttribute('aria-hidden'), 'true');
    assert.equal(await page.locator('#more-active-dot').isHidden(), true);

    // 5. 六档外窗 1440 / 701 / 700 / 430 / 390 / 320：零溢出、零截断、浮层不出界、320px 顶栏紧凑
    for (const width of [1440, 701, 700, 430, 390, 320]) {
      await page.setViewportSize({ width, height: width <= 430 ? 640 : 860 });
      await page.waitForTimeout(60);
      const base = await page.evaluate(() => {
        const bar = document.querySelector('.bar');
        const buttons = [...document.querySelectorAll('.bar button:not([hidden]), .bar summary:not([hidden])')].filter((b) => b.offsetWidth > 0);
        const clipped = buttons.filter((b) => b.scrollWidth > b.clientWidth + 1).map((b) => b.id || b.textContent.trim());
        return {
          overflowX: document.documentElement.scrollWidth > window.innerWidth,
          clipped,
          barHeight: Math.round(bar.getBoundingClientRect().height),
        };
      });
      assert.equal(base.overflowX, false, `外窗 ${width}px 不应水平溢出`);
      assert.deepEqual(base.clipped, [], `外窗 ${width}px 不应按钮截断`);
      if (width === 320) assert.ok(base.barHeight <= 270, `320px 顶栏高度应显著收紧（实测 ${base.barHeight}px）`);

      // 检查 #viewport-tune 与 #more-menu 浮层在当前外窗内完全可见且不撑出横向滚动条
      for (const trigger of ['#viewport-tune-trigger', '#more-trigger']) {
        await page.locator(trigger).click();
        await page.waitForTimeout(30);
        const popBounds = await page.evaluate((sel) => {
          const pop = document.querySelector(sel)?.parentElement?.querySelector('.pop-body');
          const r = pop.getBoundingClientRect();
          return {
            overflowX: document.documentElement.scrollWidth > window.innerWidth,
            inBounds: r.left >= 0 && r.right <= window.innerWidth + 1,
          };
        }, trigger);
        assert.equal(popBounds.overflowX, false, `外窗 ${width}px 打开 ${trigger} 不应横向溢出`);
        assert.equal(popBounds.inBounds, true, `外窗 ${width}px 浮层 ${trigger} 不应超出视口边界`);
        await page.keyboard.press('Escape');
      }
    }
    await page.close();
  } finally {
    await browser.close();
    await new Promise((r) => srv.server.close(r));
  }
});
