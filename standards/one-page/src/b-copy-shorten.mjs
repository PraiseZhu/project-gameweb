export const COPY_SHORTEN_SCHEMA = 'b-copy-shorten-list/v1';
export const READABLE_FONT_FLOOR_PX = Object.freeze({ mobile: 10, desktop: 12 });

function isCjkOrFullwidth(code) {
  return (code >= 0x3000 && code <= 0x303f)
    || (code >= 0x3400 && code <= 0x4dbf)
    || (code >= 0x4e00 && code <= 0x9fff)
    || (code >= 0xf900 && code <= 0xfaff)
    || (code >= 0xff00 && code <= 0xff60)
    || (code >= 0xffe0 && code <= 0xffe6);
}

function isSoutheastAsian(code) {
  return (code >= 0x0e00 && code <= 0x0e7f)
    || (code >= 0x1000 && code <= 0x109f)
    || (code >= 0x1780 && code <= 0x17ff);
}

function isCyrillic(code) {
  return code >= 0x0400 && code <= 0x04ff;
}

function lineVisualUnits(line) {
  let units = 0;
  for (const ch of String(line)) {
    const code = ch.codePointAt(0);
    if (/\s/.test(ch)) units += 0.3;
    else if (isCjkOrFullwidth(code)) units += 1.0;
    else if (isSoutheastAsian(code)) units += 0.52;
    else if (isCyrillic(code)) units += 0.62;
    else units += 0.58;
  }
  return units;
}

export function visualUnits(text) {
  const value = String(text ?? '');
  if (!value) return 0;
  const lines = value.split(/\r?\n/);
  if (lines.length === 1) return lineVisualUnits(lines[0]);
  return Math.max(...lines.map((line) => lineVisualUnits(line)));
}

function codePointLength(text) {
  return [...String(text ?? '')].length;
}

export function estimateCopyShrink({
  sourceText = '',
  targetText = '',
  baseFontSizePx,
  slotWidthPx = 0,
  slotHeightPx = 0,
  lineHeightPx = 0,
  end = 'desktop',
  targetLang = null,
  maxLines = null,
  floors = READABLE_FONT_FLOOR_PX,
} = {}) {
  const base = Number(baseFontSizePx);
  const floorPx = end === 'mobile' ? Number(floors?.mobile ?? READABLE_FONT_FLOOR_PX.mobile) : Number(floors?.desktop ?? READABLE_FONT_FLOOR_PX.desktop);
  const width = Number(slotWidthPx) || 0;
  const height = Number(slotHeightPx) || 0;
  const lineHeight = Number(lineHeightPx) || 0;
  const targetUnits = visualUnits(targetText);
  const sourceUnits = visualUnits(sourceText);
  const resolvedMaxLines = Number.isInteger(maxLines) && maxLines > 0
    ? maxLines
    : width > 0 && height > 0
      ? Math.max(1, Math.floor((height * 1.15) / (lineHeight || base * 1.25)))
      : 1;
  let shrinkRatio = 1;
  let capacityPx = 0;
  if (width > 0) {
    capacityPx = width * resolvedMaxLines;
    const neededPx = targetUnits * base;
    shrinkRatio = neededPx > 0 ? Math.min(1, capacityPx / neededPx) : 1;
  } else if (sourceText !== '') {
    shrinkRatio = targetUnits > 0 ? Math.min(1, sourceUnits / targetUnits) : 1;
  }
  const estimatedFontSizePx = Number.isFinite(base) ? Number((base * shrinkRatio).toFixed(2)) : base;
  const exceedsFloor = Number.isFinite(base) && base > 0 && estimatedFontSizePx < floorPx;
  let allowedUnits = null;
  if (Number.isFinite(base) && base > 0 && floorPx > 0) {
    if (capacityPx > 0) allowedUnits = capacityPx / floorPx;
    else if (sourceText !== '') allowedUnits = (sourceUnits * base) / floorPx;
  }
  const chars = codePointLength(targetText);
  let suggestedMaxChars = null;
  let suggestedShortenPercent = null;
  if (exceedsFloor && targetUnits > 0 && allowedUnits != null) {
    const unitsPerChar = targetUnits / Math.max(1, chars);
    suggestedMaxChars = Math.max(1, Math.floor(allowedUnits / (unitsPerChar || 1)));
    suggestedShortenPercent = Math.max(1, Math.min(100, Math.ceil((1 - allowedUnits / targetUnits) * 100)));
  }
  return {
    floorPx,
    targetLang,
    baseFontSizePx: base,
    slotWidthPx: width,
    slotHeightPx: height,
    maxLines: resolvedMaxLines,
    estimatedFontSizePx,
    shrinkRatio: Number(shrinkRatio.toFixed(4)),
    exceedsFloor,
    suggestedMaxChars,
    suggestedShortenPercent,
    actionRequired: exceedsFloor ? 'human-copy-shorten' : null,
  };
}

function inventoryNodesById(inventory) {
  const map = new Map();
  if (!inventory || typeof inventory !== 'object') return map;
  for (const node of inventory.nodes || []) if (node?.id) map.set(node.id, node);
  for (const item of inventory.attachments?.modals || []) {
    for (const node of item.nodes || []) if (node?.id && !map.has(node.id)) map.set(node.id, node);
  }
  return map;
}

export function buildCopyShortenList({ inventories = {}, translations = null, floors = READABLE_FONT_FLOOR_PX } = {}) {
  const mergedFloors = {
    mobile: Number(floors?.mobile ?? READABLE_FONT_FLOOR_PX.mobile),
    desktop: Number(floors?.desktop ?? READABLE_FONT_FLOOR_PX.desktop),
  };
  const nodesByEnd = {
    pc: inventoryNodesById(inventories?.pc),
    mobile: inventoryNodesById(inventories?.mobile),
  };
  const matched = Array.isArray(translations?.matched) ? translations.matched : [];
  const items = [];
  let totalChecked = 0;
  for (const row of matched) {
    if (!row || typeof row !== 'object') continue;
    let end = row.end === 'mobile' || row.end === 'pc' ? row.end : null;
    if (!end) {
      if (row.nodeId && nodesByEnd.pc.has(row.nodeId)) end = 'pc';
      else if (row.nodeId && nodesByEnd.mobile.has(row.nodeId)) end = 'mobile';
      else end = 'desktop';
    }
    const node = row.nodeId ? nodesByEnd[end]?.get(row.nodeId) ?? null : null;
    const baseFontSizePx = Number(node?.text?.fontSize ?? node?.style?.fontSize ?? NaN);
    if (!Number.isFinite(baseFontSizePx) || baseFontSizePx <= 0) continue;
    const sourceText = node?.text?.characters ?? row.characters ?? '';
    const slotWidthPx = Number(node?.box?.w ?? 0) || 0;
    const slotHeightPx = Number(node?.box?.h ?? 0) || 0;
    const lineHeightPx = Number(node?.text?.lineHeight ?? node?.text?.lineHeightPx ?? 0) || 0;
    const byLang = row.byLang && typeof row.byLang === 'object' ? row.byLang : {};
    for (const [targetLang, targetTextRaw] of Object.entries(byLang)) {
      if (typeof targetTextRaw !== 'string' || !targetTextRaw.trim()) continue;
      totalChecked += 1;
      const targetText = targetTextRaw;
      const estimate = estimateCopyShrink({
        sourceText,
        targetText,
        baseFontSizePx,
        slotWidthPx,
        slotHeightPx,
        lineHeightPx,
        end,
        targetLang,
        floors: mergedFloors,
      });
      if (!estimate.exceedsFloor) continue;
      items.push({
        end,
        nodeId: row.nodeId ?? node?.id ?? null,
        nodeName: node?.name ?? row.name ?? null,
        section: row.section ?? null,
        targetLang,
        sourceText,
        targetText,
        baseFontSizePx,
        estimatedFontSizePx: estimate.estimatedFontSizePx,
        floorPx: estimate.floorPx,
        shrinkRatio: estimate.shrinkRatio,
        maxLines: estimate.maxLines,
        slotWidthPx: estimate.slotWidthPx,
        slotHeightPx: estimate.slotHeightPx,
        exceedsFloor: true,
        suggestedMaxChars: estimate.suggestedMaxChars,
        suggestedShortenPercent: estimate.suggestedShortenPercent,
        actionRequired: estimate.actionRequired,
      });
    }
  }
  return {
    schema: COPY_SHORTEN_SCHEMA,
    floors: mergedFloors,
    totalChecked,
    flaggedCount: items.length,
    items,
  };
}

function mdCell(value) {
  return String(value ?? '').replace(/\r?\n/g, ' ').replace(/\|/g, '\\|').trim();
}

function excerpt(text, max = 40) {
  const value = String(text ?? '').replace(/\r?\n/g, ' ').trim();
  const chars = [...value];
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : value;
}

export function renderCopyShortenMarkdown(report) {
  const floors = report?.floors || READABLE_FONT_FLOOR_PX;
  const items = Array.isArray(report?.items) ? report.items : [];
  const lines = [
    '# 超长外文改短清单（SC-H2）',
    '',
    `底线：移动端估算字号 < ${floors.mobile}px、桌面端估算字号 < ${floors.desktop}px 时标记需人工改短；只做估算与提示，不静默缩字、不截断、不修改原译文与原字号。`,
    '',
    `共检查 ${report?.totalChecked ?? 0} 条译文，需人工改短 ${report?.flaggedCount ?? items.length} 条。`,
    '',
  ];
  if (!items.length) {
    lines.push('当前没有低于字号底线的超长外文。', '');
    return lines.join('\n');
  }
  lines.push(
    '| 端别 | 节点 | 语种 | 原字号 | 估算缩后字号 | 底线 | 建议最大字数 / 缩短比例 | 文案摘要 |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
  );
  for (const item of items) {
    const suggestion = `${item.suggestedMaxChars ?? '-'} 字 / ${item.suggestedShortenPercent ?? '-'}%`;
    const snippet = `${excerpt(item.sourceText, 24)} → ${excerpt(item.targetText, 36)}`;
    lines.push(`| ${mdCell(item.end)} | ${mdCell(item.nodeName || item.nodeId)} | ${mdCell(item.targetLang)} | ${mdCell(item.baseFontSizePx)}px | ${mdCell(item.estimatedFontSizePx)}px | ${mdCell(item.floorPx)}px | ${mdCell(suggestion)} | ${mdCell(snippet)} |`);
  }
  lines.push('');
  return lines.join('\n');
}
