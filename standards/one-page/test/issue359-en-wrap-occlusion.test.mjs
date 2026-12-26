// issue #359 回归：en 移动端换行溢出驱动遮挡跨 box-grow 全链自愈；
// 四步耗尽仍遮挡必拦；真 z-order 盒内压字维持硬停；浏览器实测 grown 参考盒按原设计盒内收。
// 单元用例与浏览器夹具均为通用合成数据，不引用真实项目数据。
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { measureLocale } from '../src/e-multilang/e-check.mjs';
import { planAdjustments } from '../src/e-multilang/e-build.mjs';
import { fitGroup } from '../src/e-multilang/locale-css-fit.mjs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { skipWithoutPlaywright } from './helpers/env.mjs';

const COPY_ID = 'copy-mobile-wrap-body';

function makeLocale() {
  return {
    lang: 'en', tag: 'en',
    rows: [{
      end: 'mobile', id: COPY_ID, screen: 's1', parent: 'p1', role: 'copy',
      box: { w: 680, h: 68 }, ceiling: { w: 750, h: 181 },
      hug: { direction: 'left', maxWidth: 750 },
    }],
    rules: new Set(), lists: { adjustments: [] },
  };
}

function syntheticObservation({ grown = false, occluded = true, occludedOutsideRects = 2, overflow = false } = {}) {
  return [{
    end: 'mobile', state: 's1', rows: [{
      id: COPY_ID, end: 'mobile', screen: 's1', parent: 'p1', role: 'copy',
      box: { w: 680, h: 68 }, ceiling: { w: 750, h: 181 },
      hug: { direction: 'left', maxWidth: 750 }, grown,
      fontLoaded: true, fontPx: 16, designFontPx: 16, fontSource: 16, unit: 1,
      overflow, overflowW: overflow, overflowH: false,
      occluded, occludedRects: occluded ? 1 : 0, occludedOutsideRects,
    }],
  }];
}

test('issue #359 正例 1：溢出驱动遮挡跨 box-grow 全链自愈，每轮按序推进步骤', () => {
  const locale = makeLocale();

  const broken0 = planAdjustments(locale,
    syntheticObservation({ grown: false, occluded: true, occludedOutsideRects: 2 }), 0);
  assert.ok(Array.isArray(broken0) && broken0.some((row) => row.id === COPY_ID), 'attempt0 应进入适配链');
  assert.equal(locale.rows[0].grown, true, 'step 0 应标记 grown');
  assert.ok([...locale.rules].some((rule) => rule.includes('height:calc(var(--height) *')),
    'step 0 应写出 box-grow 高度规则');
  assert.ok(locale.lists.adjustments.some((item) => item.kind === 'box-grow'));

  const broken1 = planAdjustments(locale,
    syntheticObservation({ grown: true, occluded: true, occludedOutsideRects: 1 }), 1);
  assert.ok(Array.isArray(broken1) && broken1.some((row) => row.id === COPY_ID),
    'attempt1 溢出驱动遮挡不得触发 zOrderOccluded，应推进 step 1');
  assert.ok([...locale.rules].some((rule) => rule.includes('white-space:pre-wrap')),
    'step 1 应写出 semantic-wrap 规则');

  const broken2 = planAdjustments(locale,
    syntheticObservation({ grown: true, occluded: true, occludedOutsideRects: 1 }), 2);
  assert.ok(Array.isArray(broken2) && broken2.some((row) => row.id === COPY_ID), 'attempt2 应推进 step 2');
  assert.ok([...locale.rules].some((rule) => rule.includes('letter-spacing:calc(var(--font-size) * -0.02)')),
    'step 2 应写出 letter-spacing 规则');

  const broken3 = planAdjustments(locale,
    syntheticObservation({ grown: true, occluded: true, occludedOutsideRects: 1 }), 3);
  assert.ok(Array.isArray(broken3) && broken3.some((row) => row.id === COPY_ID), 'attempt3 应推进 step 3');
  assert.ok([...locale.rules].some((rule) => rule.includes('font-size:calc(var(--font-size) * 0.75)')),
    'step 3 应生成 font-size:calc(var(--font-size) * 0.75)');

  const healed = planAdjustments(locale,
    syntheticObservation({ grown: true, occluded: false, occludedOutsideRects: 0 }), 4);
  assert.deepEqual(healed, [], 'attempt4 自愈后返回 []');
});

test('issue #359 正例 2：四步耗尽仍遮挡必须拦截（轮次耗尽）', () => {
  const locale = makeLocale();
  planAdjustments(locale, syntheticObservation({ grown: false, occluded: true, occludedOutsideRects: 2 }), 0);
  planAdjustments(locale, syntheticObservation({ grown: true, occluded: true, occludedOutsideRects: 1 }), 1);
  planAdjustments(locale, syntheticObservation({ grown: true, occluded: true, occludedOutsideRects: 1 }), 2);
  planAdjustments(locale, syntheticObservation({ grown: true, occluded: true, occludedOutsideRects: 1 }), 3);
  assert.throws(
    () => planAdjustments(locale, syntheticObservation({ grown: true, occluded: true, occludedOutsideRects: 1 }), 4),
    /排版适配链四步用尽仍溢出（轮次耗尽）/);
});

test('issue #359 反例：真 z-order 盒内压字（occludedOutsideRects === 0）必硬停，fitGroup 不放行', () => {
  for (const grown of [false, true]) {
    const locale = makeLocale();
    assert.throws(
      () => planAdjustments(locale, syntheticObservation({ grown, occluded: true, occludedOutsideRects: 0 }), 0),
      /外语文案被遮挡/,
      `grown=${grown} 盒内遮挡必须立即 throw`);
    const row = {
      id: COPY_ID, fontPx: 16, overflow: false,
      occluded: true, occludedOutsideRects: 0,
    };
    assert.deepEqual(fitGroup([row]), [], `grown=${grown} 盒内遮挡 fitGroup 必须返回 []`);
  }
});

function makeBrowserPage({ mode }) {
  const root = mkdtempSync(join(tmpdir(), 'issue359-'));
  const positive = mode === 'outside';
  const occluder = positive
    // 正例：z-index:3 指示点压在原设计盒底缘之外的第 3 行墨迹。
    ? `<div id="indicator" style="position:absolute;left:calc(35 / 200 * 1rem);top:calc(742 / 200 * 1rem);width:calc(680 / 200 * 1rem);height:calc(40 / 200 * 1rem);background:#000;z-index:3"></div>`
    // 反例：z-index:3 遮罩压在原设计盒内部的第 1 行墨迹。
    : `<div id="mask" style="position:absolute;left:calc(35 / 200 * 1rem);top:calc(604 / 200 * 1rem);width:calc(680 / 200 * 1rem);height:calc(32 / 200 * 1rem);background:#000;z-index:3"></div>`;
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<link rel="icon" href="data:,">
<style>
[hidden]{display:none!important}
html{font-size:calc(100vw / 3.75)}
html,body{margin:0;font-family:sans-serif}
.screen{position:relative;width:100vw;height:100vh;overflow:hidden}
#${COPY_ID}{position:absolute;left:calc(35 / 200 * 1rem);top:calc(600 / 200 * 1rem);
  width:calc(680 / 200 * 1rem);height:calc(181 / 200 * 1rem);margin:0;
  --font-size:calc(48 / 200 * 1rem);
  font-size:calc(48 / 200 * 1rem);line-height:calc(60 / 200 * 1rem);color:#000;white-space:normal;word-break:normal}
</style>
</head>
<body>
<div data-device="mobile">
<section class="screen is-current" data-screen="s1" id="s1">
  <p id="${COPY_ID}">First line<br>Second line<br>Third line</p>
  ${occluder}
</section>
</div>
<script>
window.OnePageConfig = { actions:{}, bindings:{}, social:{} };
</script>
</body>
</html>`;
  writeFileSync(join(root, 'en.html'), html);
  const locale = {
    lang: 'en', tag: 'en',
    rows: [{
      end: 'mobile', id: COPY_ID, screen: 's1', parent: 'p1', role: 'copy',
      box: { w: 680, h: 68 }, ceiling: { w: 750, h: 181 },
      hug: { direction: 'left', maxWidth: 750 }, grown: true, untranslated: true,
    }],
    rules: new Set(), lists: { adjustments: [] },
  };
  const meta = { ends: ['mobile'] };
  return { root, locale, meta, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

const copyRows = (measured) => measured
  .map((record) => ({ record, row: record.rows.find((row) => row.id === COPY_ID) }))
  .filter(({ row }) => row);

test('issue #359 浏览器正例：grown 撑大后第 3 行超出原设计盒压到 z-index:3 兄弟仍判溢出驱动遮挡',
  { skip: skipWithoutPlaywright() }, async () => {
    const fixture = makeBrowserPage({ mode: 'outside' });
    try {
      const { browser } = await launchChromium();
      try {
        const measured = await measureLocale(browser, fixture.root, fixture.locale, fixture.meta);
        const rows = copyRows(measured);
        assert.ok(rows.length > 0, '应测到目标文案');
        for (const { record, row } of rows) {
          assert.equal(row.overflow, false,
            `${record.width}x${record.height} 不应标 overflow：${JSON.stringify({ overflowW: row.overflowW, overflowH: row.overflowH })}`);
          assert.equal(row.occluded, true, `${record.width}x${record.height} 第 3 行被遮挡必须报 occluded`);
          assert.ok(row.occludedOutsideRects > 0,
            `${record.width}x${record.height} 超出原设计盒的遮挡必须计入 occludedOutsideRects（实际 ${row.occludedOutsideRects}）`);
        }
        const broken = planAdjustments(fixture.locale, measured, 0);
        assert.ok(Array.isArray(broken) && broken.some((row) => row.id === COPY_ID),
          '溢出驱动遮挡应放宽给适配链而非硬停');
      } finally {
        await browser.close();
      }
    } finally {
      fixture.cleanup();
    }
  });

test('issue #359 浏览器反例：grown 撑大后 z-index:3 遮罩压在原设计盒内部仍必须硬停',
  { skip: skipWithoutPlaywright() }, async () => {
    const fixture = makeBrowserPage({ mode: 'inside' });
    try {
      const { browser } = await launchChromium();
      try {
        const measured = await measureLocale(browser, fixture.root, fixture.locale, fixture.meta);
        const rows = copyRows(measured);
        assert.ok(rows.length > 0, '应测到目标文案');
        for (const { record, row } of rows) {
          assert.equal(row.overflow, false,
            `${record.width}x${record.height} 不应标 overflow：${JSON.stringify({ overflowW: row.overflowW, overflowH: row.overflowH })}`);
          assert.equal(row.occluded, true, `${record.width}x${record.height} 盒内被遮必须报 occluded`);
          assert.equal(row.occludedOutsideRects, 0,
            `${record.width}x${record.height} 原设计盒内被遮不得计入 occludedOutsideRects`);
        }
        assert.throws(() => planAdjustments(fixture.locale, measured, 0), /外语文案被遮挡/);
      } finally {
        await browser.close();
      }
    } finally {
      fixture.cleanup();
    }
  });
