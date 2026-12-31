import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isEndQuadrant, tightHorizontalGroup } from './rail-groups.mjs';
import { selectedIndicator, viewportRail } from './viewport-layout.mjs';
import { readRgba } from './foreground-bitmap.mjs';
import { bitmapToDesign, bottomAnchorCandidate, bottomAnchorHits, canSplitForeground, designScale, foregroundAnchor, groupSideFixes, heroKvCover, opaquePixelBox, pieceArtOffset, pieceGridStable, planScreenLayers, sameAnchor, sideFix, sideGroupFixUnitCss, sideGroupTopCss, splitTransparentIslands, stageMetrics } from './foreground-layout.mjs';
import { proveStateHosts } from './state-hosts.mjs';
import { scopeNodes } from './inventory-walk.mjs';
import { parseDataPath } from '../../figma-naming/tool/src/onepage/paths.mjs';
import { requireAssets } from './assets-manifest.mjs';
import { hasVisibleHotStroke } from './handoff-check.mjs';
import { sha256Hex } from './canonical.mjs';
import { pageFiles } from './c-page-check.mjs';
import { isTestUrl, languageLinkKey, socialGroupKeyOf, obligationMemberRefs } from './obligations.mjs';
import { normalizePanelBinding } from './data-contract.mjs';
import { langTagOf } from '../../figma-naming/tool/src/onepage/language-selfnames.mjs';
import { tabChangeMotion } from './motion-auto.mjs';
import { runtime } from './c-page-runtime.mjs';
import { authoredDisabledArrow, c2NodeView } from './c2-contract.mjs';
import { variantPropertyName, variantPropertyPairs, variantPropertyRaw } from '../../figma-naming/tool/src/lang-axis.mjs';
import { isTabExpandedInstance, rejectStructuralOverride, tabInstanceVariantValues } from './variant-overrides.mjs';
import { inspectFontBytes } from './font-identity.mjs';
import { resolveFontInstance, variationSettingsOf, postscriptAliasesForResource, familyAliasesForResource } from './font-instance.mjs';
import { missingGlyphs } from './cmap.mjs';
import { buildGeometryIndex, geometryKey, instanceTextWorld, invertAffine, isIdentityLinear, multiplyAffine, resolveLocalSize } from './rotation-geometry.mjs';

export { rejectStructuralOverride } from './variant-overrides.mjs';

const escape = (value) => String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const attr = (name, value) => value == null ? '' : ' ' + name + '="' + escape(value) + '"';
const ref = (node) => JSON.stringify([node?.scope, node?.id]);
// 五码 → 页面语言 tag 的唯一真源：language-selfnames.mjs 共享双向映射
const langTag = langTagOf;

const cssNumber = (value) => {
  const rounded = Number(value.toFixed(9));
  return Object.is(rounded, -0) ? '0' : String(rounded);
};

function rotationDeclarations(rotation, size) {
  if (!rotation) return '';
  const linear = rotation.linear;
  const transform = isIdentityLinear(linear) ? 'transform:none;transform-origin:0 0;'
    : 'transform-origin:0 0;transform:matrix(' + [linear.a, linear.b, linear.c, linear.d].map(cssNumber).join(', ') + ', 0, 0);';
  return 'position:absolute;' + size('left', rotation.offset.x) + size('top', rotation.offset.y)
    + 'right:auto;bottom:auto;margin:0;justify-self:start;align-self:start;'
    + size('width', rotation.size.w) + size('height', rotation.size.h) + transform;
}


function variantValues(variant) {
  return new Map([...variantPropertyPairs(variant.name).map(({key,value}) => [key,value]),
    ...Object.entries(variant.componentProperties ?? {}).map(([key,value]) => [variantPropertyName(key), String(variantPropertyRaw(value))])]);
}

function variantPlan(inventory, node, property, wanted, end) {
  const matches = inventory.relations.filter((relation) => relation.status === 'determined' && relation.kind === 'instance-uses-variant' && ref(relation.from) === ref(node));
  const set = (inventory.attachments?.componentSets ?? []).find((item) => item.id === matches[0]?.to.componentSetId);
  const initial = set?.variants.find((variant) => variant.id === matches[0].to.id);
  const context = end + ' / ' + node.id + ' / ' + (property ?? 'on/off');
  requireAssets(matches.length === 1 && initial, '缺可核验组件集与实例变体：' + context);
  const axes = Object.entries(set.componentPropertyDefinitions ?? {}).filter(([,definition]) => definition.type === 'VARIANT');
  const values = variantValues(initial);
  const axis = axes.filter(([key,definition]) => property ? variantPropertyName(key) === variantPropertyName(property)
    : definition.variantOptions?.length === 2 && wanted.every((value) => definition.variantOptions.includes(value)));
  const fallback = !axis.length && axes.length === 1 && axes[0][1].variantOptions?.length > 1 ? axes : axis;
  requireAssets(fallback.length === 1, '组件状态轴缺失或不唯一：' + context);
  const [axisKey, axisDefinition] = fallback[0];
  const propertyName = variantPropertyName(axisKey);
  const mapped = new Map();
  const rawOf = (value) => axisDefinition.variantOptions?.includes(value) ? value
    : axisDefinition.variantOptions?.find((option) => normalizeVariantName(option) === value);
  // issue #236 决办：toggle-state 是来回切换，同一轴上的所有状态都要画出来才能循环。
  // 不能只画初始态与点亮态——勾选框点回 normal 需要那一面也存在。
  const faceValues = [...new Set([...wanted, values.get(propertyName), ...(axisDefinition.variantOptions ?? [])])];
  const pairs = faceValues.map((value) => [value, rawOf(value)]);
  const seen = new Set();
  for (const [face, value] of pairs) {
    if (seen.has(face)) continue;
    seen.add(face);
    requireAssets(typeof value === 'string' && axisDefinition.variantOptions?.includes(value), '组件状态不在声明集合：' + context);
    const candidates = set.variants.filter((variant) => {
      const properties = variantValues(variant);
      return properties.get(propertyName) === value && axes.every(([other]) => variantPropertyName(other) === propertyName
        || properties.has(variantPropertyName(other)) && properties.get(variantPropertyName(other)) === values.get(variantPropertyName(other)));
    });
    requireAssets(candidates.length === 1, '组件对应变体缺失或歧义：' + context + ' / ' + value);
    mapped.set(face, candidates[0]);
  }
  return { initial: values.get(propertyName), variants: mapped };
}

function paintAlpha(color, opacity) {
  const base = Number.isFinite(color?.a) ? color.a : 1;
  return Math.max(0, Math.min(1, base * (Number.isFinite(opacity) ? opacity : 1)));
}

function rgb(color, opacity) {
  if (![color?.r, color?.g, color?.b].every(Number.isFinite)) return null;
  return 'rgba(' + [color.r, color.g, color.b].map((value) => Math.round(Math.max(0, Math.min(1, value)) * 255)).join(',')
    + ',' + Number(paintAlpha(color, opacity).toFixed(4)) + ')';
}

export function fontWeightDescriptor(weight, axis) {
  return Number.isFinite(axis?.min) && Number.isFinite(axis?.max)
    && axis.min >= 1 && axis.min < axis.max && axis.max <= 1000
    && weight >= axis.min && weight <= axis.max ? axis.min + ' ' + axis.max : String(weight);
}

function vectorGradientId(node, suffix = '') {
  return 'vg-' + String(node.id).replace(/[^A-Za-z0-9_-]/g, '_') + (suffix ? '-' + suffix : '');
}

// Figma 渐变填充 → SVG 渐变定义。只支持线性（GRADIENT_LINEAR）与径向（GRADIENT_RADIAL）
// 纯色 stops；角度/菱形渐变、图片填充、混合模式等返回 null，由调用方按「不可渲染填充」
// 显式失败，不静默丢弃（issue #231 决办 A）。
function vectorGradientDef(node, fill, transform = null, suffix = '') {
  const handles = fill.gradientHandlePositions ?? [];
  const stops = fill.gradientStops ?? [];
  if (!['GRADIENT_LINEAR', 'GRADIENT_RADIAL'].includes(fill.type) || handles.length < 2 || stops.length < 2) return null;
  if (stops.some((stop) => !stop?.color || !Number.isFinite(stop.position))) return null;
  const opacity = Number.isFinite(fill.opacity) ? fill.opacity : 1;
  const stopMarkup = stops.map((stop) => {
    // alpha 只乘一次：stop.a × fill.opacity（rgb() 内部已乘 stop.a）。
    const color = rgb(stop.color, opacity);
    if (!color) return null;
    return '<stop offset="' + Math.max(0, Math.min(1, stop.position)) + '" stop-color="' + color + '"/>';
  });
  if (stopMarkup.some((stop) => !stop)) return null;
  const [start, end] = handles;
  let attrs;
  if (transform) {
    // 变换矢量：objectBoundingBox 以变换后包围盒为准会失真，改用 userSpaceOnUse
    // （本地单位 = 归一化手柄 × 本地尺寸）并施加同一变换矩阵，使渐变随路径同步变换。
    const { w: lw = 1, h: lh = 1 } = node.localSize ?? {};
    attrs = ' gradientUnits="userSpaceOnUse"' + attr('gradientTransform', transform)
      + (fill.type === 'GRADIENT_LINEAR'
        ? attr('x1', start.x * lw) + attr('y1', start.y * lh) + attr('x2', end.x * lw) + attr('y2', end.y * lh)
        : attr('cx', start.x * lw) + attr('cy', start.y * lh) + attr('r', Math.hypot(end.x - start.x, end.y - start.y) * Math.max(lw, lh)));
  } else {
    attrs = fill.type === 'GRADIENT_LINEAR'
      ? attr('x1', start.x) + attr('y1', start.y) + attr('x2', end.x) + attr('y2', end.y)
      : attr('cx', start.x) + attr('cy', start.y) + attr('r', Math.hypot(end.x - start.x, end.y - start.y));
  }
  return '<defs><' + (fill.type === 'GRADIENT_LINEAR' ? 'linearGradient' : 'radialGradient')
    + ' id="' + vectorGradientId(node, suffix) + '"' + attrs + '>' + stopMarkup.join('') + '</' + (fill.type === 'GRADIENT_LINEAR' ? 'linearGradient' : 'radialGradient') + '></defs>';
}

function vectorTransform(node) {
  // Figma relativeTransform [[a,c,e],[b,d,f]]（父坐标系）→ SVG matrix(a,b,c,d,e,f)，
  // 平移量减去 parentBox 原点，使路径落在以 parentBox 为原点的视口坐标里。
  // 恒等变换返回 null；非有限数值返回 undefined（显式不可渲染）。
  const rt = node.relativeTransform;
  if (!Array.isArray(rt) || rt.length < 2) return null;
  const box = node.parentBox;
  const [r0, r1] = rt;
  const a = r0?.[0], b = r1?.[0], c = r0?.[1], d = r1?.[1];
  const e = (r0?.[2] ?? 0) - (box?.x ?? 0), f = (r1?.[2] ?? 0) - (box?.y ?? 0);
  if (![a, b, c, d, e, f].every(Number.isFinite)) return undefined;
  if (a === 1 && b === 0 && c === 0 && d === 1) return null;
  return 'matrix(' + a + ' ' + b + ' ' + c + ' ' + d + ' ' + e + ' ' + f + ')';
}

function vectorShadow(effect) {
  if (!['DROP_SHADOW', 'INNER_SHADOW'].includes(effect?.type)
    || (effect.blendMode !== undefined && effect.blendMode !== 'NORMAL')
    || (effect.spread !== undefined && effect.spread !== 0)) return null;
  const { x: dx, y: dy } = effect.offset ?? {};
  const { r, g, b, a = 1 } = effect.color ?? {};
  if (![dx, dy, effect.radius].every(Number.isFinite) || effect.radius < 0
    || ![r, g, b, a].every((n) => Number.isFinite(n) && n >= 0 && n <= 1)) return null;
  return { dx, dy, std: effect.radius / 2, inner: effect.type === 'INNER_SHADOW',
    cut: effect.showShadowBehindNode === false, opacity: a,
    color: 'rgb(' + [r, g, b].map((n) => Math.round(n * 255)).join(',') + ')' };
}

function shadowFilter(id, shadows, w, h, strokePad) {
  let left = 0, right = 0, top = 0, bottom = 0;
  const outer = [], inner = [];
  const layers = shadows.map((shadow, i) => {
    const { dx, dy, std, color, opacity } = shadow;
    // 同时保留偏移前的模糊边缘，避免大偏移裁掉中间结果。
    const blur = 3 * std;
    left = Math.max(left, blur, blur - dx);
    right = Math.max(right, blur, blur + dx);
    top = Math.max(top, blur, blur - dy);
    bottom = Math.max(bottom, blur, blur + dy);
    const result = 'shadow' + i;
    (shadow.inner ? inner : outer).push(result);
    let layer = std ? '<feGaussianBlur in="SourceAlpha"' + attr('stdDeviation', std) + ' result="blur"/>' : '';
    layer += '<feOffset' + attr('in', std ? 'blur' : 'SourceAlpha') + attr('dx', dx) + attr('dy', dy) + ' result="shift"/>';
    const masked = shadow.inner || shadow.cut;
    if (masked) layer += '<feComposite' + attr('in', shadow.inner ? 'SourceAlpha' : 'shift')
      + attr('in2', shadow.inner ? 'shift' : 'SourceAlpha') + ' operator="out" result="mask"/>';
    return layer + '<feFlood' + attr('flood-color', color) + attr('flood-opacity', opacity) + ' result="ink"/>'
      + '<feComposite in="ink"' + attr('in2', masked ? 'mask' : 'shift') + ' operator="in"' + attr('result', result) + '/>';
  });
  const order = [...outer.reverse(), 'SourceGraphic', ...inner.reverse()];
  return '<defs><filter' + attr('id', id) + ' filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB"'
    + attr('x', -left - strokePad) + attr('y', -top - strokePad)
    + attr('width', w + left + right + 2 * strokePad) + attr('height', h + top + bottom + 2 * strokePad)
    + '>' + layers.join('') + '<feMerge>' + order.map((name) => '<feMergeNode' + attr('in', name) + '/>').join('')
    + '</feMerge></filter></defs>';
}

function vectorArt(node, suffix = '') {
  const { w, h } = node.localSize ?? {};
  const box = node.parentBox;
  const style = node.style ?? {};
  const fills = (style.fills ?? []).filter((fill) => fill.visible !== false);
  const paths = [...(node.fillGeometry ?? [])];
  const transform = vectorTransform(node);
  const shadows = (style.effects ?? []).filter((effect) => effect?.visible !== false).map(vectorShadow);
  // 填充可缺省：stroke-only 矢量（装饰线，issue #245）只画描边；有填充则必须
  // 是单一 NORMAL 的 SOLID 或可表达的线性/径向渐变。
  const strokeOnly = !fills.length && style.strokeWeight > 0 && Boolean(rgb(style.strokeColor));
  const supportedFill = strokeOnly || (fills.length === 1 && (!fills[0].blendMode || fills[0].blendMode === 'NORMAL')
    && (fills[0].type === 'SOLID' || vectorGradientDef(node, fills[0], transform)));
  // 纯描边矢量优先用 strokeGeometry——Figma 把描边轮廓以填充路径导出（勾选框
  // 对勾这类斜线，issue #245 附则）：轮廓本身已含描边宽度与端帽/拐角，按描边色
  // 填充画出，不再叠加 stroke 描边。
  const strokeOutline = !paths.length && strokeOnly && (node.strokeGeometry ?? []).length;
  if (strokeOutline) paths.push(...node.strokeGeometry);
  // 退化线（Figma Line/高度≈0 的矢量）没有 fillGeometry/strokeGeometry：stroke-only 且横平竖直时
  // 合成一条铺满包围盒的矩形路径，描边照常画出（条款弹窗装饰线，issue #245）。
  // 斜线/旋转的退化线不支持，仍走显式失败。
  if (!paths.length && strokeOnly && !transform && box) {
    const horizontal = box.h <= Math.max(1, style.strokeWeight);
    const vertical = box.w <= Math.max(1, style.strokeWeight);
    if ((horizontal || vertical) && !(node.rotation % 360)) {
      paths.push({ path: 'M0 0L' + w + ' 0L' + w + ' ' + h + 'L0 ' + h + 'Z', windingRule: 'NONZERO' });
    }
  }
  // 变换存在时路径经 relativeTransform 落到父框坐标，视口按 parentBox 建立；
  // 恒等变换仍要求 localSize 与框铺满一致。
  if (!['VECTOR','BOOLEAN_OPERATION'].includes(node.type) || !box || !(w > 0 && h > 0) || transform === undefined
    || (!transform && (Math.abs(w - box.w) > 0.01 || Math.abs(h - box.h) > 0.01))
    || !supportedFill || !paths.length
    || !paths.every(({ path, windingRule }) => typeof path === 'string' && /^[Mm][MmZzLlHhVvCcSsQqTtAaEe0-9.,+\-\s]*$/.test(path)
      && ['NONZERO','EVENODD'].includes(windingRule))
    || shadows.includes(null)) return '';
  let defs = '';
  let fill;
  if (strokeOutline) {
    fill = rgb(style.strokeColor); // 描边轮廓路径：按描边色填充（斜线对勾等，issue #245 附则）
  } else if (!fills.length) {
    fill = 'none'; // stroke-only 装饰线（issue #245）
  } else if (fills[0].type === 'SOLID') {
    fill = rgb(fills[0].color, fills[0].opacity);
  } else {
    defs = vectorGradientDef(node, fills[0], transform, suffix);
    fill = 'url(#' + vectorGradientId(node, suffix) + ')';
  }
  if (!fill) return '';
  const stroke = style.strokeWeight > 0 && rgb(style.strokeColor);
  const vbW = transform ? box.w : w;
  const vbH = transform ? box.h : h;
  const shadowId = 'vs-' + vectorGradientId(node, suffix);
  if (shadows.length) defs += shadowFilter(shadowId, shadows, vbW, vbH, stroke ? style.strokeWeight : 0);
  const body = paths.map(({ path, windingRule }) =>
    '<path' + attr('d', path) + attr('fill', fill) + attr('fill-rule', windingRule === 'EVENODD' ? 'evenodd' : 'nonzero')
    + (stroke && !strokeOutline ? attr('stroke', stroke) + attr('stroke-width', style.strokeWeight) : '')
    + (transform ? attr('transform', transform) : '')
    + '></path>').join('');
  return '<svg class="art vector-art" aria-hidden="true" viewBox="0 0 ' + vbW + ' ' + vbH + '"'
    + (shadows.length ? ' overflow="visible"' : '') + '>' + defs
    + (shadows.length ? '<g filter="url(#' + shadowId + ')">' + body + '</g>' : body) + '</svg>';
}

// 矩形原语的内联画法：无需几何数据，实心填充 + 内描边 + 圆角用 CSS 盒子表达。
// 只支持单一 SOLID 填充（含透明填充，例如勾选框的白描边矩形）、无渐变叠加、
// 无多填充、无效果；不满足的交 shapeUnrenderable 显式失败，不静默丢。
// issue #243 附则：未旋转的 FRAME/GROUP/INSTANCE 容器自身画了简单实心/渐变填充
// 或描边时同样内联——hot/ 视频播放框在稿上可能是容器而非 RECTANGLE，规范不按
// 类型限死。旋转容器不支持（rect 画法不处理旋转），仍走显式失败。
function rectArt(node, suffix = '', local = null) {
  const isContainer = ['FRAME','GROUP','INSTANCE'].includes(node?.type);
  if (node?.type !== 'RECTANGLE' && !isContainer) return '';
  if (isContainer && (node.rotation ?? 0) % 360) return '';
  const box = node.parentBox;
  const style = node.style ?? {};
  const fills = (style.fills ?? []).filter((fill) => fill.visible !== false);
  const effects = (style.effects ?? []).filter((effect) => effect.visible !== false);
  if (!box || !(box.w > 0 && box.h > 0)) return '';
  if (fills.length > 1 || effects.length) return '';
  const fill = fills[0];
  if (fill && !['SOLID','GRADIENT_LINEAR','GRADIENT_RADIAL'].includes(fill.type)) return '';
  if (fill?.blendMode && fill.blendMode !== 'NORMAL') return '';
  // 用 SVG <rect> 表达（不用 inline style——D03 禁止逐节点静态样式）：实心/渐变填充、
  // 圆角、INSIDE 描边用 stroke + 裁切到自身体内（INSIDE 对齐即不越出边界）。
  let defs = '';
  let paint = null;
  if (fill?.type === 'SOLID') paint = rgb(fill.color, fill.opacity);
  else if (fill) {
    defs = vectorGradientDef(node, fill, null, suffix) ?? '';
    if (!defs) return '';
    paint = 'url(#' + vectorGradientId(node, suffix) + ')';
  }
  if (fill && !paint) return '';
  const rx = Number.isFinite(style.radius) && style.radius > 0 ? style.radius : null;
  if (Array.isArray(style.rectangleCornerRadii) && style.rectangleCornerRadii.some((value) => value > 0)) return ''; // 异圆角 SVG rect 表达不了，交显式失败
  const strokeW = style.strokeWeight > 0 && rgb(style.strokeColor) ? style.strokeWeight : 0;
  if (style.strokeWeight > 0 && !strokeW) return '';
  if (strokeW && style.strokeAlign && style.strokeAlign !== 'INSIDE') return '';
  // 完全没有可见填充和描边时什么都不画（透明占位矩形仍隐形——issue #243：
  // 全透明 hot/ 保持不可见）；避免输出一颗只写 fill="none" 的空壳 SVG。
  if (!paint && !strokeW) return '';
  // 内描边：描边向内收缩一半宽度，clipPath 裁掉外半，效果等同 INSIDE 对齐
  const outerW = box.w, outerH = box.h;
  let w = outerW, h = outerH;
  let theta = 0;
  let rotated = false;
  if (local?.indicatorPanel && node.type === 'RECTANGLE') {
    theta = Number(node.rotation ?? 0);
    if (!Number.isFinite(theta)) throw new Error('C2 指示器旋转矩形角度非有限，无法恢复：' + node.id);
    const normalized = ((theta % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    rotated = normalized > 1e-9 && 2 * Math.PI - normalized > 1e-9;
    if (rotated) {
      const lw = Number(node.localSize?.w), lh = Number(node.localSize?.h);
      if (!(Number.isFinite(lw) && lw > 0 && Number.isFinite(lh) && lh > 0)) {
        throw new Error('C2 指示器旋转矩形缺可靠局部尺寸（旧包未透传或尺寸非法），拒绝从 AABB 反解：' + node.id);
      }
      const c = Math.abs(Math.cos(theta)), s = Math.abs(Math.sin(theta));
      const expectW = c * lw + s * lh, expectH = s * lw + c * lh;
      if (Math.abs(expectW - outerW) > 0.01 || Math.abs(expectH - outerH) > 0.01) {
        throw new Error('C2 指示器旋转矩形局部尺寸与原外框不符，拒绝从 AABB 反解：' + node.id
          + '（局部 ' + lw + '×' + lh + '，外框 ' + outerW + '×' + outerH + '）');
      }
      w = lw; h = lh;
    }
  }
  let clip = '';
  let clipAttr = '';
  if (strokeW) {
    const clipId = 'rc-' + vectorGradientId(node, suffix);
    clip = '<clipPath id="' + clipId + '"><rect width="' + w + '" height="' + h + '"' + (rx ? ' rx="' + rx + '"' : '') + '/></clipPath>';
    clipAttr = ' clip-path="url(#' + clipId + ')"';
  }
  const rect = '<rect width="' + w + '" height="' + h + '"' + (rx ? attr('rx', rx) : '')
    + (paint ? attr('fill', paint) : ' fill="none"')
    + (strokeW ? attr('stroke', rgb(style.strokeColor)) + attr('stroke-width', strokeW * 2) + clipAttr : '')
    + '/>';
  const body = rotated
    ? '<g transform="translate(' + outerW / 2 + ' ' + outerH / 2 + ') rotate(' + theta * 180 / Math.PI
      + ') translate(' + (-w / 2) + ' ' + (-h / 2) + ')">' + rect + '</g>'
    : rect;
  return '<svg class="art rect-art" aria-hidden="true" viewBox="0 0 ' + outerW + ' ' + outerH + '">' + defs + clip + body + '</svg>';
}

// 未命名形状原语的内联画法：矢量/布尔运算走 SVG 路径，矩形走 CSS 盒子。
// rectArt 依赖 linearGradient，但它在下方定义——函数声明提升，运行时可用。
function shapeArt(node, suffix = '', local = null) {
  return vectorArt(node, suffix) || rectArt(node, suffix, local);
}

// 未命名矢量是否可以安全跳过：只有它根本没有可见填充内容时才允许（透明占位路径之类）。
// 有内容却渲不出来（不支持的填充类型/变换/效果）必须显式失败，不静默丢弃（issue #231 决办 A）。
// issue #236 决办沿用同一口径到 btn/ 变体里的矩形与布尔运算（勾选按钮两态）。
export function vectorUnrenderable(node) {
  // issue #245：FRAME/GROUP/INSTANCE 无名容器自身画了可见填充/描边也按本口径判定——
  // shapeArt 渲不出它们，有可见内容即显式失败，不静默丢（名称就叫 unrenderable，语义已推广）。
  const isContainer = ['FRAME','GROUP','INSTANCE'].includes(node?.type);
  if (!['VECTOR','BOOLEAN_OPERATION','RECTANGLE'].includes(node?.type) && !isContainer) return false;
  const style = node.style ?? {};
  const fills = (style.fills ?? []).filter((fill) => fill.visible !== false);
  // 描边对所有形状类型都算可见内容（stroke-only 装饰线，issue #245）；
  // 容器带描边同样不可静默丢。
  const hasVisibleStroke = style.strokeWeight > 0 && rgb(style.strokeColor);
  if (!fills.length && !hasVisibleStroke) return false; // 无可见填充/描边内容，跳过不构成丢内容
  const invalidEffects = unsupportedEffects(node);
  if (invalidEffects) return invalidEffects;
  const badFill = fills.find((fill) => !['SOLID', 'GRADIENT_LINEAR', 'GRADIENT_RADIAL'].includes(fill.type)
    || (fill.blendMode && fill.blendMode !== 'NORMAL'));
  // 填充类型本身不支持（图片/角度渐变/混合模式等）无论几何数据是否齐备都必须显式失败。
  if (badFill) return badFill.blendMode && badFill.blendMode !== 'NORMAL' ? badFill.type + '/' + badFill.blendMode : badFill.type;
  if (shapeArt(node)) return false;
  // 几何数据缺失（fillGeometry 未抽取）交给清点/资产核验，不在渲染层炸。矩形不需要几何数据。
  // 例外：stroke-only 退化线没有几何是正常的——能否渲染由合成路径决定（旋转/斜线不支持
  // 必须显式失败，issue #245），不能借这条豁免静默跳过去。
  if (['VECTOR','BOOLEAN_OPERATION'].includes(node.type) && !(node.fillGeometry ?? []).length && !hasVisibleStroke) return false;
  return fills[0]?.type ?? (hasVisibleStroke ? 'stroke' : 'unknown');
}

function unsupportedEffects(node) {
  const vector = ['VECTOR', 'BOOLEAN_OPERATION'].includes(node.type);
  return (node.style?.effects ?? []).filter((effect) => effect?.visible !== false && !(vector && vectorShadow(effect)))
    .map((effect) => effect?.type || 'unknown').join('+');
}

const VECTOR_NODE_TYPES = new Set(['VECTOR', 'BOOLEAN_OPERATION', 'RECTANGLE', 'LINE']);

export function vectorGeometryKind(node) {
  const fill = (node?.fillGeometry ?? []).some((item) => typeof item?.path === 'string' && item.path);
  const strokePaths = (node?.strokeGeometry ?? []).some((item) => typeof item?.path === 'string' && item.path);
  const strokePaint = (node?.style?.strokeWeight ?? 0) > 0 && Boolean(rgb(node?.style?.strokeColor));
  if (fill && (strokePaths || strokePaint)) return 'fill+stroke';
  if (strokePaths || strokePaint) return 'stroke';
  return 'fill';
}

/** 内联 SVG 必须有可见笔墨：空标记、fill=none 且无描边、全透明填充都算空画布。 */
export function vectorMarkupPainted(markup) {
  if (typeof markup !== 'string' || !/<(?:path|rect|line|polygon|polyline)\b/i.test(markup)) return false;
  const paintedFill = /\bfill="(?!none\b|transparent\b)[^"]+"/i.test(markup)
    && !/\bfill="rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*0(?:\.0+)?\s*\)"/i.test(markup);
  const paintedStroke = /\bstroke="(?!none\b|transparent\b)[^"]+"/i.test(markup)
    && !/\bstroke-width="0(?:\.0+)?"/i.test(markup);
  return paintedFill || paintedStroke;
}

function vectorNodeVisible(node, includeVariants = false) {
  if (!VECTOR_NODE_TYPES.has(node?.type) || node.visible === false || node.designVisible === false) return false;
  if (['ref', 'invisible', 'slice-child', 'fixed-asset-child'].includes(node.why)) return false;
  if (!includeVariants && String(node.scope ?? '').startsWith('component-set:')) return false;
  const box = node.parentBox ?? node.pageBox ?? node.box;
  if (!(box?.w > 0) || !(box?.h > 0)) return false;
  const style = node.style ?? {};
  const fills = (style.fills ?? []).filter((fill) => fill && fill.visible !== false
    && (fill.opacity ?? 1) * (fill.color?.a ?? 1) > 0.01);
  const stroke = style.strokeWeight > 0 && Boolean(rgb(style.strokeColor)) && (style.strokeColor?.a ?? 1) > 0.01;
  return Boolean(fills.length || stroke);
}

function hasOwnAsset(node, assets) {
  return assets?.has(node.id) || node.sliceExport || node.exportSettings?.length || node.exportPath || node.asset || node.assetKey;
}

function compositeHost(node, assets) {
  if (node.type !== 'BOOLEAN_OPERATION' || node.role || hasOwnAsset(node, assets)
    || !['skipped', 'unknown'].includes(node.status) || !vectorNodeVisible(node, true)
    || !(node.renderBox?.w > 0 && node.renderBox?.h > 0) || !Number.isFinite(node.renderBox.w + node.renderBox.h)
    // 单独的 moveto 不产生笔墨。至少另有一个坐标（H/V），路径白名单仍由 shapeArt 检查。
    || !node.fillGeometry?.some((entry) => typeof entry?.path === 'string'
      && entry.path.match(/(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g)?.length >= 3)
    || nodeOpacityOf(node) <= 0 || !vectorMarkupPainted(shapeArt(node))) return null;
  const style = node.style;
  const ink = style.fills?.some((fill) => fill.visible !== false && paintAlpha(fill.color, fill.opacity) > 0
    && (fill.type === 'SOLID' || fill.gradientStops?.some((stop) => paintAlpha(stop.color) > 0)));
  return ink || (style.strokeWeight > 0 && rgb(style.strokeColor) && paintAlpha(style.strokeColor) > 0) ? node : null;
}

// 调用方只沿同 scope 的直接 parentId 边传递宿主。独立分支在此断开，仍正常渲染。
function compositeOperand(node, assets) {
  return !node.role && node.status === 'skipped' && node.why === 'art-fragment'
    && !node.renderBox && !hasOwnAsset(node, assets);
}

function invisibleOperand(node) {
  return !node.role && node.status === 'skipped' && node.why === 'invisible';
}

/**
 * 从页面主体与每个弹窗根递归列出可见矢量（填充路径与 strokeGeometry / 纯描边）。
 * 不按名称过滤。output 为 inline-svg / file / missing。
 */
export function collectVectorManifest(nodes, { end = null, language = null, assets, traced, renderedVariantRoots } = {}) {
  const list = Array.isArray(nodes) ? nodes : [];
  const keyOf = ref;
  const known = new Set(list.map(keyOf));
  const children = new Map();
  for (const node of list) {
    const key = ref({ scope: node.scope, id: node.parentId });
    if (!children.has(key)) children.set(key, []);
    children.get(key).push(node);
  }
  const rows = [];
  const seen = new Set();
  const variantRootOf = (node) => {
    if (!renderedVariantRoots?.size) return null;
    if (!String(node?.scope ?? '').startsWith('component-set:')) return null;
    if (node.type === 'COMPONENT' || node.type === 'COMPONENT_SET') return null;
    if (renderedVariantRoots.has(ref(node))) return node.id;
    return (node.ancestorIds ?? []).find((aid) => renderedVariantRoots.has(ref({ scope: node.scope, id: aid }))) ?? null;
  };
  const isExpandedVariantNode = (node) => Boolean(variantRootOf(node));
  const visit = (node, modal, host) => {
    if (!node || seen.has(keyOf(node))) return;
    seen.add(keyOf(node));
    if (host && invisibleOperand(node)) return;
    const hostModal = modal ?? (() => {
      const rootId = variantRootOf(node);
      return rootId ? renderedVariantRoots.get(ref({ scope: node.scope, id: rootId })) ?? null : null;
    })();
    const here = node.role === 'modal' ? node : hostModal;
    const operand = host && compositeOperand(node, assets);
    if (!operand && vectorNodeVisible(node, isExpandedVariantNode(node))) {
      const markup = shapeArt(node);
      const painted = vectorMarkupPainted(markup);
      const file = node.exportPath || node.asset?.path || null;
      const row = {
        nodeId: node.id,
        end,
        language: (Array.isArray(node.langs) && node.langs.length === 1 ? node.langs[0] : null) ?? language,
        modalId: here?.role === 'modal' ? here.id : null,
        modalName: here?.role === 'modal' ? (here.name ?? here.label ?? null) : null,
        output: painted ? 'inline-svg' : (file ? 'file' : 'missing'),
        position: node.parentBox ?? node.pageBox ?? node.box ?? null,
        geometry: vectorGeometryKind(node),
        nonempty: painted || Boolean(file),
      };
      if (!traced) rows.push(row);
      else {
        const trace = traced.get(ref(node));
        if (trace?.domId) {
          const output = (trace.shapeArt || trace.hotPaint === 'painted') ? 'inline-svg' : (trace.rasterPrimitive || trace.asset ? 'file' : 'missing');
          rows.push({ ...row, domId: trace.domId, output, nonempty: output === 'inline-svg' ? painted : output === 'file' });
        }
      }
    }
    const next = operand ? host : (!traced || traced.get(ref(node))?.shapeArt) && compositeHost(node, assets);
    for (const child of children.get(keyOf(node)) ?? []) visit(child, here, next);
  };
  const roots = list.filter((node) => node?.role === 'sec' || node?.role === 'modal'
    || !node?.parentId || !known.has(ref({ scope: node.scope, id: node.parentId })));
  for (const root of roots) visit(root, root?.role === 'modal' ? root : null);
  rows.sort((left, right) => String(left.nodeId).localeCompare(String(right.nodeId)));
  return rows;
}

function linearGradient(paint, box) {
  const [start, end] = paint?.gradientHandlePositions ?? [];
  const stops = paint?.gradientStops ?? [];
  if (!start || !end || !stops.length) return null;
  const paintOpacity = Number.isFinite(paint?.opacity) ? paint.opacity : 1;
  const width = box?.w ?? 1;
  const height = box?.h ?? 1;
  const dx = (end.x - start.x) * width;
  const dy = (end.y - start.y) * height;
  const length = Math.hypot(dx, dy);
  if (!length) return null;
  const angle = (Math.atan2(dx, -dy) * 180 / Math.PI + 360) % 360;
  const span = (Math.abs(dx) * width + Math.abs(dy) * height) / length;
  const origin = .5 + ((start.x - .5) * width * dx + (start.y - .5) * height * dy) / (length * span);
  const stopsCss = stops.map((stop) => {
    const color = rgb(stop.color, paintOpacity);
    return color ? color + ' ' + Number(((origin + stop.position * length / span) * 100).toFixed(5)) + '%' : null;
  });
  if (stopsCss.some((item) => !item)) return null;
  return 'linear-gradient(' + angle + 'deg,' + stopsCss.join(',') + ')';
}

function normalizeVariantName(name) {
  const tail = String(name ?? '').split('=').at(-1).trim();
  return tail.replace(/(?:切换)?按钮$/u, '').trim();
}

function inferVariantTabBindings(end, inventory, relation, panels, existing, baseLanguage) {
  const result = [];
  const tab = relation.from;
  if (!tab || relation.kind !== 'tab' || panels.length < 2) return result;
  const nodes = [...(inventory.nodes ?? []), ...(inventory.attachments?.modals ?? []).flatMap((part) => part.nodes ?? [])];
  const componentSets = inventory.attachments?.componentSets ?? [];
  const children = nodes.filter((item) => item.parentId === tab.id && item.scope === tab.scope && item.role === 'btn');
  const claimed = new Set(existing.filter((item) => item.end === end && ref(item.switch) === ref(relation.to)).map((item) => ref(item.panel)));
  for (const panel of panels) {
    if (claimed.has(ref(panel))) continue;
    const setId = String(panel.scope ?? '').replace(/^component-set:/, '');
    const set = componentSets.find((item) => item.id === setId);
    const variant = set?.variants?.find((item) => item.id === panel.id);
    const wanted = normalizeVariantName(variant?.name ?? panel.name);
    const matches = wanted && children.filter((item) => normalizeVariantName(item.label ?? item.name) === wanted);
    if (!matches || matches.length !== 1) continue;
    result.push({ end, tab: matches[0], switch: relation.to, panel, selection: 'none', inferred: true,
      source: 'inferred: button variant name matches panel variant name' });
  }
  return result;
}

export function resolveTabBindings(inventories, declarations = [], baseLanguage, obligations = null) {
  const result = [];
  const consumed = new Set();
  const diagnostics = [];
  for (const [end, inventory] of Object.entries(inventories)) {
    const { tabGroups } = c2NodeView(inventory, baseLanguage);
    // 义务层 per-button switch-tab 合同（consumer-assumptions.md A4）：按钮对象名
    // 等于 switch 变体属性值即目标面板。这组 panel 映射由此合同决定时，C2 不再发卡。
    const rows = (obligations?.obligations ?? []).filter((row) => row.end === end
      && row.kind === 'variant-action' && row.status === 'determined' && row.contract?.action?.type === 'switch-tab');
    for (const { relation, panels } of tabGroups()) {
      const matching = declarations.filter((item) => item.end === end && ref(item.tab) === ref(relation.from));
      const context = [end, relation.from.id, relation.to.id, panels.map(({ id }) => id).join(', ')].join(' / ');
      const groupRows = rows.filter((row) => row.contract.action.owner?.id === relation.to.id);

      const leafOf = (id) => String(id ?? '').split(';').at(-1);
      const panelIdOf = (panel) => typeof panel === 'string' ? panel : panel?.id ?? null;
      const contractByButton = new Map();
      for (const row of groupRows) {
        if (!row.evidence?.tabBinding?.leafId) continue;
        contractByButton.set(row.evidence.tabBinding.leafId, row.contract.action.panel?.id ?? row.contract.action.panel);
      }

      // 合同与推断冲突：fail-visible，不静默选边（已确认决定 3/8）。
      // 在同一个 switch 下按页签按钮比较：推断出的「按钮 → 面板」与义务合同
      // 「按钮 → 面板」不一致即冲突；合同为准、页面照常产出，同时输出
      // TAB_CONTRACT_CONFLICT 诊断（trace.diagnostics，下游可读）。
      if (contractByButton.size) {
        const checkConflict = (candidates) => {
          for (const candidate of candidates) {
            const leafId = candidate.tab?.id;
            const contractPanel = leafId && (contractByButton.get(leafId) ?? contractByButton.get(leafOf(leafId)));
            if (contractPanel && panelIdOf(candidate.panel) !== contractPanel) {
              diagnostics.push({ code: 'TAB_CONTRACT_CONFLICT', end, switchId: relation.to.id, leafId,
                inferredPanel: panelIdOf(candidate.panel), contractPanel,
                message: 'TAB_CONTRACT_CONFLICT ' + [end, relation.to.id, leafId, panelIdOf(candidate.panel), contractPanel].join(' / ') });
            }
          }
        };
        // 以未消费任何绑定的口径求出结构推断结果，再与合同按按钮比较。
        const inferredFresh = inferVariantTabBindings(end, inventory, relation, panels,
          result.filter((item) => !(item.end === end && ref(item.switch) === ref(relation.to))), baseLanguage);
        checkConflict(inferredFresh);
      }

      // 义务合同写入 per-button 绑定（source 固定值，不由人来答）。合同优先：
      // 旧 C2 声明与合同并存时按合同合成绑定，声明标记已消费，不重复报 H29。
      if (groupRows.length) {
        if (matching.length) {
          // 声明与合同并存：声明逐项校验并入 consumed，不重复进入 result。
          // 声明与合同直接比较：声明面板不在合同面板集合内即不一致，合同优先、
          // 输出诊断；声明不再决定绑定。
          const contractPanels = new Set(groupRows.map((row) => row.contract.action.panel?.id ?? row.contract.action.panel));
          for (const item of matching) {
            requireAssets(typeof item.source === 'string' && item.source.trim()
              && ref(item.switch) === ref(relation.to)
              && panels.some((panel) => ref(panel) === ref(item.panel)),
            'H29 跨组、跨端或缺来源：' + context);
            if (!contractPanels.has(panelIdOf(item.panel))) {
              diagnostics.push({ code: 'TAB_CONTRACT_CONFLICT', end, switchId: relation.to.id, leafId: null,
                declaredPanel: panelIdOf(item.panel), contractPanel: [...contractPanels].join(','),
                message: 'TAB_CONTRACT_CONFLICT 声明与合同不一致（合同优先）' + [end, relation.to.id, panelIdOf(item.panel), [...contractPanels].join(',')].join(' / ') });
            }
            consumed.add(item);
          }
          requireAssets(matching.length === 1, 'H29 缺失或歧义，请向设计来源补齐 TAB → 面板：' + context);
        }
        const seen = new Set();
        for (const row of groupRows) {
          // 渲染匹配按页实例展平 id；绑定优先用展平节点（initial 面板那条 tab 条的
          // 按钮），组件集叶子只在没有展平节点时兜底。
          const leafId = row.evidence?.tabBinding?.leafId ?? row.subject.id;
          const scopedNodes = scopeNodes(inventory);
          const leaf = scopedNodes.find((node) => String(node.id).endsWith(';' + leafId))
            ?? [...(inventory.attachments?.componentSets ?? []).flatMap((set) => set.nodes ?? [])].find((node) => node.id === leafId)
            ?? scopedNodes.find((node) => node.id === row.subject.id);
          const panel = { id: row.contract.action.panel?.id ?? row.contract.action.panel, scope: row.contract.action.panel?.scope ?? 'page' };
          const slot = [panel.id, leaf?.id ?? row.subject.id].join(':');
          if (seen.has(slot) || !panel.id) continue;
          seen.add(slot);
          const binding = { end, tab: leaf ?? row.subject, switch: relation.to, panel, selection: 'none',
            source: 'component-set:variant-state' };
          requireAssets(panels.some((item) => ref(item) === ref(binding.panel)), 'H29 合同面板不在组内：' + context);
          requireAssets(!result.some((item) => item.end === end && ref(item.switch) === ref(binding.switch)
            && ref(item.panel) === ref(binding.panel) && ref(item.tab) === ref(binding.tab)), 'H29 同组面板绑定冲突：' + context);
          if (!result.some((item) => item.end === end && ref(item.switch) === ref(binding.switch)
            && ref(item.panel) === ref(binding.panel))) result.push(binding);
        }
      } else if (matching.length) {
        requireAssets(matching.length === 1, 'H29 缺失或歧义，请向设计来源补齐 TAB → 面板：' + context);
        const [binding] = matching;
        requireAssets(typeof binding.source === 'string' && binding.source.trim()
          && ref(binding.switch) === ref(relation.to)
          && panels.some((panel) => ref(panel) === ref(binding.panel)),
        'H29 跨组、跨端或缺来源：' + context);
        requireAssets(!result.some((item) => item.end === end && ref(item.switch) === ref(binding.switch)
          && ref(item.panel) === ref(binding.panel)), 'H29 同组面板绑定冲突：' + context);
        result.push(binding);
        consumed.add(binding);
      } else {
        requireAssets(false, 'H29 缺失或歧义，请向设计来源补齐 TAB → 面板：' + context);
      }
      result.push(...inferVariantTabBindings(end, inventory, relation, panels, result, baseLanguage)
        .filter((item) => !result.some((existing) => ref(existing.switch) === ref(item.switch) && ref(existing.panel) === ref(item.panel))));
    }
  }
  requireAssets(consumed.size === declarations.length, 'H29 含未消费、跨端或冲突声明');
  return Object.assign(result, { diagnostics });
}

const common = [
  '/* Global */',
  ':root{--screen-duration:400ms;--panel-duration:200ms;--hero-duration:1300ms;--slide-duration:320ms;--footer-duration:450ms;--title-duration:560ms;--content-duration:560ms;--cards-duration:650ms;--foreground-duration:720ms;--intro-duration:600ms;--stagger:60ms;--foreground-stagger:120ms;--focus-color:currentColor;--nav-unit:min(calc(100vw / 19.2),1.08rem);--social-unit:calc(100vw / 19.2);--fix-unit:1rem;--safe-bottom:env(safe-area-inset-bottom,0px);--overlay-layer:10000;--status-layer:10001;--status-color:#fff;font-size:calc(100vw / 19.2)}',
  // 2026-12-13 用户决定：PC 宽屏 cover 裁切模型——根字号始终按宽度缩放（100vw / unitW），
  // 不再在比设计宽高比更扁时切换高度缩放。舞台宽恒等于视口宽：首屏主视觉随之铺满
  // 视口宽（无暗边），扁视口纵向居首裁切；贴边悬浮元素（社媒/视频）随舞台自动锚定
  // 视口左右边缘。规范同步修订见 items/07-layout-adapt.md 7.2、items/03-page-skeleton.md 3.2。
  '@media (min-width:1025px) and (min-aspect-ratio:16/9){:root{--fix-unit:var(--nav-unit)}}@media (min-width:1025px) and (min-aspect-ratio:8/3){[data-viewport-side="right"] :is(.menu-panel,[data-side-popover],[data-overlay-inline]){left:auto;right:100%}[data-viewport-side="left"] :is(.menu-panel,[data-side-popover],[data-overlay-inline]){right:auto;left:100%}}',
  '@media (max-width:1024px) and (min-aspect-ratio:750/1600){html[data-page-platform="mobile"] .screen-content,html[data-page-platform="dual"] [data-device="mobile"] .screen-content{height:min(var(--stage-height),100vh);height:min(var(--stage-height),100dvh)}}',
  '*,*::before,*::after{box-sizing:border-box}[data-action],[data-tab-group],[data-carousel-page],[data-dynamic-link],input[data-input-kind]{pointer-events:auto}[data-scrollable],a[href]{pointer-events:auto}body{margin:0;font-size:.16rem;user-select:none;background:#0a0b10;-webkit-font-smoothing:antialiased;-moz-osx-font-smoothing:grayscale}input,textarea,[contenteditable],[data-copy]{user-select:text}button{margin:0;padding:0;border:0;background:none;color:inherit;font:inherit;cursor:pointer;-webkit-font-smoothing:auto;-moz-osx-font-smoothing:auto}img{display:block;max-width:100%;-webkit-user-drag:none}button:focus-visible,a:focus-visible{outline:.03rem solid var(--focus-color);outline-offset:.05rem}[hidden]{display:none!important}',
  ':root{font-synthesis:none}.vector-art{overflow:visible}.overlay.overlay-fullscreen:popover-open,.overlay.overlay-fullscreen{background:#0a0b10;isolation:isolate;display:grid;grid-template-rows:minmax(0,1fr);place-items:stretch;overflow:hidden}.overlay-fullscreen>.overlay-backdrop{pointer-events:none}.overlay-fullscreen>.overlay-content{display:block;min-height:0;width:100%;max-height:100%;overflow:auto;overscroll-behavior:contain;touch-action:pan-y}.overlay-fullscreen .overlay-layout{display:grid;position:relative;isolation:isolate;margin-inline:auto;width:var(--overlay-width);height:var(--overlay-height);max-width:100%}.overlay-fullscreen .overlay-layout>.module{grid-area:1/1}.overlay-fullscreen .overlay-layout button{flex-shrink:0}.carousel-design{display:contents}[data-carousel-page]:not([data-carousel-segment]){flex:1 1 0;min-width:0;height:100%;background:#dce5f5;box-shadow:0 0 0 1px #25233b;border-radius:1em;opacity:.65}[data-carousel-page][aria-pressed=true]:not([data-carousel-segment]){opacity:1;background:#fff}[data-carousel-page][data-ind-artwork]:not([data-carousel-segment]){background:none;box-shadow:none;opacity:1}button[data-carousel-segment]{appearance:none;-webkit-appearance:none;background:transparent;border:0;padding:0;box-shadow:none;border-radius:0}',
  'button[data-page-arrow]:disabled{cursor:not-allowed}button[data-page-arrow]:disabled:not([data-authored-disabled]){filter:grayscale(1) brightness(.7);opacity:.55}'
    + 'button[data-authored-disabled] .disabled-arrow-art{visibility:hidden}'
    + 'button[data-authored-disabled]:disabled .disabled-arrow-art{visibility:visible;inset:0;width:100%;height:100%}'
    + 'button[data-authored-disabled]:disabled>:not(.disabled-arrow-art):not(:has(.disabled-arrow-art)){visibility:hidden}',
  '/* Skeleton */',
  '[data-text-slot][data-bound-text]{box-sizing:border-box;width:var(--width);max-width:100%;min-width:0;min-height:0;max-height:var(--height);overflow:hidden;text-overflow:ellipsis;overflow-wrap:anywhere;display:block;align-content:var(--text-slot-align,normal);white-space:nowrap}[data-text-slot="multi"][data-bound-text]{display:-webkit-box;white-space:pre-wrap;-webkit-box-orient:vertical;-webkit-line-clamp:var(--text-slot-lines)}',
  '.stage{position:relative;min-height:100vh;min-height:100dvh}.screen{position:relative;display:grid;place-items:center;isolation:isolate;min-height:100dvh}.screen-content{position:relative;display:grid;width:var(--stage-width);height:var(--stage-height)}.module{position:relative;min-width:0}.art{position:absolute;inset:0;width:100%;height:100%;pointer-events:none}.cover{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;z-index:-1}.copy{margin:0;white-space:pre-wrap;overflow-wrap:break-word}input.module.copy[data-input-kind]{display:block;box-sizing:border-box;width:var(--width);min-width:0;max-width:var(--width);height:var(--height);margin:0;padding:0;border:0;outline:none;background:transparent;font:inherit;color:inherit;caret-color:currentColor;user-select:text;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}input.module[data-input-kind]::placeholder{color:var(--placeholder-color,currentColor);opacity:1}input.module.copy[data-input-kind].input-invalid{outline:.02rem solid #e5484d;outline-offset:.02rem}.is-enhanced img:not([src]){visibility:hidden}',
  '/* Screens */',
  '.is-enhanced{overflow:hidden}.is-enhanced .screen{position:absolute;inset:0;opacity:0;transition:opacity var(--screen-duration) ease;pointer-events:none}.is-enhanced .screen.is-current{opacity:1;pointer-events:auto}.is-aligning .screen{transition:none}.is-locked{overflow:hidden}.hero-video{position:absolute;inset:0;z-index:-1}.hero-video video{width:100%;height:100%;object-fit:cover}',
  '/* Modules */',
  '@keyframes onepage-scroll-cue-bounce{0%,20%,50%,80%,100%{translate:0 0}40%{translate:0 .065rem}60%{translate:0 .035rem}}',
  ':root{--scroll-cue-duration:1600ms}[data-scroll-cue="bounce"]{pointer-events:none;animation:onepage-scroll-cue-bounce var(--scroll-cue-duration) ease-in-out infinite paused}.is-current [data-scroll-cue="bounce"]{animation-play-state:running}',
  '@media(prefers-reduced-motion:reduce){[data-scroll-cue="bounce"]{animation-name:none;translate:none}}',
  '[data-stage]{--next-section-duration:2400ms}@keyframes next-section-hint{50%{opacity:.72}}@media(prefers-reduced-motion:no-preference){[data-next-section]{animation:next-section-hint var(--next-section-duration) ease-in-out infinite}}',
  ':root{--hover-duration:160ms}@media(hover:hover){button:is([data-action],[data-tab-group],[data-dynamic-link],[data-carousel-page]):not(:disabled){transition:filter var(--hover-duration) ease}button:is([data-action],[data-tab-group],[data-dynamic-link],[data-carousel-page]):not(:disabled):hover{filter:brightness(1.12) drop-shadow(0 0 .06rem rgba(255,255,255,.28))}}button:is([data-action],[data-tab-group],[data-dynamic-link],[data-carousel-page]):focus-visible{outline:2px solid currentColor;outline-offset:2px}',
  '.carousel-empty{--carousel-empty-ink:#fff;display:grid;place-items:center}.list-empty-fallback{position:absolute;inset:0;pointer-events:none}.carousel-empty>span{padding:.08rem .17rem;color:var(--carousel-empty-ink);background:#282442;border:1px solid #8d86a7;border-radius:.06rem;font-size:clamp(14px,.15rem,24px);line-height:1.4}',
  '[data-nav-control] .nav-selection{visibility:hidden;pointer-events:none}[data-nav-control][aria-current="true"] .nav-selection{visibility:visible}',
  '[data-fixed-from]{position:fixed;padding-block-end:var(--safe-bottom)}.overlay:popover-open{display:grid;position:fixed;inset:0;width:100%;height:100%;max-width:none;max-height:none;border:0;padding:0;background:rgba(0,0,0,.6);color:inherit}.menu-panel,.overlay-content,.page-footer-mount{padding-block-end:var(--safe-bottom)}[data-nav-control]{font-size:var(--nav-unit)}',
  '.module[data-viewport-rail]{position:fixed;left:0;right:auto;width:100%}.module[data-viewport-rail="top"]{top:0;bottom:auto}.module[data-viewport-rail="bottom"]{top:calc(100dvh - var(--height) + clamp(0px,calc(var(--stage-height) - 100dvh),1px));bottom:auto}',
  '[data-nav-dialog]{--nav-excess:max(0px,calc(var(--nav-content-bottom) - var(--viewport-height,100dvh)));--nav-lift:min(var(--nav-excess),var(--nav-top-room));--nav-gap-cut:min(var(--nav-original-gap),calc((var(--nav-excess) - var(--nav-lift)) / var(--nav-gaps)));--nav-shrink:calc(var(--nav-gap-cut)*var(--nav-gaps))}[data-nav-dialog] .overlay-layout{height:min(var(--overlay-height),max(var(--viewport-height,100dvh),calc(var(--nav-content-bottom) - var(--nav-lift) - var(--nav-shrink))))}.overlay > [data-dialog-close]{position:absolute;z-index:999;top:var(--dialog-close-top);left:auto;right:max(env(safe-area-inset-right, 0px), var(--dialog-close-right));margin:0}.overlay > [data-dialog-close], .overlay [data-dialog-close]{z-index:999;pointer-events:auto}[data-nav-dialog] [data-dialog-nav]{margin-top:calc(var(--nav-layout-y) - var(--nav-lift));gap:calc(var(--nav-original-gap) - var(--nav-gap-cut));height:calc(var(--height) - var(--nav-shrink))}[data-nav-dialog] [data-dialog-follow]{margin-top:calc(var(--nav-layout-y) - var(--nav-lift) - var(--nav-shrink))}',
  '[data-single-indicator][data-ind-single]{display:grid;place-items:center}[data-ind-active]{position:relative;width:var(--indicator-width);height:var(--indicator-height);pointer-events:none;display:block}',
  ':root{--track-duration:420ms}.carousel-viewport{position:relative;overflow:clip;min-width:0;width:100%;grid-area:1/1}.carousel-track{display:flex;width:100%}.carousel-page{flex:0 0 100%;min-width:0;justify-content:center;box-sizing:border-box}',
  '.menu-panel,.overlay-content,.page-footer-mount,[data-scrollable]{scrollbar-width:none;-ms-overflow-style:none;overflow-x:hidden}.menu-panel::-webkit-scrollbar,.overlay-content::-webkit-scrollbar,.page-footer-mount::-webkit-scrollbar,[data-scrollable]::-webkit-scrollbar{display:none;width:0;height:0}',
  '.menu-toggle,.variant-face,.menu-panel{display:grid;position:relative;width:100%}.variant-face,.menu-panel{min-height:inherit}.screen>.variant-face{place-items:center;min-height:inherit}.module:has(>.menu-toggle){pointer-events:none}.menu-toggle,.menu-panel{pointer-events:auto}.menu-toggle{align-self:start;height:auto;padding:0;border:0;background:none}.menu-panel{position:absolute;inset:var(--menu-offset,0px) auto auto 0;z-index:40;width:var(--menu-width,100%);height:var(--menu-height,auto);max-height:var(--menu-space,var(--viewport-height,100dvh));min-height:0;padding-block-end:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain}.menu-panel[inert]{pointer-events:none}:is([data-viewport-rail],[data-viewport-side],[data-fixed],.module):is(:has(.menu-panel:not([hidden])),:has([data-menu]:not([hidden])),.has-open-menu){z-index:45}[data-selected-art]{opacity:0}[data-tab-group]:not([aria-selected="true"]) [data-selected-art]{opacity:0}[data-tab-group][aria-selected="true"] [data-selected-art]{opacity:1}.tab-indicator{position:absolute;inset:auto 0 0;border-block-end:.03rem solid currentColor;pointer-events:none}',
  'select.module,[data-menu] select{appearance:none;-webkit-appearance:none}[data-menu-open="true"] .menu-toggle [data-menu-arrow],.menu-toggle[aria-expanded="true"] [data-menu-arrow]{opacity:0;visibility:hidden}[data-state="disable" i][data-action]:not([data-page-arrow]),[data-state="disabled" i][data-action]:not([data-page-arrow]),[data-state="disable" i] [data-action]:not([data-page-arrow]),[data-state="disabled" i] [data-action]:not([data-page-arrow]){pointer-events:none;cursor:not-allowed}[data-menu] [data-action][aria-selected="true"] .menu-selected-mark{visibility:visible}[data-menu] [data-action]:not([aria-selected="true"]) .menu-selected-mark{visibility:hidden}',
  '[data-carousel]{touch-action:pan-y}.overlay{position:fixed;inset:0;margin:0;width:auto;min-height:0;display:grid;place-items:center;z-index:50;animation:overlay-in var(--panel-duration) ease;background:rgba(0,0,0,.6)}.overlay-content{position:relative;display:grid;max-height:var(--viewport-height,100dvh);overflow:auto}.overlay:not(.overlay-fullscreen)>.overlay-content{pointer-events:none}.overlay:not(.overlay-fullscreen)>.overlay-content>.overlay-layout{display:grid;position:relative;isolation:isolate;width:var(--overlay-width);height:var(--overlay-height);max-width:100%;max-height:var(--viewport-height,100dvh);pointer-events:none}.overlay:not(.overlay-fullscreen)>.overlay-content>.overlay-layout>.module{grid-area:1/1}:where(.overlay:not(.overlay-fullscreen)>.overlay-content>.overlay-layout>.module:not(.overlay-backdrop)){pointer-events:auto}.sr-only{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);clip-path:inset(50%);white-space:nowrap;border:0}[data-video-inline]{position:absolute;inset:0;z-index:2;background:#000}[data-video-inline] video{width:100%;height:100%;object-fit:contain;display:block}.status{pointer-events:none}.status:empty{display:none}.status:not(:empty){position:fixed;left:50%;transform:translateX(-50%);bottom:max(28px,calc(env(safe-area-inset-bottom,0px) + 20px));z-index:var(--status-layer);box-sizing:border-box;width:max-content;max-width:min(90vw,420px);padding:8px 18px;border-radius:999px;background:rgba(18,20,32,.92);color:var(--status-color);border:1px solid rgba(255,255,255,.24);box-shadow:0 6px 20px rgba(0,0,0,.45);font-size:clamp(14px,.16rem,20px);line-height:1.4;text-align:center;white-space:normal;overflow-wrap:anywhere}.page-footer-mount{max-height:var(--viewport-height,100dvh);overflow:auto;position:absolute;inset:auto 0 0;z-index:2}.is-footer-open [data-fixed],.is-footer-open [data-foreground]{visibility:hidden}@keyframes overlay-in{from{opacity:0}}',
  '/* Overlay geometry (issue #389 SC-B3) */',
  '.module.overlay:not(.overlay-fullscreen){position:fixed;inset:0;margin:0;width:auto;height:auto;min-width:0;min-height:0;max-width:none;max-height:none;display:grid;place-items:center;z-index:50}'
    + '.overlay:not(.overlay-fullscreen){overflow:hidden}'
    + '.overlay:not(.overlay-fullscreen):not([data-width-panel])>.overlay-content{overflow:visible;max-height:none}'
    + '.overlay:not(.overlay-fullscreen):not([data-width-panel])>.overlay-content>.overlay-layout{max-width:none;max-height:none;zoom:min(1,calc(100vw / var(--overlay-width,100vw)),calc(var(--viewport-height,100dvh) / var(--overlay-height,100dvh)))}'
    + '.overlay:not(.overlay-fullscreen)[data-overlay-drawer="right"]{place-items:center end}'
    + '.overlay:not(.overlay-fullscreen)[data-overlay-drawer="right"]>.overlay-content{justify-self:end;margin-left:auto;margin-right:0;max-width:100vw}'
    + '.overlay:not(.overlay-fullscreen)[data-overlay-drawer="right"]>.overlay-content>.overlay-layout{margin-left:auto;margin-right:0}',
  '@media (prefers-reduced-motion:reduce){:root{--screen-duration:0ms;--panel-duration:0ms;--hover-duration:0ms}}',
  '[data-dialog-close]{transform:none;flex-shrink:0}.overlay-backdrop{z-index:0;pointer-events:none}.overlay-content{position:relative;z-index:1}',
  ':root{--intro-nav-delay:320ms;--intro-crystal-delay:440ms;--intro-social-delay:480ms;--intro-slogan-delay:600ms;--intro-flash-delay:700ms;--return-slogan-delay:80ms;--return-flash-delay:180ms;--intro-chrome-duration:500ms;--intro-slogan-duration:650ms;--intro-flash-duration:200ms;--intro-crystal-duration:600ms;--intro-shift:.18rem;--intro-flash-floor:.5}',
].join('\n');

// 富文本 characterStyleOverrides：逐字符求实际生效字体身份。全部字符同一身份时才把该
// 身份作为整段渲染/排版样式；混合/部分覆盖回退节点父样式，绝不拿首字符风格误套整段。
// identities 保留每个真实生效身份供调用方逐个核验（混合覆盖不得跳过 override 冲突）。
// 换族或换字重时不继承旧 fontStyle/fontPostScriptName，避免旧 PS 把新字体/新字重钉死。
export function effectiveTextFont(text) {
  const base = {
    family: text?.fontFamily ?? null,
    weight: text?.fontWeight ?? null,
    style: text?.fontStyle ?? null,
    postScriptName: text?.fontPostScriptName ?? null,
  };
  const characters = typeof text?.characters === 'string' ? text.characters : '';
  const chars = [...characters];
  const overrides = text?.characterStyleOverrides;
  const table = text?.styleOverrideTable || {};
  if (!Array.isArray(overrides) || !overrides.length || !chars.length) {
    return { ...base, uniform: true, mixed: false, source: 'base', identities: [base] };
  }
  const identityOf = (style) => {
    const entry = style && typeof style === 'object' ? style : {};
    const family = entry.fontFamily ?? base.family;
    const weight = entry.fontWeight ?? base.weight;
    const changed = (entry.fontFamily != null && entry.fontFamily !== base.family)
      || (entry.fontWeight != null && entry.fontWeight !== base.weight)
      || (entry.fontStyle != null && entry.fontStyle !== base.style)
      // 仅改 PostScript 名也是换字形身份，不得沿用可能冲突的旧 style。
      || (entry.fontPostScriptName != null && entry.fontPostScriptName !== base.postScriptName);
    const styleValue = entry.fontStyle !== undefined
      ? entry.fontStyle
      : changed ? null : base.style;
    const psValue = entry.fontPostScriptName !== undefined
      ? entry.fontPostScriptName
      : changed ? null : base.postScriptName;
    return {
      family,
      weight,
      style: styleValue ?? null,
      postScriptName: psValue ?? null,
    };
  };
  const identityKey = (id) => JSON.stringify([id.family, id.weight, id.style, id.postScriptName]);
  const identities = [];
  const seen = new Set();
  let common = null;
  let mixed = false;
  // Figma overrides 数组可能按 UTF-16 code unit 长度（含代理对拆成两项）传递，也可能
  // 按完整码点长度传递。以 overrides.length 与两种长度对比区分，绝不盲目把一种当另一种。
  const unitsIndexed = overrides.length === characters.length && characters.length !== chars.length;
  if (unitsIndexed) {
    let unitIndex = 0;
    for (const ch of chars) {
      const styleId = overrides[unitIndex] || 0;
      const style = styleId ? (table[styleId] || table[String(styleId)] || {}) : {};
      const identity = identityOf(style);
      const key = identityKey(identity);
      if (!seen.has(key)) { seen.add(key); identities.push(identity); }
      if (!common) common = identity;
      else if (common.family !== identity.family || common.weight !== identity.weight
        || common.style !== identity.style || common.postScriptName !== identity.postScriptName) {
        mixed = true;
      }
      unitIndex += ch.length;
    }
  } else {
    for (let i = 0; i < chars.length; i += 1) {
      const styleId = overrides[i] || 0;
      const style = styleId ? (table[styleId] || table[String(styleId)] || {}) : {};
      const identity = identityOf(style);
      const key = identityKey(identity);
      if (!seen.has(key)) { seen.add(key); identities.push(identity); }
      if (!common) common = identity;
      else if (common.family !== identity.family || common.weight !== identity.weight
        || common.style !== identity.style || common.postScriptName !== identity.postScriptName) {
        mixed = true;
      }
    }
  }
  if (!common || mixed) return { ...base, uniform: false, mixed: true, source: 'mixed', identities };
  return { ...common, uniform: true, mixed: false, source: 'override', identities };
}

function textAppearance(text, box, reset = false, variationSettings = '', textFont = null) {
  let css = reset ? 'background-image:none;-webkit-background-clip:border-box;background-clip:border-box;'
    + '-webkit-text-fill-color:currentColor;color:inherit;text-shadow:none;filter:none;-webkit-text-stroke:0;paint-order:normal;'
    + 'font-variation-settings:normal;' : '';
  const weight = textFont ? textFont.weight : text.fontWeight;
  if (Number.isFinite(weight)) css += 'font-weight:' + weight + ';';
  if (variationSettings) css += 'font-variation-settings:' + variationSettings + ';';
  const styleSource = textFont ? (textFont.style ?? textFont.postScriptName) : (text.fontStyle ?? text.fontPostScriptName);
  css += /italic/i.test(String(styleSource ?? '')) ? 'font-style:italic;' : reset ? 'font-style:normal;' : '';
  const color = text.color;
  const stops = color?.gradientStops ?? [];
  const uniformInk = reset && stops.length > 0 && stops.every((stop) => rgb(stop.color) === rgb(stops[0].color))
    ? stops[0].color : null;
  const ink = uniformInk ?? color;
  const gradient = !uniformInk && String(color?.type ?? '').startsWith('GRADIENT') ? linearGradient(color, box) : null;
  if (gradient) css += 'background-image:' + gradient + ';-webkit-background-clip:text;background-clip:text;color:transparent;';
  else if ([ink?.r, ink?.g, ink?.b].every(Number.isFinite)) css += '--ink:rgb(' + [ink.r, ink.g, ink.b].map((value) => Math.round(Math.max(0, Math.min(1, value)) * 255)).join(' ')
    + ' / ' + paintAlpha(ink, ink.opacity) + ');color:var(--ink);';
  const firstStroke = text.strokes?.[0];
  const strokeColor = firstStroke?.type === 'SOLID' ? rgb(firstStroke.color, firstStroke.opacity) : null;
  if (strokeColor && Number.isFinite(text.strokeWeight) && text.strokeWeight > 0) {
    css += '-webkit-text-stroke:' + text.strokeWeight / 200 + 'rem ' + strokeColor + ';paint-order:stroke fill;';
  }
  const shadows = (text.effects ?? []).filter((effect) => effect.type === 'DROP_SHADOW' || effect.type === 'INNER_SHADOW');
  const blur = (text.effects ?? []).find((effect) => effect.type === 'LAYER_BLUR' && Number.isFinite(effect.radius));
  if (blur) css += 'filter:blur(' + blur.radius / 200 + 'rem);';
  const shadowCss = shadows.map((effect) => {
    const ink = rgb(effect.color);
    if (!ink) return null;
    return (effect.offset?.x ?? 0) / 200 + 'rem ' + (effect.offset?.y ?? 0) / 200 + 'rem ' + (effect.radius ?? 0) / 200 + 'rem ' + ink;
  }).filter(Boolean).join(',');
  if (shadowCss && !blur) css += gradient ? 'filter:drop-shadow(' + shadowCss + ');' : 'text-shadow:' + shadowCss + ';';
  return css;
}

function rule(node, parent, key, index, family, asset, cover = false, gridChildren = [], design = {}, decorativeImg = false, fixUnit = false, pointerEvents = undefined, shapePrimitive = false, rotation = null, textVariation = '', textFont = null) {
  const box = node.role === 'sec' ? null
    : (parent && node.parentId !== parent.id && node.pageBox && parent.pageBox
      ? { x: node.pageBox.x - parent.pageBox.x, y: node.pageBox.y - parent.pageBox.y, w: node.pageBox.w, h: node.pageBox.h }
      : node.parentBox);
  const filters = [];
  const layout = node.layout ?? {};
  const edge = { MIN: 'start', MAX: 'end', CENTER: 'center', SPACE_BETWEEN: 'space-between', BASELINE: 'baseline' };
  const size = (property, value) => {
    if (!Number.isFinite(value)) return '';
    if (!fixUnit) return '--' + property + ':' + value / 200 + 'rem;' + property + ':var(--' + property + ');';
    const number = value / 200;
    return '--fix-n-' + property + ':' + number + ';--' + property + ':calc(var(--fix-n-' + property + ') * var(--fix-unit));' + property + ':var(--' + property + ');';
  };
  const frame = rotation ? rotation.size : box;
  // 内联形状原语（shapePrimitive，真实稿 C3 修复）：叶子原语没有自动布局参与语义——
  // 父容器里其它命名兄弟按稿上坐标绝对摆放时，原语留在 flex/grid 流里会落到流起点
  // （真稿里导航竖分隔线跑进「进入官网」按钮重叠区）。一律按 parentBox 设计坐标绝对
  // 定位，与稿一致；原语本身无内容流贡献，不参与 itemSpacing 分摊。
  if (shapePrimitive && parent) {
    return '.' + key + '{' + size('width', box?.w) + size('height', box?.h) + '--layer:' + index + ';z-index:var(--layer);'
      + 'position:absolute;' + size('left', box?.x) + size('top', box?.y) + '}\n';
  }
  let css = size('width', frame?.w) + size('height', frame?.h) + '--layer:' + index + ';z-index:var(--layer);'
    + (pointerEvents === 'auto' ? 'pointer-events:auto;' : (decorativeImg || pointerEvents === 'none' ? 'pointer-events:none;' : ''));
  const mode = layout.layoutMode ?? ({ row:'HORIZONTAL', column:'VERTICAL', grid:'GRID' }[node.dataBinding?.layout?.mode]);
  if (['HORIZONTAL','VERTICAL'].includes(mode)) {
    css += 'display:flex;flex-direction:' + (mode === 'HORIZONTAL' ? 'row' : 'column') + ';';
    if (layout.layoutWrap === 'WRAP') css += 'flex-wrap:wrap;';
    if (edge[layout.primaryAxisAlignItems]) css += 'justify-content:' + edge[layout.primaryAxisAlignItems] + ';';
    if (edge[layout.counterAxisAlignItems]) css += 'align-items:' + edge[layout.counterAxisAlignItems] + ';';
  } else if (mode === 'GRID') {
    css += 'display:grid;align-content:start;';
    const boxes = gridChildren.map((c) => c.parentBox).filter((b) => b && Number.isFinite(b.x) && Number.isFinite(b.y) && b.w > 0 && b.h > 0);
    if (boxes.length >= 2) {
      const minY = Math.min(...boxes.map((b) => b.y));
      const row0 = boxes.filter((b) => Math.abs(b.y - minY) <= 4).sort((a, b) => a.x - b.x);
      const cols = Math.max(1, row0.length);
      css += 'grid-template-columns:repeat(' + cols + ',max-content);';
      if (row0.length >= 2) {
        const colGap = Math.max(0, row0[1].x - (row0[0].x + row0[0].w));
        css += size('column-gap', colGap);
      }
      const nextRow = boxes.filter((b) => b.y > minY + 4).sort((a, b) => a.y - b.y);
      if (nextRow.length && row0.length) {
        const rowGap = Math.max(0, nextRow[0].y - (row0[0].y + row0[0].h));
        css += size('row-gap', rowGap);
      }
    }
  } else css += 'display:grid;';
  if (layout.itemSpacing >= 0) css += size('gap', layout.itemSpacing);
  const negSpacing = ['HORIZONTAL','VERTICAL'].includes(mode) && layout.itemSpacing < 0
    ? '.' + key + '>:not(template){flex-shrink:0}.' + key + '>:not(template)+:not(template){margin-' + (mode === 'HORIZONTAL' ? 'left' : 'top') + ':' + (layout.itemSpacing / 200) + 'rem}\n' : '';
  if (node.clipsContent && node.role !== 'scroll') css += 'overflow:clip;';
  if (node.role === 'scroll') css += 'overflow:auto;overscroll-behavior:contain;';
  for (const side of ['Top','Right','Bottom','Left']) css += size('padding-' + side.toLowerCase(), layout['padding' + side]);
  if (node.role === 'sec') {
    if (Number.isFinite(node.box?.w)) css += '--stage-width:' + node.box.w / 200 + 'rem;';
    if (Number.isFinite(node.box?.h)) css += '--stage-height:' + node.box.h / 200 + 'rem;';
  } else if (node.role === 'bg' || cover === true) css += 'position:absolute;inset:0;width:100%;height:100%;z-index:-1;';
  else if (cover === 'below') css += 'position:absolute;left:0;right:0;width:100%;top:' + ((box?.y ?? 0) / 200) + 'rem;bottom:0;height:auto;z-index:-1;';
  else if (box && node.role === 'fix') {
    css += 'position:fixed;';
    const horizontal = layout.constraints?.horizontal;
    const vertical = layout.constraints?.vertical;
    const designWidth = Number.isFinite(design.w) ? design.w : null;
    if (horizontal === 'CENTER' && designWidth && Math.abs(box.x + box.w / 2 - designWidth / 2) <= designWidth * 0.05) css += 'left:0;right:0;width:100vw;';
    else if (designWidth && box.x + box.w >= designWidth * 0.9) css += size('right', Math.max(0, designWidth - box.x - box.w));
    else css += size('left', box.x);
    if (vertical === 'BOTTOM') css += 'top:auto;bottom:0;';
    else if (vertical === 'CENTER') {
      const gap = design.h - box.y - box.h;
      const isBottomAligned = Number.isFinite(gap) && box.y > design.h / 2 && Math.abs(gap) <= 1;
      css += isBottomAligned ? 'top:auto;' + size('bottom', gap) : 'top:calc((100dvh - var(--height)) / 2);';
    }
    else css += size('top', box.y);
  }
  else if (box && (node.part === 'foreground' || layout.layoutPositioning === 'ABSOLUTE')) css += 'position:absolute;' + size('left', box.x) + size('top', box.y);
  else if (box && !['HORIZONTAL', 'VERTICAL','GRID'].includes(parent?.layout?.layoutMode) && !parent?.dataBinding?.layout) {
    // 画布根孤儿（parent=null、非 modal/fix/nav）：parentBox 是相对画布根的全局坐标，
    // 网格流内 margin 会把 sec 推走（issue #231-2）。脱离文档流绝对定位，坐标仍按
    // 全局设计坐标还原（多落到屏外，与稿一致；D02 追溯不丢节点）。
    if (!parent) css += 'position:absolute;' + size('left', box.x) + size('top', box.y);
    else css += 'grid-area:1/1;align-self:start;justify-self:start;' + size('margin-left', box.x) + size('margin-top', box.y);
  }
  if (node.text) {
    if (node.input?.kind || node.role === 'input' || parent?.role === 'input') {
      const ink = node.text.color?.gradientStops?.[0]?.color ?? node.text.color;
      const placeholder = rgb(ink, ink?.opacity);
      if (placeholder) css += '--placeholder-color:' + placeholder + ';';
    }
    css += size('font-size', node.text.fontSize) + size('line-height', node.text.lineHeight) + size('letter-spacing', node.text.letterSpacing);
    if (Number.isFinite(node.text.lineHeightPercent)) css += '--leading:' + node.text.lineHeightPercent + '%;line-height:var(--leading);';
    if (family) css += 'font-family:var(--' + family + ');';
    const vAlign = { CENTER: 'center', BOTTOM: 'end' }[node.text.vAlign];
    if (vAlign && Number.isFinite(box?.h) && Number.isFinite(node.text.fontSize) && box.h > node.text.fontSize * 1.2) css += 'display:flex;flex-direction:column;justify-content:' + vAlign + ';';
    const align = { LEFT:'left', RIGHT:'right', CENTER:'center', JUSTIFIED:'justify' }[node.text.align];
    if (align) css += 'text-align:' + align + ';';
    css += textAppearance(node.text,box,false,textVariation,textFont);
    if (String(node.text.color?.type ?? '').startsWith('GRADIENT') && linearGradient(node.text.color,box)
      && node.text.lineHeight === node.text.fontSize) css += 'top:' + node.text.fontSize * (3 / 130) / 200 + 'rem;';
    if (node.text.truncation === 'ENDING') css += 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
    else if (!rotation && typeof node.text.characters === 'string' && !node.text.characters.includes('\n') && Number.isFinite(box?.h) && Number.isFinite(node.text.fontSize) && box.h < node.text.fontSize * 1.85) {
      css += 'white-space:pre;width:max-content;min-width:var(--width);';
    }
    const textTransform = { UPPER:'uppercase', LOWER:'lowercase', TITLE:'capitalize' }[node.text.textCase];
    if (textTransform) css += 'text-transform:' + textTransform + ';';
  }
  if (rotation) css += rotationDeclarations(rotation, size);
  const localArt = asset?.box && node.pageBox && node.role !== 'bg' && !cover ? '.' + key + '>.art{inset:auto;' + size('left', asset.box.x - node.pageBox.x)
    + size('top', asset.box.y - node.pageBox.y) + size('width', asset.box.w) + size('height', asset.box.h) + 'max-width:none;}\n' : '';
  return '.' + key + '{' + css + '}\n' + negSpacing + localArt;
}

// SC-B1：首屏保持 heroKvCover 原语义（含 below-rail）；后续屏只提升真正满画布的
// mode=full kv 背景层，绝不扩大 below-rail。结构门槛（满画布、无文字/交互子树、
// 非透明裁切/嵌入海报）复用 heroKvCover，两处调用必须走同一判定。
function screenBackdropKv(node, section, children, sectionIndex, descendants) {
  if (sectionIndex === 0) return heroKvCover(node, section, children, sectionIndex, descendants);
  if (node?.role !== 'kv') return false;
  const decision = heroKvCover(node, section, children, 0, descendants);
  return decision && decision.mode === 'full' ? decision : false;
}

export function coversCanvas(box, stage) {
  return Boolean(box && stage && stage.w > 0 && stage.h > 0
    && Math.abs(box.x) <= 1 && Math.abs(box.y) <= 1
    && Math.abs(box.x + box.w - stage.w) <= 1 && Math.abs(box.y + box.h - stage.h) <= 1);
}

function nodeOpacityOf(node) {
  if (Number.isFinite(node?.style?.opacity)) return node.style.opacity;
  if (Number.isFinite(node?.opacity)) return node.opacity;
  return 1;
}

function isOpaqueFill(fill, nodeOpacity = 1) {
  if (!fill || fill.visible === false) return false;
  const fillOpacity = Number.isFinite(fill.opacity) ? fill.opacity : 1;
  const effectiveOpacity = nodeOpacity * fillOpacity;
  if (fill.type === 'SOLID') {
    const colorAlpha = Number.isFinite(fill.color?.a) ? fill.color.a : 1;
    return effectiveOpacity * colorAlpha >= 0.99;
  }
  if (Array.isArray(fill.gradientStops) && fill.gradientStops.length > 0) {
    return fill.gradientStops.every((stop) => effectiveOpacity * (Number.isFinite(stop?.color?.a) ? stop.color.a : 1) >= 0.99);
  }
  if (fill.type === 'IMAGE') return effectiveOpacity >= 0.99;
  const colorAlpha = Number.isFinite(fill.color?.a) ? fill.color.a : 1;
  return effectiveOpacity * colorAlpha >= 0.99;
}

export function hasOpaqueFill(node, parentOpacity = 1) {
  if (!node) return false;
  const effectiveOpacity = parentOpacity * nodeOpacityOf(node);
  if (effectiveOpacity < 0.99) return false;
  const fills = [...(node.fills ?? []), ...(node.style?.fills ?? [])];
  return fills.some((fill) => isOpaqueFill(fill, effectiveOpacity));
}

function isOpaqueCanvasBg(child, frame, stage, modalOpacity = 1) {
  if (!child || child.role !== 'bg' || child.why === 'ref') return false;
  if (child.visible === false || child.designVisible === false) return false;
  const box = child.parentBox && frame
    ? { x: frame.x + child.parentBox.x, y: frame.y + child.parentBox.y, w: child.parentBox.w, h: child.parentBox.h }
    : null;
  if (!coversCanvas(box, stage)) return false;
  const effectiveOpacity = modalOpacity * nodeOpacityOf(child);
  if (effectiveOpacity < 0.99) return false;
  const fills = [...(child.fills ?? []), ...(child.style?.fills ?? [])];
  if (fills.length > 0) return fills.some((fill) => isOpaqueFill(fill, effectiveOpacity));
  return child.transparent !== true;
}

function isFullscreenNavDialog(node, children = [], collectChildren = null) {
  if (node?.navDialog === true) return true;
  const navClose = children.find((child) => child.action?.type === 'close-modal');
  if (!navClose) return false;
  const kidsOf = typeof collectChildren === 'function' ? collectChildren : (item) => item?.children ?? [];
  return children.some((child) => child.layout?.layoutMode === 'VERTICAL'
    && child.layout.itemSpacing >= 0
    && (kidsOf(child) ?? []).filter((item) => item.action?.type === 'go-section').length >= 2);
}

function visibleNonRef(item) {
  return Boolean(item) && item.visible !== false && item.designVisible !== false
    && item.why !== 'ref' && item.why !== 'invisible'
    && item.why !== 'slice-child' && item.why !== 'fixed-asset-child';
}

export function floatingVideoRelativeBox(modal, target, collectChildren = null) {
  if (!modal || !target) return null;
  const kidsOf = typeof collectChildren === 'function' ? collectChildren : (item) => item?.children ?? [];
  const tokenOf = (item) => (item && item.id != null ? String(item.scope ?? '') + '\0' + String(item.id) : item);
  const visit = (node, ox, oy, path, depth) => {
    if (depth > 512) return null;
    for (const child of kidsOf(node) ?? []) {
      if (!child) continue;
      const token = tokenOf(child);
      if (path.has(token)) continue;
      const box = child.parentBox;
      if (!box || !Number.isFinite(box.x) || !Number.isFinite(box.y)) continue;
      const x = ox + box.x, y = oy + box.y;
      if (child === target || (child.id != null && child.id === target.id && String(child.scope ?? '') === String(target.scope ?? ''))) {
        if (![box.w, box.h].every((value) => Number.isFinite(value) && value > 0)) return null;
        return { x, y, w: box.w, h: box.h };
      }
      const next = new Set(path);
      next.add(token);
      const found = visit(child, x, y, next, depth + 1);
      if (found) return found;
    }
    return null;
  };
  return visit(modal, 0, 0, new Set([tokenOf(modal)]), 0);
}

/**
 * issue #329：悬浮视频播放器弹窗识别。
 * 只认 modal，排除全屏导航弹窗与非 ref/ 满铺不透明背景；以已解析 action.type 为准，
 * 要求唯一可见 hot/play-video 与 close-modal，除播放器、关闭控件子树及 ref/ 外无其他
 * 独立内容；播放器矩形相对 modal 有效、不越界且至少一维留出 >1px（拒绝满铺）。
 * 命中返回播放器节点，否则 null。
 */
export function floatingVideoPlayer(node, children = [], stage, collectChildren = null) {
  if (node?.role !== 'modal' || !stage || !visibleNonRef(node)) return null;
  const kidsOf = typeof collectChildren === 'function' ? collectChildren : (item) => item?.children ?? [];
  const visibleKids = (item) => (kidsOf(item) ?? []).filter(visibleNonRef);
  if (isFullscreenNavDialog(node, (children ?? []).filter(visibleNonRef), visibleKids)) return null;
  const frame = node.parentBox ?? node.box;
  const modalOpacity = nodeOpacityOf(node);
  if ((children ?? []).some((child) => isOpaqueCanvasBg(child, frame, stage, modalOpacity))) return null;
  const modalBox = node.box ?? node.parentBox;
  if (!modalBox || ![modalBox.w, modalBox.h].every((value) => Number.isFinite(value) && value > 0)) return null;
  const all = [];
  const seen = new Set();
  const nodeToken = (item) => (item?.id != null ? String(item.scope ?? '') + '\0' + String(item.id) : item);
  const walk = (list) => {
    for (const item of list ?? []) {
      if (!item || !visibleNonRef(item)) continue;
      const token = nodeToken(item);
      if (seen.has(token)) continue;
      seen.add(token);
      all.push(item);
      walk(kidsOf(item));
    }
  };
  walk(children);
  const players = all.filter((item) => item.role === 'hot' && item.action?.type === 'play-video');
  const closes = all.filter((item) => item.action?.type === 'close-modal');
  if (players.length !== 1 || closes.length !== 1) return null;
  const [player] = players;
  const [close] = closes;
  const allowed = new Set();
  const allowSubtree = (root, guard = new Set()) => {
    if (!root || !visibleNonRef(root)) return;
    const token = nodeToken(root);
    if (guard.has(token)) return;
    guard.add(token);
    allowed.add(root);
    for (const child of kidsOf(root) ?? []) allowSubtree(child, guard);
  };
  allowSubtree(player);
  allowSubtree(close);
  const hasVisibleFill = (item) => {
    const fills = [...(item.fills ?? []), ...(item.style?.fills ?? [])];
    return fills.some((fill) => {
      if (!fill || fill.visible === false) return false;
      const opacity = Number.isFinite(fill.opacity) ? fill.opacity : 1;
      if (fill.type === 'IMAGE') return opacity > 0.01;
      if (Array.isArray(fill.gradientStops) && fill.gradientStops.length) {
        return opacity > 0.01 && fill.gradientStops.some((stop) => (Number.isFinite(stop?.color?.a) ? stop.color.a : 1) > 0.01);
      }
      const alpha = Number.isFinite(fill.color?.a) ? fill.color.a : 1;
      return opacity * alpha > 0.01;
    });
  };
  const hasVisibleStroke = (item) => {
    const style = item.style ?? {};
    const weight = Number.isFinite(style.strokeWeight) ? style.strokeWeight : item.strokeWeight;
    const color = style.strokeColor ?? item.strokeColor;
    return Number.isFinite(weight) && weight > 0 && Boolean(color) && (Number.isFinite(color.a) ? color.a : 1) > 0.01;
  };
  const structuralRoles = new Set(['grp', 'panel', 'content', 'wrapper', 'modal', 'sec']);
  const independentContent = (item) => Boolean(
    item.text?.characters?.trim()
    || item.action
    || hasVisibleFill(item)
    || hasVisibleStroke(item)
    || item.type === 'TEXT'
    || (item.role && !structuralRoles.has(item.role))
  );
  if (all.some((item) => !allowed.has(item) && independentContent(item))) return null;
  const box = floatingVideoRelativeBox(node, player, collectChildren);
  if (!box || ![box.x, box.y, box.w, box.h].every(Number.isFinite) || !(box.w > 0) || !(box.h > 0)) return null;
  if (box.x < -1 || box.y < -1 || box.x + box.w > modalBox.w + 1 || box.y + box.h > modalBox.h + 1) return null;
  if (!(modalBox.w - box.w > 1 || modalBox.h - box.h > 1)) return null;
  return player;
}

export function fullscreenModal(node, children = [], stage, collectChildren = null) {
  if (node?.role !== 'modal' || !stage) return false;
  const frame = node.parentBox ?? node.box;
  const modalOpacity = nodeOpacityOf(node);
  // ref/ 参照层不参与判定：ref/背景 是设计稿画遮罩的参照矩形，渲染时被跳过。
  // 透明全画布框本身也不足以判为全屏实底，必须具备：自身不透明填充、
  // 非 ref/ 满铺不透明背景层（均需乘入节点与父级 style.opacity），或明确的全屏导航弹窗语义。
  if (children.some((child) => isOpaqueCanvasBg(child, frame, stage, modalOpacity))) return true;
  if (!coversCanvas(frame, stage)) return false;
  // issue #329：悬浮视频弹窗即使 modal 根带填充也走透明 .overlay 遮罩路径，根填充不外显；
  // 在自身不透明填充判定前命中，避免被当成全屏实底吞掉页面透视。
  if (floatingVideoPlayer(node, children, stage, collectChildren)) return false;
  if (hasOpaqueFill(node)) return true;
  return isFullscreenNavDialog(node, children, collectChildren);
}

export function visibleBackdrop(node, children, stage) {
  const frame = node.parentBox ?? node.box;
  const covered = children.some((child) => child.role === 'bg' && coversCanvas(child.parentBox && frame
    ? { x: frame.x + child.parentBox.x, y: frame.y + child.parentBox.y, w: child.parentBox.w, h: child.parentBox.h } : null, stage));
  const fills = [...(node.fills ?? []), ...(node.style?.fills ?? [])];
  return covered || fills.some((fill) => fill.visible !== false && (fill.opacity ?? fill.color?.a ?? 1) > 0.01);
}

export function widthPanelArtwork(modal, { stage, frame, nodes, assets, available, collectChildren, domIdOf } = {}) {
  if (!modal || !stage?.w || !stage?.h || !frame) return null;
  if (Math.abs(frame.w - stage.w) > 1 || !coversCanvas(frame, stage)) return null;
  if (modal.action?.type === 'play-video') return null;
  const rawByRef = new Map();
  for (const item of nodes ?? []) if (item.scope === modal.scope) rawByRef.set(item.id, item);
  const sameRef = (item, target) => Boolean(item && target && item.id === target.id && item.scope === target.scope);
  const visibleNode = (item) => {
    let current = item;
    const seen = new Set();
    while (current && !sameRef(current, modal)) {
      if (seen.has(current.id)) return false;
      seen.add(current.id);
      if (current.visible === false || current.designVisible === false || current.hidden === true
        || ['ref', 'invisible'].includes(current.why)
        || current.style?.display === 'none' || current.style?.visibility === 'hidden'
        || Number(current.style?.opacity) <= 0 || Number(current.opacity) <= 0) return false;
      current = rawByRef.get(current.parentId);
    }
    return true;
  };
  const boxOf = (item) => {
    if (!item?.parentBox) return null;
    let x = 0;
    let y = 0;
    let current = item;
    const seen = new Set();
    while (current && !sameRef(current, modal)) {
      if (seen.has(current.id) || !current.parentBox) return null;
      seen.add(current.id);
      x += current.parentBox.x;
      y += current.parentBox.y;
      current = rawByRef.get(current.parentId);
    }
    return { x, y, w: item.parentBox.w, h: item.parentBox.h };
  };
  let video = false;
  const candidates = [];
  const walk = (items) => {
    for (const item of items ?? []) {
      if (!item || sameRef(item, modal) || !visibleNode(item)) continue;
      const isAvailable = typeof available === 'function' ? available(item) : false;
      const painted = Boolean(assets?.has(item.id)) && (isAvailable ? ['img', 'bg'].includes(item.role) : !item.role);
      if (isAvailable && item.action?.type === 'play-video') video = true;
      if (painted) {
        const box = boxOf(item);
        if (box && box.w > 0 && box.h > 0
          && Math.abs(box.x) <= 1 && Math.abs(box.x + box.w - stage.w) <= 1) {
          const domId = typeof domIdOf === 'function' ? domIdOf(item) : null;
          if (domId) candidates.push({ node: item, box, domId });
        }
      }
      if (isAvailable && typeof collectChildren === 'function') walk(collectChildren(item));
    }
  };
  walk(typeof collectChildren === 'function' ? collectChildren(modal) : []);
  if (video || !candidates.length) return null;
  return candidates[0];
}

export function soleCornerClose(children, modal, collect) {
  const found = [];
  const walk = (nodes, origin, depth) => {
    for (const child of nodes ?? []) {
      const box = child.parentBox;
      const at = { x: origin.x + (box?.x ?? 0), y: origin.y + (box?.y ?? 0), w: box?.w ?? 0, h: box?.h ?? 0 };
      if (child.action?.type === 'close-modal') found.push({ child, box: at });
      else if (depth < 1) walk(collect(child), { x: at.x, y: at.y }, depth + 1);
    }
  };
  walk(children, { x: 0, y: 0 }, 0);
  const host = modal.box ?? modal.parentBox;
  const corner = found.filter(({ box }) => host && box.h > 0 && box.y <= host.h * 0.28 && host.w - (box.x + box.w) <= Math.max(host.w * 0.18, 120));
  return corner.length === 1 ? corner[0] : null;
}

function panelIsCentered(nodes, modal) {
  const boxes = nodes.map((item) => item.parentBox).filter((box) => box?.w > 0 && box.h > 0);
  if (!boxes.length || !(modal.box?.w > 0)) return false;
  const left = Math.min(...boxes.map((box) => box.x));
  const right = Math.max(...boxes.map((box) => box.x + box.w));
  const mid = (left + right) / 2;
  return right - left < modal.box.w * 0.92 && Math.abs(mid - modal.box.w / 2) <= modal.box.w * 0.12;
}

export function instancePageBox(node, root, owner, resolveParent) {
  const result = { ...node.box, x: 0, y: 0 };
  const seen = new Set();
  for (let current = node; ref(current) !== ref(root); current = resolveParent(current)) {
    requireAssets(current?.parentBox && !seen.has(current.id), '实例坐标祖先链断开：' + node.id);
    seen.add(current.id);
    result.x += current.parentBox.x;
    result.y += current.parentBox.y;
  }
  requireAssets([result.x - (node.box.x - root.box.x), result.y - (node.box.y - root.box.y)].every((delta) => Math.abs(delta) < .001)
    && owner.pageBox && ['w','h'].every((side) => result[side] > 0), '实例坐标与画布几何不符：' + node.id);
  return { ...result, x: result.x + owner.pageBox.x, y: result.y + owner.pageBox.y };
}

export function rejectVariantCycle(chain, setId, source) {
  if (setId && chain?.has(setId)) throw new Error('状态变体无法展开：' + source + ' / ' + setId);
}


function playVideoDeclaration(videos, key) {
  if (typeof key !== 'string' || !key.trim()) return null;
  if (!videos || typeof videos !== 'object' || Array.isArray(videos)) return null;
  if (!Object.hasOwn(videos, key)) return null;
  const entry = videos[key];
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
  if (!Object.hasOwn(entry, 'url')) return null;
  const url = entry.url;
  if (url === null) return { url: null };
  if (typeof url !== 'string' || !url.trim()) return null;
  let address;
  try { address = new URL(url); } catch { return null; }
  if (!['http:', 'https:'].includes(address.protocol) || address.username || address.password) return null;
  return { url };
}

export function buildPage({ baseLanguage, ends, inventories, manifest, pairing, tabDeclarations = [], componentInputs = [], obligations = null, assetsRoot = '', dataContract = null, videos = {} }) {
  const tabBindings = resolveTabBindings(Object.fromEntries(ends.map((end) => [end, inventories[end]])), tabDeclarations, baseLanguage, obligations);
  const shared = new Map();
  for (const { pcId, mobileId, key } of pairing.paired ?? []) {
    shared.set('pc:' + pcId, 'paired-' + sha256Hex(key).slice(0, 16));
    shared.set('mobile:' + mobileId, 'paired-' + sha256Hex(key).slice(0, 16));
  }
  const slug = (end, node) => (node.role ?? 'panel') + '-' + sha256Hex([end, node.scope, node.id]).slice(0, 16);
  const faces = new Map();
  const varFaces = [];
  const fontCss = new Set();
  const aliasesByFace = new Map();
  const fontVariableValues = new Map();
  const fontIdentityCache = new Map();
  const fontBytesCache = new Map();
  const aliasFont = new Map();
  const faceFonts = new Map();
  const identityForFont = (font) => {
    if (!assetsRoot) return null;
    if (fontIdentityCache.has(font.sha256)) return fontIdentityCache.get(font.sha256);
    const file = join(assetsRoot, font.path);
    requireAssets(existsSync(file), 'C1 字体文件缺失：' + font.sha256.slice(0, 12));
    const bytes = readFileSync(file);
    const identity = inspectFontBytes(bytes);
    requireAssets(identity.sha256 === font.sha256, 'C1 字体摘要与文件不符：' + font.sha256.slice(0, 12));
    fontIdentityCache.set(font.sha256, identity);
    fontBytesCache.set(font.sha256, bytes);
    return identity;
  };
  for (const font of manifest.fonts) {
    const alias = 'type-' + font.sha256.slice(0, 16);
    const extension = font.path.split('.').at(-1);
    const axis = ends.flatMap((end) => Object.values(inventories[end].fonts?.resources ?? {}))
      .find((resource) => resource.digest === 'sha256:' + font.sha256)?.axes?.wght;
    const identity = identityForFont(font);
    aliasFont.set(alias, { font, identity, bytes: fontBytesCache.get(font.sha256) ?? null });
    for (const face of font.faces) {
      const weight = Number(face.split('/').at(-1));
      requireAssets(Number.isInteger(weight) && weight >= 1 && weight <= 1000 && /^css\/font\/[a-f0-9]{64}\.(otf|ttf|woff2?)$/.test(font.path), '字体字重或路径无效');
      if (axis && Number.isFinite(axis.min) && Number.isFinite(axis.max)) {
        varFaces.push({ family: face.slice(0, face.lastIndexOf('/')), face, min: axis.min, max: axis.max, alias, digest: font.sha256, identity,
          bytes: fontBytesCache.get(font.sha256) ?? null });
      }
      fontCss.add('@font-face{font-family:' + alias + ';src:url("' + font.path.slice(4) + '") format("'
        + ({ otf:'opentype', ttf:'truetype' }[extension] ?? extension) + '");font-weight:' + fontWeightDescriptor(weight, axis) + ';font-display:swap}');
    }
    for (const entry of font.faceStacks ?? font.faces.map((face) => ({ face, order: 0 }))) {
      const stack = aliasesByFace.get(entry.face) ?? new Map();
      stack.set(entry.order, alias);
      aliasesByFace.set(entry.face, stack);
    }
  }
  for (const [face, ordered] of aliasesByFace) {
    const orderedAliases = [...ordered].sort(([left], [right]) => left - right).map(([, alias]) => alias)
      .filter((alias, index, all) => all.indexOf(alias) === index);
    const stack = orderedAliases.map((alias) => {
      const entry = aliasFont.get(alias);
      return { alias, digest: entry?.font?.sha256 ?? null, identity: entry?.identity ?? null, bytes: entry?.bytes ?? null };
    });
    const variable = stack.length > 1 ? 'font-stack-' + sha256Hex(face).slice(0, 16) : stack[0]?.alias;
    faces.set(face, variable);
    fontVariableValues.set(variable, orderedAliases.join(',') + ',sans-serif');
    const first = stack[0];
    faceFonts.set(face, { alias: first?.alias ?? null, digest: first?.digest ?? null, identity: first?.identity ?? null, resources: stack });
  }
  // varFaces 的跨字重覆盖同样绑定 B3/C1 已选顺序的完整资源栈。
  for (const vf of varFaces) {
    const bound = faceFonts.get(vf.face);
    vf.resources = bound?.resources?.length ? bound.resources : [{ alias: vf.alias, digest: vf.digest, identity: vf.identity, bytes: vf.bytes ?? null }];
  }
  const variationCache = new Map();
  const effectiveFontCache = new WeakMap();
  const effectiveFontOf = (node) => {
    const text = node?.text;
    if (!text) return null;
    if (effectiveFontCache.has(text)) return effectiveFontCache.get(text);
    const font = effectiveTextFont(text);
    effectiveFontCache.set(text, font);
    return font;
  };
  const fontVariationOf = (node) => {
    const text = node?.text;
    if (!text) return { applied: false, variationSettings: '', resolution: null, binding: null, effectiveFont: null };
    const effectiveFont = effectiveFontOf(node);
    const weight = effectiveFont.weight ?? 400;
    const faceKey = effectiveFont.family + '/' + weight;
    const exact = faceFonts.get(faceKey);
    const varFace = exact ? null : varFaces.find((vf) => vf.family === effectiveFont.family && weight >= vf.min && weight <= vf.max);
    const binding = exact ?? (varFace ? { alias: varFace.alias, digest: varFace.digest, identity: varFace.identity, resources: varFace.resources } : null);
    if (!binding?.identity) return { applied: false, variationSettings: '', resolution: null, binding, effectiveFont };
    const cacheKey = [binding.digest, binding.alias, effectiveFont.family, text.fontSize, weight,
      effectiveFont.style ?? '', effectiveFont.postScriptName ?? '', effectiveFont.source, text.characters ?? ''].join('\u0000');
    if (variationCache.has(cacheKey)) return variationCache.get(cacheKey);
    const resolvedText = {
      ...text,
      fontFamily: effectiveFont.family,
      fontWeight: effectiveFont.weight,
      fontStyle: effectiveFont.style,
      fontPostScriptName: effectiveFont.postScriptName,
    };
    const resolution = resolveFontInstance({ identity: binding.identity, resource: { sha256: binding.digest }, text: resolvedText, faceFamily: effectiveFont.family });
    const result = { applied: resolution.applied, variationSettings: resolution.variationSettings, resolution, binding, effectiveFont };
    variationCache.set(cacheKey, result);
    return result;
  };
  const bindingForIdentity = (identity) => {
    const weight = identity.weight ?? 400;
    const faceKey = identity.family + '/' + weight;
    const exact = faceFonts.get(faceKey);
    if (exact) return exact;
    const vf = varFaces.find((item) => item.family === identity.family && weight >= item.min && weight <= item.max);
    return vf ? { alias: vf.alias, digest: vf.digest, identity: vf.identity, resources: vf.resources } : null;
  };
  const resolveIdentity = (identity, text) => {
    const binding = bindingForIdentity(identity);
    if (!binding?.identity) return { binding: null, resolution: null };
    const resolvedText = {
      ...text,
      fontFamily: identity.family,
      fontWeight: identity.weight,
      fontStyle: identity.style,
      fontPostScriptName: identity.postScriptName,
    };
    return {
      binding,
      resolution: resolveFontInstance({ identity: binding.identity, resource: { sha256: binding.digest }, text: resolvedText, faceFamily: identity.family }),
    };
  };
  const config = { language: langTag(baseLanguage), links: Object.create(null), dataUrl: null, languageUrls: {}, social: {},
    components: { footer: {}, backgroundVideo: { src: null, options: {} }, tracking: {} }, bindings: {}, actions: {} };
  const videoDeclarations = new Map();
  const stateHosts = dataContract ? proveStateHosts({ inventories: Object.fromEntries(ends.map((end) => [end, inventories[end]])), dataContract }) : [];
  const nodesTrace = [];
  const vectorManifest = [];
  const layouts = { pc: [], mobile: [] };
  const titles = [];
  const preloads = [];
  const markup = ends.map((end) => {
    const skipClose = new Set();
    let menuArrowRender = false;
    let menuMarkRender = false;
    const videoModalKeys = new Set();
    // issue #316：记录本次渲染中变体展开实际取代的 page 作用域宿主及其仍保留的直子 tab，
    // 以及实际展开的 component-set 变体根，供 #245 覆盖核验精确豁免镜像后代。
    const variantReplacedHosts = new Map();
    const renderedVariantRoots = new Map();
    const inventory = inventories[end];
    const { visible: available, resolve: resolveNode } = c2NodeView(inventory, baseLanguage);
    const assets = new Map(manifest.assets.filter((item) => item.end === end).map((item) => [item.nodeId, item]));
    const productNodes = [...inventory.nodes, ...(inventory.attachments?.modals ?? []).flatMap((part) => part.nodes)];
    const nodes = [...productNodes, ...(inventory.attachments?.componentSets ?? []).flatMap((part) => part.nodes)];
    const byRef = new Map(nodes.map((node) => [ref(node), node]));
    const geometry = buildGeometryIndex(inventory);
    const appliedWorlds = new Map();
    const uprightWorldOf = (node) => {
      const box = node?.pageBox ?? node?.box;
      return { a: 1, b: 0, c: 0, d: 1, e: Number.isFinite(box?.x) ? box.x : 0, f: Number.isFinite(box?.y) ? box.y : 0 };
    };
    const appliedWorldOf = (node) => {
      if (!node) return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
      return appliedWorlds.get(geometryKey(node)) ?? uprightWorldOf(node);
    };
    const nodeRuleBoxFor = (node, parent) => node.role === 'sec' ? null
      : (parent && node.parentId !== parent.id && node.pageBox && parent.pageBox
        ? { x: node.pageBox.x - parent.pageBox.x, y: node.pageBox.y - parent.pageBox.y, w: node.pageBox.w, h: node.pageBox.h }
        : node.parentBox);
    const sourceWorldOf = (node) => {
      const entry = geometry.get(geometryKey(node));
      if (entry) return entry.world;
      const box = node?.pageBox ?? node?.box;
      return { a: 1, b: 0, c: 0, d: 1, e: Number.isFinite(box?.x) ? box.x : 0, f: Number.isFinite(box?.y) ? box.y : 0 };
    };
    const placementOwnerInfo = (node, parent, worldContext) => {
      const sourceWorld = sourceWorldOf(node);
      const ownerWorld = worldContext
        ? multiplyAffine(worldContext.ownerWorld, multiplyAffine(invertAffine(worldContext.variantWorld), sourceWorld))
        : sourceWorld;
      const ruleBox = nodeRuleBoxFor(node, parent);
      const domOrigin = worldContext
        ? { x: worldContext.domOrigin.x + (ruleBox?.x ?? 0), y: worldContext.domOrigin.y + (ruleBox?.y ?? 0) }
        : { x: Number.isFinite(node.pageBox?.x) ? node.pageBox.x : (node.box?.x ?? 0),
          y: Number.isFinite(node.pageBox?.y) ? node.pageBox.y : (node.box?.y ?? 0) };
      const transformed = Boolean(worldContext?.transformed)
        || !isIdentityLinear({ a: ownerWorld.a, b: ownerWorld.b, c: ownerWorld.c, d: ownerWorld.d });
      return { ownerWorld, domOrigin, transformed };
    };
    const liveTextNode = (node) => node.role === 'copy' || node.type === 'TEXT' || node.text?.characters !== undefined;
    const packedLiveText = (node) => liveTextNode(node) && !assets.has(node.id);
    const identityLinear = () => ({ a: 1, b: 0, c: 0, d: 1 });
    const rotatedPlacementOwner = (worldContext) => {
      if (!worldContext) return null;
      if (worldContext.transformed) return { transformed: true };
      if (worldContext.ownerWorld && !isIdentityLinear(worldContext.ownerWorld)) return { transformed: true };
      if (!worldContext.owner || !worldContext.root) return null;
      const ownerEntry = geometry.get(geometryKey(worldContext.owner));
      return ownerEntry?.transformed && !isIdentityLinear(ownerEntry.linear) ? ownerEntry : null;
    };
    const placementTextInstance = (node, worldContext) => {
      const masterEntry = geometry.get(geometryKey(node));
      const masterBox = node.pageBox ?? node.box;
      if (!masterBox) throw new Error('旋转实例文本缺有效设计框：' + node.id);
      const masterSize = masterEntry?.transformed ? masterEntry.size : resolveLocalSize(node, masterBox, identityLinear());
      const masterWorld = masterEntry?.world ?? uprightWorldOf(node);
      const variantEntry = worldContext?.root ? geometry.get(geometryKey(worldContext.root)) : null;
      const variantWorld = worldContext?.variantWorld ?? variantEntry?.world
        ?? (worldContext?.root ? uprightWorldOf(worldContext.root) : { ...identityLinear(), e: 0, f: 0 });
      const ownerEntry = worldContext?.owner ? geometry.get(geometryKey(worldContext.owner)) : null;
      const ownerWorld = worldContext?.ownerWorld ?? ownerEntry?.world
        ?? (worldContext?.owner ? uprightWorldOf(worldContext.owner) : { ...identityLinear(), e: 0, f: 0 });
      return instanceTextWorld({ ownerWorld, variantWorld, masterWorld, masterSize });
    };
    const rotationActiveChild = (node, worldContext = null) => {
      if (!packedLiveText(node)) return false;
      if (rotatedPlacementOwner(worldContext)) return true;
      return Boolean(geometry.get(geometryKey(node))?.transformed);
    };
    const rotationPlanFor = (node, parent, placement = null, worldContext = null) => {
      if (!packedLiveText(node)) return null; // 非文本原语/容器与烘焙节点不参与全局求逆/不重转
      if (worldContext) {
        const instance = placementTextInstance(node, worldContext);
        const entry = geometry.get(geometryKey(node));
        const needsPlan = Boolean(worldContext.transformed) || Boolean(entry?.transformed)
          || !isIdentityLinear(instance.linear);
        if (!needsPlan) return null;
        const containingWorld = worldContext.containingWorld ?? {
          ...identityLinear(), e: worldContext.domOrigin?.x ?? 0, f: worldContext.domOrigin?.y ?? 0,
        };
        const relative = multiplyAffine(invertAffine(containingWorld), instance.world);
        return { mode: 'css', transformed: true, size: instance.size,
          offset: { x: relative.e, y: relative.f }, linear: { a: relative.a, b: relative.b, c: relative.c, d: relative.d },
          appliedWorld: instance.world, instanceBox: instance.box, world: instance.world };
      }
      const entry = geometry.get(geometryKey(node));
      if (!entry || !entry.transformed) return null;
      const parentWorld = appliedWorldOf(parent);
      const relative = multiplyAffine(invertAffine(parentWorld), entry.world);
      return { mode: 'css', transformed: true, size: entry.size,
        offset: { x: relative.e, y: relative.f }, linear: { a: relative.a, b: relative.b, c: relative.c, d: relative.d },
        appliedWorld: entry.world };
    };
    const recordAppliedWorld = (node, plan) => {
      appliedWorlds.set(geometryKey(node), plan?.appliedWorld ?? uprightWorldOf(node));
    };
    const originOf = (node) => byRef.get(ref({ id: node.parentId, scope: node.scope }));
    const nodeTextKey = (item) => [item?.name, item?.label].filter(Boolean).join(' ');
    const collapseLabelPattern = /(?:collapse|accordion|折叠)/i;
    const collapseTogglePattern = /(toggle|header|top|展开|标题)/i;
    const collapseClosePattern = /(close|bottom|收起|底部)/i;
    const isCollapseHost = (item) => {
      if (!item || item.role !== 'grp' || !collapseLabelPattern.test(nodeTextKey(item))) return false;
      const children = collectChildren(item);
      const triggers = children.filter((child) => child.role === 'btn' || child.action);
      const content = children.filter((child) => ['grp', 'scroll', 'copy'].includes(child.role) && child.role !== 'btn' && !child.action);
      return triggers.length > 0 && content.length > 0;
    };
    const collapseTriggersOf = (host) => {
      const buttons = collectChildren(host).filter((child) => child.role === 'btn' || child.action);
      const top = buttons.find((child) => collapseTogglePattern.test(nodeTextKey(child))) ?? buttons[0] ?? null;
      const close = buttons.find((child) => child !== top && collapseClosePattern.test(nodeTextKey(child))) ?? null;
      return { top, close };
    };
    const collapsePanelNamePattern = /(?:panel|content|body|detail|内容|面板|详情)/i;
    const collapseTitlePattern = /(?:title|header|标题)/i;
    const collapsePanelNodeOf = (host, children) => {
      if (!host) return null;
      const pool = children ?? collectChildren(host);
      const content = pool.filter((child) => ['grp', 'scroll', 'copy'].includes(child.role)
        && child.role !== 'btn' && !child.action
        && !isCollapseHost(child) && !collapseTitlePattern.test(nodeTextKey(child)));
      const namedGrp = content.filter((child) => ['grp', 'scroll'].includes(child.role) && collapsePanelNamePattern.test(nodeTextKey(child)));
      if (namedGrp.length === 1) return namedGrp[0];
      const namedCopy = content.filter((child) => child.role === 'copy' && collapsePanelNamePattern.test(nodeTextKey(child)));
      if (namedCopy.length === 1) return namedCopy[0];
      const grpContent = content.filter((child) => ['grp', 'scroll'].includes(child.role));
      if (grpContent.length === 1) return grpContent[0];
      const copyContent = content.filter((child) => child.role === 'copy');
      if (copyContent.length === 1) return copyContent[0];
      return null;
    };
    const collapsePartOf = (item, host) => {
      if (!host) return null;
      const { top, close } = collapseTriggersOf(host);
      if (item === top) return 'toggle';
      if (item === close) return 'close';
      if (item === collapsePanelNodeOf(host, collectChildren(host))) return 'panel';
      return null;
    };
    const collapseHostOf = (item) => {
      const seen = new Set();
      for (let current = item; current && !seen.has(current.id); current = current === item ? originOf(item) : originOf(current)) {
        seen.add(current.id);
        if (isCollapseHost(current)) return current;
      }
      return null;
    };
    const enclosingModal = (node) => {
      const seen = new Set();
      for (let current = node; current && !seen.has(current); current = originOf(current)) {
        if (current.role === 'modal') return current;
        const inherited = renderedVariantRoots.get(ref(current));
        if (inherited) return inherited;
        seen.add(current);
      }
      return null;
    };
    const markRenderedVariantRoot = (variantRoot, hostNode) => {
      renderedVariantRoots.set(ref(variantRoot), enclosingModal(hostNode) ?? null);
    };
    const isVariantPanel = (target) => Boolean(target && String(target.scope || '').startsWith('component-set:'));
    const visualOnly = (item, owner, pool) => {
      // 宿主按钮本身已被 button-artwork 整颗栅格化导出（社媒按钮、年龄按钮这类位图
      // 内容按钮）时，外观已由那颗 PNG 承载，内部原语不内联也不算丢内容（issue #240）。
      if (item.role || assets.has(owner.id)) return false;
      // ref/ 参照层永不渲染（2026-12-13 修复）：视频弹窗的 ref/背景 是设计稿画遮罩的
      // 参照矩形（不透明纯黑铺全屏），渲染成页内 shapeArt 会把 scrim 挡成死黑、与设计
      // 语义冲突。嵌在 ref/ 容器内的子层因父链断裂本就不渲染（pc 播放弹窗先例），
      // modal 直子的 ref/ 层也必须同口径跳过。
      if (item.why === 'ref') return false;
      if (!shapeArt(item)) return false;
      // 未命名形状原语跟着所在按钮走（不限实例、不限 open-link）。渐变矢量即使宿主是
      // 被跳过的菜单，也必须内联，不能整段丢掉（issue #231 决办 A）。
      // issue #236 决办沿用：btn/ 组件集的变体内部（勾选按钮两态），owner 是变体根
      // （COMPONENT、无 role），但祖先链上的组件集是 btn/，同样按所在按钮走。
      // issue #245 决办推广：结构容器（list/、grp/、fix/、modal/ 等）里可见的无名
      // 简单图形同样按设计内联画出（顶部导航竖分隔线、条款弹窗装饰线）——不再限
      // 按钮宿主。例外：祖先链上有【页内】节点已整颗栅格化导出（img/ 切片、
      // button-artwork 位图按钮）时，外观已由那颗 PNG 承载，不内联也不算丢内容。
      // 组件集自身的整集 asset 是变体底图后备，不代表变体内部原语已被栅格化——
      // 变体脸内容仍由原语画出（issue #240），不能拿它当豁免。
      if (owner.role === 'ind' || owner.role === 'btn') return true;
      if ((item.ancestorIds ?? []).some((aid) => assets.has(aid) && !String(nodes.find((entry) => entry.id === aid)?.scope ?? '').startsWith('component-set:'))) return false;
      return true;
    };
    const composedBy = new Map();
    const hiddenBranches = new Map();
    const collectChildren = (owner, pool = owner.__pool || nodes, host = compositeHost(owner, assets)) => {
      const out = [];
      for (const item of pool) {
        if (item.parentId !== owner.id || item.scope !== owner.scope) continue;
        // 清单可能只标 why=invisible，仍保留可画几何和样式。
        if (host && invisibleOperand(item)) {
          hiddenBranches.set(ref(item), ref(host));
          continue;
        }
        if (available(item)) out.push(item);
        else if ((item.status === 'skipped' || item.status === 'unknown') && item.visible !== false && (!item.langs?.length || item.langs.includes(baseLanguage))) {
          // 宿主按钮/容器整颗栅格化（button-artwork 已在素材包里），内部原语不再内联
          if (host && compositeOperand(item, assets)) {
            composedBy.set(ref(item), ref(host));
            out.push(...collectChildren(item, pool, host));
          }
          else if (item.role || assets.has(owner.id)) { /* 外观由宿主 PNG 承载 */ }
          // 无名 IMAGE 填充形状：抽取期已登记整框切图并进 C1 素材包，位图内
          // 容按原样光栅渲染（真稿左阶段底图）。先于 visualOnly 判定——IMAGE
          // 填充永远走不进矢量内联路径。
          else if (assets.has(item.id)) {
            // 生成层最后防线（复审收口）：混合模式与效果不允许借切图路径豁
            // 免显式失败——抽取期登记已拦截，此处防清单被修补/手写后绕过。
            const style = item.style ?? {};
            const badFillBlend = (style.fills ?? []).some((fill) => fill && fill.visible !== false
              && fill.blendMode && fill.blendMode !== 'NORMAL' && fill.blendMode !== 'PASS_THROUGH');
            const badNodeBlend = Boolean(style.blendMode && style.blendMode !== 'NORMAL' && style.blendMode !== 'PASS_THROUGH');
            const badEffects = (style.effects ?? []).filter((effect) => effect && effect.visible !== false).map((effect) => effect.type);
            if (badFillBlend || badNodeBlend || badEffects.length) throw new Error('C2 位图切图节点含不支持的混合模式/效果，不允许静默丢弃：' + end + ' / ' + item.id
              + '（' + [badFillBlend ? 'fill-blend' : '', badNodeBlend ? 'node-blend:' + style.blendMode : '', badEffects.length ? 'effects:' + badEffects.join('+') : ''].filter(Boolean).join(' ') + '）');
            out.push(item);
          }
          // 切图零件（fixed-asset-child / slice-child 等已决意随父图栅格化的子层）不参与
          // 原语渲染也不走失败判定——它们随父节点整框切图，不是丢内容（issue #240 边界）。
          else if (visualOnly(item, owner, pool)) {
            out.push(item);
            out.push(...collectChildren(item, pool));
          }
          else if (item.why === 'fixed-asset-child' || item.why === 'slice-child' || item.why === 'ref' || item.why === 'invisible') {
            // 跳过即可，不递归内联（它们的可见内容已由父切图承载）
          } else {
            // 有可见填充的未命名矢量若渲染不出来（不支持的填充/变换/效果），
            // 显式失败不静默丢弃（issue #231 决办 A 附则）。
            const unrenderable = vectorUnrenderable(item);
            if (unrenderable) throw new Error('C2 未命名矢量无法内联渲染，不允许静默丢弃：' + end + ' / ' + item.id
              + (unsupportedEffects(item) ? '（效果类型 ' + unrenderable + '）'
                : '（填充类型 ' + unrenderable + '，仅支持 SOLID 与线性/径向渐变）'));
            out.push(...collectChildren(item, pool));
          }
        }
      }
      return out;
    };
    const panelData = (obligations?.obligations ?? []).filter((row) => row.end === end && row.kind === 'panel-data' && row.status === 'determined');
    const renderRef = (target) => {
      const resolved = byRef.get(ref(target));
      requireAssets(available(resolved) || isVariantPanel(resolved), '找不到本语已声明的动作目标：' + end + ' / ' + target.id);
      return slug(end, resolved);
    };
    const groupKey = (node) => shared.get(end + ':' + node.id) ?? slug(end, node);
    const sections = inventory.nodes.filter((node) => node.role === 'sec' && available(node));
    const sectionNumber = (node) => String(Number.parseInt(node.label,10) || /^sec\/([0-9]+)/.exec(node.name)?.[1] || groupKey(node));
    sections.sort((left,right)=>Number(sectionNumber(left))-Number(sectionNumber(right)));
    requireAssets(sections.length > 0, '缺可生成屏：' + end);
    const requests = new Map();
    const need = (node, property, wanted) => {
      const old = requests.get(ref(node));
      requireAssets(node && (!old || old.property === property), '组件同时声明不同状态轴：' + end + ' / ' + node?.id);
      requests.set(ref(node), { property, wanted: [...(old?.wanted ?? []), ...wanted] });
    };
    for (const node of productNodes.filter(available)) {
      if (node.bindings?.state) need(node, node.bindings.state.mapping.property, Object.values(node.bindings.state.mapping.values));
      if (node.action?.type === 'set-state') for (const target of node.action.targets ?? [node.action.target]) need(byRef.get(ref(target)), node.action.property, [node.action.value]);
      // toggle-state 不带固定 value：同一轴上的所有状态都要画出来才能循环轮转。
      if (node.action?.type === 'toggle-state') for (const target of node.action.targets ?? [node.action.target]) need(byRef.get(ref(target)), node.action.property, []);
    }
    for (const host of stateHosts.filter((item) => item.end === end)) {
      const node = byRef.get(ref(host.hostRef));
      if (node) need(node, host.mapping.property, Object.values(host.mapping.values));
    }
    for (const node of nodes.filter(available)) {
      const leaf = node.params?.state;
      if (!leaf) continue;
      const relation = (inventory.relations ?? []).find((item) => item.status === 'determined' && item.kind === 'instance-uses-variant' && ref(item.from) === ref(node));
      const host = stateHosts.find((item) => item.end === end && item.componentSetId === relation?.to?.componentSetId && item.leafField === leaf);
      if (host) need(node, host.mapping.property, Object.values(host.mapping.values));
    }
    const hostFor = (node) => stateHosts.find((host) => host.end === end && host.hostRef.id === node.id && host.hostRef.scope === node.scope);
    const listFor = (node) => stateHosts.find((host) => host.end === end && host.listRef?.id === node.id && host.listRef?.scope === node.scope);
    for (const binding of tabBindings.filter((item) => item.end === end && item.tab?.type === 'INSTANCE')) {
      const instance = binding.tab;
      if (!isTabExpandedInstance(inventory, instance)) continue;
      const values = tabInstanceVariantValues(inventory, instance);
      if (values.length > 1) need(instance, null, values);
    }
    const tabGroupMaps = new Map();
    const externalTabOpeners = new Map();
    for (const binding of tabBindings.filter((item) => item.end === end)) {
      const key = ref(binding.switch);
      if (!tabGroupMaps.has(key)) tabGroupMaps.set(key, []);
      tabGroupMaps.get(key).push(binding);
    }
    const confirmed = (kind, node) => {
      const rows = obligations?.obligations ?? [];
      const direct = rows.find((row) =>
        row.end === end && row.kind === kind && row.status === 'determined' && ref(row.subject) === ref(node))?.contract;
      if (direct) return direct;
      // 社媒义务行按组件归并后主体只是一个代表实例：实例兑底必须与义务行同一分组
      // [end, key, source 变体, langs]（与 obligations 归并同一把 socialGroupKeyOf）。
      // 同键不同 source/语言分组不互相兑底；匹配不到唯一分组就不兑底，避免拿别组合同绕过 B2。
      if (kind === 'external-link' && node?.action?.type === 'open-link' && node.action.key) {
        // 成员节点解析覆盖页节点 + modal/attachment 节点，按 (scope, id) 键控避免跨 scope 重复 id 误取。
        const allNodes = [...(inventory.nodes ?? []),
          ...(inventory.attachments?.modals ?? []).flatMap((modal) => modal.nodes ?? []),
          ...(inventory.attachments?.componentSets ?? []).flatMap((set) => set.nodes ?? [])];
        const byNodeKey = new Map(allNodes.map((item) => [(item.scope ?? 'page') + '\0' + item.id,item]));
        const resolveMember = (entry) => byNodeKey.get((entry?.scope ?? 'page') + '\0' + entry?.id)
          ?? byNodeKey.get('page\0' + entry?.id);
        const variantOf = (item) => inventory.relations.find((row) => row.kind === 'instance-uses-variant'
          && ref(row.from) === ref(item))?.to ?? { id:item.id, scope:item.scope ?? 'page' };
        const groupKey = socialGroupKeyOf(end,node,variantOf(node));
        const candidates = rows.filter((row) => row.end === end && row.kind === kind && row.status === 'determined'
          && row.evidence.social === true && row.contract?.key === node.action.key);
        // 行侧分组键从义务行的归并成员（obligationMemberRefs 统一取法）重建：langs 取成员节点上的语言声明，
        // source 变体取证据里的 source。成员集本身就是 obligations 用同一把 socialGroupKeyOf 归并出来的。
        const matched = candidates.filter((row) => {
          const member = obligationMemberRefs(row).map(resolveMember).find(Boolean);
          const rowKey = socialGroupKeyOf(end,{ action:{ key:node.action.key }, langs:member?.langs ?? [] },row.evidence.source ?? null);
          return rowKey === groupKey;
        });
        if (matched.length === 1) return matched[0].contract;
        return null;
      }
      return undefined;
    };
    const sourceVariant = (owner) => inventory.relations.find((row) => row.kind === 'instance-uses-variant'
      && row.status === 'determined' && ref(row.from) === ref(owner))?.to;
    const descendantId = (owner, source) => {
      const prefix = (owner.id.startsWith('I') ? owner.id : 'I' + owner.id) + ';';
      return source.id.startsWith(prefix) ? source.id.slice(prefix.length) : null;
    };
    // 统一走 data-contract 的 normalizePanelBinding：旧 {nodeId,path} 按 evidence.projection 恢复 data/field，
    // data 槽位保留 kind/slots/template/mapping/missing 并覆盖回答的路径与来源；target 按节点角色映射，其余留空。
    const obligationBinding = (source) => {
      for (const row of obligations?.obligations ?? []) {
        if (row.end !== end || row.kind !== 'panel-data' || row.status !== 'determined') continue;
        const item = (row.contract?.fields ?? []).find((entry) => (entry.node?.id ?? entry.nodeId) === source.id
          && (entry.field?.path || entry.data || typeof entry.path === 'string'));
        if (item) return normalizePanelBinding(item, row.evidence?.projection,
          { roleHint: source.role === 'copy' ? 'text' : source.role === 'img' ? 'image' : null });
      }
      return null;
    };
    const obligationField = (source) => obligationBinding(source)?.field ?? null;
    const instanceSources = (owner, root, pool) => {
      const result = new Map();
      const candidates = (String(owner.scope || '').startsWith('component-set:') ? nodes.filter((item) => item.scope === owner.scope) : productNodes)
        .filter((source) => available(source) && source.scope === owner.scope && source.ancestorIds?.includes(owner.id));
      const wrap = (source) => {
        const pageAlias = productNodes.find((item) => item.scope === 'page' && item.id.endsWith(';' + String(source.id).replace(/^I/, '')));
        const normalized = obligationBinding(pageAlias || source) || obligationBinding(source);
        const declared = normalized?.field;
        return { ...source, ...(pageAlias ? { stateHostId: pageAlias.id } : {}),
          ...(normalized?.data ? { dataBinding: normalized.data } : {}),
          ...(declared ? { bindings: { ...source.bindings, field: { path: declared.path, target: declared.target, raw: declared.raw, source: declared.source } } } : {}) };
      };
      const remember = (target, source) => {
        if (result.has(target.id)) return;
        result.set(target.id, wrap(source));
      };
      // 画的不一定是实例初始变体：dropmenu 初始 off、展开画 on。只要所画变体
      // 与实例变体同属一个组件集，展平后代尾段就有同构对应（issue #231 D13）。
      const usedVariant = sourceVariant(owner);
      const sameSet = usedVariant && root && usedVariant.componentSetId && root.scope === 'component-set:' + usedVariant.componentSetId;
      if (ref(usedVariant) === ref(root) || sameSet) {
        // 展平实例后代 → 组件集节点：去掉 'I{owner};' 前缀后的尾段即组件树内部路径。
        // 变体定义侧嵌套实例保留内层 'I' 前缀，两种写法都试；仅靠 roles/fieldKey
        // 宽松兜底的旧规则在深包装链（skipped 分组 > Frame > btn）下对不上号，
        // 会导致 trace 缺 sourceNodeId、D13 language-action 无法定位（issue #231）。
        const definitions = Map.groupBy(pool, (node) => node.id.replace(/^I/, ''));
        const stem = 'I' + String(owner.id).replace(/^I/, '') + ';';
        for (const source of candidates) {
          const flattened = String(source.id).startsWith(stem) ? String(source.id).slice(stem.length) : descendantId(owner, source);
          const matches = flattened == null ? undefined : (definitions.get(flattened)
            ?? definitions.get(flattened.replace(/^I/, '')) ?? definitions.get('I' + flattened.replace(/^I/, '')));
          if (matches?.length !== 1) continue;
          requireAssets(!result.has(matches[0].id), '实例后代接收器不唯一：' + owner.id + ' / ' + source.id);
          remember(matches[0], source);
        }
      }
      const fieldKey = (item) => item?.params?.field || item?.bindings?.field?.raw || obligationField(item)?.raw || '';
      for (const source of candidates) {
        const key = fieldKey(source);
        if (!key) continue;
        const matches = pool.filter((item) => item.id !== root?.id && item.role === source.role && fieldKey(item) === key);
        if (matches.length === 1) remember(matches[0], source);
      }
      return result;
    };
    const declaredStateField = (node, placement) => {
      const owner = placement?.owner;
      const declared = node.params?.field;
      if (typeof declared !== 'string' || !owner?.bindings?.state || !(owner.template || owner.params?.template)) return null;
      const choices = productNodes.filter((source) => available(source) && source.scope === owner.scope
        && source.ancestorIds?.includes(owner.id) && descendantId(owner,source)
        && source.bindings?.field?.raw === declared && source.role === node.role);
      return choices.length === 1 ? choices[0].bindings.field : null;
    };
    const navSelection = (owner) => {
      const authored = sourceVariant(owner);
      const set = inventory.attachments?.componentSets?.find((row) => row.id === authored?.componentSetId);
      const wanted = confirmed('navigation-selection',owner)?.selectedArt;
      const selected = set?.variants.filter((variant) => wanted ? variant.id === wanted.id && wanted.scope === authored.scope
        : [...variantValues(variant).values()].some((value) => /^(highlight|selected|active|选中|高亮)$/i.test(value)));
      if (selected?.length !== 1) return null;
      return {variant:selected[0],authored:selected[0].id === authored.id,set};
    };
    const navArt = (owner) => {
      const selection = navSelection(owner);
      if (!selection) return null;
      const variantRoot = selection.variant;
      const variantById = new Map(variantRoot.nodes.map((node) => [node.id, node]));
      const descendsFromRoot = (node) => {
        if ((node.ancestorIds ?? []).includes(variantRoot.id)) return true;
        const seen = new Set();
        for (let cur = node; cur && !seen.has(cur.id); cur = variantById.get(cur.parentId)) {
          seen.add(cur.id);
          if (cur.parentId === variantRoot.id) return true;
        }
        return false;
      };
      const layers = variantRoot.nodes.filter((node) => node.id !== variantRoot.id && node.role === 'img' && assets.has(node.id)
        && descendsFromRoot(node));
      if (!layers.length) return null;
      let layer = null;
      if (layers.length === 1) layer = layers[0];
      else {
        const set = selection.set;
        const otherNodes = (set?.variants ?? []).filter((variant) => variant.id !== variantRoot.id)
          .flatMap((variant) => variant.nodes ?? []);
        const otherIds = new Set(otherNodes.map((item) => item.id));
        const otherAssets = new Set(otherNodes.filter((item) => item.role === 'img')
          .map((item) => assets.get(item.id)?.sha256 ?? assets.get(item.id)?.path)
          .filter(Boolean));
        const otherNames = new Set(otherNodes.filter((item) => item.role === 'img')
          .map((item) => String(item.name ?? item.label ?? '').trim())
          .filter(Boolean));
        const exclusive = layers.filter((item) => {
          const art = assets.get(item.id);
          const artKey = art?.sha256 ?? art?.path;
          const nameKey = String(item.name ?? item.label ?? '').trim();
          return !otherIds.has(item.id) && !(artKey && otherAssets.has(artKey)) && !(nameKey && otherNames.has(nameKey));
        });
        if (exclusive.length === 1) layer = exclusive[0];
      }
      return layer ? { layer, authored: selection.authored, variant: selection.variant } : null;
    };
    const navGroups = new Map();
    const navCopies = new Map();
    const directNav = productNodes.filter((node) => available(node) && node.action?.type === 'go-section');
    for (const group of Map.groupBy(directNav,(node) => ref({id:node.parentId,scope:node.scope})).values()) {
      const selected = group.filter((node) => navSelection(node)?.authored);
      if (selected.length !== 1 || group.length < 2) continue;
      const [initial] = selected;
      function labelOf(control) {
        const labels = productNodes.filter((node) => node.role === 'copy' && available(node)
          && node.scope === control.scope && node.text?.characters?.trim() && node.ancestorIds?.includes(control.id)
          && !node.ancestorIds.some((id) => id !== control.id && directNav.some((other) =>
            other.id === id && other.scope === node.scope && other.ancestorIds?.includes(control.id))));
        return labels.length === 1 ? labels[0] : null;
      }
      const selectedCopy = labelOf(initial);
      if (!selectedCopy) continue;
      const paint = (node) => {
        const variation = fontVariationOf(node);
        return textAppearance(node.text,node.parentBox,true,variation.variationSettings,variation.effectiveFont);
      };
      const normal = group.filter((node) => node !== initial).map((control) => ({control,copy:labelOf(control)})).filter((row) => row.copy);
      const styles = Map.groupBy(normal,(row) => paint(row.copy));
      const common = [...styles.entries()].find(([,peers]) => peers.length > (group.length-1)/2);
      if (!common || common[0] === paint(selectedCopy)) continue;
      const key = slug(end,initial);
      const selector = '[data-nav-group="' + key + '"][data-nav-control]';
      for (const {control,copy} of [{control:initial,copy:selectedCopy},...common[1]]) {
        navGroups.set(ref(control),key);
        navCopies.set(ref(copy),key);
      }
      layouts[end].push(selector + '[aria-current=true] [data-nav-copy="' + key + '"]{' + paint(selectedCopy) + '}\n'
        + selector + ':not([aria-current=true]) [data-nav-copy="' + key + '"]{' + common[0] + '}\n');
    }
    let heading;
    const fixUnitNodes = new Set();
    function designedEmpty(node, section, chain, fixUnit) {
      if (!node.pagination?.list || inventory.relations.some((item) => item.kind === 'empty' && ref(item.from) === ref(node))) return '';
      const used = inventory.relations.find((item) => item.status === 'determined' && item.kind === 'instance-uses-variant' && ref(item.from) === ref(node));
      const set = (inventory.attachments?.componentSets ?? []).find((item) => item.id === used?.to?.componentSetId);
      if (!set) return '';
      const candidates = set.variants.filter((variant) => variant.id !== used.to.id && variant.nodes?.some((item) => item.part === 'empty' || item.role === 'empty'));
      if (candidates.length !== 1) return '';
      const root = candidates[0].nodes.find((item) => item.part === 'empty' || item.role === 'empty');
      const variantRoot = candidates[0].nodes.find((item) => item.id === candidates[0].id) ?? candidates[0].nodes[0];
      if (!root || !variantRoot) return '';
      for (const item of candidates[0].nodes) item.__pool = candidates[0].nodes;
      root.__emptyFor = renderRef(node.pagination.list);
      markRenderedVariantRoot(root, node);
      const emptyParent = { ...variantRoot, layout: node.layout, dataBinding: node.dataBinding };
      return render(root, emptyParent, 0, section, '-empty', null, null, null, fixUnit, chain);
    }
    const artUseCount = new Map();
    const artIndex = (node) => {
      const count = artUseCount.get(node.id) ?? 0;
      artUseCount.set(node.id, count + 1);
      return count ? 'x' + count : '';
    };
    function render(node, parent, index, section, projection = '', tabCtx = null, placement = null, drawnVariant = null, inheritedFix = false, chain = new Set(), worldContext = null) {
      let traceHero = null;
      let traceBottom = false;
      let childWorldContext = worldContext;
      if (skipClose.has(node.id)) return '';
      if (!available(node)) {
        const raster = assets.get(node.id);
        if (raster) {
          // 无名 IMAGE 填充形状（左阶段底图修复）：位图内容按 C1 导出素材原样渲染，
          // 定位/层级与内联 shapeArt 同一套原语机制（-art 后缀 id + rule 原语分支）。
          const visualId = slug(end, node) + projection + '-art';
          const plan = rotationPlanFor(node, parent, null, worldContext);
          layouts[end].push(rule(node, parent, visualId, index, null, null, false, [], {}, false, false, undefined, true, plan));
          recordAppliedWorld(node, plan);
          layouts[end].push('.' + visualId + '>.raster-art{width:100%;height:100%;object-fit:fill;display:block}\n');
          nodesTrace.push({ end, scope: node.scope, nodeId: node.id, role: null, module: section?.id ?? null, domId: visualId,
            rasterPrimitive: true, asset: raster.path ?? null, text: null, designBox: node.pageBox ?? null, ancestors: node.ancestorIds ?? [] });
          return '<span id="' + visualId + '" class="module ' + visualId + '" aria-hidden="true"><img class="raster-art" alt="" draggable="false"'
            + attr('width', raster.width) + attr('height', raster.height) + ' data-src="' + escape(raster.path) + '"><noscript><img class="raster-art" alt="" src="' + escape(raster.path) + '"></noscript></span>';
        }
        const indicatorAncestor = (node.ancestorIds ?? []).some((ancestorId) =>
          byRef.get(ref({ scope: node.scope, id: ancestorId }))?.role === 'ind');
        const painting = shapeArt(node, end + artIndex(node), indicatorAncestor ? { indicatorPanel: true } : null);
        if (!painting) return '';
        const visualId = slug(end, node) + projection + '-art';
        const plan = rotationPlanFor(node, parent, null, worldContext);
        layouts[end].push(rule(node, parent, visualId, index, null, null, false, [], {}, false, false, undefined, true, plan));
        recordAppliedWorld(node, plan);
        // issue #245：内联原语也进 trace——覆盖核验按 paintedSet 判定「画过了」，
        // C3 可以按 shapeArt 行核验 DOM 存在性与几何。不计入 contentChecks 常规行
        // （无 asset/text 断言对象）。#328：ind 目标把预期 SVG 原样存入 trace（不加页面属性），
        // 供 D08 独立对比运行 DOM 的绘制，不依赖页面属性或后验 DOM。
        nodesTrace.push({ end, scope: node.scope, nodeId: node.id, role: null, module: section?.id ?? null, domId: visualId,
          shapeArt: true, asset: null, text: null, designBox: node.pageBox ?? null, ancestors: node.ancestorIds ?? [],
          ...(indicatorAncestor ? { shapeSvg: painting } : {}) });
        return '<span id="' + visualId + '" class="module ' + visualId + '" data-vector-node="' + escape(node.id) + '" aria-hidden="true">' + painting + '</span>';
      }
      const componentInput = componentInputs.find((item) => item.end === end && item.nodeId === node.id);
      requireAssets(node.bindings?.field?.target !== 'component-input' || componentInput, 'H25 缺组件输入接收器：' + end + ' / ' + node.id + ' / ' + node.bindings?.field?.raw);
      const asset = assets.get(node.id);
      const id = slug(end, node) + projection;
      const targeted = (target) => renderRef(target) + (projection && target.scope === node.scope ? projection : '');
      const sectionIndex = sections.indexOf(section);
      const fontVariation = node.text ? fontVariationOf(node) : { applied: false, variationSettings: '', resolution: null, binding: null, effectiveFont: null };
      const effectiveFont = fontVariation.effectiveFont ?? (node.text ? effectiveTextFont(node.text) : null);
      const w = effectiveFont?.weight ?? 400;
      const family = node.text && (faces.get(effectiveFont.family + '/' + w)
        ?? varFaces.find((vf) => vf.family === effectiveFont.family && w >= vf.min && w <= vf.max)?.alias);
      if (node.text?.characters?.trim() && !asset?.fontExportText) requireAssets(family, 'C1 缺本语正文核验字体：' + effectiveFont.family);
      // 混合/部分覆盖：渲染仍用父样式，但所有真实生效 override 身份也必须逐个解析核验，
      // 不得忽略已生效 override 的字体冲突或缺脸（换族/权重继承规则已在 effectiveTextFont）。
      if (node.text?.characters?.trim() && !asset?.fontExportText && (effectiveFont.identities?.length ?? 0) > 1) {
        for (const identity of effectiveFont.identities) {
          const bound = bindingForIdentity(identity);
          requireAssets(bound?.alias, 'C1 缺本语正文核验字体：' + identity.family);
          resolveIdentity(identity, node.text);
        }
      }
      const textVariation = fontVariation.variationSettings || '';
      const children = collectChildren(node);
      // issue #243/#314：hot/ 热区上画了可见实心/渐变填充或描边时，外观按设计画出来
      // （点击语义不变——它是 svg.art 背景，播放器/内容照常盖在上面）；完全透明的
      // hot/ 不画任何东西（仍是隐形点击区）；有 C1 位图资产的合规 IMAGE hot/ 走
      // <img class="art"> 渲染，没有资产时仍由 vectorUnrenderable 显式失败，不静默丢。
      let hotArt = '';
      if (node.role === 'hot' && !asset) {
        const unrenderable = vectorUnrenderable(node);
        if (unrenderable) throw new Error('C2 hot/ 热区外观无法内联渲染，不允许静默丢弃：' + end + ' / ' + node.id
          + '（填充类型 ' + unrenderable + '，仅支持 SOLID 与线性/径向渐变）');
        hotArt = shapeArt(node, end + artIndex(node));
      }
      if (node.role === 'hot' && asset) {
        // 生成期最后防线（复审收口）：抽取/C1 已拦截不可渲染形态，此处防清单被
        // 修补或手写绕过，明细口径与 collectChildren 一致。
        const style = node.style ?? {};
        const visibleFills = (style.fills ?? []).filter((fill) => fill && fill.visible !== false);
        const badFillTypes = visibleFills
          .filter((fill) => !['SOLID', 'GRADIENT_LINEAR', 'GRADIENT_RADIAL', 'IMAGE'].includes(fill.type))
          .map((fill) => fill.type);
        const badFillBlend = visibleFills.some((fill) => fill.blendMode && fill.blendMode !== 'NORMAL' && fill.blendMode !== 'PASS_THROUGH');
        const badNodeBlend = Boolean(style.blendMode && style.blendMode !== 'NORMAL' && style.blendMode !== 'PASS_THROUGH');
        const badEffects = (style.effects ?? []).filter((effect) => effect && effect.visible !== false).map((effect) => effect.type);
        const hasVisibleStroke = hasVisibleHotStroke(style);
        const badStroke = hasVisibleStroke && style.strokeAlign !== 'INSIDE';
        const reasons = [
          badFillTypes.length ? 'fill-types:' + badFillTypes.join('+') : '',
          badFillBlend ? 'fill-blend' : '',
          badNodeBlend ? 'node-blend:' + style.blendMode : '',
          badEffects.length ? 'effects:' + badEffects.join('+') : '',
          badStroke ? 'stroke-align:' + (style.strokeAlign ?? 'missing') : '',
        ].filter(Boolean);
        if (reasons.length) throw new Error('C2 hot/ 位图热区含不支持的填充/混合模式/效果/描边，不允许静默丢弃：' + end + ' / ' + node.id
          + '（' + reasons.join(' ') + '）');
      }
      const ownTab = tabBindings.find((item) => item.end === end && ref(item.tab) === ref(node));
      const childTabCtx = ownTab ? { bindings: tabGroupMaps.get(ref(ownTab.switch)) ?? [] }
        : (node.role === 'tab' || tabCtx) ? tabCtx : null;
      const screenHost = drawnVariant?.owner === section && drawnVariant?.root ? drawnVariant.root : section;
      const isScreenParent = parent?.role === 'sec'
        || Boolean(parent && drawnVariant?.root === parent && drawnVariant?.owner?.role === 'sec');
      const kvDecision = screenHost && node.role === 'kv' ? screenBackdropKv(node, screenHost, collectChildren(screenHost).map((item) => ({ ...item, viewportRail: item.parentId === screenHost.id ? viewportRail(item, screenHost) : null })), sectionIndex, nodes.filter((item) => item.scope === node.scope && (item.ancestorIds ?? []).includes(node.id))) : false;
      const cover = node.role === 'bg' || kvDecision?.mode === 'full' ? true : kvDecision?.mode === 'below-rail' ? 'below' : false;
      if (cover && node.role === 'kv') traceHero = cover;
      // issue #238 决办：Figma 里容器的透明区域不挡任何东西，网页上满幅容器默认会接收点击。
      // 自身及子孙都没有交互的结构容器（grp/时间 满幅盖住 list/社媒按钮导致点不到）输出
      // pointer-events:none。实测 Chrome：none 会让整个子树都点不到（含内部 button），
      // 所以可交互的元素必须显式 pointer-events:auto 恢复。弹层 overlay/menu 与分屏 sec
      // 保持原命中语义，不参与。义务合同推出的交互（下滑箭头等稿上 img/ 的 next-section）
      // 同样算交互，漏算会给按钮刷 pointer-events:none，点在固定条里却打不中（#233 ⑤）。
      const INTERACTIVE_ROLES = new Set(['btn', 'hot', 'tab', 'dropmenu', 'scroll', 'input']);
      const selfInteractive = (item) => Boolean(item.action || INTERACTIVE_ROLES.has(item.role)
        || item.bindings?.field?.target === 'link' || item.input?.kind
        || item.bindings?.state || item.implicitClick);
      const hasInteractiveSubtree = (item) => Boolean(selfInteractive(item) || collectChildren(item).some(hasInteractiveSubtree));
      const obligationInteractive = Boolean(confirmed('next-section', node)
        || confirmed('external-link', node) || confirmed('language-action', node));
      const boxesOverlap = (a, b) => Boolean(a && b && a.w > 0 && a.h > 0 && b.w > 0 && b.h > 0
        && a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y);
      const switchCoversStageWidth = (target) => Boolean(target?.pageBox && section?.box?.w > 0 && target.pageBox.w >= section.box.w * 0.8);
      const variantActionInteractive = (item) => (obligations?.obligations ?? []).some((row) => row.end === end
        && row.kind === 'variant-action' && row.status === 'determined'
        && ref(row.subject) === ref(item) && row.contract?.action && row.contract.action.type !== 'decorative');
      const tabBoundInteractive = (item) => tabBindings.some((binding) => binding.end === end && ref(binding.tab) === ref(item));
      const isInteractiveLike = (item, container) => Boolean(item && (selfInteractive(item)
        || confirmed('next-section', item) || confirmed('external-link', item) || confirmed('language-action', item)
        || (item.role === 'ind' && confirmed('indicator', item)?.mode !== 'static')
        || (item.role === 'switch' && !isPassThroughSwitch(item, container))
        || variantActionInteractive(item) || tabBoundInteractive(item)));
      const hasInteractiveDescendant = (item, container) => Boolean(isInteractiveLike(item, container)
        || collectChildren(item).some((child) => hasInteractiveDescendant(child, item)));
      const hasLowerInteractiveOverlap = (target, container) => {
        if (!target?.pageBox || !container) return false;
        const siblings = collectChildren(container);
        let pos = siblings.indexOf(target);
        if (pos < 0) pos = siblings.findIndex((sib) => (sib.ancestorIds ?? []).includes(target.id));
        return pos > 0 && siblings.slice(0, pos).some((sib) => hasInteractiveDescendant(sib, container) && boxesOverlap(target.pageBox, sib.pageBox));
      };
      const isPassThroughSwitch = (target, container) => Boolean(target?.role === 'switch'
        && !selfInteractive(target)
        && !Boolean(confirmed('next-section', target) || confirmed('external-link', target) || confirmed('language-action', target))
        && (switchCoversStageWidth(target) || hasLowerInteractiveOverlap(target, container)));
      const layoutSwitchContainer = node.role === 'switch'
        ? isPassThroughSwitch(node, parent ?? section)
        : (parent?.role === 'switch' && !['sec', 'modal'].includes(node.role) && !selfInteractive(node) && !obligationInteractive
          ? isPassThroughSwitch(parent, byRef.get(ref({ scope: parent.scope, id: parent.parentId })) ?? section)
          : false);
      const passive = !['sec', 'modal'].includes(node.role)
        && (node.role === 'switch' ? layoutSwitchContainer
          : (layoutSwitchContainer || (!hasInteractiveSubtree(node) && !obligationInteractive)));
      const decorativeImg = node.role === 'img' && !node.action && !ownTab && !obligationInteractive && !hasInteractiveSubtree(node);
      const navControlOf = () => {
        if (parent?.action?.type === 'go-section') return parent;
        for (const ancestorId of [...(node.ancestorIds ?? [])].reverse()) {
          const owner = byRef.get(ref({ scope: node.scope, id: ancestorId }));
          if (owner?.action?.type === 'go-section') return owner;
        }
        return null;
      };
      const navControl = navControlOf();
      const navOwner = navControl ? navArt(navControl) : null;
      const navLayerId = navOwner?.layer.id;
      const isNavLayer = Boolean(navOwner?.authored && navLayerId
        && (node.id === navLayerId
          || (navControl && descendantId(navControl, node) === navLayerId)
          || descendantId(parent, node) === navLayerId));
      if (isNavLayer) {
        layouts[end].push('[data-nav-control]:not([aria-current="true"]) .' + id + '{visibility:hidden}\n'
          + '[data-nav-control][aria-current="true"] .' + id + '{visibility:visible}\n');
      }
      const hostFix = (!projection || drawnVariant?.owner === section) && isScreenParent
        && (sideFix(node, screenHost, children) || (end === 'pc' && viewportRail(node, screenHost) === 'top'));
      const fixUnit = Boolean(inheritedFix || hostFix);
      let pointerEvents = passive ? 'none' : null;
      if (node.role === 'switch' && !layoutSwitchContainer) pointerEvents = 'auto';
      if (placement?.panel && placement.owner?.pagination?.panels?.length > 1 && node.role === 'img' && asset) {
        const nodePageBox = node.box?.w > 0 && node.box?.h > 0
          ? instancePageBox(node, placement.root, placement.owner, originOf) : node.pageBox;
        const ownerBox = placement.owner.pageBox;
        const fullPanelImage = Boolean(ownerBox?.w > 0 && ownerBox?.h > 0
          && nodePageBox?.w >= ownerBox.w * 0.9 && nodePageBox?.h >= ownerBox.h * 0.9);
        let overlapsLowerBtn = false;
        for (let cur = placement.owner; cur; cur = originOf(cur)) {
          const curParent = originOf(cur);
          if (!curParent) break;
          const siblings = collectChildren(curParent);
          let pos = siblings.indexOf(cur);
          if (pos < 0) {
            pos = siblings.findIndex((sib) => sib === placement.owner || (sib.ancestorIds ?? []).includes(cur.id));
          }
          if (pos > 0 && siblings.slice(0, pos).some((sib) =>
            hasInteractiveDescendant(sib, curParent) && boxesOverlap(nodePageBox, sib.pageBox))) {
            overlapsLowerBtn = true;
            break;
          }
          if (cur === section) break;
        }
        const panelPeers = Array.isArray(placement.variantNodes) ? placement.variantNodes : [];
        const peerPanelRow = panelData.find((row) => row.subject.id === placement.root.id
          && row.subject.scope === placement.root.scope && row.evidence.owner?.id === placement.owner.id);
        const isPanelDynamicLink = (peer) => {
          const pf = peerPanelRow?.contract.fields?.find((field) => field.nodeId === peer.id || ref(field.node) === ref(peer));
          if (!pf) return false;
          const pb = normalizePanelBinding(pf, peerPanelRow?.evidence?.projection,
            { roleHint: peer.role === 'copy' ? 'text' : peer.role === 'img' ? 'image' : null });
          return pb?.field?.target === 'link';
        };
        const hasInstanceAction = (peer) => {
          const source = placement.sources?.get(peer.id);
          return (source && (selfInteractive(source) || confirmed('language-action', source)))
            || declaredStateField(peer, placement)?.target === 'link';
        };
        const panelControls = panelPeers.filter((peer) => ref(peer) !== ref(placement.root)
          && (isInteractiveLike(peer, placement.root) || isPanelDynamicLink(peer) || hasInstanceAction(peer)));
        const controlBoxes = panelControls.filter((peer) => peer !== node).map((peer) => ({
          peer, box: peer.box?.w > 0 && peer.box?.h > 0
            ? instancePageBox(peer, placement.root, placement.owner, originOf) : peer.pageBox,
        }));
        const overlaps = controlBoxes.filter(({ box }) => boxesOverlap(nodePageBox, box));
        if (!fullPanelImage && !overlapsLowerBtn && !overlaps.length) pointerEvents = 'auto';
        // Keep the whole image passive. Only the space above independent paging controls can start a drag.
        else if (placement.passThrough && decorativeImg && !fullPanelImage && !overlapsLowerBtn && overlaps.length
          && !panelControls.some((peer) => ref(peer) === ref(node) || peer.ancestorIds?.includes(node.id))
          && overlaps.every(({ peer }) => {
            const indicator = confirmed('indicator', peer);
            return peer.role === 'ind' && indicator?.mode === 'interactive' && ref(indicator.owner) === ref(placement.owner)
              && !selfInteractive(peer) && !isPanelDynamicLink(peer) && !hasInstanceAction(peer)
              && !variantActionInteractive(peer) && !tabBoundInteractive(peer) && !node.ancestorIds?.includes(peer.id);
          })) {
          const { x, y, w, h } = nodePageBox;
          const left = Math.max(x, ownerBox.x);
          const top = Math.max(y, ownerBox.y);
          const right = Math.min(x + w, ownerBox.x + ownerBox.w);
          const bottom = Math.min(y + h, ownerBox.y + ownerBox.h, ...overlaps.map(({ box }) => box.y));
          const centerX = ownerBox.x + ownerBox.w / 2;
          const centerY = ownerBox.y + ownerBox.h / 2;
          const region = { x: left, y: top, w: right - left, h: bottom - top };
          if (left <= centerX && centerX < right && top <= centerY && centerY < bottom
            && !controlBoxes.some(({ box }) => boxesOverlap(region, box))) {
            const inset = [(top - y) / h, (x + w - right) / w, (y + h - bottom) / h, (left - x) / w]
              .map((fraction) => fraction * 100 + '%').join(' ');
            layouts[end].push('.' + id + '::after{content:"";position:absolute;inset:' + inset + ';pointer-events:auto}\n');
          }
        }
      }
      const rotationPlan = rotationPlanFor(node, parent, placement, worldContext);
      recordAppliedWorld(node, rotationPlan);
      if (worldContext && worldContext.ownerWorld) {
        const ownOffset = rotationPlan ? rotationPlan.offset : {
          x: nodeRuleBoxFor(node, parent)?.x ?? 0, y: nodeRuleBoxFor(node, parent)?.y ?? 0,
        };
        childWorldContext = { ...worldContext, domOrigin: {
          x: worldContext.domOrigin.x + ownOffset.x, y: worldContext.domOrigin.y + ownOffset.y,
        } };
      }
      const ruleIndex = layouts[end].length;
      layouts[end].push(rule(node, parent, id, index, family, asset, cover, children, (section ?? parent)?.box ?? {}, decorativeImg, fixUnit,
        pointerEvents, false, rotationPlan, textVariation, effectiveFont));
      if (!rotationPlan && (!projection || drawnVariant?.owner === section) && end === 'mobile' && isScreenParent && node.parentBox && node.part !== 'foreground' && !['bg','kv','fix'].includes(node.role)) {
        const railH = collectChildren(parent).find((item) => viewportRail(item, parent) === 'bottom')?.parentBox?.h ?? 0;
        const decision = bottomAnchorCandidate(node.parentBox, parent.box, railH);
        const siblings = collectChildren(parent).filter((item) => item !== node).map((item) => ({ ...item, rail: viewportRail(item, parent) }));
        if (decision && !bottomAnchorHits(node.parentBox, siblings, parent.box, railH)) {
          traceBottom = true;
          layouts[end].push('.' + id + '{align-self:end;margin-top:0;margin-bottom:' + (decision.bottomOffset / 200) + 'rem}\n');
        }
      }
      const railEdge = node.parentId===screenHost?.id ? viewportRail(node,screenHost) : null;
      const parentRail = parent && parent.parentId===screenHost?.id && viewportRail(parent,screenHost);
      let railBleed = false;
      let railEnd = false;
      if (!rotationPlan && parentRail && node.pageBox && parent.pageBox) {
        const {w:width}=parent.pageBox;
        const {w,x:pageX}=node.pageBox;
        const left=pageX-parent.pageBox.x;
        const right=width-left-w;
        const group = node.parentId !== parent.id ? tightHorizontalGroup(node, parent, nodes) : null;
        const probe = group?.pageBox ?? node.pageBox;
        const probeCenter = probe.x - parent.pageBox.x + (group ? probe.w : w) / 2;
        const absolute = node.part === 'foreground' || node.layout?.layoutPositioning === 'ABSOLUTE';
        const bleed = ['img','bg'].includes(node.role) && left <= width*.02 && right <= width*.02 && w>=width*.98;
        const rem = value => value/200+'rem';
        let anchor;
        if (bleed) {
          railBleed = true;
          anchor='width:calc(100% + '+rem(w-width)+');';
          const art = asset?.box, page = node.pageBox;
          const offset = art && page ? art.x - page.x : 0;
          const stretch = art && page?.w > 0 && (Math.abs(art.w - page.w) > 0.5 || Math.abs(offset) > 0.5)
            ? 'width:calc(100% * ' + (art.w / page.w) + ');left:calc(100% * ' + (offset / page.w) + ');'
            : 'width:100%;';
          layouts[end].push('.' + id + '>.art{' + stretch + '}\n');
        } else if (isEndQuadrant(probeCenter, width)) {
          anchor=absolute ? 'left:auto;right:'+rem(right)+';'
            : 'justify-self:end;margin-left:0;margin-right:'+rem(right)+';';
          if (end === 'mobile' && parentRail === 'top' && absolute) railEnd = true;
        } else if (probeCenter >= width*.3) anchor=absolute ? 'left:calc(50% + '+rem(left-width/2)+');'
          : 'justify-self:center;margin-left:'+rem(2*(left+w/2-width/2))+';';
        if (anchor && railEnd) layouts[end].push('.module#' + id + '[data-rail-end]{left:auto;right:' + rem(right) + '}\n');
        else if (anchor) layouts[end].push('.'+id+'{'+anchor+'}\n');
      }
      const trace = { end, scope: node.scope, nodeId: node.id, role: node.role ?? null, part: node.part ?? null, module: section?.id ?? null, domId: id,
        heroCover: typeof traceHero === 'string' || traceHero === true ? traceHero : null, bottomAnchor: traceBottom,
        asset: asset?.path ?? null, text: node.text?.characters ?? null, designBox: node.pageBox ?? null, ancestors: node.ancestorIds ?? [],
        // issue #243：hot/ 设计外观事实——有可见填充/描边记 painted，供 C3 核验 DOM 里真有这颗 art
        ...(node.role === 'hot' ? { hotPaint: asset ? 'image' : (hotArt ? 'painted' : 'transparent') } : {}) };
      if (fontVariation.applied && node.text?.characters?.trim() && !asset?.fontExportText) {
        const identity = fontVariation.binding?.identity;
        const effects = (node.text.effects ?? []).filter((effect) => ['DROP_SHADOW', 'INNER_SHADOW', 'LAYER_BLUR'].includes(effect?.type));
        const allChars = [...new Set([...String(node.text.characters)].filter((ch) => ![10, 13, 32].includes(ch.codePointAt(0))))];
        const resourceList = (fontVariation.binding?.resources?.length
          ? fontVariation.binding.resources
          : [{ alias: fontVariation.binding.alias, digest: fontVariation.binding.digest, identity, bytes: null }]);
        const resources = resourceList.map((resource, index) => {
          const resIdentity = resource.identity;
          let coveredChars = null;
          let missingChars = null;
          let coverageError = null;
          if (resource.bytes) {
            try {
              const missing = missingGlyphs(resource.bytes, node.text.characters);
              missingChars = allChars.filter((ch) => missing.includes(ch));
              coveredChars = allChars.filter((ch) => !missing.includes(ch));
            } catch (error) {
              coverageError = String(error?.message ?? error);
            }
          } else {
            coverageError = '缺少字体字节，无法核验补字覆盖';
          }
          let expectedAxes = null;
          let variationSettings = null;
          let ownInstance = null;
          if (resIdentity) {
            // 主资源使用已核验 resolution；其他已选栈资源按同一实际生效身份各自 fvar 解析预期轴。
            const own = fontVariation.binding?.resources?.[0] === resource
              ? fontVariation.resolution
              : resolveFontInstance({
                identity: resIdentity,
                resource: { sha256: resource.digest },
                text: {
                  ...node.text, fontFamily: effectiveFont.family, fontWeight: effectiveFont.weight,
                  fontStyle: effectiveFont.style, fontPostScriptName: effectiveFont.postScriptName,
                },
                faceFamily: effectiveFont.family,
              });
            ownInstance = own?.instance ?? null;
            if (own.applied) {
              expectedAxes = { ...own.axes };
              variationSettings = own.variationSettings;
            }
          }
          return {
            alias: resource.alias,
            digest: resource.digest ?? null,
            postscript: resIdentity?.postscript ?? null,
            family: resIdentity?.family ?? null,
            familyAliases: familyAliasesForResource({ identity: resIdentity }),
            postscriptAliases: postscriptAliasesForResource({
              identity: resIdentity,
              weight: effectiveFont?.weight ?? node.text?.fontWeight ?? null,
              axes: expectedAxes,
              instance: ownInstance,
            }),
            primary: index === 0,
            expectedAxes,
            variationSettings,
            coveredChars,
            missingChars,
            coverageError,
          };
        });
        const weightCss = effectiveFont?.weight ?? node.text.fontWeight ?? null;
        const sourceFontSize = Number(node.text.fontSize);
        const sourceLineHeight = Number(node.text.lineHeightPercent) > 0
          ? sourceFontSize * Number(node.text.lineHeightPercent) / 100
          : Number(node.text.lineHeight) > 0 ? Number(node.text.lineHeight) : sourceFontSize * 1.2;
        trace.fontInstance = {
          expectedAxes: { ...fontVariation.resolution.axes },
          variationSettings: fontVariation.variationSettings,
          firstAlias: fontVariation.binding.alias,
          postscript: identity?.postscript ?? null,
          family: identity?.family ?? null,
          resources,
          fontSize: node.text.fontSize ?? null,
          fontWeight: weightCss,
          fontItalic: /italic/i.test(String(effectiveFont?.style ?? effectiveFont?.postScriptName ?? node.text.fontStyle ?? node.text.fontPostScriptName ?? '')),
          letterSpacing: Number.isFinite(Number(node.text.letterSpacing)) ? Number(node.text.letterSpacing) : 0,
          lineHeight: Number.isFinite(sourceLineHeight) ? sourceLineHeight : null,
          text: node.text.characters,
          renderBox: node.renderBox ? { w: node.renderBox.w, h: node.renderBox.h } : null,
          layoutWidth: node.parentBox?.w ?? node.pageBox?.w ?? null,
          autoResize: node.text.autoResize ?? null,
          autoWidth: node.text.autoResize === 'WIDTH_AND_HEIGHT',
          singleLine: typeof node.text.characters === 'string' && !node.text.characters.includes('\n'),
          noRotation: !(Number(node.rotation ?? 0) % 360),
          noEffects: effects.length === 0 && !(Number(node.text.strokeWeight) > 0),
          effects: effects.length > 0 || Number(node.text.strokeWeight) > 0,
          rotation: Number(node.rotation ?? 0) || 0,
          source: fontVariation.resolution.source,
          instance: fontVariation.resolution.instance,
          effectiveFont: effectiveFont ? {
            family: effectiveFont.family,
            weight: effectiveFont.weight,
            style: effectiveFont.style,
            postScriptName: effectiveFont.postScriptName,
            source: effectiveFont.source,
          } : null,
        };
      }
      if (railEdge) trace.viewportRail = railEdge;
      // fix 缩放上下文：像素核验按节点所在 rail/fix 的真实 CSS 缩放（nav-unit 顶条 /
      // social-unit 侧栏 / rem 正文）推导期望几何，不能用单一 min 缩放套全部（issue #231-3）。
      if (node.role === 'fix' && fixUnit) {
        trace.fixScale = sideFix(node, section, children) ? 'social-unit' : 'nav-unit';
        trace.fixConstraints = {
          horizontal: node.layout?.constraints?.horizontal ?? 'LEFT',
          vertical: node.layout?.constraints?.vertical ?? 'TOP',
        };
      }
      if (placement || rotationPlan?.instanceBox) {
        const placementBox = rotationPlan?.instanceBox
          ?? (packedLiveText(node) && worldContext ? placementTextInstance(node, worldContext).box : null);
        if (placementBox || (placement && node.box?.w > 0 && node.box?.h > 0)) {
          trace.pageDesignBox = placementBox
            ?? (placement ? instancePageBox(node, placement.root, placement.owner, originOf) : null);
        }
        if (placement?.overlay) trace.hiddenOverlay = placement.overlay;
      }
      const rail = parent?.role === 'fix' && parent.layout?.constraints?.vertical === 'CENTER' && parent.layout?.layoutMode === 'VERTICAL'
        ? parent : node.ancestorIds?.map((id) => byRef.get(ref({ scope:node.scope,id })))
          .find((owner) => owner?.role === 'fix' && owner.layout?.constraints?.vertical === 'CENTER' && owner.layout?.layoutMode === 'VERTICAL');
      if (asset && decorativeImg && rail && section && node.pageBox && rail.pageBox && Math.abs(rail.parentBox.y + rail.parentBox.h/2 - section.box.h/2) < 1) {
        const y = '((100dvh - ' + rail.parentBox.h/200 + 'rem) / 2 + ' + (node.pageBox.y - rail.pageBox.y)/200 + 'rem)';
        layouts[end].push('.' + id + '>.art{transform:translateY(calc(round(down,calc(' + y + '),1px) - ' + y + '))}\n');
      }
      const overlay = node.role === 'modal';
      const stageBox = section?.box ?? sections[0]?.box;
      const fullOverlay = fullscreenModal(node, children, stageBox, collectChildren);
      const frameBox = node.parentBox ?? node.box;
      const canvasOverlay = overlay && Boolean(
        coversCanvas(frameBox, stageBox)
        || (frameBox && stageBox && stageBox.w > 0 && stageBox.h > 0
          && frameBox.w >= stageBox.w * 0.95 && frameBox.h >= stageBox.h * 0.95)
      );
      const anchorClose = fullOverlay || coversCanvas(frameBox, stageBox);
      const cornerClose = anchorClose ? soleCornerClose(children, node, collectChildren) : null;
      const centeredDialog = Boolean(fullOverlay && cornerClose && panelIsCentered(children.filter((child) => child !== cornerClose.child && child.role !== 'bg'), node));
      if (cornerClose && cornerClose.child.parentId !== node.id) skipClose.add(cornerClose.child.id);
      const widthPanelArt = overlay && !fullOverlay && end === 'mobile'
        ? widthPanelArtwork(node, { stage: stageBox, frame: frameBox, nodes: productNodes, assets, available, collectChildren,
          domIdOf: (item) => slug(end, item) + projection + (available(item) ? '' : '-art') })
        : null;
      const widthPanel = widthPanelArt ? {
        artId: widthPanelArt.domId,
        frameWidth: frameBox.w,
        frameHeight: frameBox.h,
        artBox: widthPanelArt.box,
        closeBox: cornerClose?.box ?? null,
        closeId: cornerClose ? slug(end, cornerClose.child) : null,
      } : null;
      // issue #389 SC-B3：超宽底图（左右超出弹窗框）独立铺满视口自然裁切；
      // 透明全舞台弹窗仅唯一右贴可见面板、或弹窗框本身右锚舞台右边，判为右侧抽屉。
      const overlayBleedChildren = overlay && !fullOverlay && !widthPanel && frameBox?.w > 0 && frameBox?.h > 0
        ? children.filter((child) => {
          if (child === cornerClose?.child) return false;
          const box = child.parentBox;
          const art = assets.get(child.id);
          if (!box || !art?.box) return false;
          return box.w > frameBox.w * 1.05 && box.h >= frameBox.h * 0.45
            && box.x < -frameBox.w * 0.05 && box.x + box.w > frameBox.w * 1.05;
        })
        : [];
      const overlayBleedSet = new Set(overlayBleedChildren);
      const panelChildren = overlay && !fullOverlay && !widthPanel && frameBox?.w > 0 && frameBox?.h > 0
        ? children.filter((child) => child !== cornerClose?.child && !overlayBleedSet.has(child)
          && child.role !== 'bg' && child.parentBox && child.parentBox.w > 0 && child.parentBox.h > 0)
        : [];
      const rightPanels = panelChildren.filter((child) => {
        const box = child.parentBox;
        return box.w < frameBox.w * 0.9 && box.h >= frameBox.h * 0.45
          && Math.abs((box.x + box.w) - frameBox.w) <= Math.max(2, frameBox.w * 0.005)
          && box.x > frameBox.w * 0.35;
      });
      const centeredPanel = panelChildren.some((child) => {
        const box = child.parentBox;
        return box.w >= frameBox.w * 0.15 && box.h >= frameBox.h * 0.15
          && Math.abs((box.x + box.w / 2) - frameBox.w / 2) <= Math.max(4, frameBox.w * 0.06);
      });
      const panelRightDrawer = rightPanels.length === 1 && !centeredPanel
        && panelChildren.every((child) => child === rightPanels[0] || child.parentBox.w * child.parentBox.h <= frameBox.w * frameBox.h * 0.08);
      const frameRightAnchored = Boolean(stageBox?.w > 0 && frameBox?.w > 0
        && frameBox.w < stageBox.w * 0.98
        && Math.abs(frameBox.x + frameBox.w - stageBox.w) <= Math.max(2, stageBox.w * 0.005));
      const drawerRight = Boolean(overlay && !fullOverlay && !widthPanel && stageBox?.w > 0 && frameBox?.w > 0
        && (frameRightAnchored || panelRightDrawer));
      // issue #237 决办：遮罩是流程的一部分，所有弹窗打开时统一 60% 黑色遮罩（CSS .overlay），
      // 不依赖设计稿（本稿遮罩画在 ref/ 不出页）；稿上全屏遮罩层被跳过渲染，不重复叠加。
      if (fullOverlay) trace.fullscreen = true;
      if (centeredDialog) trace.centeredDialog = true;
      if (widthPanel) trace.widthPanel = widthPanel;
      if (drawerRight) trace.drawerRight = true;
      nodesTrace.push(trace);
      let tag = node.role === 'sec' ? 'section' : node.role === 'nav' ? 'nav' : node.text ? 'p' : 'div';
      let attrs = attr('id', id) + attr('class', [node.role === 'sec' ? 'screen' : 'module', id,
        node.text ? 'copy' : '', overlay ? 'overlay' : '', fullOverlay ? 'overlay-fullscreen' : '', fullOverlay && centeredDialog ? 'overlay-centered' : '',
        node.role === 'sec' && sectionIndex === 0 ? 'screen-first' : '',
        parent?.role === 'modal' && node.role === 'bg' ? 'overlay-backdrop' : ''].filter(Boolean).join(' '));
      if (railEdge) attrs += attr('data-viewport-rail',railEdge);
      const side = isScreenParent ? sideFix(node, screenHost, children) : null;
      if (side) { trace.side = side; attrs += attr('data-viewport-side', side); }
      if (fixUnit && parent && (node.role === 'dropmenu' || node.pagination?.kind === 'panels') && (parent.role === 'fix' ? sideFix(parent, section, collectChildren(parent)) : false)) { trace.sidePopover = true; attrs += ' data-side-popover'; }
      if (railBleed) attrs += attr('data-rail-bleed','1');
      if (railEnd) attrs += attr('data-rail-end','1');
      attrs += attr('data-nav-copy',navCopies.get(ref(node)));
      let tab = tabBindings.find((item) => item.end === end && ref(item.tab) === ref(node));
      const variantOwner = placement?.owner ?? drawnVariant?.owner;
      const variantRoot = placement?.root ?? drawnVariant?.root;
      const variantAction = (obligations?.obligations ?? []).find((row) => row.end === end && row.kind === 'variant-action'
        && row.status === 'determined' && ref(row.subject) === ref(node) && ref(row.evidence.owner) === ref(variantOwner)
        && ref(row.evidence.panel) === ref(variantRoot))?.contract.action;
      const menuSelectDomIds = (owner, ownerDomId) => {
        if (!owner || !ownerDomId) return [];
        const used = sourceVariant(owner);
        const set = inventory.attachments?.componentSets?.find((item) => item.id === used?.componentSetId);
        const out = [];
        const seen = new Set();
        for (const variant of set?.variants ?? []) {
          for (const item of variant.nodes ?? []) {
            if (item.role !== 'dyn' || item.visible === false) continue;
            const domId = slug(end, item) + '-' + ownerDomId;
            if (seen.has(domId)) continue;
            seen.add(domId);
            out.push(domId);
          }
        }
        return out;
      };
      const menuSelectAction = variantAction?.type === 'menu-select' ? {
        type: 'menu-select',
        value: variantAction.value ?? null,
        targets: variantAction.value == null ? [] : menuSelectDomIds(variantOwner ?? placement?.owner,
          placement?.ownerDomId ?? (variantOwner ? slug(end, variantOwner) : null)),
      } : null;
      if (variantAction?.type === 'switch-tab') {
        const {owner,panel} = variantAction;
        const declared = tabGroupMaps.get(ref(owner))?.find(binding => ref(binding.panel) === ref(panel));
        tab = { ...declared, switch:owner, panel, selection:'none' };
        trace.variantTabTarget = renderRef(panel);
      }
      if (!tab && tabCtx && node.role === 'btn' && variantAction?.type !== 'decorative') {
        const wanted = normalizeVariantName(node.label ?? node.name);
        tab = tabCtx.bindings.find((item) => normalizeVariantName(byRef.get(ref(item.tab))?.label ?? byRef.get(ref(item.tab))?.name) === wanted)
          ?? tabCtx.bindings.find((item) => ref(item.panel) && normalizeVariantName(
            (inventory.attachments?.componentSets ?? []).find((set) => 'component-set:' + set.id === item.panel?.scope)?.variants?.find((variant) => variant.id === item.panel?.id)?.name
          ) === wanted) ?? null;
      }
      const tabBound = Boolean(tab);
      const visibleLabel = (item) => item.text?.characters?.trim() || collectChildren(item).map(visibleLabel).filter(Boolean).join(' ').trim();
      const textLabel = visibleLabel(node);
      const motionAttrs = ({rule,trigger,unit}) => attr('data-motion',rule) + attr('data-motion-trigger',trigger) + attr('data-motion-unit',unit);
      const instanceSource = placement?.sources?.get(node.id);
      if (instanceSource) {
        trace.sourceNodeId = instanceSource.stateHostId || instanceSource.id;
        trace.sourceScope = instanceSource.scope;
      }
      if (placement?.panel?.panelState?.owner) trace.panelOwnerDomId = placement.panel.panelState.owner;
      const nestedButton = (node.ancestorIds ?? []).some((id) => ['btn', 'hot'].includes(byRef.get(ref({ scope: node.scope, id }))?.role));
      const actionNode = instanceSource?.action ? instanceSource : node;
      const externalLang = confirmed('language-action',actionNode)
        // implicitClick 语言行的义务主体是页实例展平节点；渲染对象是定义空间源节点，
        // 两者经 instanceSources 对应。源节点侧再查一次，展平主体才能兑到合同。
        ?? (instanceSource ? confirmed('language-action', instanceSource) : null);
      const external = externalLang ?? confirmed('external-link',actionNode);
      const cue = confirmed('next-section',node);
      const scrollCue = cue?.action === 'decorative' && cue.motion === 'scroll-cue';
      const action = scrollCue || variantAction?.type === 'decorative' ? null
        : menuSelectAction ? menuSelectAction
        : ['open-link','previous-page','next-page'].includes(variantAction?.type) ? variantAction
        : actionNode.action ?? (cue?.action === 'next-section' ? {type:'next-section'} : null)
        // implicitClick 语言行（含人工指定 locale 的行）：义务合同就是动作的唯一来源，
        // 稿上没有节点级动作对象。不接入则合同/todos 键有、渲染 config.links/actions 无，
        // 三处口径分岔（Issue #221 (a) key 一致性要求）。
        ?? (externalLang ? { type:'open-link', key:externalLang.key, url:externalLang.url } : null);
      if (action?.type === 'play-video') {
        const modalOwner = enclosingModal(node);
        if (modalOwner?.role === 'modal') videoModalKeys.add(ref(modalOwner));
      }
      if (variantAction?.type === 'decorative') trace.variantDecorative = true;
      if (scrollCue) {
        trace.scrollCue = 'bounce';
        attrs += ' data-scroll-cue="bounce" aria-hidden="true"';
      }
      let highlight;
      let disabledArt;
      if (nestedButton && action && !tabBound) tag = 'span';
      else if (action && !tabBound) {
        const { type, value, key, url, targets, target, property } = action;
        const sameLinkArtwork = overlay === false && String(node.scope).startsWith('modal:') && node.type === 'VECTOR'
          && type === 'open-link' && parent?.action?.type === type && key === parent.action.key && url === parent.action.url;
        const confirmedTarget = type === 'go-section' && confirmed('navigation-target',actionNode)?.target;
        const rawTargets = confirmedTarget ? [confirmedTarget] : targets ?? (target ? [target] : []);
        config.actions[id] = { type, value, property,
          targets: type === 'menu-select' ? rawTargets : rawTargets.map(variantAction?.target ? renderRef : targeted) };
        if (type === 'play-video') {
          const declaration = playVideoDeclaration(videos, key);
          if (declaration) {
            config.actions[id].key = key;
            if (!videoDeclarations.has(key)) videoDeclarations.set(key, declaration);
          }
        }
        // open-modal 语言分流：langTargets 映射页面语言→targets 内弹层，
        // 运行时按 config.language 选目标；语言未命中即该语言无动作（issue #231 决办）。
        if (type === 'open-modal' && action.langTargets) {
          const langMap = {};
          for (const [lang, target] of Object.entries(action.langTargets)) langMap[lang] = targeted(target);
          config.actions[id].langTargets = langMap;
        }
        if (action.validateInputs || (type === 'open-modal' && /预约确认|預約確認/.test(String(actionNode.name || actionNode.label || node.name || '')))) {
          config.actions[id].validateInputs = true;
        }
        if (type === 'open-link') {
          if (url != null) {
            let address;
            try { address = new URL(url); } catch { requireAssets(false, '外链格式无效'); }
            requireAssets(['http:','https:'].includes(address.protocol) && !address.username && !address.password, '外链必须是无凭据的 HTTP(S)');
          }
          const testAddress = isTestUrl(url);
          requireAssets(!testAddress || obligations?.source?.frozenPackSha256 || external, '生产外链含测试地址：' + actionNode.id);
          const language = placement?.owner.role === 'dropmenu';
          const sameSource = instanceSource && descendantId(placement.owner,instanceSource);
          const linkKey = external?.key ?? (testAddress || language
            ? (language ? languageLinkKey(sameSource ? node : actionNode) : 'pending-' + sha256Hex(sameSource ? ref(node) : ref(actionNode)).slice(0,16)) : key ?? id);
          // 键共享断言：只约束 language-action 义务合同键与渲染散列同口径
          //（社媒 external-link 的合同键是业务键不是 languageLinkKey，不在本断言范围，
          // 否则会误报组件内社媒链接，破坏社媒归并行为）。分岔时 fail-visible，不静默选边。
          if (externalLang?.key && sameSource) {
            const shared = languageLinkKey(node);
            requireAssets(externalLang.key === shared || externalLang.key === languageLinkKey(actionNode),
              '语言义务键与渲染散列不一致：' + externalLang.key + ' / ' + shared);
          }
          const address = external ? external.url : testAddress ? null : url ?? null;
          requireAssets(!isTestUrl(address) && (!Object.hasOwn(config.links,linkKey) || config.links[linkKey] === address),
            '生产外链键或地址冲突：' + linkKey);
          config.links[linkKey] = address;
          config.actions[id].key = linkKey;
        }
        if (['next-page','previous-page'].includes(type)) {
          attrs += ' data-page-arrow';
          const disabledLayer = authoredDisabledArrow(inventory,node);
          disabledArt = disabledLayer && assets.get(disabledLayer.id);
          if (disabledArt) {
            attrs += ' data-authored-disabled';
            trace.disabledArrowNodeId = disabledLayer.id;
          }
        }
        tag = sameLinkArtwork ? 'span' : 'button';
        attrs += sameLinkArtwork ? ' data-action aria-hidden="true"'
          : ' type="button" data-action' + attr('aria-label', (['previous-page','next-page'].includes(type) ? ({cn:['上一页','下一页'],tw:['上一頁','下一頁'],en:['Previous page','Next page'],jp:['前のページ','次のページ'],kr:['이전 페이지','다음 페이지']}[baseLanguage] ?? ['Previous page','Next page'])[Number(type === 'next-page')] : external?.identity || textLabel || node.label || type)) + (type === 'copy-text' ? ' data-copy' : '');
        if (type === 'go-section') {
          attrs += ' data-nav-control' + attr('data-nav-group',navGroups.get(ref(node)));
          highlight = navArt(node);
          if (highlight?.authored) attrs += ' aria-current="true"';
        }
        if (type === 'next-section') attrs += ' data-next-section';
      }
      let selectedArt;
      if (tab) {
        if (tabCtx?.embeddedMap && !children.some((child) => child.role === 'btn' || child.action)) {
          tabCtx.embeddedMap.set(renderRef(tab.panel), id);
        }
        const hasChildButtons = children.some((child) => child.role === 'btn' || child.action);
        if (!hasChildButtons && placement?.panel?.panelState && placement.panel.panelState.initial) {
          placement.panel.panelState.tabOpeners[renderRef(tab.panel)] = id;
        } else if (!hasChildButtons && !placement && String(tab.panel.scope).startsWith('component-set:')) {
          const owner = renderRef(tab.switch);
          if (!externalTabOpeners.has(owner)) externalTabOpeners.set(owner,{});
          externalTabOpeners.get(owner)[renderRef(tab.panel)] = id;
        }
        if (!hasChildButtons) tag = 'button';
        attrs += (hasChildButtons ? '' : ' type="button"') + ' role="tab" aria-selected="false"' + attr('data-tab-group', groupKey(byRef.get(ref(tab.switch))))
          + attr('data-tab-target', renderRef(tab.panel)) + attr('data-content-key', groupKey(byRef.get(ref(tab.panel)))) + attr('aria-controls', renderRef(tab.panel));
        const panelVariant = (inventory.attachments?.componentSets ?? []).find((set) => set.id === String(tab.panel?.scope ?? '').replace(/^component-set:/, ''))
          ?.variants?.find((variant) => variant.id === tab.panel?.id);
        const tabVariant = panelVariant && normalizeVariantName(panelVariant.name);
        if (tabVariant) attrs += attr('data-tab-variant', tabVariant);
        const groupBindings = tabBindings.filter((item) => item.end === end && ref(item.switch) === ref(tab.switch));
        if ((!placement?.panel || node.role !== 'btn') && groupBindings.length > 1 && String(tab.panel?.scope ?? '').startsWith('component-set:')) {
          const regions = groupBindings.flatMap((item) => {
            const regionNode = byRef.get(ref(item.tab));
            const box = regionNode?.parentBox;
            if (!box || item.tab === node) return [];
            return [{ key: groupKey(byRef.get(ref(item.panel))), target: renderRef(item.panel),
              x: box.x, y: box.y, w: box.w, h: box.h }];
          });
          if (regions.length) attrs += attr('data-tab-regions', JSON.stringify(regions))
            + attr('data-design-w', node.parentBox?.w ?? node.pageBox?.w) + attr('data-design-h', node.parentBox?.h ?? node.pageBox?.h);
        }
        if (tab.selectedArt) {
          const artwork = byRef.get(ref(tab.selectedArt));
          selectedArt = artwork && assets.get(artwork.id);
          requireAssets(selectedArt && artwork.ancestorIds?.includes(node.id) && artwork.scope === node.scope,
            'H29 选中图无本端 TAB 内已核验素材：' + end + ' / ' + node.id);
          attrs += attr('data-selected-image', selectedArt.sha256);
        } else if (tab.selection === 'sliding-indicator') attrs += attr('data-selected-image', 'sliding-indicator');
      }
      const tabPanel = tabBindings.some((item) => item.end === end && ref(item.panel) === ref(node));
      if (tabPanel) attrs += ' role="tabpanel"';
      if (node.pagination) {
        const { kind, panels, list, perPage } = node.pagination;
        attrs += attr('data-carousel', groupKey(node));
        config.bindings[id] = { pagination: { kind, panels: panels?.filter((panel) => {
          const resolved = resolveNode(panel);
          return available(resolved) || isVariantPanel(resolved);
        }).map(renderRef), list: list && renderRef(list),
          perPage: typeof perPage === 'object' ? perPage[end] : perPage } };
      }
      const indicator = confirmed('indicator',node);
      for (const relation of inventory.relations.filter((item) => ['pager','empty','ind'].includes(item.kind) && ref(item.from) === ref(node))) {
        if (relation.kind !== 'ind' || !indicator) attrs += attr('data-' + relation.kind + '-for', renderRef(relation.to));
      }
      const singleIndicator = node.role === 'ind' && indicator?.mode === 'interactive' && !placement?.panel
        ? selectedIndicator(children) : null;
      if (node.role === 'ind' && indicator) {
        trace.indicator = { owner:renderRef(indicator.owner),mode:indicator.mode };
        if (singleIndicator) {
          trace.singleIndicator = { nodeId:singleIndicator.id, width:singleIndicator.parentBox.w, height:singleIndicator.parentBox.h };
          attrs += ' data-single-indicator';
          layouts[end].push('.'+id+'{--indicator-width:'+singleIndicator.parentBox.w/200+'rem;--indicator-height:'
            +singleIndicator.parentBox.h/200+'rem}\n');
        }
        if (indicator.mode === 'static') attrs += ' data-ind-static';
        else if (!placement?.panel) attrs += attr('data-ind-for',trace.indicator.owner);
      }
      if (node.role === 'ind' && indicator?.mode !== 'static' && placement?.panel && placement.owner.pagination?.kind === 'panels') {
        const owner = placement.owner;
        const peerPanels = owner.pagination.panels.map((entry) => byRef.get(ref(entry)));
        const siblings = nodes.filter((item) => item.scope === node.scope && item.parentId === node.parentId
          && item.role === 'ind' && item.parentBox?.w > 0 && item.parentBox?.h > 0).sort((a,b) => a.parentBox.x-b.parentBox.x);
        const used = sourceVariant(owner);
        const active = peerPanels.find((entry) => ref(entry) === ref(used));
        const original = active && productNodes.filter((item) => item.role === 'ind' && item.ancestorIds?.includes(owner.id)
          && inventory.relations.some((edge) => edge.kind === 'ind' && edge.status === 'determined'
            && ref(edge.from) === ref(item) && ref(edge.to) === ref(owner)));
        if (indicator?.mode === 'interactive') requireAssets(ref(indicator.owner) === ref(owner),'指示条宿主与变体实例不符：' + node.id);
        const usable=peerPanels.filter(panel=>available(panel) || isVariantPanel(panel));
        if (indicator?.mode === 'interactive' && usable.length===1 && siblings.length>0) {
          const selected=siblings.length===1 ? siblings[0] : selectedIndicator(siblings);
          requireAssets(selected,'单页变体指示条缺原稿激活段：'+owner.id);
          tag='span';
          attrs+=' data-carousel-segment data-carousel-segment-static'+attr('data-ind-for',slug(end,owner))+' aria-hidden="true"';
          trace.indicator.segment=true;
          if (selected.id!==node.id) attrs+=' hidden inert';
          else {
            attrs+=' data-carousel-segment-selected';
            const left=Math.min(...siblings.map(item=>item.parentBox.x));
            const right=Math.max(...siblings.map(item=>item.parentBox.x+item.parentBox.w));
            layouts[end].push('.module.'+id+'{position:absolute;left:'+(left+(right-left-node.parentBox.w)/2)/200
              +'rem;top:'+node.parentBox.y/200+'rem;margin:0}\n');
          }
        } else if (active && peerPanels.every((panel) => panel?.scope === active.scope) && siblings.length === peerPanels.length
          && original.length === siblings.length && new Set(original.map((item) => item.parentId)).size === 1) {
          if (trace.indicator) trace.indicator.segment=true;
          tag = 'button';
          attrs += ' type="button" data-carousel-segment' + attr('data-ind-for',slug(end,owner))
            + attr('data-carousel-page',siblings.findIndex((item) => item.id === node.id)) + attr('data-carousel-target',slug(end,owner))
            + attr('aria-label',String(siblings.findIndex((item) => item.id === node.id)+1) + '/' + siblings.length);
        }
      }
      if (['page-current','page-total'].includes(node.part)) attrs += attr('data-page-value', node.part);
      if (parent?.role === 'switch' && parent.pagination?.list && node.part !== 'empty' && !node.__emptyFor) attrs += attr('data-nonempty-for', renderRef(parent.pagination.list));
      if (node.__emptyFor) attrs += attr('data-empty-for', node.__emptyFor) + ' hidden';
      const panelRow = placement?.panel && panelData.find((row) => row.subject.id === placement.root.id
        && row.subject.scope === placement.root.scope && row.evidence.owner?.id === placement.owner.id);
      const panelField = panelRow?.contract.fields
        ?.find((field) => field.nodeId === node.id || ref(field.node) === ref(node));
      // 统一归一化：旧 {nodeId,path} 也恢复 data/field；角色按 copy→text、img→image 映射，其余留空。
      const panelBinding = panelField ? normalizePanelBinding(panelField, panelRow?.evidence?.projection,
        { roleHint: node.role === 'copy' ? 'text' : node.role === 'img' ? 'image' : null }) : null;
      const confirmedField = panelBinding?.field ?? null;
      const confirmedData = panelBinding?.data ?? null;
      const inherited = instanceSource?.bindings;
      const stateField = declaredStateField(node,placement);
      const declaration = confirmed('video-link',parent);
      const template = Boolean(node.template || node.params?.template || instanceSource?.template || instanceSource?.params?.template);
      const videoField = declaration?.path && node.role === 'item' && template
        ? { path:[...(parent.dataBinding?.path ?? []),{itemOf:parent.id},...parseDataPath(declaration.path).tokens],
          target:'link',missingMessage:declaration.missingMessage } : null;
      const visibility = node.role === 'sec' && confirmed('section-visibility',node);
      const provedHost = hostFor(node);
      const fields = { ...node.bindings, ...inherited, ...(confirmedField || videoField || stateField ? { field:confirmedField ?? videoField ?? stateField } : {}),
        ...(provedHost?.statePathTokens && !node.bindings?.state ? { state: { path: provedHost.statePathTokens, mapping: provedHost.mapping, raw: provedHost.leafField } } : {}),
        ...(visibility ? { show:{path:parseDataPath(visibility.path).tokens} } : {}) };
      if (fields.field?.raw) attrs += attr('data-field-key', fields.field.raw);
      if (fields.field?.target === 'text' && node.text && node.parentBox?.w > 0 && node.parentBox?.h > 0) {
        const text = node.text;
        const lineHeight = text.lineHeightPercent > 0 ? text.fontSize * text.lineHeightPercent / 100
          : text.lineHeight > 0 ? text.lineHeight : text.fontSize * 1.2;
        const lines = Math.max(1, Math.floor((node.parentBox.h + 1e-6) / lineHeight) || 1);
        const multi = text.truncation !== 'ENDING' && lines > 1;
        attrs += attr('data-text-slot',multi ? 'multi' : 'single');
        const align = { CENTER:'center',BOTTOM:'end' }[text.vAlign] ?? 'normal';
        layouts[end].push('.' + id + '{--text-slot-align:' + align + ';--text-slot-lines:' + lines + '}\n');
      }
      if (fields.field?.target === 'link') {
        tag = 'button';
        if (!action) attrs += ' type="button"';
        attrs += ' data-dynamic-link=""' + attr('data-missing-link',fields.field.missingMessage?.[baseLanguage]);
      }
      const becameInteractive = tag === 'button' || (tabBound && !nestedButton) || fields.field?.target === 'link';
      if ((passive || decorativeImg) && becameInteractive) {
        layouts[end][ruleIndex] = rule(node, parent, id, index, family, asset, cover, children, (section ?? parent)?.box ?? {},
          false, fixUnit, null, false, rotationPlan, textVariation, effectiveFont);
      }
      const provedList = listFor(node);
      const data = confirmedData ?? instanceSource?.dataBinding ?? node.dataBinding ?? (provedList ? { kind: 'list', path: provedList.listPathTokens, template: provedList.hostRef } : null);
      const slotDomId = (target) => {
        if (confirmedData || !instanceSource?.dataBinding) return targeted(target);
        const hits = [...placement.sources].filter(([, source]) => ref(source) === ref(target));
        requireAssets(hits.length === 1, '已确认分区接收器在实例内缺失或不唯一：' + target.id);
        return targeted({ id:hits[0][0],scope:node.scope });
      };
      if (Object.keys(fields).length || data) config.bindings[id] = { ...config.bindings[id], fields,
        data: data?.slots ? { ...data, slots:data.slots.map(slotDomId) } : data };
      if (componentInput) {
        const { receiver, valueShape, valueTypes } = componentInput;
        config.bindings[id].fields = { ...node.bindings, field: { ...node.bindings.field, receiver, valueShape, valueTypes } };
      }
      if (data) attrs += attr('data-node-key',instanceSource?.dataBinding && !confirmedData ? instanceSource.id : node.id);
      if (node.role === 'item') attrs += ' data-carousel-item' + attr('data-item-key', groupKey(node));
      if (overlay) attrs += ' data-overlay data-dismiss-backdrop hidden inert role="dialog" aria-modal="true" tabindex="-1"'
        + (drawerRight ? ' data-overlay-drawer="right"' : '')
        + (!fullOverlay ? attr('data-overlay-canvas', canvasOverlay ? '1' : '0') : '')
        + attr('data-modal-key', node.id) + attr('data-modal-pair', node.name || node.label || node.id)
        + (widthPanel ? ' data-width-panel="1"' + attr('data-width-panel-art', widthPanel.artId)
          + attr('data-width-panel-frame-width', widthPanel.frameWidth)
          + attr('data-width-panel-frame-height', widthPanel.frameHeight)
          + (widthPanel.closeBox ? attr('data-width-panel-close-box',
            [widthPanel.closeBox.x, widthPanel.closeBox.y, widthPanel.closeBox.w, widthPanel.closeBox.h].join(',')) : '') : '')
        + attr('aria-label',node.label || ({cn:'导航菜单',tw:'導覽選單'}[baseLanguage] ?? 'Navigation menu'));
      if (node.role === 'sec') attrs += ' tabindex="-1"' + attr('data-screen', sectionNumber(node));
      if (node.role === 'fix') attrs += ' data-fixed' + (!section ? attr('data-fixed-from', node.params?.from ?? 1) + (Number(node.params?.from) > 1 ? ' hidden inert' : '') : '');
      if (node.part === 'foreground') {
        attrs += ' data-foreground' + ((node.layer ?? node.params?.layer) === 'top' ? ' data-fg-layer="top"' : '');
        if (isScreenParent && node.parentBox && screenHost?.box) {
          const railH = collectChildren(screenHost).find((item) => viewportRail(item, screenHost) === 'bottom')?.parentBox?.h ?? 0;
          const art = assets.get(node.id);
          const file = art?.path && assetsRoot ? join(assetsRoot, art.path) : '';
          const image = file && existsSync(file) ? readRgba(file) : null;
          const pixel = opaquePixelBox(image);
          const painted = pixel && art?.box ? bitmapToDesign(node, art.box, pixel, image) : null;
          const anchor = foregroundAnchor(node.parentBox, screenHost.box, railH, painted);
          attrs += attr('data-fg-anchor', anchor.hAnchor + '-' + anchor.vAnchor);
        }
      }
      if (node.role === 'scroll') attrs += ' data-scrollable';
      if (tabPanel && !node.motion) attrs += motionAttrs(tabChangeMotion);
      if (node.motion) attrs += attr('data-motion', node.motion.rule) + attr('data-motion-trigger', node.motion.trigger) + attr('data-motion-unit', node.motion.unit)
        + attr('data-motion-direction', node.motion.direction);
      if (node.motion?.unit === 'batches') {
        const assigned = new Set();
        const batches = node.motion.batches.map((batch) => batch.map((reference) => {
          const [qualified, local] = reference.split('::');
          const hits = children.filter((child) => child.status === 'determined' && (reference.startsWith('node:')
            ? child.id === reference.slice(5)
            : child.role + '/' + child.label === (local ?? qualified) && (!local || qualified === 'sec/' + sectionNumber(section))));
          requireAssets(hits.length === 1 && !assigned.has(hits[0]), 'C2 无法唯一定位已声明的动效批次：' + end + ' / ' + node.id + ' / ' + reference);
          const [child] = hits;
          assigned.add(child);
          return available(child) ? slug(end,child) + projection : null;
        }).filter(Boolean)).filter((batch) => batch.length);
        attrs += attr('data-motion-batches', JSON.stringify(batches));
      }
      if (node.role === 'fix' && children.some((child)=>child.action?.type==='go-section')) attrs += ' data-intro-nav';
      if (node === heading && sectionIndex === 0) attrs += ' data-slogan';
      if (node === heading) {
        if (sectionIndex === 0 && node.text) { tag = 'h1'; titles.push(node.text.characters); }
        else tag = 'h2';
      }
      if (node.pagination?.panels) for (const panel of node.pagination.panels) requireAssets(byRef.has(ref(panel)), '轮播面板不存在');
      if (parent?.pagination?.panels?.some((panel) => ref(panel) === ref(node))) attrs += attr('data-item-key', groupKey(node));
      const whole = ['bg','kv'].includes(node.role);
      if (cover && asset && sectionIndex === 0 && !preloads.some((item)=>item.end===end)) preloads.push({ end, path:asset.path });
      const imageAlt = asset?.fontExportText ? attr('alt', asset.fontExportText.alt) : ' alt=""';
      const img = asset ? '<img class="' + (cover ? 'cover' : 'art') + '"' + imageAlt + ' draggable="false"'
        + attr('width', asset.width) + attr('height', asset.height) + ((cover || node.role === 'kv') && sectionIndex === 0 ? ' data-hero-background' : '')
        + ' data-src="' + escape(asset.path) + '"><noscript><img class="' + (cover ? 'cover' : 'art') + '"' + imageAlt + ' src="' + escape(asset.path) + '"></noscript>'
        : node.bindings?.field?.target === 'image' ? '<img class="art" alt="" draggable="false" data-src="">'
          : node.role === 'ind' || (node.role === 'btn' && String(node.scope).startsWith('modal:')) ? vectorArt(node) : '';
      // #231-1 auto-layout 精确还原：实例被 resize 或子节点跳过层展平后，子节点
      // 真实 parentBox 链位置与 flex 排布（自然宽 + itemSpacing + flex-shrink 压缩）
      // 不一致。有效位置按 parentBox 沿跳过层累加还原；与朴素 flex 预测偏差
      // 超过 0.5px 时，为该行输出逐项 margin/flex-shrink:0/align-items:flex-start
      // 覆盖，主轴与交叉轴都按设计坐标落位，禁止压缩。
      const exactRow = (items, container = node, childSuffix = projection, containerSel = null, rowWorldContext = worldContext) => {
        const rowMode = ['HORIZONTAL', 'VERTICAL'].includes(container?.layout?.layoutMode) ? container.layout.layoutMode : null;
        if (!rowMode || items.length < 1) return;
        if (container.layout?.layoutWrap === 'WRAP') return;
        const horizontal = rowMode === 'HORIZONTAL';
        const box = container.parentBox ?? container.box;
        if (!(box?.w > 0 && box?.h > 0)) return;
        const padStart = (horizontal ? container.layout.paddingLeft : container.layout.paddingTop) ?? 0;
        const spacing = container.layout.itemSpacing ?? 0;
        const rows = [];
        for (const child of items) {
          // ABSOLUTE / foreground 孩子不占 flex 流位（Figma 语义），且 rule() 已按设计坐标
          // 绝对定位——它们不该参与纠偏判定，但更不能因此让整行放弃纠偏。真稿事故：
          // auto-layout sec 里混着 ABSOLUTE 直子（导航/按钮列/面板），旧逻辑第一个
          // ABSOLUTE 孩子就 return，in-flow 孩子全部留在流起点（联动标题/日期条错位）。
          if (child.part === 'foreground' || child.layout?.layoutPositioning === 'ABSOLUTE') continue;
          if (rotationActiveChild(child, rowWorldContext)) continue;
          if (!child.parentBox) return;
          // 累加 parentBox 链直到容器本体（穿过被跳过的中间层）；这就是子节点相对
          // 容器的设计坐标（Figma parentBox 语义），无论直子还是跨层展平。
          let x = 0, y = 0, hit = false, hops = 0;
          const seenChain = new Set();
          for (let cur = child; cur && hops < 24; cur = byRef.get(ref({ id: cur.parentId, scope: child.scope })), hops++) {
            if (!cur?.parentBox || seenChain.has(cur.id)) return;
            seenChain.add(cur.id);
            if (ref(cur) === ref(container)) { hit = true; break; }
            x += cur.parentBox.x;
            y += cur.parentBox.y;
          }
          if (!hit) return;
          rows.push({ child, flat: child.parentId !== container.id,
            main: horizontal ? x : y, cross: horizontal ? y : x, size: horizontal ? child.parentBox.w : child.parentBox.h });
        }
        if (!rows.length) return;
        // 偏差判定：跨层展平的恒按精确还原；直子与朴素 flex（自然序 + itemSpacing）一致时不动。
        let naive = padStart;
        let deviated = rows.some((row) => row.flat);
        // 交叉轴也要核对：主轴一致不代表整行按稿摆放。真稿事故：VERTICAL auto-layout
        // 容器未配 counterAxis 对齐时孩子挤在 x=0（联动标题应居中、日期条 x≈714），
        // 只看主轴永远判定不出偏差。交叉轴朴素预测按 counterAxisAlignItems 求：
        // MIN/未设=padding 起点，CENTER=扣掉双端 padding 居中，MAX=扣右/底 padding 尾对齐。
        const crossAlign = container.layout?.counterAxisAlignItems;
        const padCrossStart = (horizontal ? container.layout.paddingTop : container.layout.paddingLeft) ?? 0;
        const padCrossEnd = (horizontal ? container.layout.paddingBottom : container.layout.paddingRight) ?? 0;
        const crossExtent = (horizontal ? box.h : box.w) - padCrossStart - padCrossEnd;
        if (!deviated) for (const row of rows) {
          const crossSize = horizontal ? row.child.parentBox.h : row.child.parentBox.w;
          let naiveCross;
          if (crossAlign === 'CENTER') naiveCross = padCrossStart + (crossExtent - crossSize) / 2;
          else if (crossAlign === 'MAX') naiveCross = padCrossStart + crossExtent - crossSize;
          else naiveCross = padCrossStart;
          // SPACE_BETWEEN / BASELINE 交叉轴没有逐元素确定解——只要主轴贴合就信任流排布。
          const crossKnowable = !crossAlign || ['MIN','CENTER','MAX'].includes(crossAlign);
          if (Math.abs(row.main - naive) > 0.5 || (crossKnowable && Math.abs(row.cross - naiveCross) > 0.5)) { deviated = true; break; }
          naive += row.size + spacing;
        }
        if (!deviated) return;
        // 与朴素 flex 不符：整行改为按设计坐标绝对定位（脱离文档流，不受
        // DOM 顺序 / flex-shrink / itemSpacing 影响）。容器本身有显式宽高。
        const unit = (value) => fixUnit ? 'calc(' + value / 200 + ' * var(--fix-unit))' : value / 200 + 'rem';
        const decls = [];
        for (const row of rows) {
          // 被跳过的形状原语在 DOM 里的元素 id 带 '-art' 后缀（render 的 !available 分支）；
          // 选择器不带后缀就是空规则——真稿里导航竖分隔线因此留在 flex 流起点，
          // 跑进了「进入官网」按钮重叠区（真实稿 C3 修复）。
          const childId = slug(end, row.child) + childSuffix + (available(row.child) ? '' : '-art');
          // 跨层展平的孩子 rule() 已按 pageBox 相对容器定位坐标系，两者一致时
          // 直接用还原坐标；直子坐标本来就是容器坐标。
          // sec 的孩子经 .screen-content 包装层进 DOM（非 sec 直子），选择器必须穿过包装层，
          // 否则规则永不命中——真稿里联动标题/日期条因此留在 (0,0)。包装层铺满舞台
          // 与容器同坐标系，设计坐标直接可用。
          const parentSel = containerSel ?? (container.role === 'sec' ? '.' + id + '>.screen-content>.' : '.' + id + '>.');
          decls.push(parentSel + childId + '{position:absolute;left:' + unit(horizontal ? row.main : row.cross)
            + ';top:' + unit(horizontal ? row.cross : row.main) + ';margin:0;flex-shrink:0}');
        }
        layouts[end].push(decls.join('\n') + '\n');
      };
      const renderChildren = (items) => {
        exactRow(items);
        return items.map((child) => render(child, node, children.indexOf(child), section, projection, childTabCtx, placement, drawnVariant, fixUnit, chain, childWorldContext)).join('');
      };
      const variantPanels = !projection && node.pagination?.kind === 'panels'
        ? (node.pagination.panels ?? []).map((panel) => resolveNode(panel)).filter(isVariantPanel)
        : [];
      const variantTabPanels = !projection && tab && tab.panel && String(tab.panel.scope ?? '').startsWith('component-set:')
        ? tabBindings.filter((item) => item.end === end && ref(item.switch) === ref(tab.switch) && String(item.panel?.scope ?? '').startsWith('component-set:'))
          .map((item) => resolveNode(item.panel)).filter(Boolean)
        : [];
      const renderVariantPanels = () => {
        const sets = inventory.attachments?.componentSets ?? [];
        const panelOwnerInfo = placementOwnerInfo(node, parent, worldContext);
        const embeddedTabDomByPanel = new Map();
        const htmlPanels = variantPanels.map((variantRoot, vIndex) => {
          markRenderedVariantRoot(variantRoot, node);
          const panelId = slug(end, variantRoot);
          const cs = sets.find((item) => 'component-set:' + item.id === variantRoot.scope);
          const variant = cs?.variants?.find((item) => item.id === variantRoot.id);
          const panelBox = variantRoot.pageBox ?? node.pageBox;
          const panelNode = { ...variantRoot, parentId: node.id, pageBox: node.pageBox, parentBox: { x: 0, y: 0, w: node.box?.w ?? variantRoot.box?.w, h: node.box?.h ?? variantRoot.box?.h } };
          layouts[end].push(rule(panelNode, node, panelId, vIndex, null, assets.get(variantRoot.id), false, [], section?.box ?? {}, false, false, variantRoot.role === 'scroll' ? 'auto' : (layoutSwitchContainer ? 'none' : null)));
          const hostRef = inventory.relations.find((row) => row.kind === 'instance-uses-variant' && row.status === 'determined' && ref(row.from) === ref(node));
          const sameSet = inventory.relations.some((row) => row.kind === 'component-set-has-variant' && row.status === 'determined'
            && ref(row.to) === ref(variantRoot) && row.from.id === cs?.id);
          const panelTrace = { end, scope: variantRoot.scope, nodeId: variantRoot.id, role: variantRoot.role ?? null, module: section?.id ?? null, domId: panelId,
            panelOwnerDomId: id,
            asset: assets.get(variantRoot.id)?.path ?? null, text: null, designBox: variantRoot.pageBox ?? null, ancestors: variantRoot.ancestorIds ?? [] };
          if (hostRef && sameSet && node.pageBox && section) {
            panelTrace.pageDesignBox = instancePageBox(variantRoot, variantRoot, node, originOf);
            panelTrace.panelState = { owner: id, group: groupKey(node), logicalKey: groupKey(variantRoot), index: vIndex,
              initial: ref(hostRef.to) === ref(variantRoot), tabOpeners: {} };
          }
          nodesTrace.push(panelTrace);
          const vChildren = variant ? collectChildren(variantRoot, variant.nodes) : [];
          const suffix = '-' + panelId;
          const panelBinding = tabBindings.find((item) => item.end === end && ref(item.panel) === ref(variantRoot));
          const panelCtx = panelBinding ? tabGroupMaps.get(ref(panelBinding.switch)) ?? null : null;
          const sources = variant ? instanceSources(node,variantRoot,variant.nodes) : new Map();
          const panelVariantWorld = sourceWorldOf(variantRoot);
          const panelPlacement = panelTrace.panelState
            ? { root:variantRoot, owner:node, panel:panelTrace, passThrough:layoutSwitchContainer, sources, variantNodes: variant?.nodes ?? [] }
            : null;
          const panelWorldContext = { root: variantRoot, owner: node, ownerWorld: panelOwnerInfo.ownerWorld,
            variantWorld: panelVariantWorld, domOrigin: panelOwnerInfo.domOrigin,
            transformed: panelOwnerInfo.transformed
              || !isIdentityLinear({ a: panelVariantWorld.a, b: panelVariantWorld.b, c: panelVariantWorld.c, d: panelVariantWorld.d }) };
          const vBody = vChildren.map((child, order) => render(child, variantRoot, order, section, suffix,
            panelCtx ? { bindings: panelCtx, ...(vIndex === 0 ? { embeddedMap: embeddedTabDomByPanel } : {}) } : null,
            panelPlacement, null, fixUnit, chain, panelWorldContext)).join('');
          const isTabPanel = tabBindings.some((item) => item.end === end && ref(item.panel) === ref(variantRoot));
          return '<div' + attr('id', panelId) + attr('class', 'module ' + panelId) + (isTabPanel ? ' role="tabpanel"' + motionAttrs(tabChangeMotion) : '')
            + ' data-carousel-item' + attr('data-item-key', groupKey(variantRoot)) + (variantRoot.role === 'scroll' ? ' data-scrollable' : '')
            + (vIndex > 0 ? ' hidden inert' : '') + '>' + vBody + '</div>';
        }).join('');
        if (embeddedTabDomByPanel.size) {
          for (const binding of tabBindings.filter((item) => !item.inferred && item.end === end && ref(item.switch) === ref(node))) {
            const exists = nodesTrace.some((row) => row.end === end && row.scope === binding.tab.scope && row.nodeId === binding.tab.id);
            const liveDomId = embeddedTabDomByPanel.get(renderRef(binding.panel));
            if (!exists && liveDomId) {
              const tabNode = byRef.get(ref(binding.tab));
              const existingIndex = nodesTrace.findIndex((row) => row.end === end && row.domId === liveDomId);
              const aliased = { end, scope: binding.tab.scope, nodeId: binding.tab.id, role: tabNode?.role ?? 'tab', module: section?.id ?? null, domId: liveDomId,
                asset: null, text: tabNode?.text?.characters ?? null, designBox: tabNode?.pageBox ?? null, ancestors: tabNode?.ancestorIds ?? [],
                ...(existingIndex >= 0 ? {sourceNodeId:nodesTrace[existingIndex].nodeId,sourceScope:nodesTrace[existingIndex].scope,
                  variantTabTarget:nodesTrace[existingIndex].variantTabTarget} : {}),
                ...(nodesTrace[existingIndex]?.pageDesignBox ? { pageDesignBox:nodesTrace[existingIndex].pageDesignBox } : {}) };
              if (existingIndex >= 0) nodesTrace[existingIndex] = aliased;
              else nodesTrace.push(aliased);
            }
          }
        }
        return htmlPanels;
      };
      const panelsEmbedTabs = variantPanels.some((panelRoot) => {
        const variant = (inventory.attachments?.componentSets ?? []).find((set) => 'component-set:' + set.id === panelRoot.scope)?.variants?.find((item) => item.id === panelRoot.id);
        return variant && collectChildren(panelRoot, variant.nodes).some((child) => child.role === 'tab');
      });
      const variantRelation = (inventory.relations ?? []).find((relation) => relation.status === 'determined' && relation.kind === 'instance-uses-variant' && ref(relation.from) === ref(node));
      const variantSet = requests.has(ref(node)) ? variantRelation?.to?.componentSetId ?? null : null;
      rejectVariantCycle(chain, variantSet, end + ' / ' + (section ? sectionNumber(section) : '') + ' / ' + node.id);
      const isVariantSwapped = (node.role === 'dropmenu' && !projection) || Boolean(variantSet);
      const navClose=fullOverlay && children.find(child=>child.action?.type==='close-modal');
      const dialogNavGroup=navClose && children.find(child=>child.layout?.layoutMode==='VERTICAL'
        && child.layout.itemSpacing>=0 && collectChildren(child).filter(item=>item.action?.type==='go-section').length>=2);
      const splitDialog=Boolean(navClose?.parentBox && dialogNavGroup?.parentBox);
      let inside;
      if (whole || node.role === 'sec' || isVariantSwapped || splitDialog) inside = '';
      else if (variantPanels.length) {
        const keptTabs = panelsEmbedTabs ? [] : children.filter((child) => child.role === 'tab');
        variantReplacedHosts.set(ref(node), keptTabs.length ? new Set(keptTabs.map((child) => child.id)) : null);
        inside = (panelsEmbedTabs ? '' : renderChildren(keptTabs)) + renderVariantPanels();
      } else if (variantTabPanels.length && node.type === 'INSTANCE') {
        variantReplacedHosts.set(ref(node), null);
        inside = '';
      } else {
        inside = renderChildren(children.filter((child) => child !== cornerClose?.child && !overlayBleedSet.has(child) && !(fullOverlay && child.role === 'bg') && (!tab?.selectedArt || ref(child) !== ref(tab.selectedArt))));
      }
      const selection = selectedArt ? '<img class="art" data-selected-art alt="" data-src="' + escape(selectedArt.path) + '">'
        : tab?.selection === 'sliding-indicator' ? '<span class="tab-indicator" data-selected-art aria-hidden="true"></span>' : '';
      // hot/ 热区是透明点击区，说明文字不可见但必须读屏可读（issue #236 决办）。
      const rawCopy = node.text?.characters ?? (tag === 'button' && !inside && (!img || node.role === 'hot') && !['next-page','previous-page'].includes(action?.type) ? node.label : '') ?? '';
      let copy = node.role === 'hot' && rawCopy ? '<span class="sr-only">' + escape(rawCopy) + '</span>' : escape(rawCopy);
      if (asset?.fontExportText) copy = '';
      else if (node === heading && sectionIndex === 0) copy = '<span data-slogan-ink>' + copy + '</span>';
      // 输入模拟（issue #231 决办 B）：答卡绑定 input 的 copy 节点渲染为可输入控件，
      // 稿上原文作为 placeholder，字体/字号/颜色沿用 copy 的排版样式；提交前校验
      // 由运行时按 action.validateInput 门控（compile/render 共同衔接）。

      let navigationSelection = '';
      if (highlight && !highlight.authored) {
        const { layer } = highlight;
        const box = layer.parentBox;
        const artwork = assets.get(layer.id);
        let offsetX = box?.x ?? 0;
        let offsetY = box?.y ?? 0;
        const variantRoot = highlight.variant;
        if (variantRoot) {
          const variantById = new Map((variantRoot.nodes ?? []).map((item) => [item.id, item]));
          const seen = new Set();
          for (let current = layer; current && current.id !== variantRoot.id && !seen.has(current.id);) {
            seen.add(current.id);
            const parentNode = variantById.get(current.parentId);
            if (!parentNode || parentNode.id === variantRoot.id) break;
            offsetX += parentNode.parentBox?.x ?? 0;
            offsetY += parentNode.parentBox?.y ?? 0;
            current = parentNode;
          }
        }
        if (box) navigationSelection = '<img class="art nav-selection" alt="" draggable="false" data-src="' + escape(artwork.path)
          + '">';
        if (box) layouts[end].push('.' + id + ' .nav-selection{left:' + offsetX/200 + 'rem;top:' + offsetY/200
          + 'rem;width:' + box.w/200 + 'rem;height:' + box.h/200 + 'rem}\n');
      }
      const disabledDrawing = disabledArt ? '<img class="art disabled-arrow-art" alt="" draggable="false" data-src="' + escape(disabledArt.path) + '">' : '';
      let inner = img + hotArt + navigationSelection + selection + copy + inside + disabledDrawing + (node.role === 'switch' ? designedEmpty(node, section, chain, fixUnit) : '');
      const renderScreenFace = ({
        host, faceChildren, facePool, childSuffix, childPlacement,
        childDrawnVariant, childChain, childWorldContext, faceSelector,
      }) => {
        const faceBox = host?.box ?? node.box;
        const described = faceChildren.map((item) => ({ ...item, viewportRail: viewportRail(item, host) }));
        const isCoverChild = (child) => {
          if (child.role === 'bg') return true;
          const mode = screenBackdropKv(child, host, described, sectionIndex, nodes.filter((item) => item.scope === child.scope && (item.ancestorIds ?? []).includes(child.id)))?.mode;
          return mode === 'full' || mode === 'below-rail';
        };
        const isForeground = (child) => child.part === 'foreground';
        // sec 的孩子不走 renderChildren（screen-content 包装分支），#231-1 纠偏必须显式调用——
        // 真稿事故：1阶段首屏 sec 开了 VERTICAL auto-layout，in-flow 的联动标题/日期条
        // （经跳过的 slogan 层展平上来）从没经过 exactRow，落在 flex 流起点全错位。
        // cover 盖层铺满全屏（与流排布无关），不参与纠偏；其余孩子照常送审。
        exactRow(faceChildren.filter((child) => !isCoverChild(child)), host, childSuffix, faceSelector, childWorldContext);
        const bottomRail = faceChildren.find((child) => viewportRail(child, host) === 'bottom');
        const foregroundPieces = (child, ownerZ) => {
          const asset = assets.get(child.id);
          if (!assetsRoot || !asset?.path || !asset.box || !canSplitForeground(child)) return null;
          const file = join(assetsRoot, asset.path);
          if (!existsSync(file)) return null;
          const image = readRgba(file);
          if (!image || !pieceGridStable(child, asset.box, image)) return null;
          const scale = designScale(asset.box, image);
          const islands = splitTransparentIslands(image, { ...scale, stageW: faceBox?.w, stageH: faceBox?.h });
          if (islands.length < 2) return null;
          const owner = slug(end, child) + childSuffix;
          const railH = bottomRail?.parentBox?.h ?? 0;
          const planned = islands.map((island) => {
            const design = bitmapToDesign(child, asset.box, island, image);
            return { island, design, anchor: foregroundAnchor(design, faceBox, railH) };
          });
          if (sameAnchor(planned.map((item) => item.anchor))) return null;
          const parts = planned.map((item, pieceIndex) => {
            const { island, design, anchor } = item;
            const pieceId = owner + '--p' + pieceIndex;
            layouts[end].push('.' + pieceId + '{position:absolute;overflow:hidden;z-index:' + ownerZ + ';width:' + (design.w / 200) + 'rem;height:' + (design.h / 200) + 'rem;' + anchor.css + '}\n');
            const art = pieceArtOffset(child, asset.box, design);
            const artLeft = art.left;
            const artTop = art.top;
            layouts[end].push('.' + pieceId + '>.art{position:absolute;inset:auto;left:' + artLeft + 'rem;top:' + artTop + 'rem;width:' + (asset.box.w / 200) + 'rem;height:' + (asset.box.h / 200) + 'rem;max-width:none}\n');
            return '<div id="' + pieceId + '" class="module fg-piece ' + pieceId + '" data-foreground data-foreground-piece="' + pieceIndex + '" data-foreground-owner="' + owner + '"' + ((child.layer ?? child.params?.layer) === 'top' ? ' data-fg-layer="top"' : '') + ' data-fg-anchor="' + anchor.hAnchor + '-' + anchor.vAnchor + '"><img class="art" alt="" draggable="false" width="' + asset.width + '" height="' + asset.height + '" data-src="' + escape(asset.path) + '"></div>';
          });
          layouts[end].push('.' + owner + '{display:contents}\n');
          nodesTrace.push({ end, scope: child.scope, nodeId: child.id, role: child.role ?? null, part: child.part ?? null, module: node.id,
            domId: owner, asset: asset.path, text: child.text?.characters ?? null, designBox: child.pageBox ?? null, ancestors: child.ancestorIds ?? [],
            pieces: planned.map((item, pieceIndex) => ({ pieceId: owner + '--p' + pieceIndex, anchor: item.anchor.hAnchor + '-' + item.anchor.vAnchor,
              rect: item.design, artRect: { x: item.island.x, y: item.island.y, w: item.island.w, h: item.island.h } })) });
          return '<div id="' + owner + '" class="module ' + owner + '" data-foreground-group>' + parts.join('') + '</div>';
        };
        for (const child of faceChildren) {
          if (rotationActiveChild(child, childWorldContext)) continue;
          const rail = viewportRail(child, host);
          if (end === 'pc' && rail === 'top' && child.parentBox) layouts[end].push('.' + slug(end, child) + childSuffix + '{--fix-h:' + (child.parentBox.h / 200) + ';height:calc(var(--fix-h) * var(--fix-unit))}\n');
        }
        const sideGroups = groupSideFixes(host, faceChildren, (item) => collectChildren(item, facePool));
        for (const side of ['left', 'right']) {
          const group = sideGroups[side];
          if (!group.length) continue;
          const unit = sideGroupFixUnitCss(group.map((item) => item.parentBox));
          for (const child of group) layouts[end].push('.' + slug(end, child) + childSuffix + '{--fix-unit:' + unit + '}\n');
        }
        const layerPlan = planScreenLayers(faceChildren.map((child) => ({ role: child.role, part: child.part, layer: child.layer ?? child.params?.layer ?? null })));
        if (layerPlan.conflicts.length) trace.layerConflicts = [...(trace.layerConflicts ?? []), ...layerPlan.conflicts];
        const plannedZ = (child) => layerPlan.layers.find((item) => item.index === faceChildren.indexOf(child))?.z ?? faceChildren.indexOf(child) + 1;
        const foreground = faceChildren.filter(isForeground);
        const foregroundHtml = foreground.map((child) => {
          const pieces = foregroundPieces(child, plannedZ(child));
          if (pieces) return pieces;
          const html = render(child, host, plannedZ(child), section, childSuffix, null, childPlacement, childDrawnVariant, false, childChain, childWorldContext);
          if (child.parentBox) {
            const asset = assets.get(child.id);
            const file = asset?.path && assetsRoot ? join(assetsRoot, asset.path) : '';
            const image = file && existsSync(file) ? readRgba(file) : null;
            const pixel = opaquePixelBox(image);
            const painted = pixel && asset?.box ? bitmapToDesign(child, asset.box, pixel, image) : null;
            const anchor = foregroundAnchor(child.parentBox, faceBox, bottomRail?.parentBox?.h ?? 0, painted);
            layouts[end].push('.' + slug(end, child) + childSuffix + '{z-index:' + plannedZ(child) + ';' + anchor.css + '}\n');
          }
          return html;
        }).join('');
        const screenChild = (child) => layerPlan.passthrough ? faceChildren.indexOf(child) : plannedZ(child);
        const renderScreenChild = (child) => render(child, host, screenChild(child), section, childSuffix, null, childPlacement, childDrawnVariant, false, childChain, childWorldContext);
        const coverHtml = faceChildren.filter(isCoverChild).map(renderScreenChild).join('');
        const heroVideoHtml = sectionIndex === 0 ? '<div class="hero-video" data-hero-video data-src="" aria-hidden="true" hidden></div>' : '';
        const contentHtml = faceChildren.filter((child) => !isCoverChild(child) && !isForeground(child)).map(renderScreenChild).join('');
        for (const side of ['left', 'right']) {
          const group = sideGroups[side];
          if (!group.length) continue;
          const boxes = group.map((item) => item.parentBox);
          const stageH = faceBox?.h;
          for (let index = 0; index < group.length; index += 1) {
            const top = sideGroupTopCss(boxes, index, { stageH });
            if (top) layouts[end].push('.' + slug(end, group[index]) + childSuffix + '{' + top + '}\n');
          }
        }
        return {
          bodyHtml: coverHtml + foregroundHtml + contentHtml,
          html: coverHtml + heroVideoHtml + foregroundHtml + '<div class="screen-content">' + contentHtml + '</div>',
        };
      };
      if (node.role === 'sec' && !isVariantSwapped) {
        inner = renderScreenFace({
          host: node,
          faceChildren: children,
          facePool: productNodes,
          childSuffix: '',
          childPlacement: null,
          childDrawnVariant: null,
          childChain: chain,
          childWorldContext: null,
          faceSelector: '.' + id + '>.screen-content>.',
        }).html;
      } else if (isVariantSwapped) {
        variantReplacedHosts.set(ref(node), null);
        const menu = node.role === 'dropmenu';
        const overrideFields = (node.instanceOverrides?.overrides ?? []).flatMap((row) => row.overriddenFields ?? []);
        const overrideNames = Object.keys(node.instanceOverrides?.componentProperties ?? {});
        const componentSet = (inventory.attachments?.componentSets ?? []).find((set) => set.id === variantSet);
        const allowedNames = componentSet ? new Set(Object.keys(componentSet.componentPropertyDefinitions ?? {})) : null;
        rejectStructuralOverride(overrideFields, overrideNames, allowedNames, end + ' / ' + (section ? sectionNumber(section) : '') + ' / ' + node.id + ' / ' + (variantSet ?? ''));
        requireAssets(!node.bindings?.field, '缺状态变体上字段对应关系：' + end + ' / ' + node.id);
        const request = menu ? { wanted:['off','on'] } : requests.get(ref(node));
        const plan = variantPlan(inventory, node, request.property, request.wanted, end);
        const variantOwnerInfo = placementOwnerInfo(node, parent, worldContext);
        const draw = (variant, overlay) => {
          const root = variant.nodes.find((item) => item.id === variant.id);
          if (root) markRenderedVariantRoot(root, node);
          const suffix = '-' + id;
          const art = assets.get(variant.id);
          const vChildren = root ? collectChildren(root, variant.nodes) : [];
          const sources = root ? instanceSources(node,root,variant.nodes) : new Map();
          const nextChain = new Set(chain);
          if (variantSet) nextChain.add(variantSet);
          // 弹层里的 dropmenu（如预约弹窗的地区下拉）没有 section 上下文，但展平后代
          // 映射与来源追溯不依赖 section；缺 placement 会让 trace 丢 sourceNodeId，
          // D13 language-action/variant-action 无法定位（issue #231）。
          const variantSourceWorld = root ? sourceWorldOf(root) : null;
          const drawPlacement = root && node.pageBox
            ? { root, owner: node, overlay, sources, panel: placement?.panel, ownerDomId: id }
            : null;
          const drawWorldContext = root && node.pageBox ? {
            root, owner: node, ownerWorld: variantOwnerInfo.ownerWorld, variantWorld: variantSourceWorld,
            domOrigin: variantOwnerInfo.domOrigin,
            transformed: variantOwnerInfo.transformed || !isIdentityLinear({
              a: variantSourceWorld.a, b: variantSourceWorld.b, c: variantSourceWorld.c, d: variantSourceWorld.d,
            }),
          } : null;
          if (node.role === 'sec') {
            const face = renderScreenFace({
              host: root ?? node,
              faceChildren: vChildren,
              facePool: variant.nodes,
              childSuffix: suffix,
              childPlacement: drawPlacement,
              childDrawnVariant: { root, owner: node },
              childChain: nextChain,
              childWorldContext: drawWorldContext,
              faceSelector: '.' + id + '>.variant-face>.screen-content>.',
            });
            requireAssets(face.bodyHtml || art, '组件变体缺可发布素材或内容：' + end + ' / ' + node.id + ' / ' + variant.id);
            return (art ? '<img class="art" alt="" data-src="' + escape(art.path) + '">' : '') + face.html;
          }
          const body = vChildren.map((item, order) => render(item, root, order, section, suffix, null,
            drawPlacement, {root,owner:node}, fixUnit, nextChain, drawWorldContext)).join('');
          requireAssets(body || art, '组件变体缺可发布素材或内容：' + end + ' / ' + node.id + ' / ' + variant.id);
          return (art ? '<img class="art" alt="" data-src="' + escape(art.path) + '">' : '') + body;
        };
        if (menu) {
          const panel = id + '-expanded';
          const on = plan.variants.get('on');
          const expanded = inventory.relations.some((relation) => relation.status === 'determined' && relation.kind === 'instance-uses-variant'
            && ref(relation.from) === ref(node) && relation.to.id === on.id);
          const overlay = { opener:id + '-toggle', container:panel, variantNodeId:on.id, ownerNodeId:node.id };
          if (expanded && section) trace.capturePrecondition = overlay;
          const off = plan.variants.get('off');
          const offRoot = off.nodes.find((entry) => entry.id === off.id);
          menuArrowRender = true;
          let closed;
          try { closed = draw(off); } finally { menuArrowRender = false; }
          requireAssets(!/<(?:button|a|input|select|textarea)\b/i.test(closed), '菜单关闭态含独立交互，缺触发器对应关系：' + end + ' / ' + node.id);
          const onRoot = on.nodes.find((entry) => entry.id === on.id);
          requireAssets(onRoot?.box?.w > 0 && onRoot.box.h > 0, '菜单展开态缺自然尺寸：' + node.id);
          const menuLength = (value) => fixUnit ? 'calc(' + (value / 200) + ' * var(--fix-unit))' : (value / 200) + 'rem';
          layouts[end].push('.' + id + '{--menu-width:' + menuLength(onRoot.box?.w ?? 0) + ';--menu-height:' + menuLength(onRoot.box?.h ?? 0) + '}\n');
          const onStyle = onRoot.style ?? {};
          const onRadius = onStyle.radius ?? onRoot.cornerRadius;
          const onRadii = onStyle.rectangleCornerRadii ?? onRoot.rectangleCornerRadii;
          const onStrokeWeight = onStyle.strokeWeight ?? onRoot.strokeWeight;
          const onStrokeColor = onStyle.strokeColor ?? onRoot.strokeColor ?? onRoot.strokes?.[0]?.color;
          const onStrokeAlign = onStyle.strokeAlign ?? onRoot.strokeAlign;
          const onFills = onStyle.fills ?? onRoot.fills;
          const onOpacity = nodeOpacityOf(onRoot);
          const panelRule = [];
          if (Array.isArray(onRadii) && onRadii.length === 4 && onRadii.some((value) => Number.isFinite(value) && value > 0)) {
            panelRule.push('border-radius:' + onRadii.map((value) => menuLength(Number.isFinite(value) && value > 0 ? value : 0)).join(' '));
          } else if (Number.isFinite(onRadius) && onRadius > 0) {
            panelRule.push('border-radius:' + menuLength(onRadius));
          }
          if (Number.isFinite(onStrokeWeight) && onStrokeWeight > 0) {
            const strokeInk = rgb(onStrokeColor);
            if (strokeInk) {
              if (String(onStrokeAlign ?? '').toUpperCase() === 'INSIDE') panelRule.push('box-shadow:inset 0 0 0 ' + menuLength(onStrokeWeight) + ' ' + strokeInk);
              else panelRule.push('border:' + menuLength(onStrokeWeight) + ' solid ' + strokeInk);
            }
          }
          const visibleFill = Array.isArray(onFills) ? onFills.find((fill) => fill && fill.visible !== false) : null;
          if (visibleFill) {
            const fillType = String(visibleFill.type ?? '');
            const fillBox = onRoot.box?.w ? onRoot.box
              : (onRoot.parentBox ?? onRoot.pageBox ?? null);
            const normalizedBox = fillBox ? { w: fillBox.w ?? fillBox.width ?? 1, h: fillBox.h ?? fillBox.height ?? 1 } : null;
            if (fillType === 'SOLID') {
              const fillInk = rgb(visibleFill.color, visibleFill.opacity);
              if (fillInk) panelRule.push('background:' + fillInk);
            } else if (fillType === 'GRADIENT_LINEAR') {
              const gradient = linearGradient(visibleFill, normalizedBox ?? { w: 1, h: 1 });
              if (gradient) panelRule.push('background:' + gradient);
            }
          }
          if (onOpacity < 1) panelRule.push('opacity:' + onOpacity);
          if (panelRule.length) layouts[end].push('.' + id + ' #' + panel + '{' + panelRule.join(';') + ';}\n');
          let expandedHtml;
          menuMarkRender = true;
          try { expandedHtml = draw(on, overlay); } finally { menuMarkRender = false; }
          config.actions[id + '-toggle'] = { type:'toggle-menu', targets:[panel] };
          inner = '<button class="menu-toggle" type="button" data-action id="' + id + '-toggle" aria-expanded="false" aria-controls="' + panel + '"' + attr('aria-label', node.label) + '>' + closed + '</button>'
            + '<div class="menu-panel" data-overlay data-menu data-dismiss-outside hidden inert tabindex="-1" id="' + panel + '">' + expandedHtml + '</div>';
        } else {
          const declaredHost = stateHosts.find((item) => item.end === end && item.declared && (item.hostRef.id === node.id || item.hostRef.id === (instanceSource?.id) || item.hostRef.id.endsWith(';' + String(node.id).replace(/^I/, ''))));
          attrs += attr('data-state', plan.initial) + attr('data-state-host', declaredHost?.hostRef.id || (instanceSource?.bindings?.state ? instanceSource.id : node.id))
            + (/^disabl(?:e|ed)$/i.test(String(plan.initial ?? '')) ? ' aria-disabled="true"' : '');
          inner = [...plan.variants].map(([value,variant]) => '<div class="variant-face"' + attr('data-variant-value', value)
            + (value !== plan.initial ? ' hidden inert' : '') + '>' + draw(variant) + '</div>').join('');
        }
      } else if (overlay) {
        if (fullOverlay) {
          layouts[end].push('.' + id + '{--overlay-width:' + node.box.w/200 + 'rem;--overlay-height:' + node.box.h/200 + 'rem;}\n');
          const nav = dialogNavGroup;
          const close = navClose;
          const count = nav && collectChildren(nav).length;
          const geometry = child=>child.parentBox;
          const rem = value=>value/200+'rem';
          const classify = (markup,child,attribute)=>markup.replace('id="'+slug(end,child)+projection+'"','id="'+slug(end,child)+projection+'" '+attribute);
          if (nav?.parentBox && close?.parentBox && count>1 && nav.layout.itemSpacing>=0) {
            attrs += ' data-nav-dialog';
            trace.navDialog = true;
            const navBox=geometry(nav), closeBox=geometry(close);
            const normal=children.filter(child=>child!==close && child.role!=='bg');
            const bottom=Math.max(...normal.map(child=>(geometry(child)?.y??0)+(geometry(child)?.h??0)));
            const settings={
              'nav-content-bottom':rem(bottom),'nav-top-room':rem(Math.max(0,navBox.y-closeBox.y-closeBox.h-nav.layout.itemSpacing*.25)),
              'nav-original-gap':rem(nav.layout.itemSpacing),'nav-gaps':count-1,
              'dialog-close-top':rem(closeBox.y),'dialog-close-left':rem(closeBox.x),'dialog-close-right':rem(Math.max(0,node.box.w-closeBox.x-closeBox.w)),
            };
            layouts[end].push('.'+id+'{'+Object.entries(settings).map(([key,value])=>'--'+key+':'+value).join(';')+'}\n');
            const withLift=normal.filter(child=>child===nav || geometry(child)?.y>=navBox.y+navBox.h);
            const content=normal.map(child=>{
              if (!withLift.includes(child)) return renderChildren([child]);
              layouts[end].push('.'+slug(end,child)+projection+'{--nav-layout-y:'+rem(geometry(child).y)+'}\n');
              return classify(renderChildren([child]),child,child===nav?'data-dialog-nav':'data-dialog-follow');
            }).join('');
            inner=renderChildren(children.filter(child=>child.role==='bg'))
              +classify(renderChildren([close]),close,'data-dialog-close')
              +'<div class="overlay-content" data-overlay-content><div class="overlay-layout">'+content+'</div></div>';
          } else {
            const rem = value => value/200+'rem';
            const close = cornerClose?.child;
            if (close?.parentBox && close.parentId !== node.id) skipClose.add(close.id);
            let fixed = '';
            if (close?.parentBox) {
              const box = cornerClose.box;
              layouts[end].push('.' + id + '{--dialog-close-top:' + rem(box.y) + ';--dialog-close-right:' + rem(Math.max(0, node.box.w - box.x - box.w)) + '}\n');
              skipClose.delete(close.id);
              fixed = classify(render(close, node, children.indexOf(close), section, projection, null, null, null, fixUnit, chain), close, 'data-dialog-close');
              skipClose.add(close.id);
            }
            inner = fixed + renderChildren(children.filter((child) => child.role === 'bg'))
              + '<div class="overlay-content" data-overlay-content><div class="overlay-layout">' + inner + '</div></div>';
            if (close) skipClose.delete(close.id);
          }
        } else {
          // issue #236 决办：弹窗内容必须按 modal 帧设计尺寸布局，缺了尺寸容器时
          // grid 收缩到内容宽，整体居中偏移（PC 播放弹窗曾右移 212.5px、手机 6.5px）。
          if (Number.isFinite(node.box?.w) && Number.isFinite(node.box?.h)) {
            layouts[end].push('.' + id + '{--overlay-width:' + node.box.w/200 + 'rem;--overlay-height:' + node.box.h/200 + 'rem;}\n');
          }
          if (widthPanel) {
            layouts[end].push('.' + id + '[data-width-panel]>.overlay-content{display:block;width:100%;max-height:var(--viewport-height,100dvh);overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;touch-action:pan-y;pointer-events:auto}\n'
              + '.' + id + '[data-width-panel]>.overlay-content>.overlay-layout{max-height:none;margin-inline:0}\n');
          }
          const rem = (value) => value / 200 + 'rem';
          const classify = (markup, child, attribute) => markup.replace('id="' + slug(end, child) + projection + '"', 'id="' + slug(end, child) + projection + '" ' + attribute);
          const close = cornerClose?.child;
          let fixed = '';
          if (close?.parentBox) {
            if (close.parentId !== node.id) skipClose.add(close.id);
            const box = cornerClose.box;
            layouts[end].push('.' + id + '{--dialog-close-top:' + rem(box.y) + ';--dialog-close-right:' + rem(Math.max(0, node.box.w - box.x - box.w)) + '}\n');
            skipClose.delete(close.id);
            fixed = classify(render(close, node, children.indexOf(close), section, projection, null, null, null, fixUnit, chain), close, 'data-dialog-close');
            skipClose.add(close.id);
          }
          const bleedHtml = overlayBleedChildren.length ? renderChildren(overlayBleedChildren) : '';
          for (const child of overlayBleedChildren) {
            const cid = slug(end, child);
            layouts[end].push('.' + id + '>.' + cid + '{position:absolute;inset:0;margin:0;width:100vw;height:100dvh;z-index:0;pointer-events:none}\n'
              + '.' + id + '>.' + cid + '>.art,.' + id + '>.' + cid + '>.cover{position:absolute;inset:0;left:0;top:0;width:100%;height:100%;max-width:none;object-fit:cover}\n');
          }
          inner = fixed + bleedHtml + '<div class="overlay-content" data-overlay-content><div class="overlay-layout">' + inner + '</div></div>';
          if (close) skipClose.delete(close.id);
        }
      } else if (node.role === 'ind' && children.some((child) => !available(child))) {
        const picked = selectedIndicator(children);
        if (picked) {
          const marker = 'class="module ' + slug(end, picked) + '-art"';
          if (inner.includes(marker)) inner = inner.replace(marker, marker.slice(0, -1) + ' data-ind-selected"');
        }
        inner = '<span class="carousel-design" data-carousel-design aria-hidden="true">' + inner + '</span>';
        if (singleIndicator) {
          const art=vectorArt(singleIndicator);
          requireAssets(art,'指示条激活段缺原稿矢量：'+singleIndicator.id);
          inner += '<template data-ind-art><span data-ind-active aria-hidden="true">'+art+'</span></template>';
        }
      }
      const labelKey = nodeTextKey(node);
      const arrowPattern = /(?:^|[\/_\-\s])(arrow|caret|chevron|triangle)(?:$|[\/_\-\s])|(?:箭头|三角)/i;
      const isVisualLayer = !node.text && (node.role === 'img' || node.type === 'VECTOR' || node.type === 'BOOLEAN_OPERATION');
      if (menuArrowRender && isVisualLayer && arrowPattern.test(labelKey)) {
        attrs += ' data-menu-arrow';
      }
      const selectedMarkPattern = /(?:^|[\/_\-\s])(selected|checkmark|check|tick|checked)(?:$|[\/_\-\s])|(?:选中|勾选|对勾|打勾)/i;
      if (menuMarkRender && isVisualLayer && selectedMarkPattern.test(labelKey)) {
        attrs = /class="[^"]*"/.test(attrs)
          ? attrs.replace(/class="([^"]*)"/, (all, value) => /\bmenu-selected-mark\b/.test(value) ? all : 'class="' + value + ' menu-selected-mark"')
          : attrs + ' class="menu-selected-mark"';
      }
      const collapseHost = collapseHostOf(node);
      if (collapseHost === node) {
        attrs += ' data-collapse';
        if (!/\sdata-state=/.test(attrs)) attrs += ' data-state="off"';
        if (!/\saria-expanded=/.test(attrs)) attrs += ' aria-expanded="false"';
      } else if (collapseHost) {
        const part = collapsePartOf(node, collapseHost);
        if (part === 'panel') attrs += ' data-collapse-panel hidden inert';
        else if (part === 'close') attrs += ' data-collapse-close aria-expanded="false"';
        else if (part === 'toggle') attrs += ' data-collapse-toggle aria-expanded="false"';
      }
      if (widthPanel && node.role === 'modal' && videoModalKeys.has(ref(node))) {
        delete trace.widthPanel;
        attrs = attrs.replace(/\s+data-width-panel(?:-[a-z-]+)?="[^"]*"/g, '');
      }
      if (template) {
        const rendered = '<' + tag + attrs + '>' + inner + '</' + tag + '>';
        return '<template data-item-template>' + rendered + '</template>' + rendered;
      }
      // 输入模拟（issue #231 决办 B）：答卡绑定 input 的 copy 节点整节点渲染为 <input> 控件，
      // 稿上原文作 placeholder，节点排版样式（字体/字号/颜色/位置）沿容器类选择器不变。
      const hasInteractiveChild = children.some((child) => hasInteractiveSubtree(child));
      const nativeInput = Boolean(node.input?.kind
        || (node.role === 'input' && !children.length && !hasInteractiveChild)
        || (parent?.role === 'input' && node.role === 'copy' && !hasInteractiveChild));
      if (nativeInput && (tag === 'p' || node.input?.kind || node.role === 'input' || node.role === 'copy')) {
        const inputKind = node.input?.kind || node.params?.kind || parent?.params?.kind || 'text';
        const inputMode = inputKind === 'phone' || inputKind === 'tel' ? 'tel' : inputKind === 'email' ? 'email' : 'text';
        const inputAttrs = /class="[^"]*"/.test(attrs) ? attrs.replace(/class="([^"]*)"/, (all, value) => /\bcopy\b/.test(value) ? all : 'class="' + value + ' copy"') : attrs;
        return '<input' + inputAttrs + attr('data-input-kind', inputKind) + ' type="text"'
          + attr('inputmode', inputMode) + attr('placeholder', node.text?.characters ?? '')
          + attr('aria-label', node.text?.characters ?? '') + ' autocomplete="off" spellcheck="false">';
      }
      return '<' + tag + attrs + '>' + inner + '</' + tag + '>';
    }
    const screens = sections.map((section, index) => {
      const text = nodes.filter((node) => available(node) && node.text?.characters?.trim() && node.ancestorIds?.includes(section.id));
      heading = text.find((node) => node.role === 'title' || node.ancestorIds.some((id) => nodes.some((owner) => owner.id === id && owner.role === 'title')))
        ?? (index === 0 ? text.filter((node) => node.parentId === section.id).find((node, _, list) => list.length === 1) : null)
        ?? (index === 0 ? nodes.find((node) => available(node) && node.ancestorIds?.includes(section.id) && node.role === 'img' && /slogan/i.test(node.label || node.name || '')) : null);
      return render(section, null, index, section);
    }).join('');
    for (const row of nodesTrace.filter((trace) => trace.end === end && trace.panelState?.initial)) {
      Object.assign(row.panelState.tabOpeners,externalTabOpeners.get(row.panelState.owner));
    }
    // 设备根直渲：modal/fix/nav 等独立浮层与固定件，以及画布根上的孤儿节点。
    // 孤儿无定位上下文，rule() 对 parent=null 一律绝对定位脱离文档流
    // （issue #231-2），不推挤 sec；D02 追溯仍按 inventory 全量核对。
    const fixed = productNodes.filter((node) => node.role !== 'sec' && available(node)
      && !(node.ancestorIds ?? []).some((aid) => available(byRef.get(ref({ id: aid, scope: node.scope }))))
    ).map((node, index) => render(node, null, index, null)).join('');
    // issue #245 覆盖核验：渲染结束后全量核对——可见的无名形状/绘制容器一个都不许
    // 静默丢。准入条件：skipped/unknown 状态、可见、不是 ref/invisible/随父切图覆盖
    // （slice-child/fixed-asset-child 的外观由父图承载）、不在已栅格化宿主（asset）
    // 的祖先链下、且自身带可见填充/描边。未画出的必须在生成期炸出来，不再靠人眼发现。
    const traced = new Map();
    for (const row of nodesTrace) {
      if (row.end !== end) continue;
      const key = ref({ scope: row.scope, id: row.nodeId });
      traced.set(key, row);
    }
    // 实例投影 id（Ixxx;yyy）的栅格化宿主覆盖其组件内部 id（yyy）：位图按钮内部的
    // 社媒纹理等，祖先链记的是组件内 bare id，也要认得出来。
    const coveredAssetIds = new Set();
    for (const key of assets.keys()) {
      coveredAssetIds.add(key);
      const semi = key.indexOf(';');
      if (semi >= 0) coveredAssetIds.add(key.slice(semi + 1));
    }
    const coverageMisses = [];
    const inHiddenBranch = (node) => {
      if (!hiddenBranches.size) return false;
      const seen = new Set();
      for (let parent = originOf(node); parent && !seen.has(parent); parent = originOf(parent)) {
        if (traced.get(hiddenBranches.get(ref(parent)))?.shapeArt) return true;
        seen.add(parent);
      }
      return false;
    };
    const foreignLanguageAncestor = (node) => {
      const seen = new Set();
      for (let parent = originOf(node); parent && !seen.has(parent.id); parent = originOf(parent)) {
        seen.add(parent.id);
        if (parent.langs?.length && !parent.langs.includes(baseLanguage)) return true;
      }
      return false;
    };
    const replacedByVariantExpansion = (node) => {
      const ancestors = node.ancestorIds ?? [];
      for (let i = ancestors.length - 1; i >= 0; i--) {
        const hostKey = ref({ scope: node.scope, id: ancestors[i] });
        if (!variantReplacedHosts.has(hostKey)) continue;
        const keptChildren = variantReplacedHosts.get(hostKey);
        if (!keptChildren) return true;
        if (ancestors.slice(i + 1).some((id) => keptChildren.has(id)) || keptChildren.has(node.id)) return false;
        return true;
      }
      return false;
    };
    for (const node of nodes) {
      if (!['skipped','unknown'].includes(node.status) || node.visible === false) continue;
      if (['ref','invisible','slice-child','fixed-asset-child'].includes(node.why)) continue;
      if (node.role) continue;
      if (node.langs?.length && !node.langs.includes(baseLanguage)) continue;
      if (foreignLanguageAncestor(node)) continue;
      const isComponentSet = String(node.scope ?? '').startsWith('component-set:');
      // 组件集定义内部节点：被实例引用且本次实际展开的变体根内部元件接受覆盖核验，
      // 其余定义（含变体根/组件集容器与未被展开的组件内容）不在页面上，跳过。
      if (isComponentSet) {
        if (node.type === 'COMPONENT' || node.type === 'COMPONENT_SET') continue;
        if (!(node.ancestorIds ?? []).some((aid) => renderedVariantRoots.has(ref({ scope: node.scope, id: aid })))) continue;
      }
      // 页根框（cn_pc/cn_mobile）自身不是页面内容，其填充/描边由页面底色体系承载。
      if (!node.parentId) continue;
      // Figma 对空/退化布尔运算等返回 null bounds：稿上占零面积、没有可见像素，
      // 不是丢内容（韩文条款区的 Union 残留即此类）。
      const box = node.parentBox ?? node.box;
      if (!(box?.w > 0) || !(box?.h > 0)) continue;
      if (traced.has(ref(node)) || traced.get(composedBy.get(ref(node)))?.shapeArt || inHiddenBranch(node)) continue;
      // 祖先宿主在本次渲染中确实被变体展开取代的 page 镜像后代不再单独报缺；
      // 仍在同作用域渲染的 tab 子树内节点除外。
      if (replacedByVariantExpansion(node)) continue;
      // 豁免只认页内栅格化宿主；组件集整集 asset 是变体底图后备，不代表内部原语已覆盖。
      // 已展开变体根内部只认同作用域、同父或自带 role 的栅格化宿主（与 collectChildren 一致），
      // 且组件集根自身（含带 role 的 COMPONENT_SET 整集 asset）不得豁免变体内部原语。
      const componentSetId = isComponentSet ? String(node.scope ?? '').slice('component-set:'.length) : '';
      if ((node.ancestorIds ?? []).some((aid) => {
        if (!coveredAssetIds.has(aid)) return false;
        if (!isComponentSet) return !String(nodes.find((entry) => entry.id === aid)?.scope ?? '').startsWith('component-set:');
        if (aid === componentSetId) return false;
        const owner = byRef.get(ref({ scope: node.scope, id: aid }));
        if (!owner || owner.type === 'COMPONENT_SET') return false;
        return Boolean(owner.role) || aid === node.parentId;
      })) continue;
      const style = node.style ?? {};
      const hasFill = (style.fills ?? []).some((fill) => fill.visible !== false
        && (fill.opacity ?? 1) * (fill.color?.a ?? 1) > 0.01);
      const hasStroke = style.strokeWeight > 0 && Boolean(rgb(style.strokeColor)) && (style.strokeColor?.a ?? 1) > 0.01;
      if (!hasFill && !hasStroke) continue;
      coverageMisses.push(node.id + ' ' + (node.name ?? node.type) + '（' + node.type + '，'
        + (hasFill ? '填充 ' + ((style.fills ?? []).find((fill) => fill.visible !== false)?.type ?? '?') : '')
        + (hasStroke ? (hasFill ? '+' : '') + '描边' : '') + '）');
    }
    if (coverageMisses.length) throw new Error('C2 覆盖核验失败：可见但未渲染的节点 ' + end + '：\n  ' + coverageMisses.join('\n  '));
    vectorManifest.push(...collectVectorManifest(nodes, { end, language: baseLanguage, assets, traced, renderedVariantRoots }));
    return '<div class="device" data-device="' + end + '">' + fixed + screens + '</div>';
  }).join('\n');
  const fontVariables = [...fontVariableValues].map(([alias, value]) => '--' + alias + ':' + value + ';').join('');
  const dual = ends.length === 2;
  const base = pageFiles(baseLanguage);
  const footer = { cn:'版权与法律信息', tw:'版權與法律資訊' }[baseLanguage] ?? 'Copyright and legal information';
  const html = '<!doctype html>\n<html lang="' + escape(config.language) + '" class="no-js"' + attr('data-page-platform', dual ? 'dual' : ends[0]) + '><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><title>'
    + escape(titles[0] ?? inventories[ends[0]].page?.name ?? baseLanguage) + '</title><!-- js/tracking.js; js/tracking-boot.js; fx-bg-video: js/background-video.umd.js -->'
    + preloads.map((item)=>'<link rel="preload" as="image" fetchpriority="high"' + attr('href',item.path)
      + (dual ? attr('media',item.end==='mobile' ? '(max-width: 1024px)' : '(width > 1024px)') : '') + '>').join('')
    // mobile.css 加 media 属性（xdsite-first-load）：不匹配视口下浏览器降为低优先级、
    // 不阻塞渲染，窄视口/移动端照旧。只对双端或纯 PC 页加——纯移动端页的
    // data-page-platform="mobile" 规则在任何视口都需要（桌面查看手机页），不能加。
    + '<link rel="stylesheet" href="css/styles.css"><link rel="stylesheet" href="css/mobile.css"' + (ends[0] === 'mobile' && !dual ? '' : ' media="(max-width: 1024px)"') + '><link rel="stylesheet" href="css/locales.css">'
    + '<script src="js/config.js" defer></script><script src="js/main.js" defer></script></head><body><main class="stage" data-stage>'
    + markup + '<div id="page-footer" class="page-footer-mount" tabindex="-1" inert aria-hidden="true" aria-label="' + escape(footer) + '" hidden></div></main>'
    + '<output class="status" id="site-status" role="status" aria-live="polite"></output>'
    + '<template id="onepage-vector-manifest">' + JSON.stringify(vectorManifest).replace(/</g, '\\u003c') + '</template></body></html>\n';
  const pcBasis = stageMetrics(inventories.pc?.nodes?.find((node) => node.role === 'sec')?.box);
  const basisCss = common.replaceAll('100vw / 19.2', '100vw / ' + pcBasis.unitW).replaceAll('100vh / 10.8', '100vh / ' + pcBasis.unitH).replaceAll('100dvh / 10.8', '100dvh / ' + pcBasis.unitH).replaceAll('min-aspect-ratio:16/9', 'min-aspect-ratio:' + pcBasis.ratio)
    // 2026-12-13 用户决定（cover 裁切模型）：比设计宽高比更扁的视口下，宽度缩放的舞台
    // 高于视口——首屏（screen-first，KV 主视觉所在）内容居顶裁切底部（ews 已确认
    // data-content-align=start 口径），其余屏维持居中；PC 盖层艺术与内联视频纵向
    // 居顶对齐，与舞台裁切方向一致。参考视口（1920×1080）下舞台不超高，对齐方式
    // 不影响渲染，真数据回放不产生差异。
    + '@media (min-aspect-ratio:' + pcBasis.ratio + '){[data-device="pc"] .screen-first{align-items:start}}\n'
    + '[data-device="pc"] .cover,[data-device="pc"] .hero-video video{object-position:center top}\n';
  const styles = basisCss + '\n' + [...fontCss].join('\n') + ':root{' + fontVariables + '}\n'
    + '.no-js img:not([src]){visibility:hidden}\n'
    + (dual ? '[data-device="mobile"]{display:none}\n' : '') + layouts.pc.join('');
  const mobileBasis = stageMetrics(inventories.mobile?.nodes?.find((node) => node.role === 'sec')?.box);
  const mobile = 'html[data-page-platform="mobile"]{font-size:calc(100vw / ' + mobileBasis.unitW + ')}@media (min-aspect-ratio:' + mobileBasis.ratio + '){html[data-page-platform="mobile"]{font-size:calc(100vh / ' + mobileBasis.unitH + ');font-size:calc(100dvh / ' + mobileBasis.unitH + ')}}\n'
    + '@media (max-width:1024px){:root:not([data-page-platform="pc"]){font-size:calc(100vw / ' + mobileBasis.unitW + ')}'
    + (dual ? '[data-device="pc"]{display:none}[data-device="mobile"]{display:block}' : '') + '}\n'
    + '@media (max-width:1024px) and (min-aspect-ratio:' + mobileBasis.ratio + '){:root:not([data-page-platform="pc"]){font-size:calc(100vh / ' + mobileBasis.unitH + ');font-size:calc(100dvh / ' + mobileBasis.unitH + ')}}\n' + layouts.mobile.join('');
  if (videoDeclarations.size) {
    const declared = {};
    for (const [key, declaration] of videoDeclarations) {
      Object.defineProperty(declared, key, { value: { url: declaration.url }, enumerable: true, configurable: true, writable: true });
    }
    config.videos = declared;
  }
  return { files: { [base[0]]: html, [base[1]]: styles, [base[2]]: mobile, [base[3]]: '/* Base-language overrides */\n',
    [base[4]]: 'window.OnePageConfig = JSON.parse(' + JSON.stringify(JSON.stringify(config)) + ');\n',
    [base[5]]: '(' + runtime.toString() + ')();\n', [base[6]]: '# One-page\n\nServe this directory as static files. Configure developer integrations in js/config.js.\n' },
  // 义务合同合成的绑定不是「不确定的推断」：纳入 trace.tabBindings，
  // 供 c-check 分页审计等下游按「有 tab 合同的 switch」判定；只有
  // inferVariantTabBindings 按名字匹配出的行才标 inferred 留在渲染层内部。
  trace: { nodes: nodesTrace, vectorManifest, tabBindings: tabBindings.filter((item) => !item.inferred || item.source === 'component-set:variant-state'),
    componentInputs, diagnostics: tabBindings.diagnostics ?? [] } };
}
