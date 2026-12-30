const DANGER = new Set(['__proto__', 'constructor', 'prototype']);

export function designScale(assetBox, image) {
  const width = assetBox?.w > 0 ? assetBox.w : 0;
  const height = assetBox?.h > 0 ? assetBox.h : 0;
  return {
    scaleX: width ? (image?.width ?? width) / width : 1,
    scaleY: height ? (image?.height ?? height) / height : 1,
  };
}

export function bitmapToDesign(node, assetBox, pixel, image) {
  const frame = node?.parentBox ?? { x: 0, y: 0, w: 0, h: 0 };
  const page = node?.pageBox ?? assetBox ?? frame;
  const art = assetBox ?? page;
  const { scaleX, scaleY } = designScale(art, image);
  const design = {
    x: frame.x + (art.x - page.x) + pixel.x / scaleX,
    y: frame.y + (art.y - page.y) + pixel.y / scaleY,
    w: pixel.w / scaleX,
    h: pixel.h / scaleY,
  };
  if (!node?.clipsContent) return design;
  const left = Math.max(design.x, frame.x);
  const top = Math.max(design.y, frame.y);
  const right = Math.min(design.x + design.w, frame.x + frame.w);
  const bottom = Math.min(design.y + design.h, frame.y + frame.h);
  return { x: left, y: top, w: Math.max(0, right - left), h: Math.max(0, bottom - top) };
}

export function opaquePixelBox(image) {
  const { width, height, data } = image ?? {};
  if (!width || !height || !data) return null;
  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    if (data[(y * width + x) * 4 + 3] > 0) {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }
  if (maxX < 0) return null;
  return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

export function foregroundAnchor(box, stage, bottomRailH = 0, painted = null) {
  const stageW = stage?.w ?? 0;
  const stageH = stage?.h ?? 0;
  const tolX = Math.max(4, stageW * 0.005);
  const tolY = Math.max(16, stageH * 0.03);
  const bottomEdge = bottomRailH > 0 ? stageH - bottomRailH : stageH;
  const guide = painted?.w > 0 && painted?.h > 0 ? painted : box;
  const spansCenter = guide.x < stageW * 0.5 && guide.x + guide.w > stageW * 0.5;
  let hAnchor = 'stage';
  if (box.x >= -tolX && box.x <= tolX && box.x + box.w < stageW - tolX) hAnchor = 'left';
  else if (Math.abs(box.x + box.w - stageW) <= tolX && box.x > tolX) hAnchor = 'right';
  else if (!spansCenter && guide.x <= stageW * 0.08 && guide.x + guide.w < stageW * 0.45) hAnchor = 'left';
  else if (!spansCenter && stageW - (guide.x + guide.w) <= stageW * 0.08 && guide.x > stageW * 0.55) hAnchor = 'right';
  const vAnchor = box.y > stageH * 0.45 && Math.abs(box.y + box.h - bottomEdge) <= tolY ? 'bottom' : 'top';
  const rem = (value) => value / 200 + 'rem';
  const insetBox = box;
  const horizontal = hAnchor === 'left' ? 'left:' + rem(insetBox.x) + ';right:auto;'
    : hAnchor === 'right' ? 'left:auto;right:' + rem(stageW - insetBox.x - insetBox.w) + ';'
      : 'left:calc((100vw - var(--stage-width)) / 2 + ' + rem(box.x) + ');right:auto;';
  const vertical = vAnchor === 'bottom'
    ? 'top:auto;bottom:' + rem(stageH - box.y - box.h) + ';'
    : 'top:' + rem(box.y) + ';bottom:auto;';
  return { hAnchor, vAnchor, css: 'position:absolute;' + horizontal + vertical };
}

export function canSplitForeground(node) {
  const blend = node?.style?.blendMode ?? node?.blendMode ?? 'PASS_THROUGH';
  return Boolean(node?.part === 'foreground' && !node?.isMask && !String(node?.assetKind).includes('svg')
    && ['PASS_THROUGH', 'NORMAL'].includes(blend) && !node?.rotation && !node?.style?.filters?.length);
}

export function splitTransparentIslands(image, stage) {
  const { width, height, data } = image ?? {};
  if (!width || !height || !data) return [];
  const opaque = (x, y) => data[(y * width + x) * 4 + 3] > 0;
  const columns = Array.from({ length: width }, (_, x) => {
    for (let y = 0; y < height; y += 1) if (opaque(x, y)) return false;
    return true;
  });
  const rows = Array.from({ length: height }, (_, y) => {
    for (let x = 0; x < width; x += 1) if (opaque(x, y)) return false;
    return true;
  });
  const scaleX = stage?.scaleX || 1;
  const scaleY = stage?.scaleY || 1;
  const minPx = Math.round(20 * Math.max(scaleX, scaleY));
  const stageW = stage?.stageW || width / scaleX;
  const stageH = stage?.stageH || height / scaleY;
  const bands = (flags, axis) => {
    const gaps = [];
    let start = -1;
    flags.forEach((clear, index) => {
      if (clear && start < 0) start = index;
      if ((!clear || index === flags.length - 1) && start >= 0) {
        const end = clear && index === flags.length - 1 ? index + 1 : index;
        const span = end - start;
        const design = span / (axis === 'x' ? scaleX : scaleY);
        const needed = 0.2 * (axis === 'x' ? stageW : stageH);
        if (span >= minPx && design >= needed && start > 0 && end < flags.length) gaps.push([start, end]);
        start = -1;
      }
    });
    return gaps;
  };
  const vertical = bands(columns, 'x');
  const horizontal = bands(rows, 'y');
  if (!vertical.length && !horizontal.length) return [];
  const cutsX = [0, ...vertical.flat(), width];
  const cutsY = [0, ...horizontal.flat(), height];
  const pieces = [];
  for (let yi = 0; yi < cutsY.length; yi += 2) for (let xi = 0; xi < cutsX.length; xi += 2) {
    const left = cutsX[xi];
    const right = cutsX[xi + 1] ?? width;
    const top = cutsY[yi];
    const bottom = cutsY[yi + 1] ?? height;
    let minX = right;
    let minY = bottom;
    let maxX = left;
    let maxY = top;
    for (let y = top; y < bottom; y += 1) for (let x = left; x < right; x += 1) if (opaque(x, y)) {
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x + 1);
      maxY = Math.max(maxY, y + 1);
    }
    if (maxX <= minX || maxY <= minY) continue;
    minX = Math.max(left, minX - 1);
    minY = Math.max(top, minY - 1);
    maxX = Math.min(right, maxX + 1);
    maxY = Math.min(bottom, maxY + 1);
    pieces.push({ x: minX, y: minY, w: maxX - minX, h: maxY - minY });
  }
  return pieces.length > 1 ? pieces : [];
}

function subtreeBlocked(node, descendants = []) {
  const blocked = (item) => Boolean(item?.text?.characters?.trim() || item?.action || item?.role === 'btn' || item?.dataBinding || item?.bindings?.field);
  if (blocked(node)) return true;
  const childrenOf = (id) => descendants.filter((item) => item.parentId === id);
  const walk = (id) => childrenOf(id).some((item) => blocked(item) || walk(item.id));
  return walk(node?.id);
}

export function heroKvCover(node, section, children, sectionIndex, descendants = []) {
  if (node?.role !== 'kv' || sectionIndex !== 0) return false;
  if ((children ?? []).some((item) => item.role === 'bg')) return false;
  if (subtreeBlocked(node, descendants)) return false;
  if (node.transparentCrop || node.embeddedPoster) return false;
  const box = node.parentBox;
  const stageW = section?.box?.w ?? 0;
  const stageH = section?.box?.h ?? 0;
  if (!box || Math.abs(box.x) > 2 || Math.abs(box.x + box.w - stageW) > 2 || Math.abs(box.y + box.h - stageH) > 2) return false;
  const topRail = (children ?? []).find((item) => item.viewportRail === 'top' || item.rail === 'top');
  const topRailH = topRail?.parentBox?.h ?? 0;
  if (Math.abs(box.y) <= 2) return { mode: 'full' };
  if (topRail && Math.abs(box.y - topRailH) <= 8) return { mode: 'below-rail', top: box.y };
  return false;
}

export function mobileFontSize(viewport) {
  return viewport.w / viewport.h >= 750 / 1430 ? viewport.h / 7.15 : viewport.w / 3.75;
}

export function bottomAnchorHits(box, siblings, stage, bottomRailH = 0) {
  const decision = bottomAnchorCandidate(box, stage, bottomRailH);
  if (!decision) return false;
  const viewports = [{ w: 360, h: 740 }, { w: 375, h: 667 }, { w: 320, h: 568 }, { w: 768, h: 1024 }, { w: 812, h: 375 }];
  for (const viewport of viewports) {
    const font = mobileFontSize(viewport);
    const px = (value) => value / 200 * font;
    const cand = {
      x: px(box.x),
      y: Math.min(px(stage.h), viewport.h) - px(decision.bottomOffset) - px(box.h),
      w: px(box.w),
      h: px(box.h),
    };
    for (const other of siblings) {
      if (other === box || ['bg', 'kv'].includes(other.role)) continue;
      const item = other.parentBox ?? other.box ?? other;
      if (!(item?.w > 0) || !(item?.h > 0)) continue;
      const rect = other.rail === 'bottom'
        ? { x: 0, y: viewport.h - px(item.h), w: viewport.w, h: px(item.h) }
        : other.rail === 'top'
          ? { x: 0, y: 0, w: viewport.w, h: px(item.h) }
          : { x: px(item.x), y: px(item.y), w: px(item.w), h: px(item.h) };
      const overlaps = cand.x < rect.x + rect.w - 0.5 && cand.x + cand.w > rect.x + 0.5 && cand.y < rect.y + rect.h - 0.5 && cand.y + cand.h > rect.y + 0.5;
      if (overlaps) return true;
    }
  }
  return false;
}

export function bottomAnchorCandidate(box, stage, bottomRailH = 0) {
  const stageH = stage?.h ?? 0;
  const bottomEdge = bottomRailH > 0 ? stageH - bottomRailH : stageH;
  const tolerance = Math.max(24, stageH * 0.04);
  if (!box || box.y + box.h > stageH + 2 || box.y <= stageH * 0.45) return null;
  if (Math.abs(box.y + box.h - bottomEdge) > tolerance) return null;
  return { bottomOffset: stageH - (box.y + box.h) };
}

export function collides(a, b) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

export function bottomAnchorSafe(candidate, others, viewports, stage) {
  const decision = bottomAnchorCandidate(candidate, stage, candidate.bottomRailH ?? 0);
  if (!decision) return false;
  const stageH = stage.h;
  for (const viewport of viewports) {
    const scale = viewport.height / stageH;
    const shifted = { ...candidate, y: viewport.height - (candidate.h + decision.bottomOffset) * scale, h: candidate.h * scale, x: candidate.x * (viewport.width / stage.w), w: candidate.w * (viewport.width / stage.w) };
    if (others.some((item) => collides(shifted, { x: item.x * shifted.w / candidate.w, y: item.y * scale, w: item.w * shifted.w / candidate.w, h: item.h * scale }))) return false;
  }
  return true;
}

export function slotContract(field) {
  const mapping = field?.mapping ?? field?.mappingByEnd?.pc ?? field?.mappingByEnd?.mobile ?? {};
  const keys = mapping.keys ?? (mapping.values ? Object.keys(mapping.values) : null);
  return {
    slotKind: mapping.kind === 'index' || field?.slotKind === 'index' ? 'index' : 'key',
    keyField: mapping.field || mapping.keyField || 'groupId',
    allowedKeys: Array.isArray(keys) ? keys : null,
    maxSlots: mapping.maxSlots ?? field?.slots?.length ?? null,
  };
}

export function assertSafeKey(key) {
  if (typeof key !== 'string' || !key || DANGER.has(key)) throw new Error('字段名无效');
}

export function sideFix(node, section, children = []) {
  if (node?.role !== 'fix' || node.parentId !== section?.id) return null;
  const box = node.parentBox;
  const stageW = section?.box?.w ?? 0;
  if (!box || box.w > stageW * 0.2) return null;
  const side = box.x <= stageW * 0.1 ? 'left' : box.x + box.w >= stageW * 0.9 ? 'right' : '';
  if (!side) return null;
  const buttons = children.filter((item) => ['btn', 'link', 'dropmenu'].includes(item.role) && item.parentBox);
  if (buttons.length < 2 && !node.controlledPanel) return null;
  const ordered = [...buttons].sort((a, b) => a.parentBox.y - b.parentBox.y || a.parentBox.x - b.parentBox.x);
  const stacked = ordered.every((item, index) => index === 0 || item.parentBox.y >= ordered[index - 1].parentBox.y + ordered[index - 1].parentBox.h * 0.5);
  const aligned = ordered.length < 2 || Math.max(...ordered.map((item) => item.parentBox.x)) - Math.min(...ordered.map((item) => item.parentBox.x)) <= Math.max(...ordered.map((item) => item.parentBox.w)) * 0.5;
  if (!stacked || !aligned) return null;
  if (node.singleArt || node.announcement) return null;
  return side;
}

export const SIDE_RAIL_MIN_GAP_PX = 16;

export function groupSideFixes(section, children = [], collectChildren = () => []) {
  const groups = { left: [], right: [] };
  for (const child of children) {
    const kids = typeof collectChildren === 'function' ? collectChildren(child) : [];
    const side = sideFix(child, section, kids);
    if (!side || !child.parentBox) continue;
    groups[side].push(child);
  }
  for (const side of ['left', 'right']) {
    groups[side].sort((a, b) => (a.parentBox.y - b.parentBox.y) || (a.parentBox.x - b.parentBox.x));
  }
  return groups;
}

const SIDE_SAFE_CSS = '100dvh - env(safe-area-inset-top,0px) - env(safe-area-inset-bottom,0px)';

function packedDesignBottom(boxes = []) {
  let bottom = 0;
  for (let index = 0; index < boxes.length; index += 1) {
    const y = Math.max(boxes[index]?.y ?? 0, 0);
    const h = Math.max(boxes[index]?.h ?? 0, 0);
    const top = index === 0 ? y : Math.max(y, bottom);
    bottom = top + h;
  }
  return Math.max(bottom, 0.01);
}

export function sideGroupFixUnitCss(boxes = []) {
  if (!boxes.length) return 'var(--social-unit)';
  if (boxes.length === 1) {
    return 'min(var(--social-unit),calc((' + SIDE_SAFE_CSS + ') / ' + Math.max((boxes[0].h ?? 0) / 200, 0.01) + '))';
  }
  const gaps = boxes.length - 1;
  const spanRem = Math.max(packedDesignBottom(boxes) / 200, 0.01);
  return 'min(var(--social-unit),calc((' + SIDE_SAFE_CSS + ' - ' + (gaps * SIDE_RAIL_MIN_GAP_PX) + 'px) / ' + spanRem + '))';
}

function sideHeightCss(box) {
  return 'calc(' + (Math.max(box?.h ?? 0, 0) / 200) + ' * var(--fix-unit))';
}

function sideDesignTopCss(box, stageH) {
  const y = Math.max(box?.y ?? 0, 0);
  if (stageH > 0) return 'calc(' + (y / stageH) + ' * (' + SIDE_SAFE_CSS + '))';
  return 'calc(' + (y / 200) + ' * var(--fix-unit))';
}

function sideRemainingCss(boxes, from) {
  const parts = [];
  for (let index = from; index < boxes.length; index += 1) {
    parts.push(sideHeightCss(boxes[index]));
    if (index < boxes.length - 1) parts.push(SIDE_RAIL_MIN_GAP_PX + 'px');
  }
  return parts.length ? parts.join(' + ') : '0px';
}

function sideActualTopCss(boxes, index, stageH) {
  const design = sideDesignTopCss(boxes[index], stageH);
  const minTop = index === 0
    ? '0px'
    : 'calc(' + sideActualTopCss(boxes, index - 1, stageH) + ' + ' + sideHeightCss(boxes[index - 1]) + ' + ' + SIDE_RAIL_MIN_GAP_PX + 'px)';
  return 'max(' + minTop + ',min(' + design + ',calc(' + SIDE_SAFE_CSS + ' - (' + sideRemainingCss(boxes, index) + '))))';
}

export function sideGroupTopCss(boxes = [], index = 0, { stageH } = {}) {
  if (!boxes.length || index < 0 || index >= boxes.length) return '';
  return 'top:' + sideActualTopCss(boxes, index, stageH) + ';transform:none;';
}

export function planSideGroupRects(boxes = [], {
  viewportH, socialUnitPx, safe = 0, gapPx = SIDE_RAIL_MIN_GAP_PX, stageH,
} = {}) {
  const sorted = [...boxes].sort((a, b) => (a.y - b.y) || (a.x - b.x));
  if (!sorted.length) return { unit: socialUnitPx ?? 0, rects: [] };
  const gaps = Math.max(sorted.length - 1, 0);
  const spanRem = Math.max(packedDesignBottom(sorted) / 200, 0.01);
  const available = Math.max((viewportH ?? 0) - safe, 0.01);
  const unitFromSpan = Math.max(available - gaps * gapPx, 0.01) / spanRem;
  const unit = Math.min(socialUnitPx ?? unitFromSpan, unitFromSpan);
  const scale = unit / 200;
  const stage = stageH > 0 ? stageH : 0;
  const rects = [];
  for (let index = 0; index < sorted.length; index += 1) {
    const box = sorted[index];
    const height = Math.max(box.h, 0) * scale;
    const remain = sorted.slice(index).reduce((total, item) => total + Math.max(item.h, 0) * scale, 0)
      + Math.max(sorted.length - 1 - index, 0) * gapPx;
    const minTop = index === 0 ? 0 : rects[index - 1].bottom + gapPx;
    const designTop = stage > 0 ? (Math.max(box.y, 0) / stage) * available : Math.max(box.y, 0) * scale;
    const maxTop = available - remain;
    const top = Math.max(minTop, Math.min(designTop, maxTop));
    const width = Math.max(box.w, 0) * scale;
    const stageW = box.stageW ?? 0;
    const right = box.side === 'right';
    const edge = right ? (stageW - box.x - box.w) * scale : box.x * scale;
    rects.push({
      id: box.id, side: box.side, top, height, width,
      left: right ? null : edge, rightInset: right ? edge : null,
      bottom: top + height, unit, designInset: right ? (stageW - box.x - box.w) : box.x,
      designW: box.w, designH: box.h,
    });
  }
  return { unit, rects };
}

export function planScreenLayers(children = []) {
  const kindOf = (child) => {
    if (child?.part === 'foreground' && child?.layer === 'top') return 'top';
    if (child?.part === 'foreground') return 'fg';
    if (child?.role === 'bg' || child?.role === 'kv') return 'bg';
    if (child?.role === 'fix') return 'fix';
    return 'content';
  };
  const nodes = children.map((child, index) => ({ index, kind: kindOf(child) }));
  if (!nodes.some((node) => node.kind === 'fg' || node.kind === 'top')) return { passthrough: true, layers: [], conflicts: [] };
  const edges = [];
  const link = (from, to) => { if (from !== to && !edges.some((edge) => edge.from === from && edge.to === to)) edges.push({ from, to }); };
  for (const node of nodes) {
    if (node.kind === 'fg') for (const content of nodes) if (content.kind === 'content') link(node.index, content.index);
    if (node.kind === 'top') for (const content of nodes) if (content.kind === 'content') link(content.index, node.index);
  }
  const reaches = (from, to) => {
    const seen = new Set([from]);
    const queue = [from];
    while (queue.length) {
      const current = queue.shift();
      for (const edge of edges) if (edge.from === current && !seen.has(edge.to)) { seen.add(edge.to); queue.push(edge.to); }
    }
    return seen.has(to);
  };
  const conflicts = [];
  for (let from = 0; from < nodes.length; from += 1) for (let to = from + 1; to < nodes.length; to += 1) {
    if (nodes[from].kind === 'bg' || nodes[to].kind === 'bg') continue;
    if (reaches(to, from)) {
      conflicts.push({ code: 'layerConflict', kept: 'foreground-below-content', dropped: [from, to] });
      continue;
    }
    link(from, to);
  }
  const incoming = new Map(nodes.map((node) => [node.index, 0]));
  for (const edge of edges) incoming.set(edge.to, (incoming.get(edge.to) ?? 0) + 1);
  const waiting = nodes.filter((node) => node.kind !== 'bg' && incoming.get(node.index) === 0).map((node) => node.index).sort((left, right) => left - right);
  const ordered = [];
  while (waiting.length) {
    const current = waiting.shift();
    ordered.push(current);
    for (const edge of edges.filter((item) => item.from === current)) {
      incoming.set(edge.to, incoming.get(edge.to) - 1);
      if (incoming.get(edge.to) === 0) waiting.push(edge.to);
    }
    waiting.sort((left, right) => left - right);
  }
  const ranked = nodes.filter((node) => node.kind !== 'bg');
  if (ordered.length !== ranked.length) return { passthrough: false, layers: [], conflicts: [...conflicts, { code: 'layerConflict', kept: 'unresolved' }] };
  return { passthrough: false, conflicts, layers: [...nodes.filter((node) => node.kind === 'bg').map((node) => ({ index: node.index, z: -1 })), ...ordered.map((index, order) => ({ index, z: order + 1 }))] };
}

export function pieceArtOffset(node, assetBox, design) {
  const page = node?.pageBox ?? assetBox;
  return {
    left: ((node?.parentBox?.x ?? 0) + (assetBox.x - page.x) - design.x) / 200,
    top: ((node?.parentBox?.y ?? 0) + (assetBox.y - page.y) - design.y) / 200,
  };
}

export function pieceGridStable(node, assetBox, image) {
  const { scaleX, scaleY } = designScale(assetBox, image);
  if (scaleX !== 1 || scaleY !== 1) return false;
  const box = node?.parentBox;
  if (box && [box.x, box.y, box.w, box.h].some((value) => !Number.isInteger(value))) return false;
  if (!node?.clipsContent || !image?.data) return true;
  const frame = box ?? { x: 0, y: 0, w: 0, h: 0 };
  const page = node.pageBox ?? assetBox ?? frame;
  const { width, height, data } = image;
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    if (data[(y * width + x) * 4 + 3] === 0) continue;
    const dx = frame.x + (assetBox.x - page.x) + x / scaleX;
    const dy = frame.y + (assetBox.y - page.y) + y / scaleY;
    if (dx < frame.x || dy < frame.y || dx >= frame.x + frame.w || dy >= frame.y + frame.h) return false;
  }
  return true;
}

export function sameAnchor(anchors) {
  return new Set((anchors ?? []).map((item) => item.hAnchor + ':' + item.vAnchor)).size <= 1;
}

export function stageMetrics(box) {
  const width = box?.w > 0 ? box.w : 3840;
  const height = box?.h > 0 ? box.h : 2160;
  return { unitW: width / 200, unitH: height / 200, ratio: width + '/' + height };
}

export function resolveNodeElements(root, domId) {
  const escapeId = (value) => typeof globalThis.CSS?.escape === 'function' ? globalThis.CSS.escape(value) : String(value).replace(/[^a-zA-Z0-9_-]/g, '\\$&');
  const owner = root?.querySelector?.('#' + escapeId(domId));
  if (!owner) return [];
  if (owner.hasAttribute('data-foreground-group')) return [...owner.querySelectorAll('[data-foreground-owner="' + domId + '"]')];
  return [owner];
}
