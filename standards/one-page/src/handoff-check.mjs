import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { CAPABILITIES, CONTRACT_VERSION, CONFIG_KEYS } from '../../figma-naming/spec/onepage.mjs';
import { allNodesOf } from '../../figma-naming/tool/src/inventory.mjs';
import { acceptOnePagePack } from '../../figma-naming/tool/src/onepage/handoff.mjs';
import { canonicalJson, sha256Hex } from './canonical.mjs';
import { requiredEndsOf } from './design-sets.mjs';
import { computeScopeVersion } from './scope-record.mjs';
import { pairEnds } from './same-modules.mjs';
import { aggregateLinkTodos } from './b-collect.mjs';
import { c2NodeView, compiledC2Declarations } from './c2-contract.mjs';

import { deriveObligations, obligationCards, OBLIGATIONS_RULE, isTestUrl } from './obligations.mjs';

export const HANDOFF_SCHEMA = 'onepage-b-handoff/v1';
const LEGACY_HANDOFF_CAPABILITIES = Object.freeze([
  ...Object.values(CAPABILITIES), 'portable-fonts', 'visual-fingerprints', 'isolated-validation',
]);
export const HANDOFF_CAPABILITIES = Object.freeze([...LEGACY_HANDOFF_CAPABILITIES, OBLIGATIONS_RULE]);
export const HANDOFF_CONSUMER = Object.freeze({ schema: HANDOFF_SCHEMA, contract: CONTRACT_VERSION, capabilities: HANDOFF_CAPABILITIES });
export const STAGE_FILE = 'stage-record.json';
export const PACK_FILES = Object.freeze({
  config: 'production/config.json',
  obligations: 'production/obligations.json',
  pairing: 'production/pairing.json',
  translations: 'production/translations.json',
  dataContract: 'production/data-contract.json',
  assets: 'production/assets.json',
  guide: 'production/blackbox-guide.json',
  fonts: 'resources/fonts/index.json',
  samples: 'validation/data-samples.json',
  dataCheck: 'validation/data-check.json',
  sources: 'evidence/sources.json',
  todos: 'evidence/todos.json',
  localeGate: 'production/locale-gate.json',
});

export const byteDigest = (bytes) => createHash('sha256').update(bytes).digest('hex');
export const isDigest = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export const endFile = (end) => 'production/inventory-' + end + '.json';
export const safeRelative = (path) => typeof path === 'string' && path.split('/').every((part) =>
  /^[a-zA-Z0-9_.-]+$/.test(part) && part !== '.' && part !== '..');
const object = (value) => value && typeof value === 'object' && !Array.isArray(value);
const same = (left, right) => canonicalJson(left) === canonicalJson(right);
const nodeKey = (node) => JSON.stringify([node.scope, node.id]);
const fontSuffix = new Set(['ttf', 'otf', 'woff', 'woff2']);

function requireAt(condition, location, issue) {
  if (!condition) throw Object.assign(new Error(issue), { location });
}

function listFiles(root, prefix = '') {
  const paths = [];
  for (const name of readdirSync(join(root, prefix))) {
    const path = prefix ? prefix + '/' + name : name;
    requireAt(safeRelative(path), path, '不允许绝对路径、越界路径或特殊文件名');
    const stat = lstatSync(join(root, path));
    if (stat.isDirectory()) {
      requireAt(['production', 'resources', 'resources/fonts', 'validation', 'evidence'].includes(path), path, '未知目录');
      paths.push(...listFiles(root, path));
    } else {
      requireAt(stat.isFile(), path, '不是普通文件（不接受符号链接）');
      paths.push(path);
    }
  }
  return paths.sort();
}

function buttonArtwork(node, byParent, byId) {
  if (node.role !== 'btn' || node.designVisible === false || !isDigest(node.visualFingerprint)
    || node.ancestorIds?.some((id) => byId.get(id)?.exportPolicy)) return null;
  const branch = (owner) => [owner,...(byParent.get(nodeKey(owner)) ?? [])
    .filter((child) => child.designVisible !== false && child.visible !== false).flatMap(branch)];
  const nodes = branch(node);
  if (nodes.some((child) => ['img','copy','slot'].includes(child.role) || child.type === 'TEXT' || child.text?.characters?.trim())) return null;
  if (nodes.slice(1).some((child) => child.role && child.action)) return null;
  const drawn = (item) => item.box?.w > 0 && item.box?.h > 0 && item.opacity !== 0
    && [...(item.style?.fills ?? []),...(item.style?.strokes ?? [])].some((paint) =>
      paint.visible !== false && paint.opacity !== 0 && paint.color?.a !== 0);
  return nodes.some(drawn) ? { kind:'button-artwork' } : null;
}

export function assetPlan(inventories, { legacy = false } = {}) {
  return Object.entries(inventories).flatMap(([end, inventory]) => {
    const nodes = allNodesOf(inventory);
    const byId = new Map(nodes.map((node) => [node.id,node]));
    const byParent = Map.groupBy(nodes,(node) => nodeKey({id:node.parentId,scope:node.scope}));
    return nodes.flatMap((node) => {
      // 无名 IMAGE 填充形状（左阶段底图修复）：位图填充叶子由抽取期登记整框切图，
      // 状态是 unknown/art-fragment 不是 determined——切图登记本身就是要导出的决定，
      // 不能再用 determined 门槛把它们滤回去（无名 kv 同口径）。copy 例外：可改字不带切图。
      if (node.status !== 'determined') {
        if (!node.sliceExport || node.role === 'copy') return [];
        return [{end,scope:node.scope,nodeId:node.id,fileKey:inventory.fileKey,visualFingerprint:node.visualFingerprint,
          exportPolicy:null,sliceExport:node.sliceExport ?? null}];
      }
      const exportPolicy = node.exportPolicy ?? (!legacy && !node.sliceExport ? buttonArtwork(node,byParent,byId) : null);
      if (!exportPolicy && !node.sliceExport) return [];
      return [{end,scope:node.scope,nodeId:node.id,fileKey:inventory.fileKey,visualFingerprint:node.visualFingerprint,
        exportPolicy,sliceExport:node.sliceExport ?? null}];
    });
  });
}

// C1 exports both the regular B3 artwork and text nodes declared for image export.
// Keep this derived plan shared with C2's completeness check so each stage uses
// identical node identities, visual fingerprints, and text-exclusion policy.
export function hasVisibleHotStroke(style) {
  if (!((style?.strokeWeight ?? 0) > 0)) return false;
  const paintVisible = (paint) => {
    if (!paint || typeof paint !== 'object') return false;
    if (paint.visible === false) return false;
    if (paint.opacity !== undefined && !(paint.opacity > 0)) return false;
    if (Number.isFinite(paint.r) && Number.isFinite(paint.g) && Number.isFinite(paint.b)) {
      return (paint.a ?? 1) > 0;
    }
    if (paint.type === 'SOLID') return (paint.opacity ?? 1) * (paint.color?.a ?? 1) > 0;
    return true;
  };
  if (Array.isArray(style?.strokes) && style.strokes.length) {
    return style.strokes.some(paintVisible);
  }
  return paintVisible(style?.strokeColor);
}

export function c1AssetPlan(inventories, fonts, baseLanguage) {
  const views = Object.fromEntries(Object.entries(inventories).map(([end, inventory]) => [end, c2NodeView(inventory, baseLanguage)]));
  // 非 determined 的切图节点（无名 IMAGE 填充叶子/无名 kv）：c2NodeView.visible 只认
  // determined，用它的等价口径会全部滤掉。切图节点的可见性按自身可见性 + 语言链判定，
  // ref/invisible 链在抽取期已收口成 skipped 且不发 sliceExport，不在此重复。
  const sliceVisible = (view, node) => {
    if (!node || node.visible === false) return false;
    const seen = new Set();
    for (let current = node; current; current = view.byId.get(current.parentId)) {
      if (seen.has(current.id)) return false;
      seen.add(current.id);
      if (current.langs?.length && !current.langs.includes(baseLanguage)) return false;
    }
    return true;
  };
  const plans = assetPlan(inventories).filter(({ end, nodeId }) => {
    const view = views[end];
    const node = view?.byId.get(nodeId);
    if (!node) return false;
    if (node.status === 'determined') return view.visible(node);
    return sliceVisible(view, node);
  });
  const plansByNode = new Map(plans.map((item) => [item.end + ':' + item.nodeId, item]));
  // 冻结的 B3 未登记 A14 位图热区，仅在 C1 补齐，保留原包的资产校验口径。
  const unsupportedBlend = (item) => item?.blendMode && !['NORMAL', 'PASS_THROUGH'].includes(item.blendMode);
  for (const [end, inventory] of Object.entries(inventories)) {
    const view = views[end];
    const nodes = allNodesOf(inventory);
    const byParent = Map.groupBy(nodes, (node) => nodeKey({ id: node.parentId, scope: node.scope }));
    for (const node of nodes) {
      const key = end + ':' + node.id;
      if (plansByNode.has(key) || node.status !== 'determined' || node.role !== 'hot'
        || !view.visible(node) || !isDigest(node.visualFingerprint)
        || !['RECTANGLE', 'VECTOR', 'BOOLEAN_OPERATION', 'FRAME', 'ELLIPSE', 'POLYGON', 'STAR'].includes(node.type)
        || byParent.get(nodeKey(node))?.length
        || node.ancestorIds?.some((id) => view.byId.get(id)?.sliceExport || view.byId.get(id)?.exportPolicy)) continue;
      const fills = (node.style?.fills ?? []).filter((fill) => fill && fill.visible !== false);
      if (!fills.some((fill) => fill.type === 'IMAGE')
        || !fills.every((fill) => ['SOLID', 'GRADIENT_LINEAR', 'GRADIENT_RADIAL', 'IMAGE'].includes(fill.type))
        || fills.some(unsupportedBlend) || unsupportedBlend(node.style)
        || node.style?.effects?.some((effect) => effect && effect.visible !== false)) continue;
      if (hasVisibleHotStroke(node.style) && node.style?.strokeAlign !== 'INSIDE') continue;
      const plan = { end, scope: node.scope, nodeId: node.id, fileKey: inventory.fileKey,
        visualFingerprint: node.visualFingerprint, exportPolicy: { kind: 'hot-image' }, sliceExport: null };
      plans.push(plan);
      plansByNode.set(key, plan);
    }
  }
  const exportedTexts = new Map();
  for (const face of fonts?.exports ?? []) for (const target of face.nodes ?? []) {
    const view = views[target.end];
    const node = view?.byId.get(target.nodeId);
    if (!node || node.scope !== target.scope || !view.visible(node)) continue;
    const ref = target.end + ':' + target.scope + ':' + target.nodeId;
    const current = exportedTexts.get(ref) ?? { node, end: target.end, faces: new Set() };
    current.faces.add(face.key);
    exportedTexts.set(ref, current);
    // 页实例展平目标（I<inst>;<leaf>）：面板按组件集内原节点（leaf）渲染，同一份文字
    // 在组件集里也要有自己的导出计划，渲染时才能按节点找到切图（手机端赛程第 2 页标题）。
    const leaf = String(target.nodeId).includes(';') ? String(target.nodeId).split(';').at(-1) : null;
    const component = leaf && leaf !== target.nodeId ? view.byId.get(leaf) : null;
    if (component && String(component.scope ?? '').startsWith('component-set:')
      && component.text?.characters === node.text?.characters && view.visible(component)) {
      const cref = target.end + ':' + component.scope + ':' + component.id;
      if (!exportedTexts.has(cref)) exportedTexts.set(cref, { node: component, end: target.end, faces: new Set(), componentNode: true });
      exportedTexts.get(cref).faces.add(face.key);
    }
  }
  for (const { node, end, faces } of exportedTexts.values()) {
    const view = views[end];
    const owner = [...(node.ancestorIds ?? [])].reverse().map((id) => view.byId.get(id))
      .find((ancestor) => ancestor?.role === 'img' && plansByNode.has(end + ':' + ancestor.id));
    if (owner) {
      const ownerPlan = plansByNode.get(end + ':' + owner.id);
      const excluded = new Set(ownerPlan.exportPolicy?.excludeTextIds ?? []);
      excluded.add(node.id);
      ownerPlan.exportPolicy = { ...(ownerPlan.exportPolicy ?? {}), excludeTextIds: [...excluded].sort() };
    }
    plans.push({ end, scope: node.scope, nodeId: node.id, fileKey: inventories[end]?.fileKey,
      visualFingerprint: node.visualFingerprint, exportPolicy: { kind: 'font-text-image' },
      fontExportText: { alt: node.text?.characters ?? '', faces: [...faces].sort() } });
  }
  return plans;
}

export function blackboxGuide(version, ends, legacy = false) {
  return {
    scopeVersion: version,
    inventories: ends.map(endFile),
    production: [PACK_FILES.config, ...(!legacy ? [PACK_FILES.obligations] : []), PACK_FILES.pairing, PACK_FILES.translations, PACK_FILES.dataContract, PACK_FILES.assets, PACK_FILES.fonts],
    validation: { testData: true, usage: 'qa-only', neverShip: true, files: [PACK_FILES.samples, PACK_FILES.dataCheck] },
  };
}

function verifyFontFiles(config, index, payloads, languages, nodesByEnd) {
  const path = PACK_FILES.fonts;
  const referenced = new Set();
  requireAt(Array.isArray(index?.faces) && object(index?.resources), path, '字体索引缺失');
  const mappings = Object.create(null);
  const substitutions = Object.create(null);
  const fallbackRefs = new Set();
  for (const face of index.faces) {
    requireAt(typeof face.key === 'string' && !Object.hasOwn(mappings, face.key) && same(Object.keys(face.langs ?? {}).sort(), [...languages].sort()), path, '字重或语言映射重复/缺失');
    mappings[face.key] = Object.create(null);
    for (const loc of face.locations) requireAt(nodesByEnd[loc.end]?.has(loc.nodeId), path, '字体引用的使用位置不存在');
    for (const [lang, info] of Object.entries(face.langs)) {
      const resource = Object.hasOwn(index.resources, info.resource) && index.resources[info.resource];
      requireAt(resource && info.digest === resource.sha256, path, '字体映射指向缺失或不一致的字节');
      mappings[face.key][lang] = info.resource;
      referenced.add(info.resource);
    }
    if (face.substitution) {
      requireAt(object(face.substitution) && typeof face.substitution.reason === 'string' && face.substitution.reason.trim()
        && Array.isArray(face.substitution.fallbacks) && face.substitution.fallbacks.length > 0, path, '字体补位链形状无效');
      substitutions[face.key] = { reason: face.substitution.reason, fallbacks: [] };
      for (const fallback of face.substitution.fallbacks) {
        const resource = index.resources[fallback.resource];
        requireAt(resource && fallback.digest === resource.sha256, path, '补位链引用缺失或摘要不一致');
        substitutions[face.key].fallbacks.push(fallback.resource);
        fallbackRefs.add(fallback.resource);
        referenced.add(fallback.resource);
      }
    }
  }
  const exports = index.exports ?? [];
  requireAt(Array.isArray(exports), path, '图片字体导出索引无效');
  for (const item of exports) {
    requireAt(typeof item.key === 'string' && !Object.hasOwn(mappings, item.key) && !Object.hasOwn(substitutions, item.key)
      && typeof item.reason === 'string' && item.reason.trim() && Array.isArray(item.nodes) && item.nodes.length > 0, path, '图片字体导出声明无效');
    substitutions[item.key] = { reason: item.reason, export: 'image' };
    for (const target of item.nodes) {
      const node = nodesByEnd[target.end]?.get(target.nodeId);
      requireAt(node && node.scope === target.scope && node.text?.characters === target.alt, path, '图片字体导出文字位置或 alt 不一致');
    }
  }
  requireAt(same(config.fontSubstitutions ?? {}, substitutions), path, '字体补位声明与 B2 字体审计不一致');
  requireAt(same([...referenced].sort(), Object.keys(index.resources).sort()), path, '存在未使用字体');
  const fontPaths = new Set();
  const resources = Object.create(null);
  for (const [key, resource] of Object.entries(index.resources)) {
    const { path: file, sha256, ...info } = resource;
    requireAt(isDigest(sha256) && fontSuffix.has(info.format) && file === 'resources/fonts/' + sha256 + '.' + info.format
      && payloads.has(file) && byteDigest(payloads.get(file)) === sha256
      && info.digest === 'sha256:' + sha256
      && typeof info.source === 'string' && info.source.trim() && typeof info.license === 'string' && info.license.trim()
      && (!info.licenseReview || (info.licenseReview.status === 'confirmed' && info.licenseReview.evidence))
      && (!fallbackRefs.has(key) || (info.licenseReview?.status === 'confirmed' && typeof info.licenseReview.evidence === 'string' && info.licenseReview.evidence.trim())),
    path, '字体路径、原文件摘要、来源或许可无效');
    fontPaths.add(file);
    resources[key] = { ...info, file };
  }
  requireAt((!config.fonts && !referenced.size) || same(config.fonts, { faces: mappings, resources }), path, '制作配置的字体映射与资源索引不一致');
  return [...fontPaths];
}

function rejectTestData(value, path) {
  if (!value || typeof value !== 'object') return;
  requireAt(value.testData !== true, path, '制作资料混入测试数据');
  for (const item of Object.values(value)) rejectTestData(item, path);
}

export function matchesHandoffObligations(actual, inputs) {
  return same(actual, deriveObligations(inputs))
    || same(actual, deriveObligations(inputs, { legacyIndicatorDefinitions:true }));
}

function checkContents(payloads, manifest, consumer, legacy) {
  const read = (path) => {
    try { return JSON.parse(payloads.get(path).toString()); }
    catch { requireAt(false, path, '缺 JSON 文件或格式损坏'); }
  };
  const { scope, ends, upstream } = manifest;
  const config = read(PACK_FILES.config);
  requireAt(object(config) && Object.keys(config).every((key) => CONFIG_KEYS.includes(key) && key !== 'meta'), PACK_FILES.config, '制作配置含未批准的字段');
  rejectTestData(config, PACK_FILES.config);
  if (!legacy) {
    const links = [...Object.values(config.links ?? {}), ...Object.values(config.bindings ?? {}).map((row) => row?.action)];
    requireAt(!links.some((row) => isTestUrl(typeof row === 'string' ? row : row?.url)), PACK_FILES.config, '制作配置含测试地址');
  }
  const inventories = Object.create(null);
  const nodesByEnd = Object.create(null);
  for (const end of ends) {
    const path = endFile(end);
    const subpack = read(path);
    const result = acceptOnePagePack(subpack, consumer);
    requireAt(result.ok, path, result.problems.join('；'));
    const inventory = subpack.inventory;
    const nodes = allNodesOf(inventory);
    const refs = new Set(nodes.map(nodeKey));
    requireAt(inventory.fileKey === scope.fileKey && inventory.scope?.snapshotRootId === scope.nodeId
      && inventory.page?.id === upstream.designSets?.[end] && same(inventory.fonts, config.fonts), path, '清单与范围、设计集合或字体配置不符');
    for (const node of nodes) {
      if (!legacy) requireAt(!isTestUrl(node.action?.url), path, '节点动作含测试地址：' + node.id);
      requireAt(isDigest(node.visualFingerprint), path, '节点缺视觉指纹：' + node.id);
      for (const ref of [node.action?.target, ...(node.action?.targets ?? []), ...(node.action?.navigation?.order ?? [])]) {
        if (ref != null) requireAt(refs.has(nodeKey(ref)), path, '节点动作存在坏引用：' + node.id);
      }
      for (const id of node.exportPolicy?.excludeTextIds ?? []) {
        requireAt(refs.has(nodeKey({ id, scope: node.scope })), path, '素材排除文字指向不存在的节点：' + id);
      }
    }
    inventories[end] = inventory;
    nodesByEnd[end] = new Map(nodes.map((node) => [node.id, node]));
    rejectTestData(inventory, path);
  }
  if (!legacy) requireAt(matchesHandoffObligations(read(PACK_FILES.obligations), { inventories, scope, config, upstream }),
    PACK_FILES.obligations, '义务条目、规则版本或源事实不一致');
  requireAt(same(read(PACK_FILES.pairing), pairEnds({ platform: scope.platform, ...inventories, pairingConfig: config.pairing ?? null })), PACK_FILES.pairing, '配对与清单不一致');
  const assets = read(PACK_FILES.assets);
  requireAt(same(assets, assetPlan(inventories)) || (legacy && same(assets, assetPlan(inventories,{legacy:true}))), PACK_FILES.assets, '素材来源、导出计划或指纹不符');
  requireAt(same(read(PACK_FILES.guide), blackboxGuide(scope.scopeVersion, ends, legacy)), PACK_FILES.guide, '黑盒指引路径或 QA 隔离条件不符');
  requireAt(same(read(PACK_FILES.sources), upstream), PACK_FILES.sources, '来源与版本摘要不一致');
  const translations = read(PACK_FILES.translations);
  const expectedLanguages = scope.languages.filter((lang) => lang !== scope.baseLanguage);
  requireAt(same(translations.targetLanguages, expectedLanguages) && Array.isArray(translations.matched) && Array.isArray(translations.pending), PACK_FILES.translations, '译文语言或结构不符');
  rejectTestData(translations, PACK_FILES.translations);
  // 翻译表三态交接契约（issue #270，向后兼容缺省为旧版包）：tableState 存在时必须
  // 是四态之一且为空表/未确认无表不可能出包；临时表（provisional）的未确认项必须
  // 带 confirmed:false 与来源版本并显式汇入 unconfirmed 交接记录；豁免语言只允许
  // 在列确认层面声明，未豁免缺译仍 fail-visible。
  const tableStateKnown = typeof translations.tableState === 'string';
  if (tableStateKnown) {
    requireAt(['formal', 'provisional', 'missing'].includes(translations.tableState), PACK_FILES.translations,
      '翻译表状态非法或不可出包（空表/未确认无表禁止流转）：' + translations.tableState);
    if (Array.isArray(translations.allowEmptyLanguages)) {
      requireAt(translations.allowEmptyLanguages.every((lang) => expectedLanguages.includes(lang)), PACK_FILES.translations,
        '豁免语言超出外语目标范围');
    }
    const unconfirmedRows = [...translations.matched, ...translations.pending].filter((row) => row.confirmed === false);
    requireAt(unconfirmedRows.every((row) => typeof row.sourceVersion === 'string' && row.sourceVersion.trim()), PACK_FILES.translations,
      '临时表未确认译文缺来源版本');
    if (translations.tableState === 'provisional' || unconfirmedRows.length) {
      const recorded = Array.isArray(translations.unconfirmed) ? translations.unconfirmed : [];
      requireAt(recorded.every((row) => row.confirmed === false && typeof row.sourceVersion === 'string' && row.sourceVersion.trim()
        && typeof row.stage === 'string' && typeof row.end === 'string' && typeof row.nodeId === 'string'), PACK_FILES.translations,
        '临时表未确认交接记录不合式（需阶段/端别/节点/确认状态/来源版本）');
      const rowsKey = (row) => row.end + ':' + row.nodeId;
      requireAt(same(recorded.map(rowsKey).sort(), unconfirmedRows.map(rowsKey).sort()), PACK_FILES.translations,
        '临时表未确认交接记录与译文条目不匹配');
    }
  }
  const todos = read(PACK_FILES.todos);
  requireAt(Array.isArray(todos) && todos.every((row) => row.blocking === false), PACK_FILES.todos, '待办中存在阻断项');
  const linkTodos = todos.filter((row) => row.kind === 'link-url-pending');
  requireAt(same(linkTodos, aggregateLinkTodos(inventories, read(PACK_FILES.obligations))), PACK_FILES.todos, '待填外链漏报或位置不符');
  const translationsByKey = new Map();
  for (const row of [...translations.matched, ...translations.pending]) {
    // 缺译不变量（issue #270 修订）：豁免语言（行级 allowEmpty 或表级豁免清单）的空槽
    // 不算缺译；未豁免语言空槽必须记入 missingLanguages，fail-visible。
    const rowExempt = new Set([...(Array.isArray(row.allowEmpty) ? row.allowEmpty : []),
      ...(Array.isArray(translations.allowEmptyLanguages) ? translations.allowEmptyLanguages : [])]);
    const expectedMissing = expectedLanguages.filter((lang) => !row.byLang?.[lang] && !rowExempt.has(lang));
    requireAt(nodesByEnd[row.end]?.has(row.nodeId)
      && Object.keys(row.byLang ?? {}).every((lang) => expectedLanguages.includes(lang))
      && same(row.missingLanguages ?? [], expectedMissing), PACK_FILES.translations, '译文定位、目标语言或缺译标记无效');
    if (row.status === 'pending') translationsByKey.set(row.end + ':' + row.nodeId, row.missingLanguages);
  }
  for (const row of todos.filter((todo) => todo.kind === 'pending-translation')) {
    const key = row.end + ':' + row.nodeId;
    requireAt(same(row.missingLanguages, translationsByKey.get(key)), PACK_FILES.todos, '缺译待办与译文不符');
    translationsByKey.delete(key);
  }
  requireAt(!translationsByKey.size, PACK_FILES.todos, '缺译待办漏报');
  const data = read(PACK_FILES.dataContract);
  if (config.dataContract?.c2 !== undefined || data.c2 !== undefined) {
    const c2 = compiledC2Declarations(inventories, config, scope);
    requireAt(c2.contract && !c2.faults.length && !c2.questions.length && same(data.c2, c2.contract), PACK_FILES.dataContract, 'C2 制作声明与范围、目标或合同不一致');
    for (const input of c2.contract.componentInputs) {
      const fields = data.fields.filter((field) => field.bindingKind === 'field' && field.target === 'component-input'
        && field.locations.some((loc) => loc.end === input.end && loc.nodeId === input.nodeId));
      requireAt(fields.length === 1 && fields[0].valueTypes.length && fields[0].valueTypes.every((type) => input.valueTypes.includes(type)), PACK_FILES.dataContract, 'C2 接收器未绑定对应数据字段');
    }
  }
  const samples = read(PACK_FILES.samples);
  const check = read(PACK_FILES.dataCheck);
  rejectTestData(data, PACK_FILES.dataContract);
  requireAt(Array.isArray(data.fields) && [data, samples, check].every(({ digest, ...body }) =>
    digest === sha256Hex(body) && body.b1Version === upstream.b1.version && body.contract === 'b2-input-completion/v1')
    && Array.isArray(samples.samples) && samples.samples.every((sample) => sample.testData === true)
    && check.sampleDigest === samples.digest && check.contractDigest === data.digest && samples.contractDigest === data.digest
    && (data.fields.length ? check.status === 'pass' && samples.samples.length : check.status === 'n_a' && !samples.samples.length), PACK_FILES.samples, '数据合同、QA 样例与结果未绑定同一输入');
  const dynamicLocations = data.fields.flatMap((field) => field.locations);
  requireAt(dynamicLocations.every((loc) => nodesByEnd[loc.end]?.has(loc.nodeId)), PACK_FILES.dataContract, '数据字段定位不在清单中');
  return verifyFontFiles(config, read(PACK_FILES.fonts), payloads, scope.languages, nodesByEnd);
}

export function checkHandoff({ pack, expectVersion, scopeVersion, consumerContract } = {}, { beforePublish = false, includePayloads = false } = {}) {
  try {
    requireAt(isDigest(expectVersion) && isDigest(scopeVersion), '调用参数', '必须外传完整预期包版本和范围版本');
    const consumer = typeof consumerContract === 'string' ? JSON.parse(readFileSync(consumerContract, 'utf8')) : consumerContract;
    requireAt(consumer?.schema === HANDOFF_SCHEMA && consumer.contract === CONTRACT_VERSION && Array.isArray(consumer.capabilities), 'consumer-contract', '未知或缺失的消费者契约');
    requireAt(typeof pack === 'string' && pack.length, '包目录', '必须提供包目录');
    const root = resolve(pack);
    requireAt(lstatSync(root).isDirectory(), '包目录', '必须是普通目录，不接受符号链接');
    requireAt(beforePublish || !basename(root).startsWith('.b3-writing-'), '包目录', '构建中的目录不能作为已发布包');
    const actual = listFiles(root);
    requireAt(actual.includes('manifest.json'), 'manifest.json', '清单不存在');
    const manifestBytes = readFileSync(join(root, 'manifest.json'));
    const manifest = JSON.parse(manifestBytes.toString());
    const { version, ...body } = manifest;
    const legacy = same(manifest.requiredCapabilities, LEGACY_HANDOFF_CAPABILITIES);
    const capabilities = legacy ? LEGACY_HANDOFF_CAPABILITIES : HANDOFF_CAPABILITIES;
    for (const capability of capabilities) requireAt(consumer.capabilities.includes(capability), 'consumer-contract', '消费者缺能力 ' + capability);
    requireAt(manifest.schema === HANDOFF_SCHEMA && manifest.contract === CONTRACT_VERSION && same(manifest.requiredCapabilities, capabilities), 'manifest.json', '包契约或能力不支持');
    requireAt(version === expectVersion && version === sha256Hex(body), 'manifest.json', '包版本与外部预期或内容不符');
    const { scope, ends, upstream } = manifest;
    requireAt(['pc', 'mobile', 'pc+mobile'].includes(scope?.platform) && same(ends, requiredEndsOf(scope.platform))
      && Array.isArray(scope.languages) && new Set(scope.languages).size === scope.languages.length && scope.languages.includes(scope.baseLanguage)
      && scope.scopeVersion === scopeVersion && computeScopeVersion(scope) === scopeVersion, 'manifest.json', '范围或端别与外部预期不符');
    requireAt(upstream?.fileVersion === scope.fileVersion && ['a', 'b1', 'b2'].every((key) => isDigest(upstream[key]?.version) && isDigest(upstream[key]?.stageVersion))
      && upstream.a.version === scopeVersion && isDigest(upstream.snapshotDigest) && isDigest(upstream.b2.configDigest) && isDigest(upstream.b2.translationsDigest), 'manifest.json', '缺少上游追溯摘要');
    requireAt(object(manifest.files), 'manifest.json', '文件清单缺失');
    const files = Object.keys(manifest.files).sort();
    for (const path of files) requireAt(safeRelative(path) && !['manifest.json', STAGE_FILE].includes(path), 'manifest.json', '非法包内路径：' + path);
    const expected = [...files, 'manifest.json', ...(beforePublish ? [] : [STAGE_FILE])].sort();
    const absent = expected.find((path) => !actual.includes(path));
    const extra = actual.find((path) => !expected.includes(path));
    requireAt(!absent && !extra, absent ?? extra, absent ? '包缺文件' : '发现清单外文件');
    const payloads = new Map();
    for (const path of files) {
      const bytes = readFileSync(join(root, path));
      requireAt(bytes.length === manifest.files[path]?.size && byteDigest(bytes) === manifest.files[path]?.sha256, path, '文件大小或 SHA-256 不符');
      payloads.set(path, bytes);
    }
    const fontPaths = checkContents(payloads, manifest, consumer, legacy);
    requireAt(same(files, [...Object.values(PACK_FILES).filter((path) => !legacy || path !== PACK_FILES.obligations), ...ends.map(endFile), ...fontPaths, 'README.md'].sort()), 'manifest.json', '缺必需文件或混入未授权资料');
    const manifestSha256 = byteDigest(manifestBytes);
    let stage;
    if (!beforePublish) {
      stage = JSON.parse(readFileSync(join(root, STAGE_FILE), 'utf8'));
      const { version: stageVersion, ...stageBody } = stage;
      requireAt(stageVersion === sha256Hex(stageBody) && stage.stage === 'B' && stage.result === 'pass' && stage.round === 1
        && same(stage.output, { kind: 'b-handoff', version, path: 'manifest.json', digest: manifestSha256 })
        && same(stage.inputs, stageInputs(upstream)), STAGE_FILE, '缺已验包的 B3 环节记录或绑定不一致');
    }
    return { ok: true, version, scopeVersion, manifestSha256, stage, ends, ...(includePayloads ? { manifest, payloads } : {}) };
  } catch (error) {
    const location = error.location ?? '交接包';
    return { ok: false, location, responsibility: location === 'consumer-contract' || location === '调用参数' ? 'C 收包入口' : 'B3',
      impact: '禁止用该包开工', message: location + '：' + error.message };
  }
}

export function deriveFrozenHandoffObligations(options) {
  const checked = checkHandoff(options, { includePayloads:true });
  if (!checked.ok) throw new Error(checked.message);
  if (checked.payloads.has(PACK_FILES.obligations)) throw new Error('该包已有权威义务，无需冻结补推');
  const read = (path) => JSON.parse(checked.payloads.get(path));
  const inventories = Object.fromEntries(checked.ends.map((end) => [end,read(endFile(end)).inventory]));
  const result = deriveObligations({ inventories, scope:checked.manifest.scope, config:read(PACK_FILES.config),
    upstream:checked.manifest.upstream, frozenPackSha256:checked.manifestSha256 });
  return { ...result, cards:obligationCards(result) };
}

export function stageInputs(upstream) {
  return [['scope', upstream.a], ['b-extract', upstream.b1], ['b-supplement', upstream.b2]]
    .map(([kind, source]) => ({ kind, version: source.version, digest: source.stageVersion }));
}

const PRODUCTION_B2_CONFIRM_SOURCES = Object.freeze(['cindy-card', 'cindy-chat', 'user-explicit']);
const TEST_B2_CONFIRM_SOURCES = Object.freeze(['internal-object-input']);

function isB2TestRuntime(env = process.env) {
  return Boolean(env.NODE_TEST_CONTEXT);
}

function readJsonStrict(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

function questionRoundsNeedingConfirmation(runDir) {
  const rounds = [];
  for (const name of readdirSync(runDir)) {
    const match = /^b2\.r([1-9]\d*)$/.exec(name);
    if (!match) continue;
    const questionsPath = join(runDir, name, 'questions.json');
    if (!existsSync(questionsPath)) continue;
    const questions = readJsonStrict(questionsPath);
    if (!Array.isArray(questions) || !questions.length) continue;
    rounds.push({ round: Number(match[1]), dir: join(runDir, name), questionsPath, digest: sha256Hex(questions) });
  }
  return rounds.sort((left, right) => left.round - right.round);
}

function validateB2ConfirmationRecord(value, { env = process.env } = {}) {
  if (!object(value)) return '回执不是合法 JSON 对象';
  const allowed = isB2TestRuntime(env) ? [...PRODUCTION_B2_CONFIRM_SOURCES, ...TEST_B2_CONFIRM_SOURCES] : PRODUCTION_B2_CONFIRM_SOURCES;
  if (value.schema !== 'onepage-b2-confirmation/v1') return '回执 schema 不符';
  if (!allowed.includes(value.confirmSource)) return '回执来源不是 Cindy 卡片或用户显式确认';
  if (typeof value.confirmQuote !== 'string' || !value.confirmQuote.trim()) return '回执缺用户确认原话或摘要';
  if (typeof value.confirmedAt !== 'string' || Number.isNaN(Date.parse(value.confirmedAt))) return '回执缺有效 confirmedAt 时间';
  for (const key of ['questionsDigest', 'answersDigest', 'configDigest']) {
    if (!isDigest(value[key])) return `回执缺有效 ${key}`;
  }
  return null;
}

export function verifyB2UserConfirmations(runDir, { env = process.env } = {}) {
  const rounds = questionRoundsNeedingConfirmation(runDir);
  if (!rounds.length) return { ok: true, required: false, rounds: [] };
  const receipts = [];
  const byDigest = new Map(rounds.map((item) => [item.digest, item]));
  const failures = [];
  for (const item of rounds) {
    const receiptPath = join(item.dir, 'b2-confirmation.json');
    if (!existsSync(receiptPath)) continue;
    const receipt = readJsonStrict(receiptPath);
    const invalid = validateB2ConfirmationRecord(receipt, { env });
    if (invalid) {
      failures.push({ path: receiptPath, reason: invalid });
      continue;
    }
    if (!byDigest.has(receipt.questionsDigest)) {
      failures.push({ path: receiptPath, reason: '未绑定任何当前待答卡片轮次' });
      continue;
    }
    receipts.push({ round: item.round, path: receiptPath, digest: byteDigest(readFileSync(receiptPath)) });
  }
  if (!receipts.length) {
    const first = rounds[0];
    const detail = failures[0] ? `；已发现回执但无效（${failures[0].reason}）` : '';
    return {
      ok: false,
      code: failures[0] ? 'b2-confirm-invalid' : 'b2-confirm-missing',
      location: failures[0]?.path ?? join(first.dir, 'b2-confirmation.json'),
      message: `${failures[0] ? 'b2-confirm-invalid' : 'b2-confirm-missing'}：B2 曾有待答卡片，但没有任何绑定待答轮次的合法用户确认回执${detail}。禁止跳过 Cindy 确认卡直接发包。`,
    };
  }
  return { ok: true, required: true, rounds, receipts };
}

export function main(argv) {
  try {
    const { values } = parseArgs({ args: argv, options: { pack: { type: 'string' }, 'expect-version': { type: 'string' }, 'scope-version': { type: 'string' }, 'consumer-contract': { type: 'string' }, help: { type: 'boolean' } } });
    if (values.help) {
      console.log('handoff:check --pack <目录> --expect-version <SHA-256> --scope-version <SHA-256> --consumer-contract <JSON 文件>');
      return 0;
    }
    const result = checkHandoff({ pack: values.pack, expectVersion: values['expect-version'], scopeVersion: values['scope-version'], consumerContract: values['consumer-contract'] });
    console.log(JSON.stringify(result));
    return result.ok ? 0 : 1;
  } catch (error) {
    console.log(JSON.stringify({ ok: false, location: '调用参数', responsibility: 'C 收包入口', impact: '禁止开工', message: error.message }));
    return 1;
  }
}
