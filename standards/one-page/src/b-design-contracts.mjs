import { LANG_WHITELIST_CONTRACT, MULTISHEET_CONTRACT } from '../../figma-naming/spec/onepage.mjs';

export const DESIGN_CONTRACTS_SCHEMA = 'b-design-contracts/v1';

function nodesOf(inventory) {
  if (!inventory || typeof inventory !== 'object') return [];
  const out = [];
  const seen = new Set();
  const add = (node) => {
    if (!node || typeof node !== 'object') return;
    if (node.id != null) {
      if (seen.has(node.id)) return;
      seen.add(node.id);
    }
    out.push(node);
  };
  const addGroup = (item) => {
    if (!item || typeof item !== 'object') return;
    for (const node of item.nodes || []) add(node);
    for (const variant of item.variants || []) {
      for (const node of variant.nodes || []) add(node);
      add(variant);
    }
    add(item);
  };
  for (const node of Array.isArray(inventory.nodes) ? inventory.nodes : []) add(node);
  for (const item of inventory.attachments?.modals || []) addGroup(item);
  for (const list of [inventory.componentSets, inventory.attachments?.componentSets]) {
    for (const item of list || []) addGroup(item);
  }
  for (const list of [inventory.components, inventory.attachments?.components]) {
    for (const item of list || []) addGroup(item);
  }
  return out;
}

function canvasWidthOf(inventory) {
  const width = Number(inventory?.root?.box?.w || inventory?.page?.box?.w || inventory?.page?.pageBox?.w || 0);
  return Number.isFinite(width) && width > 0 ? width : 0;
}

function ancestorNodes(node, byId) {
  const out = [];
  for (const id of node?.ancestorIds || []) {
    const found = byId.get(id);
    if (found) out.push(found);
  }
  if (!out.length && node?.parentId) {
    let current = byId.get(node.parentId);
    const seen = new Set();
    while (current && !seen.has(current.id)) {
      seen.add(current.id);
      out.unshift(current);
      current = byId.get(current.parentId);
    }
  }
  return out;
}

export function validateLangWhitelistTemplate(templateObj) {
  const errors = [];
  if (!templateObj || typeof templateObj !== 'object' || Array.isArray(templateObj)) {
    return { ok: false, empty: false, errors: ['白名单模板必须是对象'] };
  }
  for (const key of LANG_WHITELIST_CONTRACT.requiredKeys) {
    if (!Object.hasOwn(templateObj, key)) errors.push(`白名单模板缺 ${key}`);
  }
  if (!Array.isArray(templateObj.global)) errors.push('白名单模板 global 必须是数组');
  else if (templateObj.global.length) errors.push('标准仓白名单 global 必须为空数组（零业务词）');
  if (!templateObj.byLang || typeof templateObj.byLang !== 'object' || Array.isArray(templateObj.byLang)) {
    errors.push('白名单模板 byLang 必须是对象');
  } else if (Object.keys(templateObj.byLang).length) {
    errors.push('标准仓白名单 byLang 必须为空对象（零业务词）');
  }
  return { ok: errors.length === 0, empty: errors.length === 0, errors };
}

export function extractMultiSheetStructure(l10nSnapshot) {
  const base = {
    schema: MULTISHEET_CONTRACT.schema,
    detected: false,
    sheetCount: 0,
    sheets: [],
  };
  if (!l10nSnapshot) return base;
  let entries = null;
  if (Array.isArray(l10nSnapshot)) entries = l10nSnapshot;
  else if (typeof l10nSnapshot === 'object') {
    if (Array.isArray(l10nSnapshot.sheets)) entries = l10nSnapshot.sheets;
    else if (Array.isArray(l10nSnapshot.tables)) entries = l10nSnapshot.tables;
    else if (Array.isArray(l10nSnapshot.values)) entries = [l10nSnapshot];
    else if (l10nSnapshot.table && Array.isArray(l10nSnapshot.table.values)) {
      entries = [{
        ...l10nSnapshot.table,
        ...(l10nSnapshot.name != null ? { name: l10nSnapshot.name } : {}),
        ...(l10nSnapshot.sheetId != null ? { sheetId: l10nSnapshot.sheetId } : {}),
        ...(l10nSnapshot.source != null ? { source: l10nSnapshot.source } : {}),
      }];
    }
  }
  if (!Array.isArray(entries)) return base;
  const sheets = [];
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) || !Array.isArray(entry.values)) continue;
    sheets.push({
      index,
      sheetName: entry.sheetName ?? entry.name ?? entry.title ?? null,
      sheetId: entry.sheetId ?? null,
      rowCount: entry.values.length,
    });
  }
  return {
    schema: MULTISHEET_CONTRACT.schema,
    detected: sheets.length > 1,
    sheetCount: sheets.length,
    sheets,
  };
}

function extractWideModalBackdrops(end, inventory) {
  const out = [];
  const nodes = nodesOf(inventory);
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const canvasWidth = canvasWidthOf(inventory);
  const seen = new Set();
  for (const node of nodes) {
    const marked = node?.wideModalBackdrop;
    if (marked && marked.wide) {
      const key = `${marked.modalId}:${node.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        end,
        modalId: marked.modalId ?? null,
        modalName: marked.modalName ?? null,
        nodeId: node.id,
        nodeName: node.name ?? null,
        nodeWidth: marked.nodeWidth,
        canvasWidth: marked.canvasWidth,
        overflowPx: marked.overflowPx,
        layoutMode: marked.layoutMode || 'viewport-cover-crop-x',
      });
    }
  }
  if (canvasWidth > 0) {
    for (const modal of nodes.filter((node) => node?.role === 'modal' && node?.status !== 'skipped')) {
      for (const node of nodes) {
        if (!node || !(node.role === 'bg' || (node.role === 'img' && node.part !== 'foreground'))) continue;
        if (!(node.ancestorIds || []).includes(modal.id)) continue;
        const width = Number(node.box?.w);
        if (!Number.isFinite(width) || width <= canvasWidth) continue;
        const key = `${modal.id}:${node.id}`;
        const existingIndex = out.findIndex((row) => row.end === end && `${row.modalId}:${row.nodeId}` === key);
        if (existingIndex >= 0) continue;
        const overflowPx = Number((width - canvasWidth).toFixed(2));
        out.push({
          end,
          modalId: modal.id,
          modalName: modal.name ?? null,
          nodeId: node.id,
          nodeName: node.name ?? null,
          nodeWidth: width,
          canvasWidth,
          overflowPx,
          layoutMode: 'viewport-cover-crop-x',
        });
      }
    }
  }
  void byId;
  return out;
}

function extractTimeStateVariants(end, inventory) {
  const out = [];
  const sets = inventory?.componentSets ?? inventory?.attachments?.componentSets ?? [];
  for (const set of sets) {
    const contract = set?.timeStateVariants;
    if (!contract?.hasDisable) continue;
    out.push({
      end,
      componentSetId: set.id,
      componentSetName: set.name ?? null,
      hasDisable: contract.hasDisable === true,
      canonicalState: contract.canonicalState || 'disable',
      property: contract.property ?? null,
      values: Array.isArray(contract.values) ? [...contract.values] : [],
      disableVariantIds: Array.isArray(contract.disableVariantIds) ? [...contract.disableVariantIds] : [],
    });
  }
  return out;
}

function extractModalBackContracts(end, inventory) {
  const out = [];
  const nodes = nodesOf(inventory);
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const relations = (inventory?.relations || []).filter((row) => row?.kind === 'modal-back');
  const seenTriggers = new Set();
  for (const relation of relations) {
    const triggerId = relation.from?.id ?? null;
    const targetId = relation.to?.id ?? null;
    const trigger = triggerId ? byId.get(triggerId) : null;
    const target = targetId ? byId.get(targetId) : null;
    const action = trigger?.action?.type === 'back-modal' ? trigger.action : null;
    const fromModalId = action?.fromModal?.id ?? relation.evidence?.fromModalId ?? null;
    const fromModal = fromModalId ? byId.get(fromModalId) : null;
    if (triggerId) seenTriggers.add(triggerId);
    out.push({
      end,
      triggerNodeId: triggerId,
      triggerName: trigger?.name ?? null,
      fromModalId,
      fromModalName: fromModal?.name ?? action?.fromModal?.name ?? null,
      targetModalId: targetId,
      targetModalName: target?.name ?? null,
      rawParam: trigger?.params?.back ?? (action ? action.target : null),
      source: relation.source ?? action?.source ?? 'figma:name:@back',
    });
  }
  for (const trigger of nodes) {
    if (trigger?.action?.type !== 'back-modal' || seenTriggers.has(trigger.id)) continue;
    const targetId = trigger.action.targets?.[0]?.id ?? null;
    const target = targetId ? byId.get(targetId) : null;
    const fromModalId = trigger.action.fromModal?.id ?? null;
    const fromModal = fromModalId ? byId.get(fromModalId) : null;
    out.push({
      end,
      triggerNodeId: trigger.id,
      triggerName: trigger.name ?? null,
      fromModalId,
      fromModalName: fromModal?.name ?? null,
      targetModalId: targetId,
      targetModalName: target?.name ?? null,
      rawParam: trigger.params?.back ?? trigger.action.target ?? null,
      source: trigger.action.source ?? 'figma:name:@back',
    });
  }
  return out;
}

function extractVerticalCenterRegions(end, inventory) {
  const out = [];
  const nodes = nodesOf(inventory);
  const byId = new Map(nodes.map((node) => [node.id, node]));
  for (const node of nodes) {
    const declared = node?.params?.align === 'v-center' || node?.verticalAlign?.mode === 'center';
    if (!declared) continue;
    const ancestors = ancestorNodes(node, byId);
    const parentSwitch = [...ancestors].reverse().find((item) => item?.role === 'switch') ?? null;
    out.push({
      end,
      nodeId: node.id,
      nodeName: node.name ?? null,
      role: node.role ?? null,
      scope: node.scope ?? null,
      parentSwitchId: parentSwitch?.id ?? null,
      align: 'v-center',
      source: node.verticalAlign?.source ?? 'figma:name:@align',
    });
  }
  return out;
}

export function extractDesignContracts({
  inventories = {},
  l10nSnapshot = null,
  whitelistTemplate = null,
  projectWhitelistOverride = null,
} = {}) {
  const wideModalBackdrops = [];
  const timeStateVariants = [];
  const modalBackContracts = [];
  const verticalCenterRegions = [];
  for (const end of ['pc', 'mobile']) {
    const inventory = inventories?.[end];
    if (!inventory) continue;
    wideModalBackdrops.push(...extractWideModalBackdrops(end, inventory));
    timeStateVariants.push(...extractTimeStateVariants(end, inventory));
    modalBackContracts.push(...extractModalBackContracts(end, inventory));
    verticalCenterRegions.push(...extractVerticalCenterRegions(end, inventory));
  }
  const whitelistValidation = whitelistTemplate == null
    ? { ok: true, errors: [] }
    : validateLangWhitelistTemplate(whitelistTemplate);
  return {
    schema: DESIGN_CONTRACTS_SCHEMA,
    wideModalBackdrops,
    timeStateVariants,
    modalBackContracts,
    multiSheetTranslation: extractMultiSheetStructure(l10nSnapshot),
    verticalCenterRegions,
    langWhitelistPolicy: {
      defaultTemplatePath: LANG_WHITELIST_CONTRACT.defaultTemplatePath,
      standardRepoEmpty: whitelistTemplate == null ? true : whitelistValidation.ok,
      projectOverrideProvided: projectWhitelistOverride != null,
    },
  };
}
