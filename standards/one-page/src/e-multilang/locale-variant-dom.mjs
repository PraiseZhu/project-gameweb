// 外语变体 DOM 注入（加法）。
// 变体里有、简中成品里没有的元素，CSS 覆写造不出来。这里按该语言变体子树生成 DOM。
// 位置和尺寸只走 variantInstanceScale / variantBoxRem / variantDesignPxToRem
// （1rem = 200 设计 px）。无交互定义的新增元素不挂 data-action。
// 与简中已有行为按文字或变体键沿用。补链接只改 variantLinks，不改几何。
import { localeConfig, parseConfig, payloadJson } from './locale-html.mjs';
import { endFile } from '../handoff-check.mjs';
import { localeSelector } from './locale-css-fit.mjs';
import { sha256Hex } from '../canonical.mjs';
import { normalizeCopyText, variantBoxRem, variantDesignPxToRem, variantInstanceScale } from './locale-variant-fit.mjs';

const SHAPE = new Set(['VECTOR', 'RECTANGLE', 'ELLIPSE', 'LINE', 'STAR', 'POLYGON', 'BOOLEAN_OPERATION', 'IMAGE']);
const NAME_NOTE = '以文字内容为准，不以节点名为准';
const VARIANT_LISTS = new Set(['list/日历按钮', 'list/社媒按钮']);
const DISCOUNT_BADGE = 'img/折扣角标';

export function variantAssetPath({ end, scope, nodeId, format = 'webp' }) {
  return 'assets/' + end + '-' + sha256Hex([scope, nodeId]) + '.' + format;
}

export function pageDomId(end, node) {
  return (node?.role ?? 'panel') + '-' + sha256Hex([end, node?.scope, node?.id]).slice(0, 16);
}

function variantLang(variant) {
  const props = variant?.componentProperties?.lang;
  const value = props && typeof props === 'object' ? props.value : props;
  if (typeof value === 'string') return value;
  const match = /^lang=(\w+)$/.exec(variant?.name ?? '');
  return match ? match[1] : null;
}

function isDrawn(node) {
  if (!node || node.visible === false || node.designVisible === false) return false;
  if (node.why === 'invisible') return false;
  return true;
}

function variantPropKey(node) {
  const props = node?.componentProperties;
  if (!props || typeof props !== 'object') return '';
  return Object.keys(props).sort().map((name) => {
    const value = props[name];
    const raw = value && typeof value === 'object' && 'value' in value ? value.value : value;
    return name + '=' + raw;
  }).join('&');
}

function indexVariant(variant) {
  const nodes = variant?.nodes ?? [];
  const byParent = new Map();
  for (const node of nodes) {
    const list = byParent.get(node.parentId) ?? [];
    list.push(node);
    byParent.set(node.parentId, list);
  }
  const root = nodes.find((node) => node.id === variant?.id) ?? nodes.find((node) => node.type === 'COMPONENT') ?? null;
  return { nodes, byParent, root };
}

function drawnChildren(byParent, id) {
  return (byParent.get(id) ?? []).filter(isDrawn);
}

function collectTextNodes(node, byParent, out = []) {
  if (node?.type === 'TEXT') out.push(node);
  for (const child of drawnChildren(byParent, node?.id)) collectTextNodes(child, byParent, out);
  return out;
}

function textKeyOf(node, byParent) {
  return collectTextNodes(node, byParent).map((item) => normalizeCopyText(item.text?.characters ?? item.characters ?? '')).filter(Boolean).join('|');
}

function displayText(node, byParent) {
  return collectTextNodes(node, byParent).map((item) => String(item.text?.characters ?? item.characters ?? '').trim()).filter(Boolean).join(' ');
}

function findHost(inventory, instance, lang, baseLanguage, end) {
  for (const set of inventory?.attachments?.componentSets ?? []) {
    const badgeOnly = end === 'mobile' && set.name === 'fix/顶部导航栏';
    if (!badgeOnly && !VARIANT_LISTS.has(set.name)) continue;
    const axis = set.componentPropertyDefinitions?.lang;
    if (axis?.type !== 'VARIANT') continue;
    const options = axis.variantOptions ?? [];
    if (!options.includes(lang) || !options.includes(baseLanguage)) continue;
    const variants = set.variants ?? [];
    const base = variants.find((item) => item.id === instance.componentId && (variantLang(item) === baseLanguage || item.name === 'lang=' + baseLanguage));
    if (!base) continue;
    const target = variants.find((item) => variantLang(item) === lang) ?? variants.find((item) => item.name === 'lang=' + lang);
    if (!target || target.id === base.id) return null;
    return { set, base, target, badgeOnly };
  }
  return null;
}

function behaviorsForInstance(extra) {
  // 只沿用调用方点名的行为（如打开订阅弹窗）。不把页面上所有 action 自动抄到外语节点，
  // 避免同变体键的外语图标（例如与简中同键的社交按钮）被当成已有交互。
  return [...(extra ?? [])];
}

function matchBehavior(behaviors, { textKey, variantKey, cnId }) {
  for (const row of behaviors ?? []) {
    if (cnId && row.masterId && row.masterId === cnId) return row.action ?? null;
    if (variantKey && row.variantKey && row.variantKey === variantKey) return row.action ?? null;
    if (textKey && row.text && normalizeCopyText(row.text) === textKey) return row.action ?? null;
    if (textKey && row.textKey && row.textKey === textKey) return row.action ?? null;
  }
  return null;
}

function pairUnique(langKids, cnKids, keyOf, matchedBy) {
  const buckets = (kids) => {
    const map = new Map();
    for (const node of kids) {
      const key = keyOf(node);
      if (!key) continue;
      const list = map.get(key) ?? [];
      list.push(node);
      map.set(key, list);
    }
    return map;
  };
  const left = buckets(langKids);
  const right = buckets(cnKids);
  const pairs = [];
  const usedLang = new Set();
  const usedCn = new Set();
  for (const [key, group] of left) {
    const other = right.get(key);
    if (!other || group.length !== 1 || other.length !== 1) continue;
    usedLang.add(group[0].id);
    usedCn.add(other[0].id);
    pairs.push({ lang: group[0], cn: other[0], matchedBy, key });
  }
  return { pairs, usedLang, usedCn };
}

function makeDomId(end, lang, nodeId) {
  return 'vdom-' + sha256Hex([end, lang, nodeId]).slice(0, 16);
}

function layoutOf(node, origin, scale) {
  const placed = variantBoxRem(node.box, origin, scale);
  const fontSize = node.text?.fontSize ?? node.fontSize;
  return { ...placed, fontSizeRem: Number.isFinite(fontSize) ? variantDesignPxToRem(fontSize, scale) : null };
}

function textNodeIds(node, byParent) {
  return collectTextNodes(node, byParent).map((item) => item.id);
}

function needsImage(node, byParent) {
  if (node.role === 'img') return true;
  if (SHAPE.has(node.type)) return true;
  if ((node.type === 'INSTANCE' || node.role === 'btn') && !textKeyOf(node, byParent)) return true;
  return drawnChildren(byParent, node.id).some((child) => child.type !== 'TEXT' && (SHAPE.has(child.type) || child.type === 'INSTANCE' || child.role === 'img' || needsImage(child, byParent)));
}

function buildAddition(node, index, ctx) {
  if (!node?.box || !ctx.rootBox) {
    ctx.records.push({ kind: 'missing-box', id: node?.id ?? null, name: node?.name ?? null });
    return null;
  }
  const selfText = node.type === 'TEXT';
  const texts = selfText ? [] : collectTextNodes(node, index.byParent);
  const textKey = selfText ? normalizeCopyText(node.text?.characters ?? node.characters ?? '') : textKeyOf(node, index.byParent);
  const variantKey = variantPropKey(node);
  const slotKey = variantKey || textKey || normalizeCopyText(node.name || '') || node.id;
  const slotId = ctx.uniqueSlot([ctx.lang, ctx.setId, slotKey].join('/'));
  const action = matchBehavior(ctx.behaviors, { textKey, variantKey, cnId: null });
  const image = node.type === 'TEXT' ? null : (needsImage(node, index.byParent) ? {
    end: ctx.end,
    nodeId: node.id,
    scope: node.scope ?? ctx.scope,
    fileKey: ctx.fileKey ?? null,
    visualFingerprint: node.visualFingerprint ?? null,
    path: variantAssetPath({ end: ctx.end, scope: node.scope ?? ctx.scope, nodeId: node.id }),
    exportPolicy: texts.length ? { excludeTextIds: textNodeIds(node, index.byParent), kind: 'button-artwork' } : undefined,
  } : null);
  const addition = {
    end: ctx.end,
    instanceId: ctx.instanceId,
    hostDomId: ctx.hostDomId,
    sourceId: node.id,
    name: node.name ?? '',
    text: selfText ? String(node.text?.characters ?? node.characters ?? '') : displayText(node, index.byParent),
    textKey,
    variantKey,
    slotId,
    scale: ctx.scale,
    layout: layoutOf(node, ctx.rootBox, ctx.scale),
    interaction: action ? 'reused' : 'none',
    action: action ? JSON.parse(JSON.stringify(action)) : null,
    link: null,
    imagePlan: image,
    texts: texts.map((item) => ({
      domId: makeDomId(ctx.end, ctx.lang, item.id),
      sourceId: item.id,
      text: String(item.text?.characters ?? item.characters ?? ''),
      layout: layoutOf(item, node.box, ctx.scale),
    })),
    domId: makeDomId(ctx.end, ctx.lang, node.id),
  };
  if (image) ctx.imagePlans.push(image);
  return addition;
}

function diffListItems(cnNode, langNode, cnIndex, langIndex, ctx) {
  for (const child of langIndex.byParent.get(langNode.id) ?? []) {
    if (!isDrawn(child) && child.why !== 'art-fragment') {
      ctx.records.push({ kind: 'skipped-invisible', id: child.id, name: child.name ?? '', why: child.why ?? null, status: child.status ?? null, instanceId: ctx.instanceId });
    }
  }
  const cnKids = drawnChildren(cnIndex.byParent, cnNode.id);
  const langKids = drawnChildren(langIndex.byParent, langNode.id);
  const usedLang = new Set();
  const usedCn = new Set();
  const pairs = [];
  const take = (result) => {
    for (const pair of result.pairs) {
      if (usedLang.has(pair.lang.id) || usedCn.has(pair.cn.id)) continue;
      usedLang.add(pair.lang.id);
      usedCn.add(pair.cn.id);
      pairs.push(pair);
    }
  };
  take(pairUnique(langKids, cnKids, (node) => variantPropKey(node), 'variant'));
  take(pairUnique(
    langKids.filter((node) => !usedLang.has(node.id)),
    cnKids.filter((node) => !usedCn.has(node.id)),
    (node) => textKeyOf(node, langKids.includes(node) ? langIndex.byParent : cnIndex.byParent),
    'text',
  ));
  take(pairUnique(
    langKids.filter((node) => !usedLang.has(node.id)),
    cnKids.filter((node) => !usedCn.has(node.id)),
    (node) => {
      const index = langKids.includes(node) ? langIndex : cnIndex;
      const text = textKeyOf(node, index.byParent);
      return (node.name ?? '') + '|' + (node.type ?? '') + '|' + text;
    },
    'name',
  ));
  for (const pair of pairs) {
    const textKey = textKeyOf(pair.lang, langIndex.byParent);
    const variantKey = variantPropKey(pair.lang);
    const action = matchBehavior(ctx.behaviors, { textKey, variantKey, cnId: pair.cn.id });
    const nameMismatch = pair.lang.name !== pair.cn.name;
    if (nameMismatch && pair.matchedBy === 'text') {
      ctx.records.push({
        kind: 'name-mismatch',
        matchedBy: 'text',
        nodeName: pair.lang.name ?? '',
        cnName: pair.cn.name ?? '',
        text: displayText(pair.lang, langIndex.byParent),
        instanceId: ctx.instanceId,
        note: NAME_NOTE,
      });
    }
    ctx.kept.push({
      sourceId: pair.lang.id,
      cnId: pair.cn.id,
      name: pair.lang.name ?? '',
      cnName: pair.cn.name ?? '',
      text: displayText(pair.lang, langIndex.byParent),
      matchedBy: pair.matchedBy,
      nameMismatch,
      interaction: action ? 'reused' : 'none',
      action: action ? JSON.parse(JSON.stringify(action)) : null,
      instanceId: ctx.instanceId,
    });
  }
  for (const child of langKids) {
    if (usedLang.has(child.id)) continue;
    const addition = buildAddition(child, langIndex, ctx);
    if (addition) ctx.additions.push(addition);
  }
  for (const child of cnKids) {
    if (usedCn.has(child.id)) continue;
    ctx.absent.push({
      sourceId: child.id,
      name: child.name ?? '',
      text: displayText(child, cnIndex.byParent),
      instanceId: ctx.instanceId,
    });
  }
}

function findBadge(index, node) {
  if (node.role === 'img' && node.name === DISCOUNT_BADGE) return node;
  for (const child of drawnChildren(index.byParent, node.id)) {
    const badge = findBadge(index, child);
    if (badge) return badge;
  }
  return null;
}

function emptyPlan() {
  return { additions: [], kept: [], absent: [], records: [], imagePlans: [], variantLinks: {} };
}

function planInstance(input, instance) {
  const lang = input.lang;
  const baseLanguage = input.baseLanguage ?? 'cn';
  const host = findHost(input.inventory, instance, lang, baseLanguage, input.end ?? 'pc');
  const records = [];
  if (!host) return { ...emptyPlan(), records };
  const cnIndex = indexVariant(host.base);
  const langIndex = indexVariant(host.target);
  if (!cnIndex.root?.box || !langIndex.root?.box) {
    records.push({ kind: 'variant-root-missing', instanceId: instance.id, setId: host.set.id });
    return { ...emptyPlan(), records };
  }
  const scale = variantInstanceScale(instance, cnIndex.root);
  const constraints = instance.layout?.constraints ?? null;
  if (constraints && (constraints.horizontal !== 'LEFT' || constraints.vertical !== 'TOP')) {
    records.push({
      kind: 'anchor-not-left-top',
      instanceId: instance.id,
      horizontal: constraints.horizontal ?? null,
      vertical: constraints.vertical ?? null,
      note: '子元素按变体根左上角换算。宿主不是左上锚定时，这里不猜页面上的平移。',
    });
  }
  const cnBox = cnIndex.root.box;
  const variantBox = langIndex.root.box;
  if (Math.abs((variantBox.w ?? 0) - (cnBox.w ?? 0)) > 0.5 || Math.abs((variantBox.h ?? 0) - (cnBox.h ?? 0)) > 0.5) {
    records.push({
      kind: 'host-resize',
      instanceId: instance.id,
      cn: { w: cnBox.w, h: cnBox.h },
      variant: { w: variantBox.w, h: variantBox.h },
      scale,
      note: '变体根尺寸与简中不同。注入坐标仍相对变体根左上角，不在这里改宿主页面锚点。',
    });
  }
  const ctx = {
    end: input.end ?? 'pc',
    lang,
    setId: host.set.id,
    scope: langIndex.root.scope ?? ('component-set:' + host.set.id),
    fileKey: input.inventory?.fileKey ?? null,
    instanceId: instance.id,
    hostDomId: input.hostDomId ?? pageDomId(input.end ?? 'pc', instance),
    rootBox: variantBox,
    scale,
    behaviors: behaviorsForInstance(input.behaviors),
    records,
    additions: [],
    kept: [],
    absent: [],
    imagePlans: [],
    uniqueSlot(base) {
      if (!this._slots) this._slots = new Set();
      if (!this._slots.has(base)) { this._slots.add(base); return base; }
      let n = 2;
      while (this._slots.has(base + '#' + n)) n += 1;
      const next = base + '#' + n;
      this._slots.add(next);
      return next;
    },
  };
  if (host.badgeOnly) {
    const badge = findBadge(langIndex, langIndex.root);
    if (badge && !findBadge(cnIndex, cnIndex.root)) {
      const addition = buildAddition(badge, langIndex, ctx);
      if (addition) ctx.additions.push(addition);
    }
  } else {
    diffListItems(cnIndex.root, langIndex.root, cnIndex, langIndex, ctx);
  }
  return { additions: ctx.additions, kept: ctx.kept, absent: ctx.absent, records, imagePlans: ctx.imagePlans, variantLinks: {} };
}

export function applyVariantLinkConfig(plan, linkConfig = {}) {
  const slots = linkConfig?.slots && typeof linkConfig.slots === 'object' ? linkConfig.slots : (linkConfig ?? {});
  const additions = (plan.additions ?? []).map((item) => {
    if (item.interaction === 'reused') return { ...item };
    const link = slots?.[item.slotId];
    if (!link?.href) return { ...item, interaction: 'none', link: null };
    return { ...item, interaction: 'configured', link: { type: 'open-link', href: String(link.href) } };
  });
  const variantLinks = {};
  for (const item of additions) if (item.link?.href) variantLinks[item.slotId] = { href: item.link.href };
  return { ...plan, additions, variantLinks };
}

export function variantLinkAction(config, slotId) {
  const link = config?.variantLinks?.[slotId];
  if (!link?.href || !/^https?:\/\//i.test(link.href)) return null;
  return { type: 'open-link', href: link.href };
}

export function planLocaleVariantDom(input) {
  const byId = input.byId ?? new Map();
  const instances = input.instanceId
    ? [byId.get(input.instanceId)].filter(Boolean)
    : [...byId.values()].filter((node) => node?.type === 'INSTANCE' && node.scope === 'page' && node.componentId);
  if (input.instanceId && !instances.length) {
    return applyVariantLinkConfig({ ...emptyPlan(), records: [{ kind: 'instance-missing', instanceId: input.instanceId }] }, input.linkConfig);
  }
  const parts = instances.map((instance) => planInstance(input, instance));
  const merged = parts.reduce((all, part) => ({
    additions: all.additions.concat(part.additions),
    kept: all.kept.concat(part.kept),
    absent: all.absent.concat(part.absent),
    records: all.records.concat(part.records),
    imagePlans: all.imagePlans.concat(part.imagePlans),
    variantLinks: {},
  }), emptyPlan());
  return applyVariantLinkConfig(merged, input.linkConfig);
}

export function toAssetExportPlans(plan, fileKey) {
  return (plan?.imagePlans ?? []).filter((item) => item.visualFingerprint).map((item) => ({
    end: item.end,
    nodeId: item.nodeId,
    scope: item.scope,
    fileKey: fileKey ?? item.fileKey ?? undefined,
    visualFingerprint: item.visualFingerprint,
    ...(item.exportPolicy ? { exportPolicy: item.exportPolicy } : {}),
  }));
}

function cssRem(value) {
  return Number(value).toFixed(6) + 'rem';
}

function esc(value) {
  return String(value ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
}

function ruleFor(tag, id, layout, extra) {
  const parts = [
    'position:absolute',
    'left:' + cssRem(layout.marginLeftRem),
    'top:' + cssRem(layout.marginTopRem),
    'width:' + cssRem(layout.widthRem),
    'height:' + cssRem(layout.heightRem),
    'margin:0',
    'pointer-events:auto',
  ];
  if (layout.fontSizeRem != null) parts.push('font-size:' + cssRem(layout.fontSizeRem));
  if (extra) parts.push(extra);
  return localeSelector(tag, id) + '{' + parts.join(';') + '}';
}

export const VARIANT_LINK_RUNTIME = '<script data-variant-link-runtime>(function(){if(window.__onepageVariantLinks)return;window.__onepageVariantLinks=true;document.addEventListener("click",function(event){var node=event.target&&event.target.closest&&event.target.closest("[data-variant-slot]");if(!node||node.hasAttribute("data-action"))return;var slot=node.getAttribute("data-variant-slot");var link=window.OnePageConfig&&window.OnePageConfig.variantLinks&&window.OnePageConfig.variantLinks[slot];if(!link||typeof link.href!=="string"||!/^https?:\\/\\//i.test(link.href))return;event.preventDefault();window.location.assign(link.href);});})();</script>';

export function renderVariantFragments(plan, tag) {
  const hosts = new Map();
  const rules = [];
  const actions = {};
  const wantScript = (plan.additions ?? []).some((item) => item.interaction !== 'reused');
  for (const item of plan.additions ?? []) {
    const slot = esc(item.slotId);
    const linkAttr = item.interaction === 'reused' ? '' : ' data-variant-link';
    const actionAttr = item.interaction === 'reused' ? ' data-action' : '';
    let html;
    if (item.imagePlan && !item.texts.length && item.layout) {
      rules.push(ruleFor(tag, item.domId, item.layout));
      html = '<img class="variant-injected" id="' + item.domId + '" data-variant-slot="' + slot + '"' + linkAttr + actionAttr + ' alt="' + esc(item.variantKey || item.text || '') + '" src="' + esc(item.imagePlan.path) + '">';
    } else {
      const tagName = item.interaction === 'reused' || item.interaction === 'configured' ? 'button' : 'div';
      const typeAttr = tagName === 'button' ? ' type="button"' : '';
      rules.push(ruleFor(tag, item.domId, item.layout));
      let inner = '';
      if (item.imagePlan) {
        const artId = item.domId + '-art';
        rules.push(localeSelector(tag, artId) + '{position:absolute;left:0;top:0;width:100%;height:100%;margin:0;pointer-events:none}');
        inner += '<img class="variant-injected-art" id="' + artId + '" alt="" aria-hidden="true" src="' + esc(item.imagePlan.path) + '">';
      }
      if (!item.texts.length && item.text) {
        inner += esc(item.text);
      }
      for (const text of item.texts ?? []) {
        rules.push(ruleFor(tag, text.domId, text.layout));
        inner += '<span class="copy variant-injected" id="' + text.domId + '">' + esc(text.text) + '</span>';
      }
      html = '<' + tagName + typeAttr + ' class="module variant-injected" id="' + item.domId + '" data-variant-slot="' + slot + '"' + linkAttr + actionAttr + '>' + inner + '</' + tagName + '>';
    }
    if (item.interaction === 'reused' && item.action) actions[item.domId] = item.action;
    const host = hosts.get(item.hostDomId) ?? { hostDomId: item.hostDomId, instanceId: item.instanceId, html: '' };
    host.html += html;
    hosts.set(item.hostDomId, host);
  }
  return {
    hosts: [...hosts.values()],
    rules,
    actions,
    variantLinks: plan.variantLinks ?? {},
    script: wantScript ? VARIANT_LINK_RUNTIME : '',
  };
}

function insertIntoHost(html, hostId, fragment) {
  const needle = 'id="' + hostId + '"';
  const index = html.indexOf(needle);
  if (index < 0) return { html, inserted: false };
  const openEnd = html.indexOf('>', index);
  if (openEnd < 0 || html[openEnd - 1] === '/') return { html, inserted: false };
  return { html: html.slice(0, openEnd + 1) + fragment + html.slice(openEnd + 1), inserted: true };
}

function serializeConfig(config) {
  return 'window.OnePageConfig = JSON.parse(' + JSON.stringify(JSON.stringify(config)) + ');\n';
}

export function attachLocaleVariantDom({ html, configSource, locale, b3, meta, linkConfig = null }) {
  const baseConfig = localeConfig(configSource, locale.tag);
  if (!locale?.byEnd || !b3 || !meta?.ends) return { html, configSource: baseConfig, rules: [], records: [], imagePlans: [] };
  const plans = [];
  for (const end of meta.ends) {
    let inventory = null;
    try { inventory = payloadJson(b3, endFile(end))?.inventory ?? null; } catch { inventory = null; }
    if (!inventory || !locale.byEnd[end]) continue;
    plans.push(planLocaleVariantDom({
      end,
      lang: locale.lang,
      baseLanguage: meta.baseLanguage ?? 'cn',
      inventory,
      byId: locale.byEnd[end],
      linkConfig,
    }));
  }
  const plan = plans.reduce((all, part) => ({
    additions: all.additions.concat(part.additions),
    kept: all.kept.concat(part.kept),
    absent: all.absent.concat(part.absent),
    records: all.records.concat(part.records),
    imagePlans: all.imagePlans.concat(part.imagePlans),
    variantLinks: { ...all.variantLinks, ...part.variantLinks },
  }), emptyPlan());
  if (!plan.additions.length) {
    return { html, configSource: baseConfig, rules: [], records: plan.records, imagePlans: plan.imagePlans, plan };
  }
  const rendered = renderVariantFragments(plan, locale.tag);
  let next = html;
  const records = plan.records.slice();
  for (const host of rendered.hosts) {
    const placed = insertIntoHost(next, host.hostDomId, host.html);
    next = placed.html;
    if (!placed.inserted) records.push({ kind: 'host-missing', hostDomId: host.hostDomId, instanceId: host.instanceId });
  }
  if (rendered.script && !next.includes('data-variant-link-runtime')) {
    next = /<\/body>/i.test(next) ? next.replace(/<\/body>/i, rendered.script + '</body>') : next + rendered.script;
  }
  const hasActions = Object.keys(rendered.actions).length > 0;
  const hasLinks = Object.keys(rendered.variantLinks).length > 0;
  let configOut = baseConfig;
  if (hasActions || hasLinks) {
    const config = parseConfig(configSource);
    config.language = locale.tag;
    if (hasActions) config.actions = { ...(config.actions ?? {}), ...rendered.actions };
    if (hasLinks) config.variantLinks = { ...(config.variantLinks ?? {}), ...rendered.variantLinks };
    configOut = serializeConfig(config);
  }
  return { html: next, configSource: configOut, rules: rendered.rules, records, imagePlans: plan.imagePlans, plan };
}
