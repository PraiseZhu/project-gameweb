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

test('l10n 补充列：cn 允许人工指定 fallback（2026-12-14 用户决办）且补充列简中可命中', () => {
  // 表结构：cn primary（0）+ cn 补充列（2，1.5 阶段专有的简中原文）+ en primary（1）+ en 补充（3）
  const cnSheet = {
    values: [
      ['简中', '英语', '简中1.5', '英语1.5'],
      ['欢迎', 'Hello', '', ''],
      ['日程', 'Schedule', '', ''],
      ['', '', '新赛季前瞻', 'New Season Preview'],
    ],
  };
  const cols = [
    { index: 0, lang: 'cn', fallback: [2] },
    { index: 1, lang: 'en', fallback: [3] },
  ];
  // cn primary 无此行文案、补充列有——简中命中，en 也走自己的 fallback。
  const result = run(['新赛季前瞻'], cnSheet, { meta: { l10n: { columns: cols } } });
  assert.ok(!(result.questions || []).some((q) => q.type === 'l10n-columns'), 'cn fallback 合法不再拦');
  const texts = result.workingConfig?.translations ?? result.translations;
  const hit = (texts?.matched || []).find((row) => row.characters === '新赛季前瞻');
  assert.ok(hit, '补充列简中必须能命中');
  assert.equal(hit?.byLang?.en, 'New Season Preview', 'en 走自己的 fallback 列');
});

test('l10n-columns 修订通道：合法答案可经 l10n-columns-revision 追加 fallback，带审计', () => {
  const sheet2 = {
    values: [
      ['简中', '英语', '英语1.5'],
      ['欢迎', 'Hello', ''],
      ['赛季前瞻', '', 'Season Preview'],
    ],
  };
  const initial = [
    { index: 0, lang: 'cn' },
    { index: 1, lang: 'en' },
  ];
  const config = { meta: { l10n: { columns: initial } } };
  // 修订：en 加 fallback 列 2。没有现成卡——用保留 id + 固定指纹走修订通道。
  const revised = [
    { index: 0, lang: 'cn' },
    { index: 1, lang: 'en', fallback: [2] },
  ];
  const next = applyAnswers({
    config,
    questions: [],
    answers: [{ id: 'l10n-columns', fingerprint: 'l10n-columns-revision', value: { columns: revised } }],
    inventories: {},
    now: '2026-12-14T10:00:00.000Z',
  });
  assert.deepEqual(next.meta.l10n.columns, revised, '修订后的列定义生效');
  assert.equal(next.meta.l10n.columnRevisions.length, 1, '修订留审计记录');
  assert.deepEqual(next.meta.l10n.columnRevisions[0].before, initial, '审计记录修订前状态');
  // 修订后下一轮 collect 合法不重回发卡、fallback 命中
  const result = run(['赛季前瞻'], sheet2, { meta: next.meta });
  assert.ok(!(result.questions || []).some((q) => q.type === 'l10n-columns'), '修订后合法不重发卡');
  const hit = (result.workingConfig?.translations?.matched ?? result.translations?.matched ?? []).find((row) => row.characters === '赛季前瞻');
  assert.equal(hit?.byLang?.en, 'Season Preview', '修订的 fallback 列参与命中');
});

test('l10n-columns 修订通道：错指纹拒绝', () => {
  assert.throws(() => applyAnswers({
    config: { meta: { l10n: { columns: [{ index: 0, lang: 'cn' }] } } },
    questions: [],
    answers: [{ id: 'l10n-columns', fingerprint: 'wrong', value: { columns: [{ index: 0, lang: 'cn' }] } }],
    inventories: {},
  }), /指纹已过期/, '错指纹必须拒绝');
});
