import { resolvePageRoot } from '../inventory.mjs';
import { variantPropertyName, variantPropertyPairs } from '../lang-axis.mjs';
import { LANG_CODES } from '../../../spec/onepage.mjs';
import { parseOnePageName } from './names.mjs';
import { fieldWord, looksDynamicText, sampleFields } from './dynamic-fields.mjs';

const slice = new Set(['img', 'bg', 'kv']);
const definitions = new Set(['COMPONENT', 'COMPONENT_SET']);
const interaction = /^(default|normal|hover|pressed|active|disabled|focus|focused|rest|up|down|idle|highlight|selected|current)$/i;
export const cleanImageName = name => name.replace(/\s*\[replaceable\]/gi, '');

export function wizardTree(snapshot, options) {
  const document = snapshot?.document ?? snapshot;
  if (!document?.id) throw new Error('快照缺少文档节点');
  const sectionId = options.sectionId ?? snapshot.sectionId;
  let { page } = resolvePageRoot(document, options.requestedNodeId ?? sectionId);
  if ((!page || page.type === 'DOCUMENT') && !options.requestedNodeId && (!sectionId || sectionId === document.id)) {
    const findPages = node => {
      const resolved = resolvePageRoot(node);
      if (node.type !== 'DOCUMENT' && resolved.page?.children?.some(child => parseOnePageName(child.name, child).prefix === 'sec')) return [resolved.page];
      return (node.children || []).flatMap(findPages);
    };
    const pages = findPages(document);
    if (pages.length === 1) [page] = pages;
  }
  if (!page || page.type === 'DOCUMENT') throw new Error('无法确定页面，请指定 requestedNodeId');
  const byId = new Map();
  function visit(node, parent, context) {
    if (typeof node.id !== 'string' || !node.id || byId.has(node.id)) throw new Error('快照节点必须有唯一字符串 id');
    const name = node.name ?? '';
    const parsed = parseOnePageName(/^img\//i.test(name) ? cleanImageName(name) : name, node);
    const prefix = parsed.prefix;
    const inPage = (context.inPage || node === page) && !definitions.has(node.type);
    const excluded = context.excluded || prefix === 'ref' || node.visible === false;
    const row = {
      node, parent, parsed, prefix, inPage, excluded,
      section: prefix === 'sec' ? node : context.section,
      list: prefix === 'list' ? node : context.list,
      asset: context.asset,
      instance: context.instance,
      path: [...(context.path || []), name || node.id],
      index: byId.size,
    };
    byId.set(node.id, row);
    for (const child of node.children || []) {
      visit(child, row, {
        ...row, asset: context.asset || (slice.has(prefix) ? prefix : null),
        instance: node.type === 'INSTANCE' ? row : row.instance,
      });
    }
  }
  visit(document, null, {});
  return { document, page, byId, fileKey: options.fileKey ?? snapshot.fileKey, sectionId: sectionId ?? page.id };
}

export function variantAxes(row, tree, snapshot) {
  const { node } = row;
  const component = tree.byId.get(node.componentId);
  const setId = snapshot.components?.[node.componentId]?.componentSetId;
  const set = component?.parent?.node.type === 'COMPONENT_SET' ? component.parent.node : tree.byId.get(setId)?.node;
  const axes = new Map();
  const add = (property, values) => {
    if (!axes.has(property)) axes.set(property, new Set());
    for (const value of values) if (typeof value === 'string') axes.get(property).add(value);
  };
  for (const source of [set, snapshot.componentSets?.[setId], component?.node, node]) {
    for (const [key, def] of Object.entries(source?.componentPropertyDefinitions || {})) {
      if (def?.variantOptions) add(key, def.variantOptions);
    }
  }
  for (const variant of set?.children || []) {
    for (const { key, value } of variantPropertyPairs(variant.name)) {
      const property = [...axes.keys()].find(axis => variantPropertyName(axis) === key) ?? key;
      add(property, [value]);
    }
  }
  const variants = [...axes].filter(([, values]) => values.size > 1)
    .map(([property, values]) => ({ property, values: [...values] }));
  if (variants.some(({ property, values }) => variantPropertyName(property) === 'lang' && values.every(value => LANG_CODES.includes(value)))) return [];
  if (['dropmenu', 'modal', 'switch'].includes(row.prefix) || row.instance?.prefix === 'dropmenu') return [];
  return variants.filter(({ property, values }) => {
    const key = variantPropertyName(property);
    return !['lang', 'language', 'open'].includes(key)
      && !values.every(value => /^(on|off)$/i.test(value))
      && !(row.prefix === 'btn' && values.every(value => interaction.test(value)));
  });
}

export function fieldKind(row) {
  if (!row?.inPage || row.excluded || row.parsed.params.field || row.asset === 'bg' || row.asset === 'kv') return null;
  if (row.prefix === 'img') return 'image';
  if (row.node.type === 'TEXT' && !row.asset && (!row.prefix || row.prefix === 'dyn')) return 'text';
  return null;
}

export function scanDynamicCandidates(snapshot, options = {}) {
  const tree = wizardTree(snapshot, options);
  const rows = [...tree.byId.values()].filter(row => row.inPage && !row.excluded && !row.asset);
  const sections = rows.filter(row => row.prefix === 'sec');
  const first = sections.find(row => /^1(?:\D|$)/.test(row.parsed.label)) ?? sections[0];
  const listItems = new Map();
  for (const row of rows.filter(row => row.prefix === 'list')) {
    const items = (row.node.children || []).map(node => tree.byId.get(node.id))
      .filter(item => item.prefix === 'item' && !item.excluded);
    const template = items.find(item => item.parsed.params.template);
    listItems.set(row.node.id, { items, representative: template ?? items[0] });
  }

  const candidates = [];
  const used = new Set();
  function add(row, kind, props = {}) {
    const { node, section, list, instance } = row;
    const screen = section && tree.byId.get(section.id);
    const sectionKey = screen ? fieldWord(screen.parsed.label.replace(/^\d+[-_ ]*/, ''), 'section' + (sections.indexOf(screen) + 1)) : null;
    const module = (list && tree.byId.get(list.id)) || instance;
    const fallback = { show: 'visible', list: 'items', state: 'status', image: 'image', text: 'text' }[kind];
    const leaf = kind === 'show' ? fallback : fieldWord(node.name === node.characters ? '' : row.parsed.label, fallback);
    const relative = kind !== 'list' && kind !== 'show' && props.listId;
    const moduleKey = module && module !== row ? fieldWord(module.parsed.label, module.prefix === 'list' ? 'items' : 'card') : null;
    const parent = relative ? props.listId : [sectionKey, moduleKey].filter(Boolean).join('.');
    const prefix = parent ? parent + (relative ? ':' : '.') : '';
    let suggestedLeaf = leaf;
    for (let serial = 2; used.has(prefix + suggestedLeaf); serial++) suggestedLeaf = leaf + serial;
    used.add(prefix + suggestedLeaf);
    const suggestion = relative ? suggestedLeaf : prefix + suggestedLeaf;
    candidates.push({
      nodeId: node.id, kind, name: node.name ?? '', path: row.path, section: section?.name ?? null,
      module: module?.node.name ?? null, choice: 'static', suggestedPath: suggestion,
      ...props,
    });
  }
  const representativeIds = new Set([...listItems.values()].map(({ representative }) => representative?.node.id));
  const extras = new Set((options.extraFields || []).map(value => typeof value === 'string' ? value : value.nodeId));
  for (const row of tree.byId.values()) {
    if (!row.inPage || row.excluded) continue;
    const params = row.parsed.params;
    if (row.prefix === 'sec' && !row.asset && row !== first && !params.show) add(row, 'show');
    if (listItems.has(row.node.id)) {
      const { items, representative } = listItems.get(row.node.id);
      add(row, 'list', {
        choices: ['static', 'list', 'slots'], existingData: params.data ?? null,
        autoLayout: ['HORIZONTAL', 'VERTICAL', 'GRID'].includes(row.node.layoutMode),
        layoutMode: row.node.layoutMode ?? null, itemIds: items.map(item => item.node.id),
        templateId: representative?.node.id ?? null,
      });
    }
    if (row.node.type === 'INSTANCE' && !row.asset && !params.state) {
      const axes = variantAxes(row, tree, snapshot);
      if (axes.length) add(row, 'state', { axes, listId: row.list?.id ?? null });
    }
    const kind = fieldKind(row);
    if (!kind) continue;
    const listId = row.list?.id ?? null;
    const { representative } = listItems.get(listId) || {};
    const inRepresentative = representative && row.path.length > representative.path.length
      && ancestors(row).some(parent => representativeIds.has(parent.node.id) && parent === representative);
    if (inRepresentative || extras.has(row.node.id) || (kind === 'text' && !listId && looksDynamicText(row.node.characters))) {
      add(row, kind, { listId, representative: Boolean(inRepresentative), extra: extras.has(row.node.id),
        ...(kind === 'text' ? { characters: row.node.characters ?? '' } : {}) });
    }
  }
  for (const nodeId of extras) {
    if (!candidates.some(row => row.nodeId === nodeId && ['text', 'image'].includes(row.kind))) {
      throw new Error('补充字段必须是快照中可绑定的文字或 img/：' + nodeId);
    }
  }
  return {
    mode: options.apiSample === undefined ? 'suggested' : 'api-sample',
    pageId: tree.page.id, candidates,
    apiPaths: options.apiSample === undefined ? [] : sampleFields(options.apiSample),
  };
}

export function ancestors(row) {
  const result = [];
  for (let parent = row.parent; parent; parent = parent.parent) result.push(parent);
  return result;
}
