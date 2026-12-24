import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildPage } from '../src/c-page-render.mjs';

// issue #316：C2 变体展开宿主在 page 作用域的镜像后代曾被 #245 覆盖核验误判为漏渲染。
// 全部使用合成通用 ID / 命名，不含任何真实业务信息。

const box = (x = 0, y = 0, w = 100, h = 100) => ({ x, y, w, h });
const white = { r: 1, g: 1, b: 1, a: 1 };
const solid = { fills: [{ type: 'SOLID', color: white }] };
const path = 'M0 0H20V10H0Z';
const vectorStyle = { fills: [{ type: 'SOLID', color: white }] };
const vectorNode = (id, parentId, ancestorIds, extra = {}) => ({
  id, name: 'shape-' + id, type: 'VECTOR', scope: 'page', status: 'skipped', why: 'art-fragment',
  parentId, ancestorIds, box: box(0, 0, 20, 10), parentBox: box(0, 0,20, 10), pageBox: box(0, 0, 20, 10),
  localSize: box(0, 0, 20, 10), fillGeometry: [{ path, windingRule: 'NONZERO' }], style: vectorStyle, ...extra,
});

function screen() {
  const b = box(0, 0, 750, 1600);
  return {
    id: 'sec-1', scope: 'page', type: 'FRAME', role: 'sec', label: '1', name: 'sec/1', status: 'determined',
    parentId: null, ancestorIds: [], box: b, parentBox: b, pageBox: b,
  };
}

function componentSet(setId, values, childFactory = () => []) {
  const scope = 'component-set:' + setId;
  const variants = values.map((value, index) => {
    const id = 'var-' + setId + '-' + value;
    const root = {
      id, scope, type: 'COMPONENT', name: 'State=' + value, parentId: setId, ancestorIds: [setId],
      status: 'unknown', box: box(index * 120, 0, 100, 100), parentBox: box(0, 0, 100, 100), pageBox: box(0, 0, 100, 100),
      componentProperties: { State: value },
    };
    const children = childFactory(value, id, scope, root).map((child) => ({
      scope, parentId: id, ancestorIds: [setId, id], ...child,
    }));
    return { id, name: root.name, scope, nodes: [root, ...children] };
  });
  return {
    id: setId, type: 'COMPONENT_SET', name: 'set/' + setId, box: box(0, 0, 100, 100),
    variants,
    componentPropertyDefinitions: { State: { type: 'VARIANT', variantOptions: values } },
    nodes: variants.flatMap((variant) => variant.nodes),
  };
}

function build(nodes, componentSets = [], relations = [], assets = []) {
  const inventory = { nodes, attachments: { componentSets }, relations, fonts: { resources: {} } };
  return buildPage({
    baseLanguage: 'cn', ends: ['mobile'], manifest: { fonts: [], assets }, pairing: {},
    inventories: { mobile: inventory },
  });
}

const htmlManifest = (page) => JSON.parse(page.files['cn.html']
  .match(/<template id="onepage-vector-manifest">([\s\S]*?)<\/template>/)[1]);

test('#316 场景1：switch 走 variantPanels 展开时 page 镜像后代不再误报，变体根内部节点确实渲染', () => {
  const base = screen();
  const host = {
    id: 'sw-1', scope: 'page', type: 'INSTANCE', role: 'switch', name: 'switch/one', status: 'determined',
    parentId: 'sec-1', ancestorIds: ['sec-1'], box: box(0, 0, 200, 200), parentBox: box(0, 0, 200, 200),
    pageBox: box(0, 0, 200, 200),
    pagination: {
      kind: 'panels',
      panels: [
        { id: 'var-cs-1-a', scope: 'component-set:cs-1' },
        { id: 'var-cs-1-b', scope: 'component-set:cs-1' },
      ],
    },
  };
  const list = {
    id: 'list-1', scope: 'page', type: 'FRAME', role: 'list', name: 'list/one', status: 'determined',
    parentId: 'sw-1', ancestorIds: ['sec-1', 'sw-1'], box: box(0, 0, 200, 100), parentBox: box(0, 0, 200, 100),
    pageBox: box(0, 0, 200, 100),
  };
  const ind = {
    id: 'ind-1', scope: 'page', type: 'FRAME', role: 'ind', name: 'ind/one', status: 'determined',
    parentId: 'list-1', ancestorIds: ['sec-1', 'sw-1', 'list-1'], box: box(0, 0, 100, 20), parentBox: box(0, 0, 100, 20),
    pageBox: box(0, 0, 100, 20),
  };
  const mirrorImage = vectorNode('rect-img', 'ind-1', ['sec-1', 'sw-1', 'list-1', 'ind-1'], {
    type: 'RECTANGLE', name: 'rect-image', fillGeometry: [],
    style: { fills: [{ type: 'IMAGE', imageRef: 'image-ref', color: white }] },
  });
  const mirrorStroke = {
    id: 'rect-stroke', name: 'rect-stroke', type: 'RECTANGLE', scope: 'page', status: 'skipped', why: 'art-fragment',
    parentId: 'ind-1', ancestorIds: ['sec-1', 'sw-1', 'list-1', 'ind-1'],
    box: box(0, 0, 20, 20), parentBox: box(0, 0, 20, 20), pageBox: box(0, 0, 20, 20),
    style: { fills: [{ type: 'SOLID', color: white }], strokeWeight: 2, strokeColor: white },
  };
  const cs = componentSet('cs-1', ['a', 'b'], (value, rootId) => [
    vectorNode('cs-shape-' + value, rootId, ['cs-1', rootId], { scope: 'component-set:cs-1' }),
  ]);
  const assets = [{ end: 'mobile', nodeId: 'rect-img', path: 'assets/rect-img.webp', box: box(0, 0, 20, 10), width: 20, height: 10 }];
  const built = build([base, host, list, ind, mirrorImage, mirrorStroke], [cs], [], assets);
  const rows = built.trace.nodes.filter((row) => row.end === 'mobile');
  for (const value of ['a', 'b']) {
    const id = 'cs-shape-' + value;
    assert.ok(rows.some((row) => row.nodeId === id && row.scope === 'component-set:cs-1' && row.shapeArt), id + ' 已渲染进 trace');
    assert.ok(built.files['cn.html'].includes('data-vector-node="' + id + '"'), id + ' 已进入 HTML');
  }
  const manifestIds = htmlManifest(built).map((row) => row.nodeId);
  assert.ok(!manifestIds.includes('rect-img') && !manifestIds.includes('rect-stroke'), '未渲染的 page 镜像节点不进入矢量清单');
});

test('#316 场景2：dropmenu 走 isVariantSwapped 展开时 page 镜像 VECTOR 不再误报，off/on 变体内部 VECTOR 确实渲染', () => {
  const base = screen();
  const dm = {
    id: 'dm-1', scope: 'page', type: 'INSTANCE', role: 'dropmenu', name: 'dropmenu/one', status: 'determined',
    parentId: 'sec-1', ancestorIds: ['sec-1'], box: box(0, 0, 160, 40), parentBox: box(0, 0, 160, 40),
    pageBox: box(0, 0, 160, 40),
  };
  const mirror = vectorNode('mirror-vec', 'dm-1', ['sec-1', 'dm-1'], { name: 'mirror-vector' });
  const cs = componentSet('cs-dm', ['off', 'on'], (value, rootId) => [
    vectorNode('dm-vec-' + value, rootId, ['cs-dm', rootId], { scope: 'component-set:cs-dm' }),
  ]);
  const relations = [{
    kind: 'instance-uses-variant', status: 'determined',
    from: { id: 'dm-1', scope: 'page' },
    to: { id: 'var-cs-dm-off', scope: 'component-set:cs-dm', componentSetId: 'cs-dm' },
  }];
  const built = build([base, dm, mirror], [cs], relations);
  const rows = built.trace.nodes.filter((row) => row.end === 'mobile');
  for (const value of ['off', 'on']) {
    const id = 'dm-vec-' + value;
    assert.ok(rows.some((row) => row.nodeId === id && row.scope === 'component-set:cs-dm' && row.shapeArt), id + ' 已渲染进 trace');
    assert.ok(built.files['cn.html'].includes('data-vector-node="' + id + '"'), id + ' 已进入 HTML');
  }
  const manifestIds = htmlManifest(built).map((row) => row.nodeId);
  assert.ok(!manifestIds.includes('mirror-vec'), 'page 镜像 VECTOR 不进入矢量清单');
});

test('#316 场景3：未走变体展开的普通 page 节点漏渲染仍然抛出 C2 覆盖核验失败', () => {
  const base = screen();
  const skippedHost = {
    id: 'host-skip', scope: 'page', type: 'INSTANCE', role: 'btn', name: 'btn/skip', status: 'skipped', why: 'art-fragment',
    parentId: 'sec-1', ancestorIds: ['sec-1'], box: box(0, 0, 80, 40), parentBox: box(0, 0, 80, 40), pageBox: box(0, 0, 80, 40),
  };
  const missed = {
    id: 'miss-frame', name: 'miss-frame', type: 'FRAME', scope: 'page', status: 'skipped', why: 'art-fragment',
    parentId: 'host-skip', ancestorIds: ['sec-1', 'host-skip'], box: box(0, 0, 30, 30), parentBox: box(0, 0, 30, 30),
    pageBox: box(0, 0, 30, 30), style: solid,
  };
  assert.throws(() => build([base, skippedHost, missed]), /C2 覆盖核验失败[^]*miss-frame/);
});

test('#316 场景4：variantPanels 保留的 page 作用域 tab 子树内漏渲染仍抛出 C2 覆盖核验失败', () => {
  const base = screen();
  const host = {
    id: 'sw-keep', scope: 'page', type: 'INSTANCE', role: 'switch', name: 'switch/keep', status: 'determined',
    parentId: 'sec-1', ancestorIds: ['sec-1'], box: box(0, 0, 200, 200), parentBox: box(0, 0, 200, 200),
    pageBox: box(0, 0, 200, 200),
    pagination: {
      kind: 'panels',
      panels: [{ id: 'var-cs-keep-a', scope: 'component-set:cs-keep' }],
    },
  };
  const tab = {
    id: 'tab-keep', scope: 'page', type: 'INSTANCE', role: 'tab', name: 'tab/keep', status: 'determined',
    parentId: 'sw-keep', ancestorIds: ['sec-1', 'sw-keep'], box: box(0, 0, 100, 30), parentBox: box(0, 0, 100, 30),
    pageBox: box(0, 0, 100, 30),
  };
  const skippedHost = {
    id: 'tab-host-skip', scope: 'page', type: 'INSTANCE', role: 'btn', name: 'btn/tab-skip', status: 'skipped', why: 'art-fragment',
    parentId: 'tab-keep', ancestorIds: ['sec-1', 'sw-keep', 'tab-keep'], box: box(0, 0, 80, 30),
    parentBox: box(0, 0, 80, 30), pageBox: box(0, 0, 80, 30),
  };
  const missed = {
    id: 'tab-miss', name: 'tab-miss', type: 'FRAME', scope: 'page', status: 'skipped', why: 'art-fragment',
    parentId: 'tab-host-skip', ancestorIds: ['sec-1', 'sw-keep', 'tab-keep', 'tab-host-skip'],
    box: box(0, 0, 20, 20), parentBox: box(0, 0, 20, 20), pageBox: box(0, 0, 20, 20), style: solid,
  };
  const cs = componentSet('cs-keep', ['a']);
  assert.throws(() => build([base, host, tab, skippedHost, missed], [cs]), /C2 覆盖核验失败[^]*tab-miss/);
});

test('#316 场景5：已展开 component-set 变体内部真实漏画仍被抓住，未展开组件集不误报', () => {
  const base = screen();
  const host = {
    id: 'sw-miss', scope: 'page', type: 'INSTANCE', role: 'switch', name: 'switch/miss', status: 'determined',
    parentId: 'sec-1', ancestorIds: ['sec-1'], box: box(0, 0, 200, 200), parentBox: box(0, 0, 200, 200),
    pageBox: box(0, 0, 200, 200),
    pagination: { kind: 'panels', panels: [{ id: 'var-cs-used-a', scope: 'component-set:cs-used' }] },
  };
  const used = componentSet('cs-used', ['a'], (value, rootId) => {
    const wrapper = {
      id: 'used-skip-host', name: 'btn/used', type: 'INSTANCE', role: 'btn', status: 'skipped', why: 'art-fragment',
      box: box(0, 0, 80, 40), parentBox: box(0, 0, 80, 40), pageBox: box(0, 0, 80, 40),
    };
    const missed = {
      id: 'used-miss-frame', name: 'used-miss-frame', type: 'FRAME', status: 'skipped', why: 'art-fragment',
      parentId: 'used-skip-host', box: box(0, 0, 30, 30), parentBox: box(0, 0, 30, 30), pageBox: box(0, 0, 30, 30),
      style: solid,
    };
    return [wrapper, { ...missed, scope: 'component-set:cs-used', parentId: 'used-skip-host', ancestorIds: ['cs-used', rootId, 'used-skip-host'] }];
  });
  // 修正 wrapper 自身作用域与祖先链，使其位于已展开变体根下。
  const usedVariant = used.variants[0];
  const wrapper = usedVariant.nodes.find((node) => node.id === 'used-skip-host');
  wrapper.parentId = 'var-cs-used-a';
  wrapper.ancestorIds = ['cs-used', 'var-cs-used-a'];
  // 组件集根自身带 role 且配置整集 asset 时，不得豁免变体内部漏画的无名原语。
  used.nodes.push({
    id: 'cs-used', name: 'set/cs-used', type: 'COMPONENT_SET', role: 'btn', scope: 'component-set:cs-used',
    parentId: null, ancestorIds: [], status: 'unknown', box: box(0, 0, 100, 100),
    parentBox: box(0, 0, 100, 100), pageBox: box(0, 0, 100, 100), style: solid,
  });
  const assets = [{ end: 'mobile', nodeId: 'cs-used', path: 'assets/cs-used.webp', box: box(0, 0, 100, 100), width: 100, height: 100 }];
  const unused = componentSet('cs-unused', ['a'], () => [{
    id: 'unused-inner', name: 'unused-inner', type: 'FRAME', status: 'skipped', why: 'art-fragment',
    box: box(0, 0, 30, 30), parentBox: box(0, 0, 30, 30), pageBox: box(0, 0, 30, 30), style: solid,
  }]);
  let error = null;
  try { build([base, host], [used, unused], [], assets); } catch (caught) { error = caught; }
  assert.ok(error, '已展开变体内部漏画必须抛出');
  assert.match(error.message, /C2 覆盖核验失败/);
  assert.match(error.message, /used-miss-frame/);
  assert.doesNotMatch(error.message, /unused-inner/, '未展开组件集内部节点不误报');
  assert.doesNotThrow(() => build([base], [unused]), '仅存在未展开组件集定义时不报覆盖失败');
});

test('#316 附加：外语专属变体宿主的 page 镜像后代不参与基础语覆盖核验', () => {
  const base = screen();
  const host = {
    id: 'dm-foreign', scope: 'page', type: 'INSTANCE', role: 'dropmenu', name: 'dropmenu/foreign', status: 'determined',
    langs: ['en'], parentId: 'sec-1', ancestorIds: ['sec-1'], box: box(0, 0, 160, 40), parentBox: box(0, 0, 160, 40),
    pageBox: box(0, 0, 160, 40),
  };
  const mirror = vectorNode('foreign-mirror', 'dm-foreign', ['sec-1', 'dm-foreign'], { name: 'foreign-mirror' });
  const cs = componentSet('cs-foreign', ['off', 'on'], (value, rootId) => [
    vectorNode('foreign-vec-' + value, rootId, ['cs-foreign', rootId], { scope: 'component-set:cs-foreign' }),
  ]);
  const relations = [{
    kind: 'instance-uses-variant', status: 'determined',
    from: { id: 'dm-foreign', scope: 'page' },
    to: { id: 'var-cs-foreign-off', scope: 'component-set:cs-foreign', componentSetId: 'cs-foreign' },
  }];
  const built = build([base, host, mirror], [cs], relations);
  const manifestIds = htmlManifest(built).map((row) => row.nodeId);
  assert.ok(!manifestIds.includes('foreign-mirror'), '外语专属宿主不渲染，其镜像后代不进入矢量清单');
});

test('#316 场景7：已展开且进入 traced 的 component-set 矢量进入矢量清单，未渲染 page 镜像不在清单', () => {
  const base = screen();
  const host = {
    id: 'sw-vec', scope: 'page', type: 'INSTANCE', role: 'switch', name: 'switch/vec', status: 'determined',
    parentId: 'sec-1', ancestorIds: ['sec-1'], box: box(0, 0, 200, 200), parentBox: box(0, 0, 200, 200),
    pageBox: box(0, 0, 200, 200),
    pagination: {
      kind: 'panels',
      panels: [{ id: 'var-cs-vec-a', scope: 'component-set:cs-vec' }],
    },
  };
  const mirror = vectorNode('vec-mirror', 'sw-vec', ['sec-1', 'sw-vec'], { name: 'vec-mirror' });
  const cs = componentSet('cs-vec', ['a'], (value, rootId) => [
    vectorNode('cs-vec-shape-' + value, rootId, ['cs-vec', rootId], { scope: 'component-set:cs-vec' }),
  ]);
  const built = build([base, host, mirror], [cs]);
  const manifest = built.trace.vectorManifest ?? htmlManifest(built);
  const row = manifest.find((item) => item.nodeId === 'cs-vec-shape-a');
  assert.ok(row, '已展开变体矢量进入矢量清单，避免 HTML 有矢量但清单为空');
  assert.ok(row.domId && built.files['cn.html'].includes('id="' + row.domId + '"'), '清单 row 携带存在于生成 HTML 的有效 domId');
  assert.equal(row.output, 'inline-svg');
  assert.equal(row.nonempty, true);
  assert.ok(!manifest.some((item) => item.nodeId === 'vec-mirror'), '未渲染的 page 镜像节点不在矢量清单中');
});

test('#316 场景8：非 INSTANCE 的 switch 宿主走 variantPanels 展开时同口径登记，非 tab 镜像不误报且保留的 tab 子树漏画仍报错', () => {
  const base = screen();
  const host = {
    id: 'sw-frame', scope: 'page', type: 'FRAME', role: 'switch', name: 'switch/frame', status: 'determined',
    parentId: 'sec-1', ancestorIds: ['sec-1'], box: box(0, 0, 200, 200), parentBox: box(0, 0, 200, 200),
    pageBox: box(0, 0, 200, 200),
    pagination: { kind: 'panels', panels: [{ id: 'var-cs-frame-a', scope: 'component-set:cs-frame' }] },
  };
  const nonTabMiss = {
    id: 'frame-non-tab-miss', name: 'frame-non-tab-miss', type: 'FRAME', scope: 'page', status: 'skipped', why: 'art-fragment',
    parentId: 'sw-frame', ancestorIds: ['sec-1', 'sw-frame'], box: box(0, 0, 30, 30),
    parentBox: box(0, 0, 30, 30), pageBox: box(0, 0, 30, 30), style: solid,
  };
  const cs = componentSet('cs-frame', ['a']);
  assert.doesNotThrow(() => build([base, host, nonTabMiss], [cs]), '非 INSTANCE switch 宿主被跳过的非 tab 子节点不误报覆盖失败');
  const tab = {
    id: 'frame-tab', scope: 'page', type: 'INSTANCE', role: 'tab', name: 'tab/frame', status: 'determined',
    parentId: 'sw-frame', ancestorIds: ['sec-1', 'sw-frame'], box: box(0, 0, 100, 30),
    parentBox: box(0, 0, 100, 30), pageBox: box(0, 0, 100, 30),
  };
  const tabHostSkip = {
    id: 'frame-tab-host-skip', scope: 'page', type: 'INSTANCE', role: 'btn', name: 'btn/frame-tab-skip', status: 'skipped', why: 'art-fragment',
    parentId: 'frame-tab', ancestorIds: ['sec-1', 'sw-frame', 'frame-tab'], box: box(0, 0, 80, 30),
    parentBox: box(0, 0, 80, 30), pageBox: box(0, 0, 80, 30),
  };
  const tabMiss = {
    id: 'frame-tab-miss', name: 'frame-tab-miss', type: 'FRAME', scope: 'page', status: 'skipped', why: 'art-fragment',
    parentId: 'frame-tab-host-skip', ancestorIds: ['sec-1', 'sw-frame', 'frame-tab', 'frame-tab-host-skip'],
    box: box(0, 0, 20, 20), parentBox: box(0, 0, 20, 20), pageBox: box(0, 0, 20, 20), style: solid,
  };
  assert.throws(() => build([base, host, nonTabMiss, tab, tabHostSkip, tabMiss], [cs]), /C2 覆盖核验失败[^]*frame-tab-miss/);
});

test('#316 场景9：同一变体被 page 宿主与 modal 宿主先后复用时，矢量清单 modalId 与 traced 同源指向弹窗渲染', () => {
  const base = screen();
  const modal = {
    id: 'modal-top', scope: 'page', type: 'FRAME', role: 'modal', name: 'modal/top', label: 'top menu',
    status: 'determined', parentId: null, ancestorIds: [],
    box: box(0, 0, 300, 300), parentBox: box(0, 0, 300, 300), pageBox: box(0, 0, 300, 300),
  };
  const pageDm = {
    id: 'dm-page', scope: 'page', type: 'INSTANCE', role: 'dropmenu', name: 'dropmenu/page', label: 'page menu',
    status: 'determined', parentId: 'sec-1', ancestorIds: ['sec-1'],
    box: box(0, 0, 160, 40), parentBox: box(0, 0, 160, 40), pageBox: box(0, 0, 160, 40),
  };
  const modalDm = {
    id: 'dm-modal', scope: 'page', type: 'INSTANCE', role: 'dropmenu', name: 'dropmenu/modal', label: 'modal menu',
    status: 'determined', parentId: 'modal-top', ancestorIds: ['modal-top'],
    box: box(10, 10, 160, 40), parentBox: box(10, 10, 160, 40), pageBox: box(10, 10, 160, 40),
  };
  const cs = componentSet('cs-shared', ['off', 'on'], (value, rootId) => [
    vectorNode('shared-vec-' + value, rootId, ['cs-shared', rootId], { scope: 'component-set:cs-shared' }),
  ]);
  const relations = [
    { kind: 'instance-uses-variant', status: 'determined', from: { id: 'dm-page', scope: 'page' },
      to: { id: 'var-cs-shared-off', scope: 'component-set:cs-shared', componentSetId: 'cs-shared' } },
    { kind: 'instance-uses-variant', status: 'determined', from: { id: 'dm-modal', scope: 'page' },
      to: { id: 'var-cs-shared-off', scope: 'component-set:cs-shared', componentSetId: 'cs-shared' } },
  ];
  const built = build([base, modal, pageDm, modalDm], [cs], relations);
  const manifest = built.trace.vectorManifest ?? htmlManifest(built);
  const rows = built.trace.nodes.filter((row) => row.end === 'mobile' && row.scope === 'component-set:cs-shared');
  for (const value of ['off', 'on']) {
    const id = 'shared-vec-' + value;
    const traces = rows.filter((row) => row.nodeId === id);
    assert.ok(traces.length >= 2, id + ' 在页面与弹窗宿主各留下 trace');
    const pageDom = traces[0].domId;
    const modalDom = traces.at(-1).domId;
    assert.notEqual(pageDom, modalDom, id + ' 两次渲染 DOM 实例不同');
    const row = manifest.find((item) => item.nodeId === id);
    assert.ok(row, id + ' 进入矢量清单');
    assert.equal(row.domId, modalDom, id + ' 清单 domId 指向后写入的弹窗渲染实例');
    assert.equal(row.modalId, modal.id, id + ' 清单 modalId 与弹窗 DOM 严格同源，非 null');
    assert.ok(built.files['cn.html'].includes('id="' + modalDom + '"'), id + ' 弹窗 DOM 真实存在于 HTML');
  }
});

test('#316 场景10：designedEmpty 空态变体矢量进清单且覆盖核验闭环，未渲染兄弟节点不误报', () => {
  const makeStage = ({ badInsideEmpty }) => {
    const base = screen();
    const sw = {
      id: 'sw-empty', scope: 'page', type: 'INSTANCE', role: 'switch', name: 'switch/empty', status: 'determined',
      parentId: 'sec-1', ancestorIds: ['sec-1'], box: box(0, 0, 200, 200), parentBox: box(0, 0, 200, 200),
      pageBox: box(0, 0, 200, 200),
      pagination: { kind: 'cards', list: { id: 'list-empty', scope: 'page' }, perPage: 2 },
    };
    const list = {
      id: 'list-empty', scope: 'page', type: 'FRAME', role: 'list', name: 'list/empty', status: 'determined',
      parentId: 'sw-empty', ancestorIds: ['sec-1', 'sw-empty'], box: box(0, 0, 200, 100),
      parentBox: box(0, 0, 200, 100), pageBox: box(0, 0, 200, 100),
      dataBinding: { kind: 'list', path: ['rows'] },
    };
    const setId = 'cs-empty-v';
    const scope = 'component-set:' + setId;
    const cs = componentSet(setId, ['full', 'empty'], (value, rootId) => {
      if (value !== 'empty') return [];
      return [
        { id: 'empty-root', name: 'empty-root', type: 'FRAME', role: 'empty', part: 'empty', status: 'determined',
          box: box(0, 0, 100, 100), parentBox: box(0, 0, 100, 100), pageBox: box(0, 0, 100, 100) },
        vectorNode('empty-vec', 'empty-root', [setId, rootId, 'empty-root'], { scope }),
      ];
    });
    const emptyVariant = cs.variants.find((variant) => variant.id === 'var-' + setId + '-empty');
    const badSibling = {
      id: 'empty-bad-sibling', name: 'empty-bad-sibling', type: 'ELLIPSE', scope, status: 'skipped', why: 'art-fragment',
      parentId: emptyVariant.id, ancestorIds: [setId, emptyVariant.id],
      box: box(0, 0, 10, 10), parentBox: box(0, 0, 10, 10), pageBox: box(0, 0, 10, 10), style: solid,
    };
    emptyVariant.nodes.push(badSibling);
    cs.nodes.push(badSibling);
    if (badInsideEmpty) {
      const badInner = {
        id: 'empty-bad-inner', name: 'empty-bad-inner', type: 'ELLIPSE', scope, status: 'skipped', why: 'art-fragment',
        parentId: 'empty-root', ancestorIds: [setId, emptyVariant.id, 'empty-root'],
        box: box(0, 0, 10, 10), parentBox: box(0, 0, 10, 10), pageBox: box(0, 0, 10, 10), style: solid,
      };
      emptyVariant.nodes.push(badInner);
      cs.nodes.push(badInner);
    }
    const relations = [{
      kind: 'instance-uses-variant', status: 'determined', from: { id: 'sw-empty', scope: 'page' },
      to: { id: 'var-' + setId + '-full', scope, componentSetId: setId },
    }];
    return { nodes: [base, sw, list], componentSets: [cs], relations };
  };

  const good = makeStage({ badInsideEmpty: false });
  const built = build(good.nodes, good.componentSets, good.relations);
  const manifest = built.trace.vectorManifest ?? htmlManifest(built);
  const row = manifest.find((item) => item.nodeId === 'empty-vec');
  assert.ok(row, 'designedEmpty 空态矢量进入矢量清单');
  assert.ok(row.domId && built.files['cn.html'].includes('id="' + row.domId + '"'), '空态矢量清单带有效 domId 且存在于 HTML');
  assert.equal(row.output, 'inline-svg');
  assert.equal(row.nonempty, true);
  assert.ok(built.files['cn.html'].includes('data-vector-node="empty-vec"'), '空态矢量已渲染进 HTML');
  assert.match(built.files['cn.html'], /data-empty-for="[^"]+" hidden/, '空态渲染为默认隐藏节点');
  assert.ok(!manifest.some((item) => item.nodeId === 'empty-bad-sibling'), '未渲染兄弟节点不进入矢量清单');

  const bad = makeStage({ badInsideEmpty: true });
  let error = null;
  try { build(bad.nodes, bad.componentSets, bad.relations); } catch (caught) { error = caught; }
  assert.ok(error, '空态子树内可见填充但未渲染节点必须抛出');
  assert.match(error.message, /C2 覆盖核验失败/);
  assert.match(error.message, /empty-bad-inner/);
  assert.doesNotMatch(error.message, /empty-bad-sibling/, '同变体未渲染兄弟节点不误报');
});
