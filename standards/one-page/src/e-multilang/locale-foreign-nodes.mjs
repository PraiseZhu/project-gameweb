// 外语专属节点（grp / btn / hot / dropmenu 挂 @lang 且不含基础语言）在 E 阶段的
// 端到端落地：C1 只读版本化导图计划、确定性 DOM/CSS、B3 义务动作接线、真浏览器验收。
// 本模块不修改基础语言成品；所有生成只发生在命中语种的外语页。
import { createSafeStaticServer } from '../../../stop1-figma-pixel/tool/src/safe-server.mjs';
import { allNodesOf } from '../../../figma-naming/tool/src/inventory.mjs';
import { langCodeOf, localeOfSelfName } from '../../../figma-naming/tool/src/onepage/language-selfnames.mjs';
import { sha256Hex } from '../canonical.mjs';
import { PACK_FILES } from '../handoff-check.mjs';
import { assetExportPolicyKey } from '../c-assets.mjs';
import { applySemanticCopyPreparation } from './locale-typography.mjs';

const ROLE_SET = new Set(['dropmenu', 'grp', 'btn', 'hot', 'img']);
const SIMPLE_SHAPE_TYPES = new Set(['RECTANGLE', 'ELLIPSE', 'FRAME', 'GROUP', 'COMPONENT', 'COMPONENT_SET', 'INSTANCE']);
const COMPLEX_SHAPE_TYPES = new Set(['VECTOR', 'LINE', 'STAR', 'POLYGON', 'BOOLEAN_OPERATION']);
const esc = (value) => String(value ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
const isForeign = (node, baseLanguage) => Array.isArray(node?.langs) && node.langs.length > 0 && !node.langs.includes(baseLanguage);
const visible = (node) => Boolean(node) && node.visible !== false && node.designVisible !== false
  && node.why !== 'invisible' && node.why !== 'ref';
const LANG_ORDER = ['cn', 'tw', 'en', 'jp', 'kr'];
const sortLangs = (set) => [...set].sort((a, b) => {
  const ia = LANG_ORDER.indexOf(a);
  const ib = LANG_ORDER.indexOf(b);
  if (ia >= 0 && ib >= 0) return ia - ib;
  if (ia >= 0) return -1;
  if (ib >= 0) return 1;
  return a.localeCompare(b);
});

function variantLangOf(variant) {
  const raw = variant?.componentProperties?.lang;
  const fromProps = raw && typeof raw === 'object' && 'value' in raw ? raw.value : raw;
  const value = typeof fromProps === 'string' && fromProps.trim()
    ? fromProps
    : /^lang=(\w+)$/.exec(variant?.name ?? '')?.[1] ?? null;
  return typeof value === 'string' && value.trim() ? value.trim().toLowerCase() : null;
}

export function foreignNodeDomId(end, node) {
  const prefix = ROLE_SET.has(node?.role) ? node.role : (node?.role || 'node');
  return prefix + '-' + sha256Hex([end, node?.scope ?? 'page', node?.id]).slice(0, 16);
}

function subDomId(parentId, node) {
  return parentId + '-' + sha256Hex([node?.scope ?? 'page', node?.id]).slice(0, 10);
}

export function topLevelForeignNodes({ inventory, baseLanguage }) {
  const all = allNodesOf(inventory);
  const byId = new Map(all.map((node) => [node.id, node]));
  return (inventory?.nodes ?? []).filter((node) => node?.scope === 'page' && node.status === 'determined'
    && visible(node) && isForeign(node, baseLanguage) && ROLE_SET.has(node.role)
    && !(node.ancestorIds ?? []).some((id) => isForeign(byId.get(id), baseLanguage)));
}

function screenDomIdOf({ node, meta, end, inventory }) {
  const all = allNodesOf(inventory);
  const byId = new Map(all.map((item) => [item.id, item]));
  const traces = (meta.nodes ?? []).filter((row) => row.end === end);
  const sections = traces.filter((row) => row.role === 'sec');
  const number = (sec) => Number(String(sec?.label ?? sec?.name ?? '').match(/^\s*(\d+)/)?.[1] ?? NaN);
  const secAncestor = [...(node.ancestorIds ?? [])].reverse().map((id) => byId.get(id)).find((item) => item?.role === 'sec');
  if (secAncestor) {
    const trace = sections.find((row) => row.nodeId === secAncestor.id);
    if (trace) return trace.domId;
    return null;
  }
  const fixAncestor = [...(node.ancestorIds ?? [])].reverse().map((id) => byId.get(id)).find((item) => item?.role === 'fix');
  if (fixAncestor) {
    const from = Number.parseInt(String(fixAncestor.params?.from ?? ''), 10);
    if (Number.isFinite(from)) {
      const target = all.find((item) => item.role === 'sec' && item.scope === 'page' && number(item) === from);
      const trace = target && sections.find((row) => row.nodeId === target.id);
      if (trace) return trace.domId;
    }
  }
  return sections[0]?.domId ?? null;
}

export function foreignCatalog({ meta, inventories, baseLanguage }) {
  const catalog = [];
  for (const end of meta.ends ?? []) {
    const inventory = inventories[end];
    if (!inventory) continue;
    for (const node of topLevelForeignNodes({ inventory, baseLanguage })) {
      catalog.push({ end, nodeId: node.id, scope: node.scope ?? 'page', role: node.role, name: node.name ?? '',
        langs: [...node.langs], domId: foreignNodeDomId(end, node),
        screenDomId: screenDomIdOf({ node, meta, end, inventory }) });
    }
    for (const entry of variantForeignDropmenus({ inventory, baseLanguage })) {
      catalog.push({ end, nodeId: entry.syntheticId, scope: 'page', role: 'dropmenu', name: entry.name,
        langs: [...entry.langs],
        domId: foreignNodeDomId(end, { scope: 'page', role: 'dropmenu', id: entry.syntheticId }),
        screenDomId: screenDomIdOf({ node: entry.pageInstance, meta, end, inventory }) });
    }
  }
  return catalog;
}

function variantValue(variant) {
  const props = variant?.componentProperties ?? {};
  for (const raw of Object.values(props)) {
    const value = raw && typeof raw === 'object' && 'value' in raw ? raw.value : raw;
    if (value === 'on' || value === 'off') return String(value);
  }
  for (const part of String(variant?.name ?? '').split(',')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const value = part.slice(eq + 1).trim();
    if (value === 'on' || value === 'off') return value;
  }
  return null;
}

function dropmenuVariants({ node, inventory }) {
  const relation = (inventory.relations ?? []).find((row) => row.kind === 'instance-uses-variant'
    && row.status === 'determined' && row.from?.id === node.id && (row.from.scope ?? 'page') === (node.scope ?? 'page'));
  const setId = relation?.to?.componentSetId;
  const set = (inventory.attachments?.componentSets ?? []).find((item) => item.id === setId)
    ?? (inventory.attachments?.componentSets ?? []).find((item) => item.name === node.name);
  if (!set) return null;
  const variants = new Map();
  for (const variant of set.variants ?? []) {
    const value = variantValue(variant);
    if (!value || variants.has(value)) continue;
    const nodes = variant.nodes ?? set.nodes ?? [];
    const root = nodes.find((item) => item.id === variant.id)
      ?? nodes.find((item) => item.type === 'COMPONENT' && item.name === variant.name)
      ?? null;
    variants.set(value, { variant, root, nodes });
  }
  return variants.has('off') && variants.has('on') ? { set, variants } : null;
}

function visibleInVariant(variant, node) {
  const nodes = variant?.nodes ?? [];
  const byId = new Map(nodes.map((item) => [item.id, item]));
  const rootId = variant?.id;
  let current = node;
  const seen = new Set();
  while (current && current.id && !seen.has(current.id)) {
    seen.add(current.id);
    if (!visible(current)) return false;
    if (current.id === rootId) return true;
    const parent = current.parentId ? byId.get(current.parentId) : null;
    if (!parent) return false;
    current = parent;
  }
  return false;
}

function baseNameOf(node) {
  return String(node?.name ?? '').split('@')[0];
}

function secAncestorIdOf(node, byId) {
  for (const id of [...(node?.ancestorIds ?? [])].reverse()) {
    if (byId.get(id)?.role === 'sec') return id;
  }
  const seen = new Set();
  let current = node;
  while (current?.parentId && !seen.has(current.parentId)) {
    seen.add(current.parentId);
    const parent = byId.get(current.parentId);
    if (!parent) break;
    if (parent.role === 'sec') return parent.id;
    current = parent;
  }
  return '';
}

export function variantForeignDropmenus({ inventory, baseLanguage }) {
  const sets = (inventory?.attachments?.componentSets ?? [])
    .filter((set) => set?.componentPropertyDefinitions?.lang?.type === 'VARIANT');
  const baseByVariantId = new Map();
  for (const set of sets) {
    const baseVariant = (set.variants ?? []).find((variant) => variantLangOf(variant) === baseLanguage);
    if (!baseVariant?.id) continue;
    baseByVariantId.set(baseVariant.id, { set, baseVariant });
  }
  if (!baseByVariantId.size) return [];
  const all = allNodesOf(inventory);
  const byId = new Map(all.map((node) => [node.id, node]));
  const pageLevelBySec = new Map();
  for (const node of inventory?.nodes ?? []) {
    if (node?.scope !== 'page' || node.status !== 'determined' || !visible(node)
      || node.role !== 'dropmenu') continue;
    const secId = secAncestorIdOf(node, byId);
    if (!pageLevelBySec.has(secId)) pageLevelBySec.set(secId, { setIds: new Set(), names: new Set() });
    const bucket = pageLevelBySec.get(secId);
    const setId = dropmenuVariants({ node, inventory })?.set?.id ?? null;
    if (setId) bucket.setIds.add(setId);
    const baseName = baseNameOf(node);
    if (baseName) bucket.names.add(baseName);
  }
  const entries = [];
  for (const pageInstance of inventory?.nodes ?? []) {
    if (pageInstance?.scope !== 'page' || pageInstance.status !== 'determined'
      || pageInstance.type !== 'INSTANCE' || !visible(pageInstance) || !pageInstance.componentId) continue;
    const base = baseByVariantId.get(pageInstance.componentId);
    if (!base) continue;
    const pageLevel = pageLevelBySec.get(secAncestorIdOf(pageInstance, byId));
    const baseVisibleSetIds = new Set();
    const baseVisibleNames = new Set();
    for (const dm of base.baseVariant.nodes ?? []) {
      if (!visible(dm) || dm.role !== 'dropmenu') continue;
      const setId = dropmenuVariants({ node: dm, inventory })?.set?.id ?? null;
      if (setId) baseVisibleSetIds.add(setId);
      if (dm.name) baseVisibleNames.add(dm.name);
    }
    const groups = new Map();
    for (const variant of base.set.variants ?? []) {
      const vLang = variantLangOf(variant);
      if (!vLang || vLang === baseLanguage) continue;
      const variantRoot = (variant.nodes ?? []).find((item) => item.id === variant.id) ?? null;
      if (!variantRoot) continue;
      for (const dm of (variant.nodes ?? []).filter((item) => item.role === 'dropmenu')) {
        if (!visible(dm) || !visibleInVariant(variant, dm)) continue;
        const dmSetId = dropmenuVariants({ node: dm, inventory })?.set?.id ?? null;
        const key = dmSetId || dm.name || dm.id;
        const dmBaseName = baseNameOf(dm);
        if ((dmSetId && baseVisibleSetIds.has(dmSetId)) || (dm.name && baseVisibleNames.has(dm.name))) continue;
        if ((dmSetId && pageLevel?.setIds.has(dmSetId)) || (dmBaseName && pageLevel?.names.has(dmBaseName))) continue;
        const groupKey = pageInstance.id + '\0' + key;
        if (!groups.has(groupKey)) {
          groups.set(groupKey, {
            pageInstance, setId: dmSetId, name: dm.name ?? '', langs: new Set(), byLang: new Map(),
            syntheticId: 'I' + pageInstance.id + ';' + (dmSetId || dm.name || dm.id),
          });
        }
        const group = groups.get(groupKey);
        group.langs.add(vLang);
        if (!group.byLang.has(vLang)) {
          group.byLang.set(vLang, { variantRoot, dropmenuNode: dm, setId: dmSetId });
        }
      }
    }
    for (const group of groups.values()) {
      if (!group.langs.size) continue;
      entries.push({ ...group, langs: sortLangs(group.langs) });
    }
  }
  return entries;
}

function descendantsOf(nodeId, nodes) {
  return nodes.filter((node) => node.id !== nodeId && (node.ancestorIds ?? []).includes(nodeId));
}

function indexPool(root, nodes, lang) {
  const pool = [root, ...descendantsOf(root.id, nodes).filter((node) => node.id !== root.id)];
  const byId = new Map(pool.map((node) => [node.id, node]));
  const langExcluded = (node) => Array.isArray(node?.langs) && node.langs.length > 0 && !node.langs.includes(lang);
  const chainVisible = (node) => {
    const seen = new Set();
    let current = node;
    while (current && current.id && !seen.has(current.id)) {
      seen.add(current.id);
      if (current.id !== root.id) {
        if (!visible(current) || langExcluded(current)) return false;
      }
      if (current.id === root.id) break;
      current = current.parentId ? byId.get(current.parentId) : null;
    }
    return true;
  };
  const visibleIds = new Set();
  for (const node of pool) {
    if (node.id === root.id) { if (visible(root)) visibleIds.add(node.id); }
    else if (chainVisible(node)) visibleIds.add(node.id);
  }
  const byParent = new Map();
  for (const node of pool) {
    if (node.id === root.id) continue;
    const list = byParent.get(node.parentId) ?? [];
    list.push(node);
    byParent.set(node.parentId, list);
  }
  const isVisible = (node) => visibleIds.has(node.id);
  const ordered = (parentId) => (byParent.get(parentId) ?? []).filter(isVisible)
    .sort((a, b) => (a.orderKey ?? '').localeCompare(b.orderKey ?? '')
      || (a.pageBox?.y ?? a.box?.y ?? 0) - (b.pageBox?.y ?? b.box?.y ?? 0)
      || (a.pageBox?.x ?? a.box?.x ?? 0) - (b.pageBox?.x ?? b.box?.x ?? 0));
  const allVisible = () => pool.filter((node) => node.id !== root.id && isVisible(node));
  const excludedExportIds = (ownerId) => {
    const ids = new Set();
    for (const node of allVisible()) {
      if (!(node.ancestorIds ?? []).includes(ownerId)) continue;
      if (node.type === 'TEXT' || node.role === 'copy') ids.add(node.id);
    }
    for (const node of pool) {
      if (node.id === ownerId || !(node.ancestorIds ?? []).includes(ownerId)) continue;
      if (!langExcluded(node)) continue;
      const parent = byId.get(node.parentId);
      const parentVisible = parent && (parent.id === root.id ? visible(root) : isVisible(parent));
      if (parentVisible) ids.add(node.id);
    }
    return [...ids];
  };
  return { pool, byId, ordered, allVisible, excludedExportIds, langExcluded, isVisible };
}

function cssLen(px, fixUnit) {
  if (!Number.isFinite(px)) return '0';
  return fixUnit ? 'calc(' + (px / 200).toFixed(6) + ' * var(--fix-unit))' : (px / 200).toFixed(6) + 'rem';
}

function boxOf(node) {
  return node?.pageBox ?? node?.box ?? null;
}

function unionBox(base, nodes) {
  let minX = base.x;
  let minY = base.y;
  let maxX = base.x + base.w;
  let maxY = base.y + base.h;
  for (const item of nodes ?? []) {
    const b = boxOf(item);
    if (!b || ![b.x, b.y, b.w, b.h].every(Number.isFinite) || !(b.w > 0 && b.h > 0)) continue;
    minX = Math.min(minX, b.x);
    minY = Math.min(minY, b.y);
    maxX = Math.max(maxX, b.x + b.w);
    maxY = Math.max(maxY, b.y + b.h);
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

function rectRule(tag, domId, box, origin, fixUnit, extra = '') {
  const left = box.x - origin.x;
  const top = box.y - origin.y;
  return `html[lang="${tag}"] #${domId}{position:absolute;left:${cssLen(left, fixUnit)};top:${cssLen(top, fixUnit)};width:${cssLen(box.w, fixUnit)};height:${cssLen(box.h, fixUnit)};margin:0;box-sizing:border-box;${extra}}`;
}

function colorCss(color, opacity = 1) {
  if (!color || !['r', 'g', 'b'].every((channel) => Number.isFinite(color[channel]))) return null;
  return 'rgba(' + Math.round(color.r * 255) + ',' + Math.round(color.g * 255) + ',' + Math.round(color.b * 255) + ',' + ((color.a ?? 1) * opacity) + ')';
}

function nodeFills(node) {
  return [...(node?.style?.fills ?? []), ...(Array.isArray(node?.fills) ? node.fills : [])]
    .filter((fill) => fill && fill.visible !== false && fill.opacity !== 0);
}
function nodeStrokes(node) {
  return [...(node?.style?.strokes ?? []), ...(Array.isArray(node?.strokes) ? node.strokes : [])]
    .filter((stroke) => stroke && stroke.visible !== false && stroke.opacity !== 0);
}

function gradientCss(fill) {
  const stops = (fill.gradientStops ?? []).map((stop) => ({
    position: Number.isFinite(stop.position) ? Math.max(0, Math.min(1, stop.position)) : null,
    color: colorCss(stop.color),
  })).filter((stop) => stop.color);
  if (!stops.length) return null;
  const parts = stops.map((stop, index) => {
    const pos = stop.position ?? (stops.length > 1 ? index / (stops.length - 1) : 0);
    return stop.color + ' ' + (pos * 100).toFixed(1) + '%';
  });
  const kind = fill.type === 'GRADIENT_RADIAL' ? 'radial-gradient(circle,' : fill.type === 'GRADIENT_ANGULAR' ? 'conic-gradient(' : 'linear-gradient(180deg,';
  return kind + parts.join(',') + ')';
}

function nodePaint(node, fixUnit) {
  const fills = nodeFills(node);
  const strokes = nodeStrokes(node);
  const complexType = COMPLEX_SHAPE_TYPES.has(node?.type);
  const imageFill = fills.some((fill) => fill.type === 'IMAGE' || fill.type === 'VIDEO');
  const unsupported = fills.some((fill) => !['SOLID', 'GRADIENT_LINEAR', 'GRADIENT_RADIAL', 'GRADIENT_ANGULAR', 'GRADIENT_DIAMOND', 'IMAGE', 'VIDEO'].includes(fill.type));
  const imageNeeded = imageFill || unsupported || (complexType && !['img', 'bg', 'kv'].includes(node?.role));
  const css = [];
  if (!imageNeeded) {
    for (const fill of fills) {
      if (fill.type === 'SOLID') {
        const color = colorCss(fill.color, fill.opacity ?? 1);
        if (color) css.push('background-color:' + color);
      } else if (String(fill.type ?? '').startsWith('GRADIENT')) {
        const gradient = gradientCss(fill);
        if (gradient) css.push('background-image:' + gradient);
      }
    }
    for (const stroke of strokes) {
      const color = colorCss(stroke.color ?? stroke, stroke.opacity ?? 1) ?? (stroke.color ? colorCss(stroke.color) : null);
      const weight = Number(stroke.strokeWeight ?? node?.style?.strokeWeight ?? 1);
      if (color) css.push('border:' + cssLen(Number.isFinite(weight) && weight > 0 ? weight : 1, fixUnit) + ' solid ' + color);
    }
    const radius = node?.style?.radius ?? node?.cornerRadius;
    if (Number.isFinite(radius) && radius > 0) css.push('border-radius:' + cssLen(radius, fixUnit));
    if (node?.type === 'ELLIPSE') css.push('border-radius:50%');
  }
  return { imageNeeded, hasPaint: imageNeeded || css.length > 0, css: css.join(';') };
}

function textStyle(node, fixUnit, fontFamily, lang = null) {
  const parts = [];
  const text = node.text ?? {};
  if (Number.isFinite(text.fontSize)) parts.push('font-size:' + cssLen(text.fontSize, fixUnit));
  if (Number.isFinite(text.lineHeight)) parts.push('line-height:' + cssLen(text.lineHeight, fixUnit));
  else if (Number.isFinite(text.lineHeightPercent)) parts.push('line-height:' + (text.lineHeightPercent / 100).toFixed(4));
  if (Number.isFinite(text.letterSpacing)) parts.push('letter-spacing:' + cssLen(text.letterSpacing, fixUnit));
  if (typeof text.fontWeight === 'number') parts.push('font-weight:' + text.fontWeight);
  if (fontFamily) parts.push('font-family:' + fontFamily + ',sans-serif');
  const ink = text.color ?? nodeFills(node).find((fill) => fill.type === 'SOLID')?.color;
  const color = colorCss(ink, node.text?.color?.opacity ?? ink?.opacity ?? 1);
  if (color) parts.push('color:' + color);
  if (text.align === 'CENTER') parts.push('text-align:center');
  else if (text.align === 'RIGHT') parts.push('text-align:right');
  else if (text.align === 'JUSTIFIED') parts.push('text-align:justify');
  if (text.vAlign === 'CENTER') parts.push('display:flex;flex-direction:column;justify-content:center');
  else if (text.vAlign === 'BOTTOM') parts.push('display:flex;flex-direction:column;justify-content:flex-end');
  const wordBreak = /^(?:ko|kr)(?:-|$)/i.test(String(lang || '')) ? 'keep-all' : 'normal';
  parts.push('white-space:pre-wrap;overflow-wrap:normal;word-break:' + wordBreak + ';pointer-events:none');
  return parts.join(';');
}

function translationResolver({ translations, end, lang }) {
  const map = new Map();
  for (const row of [...(translations?.matched ?? []), ...(translations?.pending ?? [])]) {
    if (!row) continue;
    map.set(row.nodeId, { source: row.characters, translation: row.byLang?.[lang] });
  }
  return (node) => {
    const candidates = [node.id];
    if (typeof node.id === 'string' && node.id.includes(';')) candidates.push(node.id.split(';').at(-1));
    for (const id of candidates) {
      const hit = map.get(id);
      if (hit && typeof hit.translation === 'string' && hit.translation.trim()) return hit.translation;
    }
    return String(node.text?.characters ?? node.characters ?? '');
  };
}

function obligationIndexOf(obligations, end, inventory) {
  const rows = Array.isArray(obligations) ? obligations : (obligations?.obligations ?? []);
  const scoped = rows.filter((row) => row && row.end === end && row.status === 'determined');
  return {
    all: scoped,
    language: scoped.filter((row) => row.kind === 'language-action'),
    variant: scoped.filter((row) => row.kind === 'variant-action'),
    external: scoped.filter((row) => row.kind === 'external-link'),
    nodes: new Map(allNodesOf(inventory).map((node) => [node.id, node])),
  };
}

function controlAction({ ownerNode, control, variantRoot, index }) {
  const flattened = 'I' + ownerNode.id + ';' + control.id;
  const language = index.language.find((row) => row.subject?.id === flattened || row.subject?.id === control.id
    || (row.evidence?.instances ?? []).some((item) => item?.id === flattened));
  const variantRow = index.variant.find((row) => (row.subject?.id === control.id || row.subject?.id === flattened)
    && (row.evidence?.owner?.id === ownerNode.id || row.evidence?.panel?.id === variantRoot?.id));
  const contract = variantRow?.contract?.action ?? null;
  if (language || contract?.language) {
    const key = language?.contract?.key ?? contract?.key;
    const url = language?.contract?.url ?? contract?.url ?? null;
    if (key) return { type: 'open-link', key, url, language: language?.contract?.language ?? contract?.language };
  }
  if (contract) return contract;
  const menuSelect = variantRow?.evidence?.menuSelect;
  if (menuSelect?.hasDyn) return { type: 'menu-select', value: menuSelect.value ?? null, targets: menuSelect.targets ?? [] };
  const flatNode = index.nodes?.get(flattened);
  if (flatNode?.implicitClick?.kind === 'menu-select') {
    return { type: 'menu-select', value: null, targets: flatNode.implicitClick.dyn ?? [] };
  }
  if (control.action) return control.action;
  if (ownerNode?.role === 'dropmenu' && variantRoot) {
    const inScope = control.id === variantRoot.id
      || (control.ancestorIds ?? []).includes(variantRoot.id);
    if (inScope) {
      const items = [...(index.nodes?.values?.() ?? [])].filter((item) => item.scope === control.scope
        && visible(item) && item.type === 'TEXT'
        && (item.id === control.id || (item.ancestorIds ?? []).includes(control.id)));
      const texts = items.map((item) => String(item.text?.characters ?? item.characters ?? '').trim())
        .filter(Boolean);
      if (texts.length) {
        const codes = texts.map((text) => {
          const locale = localeOfSelfName(text);
          return locale ? langCodeOf(locale) : null;
        });
        const unique = new Set(codes);
        if (codes.every(Boolean) && unique.size === 1) {
          return { type: 'open-link', key: 'language-' + sha256Hex([ownerNode.id, control.id]).slice(0, 16),
            url: null, language: [...unique][0] };
        }
      }
    }
  }
  return null;
}

function pageNodeAction(node, index) {
  const flattened = node?.id;
  const external = index.external.find((row) => row.subject?.id === flattened || (row.evidence?.instances ?? []).some((item) => item?.id === flattened));
  if (external?.contract) return { type: 'open-link', key: external.contract.key, url: external.contract.url ?? null };
  const variant = index.variant.find((row) => row.subject?.id === flattened);
  if (variant?.contract?.action) return variant.contract.action;
  if (node.action) return node.action;
  return null;
}

function refDomId(reference, ctx) {
  if (!reference) return null;
  if (typeof reference === 'string') reference = { id: reference };
  const rows = (ctx.meta?.nodes ?? []).filter((row) => row.end === ctx.end && row.nodeId === reference.id
    && (!reference.scope || (row.scope ?? 'page') === reference.scope));
  if (rows.length) return rows[0].domId;
  const loose = (ctx.meta?.nodes ?? []).filter((row) => row.end === ctx.end && row.nodeId === reference.id);
  return loose.length === 1 ? loose[0].domId : null;
}

function sectionDomId(sectionNumber, ctx) {
  const sec = [...(ctx.byId?.values?.() ?? [])].find((node) => node.role === 'sec' && node.scope === 'page'
    && Number(String(node.label ?? '').match(/^\s*(\d+)/)?.[1] ?? NaN) === Number(sectionNumber));
  if (!sec) return null;
  return (ctx.meta?.nodes ?? []).find((row) => row.end === ctx.end && row.nodeId === sec.id)?.domId ?? null;
}

function wireAction(action, domId, ctx) {
  if (!action) return null;
  ctx.actions ??= {};
  ctx.links ??= {};
  ctx.languageUrls ??= {};
  if (action.type === 'open-link') {
    const key = action.key ?? ('foreign-' + sha256Hex([ctx.end, domId]).slice(0, 16));
    ctx.actions[domId] = { type: 'open-link', key };
    const url = action.url ?? null;
    let expectedTarget = null;
    if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
      ctx.links[key] = url;
      expectedTarget = url;
    } else {
      ctx.links[key] = url;
      if (action.language && ctx.scopeLanguages.includes(action.language)) {
        ctx.languageUrls[key] = action.language + '.html';
        expectedTarget = action.language + '.html';
      }
    }
    return { type: 'open-link', key, expectedTarget, language: action.language ?? null, label: null, targets: [] };
  }
  if (action.type === 'menu-select') {
    const mapped = (action.targets ?? []).map((ref) => ctx.dynTargetMap?.get(typeof ref === 'string' ? ref : ref?.id)).filter(Boolean);
    const targets = mapped.length ? [...new Set(mapped)] : [...(ctx.dynDomIds ?? [])];
    const value = action.value ?? action.label ?? null;
    ctx.actions[domId] = { type: 'menu-select', value, ...(value != null ? { label: value } : {}), targets };
    return { type: 'menu-select', expectedTarget: null, label: value, targets };
  }
  if (action.type === 'open-modal') {
    const targetRefs = action.targets ?? (action.target ? [action.target] : []);
    const targets = targetRefs.map((ref) => refDomId(ref, ctx)).filter(Boolean);
    if (!targets.length) return null;
    const out = { type: 'open-modal', targets };
    if (action.langTargets && typeof action.langTargets === 'object') {
      const langTargets = {};
      for (const [lang, ref] of Object.entries(action.langTargets)) {
        const mapped = refDomId(ref, ctx);
        if (mapped) langTargets[lang] = mapped;
      }
      if (Object.keys(langTargets).length) out.langTargets = langTargets;
    }
    if (action.validateInputs) out.validateInputs = true;
    ctx.actions[domId] = out;
    return { type: 'open-modal', expectedTarget: targets[0], label: null, targets };
  }
  if (action.type === 'go-section') {
    const target = refDomId(action.target ?? action.targets?.[0], ctx)
      ?? (action.section != null ? sectionDomId(action.section, ctx) : null);
    ctx.actions[domId] = { type: 'go-section', targets: target ? [target] : [] };
    return { type: 'go-section', expectedTarget: target, label: null, targets: target ? [target] : [] };
  }
  if (action.type === 'next-section') {
    ctx.actions[domId] = { type: 'next-section' };
    return { type: 'next-section', expectedTarget: null, label: null, targets: [] };
  }
  if (action.type === 'copy-text') {
    if (typeof action.value !== 'string') return null;
    ctx.actions[domId] = { type: 'copy-text', value: action.value };
    return { type: 'copy-text', expectedTarget: null, label: action.value, targets: [] };
  }
  if (action.type === 'play-video') {
    if (!action.key) return null;
    ctx.actions[domId] = { type: 'play-video', key: action.key };
    return { type: 'play-video', expectedTarget: action.key, label: null, targets: [] };
  }
  if (action.type === 'set-state' || action.type === 'toggle-state') {
    const targetRefs = action.targets ?? (action.target ? [action.target] : []);
    const targets = targetRefs.map((ref) => refDomId(ref, ctx)).filter(Boolean);
    if (!targets.length) return null;
    const out = { type: action.type, targets, ...(action.property != null ? { property: action.property } : {}) };
    if (action.type === 'set-state' && action.value != null) out.value = action.value;
    ctx.actions[domId] = out;
    return { type: action.type, expectedTarget: targets[0], label: action.value ?? null, targets };
  }
  return null;
}

function createImagePlan(node, ctx, excludeTextIds = null) {
  if (!node?.visualFingerprint) return null;
  const token = '__FOREIGN_ASSET_' + sha256Hex([ctx.end, node.scope ?? 'page', node.id]).slice(0, 20) + '__';
  const plan = {
    end: ctx.end,
    nodeId: node.id,
    scope: node.scope ?? 'page',
    fileKey: ctx.fileKey ?? undefined,
    visualFingerprint: node.visualFingerprint,
  };
  if (excludeTextIds?.length) {
    plan.exportPolicy = {
      mode: 'image-with-separate-text',
      kind: node.role === 'btn' ? 'button-artwork' : 'image-with-separate-text',
      excludeTextIds,
    };
    const policyKey = assetExportPolicyKey(plan.exportPolicy);
    if (policyKey) plan.exportVariantKey = policyKey;
  }
  const image = { token, plan, nodeId: node.id, path: token };
  ctx.exportPlans.push(plan);
  ctx.images.push(image);
  return image;
}

function renderSubtree({ root, nodes, containerId, originBox, ctx, ownerNode, variantRootId, interactiveControls = false }) {
  const index = indexPool(root, nodes, ctx.lang);
  const translate = ctx.translate;
  const rules = [];
  const optionActions = [];

  const renderTextSpan = (node, parentDomId, origin) => {
    const box = boxOf(node);
    if (!box) return '';
    const id = subDomId(parentDomId, node);
    const text = applySemanticCopyPreparation(translate(node), { lang: ctx.lang ?? ctx.tag, supportedChars: new Set() });
    rules.push(rectRule(ctx.tag, id, box, origin, ctx.fixUnit, textStyle(node, ctx.fixUnit, ctx.fontFamily, ctx.lang ?? ctx.tag)));
    return `<span class="copy foreign-injected" id="${id}" data-foreign-text-node="${esc(node.id)}">${esc(text)}</span>`;
  };

  const renderTextOnly = (ownerId, parentDomId, origin) => {
    let html = '';
    for (const node of index.allVisible()) {
      if (!(node.ancestorIds ?? []).includes(ownerId)) continue;
      if (node.type !== 'TEXT' && node.role !== 'copy') continue;
      html += renderTextSpan(node, parentDomId, origin);
    }
    return html;
  };

  const renderChildren = (parentId, parentDomId, origin) => {
    let html = '';
    for (const node of index.ordered(parentId)) {
      const box = boxOf(node);
      if (!box) continue;
      const isText = node.type === 'TEXT' || node.role === 'copy';
      if (isText) {
        html += renderTextSpan(node, parentDomId, origin);
        continue;
      }
      if (node.role === 'dyn') {
        const id = ctx.dynTargetMap?.get(node.id)
          ?? ctx.dynTargetMap?.get('I' + ownerNode.id + ';' + node.id)
          ?? subDomId(parentDomId, node);
        if (!ctx.dynDomIds.includes(id)) ctx.dynDomIds.push(id);
        const descendantsText = index.allVisible().filter((item) => (item.ancestorIds ?? []).includes(node.id)
          && (item.type === 'TEXT' || item.role === 'copy')).map((item) => translate(item)).join(' ');
        const value = applySemanticCopyPreparation(descendantsText || translate(node), { lang: ctx.lang ?? ctx.tag, supportedChars: new Set() });
        const style = textStyle(node, ctx.fixUnit, ctx.fontFamily, ctx.lang ?? ctx.tag);
        rules.push(rectRule(ctx.tag, id, box, origin, ctx.fixUnit, style));
        html += `<span class="copy foreign-injected foreign-dyn" id="${id}" data-foreign-dyn-node="${esc(node.id)}">${esc(value)}</span>`;
        continue;
      }
      const paint = nodePaint(node, ctx.fixUnit);
      const children = index.ordered(node.id);
      if (node.role === 'btn' || node.role === 'hot') {
        const id = subDomId(parentDomId, node);
        const action = interactiveControls
          ? controlAction({ ownerNode, control: node, variantRoot: variantRootId ? { id: variantRootId } : null, index: ctx.obligations })
          : pageNodeAction(node, ctx.obligations);
        const wired = wireAction(action, id, ctx);
        if (wired) optionActions.push({ domId: id, nodeId: node.id, actionType: wired.type,
          expectedTarget: wired.expectedTarget ?? null, language: wired.language ?? null,
          label: wired.label ?? null, targets: wired.targets ?? [] });
        const style = ['display:block;padding:0;border:0;background:none;font:inherit;color:inherit;text-align:left;cursor:pointer;overflow:visible;'];
        let inner = '';
        if (paint.imageNeeded) {
          const excludeIds = index.excludedExportIds(node.id);
          const image = createImagePlan(node, ctx, excludeIds.length ? excludeIds : null);
          if (image) inner += `<img class="foreign-art foreign-art-fill" alt="" src="${image.token}">`;
          inner += renderTextOnly(node.id, id, box);
        } else {
          if (paint.css) style.push(paint.css);
          inner = renderChildren(node.id, id, box);
        }
        rules.push(rectRule(ctx.tag, id, box, origin, ctx.fixUnit, style.filter(Boolean).join('')));
        rules.push(`html[lang="${ctx.tag}"] #${id}>.foreign-art-fill{position:absolute;left:0;top:0;width:100%;height:100%;pointer-events:none}`);
        html += `<button type="button" class="module foreign-injected foreign-interactive" id="${id}" data-foreign-row-node="${esc(node.id)}"${wired ? ' data-action' : ''}>${inner}</button>`;
        continue;
      }
      const isVisualRole = ['img', 'bg', 'kv'].includes(node.role);
      if (!children.length && !paint.hasPaint && !isVisualRole) continue;
      const id = subDomId(parentDomId, node);
      if (paint.imageNeeded) {
        const excludeIds = index.excludedExportIds(node.id);
        const image = createImagePlan(node, ctx, excludeIds.length ? excludeIds : null);
        if (!image && !children.length) continue;
        rules.push(rectRule(ctx.tag, id, box, origin, ctx.fixUnit, 'pointer-events:none'));
        rules.push(`html[lang="${ctx.tag}"] #${id}>.foreign-art-fill{position:absolute;left:0;top:0;width:100%;height:100%;pointer-events:none}`);
        const inner = (image ? `<img class="foreign-art foreign-art-fill" alt="" src="${image.token}">` : '')
          + (image ? renderTextOnly(node.id, id, box) : renderChildren(node.id, id, box));
        html += `<div class="module foreign-injected" id="${id}" data-foreign-node="${esc(node.id)}">${inner}</div>`;
        continue;
      }
      if (!children.length && !paint.hasPaint && isVisualRole) {
        rules.push(rectRule(ctx.tag, id, box, origin, ctx.fixUnit, 'pointer-events:none'));
        html += `<div class="module foreign-injected" id="${id}" data-foreign-node="${esc(node.id)}"></div>`;
        continue;
      }
      if (!children.length && !paint.hasPaint) continue;
      rules.push(rectRule(ctx.tag, id, box, origin, ctx.fixUnit, paint.css));
      const inner = renderChildren(node.id, id, box);
      html += `<div class="module foreign-injected" id="${id}" data-foreign-node="${esc(node.id)}">${inner}</div>`;
    }
    return html;
  };

  const html = renderChildren(root.id, containerId, originBox);
  return { html, rules, optionActions, index };
}

function computeHost({ node, meta, end, inventory }) {
  const all = allNodesOf(inventory);
  const byId = new Map(all.map((item) => [item.id, item]));
  const traces = (meta.nodes ?? []).filter((row) => row.end === end);
  const nodeSecId = secAncestorIdOf(node, byId);
  let host = null;
  for (const id of [...(node.ancestorIds ?? [])].reverse()) {
    const ancestor = byId.get(id);
    if (nodeSecId) {
      const candIsSec = id === nodeSecId || ancestor?.role === 'sec';
      if (candIsSec) {
        if (id !== nodeSecId) continue;
      } else if (secAncestorIdOf(ancestor, byId) !== nodeSecId) {
        continue;
      }
    }
    const trace = traces.find((row) => row.nodeId === id && (row.scope ?? 'page') === (ancestor?.scope ?? 'page') && row.domId)
      ?? traces.find((row) => row.nodeId === id && row.domId);
    if (trace) { host = { trace, ancestor: ancestor ?? null }; break; }
  }
  if (!host) return null;
  const fixUnit = [...(node.ancestorIds ?? [])].some((id) => {
    const ancestor = byId.get(id);
    return ancestor?.role === 'fix' || traces.some((row) => row.nodeId === id && row.role === 'fix');
  });
  const hostIsScreen = host.trace.role === 'sec' || host.ancestor?.role === 'sec';
  let hostBox = boxOf(host.ancestor);
  if (!hostBox && hostIsScreen) {
    const screen = traces.find((row) => row.role === 'sec' && (row.nodeId === host.trace.nodeId || row.domId === host.trace.domId));
    if (screen?.designBox) hostBox = { x: 0, y: 0, w: screen.designBox.w, h: screen.designBox.h };
  }
  const nodeBox = boxOf(node);
  if (!hostBox || !nodeBox) return null;
  return { hostDomId: host.trace.domId, hostIsScreen, hostBox, fixUnit, hostRole: host.trace.role };
}

function renderRootPaint({ root, ctx, paint, index }) {
  if (paint.imageNeeded) {
    const excludeIds = index.excludedExportIds(root.id);
    const image = createImagePlan(root, ctx, excludeIds.length ? excludeIds : null);
    const html = image ? `<img class="foreign-art foreign-art-fill" alt="" src="${image.token}">` : '';
    return { css: '', html, image };
  }
  return { css: paint.css, html: '', image: null };
}

function renderDropmenu({ dropmenuNode, attrNodeId, name, langs, label, box, host, domId, ctx, rules }) {
  const { tag, lang, fontFamily, translate } = ctx;
  const variants = dropmenuVariants({ node: dropmenuNode, inventory: ctx.inventory });
  if (!variants) return { ok: false, reason: 'dropmenu-variants-missing' };
  const off = variants.variants.get('off');
  const on = variants.variants.get('on');
  const offBox = boxOf(off.root);
  const onBox = boxOf(on.root) ?? offBox;
  if (!offBox || !onBox) return { ok: false, reason: 'dropmenu-box-missing' };
  const toggleId = domId + '-toggle';
  const panelId = domId + '-expanded';
  // 先登记 on 变体内的 dyn/ 目标（按子节点 domId），供 menu-select 动作接线与点击验证。
  const offIndex = indexPool(off.root, off.nodes, lang);
  const onIndex = indexPool(on.root, on.nodes, lang);
  const onVisible = onIndex.allVisible();
  const panelBox = unionBox(onBox, onVisible);
  const panelLeft = panelBox.x - onBox.x;
  const panelTop = panelBox.y - onBox.y;
  const panelExpanded = Math.abs(panelLeft) > 1e-6 || Math.abs(panelTop) > 1e-6
    || Math.abs(panelBox.w - onBox.w) > 1e-6 || Math.abs(panelBox.h - onBox.h) > 1e-6;
  for (const dyn of onVisible.filter((item) => item.role === 'dyn')) {
    const dynId = subDomId(panelId, dyn);
    ctx.dynDomIds.push(dynId);
    ctx.dynTargetMap.set(dyn.id, dynId);
    ctx.dynTargetMap.set('I' + dropmenuNode.id + ';' + dyn.id, dynId);
  }
  const offPaint = nodePaint(off.root, host.fixUnit);
  const onPaint = nodePaint(on.root, host.fixUnit);
  const offRootPaint = renderRootPaint({ root: off.root, ctx, paint: offPaint, index: offIndex });
  const offRender = offPaint.imageNeeded
    ? { html: offRootPaint.html, rules: [], optionActions: [] }
    : renderSubtree({ root: off.root, nodes: off.nodes, containerId: toggleId, originBox: offBox,
        ctx, ownerNode: dropmenuNode, variantRootId: off.variant.id });
  if (offPaint.imageNeeded) {
    offRender.html += offIndex.allVisible()
      .filter((item) => item.type === 'TEXT' || item.role === 'copy').map((item) => {
        const tbox = boxOf(item);
        if (!tbox) return '';
        const tid = subDomId(toggleId, item);
        offRender.rules.push(rectRule(tag, tid, tbox, offBox, host.fixUnit, textStyle(item, host.fixUnit, fontFamily, lang)));
        return `<span class="copy foreign-injected" id="${tid}" data-foreign-text-node="${esc(item.id)}">${esc(applySemanticCopyPreparation(translate(item), { lang, supportedChars: new Set() }))}</span>`;
      }).join('');
  }
  const onRootPaint = renderRootPaint({ root: on.root, ctx, paint: onPaint, index: onIndex });
  const onRender = onPaint.imageNeeded
    ? { html: onRootPaint.html + onIndex.allVisible()
        .filter((item) => item.type === 'TEXT' || item.role === 'copy').map((item) => {
          const tbox = boxOf(item);
          if (!tbox) return '';
          const tid = subDomId(panelId, item);
          rules.push(rectRule(tag, tid, tbox, panelBox, host.fixUnit, textStyle(item, host.fixUnit, fontFamily, lang)));
          return `<span class="copy foreign-injected" id="${tid}" data-foreign-text-node="${esc(item.id)}">${esc(applySemanticCopyPreparation(translate(item), { lang, supportedChars: new Set() }))}</span>`;
        }).join(''), rules: [], optionActions: [] }
    : renderSubtree({ root: on.root, nodes: on.nodes, containerId: panelId, originBox: panelBox,
        ctx, ownerNode: dropmenuNode, variantRootId: on.variant.id, interactiveControls: true });
  const optionActions = onRender.optionActions;
  ctx.actions[toggleId] = { type: 'toggle-menu', targets: [panelId] };
  const menuWidth = cssLen(panelBox.w, host.fixUnit);
  const menuHeight = cssLen(panelBox.h, host.fixUnit);
  const nodeRules = [];
  nodeRules.push(`html[lang="${tag}"] #${domId}{position:absolute;left:${cssLen(box.x - host.hostBox.x, host.fixUnit)};top:${cssLen(box.y - host.hostBox.y, host.fixUnit)};width:${cssLen(box.w, host.fixUnit)};height:${cssLen(box.h, host.fixUnit)};margin:0;box-sizing:border-box;--menu-width:${menuWidth};--menu-height:${menuHeight};z-index:20;pointer-events:auto}`);
  nodeRules.push(`html[lang="${tag}"] #${domId}:is(:has(.menu-panel:not([hidden])),:has([data-menu]:not([hidden])),.has-open-menu){z-index:45}`);
  nodeRules.push(`html[lang="${tag}"] #${domId}>.menu-toggle{position:relative;width:100%;height:${cssLen(offBox.h, host.fixUnit)};min-height:0;padding:0;border:0;background:none;overflow:visible;${offPaint.css}}`);
  nodeRules.push(`html[lang="${tag}"] #${domId}>.menu-toggle>.foreign-art-fill{position:absolute;left:0;top:0;width:100%;height:100%;pointer-events:none}`);
  const panelCss = [];
  if (Math.abs(panelLeft) > 1e-6) panelCss.push(`left:${cssLen(panelLeft, host.fixUnit)}`);
  if (Math.abs(panelTop) > 1e-6) {
    panelCss.push(`--menu-top-shift:${cssLen(panelTop, host.fixUnit)}`);
    panelCss.push(`top:var(--menu-offset,${cssLen(panelTop, host.fixUnit)})`);
  }
  if (!panelExpanded && onRootPaint.css) panelCss.push(onRootPaint.css);
  if (panelCss.length) nodeRules.push(`html[lang="${tag}"] #${panelId}{${panelCss.join(';')}}`);
  const panelRootArt = panelExpanded && onRootPaint.css
    ? '<div class="foreign-art-fill" aria-hidden="true"></div>' : '';
  if (panelExpanded) {
    const fillCss = `position:absolute;left:${cssLen(onBox.x - panelBox.x, host.fixUnit)};top:${cssLen(onBox.y - panelBox.y, host.fixUnit)};width:${cssLen(onBox.w, host.fixUnit)};height:${cssLen(onBox.h, host.fixUnit)};pointer-events:none${onRootPaint.css ? ';' + onRootPaint.css : ''}`;
    nodeRules.push(`html[lang="${tag}"] #${panelId}>.foreign-art-fill{${fillCss}}`);
  } else {
    nodeRules.push(`html[lang="${tag}"] #${panelId}>.foreign-art-fill{position:absolute;left:0;top:0;width:100%;height:100%;pointer-events:none}`);
  }
  rules.push(...offRender.rules, ...onRender.rules);
  const html = `<div class="module ${domId}" id="${domId}" data-role="dropmenu" data-foreign-lang-node="${esc(attrNodeId)}" data-foreign-langs="${esc(langs.join(','))}" data-lang-variant-node="${esc(attrNodeId)}" data-lang-variant-lang="${esc(lang)}">`
    + `<button class="menu-toggle" type="button" data-action id="${toggleId}" aria-expanded="false" aria-controls="${panelId}" aria-label="${esc(label || name || 'menu')}">${offRender.html}</button>`
    + `<div class="menu-panel" data-overlay data-menu data-dismiss-outside hidden inert tabindex="-1" id="${panelId}">${panelRootArt}${onRender.html}</div>`
    + `</div>`;
  rules.push(...nodeRules);
  return { ok: true, html, optionActions };
}

export function planForeignNodes({
  end, lang, baseLanguage, languages, inventory, meta, obligations, translations,
  fileKey, fontFamily, tag,
}) {
  const all = allNodesOf(inventory);
  const byId = new Map(all.map((node) => [node.id, node]));
  const top = topLevelForeignNodes({ inventory, baseLanguage });
  const variantDropmenus = variantForeignDropmenus({ inventory, baseLanguage });
  const catalog = top.map((node) => ({ end, nodeId: node.id, scope: node.scope ?? 'page', role: node.role,
    name: node.name ?? '', langs: [...node.langs], domId: foreignNodeDomId(end, node),
    screenDomId: screenDomIdOf({ node, meta, end, inventory }) }));
  for (const entry of variantDropmenus) {
    catalog.push({ end, nodeId: entry.syntheticId, scope: 'page', role: 'dropmenu', name: entry.name,
      langs: [...entry.langs],
      domId: foreignNodeDomId(end, { scope: 'page', role: 'dropmenu', id: entry.syntheticId }),
      screenDomId: screenDomIdOf({ node: entry.pageInstance, meta, end, inventory }) });
  }
  const targets = top.filter((node) => node.langs.includes(lang));
  const records = [];
  const exportPlans = [];
  const images = [];
  const actions = {};
  const links = {};
  const languageUrls = {};
  const fragments = [];
  const rules = [];
  const translate = translationResolver({ translations, end, lang });
  const scopeLanguages = languages ?? [];
  const obligationIndex = obligationIndexOf(obligations, end, inventory);

  for (const node of targets) {
    const host = computeHost({ node, meta, end, baseLanguage, inventory });
    const domId = foreignNodeDomId(end, node);
    const screenDomId = screenDomIdOf({ node, meta, end, inventory });
    if (!host) {
      records.push({ end, nodeId: node.id, role: node.role, name: node.name ?? '', langs: [...node.langs],
        domId, screenDomId, hostDomId: null, inserted: false, reason: 'host-missing' });
      continue;
    }
    const box = boxOf(node);
    const ctx = {
      end, lang, tag, baseLanguage, fixUnit: host.fixUnit, fileKey, fontFamily, translate,
      obligations: obligationIndex, scopeLanguages, meta, inventory, byId,
      exportPlans, images, actions, links, languageUrls, dynDomIds: [], dynTargetMap: new Map(),
    };
    let html = '';
    let optionActions = [];
    if (node.role === 'dropmenu') {
      const rendered = renderDropmenu({ dropmenuNode: node, attrNodeId: node.id, name: node.name ?? '',
        langs: node.langs, label: node.label, box, host, domId, ctx, rules });
      if (!rendered.ok) {
        records.push({ end, nodeId: node.id, role: node.role, name: node.name ?? '', langs: [...node.langs],
          domId, screenDomId, hostDomId: host.hostDomId, inserted: false, reason: rendered.reason });
        continue;
      }
      html = rendered.html;
      optionActions = rendered.optionActions;
    } else {
      const paint = nodePaint(node, host.fixUnit);
      const pool = all.filter((item) => item.id === node.id
        || (item.scope === node.scope && (item.ancestorIds ?? []).includes(node.id)));
      let render;
      let rootPaintCss = paint.css;
      if (paint.imageNeeded) {
        const rootIndex = indexPool(node, pool, lang);
        const excludeIds = rootIndex.excludedExportIds(node.id);
        const image = createImagePlan(node, ctx, excludeIds.length ? excludeIds : null);
        rootPaintCss = '';
        const inner = (image ? `<img class="foreign-art foreign-art-fill" alt="" src="${image.token}">` : '')
          + rootIndex.allVisible().filter((item) => item.type === 'TEXT' || item.role === 'copy')
            .map((item) => {
              const tbox = boxOf(item);
              if (!tbox) return '';
              const tid = subDomId(domId, item);
              rules.push(rectRule(tag, tid, tbox, box, host.fixUnit, textStyle(item, host.fixUnit, fontFamily, lang)));
              return `<span class="copy foreign-injected" id="${tid}" data-foreign-text-node="${esc(item.id)}">${esc(applySemanticCopyPreparation(translate(item), { lang, supportedChars: new Set() }))}</span>`;
            }).join('');
        render = { html: inner, rules: [], optionActions: [] };
      } else {
        render = renderSubtree({ root: node, nodes: pool, containerId: domId, originBox: box,
          ctx, ownerNode: node, variantRootId: null, interactiveControls: false });
      }
      optionActions = render.optionActions;
      rules.push(...render.rules);
      const fillRule = `html[lang="${tag}"] #${domId}>.foreign-art-fill{position:absolute;left:0;top:0;width:100%;height:100%;pointer-events:none}`;
      if (node.role === 'btn' || node.role === 'hot') {
        const action = pageNodeAction(node, obligationIndex);
        const wired = wireAction(action, domId, ctx);
        if (wired) optionActions.push({ domId, nodeId: node.id, actionType: wired.type,
          expectedTarget: wired.expectedTarget ?? null, language: wired.language ?? null,
          label: wired.label ?? null, targets: wired.targets ?? [] });
        const style = ['display:block;padding:0;border:0;background:none;font:inherit;color:inherit;text-align:left;cursor:pointer;overflow:visible;', rootPaintCss];
        rules.push(rectRule(tag, domId, box, host.hostBox, host.fixUnit, style.filter(Boolean).join('') + ';z-index:20;'));
        rules.push(fillRule);
        html = `<button type="button" class="module foreign-injected foreign-interactive ${domId}" id="${domId}" data-role="${node.role}" data-foreign-lang-node="${esc(node.id)}" data-foreign-langs="${esc(node.langs.join(','))}" data-lang-variant-node="${esc(node.id)}" data-lang-variant-lang="${esc(lang)}"${wired ? ' data-action' : ''}>${render.html}</button>`;
      } else {
        rules.push(rectRule(tag, domId, box, host.hostBox, host.fixUnit, rootPaintCss + ';z-index:20;'));
        rules.push(fillRule);
        html = `<div class="module foreign-injected ${domId}" id="${domId}" data-role="${node.role}" data-foreign-lang-node="${esc(node.id)}" data-foreign-langs="${esc(node.langs.join(','))}" data-lang-variant-node="${esc(node.id)}" data-lang-variant-lang="${esc(lang)}">${render.html}</div>`;
      }
    }
    fragments.push({ html, hostDomId: host.hostDomId, hostIsScreen: host.hostIsScreen });
    records.push({ end, nodeId: node.id, role: node.role, name: node.name ?? '', langs: [...node.langs],
      domId, screenDomId, hostDomId: host.hostDomId, inserted: true,
      ...(node.role === 'dropmenu' ? { toggleDomId: domId + '-toggle', panelDomId: domId + '-expanded' } : {}),
      options: optionActions });
  }

  for (const entry of variantDropmenus) {
    if (!entry.langs.includes(lang)) continue;
    const domId = foreignNodeDomId(end, { scope: 'page', role: 'dropmenu', id: entry.syntheticId });
    const screenDomId = screenDomIdOf({ node: entry.pageInstance, meta, end, inventory });
    const pair = entry.byLang.get(lang);
    const traces = (meta.nodes ?? []).filter((row) => row.end === end);
    const trace = traces.find((row) => row.nodeId === entry.pageInstance.id && row.domId);
    if (!trace || !pair?.variantRoot || !pair?.dropmenuNode) {
      records.push({ end, nodeId: entry.syntheticId, role: 'dropmenu', name: entry.name, langs: [...entry.langs],
        domId, screenDomId, hostDomId: trace?.domId ?? null, inserted: false, reason: 'host-missing' });
      continue;
    }
    const instBox = boxOf(entry.pageInstance);
    const vRootBox = boxOf(pair.variantRoot);
    const dmBox = boxOf(pair.dropmenuNode);
    if (!instBox || !vRootBox || !dmBox) {
      records.push({ end, nodeId: entry.syntheticId, role: 'dropmenu', name: entry.name, langs: [...entry.langs],
        domId, screenDomId, hostDomId: trace.domId, inserted: false, reason: 'dropmenu-box-missing' });
      continue;
    }
    const fixUnit = entry.pageInstance.role === 'fix'
      || (entry.pageInstance.ancestorIds ?? []).some((id) => byId.get(id)?.role === 'fix'
        || traces.some((row) => row.nodeId === id && row.role === 'fix'));
    const scaleX = instBox.w > 0 && vRootBox.w > 0 ? instBox.w / vRootBox.w : 1;
    const scaleY = instBox.h > 0 && vRootBox.h > 0 ? instBox.h / vRootBox.h : 1;
    const relBox = {
      x: (dmBox.x - vRootBox.x) * scaleX,
      y: (dmBox.y - vRootBox.y) * scaleY,
      w: dmBox.w * scaleX,
      h: dmBox.h * scaleY,
    };
    const host = {
      hostDomId: trace.domId, hostIsScreen: false,
      hostBox: { x: 0, y: 0, w: instBox.w, h: instBox.h },
      fixUnit, hostRole: trace.role,
    };
    const ctx = {
      end, lang, tag, baseLanguage, fixUnit: host.fixUnit, fileKey, fontFamily, translate,
      obligations: obligationIndex, scopeLanguages, meta, inventory, byId,
      exportPlans, images, actions, links, languageUrls, dynDomIds: [], dynTargetMap: new Map(),
    };
    const rendered = renderDropmenu({ dropmenuNode: pair.dropmenuNode, attrNodeId: entry.syntheticId,
      name: entry.name, langs: entry.langs, label: pair.dropmenuNode.label ?? pair.dropmenuNode.name,
      box: relBox, host, domId, ctx, rules });
    if (!rendered.ok) {
      records.push({ end, nodeId: entry.syntheticId, role: 'dropmenu', name: entry.name, langs: [...entry.langs],
        domId, screenDomId, hostDomId: host.hostDomId, inserted: false, reason: rendered.reason });
      continue;
    }
    fragments.push({ html: rendered.html, hostDomId: host.hostDomId, hostIsScreen: false });
    records.push({ end, nodeId: entry.syntheticId, role: 'dropmenu', name: entry.name, langs: [...entry.langs],
      domId, screenDomId, hostDomId: host.hostDomId, inserted: true,
      toggleDomId: domId + '-toggle', panelDomId: domId + '-expanded', options: rendered.optionActions });
  }

  return {
    fragments,
    rules,
    actions,
    links,
    languageUrls,
    exportPlans,
    images,
    records,
    catalog,
  };
}

function insertFragment(html, fragment) {
  const needle = 'id="' + fragment.hostDomId + '"';
  const index = html.indexOf(needle);
  if (index < 0) return { html, inserted: false };
  if (fragment.hostIsScreen) {
    const scriptStart = html.indexOf('>', index);
    if (scriptStart < 0) return { html, inserted: false };
    const closeSection = html.indexOf('</section>', scriptStart);
    const scopeEnd = closeSection > 0 ? closeSection : html.length;
    const marker = '<div class="screen-content">';
    const contentAt = html.indexOf(marker, scriptStart);
    if (contentAt >= 0 && contentAt < scopeEnd) {
      const at = contentAt + marker.length;
      return { html: html.slice(0, at) + fragment.html + html.slice(at), inserted: true };
    }
  }
  const openEnd = html.indexOf('>', index);
  if (openEnd < 0 || html[openEnd - 1] === '/') return { html, inserted: false };
  return { html: html.slice(0, openEnd + 1) + fragment.html + html.slice(openEnd + 1), inserted: true };
}

export function foreignAssetKey(end, nodeId, exportVariantKey = '') {
  return end + '\0' + nodeId + '\0' + (exportVariantKey ?? '');
}

export function foreignAssetPathMap(exports, baseAssets) {
  const map = new Map();
  for (const asset of [...(baseAssets?.assets ?? []), ...(exports ?? [])]) {
    if (!asset) continue;
    map.set(foreignAssetKey(asset.end, asset.nodeId, asset.exportVariantKey), asset.path);
  }
  return map;
}

export function attachForeignNodesToHtml({ html, plans, assetPaths }) {
  let next = html;
  const records = [];
  for (const plan of plans) {
    if (!plan) continue;
    for (const image of plan.images ?? []) {
      const path = assetPaths.get(foreignAssetKey(image.plan.end, image.plan.nodeId, image.plan.exportVariantKey));
      if (path) image.path = path;
    }
    for (const fragment of plan.fragments ?? []) {
      let fragmentHtml = fragment.html;
      for (const image of plan.images ?? []) fragmentHtml = fragmentHtml.split(image.token).join(image.path);
      const placed = insertFragment(next, { ...fragment, html: fragmentHtml });
      next = placed.html;
      if (!placed.inserted) records.push({ kind: 'foreign-host-missing', hostDomId: fragment.hostDomId });
    }
    records.push(...(plan.records ?? []));
    plan.images = [];
  }
  return { html: next, records };
}

export function mergeForeignConfig(config, plans) {
  const merged = { ...config };
  merged.actions = { ...(config.actions ?? {}) };
  merged.links = { ...(config.links ?? {}) };
  merged.languageUrls = { ...(config.languageUrls ?? {}) };
  for (const plan of plans) {
    for (const [id, action] of Object.entries(plan.actions ?? {})) merged.actions[id] = action;
    Object.assign(merged.links, plan.links ?? {});
    Object.assign(merged.languageUrls, plan.languageUrls ?? {});
  }
  return merged;
}

export function serializeConfig(config) {
  return 'window.OnePageConfig = JSON.parse(' + JSON.stringify(JSON.stringify(config)) + ');\n';
}

function obligationsOf(b3) {
  if (!b3) return [];
  if (Array.isArray(b3)) return b3;
  if (Array.isArray(b3.obligations)) return b3.obligations;
  const bytes = b3.payloads?.get?.(PACK_FILES.obligations);
  if (bytes) return JSON.parse(Buffer.isBuffer(bytes) ? bytes.toString('utf8') : String(bytes)).obligations ?? [];
  return [];
}

function actionMatchesObligation(row, record, option, config, lang) {
  const contract = row.contract ?? {};
  const action = option ? config?.actions?.[option.domId] : null;
  if (row.kind === 'language-action') {
    if (!action || action.type !== 'open-link') return '语言行缺少 open-link 动作';
    if (action.key !== contract.key) return '语言行动作键与义务合同不符';
    if (contract.url != null) {
      if (config.links?.[contract.key] !== contract.url) return '语言行链接地址与义务合同不符';
    } else if (!(Object.hasOwn(config.links ?? {}, contract.key)
      && (config.links[contract.key] === null || config.languageUrls?.[contract.key] === contract.language + '.html'))) {
      return '语言行缺显式链接占位或语种页地址';
    }
    return null;
  }
  if (row.kind === 'external-link') {
    if (!action || action.type !== 'open-link' || action.key !== contract.key) return '外链动作与义务合同不符';
    if (contract.url != null && config.links?.[contract.key] !== contract.url) return '外链地址与义务合同不符';
    if (contract.url == null && !Object.hasOwn(config.links ?? {}, contract.key)) return '外链缺链接占位';
    return null;
  }
  if (row.kind === 'logical-state') {
    if (!record.toggleDomId || !record.panelDomId) return 'dropmenu 缺开合结构';
    const toggle = config?.actions?.[record.toggleDomId];
    if (!toggle || toggle.type !== 'toggle-menu' || !toggle.targets?.includes(record.panelDomId)) return 'dropmenu 开合动作缺失或不符';
    return null;
  }
  if (row.kind === 'variant-action') {
    if (!option) return '变体动作缺注入控件';
    if (!action) return '变体动作未写入配置';
    const expected = contract.action;
    if (!expected) return null;
    if (expected.type === 'open-link') {
      if (action.type !== 'open-link' || action.key !== expected.key) return '变体 open-link 动作与合同不符';
      if (expected.url != null && config.links?.[expected.key] !== expected.url) return '变体外链地址与合同不符';
      return null;
    }
    if (expected.type === 'menu-select') {
      if (action.type !== 'menu-select') return '普通值选项应接线 menu-select';
      const value = expected.value ?? expected.label ?? null;
      if (value != null && action.value !== value) return 'menu-select 值与合同不符';
      if (!Array.isArray(action.targets) || !action.targets.length) return 'menu-select 缺 dyn 目标';
      return null;
    }
    if (action.type !== expected.type) return '变体动作类型与合同不符';
    return null;
  }
  return null;
}

export function auditForeignObligations({ b3, lang, foreignNodes, config, meta, browserFacts = [] }) {
  const baseLanguage = meta.baseLanguage;
  const rows = obligationsOf(b3).filter((row) => Array.isArray(row.evidence?.effectiveLangs)
    && row.evidence.effectiveLangs.length && !row.evidence.effectiveLangs.includes(baseLanguage)
    && row.evidence.effectiveLangs.includes(lang));
  const results = [];
  for (const row of rows) {
    const subject = row.subject ?? {};
    const subjectLeaf = String(subject.id ?? '').split(';').at(-1);
    const ownerId = row.evidence?.owner?.id ?? row.evidence?.dropmenu?.id
      ?? (String(subject.id ?? '').startsWith('I') ? String(subject.id).slice(1).split(';')[0] : null);
    const candidates = foreignNodes.filter((record) => record.end === row.end);
    const outer = candidates.find((record) => record.nodeId === ownerId)
      ?? candidates.find((record) => record.nodeId === subject.id)
      ?? candidates.find((record) => (record.options ?? []).some((option) => option.nodeId === subject.id || option.nodeId === subjectLeaf));
    if (!outer || outer.inserted === false) {
      results.push({ id: row.id, kind: row.kind, status: 'fail', reason: '义务主体未注入当前语种页' });
      continue;
    }
    const option = (outer.options ?? []).find((item) => item.nodeId === subject.id || item.nodeId === subjectLeaf)
      ?? (row.kind === 'logical-state' ? null : (outer.options ?? []).find((item) => item.domId === row.contract?.key || item.nodeId === subjectLeaf));
    const mismatch = actionMatchesObligation(row, outer, option, config, lang);
    if (mismatch) {
      results.push({ id: row.id, kind: row.kind, status: 'fail', reason: mismatch });
      continue;
    }
    const browserPass = browserFacts.some((fact) => fact.lang === lang && fact.nodeId === outer.nodeId && fact.status === 'pass'
      && (!option || (Array.isArray(fact.options) && fact.options.includes(option.nodeId))));
    if (!browserPass) {
      results.push({ id: row.id, kind: row.kind, status: 'fail', reason: '缺真浏览器验收通过记录' });
      continue;
    }
    results.push({ id: row.id, kind: row.kind, status: 'pass' });
  }
  const failed = results.filter((row) => row.status !== 'pass');
  if (failed.length) throw new Error('E 外语专属义务核验失败：' + failed.map((row) => row.id + '（' + row.reason + '）').join('；'));
  return results;
}

export async function verifyLocaleForeignNodes(browser, root, locale) {
  const catalog = locale.foreignNodeCatalog ?? [];
  if (!catalog.length) return [];
  const server = createSafeStaticServer(root);
  const origin = await server.listen();
  const checked = [];
  try {
    for (const end of [...new Set(catalog.map((entry) => entry.end))].sort()) {
      const viewport = end === 'pc' ? { width: 1280, height: 720 } : { width: 375, height: 715 };
      const context = await browser.newContext({ viewport, reducedMotion: 'reduce', serviceWorkers: 'block' });
      try {
        await context.route('**/*', (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
        const page = await context.newPage();
        page.setDefaultTimeout(5000);
        await page.goto(origin + '/' + locale.lang + '.html');
        await page.evaluate(() => document.fonts.ready.then(() => undefined));
        const recordsByDom = new Map();
        for (const record of locale.foreignNodeRecords ?? []) {
          if (record.end === end) recordsByDom.set(record.domId, record);
        }
        const entries = catalog.filter((item) => item.end === end);
        const groups = new Map();
        for (const entry of entries) {
          const key = entry.screenDomId ?? '__first__';
          if (!groups.has(key)) groups.set(key, []);
          groups.get(key).push(entry);
        }
        const activateScreen = async (screenDomId) => {
          if (!screenDomId) return;
          const isCurrent = () => page.evaluate((id) => {
            const el = document.getElementById(id);
            return Boolean(el?.classList.contains('is-current') && !el.hidden && !el.inert && el.getClientRects().length);
          }, screenDomId);
          if (await isCurrent()) return;
          const screenCount = await page.locator('[data-device="' + end + '"] [data-screen]').count();
          const maxAttempts = Math.max(screenCount + 2, 4);
          for (let attempt = 0; attempt < maxAttempts; attempt++) {
            await page.keyboard.press('PageDown');
            await page.waitForTimeout(120);
            if (await isCurrent()) return;
          }
          throw new Error('无法切换到外语节点所属屏：' + screenDomId);
        };
        for (const [screenDomId, group] of groups) {
          await activateScreen(screenDomId === '__first__' ? null : screenDomId);
          for (const entry of group) {
            const present = entry.langs.includes(locale.lang);
            const exists = await page.evaluate((id) => Boolean(document.getElementById(id)), entry.domId);
            if (!present) {
              if (exists) throw new Error('外语专属节点不应出现在未命中语种页：' + entry.domId + ' / ' + locale.lang);
              continue;
            }
            if (!exists) throw new Error('外语专属节点缺失：' + entry.domId + ' / ' + locale.lang);
            const visibleNow = await page.locator('#' + entry.domId).evaluate((el) => {
              const box = el.getBoundingClientRect();
              return !el.closest('[hidden],[inert]') && box.width > 0 && box.height > 0 && el.getClientRects().length > 0;
            });
            if (!visibleNow) throw new Error('外语专属节点不可见：' + entry.domId + ' / ' + locale.lang);
            const broken = await page.locator('#' + entry.domId).evaluate(async (el) => {
              const imgs = [...el.querySelectorAll('img')];
              await Promise.all(imgs.map((img) => img.complete ? null : new Promise((resolve) => {
                img.addEventListener('load', resolve, { once: true });
                img.addEventListener('error', resolve, { once: true });
                setTimeout(resolve, 3000);
              })));
              return imgs.filter((img) => !(img.complete && img.naturalWidth > 0)).map((img) => img.getAttribute('src'));
            });
            if (broken.length) throw new Error('外语专属节点存在断图：' + entry.domId + ' / ' + broken.join(','));
            const record = recordsByDom.get(entry.domId) ?? entry;
            const optionNodeIds = [];
            if (entry.role === 'dropmenu') {
              const toggleId = record.toggleDomId ?? (entry.domId + '-toggle');
              const panelId = record.panelDomId ?? (entry.domId + '-expanded');
              const initial = await page.evaluate(({ toggleId, panelId }) => {
                const toggle = document.getElementById(toggleId);
                const panel = document.getElementById(panelId);
                return { expanded: toggle?.getAttribute('aria-expanded'), hidden: panel?.hidden, inert: panel?.inert };
              }, { toggleId, panelId });
              if (initial.expanded !== 'false' || initial.hidden !== true || initial.inert !== true) {
                throw new Error('dropmenu 初始态错误：' + entry.domId + ' ' + JSON.stringify(initial));
              }
              await page.locator('#' + toggleId).click();
              const opened = await page.evaluate(({ toggleId, panelId }) => {
                const toggle = document.getElementById(toggleId);
                const panel = document.getElementById(panelId);
                return { expanded: toggle?.getAttribute('aria-expanded'), hidden: panel?.hidden,
                  inert: panel?.inert, visible: Boolean(panel && panel.getClientRects().length > 0) };
              }, { toggleId, panelId });
              if (opened.expanded !== 'true' || opened.hidden || opened.inert || !opened.visible) {
                throw new Error('dropmenu 展开态错误：' + entry.domId + ' ' + JSON.stringify(opened));
              }
              const panelBroken = await page.locator('#' + panelId).evaluate(async (el) => {
                const imgs = [...el.querySelectorAll('img')];
                await Promise.all(imgs.map((img) => img.complete ? null : new Promise((resolve) => {
                  img.addEventListener('load', resolve, { once: true });
                  img.addEventListener('error', resolve, { once: true });
                  setTimeout(resolve, 3000);
                })));
                return imgs.filter((img) => !(img.complete && img.naturalWidth > 0)).map((img) => img.getAttribute('src'));
              });
              if (panelBroken.length) throw new Error('dropmenu 展开态断图：' + entry.domId + ' / ' + panelBroken.join(','));
              const allOptions = (record.options ?? []).filter((item) => item.actionType);
              if (!allOptions.length) throw new Error('dropmenu 缺少可点选项：' + entry.domId);
              await page.evaluate(() => {
                window.__foreignOpened = [];
                window.open = (...args) => { window.__foreignOpened.push(String(args[0])); return null; };
              });
              let selectedId = null;
              for (const [index, chosen] of allOptions.entries()) {
                if (index > 0) {
                  await page.locator('#' + toggleId).click();
                  await page.waitForTimeout(30);
                } else {
                  // 首项沿用上面已展开的面板
                }
                const optionVisible = await page.locator('#' + chosen.domId).evaluate((el) =>
                  el.getClientRects().length > 0 && !el.closest('[hidden],[inert]'));
                if (!optionVisible) throw new Error('dropmenu 选项不可见：' + chosen.domId);
                await page.evaluate(() => { window.__foreignOpened = []; });
                const beforeDyn = chosen.actionType === 'menu-select' && chosen.targets?.length
                  ? await page.evaluate((ids) => ids.map((id) => document.getElementById(id)?.textContent ?? null), chosen.targets)
                  : null;
                await page.locator('#' + chosen.domId).click();
                await page.waitForTimeout(80);
                optionNodeIds.push(chosen.nodeId);
                const after = await page.evaluate(({ toggleId, panelId, targets }) => ({
                  expanded: document.getElementById(toggleId)?.getAttribute('aria-expanded'),
                  hidden: document.getElementById(panelId)?.hidden,
                  opened: window.__foreignOpened ?? [],
                  dyn: targets.map((id) => document.getElementById(id)?.textContent ?? null),
                }), { toggleId, panelId, targets: chosen.targets ?? [] });
                if (after.expanded !== 'false' || after.hidden !== true) {
                  throw new Error('dropmenu 选项点击后未收起回 off：' + entry.domId + ' ' + JSON.stringify(after));
                }
                if (chosen.actionType === 'open-link') {
                  const expected = chosen.expectedTarget;
                  if (expected) {
                    if (!after.opened.length) throw new Error('dropmenu 选项点击未触发跳转/动作：' + chosen.domId);
                    if (!after.opened.some((url) => url === expected || url.endsWith('/' + expected) || url.includes(expected))) {
                      throw new Error('dropmenu 选项跳转目标不符：期望 ' + expected + ' 实际 ' + after.opened.join(','));
                    }
                  } else if (after.opened.length) {
                    throw new Error('dropmenu 无目标选项点击不应触发跳转：' + chosen.domId + ' 实际 ' + after.opened.join(','));
                  }
                } else if (chosen.actionType === 'menu-select' && chosen.label != null) {
                  if (!after.dyn.length || after.dyn.some((text) => text !== chosen.label)) {
                    throw new Error('dropmenu 普通值选项未更新 dyn 文案：' + entry.domId + ' ' + JSON.stringify({ beforeDyn, after: after.dyn }));
                  }
                }
                selectedId = chosen.domId;
              }
              await page.locator('#' + toggleId).click();
              await page.waitForTimeout(30);
              await page.locator('body').click({ position: { x: 2, y: 2 } });
              await page.waitForTimeout(80);
              const closed = await page.evaluate(({ toggleId, panelId }) => ({
                expanded: document.getElementById(toggleId)?.getAttribute('aria-expanded'),
                hidden: document.getElementById(panelId)?.hidden,
              }), { toggleId, panelId });
              if (closed.expanded !== 'false' || closed.hidden !== true) {
                throw new Error('dropmenu 点外部未收起回 off：' + entry.domId + ' ' + JSON.stringify(closed));
              }
              checked.push({ lang: locale.lang, end, nodeId: entry.nodeId, domId: entry.domId, role: entry.role,
                status: 'pass', options: optionNodeIds, selected: selectedId });
            } else {
              const buttonOptions = record.options ?? [];
              await page.evaluate(() => {
                window.__foreignOpened = [];
                window.open = (...args) => { window.__foreignOpened.push(String(args[0])); return null; };
              });
              for (const option of buttonOptions.filter((item) => item.actionType)) {
                await page.evaluate(() => { window.__foreignOpened = []; });
                await page.locator('#' + option.domId).click();
                await page.waitForTimeout(60);
                if (option.actionType === 'open-link') {
                  const opened = await page.evaluate(() => window.__foreignOpened ?? []);
                  const expected = option.expectedTarget;
                  if (expected) {
                    if (!opened.length) throw new Error('外语按钮 open-link 未触发跳转/动作：' + option.domId);
                    if (!opened.some((url) => url === expected || url.endsWith('/' + expected) || url.includes(expected))) {
                      throw new Error('外语按钮跳转目标不符：期望 ' + expected + ' 实际 ' + opened.join(','));
                    }
                  } else if (opened.length) {
                    throw new Error('外语按钮无目标 open-link 不应触发跳转：' + option.domId + ' 实际 ' + opened.join(','));
                  }
                } else if (option.actionType === 'open-modal' && option.expectedTarget) {
                  await page.locator('#' + option.expectedTarget).waitFor({ state: 'visible', timeout: 3000 });
                  await page.keyboard.press('Escape');
                  await page.waitForTimeout(60);
                }
                optionNodeIds.push(option.nodeId);
              }
              checked.push({ lang: locale.lang, end, nodeId: entry.nodeId, domId: entry.domId, role: entry.role,
                status: 'pass', options: optionNodeIds });
            }
          }
        }
      } finally {
        await context.close();
      }
    }
  } finally {
    await server.close();
  }
  return checked;
}
