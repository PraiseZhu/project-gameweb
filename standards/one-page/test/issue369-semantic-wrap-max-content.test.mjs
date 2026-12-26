// issue #369 回归：C2 渲染器对单行文案遗留 width:max-content，semantic-wrap 必须
// 同时写出 width:var(--width) 覆盖它，否则 pre-wrap 在 max-content 下完全不折行；
// 已有有效宽度约束（box-grow 扩宽 / max-width / 变体布局 width）不得被覆盖；
// 四步耗尽仍严格抛错。夹具均为通用合成数据，不引用任何真实项目数据或路径。
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { measureLocale } from '../src/e-multilang/e-check.mjs';
import { planAdjustments } from '../src/e-multilang/e-build.mjs';
import { localeSelector } from '../src/e-multilang/locale-css-fit.mjs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { skipWithoutPlaywright } from './helpers/env.mjs';

const COPY_ID = 'copy-nav';

function makeLocale({ ceiling = { h: 319 }, box = { w: 272, h: 98 }, preRules = [] } = {}) {
  return {
    lang: 'kr', tag: 'kr',
    rows: [{
      end: 'pc', id: COPY_ID, screen: 's1', parent: 'p1', role: 'copy',
      box, ceiling,
    }],
    rules: new Set(preRules), lists: { adjustments: [] },
  };
}

function observation({ overflowW = true, overflowH = false, occluded = false, box = { w: 272, h: 98 }, ceiling = { h: 319 } } = {}) {
  return [{
    end: 'pc', state: 's1', rows: [{
      id: COPY_ID, end: 'pc', screen: 's1', parent: 'p1', role: 'copy',
      box, ceiling,
      fontLoaded: true, fontPx: 16, designFontPx: 16, fontSource: 16, unit: 1,
      overflow: overflowW || overflowH, overflowW, overflowH,
      occluded, occludedRects: occluded ? 1 : 0, occludedOutsideRects: 0,
    }],
  }];
}

const wrapRule = (locale) => [...locale.rules].find((rule) => rule.includes('white-space:pre-wrap'));

test('issue #369 正例 1：仅扩高无 ceiling.w，box-grow 只扩高，semantic-wrap 补 width:var(--width)', () => {
  const locale = makeLocale();
  const broken0 = planAdjustments(locale, observation(), 0);
  assert.ok(broken0.some((row) => row.id === COPY_ID), 'attempt0 应进入适配链');
  const growRule = [...locale.rules].find((rule) => rule.includes('height:calc(var(--height) *'));
  assert.ok(growRule, 'step 0 应写出 box-grow 高度规则');
  assert.ok(!growRule.includes('width:'), '无 ceiling.w 时 box-grow 不得写 width');
  assert.equal(locale.rows[0].grown, true);
  assert.ok(locale.lists.adjustments.some((item) => item.kind === 'box-grow'));

  const broken1 = planAdjustments(locale, observation(), 1);
  assert.ok(broken1.some((row) => row.id === COPY_ID), 'attempt1 应推进 semantic-wrap');
  const rule = wrapRule(locale);
  assert.ok(rule, 'step 1 应写出 semantic-wrap 规则');
  assert.ok(rule.includes('white-space:pre-wrap'));
  assert.ok(rule.includes('width:var(--width)'), '必须覆盖遗留 width:max-content');
  assert.ok(locale.lists.adjustments.some((item) => item.kind === 'semantic-wrap'));
});

test('issue #369 正例 2：无 ceiling 跳过 box-grow，attempt0 直接进入 semantic-wrap 并写 width:var(--width)', () => {
  const locale = makeLocale({ ceiling: null });
  const broken = planAdjustments(locale, observation({ ceiling: null }), 0);
  assert.ok(broken.some((row) => row.id === COPY_ID));
  assert.equal(locale.lists.adjustments.some((item) => item.kind === 'box-grow'), false, '无 ceiling 不得走 box-grow');
  assert.equal(locale.lists.adjustments[0]?.kind, 'semantic-wrap', '应直接进入 semantic-wrap');
  const rule = wrapRule(locale);
  assert.ok(rule);
  assert.ok(rule.includes('width:var(--width)'));
});

test('issue #369 正例 3(a)：box-grow 已扩宽时不覆盖已有 width:calc(...)', () => {
  const locale = makeLocale({ ceiling: { w: 400, h: 319 } });
  planAdjustments(locale, observation({ ceiling: { w: 400, h: 319 } }), 0);
  const growRule = [...locale.rules].find((rule) => rule.includes('width:calc(var(--width) *'));
  assert.ok(growRule, 'box-grow 应写出 width:calc(...)');
  planAdjustments(locale, observation({ ceiling: { w: 400, h: 319 } }), 1);
  const rule = wrapRule(locale);
  assert.ok(rule, 'step 1 应写出 semantic-wrap 规则');
  assert.ok(!rule.includes('width:var(--width)'), '不得覆盖 box-grow 已扩宽 width');
});

test('issue #369 正例 3(b)：已有 flexPushRow 规则 width:max-content;max-width:2.5rem 时不写 width:var(--width)', () => {
  const selector = localeSelector('kr', COPY_ID);
  const locale = makeLocale({ ceiling: null, preRules: [selector + '{width:max-content;max-width:2.5rem}'] });
  planAdjustments(locale, observation({ ceiling: null }), 0);
  const rule = wrapRule(locale);
  assert.ok(rule);
  assert.ok(!rule.includes('width:var(--width)'), 'max-width 已是有效宽度约束，不得覆盖');
});

test('issue #369 正例 3(c)：已有变体布局绝对 width:1.800000rem 时不写 width:var(--width)', () => {
  const selector = localeSelector('kr', COPY_ID);
  const locale = makeLocale({ ceiling: null, preRules: [selector + '{width:1.800000rem}'] });
  planAdjustments(locale, observation({ ceiling: null }), 0);
  const rule = wrapRule(locale);
  assert.ok(rule);
  assert.ok(!rule.includes('width:var(--width)'), '变体布局宽度已是有效约束，不得覆盖');
});

test('issue #369 正例 3(d)：仅有 width:max-content;min-width:var(--width) 无 max-width 时必须写 width:var(--width)', () => {
  const selector = localeSelector('kr', COPY_ID);
  const locale = makeLocale({ ceiling: null, preRules: [selector + '{width:max-content;min-width:var(--width)}'] });
  planAdjustments(locale, observation({ ceiling: null }), 0);
  const rule = wrapRule(locale);
  assert.ok(rule);
  assert.ok(rule.includes('width:var(--width)'), 'max-content 不算有效约束，必须覆盖');
});

test('issue #369 反例：四步耗尽仍溢出，第 5 次调用必须严格抛错', () => {
  const locale = makeLocale();
  planAdjustments(locale, observation(), 0);
  planAdjustments(locale, observation(), 1);
  planAdjustments(locale, observation(), 2);
  planAdjustments(locale, observation(), 3);
  const kinds = locale.lists.adjustments.map((item) => item.kind);
  assert.deepEqual(kinds, ['box-grow', 'semantic-wrap', 'letter-spacing', 'font-scale']);
  assert.throws(
    () => planAdjustments(locale, observation(), 4),
    /排版适配链四步用尽仍溢出（轮次耗尽）/);
});

// ── Chromium 隔离浏览器正反例 ──────────────────────────────────────────

function makeBrowserFixture({ text }) {
  const root = mkdtempSync(join(tmpdir(), 'issue369-'));
  const writeHtml = (extraCss = '') => {
    const html = `<!doctype html>
<html lang="kr">
<head>
<meta charset="utf-8">
<link rel="icon" href="data:,">
<style>
[hidden]{display:none!important}
html{font-size:calc(100vw / 19.2)}
html,body{margin:0;font-family:sans-serif}
.screen{position:relative;width:100vw;height:100vh;overflow:hidden}
#nav-list{position:absolute;left:calc(94 / 200 * 1rem);top:calc(200 / 200 * 1rem);
  width:calc(366 / 200 * 1rem);height:calc(98 / 200 * 1rem)}
#${COPY_ID}{position:absolute;left:0;top:0;margin:0;color:#000;
  --width:1.36rem;width:var(--width);
  --height:0.49rem;height:var(--height);
  --font-size:0.34rem;font-size:var(--font-size);
  --leading:143.7%;line-height:var(--leading);
  white-space:pre;width:max-content;min-width:var(--width);}
${extraCss}
</style>
</head>
<body>
<div data-device="pc">
<section class="screen is-current" data-screen="s1" id="s1">
  <div id="nav-list"><p id="${COPY_ID}">${text}</p></div>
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
      box: { w: 272, h: 98 }, ceiling: { h: 319 }, untranslated: true,
    }],
    rules: new Set(), lists: { adjustments: [] },
  };
  const meta = { ends: ['pc'] };
  return {
    root, locale, meta, writeHtml,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

const navRows = (measured) => measured
  .map((record) => ({ record, row: record.rows.find((row) => row.id === COPY_ID) }))
  .filter(({ row }) => row);

test('issue #369 Chromium 正例：pre-wrap 无 width 不折行；补 width:var(--width) 后真实折行并收敛',
  { skip: skipWithoutPlaywright() }, async () => {
    const fixture = makeBrowserFixture({ text: '헌터즈 2억원 챌린지' });
    try {
      const { browser } = await launchChromium();
      try {
        // 对照：仅 pre-wrap（保留 width:max-content）不会折行。
        fixture.writeHtml(`html:lang(kr) #${COPY_ID}{white-space:pre-wrap;overflow-wrap:normal;word-break:normal;line-break:strict}`);
        const control = navRows(await measureLocale(browser, fixture.root, fixture.locale, fixture.meta));
        assert.ok(control.length > 0, '应对照测到目标文案');
        for (const { record, row } of control) {
          assert.equal(row.inkLines, 1, `${record.width}x${record.height} 仅 pre-wrap 不得折行`);
          assert.equal(row.overflowW, true, `${record.width}x${record.height} max-content 下仍应宽度溢出`);
        }

        // 基线：C2 产物 width:max-content;min-width:var(--width) 真实溢出。
        fixture.writeHtml();
        const measured0 = await measureLocale(browser, fixture.root, fixture.locale, fixture.meta);
        const rows0 = navRows(measured0);
        assert.ok(rows0.length > 0, '应测到目标文案');
        assert.ok(rows0.every(({ row }) => row.overflowW), '基线必须真实宽度溢出');

        // round 0：box-grow 仅扩高（无 ceiling.w），不写 width。
        planAdjustments(fixture.locale, measured0, 0);
        const growRule = [...fixture.locale.rules].find((rule) => rule.includes('height:calc(var(--height) *'));
        assert.ok(growRule, 'step 0 应写出 box-grow 高度规则');
        assert.equal([...fixture.locale.rules].some((rule) => rule.includes('width:')), false,
          '无 ceiling.w 的 box-grow 不得写 width');

        fixture.writeHtml([...fixture.locale.rules].join('\n'));
        const measured1 = await measureLocale(browser, fixture.root, fixture.locale, fixture.meta);
        const rows1 = navRows(measured1);
        assert.ok(rows1.length > 0, '应测到目标文案');
        assert.ok(rows1.every(({ row }) => row.overflowW), 'box-grow 扩高后仍宽度溢出');

        // round 1：semantic-wrap 必须写出 pre-wrap + width:var(--width)。
        planAdjustments(fixture.locale, measured1, 1);
        const wrap = wrapRule(fixture.locale);
        assert.ok(wrap, 'step 1 应写出 semantic-wrap 规则');
        assert.ok(wrap.includes('width:var(--width)'), 'semantic-wrap 必须覆盖 width:max-content');

        fixture.writeHtml([...fixture.locale.rules].join('\n'));
        const measured2 = await measureLocale(browser, fixture.root, fixture.locale, fixture.meta);
        const rows2 = navRows(measured2);
        assert.ok(rows2.length > 0, '应测到目标文案');
        for (const { record, row } of rows2) {
          assert.ok(row.inkLines >= 2, `${record.width}x${record.height} 加 width:var(--width) 后必须真实折行`);
          assert.equal(row.overflowW, false, `${record.width}x${record.height} 折行后不得宽度溢出`);
          assert.equal(row.overflowH, false, `${record.width}x${record.height} 折行后不得高度溢出`);
          assert.equal(row.occluded, false, `${record.width}x${record.height} 不得遮挡`);
        }
        assert.deepEqual(planAdjustments(fixture.locale, measured2, 2), [], '折行后应收敛返回 []');
      } finally {
        await browser.close();
      }
    } finally {
      fixture.cleanup();
    }
  });

test('issue #369 Chromium 反例：超长不可断词单 token 走完四步后第 5 轮严格抛错',
  { skip: skipWithoutPlaywright() }, async () => {
    const fixture = makeBrowserFixture({ text: 'SUPERLONGUNBREAKABLETOKENWITHOUTSPACES' });
    try {
      const { browser } = await launchChromium();
      try {
        let measured = await measureLocale(browser, fixture.root, fixture.locale, fixture.meta);
        let rows = navRows(measured);
        assert.ok(rows.length > 0, '应测到超长 token');
        assert.ok(rows.every(({ row }) => row.overflowW), '超长 token 必须真实溢出');
        for (let round = 0; round < 4; round += 1) {
          const broken = planAdjustments(fixture.locale, measured, round);
          assert.ok(broken.some((row) => row.id === COPY_ID), `round ${round} 应仍在链内`);
          fixture.writeHtml([...fixture.locale.rules].join('\n'));
          measured = await measureLocale(browser, fixture.root, fixture.locale, fixture.meta);
          rows = navRows(measured);
          assert.ok(rows.length > 0, `round ${round} 后仍应测到目标文案`);
          assert.ok(rows.every(({ row }) => row.overflowW), `round ${round} 后仍应宽度溢出`);
        }
        const kinds = fixture.locale.lists.adjustments.map((item) => item.kind);
        assert.deepEqual(kinds, ['box-grow', 'semantic-wrap', 'letter-spacing', 'font-scale']);
        assert.throws(
          () => planAdjustments(fixture.locale, measured, 4),
          /排版适配链四步用尽仍溢出（轮次耗尽）/);
      } finally {
        await browser.close();
      }
    } finally {
      fixture.cleanup();
    }
  });
