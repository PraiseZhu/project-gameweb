import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { shellFiles } from '../qa-shell/shell-files.mjs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { skipWithoutPlaywright } from './helpers/env.mjs';

function makeFixture(count) {
  const nodes = [];
  const cases = [];
  const pcSections = [];
  for (let i = 1; i <= count; i += 1) {
    const id = 'sec-' + i;
    nodes.push({ domId: id, role: 'sec', end: 'pc', nodeId: 'm-' + i, module: 'm-' + i });
    cases.push({ caseId: 'case-' + i, screen: id, selectedTabs: [] });
    pcSections.push(`<section id="${id}" data-screen="${i}"${i === 1 ? ' class="is-current"' : ''} style="height:100vh;padding:24px">第 ${i} 屏</section>`);
  }
  nodes.push({ domId: 'mob-1', role: 'sec', end: 'mobile', nodeId: 'm-1', module: 'm-1' });
  cases.push({ caseId: 'case-m1', screen: 'mob-1', selectedTabs: [] });

  const config = {
    entry: 'demo.html',
    language: 'zh-CN',
    fingerprint: 'stage2-dropdown-test',
    base: 'demo',
    nodes,
    states: [{ id: 'real', label: '真实配置' }],
    cases,
  };
  const html = `<!doctype html><html><head><style>[hidden],[data-screen]:not(.is-current){display:none}</style></head><body style="margin:0;background:#0e131c;color:#e6eaf0">
<div data-device="pc">${pcSections.join('')}</div>
<div data-device="mobile" hidden><section id="mob-1" data-screen="1" class="is-current" style="height:100vh;padding:24px">Mobile 第 1 屏</section></div>
<script>
const list = () => [...document.querySelectorAll('[data-device="pc"] [data-screen]:not([hidden])')];
document.body.addEventListener('keydown', (e) => {
  if (e.key !== 'PageDown' && e.key !== 'PageUp') return;
  const items = list();
  const idx = items.findIndex((n) => n.classList.contains('is-current'));
  const next = e.key === 'PageDown' ? Math.min(items.length - 1, idx + 1) : Math.max(0, idx - 1);
  if (next === idx) return;
  items.forEach((n, i) => { n.classList.toggle('is-current', i === next); });
});
</script></body></html>`;
  return { config, html };
}

async function startFixtureServer(count) {
  const files = shellFiles({ remote: false, entry: 'demo.html' });
  const fixture = makeFixture(count);
  const mime = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.mjs': 'application/javascript; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml' };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/qa-preview/' || url.pathname === '/qa-preview/index.html') {
      res.writeHead(200, { 'Content-Type': mime['.html'] }); return res.end(files.get('index.html'));
    }
    if (url.pathname === '/qa-preview/config.json') {
      res.writeHead(200, { 'Content-Type': mime['.json'] }); return res.end(JSON.stringify(fixture.config));
    }
    if (url.pathname.startsWith('/qa-preview/')) {
      const name = url.pathname.slice('/qa-preview/'.length);
      const body = files.get(name);
      if (!body) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'Content-Type': mime[path.extname(name)] || 'application/octet-stream' });
      return res.end(body);
    }
    if (url.pathname.startsWith('/product/')) {
      res.writeHead(200, { 'Content-Type': mime['.html'] }); return res.end(fixture.html);
    }
    res.writeHead(404); res.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, url: `http://127.0.0.1:${server.address().port}/qa-preview/` };
}

test('阶段 2 Chromium：动态 1/5/12 屏切换、单屏禁用、键盘焦点保留、1024 刻度归位及 320/390/700/701/1440 无溢出无截断', { skip: skipWithoutPlaywright() }, async () => {
  const { browser } = await launchChromium();
  const srv = await startFixtureServer(12);
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(srv.url);
    await page.locator('#product[data-locale-state=ready]').waitFor();

    const setCount = async (n) => {
      await page.frameLocator('#product').locator('[data-device="pc"] [data-screen]').evaluateAll((rows, limit) => {
        rows.forEach((row, index) => {
          row.hidden = index >= limit;
          if (index === 0) row.classList.add('is-current');
          else row.classList.remove('is-current');
        });
      }, n);
      await page.waitForFunction((expected) => document.querySelectorAll('#screens button').length === expected, n);
    };

    // 1. 动态切到单屏：保留屏号，触发器与双箭头全部禁用
    await setCount(1);
    assert.equal(await page.locator('#screen-readout').textContent(), '第 1 屏');
    assert.equal(await page.locator('#screen-trigger').isDisabled(), true);
    assert.equal(await page.locator('#previous').isDisabled(), true);
    assert.equal(await page.locator('#next').isDisabled(), true);

    // 2. 动态切到 5 屏：首屏禁用上一屏、1024 刻度精准落在滑块内
    await setCount(5);
    assert.equal(await page.locator('#screen-readout').textContent(), '第 1 屏 / 共 5 屏');
    assert.equal(await page.locator('#screen-trigger').isDisabled(), false);
    assert.equal(await page.locator('#previous').isDisabled(), true);
    assert.equal(await page.locator('#next').isDisabled(), false);

    await page.locator('#viewport-tune-trigger').click();
    const mark = await page.evaluate(() => {
      const m = document.getElementById('range-mark').getBoundingClientRect();
      const r = document.getElementById('viewport-range').getBoundingClientRect();
      const w = document.getElementById('viewport-width').getBoundingClientRect();
      return { inside: m.left >= r.left - 4 && m.right <= r.right + 4, clear: m.left > w.right + 8 };
    });
    assert.deepEqual(mark, { inside: true, clear: true });
    await page.locator('#viewport-tune-trigger').click();

    // 键盘打开菜单 -> ArrowDown -> Enter 切至第 2 屏，且焦点保留在 #screen-trigger
    await page.locator('#screen-trigger').focus();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => !document.getElementById('screens')?.hasAttribute('aria-busy') && document.getElementById('screen-readout')?.textContent === '第 2 屏 / 共 5 屏');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'screen-trigger');

    // 下拉切至第 5 屏 -> 下一屏禁用；焦点位于页面选择器内时 Alt+ArrowLeft 切回第 4 屏
    await page.locator('#screen-trigger').click();
    await page.locator('#screens button', { hasText: '第 5 屏' }).click();
    await page.locator('#screens:not([aria-busy])').waitFor({ state: 'attached' });
    assert.equal(await page.locator('#screen-readout').textContent(), '第 5 屏 / 共 5 屏');
    assert.equal(await page.locator('#next').isDisabled(), true);
    await page.locator('#screen-trigger').focus();
    await page.keyboard.press('Alt+ArrowLeft');
    await page.waitForFunction(() => document.getElementById('screen-readout')?.textContent === '第 4 屏 / 共 5 屏');

    // 3. 动态切到 12 屏长列表，直达第 12 屏，检查 1440 / 701 / 700 / 390 / 320 五档无溢出、无截断
    await setCount(12);
    assert.equal(await page.locator('#screen-readout').textContent(), '第 1 屏 / 共 12 屏');
    await page.locator('#screen-trigger').click();
    await page.locator('#screens button', { hasText: '第 12 屏' }).click();
    await page.waitForFunction(() => document.getElementById('screen-readout')?.textContent === '第 12 屏 / 共 12 屏');

    for (const width of [1440, 701, 700, 390, 320]) {
      await page.setViewportSize({ width, height: width <= 390 ? 640 : 860 });
      await page.waitForTimeout(60);
      const check = await page.evaluate(() => {
        const sc = document.querySelector('.screen-controls');
        const r = sc.getBoundingClientRect();
        const buttons = [...document.querySelectorAll('.bar button:not([hidden])')].filter((b) => b.offsetWidth > 0);
        const clipped = buttons.filter((b) => b.scrollWidth > b.clientWidth + 1).map((b) => b.id || b.textContent.trim());
        return {
          overflowX: document.documentElement.scrollWidth > window.innerWidth,
          scInBounds: r.left >= 0 && r.right <= window.innerWidth + 0.5 && sc.scrollWidth <= sc.clientWidth + 1,
          clipped,
        };
      });
      assert.equal(check.overflowX, false, `外窗 ${width}px 不应水平溢出`);
      assert.equal(check.scInBounds, true, `外窗 ${width}px 页面控件不应越界或截断`);
      assert.deepEqual(check.clipped, [], `外窗 ${width}px 不应出现按钮文字截断`);
    }
    await page.close();
  } finally {
    await browser.close();
    await new Promise((r) => srv.server.close(r));
  }
});
