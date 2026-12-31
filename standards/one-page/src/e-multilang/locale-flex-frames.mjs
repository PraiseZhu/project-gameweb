// 弹窗内 auto-layout frame 的 flex 原生渲染（2026-12-17 Lead (c) 裁定）。
// 简中成品里这些「无角色普通 frame」编译时被压平——children 直接摊进 grp/grid 一层
// 叠放，外语译文 2-3 倍长时装不下（叠字、超弹窗）。外语页在 DOM 上把 children 包回
// <div class="flex-frame"> wrapper，用 CSS flex 原生语义排版：自然换行 + HUG 高度，
// 底缘钉在设计位置向上长。BOTTOM 锚定 margin 上移方案整体废除。
import { pageDomId } from './locale-variant-dom.mjs';
import { classifyTypographySlot, localeSelector, SLOT_KIND } from './locale-css-fit.mjs';
import { isPushableHorizontalHugFrame, isRotatedNode } from './locale-hug-fit.mjs';
import { scopeNodes } from '../inventory-walk.mjs';

const FINITE = (v) => Number.isFinite(v);

export function flexFrameClassName(frameId, end = null) {
  const clean = 'flex-frame-' + String(frameId).replace(/[^a-zA-Z0-9_-]/g, '_');
  return end ? 'flex-frame-' + String(end).replace(/[^a-zA-Z0-9_-]/g, '_') + '-' + String(frameId).replace(/[^a-zA-Z0-9_-]/g, '_') : clean;
}

const LAYOUT_MODES = new Set(['VERTICAL', 'HORIZONTAL']);

function isInsideInstance(node) {
  // 实例子节点 id 以 I 开头（I<实例>;<母版>）——实例内部已由变体注入/簇布局处理。
  return typeof node?.id === 'string' && node.id.startsWith('I');
}

/**
 * 收集弹窗内被编译压平的 auto-layout frame。
 * 命中条件（a-e 全满足）：
 *  (a) type=FRAME；(b) layout.layoutMode ∈ VERTICAL/HORIZONTAL；
 *  (c) ancestorIds 链上有 role='modal' 的节点；(d) 不在 INSTANCE 内部；
 *  (e) 自身无编译角色（node.role 为空——编译压平的普通 frame）。
 * @param {object} input { end, inventory, byId }
 * @returns 每个命中 frame 的检测记录（frameId/layout/box/grpBox/children/domIds）。
 */
export function collectModalFlexFrames({ end, inventory, byId }) {
  const nodes = byId instanceof Map ? [...byId.values()] : scopeNodes(inventory);
  const lookup = byId instanceof Map ? byId : new Map(nodes.map((node) => [node.id, node]));
  const out = [];
  for (const node of nodes) {
    if (node?.type !== 'FRAME') continue;
    if (!LAYOUT_MODES.has(node.layout?.layoutMode)) continue;
    if (isInsideInstance(node)) continue;
    if (node.role) continue;
    // (c) ancestorIds 链上有 role='modal'——ancestorIds 由近及远（父在前）。
    const ancestors = (node.ancestorIds ?? []).map((id) => lookup.get(id)).filter(Boolean);
    if (!ancestors.some((ancestor) => ancestor.role === 'modal')) continue;
    // grpBox：最近 role='grp' 或 'modal' 的祖先 box。ancestorIds 由远及近
    //（页框在前、直接父在后——实证 frame 12354 的链是 [页框, modal, grp]），
    // find 会命中 modal 而非 grp，margin 坐标系错位 0.88rem 致内容溢出。倒序取最近。
    const grpAncestor = [...ancestors].reverse().find((ancestor) => ancestor.role === 'grp' || ancestor.role === 'modal');
    if (!grpAncestor?.box) continue;
    // 直接 children（含实例子节点原始 id）。
    const directChildren = nodes.filter((item) => item.parentId === node.id);
    if (!directChildren.length) continue;
    const childDomIds = directChildren.map((child) => pageDomId(end, child));
    out.push({
      frameId: node.id,
      end,
      layoutMode: node.layout.layoutMode,
      layoutSizingHorizontal: node.layout.layoutSizingHorizontal ?? null,
      itemSpacing: node.layout.itemSpacing ?? 0,
      counterAxisAlignItems: node.layout.counterAxisAlignItems ?? null,
      primaryAxisAlignItems: node.layout.primaryAxisAlignItems ?? null,
      box: node.box,
      grpBox: grpAncestor.box,
      directChildIds: directChildren.map((child) => child.id),
      childDomIds,
      children: directChildren.map((child) => {
        const textAutoResize = child.text?.autoResize ?? child.text?.textAutoResize ?? null;
        const insideBtn = child.role === 'btn' || /^btn\//.test(child.name ?? '')
          || (child.ancestorIds ?? []).some((id) => {
            const ancestor = lookup.get(id);
            return ancestor && (ancestor.role === 'btn' || /^btn\//.test(ancestor.name ?? ''));
          });
        const singleLine = child.type === 'TEXT' || child.role === 'copy'
          ? Boolean(child.text?.singleLine === true || textAutoResize === 'WIDTH_AND_HEIGHT')
          : false;
        const descriptor = {
          id: child.id, domId: pageDomId(end, child), role: child.role ?? null,
          type: child.type, name: child.name ?? '', box: child.box ?? null,
          layoutSizingHorizontal: child.layout?.layoutSizingHorizontal ?? null,
          layoutSizingVertical: child.layout?.layoutSizingVertical ?? null,
          textAutoResize,
          rotated: isRotatedNode(child, lookup),
          insideBtn,
          singleLine,
          text: child.type === 'TEXT' || child.role === 'copy',
          btn: child.role === 'btn' || /^btn\//.test(child.name ?? ''),
        };
        descriptor.slotKind = classifyTypographySlot(descriptor);
        return descriptor;
      }),
    });
  }
  return out;
}

export function collectHorizontalHugFlexFrames({ end, byId, metaNodes, excludeFrameIds = new Set(), hiddenNodeKeys = new Set() }) {
  const nodes = byId instanceof Map ? [...byId.values()] : scopeNodes(byId);
  const lookup = byId instanceof Map ? byId : new Map(nodes.map((node) => [node.id, node]));
  const domIdByKey = new Map();
  const SUFFIX_RE = /-[a-z]+-[0-9a-f]{16}$/;
  for (const trace of metaNodes ?? []) {
    if (!trace?.end || !trace?.nodeId || !trace?.domId) continue;
    const key = trace.end + ':' + trace.nodeId;
    const prev = domIdByKey.get(key);
    // 面板/嵌套变体渲染的 DOM id 末尾带 -<role>-<16hex> 后缀；同 nodeId 的 plain 与 suffixed trace 并存时优先 suffixed。
    if (!prev || (!SUFFIX_RE.test(prev) && SUFFIX_RE.test(trace.domId))) {
      domIdByKey.set(key, trace.domId);
    }
  }
  const directionOf = (frame, copyChild) => {
    const c = frame.layout?.constraints?.horizontal;
    if (c === 'CENTER' || c === 'SCALE') return 'both';
    if (c === 'RIGHT') return 'left';
    if (c === 'LEFT') return 'right';
    const a = frame.layout?.primaryAxisAlignItems;
    if (a === 'CENTER') return 'both';
    if (a === 'MAX') return 'left';
    const t = copyChild?.text?.align;
    if (t === 'CENTER') return 'both';
    if (t === 'RIGHT') return 'left';
    return 'right';
  };
  const out = [];
  const validBox = (box) => box && [box.x, box.y, box.w, box.h].every(FINITE);
  for (const node of nodes) {
    if (!node || excludeFrameIds.has(node.id)) continue;
    if (hiddenNodeKeys.has(end + ':' + node.id)) continue;
    if ((node.ancestorIds ?? []).some((id) => hiddenNodeKeys.has(end + ':' + id))) continue;
    if (!isPushableHorizontalHugFrame(node, lookup)) continue;
    const directChildren = nodes.filter((item) => item.parentId === node.id)
      .sort((a, b) => (FINITE(a.box?.x) ? a.box.x : 0) - (FINITE(b.box?.x) ? b.box.x : 0));
    if (directChildren.length < 2) continue;
    const childDomIds = [];
    let missing = false;
    for (const child of directChildren) {
      const domId = domIdByKey.get(end + ':' + child.id);
      if (!domId || hiddenNodeKeys.has(end + ':' + child.id)) { missing = true; break; }
      childDomIds.push(domId);
    }
    if (missing) continue;
    const reversed = [...(node.ancestorIds ?? [])].reverse().map((id) => lookup.get(id));
    let grpAncestor = reversed.find((ancestor) => ancestor && validBox(ancestor.box)
      && (ancestor.type === 'COMPONENT' || (ancestor.role && ancestor.type !== 'COMPONENT_SET'))) ?? null;
    if (!grpAncestor) {
      const parent = lookup.get(node.parentId);
      if (parent && validBox(parent.box)) grpAncestor = parent;
    }
    if (!grpAncestor?.box) continue;
    const copyChild = directChildren.find((c) => c.type === 'TEXT' || c.role === 'copy');
    out.push({
      kind: 'horizontal-hug-row',
      className: flexFrameClassName(node.id, end),
      frameId: node.id,
      end,
      layoutMode: node.layout.layoutMode,
      layoutSizingHorizontal: node.layout.layoutSizingHorizontal ?? null,
      itemSpacing: node.layout.itemSpacing ?? 0,
      counterAxisAlignItems: node.layout.counterAxisAlignItems ?? null,
      primaryAxisAlignItems: node.layout.primaryAxisAlignItems ?? null,
      direction: directionOf(node, copyChild),
      box: node.box,
      grpBox: grpAncestor.box,
      directChildIds: directChildren.map((child) => child.id),
      childDomIds,
      children: directChildren.map((child, index) => ({
        id: child.id, domId: childDomIds[index], role: child.role ?? null,
        type: child.type, name: child.name ?? '', box: child.box ?? null,
        layoutSizingHorizontal: child.layout?.layoutSizingHorizontal ?? null,
        text: child.type === 'TEXT' || child.role === 'copy',
        btn: child.role === 'btn' || /^btn\//.test(child.name ?? ''),
      })),
    });
  }
  return out;
}

const rem = (designPx) => (designPx / 200).toFixed(6).replace(/0+$/, '').replace(/\.$/, '.0') + 'rem';


/**
 * 对一个 flex frame 生成外语页 CSS 规则（locale.rules 直接收录）。
 * wrapper：flex 列排、钉设计位、margin-bottom 负值把底缘钉在设计稿底缘（HUG 向上长）。
 * justify-self 统一 start + 稿面 margin-left（FIXME 裁定：frame 有固定稿面位置，
 * 不需要重居中；counterAxisAlignItems=CENTER 只影响 children 的 align-self）。
 * children：清零绝对定位 margin，文本 child 换行+HUG，btn child 只清零 margin。
 */
export function flexFrameRules(tag, frame, { hardSingleDomIds = null } = {}) {
  const rules = [];
  const { box, grpBox } = frame;
  if (frame.kind === 'horizontal-hug-row') {
    const cls = frame.className ?? flexFrameClassName(frame.frameId, frame.end);
    const children = frame.children ?? [];
    const hasTextChild = children.some((child) => child.text);
    const hasDecoChild = children.some((child) => !child.text);
    const verticalCenters = children
      .map((child) => (Number.isFinite(child.box?.y) && Number.isFinite(child.box?.h) ? child.box.y + child.box.h / 2 : null))
      .filter((value) => value != null);
    const boxesAligned = verticalCenters.length < 2
      ? true
      : (Math.max(...verticalCenters) - Math.min(...verticalCenters)) <= 2;
    const explicitMinMax = frame.counterAxisAlignItems === 'MIN' || frame.counterAxisAlignItems === 'MAX';
    // 装饰标题组（左右装饰兄弟 + 文本）：稿面未显式 MIN/MAX 且几何中心本就齐平时，
    // 默认垂直居中，避免装饰与标题错位。
    const defaultCenter = hasTextChild && hasDecoChild && !explicitMinMax && boxesAligned;
    const alignItems = frame.counterAxisAlignItems === 'CENTER' || defaultCenter ? 'center'
      : frame.counterAxisAlignItems === 'MAX' ? 'flex-end' : 'flex-start';
    const wrapper = [
      'display:flex',
      'flex-direction:row',
      'align-items:' + alignItems,
      'gap:' + rem(frame.itemSpacing ?? 0),
      'grid-area:1/1',
      'align-self:start',
      'margin-top:' + rem(box.y - grpBox.y),
      'width:max-content',
      'max-width:100%',
    ];
    if (frame.direction === 'both') {
      const frameCenter = box.x + box.w / 2;
      const grpCenter = grpBox.x + grpBox.w / 2;
      if (Math.abs(frameCenter - grpCenter) <= 2) {
        wrapper.push('justify-self:center', 'justify-content:center', 'margin-left:0');
      } else {
        wrapper.push('justify-self:start', 'margin-left:' + rem(frameCenter - grpBox.x), 'transform:translateX(-50%)');
      }
    } else if (frame.direction === 'left') {
      wrapper.push('justify-self:end',
        'margin-right:' + rem((grpBox.x + grpBox.w) - (box.x + box.w)), 'margin-left:0');
    } else {
      wrapper.push('justify-self:start', 'margin-left:' + rem(box.x - grpBox.x));
    }
    rules.push('html:lang(' + tag + ') .flex-frame.' + cls + '{' + wrapper.join(';') + '}');
    for (const child of frame.children ?? []) {
      const parts = ['margin-left:0', 'margin-top:0', 'margin-bottom:0', 'grid-area:auto'];
      if (child.text) {
        parts.push('flex:0 1 auto', 'min-width:var(--width)', 'width:max-content', 'min-height:var(--height)', 'height:auto');
        if (Number.isFinite(frame.maxCopyWidth) && frame.maxCopyWidth > 0) {
          parts.push('max-width:' + rem(frame.maxCopyWidth));
        }
      } else {
        parts.push('flex:0 0 auto');
      }
      rules.push(localeSelector(tag, child.domId) + '{' + parts.join(';') + '}');
    }
    return rules;
  }
  const cls = flexFrameClassName(frame.frameId);
  // HUG frame 不冻结稿宽（2026-12-18 kr 手机端预约弹窗实证）：稿上 HUG 宽度是
  // Figma 字体下的内容宽快照，浏览器字体度量天然偏差几个像素——冻结稿宽 +
  // FILL 子文本 flex 收缩 = 原文也强制换行折行重叠（稿上明明是单行）。
  // width:auto + max-width:100% 让行按内容自然宽（与 Figma HUG 语义一致），
  // 容器剩余空间仍是硬顶。FIXED frame 照旧冻结（宽度是稿面事实不是快照）。
  const hugHorizontal = frame.layoutSizingHorizontal === 'HUG';
  const wrapper = [
    'display:flex',
    'flex-direction:' + (frame.layoutMode === 'HORIZONTAL' ? 'row' : 'column'),
    'gap:' + rem(frame.itemSpacing ?? 0),
    'grid-area:1/1',
    'align-self:start',
    'justify-self:start',
    hugHorizontal ? 'width:auto' : 'width:' + rem(box.w),
    'max-width:100%',
    'margin-left:' + rem(box.x - grpBox.x),
    '--flex-margin-top:' + rem(box.y - grpBox.y) + ';margin-top:var(--flex-margin-top)',
  ];
  rules.push('html:lang(' + tag + ') .flex-frame.' + cls + '{' + wrapper.join(';') + '}');
  const centerChildren = frame.counterAxisAlignItems === 'CENTER';
  for (const child of frame.children ?? []) {
    const parts = ['margin-left:0', 'margin-top:0', 'margin-bottom:0',
      'align-self:' + (centerChildren ? 'center' : 'stretch')];
    if (child.text) {
      const hardSingle = hardSingleDomIds?.has?.(child.domId)
        || classifyTypographySlot(child) === SLOT_KIND.HARD_SINGLE_LINE;
      if (hardSingle) parts.push('white-space:nowrap');
      else parts.push('white-space:pre-wrap', 'height:auto');
      // 文本宽按 layoutSizingHorizontal 分三档（2026-12-17 预约弹窗实证）：
      // FIXED 按稿文本宽写死；FILL 填满容器（flex:1 让兄弟固定元素先占位）；
      // HUG 不设宽度——内容自然宽、上限容器剩余空间（width:100% 会把 HORIZONTAL
      // 行内的兄弟元素（勾选框等）挤出版心，实证 copy 1121px 设计宽压爆 1121px
      // 行框致勾选框遮挡）。HUG 用 max-width:100% 即可，flex 收缩天然兜底。
      if (child.layoutSizingHorizontal === 'FIXED' && Number.isFinite(child.box?.w)) {
        parts.push('width:' + rem(child.box.w));
      } else if (child.layoutSizingHorizontal === 'FILL') {
        // 基础样式的 width:var(--width) 冻结稿宽，与 flex 拉伸冲突——必须显式 width:auto
        //（mobile 实证：kr 长行 457px 超出 364px 容器溢出屏幕）。
        parts.push('width:auto', 'flex:1 1 auto', 'min-width:0');
      } else {
        parts.push('width:auto', 'max-width:100%', 'flex:0 1 auto', 'min-width:0');
      }
    }
    // btn child（GROUP）：保持原 --width/--height 不变（FIXED），只清零 margin（上行已含）。
    rules.push(localeSelector(tag, child.domId) + '{' + parts.join(';') + '}');
  }
  return rules;
}
