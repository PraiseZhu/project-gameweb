import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { shellFiles } from '../qa-shell/shell-files.mjs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { skipWithoutPlaywright } from './helpers/env.mjs';

function makeProductHtml() {
  return `<!doctype html><html lang="zh-CN" data-data-state="ready"><head><style>[hidden],[data-screen]:not(.is-current){display:none}</style></head><body style="margin:0;background:#0e131c;color:#e6eaf0">
<div data-device="pc">
  <section id="sec-1" data-screen="1" class="is-current" style="height:100vh;padding:24px"><h1 id="title-1">第 1 屏</h1></section>
  <section id="sec-2" data-screen="2" style="height:100vh;padding:24px"><h1 id="title-2">第 2 屏</h1></section>
</div>
<script>
window.OnePageConfig = { actions: {} };
document.body.addEventListener('keydown', (e) => {
  if (e.key !== 'PageDown' && e.key !== 'PageUp') return;
  const items = [...document.querySelectorAll('[data-device="pc"] [data-screen]:not([hidden])')];
  const idx = items.findIndex((n) => n.classList.contains('is-current'));
  const next = e.key === 'PageDown' ? Math.min(items.length - 1, idx + 1) : Math.max(0, idx - 1);
  if (next === idx) return;
  items.forEach((n, i) => n.classList.toggle('is-current', i === next));
});
</script></body></html>`;
}

async function startFixtureServer() {
  const saved = [
    {
      commentId: 'remote_seed_01',
      text: '远端已有评论',
      lang: 'zh-CN',
      end: 'pc',
      screen: 'sec-1',
      location: { target: { end: 'pc', module: 'm-1', nodeId: 'title-1', domId: 'title-1' }, role: 'text', screen: 'sec-1', caseId: 'c-1', point: { x: 80, y: 40 }, viewport: { width: 1366, height: 768 }, sampleId: 'real' },
      resolved: false,
      author: { name: '张三' },
      replies: [{ id: 'rep_seed_1', body: '设计已确认', author: { name: '李四' }, createdAt: 100 }],
      createdAt: 100,
      updatedAt: 100,
    },
  ];
  const files = shellFiles({ remote: false, entry: 'zh-CN.html' });
  const config = {
    entry: 'zh-CN.html',
    language: 'zh-CN',
    fingerprint: 'stage5-comment-drawer-test',
    base: 'demo',
    commentApi: '/api/comments',
    commentPageId: 'stage5-shared-page',
    siteRound: 1,
    nodes: [
      { domId: 'sec-1', role: 'sec', end: 'pc', nodeId: 'm-1', module: 'm-1' },
      { domId: 'title-1', role: 'text', end: 'pc', nodeId: 'm-1', module: 'm-1' },
      { domId: 'sec-2', role: 'sec', end: 'pc', nodeId: 'm-2', module: 'm-2' },
      { domId: 'title-2', role: 'text', end: 'pc', nodeId: 'm-2', module: 'm-2' },
    ],
    states: [{ id: 'real', label: '真实配置' }],
    cases: [
      { caseId: 'c-1', screen: 'sec-1', selectedTabs: [] },
      { caseId: 'c-2', screen: 'sec-2', selectedTabs: [] },
    ],
  };
  const mime = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.mjs': 'application/javascript; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml' };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/qa-preview/' || url.pathname === '/qa-preview/index.html') {
      res.writeHead(200, { 'Content-Type': mime['.html'] }); return res.end(files.get('index.html'));
    }
    if (url.pathname === '/qa-preview/config.json') {
      res.writeHead(200, { 'Content-Type': mime['.json'] }); return res.end(JSON.stringify(config));
    }
    if (url.pathname === '/api/comments') {
      if (req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': mime['.json'] });
        return res.end(JSON.stringify({ durable: true, pollIntervalMs: 60000, comments: saved }));
      }
      if (req.method === 'POST') {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const now = Date.now();
        const stored = {
          commentId: body.id,
          text: body.body,
          lang: body.context?.lang || 'zh-CN',
          end: body.context?.region || 'pc',
          screen: body.context?.composition || 'sec-1',
          location: body.meta?.location ?? null,
          resolved: Boolean(body.resolved),
          author: { name: '张三' },
          replies: Array.isArray(body.replies) ? body.replies : [],
          createdAt: now,
          updatedAt: now,
        };
        const idx = saved.findIndex((c) => c.commentId === stored.commentId);
        if (idx >= 0) saved[idx] = { ...saved[idx], ...stored, createdAt: saved[idx].createdAt };
        else saved.push(stored);
        res.writeHead(200, { 'Content-Type': mime['.json'] });
        return res.end(JSON.stringify({ durable: true, comment: saved[idx >= 0 ? idx : saved.length - 1] }));
      }
    }
    if (url.pathname.startsWith('/qa-preview/')) {
      const name = url.pathname.slice('/qa-preview/'.length);
      const body = files.get(name);
      if (!body) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'Content-Type': mime[path.extname(name)] || 'application/octet-stream' });
      return res.end(body);
    }
    res.writeHead(200, { 'Content-Type': mime['.html'] });
    res.end(makeProductHtml());
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, saved, url: `http://127.0.0.1:${server.address().port}/qa-preview/` };
}

test('阶段 5 Chromium：评论状态筛选、回复展示与内联回复、Esc 单层关闭回复框、图钉切回筛选及导出含 resolved/replies', { skip: skipWithoutPlaywright() }, async () => {
  const { browser } = await launchChromium();
  const srv = await startFixtureServer();
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(srv.url);
    await page.locator('#product[data-locale-state=ready]').waitFor();
    await page.locator('#toggle-comments').click();
    await page.waitForFunction(() => document.querySelectorAll('#notes li').length === 1);

    // 1. 远端已有回复正常展示且不增加 #notes li 数量
    assert.equal(await page.locator('#notes li').count(), 1);
    assert.match(await page.locator('#notes .qc-reply').first().textContent(), /李四：设计已确认/);
    assert.equal(await page.locator('#comment-filters [data-filter="all"]').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('#comment-filters [data-filter="all"]').textContent(), '全部 (1)');
    assert.equal(await page.locator('#comment-filters [data-filter="open"]').textContent(), '未解决 (1)');
    assert.equal(await page.locator('#comment-filters [data-filter="resolved"]').textContent(), '已解决 (0)');

    // 2. 切到“已解决”空态提示；点击画布图钉自动切回“全部”并展示目标评论
    await page.locator('#comment-filters [data-filter="resolved"]').click();
    assert.equal(await page.locator('#notes li').count(), 0);
    assert.equal(await page.locator('.qc-filter-empty').isVisible(), true);
    await page.locator('.qc-pin').first().click();
    assert.equal(await page.locator('#comment-filters [data-filter="all"]').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('#notes li').count(), 1);
    assert.equal(await page.locator('.qc-filter-empty').isHidden(), true);

    // 3. 点开内联回复框 -> Escape 仅关闭回复框不关闭评论抽屉 -> 再开并发送回复 -> 同步到服务端并渲染
    await page.locator('.qc-note-reply-toggle').first().click();
    await page.locator('.qc-reply-input').waitFor({ state: 'visible' });
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.qc-reply-input').count(), 0);
    assert.equal(await page.locator('#comment-panel').getAttribute('aria-hidden'), 'false');

    await page.locator('.qc-note-reply-toggle').first().click();
    await page.locator('.qc-reply-input').fill('已跟进修复');
    await page.locator('.qc-reply-submit').click();
    await page.waitForFunction(() => document.querySelectorAll('#notes .qc-reply').length === 2);
    assert.equal(await page.locator('#notes li').count(), 1);
    await page.waitForFunction(() => document.querySelector('.qc-sync-bar')?.dataset.tone === 'ok');
    assert.equal(srv.saved[0].replies.length, 2);
    assert.equal(srv.saved[0].replies[1].body, '已跟进修复');

    // 4. 新建第二条评论并解决第一条 -> 验证三态筛选精确计数与过滤
    await page.locator('#comment').fill('第二条待跟进意见');
    await page.locator('#comments button[type=submit]').click();
    await page.waitForFunction(() => document.querySelectorAll('#notes li').length === 2);
    await page.locator('#notes li').first().locator('.qc-note-resolve').click();
    await page.waitForFunction(() => document.querySelector('#comment-filters [data-filter="resolved"]')?.textContent === '已解决 (1)');

    await page.locator('#comment-filters [data-filter="open"]').click();
    assert.equal(await page.locator('#notes li').count(), 1);
    assert.match(await page.locator('#notes li').first().textContent(), /第二条待跟进意见/);

    await page.locator('#comment-filters [data-filter="resolved"]').click();
    assert.equal(await page.locator('#notes li').count(), 1);
    assert.match(await page.locator('#notes li').first().textContent(), /远端已有评论/);

    // 5. 导出 JSON 包含 resolved 与 replies，且收起抽屉后筛选/回复控件均不可 Tab 进入
    const dl = page.waitForEvent('download');
    await page.locator('#export').click();
    const exported = JSON.parse(readFileSync(await (await dl).path(), 'utf8'));
    assert.equal(exported.schema, 'onepage-xdsite-comments/v1');
    const first = exported.comments.find((c) => c.commentId === 'remote_seed_01');
    assert.equal(first.resolved, true);
    assert.equal(first.replies.length, 2);

    await page.locator('#close-comments').click();
    const leak = await page.evaluate(() =>
      [...document.querySelectorAll('#comment-panel button, #comment-panel input, #comment-panel textarea, #comment-panel select, #comment-panel summary, #comment-panel a[href]')]
        .filter((el) => el.tabIndex >= 0).map((el) => el.className || el.id)
    );
    assert.deepEqual(leak, []);
    await page.close();
  } finally {
    await browser.close();
    await new Promise((r) => srv.server.close(r));
  }
});
