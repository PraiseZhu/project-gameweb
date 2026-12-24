import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { buildPage } from '../src/c-page-render.mjs';
import { proveStateHosts } from '../src/state-hosts.mjs';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { skipWithoutPlaywright } from './helpers/env.mjs';
import { auditBrowser, collectRotationClaimDomFacts, contentChecks, buildRotationExpectations, judgeRotationGeometry, judgeRotationInstanceClaims } from '../src/c-check/browser-audit.mjs';
import {
  buildGeometryIndex, computeWorldTransform, deriveLocalSizeFromAabb, geometryKey, localCorners,
  parseLocalSize, parseRelativeTransform, relativeTransformIn, relativeUprightTransformIn, instanceTextWorld,
} from '../src/rotation-geometry.mjs';

const PI = Math.PI;
const rect = (x, y, w, h) => ({ x, y, w, h });
const font = { sha256: '9'.repeat(64), faces: ['Face/400'], path: 'css/font/' + '9'.repeat(64) + '.woff2' };
const fonts = { resources: { face: { digest: 'sha256:' + font.sha256, axes: { wght: { min: 100, max: 900 } } } } };
const solid = { fills: [{ type: 'SOLID', color: { r: 1, g: 1, b: 1, a: 1 } }] };
const PNG_1X1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nWQAAAAASUVORK5CYII=', 'base64');

// ——— 独立手算：只使用 cos/sin 与矩阵乘法，不调用被测几何函数 ———
const rot = (angle) => ({ a: Math.cos(angle), b: Math.sin(angle), c: -Math.sin(angle), d: Math.cos(angle) });
const mul = (L, R) => ({
  a: L.a * R.a + L.c * R.b, b: L.b * R.a + L.d * R.b,
  c: L.a * R.c + L.c * R.d, d: L.b * R.c + L.d * R.d,
});
const placeBox = (center, w, h, linear) => {
  const tx = center.x - (linear.a * w / 2 + linear.c * h / 2);
  const ty = center.y - (linear.b * w / 2 + linear.d * h / 2);
  const points = [[0, 0], [w, 0], [w, h], [0, h]].map(([x, y]) => ({
    x: tx + linear.a * x + linear.c * y, y: ty + linear.b * x + linear.d * y,
  }));
  const xs = points.map((p) => p.x), ys = points.map((p) => p.y);
  const box = rect(Math.min(...xs), Math.min(...ys), Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
  return { box, points, tx, ty };
};
const relativeBox = (child, parent) => rect(child.x - parent.x, child.y - parent.y, child.w, child.h);
const handApply = (m, x, y) => ({ x: m.a * x + m.c * y + m.e, y: m.b * x + m.d * y + m.f });
const handMul = (L, R) => ({
  a: L.a * R.a + L.c * R.b, b: L.b * R.a + L.d * R.b,
  c: L.a * R.c + L.c * R.d, d: L.b * R.c + L.d * R.d,
  e: L.a * R.e + L.c * R.f + L.e, f: L.b * R.e + L.d * R.f + L.f,
});
const handTranslate = (x, y) => ({ a: 1, b: 0, c: 0, d: 1, e: x, f: y });
const handWorld = (node, rotation = 0) => {
  const box = node.pageBox ?? node.box;
  const size = node.localSize ?? { w: box.w, h: box.h };
  if (Math.abs(rotation) <= 1e-12) return handTranslate(box.x, box.y);
  const L = rot(rotation);
  const center = { x: box.x + box.w / 2, y: box.y + box.h / 2 };
  return { ...L, e: center.x - (L.a * size.w / 2 + L.c * size.h / 2), f: center.y - (L.b * size.w / 2 + L.d * size.h / 2) };
};
const handInv = (m) => {
  const det = m.a * m.d - m.b * m.c;
  const inv = { a: m.d / det, b: -m.b / det, c: -m.c / det, d: m.a / det };
  return { ...inv, e: -(inv.a * m.e + inv.c * m.f), f: -(inv.b * m.e + inv.d * m.f) };
};
const testSlug = (end, node) => (node.role ?? 'panel') + '-'
  + createHash('sha256').update(JSON.stringify([end, node.scope, node.id]), 'utf8').digest('hex').slice(0, 16);

// ——— 纯函数 ———
test('旋转几何纯函数：局部尺寸、矩阵优先、四角顺序、锚点与拒绝非法输入', () => {
  assert.deepEqual(parseLocalSize({ localSize: { w: 80, h: 24 } }), { w: 80, h: 24 });
  assert.deepEqual(parseLocalSize({ size: { x: 80, y: 24 } }), { w: 80, h: 24 });
  assert.equal(parseLocalSize({}), null);
  assert.deepEqual(parseRelativeTransform({ relativeTransform: [[0, -1, 12], [1, 0, 34]] }),
    { a: 0, b: 1, c: -1, d: 0, e: 12, f: 34 });
  assert.deepEqual(localCorners({ w: 80, h: 24 }),
    [{ x: 0, y: 0 }, { x: 80, y: 0 }, { x: 80, y: 24 }, { x: 0, y: 24 }]);

  for (const angle of [0, PI / 6, -PI / 6, PI / 4]) {
    const linear = rot(angle);
    const box = placeBox({ x: 140, y: 120 }, 80, 24, linear).box;
    const world = computeWorldTransform(linear, { w: 80, h: 24 }, box);
    const placed = localCorners({ w: 80, h: 24 }).map((p) => ({
      x: world.a * p.x + world.c * p.y + world.e, y: world.b * p.x + world.d * p.y + world.f,
    }));
    const hand = placeBox({ x: 140, y: 120 }, 80, 24, linear).points;
    for (let i = 0; i < 4; i++) {
      assert.ok(Math.abs(placed[i].x - hand[i].x) < 1e-9);
      assert.ok(Math.abs(placed[i].y - hand[i].y) < 1e-9);
    }
  }

  // 矩阵优先于 rotation 标量
  const index = buildGeometryIndex([
    { id: 'root', scope: 'page', role: 'sec', pageBox: rect(0, 0, 750, 1624), box: rect(0, 0, 750, 1624) },
    { id: 'm', scope: 'page', parentId: 'root', pageBox: rect(10, 20, 80, 24), localSize: { w: 80, h: 24 },
      rotation: PI / 2, relativeTransform: [[1, 0, 10], [0, 1, 20]] },
  ]);
  assert.equal(index.get(geometryKey({ scope: 'page', id: 'm' })).transformed, false);

  // 无 localSize 时从 AABB 与角度反解；方形 45° AABB 反解不可逆必须拒绝
  const derived = deriveLocalSizeFromAabb(placeBox({ x: 100, y: 100 }, 80, 24, rot(PI / 6)).box, rot(PI / 6));
  assert.ok(Math.abs(derived.w - 80) < 1e-6 && Math.abs(derived.h - 24) < 1e-6);
  assert.throws(() => deriveLocalSizeFromAabb({ x: 0, y: 0, w: 100, h: 100 }, rot(PI / 4)), /旋转几何无效/);

  // 非有限/奇异按需严格拒绝（未参与节点不在建索引时全局求逆）；循环建索引即拒绝
  const badNonfinite = buildGeometryIndex([{ id: 'bad', scope: 'page', localSize: { w: 10, h: 24 }, rotation: NaN }]);
  assert.throws(() => badNonfinite.get(geometryKey({ scope: 'page', id: 'bad' })).transformed, /旋转几何无效/);
  const badSingular = buildGeometryIndex([{ id: 'bad', scope: 'page', localSize: { w: 10, h: 10 },
    relativeTransform: [[1, 2, 0], [2, 4, 0]], pageBox: rect(0, 0, 10, 10) }]);
  assert.throws(() => badSingular.get(geometryKey({ scope: 'page', id: 'bad' })).transformed, /旋转几何无效/);
  assert.throws(() => buildGeometryIndex([
    { id: 'a', scope: 'page', parentId: 'b', rotation: 0.1, localSize: { w: 10, h: 10 }, pageBox: rect(0, 0, 10, 10) },
    { id: 'b', scope: 'page', parentId: 'a', rotation: 0.1, localSize: { w: 10, h: 10 }, pageBox: rect(0, 0, 10, 10) },
  ]), /旋转几何无效/);

  // 近零浮点角度必须按普通文本处理（无旋转、未进入 transformed）
  const nearZero = buildGeometryIndex([{ id: 'nz', scope: 'page', type: 'TEXT', role: 'copy', text: { characters: 'x' },
    localSize: { w: 80, h: 24 }, rotation: 1e-7, pageBox: rect(0, 0, 80, 24), box: rect(0, 0, 80, 24) }]);
  assert.equal(nearZero.get(geometryKey({ scope: 'page', id: 'nz' })).transformed, false);

  // components 附件同样进入几何索引（allNodesOf 口径，不只 inventory.nodes）
  const withComponents = buildGeometryIndex({
    nodes: [{ id: 'sec', scope: 'page', role: 'sec', pageBox: rect(0, 0, 750, 1624), box: rect(0, 0, 750, 1624) }],
    attachments: { components: [{ nodes: [{ id: 'attached', scope: 'component-set:cs', type: 'VECTOR',
      localSize: { w: 80, h: 24 }, rotation: PI / 6, pageBox: rect(10, 10, 81, 61), box: rect(10, 10, 81, 61) }] }] },
  });
  assert.equal(withComponents.get(geometryKey({ scope: 'component-set:cs', id: 'attached' })).transformed, true);

  // 父子旋转与展平：子节点相对实际 DOM 父抵消父旋转，烘焙节点抵消已施加祖先变换
  const lp = rot(PI / 6), lc = rot(-PI / 6);
  const parentBox = placeBox({ x: 500, y: 500 }, 160, 60, lp).box;
  const childBox = placeBox({ x: 520, y: 530 }, 80, 24, mul(lp, lc)).box;
  const nested = buildGeometryIndex([
    { id: 'sec', scope: 'page', role: 'sec', pageBox: rect(0, 0, 750, 1624), box: rect(0, 0, 750, 1624) },
    { id: 'p', scope: 'page', parentId: 'sec', pageBox: parentBox, localSize: { w: 160, h: 60 }, rotation: PI / 6 },
    { id: 'c', scope: 'page', parentId: 'p', pageBox: childBox, localSize: { w: 80, h: 24 }, rotation: -PI / 6 },
  ]);
  const relChild = relativeTransformIn(nested, geometryKey({ scope: 'page', id: 'c' }), geometryKey({ scope: 'page', id: 'p' }));
  assert.ok(Math.abs(relChild.a - lc.a) < 1e-9 && Math.abs(relChild.b - lc.b) < 1e-9);
  const relBaked = relativeUprightTransformIn(nested, geometryKey({ scope: 'page', id: 'c' }), childBox, geometryKey({ scope: 'page', id: 'p' }));
  const total = mul({ a: lp.a, b: lp.b, c: lp.c, d: lp.d },
    { a: relBaked.a, b: relBaked.b, c: relBaked.c, d: relBaked.d });
  assert.ok(Math.abs(total.a - 1) < 1e-9 && Math.abs(total.b) < 1e-9 && Math.abs(total.c) < 1e-9 && Math.abs(total.d - 1) < 1e-9);
});

test('按需解算：同树无关零矩阵与45°无尺寸非文本不阻断文本，目标奇异仍报错', () => {
  const angle = PI / 6, linear = rot(angle);
  const placed = placeBox({ x: 200, y: 180 }, 80, 24, linear);
  const sec = { id: 'sec', scope: 'page', role: 'sec', type: 'FRAME', status: 'determined',
    box: rect(0, 0, 750, 1624), pageBox: rect(0, 0, 750, 1624) };
  const zeroPrimitive = { id: 'zeroPrim', scope: 'page', type: 'BOOLEAN_OPERATION', role: 'img', status: 'determined',
    rotation: 0, relativeTransform: [[0, 0, 0], [0, 0, 0]], parentId: 'sec', ancestorIds: ['sec'],
    box: rect(30, 30, 40, 20), pageBox: rect(30, 30, 40, 20), parentBox: rect(30, 30, 40, 20),
    fillGeometry: [{ path: 'M0 0L40 0L40 20L0 20Z', windingRule: 'NONZERO' }], style: solid };
  const noSize45 = { id: 'noSize45', scope: 'page', type: 'RECTANGLE', status: 'skipped', why: 'art-fragment',
    rotation: PI / 4, parentId: 'sec', ancestorIds: ['sec'],
    box: rect(40, 400, 50, 50), pageBox: rect(40, 400, 50, 50), parentBox: rect(40, 400, 50, 50), style: solid };
  const text = { id: 'text', scope: 'page', role: 'copy', type: 'TEXT', status: 'determined', parentId: 'sec',
    ancestorIds: ['sec'], localSize: { w: 80, h: 24 }, rotation: angle, text: { characters: 'Hi', fontSize: 20, lineHeight: 24, fontFamily: 'Face', fontWeight: 400, color: { r: 1, g: 1, b: 1 } },
    box: placed.box, pageBox: placed.box, parentBox: placed.box };
  const inventory = { nodes: [sec, zeroPrimitive, noSize45, text], attachments: {}, relations: [] };
  const index = buildGeometryIndex(inventory);
  assert.equal(index.get(geometryKey({ scope: 'page', id: 'text' })).transformed, true);
  assert.doesNotThrow(() => index.get(geometryKey({ scope: 'page', id: 'text' })).world);
  assert.throws(() => index.get(geometryKey({ scope: 'page', id: 'zeroPrim' })).transformed, /旋转几何无效/);
  assert.throws(() => index.get(geometryKey({ scope: 'page', id: 'noSize45' })).world, /旋转几何无效/);
  assert.doesNotThrow(() => buildPage({ baseLanguage: 'cn', ends: ['mobile'], manifest: { fonts: [font], assets: [] },
    pairing: {}, inventories: { mobile: inventory } }));

  // 需要使用的真实奇异目标：文本自身或所需祖先链奇异必须报错，不吞异常
  const singularText = { ...text, id: 'singularText', relativeTransform: [[0, 0, 0], [0, 0, 0]] };
  const badInventory = { nodes: [sec, singularText], attachments: {}, relations: [] };
  assert.doesNotThrow(() => buildGeometryIndex(badInventory));
  assert.throws(() => buildPage({ baseLanguage: 'cn', ends: ['mobile'], manifest: { fonts: [font], assets: [] },
    pairing: {}, inventories: { mobile: badInventory } }), /旋转几何无效/);
  assert.throws(() => buildRotationExpectations({
    inventory: badInventory, end: 'mobile', assets: [], viewport: { width: 300, height: 700 },
    metaNodes: [
      { end: 'mobile', scope: 'page', role: 'sec', nodeId: 'sec', domId: 'screen' },
      { end: 'mobile', scope: 'page', role: 'copy', nodeId: 'singularText', domId: 'singular-dom', module: 'sec',
        pageDesignBox: singularText.pageBox, designBox: singularText.pageBox },
    ],
  }), /旋转几何无效/);
  const singularParent = { ...zeroPrimitive, id: 'singularParent', relativeTransform: [[0, 0, 0], [0, 0, 0]] };
  const childText = { ...text, id: 'childOfSingular', parentId: 'singularParent', ancestorIds: ['sec', 'singularParent'] };
  const badChain = { nodes: [sec, singularParent, childText], attachments: {}, relations: [] };
  assert.throws(() => buildPage({ baseLanguage: 'cn', ends: ['mobile'], manifest: { fonts: [font], assets: [] },
    pairing: {}, inventories: { mobile: badChain } }), /旋转几何无效/);
});

test('组件展开文本缺真实 owner 关系必须具名失败且不生成旋转期望', () => {
  const angle = PI / 6;
  const linear = rot(angle);
  const local = placeBox({ x: 40, y: 40 }, 80, 24, linear);
  const actual = placeBox({ x: 300, y: 400 }, 80, 24, linear);
  const inventory = {
    nodes: [{ id: 'sec', scope: 'page', role: 'sec', type: 'FRAME', status: 'determined',
      box: rect(0, 0, 750, 1624), pageBox: rect(0, 0, 750, 1624) }],
    attachments: { componentSets: [{ id: 'cs', nodes: [{ id: 'compText', scope: 'component-set:cs', role: 'copy',
      type: 'TEXT', status: 'determined', localSize: { w: 80, h: 24 }, rotation: angle,
      text: { characters: 'Hi' }, box: local.box, pageBox: local.box }] }] },
    relations: [],
  };
  const metaNodes = [
    { end: 'mobile', scope: 'page', role: 'sec', nodeId: 'sec', domId: 'screen' },
    { end: 'mobile', scope: 'component-set:cs', role: 'copy', nodeId: 'compText', domId: 'comp-dom',
      module: 'sec', designBox: local.box, pageDesignBox: actual.box, ancestors: [] },
  ];
  const viewport = { width: 300, height: 700 };
  const model = buildRotationExpectations({ inventory, end: 'mobile', metaNodes, assets: [], viewport });
  assert.ok(model.issues.some((item) => item.reason === 'instance-owner-relation-missing'));
  assert.equal(model.byDom.size, 0, '无有效 owner 关系不得生成旋转证据');
  assert.equal(model.claims.length, 0);
});

test('普通 page 旋转文本只用 B3 源框：无/一致 pageDesignBox 正例，伪造同步位移与缺源框判红', () => {
  const angle = PI / 6, L = rot(angle);
  const placed = placeBox({ x: 240, y: 320 }, 80, 24, L);
  const sec = { id: 'sec', scope: 'page', role: 'sec', type: 'FRAME', status: 'determined',
    box: rect(0, 0, 750, 1624), pageBox: rect(0, 0, 750, 1624) };
  const makeText = (extra = {}) => ({ id: 'pageCopy', scope: 'page', role: 'copy', type: 'TEXT', status: 'determined',
    parentId: 'sec', ancestorIds: ['sec'], localSize: { w: 80, h: 24 }, rotation: angle,
    text: { characters: 'Hi', fontSize: 20, lineHeight: 24, fontFamily: 'Face', fontWeight: 400, color: { r: 1, g: 1, b: 1 } },
    box: placed.box, pageBox: placed.box, parentBox: placed.box, ...extra });
  const inventory = { nodes: [sec, makeText()], attachments: {}, relations: [] };
  const metaRow = (extra = {}) => ({ end: 'mobile', scope: 'page', role: 'copy', nodeId: 'pageCopy', domId: 'page-copy',
    module: 'sec', designBox: placed.box, ancestors: ['sec'], ...extra });
  const screenRow = { end: 'mobile', scope: 'page', role: 'sec', nodeId: 'sec', domId: 'screen', module: null };
  const viewport = { width: 300, height: 700 };
  const scale = scaleFor('mobile', 750, 1624, viewport);
  const hand = placed.points.map((point) => ({ x: point.x * scale, y: point.y * scale }));

  // 无 pageDesignBox 正例
  const noTraceBox = buildRotationExpectations({ inventory, end: 'mobile', metaNodes: [screenRow, metaRow()], assets: [], viewport });
  assert.deepEqual(noTraceBox.issues, []);
  const expectedNoBox = noTraceBox.byDom.get('page-copy');
  assert.ok(expectedNoBox);
  for (let i = 0; i < 4; i++) {
    assert.ok(Math.abs(expectedNoBox.corners[i].x - hand[i].x) < 1e-6);
    assert.ok(Math.abs(expectedNoBox.corners[i].y - hand[i].y) < 1e-6);
  }
  // 一致 pageDesignBox 正例
  const consistent = buildRotationExpectations({ inventory, end: 'mobile',
    metaNodes: [screenRow, metaRow({ pageDesignBox: placed.box })], assets: [], viewport });
  assert.deepEqual(consistent.issues, []);
  assert.ok(consistent.byDom.get('page-copy'));

  // 篡改 pageDesignBox 并同步移动实测四角：仍须具名失败且无旋转成功期望
  const forgedBox = { ...placed.box, x: placed.box.x + 24, y: placed.box.y + 18 };
  const mismatch = buildRotationExpectations({ inventory, end: 'mobile',
    metaNodes: [screenRow, metaRow({ pageDesignBox: forgedBox })], assets: [], viewport });
  assert.equal(mismatch.byDom.has('page-copy'), false);
  assert.ok(mismatch.issues.some((item) => item.reason === 'page-sourcebox-mismatch'));
  const forgedCorners = placed.points.map((point) => ({ x: (point.x + 24) * scale, y: (point.y + 18) * scale }));
  const forgedMeasured = { localSize: { w: 80 * scale, h: 24 * scale }, linear: { ...L, a: L.a, b: L.b, c: L.c, d: L.d },
    corners: forgedCorners, originKind: 'screen' };
  assert.notEqual(judgeRotationGeometry(mismatch.byDom.get('page-copy'), forgedMeasured).verdict, true);

  // 源框缺失但 trace 自称合法 pageDesignBox：必须具名失败、不能假绿
  const missingInventory = { nodes: [sec, makeText({ pageBox: undefined })], attachments: {}, relations: [] };
  const missingSource = buildRotationExpectations({ inventory: missingInventory, end: 'mobile',
    metaNodes: [screenRow, metaRow({ pageDesignBox: placed.box })], assets: [], viewport });
  assert.equal(missingSource.byDom.size, 0);
  assert.ok(missingSource.issues.some((item) => item.reason === 'page-sourcebox-missing'));
  assert.notEqual(judgeRotationGeometry(missingSource.byDom.get('page-copy'), forgedMeasured).verdict, true);

  // 源框不可靠（NaN/Infinity/0/负尺寸）：同样具名失败；无 trace 时目标仍独立登记
  for (const badBox of [rect(0, 0, 0, 24), rect(0, 0, -80, 24), rect(0, 0, NaN, 24), rect(0, 0, Infinity, 24)]) {
    const invalidInventory = { nodes: [sec, makeText({ pageBox: badBox })], attachments: {}, relations: [] };
    const invalidSource = buildRotationExpectations({ inventory: invalidInventory, end: 'mobile',
      metaNodes: [screenRow, metaRow()], assets: [], viewport });
    assert.equal(invalidSource.byDom.size, 0);
    assert.ok(invalidSource.issues.some((item) => item.reason === 'page-sourcebox-invalid'));
    assert.ok(invalidSource.expectedTargets.some((target) => target.nodeId === 'pageCopy'));
  }
  // 缺源框且同时无 trace：目标不能静默消失
  const bothMissingInventory = { nodes: [sec, makeText({ pageBox: undefined })], attachments: {}, relations: [] };
  const bothMissing = buildRotationExpectations({ inventory: bothMissingInventory, end: 'mobile',
    metaNodes: [screenRow], assets: [], viewport });
  assert.equal(bothMissing.byDom.size, 0);
  assert.ok(bothMissing.expectedTargets.some((target) => target.nodeId === 'pageCopy' && target.hasMeta === false));

  // 普通无旋转文本保持原路径：不因源框检查产生 issue/期望
  const unrotated = { ...makeText({ rotation: 0, pageBox: undefined }), id: 'plainCopy' };
  const plainInventory = { nodes: [sec, unrotated], attachments: {}, relations: [] };
  const plainModel = buildRotationExpectations({ inventory: plainInventory, end: 'mobile',
    metaNodes: [screenRow, metaRow({ nodeId: 'plainCopy', domId: 'plain-copy' })], assets: [], viewport });
  assert.deepEqual(plainModel.issues, []);
  assert.equal(plainModel.byDom.size, 0);
});

function makeExpandedFixture({ owners = ['ownerA', 'ownerB'], metaOwners = owners, pageBoxShift = 0,
  wrongOwnerFor = null, duplicateFor = null, pageCopies = true } = {}) {
  const angle = PI / 6, L = rot(angle);
  const variantBox = rect(20, 20, 160, 120);
  const masterLocal = placeBox({ x: 70, y: 60 }, 80, 24, L);
  const totalCenter = { ownerA: { x: 200, y: 300 }, ownerB: { x: 520, y: 620 } };
  const sec = { id: 'sec', scope: 'page', role: 'sec', type: 'FRAME', name: 'sec/1', label: '1', status: 'determined',
    parentId: null, ancestorIds: [], box: rect(0, 0, 750, 1624), pageBox: rect(0, 0, 750, 1624), parentBox: rect(0, 0, 750, 1624) };
  const nodes = [sec];
  const relations = [];
  const metaNodes = [{ end: 'mobile', scope: 'page', role: 'sec', nodeId: 'sec', domId: 'screen', module: null }];
  const placements = new Map();
  for (const owner of owners) {
    const center = totalCenter[owner];
    const ownerBox = rect(center.x - 100, center.y - 60, 200, 120);
    nodes.push({ id: owner, scope: 'page', role: 'dropmenu', type: 'INSTANCE', status: 'determined',
      parentId: 'sec', ancestorIds: ['sec'], box: ownerBox, pageBox: ownerBox, parentBox: ownerBox,
      localSize: { w: ownerBox.w, h: ownerBox.h }, componentId: 'variant' });
    relations.push({ kind: 'instance-uses-variant', status: 'determined', evidence: 'test:componentId',
      from: { id: owner, scope: 'page' }, to: { id: 'variant', scope: 'component-set:cs', componentSetId: 'cs' } });
    const derivedX = ownerBox.x + (masterLocal.box.x - variantBox.x);
    const derivedY = ownerBox.y + (masterLocal.box.y - variantBox.y);
    const placed = placeBox({ x: derivedX + masterLocal.box.w / 2, y: derivedY + masterLocal.box.h / 2 }, 80, 24, L);
    placements.set(owner, placed);
    if (pageCopies) {
      const flatId = 'I' + owner + ';masterText';
      nodes.push({ id: flatId, scope: 'page', role: 'copy', type: 'TEXT', status: 'determined',
        parentId: owner, ancestorIds: ['sec', owner], localSize: { w: 80, h: 24 }, rotation: angle,
        text: { characters: 'Hi', fontSize: 20, lineHeight: 24, fontFamily: 'Face', fontWeight: 400, color: { r: 1, g: 1, b: 1 } },
        box: placed.box, pageBox: placed.box, parentBox: relativeBox(placed.box, ownerBox) });
    }
    metaNodes.push({ end: 'mobile', scope: 'page', role: 'dropmenu', nodeId: owner, domId: 'owner-dom-' + owner, module: 'sec' });
  }
  const masterNodes = [
    { id: 'cs', scope: 'component-set:cs', role: 'dropmenu', type: 'COMPONENT_SET', status: 'determined',
      parentId: null, ancestorIds: [], box: rect(0, 0, 200, 160), pageBox: rect(0, 0, 200, 160) },
    { id: 'variant', scope: 'component-set:cs', role: 'dropmenu', type: 'COMPONENT', name: 'State=on', status: 'determined',
      parentId: 'cs', ancestorIds: ['cs'], box: variantBox, pageBox: variantBox, parentBox: variantBox },
    { id: 'masterText', scope: 'component-set:cs', role: 'copy', type: 'TEXT', status: 'determined',
      parentId: 'variant', ancestorIds: ['cs', 'variant'], localSize: { w: 80, h: 24 }, rotation: angle,
      text: { characters: 'Hi', fontSize: 20, lineHeight: 24, fontFamily: 'Face', fontWeight: 400, color: { r: 1, g: 1, b: 1 } },
      box: masterLocal.box, pageBox: masterLocal.box, parentBox: masterLocal.box },
  ];
  const inventory = {
    nodes,
    attachments: { componentSets: [{ id: 'cs', type: 'COMPONENT_SET',
      nodes: masterNodes, variants: [{ id: 'variant', name: 'State=on', nodes: masterNodes }] }] },
    relations,
  };
  const addTargetRow = (owner, domSuffix = '') => {
    const placed = placements.get(owner);
    const actualOwner = wrongOwnerFor === owner ? (owner === 'ownerA' ? 'ownerB' : 'ownerA') : owner;
    const rowBox = { ...placed.box, x: placed.box.x + pageBoxShift, y: placed.box.y + pageBoxShift };
    const row = { end: 'mobile', scope: 'component-set:cs', role: 'copy', nodeId: 'masterText', domId: 'target-dom-' + owner + domSuffix,
      module: 'sec', designBox: masterLocal.box, pageDesignBox: rowBox, ancestors: [],
      hiddenOverlay: { ownerNodeId: actualOwner, variantNodeId: 'variant', container: 'container-' + owner,
        opener: 'opener-' + owner } };
    if (pageCopies) {
      row.sourceNodeId = 'I' + owner + ';masterText';
      row.sourceScope = 'page';
    }
    metaNodes.push(row);
  };
  for (const owner of metaOwners) {
    addTargetRow(owner);
    if (duplicateFor === owner) addTargetRow(owner, '-dup');
  }
  return { inventory, meta: { baseLanguage: 'cn', ends: ['mobile'], nodes: metaNodes, tabBindings: [] },
    placements, angle, L, masterLocal };
}

function syntheticChecksAndDomFacts(model, checksOverride = {}, factOverride = {}) {
  const checks = [];
  const domFacts = [];
  for (const claim of model.claims) {
    const expected = model.byDom.get(claim.domId);
    const geometry = { localSize: { w: expected.size.w, h: expected.size.h }, linear: { ...expected.linear },
      corners: expected.corners.map((point) => ({ ...point })), center: { x: 0, y: 0 },
      originKind: 'screen', sectionId: 'screen', visible: true, screenOrigin: { x: 0, y: 0 } };
    const check = { id: claim.domId, matches: 1, geometry, ...(checksOverride[claim.domId] ?? {}) };
    if (check.geometry === null) delete check.geometry;
    checks.push(check);
    domFacts.push({ domId: claim.domId, exists: true, count: 1, inContainer: true, containerExists: true,
      openerExists: true, ownerExists: true, containerUnderOwner: true, openerUnderOwner: true,
      containerHidden: true, ...(factOverride[claim.domId] ?? {}) });
  }
  return { checks, domFacts };
}

test('D02 实例对账：多 owner 复用同源唯一认领，少实例/错 owner/歧义/几何错误均判红', () => {
  const viewport = { width: 750, height: 1624 };
  const positive = makeExpandedFixture({ owners: ['ownerA', 'ownerB'], metaOwners: ['ownerA', 'ownerB'] });
  const positiveModel = buildRotationExpectations({ inventory: positive.inventory, end: 'mobile',
    metaNodes: positive.meta.nodes, assets: [], viewport });
  assert.deepEqual(positiveModel.issues, []);
  assert.equal(positiveModel.claims.length, 2, '两个 owner 各自唯一认领自己的实例源');
  assert.equal(new Set(positiveModel.claims.map((claim) => claim.pageKey)).size, 2);
  const pageTargets = positiveModel.expectedTargets.filter((target) => target.nodeId.startsWith('I'));
  assert.equal(pageTargets.length, 2);
  assert.ok(pageTargets.every((target) => target.hasMeta === false));
  const positiveFacts = syntheticChecksAndDomFacts(positiveModel);
  const positiveVerdict = judgeRotationInstanceClaims({ model: positiveModel, ...positiveFacts });
  assert.deepEqual(positiveVerdict.failures, []);
  assert.equal(positiveVerdict.validPageKeys.size, 2);

  // 少一个实例：未被 trace 认领的 page 实例仍保持缺 trace
  const missing = makeExpandedFixture({ owners: ['ownerA', 'ownerB'], metaOwners: ['ownerA'] });
  const missingModel = buildRotationExpectations({ inventory: missing.inventory, end: 'mobile',
    metaNodes: missing.meta.nodes, assets: [], viewport });
  const missingFacts = syntheticChecksAndDomFacts(missingModel);
  const missingVerdict = judgeRotationInstanceClaims({ model: missingModel, ...missingFacts });
  const missingTargets = missingModel.expectedTargets.filter((target) => target.nodeId.startsWith('I')
    && !target.hasMeta && !missingVerdict.validPageKeys.has(target.key));
  assert.equal(missingTargets.length, 1, '少一个实例必须留下 expected-measurable-missing-trace');
  assert.equal(missingTargets[0].nodeId, 'IownerB;masterText');

  // 错 owner：trace 指到另一 owner 的源实例，必须报错且不得认领
  const wrong = makeExpandedFixture({ owners: ['ownerA', 'ownerB'], metaOwners: ['ownerA'], wrongOwnerFor: 'ownerA' });
  const wrongModel = buildRotationExpectations({ inventory: wrong.inventory, end: 'mobile',
    metaNodes: wrong.meta.nodes, assets: [], viewport });
  assert.equal(wrongModel.claims.length, 0);
  assert.ok(wrongModel.issues.some((item) => /cross-owner|trace-mismatch|owner/.test(item.reason)), JSON.stringify(wrongModel.issues));

  // 同一实例被两条 trace 重复认领：歧义必须判红
  const duplicate = makeExpandedFixture({ owners: ['ownerA'], metaOwners: ['ownerA'], duplicateFor: 'ownerA' });
  const duplicateModel = buildRotationExpectations({ inventory: duplicate.inventory, end: 'mobile',
    metaNodes: duplicate.meta.nodes, assets: [], viewport });
  assert.equal(duplicateModel.claims.length, 0);
  assert.ok(duplicateModel.issues.some((item) => item.reason === 'instance-claim-duplicate'));

  // 独立源坐标核对实例 pageBox：实例坐标偏移必须判红
  const badBox = makeExpandedFixture({ owners: ['ownerA'], metaOwners: ['ownerA'], pageBoxShift: 5 });
  const badBoxModel = buildRotationExpectations({ inventory: badBox.inventory, end: 'mobile',
    metaNodes: badBox.meta.nodes, assets: [], viewport });
  assert.equal(badBoxModel.claims.length, 0);
  assert.ok(badBoxModel.issues.some((item) => item.reason === 'instance-pagebox-mismatch'));

  // 运行期：容器归属错、重复 DOM、实际几何角点错都必须拒绝认领
  const wrongContainer = syntheticChecksAndDomFacts(positiveModel, {}, {
    'target-dom-ownerA': { inContainer: false, containerUnderOwner: false },
  });
  const wrongContainerVerdict = judgeRotationInstanceClaims({ model: positiveModel, ...wrongContainer });
  assert.ok(wrongContainerVerdict.failures.some((item) => item.domId === 'target-dom-ownerA' && item.reason === 'instance-owner-container'));
  assert.equal(wrongContainerVerdict.validPageKeys.size, 1);

  const duplicateDom = syntheticChecksAndDomFacts(positiveModel, {}, { 'target-dom-ownerA': { count: 2 } });
  const duplicateDomVerdict = judgeRotationInstanceClaims({ model: positiveModel, ...duplicateDom });
  assert.ok(duplicateDomVerdict.failures.some((item) => item.reason === 'instance-dom-not-unique'));

  const badGeometry = syntheticChecksAndDomFacts(positiveModel);
  const targetCheck = badGeometry.checks.find((item) => item.id === 'target-dom-ownerA');
  targetCheck.geometry.corners[0].x += 8;
  const badGeometryVerdict = judgeRotationInstanceClaims({ model: positiveModel, ...badGeometry });
  assert.ok(badGeometryVerdict.failures.some((item) => item.reason === 'instance-geometry-evidence'));
  assert.equal(badGeometryVerdict.validPageKeys.size, 1);
});

test('无 page 副本的多 owner 展开：独立 owner+variant 框认领，篡改/清空/歧义/丢行均判红', () => {
  const viewport = { width: 750, height: 1624 };
  const positive = makeExpandedFixture({ owners: ['ownerA', 'ownerB'], metaOwners: ['ownerA', 'ownerB'], pageCopies: false });
  const positiveModel = buildRotationExpectations({ inventory: positive.inventory, end: 'mobile',
    metaNodes: positive.meta.nodes, assets: [], viewport });
  assert.deepEqual(positiveModel.issues, []);
  assert.equal(positiveModel.claims.length, 2, '无副本 owner 也必须各自认领');
  assert.equal(positiveModel.byDom.size, 2);
  assert.equal(new Set(positiveModel.claims.map((claim) => claim.pageKey)).size, 2);
  assert.equal(positiveModel.claims.every((claim) => claim.pageNodeId === null), true);
  const expandedTargets = positiveModel.expectedTargets.filter((target) => target.expanded);
  assert.equal(expandedTargets.length, 2, '无副本 owner 也必须进入缺目标检查');
  assert.ok(expandedTargets.every((target) => target.hasMeta === false));
  const positiveFacts = syntheticChecksAndDomFacts(positiveModel);
  const positiveVerdict = judgeRotationInstanceClaims({ model: positiveModel, ...positiveFacts });
  assert.deepEqual(positiveVerdict.failures, []);
  assert.equal(positiveVerdict.validPageKeys.size, 2);

  // 少一行：未认领 owner 必须缺目标
  const missing = makeExpandedFixture({ owners: ['ownerA', 'ownerB'], metaOwners: ['ownerA'], pageCopies: false });
  const missingModel = buildRotationExpectations({ inventory: missing.inventory, end: 'mobile',
    metaNodes: missing.meta.nodes, assets: [], viewport });
  assert.equal(missingModel.claims.length, 1);
  const missingTargets = missingModel.expectedTargets.filter((target) => target.expanded && !target.hasMeta
    && !missingModel.claims.some((claim) => claim.pageKey === target.key));
  assert.equal(missingTargets.length, 1);

  // 清空 hiddenOverlay 必须失败
  const cleared = makeExpandedFixture({ owners: ['ownerA'], metaOwners: ['ownerA'], pageCopies: false });
  for (const row of cleared.meta.nodes) if (row.scope === 'component-set:cs') delete row.hiddenOverlay;
  const clearedModel = buildRotationExpectations({ inventory: cleared.inventory, end: 'mobile',
    metaNodes: cleared.meta.nodes, assets: [], viewport });
  assert.equal(clearedModel.claims.length, 0);
  assert.ok(clearedModel.issues.some((item) => item.reason === 'instance-overlay-missing'));

  // 篡改 ownerNodeId（指到另一 owner）必须失败
  const wrongOwner = makeExpandedFixture({ owners: ['ownerA', 'ownerB'], metaOwners: ['ownerA'], pageCopies: false });
  for (const row of wrongOwner.meta.nodes) if (row.scope === 'component-set:cs') row.hiddenOverlay.ownerNodeId = 'ownerB';
  const wrongOwnerModel = buildRotationExpectations({ inventory: wrongOwner.inventory, end: 'mobile',
    metaNodes: wrongOwner.meta.nodes, assets: [], viewport });
  assert.equal(wrongOwnerModel.claims.length, 0);
  assert.ok(wrongOwnerModel.issues.some((item) => /instance-pagebox-mismatch|instance-owner/.test(item.reason)));

  // 篡改 variantNodeId 必须失败
  const wrongVariant = makeExpandedFixture({ owners: ['ownerA'], metaOwners: ['ownerA'], pageCopies: false });
  for (const row of wrongVariant.meta.nodes) if (row.scope === 'component-set:cs') row.hiddenOverlay.variantNodeId = 'otherVariant';
  const wrongVariantModel = buildRotationExpectations({ inventory: wrongVariant.inventory, end: 'mobile',
    metaNodes: wrongVariant.meta.nodes, assets: [], viewport });
  assert.equal(wrongVariantModel.claims.length, 0);
  assert.ok(wrongVariantModel.issues.some((item) => /instance-overlay-variant-mismatch|instance-variant/.test(item.reason)));

  // 篡改实例坐标必须失败
  const badBox = makeExpandedFixture({ owners: ['ownerA'], metaOwners: ['ownerA'], pageCopies: false, pageBoxShift: 4 });
  const badBoxModel = buildRotationExpectations({ inventory: badBox.inventory, end: 'mobile',
    metaNodes: badBox.meta.nodes, assets: [], viewport });
  assert.equal(badBoxModel.claims.length, 0);
  assert.ok(badBoxModel.issues.some((item) => item.reason === 'instance-pagebox-mismatch'));

  // dropmenu 展开行伪造面板字段仍不得转模式，必须红
  const forgedPanel = makeExpandedFixture({ owners: ['ownerA'], metaOwners: ['ownerA'], pageCopies: false });
  const forgedRow = forgedPanel.meta.nodes.find((row) => row.scope === 'component-set:cs');
  forgedRow.panelOwnerDomId = 'other-owner';
  const forgedPanelModel = buildRotationExpectations({ inventory: forgedPanel.inventory, end: 'mobile',
    metaNodes: forgedPanel.meta.nodes, assets: [], viewport });
  assert.equal(forgedPanelModel.claims.length, 0);
  assert.ok(forgedPanelModel.issues.some((item) => item.reason === 'instance-mode-mismatch'));

  // 同 owner 重复行：歧义失败
  const duplicate = makeExpandedFixture({ owners: ['ownerA'], metaOwners: ['ownerA'], pageCopies: false, duplicateFor: 'ownerA' });
  const duplicateModel = buildRotationExpectations({ inventory: duplicate.inventory, end: 'mobile',
    metaNodes: duplicate.meta.nodes, assets: [], viewport });
  assert.equal(duplicateModel.claims.length, 0);
  assert.ok(duplicateModel.issues.some((item) => item.reason === 'instance-claim-duplicate'));
});

test('移动端 modal 旋转文本：以 modal 根为坐标系，隐藏隔离/激活及篡改 Chromium 反例', { skip: skipWithoutPlaywright() }, async () => {
  const stageBox = rect(0, 0, 750, 1334);
  const modalBox = rect(0, 0, 750, 1334);
  const angle = PI / 6, L = rot(angle);
  const placed = placeBox({ x: 210, y: 460 }, 80, 24, L);
  const modalScope = 'modal:modalRoot';
  const sec = { id: 'sec', scope: 'page', role: 'sec', type: 'FRAME', status: 'determined', label: '1',
    parentId: null, ancestorIds: [], box: stageBox, pageBox: stageBox, parentBox: stageBox };
  const modalNodes = [
    { id: 'modalRoot', scope: modalScope, role: 'modal', type: 'FRAME', status: 'determined',
      parentId: null, ancestorIds: [], box: modalBox, pageBox: modalBox, parentBox: modalBox },
    { id: 'modalContent', scope: modalScope, role: 'grp', type: 'FRAME', status: 'determined',
      parentId: 'modalRoot', ancestorIds: ['modalRoot'], box: modalBox, pageBox: modalBox, parentBox: modalBox },
    { id: 'modalText', scope: modalScope, role: 'copy', type: 'TEXT', status: 'determined',
      parentId: 'modalContent', ancestorIds: ['modalRoot', 'modalContent'], localSize: { w: 80, h: 24 }, rotation: angle,
      text: { characters: 'Hi', fontSize: 20, lineHeight: 24, fontFamily: 'Face', fontWeight: 400, color: { r: 1, g: 1, b: 1 } },
      box: placed.box, pageBox: placed.box, parentBox: placed.box },
  ];
  const inventory = { nodes: [sec], attachments: { modals: [{ id: 'modalRoot', nodes: modalNodes }] }, relations: [] };
  const viewport = { width: 320, height: 568 };
  const meta = { baseLanguage: 'cn', ends: ['mobile'], tabBindings: [], nodes: [
    { end: 'mobile', scope: 'page', role: 'sec', nodeId: 'sec', domId: 'screen', module: null },
    { end: 'mobile', scope: modalScope, role: 'modal', nodeId: 'modalRoot', domId: 'modal-dom', module: null,
      designBox: modalBox, ancestors: [] },
    { end: 'mobile', scope: modalScope, role: 'copy', nodeId: 'modalText', domId: 'modal-text', module: null,
      designBox: placed.box, ancestors: ['modalRoot', 'modalContent'] },
  ] };
  const model = buildRotationExpectations({ inventory, end: 'mobile', metaNodes: meta.nodes, assets: [], viewport });
  assert.equal(model.issues.length, 0);
  assert.equal(model.byDom.size, 1, '移动端 modal 旋转文本必须进入 byDom');
  const expected = model.byDom.get('modal-text');
  assert.equal(expected.originKind, 'modal');
  assert.equal(expected.modalDomId, 'modal-dom');
  const target = model.expectedTargets.find((item) => item.scope === modalScope && item.nodeId === 'modalText');
  assert.ok(target, 'modal 旋转文本必须进入缺目标检查');
  assert.equal(target.hasMeta, true);
  // 无 trace 时缺目标仍须失败
  const noTrace = buildRotationExpectations({ inventory, end: 'mobile',
    metaNodes: meta.nodes.filter((row) => row.domId !== 'modal-text'), assets: [], viewport });
  assert.ok(noTrace.expectedTargets.some((item) => item.nodeId === 'modalText' && item.hasMeta === false));
  // 有期望却无测量必须失败
  assert.equal(judgeRotationGeometry(expected, null).verdict, false);
  assert.equal(judgeRotationGeometry(expected, { localSize: { w: 0, h: 0 }, linear: expected.linear, corners: [] }).verdict, false);

  const scale = expected.scale;
  const matrix = [L.a, L.b, L.c, L.d].map((n) => Number(n.toFixed(9))).join(', ');
  const left = (placed.box.x + placed.box.w / 2 - (L.a * 40 + L.c * 12)) * scale;
  const top = (placed.box.y + placed.box.h / 2 - (L.b * 40 + L.d * 12)) * scale;
  const html = '<main><div id="modal-dom" class="overlay" data-overlay hidden style="position:fixed;inset:0">'
    + '<div class="overlay-content" style="position:relative;width:750px;height:1334px">'
    + '<div id="modal-layout" class="overlay-layout" style="position:absolute;left:47px;top:33px;width:750px;height:1334px">'
    + '<p id="modal-text" style="position:absolute;margin:0;width:' + (80 * scale).toFixed(4) + 'px;height:' + (24 * scale).toFixed(4)
    + 'px;left:' + left.toFixed(4) + 'px;top:' + top.toFixed(4) + 'px;transform-origin:0 0;transform:matrix(' + matrix + ', 0, 0)">Hi</p>'
    + '</div></div></div></main>';
  const { browser } = await launchChromium();
  try {
    const page = await browser.newPage({ viewport });
    await page.setContent(html);
    const checkRow = async () => (await contentChecks(page, meta, 'mobile')).find((item) => item.id === 'modal-text');
    // 默认隐藏隔离量测 + 原样恢复
    const hiddenRow = await checkRow();
    assert.equal(hiddenRow.geometry.originKind, 'modal');
    assert.equal(hiddenRow.geometry.modalId, 'modal-dom');
    assert.equal(judgeRotationGeometry(expected, hiddenRow.geometry).verdict, true);
    const restored = await page.evaluate(() => {
      const root = document.getElementById('modal-dom');
      return { hidden: root.hasAttribute('hidden'), display: getComputedStyle(root).display };
    });
    assert.equal(restored.hidden, true);
    assert.equal(restored.display, 'none');
    // 激活后仍核对通过（布局在非零偏移 47/33 处）
    await page.evaluate(() => document.getElementById('modal-dom').removeAttribute('hidden'));
    assert.equal(judgeRotationGeometry(expected, (await checkRow()).geometry).verdict, true);

    const applyTransform = async (transform) => {
      await page.evaluate((value) => { document.getElementById('modal-text').style.transform = value; }, transform);
      const row = await checkRow();
      return judgeRotationGeometry(expected, row.geometry).verdict;
    };
    const original = 'matrix(' + matrix + ', 0, 0)';
    assert.equal(await applyTransform('none'), false, '取消旋转必须失败');
    assert.equal(await applyTransform('matrix(' + [L.a, -L.b, -L.c, L.d].map((n) => n.toFixed(9)).join(', ') + ', 0, 0)'), false, '反转必须失败');
    const L2 = rot(2 * angle);
    assert.equal(await applyTransform('matrix(' + [L2.a, L2.b, L2.c, L2.d].map((n) => n.toFixed(9)).join(', ') + ', 0, 0)'), false, '双转必须失败');
    assert.equal(await applyTransform(original), true);
    await page.evaluate(() => { document.getElementById('modal-text').style.left = (parseFloat(document.getElementById('modal-text').style.left) + 7) + 'px'; });
    assert.equal(judgeRotationGeometry(expected, (await checkRow()).geometry).verdict, false, '错位必须失败');
    await page.evaluate((value) => {
      const node = document.getElementById('modal-text');
      node.style.left = (parseFloat(node.style.left) - 7) + 'px';
      node.style.transform = value;
    }, original);
    await page.evaluate(() => document.getElementById('modal-text').remove());
    const missingRow = await checkRow();
    assert.equal(missingRow.matches, 0);
    assert.equal(judgeRotationGeometry(expected, missingRow.geometry).verdict, false, '缺 DOM 必须失败');
  } finally { await browser.close(); }
});

function makeStateFixture({ withMirror = true, ownerRotation = 0, childRotation = PI / 6, relationStatus = 'determined' } = {}) {
  const angle = childRotation, L = rot(angle);
  const sec = { id: 'sec', scope: 'page', role: 'sec', type: 'FRAME', name: 'sec/1', label: '1', status: 'determined',
    parentId: null, ancestorIds: [], box: rect(0, 0, 750, 1624), pageBox: rect(0, 0, 750, 1624), parentBox: rect(0, 0, 750, 1624) };
  const ownerBox = rect(200, 300, 120, 80);
  const owner = { id: 'stateBtn', scope: 'page', role: 'btn', type: 'INSTANCE', name: 'btn/state', status: 'determined',
    parentId: 'sec', ancestorIds: ['sec'], box: ownerBox, pageBox: ownerBox, parentBox: ownerBox, componentId: 'von',
    rotation: ownerRotation,
    bindings: { state: { mapping: { property: 'State', values: { on: 'on', off: 'off' } } } },
    action: { type: 'toggle-state', target: { id: 'stateBtn', scope: 'page' }, property: 'State' } };
  const variantBoxes = { von: rect(20, 20, 120, 80), voff: rect(160, 20, 120, 80) };
  const centers = { von: { x: 80, y: 60 }, voff: { x: 220, y: 60 } };
  const masterNodes = [];
  const mirrorNodes = [];
  const variants = [];
  for (const [vid, face, textId] of [['von', 'on', 'ton'], ['voff', 'off', 'toff']]) {
    const variantBox = variantBoxes[vid];
    const placed = placeBox(centers[vid], 80, 24, L);
    const wrapper = { id: vid, scope: 'component-set:cs', type: 'COMPONENT', name: 'State=' + face, status: 'unknown',
      box: variantBox, pageBox: variantBox, parentBox: variantBox, parentId: 'cs', ancestorIds: ['cs'], componentProperties: {} };
    const text = { id: textId, scope: 'component-set:cs', role: 'copy', type: 'TEXT', name: 'copy/' + textId, status: 'determined',
      parentId: vid, ancestorIds: ['cs', vid], localSize: { w: 80, h: 24 }, rotation: angle,
      text: { characters: 'Hi ' + face, fontSize: 20, lineHeight: 24, fontFamily: 'Face', fontWeight: 400, color: { r: 1, g: 1, b: 1 } },
      box: placed.box, pageBox: placed.box,
      parentBox: { x: placed.box.x - variantBox.x, y: placed.box.y - variantBox.y, w: placed.box.w, h: placed.box.h } };
    masterNodes.push(wrapper, text);
    variants.push({ id: vid, name: 'State=' + face, nodes: [wrapper, text] });
    const mirrorBox = {
      x: ownerBox.x + (placed.box.x - variantBox.x),
      y: ownerBox.y + (placed.box.y - variantBox.y),
      w: placed.box.w, h: placed.box.h,
    };
    if (withMirror) {
      mirrorNodes.push({ id: 'IstateBtn;' + textId, scope: 'page', role: 'copy', type: 'TEXT', name: 'copy/' + textId, status: 'determined',
        parentId: 'stateBtn', ancestorIds: ['sec', 'stateBtn'], localSize: { w: 80, h: 24 }, rotation: angle,
        text: { characters: 'Hi ' + face, fontSize: 20, lineHeight: 24, fontFamily: 'Face', fontWeight: 400, color: { r: 1, g: 1, b: 1 } },
        box: mirrorBox, pageBox: mirrorBox, parentBox: relativeBox(mirrorBox, ownerBox) });
    }
  }
  const setRoot = { id: 'cs', scope: 'component-set:cs', role: 'btn', type: 'COMPONENT_SET', name: 'btn/state', status: 'determined',
    parentId: null, ancestorIds: [], box: rect(0, 0, 300, 120), pageBox: rect(0, 0, 300, 120) };
  const inventory = {
    nodes: [sec, owner, ...mirrorNodes],
    attachments: { componentSets: [{ id: 'cs', type: 'COMPONENT_SET', name: 'btn/state', nodes: [setRoot, ...masterNodes], variants,
      componentPropertyDefinitions: { State: { type: 'VARIANT', variantOptions: ['on', 'off'] } } }] },
    fonts,
    relations: [{ status: relationStatus, kind: 'instance-uses-variant', from: { id: 'stateBtn', scope: 'page' },
      to: { id: 'von', scope: 'component-set:cs', componentSetId: 'cs' } }],
  };
  return { inventory, withMirror };
}

function makeDeclaredOwnersFixture({ ownerIds = ['btnA'], withMirror = false, axisOptions = ['on', 'off'],
  mappingValues = { on: 'on', off: 'off' }, sameBox = true, mirrorForUnrequested = false } = {}) {
  const angle = PI / 6, L = rot(angle);
  const sec = { id: 'sec', scope: 'page', role: 'sec', type: 'FRAME', name: 'sec/1', label: '1', status: 'determined',
    parentId: null, ancestorIds: [], box: rect(0, 0, 750, 1624), pageBox: rect(0, 0, 750, 1624), parentBox: rect(0, 0, 750, 1624) };
  const owners = [];
  const mirrorNodes = [];
  const relations = [];
  const locations = [];
  const variantBoxes = new Map();
  axisOptions.forEach((face, index) => variantBoxes.set('v' + face, rect(20 + index * 140, 20, 120, 80)));
  const variantData = axisOptions.map((face, index) => {
    const vid = 'v' + face, variantBox = variantBoxes.get(vid);
    const center = { x: variantBox.x + 60, y: variantBox.y + 40 };
    const placed = placeBox(center, 80, 24, L);
    return { face, vid, variantBox, placed, index };
  });
  const masterNodes = [];
  const variants = [];
  for (const { face, vid, variantBox, placed } of variantData) {
    const wrapper = { id: vid, scope: 'component-set:cs', type: 'COMPONENT', name: 'State=' + face, status: 'unknown',
      box: variantBox, pageBox: variantBox, parentBox: variantBox, parentId: 'cs', ancestorIds: ['cs'], componentProperties: {} };
    const textId = 't' + face;
    const text = { id: textId, scope: 'component-set:cs', role: 'copy', type: 'TEXT', name: 'copy/' + textId, status: 'determined',
      parentId: vid, ancestorIds: ['cs', vid], localSize: { w: 80, h: 24 }, rotation: angle,
      text: { characters: 'Hi ' + face, fontSize: 20, lineHeight: 24, fontFamily: 'Face', fontWeight: 400, color: { r: 1, g: 1, b: 1 } },
      box: placed.box, pageBox: placed.box,
      parentBox: { x: placed.box.x - variantBox.x, y: placed.box.y - variantBox.y, w: placed.box.w, h: placed.box.h } };
    masterNodes.push(wrapper, text);
    variants.push({ id: vid, name: 'State=' + face, nodes: [wrapper, text] });
  }
  ownerIds.forEach((ownerId, ownerIndex) => {
    const ownerBox = sameBox ? rect(200, 300, 120, 80) : rect(200 + ownerIndex * 260, 300, 120, 80);
    owners.push({ id: ownerId, scope: 'page', role: 'btn', type: 'INSTANCE', name: 'btn/' + ownerId, status: 'determined',
      parentId: 'sec', ancestorIds: ['sec'], box: ownerBox, pageBox: ownerBox, parentBox: ownerBox, componentId: 'v' + axisOptions[0] });
    relations.push({ status: 'determined', kind: 'instance-uses-variant', from: { id: ownerId, scope: 'page' },
      to: { id: 'v' + axisOptions[0], scope: 'component-set:cs', componentSetId: 'cs' } });
    locations.push({ end: 'mobile', nodeId: ownerId, scope: 'page' });
    if (withMirror) {
      for (const { face, variantBox, placed } of variantData) {
        if (!(face in mappingValues) && !mirrorForUnrequested) continue;
        const mirrorBox = { x: ownerBox.x + (placed.box.x - variantBox.x), y: ownerBox.y + (placed.box.y - variantBox.y),
          w: placed.box.w, h: placed.box.h };
        const textId = 't' + face;
        mirrorNodes.push({ id: 'I' + ownerId + ';' + textId, scope: 'page', role: 'copy', type: 'TEXT', name: 'copy/' + textId, status: 'determined',
          parentId: ownerId, ancestorIds: ['sec', ownerId], localSize: { w: 80, h: 24 }, rotation: angle,
          text: { characters: 'Hi ' + face, fontSize: 20, lineHeight: 24, fontFamily: 'Face', fontWeight: 400, color: { r: 1, g: 1, b: 1 } },
          box: mirrorBox, pageBox: mirrorBox, parentBox: relativeBox(mirrorBox, ownerBox) });
      }
    }
  });
  const setRoot = { id: 'cs', scope: 'component-set:cs', role: 'btn', type: 'COMPONENT_SET', name: 'btn/state', status: 'determined',
    parentId: null, ancestorIds: [], box: rect(0, 0, 300, 120), pageBox: rect(0, 0, 300, 120) };
  const inventory = {
    nodes: [sec, ...owners, ...mirrorNodes],
    attachments: { componentSets: [{ id: 'cs', type: 'COMPONENT_SET', name: 'btn/state', nodes: [setRoot, ...masterNodes], variants,
      componentPropertyDefinitions: { State: { type: 'VARIANT', variantOptions: axisOptions } } }] },
    fonts,
    relations,
  };
  const dataContract = { fields: [{ path: 'demo.state', bindingKind: 'state', target: 'state', valueTypes: ['string'],
    mapping: { property: 'State', values: mappingValues }, locations }] };
  return { inventory, dataContract, ownerIds, axisOptions, mappingValues };
}

function makeDeclaredModalFixture() {
  const base = makeDeclaredOwnersFixture({ ownerIds: ['modalBtn'], withMirror: false });
  const modalScope = 'modal:modalRoot';
  const modalBox = rect(0, 0, 750, 1334);
  const owner = base.inventory.nodes.find((node) => node.id === 'modalBtn');
  owner.scope = modalScope;
  owner.parentId = 'modalRoot';
  owner.ancestorIds = ['modalRoot'];
  owner.box = rect(200, 300, 120, 80); owner.pageBox = owner.box; owner.parentBox = owner.box;
  base.inventory.nodes = base.inventory.nodes.filter((node) => node.id !== 'modalBtn');
  const modalNodes = [
    { id: 'modalRoot', scope: modalScope, role: 'modal', type: 'FRAME', status: 'determined', parentId: null, ancestorIds: [],
      box: modalBox, pageBox: modalBox, parentBox: modalBox },
    { id: 'modalContent', scope: modalScope, role: 'grp', type: 'FRAME', status: 'determined', parentId: 'modalRoot', ancestorIds: ['modalRoot'],
      box: modalBox, pageBox: modalBox, parentBox: modalBox },
    owner,
  ];
  base.inventory.attachments.modals = [{ id: 'modalRoot', nodes: modalNodes }];
  base.inventory.relations = [{ status: 'determined', kind: 'instance-uses-variant', from: { id: 'modalBtn', scope: modalScope },
    to: { id: 'von', scope: 'component-set:cs', componentSetId: 'cs' } }];
  base.dataContract.fields[0].locations = [{ end: 'mobile', nodeId: 'modalBtn', scope: modalScope }];
  return base;
}

function makeModalDeclaredOwnersFixture({ ownerIds = ['modalBtn'], withMirror = true, sameBox = true } = {}) {
  const base = makeDeclaredOwnersFixture({ ownerIds, withMirror, sameBox });
  const modalScope = 'modal:modalRoot';
  const modalBox = rect(0, 0, 750, 1334);
  const owners = base.inventory.nodes.filter((node) => ownerIds.includes(node.id));
  const mirrors = base.inventory.nodes.filter((node) => node.scope === 'page' && String(node.id).startsWith('I'));
  for (const owner of owners) {
    owner.scope = modalScope;
    owner.parentId = 'modalRoot';
    owner.ancestorIds = ['modalRoot'];
  }
  for (const mirror of mirrors) {
    const ownerId = ownerIds.find((id) => String(mirror.id).startsWith('I' + id + ';'));
    mirror.scope = modalScope;
    mirror.parentId = ownerId;
    const owner = owners.find((node) => node.id === ownerId);
    mirror.ancestorIds = ['modalRoot', ownerId];
    mirror.parentBox = relativeBox(mirror.pageBox, owner.pageBox);
  }
  base.inventory.nodes = base.inventory.nodes.filter((node) => node.scope === 'page' && node.id === 'sec');
  base.inventory.attachments.modals = [{ id: 'modalRoot', nodes: [
    { id: 'modalRoot', scope: modalScope, role: 'modal', type: 'FRAME', status: 'determined', parentId: null, ancestorIds: [],
      box: modalBox, pageBox: modalBox, parentBox: modalBox },
    { id: 'modalContent', scope: modalScope, role: 'grp', type: 'FRAME', status: 'determined', parentId: 'modalRoot', ancestorIds: ['modalRoot'],
      box: modalBox, pageBox: modalBox, parentBox: modalBox },
    ...owners, ...mirrors,
  ] }];
  base.inventory.relations = owners.map((owner) => ({ status: 'determined', kind: 'instance-uses-variant',
    from: { id: owner.id, scope: modalScope }, to: { id: 'von', scope: 'component-set:cs', componentSetId: 'cs' } }));
  base.dataContract.fields[0].locations = ownerIds.map((id) => ({ end: 'mobile', nodeId: id, scope: modalScope }));
  base.modalScope = modalScope;
  return base;
}

function makeDeclaredListFixture() {
  const base = makeDeclaredOwnersFixture({ ownerIds: ['listOwner'], withMirror: false });
  const owner = base.inventory.nodes.find((node) => node.id === 'listOwner');
  owner.params = { state: 'tier' };
  const template = { id: 'listTemplate', scope: 'component-set:cs', role: 'item', type: 'INSTANCE', status: 'determined',
    parentId: 'listRoot', ancestorIds: ['cs', 'listRoot'], params: { state: 'tier' },
    box: rect(0, 0, 120, 80), pageBox: rect(0, 0, 120, 80), parentBox: rect(0, 0, 120, 80) };
  base.inventory.attachments.componentSets[0].nodes.push(template);
  base.inventory.relations.push({ status: 'determined', kind: 'instance-uses-variant',
    from: { id: 'listTemplate', scope: 'component-set:cs' },
    to: { id: 'von', scope: 'component-set:cs', componentSetId: 'cs' } });
  base.dataContract.fields = [
    { path: 'demo.items.*.tier', bindingKind: 'state', target: 'state', valueTypes: ['string'],
      mapping: { property: 'State', values: { on: 'on', off: 'off' } },
      locations: [{ end: 'mobile', nodeId: 'listTemplate', scope: 'component-set:cs' }] },
    { path: 'demo.items', bindingKind: 'list', target: 'list', valueTypes: ['array'],
      templateByEnd: { mobile: { id: 'listTemplate', scope: 'component-set:cs' } },
      locations: [{ end: 'mobile', nodeId: 'listOwner', scope: 'page' }] },
  ];
  return base;
}

function makeNestedStateFixture({ outerOwners = ['ownerOuter'], declaration = 'nested', mirrorHost = false,
  mirrorBindings = false, mirrorAction = false, innerRelationStatus = 'determined',
  mirrorText = false, modal = false, innerRotation = PI / 6 } = {}) {
  const ownerScope = modal ? 'modal:modalRoot' : 'page';
  const ownerParent = modal ? 'modalRoot' : 'sec';
  const ownerAncestors = modal ? ['modalRoot'] : ['sec'];
  const angle = innerRotation, L = rot(angle);
  const sec = { id: 'sec', scope: 'page', role: 'sec', type: 'FRAME', name: 'sec/1', label: '1', status: 'determined',
    parentId: null, ancestorIds: [], box: rect(0, 0, 750, 1624), pageBox: rect(0, 0, 750, 1624), parentBox: rect(0, 0, 750, 1624) };
  const outerVariantBox = rect(20, 20, 220, 140);
  const outerVariant = { id: 'vOuterOn', scope: 'component-set:csOuter', role: 'btn', type: 'COMPONENT', name: 'State=on', status: 'determined',
    parentId: 'csOuter', ancestorIds: ['csOuter'], box: outerVariantBox, pageBox: outerVariantBox, parentBox: outerVariantBox, componentProperties: {} };
  const nestedBox = rect(60, 50, 160, 90);
  const nested = { id: 'hostNested', scope: 'component-set:csOuter', role: 'btn', type: 'INSTANCE', name: 'nested', status: 'determined',
    parentId: 'vOuterOn', ancestorIds: ['csOuter', 'vOuterOn'], box: nestedBox, pageBox: nestedBox,
    parentBox: relativeBox(nestedBox, outerVariantBox), componentId: 'vInnerOn' };
  const outerSetRoot = { id: 'csOuter', scope: 'component-set:csOuter', role: 'btn', type: 'COMPONENT_SET', name: 'outer', status: 'determined',
    parentId: null, ancestorIds: [], box: rect(0, 0, 300, 200), pageBox: rect(0, 0, 300, 200) };
  const innerVariantBoxes = { vInnerOn: rect(0, 0, 300, 120), vInnerOff: rect(0, 140, 300, 120) };
  const innerVariants = {};
  const innerNodes = [];
  const innerSetRoot = { id: 'csInner', scope: 'component-set:csInner', role: 'btn', type: 'COMPONENT_SET', name: 'inner', status: 'determined',
    parentId: null, ancestorIds: [], box: rect(0, 0, 320, 280), pageBox: rect(0, 0, 320, 280) };
  const textData = new Map();
  for (const [vid, face, textId] of [['vInnerOn', 'on', 'innerOn'], ['vInnerOff', 'off', 'innerOff']]) {
    const variantBox = innerVariantBoxes[vid];
    const placed = placeBox({ x: 90, y: 60 }, 80, 24, L);
    const variant = { id: vid, scope: 'component-set:csInner', role: 'btn', type: 'COMPONENT', name: 'State=' + face, status: 'determined',
      parentId: 'csInner', ancestorIds: ['csInner'], box: variantBox, pageBox: variantBox, parentBox: variantBox, componentProperties: {} };
    const text = { id: textId, scope: 'component-set:csInner', role: 'copy', type: 'TEXT', name: 'copy/' + textId, status: 'determined',
      parentId: vid, ancestorIds: ['csInner', vid], localSize: { w: 80, h: 24 }, rotation: angle,
      text: { characters: 'Inner ' + face, fontSize: 20, lineHeight: 24, fontFamily: 'Face', fontWeight: 400, color: { r: 1, g: 1, b: 1 } },
      box: placed.box, pageBox: placed.box,
      parentBox: { x: placed.box.x - variantBox.x, y: placed.box.y - variantBox.y, w: placed.box.w, h: placed.box.h } };
    innerNodes.push(variant, text);
    innerVariants[vid] = { id: vid, name: 'State=' + face, nodes: [variant, text] };
    textData.set(face, { textId, variantBox, placed });
  }
  const owners = [];
  const relations = [];
  const mirrorNodes = [];
  const locations = [];
  const ownerBoxes = new Map();
  outerOwners.forEach((ownerId, index) => {
    const ownerBox = rect(400 + index * 260, 500, 200, 120);
    ownerBoxes.set(ownerId, ownerBox);
    owners.push({ id: ownerId, scope: ownerScope, role: 'btn', type: 'INSTANCE', name: 'outer/' + ownerId, status: 'determined',
      parentId: ownerParent, ancestorIds: ownerAncestors, box: ownerBox, pageBox: ownerBox, parentBox: ownerBox,
      localSize: { w: 200, h: 120 }, componentId: 'vOuterOn',
      bindings: { state: { mapping: { property: 'State', values: { on: 'on' } } } } });
    relations.push({ status: 'determined', kind: 'instance-uses-variant', from: { id: ownerId, scope: ownerScope },
      to: { id: 'vOuterOn', scope: 'component-set:csOuter', componentSetId: 'csOuter' } });
    locations.push({ end: 'mobile', nodeId: ownerId, scope: ownerScope });
    const mirrorHostId = 'I' + ownerId + ';hostNested';
    if (mirrorHost || declaration === 'mirror' || mirrorBindings || mirrorAction || mirrorText) {
      const hostMirror = { id: mirrorHostId, scope: ownerScope, role: 'btn', type: 'INSTANCE', name: 'nested/' + ownerId, status: 'determined',
        parentId: ownerId, ancestorIds: [...ownerAncestors, ownerId], box: nestedBox, pageBox: nestedBox, parentBox: relativeBox(nestedBox, ownerBox),
        ...(mirrorBindings ? { bindings: { state: { mapping: { property: 'State', values: { on: 'on', off: 'off' } } } } } : {}),
        ...(mirrorAction ? { action: { type: 'toggle-state', targets: [{ id: 'hostNested', scope: 'component-set:csOuter' }], property: 'State' } } : {}) };
      mirrorNodes.push(hostMirror);
    }
    for (const [face, info] of textData) {
      if (!mirrorText) {
        if (face === 'off' && !mirrorHost) continue;
        if (!mirrorHost && declaration !== 'mirror') continue;
      }
      const offset = { x: nestedBox.x - outerVariantBox.x, y: nestedBox.y - outerVariantBox.y };
      const innerOffset = { x: info.placed.box.x - info.variantBox.x, y: info.placed.box.y - info.variantBox.y };
      const box = { x: ownerBox.x + offset.x + innerOffset.x, y: ownerBox.y + offset.y + innerOffset.y,
        w: info.placed.box.w, h: info.placed.box.h };
      mirrorNodes.push({ id: 'I' + ownerId + ';hostNested;' + info.textId, scope: ownerScope, role: 'copy', type: 'TEXT',
        name: 'copy/' + info.textId, status: 'determined', parentId: mirrorHostId,
        ancestorIds: [...ownerAncestors, ownerId, mirrorHostId],
        localSize: { w: 80, h: 24 }, rotation: angle,
        text: { characters: 'Inner ' + face, fontSize: 20, lineHeight: 24, fontFamily: 'Face', fontWeight: 400, color: { r: 1, g: 1, b: 1 } },
        box, pageBox: box, parentBox: { x: box.x - nestedBox.x, y: box.y - nestedBox.y, w: box.w, h: box.h } });
    }
  });
  relations.push({ status: innerRelationStatus, kind: 'instance-uses-variant',
    from: { id: 'hostNested', scope: 'component-set:csOuter' },
    to: { id: 'vInnerOn', scope: 'component-set:csInner', componentSetId: 'csInner' } });
  const inventory = {
    nodes: modal ? [sec] : [sec, ...owners, ...mirrorNodes],
    attachments: { componentSets: [
      { id: 'csOuter', type: 'COMPONENT_SET', name: 'outer', nodes: [outerSetRoot, outerVariant, nested],
        variants: [{ id: 'vOuterOn', name: 'State=on', nodes: [outerVariant, nested] }],
        componentPropertyDefinitions: { State: { type: 'VARIANT', variantOptions: ['on'] } } },
      { id: 'csInner', type: 'COMPONENT_SET', name: 'inner', nodes: [innerSetRoot, ...innerNodes],
        variants: [innerVariants.vInnerOn, innerVariants.vInnerOff],
        componentPropertyDefinitions: { State: { type: 'VARIANT', variantOptions: ['on', 'off'] } } },
    ] },
    fonts,
    relations,
  };
  if (modal) {
    const modalBox = rect(0, 0, 750, 1334);
    const modalScope = 'modal:modalRoot';
    inventory.attachments.modals = [{ id: 'modalRoot', nodes: [
      { id: 'modalRoot', scope: modalScope, role: 'modal', type: 'FRAME', status: 'determined', parentId: null, ancestorIds: [],
        box: modalBox, pageBox: modalBox, parentBox: modalBox },
      { id: 'modalContent', scope: modalScope, role: 'grp', type: 'FRAME', status: 'determined', parentId: 'modalRoot', ancestorIds: ['modalRoot'],
        box: modalBox, pageBox: modalBox, parentBox: modalBox },
      ...owners, ...mirrorNodes,
    ] }];
  }
  const dataContract = declaration === 'nested' ? { fields: [{ path: 'nested.state', bindingKind: 'state', target: 'state',
    valueTypes: ['string'], mapping: { property: 'State', values: { on: 'on', off: 'off' } },
    locations: [{ end: 'mobile', nodeId: 'hostNested', scope: 'component-set:csOuter' }] }] }
    : declaration === 'mirror' ? { fields: [{ path: 'nested.state', bindingKind: 'state', target: 'state',
      valueTypes: ['string'], mapping: { property: 'State', values: { on: 'on', off: 'off' } },
      locations: outerOwners.map((ownerId) => ({ end: 'mobile', nodeId: 'I' + ownerId + ';hostNested', scope: ownerScope })) }] }
    : null;
  return { inventory, dataContract, outerOwners, textData };
}

function buildPanelPageFixture(ownerRotation, childRotation) {
  const fixture = makePanelFixture();
  const owner = fixture.inventory.nodes.find((node) => node.id === 'switchOwner');
  owner.rotation = ownerRotation;
  owner.pagination = { kind: 'panels', panels: [{ id: 'variant', scope: 'component-set:cs' }] };
  const master = fixture.inventory.attachments.componentSets[0].nodes.find((node) => node.id === 'Iinner;masterText');
  const mirror = fixture.inventory.nodes.find((node) => node.id === 'IswitchOwner;inner;masterText');
  const w = 80, h = 24;
  const mL = rot(childRotation);
  const mLocal = placeBox({ x: 70, y: 60 }, w, h, mL);
  master.rotation = childRotation;
  master.localSize = { w, h };
  master.box = mLocal.box; master.pageBox = mLocal.box;
  master.parentBox = { x: mLocal.box.x - fixture.variantBox.x, y: mLocal.box.y - fixture.variantBox.y, w: mLocal.box.w, h: mLocal.box.h };
  mirror.rotation = childRotation;
  mirror.localSize = { w, h };
  const ownerL = rot(ownerRotation);
  const totalL = mul(ownerL, mL);
  const variantCenter = { x: fixture.variantBox.x + fixture.variantBox.w / 2, y: fixture.variantBox.y + fixture.variantBox.h / 2 };
  const ownerBox = fixture.ownerBox;
  const ownerCenter = { x: ownerBox.x + ownerBox.w / 2, y: ownerBox.y + ownerBox.h / 2 };
  const offset = { x: mLocal.box.x + mLocal.box.w / 2 - variantCenter.x, y: mLocal.box.y + mLocal.box.h / 2 - variantCenter.y };
  const rotated = { x: ownerL.a * offset.x + ownerL.c * offset.y, y: ownerL.b * offset.x + ownerL.d * offset.y };
  const pageCenter = { x: ownerCenter.x + rotated.x, y: ownerCenter.y + rotated.y };
  const corners = [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]]
    .map(([x, y]) => ({ x: pageCenter.x + totalL.a * x + totalL.c * y, y: pageCenter.y + totalL.b * x + totalL.d * y }));
  const xs = corners.map((point) => point.x), ys = corners.map((point) => point.y);
  const mirrorBox = { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
  mirror.box = mirrorBox; mirror.pageBox = mirrorBox;
  mirror.parentBox = { x: mirrorBox.x - ownerBox.x, y: mirrorBox.y - ownerBox.y, w: mirrorBox.w, h: mirrorBox.h };
  const built = buildPage({ baseLanguage: 'cn', ends: ['mobile'], manifest: { fonts: [font], assets: [] }, pairing: {},
    inventories: { mobile: fixture.inventory } });
  const meta = { baseLanguage: 'cn', ends: ['mobile'], nodes: built.trace.nodes, tabBindings: [] };
  const model = buildRotationExpectations({ inventory: fixture.inventory, end: 'mobile', metaNodes: built.trace.nodes,
    assets: [], viewport: { width: 375, height: 812 }, baseLanguage: 'cn' });
  const trace = built.trace.nodes.find((row) => row.nodeId === 'Iinner;masterText');
  return { built, meta, model, trace, fixture };
}

test('buildPage + Chromium D02 面板集成：owner 0/±0.2 正例、容器归属与错位/漏转/双转反例', { skip: skipWithoutPlaywright() }, async () => {
  const viewport = { width: 375, height: 812 };
  for (const [ownerRotation, childRotation] of [[0, PI / 6], [0.2, PI / 6], [-0.2, PI / 6], [0.2, 0]]) {
    const { built, meta, model, trace } = buildPanelPageFixture(ownerRotation, childRotation);
    assert.deepEqual(model.issues, []);
    assert.equal(model.claims.length, 1);
    assert.equal(model.claims[0].containerIsOwner, false);
    await withPage(built, viewport, async (page) => {
      const checks = await contentChecks(page, meta, 'mobile');
      const expected = model.byDom.get(trace.domId);
      const row = checks.find((item) => item.id === trace.domId);
      assert.ok(row?.geometry);
      assert.equal(judgeRotationGeometry(expected, row.geometry).verdict, true);
      const facts = await collectRotationClaimDomFacts(page, model.claims);
      assert.equal(facts[0].inContainer, true);
      assert.equal(facts[0].containerUnderOwner, true);
      const verdict = judgeRotationInstanceClaims({ model, checks, domFacts: facts });
      assert.deepEqual(verdict.failures, []);
      assert.equal(verdict.validPageKeys.size, 1);
      const measure = async () => (await contentChecks(page, meta, 'mobile')).find((item) => item.id === trace.domId);
      const originalStyle = await page.evaluate((id) => document.getElementById(id).getAttribute('style'), trace.domId);
      const restoreStyle = async () => {
        await page.evaluate(({ id, style }) => {
          const node = document.getElementById(id);
          if (style === null) node.removeAttribute('style');
          else node.setAttribute('style', style);
        }, { id: trace.domId, style: originalStyle });
      };
      const setTransform = async (transform) => {
        await restoreStyle();
        await page.evaluate(({ id, transform }) => { document.getElementById(id).style.transform = transform; }, { id: trace.domId, transform });
        return judgeRotationGeometry(expected, (await measure()).geometry).verdict;
      };
      assert.equal(await setTransform('none'), false, '漏转必须失败');
      const linear = expected.linear;
      const doubleAngle = 2 * Math.atan2(linear.b, linear.a);
      const dbl = rot(doubleAngle);
      assert.equal(await setTransform('matrix(' + [dbl.a, dbl.b, dbl.c, dbl.d].map((n) => n.toFixed(9)).join(', ') + ', 0, 0)'), false, '双转必须失败');
      await restoreStyle();
      assert.equal(judgeRotationGeometry(expected, (await measure()).geometry).verdict, true, '恢复原始行内状态后应通过');

      // 用 computed transform 左乘 +7px 平移，注入可靠生效的错位；先验证四角仅 x+7、线性/尺寸不变
      const before = (await measure()).geometry;
      await page.evaluate((id) => {
        const node = document.getElementById(id);
        const computed = getComputedStyle(node).transform;
        node.style.transform = 'translate(7px, 0px)' + (computed && computed !== 'none' ? ' ' + computed : '');
      }, trace.domId);
      const shiftedRow = await measure();
      const shifted = shiftedRow.geometry;
      assert.ok(shifted, '错位注入后必须可量测');
      for (let i = 0; i < 4; i++) {
        assert.ok(Math.abs((shifted.corners[i].x - before.corners[i].x) - 7) <= 0.2,
          '错位注入后每角 x 应 +7：' + JSON.stringify({ before: before.corners[i], shifted: shifted.corners[i] }));
        assert.ok(Math.abs(shifted.corners[i].y - before.corners[i].y) <= 0.2,
          '错位注入后每角 y 应不变：' + JSON.stringify({ before: before.corners[i], shifted: shifted.corners[i] }));
      }
      for (const axis of ['a', 'b', 'c', 'd']) assert.ok(Math.abs(shifted.linear[axis] - before.linear[axis]) <= 1e-4);
      assert.ok(Math.abs(shifted.localSize.w - before.localSize.w) <= 0.05 && Math.abs(shifted.localSize.h - before.localSize.h) <= 0.05);
      assert.equal(judgeRotationGeometry(expected, shifted).verdict, false, '错位必须失败');
      await restoreStyle();
      assert.equal(judgeRotationGeometry(expected, (await measure()).geometry).verdict, true, '错位恢复后应通过');
      await page.evaluate((id) => document.getElementById(id).remove(), trace.domId);
      const missingRow = await measure();
      assert.equal(missingRow.matches, 0);
      assert.equal(judgeRotationGeometry(expected, missingRow.geometry).verdict, false, '缺 DOM 必须失败');
    });
  }
});

test('buildPage 面板负例纯 Node：错属/歧义/缺源/伪造均按唯一实际 trace 具名判红', () => {
  const viewport = { width: 375, height: 812 };
  const base = buildPanelPageFixture(0, PI / 6);
  const targetRows = base.meta.nodes.filter((row) => row.nodeId === 'Iinner;masterText');
  const ownerTraces = base.meta.nodes.filter((row) => (row.scope ?? 'page') === 'page' && row.nodeId === 'switchOwner');
  assert.equal(ownerTraces.length, 1, '前置：唯一 owner trace');
  const ownerDomId = ownerTraces[0].domId;
  const panelTraces = base.meta.nodes.filter((row) => row.scope === 'component-set:cs' && row.panelState && row.panelState.owner === ownerDomId);
  assert.equal(targetRows.length, 1, '前置：唯一目标 trace');
  assert.equal(panelTraces.length, 1, '前置：唯一 panelTrace');
  assert.equal(targetRows[0].panelOwnerDomId, ownerDomId, '前置：目标 panelOwnerDomId 指向实际 owner trace');
  const actualPanelDomId = panelTraces[0].domId;
  assert.ok(actualPanelDomId && actualPanelDomId.trim(), '前置：buildPage 产生非空真实 panel domId');
  assert.equal(base.model.claims.length, 1);
  assert.equal(base.model.claims[0].containerId, actualPanelDomId);
  assert.equal(base.model.byDom.has(targetRows[0].domId), true);
  const targetRow = (meta) => {
    const rows = meta.nodes.filter((row) => row.nodeId === 'Iinner;masterText');
    assert.equal(rows.length, 1, '变异前置：唯一目标 trace');
    return rows[0];
  };
  const cases = [
    ['错属', (meta) => { const row = targetRow(meta); assert.ok(row.panelOwnerDomId); row.panelOwnerDomId = 'wrong-owner'; }, /panel-owner-trace-missing|panel-trace-missing/],
    ['缺 owner', (meta) => { const row = targetRow(meta); assert.ok(row.panelOwnerDomId); delete row.panelOwnerDomId; }, /panel-owner-trace-missing/],
    ['缺源', (meta) => { const row = targetRow(meta); assert.ok(row.sourceNodeId && row.sourceScope); delete row.sourceNodeId; delete row.sourceScope; }, /instance-source/],
    ['伪造 overlay', (meta) => { const row = targetRow(meta); assert.equal(row.hiddenOverlay, undefined); row.hiddenOverlay = { ownerNodeId: 'switchOwner', variantNodeId: 'variant', container: actualPanelDomId, opener: 'x' }; }, /instance-mode-mismatch/],
    ['panelTrace 歧义', (meta) => {
      const traces = meta.nodes.filter((row) => row.scope === 'component-set:cs' && row.panelState && row.panelState.owner === ownerDomId);
      assert.equal(traces.length, 1, '变异前置：唯一 panelTrace');
      meta.nodes.push({ ...traces[0], domId: actualPanelDomId + '-dup' });
      assert.equal(meta.nodes.filter((row) => row.scope === 'component-set:cs' && row.panelState && row.panelState.owner === ownerDomId).length, 2);
    }, /panel-trace-ambiguous/],
  ];
  for (const [name, mutate, pattern] of cases) {
    const metaCopy = JSON.parse(JSON.stringify(base.meta));
    mutate(metaCopy);
    const badModel = buildRotationExpectations({ inventory: base.fixture.inventory, end: 'mobile', metaNodes: metaCopy.nodes, assets: [], viewport });
    assert.equal(badModel.claims.length, 0, name + ' 不得产生 claim');
    assert.ok(badModel.issues.some((item) => pattern.test(item.reason)), name + ' ' + JSON.stringify(badModel.issues));
  }
});

test('auditBrowser D02 成功行带 rotationVerified 证据', { skip: skipWithoutPlaywright() }, async () => {
  const sec = { id: 's', role: 'sec', name: 'sec/1', label: '1', status: 'determined', scope: 'page', type: 'FRAME',
    parentId: null, ancestorIds: [], box: rect(0, 0, 750, 1624), parentBox: rect(0, 0, 750, 1624), pageBox: rect(0, 0, 750, 1624) };
  const angle = PI / 6, L = rot(angle);
  const placed = placeBox({ x: 140, y: 100 }, 80, 24, L);
  const text = { id: 't', role: 'copy', name: 'copy/t', type: 'TEXT', status: 'determined', scope: 'page', parentId: 's',
    ancestorIds: ['s'], box: placed.box, parentBox: placed.box, pageBox: placed.box, localSize: { w: 80, h: 24 }, rotation: angle,
    text: { characters: 'Hello', fontSize: 20, lineHeight: 24, fontFamily: 'Face', fontWeight: 400, color: { r: 1, g: 1, b: 1 } } };
  const inv = { nodes: [sec, text], attachments: {}, fonts, relations: [] };
  const built = buildPage({ baseLanguage: 'cn', ends: ['mobile'], manifest: { fonts: [font], assets: [] }, pairing: {},
    inventories: { mobile: inv } });
  const dir = mkdtempSync(join(tmpdir(), 'rotation-audit-'));
  try {
    for (const [relative, body] of Object.entries(built.files)) {
      const file = join(dir, relative);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, body);
    }
    const config = JSON.parse(JSON.parse(built.files['js/config.js']
      .replace(/^window\.OnePageConfig = JSON\.parse\(/, '').replace(/\);\s*$/, '')));
    const meta = { baseLanguage: 'cn', ends: ['mobile'], nodes: built.trace.nodes, tabBindings: [] };
    const out = await auditBrowser({ root: dir, meta, config, manifest: { fonts: [font], assets: [] }, samples: [],
      referenceCases: [], sourceRails: [], designDialogs: [], capture: null, sourceInventories: { mobile: inv } });
    const domId = built.trace.nodes.find((row) => row.nodeId === 't').domId;
    const row = out.results.find((item) => item.check === 'D02' && item.target === domId);
    assert.equal(row?.status, 'pass');
    assert.equal(row?.detail?.rotationVerified, true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('声明式宿主纯 Node：page/modal/list 无 bindings/action 只登记请求面，缺失冲突/伪造反例均红', () => {
  const viewport = { width: 750, height: 1624 };
  const buildModel = (fixture, meta = null) => {
    const built = buildPage({ baseLanguage: 'cn', ends: ['mobile'], manifest: { fonts: [font], assets: [] }, pairing: {},
      inventories: { mobile: fixture.inventory }, dataContract: fixture.dataContract });
    const model = buildRotationExpectations({ inventory: fixture.inventory, end: 'mobile',
      metaNodes: meta ?? built.trace.nodes, assets: [], viewport, dataContract: fixture.dataContract });
    return { built, model };
  };
  // page：声明请求 on/off；同集多出的 mid 面不被登记，也不得误报
  const page = makeDeclaredOwnersFixture({ ownerIds: ['btnA'], axisOptions: ['on', 'off', 'mid'],
    mappingValues: { on: 'on', off: 'off' } });
  const { built: pageBuilt, model: pageModel } = buildModel(page);
  assert.deepEqual(pageModel.issues, []);
  assert.deepEqual(pageModel.claims.map((claim) => claim.stateFaceValue).sort(), ['off', 'on']);
  assert.equal(pageModel.claims.every((claim) => claim.stateHostAttr === 'btnA' && claim.mode === 'state'), true);
  assert.equal(pageModel.expectedTargets.filter((target) => target.mode === 'state').length, 2);
  // 支持直接传已证明 hosts；直接传双端 dataContract 时不得解析另一端字段而误报
  const proved = proveStateHosts({ inventories: { mobile: page.inventory }, dataContract: page.dataContract });
  const fromProved = buildRotationExpectations({ inventory: page.inventory, end: 'mobile',
    metaNodes: pageBuilt.trace.nodes, assets: [], viewport, provedStateHosts: proved });
  assert.deepEqual(fromProved.issues, []);
  assert.equal(fromProved.claims.length, 2);
  // 直接调用模型未传 dataContract 时，仍按 C2 实际渲染的 owner 投影识别声明式状态面
  const inferredFixture = makeDeclaredOwnersFixture({ ownerIds: ['btnA'], axisOptions: ['on', 'off'] });
  const inferredBuilt = buildPage({ baseLanguage: 'cn', ends: ['mobile'], manifest: { fonts: [font], assets: [] }, pairing: {},
    inventories: { mobile: inferredFixture.inventory }, dataContract: inferredFixture.dataContract });
  const inferred = buildRotationExpectations({ inventory: inferredFixture.inventory, end: 'mobile',
    metaNodes: inferredBuilt.trace.nodes, assets: [], viewport, baseLanguage: 'cn' });
  assert.deepEqual(inferred.issues, []);
  assert.equal(inferred.byDom.size, 2);
  assert.equal(inferred.claims.length, 2);
  assert.equal(inferred.expectedTargets.filter((target) => target.mode === 'state').length, 2);
  const bothEnds = structuredClone(page.dataContract);
  bothEnds.fields.push({ path: 'pc.only.state', bindingKind: 'state', target: 'state', valueTypes: ['string'],
    mapping: { property: 'State', values: { on: 'on', off: 'off' } },
    locations: [{ end: 'pc', nodeId: 'pcMissingNode', scope: 'page' }] });
  const singleEnd = buildRotationExpectations({ inventory: page.inventory, end: 'mobile',
    metaNodes: pageBuilt.trace.nodes, assets: [], viewport, dataContract: bothEnds });
  assert.deepEqual(singleEnd.issues, []);
  assert.equal(singleEnd.claims.length, 2);
  const pageRows = pageBuilt.trace.nodes.filter((row) => row.scope === 'component-set:cs' && row.nodeId === 'tmid');
  assert.ok(pageRows.length >= 1, 'C2 仍画出未请求面，D02 必须忽略它');
  // 伪造 trace 框必须红
  const forgedMeta = JSON.parse(JSON.stringify(pageBuilt.trace.nodes));
  const forgedRow = forgedMeta.find((row) => row.scope === 'component-set:cs' && row.nodeId === 'ton');
  forgedRow.pageDesignBox.x += 9;
  const forged = buildModel(page, forgedMeta).model;
  assert.equal(forged.claims.some((claim) => claim.domId === forgedRow.domId), false);
  assert.ok(forged.issues.some((item) => item.reason === 'instance-pagebox-mismatch' && item.domId === forgedRow.domId));
  // 缺失关系 / 冲突映射不能退回假绿
  const broken = makeDeclaredOwnersFixture({ ownerIds: ['btnA'], axisOptions: ['on', 'off'] });
  broken.inventory.relations = [];
  assert.throws(() => buildModel(broken), /变体集/);
  const conflict = makeDeclaredOwnersFixture({ ownerIds: ['btnA'], axisOptions: ['on', 'off'] });
  conflict.dataContract.fields.push({ ...conflict.dataContract.fields[0], path: 'demo.other.state',
    mapping: { property: 'State', values: { on: 'on', off: 'nope' } } });
  assert.throws(() => buildModel(conflict), /冲突/);

  // modal 声明
  const modal = makeDeclaredModalFixture();
  const { built: modalBuilt, model: modalModel } = buildModel(modal);
  assert.deepEqual(modalModel.issues, []);
  assert.equal(modalModel.claims.length, 2);
  assert.equal(modalModel.claims.every((claim) => claim.stateHostAttr === 'modalBtn'), true);
  assert.ok(modalModel.claims.every((claim) => modalModel.byDom.get(claim.domId)?.originKind === 'modal'));

  // 列表：声明映射 + 模板 params.state / 同集 leafField 请求页面列表项状态
  const list = makeDeclaredListFixture();
  const { built: listBuilt, model: listModel } = buildModel(list);
  assert.deepEqual(listModel.issues, []);
  assert.equal(listModel.claims.length, 2);
  assert.equal(listModel.claims.every((claim) => claim.ownerId === 'listOwner' && claim.stateHostAttr === 'listOwner'), true);
  assert.equal(listModel.expectedTargets.filter((target) => target.mode === 'state').length, 2);
  assert.ok(listBuilt.trace.nodes.filter((row) => row.scope === 'component-set:cs' && row.nodeId.startsWith('t')).length >= 2);
});

test('同集多 owner 状态面纯 Node：无镜像/有镜像各 4 条唯一认领，缺面/串绑/错关系/歧义/伪造均红', () => {
  const viewport = { width: 750, height: 1624 };
  const run = (fixture, meta = null) => {
    const built = buildPage({ baseLanguage: 'cn', ends: ['mobile'], manifest: { fonts: [font], assets: [] }, pairing: {},
      inventories: { mobile: fixture.inventory }, dataContract: fixture.dataContract });
    const model = buildRotationExpectations({ inventory: fixture.inventory, end: 'mobile',
      metaNodes: meta ?? built.trace.nodes, assets: [], viewport, dataContract: fixture.dataContract });
    return { built, model };
  };
  for (const withMirror of [false, true]) {
    const fixture = makeDeclaredOwnersFixture({ ownerIds: ['btnA', 'btnB'], withMirror, sameBox: true });
    const { built, model } = run(fixture);
    assert.deepEqual(model.issues, [], 'withMirror=' + withMirror);
    assert.equal(model.claims.length, 4, '同集 2 owner × on/off 共 4 条');
    assert.equal(model.byDom.size, 4);
    assert.equal(new Set(model.claims.map((claim) => claim.pageKey)).size, 4);
    assert.equal(new Set(model.claims.map((claim) => claim.domId)).size, 4);
    assert.equal(new Set(model.claims.map((claim) => claim.ownerDomId)).size, 2);
    assert.equal(new Set(model.claims.map((claim) => claim.stateFaceValue)).size, 2);
    for (const ownerId of ['btnA', 'btnB']) {
      const owned = model.claims.filter((claim) => claim.ownerId === ownerId);
      assert.deepEqual(owned.map((claim) => claim.stateFaceValue).sort(), ['off', 'on']);
      assert.ok(owned.every((claim) => claim.stateHostAttr === ownerId));
      assert.ok(['x', 'y', 'w', 'h'].every((side) => Math.abs(owned[0].sourceBox[side] - owned[1].sourceBox[side]) < 1e-6),
        '同位置两 owner 推导框一致，但不能据框合并身份');
      for (const claim of owned) {
        if (withMirror) assert.ok(claim.pageNodeId && claim.pageNodeId.startsWith('I' + ownerId + ';'));
        else assert.equal(claim.pageNodeId, null);
        assert.equal(model.byDom.get(claim.domId)?.corners.length, 4);
      }
    }
    assert.equal(model.expectedTargets.filter((target) => target.mode === 'state').length, 4);
    assert.ok(model.claims.every((claim) => model.expectedTargets.some((target) => target.key === claim.pageKey && target.mode === 'state')));

    // 缺一面：只少 off 行也必须缺目标红
    const missingOff = model.claims.find((claim) => claim.ownerId === 'btnA' && claim.stateFaceValue === 'off');
    const missingMeta = JSON.parse(JSON.stringify(built.trace.nodes)).filter((row) => row.domId !== missingOff.domId);
    const missingModel = run(fixture, missingMeta).model;
    assert.equal(missingModel.claims.length, 3);
    const missingTargets = missingModel.expectedTargets.filter((target) => target.mode === 'state' && !target.hasMeta
      && !missingModel.claims.some((claim) => claim.pageKey === target.key));
    assert.ok(missingTargets.length >= 1, '缺一面必须留下未认领目标');

    // 错关系：删除 btnB 的确定关系，声明式证明必须直接失败，不得被 A 顶替或退回假绿
    const broken = makeDeclaredOwnersFixture({ ownerIds: ['btnA', 'btnB'], withMirror, sameBox: true });
    broken.inventory.relations = broken.inventory.relations.filter((relation) => relation.from.id !== 'btnB');
    assert.throws(() => run(broken, built.trace.nodes), /变体集/);

    // 伪造 owner trace domId：所选 proj 找不到唯一 owner trace 必须红
    const forgedTraceMeta = JSON.parse(JSON.stringify(built.trace.nodes));
    const ownerBTrace = forgedTraceMeta.find((row) => row.scope === 'page' && row.nodeId === 'btnB');
    ownerBTrace.domId += '-forged';
    const forgedTraceModel = run(fixture, forgedTraceMeta).model;
    assert.equal(forgedTraceModel.claims.filter((claim) => claim.ownerId === 'btnB').length, 0);
    assert.ok(forgedTraceModel.issues.some((item) => item.reason === 'state-host-trace-missing'));

    // 串绑：把 A 的 on 行 domId 改成 B 的 on 行 domId -> 同投影重复/串绑必须红
    const swappedMeta = JSON.parse(JSON.stringify(built.trace.nodes));
    const rowAOn = swappedMeta.find((row) => row.domId === model.claims.find((claim) => claim.ownerId === 'btnA' && claim.stateFaceValue === 'on').domId);
    const rowBOn = swappedMeta.find((row) => row.domId === model.claims.find((claim) => claim.ownerId === 'btnB' && claim.stateFaceValue === 'on').domId);
    rowAOn.domId = rowBOn.domId;
    const swappedModel = run(fixture, swappedMeta).model;
    if (withMirror) assert.ok(swappedModel.issues.some((item) => item.reason === 'instance-source-trace-mismatch'));
    else assert.ok(swappedModel.issues.some((item) => item.reason === 'instance-claim-duplicate'));
    assert.ok(swappedModel.claims.length < 4);

    if (withMirror) {
      // 有镜像时串绑 sourceNodeId 到另一 owner 镜像必须红
      const wrongSourceMeta = JSON.parse(JSON.stringify(built.trace.nodes));
      const row = wrongSourceMeta.find((item) => item.domId === model.claims.find((claim) => claim.ownerId === 'btnA' && claim.stateFaceValue === 'on').domId);
      row.sourceNodeId = 'IbtnB;ton';
      const wrongSource = run(fixture, wrongSourceMeta).model;
      assert.ok(wrongSource.issues.some((item) => item.reason === 'instance-source-trace-mismatch'));
      assert.equal(wrongSource.claims.some((claim) => claim.domId === row.domId), false);
    }
  }
});

test('嵌套状态面纯 Node：data-state-host 优先级、两外 owner 多投影、删关系/缺行/串行均红', () => {
  const viewport = { width: 750, height: 1624 };
  const run = (fixture, meta = null, inventoryOverride = null) => {
    const inventory = inventoryOverride ?? fixture.inventory;
    const built = buildPage({ baseLanguage: 'cn', ends: ['mobile'], manifest: { fonts: [font], assets: [] }, pairing: {},
      inventories: { mobile: inventory }, dataContract: fixture.dataContract });
    const model = buildRotationExpectations({ inventory, end: 'mobile',
      metaNodes: meta ?? built.trace.nodes, assets: [], viewport, dataContract: fixture.dataContract });
    return { built, model };
  };
  const outerPkg = makeNestedStateFixture({ declaration: null, mirrorHost: true, mirrorBindings: false, mirrorAction: true });
  const innerText = outerPkg.textData.get('on');
  const outerOwnerBox = rect(400, 500, 200, 120);
  const outerVariantBox = rect(20, 20, 220, 140);
  const nestedBox = rect(60, 50, 160, 90);
  const expectedOnBox = { x: outerOwnerBox.x + (nestedBox.x - outerVariantBox.x) + (innerText.placed.box.x - innerText.variantBox.x),
    y: outerOwnerBox.y + (nestedBox.y - outerVariantBox.y) + (innerText.placed.box.y - innerText.variantBox.y),
    w: innerText.placed.box.w, h: innerText.placed.box.h };

  // 声明 hostNested 优先；无镜像宿主属性应为 hostNested
  const declared = makeNestedStateFixture({ declaration: 'nested' });
  const declaredRun = run(declared);
  assert.deepEqual(declaredRun.model.issues, []);
  assert.equal(declaredRun.model.claims.length, 2);
  const declaredNoContract = buildRotationExpectations({ inventory: declared.inventory, end: 'mobile',
    metaNodes: declaredRun.built.trace.nodes, assets: [], viewport, baseLanguage: 'cn' });
  assert.deepEqual(declaredNoContract.issues, []);
  assert.equal(declaredNoContract.claims.length, 2);
  assert.equal(declaredNoContract.byDom.size, 2);
  assert.ok(declaredRun.model.claims.every((claim) => claim.ownerId === 'hostNested' && claim.stateHostAttr === 'hostNested'));
  assert.ok(['x', 'y', 'w', 'h'].every((side) => Math.abs(declaredRun.model.claims.find((claim) => claim.stateFaceValue === 'on').sourceBox[side] - expectedOnBox[side]) < 0.01),
    '嵌套框必须由外层 owner 源框逐层推导');
  assert.equal(declaredRun.model.expectedTargets.filter((target) => target.mode === 'state').length, 2);

  // 无声明、镜像无 bindings.state：即使有 action 触发请求，data-state-host 仍应 hostNested
  const noBinding = run(outerPkg);
  assert.deepEqual(noBinding.model.issues, []);
  assert.equal(noBinding.model.claims.length, 2);
  assert.ok(noBinding.model.claims.every((claim) => claim.stateHostAttr === 'hostNested'));

  // 镜像有 bindings.state：只有实现请求且实际渲染时才优先镜像 id
  const withBindingPkg = makeNestedStateFixture({ declaration: null, mirrorHost: true, mirrorBindings: true, mirrorAction: true });
  const withBinding = run(withBindingPkg);
  assert.deepEqual(withBinding.model.issues, []);
  assert.equal(withBinding.model.claims.length, 2);
  assert.ok(withBinding.model.claims.every((claim) => claim.stateHostAttr === 'IownerOuter;hostNested'));

  // 声明 hostNested + 镜像也有 bindings.state：声明 hostRef 优先仍为 hostNested
  const declaredWithBindingPkg = makeNestedStateFixture({ declaration: 'nested', mirrorHost: true, mirrorBindings: true, mirrorAction: true });
  const declaredWithBinding = run(declaredWithBindingPkg);
  assert.deepEqual(declaredWithBinding.model.issues, []);
  assert.ok(declaredWithBinding.model.claims.every((claim) => claim.stateHostAttr === 'hostNested'));

  // 两外 owner：同一内层源 owner 产生两个投影，各自 2 面共 4 条；owner trace 多投影不得误判歧义
  const multiDecl = makeNestedStateFixture({ outerOwners: ['ownerOuter', 'ownerOuterB'], declaration: 'nested' });
  const multiDeclRun = run(multiDecl);
  assert.deepEqual(multiDeclRun.model.issues, []);
  assert.equal(multiDeclRun.model.claims.length, 4);
  assert.equal(new Set(multiDeclRun.model.claims.map((claim) => claim.ownerDomId)).size, 2);
  assert.equal(new Set(multiDeclRun.model.claims.map((claim) => claim.pageKey)).size, 4);
  assert.equal(multiDeclRun.model.byDom.size, 4);
  assert.equal(multiDeclRun.model.expectedTargets.filter((target) => target.mode === 'state').length, 4);
  assert.ok(multiDeclRun.model.claims.every((claim) => claim.stateHostAttr === 'hostNested'));
  assert.ok(multiDeclRun.model.claims.every((claim) => multiDeclRun.model.expectedTargets.some((target) => target.key === claim.pageKey && target.mode === 'state')));

  const multiBind = makeNestedStateFixture({ outerOwners: ['ownerOuter', 'ownerOuterB'], declaration: null,
    mirrorHost: true, mirrorBindings: true, mirrorAction: true });
  const multiBindRun = run(multiBind);
  assert.deepEqual(multiBindRun.model.issues, []);
  assert.equal(multiBindRun.model.claims.length, 4);
  assert.equal(new Set(multiBindRun.model.claims.map((claim) => claim.stateHostAttr)).size, 2);

  // 删除内层确定关系：声明式证明直接失败，旧正例 trace 也不得退回假绿
  const loose = JSON.parse(JSON.stringify(declared.inventory));
  for (const relation of loose.relations) if (relation.from.id === 'hostNested') relation.status = 'unknown';
  assert.throws(() => run(declared, declaredRun.built.trace.nodes, loose), /变体集/);
  // 非声明式 toggle-state/绑定路径删除关系仍保留旧具名 red（不抛异常、claims=0）
  const legacy = makeNestedStateFixture({ declaration: null, mirrorHost: true, mirrorBindings: false, mirrorAction: true });
  const legacyBuilt = run(legacy);
  const legacyLoose = JSON.parse(JSON.stringify(legacy.inventory));
  for (const relation of legacyLoose.relations) if (relation.from.id === 'hostNested') relation.status = 'unknown';
  const legacyModel = buildRotationExpectations({ inventory: legacyLoose, end: 'mobile',
    metaNodes: legacyBuilt.built.trace.nodes, assets: [], viewport });
  assert.equal(legacyModel.claims.length, 0);
  assert.ok(legacyModel.issues.some((item) => item.reason === 'instance-owner-relation-missing'));

  // 少一行：缺一面必须留未认领目标
  const missingMeta = JSON.parse(JSON.stringify(declaredRun.built.trace.nodes))
    .filter((row) => row.domId !== declaredRun.model.claims.find((claim) => claim.stateFaceValue === 'off').domId);
  const missing = run(declared, missingMeta);
  assert.equal(missing.model.claims.length, 1);
  assert.ok(missing.model.expectedTargets.some((target) => target.mode === 'state'
    && !missing.model.claims.some((claim) => claim.pageKey === target.key)));

  // 串行：把两个外层投影的行 domId 互换/重复，必须按完整投影判红而非按框或后缀
  const multiBuilt = multiDeclRun.built;
  const multiModel = multiDeclRun.model;
  const chainDomId = (ownerDomId) => multiModel.claims.find((claim) => claim.ownerDomId === ownerDomId && claim.stateFaceValue === 'on').domId;
  const [ownerDomA, ownerDomB] = [...new Set(multiModel.claims.map((claim) => claim.ownerDomId))];
  const chainMeta = JSON.parse(JSON.stringify(multiBuilt.trace.nodes));
  const rowA = chainMeta.find((row) => row.domId === chainDomId(ownerDomA));
  const rowB = chainMeta.find((row) => row.domId === chainDomId(ownerDomB));
  rowA.domId = rowB.domId;
  const chain = run(multiDecl, chainMeta);
  assert.ok(chain.model.issues.some((item) => ['instance-claim-duplicate', 'instance-pagebox-mismatch', 'instance-source-trace-mismatch'].includes(item.reason)));
  assert.ok(chain.model.claims.length < 4);
});

test('同集多 owner / 嵌套状态面 Chromium D02 集成：无镜像与有镜像各 4 条唯一认领，错宿主 DOM 红', { skip: skipWithoutPlaywright() }, async () => {
  const viewport = { width: 375, height: 812 };
  const cases = [
    ['同集两 owner 无镜像', makeDeclaredOwnersFixture({ ownerIds: ['btnA', 'btnB'], withMirror: false, sameBox: true }), 4],
    ['同集两 owner 有镜像', makeDeclaredOwnersFixture({ ownerIds: ['btnA', 'btnB'], withMirror: true, sameBox: true }), 4],
    ['嵌套双外 owner 多投影', makeNestedStateFixture({ outerOwners: ['ownerOuter', 'ownerOuterB'], declaration: 'nested' }), 4],
  ];
  for (const [label, fixture, expectedCount] of cases) {
    const built = buildPage({ baseLanguage: 'cn', ends: ['mobile'], manifest: { fonts: [font], assets: [] }, pairing: {},
      inventories: { mobile: fixture.inventory }, dataContract: fixture.dataContract });
    const meta = { baseLanguage: 'cn', ends: ['mobile'], nodes: built.trace.nodes, tabBindings: [] };
    const model = buildRotationExpectations({ inventory: fixture.inventory, end: 'mobile',
      metaNodes: built.trace.nodes, assets: [], viewport, dataContract: fixture.dataContract });
    assert.deepEqual(model.issues, [], label);
    assert.equal(model.claims.length, expectedCount, label);
    await withPage(built, viewport, async (page) => {
      const checks = await contentChecks(page, meta, 'mobile');
      const facts = await collectRotationClaimDomFacts(page, model.claims);
      const verdict = judgeRotationInstanceClaims({ model, checks, domFacts: facts });
      assert.deepEqual(verdict.failures, [], label);
      assert.equal(verdict.validPageKeys.size, expectedCount, label);
      for (const claim of model.claims) {
        const row = checks.find((item) => item.id === claim.domId);
        assert.equal(judgeRotationGeometry(model.byDom.get(claim.domId), row.geometry).verdict, true, label + ' ' + claim.domId);
      }
      const hostId = model.claims[0].ownerDomId;
      await page.evaluate((id) => { document.getElementById(id).id = 'renamed-host'; }, hostId);
      const badChecks = await contentChecks(page, meta, 'mobile');
      const badFacts = await collectRotationClaimDomFacts(page, model.claims);
      const badVerdict = judgeRotationInstanceClaims({ model, checks: badChecks, domFacts: badFacts });
      assert.ok(badVerdict.failures.some((item) => item.reason === 'state-host-missing-or-ambiguous' || item.reason === 'state-host-trace-missing'), label);
      assert.ok(badVerdict.validPageKeys.size < expectedCount, label);
      await page.evaluate((id) => { document.getElementById('renamed-host').id = id; }, hostId);
    });
  }
});

test('状态面 Chromium D02 集成：默认隐藏/激活正例与错 face/错主/歧义/缺 DOM 反例', { skip: skipWithoutPlaywright() }, async () => {
  const fixture = makeStateFixture({ withMirror: true });
  const built = buildPage({ baseLanguage: 'cn', ends: ['mobile'], manifest: { fonts: [font], assets: [] }, pairing: {},
    inventories: { mobile: fixture.inventory } });
  const meta = { baseLanguage: 'cn', ends: ['mobile'], nodes: built.trace.nodes, tabBindings: [] };
  const viewport = { width: 375, height: 812 };
  const model = buildRotationExpectations({ inventory: fixture.inventory, end: 'mobile',
    metaNodes: built.trace.nodes, assets: [], viewport, baseLanguage: 'cn' });
  assert.deepEqual(model.issues, []);
  assert.equal(model.claims.length, 2);
  const claimFor = (value) => model.claims.find((claim) => claim.stateFaceValue === value);
  const domOf = (nodeId) => built.trace.nodes.find((row) => row.scope === 'component-set:cs' && row.nodeId === nodeId).domId;
  const onDom = domOf('ton');
  const offDom = domOf('toff');
  const hostDomId = model.claims[0].ownerDomId;
  await withPage(built, viewport, async (page) => {
    const inspect = async () => {
      const checks = await contentChecks(page, meta, 'mobile');
      const facts = await collectRotationClaimDomFacts(page, model.claims);
      const verdict = judgeRotationInstanceClaims({ model, checks, domFacts: facts });
      return { checks, facts, verdict };
    };
    const hostSnapshot = () => page.evaluate((id) => {
      const host = document.getElementById(id);
      return {
        state: host.getAttribute('data-state'),
        stateHost: host.getAttribute('data-state-host'),
        hidden: host.getAttribute('hidden'),
        inert: host.getAttribute('inert'),
        style: host.getAttribute('style'),
        faces: [...host.children].filter((child) => child.classList.contains('variant-face')
          && child.hasAttribute('data-variant-value')).map((face) => ({
          value: face.getAttribute('data-variant-value'),
          hidden: face.getAttribute('hidden'),
          inert: face.getAttribute('inert'),
          style: face.getAttribute('style'),
        })),
      };
    }, hostDomId);
    const sameCorners = (left, right) => left.corners.every((corner, index) =>
      Math.abs(corner.x - right.corners[index].x) <= 0.05 && Math.abs(corner.y - right.corners[index].y) <= 0.05);
    // 默认初始 on 面可见、off 面隐藏；隔离量测仍通过两面，且宿主/host/face 原属性逐项恢复
    const initialSnapshot = await hostSnapshot();
    let state = await inspect();
    assert.deepEqual(await hostSnapshot(), initialSnapshot, '隔离测量后宿主与 face 属性必须逐项恢复');
    assert.deepEqual(state.verdict.failures, []);
    assert.equal(state.verdict.validPageKeys.size, 2);
    const initialOn = state.facts.find((fact) => fact.domId === onDom).state;
    const initialOff = state.facts.find((fact) => fact.domId === offDom).state;
    assert.equal(initialOn.faceHidden, false);
    assert.equal(initialOff.faceHidden, true);
    for (const claim of model.claims) {
      const row = state.checks.find((item) => item.id === claim.domId);
      assert.equal(judgeRotationGeometry(model.byDom.get(claim.domId), row.geometry).verdict, true);
    }
    const initialGeometry = {
      on: state.checks.find((item) => item.id === onDom).geometry,
      off: state.checks.find((item) => item.id === offDom).geometry,
    };
    // 激活 off 面后核对仍通过；隐藏 on 面隔离量测的四角必须与初始真实可见单面一致
    await page.evaluate((id) => {
      const host = document.getElementById(id);
      host.setAttribute('data-state', 'off');
      for (const face of host.querySelectorAll(':scope > .variant-face')) {
        const show = face.getAttribute('data-variant-value') === 'off';
        face.toggleAttribute('hidden', !show);
        face.toggleAttribute('inert', !show);
      }
    }, hostDomId);
    const activeSnapshot = await hostSnapshot();
    state = await inspect();
    assert.deepEqual(await hostSnapshot(), activeSnapshot, '激活态隔离测量后宿主与 face 属性必须逐项恢复');
    assert.deepEqual(state.verdict.failures, []);
    assert.equal(state.verdict.validPageKeys.size, 2);
    assert.equal(state.facts.find((fact) => fact.domId === offDom).state.faceHidden, false);
    assert.equal(state.facts.find((fact) => fact.domId === onDom).state.faceHidden, true);
    const activeGeometry = {
      on: state.checks.find((item) => item.id === onDom).geometry,
      off: state.checks.find((item) => item.id === offDom).geometry,
    };
    assert.ok(sameCorners(initialGeometry.off, activeGeometry.off), '隐藏 off 面隔离量测四角必须与激活后真实单面一致');
    assert.ok(sameCorners(initialGeometry.on, activeGeometry.on), '隐藏 on 面隔离量测四角必须与初始真实单面一致');

    // 真实错位（computed transform 左乘 +7px）仍必须失败，并核验四角仅 x+7
    const offStyleBefore = await page.evaluate((id) => document.getElementById(id).getAttribute('style'), offDom);
    await page.evaluate((id) => {
      const node = document.getElementById(id);
      const computed = getComputedStyle(node).transform;
      node.style.transform = 'translate(7px, 0px)' + (computed && computed !== 'none' ? ' ' + computed : '');
    }, offDom);
    const shiftedState = await inspect();
    const shiftedGeometry = shiftedState.checks.find((item) => item.id === offDom).geometry;
    for (let i = 0; i < 4; i++) {
      assert.ok(Math.abs((shiftedGeometry.corners[i].x - activeGeometry.off.corners[i].x) - 7) <= 0.2);
      assert.ok(Math.abs(shiftedGeometry.corners[i].y - activeGeometry.off.corners[i].y) <= 0.2);
    }
    assert.equal(judgeRotationGeometry(model.byDom.get(offDom), shiftedGeometry).verdict, false, '错位必须失败');
    await page.evaluate(({ id, style }) => {
      const node = document.getElementById(id);
      if (style === null) node.removeAttribute('style');
      else node.setAttribute('style', style);
    }, { id: offDom, style: offStyleBefore });
    state = await inspect();
    assert.equal(judgeRotationGeometry(model.byDom.get(offDom),
      state.checks.find((item) => item.id === offDom).geometry).verdict, true, '错位恢复后必须通过');

    // 错 face 值
    await page.evaluate((id) => { document.getElementById(id).closest('.variant-face').setAttribute('data-variant-value', 'bogus'); }, onDom);
    state = await inspect();
    assert.ok(state.verdict.failures.some((item) => item.reason === 'state-face-wrong-value'));
    await page.evaluate((id) => { document.getElementById(id).closest('.variant-face').setAttribute('data-variant-value', 'on'); }, onDom);
    // 错 host 属性 / 错 host id
    await page.evaluate((id) => { document.getElementById(id).setAttribute('data-state-host', 'other'); }, hostDomId);
    state = await inspect();
    assert.ok(state.verdict.failures.some((item) => item.reason === 'state-host-attr-mismatch'));
    await page.evaluate(({ id, value }) => { document.getElementById(id).setAttribute('data-state-host', value); }, { id: hostDomId, value: 'stateBtn' });
    await page.evaluate((id) => { document.getElementById(id).id = 'renamed-host'; }, hostDomId);
    state = await inspect();
    assert.ok(state.verdict.failures.some((item) => item.reason === 'state-host-missing-or-ambiguous'));
    await page.evaluate(({ id, old }) => { document.getElementById(id).id = old; }, { id: 'renamed-host', old: hostDomId });
    // face 歧义（同一 host 出现两个同值直接面）
    await page.evaluate((id) => {
      const host = document.getElementById(id);
      const dup = document.createElement('div');
      dup.className = 'variant-face';
      dup.setAttribute('data-variant-value', 'on');
      dup.setAttribute('hidden', '');
      dup.id = 'duplicate-on-face';
      host.appendChild(dup);
    }, hostDomId);
    state = await inspect();
    assert.ok(state.verdict.failures.some((item) => item.reason === 'state-face-ambiguous'));
    await page.evaluate(() => document.getElementById('duplicate-on-face')?.remove());
    // 缺 DOM
    await page.evaluate((id) => document.getElementById(id).remove(), onDom);
    state = await inspect();
    assert.equal(state.checks.find((item) => item.id === onDom).matches, 0);
    assert.ok(state.verdict.failures.some((item) => item.domId === onDom));
    assert.equal(judgeRotationGeometry(model.byDom.get(onDom), state.checks.find((item) => item.id === onDom).geometry).verdict, false);
  });
});

function makePanelFixture() {
  const angle = PI / 6, L = rot(angle);
  const variantBox = rect(20, 20, 160, 120);
  const ownerBox = rect(200, 300, 160, 120);
  const masterLocal = placeBox({ x: 70, y: 60 }, 80, 24, L);
  const mirrorBox = {
    x: ownerBox.x + (masterLocal.box.x - variantBox.x),
    y: ownerBox.y + (masterLocal.box.y - variantBox.y),
    w: masterLocal.box.w, h: masterLocal.box.h,
  };
  const sec = { id: 'sec', scope: 'page', role: 'sec', type: 'FRAME', status: 'determined',
    parentId: null, ancestorIds: [], box: rect(0, 0, 750, 1334), pageBox: rect(0, 0, 750, 1334) };
  const owner = { id: 'switchOwner', scope: 'page', role: 'switch', type: 'INSTANCE', status: 'determined',
    parentId: 'sec', ancestorIds: ['sec'], box: ownerBox, pageBox: ownerBox, parentBox: ownerBox,
    localSize: { w: ownerBox.w, h: ownerBox.h }, componentId: 'variant' };
  const wrapper = { id: 'Iinner;wrapper', scope: 'component-set:cs', type: 'FRAME', status: 'determined',
    parentId: 'variant', ancestorIds: ['cs', 'variant'], box: rect(20, 20, 160, 120), pageBox: rect(20, 20, 160, 120), parentBox: rect(0, 0, 160, 120) };
  const master = { id: 'Iinner;masterText', scope: 'component-set:cs', role: 'copy', type: 'TEXT', status: 'determined',
    parentId: 'Iinner;wrapper', ancestorIds: ['cs', 'variant', 'Iinner;wrapper'], localSize: { w: 80, h: 24 }, rotation: angle,
    text: { characters: 'Hi', fontSize: 20, lineHeight: 24, fontFamily: 'Face', fontWeight: 400, color: { r: 1, g: 1, b: 1 } },
    box: masterLocal.box, pageBox: masterLocal.box,
    parentBox: { x: masterLocal.box.x - wrapper.pageBox.x, y: masterLocal.box.y - wrapper.pageBox.y, w: masterLocal.box.w, h: masterLocal.box.h } };
  const mirror = { id: 'IswitchOwner;inner;masterText', scope: 'page', role: 'copy', type: 'TEXT', status: 'determined',
    parentId: 'switchOwner', ancestorIds: ['sec', 'switchOwner'], localSize: { w: 80, h: 24 }, rotation: angle,
    text: { characters: 'Hi', fontSize: 20, lineHeight: 24, fontFamily: 'Face', fontWeight: 400, color: { r: 1, g: 1, b: 1 } },
    box: mirrorBox, pageBox: mirrorBox, parentBox: relativeBox(mirrorBox, ownerBox) };
  const componentNodes = [
    { id: 'cs', scope: 'component-set:cs', role: 'switch', type: 'COMPONENT_SET', status: 'determined',
      parentId: null, ancestorIds: [], box: rect(0, 0, 200, 160), pageBox: rect(0, 0, 200, 160) },
    { id: 'variant', scope: 'component-set:cs', role: null, type: 'COMPONENT', status: 'determined',
      parentId: 'cs', ancestorIds: ['cs'], box: variantBox, pageBox: variantBox, parentBox: variantBox },
    wrapper, master,
  ];
  const inventory = {
    nodes: [sec, owner, mirror],
    attachments: { componentSets: [{ id: 'cs', type: 'COMPONENT_SET', nodes: componentNodes,
      variants: [{ id: 'variant', name: 'State=on', nodes: componentNodes }] }] },
    relations: [
      { kind: 'instance-uses-variant', status: 'determined', evidence: 'test:switch',
        from: { id: 'switchOwner', scope: 'page' }, to: { id: 'variant', scope: 'component-set:cs', componentSetId: 'cs' } },
      { kind: 'component-set-has-variant', status: 'determined', evidence: 'test:set',
        from: { id: 'cs', scope: 'component-set:cs' }, to: { id: 'variant', scope: 'component-set:cs' } },
    ],
  };
  const meta = { baseLanguage: 'cn', ends: ['mobile'], tabBindings: [], nodes: [
    { end: 'mobile', scope: 'page', role: 'sec', nodeId: 'sec', domId: 'screen', module: null },
    { end: 'mobile', scope: 'page', role: 'switch', nodeId: 'switchOwner', domId: 'switch-owner', module: 'sec' },
    { end: 'mobile', scope: 'component-set:cs', role: null, nodeId: 'variant', domId: 'panel-root', module: 'sec',
      panelOwnerDomId: 'switch-owner', panelState: { owner: 'switch-owner', logicalKey: 'panel-root', index: 0, initial: true },
      pageDesignBox: { x: ownerBox.x, y: ownerBox.y, w: variantBox.w, h: variantBox.h } },
    { end: 'mobile', scope: 'component-set:cs', role: 'copy', nodeId: 'Iinner;masterText',
      domId: 'panel-copy', module: 'sec', designBox: masterLocal.box, pageDesignBox: mirrorBox,
      panelOwnerDomId: 'switch-owner', ancestors: ['cs', 'variant', 'Iinner;wrapper'],
      sourceNodeId: 'IswitchOwner;inner;masterText', sourceScope: 'page' },
  ] };
  return { inventory, meta, master, mirror, owner, variant: componentNodes[1], variantBox, ownerBox, masterLocal, mirrorBox, L, angle };
}

test('非 overlay 合法面板：面板 owner/panelTrace/镜像规范匹配正例与错属/歧义/缺源/伪造反例', () => {
  const viewport = { width: 750, height: 1334 };
  const fixture = makePanelFixture();
  const positive = buildRotationExpectations({ inventory: fixture.inventory, end: 'mobile',
    metaNodes: fixture.meta.nodes, assets: [], viewport });
  assert.deepEqual(positive.issues, []);
  assert.equal(positive.claims.length, 1);
  const claim = positive.claims[0];
  assert.equal(claim.mode, 'panel');
  assert.equal(claim.requiresOpener, false);
  assert.equal(claim.containerId, 'panel-root');
  assert.equal(claim.pageNodeId, fixture.mirror.id, '嵌套内层 I 镜像必须规范匹配');
  const expected = positive.byDom.get('panel-copy');
  assert.ok(expected);
  const checks = [{ id: 'panel-copy', matches: 1, geometry: {
    localSize: { w: expected.size.w, h: expected.size.h }, linear: { ...expected.linear },
    corners: expected.corners.map((point) => ({ ...point })), sectionId: 'screen', originKind: 'screen', visible: true,
  } }];
  const facts = [{ domId: 'panel-copy', exists: true, count: 1, inContainer: true, containerExists: true,
    openerExists: false, ownerExists: true, containerUnderOwner: true, openerUnderOwner: false }];
  const verdict = judgeRotationInstanceClaims({ model: positive, checks, domFacts: facts });
  assert.deepEqual(verdict.failures, []);
  assert.equal(verdict.validPageKeys.size, 1);
  // 面板容器实际 DOM 归属错误必须拒绝
  const badContainer = judgeRotationInstanceClaims({ model: positive, checks,
    domFacts: [{ ...facts[0], containerUnderOwner: false }] });
  assert.ok(badContainer.failures.some((item) => item.reason === 'instance-owner-container'));

  // 删 panelOwnerDomId / 错属 / 缺 panelTrace
  const noOwner = JSON.parse(JSON.stringify(fixture));
  const targetRow = noOwner.meta.nodes.find((row) => row.domId === 'panel-copy');
  delete targetRow.panelOwnerDomId;
  const noOwnerModel = buildRotationExpectations({ inventory: noOwner.inventory, end: 'mobile',
    metaNodes: noOwner.meta.nodes, assets: [], viewport });
  assert.equal(noOwnerModel.claims.length, 0);
  assert.ok(noOwnerModel.issues.some((item) => item.reason === 'panel-owner-trace-missing'));
  assert.equal(noOwnerModel.byDom.size, 0);

  const wrongOwner = JSON.parse(JSON.stringify(fixture));
  wrongOwner.meta.nodes.find((row) => row.domId === 'panel-copy').panelOwnerDomId = 'other-owner';
  const wrongOwnerModel = buildRotationExpectations({ inventory: wrongOwner.inventory, end: 'mobile',
    metaNodes: wrongOwner.meta.nodes, assets: [], viewport });
  assert.equal(wrongOwnerModel.claims.length, 0);
  assert.ok(wrongOwnerModel.issues.some((item) => item.reason === 'panel-owner-trace-missing'));

  const duplicateOwnerTrace = JSON.parse(JSON.stringify(fixture));
  duplicateOwnerTrace.meta.nodes.push({ ...duplicateOwnerTrace.meta.nodes.find((row) => row.domId === 'switch-owner') });
  const duplicateOwnerModel = buildRotationExpectations({ inventory: duplicateOwnerTrace.inventory, end: 'mobile',
    metaNodes: duplicateOwnerTrace.meta.nodes, assets: [], viewport });
  assert.equal(duplicateOwnerModel.claims.length, 0);
  assert.ok(duplicateOwnerModel.issues.some((item) => item.reason === 'panel-owner-trace-ambiguous'));

  const missingPanelTrace = JSON.parse(JSON.stringify(fixture));
  missingPanelTrace.meta.nodes = missingPanelTrace.meta.nodes.filter((row) => row.domId !== 'panel-root');
  const missingPanelModel = buildRotationExpectations({ inventory: missingPanelTrace.inventory, end: 'mobile',
    metaNodes: missingPanelTrace.meta.nodes, assets: [], viewport });
  assert.equal(missingPanelModel.claims.length, 0);
  assert.ok(missingPanelModel.issues.some((item) => item.reason === 'panel-trace-missing'));

  const duplicatePanelTrace = JSON.parse(JSON.stringify(fixture));
  const panelRow = duplicatePanelTrace.meta.nodes.find((row) => row.domId === 'panel-root');
  duplicatePanelTrace.meta.nodes.push({ ...panelRow, domId: 'panel-root-2' });
  const duplicatePanelModel = buildRotationExpectations({ inventory: duplicatePanelTrace.inventory, end: 'mobile',
    metaNodes: duplicatePanelTrace.meta.nodes, assets: [], viewport });
  assert.equal(duplicatePanelModel.claims.length, 0);
  assert.ok(duplicatePanelModel.issues.some((item) => item.reason === 'panel-trace-ambiguous'));

  // 缺镜像 source 字段 / 伪造 panel 的 hiddenOverlay
  const missingSource = JSON.parse(JSON.stringify(fixture));
  const missingSourceRow = missingSource.meta.nodes.find((row) => row.domId === 'panel-copy');
  delete missingSourceRow.sourceNodeId;
  delete missingSourceRow.sourceScope;
  const missingSourceModel = buildRotationExpectations({ inventory: missingSource.inventory, end: 'mobile',
    metaNodes: missingSource.meta.nodes, assets: [], viewport });
  assert.equal(missingSourceModel.claims.length, 0);
  assert.ok(missingSourceModel.issues.some((item) => item.reason === 'instance-source-trace-missing' || item.reason === 'instance-source-missing'));

  const forgedOverlay = JSON.parse(JSON.stringify(fixture));
  forgedOverlay.meta.nodes.find((row) => row.domId === 'panel-copy').hiddenOverlay = {
    ownerNodeId: 'switchOwner', variantNodeId: 'variant', container: 'panel-root', opener: 'none' };
  const forgedOverlayModel = buildRotationExpectations({ inventory: forgedOverlay.inventory, end: 'mobile',
    metaNodes: forgedOverlay.meta.nodes, assets: [], viewport });
  assert.equal(forgedOverlayModel.claims.length, 0);
  assert.ok(forgedOverlayModel.issues.some((item) => item.reason === 'instance-mode-mismatch'));
});

test('owner 旋转 ±0.2：独立实例世界矩阵与 AABB 对齐（0 角保留旧路径）', () => {
  const viewport = { width: 750, height: 1624 };
  for (const ownerRotation of [0, 0.2, -0.2]) {
    const fixture = makeExpandedFixture({ owners: ['ownerA'], metaOwners: ['ownerA'], pageCopies: false });
    const owner = fixture.inventory.nodes.find((node) => node.id === 'ownerA');
    owner.rotation = ownerRotation;
    const variant = fixture.inventory.attachments.componentSets[0].nodes.find((node) => node.id === 'variant');
    const master = fixture.inventory.attachments.componentSets[0].nodes.find((node) => node.id === 'masterText');
    const T = handMul(handWorld(owner, ownerRotation),
      handMul(handInv(handWorld(variant, 0)), handWorld(master, master.rotation)));
    const localCorners80x24 = [[0, 0], [80, 0], [80, 24], [0, 24]];
    const corners = localCorners80x24.map(([u, v]) => handApply(T, u, v));
    const xs = corners.map((p) => p.x), ys = corners.map((p) => p.y);
    const box = { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
    const row = fixture.meta.nodes.find((item) => item.scope === 'component-set:cs');
    row.pageDesignBox = box;
    const model = buildRotationExpectations({ inventory: fixture.inventory, end: 'mobile',
      metaNodes: fixture.meta.nodes, assets: [], viewport });
    assert.deepEqual(model.issues, [], 'ownerRotation=' + ownerRotation);
    assert.equal(model.claims.length, 1);
    const claim = model.claims[0];
    assert.equal(claim.ownerRotated, ownerRotation !== 0);
    assert.ok(['x', 'y', 'w', 'h'].every((side) => Math.abs(claim.sourceBox[side] - box[side]) < 1e-6));
    const expected = model.byDom.get(claim.domId);
    assert.ok(expected);
    const screen = fixture.inventory.nodes.find((n) => n.role === 'sec').pageBox;
    const scale = viewport.width / 750;
    for (let i = 0; i < 4; i++) {
      assert.ok(Math.abs(expected.corners[i].x - (corners[i].x - screen.x) * scale) < 1e-4);
      assert.ok(Math.abs(expected.corners[i].y - (corners[i].y - screen.y) * scale) < 1e-4);
    }
    if (ownerRotation === 0) {
      // 原始不旋转证据保留：局部原点对齐 owner.x + master.x - variant.x
      assert.ok(['x', 'y', 'w', 'h'].every((side) => Math.abs(claim.sourceBox[side]
        - (side === 'x' ? owner.pageBox.x + master.pageBox.x - variant.pageBox.x
          : side === 'y' ? owner.pageBox.y + master.pageBox.y - variant.pageBox.y
            : side === 'w' ? master.pageBox.w : master.pageBox.h)) < 1e-6), '0 角必须保留局部原点对齐旧契约');
    }
    // 子自身 0 也覆盖：源文本旋转置 0 仍应按 owner 旋转产生期望
    const zeroChild = JSON.parse(JSON.stringify(fixture));
    const childSrc = zeroChild.inventory.attachments.componentSets[0].nodes.find((n) => n.id === 'masterText');
    childSrc.rotation = 0;
    const zeroModel = buildRotationExpectations({ inventory: zeroChild.inventory, end: 'mobile',
      metaNodes: zeroChild.meta.nodes.filter((item) => item.domId !== row.domId), assets: [], viewport });
    assert.equal(zeroModel.byDom.size, 0, '缺 trace 时目标不能出现成功旋转证据');
    if (ownerRotation !== 0) {
      assert.ok(zeroModel.expectedTargets.some((target) => target.nodeId === 'masterText'));
    }
  }
});

test('buildPage 面板文本：owner 0/±0.2 与子自身0 的 CSS/trace 与独立期望对齐，普通文本不变', () => {
  const fontManifest = { fonts: [font], assets: [] };
  const viewport = { width: 375, height: 812 };
  for (const [ownerRotation, childRotation] of [[0, PI / 6], [0.2, PI / 6], [-0.2, PI / 6], [0.2, 0]]) {
    const fixture = makePanelFixture();
    const owner = fixture.inventory.nodes.find((node) => node.id === 'switchOwner');
    owner.rotation = ownerRotation;
    owner.pagination = { kind: 'panels', panels: [{ id: 'variant', scope: 'component-set:cs' }] };
    const master = fixture.inventory.attachments.componentSets[0].nodes.find((node) => node.id === 'Iinner;masterText');
    const mirror = fixture.inventory.nodes.find((node) => node.id === 'IswitchOwner;inner;masterText');
    const w = 80, h = 24;
    const angle = childRotation;
    const mL = rot(angle);
    const mLocal = placeBox({ x: 70, y: 60 }, w, h, mL);
    master.rotation = angle;
    master.localSize = { w, h };
    master.box = mLocal.box; master.pageBox = mLocal.box;
    master.parentBox = { x: mLocal.box.x - fixture.variantBox.x, y: mLocal.box.y - fixture.variantBox.y, w: mLocal.box.w, h: mLocal.box.h };
    mirror.rotation = angle;
    mirror.localSize = { w, h };
    const ownerL = rot(ownerRotation);
    const variantBox = fixture.variantBox;
    const ownerBox = fixture.ownerBox;
    const totalL = mul(ownerL, mL);
    const variantCenter = { x: variantBox.x + variantBox.w / 2, y: variantBox.y + variantBox.h / 2 };
    const masterCenterLocal = mLocal.box;
    const ownerCenter = { x: ownerBox.x + ownerBox.w / 2, y: ownerBox.y + ownerBox.h / 2 };
    const offset = { x: mLocal.box.x + mLocal.box.w / 2 - variantCenter.x, y: mLocal.box.y + mLocal.box.h / 2 - variantCenter.y };
    const rotatedOffset = { x: ownerL.a * offset.x + ownerL.c * offset.y, y: ownerL.b * offset.x + ownerL.d * offset.y };
    const pageCenter = { x: ownerCenter.x + rotatedOffset.x, y: ownerCenter.y + rotatedOffset.y };
    const corners = [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]]
      .map(([x, y]) => ({ x: pageCenter.x + totalL.a * x + totalL.c * y, y: pageCenter.y + totalL.b * x + totalL.d * y }));
    const xs = corners.map((point) => point.x), ys = corners.map((point) => point.y);
    const mirrorBox = { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
    mirror.box = mirrorBox; mirror.pageBox = mirrorBox;
    mirror.parentBox = { x: mirrorBox.x - ownerBox.x, y: mirrorBox.y - ownerBox.y, w: mirrorBox.w, h: mirrorBox.h };
    // 普通未旋转文本保持原路径
    const plain = { id: 'plainCopy', scope: 'page', role: 'copy', type: 'TEXT', status: 'determined',
      parentId: 'sec', ancestorIds: ['sec'], box: rect(40, 40, 80, 24), pageBox: rect(40, 40, 80, 24), parentBox: rect(40, 40, 80, 24),
      localSize: { w: 80, h: 24 }, rotation: 0, text: { characters: 'Plain', fontSize: 20, lineHeight: 24, fontFamily: 'Face', fontWeight: 400, color: { r: 1, g: 1, b: 1 } } };
    fixture.inventory.nodes.push(plain);
    const built = buildPage({ baseLanguage: 'cn', ends: ['mobile'], manifest: fontManifest, pairing: {},
      inventories: { mobile: fixture.inventory } });
    const targetTrace = built.trace.nodes.find((row) => row.nodeId === 'Iinner;masterText');
    assert.ok(targetTrace, '面板文本必须有 trace');
    const model = buildRotationExpectations({ inventory: fixture.inventory, end: 'mobile',
      metaNodes: built.trace.nodes, assets: [], viewport, baseLanguage: 'cn' });
    assert.deepEqual(model.issues.map((item) => item.reason), []);
    assert.equal(model.claims.length, 1);
    const claim = model.claims[0];
    assert.equal(claim.mode, 'panel');
    assert.equal(claim.ownerRotated, ownerRotation !== 0);
    assert.ok(['x', 'y', 'w', 'h'].every((side) => Math.abs(claim.sourceBox[side] - targetTrace.pageDesignBox[side]) < 0.5),
      'trace.pageDesignBox 必须与独立实例框对齐：' + JSON.stringify({ claim: claim.sourceBox, trace: targetTrace.pageDesignBox }));
    const expected = model.byDom.get(targetTrace.domId);
    assert.ok(expected);
    const css = built.files['css/mobile.css'] + '\n' + built.files['css/styles.css'];
    const rule = [...css.matchAll(new RegExp('\\.' + targetTrace.domId + '\\{([^}]*)\\}', 'g'))].map((m) => m[1]).join(';');
    if (ownerRotation === 0) {
      assert.ok(Math.abs(claim.sourceBox.x - mirrorBox.x) < 1e-6);
    } else {
      const matrixMatch = rule.match(/transform:matrix\(([^)]+)\)/);
      assert.ok(matrixMatch, 'owner 旋转必须产生文本矩阵');
      const [a, b, c, d] = matrixMatch[1].split(',').map((value) => Number(value));
      assert.ok(Math.abs(a - totalL.a) < 1e-4 && Math.abs(b - totalL.b) < 1e-4
        && Math.abs(c - totalL.c) < 1e-4 && Math.abs(d - totalL.d) < 1e-4,
      'CSS 线性必须等于独立 owner×master 线性');
      const worldTx = pageCenter.x - (totalL.a * w / 2 + totalL.c * h / 2);
      const worldTy = pageCenter.y - (totalL.b * w / 2 + totalL.d * h / 2);
      const leftMatch = rule.match(/--left:([-0-9.eE]+)rem/);
      const topMatch = rule.match(/--top:([-0-9.eE]+)rem/);
      assert.ok(leftMatch && topMatch);
      assert.ok(Math.abs(Number(leftMatch[1]) * 200 - (worldTx - ownerBox.x)) < 0.01);
      assert.ok(Math.abs(Number(topMatch[1]) * 200 - (worldTy - ownerBox.y)) < 0.01);
    }
    const plainTrace = built.trace.nodes.find((row) => row.nodeId === 'plainCopy');
    const plainRule = [...css.matchAll(new RegExp('\\.' + plainTrace.domId + '\\{([^}]*)\\}', 'g'))].map((m) => m[1]).join(';');
    assert.doesNotMatch(plainRule, /transform:matrix\(/);
    assert.equal(plainTrace.pageDesignBox, undefined);
  }
});

test('状态面纯 Node：toggle-state + bindings.state 两面独立认领，错 face/错主/歧义/伪造/缺 trace 均红', () => {
  const viewport = { width: 750, height: 1624 };
  for (const withMirror of [true, false]) {
    const fixture = makeStateFixture({ withMirror });
    const built = buildPage({ baseLanguage: 'cn', ends: ['mobile'], manifest: { fonts: [font], assets: [] }, pairing: {},
      inventories: { mobile: fixture.inventory } });
    const meta = { baseLanguage: 'cn', ends: ['mobile'], nodes: built.trace.nodes, tabBindings: [] };
    const model = buildRotationExpectations({ inventory: fixture.inventory, end: 'mobile',
      metaNodes: built.trace.nodes, assets: [], viewport, baseLanguage: 'cn' });
    assert.deepEqual(model.issues, []);
    assert.equal(model.claims.length, 2);
    assert.equal(model.byDom.size, 2);
    const faces = new Set(model.claims.map((claim) => claim.stateFaceValue));
    assert.deepEqual([...faces].sort(), ['off', 'on']);
    for (const claim of model.claims) {
      assert.equal(claim.mode, 'state');
      assert.equal(claim.stateHostAttr, 'stateBtn');
      assert.deepEqual(claim.stateHostValues.sort(), ['off', 'on']);
      assert.equal(claim.requiresContainer, false);
      assert.equal(claim.ownerRotated, false);
      if (withMirror) assert.ok(claim.pageNodeId && claim.pageNodeId.startsWith('IstateBtn;'));
      else assert.equal(claim.pageNodeId, null);
    }
    const expectedTargets = model.expectedTargets.filter((target) => target.mode === 'state');
    assert.equal(expectedTargets.length, 2);
    assert.ok(expectedTargets.every((target) => model.claims.some((claim) => claim.pageKey === target.key)));

    const makeChecksFacts = () => {
      const checks = [], domFacts = [];
      for (const claim of model.claims) {
        const expected = model.byDom.get(claim.domId);
        checks.push({ id: claim.domId, matches: 1, geometry: {
          localSize: { w: expected.size.w, h: expected.size.h }, linear: { ...expected.linear },
          corners: expected.corners.map((point) => ({ ...point })), originKind: 'screen',
          sectionId: expected.screenDomId, visible: true,
        } });
        domFacts.push({ domId: claim.domId, exists: true, count: 1, state: {
          hostExists: true, hostCount: 1, hostId: claim.ownerDomId,
          hostStateHostAttr: claim.stateHostAttr, hostStateValue: claim.stateInitialFace,
          faceExists: true, faceValue: claim.stateFaceValue, faceDirect: true, insideFace: true,
          nearestHostId: claim.ownerDomId, matchingFaceCount: 1, faceHidden: false,
        } });
      }
      return { checks, domFacts };
    };
    const good = makeChecksFacts();
    const goodVerdict = judgeRotationInstanceClaims({ model, ...good });
    assert.deepEqual(goodVerdict.failures, []);
    assert.equal(goodVerdict.validPageKeys.size, 2);

    const faceClaimIndex = model.claims.findIndex((claim) => claim.stateFaceValue === 'on');
    const mutations = [
      ['wrong-face', (facts) => { facts[faceClaimIndex].state.faceValue = 'off'; }, /state-face-wrong-value/],
      ['wrong-host', (facts) => { facts[faceClaimIndex].state.hostId = 'other-host'; }, /state-host-missing-or-ambiguous/],
      ['host-duplicate', (facts) => { facts[faceClaimIndex].state.hostCount = 2; }, /state-host-missing-or-ambiguous/],
      ['host-attr', (facts) => { facts[faceClaimIndex].state.hostStateHostAttr = 'other'; }, /state-host-attr-mismatch/],
      ['face-host', (facts) => { facts[faceClaimIndex].state.faceDirect = false; }, /state-face-wrong-host/],
      ['face-ambiguous', (facts) => { facts[faceClaimIndex].state.matchingFaceCount = 2; }, /state-face-ambiguous/],
      ['host-state', (facts) => { facts[faceClaimIndex].state.hostStateValue = 'bogus'; }, /state-host-state-mismatch/],
    ];
    for (const [name, mutate, pattern] of mutations) {
      const { checks, domFacts } = makeChecksFacts();
      mutate(domFacts);
      const verdict = judgeRotationInstanceClaims({ model, checks, domFacts });
      const failedClaim = model.claims[faceClaimIndex];
      assert.equal(verdict.validPageKeys.has(failedClaim.pageKey), false, name);
      assert.equal(verdict.validPageKeys.size, 1, name);
      assert.ok(verdict.failures.some((item) => pattern.test(item.reason)), name + ' ' + JSON.stringify(verdict.failures));
    }
    // 几何错位/缺 DOM 同样失败
    const badGeometry = makeChecksFacts();
    badGeometry.checks[faceClaimIndex].geometry.corners[0].x += 7;
    assert.ok(judgeRotationInstanceClaims({ model, ...badGeometry }).failures.some((item) => item.reason === 'instance-geometry-evidence'));
    const missingDom = makeChecksFacts();
    missingDom.checks[faceClaimIndex] = { id: missingDom.checks[faceClaimIndex].id, matches: 0, geometry: null };
    assert.ok(judgeRotationInstanceClaims({ model, ...missingDom }).failures.some((item) => item.reason === 'instance-dom-not-unique'));

    // 模型负例：缺 owner trace / 歧义 / 伪造 overlay|panelState|panelOwner / 缺子 trace
    const ownerTraceRow = (metaNodes) => metaNodes.find((row) => (row.scope ?? 'page') === 'page' && row.nodeId === 'stateBtn');
    assert.ok(ownerTraceRow(built.trace.nodes));
    const noHost = JSON.parse(JSON.stringify(built.trace.nodes)).filter((row) => row !== null)
      .filter((row) => !((row.scope ?? 'page') === 'page' && row.nodeId === 'stateBtn'));
    const noHostModel = buildRotationExpectations({ inventory: fixture.inventory, end: 'mobile',
      metaNodes: noHost, assets: [], viewport });
    assert.equal(noHostModel.claims.length, 0);
    assert.ok(noHostModel.issues.some((item) => item.reason === 'state-host-trace-missing'));
    const dupHost = JSON.parse(JSON.stringify(built.trace.nodes));
    dupHost.push({ ...ownerTraceRow(dupHost) });
    const dupHostModel = buildRotationExpectations({ inventory: fixture.inventory, end: 'mobile',
      metaNodes: dupHost, assets: [], viewport });
    assert.equal(dupHostModel.claims.length, 0);
    assert.ok(dupHostModel.issues.some((item) => item.reason === 'state-host-trace-ambiguous'));
    for (const [name, mutate] of [
      ['hiddenOverlay', (row) => { row.hiddenOverlay = { ownerNodeId: 'stateBtn', variantNodeId: 'von', container: 'x', opener: 'y' }; }],
      ['panelState', (row) => { row.panelState = { owner: 'x', logicalKey: 'x' }; }],
      ['panelOwnerDomId', (row) => { row.panelOwnerDomId = 'forged-owner'; }],
    ]) {
      const metaCopy = JSON.parse(JSON.stringify(built.trace.nodes));
      const targetRows = metaCopy.filter((row) => row.scope === 'component-set:cs' && row.nodeId === 'ton');
      assert.equal(targetRows.length, 1, name + ' 前置：唯一目标 trace');
      mutate(targetRows[0]);
      const mutationDomId = targetRows[0].domId;
      const badModel = buildRotationExpectations({ inventory: fixture.inventory, end: 'mobile',
        metaNodes: metaCopy, assets: [], viewport });
      assert.equal(badModel.claims.some((claim) => claim.domId === mutationDomId), false, name);
      assert.ok(badModel.issues.some((item) => item.reason === 'instance-mode-mismatch' && item.domId === mutationDomId), name);
    }
    // 遗漏一个子面 trace：expectedTargets 仍须包含两面目标，缺 trace 判缺目标
    const missingFaceMeta = JSON.parse(JSON.stringify(built.trace.nodes)).filter((row) => !(row.scope === 'component-set:cs' && row.nodeId === 'toff'));
    const missingFaceModel = buildRotationExpectations({ inventory: fixture.inventory, end: 'mobile',
      metaNodes: missingFaceMeta, assets: [], viewport });
    assert.equal(missingFaceModel.claims.length, 1);
    const missingTargets = missingFaceModel.expectedTargets.filter((target) => target.mode === 'state'
      && !target.hasMeta && !missingFaceModel.claims.some((claim) => claim.pageKey === target.key));
    assert.equal(missingTargets.length, 1);
  }

  // 状态面 + owner 旋转 0.2/子自身 0°/无镜像：删/置 unknown 关系后不得提前消失
  for (const mode of ['deleted', 'unknown']) {
    const fixture = makeStateFixture({ withMirror: false, ownerRotation: 0.2, childRotation: 0 });
    const built = buildPage({ baseLanguage: 'cn', ends: ['mobile'], manifest: { fonts: [font], assets: [] }, pairing: {},
      inventories: { mobile: fixture.inventory } });
    const positiveMeta = built.trace.nodes;
    const positiveModel = buildRotationExpectations({ inventory: fixture.inventory, end: 'mobile',
      metaNodes: positiveMeta, assets: [], viewport });
    assert.deepEqual(positiveModel.issues, []);
    assert.equal(positiveModel.claims.length, 2);
    assert.ok(positiveModel.claims.every((claim) => claim.mode === 'state' && claim.ownerRotated));
    const looseInventory = JSON.parse(JSON.stringify(fixture.inventory));
    if (mode === 'deleted') looseInventory.relations = [];
    else for (const relation of looseInventory.relations) relation.status = 'unknown';
    const strippedMeta = JSON.parse(JSON.stringify(positiveMeta));
    for (const row of strippedMeta) if (row.scope === 'component-set:cs') { delete row.sourceNodeId; delete row.sourceScope; }
    const badModel = buildRotationExpectations({ inventory: looseInventory, end: 'mobile',
      metaNodes: strippedMeta, assets: [], viewport });
    assert.equal(badModel.claims.length, 0);
    assert.equal(badModel.byDom.size, 0);
    assert.ok(badModel.issues.some((item) => item.reason === 'instance-owner-relation-missing'), mode);
    assert.equal(badModel.expectedTargets.length, 2, mode + ' expectedTargets 不得漏');
  }

  // 合法未展开状态定义：无绑定/动作请求时不登记目标、不误报
  const unexpanded = makeStateFixture({ withMirror: false });
  const unexpandedOwner = unexpanded.inventory.nodes.find((node) => node.id === 'stateBtn');
  delete unexpandedOwner.bindings;
  delete unexpandedOwner.action;
  const unexpandedModel = buildRotationExpectations({ inventory: unexpanded.inventory, end: 'mobile',
    metaNodes: [{ end: 'mobile', scope: 'page', role: 'sec', nodeId: 'sec', domId: 'screen', module: null }],
    assets: [], viewport });
  assert.deepEqual(unexpandedModel.issues, []);
  assert.equal(unexpandedModel.claims.length, 0);
  assert.equal(unexpandedModel.expectedTargets.length, 0);
});

test('owner 旋转 0.2 + 子自身 0° + 无镜像：删/unknown 关系 × 有无 hiddenOverlay 仍具名红且目标不漏', () => {
  const viewport = { width: 750, height: 1624 };
  const buildFixture = ({ ownerRotation = 0.2, childRotation = 0, relationStatus = 'determined' } = {}) => {
    const fixture = makeExpandedFixture({ owners: ['ownerA'], metaOwners: ['ownerA'], pageCopies: false });
    const owner = fixture.inventory.nodes.find((node) => node.id === 'ownerA');
    owner.rotation = ownerRotation;
    const master = fixture.inventory.attachments.componentSets[0].nodes.find((node) => node.id === 'masterText');
    master.rotation = childRotation;
    master.localSize = { w: 80, h: 24 };
    master.box = rect(30, 48, 80, 24); master.pageBox = rect(30, 48, 80, 24);
    master.parentBox = { x: 10, y: 28, w: 80, h: 24 };
    const variant = fixture.inventory.attachments.componentSets[0].nodes.find((node) => node.id === 'variant');
    const T = handMul(handWorld(owner, ownerRotation),
      handMul(handInv(handWorld(variant, 0)), handWorld(master, childRotation)));
    const corners = [[0, 0], [80, 0], [80, 24], [0, 24]].map(([u, v]) => handApply(T, u, v));
    const xs = corners.map((p) => p.x), ys = corners.map((p) => p.y);
    const box = { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
    const row = fixture.meta.nodes.find((item) => item.scope === 'component-set:cs');
    row.pageDesignBox = box;
    for (const relation of fixture.inventory.relations) relation.status = relationStatus;
    return { fixture, row, box };
  };
  // 正常关系正例
  const positive = buildFixture();
  const positiveModel = buildRotationExpectations({ inventory: positive.fixture.inventory, end: 'mobile',
    metaNodes: positive.fixture.meta.nodes, assets: [], viewport });
  assert.deepEqual(positiveModel.issues, []);
  assert.equal(positiveModel.claims.length, 1);
  assert.equal(positiveModel.claims[0].ownerRotated, true);
  assert.ok(Math.abs(positiveModel.claims[0].sourceBox.w - positive.box.w) < 1e-4);
  assert.equal(positiveModel.byDom.size, 1);
  assert.ok(positiveModel.expectedTargets.some((target) => target.nodeId === 'masterText'
    && positiveModel.claims.some((claim) => claim.pageKey === target.key)));

  // 删/unknown 关系 × 保留/删除 hiddenOverlay 与 source 字段
  for (const relationMode of ['deleted', 'unknown']) {
    for (const keepHidden of [true, false]) {
      const built = buildFixture();
      if (relationMode === 'deleted') built.fixture.inventory.relations = [];
      else for (const relation of built.fixture.inventory.relations) relation.status = 'unknown';
      if (!keepHidden) delete built.row.hiddenOverlay;
      delete built.row.sourceNodeId;
      delete built.row.sourceScope;
      const model = buildRotationExpectations({ inventory: built.fixture.inventory, end: 'mobile',
        metaNodes: built.fixture.meta.nodes, assets: [], viewport });
      assert.equal(model.claims.length, 0, relationMode + '/' + keepHidden);
      assert.equal(model.byDom.size, 0, relationMode + '/' + keepHidden + ' 不得有 byDom/rotationVerified');
      assert.ok(model.issues.some((item) => item.reason === 'instance-owner-relation-missing'), relationMode + '/' + keepHidden);
      assert.ok(model.expectedTargets.some((target) => target.nodeId === 'masterText'), relationMode + '/' + keepHidden + ' expectedTargets 不得漏');
      const uncovered = model.expectedTargets.filter((target) => !target.hasMeta
        && !model.claims.some((claim) => claim.pageKey === target.key));
      assert.ok(uncovered.some((target) => target.nodeId === 'masterText'), relationMode + '/' + keepHidden + ' 缺目标必须留下');
    }
  }
  // 遗漏子行反例：正常关系但删除子 trace，expectedTargets 仍登记且缺 trace
  const missingRow = buildFixture();
  missingRow.fixture.meta.nodes = missingRow.fixture.meta.nodes.filter((row) => row.scope !== 'component-set:cs');
  const missingModel = buildRotationExpectations({ inventory: missingRow.fixture.inventory, end: 'mobile',
    metaNodes: missingRow.fixture.meta.nodes, assets: [], viewport });
  assert.equal(missingModel.claims.length, 0);
  assert.equal(missingModel.byDom.size, 0);
  assert.ok(missingModel.expectedTargets.some((target) => target.nodeId === 'masterText' && target.hasMeta === false));

  // 正常 0° owner + 0° child 非目标、不误报
  const zero = buildFixture({ ownerRotation: 0, childRotation: 0 });
  delete zero.row.hiddenOverlay;
  const zeroModel = buildRotationExpectations({ inventory: zero.fixture.inventory, end: 'mobile',
    metaNodes: zero.fixture.meta.nodes, assets: [], viewport });
  assert.deepEqual(zeroModel.issues, []);
  assert.equal(zeroModel.byDom.size, 0);
  assert.equal(zeroModel.expectedTargets.length, 0);
});

test('D02 关系证据纯 Node 正反例：无关系/未确定/错集/去 hidden 均失败，未展开定义与正常正例不误报', () => {
  const viewport = { width: 750, height: 1624 };
  // 无 page 副本、无 sourceNodeId，同时去掉 hiddenOverlay，关系也全部缺失：仍须具名失败、无旋转证据
  const noRelations = makeExpandedFixture({ owners: ['ownerA', 'ownerB'], metaOwners: ['ownerA', 'ownerB'], pageCopies: false });
  noRelations.inventory.relations = [];
  for (const row of noRelations.meta.nodes) if (row.scope === 'component-set:cs') delete row.hiddenOverlay;
  const noRelationsModel = buildRotationExpectations({ inventory: noRelations.inventory, end: 'mobile',
    metaNodes: noRelations.meta.nodes, assets: [], viewport });
  assert.equal(noRelationsModel.claims.length, 0);
  assert.equal(noRelationsModel.byDom.size, 0);
  assert.ok(noRelationsModel.issues.some((item) => item.reason === 'instance-owner-relation-missing'));
  assert.equal(noRelationsModel.issues.some((item) => item.reason === 'instance-overlay-missing'), false);
  // 保留正确几何也必须失败且无 rotationVerified
  const noGeometryEvidence = syntheticChecksAndDomFacts({ claims: [], byDom: noRelationsModel.byDom });
  assert.equal(noGeometryEvidence.checks.length, 0);

  // 同集关系全部未确定：不得当作有效 owner 关系
  const undetermined = makeExpandedFixture({ owners: ['ownerA'], metaOwners: ['ownerA'], pageCopies: false });
  for (const relation of undetermined.inventory.relations) relation.status = 'unknown';
  const undeterminedModel = buildRotationExpectations({ inventory: undetermined.inventory, end: 'mobile',
    metaNodes: undetermined.meta.nodes, assets: [], viewport });
  assert.equal(undeterminedModel.claims.length, 0);
  assert.equal(undeterminedModel.byDom.size, 0);
  assert.ok(undeterminedModel.issues.some((item) => item.reason === 'instance-owner-relation-missing'));

  // 其他集合有关系、本集合无有效关系：不可冒用
  const otherSet = makeExpandedFixture({ owners: ['ownerA'], metaOwners: ['ownerA'], pageCopies: false });
  otherSet.inventory.relations = [{ kind: 'instance-uses-variant', status: 'determined', evidence: 'test:other',
    from: { id: 'ownerA', scope: 'page' }, to: { id: 'otherVariant', scope: 'component-set:other', componentSetId: 'other' } }];
  otherSet.inventory.attachments.componentSets.push({ id: 'other', type: 'COMPONENT_SET', nodes: [
    { id: 'other', scope: 'component-set:other', type: 'COMPONENT_SET', status: 'determined' },
    { id: 'otherVariant', scope: 'component-set:other', type: 'COMPONENT', status: 'determined', parentId: 'other' },
  ], variants: [{ id: 'otherVariant', name: 'State=on', nodes: [] }] });
  const otherSetModel = buildRotationExpectations({ inventory: otherSet.inventory, end: 'mobile',
    metaNodes: otherSet.meta.nodes, assets: [], viewport });
  assert.equal(otherSetModel.claims.length, 0);
  assert.equal(otherSetModel.byDom.size, 0);
  assert.ok(otherSetModel.issues.some((item) => item.reason === 'instance-owner-relation-missing'));

  // 同集但关系指向不存在的变体：不得冒用
  const wrongSameSet = makeExpandedFixture({ owners: ['ownerA'], metaOwners: ['ownerA'], pageCopies: false });
  wrongSameSet.inventory.relations = [{ kind: 'instance-uses-variant', status: 'determined', evidence: 'test:wrong',
    from: { id: 'ownerA', scope: 'page' }, to: { id: 'missingVariant', scope: 'component-set:cs', componentSetId: 'cs' } }];
  const wrongSameSetModel = buildRotationExpectations({ inventory: wrongSameSet.inventory, end: 'mobile',
    metaNodes: wrongSameSet.meta.nodes, assets: [], viewport });
  assert.equal(wrongSameSetModel.claims.length, 0);
  assert.equal(wrongSameSetModel.byDom.size, 0);
  assert.ok(wrongSameSetModel.issues.some((item) => item.reason === 'instance-owner-relation-missing'));

  // 合法未展开定义（无实际 trace）不报 issue
  const unexpanded = makeExpandedFixture({ owners: [], metaOwners: [], pageCopies: false });
  unexpanded.meta.nodes = unexpanded.meta.nodes.filter((row) => row.role === 'sec');
  const unexpandedModel = buildRotationExpectations({ inventory: unexpanded.inventory, end: 'mobile',
    metaNodes: unexpanded.meta.nodes, assets: [], viewport });
  assert.deepEqual(unexpandedModel.issues, []);
  assert.equal(unexpandedModel.byDom.size, 0);
  assert.equal(unexpandedModel.expectedTargets.length, 0);

  // 正常 determined（无副本多 owner）正例仍通过
  const normal = makeExpandedFixture({ owners: ['ownerA', 'ownerB'], metaOwners: ['ownerA', 'ownerB'], pageCopies: false });
  const normalModel = buildRotationExpectations({ inventory: normal.inventory, end: 'mobile',
    metaNodes: normal.meta.nodes, assets: [], viewport });
  assert.deepEqual(normalModel.issues, []);
  assert.equal(normalModel.claims.length, 2);
  assert.equal(normalModel.byDom.size, 2);
});

test('modal 根证据纯 Node 正反例：缺根/空ID/歧义具名失败，伪造 measured.modalId 不可漏过', () => {
  const stageBox = rect(0, 0, 750, 1334);
  const modalBox = rect(0, 0, 750, 1334);
  const angle = PI / 6, L = rot(angle);
  const placed = placeBox({ x: 210, y: 460 }, 80, 24, L);
  const modalScope = 'modal:modalRoot';
  const inventory = {
    nodes: [{ id: 'sec', scope: 'page', role: 'sec', type: 'FRAME', status: 'determined', label: '1',
      parentId: null, ancestorIds: [], box: stageBox, pageBox: stageBox, parentBox: stageBox }],
    attachments: { modals: [{ id: 'modalRoot', nodes: [
      { id: 'modalRoot', scope: modalScope, role: 'modal', type: 'FRAME', status: 'determined',
        parentId: null, ancestorIds: [], box: modalBox, pageBox: modalBox, parentBox: modalBox },
      { id: 'modalText', scope: modalScope, role: 'copy', type: 'TEXT', status: 'determined',
        parentId: 'modalRoot', ancestorIds: ['modalRoot'], localSize: { w: 80, h: 24 }, rotation: angle,
        text: { characters: 'Hi', fontSize: 20, lineHeight: 24, fontFamily: 'Face', fontWeight: 400, color: { r: 1, g: 1, b: 1 } },
        box: placed.box, pageBox: placed.box, parentBox: placed.box },
    ] }] }, relations: [],
  };
  const viewport = { width: 320, height: 568 };
  const screenRow = { end: 'mobile', scope: 'page', role: 'sec', nodeId: 'sec', domId: 'screen', module: null };
  const rootRow = { end: 'mobile', scope: modalScope, role: 'modal', nodeId: 'modalRoot', domId: 'modal-dom', module: null, designBox: modalBox };
  const childRow = { end: 'mobile', scope: modalScope, role: 'copy', nodeId: 'modalText', domId: 'modal-text', module: null, designBox: placed.box };

  // 正常正例
  const positive = buildRotationExpectations({ inventory, end: 'mobile', metaNodes: [screenRow, rootRow, childRow], assets: [], viewport });
  assert.deepEqual(positive.issues, []);
  const expected = positive.byDom.get('modal-text');
  assert.ok(expected);
  const goodGeometry = { localSize: { w: expected.size.w, h: expected.size.h }, linear: { ...expected.linear },
    corners: expected.corners.map((point) => ({ ...point })), originKind: 'modal', modalId: 'modal-dom' };
  assert.equal(judgeRotationGeometry(expected, goodGeometry).verdict, true);
  // 伪造 modalId 或空 modalId 不可通过
  assert.equal(judgeRotationGeometry(expected, { ...goodGeometry, modalId: 'forged' }).verdict, false);
  assert.equal(judgeRotationGeometry(expected, { ...goodGeometry, modalId: '' }).verdict, false);
  assert.equal(judgeRotationGeometry({ ...expected, modalDomId: null }, { ...goodGeometry, modalId: 'forged' }).verdict, false);
  assert.equal(judgeRotationGeometry({ ...expected, modalDomId: '' }, { ...goodGeometry, modalId: '' }).verdict, false);

  // 缺根 trace：保留子行 + 伪造 measured.modalId 也不能通过
  const missingRoot = buildRotationExpectations({ inventory, end: 'mobile', metaNodes: [screenRow, childRow], assets: [], viewport });
  assert.equal(missingRoot.byDom.size, 0);
  assert.ok(missingRoot.issues.some((item) => item.reason === 'modal-root-trace-missing'));
  const forged = judgeRotationGeometry({ ...expected, modalDomId: null }, { ...goodGeometry, modalId: 'forged-root' });
  assert.equal(forged.verdict, false);
  assert.equal(forged.detail.reason, 'modal-root-id-missing');

  // 根 trace 空 domId：按缺失失败
  const emptyRoot = buildRotationExpectations({ inventory, end: 'mobile',
    metaNodes: [screenRow, { ...rootRow, domId: '   ' }, childRow], assets: [], viewport });
  assert.equal(emptyRoot.byDom.size, 0);
  assert.ok(emptyRoot.issues.some((item) => item.reason === 'modal-root-trace-missing'));

  // 根 trace 歧义（两个根行）：具名歧义失败，无自证
  const ambiguousRoot = buildRotationExpectations({ inventory, end: 'mobile',
    metaNodes: [screenRow, rootRow, { ...rootRow, domId: 'modal-dom-2' }, childRow], assets: [], viewport });
  assert.equal(ambiguousRoot.byDom.size, 0);
  assert.ok(ambiguousRoot.issues.some((item) => item.reason === 'modal-root-trace-ambiguous'));

  // modal 源框缺失：trace.designBox 合法或伪造均不得自证/假绿
  const missingInventory = JSON.parse(JSON.stringify(inventory));
  const missingText = missingInventory.attachments.modals[0].nodes.find((node) => node.id === 'modalText');
  delete missingText.pageBox;
  for (const designBox of [placed.box, { ...placed.box, x: placed.box.x + 17, y: placed.box.y + 11 }]) {
    const missingSource = buildRotationExpectations({ inventory: missingInventory, end: 'mobile',
      metaNodes: [screenRow, rootRow, { ...childRow, designBox }], assets: [], viewport });
    assert.equal(missingSource.byDom.size, 0);
    assert.ok(missingSource.issues.some((item) => item.reason === 'modal-sourcebox-missing'));
    assert.notEqual(judgeRotationGeometry(missingSource.byDom.get('modal-text'), goodGeometry).verdict, true);
  }
  // modal 源框存在但 trace.designBox 伪造不一致：显式拒绝
  const forgedTrace = buildRotationExpectations({ inventory, end: 'mobile',
    metaNodes: [screenRow, rootRow, { ...childRow, designBox: { ...placed.box, x: placed.box.x + 17 } }], assets: [], viewport });
  assert.equal(forgedTrace.byDom.size, 0);
  assert.ok(forgedTrace.issues.some((item) => item.reason === 'modal-sourcebox-mismatch'));

  // modal 坏源框 NaN/Infinity/0/负值 + trace 合法：具名失败；缺源且缺子 trace 仍登记缺目标
  for (const badBox of [rect(0, 0, NaN, 14), rect(0, 0, Infinity, 14), rect(0, 0, 0, 14), rect(0, 0, -341, 14)]) {
    const badInventory = JSON.parse(JSON.stringify(inventory));
    badInventory.attachments.modals[0].nodes.find((node) => node.id === 'modalText').pageBox = badBox;
    const badSource = buildRotationExpectations({ inventory: badInventory, end: 'mobile',
      metaNodes: [screenRow, rootRow, childRow], assets: [], viewport });
    assert.equal(badSource.byDom.size, 0);
    assert.ok(badSource.issues.some((item) => item.reason === 'modal-sourcebox-invalid'));
  }
  const modalBothMissingInventory = JSON.parse(JSON.stringify(inventory));
  delete modalBothMissingInventory.attachments.modals[0].nodes.find((node) => node.id === 'modalText').pageBox;
  const modalBothMissing = buildRotationExpectations({ inventory: modalBothMissingInventory, end: 'mobile',
    metaNodes: [screenRow, rootRow], assets: [], viewport });
  assert.equal(modalBothMissing.byDom.size, 0);
  assert.ok(modalBothMissing.expectedTargets.some((target) => target.nodeId === 'modalText' && target.hasMeta === false));
});

test('隐藏展开实例：默认隔离测量恢复 hidden，激活后实例对账仍通过'


, { skip: skipWithoutPlaywright() }, async () => {
  const fixture = makeExpandedFixture({ owners: ['ownerA'], metaOwners: ['ownerA'] });
  const viewport = { width: 750, height: 1624 };
  const model = buildRotationExpectations({ inventory: fixture.inventory, end: 'mobile',
    metaNodes: fixture.meta.nodes, assets: [], viewport });
  assert.equal(model.claims.length, 1);
  assert.deepEqual(model.issues, []);
  const expected = model.byDom.get('target-dom-ownerA');
  const placed = fixture.placements.get('ownerA');
  const matrix = [fixture.L.a, fixture.L.b, fixture.L.c, fixture.L.d].map((n) => Number(n.toFixed(9))).join(', ');
  const html = '<main data-device="mobile"><section data-screen="sec" id="screen" style="position:relative;width:750px;height:1624px">'
    + '<div class="screen-content" style="position:relative;width:750px;height:1624px">'
    + '<div id="owner-dom-ownerA" style="position:absolute;left:0;top:0;width:200px;height:120px">'
    + '<button id="opener-ownerA" type="button"></button>'
    + '<div id="container-ownerA" class="menu-panel" data-menu hidden style="position:absolute;left:0;top:0;width:200px;height:120px">'
    + '<p id="target-dom-ownerA" style="position:absolute;margin:0;width:80px;height:24px;left:'
    + placed.tx.toFixed(3) + 'px;top:' + placed.ty.toFixed(3) + 'px;transform-origin:0 0;transform:matrix(' + matrix + ', 0, 0)">Hi</p>'
    + '</div></div></div></section></main>';
  const { browser } = await launchChromium();
  try {
    const page = await browser.newPage({ viewport });
    await page.setContent(html);
    const checksHidden = await contentChecks(page, fixture.meta, 'mobile');
    const rowHidden = checksHidden.find((item) => item.id === 'target-dom-ownerA');
    assert.ok(rowHidden?.geometry, '默认隐藏面板必须隔离量测');
    assert.equal(judgeRotationGeometry(expected, rowHidden.geometry).verdict, true);
    const factsHidden = await collectRotationClaimDomFacts(page, model.claims);
    assert.equal(factsHidden[0].containerHidden, true, '隔离量测后默认 hidden 必须原样恢复');
    assert.equal(factsHidden[0].inContainer, true);
    const verdictHidden = judgeRotationInstanceClaims({ model, checks: checksHidden, domFacts: factsHidden });
    assert.deepEqual(verdictHidden.failures, []);
    assert.equal(verdictHidden.validPageKeys.size, 1);
    const afterRestore = await page.evaluate(() => {
      const panel = document.getElementById('container-ownerA');
      return { hidden: panel.hasAttribute('hidden'), display: getComputedStyle(panel).display };
    });
    assert.deepEqual(afterRestore, { hidden: true, display: 'none' });

    // 激活面板后再核对
    await page.evaluate(() => {
      document.getElementById('container-ownerA').removeAttribute('hidden');
      document.getElementById('opener-ownerA').setAttribute('aria-expanded', 'true');
    });
    const checksActive = await contentChecks(page, fixture.meta, 'mobile');
    const rowActive = checksActive.find((item) => item.id === 'target-dom-ownerA');
    assert.equal(judgeRotationGeometry(expected, rowActive.geometry).verdict, true);
    const factsActive = await collectRotationClaimDomFacts(page, model.claims);
    assert.equal(factsActive[0].containerHidden, false);
    const verdictActive = judgeRotationInstanceClaims({ model, checks: checksActive, domFacts: factsActive });
    assert.deepEqual(verdictActive.failures, []);
    assert.equal(verdictActive.validPageKeys.size, 1);
  } finally { await browser.close(); }
});

test('隐藏面板不因 display:none 跳过：隔离量测旋转文本并恢复 hidden 状态'
, { skip: skipWithoutPlaywright() }, async () => {
  const angle = PI / 6, L = rot(angle);
  const placed = placeBox({ x: 200, y: 300 }, 80, 24, L);
  const inventory = {
    nodes: [
      { id: 'sec', scope: 'page', role: 'sec', type: 'FRAME', status: 'determined',
        box: rect(0, 0, 750, 1624), pageBox: rect(0, 0, 750, 1624) },
      { id: 'hiddenText', scope: 'page', role: 'copy', type: 'TEXT', status: 'determined', parentId: 'sec',
        localSize: { w: 80, h: 24 }, rotation: angle, text: { characters: 'Hi' },
        box: placed.box, pageBox: placed.box, parentBox: placed.box, ancestorIds: ['sec'] },
    ],
    attachments: {}, relations: [],
  };
  const meta = { baseLanguage: 'cn', ends: ['mobile'], tabBindings: [], nodes: [
    { end: 'mobile', scope: 'page', role: 'sec', nodeId: 'sec', domId: 'screen', module: null },
    { end: 'mobile', scope: 'page', role: 'copy', nodeId: 'hiddenText', domId: 'hidden-text', module: 'sec',
      designBox: placed.box, ancestors: ['sec'] },
  ] };
  const matrix = [L.a, L.b, L.c, L.d].map((n) => Number(n.toFixed(9))).join(', ');
  const html = '<main data-device="mobile"><section data-screen="sec" id="screen" style="position:relative;width:750px;height:1624px">'
    + '<div class="screen-content" style="position:relative;width:750px;height:1624px">'
    + '<div id="hidden-panel" hidden><p id="hidden-text" style="position:absolute;margin:0;width:80px;height:24px;left:'
    + placed.tx.toFixed(3) + 'px;top:' + placed.ty.toFixed(3) + 'px;transform-origin:0 0;transform:matrix(' + matrix + ', 0, 0)">Hi</p></div>'
    + '</div></section></main>';
  const { browser } = await launchChromium();
  try {
    const page = await browser.newPage({ viewport: { width: 750, height: 1624 } });
    await page.setContent(html);
    const rows = await contentChecks(page, meta, 'mobile');
    const row = rows.find((item) => item.id === 'hidden-text');
    assert.ok(row?.geometry, '隐藏面板节点必须有隔离量测几何');
    const model = buildRotationExpectations({ inventory, end: 'mobile', metaNodes: meta.nodes, assets: [], viewport: { width: 750, height: 1624 } });
    const verdict = judgeRotationGeometry(model.byDom.get('hidden-text'), row.geometry);
    assert.equal(verdict.verdict, true, JSON.stringify(verdict.detail));
    const restored = await page.evaluate(() => {
      const panel = document.getElementById('hidden-panel');
      return { hidden: panel.hasAttribute('hidden'), display: getComputedStyle(panel).display };
    });
    assert.equal(restored.hidden, true);
    assert.equal(restored.display, 'none');
  } finally { await browser.close(); }
});

// ——— 双端合成 fixture ———
function makeEnd(end, W, H, origin) {
  const sec = { id: 'sec', role: 'sec', name: 'sec/1', label: '1', status: 'determined', scope: 'page', type: 'FRAME',
    parentId: null, ancestorIds: [], box: rect(0, 0, W, H), parentBox: rect(0, 0, W, H), pageBox: rect(0, 0, W, H) };
  const nodes = [sec];
  const assets = [];
  const add = (node) => { nodes.push(node); return node; };
  const base = (id, role, type, parentId, box, extra = {}) => ({
    id, role, type, name: (role ?? 'shape') + '/' + id, status: 'determined', scope: 'page', parentId,
    ancestorIds: [], box, pageBox: box, parentBox: box, ...extra,
  });
  const textExtra = (id, w, h, angle, box, linear, extra = {}) => base(id, 'copy', 'TEXT', 'sec', box, {
    localSize: { w, h }, rotation: angle, ancestorIds: ['sec'],
    text: { characters: 'Hi ' + id, fontSize: 20, lineHeight: 24, fontFamily: 'Face', fontWeight: 400, color: { r: 1, g: 1, b: 1 } },
    ...extra,
  });

  // 0° 无旋转链原样；±π/6、π/4 使用 cos/sin（无 relativeTransform）
  const zeroBox = placeBox({ x: origin.x + 120, y: origin.y + 100 }, 80, 24, rot(0)).box;
  add(textExtra('rot0', 80, 24, 0, zeroBox, rot(0)));
  const nearBox = placeBox({ x: origin.x + 170, y: origin.y + 160 }, 80, 24, rot(0)).box;
  add(textExtra('nearZero', 80, 24, 1e-7, nearBox, rot(0)));
  const specs = [];
  for (const [id, angle, dx, dy] of [['rotPos', PI / 6, 380, 180], ['rotNeg', -PI / 6, 700, 260], ['rotQuarter', PI / 4, 520, 520]]) {
    const linear = rot(angle);
    const placed = placeBox({ x: origin.x + dx, y: origin.y + dy }, 80, 24, linear);
    const node = add(textExtra(id, 80, 24, angle, placed.box, linear));
    specs.push({ node, linear, angle, expect: 'rotated' });
  }

  // 多层父子旋转：父 +π/6，子 -π/6（相对父）
  const parentL = rot(PI / 6);
  const parentPlaced = placeBox({ x: origin.x + 980, y: origin.y + 760 }, 160, 60, parentL);
  const parent = add(base('parentRot', 'grp', 'FRAME', 'sec', parentPlaced.box, {
    localSize: { w: 160, h: 60 }, rotation: PI / 6, ancestorIds: ['sec'], style: solid,
    layout: { layoutMode: 'VERTICAL' },
  }));
  const childL = mul(parentL, rot(PI / 4));
  const childPlaced = placeBox({ x: origin.x + 1010, y: origin.y + 780 }, 80, 24, childL);
  const child = add(textExtra('childRot', 80, 24, PI / 4, childPlaced.box, childL, {
    parentId: 'parentRot', ancestorIds: ['sec', 'parentRot'], parentBox: relativeBox(childPlaced.box, parentPlaced.box),
  }));
  specs.push({ node: parent, linear: parentL, angle: PI / 6, expect: 'upright' });
  specs.push({ node: child, linear: childL, angle: PI / 4, expect: 'rotated' });

  // 展平：跳过的祖先带旋转，子节点自身 rotation=0，必须继承祖先旋转并转换原点
  const skipL = rot(PI / 6);
  const skipPlaced = placeBox({ x: origin.x + 1500, y: origin.y + 980 }, 220, 90, skipL);
  const skipped = add(base('skipRot', null, 'FRAME', 'sec', skipPlaced.box, {
    status: 'skipped', why: 'art-fragment', localSize: { w: 220, h: 90 }, rotation: PI / 6,
    ancestorIds: ['sec'], parentBox: skipPlaced.box,
  }));
  const flatPlaced = placeBox({ x: origin.x + 1540, y: origin.y + 1010 }, 80, 24, skipL);
  const flat = add(textExtra('flatChild', 80, 24, 0, flatPlaced.box, skipL, {
    parentId: 'skipRot', ancestorIds: ['sec', 'skipRot'], parentBox: relativeBox(flatPlaced.box, skipPlaced.box),
  }));
  specs.push({ node: flat, linear: skipL, angle: PI / 6, expect: 'rotated' });

  // 未烘焙原语：旋转 RECTANGLE 走 shapePrimitive 早返回，局部视口 + 外层线性变换
  const rectAngle = -PI / 6, rectL = rot(rectAngle);
  const rectPlaced = placeBox({ x: origin.x + 240, y: origin.y + 420 }, 80, 24, rectL);
  const rectPrimitive = add(base('rotRect', null, 'RECTANGLE', 'sec', rectPlaced.box, {
    status: 'skipped', why: 'art-fragment', localSize: { w: 80, h: 24 }, rotation: rectAngle,
    style: solid, ancestorIds: ['sec'],
  }));
  specs.push({ node: rectPrimitive, linear: rectL, angle: rectAngle, expect: 'upright' });

  // 单次 SVG：VECTOR 带 relativeTransform（SVG 内已有 matrix，外层不得重复旋转）
  const svgAngle = PI / 6, svgL = rot(svgAngle);
  const svgPlaced = placeBox({ x: origin.x + 260, y: origin.y + 1200 }, 80, 24, svgL);
  const svg = add(base('singleSvg', null, 'VECTOR', 'sec', svgPlaced.box, {
    status: 'skipped', why: 'art-fragment', localSize: { w: 80, h: 24 },
    relativeTransform: [[svgL.a, svgL.c, svgPlaced.tx], [svgL.b, svgL.d, svgPlaced.ty]],
    fillGeometry: [{ path: 'M0 0L80 0L80 24L0 24Z', windingRule: 'NONZERO' }],
    style: solid, ancestorIds: ['sec'],
  }));
  specs.push({ node: svg, linear: { a: 1, b: 0, c: 0, d: 1 }, angle: svgAngle, svg: true, expect: 'upright' });

  // 整体导出（C1 烘焙）：自身旋转已烘焙，外层无额外旋转
  const bakedL = rot(PI / 4);
  const bakedPlaced = placeBox({ x: origin.x + 900, y: origin.y + 1380 }, 80, 24, bakedL);
  const baked = add(base('bakedWhole', 'img', 'FRAME', 'sec', bakedPlaced.box, {
    localSize: { w: 80, h: 24 }, rotation: PI / 4, ancestorIds: ['sec'],
  }));
  const bakedPath = 'assets/' + end + '-baked.png';
  assets.push({ end, nodeId: 'bakedWhole', path: bakedPath, box: bakedPlaced.box, width: bakedPlaced.box.w, height: bakedPlaced.box.h, sha256: 'a'.repeat(64) });
  specs.push({ node: baked, linear: { a: 1, b: 0, c: 0, d: 1 }, angle: PI / 4, baked: true, expect: 'upright' });

  // 嵌套烘焙（局部素材）：烘焙子层位于旋转父层内，必须抵消祖先旋转且不影响父层/无关节点
  const nestParentL = rot(PI / 6);
  const nestParentPlaced = placeBox({ x: origin.x + 420, y: origin.y + 1480 }, 200, 70, nestParentL);
  const nestParent = add(base('nestParent', 'grp', 'FRAME', 'sec', nestParentPlaced.box, {
    localSize: { w: 200, h: 70 }, rotation: PI / 6, ancestorIds: ['sec'], style: solid,
  }));
  const nestChildL = mul(nestParentL, rot(-PI / 6));
  const nestChildPlaced = placeBox({ x: origin.x + 450, y: origin.y + 1500 }, 80, 24, nestChildL);
  const nestChild = add(base('nestBaked', 'img', 'FRAME', 'nestParent', nestChildPlaced.box, {
    localSize: { w: 80, h: 24 }, rotation: -PI / 6, ancestorIds: ['sec', 'nestParent'],
    parentBox: relativeBox(nestChildPlaced.box, nestParentPlaced.box),
  }));
  const nestPath = 'assets/' + end + '-nest.png';
  assets.push({ end, nodeId: 'nestBaked', path: nestPath, box: nestChildPlaced.box, width: nestChildPlaced.box.w, height: nestChildPlaced.box.h, sha256: 'b'.repeat(64) });
  specs.push({ node: nestParent, linear: nestParentL, angle: PI / 6, expect: 'upright' });
  specs.push({ node: nestChild, linear: { a: 1, b: 0, c: 0, d: 1 }, angle: 0, baked: true, nested: true, expect: 'upright' });

  // 非首屏：第二屏旋转节点同样必须按所属屏实测原点比较
  const sec2Box = rect(0, H, W, H);
  const sec2 = add(base('sec2', 'sec', 'FRAME', null, sec2Box, {
    name: 'sec/2', label: '2', box: sec2Box, pageBox: sec2Box, parentBox: sec2Box, ancestorIds: [],
  }));
  const secondAngle = PI / 4, secondL = rot(secondAngle);
  const secondPlaced = placeBox({ x: origin.x + 300, y: H + origin.y + 220 }, 80, 24, secondL);
  const secondCopy = add(textExtra('secondCopy', 80, 24, secondAngle, secondPlaced.box, secondL, {
    parentId: 'sec2', ancestorIds: ['sec2'],
  }));
  specs.push({ node: secondCopy, linear: secondL, angle: secondAngle, expect: 'rotated' });

  // 与文本无关的奇异零矩阵/45°无尺寸非文本同树：不得阻断几何索引或文本旋转
  add(base('zeroMatrixPrim', 'img', 'BOOLEAN_OPERATION', 'sec', rect(origin.x + 600, origin.y + 360, 40, 20), {
    rotation: 0, relativeTransform: [[0, 0, 0], [0, 0, 0]], ancestorIds: ['sec'], style: solid,
  }));
  add(base('noSize45NonText', null, 'RECTANGLE', 'sec', rect(origin.x + 620, origin.y + 420, 50, 50), {
    status: 'skipped', why: 'art-fragment', rotation: PI / 4, ancestorIds: ['sec'], style: solid,
  }));

  // 0° 无矩阵节点不进入 transformed 期望，但渲染必须仍是 80×24 原框
  const zero = { node: nodes.find((n) => n.id === 'rot0'), linear: rot(0) };
  return { inventory: { nodes, attachments: {}, fonts, relations: [] }, assets, specs, zero, end, W, H };
}

function makeBuilt() {
  const pc = makeEnd('pc', 3840, 2160, { x: 0, y: 0 });
  const mobile = makeEnd('mobile', 750, 1624, { x: 0, y: 0 });
  const manifest = { fonts: [font], assets: [...pc.assets, ...mobile.assets] };
  const inventories = { pc: pc.inventory, mobile: mobile.inventory };
  const snapshot = JSON.stringify(inventories);
  const built = buildPage({ baseLanguage: 'cn', ends: ['pc', 'mobile'], manifest, pairing: {}, inventories });
  assert.equal(JSON.stringify(inventories), snapshot, 'buildPage 不得改写原始 inventory box');
  const meta = { baseLanguage: 'cn', ends: ['pc', 'mobile'], nodes: built.trace.nodes, tabBindings: [] };
  return { built, meta, manifest, pc, mobile };
}

async function withPage(built, viewport, run, { extraCss = '' } = {}) {
  const { browser } = await launchChromium();
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  const page = await context.newPage();
  await page.route('http://rotation.invalid/**', (route) => {
    const path = new URL(route.request().url()).pathname.slice(1);
    if (path.startsWith('assets/')) return route.fulfill({ body: PNG_1X1, contentType: 'image/png' });
    if (path === 'js/main.js') return route.fulfill({ body: '', contentType: 'application/javascript' });
    let body = built.files[path] ?? built.files['cn.html'];
    if (extraCss && path.endsWith('.css')) body += '\n' + extraCss;
    return route.fulfill({ body, contentType: path.endsWith('.css') ? 'text/css' : path.endsWith('.js') ? 'application/javascript' : 'text/html' });
  });
  await page.goto('http://rotation.invalid/cn.html');
  try { await run(page); } finally { await browser.close(); }
}

const scaleFor = (end, W, H, viewport) => end === 'pc' ? viewport.width / W : Math.min(viewport.width / W, viewport.height / H);
const expectedHandCorners = (spec, fixture, scale) => {
  const box = spec.node.pageBox;
  const nodes = fixture.inventory.nodes;
  const findScreen = (node) => {
    let current = node;
    while (current && current.role !== 'sec') current = nodes.find((item) => item.id === current.parentId);
    return current;
  };
  const screen = findScreen(spec.node);
  const originX = screen?.pageBox.x ?? 0, originY = screen?.pageBox.y ?? 0;
  if (spec.expect === 'upright' || (spec.linear.a === 1 && spec.linear.b === 0 && spec.linear.c === 0 && spec.linear.d === 1)) {
    return [{ x: (box.x - originX) * scale, y: (box.y - originY) * scale },
      { x: (box.x + box.w - originX) * scale, y: (box.y - originY) * scale },
      { x: (box.x + box.w - originX) * scale, y: (box.y + box.h - originY) * scale },
      { x: (box.x - originX) * scale, y: (box.y + box.h - originY) * scale }];
  }
  // 从 pageBox(AABB) 中心 + 世界线性重建有序四角（独立于被测模块）
  const size = { w: spec.node.localSize.w, h: spec.node.localSize.h };
  const center = { x: box.x + box.w / 2, y: box.y + box.h / 2 };
  const L = spec.linear;
  const tx = center.x - (L.a * size.w / 2 + L.c * size.h / 2);
  const ty = center.y - (L.b * size.w / 2 + L.d * size.h / 2);
  return localCorners(size).map((p) => ({
    x: (tx + L.a * p.x + L.c * p.y - originX) * scale,
    y: (ty + L.b * p.x + L.d * p.y - originY) * scale,
  }));
};

test('旋转渲染 + 真实 Chromium + D02：双端不同屏宽、角点≤1px、SVG/烘焙不重复旋转', { skip: skipWithoutPlaywright() }, async () => {
  const { built, meta, manifest, pc, mobile } = makeBuilt();
  const ends = [['pc', pc, { width: 1920, height: 1080 }], ['mobile', mobile, { width: 300, height: 700 }]];
  for (const [end, fixture, viewport] of ends) {
    const scale = scaleFor(end, fixture.W, fixture.H, viewport);
    const extraNodes = meta.nodes.filter((node) => node.end === end && (node.shapeArt || node.rasterPrimitive));
    const model = buildRotationExpectations({ inventory: fixture.inventory, end, metaNodes: meta.nodes, assets: manifest.assets, viewport });
    await withPage(built, viewport, async (page) => {
      const rows = await contentChecks(page, meta, end, {}, { extraNodes });
      const byDom = new Map(rows.map((row) => [row.id, row]));
      for (const spec of fixture.specs) {
        const trace = meta.nodes.find((node) => node.end === end && node.nodeId === spec.node.id);
        assert.ok(trace, '缺 trace：' + end + '/' + spec.node.id);
        assert.deepEqual(trace.designBox, spec.node.pageBox, 'trace 原始设计框必须保持不变');
        const row = byDom.get(trace.domId);
        assert.ok(row?.geometry, '缺实测几何：' + end + '/' + spec.node.id);
        if (spec.expect === 'rotated') {
          const expected = model.byDom.get(trace.domId);
          assert.ok(expected, '缺 D02 旋转期望：' + end + '/' + spec.node.id);
          const judged = judgeRotationGeometry(expected, row.geometry);
          assert.equal(judged.verdict, true, end + '/' + spec.node.id + ' ' + JSON.stringify(judged.detail));
        } else {
          assert.ok(!model.byDom.has(trace.domId), '非 live 旋转文本不进入 D02 旋转期望：' + end + '/' + spec.node.id);
        }
        // 独立手算角点，每轴误差 ≤1 CSS px
        const hand = expectedHandCorners(spec, fixture, scale);
        for (let i = 0; i < 4; i++) {
          assert.ok(Math.abs(row.geometry.corners[i].x - hand[i].x) <= 1 + 1e-6,
            end + '/' + spec.node.id + ' corner ' + i + ' x ' + JSON.stringify({ actual: row.geometry.corners[i], hand: hand[i] }));
          assert.ok(Math.abs(row.geometry.corners[i].y - hand[i].y) <= 1 + 1e-6,
            end + '/' + spec.node.id + ' corner ' + i + ' y ' + JSON.stringify({ actual: row.geometry.corners[i], hand: hand[i] }));
        }
        const expectedSize = spec.expect === 'upright' || spec.baked || spec.svg
          ? { w: spec.node.pageBox.w * scale, h: spec.node.pageBox.h * scale }
          : { w: spec.node.localSize.w * scale, h: spec.node.localSize.h * scale };
        assert.ok(Math.abs(row.geometry.localSize.w - expectedSize.w) <= 1 + 1e-6, end + '/' + spec.node.id + ' w ' + JSON.stringify({ actual: row.geometry.localSize, expected: expectedSize }));
        assert.ok(Math.abs(row.geometry.localSize.h - expectedSize.h) <= 1 + 1e-6, end + '/' + spec.node.id + ' h ' + JSON.stringify({ actual: row.geometry.localSize, expected: expectedSize }));
        if (spec.expect === 'upright') {
          assert.ok(Math.abs(row.geometry.linear.a - 1) < 0.01 && Math.abs(row.geometry.linear.b) < 0.01
            && Math.abs(row.geometry.linear.c) < 0.01 && Math.abs(row.geometry.linear.d - 1) < 0.01,
          end + '/' + spec.node.id + ' 烘焙/非文本原语不得有额外旋转：' + JSON.stringify(row.geometry.linear));
        }
      }
      // 0° 无旋转节点保留 80×24 原框、角点不旋转
      const zeroTrace = meta.nodes.find((node) => node.end === end && node.nodeId === 'rot0');
      const zeroRow = byDom.get(zeroTrace.domId);
      const zeroHand = expectedHandCorners({ node: fixture.zero.node, linear: rot(0) }, fixture, scale);
      assert.ok(Math.abs(zeroRow.geometry.localSize.w - 80 * scale) <= 1);
      assert.ok(Math.abs(zeroRow.geometry.localSize.h - 24 * scale) <= 1);
      for (let i = 0; i < 4; i++) {
        assert.ok(Math.abs(zeroRow.geometry.corners[i].x - zeroHand[i].x) <= 1);
        assert.ok(Math.abs(zeroRow.geometry.corners[i].y - zeroHand[i].y) <= 1);
      }
      const css = built.files['css/styles.css'] + '\n' + built.files['css/mobile.css'];
      // 近零浮点角度保持普通文本：无 matrix、无旋转期望、恒等线性
      const nearTrace = meta.nodes.find((node) => node.end === end && node.nodeId === 'nearZero');
      const nearRow = byDom.get(nearTrace.domId);
      assert.ok(!model.byDom.has(nearTrace.domId), '近零角度不应进入旋转期望');
      assert.ok(Math.abs(nearRow.geometry.linear.a - 1) < 0.01 && Math.abs(nearRow.geometry.linear.b) < 0.01
        && Math.abs(nearRow.geometry.linear.c) < 0.01 && Math.abs(nearRow.geometry.linear.d - 1) < 0.01);
      const nearRule = [...css.matchAll(new RegExp('\\.' + nearTrace.domId + '\\{([^}]*)\\}', 'g'))].map((m) => m[1]).join(';');
      assert.doesNotMatch(nearRule, /transform:matrix\(/);
      // SVG 内部只有一次 matrix，外层元素规则没有重复旋转矩阵
      const svgTrace = meta.nodes.find((node) => node.end === end && node.nodeId === 'singleSvg');
      const svgId = svgTrace.domId;
      const vectorArtCount = await page.evaluate((id) => {
        const host = document.getElementById(id);
        const svgs = [...host.querySelectorAll('svg.vector-art')];
        return { svgs: svgs.length, matrices: svgs.flatMap((svg) => [...svg.querySelectorAll('[transform]')]).filter((el) => /matrix\(/.test(el.getAttribute('transform'))).length };
      }, svgId);
      assert.equal(vectorArtCount.svgs, 1);
      assert.equal(vectorArtCount.matrices, 1, 'SVG 矩阵只出现一次');
      const svgRule = [...css.matchAll(new RegExp('\\.' + svgId + '\\{([^}]*)\\}', 'g'))].map((m) => m[1]).join(';');
      assert.doesNotMatch(svgRule, /transform:matrix\(/);
      const bakedTrace = meta.nodes.find((node) => node.end === end && node.nodeId === 'bakedWhole');
      const bakedRule = [...css.matchAll(new RegExp('\\.' + bakedTrace.domId + '\\{([^}]*)\\}', 'g'))].map((m) => m[1]).join(';');
      assert.doesNotMatch(bakedRule, /transform:matrix\(/);
      // 被撤出范围的容器/烘焙/原语不施加额外旋转；旋转文本仍有自身矩阵
      const nestTrace = meta.nodes.find((node) => node.end === end && node.nodeId === 'nestBaked');
      const parentTrace = meta.nodes.find((node) => node.end === end && node.nodeId === 'nestParent');
      const rotPosTrace = meta.nodes.find((node) => node.end === end && node.nodeId === 'rotPos');
      const flatTrace = meta.nodes.find((node) => node.end === end && node.nodeId === 'flatChild');
      const nestRule = [...css.matchAll(new RegExp('\\.' + nestTrace.domId + '\\{([^}]*)\\}', 'g'))].map((m) => m[1]).join(';');
      const parentRule = [...css.matchAll(new RegExp('\\.' + parentTrace.domId + '\\{([^}]*)\\}', 'g'))].map((m) => m[1]).join(';');
      const rotPosRule = [...css.matchAll(new RegExp('\\.' + rotPosTrace.domId + '\\{([^}]*)\\}', 'g'))].map((m) => m[1]).join(';');
      const flatRule = [...css.matchAll(new RegExp('\\.' + flatTrace.domId + '\\{([^}]*)\\}', 'g'))].map((m) => m[1]).join(';');
      assert.doesNotMatch(parentRule, /transform:matrix\(/);
      assert.doesNotMatch(nestRule, /transform:matrix\(/);
      assert.match(rotPosRule, /transform:matrix\(0\.866025404, 0\.5, -0\.5, 0\.866025404, 0, 0\)/);
      assert.match(flatRule, /transform:matrix\(0\.866025404, 0\.5, -0\.5, 0\.866025404, 0, 0\)/);
    });
  }
});

test('D02 旋转几何篡改：取消/反向/双转/错锚/错尺寸/缺 DOM 均失败', { skip: skipWithoutPlaywright() }, async () => {
  const { built, meta, manifest, mobile } = makeBuilt();
  const viewport = { width: 300, height: 700 };
  const end = 'mobile';
  const scale = scaleFor(end, mobile.W, mobile.H, viewport);
  const model = buildRotationExpectations({ inventory: mobile.inventory, end, metaNodes: meta.nodes, assets: manifest.assets, viewport });
  const trace = (id) => meta.nodes.find((node) => node.end === end && node.nodeId === id);
  const expectedRow = (id, rows) => {
    const t = trace(id);
    return { expected: model.byDom.get(t.domId), row: rows.find((r) => r.id === t.domId) };
  };
  const angle = PI / 6;
  const c = Math.cos(angle), s = Math.sin(angle);
  const c2 = Math.cos(2 * angle), s2 = Math.sin(2 * angle);
  const mutations = [
    ['取消', (id) => '#' + id + '{transform:none!important}'],
    ['反向', (id) => '#' + id + '{transform:matrix(' + [c, -s, s, c].map((n) => n.toFixed(9)).join(', ') + ', 0, 0)!important}'],
    ['双转', (id) => '#' + id + '{transform:matrix(' + [c2, s2, -s2, c2].map((n) => n.toFixed(9)).join(', ') + ', 0, 0)!important}'],
    ['改原点', (id) => '#' + id + '{left:calc(var(--left) + 6px)!important;top:calc(var(--top) + 4px)!important}'],
    ['改偏移', (id) => '#' + id + '{margin-left:5px!important;margin-top:5px!important}'],
    ['换外框尺寸', (id) => '#' + id + '{width:calc(var(--width) + 8px)!important;height:calc(var(--height) + 4px)!important}'],
  ];
  const targetId = trace('rotPos').domId;
  for (const [name, cssFor] of mutations) {
    await withPage(built, viewport, async (page) => {
      const rows = await contentChecks(page, meta, end);
      const { expected, row } = expectedRow('rotPos', rows);
      const verdict = judgeRotationGeometry(expected, row?.geometry);
      assert.equal(verdict.verdict, false, name + ' 必须 D02 fail');
      assert.ok(verdict.detail && (verdict.detail.maxCornerError || verdict.detail.sizeError), name + ' 需给数值证据');
    }, { extraCss: cssFor(targetId) });
  }
  await withPage(built, viewport, async (page) => {
    await page.evaluate((id) => document.getElementById(id)?.remove(), trace('rotNeg').domId);
    const rows = await contentChecks(page, meta, end);
    const { expected, row } = expectedRow('rotNeg', rows);
    assert.equal(row.matches, 0);
    assert.equal(judgeRotationGeometry(expected, row.geometry).verdict, false, '缺 DOM 必须 fail');
  });
});


test('修前反例1 模态作用域 state 镜像与同名隔离', () => {
  const viewport = { width: 750, height: 1624 };
  const run = (fixture) => {
    const built = buildPage({ baseLanguage: 'cn', ends: ['mobile'], manifest: { fonts: [font], assets: [] }, pairing: {},
      inventories: { mobile: fixture.inventory }, dataContract: fixture.dataContract });
    const model = buildRotationExpectations({ inventory: fixture.inventory, end: 'mobile',
      metaNodes: built.trace.nodes, assets: [], viewport, baseLanguage: 'cn', dataContract: fixture.dataContract });
    return { built, model };
  };
  // 正常 modal owner + modal scope I 镜像
  const fixture = makeModalDeclaredOwnersFixture({ ownerIds: ['modalBtn'], withMirror: true });
  const { built, model } = run(fixture);
  assert.deepEqual(model.issues, []);
  assert.equal(model.claims.length, 2);
  assert.ok(model.claims.every((claim) => claim.ownerScope === fixture.modalScope && claim.ownerId === 'modalBtn'));
  assert.ok(model.claims.every((claim) => claim.pageNodeId && claim.pageNodeId.startsWith('ImodalBtn;')));
  assert.ok(model.claims.every((claim) => model.byDom.get(claim.domId)?.originKind === 'modal'));
  assert.equal(model.expectedTargets.filter((target) => target.scope === fixture.modalScope).length >= 2, true);
  assert.ok(model.claims.every((claim) => model.expectedTargets.some((target) => target.key === claim.pageKey && target.mode === 'state')));
  // 合法无镜像仍保留
  const noMirrorFixture = makeModalDeclaredOwnersFixture({ ownerIds: ['modalBtn'], withMirror: false });
  const noMirrorRun = run(noMirrorFixture);
  assert.deepEqual(noMirrorRun.model.issues, []);
  assert.equal(noMirrorRun.model.claims.length, 2);
  assert.ok(noMirrorRun.model.claims.every((claim) => claim.pageNodeId === null));

  // 嵌套 modal：外层 modal owner 内层 component-set hostNested + modal scope 镜像
  const nested = makeNestedStateFixture({ outerOwners: ['ownerOuter'], declaration: 'nested', mirrorText: true, modal: true });
  const nestedRun = run(nested);
  assert.deepEqual(nestedRun.model.issues, []);
  assert.equal(nestedRun.model.claims.length, 2);
  assert.ok(nestedRun.model.claims.every((claim) => claim.pageNodeId && claim.pageNodeId.startsWith('IownerOuter;hostNested;')));
  assert.ok(nestedRun.model.claims.every((claim) => nestedRun.model.byDom.get(claim.domId)?.originKind === 'modal'));

  // 错根：镜像存在但不在同一 modal root/owner 祖先链下，不得当镜像或首条
  const wrongRoot = makeModalDeclaredOwnersFixture({ ownerIds: ['modalBtn'], withMirror: true });
  const wrongMirror = wrongRoot.inventory.attachments.modals[0].nodes.find((node) => node.id.startsWith('ImodalBtn;'));
  wrongMirror.parentId = 'otherOwner';
  wrongMirror.ancestorIds = ['modalRoot', 'otherOwner'];
  const wrongRootRun = run(wrongRoot);
  assert.equal(wrongRootRun.model.claims.some((claim) => claim.pageNodeId === wrongMirror.id), false);
  const wrongRootOn = wrongRootRun.model.claims.find((claim) => claim.stateFaceValue === 'on');
  assert.ok(wrongRootOn ? wrongRootOn.pageNodeId === null : wrongRootRun.model.issues.length > 0);

  // 同名跨 scope 隔离：page scope 同名 I 镜像不得被 modal owner 采用
  const crossScope = makeModalDeclaredOwnersFixture({ ownerIds: ['modalBtn'], withMirror: false });
  const modalOwner = crossScope.inventory.attachments.modals[0].nodes.find((node) => node.id === 'modalBtn');
  crossScope.inventory.nodes.push({ id: 'ImodalBtn;ton', scope: 'page', role: 'copy', type: 'TEXT', status: 'determined',
    parentId: modalOwner.id, ancestorIds: ['sec', modalOwner.id], localSize: { w: 80, h: 24 }, rotation: PI / 6,
    text: { characters: 'Hi on', fontSize: 20, lineHeight: 24, fontFamily: 'Face', fontWeight: 400, color: { r: 1, g: 1, b: 1 } },
    box: rect(229, 309, 81, 60), pageBox: rect(229, 309, 81, 60), parentBox: rect(29, 9, 81, 60) });
  const crossRun = run(crossScope);
  assert.equal(crossRun.model.claims.length, 2);
  assert.ok(crossRun.model.claims.every((claim) => !claim.pageNodeId));

  // 同 scope 重复镜像：不得取首条或当无镜像，必须歧义红
  const dupBase = makeModalDeclaredOwnersFixture({ ownerIds: ['modalBtn'], withMirror: true });
  const dupBuilt = buildPage({ baseLanguage: 'cn', ends: ['mobile'], manifest: { fonts: [font], assets: [] }, pairing: {},
    inventories: { mobile: dupBase.inventory }, dataContract: dupBase.dataContract });
  const dup = structuredClone(dupBase.inventory);
  const mirror = dup.attachments.modals[0].nodes.find((node) => node.id === 'ImodalBtn;ton');
  dup.attachments.modals[0].nodes.push({ ...mirror });
  const dupModel = buildRotationExpectations({ inventory: dup, end: 'mobile',
    metaNodes: dupBuilt.trace.nodes, assets: [], viewport, baseLanguage: 'cn', dataContract: dupBase.dataContract });
  assert.equal(dupModel.claims.some((claim) => claim.pageNodeId === mirror.id), false);
  assert.ok(dupModel.issues.some((item) => item.reason === 'instance-source-ambiguous'));

  // 缺镜像：built trace 指向镜像但镜像已删 -> 不得退回合法无镜像
  const missingBase = makeModalDeclaredOwnersFixture({ ownerIds: ['modalBtn'], withMirror: true });
  const missingBuilt = buildPage({ baseLanguage: 'cn', ends: ['mobile'], manifest: { fonts: [font], assets: [] }, pairing: {},
    inventories: { mobile: missingBase.inventory }, dataContract: missingBase.dataContract });
  const missingInventory = structuredClone(missingBase.inventory);
  missingInventory.attachments.modals[0].nodes = missingInventory.attachments.modals[0].nodes.filter((node) => !String(node.id).startsWith('I'));
  const missingModel = buildRotationExpectations({ inventory: missingInventory, end: 'mobile',
    metaNodes: missingBuilt.trace.nodes, assets: [], viewport, baseLanguage: 'cn', dataContract: missingBase.dataContract });
  assert.ok(missingModel.issues.some((item) => item.reason === 'instance-source-missing' || item.reason === 'instance-source-trace-missing' || item.reason === 'instance-source-missing'));

  // 伪造镜像：改坏镜像框/来源，不得放行
  const forged = makeModalDeclaredOwnersFixture({ ownerIds: ['modalBtn'], withMirror: true });
  const forgedMirror = forged.inventory.attachments.modals[0].nodes.find((node) => node.id === 'ImodalBtn;ton');
  forgedMirror.pageBox.x += 11; forgedMirror.pageBox.y += 7;
  forgedMirror.box = { ...forgedMirror.pageBox };
  const forgedRun = run(forged);
  assert.equal(forgedRun.model.claims.some((claim) => claim.pageNodeId === forgedMirror.id), false);
  assert.ok(forgedRun.model.issues.length > 0);
});

test('修前反例3 instanceTextWorld 完整仿射契约与零角局部原点', () => {
  const O = { ...rot(0.2), e: 500, f: 600 };
  const V = { ...rot(0.3), e: 20, f: 40 };
  const local = { ...rot(0.5), e: 30, f: 10 };
  const M = handMul(V, local);
  const masterSize = { w: 80, h: 24 };
  const direct = (u, v) => {
    const localPoint = { x: 30 + (local.a * u + local.c * v), y: 10 + (local.b * u + local.d * v) };
    return { x: 500 + (O.a * localPoint.x + O.c * localPoint.y), y: 600 + (O.b * localPoint.x + O.d * localPoint.y) };
  };
  const result = instanceTextWorld({ ownerWorld: O, ownerSize: { w: 200, h: 120 },
    variantWorld: V, variantSize: { w: 160, h: 120 }, masterWorld: M, masterSize });
  const expectedCenter = direct(40, 12);
  assert.ok(Math.abs(expectedCenter.x - 550.27837927) < 1e-7 && Math.abs(expectedCenter.y - 650.70755944) < 1e-7);
  assert.ok(Math.abs(result.center.x - expectedCenter.x) < 1e-8 && Math.abs(result.center.y - expectedCenter.y) < 1e-8);
  const expectedLinear = rot(0.7);
  for (const key of ['a', 'b', 'c', 'd']) assert.ok(Math.abs(result.linear[key] - expectedLinear[key]) < 1e-8, key);
  const masterCorners = [[0, 0], [80, 0], [80, 24], [0, 24]];
  const expectedCorners = masterCorners.map(([u, v]) => direct(u, v));
  for (let i = 0; i < 4; i++) {
    assert.ok(Math.abs(result.corners[i].x - expectedCorners[i].x) < 1e-8, 'corner x ' + i);
    assert.ok(Math.abs(result.corners[i].y - expectedCorners[i].y) < 1e-8, 'corner y ' + i);
  }
  const xs = expectedCorners.map((point) => point.x), ys = expectedCorners.map((point) => point.y);
  assert.ok(Math.abs(result.box.x - Math.min(...xs)) < 1e-8 && Math.abs(result.box.y - Math.min(...ys)) < 1e-8);
  assert.ok(Math.abs(result.box.w - (Math.max(...xs) - Math.min(...xs))) < 1e-8
    && Math.abs(result.box.h - (Math.max(...ys) - Math.min(...ys))) < 1e-8);
  // 等/不等 owner、variant 尺寸不得改变完整仿射结果（不能按中心差或尺寸差居中）
  const resized = instanceTextWorld({ ownerWorld: O, ownerSize: { w: 400, h: 20 },
    variantWorld: V, variantSize: { w: 50, h: 90 }, masterWorld: M, masterSize });
  for (const key of ['e', 'f', 'a', 'b', 'c', 'd']) assert.ok(Math.abs(result.world[key] - resized.world[key]) < 1e-9, key);
  assert.deepEqual(resized.corners, result.corners);
  // 零旋转不等尺寸：按局部原点 owner.x + master.x - variant.x 对齐，不按尺寸差居中
  const Ozero = handTranslate(100, 10), Vzero = handTranslate(20, 40);
  const Mzero = handMul(Vzero, handTranslate(30, 10));
  const zero = instanceTextWorld({ ownerWorld: Ozero, ownerSize: { w: 11, h: 22 },
    variantWorld: Vzero, variantSize: { w: 33, h: 44 }, masterWorld: Mzero, masterSize: { w: 80, h: 24 } });
  assert.ok(Math.abs(zero.world.e - 130) < 1e-9 && Math.abs(zero.world.f - 20) < 1e-9);
  assert.ok(Math.abs(zero.center.x - 170) < 1e-9 && Math.abs(zero.center.y - 32) < 1e-9);
  assert.deepEqual(zero.corners, masterCorners.map(([u, v]) => ({ x: 130 + u, y: 20 + v })));
  // V 非零旋转、owner 零旋转：仍只由完整仿射决定
  const Ounit = handTranslate(500, 600);
  const Vnonzero = { ...rot(0.3), e: 20, f: 40 };
  const Mnonzero = handMul(Vnonzero, local);
  const vrun = instanceTextWorld({ ownerWorld: Ounit, ownerSize: { w: 200, h: 120 },
    variantWorld: Vnonzero, variantSize: { w: 160, h: 120 }, masterWorld: Mnonzero, masterSize });
  const directV = (u, v) => handApply(Ounit, ...Object.values(handApply(local, u, v)));
  const expectedV = directV(40, 12);
  assert.ok(Math.abs(vrun.center.x - expectedV.x) < 1e-8 && Math.abs(vrun.center.y - expectedV.y) < 1e-8);
  assert.ok(Math.abs(vrun.linear.a - rot(0.5).a) < 1e-8 && Math.abs(vrun.linear.b - rot(0.5).b) < 1e-8);
});

test('修前反例4 state 宿主完整切换语义校验', () => {
  const viewport = { width: 750, height: 1624 };
  const fixture = makeStateFixture({ withMirror: true });
  const { built, model } = (() => {
    const page = buildPage({ baseLanguage: 'cn', ends: ['mobile'], manifest: { fonts: [font], assets: [] }, pairing: {},
      inventories: { mobile: fixture.inventory } });
    return { built: page, model: buildRotationExpectations({ inventory: fixture.inventory, end: 'mobile',
      metaNodes: page.trace.nodes, assets: [], viewport, baseLanguage: 'cn' }) };
  })();
  const makeFacts = (mutate = null) => {
    const checks = model.claims.map((claim) => {
      const expected = model.byDom.get(claim.domId);
      return { id: claim.domId, matches: 1, geometry: {
        localSize: { w: expected.size.w, h: expected.size.h }, linear: { ...expected.linear },
        corners: expected.corners.map((point) => ({ ...point })), originKind: 'screen',
        sectionId: expected.screenDomId, visible: true,
      } };
    });
    const domFacts = model.claims.map((claim) => ({
      domId: claim.domId, exists: true, count: 1, state: {
        hostExists: true, hostCount: 1, hostId: claim.ownerDomId,
        hostStateHostAttr: claim.stateHostAttr, hostStateValue: 'on', hostVisible: true,
        faceExists: true, faceValue: claim.stateFaceValue, faceDirect: true, insideFace: true,
        nearestHostId: claim.ownerDomId, matchingFaceCount: 1,
        faceHidden: claim.stateFaceValue !== 'on', faceInert: claim.stateFaceValue !== 'on',
        faces: [
          { value: 'on', hidden: false, inert: false, display: 'grid', visibility: 'visible', visible: true },
          { value: 'off', hidden: true, inert: true, display: 'none', visibility: 'visible', visible: false },
        ],
      },
    }));
    if (mutate) mutate(domFacts);
    return { checks, domFacts };
  };
  const good = judgeRotationInstanceClaims({ model, ...makeFacts() });
  assert.deepEqual(good.failures, []);
  assert.equal(good.validPageKeys.size, 2);
  // 合法当前状态切换到 off：不锁初始
  const offFacts = makeFacts((facts) => {
    for (const fact of facts) {
      fact.state.hostStateValue = 'off';
      fact.state.faces[0] = { value: 'on', hidden: true, inert: true, display: 'none', visibility: 'visible', visible: false };
      fact.state.faces[1] = { value: 'off', hidden: false, inert: false, display: 'grid', visibility: 'visible', visible: true };
    }
  });
  const offVerdict = judgeRotationInstanceClaims({ model, ...offFacts });
  assert.deepEqual(offVerdict.failures, []);
  assert.equal(offVerdict.validPageKeys.size, 2);

  const rejected = (name, mutate) => {
    const verdict = judgeRotationInstanceClaims({ model, ...makeFacts(mutate) });
    assert.ok(verdict.failures.length > 0, name + ' 必须红');
    assert.ok(verdict.validPageKeys.size < 2, name + ' 不得有效认领全部');
  };
  rejected('两面都显', (facts) => { for (const fact of facts) fact.state.faces[1] = { ...fact.state.faces[1], hidden: false, inert: false, display: 'grid', visible: true }; });
  rejected('两面都隐', (facts) => { for (const fact of facts) fact.state.faces[0] = { ...fact.state.faces[0], hidden: true, inert: true, display: 'none', visible: false }; });
  rejected('活动面属性/显示冲突', (facts) => { for (const fact of facts) fact.state.faces[0] = { ...fact.state.faces[0], display: 'none', visible: false }; });
  rejected('非活动面属性/显示冲突', (facts) => { for (const fact of facts) fact.state.faces[1] = { ...fact.state.faces[1], display: 'grid', visible: true }; });
  rejected('data-state 与活动面不符', (facts) => { for (const fact of facts) fact.state.hostStateValue = 'off'; });
  rejected('缺活动面', (facts) => { for (const fact of facts) fact.state.faces = [{ value: 'off', hidden: true, inert: true, display: 'none', visibility: 'visible', visible: false }]; });
  rejected('活动面 hidden 伪造', (facts) => { for (const fact of facts) fact.state.faces[0] = { ...fact.state.faces[0], hidden: true, visible: false }; });

  // 隐藏祖先/未激活外层/弹窗/设备：不要求后代屏幕可见，但仍校自身语义
  const hiddenHost = judgeRotationInstanceClaims({ model, ...makeFacts((facts) => {
    for (const fact of facts) {
      fact.state.hostVisible = false;
      fact.state.faces[0] = { ...fact.state.faces[0], visible: false };
    }
  }) });
  assert.deepEqual(hiddenHost.failures, []);
  const hiddenConflict = judgeRotationInstanceClaims({ model, ...makeFacts((facts) => {
    for (const fact of facts) {
      fact.state.hostVisible = false;
      fact.state.faces[0] = { ...fact.state.faces[0], display: 'none', visible: false };
    }
  }) });
  assert.ok(hiddenConflict.failures.length > 0);

  // legacy 无 dataContract：toggle-state/bindings 路径同样按完整语义核对
  const legacyBuilt = buildPage({ baseLanguage: 'cn', ends: ['mobile'], manifest: { fonts: [font], assets: [] }, pairing: {},
    inventories: { mobile: fixture.inventory } });
  const legacyModel = buildRotationExpectations({ inventory: fixture.inventory, end: 'mobile',
    metaNodes: legacyBuilt.trace.nodes, assets: [], viewport, baseLanguage: 'cn' });
  assert.equal(legacyModel.claims.length, 2);
  const legacyGood = judgeRotationInstanceClaims({ model: legacyModel, ...makeFacts((facts) => {
    for (const fact of facts) fact.state.hostStateValue = 'on';
  }) });
  assert.deepEqual(legacyGood.failures, []);
});

test('修前反例2 嵌套旋转逐层仿射与 CSS/trace/D02', () => {
  const viewport = { width: 750, height: 1624 };
  const cases = [
    { name: '单投影无镜像 +0.2', outerOwners: ['ownerOuter'], rotations: [0.2], mirrorText: false },
    { name: '单投影有镜像 -0.2', outerOwners: ['ownerOuter'], rotations: [-0.2], mirrorText: true },
    { name: '双投影无镜像 ±0.2', outerOwners: ['ownerOuter', 'ownerOuterB'], rotations: [0.2, -0.2], mirrorText: false },
    { name: '双投影有镜像 ±0.2', outerOwners: ['ownerOuter', 'ownerOuterB'], rotations: [0.2, -0.2], mirrorText: true },
    { name: 'modal 无镜像 +0.2', outerOwners: ['ownerOuter'], rotations: [0.2], mirrorText: false, modal: true },
    { name: 'modal 有镜像 -0.2', outerOwners: ['ownerOuter'], rotations: [-0.2], mirrorText: true, modal: true },
  ];
  let negativeExpected = null;
  for (const spec of cases) {
    const fixture = makeNestedStateFixture({ outerOwners: spec.outerOwners, declaration: 'nested',
      mirrorText: spec.mirrorText, modal: Boolean(spec.modal) });
    const allModals = fixture.inventory.attachments.modals?.[0]?.nodes ?? [];
    const allNodes = [...fixture.inventory.nodes, ...allModals];
    for (const ownerId of spec.outerOwners) {
      const ownerNode = allNodes.find((node) => node.id === ownerId);
      ownerNode.rotation = spec.rotations[spec.outerOwners.indexOf(ownerId)];
      ownerNode.localSize = { w: 200, h: 120 };
    }
    const expectedFor = (ownerId, face) => {
      const index = spec.outerOwners.indexOf(ownerId);
      const r = spec.rotations[index];
      const ownerBox = rect(400 + index * 260, 500, 200, 120);
      const ownerNode = allNodes.find((node) => node.id === ownerId);
      assert.ok(ownerNode);
      ownerNode.rotation = r;
      ownerNode.localSize = { w: 200, h: 120 };
      const Wowner = handWorld(ownerNode, r);
      const WouterVariant = handTranslate(20, 20);
      const WnestedSource = handTranslate(60, 50);
      const Whost = handMul(Wowner, handMul(handInv(WouterVariant), WnestedSource));
      const info = fixture.textData.get(face);
      const WinnerVariant = handTranslate(info.variantBox.x, info.variantBox.y);
      const Wmaster = handWorld({ pageBox: info.placed.box, localSize: { w: 80, h: 24 } }, PI / 6);
      const T = handMul(Whost, handMul(handInv(WinnerVariant), Wmaster));
      const masterCorners = [[0, 0], [80, 0], [80, 24], [0, 24]];
      const corners = masterCorners.map(([u, v]) => handApply(T, u, v));
      const xs = corners.map((point) => point.x), ys = corners.map((point) => point.y);
      const box = { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
      const center = handApply(T, 40, 12);
      const domOrigin = { x: ownerBox.x + (60 - 20), y: ownerBox.y + (50 - 20) };
      return { ownerId, face, r, T, corners, box, center, domOrigin };
    };
    // 镜像页节点框也必须按同一独立期望更新（不是用 trace 自证）
    if (spec.mirrorText) {
      for (const ownerId of spec.outerOwners) {
        for (const face of ['on', 'off']) {
          const exp = expectedFor(ownerId, face);
          const info = fixture.textData.get(face);
          const mirror = allNodes.find((node) => node.id === 'I' + ownerId + ';hostNested;' + info.textId);
          assert.ok(mirror, '镜像存在 ' + ownerId + ' ' + face);
          mirror.box = { ...exp.box }; mirror.pageBox = { ...exp.box };
          mirror.localSize = { w: 80, h: 24 };
          mirror.rotation = PI / 6;
          const ownerNode = allNodes.find((node) => node.id === ownerId);
          mirror.parentBox = relativeBox(exp.box, ownerNode.pageBox);
        }
      }
      for (const ownerId of spec.outerOwners) {
        const ownerNode = allNodes.find((node) => node.id === ownerId);
        if (spec.rotations[spec.outerOwners.indexOf(ownerId)] !== 0) {
          ownerNode.localSize = { w: 200, h: 120 };
        }
      }
    }
    const built = buildPage({ baseLanguage: 'cn', ends: ['mobile'], manifest: { fonts: [font], assets: [] }, pairing: {},
      inventories: { mobile: fixture.inventory }, dataContract: fixture.dataContract });
    const model = buildRotationExpectations({ inventory: fixture.inventory, end: 'mobile',
      metaNodes: built.trace.nodes, assets: [], viewport, baseLanguage: 'cn', dataContract: fixture.dataContract });
    assert.deepEqual(model.issues, [], spec.name);
    assert.equal(model.claims.length, spec.outerOwners.length * 2, spec.name);
    const css = built.files['css/mobile.css'] + '\n' + built.files['css/styles.css'];
    for (const claim of model.claims) {
      const outerOwnerId = spec.outerOwners.find((id) => {
        const ownerNode = allNodes.find((node) => node.id === id);
        return claim.ownerId === id
          || (claim.pageNodeId && claim.pageNodeId.startsWith('I' + id + ';'))
          || (ownerNode && claim.ownerDomId && claim.ownerDomId.endsWith('-' + testSlug('mobile', ownerNode)));
      });
      assert.ok(outerOwnerId, spec.name + ' claim 必须可归到外层 owner 投影');
      const exp = expectedFor(outerOwnerId, claim.stateFaceValue);
      assert.equal(claim.ownerRotated, true, spec.name + ' 外层旋转/实例旋转必须识别 ' + JSON.stringify({ ownerId: claim.ownerId, ownerDomId: claim.ownerDomId, sourceBox: claim.sourceBox, linear: claim.linear, ownerScope: claim.ownerScope, rootOwnerScope: claim.rootOwnerScope }));
      assert.ok(['x', 'y', 'w', 'h'].every((side) => Math.abs(claim.sourceBox[side] - exp.box[side]) < 0.01),
        spec.name + ' sourceBox ' + JSON.stringify({ claim: claim.sourceBox, exp: exp.box }));
      assert.ok(Math.abs(claim.linear.a - exp.T.a) < 1e-6 && Math.abs(claim.linear.b - exp.T.b) < 1e-6
        && Math.abs(claim.linear.c - exp.T.c) < 1e-6 && Math.abs(claim.linear.d - exp.T.d) < 1e-6, spec.name + ' linear');
      const trace = built.trace.nodes.find((row) => row.domId === claim.domId);
      assert.ok(trace, spec.name + ' trace');
      assert.ok(['x', 'y', 'w', 'h'].every((side) => Math.abs(trace.pageDesignBox[side] - exp.box[side]) < 0.05),
        spec.name + ' trace box ' + JSON.stringify({ trace: trace.pageDesignBox, exp: exp.box }));
      const rule = [...css.matchAll(new RegExp('\\.' + claim.domId + '\\{([^}]*)\\}', 'g'))].map((match) => match[1]).join(';');
      const matrix = rule.match(/transform:matrix\(([^)]+)\)/);
      assert.ok(matrix, spec.name + ' 生成 CSS 必须含完整矩阵');
      const [a, b, c, d] = matrix[1].split(',').map(Number);
      assert.ok(Math.abs(a - exp.T.a) < 1e-5 && Math.abs(b - exp.T.b) < 1e-5
        && Math.abs(c - exp.T.c) < 1e-5 && Math.abs(d - exp.T.d) < 1e-5, spec.name + ' CSS 矩阵不得漏转/双转');
      const left = rule.match(/--left:([-0-9.eE]+)rem/);
      const top = rule.match(/--top:([-0-9.eE]+)rem/);
      assert.ok(left && top, spec.name + ' CSS left/top');
      assert.ok(Math.abs(Number(left[1]) * 200 - (exp.T.e - exp.domOrigin.x)) < 0.05, spec.name + ' CSS left 相对真实 containing block');
      assert.ok(Math.abs(Number(top[1]) * 200 - (exp.T.f - exp.domOrigin.y)) < 0.05, spec.name + ' CSS top 相对真实 containing block');
      const expected = model.byDom.get(claim.domId);
      assert.ok(expected, spec.name + ' byDom');
      assert.equal(expected.originKind, spec.modal ? 'modal' : 'screen');
      assert.equal(expected.scale, 1);
      for (let i = 0; i < 4; i++) {
        assert.ok(Math.abs(expected.corners[i].x - exp.corners[i].x) < 0.05
          && Math.abs(expected.corners[i].y - exp.corners[i].y) < 0.05, spec.name + ' 有序四角 ' + i);
      }
      const centerX = (expected.corners[0].x + expected.corners[2].x) / 2;
      const centerY = (expected.corners[0].y + expected.corners[2].y) / 2;
      assert.ok(Math.abs(centerX - exp.center.x) < 0.05 && Math.abs(centerY - exp.center.y) < 0.05,
        spec.name + ' 独立手算中心 ' + JSON.stringify({ center: { x: centerX, y: centerY }, exp: exp.center }));
      if (spec.mirrorText) assert.ok(claim.pageNodeId && claim.pageNodeId.startsWith('I' + outerOwnerId + ';hostNested;'));
      else assert.equal(claim.pageNodeId, null);
      if (!negativeExpected) negativeExpected = { expected, exp };
    }
  }
  // 漏转/双转必须判红
  const { expected, exp } = negativeExpected;
  const buildMeasured = (linear, center) => {
    const corners = [[0, 0], [80, 0], [80, 24], [0, 24]].map(([u, v]) => {
      const dx = u - 40, dy = v - 12;
      return { x: center.x + linear.a * dx + linear.c * dy, y: center.y + linear.b * dx + linear.d * dy };
    });
    return { localSize: { w: 80, h: 24 }, linear, corners, originKind: expected.originKind ?? 'screen',
      modalId: expected.modalDomId ?? null, sectionId: expected.screenDomId ?? null, visible: true };
  };
  const missingOuter = rot(PI / 6);
  const doubleOuter = rot(PI / 6 + exp.r * 2);
  assert.equal(judgeRotationGeometry(expected, buildMeasured(missingOuter, exp.center)).verdict, false, '漏外层旋转必须红');
  assert.equal(judgeRotationGeometry(expected, buildMeasured(doubleOuter, exp.center)).verdict, false, '双转外层旋转必须红');
});

test('state 宿主真实 DOM 语义 Chromium：双面/祖先隐藏/嵌套/激活切换/属性快照还原', { skip: skipWithoutPlaywright() }, async () => {
  const viewport = { width: 375, height: 812 };
  const legacy = makeStateFixture({ withMirror: true });
  const built = buildPage({ baseLanguage: 'cn', ends: ['mobile'], manifest: { fonts: [font], assets: [] }, pairing: {},
    inventories: { mobile: legacy.inventory } });
  const meta = { baseLanguage: 'cn', ends: ['mobile'], nodes: built.trace.nodes, tabBindings: [] };
  const model = buildRotationExpectations({ inventory: legacy.inventory, end: 'mobile',
    metaNodes: built.trace.nodes, assets: [], viewport, baseLanguage: 'cn' });
  assert.deepEqual(model.issues, []);
  assert.equal(model.claims.length, 2);
  const hostId = model.claims[0].ownerDomId;
  await withPage(built, viewport, async (page) => {
    const inspect = async () => {
      const checks = await contentChecks(page, meta, 'mobile');
      const facts = await collectRotationClaimDomFacts(page, model.claims);
      return { checks, facts, verdict: judgeRotationInstanceClaims({ model, checks, domFacts: facts }) };
    };
    const snapshot = () => page.evaluate((id) => {
      const host = document.getElementById(id);
      return {
        state: host.getAttribute('data-state'),
        stateHost: host.getAttribute('data-state-host'),
        hidden: host.getAttribute('hidden'), inert: host.getAttribute('inert'), style: host.getAttribute('style'),
        faces: [...host.children].filter((face) => face.classList.contains('variant-face'))
          .map((face) => ({ value: face.getAttribute('data-variant-value'), hidden: face.getAttribute('hidden'),
            inert: face.getAttribute('inert'), style: face.getAttribute('style') })),
      };
    }, hostId);
    const restoreSnapshot = (snap) => page.evaluate(({ id, snap }) => {
      const host = document.getElementById(id);
      const setAttr = (el, name, value) => value === null ? el.removeAttribute(name) : el.setAttribute(name, value);
      setAttr(host, 'data-state', snap.state); setAttr(host, 'data-state-host', snap.stateHost);
      setAttr(host, 'hidden', snap.hidden); setAttr(host, 'inert', snap.inert); setAttr(host, 'style', snap.style);
      const faces = [...host.children].filter((face) => face.classList.contains('variant-face'));
      for (const face of faces) {
        const saved = snap.faces.find((item) => item.value === face.getAttribute('data-variant-value'));
        if (!saved) continue;
        setAttr(face, 'hidden', saved.hidden); setAttr(face, 'inert', saved.inert); setAttr(face, 'style', saved.style);
      }
    }, { id: hostId, snap });

    const snapOn = await snapshot();
    let out = await inspect();
    assert.deepEqual(out.verdict.failures, []);
    assert.equal(out.verdict.validPageKeys.size, 2);
    assert.deepEqual(await snapshot(), snapOn, '量测与事实采集后宿主/face 属性必须原样恢复');
    const onFact = out.facts.find((fact) => fact.state.hostStateValue === 'on').state;
    assert.equal(onFact.hostVisible, true);
    assert.equal(onFact.faces.length, 2);
    assert.equal(onFact.faces.find((face) => face.value === 'on').visible, true);
    assert.equal(onFact.faces.find((face) => face.value === 'off').hidden, true);
    assert.equal(onFact.faces.find((face) => face.value === 'off').inert, true);
    assert.equal(onFact.faces.find((face) => face.value === 'off').display, 'none');

    // 激活切换到 off：不把当前状态强锁初始
    await page.evaluate((id) => {
      const host = document.getElementById(id);
      host.setAttribute('data-state', 'off');
      for (const face of host.querySelectorAll(':scope > .variant-face')) {
        const show = face.getAttribute('data-variant-value') === 'off';
        face.toggleAttribute('hidden', !show); face.toggleAttribute('inert', !show);
      }
    }, hostId);
    const snapOff = await snapshot();
    out = await inspect();
    assert.deepEqual(out.verdict.failures, []);
    assert.equal(out.verdict.validPageKeys.size, 2);
    assert.deepEqual(await snapshot(), snapOff);
    assert.equal(out.facts.find((fact) => fact.state.hostStateValue === 'off').state.faces
      .find((face) => face.value === 'off').visible, true);

    // 伪造两面都显：必须红
    await page.evaluate((id) => {
      const host = document.getElementById(id);
      for (const face of host.querySelectorAll(':scope > .variant-face')) face.removeAttribute('hidden');
    }, hostId);
    out = await inspect();
    assert.ok(out.verdict.failures.length > 0, '两面都显必须红');
    assert.ok(out.verdict.validPageKeys.size < 2);
    await restoreSnapshot(snapOff);
    out = await inspect();
    assert.deepEqual(out.verdict.failures, []);

    // 祖先隐藏（未激活外层/设备/弹窗）：不要求后代屏幕可见，但仍校自身语义
    await page.evaluate(() => { document.querySelector('[data-screen] .screen-content')?.setAttribute('hidden', ''); });
    out = await inspect();
    assert.deepEqual(out.verdict.failures, []);
    assert.equal(out.facts.every((fact) => fact.state.hostVisible === false), true);
    await page.evaluate((id) => {
      const host = document.getElementById(id);
      const active = [...host.children].find((face) => face.getAttribute('data-variant-value') === 'off');
      active.style.setProperty('display', 'none', 'important');
    }, hostId);
    out = await inspect();
    assert.ok(out.verdict.failures.length > 0, '隐藏祖先下活动面自身 display:none 仍必须红');
    await page.evaluate((id) => {
      const host = document.getElementById(id);
      for (const face of host.querySelectorAll(':scope > .variant-face')) face.removeAttribute('style');
      document.querySelector('[data-screen] .screen-content')?.removeAttribute('hidden');
    }, hostId);
    out = await inspect();
    assert.deepEqual(out.verdict.failures, []);
  });

  // 嵌套状态宿主：外层 variant 内的内层 data-state-host 同样核对自身语义与祖先隐藏
  const nestedFixture = makeNestedStateFixture({ declaration: 'nested', mirrorText: false });
  const nestedBuilt = buildPage({ baseLanguage: 'cn', ends: ['mobile'], manifest: { fonts: [font], assets: [] }, pairing: {},
    inventories: { mobile: nestedFixture.inventory }, dataContract: nestedFixture.dataContract });
  const nestedMeta = { baseLanguage: 'cn', ends: ['mobile'], nodes: nestedBuilt.trace.nodes, tabBindings: [] };
  const nestedModel = buildRotationExpectations({ inventory: nestedFixture.inventory, end: 'mobile',
    metaNodes: nestedBuilt.trace.nodes, assets: [], viewport, baseLanguage: 'cn', dataContract: nestedFixture.dataContract });
  assert.deepEqual(nestedModel.issues, []);
  assert.equal(nestedModel.claims.length, 2);
  await withPage(nestedBuilt, viewport, async (page) => {
    const checks = await contentChecks(page, nestedMeta, 'mobile');
    let facts = await collectRotationClaimDomFacts(page, nestedModel.claims);
    let verdict = judgeRotationInstanceClaims({ model: nestedModel, checks, domFacts: facts });
    assert.deepEqual(verdict.failures, []);
    assert.equal(verdict.validPageKeys.size, 2);
    await page.evaluate(() => { document.querySelector('[data-screen] .screen-content')?.setAttribute('hidden', ''); });
    facts = await collectRotationClaimDomFacts(page, nestedModel.claims);
    verdict = judgeRotationInstanceClaims({ model: nestedModel, checks, domFacts: facts });
    assert.deepEqual(verdict.failures, []);
    assert.equal(facts.every((fact) => fact.state.hostVisible === false), true);
  });
});

function buildNestedZeroChildFixture({ outerOwners = ['ownerOuter'], rotations = [0.2], mirrorText = false,
  modal = false, declaration = 'nested', mirrorHost = false, mirrorBindings = false, mirrorAction = false } = {}) {
  const fixture = makeNestedStateFixture({ outerOwners, declaration, mirrorText, modal,
    innerRotation: 0, mirrorHost, mirrorBindings, mirrorAction });
  const allModals = fixture.inventory.attachments.modals?.[0]?.nodes ?? [];
  const allNodes = [...fixture.inventory.nodes, ...allModals];
  for (const ownerId of outerOwners) {
    const ownerNode = allNodes.find((node) => node.id === ownerId);
    ownerNode.rotation = rotations[outerOwners.indexOf(ownerId)];
    ownerNode.localSize = { w: 200, h: 120 };
  }
  const expectedFor = (ownerId, face) => {
    const idx = outerOwners.indexOf(ownerId);
    const r = rotations[idx];
    const ownerNode = allNodes.find((node) => node.id === ownerId);
    const ownerBox = rect(400 + idx * 260, 500, 200, 120);
    const Wowner = handWorld(ownerNode, r);
    const WouterVariant = handTranslate(20, 20);
    const WnestedSource = handTranslate(60, 50);
    const Whost = handMul(Wowner, handMul(handInv(WouterVariant), WnestedSource));
    const info = fixture.textData.get(face);
    const WinnerVariant = handTranslate(info.variantBox.x, info.variantBox.y);
    const Wmaster = handWorld({ pageBox: info.placed.box, localSize: { w: 80, h: 24 } }, 0);
    const T = handMul(Whost, handMul(handInv(WinnerVariant), Wmaster));
    const corners = [[0, 0], [80, 0], [80, 24], [0, 24]].map(([u, v]) => handApply(T, u, v));
    const xs = corners.map((point) => point.x), ys = corners.map((point) => point.y);
    const box = { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
    const center = handApply(T, 40, 12);
    const domOrigin = { x: ownerBox.x + (60 - 20), y: ownerBox.y + (50 - 20) };
    return { ownerId, face, r, T, corners, box, center, domOrigin, ownerBox };
  };
  if (mirrorText) {
    for (const ownerId of outerOwners) {
      for (const face of ['on', 'off']) {
        const exp = expectedFor(ownerId, face);
        const info = fixture.textData.get(face);
        const mirror = allNodes.find((node) => node.id === 'I' + ownerId + ';hostNested;' + info.textId);
        assert.ok(mirror);
        mirror.box = { ...exp.box }; mirror.pageBox = { ...exp.box };
        mirror.localSize = { w: 80, h: 24 };
        mirror.rotation = 0;
        mirror.parentBox = relativeBox(exp.box, exp.ownerBox);
      }
    }
  }
  return { fixture, expectedFor };
}

test('修前反例3b 嵌套外层旋转子0 正例与 CSS/trace/D02', () => {
  const viewport = { width: 750, height: 1624 };
  const cases = [
    { name: 'page 单投影无镜像 +0.2', outerOwners: ['ownerOuter'], rotations: [0.2], mirrorText: false },
    { name: 'page 单投影有镜像 -0.2', outerOwners: ['ownerOuter'], rotations: [-0.2], mirrorText: true },
    { name: 'page 混合双投影 0.2/0', outerOwners: ['ownerOuter', 'ownerOuterB'], rotations: [0.2, 0], mirrorText: false, mixed: true },
    { name: 'modal 单投影无镜像 +0.2', outerOwners: ['ownerOuter'], rotations: [0.2], mirrorText: false, modal: true },
    { name: 'modal 单投影有镜像 -0.2', outerOwners: ['ownerOuter'], rotations: [-0.2], mirrorText: true, modal: true },
  ];
  for (const spec of cases) {
    const { fixture, expectedFor } = buildNestedZeroChildFixture(spec);
    const built = buildPage({ baseLanguage: 'cn', ends: ['mobile'], manifest: { fonts: [font], assets: [] }, pairing: {},
      inventories: { mobile: fixture.inventory }, dataContract: fixture.dataContract });
    const model = buildRotationExpectations({ inventory: fixture.inventory, end: 'mobile',
      metaNodes: built.trace.nodes, assets: [], viewport, baseLanguage: 'cn', dataContract: fixture.dataContract });
    const rotatedIds = spec.outerOwners.filter((_, index) => spec.rotations[index] !== 0);
    assert.deepEqual(model.issues, [], spec.name);
    assert.equal(model.claims.length, rotatedIds.length * 2, spec.name);
    assert.equal(model.expectedTargets.filter((target) => target.mode === 'state').length, rotatedIds.length * 2, spec.name);
    assert.ok(model.claims.every((claim) => model.expectedTargets.some((target) => target.key === claim.pageKey && target.mode === 'state')), spec.name);
    const css = built.files['css/mobile.css'] + '\n' + built.files['css/styles.css'];
    for (const claim of model.claims) {
      const outerOwnerId = spec.outerOwners.find((id) => {
        const ownerNode = [...fixture.inventory.nodes, ...(fixture.inventory.attachments.modals?.[0]?.nodes ?? [])]
          .find((node) => node.id === id);
        return claim.ownerId === id
          || (claim.pageNodeId && claim.pageNodeId.startsWith('I' + id + ';'))
          || (ownerNode && claim.ownerDomId && claim.ownerDomId.endsWith('-' + testSlug('mobile', ownerNode)));
      });
      assert.ok(outerOwnerId && rotatedIds.includes(outerOwnerId), spec.name + ' claim 只能落在实际旋转投影');
      const exp = expectedFor(outerOwnerId, claim.stateFaceValue);
      assert.equal(claim.ownerRotated, true, spec.name + ' ownerRotated');
      assert.ok(['x', 'y', 'w', 'h'].every((side) => Math.abs(claim.sourceBox[side] - exp.box[side]) < 0.01), spec.name + ' sourceBox');
      for (const key of ['a', 'b', 'c', 'd']) assert.ok(Math.abs(claim.linear[key] - exp.T[key]) < 1e-6, spec.name + ' linear ' + key);
      const trace = built.trace.nodes.find((row) => row.domId === claim.domId);
      assert.ok(trace, spec.name + ' trace');
      assert.ok(['x', 'y', 'w', 'h'].every((side) => Math.abs(trace.pageDesignBox[side] - exp.box[side]) < 0.05), spec.name + ' trace box');
      const rule = [...css.matchAll(new RegExp('\\.' + claim.domId + '\\{([^}]*)\\}', 'g'))].map((match) => match[1]).join(';');
      const matrix = rule.match(/transform:matrix\(([^)]+)\)/);
      assert.ok(matrix, spec.name + ' CSS matrix');
      const [a, b, c, d] = matrix[1].split(',').map(Number);
      assert.ok(Math.abs(a - exp.T.a) < 1e-5 && Math.abs(b - exp.T.b) < 1e-5
        && Math.abs(c - exp.T.c) < 1e-5 && Math.abs(d - exp.T.d) < 1e-5, spec.name + ' CSS 矩阵不得漏转/双转');
      const left = rule.match(/--left:([-0-9.eE]+)rem/);
      const top = rule.match(/--top:([-0-9.eE]+)rem/);
      assert.ok(left && top, spec.name + ' CSS left/top');
      assert.ok(Math.abs(Number(left[1]) * 200 - (exp.T.e - exp.domOrigin.x)) < 0.05, spec.name + ' CSS left');
      assert.ok(Math.abs(Number(top[1]) * 200 - (exp.T.f - exp.domOrigin.y)) < 0.05, spec.name + ' CSS top');
      const expected = model.byDom.get(claim.domId);
      assert.ok(expected, spec.name + ' byDom');
      assert.equal(expected.originKind, spec.modal ? 'modal' : 'screen');
      assert.equal(expected.scale, 1);
      for (let i = 0; i < 4; i++) {
        assert.ok(Math.abs(expected.corners[i].x - exp.corners[i].x) < 0.05
          && Math.abs(expected.corners[i].y - exp.corners[i].y) < 0.05, spec.name + ' 有序四角 ' + i);
      }
      const centerX = (expected.corners[0].x + expected.corners[2].x) / 2;
      const centerY = (expected.corners[0].y + expected.corners[2].y) / 2;
      assert.ok(Math.abs(centerX - exp.center.x) < 0.05 && Math.abs(centerY - exp.center.y) < 0.05, spec.name + ' 中心');
      if (spec.mirrorText) assert.ok(claim.pageNodeId && claim.pageNodeId.startsWith('I' + outerOwnerId + ';hostNested;'));
      else assert.equal(claim.pageNodeId, null);
    }
    if (spec.mixed) {
      const rotatedOwner = [...fixture.inventory.nodes].find((node) => node.id === spec.outerOwners[0]);
      const unrotatedOwner = [...fixture.inventory.nodes].find((node) => node.id === spec.outerOwners[1]);
      assert.ok(model.claims.every((claim) => claim.ownerDomId.endsWith('-' + testSlug('mobile', rotatedOwner))));
      const unrotatedSuffix = '-' + testSlug('mobile', unrotatedOwner);
      const unrotatedRows = built.trace.nodes.filter((row) => row.scope === 'component-set:csInner'
        && row.nodeId.startsWith('inner') && String(row.domId).endsWith(unrotatedSuffix));
      assert.ok(unrotatedRows.length > 0, '存在同集无旋转投影的 trace 行');
      assert.ok(unrotatedRows.every((row) => !model.claims.some((claim) => claim.domId === row.domId)), '无旋转兄弟不得被标为旋转认领');
      assert.ok(unrotatedRows.every((row) => !model.byDom.has(row.domId)), '无旋转兄弟不得进入 byDom');
      assert.ok(unrotatedRows.every((row) => !model.issues.some((item) => item.domId === row.domId)), '无旋转兄弟不得误报 issue');
    }
    if (spec.name === 'page 单投影无镜像 +0.2') {
      const expected = model.byDom.get(model.claims[0].domId);
      const exp = expectedFor(spec.outerOwners[0], model.claims[0].stateFaceValue);
      const measured = (linear) => {
        const corners = [[0, 0], [80, 0], [80, 24], [0, 24]].map(([u, v]) => {
          const dx = u - 40, dy = v - 12;
          return { x: exp.center.x + linear.a * dx + linear.c * dy, y: exp.center.y + linear.b * dx + linear.d * dy };
        });
        return { localSize: { w: 80, h: 24 }, linear, corners, originKind: 'screen', sectionId: expected.screenDomId, visible: true };
      };
      assert.equal(judgeRotationGeometry(expected, measured(rot(0))).verdict, false, '漏外层旋转必须红');
      assert.equal(judgeRotationGeometry(expected, measured(rot(0.4))).verdict, false, '双转外层旋转必须红');
    }
  }
});

test('修前反例3b 嵌套外层旋转子0 删关系/丢行/伪造trace 反例', () => {
  const viewport = { width: 750, height: 1624 };
  const builtCase = buildNestedZeroChildFixture({ outerOwners: ['ownerOuter'], rotations: [0.2] });
  const built = buildPage({ baseLanguage: 'cn', ends: ['mobile'], manifest: { fonts: [font], assets: [] }, pairing: {},
    inventories: { mobile: builtCase.fixture.inventory }, dataContract: builtCase.fixture.dataContract });
  const positive = buildRotationExpectations({ inventory: builtCase.fixture.inventory, end: 'mobile',
    metaNodes: built.trace.nodes, assets: [], viewport, baseLanguage: 'cn', dataContract: builtCase.fixture.dataContract });
  assert.deepEqual(positive.issues, []);
  assert.equal(positive.claims.length, 2);
  // 丢行 -> expectedTargets 仍留未认领目标
  const dropId = positive.claims.find((claim) => claim.stateFaceValue === 'off').domId;
  const droppedMeta = JSON.parse(JSON.stringify(built.trace.nodes)).filter((row) => row.domId !== dropId);
  const dropped = buildRotationExpectations({ inventory: builtCase.fixture.inventory, end: 'mobile',
    metaNodes: droppedMeta, assets: [], viewport, baseLanguage: 'cn', dataContract: builtCase.fixture.dataContract });
  assert.equal(dropped.claims.length, 1);
  assert.ok(dropped.expectedTargets.some((target) => target.mode === 'state'
    && !dropped.claims.some((claim) => claim.pageKey === target.key)), '丢行必须留缺目标');
  // 伪造 trace 字段（框/domId）：不得因伪造字段漏检
  const forgedBoxMeta = JSON.parse(JSON.stringify(built.trace.nodes));
  forgedBoxMeta.find((row) => row.domId === positive.claims[0].domId).pageDesignBox.x += 13;
  const forgedBox = buildRotationExpectations({ inventory: builtCase.fixture.inventory, end: 'mobile',
    metaNodes: forgedBoxMeta, assets: [], viewport, baseLanguage: 'cn', dataContract: builtCase.fixture.dataContract });
  assert.equal(forgedBox.claims.some((claim) => claim.domId === positive.claims[0].domId), false);
  assert.ok(forgedBox.issues.some((item) => item.reason === 'instance-pagebox-mismatch'));
  const forgedDomMeta = JSON.parse(JSON.stringify(built.trace.nodes));
  forgedDomMeta.find((row) => row.domId === positive.claims[0].domId).domId = 'forged-dom-id';
  const forgedDom = buildRotationExpectations({ inventory: builtCase.fixture.inventory, end: 'mobile',
    metaNodes: forgedDomMeta, assets: [], viewport, baseLanguage: 'cn', dataContract: builtCase.fixture.dataContract });
  assert.ok(forgedDom.issues.length > 0, '伪造 trace domId 不得漏检');
  assert.ok(forgedDom.expectedTargets.some((target) => target.mode === 'state'
    && !forgedDom.claims.some((claim) => claim.pageKey === target.key)));
  // 删关系拒绝：非声明式（binding/action）路径保留旧具名 relation-missing，不因子0提前返回
  const legacyFixture = buildNestedZeroChildFixture({ outerOwners: ['ownerOuter'], rotations: [0.2],
    declaration: null, mirrorHost: true, mirrorAction: true });
  const legacyBuilt = buildPage({ baseLanguage: 'cn', ends: ['mobile'], manifest: { fonts: [font], assets: [] }, pairing: {},
    inventories: { mobile: legacyFixture.fixture.inventory } });
  const legacyLoose = JSON.parse(JSON.stringify(legacyFixture.fixture.inventory));
  for (const relation of legacyLoose.relations) if (relation.from.id === 'hostNested') relation.status = 'unknown';
  const looseModel = buildRotationExpectations({ inventory: legacyLoose, end: 'mobile',
    metaNodes: legacyBuilt.trace.nodes, assets: [], viewport, baseLanguage: 'cn' });
  assert.equal(looseModel.claims.length, 0);
  assert.ok(looseModel.issues.some((item) => item.reason === 'instance-owner-relation-missing'), JSON.stringify(looseModel.issues));
  assert.ok(looseModel.expectedTargets.some((target) => target.nodeId.includes('innerOn') || target.nodeId.includes('innerOff')));
});

test('state 嵌套外层旋转子0 Chromium 实测：page/modal 四角、隔离与错转反例', { skip: skipWithoutPlaywright() }, async () => {
  const viewport = { width: 750, height: 1624 };
  const cases = [
    { name: 'page 无镜像 +0.2', outerOwners: ['ownerOuter'], rotations: [0.2], mirrorText: false, modal: false },
    { name: 'modal 有镜像 -0.2', outerOwners: ['ownerOuter'], rotations: [-0.2], mirrorText: true, modal: true },
  ];
  for (const spec of cases) {
    const { fixture, expectedFor } = buildNestedZeroChildFixture(spec);
    const built = buildPage({ baseLanguage: 'cn', ends: ['mobile'], manifest: { fonts: [font], assets: [] }, pairing: {},
      inventories: { mobile: fixture.inventory }, dataContract: fixture.dataContract });
    const meta = { baseLanguage: 'cn', ends: ['mobile'], nodes: built.trace.nodes, tabBindings: [] };
    const model = buildRotationExpectations({ inventory: fixture.inventory, end: 'mobile',
      metaNodes: built.trace.nodes, assets: [], viewport, baseLanguage: 'cn', dataContract: fixture.dataContract });
    assert.deepEqual(model.issues, [], spec.name);
    assert.equal(model.claims.length, 2, spec.name);
    await withPage(built, viewport, async (page) => {
      const inspect = async () => {
        const checks = await contentChecks(page, meta, 'mobile');
        const facts = await collectRotationClaimDomFacts(page, model.claims);
        return { checks, facts, verdict: judgeRotationInstanceClaims({ model, checks, domFacts: facts }) };
      };
      const out = await inspect();
      assert.deepEqual(out.verdict.failures, [], spec.name);
      assert.equal(out.verdict.validPageKeys.size, 2, spec.name);
      for (const claim of model.claims) {
        const expected = model.byDom.get(claim.domId);
        const row = out.checks.find((item) => item.id === claim.domId);
        assert.ok(row?.geometry, spec.name + ' geometry');
        assert.equal(judgeRotationGeometry(expected, row.geometry).verdict, true, spec.name + ' judge');
        const exp = expectedFor(spec.outerOwners[0], claim.stateFaceValue);
        for (let index = 0; index < 4; index++) {
          assert.ok(Math.abs(row.geometry.corners[index].x - exp.corners[index].x) < 0.5
            && Math.abs(row.geometry.corners[index].y - exp.corners[index].y) < 0.5, spec.name + ' 实测四角 ' + index);
        }
      }
      // 错转反例：取消首行矩阵必须红，恢复后重新通过
      const target = model.claims[0];
      const originalTransform = await page.evaluate((id) => {
        const node = document.getElementById(id);
        const original = node.style.transform;
        node.style.transform = 'none';
        return original;
      }, target.domId);
      const bad = await inspect();
      assert.ok(bad.verdict.failures.some((item) => item.reason === 'instance-geometry-evidence'), spec.name + ' 错转必须红');
      await page.evaluate(({ id, transform }) => { document.getElementById(id).style.transform = transform; }, { id: target.domId, transform: originalTransform });
      const restored = await inspect();
      assert.deepEqual(restored.verdict.failures, [], spec.name + ' 恢复后通过');
    });
  }
});

function stateSemanticFixtureFacts(model, mutate = null) {
  const checks = model.claims.map((claim) => {
    const expected = model.byDom.get(claim.domId);
    return { id: claim.domId, matches: 1, geometry: {
      localSize: { w: expected.size.w, h: expected.size.h }, linear: { ...expected.linear },
      corners: expected.corners.map((point) => ({ ...point })), originKind: expected.originKind,
      sectionId: expected.screenDomId, modalId: expected.modalDomId ?? null, visible: true,
    } };
  });
  const domFacts = model.claims.map((claim) => ({
    domId: claim.domId, exists: true, count: 1, state: {
      hostExists: true, hostCount: 1, hostId: claim.ownerDomId,
      hostStateHostAttr: claim.stateHostAttr, hostStateValue: 'on', hostVisible: false,
      hostVisibility: 'visible',
      faceExists: true, faceValue: claim.stateFaceValue, faceDirect: true, insideFace: true,
      nearestHostId: claim.ownerDomId, matchingFaceCount: 1,
      faceHidden: claim.stateFaceValue !== 'on', faceInert: claim.stateFaceValue !== 'on',
      faces: [
        { value: 'on', hidden: false, inert: false, display: 'grid', visibility: 'visible', opacity: 1, visible: false },
        { value: 'off', hidden: true, inert: true, display: 'none', visibility: 'visible', opacity: 1, visible: false },
      ],
    },
  }));
  if (mutate) mutate(domFacts);
  return { checks, domFacts };
}

test('修前反例4b 隐藏宿主活动面 opacity:0 必须具名拒绝', () => {
  const viewport = { width: 750, height: 1624 };
  const fixture = makeStateFixture({ withMirror: true });
  const built = buildPage({ baseLanguage: 'cn', ends: ['mobile'], manifest: { fonts: [font], assets: [] }, pairing: {},
    inventories: { mobile: fixture.inventory } });
  const model = buildRotationExpectations({ inventory: fixture.inventory, end: 'mobile',
    metaNodes: built.trace.nodes, assets: [], viewport, baseLanguage: 'cn' });
  assert.deepEqual(model.issues, []);
  assert.equal(model.claims.length, 2);
  const facts = stateSemanticFixtureFacts(model, (list) => {
    for (const fact of list) fact.state.faces[0].opacity = 0;
  });
  const verdict = judgeRotationInstanceClaims({ model, ...facts });
  assert.equal(verdict.validPageKeys.size, 0);
  assert.ok(verdict.failures.some((item) => item.reason === 'state-active-face-display'), JSON.stringify(verdict.failures));
});

test('修前反例4b 隐藏宿主活动面 visibility:hidden 必须具名拒绝', () => {
  const viewport = { width: 750, height: 1624 };
  const fixture = makeStateFixture({ withMirror: true });
  const built = buildPage({ baseLanguage: 'cn', ends: ['mobile'], manifest: { fonts: [font], assets: [] }, pairing: {},
    inventories: { mobile: fixture.inventory } });
  const model = buildRotationExpectations({ inventory: fixture.inventory, end: 'mobile',
    metaNodes: built.trace.nodes, assets: [], viewport, baseLanguage: 'cn' });
  assert.deepEqual(model.issues, []);
  assert.equal(model.claims.length, 2);
  const facts = stateSemanticFixtureFacts(model, (list) => {
    for (const fact of list) {
      fact.state.faces[0].opacity = 1;
      fact.state.faces[0].visibility = 'hidden';
    }
  });
  const verdict = judgeRotationInstanceClaims({ model, ...facts });
  assert.equal(verdict.validPageKeys.size, 0);
  assert.ok(verdict.failures.some((item) => item.reason === 'state-active-face-display'), JSON.stringify(verdict.failures));
});

test('state 宿主新语义纯 Node 正反例：opacity 不继承/visibility 继承与显式叠加', () => {
  const viewport = { width: 750, height: 1624 };
  const fixture = makeStateFixture({ withMirror: true });
  const built = buildPage({ baseLanguage: 'cn', ends: ['mobile'], manifest: { fonts: [font], assets: [] }, pairing: {},
    inventories: { mobile: fixture.inventory } });
  const model = buildRotationExpectations({ inventory: fixture.inventory, end: 'mobile',
    metaNodes: built.trace.nodes, assets: [], viewport, baseLanguage: 'cn' });
  assert.deepEqual(model.issues, []);
  // 隐藏祖先/宿主 opacity:0 但活动面自身 opacity:1 合法
  const hostOpacity = judgeRotationInstanceClaims({ model, ...stateSemanticFixtureFacts(model, (list) => {
    for (const fact of list) {
      fact.state.hostVisible = false;
      fact.state.hostVisibility = 'visible';
      fact.state.faces[0] = { ...fact.state.faces[0], opacity: 1, visibility: 'visible', visible: false };
    }
  }) });
  assert.deepEqual(hostOpacity.failures, []);
  assert.equal(hostOpacity.validPageKeys.size, 2);
  // 纯继承 visibility:hidden（隐藏宿主+面继承 hidden，宿主可见化后 face 自身为 visible）合法
  const inherited = judgeRotationInstanceClaims({ model, ...stateSemanticFixtureFacts(model, (list) => {
    for (const fact of list) {
      fact.state.hostVisible = false;
      fact.state.hostVisibility = 'hidden';
      fact.state.faces[0] = { ...fact.state.faces[0], opacity: 1, visibility: 'hidden', ownVisibility: 'visible', visible: false };
      fact.state.faces[1] = { ...fact.state.faces[1], visibility: 'hidden', ownVisibility: 'visible' };
    }
  }) });
  assert.deepEqual(inherited.failures, []);
  assert.equal(inherited.validPageKeys.size, 2);
  // 旧 facts 无新增可选字段（ownVisibility 缺省）不因继承 hidden 误判
  const legacyNoOwn = judgeRotationInstanceClaims({ model, ...stateSemanticFixtureFacts(model, (list) => {
    for (const fact of list) {
      fact.state.hostVisible = false;
      fact.state.hostVisibility = 'hidden';
      fact.state.faces[0] = { ...fact.state.faces[0], opacity: 1, visibility: 'hidden', visible: false };
    }
  }) });
  assert.deepEqual(legacyNoOwn.failures, []);
  // 显式隐藏叠继承隐藏：活动面自身规则仍 hidden -> 具名拒绝
  const explicitOverInherited = judgeRotationInstanceClaims({ model, ...stateSemanticFixtureFacts(model, (list) => {
    for (const fact of list) {
      fact.state.hostVisible = false;
      fact.state.hostVisibility = 'hidden';
      fact.state.faces[0] = { ...fact.state.faces[0], opacity: 1, visibility: 'hidden', ownVisibility: 'hidden', visible: false };
      fact.state.faces[1] = { ...fact.state.faces[1], visibility: 'hidden', ownVisibility: 'visible' };
    }
  }) });
  assert.equal(explicitOverInherited.validPageKeys.size, 0);
  assert.ok(explicitOverInherited.failures.some((item) => item.reason === 'state-active-face-display'));
  // collapse 同样视为显式隐藏
  const explicitCollapse = judgeRotationInstanceClaims({ model, ...stateSemanticFixtureFacts(model, (list) => {
    for (const fact of list) {
      fact.state.hostVisible = false;
      fact.state.hostVisibility = 'collapse';
      fact.state.faces[0] = { ...fact.state.faces[0], opacity: 1, visibility: 'collapse', ownVisibility: 'collapse', visible: false };
    }
  }) });
  assert.equal(explicitCollapse.validPageKeys.size, 0);
  assert.ok(explicitCollapse.failures.some((item) => item.reason === 'state-active-face-display'));
});

test('state 宿主 opacity/visibility 继承与自身隐藏 Chromium 直接用例', { skip: skipWithoutPlaywright() }, async () => {
  const viewport = { width: 750, height: 1624 };
  const fixture = makeStateFixture({ withMirror: true });
  const built = buildPage({ baseLanguage: 'cn', ends: ['mobile'], manifest: { fonts: [font], assets: [] }, pairing: {},
    inventories: { mobile: fixture.inventory } });
  const meta = { baseLanguage: 'cn', ends: ['mobile'], nodes: built.trace.nodes, tabBindings: [] };
  const model = buildRotationExpectations({ inventory: fixture.inventory, end: 'mobile',
    metaNodes: built.trace.nodes, assets: [], viewport, baseLanguage: 'cn' });
  assert.deepEqual(model.issues, []);
  assert.equal(model.claims.length, 2);
  const hostId = model.claims[0].ownerDomId;
  await withPage(built, viewport, async (page) => {
    const inspect = async (expected = null, label = 'inspect') => {
      const checks = await contentChecks(page, meta, 'mobile');
      if (expected) assert.deepEqual(await snapshot(), expected, label + ' [contentChecks 后] 宿主/面/祖先原值必须一致');
      const facts = await collectRotationClaimDomFacts(page, model.claims);
      if (expected) assert.deepEqual(await snapshot(), expected, label + ' [collectRotationClaimDomFacts 后] 宿主/面/祖先原值必须一致');
      return { checks, facts, verdict: judgeRotationInstanceClaims({ model, checks, domFacts: facts }) };
    };
    const snapshot = () => page.evaluate((id) => {
      const host = document.getElementById(id);
      const chain = [];
      for (let current = host; current; current = current.parentElement) {
        chain.push({ id: current.id || null, tag: current.tagName, className: current.getAttribute('class'),
          style: current.getAttribute('style'), hidden: current.getAttribute('hidden'),
          inert: current.getAttribute('inert'), dataState: current.getAttribute('data-state') });
      }
      return {
        host: { className: host.getAttribute('class'), style: host.getAttribute('style'),
          hidden: host.getAttribute('hidden'), inert: host.getAttribute('inert'), dataState: host.getAttribute('data-state') },
        faces: [...host.children].filter((face) => face.classList.contains('variant-face')).map((face) => ({
          value: face.getAttribute('data-variant-value'), style: face.getAttribute('style'),
          hidden: face.getAttribute('hidden'), inert: face.getAttribute('inert'),
        })),
        chain,
      };
    }, hostId);
    const restoreAttrs = async (snap) => {
      await page.evaluate(({ id, snap }) => {
        const setAttr = (el, name, value) => value === null ? el.removeAttribute(name) : el.setAttribute(name, value);
        const host = document.getElementById(id);
        // 按快照祖先链逐级还原，覆盖无 id 的 device / screen-content / body / html。
        let current = host;
        for (const item of snap.chain) {
          if (!current) break;
          if (item.tag && current.tagName !== item.tag) break;
          setAttr(current, 'class', item.className); setAttr(current, 'style', item.style);
          setAttr(current, 'hidden', item.hidden); setAttr(current, 'inert', item.inert); setAttr(current, 'data-state', item.dataState);
          current = current.parentElement;
        }
        const faces = [...host.children].filter((face) => face.classList.contains('variant-face'));
        for (const face of faces) {
          const saved = snap.faces.find((item) => item.value === face.getAttribute('data-variant-value'));
          if (!saved) continue;
          setAttr(face, 'style', saved.style); setAttr(face, 'hidden', saved.hidden); setAttr(face, 'inert', saved.inert);
        }
      }, { id: hostId, snap });
      assert.deepEqual(await snapshot(), snap, 'restoreAttrs 后快照必须立即逐项等于目标快照');
    };
    const injectStyle = (id, text) => page.evaluate(({ id, text }) => {
      const style = document.createElement('style'); style.id = id; style.textContent = text;
      document.head.appendChild(style);
    }, { id, text });
    const removeStyle = (id) => page.evaluate((id) => document.getElementById(id)?.remove(), id);
    const setAncestorStyle = async (selector, property, value) => page.evaluate(({ selector, property, value }) => {
      const el = document.querySelector(selector);
      const original = el.getAttribute('style');
      el.style.setProperty(property, value);
      return original;
    }, { selector, property, value });
    const restoreAncestorStyle = (selector, style) => page.evaluate(({ selector, style }) => {
      const el = document.querySelector(selector);
      if (style === null) el.removeAttribute('style'); else el.setAttribute('style', style);
    }, { selector, style });
    const setAncestorAttr = async (selector, name, value) => page.evaluate(({ selector, name, value }) => {
      const el = document.querySelector(selector);
      const original = el.getAttribute(name);
      if (value === null) el.removeAttribute(name); else el.setAttribute(name, value);
      return original;
    }, { selector, name, value });
    const assertSnapshotStable = async (snap, label) => {
      const current = await snapshot();
      assert.deepEqual(current, snap, label + ' 前后属性/style 必须原值一致');
    };

    // 基线可见宿主
    const baseline = await snapshot();
    let out = await inspect(baseline, 'baseline');
    assert.deepEqual(out.verdict.failures, []);
    assert.equal(out.verdict.validPageKeys.size, 2);
    assert.equal(out.facts.every((fact) => fact.state.hostVisible === true && fact.state.hostVisibility === 'visible'), true);

    // 活动面自身 opacity:0（CSS 类规则）必须红
    await injectStyle('probe-opacity-style', '.probe-opacity-zero > .variant-face[data-variant-value="on"]{opacity:0 !important}');
    await page.evaluate((id) => document.getElementById(id).classList.add('probe-opacity-zero'), hostId);
    const beforeOpacity = await snapshot();
    out = await inspect(beforeOpacity, 'opacity probe');
    assert.ok(out.verdict.failures.some((item) => item.reason === 'state-active-face-display'), '活动面 opacity:0 必须红');
    assert.equal(out.verdict.validPageKeys.size, 0);
    assert.equal(out.facts.some((fact) => fact.state.hostVisible), true);
    await assertSnapshotStable(beforeOpacity, 'opacity probe');
    await removeStyle('probe-opacity-style');
    await restoreAttrs(baseline);
    assert.deepEqual(await snapshot(), baseline);

    // 活动面自身 visibility:hidden（CSS 类规则）必须红
    await injectStyle('probe-vis-style', '.probe-vis-hidden > .variant-face[data-variant-value="on"]{visibility:hidden !important}');
    await page.evaluate((id) => document.getElementById(id).classList.add('probe-vis-hidden'), hostId);
    const beforeVis = await snapshot();
    out = await inspect(beforeVis, 'visibility class probe');
    assert.ok(out.verdict.failures.some((item) => item.reason === 'state-active-face-display'), '活动面自身 visibility:hidden 必须红');
    assert.equal(out.verdict.validPageKeys.size, 0);
    await assertSnapshotStable(beforeVis, 'visibility class probe');
    await removeStyle('probe-vis-style');
    await restoreAttrs(baseline);
    assert.deepEqual(await snapshot(), baseline);

    // 宿主自身 visibility:hidden：纯继承合法，且探测后宿主 style 原值逐项恢复
    await page.evaluate((id) => document.getElementById(id).style.setProperty('visibility', 'hidden'), hostId);
    const hostHiddenSnap = await snapshot();
    out = await inspect(hostHiddenSnap, 'host visibility hidden');
    assert.deepEqual(out.verdict.failures, []);
    assert.equal(out.verdict.validPageKeys.size, 2);
    assert.equal(out.facts.every((fact) => fact.state.hostVisible === false), true);
    await assertSnapshotStable(hostHiddenSnap, 'host visibility hidden');
    await restoreAttrs(baseline);

    // 显式面隐藏叠父宿主 visibility:hidden 仍必须红
    await page.evaluate((id) => document.getElementById(id).style.setProperty('visibility', 'hidden'), hostId);
    await injectStyle('probe-both-style', '.probe-both > .variant-face[data-variant-value="on"]{visibility:hidden !important}');
    await page.evaluate((id) => document.getElementById(id).classList.add('probe-both'), hostId);
    const bothSnap = await snapshot();
    out = await inspect(bothSnap, 'both hidden probe');
    assert.ok(out.verdict.failures.some((item) => item.reason === 'state-active-face-display'), '父与面同为 hidden 时必须红');
    assert.equal(out.verdict.validPageKeys.size, 0);
    await assertSnapshotStable(bothSnap, 'both hidden probe');
    await restoreAttrs(baseline);
    await removeStyle('probe-both-style');
    assert.deepEqual(await snapshot(), baseline);

    // 祖先 visibility:hidden 继承合法；叠加面自身 hidden 规则必须红
    const screenContentSelector = '[data-screen] .screen-content';
    const visOrig = await setAncestorStyle(screenContentSelector, 'visibility', 'hidden');
    const ancestorVisSnap = await snapshot();
    out = await inspect(ancestorVisSnap, 'ancestor visibility hidden');
    assert.deepEqual(out.verdict.failures, []);
    assert.equal(out.verdict.validPageKeys.size, 2);
    assert.equal(out.facts.every((fact) => fact.state.hostVisible === false), true);
    await assertSnapshotStable(ancestorVisSnap, 'ancestor visibility hidden');
    await injectStyle('probe-inherit-style', '.probe-inherit > .variant-face[data-variant-value="on"]{visibility:hidden !important}');
    await page.evaluate((id) => document.getElementById(id).classList.add('probe-inherit'), hostId);
    const inheritConflictSnap = await snapshot();
    out = await inspect(inheritConflictSnap, 'inherit + explicit hidden');
    assert.ok(out.verdict.failures.some((item) => item.reason === 'state-active-face-display'), '继承隐藏上叠显式隐藏必须红');
    assert.equal(out.verdict.validPageKeys.size, 0);
    await assertSnapshotStable(inheritConflictSnap, 'inherit + explicit hidden');
    await restoreAttrs(ancestorVisSnap);
    await removeStyle('probe-inherit-style');
    await restoreAncestorStyle(screenContentSelector, visOrig);
    assert.deepEqual(await snapshot(), baseline);

    // 祖先 opacity:0：opacity 不继承，活动面自身 opacity:1 合法
    const opOrig = await setAncestorStyle(screenContentSelector, 'opacity', '0');
    const ancestorOpacitySnap = await snapshot();
    out = await inspect(ancestorOpacitySnap, 'ancestor opacity 0');
    assert.deepEqual(out.verdict.failures, []);
    assert.equal(out.verdict.validPageKeys.size, 2);
    assert.equal(out.facts.every((fact) => fact.state.hostVisible === false), true);
    await assertSnapshotStable(ancestorOpacitySnap, 'ancestor opacity 0');
    await restoreAncestorStyle(screenContentSelector, opOrig);
    assert.deepEqual(await snapshot(), baseline);

    // 祖先 [hidden]：继承隐藏合法；活动面自身 opacity:0 / visibility:hidden 分别必须红
    const hiddenOrig = await setAncestorAttr(screenContentSelector, 'hidden', '');
    const hiddenAncestorSnap = await snapshot();
    out = await inspect(hiddenAncestorSnap, 'ancestor hidden');
    assert.deepEqual(out.verdict.failures, []);
    assert.equal(out.verdict.validPageKeys.size, 2);
    await assertSnapshotStable(hiddenAncestorSnap, 'ancestor hidden');
    await injectStyle('probe-hidden-opacity-style', '.probe-hidden-opacity > .variant-face[data-variant-value="on"]{opacity:0 !important}');
    await page.evaluate((id) => document.getElementById(id).classList.add('probe-hidden-opacity'), hostId);
    const hiddenOwnOpacitySnap = await snapshot();
    out = await inspect(hiddenOwnOpacitySnap, 'ancestor hidden + own opacity 0');
    assert.ok(out.verdict.failures.some((item) => item.reason === 'state-active-face-display'), '祖先 hidden 下活动面自身 opacity:0 必须红');
    assert.equal(out.verdict.validPageKeys.size, 0);
    await assertSnapshotStable(hiddenOwnOpacitySnap, 'ancestor hidden + own opacity 0');
    await removeStyle('probe-hidden-opacity-style');
    await restoreAttrs(hiddenAncestorSnap);
    await injectStyle('probe-hidden-vis-style', '.probe-hidden-vis > .variant-face[data-variant-value="on"]{visibility:hidden !important}');
    await page.evaluate((id) => document.getElementById(id).classList.add('probe-hidden-vis'), hostId);
    const hiddenOwnVisSnap = await snapshot();
    out = await inspect(hiddenOwnVisSnap, 'ancestor hidden + own visibility hidden');
    assert.ok(out.verdict.failures.some((item) => item.reason === 'state-active-face-display'), '祖先 hidden 下活动面自身 visibility:hidden 必须红');
    assert.equal(out.verdict.validPageKeys.size, 0);
    await assertSnapshotStable(hiddenOwnVisSnap, 'ancestor hidden + own visibility hidden');
    await removeStyle('probe-hidden-vis-style');
    await restoreAttrs(hiddenAncestorSnap);
    await restoreAncestorAttr(screenContentSelector, 'hidden', hiddenOrig);
    assert.deepEqual(await snapshot(), baseline);

    // display:none：继承隐藏合法；活动面自身 opacity:0 / visibility:hidden 分别必须红
    const displayOrig = await setAncestorStyle(screenContentSelector, 'display', 'none');
    const displaySnap = await snapshot();
    out = await inspect(displaySnap, 'ancestor display none');
    assert.deepEqual(out.verdict.failures, []);
    assert.equal(out.verdict.validPageKeys.size, 2);
    await assertSnapshotStable(displaySnap, 'ancestor display none');
    await injectStyle('probe-display-opacity-style', '.probe-display-opacity > .variant-face[data-variant-value="on"]{opacity:0 !important}');
    await page.evaluate((id) => document.getElementById(id).classList.add('probe-display-opacity'), hostId);
    const displayOwnOpacitySnap = await snapshot();
    out = await inspect(displayOwnOpacitySnap, 'ancestor display none + own opacity 0');
    assert.ok(out.verdict.failures.some((item) => item.reason === 'state-active-face-display'), '祖先 display:none 下活动面自身 opacity:0 必须红');
    assert.equal(out.verdict.validPageKeys.size, 0);
    await assertSnapshotStable(displayOwnOpacitySnap, 'ancestor display none + own opacity 0');
    await removeStyle('probe-display-opacity-style');
    await restoreAttrs(displaySnap);
    await injectStyle('probe-display-vis-style', '.probe-display-vis > .variant-face[data-variant-value="on"]{visibility:hidden !important}');
    await page.evaluate((id) => document.getElementById(id).classList.add('probe-display-vis'), hostId);
    const displayOwnVisSnap = await snapshot();
    out = await inspect(displayOwnVisSnap, 'ancestor display none + own visibility hidden');
    assert.ok(out.verdict.failures.some((item) => item.reason === 'state-active-face-display'), '祖先 display:none 下活动面自身 visibility:hidden 必须红');
    assert.equal(out.verdict.validPageKeys.size, 0);
    await assertSnapshotStable(displayOwnVisSnap, 'ancestor display none + own visibility hidden');
    await removeStyle('probe-display-vis-style');
    await restoreAttrs(displaySnap);
    await restoreAncestorStyle(screenContentSelector, displayOrig);
    assert.deepEqual(await snapshot(), baseline);

    const deviceSelector = '[data-device="mobile"]';
    const deviceHiddenOrig = await setAncestorAttr(deviceSelector, 'hidden', '');
    const deviceSnap = await snapshot();
    out = await inspect(deviceSnap, 'device hidden');
    assert.deepEqual(out.verdict.failures, []);
    assert.equal(out.verdict.validPageKeys.size, 2);
    await assertSnapshotStable(deviceSnap, 'device hidden');
    await restoreAncestorAttr(deviceSelector, 'hidden', deviceHiddenOrig);
    assert.deepEqual(await snapshot(), baseline);

    // 激活切换 off 后恢复 on，属性逐项一致
    await page.evaluate((id) => {
      const host = document.getElementById(id);
      host.setAttribute('data-state', 'off');
      for (const face of host.querySelectorAll(':scope > .variant-face')) {
        const show = face.getAttribute('data-variant-value') === 'off';
        face.toggleAttribute('hidden', !show); face.toggleAttribute('inert', !show);
      }
    }, hostId);
    const offSnap = await snapshot();
    out = await inspect(offSnap, 'activation off');
    assert.deepEqual(out.verdict.failures, []);
    assert.equal(out.verdict.validPageKeys.size, 2);
    await assertSnapshotStable(offSnap, 'activation off');
    await restoreAttrs(baseline);
    out = await inspect(baseline, 'activation restore on');
    assert.deepEqual(out.verdict.failures, []);
    assert.deepEqual(await snapshot(), baseline);
  });

  // 真实 hidden 弹窗内状态宿主：未打开时放宽屏幕可见性，打开后可见仍通过且属性恢复
  const modalFixture = makeNestedStateFixture({ modal: true, declaration: 'nested', mirrorText: false });
  const modalBuilt = buildPage({ baseLanguage: 'cn', ends: ['mobile'], manifest: { fonts: [font], assets: [] }, pairing: {},
    inventories: { mobile: modalFixture.inventory }, dataContract: modalFixture.dataContract });
  const modalMeta = { baseLanguage: 'cn', ends: ['mobile'], nodes: modalBuilt.trace.nodes, tabBindings: [] };
  const modalModel = buildRotationExpectations({ inventory: modalFixture.inventory, end: 'mobile',
    metaNodes: modalBuilt.trace.nodes, assets: [], viewport, baseLanguage: 'cn', dataContract: modalFixture.dataContract });
  assert.deepEqual(modalModel.issues, []);
  assert.equal(modalModel.claims.length, 2);
  await withPage(modalBuilt, viewport, async (page) => {
    const modalHostId = modalModel.claims[0].ownerDomId;
    const inspectModal = async (expected = null, label = 'modal') => {
      const checks = await contentChecks(page, modalMeta, 'mobile');
      if (expected) assert.deepEqual(await snap(), expected, label + ' [contentChecks 后] 宿主/面/祖先原值一致');
      const facts = await collectRotationClaimDomFacts(page, modalModel.claims);
      if (expected) assert.deepEqual(await snap(), expected, label + ' [collectRotationClaimDomFacts 后] 宿主/面/祖先原值一致');
      return { checks, facts, verdict: judgeRotationInstanceClaims({ model: modalModel, checks, domFacts: facts }) };
    };
    const snap = () => page.evaluate((id) => {
      const host = document.getElementById(id);
      const chain = [];
      for (let current = host; current; current = current.parentElement) {
        chain.push({ tag: current.tagName, className: current.getAttribute('class'),
          style: current.getAttribute('style'), hidden: current.getAttribute('hidden'),
          inert: current.getAttribute('inert'), dataState: current.getAttribute('data-state') });
      }
      return {
        faces: [...host.children].filter((face) => face.classList.contains('variant-face')).map((face) => ({
          value: face.getAttribute('data-variant-value'), className: face.getAttribute('class'),
          style: face.getAttribute('style'), hidden: face.getAttribute('hidden'), inert: face.getAttribute('inert'),
        })),
        chain,
      };
    }, modalHostId);
    const restoreModal = (snapshot) => page.evaluate(({ id, snapshot }) => {
      const setAttr = (el, name, value) => value === null ? el.removeAttribute(name) : el.setAttribute(name, value);
      const host = document.getElementById(id);
      let current = host;
      for (const item of snapshot.chain) {
        if (!current) break;
        if (item.tag && current.tagName !== item.tag) break;
        setAttr(current, 'class', item.className); setAttr(current, 'style', item.style);
        setAttr(current, 'hidden', item.hidden); setAttr(current, 'inert', item.inert); setAttr(current, 'data-state', item.dataState);
        current = current.parentElement;
      }
      const faces = [...host.children].filter((face) => face.classList.contains('variant-face'));
      for (const face of faces) {
        const saved = snapshot.faces.find((item) => item.value === face.getAttribute('data-variant-value'));
        if (!saved) continue;
        setAttr(face, 'class', saved.className); setAttr(face, 'style', saved.style);
        setAttr(face, 'hidden', saved.hidden); setAttr(face, 'inert', saved.inert);
      }
    }, { id: modalHostId, snapshot });
    const before = await snap();
    let out = await inspectModal(before, 'hidden modal');
    assert.deepEqual(out.verdict.failures, []);
    assert.equal(out.verdict.validPageKeys.size, 2);
    assert.deepEqual(await snap(), before, 'hidden modal 量测前后宿主/面/祖先原值一致');
    await page.evaluate(() => {
      const overlay = document.querySelector('[data-overlay]');
      if (overlay) { overlay.removeAttribute('hidden'); overlay.removeAttribute('inert'); }
    });
    const openSnap = await snap();
    out = await inspectModal(openSnap, 'open modal');
    assert.deepEqual(out.verdict.failures, []);
    assert.equal(out.verdict.validPageKeys.size, 2);
    assert.deepEqual(await snap(), openSnap, '打开弹窗后量测前后宿主/面/祖先原值一致');
    // 弹窗打开态内切换 off 再恢复，原值逐项还原
    await page.evaluate((id) => {
      const host = document.getElementById(id);
      host.setAttribute('data-state', 'off');
      for (const face of host.querySelectorAll(':scope > .variant-face')) {
        const show = face.getAttribute('data-variant-value') === 'off';
        face.toggleAttribute('hidden', !show); face.toggleAttribute('inert', !show);
      }
    }, modalHostId);
    const offSnap = await snap();
    out = await inspectModal(offSnap, 'modal off');
    assert.deepEqual(out.verdict.failures, []);
    assert.equal(out.verdict.validPageKeys.size, 2);
    assert.deepEqual(await snap(), offSnap, '弹窗 off 量测前后宿主/面/祖先原值一致');
    await restoreModal(openSnap);
    out = await inspectModal(openSnap, 'modal restore open');
    assert.deepEqual(out.verdict.failures, []);
    assert.deepEqual(await snap(), openSnap);
    await restoreModal(before);
    assert.deepEqual(await snap(), before);
  });
});

test('state 探针恢复原 style 三态与优先级 Chromium 直接用例', { skip: skipWithoutPlaywright() }, async () => {
  const viewport = { width: 750, height: 1624 };
  const fixture = makeStateFixture({ withMirror: true });
  const built = buildPage({ baseLanguage: 'cn', ends: ['mobile'], manifest: { fonts: [font], assets: [] }, pairing: {},
    inventories: { mobile: fixture.inventory } });
  const meta = { baseLanguage: 'cn', ends: ['mobile'], nodes: built.trace.nodes, tabBindings: [] };
  const model = buildRotationExpectations({ inventory: fixture.inventory, end: 'mobile',
    metaNodes: built.trace.nodes, assets: [], viewport, baseLanguage: 'cn' });
  assert.deepEqual(model.issues, []);
  const hostId = model.claims[0].ownerDomId;
  await withPage(built, viewport, async (page) => {
    const selector = '[data-screen] .screen-content';
    const originalAncestorStyle = await page.evaluate((selector) => {
      const ancestor = document.querySelector(selector);
      const original = ancestor.getAttribute('style');
      ancestor.style.setProperty('visibility', 'hidden');
      return original;
    }, selector);
    const checkState = async (mode, label) => {
      await page.evaluate(({ hostId, mode }) => {
        const host = document.getElementById(hostId);
        if (mode === 'absent') host.removeAttribute('style');
        else if (mode === 'empty') host.setAttribute('style', '');
        else host.setAttribute('style', 'visibility: hidden !important; color: rgb(1, 2, 3);');
      }, { hostId, mode });
      const original = await page.evaluate((hostId) => {
        const host = document.getElementById(hostId);
        return { styleAttr: host.getAttribute('style'), visibility: host.style.getPropertyValue('visibility'),
          priority: host.style.getPropertyPriority('visibility') };
      }, hostId);
      await contentChecks(page, meta, 'mobile');
      const afterChecks = await page.evaluate((hostId) => {
        const host = document.getElementById(hostId);
        return { styleAttr: host.getAttribute('style'), visibility: host.style.getPropertyValue('visibility'),
          priority: host.style.getPropertyPriority('visibility') };
      }, hostId);
      assert.deepEqual(afterChecks, original, label + ' contentChecks 后原 style/优先级必须逐项一致');
      await collectRotationClaimDomFacts(page, model.claims);
      const afterCollect = await page.evaluate((hostId) => {
        const host = document.getElementById(hostId);
        return { styleAttr: host.getAttribute('style'), visibility: host.style.getPropertyValue('visibility'),
          priority: host.style.getPropertyPriority('visibility') };
      }, hostId);
      assert.deepEqual(afterCollect, original, label + ' collectRotationClaimDomFacts 后原 style/优先级必须逐项一致');
    };
    try {
      await checkState('absent', '原无 style（null）');
      await checkState('empty', '原空 style（""）');
      await checkState('important', '原已有 inline !important');
    } finally {
      await page.evaluate(({ selector, style }) => {
        const ancestor = document.querySelector(selector);
        if (style === null) ancestor.removeAttribute('style'); else ancestor.setAttribute('style', style);
      }, { selector, style: originalAncestorStyle });
    }
  });
});
