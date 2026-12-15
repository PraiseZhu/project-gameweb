// HUG 语义适配（2026-12-15 Lead 裁定批准 A）：稿上 layoutSizingHorizontal/Vertical 为
// HUG 的文本节点，宽高本来就是「内容多宽框多宽」——简中快照尺寸只是简中内容的投影，
// 不是设计上限。外文变长时节点按稿面语义长大，上限是最近 FIXED 祖先边界减去相邻
// 元素占位；增长方向按父 auto-layout 对齐与实例 constraints（居中向两边、左对齐向右）。
// 只改外语页：简中布局、像素门、C3 语义不动；FIXED 节点行为完全不变。
//
// 碰撞检测：节点长完不能盖住相邻元素、不能超出 FIXED 祖先或视口。实现上用
// 设计稿绝对几何做确定性推演（不是浏览器运行时重排）：同一 auto-layout 父内
// 排在本节点后面的兄弟整体是右向占位，排前面的是左向占位——静态导出没有 Figma
// 的 reflow，兄弟不挪位，按原位计入是最保守且不猜的口径。

const FINITE = (v) => Number.isFinite(v);

function layoutOf(node) {
  return node?.layout ?? {};
}

function sizing(node, axis) {
  return layoutOf(node)[axis === 'w' ? 'layoutSizingHorizontal' : 'layoutSizingVertical'];
}

function modeOf(node) {
  return layoutOf(node).layoutMode ?? null;
}

function childrenOf(parent, byId) {
  if (!parent) return [];
  if (Array.isArray(parent.children) && parent.children.length) return parent.children;
  return [...byId.values()].filter((n) => n.parentId === parent.id);
}

/**
 * 判断节点在指定轴上是否按 HUG 语义可长。
 * HUG = hug-contents；FILL/FIXED 不可长。非 auto-layout 父内的 HUG 节点
 * 仍可长（自由容器里 hug 文本同样是内容驱动宽度）。
 */
export function isHugNode(node, axis) {
  return sizing(node, axis) === 'HUG';
}

/**
 * 计算 HUG 节点沿水平方向的可长上限与增长方向。
 * @param node 文本节点（含 box、parentId）
 * @param byId 扁平节点表
 * @returns {null | {
 *   maxWidth:number, direction:'left'|'right'|'both',
 *   fixedAncestor:string, reservations:{left:number,right:number},
 *   evidence:string
 * }}
 *  maxWidth：节点内容盒最多可长到的设计宽度（不是盒子最终宽，是上限）
 */
export function hugHorizontalCeiling(node, byId) {
  if (!node?.box || !FINITE(node.box.w) || !FINITE(node.box.x)) return null;
  if (!isHugNode(node, 'w')) return null;
  // 向上走祖先链：收集 auto-layout 父内的兄弟占位；在最近的宽度 FIXED（或自由容器
  // grp/ 这类 sizing 为空但 box 有限的祖先——静态导出里它们就是固定几何）处收口。
  let current = node;
  // 逐节点最近边界：静态导出里兄弟不挪位，排在本链节点后面的最近兄弟的左缘
  // （减 itemSpacing）就是右向硬边界；汇总宽度模型会错放碰撞。
  let rightBound = Infinity;   // 相对 fixed 坐标系的 x 上限（内容右缘不得越过）
  let leftBound = -Infinity;   // x 下限（内容左缘不得越过）
  let fixedAncestor = null;
  let fixedBox = null;
  const chain = [];
  for (;;) {
    const parent = byId.get(current.parentId);
    if (!parent?.box) break;
    chain.push(parent);
    const mode = modeOf(parent);
    if (mode === 'HORIZONTAL') {
      const siblings = childrenOf(parent, byId);
      const idx = siblings.findIndex((s) => s.id === current.id);
      if (idx >= 0) {
        const spacing = layoutOf(parent).itemSpacing ?? 0;
        for (let i = idx + 1; i < siblings.length; i++) {
          if (FINITE(siblings[i].box?.x)) { rightBound = Math.min(rightBound, siblings[i].box.x - spacing); break; }
        }
        for (let i = idx - 1; i >= 0; i--) {
          if (FINITE(siblings[i].box?.x) && FINITE(siblings[i].box?.w)) { leftBound = Math.max(leftBound, siblings[i].box.x + siblings[i].box.w + spacing); break; }
        }
      }
    }
    const hSizing = sizing(parent, 'w');
    if (hSizing === 'FIXED' || (hSizing == null && FINITE(parent.box.w) && mode == null)) {
      fixedAncestor = parent;
      fixedBox = parent.box;
      break;
    }
    current = parent;
  }
  if (!fixedBox) return null;
  // 本链节点相对 FIXED 祖先的绝对偏移（设计坐标，祖先链无缩放时成立；
  // 实例缩放场景由调用方按 uniformScaleFactor 另行折算——本模块只出稿面几何）。
  const nodeAbsX = absoluteX(node, byId, fixedAncestor.id);
  const fixedAbsX = fixedBox.x;
  if (nodeAbsX == null) return null;
  const offsetInFixed = nodeAbsX - fixedAbsX;
  // 增长方向：自由容器内用节点自身 constraints.horizontal；auto-layout 父内
  // 用父链最近一层的对齐（counterAxis 是垂直向，水平向看 HORIZONTAL 父的
  // primaryAxis 或 VERTICAL 父的 counterAxis）。
  const direction = growthDirection(node, chain);
  // 可长上限（内容盒设计宽度）：
  // right：右边剩余 = fixedW - offsetInFixed - rightReserve
  // both（居中）：左右对称余地 = 2 × min(offsetInFixed - leftReserve, fixedW - offsetInFixed - nodeW - rightReserve) + nodeW
  //   简化且不猜：居中向两边长时可用总宽 = fixedW - leftReserve - rightReserve，再以节点中心不跑出边界约束
  // left：offsetInFixed + nodeW - leftReserve
  const nodeW = node.box.w;
  const nodeAbsRight = nodeAbsX + nodeW;
  // 右向硬边界 = min(fixed 右缘, 兄弟最近左缘)；左向同理。
  const rightEdge = Math.min(fixedBox.x + fixedBox.w, rightBound);
  const leftEdge = Math.max(fixedBox.x, leftBound);
  // 增长方向语义：居中表示「可以向两边长」而非强制对称——静态导出没有 reflow，
  // 视觉居中由 box-grow 写 margin-left 时按中心钳制进包络来保持，允许非对称占用。
  let maxWidth;
  if (direction === 'right') {
    maxWidth = rightEdge - nodeAbsX;
  } else if (direction === 'left') {
    maxWidth = nodeAbsRight - leftEdge;
  } else {
    maxWidth = rightEdge - leftEdge;
  }
  return {
    maxWidth: Math.max(0, maxWidth),
    direction,
    fixedAncestor: fixedAncestor.id,
    reservations: { left: Math.max(0, nodeAbsX - leftEdge), right: Math.max(0, rightEdge - nodeAbsRight) },
    envelope: { left: leftEdge, right: rightEdge, center: nodeAbsX + nodeW / 2, nodeX: nodeAbsX, nodeW },
    evidence: `HUG ceiling: fixed=${fixedAncestor.id}(${fixedBox.w}w) offset=${offsetInFixed.toFixed(1)} dir=${direction} maxW=${Math.max(0, maxWidth).toFixed(1)}`,
  };
}

function absoluteX(node, byId, stopId) {
  // 节点在 stopId 坐标系内的 x：设计稿嵌套 frame 的 x 都是相对父级的，
  // 但 inventory 的 box 多为绝对/页面坐标（实测 pc 值与 pageBox 一致），
  // 因此直接用 box.x 之差；若 box 证据不足返回 null。
  if (!FINITE(node.box?.x)) return null;
  return node.box.x;
}

function growthDirection(node, chain) {
  // 1) 自由容器（无 layoutMode 的 grp/ frame）内的节点：用自身 constraints.horizontal
  const parent = chain[0];
  if (parent && modeOf(parent) == null) {
    const c = layoutOf(node).constraints?.horizontal;
    if (c === 'CENTER' || c === 'SCALE') return 'both';
    if (c === 'RIGHT') return 'left';
    return 'right';
  }
  // 2) auto-layout 父内：找链上最近的 HORIZONTAL 父看 primaryAxisAlignItems，
  //    否则看直接父（VERTICAL）的 counterAxisAlignItems。
  const horizontalParent = chain.find((p) => modeOf(p) === 'HORIZONTAL');
  if (horizontalParent) {
    const align = layoutOf(horizontalParent).primaryAxisAlignItems;
    if (align === 'CENTER') return 'both';
    if (align === 'MAX') return 'left';
    return 'right';
  }
  const direct = chain[0];
  if (direct) {
    const align = layoutOf(direct).counterAxisAlignItems;
    if (align === 'CENTER') return 'both';
    if (align === 'MAX') return 'left';
  }
  return 'right';
}

/**
 * HUG 高度上限：最近 FIXED 高祖先边界减纵向占位。垂直 HUG 文本折行长高是常态，
 * 纵向占位按 VERTICAL 父内后排兄弟同理计算。多数场景高度余量远大于宽度，
 * 简化：只算 right-bottom 方向（TOP 锚定向下长）；非 TOP 锚定返回 null 保守。
 */
export function hugVerticalCeiling(node, byId) {
  if (!node?.box || !FINITE(node.box.h) || !FINITE(node.box.y)) return null;
  if (!isHugNode(node, 'h')) return null;
  let current = node;
  let belowReserve = 0;
  let fixedBox = null;
  let fixedAncestor = null;
  for (;;) {
    const parent = byId.get(current.parentId);
    if (!parent?.box) break;
    const mode = modeOf(parent);
    if (mode === 'VERTICAL') {
      const siblings = childrenOf(parent, byId);
      const idx = siblings.findIndex((s) => s.id === current.id);
      if (idx >= 0) {
        const spacing = layoutOf(parent).itemSpacing ?? 0;
        for (let i = idx + 1; i < siblings.length; i++) {
          if (FINITE(siblings[i].box?.h)) belowReserve += siblings[i].box.h + (i > idx + 1 ? spacing : 0);
        }
      }
    }
    const vSizing = sizing(parent, 'h');
    if (vSizing === 'FIXED' || (vSizing == null && FINITE(parent.box.h) && mode == null)) {
      fixedAncestor = parent;
      fixedBox = parent.box;
      break;
    }
    current = parent;
  }
  if (!fixedBox) return null;
  const c = layoutOf(node).constraints?.vertical;
  if (c && c !== 'TOP' && c !== 'SCALE') return null;
  const offsetY = node.box.y - fixedBox.y;
  return {
    maxHeight: Math.max(0, fixedBox.h - offsetY - belowReserve),
    fixedAncestor: fixedAncestor.id,
    reservations: { below: belowReserve },
  };
}
