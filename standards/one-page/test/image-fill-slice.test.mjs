import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildPage } from '../src/c-page-render.mjs';
import { auditSource } from '../src/c-check/source-audit.mjs';
import { assetPlan, c1AssetPlan, endFile, PACK_FILES } from '../src/handoff-check.mjs';

// 真稿 FMGPo4jD-1943-609 左阶段底图修复回归集：无名 IMAGE 填充形状（底图）
// 从抽取登记切图、资产计划纳入、到渲染成 <img> 原语与 C3 trace 核验的全链形态。
// 负向边界：未登记切图的 IMAGE 填充仍然走「无法内联渲染」显式失败，不静默丢。

const rect = (x, y, w, h) => ({ x, y, w, h });
const font = { sha256: '9'.repeat(64), faces: ['Face/400'], path: 'css/font/' + '9'.repeat(64) + '.woff2' };
const fonts = { resources: { face: { digest: 'sha256:' + font.sha256, axes: { wght: { min: 100, max: 900 } } } } };
const sliceMeta = { bounds: 'render', scale: 1, format: 'png', file: 'r1.png' };

function node(id, type, role, parentId, box, extra = {}) {
  return {
    id, type, role, name: extra.name ?? (role ? role + '/x' : 'Rectangle'), status: extra.status ?? (role ? 'determined' : 'skipped'),
    scope: extra.scope ?? 'page', parentId, box, parentBox: extra.parentBox ?? box, pageBox: extra.pageBox ?? box, ancestorIds: extra.ancestorIds ?? [],
    ...extra,
  };
}

function withAncestors(nodes) {
  for (const item of nodes) {
    if (!item.ancestorIds.length) {
      item.ancestorIds = [];
      for (let current = item; current.parentId;) {
        item.ancestorIds.push(current.parentId);
        current = nodes.find(({ id }) => id === current.parentId);
        if (!current) break;
      }
    }
  }
  return nodes;
}

function imageNode(id, parentId, box, extra = {}) {
  return node(id, 'RECTANGLE', null, parentId, box, {
    name: 'Rectangle', status: 'unknown',
    sliceExport: { ...sliceMeta, box: { x: box.x, y: box.y, w: box.w, h: box.h } },
    style: { fills: [{ type: 'IMAGE', visible: true, scaleMode: 'FILL' }] },
    ...extra,
  });
}

function build(nodes, { assets = [], end = 'pc' } = {}) {
  return buildPage({ baseLanguage: 'cn', ends: [end], manifest: { fonts: [font], assets }, pairing: {},
    inventories: { [end]: { nodes, attachments: {}, fonts, relations: [] } } });
}

const rasterAsset = (id, end = 'pc') => ({ end, nodeId: id, path: 'assets/' + end + '-' + id + '.png', width: 1920, height: 1280, sha256: 'a'.repeat(64) });

// —— 资产计划 ——

test('左阶段底图：非 determined 的 IMAGE 切图节点进 assetPlan 与 c1AssetPlan', () => {
  const screen = node('s1', 'FRAME', 'sec', null, rect(0, 0, 1920, 1080), { name: 'sec/1', label: '1' });
  const img = imageNode('底图1', 's1', rect(765, 1793, 3840, 2560));
  screen.ancestorIds = [];
  img.ancestorIds = ['s1'];
  const inventory = { nodes: [screen, img], attachments: {}, relations: [] };
  const plain = assetPlan({ pc: inventory });
  assert.ok(plain.some((row) => row.nodeId === '底图1' && row.sliceExport), 'unknown IMAGE 切图叶子必须进导出计划');
  const c1 = c1AssetPlan({ pc: inventory }, null, 'cn');
  assert.ok(c1.some((row) => row.nodeId === '底图1'), 'C1 计划同样覆盖——不得被 visible() 的 determined 门槛滤掉');
});

test('左阶段底图：不可见 IMAGE 切图节点不进 C1 计划', () => {
  const screen = node('s1', 'FRAME', 'sec', null, rect(0, 0, 1920, 1080), { name: 'sec/1', label: '1' });
  const img = imageNode('底图1', 's1', rect(765, 1793, 3840, 2560), { visible: false });
  screen.ancestorIds = [];
  img.ancestorIds = ['s1'];
  const inventory = { nodes: [screen, img], attachments: {}, relations: [] };
  const c1 = c1AssetPlan({ pc: inventory }, null, 'cn');
  assert.ok(!c1.some((row) => row.nodeId === '底图1'), '设计稿不可见 = 不导出');
});

test('左阶段底图：非本语链上的 IMAGE 切图节点不进 C1 计划', () => {
  const screen = node('s1', 'FRAME', 'sec', null, rect(0, 0, 1920, 1080), { name: 'sec/1', label: '1' });
  const grp = node('g1', 'GROUP', null, 's1', rect(0, 0, 100, 100), { langs: ['en'], status: 'skipped' });
  const img = imageNode('底图1', 'g1', rect(765, 1793, 3840, 2560));
  screen.ancestorIds = [];
  grp.ancestorIds = ['s1'];
  img.ancestorIds = ['s1', 'g1'];
  const inventory = { nodes: [screen, grp, img], attachments: {}, relations: [] };
  const c1 = c1AssetPlan({ pc: inventory }, null, 'cn');
  assert.ok(!c1.some((row) => row.nodeId === '底图1'), 'en 专属链在 cn 包不导出');
});

// —— 渲染 ——

test('左阶段底图：有素材的 IMAGE 切图原语渲染成 <img>，trace 记 rasterPrimitive', () => {
  const screen = node('s1', 'FRAME', 'sec', null, rect(0, 0, 3840, 2143), { name: 'sec/1', label: '1' });
  const img = imageNode('底图1', 's1', rect(765, 1793, 3840, 2560));
  screen.ancestorIds = [];
  img.ancestorIds = ['s1'];
  const built = build(withAncestors([screen, img]), { assets: [rasterAsset('底图1')] });
  const html = built.files['cn.html'];
  assert.match(html, /<img class="raster-art"[^>]*data-src="assets\/pc-底图1\.png"/, '位图按 C1 素材路径渲染');
  const row = built.trace.nodes.find((entry) => entry.nodeId === '底图1');
  assert.ok(row, 'trace 有行（覆盖核验按此判定已画）');
  assert.equal(row.rasterPrimitive, true);
  assert.equal(row.shapeArt, undefined, '位图原语不是 shapeArt，不进 svg 覆盖核验');
  assert.ok(row.domId.endsWith('-art'), '与 shapeArt 同一套 -art id/定位机制');
  const css = built.files['css/styles.css'] ?? '';
  const escaped = row.domId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  assert.match(css, new RegExp('\\.' + escaped + '\\{'), '定位规则存在');
});

test('左阶段底图：未登记切图/无素材的 IMAGE 填充形状仍显式失败，不静默丢', () => {
  const screen = node('s1', 'FRAME', 'sec', null, rect(0, 0, 3840, 2143), { name: 'sec/1', label: '1' });
  const img = node('raw1', 'RECTANGLE', null, 's1', rect(765, 1793, 3840, 2560), {
    name: 'Rectangle', status: 'unknown',
    style: { fills: [{ type: 'IMAGE', visible: true, scaleMode: 'FILL' }] },
  });
  screen.ancestorIds = [];
  img.ancestorIds = ['s1'];
  assert.throws(() => build(withAncestors([screen, img])), /无法内联渲染/,
    '修复只覆盖登记了切图的节点；抽取没登记的 IMAGE 填充必须继续炸出来');
});

test('左阶段底图：栅格化宿主内的 IMAGE 原语不重复渲染', () => {
  const screen = node('s1', 'FRAME', 'sec', null, rect(0, 0, 3840, 2143), { name: 'sec/1', label: '1' });
  const btn = node('b1', 'FRAME', 'btn', 's1', rect(100, 100, 200, 60), { name: 'btn/订阅' });
  const img = imageNode('inner1', 'b1', rect(10, 10, 40, 40));
  screen.ancestorIds = [];
  btn.ancestorIds = ['s1'];
  img.ancestorIds = ['s1', 'b1'];
  // 宿主 btn 自身有导出素材（button-artwork 路径）——内部原语外观由宿主图承载。
  const built = build(withAncestors([screen, btn, img]), {
    assets: [rasterAsset('b1'), rasterAsset('inner1')] });
  const rows = built.trace.nodes.filter((entry) => entry.nodeId === 'inner1');
  assert.equal(rows.length, 0, '宿主已栅格化，内部原语不再重复登记渲染');
});

// —— C3 trace 核验 ——

function auditFixture(inventory, traceRows, assets = []) {
  const build = { baseLanguage: 'cn', tabBindings: [], nodes: traceRows };
  const payloads = new Map([[endFile('pc'), JSON.stringify({ inventory })], [PACK_FILES.assets, JSON.stringify(assets)], [PACK_FILES.dataContract, '{}']]);
  return new Map(auditSource({ ends: ['pc'], payloads, manifest: { scope: {} } }, build, { assets })
    .map(({ target, status }) => [target, status]));
}

test('左阶段底图（D02）：rasterPrimitive 行走宿主判定——宿主有渲染行合法，无渲染行假红', () => {
  // 宿主结构 = modal 里的跳过分组：与 shapeArt 负例同形，锚是 modal。
  const modal = node('m1', 'FRAME', 'modal', null, rect(90, 90, 420, 300), { name: 'modal/详情', ancestorIds: [] });
  const grp = node('g1', 'FRAME', null, 'm1', rect(0, 0, 420, 300), { name: 'Frame', status: 'skipped' });
  grp.ancestorIds = ['m1'];
  const img = imageNode('底图1', 'g1', rect(0, 0, 420, 300));
  img.ancestorIds = ['m1', 'g1'];
  const content = node('c1', 'FRAME', 'img', 'g1', rect(100, 100, 200, 100), { name: 'img/内容' });
  content.ancestorIds = ['m1', 'g1'];
  const inventory = { nodes: [modal, grp, img, content], attachments: {}, relations: [] };
  const rasterRow = { end: 'pc', scope: 'page', nodeId: '底图1', role: null, domId: 'raster-art', module: 'm1',
    rasterPrimitive: true, designBox: img.pageBox, ancestors: ['m1', 'g1'], text: null, asset: 'assets/pc-底图1.png' };
  const modalRow = { end: 'pc', scope: 'page', nodeId: 'm1', role: 'modal', domId: 'modal-m1', module: 'm1', designBox: null, ancestors: [], text: null, asset: null };
  const contentRow = { end: 'pc', scope: 'page', nodeId: 'c1', role: 'img', domId: 'img-c1', module: 'm1', designBox: null,
    ancestors: ['m1', 'g1'], text: null, asset: null };
  const assets = [rasterAsset('底图1')];
  const passCheck = auditFixture(inventory, [modalRow, contentRow, rasterRow], assets);
  assert.equal(passCheck.get('raster-art:trace'), 'pass', '宿主 modal 有渲染行 → 位图原语合法');
  const failCheck = auditFixture(inventory, [rasterRow], assets);
  assert.equal(failCheck.get('raster-art:trace'), 'fail', '宿主未渲染时登记位图原语 = 假绿，必须 fail');
});

// —— 复审收口：混合模式/效果不借切图豁免 ——

test('复审收口：切图素材节点含非 NORMAL 混合模式/效果时渲染显式失败（不借素材豁免）', () => {
  const screen = node('s1', 'FRAME', 'sec', null, rect(0, 0, 3840, 2143), { name: 'sec/1', label: '1' });
  screen.ancestorIds = [];
  const blendNode = imageNode('blend1', 's1', rect(765, 1793, 3840, 2560), {
    style: { fills: [{ type: 'IMAGE', visible: true, scaleMode: 'FILL', blendMode: 'COLOR' }] } });
  blendNode.ancestorIds = ['s1'];
  assert.throws(() => build(withAncestors([screen, blendNode]), { assets: [rasterAsset('blend1')] }),
    /不支持的混合模式\/效果/, 'fill blendMode 非 NORMAL 的位图节点必须炸出来，不能借素材豁免');

  const effectNode = imageNode('effect1', 's1', rect(765, 1793, 3840, 2560), {
    style: { fills: [{ type: 'IMAGE', visible: true, scaleMode: 'FILL' }],
      effects: [{ type: 'DROP_SHADOW', visible: true, color: { r: 0, g: 0, b: 0, a: 0.5 }, offset: { x: 0, y: 4 }, radius: 8 }] } });
  effectNode.ancestorIds = ['s1'];
  assert.throws(() => build(withAncestors([screen, effectNode]), { assets: [rasterAsset('effect1')] }),
    /effects:DROP_SHADOW/, '含效果的位图节点必须炸出来');

  const nodeBlend = imageNode('nb1', 's1', rect(765, 1793, 3840, 2560), {
    style: { fills: [{ type: 'IMAGE', visible: true, scaleMode: 'FILL' }], blendMode: 'MULTIPLY' } });
  nodeBlend.ancestorIds = ['s1'];
  assert.throws(() => build(withAncestors([screen, nodeBlend]), { assets: [rasterAsset('nb1')] }),
    /node-blend:MULTIPLY/, '节点级混合模式必须炸出来');
});

test('复审收口：NORMAL 混合模式纯位图节点照常渲染（不误伤）', () => {
  const screen = node('s1', 'FRAME', 'sec', null, rect(0, 0, 3840, 2143), { name: 'sec/1', label: '1' });
  screen.ancestorIds = [];
  const okNode = imageNode('ok1', 's1', rect(765, 1793, 3840, 2560), {
    style: { fills: [{ type: 'IMAGE', visible: true, scaleMode: 'FILL', blendMode: 'NORMAL' }], blendMode: 'PASS_THROUGH' } });
  okNode.ancestorIds = ['s1'];
  const built = build(withAncestors([screen, okNode]), { assets: [rasterAsset('ok1')] });
  assert.match(built.files['cn.html'], /<img class="raster-art"/, 'NORMAL/PASS_THROUGH 照常渲染');
});
