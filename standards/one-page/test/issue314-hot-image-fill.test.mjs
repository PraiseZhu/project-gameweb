import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assetPlan, c1AssetPlan } from '../src/handoff-check.mjs';
import { buildPage } from '../src/c-page-render.mjs';
import { pruneDeadAssets } from '../src/xdsite/build-preview-site.mjs';
import { checkHotImageAppearance } from '../src/c-check/browser-audit.mjs';

const image = { type: 'IMAGE' };
const solid = { type: 'SOLID', color: { r: 1, g: 0, b: 0, a: 1 } };
const box = { x: 0, y: 0, w: 120, h: 80 };
const asset = { end: 'pc', nodeId: 'target', path: 'assets/pc-target.webp', box };

function inventory(style = { fills: [image] }, overrides = {}) {
  const base = { status: 'determined', scope: 'page', box, pageBox: box, parentBox: box };
  const screen = { ...base, id: 'screen', role: 'sec', name: 'sec/1', label: '1', ancestorIds: [] };
  const hot = { ...base, id: 'target', role: 'hot', type: 'RECTANGLE', name: 'hot/target', label: 'target',
    parentId: screen.id, ancestorIds: [screen.id], action: { type: 'play-video', key: 'pv', targets: [] },
    visualFingerprint: 'a'.repeat(64), style, ...overrides };
  return { nodes: [screen, hot], attachments: {}, relations: [] };
}

const plan = (pc) => c1AssetPlan({ pc }, {}, 'cn');
const build = (pc, assets = []) => buildPage({ baseLanguage: 'cn', ends: ['pc'], inventories: { pc },
  manifest: { fonts: [], assets }, pairing: {} });

test('C1 supplements frozen B3 only once and leaves its production asset list unchanged', () => {
  const pc = inventory();
  assert.deepEqual(assetPlan({ pc }), []);
  const sliceExport = { box, format: 'png', scale: 1, bounds: 'render' };
  const mobile = inventory(undefined, { sliceExport });
  const plans = c1AssetPlan({ pc, mobile }, {}, 'cn');
  assert.equal(plans.length, 2);
  assert.deepEqual(plans.find((p) => p.end === 'mobile').sliceExport, sliceExport);
  assert.deepEqual(plans.find((p) => p.end === 'pc').exportPolicy, { kind: 'hot-image' });
  assert.deepEqual(assetPlan({ pc }), []);
});

test('C1 limits fallback to visible, independent, supported image leaves', () => {
  for (const style of [
    { fills: [] }, { fills: [solid] }, { fills: [{ ...image, visible: false }] },
    { fills: [image], blendMode: 'MULTIPLY' }, { fills: [{ ...image, blendMode: 'SCREEN' }] },
    { fills: [image], effects: [{ type: 'DROP_SHADOW' }] },
    ...['VIDEO', 'GRADIENT_ANGULAR', 'GRADIENT_DIAMOND'].map((type) => ({ fills: [image, { type }] })),
  ]) assert.deepEqual(plan(inventory(style)), [], JSON.stringify(style));
  for (const overrides of [{ type: 'TEXT' }, { visualFingerprint: '' }, { langs: ['en'] }, { status: 'unknown' }])
    assert.deepEqual(plan(inventory(undefined, overrides)), []);
  const pc = inventory();
  pc.nodes.push({ id: 'child', parentId: 'target', scope: 'page' });
  assert.deepEqual(plan(pc), []);
  pc.nodes.pop();
  pc.nodes[0].sliceExport = { box };
  assert.deepEqual(plan(pc).map((p) => p.nodeId), ['screen']);
  assert.equal(plan(inventory({ fills: [image, solid, { type: 'VIDEO', visible: false }],
    blendMode: 'PASS_THROUGH', effects: [{ visible: false }] })).length, 1);
});

test('C2 keeps image hot buttons accessible and their file survives pruning', (t) => {
  assert.throws(() => build(inventory()), /C2 hot\/ 热区外观无法内联渲染/);
  const built = build(inventory(), [asset]);
  const hot = built.trace.nodes.find((row) => row.role === 'hot');
  assert.equal(hot.hotPaint, 'image');
  assert.equal(hot.asset, asset.path);
  const coverage = built.trace.vectorManifest.find((row) => row.nodeId === hot.nodeId);
  assert.equal(coverage.output, 'file');
  assert.equal(coverage.nonempty, true);
  const html = built.files['cn.html'];
  const button = html.match(/<button[^>]*aria-label="target"[^>]*>.*?<\/button>/s)?.[0] ?? '';
  assert.match(button, /<img class="art"[^>]*data-src="assets\/pc-target.webp"/);
  assert.match(button, /<span class="sr-only">target<\/span>/);
  assert.doesNotMatch(button, /<svg/);
  const product = mkdtempSync(join(tmpdir(), 'hot-image-'));
  t.after(() => rmSync(product, { recursive: true, force: true }));
  mkdirSync(join(product, 'assets'));
  writeFileSync(join(product, 'cn.html'), html);
  writeFileSync(join(product, asset.path), 'image');
  pruneDeadAssets(product);
  assert.ok(existsSync(join(product, asset.path)));
});

test('C2 preserves painted and transparent hot buttons without assets', () => {
  const gradient = { type: 'GRADIENT_LINEAR', gradientHandlePositions: [{ x: 0, y: 0 }, { x: 1, y: 0 }],
    gradientStops: [0, 1].map((position) => ({ position, color: solid.color })) };
  for (const fills of [[solid], [gradient], []]) {
    const pc = inventory({ fills });
    assert.deepEqual(plan(pc), []);
    const hot = build(pc).trace.nodes.find((row) => row.role === 'hot');
    assert.equal(hot.hotPaint, fills.length ? 'painted' : 'transparent');
  }
});

test('C1 excludes image hot zones under ancestors with exportPolicy only', () => {
  const pc = inventory();
  pc.nodes[0].exportPolicy = { kind: 'hot-image' };
  assert.equal(plan(pc).some((item) => item.nodeId === 'target'), false);
});

test('D08 hot image appearance requires a covering visible img.art and no svg art', () => {
  const base = { imgCount: 1, hasImgSrc: true, artCount: 0, hostVisible: true, imgCovers: true };
  assert.equal(checkHotImageAppearance(base).pass, true);
  assert.equal(checkHotImageAppearance({ ...base, imgCovers: false }).pass, false);
  assert.equal(checkHotImageAppearance({ ...base, hostVisible: false, imgCovers: false }).pass, true);
  assert.equal(checkHotImageAppearance({ ...base, hasImgSrc: false }).pass, false);
  assert.equal(checkHotImageAppearance({ ...base, artCount: 1 }).pass, false);
});

test('C1 allows INSIDE stroke on image hot zones and rejects CENTER/OUTSIDE', () => {
  const strokeColor = { r: 1, g: 1, b: 1, a: 1 };
  const inside = { fills: [image], strokeWeight: 2, strokeAlign: 'INSIDE', strokeColor };
  assert.equal(plan(inventory(inside)).length, 1);
  const built = build(inventory(inside), [asset]);
  assert.equal(built.trace.nodes.find((row) => row.role === 'hot').hotPaint, 'image');
  for (const strokeAlign of ['CENTER', 'OUTSIDE']) {
    const style = { fills: [image], strokeWeight: 2, strokeAlign, strokeColor };
    assert.deepEqual(plan(inventory(style)), [], strokeAlign + ' 不在 C1 补入');
    assert.throws(() => build(inventory(style)), /C2 hot\/ 热区外观无法内联渲染/, strokeAlign + ' 无资产显式失败');
    assert.throws(() => build(inventory(style), [asset]),
      /C2 hot\/ 位图热区含不支持的填充\/混合模式\/效果\/描边/, strokeAlign + ' 带资产被最后防线拦下');
  }
});

test('hidden or transparent strokes do not trigger C1/C2 rejection', () => {
  for (const strokeAlign of ['CENTER', 'OUTSIDE']) {
    for (const strokeColor of [
      { r: 1, g: 1, b: 1, a: 1, visible: false },
      { r: 1, g: 1, b: 1, a: 1, opacity: 0 },
      { r: 1, g: 1, b: 1, a: 0 },
    ]) {
      const style = { fills: [image], strokeWeight: 2, strokeAlign, strokeColor };
      assert.equal(plan(inventory(style)).length, 1, JSON.stringify(style));
      const built = build(inventory(style), [asset]);
      assert.equal(built.trace.nodes.find((row) => row.role === 'hot').hotPaint, 'image');
    }
  }
});

test('visible non-SOLID stroke is rejected by C1 and blocked by C2 final guard', () => {
  const gradientStroke = { type: 'GRADIENT_LINEAR', visible: true, gradientStops: [] };
  for (const strokeAlign of ['CENTER', 'OUTSIDE']) {
    const style = { fills: [image], strokeWeight: 2, strokeAlign, strokeColor: gradientStroke };
    assert.deepEqual(plan(inventory(style)), [], strokeAlign + ' 非 SOLID 描边不在 C1 补入');
    assert.throws(() => build(inventory(style), [asset]),
      /C2 hot\/ 位图热区含不支持的填充\/混合模式\/效果\/描边/, strokeAlign + ' 非 SOLID 描边被最后防线拦下');
  }
});

test('C2 rejects unsupported image-hot payloads even when an asset is present', () => {
  const strokeColor = { r: 1, g: 1, b: 1, a: 1 };
  const badStyles = [
    { fills: [image], effects: [{ type: 'DROP_SHADOW', visible: true }] },
    { fills: [image], blendMode: 'MULTIPLY' },
    { fills: [{ type: 'IMAGE', blendMode: 'MULTIPLY' }] },
    { fills: [image], strokeWeight: 2, strokeAlign: 'CENTER', strokeColor },
    { fills: [image], strokeWeight: 2, strokeAlign: 'OUTSIDE', strokeColor },
    { fills: [image, { type: 'GRADIENT_ANGULAR' }] },
  ];
  for (const style of badStyles) {
    assert.throws(() => build(inventory(style), [asset]),
      /C2 hot\/ 位图热区含不支持的填充\/混合模式\/效果\/描边/, JSON.stringify(style));
  }
});
