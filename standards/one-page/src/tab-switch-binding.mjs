/**
 * tab/switch 结构对应分析（已确认决定 6/7/10，consumer-assumptions.md A4）：
 *
 *   switch/ 组件集的变体属性值即每个面板的页签状态；
 *   tab/ 页签按钮对象名（去 btn/ 前缀）等于哪个变体属性值就切到哪个变体面板，
 *   无论在哪个面板里点都一样；
 *   每个 switch 面板变体内嵌的页签条变体，其 VARIANT 轴属性值必须等于该面板
 *   变体属性值。两边对不上、一个按钮对出多个变体、或一个变体都没对上时：
 *   不生成合同，照旧出卡，并在诊断里写明原因（TAB_VARIANT_MISMATCH）。
 *
 * 本模块只做结构事实分析，不做任何名字相似度推断，也不静默选边。
 */
export const TAB_VARIANT_MISMATCH = 'TAB_VARIANT_MISMATCH';
export const TAB_CONTRACT_CONFLICT = 'TAB_CONTRACT_CONFLICT';

/** 变体属性值：变体名 `=` 号后段，与 obligations.mjs 的 valueOf 同口径 */
export const tabVariantValue = (variant) => String(variant?.name ?? '').split('=').at(-1).trim();

/** 按钮对象名：只去 btn/ 前缀，剩余部分必须与变体属性值精确相等。
 *  不做任何后缀剥离或近似归一（复审决定）：btn/国服按钮 对 国服 不匹配。 */
export const tabButtonName = (node) => String(node?.name ?? node?.label ?? '')
  .trim()
  .replace(/^btn\s*\/\s*/iu, '')
  .trim();

const refOf = (node) => node ? { id: node.id, scope: node.scope ?? 'page' } : null;

/**
 * 分析一个 tab → switch 组的结构事实。
 * @param inventory B1 inventory（nodes / relations / attachments.componentSets）
 * @param hostOwner switch 宿主节点（page scope）
 * @param tabRef tab 容器引用（page scope，relation 的 from）
 * @returns {{
 *   set: object|null, panels: Array, derivable: boolean, diagnosis: Array,
 *   tabInstance: object|null,    // 页实例展平的页签条节点
 *   buttons: Array<{node, leafId, name}>,
 *   mapping: Array<{button, leafId, name, target|null, reason:null|string}>,
 *   consistency: Array<{panel, expected, actual, ok}>
 * }}
 */
export function analyzeTabSwitch(inventory, hostOwner, tabRef) {
  const nodes = [];
  for (const node of inventory.nodes ?? []) nodes.push(node);
  for (const set of inventory.attachments?.componentSets ?? []) {
    for (const node of set.nodes ?? []) if (!nodes.some((item) => item.id === node.id)) nodes.push(node);
  }
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const relations = (inventory.relations ?? []).filter((row) => row.status === 'determined');

  // ── 面板变体集合 ─────────────────────────────────────────────
  const setRef = relations.find((row) => row.kind === 'instance-uses-variant' && row.from?.id === hostOwner.id)?.to;
  const setId = setRef?.componentSetId ?? null;
  const set = (inventory.attachments?.componentSets ?? []).find((item) => item.id === setId) ?? null;
  // 变体条目自身没有 scope 字段；组件集变体的正确范围是 component-set:<组件集ID>，
  // 与编译器 pagination.panels 同口径。缺省补成 page 会让义务合同与做页侧错配（H29）。
  const panels = (set?.variants ?? []).map((variant) => ({ ...variant, scope: variant.scope ?? (set ? 'component-set:' + set.id : undefined) }));

  // ── 一致性校验：每个面板变体内嵌页签条实例的 VARIANT 轴值 == 该面板变体属性值 ──
  // 前提条件（已确认决定 10 补充约束）：只有组件集内嵌 tab/ 页签条的 switch 才按页签处理。
  // 没有 tab/ 页签条的 switch（如有视频/空状态这类数据状态变体）一律不进入 tab 对应与一致性校验。
  const scope0 = set ? 'component-set:' + set.id : null;
  const hasEmbeddedTab = Boolean(set && panels.length && panels.some((variant) =>
    nodes.some((node) => node.role === 'tab' && node.scope === scope0 && node.ancestorIds?.includes(variant.id))));
  if (!hasEmbeddedTab) {
    return { set, panels, derivable: false, diagnosis: [], consistency: [], buttons: [], mapping: [], tabSetId: null, hasEmbeddedTab: false };
  }
  const consistency = [];
  for (const variant of panels) {
    const value = tabVariantValue(variant);
    const scope = set ? 'component-set:' + set.id : null;
    const embedded = nodes.filter((node) => node.role === 'tab'
      && node.scope === scope && node.ancestorIds?.includes(variant.id));
    if (!embedded.length) {
      consistency.push({ panel: refOf(variant), expected: value, actual: null, ok: false, reason: 'embedded-tab-missing' });
      continue;
    }
    for (const tab of embedded) {
      const axis = Object.entries(tab.componentProperties ?? {}).find(([, props]) => props?.type === 'VARIANT');
      const actual = axis ? String(axis[1]?.value ?? '') : null;
      consistency.push({ panel: refOf(variant), tab: refOf(tab), expected: value, actual,
        ok: actual === value, reason: actual === value ? null : 'variant-value-mismatch' });
    }
    if (embedded.length > 1) consistency.push({ panel: refOf(variant), expected: value, actual: null, ok: false, reason: 'embedded-tab-ambiguous' });
  }

  // ── 按钮集合：页签条变体（组件集）内所有 btn/hot 叶子，按 leafId 去重 ──
  const tabSetId = relations.find((row) => row.kind === 'instance-uses-variant' && row.from?.id === tabRef?.id)?.to?.componentSetId
    ?? (() => {
      // 页签条变体组件集：任一面板内嵌 tab 实例的 instance-uses-variant 目标的组件集
      const embedded = nodes.find((node) => node.role === 'tab' && String(node.scope ?? '').startsWith('component-set:')
        && panels.some((variant) => node.ancestorIds?.includes(variant.id)));
      return relations.find((row) => row.kind === 'instance-uses-variant' && row.from?.id === embedded?.id)?.to?.componentSetId ?? null;
    })();
  const tabSet = (inventory.attachments?.componentSets ?? []).find((item) => item.id === tabSetId) ?? null;
  const seen = new Set();
  const buttons = (tabSet?.nodes ?? []).filter((node) => {
    if (!['btn', 'hot'].includes(node.role) || seen.has(node.id)) return false;
    if (!panels.length || !tabSet.variants?.some((variant) => node.ancestorIds?.includes(variant.id) || node.parentId === variant.id)) return false;
    seen.add(node.id);
    return true;
  }).map((node) => ({ node, leafId: node.id, name: tabButtonName(node) }));

  // ── 按钮对象名 ↔ switch 变体属性值 ──────────────────────────
  // 同一名字在每个页签条变体里各出现一次是结构复制，不算重复；
  // 只有同一个变体内重名才是重复。映射按名字唯一去重后的 canonical leaf 计算。
  const perVariantNames = new Map();
  for (const button of buttons) {
    const variantId = tabSet.variants?.find((variant) => button.node.ancestorIds?.includes(variant.id) || button.node.parentId === variant.id)?.id ?? '?';
    if (!perVariantNames.has(variantId)) perVariantNames.set(variantId, new Map());
    const bucket = perVariantNames.get(variantId);
    bucket.set(button.name, (bucket.get(button.name) ?? 0) + 1);
  }
  const duplicatesWithinVariant = [];
  for (const [variantId, bucket] of perVariantNames) {
    for (const [name, count] of bucket) if (count > 1) duplicatesWithinVariant.push({ variantId, name, count });
  }
  const canonicalByName = new Map();
  for (const button of buttons) if (!canonicalByName.has(button.name)) canonicalByName.set(button.name, button);
  const mapping = [...canonicalByName.values()].map((button) => {
    const targets = panels.filter((variant) => tabVariantValue(variant) === button.name);
    return {
      ...button,
      target: targets.length === 1 ? refOf(targets[0]) : null,
      reason: targets.length === 1 ? null : targets.length ? 'multiple-variant-matches' : 'no-variant-match',
    };
  });

  // ── 可推出性：集合结构 + 一致性全部通过 ─────────────────────
  const diagnosis = [];
  if (!set || !panels.length) diagnosis.push({ reason: 'panels-not-component-set-variants', message: 'switch 面板不是组件集变体，变体属性值不可读' });
  for (const row of consistency) {
    if (!row.ok) diagnosis.push({ code: TAB_VARIANT_MISMATCH, reason: row.reason, panel: row.panel, tab: row.tab ?? null, expected: row.expected, actual: row.actual,
      message: `内嵌页签条变体值与面板变体值不一致：面板 ${row.panel?.id} 期望「${row.expected}」实际「${row.actual ?? '缺失'}」` });
  }
  // ── 完整一一对应：按钮值不重复，每个按钮唯一命中一个面板，每个面板都有对应按钮 ──
  const coveredPanels = new Set(mapping.filter((row) => row.target).map((row) => row.target.id));
  for (const row of mapping) {
    if (!row.reason) continue;
    diagnosis.push({ code: TAB_VARIANT_MISMATCH, reason: row.reason, leafId: row.leafId, buttonName: row.name,
      message: row.reason === 'multiple-variant-matches'
        ? `按钮对象名「${row.name}」对出多个变体（多重命中）`
        : `按钮对象名「${row.name}」对不上任何变体属性值（零命中）` });
  }
  for (const dup of duplicatesWithinVariant) {
    diagnosis.push({ code: TAB_VARIANT_MISMATCH, reason: 'duplicate-button-name', buttonName: dup.name, variantId: dup.variantId,
      message: `按钮对象名「${dup.name}」在同一页签条变体内重复出现 ${dup.count} 次，一一对应不成立` });
  }
  for (const variant of panels) {
    if (!coveredPanels.has(variant.id)) diagnosis.push({ code: TAB_VARIANT_MISMATCH, reason: 'panel-without-button', panel: refOf(variant), expected: tabVariantValue(variant),
      message: `面板变体「${tabVariantValue(variant)}」没有对应按钮（覆盖不全）` });
  }
  // ── 可推出性：集合结构 + 一致性全部通过 + 完整一一对应 ──
  const derivable = Boolean(set && panels.length >= 1 && buttons.length
    && consistency.length && consistency.every((row) => row.ok)
    && mapping.every((row) => !row.reason)
    && !duplicatesWithinVariant.length
    && panels.every((variant) => coveredPanels.has(variant.id)));
  return { set, panels, derivable, diagnosis, consistency, buttons, mapping, tabSetId, hasEmbeddedTab };
}

/**
 * 单个控件（variant 面板内的 btn/hot，组件集作用域或展平 id）的激活目标判定。
 * @returns {{
 *   resolvable: boolean, target: object|null, reason: string|null,
 *   tabInstanceId: string|null,   // 展平到的页签条实例 id
 *   leafId: string|null, name: string|null,
 *   marker: object|null,          // implicitClick 标记（若能映射到页实例）
 *   markerOk: boolean, markerReason: string|null,
 * }}
 */
export function resolveTabControl(inventory, hostOwner, control, analysis) {
  const nodes = [];
  for (const node of inventory.nodes ?? []) nodes.push(node);
  for (const set of inventory.attachments?.componentSets ?? []) {
    for (const node of set.nodes ?? []) if (!nodes.some((item) => item.id === node.id)) nodes.push(node);
  }
  const byId = new Map(nodes.map((node) => [node.id, node]));

  // 展平 id 链：I<inst>;<leaf> 或嵌套 I<inst>;<sub-inst>;<leaf>；找到控件归属的内嵌页签条实例
  const chainPrefix = [];
  let rest = control.id;
  while (rest.startsWith('I') && rest.includes(';')) {
    chainPrefix.push(rest.slice(0, rest.indexOf(';')));
    rest = rest.slice(rest.indexOf(';') + 1);
  }
  const leafId = rest;

  // 控件必须实际归属一个 tab/ 页签条容器：直接祖先有 tab/ 节点，或展平链前缀解出的
  // 容器实例存在且 role 为 tab。leaf id 相同但祖先不是 tab/ 的控件不算页签项。
  const containerInstanceId = chainPrefix.length ? chainPrefix.at(-1).slice(1) : null;
  const directTabAncestor = control.ancestorIds?.map((id) => byId.get(id)).find((node) => node?.role === 'tab') ?? null;
  const containerInstance = containerInstanceId ? byId.get(containerInstanceId) : null;
  const inTabBar = Boolean(directTabAncestor) || Boolean(containerInstance && containerInstance.role === 'tab');
  const tabInstance = directTabAncestor ?? (containerInstance?.role === 'tab' ? containerInstance : null);
  if (!inTabBar) {
    return { resolvable: false, target: null, reason: 'control-not-in-tab-bar', tabInstanceId: null, leafId, name: null, marker: null, markerOk: false, markerReason: null };
  }
  // 同一名字在每个页签条变体里有不同的 leaf id；先按 leafId 精确找，
  // 找不到就按「按钮对象名」归并到 canonical leaf（变体复制叶子视为同一按钮）。
  const direct = analysis.mapping.find((row) => row.leafId === leafId);
  const controlLeaf = analysis.buttons.find((button) => button.leafId === leafId);
  const match = direct ?? (controlLeaf ? analysis.mapping.find((row) => row.name === controlLeaf.name) : null);
  if (!match) return { resolvable: false, target: null, reason: 'control-not-in-tab-bar', tabInstanceId: tabInstance?.id ?? null, leafId, name: null, marker: null, markerOk: false, markerReason: null };

  // ── implicitClick 交叉验证（作用域映射：展平链反解出页实例后代 id） ──
  let marker = null, markerReason = null;
  const tabInstanceRef = tabInstance ?? null;
  if (tabInstanceRef && control.implicitClick?.kind === 'tab-item') {
    marker = control.implicitClick;
  }
  if (!marker && chainPrefix.length) {
    // 面板变体内嵌页签条展平：页实例后代 id 为 I<host>;<内嵌tab实例>;<leaf>
    const pageId = 'I' + hostOwner.id + ';' + (tabInstance?.id ? tabInstance.id + ';' : '') + leafId;
    const flattened = byId.get(pageId);
    if (flattened?.implicitClick?.kind === 'tab-item') marker = flattened.implicitClick;
  }
  if (marker) {
    if (marker.switch?.id !== hostOwner.id) markerReason = 'marker-switch-mismatch';
    else if (tabInstanceRef && marker.tab?.id && !String(marker.tab.id).endsWith(';' + tabInstanceRef.id) && marker.tab.id !== tabInstanceRef.id) {
      markerReason = 'marker-tab-mismatch';
    }
  }
  const markerOk = Boolean(marker && !markerReason);

  // 报告顺序：按钮对象名命中情况最具体（多重命中/零命中），先于一致性校验失败。
  if (match.reason) return { resolvable: false, target: null, reason: match.reason, tabInstanceId: tabInstanceRef?.id ?? null, leafId, name: match.name, marker, markerOk, markerReason };
  if (!analysis.derivable) return { resolvable: false, target: null, reason: 'consistency-failed', tabInstanceId: tabInstanceRef?.id ?? null, leafId, name: match.name, marker, markerOk, markerReason };
  if (markerReason) return { resolvable: false, target: null, reason: markerReason, tabInstanceId: tabInstanceRef?.id ?? null, leafId, name: match.name, marker, markerOk, markerReason };
  return { resolvable: true, target: match.target, reason: null, tabInstanceId: tabInstanceRef?.id ?? null, leafId, name: match.name, marker, markerOk, markerReason };
}
