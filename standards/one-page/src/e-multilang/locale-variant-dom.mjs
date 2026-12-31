// 外语变体 DOM 注入（加法）。
// 变体里有、简中成品里没有的元素，CSS 覆写造不出来。这里按该语言变体子树生成 DOM。
// 位置和尺寸只走 variantInstanceScale / variantBoxRem / variantDesignPxToRem
// （1rem = 200 设计 px）。无交互定义的新增元素不挂 data-action。
// 与简中已有行为按文字或变体键沿用。补链接只改 variantLinks，不改几何。
import { localeConfig, parseConfig, payloadJson } from './locale-html.mjs';
import { endFile } from '../handoff-check.mjs';
import { localeSelector } from './locale-css-fit.mjs';
import { normalizeEnglishQuotesText, wrapAtomicTokensHtml } from './locale-typography.mjs';
import { sha256Hex } from '../canonical.mjs';
import { normalizeCopyText, variantBoxRem, variantDesignPxToRem, variantInstanceScale, VARIANT_DESIGN_PX_PER_REM } from './locale-variant-fit.mjs';

const SHAPE = new Set(['VECTOR', 'RECTANGLE', 'ELLIPSE', 'LINE', 'STAR', 'POLYGON', 'BOOLEAN_OPERATION', 'IMAGE']);
const NAME_NOTE = '以文字内容为准，不以节点名为准';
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
    // A8 img/ 换图组件集走图片替换通道，不叠加 DOM 注入。
    if (/^img\//.test(set?.name ?? '')) continue;
    const badgeOnly = end === 'mobile' && set.name === 'fix/顶部导航栏';
    // 顶部导航栏 PC 端的多语言变体子树由外语节点/语言菜单通道管理，此处只在 mobile
    // 做角标/语言菜单专用注入，避免重复注入（保留既有测试契约）。
    if (set.name === 'fix/顶部导航栏' && end !== 'mobile') continue;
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

function layoutOf(node, origin, scale, shift) {
  const placed = variantBoxRem(node.box, origin, scale);
  if (shift?.xRem) placed.marginLeftRem += shift.xRem;
  if (shift?.yRem) placed.marginTopRem += shift.yRem;
  const fontSize = node.text?.fontSize ?? node.fontSize;
  return { ...placed, fontSizeRem: Number.isFinite(fontSize) ? variantDesignPxToRem(fontSize, scale) : null };
}

// 通用约束锚定（2026-12-17 Lead 集成清单第 2 条）：LEFT/RIGHT/CENTER × TOP/CENTER/BOTTOM。
// 外语变体内容宽/高（×实例缩放后）超过宿主实例框时，多出来的部分按约束方向落在
// 哪一侧由 constraints 决定：RIGHT 锚向左长、CENTER 双向均分、LEFT 向右长；纵向同理。
// 这正是简中实例在父布局里的语义，注入的变体内容遵循同一方向才不会单边压邻居。
export function constraintAnchorShift({ instance, variantRoot, scale }) {
  const pick = (excess, edge) => {
    if (!(excess > 0.5)) return 0;
    if (edge) return -excess;
    return -excess / 2;
  };
  const horizontal = instance?.layout?.constraints?.horizontal ?? 'LEFT';
  const vertical = instance?.layout?.constraints?.vertical ?? 'TOP';
  const excessW = (variantRoot?.box?.w ?? 0) * scale - (instance?.box?.w ?? 0);
  const excessH = (variantRoot?.box?.h ?? 0) * scale - (instance?.box?.h ?? 0);
  const dxDesign = horizontal === 'LEFT' ? 0 : pick(excessW, horizontal === 'RIGHT');
  const dyDesign = vertical === 'TOP' ? 0 : pick(excessH, vertical === 'BOTTOM');
  return { xRem: dxDesign / VARIANT_DESIGN_PX_PER_REM, yRem: dyDesign / VARIANT_DESIGN_PX_PER_REM, dxDesign, dyDesign };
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
  const action = matchBehavior(ctx.behaviors, { textKey, variantKey, cnId: null })
    ?? (node.action && typeof node.action === 'object' && node.action.type ? node.action : null);
  const image = node.type === 'TEXT' ? null : (needsImage(node, index.byParent) ? {
    end: ctx.end,
    nodeId: node.id,
    scope: node.scope ?? ctx.scope,
    fileKey: ctx.fileKey ?? null,
    visualFingerprint: node.visualFingerprint ?? null,
    path: variantAssetPath({ end: ctx.end, scope: node.scope ?? ctx.scope, nodeId: node.id }),
    exportPolicy: texts.length ? { excludeTextIds: textNodeIds(node, index.byParent), kind: 'button-artwork' } : undefined,
  } : null);
  // 按钮内文本 nowrap 判定（2026-12-17 Lead (c) 裁定第 6 条）：注入的 text 节点
  // 祖先链（变体树内）含 btn/ 前缀节点时该文本属按钮标签——按钮标签不折行
  //（flex/绝对定位下折行会让多词按钮文本上下堆叠，与稿面单行按钮语义不符）。
  const insideBtn = (() => {
    let cur = node;
    while (cur) {
      if (/^btn\//.test(cur.name ?? '') || cur.role === 'btn') return true;
      cur = (index.byParent ? [...index.nodes] : []).find((n) => n.id === cur.parentId) ?? null;
    }
    return false;
  })();
  const addition = {
    end: ctx.end,
    instanceId: ctx.instanceId,
    hostDomId: ctx.hostDomId,
    insideBtn,
    sourceId: node.id,
    lang: ctx.lang,
    name: node.name ?? '',
    text: selfText ? String(node.text?.characters ?? node.characters ?? '') : displayText(node, index.byParent),
    textKey,
    variantKey,
    slotId,
    scale: ctx.scale,
    sourceBox: node.box ? { ...node.box } : null,
    sourceScope: node.scope ?? ctx.scope,
    layout: layoutOf(node, ctx.rootBox, ctx.scale, ctx.shift),
    interaction: action ? 'reused' : 'none',
    action: action ? JSON.parse(JSON.stringify(action)) : null,
    link: null,
    imagePlan: image,
    texts: texts.map((item) => ({
      domId: makeDomId(ctx.end, ctx.lang, item.id),
      sourceId: item.id,
      text: String(item.text?.characters ?? item.characters ?? ''),
      layout: layoutOf(item, node.box, ctx.scale, null),
      // 变体排版原样（原则 A）：对齐/行高/颜色/折行从变体文本节点直取，
      // 不按 span 默认左上单行渲染（2026-12-17 Lead 实审：注入按钮文字贴左、
      // 字号虽缩放正确但与保留节点视觉不一致、长词折行错位）。
      align: item.text?.align ?? null,
      vAlign: item.text?.vAlign ?? null,
      lineHeightPercent: item.text?.lineHeightPercent ?? null,
      color: item.text?.color ?? null,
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
  const cnKids = drawnChildren(cnIndex.byParent, cnNode.id)
    .filter((child) => child.role !== 'dropmenu');
  const langKids = drawnChildren(langIndex.byParent, langNode.id)
    .filter((child) => child.role !== 'dropmenu');
  // 原则 A 整体替换（2026-12-17 Lead 裁定，社媒）：图标配对没有结构锚（同名按钮、
  // 无名图形子层），序号配对会把 cn 图标对错 en 位置。带 lang 变体的这类列表在外语页
  // 整体换变体：cn 子元素全部进 absent 由接入侧隐藏，lang 子元素全部注入。
  // 变体属性值相同的（tap/facebook 等）跨语言同键，身份按属性值认、不靠序号。
  if (ctx.fullReplace) {
    // 不可见子项不注入（2026-12-17 mobile 日历实证）：设计师在变体里留的隐藏草稿副本
    // （outlook/google 隐藏层）不是稿面内容，注入出来会渲染稿上没有的元素。
    for (const child of langKids) {
      if (!isDrawn(child) && child.why !== 'art-fragment') continue;
      const addition = buildAddition(child, langIndex, ctx);
      if (addition) ctx.additions.push(addition);
    }
    for (const child of cnKids) {
      ctx.absent.push({
        sourceId: child.id,
        name: child.name ?? '',
        text: displayText(child, cnIndex.byParent),
        instanceId: ctx.instanceId,
        fullReplace: true,
      });
    }
    return;
  }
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
    // 外语变体几何重定位（2026-12-17 实审发现日历按钮重叠）：整行外语宽度与 cn 不同
    // （cn 3 键 1100px vs 外语 4 键 1491px），配对保留的子项若仍躺 cn 绝对坐标，
    // 会和按外语几何注入的新子项（outlook/google）挤在一起。变体几何才是真源
    // （原则 A 同源：注入与保留都必须按变体自己的排布），对保留项输出重定位规则。
    const repositionLayout = pair.lang.box && ctx.rootBox
      ? layoutOf(pair.lang, ctx.rootBox, ctx.scale, ctx.shift) : null;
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
      hostDomId: ctx.hostDomId,
      end: ctx.end,
      repositionLayout,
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
      note: '子元素按变体根左上角换算，超出部分按该约束方向锚定平移（constraintAnchorShift）。',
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
  const shift = constraintAnchorShift({ instance, variantRoot: langIndex.root, scale });
  if (shift.dxDesign || shift.dyDesign) {
    records.push({
      kind: 'anchor-shift', instanceId: instance.id,
      horizontal: instance.layout?.constraints?.horizontal ?? null,
      vertical: instance.layout?.constraints?.vertical ?? null,
      dxDesign: Math.round(shift.dxDesign * 10) / 10, dyDesign: Math.round(shift.dyDesign * 10) / 10,
      note: '变体内容超出宿主实例框，按约束方向锚定平移。',
    });
  }
  // 坐标系统一（2026-12-17 日历行实证）：注入与保留的元素坐标必须与簇布局
  // （locale-variant-fit.variantClusterLayout）同口径——变体根相对坐标×实例缩放。
  // 早先 constraintAnchorShift 注入额外平移，但簇布局/设计稿都不含此平移，
  // 成品行宿主也按变体几何不动——两套坐标叠加后注入的 outlook/google 与保留的
  // apple/微软系统性错位挤压（x 差恰好等于 2×shift）。宿主位置属「变体实例布局」
  // 责任面，注入体系不再重复搬动。
  const nullShift = { xRem: 0, yRem: 0, dxDesign: 0, dyDesign: 0 };
  // 整体替换集合（原则 A）：社媒之外，list/日历按钮同样整组按变体原样渲染——
  // 2026-12-17 Lead 实审退回：混排（保留 cn 按钮 + 注入外语按钮）让 Apple 标签丢失成「—」、
  // Outlook/Google 文字小且贴左、mobile 折行错位。这类底图+图标+标签一体的按钮行没有
  // 结构锚可安全配对，整组替换是唯一正确口径。
  const fullReplaceSets = new Set(['list/社媒按钮', 'list/日历按钮']);
  const ctx = {
    shift: nullShift,
    fullReplace: fullReplaceSets.has(host.set.name),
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
    // mobile 语言菜单（2026-12-17 Lead 集成清单第 5 条）：简中导航的 dropmenu/多语言
    // 隐藏不编译进 DOM，外语变体里可见。注入只画不赋交互——开合与语言切换义务
    // 体系（implicitClick/lang-option）只覆盖编译期节点，为注入节点重建一套开合+
    // 切语言状态机风险大；按 Lead 授权「没有就只画不赋交互」。
    const dropmenuOf = (index) => {
      const scan = (node) => {
        if (node.role === 'dropmenu' && /^dropmenu\//.test(node.name ?? '') && isDrawn(node)) return node;
        for (const child of drawnChildren(index.byParent, node.id)) {
          const hit = scan(child);
          if (hit) return hit;
        }
        return null;
      };
      return scan(index.root);
    };
    const langMenu = dropmenuOf(langIndex);
    const hasInteractiveDropmenuVariants = (menuNode) => {
      if (!menuNode) return false;
      const relation = (input.inventory?.relations ?? []).find((row) => row.kind === 'instance-uses-variant'
        && row.status === 'determined' && row.from?.id === menuNode.id);
      const setId = relation?.to?.componentSetId;
      const set = (input.inventory?.attachments?.componentSets ?? []).find((item) => item.id === setId)
        ?? (input.inventory?.attachments?.componentSets ?? []).find((item) => item.name === menuNode.name);
      if (!set) return false;
      const states = new Set();
      for (const variant of set.variants ?? []) {
        for (const raw of Object.values(variant?.componentProperties ?? {})) {
          const val = raw && typeof raw === 'object' && 'value' in raw ? raw.value : raw;
          if (val === 'on' || val === 'off') states.add(val);
        }
        for (const part of String(variant?.name ?? '').split(',')) {
          const eq = part.indexOf('=');
          if (eq < 0) continue;
          const val = part.slice(eq + 1).trim();
          if (val === 'on' || val === 'off') states.add(val);
        }
      }
      return states.has('on') && states.has('off');
    };
    if (langMenu && !dropmenuOf(cnIndex)) {
      if (hasInteractiveDropmenuVariants(langMenu)) {
        ctx.records.push({
          kind: 'language-menu-delegated-to-foreign-nodes', instanceId: instance.id, sourceId: langMenu.id,
          note: '外语语言菜单具完整 on/off 变体，已由 variantForeignDropmenus 统一注入，跳过重复 DOM。',
        });
      } else {
        const addition = buildAddition(langMenu, langIndex, ctx);
        if (addition) {
          addition.interaction = 'none';
          addition.action = null;
          addition.languageMenuOnly = true;
          ctx.records.push({
            kind: 'language-menu-draw-only', instanceId: instance.id, sourceId: langMenu.id,
            note: '外语语言菜单按稿注入；开合/切换语言未接交互（义务体系不覆盖注入节点）。',
          });
          ctx.additions.push(addition);
        }
      }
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
    const variantNodeAttr = ' data-lang-variant-node="' + esc(item.sourceId) + '" data-lang-variant-lang="' + esc(item.lang ?? tag) + '"';
    const linkAttr = item.interaction === 'reused' ? '' : ' data-variant-link';
    const actionAttr = item.interaction === 'reused' ? ' data-action' : '';
    let html;
    if (item.imagePlan && !item.texts.length && item.layout) {
      rules.push(ruleFor(tag, item.domId, item.layout));
      html = '<img class="variant-injected" data-locale-image="variant" id="' + item.domId + '" data-variant-slot="' + slot + '"' + variantNodeAttr + linkAttr + actionAttr + ' alt="' + esc(item.variantKey || item.text || '') + '" src="' + esc(item.imagePlan.path) + '">';
    } else {
      const tagName = item.interaction === 'reused' || item.interaction === 'configured' ? 'button' : 'div';
      const typeAttr = tagName === 'button' ? ' type="button"' : '';
      const wordBreak = /^(?:ko|kr)(?:-|$)/i.test(String(tag || '')) ? 'keep-all' : 'normal';
      const bareText = !item.texts.length && item.text;
      rules.push(ruleFor(tag, item.domId, item.layout, bareText
        ? (item.insideBtn ? 'white-space:nowrap' : 'white-space:pre-wrap')
          + ';overflow-wrap:normal;word-break:' + wordBreak : undefined));
      let inner = '';
      if (item.imagePlan) {
        const artId = item.domId + '-art';
        rules.push(localeSelector(tag, artId) + '{position:absolute;left:0;top:0;width:100%;height:100%;margin:0;pointer-events:none}');
        inner += '<img class="variant-injected-art" data-locale-image="variant-art" id="' + artId + '" alt="" aria-hidden="true" src="' + esc(item.imagePlan.path) + '">';
      }
      if (bareText) {
        inner += wrapAtomicTokensHtml(esc(normalizeEnglishQuotesText(item.text, { lang: tag })));
      }
      for (const text of item.texts ?? []) {
        // 按钮内注入文本 nowrap（2026-12-17 Lead (c) 裁定第 6 条）；其他注入文本保持 pre-wrap。
        const extras = [item.insideBtn ? 'white-space:nowrap' : 'white-space:pre-wrap', 'overflow-wrap:normal', 'word-break:' + wordBreak];
        if (text.align === 'CENTER') extras.push('text-align:center');
        else if (text.align === 'RIGHT') extras.push('text-align:right');
        if (Number.isFinite(text.lineHeightPercent)) extras.push('line-height:' + (text.lineHeightPercent / 100).toFixed(4));
        if (text.color && Number.isFinite(text.color.r)) {
          const r255 = Math.round(text.color.r * 255), g255 = Math.round(text.color.g * 255), b255 = Math.round(text.color.b * 255);
          extras.push('color:rgba(' + r255 + ',' + g255 + ',' + b255 + ',' + (text.color.a ?? 1) + ')');
        }
        rules.push(ruleFor(tag, text.domId, text.layout, extras.join(';')));
        inner += '<span class="copy variant-injected" id="' + text.domId + '">' + wrapAtomicTokensHtml(esc(normalizeEnglishQuotesText(text.text, { lang: tag }))) + '</span>';
      }
      html = '<' + tagName + typeAttr + ' class="module variant-injected" id="' + item.domId + '" data-variant-slot="' + slot + '"' + variantNodeAttr + linkAttr + actionAttr + '>' + inner + '</' + tagName + '>';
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

function resolveRefToDomId(ref, { end, meta, byEnd }) {
  if (typeof ref === 'string') return ref;
  if (!ref || typeof ref !== 'object' || !ref.id) return null;
  const traces = (meta?.nodes ?? []).filter((row) => row.end === end && row.nodeId === ref.id && row.domId);
  const scoped = ref.scope ? traces.find((row) => (row.scope ?? 'page') === ref.scope) : null;
  const hit = scoped ?? traces[0];
  if (hit?.domId) return hit.domId;
  const node = byEnd?.[end]?.get?.(ref.id);
  if (node) return pageDomId(end, node);
  return pageDomId(end, { id: ref.id, scope: ref.scope ?? 'page', role: ref.role ?? 'modal' });
}

function resolveActionForRuntime(action, ctx) {
  if (!action || typeof action !== 'object') return action;
  const out = JSON.parse(JSON.stringify(action));
  if (Array.isArray(out.targets)) {
    out.targets = out.targets.map((ref) => resolveRefToDomId(ref, ctx)).filter(Boolean);
  }
  if (out.target != null) {
    const resolved = resolveRefToDomId(out.target, ctx);
    if (resolved) out.target = resolved;
    else delete out.target;
  }
  if (out.langTargets && typeof out.langTargets === 'object') {
    const resolvedLangs = {};
    for (const [k, ref] of Object.entries(out.langTargets)) {
      const domId = resolveRefToDomId(ref, ctx);
      if (domId) resolvedLangs[k] = domId;
    }
    out.langTargets = resolvedLangs;
  }
  return out;
}

export function attachLocaleVariantDom({ html, configSource, locale, b3, meta, linkConfig = null, behaviors = null, precomputedPlans = null }) {
  const baseConfig = localeConfig(configSource, locale.tag);
  if (!locale?.byEnd || !b3 || !meta?.ends) return { html, configSource: baseConfig, rules: [], records: [], imagePlans: [] };
  let plans;
  if (precomputedPlans) {
    plans = precomputedPlans;
  } else {
    plans = [];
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
        behaviors: typeof behaviors === 'function' ? behaviors(end) : behaviors,
      }));
    }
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
  const resolvedActions = {};
  const endByDomId = new Map((plan.additions ?? []).map((item) => [item.domId, item.end ?? 'pc']));
  for (const [domId, action] of Object.entries(rendered.actions ?? {})) {
    resolvedActions[domId] = resolveActionForRuntime(action, {
      end: endByDomId.get(domId) ?? 'pc',
      meta,
      byEnd: locale.byEnd,
    });
  }
  rendered.actions = resolvedActions;
  // 配对保留项的外语几何重定位：节点已编进 cn DOM（cnId 是页面实例化后的复合法定 id，
  // 与 c-page-render 的 domid 生成式一致可逆算），在变体坐标系内按变体排布绝对定位。
  for (const kept of plan.kept ?? []) {
    if (!kept.repositionLayout || !kept.cnId || !kept.end) continue;
    const role = kept.name?.startsWith('btn/') ? 'btn' : 'panel';
    // cnId 是变体树内的原始子节点 id；编进页面 DOM 的是实例映射复合 id I<实例>;<子>。
    const compositeId = 'I' + kept.instanceId + ';' + kept.cnId;
    const cnDomId = role + '-' + sha256Hex([kept.end, 'page', compositeId]).slice(0, 16);
    const extra = kept.name?.startsWith('btn/') ? ';align-items:center;justify-content:center;display:flex' : '';
    rendered.rules.push(ruleFor(locale.tag, cnDomId, kept.repositionLayout, extra || undefined) + '/* variant-kept-reposition */');
  }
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
    if (hasActions) {
      config.actions = { ...(config.actions ?? {}), ...rendered.actions };
      const extraLinks = {};
      for (const action of Object.values(rendered.actions)) {
        if (action?.type === 'open-link' && typeof action.key === 'string' && action.key && typeof action.url === 'string' && action.url.trim()) {
          extraLinks[action.key] = action.url.trim();
        }
      }
      if (Object.keys(extraLinks).length) config.links = { ...(config.links ?? {}), ...extraLinks };
    }
    if (hasLinks) config.variantLinks = { ...(config.variantLinks ?? {}), ...rendered.variantLinks };
    configOut = serializeConfig(config);
  }
  return { html: next, configSource: configOut, rules: rendered.rules, records, imagePlans: plan.imagePlans, plan };
}
