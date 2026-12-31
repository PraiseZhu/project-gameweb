import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { shellFiles } from '../qa-shell/shell-files.mjs';
import { matchesLocationState } from '../qa-shell/qa-comments.mjs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { skipWithoutPlaywright } from './helpers/env.mjs';

test('纯 Node：matchesLocationState 仅隔离同组 Tab/轮播切换，不误杀无关组与旧评论', () => {
  assert.equal(matchesLocationState({}, { tabs: [], pages: [] }), true);
  assert.equal(matchesLocationState(
    { tabs: [{ group: 'mode', key: 'a', id: 'tab-a' }] },
    { tabs: [{ group: 'mode', key: 'a', id: 'tab-a' }], pages: [] },
  ), true);
  assert.equal(matchesLocationState(
    { tabs: [{ group: 'mode', key: 'a', id: 'tab-a' }] },
    { tabs: [{ group: 'mode', key: 'b', id: 'tab-b' }], pages: [] },
  ), false);
  assert.equal(matchesLocationState(
    { pages: [{ group: 'hero', index: 0, anchor: 'slide-1a' }] },
    { tabs: [], pages: [{ group: 'hero', index: 1, anchor: 'slide-1b' }] },
  ), false);
  assert.equal(matchesLocationState(
    { pages: [{ group: 'hero', index: 0, anchor: 'slide-1a' }] },
    { tabs: [], pages: [{ group: 'other', index: 2, anchor: 'other-2' }] },
  ), true);
});

function makeSlidingProductHtml() {
  return `<!doctype html><html lang="zh-CN" data-data-state="ready"><head><style>
  * { box-sizing: border-box; }
  body { margin: 0; background: #0e131c; color: #e6eaf0; font-family: system-ui, sans-serif; }
  [hidden], [data-screen]:not(.is-current) { display: none; }
  section { width: 100%; height: 100vh; padding: 24px 60px; display: grid; gap: 16px; align-content: start; }
  /* 1. 横向 overflow-x: auto 滚动容器（故意离左缘留 120px，验证局部容器裁剪而非仅视口边界） */
  .scroll-wrap { margin-left: 120px; width: 420px; height: 160px; overflow-x: auto; overflow-y: hidden; display: flex; background: #141a24; border-radius: 6px; }
  .scroll-slide { flex: 0 0 420px; height: 160px; padding: 20px; background: #1c2432; }
  .scroll-slide + .scroll-slide { background: #262038; }
  .card-box { width: 260px; height: 90px; padding: 14px; background: #243248; border-radius: 4px; }

  /* 2. overflow: hidden + transform: translateX 轮播（1-a 与 1-b 均无 hidden） */
  .x-carousel { margin-left: 120px; width: 420px; }
  .x-viewport { width: 420px; height: 150px; overflow: hidden; border-radius: 6px; background: #141a24; }
  .x-track { display: flex; width: 840px; height: 150px; transform: translateX(0px); transition: transform 80ms linear; }
  .x-slide { flex: 0 0 420px; height: 150px; padding: 20px; background: #1b2c2a; }
  .x-slide + .x-slide { background: #33241c; }
  .x-nav { display: flex; gap: 8px; margin-top: 6px; }

  /* 3. 同位置层叠淡入淡出（opacity 切换，均无 hidden） */
  .fade-stage { position: relative; margin-left: 120px; width: 420px; height: 140px; }
  .fade-slide { position: absolute; inset: 0; padding: 20px; background: #222a3a; border-radius: 6px; }
  #fade-1b { background: #3a222b; opacity: 0; pointer-events: none; z-index: 1; }
  #fade-1a { opacity: 1; z-index: 2; }
  .fade-stage.is-b #fade-1a { opacity: 0; pointer-events: none; z-index: 1; }
  .fade-stage.is-b #fade-1b { opacity: 1; pointer-events: auto; z-index: 2; }
</style></head><body>
<div data-device="pc">
  <section id="sec-1" data-screen="1" class="is-current">
    <div id="scroll-box" class="scroll-wrap">
      <div id="scroll-1a" class="scroll-slide"><div id="scroll-card-1a" class="card-box">滚动页 1-a</div></div>
      <div id="scroll-1b" class="scroll-slide"><div id="scroll-card-1b" class="card-box">滚动页 1-b</div></div>
    </div>

    <div id="x-carousel" class="x-carousel" data-carousel="hero-slide">
      <div class="x-viewport">
        <div id="x-track" class="x-track">
          <div id="x-1a" class="x-slide is-current" data-carousel-item data-row-index="0" data-item-key="slide-1a"><div id="x-card-1a" class="card-box">位移轮播 1-a</div></div>
          <div id="x-1b" class="x-slide" data-carousel-item data-row-index="1" data-item-key="slide-1b"><div id="x-card-1b" class="card-box">位移轮播 1-b</div></div>
        </div>
      </div>
      <div class="x-nav">
        <button id="x-btn-0" type="button" data-carousel-page="0" data-carousel-target="x-carousel" aria-pressed="true">切到 1-a</button>
        <button id="x-btn-1" type="button" data-carousel-page="1" data-carousel-target="x-carousel" aria-pressed="false">切到 1-b</button>
      </div>
    </div>

    <div>
      <div id="fade-stage" class="fade-stage">
        <div id="fade-1a" class="fade-slide" data-slide="a"><div id="fade-card-1a" class="card-box">层叠淡出 1-a</div></div>
        <div id="fade-1b" class="fade-slide" data-slide="b"><div id="fade-card-1b" class="card-box">层叠淡出 1-b</div></div>
      </div>
      <button id="fade-toggle" type="button">切换层叠 1-a/1-b</button>
    </div>
  </section>
</div>
<script>
window.OnePageConfig = { actions: {} };
const track = document.getElementById('x-track');
const xSlides = [document.getElementById('x-1a'), document.getElementById('x-1b')];
const xBtns = [document.getElementById('x-btn-0'), document.getElementById('x-btn-1')];
function setXPage(idx) {
  track.style.transform = 'translateX(' + (-idx * 420) + 'px)';
  xSlides.forEach((s, i) => s.classList.toggle('is-current', i === idx));
  xBtns.forEach((b, i) => b.setAttribute('aria-pressed', String(i === idx)));
}
xBtns.forEach((b, i) => b.addEventListener('click', () => setXPage(i)));
document.getElementById('fade-toggle').addEventListener('click', () => {
  document.getElementById('fade-stage').classList.toggle('is-b');
});
</script></body></html>`;
}

async function startFixtureServer() {
  const files = shellFiles({ remote: false, entry: 'zh-CN.html' });
  const config = {
    entry: 'zh-CN.html',
    language: 'zh-CN',
    fingerprint: 'pin-anchoring-test',
    base: 'demo',
    nodes: [
      { domId: 'sec-1', role: 'sec', end: 'pc', nodeId: 'm-1', module: 'm-1' },
      { domId: 'scroll-1a', role: 'grp', end: 'pc', nodeId: 'm-1', module: 'm-1' },
      { domId: 'scroll-card-1a', role: 'card', end: 'pc', nodeId: 'm-1', module: 'm-1' },
      { domId: 'scroll-1b', role: 'grp', end: 'pc', nodeId: 'm-1', module: 'm-1' },
      { domId: 'scroll-card-1b', role: 'card', end: 'pc', nodeId: 'm-1', module: 'm-1' },
      { domId: 'x-1a', role: 'grp', end: 'pc', nodeId: 'm-1', module: 'm-1' },
      { domId: 'x-card-1a', role: 'card', end: 'pc', nodeId: 'm-1', module: 'm-1' },
      { domId: 'x-1b', role: 'grp', end: 'pc', nodeId: 'm-1', module: 'm-1' },
      { domId: 'x-card-1b', role: 'card', end: 'pc', nodeId: 'm-1', module: 'm-1' },
      { domId: 'fade-1a', role: 'grp', end: 'pc', nodeId: 'm-1', module: 'm-1' },
      { domId: 'fade-card-1a', role: 'card', end: 'pc', nodeId: 'm-1', module: 'm-1' },
      { domId: 'fade-1b', role: 'grp', end: 'pc', nodeId: 'm-1', module: 'm-1' },
      { domId: 'fade-card-1b', role: 'card', end: 'pc', nodeId: 'm-1', module: 'm-1' },
    ],
    states: [{ id: 'real', label: '真实配置' }],
    cases: [{ caseId: 'c-1', screen: 'sec-1', selectedTabs: [] }],
  };
  const html = makeSlidingProductHtml();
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
    res.writeHead(200, { 'Content-Type': mime['.html'] });
    res.end(html);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, url: `http://127.0.0.1:${server.address().port}/qa-preview/` };
}

test('Chromium 防串位回归：横向滚动、translateX 位移轮播与同位层叠 1-a↔1-b 评论图钉精准附着且不串到 1-b', { skip: skipWithoutPlaywright() }, async () => {
  const { browser } = await launchChromium();
  const srv = await startFixtureServer();
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(srv.url);
    await page.locator('#product[data-locale-state=ready]').waitFor();

    const frame = page.frameLocator('#product');

    // === 场景 1：overflow-x: auto 横向滚动容器 1-a ↔ 1-b（单点评论 + 框选区域评论） ===
    const cardBox = await frame.locator('#scroll-card-1a').boundingBox();
    // 1a. 单点评论在 1-a 卡片偏右侧 (70%, 50%)
    await page.locator('#locate').click();
    await page.mouse.click(cardBox.x + cardBox.width * 0.7, cardBox.y + cardBox.height * 0.5);
    await page.locator('#comment').fill('滚动1a-单点');
    await page.locator('#comments button[type=submit]').click();
    await page.locator('#close-comments').click();

    // 1b. 拖动框选区域在 1-a 卡片左侧 (15%~45%, 25%~75%)
    await page.locator('#locate').click();
    await page.mouse.move(cardBox.x + cardBox.width * 0.15, cardBox.y + cardBox.height * 0.25);
    await page.mouse.down();
    await page.mouse.move(cardBox.x + cardBox.width * 0.45, cardBox.y + cardBox.height * 0.75, { steps: 5 });
    await page.mouse.up();
    await page.locator('#comment').fill('滚动1a-框选');
    await page.locator('#comments button[type=submit]').click();
    await page.locator('#close-comments').click();

    await page.waitForFunction(() => document.querySelectorAll('.qc-pin').length === 2);
    const pin1Before = await page.locator('.qc-pin[title*="滚动1a-单点"]').boundingBox();
    const pin2Before = await page.locator('.qc-pin[title*="滚动1a-框选"]').boundingBox();

    // 向右微滑 60px（1-a 仍在容器可见区内）：两枚图钉应同步向左跟手移动，而不是停在原位 b
    await frame.locator('#scroll-box').evaluate((el) => { el.scrollLeft = 60; });
    await page.waitForTimeout(80);
    const pin1Mid = await page.locator('.qc-pin[title*="滚动1a-单点"]').boundingBox();
    const pin2Mid = await page.locator('.qc-pin[title*="滚动1a-框选"]').boundingBox();
    assert.ok(pin1Mid.x < pin1Before.x - 25, '单点图钉应随 1-a 向左滑动');
    assert.ok(pin2Mid.x < pin2Before.x - 25, '框选图钉应随 1-a 向左滑动');

    // 滑到 1-b（scrollLeft = 420，1-b 完整占据位置 b）：1-a 两枚图钉必须全部隐藏，绝不留在位置 b 串到 1-b 上
    await frame.locator('#scroll-box').evaluate((el) => { el.scrollLeft = 420; });
    await page.waitForFunction(() => document.querySelectorAll('.qc-pin').length === 0);

    // 滑回 1-a（scrollLeft = 0）：两枚图钉精准恢复
    await frame.locator('#scroll-box').evaluate((el) => { el.scrollLeft = 0; });
    await page.waitForFunction(() => document.querySelectorAll('.qc-pin').length === 2);

    // 再次滑到 1-b，然后从评论列表点击 1-a 框选评论 -> 自动横向滚回 1-a 并重新显示图钉
    await frame.locator('#scroll-box').evaluate((el) => { el.scrollLeft = 420; });
    await page.waitForFunction(() => document.querySelectorAll('.qc-pin').length === 0);
    await page.locator('#toggle-comments').click();
    await page.locator('#notes .qc-note-jump', { hasText: '滚动1a-框选' }).click();
    await page.waitForFunction(() => document.querySelectorAll('.qc-pin').length === 2);
    const scrollAfterJump = await frame.locator('#scroll-box').evaluate((el) => el.scrollLeft);
    assert.ok(scrollAfterJump < 120, `点击 1-a 评论后应自动滚回 1-a，实际 scrollLeft=${scrollAfterJump}`);
    await page.locator('#close-comments').click();

    // === 场景 2：overflow: hidden + transform: translateX 轮播 1-a ↔ 1-b（单点 + 框选） ===
    const xBox = await frame.locator('#x-card-1a').boundingBox();
    await page.locator('#locate').click();
    await page.mouse.click(xBox.x + xBox.width * 0.5, xBox.y + xBox.height * 0.5);
    await page.locator('#comment').fill('位移1a-单点');
    await page.locator('#comments button[type=submit]').click();
    await page.locator('#close-comments').click();

    await page.locator('#locate').click();
    await page.mouse.move(xBox.x + 12, xBox.y + 12);
    await page.mouse.down();
    await page.mouse.move(xBox.x + 90, xBox.y + 65, { steps: 5 });
    await page.mouse.up();
    await page.locator('#comment').fill('位移1a-框选');
    await page.locator('#comments button[type=submit]').click();
    await page.locator('#close-comments').click();

    await page.waitForFunction(() => document.querySelectorAll('.qc-pin[title*="位移1a-"]').length === 2);

    // 切到 1-b：位移1a 的单点与框选图钉均须完全隐藏，同时不影响上方 滚动1a 的 2 枚图钉
    await frame.locator('#x-btn-1').click();
    await page.waitForFunction(() => document.querySelectorAll('.qc-pin[title*="位移1a-"]').length === 0);
    assert.equal(await page.locator('.qc-pin[title*="滚动1a-"]').count(), 2, '切换无关轮播不应误隐藏其他区域图钉');

    // 从评论列表点击 位移1a-框选 -> 自动切回 1-a（page 0）并恢复 2 枚图钉
    await page.locator('#toggle-comments').click();
    await page.locator('#notes .qc-note-jump', { hasText: '位移1a-框选' }).click();
    await page.waitForFunction(() => document.querySelectorAll('.qc-pin[title*="位移1a-"]').length === 2);
    assert.equal(await frame.locator('#x-btn-0').getAttribute('aria-pressed'), 'true');
    await page.locator('#close-comments').click();

    // === 场景 3：同位置层叠 opacity 1-a ↔ 1-b ===
    const fBox = await frame.locator('#fade-card-1a').boundingBox();
    await page.locator('#locate').click();
    await page.mouse.click(fBox.x + fBox.width * 0.5, fBox.y + fBox.height * 0.5);
    await page.locator('#comment').fill('层叠1a-单点');
    await page.locator('#comments button[type=submit]').click();
    await page.locator('#close-comments').click();

    await page.waitForFunction(() => document.querySelectorAll('.qc-pin[title*="层叠1a-"]').length === 1);

    // 切换到 1-b（1-a opacity:0，1-b 盖在同位置 b）：1-a 图钉必须隐藏
    await frame.locator('#fade-toggle').click();
    await page.waitForFunction(() => document.querySelectorAll('.qc-pin[title*="层叠1a-"]').length === 0);

    // 切回 1-a：图钉恢复
    await frame.locator('#fade-toggle').click();
    await page.waitForFunction(() => document.querySelectorAll('.qc-pin[title*="层叠1a-"]').length === 1);

    await page.close();
  } finally {
    await browser.close();
    await new Promise((r) => srv.server.close(r));
  }
});
