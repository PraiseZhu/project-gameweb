// issue #363 回归：
// 1) 手机端居中装饰标题（180° 镜像装饰兄弟）不再被 isRotatedNode 误拒，
//    HUG 外扩逻辑可收集 page 级与 switch 面板 -panel-<16hex> 帧；
// 2) 旋转门禁仍严格：非文本兄弟 45/30/90°、缩放、错切、NaN、奇异矩阵，
//    以及 copy/frame/祖先带 180° 旋转均拒绝；
// 3) dividerScan 边界边距不侵入节点自身盒区（近缘按实际 gap 钳制），
//    严格落在盒区内部的纹理线忽略；
// 4) gap >= 16 的真实外部列分隔线仍严格扣满 16px（含 pushableFrame 两种情形）。
// 夹具均为通用合成数据，不引用生产目录或真实项目数据。
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  hugHorizontalCeiling,
  invisibleContainerCeiling,
  isPushableHorizontalHugFrame,
} from '../src/e-multilang/locale-hug-fit.mjs';
import { collectHorizontalHugFlexFrames } from '../src/e-multilang/locale-flex-frames.mjs';

// ── 公共夹具：手机端居中装饰标题（750 宽） ─────────────────────────────

function makeMobileTitleTree() {
  const sec = { id: 'sec', type: 'FRAME', parentId: null, box: { x: 0, y: 0, w: 750, h: 1000 },
    layout: { layoutSizingHorizontal: 'FIXED', layoutSizingVertical: 'FIXED' } };
  const grpTitle = { id: 'grp-title', type: 'FRAME', role: 'grp', parentId: 'sec',
    box: { x: 0, y: 0, w: 750, h: 200 }, layout: {} };
  const frame = { id: 'frame-mobile-title', type: 'FRAME', parentId: 'grp-title', ancestorIds: ['grp-title'],
    box: { x: 213, y: 40, w: 324, h: 80 },
    layout: { layoutMode: 'HORIZONTAL', layoutSizingHorizontal: 'HUG', layoutSizingVertical: 'HUG',
      itemSpacing: 16, primaryAxisAlignItems: 'CENTER' } };
  const decoL = { id: 'deco-l', type: 'RECTANGLE', parentId: 'frame-mobile-title',
    ancestorIds: ['frame-mobile-title', 'grp-title'], box: { x: 213, y: 60, w: 54, h: 11 },
    rotation: 0, layout: {} };
  const copy = { id: 'copy-title', type: 'TEXT', role: 'copy', parentId: 'frame-mobile-title',
    ancestorIds: ['frame-mobile-title', 'grp-title'], box: { x: 283, y: 52, w: 184, h: 55 },
    layout: { layoutSizingHorizontal: 'HUG', layoutSizingVertical: 'HUG', maxWidth: 550 },
    text: { align: 'CENTER' } };
  const decoR = { id: 'deco-r', type: 'RECTANGLE', parentId: 'frame-mobile-title',
    ancestorIds: ['frame-mobile-title', 'grp-title'], box: { x: 483, y: 60, w: 54, h: 11 },
    rotation: Math.PI, layout: {} };
  const nodes = [sec, grpTitle, frame, decoL, copy, decoR];
  return { sec, grpTitle, frame, decoL, copy, decoR, byId: new Map(nodes.map((n) => [n.id, n])) };
}

// ── 1) 正例：180° 镜像装饰兄弟 ─────────────────────────────────────────

test('issue #363 正例：180° 镜像装饰兄弟允许 pushable，手机端标题 maxWidth=610', () => {
  const { frame, copy, byId } = makeMobileTitleTree();
  assert.equal(isPushableHorizontalHugFrame(frame, byId), true, '180° 翻转装饰兄弟不再被误拒');
  const c = hugHorizontalCeiling(copy, byId);
  assert.ok(c);
  assert.equal(c.maxWidth, 610, '750 - (54+54 + 16*2) = 610');
  assert.equal(c.direction, 'both');
  assert.equal(c.pushableFrameId, 'frame-mobile-title');
});

test('issue #363 正例：relativeTransform 水平/垂直/180° 翻转均判 true', () => {
  for (const rt of [
    [[-1, 0, 0], [0, 1, 0]],
    [[1, 0, 0], [0, -1, 0]],
    [[-1, 0, 0], [0, -1, 0]],
  ]) {
    const { frame, decoR, byId } = makeMobileTitleTree();
    delete decoR.rotation;
    decoR.relativeTransform = rt;
    assert.equal(isPushableHorizontalHugFrame(frame, byId), true,
      '轴对齐翻转矩阵应放行：' + JSON.stringify(rt));
  }
});

test('issue #363 正例：collectHorizontalHugFlexFrames 收集 page 级与 switch 面板手机端装饰标题帧', () => {
  const { byId } = makeMobileTitleTree();
  const plainMeta = [
    { end: 'mobile', nodeId: 'deco-l', domId: 'img-deco-l' },
    { end: 'mobile', nodeId: 'copy-title', domId: 'copy-title' },
    { end: 'mobile', nodeId: 'deco-r', domId: 'img-deco-r' },
  ];
  const pageFrames = collectHorizontalHugFlexFrames({ end: 'mobile', byId, metaNodes: plainMeta });
  assert.equal(pageFrames.length, 1);
  assert.equal(pageFrames[0].kind, 'horizontal-hug-row');
  assert.equal(pageFrames[0].direction, 'both');
  assert.equal(pageFrames[0].grpBox.w, 750, 'grpBox 解析为 750 宽的 grp/标题');
  assert.deepEqual(pageFrames[0].childDomIds, ['img-deco-l', 'copy-title', 'img-deco-r']);

  const panelHash = '0123456789abcdef';
  const panelMeta = plainMeta.map((trace) => ({
    ...trace,
    domId: trace.domId + '-panel-' + panelHash,
  }));
  const panelFrames = collectHorizontalHugFlexFrames({ end: 'mobile', byId, metaNodes: panelMeta });
  assert.equal(panelFrames.length, 1);
  assert.equal(panelFrames[0].grpBox.w, 750);
  assert.deepEqual(panelFrames[0].childDomIds, [
    'img-deco-l-panel-' + panelHash,
    'copy-title-panel-' + panelHash,
    'img-deco-r-panel-' + panelHash,
  ]);
});

// ── 2) 反例：严守旋转门禁 ──────────────────────────────────────────────

test('issue #363 反例：非文本兄弟 45°/30°/90°、缩放、错切、NaN、奇异矩阵均拒绝', () => {
  for (const rotation of [Math.PI / 4, Math.PI / 6, Math.PI / 2]) {
    const { frame, decoR, byId } = makeMobileTitleTree();
    decoR.rotation = rotation;
    assert.equal(isPushableHorizontalHugFrame(frame, byId), false,
      '非文本兄弟旋转 ' + rotation + ' 必须拒绝');
  }
  const cases = [
    { label: '缩放', relativeTransform: [[2, 0, 0], [0, 1, 0]] },
    { label: '错切', relativeTransform: [[1, 0.5, 0], [0, 1, 0]] },
    { label: '奇异', relativeTransform: [[0, 0, 0], [0, 0, 0]] },
  ];
  for (const { label, relativeTransform } of cases) {
    const { frame, decoR, byId } = makeMobileTitleTree();
    delete decoR.rotation;
    decoR.relativeTransform = relativeTransform;
    assert.equal(isPushableHorizontalHugFrame(frame, byId), false, label + '矩阵必须拒绝（fail-closed）');
  }
  {
    const { frame, decoR, byId } = makeMobileTitleTree();
    decoR.rotation = NaN;
    assert.equal(isPushableHorizontalHugFrame(frame, byId), false, 'NaN rotation 必须拒绝（fail-closed）');
  }
});

test('issue #363 反例：copy 自身 180° 旋转、frame 自身或祖先 180° 旋转均拒绝', () => {
  {
    const { frame, copy, byId } = makeMobileTitleTree();
    copy.rotation = Math.PI;
    assert.equal(isPushableHorizontalHugFrame(frame, byId), false, '180° 旋转文本必须拒绝');
  }
  {
    const { frame, byId } = makeMobileTitleTree();
    frame.rotation = Math.PI;
    assert.equal(isPushableHorizontalHugFrame(frame, byId), false, '180° 旋转容器必须拒绝');
  }
  {
    const { frame, grpTitle, byId } = makeMobileTitleTree();
    grpTitle.rotation = Math.PI;
    assert.equal(isPushableHorizontalHugFrame(frame, byId), false, '180° 旋转祖先必须拒绝');
  }
});

// ── 3) 正例：dividerScan 近缘钳制与盒内忽略 ────────────────────────────

function makeBtnDividerTree() {
  const copy = { id: 'copy-8cb0eca6ec19e91b', type: 'TEXT', role: 'copy', parentId: 'btn-season',
    box: { x: 35560.45, y: 2384.99, w: 149.54, h: 23.61 },
    layout: { layoutSizingHorizontal: 'FIXED', layoutSizingVertical: 'HUG' }, text: { align: 'LEFT' } };
  const btn = { id: 'btn-season', type: 'FRAME', role: 'btn', parentId: 'grp',
    box: { x: 35551, y: 2384.99, w: 170, h: 23.61 },
    layout: {}, style: { fills: [{ type: 'SOLID', visible: true, color: { r: 1, g: 0, b: 0 } }] } };
  const prize = { id: 'img-prize', type: 'RECTANGLE', role: 'img', parentId: 'btn-season',
    box: { x: 35560.03, y: 2384.99, w: 100, h: 23.61 }, layout: {} };
  const grp = { id: 'grp', type: 'FRAME', role: 'grp', parentId: null,
    box: { x: 0, y: 0, w: 750, h: 5000 }, layout: {} };
  const byId = new Map([copy, btn, prize, grp].map((n) => [n.id, n]));
  return { copy, btn, prize, grp, byId };
}

test('issue #363 正例：divider 距左缘 0.42px 时按实际 gap 钳制，不侵入节点盒区', () => {
  const { copy, byId } = makeBtnDividerTree();
  const scan = (n) => (n.id === 'img-prize' ? [{ x: 35560.03, width: 2, deviation: 150 }] : null);
  const c = invisibleContainerCeiling(copy, byId, { dividerScan: scan });
  assert.ok(c);
  assert.equal(c.envelope.left, 35560.45, '左界只钳到节点自身左缘，不得侵入盒内');
  assert.ok(Math.abs(c.maxWidth - 160.55) < 1e-6, 'maxWidth 约 160.55，实际 ' + c.maxWidth);
  assert.ok(c.maxWidth > copy.box.w, 'maxWidth 必须大于原盒宽 149.54');
});

test('issue #363 正例：divider 严格落在盒区内部时，invisibleContainerCeiling 与 hugHorizontalCeiling 均忽略', () => {
  {
    const { copy, byId } = makeBtnDividerTree();
    const base = invisibleContainerCeiling(copy, byId);
    const scan = (n) => (n.id === 'img-prize' ? [{ x: 35630, width: 2, deviation: 150 }] : null);
    const c = invisibleContainerCeiling(copy, byId, { dividerScan: scan });
    assert.ok(c && base);
    assert.equal(c.maxWidth, base.maxWidth, '盒内纹理线不得压缩 maxWidth');
    assert.equal(c.envelope.left, base.envelope.left);
    assert.ok(Math.abs(c.maxWidth - 160.55) < 1e-6, 'maxWidth 约 160.55，实际 ' + c.maxWidth);
  }
  {
    const node = { id: 'copy-hug', type: 'TEXT', parentId: 'grp',
      box: { x: 100, y: 100, w: 200, h: 40 },
      layout: { layoutSizingHorizontal: 'HUG', layoutSizingVertical: 'HUG' }, text: {} };
    const grp = { id: 'grp', type: 'FRAME', role: 'grp', parentId: 'sec',
      box: { x: 0, y: 0, w: 750, h: 500 }, layout: {} };
    const bg = { id: 'bg', type: 'RECTANGLE', parentId: 'grp',
      box: { x: 0, y: 100, w: 750, h: 40 }, style: { fills: [{ type: 'IMAGE' }] }, layout: {} };
    const byId = new Map([node, grp, bg].map((n) => [n.id, n]));
    const base = hugHorizontalCeiling(node, byId);
    const scan = (n) => (n.id === 'bg' ? [{ x: 200, width: 2, deviation: 150 }] : null);
    const c = hugHorizontalCeiling(node, byId, { dividerScan: scan });
    assert.ok(c && base);
    assert.equal(c.maxWidth, base.maxWidth, '盒内纹理线不得压缩 HUG maxWidth');
    assert.equal(c.maxWidth, 650, 'right 方向：750 - 100 = 650');
    assert.equal(c.envelope.right, 750);
  }
});

// ── 4) 反例：真实外部列分隔线仍严格扣满 16px ──────────────────────────

test('issue #363 反例：invisibleContainerCeiling 对 gap>=16 的真实外部列分隔线严格扣 16px', () => {
  const copy = { id: 'copy', type: 'TEXT', parentId: 'grp',
    box: { x: 100, y: 100, w: 200, h: 40 },
    layout: { layoutSizingHorizontal: 'FIXED', layoutSizingVertical: 'HUG' }, text: { align: 'LEFT' } };
  const grp = { id: 'grp', type: 'FRAME', role: 'grp', parentId: null,
    box: { x: 0, y: 0, w: 750, h: 500 }, layout: {} };
  const bg = { id: 'bg', type: 'RECTANGLE', parentId: 'grp',
    box: { x: 0, y: 100, w: 750, h: 40 }, style: { fills: [{ type: 'IMAGE' }] }, layout: {} };
  const byId = new Map([copy, grp, bg].map((n) => [n.id, n]));
  const scan = (n) => (n.id === 'bg' ? [{ x: 500, width: 2, deviation: 150 }] : null);
  const c = invisibleContainerCeiling(copy, byId, { dividerScan: scan });
  assert.ok(c);
  assert.equal(c.envelope.right, 484, '右界 = 500 - 16');
  assert.equal(c.maxWidth, 384, 'maxWidth = 484 - 100');

  // 左侧真实分隔线同样严格扣 16px
  const copyL = { type: 'TEXT', id: 'copy-l', parentId: 'grp', box: { x: 200, y: 100, w: 200, h: 40 },
    layout: { layoutSizingHorizontal: 'FIXED', layoutSizingVertical: 'HUG' }, text: { align: 'RIGHT' } };
  const byIdL = new Map([copyL, grp, bg].map((n) => [n.id, n]));
  const scanL = (n) => (n.id === 'bg' ? [{ x: 100, width: 2, deviation: 150 }] : null);
  const cL = invisibleContainerCeiling(copyL, byIdL, { dividerScan: scanL });
  assert.ok(cL);
  assert.equal(cL.envelope.left, 116, '左界 = 100 + 16');
  assert.equal(cL.maxWidth, 284, 'left 方向：400 - 116 = 284');
});

test('issue #363 反例：hugHorizontalCeiling 普通节点对真实外部列分隔线严格扣 16px', () => {
  const node = { id: 'copy-hug', type: 'TEXT', parentId: 'grp',
    box: { x: 100, y: 100, w: 200, h: 40 },
    layout: { layoutSizingHorizontal: 'HUG', layoutSizingVertical: 'HUG' }, text: {} };
  const grp = { id: 'grp', type: 'FRAME', role: 'grp', parentId: null,
    box: { x: 0, y: 0, w: 750, h: 500 }, layout: {} };
  const bg = { id: 'bg', type: 'RECTANGLE', parentId: 'grp',
    box: { x: 0, y: 100, w: 750, h: 40 }, style: { fills: [{ type: 'IMAGE' }] }, layout: {} };
  const byId = new Map([node, grp, bg].map((n) => [n.id, n]));
  const scan = (n) => (n.id === 'bg' ? [{ x: 500, width: 2, deviation: 150 }] : null);
  const c = hugHorizontalCeiling(node, byId, { dividerScan: scan });
  assert.ok(c);
  assert.equal(c.envelope.right, 484, '右界 = 500 - 16');
  assert.equal(c.maxWidth, 384, 'right 方向：484 - 100 = 384');
});

test('issue #363 反例：hugHorizontalCeiling pushableFrame 对真实外部列分隔线严格扣 16px', () => {
  const { grpTitle, copy, byId } = makeMobileTitleTree();
  const bg = { id: 'bg', type: 'RECTANGLE', parentId: 'grp-title',
    box: { x: 0, y: 40, w: 750, h: 80 }, style: { fills: [{ type: 'IMAGE' }] }, layout: {} };
  byId.set('bg', bg);
  assert.equal(isPushableHorizontalHugFrame(byId.get('frame-mobile-title'), byId), true);
  const scan = (n) => (n.id === 'bg' ? [{ x: 600, width: 2, deviation: 150 }] : null);
  const c = hugHorizontalCeiling(copy, byId, { dividerScan: scan });
  assert.ok(c);
  assert.equal(c.envelope.right, 584, '右界 = 600 - 16');
  assert.equal(c.envelope.left, grpTitle.box.x, '左界仍取 fixed 祖先左缘');
  assert.equal(c.maxWidth, 278, '整帧可用 418 - 装饰/间距占位 140 = 278');
});
