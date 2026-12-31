import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { buildCopyShortenList, COPY_SHORTEN_SCHEMA, READABLE_FONT_FLOOR_PX } from '../src/b-copy-shorten.mjs';
import { classifyTypographySlot, fitGroup, fitGroups, localeSelector, minimumScale, SLOT_KIND } from '../src/e-multilang/locale-css-fit.mjs';
import { applyHardSingleNowrapRules, applyUnboundedWrapBaselineRules, assertBrowserObservationsClean, planAdjustments, resolveDesignContracts } from '../src/e-multilang/e-build.mjs';
import { localeHtml, prepareLocale } from '../src/e-multilang/locale-html.mjs';
import { renderVariantFragments } from '../src/e-multilang/locale-variant-dom.mjs';
import { planForeignNodes } from '../src/e-multilang/locale-foreign-nodes.mjs';
import { measureLocale, verifyLocaleFontRows } from '../src/e-multilang/e-check.mjs';
import { PACK_FILES, endFile } from '../src/handoff-check.mjs';
import { projectLocaleMeta } from '../src/e-multilang/overlay-proof.mjs';
import { skipWithoutPlaywright } from './helpers/env.mjs';
import { collectModalFlexFrames, flexFrameRules } from '../src/e-multilang/locale-flex-frames.mjs';
import { auditCopy } from '../src/e-multilang/locale-copy-audit.mjs';
import {
  LANG_WEIGHT_MAP_SCHEMA,
  applySemanticCopyPreparation,
  assertRenderedLineBreaksClean,
  auditDecoratedTitleCentering,
  auditGroupLockConsistency,
  auditRenderedLineBreaks,
  buildSlotShortenReport,
  buildVerticalCenterRules,
  classifyTypographySlot as classifyFromTypography,
  enrichLocaleRowsTypography,
  extractAtomicTokenRanges,
  groupLockKey,
  normalizeEnglishQuotes,
  normalizeEnglishQuotesText,
  protectAtomicTokens,
  readableFloorPxForEnd,
  renderLangWeightMapCss,
  semanticWrapCssForLang,
  validateLangWeightMapTemplate,
  wrapAtomicTokensHtml,
} from '../src/e-multilang/locale-typography.mjs';
import { probeStemWidth, PROBE_GLYPHS } from '../src/c-check/stem-width-probe.mjs';
import { assertFontsReadyZeroFallback, verifyFontsReadyZeroFallback } from '../src/c-check/font-ready-gate.mjs';

const tmpRoot = () => mkdtempSync(join(tmpdir(), 'onepage-wave2c-'));

test('SC-C1：槽位分流、可读底线与改短清单复用 b-copy-shorten', () => {
  assert.equal(classifyFromTypography, classifyTypographySlot);
  assert.equal(classifyTypographySlot({ slotKind: 'hard-single-line' }), SLOT_KIND.HARD_SINGLE_LINE);
  assert.equal(classifyTypographySlot({ rotated: true }), SLOT_KIND.HARD_SINGLE_LINE);
  assert.equal(classifyTypographySlot({ insideBtn: true }), SLOT_KIND.HARD_SINGLE_LINE);
  assert.equal(classifyTypographySlot({ role: 'btn' }), SLOT_KIND.HARD_SINGLE_LINE);
  assert.equal(classifyTypographySlot({ name: 'nav/主菜单' }), SLOT_KIND.HARD_SINGLE_LINE);
  assert.equal(classifyTypographySlot({ name: 'badge/角标' }), SLOT_KIND.HARD_SINGLE_LINE);
  assert.equal(classifyTypographySlot({ descriptionSlot: true }), SLOT_KIND.UNBOUNDED_WRAP);
  assert.equal(classifyTypographySlot({ layoutSizingVertical: 'HUG' }), SLOT_KIND.UNBOUNDED_WRAP);
  assert.equal(classifyTypographySlot({ name: 'desc/说明' }), SLOT_KIND.UNBOUNDED_WRAP);
  assert.equal(classifyTypographySlot({ role: 'copy', name: '标题' }), SLOT_KIND.STANDARD);
  assert.equal(classifyTypographySlot({ name: '说明正文@align=v-center' }), SLOT_KIND.UNBOUNDED_WRAP);
  assert.equal(classifyTypographySlot({ name: 'copy/说明正文' }), SLOT_KIND.UNBOUNDED_WRAP);
  assert.equal(classifyTypographySlot({ name: 'description@align=v-center' }), SLOT_KIND.UNBOUNDED_WRAP);
  assert.equal(classifyTypographySlot({ name: 'nav/主菜单@align=v-center' }), SLOT_KIND.HARD_SINGLE_LINE);
  assert.equal(readableFloorPxForEnd('mobile'), 10);
  assert.equal(readableFloorPxForEnd('desktop'), 12);
  assert.equal(readableFloorPxForEnd('pc'), 12);

  // 硬单行底线：移动端 10 / 桌面端 12；不得越界缩字。
  const mobileHard = { end: 'mobile', id: 'm1', slotKind: SLOT_KIND.HARD_SINGLE_LINE, fontPx: 12, overflow: true };
  const desktopHard = { end: 'pc', id: 'd1', slotKind: SLOT_KIND.HARD_SINGLE_LINE, fontPx: 12, overflow: true };
  assert.ok(Math.abs(minimumScale(mobileHard) - 10 / 12) < 1e-9);
  assert.equal(minimumScale(desktopHard), 1);
  assert.deepEqual(fitGroup([mobileHard]).map((item) => item.scale), [10 / 12]);
  assert.throws(() => fitGroup([desktopHard]), /底线/);

  // 改短清单：超底线条目被收集，正常条目不误报。
  const report = buildSlotShortenReport({
    lang: 'en',
    end: 'desktop',
    rows: [
      {
        end: 'desktop', nodeId: 'btn-long', nodeName: 'btn/主按钮', lang: 'en',
        fontPx: 20, sourceText: '短文案', targetText: 'A very long foreign sentence that cannot fit', box: { w: 80, h: 24 }, lineHeight: 24,
      },
      {
        end: 'desktop', nodeId: 'btn-ok', nodeName: 'btn/短按钮', lang: 'en',
        fontPx: 16, sourceText: '短文案', targetText: 'OK', box: { w: 200, h: 24 }, lineHeight: 20,
      },
      {
        end: 'mobile', nodeId: 'forced', nodeName: 'btn/强制', lang: 'en',
        fontPx: 16, sourceText: '短', targetText: 'Short', box: { w: 300, h: 24 }, forceShortenFlag: true,
      },
    ],
  });
  assert.equal(report.schema, COPY_SHORTEN_SCHEMA);
  assert.deepEqual(report.floors, READABLE_FONT_FLOOR_PX);
  assert.equal(report.totalChecked, 3);
  assert.equal(report.flaggedCount, 2);
  assert.ok(report.items.some((item) => item.nodeId === 'btn-long' && item.actionRequired === 'human-copy-shorten'));
  assert.ok(report.items.some((item) => item.nodeId === 'forced' && item.forceShortenFlag === true));
  assert.ok(!report.items.some((item) => item.nodeId === 'btn-ok'));
  assert.match(report.markdown, /超长外文改短清单/);
  assert.match(report.markdown, /btn\/主按钮/);
  // 与既有 b-copy-shorten 输出 schema 完全同型。
  const legacy = buildCopyShortenList({ inventories: {}, translations: null });
  assert.equal(report.schema, legacy.schema);
});

test('SC-C1：无限高槽位不缩字、硬单行禁止折行并在底线处输出 structured 改短清单', () => {
  const baseObs = (row) => [{ end: row.end, state: 's1', rows: [{ fontLoaded: true, fontPx: 16, designFontPx: 16, fontSource: 16, unit: 1, box: { w: 120, h: 40 }, ...row }] }];
  {
    const row = { id: 'desc-1', end: 'desktop', screen: 's1', parent: 'p1', role: 'copy', slotKind: SLOT_KIND.UNBOUNDED_WRAP, overflow: true, overflowW: true, overflowH: true };
    const locale = { tag: 'en', rows: [row], rules: new Set(), lists: { adjustments: [] } };
    planAdjustments(locale, baseObs(row), 0);
    const wrap = [...locale.rules].find((rule) => rule.includes('white-space:pre-wrap'));
    assert.ok(wrap && wrap.includes('height:auto'), '无限高槽位应写入自然换行与 height:auto');
    assert.ok(!wrap.includes('font-size:'), '换行步骤不得同时缩字');
    assert.ok(locale.lists.adjustments.some((item) => item.kind === 'semantic-wrap'));
    // 继续推进：不允许落到 font-scale。
    for (const round of [1, 2]) {
      try { planAdjustments(locale, baseObs(row), round); } catch { /* 允许在步骤 3 前用尽抛出 */ }
    }
    assert.ok(!locale.lists.adjustments.some((item) => item.kind === 'font-scale'), '无限高槽位绝不触发字号缩放');
    assert.ok(!locale.lists.adjustments.some((item) => item.kind === 'letter-spacing'), '无限高槽位绝不触发字距收紧');
    assert.ok(![...locale.rules].some((rule) => rule.includes('letter-spacing')), '规则不得写 letter-spacing');
    assert.ok([...locale.rules].every((rule) => rule.includes('white-space:pre-wrap') && rule.includes('height:auto')),
      '纯 infinite 槽位只写 semantic-wrap + height:auto：' + [...locale.rules].join('|'));
  }
  {
    // 有 ceiling 的纯 unbounded-wrap 组也不得 box-grow，只写 semantic-wrap + height:auto。
    const row = {
      id: 'desc-ceil', end: 'desktop', screen: 's1', parent: 'p1', role: 'copy',
      slotKind: SLOT_KIND.UNBOUNDED_WRAP, overflow: true, overflowW: true, overflowH: false,
      fontPx: 16, designFontPx: 16, fontSource: 16, unit: 1,
      box: { w: 100, h: 40 }, ceiling: { w: 200, h: 100 }, text: 'Long description', lang: 'en',
    };
    const locale = { lang: 'en', tag: 'en', rows: [row], rules: new Set(), lists: { adjustments: [] } };
    const obs = [{ end: 'desktop', state: 's1', rows: [{ fontLoaded: true, ...row }] }];
    planAdjustments(locale, obs, 0);
    assert.equal(locale.lists.adjustments.at(-1).kind, 'semantic-wrap');
    assert.ok(!locale.lists.adjustments.some((item) => item.kind === 'box-grow'));
    assert.ok(![...locale.rules].some((rule) => rule.includes('width:calc(var(--width)') || rule.includes('height:calc(var(--height)')));
    assert.ok([...locale.rules].some((rule) => rule.includes('white-space:pre-wrap') && rule.includes('height:auto')));
  }
  {
    const row = {
      id: 'btn-1', end: 'desktop', screen: 's1', parent: 'p1', role: 'btn', slotKind: SLOT_KIND.HARD_SINGLE_LINE,
      overflow: true, overflowW: true, overflowH: false, fontPx: 12, designFontPx: 12, fontSource: 12, unit: 1,
      box: { w: 100, h: 24 }, text: 'A very long single-line button label that will exceed the readable floor',
      source: '短文案', lang: 'en',
    };
    const locale = { lang: 'en', tag: 'en', rows: [row], rules: new Set(), lists: { adjustments: [] } };
    planAdjustments(locale, baseObs(row), 0);
    assert.ok(![...locale.rules].some((rule) => rule.includes('white-space:pre-wrap')), '硬单行禁止折行');
    let error = null;
    try { planAdjustments(locale, baseObs(row), 1); } catch (caught) { error = caught; }
    assert.ok(error, '触底应阻断');
    assert.match(error.message, /底线/);
    assert.ok(error.copyShortenList, '错误对象携带改短清单');
    assert.equal(error.copyShortenList.schema, COPY_SHORTEN_SCHEMA);
    assert.ok(error.copyShortenList.items.length >= 1);
    assert.equal(locale.lists.copyShortenRecommendations?.schema, COPY_SHORTEN_SCHEMA);
    assert.ok(!locale.lists.adjustments.some((item) => item.kind === 'font-scale'), '绝不越界缩字');
  }
});

test('SC-C1 Chromium：无限高槽位自然换行；硬单行真实溢出缩字至底线且不越界',
  { skip: skipWithoutPlaywright() }, async () => {
    const hardText = 'HARD_SINGLE_LINE_BUTTON_LABEL_LONG_TEXT_50_CHARS';
    const row = {
      id: 'hard-btn', end: 'desktop', screen: 's1', parent: 'p1', role: 'btn',
      slotKind: SLOT_KIND.HARD_SINGLE_LINE, name: 'btn/主按钮',
      overflow: true, overflowW: true, overflowH: false,
      fontPx: 16, designFontPx: 16, fontSource: 16, unit: 1,
      box: { w: 400, h: 24 }, text: hardText, source: '硬单行', lang: 'en',
    };
    const observation = [{ end: 'desktop', state: 's1', rows: [{ fontLoaded: true, ...row }] }];
    const locale = { lang: 'en', tag: 'en', rows: [row], rules: new Set(), lists: { adjustments: [] } };
    planAdjustments(locale, observation, 0);
    assert.ok(![...locale.rules].some((rule) => rule.includes('white-space:pre-wrap')), '硬单行不得被写 pre-wrap');
    assert.ok([...locale.rules].some((rule) => rule.includes('white-space:nowrap')), '硬单行应写 nowrap');
    planAdjustments(locale, observation, 1);
    assert.ok([...locale.rules].some((rule) => rule.includes('font-size:calc(var(--font-size) * 0.75)')), '缩至桌面底线 12px');
    const rules = [...locale.rules].join('\n');
    const { browser } = await launchChromium();
    try {
      const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
      await page.setContent(`<!doctype html><html lang="en"><head><style>
        html{font-size:calc(100vw / 19.2)}
        body{margin:0;font-family:monospace}
        .copy{margin:0;white-space:pre;font-size:var(--font-size);line-height:1.5}
        #hard-btn{--font-size:0.16rem;--width:4rem;width:400px;position:relative}
        ${rules}
        #wrap{width:180px;font-size:16px;line-height:24px;white-space:pre-wrap;overflow-wrap:normal;word-break:normal;line-break:strict;height:auto}
      </style></head><body>
        <p id="wrap">A generic explanatory sentence wraps naturally across several lines without shrinking.</p>
        <p id="hard-btn" class="copy">${hardText}</p>
      </body></html>`);
      const facts = await page.evaluate(() => {
        const wrap = document.getElementById('wrap');
        const hard = document.getElementById('hard-btn');
        const range = document.createRange();
        range.selectNodeContents(wrap);
        const hardStyle = getComputedStyle(hard);
        return {
          wrapOverflow: wrap.scrollWidth - wrap.clientWidth,
          hardOverflow: hard.scrollWidth - hard.clientWidth,
          wrapLines: range.getClientRects().length,
          hardFontSize: Number.parseFloat(hardStyle.fontSize),
          hardWhiteSpace: hardStyle.whiteSpace,
        };
      });
      assert.ok(facts.wrapOverflow <= 1, '无限高槽位不得水平溢出');
      assert.ok(facts.hardOverflow <= 1, '硬单行缩字后不得水平溢出：' + JSON.stringify(facts));
      assert.ok(facts.wrapLines >= 2, '无限高槽位应自然折成多行');
      assert.equal(facts.hardWhiteSpace, 'nowrap');
      assert.ok(facts.hardFontSize >= 12 - 0.01, '桌面硬单行缩字不得低于 12px：' + facts.hardFontSize);

      // 触底后下一轮仍溢出：必须输出结构化改短清单，不静默越界或截断。
      let error = null;
      try { planAdjustments(locale, observation, 2); } catch (caught) { error = caught; }
      assert.ok(error, '触底后仍溢出应阻断');
      assert.ok(error.copyShortenList, '阻断错误应携带 copyShortenList');
      assert.equal(error.copyShortenList.schema, COPY_SHORTEN_SCHEMA);
      assert.ok(error.copyShortenList.items.some((item) => item.forceShortenFlag === true));
      assert.equal(locale.lists.copyShortenRecommendations?.schema, COPY_SHORTEN_SCHEMA);
    } finally { await browser.close(); }
  });

test('SC-C1：enrich 生产槽位派生、混合组不缩 unbounded、多轮触底输出改短清单', () => {
  const button = { id: 'btn-anc', name: 'btn/主按钮', role: 'btn', type: 'FRAME', parentId: 'sec', ancestorIds: ['sec'], layout: {} };
  const desc = { id: 'desc-node', name: 'desc/说明正文', role: 'copy', type: 'TEXT', parentId: 'sec', ancestorIds: ['sec'],
    layout: { layoutSizingVertical: 'HUG' }, text: { characters: '说明' } };
  const label = { id: 'label-node', name: '按钮文案', role: 'copy', type: 'TEXT', parentId: 'btn-anc', ancestorIds: ['btn-anc', 'sec'],
    layout: { layoutSizingVertical: 'HUG' }, text: { characters: '按钮' } };
  const rotatedNode = { id: 'rot-node', name: '角标', role: 'copy', type: 'TEXT', parentId: 'sec', ancestorIds: ['sec'], layout: {}, rotation: 15, text: { characters: '角标' } };
  const byEnd = { pc: new Map([['sec', { id: 'sec', role: 'sec', name: 'sec' }], ['btn-anc', button], ['desc-node', desc], ['label-node', label], ['rot-node', rotatedNode]]) };
  const locale = {
    lang: 'en', tag: 'en', byEnd,
    rows: [
      { id: 'r-desc', end: 'pc', nodeId: 'desc-node', role: 'copy', text: 'Description copy' },
      { id: 'r-label', end: 'pc', nodeId: 'label-node', role: 'copy', text: 'Button label' },
      { id: 'r-rot', end: 'pc', nodeId: 'rot-node', role: 'copy', text: 'Badge' },
    ],
    rules: new Set(), lists: { adjustments: [] },
  };
  enrichLocaleRowsTypography(locale, { meta: {}, designContracts: null, b3: null });
  const byId = new Map(locale.rows.map((row) => [row.id, row]));
  assert.equal(byId.get('r-desc').slotKind, SLOT_KIND.UNBOUNDED_WRAP);
  assert.equal(byId.get('r-desc').layoutSizingVertical, 'HUG');
  assert.equal(byId.get('r-desc').unboundedHeight, true);
  assert.equal(byId.get('r-label').insideBtn, true);
  assert.equal(byId.get('r-label').slotKind, SLOT_KIND.HARD_SINGLE_LINE);
  assert.notEqual(byId.get('r-label').unboundedHeight, true, 'HARD_SINGLE_LINE 即使带 HUG 也不得设 unboundedHeight=true');
  assert.equal(byId.get('r-rot').slotKind, SLOT_KIND.HARD_SINGLE_LINE);

  // 经 enrich 的旋转硬单行与显式硬单行均写 nowrap；旧版无 slotKind 纯 rotated 夹具兼容 #357。
  const rotLocale = {
    lang: 'en', tag: 'en',
    rows: [{ id: 'rot-hard', end: 'pc', screen: 's1', parent: 'p', role: 'copy', slotKind: SLOT_KIND.HARD_SINGLE_LINE, rotated: true, overflow: true, overflowW: true, fontPx: 16, designFontPx: 16, fontSource: 16, unit: 1, box: { w: 100, h: 24 }, text: 'Badge' }],
    rules: new Set(), lists: { adjustments: [] },
  };
  planAdjustments(rotLocale, [{ end: 'pc', state: 's1', rows: [{ fontLoaded: true, ...rotLocale.rows[0] }] }], 0);
  assert.ok(![...rotLocale.rules].some((rule) => rule.includes('white-space:pre-wrap')), '硬单行旋转角标不得折行');
  assert.ok([...rotLocale.rules].some((rule) => rule.includes('white-space:nowrap')));
  const legacyRot = {
    lang: 'en', tag: 'en',
    rows: [{ id: 'rot-legacy', end: 'pc', screen: 's1', parent: 'p', role: 'copy', rotated: true, overflow: true, overflowW: true, fontPx: 16, designFontPx: 16, fontSource: 16, unit: 1, box: { w: 100, h: 24 } }],
    rules: new Set(), lists: { adjustments: [] },
  };
  planAdjustments(legacyRot, [{ end: 'pc', state: 's1', rows: [{ fontLoaded: true, ...legacyRot.rows[0] }] }], 0);
  assert.ok([...legacyRot.rules].some((rule) => rule.includes('white-space:pre-wrap')), '旧版纯 rotated 夹具保持 #357 兼容');

  // 混合组：unbounded-wrap 与 standard 同组，font-scale 只作用于 standard。
  const mixed = {
    lang: 'en', tag: 'en',
    rows: [
      { id: 'mix-unbounded', end: 'desktop', screen: 's1', parent: 'p1', role: 'copy', slotKind: SLOT_KIND.UNBOUNDED_WRAP, overflow: true, overflowW: true, overflowH: false, fontPx: 16, designFontPx: 16, fontSource: 16, unit: 1, box: { w: 120, h: 40 }, text: 'Description copy' },
      { id: 'mix-standard', end: 'desktop', screen: 's1', parent: 'p1', role: 'copy', slotKind: SLOT_KIND.STANDARD, overflow: true, overflowW: true, overflowH: false, fontPx: 16, designFontPx: 16, fontSource: 16, unit: 1, box: { w: 120, h: 40 }, text: 'Standard copy' },
    ],
    rules: new Set(), lists: { adjustments: [] },
  };
  const mixedObs = () => [{ end: 'desktop', state: 's1', rows: mixed.rows.map((row) => ({ fontLoaded: true, ...row })) }];
  planAdjustments(mixed, mixedObs(), 0);
  planAdjustments(mixed, mixedObs(), 1);
  planAdjustments(mixed, mixedObs(), 2);
  assert.ok([...mixed.rules].some((rule) => rule.includes('#mix-standard') && rule.includes('font-size:calc(var(--font-size)')), 'standard 行可缩字');
  assert.ok(![...mixed.rules].some((rule) => rule.includes('#mix-unbounded') && rule.includes('font-size:')), 'unbounded-wrap 行绝不可被写入 font-size');
  assert.ok(![...mixed.rules].some((rule) => rule.includes('#mix-unbounded') && rule.includes('letter-spacing')), 'unbounded-wrap 行绝不可被写入 letter-spacing');
  assert.ok(![...mixed.rules].some((rule) => rule.includes('#mix-unbounded') && rule.includes('width:calc(var(--width)')), 'unbounded-wrap 行绝不可被写入 box-grow');
  assert.ok(!mixed.lists.adjustments.some((item) => item.kind === 'font-scale' && item.id === 'mix-unbounded'));
  assert.ok(!mixed.lists.adjustments.some((item) => item.kind === 'letter-spacing' && item.id === 'mix-unbounded'));

  // 多轮触底：desktop 16px → letter-spacing → 缩至 12px 底线 → 下一轮仍溢出输出改短清单。
  const floorRow = {
    id: 'btn-floor', end: 'desktop', screen: 's1', parent: 'p1', role: 'btn', slotKind: SLOT_KIND.HARD_SINGLE_LINE,
    overflow: true, overflowW: true, overflowH: false, fontPx: 16, designFontPx: 16, fontSource: 16, unit: 1,
    box: { w: 100, h: 24 }, text: 'A very long single-line button label beyond the floor', lang: 'en',
  };
  const floorLocale = { lang: 'en', tag: 'en', rows: [floorRow], rules: new Set(), lists: { adjustments: [] } };
  const floorObs = () => [{ end: 'desktop', state: 's1', rows: [{ fontLoaded: true, ...floorRow }] }];
  planAdjustments(floorLocale, floorObs(), 0);
  assert.equal(floorLocale.lists.adjustments.at(-1).kind, 'letter-spacing');
  planAdjustments(floorLocale, floorObs(), 1);
  assert.equal(floorLocale.lists.adjustments.at(-1).kind, 'font-scale');
  assert.ok(floorLocale.lists.copyShortenRecommendations, '触及底线即产出改短建议');
  assert.ok(floorLocale.lists.copyShortenRecommendations.items.every((item) => item.forceShortenFlag === true));
  assert.equal(floorLocale.lists.copyShortenRecommendations.totalChecked, 1);
  assert.equal(floorLocale.lists.copyShortenRecommendations.flaggedCount, 1);
  let floorError = null;
  try { planAdjustments(floorLocale, floorObs(), 2); } catch (caught) { floorError = caught; }
  assert.ok(floorError && floorError.copyShortenList, '下一轮仍溢出必须挂结构化改短清单');
  assert.equal(floorError.copyShortenList.schema, COPY_SHORTEN_SCHEMA);
  assert.equal(floorError.copyShortenList.items[0].actionRequired, 'human-copy-shorten');
  assert.equal(floorError.copyShortenList.totalChecked, 1, '同一行跨两轮合并后 totalChecked 不累加');
  assert.equal(floorError.copyShortenList.flaggedCount, 1);
  // 轮次耗尽路径同样挂载改短清单。
  const exhausted = { lang: 'en', tag: 'en', rows: [floorRow], rules: new Set(), lists: { adjustments: [] } };
  let roundError = null;
  try { planAdjustments(exhausted, floorObs(), 4); } catch (caught) { roundError = caught; }
  assert.ok(roundError && roundError.copyShortenList?.schema === COPY_SHORTEN_SCHEMA);
});

test('SC-C2：enrich 派生 switch/nav/card 组键；实测字段与一致性门禁', { skip: skipWithoutPlaywright() }, async () => {
  const switchNode = { id: 'sw1', name: 'switch/轮播', role: 'switch', type: 'FRAME', parentId: 'sec', ancestorIds: ['sec'], layout: {} };
  const titleNode = { id: 't1', name: '标题', role: 'copy', type: 'TEXT', parentId: 'sw1', ancestorIds: ['sw1', 'sec'], layout: {}, text: { characters: '标题' } };
  const bodyNode = { id: 'b1', name: '正文', role: 'copy', type: 'TEXT', parentId: 'sw1', ancestorIds: ['sw1', 'sec'], layout: {}, text: { characters: '正文' } };
  const navNode = { id: 'nav1', name: 'nav/侧栏', role: 'nav', type: 'FRAME', parentId: 'sec', ancestorIds: ['sec'], layout: {} };
  const navItem = { id: 'ni1', name: '菜单项', role: 'copy', type: 'TEXT', parentId: 'nav1', ancestorIds: ['nav1', 'sec'], layout: {}, text: { characters: '菜单' } };
  const card = { id: 'card1', name: 'card-row', role: 'card', type: 'FRAME', parentId: 'sec', ancestorIds: ['sec'], layout: { layoutMode: 'HORIZONTAL' } };
  const c1 = { id: 'c1', name: 'copy/标题', role: 'copy', type: 'TEXT', parentId: 'card1', ancestorIds: ['card1', 'sec'], layout: {}, text: { characters: '甲' } };
  const c2 = { id: 'c2', name: 'copy/标题', role: 'copy', type: 'TEXT', parentId: 'card1', ancestorIds: ['card1', 'sec'], layout: {}, text: { characters: '乙' } };
  const map = new Map([['sec', { id: 'sec', role: 'sec', name: 'sec' }], ['sw1', switchNode], ['t1', titleNode], ['b1', bodyNode], ['nav1', navNode], ['ni1', navItem], ['card1', card], ['c1', c1], ['c2', c2]]);
  const locale = {
    lang: 'en', tag: 'en', byEnd: { pc: map },
    rows: [
      { id: 'row-title', end: 'pc', nodeId: 't1', role: 'copy', text: 'Title' },
      { id: 'row-body', end: 'pc', nodeId: 'b1', role: 'copy', text: 'Body' },
      { id: 'row-nav', end: 'pc', nodeId: 'ni1', role: 'copy', text: 'Menu' },
      { id: 'row-c1', end: 'pc', nodeId: 'c1', role: 'copy', text: 'One' },
      { id: 'row-c2', end: 'pc', nodeId: 'c2', role: 'copy', text: 'Two' },
    ],
    rules: new Set(), lists: { adjustments: [] },
  };
  enrichLocaleRowsTypography(locale, {});
  const rows = new Map(locale.rows.map((row) => [row.id, row]));
  assert.ok(rows.get('row-title').switchGroup);
  assert.ok(rows.get('row-body').switchGroup);
  assert.notEqual(rows.get('row-title').switchGroup, rows.get('row-body').switchGroup, '同 switch 不同槽角色不得混锁');
  assert.ok(rows.get('row-nav').navColumnGroup);
  assert.equal(rows.get('row-c1').cardRowGroup, rows.get('row-c2').cardRowGroup);

  // 真实 Chromium measureLocale 输出 lineHeightPx / letterSpacingPx。
  const dir = tmpRoot();
  try {
    const html = '<!doctype html><html lang="en"><head><style>'
      + '#r1,#r2{font:16px/24px Arial,sans-serif;letter-spacing:1px;width:200px}'
      + '</style></head><body><div data-device="pc"><section class="screen is-current" data-screen="s1" id="s1">'
      + '<p id="r1">One</p><p id="r2">Two</p></section></div>'
      + '<script>window.OnePageConfig={actions:{},bindings:{},social:{}};</script></body></html>';
    writeFileSync(join(dir, 'en.html'), html);
    const measuredLocale = {
      lang: 'en', tag: 'en',
      rows: [
        { id: 'r1', end: 'pc', screen: 's1', parent: 'p', role: 'copy', untranslated: true, groupLock: 'g1', box: { w: 200, h: 24 } },
        { id: 'r2', end: 'pc', screen: 's1', parent: 'p', role: 'copy', untranslated: true, groupLock: 'g1', box: { w: 200, h: 24 } },
      ],
      rules: new Set(), lists: { adjustments: [] },
    };
    const { browser } = await launchChromium();
    try {
      const measured = await verifyMeasure(browser, dir, measuredLocale);
      const record = measured.find((item) => item.state === 's1');
      assert.ok(record.rows.every((row) => row.lineHeightPx === 24 && Math.abs(row.letterSpacingPx - 1) < 0.01),
        JSON.stringify(record.rows.map((row) => ({ lineHeightPx: row.lineHeightPx, letterSpacingPx: row.letterSpacingPx }))));
      const locked = record.rows.filter((row) => groupLockKey(row));
      assert.equal(auditGroupLockConsistency(locked).ok, true);
      const cleanRows = record.rows.map((row) => ({
        id: row.id, groupLock: 'g1', fontLoaded: true, overflow: false, occluded: false,
        fontSizePx: 16, lineHeightPx: row.lineHeightPx, letterSpacingPx: row.letterSpacingPx,
      }));
      assert.doesNotThrow(() => assertBrowserObservationsClean({ en: [{ end: 'pc', state: 's1', rows: cleanRows }] }, ['en']));
      const badRecord = { end: 'pc', state: 's1', rows: [{ ...cleanRows[0] }, { ...cleanRows[1], lineHeightPx: cleanRows[1].lineHeightPx + 5 }] };
      assert.throws(() => assertBrowserObservationsClean({ en: [badRecord] }, ['en']), /同组同尺/);
      // 跨 tab / 隐藏 panel 同 switchGroup 字号不一致：逐 record 各自只合单行，聚合审计必须拦住。
      const tab1 = {
        end: 'pc', width: 1280, height: 720, state: 's1:tab1',
        rows: [{ id: 'sw-title', groupLock: 'sw:标题', switchGroup: 'sw:标题', fontLoaded: true, overflow: false, occluded: false,
          fontSizePx: 20, lineHeightPx: 28, letterSpacingPx: 0 }],
      };
      const tab2 = {
        end: 'pc', width: 1280, height: 720, state: 's1:tab2',
        rows: [{ id: 'sw-title', groupLock: 'sw:标题', switchGroup: 'sw:标题', fontLoaded: true, overflow: false, occluded: false,
          fontSizePx: 16, lineHeightPx: 24, letterSpacingPx: 0 }],
      };
      assert.throws(() => assertBrowserObservationsClean({ en: [tab1, tab2] }, ['en']), /跨状态同组同尺/);
    } finally { await browser.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('SC-C2：resolveDesignContracts 从 B3 inventories 兜底抽取 @align=v-center 并生成规则', () => {
  const inventory = {
    nodes: [{
      id: 'vc-node', name: 'grp/说明正文@align=v-center', role: 'grp', status: 'determined', scope: 'page',
      box: { x: 0, y: 0, w: 400, h: 300 }, ancestorIds: [], params: { align: 'v-center' },
      verticalAlign: { mode: 'center', source: 'figma:name:@align' },
    }],
    relations: [],
  };
  const b3 = {
    ends: ['pc'],
    payloads: new Map([[endFile('pc'), JSON.stringify({ inventory })]]),
  };
  const contracts = resolveDesignContracts({}, b3);
  assert.ok(contracts && contracts.schema === 'b-design-contracts/v1');
  assert.ok(contracts.verticalCenterRegions.some((row) => row.nodeId === 'vc-node' && row.align === 'v-center'));
  const rules = buildVerticalCenterRules({
    tag: 'en',
    verticalCenterRegions: contracts.verticalCenterRegions,
    domIdByNodeId: new Map([['vc-node', 'dom-vc']]),
  });
  assert.ok(rules.includes('html:lang(en) #dom-vc{display:flex;flex-direction:column;justify-content:center}'));
  const dualRules = buildVerticalCenterRules({
    tag: 'en',
    verticalCenterRegions: [
      { nodeId: 'same-id', end: 'pc', role: 'copy', align: 'v-center' },
      { nodeId: 'same-id', end: 'mobile', role: 'copy', align: 'v-center' },
    ],
    domIdByNodeId: new Map([['pc:same-id', 'dom-pc'], ['mobile:same-id', 'dom-mobile']]),
  });
  assert.ok(dualRules.some((rule) => rule.startsWith('html:lang(en) #dom-pc{')));
  assert.ok(dualRules.some((rule) => rule.startsWith('html:lang(en) #dom-mobile{')));
});

function verifyMeasure(browser, root, locale) {
  return measureLocale(browser, root, locale, { ends: ['pc'] });
}

test('SC-C2 Group Lock：导航列同锁、switch 槽位去前缀不误锁、水平卡片跨卡同锁', () => {
  const switchNode = { id: 'sw-main', name: 'switch/轮播', role: 'switch', type: 'FRAME', parentId: 'sec', ancestorIds: ['sec'], layout: {} };
  const slideA = { id: 'slide-a', name: 'panel/1', type: 'FRAME', parentId: 'sw-main', ancestorIds: ['sw-main', 'sec'], layout: {} };
  const slideB = { id: 'slide-b', name: 'panel/2', type: 'FRAME', parentId: 'sw-main', ancestorIds: ['sw-main', 'sec'], layout: {} };
  const navNode = { id: 'nav-main', name: 'nav/顶栏', role: 'nav', type: 'FRAME', parentId: 'sec', ancestorIds: ['sec'], layout: {} };
  const rowContainer = { id: 'row-cards', name: 'row/卡片行', type: 'FRAME', parentId: 'sec', ancestorIds: ['sec'], layout: { layoutMode: 'HORIZONTAL' } };
  const cardA = { id: 'card-a', name: 'card/甲', type: 'FRAME', parentId: 'row-cards', ancestorIds: ['row-cards', 'sec'], layout: { layoutMode: 'HORIZONTAL' } };
  const cardB = { id: 'card-b', name: 'card/乙', type: 'FRAME', parentId: 'row-cards', ancestorIds: ['row-cards', 'sec'], layout: { layoutMode: 'HORIZONTAL' } };
  const makeText = (id, name, parentId, ancestors) => ({ id, name, role: 'copy', type: 'TEXT', parentId, ancestorIds: ancestors, layout: {}, text: { characters: '文' } });
  const nodes = [
    { id: 'sec', name: 'sec', role: 'sec', type: 'FRAME', parentId: null, layout: {} },
    switchNode, slideA, slideB, navNode, rowContainer, cardA, cardB,
    makeText('st-a-title', 'copy/标题', 'slide-a', ['slide-a', 'sw-main', 'sec']),
    makeText('st-b-title', 'copy/标题', 'slide-b', ['slide-b', 'sw-main', 'sec']),
    makeText('st-body', 'copy/正文', 'slide-a', ['slide-a', 'sw-main', 'sec']),
    makeText('nav-plain-home', '首页', 'nav-main', ['nav-main', 'sec']),
    makeText('nav-plain-prod', '产品', 'nav-main', ['nav-main', 'sec']),
    makeText('nav-prefix-home', 'copy/首页', 'nav-main', ['nav-main', 'sec']),
    makeText('nav-prefix-prod', 'copy/产品', 'nav-main', ['nav-main', 'sec']),
    makeText('card-a-title', 'copy/标题', 'card-a', ['card-a', 'row-cards', 'sec']),
    makeText('card-b-title', 'copy/标题', 'card-b', ['card-b', 'row-cards', 'sec']),
  ];
  const map = new Map(nodes.map((node) => [node.id, node]));
  const locale = {
    lang: 'en', tag: 'en', byEnd: { pc: map },
    rows: [
      { id: 't-a', end: 'pc', nodeId: 'st-a-title', role: 'copy', text: 'Title' },
      { id: 't-b', end: 'pc', nodeId: 'st-b-title', role: 'copy', text: 'Title' },
      { id: 't-body', end: 'pc', nodeId: 'st-body', role: 'copy', text: 'Body' },
      { id: 'n-home', end: 'pc', nodeId: 'nav-plain-home', role: 'copy', text: 'Home' },
      { id: 'n-prod', end: 'pc', nodeId: 'nav-plain-prod', role: 'copy', text: 'Products' },
      { id: 'n-c-home', end: 'pc', nodeId: 'nav-prefix-home', role: 'copy', text: 'Home' },
      { id: 'n-c-prod', end: 'pc', nodeId: 'nav-prefix-prod', role: 'copy', text: 'Products' },
      { id: 'c-a', end: 'pc', nodeId: 'card-a-title', role: 'copy', text: 'Title' },
      { id: 'c-b', end: 'pc', nodeId: 'card-b-title', role: 'copy', text: 'Title' },
    ],
    rules: new Set(), lists: { adjustments: [] },
  };
  enrichLocaleRowsTypography(locale, {});
  const rows = new Map(locale.rows.map((row) => [row.id, row]));
  // copy/标题（24px 形象）与 copy/正文（14px）绝不误锁；不同幻灯片 copy/标题 同组锁尺。
  assert.equal(rows.get('t-a').switchGroup, 'sw-main:标题');
  assert.equal(rows.get('t-b').switchGroup, 'sw-main:标题');
  assert.equal(rows.get('t-body').switchGroup, 'sw-main:正文');
  assert.notEqual(rows.get('t-a').switchGroup, rows.get('t-body').switchGroup);
  // 同一 nav 祖先全部用 navAncestor.id，无前缀与 copy/ 前缀均同锁。
  for (const id of ['n-home', 'n-prod', 'n-c-home', 'n-c-prod']) {
    assert.equal(rows.get(id).navColumnGroup, 'nav-main', id);
  }
  // 卡片自身为 HORIZONTAL，仍跨卡锁到卡片之上的 HORIZONTAL 排容器。
  assert.equal(rows.get('c-a').cardRowGroup, 'row-cards:标题');
  assert.equal(rows.get('c-b').cardRowGroup, 'row-cards:标题');
});

test('SC-C2：同组同尺分组、垂直居中规则与装饰标题居中审计', () => {
  const row = (id, extra = {}) => ({ id, end: 'pc', screen: 's1', parent: 'p-' + id, role: 'copy', ...extra });
  assert.equal(groupLockKey(row('a')), null);
  assert.match(groupLockKey(row('a', { groupLock: 'row-a' })), /row-a/);
  const switchRows = [
    row('c1', { switchGroup: 'carousel-1', parentSwitchId: 'ignored' }),
    row('c2', { parentSwitchId: 'carousel-1' }),
  ];
  assert.equal(groupLockKey(switchRows[0]), groupLockKey(switchRows[1]));
  assert.notEqual(groupLockKey(row('n', { navColumnGroup: 'nav-1' })), groupLockKey(row('m', { cardRowGroup: 'nav-1' })));
  const grouped = fitGroups([
    row('a', { cardRowGroup: 'card-1', parent: 'p1' }),
    row('b', { cardRowGroup: 'card-1', parent: 'p2' }),
    row('c', { parent: 'p3' }),
  ]);
  const lockGroup = grouped.find((group) => group.some((item) => item.id === 'a'));
  assert.deepEqual(new Set(lockGroup.map((item) => item.id)), new Set(['a', 'b']));

  const consistent = auditGroupLockConsistency([
    row('a', { groupLock: 'g1', fontSizePx: 18, lineHeightPx: 26, letterSpacingPx: 0.2 }),
    row('b', { groupLock: 'g1', fontSizePx: 18.005, lineHeightPx: 26, letterSpacingPx: 0.2 }),
  ]);
  assert.equal(consistent.ok, true, JSON.stringify(consistent.violations));
  assert.equal(consistent.groupsChecked, 1);
  const inconsistent = auditGroupLockConsistency([
    row('a', { groupLock: 'g1', fontSizePx: 18, lineHeightPx: 26, letterSpacingPx: 0.2 }),
    row('b', { groupLock: 'g1', fontSizePx: 17, lineHeightPx: 26, letterSpacingPx: 0.2 }),
  ]);
  assert.equal(inconsistent.ok, false);
  assert.ok(inconsistent.violations.some((item) => item.field === 'fontSizePx'));

  const rules = buildVerticalCenterRules({
    tag: 'en',
    verticalCenterRegions: [
      { nodeId: 'n1', align: 'v-center' },
      { nodeId: 'n2', domId: 'given-dom', align: 'v-center' },
      { nodeId: 'n3', align: 'other' },
    ],
    domIdByNodeId: new Map([['n1', 'dom-1']]),
  });
  assert.deepEqual(rules, [
    'html:lang(en) #dom-1{display:flex;flex-direction:column;justify-content:center}',
    'html:lang(en) #given-dom{display:flex;flex-direction:column;justify-content:center}',
  ]);

  const centered = auditDecoratedTitleCentering({
    left: { top: 10, bottom: 30 },
    title: { top: 5, bottom: 35 },
    right: { top: 11, bottom: 31 },
  });
  assert.equal(centered.ok, true);
  assert.ok(centered.maxDeltaPx <= 2);
  const misaligned = auditDecoratedTitleCentering({
    left: { top: 0, bottom: 20 },
    title: { top: 10, bottom: 50 },
    right: { top: 0, bottom: 20 },
  });
  assert.equal(misaligned.ok, false);
  assert.ok(misaligned.maxDeltaPx > 2);
});

test('SC-C2 Chromium：装饰标题组默认垂直居中（≤2px），偏置反例被检出',
  { skip: skipWithoutPlaywright() }, async () => {
    const box = (x, y, w, h) => ({ x, y, w, h });
    const frame = {
      kind: 'horizontal-hug-row',
      className: 'flex-frame-F1',
      frameId: 'F1',
      end: 'pc',
      layoutMode: 'HORIZONTAL',
      itemSpacing: 10,
      counterAxisAlignItems: null,
      primaryAxisAlignItems: 'CENTER',
      direction: 'both',
      box: box(100, 100, 240, 40),
      grpBox: box(0, 0, 800, 300),
      children: [
        { domId: 'deco-l', text: false, box: box(100, 110, 20, 20) },
        { domId: 'title', text: true, box: box(130, 100, 180, 40) },
        { domId: 'deco-r', text: false, box: box(320, 110, 20, 20) },
      ],
    };
    const rules = flexFrameRules('en', frame);
    assert.ok(rules.some((rule) => rule.includes('.flex-frame.flex-frame-F1') && rule.includes('align-items:center')));
    const { browser } = await launchChromium();
    try {
      const page = await browser.newPage();
      const baseCss = `
        [hidden]{display:none!important}
        html{font-size:16px}
        body{margin:0;font-family:Arial,sans-serif}
        .stage{display:grid;position:relative;width:800px;height:300px}
        #deco-l,#deco-r{width:20px;height:20px;background:#111}
        #title{font-size:24px;line-height:40px;height:40px;margin:0;white-space:nowrap}
      `;
      await page.setContent(`<!doctype html><html lang="en"><head><style>${baseCss}\n${rules.join('\n')}</style></head><body>`
        + `<div class="stage"><div class="flex-frame flex-frame-F1"><div id="deco-l"></div><p id="title">Title</p><div id="deco-r"></div></div></div></body></html>`);
      const measure = () => page.evaluate(() => {
        const rect = (id) => {
          const r = document.getElementById(id).getBoundingClientRect();
          return { top: r.top, bottom: r.bottom, height: r.height };
        };
        return { left: rect('deco-l'), title: rect('title'), right: rect('deco-r') };
      });
      const good = await measure();
      const auditGood = auditDecoratedTitleCentering(good, { tolerancePx: 2 });
      assert.equal(auditGood.ok, true, JSON.stringify({ good, auditGood }));
      assert.ok(auditGood.maxDeltaPx <= 2);

      await page.addStyleTag({ content: 'html:lang(en) #deco-l, html:lang(en) #deco-r { margin-top: 12px !important; }' });
      const bad = await measure();
      const auditBad = auditDecoratedTitleCentering(bad, { tolerancePx: 2 });
      assert.equal(auditBad.ok, false);
      assert.ok(auditBad.maxDeltaPx > 2);

      // @align=v-center 契约规则实测：区域内容垂直居中。
      await page.setContent(`<!doctype html><html lang="en"><head><style>
        ${buildVerticalCenterRules({ tag: 'en', verticalCenterRegions: [{ nodeId: 'r', domId: 'vc-region', align: 'v-center' }] }).join('\n')}
        #vc-region{width:200px;height:120px}
        #vc-child{height:30px}
      </style></head><body><div id="vc-region"><div id="vc-child">Body</div></div></body></html>`);
      const vc = await page.evaluate(() => {
        const parent = document.getElementById('vc-region').getBoundingClientRect();
        const child = document.getElementById('vc-child').getBoundingClientRect();
        return Math.abs((parent.top + parent.bottom) / 2 - (child.top + child.bottom) / 2);
      });
      assert.ok(vc <= 1, 'v-center 区域垂直中心误差应 <=1px：' + vc);
    } finally { await browser.close(); }
  });

test('SC-C3：英文弯引号规范化、字重映射模板校验与 :lang() CSS 编译', () => {
  const source = 'It\u2019s a \u201Ctest\u201D don\u2019t split';
  const normalized = normalizeEnglishQuotes(source, { lang: 'en' });
  assert.equal(normalized.normalized, true);
  assert.equal(normalized.count, 4);
  assert.equal(normalized.text, 'It\'s a "test" don\'t split');
  assert.equal(normalizeEnglishQuotesText(source, { lang: 'en-GB' }), normalized.text);
  const zh = normalizeEnglishQuotes(source, { lang: 'zh-CN' });
  assert.equal(zh.normalized, false);
  assert.equal(zh.text, source);
  assert.equal(normalizeEnglishQuotesText(source, { lang: 'ja' }), source);
  // auditCopy 英文语种规范化并留 warning；非英语种不动。
  const font = readFileSync(new URL('./fixtures/fonts/e-copy-fixture.otf.base64', import.meta.url));
  const fixtureFont = Buffer.from(font.toString('utf8'), 'base64');
  const audited = auditCopy({ source: '原文', translation: source, font: fixtureFont, target: 'pc:1', lang: 'en' });
  assert.equal(audited.text, normalized.text);
  assert.ok(audited.warnings.some((item) => item.includes('弯引号')));
  const auditedZh = auditCopy({ source: '原文', translation: 'A', font: fixtureFont, target: 'pc:2', lang: 'zh-CN' });
  assert.equal(auditedZh.text, 'A');

  const templatePath = new URL('../config/lang-weight-map.template.json', import.meta.url);
  const template = JSON.parse(readFileSync(templatePath, 'utf8'));
  assert.equal(template.schema, LANG_WEIGHT_MAP_SCHEMA);
  assert.deepEqual(template.projectOverrides, {});
  const validation = validateLangWeightMapTemplate(template);
  assert.equal(validation.ok, true, JSON.stringify(validation.errors));
  // 零业务词：模板只保留 schema/通用映射/空覆盖。
  assert.deepEqual(Object.keys(template).sort(), ['languages', 'projectOverrides', 'schema']);
  const missingLang = structuredClone(template);
  delete missingLang.languages.ko;
  assert.equal(validateLangWeightMapTemplate(missingLang).ok, false);
  const badWeight = structuredClone(template);
  badWeight.languages.en.heading = 950;
  assert.equal(validateLangWeightMapTemplate(badWeight).ok, false);
  const badOverride = structuredClone(template);
  badOverride.projectOverrides = { custom: true };
  assert.equal(validateLangWeightMapTemplate(badOverride).ok, false);
  const css = renderLangWeightMapCss(template);
  assert.equal(css.length, 5);
  assert.ok(css.includes('html:lang(en){--weight-heading:700;--weight-subheading:600;--weight-body:400;--weight-caption:400;--weight-button:600}'));
  assert.ok(css.every((rule) => /^html:lang\([a-zA-Z-]+\)\{/.test(rule)));
});

function makeQuoteLocaleFixture(translation = "It's") {
  const baseBytes = readFileSync(new URL('./fixtures/fonts/one-page-variable.otf', import.meta.url));
  const targetBytes = Buffer.from(readFileSync(new URL('./fixtures/fonts/e-copy-fixture.otf.base64', import.meta.url), 'utf8'), 'base64');
  const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
  const resource = (path, bytes, format) => ({
    path, sha256: sha(bytes), format, source: 'test', license: 'fixture license',
    licenseReview: { status: 'confirmed', evidence: 'fixture' }, weights: [400],
    axes: { wght: { min: 100, max: 900 } },
  });
  const node = {
    id: '1:1', name: 'copy/title', type: 'TEXT', role: 'copy', status: 'determined', scope: 'page',
    parentId: '1:0', ancestorIds: ['1:0'],
    box: { x: 0, y: 0, w: 200, h: 40 }, parentBox: { x: 0, y: 0, w: 200, h: 40 },
    pageBox: { x: 0, y: 0, w: 800, h: 600 }, renderBox: { x: 0, y: 0, w: 200, h: 40 }, rotation: 0,
    layout: { layoutSizingHorizontal: 'FIXED', layoutSizingVertical: 'FIXED' },
    text: { characters: '原文', fontFamily: 'One Page Fixture', fontWeight: 400, fontStyle: 'Normal',
      fontPostScriptName: 'OnePageFixture-Regular', fontSize: 40, lineHeight: 48, lineHeightPercent: 120,
      letterSpacing: 0, autoResize: 'NONE' },
  };
  const inventory = { nodes: [node], relations: [], attachments: {} };
  const fonts = {
    faces: [{
      key: 'One Page Fixture/400',
      locations: [{ end: 'pc', nodeId: '1:1' }],
      langs: { cn: { resource: 'base', digest: sha(baseBytes) }, en: { resource: 'target', digest: sha(targetBytes) } },
    }],
    resources: {
      base: resource('resources/fonts/base.otf', baseBytes, 'otf'),
      target: resource('resources/fonts/target.otf', targetBytes, 'otf'),
    },
  };
  const b3 = {
    payloads: new Map([
      [PACK_FILES.fonts, JSON.stringify(fonts)],
      [PACK_FILES.translations, JSON.stringify({
        matched: [{ end: 'pc', nodeId: '1:1', characters: '原文', byLang: { en: translation } }],
        pending: [],
      })],
      [PACK_FILES.assets, JSON.stringify({ assets: [], retained: [] })],
      [endFile('pc'), JSON.stringify({ inventory })],
      ['resources/fonts/base.otf', baseBytes],
      ['resources/fonts/target.otf', targetBytes],
    ]),
  };
  const meta = {
    ends: ['pc'], baseLanguage: 'cn',
    nodes: [{ end: 'pc', nodeId: '1:1', domId: 'copy-quote', role: 'copy', module: 'sec', text: '原文' }],
  };
  const locale = prepareLocale({
    b3, meta, lang: 'en', runtimeSource: "const m={en:['OK','OK']};", originalCss: '', scopeLanguages: ['cn', 'en'],
  });
  return { locale, b3, meta, targetBytes };
}

test('SC-C3 Chromium：prepareLocale 直接接收弯引号 → ASCII 规范化 + warning → verifyLocaleFontRows 通过',
  { skip: skipWithoutPlaywright() }, async () => {
    const { locale, b3, meta, targetBytes } = makeQuoteLocaleFixture('It\u2019s \u201Cgreat\u201D');
    const row = locale.rows[0];
    assert.equal(row.text, "It's \"great\"");
    const warningEntry = locale.lists.translationWarnings.find((item) => item.warnings?.includes('英文弯引号已规范为 ASCII 直引号'));
    assert.ok(warningEntry, JSON.stringify(locale.lists.translationWarnings));
    assert.ok(!row.text.includes('\u2019') && !row.text.includes('\u201C') && !row.text.includes('\u201D'));
    const resource = row.targetFont.resources[0];
    assert.ok(resource.alias);
    assert.equal(row.slotKind, undefined);
    enrichLocaleRowsTypography(locale, { meta, b3 });
    const { browser } = await launchChromium();
    try {
      const context = await browser.newContext({ viewport: { width: 800, height: 600 }, serviceWorkers: 'block' });
      try {
        const page = await context.newPage();
        const b64 = targetBytes.toString('base64');
        // 测试夹具字体不含空格字形（可见 ASCII 之外码点为空），DOM 渲染时去掉空格以避免空格回退；
        // verifyLocaleFontRows 的覆盖校验仍以 row.text 为准。
        await page.setContent(`<!doctype html><html lang="en"><head><style>
          @font-face{font-family:${resource.alias};src:url(data:font/otf;base64,${b64}) format('opentype');font-weight:400;font-display:block}
          #${row.id}{font-family:${resource.alias},sans-serif;font-weight:400;font-size:40px}
        </style></head><body><p id="${row.id}">${row.text.replace(/ /g, '')}</p></body></html>`);
        await page.evaluate(() => document.fonts.ready.then(() => undefined));
        const proofs = await verifyLocaleFontRows(page, context, [row]);
        assert.equal(proofs.length, 1);
        assert.equal(proofs[0].id, row.id);
      } finally { await context.close(); }
    } finally { await browser.close(); }
  });

test('SC-C1 Chromium：textAutoResize=HEIGHT 说明槽位自然换行不缩字且 measureLocale 放行 overflowH',
  { skip: skipWithoutPlaywright() }, async () => {
    assert.equal(classifyTypographySlot({ fontGeometry: { autoResize: 'HEIGHT' } }), SLOT_KIND.UNBOUNDED_WRAP);
    const dir = tmpRoot();
    try {
      const text = 'A long explanatory copy that naturally wraps across multiple lines without shrinking.';
      writeFileSync(join(dir, 'en.html'), '<!doctype html><html lang="en"><head><style>'
        + 'html{font-size:200px}body{margin:0}'
        + '#desc1{width:120px;margin:0;font-family:Arial,sans-serif;font-size:16px;line-height:24px;white-space:pre-wrap;height:auto}'
        + '</style></head><body><div data-device="pc"><section class="screen is-current" data-screen="s1" id="s1">'
        + `<p id="desc1">${text}</p></section></div>`
        + '<script>window.OnePageConfig={actions:{},bindings:{},social:{}};</script></body></html>');
      const node = {
        id: 'desc-node', name: 'copy/说明正文', type: 'TEXT', role: 'copy', scope: 'page',
        parentId: 'p', ancestorIds: ['p'], layout: {}, text: { characters: text, autoResize: 'HEIGHT' },
      };
      const locale = {
        lang: 'en', tag: 'en',
        byEnd: { pc: new Map([['desc-node', node]]) },
        rows: [{
          id: 'desc1', end: 'pc', screen: 's1', parent: 'p', nodeId: 'desc-node', role: 'copy',
          untranslated: true, box: { w: 120, h: 20 }, text, source: text,
        }],
        rules: new Set(), lists: { adjustments: [] },
      };
      enrichLocaleRowsTypography(locale, {});
      assert.equal(locale.rows[0].slotKind, SLOT_KIND.UNBOUNDED_WRAP);
      assert.equal(locale.rows[0].unboundedHeight, true);
      const { browser } = await launchChromium();
      try {
        const measured = await measureLocale(browser, dir, locale, { ends: ['pc'] });
        const record = measured.find((item) => item.state === 's1');
        const row = record.rows.find((item) => item.id === 'desc1');
        assert.equal(row.overflowH, false, 'HEIGHT 无限高槽位不得按固定单行盒高判 overflowH');
        assert.equal(row.overflowW, false);
        assert.equal(row.overflow, false);
        assert.ok(row.inkLines >= 2, '长译文应自然折行');
        const originalFontPx = row.fontPx;
        const broken = planAdjustments(locale, measured, 0);
        assert.deepEqual(broken, [], '自然换行后无需缩字/调整');
        assert.equal(locale.rules.size, 0, '不应写入任何缩字规则');
        assert.equal(row.fontPx, originalFontPx);
      } finally { await browser.close(); }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

test('SC-C2 Chromium：buildVerticalCenterRules 兼容 C2 grid+margin、水平 flex 与纯文本',
  { skip: skipWithoutPlaywright() }, async () => {
    const nodeMap = new Map([
      ['n-text', { id: 'n-text', type: 'TEXT', role: 'copy', layout: {} }],
      ['n-h', { id: 'n-h', type: 'FRAME', role: 'grp', layout: { layoutMode: 'HORIZONTAL' } }],
      ['n-grid', { id: 'n-grid', type: 'FRAME', role: 'grp', layout: {} }],
    ]);
    const rules = buildVerticalCenterRules({
      tag: 'en',
      byEnd: { pc: nodeMap },
      verticalCenterRegions: [
        { nodeId: 'n-text', domId: 'dom-text', role: 'copy', align: 'v-center' },
        { nodeId: 'n-h', domId: 'dom-h', role: 'grp', align: 'v-center' },
        { nodeId: 'n-grid', domId: 'dom-grid', role: 'grp', align: 'v-center' },
      ],
    });
    assert.ok(rules.includes('html:lang(en) #dom-text{display:flex;flex-direction:column;justify-content:center}'));
    assert.ok(rules.includes('html:lang(en) #dom-h{display:flex;flex-direction:row;align-items:center}'));
    assert.ok(rules.includes('html:lang(en) #dom-grid{display:grid;align-content:center}'));
    assert.ok(rules.includes('html:lang(en) #dom-grid > *{grid-area:auto;margin-top:0}'));
    const { browser } = await launchChromium();
    try {
      const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
      await page.setContent(`<!doctype html><html lang="en"><head><style>
        body{margin:0}
        #dom-text{width:200px;height:120px}
        #dom-text .inner{height:20px}
        #dom-h{width:300px;height:100px;gap:10px}
        #dom-h .a{width:30px;height:20px;background:#111}
        #dom-h .b{width:30px;height:40px;background:#222}
        #dom-grid{width:200px;height:100px}
        #dom-grid .grid-child{height:20px;margin-top:80px;background:#333}
        ${rules.join('\n')}
      </style></head><body>
        <div id="dom-text"><div class="inner">Text</div></div>
        <div id="dom-h"><div class="a"></div><div class="b"></div></div>
        <div id="dom-grid"><div class="grid-child"></div></div>
      </body></html>`);
      const facts = await page.evaluate(() => {
        const centerY = (el) => { const r = el.getBoundingClientRect(); return (r.top + r.bottom) / 2; };
        const textParent = document.getElementById('dom-text');
        const textChild = textParent.querySelector('.inner');
        const h = document.getElementById('dom-h');
        const a = h.querySelector('.a');
        const b = h.querySelector('.b');
        const grid = document.getElementById('dom-grid');
        const gridChild = grid.querySelector('.grid-child');
        const ar = a.getBoundingClientRect();
        const br = b.getBoundingClientRect();
        return {
          textDelta: Math.abs(centerY(textParent) - centerY(textChild)),
          hDeltaA: Math.abs(centerY(h) - centerY(a)),
          hDeltaB: Math.abs(centerY(h) - centerY(b)),
          horizontalOrder: br.left > ar.right,
          hDirection: getComputedStyle(h).flexDirection,
          gridDelta: Math.abs(centerY(grid) - centerY(gridChild)),
          gridChildMarginTop: getComputedStyle(gridChild).marginTop,
        };
      });
      assert.ok(facts.textDelta <= 2, '纯文本形垂直居中误差 <=2px：' + facts.textDelta);
      assert.ok(facts.hDeltaA <= 2 && facts.hDeltaB <= 2, '水平 flex 交叉轴垂直居中误差 <=2px');
      assert.equal(facts.horizontalOrder, true, '水平容器未被翻转成纵向');
      assert.equal(facts.hDirection, 'row');
      assert.ok(facts.gridDelta <= 2, 'C2 grid+margin 垂直居中误差 <=2px：' + facts.gridDelta);
      assert.equal(facts.gridChildMarginTop, '0px', '直属子节点 margin-top 被中和');
    } finally { await browser.close(); }
  });

test('SC-C2 Chromium：C2 grid 多子节点不塌陷重叠且组合包络垂直居中',
  { skip: skipWithoutPlaywright() }, async () => {
    const nodeMap = new Map([
      ['n-grid-multi', { id: 'n-grid-multi', type: 'FRAME', role: 'grp', layout: {}, parentId: 'sec' }],
      ['gc1', { id: 'gc1', parentId: 'n-grid-multi', box: { y: 0, h: 20 } }],
      ['gc2', { id: 'gc2', parentId: 'n-grid-multi', box: { y: 60, h: 20 } }],
    ]);
    const rules = buildVerticalCenterRules({
      tag: 'en',
      byEnd: { pc: nodeMap },
      verticalCenterRegions: [{ nodeId: 'n-grid-multi', domId: 'grid-multi', role: 'grp', align: 'v-center' }],
    });
    assert.ok(rules.some((rule) => rule.includes('#grid-multi{display:grid;align-content:center;row-gap:0.2000rem}')), JSON.stringify(rules));
    assert.ok(rules.includes('html:lang(en) #grid-multi > *{grid-area:auto;margin-top:0}'));
    const { browser } = await launchChromium();
    try {
      const page = await browser.newPage({ viewport: { width: 600, height: 500 } });
      await page.setContent(`<!doctype html><html lang="en"><head><style>
        html{font-size:200px}
        body{margin:0}
        #grid-multi{width:200px;height:200px}
        .gc{grid-area:1/1;height:20px;background:#333}
        #gc1{margin-top:40px}
        #gc2{margin-top:100px}
        ${rules.join('\n')}
      </style></head><body>
        <div id="grid-multi"><div id="gc1" class="gc"></div><div id="gc2" class="gc"></div></div>
      </body></html>`);
      const facts = await page.evaluate(() => {
        const container = document.getElementById('grid-multi').getBoundingClientRect();
        const c1 = document.getElementById('gc1').getBoundingClientRect();
        const c2 = document.getElementById('gc2').getBoundingClientRect();
        const envelopeCenter = (Math.min(c1.top, c2.top) + Math.max(c1.bottom, c2.bottom)) / 2;
        const containerCenter = (container.top + container.bottom) / 2;
        return { c1Top: c1.top, c1Bottom: c1.bottom, c2Top: c2.top, c2Bottom: c2.bottom, envelopeCenter, containerCenter };
      });
      assert.ok(facts.c2Top >= facts.c1Bottom, '多子节点不得塌陷重叠：' + JSON.stringify(facts));
      assert.ok(Math.abs(facts.envelopeCenter - facts.containerCenter) <= 2,
        '两子节点组合包络垂直中心应与容器中心对齐：' + JSON.stringify(facts));
    } finally { await browser.close(); }
  });

test('SC-C1：非旋转硬单行基线写 nowrap，高盒按钮不折行', { skip: skipWithoutPlaywright() }, async () => {
  const locale = {
    lang: 'en', tag: 'en',
    rows: [
      { id: 'hard-high', slotKind: SLOT_KIND.HARD_SINGLE_LINE, rotated: false },
      { id: 'hard-rot', slotKind: SLOT_KIND.HARD_SINGLE_LINE, rotated: true },
    ],
    rules: new Set(), lists: { adjustments: [] },
  };
  applyHardSingleNowrapRules(locale);
  assert.ok([...locale.rules].includes('html:lang(en) #hard-high{white-space:nowrap}'));
  assert.ok([...locale.rules].includes('html:lang(en) #hard-rot{white-space:nowrap}'), '旋转硬单行同样写基线 nowrap');
  const rules = [...locale.rules].join('\n');
  const { browser } = await launchChromium();
  try {
    const page = await browser.newPage({ viewport: { width: 400, height: 300 } });
    await page.setContent(`<!doctype html><html lang="en"><head><style>
      body{margin:0;font-family:Arial,sans-serif}
      .copy{white-space:pre-wrap;font-size:16px;line-height:24px}
      #hard-high{width:80px;height:100px}
      ${rules}
    </style></head><body><div id="hard-high" class="copy">High box hard single line label</div></body></html>`);
    const facts = await page.evaluate(() => {
      const el = document.getElementById('hard-high');
      const range = document.createRange();
      range.selectNodeContents(el);
      return { whiteSpace: getComputedStyle(el).whiteSpace, lineCount: range.getClientRects().length };
    });
    assert.equal(facts.whiteSpace, 'nowrap');
    assert.equal(facts.lineCount, 1, '高盒硬单行必须保持单行不折行：' + JSON.stringify(facts));
  } finally { await browser.close(); }
});

test('SC-C4 Chromium：旋转 -45deg 韩语 + Model-900 元素断行审计 0 误报',
  { skip: skipWithoutPlaywright() }, async () => {
    const { browser } = await launchChromium();
    try {
      const page = await browser.newPage({ viewport: { width: 500, height: 400 } });
      const text = applySemanticCopyPreparation('별빛이 Model-900 산과 강을', { lang: 'en' });
      await page.setContent(`<!doctype html><html lang="ko"><head><style>
        body{margin:0;font-family:"Malgun Gothic",Arial,sans-serif;font-size:16px;line-height:24px}
        #rot{display:inline-block;width:260px;transform:rotate(-45deg);transform-origin:center;white-space:pre-wrap;overflow-wrap:normal;word-break:keep-all}
      </style></head><body><div id="rot"></div></body></html>`);
      await page.evaluate((value) => { document.getElementById('rot').textContent = value; }, text);
      const audited = await auditRenderedLineBreaks(page, {
        selectors: ['#rot'], lang: 'ko', orphanRatio: 0.01, ignoreOverflow: true,
      });
      assert.equal(audited.results[0].rotated, true);
      assert.equal(audited.results[0].krWordSplit, false);
      assert.equal(audited.results[0].atomicSplits.length, 0);
      assert.equal(audited.ok, true, JSON.stringify(audited.violations));
    } finally { await browser.close(); }
  });

test('SC-C1：modal flex frame 硬单行直接文本 child 输出 nowrap 而非 pre-wrap', () => {
  const frame = {
    kind: 'modal', frameId: 'modal-frame-1', end: 'pc', layoutMode: 'VERTICAL',
    layoutSizingHorizontal: 'FIXED', itemSpacing: 8, counterAxisAlignItems: null,
    box: { x: 100, y: 100, w: 400, h: 200 }, grpBox: { x: 0, y: 0, w: 800, h: 600 },
    children: [
      { domId: 'child-hard', text: true, name: 'btn/提交', role: 'copy', type: 'TEXT', box: { w: 120, h: 24 }, layoutSizingHorizontal: 'FIXED' },
      { domId: 'child-copy', text: true, name: 'copy/说明', role: 'copy', type: 'TEXT', box: { w: 220, h: 60 }, layoutSizingHorizontal: 'FIXED' },
    ],
  };
  const rules = flexFrameRules('en', frame);
  const hardRule = rules.find((rule) => rule.includes('#child-hard'));
  const copyRule = rules.find((rule) => rule.includes('#child-copy'));
  assert.ok(hardRule && hardRule.includes('white-space:nowrap'), hardRule);
  assert.equal(hardRule.includes('white-space:pre-wrap'), false, hardRule);
  assert.ok(copyRule && copyRule.includes('white-space:pre-wrap') && copyRule.includes('height:auto'), copyRule);
});

test('SC-C1 Chromium：modal flex frame 直接文本 child 走完整链路后 nowrap',
  { skip: skipWithoutPlaywright() }, async () => {
    const modal = { id: 'M1', type: 'FRAME', role: 'modal', name: 'modal/x', scope: 'page', parentId: null,
      box: { x: 0, y: 0, w: 800, h: 600 }, layout: {} };
    const grp = { id: 'G1', type: 'FRAME', role: 'grp', name: 'grp/x', scope: 'page', parentId: 'M1', ancestorIds: ['M1'],
      box: { x: 0, y: 0, w: 800, h: 600 }, layout: {} };
    const frame = { id: 'F1', type: 'FRAME', name: '说明区', scope: 'page', parentId: 'G1', ancestorIds: ['G1', 'M1'],
      box: { x: 100, y: 100, w: 300, h: 100 },
      layout: { layoutMode: 'VERTICAL', itemSpacing: 8, counterAxisAlignItems: 'CENTER', layoutSizingHorizontal: 'HUG', layoutSizingVertical: 'HUG' } };
    const child = { id: 'T1', type: 'TEXT', role: 'copy', name: '标题', scope: 'page', parentId: 'F1', ancestorIds: ['F1', 'G1', 'M1'],
      box: { x: 100, y: 100, w: 200, h: 30 }, layout: { layoutSizingHorizontal: 'HUG', layoutSizingVertical: 'HUG' },
      text: { characters: '标题', autoResize: 'WIDTH_AND_HEIGHT' } };
    const inventory = { nodes: [modal, grp, frame, child] };
    const byId = new Map(inventory.nodes.map((node) => [node.id, node]));
    const frames = collectModalFlexFrames({ end: 'pc', inventory, byId });
    assert.equal(frames.length, 1);
    assert.equal(frames[0].children[0].textAutoResize, 'WIDTH_AND_HEIGHT');
    assert.equal(frames[0].children[0].singleLine, true);
    assert.equal(frames[0].children[0].slotKind, SLOT_KIND.HARD_SINGLE_LINE);
    const domId = frames[0].children[0].domId;
    const locale = {
      lang: 'en', tag: 'en', byEnd: { pc: byId },
      rows: [{ id: domId, end: 'pc', nodeId: 'T1', role: 'copy', text: '标题' }],
      rules: new Set(), lists: { adjustments: [] },
    };
    enrichLocaleRowsTypography(locale, {});
    applyHardSingleNowrapRules(locale);
    assert.equal(locale.rows[0].slotKind, SLOT_KIND.HARD_SINGLE_LINE);
    const hardSingleDomIds = new Set(locale.rows.filter((row) => row.slotKind === SLOT_KIND.HARD_SINGLE_LINE).map((row) => row.id));
    const rules = [
      ...locale.rules,
      ...flexFrameRules('en', frames[0], { hardSingleDomIds }),
    ];
    const { browser } = await launchChromium();
    try {
      const page = await browser.newPage({ viewport: { width: 600, height: 400 } });
      await page.setContent(`<!doctype html><html lang="en"><head><style>
        .copy{white-space:pre-wrap}
        ${rules.join('\n')}
      </style></head><body><p class="copy" id="${domId}">标题</p></body></html>`);
      const whiteSpace = await page.evaluate((id) => getComputedStyle(document.getElementById(id)).whiteSpace, domId);
      assert.equal(whiteSpace, 'nowrap');
    } finally { await browser.close(); }
  });

test('SC-C1 Chromium：UNBOUNDED_WRAP 基线写语义换行 + height:auto，固定高盒多行不溢出',
  { skip: skipWithoutPlaywright() }, async () => {
    const locale = {
      lang: 'en', tag: 'en',
      rows: [{ id: 'desc-unbounded', slotKind: SLOT_KIND.UNBOUNDED_WRAP, flexAuto: false }],
      rules: new Set(), lists: { adjustments: [] },
    };
    applyUnboundedWrapBaselineRules(locale);
    const expected = 'html:lang(en) #desc-unbounded{' + semanticWrapCssForLang('en') + ';height:auto}';
    assert.ok([...locale.rules].includes(expected), JSON.stringify([...locale.rules]));
    const { browser } = await launchChromium();
    try {
      const page = await browser.newPage({ viewport: { width: 400, height: 300 } });
      const text = 'A long explanatory description that wraps across multiple lines naturally.';
      await page.setContent(`<!doctype html><html lang="en"><head><style>
        body{margin:0}
        .copy{font:16px/24px Arial,sans-serif;width:140px;height:20px;white-space:pre-wrap}
        ${[...locale.rules].join('\n')}
      </style></head><body><div id="desc-unbounded" class="copy">${text}</div></body></html>`);
      const facts = await page.evaluate(() => {
        const el = document.getElementById('desc-unbounded');
        const range = document.createRange();
        range.selectNodeContents(el);
        return {
          height: el.getBoundingClientRect().height,
          inkHeight: range.getBoundingClientRect().height,
          overflowW: el.scrollWidth > el.clientWidth + 1,
          overflowH: el.scrollHeight > el.clientHeight + 1,
        };
      });
      assert.ok(facts.height >= facts.inkHeight - 1, 'height:auto 应容纳多行墨迹：' + JSON.stringify(facts));
      assert.equal(facts.overflowW, false);
      assert.equal(facts.overflowH, false);
    } finally { await browser.close(); }
  });

test('SC-C1 Chromium：flex frame 内硬单行 flexAuto 超宽报 overflowW 并进入缩字链',
  { skip: skipWithoutPlaywright() }, async () => {
    const dir = tmpRoot();
    try {
      const text = 'HardLabelLongTextNowExtra';
      const makeHtml = (extraCss = '') => `<!doctype html><html lang="en"><head><style>
        html{font-size:100px}
        body{margin:0;font-family:Arial,sans-serif}
        #hard-flex{--font-size:0.16rem;font-size:var(--font-size);line-height:24px;width:190px;white-space:nowrap}
        ${extraCss}
      </style></head><body><div data-device="pc"><section class="screen is-current" data-screen="s1" id="s1">
        <div id="hard-flex" class="copy">${text}</div>
      </section></div><script>window.OnePageConfig={actions:{},bindings:{},social:{}};</script></body></html>`;
      writeFileSync(join(dir, 'en.html'), makeHtml());
      const row = {
        id: 'hard-flex', end: 'pc', screen: 's1', parent: 'p', role: 'copy',
        slotKind: SLOT_KIND.HARD_SINGLE_LINE, flexAuto: true, name: 'btn/提交',
        untranslated: true, box: { w: 380, h: 48 }, text, source: text,
      };
      const locale = { lang: 'en', tag: 'en', rows: [row], rules: new Set(), lists: { adjustments: [] } };
      const { browser } = await launchChromium();
      try {
        const measured0 = await measureLocale(browser, dir, locale, { ends: ['pc'] });
        let rowFact = measured0.find((r) => r.state === 's1').rows.find((r) => r.id === 'hard-flex');
        assert.equal(rowFact.overflowW, true, 'flexAuto 硬单行 nowrap 超宽必须报 overflowW');
        planAdjustments(locale, measured0, 0);
        assert.equal(locale.lists.adjustments.at(-1).kind, 'letter-spacing');
        writeFileSync(join(dir, 'en.html'), makeHtml([...locale.rules].join('\n')));
        const measured1 = await measureLocale(browser, dir, locale, { ends: ['pc'] });
        planAdjustments(locale, measured1, 1);
        assert.equal(locale.lists.adjustments.at(-1).kind, 'font-scale');
        const finalCss = [...locale.rules].join('\n');
        writeFileSync(join(dir, 'en.html'), makeHtml(finalCss));
        const measured2 = await measureLocale(browser, dir, locale, { ends: ['pc'] });
        rowFact = measured2.find((r) => r.state === 's1').rows.find((r) => r.id === 'hard-flex');
        assert.equal(rowFact.overflowW, false, '缩字后应不溢出：' + JSON.stringify(rowFact));
        const verifyPage = await browser.newPage({ viewport: { width: 800, height: 600 } });
        await verifyPage.setContent(makeHtml(finalCss));
        const delta = await verifyPage.evaluate(() => {
          const el = document.getElementById('hard-flex');
          return el.scrollWidth - el.clientWidth;
        });
        assert.ok(delta <= 1, '缩字后 scrollWidth <= clientWidth + 1：' + delta);
        await verifyPage.close();
      } finally { await browser.close(); }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

test('SC-C2 Chromium：measureLocale → assertBrowserObservationsClean 装饰标题居中门禁',
  { skip: skipWithoutPlaywright() }, async () => {
    const dir = tmpRoot();
    try {
      const makeHtml = (alignItems, decoMarginTop) => `<!doctype html><html lang="en"><head><style>
        body{margin:0}
        .flex-frame{display:flex;flex-direction:row;align-items:${alignItems};width:300px;height:60px}
        .deco{width:20px;height:20px;background:#111;margin-top:${decoMarginTop}px}
        #deco-title{font:20px/40px Arial,sans-serif;height:40px;margin:0}
      </style></head><body><div data-device="pc"><section class="screen is-current" data-screen="s1" id="s1">
        <div class="flex-frame" id="deco-group"><div class="deco"></div><p id="deco-title">Title</p><div class="deco"></div></div>
      </section></div><script>window.OnePageConfig={actions:{},bindings:{},social:{}};</script></body></html>`;
      const locale = { lang: 'en', tag: 'en', rows: [], rules: new Set(), lists: { adjustments: [] } };
      const { browser } = await launchChromium();
      try {
        writeFileSync(join(dir, 'en.html'), makeHtml('center', 0));
        const good = await measureLocale(browser, dir, locale, { ends: ['pc'] });
        const goodRecord = good.find((r) => r.state === 's1');
        assert.equal(goodRecord.decoratedTitleViolations, undefined, JSON.stringify(goodRecord.decoratedTitleViolations));
        assert.doesNotThrow(() => assertBrowserObservationsClean({ en: [goodRecord] }, ['en']));

        writeFileSync(join(dir, 'en.html'), makeHtml('flex-start', 0));
        const bad = await measureLocale(browser, dir, locale, { ends: ['pc'] });
        const badRecord = bad.find((r) => r.state === 's1');
        assert.ok(Array.isArray(badRecord.decoratedTitleViolations) && badRecord.decoratedTitleViolations.length === 1,
          JSON.stringify(badRecord.decoratedTitleViolations));
        assert.ok(badRecord.decoratedTitleViolations[0].maxDeltaPx > 2);
        assert.throws(() => assertBrowserObservationsClean({ en: [badRecord] }, ['en']), /装饰标题组垂直居中/);
      } finally { await browser.close(); }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

test('SC-C1：双组硬单行同时触发 fitGroup 底线抛错时仍合并输出两组改短清单', () => {
  const mk = (id, parent) => ({
    id, end: 'desktop', screen: 's1', parent, role: 'btn', slotKind: SLOT_KIND.HARD_SINGLE_LINE,
    overflow: true, overflowW: true, overflowH: false, fontPx: 12, designFontPx: 12, fontSource: 12, unit: 1,
    box: { w: 100, h: 24 }, text: 'Already at readable floor ' + id, lang: 'en',
  });
  const rows = [mk('btn-a', 'pA'), mk('btn-b', 'pB')];
  const locale = { lang: 'en', tag: 'en', rows, rules: new Set(), lists: { adjustments: [] } };
  const observations = () => [{ end: 'desktop', state: 's1', rows: rows.map((row) => ({ fontLoaded: true, ...row })) }];
  planAdjustments(locale, observations(), 0);
  let error = null;
  try { planAdjustments(locale, observations(), 1); } catch (caught) { error = caught; }
  assert.ok(error, '双组触底应抛错');
  assert.match(error.message, /底线/);
  assert.ok(error.copyShortenList, 'error.copyShortenList 必须存在');
  assert.equal(error.copyShortenList.schema, COPY_SHORTEN_SCHEMA);
  assert.deepEqual(new Set(error.copyShortenList.items.map((item) => item.nodeId)), new Set(['btn-a', 'btn-b']));
  assert.ok(locale.lists.copyShortenRecommendations, 'locale.lists.copyShortenRecommendations 必须存在');
  assert.deepEqual(new Set(locale.lists.copyShortenRecommendations.items.map((item) => item.nodeId)), new Set(['btn-a', 'btn-b']));
  assert.equal(error.copyShortenList.flaggedCount, error.copyShortenList.items.length);
});

test('SC-C1：两组独立硬单行同时触底时改短清单合并而非互相覆盖', () => {
  const mk = (id, parent) => ({
    id, end: 'desktop', screen: 's1', parent, role: 'btn', slotKind: SLOT_KIND.HARD_SINGLE_LINE,
    overflow: true, overflowW: true, overflowH: false, fontPx: 16, designFontPx: 16, fontSource: 16, unit: 1,
    box: { w: 100, h: 24 }, text: 'A long single-line button label beyond floor ' + id, lang: 'en',
  });
  const rows = [mk('btn-a', 'pA'), mk('btn-b', 'pB')];
  const locale = { lang: 'en', tag: 'en', rows, rules: new Set(), lists: { adjustments: [] } };
  const observations = () => [{ end: 'desktop', state: 's1', rows: rows.map((row) => ({ fontLoaded: true, ...row })) }];
  planAdjustments(locale, observations(), 0);
  planAdjustments(locale, observations(), 1);
  const report = locale.lists.copyShortenRecommendations;
  assert.ok(report);
  assert.equal(report.schema, COPY_SHORTEN_SCHEMA);
  assert.deepEqual(new Set(report.items.map((item) => item.nodeId)), new Set(['btn-a', 'btn-b']));
  assert.equal(report.flaggedCount, report.items.length);
  assert.match(report.markdown, /btn-a/);
  assert.match(report.markdown, /btn-b/);
});

test('SC-C4：多轴目标字体 enrich 后主资源 coveredChars 显式含 U+2060，满足 projectLocaleMeta 活文字契约', () => {
  const fixtureBytes = Buffer.from(readFileSync(new URL('./fixtures/fonts/e-copy-fixture.otf.base64', import.meta.url), 'utf8'), 'base64');
  const sha = createHash('sha256').update(fixtureBytes).digest('hex');
  const alias = 'locale-en-' + sha;
  const rawText = 'Model-900 ×10';
  const rawChars = [...new Set([...rawText].filter((ch) => ![10, 13, 32].includes(ch.codePointAt(0))))];
  const expectedAxes = { wght: 400, wdth: 100 };
  const resource = {
    alias, family: 'One Page Fixture', postscript: 'OnePageFixture-Regular',
    familyAliases: ['One Page Fixture'], postscriptAliases: ['OnePageFixture-Regular'],
    primary: true, identityMode: 'multi-axis', multiAxis: true, expectedAxes,
    coveredChars: rawChars, missingChars: [], coverageError: null,
  };
  const row = {
    id: 'copy-multi', lang: 'en', tag: 'en', end: 'pc', nodeId: '1:1', role: 'copy',
    name: 'copy/title', text: rawText, source: '原文',
    fontGeometry: { fontWeight: 400, fontSize: 24, lineHeight: 30, fontItalic: false, letterSpacing: 0 },
    targetFont: {
      alias, family: 'One Page Fixture', postscript: 'OnePageFixture-Regular',
      familyAliases: ['One Page Fixture'], postscriptAliases: ['OnePageFixture-Regular'],
      identityMode: 'multi-axis', multiAxis: true, expectedWeight: 400, styleApplied: true,
      expectedAxes, variationSettings: "'wght' 400, 'wdth' 100",
      resources: [resource],
    },
  };
  const locale = {
    lang: 'en', tag: 'en',
    files: new Map([['css/font/' + sha + '.otf', fixtureBytes]]),
    rows: [row],
    lists: { adjustments: [] },
  };
  enrichLocaleRowsTypography(locale, { meta: {}, b3: null });
  assert.ok(row.text.includes('\u2060'), row.text);
  assert.ok(row.targetFont.resources[0].coveredChars.includes('\u2060'), JSON.stringify(row.targetFont.resources[0].coveredChars));
  const meta = {
    baseLanguage: 'cn', ends: ['pc'],
    nodes: [{ end: 'pc', nodeId: '1:1', domId: 'copy-multi', role: 'copy', module: 'sec', text: '原文' }],
  };
  const projected = projectLocaleMeta(meta, locale, 'en');
  const projectedNode = projected.nodes.find((node) => node.domId === 'copy-multi');
  assert.ok(projectedNode.text.includes('\u2060'));
  const projectedResources = projectedNode.fontInstance.resources;
  assert.ok(projectedResources[0].coveredChars.includes('\u2060'));
  const declared = new Set(projectedResources.flatMap((item) => item.coveredChars));
  const textChars = [...new Set([...projectedNode.text].filter((ch) => ![10, 13, 32].includes(ch.codePointAt(0))))];
  assert.ok(textChars.every((ch) => declared.has(ch)), 'text 中全部非空白字符均须被 resources.coveredChars 覆盖：' + textChars.filter((ch) => !declared.has(ch)).join(''));
});

test('SC-C4 Chromium：缺 U+2011/U+00A0 的 e-copy 字体原子词元 span 包裹 0 拆行与严格 0 系统回退',
  { skip: skipWithoutPlaywright() }, async () => {
    const { locale, b3, meta } = makeQuoteLocaleFixture('Model-900, Jan 14, 100 %');
    const row = locale.rows[0];
    enrichLocaleRowsTypography(locale, { meta, b3 });
    assert.equal(row.wrapAtomicTokens, true, '缺 NBSP + 带空格原子词元应触发 wrapAtomicTokens');
    assert.equal(row.text, 'Model-900, Jan 14, 100 %', 'row.text 保持原 ASCII 词元，不插入 NBSP/U+2011');
    assert.ok(!row.text.includes('\u00A0') && !row.text.includes('\u2011'));
    assert.ok(Array.isArray(row.atomicTokenRanges) && row.atomicTokenRanges.length === 3);
    const wrappedModel = wrapAtomicTokensHtml('Model-900');
    const wrappedDate = wrapAtomicTokensHtml('Jan 14');
    const wrappedUnit = wrapAtomicTokensHtml('100 %');
    assert.equal(wrappedModel, '<span data-atomic-flow style="display:inline"><span data-atomic-token style="white-space:nowrap">Model-900</span></span>');
    assert.equal(wrappedDate, '<span data-atomic-flow style="display:inline"><span data-atomic-token style="white-space:nowrap">Jan 14</span></span>');
    assert.equal(wrappedUnit, '<span data-atomic-flow style="display:inline"><span data-atomic-token style="white-space:nowrap">100 %</span></span>');
    const wrappedRow = wrapAtomicTokensHtml(row.text);
    assert.ok(wrappedRow.includes('<span data-atomic-token style="white-space:nowrap">Model-900</span>'));
    assert.ok(wrappedRow.includes('<span data-atomic-token style="white-space:nowrap">Jan 14</span>'));
    assert.ok(wrappedRow.includes('<span data-atomic-token style="white-space:nowrap">100 %</span>'));
    const { browser } = await launchChromium();
    try {
      // 1) localeHtml 写回：拆分文本节点为 span 且 textContent 保持不变。
      const htmlPage = await browser.newPage({ viewport: { width: 800, height: 600 } });
      const source = '<!doctype html><html lang="zh-CN"><head><script src="js/config.js" defer></script></head>'
        + '<body><p id="copy-quote">原文</p></body></html>';
      const html = await localeHtml(htmlPage, source, {
        tag: 'en', lang: 'en', rows: [row], images: [], excluded: [],
        localizedRuntime: false, flexFrames: [],
      }, 'zh-CN');
      assert.ok(html.includes('data-atomic-token'));
      await htmlPage.setContent(html);
      const domFacts = await htmlPage.evaluate(() => {
        const el = document.getElementById('copy-quote');
        return {
          text: el.textContent,
          flowCount: el.querySelectorAll('[data-atomic-flow]').length,
          spans: [...el.querySelectorAll('[data-atomic-token]')].map((node) => ({
            text: node.textContent, whiteSpace: getComputedStyle(node).whiteSpace,
          })),
        };
      });
      assert.equal(domFacts.text, row.text);
      assert.equal(domFacts.flowCount, 1, '内联内容应整体包进唯一 data-atomic-flow');
      assert.equal(domFacts.spans.length, 3);
      assert.ok(domFacts.spans.every((span) => span.whiteSpace === 'nowrap'));

      // CRLF 文案：localeHtml 基于 normNl(row.text) 重新提取 ranges，精确包裹且不错位。
      const crlfRow = {
        ...row, id: 'copy-crlf', source: 'Intro\nModel-900 100 %', text: 'Intro\r\nModel-900 100 %',
        wrapAtomicTokens: true,
      };
      delete crlfRow.atomicTokenRanges;
      const crlfSource = '<!doctype html><html lang="zh-CN"><head><script src="js/config.js" defer></script></head>'
        + '<body><p id="copy-crlf">Intro\nModel-900 100 %</p></body></html>';
      const crlfHtml = await localeHtml(htmlPage, crlfSource, {
        tag: 'en', lang: 'en', rows: [crlfRow], images: [], excluded: [],
        localizedRuntime: false, flexFrames: [],
      }, 'zh-CN');
      await htmlPage.setContent(crlfHtml);
      const crlfFacts = await htmlPage.evaluate(() => {
        const el = document.getElementById('copy-crlf');
        return {
          text: el.textContent,
          spans: [...el.querySelectorAll('[data-atomic-token]')].map((node) => node.textContent),
        };
      });
      assert.equal(crlfFacts.text, 'Intro\nModel-900 100 %');
      assert.deepEqual(crlfFacts.spans, ['Model-900', '100 %']);
      await htmlPage.close();

      // 2) 30/35/45px 窄容器：Jan 14 / 100 % / Model-900 / ×10 全部 0 拆行。
      const linePage = await browser.newPage({ viewport: { width: 800, height: 600 } });
      const wrappedTimes = wrapAtomicTokensHtml('×10');
      await linePage.setContent(`<!doctype html><html lang="en"><head><style>
        body{margin:0}
        .narrow{font:16px/24px Arial,sans-serif;margin:4px 0;white-space:normal;word-break:normal}
        #t-model{width:45px}
        #t-times{width:45px}
        #t-unit{width:35px}
        #t-date{width:30px}
      </style></head><body>
        <div id="t-model" class="narrow">${wrappedModel}</div>
        <div id="t-times" class="narrow">${wrappedTimes}</div>
        <div id="t-unit" class="narrow">${wrappedUnit}</div>
        <div id="t-date" class="narrow">${wrappedDate}</div>
      </body></html>`);
      const audit = await auditRenderedLineBreaks(linePage, {
        selectors: ['#t-model', '#t-times', '#t-unit', '#t-date'], lang: 'en', ignoreOverflow: true,
        atomicTokens: ['Model-900', '×10', '100 %', 'Jan 14'],
      });
      assert.equal(audit.ok, true, JSON.stringify(audit.violations));
      assert.ok(audit.results.every((item) => item.atomicSplits.length === 0));
      await linePage.close();

      // 3) 严格 0 系统回退：e-copy 字体渲染无空格原子词元 Model-900（\\u2060-\\u2060）。
      const strictFixture = makeQuoteLocaleFixture('Model-900');
      const strictLocale = strictFixture.locale;
      const strictRow = strictLocale.rows[0];
      enrichLocaleRowsTypography(strictLocale, { meta: strictFixture.meta, b3: strictFixture.b3 });
      assert.equal(strictRow.wrapAtomicTokens, false);
      assert.ok(strictRow.text.includes('Model\u2060-\u2060900'), strictRow.text);
      const strictResource = strictRow.targetFont.resources[0];
      const strictB64 = Buffer.from(readFileSync(new URL('./fixtures/fonts/e-copy-fixture.otf.base64', import.meta.url), 'utf8'), 'base64').toString('base64');
      const context = await browser.newContext({ viewport: { width: 800, height: 600 }, serviceWorkers: 'block' });
      try {
        const page = await context.newPage();
        await page.setContent(`<!doctype html><html lang="en"><head><style>
          @font-face{font-family:${strictResource.alias};src:url(data:font/otf;base64,${strictB64}) format('opentype');font-weight:400;font-display:block}
          #${strictRow.id}{font-family:${strictResource.alias},sans-serif;font-weight:400;font-size:40px}
        </style></head><body><p id="${strictRow.id}">${strictRow.text}</p></body></html>`);
        await page.evaluate(() => document.fonts.ready.then(() => undefined));
        const proofs = await verifyLocaleFontRows(page, context, [strictRow]);
        assert.equal(proofs.length, 1);
        const gate = await verifyFontsReadyZeroFallback(page, { selectors: ['#' + strictRow.id], timeoutMs: 10000 });
        assert.equal(gate.ok, true, JSON.stringify(gate.violations));
        const missingVisible = structuredClone(strictRow);
        missingVisible.text = strictRow.text + '\u2605';
        missingVisible.targetFont.resources[0].coveredChars = [...new Set([...missingVisible.targetFont.resources[0].coveredChars, '\u2605'])];
        await page.setContent(`<!doctype html><html lang="en"><head><style>
          @font-face{font-family:${strictResource.alias};src:url(data:font/otf;base64,${strictB64}) format('opentype');font-weight:400;font-display:block}
          #${strictRow.id}{font-family:${strictResource.alias},sans-serif;font-weight:400;font-size:40px}
        </style></head><body><p id="${strictRow.id}">${missingVisible.text}</p></body></html>`);
        await page.evaluate(() => document.fonts.ready.then(() => undefined));
        await assert.rejects(() => verifyLocaleFontRows(page, context, [missingVisible]), /系统字体回退|字形/);
      } finally { await context.close(); }
    } finally { await browser.close(); }
  });

test('SC-C4 Chromium：覆盖 U+00A0 的真实字体原子词元 span 0 拆行、宽度一致且严格 0 系统回退',
  { skip: skipWithoutPlaywright() }, async () => {
    const fontCandidates = [
      join(process.env.WINDIR ?? 'C:/Windows', 'Fonts', 'arial.ttf'),
      '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
      '/Library/Fonts/Arial.ttf',
    ];
    let fontBytes = null;
    for (const candidate of fontCandidates) {
      try { fontBytes = readFileSync(candidate); break; } catch { /* try next */ }
    }
    assert.ok(fontBytes, '需要本机真实字体用于测试');
    const b64 = fontBytes.toString('base64');
    const { browser } = await launchChromium();
    try {
      const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
      await page.setContent(`<!doctype html><html lang="en"><head><style>
        @font-face{font-family:RealArial;src:url(data:font/ttf;base64,${b64}) format('truetype');font-weight:400;font-display:block}
        body{margin:0}
        .narrow{font:16px/24px RealArial,sans-serif;margin:4px 0;white-space:normal;word-break:normal}
        #t-date{width:30px}
        #t-unit{width:35px}
        #t-model{width:45px}
        #t-times{width:45px}
        #w-plain{font:16px RealArial,sans-serif;white-space:pre}
        #w-wrapped{font:16px RealArial,sans-serif;white-space:pre}
      </style></head><body>
        <div id="t-date" class="narrow">${wrapAtomicTokensHtml('Jan 14')}</div>
        <div id="t-unit" class="narrow">${wrapAtomicTokensHtml('100 %')}</div>
        <div id="t-model" class="narrow">${wrapAtomicTokensHtml('Model-900')}</div>
        <div id="t-times" class="narrow">${wrapAtomicTokensHtml('×10')}</div>
        <div><span id="w-plain">Jan 14</span></div>
        <div><span id="w-wrapped">${wrapAtomicTokensHtml('Jan 14')}</span></div>
      </body></html>`);
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      const audit = await auditRenderedLineBreaks(page, {
        selectors: ['#t-date', '#t-unit', '#t-model', '#t-times'], lang: 'en', ignoreOverflow: true,
        atomicTokens: ['Jan 14', '100 %', 'Model-900', '×10'],
      });
      assert.equal(audit.ok, true, JSON.stringify(audit.violations));
      assert.ok(audit.results.every((item) => item.atomicSplits.length === 0));
      const widths = await page.evaluate(() => ({
        plain: document.getElementById('w-plain').getBoundingClientRect().width,
        wrapped: document.getElementById('w-wrapped').getBoundingClientRect().width,
      }));
      assert.ok(Math.abs(widths.plain - widths.wrapped) <= 0.5, 'span 包裹保留原空格宽度：' + JSON.stringify(widths));
      const gate = await verifyFontsReadyZeroFallback(page, {
        selectors: ['#t-date', '#t-unit', '#t-model', '#t-times'], timeoutMs: 10000,
      });
      assert.equal(gate.ok, true, JSON.stringify(gate.violations));
    } finally { await browser.close(); }
  });

test('SC-C3 Chromium：多语单笔画探针输出比值与推荐字重',
  { skip: skipWithoutPlaywright() }, async () => {
    const { browser } = await launchChromium();
    try {
      const report = await probeStemWidth({ browser, probePx: 80 });
      assert.equal(report.schema, 'onepage-stem-width-probe/v1');
      assert.equal(report.baseLang, 'zh-CN');
      assert.deepEqual(Object.keys(PROBE_GLYPHS), ['zh-CN', 'zh-TW', 'en', 'ja', 'ko']);
      assert.equal(report.results.length, 5);
      for (const item of report.results) {
        assert.ok(Number.isFinite(item.stemWidthPx) && item.stemWidthPx > 0, item.lang + ' 笔画宽度应 >0：' + item.stemWidthPx);
        assert.ok(Number.isFinite(item.ratioToBase) && item.ratioToBase > 0, item.lang + ' 比值应 >0');
        assert.ok([300, 400, 500].includes(item.recommendedWeight), item.lang + ' 推荐字重');
      }
      assert.equal(report.results.find((item) => item.lang === 'zh-CN').ratioToBase, 1);
    } finally { await browser.close(); }
  });

test('SC-C3 Chromium：font-ready-gate 真实 @font-face 通过，缺失/损坏字体回退必红',
  { skip: skipWithoutPlaywright() }, async () => {
    const fixtureBase64 = readFileSync(new URL('./fixtures/fonts/e-copy-fixture.otf.base64', import.meta.url), 'utf8').trim();
    const { browser } = await launchChromium();
    try {
      const page = await browser.newPage();
      await page.setContent(`<!doctype html><html lang="en"><head><style>
        @font-face{font-family:FixtureFont;src:url(data:font/otf;base64,${fixtureBase64}) format('opentype');font-weight:400;font-display:block}
        #ok{font-family:FixtureFont,sans-serif;font-size:32px}
      </style></head><body><p id="ok">Home</p></body></html>`);
      const okReport = await verifyFontsReadyZeroFallback(page, {
        selectors: ['#ok'],
        requiredFamilies: ['One Page Fixture'],
        timeoutMs: 10000,
      });
      assert.equal(okReport.ok, true, JSON.stringify(okReport.violations));
      assert.ok(okReport.results[0].fonts.every((font) => font.isCustomFont && font.glyphCount > 0));
      assert.doesNotThrow(() => assertFontsReadyZeroFallback(okReport));

      // 未被使用的备用 fallback 字体保持 unloaded，不得误杀。
      await page.setContent(`<!doctype html><html lang="en"><head><style>
        @font-face{font-family:MainFont;src:url(data:font/otf;base64,${fixtureBase64}) format('opentype');font-weight:400;font-display:block}
        @font-face{font-family:UnusedFallback;src:url(data:font/otf;base64,${fixtureBase64}) format('opentype');font-weight:400;font-display:block}
        #ok2{font-family:MainFont,UnusedFallback,sans-serif;font-size:32px}
      </style></head><body><p id="ok2">Home</p></body></html>`);
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      const statuses = await page.evaluate(() => [...document.fonts].map((face) => ({ family: face.family, status: face.status })));
      assert.ok(statuses.some((face) => face.family === 'UnusedFallback' && face.status === 'unloaded'), JSON.stringify(statuses));
      const fallbackReport = await verifyFontsReadyZeroFallback(page, {
        selectors: ['#ok2'],
        requiredFamilies: ['MainFont'],
        timeoutMs: 10000,
      });
      assert.equal(fallbackReport.ok, true, JSON.stringify(fallbackReport.violations));

      await page.setContent(`<!doctype html><html lang="en"><head><style>
        @font-face{font-family:BrokenFont;src:url(data:font/otf;base64,AAAA) format('opentype');font-weight:400;font-display:block}
        #bad{font-family:BrokenFont,sans-serif;font-size:32px}
      </style></head><body><p id="bad">Home</p></body></html>`);
      const badReport = await verifyFontsReadyZeroFallback(page, {
        selectors: ['#bad'],
        requiredFamilies: ['One Page Fixture'],
        timeoutMs: 10000,
      });
      assert.equal(badReport.ok, false);
      assert.ok(badReport.violations.length > 0);
      assert.ok(badReport.violations.some((item) => ['font-face-not-loaded', 'system-font-fallback', 'required-family-mismatch'].includes(item.type)),
        JSON.stringify(badReport.violations));
      assert.throws(() => assertFontsReadyZeroFallback(badReport), /字体就绪零回退门禁未通过/);

      // atomic-flow / atomic-token 嵌套 span 缺字回退也必须被聚合 CDP 校验拦截。
      await page.setContent(`<!doctype html><html lang="en"><head><style>
        @font-face{font-family:FixtureFont;src:url(data:font/otf;base64,${fixtureBase64}) format('opentype');font-weight:400;font-display:block}
        #nested{font-family:FixtureFont,sans-serif;font-size:32px}
      </style></head><body><p id="nested">Home<span data-atomic-flow style="display:inline"><span data-atomic-token style="white-space:nowrap">★</span></span></p></body></html>`);
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      const nestedReport = await verifyFontsReadyZeroFallback(page, { selectors: ['#nested'], timeoutMs: 10000 });
      assert.equal(nestedReport.ok, false, '嵌套 atomic span 缺字回退必须判红：' + JSON.stringify(nestedReport.violations));
      assert.ok(nestedReport.violations.some((item) => ['system-font-fallback', 'visible-glyph-shortfall', 'zero-glyph'].includes(item.type)),
        JSON.stringify(nestedReport.violations));
    } finally { await browser.close(); }
  });

test('SC-C4：语义断行 CSS、不间断词元绑定与语种文案预处理', () => {
  assert.match(semanticWrapCssForLang('ko'), /word-break:keep-all/);
  assert.match(semanticWrapCssForLang('kr'), /word-break:keep-all/);
  assert.match(semanticWrapCssForLang('en'), /word-break:normal/);
  assert.match(semanticWrapCssForLang('zh-CN'), /line-break:strict/);
  assert.equal(semanticWrapCssForLang('ko'), 'white-space:pre-wrap;overflow-wrap:normal;word-break:keep-all;line-break:strict');

  assert.equal(protectAtomicTokens('×10'), '×\u206010');
  assert.equal(protectAtomicTokens('x 10'), 'x\u00A010');
  assert.equal(protectAtomicTokens('100 %'), '100\u00A0%');
  assert.equal(protectAtomicTokens('50 ms'), '50\u00A0ms');
  assert.equal(protectAtomicTokens('24 h'), '24\u00A0h');
  assert.equal(protectAtomicTokens('12 GB'), '12\u00A0GB');
  assert.equal(protectAtomicTokens('30 FPS'), '30\u00A0FPS');
  assert.equal(protectAtomicTokens('10 px'), '10\u00A0px');
  assert.equal(protectAtomicTokens('Jan 14'), 'Jan\u00A014');
  assert.equal(protectAtomicTokens('"50 %"'), '"50\u00A0%"');
  assert.equal(protectAtomicTokens('50 %/s'), '50\u00A0%/s');
  assert.equal(protectAtomicTokens('2026-12-30'), '2026\u201112\u201130');
  assert.equal(protectAtomicTokens('Model-900'), 'Model\u2011900');
  assert.equal(protectAtomicTokens('Tier-2'), 'Tier\u20112');
  assert.equal(protectAtomicTokens('Series-X'), 'Series\u2011X');

  assert.equal(applySemanticCopyPreparation('It\u2019s ×10 Jan 14 Model-900', { lang: 'en' }),
    'It\'s ×\u206010 Jan\u00A014 Model\u2011900');
  assert.equal(applySemanticCopyPreparation('中文\u201C引号\u201D ×10', { lang: 'zh-CN' }),
    '中文\u201C引号\u201D ×\u206010');

  // 缺 U+2011 / U+00A0 时：U+2060 永不按 cmap 跳过；连字符/数字单位/月日用 U+2060 保底绑定。
  const missingSupported = new Set();
  assert.equal(protectAtomicTokens('×10', { supportedChars: missingSupported }), '×\u206010');
  assert.equal(protectAtomicTokens('Model-900', { supportedChars: missingSupported }), 'Model\u2060-\u2060900');
  assert.equal(protectAtomicTokens('Tier-2', { supportedChars: missingSupported }), 'Tier\u2060-\u20602');
  assert.equal(protectAtomicTokens('2026-12-30', { supportedChars: missingSupported }), '2026\u2060-\u206012\u2060-\u206030');
  assert.equal(protectAtomicTokens('100 %', { supportedChars: missingSupported }), '100 %');
  assert.equal(protectAtomicTokens('Jan 14', { supportedChars: missingSupported }), 'Jan 14');
  assert.equal(protectAtomicTokens('x 10', { supportedChars: missingSupported }), 'x 10');
  assert.equal(protectAtomicTokens('Model-900 100 % Jan 14', { supportedChars: new Set(['\u00A0']) }),
    'Model\u2060-\u2060900 100\u00A0% Jan\u00A014');
  assert.equal(protectAtomicTokens('Model\u2011900', { supportedChars: new Set() }), 'Model\u2060-\u2060900');
  assert.equal(protectAtomicTokens('2026\u201112\u201130', { supportedChars: new Set() }),
    '2026\u2060-\u206012\u2060-\u206030');

  const ranges = extractAtomicTokenRanges('Model-900 ×10 100 % Jan 14 2026-12-30 x 10');
  const tokens = ranges.map((range) => 'Model-900 ×10 100 % Jan 14 2026-12-30 x 10'.slice(range.start, range.end));
  for (const expected of ['Model-900', '×10', '100 %', 'Jan 14', '2026-12-30', 'x 10']) {
    assert.ok(tokens.includes(expected), expected + ' 应被提取：' + JSON.stringify(tokens));
  }
  assert.equal(wrapAtomicTokensHtml('Model-900 100 %'),
    '<span data-atomic-flow style="display:inline"><span data-atomic-token style="white-space:nowrap">Model-900</span> <span data-atomic-token style="white-space:nowrap">100 %</span></span>');
  const tokenTexts = (value) => extractAtomicTokenRanges(value).map((range) => value.slice(range.start, range.end));
  assert.deepEqual(tokenTexts('x 10'), ['x 10']);
  assert.deepEqual(tokenTexts('😀x 10'), ['x 10']);
  assert.deepEqual(tokenTexts('1,000 %'), ['1,000 %']);
  assert.deepEqual(tokenTexts('1,5 %'), ['1,5 %']);
  assert.equal(protectAtomicTokens('A ×\n10'), 'A ×\n10', '乘号正则不得吞换行');

  // 缺 NBSP 字体遇到已有 \u00A0 的原子词元：也走 wrapAtomicTokens + ASCII 归一并输出 span。
  const fixtureBytes = Buffer.from(readFileSync(new URL('./fixtures/fonts/e-copy-fixture.otf.base64', import.meta.url), 'utf8'), 'base64');
  const fixtureSha = createHash('sha256').update(fixtureBytes).digest('hex');
  const fixtureAlias = 'locale-en-' + fixtureSha;
  const nbspLocale = {
    lang: 'en', tag: 'en',
    files: new Map([['css/font/' + fixtureSha + '.otf', fixtureBytes]]),
    rows: [{
      id: 'nb-row', lang: 'en', end: 'pc', role: 'copy',
      text: 'Jan\u00A014 / 100\u00A0% / ×\u00A010',
      targetFont: { resources: [{ alias: fixtureAlias, coveredChars: [] }] },
    }],
    lists: { adjustments: [] },
  };
  enrichLocaleRowsTypography(nbspLocale, { meta: {}, b3: null });
  const nbRow = nbspLocale.rows[0];
  assert.equal(nbRow.wrapAtomicTokens, true, '缺 NBSP 字体遇到已有 NBSP 原子词元也应 wrapAtomicTokens');
  assert.equal(nbRow.text, 'Jan 14 / 100 % / × 10', 'NBSP 应归为 ASCII 空格');
  const nbWrapped = wrapAtomicTokensHtml(nbRow.text);
  assert.ok(nbWrapped.includes('<span data-atomic-token style="white-space:nowrap">Jan 14</span>'), nbWrapped);
  assert.ok(nbWrapped.includes('<span data-atomic-token style="white-space:nowrap">100 %</span>'), nbWrapped);
  assert.ok(nbWrapped.includes('<span data-atomic-token style="white-space:nowrap">× 10</span>'), nbWrapped);
});

test('SC-C4 Chromium：四语 2~3 行语义断行、韩语 keep-all、不间断词元与末行孤字检测',
  { skip: skipWithoutPlaywright() }, async () => {
    const { browser } = await launchChromium();
    try {
      const page = await browser.newPage();
      await page.setContent(`<!doctype html><html lang="en"><head><style>
        body{margin:0;font-family:Arial,"Microsoft YaHei",sans-serif}
        .box{font-size:16px;line-height:24px;margin:8px 0}
        #zh{width:80px;line-break:strict}
        #en{width:120px}
        #ja{width:82px;line-break:strict}
        #ko{width:96px;word-break:keep-all;overflow-wrap:normal}
        #orphan{width:62px;font-family:monospace}
        #kr-split{width:48px;word-break:normal;overflow-wrap:normal}
        #atomic-bad{width:58px;font-family:monospace;word-break:normal;overflow-wrap:normal}
        #atomic-good{width:180px;font-family:monospace;word-break:normal;overflow-wrap:normal}
        #zh-punct{width:52px;line-break:strict}
      </style></head><body>
        <div id="zh" class="box">星光照耀山谷河流草原</div>
        <div id="en" class="box">one two three four five six</div>
        <div id="ja" class="box">星光照耀山谷の川と森</div>
        <div id="ko" class="box">별빛이 산과 강을 비춘다</div>
        <div id="orphan" class="box">MMMMMM B</div>
        <div id="kr-split" class="box">가나다라마바사</div>
        <div id="atomic-bad" class="box">Model-900</div>
        <div id="atomic-good" class="box"></div>
        <div id="zh-punct" class="box">你好，世界。测试</div>
      </body></html>`);

      for (const [selector, lang] of [['#zh', 'zh-CN'], ['#en', 'en'], ['#ja', 'ja'], ['#ko', 'ko']]) {
        const report = await auditRenderedLineBreaks(page, { selectors: [selector], lang });
        const result = report.results[0];
        assert.ok(result.lineCount >= 2, selector + ' 应为 2~3 行：' + JSON.stringify(result.lines));
        assert.equal(report.ok, true, selector + ' 不应有断行/孤字违规：' + JSON.stringify(report.violations));
      }
      // 标点不得出现在行首（line-break:strict）。
      const punct = await auditRenderedLineBreaks(page, { selectors: ['#zh-punct'], lang: 'zh-CN' });
      for (const line of punct.results[0].lines) {
        assert.ok(!/^[，。！？、]/.test(line.text.trim()), '标点不得起行：' + line.text);
      }

      const orphan = await auditRenderedLineBreaks(page, { selectors: ['#orphan'], lang: 'en', orphanRatio: 0.25 });
      assert.equal(orphan.ok, false);
      assert.ok(orphan.violations.some((item) => item.type === 'orphan'), JSON.stringify(orphan));
      assert.throws(() => assertRenderedLineBreaksClean(orphan), /末行孤字|断行核验未通过/);

      // 韩语无 keep-all 时词内劈行被检出。
      const split = await auditRenderedLineBreaks(page, { selectors: ['#kr-split'], lang: 'ko' });
      assert.equal(split.ok, false);
      assert.ok(split.violations.some((item) => item.type === 'kr-word-split'), JSON.stringify(split));

      const atomicBad = await auditRenderedLineBreaks(page, {
        selectors: ['#atomic-bad'], lang: 'en', atomicTokens: ['Model-900'],
      });
      assert.equal(atomicBad.ok, false);
      assert.ok(atomicBad.violations.some((item) => item.type === 'atomic-token-split'), JSON.stringify(atomicBad));

      const preparedAtomic = applySemanticCopyPreparation('intro ×10 Model-900 Jan 14', { lang: 'en' });
      const atomicTokens = ['×10', 'Model-900', 'Jan 14'].map((token) => protectAtomicTokens(token));
      assert.ok(preparedAtomic.includes('×\u206010'));
      assert.ok(preparedAtomic.includes('Model\u2011900'));
      assert.ok(preparedAtomic.includes('Jan\u00A014'));
      await page.evaluate((text) => { document.getElementById('atomic-good').textContent = text; }, preparedAtomic);
      const atomicGood = await auditRenderedLineBreaks(page, {
        selectors: ['#atomic-good'], lang: 'en', orphanRatio: 0.01, atomicTokens,
      });
      assert.equal(atomicGood.ok, true, JSON.stringify(atomicGood.violations));
      assert.equal(atomicGood.results[0].atomicSplits.length, 0);
      assert.ok(atomicGood.results[0].lineCount >= 2);

      const clean = await auditRenderedLineBreaks(page, { selectors: ['#zh', '#en'], lang: 'en' });
      assert.equal(clean.ok, true, JSON.stringify(clean.violations));
      assert.doesNotThrow(() => assertRenderedLineBreaksClean(clean));
    } finally { await browser.close(); }
  });

test('SC-C4 Chromium：韩语变体/外语注入文本规则输出 keep-all，窄容器 0 kr-word-split',
  { skip: skipWithoutPlaywright() }, async () => {
    const koreanText = '별빛이 산과 강을 비춘다';
    const vplan = {
      additions: [{
        domId: 'v-wrap', sourceId: 'S1', lang: 'ko', slotId: 'slot', interaction: 'none', imagePlan: null,
        layout: { marginLeftRem: 0, marginTopRem: 0, widthRem: 1, heightRem: 0.3 },
        texts: [{ domId: 'v-text', layout: { marginLeftRem: 0, marginTopRem: 0, widthRem: 1, heightRem: 0.3 }, text: koreanText, insideBtn: false }],
        text: '',
      }],
      kept: [], absent: [], variantLinks: {},
    };
    const variantRendered = renderVariantFragments(vplan, 'ko');
    const variantRule = variantRendered.rules.find((rule) => rule.includes('#v-text') && rule.includes('word-break:'));
    assert.ok(variantRule && variantRule.includes('word-break:keep-all'), variantRule);

    const secNode = { id: 'sec1', scope: 'page', role: 'sec', status: 'determined', pageBox: { x: 0, y: 0, w: 1000, h: 1000 }, ancestorIds: [] };
    const grp = { id: 'fg', name: 'grp/说明@lang=ko', type: 'FRAME', role: 'grp', langs: ['ko'], status: 'determined', scope: 'page',
      parentId: 'sec1', ancestorIds: ['sec1'], pageBox: { x: 100, y: 100, w: 120, h: 60 }, box: { x: 100, y: 100, w: 120, h: 60 } };
    const txt = { id: 'ft', name: 'copy/说明', type: 'TEXT', role: 'copy', status: 'determined', scope: 'page',
      parentId: 'fg', ancestorIds: ['fg', 'sec1'], pageBox: { x: 100, y: 100, w: 120, h: 60 }, box: { x: 100, y: 100, w: 120, h: 60 },
      text: { characters: koreanText, fontSize: 20, color: { r: 0, g: 0, b: 0, a: 1 } } };
    const inventory = { nodes: [secNode, grp, txt], relations: [], attachments: {} };
    const meta = { ends: ['pc'], baseLanguage: 'cn', nodes: [{ end: 'pc', role: 'sec', nodeId: 'sec1', domId: 'sec1-dom', scope: 'page', designBox: { x: 0, y: 0, w: 1000, h: 1000 } }] };
    const foreignPlan = planForeignNodes({
      end: 'pc', lang: 'ko', baseLanguage: 'cn', languages: ['cn', 'ko'], inventory, meta,
      obligations: null, translations: { matched: [], pending: [] }, fileKey: 'F', fontFamily: null, tag: 'ko',
    });
    const foreignTextRule = foreignPlan.rules.find((rule) => rule.includes('data-foreign') || rule.includes('word-break:'));
    const keepAllRule = foreignPlan.rules.find((rule) => rule.includes('word-break:'));
    assert.ok(keepAllRule && keepAllRule.includes('word-break:keep-all'), JSON.stringify(foreignPlan.rules));
    void foreignTextRule;
    const foreignSpanMatch = /<span class="copy foreign-injected" id="([^"]+)"[^>]*>([^<]*)<\/span>/.exec(foreignPlan.fragments[0]?.html ?? '');
    assert.ok(foreignSpanMatch, JSON.stringify(foreignPlan.fragments));
    const foreignId = foreignSpanMatch[1];
    const foreignRule = foreignPlan.rules.find((rule) => rule.includes('#' + foreignId + '{') && rule.includes('word-break:'));
    assert.ok(foreignRule && foreignRule.includes('word-break:keep-all'), foreignRule);

    const { browser } = await launchChromium();
    try {
      const page = await browser.newPage({ viewport: { width: 800, height: 400 } });
      await page.setContent(`<!doctype html><html lang="ko"><head><style>
        body{margin:0}
        .box{position:static!important;display:block!important;font-family:"Malgun Gothic",Arial,sans-serif;font-size:16px!important;line-height:24px;width:70px!important;height:auto!important;margin:8px 0;white-space:pre-wrap;overflow-wrap:normal}
        #v-text{position:static!important;display:block!important;font-family:"Malgun Gothic",Arial,sans-serif;font-size:16px!important;line-height:24px;width:70px!important;height:auto!important;margin:8px 0}
        #${foreignId}{position:static!important;display:block!important;font-family:"Malgun Gothic",Arial,sans-serif;font-size:16px!important;line-height:24px;width:70px!important;height:auto!important;margin:8px 0}
        ${variantRendered.rules.join('\n')}
        ${foreignPlan.rules.join('\n')}
      </style></head><body>
        <span class="copy variant-injected box" id="v-text">${koreanText}</span>
        <span class="copy foreign-injected box" id="${foreignId}">${koreanText}</span>
      </body></html>`);
      const audited = await auditRenderedLineBreaks(page, {
        selectors: ['#v-text', '#' + foreignId],
        lang: 'ko', orphanRatio: 0.01, ignoreOverflow: true,
      });
      assert.equal(audited.violations.some((item) => item.type === 'kr-word-split'), false, JSON.stringify(audited.violations));
      assert.ok(audited.results.every((item) => item.krWordSplit === false));
      assert.ok(audited.results.every((item) => item.lineCount >= 2), JSON.stringify(audited.results));
    } finally { await browser.close(); }
  });

test('SC-C4 Chromium：普通小写连字符词不误判 atomic-token-split，Model-900 保持 0 拆行',
  { skip: skipWithoutPlaywright() }, async () => {
    const model = protectAtomicTokens('Model-900');
    assert.equal(model, 'Model\u2011900');
    const { browser } = await launchChromium();
    try {
      const page = await browser.newPage({ viewport: { width: 400, height: 300 } });
      await page.setContent(`<!doctype html><html lang="en"><head><style>
        body{margin:0;font-family:monospace;font-size:16px;line-height:24px}
        #lower{width:60px;word-break:normal;overflow-wrap:normal}
        #model{width:55px;word-break:normal;overflow-wrap:normal}
      </style></head><body>
        <div id="lower">one-page</div>
        <div id="model">${model}</div>
      </body></html>`);
      const lower = await auditRenderedLineBreaks(page, { selectors: ['#lower'], lang: 'en', orphanRatio: 0.01 });
      assert.ok(lower.results[0].lineCount >= 2, 'one-page 应在连字符处真实换行：' + JSON.stringify(lower.results[0].lines));
      assert.equal(lower.results[0].atomicSplits.length, 0);
      assert.equal(lower.violations.some((item) => item.type === 'atomic-token-split'), false, JSON.stringify(lower.violations));
      assert.equal(lower.ok, true, JSON.stringify(lower.violations));

      const modelAudit = await auditRenderedLineBreaks(page, {
        selectors: ['#model'], lang: 'en', ignoreOverflow: true, atomicTokens: [model],
      });
      assert.equal(modelAudit.results[0].atomicSplits.length, 0);
      assert.equal(modelAudit.violations.some((item) => item.type === 'atomic-token-split'), false, JSON.stringify(modelAudit.violations));
      assert.equal(modelAudit.ok, true, JSON.stringify(modelAudit.violations));
    } finally { await browser.close(); }
  });

test('SC-C4 Chromium：100 % / 100\u00A0% / "50 %" 自动提取并检出拆行反例',
  { skip: skipWithoutPlaywright() }, async () => {
    const { browser } = await launchChromium();
    try {
      const page = await browser.newPage({ viewport: { width: 400, height: 300 } });
      await page.setContent(`<!doctype html><html lang="en"><head><style>
        body{margin:0;font-family:monospace;font-size:16px;line-height:24px}
        .pct{width:200px}
        .seg{display:block}
      </style></head><body>
        <div id="pct-space" class="pct"><span class="seg">100</span><span class="seg"> %</span></div>
        <div id="pct-nbsp" class="pct"><span class="seg">100</span><span class="seg">\u00A0%</span></div>
        <div id="pct-quote" class="pct"><span class="seg">"50</span><span class="seg"> %"</span></div>
      </body></html>`);
      const audited = await auditRenderedLineBreaks(page, {
        selectors: ['#pct-space', '#pct-nbsp', '#pct-quote'], lang: 'en', orphanRatio: 0.01, ignoreOverflow: true,
      });
      for (const selector of ['#pct-space', '#pct-nbsp', '#pct-quote']) {
        const result = audited.results.find((item) => item.selector === selector);
        assert.ok(result, selector);
        const expectedStart = selector === '#pct-quote' ? /^50/ : /^100/;
        assert.ok(result.atomicSplits.some((item) => expectedStart.test(item.token) && item.token.endsWith('%')),
          selector + ' 应自动提取数字+%词元：' + JSON.stringify(result.atomicSplits));
        assert.ok(audited.violations.some((item) => item.type === 'atomic-token-split' && item.selector === selector),
          selector + ' 应检出拆行反例：' + JSON.stringify(audited.violations));
      }
    } finally { await browser.close(); }
  });

test('SC-C1：生产字体坐标行 buildHardSingleShortenReport 采用 fontSource 与 box.w 同口径', () => {
  const row = {
    id: 'prod-btn', end: 'desktop', screen: 's1', parent: 'p1', role: 'btn', slotKind: SLOT_KIND.HARD_SINGLE_LINE,
    overflow: true, overflowW: true, overflowH: false,
    fontSource: 32, designFontPx: 16, fontPx: 10.67, unit: 1,
    box: { w: 120, h: 40 }, text: 'Production label text', lang: 'en',
  };
  const locale = { lang: 'en', tag: 'en', rows: [row], rules: new Set(), lists: { adjustments: [] } };
  const observations = () => [{ end: 'desktop', state: 's1', rows: [{ fontLoaded: true, ...row }] }];
  planAdjustments(locale, observations(), 0);
  planAdjustments(locale, observations(), 1);
  let error = null;
  try { planAdjustments(locale, observations(), 2); } catch (caught) { error = caught; }
  assert.ok(error && error.copyShortenList, '触底应输出结构化改短清单');
  const item = error.copyShortenList.items.find((entry) => entry.nodeId === 'prod-btn');
  assert.ok(item, JSON.stringify(error.copyShortenList));
  assert.equal(item.baseFontSizePx, 32, '应优先使用 Figma 坐标 fontSource 32');
  assert.equal(item.slotWidthPx, 120, '槽宽应与 fontSource 同属 Figma 设计 px（box.w=120）');
});

test('SC-C4：裸 TEXT variant 注入节点写韩语 keep-all 且原子词元受保护', () => {
  const plan = {
    additions: [{
      domId: 'v-bare', sourceId: 'S-BARE', lang: 'ko', slotId: 'slot-bare', interaction: 'none', imagePlan: null,
      layout: { marginLeftRem: 0, marginTopRem: 0, widthRem: 1, heightRem: 0.4 },
      texts: [],
      text: 'Model-900 별빛이 산과 강을',
    }],
    kept: [], absent: [], variantLinks: {},
  };
  plan.additions[0].text = 'Model-900 100 % 별빛이';
  const rendered = renderVariantFragments(plan, 'ko');
  const rule = rendered.rules.find((item) => item.includes('#v-bare{') && item.includes('word-break:'));
  assert.ok(rule && rule.includes('word-break:keep-all'), '裸 TEXT variant 注入应写韩语 keep-all：' + JSON.stringify(rendered.rules));
  assert.ok(rendered.hosts[0].html.includes('<span data-atomic-token style="white-space:nowrap">Model-900</span>'),
    '裸 TEXT 注入应包裹 Model-900：' + rendered.hosts[0].html);
  assert.ok(rendered.hosts[0].html.includes('<span data-atomic-token style="white-space:nowrap">100 %</span>'),
    '裸 TEXT 注入应包裹 100 %：' + rendered.hosts[0].html);
  assert.ok(!rendered.hosts[0].html.includes('Model\u2011900') && !rendered.hosts[0].html.includes('100\u00A0%'));
  const enRendered = renderVariantFragments(plan, 'en');
  const enRule = enRendered.rules.find((item) => item.includes('#v-bare{') && item.includes('word-break:'));
  assert.ok(enRule && enRule.includes('word-break:normal'), enRule);

  // 外语专属节点注入同样输出 atomic span（不含未确认字形 U+2011/U+00A0）。
  const secNode = { id: 'sec-atomic', scope: 'page', role: 'sec', status: 'determined', pageBox: { x: 0, y: 0, w: 1000, h: 1000 }, ancestorIds: [] };
  const grpAtomic = { id: 'fg-atomic', name: 'grp/说明@lang=en', type: 'FRAME', role: 'grp', langs: ['en'], status: 'determined', scope: 'page',
    parentId: 'sec-atomic', ancestorIds: ['sec-atomic'], pageBox: { x: 0, y: 0, w: 300, h: 60 }, box: { x: 0, y: 0, w: 300, h: 60 } };
  const txtAtomic = { id: 'ft-atomic', name: 'copy/说明', type: 'TEXT', role: 'copy', status: 'determined', scope: 'page',
    parentId: 'fg-atomic', ancestorIds: ['fg-atomic', 'sec-atomic'], pageBox: { x: 0, y: 0, w: 300, h: 60 }, box: { x: 0, y: 0, w: 300, h: 60 },
    text: { characters: 'Model-900 100 %', fontSize: 20, color: { r: 0, g: 0, b: 0, a: 1 } } };
  const planForeign = planForeignNodes({
    end: 'pc', lang: 'en', baseLanguage: 'cn', languages: ['cn', 'en'],
    inventory: { nodes: [secNode, grpAtomic, txtAtomic], relations: [], attachments: {} },
    meta: { ends: ['pc'], baseLanguage: 'cn', nodes: [{ end: 'pc', role: 'sec', nodeId: 'sec-atomic', domId: 'sec-atomic-dom', scope: 'page', designBox: { x: 0, y: 0, w: 1000, h: 1000 } }] },
    obligations: null, translations: { matched: [], pending: [] }, fileKey: 'F', fontFamily: null, tag: 'en',
  });
  const foreignHtml = planForeign.fragments[0]?.html ?? '';
  assert.ok(foreignHtml.includes('<span data-atomic-token style="white-space:nowrap">Model-900</span>'), foreignHtml);
  assert.ok(foreignHtml.includes('<span data-atomic-token style="white-space:nowrap">100 %</span>'), foreignHtml);
  assert.ok(!foreignHtml.includes('Model\u2011900') && !foreignHtml.includes('100\u00A0%'));

  const btnPlan = {
    additions: [{
      domId: 'v-btn-bare', sourceId: 'S-BTN', lang: 'en', slotId: 'slot-btn', interaction: 'none', imagePlan: null,
      layout: { marginLeftRem: 0, marginTopRem: 0, widthRem: 1, heightRem: 0.3 },
      texts: [], text: 'Submit', insideBtn: true,
    }],
    kept: [], absent: [], variantLinks: {},
  };
  const btnRendered = renderVariantFragments(btnPlan, 'en');
  const btnRule = btnRendered.rules.find((rule) => rule.includes('#v-btn-bare{'));
  assert.ok(btnRule && btnRule.includes('white-space:nowrap'), btnRule);
  assert.equal(btnRule.includes('white-space:pre-wrap'), false);
});

test('SC-C1 Chromium：flexAuto unbounded-wrap 窄盒不可断长词仍报 scrollWidth 溢出',
  { skip: skipWithoutPlaywright() }, async () => {
    const dir = tmpRoot();
    try {
      const text = 'SUPERLONGUNBREAKABLETOKENWITHOUTSPACES';
      writeFileSync(join(dir, 'en.html'), '<!doctype html><html lang="en"><head><style>'
        + 'html{font-size:100px}body{margin:0}'
        + '#unbounded-flex{width:100px;font:16px/24px Arial,sans-serif;white-space:normal;word-break:normal;overflow-wrap:normal}'
        + '</style></head><body><div data-device="pc"><section class="screen is-current" data-screen="s1" id="s1">'
        + `<p id="unbounded-flex">${text}</p></section></div>`
        + '<script>window.OnePageConfig={actions:{},bindings:{},social:{}};</script></body></html>');
      const row = {
        id: 'unbounded-flex', end: 'pc', screen: 's1', parent: 'p', role: 'copy',
        slotKind: SLOT_KIND.UNBOUNDED_WRAP, flexAuto: true, untranslated: true,
        box: { w: 200, h: 48 }, text, source: text,
      };
      const locale = { lang: 'en', tag: 'en', rows: [row], rules: new Set(), lists: { adjustments: [] } };
      const { browser } = await launchChromium();
      try {
        const measured = await measureLocale(browser, dir, locale, { ends: ['pc'] });
        const fact = measured.find((r) => r.state === 's1').rows.find((r) => r.id === 'unbounded-flex');
        assert.equal(fact.overflowW, true, 'flexAuto 非硬单行也必须检查 scrollWidth 溢出');
      } finally { await browser.close(); }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

test('SC-C4 Chromium：.copy.variant-injected 末行孤字写入 injectedLineBreakViolations',
  { skip: skipWithoutPlaywright() }, async () => {
    const dir = tmpRoot();
    try {
      writeFileSync(join(dir, 'en.html'), '<!doctype html><html lang="en"><head><style>'
        + 'body{margin:0}#inj{display:inline-block;width:62px;font:16px/24px monospace;white-space:normal;word-break:normal}'
        + '</style></head><body><div data-device="pc"><section class="screen is-current" data-screen="s1" id="s1">'
        + '<span id="inj" class="copy variant-injected">MMMMMM B</span></section></div>'
        + '<script>window.OnePageConfig={actions:{},bindings:{},social:{}};</script></body></html>');
      const locale = { lang: 'en', tag: 'en', rows: [], rules: new Set(), lists: { adjustments: [] } };
      const { browser } = await launchChromium();
      try {
        const measured = await measureLocale(browser, dir, locale, { ends: ['pc'] });
        const record = measured.find((r) => r.state === 's1');
        assert.ok(Array.isArray(record.injectedLineBreakViolations), JSON.stringify(record));
        assert.ok(record.injectedLineBreakViolations.some((item) => item.type === 'orphan' && item.selector === '#inj'),
          JSON.stringify(record.injectedLineBreakViolations));
      } finally { await browser.close(); }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

test('SC-C1：同 parent/role 未溢出硬单行 badge 不与 standard 标题同组互不拖累', () => {
  const badge = {
    id: 'badge-small', end: 'desktop', screen: 's1', parent: 'p', role: 'copy', name: 'badge/角标',
    slotKind: SLOT_KIND.HARD_SINGLE_LINE, overflow: false, overflowW: false, overflowH: false,
    fontPx: 11.4, designFontPx: 11.4, fontSource: 11.4, unit: 1, box: { w: 60, h: 24 }, text: 'NEW', lang: 'en',
  };
  const title = {
    id: 'title-standard', end: 'desktop', screen: 's1', parent: 'p', role: 'copy', name: 'copy/标题',
    slotKind: SLOT_KIND.STANDARD, overflow: true, overflowW: true, overflowH: false,
    fontPx: 16, designFontPx: 16, fontSource: 16, unit: 1, box: { w: 100, h: 24 }, text: 'A long standard title', lang: 'en',
  };
  const groups = fitGroups([badge, title]);
  assert.equal(groups.length, 2, '硬单行与非硬单行 fallback 分组必须分离');
  const locale = { lang: 'en', tag: 'en', rows: [badge, title], rules: new Set(), lists: { adjustments: [] } };
  const obs = () => [{ end: 'desktop', state: 's1', rows: [
    { ...badge, fontLoaded: true },
    { ...title, fontLoaded: true },
  ] }];
  planAdjustments(locale, obs(), 0);
  planAdjustments(locale, obs(), 1);
  planAdjustments(locale, obs(), 2);
  assert.ok([...locale.rules].some((rule) => rule.includes('#title-standard') && rule.includes('font-size:calc(var(--font-size) * 0.75)')),
    'title 应正常缩字收敛：' + JSON.stringify([...locale.rules]));
  assert.equal([...locale.rules].some((rule) => rule.includes('#badge-small')), false, 'badge 不应被拖入链');
  assert.equal(locale.lists.copyShortenRecommendations, undefined, 'badge 不应误报进改短清单');
});

test('SC-C4 Chromium：复合注入宿主与 hidden/inert 后代不产生断行/孤字误报',
  { skip: skipWithoutPlaywright() }, async () => {
    const dir = tmpRoot();
    try {
      writeFileSync(join(dir, 'en.html'), '<!doctype html><html lang="en"><head><style>'
        + 'body{margin:0;font:16px/24px Arial,sans-serif}'
        + '.vspan{display:block;width:400px}'
        + '</style></head><body><div data-device="pc"><section class="screen is-current" data-screen="s1" id="s1">'
        + '<div id="foreign-host" class="module" data-foreign-lang-node="fg-dropmenu">'
        + '<button type="button" id="menu-btn">Menu</button>'
        + '<div hidden inert id="hidden-panel"><span class="copy foreign-injected" id="hidden-option">A hidden long option that must be ignored</span></div>'
        + '</div>'
        + '<div id="variant-host" class="module" data-lang-variant-node="vg-host">'
        + '<span class="copy variant-injected vspan" id="v-title">A very long independently single line title</span>'
        + '<span class="copy variant-injected vspan" id="v-ok">OK</span>'
        + '</div>'
        + '</section></div><script>window.OnePageConfig={actions:{},bindings:{},social:{}};</script></body></html>');
      const locale = { lang: 'en', tag: 'en', rows: [], rules: new Set(), lists: { adjustments: [] } };
      const { browser } = await launchChromium();
      try {
        const measured = await measureLocale(browser, dir, locale, { ends: ['pc'] });
        const record = measured.find((r) => r.state === 's1');
        assert.equal((record.injectedLineBreakViolations ?? []).length, 0,
          JSON.stringify(record.injectedLineBreakViolations));
      } finally { await browser.close(); }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

test('SC-C4：缺 NBSP 字体下 prepareLocale 接收 Jan\\u00A014 不抛缺字并触发 wrapAtomicTokens', () => {
  const { locale, b3, meta } = makeQuoteLocaleFixture('Jan\u00A014');
  const row = locale.rows[0];
  assert.equal(row.text, 'Jan 14');
  enrichLocaleRowsTypography(locale, { meta, b3 });
  assert.equal(row.wrapAtomicTokens, true);
  assert.ok(row.atomicTokenRanges.some((range) => row.text.slice(range.start, range.end) === 'Jan 14'));
});

test('SC-C4 Chromium：display:flex column .copy 内 atomic flow 保持单行不竖排',
  { skip: skipWithoutPlaywright() }, async () => {
    const { browser } = await launchChromium();
    try {
      const page = await browser.newPage({ viewport: { width: 800, height: 400 } });
      const wrapped = wrapAtomicTokensHtml('Release Jan 14 Model-900 ok');
      await page.setContent(`<!doctype html><html lang="en"><head><style>
        body{margin:0}
        #copy-flex{display:flex;flex-direction:column;justify-content:center;width:240px;height:60px;font:16px/24px Arial,sans-serif}
      </style></head><body><div id="copy-flex" class="copy">${wrapped}</div></body></html>`);
      const facts = await page.evaluate(() => {
        const el = document.getElementById('copy-flex');
        const tokens = [...el.querySelectorAll('[data-atomic-token]')];
        const tops = tokens.map((node) => node.getBoundingClientRect().top);
        const lineTops = new Set();
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const range = document.createRange();
          range.selectNodeContents(node);
          for (const rect of range.getClientRects()) lineTops.add(Math.round(rect.top));
        }
        return {
          flowCount: el.querySelectorAll('[data-atomic-flow]').length,
          tokenCount: tokens.length,
          topSpread: Math.max(...tops) - Math.min(...tops),
          lineTops: [...lineTops],
          text: el.textContent,
        };
      });
      assert.equal(facts.text, 'Release Jan 14 Model-900 ok');
      assert.equal(facts.flowCount, 1);
      assert.equal(facts.tokenCount, 2);
      assert.ok(facts.topSpread <= 2, '所有词元应在同一水平行：' + JSON.stringify(facts));
      assert.equal(facts.lineTops.length, 1, '总行数应为 1，绝不竖排：' + JSON.stringify(facts));
    } finally { await browser.close(); }
  });

test('SC-C4 Chromium：注入文本含 data-atomic-flow 叶节点仍纳入 orphan 断行审计',
  { skip: skipWithoutPlaywright() }, async () => {
    const dir = tmpRoot();
    try {
      writeFileSync(join(dir, 'en.html'), '<!doctype html><html lang="en"><head><style>'
        + 'body{margin:0}#inj-flow{display:inline-block;width:62px;font:16px/24px monospace;white-space:normal;word-break:normal}'
        + '</style></head><body><div data-device="pc"><section class="screen is-current" data-screen="s1" id="s1">'
        + '<span id="inj-flow" class="copy variant-injected"><span data-atomic-flow style="display:inline">MMMMMM B</span></span>'
        + '</section></div><script>window.OnePageConfig={actions:{},bindings:{},social:{}};</script></body></html>');
      const locale = { lang: 'en', tag: 'en', rows: [], rules: new Set(), lists: { adjustments: [] } };
      const { browser } = await launchChromium();
      try {
        const measured = await measureLocale(browser, dir, locale, { ends: ['pc'] });
        const record = measured.find((r) => r.state === 's1');
        assert.ok(Array.isArray(record.injectedLineBreakViolations), JSON.stringify(record));
        assert.ok(record.injectedLineBreakViolations.some((item) => item.type === 'orphan' && item.selector === '#inj-flow'),
          JSON.stringify(record.injectedLineBreakViolations));
      } finally { await browser.close(); }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

test('SC-C4 Chromium：显式硬换行 A × [换行] 10 不被误报 atomic-token-split',
  { skip: skipWithoutPlaywright() }, async () => {
    const { browser } = await launchChromium();
    try {
      const page = await browser.newPage({ viewport: { width: 400, height: 200 } });
      await page.setContent('<!doctype html><html lang="en"><head><style>body{margin:0}#multiline{display:inline-block;width:200px;font:16px/24px Arial,sans-serif;white-space:pre-wrap}</style></head><body><div id="multiline">A ×\n10</div></body></html>');
      const audited = await auditRenderedLineBreaks(page, { selectors: ['#multiline'], lang: 'en', ignoreOverflow: true });
      assert.equal(audited.results[0].lineCount, 2);
      assert.equal(audited.violations.some((item) => item.type === 'atomic-token-split'), false, JSON.stringify(audited.violations));
      assert.equal(audited.ok, true, JSON.stringify(audited.violations));
    } finally { await browser.close(); }
  });

test('SC-C4 Chromium：A ×<br>10 的 BR 哨兵换行不误报 atomic-token-split',
  { skip: skipWithoutPlaywright() }, async () => {
    const { browser } = await launchChromium();
    try {
      const page = await browser.newPage({ viewport: { width: 400, height: 200 } });
      await page.setContent('<!doctype html><html lang="en"><head><style>body{margin:0}#br-multi{display:inline-block;width:200px;font:16px/24px Arial,sans-serif;white-space:pre-wrap}</style></head><body><div id="br-multi">A ×<br>10</div></body></html>');
      const audited = await auditRenderedLineBreaks(page, { selectors: ['#br-multi'], lang: 'en', ignoreOverflow: true });
      assert.equal(audited.results[0].lineCount, 2, JSON.stringify(audited.results[0].lines));
      assert.equal(audited.violations.some((item) => item.type === 'atomic-token-split'), false, JSON.stringify(audited.violations));
      assert.equal(audited.ok, true, JSON.stringify(audited.violations));
    } finally { await browser.close(); }
  });

test('CLI：stem-width-probe 支持 --out 与 --strip-out', { skip: skipWithoutPlaywright() }, async () => {
  const dir = tmpRoot();
  try {
    const out = join(dir, 'probe.json');
    const strip = join(dir, 'strip.png');
    const { spawnSync } = await import('node:child_process');
    const probeScript = fileURLToPath(new URL('../src/c-check/stem-width-probe.mjs', import.meta.url));
    const result = spawnSync(process.execPath, [
      probeScript,
      '--out', out,
      '--strip-out', strip,
      '--probe-px', '48',
    ], { encoding: 'utf8', timeout: 120000 });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.ok(existsSync(out));
    assert.ok(existsSync(strip));
    const parsed = JSON.parse(readFileSync(out, 'utf8'));
    assert.equal(parsed.results.length, 5);
    assert.equal(Object.hasOwn(parsed, 'stripPng'), false, '--out JSON 不得夹带 stripPng Buffer');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
