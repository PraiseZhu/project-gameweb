// issue #353 回归：移动端 [data-width-panel] 弹窗用 CSS zoom 放大 .overlay-layout 时，
// measureLocale 与 getBoundingClientRect() 视觉像素比较的溢出/居中上限必须同乘 CSS zoom；
// 同时确保 zoom 放大弹窗内的真实高度/宽度溢出仍会被四步适配链拦截。
// 夹具为通用合成页面，不引用真实项目数据。
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { measureLocale } from '../src/e-multilang/e-check.mjs';
import { planAdjustments } from '../src/e-multilang/e-build.mjs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { skipWithoutPlaywright } from './helpers/env.mjs';

function makePage({ content, nowrap = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'issue353-'));
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<link rel="icon" href="data:,">
<style>
[hidden]{display:none!important}
html{font-size:calc(100vw / 7.2)}
html,body{margin:0;font-family:sans-serif}
.screen{position:relative;width:100vw;height:100vh;overflow:hidden}
#open-modal{position:absolute;left:8px;top:8px;font-size:14px}
.overlay{position:fixed;inset:0;display:grid;place-items:start stretch;background:rgba(0,0,0,.6);z-index:50;overflow:hidden}
.overlay-content{display:block;width:100%;max-height:100dvh;overflow-y:auto;overflow-x:hidden}
.overlay-layout{position:relative;display:block;width:calc(374 / 200 * 1rem);height:calc(1448 / 200 * 1rem);pointer-events:none}
#copy-width-panel{position:absolute;left:calc(4 / 200 * 1rem);top:calc(4 / 200 * 1rem);
  width:calc(67 / 200 * 1rem);height:calc(30 / 200 * 1rem);margin:0;
  --font-size:0.1340625rem;font-size:0.1340625rem;line-height:112.7%;color:#fff;${nowrap ? 'white-space:nowrap;' : ''}}
</style>
</head>
<body>
<div data-device="mobile">
<section class="screen is-current" data-screen="one" id="screen-one">
  <button id="open-modal" data-action type="button">Open</button>
  <div class="overlay" id="modal-1" data-width-panel="1" data-width-panel-frame-width="374" data-width-panel-frame-height="1448" hidden>
    <div class="overlay-content" data-overlay-content>
      <div class="overlay-layout">
        <p id="copy-width-panel">${content}</p>
      </div>
    </div>
  </div>
</section>
</div>
<script>
window.OnePageConfig = { actions: { 'open-modal': { type:'open-modal', targets:['modal-1'] } }, bindings:{}, social:{} };
const modal = document.getElementById('modal-1');
const content = modal.querySelector('.overlay-content');
const layout = modal.querySelector('.overlay-layout');
const frameWidth = Number(modal.dataset.widthPanelFrameWidth);
function syncWidthPanel() {
  const rootFont = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  const designWidth = frameWidth / 200 * rootFont;
  if (!(designWidth > 0) || !(content.clientWidth > 0)) return;
  const zoom = content.clientWidth / designWidth;
  if (Number.isFinite(zoom) && zoom > 0) layout.style.zoom = String(Math.round(zoom * 1000000) / 1000000);
}
document.getElementById('open-modal').addEventListener('click', () => { modal.hidden = false; syncWidthPanel(); });
window.addEventListener('resize', syncWidthPanel);
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') modal.hidden = true;
});
</script>
</body>
</html>`;
  writeFileSync(join(root, 'en.html'), html);
  const locale = {
    lang: 'en', tag: 'en',
    rows: [{ end: 'mobile', id: 'copy-width-panel', untranslated: true, box: { w: 67, h: 30 } }],
    rules: new Set(), lists: { adjustments: [] },
  };
  const meta = { ends: ['mobile'] };
  return { root, locale, meta, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

const panelRows = (measured) => measured
  .map((record) => ({ record, row: record.rows.find((row) => row.id === 'copy-width-panel') }))
  .filter(({ row }) => row);

test('issue #353 正例：zoom 放大弹窗内合法单行短词不误报溢出，适配链无动作',
  { skip: skipWithoutPlaywright() }, async () => {
    const fixture = makePage({ content: 'Hi', nowrap: true });
    try {
      const { browser } = await launchChromium();
      try {
        const measured = await measureLocale(browser, fixture.root, fixture.locale, fixture.meta);
        const rows = panelRows(measured);
        assert.equal(rows.length, 9, 'mobile 全部 9 个视口都应测到弹窗内文案');
        for (const { record, row } of rows) {
          assert.equal(row.overflowH, false,
            `${record.width}x${record.height} 合法单行短词不应报高度溢出：${JSON.stringify({ inkHeight: row.inkHeight, unit: row.unit })}`);
          assert.equal(row.overflowW, false,
            `${record.width}x${record.height} 合法单行短词不应报宽度溢出：${JSON.stringify({ inkWidth: row.inkWidth, unit: row.unit })}`);
          assert.equal(row.overflow, false, `${record.width}x${record.height} 不应标 overflow`);
        }
        assert.deepEqual(planAdjustments(fixture.locale, measured, 0), [], '正例不应产生 broken 或抛错');
      } finally {
        await browser.close();
      }
    } finally {
      fixture.cleanup();
    }
  });

test('issue #353 反例 1：zoom 放大弹窗内真实高度溢出仍被拦截，四步耗尽必抛错',
  { skip: skipWithoutPlaywright() }, async () => {
    const fixture = makePage({ content: 'AA<br>BB<br>CC<br>DD' });
    try {
      const { browser } = await launchChromium();
      try {
        const measured = await measureLocale(browser, fixture.root, fixture.locale, fixture.meta);
        const rows = panelRows(measured);
        assert.equal(rows.length, 9, 'mobile 全部 9 个视口都应测到弹窗内文案');
        for (const { record, row } of rows) {
          assert.equal(row.overflowH, true, `${record.width}x${record.height} 四行文案必须报高度溢出`);
        }
        let thrown = null;
        for (let round = 0; round < 5 && !thrown; round += 1) {
          try {
            const broken = planAdjustments(fixture.locale, measured, round);
            assert.ok(Array.isArray(broken) && broken.some((row) => row.id === 'copy-width-panel'),
              `第 ${round} 轮应把溢出行交给适配链`);
          } catch (error) {
            thrown = error;
          }
        }
        assert.ok(thrown, '四步用尽仍溢出必须抛出错误');
        assert.match(thrown.message, /排版适配链四步用尽仍溢出/);
      } finally {
        await browser.close();
      }
    } finally {
      fixture.cleanup();
    }
  });

test('issue #353 反例 2：zoom 放大弹窗内真实宽度溢出仍被拦截',
  { skip: skipWithoutPlaywright() }, async () => {
    const fixture = makePage({ content: 'MMMMMMMMMMMMMMMMMMMM', nowrap: true });
    try {
      const { browser } = await launchChromium();
      try {
        const measured = await measureLocale(browser, fixture.root, fixture.locale, fixture.meta);
        const rows = panelRows(measured);
        assert.equal(rows.length, 9, 'mobile 全部 9 个视口都应测到弹窗内文案');
        for (const { record, row } of rows) {
          assert.equal(row.overflowW, true, `${record.width}x${record.height} 超宽文案必须报宽度溢出`);
        }
        const broken = planAdjustments(fixture.locale, measured, 0);
        assert.ok(Array.isArray(broken) && broken.some((row) => row.id === 'copy-width-panel'),
          '宽度溢出必须进入 broken 交给适配链');
      } finally {
        await browser.close();
      }
    } finally {
      fixture.cleanup();
    }
  });
