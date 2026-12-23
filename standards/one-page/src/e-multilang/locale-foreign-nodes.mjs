// 外语专属节点（grp / btn / hot / dropmenu 挂 @lang 且不含基础语言）在 E 阶段的
// 端到端落地：C1 只读版本化导图计划、确定性 DOM/CSS、B3 义务动作接线、真实浏览器验收。
// 本模块不修改基础语言成品；所有生成只发生在命中语种的外语页。
import { createSafeStaticServer } from '../../../stop1-figma-pixel/tool/src/safe-server.mjs';
import { allNodesOf } from '../../../figma-naming/tool/src/inventory.mjs';
import { sha256Hex } from '../canonical.mjs';

const json = (value) => JSON.stringify(value, null, 2) + '\n';
const ROLE_SET = new Set(['dropmenu', 'grp', 'btn', 'hot']);
const SHAPE_TYPES = new Set(['RECTANGLE', 'VECTOR', 'ELLIPSE', 'LINE', 'STAR', 'POLYGON', 'BOOLEAN_OPERATION', 'IMAGE']);
const esc = (value) => String(value ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
const isForeign = (node, baseLanguage) => Array.isArray(node?.langs) && node.langs.length > 0 && !node.langs.includes(baseLanguage);
const visible = (node) => node && node.visible !== false && node.designVisible !== false
  && node.why !== 'invisible' && node.why !== 'ref';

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

export function foreignCatalog({ meta, inventories, baseLanguage }) {
  const catalog = [];
  for (const end of meta.ends ?? []) {
    const inventory = inventories[end];
    if (!inventory) continue;
    for (const node of topLevelForeignNodes({ inventory, baseLanguage })) {
      catalog.push({ end, nodeId: node.id, scope: node.scope ?? 'page', role: node.role, name: node.name ?? '',
        langs: [...node.langs], domId: foreignNodeDomId(end, node) });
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

function hasVisibleFill(node) {
  const fills = [...(node?.style?.fills ?? []), ...(Array.isArray(node?.fills) ? node.fills : [])];
  const strokes = [...(node?.style?.strokes ?? []), ...(Array.isArray(node?.strokes) ? node.strokes : [])];
  return fills.some((fill) => fill && fill.visible !== false && fill.opacity !== 0 && fill.color?.a !== 0)
    || strokes.some((stroke) => stroke && stroke.visible !== false && stroke.opacity !== 0 && stroke.color?.a !== 0);
}

function isVisualUnit(node) {
  if (!node || node.type === 'TEXT' || node.role === 'copy') return false;
  if (['img', 'bg', 'kv'].includes(node.role)) return true;
  if (SHAPE_TYPES.has(node.type)) return true;
  return hasVisibleFill(node);
}

function descendantsOf(nodeId, nodes) {
  return nodes.filter((node) => node.id !== nodeId && (node.ancestorIds ?? []).includes(nodeId));
}

function indexPool(root, nodes) {
  const pool = [root, ...descendantsOf(root.id, nodes).filter((node) => node.id !== root.id)];
  const byId = new Map(pool.map((node) => [node.id, node]));
  const byParent = new Map();
  for (const node of pool) {
    if (node.id === root.id) continue;
    const list = byParent.get(node.parentId) ?? [];
    list.push(node);
    byParent.set(node.parentId, list);
  }
  const ordered = (parentId) => (byParent.get(parentId) ?? []).filter(visible)
    .sort((a, b) => (a.orderKey ?? '').localeCompare(b.orderKey ?? '')
      || (a.pageBox?.y ?? a.box?.y ?? 0) - (b.pageBox?.y ?? b.box?.y ?? 0)
      || (a.pageBox?.x ?? a.box?.x ?? 0) - (b.pageBox?.x ?? b.box?.x ?? 0));
  return { pool, byId, ordered };
}

function cssLen(px, fixUnit) {
  if (!Number.isFinite(px)) return '0';
  return fixUnit ? 'calc(' + (px / 200).toFixed(6) + ' * var(--fix-unit))' : (px / 200).toFixed(6) + 'rem';
}

function boxOf(node) {
  return node?.pageBox ?? node?.box ?? null;
}

function rectRule(tag, domId, box, origin, fixUnit, extra = '') {
  const left = box.x - origin.x;
  const top = box.y - origin.y;
  return `html[lang="${tag}"] #${domId}{position:absolute;left:${cssLen(left, fixUnit)};top:${cssLen(top, fixUnit)};width:${cssLen(box.w, fixUnit)};height:${cssLen(box.h, fixUnit)};margin:0;box-sizing:border-box;${extra}}`;
}

function textStyle(node, fixUnit, fontFamily) {
  const parts = [];
  const text = node.text ?? {};
  if (Number.isFinite(text.fontSize)) parts.push('font-size:' + cssLen(text.fontSize, fixUnit));
  if (Number.isFinite(text.lineHeight)) parts.push('line-height:' + cssLen(text.lineHeight, fixUnit));
  else if (Number.isFinite(text.lineHeightPercent)) parts.push('line-height:' + (text.lineHeightPercent / 100).toFixed(4));
  if (text.align === 'CENTER') parts.push('text-align:center');
  else if (text.align === 'RIGHT') parts.push('text-align:right');
  if (typeof text.fontWeight === 'number') parts.push('font-weight:' + text.fontWeight);
  parts.push('white-space:pre-wrap;overflow-wrap:normal;word-break:normal;pointer-events:none');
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

function obligationIndexOf(obligations, end) {
  const rows = Array.isArray(obligations) ? obligations : (obligations?.obligations ?? []);
  const scoped = rows.filter((row) => row && row.end === end && row.status === 'determined');
  return {
    all: scoped,
    language: scoped.filter((row) => row.kind === 'language-action'),
    variant: scoped.filter((row) => row.kind === 'variant-action'),
    external: scoped.filter((row) => row.kind === 'external-link'),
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
  if (control.action) return control.action;
  return null;
}

function pageNodeAction(node, index) {
  const external = index.external.find((row) => row.subject?.id === node.id || (row.evidence?.instances ?? []).some((item) => item?.id === node.id));
  if (external?.contract) return { type: 'open-link', key: external.contract.key, url: external.contract.url ?? null };
  if (node.action) return node.action;
  return null;
}

function wireAction(action, domId, ctx, options = {}) {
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
    return { type: 'open-link', key, expectedTarget, language: action.language ?? null };
  }
  if (action.type === 'menu-select') {
    ctx.actions[domId] = { type: 'menu-select', value: action.value ?? null, targets: [] };
    return { type: 'menu-select', expectedTarget: null };
  }
  if (options.copyOnly) return null;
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
    plan.exportPolicy = { kind: node.role === 'btn' ? 'button-artwork' : 'image-with-separate-text', excludeTextIds };
  }
  const image = { token, plan, nodeId: node.id, path: token };
  ctx.exportPlans.push(plan);
  ctx.images.push(image);
  return image;
}

function renderSubtree({ root, nodes, containerId, originBox, ctx, ownerNode, variantRootId, interactiveControls = false }) {
  const index = indexPool(root, nodes);
  const translate = ctx.translate;
  const rules = [];
  const optionActions = [];
  const renderChildren = (parentId, parentDomId, origin, insideButton) => {
    let html = '';
    for (const node of index.ordered(parentId)) {
      const box = boxOf(node);
      if (!box) continue;
      const isText = node.type === 'TEXT' || node.role === 'copy';
      if (isText) {
        const id = subDomId(parentDomId, node);
        const text = translate(node);
        rules.push(rectRule(ctx.tag, id, box, origin, ctx.fixUnit, textStyle(node, ctx.fixUnit, ctx.fontFamily)));
        html += `<span class="copy foreign-injected" id="${id}" data-foreign-text-node="${esc(node.id)}">${esc(text)}</span>`;
        continue;
      }
      const visual = isVisualUnit(node);
      const children = descendantsOf(node.id, index.pool).filter((item) => (item.ancestorIds ?? []).includes(node.id));
      const direct = index.ordered(node.id);
      const textIds = children.filter((item) => (item.type === 'TEXT' || item.role === 'copy') && visible(item)).map((item) => item.id);
      if (node.role === 'btn' || node.role === 'hot') {
        const id = subDomId(parentDomId, node);
        const action = interactiveControls ? controlAction({ ownerNode, control: node, variantRoot: variantRootId ? { id: variantRootId } : null, index: ctx.obligations })
          : pageNodeAction(node, ctx.obligations);
        const wired = wireAction(action, id, ctx);
        if (wired) optionActions.push({ domId: id, nodeId: node.id, actionType: wired.type, expectedTarget: wired.expectedTarget ?? null, language: wired.language ?? null });
        let inner = '';
        let art = '';
        if (visual) {
          const exclude = hasVisibleFill(node) && textIds.length ? null : (textIds.length ? textIds : null);
          if (!exclude) {
            const image = createImagePlan(node, ctx, null);
            if (image) art = `<img class="foreign-art foreign-art-fill" alt="" src="${image.token}">`;
          } else if (!hasVisibleFill(node)) {
            const image = createImagePlan(node, ctx, exclude);
            if (image) art = `<img class="foreign-art foreign-art-fill" alt="" src="${image.token}">`;
          }
        }
        const childHtml = renderChildren(node.id, id, box, true);
        inner = art + childHtml;
        rules.push(rectRule(ctx.tag, id, box, origin, ctx.fixUnit,
          'display:block;padding:0;border:0;background:none;font:inherit;color:inherit;text-align:left;cursor:pointer;overflow:visible;'));
        rules.push(`html[lang="${ctx.tag}"] #${id}>.foreign-art-fill{position:absolute;left:0;top:0;width:100%;height:100%;pointer-events:none}`);
        html += `<button type="button" class="module foreign-injected foreign-interactive" id="${id}" data-foreign-row-node="${esc(node.id)}"${wired ? ' data-action' : ''}>${inner}</button>`;
        continue;
      }
      if (visual) {
        const id = subDomId(parentDomId, node);
        const exclude = textIds.length ? textIds : null;
        const canExclude = !exclude || !hasVisibleFill(node);
        if (!exclude || canExclude) {
          const image = createImagePlan(node, ctx, exclude);
          if (image) {
            rules.push(rectRule(ctx.tag, id, box, origin, ctx.fixUnit, 'pointer-events:none'));
            html += `<img class="foreign-art foreign-injected" id="${id}" alt="" src="${image.token}">`;
            if (textIds.length) {
              // 视觉底图排除了文字：文字仍按各自坐标单独输出（不走底图）。
              for (const textNode of children.filter((item) => (item.type === 'TEXT' || item.role === 'copy') && visible(item))) {
                const tbox = boxOf(textNode);
                if (!tbox) continue;
                const tid = subDomId(parentDomId, textNode);
                rules.push(rectRule(ctx.tag, tid, tbox, origin, ctx.fixUnit, textStyle(textNode, ctx.fixUnit, ctx.fontFamily)));
                html += `<span class="copy foreign-injected" id="${tid}" data-foreign-text-node="${esc(textNode.id)}">${esc(translate(textNode))}</span>`;
              }
              continue;
            }
            if (children.some((item) => !visible(item))) continue;
            if (!children.length) continue;
          }
        }
      }
      html += renderChildren(node.id, parentDomId, origin, insideButton);
    }
    return html;
  };
  const html = renderChildren(root.id, containerId, originBox, false);
  return { html, rules, optionActions };
}

function computeHost({ node, meta, end, baseLanguage, inventory }) {
  const all = allNodesOf(inventory);
  const byId = new Map(all.map((item) => [item.id, item]));
  const traces = (meta.nodes ?? []).filter((row) => row.end === end);
  let host = null;
  for (const id of [...(node.ancestorIds ?? [])].reverse()) {
    const ancestor = byId.get(id);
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

export function planForeignNodes({
  end, lang, baseLanguage, languages, inventory, meta, obligations, translations,
  fileKey, fontFamily, tag,
}) {
  const all = allNodesOf(inventory);
  const byId = new Map(all.map((node) => [node.id, node]));
  const top = topLevelForeignNodes({ inventory, baseLanguage });
  const catalog = top.map((node) => ({ end, nodeId: node.id, scope: node.scope ?? 'page', role: node.role,
    name: node.name ?? '', langs: [...node.langs], domId: foreignNodeDomId(end, node) }));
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
  const obligationIndex = obligationIndexOf(obligations, end);

  for (const node of targets) {
    const host = computeHost({ node, meta, end, baseLanguage, inventory });
    if (!host) {
      records.push({ end, nodeId: node.id, role: node.role, name: node.name ?? '', langs: [...node.langs],
        domId: foreignNodeDomId(end, node), hostDomId: null, inserted: false, reason: 'host-missing' });
      continue;
    }
    const domId = foreignNodeDomId(end, node);
    const box = boxOf(node);
    const ctx = {
      end, lang, tag, fixUnit: host.fixUnit, fileKey, fontFamily, translate,
      obligations: obligationIndex, scopeLanguages,
      exportPlans, images, actions, links, languageUrls,
    };
    let html = '';
    let nodeRules = [];
    let optionActions = [];
    if (node.role === 'dropmenu') {
      const variants = dropmenuVariants({ node, inventory });
      if (!variants) {
        records.push({ end, nodeId: node.id, role: node.role, name: node.name ?? '', langs: [...node.langs],
          domId, hostDomId: host.hostDomId, inserted: false, reason: 'dropmenu-variants-missing' });
        continue;
      }
      const off = variants.variants.get('off');
      const on = variants.variants.get('on');
      const offBox = boxOf(off.root) ?? offBoxFallback(off);
      const onBox = boxOf(on.root) ?? offBox;
      if (!offBox || !onBox) {
        records.push({ end, nodeId: node.id, role: node.role, name: node.name ?? '', langs: [...node.langs],
          domId, hostDomId: host.hostDomId, inserted: false, reason: 'dropmenu-box-missing' });
        continue;
      }
      const toggleId = domId + '-toggle';
      const panelId = domId + '-expanded';
      const offRender = renderSubtree({ root: off.root, nodes: off.nodes, containerId: toggleId, originBox: offBox,
        ctx, ownerNode: node, variantRootId: off.variant.id });
      const onRender = renderSubtree({ root: on.root, nodes: on.nodes, containerId: panelId, originBox: onBox,
        ctx, ownerNode: node, variantRootId: on.variant.id, interactiveControls: true });
      optionActions = onRender.optionActions;
      actions[toggleId] = { type: 'toggle-menu', targets: [panelId] };
      const menuWidth = cssLen(onBox.w, host.fixUnit);
      const menuHeight = cssLen(onBox.h, host.fixUnit);
      nodeRules.push(`html[lang="${tag}"] #${domId}{${`position:absolute;left:${cssLen(box.x - host.hostBox.x, host.fixUnit)};top:${cssLen(box.y - host.hostBox.y, host.fixUnit)};width:${cssLen(box.w, host.fixUnit)};height:${cssLen(box.h, host.fixUnit)};margin:0;box-sizing:border-box;--menu-width:${menuWidth};--menu-height:${menuHeight};z-index:20;pointer-events:auto`}}`);
      nodeRules.push(`html[lang="${tag}"] #${domId}>.menu-toggle{position:relative;width:100%;height:${cssLen(offBox.h, host.fixUnit)};min-height:0;padding:0;border:0;background:none;overflow:visible}`);
      rules.push(...offRender.rules, ...onRender.rules);
      html = `<div class="module ${domId}" id="${domId}" data-role="dropmenu" data-foreign-lang-node="${esc(node.id)}" data-foreign-langs="${esc(node.langs.join(','))}">`
        + `<button class="menu-toggle" type="button" data-action id="${toggleId}" aria-expanded="false" aria-controls="${panelId}" aria-label="${esc(node.label || node.name || 'menu')}">${offRender.html}</button>`
        + `<div class="menu-panel" data-overlay data-menu data-dismiss-outside hidden inert tabindex="-1" id="${panelId}">${onRender.html}</div>`
        + `</div>`;
      rules.push(...nodeRules);
    } else {
      const render = renderSubtree({ root: node, nodes: all.filter((item) => item.id === node.id
        || (item.scope === node.scope && (item.ancestorIds ?? []).includes(node.id))),
        containerId: domId, originBox: box, ctx, ownerNode: node, variantRootId: null, interactiveControls: false });
      optionActions = render.optionActions;
      nodeRules.push(rectRule(tag, domId, box, host.hostBox, host.fixUnit, 'z-index:20;'));
      rules.push(...render.rules, ...nodeRules);
      if (node.role === 'btn' || node.role === 'hot') {
        const action = pageNodeAction(node, obligationIndex);
        const wired = wireAction(action, domId, ctx);
        if (wired) optionActions.push({ domId, nodeId: node.id, actionType: wired.type, expectedTarget: wired.expectedTarget ?? null, language: wired.language ?? null });
        html = `<button type="button" class="module foreign-injected foreign-interactive ${domId}" id="${domId}" data-role="${node.role}" data-foreign-lang-node="${esc(node.id)}" data-foreign-langs="${esc(node.langs.join(','))}"${wired ? ' data-action' : ''}>${render.html}</button>`;
      } else {
        html = `<div class="module foreign-injected ${domId}" id="${domId}" data-role="${node.role}" data-foreign-lang-node="${esc(node.id)}" data-foreign-langs="${esc(node.langs.join(','))}">${render.html}</div>`;
      }
    }
    fragments.push({ html, hostDomId: host.hostDomId, hostIsScreen: host.hostIsScreen });
    records.push({ end, nodeId: node.id, role: node.role, name: node.name ?? '', langs: [...node.langs],
      domId, hostDomId: host.hostDomId, inserted: true,
      ...(node.role === 'dropmenu' ? { toggleDomId: domId + '-toggle', panelDomId: domId + '-expanded' } : {}),
      options: optionActions });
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

function offBoxFallback(variant) {
  const root = variant.nodes?.find((node) => node.id === variant.variant.id) ?? null;
  return boxOf(root);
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

export function foreignAssetPathMap(exports, baseAssets) {
  const map = new Map();
  for (const asset of [...(baseAssets?.assets ?? []), ...(exports ?? [])]) {
    if (!asset) continue;
    map.set(asset.end + '\0' + asset.nodeId, asset.path);
  }
  return map;
}

export function attachForeignNodesToHtml({ html, plans, assetPaths }) {
  let next = html;
  const records = [];
  const seen = new Set();
  for (const plan of plans) {
    if (!plan) continue;
    for (const image of plan.images ?? []) {
      const path = assetPaths.get(image.plan.end + '\0' + image.plan.nodeId);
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
    // 同一 plan 的 images 在 fragments 中共享 token；处理后清空防止二次替换。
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

/**
 * E 阶段真浏览器验收：命中语种页节点存在、可见、无断图、dropmenu 完整交互闭环；
 * 未命中语种页节点必须不存在。只对 locale.foreignNodeCatalog 非空时执行。
 */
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
        // 由 e-build 注入的验证记录在 locale.foreignNodeRecords（含 options）
        for (const record of locale.foreignNodeRecords ?? []) {
          if (record.end === end) recordsByDom.set(record.domId, record);
        }
        for (const entry of catalog.filter((item) => item.end === end)) {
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
            const option = (record.options ?? []).find((item) => item.actionType);
            if (!option) throw new Error('dropmenu 缺少可点选项：' + entry.domId);
            const optionVisible = await page.locator('#' + option.domId).evaluate((el) =>
              el.getClientRects().length > 0 && !el.closest('[hidden],[inert]'));
            if (!optionVisible) throw new Error('dropmenu 选项不可见：' + option.domId);
            await page.evaluate(() => {
              window.__foreignOpened = [];
              window.open = (...args) => { window.__foreignOpened.push(String(args[0])); return null; };
            });
            await page.locator('#' + option.domId).click();
            await page.waitForTimeout(80);
            const after = await page.evaluate(({ toggleId, panelId }) => ({
              expanded: document.getElementById(toggleId)?.getAttribute('aria-expanded'),
              hidden: document.getElementById(panelId)?.hidden,
              opened: window.__foreignOpened ?? [],
            }), { toggleId, panelId });
            if (after.expanded !== 'false' || after.hidden !== true) {
              throw new Error('dropmenu 选项点击后未收起回 off：' + entry.domId + ' ' + JSON.stringify(after));
            }
            if (option.actionType === 'open-link') {
              if (!after.opened.length) throw new Error('dropmenu 选项点击未触发跳转/动作：' + option.domId);
              const expected = option.expectedTarget;
              if (expected && !after.opened.some((url) => url === expected || url.endsWith('/' + expected) || url.includes(expected))) {
                throw new Error('dropmenu 选项跳转目标不符：期望 ' + expected + ' 实际 ' + after.opened.join(','));
              }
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
            checked.push({ end, nodeId: entry.nodeId, domId: entry.domId, role: entry.role,
              option: option.domId, opened: after.opened });
          } else {
            checked.push({ end, nodeId: entry.nodeId, domId: entry.domId, role: entry.role });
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
