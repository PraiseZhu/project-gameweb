// issue #379 回归：C2 对非旋转单行非 flex 文本输出 width:max-content + margin-left 左锚，
// 多语言译文比设计盒宽时盒模型纯向右撑大、视觉中心右偏。测量端必须按原设计盒中心判
// centerBreach 并以 alignDrift 驱动 box-grow 居中补偿；max-content 覆盖态（grown/flexAuto/
// flexPushRow/rotated/locked/variantPositioned）不得误报，门禁绝不放宽。
// 夹具均为通用合成数据，不引用任何真实项目数据或路径。
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { measureLocale } from '../src/e-multilang/e-check.mjs';
import { planAdjustments } from '../src/e-multilang/e-build.mjs';
import { evaluateAlignDrift } from '../src/e-multilang/locale-css-fit.mjs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { skipWithoutPlaywright } from './helpers/env.mjs';

const COPY_ID = 'copy-title';

// ── 纯 Node 几何判定正反例 ─────────────────────────────────────────────

test('issue #379 正例 1：both 方向 max-content 向右撑大，包络内仅 alignDrift，超包络同时 centerBreach', () => {
  const row = { box: { w: 838 }, hug: { direction: 'both', maxWidth: 1900 } };
  // KR：designW=838，box.width=1010（向右撑大 172），墨迹中心 505，原设计中心 419，右偏 86。
  // 包络半宽 950：ink.width/2 + |漂移| = 505 + 86 = 591 <= 950 → 未越包络。
  const kr = evaluateAlignDrift({
    row, visualUnit: 1,
    box: { x: 0, width: 1010 },
    ink: { left: 0, right: 1010, width: 1010 },
  });
  assert.equal(kr.maxContentExpanded, true);
  assert.equal(kr.alignDrift, true);
  assert.equal(kr.centerBreach, false);

  // EN：designW=838，box.width=1466，墨迹中心 733，原设计中心 419，右偏 314。
  // 733 + 314 = 1047 > 950 + 1 → 同时越包络。
  const en = evaluateAlignDrift({
    row, visualUnit: 1,
    box: { x: 0, width: 1466 },
    ink: { left: 0, right: 1466, width: 1466 },
  });
  assert.equal(en.maxContentExpanded, true);
  assert.equal(en.alignDrift, true);
  assert.equal(en.centerBreach, true);
});

test('issue #379 正例 2：left 方向向右撑大判 alignDrift；right 方向不误报', () => {
  const left = evaluateAlignDrift({
    row: { box: { w: 838 }, hug: { direction: 'left', maxWidth: 1900 } },
    visualUnit: 1,
    box: { x: 0, width: 1010 },
    ink: { left: 0, right: 1010, width: 1010 },
  });
  assert.equal(left.alignDrift, true);
  assert.equal(left.centerBreach, false);

  const right = evaluateAlignDrift({
    row: { box: { w: 838 }, hug: { direction: 'right', maxWidth: 1900 } },
    visualUnit: 1,
    box: { x: 0, width: 1010 },
    ink: { left: 0, right: 1010, width: 1010 },
  });
  assert.equal(right.alignDrift, false);
  assert.equal(right.centerBreach, false);
});

test('issue #379 正例 3：各覆盖态不误报 alignDrift；grown 后真实偏中仍严格 centerBreach', () => {
  for (const flag of ['grown', 'flexAuto', 'flexPushRow', 'rotated', 'locked', 'variantPositioned']) {
    const result = evaluateAlignDrift({
      row: { box: { w: 838 }, hug: { direction: 'both', maxWidth: 1900 }, [flag]: true },
      visualUnit: 1,
      box: { x: 0, width: 1466 },
      ink: { left: 0, right: 1466, width: 1466 },
    });
    assert.equal(result.maxContentExpanded, false, flag + ' 不应判 max-content 撑大');
    assert.equal(result.alignDrift, false, flag + ' 不应误报 alignDrift');
  }
  // grown 后 ink 真的偏离盒中心并越界：门禁绝不放宽，centerBreach 必须仍为 true。
  const breach = evaluateAlignDrift({
    row: { grown: true, box: { w: 838 }, hug: { direction: 'both', maxWidth: 1900 } },
    visualUnit: 1,
    box: { x: 0, width: 1010 },
    ink: { left: 1500, right: 2100, width: 600 },
  });
  assert.equal(breach.maxContentExpanded, false);
  assert.equal(breach.centerBreach, true);
});

function makeLocale({ direction = 'both', preRules = [] } = {}) {
  return {
    lang: 'kr', tag: 'kr',
    rows: [{
      end: 'pc', id: COPY_ID, screen: 's1', parent: 'p1', role: 'copy',
      box: { w: 838, h: 100 }, ceiling: { w: 1900, h: 100 },
      hug: { direction, maxWidth: 1900 },
    }],
    rules: new Set(preRules), lists: { adjustments: [] },
  };
}

function observation({ direction = 'both', overflowW = true } = {}) {
  return [{
    end: 'pc', state: 's1', rows: [{
      id: COPY_ID, end: 'pc', screen: 's1', parent: 'p1', role: 'copy',
      box: { w: 838, h: 100 }, ceiling: { w: 1900, h: 100 },
      hug: { direction, maxWidth: 1900 },
      fontLoaded: true, fontPx: 16, designFontPx: 16, fontSource: 16, unit: 1,
      overflow: overflowW, overflowW, overflowH: false,
      occluded: false, occludedRects: 0, occludedOutsideRects: 0,
    }],
  }];
}

test('issue #379 正例 4：planAdjustments both 写 box-grow 居中补偿 (factor 0.5)，left factor 1，仍溢出续走 semantic-wrap', () => {
  const locale = makeLocale({ direction: 'both' });
  const broken0 = planAdjustments(locale, observation(), 0);
  assert.ok(broken0.some((row) => row.id === COPY_ID));
  const growRule = [...locale.rules].find((rule) => rule.includes('width:calc(var(--width) *'));
  assert.ok(growRule, 'step 0 应写出 box-grow 宽度规则');
  assert.ok(growRule.includes('margin-left:calc(var(--margin-left, 0px) - (var(--width) * 0.6337))'),
    'both 方向按 0.5 因子左移补偿且兼容无 --margin-left 定义节点');
  assert.ok(growRule.includes('text-align:center'), 'both 方向同步写出居中声明');
  assert.equal(locale.rows[0].grown, true);

  const broken1 = planAdjustments(locale, observation(), 1);
  assert.ok(broken1.some((row) => row.id === COPY_ID));
  const wrapRule = [...locale.rules].find((rule) => rule.includes('white-space:pre-wrap'));
  assert.ok(wrapRule, '仍溢出应继续进入 step 1 semantic-wrap');
  assert.ok(!wrapRule.includes('width:var(--width)'), '不得覆盖 box-grow 已扩宽 width');

  const left = makeLocale({ direction: 'left' });
  planAdjustments(left, observation({ direction: 'left' }), 0);
  const leftRule = [...left.rules].find((rule) => rule.includes('width:calc(var(--width) *'));
  assert.ok(leftRule.includes('margin-left:calc(var(--margin-left, 0px) - (var(--width) * 1.2673))'),
    'left 方向按 1 因子全量左移');
  assert.ok(leftRule.includes('text-align:right'), 'left 方向同步写出右对齐贴住右锚点');

  const right = makeLocale({ direction: 'right' });
  planAdjustments(right, observation({ direction: 'right' }), 0);
  const rightRule = [...right.rules].find((rule) => rule.includes('width:calc(var(--width) *'));
  assert.ok(rightRule, 'right 方向仍应写出 box-grow 宽度规则');
  assert.ok(!rightRule.includes('margin-left'), 'right 方向不写 margin-left');
  assert.ok(!rightRule.includes('text-align'), 'right 方向不改 text-align');
});

test('issue #379 反例：四步耗尽仍溢出，第 5 次调用严格抛错', () => {
  const locale = makeLocale();
  planAdjustments(locale, observation(), 0);
  planAdjustments(locale, observation(), 1);
  planAdjustments(locale, observation(), 2);
  planAdjustments(locale, observation(), 3);
  assert.deepEqual(locale.lists.adjustments.map((item) => item.kind),
    ['box-grow', 'semantic-wrap', 'letter-spacing', 'font-scale']);
  assert.throws(() => planAdjustments(locale, observation(), 4), /四步用尽仍溢出（轮次耗尽）/);
});

// ── Chromium 隔离浏览器正反例 ──────────────────────────────────────────

function makeBrowserFixture({ text, direction = 'both', textAlign = 'center', absolute = false, wrapLeftRem = 0 }) {
  const root = mkdtempSync(join(tmpdir(), 'issue379-'));
  const writeHtml = (extraCss = '') => {
    const positionCss = absolute
      ? `position:absolute;left:2.655rem;top:0;`
      : `display:grid;grid-area:1/1;align-self:start;justify-self:start;\n  --margin-left:2.655rem;margin-left:var(--margin-left);`;
    const html = `<!doctype html>
<html lang="kr">
<head>
<meta charset="utf-8">
<link rel="icon" href="data:,">
<style>
[hidden]{display:none!important}
html{font-size:calc(100vw / 19.2)}
html,body{margin:0;font-family:monospace}
.screen{position:relative;width:100vw;height:100vh;overflow:hidden}
#title-wrap{position:absolute;left:${wrapLeftRem}rem;top:calc(100 / 200 * 1rem);
  width:calc(1900 / 200 * 1rem);height:calc(100 / 200 * 1rem)}
#${COPY_ID}{${positionCss}
  --width:4.19rem;width:var(--width);
  --height:0.43rem;height:var(--height);
  --font-size:0.16rem;font-size:var(--font-size);
  text-align:${textAlign};white-space:pre;
  width:max-content;min-width:var(--width);}
${extraCss}
</style>
</head>
<body>
<div data-device="pc">
<section class="screen is-current" data-screen="s1" id="s1">
  <div id="title-wrap"><p id="${COPY_ID}">${text}</p></div>
</section>
</div>
<script>window.OnePageConfig = { actions:{}, bindings:{}, social:{} };</script>
</body>
</html>`;
    writeFileSync(join(root, 'kr.html'), html);
  };
  writeHtml();
  const locale = {
    lang: 'kr', tag: 'kr',
    rows: [{
      end: 'pc', id: COPY_ID, screen: 's1', parent: 'p1', role: 'copy',
      box: { w: 838, h: 86 }, ceiling: { w: 1900, h: 86 },
      hug: { direction, maxWidth: 1900 }, untranslated: true,
    }],
    rules: new Set(), lists: { adjustments: [] },
  };
  const meta = { ends: ['pc'] };
  return {
    root, locale, meta, writeHtml,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

const rowsOf = (measured) => measured
  .map((record) => ({ record, row: record.rows.find((row) => row.id === COPY_ID) }))
  .filter(({ row }) => row);

// 原设计中心：wrapLeft + margin-left 2.655rem + width 4.19rem / 2 = wrapLeft + 4.75rem
// 原设计右缘：wrapLeft + 2.655rem + 4.19rem = wrapLeft + 6.845rem（root = 100vw/19.2）。
const expectedCenterPx = (record, wrapLeftRem = 0) => (wrapLeftRem + 4.75) * record.width / 19.2;
const expectedRightPx = (record, wrapLeftRem = 0) => (wrapLeftRem + 6.845) * record.width / 19.2;

test('issue #379 Chromium 正例：EN 超包络 / KR 包络内，box-grow 后恢复零漂移居中',
  { skip: skipWithoutPlaywright() }, async () => {
    for (const { text, centerBreach } of [
      { text: 'M'.repeat(58), centerBreach: false }, // KR 形态：包络内，仅 alignDrift
      { text: 'M'.repeat(90), centerBreach: true }, // EN 形态：超包络，centerBreach + alignDrift
    ]) {
      const fixture = makeBrowserFixture({ text });
      try {
        const { browser } = await launchChromium();
        try {
          // 基线：C2 max-content + 左锚 margin-left，视觉中心右偏、出现溢出信号。
          const measured0 = await measureLocale(browser, fixture.root, fixture.locale, fixture.meta);
          const rows0 = rowsOf(measured0);
          assert.ok(rows0.length > 0, '应测到目标文案');
          for (const { record, row } of rows0) {
            assert.equal(row.alignDrift, true, `${record.width}x${record.height} 基线应判 alignDrift`);
            assert.equal(row.centerBreach, centerBreach, `${record.width}x${record.height} 基线 centerBreach 应符合包络判定`);
            assert.equal(row.overflowW, true, `${record.width}x${record.height} 基线应宽度溢出`);
            const inkCx = (row.inkLeft + row.inkRight) / 2;
            assert.ok(inkCx > expectedCenterPx(record) + 2,
              `${record.width}x${record.height} 基线墨迹中心应明显右偏原设计中心`);
          }

          // round 0：box-grow 居中补偿。
          planAdjustments(fixture.locale, measured0, 0);
          const growRule = [...fixture.locale.rules].find((rule) => rule.includes('width:calc(var(--width) *'));
          assert.ok(growRule, 'step 0 应写出 box-grow 宽度规则');

          fixture.writeHtml([...fixture.locale.rules].join('\n'));
          const measured1 = await measureLocale(browser, fixture.root, fixture.locale, fixture.meta);
          for (const { record, row } of rowsOf(measured1)) {
            assert.equal(row.alignDrift, false, `${record.width}x${record.height} 撑大后 alignDrift 应消失`);
            assert.equal(row.centerBreach, false, `${record.width}x${record.height} 撑大后 centerBreach 应消失`);
            assert.equal(row.overflowW, false, `${record.width}x${record.height} 撑大后应收敛`);
            const inkCx = (row.inkLeft + row.inkRight) / 2;
            assert.ok(Math.abs(inkCx - expectedCenterPx(record)) <= 1.5,
              `${record.width}x${record.height} 墨迹应回到原设计中心（${inkCx} vs ${expectedCenterPx(record)}）`);
          }
        } finally {
          await browser.close();
        }
      } finally {
        fixture.cleanup();
      }
    }
  });

test('issue #379 Chromium 正例 1：both 但初始 text-align:left（2122:12940 同型），box-grow 后居中恢复',
  { skip: skipWithoutPlaywright() }, async () => {
    const fixture = makeBrowserFixture({ text: 'M'.repeat(58), direction: 'both', textAlign: 'left' });
    try {
      const { browser } = await launchChromium();
      try {
        const measured0 = await measureLocale(browser, fixture.root, fixture.locale, fixture.meta);
        const rows0 = rowsOf(measured0);
        assert.ok(rows0.length > 0, '应测到目标文案');
        assert.ok(rows0.every(({ row }) => row.overflowW && row.alignDrift), '基线应判 alignDrift 并溢出');
        planAdjustments(fixture.locale, measured0, 0);
        fixture.writeHtml([...fixture.locale.rules].join('\n'));
        const measured1 = await measureLocale(browser, fixture.root, fixture.locale, fixture.meta);
        const rows1 = rowsOf(measured1);
        assert.ok(rows1.length > 0, '应测到目标文案');
        for (const { record, row } of rows1) {
          assert.equal(row.alignDrift, false, `${record.width}x${record.height} 撑大后 alignDrift 应消失`);
          assert.equal(row.centerBreach, false, `${record.width}x${record.height} 撑大后 centerBreach 应消失`);
          assert.equal(row.overflowW, false, `${record.width}x${record.height} 撑大后应收敛`);
          const inkCx = (row.inkLeft + row.inkRight) / 2;
          assert.ok(Math.abs(inkCx - expectedCenterPx(record)) <= 1.5,
            `${record.width}x${record.height} 文本应真正居中（${inkCx} vs ${expectedCenterPx(record)}）`);
        }
      } finally {
        await browser.close();
      }
    } finally {
      fixture.cleanup();
    }
  });

test('issue #379 Chromium 正例 2：left 且初始 text-align:left，box-grow 后墨迹右缘保持原设计右缘',
  { skip: skipWithoutPlaywright() }, async () => {
    const wrapLeftRem = 3;
    const fixture = makeBrowserFixture({ text: 'M'.repeat(58), direction: 'left', textAlign: 'left', wrapLeftRem });
    try {
      const { browser } = await launchChromium();
      try {
        const measured0 = await measureLocale(browser, fixture.root, fixture.locale, fixture.meta);
        const rows0 = rowsOf(measured0);
        assert.ok(rows0.length > 0, '应测到目标文案');
        assert.ok(rows0.every(({ row }) => row.overflowW && row.alignDrift), '基线应判 alignDrift 并溢出');
        planAdjustments(fixture.locale, measured0, 0);
        fixture.writeHtml([...fixture.locale.rules].join('\n'));
        const measured1 = await measureLocale(browser, fixture.root, fixture.locale, fixture.meta);
        const rows1 = rowsOf(measured1);
        assert.ok(rows1.length > 0, '应测到目标文案');
        for (const { record, row } of rows1) {
          assert.equal(row.alignDrift, false, `${record.width}x${record.height} 撑大后 alignDrift 应消失`);
          assert.equal(row.overflowW, false, `${record.width}x${record.height} 撑大后应收敛`);
          assert.ok(Math.abs(row.inkRight - expectedRightPx(record, wrapLeftRem)) <= 1.5,
            `${record.width}x${record.height} 墨迹右缘应贴住原设计右缘（${row.inkRight} vs ${expectedRightPx(record, wrapLeftRem)}）`);
        }
      } finally {
        await browser.close();
      }
    } finally {
      fixture.cleanup();
    }
  });

test('issue #379 Chromium 正例 3：无 --margin-left 的绝对定位节点，var fallback 生效并居中恢复',
  { skip: skipWithoutPlaywright() }, async () => {
    const fixture = makeBrowserFixture({ text: 'M'.repeat(58), direction: 'both', textAlign: 'center', absolute: true });
    try {
      const { browser } = await launchChromium();
      try {
        const measured0 = await measureLocale(browser, fixture.root, fixture.locale, fixture.meta);
        const rows0 = rowsOf(measured0);
        assert.ok(rows0.length > 0, '应测到目标文案');
        assert.ok(rows0.every(({ row }) => row.overflowW && row.alignDrift), '基线应判 alignDrift 并溢出');
        planAdjustments(fixture.locale, measured0, 0);
        const growRule = [...fixture.locale.rules].find((rule) => rule.includes('width:calc(var(--width) *'));
        assert.ok(growRule.includes('var(--margin-left, 0px)'), '补偿规则必须带 0px fallback');
        fixture.writeHtml([...fixture.locale.rules].join('\n'));
        const measured1 = await measureLocale(browser, fixture.root, fixture.locale, fixture.meta);
        const rows1 = rowsOf(measured1);
        assert.ok(rows1.length > 0, '应测到目标文案');
        for (const { record, row } of rows1) {
          assert.equal(row.alignDrift, false, `${record.width}x${record.height} 撑大后 alignDrift 应消失`);
          assert.equal(row.overflowW, false, `${record.width}x${record.height} 撑大后应收敛`);
          const inkCx = (row.inkLeft + row.inkRight) / 2;
          assert.ok(Math.abs(inkCx - expectedCenterPx(record)) <= 1.5,
            `${record.width}x${record.height} 绝对定位节点应居中（${inkCx} vs ${expectedCenterPx(record)}）`);
        }
      } finally {
        await browser.close();
      }
    } finally {
      fixture.cleanup();
    }
  });

test('issue #379 Chromium 反例：超长文本超 ceiling.w，box-grow 后不放宽门禁，仍需 semantic-wrap',
  { skip: skipWithoutPlaywright() }, async () => {
    const fixture = makeBrowserFixture({ text: 'M'.repeat(200) });
    try {
      const { browser } = await launchChromium();
      try {
        const measured0 = await measureLocale(browser, fixture.root, fixture.locale, fixture.meta);
        const rows0 = rowsOf(measured0);
        assert.ok(rows0.length > 0, '应测到超长文本');
        assert.ok(rows0.every(({ row }) => row.overflowW), '基线必须真实宽度溢出');

        planAdjustments(fixture.locale, measured0, 0);
        assert.ok([...fixture.locale.rules].some((rule) => rule.includes('width:calc(var(--width) *')),
          'step 0 应写出 box-grow 宽度规则');
        fixture.writeHtml([...fixture.locale.rules].join('\n'));
        const measured1 = await measureLocale(browser, fixture.root, fixture.locale, fixture.meta);
        const rows1 = rowsOf(measured1);
        assert.ok(rows1.length > 0, '应测到超长文本');
        assert.ok(rows1.every(({ row }) => row.overflowW), '撑到 ceiling 仍超宽溢出不得放行');

        planAdjustments(fixture.locale, measured1, 1);
        const wrap = [...fixture.locale.rules].find((rule) => rule.includes('white-space:pre-wrap'));
        assert.ok(wrap, '应继续推进 semantic-wrap');
        assert.ok(!wrap.includes('width:var(--width)'), '不得覆盖 box-grow 已写宽度');
      } finally {
        await browser.close();
      }
    } finally {
      fixture.cleanup();
    }
  });
