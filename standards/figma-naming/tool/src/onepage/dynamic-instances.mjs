import { ancestors } from './dynamic-scan.mjs';
import { parseDataPath } from './paths.mjs';
import { pathName } from './dynamic-fields.mjs';

function inside(row, owner) {
  return row === owner || ancestors(row).includes(owner);
}

/** A matching suffix must belong to the definition the instance actually references. */
export function masterOf(row, tree, visited = new Set()) {
  if (visited.has(row)) return null;
  visited.add(row);
  const instance = row.instance;
  if (!instance) return row;
  const definition = tree.byId.get(instance.node.componentId);
  if (definition?.node.type !== 'COMPONENT') return null;
  const prefix = 'I' + instance.node.id.replace(/^I(?=\d)/, '') + ';';
  const id = row.node.id;
  if (id.startsWith(prefix)) {
    const master = tree.byId.get(id.slice(prefix.length));
    if (master && master.node.type === row.node.type && master !== definition && inside(master, definition)) {
      return master.instance ? masterOf(master, tree, visited) : master;
    }
  }
  const chain = [row, ...ancestors(row)].slice(0, ancestors(row).indexOf(instance) + 1).reverse();
  let master = definition;
  for (const child of chain) {
    const peers = (master.node.children || []).filter(node => node.type === child.node.type && node.name === child.node.name);
    if (peers.length !== 1) return null;
    master = tree.byId.get(peers[0].id);
  }
  return master === definition ? null : master.instance ? masterOf(master, tree, visited) : master;
}

export function shareFields(fields, tree, { warn, canEdit, sample, boundStates }) {
  const groups = new Map();
  for (const field of fields) {
    const master = masterOf(field.row, tree);
    if (!master || master.instance || !canEdit(master)) {
      warn('INSTANCE_FIELD', [field], '无法定位可写母版。请先分离实例或补齐组件定义。');
      continue;
    }
    if (!groups.has(master)) groups.set(master, []);
    groups.get(master).push(field);
  }
  const contexts = new Map();
  const plans = [];
  const propagation = new Map();
  for (const row of tree.byId.values()) {
    if (!row.instance) continue;
    const master = masterOf(row, tree);
    if (!groups.has(master)) continue;
    if (!propagation.has(master)) propagation.set(master, []);
    propagation.get(master).push(row);
  }
  for (const [master, desired] of groups) {
    const selected = new Set(desired.map(field => field.row));
    const staticRows = (propagation.get(master) ?? []).filter(row => !selected.has(row));
    if (staticRows.length) {
      warn('MASTER_STATIC_CONFLICT', [...desired, ...staticRows.map(row => ({ row, path: 'static' }))],
        '改母版会同时改动未选动态的实例。请统一选择，或先分离需独立标注的实例。');
      continue;
    }
    const paths = [...new Set(desired.map(field => field.path))];
    if (paths.length === 1) {
      plans.push({ master, desired, path: paths[0], anchors: [] });
      continue;
    }
    const parsed = desired.map(field => parseDataPath(field.path));
    const shortest = Math.min(...parsed.map(path => path.tokens.length));
    let length = 0;
    while (length < shortest && parsed.every(path => path.tokens.at(-length - 1) === parsed[0].tokens.at(-length - 1))) length++;
    const relative = length ? pathName(parsed[0].tokens.slice(-length)) : '';
    const anchors = [];
    if (relative && desired.every(field => field.row.instance)) {
      for (const [i, field] of desired.entries()) {
        const binding = parsed[i];
        const tokens = binding.tokens.slice(0, -length);
        const instance = field.row.instance;
        if (!tokens.length || !canEdit(instance) || !instance.node.name || (sample && typeof tokens[0] === 'number' && !field.listContext)) break;
        if (boundStates.has(instance)) break;
        const prefix = (binding.absolute ? '$' + (typeof tokens[0] === 'string' && /^[A-Za-z_]/.test(pathName(tokens)) ? '.' : '') : '') + pathName(tokens);
        if (instance.parsed.params.data && instance.parsed.params.data !== 'object:' + prefix) break;
        // Rebasing a card would also rebase any other authored relative binding below it.
        if (!instance.parsed.params.data && [...tree.byId.values()].some(row => inside(row, instance)
          && ['data', 'field', 'state', 'show'].some(key => row.parsed.params[key] &&
             !(key === 'data' ? row.parsed.params[key].slice(row.parsed.params[key].indexOf(':') + 1) : row.parsed.params[key]).startsWith('$')))) break;
        anchors.push({ instance, prefix });
      }
    }
    if (anchors.length !== desired.length) {
      warn('CONFLICTING_MASTER_FIELDS', desired, '同一母版的路径无法共用相对字段。请分离实例、拆分母版或为接口增加对象层。');
      continue;
    }
    for (const { instance, prefix } of anchors) {
      if (!contexts.has(instance)) contexts.set(instance, new Set());
      contexts.get(instance).add(prefix);
    }
    plans.push({ master, desired, path: relative, anchors });
  }
  return plans.filter(plan => {
    if (plan.anchors.some(({ instance }) => contexts.get(instance).size > 1)) {
      warn('CONFLICTING_INSTANCE_DATA', plan.desired, '实例内各字段需要不同对象上下文。请拆分母版或调整接口结构。');
      return false;
    }
    if (!plan.anchors.length && plan.desired.some(({ row, path }) => {
      const prefixes = contexts.get(row.instance);
      return prefixes?.size === 1 && !path.startsWith('$');
    })) {
      warn('CONFLICTING_INSTANCE_DATA', plan.desired, '新增对象上下文会改变此字段路径。请使用绝对路径或调整接口结构。');
      return false;
    }
    return true;
  });
}
