import { panelBindingProjection } from './panel-bindings.mjs';
import { LANG_CODES } from './validate-inputs.mjs';
import { allNodesOf } from '../../figma-naming/tool/src/inventory.mjs';
import { canonicalJson, sha256Hex } from './canonical.mjs';
import { parseDataPath } from '../../figma-naming/tool/src/onepage/paths.mjs';
import { ancestorsOf } from './inventory-walk.mjs';
import { analyzeTabSwitch, resolveTabControl, TAB_VARIANT_MISMATCH } from './tab-switch-binding.mjs';

export const OBLIGATIONS_SCHEMA = 'onepage-obligations/v1';
export const OBLIGATIONS_RULE = 'onepage.obligations.v1';
const ref = (node) => node ? { id:node.id, scope:node.scope ?? 'page' } : null;
const number = (node) => Number.parseInt(node?.label, 10) || null;
const valueOf = (variant) => String(variant?.name ?? '').split('=').at(-1).trim();
const visible = (node) => node.status === 'determined' && node.designVisible !== false;
const prompts = {
  'navigation-target':'请逐项确认导航目标。重复或漏掉的目标不能按按钮顺序推断。',
  'navigation-selection':'请确认当前屏高亮及对应选中素材。',
  'next-section':'请确认这枚向下箭头是点击翻屏，还是纯装饰并播放下滑提示动效。',
  'variant-action':'请确认变体中的控件动作。',
  'language-action':'请确认每个语言入口的语种与独立链接键。',
  'external-link':'请确认目的身份与独立链接键。待填地址请明确留空。',
  'video-link':'请确认视频链接字段及各语言缺值提示。',
  'panel-data':'请确认该面板的业务字段、槽位与路径，或确认该面板为静态。',
  'indicator':'请确认指示条归属及静态装饰或可点击切换。',
  'list-empty':'请确认列表成功返回空数组时的空态。',
  'section-visibility':'请确认是否需要整屏显示开关及同步隐藏的导航。',
  'logical-state':'请确认变体逻辑键与激活入口。',
};
export function isTestUrl(value) {
  if (typeof value !== 'string') return false;
  try {
    const host = new URL(value).hostname.toLowerCase().replace(/\.$/, '');
    return /(?:^|\.)(?:example\.(?:com|net|org)|test|invalid|localhost)$/.test(host);
  } catch { return false; }
}
const dataPath = (value) => {
  if (typeof value !== 'string') return false;
  try { return parseDataPath(value).tokens.length > 0; } catch { return false; }
};
const nested = (nodes, owner) => nodes.filter((node) => node.scope === owner.scope
  && (node.parentId === owner.id || node.ancestorIds?.includes(owner.id)));

export function deriveObligations({ inventories, scope, config = {}, upstream = {}, frozenPackSha256 = null }) {
  const obligations = [];
  for (const [end, inventory] of Object.entries(inventories).sort(([a],[b]) => a.localeCompare(b))) {
    const nodes = allNodesOf(inventory);
    const byId = new Map(nodes.map((node) => [node.id,node]));
    const page = (inventory.nodes ?? []).filter(visible);
    const sections = page.filter((node) => node.role === 'sec');
    const relations = (inventory.relations ?? []).filter((row) => row.status === 'determined');
    const sourceSection = (node) => node?.role === 'sec' ? node : node && ancestorsOf(node,byId).find((parent) => parent.role === 'sec');
    const variant = (node) => relations.find((row) => row.kind === 'instance-uses-variant' && row.from.id === node.id)?.to;
    const variantSets = new Map((inventory.attachments?.componentSets ?? []).map((set) => [set.id,set]));
    const sourceOf = (node) => variant(node) ?? ref(node);
    const add = (kind, node, status, evidence, contract = null, screen = sourceSection(node), discriminator = null) => {
      const subject = ref(node);
      const id = kind + ':' + sha256Hex([end,subject,discriminator]).slice(0,24);
      const confirmation = config.dataContract?.obligations?.[id];
      const basis = sha256Hex({scopeVersion:scope.scopeVersion,kind,end,subject,evidence});
      if ((status === 'needs_b2' || ['next-section','navigation-selection'].includes(kind)) && confirmation?.basis === basis) {
        const decision = validatedDecision(kind, confirmation.value, evidence, scope.languages ?? []);
        if (decision) {
          status = decision.status;
          contract = decision.contract;
          evidence = { ...evidence, confirmation:{ basis, value:confirmation.value } };
        }
      }
      obligations.push({ id, kind, end, screen:ref(screen), subject, status, basis, evidence, contract });
    };

    const navGroups = Map.groupBy(nodes.filter((node) => visible(node) && (node.params?.sec && node.params.sec !== 'next'
      || node.action?.type === 'go-section')), (node) => node.parentId);
    const navigation = [];
    for (const [parentId, controls] of navGroups) {
      const targetOf = (node) => node.action?.target?.id ?? sections.find((section) => number(section) === Number(node.params?.sec))?.id ?? null;
      const counts = Map.groupBy(controls,targetOf);
      const missing = sections.filter((section) => !counts.has(section.id)).map(ref);
      const expectedAll = controls.length >= sections.length && sections.length > 1;
      for (const control of controls) {
        const target = sections.find((section) => section.id === targetOf(control));
        const host = sourceSection(control);
        const used = variant(control);
        const set = variantSets.get(used?.componentSetId);
        const variants = (set?.variants ?? []).filter((item) => /^(highlight|selected|active|on|选中|高亮)$/i.test(valueOf(item)));
        const selected = variants.length === 1 ? variants[0] : null;
        const art = selected && {id:selected.id,scope:used.scope};
        const selectedHere = selected ? selected.id === used.id : null;
        const duplicate = (counts.get(targetOf(control))?.length ?? 0) > 1;
        const scopeTargets = sections.map(ref);
        const evidence = { group:ref(byId.get(parentId)), target:ref(target), duplicate, missing:expectedAll ? missing : [], candidates:scopeTargets };
        const targetOK = Boolean(target && !duplicate );
        add('navigation-target',control,targetOK ? 'determined' : 'needs_b2',evidence,targetOK ? {target:ref(target)} : null);
        navigation.push({control:ref(control),target:ref(target)});
        if (selected || host && expectedAll) {
          const selectionOK = Boolean(target && art && host && selectedHere === (target.id === host.id));
          add('navigation-selection',control,selectionOK ? 'determined' : 'needs_b2',
            { ...evidence, current:ref(host), used:used ?? null, selectedArt:art, selectedHere },
            selectionOK ? { target:ref(target), selectedArt:art } : null);
        }
      }
    }

    for (const section of sections) {
      const children = nested(page,section);
      const arrows = children.filter((node) => node.action?.type === 'next-section' || node.params?.sec === 'next'
        || /向下箭头|下滑.*箭头|下翻|下一屏|scroll[ -]?down|arrow[ -]?down/i.test(node.label ?? node.name ?? ''));
      for (const arrow of arrows) {
        const declared = arrow.action?.type === 'next-section' || arrow.params?.sec === 'next';
        add('next-section',arrow,declared ? 'determined' : 'needs_b2',
          { declaration:arrow.name ?? null, order:sections.slice().sort((a,b) => number(a)-number(b)).map(ref) },
          declared ? {action:'next-section',visibleOnly:true,last:'home'} : null);
      }
      const binding = section.bindings?.show;
      add('section-visibility',section,binding ? 'determined' : frozenPackSha256 ? 'needs_b2' : 'not_applicable',
        { declaration:binding ?? null, screenName:section.name ?? null, navigation:navigation.filter(({target}) => target?.id === section.id) },
        binding ? {binding,hideNavigation:true} : null);
    }

    const linkNodes = nodes.filter((node) => visible(node) && node.action?.type === 'open-link');
    const byKey = Map.groupBy(linkNodes,(node) => node.action.key);
    for (const node of linkNodes) {
      const parents = ancestorsOf(node,byId);
      const language = parents.some((parent) => parent.role === 'dropmenu') || /语言|language|locale/i.test(node.label ?? node.name ?? '');
      const social = /社媒|社交|social/i.test([node,...parents.slice(0,2)].map((item) => item.label ?? item.name).join(' '));
      const key = node.action.key ?? null;
      const semantic = node.langs?.length === 1 ? node.langs[0] : null;
      const source = sourceOf(node);
      const equals = (other) => canonicalJson(sourceOf(other)) === canonicalJson(source)
        && canonicalJson(other.langs ?? []) === canonicalJson(node.langs ?? []);
      const ambiguous = (language || social) && (byKey.get(key) ?? []).some((other) => !equals(other));
      const testUrl = isTestUrl(node.action.url);
      const directIdentity = !social || Boolean(node.action.identity || config.links?.[key]?.identity);
      const ok = Boolean(key && !ambiguous && !testUrl && directIdentity && (!language || semantic));
      add(language ? 'language-action' : 'external-link',node,ok ? 'determined' : 'needs_b2',
        {key,source,identity:semantic,social,ambiguous,testUrl,urlDigest:sha256Hex(node.action.url ?? null),validLanguages:language ? LANG_CODES : scope.languages ?? []},
        ok ? {key,url:node.action.url,language:semantic,identity:config.links?.[key]?.identity ?? semantic} : null);
    }

    const tabAnalyses = new Map();
    const tabAnalysisFor = (owner) => {
      if (!tabAnalyses.has(owner.id)) {
        const link = relations.find((row) => row.kind === 'tab' && row.to?.id === owner.id);
        const analysis = link && owner.pagination?.kind === 'panels'
          ? analyzeTabSwitch(inventory, owner, link.from)
          : null;
        tabAnalyses.set(owner.id, { link, analysis });
      }
      return tabAnalyses.get(owner.id);
    };

    for (const owner of page.filter((node) => node.pagination?.kind === 'panels' || node.role === 'dropmenu')) {
      const source = variant(owner);
      const set = variantSets.get(source?.componentSetId);
      const panelRefs = owner.pagination?.panels ?? (set?.variants ?? []).map((item) => ({id:item.id,scope:source.scope}));
      const defaultId = source?.id ?? panelRefs[0]?.id;
      const keyOfPanel = (id) => valueOf(set?.variants?.find((item) => item.id === id) ?? byId.get(id));
      const keys = Map.groupBy(panelRefs,(item) => keyOfPanel(item.id));
      const defaultFields = nested(nodes,owner).filter((node) => node.bindings?.field || node.dataBinding);
      for (const panelRef of panelRefs) {
        const panel = byId.get(panelRef.id);
        if (!panel) {
          add('logical-state',owner,'needs_b2',{panel:panelRef},null,sourceSection(owner),panelRef.id);
          continue;
        }
        const logicalKey = keyOfPanel(panel.id);
        const declaration = (config.dataContract?.c2?.tabs ?? []).find((item) => item.end === end
          && item.switchId === owner.id && item.panelId === panel.id);
        const tab = byId.get(declaration?.tabId);
        const state = {owner:ref(owner),panel:ref(panel),logicalKey,initial:panel.id === defaultId,
          activator:owner.role === 'dropmenu' ? {kind:'toggle',control:ref(owner)}
            : tab ? {kind:'tab',control:ref(tab)} : {kind:'pagination',owner:ref(owner)} };
        const stable = Boolean(logicalKey && keys.get(logicalKey)?.length === 1 && panelRefs.some((item) => item.id === defaultId));
        add('logical-state',panel,stable ? 'determined' : 'needs_b2',state,stable ? state : null,sourceSection(owner),owner.id);
        const content = nested(nodes,panel).filter(visible);
        const declaredFields = content.filter((node) => node.bindings?.field || node.dataBinding || node.params?.field || node.params?.data);
        const fields = (state.initial && defaultFields.length ? defaultFields : declaredFields)
          .map((node) => ({node:ref(node), field:node.bindings?.field ?? null, data:node.dataBinding ?? null,
            declaration:node.params?.field ?? node.params?.data ?? null}));
        const unresolvedFields = fields.filter((field) => !field.field && !field.data);
        if (owner.role !== 'dropmenu') {
          const possible = content.filter((node) => node.role === 'dyn' || node.role === 'item' || node.dataBinding
            || node.params?.field || node.params?.data || /待定|待公布|placeholder|\bTBD\b/i.test(node.text?.characters ?? ''));
          const needs = unresolvedFields.length > 0 || !fields.length && (possible.length > 0 || !state.initial && defaultFields.length > 0);
          const candidates = content.filter((node) => possible.includes(node) || needs && ['copy','img','btn','hot'].includes(node.role));
          const projection = needs ? panelBindingProjection(nested(nodes,panel).filter(node => node.designVisible !== false && node.visible !== false),defaultFields) : null;
          add('panel-data',panel, needs ? 'needs_b2' : fields.length ? 'determined' : 'not_applicable',
            {...state,candidates:candidates.map(ref),fields,...(projection ? {projection} : {})},!needs && fields.length ? {fields} : null,sourceSection(owner),owner.id);
        }
        for (const control of content.filter((node) => ['btn','hot'].includes(node.role))) {
          const from = control.action ? control : byId.get(variant(control)?.id);
          const language = owner.role === 'dropmenu' && obligations.find(row => row.end === end
            && row.kind === 'language-action' && row.status === 'determined'
            && row.subject.id === control.id && row.subject.scope === control.scope);
          const action = language ? {type:'open-link',key:language.contract.key,url:language.contract.url} : from?.action;
          const boundTab = relations.find((row) => row.kind === 'tab' && row.from.id === control.id);
          const safe = action && !(action.type === 'open-link' && (isTestUrl(action.url) || !action.key));
          // tab/ 页签项：按钮对象名等于 switch 组件集变体属性值，目标面板由此唯一确定
          // （consumer-assumptions.md A4 / 已确认决定 6/7），不再问人；对不上、多重命中或
          // 内嵌页签条变体一致性校验失败时照旧出卡并写明原因（TAB_VARIANT_MISMATCH）。
          const tabInfo = owner.role !== 'dropmenu' ? tabAnalysisFor(owner) : null;
          // 只有 switch 组件集内含 tab/ 页签条时才按页签处理；没有 tab/ 页签条的 switch
          // （如有视频/空状态这类数据状态变体）不进入 tab 对应，也不报 TAB_VARIANT_MISMATCH。
          const tabResolution = !language && !safe && !boundTab && tabInfo?.analysis?.hasEmbeddedTab
            ? resolveTabControl(inventory, owner, control, tabInfo.analysis)
            : null;
          const switchTab = tabResolution?.resolvable
            ? {action:{type:'switch-tab',panel:tabResolution.target,owner:ref(owner),source:'component-set:variant-state'}} : null;
          const declared = safe ? {action} : switchTab ?? (boundTab ? {action:{type:'activate-tab',owner:boundTab.to}} : null);
          const label = control.label?.replace(/(?:切换)?按钮$/u,'').trim();
          const choices = !declared && owner.role !== 'dropmenu' ? {
            tabs:control.ancestorIds?.some(id => byId.get(id)?.role === 'tab') && label
              ? panelRefs.filter(ref => keyOfPanel(ref.id) === label && keys.get(label)?.length === 1) : [],
            pagination:owner.pagination?.kind === 'panels' && control.role === 'btn' ? ref(owner) : null,
          } : null;
          const tabEvidence = tabResolution ? {
            tabBinding: {
              code: tabResolution.resolvable ? null : TAB_VARIANT_MISMATCH,
              buttonName: tabResolution.name,
              leafId: tabResolution.leafId,
              tabInstance: tabResolution.tabInstanceId ? {id:tabResolution.tabInstanceId,scope:control.scope} : null,
              target: tabResolution.target,
              reason: tabResolution.reason,
              markerOk: tabResolution.markerOk,
              consistency: tabInfo.analysis.consistency,
            },
          } : {};
          add('variant-action',control,declared ? 'determined' : 'needs_b2',
            {...state,identity:sourceOf(control),action:safe ? action : null,...(choices ? {choices} : {}),...tabEvidence},
            declared,sourceSection(owner),[owner.id,panel.id]);
        }
      }
    }

    for (const indicator of nodes.filter((node) => visible(node) && node.role === 'ind')) {
      const ownerRef = relations.find((row) => row.kind === 'ind' && row.from.id === indicator.id)?.to;
      const owner = byId.get(ownerRef?.id);
      const action = indicator.action;
      const mode = indicator.indicatorMode ?? indicator.params?.indicator ?? (action ? 'interactive' : null);
      const definition = String(indicator.scope).startsWith('component-set:');
      const candidates = definition ? page.filter(node => node.pagination?.kind === 'panels'
        && node.pagination.panels.some(panel => panel.scope === indicator.scope && indicator.ancestorIds?.includes(panel.id))
        && variant(node)?.scope === indicator.scope)
        : page.filter(node => node.pagination && sourceSection(node)?.id === sourceSection(indicator)?.id);
      add('indicator',indicator,owner?.pagination && mode ? 'determined' : 'needs_b2',
        {owner:ownerRef ?? null,mode,owners:candidates.map(ref)},
        owner?.pagination && mode ? {owner:ownerRef,mode} : null);
    }
    for (const list of page.filter((node) => node.dataBinding?.kind === 'list')) {
      const descendants = nested(page,list);
      const owner = page.find((node) => node.pagination?.list?.id === list.id);
      const empty = relations.filter((row) => row.kind === 'empty' && [list.id,owner?.id].includes(row.to.id)).map((row) => row.from);
      if (empty.length || owner) add('list-empty',list,empty.length === 1 ? 'determined' : 'needs_b2',
        {owner:ref(owner),empty,successOnly:true},empty.length === 1 ? {node:empty[0],successOnly:true} : null);
      if (!/视频|影片|\bvideos?\b/i.test([list.name,owner?.name,sourceSection(list)?.name].join(' '))) continue;
      const receivers = descendants.filter((node) => node.bindings?.field?.target === 'link');
      const localized = receivers.length && receivers.every((node) => node.bindings.field.missingMessage
        && (scope.languages ?? []).every((language) => node.bindings.field.missingMessage[language]));
      add('video-link',list,localized ? 'determined' : 'needs_b2',
        {receivers:receivers.map((node) => ({node:ref(node),field:node.bindings.field})),languages:scope.languages ?? []},
        localized ? {receivers:receivers.map((node) => ({node:ref(node),field:node.bindings.field}))} : null);
    }
  }
  const navContracts = Map.groupBy(obligations.filter((row) => row.kind === 'navigation-target' && row.evidence.group),
    (row) => canonicalJson([row.end,row.evidence.group]));
  for (const rows of navContracts.values()) {
    const targets = Map.groupBy(rows.filter((row) => row.contract?.target), (row) => row.contract.target.id);
    for (const duplicates of targets.values()) if (duplicates.length > 1) {
      for (const row of duplicates) {
        row.status = 'needs_b2';
        row.contract = null;
        row.evidence = { ...row.evidence, confirmedTargetConflict:true };
      }
    }
  }
  for (const row of obligations.filter((item) => item.kind === 'navigation-selection' && item.contract)) {
    const target = obligations.find((item) => item.kind === 'navigation-target'
      && item.end === row.end && canonicalJson(item.subject) === canonicalJson(row.subject))?.contract?.target;
    if (target && row.contract.target.id === target.id) continue;
    row.status = 'needs_b2';
    row.contract = null;
  }
  const destinations = Map.groupBy(obligations.filter((row) => ['external-link','language-action'].includes(row.kind)
    && row.status === 'determined'), (row) => row.contract.key);
  for (const rows of destinations.values()) {
    const names = new Set(rows.map((row) => row.contract.identity ?? row.contract.language).filter(Boolean));
    if (names.size <= 1) continue;
    for (const row of rows) {
      row.status = 'needs_b2';
      row.contract = null;
      row.evidence = { ...row.evidence, conflictingIdentities:[...names].sort() };
    }
  }
  obligations.sort((a,b) => a.id.localeCompare(b.id));
  if (new Set(obligations.map(({id}) => id)).size !== obligations.length) throw new Error('义务身份重复');
  const body = { schema:OBLIGATIONS_SCHEMA, ruleVersion:OBLIGATIONS_RULE, source:{
    scopeVersion:scope.scopeVersion, fileVersion:scope.fileVersion, b1Version:upstream.b1?.version ?? null,
    b2Version:upstream.b2?.version ?? null, frozenPackSha256,
  }, obligations };
  return { ...body, digest:sha256Hex(body) };
}

const matches = (items, id) => items?.find((item) => item.id === id);
const word = (value) => typeof value === 'string' && value.trim().length > 0;
function validatedDecision(kind, value, facts, languages) {
  if (!value || typeof value !== 'object') return null;
  let contract;
  switch (kind) {
    case 'navigation-target': {
      const target = matches(facts.candidates,value.target);
      if (target) contract = {target};
      break;
    }
    case 'navigation-selection':
      {
        const target = matches(facts.candidates,value.target);
        if (target && facts.selectedArt?.id === value.selectedArt) contract = {target,selectedArt:facts.selectedArt};
      }
      break;
    case 'next-section':
      if (value.action === 'next-section') contract = {action:value.action,visibleOnly:true,last:'home'};
      if (value.action === 'decorative' && value.motion === 'scroll-cue') contract = {action:value.action,motion:value.motion};
      break;
    case 'section-visibility':
      if (value.applicable === false && word(value.reason)) return {status:'not_applicable',contract:{reason:value.reason}};
      if (value.applicable === true && dataPath(value.path)) contract = {path:value.path,hideNavigation:true};
      break;
    case 'external-link': case 'language-action': {
      if (!word(value.key) || !word(value.identity) || (kind === 'language-action' && !LANG_CODES.includes(value.identity))) break;
      try {
        if (value.url !== null) {
          const url = new URL(value.url);
          if (!['http:','https:'].includes(url.protocol) || url.username || url.password || isTestUrl(value.url)) break;
        }
        contract = {key:value.key,identity:value.identity,url:value.url};
      } catch {}
      break;
    }
    case 'indicator': {
      const owner = matches(facts.owners,value.owner) ?? (facts.owner?.id === value.owner ? facts.owner : null);
      if (owner && ['static','interactive','clickable'].includes(value.mode)) contract = {owner,mode:value.mode === 'clickable' ? 'interactive' : value.mode};
      break;
    }
    case 'video-link':
      if (dataPath(value.path) && languages.every((language) => word(value.missingMessage?.[language]))) contract = {path:value.path,missingMessage:value.missingMessage};
      break;
    case 'panel-data':
      if (value.static === true && word(value.reason)) return {status:'not_applicable',contract:{reason:value.reason}};
      if (value.bindings === 'same-structure' && facts.projection?.fields?.length) contract = facts.projection;
      if (!contract && Array.isArray(value.fields) && value.fields.length && value.fields.every((row) => matches(facts.candidates,row.nodeId) && dataPath(row.path))
        && new Set(value.fields.map((row) => row.nodeId)).size === value.fields.length) contract = {fields:value.fields};
      break;
    case 'list-empty':
      if (word(value.text) && value.successOnly === true) contract = {text:value.text,successOnly:true};
      break;
    case 'logical-state':
      if (word(value.logicalKey) && facts.activator) contract = {logicalKey:value.logicalKey,activator:facts.activator,panel:facts.panel};
      break;
    case 'variant-action':
      if (value.action === 'open-link' && word(value.key) && value.url === null) contract = {action:{type:'open-link',key:value.key,url:null}};
      if (value.action === 'switch-tab') {
        const panel = matches(facts.choices?.tabs,value.panel);
        if (panel) contract = {action:{type:'switch-tab',panel,owner:facts.owner}};
      }
      if (['previous-page','next-page'].includes(value.action) && facts.choices?.pagination?.id === value.owner) {
        contract = {action:{type:value.action,target:facts.choices.pagination}};
      }
      if (value.action === 'decorative' && facts.choices && word(value.reason)) contract = {action:{type:'decorative',reason:value.reason}};
      break;
  }
  return contract ? {status:'determined',contract} : null;
}

export function nextSectionOptions() {
  return [
    {id:'next-section',label:'点击翻到下一屏',value:{action:'next-section'}},
    {id:'decorative',label:'纯装饰，播放下滑提示动效',value:{action:'decorative',motion:'scroll-cue'}},
  ];
}

export function obligationCards({ obligations }) {
  return obligations.filter(({status}) => status === 'needs_b2').map((item) => ({
    id:item.id, type:'obligation', componentKey:'obligation:' + item.id, object:item.kind, obligationId:item.id, options:item.kind === 'next-section' ? nextSectionOptions() : [], suggested:null,
    prompt:prompts[item.kind], evidence:item.evidence, basis:item.basis,
    locations:[{end:item.end,nodeId:item.subject?.id ?? null,scope:item.subject?.scope ?? null,screen:item.screen}],
    fingerprint:sha256Hex(item),
  }));
}

export function checkObligationAnswer(card, value, languages) {
  return Boolean(validatedDecision(card.object,value,card.evidence,languages));
}

export function diffObligations(previous, next, affectedNodes = []) {
  const old = new Map(previous.obligations.map((row) => [row.id,row]));
  const current = new Map(next.obligations.map((row) => [row.id,row]));
  const mentions = (value,id) => value && typeof value === 'object'
    && (value.id === id || Object.values(value).some((child) => mentions(child,id)));
  const changed = [...new Set([...old.keys(),...current.keys()])].sort().flatMap((id) => {
    const before = old.get(id), after = current.get(id);
    const impact = affectedNodes.some((change) => [before,after].some((row) => row?.end === change.end
      && mentions(row,change.nodeId)));
    return impact || canonicalJson(before ?? null) !== canonicalJson(after ?? null)
      ? [{id,before:before ?? null,after:after ?? null}] : [];
  });
  const invalidated = new Map();
  for (const item of changed) for (const row of [item.before,item.after].filter(Boolean)) {
    const state = {end:row.end,screen:row.screen,logicalKey:row.evidence.logicalKey ?? null};
    invalidated.set(canonicalJson(state),state);
  }
  return { ruleVersion:OBLIGATIONS_RULE, previousDigest:previous.digest, nextDigest:next.digest, changed, invalidated:[...invalidated.values()] };
}
