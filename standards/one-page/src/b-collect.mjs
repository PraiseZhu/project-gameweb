import { deriveObligations, obligationCards, flattenedRef, socialIdentityTodos } from './obligations.mjs';
export { collectB2DynamicNaming } from './b-dynamic-naming.mjs';
import { dynamicNamingRound } from './b-dynamic-naming.mjs';
import { isDeepStrictEqual } from 'node:util';
import { compileOnePage } from '../../figma-naming/tool/src/onepage/compile.mjs';
import { allNodesOf } from '../../figma-naming/tool/src/inventory.mjs';
import { assertDesignSets } from './design-sets.mjs';
import { pairEnds } from './same-modules.mjs';
import { problemsFromInventories, problem, fatalDesignProblems } from './problems.mjs';
import {
  buildButtonQuestions,
  buildVisibilityQuestions,
  buildCarouselQuestions,
  buildTabQuestions,
  numberCards,
} from './questions.mjs';
import { buildDataHintQuestions } from './data-hints.mjs';
import { autoMotions } from './motion-auto.mjs';
import {
  buildFontQuestions,
  checkFontFiles,
  missingLangVariants,
  autoReuseFonts,
  buildFontAudit,
  discoverFonts,
  formatFontGap,
} from './fonts-b2.mjs';
import { buildDataContractResult } from './data-contract.mjs';
import { compiledC2Declarations } from './c2-contract.mjs';
import {
  unwrapSnapshot,
  identifyLanguageColumns,
  detectBatches,
  matchTranslations,
  targetLanguagesOf,
  classifyCompleteness,
  classifyTableState,
  emptyAllowedLanguages,
  validateRowMeta,
  unconfirmedMarkFor,
  L10N_TABLE_STATES,
} from './translations.mjs';
import {
  clickNodes,
  nodeById,
  sectionNumberOf,
  insideRole,
  textCharacters,
  linkKeysInInventories,
  linkKeyStyle,
} from './inventory-walk.mjs';
import { canonicalJson, sha256Hex } from './canonical.mjs';
import { localeHiddenNodes, nativeForeignModalLangs } from './locale-visibility.mjs';
import { masterPartOf, variantNodePresence, variantCopyCeiling } from './e-multilang/locale-variant-fit.mjs';
import { c2NodeView } from './c2-contract.mjs';
import { extractDesignContracts } from './b-design-contracts.mjs';
import { buildCopyShortenList } from './b-copy-shorten.mjs';

const TYPE_ORDER = [
  'l10n-columns',
  'l10n-batches',
  'l10n-choice',
  'l10n-no-table',
  'button-cross-end',
  'button-action',
  'carousel',
  'tab',
  'tab-panel',
  'font-map',
  'font-candidates',
  'data-static-or-dynamic',
  'dynamic-naming',
  'data-contract-exception',
  'component-input',
  'obligation',
];

function metaOf(config) {
  return (config && typeof config.meta === 'object' && !Array.isArray(config.meta)) ? config.meta : {};
}

function answeredKeysFromMeta(meta, type) {
  const out = new Set();
  for (const row of Object.values(meta?.answers || {})) {
    if (row?.status === 'stale') continue;
    if (type && row.type !== type) continue;
    if (row.componentKey) out.add(row.componentKey);
  }
  return out;
}

function autoLinks(inventories, config) {
  if (Object.hasOwn(config || {}, 'links') && !object(config.links)) {
    return { links: config.links, added: [] };
  }
  const links = object(config?.links) ? { ...config.links } : {};
  const added = [];
  for (const inv of Object.values(inventories || {})) {
    for (const node of clickNodes(inv)) {
      const key = node.params?.link;
      if (!key) continue;
      if (!Object.hasOwn(links, key)) {
        links[key] = { url: null };
        added.push(key);
      }
    }
  }
  return { links, added };
}

function object(value) {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

export function aggregateLinkTodos(inventories, obligationsPayload = null) {
  const groups = new Map();
  for (const end of ['pc', 'mobile']) {
    const inv = inventories?.[end];
    if (!inv) continue;
    const byId = nodeById(inv);
    for (const row of inv.devTodo || []) {
      if (row.kind && row.kind !== 'link-url-pending') continue;
      if (row.kind == null && row.key == null && !row.node) continue;
      const key = row.key == null || row.key === '' ? '(无键)' : String(row.key);
      if (!groups.has(key)) {
        groups.set(key, {
          kind: 'link-url-pending',
          blocking: false,
          key: row.key ?? null,
          count: 0,
          buttons: [],
          locations: [],
        });
      }
      const group = groups.get(key);
      const node = row.node?.id ? byId.get(row.node.id) : null;
      const rawName = node?.name || node?.label || row.node?.id || '按钮';
      const name = String(rawName).split('@')[0];
      const section = row.section ?? sectionNumberOf(node, byId);
      group.count += 1;
      if (!group.buttons.includes(name)) group.buttons.push(name);
      group.locations.push({
        end,
        section,
        nodeId: row.node?.id ?? null,
        name,
      });
    }
  }
  // 语言行：language-action 义务直接 determined 且 url 为 null（自称表认出的行与
  // 人工指定 locale 的行同一形状），进同一份 link-url-pending 待办（已确认决定 1）。
  // 必须复用 link-url-pending kind：stage-record 与 H 留档的过滤只认这两个 kind。
  // 人工 locale 行答卡时写了节点级 url:null 绑定，compile 已为同一节点生成过 devTodo；
  // 义务行再补一遍会把同一位置计成两条，按 (end,nodeId) 去重。
  const languageRows = (obligationsPayload?.obligations ?? []).filter((row) => row.kind === 'language-action'
    && row.status === 'determined' && row.contract?.url === null && typeof row.contract?.key === 'string');
  for (const row of languageRows) {
    const inv = inventories?.[row.end];
    if (!inv) continue;
    const byId = nodeById(inv);
    const key = row.contract.key;
    if (!groups.has(key)) {
      groups.set(key, {
        kind: 'link-url-pending',
        blocking: false,
        key,
        count: 0,
        buttons: [],
        locations: [],
      });
    }
    const group = groups.get(key);
    if (row.contract.language && group.language == null) group.language = row.contract.language;
    // 多位置归并行的全体位置进 locations；未归并的行只有主体一处。
    const members = row.evidence?.instances?.length ? row.evidence.instances : [row.subject];
    for (const member of members.filter(Boolean)) {
      const node = member.id ? byId.get(member.id) : null;
      const rawName = node?.name || node?.label || member.id || '语言行';
      const name = String(rawName).split('@')[0];
      const section = sectionNumberOf(node, byId);
      if (group.locations.some((loc) => loc.end === row.end && loc.nodeId === member.id)) continue;
      group.count += 1;
      if (!group.buttons.includes(name)) group.buttons.push(name);
      group.locations.push({
        end: row.end,
        section,
        nodeId: member.id ?? null,
        name,
      });
    }
  }
  return [...groups.values()].sort((a, b) => String(a.key).localeCompare(String(b.key)));
}

function pendingTranslationTodos(pending, targetLanguages) {
  const order = [...(targetLanguages || [])];
  const byNode = new Map();
  for (const row of pending || []) {
    const langs = row.missingLanguages || order;
    if (!langs.length) continue;
    const key = `${row.end ?? ''}:${row.nodeId ?? ''}`;
    if (!byNode.has(key)) {
      byNode.set(key, {
        kind: 'pending-translation',
        blocking: false,
        end: row.end ?? null,
        section: row.section ?? null,
        nodeId: row.nodeId ?? null,
        name: row.name,
        characters: row.characters,
        missingLanguages: [],
      });
    }
    const acc = byNode.get(key);
    for (const lang of langs) {
      if (!acc.missingLanguages.includes(lang)) acc.missingLanguages.push(lang);
    }
  }
  return [...byNode.values()].map((row) => ({
    ...row,
    missingLanguages: order.length ? order.filter((lang) => row.missingLanguages.includes(lang)) : row.missingLanguages,
  }));
}

function allTargetsHiddenCopyKeys(inventories, languages, baseLanguage) {
  const targetLanguages = targetLanguagesOf(languages, baseLanguage);
  if (!targetLanguages.length) return new Set();
  const ends = ['pc', 'mobile'].filter((end) => inventories?.[end]);
  if (!ends.length) return new Set();
  const byEnd = {};
  const visibilityLanguages = new Set(languages || []);
  for (const end of ends) {
    const nodes = allNodesOf(inventories[end]);
    byEnd[end] = new Map(nodes.map((node) => [node.id, node]));
    for (const node of nodes) {
      for (const lang of Array.isArray(node.hiddenInLocales) ? node.hiddenInLocales : []) visibilityLanguages.add(lang);
    }
  }
  const meta = { ends, baseLanguage };
  const hiddenPerLang = targetLanguages.map((lang) => localeHiddenNodes({
    byEnd, meta, lang, scopeLanguages: [...visibilityLanguages],
  }));
  const hiddenAllTargets = new Set();
  for (const end of ends) {
    for (const node of byEnd[end].values()) {
      if (hiddenPerLang.every((hidden) => hidden.isHidden(end, node))) hiddenAllTargets.add(`${end}:${node.id}`);
    }
  }
  return hiddenAllTargets;
}

function switchPanelCopyTexts(end, inv, byId, hiddenAllTargets, seen, baseLanguage) {
  const { visible, resolve } = c2NodeView(inv, baseLanguage);
  const sets = new Map((inv.attachments?.componentSets ?? [])
    .filter((set) => set?.id && Array.isArray(set.variants))
    .map((set) => ['component-set:' + set.id, set]));
  if (!sets.size) return [];
  const extras = [];
  for (const host of clickNodes(inv)) {
    if (!visible(host) || host.pagination?.kind !== 'panels') continue;
    const hostKey = `${end}:${host.id}`;
    if (hiddenAllTargets.has(hostKey)) continue;
    const hostSection = sectionNumberOf(host, byId);
    for (const panelRef of host.pagination.panels ?? []) {
      const panelRoot = resolve(panelRef);
      if (!panelRoot || !String(panelRoot.scope ?? '').startsWith('component-set:')) continue;
      const set = sets.get(panelRoot.scope);
      const variant = set?.variants?.find((item) => item.id === panelRoot.id);
      if (!variant || !Array.isArray(variant.nodes)) continue;
      const pool = variant.nodes;
      const poolById = new Map(pool.filter((item) => item?.id).map((item) => [item.id, item]));
      for (const node of pool) {
        if (!node?.id || node.id === panelRoot.id) continue;
        if (!(node.ancestorIds ?? []).includes(panelRoot.id)) {
          let current = poolById.get(node.parentId);
          let linked = false;
          const visited = new Set();
          while (current && !visited.has(current.id)) {
            if (current.id === panelRoot.id) { linked = true; break; }
            visited.add(current.id);
            current = poolById.get(current.parentId);
          }
          if (!linked) continue;
        }
        if (!visible(node)) continue;
        const key = `${end}:${node.id}`;
        if (hiddenAllTargets.has(key) || seen.has(key)) continue;
        if (!node.role || node.role === 'ref') continue;
        const characters = textCharacters(node);
        if (!characters) continue;
        if (insideRole(node, poolById, ['img', 'bg', 'kv'])) continue;
        seen.add(key);
        extras.push({
          end,
          nodeId: node.id,
          section: hostSection,
          name: node.name || characters.slice(0, 20),
          characters,
        });
      }
    }
  }
  return extras;
}

function collectCopyTexts(inventories, { languages = [], baseLanguage = 'cn' } = {}) {
  const texts = [];
  const seen = new Set();
  const hiddenAllTargets = allTargetsHiddenCopyKeys(inventories, languages, baseLanguage);
  const ends = ['pc', 'mobile'].filter((end) => inventories?.[end]);
  const byEnd = {};
  for (const end of ends) {
    byEnd[end] = new Map(allNodesOf(inventories[end]).map((node) => [node.id, node]));
  }
  const nativeModals = nativeForeignModalLangs({ byEnd, ends, baseLanguage });
  for (const end of ['pc', 'mobile']) {
    const inv = inventories[end];
    if (!inv) continue;
    const byId = nodeById(inv);
    const endNativeModals = nativeModals.get(end);
    for (const node of clickNodes(inv)) {
      const key = `${end}:${node.id}`;
      if (hiddenAllTargets.has(key)) continue;
      if (endNativeModals?.size && (endNativeModals.has(node.id)
        || (node.ancestorIds ?? []).some((aid) => endNativeModals.has(aid)))) continue;
      const characters = textCharacters(node);
      if (!characters) continue;
      if (insideRole(node, byId, ['img', 'bg', 'kv'])) continue;
      seen.add(key);
      texts.push({
        end,
        nodeId: node.id,
        section: sectionNumberOf(node, byId),
        name: node.name || characters.slice(0, 20),
        characters,
      });
    }
  }
  for (const end of ['pc', 'mobile']) {
    const inv = inventories[end];
    if (!inv) continue;
    const byId = nodeById(inv);
    texts.push(...switchPanelCopyTexts(end, inv, byId, hiddenAllTargets, seen, baseLanguage));
  }
  return texts;
}

export function resolveLangVariantPending({ matched = [], pending = [], inventories = {}, targetLanguages = [], baseLanguage = 'cn' }) {
  const nextMatched = matched.map((row) => ({ ...row }));
  const matchedByKey = new Map();
  nextMatched.forEach((row, index) => {
    matchedByKey.set(`${row.end ?? ''}:${row.nodeId ?? ''}`, index);
  });
  const byIdByEnd = new Map();
  const byIdFor = (end) => {
    if (!byIdByEnd.has(end)) {
      const inv = inventories?.[end];
      byIdByEnd.set(end, inv ? new Map(allNodesOf(inv).map((node) => [node.id, node])) : null);
    }
    return byIdByEnd.get(end);
  };
  const mergeAllowEmpty = (existing, absentLangs) => {
    if (!absentLangs.length) return Array.isArray(existing) ? existing : [];
    return [...new Set([...(Array.isArray(existing) ? existing : []), ...absentLangs])].sort();
  };
  const withAllowEmpty = (target, allowEmpty) => {
    const next = { ...target };
    if (allowEmpty.length) next.allowEmpty = allowEmpty;
    else delete next.allowEmpty;
    return next;
  };
  const nextPending = [];
  for (const row of pending) {
    const inv = inventories?.[row.end];
    if (!row.nodeId?.includes(';') || !inv) {
      nextPending.push(row);
      continue;
    }
    const missing = Array.isArray(row.missingLanguages) ? row.missingLanguages : targetLanguages;
    if (missing.length === 0) {
      nextPending.push(row);
      continue;
    }
    const byId = byIdFor(row.end);
    if (!byId) {
      nextPending.push(row);
      continue;
    }
    const masterId = masterPartOf(row.nodeId);
    const nextByLang = { ...(row.byLang || {}) };
    const remainingMissing = [];
    const absentLangs = [];
    for (const lang of missing) {
      const presence = variantNodePresence({ masterId, inventory: inv, byId, lang, baseLanguage });
      if (presence === false) {
        absentLangs.push(lang);
        continue;
      }
      if (presence === true) {
        const vc = variantCopyCeiling({ masterId, inventory: inv, byId, lang, baseLanguage });
        if (typeof vc?.variantText === 'string' && vc.variantText.trim()) {
          nextByLang[lang] = vc.variantText;
          continue;
        }
      }
      remainingMissing.push(lang);
    }
    const key = `${row.end ?? ''}:${row.nodeId ?? ''}`;
    const existingIndex = matchedByKey.get(key);
    const existingRow = existingIndex != null ? nextMatched[existingIndex] : null;
    const mergedByLang = { ...(existingRow?.byLang || {}), ...nextByLang };
    const mergedAllowEmpty = mergeAllowEmpty(existingRow?.allowEmpty, mergeAllowEmpty(row.allowEmpty, absentLangs));
    if (remainingMissing.length === 0) {
      if (Object.keys(mergedByLang).length > 0) {
        const updated = withAllowEmpty({
          ...(existingRow ?? row),
          status: 'matched',
          byLang: mergedByLang,
          missingLanguages: [],
          basis: existingRow?.basis || row.basis || 'design-lang-variant',
        }, mergedAllowEmpty);
        if (existingIndex != null) nextMatched[existingIndex] = updated;
        else {
          matchedByKey.set(key, nextMatched.length);
          nextMatched.push(updated);
        }
      } else if (existingRow) {
        nextMatched[existingIndex] = withAllowEmpty({
          ...existingRow, missingLanguages: [],
        }, mergedAllowEmpty);
      }
      continue;
    }
    if (existingRow) {
      nextMatched[existingIndex] = withAllowEmpty({
        ...existingRow,
        byLang: mergedByLang,
        missingLanguages: remainingMissing,
      }, mergedAllowEmpty);
    }
    nextPending.push(withAllowEmpty({
      ...row,
      byLang: mergedByLang,
      missingLanguages: remainingMissing,
    }, mergedAllowEmpty));
  }
  return { matched: nextMatched, pending: nextPending };
}

function sortQuestions(items) {
  return [...items].sort((a, b) => {
    const type = TYPE_ORDER.indexOf(a.type) - TYPE_ORDER.indexOf(b.type);
    if (type) return type;
    const object = String(a.object).localeCompare(String(b.object));
    if (object) return object;
    const left = a.locations?.[0]?.nodeId || '';
    const right = b.locations?.[0]?.nodeId || '';
    return String(left).localeCompare(String(right));
  });
}

export function recompile(snapshot, config, platform) {
  const design = assertDesignSets(snapshot.document, platform);
  const inventories = {};
  const compilerConfig = { ...config };
  delete compilerConfig.pairing;
  delete compilerConfig.fontSubstitutions;
  if (Object.hasOwn(config.dataContract ?? {}, 'c2')) {
    compilerConfig.dataContract = { ...config.dataContract };
    delete compilerConfig.dataContract.c2;
  }
  for (const set of design.selected) {
    inventories[set.end] = compileOnePage(snapshot.document, {
      requestedNodeId: set.id,
      config: compilerConfig,
      fileKey: snapshot.fileKey,
    });
  }
  const pairing = pairEnds({
    platform,
    pc: inventories.pc ?? null,
    mobile: inventories.mobile ?? null,
    pairingConfig: config.pairing ?? null,
  });
  return { design, inventories, pairing, problems: problemsFromInventories(inventories, pairing) };
}

function liveNodes(inv) {
  return allNodesOf(inv || {});
}

function findLiveNode(inventories, nodeId) {
  for (const inv of Object.values(inventories || {})) {
    const hit = liveNodes(inv).find((node) => node.id === nodeId);
    if (hit) return hit;
  }
  return null;
}

function collapsedName(value) {
  return String(value || '').replace(/\s+/g, ' ');
}

function answerIdentityChanged(row, inventories) {
  for (const loc of row.locations || []) {
    if (!loc?.nodeId) continue;
    const node = findLiveNode(inventories, loc.nodeId);
    if (!node) continue;
    if (loc.characters != null && textCharacters(node) !== loc.characters) return true;
    const liveName = collapsedName(String(node.name || '').split('@')[0]);
    const storedName = collapsedName(String(loc.name || '').split('@')[0]);
    if (storedName && liveName && storedName !== liveName) return true;
  }
  return false;
}

// 稳定特征键（2026-12-13 用户决定：节点变化后的答案迁移）：节点 id 在设计迭代间
// 不稳定（移动/重建即换 id），但「图层名（去 @ 标注）+ role + 祖先路径 + 端」是
// 设计意图的稳定投影；文本节点的 characters 再加一层。迁移只允许唯一匹配。
export function stableNodeKey(node, end) {
  const baseName = collapsedName(String(node.name || '').split('@')[0]);
  const ancestors = (node.ancestorNames || []).slice(1).map((name) => collapsedName(String(name).split('@')[0]));
  return JSON.stringify([end, node.role ?? null, baseName, ancestors, node.text?.characters ?? null]);
}

function stableLocationKey(loc, end) {
  return JSON.stringify([end, null, String(loc.name || '').split('@')[0], null, loc.characters ?? null]);
}

export function buildStableIndex(inventories) {
  // stableKey → 候选节点数组（跨端分开：end 参与键）；与 markStale 同口径走 liveNodes。
  const index = new Map();
  for (const [end, inv] of Object.entries(inventories || {})) {
    for (const node of liveNodes(inv)) {
      if (!node?.id || !node.name) continue;
      const key = stableNodeKey(node, end);
      if (!index.has(key)) index.set(key, []);
      index.get(key).push(node);
    }
  }
  return index;
}


function remapRefKeys(table, from, to) {
  // node:/component: 前缀键的 from→to 搬移（staticCopy/dynamicNeeded 用 node: 前缀）。
  if (!table || typeof table !== 'object') return false;
  let changed = false;
  for (const prefix of ['node:', 'component:']) {
    const oldKey = prefix + from;
    if (Object.prototype.hasOwnProperty.call(table, oldKey)) {
      const newKey = prefix + to;
      if (!Object.prototype.hasOwnProperty.call(table, newKey)) {
        table[newKey] = table[oldKey];
      }
      delete table[oldKey];
      changed = true;
    }
  }
  return changed;
}

function migrateGoneAnswers(meta, config, inventories, ownership = {}) {
  // 双阶段共享 config（同一 Figma 文件的不同 run 共用 projects/<file>-<node>/config.json）
  // 与设计迭代同构：旧答案绑的 nodeId 在本 run 清单中不存在。处理方式按稳定性分三类：
  // 1. 唯一稳定匹配 → 迁移：答案 locations 与 config.bindings 的 ref 换成新 nodeId，
  //    迁移记录写进 meta.migrations（可审计：旧 id → 新 id + 依据键）。
  // 2. 无匹配或匹配不唯一 → 原样保留：不能判定属于本 run（很可能属于另一阶段的 run，
  //    删除就是互相清空——2026-12-13 用户必修点），也避免误删真正消失的节点答案。
  // 3. 一个答案内部分位置可迁移、部分不可 → 整体不动（半迁移状态无法审计）。
  const answers = { ...(meta.answers || {}) };
  const live = new Set();
  for (const inv of Object.values(inventories || {})) {
    for (const node of liveNodes(inv)) {
      if (node?.id) live.add(node.id);
    }
  }
  const stable = buildStableIndex(inventories);
  const migrations = [...(meta.migrations || [])];
  const bindings = config.bindings && typeof config.bindings === 'object' ? { ...config.bindings } : config.bindings;
  // 任务2（2026-12-14）：staticCopy/dynamicNeeded 的 ref 键与 bindings 同步重映射——
  // 否则时间卡（data-static-or-dynamic）迁移后 key 还指旧节点，确认记录失效重新出卡。
  const staticCopyRemap = { ...(meta.staticCopy || {}) };
  const dynamicNeededRemap = { ...(meta.dynamicNeeded || {}) };
  let changed = false;
  const records = [];
  // name 键答案的重绑（2026-12-14 B 任务，语义键）：`name:<role>/<label>` 的答案
  // 业务对象是「这个按钮」不是「这个 nodeId」——跨 run 同名同 role 按钮是同一业务对象，
  // 换 run 不该重问（左 run 答过 btn/充值，右 run 的 btn/充值就是同一个）。从严条件：
  //   全部位置消失 + 每端 live 同名候选唯一 + 占用闸 + 批次级唯一。不满足就不动。
  // 节点专属键（component:/node:）不走这条通道——跨 run 挪用节点答案即 08:59 事故。
  const nameKeyedAnswers = Object.entries(answers).filter(([, row]) =>
    String(row?.componentKey || '').startsWith('name:'));
  const nameKeyedLocations = new Map();
  if (nameKeyedAnswers.length) {
    for (const [end, inv] of Object.entries(inventories || {})) {
      for (const node of liveNodes(inv)) {
        if (!node?.id || !node.name || !node.role) continue;
        const scope = String(node.scope || 'page');
        if (scope.startsWith('component')) continue;
        const semantic = 'name:' + node.role + '/' + String(node.label ?? node.name).split('@')[0];
        if (!nameKeyedLocations.has(semantic)) nameKeyedLocations.set(semantic, new Map());
        const byEnd = nameKeyedLocations.get(semantic);
        if (!byEnd.has(end)) byEnd.set(end, []);
        byEnd.get(end).push(node);
      }
    }
  }
  // 批次级目标占用表（2026-12-14 A 补强）：一个 live 节点同轮最多承接一个答案的迁移。
  // 同形多实例（如日历按钮列表）的多个源同轮收敛到同一目标时，整批对撞者都不迁——
  // 单个节点不可能同时是多个答案的唯一后裔，这是批量歧义而非唯一匹配。
  const claimedTargets = new Map();
  for (const [key, row] of Object.entries(answers)) {
    // stale 答案同样允许迁移复活（2026-12-14 B 任务：设计迭代只换 nodeId 时，
    // 旧答案被误判 stale 后若没有复活通道就会反复重发卡）。归属闸在下——
    // 跨 run 的 stale 对象没有历史证据，永远到不了迁移一步，不存在乒乓激活。
    const locs = (row.locations || []).filter((loc) => loc?.nodeId);
    if (!locs.length) continue;
    const goneLocs = locs.filter((loc) => !live.has(loc.nodeId));
    if (!goneLocs.length) continue;
    // 归属闸（2026-12-14 数据损坏修复，必修）：迁移的源必须证明属于本 run——
    // 消失位置的 nodeId 至少一个出现在本 run 历史的 inventory 里（设计迭代是
    // 同 run 内 v1→v2，旧 id 必然在更早轮次的清单中）。共享 config 的另一阶段 run
    // 的同形节点从来不在本 run 历史里，直接跳过——否则右 run 会把左 run 的答案
    // 抢绑到自己的同形节点上，两阶段乒乓互清（08:59 事故）。
    // 未提供历史（测试/直调）时按保守口径：有历史信息才迁，没有不迁。
    // name 键答案：语义重绑（归属闸不适用——它按节点谱系设计，而 name 键的合法性来自业务语义）。
    if (String(row?.componentKey || '').startsWith('name:')) {
      const semanticKey = row.componentKey;
      const byEnd = nameKeyedLocations.get(semanticKey);
      if (!byEnd) continue;
      const mapping = new Map();
      let uniqueOk = true;
      for (const loc of goneLocs) {
        if (mapping.has(loc.nodeId)) continue;
        const candidates = byEnd.get(loc.end) || [];
        if (candidates.length !== 1) { uniqueOk = false; break; }
        const target = candidates[0];
        const occupied = Object.entries(answers).some(([otherKey, other]) => otherKey !== key
          && other?.status !== 'stale'
          && (other.locations || []).some((l) => l?.nodeId === target.id));
        if (occupied) { uniqueOk = false; break; }
        const claimedBy = claimedTargets.get(target.id);
        if (claimedBy && claimedBy !== key) { uniqueOk = false; break; }
        mapping.set(loc.nodeId, { to: target.id, basis: 'name-key:' + semanticKey });
      }
      if (!uniqueOk || !mapping.size) continue;
      for (const entry of mapping.values()) claimedTargets.set(entry.to, key);
      const nextLocs = (row.locations || []).map((loc) => {
        if (!loc?.nodeId || !mapping.has(loc.nodeId)) return loc;
        const entry = mapping.get(loc.nodeId);
        return { ...loc, nodeId: entry.to, ref: loc.ref?.startsWith('node:') ? 'node:' + entry.to : loc.ref };
      });
      answers[key] = { ...row, locations: nextLocs, status: 'active' };
      changed = true;
      for (const [from, entry] of mapping) {
        records.push({ answerKey: key, cardId: row.cardId ?? null, from, to: entry.to, basis: entry.basis });
        if (bindings) {
          for (const prefix of ['node:', 'component:']) {
            const oldRef = prefix + from;
            if (Object.prototype.hasOwnProperty.call(bindings, oldRef)) {
              const newRef = prefix + entry.to;
              if (!Object.prototype.hasOwnProperty.call(bindings, newRef)) {
                bindings[newRef] = bindings[oldRef];
              }
              delete bindings[oldRef];
            }
          }
        }
        remapRefKeys(staticCopyRemap, from, entry.to);
        remapRefKeys(dynamicNeededRemap, from, entry.to);
      }
      continue;
    }
    const historyNodeIds = ownership.historyNodeIds;
    if (!(historyNodeIds instanceof Set) || !goneLocs.some((loc) => historyNodeIds.has(loc.nodeId))) continue;
    if (goneLocs.length !== locs.length) {
      // 部分存活部分消失：同一答案跨端/跨实例，消失端按同一逻辑单独尝试迁移。
    }
    const mapping = new Map();
    let allUnique = true;
    for (const loc of goneLocs) {
      if (mapping.has(loc.nodeId)) continue;
      const candidates = [];
      for (const [stableKey, nodes] of stable.entries()) {
        const [end, , name, , characters] = JSON.parse(stableKey);
        if (end !== loc.end) continue;
        if (name !== collapsedName(String(loc.name || '').split('@')[0])) continue;
        // 文本位置用 characters 加固匹配（无 characters 的位置只靠名字+祖先路径）。
        // characters 只在双方都有值时参与相等性：卡上 locations 常带展示性文案，
        // 而对象级节点（btn//modal/）在清单里没有 characters 字段，强制相等会永远匹配不上。
        if (loc.characters != null && characters != null && characters !== loc.characters) continue;
        for (const node of nodes) candidates.push({ node, stableKey });
      }
      const unique = candidates.length === 1 ? candidates[0] : null;
      if (!unique) { allUnique = false; break; }
      // 占用闸：迁移目标已被另一条有效答案的位置占用时，迁入会让两条答案同时
      // 指向同一节点，归属歧义化——不准迁（跨 run 同形节点的乒乓防护）。
      const occupied = Object.entries(answers).some(([otherKey, other]) => otherKey !== key
        && other?.status !== 'stale'
        && (other.locations || []).some((loc) => loc?.nodeId === unique.node.id));
      if (occupied) { allUnique = false; break; }
      // 批次级占用：同轮已有一个答案声明了这个目标——第二个声明者整答不迁。
      const claimedBy = claimedTargets.get(unique.node.id);
      if (claimedBy && claimedBy !== key) { allUnique = false; break; }
      mapping.set(loc.nodeId, { to: unique.node.id, basis: unique.stableKey });
    }
    if (!allUnique || !mapping.size) continue;
    for (const entry of mapping.values()) claimedTargets.set(entry.to, key);
    const nextLocs = (row.locations || []).map((loc) => {
      if (!loc?.nodeId || !mapping.has(loc.nodeId)) return loc;
      const entry = mapping.get(loc.nodeId);
      return { ...loc, nodeId: entry.to, ref: loc.ref?.startsWith('node:') ? 'node:' + entry.to : loc.ref };
    });
    // 迁移成功的答案恢复 active（以迁移为先：能唯一换绑即视为未删——2026-12-13 用户决定）。
    answers[key] = { ...row, locations: nextLocs, status: 'active' };
    changed = true;
    for (const [from, entry] of mapping) {
      records.push({ answerKey: key, cardId: row.cardId ?? null, from, to: entry.to, basis: entry.basis });
      if (bindings) {
        // node:/component: 两种键位都要迁（组件级绑定键用 component: 前缀）。
        for (const prefix of ['node:', 'component:']) {
          const oldRef = prefix + from;
          if (Object.prototype.hasOwnProperty.call(bindings, oldRef)) {
            const newRef = prefix + entry.to;
            if (!Object.prototype.hasOwnProperty.call(bindings, newRef)) {
              bindings[newRef] = bindings[oldRef];
            }
            delete bindings[oldRef];
          }
        }
      }
      remapRefKeys(staticCopyRemap, from, entry.to);
      remapRefKeys(dynamicNeededRemap, from, entry.to);
    }
  }
  if (records.length) migrations.push({ at: new Date().toISOString(), records });
  const activatedKeys = [...new Set(records.map((rec) => rec.answerKey).filter(Boolean))];
  return { answers, migrations, bindings, staticCopyRemap, dynamicNeededRemap, changed, migratedCount: records.length, activatedKeys };
}

export function markStaleAnswers(meta, inventories) {
  const live = new Set();
  for (const inv of Object.values(inventories || {})) {
    for (const node of liveNodes(inv)) {
      if (node?.id) live.add(node.id);
    }
  }
  const answers = { ...(meta.answers || {}) };
  const stale = [];
  const staticCopy = { ...(meta.staticCopy || {}) };
  const dynamicNeeded = { ...(meta.dynamicNeeded || {}) };
  const revived = [];
  for (const [key, row] of Object.entries(answers)) {
    const ids = (row.locations || []).map((item) => item.nodeId).filter(Boolean);
    if (!ids.length) continue;
    const gone = ids.every((id) => !live.has(id));
    // stale 复活（2026-12-14 B 任务）：位置重新全部 live 且身份未变的 stale 答案恢复 active。
    // 这覆盖「被另一阶段 run 陈化的本 run 对象回到本 run 视野」——节点都在，它不是噪声。
    // 身份变化（名/文案对不上）的不复活——那才是真的设计意图变了。
    if (row.status === 'stale' && !gone && !answerIdentityChanged(row, inventories)) {
      answers[key] = { ...row, status: 'active' };
      revived.push({ key, object: row.object ?? key });
      continue;
    }
    // 范围闸（2026-12-13 用户必修点）：全部位置都消失的答案，若没有任何位置在本 run
    // 清单中存活，视为不属于本 run 的对象（另一阶段 run 的节点），原样保留——不得作废、
    // 不得清 bindings。能走进 stale 的只剩「部分存活」或「迁移后仍不一致」的本 run 对象。
    // 已 stale 的卡（main 语义）即便全消失也保持 stale 不变——它已经被陈化过，与本 run
    // 的对象身份无关，不属于范围闸要保护的「active 被误伤」情形。
    if (gone && row.status !== 'stale') continue;
    if (!(gone || answerIdentityChanged(row, inventories) || row.status === 'stale')) continue;
    answers[key] = { ...row, status: 'stale' };
    stale.push({ key, object: row.object ?? key });
    for (const loc of row.locations || []) {
      if (loc.ref) {
        delete staticCopy[loc.ref];
        delete dynamicNeeded[loc.ref];
      }
      if (loc.nodeId) {
        delete staticCopy[loc.nodeId];
        delete dynamicNeeded[loc.nodeId];
      }
    }
  }
  return { answers, stale, revived, staticCopy, dynamicNeeded };
}

function reconcileDynamicNeeded(dynamicNeeded, inventories) {
  const next = { ...(dynamicNeeded || {}) };
  for (const [key, row] of Object.entries(next)) {
    const node = findLiveNode(inventories, row?.nodeId);
    if (!node) continue;
    const params = node.params || node.declaration?.params || {};
    if (typeof params.field === 'string' && params.field.trim()) delete next[key];
  }
  return next;
}

function rememberedBatchSelection(meta, fingerprint) {
  for (const row of Object.values(meta?.answers || {})) {
    if (row?.status === 'stale') continue;
    if (row.type !== 'l10n-batches') continue;
    if (row.fingerprint !== fingerprint) continue;
    if (!Array.isArray(row.value?.batches)) continue;
    return row.value.batches;
  }
  return null;
}

function resolveSavedL10nChoice(saved, options, targetLanguages) {
  if (!saved || !saved.byLang || typeof saved.byLang !== 'object') return null;
  const savedEntries = Object.entries(saved.byLang);
  if (savedEntries.length === 0) {
    const emptyMatches = (options || []).filter((opt) => opt?.byLang && Object.keys(opt.byLang).length === 0);
    return emptyMatches.length === 1 ? emptyMatches[0] : null;
  }
  const matches = (options || []).filter((opt) => opt?.byLang
    && savedEntries.every(([lang, text]) => opt.byLang[lang] === text));
  return matches.length === 1 ? matches[0] : null;
}

function l10nCardsAndResult({ snapshot, meta, texts, languages, baseLanguage = 'cn', reselectL10nBatches, inventories = {} }) {
  const questions = [];
  const problems = [];
  const translations = { matched: [], pending: [], choices: [], source: null, targetLanguages: [] };
  const targetLanguages = targetLanguagesOf(languages, baseLanguage);
  translations.targetLanguages = targetLanguages;
  if (snapshot == null) {
    // 无表三态（issue #270）：无表不是「表不存在就跳过文案门」——范围有外语目标时
    // 必须由人显式确认「本项目无翻译表」记为受控 not-claimed。未确认就出卡问人
    // （needs-input），不是静默也不是卡死；人确认后不再出卡，缺译条目照旧 fail-visible
    // 进缺译待办。没有外语目标时无表即正当形态，不出卡。
    // 只承认卡通道落定的 meta.l10n.noTable——config 顶层手写 noTable 一律无效，
    // 不给人手编辑绕过确认卡的路径（与 identifyLanguageColumns 同口径只吃 meta.l10n）。
    const state = classifyTableState({ unwrapped: null, targetLanguages, meta: meta?.l10n });
    translations.tableState = state.controlled ? 'missing' : 'missing-unconfirmed';
    if (targetLanguages.length) {
      translations.pending = texts.map((item) => ({
        ...item,
        status: 'pending',
        reason: 'no-snapshot',
        byLang: {},
        missingLanguages: [...targetLanguages],
      }));
      const resolved = resolveLangVariantPending({
        matched: translations.matched,
        pending: translations.pending,
        inventories,
        targetLanguages,
        baseLanguage,
      });
      translations.matched = resolved.matched;
      translations.pending = resolved.pending;
      if (!state.controlled) {
        questions.push({
          type: 'l10n-no-table',
          object: '翻译表',
          componentKey: 'l10n-no-table',
          locations: [],
          options: [
            { id: 'not-claimed', label: '本项目确实没有翻译表（受控无表，外语缺译全部进待办）' },
            { id: 'provide-table', label: '有翻译表——由 Agent 补抓快照后重跑 B2' },
          ],
          suggested: null,
          prompt: '范围包含外语但没有提供翻译表快照。请确认本项目是否确实没有翻译表：确认无表后按受控无表继续（外语缺译全部进开发待办），否则补抓快照。禁止在没有确认的情况下静默跳过文案门。',
          splitAllowed: false,
          fingerprint: sha256Hex({ type: 'l10n-no-table', languages: targetLanguages }),
        });
      }
    }
    return { questions, translations, problems };
  }
  const unwrapped = unwrapSnapshot(snapshot);
  if (!unwrapped) {
    problems.push(problem({
      object: '译文快照',
      missing: '已提供的译文快照无法解析为表格（需要 values 或 table.values）',
      code: 'L10N_CONFIG',
      returnTo: '工具',
    }));
    return { questions, translations, problems };
  }
  // 空表显式报错（issue #270）：整表没有数据行（空白/占位符不算内容）时严禁静默
  // 跳过文案门——这不是「语言允许为空」，是表格本身无效，必须显式失败。
  const tableState = classifyTableState({ unwrapped, targetLanguages, meta: meta?.l10n });
  translations.tableState = tableState.state;
  if (tableState.state === 'empty') {
    problems.push(problem({
      object: '翻译表',
      missing: '翻译表为空：整表没有任何数据行。空表不能静默跳过文案门，请提供真实翻译表或改走受控无表确认。',
      code: 'L10N_EMPTY_TABLE',
      returnTo: '工具',
    }));
    return { questions, translations, problems };
  }
  if (tableState.state === 'invalid') {
    problems.push(problem({
      object: '翻译表行级元数据',
      missing: tableState.reason || 'rowMeta 不合法',
      code: 'L10N_CONFIG',
      returnTo: '工具',
    }));
    return { questions, translations, problems };
  }
  const rowMetaCheck = validateRowMeta(unwrapped.rowMeta, unwrapped.values);
  translations.source = unwrapped.source || null;
  const identified = identifyLanguageColumns(unwrapped.values, meta.l10n, { targetLanguages, multiSheet: unwrapped.multiSheet === true });
  if (!identified.ok) {
    if (identified.reason) {
      problems.push(problem({
        object: '翻译表语言列',
        missing: identified.reason,
        code: 'L10N_CONFIG',
        returnTo: '工具',
      }));
    }
    const headerRows = identified.autoSegments?.length
      ? identified.autoSegments.map((seg) => seg.row)
      : [0];
    const prompt = identified.absentInSnapshot?.length
      ? `当前范围包含最新快照表头未识别到的目标语种（${identified.absentInSnapshot.join('、')}）。请先更新含对应语言列的翻译表快照，或在下方人工指定对应列。`
      : identified.missingTargetLanguages?.length
        ? (identified.segmented
          ? `当前范围新增已确认列布局未覆盖的目标语种（${identified.missingTargetLanguages.join('、')}），已重新扫描最新快照表头。请对每段表头标注各列语言（认不出的列标记 skip）；同一语言占两列的保留两列。`
          : `当前范围新增已确认列布局未覆盖的目标语种（${identified.missingTargetLanguages.join('、')}），已重新扫描最新快照表头。请确认本次使用的语言列。`)
        : (identified.segmented
          ? '表头按段识别，无法唯一确认。请对每段表头标注各列语言（认不出的列标记 skip）；同一语言占两列的保留两列。'
          : '表头语言列无法唯一识别，请确认每列对应哪种语言（同一语言多列请勾选本次使用的列）。');
    const priorColumnMeta = new Map();
    for (const col of meta.l10n?.columns || []) {
      if (!col || col.skip || !Number.isInteger(col.index) || !col.lang) continue;
      const row = Number.isInteger(col.row) ? col.row : 0;
      const extras = {};
      if (col.allowEmpty === true) extras.allowEmpty = true;
      if (Array.isArray(col.fallback) && col.fallback.length) extras.fallback = [...col.fallback];
      if (Object.keys(extras).length) priorColumnMeta.set(`${row}:${col.index}:${col.lang}`, extras);
    }
    const withPriorColumnMeta = (opt) => {
      const extras = priorColumnMeta.get(`${opt.row ?? 0}:${opt.index}:${opt.lang}`);
      return extras ? { ...opt, ...extras } : opt;
    };
    questions.push({
      type: 'l10n-columns',
      object: '翻译表语言列',
      componentKey: 'l10n-columns',
      locations: [],
      options: [
        ...(identified.autoSegments ?? []).flatMap((seg) => seg.columns.flatMap((col) => col.indices.map((index) => withPriorColumnMeta({
          id: `col-${seg.row}-${index}`,
          lang: col.lang,
          header: col.header,
          index,
          row: seg.row,
          // sheetRow 是 1-based 飞书行号（row 是 0-based values 索引），卡片展示用。
          sheetRow: seg.row + 1,
        })))),
        ...identified.columns.map((col) => withPriorColumnMeta({ id: `col-0-${col.index}`, lang: col.lang, header: col.header, index: col.index, row: 0 })),
        ...identified.unknown.map((col) => ({ id: `col-${col.row ?? 0}-${col.index}`, lang: null, header: col.header, index: col.index, row: col.row ?? 0 })),
        ...identified.duplicates.flatMap((row) => row.columns.map((col) => ({
          id: `col-0-${col.index}`,
          lang: row.lang,
          header: col.header,
          index: col.index,
          row: 0,
          duplicate: true,
        }))),
      ],
      suggested: null,
      prompt,
      splitAllowed: false,
      fingerprint: sha256Hex({
        type: 'l10n-columns',
        headers: headerRows.map((row) => unwrapped.values[row] ?? []),
        ...(targetLanguages.length ? { targetLanguages: [...targetLanguages].sort() } : {}),
      }),
      ...(identified.missingTargetLanguages?.length ? { missingTargetLanguages: identified.missingTargetLanguages } : {}),
      ...(identified.absentInSnapshot?.length ? { absentInSnapshot: identified.absentInSnapshot } : {}),
    });
    return { questions, translations, problems };
  }
  const batches = detectBatches(unwrapped.values, identified.columns);
  const titleBatches = batches.filter((batch) => Number.isInteger(batch.row));
  const needsPick = titleBatches.some((batch) => batch.maybeBody) || titleBatches.length > 1;
  const batchFingerprint = sha256Hex({ type: 'l10n-batches', batches: titleBatches });
  const rememberedBatches = rememberedBatchSelection(meta, batchFingerprint);
  if (needsPick && (rememberedBatches == null || reselectL10nBatches === true)) {
    const previous = rememberedBatches == null ? '尚未选择'
      : rememberedBatches.length ? `原选择：${rememberedBatches.join('、')}` : '原选择：空选';
    questions.push({
      type: 'l10n-batches',
      object: '翻译表段落',
      componentKey: 'l10n-batches',
      locations: [],
      options: titleBatches.map((batch) => ({
        id: batch.id,
        // 内部 end 含末行，展示时换成飞书行号并跳过标题。
        label: `${rememberedBatches?.includes(batch.id) ? '【原选】' : ''}${batch.title}${batch.maybeBody ? '（可能是正文）' : ''}｜第 ${batch.row + 1} 行起（该行标题排除），${batch.end > batch.row ? `纳入第 ${batch.row + 2}–${batch.end + 1} 行` : '后续无数据行'}`,
        start: batch.start,
        end: batch.end,
        maybeBody: Boolean(batch.maybeBody),
      })),
      suggested: null,
      prompt: `${previous}。勾选后排除标题，纳入其后到下个候选前或表尾的行（飞书行号从 1 开始，跳过表头）。至少选一段时也纳入首个候选前的数据。未勾选的“可能是正文”单格行不是段落边界，不会截断前一个已选段的正文，其自身仍可作正文参与匹配。空选只保留这些单行，不读取整表。确认后按新范围重新匹配，可能出现待翻译或同句多译卡。`,
      splitAllowed: false,
      fingerprint: batchFingerprint,
    });
    return { questions, translations, problems };
  }
  const selectedIds = rememberedBatches != null
    ? rememberedBatches
    : batches.map((batch) => batch.id);
  // 槽位豁免集合（issue #270）：语言列确认里显式声明 allowEmpty 的语言空槽不计缺译。
  const emptyAllowed = emptyAllowedLanguages(identified.columns, identified.segments ?? null);
  const matched = matchTranslations({
    values: unwrapped.values,
    columns: identified.columns,
    segments: identified.segments ?? null,
    batches,
    selectedBatchIds: selectedIds,
    texts,
    targetLanguages,
    emptyAllowed,
    rowMeta: rowMetaCheck.ok ? rowMetaCheck.meta : null,
  });
  if (!matched.ok) {
    problems.push(problem({
      object: '译文匹配',
      missing: matched.reason || '译文匹配失败',
      code: 'L10N_CONFIG',
      returnTo: '工具',
    }));
    return { questions, translations, problems };
  }
  const chosen = meta.l10n?.choices || {};
  for (const item of matched.choices || []) {
    const key = `l10n-choice:${item.end}:${item.nodeId}`;
    const saved = chosen[key];
    const still = resolveSavedL10nChoice(saved, item.options || [], targetLanguages);
    if (still) {
      // 豁免语言空槽不计缺译：choice 落定与自动匹配同口径（issue #270）。
      // 行级豁免（rowMeta.allowEmpty）与列级豁免并集，与 matchTranslations 的
      // applyClassified 同源；rowMeta 未确认标记同样必须传播——落定不洗白临时表。
      const rows = still.rows || saved.rows;
      const mergedEmptyAllowed = (() => {
        const rowLevel = new Set();
        if (rowMetaCheck?.ok && Array.isArray(rows)) {
          for (const row of rows) {
            const entry = rowMetaCheck.meta[row];
            if (Array.isArray(entry?.allowEmpty)) for (const lang of entry.allowEmpty) rowLevel.add(lang);
          }
        }
        if (!rowLevel.size) return emptyAllowed;
        const merged = new Set(emptyAllowed ? [...emptyAllowed] : []);
        for (const lang of rowLevel) merged.add(lang);
        return merged;
      })();
      const exempted = targetLanguages.filter((lang) => mergedEmptyAllowed.has(lang)
        && !(typeof still.byLang?.[lang] === 'string' && still.byLang[lang].trim()));
      const effectiveTargets = exempted.length ? targetLanguages.filter((lang) => !exempted.includes(lang)) : targetLanguages;
      const classified = classifyCompleteness(still.byLang, effectiveTargets);
      const unconfirmed = rowMetaCheck?.ok ? unconfirmedMarkFor(rows, rowMetaCheck.meta) : null;
      const extras = {
        ...(exempted.length ? { allowEmpty: [...exempted].sort() } : {}),
        ...(unconfirmed ? { confirmed: false, sourceVersion: unconfirmed.sourceVersion ?? null } : {}),
      };
      if (classified.kind === 'complete' || classified.kind === 'partial') {
        matched.matched.push({
          ...item,
          status: 'matched',
          byLang: classified.byLang,
          missingLanguages: classified.missingLanguages,
          basis: still.basis || saved.basis,
          rows,
          ...extras,
        });
      }
      if (classified.missingLanguages.length) {
        matched.pending.push({
          ...item,
          status: 'pending',
          byLang: classified.byLang,
          missingLanguages: classified.missingLanguages,
          basis: still.basis || saved.basis,
          rows,
          ...extras,
        });
      }
      continue;
    }
    questions.push({
      type: 'l10n-choice',
      object: item.characters.slice(0, 40),
      componentKey: key,
      locations: [{ end: item.end, section: item.section, nodeId: item.nodeId, name: item.name }],
      options: item.options.map((opt, index) => ({ id: `opt-${index}`, ...opt })),
      suggested: null,
      prompt: '同一句在所选段落里有多种译法，请选本次使用的译文。',
      splitAllowed: false,
      fingerprint: sha256Hex({ type: 'l10n-choice', nodeId: item.nodeId, options: item.options }),
    });
  }
  const resolvedPending = resolveLangVariantPending({
    matched: matched.matched,
    pending: matched.pending,
    inventories,
    targetLanguages,
    baseLanguage,
  });
  matched.matched = resolvedPending.matched;
  matched.pending = resolvedPending.pending;
  translations.matched = matched.matched;
  translations.pending = matched.pending;
  translations.choices = matched.choices;
  translations.columns = identified.columns;
  translations.batches = batches;
  translations.selectedBatchIds = selectedIds;
  if (emptyAllowed.size) translations.allowEmptyLanguages = [...emptyAllowed].sort();
  return { questions, translations, problems };
}

function textsByLangFrom(translations) {
  const out = {};
  for (const row of translations.matched || []) {
    for (const [lang, text] of Object.entries(row.byLang || {})) {
      out[lang] = `${out[lang] || ''}${text}`;
    }
  }
  return out;
}

export function collectB2({
  snapshot,
  scope,
  config,
  l10nSnapshot = null,
  reselectL10nBatches = false,
  configDir = null,
  fontDiscovery,
  priorNodeIds = null,
} = {}) {
  const working = structuredClone(config || {});
  if (working.bindings) {
    for (const key of Object.keys(working.bindings)) {
      const value = working.bindings[key];
      const onlyMotion = value && typeof value === 'object' && Object.keys(value).every((field) => field === 'motion');
      if (onlyMotion && !key.startsWith('node:') && !key.startsWith('component:')) delete working.bindings[key];
    }
  }

  const first = recompile(snapshot, working, scope.platform);
  const linkPatch = autoLinks(first.inventories, working);
  if (linkPatch.added.length && object(linkPatch.links)) working.links = linkPatch.links;
  const motionPatch = autoMotions(first.inventories, working);
  if (motionPatch.applied.length) {
    working.motions = motionPatch.motions;
    working.bindings = motionPatch.bindings;
    for (const key of Object.keys(working.bindings)) {
      const value = working.bindings[key];
      const onlyMotion = value && typeof value === 'object' && Object.keys(value).every((field) => field === 'motion');
      if (onlyMotion && !key.startsWith('node:') && !key.startsWith('component:')) delete working.bindings[key];
    }
  }

  let compiled = recompile(snapshot, working, scope.platform);
  const meta = metaOf(working);
  // 节点变化后的答案迁移（2026-12-13 用户决定）：先于 stale 判定执行——能唯一迁的
  // 直接换绑新 nodeId（含 bindings 改写与审计记录），迁不动的全消失位置由范围闸原样保留。
  const migration = migrateGoneAnswers(meta, working, compiled.inventories, { historyNodeIds: priorNodeIds });
  if (migration.changed) {
    working.meta = {
      ...meta,
      answers: migration.answers,
      migrations: migration.migrations,
      staticCopy: migration.staticCopyRemap ?? meta.staticCopy,
      dynamicNeeded: migration.dynamicNeededRemap ?? meta.dynamicNeeded,
    };
    if (migration.bindings) working.bindings = migration.bindings;
    compiled = recompile(snapshot, working, scope.platform);
  }
  const metaAfterMigration = metaOf(working);
  const stale = markStaleAnswers(metaAfterMigration, compiled.inventories);
  if (stale.stale.length) {
    working.meta = {
      ...metaAfterMigration,
      answers: stale.answers,
      staticCopy: stale.staticCopy,
      dynamicNeeded: stale.dynamicNeeded,
    };
    if (working.bindings) {
      for (const row of stale.stale) {
        const answer = stale.answers[row.key];
        for (const loc of answer?.locations || []) {
          if (loc.ref) delete working.bindings[loc.ref];
        }
      }
    }
    compiled = recompile(snapshot, working, scope.platform);
  } else if (Object.keys(metaAfterMigration).length) {
    working.meta = {
      ...metaAfterMigration,
      answers: stale.answers,
      staticCopy: stale.staticCopy ?? meta.staticCopy,
      dynamicNeeded: stale.dynamicNeeded ?? meta.dynamicNeeded,
    };
  }

  // 复活绑定重建（2026-12-14 B 任务）：stale 陈化会清掉 loc.ref 的 bindings，
  // 复活恢复 active 后必须把答案 value 对应的效果绑回去——否则答案活着但失效，
  // 等于没答。重建只覆盖答案类型能唯一定值的两类（button-action / language-visibility），
  // 其余类型保守不建（宁缺毋滥，错绑比缺绑难查）。重建记录进 meta.migrations 可审计。
  const rebuildKeys = [...new Set([
    ...(stale.revived || []).map((item) => item.key),
    ...(migration.activatedKeys || []),
  ])];
  if (rebuildKeys.length) {
    if (!working.bindings) working.bindings = {};
    const rebuildRecords = [];
    for (const rebuildKey of rebuildKeys) {
      const item = { key: rebuildKey };
      const answer = stale.answers[item.key] ?? migration.answers?.[item.key];
      const value = answer?.value;
      if (!value || typeof value !== 'object') continue;
      for (const loc of answer.locations || []) {
        if (!loc?.nodeId) continue;
        const ref = 'node:' + loc.nodeId;
        // 任务2（2026-12-14）：时间卡类答案的 staticCopy/dynamicNeeded 同步重建——
        // stale 陈化把这些 key 删了，只复活 status 等于答案活着但确认记录没了，
        // 时间卡会重新出卡（打包 worker 实跑发现）。
        if (answer.type === 'data-static-or-dynamic') {
          if (!working.meta.staticCopy) working.meta.staticCopy = {};
          if (!working.meta.dynamicNeeded) working.meta.dynamicNeeded = {};
          if (value.choice === 'static' && loc.characters != null && !Object.prototype.hasOwnProperty.call(working.meta.staticCopy, ref)) {
            working.meta.staticCopy[ref] = { at: new Date().toISOString(), cardId: answer.cardId ?? null, characters: loc.characters };
            rebuildRecords.push({ answerKey: item.key, ref, action: 'static-copy-rebuilt' });
          } else if (value.choice === 'dynamic' && !Object.prototype.hasOwnProperty.call(working.meta.dynamicNeeded, ref)) {
            working.meta.dynamicNeeded[ref] = {
              at: new Date().toISOString(),
              cardId: answer.cardId ?? null,
              end: loc.end ?? null,
              section: loc.section ?? null,
              nodeId: loc.nodeId,
              object: answer.object ?? null,
              missing: '会变的数据须在稿上补 @field 声明，不能用配置代替',
            };
            rebuildRecords.push({ answerKey: item.key, ref, action: 'dynamic-needed-rebuilt' });
          }
        }
        if (answer.type === 'button-action' && value.choice === 'open-link') {
          working.bindings[ref] = { ...(working.bindings[ref] || {}), action: { type: 'open-link', key: value.linkKey ?? null, url: value.url ?? null } };
          rebuildRecords.push({ answerKey: item.key, ref, action: 'binding-rebuilt-open-link', linkKey: value.linkKey ?? null });
        } else if (answer.type === 'language-visibility' && Array.isArray(value.hiddenInLocales)) {
          working.bindings[ref] = { ...(working.bindings[ref] || {}), visibility: { hiddenInLocales: value.hiddenInLocales } };
          rebuildRecords.push({ answerKey: item.key, ref, action: 'binding-rebuilt-visibility' });
        }
      }
    }
    if (rebuildRecords.length) {
      const migrations = [...((working.meta || metaAfterMigration).migrations || [])];
      migrations.push({ at: new Date().toISOString(), kind: 'revival-binding-rebuild', records: rebuildRecords });
      working.meta = { ...(working.meta || metaAfterMigration), migrations };
    }
    compiled = recompile(snapshot, working, scope.platform);
  }

  const reusedFonts = autoReuseFonts(working.fonts, compiled.inventories, configDir, scope.languages, scope.baseLanguage, working.fontSubstitutions);
  if (!isDeepStrictEqual(reusedFonts, working.fonts)) {
    working.fonts = reusedFonts;
    compiled = recompile(snapshot, working, scope.platform);
  }

  if (!working.meta) working.meta = { ...meta };
  working.meta.dynamicNeeded = reconcileDynamicNeeded(working.meta.dynamicNeeded || {}, compiled.inventories);
  const splitKeys = new Set(meta.splitKeys || []);
  const liveMeta = working.meta || {};
  const button = buildButtonQuestions(compiled.inventories, {
    answeredKeys: answeredKeysFromMeta(liveMeta, 'button-action'),
    splitKeys,
    crossEnd: meta.crossEnd || {},
  });
  const carousel = buildCarouselQuestions(compiled.inventories);
  const tabs = buildTabQuestions(compiled.inventories);
  const structureDesign = [...(carousel.designProblems || []), ...(tabs.designProblems || [])];
  const structureIds = new Set(structureDesign.map((item) => item.nodeId).filter(Boolean));
  // 按钮卡覆盖的节点：答完卡就应有动作（含预留外链），不再重复报 ACTION_MISSING。
  const clickCardIds = new Set();
  for (const card of button.questions || []) {
    for (const loc of card.locations || []) {
      if (loc.nodeId) clickCardIds.add(loc.nodeId);
      if (loc.ref) clickCardIds.add(String(loc.ref).replace(/^node:/, ''));
    }
  }
  const pageClickIds = new Set();
  for (const end of ['pc', 'mobile']) {
    for (const node of clickNodes(compiled.inventories[end])) {
      const scope = node.scope || 'page';
      if (scope === 'page' || String(scope).startsWith('modal')) pageClickIds.add(node.id);
    }
  }
  const orphanPagination = !(carousel.questions || []).length
    ? (compiled.problems || []).filter((item) => item.code === 'PAGINATION' && !structureIds.has(item.nodeId))
    : [];
  const wizard = dynamicNamingRound(snapshot, scope, working, compiled.design.selected);
  const data = buildDataHintQuestions(compiled.inventories, {
    confirmedRefs: new Set([
      ...wizard.covered,
      ...Object.keys(liveMeta.staticCopy || {}),
      ...Object.keys(liveMeta.dynamicNeeded || {}),
    ]),
  });
  const texts = collectCopyTexts(compiled.inventories, {
    languages: scope.languages,
    baseLanguage: scope.baseLanguage,
  });
  const l10n = l10nCardsAndResult({
    snapshot: l10nSnapshot,
    reselectL10nBatches,
    meta: liveMeta,
    texts,
    languages: scope.languages,
    baseLanguage: scope.baseLanguage,
    inventories: compiled.inventories,
  });
  const discovery = discoverFonts({ inventories: compiled.inventories, languages: scope.languages, baseLanguage: scope.baseLanguage, configDir, fontDiscovery,
    fonts: working.fonts, substitutions: working.fontSubstitutions, translations: l10n.translations, rejected: liveMeta.fontRejections, fontMapRevisions: liveMeta.fontMapRevisions });
  if (!isDeepStrictEqual(discovery.fonts, working.fonts)) {
    working.fonts = discovery.fonts;
    compiled = recompile(snapshot, working, scope.platform);
  }
  const fonts = buildFontQuestions(compiled.inventories, {
    languages: scope.languages,
    baseLanguage: scope.baseLanguage,
    fonts: working.fonts,
    substitutions: working.fontSubstitutions,
    answeredFaces: answeredKeysFromMeta(liveMeta, 'font-map'),
    discovery,
  });
  const fontCheck = checkFontFiles({
    inventories: compiled.inventories,
    languages: scope.languages,
    baseLanguage: scope.baseLanguage,
    fonts: working.fonts,
    configDir,
    translations: l10n.translations,
    substitutions: working.fontSubstitutions ?? null,
    fontMapRevisions: liveMeta.fontMapRevisions,
  });
  let c2 = compiledC2Declarations(compiled.inventories, working, scope);
  if (c2.expired && !c2.hasObjects && c2.faults.length === 1 && Object.values(compiled.inventories).length > 0
    && Object.values(compiled.inventories).every((inventory) => inventory.ok)) {
    delete working.dataContract.c2;
    c2 = compiledC2Declarations(compiled.inventories, working, scope);
  }
  const obligations = deriveObligations({ inventories:compiled.inventories, scope, config:working });
  // 人工指定 locale 的语言行：义务层已把动作确认为 open-link（url:null），
  // compile 由于文字不在自称表不给 implicitClick，ACTION_MISSING 是假阳性，必须豁免。
  const manualLocaleNodeIds = new Set();
  for (const row of obligations.obligations ?? []) {
    const isManual = row.kind === 'variant-action' && row.status === 'determined'
      && row.contract?.action?.type === 'open-link' && row.contract.action.language;
    const isLifted = row.kind === 'language-action' && row.status === 'determined' && row.evidence?.manualLocale;
    for (const extra of row.evidence?.extraNodes || []) manualLocaleNodeIds.add(extra.id);
    if (isManual || isLifted) {
      for (const inv of Object.values(compiled.inventories)) {
        for (const node of clickNodes(inv)) {
          if (flattenedRef(row.evidence?.owner?.id ?? '', row.subject?.id ?? '').id === node.id) manualLocaleNodeIds.add(node.id);
          if (row.subject?.id === node.id) manualLocaleNodeIds.add(node.id);
        }
      }
    }
  }

  const dataContract = buildDataContractResult({
    inventories: compiled.inventories,
    config: working,
    languages: scope.languages,
    baseLanguage: scope.baseLanguage,
    c2: c2.contract,
    obligations,
  });
  // 外语闸分流（2026-12-14 追加任务1）：FONT_GLYPH/FONT_FILE 等外语字形问题与
  // LANG_VARIANT_MISSING 外语变体问题不拦简中链——它们只在 E 多语言阶段才是硬闸。
  // lang 为 baseLanguage（或没有 lang 字段的结构性问题）留在 B；带外语 lang 的分流进
  // working.meta.localeGatePending，E 入口统一拦。绝不静默丢弃：E 入口没消费到就报错。
  const fontBlockersAll = [...fontCheck.blockers.map((item) => {
    const missing = item.code === 'FONT_UNSET' && discovery.missing.find((row) => row.key === item.object && row.lang === item.lang);
    return missing ? { ...item, ...missing, missing: formatFontGap(missing) } : item;
  }), ...discovery.blockers];
  const isLocaleGateItem = (item) => {
    if (!item.lang) return false;
    return item.lang !== (scope.baseLanguage || 'cn');
  };
  const localeGatePending = fontBlockersAll.filter(isLocaleGateItem);
  const fontBlockers = fontBlockersAll.filter((item) => !isLocaleGateItem(item));
  const fontDesign = fontBlockers.filter((item) => item.returnTo === '设计稿').map((item) => problem({
    end: item.locations?.[0]?.end ?? null,
    section: item.locations?.[0]?.section ?? null,
    nodeId: item.locations?.[0]?.nodeId ?? null,
    object: item.object,
    missing: item.missing,
    code: item.code,
    returnTo: '设计稿',
  }));
  const fontBlocking = fontBlockers.filter((item) => item.returnTo !== '设计稿').map((item) => problem({
    end: item.locations?.[0]?.end ?? null,
    section: item.locations?.[0]?.section ?? null,
    nodeId: item.locations?.[0]?.nodeId ?? null,
    object: item.object,
    missing: item.missing,
    code: item.code,
    returnTo: 'B2',
  }));
  const langVariantsAll = missingLangVariants(compiled.inventories, scope.languages);
  // 外语变体缺失同样分流：missing 全部是非基础语言时进 E 闸，含 cn 的留 B（不太可能但防御）。
  const baseLang = scope.baseLanguage || 'cn';
  const langVariants = langVariantsAll.filter((item) => (item.missing || '').includes(baseLang));
  const langVariantsDeferred = langVariantsAll.filter((item) => !(item.missing || '').includes(baseLang));

  // 已答不再发卡（2026-12-14 B 任务）：active 的 language-visibility 答案，
  // 其 locations 的 ref 键集合传给 answeredRefs。跨 run 的对象在右 run 清单里
  // 对不上节点，不影响本 run 的判定。
  const visibilityAnsweredRefs = new Set();
  for (const row of Object.values(liveMeta.answers || {})) {
    if (row?.status === 'stale') continue;
    if (row.type !== 'language-visibility') continue;
    for (const loc of row.locations || []) {
      if (loc?.nodeId) visibilityAnsweredRefs.add('node:' + loc.nodeId);
      if (loc?.ref) visibilityAnsweredRefs.add(loc.ref);
    }
  }
  const visibility = buildVisibilityQuestions(compiled.inventories, { baseLanguage: scope.baseLanguage, answeredRefs: visibilityAnsweredRefs });
  const rawQuestions = sortQuestions([
    ...visibility.questions,
    ...obligationCards(obligations),
    ...l10n.questions,
    ...button.questions,
    ...(carousel.questions || carousel),
    ...(tabs.questions || tabs),
    ...c2.questions,
    ...discovery.questions,
    ...fonts.questions,
    ...data,
    ...wizard.questions,
    ...dataContract.questions,
  ]);
  let questions = numberCards(rawQuestions);

  const designProblems = [
    ...compiled.problems.filter((item) => item.returnTo === '设计稿'),
    ...langVariants.map((item) => problem({
      end: item.locations?.[0]?.end ?? null,
      section: item.locations?.[0]?.section ?? null,
      nodeId: item.locations?.[0]?.nodeId ?? null,
      object: item.object,
      missing: item.missing,
      code: item.code,
      returnTo: '设计稿',
    })),
    ...Object.values(liveMeta.dynamicNeeded || {}).map((item) => problem({
      end: item.end ?? null,
      section: item.section ?? null,
      nodeId: item.nodeId ?? null,
      object: item.object,
      missing: item.missing,
      code: 'FIELD_DECLARATION',
      returnTo: '设计稿',
    })),
    ...structureDesign.map((item) => problem({
      end: item.end ?? null,
      section: item.section ?? null,
      nodeId: item.nodeId ?? null,
      object: item.object,
      missing: item.missing,
      code: item.object?.startsWith('tab/') ? 'RELATION_MISSING' : 'PAGINATION',
      returnTo: '设计稿',
    })),
    ...fontDesign,
    ...dataContract.problems.filter((item) => item.code !== 'STATE_MAPPING').map((item) => problem({
      end: item.locations?.[0]?.end ?? null,
      section: item.locations?.[0]?.section ?? null,
      nodeId: item.locations?.[0]?.nodeId ?? null,
      object: item.object,
      missing: item.missing,
      code: item.code,
      returnTo: '设计稿',
    })),
    ...orphanPagination.map((item) => problem({
      end: item.end ?? null,
      section: item.section ?? null,
      nodeId: item.nodeId ?? null,
      object: item.object,
      missing: item.missing || '轮播分页合同无法建立，因 switch 缺少 list/面板结构',
      code: 'PAGINATION',
      returnTo: '设计稿',
    })),
  ];

  const toolProblems = [
    ...compiled.problems.filter((item) => item.returnTo === '工具').map((item) => problem({
      end: item.end ?? null,
      section: item.section ?? null,
      nodeId: item.nodeId ?? null,
      object: item.object || item.code,
      missing: item.nodeId == null && /^TARGET/.test(item.code || '')
        ? `配置 bindings 解析失败：${item.missing}`
        : item.missing,
      impact: item.impact,
      code: item.code,
      returnTo: '工具',
    })),
    ...(l10n.problems || []),
    ...(dataContract.dataCheck.status === 'fail' ? [problem({
      object: '数据样例检查',
      missing: (dataContract.dataCheck.issues || []).map((item) => item.message).join('; ') || '样例与字段合同不一致',
      code: 'DATA_CHECK',
      returnTo: '工具',
    })] : []),
  ];

  const designContracts = extractDesignContracts({
    inventories: compiled.inventories,
    l10nSnapshot,
  });
  const copyShortenList = buildCopyShortenList({
    inventories: compiled.inventories,
    translations: l10n.translations,
  });
  const todos = [];
  todos.push(...aggregateLinkTodos(compiled.inventories, obligations));
  todos.push(...socialIdentityTodos(obligations));
  todos.push(...pendingTranslationTodos(l10n.translations.pending, l10n.translations.targetLanguages));
  if (copyShortenList.flaggedCount > 0) {
    todos.push({
      kind: 'copy-shorten-review',
      blocking: false,
      count: copyShortenList.flaggedCount,
      summary: `有 ${copyShortenList.flaggedCount} 条外语译文估算缩字低于字号底线，请人工改短（不自动缩字或截断）`,
    });
  }
  const style = linkKeyStyle(linkKeysInInventories(compiled.inventories));
  if (style.mixed) {
    todos.push({
      kind: 'link-key-mixed',
      blocking: false,
      message: '同稿链接名中英混用',
      keys: style.keys,
    });
  }
  for (const row of stale.stale) {
    todos.push({ kind: 'stale-answer', blocking: false, ...row });
  }
  for (const row of motionPatch.skipped || []) {
    todos.push(row);
  }

  const b2Problems = [
    ...Object.entries(wizard.outputs).flatMap(([end, output]) => {
      if (output.preflight.ok && !output.plan?.entries.length && !output.manualActions.length) return [];
      const missing = output.preflight.ok
        ? '请按改名清单写回 Figma，再更新 B1 并复查 B2'
        : output.preflight.diagnostics.map(row => row.message).join('、');
      return [problem({ end, object: '动态数据标注', missing, code: 'DYNAMIC_NAMING', returnTo: 'B2' })];
    }),
    ...c2.faults.map((item) => problem({ end: item.end, nodeId: item.nodeId, object: 'C2 制作声明', missing: item.message, code: 'C2_DECLARATION', returnTo: 'B2' })),
    ...compiled.problems.filter((item) => {
      if (item.returnTo !== 'B2') return false;
      if (item.code === 'PAGINATION' && (!(carousel.questions || []).length || structureIds.has(item.nodeId))) return false;
      if (item.code === 'RELATION_MISSING' && (structureIds.has(item.nodeId) || (item.nodeId && !pageClickIds.has(item.nodeId)))) return false;
      if (item.code === 'ACTION_MISSING' && item.nodeId && !pageClickIds.has(item.nodeId)) return false;
      if (item.code === 'ACTION_MISSING' && item.nodeId && clickCardIds.has(item.nodeId)) return false;
      if (item.code === 'ACTION_MISSING' && item.nodeId && manualLocaleNodeIds.has(item.nodeId)) return false;
      return true;
    }),
    ...fontBlocking,
  ];
  const problems = [
    ...b2Problems,
    ...designProblems,
    ...toolProblems,
  ];
  const hasB2Block = problems.some((item) => item.returnTo === 'B2');
  const hasToolBlock = problems.some((item) => item.returnTo === '工具');
  const hasDesign = problems.some((item) => item.returnTo === '设计稿');
  const fatalDesign = fatalDesignProblems(problems);
  let result = 'pass';
  if (fatalDesign.length) {
    questions = [];
    result = 'fail';
  } else if (questions.length > 0 || hasB2Block) result = 'needs-input';
  else if (hasToolBlock || hasDesign) result = 'fail';

  return {
    workingConfig: working,
    inventories: compiled.inventories,
    pairing: compiled.pairing,
    questions,
    obligations,
    dynamicNaming: wizard.outputs,
    translations: l10n.translations,
    todos,
    problems,
    result,
    auto: { links: linkPatch.added, motions: motionPatch.applied },
    stale: stale.stale,
    migrations: migration.migrations,
    fontBlockers,
    fontInputs: fontCheck.fontInputs,
    localeGatePending: [
      ...localeGatePending.map((item) => ({ kind: 'font', code: item.code, lang: item.lang, object: item.object, missing: item.missing, locations: item.locations })),
      ...langVariantsDeferred.map((item) => ({ kind: 'lang-variant', code: 'LANG_VARIANT_MISSING', object: item.object, missing: item.missing, locations: item.locations })),
    ],
    designProblems,
    fatalDesign,
    fontAudit: buildFontAudit({
      scope,
      fonts: working.fonts,
      fontCheck,
      inventories: compiled.inventories,
      languages: scope.languages,
      baseLanguage: scope.baseLanguage,
    }),
    dataContract: dataContract.contract,
    sampleIndex: dataContract.sampleIndex,
    dataCheck: dataContract.dataCheck,
    designContracts,
    copyShortenList,
  };
}
