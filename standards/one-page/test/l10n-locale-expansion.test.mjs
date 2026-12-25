import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collectB2 } from '../src/b-collect.mjs';
import { applyAnswers } from '../src/apply-answers.mjs';
import { identifyLanguageColumns } from '../src/translations.mjs';

const box = { x: 0, y: 0, width: 400, height: 40 };
function frame(id, name, children = []) {
  return { id, name, type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width: 1920, height: 1080 }, children };
}
function text(id, characters) {
  return { id, name: characters, type: 'TEXT', characters, absoluteBoundingBox: box };
}
function snapshotFor(copy = '欢迎') {
  return {
    fileKey: 'TESTFILEKEY',
    fileVersion: '1',
    document: {
      id: '1:2',
      name: '规范页',
      type: 'CANVAS',
      children: [frame('10:1', 'cn_pc', [frame('10:2', 'sec/1-首页', [
        text('10:9', copy),
      ])])],
    },
  };
}
function run(languages, sheet, config = {}) {
  return collectB2({
    snapshot: snapshotFor(),
    scope: { platform: 'pc', languages, baseLanguage: 'cn' },
    config,
    l10nSnapshot: sheet,
  });
}
function columnsAnswer(card, columns) {
  return { id: card.id, fingerprint: card.fingerprint, value: { columns } };
}
function answerCard(result, card, value) {
  return applyAnswers({
    config: {},
    questions: result.questions,
    answers: [columnsAnswer(card, value.columns ?? value)],
  });
}

const MULTI_SEGMENT_4LANG = {
  values: [
    ['简中', '繁中', '英语', '韩语'],
    ['欢迎', '歡迎', 'Welcome', '환영'],
    ['部分二', '部分二', 'Part 2', '파트 2'],
    ['简中', '繁中', '英语', '韩语'],
    ['再见', '再見', 'Bye', '안녕'],
  ],
};
const OLD_3LANG_SEGMENTED_COLUMNS = [
  { row: 0, index: 0, lang: 'cn' },
  { row: 0, index: 1, lang: 'tw' },
  { row: 0, index: 2, lang: 'en' },
  { row: 3, index: 0, lang: 'cn' },
  { row: 3, index: 1, lang: 'tw' },
  { row: 3, index: 2, lang: 'en' },
];
const FOUR_LANG_SEGMENTED_COLUMNS = [
  { row: 0, index: 0, lang: 'cn' },
  { row: 0, index: 1, lang: 'tw' },
  { row: 0, index: 2, lang: 'en' },
  { row: 0, index: 3, lang: 'kr' },
  { row: 3, index: 0, lang: 'cn' },
  { row: 3, index: 1, lang: 'tw' },
  { row: 3, index: 2, lang: 'en' },
  { row: 3, index: 3, lang: 'kr' },
];

const SINGLE_SEGMENT_4LANG = {
  values: [
    ['简中', '繁中', '英语', '韩语'],
    ['欢迎', '歡迎', 'Welcome', '환영'],
  ],
};
const OLD_3LANG_SINGLE_COLUMNS = [
  { index: 0, lang: 'cn' },
  { index: 1, lang: 'tw' },
  { index: 2, lang: 'en' },
];
const FOUR_LANG_SINGLE_COLUMNS = [
  { index: 0, lang: 'cn' },
  { index: 1, lang: 'tw' },
  { index: 2, lang: 'en' },
  { index: 3, lang: 'kr' },
];

test('#355 多段表扩容新增语种：旧 3 语 confirmed.columns 不沿用，重扫出卡且确认后命中 kr', () => {
  const languages = ['cn', 'tw', 'en', 'kr'];
  const oldConfig = { meta: { l10n: { columns: OLD_3LANG_SEGMENTED_COLUMNS } } };
  const first = run(languages, MULTI_SEGMENT_4LANG, oldConfig);
  assert.equal(first.result, 'needs-input');
  const card = first.questions.find((row) => row.type === 'l10n-columns');
  assert.ok(card, '必须重出 l10n-columns 卡');
  assert.deepEqual(card.missingTargetLanguages, ['kr']);
  const identified = identifyLanguageColumns(MULTI_SEGMENT_4LANG.values, oldConfig.meta.l10n, { targetLanguages: ['tw', 'en', 'kr'] });
  assert.deepEqual(identified.absentInSnapshot, []);
  const krOptions = card.options.filter((opt) => opt.lang === 'kr');
  assert.ok(krOptions.some((opt) => opt.row === 0) && krOptions.some((opt) => opt.row === 3), '两段表头都应带出 kr 列');
  assert.equal(first.translations.matched.some((row) => row.nodeId === '10:9'), false, '不能沿用旧列静默命中');

  // 指纹必须区别于 3 语卡（即使表头本身已含韩语列）
  const threeLangResult = run(['cn', 'tw', 'en'], MULTI_SEGMENT_4LANG);
  const threeLangCard = threeLangResult.questions.find((row) => row.type === 'l10n-columns');
  assert.ok(threeLangCard, '无 confirmed.columns 的 3 语多段表也出列确认卡');
  assert.notEqual(card.fingerprint, threeLangCard.fingerprint, '语种扩容指纹不得与旧 3 语卡相撞');

  const config = answerCard(first, card, { columns: FOUR_LANG_SEGMENTED_COLUMNS });
  const second = run(languages, MULTI_SEGMENT_4LANG, config);
  assert.equal(second.questions.some((row) => row.type === 'l10n-columns'), false, '确认后不再出列卡');
  const hit = second.translations.matched.find((row) => row.nodeId === '10:9');
  assert.ok(hit, '确认含 kr 列后应命中');
  assert.equal(hit.byLang.kr, '환영');
  assert.deepEqual(hit.missingLanguages || [], []);
});

test('#355 单段表扩容新增语种：旧 3 语 confirmed.columns 重扫出卡，确认后命中 kr', () => {
  const languages = ['cn', 'tw', 'en', 'kr'];
  const first = run(languages, SINGLE_SEGMENT_4LANG, { meta: { l10n: { columns: OLD_3LANG_SINGLE_COLUMNS } } });
  assert.equal(first.result, 'needs-input');
  const card = first.questions.find((row) => row.type === 'l10n-columns');
  assert.ok(card, '单段扩容也必须出列卡');
  assert.deepEqual(card.missingTargetLanguages, ['kr']);
  const identified = identifyLanguageColumns(SINGLE_SEGMENT_4LANG.values, { columns: OLD_3LANG_SINGLE_COLUMNS }, { targetLanguages: ['tw', 'en', 'kr'] });
  assert.deepEqual(identified.absentInSnapshot, []);
  assert.ok(card.options.some((opt) => opt.lang === 'kr'), '卡片选项要含快照里的 kr 列');

  const config = answerCard(first, card, { columns: FOUR_LANG_SINGLE_COLUMNS });
  const second = run(languages, SINGLE_SEGMENT_4LANG, config);
  assert.equal(second.questions.some((row) => row.type === 'l10n-columns'), false);
  const hit = second.translations.matched.find((row) => row.nodeId === '10:9');
  assert.ok(hit);
  assert.equal(hit.byLang.kr, '환영');
});

test('#355 历史 meta.l10n.choices 缺新语种：唯一匹配自动补齐 kr，不重出 choice 卡', () => {
  const languages = ['cn', 'tw', 'en', 'kr'];
  const sheet = {
    values: [
      ['简中', '繁中', '英语', '韩语'],
      ['欢迎', '歡迎', 'Welcome', '환영'],
      ['欢迎', '歡迎二', 'Welcome', '어서 오세요'],
    ],
  };
  const baseConfig = { meta: { l10n: { columns: FOUR_LANG_SINGLE_COLUMNS } } };
  const probe = run(languages, sheet, baseConfig);
  const choiceItem = probe.translations.choices.find((item) => rowNodeId(item) === '10:9')
    ?? probe.translations.choices[0];
  assert.ok(choiceItem, '应产生同句多译 choice');
  const key = `l10n-choice:${choiceItem.end}:${choiceItem.nodeId}`;
  const config = {
    meta: {
      l10n: {
        columns: FOUR_LANG_SINGLE_COLUMNS,
        choices: { [key]: { byLang: { tw: '歡迎', en: 'Welcome' } } },
      },
    },
  };
  const result = run(languages, sheet, config);
  assert.equal(result.questions.some((row) => row.type === 'l10n-choice'), false, '唯一匹配不应重出 choice 卡');
  const hit = result.translations.matched.find((row) => row.nodeId === '10:9');
  assert.ok(hit, '唯一匹配应自动落定');
  assert.equal(hit.byLang.kr, '환영', '自动补齐新语种 kr');
  assert.deepEqual(hit.missingLanguages, []);
});

test('#355 历史 meta.l10n.choices 缺新语种：唯一匹配但快照 kr 为空，进 pending 且 missingLanguages=[kr]', () => {
  const languages = ['cn', 'tw', 'en', 'kr'];
  const sheet = {
    values: [
      ['简中', '繁中', '英语', '韩语'],
      ['欢迎', '歡迎', 'Welcome', ''],
      ['欢迎', '歡迎二', 'Welcome', '어서 오세요'],
    ],
  };
  const baseConfig = { meta: { l10n: { columns: FOUR_LANG_SINGLE_COLUMNS } } };
  const probe = run(languages, sheet, baseConfig);
  const choiceItem = probe.translations.choices[0];
  assert.ok(choiceItem);
  const key = `l10n-choice:${choiceItem.end}:${choiceItem.nodeId}`;
  const config = {
    meta: {
      l10n: {
        columns: FOUR_LANG_SINGLE_COLUMNS,
        choices: { [key]: { byLang: { tw: '歡迎', en: 'Welcome' } } },
      },
    },
  };
  const result = run(languages, sheet, config);
  assert.equal(result.questions.some((row) => row.type === 'l10n-choice'), false);
  const pending = result.translations.pending.find((row) => row.nodeId === '10:9');
  assert.ok(pending, '空 kr 必须 fail-visible 进 pending');
  assert.deepEqual(pending.missingLanguages, ['kr']);
  const matched = result.translations.matched.find((row) => row.nodeId === '10:9');
  assert.ok(matched);
  assert.deepEqual(matched.missingLanguages, ['kr']);
});

test('#355 历史 meta.l10n.choices 缺新语种：两个 kr 不同的选项必须重出消歧卡', () => {
  const languages = ['cn', 'tw', 'en', 'kr'];
  const sheet = {
    values: [
      ['简中', '繁中', '英语', '韩语'],
      ['欢迎', '歡迎', 'Welcome', '환영'],
      ['欢迎', '歡迎', 'Welcome', '안녕'],
    ],
  };
  const config = {
    meta: {
      l10n: {
        columns: FOUR_LANG_SINGLE_COLUMNS,
        choices: { 'l10n-choice:pc:10:9': { byLang: { tw: '歡迎', en: 'Welcome' } } },
      },
    },
  };
  const result = run(languages, sheet, config);
  const card = result.questions.find((row) => row.type === 'l10n-choice');
  assert.ok(card, 'kr 分叉必须重出 l10n-choice 卡，不能静默丢 kr');
  assert.equal(result.translations.matched.some((row) => row.nodeId === '10:9'), false);
});

test('#355 历史 meta.l10n.choices 缺新语种：「一空一非空」kr 也必须重出消歧卡', () => {
  const languages = ['cn', 'tw', 'en', 'kr'];
  const sheet = {
    values: [
      ['简中', '繁中', '英语', '韩语'],
      ['欢迎', '歡迎', 'Welcome', ''],
      ['欢迎', '歡迎', 'Welcome', '안녕'],
    ],
  };
  const config = {
    meta: {
      l10n: {
        columns: FOUR_LANG_SINGLE_COLUMNS,
        choices: { 'l10n-choice:pc:10:9': { byLang: { tw: '歡迎', en: 'Welcome' } } },
      },
    },
  };
  const result = run(languages, sheet, config);
  const card = result.questions.find((row) => row.type === 'l10n-choice');
  assert.ok(card, '一空一非空同样存在分叉，必须重出消歧卡');
  assert.equal(result.translations.matched.some((row) => row.nodeId === '10:9'), false, '绝不静默命中空 kr 选项');
});

test('#355 未扩容常规复用 0 回归：3 语配置完整覆盖，无列卡无 choice 卡且命中正常', () => {
  const languages = ['cn', 'tw', 'en'];
  const sheet = {
    values: [
      ['简中', '繁中', '英语'],
      ['欢迎', '歡迎', 'Welcome'],
      ['欢迎', '歡迎二', 'Welcome'],
    ],
  };
  const config = {
    meta: {
      l10n: {
        columns: OLD_3LANG_SINGLE_COLUMNS,
        choices: { 'l10n-choice:pc:10:9': { byLang: { tw: '歡迎', en: 'Welcome' } } },
      },
    },
  };
  const result = run(languages, sheet, config);
  assert.equal(result.questions.some((row) => row.type === 'l10n-columns'), false);
  assert.equal(result.questions.some((row) => row.type === 'l10n-choice'), false);
  const hit = result.translations.matched.find((row) => row.nodeId === '10:9');
  assert.ok(hit);
  assert.deepEqual(hit.byLang, { tw: '歡迎', en: 'Welcome' });
  assert.deepEqual(hit.missingLanguages, []);
});

test('#355 快照缺 kr 列：多段表旧 3 语 confirmed.columns 必须拦截并提示', () => {
  const sheet = {
    values: [
      ['简中', '繁中', '英语'],
      ['欢迎', '歡迎', 'Welcome'],
      ['部分二', '部分二', 'Part 2'],
      ['简中', '繁中', '英语'],
      ['再见', '再見', 'Bye'],
    ],
  };
  const result = run(['cn', 'tw', 'en', 'kr'], sheet, {
    meta: { l10n: { columns: OLD_3LANG_SEGMENTED_COLUMNS } },
  });
  assert.equal(result.result, 'needs-input');
  const card = result.questions.find((row) => row.type === 'l10n-columns');
  assert.ok(card, '缺 kr 列必须出卡');
  assert.deepEqual(card.absentInSnapshot, ['kr']);
  assert.deepEqual(card.missingTargetLanguages, ['kr']);
  assert.ok((result.problems || []).some((p) => p.code === 'L10N_CONFIG'), '应含 L10N_CONFIG 问题');
  assert.equal(result.translations.matched.some((row) => row.nodeId === '10:9'), false, '绝不静默放行');
});

test('#355 快照缺 kr 列：无 confirmed.columns 的单段表必须拦截并提示', () => {
  const sheet = {
    values: [
      ['简中', '繁中', '英语'],
      ['欢迎', '歡迎', 'Welcome'],
    ],
  };
  const result = run(['cn', 'tw', 'en', 'kr'], sheet);
  assert.equal(result.result, 'needs-input');
  const card = result.questions.find((row) => row.type === 'l10n-columns');
  assert.ok(card, '缺 kr 列必须出卡');
  assert.deepEqual(card.absentInSnapshot, ['kr']);
  assert.deepEqual(card.missingTargetLanguages, ['kr']);
  assert.ok((result.problems || []).some((p) => p.code === 'L10N_CONFIG'));
  assert.equal(result.translations.matched.some((row) => row.nodeId === '10:9'), false);
});

function rowNodeId(item) {
  return item?.nodeId;
}
