import { isDeepStrictEqual } from 'node:util';
import { buildInventory, allNodesOf, rebuildInventoryIndexes } from '../inventory.mjs';
import { parseOnePageName } from './names.mjs';
import { parseDataPath, joinDataPath, valuesAtPath } from './paths.mjs';
import { localeOfSelfName } from './language-selfnames.mjs';
import { nameListHit, socialLinkKey, CLOSE_TERMS, SOCIAL_TERMS } from './name-list.mjs';
import { CONTRACT_VERSION, INVENTORY_SCHEMA, CAPABILITIES, ACTION_TYPES, ROLE_BEHAVIOR, diagnostic, nodeSectionNumber, CONFIG_KEYS, FONT_RESOURCE_REQUIRED, LANG_CODES, PAGINATION_ENDS } from '../../../spec/onepage.mjs';
import { parseLangCodes } from '../../../spec/spec.mjs';
import { foregroundWarnings } from '../foreground-diagnostic.mjs';
import { variantPropertyPairs, variantPropertyRaw, variantPropertyName, langValueOfVariant, hasLangVariantAxis } from '../lang-axis.mjs';

const own = (obj, key) => obj != null && Object.hasOwn(obj, key) ? obj[key] : undefined;
const object = x => x != null && typeof x === 'object' && !Array.isArray(x);
const nonempty = x => typeof x === 'string' && x.trim().length > 0;
const product = n => n?.status === 'determined' && n.role !== 'ref';
const isDefinitionScope = n => typeof n?.scope === 'string' && (n.scope.startsWith('component:') || n.scope.startsWith('component-set:'));
const runtimeProduct = n => product(n) && !isDefinitionScope(n);
const TITLE_CONTAINER_TYPES = new Set(['FRAME', 'INSTANCE', 'COMPONENT', 'COMPONENT_SET']);
const refOf = n => ({ id: n.id, scope: n.scope });
const keyOf = n => `${n.role}/${n.label}`;
const BINDING_KEYS = ['state', 'fieldTarget', 'slotMapping', 'missing', 'layout', 'pagination', 'motionRequired', 'motion', 'for', 'action', 'functionContract', 'indicator', 'input', 'visibility'];
const LANG_CODE_SET = new Set(LANG_CODES);
const FONT_RESOURCE_KEYS = [...FONT_RESOURCE_REQUIRED, 'axes', 'licenseReview', 'licenseConfirmed'];
const LICENSE_REVIEW_KEYS = ['status', 'evidence', 'note'];

function validateLicenseReview(id, review, fail) {
  if (typeof review === 'string') return; // 字符串形式兼容视为 pending（未决文本）
  if (!object(review)) {
    fail('FONT_CONFIG', null, `fonts.resources.${id}.licenseReview 必须是对象或字符串`);
    return;
  }
  for (const key of Object.keys(review)) {
    if (!LICENSE_REVIEW_KEYS.includes(key)) fail('FONT_CONFIG', null, `fonts.resources.${id}.licenseReview 未知字段 ${key}`);
  }
  if (!['pending', 'confirmed'].includes(review.status)) {
    fail('FONT_CONFIG', null, `fonts.resources.${id}.licenseReview.status 只能是 pending 或 confirmed`);
  }
  if (review.evidence !== undefined && !nonempty(review.evidence)) {
    fail('FONT_CONFIG', null, `fonts.resources.${id}.licenseReview.evidence 必须是非空字符串`);
  }
  if (review.note !== undefined && typeof review.note !== 'string') {
    fail('FONT_CONFIG', null, `fonts.resources.${id}.licenseReview.note 必须是字符串`);
  }
  if (review.status === 'confirmed' && !nonempty(review.evidence)) {
    fail('FONT_CONFIG', null, `fonts.resources.${id}.licenseReview confirmed 必须有非空 evidence 确认依据`);
  }
}

function positiveInt(value) {
  return Number.isSafeInteger(value) && value >= 1;
}

function parsePerPage(value) {
  if (positiveInt(value)) return value;
  if (!object(value)) return null;
  const keys = Object.keys(value);
  if (!keys.length || keys.some((key) => !PAGINATION_ENDS.includes(key) || !positiveInt(value[key]))) return null;
  return value;
}

function httpUrl(value) {
  try { return ['http:', 'https:'].includes(new URL(value).protocol); } catch { return false; }
}

function declaredOpenLink(config, key) {
  const link = own(config.links, key);
  if (!object(link) || !Object.hasOwn(link, 'url')) return { error: 'LINK_CONFIG', message: `缺链接配置 ${key}` };
  if (link.url === null) return { action: { type: 'open-link', key, url: null } };
  if (typeof link.url === 'string' && httpUrl(link.url)) return { action: { type: 'open-link', key, url: link.url } };
  return { error: 'LINK_URL', message: 'open-link 需要 http(s) URL 或显式 null' };
}

function validateFonts(fonts, fail) {
  if (!object(fonts)) {
    fail('CONFIG_TYPE', null, 'fonts 必须是对象');
    return;
  }
  for (const key of Object.keys(fonts)) {
    if (!['faces', 'resources'].includes(key)) fail('FONT_CONFIG', null, `未知配置 fonts.${key}`);
  }
  if (!object(fonts.faces)) fail('FONT_CONFIG', null, 'fonts.faces 必须是对象');
  if (!object(fonts.resources)) fail('FONT_CONFIG', null, 'fonts.resources 必须是对象');
  if (!object(fonts.faces) || !object(fonts.resources)) return;
  const resourceIds = new Set(Object.keys(fonts.resources));
  if (!Object.keys(fonts.faces).length) fail('FONT_CONFIG', null, 'fonts.faces 不能为空');
  if (!resourceIds.size) fail('FONT_CONFIG', null, 'fonts.resources 不能为空');
  for (const [face, mapping] of Object.entries(fonts.faces)) {
    const slash = String(face).lastIndexOf('/');
    const weight = Number(String(face).slice(slash + 1));
    if (slash <= 0 || !Number.isSafeInteger(weight) || weight < 1) {
      fail('FONT_CONFIG', null, 'fonts.faces 键须为字体名/字重');
      continue;
    }
    if (!object(mapping) || !Object.keys(mapping).length) {
      fail('FONT_CONFIG', null, 'fonts.faces 映射必须是按语言的对象');
      continue;
    }
    for (const [lang, ref] of Object.entries(mapping)) {
      if (!LANG_CODE_SET.has(lang)) fail('FONT_CONFIG', null, 'fonts.faces 语言码非法');
      else if (!nonempty(ref)) fail('FONT_CONFIG', null, 'fonts.faces 语言映射必须是字体资源名');
      else if (!resourceIds.has(ref)) fail('FONT_CONFIG', null, 'fonts.faces 引用了未登记资源');
    }
    continue;
    const refs = [];
    if (nonempty(mapping)) refs.push(mapping);
    else if (object(mapping)) {
      const langs = Object.keys(mapping);
      if (!langs.length) fail('FONT_CONFIG', null, `fonts.roles.${role} 按语言声明不能为空`);
      for (const lang of langs) {
        if (!LANG_CODE_SET.has(lang)) fail('FONT_CONFIG', null, `fonts.roles.${role} 语言码非法 ${lang}`);
        else if (!nonempty(mapping[lang])) fail('FONT_CONFIG', null, `fonts.roles.${role}.${lang} 必须是字体资源名`);
        else refs.push(mapping[lang]);
      }
    } else fail('FONT_CONFIG', null, `fonts.roles.${role} 必须是资源名或按语言的对象`);
    for (const ref of refs) {
      if (!resourceIds.has(ref)) fail('FONT_CONFIG', null, `fonts.roles.${role} 引用了未登记资源 ${ref}`);
    }
  }
  for (const [id, resource] of Object.entries(fonts.resources)) {
    if (!object(resource)) {
      fail('FONT_CONFIG', null, `fonts.resources.${id} 必须是对象`);
      continue;
    }
    for (const key of Object.keys(resource)) {
      if (!FONT_RESOURCE_KEYS.includes(key)) fail('FONT_CONFIG', null, `fonts.resources.${id} 未知字段 ${key}`);
    }
    for (const field of FONT_RESOURCE_REQUIRED) {
      if (field === 'weights') {
        if (!Array.isArray(resource.weights) || !resource.weights.length || resource.weights.some((weight) => !positiveInt(weight))) {
          fail('FONT_CONFIG', null, `fonts.resources.${id}.weights 必须是正整数数组`);
        }
      } else if (!nonempty(resource[field])) {
        fail('FONT_CONFIG', null, `fonts.resources.${id} 缺 ${field}`);
      }
    }
    if (resource.licenseReview !== undefined) validateLicenseReview(id, resource.licenseReview, fail);
    if (resource.licenseConfirmed !== undefined && typeof resource.licenseConfirmed !== 'boolean') {
      fail('FONT_CONFIG', null, `fonts.resources.${id}.licenseConfirmed 必须是布尔`);
    }
    if (resource.axes !== undefined) {
      if (!object(resource.axes) || !Object.keys(resource.axes).length) {
        fail('FONT_CONFIG', null, `fonts.resources.${id}.axes 必须是非空对象`);
        continue;
      }
      for (const [axis, range] of Object.entries(resource.axes)) {
        if (!nonempty(axis) || !object(range) || !Number.isFinite(range.min) || !Number.isFinite(range.max) || range.min > range.max) {
          fail('FONT_CONFIG', null, `fonts.resources.${id}.axes.${axis} 需要 min/max`);
        }
        if (object(range)) {
          for (const key of Object.keys(range)) {
            if (!['min', 'max'].includes(key)) fail('FONT_CONFIG', null, `fonts.resources.${id}.axes.${axis} 未知字段 ${key}`);
          }
        }
      }
    }
  }
}
function validateDataContract(dataContract, fail) {
  for (const key of Object.keys(dataContract)) {
    if (!['exceptions','obligations'].includes(key)) fail('DATA_CONTRACT', null, `未知配置 dataContract.${key}`);
  }
  if (dataContract.obligations !== undefined && (!object(dataContract.obligations)
    || Object.values(dataContract.obligations).some((row) => !object(row) || !/^[a-f0-9]{64}$/.test(row.basis) || !object(row.value)))) {
    fail('DATA_CONTRACT', null, 'dataContract.obligations 缺义务来源摘要或确认值');
  }
  if (dataContract.exceptions !== undefined) {
    if (!object(dataContract.exceptions)) fail('DATA_CONTRACT', null, 'dataContract.exceptions 必须是对象');
    else {
      for (const [path, row] of Object.entries(dataContract.exceptions)) {
        if (!nonempty(path)) fail('DATA_CONTRACT', null, 'dataContract.exceptions 键不能为空');
        if (!object(row)) fail('DATA_CONTRACT', null, `dataContract.exceptions.${path} 必须是对象`);
        else {
          for (const field of Object.keys(row)) {
            if (!['missing'].includes(field)) fail('DATA_CONTRACT', null, `dataContract.exceptions.${path} 未知字段 ${field}`);
          }
          if (row.missing !== undefined && !['design-default', 'pending'].includes(row.missing)) {
            fail('DATA_CONTRACT', null, `dataContract.exceptions.${path}.missing 只能是 design-default 或 pending`);
          }
        }
      }
    }
  }
}
export const MOTIONS = {
  'section-fade': { standard: '8.1', roles: ['sec'], units: ['whole'], triggers: ['section-change'] },
  'section-title': { standard: '9.2', roles: ['title'], units: ['whole'], triggers: ['section-enter'] },
  'content-left': { standard: '9.2', roles: ['grp', 'list', 'item'], units: ['whole', 'items', 'batches'], triggers: ['section-enter', 'page-change', 'tab-change'] },
  'cards-center': { standard: '9.2', roles: ['list'], units: ['items'], triggers: ['section-enter', 'page-change', 'tab-change'] },
  'foreground-crystal': { standard: '9.2', roles: ['img', 'grp', 'kv'], units: ['whole', 'items'], triggers: ['section-enter'] },
  'first-screen': { standard: '9.3', roles: ['grp', 'sec'], units: ['whole'], triggers: ['first-enter', 'home-return'] },
  'carousel-track': { standard: '8.2', roles: ['switch'], units: ['whole'], triggers: ['page-change'] },
  'menu-fade': { standard: '8.2', roles: ['modal', 'dropmenu'], units: ['whole'], triggers: ['open-close'] },
};

/** Pure compiler. Reuses geometry extraction, never contacts Figma or changes the input. */
export function compileOnePage(document, options = {}) {
  const config = options.config ?? {};
  const issues = [];
  let byId = new Map();
  const fail = (code, n, message) => issues.push(diagnostic(code, n, message, n ? nodeSectionNumber(n, byId) : undefined));
  if (!object(config)) return { ok: false, schema: INVENTORY_SCHEMA, status: 'blocked', issues: [diagnostic('CONFIG', null, '配置必须是对象')] };
  for (const k of Object.keys(config)) if (!CONFIG_KEYS.includes(k)) fail('CONFIG_KEY', null, `未知配置 ${k}`);
  for (const k of CONFIG_KEYS) if (config[k] !== undefined && !object(config[k])) fail('CONFIG_TYPE', null, `${k} 必须是对象`);
  if (object(config.fonts)) validateFonts(config.fonts, fail);
  if (object(config.dataContract)) validateDataContract(config.dataContract, fail);
  const raw = new Map(), parsed = new Map(), seen = new Set();
  const safeTree = source => {
    if (!source || !nonempty(source.id) || seen.has(source.id)) throw new Error('快照节点必须有唯一字符串 id');
    seen.add(source.id); raw.set(source.id, source);
    const p = parseOnePageName(source.name, source); parsed.set(source.id, p);
    const role = p.prefix === 'title' ? 'grp' : p.prefix;
    const name = role ? `${role}/${p.label}` : source.type === 'TEXT' ? '文字' : source.name?.split('@')[0];
    return { ...source, name, children: (source.children || []).map(safeTree) };
  };
  let inv;
  try { inv = buildInventory(safeTree(document), options); }
  catch (error) { return { ok: false, schema: INVENTORY_SCHEMA, status: 'blocked', issues: [diagnostic('SNAPSHOT', null, error.message)] }; }
  if (!inv.ok) return { ...inv, schema: INVENTORY_SCHEMA, status: 'blocked', issues: [diagnostic('SNAPSHOT', null, inv.error)] };
  inv.schema = INVENTORY_SCHEMA; inv.contract = CONTRACT_VERSION;
  inv.requiredCapabilities = Object.values(CAPABILITIES); inv.specVersion = CONTRACT_VERSION;
  const nodes = allNodesOf(inv);
  byId = new Map(nodes.map(n => [n.id, n]));
  const ancestors = n => (n.ancestorIds || []).map(id => byId.get(id)).filter(Boolean);
  const children = n => nodes.filter(c => c.parentId === n.id && c.scope === n.scope && product(c));
  const descendants = n => nodes.filter(c => c.scope === n.scope && c.ancestorIds?.includes(n.id));
  for (const n of nodes) {
    const src = raw.get(n.id), p = parsed.get(n.id);
    if (!src || !p) continue;
    n.name = src.name ?? ''; n.declaration = { raw: n.name, params: p.params, source: 'figma:name' };
    const chain = [...ancestors(n), n];
    if (chain.some(a => parsed.get(a.id)?.prefix === 'ref')) { n.status = 'skipped'; n.role = null; n.behavior = 'none'; n.why = 'ref'; continue; }
    if (chain.some(a => raw.get(a.id)?.visible === false)) { n.status = 'skipped'; n.role = null; n.behavior = 'none'; n.why = 'invisible'; continue; }
    for (const problem of p.problems) fail('NAME', n, problem);
    if (ancestors(n).some(a => ['bg','kv'].includes(parsed.get(a.id)?.prefix))) {
      if (Object.keys(p.params).length) fail('FIXED_ASSET_BINDING', n, 'bg/kv 内部不能独立声明参数');
      n.status = 'skipped'; n.role = null; n.behavior = 'none'; n.why = 'fixed-asset-child'; delete n.sliceExport; continue;
    }
    const role = p.prefix || (src.type === 'TEXT' ? 'copy' : n.role);
    if (role) {
      n.status = 'determined'; delete n.why; n.role = role;
      n.label = p.prefix || Object.keys(p.params).length ? p.label : src.type === 'TEXT' ? n.name : n.label;
      n.params = p.params; n.behavior = ROLE_BEHAVIOR[role]; n.part = p.params.part ?? null; n.layer = p.params.layer === 'top' ? 'top' : null; n.designVisible = src.visible !== false;
      if (p.params.align === 'v-center') n.verticalAlign = { mode: 'center', source: 'figma:name:@align' };
      if (p.params.lang) { const langs = parseLangCodes(p.params.lang); if (langs) n.langs = langs; }
      if (role === 'title' && !TITLE_CONTAINER_TYPES.has(src.type)) fail('TITLE_FRAME', n, 'title 只标外层 Frame');
      if (['modal','dropmenu'].includes(role)) n.initialState = 'closed';
      if (['bg','kv'].includes(role)) n.exportPolicy = { mode: 'fixed-whole-image', includeText: true };
      if (role === 'img') {
        const textIds = descendants(n).filter(c => raw.get(c.id)?.type === 'TEXT').map(c => c.id);
        n.exportPolicy = { mode: 'image-with-separate-text', excludeTextIds: textIds };
        if (textIds.length) { delete n.sliceExport; n.requiredExportCapability = CAPABILITIES.textLayers; }
      }
    } else { n.role = null; n.behavior = 'none'; }
  }
  // 组件集根 @lang 继承：safeTree 在上述 buildInventory 前会剥离名字参数，清单阶段的
  // 继承可能尚未看到 @lang；这里在用 parsed 恢复节点参数后按同一口径补继承。规范字序
  // 去重（LANG_CODES）与 inventory.applyLangInheritance 一致；自身 @lang 始终优先。
  for (const n of nodes) {
    const p = parsed.get(n.id);
    if (p?.params?.lang) { const langs = parseLangCodes(p.params.lang); if (langs && n.status === 'determined') n.langs = langs; }
  }
  {
    const byNodeId = new Map(nodes.map((node) => [node.id, node]));
    for (const set of inv.attachments?.componentSets ?? []) {
      const root = byNodeId.get(set.id);
      if (!root?.langs?.length) continue;
      for (const variant of set.variants ?? []) {
        const target = byNodeId.get(variant.id);
        if (!target || target.langs?.length || target.params?.lang) continue;
        target.langs = [...root.langs];
        target.langsInherited = true;
      }
    }
    for (const n of nodes) {
      if (!n.componentId || n.params?.lang || n.langs?.length) continue;
      const definition = byNodeId.get(n.componentId);
      if (definition?.langs?.length) { n.langs = [...definition.langs]; n.langsInherited = true; }
    }
  }
  {
    const byNodeId = new Map(nodes.map((node) => [node.id, node]));
    const setOfVariant = new Map();
    for (const set of inv.attachments?.componentSets ?? []) {
      const root = byNodeId.get(set.id);
      const setAlign = set?.verticalAlign ?? root?.verticalAlign;
      if (setAlign) {
        if (!set.verticalAlign) set.verticalAlign = { ...setAlign };
        for (const variant of set.variants ?? []) {
          const variantNode = byNodeId.get(variant.id);
          const variantAlign = variant?.verticalAlign ?? variantNode?.verticalAlign;
          if (variantAlign) continue;
          if (!variant.verticalAlign) variant.verticalAlign = { ...setAlign };
          if (variantNode && !variantNode.verticalAlign) variantNode.verticalAlign = { ...setAlign };
        }
      }
      for (const variant of set.variants ?? []) setOfVariant.set(variant.id, set);
    }
    for (const n of nodes) {
      if (!runtimeProduct(n) || n.verticalAlign || !n.componentId) continue;
      const definition = byNodeId.get(n.componentId);
      const inherited = definition?.verticalAlign ?? setOfVariant.get(n.componentId)?.verticalAlign;
      if (inherited) n.verticalAlign = { ...inherited };
    }
  }
  const section = n => [...ancestors(n), n].reverse().find(a => a.role === 'sec');
  const scopeKey = n => section(n)?.id ?? n.scope;
  const resolve = (reference, origin, roles = null) => {
    if (!nonempty(reference)) { fail('TARGET', origin, '目标引用必须是非空字符串'); return null; }
    if (reference.startsWith('node:')) {
      const node = byId.get(reference.slice(5));
      if (!runtimeProduct(node) || (roles && !roles.includes(node.role))) {
        fail('TARGET', origin, `${reference} 需要唯一且类型正确的对象，命中 ${runtimeProduct(node) ? 1 : 0}`);
        return null;
      }
      return node;
    }
    let candidates = nodes.filter(runtimeProduct), local = reference;
    const split = reference.split('::');
    if (split.length === 2) {
      const match = /^sec[/]([1-9][0-9]*)$/.exec(split[0]);
      const secs = candidates.filter(n => n.role === 'sec' && n.scope === 'page' && String(n.label).match(/^[0-9]+/)?.[0] === match?.[1]);
      if (!match || secs.length !== 1) { fail('TARGET_SCOPE', origin, `跨屏范围不唯一 ${split[0]}`); return null; }
      candidates = candidates.filter(n => scopeKey(n) === secs[0].id); local = split[1];
    } else if (split.length > 2) { fail('TARGET_SCOPE', origin, `无效引用 ${reference}`); return null; }
    else if (!origin) candidates = candidates.filter(n => n.scope === 'page' || n.role === 'modal');
    else if (/^(modal|fix)[/]/.test(reference)) candidates = candidates.filter(n => ['modal','fix'].includes(n.role));
    else candidates = candidates.filter(n => n.scope === origin.scope && scopeKey(n) === scopeKey(origin));
    candidates = candidates.filter(n => keyOf(n) === local);
    if (candidates.length !== 1 || (roles && !roles.includes(candidates[0]?.role))) { fail('TARGET', origin, `${reference} 需要唯一且类型正确的对象，命中 ${candidates.length}`); return null; }
    return candidates[0];
  };
  const resolveBindingTargets = (reference) => {
    if (!nonempty(reference)) return [];
    if (reference.startsWith('node:')) {
      const node = byId.get(reference.slice(5));
      return runtimeProduct(node) ? [node] : [];
    }
    if (reference.startsWith('component:')) {
      const id = reference.slice(10);
      return nodes.filter((n) => product(n) && (n.componentId === id || isDefinitionScope(n) && n.id === id));
    }
    const one = resolve(reference, null);
    return one ? [one] : [];
  };
  const settings = new Map();
  const bindingKind = new Map();
  const insideDropmenu = (n) => ancestors(n).some((item) => item?.role === 'dropmenu');
  const menuRowComponentIds = new Set(nodes
    .filter((n) => ['btn', 'hot'].includes(n.role) && n.componentId && insideDropmenu(n))
    .map((n) => n.componentId));
  // A9：菜单行是节点/实例级语义，组件级 open-link 不能落到菜单行（共享组件跨行时会把
  // 不同选项绑成同一个外链）。其他组件级字段（state/visibility 等）仍按原口径合并。
  const rejectComponentLinkOnMenuRow = (n, value, kind) => kind === 'component' && value?.action?.type === 'open-link'
    && (insideDropmenu(n) || (isDefinitionScope(n) && (menuRowComponentIds.has(n.id) || menuRowComponentIds.has(n.componentId))));
  for (const [ref, value] of Object.entries(config.bindings || {})) {
    const allTargets = resolveBindingTargets(ref);
    if (!allTargets.length) continue;
    if (!object(value)) { fail('BINDING_CONFIG', allTargets[0], '对象配置必须是对象'); continue; }
    for (const k of Object.keys(value)) if (!BINDING_KEYS.includes(k)) fail('BINDING_KEY', allTargets[0], `未知对象配置 ${k}`);
    const kind = ref.startsWith('node:') ? 'node' : ref.startsWith('component:') ? 'component' : 'other';
    const targets = allTargets.filter((target) => !rejectComponentLinkOnMenuRow(target, value, kind));
    if (!targets.length) continue;
    for (const target of targets) {
      const prev = bindingKind.get(target.id);
      if (!prev) {
        settings.set(target.id, value);
        bindingKind.set(target.id, kind);
        continue;
      }
      // 组件级和节点级按字段合并：互不重叠就合上；同名字段值不同则阻断，相同则不算冲突。
      if ((prev === 'component' && kind === 'node') || (prev === 'node' && kind === 'component')) {
        const merged = mergeBindingFields(settings.get(target.id), value);
        if (!merged) fail('BINDING_DUPLICATE', target, '多个配置引用同一对象');
        else {
          settings.set(target.id, merged);
          bindingKind.set(target.id, 'both');
        }
        continue;
      }
      fail('BINDING_DUPLICATE', target, '多个配置引用同一对象');
    }
  }
  const cfg = (n) => settings.get(n.id) || {};
  for (const n of nodes) {
    if (!isDefinitionScope(n) || !['btn','hot'].includes(n.role) || cfg(n).action) continue;
    const componentAction = own(config.bindings, 'component:' + n.componentId)?.action;
    if (componentAction?.type === 'open-link' && insideDropmenu(n)) continue;
    if (componentAction) settings.set(n.id, { ...cfg(n), action:componentAction });
  }
  const merge = (a,b,n,what) => {
    if (a !== undefined && b !== undefined && !isDeepStrictEqual(a,b)) fail('CONFLICT', n, `${what} 的命名和配置冲突`);
    return a ?? b;
  };
  const sectionNodes = nodes.filter(n => product(n) && n.role === 'sec' && n.scope === 'page');
  const sectionNumber = n => Number(String(n?.label).match(/^[0-9]+/)?.[0]);
  const numbers = sectionNodes.map(sectionNumber);
  if (!numbers.length || numbers.some(x => !Number.isSafeInteger(x) || x < 1) || new Set(numbers).size !== numbers.length) fail('SECTIONS', null, '需要明确且编号唯一的 sec 分屏');
  const stateOptions = (n, property) => {
    const def = raw.get(n.componentId) || raw.get(n.id);
    const owner = [...raw.values()].find(x => x.type === 'COMPONENT_SET' && x.children?.some(y => y.id === def?.id));
    return owner?.componentPropertyDefinitions?.[property]?.variantOptions || def?.componentPropertyDefinitions?.[property]?.variantOptions || [];
  };
  const env = { inv, nodes, byId, raw, ancestors, children, descendants, section, sectionNumber, sectionNodes, resolve, cfg, merge, fail, stateOptions, config };
  compileData(env); compileRelations(env, config); compileDesignContracts(env); compileMotion(env, config);
  for (const n of nodes.filter(runtimeProduct)) {
    const c=cfg(n);
    if (n.params?.from && !numbers.includes(Number(n.params.from))) fail('FROM_SECTION',n,'fix 的 from 指向不存在的屏');
    if (c.state && !n.params?.state) fail('STATE_DECLARATION',n,'状态字段必须在设计稿声明');
    if (c.fieldTarget && !n.params?.field) fail('FIELD_DECLARATION',n,'字段必须在设计稿声明');
    if ((c.slotMapping || c.missing) && n.dataBinding?.kind !== 'slots') fail('SLOT_DECLARATION',n,'槽位配置缺稿上 slots 声明');
    if (c.layout && n.dataBinding?.kind !== 'list') fail('LAYOUT_DECLARATION',n,'等价排布配置缺可变列表声明');
    // 输入模拟（issue #231 决办 B）：答卡声明 copy 节点渲染为可输入控件。
    // 只允许稿上真实存在的 copy 节点（即渲染出来的占位文字），输入类型限 phone/email，
    // 渲染层不得擅自把任何 copy 改成输入框——必须以本绑定为唯一合法通道。
    if (c.input !== undefined) {
      if (!object(c.input) || !['phone', 'email'].includes(c.input.kind)) {
        fail('INPUT_BINDING', n, 'input 对象配置必须是 { kind: "phone" | "email" }');
      } else if (n.role !== 'copy') {
        fail('INPUT_BINDING', n, 'input 对象配置只能绑在 copy 节点上（稿上真实存在的占位文字）');
      } else {
        n.input = { kind: c.input.kind };
      }
    }
    if (!n.pageBox || ![n.pageBox.x,n.pageBox.y,n.pageBox.w,n.pageBox.h].every(Number.isFinite)) fail('GEOMETRY',n,'缺实际页面几何数据');
  }
  for (const r of inv.relations) if (r.status !== 'determined') fail('COMPONENT_DEFINITION',byId.get(r.from?.id),'组件关系未闭合，不能交接');
  inv.runtimePolicy = { fetchWithoutEndpoint: false, polling: false, retries: false, dataFailure: 'preserve-design-defaults', showOpensModal: false, sectionGateHidesNavigation: true };
  if (object(config.fonts)) inv.fonts = structuredClone(config.fonts);
  rebuildInventoryIndexes(inv);
  if (options.data !== undefined) issues.push(...validateOnePageData(inv, options.data, { state: options.dataState || 'success' }).issues);
  inv.foregroundWarnings = foregroundWarnings(nodes.filter((node) => node.part === 'foreground').map((node) => ({ ...node, stage: section(node)?.box ?? section(node)?.parentBox ?? null, children: children(node).map((child) => ({ ...child, box: child.parentBox ?? child.box })) })));
  inv.issues = issues; inv.ok = issues.length === 0; inv.status = inv.ok ? 'ready' : 'blocked';
  return inv;
}

function compileData({ inv, nodes, byId, raw, ancestors, children, cfg, merge, fail, stateOptions, config }) {
  const contexts = new Map(); inv.bindings = [];
  for (const n of nodes) {
    const parent = byId.get(n.parentId);
    let incoming = contexts.get(n.parentId) || [];
    if (n.role === 'item' && parent?.dataBinding?.kind === 'list') incoming = [...parent.dataBinding.path || [], {itemOf:parent.id}];
    if (n.role === 'item' && parent?.dataBinding?.kind === 'slots') {
      const d=parent.dataBinding, index=d.slots.findIndex(x=>x.id===n.id);
      let token={slotOf:parent.id,index};
      if(d.mapping?.kind==='key') {
        try { token={slotOf:parent.id,field:parseDataPath(d.mapping.field).tokens,key:d.mapping.keys[index]}; } catch { fail('SLOT_MAPPING',n,'槽位键映射无效'); }
      }
      incoming=[...d.path || [],token];
    }
    contexts.set(n.id, incoming);
    if (!runtimeProduct(n)) continue;
    const p = n.params || {}, c = cfg(n);
    // 语言可见性标注（B2 人确认通道，issue #253）：visibility.hiddenInLocales 按短语言码
    // 列出该节点不出现的语言。只投影进清单——C2 渲染不看它（简中页字节不变），
    // 由 E 多语言制作按语言排除节点与其打开的弹层，外语核验按「不该出现」验。
    if (c.visibility != null) {
      const hidden = c.visibility?.hiddenInLocales;
      if (!object(c.visibility) || !Array.isArray(hidden) || !hidden.length
        || new Set(hidden).size !== hidden.length || hidden.some((lang) => !LANG_CODE_SET.has(lang))) {
        fail('VISIBILITY_CONFIG', n, 'visibility.hiddenInLocales 必须是不重复的合法语言码非空数组');
      } else n.hiddenInLocales = [...hidden];
    }
    let context = incoming;
    const path = (value, base) => { try { return joinDataPath(base, parseDataPath(value)); } catch (e) { fail('DATA_PATH', n, e.message); return null; } };
    if (p.data) {
      const pos = p.data.indexOf(':'), kind = p.data.slice(0,pos), resolved = path(p.data.slice(pos+1), incoming);
      n.dataBinding = { kind, path: resolved, raw: p.data, source: 'figma:name', failure: 'preserve-design-defaults', emptyOnlyOn: 'successful-array' };
      if (resolved && kind === 'object') context = resolved;
      const items = children(n).filter(x => x.role === 'item');
      if (kind === 'list') {
        const templates = items.filter(x => x.params?.template);
        if (templates.length !== 1) fail('TEMPLATE', n, '可变列表需要唯一直属 item@template');
        else n.dataBinding.template = refOf(templates[0]);
        if (!['HORIZONTAL','VERTICAL','GRID'].includes(raw.get(n.id)?.layoutMode)) {
          const layout = c.layout;
          if (!object(layout) || layout.kind !== 'equivalent' || !nonempty(layout.source) || !['row','column','grid'].includes(layout.mode)) fail('LIST_LAYOUT', n, '可变列表缺 Auto Layout 或有来源的等价排布');
          else n.dataBinding.layout = layout;
        }
      }
      if (kind === 'slots') {
        if (!items.length || !['array-order','key'].includes(c.slotMapping?.kind)) fail('SLOT_MAPPING', n, '固定槽位需要明确数组顺序或键映射');
        const display = (tokens) => (tokens || []).map((token) => {
          if (token && typeof token === 'object') {
            if (token.itemOf) return '*';
            if (token.slotOf) return token.key != null ? `slot:${token.key}` : `slot:${token.index}`;
            return JSON.stringify(token);
          }
          return String(token);
        }).join('.');
        const exception = resolved ? own(config.dataContract?.exceptions, display(resolved)) : undefined;
        if (c.missing !== undefined && exception?.missing !== undefined && c.missing !== exception.missing) {
          fail('DATA_CONTRACT', n, `固定槽位缺值规则的命名配置与 dataContract.exceptions 冲突`);
        }
        const missingRule = c.missing ?? exception?.missing;
        if (!['design-default','pending'].includes(missingRule)) fail('SLOT_DEFAULT', n, '固定槽位需要缺值规则');
        n.dataBinding.slots = items.map(refOf); n.dataBinding.mapping = c.slotMapping; n.dataBinding.missing = missingRule;
        if (c.slotMapping?.kind === 'key') {
          const keys = c.slotMapping.keys;
          if (!Array.isArray(keys) || keys.length !== items.length || keys.some(x => !nonempty(x)) || new Set(keys).size !== keys.length || !nonempty(c.slotMapping.field)) fail('SLOT_MAPPING', n, '键映射需要字段和逐槽唯一键');
          else { try { parseDataPath(c.slotMapping.field); } catch(e) { fail('SLOT_MAPPING', n, e.message); } }
        }
      }
      inv.bindings.push({ node: refOf(n), type: 'data', ...n.dataBinding });
    }
    contexts.set(n.id, context);
    if (p.template && !(n.role === 'item' && parent?.dataBinding?.kind === 'list')) fail('TEMPLATE_OWNER', n, 'template 只能标在可变列表直属 item');
    if (n.role === 'item' && parent?.role !== 'list') fail('ITEM_OWNER', n, 'item 必须属于明确 list');
    n.bindings = {};
    for (const kind of ['show','field','state']) {
      if (!p[kind]) continue;
      const b = { path: path(p[kind],context), raw: p[kind], source: 'figma:name' };
      if (kind === 'show') b.policy = 'visibility-gate-only';
      if (kind === 'field') {
        const implied = n.type === 'TEXT' ? 'text' : n.role === 'img' ? 'image' : ['btn','hot'].includes(n.role) && (p.link || c.action?.type === 'open-link') ? 'link' : undefined;
        b.target = merge(implied,c.fieldTarget,n,'字段去向');
        if (!['text','image','link','component-input'].includes(b.target)) fail('FIELD_TARGET', n, 'field 缺明确的文字/图片/链接/组件输入去向');
        if (b.target === 'component-input' && (n.role !== 'dyn' || !nonempty(c.functionContract))) fail('FUNCTION_CONTRACT', n, '组件输入需要 dyn 与既有功能合同');
      }
      if (kind === 'state') {
        const m = c.state;
        if (!object(m) || !nonempty(m.property) || !object(m.values) || !Object.keys(m.values).length) fail('STATE_MAPPING', n, 'state 缺属性与值映射');
        else {
          const choices = stateOptions(n,m.property);
          if (!choices.length || Object.values(m.values).some(v => !choices.includes(v))) fail('STATE_DESIGN', n, '映射引用了未画出的状态');
          if (['lang','language','open'].includes(m.property) || ['dropmenu','modal','switch'].includes(n.role)) fail('STATE_CONTROL', n, '数据 state 不能绕过语言、弹层或轮播控制');
          b.mapping = m;
        }
      }
      n.bindings[kind] = b; inv.bindings.push({ node: refOf(n), type: kind, ...b });
    }
    if (n.part === 'foreground') {
      const display = [...ancestors(n),n].reverse().find(a => ['sec','fix','modal'].includes(a.role));
      if (!display || !['sec','fix'].includes(display.role)) fail('FOREGROUND_SCOPE', n, '前景缺明确 sec/fix 显示范围');
      else n.displayScope = refOf(display);
    }
  }
}

export function validateOnePageData(inv, data, { state = 'success' } = {}) {
  const byId = new Map(allNodesOf(inv).map((n) => [n.id, n]));
  const issues = [], fail = (n,message) => issues.push(diagnostic('DATA_VALUE',n,message, nodeSectionNumber(n, byId)));
  if (!['success','missing','failure'].includes(state)) return { ok: false, issues: [diagnostic('DATA_STATE',null,'未知数据状态')] };
  if (state !== 'success') return { ok: true, issues, useDesignDefaults: true, empty: false };
  for (const n of allNodesOf(inv).filter(product)) {
    const d = n.dataBinding;
    if (d?.path) for (const value of valuesAtPath(data,d.path)) {
      if (d.kind === 'object' && !object(value)) fail(n,'object 字段必须是对象');
      if (['list','slots'].includes(d.kind) && !Array.isArray(value)) fail(n,`${d.kind} 字段必须是数组`);
      if (d.kind === 'slots' && Array.isArray(value)) {
        if (value.length > d.slots.length) fail(n,'数据超过固定槽位，不能截断');
        if (d.mapping?.kind === 'key') {
          let keys = [];
          try { keys = value.map(x => valuesAtPath(x,parseDataPath(d.mapping.field).tokens)[0]); } catch { fail(n,'键映射路径无效'); }
          if (keys.some(k => !d.mapping.keys.includes(k)) || new Set(keys).size !== keys.length) fail(n,'槽位数据有未知或重复键');
        }
      }
    }
    for (const [kind,b] of Object.entries(n.bindings || {})) {
      if (!b.path) continue;
      for (const value of valuesAtPath(data,b.path)) {
        // R293 局部缺值：缺失/空值沿该字段已有默认，有值仍校验真实类型
        if (kind === 'show') {
          if (value == null) continue;
          if (typeof value !== 'boolean') fail(n,'show 字段必须是布尔值');
          continue;
        }
        if (kind === 'field') {
          if (value === undefined || value === null || value === '') continue;
          if (b.target === 'text' && !['string','number'].includes(typeof value)) fail(n,'文字字段必须是文字或数字');
          if (['image','link'].includes(b.target) && typeof value !== 'string') fail(n,'图片/链接字段必须是字符串');
          continue;
        }
        if (kind === 'state') {
          if (value == null) continue;
          if (!Object.hasOwn(b.mapping?.values || {},String(value))) fail(n,'数据状态没有映射');
        }
      }
    }
  }
  return { ok: !issues.length, issues, useDesignDefaults: false };
}


function compileDesignContracts({ inv, nodes, descendants, fail }) {
  const canvasWidth = Number(inv.root?.box?.w || inv.page?.box?.w || inv.page?.pageBox?.w || 0);
  if (canvasWidth > 0) {
    for (const modal of nodes.filter((n) => runtimeProduct(n) && n.role === 'modal')) {
      let widest = null;
      for (const node of descendants(modal)) {
        if (!(node.role === 'bg' || (node.role === 'img' && node.part !== 'foreground'))) continue;
        const width = Number(node.box?.w);
        if (!Number.isFinite(width) || width <= canvasWidth) continue;
        const overflowPx = Number((width - canvasWidth).toFixed(2));
        node.wideModalBackdrop = {
          wide: true,
          modalId: modal.id,
          modalName: modal.name,
          nodeWidth: width,
          canvasWidth,
          overflowPx,
          layoutMode: 'viewport-cover-crop-x',
        };
        if (!widest || width > widest.nodeWidth) {
          widest = {
            nodeId: node.id,
            nodeName: node.name,
            nodeWidth: width,
            canvasWidth,
            overflowPx,
            layoutMode: 'viewport-cover-crop-x',
          };
        }
      }
      if (widest) modal.wideBackdrop = widest;
    }
  }
  const sets = inv.componentSets ?? inv.attachments?.componentSets ?? [];
  const disablePattern = /^disabl(?:e|ed)$/i;
  for (const set of sets) {
    const axes = new Map();
    const occurrence = (property, rawValue, variantId) => {
      const propertyName = variantPropertyName(property);
      const value = String(rawValue ?? '').trim();
      if (!propertyName || !disablePattern.test(value)) return;
      if (!axes.has(propertyName)) axes.set(propertyName, { spellings: new Set(), values: new Set(), variantIds: new Set() });
      const row = axes.get(propertyName);
      const lower = value.toLowerCase();
      row.spellings.add(lower);
      row.values.add(lower);
      if (variantId) row.variantIds.add(variantId);
    };
    const defs = set.componentPropertyDefinitions;
    if (defs && typeof defs === 'object') {
      for (const [key, definition] of Object.entries(defs)) {
        if (definition?.type !== 'VARIANT' || !Array.isArray(definition.variantOptions)) continue;
        for (const option of definition.variantOptions) occurrence(key, option, null);
      }
    }
    for (const variant of set.variants ?? []) {
      const pairs = variantPropertyPairs(variant.name);
      if (Array.isArray(pairs) && pairs.length) {
        for (const pair of pairs) occurrence(pair.key, pair.value, variant.id);
      } else if (variant?.name && disablePattern.test(String(variant.name).trim())) {
        occurrence('state', variant.name, variant.id);
      }
      const props = variant.componentProperties;
      if (props && typeof props === 'object') {
        for (const [key, raw] of Object.entries(props)) occurrence(key, variantPropertyRaw(raw), variant.id);
      }
    }
    const properties = [...axes.keys()].sort();
    if (!properties.length) continue;
    for (const property of properties) {
      const row = axes.get(property);
      if (row.spellings.size > 1) {
        fail('TIME_STATE_VARIANT_DUPLICATE', null,
          `组件集 ${set.name ?? set.id} 的 ${property} 轴同时声明了多个 disable 写法：${[...row.spellings].sort().join('、')}`);
      }
    }
    const property = properties[0];
    const row = axes.get(property);
    const contract = {
      hasDisable: true,
      canonicalState: 'disable',
      property,
      values: [...row.values].sort(),
      disableVariantIds: [...row.variantIds],
    };
    set.timeStateVariants = contract;
    const variantIds = new Set(row.variantIds);
    for (const node of nodes) {
      if (variantIds.has(node.id) || (node.componentId && variantIds.has(node.componentId))) {
        node.timeStateVariants = contract;
      }
    }
  }
}

function mergeBindingFields(left, right) {
  const out = { ...left };
  for (const key of Object.keys(right)) {
    if (!Object.hasOwn(out, key)) { out[key] = right[key]; continue; }
    if (object(out[key]) && object(right[key])) {
      const nested = mergeBindingFields(out[key], right[key]);
      if (!nested) return null;
      out[key] = nested;
      continue;
    }
    if (!isDeepStrictEqual(out[key], right[key])) return null;
  }
  return out;
}

function compileRelations({ inv,nodes,ancestors,descendants,sectionNodes,sectionNumber,resolve,cfg,merge,fail,stateOptions }, config) {
  const relations = inv.relations.filter(r => ['instance-uses-variant','component-set-has-variant'].includes(r.kind));
  const add = (n,t,kind,source) => { if(t) relations.push({ from:refOf(n),to:refOf(t),kind,source,status:'determined' }); };
  const devTodo = [];
  const implicitClickCandidates = [];
  for (const n of nodes.filter((node) => runtimeProduct(node)
    || product(node) && ['btn','hot'].includes(node.role) && (node.params?.link || node.params?.sec || cfg(node).action))) {
    const p = n.params || {}, c = cfg(n), candidates = [];
    const currentModal = [...ancestors(n)].reverse().find(a => a.role === 'modal');
    if (p.back) {
      if (!currentModal) fail('BACK_OUTSIDE_MODAL', n, '@back 只能写在弹窗内部按钮上');
      else candidates.push({ type:'back-modal', target:p.back });
    }
    if (p.link) {
      const declared = declaredOpenLink(config, p.link);
      if (declared.error) fail(declared.error, n, declared.message);
      else candidates.push(declared.action);
    }
    if (p.sec) candidates.push(p.sec === 'next' ? { type:'next-section' } : { type:'go-section',section:Number(p.sec) });
    if (p.go) {
      if (/^modal[/]/.test(p.go)) candidates.push({ type:'open-modal',target:p.go });
      else {
        const action = own(config.actions, p.go);
        if (object(action) && action.type === 'open-link') fail('ACTION_LINK_SOURCE', n, '外链请用 @link 或 bindings 动作');
        else candidates.push(action);
      }
    }
    if (p.action) {
      const action = own(config.actions, p.action);
      if (object(action) && action.type === 'open-link') fail('ACTION_LINK_SOURCE', n, '外链请用 @link 或 bindings 动作');
      else candidates.push(action);
    }
    if (c.action) candidates.push(c.action);
    if (candidates.some(x => !object(x))) fail('ACTION_CONFIG',n,'动作配置键不存在或不是动作对象');
    const actions = candidates.filter(object), a = actions[0];
    if (actions.some(x => !isDeepStrictEqual(x,a))) fail('ACTION_CONFLICT',n,'多个动作来源冲突');
    n.action = null;
    if (a) {
      if (!['btn','hot'].includes(n.role)) fail('ACTION_ROLE',n,'动作只允许 btn/hot');
      if (!ACTION_TYPES.includes(a.type)) fail('ACTION_TYPE',n,'不支持的动作类型');
      const actionKeys = {
        'open-link':['key','url'], 'go-section':['section'], 'next-section':[],
        'copy-text':['value'], 'set-state':['target','targets','property','value'],
        'toggle-state':['target','targets','property'],
        'play-video':['key'], 'menu-select':['value'],
      };
      const allowed = ['type',...(actionKeys[a.type] || ['target','targets',...(a.type === 'open-modal' ? ['langTargets'] : [])])];
      if (a.langTargets != null && a.type !== 'open-modal') fail('ACTION_LANG_TARGETS',n,'langTargets 只允许 open-modal');
      if (a.type === 'open-modal' && a.langTargets != null
        && (!object(a.langTargets) || !Object.keys(a.langTargets).length
          || Object.keys(a.langTargets).some((lang) => !LANG_CODE_SET.has(lang)))) fail('ACTION_LANG_TARGETS',n,'langTargets 必须是非空语言映射且语言码合法');
      for (const k of Object.keys(a)) if (!allowed.includes(k)) fail('ACTION_PARAMETER',n,`动作不支持参数 ${k}`);
      const out = { ...a, source: p.back ? 'figma:name:@back' : p.link ? 'figma:name:@link' : p.action ? `config.actions:${p.action}` : p.go ? 'figma:name:@go' : c.action ? 'config.bindings:action' : 'figma:name' };
      // 预约确认才门控模拟输入。同层「详细规则」也是 open-modal，不能被空输入拦住（issue #231 决办 B）。
      if (a.type === 'open-modal' && /预约确认|預約確認/.test(String(n.name || n.label || ''))) out.validateInputs = true;
      if (a.type === 'go-section') {
        const targets = sectionNodes.filter(x => sectionNumber(x) === a.section);
        if (targets.length !== 1) fail('SECTION_TARGET',n,'分屏目标不存在/不唯一');
        else { out.target = refOf(targets[0]); add(n,targets[0],'section-trigger',out.source); }
      }
      if (a.type === 'next-section') out.navigation = { order:sectionNodes.slice().sort((x,y) => sectionNumber(x)-sectionNumber(y)).map(refOf),visibleOnly:true,last:'home' };
      if (a.type === 'open-link' && a.url !== null) {
        try { if (!['http:','https:'].includes(new URL(a.url).protocol)) throw new Error(); } catch { fail('LINK_URL',n,'open-link 需要 http(s) URL 或显式 null'); }
      }
      if (a.type === 'copy-text' && typeof a.value !== 'string') fail('ACTION_VALUE',n,'copy-text 缺文字值');
      if (a.type === 'menu-select' && a.value != null && !nonempty(a.value)) fail('ACTION_VALUE',n,'menu-select value 必须是非空字符串或省略');
      // 弹窗内播放视频（issue #236 决办）：视频地址走集中配置 config.videos，
      // 动作只引用键；缺配置或值非法即阻断，不允许渲染层兜底硬编地址。
      if (a.type === 'play-video') {
        if (!nonempty(a.key)) fail('ACTION_VALUE', n, 'play-video 缺视频配置键 key');
        else {
          const video = own(config.videos, a.key);
          if (!object(video) || !Object.hasOwn(video, 'url')) fail('VIDEO_CONFIG', n, `缺视频配置 ${a.key}`);
          else if (video.url !== null && !(typeof video.url === 'string' && httpUrl(video.url))) {
            fail('VIDEO_URL', n, 'play-video 需要 http(s) URL 或显式 null（缺值占位）');
          }
        }
      }
      if (['open-modal','close-modal','back-modal','set-state','toggle-state','next-page','previous-page','show-target','hide-target'].includes(a.type)) {
        if (a.targets && a.target) fail('ACTION_TARGETS',n,'target 与 targets 不得同时声明');
        const refs = a.targets ?? [a.target ?? p.for ?? c.for];
        if (!Array.isArray(refs) || !refs.length || new Set(refs).size !== refs.length) fail('ACTION_TARGETS',n,'targets 必须是非空、无重复引用数组');
        else {
          const roles = ['open-modal','close-modal','back-modal'].includes(a.type) ? ['modal'] : ['next-page','previous-page'].includes(a.type) ? ['switch'] : null;
          out.targets = refs.map(r => resolve(r,n,roles)).filter(Boolean).map(t => {
            if (a.type === 'back-modal') {
              if (!currentModal) { fail('BACK_OUTSIDE_MODAL', n, '@back 只能写在弹窗内部按钮上'); return refOf(t); }
              if (t.id === currentModal.id) { fail('BACK_SELF_MODAL', n, '@back 不能指向当前所在弹窗自身'); return refOf(t); }
              out.fromModal = refOf(currentModal);
              out.source = 'figma:name:@back';
              add(n, t, 'modal-back', out.source);
              return refOf(t);
            }
            if (['show-target','hide-target'].includes(a.type) && ['modal','dropmenu','switch','sec'].includes(t.role)) fail('ACTION_CONTROL',n,'显隐动作不能绕过弹层、菜单、分页或切屏控制');
            if (['next-page','previous-page'].includes(a.type) && !cfg(t).pagination) fail('PAGINATION',n,'翻页目标未声明分页合同');
            if (a.type === 'set-state' && (!stateOptions(t,a.property).includes(a.value) || ['lang','language','open'].includes(a.property) || ['switch','modal','dropmenu'].includes(t.role))) fail('ACTION_STATE',n,'动作须引用已画出且不绕过语言/开合/分页控制的状态');
            if (a.type === 'toggle-state' && (!stateOptions(t,a.property).length || ['lang','language','open'].includes(a.property) || ['switch','modal','dropmenu'].includes(t.role))) fail('ACTION_STATE',n,'动作须引用已画出且不绕过语言/开合/分页控制的状态');
            if (a.type === 'toggle-state' && Object.hasOwn(a, 'value')) fail('ACTION_PARAMETER',n,'toggle-state 不带 value；要固定目标值请用 set-state');
            add(n,t,'action-target',out.source); return refOf(t);
          });
          delete out.target;
          // open-modal 允许附 langTargets：按页面语言分流到 targets 里的不同弹层
          // （一个按钮打开「当前语言的预约弹窗」）。语言键未命中即该语言无动作
          // （用户决定 cn 不弹预约）。langTargets 的值必须解析为 targets 之一。
          if (a.type === 'open-modal' && a.langTargets != null) {
            const resolved = {};
            for (const [lang, reference] of Object.entries(a.langTargets)) {
              if (!nonempty(reference)) { fail('ACTION_LANG_TARGETS', n, 'langTargets 目标引用必须是非空字符串'); continue; }
              const target = resolve(reference, n, ['modal']);
              if (!target) continue; // resolve 已诊断 TARGET
              if (!out.targets.some((item) => item.id === target.id && item.scope === target.scope)) {
                fail('ACTION_LANG_TARGETS', n, 'langTargets 必须引用 targets 内的弹层：' + reference);
                continue;
              }
              // 注：TARGET 与 ACTION_LANG_TARGETS 都属动作阻断，语言分流缺目标的语义错误用后者
              resolved[lang] = refOf(target);
            }
            if (!Object.keys(resolved).length) fail('ACTION_LANG_TARGETS', n, 'langTargets 没有可用目标');
            else out.langTargets = resolved;
          }
        }
      }
      if (p.for || c.for) {
        const t = resolve(merge(p.for,c.for,n,'for'),n);
        const ids = [...(out.targets || []),...(out.target?.id ? [out.target] : [])].map(x => x.id);
        if (t && !ids.includes(t.id)) fail('ACTION_TARGET_CONFLICT',n,'for 与动作目标不一致或动作不使用目标');
      }
      n.action = out;
    }
    const nestedInButton = ancestors(n).some((item) => product(item) && ['btn', 'hot'].includes(item.role));
    if (n.action?.type === 'open-link' && n.action.url === null && !nestedInButton) {
      const sec = [...ancestors(n), n].reverse().find((item) => item.role === 'sec');
      const number = sectionNumber(sec);
      devTodo.push({
        kind: 'link-url-pending',
        node: refOf(n),
        key: n.action.key ?? p.link ?? null,
        section: Number.isSafeInteger(number) ? number : null,
        source: n.action.source === 'config.bindings:action' ? 'config.bindings:action' : 'figma:name:@link',
      });
    }
    if (['btn','hot'].includes(n.role)) implicitClickCandidates.push(n);
    if (n.bindings?.field?.target === 'link' && n.action?.type !== 'open-link') fail('FIELD_ACTION',n,'链接字段须有明确 open-link 动作');
    const role = n.part === 'pager' ? 'pager' : n.part === 'empty' ? 'empty' : ['tab','ind'].includes(n.role) ? n.role : null;
    if (role) {
      if (role === 'ind' && c.indicator !== undefined) {
        if (!['static','interactive'].includes(c.indicator)) fail('INDICATOR_MODE',n,'指示条模式必须是 static 或 interactive');
        else n.indicatorMode = c.indicator;
      }
      const allowed = role === 'empty' ? ['list','switch'] : ['switch'];
      const structural = ancestors(n).reverse().find(x => product(x) && allowed.includes(x.role));
      const reference = merge(p.for,c.for,n,'for');
      const target = reference ? resolve(reference,n,allowed) : structural;
      if (!target) fail('RELATION_MISSING',n,`${role} 缺唯一目标`);
      else {
        if (structural && structural.id !== target.id) fail('RELATION_CONFLICT',n,'显式目标与结构目标矛盾');
        if (['pager','ind'].includes(role) && !cfg(target).pagination) fail('PAGINATION',n,'页码/指示必须绑定明确分页 switch');
        add(n,target,role,reference ? 'name-or-config:for' : 'figma:ancestor');
        if (role === 'pager') {
          n.pagerPolicy = { digits:2,zero:'hidden',one:'01/01',total:'page-count' };
          if (n.type !== 'TEXT') for (const part of ['page-current','page-total']) {
            const matches = descendants(n).filter(x => product(x) && x.part === part);
            if (matches.length !== 1 || matches[0].type !== 'TEXT') fail('PAGER_VALUES',n,`组合页码需要唯一 TEXT @part=${part}`);
          }
        }
        if (role === 'empty') n.emptyPolicy = { visibleOn:'successful-zero-items',failureIsEmpty:false };
      }
    } else if ((p.for || c.for) && !n.action) fail('FOR_PURPOSE',n,'for 缺明确关联用途');
    if (['page-current','page-total'].includes(n.part) && !ancestors(n).some(a => a.part === 'pager')) fail('PAGER_OWNER',n,'页码值缺 pager 外层');
    if (c.pagination !== undefined) {
      const paging = c.pagination;
      if (n.role !== 'switch' || !object(paging) || !['cards','panels'].includes(paging.kind)) fail('PAGINATION',n,'分页合同须属于 switch，kind 为 cards/panels');
      else if (paging.kind === 'cards') {
        const list = resolve(paging.list,n,['list']);
        const perPage = parsePerPage(paging.perPage);
        if (!list?.ancestorIds?.includes(n.id) || perPage == null) fail('PAGINATION',n,'卡片分页需要内部 list 与正整数 perPage 或 {pc,mobile}');
        else n.pagination = { ...paging, perPage, list:refOf(list) };
      } else {
        const usedVariant = relations.find(r => r.kind === 'instance-uses-variant' && r.from?.id === n.id)?.to?.id;
        const setId = usedVariant && relations.find(r => r.kind === 'component-set-has-variant' && r.to?.id === usedVariant)?.from?.id;
        const variantIds = new Set(setId ? relations.filter(r => r.kind === 'component-set-has-variant' && r.from?.id === setId).map(r => r.to?.id) : []);
        const byId = new Map(nodes.map(x => [x.id, x]));
        const panels = Array.isArray(paging.panels) ? paging.panels.map(r => {
          if (typeof r === 'string' && r.startsWith('node:') && variantIds.has(r.slice(5))) return byId.get(r.slice(5)) ?? null;
          return resolve(r, n);
        }) : [];
        if (!panels.length || panels.some(x => !x || (!x.ancestorIds?.includes(n.id) && !variantIds.has(x.id))) || new Set(panels.map(x => x?.id)).size !== panels.length) fail('PAGINATION',n,'独立页面分页需要明确无重复的内部面板');
        else n.pagination = { kind:'panels',panels:panels.map(refOf) };
      }
    }
  }
  // 唯一来源判定：btn/hot 的隐含点击语义在此打标（n.implicitClick）。
  // 打标由结构与文字判定（tab 项 / 语言行），不因行上后来绑定了动作而消失——
  // 否则人在按钮卡上答 open-link 后，同组件各语言行的键会坍缩成一个共享 key。
  // 已标行不再需要 ACTION_MISSING：语义已由标记或动作表达，双重计数没意义。
  // 下游 B2 按钮卡与统计都只读这个标记，不得在别处重复发明判定规则。
  // 必须在主循环之后跑：tab/ → switch/ 的关系在各节点迭代的动作判定之后才闭合。
  const openedModal = (modal) => nodes.some((opener) => runtimeProduct(opener) && ['btn', 'hot'].includes(opener.role)
    && opener.action?.type === 'open-modal' && (opener.action.targets || []).some((target) => target.id === modal.id));
  const menuDynRefs = (owner) => {
    const refs = [];
    const seen = new Set();
    const addRef = (item) => {
      if (!item || item.role !== 'dyn') return;
      const key = (item.scope ?? 'page') + '\0' + item.id;
      if (seen.has(key)) return;
      seen.add(key);
      refs.push(refOf(item));
    };
    for (const item of nodes) {
      if (runtimeProduct(item) && item.role === 'dyn' && item.scope === owner.scope
        && item.ancestorIds?.includes(owner.id)) addRef(item);
    }
    const relation = (inv.relations || []).find((row) => row.kind === 'instance-uses-variant'
      && row.from?.id === owner.id && (row.from.scope ?? 'page') === (owner.scope ?? 'page'));
    const set = inv.attachments?.componentSets?.find((item) => item.id === relation?.to?.componentSetId);
    for (const variant of set?.variants ?? []) {
      for (const item of variant.nodes ?? []) if (item.role === 'dyn') addRef(item);
    }
    return refs;
  };
  for (const n of implicitClickCandidates) {
    const chain = [...ancestors(n)].reverse(); // 由近到远
    if (chain.some((item) => product(item) && ['btn', 'hot'].includes(item.role))) continue;
    // Figma 上的显式动作（@link / @go / @action 名字标记）是设计师已经给出的答案，
    // 不需要隐式推断，不再打标——否则打标投影会生成 url:null 的语言合同把显式地址盖掉。
    // Figma 上的显式动作是设计师已经给出的答案，不需要隐式推断，不再打标——否则打标投影
    // 会生成 url:null 的语言合同把显式地址/动作盖掉。显式来源有两类：figma: 命名直译
    //（@link/@go）与 config.actions:<name>（@action 引用用户自己写的动作配置）。
    // 唯一例外：config.bindings:action 且恰好是 url 为 null 的 open-link——这是答卡回写
    // 形状（人工指定 locale 的节点绑定），不是设计事实，仍要打标，否则答卡后标记消失、键坍缩。
    const hasFigmaExplicitAction = typeof n.action?.source === 'string'
      && (n.action.source.startsWith('figma:') || n.action.source.startsWith('config.actions:'));
    const tabAncestor = chain.find((a) => a?.role === 'tab' && product(a));
    const tabLink = tabAncestor && relations.find((r) => r.kind === 'tab' && r.status === 'determined' && r.from?.id === tabAncestor.id && r.from?.scope === tabAncestor.scope);
    if (tabLink && !hasFigmaExplicitAction) n.implicitClick = { kind: 'tab-item', tab: refOf(tabAncestor), switch: tabLink.to };
    else if (!hasFigmaExplicitAction) {
      const dropmenuAncestor = chain.find((a) => a?.role === 'dropmenu' && product(a));
      const modalAncestor = chain.find((a) => a?.role === 'modal' && product(a) && openedModal(a));
      const host = dropmenuAncestor || modalAncestor;
      if (host) {
        const candidates = [n.label];
        if (n.text?.characters) candidates.push(n.text.characters);
        for (const child of descendants(n)) if (child.type === 'TEXT' && child.text?.characters) candidates.push(child.text.characters);
        const locales = [...new Set(candidates.map((text) => localeOfSelfName(text)).filter(Boolean))];
        if (locales.length === 1) n.implicitClick = dropmenuAncestor
          ? { kind: 'lang-option', dropmenu: refOf(dropmenuAncestor), locale: locales[0] }
          : { kind: 'lang-option', modal: refOf(modalAncestor), locale: locales[0] };
        else if (dropmenuAncestor && !hasFigmaExplicitAction) {
          // A9-4：不在封闭自称表里的 dropmenu 行是普通值选项（menu-select）：
          // 点选后回 off，同一菜单有 dyn/ 时把可见文案换成卡片填写的显示值，
          // 没有 dyn/ 只收起菜单。显示值不从行文字推断，留待 B2 卡确认。
          n.implicitClick = { kind: 'menu-select', dropmenu: refOf(dropmenuAncestor), dyn: menuDynRefs(dropmenuAncestor) };
        }
      }
    }
    if (!n.implicitClick && !n.action) {
      const modalAncestor = chain.find((a) => a?.role === 'modal' && product(a));
      const ownName = `${n.name ?? ''} ${n.label ?? ''}`;
      if (modalAncestor && nameListHit(ownName, CLOSE_TERMS)) {
        n.action = { type: 'close-modal', targets: [refOf(modalAncestor)], source: 'inferred:name-list' };
        add(n, modalAncestor, 'action-target', n.action.source);
      } else {
        const blob = [ownName, ...chain.filter((item) => ['list', 'grp'].includes(item.role)).map((item) => `${item.name ?? ''} ${item.label ?? ''}`)].join('\n');
        if (nameListHit(blob, SOCIAL_TERMS)) {
          const key = socialLinkKey(n.componentId || n.id);
          n.action = { type: 'open-link', key, url: null, source: 'inferred:name-list' };
          devTodo.push({ kind: 'link-url-pending', node: refOf(n), key, section: null, source: 'inferred:name-list' });
        } else fail('ACTION_MISSING', n, '点击入口缺明确动作');
      }
    }
  }
  // switch 状态变体里画的空态：组件集内含 @part=empty 的变体就是空态变体，
  // 与画在列表旁同等，关联到使用该组件集的页面 switch 实例（变体名不作认定依据）。
  // 这些空态节点 scope 是 component-set:*，不在页面上，主循环只看 runtimeProduct，
  // 所以关系必须在主循环之后按组件集补建；不在这里建，下游永远看不到它。
  const EMPTY_VARIANT_WORDS = new Set(['空状态','空态','empty']);
  // 变体值逐轴匹配：多轴写法「Property 1=empty,Property 2=cn」按每个轴的值精确比对封闭词表，
  // 不能只看最后一个「=」（那会把 empty 轴漏掉）；componentProperties 有值时同样按值检查。
  const variantValue = (variant) => {
    const values = variantPropertyPairs(variant?.name).map((pair) => pair.value.trim());
    if (!values.length && variant?.name) values.push(String(variant.name).trim());
    for (const [key, raw] of Object.entries(variant?.componentProperties ?? {})) {
      const value = String(variantPropertyRaw(raw) ?? '').trim();
      if (value && !values.includes(value)) values.push(value);
    }
    return values;
  };
  for (const set of inv.attachments?.componentSets ?? []) {
    const usedBy = nodes.filter((node) => runtimeProduct(node) && node.role === 'switch'
      && relations.some((row) => row.kind === 'instance-uses-variant' && row.from?.id === node.id
        && row.to?.componentSetId === set.id));
    // 只对真正被页面 switch 实例使用的组件集做空态校验与关系建立：
    // 普通 img/btn 组件集有 empty 命名的变体是无关装饰，不得因此阻断页面。
    if (!usedBy.length) continue;
    const marked = (set.variants ?? []).map((variant) => ({
      variant,
      empties: (variant.nodes ?? []).filter((node) => node.part === 'empty'),
    })).filter((row) => row.empties.length);
    // 歧义只禁止建立 empty 关系，不跳过后续 unmarked 点名：词表命中未标变体依然逐个报告。
    if (marked.length > 1) {
      fail('EMPTY_VARIANT_AMBIGUOUS', null,
        `${set.id}（${set.name ?? ''}）有 ${marked.length} 个变体含 @part=empty（${marked.map((row) => row.variant.id).join('、')}），无法确定唯一空态变体`);
    }
    if (marked.length === 1) {
      const [{ variant, empties }] = marked;
      for (const emptyNode of empties) {
        emptyNode.emptyPolicy = { visibleOn:'successful-zero-items',failureIsEmpty:false };
        for (const instance of usedBy) {
          relations.push({
            from: { id: emptyNode.id, scope: emptyNode.scope },
            to: { id: instance.id, scope: instance.scope },
            kind: 'empty',
            source: 'component-set:variant',
            evidence: { componentSetId: set.id, variantId: variant.id },
            status: 'determined',
          });
        }
      }
    }
    // 封闭词表只用于防漏报错：变体值精确等于 空状态/空态/empty 却没有标 @part=empty 时点名，不猜。
    // 即使已有唯一正确空态变体，其余词表命中却未标记的变体仍要报（开发者漏标的信号），歧义分支同理。
    for (const unmarked of (set.variants ?? []).filter((row) => variantValue(row).some((value) => EMPTY_VARIANT_WORDS.has(value))
      && !marked.some((entry) => entry.variant.id === row.id))) {
      fail('EMPTY_VARIANT_UNMARKED', null,
        `${set.id}（${set.name ?? ''}）的变体 ${unmarked.id}（${unmarked.name ?? ''}）名称落在空态词表但内部没有 @part=empty，请在变体内标记或改名`);
    }
  }
  // img/ 组件集 lang 轴变体的语言标注（2026-12-13 用户口径修正）：img/ 命名本身就是
  // 切图标记，合法 lang 变体根由清单带上 langs 与切图计划，不依赖 exportSettings——
  // 有没有 exportSettings 都不是条件。页实例（runtimeProduct 且 componentId 指向合法
  // lang 变体）继承所选变体的语言，E 的外语图替换靠这两条命中兄弟变体；缺标注时 E
  // 连替换循环都进不去，外语页悄悄沿用中文图且不报缺失（slogan 实测案例）。
  {
    const setsById = new Map();
    for (const set of inv.attachments?.componentSets ?? []) {
      const prefix = String(set.name || '').split('@')[0].split('/')[0];
      if (prefix !== 'img') continue;
      if (!hasLangVariantAxis({ ...set, variants: (set.variants ?? []).map((v) => ({ ...v, type: v.type ?? 'COMPONENT' })) })) continue;
      setsById.set(set.id, set);
    }
    if (setsById.size) {
      const variantLang = new Map();
      const variantSet = new Map();
      for (const set of setsById.values()) {
        for (const variant of set.variants ?? []) {
          const lang = langValueOfVariant(variant);
          if (!LANG_CODE_SET.has(lang)) continue;
          variantLang.set(variant.id, lang);
          variantSet.set(variant.id, set.id);
        }
      }
      // 变体根本身标注 langs（清单里的 variant 节点本体与其 nodes 树在 compile 的 nodes
      // 里——scope 是 component-set:）。
      for (const n of nodes) {
        if (!n.scope || !String(n.scope).startsWith('component-set:')) continue;
        // scope 是 component-set:<setId>，setId 本身带冒号——必须整串比对，不能 split(':')。
        const setId = String(n.scope).slice('component-set:'.length);
        if (!setsById.has(setId)) continue;
        // 变体根：id 直接在 variantLang 里。
        const lang = variantLang.get(n.id);
        if (lang && n.status === 'determined' && n.role === 'img') {
          if (!n.langs) n.langs = [lang];
        }
      }
      // 页实例继承所选变体的语言：只标 runtimeProduct 实例，不动定义域。
      for (const n of nodes) {
        if (!runtimeProduct(n)) continue;
        if (n.type !== 'INSTANCE' || !n.componentId) continue;
        const lang = variantLang.get(n.componentId);
        if (!lang) continue;
        if (n.langs?.length) continue; // 人写 @lang 优先，不覆盖
        n.langs = [lang];
        // 组件集替换键：img+lang 组件集实例即使没有 [replaceable] 标记也按整集可替换——
        // lang 轴本身就是换图契约（spec consumer-assumptions 第 8 条）。assetKey 缺省用
        // 集合级合成键，保持与 [replaceable] 路径同一形状。
        if (!n.assetKey) n.assetKey = 'img-lang-set:' + variantSet.get(n.componentId);
        n.replaceable = true;
      }
    }
  }
  inv.relations = relations;
  inv.devTodo = devTodo;
}

const NESTED_STANDARD = {
  'section-fade': ['section-title', 'content-left', 'cards-center', 'foreground-crystal', 'carousel-track', 'menu-fade'],
  'first-screen': ['foreground-crystal', 'content-left', 'cards-center', 'carousel-track', 'menu-fade'],
  'carousel-track': ['content-left', 'cards-center'],
};

function nestedStandardAllowed(outers, childRule) {
  return outers.every((parent) => (NESTED_STANDARD[parent.motion.rule] || []).includes(childRule));
}

function compileMotion({ nodes,ancestors,children,section,sectionNumber,resolve,cfg,merge,fail },config) {
  for (const n of nodes.filter(runtimeProduct)) {
    const c = cfg(n), key = merge(n.params?.motion,c.motion,n,'motion');
    if (c.motionRequired && !key) fail('MOTION_MISSING',n,'应有动效却未明确选择');
    if (!key) continue;
    const m = own(config.motions,key), rule = own(MOTIONS,m?.rule);
    if (!object(m) || !rule) { fail('MOTION_RULE',n,`未知动效配置/规则 ${key}`); continue; }
    for (const k of Object.keys(m)) if (!['rule','unit','trigger','source','composition','device','count','batches','direction'].includes(k)) fail('MOTION_PARAMETER',n,`不能自定义动效参数 ${k}`);
    if (!rule.roles.includes(n.role) || !rule.units.includes(m.unit) || !rule.triggers.includes(m.trigger) || !nonempty(m.source)) fail('MOTION_CONTRACT',n,'动效对象/作用单元/触发或已定来源不完整');
    if (m.rule === 'section-title' && sectionNumber(section(n)) === 1) fail('MOTION_FIRST_SCREEN',n,'首屏标题不能自动套普通分区标题');
    if (m.rule === 'first-screen' && sectionNumber(section(n)) !== 1) fail('MOTION_FIRST_SCREEN',n,'首屏组合只适用于明确的首屏');
    if (m.rule === 'foreground-crystal' && (n.part !== 'foreground' || !nonempty(m.direction))) fail('MOTION_DIRECTION',n,'前景动效须有明确前景身份与已定方向');
    if (m.rule === 'cards-center' && (!['pc','mobile'].includes(m.device) || ![1,2,3,4].includes(m.count))) fail('MOTION_LAYOUT',n,'中心展开仅支持已覆盖端与1～4项排布');
    if (m.unit === 'items' && !children(n).length) fail('MOTION_ITEMS',n,'逐项动效缺明确子项');
    if (m.unit === 'batches') {
      const refs = Array.isArray(m.batches) && m.batches.every(b => Array.isArray(b) && b.length) ? m.batches.flat() : [];
      const ids = refs.map(r => resolve(r,n)?.id), itemIds = children(n).map(x => x.id);
      if (!ids.length || new Set(ids).size !== ids.length || !isDeepStrictEqual(ids.slice().sort(),itemIds.slice().sort())) fail('MOTION_BATCHES',n,'分批需要完整且不重复的明确子项分组');
    }
    n.motion = { key,...m,standard:rule.standard,reducedMotion:'standard-9.1',hidden:'exclude',sourceType:'config:motions' };
  }
  for (const n of nodes.filter(n => n.motion)) {
    const outer = ancestors(n).filter(a => a.motion);
    if (outer.length && n.motion.composition !== 'nested-standard') fail('MOTION_OVERLAP',n,'父子动效重复作用，缺明确组合规则');
    if (outer.length && !nestedStandardAllowed(outer, n.motion.rule)) fail('MOTION_COMPOSITION',n,'当前标准未覆盖此父子动效组合');
  }
}
