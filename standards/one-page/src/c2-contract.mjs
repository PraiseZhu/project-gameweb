import { allNodesOf } from '../../figma-naming/tool/src/inventory.mjs';
import { sha256Hex } from './canonical.mjs';
import { analyzeTabSwitch } from './tab-switch-binding.mjs';

const plain = (value) => value && typeof value === 'object' && !Array.isArray(value);
const exact = (value, names) => plain(value) && Object.keys(value).length === names.length && names.every((name) => Object.hasOwn(value, name));
const sourceValid = (value) => typeof value === 'string' && value.trim().length > 0 && value.length <= 500;
const id = (value) => typeof value === 'string' && value.length > 0;
const digest = (value) => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const sameNode = (node, ref) => node && ref && node.id === ref.id && node.scope === ref.scope;

export function sameC2Scope(declaration, scope) {
  return digest(scope.scopeVersion) && declaration?.scopeVersion === scope.scopeVersion && declaration.fileVersion === scope.fileVersion;
}

export function c2NodeView(inventory, baseLanguage) {
  const nodes = allNodesOf(inventory);
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const visible = (node) => {
    if (node?.status !== 'determined') return false;
    // img/ 组件集 lang 轴变体根在定义域（component-set: scope）——langs 标注是「这颗
    // 变体属于哪个语言」的替换索引，不是页面可见性（2026-12-13 用户口径）：它从不直接
    // 进基础语言页渲染，但所有合法语言变体都必须导出，供 E 外语页替换。若按页面可见性
    // 链过滤，en/kr/tw 变体永不出图，missingImages 闸会变成永远拦死。
    const foreignDeclared = (() => {
      const seen = new Set();
      for (let current = node; current; current = byId.get(current.parentId)) {
        if (seen.has(current.id)) return true;
        seen.add(current.id);
        if (current.langs?.length && !current.langs.includes(baseLanguage)) return true;
      }
      return false;
    })();
    if (node.scope && String(node.scope).startsWith('component-set:')) {
      // 只有 img/ 语言切图变体根需要跨语言导出；dropmenu/grp 等外语专属组件集
      // 定义及其子层不入基础语言 C1/C2（外语专属节点由 E 阶段直接消费 B3 清单）。
      if (foreignDeclared) return node.role === 'img' && node.type === 'COMPONENT';
      return true;
    }
    if (foreignDeclared) return false;
    return true;
  };
  const resolve = (reference) => {
    const node = byId.get(reference?.id);
    return sameNode(node, reference) ? node : undefined;
  };
  const variantPanelRefsOf = (group) => {
    if (!group) return [];
    const rels = inventory.relations ?? [];
    const usedVariant = rels.find((r) => r.kind === 'instance-uses-variant' && r.from?.id === group.id)?.to?.id;
    const setId = usedVariant && rels.find((r) => r.kind === 'component-set-has-variant' && r.to?.id === usedVariant)?.from?.id;
    if (!setId) return [];
    return rels.filter((r) => r.kind === 'component-set-has-variant' && r.from?.id === setId && r.to).map((r) => r.to);
  };
  const tabGroups = () => (inventory.relations ?? []).flatMap((relation) => {
    if (relation.kind !== 'tab' || relation.status !== 'determined') return [];
    const tab = resolve(relation.from);
    if (!visible(tab)) return [];
    const group = resolve(relation.to);
    if (!visible(group)) return [{ tab, group, panels: [], relation }];
    const variantRefs = variantPanelRefsOf(group);
    const variantIds = new Set(variantRefs.map((r) => r.id));
    const configured = group.pagination?.panels ?? [];
    const panels = configured.length
      ? configured.filter((reference) => visible(resolve(reference)) || variantIds.has(reference?.id))
      : (variantRefs.length >= 2 ? variantRefs : []);
    return [{ tab, group, panels, relation }];
  });
  return { nodes, byId, visible, resolve, tabGroups };
}

export function tabSelectionValid(selection, artworkIds) {
  return exact(selection, ['kind']) && ['none','sliding-indicator'].includes(selection.kind)
    || exact(selection, ['kind','nodeId']) && selection.kind === 'asset' && artworkIds.includes(selection.nodeId);
}

export function componentInputValid(input) {
  if (!exact(input, ['receiver','valueShape','valueTypes','source']) || !sourceValid(input.source)
    || !Array.isArray(input.valueTypes) || !input.valueTypes.length || new Set(input.valueTypes).size !== input.valueTypes.length) return false;
  return input.receiver === 'text-content' && input.valueShape === 'scalar'
    && input.valueTypes.every((type) => ['string','number','boolean'].includes(type));
}

export function inspectC2Contract(inventories, declaration, { scopeVersion, fileVersion, baseLanguage } = {}) {
  const faults = [];
  const questions = [];
  const tabs = [];
  const inputs = [];
  const consumed = new Set();
  const claimedPanels = new Set();
  const empty = { scopeVersion, fileVersion, tabs: [], componentInputs: [] };
  const keys = ['fileVersion','tabs','componentInputs'];
  let block = declaration === undefined ? empty : declaration;
  let expired = false;
  let hasObjects = false;
  if (declaration !== undefined) {
    const legacy = exact(block, keys);
    if ((!legacy && (!exact(block, [...keys,'scopeVersion']) || !digest(block.scopeVersion))) || !id(block.fileVersion)
      || !Array.isArray(block.tabs) || !Array.isArray(block.componentInputs)) {
      return { faults: [{ message: 'C2 声明结构错误' }], questions, tabs, inputs, expired, hasObjects };
    }
    if (!legacy && block.scopeVersion === scopeVersion && block.fileVersion !== fileVersion) {
      return { faults: [{ message: 'C2 声明在当前范围内的设计版本不一致' }], questions, tabs, inputs, expired, hasObjects };
    }
    if (legacy || !sameC2Scope(block, empty)) {
      expired = true;
      block = empty;
    }
  }
  for (const [end, inventory] of Object.entries(inventories)) {
    const { nodes, visible, tabGroups } = c2NodeView(inventory, baseLanguage);
    hasObjects ||= nodes.some((node) => visible(node) && (node.role === 'tab' || node.bindings?.field?.target === 'component-input'));
    const missing = (type, node, details, prompt) => {
      const card = { type, object: node.name, componentKey: type + ':' + end + ':' + node.id,
        locations: [{ end, nodeId: node.id, name: node.name }], scopeVersion, fileVersion, ...details, prompt, splitAllowed: false };
      questions.push({ ...card, fingerprint: sha256Hex(card) });
    };
    for (const { tab, group, panels: candidates } of tabGroups()) {
      const artwork = nodes.filter((node) => node.scope === tab.scope && node.ancestorIds?.includes(tab.id)
        && visible(node) && (node.exportPolicy || node.sliceExport));
      const matches = block.tabs.filter((row) => row?.end === end && row.tabId === tab.id);
      const fail = (message) => faults.push({ end, nodeId: tab.id, message });
      if (!matches.length) {
        // 面板对应能由 switch 组件集变体属性值完整推出（含每个按钮唯一对应一个面板变体）、
        // 且内嵌页签条变体一致性校验通过时，不再发 tab-panel 卡（consumer-assumptions.md A4；
        // selection 默认 none、source 固定值）。校验失败输出 TAB_VARIANT_MISMATCH 诊断（不写死错误，
        // 卡照出）；变体烘焙之外出现额外选中视觉机制（如页签条变体外另有选中素材/指示条）时，
        // 保留缩窄后的 tab-panel 卡，不静默当成 selection: none。
        const analysis = group ? analyzeTabSwitch(inventory, group, tab) : null;
        if (analysis?.derivable) {
          // 「变体烘焙之外的额外选中视觉机制」（已确认决定 12）只认 ind/ 角色——
          // 命名词表里唯一表示指示视觉的结构（onepage-naming.md「ind/ 轮播进度指示」）。
          // img/、普通导出图、装饰图不管放在哪里都不算选中机制。两类位置：
          // (a) 页签条容器子树内、且不属于页签条组件集变体自带内容的可见 ind/：
          //     展平 id 取末段叶子对照组件集变体的叶子集合，在集合里的就是变体
          //     自带内容（按决定 12 属变体烘焙，不算额外）；
          // (b) switch group 子树内、不在任何面板变体、也不在页签条里的可见 ind/
          //     （与页签条同级的跨按钮指示条）。
          const canonicalLeafIds = new Set((analysis.tabSetId
            ? (inventory.attachments?.componentSets ?? []).find((item) => item.id === analysis.tabSetId)?.nodes ?? []
            : []).map((node) => node.id));
          const leafOf = (id) => String(id ?? '').split(';').at(-1);
          const inTabBarExtraIndicators = nodes.filter((node) => node.role === 'ind' && visible(node)
            && node.ancestorIds?.includes(tab.id)
            && !canonicalLeafIds.has(leafOf(node.id)) && !canonicalLeafIds.has(node.id));
          const looseIndicators = nodes.filter((node) => node.role === 'ind' && visible(node)
            && node.ancestorIds?.includes(group.id)
            && !node.ancestorIds?.includes(tab.id)
            && !candidates.some((variant) => node.ancestorIds?.includes(variant.id) || node.id === variant.id));
          const extra = [...new Map([...inTabBarExtraIndicators, ...looseIndicators].map((node) => [node.id, node])).values()];
          if (!extra.length) continue;
          missing('tab-panel', tab, { switchId: group.id, panelIds: candidates.map((item) => item.id), artworkIds: artwork.map((item) => item.id),
            extraSelectionArtwork: extra.map((item) => item.id) }, '检测到变体烘焙之外的选中素材/指示条，需要确认选中图方式与来源');
          continue;
        }
        if (analysis?.diagnosis?.length) {
          for (const diag of analysis.diagnosis) {
            if (diag.code !== 'TAB_VARIANT_MISMATCH') continue;
            faults.push({ end, nodeId: tab.id, diagnostic: diag.code,
              message: `TAB_VARIANT_MISMATCH ${diag.message}${diag.expected !== undefined ? `（期望「${diag.expected}」实际「${diag.actual ?? '缺失'}」）` : ''}` });
          }
        }
        if (candidates.length) missing('tab-panel', tab, { switchId: group.id, panelIds: candidates.map((item) => item.id), artworkIds: artwork.map((item) => item.id) }, '需要逐 TAB 的明确面板、选中图方式与来源');
        else fail('H29 当前语言 TAB 没有可见的组内候选面板');
        continue;
      }
      matches.forEach((item) => consumed.add(item));
      const [row] = matches;
      if (matches.length !== 1 || !exact(row, ['end','tabId','switchId','panelId','source','selection']) || !sourceValid(row.source)
        || !group || row.switchId !== group.id || !candidates.some((item) => item.id === row.panelId)) {
        fail('H29 存在重复、跨端或跨组面板关系'); continue;
      }
      if (!tabSelectionValid(row.selection, artwork.map((item) => item.id))) {
        fail('H29 缺明确选中图方式，或素材不在该 TAB 子树的导出计划'); continue;
      }
      const slot = JSON.stringify([end, row.switchId, row.panelId]);
      if (claimedPanels.has(slot)) { fail('H29 同组面板已有 TAB'); continue; }
      claimedPanels.add(slot);
      tabs.push(row);
    }
    for (const node of nodes) {
      if (!visible(node) || node.bindings?.field?.target !== 'component-input') continue;
      const matches = block.componentInputs.filter((row) => row?.end === end && row.nodeId === node.id);
      if (!matches.length) { missing('component-input', node, {}, '需要受支持接收器、值形态和值类型'); continue; }
      matches.forEach((item) => consumed.add(item));
      const [{ end: declaredEnd, nodeId, ...shape }] = matches;
      if (matches.length !== 1 || !id(nodeId) || !componentInputValid(shape)
        || nodes.some((child) => child.parentId === node.id && child.scope === node.scope && child.status === 'determined')) {
        faults.push({ end, nodeId: node.id, message: 'H25 未知接收器、重复声明或值约束无效' }); continue;
      }
      inputs.push({ end: declaredEnd, nodeId, ...shape });
    }
  }
  if (consumed.size !== block.tabs.length + block.componentInputs.length) faults.push({ message: 'C2 声明存在跨端或未引用节点' });
  const groups = new Map();
  for (const row of tabs) {
    const key = JSON.stringify([row.end,row.switchId]);
    const kind = groups.get(key);
    if (kind && kind !== row.selection.kind) faults.push({ end:row.end,nodeId:row.tabId,message:'H29 同组混用选中图方式' });
    groups.set(key,row.selection.kind);
  }
  if (expired) faults.push({ message: 'C2 声明范围已失效，请按当前范围重新回答' });
  return { faults, questions, tabs, inputs, expired, hasObjects };
}

export function compiledC2Declarations(inventories, config, scope) {
  const declaration = config?.dataContract?.c2;
  const { faults, questions, tabs, inputs, expired, hasObjects } = inspectC2Contract(inventories, declaration, scope);
  const contract = declaration !== undefined && !faults.length
    ? { scopeVersion: scope.scopeVersion, fileVersion: scope.fileVersion, tabs, componentInputs: inputs } : undefined;
  return { faults, questions, contract, expired, hasObjects };
}

export function authoredDisabledArrow(inventory, owner) {
  const relations = (inventory.relations ?? []).filter((row) => row.status === 'determined');
  const used = relations.filter((row) => row.kind === 'instance-uses-variant' && sameNode(owner,row.from));
  if (used.length !== 1) return null;
  const set = inventory.attachments?.componentSets?.find((row) => row.id === used[0].to.componentSetId);
  const dimensions = Object.values(set?.componentPropertyDefinitions ?? {}).filter((definition) => definition.type === 'VARIANT');
  if (dimensions.length !== 1) return null;
  const variants = set.variants.filter((variant) => /=\s*(disabled|禁用)$/i.test(variant.name)
    && relations.some((row) => row.kind === 'component-set-has-variant' && row.from.id === set.id && sameNode(variant.nodes.find((node) => node.id === variant.id),row.to)));
  if (variants.length !== 1 || variants[0].id === used[0].to.id) return null;
  const variant = variants[0];
  const images = variant.nodes.filter((node) => node.role === 'img' && node.status === 'determined' && node.parentId === variant.id);
  if (images.length !== 1 || variant.nodes.some((node) => node.text?.characters?.trim())) return null;
  const [layer] = images;
  const box = layer.parentBox;
  return box?.x === 0 && box.y === 0 && box.w === owner.box?.w && box.h === owner.box?.h ? layer : null;
}
