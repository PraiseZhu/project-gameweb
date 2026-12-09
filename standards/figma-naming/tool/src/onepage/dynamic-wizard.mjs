import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { allNodesOf } from '../inventory.mjs';
import { matchEntries, validatePlan } from '../../plugin/apply-plan.mjs';
import { compileOnePage, validateOnePageData } from './compile.mjs';
import { parseDataPath, valuesAtPath } from './paths.mjs';
import { parseOnePageName } from './names.mjs';
import { ancestors, cleanImageName, scanDynamicCandidates, wizardTree } from './dynamic-scan.mjs';
import { fieldWord, nameParameter, pathName } from './dynamic-fields.mjs';
import { masterOf, shareFields } from './dynamic-instances.mjs';

export { scanDynamicCandidates };

const dynamicCode = /^(DATA_|TEMPLATE|FIELD_|FIXED_ASSET_BINDING|LIST_LAYOUT|SLOT_|STATE_|ITEM_OWNER|SNAPSHOT)/;
const sectionObject = row => row.section?.name ?? '页面';
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function bindingConfig(config, row, key, defaults) {
  config.bindings ??= {};
  const node = row.node;
  const identity = 'node:' + node.id;
  const existing = Object.entries(config.bindings);
  const matched = existing.find(([ref]) => ref === identity)
    ?? existing.find(([ref]) => node.componentId && ref === 'component:' + node.componentId)
    ?? existing.find(([ref]) => ref === row.prefix + '/' + row.parsed.label
      || ref === 'sec/' + row.section?.name?.match(/^sec\/(\d+)/)?.[1] + '::' + row.prefix + '/' + row.parsed.label);
  if (matched?.[1]?.[key] !== undefined) return;
  const ref = matched?.[0] ?? identity;
  config.bindings[ref] = { ...config.bindings[ref], [key]: defaults };
}

function listContext(candidate, rowsById, lists) {
  const list = lists.get(candidate.listId);
  if (!list) return null;
  const row = rowsById.get(candidate.nodeId);
  const item = ancestors(row).find(parent => parent.parent?.node.id === candidate.listId);
  if (!item || item.prefix !== 'item') return null;
  return { ...list, slot: list.candidate.itemIds.indexOf(item.node.id) };
}

function selectedPath(raw, fallback, sample, context, row) {
  if (sample !== undefined && raw == null) throw new Error('接口样本模式需要明确选择字段路径');
  const path = parseDataPath(raw ?? fallback);
  const parent = context && parseDataPath(context.path).tokens;
  if (parent && path.tokens.length > parent.length + 1 && parent.every((key, i) => key === path.tokens[i])
      && typeof path.tokens[parent.length] === 'number') {
    const index = path.tokens[parent.length];
    if (context.kind === 'slots' && index !== context.slot) throw new Error('接口字段属于其他固定槽位');
    if (sample !== undefined && !valuesAtPath(sample, path.tokens).some(value => value !== undefined)) {
      throw new Error('接口样本中缺少所选数组字段');
    }
    const tokens = path.tokens.slice(parent.length + 1);
    return { path: pathName(tokens), intent: sample === undefined ? null : { tokens, context } };
  }
  if (sample === undefined) return { path: path.raw };
  const root = path.absolute || !context || valuesAtPath(sample, path.tokens).some(value => value !== undefined);
  const scoped = context || [row, ...ancestors(row)].some(node => node.parsed.params.data?.startsWith('object:'));
  const canonical = pathName(path.tokens);
  const declaration = root && scoped && !path.absolute
    ? '$' + (canonical.startsWith('[') ? '' : '.') + canonical : path.raw;
  return { path: declaration, intent: { tokens: path.tokens, context: root ? null : context } };
}

function selectedState(candidate, answer) {
  const axis = candidate.axes.find(option => option.property === answer.property) ?? (answer.property == null ? candidate.axes[0] : null);
  if (!axis) throw new Error('变体属性不在候选中');
  const values = answer.values ?? Object.fromEntries(axis.values.map(value => [value, value]));
  if (!isObject(values) || !Object.keys(values).length || Object.values(values).some(value => !axis.values.includes(value))) {
    throw new Error('状态映射必须引用已画变体');
  }
  return { property: axis.property, values };
}

function fieldHead(row, path) {
  if (row.node.type !== 'TEXT') return cleanImageName(row.node.name ?? '');
  if (row.node.name?.trim() && row.node.name !== row.node.characters) return row.node.name;
  const leaf = parseDataPath(path).tokens.at(-1);
  return fieldWord(leaf, 'textValue');
}

function isWritable(row) {
  return row && !row.instance && row.parent?.node.type !== 'COMPONENT_SET' && !['COMPONENT_SET', 'DOCUMENT', 'CANVAS'].includes(row.node.type);
}

function normalizedAnswers(value) {
  if (!isObject(value)) throw new Error('answers 必须按节点 id 提供对象');
  return new Map(Object.entries(value).map(([id, answer]) => {
    if (typeof answer === 'string') return [id, { choice: answer }];
    if (!isObject(answer)) throw new Error('回答须为选项字符串或对象：' + id);
    return [id, answer];
  }));
}

function compilerPreflight(tree, entries, config, sample, expected) {
  const copy = structuredClone(tree.document);
  const renamed = new Map(entries.map(entry => [entry.nodeId, entry.to]));
  function apply(node) {
    const row = tree.byId.get(node.id);
    const master = row.instance && masterOf(row, tree);
    const to = renamed.get(node.id) ?? (master ? renamed.get(master.node.id) : undefined);
    if (to !== undefined) node.name = to;
    for (const child of node.children || []) apply(child);
  }
  apply(copy);
  const options = { requestedNodeId: tree.page.id, fileKey: tree.fileKey, config };
  const inventory = compileOnePage(copy, options);
  const all = allNodesOf(inventory);
  const touched = new Set([...renamed.keys(), ...expected.map(item => item.row.node.id)]);
  const diagnostics = (inventory.issues || []).filter(issue => dynamicCode.test(issue.code)
    || (issue.code === 'NAME' && (touched.has(issue.nodeId) || /@(data|field|state|show|template)\b/.test(issue.message))));
  const nodes = new Map(all.map(node => [node.id, node]));
  for (const { row, key, intent } of expected) {
    const node = nodes.get(row.node.id);
    const binding = key === 'data' ? node?.dataBinding : key === 'template' ? node?.params?.template : node?.bindings?.[key];
    if (!binding) {
      diagnostics.push({ code: 'DATA_BINDING_MISSING', nodeId: row.node.id, message: '编译结果缺少 @' + key });
    } else if (intent) {
      const { tokens, context } = intent;
      const actual = binding.path;
      const listId = context?.candidate.nodeId;
      const parent = listId && nodes.get(listId)?.dataBinding?.path;
      const item = parent && actual?.[parent.length];
      const matches = context
        ? parent && isDeepStrictEqual(actual?.slice(0, parent.length), parent)
          && (context.kind === 'list' ? item?.itemOf === listId : item?.slotOf === listId
            && (item.field ? item.key === nodes.get(listId).dataBinding.mapping.keys[context.slot] : item.index === context.slot))
          && isDeepStrictEqual(actual.slice(parent.length + 1), tokens)
        : isDeepStrictEqual(actual, tokens);
      if (!matches) diagnostics.push({ code: 'DATA_SAMPLE_BINDING_PATH', nodeId: row.node.id, message: '编译路径与接口所选字段不一致' });
    }
  }
  if (sample !== undefined) {
    // Component definitions are blueprints. Runtime values are resolved in instance context.
    const runtime = {
      ...inventory,
      attachments: { ...inventory.attachments, components: [], componentSets: [] },
    };
    diagnostics.push(...validateOnePageData(runtime, sample).issues);
    for (const { row, key } of expected) {
      if (key === 'template') continue;
      const node = nodes.get(row.node.id);
      const path = key === 'data' ? node?.dataBinding?.path : node?.bindings?.[key]?.path;
      if (path && !valuesAtPath(sample, path).some(value => value !== undefined)) {
        diagnostics.push({ code: 'DATA_SAMPLE_PATH', nodeId: row.node.id, message: '接口样本中缺少此字段' });
      }
    }
  }
  return { diagnostics, inventory };
}

function sampleValue(type, node) {
  if (type === 'show') return true;
  if (type === 'state') return Object.keys(node.bindings.state.mapping?.values ?? {})[0] ?? '';
  if (type === 'image') return 'https://example.com/image.png';
  return '';
}

function scaffold(rows) {
  const root = rows.some(row => typeof row.tokens[0] === 'number' || (!row.tokens.length && ['list', 'slots'].includes(row.type))) ? [] : {};
  const issues = [];
  for (const { tokens, type, value, nodeId } of rows) {
    let target = root;
    for (const [index, token] of tokens.entries()) {
      const last = index === tokens.length - 1;
      const next = tokens[index + 1];
      const array = typeof next === 'number' || (last && ['list', 'slots'].includes(type));
      const container = !last || array || type === 'object';
      // Keep indices literal, but don't materialize an unbounded sparse JSON array.
      if (typeof token === 'number' && (!Array.isArray(target) || token > 1000)) {
        issues.push({ code: 'DATA_SUGGESTION_CONFLICT', nodeId, message: '示例 JSON 无法生成该数组位置' });
        break;
      }
      if (!Object.hasOwn(target, token)) {
        Object.defineProperty(target, token, { configurable: true, enumerable: true, writable: true,
          value: container ? (array ? [] : {}) : value });
      }
      const child = target[token];
      if (container ? !child || typeof child !== 'object' || Array.isArray(child) !== array : child !== value) {
        issues.push({ code: 'DATA_SUGGESTION_CONFLICT', nodeId, message: '字段路径需要同时表示不一致的数据结构' });
        break;
      }
      target = child;
    }
  }
  return { root, issues };
}

function suggestedInterface(inventory) {
  const fields = [];
  for (const node of allNodesOf(inventory)) {
    if (node.scope?.startsWith('component')) continue;
    const data = node.dataBinding;
    const bindings = Object.entries(node.bindings ?? {}).map(([kind, binding]) => {
      const type = kind === 'field' ? binding.target : kind;
      return { type, path: binding.path, value: sampleValue(type, node) };
    });
    if (data) bindings.unshift({ type: data.kind, path: data.path });
    for (const binding of bindings) {
      if (!binding.path) continue;
      const tokens = binding.path.map(token => typeof token === 'object' ? token.index ?? 0 : token);
      fields.push({ nodeId: node.id, name: node.name, path: pathName(tokens) || '$', tokens, type: binding.type, value: binding.value });
    }
  }
  const { root, issues } = scaffold(fields);
  return { fields: fields.map(({ tokens, value, ...row }) => row), example: root, issues };
}

export function buildDynamicRenamePlan(snapshot, options = {}) {
  const extraFields = options.extraFields ?? [];
  const answers = normalizedAnswers(options.answers ?? {});
  for (const entry of extraFields) {
    if (isObject(entry) && entry.choice && !answers.has(entry.nodeId)) answers.set(entry.nodeId, entry);
  }
  const scan = scanDynamicCandidates(snapshot, options);
  const tree = wizardTree(snapshot, options);
  const sample = options.apiSample;
  const config = structuredClone(options.config ?? {});
  const entries = new Map();
  const previews = new Map();
  const expected = [];
  const manualActions = [];
  const warnings = [];
  const diagnostics = [];
  const lists = new Map();
  const fields = [];
  const warn = (code, items, message) => manualActions.push({
    code, message, nodes: items.map(({ row, path }) => ({ nodeId: row.node.id, location: row.path, path })),
  });

  function rename(row, key, value, candidate, master = false) {
    const from = row.node.name ?? '';
    const prior = previews.get(row.node.id);
    const base = prior?.to ?? (key === 'field' ? fieldHead(row, value)
      : !row.prefix && row.node.type === 'INSTANCE' ? 'grp/' + fieldWord(from, 'component') : from);
    if (row.parsed.params[key] !== undefined) {
      if (row.parsed.params[key] !== value) throw new Error('已有 @' + key + ' 声明，请先处理原有路径');
      return true;
    }
    const to = nameParameter(base, key, value);
    const parsed = parseOnePageName(to, row.node);
    if (parsed.params[key] !== value || parsed.problems.length) throw new Error(parsed.problems.join('；') || '改名无法生成有效声明');
    const source = master ? 'dynamic-wizard:master' : 'dynamic-wizard:' + key;
    const entry = { nodeId: row.node.id, from, to, source };
    previews.set(row.node.id, { ...entry, location: row.path, designLocation: candidate.path ?? row.path,
      section: candidate.section ?? sectionObject(row), module: candidate.module ?? '独立区块',
      target: master ? '母版' : row.node.type === 'INSTANCE' ? '实例' : '普通节点', note: '@' + key });
    if (!isWritable(row) || !from) {
      warn(!from ? 'EMPTY_ORIGINAL_NAME' : 'UNWRITABLE_NODE', [{ row, path: value }],
        !from ? '插件协议要求原名非空，请按清单在 Figma 手动改名。' : '该节点无可写落点，请在母版或分离后的节点上标注。');
      return false;
    }
    entries.set(row.node.id, entry);
    return true;
  }

  const candidateIds = new Set(scan.candidates.map(candidate => candidate.nodeId));
  for (const [id, answer] of answers) {
    if (answer.choice !== 'static' && !candidateIds.has(id)) diagnostics.push({ code: 'DATA_ANSWER', nodeId: id, message: '回答目标不在候选中' });
  }
  for (const candidate of scan.candidates) {
    if (candidate.kind !== 'list') continue;
    const row = tree.byId.get(candidate.nodeId);
    const answer = answers.get(candidate.nodeId);
    try {
      if (!answer || answer.choice === 'static') {
        if (candidate.existingData) {
          const [kind, ...parts] = candidate.existingData.split(':');
          if (kind === 'slots' || kind === 'list') lists.set(candidate.nodeId, { candidate, kind, path: parts.join(':') });
        }
        continue;
      }
      const kind = answer.choice;
      if (!['list', 'slots'].includes(kind)) throw new Error('列表选项须为 static、list 或 slots');
      const { path, intent } = selectedPath(answer.path, candidate.suggestedPath, sample, null, row);
      const item = tree.byId.get(candidate.templateId);
      const marked = candidate.itemIds.filter(id => tree.byId.get(id).parsed.params.template);
      if (!item || (kind === 'list' && marked.length > 1) || (kind === 'slots' && marked.length)) throw new Error('需要合法的直属 item/ 与唯一可变列表模板');
      if (!isWritable(row) || (kind === 'list' && !isWritable(item))) {
        warn('INSTANCE_LIST', [{ row, path }], '列表或模板位于实例内部，请分离实例或在母版中处理。');
        continue;
      }
      if (kind === 'list' && !candidate.autoLayout) {
        warnings.push({ code: 'AUTO_LAYOUT', nodeId: row.node.id, location: row.path, message: '可变列表未启用 Auto Layout（横向/纵向/网格），请核对排布。' });
      }
      if (kind === 'slots') {
        bindingConfig(config, row, 'slotMapping', { kind: 'array-order' });
        const display = parseDataPath(path).tokens.join('.');
        if (config.dataContract?.exceptions?.[display]?.missing === undefined) bindingConfig(config, row, 'missing', 'design-default');
      }
      if (rename(row, 'data', kind + ':' + path, candidate)) {
        expected.push({ row, key: 'data', intent });
        if (kind === 'list' && rename(item, 'template', true, candidate)) expected.push({ row: item, key: 'template' });
        lists.set(candidate.nodeId, { candidate, kind, path });
      }
    } catch (error) {
      diagnostics.push({ code: 'DATA_ANSWER', nodeId: row.node.id, message: error.message });
    }
  }
  for (const candidate of scan.candidates) {
    if (candidate.kind === 'list') continue;
    const row = tree.byId.get(candidate.nodeId);
    const answer = answers.get(candidate.nodeId);
    if (!answer || answer.choice === 'static') continue;
    try {
      if (!['dynamic', candidate.kind].includes(answer.choice)) throw new Error('选项须为 static 或 dynamic');
      const scope = listContext(candidate, tree.byId, lists);
      if (scope?.kind === 'list' && scope.candidate.templateId !== ancestors(row).find(parent => parent.parent?.node.id === candidate.listId)?.node.id) {
        throw new Error('可变列表字段须位于代表模板内');
      }
      const fallback = candidate.listId && !scope ? fieldWord(tree.byId.get(candidate.listId).parsed.label, 'items') + '.' + candidate.suggestedPath : candidate.suggestedPath;
      const { path, intent } = selectedPath(answer.path, fallback, sample, scope, row);
      if (candidate.kind === 'text' || candidate.kind === 'image') {
        fields.push({ row, candidate, path, intent, listContext: scope });
        continue;
      }
      const key = candidate.kind;
      if (key === 'state' && row.instance) {
        warn('NESTED_STATE', [{ row, path }], '嵌套实例无法安全改名，请分离外层实例或在可写实例上标注。');
        continue;
      }
      const state = key === 'state' ? selectedState(candidate, answer) : null;
      if (rename(row, key, path, candidate)) {
        if (state) bindingConfig(config, row, 'state', state);
        expected.push({ row, key, intent });
      }
    } catch (error) {
      diagnostics.push({ code: 'DATA_ANSWER', nodeId: row.node.id, message: error.message });
    }
  }
  const boundStates = new Set(expected.filter(({ key }) => key === 'state').map(({ row }) => row));
  for (const { master, desired, path, anchors } of shareFields(fields, tree, { warn, canEdit: isWritable, sample, boundStates })) {
    try {
      if (rename(master, 'field', path, desired[0].candidate, Boolean(desired[0].row.instance))) {
        for (const { instance, prefix } of anchors) {
          if (rename(instance, 'data', 'object:' + prefix, desired[0].candidate)) expected.push({ row: instance, key: 'data' });
        }
        for (const { row, intent } of desired) expected.push({ row, key: 'field', intent });
      }
    } catch (error) {
      diagnostics.push({ code: 'DATA_ANSWER', nodeId: master.node.id, message: error.message });
    }
  }

  const ordered = [...entries.values()].sort((left, right) => tree.byId.get(left.nodeId).index - tree.byId.get(right.nodeId).index);
  const plan = { version: 1, fileKey: tree.fileKey, sectionId: tree.sectionId, entries: ordered };
  plan.runId = 'dynamic-wizard-' + createHash('sha256').update(JSON.stringify(plan)).digest('hex').slice(0, 16);
  try {
    validatePlan(plan);
    const matched = matchEntries(plan, id => {
      const row = tree.byId.get(id);
      return row && { ...row.node, parentType: row.parent?.node.type };
    });
    for (const { entry, reason } of matched.rejected) diagnostics.push({ code: 'PLAN_REJECTED', nodeId: entry.nodeId, message: reason });
  } catch (error) {
    diagnostics.push({ code: 'PLAN_IDENTITY', message: error.message });
  }
  const compiled = compilerPreflight(tree, ordered, config, sample, expected);
  diagnostics.push(...compiled.diagnostics);
  const suggested = scan.mode === 'suggested' ? suggestedInterface(compiled.inventory) : null;
  if (suggested) diagnostics.push(...suggested.issues);
  const result = { ...scan, warnings, manualActions, config,
    preflight: { ok: !diagnostics.length, diagnostics },
    plan: diagnostics.length ? null : plan,
    renames: [...previews.values()],
    suggested: suggested && { fields: suggested.fields, example: suggested.example },
  };
  return { ...result, markdown: renderDynamicMarkdown(result) };
}

const cell = value => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/\|/g, '\\|').replace(/[\r\n]+/g, ' ').replace(/([*_\x60])/g, '\\$1');

export function renderDynamicMarkdown(result) {
  const lines = ['# 动态数据改名清单', '', '编译预检：' + (result.preflight.ok ? '通过' : '**失败**'), ''];
  const groups = new Map();
  for (const row of result.renames) {
    if (!groups.has(row.section)) groups.set(row.section, new Map());
    const modules = groups.get(row.section);
    if (!modules.has(row.module)) modules.set(row.module, []);
    modules.get(row.module).push(row);
  }
  for (const [section, modules] of groups) {
    lines.push('## ' + cell(section), '');
    for (const [module, rows] of modules) {
      lines.push('### ' + cell(module), '', '| 节点位置 | 原名 | 目标名 | 落点 | 说明 |', '| --- | --- | --- | --- | --- |');
      for (const row of rows) {
        const design = row.designLocation.join(' / ');
        const location = row.location.join(' / ');
        lines.push('| ' + [location === design ? location : design + ' → ' + location, row.from, row.to, row.target, row.note].map(cell).join(' | ') + ' |');
      }
      lines.push('');
    }
  }
  for (const [heading, items] of [['Auto Layout 核查', result.warnings], ['手动处理', result.manualActions], ['预检诊断', result.preflight.diagnostics]]) {
    if (!items.length) continue;
    lines.push('## ' + heading, '');
    for (const item of items) {
      const targets = item.nodes?.map(row => row.nodeId + ' ' + row.location.join(' / ') + ' → ' + row.path).join('；') ?? item.nodeId ?? '';
      lines.push('- **' + item.code + '** ' + cell(targets) + ' ' + cell(item.message));
    }
    lines.push('');
  }
  if (result.suggested) {
    lines.push('## 建议接口字段对照表', '', '| 图层 | 接口路径 | 类型 |', '| --- | --- | --- |');
    for (const row of result.suggested.fields) lines.push('| ' + [row.name, row.path, row.type].map(cell).join(' | ') + ' |');
    const fence = String.fromCharCode(96).repeat(3);
    lines.push('', fence + 'json', JSON.stringify(result.suggested.example, null, 2), fence, '');
  }
  return lines.join('\n');
}
