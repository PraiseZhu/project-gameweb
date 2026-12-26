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

import { isIdentityLinear, linearOf, LINEAR_IDENTITY_EPS } from '../rotation-geometry.mjs';

const FINITE = (v) => Number.isFinite(v);

function hasNodeRotation(n) {
  if (!n) return false;
  try {
    return !isIdentityLinear(linearOf(n));
  } catch {
    return true; // 非有限 rotation 或奇异 relativeTransform：fail-closed
  }
}

/** 判断节点自身或其祖先链是否带旋转（含 relativeTransform 非单位线性变换）。 */
export function isRotatedNode(node, byId) {
  if (hasNodeRotation(node)) return true;
  for (const aid of node?.ancestorIds ?? []) {
    if (hasNodeRotation(byId?.get(aid))) return true;
  }
  const seen = new Set();
  let cursor = node;
  while (cursor?.parentId && !seen.has(cursor.parentId)) {
    seen.add(cursor.parentId);
    const parent = byId?.get(cursor.parentId);
    if (!parent) break;
    if (hasNodeRotation(parent)) return true;
    cursor = parent;
  }
  return false;
}

/** 非文本装饰兄弟是否仅为恒等、180° 旋转或轴对齐翻转（[±1,0;0,±1]），保持 AABB 宽高不变且无斜向溢出。 */
function isAxisAlignedFlipOrIdentity(node) {
  if (!node) return false;
  try {
    const { a, b, c, d } = linearOf(node);
    return Math.abs(Math.abs(a) - 1) <= LINEAR_IDENTITY_EPS
      && Math.abs(b) <= LINEAR_IDENTITY_EPS
      && Math.abs(c) <= LINEAR_IDENTITY_EPS
      && Math.abs(Math.abs(d) - 1) <= LINEAR_IDENTITY_EPS;
  } catch {
    return false; // 非有限 rotation 或奇异 relativeTransform：fail-closed
  }
}

export function overlapsYBand(cand, target) {
  return FINITE(cand?.box?.y) && FINITE(cand?.box?.h) && FINITE(target?.box?.y) && FINITE(target?.box?.h)
    && cand.box.y < target.box.y + target.box.h - 1 && cand.box.y + cand.box.h > target.box.y + 1;
}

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
  if (Array.isArray(parent.children) && parent.children.length) {
    // children 可能是 id 数组（figma 原始）或节点数组（测试/加工后）——统一成节点
    return parent.children.map((c) => (typeof c === 'string' ? byId.get(c) : c)).filter(Boolean);
  }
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

/** 后代中是否存在文本（TEXT 或 role=copy）；带 seen 防环。 */
function hasTextDescendant(node, byId, seen = new Set()) {
  if (!node || seen.has(node.id)) return false;
  if (node.id != null) seen.add(node.id);
  for (const child of childrenOf(node, byId)) {
    if (!child || seen.has(child.id)) continue;
    if (child.type === 'TEXT' || child.role === 'copy') return true;
    if (hasTextDescendant(child, byId, seen)) return true;
  }
  return false;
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
export function isPushableHorizontalHugFrame(frame, byId) {
  if (frame?.type !== 'FRAME' || frame.role) return false;
  const layout = frame.layout ?? {};
  if (layout.layoutMode !== 'HORIZONTAL' || layout.layoutSizingHorizontal !== 'HUG') return false;
  if (layout.layoutWrap === 'WRAP') return false;
  const validBox = (box) => box && [box.x, box.y, box.w, box.h].every(FINITE) && box.w > 0 && box.h > 0;
  if (!validBox(frame.box)) return false;
  if (isRotatedNode(frame, byId) || hasVisibleAppearance(frame)) return false;
  const siblings = childrenOf(frame, byId);
  if (siblings.length < 2) return false;
  if (siblings.some((child) => child.layout?.layoutPositioning === 'ABSOLUTE')) return false;
  const textSiblings = siblings.filter((c) => c.type === 'TEXT' || c.role === 'copy');
  if (textSiblings.length !== 1) return false;
  const copy = textSiblings[0];
  if (!isHugNode(copy, 'w') || isRotatedNode(copy, byId)) return false;
  if (!validBox(copy.box)) return false;
  for (const child of siblings) {
    if (child.id === copy.id) continue;
    if (child.type === 'TEXT' || child.role === 'copy') return false;
    if (!FINITE(child.box?.w) || !FINITE(child.box?.h)) return false;
    if (!isAxisAlignedFlipOrIdentity(child)) return false;
    if ((child.ancestorIds ?? []).some((aid) => hasNodeRotation(byId?.get(aid)))) return false;
    if (hasTextDescendant(child, byId)) return false;
  }
  return true;
}

export function hugHorizontalCeiling(node, byId, { dividerScan = null } = {}) {
  if (isRotatedNode(node, byId)) return null;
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
  let pushableFrame = null;
  let pushableReserve = 0;
  const chain = [];
  for (;;) {
    const parent = byId.get(current.parentId);
    if (!parent?.box) break;
    chain.push(parent);
    const mode = modeOf(parent);
    if (mode === 'HORIZONTAL' && current === node && isPushableHorizontalHugFrame(parent, byId)) {
      const siblings = childrenOf(parent, byId);
      const spacing = layoutOf(parent).itemSpacing ?? 0;
      const otherSiblings = siblings.filter((s) => s.id !== node.id);
      pushableFrame = parent;
      pushableReserve = otherSiblings.reduce((sum, item) => sum + item.box.w, 0) + spacing * (siblings.length - 1);
    } else if (mode === 'HORIZONTAL') {
      const siblings = childrenOf(parent, byId);
      const idx = siblings.findIndex((s) => s.id === current.id);
      if (idx >= 0) {
        const spacing = layoutOf(parent).itemSpacing ?? 0;
        // 不可见兄弟不是边界（2026-12-17 Lead 裁定，pc 时间组）：纯定位 frame 没有
        // 填充/描边/效果，静态导出里内容长进它的盒区在视觉上没有碰撞——真正挡住
        // 墨迹的是可见内容（烘焙分隔线、有外观的卡片/按钮/文本行）。
        // 实证：时间组两张卡片 frame（2307-2596/2759-3063）不可见，cn 墨迹本来就
        // 在 frame 内居中，旧口径把卡片 frame 边缘当硬边界把上限压到 289，
        // Lead 复核稿面后定为「卡片中心 + 分隔线右界」。
        // 边界语义（2026-12-17 Lead 裁定细化）：可见兄弟本身、或不可见纯定位兄弟
        // 内部与本节点同一 y 带的可见内容（文本行/有外观元素）才是真实视觉障碍。
        // 时间组实证：卡片 frame 不可见，真正的障碍是邻卡同高度的标题文本（分隔线
        // 由 dividerScan 另一通道收口）。不同 y 带的内容（下方日期行）不构成横向障碍。
        const bandOfNode = (nd) => {
          const y0 = nd.box?.y ?? -Infinity;
          const y1 = y0 + (nd.box?.h ?? 0);
          return [y0, y1];
        };
        const overlapsBand = (cand, band) => {
          const cy0 = cand.box?.y, cy1 = (cand.box?.y ?? 0) + (cand.box?.h ?? 0);
          return FINITE(cy0) && FINITE(cand.box?.h) && cy0 < band[1] - 1 && cy1 > band[0] + 1;
        };
        const contentEdge = (sib, band, side) => {
          // 递归收集 sib 子树内与 band 重叠的可见/文本节点，取该侧最近边缘（设计 x）
          let best = null;
          const walk = (nd) => {
            const isBarrier = nd.type === 'TEXT' || hasVisibleAppearance(nd);
            if (isBarrier && overlapsBand(nd, band) && FINITE(nd.box?.x) && FINITE(nd.box?.w)) {
              const edge = side === 'right' ? nd.box.x : nd.box.x + nd.box.w;
              if (best == null || (side === 'right' ? edge < best : edge > best)) best = edge;
              // TEXT 是叶子无需深入；有外观容器内仍可能有更靠边的文本——继续扫
            }
            for (const child of childrenOf(nd, byId)) walk(child);
          };
          if (hasVisibleAppearance(sib) || sib.type === 'TEXT') {
            if (overlapsBand(sib, band)) return side === 'right' ? sib.box.x : sib.box.x + sib.box.w;
            return null;
          }
          for (const child of childrenOf(sib, byId)) walk(child);
          return best;
        };
        const band = bandOfNode(node);
        const MARGIN = 24; // 文本对文本的最小视觉间隙（设计 px）；itemSpacing 是 frame 级口径，用于此处过宽
        for (let i = idx + 1; i < siblings.length; i++) {
          if (!FINITE(siblings[i].box?.x)) break;
          const edge = contentEdge(siblings[i], band, 'right');
          if (edge != null) {
            const rightGap = Math.max(0, edge - (node.box.x + node.box.w));
            rightBound = Math.min(rightBound, edge - Math.min(MARGIN, rightGap));
            break;
          }
        }
        for (let i = idx - 1; i >= 0; i--) {
          if (!(FINITE(siblings[i].box?.x) && FINITE(siblings[i].box?.w))) break;
          const edge = contentEdge(siblings[i], band, 'left');
          if (edge != null) {
            const leftGap = Math.max(0, node.box.x - edge);
            leftBound = Math.max(leftBound, edge + Math.min(MARGIN, leftGap));
            break;
          }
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
  // 增长方向：pushableFrame 存在时按整帧的约束/对齐判定，否则沿用节点父链方向。
  const direction = (() => {
    if (pushableFrame) {
      const c = layoutOf(pushableFrame).constraints?.horizontal;
      if (c === 'CENTER' || c === 'SCALE') return 'both';
      if (c === 'RIGHT') return 'left';
      if (c === 'LEFT') return 'right';
      const a = layoutOf(pushableFrame).primaryAxisAlignItems;
      if (a === 'CENTER') return 'both';
      if (a === 'MAX') return 'left';
      const t = node.text?.align;
      if (t === 'CENTER') return 'both';
      if (t === 'RIGHT') return 'left';
    }
    return growthDirection(node, chain);
  })();
  // 可长上限（内容盒设计宽度）：
  // right：右边剩余 = fixedW - offsetInFixed - rightReserve
  // both（居中）：左右对称余地 = 2 × min(offsetInFixed - leftReserve, fixedW - offsetInFixed - nodeW - rightReserve) + nodeW
  //   简化且不猜：居中向两边长时可用总宽 = fixedW - leftReserve - rightReserve，再以节点中心不跑出边界约束
  // left：offsetInFixed + nodeW - leftReserve
  const nodeW = node.box.w;
  const nodeAbsRight = nodeAbsX + nodeW;
  // 烘焙分隔线（2026-12-16 Lead 审查补刀）：与 invisibleContainerCeiling 同型——
  // HUG 行此前完全绕开分隔线扫描，pc 时间组居中标题跨线压邻居（实测 en 两标题
  // ink 重叠 37px）。背景条带里的薄竖线是真实可见边界，增长上限必须止于分隔线。
  // 按钮（role === 'btn'）内的图标/礼盒装饰图（如 btn/赛季福利 内 222×187
  // img/奖品）不是多列背景条带，不参与列分隔线扫描。
  if (dividerScan && fixedAncestor.role !== 'btn') {
    const imageNodes = [fixedAncestor, ...[...byId.values()].filter((n) => n.parentId === fixedAncestor.id || (n.ancestorIds ?? []).includes(fixedAncestor.id))]
      .filter((n) => ((n.style?.fills ?? []).some((fill) => fill?.type === 'IMAGE') || n.sliceExport != null || n.role === 'img'))
      .filter((n) => Number.isFinite(n.box?.w) && Number.isFinite(fixedBox.w) && n.box.w >= fixedBox.w * 0.5)
      .filter((n) => overlapsYBand(n, node));
    const scan = imageNodes.flatMap((n) => dividerScan(n) ?? []);
    if (scan.length) {
      const nodeCx = pushableFrame
        ? pushableFrame.box.x + pushableFrame.box.w / 2
        : nodeAbsX + nodeW / 2;
      for (const divider of scan) {
        if (!Number.isFinite(divider?.x)) continue;
        const dx = divider.x;
        // 分隔线边距（2026-12-17 Lead 裁定后的工程口径）：cn 稿的墨迹-分隔线间距是为
        // 短文本预留的视觉冗余，不是必须保留的内边距——否则外语在任何口径下都零增长，
        // 与「宽度按卡片中心和卡片边界算」的裁定矛盾。取固定的最小视觉间隙 16 设计 px：
        // 小于稿面任何文本-分隔线间距的量级，肉眼不可辨，同时保证不压线。
        if (dx > nodeCx) rightBound = Math.min(rightBound, dx - 16);
        else if (dx < nodeCx) leftBound = Math.max(leftBound, dx + 16);
      }
    }
  }
  // 右向硬边界 = min(fixed 右缘, 兄弟最近左缘)；左向同理。
  const rightEdge = Math.min(fixedBox.x + fixedBox.w, rightBound);
  const leftEdge = Math.max(fixedBox.x, leftBound);
  // 增长方向语义：居中表示「可以向两边长」而非强制对称——静态导出没有 reflow，
  // 视觉居中由 box-grow 写 margin-left 时按中心钳制进包络来保持，允许非对称占用。
  let maxWidth;
  if (pushableFrame) {
    let availFrameW;
    if (direction === 'right') {
      availFrameW = Math.max(0, rightEdge - pushableFrame.box.x);
    } else if (direction === 'left') {
      availFrameW = Math.max(0, (pushableFrame.box.x + pushableFrame.box.w) - leftEdge);
    } else {
      const frameCenter = pushableFrame.box.x + pushableFrame.box.w / 2;
      availFrameW = 2 * Math.max(0, Math.min(frameCenter - leftEdge, rightEdge - frameCenter));
    }
    maxWidth = Math.max(0, availFrameW - pushableReserve);
  } else if (direction === 'right') {
    maxWidth = rightEdge - nodeAbsX;
  } else if (direction === 'left') {
    maxWidth = nodeAbsRight - leftEdge;
  } else {
    // 居中双向增长的对称钳制（2026-12-16 Lead 审查实证修复）：此前取整个包络宽
    // rightEdge-leftEdge，但 box-grow 的 margin 补偿是「绕原中心对称外扩」——节点
    // 不在包络正中时，全宽放行会让墨迹越过较近一侧边界压到邻居（实测 pc en 时间组：
    // center 2451.5 右余量仅 144.5，861 全宽放行后 ink 右缘 2882 越界 286px 压上
    // 右侧标题，两标题重叠 37px，而 measure 只查 ink.width ≤ limitW 不查位置）。
    // 正解：双向各至多长到 min(左余量, 右余量)，即 2×min(center-left, right-center)。
    const center = nodeAbsX + nodeW / 2;
    maxWidth = 2 * Math.max(0, Math.min(center - leftEdge, rightEdge - center));
  }
  return {
    maxWidth: Math.max(0, maxWidth),
    direction,
    fixedAncestor: fixedAncestor.id,
    reservations: { left: Math.max(0, nodeAbsX - leftEdge), right: Math.max(0, rightEdge - nodeAbsRight) },
    envelope: { left: leftEdge, right: rightEdge, center: nodeAbsX + nodeW / 2, nodeX: nodeAbsX, nodeW },
    evidence: `HUG ceiling: fixed=${fixedAncestor.id}(${fixedBox.w}w) offset=${offsetInFixed.toFixed(1)} dir=${direction} maxW=${Math.max(0, maxWidth).toFixed(1)}`,
    ...(pushableFrame ? { pushableFrameId: pushableFrame.id } : {}),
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
  if (isRotatedNode(node, byId)) return null;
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

/** 实例内 copy HUG 上限：左右边距已知（调用方按变体几何算好）的纯几何版本。 */
export function hugInstanceCeiling({ lm, rm, instanceW, scale = 1, align }) {
  if (![lm, rm, instanceW].every(FINITE) || instanceW <= 0) return null;
  const sm = scale > 0 ? scale : 1;
  const maxWidth = instanceW - (lm + rm) * sm;
  const direction = align === 'CENTER' ? 'both' : align === 'RIGHT' ? 'left' : 'right';
  return { maxWidth: Math.max(0, maxWidth), direction, scale: sm,
    evidence: `instance HUG: frameW=${instanceW} margins=(${(lm * sm).toFixed(1)},${(rm * sm).toFixed(1)}) scale=${sm.toFixed(4)} dir=${direction} maxW=${Math.max(0, maxWidth).toFixed(1)}` };
}

// ── 不可见 FIXED 容器放宽（2026-12-15 Lead 裁定，回 report oo5p5tsk）──
// FIXED 框只有在「本身不可见」（无可见 fill/stroke/effect/背景图，纯定位容器）时才
// 允许长。上限是最近的可见元素边界：可见兄弟、分隔线、所在可见背景的内沿，减去稿上
// 原间距。有可见外观的 FIXED 框行为不变。碰撞检测照旧，撞了继续走四步链。

/** 节点是否有可见外观（fill/stroke/自身 effect/背景图）。后代 effect 不算自身可见。 */
export function hasVisibleAppearance(node) {
  const style = node?.style ?? {};
  const fills = style.fills ?? node?.fills ?? [];
  const strokes = style.strokes ?? node?.strokes ?? [];
  const effects = style.effects ?? node?.effects ?? [];
  const visiblePaint = (list) => Array.isArray(list) && list.some((p) => p && p.visible !== false && (p.opacity == null || p.opacity > 0));
  if (visiblePaint(fills) || visiblePaint(strokes) || visiblePaint(effects)) return true;
  return false;
}

/**
 * FILL/FIXED 文本节点的「不可见容器链」可长上限（裁定收窄版）：
 * 文本自身或文本的直接 FIXED/FILL 父链都是不可见纯定位容器时，允许长；
 * 上限 = 最近的可见边界（可见祖先的内沿、可见兄弟的近缘减原间距）。
 * 与 HUG 模型同几何、边界来源不同：HUG 用 FIXED 祖先+全部兄弟，这里只用可见元素。
 */
export function invisibleContainerCeiling(node, byId, { dividerScan = null } = {}) {
  if (isRotatedNode(node, byId)) return null;
  if (!node?.box || !Number.isFinite(node.box.w)) return null;
  if (isHugNode(node, 'w')) return null; // HUG 行走 hugHorizontalCeiling
  // 条件：节点自身不可见（copy 文本一般无 fill 容器外观——文本颜色不算容器外观），
  // 且沿父链向上每层 FIXED/FILL 容器都不可见，直到遇到可见容器或 free 容器收口。
  let current = node;
  let rightBound = Infinity;
  let leftBound = -Infinity;
  let belowBound = Infinity;
  let aboveBound = -Infinity;
  let fixedBox = null;
  let fixedAncestor = null;
  const chain = [];
  for (;;) {
    const parent = byId.get(current.parentId);
    if (!parent?.box) return null;
    chain.push(parent);
    // 中间容器必须不可见：若某层父容器有可见外观，则该层即「可见背景条带内沿」，
    // 节点可长空间以它为边界且不再上穿。
    const parentVisible = hasVisibleAppearance(parent);
    const mode = modeOf(parent);
    if (mode === 'HORIZONTAL') {
      const siblings = childrenOf(parent, byId);
      const idx = siblings.findIndex((s) => s.id === current.id);
      if (idx >= 0) {
        const spacing = layoutOf(parent).itemSpacing ?? 0;
        for (let i = idx + 1; i < siblings.length; i++) {
          if (hasVisibleAppearance(siblings[i]) && Number.isFinite(siblings[i].box?.x)) { rightBound = Math.min(rightBound, siblings[i].box.x - spacing); break; }
          if (Number.isFinite(siblings[i].box?.x)) { rightBound = Math.min(rightBound, siblings[i].box.x - spacing); break; }
        }
        for (let i = idx - 1; i >= 0; i--) {
          if (Number.isFinite(siblings[i].box?.x) && Number.isFinite(siblings[i].box?.w)) { leftBound = Math.max(leftBound, siblings[i].box.x + siblings[i].box.w + spacing); break; }
        }
      }
    }
    if (mode === 'VERTICAL') {
      // 纵向同理（2026-12-16 补）：下方兄弟逐层预留——它们自身也可能长高，
      // 保守按稿面盒高+itemSpacing 全额预留，纵向包络只取到下方兄弟顶缘。
      const siblings = childrenOf(parent, byId);
      const idx = siblings.findIndex((s) => s.id === current.id);
      if (idx >= 0) {
        const spacing = layoutOf(parent).itemSpacing ?? 0;
        for (let i = idx + 1; i < siblings.length; i++) {
          if (Number.isFinite(siblings[i].box?.y)) { belowBound = Math.min(belowBound, siblings[i].box.y - spacing); break; }
        }
        for (let i = idx - 1; i >= 0; i--) {
          if (Number.isFinite(siblings[i].box?.y) && Number.isFinite(siblings[i].box?.h)) { aboveBound = Math.max(aboveBound, siblings[i].box.y + siblings[i].box.h + spacing); break; }
        }
      }
    }
    if (parentVisible || mode == null) {
      // 可见容器或 free 容器（grp/ 时间这类）收口：边界取其内沿
      fixedAncestor = parent;
      fixedBox = parent.box;
      break;
    }
    current = parent;
  }
  if (!fixedBox) return null;
  // 方向：文本 align（CENTER→both/LEFT→right）优先，其次父链对齐。
  const align = node.text?.align;
  const direction = align === 'CENTER' ? 'both' : align === 'RIGHT' ? 'left' : 'right';
  const nodeAbsX = node.box.x;
  const nodeW = node.box.w;
  // 烘焙分隔线（2026-12-16 Lead 裁定）：可见边界是背景图时，图内薄亮色/暗色竖条
  // 是真实可见元素——横向上限止于分隔线再减稿上原间距。原间距取稿面最近兄弟帧
  // 与分隔线的间隙（间隙<1 时视为紧贴、不再预留）。分隔线两侧各自成界。
  // 按钮（role === 'btn'）内的图标/礼盒装饰图（如 btn/赛季福利 内 222×187
  // img/奖品）不是多列背景条带，不参与列分隔线扫描。
  if (dividerScan && fixedAncestor && fixedAncestor.role !== 'btn') {
    // 分隔线寄宿在边界容器内的 IMAGE 填充节点上（如 img/时间背景 是 grp/时间 的子节点），
    // 不只在边界节点自身。逐个扫描含 IMAGE 填充的后代，合并所有分隔线。
    const imageNodes = [fixedAncestor, ...[...byId.values()].filter((n) => n.parentId === fixedAncestor.id || (n.ancestorIds ?? []).includes(fixedAncestor.id))]
      .filter((n) => ((n.style?.fills ?? []).some((fill) => fill?.type === 'IMAGE') || n.sliceExport != null || n.role === 'img'))
      .filter((n) => overlapsYBand(n, node));
    // 只有覆盖边界条带大幅面的背景图才构成分隔边界：小装饰图（按钮纹理、角标）
    // 的固有纹理不是文本的横向边界（实证误报：移动端日历弹窗内 274×75 按钮纹理）。
    const scan = imageNodes
      .filter((n) => Number.isFinite(n.box?.w) && Number.isFinite(fixedBox.w) && n.box.w >= fixedBox.w * 0.5)
      .flatMap((n) => dividerScan(n) ?? []);
    if (scan?.length) {
      const nodeCx = nodeAbsX + nodeW / 2;
      for (const divider of scan) {
        if (!Number.isFinite(divider?.x)) continue;
        const dx = divider.x;
        // 稿面原间距：同一 bound 内、跨在分隔线另一侧的最近兄弟帧边到分隔线的距离
        // 分隔线边距（2026-12-17 Lead 裁定后的工程口径）：cn 稿的墨迹-分隔线间距是为
        // 短文本预留的视觉冗余，不是必须保留的内边距——否则外语在任何口径下都零增长，
        // 与「宽度按卡片中心和卡片边界算」的裁定矛盾。取固定的最小视觉间隙 16 设计 px：
        // 小于稿面任何文本-分隔线间距的量级，肉眼不可辨，同时保证不压线。
        if (dx > nodeCx) rightBound = Math.min(rightBound, dx - 16);
        else if (dx < nodeCx) leftBound = Math.max(leftBound, dx + 16);
      }
    }
  }
  // 祖先显式 maxWidth/maxHeight 是硬上限（2026-12-17 弹窗实证）：「不可见 FIXED 放宽」
  // 的本意是尺寸留白的不可见容器，不代表设计师给的 layout.maxWidth 可以穿过——
  // 后者是稿面显式声明，语义恒为硬边界。订阅弹窗实证：copy 的直接父 Frame
  // maxWidth=2400，而 grp/弹窗 宽 3840；按 grp 放宽到 1.6× 后外语长句单行装下、
  // 墨迹超出设计内容区（视觉出弹窗）。取两者较小者。
  let declaredCapW = null;
  let declaredCapH = null;
  for (const entry of chain) {
    if (declaredCapW == null && Number.isFinite(entry.layout?.maxWidth)) declaredCapW = entry.layout.maxWidth;
    if (declaredCapH == null && Number.isFinite(entry.layout?.maxHeight)) declaredCapH = entry.layout.maxHeight;
    if (declaredCapW != null && declaredCapH != null) break;
  }
  const rightEdge = Math.min(fixedBox.x + fixedBox.w, rightBound);
  const leftEdge = Math.max(fixedBox.x, leftBound);
  let maxWidth;
  if (direction === 'right') maxWidth = rightEdge - nodeAbsX;
  else if (direction === 'left') maxWidth = nodeAbsX + nodeW - leftEdge;
  else maxWidth = rightEdge - leftEdge;
  if (declaredCapW != null && declaredCapW < maxWidth) maxWidth = declaredCapW;
  // 纵向包络：下缘取可见边界盒底内沿与下方兄弟顶缘的较小者；上缘对称。
  const nodeAbsY = node.box.y;
  const nodeH = node.box.h;
  const bottomEdge = Math.min(fixedBox.y + fixedBox.h, belowBound);
  const topEdge = Math.max(fixedBox.y, aboveBound);
  let maxHeightRaw = bottomEdge - nodeAbsY;
  if (declaredCapH != null && declaredCapH < maxHeightRaw) maxHeightRaw = declaredCapH;
  const maxHeight = Math.max(0, maxHeightRaw);
  return {
    maxWidth: Math.max(0, maxWidth),
    maxHeight,
    direction,
    fixedAncestor: fixedAncestor.id,
    envelope: { left: leftEdge, right: rightEdge, center: nodeAbsX + nodeW / 2, nodeX: nodeAbsX, nodeW },
    evidence: `invisible-fixed ceiling: bound=${fixedAncestor.id} dir=${direction} maxW=${Math.max(0, maxWidth).toFixed(1)} maxH=${maxHeight.toFixed(1)}`,
  };
}
