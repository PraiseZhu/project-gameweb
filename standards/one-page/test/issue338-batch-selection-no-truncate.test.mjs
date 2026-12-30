import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  detectBatches,
  findBatchCandidates,
  identifyLanguageColumns,
  matchTranslations,
  rowsForSelectedBatches,
} from '../src/translations.mjs';
import { collectB2 } from '../src/b-collect.mjs';
import { applyAnswers } from '../src/apply-answers.mjs';

const box = (x, y, w, h) => ({ x, y, width: w, height: h });

function collectSnapshot(copy) {
  return {
    fileKey: 'TESTFILEKEY',
    fileVersion: '4242',
    document: {
      id: '1:2',
      name: '合成页',
      type: 'CANVAS',
      children: [{
        id: '10:1',
        name: 'cn_pc',
        type: 'FRAME',
        absoluteBoundingBox: box(0, 0, 1920, 1080),
        children: [{
          id: '10:2',
          name: 'sec/1-首页',
          type: 'FRAME',
          absoluteBoundingBox: box(0, 0, 1920, 1080),
          children: [
            { id: '10:3', name: 'title/标题', type: 'FRAME', absoluteBoundingBox: box(0, 0, 400, 300), children: [] },
            {
              id: '10:9', name: '说明', type: 'TEXT', characters: copy,
              absoluteBoundingBox: box(0, 0, 80, 20), style: { fontFamily: 'FakeSans', fontWeight: 400 },
            },
            { id: '10:4', name: 'btn/下一屏@sec=next', type: 'FRAME', absoluteBoundingBox: box(0, 0, 80, 20), children: [] },
          ],
        }],
      }],
    },
  };
}

const scope = { platform: 'pc', languages: ['cn', 'en'], baseLanguage: 'cn' };

const table = [
  ['简中', '英语'],
  ['标题甲', 'Title A'],
  ['正文一', 'Body one'],
  ['疑似正文', 'Maybe body'],
  ['正文二', 'Body two'],
  ['标题乙', 'Title B'],
  ['正文三', 'Body three'],
  ['疑似末尾', 'Maybe tail'],
  ['正文四', 'Body four'],
];

const batches = [
  { id: 'batch-1', title: '标题甲', row: 1, maybeBody: false, start: 1, end: 4 },
  { id: 'batch-2', title: '疑似正文', row: 3, maybeBody: true, start: 3, end: 4 },
  { id: 'batch-3', title: '标题乙', row: 5, maybeBody: false, start: 5, end: 7 },
  { id: 'batch-4', title: '疑似末尾', row: 7, maybeBody: true, start: 7, end: 8 },
];

test('#338 中间未勾选 maybeBody 候选不截断前段正文，遇到未勾选 non-maybeBody 边界正确截止', () => {
  const rows = rowsForSelectedBatches(table, batches, ['batch-1']);
  const rowNumbers = rows.map((row) => row.row);
  assert.ok(rowNumbers.includes(3), '未勾选的 maybeBody 行本身参与匹配');
  assert.ok(rowNumbers.includes(4), '未勾选 maybeBody 后的正文行不得被截断');
  assert.equal(rowNumbers.includes(5), false, '下一个 non-maybeBody 标题行不纳入正文');
  assert.equal(rowNumbers.includes(6), false, '边界之后的正文不纳入已选段');
  assert.ok(rowNumbers.includes(7), '其他位置未勾选 maybeBody 单格行自身仍参与匹配');
});

test('#338 末尾未勾选 maybeBody 候选后正文不截断', () => {
  const rows = rowsForSelectedBatches(table, batches, ['batch-3']);
  const rowNumbers = rows.map((row) => row.row);
  assert.deepEqual(rowNumbers.filter((row) => row >= 6), [6, 7, 8]);
});

test('#338 未译单格正文进入 pending 不丢', () => {
  const values = [
    ['简中', '英语'],
    ['标题甲', 'Title A'],
    ['待译正文', ''],
  ];
  const explicitBatches = [
    { id: 'batch-1', title: '标题甲', row: 1, maybeBody: false, start: 1, end: 1 },
    { id: 'batch-2', title: '待译正文', row: 2, maybeBody: true, start: 2, end: 2 },
  ];
  const result = matchTranslations({
    values,
    columns: [{ index: 0, lang: 'cn' }, { index: 1, lang: 'en' }],
    batches: explicitBatches,
    selectedBatchIds: ['batch-1'],
    targetLanguages: ['en'],
    texts: [{ end: 'pc', nodeId: 't1', section: 1, name: '待译正文', characters: '待译正文' }],
  });
  assert.equal(result.pending.some((row) => row.nodeId === 't1'), true);
  assert.equal(result.matched.some((row) => row.nodeId === 't1'), false);
});

test('#338 空选仅保留未勾选 maybeBody 单格行，不读整表', () => {
  const rows = rowsForSelectedBatches(table, batches, []);
  assert.deepEqual(rows.map((row) => row.row), [3, 7]);
  assert.equal(rows.every((row) => row.batchId === 'batch-2' || row.batchId === 'batch-4'), true);
});

test('#338 隐式首段保留首个候选前正文，且不把未选前序批次正文串入造成多译', () => {
  const values = [
    ['简中', '英语'],
    ['首段标题', 'Head title'],
    ['首段正文一', 'Head body one'],
    ['批次甲', ''],
    ['欢迎', 'Hello A'],
    ['批次乙', ''],
    ['欢迎', 'Hello B'],
  ];
  const implicitBatches = detectBatches(values, [{ index: 0, lang: 'cn' }, { index: 1, lang: 'en' }]);
  const rows = rowsForSelectedBatches(values, implicitBatches, ['batch-2']);
  const rowNumbers = rows.map((row) => row.row);
  assert.ok(rowNumbers.includes(1), '隐式首段第 1 行必须纳入');
  assert.ok(rowNumbers.includes(2), '隐式首段第 2 行必须纳入');
  assert.ok(rowNumbers.includes(3), '未勾选 maybeBody 单格行自身可作正文');
  assert.equal(rowNumbers.includes(4), false, '未选前序批次后续正文不得串入隐式首段');
  assert.ok(rowNumbers.includes(6), '已选批次正文必须纳入');
});

test('#338 重复表头行被过滤，不当作正文', () => {
  const values = [
    ['简中', '英语'],
    ['简中', '英语'],
    ['标题甲', 'Title A'],
    ['正文一', 'Body one'],
  ];
  const headerBatches = [
    { id: 'batch-1', title: '标题甲', row: 2, maybeBody: false, start: 2, end: 3 },
  ];
  const rows = rowsForSelectedBatches(values, headerBatches, ['batch-1']);
  assert.equal(rows.some((row) => row.row === 1), false);
  assert.deepEqual(rows.map((row) => row.row), [3]);
});

test('#338 同文多译出 choices 不静默挑行', () => {
  const values = [
    ['简中', '英语'],
    ['重复句', 'First'],
    ['重复句', 'Second'],
  ];
  const result = matchTranslations({
    values,
    columns: [{ index: 0, lang: 'cn' }, { index: 1, lang: 'en' }],
    batches: [{ id: 'batch-1', title: '全文', row: null, maybeBody: false, start: 1, end: 2 }],
    selectedBatchIds: ['batch-1'],
    targetLanguages: ['en'],
    texts: [{ end: 'pc', nodeId: 't1', section: 1, name: '重复句', characters: '重复句' }],
  });
  assert.equal(result.choices.length, 1);
  assert.deepEqual(
    result.choices[0].options.map((opt) => opt.byLang.en).sort(),
    ['First', 'Second'],
  );
});

test('#338 历史答案回放与重选段落兼容', () => {
  const snapshot = collectSnapshot('说明');
  const sheet = {
    values: [
      ['简中', '英语'],
      ['段落甲', ''],
      ['说明', 'Note'],
      ['段落乙', ''],
      ['其它', 'Other'],
    ],
  };
  const first = collectB2({ snapshot, scope, config: {}, l10nSnapshot: sheet });
  const card = first.questions.find((row) => row.type === 'l10n-batches');
  assert.ok(card);
  const answered = applyAnswers({
    config: {},
    questions: first.questions,
    answers: { answers: [{ id: card.id, fingerprint: card.fingerprint, value: { batches: ['batch-1'] } }] },
  });
  const reused = collectB2({ snapshot, scope, config: answered, l10nSnapshot: sheet });
  assert.equal(reused.questions.some((row) => row.type === 'l10n-batches'), false);
  assert.equal(reused.translations.matched.find((row) => row.nodeId === '10:9')?.byLang?.en, 'Note');
  const reselected = collectB2({
    snapshot, scope, config: answered, l10nSnapshot: sheet, reselectL10nBatches: true,
  });
  assert.equal(reselected.questions.some((row) => row.type === 'l10n-batches'), true);
});

test('#338 批次候选识别区分非语言列标题与源列单格行', () => {
  const values = [
    ['简中', '英语'],
    ['', '', '标题甲'],
    ['说明', '', ''],
  ];
  const columns = [{ index: 0, lang: 'cn' }, { index: 1, lang: 'en' }];
  const candidates = findBatchCandidates(values, columns);
  assert.equal(candidates.find((row) => row.row === 1)?.maybeBody, false);
  assert.equal(candidates.find((row) => row.row === 2)?.maybeBody, true);
  const detected = detectBatches(values, columns);
  assert.equal(detected.length, 2);
});
