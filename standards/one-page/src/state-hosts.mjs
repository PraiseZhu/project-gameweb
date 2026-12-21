import { scopeNodes } from './inventory-walk.mjs';

function refOf(node) {
  return node?.scope + '\0' + node?.id;
}

function sectionNumber(node) {
  return Number.parseInt(node?.label, 10) || Number(/^sec\/([0-9]+)/.exec(node?.name ?? '')?.[1]) || null;
}

function fail(chain, reason) {
  const where = [chain.end, chain.screen ? 'screen ' + chain.screen : '', chain.panel, chain.nodeId, chain.componentSetId].filter(Boolean).join(' / ');
  throw new Error('状态宿主无法证明：' + where + '：' + reason);
}

function inventoryOf(inventories, end) {
  const inventory = inventories?.[end];
  if (!inventory?.nodes) fail({ end }, '缺少同版清单');
  return inventory;
}

function setsOf(inventory) {
  return inventory.attachments?.componentSets ?? [];
}

function findNode(inventory, id, scope) {
  const pages = scopeNodes(inventory);
  const nested = setsOf(inventory).flatMap((set) => set.nodes ?? []);
  return [...pages, ...nested].find((node) => node.id === id && (!scope || node.scope === scope));
}

function variantOf(inventory, node) {
  if (!String(node?.scope ?? '').startsWith('component-set:')) return null;
  const set = setsOf(inventory).find((item) => 'component-set:' + item.id === node.scope);
  return set?.variants?.find((variant) => (variant.nodes ?? []).some((item) => item.id === node.id)) ?? null;
}

function relationTarget(inventory, node) {
  return (inventory.relations ?? []).find((relation) => relation.status === 'determined' && relation.kind === 'instance-uses-variant'
    && relation.from?.id === node.id && (!relation.from.scope || relation.from.scope === node.scope));
}

function sameMapping(left, right) {
  return JSON.stringify(left ?? null) === JSON.stringify(right ?? null);
}

function listTokens(field, fields, end, listNodeId, leaf) {
  const tokens = [];
  const parts = field.path.split('.');
  parts.forEach((part, index) => {
    if (!part.startsWith('slot:')) { tokens.push(part); return; }
    const slotsPath = parts.slice(0, index).join('.');
    const slots = fields.find((item) => item.bindingKind === 'slots' && item.path === slotsPath);
    const key = part.slice(5);
    // 槽位两种定位：mapping.kind 'key' 按键名、'array-order' 按序号（与 panel-bindings.mjs 同一口径）。
    const arrayOrder = slots?.mapping?.kind === 'array-order';
    const slotIndex = arrayOrder && /^[0-9]+$/.test(key) ? Number(key) : (slots?.mapping?.keys ?? []).indexOf(key);
    const slot = (slots?.slotsByEnd?.[end] ?? slots?.slots ?? [])[slotIndex];
    if (!slots || slotIndex < 0 || !slot?.id) fail({ end, nodeId: field.templateByEnd?.[end]?.id ?? field.template?.id, panel: field.path },
      '槽位没有唯一来源：槽位路径 ' + part + '（kind ' + (slots?.mapping?.kind ?? '缺失') + '，第 ' + slotIndex + ' 槽不存在）');
    tokens.push(arrayOrder ? { slotOf: slot.id, index: slotIndex } : { slotOf: slot.id, field: [slots.mapping?.field ?? 'groupId'], key });
  });
  return { list: tokens, state: [...tokens, { itemOf: listNodeId }, leaf] };
}

function faceAssets(inventory, componentSetId, mapping) {
  const set = setsOf(inventory).find((item) => item.id === componentSetId);
  return Object.entries(mapping?.values ?? {}).map(([key, label]) => {
    const variant = set?.variants?.find((item) => item.name === mapping.property + '=' + label || item.name?.endsWith('=' + label));
    const assetNodeIds = (variant?.nodes ?? []).filter((node) => node.role === 'img' || node.role === 'kv').map((node) => node.id);
    const fields = [...new Set((variant?.nodes ?? []).map((node) => node.params?.field).filter(Boolean))];
    return { key, label, variantId: variant?.id ?? null, assetNodeIds, fields };
  });
}

export function proveStateHosts({ inventories, dataContract } = {}) {
  const fields = dataContract?.fields ?? [];
  const hosts = [];
  const mappings = new Map();
  for (const field of fields.filter((item) => item.bindingKind === 'state')) {
    for (const location of field.locations ?? []) {
      const inventory = inventoryOf(inventories, location.end);
      const node = findNode(inventory, location.nodeId, location.scope);
      const relation = node ? relationTarget(inventory, node) : null;
      const componentSetId = relation?.to?.componentSetId ?? null;
      const leaf = field.path.split('.').at(-1);
      const chain = { end: location.end, screen: location.section, panel: field.path, nodeId: location.nodeId, componentSetId };
      if (!node || !componentSetId) fail(chain, '已声明状态找不到变体集');
      const mapping = field.mappingByEnd?.[location.end] ?? field.mapping;
      const id = location.end + '\0' + componentSetId + '\0' + leaf;
      const previous = mappings.get(id);
      if (previous && !sameMapping(previous, mapping)) fail(chain, '同一变体集有互相冲突的状态映射');
      mappings.set(id, mapping);
      const variant = variantOf(inventory, node);
      const listPath = field.path.replace(/\.\*\.[^.]+$/, '');
      hosts.push({ end: location.end, screen: location.section ?? null, outerVariant: variant?.name?.split('=').at(-1) ?? null,
        slot: /slot:([^./]+)/.exec(field.path)?.[1] ?? null, hostRef: { id: node.id, scope: node.scope }, listRef: { id: node.parentId, scope: node.scope }, listPath,
        statePath: field.path, leafField: leaf, componentSetId, mapping, mappingByEnd: field.mappingByEnd ?? { [location.end]: mapping },
        faces: faceAssets(inventory, componentSetId, mapping), declared: true });
    }
  }
  for (const field of fields.filter((item) => item.bindingKind === 'list')) {
    for (const end of Object.keys(field.templateByEnd ?? { [endOf(field)]: field.template })) {
      const template = field.templateByEnd?.[end] ?? field.template;
      if (!template?.id) continue;
      const inventory = inventoryOf(inventories, end);
      const node = findNode(inventory, template.id, template.scope);
      const leaf = node?.params?.state;
      if (!node || !leaf) continue;
      const relation = relationTarget(inventory, node);
      const componentSetId = relation?.to?.componentSetId ?? null;
      const variant = variantOf(inventory, node);
      const screen = (field.locations ?? []).find((location) => location.end === end)?.section ?? null;
      const chain = { end, screen, panel: variant?.name ?? field.path, nodeId: node.id, componentSetId };
      if (!componentSetId) fail(chain, '模板声明了状态，但没有确定的变体来源');
      const id = end + '\0' + componentSetId + '\0' + leaf;
      const mapping = mappings.get(id);
      if (!mapping) fail(chain, '没有唯一的同端状态映射');
      const statePath = field.path + '.*.' + leaf;
      if (hosts.some((host) => host.end === end && host.statePath === statePath && host.hostRef.id === node.id)) continue;
      const listNodeId = node.parentId;
      const tokens = listTokens(field, fields, end, listNodeId, leaf);
      hosts.push({ end, screen, outerVariant: variant?.name?.split('=').at(-1) ?? null, slot: /slot:([^./]+)/.exec(field.path)?.[1] ?? null,
        hostRef: { id: node.id, scope: node.scope }, listRef: { id: listNodeId, scope: node.scope }, listPath: field.path, statePath, leafField: leaf,
        componentSetId, mapping, mappingByEnd: { [end]: mapping }, faces: faceAssets(inventory, componentSetId, mapping),
        listPathTokens: tokens.list, statePathTokens: tokens.state, declared: false });
    }
  }
  return hosts;
}

function endOf(field) {
  return field.locations?.[0]?.end ?? 'pc';
}

export function stateContractFields(hosts) {
  const byPath = new Map();
  for (const host of hosts.filter((item) => !item.declared)) {
    const location = { end: host.end, nodeId: host.hostRef.id, scope: host.hostRef.scope, section: host.screen, name: host.leafField };
    const existing = byPath.get(host.statePath);
    if (!existing) {
      byPath.set(host.statePath, {
        path: host.statePath, bindingKind: 'state', target: 'state', valueTypes: ['string', 'number'],
        mapping: host.mapping, mappingByEnd: { ...host.mappingByEnd }, locations: [location],
      });
    } else {
      Object.assign(existing.mappingByEnd, host.mappingByEnd);
      if (!existing.locations.some((item) => item.end === location.end && item.nodeId === location.nodeId)) existing.locations.push(location);
    }
  }
  return [...byPath.values()];
}
