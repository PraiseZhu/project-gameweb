import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  detectHeaderRows,
  identifyLanguageColumns,
  matchTranslations,
  validateSegments,
  segmentsFromConfirmed,
} from '../src/translations.mjs';

const SHEET = JSON.parse(readFileSync(new URL('./fixtures/segmented-sheet.json', import.meta.url), 'utf8')).values;

// 合成表的人确认映射（按最新评论：1.5 子列不做通用机制，人确认时标 skip 或不勾）
// 人确认映射。段二导航行 cn 的导航名在第 2 列、按钮文字在第 4 列（第 3 列在导航行
// 是导航名 label），正文文案在第 3 列；所以 cn 组取 2/3/4 三列，其他语言占各自两列。
// 1.5 子列不做通用机制，人确认时不勾（即不出现在 columns 里）。
function sheetConfirmed() {
  return { columns: [
    { row: 1, index: 3, lang: 'cn' },
    { row: 1, index: 5, lang: 'en' },
    { row: 1, index: 7, lang: 'tw' },
    { row: 1, index: 9, lang: 'kr' },
    { row: 54, index: 3, lang: 'cn' },
    { row: 54, index: 4, lang: 'cn' },
    { row: 54, index: 2, lang: 'cn' },
    { row: 54, index: 6, lang: 'tw' },
    { row: 54, index: 7, lang: 'tw' },
    { row: 54, index: 8, lang: 'en' },
    { row: 54, index: 9, lang: 'en' },
    { row: 54, index: 10, lang: 'kr' },
    { row: 54, index: 11, lang: 'kr' },
  ] };
}

function simpleTexts(list) {
  return list.map((characters, i) => ({ end: 'pc', nodeId: 't' + i, section: 1, name: characters.slice(0, 8), characters }));
}

test('分段表合成表：识别出两段表头行', () => {
  const rows = detectHeaderRows(SHEET);
  assert.deepEqual(rows, [1, 54]);
});

test('合成表：未确认时不静默猜，出卡要求人确认', () => {
  const identified = identifyLanguageColumns(SHEET);
  assert.equal(identified.ok, false);
  assert.equal(identified.need, 'l10n-columns');
  assert.equal(identified.segmented, true);
  assert.ok(Array.isArray(identified.autoSegments));
  assert.equal(identified.autoSegments.length, 2);
  // 认不出的列（素材说明、页面顺序）列入 unknown，不是报错卡死
  assert.equal(identified.unknown.some((col) => col.header === '素材说明'), true);
});

test('合成表：人确认后按段取列，主标题海外文案原样读取', () => {
  const identified = identifyLanguageColumns(SHEET, sheetConfirmed());
  assert.equal(identified.ok, true, identified.reason ?? '');
  const matched = matchTranslations({
    values: SHEET,
    columns: identified.columns,
    segments: identified.segments,
    batches: [{ id: 'batch-1', title: '全文', start: 1, end: SHEET.length - 1 }],
    selectedBatchIds: [],
    texts: simpleTexts(['标题丙', '按钮甲', '导航乙']),
  });
  const headline = matched.matched.find((row) => row.characters === '标题丙');
  assert.ok(headline, '主标题应在阶段二段内命中');
  assert.equal(headline.byLang.tw, '標題丙外');
  assert.equal(headline.byLang.en, 'Title C Overseas');
  assert.equal(headline.byLang.kr, '제목 병');
  // 导航乙只在阶段二导航行出现
  const nav = matched.matched.find((row) => row.characters === '导航乙');
  assert.ok(nav, '导航乙应命中');
  assert.equal(nav.byLang.en, 'Nav B');
});

test('同文跨段译法不同时出 l10n-choice，不静默挑段', () => {
  const values = [
    ['简中', '英语'],
    ['进入官网', 'Official Website'],
    ['其它', 'x'],
    ['阶段二', null],
    ['简中', null, '英语', null],
    ['', '', '', ''],
    ['进入官网', 'x', 'Enter Now', 'y'],
  ];
  const identified = identifyLanguageColumns(values, { columns: [
    { row: 0, index: 0, lang: 'cn' }, { row: 0, index: 1, lang: 'en' },
    { row: 4, index: 0, lang: 'cn' }, { row: 4, index: 1, lang: 'cn' },
    { row: 4, index: 2, lang: 'en' }, { row: 4, index: 3, lang: 'en' },
  ] });
  assert.equal(identified.ok, true, identified.reason ?? '');
  const matched = matchTranslations({
    values,
    columns: identified.columns,
    segments: identified.segments,
    batches: [{ id: 'batch-1', title: '全文', start: 1, end: values.length - 1 }],
    selectedBatchIds: [],
    texts: simpleTexts(['进入官网']),
  });
  assert.equal(matched.choices.length, 1);
  const enSet = new Set(matched.choices[0].options.map((opt) => opt.byLang.en));
  assert.equal(enSet.has('Official Website'), true);
  assert.equal(enSet.has('Enter Now'), true);
});

test('硬校验：表头格不是对应语言名拒绝', () => {
  const bad = { columns: [
    { row: 1, index: 3, lang: 'tw' }, // 第 3 列实际是「简中」
    { row: 1, index: 5, lang: 'en' },
    { row: 1, index: 7, lang: 'cn' },
    { row: 1, index: 9, lang: 'kr' },
  ] };
  const segments = segmentsFromConfirmed(SHEET, bad.columns);
  const validated = validateSegments(SHEET, segments);
  assert.equal(validated.ok, false);
  assert.match(validated.reason, /表头格不是对应语言名/);
  const identified = identifyLanguageColumns(SHEET, bad);
  assert.equal(identified.ok, false);
  assert.equal(identified.need, 'l10n-columns');
});

test('硬校验：列号越界与段重叠拒绝', () => {
  const outOfRange = { columns: [{ row: 1, index: 3, lang: 'cn' }, { row: 1, index: 999, lang: 'en' }] };
  assert.equal(validateSegments(SHEET, segmentsFromConfirmed(SHEET, outOfRange.columns)).ok, false);
  // 人确认把别的语言格标成 cn 延续列（非空格）必须拒绝；标成首列也被表头名校验拦住
  const wrongLang = { columns: [
    { row: 1, index: 5, lang: 'cn' }, // 「英语」格不能标成 cn
  ] };
  const validated = validateSegments(SHEET, segmentsFromConfirmed(SHEET, wrongLang.columns));
  assert.equal(validated.ok, false);
  assert.match(validated.reason, /表头格不是对应语言名/);
  // 段表头行必须递增（两行相同即区间重叠）
  const overlapping = [
    { row: 1, end: 54, columns: [{ lang: 'cn', indices: [3] }] },
    { row: 1, end: 100, columns: [{ lang: 'cn', indices: [4] }] },
  ];
  assert.equal(validateSegments(SHEET, overlapping).ok, false);
});

test('硬校验：延续列表头格非空拒绝', () => {
  const values = [
    ['简中', '繁中', '英语', '韩语'],
    ['你好', '你好', 'hello', '안녕'],
  ];
  // index 1 是「繁中」非空格，claim 它为 cn 的延续列必须拒绝
  const bad = { columns: [{ row: 0, index: 0, lang: 'cn' }, { row: 0, index: 1, lang: 'cn' }, { row: 0, index: 2, lang: 'en' }] };
  const validated = validateSegments(values, segmentsFromConfirmed(values, bad.columns));
  assert.equal(validated.ok, false);
  assert.match(validated.reason, /延续列/);
});

test('单段小表向后兼容：无 row 字段的确认照旧工作', () => {
  const values = [
    [null, '简中', '英语'],
    [null, '标题A', 'Title A'],
  ];
  const confirmed = identifyLanguageColumns(values, { columns: [{ index: 1, lang: 'cn' }, { index: 2, lang: 'en' }] });
  assert.equal(confirmed.ok, true);
  const matched = matchTranslations({
    values,
    columns: confirmed.columns,
    segments: confirmed.segments ?? null,
    batches: [{ id: 'batch-1', title: '全文', start: 1, end: 1 }],
    selectedBatchIds: [],
    texts: simpleTexts(['标题A']),
  });
  assert.equal(matched.matched.length, 1);
  assert.equal(matched.matched[0].byLang.en, 'Title A');
});

test('未确认单段小表无歧义时自动通过（旧行为不变）', () => {
  const values = [
    [null, '简中', '英语'],
    [null, '标题A', 'Title A'],
  ];
  const identified = identifyLanguageColumns(values);
  assert.equal(identified.ok, true);
  assert.equal(identified.segmented, undefined);
});

test('第一段表头不在第 0 行（第 1 行是需求说明）也必须出卡', () => {
  const values = [
    ['需求文档：见链接', null, null],
    ['简中', '英语', '韩语'],
    ['标题A', 'Title A', '제목'],
  ];
  const identified = identifyLanguageColumns(values);
  assert.equal(identified.ok, false);
  assert.equal(identified.segmented, true);
  // 人确认第 1 行是表头后正常工作
  const confirmed = identifyLanguageColumns(values, { columns: [
    { row: 1, index: 0, lang: 'cn' }, { row: 1, index: 1, lang: 'en' }, { row: 1, index: 2, lang: 'kr' },
  ] });
  assert.equal(confirmed.ok, true, confirmed.reason ?? '');
  const matched = matchTranslations({
    values,
    columns: confirmed.columns,
    segments: confirmed.segments,
    batches: [{ id: 'batch-1', title: '全文', start: 1, end: 2 }],
    selectedBatchIds: [],
    texts: simpleTexts(['标题A']),
  });
  assert.equal(matched.matched.length, 1);
  assert.equal(matched.matched[0].byLang.kr, '제목');
});
