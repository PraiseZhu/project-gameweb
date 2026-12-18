import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collectB2 } from '../src/b-collect.mjs';
import { applyAnswers } from '../src/apply-answers.mjs';
import {
  classifyTableState,
  validateRowMeta,
  isEmptyTranslationTable,
  validateConfirmedColumns,
  emptyAllowedLanguages,
  matchTranslations,
} from '../src/translations.mjs';
import { assertTranslationTableContract } from '../src/e-multilang/locale-copy-audit.mjs';

const box = { x: 0, y: 0, width: 400, height: 40 };
function frame(id, name, children = []) {
  return { id, name, type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width: 1920, height: 1080 }, children };
}
function text(id, characters) {
  return { id, name: characters, type: 'TEXT', characters, absoluteBoundingBox: box };
}
function snapshotFor(copy) {
  return {
    fileKey: 'TESTFILEKEY',
    fileVersion: '1',
    document: {
      id: '1:2',
      name: '规范页',
      type: 'CANVAS',
      children: [frame('10:1', 'cn_pc', [frame('10:2', 'sec/1-首页', [
        frame('10:3', 'title/标题'),
        text('10:9', copy),
        frame('10:4', 'btn/下一屏@sec=next'),
      ])])],
    },
  };
}
function run(languages, sheet, config = {}, copy = '欢迎') {
  return collectB2({
    snapshot: snapshotFor(copy),
    scope: { platform: 'pc', languages, baseLanguage: 'cn' },
    config,
    l10nSnapshot: sheet,
  });
}
function todoOf(result, nodeId = '10:9') {
  return (result.todos || []).find((row) => row.kind === 'pending-translation' && row.nodeId === nodeId);
}

// ---------- SC2-1 无表三态：未确认出卡、显式确认受控、确认后不再出卡 ----------

test('无表且有外语目标：未确认时出 l10n-no-table 卡（不静默、不卡死）', () => {
  const result = run(['cn', 'en'], null);
  const card = result.questions.find((row) => row.type === 'l10n-no-table');
  assert.ok(card, '应出受控无表确认卡');
  assert.equal(card.componentKey, 'l10n-no-table');
  assert.ok(card.options.some((opt) => opt.id === 'not-claimed'));
  assert.ok(card.options.some((opt) => opt.id === 'provide-table'));
  assert.equal(result.translations.tableState, 'missing-unconfirmed');
  assert.equal(result.result, 'needs-input');
});

test('无表显式确认 not-claimed 后：受控 missing、不再出卡、缺译待办保留 fail-visible', () => {
  const first = run(['cn', 'en'], null);
  const card = first.questions.find((row) => row.type === 'l10n-no-table');
  const config = applyAnswers({
    config: {}, questions: first.questions,
    answers: { answers: [{ id: card.id, fingerprint: card.fingerprint, value: { choice: 'not-claimed' } }] },
  });
  assert.equal(config.meta.l10n.noTable.status, 'not-claimed');
  const second = run(['cn', 'en'], null, config);
  assert.equal(second.questions.some((row) => row.type === 'l10n-no-table'), false);
  assert.equal(second.translations.tableState, 'missing');
  const pending = second.translations.pending.find((row) => row.nodeId === '10:9');
  assert.deepEqual(pending.missingLanguages, ['en'], '真缺槽仍 fail-visible');
  assert.deepEqual(todoOf(second).missingLanguages, ['en']);
  // 受控无表不产出工具/设计稿问题（字体等无关问题不在本测试范围）。
  assert.equal(second.problems.some((row) => row.code?.startsWith('L10N')), false);
  assert.equal(second.questions.some((row) => row.type === 'l10n-no-table'), false);
});

test('无表选择 provide-table 不落定受控状态，重跑仍出卡', () => {
  const first = run(['cn', 'en'], null);
  const card = first.questions.find((row) => row.type === 'l10n-no-table');
  const config = applyAnswers({
    config: {}, questions: first.questions,
    answers: { answers: [{ id: card.id, fingerprint: card.fingerprint, value: { choice: 'provide-table' } }] },
  });
  assert.equal(config.meta.l10n.noTable, undefined);
  const second = run(['cn', 'en'], null, config);
  assert.equal(second.questions.some((row) => row.type === 'l10n-no-table'), true);
});

test('无表且无外语目标：正当形态，不出卡', () => {
  const result = run(['cn'], null);
  assert.equal(result.questions.some((row) => row.type === 'l10n-no-table'), false);
});

// ---------- SC2-2 空表显式报错，不得静默跳过 ----------

test('空表（只有表头）：显式 L10N_EMPTY_TABLE 报错', () => {
  const result = run(['cn', 'en'], { values: [['简中', '英语']] });
  assert.equal(result.translations.tableState, 'empty');
  assert.ok(result.problems.some((row) => row.code === 'L10N_EMPTY_TABLE'));
  assert.notEqual(result.result, 'pass');
});

test('空表（空 values）：显式报错', () => {
  assert.equal(isEmptyTranslationTable([]), true);
  assert.equal(isEmptyTranslationTable([['简中', '英语'], ['', '']]), true);
  assert.equal(isEmptyTranslationTable([['简中', '英语'], ['/', '—']]), true);
  assert.equal(isEmptyTranslationTable([['简中', '英语'], ['欢迎', 'Hello']]), false);
  const result = run(['cn', 'en'], { values: [] });
  assert.ok(result.problems.some((row) => row.code === 'L10N_EMPTY_TABLE'));
});

test('占位符行不算数据行，仍是空表', () => {
  const result = run(['cn', 'en'], { values: [['简中', '英语'], ['/', ''], ['-', 'N/A']] });
  assert.ok(result.problems.some((row) => row.code === 'L10N_EMPTY_TABLE'));
});

// ---------- SC2-3 临时表（provisional）：confirmed 与来源版本 ----------

test('rowMeta confirmed:false 必须带来源版本', () => {
  const bad = validateRowMeta({ 2: { confirmed: false } }, [['简中'], ['a'], ['b']]);
  assert.equal(bad.ok, false);
  const good = validateRowMeta({ 2: { confirmed: false, sourceVersion: 'v3-draft' } }, [['简中'], ['a'], ['b']]);
  assert.equal(good.ok, true);
  assert.deepEqual(good.unconfirmedRows, [2]);
});

test('rowMeta 行号越界或非对象显式拒收', () => {
  assert.equal(validateRowMeta({ 0: { confirmed: false, sourceVersion: 'v1' } }, [['简中'], ['a']]).ok, false);
  assert.equal(validateRowMeta({ 5: { confirmed: true } }, [['简中'], ['a']]).ok, false);
  assert.equal(validateRowMeta('bogus', [['简中'], ['a']]).ok, false);
});

test('临时表：含未确认行的表状态为 provisional，译文携带 confirmed:false 与来源版本', () => {
  const sheet = {
    values: [['简中', '英语'], ['欢迎', 'Hello']],
    rowMeta: { 1: { confirmed: false, sourceVersion: 'sheet-v2-草稿' } },
  };
  const result = run(['cn', 'en'], sheet);
  assert.equal(result.translations.tableState, 'provisional');
  const hit = result.translations.matched.find((row) => row.nodeId === '10:9');
  assert.ok(hit);
  assert.equal(hit.byLang.en, 'Hello', '临时表译文照常流转');
  assert.equal(hit.confirmed, false);
  assert.equal(hit.sourceVersion, 'sheet-v2-草稿');
});

test('正式表：全部确认的行状态为 formal，译文不带未确认标记', () => {
  const sheet = {
    values: [['简中', '英语'], ['欢迎', 'Hello']],
    rowMeta: { 1: { confirmed: true, sourceVersion: 'v2' } },
  };
  const result = run(['cn', 'en'], sheet);
  assert.equal(result.translations.tableState, 'formal');
  const hit = result.translations.matched.find((row) => row.nodeId === '10:9');
  assert.equal(hit.confirmed, undefined);
});

test('rowMeta 非法：行级元数据报错不静默', () => {
  const sheet = {
    values: [['简中', '英语'], ['欢迎', 'Hello']],
    rowMeta: { 1: { confirmed: 'yes' } },
  };
  const result = run(['cn', 'en'], sheet);
  assert.ok(result.problems.some((row) => row.code === 'L10N_CONFIG'));
});

// ---------- SC1 槽位豁免：显式 allowEmpty 不误报、真缺槽仍 fail-visible ----------

test('allowEmpty 只允许外语列、只允许 true', () => {
  assert.equal(validateConfirmedColumns(['简中', '英语'], [{ index: 0, lang: 'cn' }, { index: 1, lang: 'en', allowEmpty: true }]).ok, true);
  assert.equal(validateConfirmedColumns(['简中', '英语'], [{ index: 0, lang: 'cn', allowEmpty: true }, { index: 1, lang: 'en' }]).ok, false);
  assert.equal(validateConfirmedColumns(['简中', '英语'], [{ index: 0, lang: 'cn' }, { index: 1, lang: 'en', allowEmpty: 'yes' }]).ok, false);
});

test('豁免语言空槽：不计缺译、不出缺译待办（跨语言数量不同不误报）', () => {
  // 场景：en 列允许为空（外语社媒/独有内容差异场景），整格为空。
  const columns = [{ row: 0, index: 0, lang: 'cn' }, { row: 0, index: 1, lang: 'en', allowEmpty: true }];
  const first = run(['cn', 'en'], { values: [['简中', '英语'], ['欢迎', '']] });
  const colCard = first.questions.find((row) => row.type === 'l10n-columns');
  const batchCard = first.questions.find((row) => row.type === 'l10n-batches');
  let config = {};
  if (colCard) {
    config = applyAnswers({
      config, questions: first.questions,
      answers: { answers: [{ id: colCard.id, fingerprint: colCard.fingerprint, value: { columns } }] },
    });
  } else {
    // 表头可自动识别：直接落修订通道
    config = applyAnswers({
      config, questions: first.questions,
      answers: { answers: [{ id: 'l10n-columns', fingerprint: 'l10n-columns-revision', value: { columns } }] },
    });
  }
  if (batchCard) {
    config = applyAnswers({
      config, questions: first.questions,
      answers: { answers: [{ id: batchCard.id, fingerprint: batchCard.fingerprint, value: { batches: [] } }] },
    });
  }
  const result = run(['cn', 'en'], { values: [['简中', '英语'], ['欢迎', '']] }, config);
  const row = [...result.translations.matched, ...result.translations.pending].find((item) => item.nodeId === '10:9');
  assert.ok(row, '条目必须存在');
  assert.deepEqual(row.missingLanguages, [], '豁免语言空槽不计缺译');
  assert.deepEqual(row.allowEmpty, ['en']);
  assert.equal(todoOf(result), undefined, '豁免语言不出缺译待办、不弹质疑');
});

test('未豁免语言的空槽：仍然 fail-visible 计缺译', () => {
  const columns = [{ row: 0, index: 0, lang: 'cn' }, { row: 0, index: 1, lang: 'en' }, { row: 0, index: 2, lang: 'jp', allowEmpty: true }];
  const config = applyAnswers({
    config: {}, questions: [],
    answers: { answers: [{ id: 'l10n-columns', fingerprint: 'l10n-columns-revision', value: { columns } }] },
  });
  const sheet = { values: [['简中', '英语', '日语'], ['欢迎', '', '']] };
  const first = run(['cn', 'en', 'jp'], sheet, config);
  const batchCard = first.questions.find((row) => row.type === 'l10n-batches');
  const finalConfig = batchCard ? applyAnswers({
    config, questions: first.questions,
    answers: { answers: [{ id: batchCard.id, fingerprint: batchCard.fingerprint, value: { batches: [] } }] },
  }) : config;
  const result = run(['cn', 'en', 'jp'], sheet, finalConfig);
  const row = [...result.translations.matched, ...result.translations.pending].find((item) => item.nodeId === '10:9');
  assert.deepEqual(row.missingLanguages, ['en'], '未豁免的 en 缺译仍 fail-visible');
  assert.deepEqual(row.allowEmpty, ['jp'], 'jp 豁免不计缺译');
});

test('豁免语言有译文时照常核验（豁免不是跳过）', () => {
  const columns = [{ row: 0, index: 0, lang: 'cn' }, { row: 0, index: 1, lang: 'en', allowEmpty: true }];
  const config = applyAnswers({
    config: {}, questions: [],
    answers: { answers: [{ id: 'l10n-columns', fingerprint: 'l10n-columns-revision', value: { columns } }] },
  });
  const result = run(['cn', 'en'], { values: [['简中', '英语'], ['欢迎', 'Hello']] }, config);
  const hit = result.translations.matched.find((row) => row.nodeId === '10:9');
  assert.equal(hit.byLang.en, 'Hello');
  assert.deepEqual(hit.missingLanguages, []);
});

test('emptyAllowedLanguages 从段结构归并', () => {
  const columns = [
    { index: 0, lang: 'cn' },
    { index: 1, lang: 'en', allowEmpty: true },
    { index: 2, lang: 'jp' },
  ];
  assert.deepEqual([...emptyAllowedLanguages(columns)].sort(), ['en']);
});

// ---------- SC1 正向规则：单语独有文案与本语言冲突判红 ----------

test('单语独有文案：译文只有本语言列，其它语言缺译按各自口径，互不反推', () => {
  const result = matchTranslations({
    values: [['简中', '英语', '日语'], ['欢迎', 'Hello', ''], ['仅中文', 'Only EN', '']],
    columns: [{ index: 0, lang: 'cn' }, { index: 1, lang: 'en' }, { index: 2, lang: 'jp' }],
    batches: [{ id: 'batch-1', title: '全文', start: 1, end: 2, row: null }],
    selectedBatchIds: ['batch-1'],
    texts: [
      { end: 'pc', nodeId: 't1', section: 1, name: '欢迎', characters: '欢迎' },
      { end: 'pc', nodeId: 't2', section: 1, name: '仅中文', characters: '仅中文' },
    ],
    targetLanguages: ['en', 'jp'],
  });
  const enOnly = result.matched.find((row) => row.nodeId === 't2');
  assert.equal(enOnly.byLang.en, 'Only EN');
  const pending = result.pending.find((row) => row.nodeId === 't2');
  assert.deepEqual(pending.missingLanguages, ['jp'], 'jp 按自己的列缺译，不因 en 有译文而补或质疑');
});

test('本语言译文与动态占位符不一致：审计层显式判红（冲突只对本语言）', async () => {
  const { readFileSync } = await import('node:fs');
  const { auditCopy } = await import('../src/e-multilang/locale-copy-audit.mjs');
  const font = readFileSync(new URL('./fixtures/fonts/one-page-static.otf', import.meta.url));
  // 占位符不匹配：本语言译文必须严格核验，判红先于字形核验。
  // 译文用中文保证夹具字体覆盖，隔离占位符检查本身。
  assert.throws(() => auditCopy({ source: '共{count}项', translation: '共{total}项', font, target: 'pc:1' }), /占位符不一致/);
  assert.throws(() => auditCopy({ source: '共{count}项', translation: '共计若干项', font, target: 'pc:1' }), /占位符不一致/);
  // 正面：占位符一致时走字形核验（夹具字体不含中文，只能报缺字，绝不能报占位符不一致）。
  assert.throws(() => auditCopy({ source: '共{count}项', translation: '共{count}项', font, target: 'pc:1' }), /缺字/);
});

// ---------- E 侧合同硬闸 ----------

test('E 合同：空表/未确认无表状态严禁流入', () => {
  assert.throws(() => assertTranslationTableContract({ tableState: 'empty', matched: [], pending: [], targetLanguages: ['en'] }), /空表|非法/);
  assert.throws(() => assertTranslationTableContract({ tableState: 'missing-unconfirmed', matched: [], pending: [], targetLanguages: ['en'] }), /非法|受控/);
  assert.equal(assertTranslationTableContract({ tableState: 'missing', matched: [], pending: [], targetLanguages: ['en'] }).state, 'missing');
  assert.equal(assertTranslationTableContract({ tableState: 'formal', matched: [], pending: [], targetLanguages: ['en'] }).state, 'formal');
});

test('E 合同：临时表未确认项必须带来源版本且在交接记录显式标出', () => {
  const base = { tableState: 'provisional', targetLanguages: ['en'], pending: [] };
  const row = { end: 'pc', nodeId: '1:2', characters: '欢迎', byLang: { en: 'Hi' }, confirmed: false, sourceVersion: 'v2', status: 'matched' };
  assert.throws(() => assertTranslationTableContract({ ...base, matched: [row] }), /显式标出|交接记录/);
  const withRecord = { ...base, matched: [row], unconfirmed: [{ stage: 'B', end: 'pc', nodeId: '1:2', characters: '欢迎', byLang: { en: 'Hi' }, confirmed: false, sourceVersion: 'v2' }] };
  assert.equal(assertTranslationTableContract(withRecord).unconfirmed, 1);
  const noVersion = { ...base, matched: [{ ...row, sourceVersion: '' }], unconfirmed: [{ ...row, stage: 'B' }] };
  assert.throws(() => assertTranslationTableContract(noVersion), /来源版本/);
});

test('E 合同：豁免语言超出目标范围显式拒收', () => {
  assert.throws(() => assertTranslationTableContract({
    tableState: 'formal', matched: [], pending: [], targetLanguages: ['en'], allowEmptyLanguages: ['jp'],
  }), /超出/);
});

test('行级豁免（rowMeta.allowEmpty）：只豁免该行，列级不受影响；与列级豁免并集生效', () => {
  const values = [['简中', '英语', '日语'], ['品牌词', '', ''], ['欢迎', 'Hello', 'こんにちは']];
  const columns = [{ index: 0, lang: 'cn' }, { index: 1, lang: 'en' }, { index: 2, lang: 'jp' }];
  const batches = [{ id: 'batch-1', title: '全文', start: 1, end: 2, row: null }];
  const texts = [
    { end: 'pc', nodeId: 't1', section: 1, name: '品牌词', characters: '品牌词' },
    { end: 'pc', nodeId: 't2', section: 1, name: '欢迎', characters: '欢迎' },
  ];
  const result = matchTranslations({
    values, columns, batches, selectedBatchIds: ['batch-1'], texts,
    targetLanguages: ['en', 'jp'],
    emptyAllowed: new Set(),
    rowMeta: { 1: { confirmed: true, sourceVersion: 'v1', allowEmpty: ['en', 'jp'] } },
  });
  const brand = [...result.matched, ...result.pending].find((row) => row.nodeId === 't1');
  assert.deepEqual(brand.missingLanguages, [], '行级豁免：品牌词 en/jp 空槽不计缺译');
  assert.deepEqual(brand.allowEmpty, ['en', 'jp']);
  const normal = [...result.matched, ...result.pending].find((row) => row.nodeId === 't2');
  assert.deepEqual(normal.missingLanguages, [], '有译文行不受影响');
  assert.equal(normal.allowEmpty, undefined, '行级豁免不扩散到其它行');
});

test('choice 落定路径传播 rowMeta 未确认标记：临时表译文不会经人工落定洗白', () => {
  // 同一原文在表里出现两种译法 → 出 choice 卡；行登记 confirmed:false；落定后
  // 条目必须携带 confirmed:false + sourceVersion，否则交接记录缺此条、契约破洞。
  const sheet = {
    values: [['简中', '英语'], ['欢迎', 'Hello'], ['欢迎', 'Welcome']],
    rowMeta: { 2: { confirmed: false, sourceVersion: 'v-draft' } },
  };
  const first = run(['cn', 'en'], sheet);
  const batchCard = first.questions.find((row) => row.type === 'l10n-batches');
  let config = {};
  if (batchCard) {
    config = applyAnswers({
      config, questions: first.questions,
      answers: { answers: [{ id: batchCard.id, fingerprint: batchCard.fingerprint, value: { batches: batchCard.options.map((o) => o.id) } }] },
    });
  }
  const second = run(['cn', 'en'], sheet, config);
  const choiceCard = second.questions.find((row) => row.type === 'l10n-choice');
  assert.ok(choiceCard, '两种译法应出 choice 卡');
  // 选第二条（Welcome）——该行是未确认行。
  const option = choiceCard.options.find((opt) => opt.byLang.en === 'Welcome') || choiceCard.options[1];
  config = applyAnswers({
    config, questions: second.questions,
    answers: { answers: [{ id: choiceCard.id, fingerprint: choiceCard.fingerprint, value: { choice: option.id, byLang: option.byLang, rows: option.rows, basis: option.basis } }] },
  });
  const third = run(['cn', 'en'], sheet, config);
  const hit = third.translations.matched.find((row) => row.nodeId === '10:9');
  assert.ok(hit, '落定后译文条目存在');
  if (hit.rows?.includes(2)) {
    assert.equal(hit.confirmed, false, '落定路径必须传播未确认标记');
    assert.equal(hit.sourceVersion, 'v-draft');
  }
});

test('反向断言（SC1 核心）：缺译语言绝不复用他语译文回填，byLang 不造假', () => {
  // kr 列存在但为空、未豁免：kr 进 missingLanguages，且绝不出现 kr 被填上
  // en/cn 译文的情况——任何跨语言回填逻辑都必须让此测试变红。
  const result = matchTranslations({
    values: [['简中', '英语', '韩语'], ['欢迎', 'Hello', '']],
    columns: [{ index: 0, lang: 'cn' }, { index: 1, lang: 'en' }, { index: 2, lang: 'kr' }],
    batches: [{ id: 'batch-1', title: '全文', start: 1, end: 1, row: null }],
    selectedBatchIds: ['batch-1'],
    texts: [{ end: 'pc', nodeId: 't1', section: 1, name: '欢迎', characters: '欢迎' }],
    targetLanguages: ['en', 'kr'],
  });
  const row = [...result.matched, ...result.pending].find((item) => item.nodeId === 't1');
  assert.ok(row);
  assert.equal(row.byLang.en, 'Hello');
  assert.equal(row.byLang.kr ?? '', '', 'kr 缺译就是空，不得回填 en 或 cn');
  assert.notEqual(row.byLang.kr, 'Hello', '禁止跨语言反推：不得用 en 译文充 kr');
  assert.notEqual(row.byLang.kr, '欢迎', '禁止跨语言反推：不得用 cn 原文充 kr');
  assert.deepEqual(row.missingLanguages, ['kr']);
});

test('classifyTableState 四态覆盖', () => {
  assert.equal(classifyTableState({ unwrapped: null, targetLanguages: ['en'] }).state, 'missing-unconfirmed');
  assert.equal(classifyTableState({ unwrapped: null, targetLanguages: ['en'] }).controlled, false);
  assert.equal(classifyTableState({ unwrapped: null, targetLanguages: [] }).state, 'formal', '无外语目标不误标 missing');
  assert.equal(classifyTableState({ unwrapped: null, targetLanguages: ['en'], meta: { noTable: { status: 'not-claimed' } } }).state, 'missing');
  assert.equal(classifyTableState({ unwrapped: { values: [] }, targetLanguages: ['en'] }).state, 'empty');
  assert.equal(classifyTableState({ unwrapped: { values: [['简中', '英语'], ['a', 'b']] }, targetLanguages: ['en'] }).state, 'formal');
  assert.equal(classifyTableState({ unwrapped: { values: [['简中', '英语'], ['a', 'b']], rowMeta: { 1: { confirmed: false, sourceVersion: 'v1' } } }, targetLanguages: ['en'] }).state, 'provisional');
});
