// #342：B2 收集文案时复用正式语言可见性（hiddenInLocales + 弹层传递），
// 仅在证据充分且所有目标语言都隐藏时排除翻译需求。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collectB2 } from '../src/b-collect.mjs';
import { applyAnswers } from '../src/apply-answers.mjs';
import { compileOnePage } from '../../figma-naming/tool/src/onepage/compile.mjs';

const box = (x = 0, y = 0, width = 200, height = 40) => ({ x, y, width, height });
function frame(id, name, children = [], extra = {}) {
  return { id, name, type: 'FRAME', absoluteBoundingBox: box(), children, ...extra };
}
function text(id, characters, name = characters) {
  return { id, name, type: 'TEXT', characters, absoluteBoundingBox: box() };
}
function snapshotOf({ pc = null, mobile = null }) {
  const children = [];
  if (pc) children.push(frame('10:1', 'cn_pc', [frame('10:2', 'sec/1-首页', pc)]));
  if (mobile) children.push(frame('20:1', 'cn_mobile', [frame('20:2', 'sec/1-首页', mobile)]));
  return {
    fileKey: 'TESTFILEKEY',
    fileVersion: '1',
    document: { id: '1:2', name: '规范页', type: 'CANVAS', children },
  };
}
const SHEET = { values: [
  ['简中', '繁中', '英语', '韩语'],
  ['欢迎', '歡迎', 'Welcome', '환영'],
] };
function run(snapshot, {
  languages = ['cn', 'tw', 'en', 'kr'],
  platform = 'pc',
  config = {},
  sheet = SHEET,
} = {}) {
  return collectB2({
    snapshot,
    scope: { platform, languages, baseLanguage: 'cn' },
    config,
    l10nSnapshot: sheet,
  });
}
const nodeIds = (rows, nodeKey = 'nodeId') => (rows || []).map((row) => row[nodeKey]);
const todoIds = (result) => nodeIds((result.todos || []).filter((row) => row.kind === 'pending-translation'));

test('双端祖先隐藏文案排除；任一外语可见仍保留翻译需求', () => {
  const snapshot = snapshotOf({
    pc: [
      frame('10:10', 'grp/外语隐藏区', [text('10:11', '仅外语隐藏')]),
      frame('10:12', 'grp/繁中仍可见区', [text('10:13', '繁中仍可见')]),
      text('10:14', '欢迎'),
    ],
    mobile: [
      frame('20:10', 'grp/外语隐藏区', [text('20:11', '仅外语隐藏')]),
      text('20:14', '欢迎'),
    ],
  });
  const config = { bindings: {
    'node:10:10': { visibility: { hiddenInLocales: ['tw', 'en', 'kr'] } },
    'node:20:10': { visibility: { hiddenInLocales: ['tw', 'en', 'kr'] } },
    'node:10:12': { visibility: { hiddenInLocales: ['en', 'kr'] } },
  } };
  const result = run(snapshot, { platform: 'pc+mobile', config });
  assert.deepEqual(nodeIds(result.translations.matched), ['10:14', '20:14']);
  assert.deepEqual(nodeIds(result.translations.pending), ['10:13']);
  assert.ok(!nodeIds(result.translations.pending).includes('10:11'), 'pc 祖先隐藏子孙不进翻译需求');
  assert.ok(!nodeIds(result.translations.pending).includes('20:11'), 'mobile 祖先隐藏子孙不进翻译需求');
  assert.ok(todoIds(result).includes('10:13'), '任一外语可见必须保留待译');
  assert.ok(!todoIds(result).includes('10:11') && !todoIds(result).includes('20:11'));
});

test('多入口弹层按正式传递逻辑：混合入口/关联不明/部分语可见保留，全入口隐藏才排除', () => {
  const snapshot = snapshotOf({
    pc: [
      frame('10:20', 'btn/入口一@go=modal/提示弹层'),
      frame('10:21', 'btn/入口二@go=modal/提示弹层'),
      frame('10:30', 'modal/提示弹层', [text('10:31', '多入口弹窗文案')]),
      frame('10:40', 'modal/孤立弹层', [text('10:41', '孤立弹窗文案')]),
      frame('10:50', 'btn/入口三@go=modal/闭合弹层'),
      frame('10:60', 'modal/闭合弹层', [text('10:61', '全隐藏弹窗文案')]),
      frame('10:70', 'btn/入口四@go=modal/部分语弹窗'),
      frame('10:80', 'modal/部分语弹窗', [text('10:81', '部分语弹窗文案')]),
      text('10:90', '欢迎'),
    ],
  });
  const config = { bindings: {
    'node:10:20': { visibility: { hiddenInLocales: ['tw', 'en', 'kr'] } },
    'node:10:50': { visibility: { hiddenInLocales: ['tw', 'en', 'kr'] } },
    'node:10:70': { visibility: { hiddenInLocales: ['en', 'kr'] } },
  } };

  // 编译前后字段齐全：visibility 投影为 hiddenInLocales，open-modal 动作保留 targets。
  const compiled = compileOnePage(snapshot.document, { requestedNodeId: '10:1', config });
  assert.equal(compiled.ok, true, JSON.stringify(compiled.issues));
  const trigger = compiled.nodes.find((node) => node.id === '10:20');
  assert.deepEqual(trigger.hiddenInLocales, ['tw', 'en', 'kr']);
  assert.equal(trigger.action?.type, 'open-modal');
  assert.ok(trigger.action.targets.some((target) => target.id === '10:30'));
  assert.equal(compiled.nodes.find((node) => node.id === '10:30')?.role, 'modal');

  const result = run(snapshot, { config });
  const pending = nodeIds(result.translations.pending);
  assert.ok(pending.includes('10:31'), '多入口里仍有可见入口，弹层文案保留');
  assert.ok(pending.includes('10:41'), '无入口/关联不明弹层保守保留');
  okNotExcluded(pending, result, '10:61');
  assert.ok(pending.includes('10:81'), '任一外语（tw）仍可见，弹层文案保留');
  assert.ok(nodeIds(result.translations.matched).includes('10:90'));
  for (const id of ['10:31', '10:41', '10:81']) assert.ok(todoIds(result).includes(id), id);
  assert.ok(!todoIds(result).includes('10:61'));

  function okNotExcluded(pendingIds, res, id) {
    assert.ok(!pendingIds.includes(id), '全入口隐藏的弹层文案不进待译');
    assert.ok(!nodeIds(res.translations.matched).includes(id));
    assert.ok(!todoIds(res).includes(id));
  }
});

test('无目标语言不做隐藏排除：文案照常进入简中匹配', () => {
  const snapshot = snapshotOf({ pc: [text('10:9', '欢迎')] });
  const config = { bindings: {
    'node:10:9': { visibility: { hiddenInLocales: ['en'] } },
  } };
  const result = run(snapshot, {
    languages: ['cn'],
    config,
    sheet: { values: [['简中', '英语'], ['欢迎', 'Hello']] },
  });
  const hit = result.translations.matched.find((row) => row.nodeId === '10:9');
  assert.ok(hit, '无目标语言时不能按隐藏排除文案');
  assert.deepEqual(hit.byLang, {});
  assert.equal(result.translations.pending.some((row) => row.nodeId === '10:9'), false);
});

test('语言可见性重答与回放：全隐藏排除、部分隐藏保留、重复收集一致', () => {
  const snapshot = snapshotOf({
    pc: [
      text('10:9', '适龄提示内容', '适龄提示内容@lang=cn'),
      text('10:14', '欢迎'),
    ],
  });
  const sheet = { values: [
    ['简中', '英语', '繁中'],
    ['欢迎', 'Welcome', '歡迎'],
  ] };
  const opts = { languages: ['cn', 'en', 'tw'], sheet };
  const first = run(snapshot, opts);
  const card = first.questions.find((row) => row.type === 'language-visibility'
    && (row.locations || []).some((loc) => loc.nodeId === '10:9'));
  assert.ok(card, '未答前界面出语言可见性卡');
  assert.ok(nodeIds(first.translations.pending).includes('10:9'));

  const answer = (hiddenInLocales) => applyAnswers({
    config: {},
    questions: first.questions,
    answers: [{ id: card.id, fingerprint: card.fingerprint, value: { hiddenInLocales } }],
  });
  const allHidden = run(snapshot, { ...opts, config: answer(['en', 'tw']) });
  assert.ok(!nodeIds(allHidden.translations.pending).includes('10:9'));
  assert.ok(!todoIds(allHidden).includes('10:9'));
  assert.equal(allHidden.questions.some((row) => row.type === 'language-visibility'
    && (row.locations || []).some((loc) => loc.nodeId === '10:9')), false);
  assert.ok(nodeIds(allHidden.translations.matched).includes('10:14'));

  const replay = run(snapshot, { ...opts, config: answer(['en', 'tw']) });
  assert.deepEqual(replay.translations, allHidden.translations);
  assert.deepEqual(replay.todos, allHidden.todos);

  // 重答为仅 en 隐藏（tw 可见）后重新收集，文案恢复翻译需求。
  const partial = run(snapshot, { ...opts, config: answer(['en']) });
  assert.ok(nodeIds(partial.translations.pending).includes('10:9'));
  assert.ok(todoIds(partial).includes('10:9'));
});
