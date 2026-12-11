import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildPage, vectorUnrenderable } from '../src/c-page-render.mjs';
import { checkHotAppearance } from '../src/c-check/browser-audit.mjs';

// issue #243：hot/ 热区上画了可见实心/渐变填充或描边时，外观按设计画出来
// （点击语义不变）；完全透明的 hot/ 保持不可见；图片填充等渲不出来的显式失败。

const rect = (x, y, w, h) => ({ x, y, w, h });
const font = { sha256: '9'.repeat(64), faces: ['Face/400'], path: 'css/font/' + '9'.repeat(64) + '.woff2' };
const fonts = { resources: { face: { digest: 'sha256:' + font.sha256, axes: { wght: { min: 100, max: 900 } } } } };

function hotNode(id, style, overrides = {}) {
  return {
    id, role: 'hot', type: 'RECTANGLE', name: 'hot/视频播放区域', status: 'determined', scope: 'page',
    parentId: 's1', box: rect(100, 100, 640, 360), parentBox: rect(100, 100, 640, 360), pageBox: rect(100, 100, 640, 360),
    action: { type: 'play-video', key: 'pv', targets: [] },
    ancestorIds: ['s1'],
    style,
    ...overrides,
  };
}

function inventory(style, overrides = {}) {
  const screen = { id: 's1', role: 'sec', parentId: null, box: rect(0, 0, 1920, 1080), parentBox: rect(0, 0, 1920, 1080), pageBox: rect(0, 0, 1920, 1080), status: 'determined', scope: 'page', name: 'sec/1', label: '1', ancestorIds: [] };
  return {
    nodes: [screen, hotNode('hot1', style, overrides)],
    attachments: {},
    fonts,
    relations: [],
  };
}

function build(inv) {
  return buildPage({ baseLanguage: 'cn', ends: ['pc'], manifest: { fonts: [font], assets: [] }, pairing: {}, inventories: { pc: inv } });
}

const GRAY_FILL = { fills: [{ type: 'SOLID', blendMode: 'NORMAL', color: { r: 0.18964092433452606, g: 0.18964092433452606, b: 0.18964092433452606, a: 1 } }], strokeWeight: 1, strokeColor: { r: 1, g: 1, b: 1, a: 1 }, strokeAlign: 'INSIDE' };

test('issue #243：hot/ 带灰底白描边时内联 rect-art 画出框，填充/描边颜色照设计', () => {
  const built = build(inventory(GRAY_FILL));
  const html = built.files['cn.html'];
  // hot 按钮里必须有 svg.rect-art，rect 填充是设计灰 #303030（rgba(48,48,48,1)），描边白 1px
  assert.match(html, /<svg class="art rect-art"/);
  const fill = html.match(/<rect[^>]*fill="([^"]+)"/)?.[1];
  assert.equal(fill, 'rgba(48,48,48,1)');
  const stroke = html.match(/stroke="([^"]+)"/)?.[1];
  assert.equal(stroke, 'rgba(255,255,255,1)');
  const strokeWidth = Number(html.match(/stroke-width="([^"]+)"/)?.[1]);
  assert.ok(strokeWidth > 0);
  // trace 记录 painted 事实，供 C3 核验
  const hot = built.trace.nodes.find((row) => row.role === 'hot');
  assert.equal(hot?.hotPaint, 'painted');
});

test('issue #243：完全透明的 hot/ 不画任何东西（仍是隐形点击区）', () => {
  const transparent = { fills: [{ type: 'SOLID', opacity: 0, visible: false, color: { r: 0, g: 0, b: 0, a: 1 } }] };
  const built = build(inventory(transparent));
  const html = built.files['cn.html'];
  assert.ok(!html.includes('rect-art'), '透明 hot 不能出现 rect-art');
  const hot = built.trace.nodes.find((row) => row.role === 'hot');
  assert.equal(hot?.hotPaint, 'transparent');
});

test('issue #243：图片填充的 hot/ 显式失败，不静默丢', () => {
  const imageFill = { fills: [{ type: 'IMAGE', blendMode: 'NORMAL' }] };
  assert.equal(vectorUnrenderable(hotNode('hot1', imageFill)), 'IMAGE');
  assert.throws(() => build(inventory(imageFill)), /hot\/ 热区外观无法内联渲染/);
});

// issue #243 附则：D08 外观比对必须真核验渐变色标与描边宽度，不能只要求有画。
const baseFact = { hasArt: true, artCount: 1, covers: true, shapeTag: 'rect', fill: null, stroke: null, strokeWidth: null, gradientType: null, stops: null };
const grayDesign = { style: { fills: [{ type: 'SOLID', color: { r: 0.19, g: 0.19, b: 0.19, a: 1 } }], strokeWeight: 1, strokeColor: { r: 1, g: 1, b: 1, a: 1 } } };

test('issue #243 附则：纯色填充与 INSIDE 描边宽度换算通过', () => {
  const fact = { ...baseFact, fill: 'rgba(48,48,48,1)', stroke: 'rgba(255,255,255,1)', strokeWidth: '2' };
  assert.equal(checkHotAppearance(fact, grayDesign).pass, true);
});

test('issue #243 附则：描边宽度偏离设计即失败，不能只要求大于零', () => {
  const fact = { ...baseFact, fill: 'rgba(48,48,48,1)', stroke: 'rgba(255,255,255,1)', strokeWidth: '5' };
  const verdict = checkHotAppearance(fact, grayDesign);
  assert.equal(verdict.pass, false);
  assert.equal(verdict.detail.strokeOk, false);
  assert.equal(verdict.detail.wantStrokeWidth, 2, 'INSIDE 描边渲染为加宽 stroke ×2');
});

test('issue #243 附则：矢量路径描边宽度不乘 2', () => {
  const fact = { ...baseFact, shapeTag: 'path', fill: 'rgba(48,48,48,1)', stroke: 'rgba(255,255,255,1)', strokeWidth: '1' };
  assert.equal(checkHotAppearance(fact, grayDesign).pass, true);
});

const gradDesign = { style: { fills: [{ type: 'GRADIENT_LINEAR', blendMode: 'NORMAL',
  gradientHandlePositions: [{ x: 0.5, y: 0 }, { x: 0.5, y: 1 }],
  gradientStops: [{ color: { r: 1, g: 1, b: 1, a: 1 }, position: 0 }, { color: { r: 0.79, g: 0.76, b: 0.72, a: 1 }, position: 1 }] }] } };
const gradStops = [{ offset: 0, color: 'rgba(255,255,255,1)' }, { offset: 1, color: 'rgba(201,194,184,1)' }];

test('issue #243 附则：渐变色标一致才通过，缺失或错误都失败', () => {
  const good = { ...baseFact, fill: 'url(#vg-x)', gradientType: 'lineargradient', stops: gradStops };
  assert.equal(checkHotAppearance(good, gradDesign).pass, true, JSON.stringify(checkHotAppearance(good, gradDesign).detail));
  const noStops = { ...baseFact, fill: 'url(#vg-x)', gradientType: null, stops: null };
  assert.equal(checkHotAppearance(noStops, gradDesign).pass, false, '渐变缺失不得假绿');
  const wrongColor = { ...baseFact, fill: 'url(#vg-x)', gradientType: 'lineargradient',
    stops: [{ offset: 0, color: 'rgba(255,0,0,1)' }, { offset: 1, color: 'rgba(201,194,184,1)' }] };
  assert.equal(checkHotAppearance(wrongColor, gradDesign).pass, false, '色标颜色错不得假绿');
  const wrongCount = { ...baseFact, fill: 'url(#vg-x)', gradientType: 'lineargradient', stops: gradStops.slice(0, 1) };
  assert.equal(checkHotAppearance(wrongCount, gradDesign).pass, false, '色标数量错不得假绿');
  const wrongType = { ...baseFact, fill: 'url(#vg-x)', gradientType: 'radialgradient', stops: gradStops };
  assert.equal(checkHotAppearance(wrongType, gradDesign).pass, false, '线性/径向不得互换');
});

test('issue #243 附则：半透明色标 alpha 只乘一次 stop.a × fill.opacity（渲染与 D08 同口径）', () => {
  // stop.a=0.5、fill.opacity=0.4 → 期望 alpha 0.2；旧的 a²×opacity=0.1 不得再被当期望。
  const design = { style: { fills: [{ type: 'GRADIENT_LINEAR', blendMode: 'NORMAL', opacity: 0.4,
    gradientHandlePositions: [{ x: 0.5, y: 0 }, { x: 0.5, y: 1 }],
    gradientStops: [{ color: { r: 1, g: 1, b: 1, a: 0.5 }, position: 0 }, { color: { r: 0, g: 0, b: 0, a: 1 }, position: 1 }] }] } };
  const fact = { ...baseFact, fill: 'url(#vg-x)', gradientType: 'lineargradient',
    stops: [{ offset: 0, color: 'rgba(255,255,255,0.2)' }, { offset: 1, color: 'rgba(0,0,0,0.4)' }] };
  assert.equal(checkHotAppearance(fact, design).pass, true, JSON.stringify(checkHotAppearance(fact, design).detail));
  const squared = { ...fact, stops: [{ offset: 0, color: 'rgba(255,255,255,0.1)' }, { offset: 1, color: 'rgba(0,0,0,0.4)' }] };
  assert.equal(checkHotAppearance(squared, design).pass, false, 'a² 的错误颜色不得假绿');
  // 渲染层同口径：alpha 不双乘
  const built = build(inventory(design.style));
  const html = built.files['cn.html'];
  assert.ok(html.includes('stop-color="rgba(255,255,255,0.2)"'), '渲染输出 stop.a×opacity');
  assert.ok(!html.includes('stop-color="rgba(255,255,255,0.1)"'), '不得输出 a²×opacity');
});

test('issue #243 附则：设计没有的 paint 在 DOM 里出现必须判失败（反向校验）', () => {
  // 只有填充、没有描边的设计：DOM 多出描边不得过
  const fillOnly = { style: { fills: [{ type: 'SOLID', color: { r: 0.19, g: 0.19, b: 0.19, a: 1 } }] } };
  const extraStroke = { ...baseFact, fill: 'rgba(48,48,48,1)', stroke: 'rgba(255,255,255,1)', strokeWidth: '2' };
  assert.equal(checkHotAppearance(extraStroke, fillOnly).pass, false, '多出描边不得假绿');
  assert.equal(checkHotAppearance(extraStroke, fillOnly).detail.strokeOk, false);
  const clean = { ...baseFact, fill: 'rgba(48,48,48,1)' };
  assert.equal(checkHotAppearance(clean, fillOnly).pass, true, JSON.stringify(checkHotAppearance(clean, fillOnly).detail));
  // 只有描边、没有填充的设计：DOM 多出填充不得过
  const strokeOnlyDesign = { style: { strokeWeight: 1, strokeColor: { r: 1, g: 1, b: 1, a: 1 } } };
  const extraFill = { ...baseFact, fill: 'rgba(48,48,48,1)', stroke: 'rgba(255,255,255,1)', strokeWidth: '2' };
  assert.equal(checkHotAppearance(extraFill, strokeOnlyDesign).pass, false, '多出填充不得假绿');
  assert.equal(checkHotAppearance(extraFill, strokeOnlyDesign).detail.fillOk, false);
  const strokeOnlyFact = { ...baseFact, fill: 'none', stroke: 'rgba(255,255,255,1)', strokeWidth: '2' };
  assert.equal(checkHotAppearance(strokeOnlyFact, strokeOnlyDesign).pass, true);
});
