import { isDeepStrictEqual } from 'node:util';
import { validateOnePageData } from '../../figma-naming/tool/src/onepage/compile.mjs';
import { allNodesOf } from '../../figma-naming/tool/src/inventory.mjs';
import { parseDataPath, valuesAtPath } from '../../figma-naming/tool/src/onepage/paths.mjs';
import { sha256Hex } from './canonical.mjs';
import { fingerprintOf } from './questions.mjs';
import {
  ancestorsOf,
  productNodes,
  scopeNodes,
  nodeById,
  sectionNumberOf,
} from './inventory-walk.mjs';

export const COMPLETION_CONTRACT = 'b2-input-completion/v1';
const PENDING_COPY = '待公布';

function pathKey(tokens) {
  return (tokens || []).map((token) => {
    if (token && typeof token === 'object') {
      if (token.itemOf) return '*';
      if (token.slotOf) return token.key != null ? `slot:${token.key}` : `slot:${token.index}`;
      return JSON.stringify(token);
    }
    return String(token);
  }).join('.');
}

function displayPath(tokens) {
  return pathKey(tokens);
}

function locOf(end, node, byId) {
  return {
    end,
    section: sectionNumberOf(node, byId),
    nodeId: node.id,
    name: node.name || `${node.role}/${node.label}`,
    module: node.role ? `${node.role}/${node.label}` : node.name,
  };
}

function valueTypesFor(kind, target) {
  if (kind === 'show') return ['boolean'];
  if (kind === 'state') return ['string', 'number'];
  if (target === 'text') return ['string', 'number'];
  if (target === 'image' || target === 'link') return ['string'];
  if (kind === 'list' || kind === 'slots') return ['array'];
  if (kind === 'object') return ['object'];
  return ['unknown'];
}

function languageMode(tokens, languages) {
  const langs = new Set(languages || []);
  const hit = (tokens || []).some((token) => langs.has(String(token)));
  return hit ? 'by-language' : 'shared';
}

export function collectDataFields(inventories, { languages = [] } = {}) {
  const fields = new Map();
  const upsert = (row) => {
    const key = `${row.bindingKind}:${row.path}`;
    if (!fields.has(key)) {
      fields.set(key, { ...row, locations: [], perPageByEnd: {}, mappingByEnd: {}, templateByEnd: {}, slotsByEnd: {} });
    }
    const acc = fields.get(key);
    for (const loc of row.locations) acc.locations.push(loc);
    if (row.endKey) {
      if (row.perPage != null) acc.perPageByEnd[row.endKey] = row.perPage;
      // mapping/template/slots 按端保存：同 path 跨端合并时两端语义可以不同，
      // 合同必须能重建各端自己的映射；同端内多次出现取先遍历者（与单份字段一致）。
      for (const [slot, key] of [['mappingByEnd', 'mapping'], ['templateByEnd', 'template'], ['slotsByEnd', 'slots']]) {
        if (!(row.endKey in acc[slot])) acc[slot][row.endKey] = row[key] ?? null;
      }
    }
  };
  for (const end of ['pc', 'mobile']) {
    const inv = inventories[end];
    if (!inv) continue;
    const byId = nodeById(inv);
    // 分页属 switch；按分页合同指向的 list 反查 perPage
    const perPageByListId = new Map();
    for (const n of scopeNodes(inv)) {
      if (n.pagination?.kind === 'cards' && n.pagination.list?.id) {
        const raw = n.pagination.perPage;
        perPageByListId.set(n.pagination.list.id, raw && typeof raw === 'object' ? raw[end] : raw);
      }
    }
    for (const node of productNodes(inv)) {
      const underPager = node.part === 'pager' || (node.ancestorIds ?? []).some((id) => byId.get(id)?.part === 'pager');
      if (underPager) continue;
      const d = node.dataBinding;
      if (d?.path) {
        upsert({
          endKey: end,
          path: displayPath(d.path),
          tokens: d.path,
          bindingKind: d.kind,
          target: d.kind,
          valueTypes: valueTypesFor(d.kind),
          language: languageMode(d.path, languages),
          structure: d.kind,
          template: d.template || null,
          slots: d.slots || null,
          mapping: d.mapping || null,
          missing: d.missing || null,
          perPage: perPageByListId.get(node.id) ?? null,
          source: d.source || 'figma:name',
          locations: [locOf(end, node, byId)],
        });
      }
      for (const [kind, binding] of Object.entries(node.bindings || {})) {
        if (!binding?.path) continue;
        upsert({
          endKey: end,
          path: displayPath(binding.path),
          tokens: binding.path,
          bindingKind: kind,
          target: binding.target || kind,
          valueTypes: valueTypesFor(kind, binding.target),
          language: languageMode(binding.path, languages),
          structure: kind,
          mapping: binding.mapping || null,
          source: binding.source || 'figma:name',
          locations: [locOf(end, node, byId)],
        });
      }
    }
  }
  return [...fields.values()].map((row) => ({
    ...row,
    perPage: Object.keys(row.perPageByEnd || {}).length ? row.perPageByEnd : row.perPage ?? null,
    mappingByEnd: row.mappingByEnd,
    templateByEnd: row.templateByEnd,
    slotsByEnd: row.slotsByEnd,
    locations: row.locations.sort((a, b) => String(a.end).localeCompare(String(b.end)) || String(a.nodeId).localeCompare(String(b.nodeId))),
  }));
}

function referencedMasterId(nodeId) {
  if (typeof nodeId !== 'string' || !nodeId.startsWith('I')) return null;
  const parts = nodeId.split(';');
  if (parts.length < 2) return null;
  const masterId = parts.at(-1);
  return masterId || null;
}

export function designHints(inventories) {
  const pager = [];
  const nested = [];
  const surfaceIds = [];
  for (const end of ['pc', 'mobile']) {
    const inv = inventories?.[end];
    if (!inv) continue;
    const byId = nodeById(inv);
    for (const node of productNodes(inv)) {
      const underPager = node.part === 'pager' || (node.ancestorIds ?? []).some((id) => byId.get(id)?.part === 'pager');
      if (underPager && (node.dataBinding?.path || node.bindings?.field?.path || node.params?.field)) pager.push({ end, nodeId: node.id, name: node.name || '' });
    }
    const nodes = allNodesOf(inv);
    const allById = new Map(nodes.map((node) => [node.id, node]));
    const insideButton = (node) => ancestorsOf(node, allById).some((parent) => ['btn', 'hot'].includes(parent.role));
    for (const node of nodes) {
      if (['btn', 'hot'].includes(node.role) && insideButton(node)) nested.push({ end, nodeId: node.id, name: node.name || '' });
    }
    for (const node of [...(inv.nodes || []), ...(inv.attachments?.modals || []).flatMap((item) => item.nodes || [])]) {
      if (node?.id) surfaceIds.push(node.id);
    }
  }
  const referenced = new Set(surfaceIds.map(referencedMasterId).filter(Boolean));
  const nestedLocations = nested.filter((row) => !referenced.has(row.nodeId));
  return [
    pager.length ? { kind: 'pager-field', blocking: false, message: '页码由轮播自动计算，建议设计去掉这个 @field 标签', locations: pager } : null,
    nestedLocations.length ? { kind: 'nested-button', blocking: false, message: '按钮里的图形已并进外层，点击沿用外层按钮', locations: nestedLocations } : null,
  ].filter(Boolean);
}

function setPath(root, tokens, value) {
  if (!tokens.length) return value;
  let cursor = root;
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    const last = i === tokens.length - 1;
    if (token && typeof token === 'object' && token.itemOf) {
      const key = String(token.itemOf && typeof token.itemOf === 'string' ? tokens[i - 1] : tokens[i - 1]);
      // itemOf 展开到宿主数组的第一条；宿主键已在上一跳进入
      if (!Array.isArray(cursor)) return root;
      if (!cursor.length || typeof cursor[0] !== 'object') cursor[0] = {};
      if (last) return root;
      cursor = cursor[0];
      continue;
    }
    if (token && typeof token === 'object' && token.slotOf) {
      if (!Array.isArray(cursor)) return root;
      const index = Number.isSafeInteger(token.index) ? token.index : 0;
      if (cursor[index] == null || typeof cursor[index] !== 'object') cursor[index] = {};
      if (last) return root;
      cursor = cursor[index];
      continue;
    }
    if (typeof token === 'number') {
      if (!Array.isArray(cursor)) return root;
      if (last) cursor[token] = value;
      else {
        if (cursor[token] == null) cursor[token] = {};
        cursor = cursor[token];
      }
      continue;
    }
    const key = String(token);
    if (last) cursor[key] = value;
    else {
      // 下一个 token 是 itemOf/slotOf/数字 → 需要数组容器
      const next = tokens[i + 1];
      const wantArray = typeof next === 'number' || (next && typeof next === 'object');
      if (wantArray) {
        if (!Array.isArray(cursor[key])) cursor[key] = [];
      } else if (cursor[key] == null || typeof cursor[key] !== 'object') cursor[key] = {};
      cursor = cursor[key];
    }
  }
  return root;
}

function sampleValue(field, flavor, rowNumber) {
  if (field.target === 'component-input') {
    if (flavor === 'missing') return undefined;
    if (field.valueTypes.includes('number')) return flavor === 'zero' ? 0 : 7;
    if (field.valueTypes.includes('boolean')) return flavor !== 'false';
    return 'ok';
  }
  if (field.bindingKind === 'show') {
    if (flavor === 'false') return false;
    if (flavor === 'empty') return null;
    return true;
  }
  if (field.bindingKind === 'object') return {};
  if (field.target === 'text') {
    if (flavor === 'zero') return 0;
    if (flavor === 'empty') return '';
    if (flavor === 'missing') return undefined;
    if (flavor === 'pending') return PENDING_COPY;
    const parts = field.path?.split(/[.\[\]]/).filter((token) => token && !/^\d+$/.test(token));
    const ordinal = rowNumber ?? 1;
    const key = parts?.at(-1)?.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z]+/u) ?? [];
    const numberOnly = field.valueTypes?.includes('number') && !field.valueTypes.includes('string');
    if (numberOnly || key.some((token) => ['score','count','point','points','rank','quantity','total','amount'].includes(token))) {
      return field.valueTypes?.includes('number') ? ordinal : String(ordinal);
    }
    if (flavor === 'long') return String(ordinal).padStart(2,'0') + ' ' + 'Long text for narrow layout. '.repeat(8).trimEnd();
    const sequence = String(ordinal).padStart(2,'0');
    if (key.includes('date') || key.includes('time')) {
      const day = String((ordinal - 1) % 28 + 1).padStart(2,'0');
      const month = String((Math.floor((ordinal - 1) / 28) + 7) % 12 + 1).padStart(2,'0');
      return key.includes('date') ? month + '.' + day
        : '08:' + String((ordinal - 1) % 60).padStart(2,'0');
    }
    const slot = parts?.findLastIndex((token) => token.startsWith('slot:')) ?? -1;
    const item = parts?.findLastIndex((token) => token === '*') ?? -1;
    const initial = (label) => Array.from(label?.normalize('NFKC').match(/[\p{L}\p{N}]/gu)?.[0]?.toUpperCase() ?? '')[0] ?? '';
    const context = initial(slot >= 0 ? parts[slot - 2] ?? parts[slot - 1] : parts?.[(item >= 0 ? item : parts.length - 1) - 1]);
    const group = slot >= 0 ? initial(parts[slot].slice('slot:'.length)) : '';
    if (key.some((token) => ['region','tag','area','badge'].includes(token))) return sequence + (context || group || 'A');
    return sequence + context + (group ? '-' + group : '');
  }
  if (field.target === 'image' || field.target === 'link') {
    if (flavor === 'empty') return '';
    if (flavor === 'missing') return undefined;
    return field.target === 'link' ? 'https://example.com' : 'assets/sample.webp';
  }
  if (field.bindingKind === 'state') {
    const keys = Object.keys(field.mapping?.values || {});
    if (flavor === 'unknown') {
      const mappings = Object.values(field.mappingByEnd ?? { primary: field.mapping });
      const occupied = new Set(mappings.flatMap((mapping) => Object.keys(mapping?.values || {})));
      const base = '__unknown__';
      let value = base;
      for (let suffix = 1; occupied.has(value); suffix += 1) value = `${base}_${suffix}`;
      return value;
    }
    return keys[0] ?? 'on';
  }
  return 'ok';
}

function containerSplit(tokens) {
  const idx = (tokens || []).findIndex((token) => token && typeof token === 'object' && (token.itemOf || token.slotOf));
  if (idx === -1) return null;
  return {
    root: tokens.slice(0, idx),
    containerToken: tokens[idx],
    rest: tokens.slice(idx + 1),
  };
}

function setDeep(obj, tokens, value) {
  if (!tokens.length) return obj;
  let cursor = obj;
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    const last = i === tokens.length - 1;
    if (typeof token === 'number') {
      if (!Array.isArray(cursor)) return obj;
      if (last) cursor[token] = value;
      else {
        if (cursor[token] == null || typeof cursor[token] !== 'object') cursor[token] = {};
        cursor = cursor[token];
      }
      continue;
    }
    const key = String(token);
    if (last) cursor[key] = value;
    else {
      if (cursor[key] == null || typeof cursor[key] !== 'object') cursor[key] = {};
      cursor = cursor[key];
    }
  }
  return obj;
}

function perPageMax(perPage) {
  if (Number.isSafeInteger(perPage) && perPage >= 1) return perPage;
  if (perPage && typeof perPage === 'object' && !Array.isArray(perPage)) {
    const values = Object.values(perPage).filter((v) => Number.isSafeInteger(v) && v >= 1);
    if (values.length) return Math.max(...values);
  }
  return null;
}

// 分页 perPage 归一化为按端对象（{pc?,mobile?}）。标量视为双端同源；null/非法视为无分页。
function perPageEnds(perPage) {
  if (Number.isSafeInteger(perPage) && perPage >= 1) return { pc: perPage, mobile: perPage };
  if (perPage && typeof perPage === 'object' && !Array.isArray(perPage)) {
    const out = {};
    for (const end of ['pc', 'mobile']) {
      if (Number.isSafeInteger(perPage[end]) && perPage[end] >= 1) out[end] = perPage[end];
    }
    return out;
  }
  return {};
}

function itemCountFor(flavor, root) {
  if (flavor === 'empty-array') return 0;
  if (flavor === 'one') return 1;
  const pp = perPageMax(root.perPage);
  if (flavor === 'many') return (pp || 2) + 1;
  if (flavor === 'last-page-short') {
    if (pp && pp > 1) return pp + 1;
    return 2;
  }
  if (root.bindingKind === 'slots') {
    const slotCount = Array.isArray(root.slots) ? root.slots.length : 1;
    return Math.max(1, slotCount);
  }
  return pp || 2;
}

/**
 * Fill sample data following the real compiled structure: simple paths set
 * directly; itemOf/slotOf leaf fields are expanded into populated list/slot
 * items so samples match the template schema instead of `{}` placeholders.
 */
function fillFromFields(fields, flavorByPath = {}, countByPath = {}, rowNumber) {
  const data = {};
  const roots = [];
  const leavesByRoot = new Map();
  for (const field of fields) {
    const tokens = field.tokens || [];
    const split = containerSplit(tokens);
    if (!split) {
      if (field.bindingKind === 'list' || field.bindingKind === 'slots') {
        roots.push(field);
        continue;
      }
      const flavor = flavorByPath[field.path] || 'ok';
      const value = sampleValue(field, flavor, rowNumber);
      if (value === undefined) continue;
      setPath(data, tokens, value);
      continue;
    }
    const rootKey = pathKey(split.root);
    if (!leavesByRoot.has(rootKey)) leavesByRoot.set(rootKey, []);
    leavesByRoot.get(rootKey).push({ field, split });
  }
  for (const root of roots) {
    const rootKey = pathKey(root.tokens || []);
    const leaves = leavesByRoot.get(rootKey) || [];
    const flavor = flavorByPath[root.path] || 'ok';
    let count = Number.isSafeInteger(countByPath[root.path]) ? countByPath[root.path] : itemCountFor(flavor, root);
    if (root.bindingKind === 'slots' && Array.isArray(root.slots)) count = Math.min(count, root.slots.length);
    const arr = [];
    const keyMapping = root.mapping?.kind === 'key' ? root.mapping : null;
    let keyTokens = null;
    if (keyMapping?.field) {
      try { keyTokens = parseDataPath(keyMapping.field).tokens; } catch { keyTokens = null; }
    }
    for (let i = 0; i < count; i += 1) {
      const item = {};
      if (keyMapping && keyTokens && Array.isArray(keyMapping.keys) && keyMapping.keys[i] != null) {
        setDeep(item, keyTokens, keyMapping.keys[i]);
      }
      const slotSubFields = [];
      for (const { field, split } of leaves) {
        // 固定槽位的叶子只属于自己的槽位下标；可变列表的叶子填满每条
        if (split.containerToken.slotOf) {
          const slotIndex = split.containerToken.index;
          if (Number.isSafeInteger(slotIndex) && slotIndex !== i) continue;
          const slotKey = split.containerToken.key;
          if (slotKey != null && keyMapping?.keys?.[i] != null && slotKey !== keyMapping.keys[i]) continue;
        }
        slotSubFields.push({ ...field, tokens: split.rest });
      }
      const nested = fillFromFields(slotSubFields, flavorByPath, countByPath, i + 1);
      Object.assign(item, nested);
      arr.push(item);
    }
    setPath(data, root.tokens || [], arr);
  }
  return data;
}

// 短末页语义：count > perPage 且末页不满（count % perPage !== 0）。
// 对所有声称覆盖的端同时成立；找不到则该场景不生成。
function shortLastPageCount(ends) {
  const values = Object.values(ends);
  if (!values.length) return null;
  const base = Math.max(...values) + 1;
  const span = values.reduce((acc, v) => acc * v, 1);
  for (let count = base; count < base + span; count += 1) {
    if (values.every((pp) => count > pp && count % pp !== 0)) return count;
  }
  return null;
}

function rejectionFields(fields) {
  return new Map([
    ['bad-state', fields.find((row) => row.bindingKind === 'state' && row.mapping?.values)],
    ['bad-type', fields.find((row) => row.target === 'text')],
  ]);
}

function rejectionCoverage(field) {
  return { path: field.path, predicate: 'reject', ends: [...new Set(field.locations.map((loc) => loc.end))] };
}

export function generateSamples(fields, inventories, { baseLanguage = 'cn' } = {}) {
  if (!fields.length) return [];
  const samples = [];
  const push = (id, scenario, expected, data, state = 'success', coverage = null) => {
    const row = {
      id,
      scenario,
      expected,
      state,
      testData: true,
      data,
    };
    if (coverage) row.coverage = coverage;
    samples.push(row);
  };
  push('success-full', '正常有值', 'pass', fillFromFields(fields), 'success');
  push('request-failure', '请求失败用页面默认', 'use-defaults', {}, 'failure');
  push('request-missing', '地址未填用页面默认', 'use-defaults', {}, 'missing');
  const textFields = fields.filter((row) => row.target === 'text');
  if (textFields.length) {
    const first = textFields[0];
    push('partial-missing', '部分缺字段沿用默认', 'partial-default', fillFromFields(fields, { [first.path]: 'missing' }));
    push('partial-empty', '空串沿用默认，示例待公布', 'partial-default', fillFromFields(fields, { [first.path]: 'empty' }));
    push('valid-zero', '0 是有效数字', 'pass', fillFromFields(fields, { [first.path]: 'zero' }));
    const longFields = Object.fromEntries(textFields.filter((field) => field.valueTypes.includes('string')).map((field) => [field.path,'long']));
    if (Object.keys(longFields).length) push('long-copy', '长文案压力测试', 'pass', fillFromFields(fields,longFields));
  }
  const showFields = fields.filter((row) => row.bindingKind === 'show');
  if (showFields.length) {
    push('valid-false', 'false 是有效关闭值', 'pass', fillFromFields(fields, { [showFields[0].path]: 'false' }));
  }
  const lists = fields.filter((row) => row.bindingKind === 'list');
  // 每个实际 list 都生成自己的场景样例（不做列表间笛卡尔积，payload 可共享基底）。
  // id 唯一稳定：第一个 list 保留裸 id，其余按路径派生后缀。
  const suffixOf = (list, index) => (index === 0 ? '' : `@${list.path.replace(/[^a-z0-9]+/gi, '_')}`);
  lists.forEach((list, index) => {
    const suffix = suffixOf(list, index);
    push(`empty-list${suffix}`, '成功空数组走空状态', 'pass', fillFromFields(fields, { [list.path]: 'empty-array' }));
    push(`list-one${suffix}`, '单页列表', 'pass', fillFromFields(fields, { [list.path]: 'one' }));
    // 分页场景只在该 list 至少一端有真实分页时生成；无分页的 list 不出多页/短末页样例。
    // 每份样例声明场景覆盖的端与各端 perPage，checkSamples 按谓词逐端校验。
    const ppEnds = perPageEnds(list.perPage);
    if (Object.keys(ppEnds).length) {
      const manyCount = Math.max(...Object.values(ppEnds)) + 1;
      push(
        `list-many${suffix}`, '多页列表', 'pass',
        fillFromFields(fields, { [list.path]: 'many' }, { [list.path]: manyCount }),
        'success',
        { path: list.path, predicate: 'list-many', ends: { ...ppEnds }, count: manyCount },
      );
      const shortEnds = Object.fromEntries(Object.entries(ppEnds).filter(([, pp]) => pp > 1));
      const shortCount = shortLastPageCount(shortEnds);
      if (shortCount != null) {
        push(
          `last-page-short${suffix}`, '末页不足一页也正常渲染', 'pass',
          fillFromFields(fields, { [list.path]: 'last-page-short' }, { [list.path]: shortCount }),
          'success',
          { path: list.path, predicate: 'last-page-short', ends: { ...shortEnds }, count: shortCount },
        );
      }
    }
  });
  const byLangLeaves = fields.filter((row) => row.language === 'by-language' && (row.tokens || []).some((token) => token && typeof token === 'object'));
  if (byLangLeaves.length) {
    const baseHit = byLangLeaves.find((row) => row.tokens.some((token) => String(token) === baseLanguage));
    const target = baseHit || byLangLeaves[0];
    push('missing-current-language', '缺当前语言条目不显示', 'pass', fillFromFields(fields, { [target.path]: 'missing' }));
  }
  const rejectFields = rejectionFields(fields);
  const state = rejectFields.get('bad-state');
  if (state) {
    push('bad-state', '未知状态应拒绝', 'reject', fillFromFields(fields, { [state.path]: 'unknown' }), 'success', rejectionCoverage(state));
  }
  const typed = rejectFields.get('bad-type');
  if (typed) {
    const bad = fillFromFields(fields);
    setPath(bad, typed.tokens, { nope: true });
    push('bad-type', '错误类型应拒绝', 'reject', bad, 'success', rejectionCoverage(typed));
  }
  return samples.map((row) => ({ ...row, inventoriesHint: Boolean(inventories) }));
}

function checkCoveragePredicate(sample, fields, issues) {
  const coverage = sample.coverage;
  if (!coverage || !coverage.path || !coverage.ends || typeof coverage.ends !== 'object') return;
  const field = fields.find((row) => row.path === coverage.path);
  if (!field) {
    issues.push({ code: 'DATA_SAMPLE', message: `${sample.id} 场景覆盖的路径不在合同字段：${coverage.path}`, path: sample.id });
    return;
  }
  const arr = valuesAtPath(sample.data, field.tokens)[0];
  if (!Array.isArray(arr)) {
    issues.push({ code: 'DATA_SAMPLE', message: `${sample.id} 场景覆盖的路径不是数组：${coverage.path}`, path: sample.id });
    return;
  }
  const count = arr.length;
  for (const [end, pp] of Object.entries(coverage.ends)) {
    if (!Number.isSafeInteger(pp) || pp < 1) {
      issues.push({ code: 'DATA_SAMPLE', message: `${sample.id}(${end}) 覆盖声明的 perPage 非法`, path: sample.id });
      continue;
    }
    if (coverage.predicate === 'list-many') {
      if (!(count > pp)) {
        issues.push({ code: 'DATA_SAMPLE', message: `${sample.id}(${end}) 多页场景要求条数 ${count} > 每页 ${pp}`, path: sample.id });
      }
    } else if (coverage.predicate === 'last-page-short') {
      if (!(count > pp) || count % pp === 0) {
        issues.push({ code: 'DATA_SAMPLE', message: `${sample.id}(${end}) 末页不足场景要求条数 ${count} > 每页 ${pp} 且末页不满（${count} % ${pp} 不能为 0）`, path: sample.id });
      }
    }
  }
}

export function checkSamples(fields, samples, inventories) {
  const issues = [];
  const ends = ['pc', 'mobile'].filter((end) => inventories[end]);
  if (!ends.length && fields.length) {
    issues.push({ code: 'DATA_CHECK', message: '没有清单可校验样例', path: null });
    return { ok: false, issues };
  }
  if (!fields.length) {
    return { ok: true, issues: [], status: 'n_a', reason: 'no-dynamic-fields' };
  }
  const rejectFields = rejectionFields(fields);
  for (const sample of samples) {
    let rejectEnds;
    if (rejectFields.has(sample.id)) {
      const field = rejectFields.get(sample.id);
      const coverage = field && rejectionCoverage(field);
      if (!coverage?.ends.length || sample.state !== 'success' || sample.expected !== 'reject'
          || !isDeepStrictEqual(sample.coverage, coverage) || !coverage.ends.every((end) => ends.includes(end))) {
        issues.push({ code: 'DATA_SAMPLE', message: `${sample.id} 拒绝场景与绑定端不符`, path: sample.id });
        continue;
      }
      rejectEnds = coverage.ends;
    } else {
      checkCoveragePredicate(sample, fields, issues);
    }
    for (const end of rejectEnds || ends) {
      const inv = inventories[end];
      if (sample.state !== 'success') {
        const result = validateOnePageData(inv, sample.data, { state: sample.state });
        if (!result.ok) issues.push({ code: 'DATA_SAMPLE', message: `${sample.id}(${end}) 非成功状态不应报数据值错误`, path: sample.id });
        continue;
      }
      const result = validateOnePageData(inv, sample.data, { state: 'success' });
      if (sample.expected === 'reject') {
        if (result.ok) issues.push({ code: 'DATA_SAMPLE', message: `${sample.id}(${end}) 应检出错误`, path: sample.id });
      } else if (sample.expected === 'pass' || sample.expected === 'partial-default') {
        if (!result.ok) {
          issues.push({
            code: 'DATA_SAMPLE',
            message: `${sample.id}(${end}) 未通过：${result.issues.map((item) => item.message).join('; ')}`,
            path: sample.id,
          });
        }
      }
    }
  }
  return { ok: !issues.length, issues, status: issues.length ? 'fail' : 'pass' };
}

/** panel-data 合同单条绑定归一化，obligations 推导 / data-contract 推断 / c-page-render / source-audit 共用。
 * 双读过渡：旧配置手答形状为 {nodeId,path}，无 .node；新形状统一为投影形状。
 * 旧形状先按 nodeId 对齐该卡 evidence.projection 里的 {node,field|data} 元数据（scope/target/data/声明）：
 *  命中 data 槽位时保留完整 data 形状（kind/slots/template/mapping/missing），只用回答的路径与来源
 *  覆盖 data.path/source，绝不同时生成普通 field；命中 field 时恢复 target；
 *  找不到元数据才走保守兜底（scope:'page'；target 由调用方按 roleHint 决定）。
 * roleHint 由调用方按节点角色给出（copy→'text'、img→'image'），其余保守留空。 */
export function normalizePanelBinding(binding, projection, { roleHint } = {}) {
  const nodeId = binding.node?.id ?? binding.nodeId;
  const projected = !binding.node?.scope || (!binding.field && !binding.data)
    ? (projection?.fields ?? []).find((item) => item.node?.id === nodeId) ?? null
    : null;
  const answerPath = typeof binding.path === 'string' ? binding.path : null;
  if (answerPath) {
    const answer = parseDataPath(answerPath).tokens;
    const dataTemplate = binding.data ?? projected?.data;
    if (dataTemplate) {
      return {
        node:{ id:nodeId, scope:binding.node?.scope ?? projected?.node?.scope ?? binding.scope ?? 'page' },
        data:{ ...dataTemplate, path:answer, source:'b2-answer' },
        field:null,
      };
    }
    const target = binding.field?.target ?? projected?.field?.target ?? roleHint ?? null;
    return {
      node:{ id:nodeId, scope:binding.node?.scope ?? projected?.node?.scope ?? binding.scope ?? 'page' },
      data:null,
      field:{ path:answer, target, raw:answerPath, source:'b2-answer' },
    };
  }
  const data = binding.data ?? projected?.data ?? null;
  const field = binding.field ?? projected?.field ?? null;
  return {
    node:{ id:nodeId, scope:binding.node?.scope ?? binding.scope ?? 'page' },
    data,
    // 新/旧形状 target 缺失时同样按调用方给出的节点角色补（copy→text/img→image），其余留空。
    field:field && field.target == null && roleHint ? { ...field, target:roleHint } : field,
  };
}

/** panel-data 合同单条绑定 → 推断节点（清单节点形状）。基于 normalizePanelBinding。 */
export function inferDataBinding(binding, projection, screen, options) {
  const normalized = normalizePanelBinding(binding, projection, options);
  return {
    id:normalized.node.id,scope:normalized.node.scope,parentId:screen?.id,status:'determined',
    role:normalized.data ? 'list' : normalized.field?.target === 'image' ? 'img' : 'copy',
    dataBinding:normalized.data,bindings:normalized.field ? { field:normalized.field } : {},
  };
}

export function buildDataContractResult({ inventories, config, languages, baseLanguage = 'cn', b1Version, c2, obligations }) {
  const projected = (obligations?.obligations ?? []).filter(row => row.kind === 'panel-data'
    && row.status === 'determined' && row.evidence.projection && row.contract.fields);
  inventories = Object.fromEntries(Object.entries(inventories).map(([end,inventory]) => {
    const byNodeId = new Map(scopeNodes(inventory).map((node) => [node.id, node]));
    const inferred = projected.filter(row => row.end === end).flatMap(row => row.contract.fields.map(
      binding => inferDataBinding(binding, row.evidence?.projection, row.screen,
        // 清单内能查到的节点按其角色补 target 提示（copy→text、img→image）；查不到的保守留空。
        { roleHint: (() => { const node = byNodeId.get(binding.node?.id ?? binding.nodeId);
          return node?.role === 'copy' ? 'text' : node?.role === 'img' ? 'image' : null; })() })));
    return [end,{...inventory,nodes:[...inventory.nodes,...inferred]}];
  }));
  const fields = collectDataFields(inventories, { languages });
  const exceptions = config?.dataContract?.exceptions && typeof config.dataContract.exceptions === 'object'
    ? config.dataContract.exceptions
    : {};
  const questions = [];
  const problems = [];
  for (const field of fields) {
    if (field.target === 'component-input' && c2) {
      const receivers = c2.componentInputs.filter((item) => field.locations.some((loc) => loc.end === item.end && loc.nodeId === item.nodeId));
      if (receivers.length) {
        field.valueTypes = receivers[0].valueTypes.filter((type) => receivers.every((item) => item.valueTypes.includes(type)));
        if (!field.valueTypes.length) problems.push({ code:'C2_DECLARATION', object:field.path, locations:field.locations, missing:'同一数据字段的接收器没有共同值类型' });
      }
    }
    if (field.bindingKind === 'state' && !field.mapping) {
      problems.push({
        code: 'STATE_MAPPING',
        object: field.path,
        missing: 'state 缺属性与值映射',
        locations: field.locations,
      });
    }
    if (field.bindingKind === 'slots' && !field.missing) {
      const key = field.path;
      if (!exceptions[key]?.missing) {
        const body = {
          type: 'data-contract-exception',
          object: field.path,
          componentKey: `data-contract:${field.path}`,
          locations: field.locations,
          options: [
            { id: 'design-default', label: '缺值沿用设计默认' },
            { id: 'pending', label: '缺值显示待公布' },
          ],
          suggested: 'design-default',
          prompt: `固定槽位 ${field.path} 缺缺值规则，请选本次使用的例外。`,
          splitAllowed: false,
          path: field.path,
        };
        questions.push({ ...body, fingerprint: fingerprintOf(body) });
      }
    }
  }
  const samples = generateSamples(fields, inventories, { baseLanguage });
  const check = checkSamples(fields, samples, inventories);
  const contract = {
    kind: 'data-contract',
    contract: COMPLETION_CONTRACT,
    b1Version: b1Version || null,
    languages: [...(languages || [])],
    baseLanguage,
    ...(c2 ? { c2 } : {}),
    fields: fields.map((row) => ({
      path: row.path,
      bindingKind: row.bindingKind,
      target: row.target,
      valueTypes: row.valueTypes,
      language: row.language,
      languageMissing: row.language === 'by-language' ? 'hide-item' : null,
      defaults: row.missing === 'pending' ? PENDING_COPY : 'design-default',
      missing: row.missing || exceptions[row.path]?.missing || (row.bindingKind === 'list' ? 'empty-state' : 'keep-default'),
      structure: row.structure,
      template: row.template || null,
      slots: row.slots || null,
      mapping: row.mapping || null,
      // 跨端语义按端保存：序列化合同可重建两端各自映射；两端完全一致时注明同源。
      mappingByEnd: Object.keys(row.mappingByEnd || {}).length ? row.mappingByEnd : null,
      templateByEnd: Object.keys(row.templateByEnd || {}).length ? row.templateByEnd : null,
      slotsByEnd: Object.keys(row.slotsByEnd || {}).length ? row.slotsByEnd : null,
      mappingSharedAcrossEnds: (() => {
        const values = Object.values(row.mappingByEnd || {});
        if (values.length <= 1) return null;
        return values.every((v) => isDeepStrictEqual(v, values[0])) ? true : false;
      })(),
      perPage: row.perPage ?? null,
      locations: row.locations,
      source: row.source,
      partialUpdate: 'apply-present-keep-missing',
      zeroIsValue: true,
      falseIsValue: true,
      emptyArrayIsEmptyState: row.bindingKind === 'list',
    })),
    n_a: fields.length ? null : { reason: 'no-dynamic-fields' },
  };
  const sampleIndex = {
    kind: 'data-samples',
    contract: COMPLETION_CONTRACT,
    b1Version: b1Version || null,
    contractDigest: sha256Hex(contract),
    samples: samples.map((row) => ({
      id: row.id,
      scenario: row.scenario,
      expected: row.expected,
      state: row.state,
      testData: true,
      data: row.data,
      ...(row.coverage ? { coverage: row.coverage } : {}),
    })),
  };
  const dataCheck = {
    kind: 'data-check',
    contract: COMPLETION_CONTRACT,
    b1Version: b1Version || null,
    status: fields.length ? (check.ok ? 'pass' : 'fail') : 'n_a',
    reason: fields.length ? null : 'no-dynamic-fields',
    issues: check.issues,
    sampleDigest: sha256Hex(sampleIndex),
    contractDigest: sha256Hex(contract),
  };
  return {
    fields,
    questions,
    problems,
    contract: { ...contract, digest: sha256Hex(contract) },
    sampleIndex: { ...sampleIndex, digest: sha256Hex(sampleIndex) },
    dataCheck: { ...dataCheck, digest: sha256Hex(dataCheck) },
  };
}

export function parseDeclaredPath(raw) {
  return parseDataPath(raw);
}
