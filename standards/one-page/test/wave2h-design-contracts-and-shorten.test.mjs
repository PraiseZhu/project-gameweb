import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import {
  DESIGN_CONTRACTS_SCHEMA,
  extractDesignContracts,
  extractMultiSheetStructure,
  validateLangWhitelistTemplate,
} from '../src/b-design-contracts.mjs';
import {
  COPY_SHORTEN_SCHEMA,
  READABLE_FONT_FLOOR_PX,
  buildCopyShortenList,
  estimateCopyShrink,
  renderCopyShortenMarkdown,
  visualUnits,
} from '../src/b-copy-shorten.mjs';
import { runAScope } from '../src/a-scope.mjs';
import { runBExtract } from '../src/b-extract.mjs';
import { collectB2 } from '../src/b-collect.mjs';
import { runBSupplement as runBSupplementRaw } from '../src/b-supplement.mjs';

const ISOLATED_FONT_DISCOVERY = Object.freeze({ directories: [] });
const runBSupplement = (options = {}) => runBSupplementRaw({ fontDiscovery: ISOLATED_FONT_DISCOVERY, ...options });
const CANVAS_ID = '1:2';
const FILE_ID = 'TESTFILEKEY';
const PAGE_URL = `https://www.figma.com/design/${FILE_ID}/name?node-id=1-2`;
const STUB = ['no', 'leak'].join('-');
const VERSION = '4242';
let tmp;

beforeEach(() => { tmp = mkdtempSync(join(tmpdir(), 'onepage-wave2h-')); });
afterEach(() => { rmSync(tmp, { recursive: true, force: true }); });

const box = (x, y, w, h) => ({ x, y, width: w, height: h });
const frame = (id, name, children = [], extra = {}) => ({
  id, name, type: 'FRAME', absoluteBoundingBox: box(0, 0, 400, 300), children, ...extra,
});
const textNode = (id, name, characters, extra = {}) => ({
  id, name, type: 'TEXT', characters,
  absoluteBoundingBox: extra.box || box(0, 0, 120, 24),
  style: { fontFamily: 'FakeSans', fontWeight: 400, fontSize: extra.fontSize || 20 },
  ...extra,
});

test('SC-A3 标准仓白名单模板保持零业务词，非空模板被拒', () => {
  const path = new URL('../config/lang-whitelist.json', import.meta.url);
  const template = JSON.parse(readFileSync(path, 'utf8'));
  assert.deepEqual(template.global, []);
  assert.deepEqual(template.byLang, {});
  const valid = validateLangWhitelistTemplate(template);
  assert.equal(valid.ok, true, JSON.stringify(valid.errors));
  assert.equal(valid.empty, true);
  const nonEmpty = validateLangWhitelistTemplate({ version: 1, global: ['保留词'], byLang: {} });
  assert.equal(nonEmpty.ok, false);
  assert.ok(nonEmpty.errors.some((item) => item.includes('global')));
  const missing = validateLangWhitelistTemplate({ version: 1, global: [] });
  assert.equal(missing.ok, false);
  assert.ok(missing.errors.some((item) => item.includes('byLang')));
});

test('多工作表结构按顶层数组 / sheets / tables 解析，单表不标 detected', () => {
  const rowsA = { name: '表A', sheetId: 's1', values: [['简中', '英语'], ['甲', 'A']] };
  const rowsB = { name: '表B', sheetId: 's2', values: [['简中', '英语'], ['乙', 'B'], ['丙', 'C']] };
  for (const snapshot of [
    [rowsA, rowsB],
    { sheets: [rowsA, rowsB] },
    { tables: [rowsA, rowsB] },
  ]) {
    const structure = extractMultiSheetStructure(snapshot);
    assert.equal(structure.schema, 'l10n-multisheet/v1');
    assert.equal(structure.detected, true);
    assert.equal(structure.sheetCount, 2);
    assert.deepEqual(structure.sheets, [
      { index: 0, sheetName: '表A', sheetId: 's1', rowCount: 2 },
      { index: 1, sheetName: '表B', sheetId: 's2', rowCount: 3 },
    ]);
  }
  const single = extractMultiSheetStructure({ values: [['简中', '英语'], ['甲', 'A']] });
  assert.equal(single.detected, false);
  assert.equal(single.sheetCount, 1);
  assert.equal(extractMultiSheetStructure(null).sheetCount, 0);
});

test('b-design-contracts 提取 5 类契约并输出统一 schema', () => {
  const pc = {
    page: { box: { x: 0, y: 0, w: 1920, h: 1080 } },
    nodes: [
      {
        id: 'm1', name: 'modal/主弹窗', role: 'modal', status: 'determined', scope: 'modal:m1',
        box: { x: 0, y: 0, w: 1920, h: 1080 }, ancestorIds: [],
      },
      {
        id: 'm2', name: 'modal/副弹窗', role: 'modal', status: 'determined', scope: 'modal:m2',
        box: { x: 0, y: 0, w: 1920, h: 1080 }, ancestorIds: [],
      },
      {
        id: 'bg-marked', name: 'bg/标记底图', role: 'bg', status: 'determined', scope: 'modal:m1',
        box: { x: -100, y: 0, w: 2200, h: 1080 }, ancestorIds: ['m1'],
        wideModalBackdrop: {
          wide: true, modalId: 'm1', modalName: 'modal/主弹窗', nodeWidth: 2200,
          canvasWidth: 1920, overflowPx: 280, layoutMode: 'viewport-cover-crop-x',
        },
      },
      {
        id: 'bg-fallback', name: 'bg/几何兜底底图', role: 'bg', status: 'determined', scope: 'modal:m2',
        box: { x: 0, y: 0, w: 2400, h: 1080 }, ancestorIds: ['m2'],
      },
      {
        id: 'back', name: 'btn/返回@back=modal/主弹窗', role: 'btn', status: 'determined', scope: 'modal:m2',
        box: { x: 0, y: 0, w: 80, h: 40 }, ancestorIds: ['m2'], params: { back: 'modal/主弹窗' },
        action: {
          type: 'back-modal', target: 'modal/主弹窗', targets: [{ id: 'm1', scope: 'modal:m1' }],
          fromModal: { id: 'm2', scope: 'modal:m2' }, source: 'figma:name:@back',
        },
      },
      {
        id: 'sw', name: 'switch/轮播', role: 'switch', status: 'determined', scope: 'page',
        box: { x: 0, y: 0, w: 400, h: 300 }, ancestorIds: [],
      },
      {
        id: 'g', name: 'grp/说明正文@align=v-center', role: 'grp', status: 'determined', scope: 'page',
        box: { x: 0, y: 0, w: 400, h: 300 }, ancestorIds: ['sw'], params: { align: 'v-center' },
        verticalAlign: { mode: 'center', source: 'figma:name:@align' },
      },
    ],
    relations: [{
      kind: 'modal-back',
      from: { id: 'back', scope: 'modal:m2' },
      to: { id: 'm1', scope: 'modal:m1' },
      source: 'figma:name:@back',
      status: 'determined',
    }],
    attachments: {
      componentSets: [{
        id: 'set-time', name: 'grp/时间态',
        timeStateVariants: {
          hasDisable: true, canonicalState: 'disable', property: 'state',
          values: ['disable'], disableVariantIds: ['v-disable'],
        },
      }],
    },
  };
  const mobile = {
    page: { box: { x: 0, y: 0, w: 390, h: 844 } },
    nodes: [{
      id: 'copy', name: '正文', role: 'copy', status: 'determined', scope: 'page',
      box: { x: 0, y: 0, w: 390, h: 200 }, ancestorIds: [], type: 'TEXT',
      verticalAlign: { mode: 'center', source: 'figma:name:@align' },
    }],
    relations: [],
  };
  const report = extractDesignContracts({
    inventories: { pc, mobile },
    l10nSnapshot: { sheets: [
      { name: 'A', values: [['简中'], ['甲']] },
      { name: 'B', values: [['简中'], ['乙']] },
    ] },
    whitelistTemplate: { version: 1, global: [], byLang: {} },
    projectWhitelistOverride: { global: ['项目侧保留词'] },
  });
  assert.equal(report.schema, DESIGN_CONTRACTS_SCHEMA);
  assert.equal(report.wideModalBackdrops.length, 2);
  assert.equal(report.wideModalBackdrops.find((item) => item.nodeId === 'bg-marked').modalId, 'm1');
  const fallback = report.wideModalBackdrops.find((item) => item.nodeId === 'bg-fallback');
  assert.equal(fallback.modalId, 'm2');
  assert.equal(fallback.overflowPx, 480);
  assert.equal(fallback.layoutMode, 'viewport-cover-crop-x');

  assert.equal(report.timeStateVariants.length, 1);
  assert.equal(report.timeStateVariants[0].componentSetId, 'set-time');
  assert.deepEqual(report.timeStateVariants[0].disableVariantIds, ['v-disable']);

  assert.equal(report.modalBackContracts.length, 1);
  const back = report.modalBackContracts[0];
  assert.equal(back.triggerNodeId, 'back');
  assert.equal(back.fromModalId, 'm2');
  assert.equal(back.fromModalName, 'modal/副弹窗');
  assert.equal(back.targetModalId, 'm1');
  assert.equal(back.targetModalName, 'modal/主弹窗');
  assert.equal(back.rawParam, 'modal/主弹窗');
  assert.equal(back.source, 'figma:name:@back');

  assert.equal(report.multiSheetTranslation.detected, true);
  assert.equal(report.multiSheetTranslation.sheetCount, 2);

  assert.equal(report.verticalCenterRegions.length, 2);
  const swRegion = report.verticalCenterRegions.find((item) => item.nodeId === 'g');
  assert.equal(swRegion.parentSwitchId, 'sw');
  assert.equal(swRegion.align, 'v-center');
  assert.equal(swRegion.source, 'figma:name:@align');
  assert.equal(report.verticalCenterRegions.find((item) => item.end === 'mobile').role, 'copy');

  assert.deepEqual(report.langWhitelistPolicy, {
    defaultTemplatePath: 'standards/one-page/config/lang-whitelist.json',
    standardRepoEmpty: true,
    projectOverrideProvided: true,
  });
  const polluted = extractDesignContracts({
    inventories: {},
    whitelistTemplate: { version: 1, global: ['词'], byLang: {} },
  });
  assert.equal(polluted.langWhitelistPolicy.standardRepoEmpty, false);
});

test('SC-H2 estimate 与 visualUnits：正常不误报、桌面<12px 与移动<10px 触发、边界值不误报', () => {
  assert.ok(visualUnits('中') > visualUnits('a'));
  assert.ok(visualUnits('ก') > visualUnits('a') * 0.8);
  assert.deepEqual(READABLE_FONT_FLOOR_PX, { mobile: 10, desktop: 12 });

  const normal = estimateCopyShrink({
    sourceText: '源文案', targetText: 'Short', baseFontSizePx: 16,
    slotWidthPx: 300, slotHeightPx: 24, lineHeightPx: 20, end: 'desktop', targetLang: 'en',
  });
  assert.equal(normal.exceedsFloor, false);
  assert.equal(normal.actionRequired, null);

  const desktopFlag = estimateCopyShrink({
    sourceText: '短源文', targetText: 'A very long foreign sentence that cannot fit', baseFontSizePx: 20,
    slotWidthPx: 80, slotHeightPx: 24, lineHeightPx: 24, end: 'desktop', targetLang: 'en',
  });
  assert.equal(desktopFlag.exceedsFloor, true);
  assert.ok(desktopFlag.estimatedFontSizePx < 12);
  assert.equal(desktopFlag.actionRequired, 'human-copy-shorten');
  assert.ok(desktopFlag.suggestedMaxChars >= 1);
  assert.ok(desktopFlag.suggestedShortenPercent >= 1);

  const mobileFlag = estimateCopyShrink({
    sourceText: '短源文', targetText: 'A very long foreign sentence that cannot fit', baseFontSizePx: 20,
    slotWidthPx: 60, slotHeightPx: 24, lineHeightPx: 24, end: 'mobile', targetLang: 'en',
  });
  assert.equal(mobileFlag.exceedsFloor, true);
  assert.equal(mobileFlag.floorPx, 10);
  assert.ok(mobileFlag.estimatedFontSizePx < 10);

  // 恰好缩到 12px / 10px 不算越过底线（严格小于才触发）。
  const desktopBoundary = estimateCopyShrink({
    sourceText: 'aaaaa', targetText: 'aaaaaaaaaa', baseFontSizePx: 24,
    slotWidthPx: 0, end: 'desktop', targetLang: 'en',
  });
  assert.equal(desktopBoundary.estimatedFontSizePx, 12);
  assert.equal(desktopBoundary.exceedsFloor, false);
  const mobileBoundary = estimateCopyShrink({
    sourceText: 'aaaaa', targetText: 'aaaaaaaaaa', baseFontSizePx: 20,
    slotWidthPx: 0, end: 'mobile', targetLang: 'en',
  });
  assert.equal(mobileBoundary.estimatedFontSizePx, 10);
  assert.equal(mobileBoundary.exceedsFloor, false);
});

test('SC-H2 buildCopyShortenList 汇总与 Markdown 渲染，不改原译文', () => {
  const inventories = {
    pc: {
      nodes: [{
        id: 't1', name: '正文/长外文', role: 'copy', status: 'determined', scope: 'page',
        box: { x: 0, y: 0, w: 80, h: 24 }, text: { characters: '短源文', fontSize: 20, lineHeight: 24 },
      }],
    },
    mobile: {
      nodes: [{
        id: 't2', name: '正文/正常', role: 'copy', status: 'determined', scope: 'page',
        box: { x: 0, y: 0, w: 300, h: 24 }, text: { characters: '正常源文', fontSize: 16, lineHeight: 20 },
      }],
    },
  };
  const translations = {
    matched: [
      {
        end: 'pc', nodeId: 't1', name: '正文/长外文', section: 1, characters: '短源文',
        byLang: { en: 'A very long foreign sentence that cannot fit' },
      },
      {
        end: 'mobile', nodeId: 't2', name: '正文/正常', section: 2, characters: '正常源文',
        byLang: { en: 'Short' },
      },
    ],
  };
  const before = JSON.stringify(translations);
  const report = buildCopyShortenList({ inventories, translations });
  assert.equal(report.schema, COPY_SHORTEN_SCHEMA);
  assert.deepEqual(report.floors, { mobile: 10, desktop: 12 });
  assert.equal(report.totalChecked, 2);
  assert.equal(report.flaggedCount, 1);
  assert.equal(report.items[0].end, 'pc');
  assert.equal(report.items[0].nodeId, 't1');
  assert.equal(report.items[0].targetLang, 'en');
  assert.equal(report.items[0].actionRequired, 'human-copy-shorten');
  assert.equal(report.items[0].targetText, 'A very long foreign sentence that cannot fit');
  assert.equal(JSON.stringify(translations), before, '不得修改原译文对象');
  assert.equal(report.items.some((item) => item.nodeId === 't2'), false);

  const markdown = renderCopyShortenMarkdown(report);
  assert.match(markdown, /超长外文改短清单/);
  assert.match(markdown, /移动端.*10px/);
  assert.match(markdown, /桌面端.*12px/);
  assert.match(markdown, /共检查 2 条译文，需人工改短 1 条/);
  assert.match(markdown, /\| pc \|/);
  assert.match(markdown, /正文\/长外文/);
  assert.match(markdown, /en/);
});

test('collectB2 附带 designContracts / copyShortenList，超长外文登记非阻断待办', () => {
  const snapshot = {
    fileKey: FILE_ID,
    fileVersion: VERSION,
    document: {
      id: CANVAS_ID,
      name: '规范页',
      type: 'CANVAS',
      children: [{
        id: '10:1', name: 'cn_pc', type: 'FRAME', absoluteBoundingBox: box(0, 0, 1920, 1080),
        children: [{
          id: '10:2', name: 'sec/1-首页', type: 'FRAME', absoluteBoundingBox: box(0, 0, 1920, 1080),
          children: [
            textNode('10:3', '短源文', '短源文', { box: box(0, 0, 80, 24), fontSize: 20 }),
            frame('10:4', 'btn/下一屏@sec=next'),
          ],
        }],
      }],
    },
  };
  const scope = { platform: 'pc', languages: ['cn', 'en'], baseLanguage: 'cn' };
  const sheet = { values: [['简中', '英语'], ['短源文', 'A very long foreign sentence that cannot fit']] };
  const collected = collectB2({ snapshot, scope, config: {}, l10nSnapshot: sheet });
  assert.equal(collected.designContracts.schema, DESIGN_CONTRACTS_SCHEMA);
  assert.equal(collected.copyShortenList.schema, COPY_SHORTEN_SCHEMA);
  assert.equal(collected.copyShortenList.flaggedCount >= 1, true, JSON.stringify(collected.copyShortenList));
  const todo = collected.todos.find((item) => item.kind === 'copy-shorten-review');
  assert.ok(todo);
  assert.equal(todo.blocking, false);
  assert.equal(todo.count, collected.copyShortenList.flaggedCount);
});

function jsonRes(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}
function canvasBody(children) {
  return { version: VERSION, nodes: { [CANVAS_ID]: { document: { id: CANVAS_ID, name: '规范页', type: 'CANVAS', children } } } };
}
async function confirmA({ body, languages = 'cn,en' }) {
  const fetchImpl = async () => jsonRes(200, body);
  const first = await runAScope({
    url: PAGE_URL, languages, baseLanguage: 'cn', platform: 'pc',
    runRoot: tmp, tokenValue: STUB, fetchImpl,
  });
  assert.equal(first.ok, true, first.message);
  const confirmed = await runAScope({
    url: PAGE_URL, languages, baseLanguage: 'cn', platform: 'pc',
    runRoot: tmp, tokenValue: STUB, fetchImpl,
    shownFp: first.fingerprintPrefix, confirmQuote: '确认，按这个范围做',
    confirmSource: 'cindy-card', runDir: first.runDir,
  });
  assert.equal(confirmed.ok, true, confirmed.message);
  return { ...confirmed, fetchImpl };
}

test('端到端：B1/B2 落盘 design-contracts.json、copy-shorten-list.json 与 .md', async () => {
  const body = canvasBody([{
    id: '10:1', name: 'cn_pc', type: 'FRAME', absoluteBoundingBox: box(0, 0, 1920, 1080),
    children: [{
      id: '10:2', name: 'sec/1-首页', type: 'FRAME', absoluteBoundingBox: box(0, 0, 1920, 1080),
      children: [
        frame('10:3', 'grp/说明正文@align=v-center', [], { box: box(0, 0, 400, 120) }),
        textNode('10:4', '短源文', '短源文', { box: box(0, 0, 80, 24), fontSize: 20 }),
        frame('10:5', 'btn/下一屏@sec=next'),
      ],
    }],
  }]);
  const confirmed = await confirmA({ body });
  const b1 = await runBExtract({
    runRoot: tmp, runDir: confirmed.runDir, tokenValue: STUB, fetchImpl: confirmed.fetchImpl,
  });
  assert.equal(b1.ok, true, b1.message);
  assert.ok(b1.designContractsPath);
  assert.equal(existsSync(b1.designContractsPath), true);
  const b1Contracts = JSON.parse(readFileSync(b1.designContractsPath, 'utf8'));
  assert.equal(b1Contracts.schema, DESIGN_CONTRACTS_SCHEMA);
  assert.equal(b1Contracts.verticalCenterRegions.some((item) => item.nodeId === '10:3'), true);
  const extract = JSON.parse(readFileSync(b1.extractPath, 'utf8'));
  assert.ok(extract.artifacts.designContracts?.digest);

  const snap = join(tmp, 'sheet.json');
  writeFileSync(snap, JSON.stringify({
    values: [['简中', '英语'], ['短源文', 'A very long foreign sentence that cannot fit']],
  }));
  const b2 = await runBSupplement({
    runRoot: tmp, runDir: confirmed.runDir, tokenValue: STUB, l10nSnapshot: snap,
  });
  assert.notEqual(b2.result, 'stopped');
  for (const key of ['designContractsPath', 'copyShortenListPath', 'copyShortenListMarkdownPath']) {
    assert.ok(b2[key], key);
    assert.equal(existsSync(b2[key]), true, key);
  }
  const contracts = JSON.parse(readFileSync(b2.designContractsPath, 'utf8'));
  assert.equal(contracts.schema, DESIGN_CONTRACTS_SCHEMA);
  assert.equal(contracts.verticalCenterRegions.some((item) => item.nodeId === '10:3'), true);
  const shorten = JSON.parse(readFileSync(b2.copyShortenListPath, 'utf8'));
  assert.equal(shorten.schema, COPY_SHORTEN_SCHEMA);
  assert.equal(shorten.flaggedCount >= 1, true, JSON.stringify(shorten));
  const markdown = readFileSync(b2.copyShortenListMarkdownPath, 'utf8');
  assert.match(markdown, /超长外文改短清单/);
  const supplement = JSON.parse(readFileSync(b2.supplementPath, 'utf8'));
  assert.ok(supplement.artifacts.designContracts?.path);
  assert.ok(supplement.artifacts.copyShortenList?.path);
  assert.ok(supplement.artifacts.copyShortenListMarkdown?.path);
  assert.equal(supplement.artifacts.copyShortenListMarkdown.markdownPath, b2.copyShortenListMarkdownPath);
  assert.equal(existsSync(supplement.artifacts.copyShortenListMarkdown.path), true);
  const todos = JSON.parse(readFileSync(b2.todosPath, 'utf8'));
  assert.ok(todos.some((item) => item.kind === 'copy-shorten-review' && item.blocking === false));
  void mkdirSync;
});

test('SC-H2 多行硬换行按逐行宽度与行数综合收缩，建议字数不虚高', () => {
  const result = estimateCopyShrink({
    sourceText: '短源文', targetText: 'A very long foreign line\nB', baseFontSizePx: 20,
    slotWidthPx: 100, slotHeightPx: 100, lineHeightPx: 24, end: 'desktop',
  });
  assert.equal(result.exceedsFloor, true);
  assert.ok(result.estimatedFontSizePx < 12, String(result.estimatedFontSizePx));
  assert.ok(result.suggestedMaxChars >= 1);
  assert.ok(result.suggestedMaxChars < 'A very long foreign line'.length, String(result.suggestedMaxChars));

  const overflowLines = estimateCopyShrink({
    sourceText: '源', targetText: 'aaaa\nbbbb\ncccc', baseFontSizePx: 20,
    slotWidthPx: 100, slotHeightPx: 24, lineHeightPx: 24, end: 'desktop',
  });
  assert.equal(overflowLines.exceedsFloor, true);
  assert.ok(overflowLines.suggestedMaxChars <= 12, String(overflowLines.suggestedMaxChars));
});

test('SC-H2 switch 组件集面板变体内 TEXT 能命中节点并触发改短清单', () => {
  const panelText = {
    id: '10:92', name: '面板标题', type: 'TEXT', characters: '面板标题',
    absoluteBoundingBox: box(0, 0, 60, 24),
    style: { fontFamily: 'FakeSans', fontWeight: 400, fontSize: 20 },
  };
  const panelSet = frame('10:90', 'switch/面板', [
    frame('10:91', 'State=A', [panelText], { type: 'COMPONENT', absoluteBoundingBox: box(0, 0, 200, 40) }),
    frame('10:93', 'State=B', [], { type: 'COMPONENT', absoluteBoundingBox: box(0, 40, 200, 40) }),
  ], {
    type: 'COMPONENT_SET', absoluteBoundingBox: box(0, 0, 200, 80),
    componentPropertyDefinitions: { State: { type: 'VARIANT', variantOptions: ['A', 'B'] } },
  });
  const snapshot = {
    fileKey: FILE_ID,
    fileVersion: VERSION,
    document: {
      id: CANVAS_ID, name: '规范页', type: 'CANVAS',
      children: [{
        id: '10:1', name: 'cn_pc', type: 'FRAME', absoluteBoundingBox: box(0, 0, 1920, 1080),
        children: [
          frame('10:2', 'sec/1-首页', [
            frame('10:10', 'switch/面板', [], { type: 'INSTANCE', componentId: '10:91' }),
          ], { absoluteBoundingBox: box(0, 0, 1920, 1080) }),
          panelSet,
        ],
      }],
    },
  };
  const config = {
    bindings: {
      'node:10:10': { pagination: { kind: 'panels', panels: ['node:10:91', 'node:10:93'] } },
    },
  };
  const sheet = { values: [['简中', '英语'], ['面板标题', 'A very long foreign panel headline that overflows']] };
  const collected = collectB2({
    snapshot,
    scope: { platform: 'pc', languages: ['cn', 'en'], baseLanguage: 'cn' },
    config,
    l10nSnapshot: sheet,
  });
  assert.equal(collected.translations.matched.some((row) => row.nodeId === '10:92'), true,
    JSON.stringify(collected.translations.matched));
  assert.ok(collected.copyShortenList.totalChecked >= 1, JSON.stringify(collected.copyShortenList));
  assert.ok(collected.copyShortenList.flaggedCount >= 1, JSON.stringify(collected.copyShortenList));
  assert.ok(collected.copyShortenList.items.some((item) => item.nodeId === '10:92'));
});

test('SC-H1 @align=v-center 随组件集/变体/实例继承进入 verticalCenterRegions', () => {
  const set = frame('10:90', 'switch/轮播@align=v-center', [
    frame('10:91', 'State=A', [
      textNode('10:92', '说明正文@align=v-center', '正文内容', { box: box(0, 0, 120, 24), fontSize: 20 }),
    ], { type: 'COMPONENT', absoluteBoundingBox: box(0, 0, 300, 80) }),
    frame('10:93', 'State=B', [], { type: 'COMPONENT', absoluteBoundingBox: box(0, 80, 300, 80) }),
  ], {
    type: 'COMPONENT_SET', absoluteBoundingBox: box(0, 0, 300, 160),
    componentPropertyDefinitions: { State: { type: 'VARIANT', variantOptions: ['A', 'B'] } },
  });
  const snapshot = {
    fileKey: FILE_ID,
    fileVersion: VERSION,
    document: {
      id: CANVAS_ID, name: '规范页', type: 'CANVAS',
      children: [{
        id: '10:1', name: 'cn_pc', type: 'FRAME', absoluteBoundingBox: box(0, 0, 1920, 1080),
        children: [
          frame('10:2', 'sec/1-首页', [
            frame('10:10', 'switch/轮播', [], { type: 'INSTANCE', componentId: '10:91' }),
          ], { absoluteBoundingBox: box(0, 0, 1920, 1080) }),
          set,
        ],
      }],
    },
  };
  const collected = collectB2({
    snapshot,
    scope: { platform: 'pc', languages: ['cn'], baseLanguage: 'cn' },
    config: {},
    l10nSnapshot: null,
  });
  const regions = collected.designContracts.verticalCenterRegions;
  const ids = new Set(regions.map((row) => row.nodeId));
  assert.ok(ids.has('10:90'), JSON.stringify(regions));
  assert.ok(ids.has('10:91'), JSON.stringify(regions));
  assert.ok(ids.has('10:92'), JSON.stringify(regions));
  assert.ok(ids.has('10:10'), JSON.stringify(regions));
  assert.ok(regions.every((row) => row.align === 'v-center'));
  assert.ok(regions.every((row) => row.source === 'figma:name:@align'));
});
