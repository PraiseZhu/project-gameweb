// B 任务回归（2026-12-14）：已答不发卡 + 迭代只换 nodeId 迁移而非重发。
import test from 'node:test';
import assert from 'node:assert/strict';
import { collectB2 } from '../src/b-collect.mjs';

const box = { x: 0, y: 0, width: 400, height: 40 };
function frame(id, name, children = []) {
  return { id, name, type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width: 1920, height: 1080 }, children };
}
function sec(id, name, children = []) {
  return { id, name, type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width: 1920, height: 1080 }, children };
}
function text(id, characters) {
  return { id, name: characters, type: 'TEXT', characters, absoluteBoundingBox: box };
}
// 改版前后：btn/查看更多按钮 换了 nodeId，其余特征（role/名/祖先链/行数）不变。
function snapshotFor(btnId, extraSec = null) {
  const secs = [sec('10:2', 'sec/1-首页', [
    frame('10:3', 'list/首屏按钮', [
      frame(btnId, 'btn/查看更多按钮', [text(btnId + '-t', '查看更多')]),
    ]),
  ])];
  if (extraSec) secs.push(extraSec);
  return {
    fileKey: 'TESTFILEKEY',
    fileVersion: '1',
    document: {
      id: '1:2', name: '规范页', type: 'CANVAS',
      children: [frame('10:1', 'cn_pc', secs)],
    },
  };
}
function run(snapshot, config = {}, priorNodeIds = null) {
  return collectB2({
    snapshot,
    scope: { platform: 'pc', languages: ['cn'], baseLanguage: 'cn' },
    config,
    priorNodeIds,
  });
}
// 归属证据：本 run 早前清单里出现过该 id（设计迭代 v1→v2 同 run 迁移的合法情形）。
const OWNED = (ids) => new Set(ids);
function answeredConfig(btnId, status = 'active') {
  return {
    meta: {
      answers: {
        ['name:btn/查看更多按钮']: {
          cardId: 'q-003', status, type: 'button-action', object: 'btn/查看更多按钮',
          componentKey: 'name:btn/查看更多按钮',
          value: { choice: 'open-link', linkKey: 'link' },
          question: '按钮动作',
          locations: [{ nodeId: btnId, end: 'pc', name: 'btn/查看更多按钮', section: 'sec/1-首页' }],
        },
      },
    },
    bindings: { ['node:' + btnId]: { action: { choice: 'open-link', linkKey: 'link' } } },
    links: { link: { url: 'https://example.com' } },
  };
}

test('已答按钮不换 nodeId 时不重发卡', () => {
  const result = run(snapshotFor('100:1'), answeredConfig('100:1'));
  const cards = (result.questions || []).filter((q) => q.type === 'button-action' && q.object === 'btn/查看更多按钮');
  assert.equal(cards.length, 0, '已答按钮不得重发 button-action 卡');
});

test('设计迭代只换 nodeId：stale 答案有归属证据时迁移复活、不重发卡', () => {
  const result = run(snapshotFor('200:1'), answeredConfig('100:1', 'stale'), OWNED(['100:1']));
  const answer = result.workingConfig?.meta?.answers?.['name:btn/查看更多按钮'];
  assert.equal(answer?.status, 'active', '迁移后恢复 active');
  assert.equal(answer?.locations?.[0]?.nodeId, '200:1', '位置迁移到新节点');
  const cards = (result.questions || []).filter((q) => q.type === 'button-action' && q.object === 'btn/查看更多按钮');
  assert.equal(cards.length, 0, '迁移复活的答案不得重发卡');
  assert.equal(result.workingConfig?.bindings?.['node:200:1']?.action?.key, 'link', '绑定随迁（compile 形状 type/key/url）');
  assert.ok(!result.workingConfig?.bindings?.['node:100:1'], '旧键不留');
});

test('无归属证据的 stale 答案不复活（跨 run 防乒乓，component 键）', () => {
  // 跨 run 防护针对节点专属键：component:/node: 键的答案是具体节点的答案，
  // 无本 run 历史证据绝不迁移（08:59 事故形态）。name 键不在此列——它是语义键。
  const cfg = answeredConfig('100:1', 'stale');
  const row = cfg.meta.answers['name:btn/查看更多按钮'];
  delete cfg.meta.answers['name:btn/查看更多按钮'];
  cfg.meta.answers['component:900:1'] = { ...row, componentKey: 'component:900:1' };
  const result = run(snapshotFor('200:1'), cfg, OWNED(['别的节点']));
  const answer = result.workingConfig?.meta?.answers?.['component:900:1'];
  assert.equal(answer?.locations?.[0]?.nodeId, '100:1', 'component 键无证据不迁移');
});
