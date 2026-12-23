import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildPage, collectVectorManifest } from '../src/c-page-render.mjs';

const box = { x: 0, y: 0, w: 20, h: 16 };
const white = { r: 1, g: 1, b: 1, a: 1 };
const solid = { fills: [{ type: 'SOLID', color: white }] };
const center = { strokeAlign: 'CENTER', strokeWeight: 2, strokeColor: white };
const paths = ['M0 0H10V16Z', 'M10 0H20V16Z'].map((path) => ({ path, windingRule: 'NONZERO' }));
const gradient = { type: 'GRADIENT_LINEAR', gradientHandlePositions: [{ x: 0, y: 0 }, { x: 1, y: 1 }],
  gradientStops: [{ position: 0, color: white }, { position: 1, color: { ...white, r: 0 } }] };
const drop = { type: 'DROP_SHADOW', blendMode: 'NORMAL', radius: 4, offset: { x: 0, y: 0 },
  color: { r: 0, g: 0.2, b: 1, a: 0.5 }, showShadowBehindNode: false };
const inner = { ...drop, type: 'INNER_SHADOW', radius: 0, offset: { x: 0, y: -1 }, color: { ...white, a: 0.3 } };

function shape(id, parentId, extra = {}) {
  return { id, name: id, type: 'VECTOR', parentId, scope: 'page', status: 'skipped', why: 'art-fragment',
    box, pageBox: box, parentBox: box, ancestorIds: [parentId], localSize: box, fillGeometry: paths, style: solid, ...extra };
}
function build(children, attachments = {}, relations = [], assets = []) {
  const frame = { ...box, w: 750, h: 1200 };
  const root = { id: 'root', scope: 'page', type: 'FRAME', role: 'sec', name: 'sec/1', label: '1',
    parentId: null, ancestorIds: [], status: 'determined', box: frame, parentBox: frame, pageBox: frame };
  const mobile = { nodes: [root, ...children], attachments, relations, fonts: { resources: {} } };
  return buildPage({ baseLanguage: 'cn', ends: ['mobile'], manifest: { fonts: [], assets }, pairing: {}, inventories: { mobile } });
}
function render(effects, extra = {}) {
  return build([shape('art', 'root', { style: { fills: [gradient], effects }, ...extra })]).files['cn.html'];
}

test('多路径渐变整组投影，内影直接偏移，透明度仅用于 flood 一次', () => {
  const html = render([drop, inner]);
  assert.match(html, /<linearGradient/);
  assert.match(html, /viewBox="0 0 20 16" overflow="visible"/);
  assert.match(html, /filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB" x="-6" y="-6" width="32" height="28"/);
  assert.equal(html.match(/ filter="url/g)?.length, 1);
  assert.match(html, /<filter id="([^"]+)"[^]*<g filter="url\(#\1\)">(?:<path[^>]*><\/path>){2}<\/g>/);
  assert.equal(html.match(/<feGaussianBlur/g)?.length, 1);
  assert.match(html, /<feGaussianBlur in="SourceAlpha" stdDeviation="2"[^>]*><feOffset in="blur" dx="0" dy="0"/);
  assert.match(html, /in="shift" in2="SourceAlpha" operator="out"/);
  assert.match(html, /<feOffset in="SourceAlpha" dx="0" dy="-1"[^>]*><feComposite in="SourceAlpha" in2="shift" operator="out"/);
  assert.match(html, /flood-color="rgb\(0,51,255\)" flood-opacity="0.5"/);
  assert.match(html, /flood-color="rgb\(255,255,255\)" flood-opacity="0.3"/);
  assert.equal(html.match(/in="ink" in2="mask" operator="in"/g)?.length, 2);
});

test('每层从 SourceAlpha 开始，同类首项在上，单影保留变换和描边扩边', () => {
  const html = render([inner, drop, inner, drop]);
  assert.deepEqual([...html.matchAll(/<feMergeNode in="([^"]+)"/g)].map((m) => m[1]),
    ['shadow3', 'shadow1', 'SourceGraphic', 'shadow2', 'shadow0']);
  assert.equal(html.match(/<fe(?:GaussianBlur|Offset) in="SourceAlpha"/g)?.length, 4);
  const single = render([], { relativeTransform: [[-1, 0, 20], [0, 1, 0]], style: { ...center, fills: [gradient],
    effects: [{ ...drop, offset: { x: -30, y: 40 }, showShadowBehindNode: true }] } });
  assert.match(single, /x="-38" y="-8" width="66" height="72"/);
  assert.match(single, /gradientTransform="matrix\(-1 0 0 1 20 0\)"/);
  assert.match(single, /stroke-width="2" transform="matrix/);
  assert.match(single, /in2="shift" operator="in"/);
  assert.doesNotMatch(single, /operator="out"/);
  assert.equal(render([{ type: 'UNKNOWN', visible: false }]), render([]));
});

test('混入非法效果拒绝整颗并只报出问题效果', () => {
  for (const bad of [{ blendMode: 'SCREEN' }, { spread: 1 }, { radius: -1 }, { radius: Infinity },
    { offset: { x: NaN, y: 0 } }, { offset: {} }, { color: { ...white, a: 2 } }, { color: {} }, { type: 'LAYER_BLUR' }]) {
    assert.throws(() => render([drop, { ...inner, ...bad }]), new RegExp('效果类型 ' + (bad.type ?? inner.type) + '）'));
  }
});

function tree(parent, prefix = '') {
  const id = (key) => prefix + key;
  const host = shape(id('host'), parent, { type: 'BOOLEAN_OPERATION', renderBox: box });
  const nested = shape(id('nested'), host.id, { type: 'BOOLEAN_OPERATION' });
  const rect = { type: 'RECTANGLE', style: center };
  const outline = { ...rect, style: { ...center, strokeAlign: 'INSIDE' } };
  return [host, shape(id('operand'), host.id, rect), nested, shape(id('deep'), nested.id, rect),
    shape(id('line'), host.id, { localSize: { ...box, h: 0 }, parentBox: { ...box, h: 0 },
      fillGeometry: [], strokeGeometry: paths, style: center }),
    shape(id('independent'), nested.id, { ...outline, renderBox: box }), shape(id('sibling'), parent, outline)];
}

test('布尔宿主只覆盖连续操作数，保留独立分支和同级白描边，清单与 trace 一致', () => {
  const nodes = tree('root');
  const { trace } = build(nodes);
  const expected = ['host', 'independent', 'sibling'];
  for (const rows of [trace.nodes.filter((row) => row.shapeArt), trace.vectorManifest, collectVectorManifest(nodes)]) {
    assert.deepEqual(rows.map((row) => row.nodeId).sort(), expected);
  }
  for (const flag of [{ role: 'img' }, { sliceExport: {} }, { asset: { path: 'sample.png' } },
    { status: 'unknown' }, { why: 'other' }, { scope: 'other' }]) {
    assert.ok(collectVectorManifest([nodes[0], { ...nodes[1], ...flag }]).some((row) => row.nodeId === 'operand'));
  }
});

test('合成布尔内 invisible 孙层即使缺省 visible 且可画，也不输出整条分支', () => {
  const nodes = tree('root');
  const hidden = shape('hidden', 'nested', { why: 'invisible', fillGeometry: [{ path: 'M3 2H9V7Z', windingRule: 'NONZERO' }] });
  const leaf = shape('leaf', hidden.id, { renderBox: box, fillGeometry: [{ path: 'M4 1H8V6Z', windingRule: 'NONZERO' }] });
  const all = [...nodes, hidden, leaf];
  const { trace, files } = build(all);
  assert.doesNotMatch(files['cn.html'], /M3 2H9V7Z|M4 1H8V6Z/);
  assert.equal(trace.nodes.some((row) => ['hidden', 'leaf'].includes(row.nodeId)), false);
  assert.deepEqual(collectVectorManifest(all), collectVectorManifest(nodes));
  assert.deepEqual(trace.vectorManifest, build(nodes).trace.vectorManifest);
  const plain = build([shape('plain', 'root'), { ...hidden, parentId: 'plain' }]);
  assert.match(plain.files['cn.html'], /M3 2H9V7Z/);
});

test('未绘制或无成品几何的宿主、非布尔、独立不可画描边都不能豁免', () => {
  const [host, child] = tree('root');
  for (const extra of [{ type: 'VECTOR' }, { renderBox: null }, { fillGeometry: [] }, { style: { ...solid, opacity: 0 } },
    { style: { fills: [{ type: 'SOLID', color: { ...white, a: 0 } }] } }]) {
    assert.throws(() => build([{ ...host, ...extra }, child]), /无法内联渲染.*operand/);
  }
  assert.throws(() => build([host, { ...child, renderBox: box }]), /无法内联渲染.*operand/);
  assert.throws(() => build([host, { ...host, scope: 'other', parentId: 'absent' }, { ...child, scope: 'other' }]),
    /覆盖核验失败[^]*operand/);
});

test('组件两态按各自布尔宿主合成，保留独立子层和同级白描边', () => {
  const scope = 'component-set:sample';
  const variants = ['highlight', 'normal'].map((id, order) => {
    const root = { id, scope, type: 'COMPONENT', name: 'State=' + id, parentId: 'sample', box, parentBox: box,
      order, status: 'unknown', behavior: 'none', componentProperties: {}, ancestorIds: ['sample'] };
    return { ...root, nodes: [root, ...tree(id, id).map((node) => ({ ...node, scope }))] };
  });
  const set = { id: 'sample', type: 'COMPONENT_SET', name: 'btn/sample', box, variants,
    componentPropertyDefinitions: { State: { type: 'VARIANT', variantOptions: ['highlight', 'normal'] } },
    nodes: [{ id: 'sample', scope, type: 'COMPONENT_SET', role: 'btn', status: 'determined' }, ...variants.flatMap((v) => v.nodes)] };
  const from = { id: 'instance', scope: 'page' };
  const button = { ...from, role: 'btn', type: 'INSTANCE', name: 'btn/sample', status: 'determined', parentId: 'root',
    box, parentBox: box, pageBox: box, ancestorIds: ['root'], componentId: 'highlight',
    action: { type: 'toggle-state', target: from, property: 'State' },
    bindings: { state: { mapping: { property: 'State', values: { highlight: 'highlight', normal: 'normal' } } } } };
  const { trace } = build([button], { componentSets: [set] }, [{ status: 'determined', kind: 'instance-uses-variant',
    from, to: { scope, componentSetId: set.id, id: button.componentId } }]);
  assert.deepEqual(trace.nodes.filter((row) => row.shapeArt).map((row) => row.nodeId).sort(),
    variants.flatMap(({ id }) => ['host', 'independent', 'sibling'].map((key) => id + key)).sort());
});
