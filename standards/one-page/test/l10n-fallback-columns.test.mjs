import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collectB2 } from '../src/b-collect.mjs';
import { applyAnswers } from '../src/apply-answers.mjs';

const box = { x: 0, y: 0, width: 400, height: 40 };
function frame(id, name, children = []) {
  return { id, name, type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width: 1920, height: 1080 }, children };
}
function text(id, characters) {
  return { id, name: characters, type: 'TEXT', characters, absoluteBoundingBox: box };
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
function run(copies, sheet, config = {}) {
  return collectB2({
    snapshot: snapshotFor(copies),
    scope: { platform: 'pc', languages: ['cn', 'en'], baseLanguage: 'cn' },
    config,
    l10nSnapshot: sheet,
  });
}

// 表结构：cn 主列 + en primary 列 + 「1.5阶段」补充列（表头不是规范语言名）。
// primary 列只填变化行（1阶段专有无文案的行空格），补充列填该阶段专有文案。
const sheet = {
  values: [
    ['简中', '英语', '1.5阶段'],
    ['欢迎', 'Hello', ''],
    ['赛季前瞻', '', 'Season Preview'],
    ['日程', 'Schedule', ''],
  ],
};
const confirmedColumns = [
  { index: 0, lang: 'cn' },
  { index: 1, lang: 'en', fallback: [2] },
];

test('l10n 补充列：基础命中走 primary 列', () => {
  const result = run(['欢迎'], sheet, { meta: { l10n: { columns: confirmedColumns } } });
  const hit = result.translations.matched.find((row) => row.characters === '欢迎');
  assert.equal(hit?.byLang.en, 'Hello');
});

test('l10n 补充列：primary 查不到回退到补充列', () => {
  const result = run(['赛季前瞻'], sheet, { meta: { l10n: { columns: confirmedColumns } } });
  const hit = result.translations.matched.find((row) => row.characters === '赛季前瞻');
  assert.equal(hit?.byLang.en, 'Season Preview');
});

test('l10n 补充列：两边都没有仍 pending', () => {
  const result = run(['不存在的文案'], sheet, { meta: { l10n: { columns: confirmedColumns } } });
  const hit = result.translations.pending.find((row) => row.characters === '不存在的文案');
  assert.ok(hit, '两边都没有的文案必须 pending');
});

test('l10n 补充列：两边都有时 primary 优先', () => {
  const both = {
    values: [
      ['简中', '英语', '1.5阶段'],
      ['欢迎', 'Hello', 'Hi there'],
    ],
  };
  const result = run(['欢迎'], both, { meta: { l10n: { columns: confirmedColumns } } });
  const hit = result.translations.matched.find((row) => row.characters === '欢迎');
  assert.equal(hit?.byLang.en, 'Hello');
});

test('l10n 补充列：未指定 fallback 时不用补充列', () => {
  const noFallback = [
    { index: 0, lang: 'cn' },
    { index: 1, lang: 'en' },
  ];
  const result = run(['赛季前瞻'], sheet, { meta: { l10n: { columns: noFallback } } });
  const hit = result.translations.pending.find((row) => row.characters === '赛季前瞻');
  assert.ok(hit, '未指定 fallback 的补充列不得自动使用——必须人指定，不能自动猜');
});

test('l10n 补充列：fallback 与 primary 重叠被拒', () => {
  const overlap = [
    { index: 0, lang: 'cn' },
    { index: 1, lang: 'en', fallback: [1] },
  ];
  const result = run(['欢迎'], sheet, { meta: { l10n: { columns: overlap } } });
  assert.ok((result.questions || []).some((q) => q.type === 'l10n-columns') || (result.problems || []).some((p) => /fallback/.test(p.missing || '')), '重叠必须出卡或报错');
});

test('l10n 补充列：fallback 列索引不存在被拒', () => {
  const bad = [
    { index: 0, lang: 'cn' },
    { index: 1, lang: 'en', fallback: [99] },
  ];
  const result = run(['欢迎'], sheet, { meta: { l10n: { columns: bad } } });
  assert.ok((result.questions || []).some((q) => q.type === 'l10n-columns') || (result.problems || []).length, '索引不存在必须拦');
});

test('l10n 补充列：cn 不允许 fallback', () => {
  const cnFallback = [
    { index: 0, lang: 'cn', fallback: [2] },
    { index: 1, lang: 'en' },
  ];
  const result = run(['欢迎'], sheet, { meta: { l10n: { columns: cnFallback } } });
  assert.ok((result.questions || []).some((q) => q.type === 'l10n-columns') || (result.problems || []).length, 'cn fallback 必须拦');
});
