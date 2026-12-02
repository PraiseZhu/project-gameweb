import test from 'node:test';
import assert from 'node:assert/strict';
import { collectB2DynamicNaming } from '../src/b-collect.mjs';
import { compileOnePage } from '../../figma-naming/tool/src/onepage/compile.mjs';
import { buildDynamicRenamePlan, scanDynamicCandidates } from '../../figma-naming/tool/src/onepage/dynamic-wizard.mjs';

const frame = (id, name, children = [], props = {}) => ({
  id, name, type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width: 500, height: 500 }, children, ...props,
});

test('B2 快照与编译清单共用同一向导和改名产物', () => {
  const document = frame('page', 'cn_pc', [frame('home', 'sec/1-Home'), frame('ranking', 'sec/2-Ranking', [
    frame('label', '￥99', [], { type: 'TEXT', characters: '￥99' }),
  ])]);
  const snapshot = { document, fileKey: 'example-file', sectionId: 'page' };
  const answers = { label: { choice: 'dynamic', path: 'amount' } };
  const expected = buildDynamicRenamePlan(snapshot, { answers });
  assert.equal(expected.preflight.ok, true, JSON.stringify(expected.preflight));
  assert.deepEqual(collectB2DynamicNaming({ snapshot }), scanDynamicCandidates(snapshot));
  assert.deepEqual(collectB2DynamicNaming({ snapshot, answers }), expected);
  const inventory = compileOnePage(document, { requestedNodeId: 'page', fileKey: snapshot.fileKey });
  const fromInventory = collectB2DynamicNaming({ inventory, answers });
  assert.deepEqual(fromInventory.plan, expected.plan, JSON.stringify(fromInventory.preflight));
  assert.equal(fromInventory.markdown, expected.markdown);
});

test('B2 清单按 ID 合并页面节点与同级组件定义并保留变体', () => {
  const ready = frame('variant-ready', 'Stage=ready', [], { type: 'COMPONENT' });
  const done = frame('variant-done', 'Stage=done', [], { type: 'COMPONENT' });
  const set = frame('set', 'grp/states', [ready, done], {
    type: 'COMPONENT_SET', componentPropertyDefinitions: { Stage: { type: 'VARIANT', variantOptions: ['ready', 'done'] } },
  });
  const instance = frame('card', 'grp/card', [], { type: 'INSTANCE', componentId: ready.id });
  const document = frame('page', 'cn_pc', [frame('home', 'sec/1-Home', [instance]), set]);
  const snapshot = { document, fileKey: 'example-file', sectionId: 'page' };
  const inventory = compileOnePage(document, { requestedNodeId: 'page', fileKey: snapshot.fileKey });
  const expected = collectB2DynamicNaming({ snapshot });
  assert(expected.candidates.some(row => row.kind === 'state' && row.nodeId === instance.id));
  assert.deepEqual(collectB2DynamicNaming({ inventory }), expected);
  const answers = { card: { choice: 'dynamic', path: 'state' } };
  assert.deepEqual(collectB2DynamicNaming({ inventory, answers }), collectB2DynamicNaming({ snapshot, answers }));
});
