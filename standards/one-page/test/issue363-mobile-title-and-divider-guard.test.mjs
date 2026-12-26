// issue #363 回归：
// A 组：
// 1) 手机端居中装饰标题（180° 镜像装饰兄弟）放行 pushable，maxWidth=610，
//    collectHorizontalHugFlexFrames 收集 page 级与 switch 面板 -panel-<16hex> 帧，
//    flexFrameRules 生成 row/居中规则与 3 个子元素规则；
// 2) 旋转与畸形兄弟门禁仍严格：45/30/90/270°、缩放、错切、NaN/Infinity、奇异矩阵、
//    copy/frame/祖先 180°、非文本容器内嵌文本后代、祖先链旋转均拒绝；
// B 组：
// 3) role=btn 容器（btn/赛季福利 内 img/奖品 礼盒装饰图）不参与列分隔线扫描，
//    invisibleContainerCeiling / hugHorizontalCeiling 均不调用 dividerScan；
// 4) 非按钮（role=grp）真实列分隔线仍严格按 dx ± 16 收紧边界，
//    含偏心盒内分隔线（x:230 对 box.x=100,w=200 收紧到 214），pushableFrame 同理。
// 夹具均为通用合成数据，不引用生产目录或真实项目数据。
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  hugHorizontalCeiling,
  invisibleContainerCeiling,
  isPushableHorizontalHugFrame,
} from '../src/e-multilang/locale-hug-fit.mjs';
import {
  collectHorizontalHugFlexFrames,
  flexFrameRules,
} from '../src/e-multilang/locale-flex-frames.mjs';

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

// ── A 组：正例 ──────────────────────────────────────────────────────────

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

test('issue #363 正例：collectHorizontalHugFlexFrames 收集 page 级与 switch 面板手机端装饰标题帧并生成规则', () => {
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

  // flexFrameRules 生成 row flex 居中规则与三个子元素规则
  const rules = flexFrameRules('en', pageFrames[0]);
  const wrapper = rules.find((rule) => rule.includes('.flex-frame.mobile-frame-mobile-title{')
    || rule.includes('.flex-frame-mobile-frame-mobile-title{'));
  assert.ok(wrapper, 'wrapper 规则存在');
  assert.ok(wrapper.includes('display:flex'));
  assert.ok(wrapper.includes('flex-direction:row'));
  assert.ok(wrapper.includes('justify-self:center'));
  for (const domId of ['img-deco-l', 'copy-title', 'img-deco-r']) {
    assert.ok(rules.some((rule) => rule.includes('#' + domId)), '缺少子元素规则：' + domId);
  }
});

// ── A 组：反例（严守门禁） ──────────────────────────────────────────────

test('issue #363 反例：非文本兄弟旋转/缩放/错切/非有限/奇异矩阵均拒绝', () => {
  for (const rotation of [Math.PI / 4, Math.PI / 6, Math.PI / 2, -Math.PI / 2]) {
    const { frame, decoR, byId } = makeMobileTitleTree();
    decoR.rotation = rotation;
    assert.equal(isPushableHorizontalHugFrame(frame, byId), false,
      '非文本兄弟旋转 ' + rotation + ' 必须拒绝');
  }
  {
    const { frame, decoR, byId } = makeMobileTitleTree();
    delete decoR.rotation;
    decoR.relativeTransform = [[2, 0, 0], [0, 1, 0]];
    assert.equal(isPushableHorizontalHugFrame(frame, byId), false, '缩放矩阵必须拒绝');
  }
  {
    const { frame, decoR, byId } = makeMobileTitleTree();
    delete decoR.rotation;
    decoR.relativeTransform = [[1, 0.5, 0], [0, 1, 0]];
    assert.equal(isPushableHorizontalHugFrame(frame, byId), false, '错切矩阵必须拒绝');
  }
  {
    const { frame, decoR, byId } = makeMobileTitleTree();
    delete decoR.rotation;
    decoR.relativeTransform = [[0, 0, 0], [0, 0, 0]];
    assert.equal(isPushableHorizontalHugFrame(frame, byId), false, '奇异矩阵必须拒绝（fail-closed）');
  }
  {
    const { frame, decoR, byId } = makeMobileTitleTree();
    decoR.rotation = NaN;
    assert.equal(isPushableHorizontalHugFrame(frame, byId), false, 'NaN rotation 必须拒绝（fail-closed）');
  }
  {
    const { frame, decoR, byId } = makeMobileTitleTree();
    decoR.rotation = Infinity;
    assert.equal(isPushableHorizontalHugFrame(frame, byId), false, 'Infinity rotation 必须拒绝（fail-closed）');
  }
  {
    const { frame, decoR, byId } = makeMobileTitleTree();
    delete decoR.rotation;
    decoR.relativeTransform = [[1, NaN, 0], [0, 1, 0]];
    assert.equal(isPushableHorizontalHugFrame(frame, byId), false, 'relativeTransform 含 NaN 必须拒绝（fail-closed）');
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

test('issue #363 P3 反例：非文本容器内嵌文本后代或畸形 ancestorIds 旋转均拒绝', () => {
  for (const rotation of [0, Math.PI]) {
    const { frame, decoR, byId } = makeMobileTitleTree();
    decoR.type = 'FRAME';
    decoR.rotation = rotation;
    const textChild = { id: 'deco-text', type: 'TEXT', parentId: 'deco-r',
      box: { x: 483, y: 60, w: 54, h: 11 }, layout: {}, text: { characters: 'x' } };
    byId.set('deco-text', textChild);
    assert.equal(isPushableHorizontalHugFrame(frame, byId), false,
      '含 TEXT 后代的非文本兄弟必须拒绝（rotation=' + rotation + '）');
  }
  {
    const { frame, decoR, byId } = makeMobileTitleTree();
    const rotAnc = { id: 'rot-anc', type: 'FRAME', rotation: Math.PI, box: { x: 0, y: 0, w: 10, h: 10 }, layout: {} };
    byId.set('rot-anc', rotAnc);
    decoR.ancestorIds = ['rot-anc'];
    assert.equal(isPushableHorizontalHugFrame(frame, byId), false,
      '非文本兄弟 ancestorIds 指向旋转祖先必须拒绝');
  }
});

// ── B 组：btn 容器排除纹理扫描（真实生产几何 copy-8cb0eca6ec19e91b） ──

function makeBtnDividerTree({ containerRole = 'btn', textAlign = 'CENTER' } = {}) {
  const container = {
    id: 'btn-season', name: 'btn/赛季福利', type: 'FRAME', role: containerRole, parentId: 'grp',
    box: { x: 35551, y: 2263, w: 170, h: 166.0648 }, layout: {},
    style: { fills: [{ type: 'SOLID', visible: true, color: { r: 1, g: 0, b: 0 } }] },
  };
  const prize = {
    id: 'img-prize', name: 'img/奖品', type: 'RECTANGLE', role: 'img', parentId: 'btn-season',
    box: { x: 35525.03, y: 2252.77, w: 222.32, h: 186.59 }, layout: {},
  };
  const copy = {
    id: 'copy-8cb0eca6ec19e91b', type: 'TEXT', role: 'copy', parentId: 'btn-season',
    ancestorIds: ['btn-season'],
    box: { x: 35560.45, y: 2384.99, w: 149.54, h: 23.61 },
    layout: { layoutSizingHorizontal: 'FIXED', layoutSizingVertical: 'HUG' },
    text: { align: textAlign },
  };
  const grp = { id: 'grp', type: 'FRAME', role: 'grp', parentId: 'sec',
    box: { x: 0, y: 0, w: 750, h: 5000 }, layout: {} };
  const sec = { id: 'sec', type: 'FRAME', parentId: null, box: { x: 0, y: 0, w: 750, h: 5000 },
    layout: { layoutSizingHorizontal: 'FIXED', layoutSizingVertical: 'FIXED' } };
  return { container, prize, copy, grp, sec, byId: new Map([container, prize, copy, grp, sec].map((n) => [n.id, n])) };
}

test('issue #363 B 正例：role=btn 不扫描礼盒图纹理，不压缩标题宽度与高度', () => {
  const { copy, byId } = makeBtnDividerTree({ containerRole: 'btn', textAlign: 'CENTER' });
  let scanned = false;
  const scan = () => {
    scanned = true;
    return [{ x: 35560.03, width: 1, deviation: 70.5 }];
  };
  const c = invisibleContainerCeiling(copy, byId, { dividerScan: scan });
  assert.ok(c);
  assert.equal(scanned, false, 'btn 容器内装饰图不得触发 dividerScan');
  assert.equal(c.direction, 'both');
  assert.equal(c.maxWidth, 170, '居中双向取容器全宽 35551..35721 = 170');
  assert.equal(c.envelope.left, 35551);
  assert.equal(c.envelope.right, 35721);
  assert.ok(Math.abs(c.maxHeight - 44.0743) < 0.05, 'maxHeight 约 44.0743，实际 ' + c.maxHeight);
});

test('issue #363 B 正例：hugHorizontalCeiling 在 fixedAncestor.role=btn 时不调用 dividerScan', () => {
  const { container, prize, byId } = makeBtnDividerTree({ containerRole: 'btn', textAlign: 'CENTER' });
  const hugCopy = {
    id: 'copy-hug-btn', type: 'TEXT', role: 'copy', parentId: container.id, ancestorIds: [container.id],
    box: { x: 35560.45, y: 2384.99, w: 149.54, h: 23.61 },
    layout: { layoutSizingHorizontal: 'HUG', layoutSizingVertical: 'HUG', constraints: { horizontal: 'CENTER' } },
    text: { align: 'CENTER' },
  };
  byId.set(hugCopy.id, hugCopy);
  let scanned = false;
  const scan = (n) => {
    if (n.id === prize.id) {
      scanned = true;
      return [{ x: 35560.03, width: 1, deviation: 70.5 }];
    }
    return null;
  };
  const c = hugHorizontalCeiling(hugCopy, byId, { dividerScan: scan });
  assert.ok(c);
  assert.equal(scanned, false, 'fixedAncestor.role=btn 时 hugHorizontalCeiling 不调用 dividerScan');
  assert.ok(Math.abs(c.maxWidth - 168.44) < 0.01, '未收紧时应为 168.44，实际 ' + c.maxWidth);
  assert.equal(c.envelope.left, 35551);
});

// ── B 组：反例（非按钮真实列分隔线仍严格收紧） ─────────────────────────

test('issue #363 B 反例：role=grp 时 invisibleContainerCeiling 严格调用 dividerScan 并按 dx-16 收紧（CENTER/LEFT）', () => {
  for (const align of ['CENTER', 'LEFT']) {
    const { copy, byId } = makeBtnDividerTree({ containerRole: 'grp', textAlign: align });
    let scanned = false;
    const scan = () => {
      scanned = true;
      return [{ x: 35560.03, width: 1, deviation: 70.5 }];
    };
    const c = invisibleContainerCeiling(copy, byId, { dividerScan: scan });
    assert.ok(c);
    assert.equal(scanned, true, '非按钮多列背景条带必须调用 dividerScan（align=' + align + '）');
    assert.equal(c.envelope.left, 35560.03 + 16, '左界严格止于分隔线 + 16（align=' + align + '）');
    if (align === 'CENTER') {
      assert.equal(c.direction, 'both');
      assert.ok(Math.abs(c.maxWidth - (35721 - (35560.03 + 16))) < 1e-6,
        '居中 maxWidth 被收紧为 144.97，实际 ' + c.maxWidth);
      assert.ok(c.maxWidth < copy.box.w, '必须严格小于原盒宽 149.54');
    }
  }
});

test('issue #363 B 反例：hugHorizontalCeiling 普通节点不忽略偏心盒内分隔线（dx=230 → 214）', () => {
  const node = { id: 'copy-hug', type: 'TEXT', parentId: 'grp',
    box: { x: 100, y: 100, w: 200, h: 40 },
    layout: { layoutSizingHorizontal: 'HUG', layoutSizingVertical: 'HUG' }, text: {} };
  const grp = { id: 'grp', type: 'FRAME', role: 'grp', parentId: null,
    box: { x: 0, y: 0, w: 750, h: 500 }, layout: {} };
  const bg = { id: 'bg', type: 'RECTANGLE', parentId: 'grp',
    box: { x: 0, y: 100, w: 750, h: 40 }, style: { fills: [{ type: 'IMAGE' }] }, layout: {} };
  const byId = new Map([node, grp, bg].map((n) => [n.id, n]));
  let scanned = false;
  const scan = (n) => {
    if (n.id !== 'bg') return null;
    scanned = true;
    return [{ x: 230, width: 2, deviation: 150 }];
  };
  const c = hugHorizontalCeiling(node, byId, { dividerScan: scan });
  assert.ok(c);
  assert.equal(scanned, true);
  assert.equal(c.envelope.right, 230 - 16, '偏心盒内分隔线必须严格收紧到 214，不再忽略');
  assert.equal(c.maxWidth, 214 - 100, 'right 方向：214 - 100 = 114');
});

test('issue #363 B 反例：hugHorizontalCeiling pushableFrame（role=grp）严格调用 dividerScan 并收紧整帧', () => {
  const { grpTitle, copy, byId } = makeMobileTitleTree();
  const bg = { id: 'bg', type: 'RECTANGLE', parentId: 'grp-title',
    box: { x: 0, y: 40, w: 750, h: 80 }, style: { fills: [{ type: 'IMAGE' }] }, layout: {} };
  byId.set('bg', bg);
  assert.equal(isPushableHorizontalHugFrame(byId.get('frame-mobile-title'), byId), true);
  let scanned = false;
  const scan = (n) => {
    if (n.id !== 'bg') return null;
    scanned = true;
    return [{ x: 600, width: 2, deviation: 150 }];
  };
  const c = hugHorizontalCeiling(copy, byId, { dividerScan: scan });
  assert.ok(c);
  assert.equal(scanned, true);
  assert.equal(c.envelope.right, 600 - 16, 'pushableFrame 外部列分隔线仍严格扣 16px');
  assert.equal(c.envelope.left, grpTitle.box.x, '左界仍取 fixed 祖先左缘');
  assert.equal(c.maxWidth, 278, '整帧可用 418 - 装饰/间距占位 140 = 278');
});
