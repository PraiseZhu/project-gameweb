import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { buildCopyShortenList, COPY_SHORTEN_SCHEMA, READABLE_FONT_FLOOR_PX } from '../src/b-copy-shorten.mjs';
import { classifyTypographySlot, fitGroup, fitGroups, localeSelector, minimumScale, SLOT_KIND } from '../src/e-multilang/locale-css-fit.mjs';
import { planAdjustments } from '../src/e-multilang/e-build.mjs';
import { flexFrameRules } from '../src/e-multilang/locale-flex-frames.mjs';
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
  groupLockKey,
  normalizeEnglishQuotes,
  normalizeEnglishQuotesText,
  protectAtomicTokens,
  readableFloorPxForEnd,
  renderLangWeightMapCss,
  semanticWrapCssForLang,
  validateLangWeightMapTemplate,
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

test('SC-C1 Chromium：无限高槽位自然换行、硬单行槽位无水平溢出',
  async () => {
    const { browser } = await launchChromium();
    try {
      const page = await browser.newPage();
      await page.setContent(`<!doctype html><html lang="en"><head><style>
        body{margin:0;font-family:Arial,sans-serif}
        #wrap{width:180px;font-size:16px;line-height:24px;white-space:pre-wrap;overflow-wrap:normal;word-break:normal;line-break:strict;height:auto}
        #hard{width:140px;font-size:12px;white-space:nowrap;overflow:hidden}
      </style></head><body>
        <p id="wrap">A generic explanatory sentence wraps naturally across several lines without shrinking.</p>
        <div id="hard">Short label</div>
      </body></html>`);
      const facts = await page.evaluate(() => {
        const wrap = document.getElementById('wrap');
        const hard = document.getElementById('hard');
        const range = document.createRange();
        range.selectNodeContents(wrap);
        return {
          wrapOverflow: wrap.scrollWidth - wrap.clientWidth,
          hardOverflow: hard.scrollWidth - hard.clientWidth,
          wrapLines: range.getClientRects().length,
        };
      });
      assert.ok(facts.wrapOverflow <= 1, '无限高槽位不得水平溢出');
      assert.ok(facts.hardOverflow <= 1, '硬单行槽位不得水平溢出');
      assert.ok(facts.wrapLines >= 2, '无限高槽位应自然折成多行');
    } finally { await browser.close(); }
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
  async () => {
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

test('SC-C3 Chromium：多语单笔画探针输出比值与推荐字重',
  async () => {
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
  async () => {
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
    } finally { await browser.close(); }
  });

test('SC-C4：语义断行 CSS、不间断词元绑定与语种文案预处理', () => {
  assert.match(semanticWrapCssForLang('ko'), /word-break:keep-all/);
  assert.match(semanticWrapCssForLang('kr'), /word-break:keep-all/);
  assert.match(semanticWrapCssForLang('en'), /word-break:normal/);
  assert.match(semanticWrapCssForLang('zh-CN'), /line-break:strict/);
  assert.equal(semanticWrapCssForLang('ko'), 'white-space:pre-wrap;overflow-wrap:normal;word-break:keep-all;line-break:strict');

  assert.equal(protectAtomicTokens('×10'), '×\u206010');
  assert.equal(protectAtomicTokens('x 10'), 'x\u206010');
  assert.equal(protectAtomicTokens('100 %'), '100\u00A0%');
  assert.equal(protectAtomicTokens('50 ms'), '50\u00A0ms');
  assert.equal(protectAtomicTokens('24 h'), '24\u00A0h');
  assert.equal(protectAtomicTokens('12 GB'), '12\u00A0GB');
  assert.equal(protectAtomicTokens('30 FPS'), '30\u00A0FPS');
  assert.equal(protectAtomicTokens('10 px'), '10\u00A0px');
  assert.equal(protectAtomicTokens('Jan 14'), 'Jan\u00A014');
  assert.equal(protectAtomicTokens('2026-12-30'), '2026\u201112\u201130');
  assert.equal(protectAtomicTokens('Model-900'), 'Model\u2011900');
  assert.equal(protectAtomicTokens('Tier-2'), 'Tier\u20112');
  assert.equal(protectAtomicTokens('Series-X'), 'Series\u2011X');

  assert.equal(applySemanticCopyPreparation('It\u2019s ×10 Jan 14 Model-900', { lang: 'en' }),
    'It\'s ×\u206010 Jan\u00A014 Model\u2011900');
  assert.equal(applySemanticCopyPreparation('中文\u201C引号\u201D ×10', { lang: 'zh-CN' }),
    '中文\u201C引号\u201D ×\u206010');
});

test('SC-C4 Chromium：四语 2~3 行语义断行、韩语 keep-all、不间断词元与末行孤字检测',
  async () => {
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
        #atomic-good{width:112px;font-family:monospace;word-break:normal;overflow-wrap:normal}
        #zh-punct{width:52px;line-break:strict}
      </style></head><body>
        <div id="zh" class="box">星光照耀山谷河流草原</div>
        <div id="en" class="box">one two three four five six</div>
        <div id="ja" class="box">星光照耀山谷の川と森</div>
        <div id="ko" class="box">별빛이 산과 강을 비춘다</div>
        <div id="orphan" class="box">MMMMMM B</div>
        <div id="kr-split" class="box">가나다라마바사</div>
        <div id="atomic-bad" class="box">Model-900</div>
        <div id="atomic-good" class="box">intro Model\u2011900</div>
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

      const atomicGood = await auditRenderedLineBreaks(page, {
        selectors: ['#atomic-good'], lang: 'en', atomicTokens: ['Model\u2011900'],
      });
      assert.equal(atomicGood.ok, true, JSON.stringify(atomicGood.violations));
      assert.equal(atomicGood.results[0].atomicSplits.length, 0);
      assert.ok(atomicGood.results[0].lineCount >= 2);

      const clean = await auditRenderedLineBreaks(page, { selectors: ['#zh', '#en'], lang: 'en' });
      assert.equal(clean.ok, true, JSON.stringify(clean.violations));
      assert.doesNotThrow(() => assertRenderedLineBreaksClean(clean));
    } finally { await browser.close(); }
  });

test('CLI：stem-width-probe 支持 --out 与 --strip-out', async () => {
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
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
