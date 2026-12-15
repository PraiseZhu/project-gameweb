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

test('HUG 放下：上限 = 兄弟左缘减间距 与 grp 左缘 的包络（真实稿面数值）', () => {
  const { text, byId } = makeTree();
  const c = hugHorizontalCeiling(text, byId);
  assert.equal(c.fixedAncestor, 'grp');
  // rightEdge = min(1735+1900=3635, 2759-163=2596) = 2596；leftEdge = 1735
  assert.equal(c.maxWidth, 2596 - 1735);
  assert.equal(c.direction, 'both');
});

test('居中方向来自 HORIZONTAL 父的 primaryAxisAlignItems: CENTER', () => {
  const { text, byId } = makeTree();
  assert.equal(hugHorizontalCeiling(text, byId).direction, 'both');
  // MIN 对齐 → 向右长
  byId.get('hbox').layout.primaryAxisAlignItems = 'MIN';
  assert.equal(hugHorizontalCeiling(text, byId).direction, 'right');
});

test('碰撞边界收紧：兄弟更近时上限跟着小', () => {
  const { text, byId } = makeTree({ siblingX: 2500 });
  const c = hugHorizontalCeiling(text, byId);
  assert.equal(c.maxWidth, (2500 - 163) - 1735);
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
  assert.equal(c.maxWidth, 2596 - 2359.5);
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
