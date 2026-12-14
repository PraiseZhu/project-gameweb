import assert from 'node:assert/strict';
import test from 'node:test';
import { applyAnswers } from '../src/apply-answers.mjs';
import { markStaleAnswers } from '../src/b-collect.mjs';
import { designHints } from '../src/data-contract.mjs';
import { buildFontQuestions, FONT_IMAGE_EXPORT_REASON } from '../src/fonts-b2.mjs';
import { checkObligationAnswer, deriveObligations } from '../src/obligations.mjs';

const btn = (id, parentId, name) => ({
  id, role: 'btn', status: 'determined', name, parentId, ancestorIds: parentId ? [parentId] : [],
});

test('嵌套按钮提示：页面或弹窗已引用的母版不再列出，没用到的母版仍列出', () => {
  const masterOuter = btn('master-outer', null, 'btn/母版外层');
  const master = btn('1462:4284', 'master-outer', 'btn/社媒-机器人');
  const onlyOuter = btn('only-outer', null, 'btn/只用母版外层');
  const only = btn('only-master', 'only-outer', 'btn/只用母版');
  const modalOuter = btn('modal-outer', 'modal', 'btn/弹窗外层');
  const instance = btn('I1462:4123;1462:4284', 'modal-outer', 'btn/社媒-机器人');
  const sets = [{ id: 'set', nodes: [masterOuter, master, onlyOuter, only] }];
  const hints = designHints({
    pc: { nodes: [], attachments: { componentSets: sets } },
    mobile: { nodes: [], attachments: { modals: [{ id: 'modal', nodes: [modalOuter, instance] }], componentSets: sets } },
  });
  const ids = hints.find((row) => row.kind === 'nested-button').locations.map((row) => row.nodeId);
  assert.deepEqual(ids.filter((id) => id === '1462:4284' || id === 'I1462:4123;1462:4284'), ['I1462:4123;1462:4284']);
  assert.equal(ids.includes('only-master'), true);
});

test('答案过期按图层是否还在、文字是否变化重判，名字只折叠空白，stale 位置重现且身份未变时复活（2026-12-14 B 任务）', () => {
  const text = (id, name, characters) => ({ id, name, text: { characters } });
  const inventories = { pc: { nodes: [
    text('space', '11/07    -      11/08@field=date', '11/07 - 11/08'),
    text('gap', 'copy/gap', 'a b'),
    text('edited', 'copy/edited', '新文字'),
    text('renamed', '11/07 - 11/09', '同样'),
    text('back', 'copy/back', '还在'),
  ], attachments: {
    modals: [{ nodes: [text('modal', 'copy/modal', '原文')] }],
    componentSets: [{ nodes: [text('set', 'copy/set', '原文')] }],
    components: [{ nodes: [text('comp', 'copy/comp', '原文')] }],
  } } };
  const loc = (nodeId, name, characters) => ({ nodeId, name, characters });
  const row = (object, location, status) => ({ object, locations: [location], ...(status ? { status } : {}) });
  const cases = [
    ['modal', row('obligation', loc('modal', 'copy/modal', '原文')), false],
    ['set', row('obligation', loc('set', 'copy/set', '原文')), false],
    ['comp', row('obligation', loc('comp', 'copy/comp', '原文')), false],
    ['space', row('data-pc-2', loc('space', '11/07 - 11/08', '11/07 - 11/08')), false],
    ['gap', row('text', loc('gap', 'copy/gap', 'a  b')), true],
    // 范围闸（2026-12-13 用户决定）：active 且整体消失的答案不标失效、原样保留——
    // 双阶段共享 config 下无法与「属于另一阶段 run」区分。
    ['gone', row('gone', loc('missing', 'copy/gone', '旧')), false],
    ['edited', row('text', loc('edited', 'copy/edited', '旧文字')), true],
    ['renamed', row('text', loc('renamed', '11/07 - 11/08', '同样')), true],
    ['kept', row('kept', loc('back', 'copy/back', '还在'), 'stale'), true],
    ['still', row('still', loc('missing-2', 'copy/still', '旧'), 'stale'), true],
  ];
  const result = markStaleAnswers({
    answers: Object.fromEntries(cases.map(([key, answer]) => [key, answer])),
    staticCopy: {},
    dynamicNeeded: {},
  }, inventories);
  // kept 在 2026-12-14 B 任务后复活：stale + 全部位置重新 live + 身份未变 → active。
  // 它从 stale 名单里消失，不再是「已标过期的不自动恢复」——复活正是新语义要求。
  const staleKeys = cases.filter(([key, , stale]) => stale && key !== 'kept').map(([key]) => key);
  assert.deepEqual(staleKeys, result.stale.map((item) => item.key));
  assert.equal(result.answers.kept.status, 'active', 'stale+live+身份未变复活（2026-12-14 B 任务）');
  assert.ok((result.revived || []).some((item) => item.key === 'kept'), '复活进 revived 名单');
  assert.equal(result.answers.gone.status ?? 'active', 'active');
  assert.equal(result.answers.still.status, 'stale', 'stale+位置仍消失保持 stale');
});

test('组件集指示条能选页面上的同集实例，页面层候选不变，集外归属仍拒绝', () => {
  const scope = { scopeVersion: 'a'.repeat(64), fileVersion: '1', languages: ['cn'] };
  const setScope = 'component-set:1462:4306';
  const lonelyScope = 'component-set:lonely';
  const variant = { id: '1462:4307', scope: setScope, type: 'COMPONENT', role: 'switch', status: 'determined', name: 'state=on' };
  const defined = { id: '1462:4309', scope: setScope, role: 'ind', status: 'determined', name: 'ind/条', parentId: '1462:4307', ancestorIds: ['1462:4306', '1462:4307'] };
  const lonelyInd = { id: 'lonely-ind', scope: lonelyScope, role: 'ind', status: 'determined', name: 'ind/孤', ancestorIds: [] };
  const screen = { id: 'sec', role: 'sec', status: 'determined', scope: 'page', label: '2', name: 'sec/2' };
  const instance = { id: '1462:3844', role: 'switch', status: 'determined', scope: 'page', name: 'switch/赛程', parentId: 'sec', ancestorIds: ['sec'], componentId: '1462:4307', type: 'INSTANCE' };
  const stranger = { id: 'stranger', role: 'switch', status: 'determined', scope: 'page', name: 'switch/别的', parentId: 'sec', ancestorIds: ['sec'], componentId: '999:1', type: 'INSTANCE' };
  const pager = { id: 'pager', role: 'switch', status: 'determined', scope: 'page', name: 'switch/分页', parentId: 'sec', ancestorIds: ['sec'], componentId: '1462:4307', pagination: { kind: 'panels', panels: [{ id: '1462:4307', scope: setScope }] } };
  const pageInd = { id: 'page-ind', role: 'ind', status: 'determined', scope: 'page', name: 'ind/页', parentId: 'pager', ancestorIds: ['sec', 'pager'] };
  const pack = deriveObligations({
    scope,
    inventories: { pc: {
      nodes: [screen, instance, stranger, pager, pageInd],
      relations: [{ kind: 'instance-uses-variant', status: 'determined', from: { id: 'pager', scope: 'page' }, to: { id: '1462:4307', scope: setScope, componentSetId: '1462:4306' } }],
      attachments: { componentSets: [
        { id: '1462:4306', variants: [variant], nodes: [variant, defined] },
        { id: 'lonely', variants: [], nodes: [lonelyInd] },
      ] },
    } },
  });
  const rows = pack.obligations.filter((row) => row.kind === 'indicator');
  const owners = (id) => rows.find((row) => row.subject.id === id).evidence.owners.map((item) => item.id);
  assert.deepEqual(rows.map((row) => row.subject.id).sort(), ['1462:4309', 'lonely-ind', 'page-ind']);
  assert.deepEqual(owners('1462:4309'), ['pager', '1462:3844']);
  assert.deepEqual(owners('page-ind'), ['pager']);
  assert.deepEqual(owners('lonely-ind'), []);
  const card = { object: 'indicator', evidence: rows.find((row) => row.subject.id === '1462:4309').evidence };
  for (const mode of ['static', 'interactive']) {
    assert.equal(checkObligationAnswer(card, { owner: '1462:3844', mode }, []), true);
  }
  assert.equal(checkObligationAnswer(card, { owner: 'stranger', mode: 'static' }, []), false);
});

test('字体卡可以按图片导出，空原因拒绝，字体文件答法不变', () => {
  const text = (id, family) => ({
    id, scope: 'page', name: 'copy/' + family, type: 'TEXT', status: 'determined', role: 'copy',
    text: { characters: 'A', fontFamily: family, fontWeight: 400 },
  });
  const inventories = { pc: { nodes: [text('historic', 'Segoe UI Historic'), text('other', 'Other Face')] } };
  const questions = buildFontQuestions(inventories, { languages: ['cn'], baseLanguage: 'cn' }).questions
    .map((card, index) => ({ ...card, id: 'font-' + index }));
  assert.equal(questions.length, 2);
  for (const card of questions) {
    assert.deepEqual(card.options.at(-1), { id: 'export-image', label: '按图片导出', reason: FONT_IMAGE_EXPORT_REASON });
  }
  const historic = questions.find((card) => card.object === 'Segoe UI Historic/400');
  const other = questions.find((card) => card.object === 'Other Face/400');
  const answer = (card, value) => ({ id: card.id, fingerprint: card.fingerprint, value });
  assert.throws(() => applyAnswers({ config: {}, questions, answers: [answer(historic, { export: 'image', reason: '  ' })] }), /原因/);
  const exported = applyAnswers({ config: {}, questions, answers: [answer(historic, { choice: 'export-image' })] });
  const custom = applyAnswers({ config: {}, questions, answers: [answer(historic, { export: 'image', reason: '按图' })] });
  assert.deepEqual(exported.fontSubstitutions['Segoe UI Historic/400'], { reason: FONT_IMAGE_EXPORT_REASON, export: 'image' });
  assert.deepEqual(exported.meta.answers['Segoe UI Historic/400'].value, { reason: FONT_IMAGE_EXPORT_REASON, export: 'image' });
  assert.deepEqual(custom.fontSubstitutions['Segoe UI Historic/400'], { reason: '按图', export: 'image' });
  assert.equal(buildFontQuestions(inventories, { languages: ['cn'], baseLanguage: 'cn', substitutions: exported.fontSubstitutions })
    .questions.some((card) => card.object === 'Segoe UI Historic/400'), false);
  const filed = applyAnswers({ config: {}, questions, answers: [answer(other, {
    resourceId: 'r1', file: 'f.ttf', weights: [400], format: 'ttf', source: 's', license: 'l', digest: 'abc',
  })] });
  assert.equal(filed.fonts.faces['Other Face/400'].cn, 'r1');
  assert.equal(filed.fontSubstitutions, undefined);
});
