import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hugHorizontalCeiling, hugVerticalCeiling, isHugNode } from '../src/e-multilang/locale-hug-fit.mjs';

// HUG 语义适配（2026-12-15 Lead 裁定批准 A）：HUG 放下 / 碰撞边界 / FIXED 不变 / 居中增长方向。
// 构造最小稿面树：grp(FIXED 1900w) > hbox(HORIZONTAL HUG) > vbox(VERTICAL HUG) > text(HUG)。

function makeTree({ grpX = 1735, grpW = 1900, siblingX = 2759, siblingW = 304, spacing = 163, nodeX = 2359.5, nodeW = 184 } = {}) {
  const text = { id: 't1', type: 'TEXT', parentId: 'vbox', box: { x: nodeX, y: 3105, w: nodeW, h: 66 },
    layout: { layoutSizingHorizontal: 'HUG', layoutSizingVertical: 'HUG', constraints: { vertical: 'TOP', horizontal: 'LEFT' } } };
  const date = { id: 't2', type: 'TEXT', parentId: 'vbox', box: { x: nodeX - 52.5, y: 3171, w: 289, h: 66 },
    layout: { layoutSizingHorizontal: 'HUG', layoutSizingVertical: 'HUG', constraints: { vertical: 'TOP', horizontal: 'LEFT' } } };
  const vbox = { id: 'vbox', type: 'FRAME', parentId: 'hbox', box: { x: 2307, y: 3105, w: 289, h: 132 },
    layout: { layoutMode: 'VERTICAL', layoutSizingHorizontal: 'HUG', layoutSizingVertical: 'HUG', counterAxisAlignItems: 'CENTER' } };
  const sib = { id: 'sib', type: 'FRAME', parentId: 'hbox', box: { x: siblingX, y: 3105, w: siblingW, h: 132 },
    layout: { layoutMode: 'VERTICAL', layoutSizingHorizontal: 'HUG', layoutSizingVertical: 'HUG' } };
  const hbox = { id: 'hbox', type: 'FRAME', parentId: 'grp', box: { x: 2307, y: 3105, w: 756, h: 132 },
    layout: { layoutMode: 'HORIZONTAL', layoutSizingHorizontal: 'HUG', layoutSizingVertical: 'HUG', itemSpacing: spacing, primaryAxisAlignItems: 'CENTER' } };
  const grp = { id: 'grp', type: 'FRAME', parentId: 'sec', box: { x: grpX, y: 3062, w: grpW, h: 198 },
    layout: { constraints: { vertical: 'TOP', horizontal: 'CENTER' } } };
  const sec = { id: 'sec', type: 'FRAME', parentId: null, box: { x: 765, y: 2251, w: 3840, h: 1100 },
    layout: { layoutSizingHorizontal: 'FIXED', layoutSizingVertical: 'FIXED' } };
  const byId = new Map([text, date, vbox, sib, hbox, grp, sec].map((n) => [n.id, n]));
  return { text, date, vbox, sib, hbox, grp, byId };
}

test('HUG 放下：居中对称钳制——不可见兄弟不构成边界，内容边缘才是（2026-12-17 Lead 裁定）', () => {
  const { text, byId } = makeTree();
  const c = hugHorizontalCeiling(text, byId);
  assert.equal(c.fixedAncestor, 'grp');
  // 兄弟 frame sib 无填充/描边——不是边界；其内部（makeTree 未放内容）为空 → 右侧无兄弟边界。
  // rightEdge = grp 右缘 3635；leftEdge = 1735；center 2451.5
  // 对称钳制：maxWidth = 2×min(716.5, 1183.5) = 1433——旧「frame 边即界」口径（289）已被
  // Lead 2026-12-17 裁定推翻：卡片 frame 不可见，真实边界是可见内容与分隔线。
  assert.equal(c.maxWidth, 2 * (2451.5 - 1735));
  assert.equal(c.direction, 'both');
});

test('不可见兄弟内的同 y 带文本构成内容边界（时间组标题对标题）', () => {
  const { text, sib, byId } = makeTree();
  // 在右侧不可见卡片 frame 里放邻卡标题文本（同 y 带 3105-3171）
  sib.children = ['sibtitle'];
  byId.set('sibtitle', { id: 'sibtitle', type: 'TEXT', parentId: 'sib', box: { x: 2819, y: 3105, w: 184, h: 66 },
    layout: {}, text: { characters: 'x' } });
  const c = hugHorizontalCeiling(text, byId);
  // rightBound = 2819-24 = 2795；对称钳制 maxWidth = 2×min(716.5, 2795-2451.5=343.5) = 687
  assert.equal(c.maxWidth, 2 * (2819 - 24 - 2451.5));
  // 不同 y 带的文本（日期行 y3171）不构成横向障碍
  byId.set('sibtitle', { id: 'sibtitle', type: 'TEXT', parentId: 'sib', box: { x: 2759, y: 3171, w: 304, h: 66 },
    layout: {}, text: { characters: 'x' } });
  const c2 = hugHorizontalCeiling(text, byId);
  assert.equal(c2.maxWidth, 2 * (2451.5 - 1735));
});

test('居中方向来自 HORIZONTAL 父的 primaryAxisAlignItems: CENTER', () => {
  const { text, byId } = makeTree();
  assert.equal(hugHorizontalCeiling(text, byId).direction, 'both');
  // MIN 对齐 → 向右长
  byId.get('hbox').layout.primaryAxisAlignItems = 'MIN';
  assert.equal(hugHorizontalCeiling(text, byId).direction, 'right');
});

test('碰撞边界收紧：可见兄弟 frame 本身就是边界', () => {
  const { text, sib, byId } = makeTree({ siblingX: 2650, siblingW: 304 });
  // 给兄弟加可见填充：frame 边缘即边界（不再需要深入内容）
  sib.style = { fills: [{ type: 'SOLID', color: { r: 1, g: 0, b: 0 } }] };
  const c = hugHorizontalCeiling(text, byId);
  // rightBound = 2650-24 = 2626（内容边缘减文本间隙）；对称 maxWidth = 2×(2626-2451.5)=349
  assert.equal(c.maxWidth, 2 * (2650 - 24 - 2451.5));
});

test('HUG 通道烘焙分隔线收紧：pc 时间组标题不再跨线（Lead 2026-12-16/17 两轮裁定）', () => {
  const { text, byId } = makeTree();
  // grp 内一张满铺 IMAGE 背景（img/时间背景型），分隔线烘焙在 x2686（两卡片之间）
  const bg = { id: 'bgimg', type: 'FRAME', parentId: 'grp', ancestorIds: ['grp'],
    box: { x: 1619, y: 3062, w: 1900, h: 198 },
    style: { fills: [{ type: 'IMAGE' }] }, layout: {} };
  byId.set('bgimg', bg);
  const scan = (n) => (n.id === 'bgimg' ? [{ x: 2686, width: 2, deviation: 114 }] : null);
  const c = hugHorizontalCeiling(text, byId, { dividerScan: scan });
  // 兄弟 frame 不可见且无内容 → 无兄弟界；分隔线成为右界：
  // rightBound = 2686-16 = 2670；leftEdge 1735；对称钳制 maxWidth = 2×min(716.5, 218.5) = 437
  // ——与 Lead 从截图粗算的「一张卡 430 多设计 px」量级吻合（宽度口径实证）。
  assert.equal(c.maxWidth, 2 * (2686 - 16 - 2451.5));
  assert.equal(c.maxWidth, 437);
});

test('FIXED 节点不可长（行为不变）', () => {
  const { text, byId } = makeTree();
  text.layout.layoutSizingHorizontal = 'FIXED';
  assert.equal(isHugNode(text, 'w'), false);
  assert.equal(hugHorizontalCeiling(text, byId), null);
});

test('free 容器内节点用自身 constraints 定方向', () => {
  const { text, byId } = makeTree();
  // 把 text 直接挂进 grp（free 容器）：CENTER 约束 → both
  text.parentId = 'grp';
  text.layout.constraints.horizontal = 'CENTER';
  const c = hugHorizontalCeiling(text, byId);
  assert.equal(c.direction, 'both');
  text.layout.constraints.horizontal = 'LEFT';
  assert.equal(hugHorizontalCeiling(text, byId).direction, 'right');
});

test('向右增长的上限 = 右边界 - 节点左缘', () => {
  const { text, byId } = makeTree();
  byId.get('hbox').layout.primaryAxisAlignItems = 'MIN';
  const c = hugHorizontalCeiling(text, byId);
  assert.equal(c.direction, 'right');
  // 兄弟不可见且无内容 → 右边界 = grp 右缘 3635
  assert.equal(c.maxWidth, 3635 - 2359.5);
});

test('高度上限：TOP 锚定向 grp 底部长', () => {
  const { text, byId } = makeTree();
  const v = hugVerticalCeiling(text, byId);
  // grp h198 y3062 底 3260；text y3105 → 可长 155 减下方兄弟占位（t2 h66）
  assert.ok(v.maxHeight > 66);
});

test('无 FIXED 祖先时返回 null 不猜', () => {
  const { text, byId } = makeTree();
  byId.delete('sec');
  byId.get('grp').parentId = null;
  // grp 自己 sizing null+mode null+有限宽 → grp 即收口点；删掉 grp 宽度验证 null
  delete byId.get('grp').box;
  assert.equal(hugHorizontalCeiling(text, byId), null);
});

// ── 2026-12-16 Lead 裁定回归：烘焙分隔线边界 + 小装饰图排除 ──

import { invisibleContainerCeiling } from '../src/e-multilang/locale-hug-fit.mjs';

function makeStripTree({ dividerX = null, rightFrameX = 16034, rightFrameW = 204, gapSpacing = 0 } = {}) {
  // 真实稿面 mobile 时间组：grp/时间(free) > [img/时间背景(IMAGE), frame右, frame左] > text
  const text = { id: 't1', type: 'TEXT', parentId: 'fl', box: { x: 15787, y: 1278.5, w: 193, h: 37 },
    layout: { layoutSizingHorizontal: 'FILL', layoutSizingVertical: 'HUG', constraints: { vertical: 'TOP', horizontal: 'LEFT' }, layoutAlign: 'STRETCH' },
    text: { align: 'CENTER' } };
  const fl = { id: 'fl', type: 'FRAME', parentId: 'grp', box: { x: 15787, y: 1278.5, w: 193, h: 83 },
    layout: { layoutMode: 'VERTICAL', layoutSizingHorizontal: 'FIXED', layoutSizingVertical: 'HUG', constraints: { vertical: 'CENTER', horizontal: 'CENTER' } } };
  const fr = { id: 'fr', type: 'FRAME', parentId: 'grp', box: { x: rightFrameX, y: 1281, w: rightFrameW, h: 83 },
    layout: { layoutMode: 'VERTICAL', layoutSizingHorizontal: 'FIXED', layoutSizingVertical: 'HUG' } };
  const bg = { id: 'bg', type: 'RECTANGLE', parentId: 'grp', box: { x: 15633, y: 1261, w: 750, h: 109 },
    style: { fills: [{ type: 'IMAGE' }] }, layout: {} };
  const grp = { id: 'grp', type: 'FRAME', parentId: 'sec', box: { x: 15633, y: 1261, w: 750, h: 109 },
    layout: { constraints: { vertical: 'SCALE', horizontal: 'SCALE' } } };
  const sec = { id: 'sec', type: 'FRAME', parentId: null, box: { x: 15633, y: 431, w: 750, h: 1334 },
    layout: { layoutSizingHorizontal: 'FIXED', layoutSizingVertical: 'FIXED' } };
  const byId = new Map([text, fl, fr, bg, grp, sec].map((n) => [n.id, n]));
  return { text, fl, fr, bg, grp, sec, byId };
}

test('无分隔线扫描时包络占满可见条带（行为不变）', () => {
  const { text, byId } = makeStripTree();
  const c = invisibleContainerCeiling(text, byId, { dividerScan: () => null });
  assert.ok(c);
  assert.equal(c.maxWidth, 750);
});

test('烘焙分隔线收紧右界：上限止于分隔线减稿面间隙（真实稿面数值）', () => {
  const { text, byId } = makeStripTree();
  // 分隔线在 grp 内 x=371（图坐标）→ 页坐标 15633+371=16004；右帧左缘 16034 → 间隙 30
  const c = invisibleContainerCeiling(text, byId, { dividerScan: () => [{ x: 16004, width: 1, deviation: 100 }] });
  assert.ok(c);
  // 分隔线边距统一为 16 设计 px（2026-12-17 口径：稿面墨迹-线间距是短文本预留的视觉
  // 冗余，不是必须保留的内边距，否则外语零增长与 Lead 宽度裁定矛盾）
  // rightBound = 16004-16=15988；leftEdge 15633 → 包络宽 15988-15633=355
  assert.equal(c.envelope.right, 16004 - 16);
  assert.equal(c.maxWidth, (16004 - 16) - 15633);
  assert.ok(c.maxWidth < 750, '包络必须小于整条带宽度');
});

test('分隔线左侧元素不受右侧分隔线影响', () => {
  const { text, fr, byId } = makeStripTree();
  // 节点中心在分隔线右侧时，分隔线成为左界
  const c = invisibleContainerCeiling({ ...text, parentId: 'fr', box: { x: 16034, y: 1281, w: 204, h: 37 } }, byId,
    { dividerScan: () => [{ x: 16004, width: 1, deviation: 100 }] });
  assert.ok(c);
  // 节点中心 16136 > 16004 → leftBound = 16004+16=16020
  assert.equal(c.envelope.left, 16004 + 16);
});

test('小装饰图不参与分隔线扫描（宽度不足条带一半）', () => {
  const { text, byId, bg } = makeStripTree();
  // 把背景图缩成 274 宽装饰图——不到 grp 750 的一半 → 不扫描，包络保持 750
  bg.box.w = 274;
  let scanned = false;
  const c = invisibleContainerCeiling(text, byId, { dividerScan: () => { scanned = true; return [{ x: 16004, width: 1, deviation: 100 }]; } });
  assert.ok(c);
  assert.equal(scanned, false, '小图不应触发扫描');
  assert.equal(c.maxWidth, 750);
});
