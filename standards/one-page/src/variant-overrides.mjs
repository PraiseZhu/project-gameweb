// 状态变体展开（c-page-render 的 isVariantSwapped）能否还原实例的结构覆写。
// 白名单与触发判定共用这一份，避免 C2 渲染与 B1/B2 早停两处漂移。
export const STRUCTURAL_OVERRIDE_TEXTUAL_FIELDS = Object.freeze([
  'name',
  'characters',
  'characterStyleOverrides',
  'styleOverrideTable',
  'pluginData',
  'sharedPluginData',
]);

const TEXTUAL_FIELDS = new Set(STRUCTURAL_OVERRIDE_TEXTUAL_FIELDS);

function unique(list) {
  return [...new Set(list)];
}

function asSet(allowed) {
  if (allowed == null) return null;
  return allowed instanceof Set ? allowed : new Set(allowed);
}

/** 返回不可还原的覆写字段与未声明的组件属性；null 表示没有结构覆写。 */
export function structuralOverrideViolation(node, allowedNames) {
  const rows = node?.instanceOverrides?.overrides ?? [];
  const fields = unique(rows.flatMap((row) => (Array.isArray(row?.overriddenFields) ? row.overriddenFields : [])));
  const names = unique(Object.keys(node?.instanceOverrides?.componentProperties ?? {}));
  const allowed = asSet(allowedNames);
  const invalidFields = fields.filter((field) => !TEXTUAL_FIELDS.has(field));
  const invalidNames = allowed ? names.filter((name) => !allowed.has(name)) : [];
  if (!invalidFields.length && !invalidNames.length) return null;
  return { fields: invalidFields, names: invalidNames };
}

export function rejectStructuralOverride(fields, names, allowed, source) {
  const allowedSet = asSet(allowed);
  const fieldList = unique(fields ?? []);
  const nameList = unique(names ?? []);
  const badFields = fieldList.filter((field) => !TEXTUAL_FIELDS.has(field));
  const badNames = allowedSet ? nameList.filter((name) => !allowedSet.has(name)) : [];
  if (badFields.length || badNames.length) {
    throw new Error('状态变体无法展开：' + source + '：结构覆写无法还原');
  }
}

function refKey(node) {
  return JSON.stringify([node?.scope ?? null, node?.id ?? null]);
}

function nodeList(inventory) {
  return [
    ...(inventory?.nodes ?? []),
    ...(inventory?.attachments?.modals ?? []).flatMap((item) => item.nodes ?? []),
    ...(inventory?.attachments?.componentSets ?? []).flatMap((item) => item.nodes ?? []),
    ...(inventory?.attachments?.components ?? []).flatMap((item) => item.nodes ?? []),
  ];
}

function componentSetOf(node, inventory) {
  const sets = inventory?.attachments?.componentSets ?? [];
  const relation = (inventory?.relations ?? []).find((row) => row.status === 'determined'
    && row.kind === 'instance-uses-variant'
    && row.from?.id === node?.id
    && (row.from?.scope ?? null) === (node?.scope ?? null));
  const setId = relation?.to?.componentSetId ?? null;
  if (setId) {
    const hit = sets.find((set) => set.id === setId);
    if (hit) return hit;
  }
  if (!node?.componentId) return null;
  return sets.find((set) => (set.variants ?? []).some((variant) => variant.id === node.componentId)) ?? null;
}

/** 页签条变体值口径与 C2 渲染一致：取「=」后的值并去掉「切换按钮/按钮」后缀。 */
export function normalizeTabVariantName(name) {
  const tail = String(name ?? '').split('=').at(-1).trim();
  return tail.replace(/(?:切换)?按钮$/u, '').trim();
}

/** 页签条实例对应的组件集变体值；非 INSTANCE 或没有组件集时为空。 */
export function tabInstanceVariantValues(inventory, node) {
  if (node?.type !== 'INSTANCE') return [];
  const set = componentSetOf(node, inventory);
  return (set?.variants ?? []).map((variant) => normalizeTabVariantName(variant.name));
}

/** C2 requests 与 B1/B2 早停共用：kind === 'tab' 且 INSTANCE 且组件集有多个变体值。 */
export function isTabExpandedInstance(inventory, node) {
  if (node?.type !== 'INSTANCE') return false;
  const relation = (inventory?.relations ?? []).find((row) => row.kind === 'tab' && row.status === 'determined'
    && row.from?.id === node.id
    && (row.from?.scope ?? null) === (node.scope ?? null));
  if (!relation) return false;
  return tabInstanceVariantValues(inventory, node).length > 1;
}

function expandedVariantRefs(nodes) {
  const keys = new Set();
  for (const node of nodes) {
    if (node?.bindings?.state) keys.add(refKey(node));
    const action = node?.action;
    if (!action || !['set-state', 'toggle-state'].includes(action.type)) continue;
    for (const target of action.targets ?? (action.target ? [action.target] : [])) {
      if (!target?.id) continue;
      keys.add(JSON.stringify([target.scope, target.id]));
      // 有些清单目标只带 id；同 id 的页面/弹窗节点也按目标处理，避免漏拦。
      if (target.scope === undefined) keys.add(JSON.stringify([null, target.id]));
    }
  }
  return keys;
}

function isExpandedVariantInstance(node, inventory, expandedKeys) {
  if (node?.role === 'dropmenu') return true;
  if (expandedKeys.has(refKey(node))) return true;
  // target 只写 id 时按页面/弹窗同 id 兜底。
  if (expandedKeys.has(JSON.stringify([null, node?.id]))) return true;
  if (isTabExpandedInstance(inventory, node)) return true;
  if (node?.params?.state) {
    const set = componentSetOf(node, inventory);
    if (set && (set.componentPropertyDefinitions ? Object.values(set.componentPropertyDefinitions).some((def) => def?.type === 'VARIANT') : false)) {
      return true;
    }
  }
  return false;
}

function sectionNumberOf(node, byId) {
  const seen = new Set();
  let current = node;
  while (current && current.id != null && !seen.has(current.id)) {
    seen.add(current.id);
    if (current.role === 'sec') {
      const number = Number.parseInt(current.label, 10) || Number(/^sec\/([0-9]+)/.exec(current.name ?? '')?.[1]);
      return Number.isSafeInteger(number) && number > 0 ? number : null;
    }
    current = current.parentId != null ? byId.get(current.parentId) : null;
  }
  return null;
}

function containerPath(node, byId) {
  const names = [];
  let current = node;
  const seen = new Set();
  while (current && current.id != null && !seen.has(current.id)) {
    seen.add(current.id);
    if (current.name) names.push(String(current.name));
    current = current.parentId != null ? byId.get(current.parentId) : null;
  }
  names.reverse();
  if (names.length === 1 && Array.isArray(node.ancestorNames) && node.ancestorNames.length) {
    const fallback = [...node.ancestorNames, node.name].filter(Boolean).map(String);
    return fallback.join(' / ');
  }
  return names.join(' / ');
}

/** 扫描单端清单里必然或已绑定状态变体展开的实例的结构覆写。 */
export function structuralOverrideFindings(end, inventory) {
  if (!inventory) return [];
  const nodes = nodeList(inventory);
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const expandedKeys = expandedVariantRefs(nodes);
  const out = [];
  for (const node of nodes) {
    if (!node?.instanceOverrides) continue;
    if (!isExpandedVariantInstance(node, inventory, expandedKeys)) continue;
    const set = componentSetOf(node, inventory);
    const allowed = set ? new Set(Object.keys(set.componentPropertyDefinitions ?? {})) : null;
    const violation = structuralOverrideViolation(node, allowed);
    if (!violation) continue;
    const location = containerPath(node, byId);
    const parts = [];
    if (violation.fields.length) parts.push('非法覆写字段：' + violation.fields.join('、'));
    if (violation.names.length) parts.push('未在组件集声明的组件属性：' + violation.names.join('、'));
    const name = node.name || node.label || node.id;
    out.push({
      end,
      section: sectionNumberOf(node, byId),
      nodeId: node.id,
      object: String(name),
      missing: `节点「${name}」${location ? '（' + location + '）' : ''}是状态变体展开实例，`
        + parts.join('；')
        + '。请改回组件母版或重置实例覆写后再交。',
      fields: violation.fields,
      names: violation.names,
    });
  }
  return out;
}
