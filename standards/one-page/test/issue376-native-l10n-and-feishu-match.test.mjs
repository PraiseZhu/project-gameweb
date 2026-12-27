// Issue #376 回归：飞书同行 fallback 列 / 合并格角标 / 全角标点换行归一 /
// 带 lang 变体轴组件集原生文案 / 原生外语弹窗识别与传递。
// 全部为纯 Node 合成夹具，不读生产目录、不启动浏览器。
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { collectB2, resolveLangVariantPending } from '../src/b-collect.mjs';
import { sameSentence, unwrapOuterBrackets } from '../src/translations.mjs';
import { nativeForeignModalLangs } from '../src/locale-visibility.mjs';
import { prepareLocale } from '../src/e-multilang/locale-html.mjs';
import { translationIndex } from '../src/e-multilang/locale-copy-audit.mjs';
import { PACK_FILES, endFile } from '../src/handoff-check.mjs';

const box = (x = 0, y = 0, width = 400, height = 40) => ({ x, y, width, height });
function frame(id, name, children = []) {
  return { id, name, type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width: 1920, height: 1080 }, children };
}
function text(id, characters, name = characters) {
  return { id, name, type: 'TEXT', characters, absoluteBoundingBox: box() };
}
function snapshotFor(copies) {
  return {
    fileKey: 'TESTFILEKEY',
    fileVersion: '1',
    document: {
      id: '1:2',
      name: '规范页',
      type: 'CANVAS',
      children: [frame('10:1', 'cn_pc', [frame('10:2', 'sec/1-首页', [
        ...copies.map((copy, index) => text('10:' + (10 + index), copy)),
      ])])],
    },
  };
}
function runB2(copies, sheet, config = {}, languages = ['cn', 'tw', 'en', 'kr']) {
  return collectB2({
    snapshot: snapshotFor(copies),
    scope: { platform: 'pc', languages, baseLanguage: 'cn' },
    config,
    l10nSnapshot: sheet,
  });
}

// ── 1) 同行 cn.fallback 列与 primary 同存 ───────────────────────────────

test('issue376#1 同行 cn fallback 导航 C 列与 primary 按钮/说明槽都正确抽取', () => {
  const sheet = { values: [
    ['', '', '', '简中', '', '说明', '繁中', '', '英语', '', '韩语', ''],
    ['', '', '导航词', 'slogan', '按钮词', '', '導航詞', '按鈕詞', 'NavWord', 'BtnWord', '내비', '버튼'],
  ] };
  const columns = [
    { index: 3, lang: 'cn', fallback: [2] },
    { index: 4, lang: 'cn' },
    { index: 6, lang: 'tw' },
    { index: 7, lang: 'tw' },
    { index: 8, lang: 'en' },
    { index: 9, lang: 'en' },
    { index: 10, lang: 'kr' },
    { index: 11, lang: 'kr' },
  ];
  const result = runB2(['导航词', '按钮词', 'slogan'], sheet, { meta: { l10n: { columns } } });
  assert.equal(result.problems.some((p) => p.code === 'L10N_CONFIG'), false);
  const byChar = (list, chars) => list.find((row) => row.characters === chars);
  const nav = byChar(result.translations.matched, '导航词');
  assert.deepEqual(nav?.byLang, { tw: '導航詞', en: 'NavWord', kr: '내비' }, 'C 列 fallback 对齐外语 slot0');
  const btn = byChar(result.translations.matched, '按钮词');
  assert.deepEqual(btn?.byLang, { tw: '按鈕詞', en: 'BtnWord', kr: '버튼' }, 'E/按钮 primary slot1 仍正确');
  const slogan = byChar(result.translations.matched, 'slogan');
  assert.ok(slogan, 'primary 槽其他格非空时 D 列 slogan 候选不被 fallback 挤掉');
});

test('issue376#1 反例：同行 primary 非空且 fallback 外语槽全空不产生 byLang:{} 假 choice', () => {
  const sheet = { values: [
    ['', '', '', '简中', '', '说明', '繁中', '', '英语', '', '韩语', ''],
    // 模块分组标签行：C 列有简中，但外语 C 列空（slot0 空，slot1 是另一列）。
    ['', '', '赛季英雄', '标题', '全新英雄说明', '', '', '正文tw', '', '正文en', '', '正文kr'],
    // 真实导航行：同简洁且外语 C 列 slot0 有译文。
    ['', '', '赛季英雄', '', '按钮词', '', '賽季英雄', '', 'New Hero', '', '신규 콘텐츠', ''],
  ] };
  const columns = [
    { index: 3, lang: 'cn', fallback: [2] },
    { index: 4, lang: 'cn' },
    { index: 6, lang: 'tw' },
    { index: 7, lang: 'tw' },
    { index: 8, lang: 'en' },
    { index: 9, lang: 'en' },
    { index: 10, lang: 'kr' },
    { index: 11, lang: 'kr' },
  ];
  const result = runB2(['赛季英雄'], sheet, { meta: { l10n: { columns } } });
  assert.equal(result.translations.choices.length, 0, 'fallback 外语槽全空的噪声不得撞出 byLang:{} 假 choice');
  const hit = result.translations.matched.find((row) => row.characters === '赛季英雄');
  assert.deepEqual(hit?.byLang, { tw: '賽季英雄', en: 'New Hero', kr: '신규 콘텐츠' });
  assert.deepEqual(hit?.rows, [2]);
});

test('issue376#1 反例：同槽位同文不产生假 choice；primary 优先；未配 fallback 不猜列', () => {
  const sheet = { values: [
    ['', '', '', '简中', '', '英语', ''],
    ['', '', '欢迎', '欢迎', '', 'Hello', 'Hi'],
  ] };
  const columns = [
    { index: 3, lang: 'cn', fallback: [2] },
    { index: 5, lang: 'en', fallback: [6] },
  ];
  const same = runB2(['欢迎'], sheet, { meta: { l10n: { columns } } }, ['cn', 'en']);
  assert.equal(same.translations.choices.length, 0, '同槽位同文 fallback 被跳过，不生假 choice');
  const hit = same.translations.matched.find((row) => row.characters === '欢迎');
  assert.equal(hit?.byLang?.en, 'Hello', 'primary 列优先，不被 fallback 覆盖');
  assert.equal(same.translations.pending.length, 0);

  const noFallback = runB2(['导航词'], { values: [
    ['', '', '', '简中', '', '英语', ''],
    ['', '', '导航词', '主词', '', 'Main', ''],
  ] }, { meta: { l10n: { columns: [
    { index: 3, lang: 'cn' },
    { index: 5, lang: 'en' },
  ] } } }, ['cn', 'en']);
  assert.equal(noFallback.translations.matched.some((row) => row.characters === '导航词'), false, '未配 fallback 不自动猜列');
  assert.ok(noFallback.translations.pending.some((row) => row.characters === '导航词'));
});

// ── 2) 合并格角标词（外层成对括号剥离） ───────────────────────────────

test('issue376#2 合并格角标词匹配独立角标节点，两行同译并组，写回保留表格原文', () => {
  const sheet = { values: [
    ['简中', '繁中', '英语', '韩语'],
    ['武器外观【破晓之红】\n【联动限定】', '武器外觀【破曉之紅】\n【聯動限定】', 'Crimson Dawn\nCrossover', '무기 외형[여명의 적색]\n[콜라보 시즌 한정]'],
    ['传奇战斗契灵自选箱\n【传奇战斗】', '傳奇戰鬥契靈自選箱\n【傳奇戰鬥】', 'Legendary Battle Pactspirit Selection Pack\nLegendary Battle', '레전드 드롭 정령 자유 선택 상자\n[레전드 전투!]'],
    ['背饰【光羽信条】\n【联动限定】', '背飾【光羽教條】\n【聯動限定】', 'Creed of Lightfeather\nCrossover', '등 장식[라이트 크리드]\n[콜라보 시즌 한정]'],
  ] };
  const result = runB2(['武器外观【破晓之红】', '联动限定', '传奇战斗', '传奇掉落'], sheet, {});
  assert.equal(result.translations.choices.length, 0, '两行同译并组，无假 choice');
  const byChar = (chars) => result.translations.matched.find((row) => row.characters === chars);
  const weapon = byChar('武器外观【破晓之红】');
  assert.deepEqual(weapon?.byLang, {
    tw: '武器外觀【破曉之紅】', en: 'Crimson Dawn', kr: '무기 외형[여명의 적색]',
  });
  const corner = byChar('联动限定');
  assert.deepEqual(corner?.byLang, {
    tw: '【聯動限定】', en: 'Crossover', kr: '[콜라보 시즌 한정]',
  }, '写回保留表格原文括号，不乱改译文');
  assert.deepEqual(corner?.rows?.slice().sort((a, b) => a - b), [1, 3], '两条同译行并组');
  const battle = byChar('传奇战斗');
  assert.equal(battle?.byLang?.tw, '【傳奇戰鬥】');
  assert.equal(battle?.byLang?.en, 'Legendary Battle');
  assert.ok(result.translations.pending.some((row) => row.characters === '传奇掉落'), '表中缺失词仍严格 pending');
});

test('issue376#2 反例：【甲】和【乙】不误剥', () => {
  assert.equal(unwrapOuterBrackets('【甲】和【乙】'), '【甲】和【乙】');
  assert.equal(unwrapOuterBrackets('【联动限定】'), '联动限定');
  assert.equal(unwrapOuterBrackets('「甲」'), '甲');
  assert.equal(unwrapOuterBrackets('（）'), '（）', '长度不足 3 不剥');
});

// ── 3) 换行符 / 空格 / 全半角标点归一 ─────────────────────────────────

test('issue376#3 双端同文案换行符/空格/全半角括号/＆ 稳定命中', () => {
  assert.equal(sameSentence('联动限定', '【联动限定】'), true);
  assert.equal(sameSentence('联动限定', '[联动限定]'), true);
  assert.equal(sameSentence('门票（限时）', '门票(限时)'), true);
  assert.equal(sameSentence('【联动限定】', '[联动限定]'), true);
  assert.equal(sameSentence('碎裂原晶＆手办', '碎裂原晶&手办'), true);
  assert.equal(sameSentence('第一行\n第二行', '第一行\r\n第二行'), true);
  assert.equal(sameSentence('第一行\u2028第二行', '第一行\n第二行'), true);
  assert.equal(sameSentence('刺客信条周边&\n碎裂原晶\n(随机一份)', '刺客信条周边& 碎裂原晶（随机一份）'), true);
  assert.equal(sameSentence('\u200B联动限定\uFEFF', '联动限定'), true);
});

// ── 4) 带 lang 变体轴组件集：B2 补齐 / E 侧保留变体原生文案 ───────────

function variantSet({ variants, copies, axisOptions = ['cn', 'en', 'tw', 'kr'] }) {
  const setId = 'SET';
  const variantNodes = [];
  const decls = [];
  for (const lang of variants) {
    const rootId = 'V-' + lang;
    const root = {
      id: rootId, parentId: setId, ancestorIds: [setId], type: 'COMPONENT', name: 'lang=' + lang,
      scope: 'component-set:' + setId, status: 'unknown',
      box: { x: 0, y: 0, w: 400, h: 200 }, relativeTransform: [[1, 0, 0], [0, 1, 0]],
      componentProperties: { lang },
    };
    const children = (copies[lang] ?? []).map((copy) => ({
      id: copy.id, parentId: rootId, ancestorIds: [setId, rootId], type: 'TEXT', role: 'copy',
      name: copy.text, scope: 'component-set:' + setId, status: 'determined',
      box: { x: 10 + copy.index * 100, y: 10, w: 80, h: 30 },
      text: { characters: copy.text, fontSize: 20 },
    }));
    const nodes = [root, ...children];
    variantNodes.push(...nodes);
    decls.push({ id: rootId, name: 'lang=' + lang, box: { x: 0, y: 0, w: 400, h: 200 }, nodes });
  }
  return {
    id: setId, type: 'COMPONENT_SET', name: 'list/日历按钮',
    componentPropertyDefinitions: { lang: { type: 'VARIANT', defaultValue: 'cn', variantOptions: axisOptions } },
    variants: decls,
    nodes: variantNodes,
  };
}

test('issue376#4 B2 带 lang 变体轴：Apple/Outlook.com 晋升 matched，iCal文件 外语无该元素不入待译', () => {
  const set = variantSet({
    variants: ['cn', 'en', 'tw', 'kr'],
    copies: {
      cn: [
        { id: 'CN-APPLE', index: 0, text: '苹果' },
        { id: 'CN-OUTLOOK', index: 1, text: '微软邮箱' },
        { id: 'CN-ICAL', index: 2, text: 'iCal文件' },
      ],
      en: [
        { id: 'EN-APPLE', index: 0, text: 'Apple' },
        { id: 'EN-OUTLOOK', index: 1, text: 'Outlook.com' },
      ],
      tw: [
        { id: 'TW-APPLE', index: 0, text: 'Apple' },
        { id: 'TW-OUTLOOK', index: 1, text: 'Outlook.com' },
      ],
      kr: [
        { id: 'KR-APPLE', index: 0, text: 'Apple' },
        { id: 'KR-OUTLOOK', index: 1, text: 'Outlook.com' },
      ],
    },
  });
  const inventories = { pc: { nodes: [], attachments: { componentSets: [set] } } };
  const pending = [
    { end: 'pc', nodeId: 'IINST;CN-APPLE', characters: '苹果', byLang: {}, missingLanguages: ['tw', 'en', 'kr'] },
    { end: 'pc', nodeId: 'IINST;CN-OUTLOOK', characters: '微软邮箱', byLang: {}, missingLanguages: ['tw', 'en', 'kr'] },
    { end: 'pc', nodeId: 'IINST;CN-ICAL', characters: 'iCal文件', byLang: {}, missingLanguages: ['tw', 'en', 'kr'] },
  ];
  const resolved = resolveLangVariantPending({
    matched: [], pending, inventories, targetLanguages: ['tw', 'en', 'kr'], baseLanguage: 'cn',
  });
  const matchedBy = (id) => resolved.matched.find((row) => row.nodeId === id);
  assert.deepEqual(matchedBy('IINST;CN-APPLE')?.byLang, { tw: 'Apple', en: 'Apple', kr: 'Apple' });
  assert.deepEqual(matchedBy('IINST;CN-OUTLOOK')?.byLang, { tw: 'Outlook.com', en: 'Outlook.com', kr: 'Outlook.com' });
  assert.equal(matchedBy('IINST;CN-APPLE')?.status, 'matched');
  assert.equal(resolved.pending.length, 0, 'iCal文件 外语变体无此元素：既不 matched 也不 pending');
  assert.equal(resolved.matched.some((row) => row.nodeId === 'IINST;CN-ICAL'), false);

  // 反例：缺少目标语言变体声明时严格 pending，缺译门禁绝不放宽。
  const missingKr = variantSet({
    variants: ['cn', 'en', 'tw'],
    copies: {
      cn: [{ id: 'CN-APPLE', index: 0, text: '苹果' }],
      en: [{ id: 'EN-APPLE', index: 0, text: 'Apple' }],
      tw: [{ id: 'TW-APPLE', index: 0, text: 'Apple' }],
    },
  });
  const partial = resolveLangVariantPending({
    matched: [],
    pending: [{ end: 'pc', nodeId: 'IINST;CN-APPLE', characters: '苹果', byLang: {}, missingLanguages: ['tw', 'en', 'kr'] }],
    inventories: { pc: { nodes: [], attachments: { componentSets: [missingKr] } } },
    targetLanguages: ['tw', 'en', 'kr'],
    baseLanguage: 'cn',
  });
  assert.equal(partial.matched.length, 0, '缺 kr 变体不得晋升 matched');
  assert.equal(partial.pending.length, 1);
  assert.deepEqual(partial.pending[0].missingLanguages, ['kr']);
  assert.deepEqual(partial.pending[0].byLang, { tw: 'Apple', en: 'Apple' }, '已补齐语言保留，其余仍严格缺译');
});

test('issue376#4 HIGH-2 partial matched 经变体补齐原位更新，不重复 append 且 translationIndex 不冲突', () => {
  const set = variantSet({
    variants: ['cn', 'en', 'tw', 'kr'],
    copies: {
      cn: [{ id: 'CN-APPLE', index: 0, text: '苹果' }],
      en: [{ id: 'EN-APPLE', index: 0, text: 'Apple' }],
      tw: [{ id: 'TW-APPLE', index: 0, text: 'Apple' }],
      kr: [{ id: 'KR-APPLE', index: 0, text: 'Apple' }],
    },
  });
  const inventories = { pc: { nodes: [], attachments: { componentSets: [set] } } };
  const partialMatched = [{
    end: 'pc', nodeId: 'IINST;CN-APPLE', characters: '苹果', status: 'matched',
    byLang: { tw: '蘋果' }, missingLanguages: ['en', 'kr'], basis: 'exact', rows: [1],
  }];
  const pending = [{
    end: 'pc', nodeId: 'IINST;CN-APPLE', characters: '苹果', status: 'pending',
    byLang: { tw: '蘋果' }, missingLanguages: ['en', 'kr'], basis: 'exact', rows: [1],
  }];
  const resolved = resolveLangVariantPending({
    matched: partialMatched, pending, inventories, targetLanguages: ['tw', 'en', 'kr'], baseLanguage: 'cn',
  });
  assert.equal(resolved.matched.length, 1, 'same node 原位更新，不重复 append');
  assert.equal(resolved.pending.length, 0);
  assert.deepEqual(resolved.matched[0].byLang, { tw: '蘋果', en: 'Apple', kr: 'Apple' });
  assert.deepEqual(resolved.matched[0].missingLanguages, []);
  assert.equal(resolved.matched[0].status, 'matched');
  const index = translationIndex({ matched: resolved.matched, pending: resolved.pending }, 'en');
  assert.equal(index.get(JSON.stringify(['pc', 'IINST;CN-APPLE']))?.translation, 'Apple', 'translationIndex 不抛译文定位冲突');
});

test('issue376#4 HIGH-3 部分语言变体无此元素时晋升 matched 并记 allowEmpty，满足 handoff 缺译不变量', () => {
  const set = variantSet({
    variants: ['cn', 'en', 'tw', 'kr'],
    copies: {
      cn: [
        { id: 'CN-FIRST', index: 0, text: '首' },
        { id: 'CN-APPLE', index: 1, text: '苹果' },
      ],
      en: [
        { id: 'EN-FIRST', index: 0, text: 'First' },
        { id: 'EN-APPLE', index: 1, text: 'Apple' },
      ],
      tw: [
        { id: 'TW-FIRST', index: 0, text: 'First' },
        { id: 'TW-APPLE', index: 1, text: 'Apple' },
      ],
      // kr 变体只有一个 TEXT 兄弟（index0），没有 index1 的 Apple 对应节点 → presence === false
      kr: [
        { id: 'KR-FIRST', index: 0, text: 'First' },
      ],
    },
  });
  const inventories = { pc: { nodes: [], attachments: { componentSets: [set] } } };
  const resolved = resolveLangVariantPending({
    matched: [],
    pending: [{
      end: 'pc', nodeId: 'IINST;CN-APPLE', characters: '苹果', status: 'pending',
      byLang: {}, missingLanguages: ['tw', 'en', 'kr'],
    }],
    inventories,
    targetLanguages: ['tw', 'en', 'kr'],
    baseLanguage: 'cn',
  });
  assert.equal(resolved.pending.length, 0);
  assert.equal(resolved.matched.length, 1);
  const row = resolved.matched[0];
  assert.deepEqual(row.byLang, { tw: 'Apple', en: 'Apple' });
  assert.deepEqual(row.missingLanguages, [], 'presence===false 的 kr 计入 allowEmpty，不再计入 missingLanguages');
  assert.deepEqual(row.allowEmpty, ['kr']);
  const expectedMissing = ['tw', 'en', 'kr'].filter((lang) => !row.byLang?.[lang] && !row.allowEmpty.includes(lang));
  assert.deepEqual(row.missingLanguages, expectedMissing, '满足 handoff expectedMissing 不变量');
});

test('issue376#4 MEDIUM-1 pending 中 missingLanguages:[] 的复合 nodeId 行不被静默丢弃', () => {
  const pendingRow = {
    end: 'pc', nodeId: 'IINST;CN-APPLE', characters: '苹果', status: 'pending',
    byLang: {}, missingLanguages: [], allowEmpty: ['tw', 'en', 'kr'],
  };
  const resolved = resolveLangVariantPending({
    matched: [], pending: [pendingRow], inventories: {}, targetLanguages: ['tw', 'en', 'kr'], baseLanguage: 'cn',
  });
  assert.equal(resolved.pending.length, 1);
  assert.deepEqual(resolved.pending[0], pendingRow);
  assert.equal(resolved.matched.length, 0);
});

test('issue376#4 E 侧 locale-html：空串/空白变体文案不清空已有 finalText', () => {
  const fontBytes = Buffer.from(readFileSync(new URL('./fixtures/fonts/e-copy-fixture.otf.base64', import.meta.url), 'utf8'), 'base64');
  const sha = createHash('sha256').update(fontBytes).digest('hex');
  const resource = (path) => ({
    path, sha256: sha, format: 'otf', source: 'test', license: 'OFL',
    licenseReview: { status: 'confirmed', evidence: 'fixture' }, weights: [400],
  });
  const set = variantSet({
    variants: ['cn', 'en', 'tw', 'kr'],
    copies: {
      cn: [
        { id: 'CN-EMPTY', index: 0, text: '甲' },
        { id: 'CN-BLANK', index: 1, text: '乙' },
      ],
      en: [
        { id: 'EN-EMPTY', index: 0, text: '' },
        { id: 'EN-BLANK', index: 1, text: '   ' },
      ],
      tw: [
        { id: 'TW-EMPTY', index: 0, text: '甲' },
        { id: 'TW-BLANK', index: 1, text: '乙' },
      ],
      kr: [
        { id: 'KR-EMPTY', index: 0, text: '甲' },
        { id: 'KR-BLANK', index: 1, text: '乙' },
      ],
    },
  });
  const mkCopyNode = (id, chars) => ({
    id, name: chars, type: 'TEXT', role: 'copy', status: 'determined', scope: 'page',
    parentId: 'sec', ancestorIds: ['sec'], box: { x: 0, y: 0, w: 100, h: 30 },
    parentBox: { x: 0, y: 0, w: 100, h: 30 }, pageBox: { x: 0, y: 0, w: 100, h: 30 },
    text: { characters: chars, fontFamily: 'Fixture', fontWeight: 400, fontStyle: 'Regular', fontSize: 20, lineHeight: 24 },
  });
  const sec = { id: 'sec', name: 'sec', type: 'FRAME', scope: 'page', parentId: null, box: { x: 0, y: 0, w: 800, h: 600 } };
  const inventory = {
    nodes: [sec, mkCopyNode('IINST;CN-EMPTY', '甲'), mkCopyNode('IINST;CN-BLANK', '乙')],
    relations: [], attachments: { componentSets: [set] },
  };
  const traces = [
    { end: 'pc', nodeId: 'IINST;CN-EMPTY', domId: 'copy-empty', role: 'copy', module: 'sec', text: '甲' },
    { end: 'pc', nodeId: 'IINST;CN-BLANK', domId: 'copy-blank', role: 'copy', module: 'sec', text: '乙' },
  ];
  const fonts = {
    faces: [{
      key: 'Fixture/400',
      locations: traces.map((trace) => ({ end: trace.end, nodeId: trace.nodeId })),
      langs: { cn: { resource: 'base', digest: sha }, en: { resource: 'target', digest: sha } },
    }],
    resources: { base: resource('resources/fonts/base.otf'), target: resource('resources/fonts/target.otf') },
  };
  const b3 = {
    payloads: new Map([
      [PACK_FILES.fonts, JSON.stringify(fonts)],
      [PACK_FILES.translations, JSON.stringify({
        matched: traces.map((trace) => ({ end: trace.end, nodeId: trace.nodeId, characters: trace.text, byLang: { en: 'Good' } })),
        pending: [],
      })],
      [PACK_FILES.assets, JSON.stringify({ assets: [], retained: [] })],
      [endFile('pc'), JSON.stringify({ inventory })],
      ['resources/fonts/base.otf', fontBytes],
      ['resources/fonts/target.otf', fontBytes],
    ]),
  };
  const locale = prepareLocale({
    b3, meta: { ends: ['pc'], baseLanguage: 'cn', nodes: traces }, lang: 'en',
    runtimeSource: "const m={en:['A','A']};", originalCss: '', scopeLanguages: ['cn', 'en'],
  });
  const rows = new Map(locale.rows.map((row) => [row.id, row]));
  assert.equal(rows.get('copy-empty')?.text, 'Good', '空串变体文案不清空已有 finalText');
  assert.equal(rows.get('copy-blank')?.text, 'Good', '空白变体文案不清空已有 finalText');
});

test('issue376#4 E 侧 locale-html：缺译实例节点取变体原生文案，保留 Apple 不落 —，不进 missingTranslations', () => {
  const fontBytes = Buffer.from(readFileSync(new URL('./fixtures/fonts/e-copy-fixture.otf.base64', import.meta.url), 'utf8'), 'base64');
  const sha = createHash('sha256').update(fontBytes).digest('hex');
  const resource = (path) => ({
    path, sha256: sha, format: 'otf', source: 'test', license: 'OFL',
    licenseReview: { status: 'confirmed', evidence: 'fixture' }, weights: [400],
  });
  const set = variantSet({
    variants: ['cn', 'en', 'tw', 'kr'],
    copies: {
      cn: [
        { id: 'CN-APPLE', index: 0, text: '苹果' },
        { id: 'CN-SAME', index: 1, text: 'A' },
      ],
      en: [
        { id: 'EN-APPLE', index: 0, text: 'Apple' },
        { id: 'EN-SAME', index: 1, text: 'A' },
      ],
      tw: [
        { id: 'TW-APPLE', index: 0, text: 'Apple' },
        { id: 'TW-SAME', index: 1, text: 'A' },
      ],
      kr: [
        { id: 'KR-APPLE', index: 0, text: 'Apple' },
        { id: 'KR-SAME', index: 1, text: 'A' },
      ],
    },
  });
  const mkCopyNode = (id, chars) => ({
    id, name: chars, type: 'TEXT', role: 'copy', status: 'determined', scope: 'page',
    parentId: 'sec', ancestorIds: ['sec'], box: { x: 0, y: 0, w: 100, h: 30 },
    parentBox: { x: 0, y: 0, w: 100, h: 30 }, pageBox: { x: 0, y: 0, w: 100, h: 30 },
    text: { characters: chars, fontFamily: 'Fixture', fontWeight: 400, fontStyle: 'Regular', fontSize: 20, lineHeight: 24 },
  });
  const sec = { id: 'sec', name: 'sec', type: 'FRAME', scope: 'page', parentId: null, box: { x: 0, y: 0, w: 800, h: 600 } };
  const appleNode = mkCopyNode('IINST;CN-APPLE', '苹果');
  const sameNode = mkCopyNode('IINST;CN-SAME', 'A');
  const inventory = { nodes: [sec, appleNode, sameNode], relations: [], attachments: { componentSets: [set] } };
  const traces = [
    { end: 'pc', nodeId: 'IINST;CN-APPLE', domId: 'copy-apple', role: 'copy', module: 'sec', text: '苹果' },
    { end: 'pc', nodeId: 'IINST;CN-SAME', domId: 'copy-same', role: 'copy', module: 'sec', text: 'A' },
  ];
  const fonts = {
    faces: [{
      key: 'Fixture/400',
      locations: traces.map((trace) => ({ end: trace.end, nodeId: trace.nodeId })),
      langs: { cn: { resource: 'base', digest: sha }, en: { resource: 'target', digest: sha }, tw: { resource: 'target', digest: sha } },
    }],
    resources: { base: resource('resources/fonts/base.otf'), target: resource('resources/fonts/target.otf') },
  };
  const b3 = {
    payloads: new Map([
      [PACK_FILES.fonts, JSON.stringify(fonts)],
      [PACK_FILES.translations, JSON.stringify({
        matched: traces.map((trace) => ({ end: trace.end, nodeId: trace.nodeId, characters: trace.text, byLang: { tw: 'TW文案' } })),
        pending: [],
      })],
      [PACK_FILES.assets, JSON.stringify({ assets: [], retained: [] })],
      [endFile('pc'), JSON.stringify({ inventory })],
      ['resources/fonts/base.otf', fontBytes],
      ['resources/fonts/target.otf', fontBytes],
    ]),
  };
  const meta = { ends: ['pc'], baseLanguage: 'cn', nodes: traces };
  const locale = prepareLocale({
    b3, meta, lang: 'en', runtimeSource: "const m={en:['A','A']};", originalCss: '', scopeLanguages: ['cn', 'en', 'tw'],
  });
  const byId = new Map(locale.rows.map((row) => [row.id, row]));
  assert.equal(byId.get('copy-apple')?.text, 'Apple', '缺译时采用变体原生 Apple，不落 —');
  assert.equal(byId.get('copy-apple')?.untranslated, false);
  assert.equal(byId.get('copy-same')?.text, 'A', '变体文案等于稿面原文时不再残留 —');
  assert.equal(byId.get('copy-same')?.untranslated, false);
  assert.equal(locale.lists.missingTranslations.some((item) => item.nodeId === 'IINST;CN-APPLE' || item.nodeId === 'IINST;CN-SAME'), false);
});

// ── 5) 原生外语弹窗识别、传递归属、B2/E 两侧行为 ─────────────────────

test('issue376#5 nativeForeignModalLangs：显式 langTargets / 命名前缀 / 触发器传递三条规则与反例', () => {
  const node = (id, extra = {}) => ({ id, role: null, ...extra });
  const byEnd = {
    pc: new Map([
      ['base-modal', node('base-modal', { role: 'modal', name: 'modal/pc_播放弹窗' })],
      ['tw-target', node('tw-target', { role: 'modal', name: 'modal/pc_tw预约弹窗' })],
      ['kr-target', node('kr-target', { role: 'modal', name: 'modal/pc_kr预约弹窗' })],
      ['en-name', node('en-name', { role: 'modal', name: 'modal/pc_en预约弹窗' })],
      ['cn-name', node('cn-name', { role: 'modal', name: 'modal/pc_cn订阅赛季日程' })],
      ['event-name', node('event-name', { role: 'modal', name: 'modal/pc_event' })],
      ['video-name', node('video-name', { role: 'modal', name: 'modal/mobile视频号弹窗' })],
      ['trigger-1', node('trigger-1', { action: { type: 'open-modal', targets: ['base-modal'], langTargets: { tw: 'tw-target', kr: 'kr-target' } } })],
      // 被基础 targets 同时指向的弹窗不算原生外语（规则 1 反例）
      ['shared', node('shared', { role: 'modal', name: 'modal/pc弹窗详细规则2' })],
      ['trigger-base', node('trigger-base', { action: { type: 'open-modal', targets: ['shared'], langTargets: { cn: 'shared' } } })],
      // 传递归属：sub-rule 的唯一触发器在 tw-target 子树内；mixed 有一个触发器在子树外。
      ['sub-rule', node('sub-rule', { role: 'modal', name: 'modal/pc弹窗详细规则1' })],
      ['done', node('done', { role: 'modal', name: 'modal/pc预约完成' })],
      ['mixed', node('mixed', { role: 'modal', name: 'modal/pc混合弹窗' })],
      ['trigger-in-tw', node('trigger-in-tw', {
        ancestorIds: ['tw-target'], action: { type: 'open-modal', targets: ['sub-rule', 'done', 'mixed'] },
      })],
      ['trigger-in-kr', node('trigger-in-kr', {
        ancestorIds: ['kr-target'], action: { type: 'open-modal', targets: ['done'] },
      })],
      ['trigger-outside', node('trigger-outside', { action: { type: 'open-modal', targets: ['mixed'] } })],
    ]),
  };
  const result = nativeForeignModalLangs({ byEnd, ends: ['pc'], baseLanguage: 'cn' });
  const pc = result.get('pc');
  assert.deepEqual([...(pc.get('tw-target') ?? [])].sort(), ['tw'], '规则1 显式 langTargets 仅外语');
  assert.deepEqual([...(pc.get('kr-target') ?? [])].sort(), ['kr']);
  assert.equal(pc.has('base-modal'), false, '基础 targets 指向的不是原生外语');
  assert.equal(pc.has('shared'), false, 'targets 无语言限定指向时排除');
  assert.deepEqual([...(pc.get('en-name') ?? [])].sort(), ['en'], '规则2 命名前缀');
  assert.equal(pc.has('cn-name'), false, 'cn 前缀等于 baseLanguage 不入选');
  assert.equal(pc.has('event-name'), false, 'modal/pc_event 的 en 后接字母 v 不误判');
  assert.equal(pc.has('video-name'), false, 'modal/mobile视频号弹窗无语言前缀不误判');
  assert.deepEqual([...(pc.get('sub-rule') ?? [])].sort(), ['tw'], '规则3 触发器全在 tw 原生子树内');
  assert.deepEqual([...(pc.get('done') ?? [])].sort(), ['kr', 'tw'], '多触发器语言取并集');
  assert.equal(pc.has('mixed'), false, '任一触发器在子树外则不传递归属');
});

test('issue376#5 B2 原生外语弹窗不入待译；cn/event/video 反例与缺译门禁保持', () => {
  const snapshot = {
    fileKey: 'TESTFILEKEY',
    fileVersion: '1',
    document: {
      id: '1:2', name: '规范页', type: 'CANVAS',
      children: [frame('10:1', 'cn_pc', [frame('10:2', 'sec/1-首页', [
        frame('10:20', 'modal/pc_tw预约弹窗', [text('10:21', '原生TW文案')]),
        frame('10:22', 'modal/pc_kr预约弹窗', [text('10:23', '原生KR文案')]),
        frame('10:24', 'modal/pc弹窗详细规则1', [text('10:25', '子弹窗原生文案')]),
        frame('10:26', 'btn/详细@go=modal/pc弹窗详细规则1'),
        frame('10:30', 'modal/pc_cn订阅赛季日程', [text('10:31', '简中弹窗缺译')]),
        frame('10:40', 'modal/pc_event', [text('10:41', '事件弹窗缺译')]),
        frame('10:50', 'modal/mobile视频号弹窗', [text('10:51', '视频号弹窗缺译')]),
        frame('10:70', 'modal/pc弹窗详细规则2', [text('10:71', '순수 한국어 안내')]),
        frame('10:80', 'modal/pc品牌词弹窗', [text('10:81', 'BrandName')]),
        text('10:60', '欢迎'),
      ])])],
    },
  };
  // 将触发器嵌入 tw 原生弹窗（snapshot children 结构上移入即可让 ancestorIds 命中）。
  const twModal = snapshot.document.children[0].children[0].children[0];
  const trigger = snapshot.document.children[0].children[0].children[3];
  twModal.children.push(trigger);
  snapshot.document.children[0].children[0].children.splice(3, 1);
  const sheet = { values: [
    ['简中', '繁中', '英语', '韩语'],
    ['欢迎', '歡迎', 'Welcome', '환영'],
  ] };
  const result = collectB2({
    snapshot,
    scope: { platform: 'pc', languages: ['cn', 'tw', 'en', 'kr'], baseLanguage: 'cn' },
    config: {},
    l10nSnapshot: sheet,
  });
  const pendingIds = result.translations.pending.map((row) => row.nodeId);
  for (const nativeId of ['10:21', '10:23', '10:25', '10:71']) {
    assert.equal(result.translations.matched.some((row) => row.nodeId === nativeId), false, nativeId + ' 原生外语不入 matched');
    assert.equal(pendingIds.includes(nativeId), false, nativeId + ' 原生外语不入 pending');
  }
  for (const missingId of ['10:31', '10:41', '10:51', '10:81']) {
    assert.ok(pendingIds.includes(missingId), missingId + ' 反例仍严格 pending 缺译');
  }
  assert.ok(result.translations.matched.some((row) => row.nodeId === '10:60'));
});

test('issue376#5 nativeForeignModalLangs HIGH-1：有 langTargets 时 targets 里的外语弹窗不被误当基础引用，命名前缀也受基础引用守卫', () => {
  const node = (id, extra = {}) => ({ id, role: null, ...extra });
  const byEnd = {
    pc: new Map([
      ['base-modal', node('base-modal', { role: 'modal', name: 'modal/base_plain' })],
      ['custom-foreign', node('custom-foreign', { role: 'modal', name: 'modal/custom_popup' })],
      ['named-tw-base', node('named-tw-base', { role: 'modal', name: 'modal/pc_tw预约弹窗' })],
      ['trigger-lang', node('trigger-lang', {
        action: { type: 'open-modal', targets: ['base-modal', 'custom-foreign'], langTargets: { tw: 'custom-foreign' } },
      })],
      ['trigger-base-ref', node('trigger-base-ref', {
        action: { type: 'open-modal', targets: ['named-tw-base'] },
      })],
      ['named-en-base', node('named-en-base', { role: 'modal', name: 'modal/pc_en预约弹窗' })],
      ['trigger-base-lang', node('trigger-base-lang', {
        action: { type: 'open-modal', targets: ['named-en-base'], langTargets: { cn: 'named-en-base' } },
      })],
    ]),
  };
  const pc = nativeForeignModalLangs({ byEnd, ends: ['pc'], baseLanguage: 'cn' }).get('pc');
  assert.deepEqual([...(pc.get('custom-foreign') ?? [])], ['tw'],
    '真实编译形状：targets 同时含基础与外语弹窗时，langTargets 外语弹窗仍识别为原生外语');
  assert.equal(pc.has('base-modal'), false, '有 langTargets 且无 cn 映射时，targets 中基础弹窗不计入原生外语');
  assert.equal(pc.has('named-tw-base'), false, '无 langTargets 的 targets 引用计入 baseReferenced，规则 2 命名前缀不得覆盖');
  assert.equal(pc.has('named-en-base'), false, 'langTargets 含 baseLanguage 映射时计入 baseReferenced，规则 2 不误判');
});

test('issue376#5 nativeForeignModalLangs 规则4：无触发器无前缀纯韩文/纯假名弹窗保守归属，汉字/英文不误判', () => {
  const node = (id, extra = {}) => ({ id, role: null, ...extra });
  const textNode = (id, chars, ancestorIds) => ({
    id, role: 'copy', type: 'TEXT', text: { characters: chars }, ancestorIds,
  });
  const byEnd = {
    pc: new Map([
      ['pure-kr', node('pure-kr', { role: 'modal', name: 'modal/pc弹窗详细规则2' })],
      ['kr-text', textNode('kr-text', '순수 한국어 안내', ['pure-kr'])],
      ['pure-jp', node('pure-jp', { role: 'modal', name: 'modal/pc说明弹窗' })],
      ['jp-text', textNode('jp-text', 'これはテスト', ['pure-jp'])],
      ['han-modal', node('han-modal', { role: 'modal', name: 'modal/pc混合弹窗' })],
      ['han-text', textNode('han-text', '한국어 中文', ['han-modal'])],
      ['latin-modal', node('latin-modal', { role: 'modal', name: 'modal/pc品牌词弹窗' })],
      ['latin-text', textNode('latin-text', 'BrandName', ['latin-modal'])],
      ['empty-modal', node('empty-modal', { role: 'modal', name: 'modal/pc空弹窗' })],
    ]),
  };
  const pc = nativeForeignModalLangs({ byEnd, ends: ['pc'], baseLanguage: 'cn' }).get('pc');
  assert.deepEqual([...(pc.get('pure-kr') ?? [])], ['kr'], '纯韩文弹窗归属 kr');
  assert.deepEqual([...(pc.get('pure-jp') ?? [])], ['jp'], '纯假名弹窗归属 jp');
  assert.equal(pc.has('han-modal'), false, '含汉字不触发规则 4');
  assert.equal(pc.has('latin-modal'), false, '纯拉丁/英文品牌词不触发规则 4');
  assert.equal(pc.has('empty-modal'), false, '无文本不触发规则 4');
});

test('issue376#5 E 侧原生外语弹窗：对应语种保留原文，其他语种隐藏且不报 missingTranslations', () => {
  const fontBytes = Buffer.from(readFileSync(new URL('./fixtures/fonts/e-copy-fixture.otf.base64', import.meta.url), 'utf8'), 'base64');
  const sha = createHash('sha256').update(fontBytes).digest('hex');
  const resource = (path) => ({
    path, sha256: sha, format: 'otf', source: 'test', license: 'OFL',
    licenseReview: { status: 'confirmed', evidence: 'fixture' }, weights: [400],
  });
  const mkNode = (id, extra = {}) => ({
    id, name: id, type: 'FRAME', scope: 'page', status: 'determined',
    parentId: 'sec', ancestorIds: ['sec'], box: { x: 0, y: 0, w: 300, h: 80 },
    parentBox: { x: 0, y: 0, w: 300, h: 80 }, pageBox: { x: 0, y: 0, w: 300, h: 80 },
    ...extra,
  });
  const mkCopy = (id, parentId, chars) => mkNode(id, {
    name: chars, type: 'TEXT', role: 'copy', parentId, ancestorIds: ['sec', parentId],
    text: { characters: chars, fontFamily: 'Fixture', fontWeight: 400, fontStyle: 'Regular', fontSize: 20, lineHeight: 24 },
  });
  const sec = { id: 'sec', name: 'sec', type: 'FRAME', scope: 'page', parentId: null, box: { x: 0, y: 0, w: 800, h: 600 } };
  const nodes = [
    sec,
    mkNode('m_tw', { role: 'modal', name: 'modal/pc_tw预约弹窗' }),
    mkNode('m_kr', { role: 'modal', name: 'modal/pc_kr预约弹窗' }),
    mkNode('m_cn', { role: 'modal', name: 'modal/pc_cn订阅赛季日程' }),
    mkNode('m_event', { role: 'modal', name: 'modal/pc_event' }),
    mkNode('m_video', { role: 'modal', name: 'modal/mobile视频号弹窗' }),
    mkCopy('t_tw', 'm_tw', 'TW原稿'),
    mkCopy('t_kr', 'm_kr', 'KR원고'),
    mkCopy('t_cn', 'm_cn', '简中弹窗缺译'),
    mkCopy('t_event', 'm_event', '事件弹窗缺译'),
    mkCopy('t_video', 'm_video', '视频号弹窗缺译'),
  ];
  const traces = [
    { end: 'pc', nodeId: 't_tw', domId: 'dom-tw', role: 'copy', module: 'sec', text: 'TW原稿' },
    { end: 'pc', nodeId: 't_kr', domId: 'dom-kr', role: 'copy', module: 'sec', text: 'KR원고' },
    { end: 'pc', nodeId: 't_cn', domId: 'dom-cn', role: 'copy', module: 'sec', text: '简中弹窗缺译' },
    { end: 'pc', nodeId: 't_event', domId: 'dom-event', role: 'copy', module: 'sec', text: '事件弹窗缺译' },
    { end: 'pc', nodeId: 't_video', domId: 'dom-video', role: 'copy', module: 'sec', text: '视频号弹窗缺译' },
  ];
  const inventory = { nodes, relations: [], attachments: {} };
  const fonts = {
    faces: [{
      key: 'Fixture/400',
      locations: traces.map((trace) => ({ end: trace.end, nodeId: trace.nodeId })),
      langs: { cn: { resource: 'base', digest: sha }, tw: { resource: 'target', digest: sha }, en: { resource: 'target', digest: sha } },
    }],
    resources: { base: resource('resources/fonts/base.otf'), target: resource('resources/fonts/target.otf') },
  };
  const b3 = {
    payloads: new Map([
      [PACK_FILES.fonts, JSON.stringify(fonts)],
      [PACK_FILES.translations, JSON.stringify({
        matched: traces.map((trace) => ({ end: trace.end, nodeId: trace.nodeId, characters: trace.text, byLang: {} })),
        pending: [],
      })],
      [PACK_FILES.assets, JSON.stringify({ assets: [], retained: [] })],
      [endFile('pc'), JSON.stringify({ inventory })],
      ['resources/fonts/base.otf', fontBytes],
      ['resources/fonts/target.otf', fontBytes],
    ]),
  };
  const meta = { ends: ['pc'], baseLanguage: 'cn', nodes: traces };
  const runLocale = (lang) => prepareLocale({
    b3, meta, lang, runtimeSource: "const m={'zh-TW':['A','A'],en:['A','A']};", originalCss: '',
    scopeLanguages: ['cn', 'tw', 'en'],
  });
  const twLocale = runLocale('tw');
  const twRows = new Map(twLocale.rows.map((row) => [row.id, row]));
  assert.equal(twRows.get('dom-tw')?.text, 'TW原稿', 'tw 原生弹窗保留原文');
  assert.equal(twRows.get('dom-tw')?.untranslated, false);
  assert.equal(twRows.get('dom-kr')?.hidden, true, 'tw 页隐藏 kr 原生弹窗');
  assert.equal(twLocale.lists.missingTranslations.some((item) => item.id === 'dom-tw' || item.id === 'dom-kr'), false,
    '原生外语弹窗与隐藏弹窗都不报 missingTranslations');
  assert.ok(twLocale.lists.missingTranslations.some((item) => item.id === 'dom-cn'), 'cn 弹窗在 tw 页仍严格缺译');
  assert.ok(twLocale.lists.missingTranslations.some((item) => item.id === 'dom-event'), 'modal/pc_event 不误判，仍缺译');
  assert.ok(twLocale.lists.missingTranslations.some((item) => item.id === 'dom-video'), 'modal/mobile视频号弹窗不误判，仍缺译');

  const enLocale = runLocale('en');
  const enRows = new Map(enLocale.rows.map((row) => [row.id, row]));
  assert.equal(enRows.get('dom-tw')?.hidden, true, 'en 页隐藏 tw 原生弹窗');
  assert.equal(enRows.get('dom-kr')?.hidden, true, 'en 页隐藏 kr 原生弹窗');
  assert.equal(enLocale.lists.missingTranslations.some((item) => item.id === 'dom-tw' || item.id === 'dom-kr'), false);
  assert.ok(enLocale.lists.missingTranslations.some((item) => item.id === 'dom-cn'));
});
