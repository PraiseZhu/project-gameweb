import { panelBindingProjection } from './panel-bindings.mjs';
import { LANG_CODES } from './validate-inputs.mjs';
import { allNodesOf } from '../../figma-naming/tool/src/inventory.mjs';
import { canonicalJson, sha256Hex } from './canonical.mjs';
import { parseDataPath } from '../../figma-naming/tool/src/onepage/paths.mjs';
import { ancestorsOf, scopeNodes } from './inventory-walk.mjs';
import { analyzeTabSwitch, resolveTabControl, TAB_VARIANT_MISMATCH } from './tab-switch-binding.mjs';
import { langCodeOf, localeOfSelfName } from '../../figma-naming/tool/src/onepage/language-selfnames.mjs';

// 语言行独立链接键：renderer（c-page-render.mjs）与义务派生共用这一份实现。
// 口径：稳定的「定义空间源链」而非页实例展平位置——展平页实例后代 id 形如
// I<最外层页实例>;<定义空间源链>，源链本身不含位置信息，同一组件在多个 dropmenu
// 位置（导航条、页脚等）的同一行必须归并成同一个 key（Issue #221 (a)）。
// 归一规则：页实例展平 id 剥掉 I<owner>; 首段；定义空间扁平 id 剥掉前导 I。
// 两侧都对任何输入跑同一份归一，不需要调用方先判断传的是源节点还是展平节点。
function languageSourceChain(id) {
  let chain = String(id ?? '');
  if (!chain) return chain;
  if (chain.startsWith('I')) {
    const firstSep = chain.indexOf(';');
    if (firstSep < 0) return chain.replace(/^I/, '');
    // 页实例展平后代：首段是最外层页实例 owner，剥掉后就是定义空间源链
    //（源链里的嵌套副本段不带 I 前缀；若有则一并剥掉，与定义空间扁平 id 对齐）。
    chain = chain.slice(firstSep + 1).replace(/^I/, '');
  }
  return chain;
}
export function languageLinkKey(nodeRef) {
  if (!nodeRef) return null;
  const id = Array.isArray(nodeRef) ? nodeRef[1] : nodeRef.id;
  const chain = languageSourceChain(id);
  if (!chain) return null;
  return 'language-' + sha256Hex(chain).slice(0, 16);
}
// 展平页实例后代引用：I<owner>;<leaf>，与 inventory 展平规则、renderer 渲染对象同口径。
export function flattenedRef(ownerId, leafId, scope = 'page') {
  return { id: 'I' + ownerId + ';' + leafId, scope };
}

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

/** 社媒归并分组键 [end, key, source 变体, langs]。obligations 归并、c-page-render 兑底、
 *  冲突判定共用同一把：不同 source/语言的同键实例互不构成歧义，兑底也不会跨组拿合同。
 *  sourceVariant 由调用方按清单关系解析（obligations 内是 sourceOf(node)，渲染侧是 instance-uses-variant 的 to）。 */
export function socialGroupKeyOf(end, node, sourceVariant) {
  // langs 规范化：去重 + 按规范 LANG_CODES 顺序（cn/tw/en/jp/kr）排序，未知值稳定排在后。
  // ['cn','en'] 与 ['en','cn'] 语义相同不得拆成两组；undefined 与 [] 同为「无语言声明」。
  const order = new Map(LANG_CODES.map((code, index) => [code, index]));
  const rank = (value) => order.get(value) ?? LANG_CODES.length;
  const langs = [...new Set(node?.langs ?? [])]
    .sort((a, b) => (rank(a) - rank(b)) || String(a).localeCompare(String(b)));
  return canonicalJson([end,node?.action?.key ?? null,sourceVariant ?? null,langs]);
}

/** 义务行的全体成员引用：归并行的 evidence.instances，未归并回退主体。
 *  obligations / c-page-render / source-audit 三处共用同一份，不各写一套。 */
export function obligationMemberRefs(row) {
  return row?.evidence?.instances?.length ? row.evidence.instances : [row?.subject].filter(Boolean);
}

export const indicatorKey = (ref) => JSON.stringify([ref?.scope,ref?.id]);

// 每端独立取证。组件集内的实例和更深层组件仍需检查。
export function indicatorDefinitionKeys(inventory) {
  const keys = new Set();
  for (const set of inventory?.attachments?.componentSets ?? []) {
    if (typeof set.id !== 'string' || !set.id || !Array.isArray(set.nodes)) continue;
    const scope = 'component-set:' + set.id;
    const root = set.nodes.find(node => node.scope === scope && node.id === set.id);
    if (root?.type !== 'COMPONENT_SET' || root.role !== 'ind') continue;
    keys.add(indicatorKey(root));
    const members = set.variants == null ? [] : set.variants;
    if (!Array.isArray(members)) continue;
    const ids = new Set(members.map(member => member?.id));
    for (const node of set.nodes) {
      if (node.scope === scope && node.role === 'ind' && node.type === 'COMPONENT'
        && typeof node.id === 'string' && node.id && node.parentId === set.id
        && (!members.length || ids.has(node.id))) keys.add(indicatorKey(node));
    }
  }
  return keys;
}

export function deriveObligations({ inventories, scope, config = {}, upstream = {}, frozenPackSha256 = null },
  { legacyIndicatorDefinitions = false } = {}) {
  const obligations = [];
  const baseLanguage = scope.baseLanguage ?? 'cn';
  const storeEffectiveLangs = (langs) => (Array.isArray(langs) && langs.length > 0 && !langs.includes(baseLanguage) ? langs : undefined);
  // 主体及祖先链（含扁平页实例宿主 I<owner>;<leaf>、组件集根、证据引用的宿主/面板）
  // 的有效语言集合 = 所有已声明 langs 的交集；无任何声明返回 undefined，保持旧快照不变。
  const effectiveLangsFor = (nodeLike, byId, evidence) => {
    const declarations = [];
    const seen = new Set();
    const addLangs = (langs) => {
      if (Array.isArray(langs) && langs.length) declarations.push(langs);
    };
    const walkId = (id) => {
      if (typeof id !== 'string' || !id || seen.has(id)) return;
      seen.add(id);
      const node = byId.get(id);
      if (node) {
        addLangs(node.langs);
        for (const aid of node.ancestorIds ?? []) walkId(aid);
        if (node.parentId) walkId(node.parentId);
        if (typeof node.scope === 'string' && node.scope.startsWith('component-set:')) walkId(node.scope.slice('component-set:'.length));
        if (node.componentId) walkId(node.componentId);
      }
      if (id.startsWith('I') || id.includes(';')) {
        const head = id.slice(id.startsWith('I') ? 1 : 0).split(';')[0];
        walkId(head);
        const tail = id.includes(';') ? id.split(';').at(-1) : null;
        if (tail) walkId(tail);
      }
    };
    const walkRef = (value, depth = 0) => {
      if (!value || depth > 4) return;
      if (Array.isArray(value)) { for (const item of value) walkRef(item, depth + 1); return; }
      if (typeof value !== 'object') return;
      if (typeof value.id === 'string' && typeof value.scope === 'string') { walkId(value.id); return; }
      for (const key of ['owner', 'panel', 'dropmenu', 'modal', 'source', 'target', 'instances', 'extraNodes', 'variantOwner', 'subject']) {
        if (Object.hasOwn(value, key)) walkRef(value[key], depth + 1);
      }
    };
    if (nodeLike && typeof nodeLike === 'object') {
      if (typeof nodeLike.id === 'string') walkId(nodeLike.id);
      for (const aid of nodeLike.ancestorIds ?? []) walkId(aid);
      if (nodeLike.parentId) walkId(nodeLike.parentId);
      if (typeof nodeLike.scope === 'string' && nodeLike.scope.startsWith('component-set:')) walkId(nodeLike.scope.slice('component-set:'.length));
      if (nodeLike.componentId) walkId(nodeLike.componentId);
    } else if (typeof nodeLike === 'string') walkId(nodeLike);
    if (evidence) walkRef(evidence);
    if (!declarations.length) return undefined;
    const intersection = new Set(declarations[0].filter((code) => declarations.every((list) => list.includes(code))));
    return LANG_CODES.filter((code) => intersection.has(code));
  };
  // 跨端共享：目的地事实快照（见 link 处理处注释）。
  const destinationFacts = new Map();
  const localeKey = new Map();
  for (const inventory of Object.values(inventories || {})) {
    for (const node of allNodesOf(inventory)) {
      const click = node.implicitClick;
      if (click?.kind === 'lang-option' && click.dropmenu && click.locale && !localeKey.has(click.locale)) {
        localeKey.set(click.locale, languageLinkKey(node));
      }
    }
  }
  const answeredLanguageKeys = new Set();
  for (const item of Object.values(config.dataContract?.obligations || {})) {
    const value = item?.value;
    if (value?.action === 'open-link' && value.key && (value.locale || value.language)) answeredLanguageKeys.add(value.key);
  }
  for (const [end, inventory] of Object.entries(inventories).sort(([a],[b]) => a.localeCompare(b))) {
    const nodes = allNodesOf(inventory);
    const byId = new Map(nodes.map((node) => [node.id,node]));
    const page = (inventory.nodes ?? []).filter(visible);
    const scopeVisible = scopeNodes(inventory).filter(visible);
    const sections = page.filter((node) => node.role === 'sec');
    const relations = (inventory.relations ?? []).filter((row) => row.status === 'determined');
    const sourceSection = (node) => node?.role === 'sec' ? node : node && ancestorsOf(node,byId).find((parent) => parent.role === 'sec');
    const sourceModal = (node) => node?.role === 'modal' ? node : node && ancestorsOf(node,byId).find((parent) => parent.role === 'modal');
    const sourceHost = (node) => sourceSection(node) ?? sourceModal(node);
    const variant = (node) => relations.find((row) => row.kind === 'instance-uses-variant' && row.from.id === node.id)?.to;
    const variantSets = new Map((inventory.attachments?.componentSets ?? []).map((set) => [set.id,set]));
    const sourceOf = (node) => variant(node) ?? ref(node);
    const add = (kind, node, status, evidence, contract = null, screen = sourceHost(node), discriminator = null) => {
      const subject = ref(node);
      let effectiveLangs;
      if (Array.isArray(evidence?.instances) && evidence.instances.length) {
        // 归并类义务：每个成员独立计算有效语言集合（无声明 = 全语种 null）；
        // 只要任一成员全语种或包含基础语言，整条义务不打外语限制；仅当全部成员都
        // 是外语专属且并集不含 baseLanguage 时才写 effectiveLangs。
        const sets = evidence.instances.map((member) => {
          const memberNode = byId.get(member.id);
          const result = effectiveLangsFor(memberNode ?? member, byId, null);
          return result === undefined ? null : result;
        });
        if (sets.every((set) => set !== null)) {
          const union = LANG_CODES.filter((code) => sets.some((set) => set.includes(code)));
          if (!union.includes(scope.baseLanguage ?? 'cn')) effectiveLangs = union;
        }
      } else {
        effectiveLangs = effectiveLangsFor(node, byId, evidence);
      }
      const storedLangs = storeEffectiveLangs(effectiveLangs);
      if (storedLangs) evidence = { ...evidence, effectiveLangs: storedLangs };
      const id = kind + ':' + sha256Hex([end,subject,discriminator]).slice(0,24);
      const confirmation = config.dataContract?.obligations?.[id];
      const basis = sha256Hex({scopeVersion:scope.scopeVersion,kind,end,subject,evidence});
      if ((status === 'needs_b2' || ['next-section','navigation-selection'].includes(kind)) && confirmation?.basis === basis) {
        // 回放只走形状校验（不带 subject，散列键等值校验只约束写卡阶段）：
        // basis 匹配已经证明义务主体同一，键不等于散列键的存量答案（真稿是业务键 'link'）
        // 就地规范化迁移，url/identity 原样保留，原键进 evidence.legacyKey 审计；
        // C2 的键共享断言不吃存量炸线（issue #221 口径统一）。
        const decision = validatedDecision(kind, confirmation.value, evidence, scope.languages ?? []);
        if (decision) {
          status = decision.status;
          contract = decision.contract;
          evidence = { ...evidence, confirmation:{ basis, value:confirmation.value },
            ...(decision.manualLocale ? { manualLocale:true } : {}) };
          if (kind === 'language-action' && contract?.key) {
            const canonical = languageLinkKey(subject);
            if (canonical && contract.key !== canonical) {
              evidence = { ...evidence, legacyKey: contract.key };
              contract = { ...contract, key: canonical };
            }
          }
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

    // 语言行不进通用 open-link 义务投影：自称表认出的行走 implicitClick 投影（独立密钥），
    // 自称表认不出的行走 manual-locale 抬升；这些行常共享同一组件引用，通用投影的共享
    // key 会把不同文字的行判成 ambiguous 而永远出卡（真稿行结构如此）。
    const langOptionComponentIds = new Set(nodes.filter((node) => node.implicitClick?.kind === 'lang-option' && node.componentId)
      .map((node) => node.componentId));
    const hasFigmaExplicitAction = (node) => typeof node.action?.source === 'string'
      && (node.action.source.startsWith('figma:') || node.action.source.startsWith('config.actions:'));
    const isLanguageRow = (node) => (node.implicitClick?.kind === 'lang-option'
      || (node.componentId && langOptionComponentIds.has(node.componentId) && ancestorsOf(node,byId).some((parent) => parent.role === 'dropmenu' || parent.role === 'modal')))
      // Figma 上的显式动作（@link/@action 等命名来源）是设计师给定的答案：
      // 行走通用外链投影，不进 implicitClick/manual-locale 的语言义务通道。
      && !hasFigmaExplicitAction(node);
    const insideButton = (node) => ancestorsOf(node, byId).some((parent) => ['btn', 'hot'].includes(parent.role));
    const linkNodes = nodes.filter((node) => visible(node) && node.action?.type === 'open-link' && !isLanguageRow(node) && !insideButton(node));
    const classify = (node) => {
      const parents = ancestorsOf(node,byId);
      const language = parents.some((parent) => parent.role === 'dropmenu') || /语言|language|locale/i.test(node.label ?? node.name ?? '');
      const social = node.action?.source === 'inferred:name-list'
        || /社媒|社交|social/i.test([node,...parents.slice(0,2)].map((item) => item.label ?? item.name).join(' '));
      return { language, social };
    };
    // 分组键 [end, key, source 变体, langs] 只决定两件事：同一组件多实例归并成一条义务行、
    // c-page-render 兑底时实例与义务行的匹配。组内校验 ambiguous / 测试域名 / 组内 URL、identity 混合。
    // 组间不是隔离的命名空间：同 key 的目的地事实（规范化 URL、非空 identity）在全局按 key 跨组、
    // 跨类别核对——规范要求每种语言和每个社媒目的地独立键，同 key 就是同一个目的地。
    const groupKey = (node) => socialGroupKeyOf(end,node,sourceOf(node));
    const groups = new Map();
    for (const node of linkNodes) {
      const kind = classify(node);
      if (!kind.social || kind.language) continue;
      const gk = groupKey(node);
      if (!groups.has(gk)) groups.set(gk, []);
      groups.get(gk).push(node);
    }
    const mergedSocial = new Set();
    // 目的地事实快照：跨键全局核对以这份结构化事实为源，不依最终 determined 状态或合同
    //（组内 URL 混合先 needs_b2、合同被清空的行，事实仍然参与跨类别比较）。
    const normalizeIdentity = (value) => typeof value === 'string' ? value.trim() || null : value ?? null;
    const normalizeUrl = (url) => typeof url === 'string' ? url.trim() || null : url ?? null;
    for (const node of linkNodes) {
      const { language, social } = classify(node);
      const key = node.action.key ?? null;
      const semantic = node.langs?.length === 1 ? node.langs[0] : null;
      // 合并语言卡已答过的键：弹窗里的同一行只复用这把键，不再另出语言卡。
      if (language && answeredLanguageKeys.has(key)) continue;
      const source = sourceOf(node);
      // 同一组件多个实例共用一个答案：社媒按 [end, key, source 变体, langs] 收集整组后统一校验，
      // 不再逐实例成卡。组内任一实例是测试域名或地址不一致 → needs_b2；
      // 非空 identity 不一致 → needs_b2（空字符串按缺失处理）；全组一致才 determined 一行。
      if (social && !language) {
        const gk = groupKey(node);
        if (mergedSocial.has(gk)) continue;
        mergedSocial.add(gk);
        const members = groups.get(gk);
        const urls = members.map((item) => item.action.url ?? null);
        // 平台 identity 只认 action.identity / config.links[key].identity；
        // 空白字符串（含空串）先规范为 null 再回退 config；语言声明 semantic 只是语言，不参与 identity。
        const configIdentity = normalizeIdentity(config.links?.[key]?.identity);
        const identities = members.map((item) => normalizeIdentity(item.action.identity) ?? configIdentity);
        const mixedUrl = new Set(urls.map((url) => url ?? 'null')).size > 1;
        const anyTestUrl = urls.some((url) => isTestUrl(url));
        const nonNullIdentities = new Set(identities.filter((value) => value != null));
        const mixedIdentity = nonNullIdentities.size > 1;
        // ambiguous 只在组内：同组同 source/langs/key，组间差异不构成歧义
        const groupAmbiguous = mixedUrl;
        const groupTestUrl = anyTestUrl;
        const ok = Boolean(key && !groupAmbiguous && !groupTestUrl && !mixedIdentity);
        // 非空集合唯一时取该值（不受成员顺序影响）；混合非空集合时本行已 needs_b2，取 null。
        const identity = nonNullIdentities.size === 1 ? [...nonNullIdentities][0] : null;
        const instances = members.map((item) => ref(item));
        add('external-link',node,ok ? 'determined' : 'needs_b2',
          {key,source,identity:semantic,social,ambiguous:groupAmbiguous,testUrl:groupTestUrl,
            urlDigest:sha256Hex(node.action.url ?? null),validLanguages:scope.languages ?? [],
            ...(mixedIdentity ? {conflictingIdentities:[...nonNullIdentities].sort()} : {}),
            ...(instances.length > 1 ? {instances} : {})},
          ok ? {key,url:urls[0],language:semantic,identity} : null);
        destinationFacts.set(obligations[obligations.length-1], {
          key, social:true, urls:[...new Set(urls.map(normalizeUrl))],
          identities:[...new Set(identities.filter((value) => value != null))],
        });
        continue;
      }
      const equals = (other) => canonicalJson(sourceOf(other)) === canonicalJson(source)
        && canonicalJson(other.langs ?? []) === canonicalJson(node.langs ?? []);
      const ambiguous = (language || social) && linkNodes.filter((other) => (other.action.key ?? null) === key).some((other) => !equals(other));
      const testUrl = isTestUrl(node.action.url);
      const ok = Boolean(key && !ambiguous && !testUrl && (!language || semantic));
      const identity = node.action.identity ?? config.links?.[key]?.identity ?? semantic ?? null;
      add(language ? 'language-action' : 'external-link',node,ok ? 'determined' : 'needs_b2',
        {key,source,identity:semantic,social,ambiguous,testUrl,urlDigest:sha256Hex(node.action.url ?? null),validLanguages:language ? LANG_CODES : scope.languages ?? []},
        ok ? {key,url:node.action.url,language:semantic,identity} : null);
      destinationFacts.set(obligations[obligations.length-1], {
        key, social:false, urls:[normalizeUrl(node.action.url)],
        identities:[normalizeIdentity(node.action.identity) ?? normalizeIdentity(config.links?.[key]?.identity) ?? semantic].filter(Boolean),
      });
    }

    // lang-option（已确认决定 1）：dropmenu 行内文字命中封闭自称表、compile 已打
    // implicitClick lang-option 标记的展平页实例行，语言义务直接 determined，不再逐条确认。
    // url 为 null：正式地址开发上线前在集中配置填写；该行随后经 aggregateLinkTodos 进
    // link-url-pending 待办，B3/H 链路可见。key 与 renderer 同口径（languageLinkKey）。
    for (const node of nodes.filter((item) => visible(item) && item.implicitClick?.kind === 'lang-option'
      && (item.scope === 'page' || String(item.scope || '').startsWith('modal:')))) {
      const language = langCodeOf(node.implicitClick.locale);
      // 打标宿主必须在本清单里：dropmenu 是页实例；按钮打开的弹窗是 modal 作用域。
      // 组件集定义内部的展平副本（宿主是变体）不是页面语言入口。
      const ownerRef = node.implicitClick.dropmenu || node.implicitClick.modal;
      const hostScope = ownerRef?.scope || '';
      if (!language || !ownerRef?.id || !byId.get(ownerRef.id)) continue;
      if (hostScope !== 'page' && !hostScope.startsWith('modal:')) continue;
      const key = localeKey.get(node.implicitClick.locale) || languageLinkKey({ id: node.id, scope: node.scope });
      add('language-action', node, 'determined',
        { key, source: ref(node), identity: language, social: false, ambiguous: false, testUrl: false,
          urlDigest: sha256Hex(null), validLanguages: LANG_CODES,
          via: 'self-name', locale: node.implicitClick.locale, dropmenu: node.implicitClick.dropmenu,
          ...(node.implicitClick.modal ? { modal: node.implicitClick.modal } : {}) },
        { key, url: null, language });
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

    const dropmenuDynRefs = (owner, set) => {
      const refs = [];
      const seen = new Set();
      const push = (item) => {
        if (!item || item.role !== 'dyn') return;
        const key = (item.scope ?? 'page') + '\0' + item.id;
        if (seen.has(key)) return;
        seen.add(key);
        refs.push(ref(item));
      };
      for (const item of nodes) {
        if (item.role === 'dyn' && item.scope === owner.scope && item.ancestorIds?.includes(owner.id)) push(item);
      }
      for (const row of set?.variants ?? []) {
        for (const item of row.nodes ?? []) if (item.role === 'dyn') push(item);
      }
      return refs;
    };
    for (const owner of scopeVisible.filter((node) => node.pagination?.kind === 'panels' || node.role === 'dropmenu')) {
      const source = variant(owner);
      const set = variantSets.get(source?.componentSetId);
      const menuDyn = owner.role === 'dropmenu' ? dropmenuDynRefs(owner, set) : [];
      const menuSelect = owner.role === 'dropmenu' ? { hasDyn: menuDyn.length > 0, targets: menuDyn } : null;
      const panelRefs = owner.pagination?.panels ?? (set?.variants ?? []).map((item) => ({id:item.id,scope:source.scope}));
      const defaultId = source?.id ?? panelRefs[0]?.id;
      const keyOfPanel = (id) => valueOf(set?.variants?.find((item) => item.id === id) ?? byId.get(id));
      const keys = Map.groupBy(panelRefs,(item) => keyOfPanel(item.id));
      const defaultFields = nested(nodes,owner).filter((node) => node.bindings?.field || node.dataBinding);
      for (const panelRef of panelRefs) {
        const panel = byId.get(panelRef.id);
        if (!panel) {
          add('logical-state',owner,'needs_b2',{panel:panelRef},null,sourceHost(owner),panelRef.id);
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
        add('logical-state',panel,stable ? 'determined' : 'needs_b2',state,stable ? state : null,sourceHost(owner),owner.id);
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
            {...state,candidates:candidates.map(ref),fields,...(projection ? {projection} : {})},!needs && fields.length ? {fields} : null,sourceHost(owner),owner.id);
        }
        for (const control of content.filter((node) => ['btn','hot'].includes(node.role) && !insideButton(node))) {
          const from = control.action ? control : byId.get(variant(control)?.id);
          // 语言行（lang-option 自称表认出的 / 人工指定 locale 的）：subject 是展平页实例，
          // 而变体内控件是组件集叶子；先按展平引用反查，再按叶子 id 回退。
          const flattenedSubject = owner.role === 'dropmenu' ? flattenedRef(owner.id, control.id, owner.scope ?? 'page') : null;
          const language = owner.role === 'dropmenu' && obligations.find(row => row.end === end
            && row.kind === 'language-action' && row.status === 'determined'
            && ((flattenedSubject && row.subject.id === flattenedSubject.id && row.subject.scope === flattenedSubject.scope)
              || (row.subject.id === control.id && row.subject.scope === control.scope)));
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
            {...state,identity:sourceOf(control),action:safe ? action : null,...(choices ? {choices} : {}),
              ...(menuSelect ? {menuSelect} : {}),...tabEvidence},
            declared,sourceHost(owner),[owner.id,panel.id]);
        }
      }
    }

    const definitions = legacyIndicatorDefinitions ? null : indicatorDefinitionKeys(inventory);
    for (const indicator of nodes.filter((node) => visible(node) && node.role === 'ind')) {
      if (definitions?.has(indicatorKey(indicator))) continue;
      const ownerRef = relations.find((row) => row.kind === 'ind' && row.from.id === indicator.id)?.to;
      const owner = byId.get(ownerRef?.id);
      const action = indicator.action;
      const mode = indicator.indicatorMode ?? indicator.params?.indicator ?? (action ? 'interactive' : null);
      const definition = String(indicator.scope).startsWith('component-set:');
      const setId = definition ? String(indicator.scope).slice('component-set:'.length) : '';
      const inSet = (node) => {
        if (!setId || !node?.componentId) return false;
        if (variant(node)?.componentSetId === setId) return true;
        const set = variantSets.get(setId);
        if (!set) return false;
        return (set.variants || []).some((item) => item.id === node.componentId)
          || (set.nodes || []).some((item) => item.id === node.componentId && item.type === 'COMPONENT');
      };
      const indicatorHost = sourceHost(indicator);
      const paginationCandidates = definition ? scopeVisible.filter(node => node.pagination?.kind === 'panels'
        && node.pagination.panels.some(panel => panel.scope === indicator.scope && indicator.ancestorIds?.includes(panel.id))
        && variant(node)?.scope === indicator.scope)
        : scopeVisible.filter(node => {
          if (!node.pagination || !indicatorHost) return false;
          const host = sourceHost(node);
          return Boolean(host && host.id === indicatorHost.id && host.scope === indicatorHost.scope);
        });
      const seen = new Set();
      const candidates = [];
      for (const node of paginationCandidates) {
        if (!node?.id || seen.has(node.id)) continue;
        seen.add(node.id);
        candidates.push(node);
      }
      if (definition) for (const node of scopeVisible) {
        if (!inSet(node) || seen.has(node.id)) continue;
        seen.add(node.id);
        candidates.push(node);
      }
      add('indicator',indicator,owner?.pagination && mode ? 'determined' : 'needs_b2',
        {owner:ownerRef ?? null,mode,owners:candidates.map(ref)},
        owner?.pagination && mode ? {owner:ownerRef,mode} : null);
    }
    for (const list of scopeVisible.filter((node) => node.dataBinding?.kind === 'list')) {
      const descendants = nested(scopeVisible,list);
      const owner = scopeVisible.find((node) => node.pagination?.list?.id === list.id);
      // evidence 里记录每个空态节点的宿主变体（变体画法时），校验时按 facts 成对校验 node 与 variant。
      const empty = relations.filter((row) => row.kind === 'empty' && [list.id,owner?.id].includes(row.to.id)).map((row) => {
        const emptyNode = byId.get(row.from.id);
        const variantId = row.evidence?.variantId ?? emptyNode?.ancestorIds?.find((id) => byId.get(id)?.type === 'COMPONENT') ?? null;
        return { ...row.from, ...(variantId ? { variant:{ id:variantId, scope:emptyNode?.scope ?? row.from.scope } } : {}) };
      });
      // 找到唯一空态（祖先链上的 @part=empty，或 switch 组件集的空态变体，由 compile 建 empty 关系）
      // 直接 determined，合同带空态节点与变体 id；稿上什么都没画时不显示空态（9.4d），同样不出卡。
      if (empty.length === 1) {
        add('list-empty',list,'determined',
          {owner:ref(owner),empty,successOnly:true},
          {node:{ id:empty[0].id, scope:empty[0].scope },variant:empty[0].variant ?? null,successOnly:true});
      } else if (empty.length === 0) {
        if (owner) add('list-empty',list,'determined',
          {owner:ref(owner),empty,successOnly:true},{empty:'none',successOnly:true});
      } else {
        add('list-empty',list,'needs_b2',{owner:ref(owner),empty,successOnly:true},null);
      }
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
  // 全局同键冲突核对：以行创建时落盘的 destinationFacts 为事实来源，不依最终 determined 状态或合同——
  // 组内冲突先 needs_b2、合同被清空的行事实仍在，跨类别冲突能传播到同 key 全部相关行。
  // 冲突项：①规范化 URL 不一致或 null 与真实地址混合（同键只能一个落地地址）；null 之间不算冲突；
  // ②非空身份不一致——规范要求每个社媒目的地独立 key，source 只是归并维度不是命名空间；null 按待填不参与。
  const normalizeUrlGlobal = (url) => typeof url === 'string' ? url.trim() || null : url ?? null;
  const factsRows = [...destinationFacts.entries()].filter(([, facts]) => facts.key != null);
  const destinations = Map.groupBy(factsRows, ([, facts]) => facts.key);
  for (const entries of destinations.values()) {
    if (entries.length <= 1) continue;
    const urlUnion = new Set(entries.flatMap(([, facts]) => facts.urls));
    const realUrls = new Set([...urlUnion].filter(Boolean));
    const urlConflict = realUrls.size > 1 || realUrls.size === 1 && urlUnion.has(null);
    let identityConflict = false;
    const conflicting = new Set();
    const identitySets = entries.map(([, facts]) => facts.identities);
    for (let i = 0; i < entries.length; i++) {
      for (let j = i + 1; j < entries.length; j++) {
        for (const a of identitySets[i]) {
          for (const b of identitySets[j]) {
            if (a && b && a !== b) { identityConflict = true; conflicting.add(a); conflicting.add(b); }
          }
        }
      }
    }
    if (!urlConflict && !identityConflict) continue;
    for (const [row, facts] of entries) {
      row.status = 'needs_b2';
      row.contract = null;
      row.evidence = { ...row.evidence,
        ...(identityConflict ? { conflictingIdentities:[...conflicting].sort() } : {}),
        ...(urlConflict ? { conflictingUrls:[...new Set([...urlUnion].map((url) => url ?? 'null'))].sort() } : {}) };
    }
  }
  // 人工指定 locale（已确认决定 4/11）：「한국인」这类自称表认不出的行，答卡走
  // variant-action 的 switch-language 答法；确认回放后该行 variant-action determined 且
  // open-link 合同带 language。此处把同 subject 行抬成 language-action 义务（url:null，
  // identity 五码），与自称表认出的行走同一条 link-url-pending → dev-todos.md 路径。
  // key 与 renderer 同口径：展平页实例 I<dropmenu宿主>;<行叶子>。
  // 同一逻辑行会出现在多个 dropmenu 位置（导航/页脚），位置间 key 相同（源链归一）。
  // 同 key 的答案按 key 汇总：locale 一致归并为一条 determined（各位置进 instances）；
  // locale 不一致是冲突——不静默选边，改成一条 needs_b2 行带 conflictingLocales 诊断，
  // 人可在 language-action 卡上重答统一 locale 后落定。
  {
    const byEndInventory = new Map(Object.entries(inventories).map(([inventoryEnd, inventory]) => [inventoryEnd, inventory]));
    const candidates = [];
    for (const row of obligations.filter((item) => item.kind === 'variant-action' && item.status === 'determined'
      && item.contract?.action?.type === 'open-link' && LANG_CODES.includes(item.contract.action.language))) {
      const leafId = row.subject?.id;
      const owner = row.evidence?.owner;
      const inventory = byEndInventory.get(row.end);
      if (!leafId || !owner?.id || !inventory) continue;
      const subjectRef = flattenedRef(owner.id, leafId, owner.scope ?? 'page');
      const flatNode = allNodesOf(inventory).find((node) => node.id === subjectRef.id && (node.scope ?? 'page') === subjectRef.scope);
      const subject = flatNode ? { id: flatNode.id, scope: flatNode.scope ?? 'page' } : subjectRef;
      candidates.push({ row, subject, language: row.contract.action.language, key: languageLinkKey(subject), inventory });
    }
    const groups = Map.groupBy(candidates, (item) => item.row.end + '\0' + item.key);
    for (const group of groups.values()) {
      const { key } = group[0];
      const row0 = group[0].row;
      const inventory = group[0].inventory;
      const inventoryNodes = allNodesOf(inventory);
      const lookupId = new Map(inventoryNodes.map((node) => [node.id, node]));
      // 主体取按 id 排序后的第一个展平引用，全体位置进 evidence.instances。
      const subjects = [...new Map(group.map((item) => [item.subject.id, item.subject])).values()]
        .sort((a, b) => String(a.id).localeCompare(String(b.id)));
      const subject = subjects[0];
      const subjectNode = lookupId.get(subject.id) ?? null;
      const screen = subjectNode?.role === 'sec' ? subjectNode
        : subjectNode && ancestorsOf(subjectNode, lookupId).find((parent) => parent.role === 'sec');
      // 按钮卡转出的 open-link 绑定会让同一展平行同时命中通用语言义务投影：
      // 该行文字不在自称表（semantic 空）→ needs_b2。人工答案已经定了语言，
      // 通用行被本行吸收（同一逻辑行只能有一条语言义务），不得重复出卡。
      for (const item of group) {
        const absorbedIndex = obligations.findIndex((row) => row.kind === 'language-action' && row.end === row0.end
          && row.subject.id === item.subject.id && row.subject.scope === item.subject.scope);
        if (absorbedIndex >= 0) obligations.splice(absorbedIndex, 1);
      }
      const languages = [...new Set(group.map((item) => item.language))].sort();
      const variantRefs = group.map((item) => item.row.id).sort();
      if (languages.length === 1) {
        const language = languages[0];
        const langSets = subjects.map((member) => {
          const result = effectiveLangsFor(lookupId.get(member.id) ?? member, lookupId, null);
          return result === undefined ? null : result;
        });
        let manualEffectiveLangs;
        if (langSets.every((set) => set !== null)) {
          const union = LANG_CODES.filter((code) => langSets.some((set) => set.includes(code)));
          manualEffectiveLangs = storeEffectiveLangs(union);
        }
        const evidence = { key, source: row0.subject, identity: language, social: false, ambiguous: false, testUrl: false,
          urlDigest: sha256Hex(null), validLanguages: LANG_CODES,
          via: 'manual-locale', variantAction: variantRefs[0], variantActions: variantRefs, manualLocale: true,
          ...(manualEffectiveLangs ? { effectiveLangs: manualEffectiveLangs } : {}),
          instances: subjects };
        const basisEvidence = { via: 'manual-locale', variantAction: variantRefs,
          ...(manualEffectiveLangs ? { effectiveLangs: manualEffectiveLangs } : {}) };
        obligations.push({
          id: 'language-action' + ':' + sha256Hex([row0.end, subject, null]).slice(0, 24),
          kind: 'language-action', end: row0.end,
          screen: screen ? { id: screen.id, scope: screen.scope ?? 'page' } : row0.screen ?? null,
          subject, status: 'determined',
          basis: sha256Hex({ scopeVersion: scope.scopeVersion, kind: 'language-action', end: row0.end, subject, evidence: basisEvidence }),
          evidence,
          contract: { key, url: null, language },
        });
      } else {
        // 冲突：同 key 多位置答了不同 locale。不生成 determined 合同，不静默选边；
        // 转 needs_b2 带诊断，人在 language-action 卡上重答统一 locale 后由通用校验落定。
        // 确认回放与 add() 同构：id/basis/evidence 跨轮稳定，重答后同一配置下直接落定。
        const evidence = { key, source: row0.subject, identity: null, social: false, ambiguous: false, testUrl: false,
          urlDigest: sha256Hex(null), validLanguages: LANG_CODES,
          via: 'manual-locale', variantActions: variantRefs, manualLocale: true,
          conflictingLocales: languages, instances: subjects,
          conflict: '同一语言行在不同位置被指定为不同 locale，请在语言卡上统一' };
        const conflictRow = {
          id: 'language-action' + ':' + sha256Hex([row0.end, subject, null]).slice(0, 24),
          kind: 'language-action', end: row0.end,
          screen: screen ? { id: screen.id, scope: screen.scope ?? 'page' } : row0.screen ?? null,
          subject, status: 'needs_b2',
          basis: sha256Hex({ scopeVersion: scope.scopeVersion, kind: 'language-action', end: row0.end, subject,
            evidence }),
          evidence,
          contract: null,
        };
        const confirmation = config.dataContract?.obligations?.[conflictRow.id];
        if (confirmation?.basis === conflictRow.basis) {
          // 冲突行重答回放同 add()：形状校验（不带 subject），合同键硬编 canonical key。
          const decision = validatedDecision('language-action', confirmation.value, evidence, scope.languages ?? []);
          if (decision) {
            // language-action 合同统一为 {key,url:null,language} 形状（todos/H 链路消费 contract.language）；
            // validatedDecision 通用分支的 identity 在这里就是人工选定的五码语言。
            conflictRow.status = 'determined';
            conflictRow.contract = { key, url: null, language: decision.contract.identity };
            // 与 add() 回放同一迁移口径：存量答案键不同于归一散列键时，原键进 evidence.legacyKey
            // 审计（A-v1.24 A9-6），不因走冲突行通道就静默丢掉原答案键的追溯。
            const answerKey = confirmation.value?.key;
            conflictRow.evidence = { ...evidence, identity: decision.contract.identity,
              confirmation: { basis: conflictRow.basis, value: confirmation.value },
              ...(typeof answerKey === 'string' && answerKey !== key ? { legacyKey: answerKey } : {}) };
          }
        }
        obligations.push(conflictRow);
      }
    }
  }
  const buttonText = (node, nodes) => {
    const parts = [];
    if (node.text?.characters) parts.push(node.text.characters);
    for (const child of nodes) if (child.ancestorIds?.includes(node.id) && child.text?.characters) parts.push(child.text.characters);
    return parts.join('').replace(/\s+/g, '');
  };
  const openedModals = new Set();
  const languageModalIds = new Set();
  for (const inventory of Object.values(inventories || {})) {
    const nodes = allNodesOf(inventory);
    const byId = new Map(nodes.map((node) => [node.id, node]));
    for (const node of nodes) {
      if (['btn', 'hot'].includes(node.role) && node.action?.type === 'open-modal') {
        for (const target of node.action.targets || []) if (target?.id) openedModals.add(target.id);
      }
      if (node.implicitClick?.kind !== 'lang-option') continue;
      const modal = ancestorsOf(node, byId).find((parent) => parent.role === 'modal');
      if (modal?.id) languageModalIds.add(modal.id);
    }
  }
  const manualRows = [];
  for (const row of obligations) {
    if (row.kind !== 'variant-action' || row.evidence?.activator?.kind !== 'toggle' || row.evidence?.logicalKey !== 'on') continue;
    let text = '';
    for (const inventory of Object.values(inventories || {})) {
      const nodes = allNodesOf(inventory);
      for (const node of nodes) {
        if (node.id !== row.subject?.id && !String(node.id).endsWith(';' + row.subject?.id)) continue;
        text = buttonText(node, nodes) || text;
      }
    }
    if (text && !localeOfSelfName(text)) manualRows.push({ row, text });
  }
  for (const [end, inventory] of Object.entries(inventories || {})) {
    const nodes = allNodesOf(inventory);
    const byId = new Map(nodes.map((node) => [node.id, node]));
    for (const node of nodes) {
      if (!['btn', 'hot'].includes(node.role) || node.action || node.implicitClick) continue;
      if (!String(node.scope || '').startsWith('modal:')) continue;
      const modal = ancestorsOf(node, byId).find((parent) => parent.role === 'modal');
      if (!modal || !openedModals.has(modal.id) || !languageModalIds.has(modal.id)) continue;
      const text = buttonText(node, nodes);
      const hit = manualRows.find((item) => item.text === text);
      if (!hit) continue;
      hit.row.evidence.extraNodes ??= [];
      if (!hit.row.evidence.extraNodes.some((item) => item.id === node.id)) {
        hit.row.evidence.extraNodes.push({ id: node.id, scope: node.scope ?? 'page', end });
      }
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
export function validatedDecision(kind, value, facts, languages) {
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
      // 社媒键的 identity 允许留空（null）：具体平台身份属于开发待办，不由 B2 强制填写；
      // 语言入口与非社媒外链仍必须给出身份。
      const identityOk = word(value.identity) || (kind === 'external-link' && facts.social === true && (value.identity == null));
      if (!word(value.key) || !identityOk || (kind === 'language-action' && !LANG_CODES.includes(value.identity))) break;
      // language-action 的键在写卡层就是渲染散列键（languageLinkKey(subject)）：新答案必须等值，
      // 业务键/错别字不规范化、不静默接受——那是另一个目的地，不落定、继续出卡。等值校验只在
      // 写卡阶段生效（facts.subject 由义务卡面 obligationCards 提供）；回放不带 subject，
      // 存量业务键 answer 由 derive 的规范化迁移统一收编，不走本分支。
      if (kind === 'language-action' && facts.subject) {
        const canonical = languageLinkKey(facts.subject);
        if (!canonical || value.key !== canonical) break;
      }
      try {
        if (value.url !== null) {
          const url = new URL(value.url);
          if (!['http:','https:'].includes(url.protocol) || url.username || url.password || isTestUrl(value.url)) break;
        }
        contract = {key:value.key,identity:value.identity ?? null,url:value.url};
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
        && new Set(value.fields.map((row) => row.nodeId)).size === value.fields.length) {
        // 手答 {nodeId,path} 在接受前统一规范化为投影形状 {node:{id,scope}, field|data, declaration}：
        // data-contract 推断、c-page-render 字段绑定与 source-audit 的完备消费形状都是投影形状，
        // 原样存入手答形状会让带 projection 的面板在推断时读 binding.node 直接崩溃。
        contract = { fields:value.fields.map((row) => {
          const candidate = matches(facts.candidates,row.nodeId);
          const parsed = parseDataPath(row.path);
          const declared = (facts.fields ?? []).find((field) => field.node?.id === row.nodeId);
          const scope = candidate?.scope ?? declared?.node?.scope ?? 'page';
          const projected = (facts.projection?.fields ?? []).find((item) => item.node?.id === row.nodeId);
          const dataTemplate = (!declared?.field && declared?.data) || projected?.data;
          if (dataTemplate) {
            // 节点是 list/slots 槽位（无 field 而有 data）：保留 data 声明形状，
            // 只用回答的路径更新 data.path/来源，不造 field，避免接收器被当成普通字段。
            return {
              node:{ id:row.nodeId, scope },
              data:{ ...dataTemplate, path:parsed.tokens, source:'b2-answer' },
              ...(declared?.declaration != null ? { declaration:declared.declaration } : {}),
            };
          }
          // target 恢复顺序：既有绑定 → 投影元数据；其余缺失由消费侧 normalizePanelBinding
          // 按渲染节点角色统一补（copy→text/img→image），证据不携带 role，已答卡的指纹不受影响。
          const target = declared?.field?.target ?? projected?.field?.target ?? null;
          return {
            node:{ id:row.nodeId, scope },
            field:{ path:parsed.tokens, target, raw:row.path, source:'b2-answer' },
            ...(declared?.declaration != null ? { declaration:declared.declaration } : {}),
          };
        }) };
      }
      break;
    case 'list-empty':
      // 兼容旧配置 {text}；新增 {empty:'none'}（稿上没画，9.4d 不显示任何空态）与变体/节点形态。
      if (word(value.text) && value.successOnly === true) contract = {text:value.text,successOnly:true};
      else if (value.empty === 'none' && value.successOnly === true) contract = {empty:'none',successOnly:true};
      else if (value.successOnly === true && value.node?.id
        && (facts.empty ?? []).some((row) => row.id === value.node.id
          && (row.scope ?? 'page') === (value.node.scope ?? 'page')
          && (!value.variant?.id || (row.variant?.id === value.variant.id
            && (row.variant?.scope ?? 'page') === (value.variant?.scope ?? 'page'))))) {
        // 校验 node 与 variant 成对一致，且按完整 (id, scope) 匹配（scope 缺省按 page 兼容）；
        // value 未带 variant 时从 facts 反推。
        const known = facts.empty.find((row) => row.id === value.node.id
          && (row.scope ?? 'page') === (value.node.scope ?? 'page'));
        contract = {node:value.node,variant:value.variant?.id ? value.variant : known.variant ?? null,successOnly:true};
      }
      break;
    case 'logical-state':
      if (word(value.logicalKey) && facts.activator) contract = {logicalKey:value.logicalKey,activator:facts.activator,panel:facts.panel};
      break;
    case 'variant-action':
      if (value.action === 'menu-select') {
        // A9-4 普通值选项：显示值由人在卡上填写，不从行文字推断。
        // 只有该 dropmenu 含 dyn/ 时才接受/要求显示值；没有 dyn/ 只收起菜单，
        // 合同不产生任何替换目标与显示值。
        const menu = facts?.menuSelect ?? {};
        const hasDyn = Boolean(menu.hasDyn);
        if (hasDyn && !word(value.value)) break;
        if (!hasDyn && value.value != null && !word(value.value)) break;
        contract = { action: {
          type: 'menu-select',
          value: hasDyn ? value.value : null,
          targets: hasDyn ? (menu.targets ?? []) : [],
          ...(facts?.owner ? { dropmenu: facts.owner } : {}),
        } };
        break;
      }
      if (value.action === 'open-link' && word(value.key) && value.url === null) {
        // switch-language（manual-locale）写键校验：语言行链接键唯一合法值是渲染散列键
        // languageLinkKey(flattenedRef(owner, subject))，与卡面 options 预填值、义务抬升、C2
        // 键共享断言同一把。业务键/错别字不落定为 open-link——那会把 compile 动作键写偏。
        const ownerId = facts?.owner?.id ?? facts?.activator?.owner?.id;
        const isLanguageShape = facts?.activator?.kind === 'toggle' && facts?.logicalKey === 'on'
          || value.locale != null || value.language != null;
        if (isLanguageShape && ownerId && facts?.subject?.id
          && value.key !== languageLinkKey(flattenedRef(ownerId, facts.subject.id))) break;
        contract = {action:{type:'open-link',key:value.key,url:null}};
        // switch-language 答法（已确认决定 11）：卡面字段是页面语言 tag locale
        //（zh-CN/zh-TW/en/ja/ko），经共享双向映射转五码进合同；缺失或非法即拒绝，
        // 不得静默落成没有语言字段的普通 open-link（那会跳过节点绑定与义务抬升）。
        // switch-language 答法识别：activator 为 dropmenu toggle 且面板是 on 态
        //（与卡面选项同一份结构判定）；该形状下 locale 不可省略，否则静默落成
        // 没有语言字段的普通 open-link，跳过节点绑定与义务抬升。
        const isSwitchLanguageAnswer = facts?.activator?.kind === 'toggle' && facts?.logicalKey === 'on';
        const language = value.locale != null ? langCodeOf(value.locale)
          : value.language != null && LANG_CODES.includes(value.language) ? value.language : null;
        if (value.locale != null || value.language != null) {
          if (!language) return null;
          contract.action.language = language;
          return { status:'determined', contract, manualLocale:true };
        }
        if (isSwitchLanguageAnswer) return null;
      }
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

/** 社媒外链义务落定但身份未决时的开发待办（非阻塞，按 key 一条而非按实例）。 */
export function socialIdentityTodos(derived) {
  const rows = (derived?.obligations ?? []).filter((row) => row.kind === 'external-link'
    && row.status === 'determined' && row.evidence.social === true && (row.contract?.identity ?? null) === null);
  const groups = new Map();
  for (const row of rows) {
    const key = row.contract.key;
    if (!groups.has(key)) {
      groups.set(key, {
        kind:'social-identity-pending',
        blocking:false,
        key,
        missing:'社媒具体平台 identity 待开发确认',
        instances:[],
        locations:[],
      });
    }
    const group = groups.get(key);
    const instances = row.evidence.instances?.length ? row.evidence.instances : [row.subject];
    for (const instance of instances) {
      if (!instance || group.instances.some((item) => item.id === instance.id && item.scope === instance.scope)) continue;
      group.instances.push(instance);
      group.locations.push({ end:row.end, nodeId:instance.id, scope:instance.scope, screen:row.screen ?? null });
    }
  }
  return [...groups.values()].sort((a,b) => String(a.key).localeCompare(String(b.key)));
}

export function nextSectionOptions() {
  return [
    {id:'next-section',label:'点击翻到下一屏',value:{action:'next-section'}},
    {id:'decorative',label:'纯装饰，播放下滑提示动效',value:{action:'decorative',motion:'scroll-cue'}},
  ];
}

export function obligationCards({ obligations }) {
  const inventoriesByEnd = obligations.inventories ?? null;
  return obligations.filter(({status}) => status === 'needs_b2').map((item) => {
    const options = item.kind === 'next-section' ? nextSectionOptions() : [];
    // switch-language 答法只出现在：activator 是 dropmenu 开合、面板是 on 态、行内文字
    // 不在封闭自称表（自称表认出的行早已 determined 不会出卡）。人答 locale 用页面语言 tag，
    // 写入时经共享双向映射转五码；非法值被 validatedDecision 拒绝。
    if (item.kind === 'variant-action' && item.evidence.activator?.kind === 'toggle'
      && item.evidence.logicalKey === 'on') {
      const menu = item.evidence.menuSelect ?? {};
      options.push({
        id:'menu-select',
        label: menu.hasDyn ? '选中后替换显示值并收起' : '选中后只收起菜单',
        extra: menu.hasDyn ? ['value'] : [],
        value:{ action:'menu-select' },
        ...(menu.hasDyn ? { hint:'value 填选中后显示在 dyn/ 的文案；不从行文字自动推断（例如 +886）' }
          : { hint:'该 dropmenu 没有 dyn/，点击后只收起菜单' }),
      });
      options.push({
        id:'switch-language', label:'切到指定语言', extra:['locale'],
        value:{ action:'open-link', key:languageLinkKey(flattenedRef(item.evidence.owner?.id, item.subject?.id)), url:null },
        hint:'locale 取值：zh-CN / zh-TW / en / ja / ko（写入时转 cn/tw/en/jp/kr）',
      });
    }
    return {
    id:item.id, type:'obligation', componentKey:'obligation:' + item.id, object:item.kind, obligationId:item.id, options, suggested:null,
    prompt:prompts[item.kind],
    // evidence 原样进卡；subject 是写键校验（language-action 散列键）的唯一合法事实来源，
    // 与回放（derive）使用的主体同一份，不能靠卡面 evidence.key 猜。
    evidence:item.kind === 'language-action' || item.kind === 'variant-action'
      ? { ...item.evidence, subject:item.subject }
      : item.evidence,
    basis:item.basis,
    locations:[{end:item.end,nodeId:item.subject?.id ?? null,scope:item.subject?.scope ?? null,screen:item.screen},
      ...(item.evidence?.extraNodes || []).map((node) => ({ end:node.end, nodeId:node.id, scope:node.scope, screen:item.screen }))],
    fingerprint:sha256Hex(item),
  };
  });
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
