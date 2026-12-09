import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pairEnds } from '../src/same-modules.mjs';
import { collectB2 } from '../src/b-collect.mjs';
import { applyAnswers } from '../src/apply-answers.mjs';

function page(end, sections = []) {
  const pageId = `${end}-page`;
  const nodes = [];
  sections.forEach(({ number, modules = [] }, index) => {
    const id = `${end}-section-${index}`;
    nodes.push({
      id, type: 'FRAME', status: 'determined', role: 'sec',
      label: `${number}-内容`, parentId: pageId,
    });
    for (const module of modules) {
      nodes.push({ type: 'FRAME', status: 'determined', role: 'grp', parentId: id, ...module });
    }
  });
  return { page: { id: pageId }, nodes };
}

const btn = (id, label, params) => ({ id, label, role: 'btn', params });

test('pairing singleEnd：不带参数的关键词命中带动作参数的模块名', () => {
  const pc = page('pc', [{ number: 1, modules: [
    btn('pc-nav', '顶部导航按钮', { sec: '2' }),
  ] }]);
  const mobile = page('mobile', [{ number: 1, modules: [] }]);
  const result = pairEnds({
    platform: 'pc+mobile', pc, mobile,
    pairingConfig: { singleEnd: ['btn/顶部导航按钮'] },
  });
  assert.deepEqual(result.unmatchedDual, []);
  assert.ok(result.trueSingleEnd.some((row) => row.id === 'pc-nav'), JSON.stringify(result));
});

test('pairing singleEnd：不带参数的关键词不误伤同名的其他参数模块', () => {
  const pc = page('pc', [{ number: 1, modules: [
    btn('pc-nav', '顶部导航按钮', { sec: '2' }),
  ] }]);
  const mobile = page('mobile', [{ number: 1, modules: [] }]);
  const result = pairEnds({
    platform: 'pc+mobile', pc, mobile,
    pairingConfig: { singleEnd: ['btn/其他按钮'] },
  });
  assert.ok(result.unmatchedDual.some((row) => row.id === 'pc-nav'), JSON.stringify(result));
});

test('pairing allowRepeatedRoles：支持写模块名 btn/社媒按钮，带参数的重复实例放行', () => {
  const pc = page('pc', [{ number: 1, modules: [
    btn('pc-social-a', '社媒按钮', { sec: '3' }),
    btn('pc-social-b', '社媒按钮', { sec: '3' }),
  ] }]);
  const mobile = page('mobile', [{ number: 1, modules: [] }]);
  const result = pairEnds({
    platform: 'pc+mobile', pc, mobile,
    pairingConfig: { allowRepeatedRoles: ['btn/社媒按钮'] },
  });
  assert.deepEqual(result.ambiguous, [], JSON.stringify(result.ambiguous));
  assert.deepEqual(
    result.trueSingleEnd.filter((row) => row.end === 'pc-only').map((row) => row.id).sort(),
    ['pc-social-a', 'pc-social-b'],
  );
});

test('pairing allowRepeatedRoles：模块名条目不影响其他角色，纯角色条目仍生效', () => {
  const pc = page('pc', [{ number: 1, modules: [
    btn('pc-social-a', '社媒按钮', { sec: '3' }),
    btn('pc-social-b', '社媒按钮', { sec: '3' }),
  ] }]);
  const mobile = page('mobile', [{ number: 1, modules: [] }]);
  // 只声明其他模块名：社媒按钮仍是歧义
  const denied = pairEnds({
    platform: 'pc+mobile', pc, mobile,
    pairingConfig: { allowRepeatedRoles: ['btn/其他按钮'] },
  });
  assert.ok(denied.ambiguous.some((row) => row.reason === 'duplicate-module'), JSON.stringify(denied));
  // 纯角色条目 btn 依旧放行
  const byRole = pairEnds({
    platform: 'pc+mobile', pc, mobile,
    pairingConfig: { allowRepeatedRoles: ['btn'] },
  });
  assert.deepEqual(byRole.ambiguous, []);
});

test('applyAnswers 轮播：locations 带 nodeId 时绑定 node:<nodeId>，不用 component 引用', () => {
  const card = {
    id: 'q1',
    type: 'carousel',
    fingerprint: 'fp-carousel',
    componentKey: 'component:comp-sw',
    object: 'switch/轮播',
    locations: [{ end: 'pc', section: 1, nodeId: '10:9', componentId: 'comp-sw', name: 'switch/轮播', ref: 'component:comp-sw' }],
  };
  const next = applyAnswers({
    config: {},
    questions: [card],
    answers: { answers: [{ id: 'q1', fingerprint: 'fp-carousel', value: { kind: 'cards', list: 'list/条目', perPage: 3 } }] },
  });
  assert.equal(next.bindings['node:10:9']?.pagination?.kind, 'cards', JSON.stringify(next.bindings));
  assert.equal(next.bindings['component:comp-sw'], undefined, JSON.stringify(next.bindings));
  assert.equal(Object.keys(next.bindings).length, 1);
});

test('applyAnswers 轮播：两个同组件实例各自按 nodeId 绑定，不互相覆盖', () => {
  const locations = ['10:9', '10:20'].map((nodeId) => ({
    end: 'pc', section: 1, nodeId, componentId: 'comp-sw', name: 'switch/轮播', ref: 'component:comp-sw',
  }));
  const cards = locations.map((loc, index) => ({
    id: `q${index + 1}`,
    type: 'carousel',
    fingerprint: `fp-${loc.nodeId}`,
    componentKey: `component:comp-sw#${loc.nodeId}`,
    object: 'switch/轮播',
    locations: [loc],
  }));
  const next = applyAnswers({
    config: {},
    questions: cards,
    answers: { answers: [
      { id: 'q1', fingerprint: 'fp-10:9', value: { kind: 'cards', list: 'list/条目', perPage: 3 } },
      { id: 'q2', fingerprint: 'fp-10:20', value: { kind: 'panels', panels: ['grp/面板A', 'grp/面板B'] } },
    ] },
  });
  assert.equal(next.bindings['node:10:9']?.pagination?.kind, 'cards', JSON.stringify(next.bindings));
  assert.equal(next.bindings['node:10:9']?.pagination?.perPage, 3);
  assert.equal(next.bindings['node:10:20']?.pagination?.kind, 'panels', JSON.stringify(next.bindings));
});

function box(x, y, w, h) {
  return { x, y, width: w, height: h };
}

function frame(id, name, children = [], extra = {}) {
  const { absoluteBoundingBox, ...rest } = extra;
  return {
    id, name, type: 'FRAME',
    absoluteBoundingBox: absoluteBoundingBox || box(0, 0, 400, 300),
    children, ...rest,
  };
}

function clickSnapshot() {
  return {
    fileKey: 'TESTFILEKEY',
    fileVersion: '4242',
    document: {
      id: '1:2',
      name: '规范页',
      type: 'CANVAS',
      children: [frame('10:1', 'cn_pc', [
        frame('10:2', 'sec/1-首页', [
          frame('10:3', 'title/标题'),
          frame('10:4', 'btn/领取'),
        ], { absoluteBoundingBox: box(0, 0, 1920, 1080) }),
      ], { absoluteBoundingBox: box(0, 0, 1920, 1080) })],
    },
  };
}

test('collectB2：按钮卡已覆盖的节点不重复报 ACTION_MISSING', () => {
  const scope = { platform: 'pc', languages: ['cn'], baseLanguage: 'cn' };
  const result = collectB2({
    snapshot: clickSnapshot(), scope, config: {},
    fontDiscovery: { directories: [] },
  });
  const cards = result.questions.filter((row) => row.type === 'button-action');
  assert.ok(cards.length > 0, '没动作的 btn 必须出按钮卡');
  assert.ok(cards.some((card) => (card.locations || []).some((loc) => loc.nodeId === '10:4')),
    JSON.stringify(cards.map((card) => card.locations)));
  const redundant = (result.problems || []).filter((item) => item.code === 'ACTION_MISSING' && item.nodeId === '10:4');
  assert.deepEqual(redundant, [], JSON.stringify(result.problems.filter((item) => item.code === 'ACTION_MISSING')));
});
