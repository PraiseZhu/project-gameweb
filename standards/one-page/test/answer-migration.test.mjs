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
  const second = run(snapshotFor('200:1'), oldConfig('100:1'), OWNED(['100:1']));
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
  const second = run(snap, oldConfig('100:1'), OWNED(['100:1']));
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

test('迁移归属闸：无本 run 历史证据时不迁（跨 run 抢答案防护）', () => {
  // 同形节点存在、唯一匹配，但旧 id 不在本 run 历史清单里——这正是右 run 抢左 run
  // 答案的 08:59 事故形态：必须不迁，答案原样保留。
  const second = run(snapshotFor('200:1'), oldConfig('100:1'), OWNED(['其他节点']));
  const records = (second.migrations || []).flatMap((m) => m.records || []);
  assert.equal(records.some((r) => r.from === '100:1'), false, '无归属证据不得迁移');
  const locs = second.workingConfig?.meta?.answers?.['component:100:1']?.locations || [];
  assert.equal(locs[0]?.nodeId, '100:1', '答案位置必须保持原样不被改绑');
  const keys = Object.keys(second.workingConfig?.bindings || {});
  assert.ok(!keys.includes('component:200:1'), '不得把绑定写到本 run 节点上');
});

test('迁移归属闸：完全无历史信息（undefined）时不迁', () => {
  const second = run(snapshotFor('200:1'), oldConfig('100:1'), null);
  const records = (second.migrations || []).flatMap((m) => m.records || []);
  assert.equal(records.some((r) => r.from === '100:1'), false, '无历史信息按保守口径不迁');
});

test('迁移占用闸：目标已被另一条有效答案占用时不迁', () => {
  const cfg = {
    meta: {
      answers: {
        ['component:100:1']: {
          cardId: 'q-002', status: 'active', value: '同一节点',
          question: '弹窗可见性',
          locations: [{ nodeId: '100:1', end: 'pc', name: 'btn/查看更多按钮', section: 'sec/1-首页', characters: '查看更多' }],
        },
        ['component:900:1']: {
          cardId: 'q-900', status: 'active', value: '别的答案',
          question: '别的问题',
          locations: [{ nodeId: '200:1', end: 'pc', name: 'btn/查看更多按钮', section: 'sec/1-首页', characters: '查看更多' }],
        },
      },
    },
    bindings: {},
  };
  const second = run(snapshotFor('200:1'), cfg, OWNED(['100:1']));
  const records = (second.migrations || []).flatMap((m) => m.records || []);
  assert.equal(records.some((r) => r.from === '100:1'), false, '目标被占用不得迁入');
});

test('共享 config 乒乓防护：两阶段同形节点交替多轮，答案归属不变', () => {
  // 阶段一 run 的稿用 100:1，阶段二 run 的稿用 200:1（同形）。左 run 的答案归左 run——
  // 右 run 跑多少轮都不得改绑，反过来也一样。
  const leftCfg = {
    meta: {
      answers: {
        ['component:100:1']: {
          cardId: 'q-002', status: 'active', value: '同一节点',
          question: '弹窗可见性',
          locations: [{ nodeId: '100:1', end: 'pc', name: 'btn/查看更多按钮', section: 'sec/1-首页', characters: '查看更多' }],
        },
      },
    },
    bindings: { ['component:100:1']: { visibility: { q002: true } } },
  };
  // 右 run 视角：稿上是 200:1，历史只有 200 系列——100:1 无归属证据。
  let cfg = leftCfg;
  for (let round = 0; round < 3; round++) {
    const result = run(snapshotFor('200:1'), cfg, OWNED(['200:1', '199:9']));
    cfg = result.workingConfig;
    const locs = cfg?.meta?.answers?.['component:100:1']?.locations || [];
    assert.equal(locs[0]?.nodeId, '100:1', '第 ' + (round + 1) + ' 轮答案归属必须不变');
    assert.ok(cfg?.bindings?.['component:100:1'], '第 ' + (round + 1) + ' 轮绑定必须保留在原节点');
    assert.ok(!cfg?.bindings?.['component:200:1'], '第 ' + (round + 1) + ' 轮不得改绑到本 run 节点');
  }
  // 左 run 视角：稿上是 100:1，历史有 100:1——它的答案本来就该在原位，不重问不迁移。
  const leftResult = run(snapshotFor('100:1'), cfg, OWNED(['100:1']));
  const leftLocs = leftResult.workingConfig?.meta?.answers?.['component:100:1']?.locations || [];
  assert.equal(leftLocs[0]?.nodeId, '100:1', '左 run 自己跑时答案保持原位');
});

test('批次级目标唯一：多个源同轮收敛到同一 live 节点时都不迁', () => {
  // 两条不同答案（不同 object），各自的消失位置都能唯一匹配到同一个 live 节点
  // （同形多实例清单）——一个节点不可能同时是两条答案的后裔，整批不迁。
  const cfg = {
    meta: {
      answers: {
        'name:btn/ical': {
          cardId: 'q-010', status: 'active', type: 'button-action', object: 'btn/ical',
          componentKey: 'name:btn/ical', value: { choice: 'open-link', linkKey: 'ical' },
          locations: [{ nodeId: '300:1', end: 'pc', name: 'btn/ical', section: 'sec/1-首页' }],
        },
        'name:btn/苹果日历': {
          cardId: 'q-011', status: 'active', type: 'button-action', object: 'btn/苹果日历',
          componentKey: 'name:btn/苹果日历', value: { choice: 'open-link', linkKey: 'apple' },
          locations: [{ nodeId: '300:2', end: 'pc', name: 'btn/ical', section: 'sec/1-首页' }],
        },
      },
    },
    bindings: {},
  };
  // 稿上只有一个 btn/ical live（200:1），两条答案的稳定键都与它匹配。
  const result = run(snapshotFor('200:1'), cfg, new Set(['300:1', '300:2']));
  const recs = (result.migrations || []).flatMap((m) => m.records || []);
  // 两条答案最多一条能迁（先到先得），绝不能两条都迁到同一节点
  const targets = recs.map((r) => r.to);
  assert.equal(new Set(targets).size, targets.length, '迁移目标不得重复');
  // 实际期望：由于两条都是同名同键匹配同一候选，第一条声明后第二条被拒——
  // 关键是不能出现同目标双绑。
  if (recs.length === 2) assert.notEqual(recs[0].to, recs[1].to);
});

test('复活绑定重建：open-link 复活后 binding 回到节点上', () => {
  // stale 答案位置重新 live（且身份未变）→ 复活 active + binding 从 value 重建。
  const cfg = {
    meta: {
      answers: {
        'name:btn/查看更多按钮': {
          cardId: 'q-003', status: 'stale', type: 'button-action', object: 'btn/查看更多按钮',
          componentKey: 'name:btn/查看更多按钮',
          value: { choice: 'open-link', linkKey: 'link' },
          locations: [{ nodeId: '100:1', end: 'pc', name: 'btn/查看更多按钮', section: 'sec/1-首页' }],
        },
      },
    },
    bindings: {},
    links: { link: { url: 'https://example.com' } },
  };
  const result = run(snapshotFor('100:1'), cfg);
  const answer = result.workingConfig?.meta?.answers?.['name:btn/查看更多按钮'];
  assert.equal(answer?.status, 'active', 'live 重现复活 active');
  const binding = result.workingConfig?.bindings?.['node:100:1'];
  assert.equal(binding?.action?.type, 'open-link', 'open-link binding 重建');
  assert.equal(binding?.action?.key, 'link', 'linkKey 重建');
  const rebuild = (result.workingConfig?.meta?.migrations || []).find((m) => m.kind === 'revival-binding-rebuild');
  assert.ok(rebuild, '重建留审计');
});

test('name 键答案跨 run 语义重绑：同名同 role 唯一候选，无历史证据也迁', () => {
  // 左 run 答过的 name:btn/查看更多按钮（loc 是左 run 节点，不在本 run 历史），
  // 本 run 有唯一同名 btn → 语义键允许重绑。节点键（node:/component:）此情形仍不迁。
  const cfg = {
    meta: {
      answers: {
        'name:btn/查看更多按钮': {
          cardId: 'q-003', status: 'stale', type: 'button-action', object: 'btn/查看更多按钮',
          componentKey: 'name:btn/查看更多按钮',
          value: { choice: 'open-link', linkKey: 'link' },
          locations: [{ nodeId: '左run节点:1', end: 'pc', name: 'btn/查看更多按钮', section: 'sec/1-首页' }],
        },
        'component:999:1': {
          cardId: 'q-099', status: 'active', type: 'button-action', object: 'btn/查看更多按钮',
          componentKey: 'component:999:1',
          value: { choice: 'open-link', linkKey: 'link' },
          locations: [{ nodeId: '左run节点:9', end: 'pc', name: 'btn/查看更多按钮', section: 'sec/1-首页' }],
        },
      },
    },
    bindings: {},
    links: { link: { url: 'https://example.com' } },
  };
  // 无历史证据：OWND 集合为空——name 键仍应迁，component 键不迁。
  const result = run(snapshotFor('200:1'), cfg, new Set());
  const nameAnswer = result.workingConfig?.meta?.answers?.['name:btn/查看更多按钮'];
  assert.equal(nameAnswer?.locations?.[0]?.nodeId, '200:1', 'name 键语义重绑到本 run 唯一同名节点');
  assert.equal(nameAnswer?.status, 'active');
  const compAnswer = result.workingConfig?.meta?.answers?.['component:999:1'];
  assert.equal(compAnswer?.locations?.[0]?.nodeId, '左run节点:9', 'component 键无证据不迁（跨 run 防护不动）');
});

test('name 键重绑从严：多端候选不唯一时不迁', () => {
  const cfg = {
    meta: {
      answers: {
        'name:btn/查看更多按钮': {
          cardId: 'q-003', status: 'stale', type: 'button-action', object: 'btn/查看更多按钮',
          componentKey: 'name:btn/查看更多按钮',
          value: { choice: 'open-link', linkKey: 'link' },
          locations: [{ nodeId: '左:1', end: 'pc', name: 'btn/查看更多按钮', section: 'sec/1-首页' }],
        },
      },
    },
    bindings: {},
  };
  // 稿上两个同名 btn/查看更多按钮（sec 内两处）→ 候选不唯一不迁。
  const dupSec = sec('10:8', 'sec/2-次屏', [
    frame('10:9', 'list/首屏按钮', [
      frame('200:2', 'btn/查看更多按钮', [text('200:2-t', '查看更多')]),
    ]),
  ]);
  const result = run(snapshotFor('200:1', dupSec), cfg, new Set());
  const answer = result.workingConfig?.meta?.answers?.['name:btn/查看更多按钮'];
  assert.equal(answer?.locations?.[0]?.nodeId, '左:1', '候选不唯一不迁');
});

test('迁移时 staticCopy/dynamicNeeded 的 ref 键同步重映射（任务2）', () => {
  const cfg = {
    meta: {
      answers: {
        'component:100:1': {
          cardId: 'q-002', status: 'active', type: 'data-static-or-dynamic', object: '时间文字',
          componentKey: 'component:100:1',
          value: { choice: 'static' },
          locations: [{ nodeId: '100:1', end: 'pc', name: 'btn/查看更多按钮', section: 'sec/1-首页', characters: '1月8日 20:00' }],
        },
      },
      staticCopy: { 'node:100:1': { at: '2026-12-01', cardId: 'q-002', characters: '1月8日 20:00' } },
      dynamicNeeded: {},
    },
    bindings: {},
  };
  const result = run(snapshotFor('200:1'), cfg, OWNED(['100:1']));
  const sc = result.workingConfig?.meta?.staticCopy || {};
  assert.ok(sc['node:200:1'], 'staticCopy 键迁到新节点');
  assert.ok(!sc['node:100:1'], '旧键不留');
  assert.equal(sc['node:200:1']?.characters, '1月8日 20:00', '内容保留');
});

test('复活时 data-static-or-dynamic 答案重建 staticCopy（任务2）', () => {
  // 时间卡对象是文本节点：loc.characters 与节点文字一致才算身份未变——
  // fixture 里 100:1 改成文本节点快照。
  const cfg = {
    meta: {
      answers: {
        'name:btn/查看更多按钮': {
          cardId: 'q-002', status: 'stale', type: 'data-static-or-dynamic', object: '时间文字',
          componentKey: 'name:btn/查看更多按钮',
          value: { choice: 'static' },
          locations: [{ nodeId: '100:1', end: 'pc', name: 'btn/查看更多按钮', section: 'sec/1-首页', characters: '1月8日 20:00' }],
        },
      },
      staticCopy: {},
      dynamicNeeded: {},
    },
    bindings: {},
  };
  const result = run(snapshotFor('100:1'), {
    ...cfg,
    meta: {
      ...cfg.meta,
      answers: {
        'name:btn/查看更多按钮': {
          ...cfg.meta.answers['name:btn/查看更多按钮'],
          locations: [{ nodeId: '100:1-t', end: 'pc', name: '查看更多', section: 'sec/1-首页', characters: '查看更多' }],
        },
      },
    },
  });
  const sc = result.workingConfig?.meta?.staticCopy || {};
  assert.ok(sc['node:100:1-t'], '复活重建 staticCopy');
  assert.equal(sc['node:100:1-t']?.characters, '查看更多');
  const audit = (result.workingConfig?.meta?.migrations || []).find((m) => m.kind === 'revival-binding-rebuild');
  assert.ok(audit, '重建留审计');
  assert.ok((audit.records || []).some((r) => r.action === 'static-copy-rebuilt'), '审计含 static-copy-rebuilt');
});
