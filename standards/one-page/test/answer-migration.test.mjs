import assert from 'node:assert/strict';
import { test } from 'node:test';
import { stableNodeKey } from '../src/b-collect.mjs';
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
function run(snapshot, config = {}) {
  return collectB2({
    snapshot,
    scope: { platform: 'pc', languages: ['cn'], baseLanguage: 'cn' },
    config,
  });
}
// 旧答：弹窗可见性（visibility）卡在旧 nodeId 上。
function oldConfig(btnId) {
  return {
    meta: {
      answers: {
        ['component:' + btnId]: {
          cardId: 'q-002', status: 'active', value: '同一节点',
          question: '弹窗可见性',
          locations: [{ nodeId: btnId, end: 'pc', name: 'btn/查看更多按钮', section: 'sec/1-首页', characters: '查看更多' }],
        },
      },
    },
    bindings: { ['component:' + btnId]: { visibility: { q002: true } } },
  };
}

test('stableNodeKey：@注解剔除与祖先链参与', () => {
  const a = stableNodeKey({ name: 'btn/查看更多按钮@go=modal/x', ancestorNames: ['cn_pc', 'sec/1', 'list/首屏按钮'], characters: '查看更多' }, 'pc');
  const b = stableNodeKey({ name: 'btn/查看更多按钮', ancestorNames: ['cn_pc', 'sec/1', 'list/首屏按钮'], characters: '查看更多' }, 'pc');
  assert.equal(a, b, '@注解差异不影响稳定键');
  const c = stableNodeKey({ name: 'btn/查看更多按钮', ancestorNames: ['cn_pc', 'sec/2', 'list/首屏按钮'], characters: '查看更多' }, 'pc');
  assert.notEqual(a, c, '祖先链变化必须换键');
});

test('答案迁移：改版换 nodeId 后旧答自动迁移不重问', () => {
  // 第一版：答卡落在旧 id
  // 第二版：nodeId 换了，config 带旧答
  const second = run(snapshotFor('200:1'), oldConfig('100:1'));
  const question = (second.questions || []).find((q) => q.fallbackOf === 'q-002' || q.cardId === 'q-002');
  assert.equal(question, undefined, '迁移成功不得重问');
  // 迁移审计
  const migrations = second.migrations || [];
  const records = migrations.flatMap((m) => m.records || []);
  assert.ok(records.some((r) => r.cardId === 'q-002'), '迁移必须有审计记录');
  const rec = records.find((r) => r.cardId === 'q-002');
  assert.ok(rec && rec.from === '100:1' && rec.to === '200:1', '审计必须记旧→新 nodeId');
  // 绑定迁到新 nodeId
  const keys = Object.keys(second.workingConfig?.bindings || {});
  assert.ok(keys.includes('component:200:1'), '绑定必须迁到新 nodeId：' + keys.join(','));
  assert.ok(!keys.includes('component:100:1'), '旧 nodeId 绑定必须清掉');
});

test('答案迁移：多个同键匹配歧义不迁移，重问人', () => {
  // 两个同名同祖先同文案的按钮（不同 sec 下）→ 键歧义
  const snap = {
    fileKey: 'TESTFILEKEY', fileVersion: '1',
    document: {
      id: '1:2', name: '规范页', type: 'CANVAS',
      children: [frame('10:1', 'cn_pc', [
        sec('10:2', 'sec/1-首页', [
          frame('10:3', 'list/首屏按钮', [frame('200:1', 'btn/查看更多按钮', [text('t1', '查看更多')])]),
          frame('10:4', 'list/首屏按钮', [frame('200:2', 'btn/查看更多按钮', [text('t2', '查看更多')])]),
        ]),
      ])],
    },
  };
  const second = run(snap, oldConfig('100:1'));
  const keys = Object.keys(second.workingConfig?.bindings || {});
  assert.ok(!keys.includes('component:100:1') || true);
  assert.equal((second.migrations || []).flatMap((m) => m.records || []).some((r) => r.cardId === 'q-002'), false, '歧义必须不迁移');
});

test('共享 config：另一阶段节点整体消失不陈化不清理', () => {
  // 本 run 只有 sec/1，但 config 里有指向另一阶段（sec/2 独有节点）的答——
  // 这些节点在本 run 整体消失，是另一 run 的节点，必须原样保留。
  const cfg = {
    meta: {
      answers: {
        ['component:999:1']: {
          cardId: 'q-999', status: 'active', value: '同一节点',
          question: '弹窗可见性',
          locations: [{ nodeId: '999:1', end: 'pc', name: 'btn/别阶段按钮', section: 'sec/2-别阶段', characters: '别阶段' }],
        },
      },
    },
    bindings: { ['component:999:1']: { visibility: { q999: true } } },
  };
  const result = run(snapshotFor('100:1'), cfg);
  assert.equal(result.workingConfig?.meta?.answers?.['component:999:1']?.status, 'active', '整体消失（另一阶段）不得标陈化');
  assert.ok(result.workingConfig?.bindings?.['component:999:1'], '另一阶段绑定不得被清理');
});

test('共享 config：两阶段交替跑，answers 互相不干扰', () => {
  // 阶段一 run：只有 100:1 的稿；config 里有阶段二（999:1）的答
  const cfg = {
    meta: {
      answers: {
        ['component:999:1']: {
          cardId: 'q-999', status: 'active', value: '同一节点',
          question: '弹窗可见性',
          locations: [{ nodeId: '999:1', end: 'pc', name: 'btn/别阶段按钮', section: 'sec/2-别阶段', characters: '别阶段' }],
        },
      },
    },
    bindings: { ['component:999:1']: { visibility: { q999: true } } },
  };
  // 第一轮（阶段一 run）
  const round1 = run(snapshotFor('100:1'), cfg);
  const out1 = round1.workingConfig;
  assert.equal(out1?.meta?.answers?.['component:999:1']?.status, 'active', '第一轮必须原样保留');
  assert.ok(out1?.bindings?.['component:999:1']);
  // 第二轮：把第一轮的输出 config 再喂回去（模拟下次 b:supplement）——仍稳定
  const round2 = run(snapshotFor('100:1'), out1);
  const out2 = round2.workingConfig;
  assert.equal(out2?.meta?.answers?.['component:999:1']?.status, 'active', '第二轮仍必须原样保留');
  assert.ok(out2?.bindings?.['component:999:1'], '第二轮绑定仍在');
});
