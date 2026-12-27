import { nextSectionOptions } from './obligations.mjs';
import { sha256Hex } from './canonical.mjs';
import {
  productNodes,
  clickNodes,
  nodeById,
  sectionNumberOf,
  ancestorsOf,
  bindingRef,
  identityBindingKey,
  componentKeyOf,
  linkKeysInInventories,
  linkKeyStyle,
  suggestLinkKey,
} from './inventory-walk.mjs';

export const QUESTION_TYPES = Object.freeze([
  'button-action',
  'button-cross-end',
  'carousel',
  'tab',
  'font-map',
  'font-map-revision',
  'font-candidates',
  'l10n-columns',
  'l10n-batches',
  'l10n-choice',
  'data-static-or-dynamic',
  'dynamic-naming',
  'data-contract-exception',
  'obligation',
  'language-visibility',
]);

function locationOf(end, node, byId) {
  return {
    end,
    section: sectionNumberOf(node, byId),
    nodeId: node.id,
    componentId: node.componentId ?? null,
    name: node.name || `${node.role}/${node.label}`,
    ref: identityBindingKey(node) || bindingRef(node, sectionNumberOf(node, byId)),
  };
}

function sortLocations(locations) {
  return [...locations].sort((a, b) => {
    const end = String(a.end).localeCompare(String(b.end));
    if (end) return end;
    const sec = (a.section ?? 0) - (b.section ?? 0);
    if (sec) return sec;
    return String(a.nodeId).localeCompare(String(b.nodeId));
  });
}

export function fingerprintOf(card) {
  return sha256Hex({
    type: card.type,
    object: card.object,
    componentKey: card.componentKey ?? null,
    locations: card.locations,
    options: card.options ?? [],
    suggested: card.suggested ?? null,
    prompt: card.prompt ?? null,
    ...(card.suggestedModalLangTargets ? { suggestedModalLangTargets: card.suggestedModalLangTargets } : {}),
    ...(card.fontNeeds ? { fontNeeds: card.fontNeeds } : {}),
    ...(card.type === 'dynamic-naming' ? { candidate: card.candidate, apiPaths: card.apiPaths } : {}),
  });
}

function card({ type, object, componentKey, locations, options, suggested, prompt, splitAllowed = false, suggestedLinkKey = null, suggestedModalLangTargets = null }) {
  const body = {
    type,
    object,
    componentKey: componentKey ?? null,
    locations: sortLocations(locations),
    options: options ?? [],
    suggested: suggested ?? null,
    prompt: prompt ?? null,
    splitAllowed,
    ...(suggestedModalLangTargets ? { suggestedModalLangTargets } : {}),
  };
  return {
    ...body,
    ...(suggestedLinkKey ? { suggestedLinkKey } : {}),
    fingerprint: fingerprintOf(body),
  };
}

function declaredAction(node) {
  const params = node.params || node.declaration?.params || {};
  return Boolean(params.sec || params.link || params.go || params.action || node.action);
}

function groupButtons(inventories) {
  const groups = new Map();
  for (const end of ['pc', 'mobile']) {
    const inv = inventories[end];
    if (!inv) continue;
    const byId = nodeById(inv);
    for (const node of clickNodes(inv)) {
      if (!['btn', 'hot'].includes(node.role)) continue;
      if (declaredAction(node)) continue;
      if (ancestorsOf(node, byId).some((parent) => ['btn', 'hot'].includes(parent.role))) continue;
      // 隐含点击语义只读 compile 打上的唯一标记（tab 项 / 语言行），此处不重复发明规则。
      if (node.implicitClick) continue;
      // 语言行组件家族也不出按钮卡：行没打 implicitClick 只说明文字不在自称表，
      // 出卡入口是 variant-action 义务卡（人工指定 locale 答法在义务层）。
      // 同组件打标行/未打标行混在面板里的，整组都归语言义务管，同组件绑定会互相覆盖。
      const dropmenuHost = ancestorsOf(node, byId).find((parent) => parent.role === 'dropmenu');
      if (dropmenuHost) {
        const family = clickNodes(inv).filter((other) => other.componentId && other.componentId === node.componentId);
        if (family.some((other) => other.implicitClick?.kind === 'lang-option')
          || family.some((other) => ancestorsOf(other, byId).some((parent) => parent.role === 'dropmenu'))) continue;
      }
      const modalHost = ancestorsOf(node, byId).find((parent) => parent.role === 'modal');
      if (modalHost && node.componentId && clickNodes(inv).some((other) => other.componentId === node.componentId
        && other.implicitClick?.kind === 'lang-option')) continue;
      const key = node.componentId ? `component:${node.componentId}` : `name:${node.role}/${node.label}`;
      if (!groups.has(key)) {
        groups.set(key, {
          componentKey: key,
          componentId: node.componentId ?? null,
          role: node.role,
          labels: new Set(),
          locations: [],
        });
      }
      const group = groups.get(key);
      group.labels.add(`${node.role}/${node.label}`);
      group.locations.push(locationOf(end, node, byId));
    }
  }
  return [...groups.values()];
}

function buttonOptions(inventories, style) {
  const sections = new Set();
  const modals = [];
  const switches = [];
  for (const end of ['pc', 'mobile']) {
    const inv = inventories[end];
    if (!inv) continue;
    for (const node of clickNodes(inv)) {
      if (node.role === 'sec') {
        const number = Number(String(node.label).match(/^[0-9]+/)?.[0]);
        if (Number.isSafeInteger(number)) sections.add(number);
      }
      if (node.role === 'modal') modals.push(`modal/${node.label}`);
      if (node.role === 'switch') switches.push(`switch/${node.label}`);
    }
  }
  return [
    { id: 'open-link', label: '打开外链', extra: ['linkKey'] },
    { id: 'go-section', label: '跳到指定屏', suggested: '@sec=2', extra: ['section'], sections: [...sections].sort((a, b) => a - b) },
    { id: 'next-section', label: nextSectionOptions()[0].label, suggested: '@sec=next' },
    { id: 'open-modal', label: '打开弹窗', suggested: '@go=modal/名称', extra: ['modal'], modals: [...new Set(modals)] },
    // issue #236 决办：关闭弹窗与勾选切换是标准交互，不是外链；视频热区在弹窗内播放，地址走集中配置
    { id: 'close-modal', label: '关闭所在弹窗', suggested: '@action=close-modal', extra: ['modal'], modals: [...new Set(modals)] },
    { id: 'set-state', label: '设为指定状态', suggested: '@action=set-state', extra: ['target', 'property', 'value'] },
    // issue #236 决办：勾选框来回切换是显式的 toggle-state，与固定目标值的 set-state 分开
    { id: 'toggle-state', label: '切换选中状态（勾选框来回切换）', suggested: '@action=toggle-state', extra: ['target', 'property'], hint: 'target 填 self 表示每个实例切换自身；填 node: 或其他引用表示跨节点目标' },
    { id: 'play-video', label: '在弹窗内播放视频', suggested: '@action=play-video', extra: ['videoKey'] },
    { id: 'next-page', label: '轮播下一页', suggested: '@action=next-page', extra: ['switch'], switches: [...new Set(switches)] },
    { id: 'previous-page', label: '轮播上一页', suggested: '@action=previous-page', extra: ['switch'], switches: [...new Set(switches)] },
    { id: 'copy-text', label: '复制文字', suggested: '@action=copy', extra: ['value'] },
    { id: 'split', label: '分开回答' },
  ];
}

const MODAL_LANG_ORDER = ['cn', 'tw', 'en', 'jp', 'kr'];

function sameModalLangTargets(a, b) {
  if (!a || !b) return a === b;
  const norm = (value) => JSON.stringify(Object.entries(value.langTargets ?? {}).sort(([x], [y]) => x.localeCompare(y)));
  return norm(a) === norm(b);
}

export function detectModalLangTargets(buttonObject, inv, { nodeId = null } = {}) {
  if (!inv) return null;
  const byId = nodeById(inv);
  if (nodeId && ancestorsOf(byId.get(nodeId), byId).some((item) => item.role === 'modal')) return null;
  const langRe = /(?:^|[_\-\s/])(cn|tw|en|jp|kr)(?=[_\-\s/\u4e00-\u9fff]|$)/i;
  const groups = new Map();
  for (const node of clickNodes(inv)) {
    if (node.role !== 'modal' || !node.label) continue;
    const label = String(node.label);
    if (!langRe.test(label)) continue;
    const lang = langRe.exec(label)[1].toLowerCase();
    let stem = label.replace(/^(?:(?:pc|mobile)[_\-\s]?|m[_\-\s])/i, '');
    const hit = langRe.exec(stem);
    if (!hit) continue;
    const captureStart = hit.index + (hit[0].length - hit[1].length);
    stem = (stem.slice(0, captureStart) + stem.slice(hit.index + hit[0].length))
      .replace(/^[_\-\s/]+|[_\-\s/]+$/g, '');
    const keyword = stem.replace(/弹窗|弹层|弹框|modal|dialog/gi, '').replace(/\s+/g, '');
    if (keyword.length < 2) continue;
    const key = stem.toLowerCase();
    if (!groups.has(key)) groups.set(key, { stem, keyword, languages: new Map(), ambiguous: false });
    const group = groups.get(key);
    if (group.languages.has(lang)) {
      group.ambiguous = true;
      continue;
    }
    group.languages.set(lang, `modal/${label}`);
  }
  const btnLabel = String(buttonObject ?? '').replace(/^(btn|hot)\//, '');
  const matches = [...groups.values()].filter((group) => !group.ambiguous && group.languages.size >= 2
    && btnLabel.toLowerCase().includes(group.keyword.toLowerCase()));
  if (matches.length !== 1) return null;
  const [group] = matches;
  const langs = [...group.languages.keys()].sort((a, b) => {
    const ia = MODAL_LANG_ORDER.indexOf(a);
    const ib = MODAL_LANG_ORDER.indexOf(b);
    if (ia >= 0 && ib >= 0) return ia - ib;
    if (ia >= 0) return -1;
    if (ib >= 0) return 1;
    return a.localeCompare(b);
  });
  const langTargets = {};
  for (const lang of langs) langTargets[lang] = group.languages.get(lang);
  return { target: langTargets[langs[0]], langTargets };
}

function buttonActionCard(fields, style) {
  const suggestedLinkKey = suggestLinkKey(fields.object, style.style, style.keys);
  const modalSuggestion = fields.suggestedModalLangTargets ?? null;
  return card({
    type: 'button-action',
    ...fields,
    suggestedLinkKey,
    suggested: modalSuggestion
      ? suggestedButtonName(fields.object, 'open-modal', style.style, { modal: modalSuggestion.target })
      : suggestedButtonName(fields.object, 'open-link', style.style, { linkKey: suggestedLinkKey }),
    options: (fields.options || []).map((opt) => {
      if (opt.id === 'open-link') return { ...opt, suggested: `@link=${suggestedLinkKey}` };
      if (opt.id === 'open-modal' && modalSuggestion) {
        return { ...opt, suggestedTarget: modalSuggestion.target, suggestedLangTargets: modalSuggestion.langTargets };
      }
      return opt;
    }),
  });
}

function suggestedButtonName(object, choice, style, extras = {}) {
  if (choice === 'open-link') return `${object}@link=${extras.linkKey || suggestLinkKey(object, style)}`;
  if (choice === 'go-section') return `${object}@sec=${extras.section ?? 2}`;
  if (choice === 'next-section') return `${object}@sec=next`;
  if (choice === 'open-modal') return `${object}@go=${extras.modal || 'modal/名称'}`;
  if (choice === 'close-modal') return `${object}@action=close-modal`;
  if (choice === 'set-state') return `${object}@action=set-state`;
  if (choice === 'toggle-state') return `${object}@action=toggle-state`;
  if (choice === 'play-video') return `${object}@action=play-video`;
  if (choice === 'next-page') return `${object}@action=next-page`;
  if (choice === 'previous-page') return `${object}@action=previous-page`;
  if (choice === 'copy-text') return `${object}@action=copy`;
  return object;
}

export function buildButtonQuestions(inventories, {
  answeredKeys = new Set(),
  splitKeys = new Set(),
  crossEnd = {},
} = {}) {
  const style = linkKeyStyle(linkKeysInInventories(inventories));
  const options = buttonOptions(inventories, style.style);
  const out = [];
  const warnings = [];
  if (style.mixed) {
    warnings.push({
      kind: 'link-key-mixed',
      message: '同稿链接名中英混用',
      keys: style.keys,
    });
  }
  const groups = groupButtons(inventories);
  const byComponentId = new Map();
  for (const group of groups) {
    if (!group.componentId) continue;
    if (!byComponentId.has(group.componentId)) byComponentId.set(group.componentId, []);
    byComponentId.get(group.componentId).push(group);
  }

  const used = new Set();
  for (const group of groups) {
    if (used.has(group.componentKey)) continue;
    if (answeredKeys.has(group.componentKey) && !splitKeys.has(group.componentKey)) continue;
    const siblings = group.componentId ? byComponentId.get(group.componentId) : [group];
    const labels = new Set(siblings.flatMap((item) => [...item.labels]));
    const locations = siblings.flatMap((item) => item.locations);
    const ends = new Set(locations.map((item) => item.end));
    const crossKey = group.componentId ? `component:${group.componentId}` : group.componentKey;
    const verdict = crossEnd[crossKey];
    if (labels.size > 1 && ends.size > 1 && verdict !== 'same' && verdict !== 'different') {
      out.push(card({
        type: 'button-cross-end',
        object: [...labels].join(' / '),
        componentKey: crossKey,
        locations,
        options: [
          { id: 'same', label: '是同一按钮，共用答案' },
          { id: 'different', label: '不是同一按钮，分开回答' },
        ],
        suggested: [...labels][0],
        prompt: 'PC 与手机名称不同，是否视为同一按钮？',
      }));
      for (const item of siblings) used.add(item.componentKey);
      continue;
    }
    const merged = verdict === 'same' || (labels.size === 1 && siblings.length > 1 && verdict !== 'different');
    const active = merged ? siblings : [group];
    const activeLabels = new Set(active.flatMap((item) => [...item.labels]));
    const activeLocations = active.flatMap((item) => item.locations);
    for (const item of active) used.add(item.componentKey);
    const actionKey = merged ? crossKey : group.componentKey;
    if (answeredKeys.has(actionKey) && !splitKeys.has(actionKey) && !splitKeys.has(group.componentKey)) continue;
    const detections = activeLocations.map((loc) => ({
      loc,
      detected: detectModalLangTargets(loc.name.split('@')[0], inventories[loc.end], { nodeId: loc.nodeId }),
    }));
    const anyDetected = detections.some((item) => item.detected);
    const allSameDetected = detections.every((item) => sameModalLangTargets(item.detected, detections[0]?.detected ?? null));
    const autoSplit = activeLocations.length > 1 && anyDetected && !allSameDetected;
    if (splitKeys.has(actionKey) || splitKeys.has(group.componentKey) || autoSplit) {
      for (const { loc, detected } of detections) {
        const splitKey = `${actionKey}#${loc.nodeId}`;
        if (answeredKeys.has(splitKey)) continue;
        const object = loc.name.split('@')[0];
        out.push(buttonActionCard({
          object,
          componentKey: splitKey,
          locations: [loc],
          options,
          prompt: detected
            ? '这个按钮点了去哪？（已检测到同端多语言弹窗分流目标，请确认）'
            : '这个按钮点了去哪？',
          splitAllowed: false,
          ...(detected ? { suggestedModalLangTargets: detected } : {}),
        }, style));
      }
      continue;
    }
    const uniformDetected = detections.length && detections.every((item) => item.detected
      && sameModalLangTargets(item.detected, detections[0].detected)) ? detections[0].detected : null;
    const object = [...activeLabels][0];
    out.push(buttonActionCard({
      object,
      componentKey: actionKey,
      locations: activeLocations,
      options,
      prompt: uniformDetected
        ? '这个按钮点了去哪？（已检测到同端多语言弹窗分流目标，请确认）'
        : '这个按钮点了去哪？同组件出现的位置默认共用答案。',
      splitAllowed: activeLocations.length > 1,
      ...(uniformDetected ? { suggestedModalLangTargets: uniformDetected } : {}),
    }, style));
  }
  return { questions: out, warnings, style };
}

function childLists(node, inv) {
  const byId = nodeById(inv);
  return productNodes(inv).filter((child) => {
    if (child.role !== 'list') return false;
    return child.parentId === node.id || ancestorsOf(child, byId).some((item) => item.id === node.id);
  });
}

function childPanels(node, inv) {
  return productNodes(inv).filter((child) => child.parentId === node.id && ['grp', 'sec', 'item'].includes(child.role));
}

function variantPanelsOf(node, inv) {
  const rels = inv?.relations || [];
  const usedVariant = rels.find((r) => r.kind === 'instance-uses-variant' && r.from?.id === node.id)?.to?.id;
  const setId = usedVariant && rels.find((r) => r.kind === 'component-set-has-variant' && r.to?.id === usedVariant)?.from?.id;
  if (!setId) return [];
  const ids = rels.filter((r) => r.kind === 'component-set-has-variant' && r.from?.id === setId && r.to?.id).map((r) => r.to.id);
  return ids.map((id) => ({ id, isVariant: true }));
}

export function buildCarouselQuestions(inventories, { answeredKeys = new Set() } = {}) {
  const out = [];
  const designProblems = [];
  const seen = new Set();
  for (const end of ['pc', 'mobile']) {
    const inv = inventories[end];
    if (!inv) continue;
    const byId = nodeById(inv);
    for (const node of productNodes(inv)) {
      if (node.role !== 'switch') continue;
      if (node.pagination) continue;
      const key = componentKeyOf(node);
      if (answeredKeys.has(key) || seen.has(key)) continue;
      seen.add(key);
      const lists = childLists(node, inv);
      const directPanels = childPanels(node, inv);
      const panels = directPanels.length >= 2 ? directPanels : variantPanelsOf(node, inv);
      const object = `switch/${node.label}`;
      const loc = locationOf(end, node, byId);
      if (lists.length === 0 && panels.length < 2) {
        designProblems.push({
          end,
          section: loc.section,
          nodeId: node.id,
          object,
          missing: `轮播 ${object} 下没有可绑定的 list 或整屏面板。建议在 switch 内用 list/条目 + item/卡 组织卡片翻页，或用 grp/面板 做整屏分页内容。`,
          suggested: `${object}\n  list/条目\n    item/卡@template`,
        });
        continue;
      }
      const autoList = lists.length === 1 ? `list/${lists[0].label}` : null;
      const autoKind = lists.length === 1 ? 'cards' : 'panels';
      out.push(card({
        type: 'carousel',
        object,
        componentKey: key,
        locations: [loc],
        options: [
          { id: 'cards', label: '按卡片翻页', extra: ['list', 'perPage'] },
          { id: 'panels', label: '整屏/整块翻页', extra: ['panels'] },
        ],
        suggested: autoKind === 'cards'
          ? `${object} 卡片分页 list=${autoList} perPage={pc:1,mobile:1}`
          : `${object} 整屏分页 panels=${panels.map((item) => (item.isVariant ? `node:${item.id}` : `${item.role}/${item.label}`)).join(',')}`,
        prompt: '这个轮播控制哪一块？换整屏还是卡片？PC/手机每页几张？默认不自动播放。',
        splitAllowed: false,
      }));
    }
  }
  return { questions: out, designProblems };
}

export function buildTabQuestions(inventories, { answeredKeys = new Set() } = {}) {
  const out = [];
  const designProblems = [];
  const seen = new Set();
  for (const end of ['pc', 'mobile']) {
    const inv = inventories[end];
    if (!inv) continue;
    const byId = nodeById(inv);
    for (const node of productNodes(inv)) {
      if (node.role !== 'tab') continue;
      const params = node.params || {};
      if (params.for) continue;
      const structural = ancestorsOf(node, byId).find((item) => item.role === 'switch');
      if (structural) continue;
      const linked = (inv.relations || []).some((rel) => rel.kind === 'tab' && rel.status === 'determined' && rel.from?.id === node.id);
      if (linked) continue;
      const key = componentKeyOf(node);
      if (answeredKeys.has(key) || seen.has(key)) continue;
      seen.add(key);
      const loc = locationOf(end, node, byId);
      const object = `tab/${node.label}`;
      const switches = productNodes(inv).filter((item) => item.role === 'switch');
      if (!switches.length) {
        designProblems.push({
          end,
          section: loc.section,
          nodeId: node.id,
          object,
          missing: `标签 ${object} 找不到可对应的 switch。建议把 tab 放进 switch 内，或命名 @for=switch/名称。`,
          suggested: `${object}@for=switch/名称`,
        });
        continue;
      }
      out.push(card({
        type: 'tab',
        object,
        componentKey: key,
        locations: [loc],
        options: switches.map((item) => ({ id: `node:${item.id}`, label: `switch/${item.label}` })),
        suggested: `tab/${node.label}@for=switch/${switches[0].label}`,
        prompt: '这个标签对应哪块内容？',
        splitAllowed: false,
      }));
    }
  }
  return { questions: out, designProblems };
}

// 语言可见性卡（issue #253）：稿上带 @lang= 语言声明的运行时节点，问人它在哪些
// 语言不出现。@lang 本身只是语言声明，不自动等于隐藏——必须人确认；答案写进
// config.bindings 的 visibility.hiddenInLocales，E 多语言制作按它排除节点与弹层。
export function buildVisibilityQuestions(inventories, { answeredRefs = new Set(), baseLanguage = 'cn' } = {}) {
  const out = [];
  const seen = new Set();
  for (const end of ['pc', 'mobile']) {
    const inv = inventories[end];
    if (!inv) continue;
    const byId = nodeById(inv);
    for (const node of clickNodes(inv)) {
      // 候选口径：语言声明覆盖基础语言的非 img 节点（如适龄徽章 @lang=cn）。
      // langs 不含基础语言的是「外语专属」节点——它们根本不进入简中成品，
      // 外语页天然没有它，不存在可见性问题，不发卡。
      if (!node.langs?.length || !node.langs.includes(baseLanguage) || !node.role || node.role === 'img') continue;
      if (!node.id || seen.has(node.id)) continue;
      const scope = String(node.scope || 'page');
      if (scope.startsWith('component')) continue;
      if (answeredRefs.has('node:' + node.id)) continue;
      seen.add(node.id);
      // 建议答案从声明直读：langs 声明的就是它出现的语言，其余语言隐藏。
      const hidden = ['cn','tw','en','jp','kr'].filter((lang) => !node.langs.includes(lang) && lang !== baseLanguage);
      out.push(card({
        type: 'language-visibility',
        object: node.name || `${node.role}/${node.label}`,
        componentKey: 'node:' + node.id,
        locations: [locationOf(end, node, byId)],
        options: [
          { id: 'visible-everywhere', label: '所有语言都显示' },
          { id: 'hide-in-locales', label: '在部分语言隐藏', extra: ['hiddenInLocales'] },
        ],
        suggested: hidden.length ? `hide-in-locales: ${hidden.join(',')}` : 'visible-everywhere',
        prompt: '这个节点带语言声明，它在哪些语言不出现？（简中页不受影响；隐藏会连它打开的弹窗一起隐藏）',
      }));
    }
  }
  return { questions: out };
}

export function numberCards(questions) {
  return questions.map((item, index) => ({
    id: `q-${String(index + 1).padStart(3, '0')}`,
    ...item,
  }));
}
