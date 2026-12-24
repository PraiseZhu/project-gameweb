import { parseDataPath } from '../../../figma-naming/tool/src/onepage/paths.mjs';
import { deriveObligations, indicatorDefinitionKeys, indicatorKey, isTestUrl, OBLIGATIONS_RULE, obligationMemberRefs } from '../obligations.mjs';
import { c2NodeView } from '../c2-contract.mjs';
import { byteDigest, c1AssetPlan, endFile, PACK_FILES } from '../handoff-check.mjs';
import { canonicalJson, sha256Hex } from '../canonical.mjs';
import { observed } from './static-audit.mjs';
import { inspectC2Contract } from '../c2-contract.mjs';
import { normalizePanelBinding } from '../data-contract.mjs';
import { resolveTabBindings } from '../c-page-render.mjs';
import { reachableModalIds } from './overlay-reference.mjs';

const identity = ({ end, scope, nodeId }) => JSON.stringify([end, scope, nodeId]);
const sameRef = (left, right) => left?.id === right.id && left?.scope === right.scope;

function structuralVariants(inventory, view, end, meta) {
  const relations = (inventory.relations ?? []).filter((row) => row.status === 'determined');
  const used = relations.filter((row) => row.kind === 'instance-uses-variant');
  const membership = relations.filter((row) => row.kind === 'component-set-has-variant');
  const hosts = new Map();
  for (const owner of inventory.nodes) {
    if (owner.scope !== 'page' || owner.type !== 'INSTANCE' || !view.visible(owner) || owner.pagination?.kind !== 'panels') continue;
    const uses = used.filter((row) => sameRef(row.from, owner));
    if (uses.length !== 1) continue;
    const defaults = membership.filter((row) => sameRef(row.to, uses[0].to));
    if (defaults.length !== 1 || view.resolve(defaults[0].from)?.type !== 'COMPONENT_SET') continue;
    let screen = view.byId.get(owner.parentId);
    while (screen && screen.role !== 'sec') screen = view.byId.get(screen.parentId);
    if (screen?.scope !== 'page' || !view.visible(screen)
      || !meta.nodes.some((row) => row.end === end && row.scope === owner.scope && row.nodeId === owner.id && row.module === screen.id)) continue;
    for (const ref of owner.pagination.panels ?? []) {
      const variant = view.resolve(ref);
      if (variant?.type !== 'COMPONENT' || variant.parentId !== defaults[0].from.id || variant.scope !== defaults[0].from.scope
        || (variant.langs?.length && !variant.langs.includes(meta.baseLanguage))) continue;
      const edges = membership.filter((row) => sameRef(row.to, ref));
      if (edges.length !== 1 || !sameRef(edges[0].from, defaults[0].from)) continue;
      if (!hosts.has(variant)) hosts.set(variant, []);
      hosts.get(variant).push(screen.id);
    }
  }
  return hosts;
}

export function auditSource(handoff, meta, manifest, revised = [], leaves = []) {
  const read = (path) => JSON.parse(handoff.payloads.get(path));
  const views = {};
  const inventories = {};
  const variantHosts = {};
  const results = [];
  for (const end of handoff.ends) {
    const inventory = inventories[end] = read(endFile(end)).inventory;
    const view = views[end] = c2NodeView(inventory, meta.baseLanguage);
    variantHosts[end] = structuralVariants(inventory, view, end, meta);
    const product = [...inventory.nodes, ...(inventory.attachments?.modals ?? []).flatMap((modal) => modal.nodes)];
    const selectionArt = meta.tabBindings.filter((row) => row.end === end && row.selectedArt).map((row) => row.selectedArt.id);
    for (const node of product.filter(view.visible)) {
      const ancestors = (node.ancestorIds ?? []).map((id) => view.byId.get(id)).filter(Boolean);
      const variantExpanded = (owner) => owner.role === 'dropmenu' || Boolean(owner.bindings?.state)
        || Boolean(owner.pagination?.panels?.some((panel) => String(panel?.scope ?? '').startsWith('component-set:')));
      const baked = [node, ...ancestors].some((owner) => selectionArt.includes(owner.id))
        || ancestors.some((owner) => ['bg', 'kv'].includes(owner.role))
        || ancestors.some((owner) => variantExpanded(owner) && meta.nodes.some((row) => row.end === end && row.scope === owner.scope && row.nodeId === owner.id));
      if (baked) continue;
      const expected = { end, scope: node.scope, nodeId: node.id };
      const trace = meta.nodes.filter((row) => identity(row) === identity(expected));
      const edit = leaves.find((row) => identity(row) === identity(expected));
      const screen = node.role === 'sec' ? node.id : ancestors.find((owner) => owner.role === 'sec')?.id ?? null;
      const expectedAsset = manifest.assets.find((row) => row.end === end && row.nodeId === node.id);
      const matching = trace.length === 1 && trace[0].role === node.role && trace[0].module === screen
        && (!edit || (edit.fromText === node.text?.characters && canonicalJson(edit.fromBox) === canonicalJson(node.pageBox)))
        && trace[0].text === (edit?.toText ?? node.text?.characters ?? null) && trace[0].asset === (expectedAsset?.path ?? null);
      results.push(observed('D02', end + ':' + node.id + ':source', matching, { expected, screen, matches: trace.length }));
    }
  }
  for (const row of meta.nodes) {
    const original = views[row.end]?.resolve({ id: row.nodeId, scope: row.scope });
    const edit = leaves.find((item) => item.domId === row.domId);
    const hosts = variantHosts[row.end]?.get(original);
    let visible = views[row.end]?.visible(original) || (original?.status === 'unknown' && hosts?.length === 1 && hosts[0] === row.module);
    if (!visible && (row.shapeArt || row.rasterPrimitive) && original && !original.role && ['skipped', 'unknown'].includes(original.status)) {
      // 内联形状原语（真实稿 C3 修复）：渲染引擎对 skipped/unknown 原语的收录不走
      // 「文档可见性」，而是看宿主——trace 行本身就是渲染注册的产物。核验口径是原语
      // 属于确实被渲染展开的宿主结构，且语言链允许（本语）。不能放宽成「是原语就合法」
      // （宿主未被渲染时登记原语 = 假绿），也不重放渲染逻辑（字段绑定/重排不在这层判）。
      const byId = views[row.end]?.byId;
      const langsOk = (() => {
        const seen = new Set();
        for (let current = original; current; current = byId?.get(current.parentId)) {
          if (seen.has(current.id)) return false;
          seen.add(current.id);
          if (current.langs?.length && !current.langs.includes(meta.baseLanguage)) return false;
        }
        return true;
      })();
      const renderedRows = meta.nodes.filter((entry) => entry.end === row.end && !entry.shapeArt && !entry.rasterPrimitive);
      const hostInstanceRendered = (instanceId) => renderedRows.some((entry) => String(entry.nodeId) === instanceId);
      const originalScope = String(original.scope ?? '');
      if (langsOk && (originalScope === 'page' || originalScope.startsWith('modal:'))) {
        // 展平实例后代（'I{instance};{leaf}'）：宿主实例在本端 meta 有渲染行（变体面、
        // dropmenu、分页面板、普通实例内容都计入——原语跟随宿主树的全部展开面）。
        const flattened = /^I([^;]+);/.exec(String(original.id));
        if (flattened) visible = Boolean(hostInstanceRendered(flattened[1]));
        else {
          // 页内非实例原语（真实稿 modal/弹窗 组里的线/底：skipped 不代表「画不出」，
          // 渲染引擎照样展开宿主结构并内联画原语）。宿主锚 = 祖先链上最近一个按文档
          // 可见的节点；该锚在本端 meta 有渲染行（锚本体或锚下展平实例后代）才算合法。
          // 无可见锚（整条链都 skipped/unknown）不允许登记，保持窄口径。
          const anchorId = (original.ancestorIds ?? []).map((aid) => views[row.end]?.byId?.get(aid))
            .reverse().find((entry) => entry && views[row.end]?.visible(entry))?.id ?? null;
          // 宿主结构被展开的证据：锚本体有渲染行，或锚内任何展平实例/后代内容有渲染行
          // （锚后代行的 ancestors 含锚）。FRAME/GROUP 自己不产渲染行——真稿 modal 组里
          // 的原语合法与否只能看同结构其它内容或锚本体，否则永远误报。
          visible = Boolean(anchorId && renderedRows.some((entry) => String(entry.nodeId) === anchorId
            || String(entry.nodeId).startsWith('I' + anchorId + ';')
            || (entry.ancestors ?? []).includes(anchorId)));
        }
      } else if (langsOk && String(original.scope ?? '').startsWith('component-set:')) {
        // 组件集变体内部原语：祖先链上的 COMPONENT 变体属于被某个已确定实例引用的
        // 组件集，且该实例在本端 meta 有渲染行。状态/菜单/分页宿主的展开面全集都画，
        // 只要宿主实例被渲染、原语确实属于宿主组件集的变体内容，登记就是合法的。
        const inventory = inventories[row.end];
        const usedBy = (inventory.relations ?? []).filter((rel) => rel.status === 'determined' && rel.kind === 'instance-uses-variant');
        const variantAncestor = (original.ancestorIds ?? []).map((aid) => byId?.get(aid))
          .find((entry) => entry?.type === 'COMPONENT' && entry.scope === original.scope);
        const componentSetId = String(original.scope).slice('component-set:'.length);
        visible = Boolean(variantAncestor && usedBy.some((rel) => String(rel.to?.componentSetId ?? '') === componentSetId
          && hostInstanceRendered(rel.from?.id)));
      }
    }
    results.push(observed('D02', row.domId + ':trace', Boolean(original && visible
      && row.role === original.role && row.text === (edit?.toText ?? original.text?.characters ?? null)
      && canonicalJson(row.designBox) === canonicalJson(edit?.toBox ?? original.pageBox ?? null)
      && canonicalJson(row.ancestors) === canonicalJson(original.ancestorIds ?? [])), { nodeId: row.nodeId, end: row.end }));
  }
  const contract = inspectC2Contract(inventories, read(PACK_FILES.dataContract).c2, handoff.manifest.scope);
  const tabKey = (end, tabId, switchId, panelId, kind, nodeId) => JSON.stringify([end, tabId, switchId, panelId, kind, nodeId ?? null]);
  const declared = contract.tabs.map((row) => tabKey(row.end, row.tabId, row.switchId, row.panelId, row.selection.kind, row.selection.nodeId));
  let resolved = [];
  try {
    const scope = handoff.manifest?.scope ?? {};
    const obligations = handoff.payloads.has(PACK_FILES.obligations) ? JSON.parse(handoff.payloads.get(PACK_FILES.obligations)) : null;
    const declarations = contract.tabs.map((row) => {
      const scopeOf = (id) => views[row.end]?.byId.get(id)?.scope ?? 'page';
      return { end: row.end, tab: { id: row.tabId, scope: scopeOf(row.tabId) }, switch: { id: row.switchId, scope: scopeOf(row.switchId) },
        panel: { id: row.panelId, scope: scopeOf(row.panelId) }, source: row.source, selection: row.selection.kind,
        ...(row.selection.kind === 'asset' ? { selectedArt: { id: row.selection.nodeId, scope: scopeOf(row.selection.nodeId) } } : {}) };
    });
    resolved = resolveTabBindings(inventories, declarations, scope.baseLanguage ?? meta.baseLanguage, obligations)
      .map((row) => tabKey(row.end, row.tab.id, row.switch.id, row.panel.id, row.selection, row.selectedArt?.id));
  } catch { resolved = []; }
  const tabExpected = [...new Set([...declared, ...resolved])].sort();
  const traced = meta.tabBindings.map((row) => tabKey(row.end, row.tab.id, row.switch.id, row.panel.id, row.selection, row.selectedArt?.id)).sort();
  results.push(observed('D04', 'bound-tab-scope', !contract.faults.length && !contract.questions.length
    && canonicalJson(tabExpected) === canonicalJson(traced), { declared: declared.length, resolved: resolved.length, traced: traced.length }));
  const planned = c1AssetPlan(inventories, handoff.payloads.has(PACK_FILES.fonts) ? read(PACK_FILES.fonts) : null, meta.baseLanguage);
  const assetKey = ({ end, nodeId, visualFingerprint }) => JSON.stringify([end, nodeId, visualFingerprint]);
  const expected = planned.map((row) => revised.find((item) => item.end === row.end && item.nodeId === row.nodeId) ?? row);
  results.push(observed('D06', 'b3-export-plan', canonicalJson(expected.map(assetKey).sort()) === canonicalJson(manifest.assets.map(assetKey).sort()),
    { planned: planned.length, actual: manifest.assets.length }));
  return results;
}

export function handoffObligations(handoff) {
  const bytes = handoff.payloads.get(PACK_FILES.obligations);
  if (bytes) return bytes;
  const payload = (path) => JSON.parse(handoff.payloads.get(path));
  const inventory = Object.fromEntries(handoff.ends.map((end) => [end,payload(endFile(end)).inventory]));
  return Buffer.from(canonicalJson(deriveObligations({inventories:inventory, scope:handoff.manifest.scope,
    config:payload(PACK_FILES.config), upstream:handoff.manifest.upstream, frozenPackSha256:handoff.manifestSha256})) + '\n');
}

const definitionReason = '指示条组件集或直属变体仅为定义，实际实例另行核验';

export function definitionEvidencePaths(bytes, proof) {
  const rows = JSON.parse(bytes).obligations;
  const ends = new Set(rows.filter((row,index) => proof[index].reason === definitionReason).map(row => row.end));
  if (!ends.size) return undefined;
  if ([...ends].some(end => !['pc','mobile'].includes(end))) throw new Error('指示条定义证据端不符');
  return {manifest:'definitions/b3-manifest.json', inventories:Object.fromEntries([...ends].map(end =>
    [end,'definitions/inventory-'+end+'.json']))};
}

export function auditObligations(bytes, meta, config, browser, inventories = {}) {
  const source = JSON.parse(bytes);
  const { digest, ...body } = source;
  if (source.ruleVersion !== OBLIGATIONS_RULE || digest !== sha256Hex(body)
    || meta.obligations?.digest !== digest || meta.obligations?.version !== source.ruleVersion
    || meta.obligations?.sha256 !== byteDigest(bytes)
    || new Set(source.obligations.map((row) => row.id)).size !== source.obligations.length) throw new Error('B3 义务规则或摘要不符');
  const definitions = new Map(Object.entries(inventories).map(([end,inventory]) => [end,indicatorDefinitionKeys(inventory)]));
  const ownerMatcher = (row) => {
    const owner = row.evidence?.owner;
    if (!owner) return null;
    const ownerScope = owner.scope ?? 'page';
    const ownerNodes = meta.nodes.filter((node) => node.end === row.end && node.nodeId === owner.id
      && (node.scope ?? 'page') === ownerScope);
    const domIds = new Set(ownerNodes.map((node) => node.domId).filter(Boolean));
    const panelDomIds = new Set();
    for (const domId of domIds) {
      const panels = config?.bindings?.[domId]?.pagination?.panels;
      for (const entry of Array.isArray(panels) ? panels : []) {
        if (typeof entry === 'string') panelDomIds.add(entry);
        else if (entry && typeof entry === 'object') {
          const id = entry.domId ?? (typeof entry.id === 'string' ? entry.id : null);
          if (id) panelDomIds.add(id);
        }
      }
    }
    for (const node of meta.nodes) {
      if (node.end !== row.end) continue;
      if ((node.panelState && domIds.has(node.panelState.owner)) || domIds.has(node.panelOwnerDomId)) {
        if (node.domId) panelDomIds.add(node.domId);
      }
    }
    return (node) => {
      if (!node) return false;
      if (domIds.has(node.domId)) return true;
      if (panelDomIds.has(node.domId)) return true;
      for (const pid of panelDomIds) {
        if (String(node.domId ?? '').endsWith('-' + pid)) return true;
      }
      if (domIds.size) {
        for (const domId of domIds) {
          if (String(node.domId ?? '').endsWith('-' + domId)) return true;
          if (node.panelState?.owner === domId || node.panelOwnerDomId === domId) return true;
        }
      } else if (node.domId && String(node.domId).endsWith('-' + owner.id)) return true;
      if ((node.scope ?? 'page') !== ownerScope) return false;
      if ((node.ancestors ?? []).includes(owner.id)) return true;
      if (String(node.nodeId ?? '').startsWith('I' + owner.id + ';')) return true;
      return node.sourceNodeId === owner.id && (node.sourceScope ?? 'page') === ownerScope;
    };
  };
  const matches = (row, target, { ownerScoped = false } = {}) => {
    if (!target) return [];
    const inOwner = ownerScoped ? ownerMatcher(row) : null;
    return meta.nodes.filter((node) => node.end === row.end && (
      node.scope === target.scope && node.nodeId === target.id
      || node.sourceNodeId === target.id && node.sourceScope === target.scope
      || String(target.scope).startsWith('component-set:') && node.nodeId.endsWith(';'+target.id))
      && (!inOwner || inOwner(node)));
  };
  const paths = (declaration) => typeof declaration === 'string' ? parseDataPath(declaration).tokens : declaration;
  const fieldPath = (actual, expected) => canonicalJson(actual ?? null) === canonicalJson(expected ?? null);
  const reachableByEnd = new Map();
  const reachableOf = (end) => {
    const key = String(end ?? '');
    if (!reachableByEnd.has(key)) reachableByEnd.set(key, reachableModalIds(meta, config ?? {}, null, end));
    return reachableByEnd.get(key);
  };
  const modalDomId = (row, scope) => {
    const text = String(scope ?? '');
    if (!text.startsWith('modal:')) return null;
    const id = text.slice('modal:'.length);
    const modal = meta.nodes.find((node) => node.end === row.end && node.role === 'modal'
      && (node.nodeId === id || node.scope === text || node.domId === id));
    return modal?.domId ?? id;
  };
  const nodeModalDomId = (row, node) => {
    if (!node) return null;
    if (node.role === 'modal') return node.domId;
    for (const id of [...(node.ancestors ?? [])].reverse()) {
      const modal = meta.nodes.find((item) => item.end === row.end && item.role === 'modal' && item.nodeId === id);
      if (modal) return modal.domId;
    }
    return modalDomId(row, node.scope);
  };
  return source.obligations.map((row) => {
    if (row.kind === 'indicator' && definitions.get(row.end)?.has(indicatorKey(row.subject))) {
      return {id:row.id, basis:row.basis, status:'n_a', reason:definitionReason, domIds:[], findings:[]};
    }
    const subject = matches(row,row.subject,{ ownerScoped: ['variant-action','logical-state'].includes(row.kind) });
    const contract = row.contract ?? {};
    const host = matches(row,row.evidence.owner);
    const effectiveLangs = row.evidence?.effectiveLangs;
    if (Array.isArray(effectiveLangs) && effectiveLangs.length && !effectiveLangs.includes(meta.baseLanguage)) {
      return { id: row.id, basis: row.basis, status: 'n_a',
        reason: '外语专属节点（@lang=' + effectiveLangs.join(',') + '）不在基础语言 ' + meta.baseLanguage + ' 页渲染，移交 E 阶段核验',
        domIds: [...new Set(subject.map((node) => node.domId).filter(Boolean))].sort(), findings: [] };
    }
    const obligationModalIds = new Set();
    for (const scope of [row.subject?.scope, row.evidence?.owner?.scope]) {
      const modal = modalDomId(row, scope);
      if (modal) obligationModalIds.add(modal);
    }
    for (const node of [...subject, ...host]) {
      const modal = nodeModalDomId(row, node);
      if (modal) obligationModalIds.add(modal);
    }
    const unreachableModal = [...obligationModalIds].find((id) => !reachableOf(row.end).has(id));
    if (unreachableModal) {
      return { id: row.id, basis: row.basis, status: 'n_a',
        reason: '所在弹层没有可达页面入口，义务不可达：' + unreachableModal,
        domIds: [], findings: [] };
    }
    const actionIds = subject.map((node) => node.domId);
    const fieldPaths = [];
    let exact = false;
    let candidates = [];
    const action = (type) => actionIds.filter((id) => config.actions?.[id]?.type === type);
    switch (row.kind) {
      case 'navigation-target': {
        const target = matches(row,contract.target);
        candidates = action('go-section').filter((id) => target.length === 1 && config.actions[id].targets.length === 1
          && config.actions[id].targets[0] === target[0].domId);
        exact = candidates.length > 0;
        break;
      }
      case 'next-section':
        candidates = contract.action === 'decorative' && contract.motion === 'scroll-cue'
          ? subject.filter((node) => node.scrollCue === 'bounce' && !config.actions?.[node.domId]).map((node) => node.domId)
          : action('next-section');
        exact = candidates.length > 0;
        break;
      case 'external-link': case 'language-action': {
        // 归并社媒行覆盖全体成员实例（obligationMemberRefs 统一取 evidence.instances/主体）：
        // 每个成员都要 action key/URL 合同正确且有运行证据，不能只审代表实例。
        const members = obligationMemberRefs(row);
        const memberNodes = members.flatMap((entry) => matches(row,entry));
        const urlOk = (id) => config.actions?.[id]?.type === 'open-link' && config.actions[id].key === contract.key
          && Object.hasOwn(config.links ?? {},contract.key)
          && (config.links[contract.key] === contract.url || (contract.url == null && isTestUrl(config.links[contract.key])));
        const runtimeOf = (id) => browser.some((result) => result.status === 'pass'
          && (result.detail?.actionId === id || result.target === id || result.target.startsWith(id+':') || result.target.endsWith(':'+id)));
        candidates = memberNodes.filter((node) => urlOk(node.domId) && runtimeOf(node.domId)).map((node) => node.domId);
        exact = memberNodes.length > 0 && memberNodes.every((node) => candidates.includes(node.domId));
        break;
      }
      case 'variant-action': {
        const expected = contract.action;
        if (expected?.type === 'switch-tab') {
          const targets = matches(row,expected.panel).map(node => node.domId);
          candidates = subject.filter(node => targets.includes(node.variantTabTarget) && browser.some(result =>
            result.status === 'pass' && result.target.startsWith(node.domId+':variant-tab:')
            && result.detail.target === node.variantTabTarget)).map(node => node.domId);
        } else if (expected?.type === 'activate-tab') candidates = actionIds;
        else if (expected?.type === 'decorative') candidates = subject.filter(node => node.variantDecorative && !config.actions?.[node.domId])
          .map(node => node.domId);
        else candidates = action(expected?.type).filter(id => {
          if (expected?.type === 'open-link') return config.actions[id].key === expected.key && config.links[expected.key] === expected.url;
          if (expected?.target) return matches(row,expected.target).some(node => config.actions[id].targets.includes(node.domId));
          return true;
        });
        exact = candidates.length > 0;
        break;
      }
      case 'panel-data':
        exact = Boolean(contract.fields?.length) && contract.fields.every((field) => {
          // 统一归一化：旧 {nodeId,path} 结合 row.evidence.projection 恢复 data/field，与新形状同一套语义。
          // target 为空时先按接收节点角色推导（copy→text、img→image），与 c-page-render 同一语义；
          // 已知角色时严格比较 target，不再把 null 当通配。
          const base = normalizePanelBinding(field, row.evidence?.projection);
          const declaration = base.field?.path ?? base.data?.path;
          const sourceId = field.nodeId ?? field.node?.id;
          const receivers = meta.nodes.filter((node) => node.end === row.end && (node.nodeId === sourceId || node.sourceNodeId === sourceId)
            && (node.ancestors?.includes(row.subject.id) || node.panelOwnerDomId && host.some((owner) => owner.domId === node.panelOwnerDomId)));
          const fitted = receivers.filter((node) => {
            const binding = config.bindings[node.domId];
            const roleHint = node.role === 'copy' ? 'text' : node.role === 'img' ? 'image' : null;
            const normalized = normalizePanelBinding(field, row.evidence?.projection, { roleHint });
            if (!declaration || !fieldPath(normalized.data ? binding?.data?.path : binding?.fields?.field?.path,declaration)) return false;
            if (!normalized.data) {
              // 角色已知时严格比较 target（copy/img 合同 null target 不再是通配）；
              // 角色与合同 target 都缺失的退化形状保持旧语义：没有可比较的目标，按通过。
              const expectedTarget = normalized.field?.target ?? null;
              if (!roleHint && !normalized.field?.target) return true;
              return binding?.fields?.field?.target === expectedTarget;
            }
            if (!binding?.data) return false;
            const {kind,slots,mapping,missing,template} = normalized.data;
            if (binding.data.kind !== kind || !fieldPath(binding.data.mapping,mapping) || binding.data.missing !== missing
              || !fieldPath(binding.data.template,template)) return false;
            return !slots || slots.length === binding.data.slots?.length && slots.every((slot,index) =>
              matches(row,slot).some(receiver => receiver.domId === binding.data.slots[index]));
          });
          fieldPaths.push({ sourceId, ids:fitted.map((node) => node.domId) });
          return fitted.length > 0;
        });
        candidates = fieldPaths.flatMap((field) => field.ids);
        break;
      case 'section-visibility':
        candidates = actionIds.filter((id) => fieldPath(config.bindings[id]?.fields?.show?.path,paths(contract.path)));
        exact = candidates.length > 0;
        break;
      case 'video-link':
        candidates = meta.nodes.filter((node) => node.end === row.end && subject.some((list) => node.ancestors?.includes(list.nodeId))
          && config.bindings[node.domId]?.fields?.field?.target === 'link').map((node) => node.domId);
        exact = candidates.length > 0;
        break;
      case 'logical-state':
        candidates = actionIds.filter((id) => (meta.nodes.find((node) => node.domId === id)?.panelState
          || browser.some((result) => result.status === 'pass' && result.detail?.targets?.includes?.(id))));
        if (!candidates.length && contract.activator?.kind === 'pagination') {
          candidates = actionIds.filter((id) => host.some((owner) => config.bindings?.[owner.domId]?.pagination?.panels?.includes(id)
            && browser.some((result) => result.check === 'D08' && result.status === 'pass' && result.detail?.owner === owner.domId)));
        }
        if (!candidates.length && contract.activator?.kind === 'toggle') candidates = host
          .map((node) => node.domId+'-toggle').filter((id) => config.actions[id]?.type === 'toggle-menu');
        exact = candidates.length > 0;
        break;
      case 'list-empty':
        candidates = actionIds;
        exact = candidates.some((id) => browser.some((result) => result.check === 'D09' && result.status === 'pass'
          && result.target.startsWith(id+':presentation:') && result.detail.count === 0));
        break;
      case 'navigation-selection': {
        const targets = matches(row,contract.target);
        candidates = action('go-section').filter(id => targets.some(target => config.actions[id].targets[0] === target.domId));
        exact = candidates.some(id => browser.some(result => result.status === 'pass' && result.target.startsWith(id+':navigation-selection:')));
        break;
      }
      case 'indicator':
        candidates = subject.filter(node => node.domId && node.indicator && node.indicator.mode === contract.mode
          && node.indicator.owner
          && matches(row,contract.owner).some(owner => owner.domId === node.indicator.owner)).map(node => node.domId);
        exact = candidates.some(id => browser.some(result => result.status === 'pass' && result.target.startsWith(id+':indicator:')));
        break;
    }
    const runtime = browser.filter((result) => result.status === 'pass' && candidates.some((id) =>
      result.detail?.actionId === id || result.target === id || result.target.startsWith(id+':') || result.target.endsWith(':'+id)));
    const requiresRuntime = !['panel-data','section-visibility','logical-state'].includes(row.kind);
    return { id:row.id, basis:row.basis, status:row.status === 'not_applicable' ? 'n_a'
      : row.status === 'determined' && exact && (!requiresRuntime || runtime.length) ? 'pass'
        : row.status === 'needs_b2' ? 'not_run' : 'fail',
    domIds:[...new Set(candidates)].sort(), findings:[...new Set(runtime.map((result) => result.id))].sort() };
  });
}
