/**
 * 真稿交接：校验 ready 清单并打做页包。
 * 稿上有哪一端就装哪一端：--pc / --mobile 可只给一端，manifest.ends 写明。
 * 两端都在时行为与成对包相同。本仓不打 green-draft。
 * 未规范稿流程已废弃，本仓不打 green-draft、不写回判断包。
 * 已给的每一端都是 ready 时 completeness 只核索引/前缀类/determined 前缀写入，不跑 draft 形态发现（issue #31）。
 * 另接 auditDeclaredStructure：前缀已说死的结构错误直接拒包。
 * 切图 PNG 不进包；manifest.assets 只列 sliceExport 与 node id，做页自导。
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync, cpSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { INVENTORY_SCHEMA, INVENTORY_STATUSES, INVENTORY_ROLES, CROSS_END_MODULE_ROLES, SLICE_EXPORT, determinedReadyFieldProblems, sliceExportMatches, needsSliceExport } from "../../spec/inventory.mjs";
import { auditLikeCli } from "../scripts/check-draft-asset-completeness.mjs";
import { allNodesOf, auditDeclaredStructure } from "./inventory.mjs";

export const HANDOFF_SCHEMA = "handoff/v1";
export const AUTO_ONE_PAGE_WORKFLOW = "auto-one_page";

function validateWorkflowMetadata(workflow) {
  if (workflow == null) return [];
  const problems = [];
  if (typeof workflow !== "object" || Array.isArray(workflow)) {
    problems.push("manifest.workflow 必须是对象");
    return problems;
  }
  if (workflow.name !== AUTO_ONE_PAGE_WORKFLOW) problems.push("manifest.workflow.name 必须是 " + AUTO_ONE_PAGE_WORKFLOW);
  if (typeof workflow.scopeRef !== "string" || !workflow.scopeRef.trim()) problems.push("manifest.workflow.scopeRef 必须是非空字符串");
  if (typeof workflow.sourceQualificationRef !== "string" || !workflow.sourceQualificationRef.trim()) problems.push("manifest.workflow.sourceQualificationRef 必须是非空字符串");
  return problems;
}
const GREEN_DRAFT_REDIRECT =
  "本仓只打 ready 交接包。未规范稿流程已废弃，不打 green-draft / 判断包写回";

function optArg(argv, name) {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] && !String(argv[i + 1]).startsWith("--") ? argv[i + 1] : null;
}

export function parseHandoffArgs(argv) {
  return {
    pc: optArg(argv, "--pc"),
    mobile: optArg(argv, "--mobile"),
    out: optArg(argv, "--out"),
    packedAssets: argv.includes("--assets-pc") || argv.includes("--assets-mobile"),
    reference: optArg(argv, "--reference"),
    allowGreenDraft: argv.includes("--allow-green-draft"),
  };
}

export function loadInventoryFile(filePath) {
  if (!filePath) throw new Error("缺少清单路径");
  const full = resolve(filePath);
  if (!existsSync(full)) throw new Error(`找不到清单：${full}`);
  const doc = JSON.parse(readFileSync(full, "utf8"));
  return { path: full, doc };
}

function collectNodes(doc) {
  const nodes = [];
  const walk = (value) => {
    if (Array.isArray(value)) return value.forEach(walk);
    if (!value || typeof value !== "object") return;
    if (typeof value.id === "string" && typeof value.type === "string") nodes.push(value);
    Object.values(value).forEach(walk);
  };
  walk(doc);
  return nodes;
}

function consumeSlice(doc) {
  const nodes = collectNodes(doc);
  const determined = [];
  const unknown = [];
  for (const node of nodes) {
    const row = {
      id: node.id,
      type: node.type ?? null,
      name: node.name ?? null,
      status: node.status ?? null,
      role: node.role ?? null,
      behavior: node.behavior ?? null,
      langs: Array.isArray(node.langs) && node.langs.length ? node.langs : null,
      box: node.box ?? null,
      pageBox: node.pageBox ?? null,
      parentBox: node.parentBox ?? null,
      pin: node.pin ?? null,
      sliceExport: node.sliceExport ?? null,
      parentId: node.parentId ?? null,
      orderKey: node.orderKey ?? null,
      replaceable: node.replaceable === true ? true : null,
      assetKey: node.assetKey ?? null,
    };
    if (node.status === "determined") determined.push(row);
    else if (node.status === "unknown") unknown.push(row);
  }
  return {
    page: doc.page ?? null,
    requestedNodeId: doc.requestedNodeId ?? null,
    sections: doc.sections ?? [],
    backgrounds: doc.backgrounds ?? [],
    overlays: doc.overlays ?? [],
    modules: doc.modules ?? [],
    determined,
    unknown,
    modals: (doc.attachments?.modals || []).map((modal) => ({ id: modal.id, name: modal.name ?? null })),
    componentSets: (doc.attachments?.componentSets || []).map((set) => ({
      id: set.id,
      name: set.name ?? null,
      variantCount: Array.isArray(set.variants) ? set.variants.length : 0,
    })),
  };
}

function langsKeyOf(node) {
  return (Array.isArray(node?.langs) ? node.langs.filter(Boolean) : []).join(",");
}

// 模块身份参数白名单：只有动作参数（@sec / @link / @go）决定「这是不是同一个模块」。
// 表现参数（如 @motion）两端可以不同，纳入身份键会把同一模块错拆成 unmatchedDual。
const MODULE_IDENTITY_PARAMS = Object.freeze(["sec", "link", "go"]);

function moduleParamKeyOf(node) {
  const params = node?.params && typeof node.params === "object" && !Array.isArray(node.params)
    ? node.params : {};
  return MODULE_IDENTITY_PARAMS
    .map((name) => [name, params[name]])
    .filter(([, value]) => value != null && String(value) !== "")
    // 值必须 encodeURIComponent：原样拼接时 @link="x&sec=2" 与 @link=x@sec=2 会撞成同一键。
    // 键来自白名单字面量，编码后整串不含 @ & =，one-page 的尾部参数剥离正则仍按外形识别。
    .map(([name, value]) => `${name}=${encodeURIComponent(String(value))}`)
    .sort()
    .join("&");
}

function moduleKeyOf(node) {
  if (node?.status !== "determined" || !CROSS_END_MODULE_ROLES.includes(node.role)) return null;
  const label = String(node.label ?? "").trim() || String(node.name ?? "").replace(/^[^/]+\//, "").trim();
  if (!label) return null;
  const langs = langsKeyOf(node);
  // 动作参数（@sec / @link / @go）决定模块身份：同名按钮点不同分区就是不同模块，不能折叠成一组歧义。
  const paramKey = moduleParamKeyOf(node);
  const base = paramKey ? `${node.role}/${label}@${paramKey}` : `${node.role}/${label}`;
  return langs ? `${base}@lang=${langs}` : base;
}

function sectionNumberOf(node) {
  const label = String(node.label ?? "").trim() || String(node.name ?? "").replace(/^[^/]+\//, "").trim();
  const digits = /^(\d+)/.exec(label)?.[1];
  const number = digits == null ? null : Number(digits);
  return Number.isSafeInteger(number) ? number : null;
}

function sectionParentContainerOf(secNode, byId, pageId) {
  const parentId = secNode?.parentId;
  if (parentId == null || parentId === pageId) return null;
  const parent = byId.get(parentId);
  if (!parent || parent.id === pageId || parent.role === "sec") return null;
  const label = String(parent.label ?? "").trim();
  const rawName = String(parent.name ?? "").trim();
  const name = rawName || (parent.role && label ? `${parent.role}/${label}` : label);
  return name ? { id: parent.id, name } : null;
}

function hasDuplicateSectionAcrossContainers(doc) {
  const nodes = doc?.nodes || [];
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const pageId = doc?.page?.id;
  const containersByNumber = new Map();
  for (const node of nodes) {
    if (node.status !== "determined" || node.role !== "sec") continue;
    const number = sectionNumberOf(node);
    if (number == null) continue;
    const container = sectionParentContainerOf(node, byId, pageId);
    if (!container) continue;
    let names = containersByNumber.get(number);
    if (!names) {
      names = new Set();
      containersByNumber.set(number, names);
    }
    names.add(container.name);
    if (names.size >= 2) return true;
  }
  return false;
}

function sectionScopeKeyOf(containerName, number) {
  return `${containerName ?? ""}\0${number}`;
}

function semanticContainerTokenOf(node) {
  if (node?.status !== "determined" || !node.role || node.role === "sec") return null;
  const label = String(node.label ?? "").trim() || String(node.name ?? "").replace(/^[^/]+\//, "").trim();
  if (!label) return null;
  const langs = langsKeyOf(node);
  const paramKey = moduleParamKeyOf(node);
  const base = paramKey ? `${node.role}/${label}@${paramKey}` : `${node.role}/${label}`;
  return langs ? `${base}@lang=${langs}` : base;
}

function semanticAncestorPathOf(node, byId, pageId) {
  const parts = [];
  const seen = new Set([node.id]);
  let parentId = node.parentId;
  while (parentId != null && parentId !== pageId) {
    if (seen.has(parentId)) break;
    seen.add(parentId);
    const cur = byId.get(parentId);
    if (!cur || cur.role === "sec") break;
    const token = semanticContainerTokenOf(cur);
    if (token) parts.push(token);
    parentId = cur.parentId;
  }
  return parts.reverse();
}

function moduleSectionOf(node, byId, sectionCounts, pageId, useContainerScope) {
  const seen = new Set();
  let current = node;
  while (current) {
    if (seen.has(current.id)) return { number: null, container: null, problem: "parent-cycle" };
    seen.add(current.id);
    if (current.role === "sec") {
      const number = sectionNumberOf(current);
      if (number == null || current.status !== "determined") {
        return { number: null, container: null, problem: "invalid-section" };
      }
      const container = useContainerScope
        ? sectionParentContainerOf(current, byId, pageId)?.name ?? null
        : null;
      const scopeKey = sectionScopeKeyOf(container, number);
      return {
        number,
        container,
        problem: sectionCounts.get(scopeKey) > 1 ? "duplicate-section" : null,
      };
    }
    const parentId = current.parentId;
    if (parentId == null) return { number: null, container: null, problem: null };
    current = byId.get(parentId);
    // The selected page can itself be a sec: inspect it before treating it as the boundary.
    if (!current && parentId === pageId) return { number: null, container: null, problem: null };
    if (!current) return { number: null, container: null, problem: "missing-parent" };
  }
  return { number: null, container: null, problem: null };
}

function collectModuleCandidates(doc, { useContainerScope = false } = {}) {
  const nodes = doc?.nodes || [];
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const pageId = doc?.page?.id;
  const sectionCounts = new Map();
  for (const node of nodes) {
    if (node.status !== "determined" || node.role !== "sec") continue;
    const number = sectionNumberOf(node);
    if (number == null) continue;
    const container = useContainerScope
      ? sectionParentContainerOf(node, byId, pageId)?.name ?? null
      : null;
    const scopeKey = sectionScopeKeyOf(container, number);
    sectionCounts.set(scopeKey, (sectionCounts.get(scopeKey) || 0) + 1);
  }
  const byKey = new Map();
  for (const node of nodes) {
    const nameKey = moduleKeyOf(node);
    if (!nameKey) continue;
    const section = moduleSectionOf(node, byId, sectionCounts, pageId, useContainerScope);
    // A sec is identified by its number (scoped by named parent container only when multi-container);
    // keep `::` as the single boundary between scope and module key so downstream consumers
    // (`key.split('::').slice(1).join('::')`) always recover the exact module key.
    const secKey = section.number == null ? null
      : section.container ? `${section.container}::sec/${section.number}` : `sec/${section.number}`;
    const secScope = section.number == null ? null
      : section.container ? `${section.container}>sec/${section.number}` : `sec/${section.number}`;
    const key = secScope == null ? nameKey
      : node.role === "sec" ? secKey : `${secScope}::${nameKey}`;
    const group = byKey.get(key) || {
      role: node.role,
      nodes: [],
      problem: null,
      inSection: section.number != null && node.role !== "sec",
      secScope,
      nameKey,
    };
    group.nodes.push(node);
    group.problem ||= section.problem;
    byKey.set(key, group);
  }
  return { byKey, byId, pageId };
}

/** 先按 sec 编号限定范围，再唯一匹配前缀+名称；屏外使用页级范围，歧义单列。 */
export function sameModulesOf(pcDoc, mobileDoc) {
  const useContainerScope = hasDuplicateSectionAcrossContainers(pcDoc) || hasDuplicateSectionAcrossContainers(mobileDoc);
  const pcData = collectModuleCandidates(pcDoc, { useContainerScope });
  const mobileData = collectModuleCandidates(mobileDoc, { useContainerScope });
  const pcMap = pcData.byKey;
  const mobileMap = mobileData.byKey;
  const keys = [...new Set([...pcMap.keys(), ...mobileMap.keys()])].sort();
  const paired = [];
  const unmatched = [];
  const ambiguous = [];
  const hasBothEnds = Boolean(pcDoc && mobileDoc);
  for (const key of keys) {
    const pcGroup = pcMap.get(key);
    const mobileGroup = mobileMap.get(key);
    const pcNodes = pcGroup?.nodes || [];
    const mobileNodes = mobileGroup?.nodes || [];
    const meta = pcGroup || mobileGroup;
    const role = meta.role;
    const problem = pcGroup?.problem || mobileGroup?.problem;
    if (!problem && hasBothEnds && meta.inSection && (pcNodes.length > 1 || mobileNodes.length > 1)) {
      const subPc = new Map();
      const subMobile = new Map();
      const pushSub = (target, list, data) => {
        for (const node of list) {
          const anc = semanticAncestorPathOf(node, data.byId, data.pageId);
          const subKey = anc.length
            ? `${meta.secScope}>${anc.join(">")}::${meta.nameKey}`
            : key;
          const bucket = target.get(subKey) || [];
          bucket.push(node);
          target.set(subKey, bucket);
        }
      };
      pushSub(subPc, pcNodes, pcData);
      pushSub(subMobile, mobileNodes, mobileData);
      const subKeys = [...new Set([...subPc.keys(), ...subMobile.keys()])].sort();
      if (subKeys.length > 1) {
        for (const subKey of subKeys) {
          const sPc = subPc.get(subKey) || [];
          const sMobile = subMobile.get(subKey) || [];
          if (sPc.length > 1 || sMobile.length > 1) {
            ambiguous.push({
              key: subKey, role, reason: "duplicate-module",
              pcIds: sPc.map((node) => node.id), mobileIds: sMobile.map((node) => node.id),
            });
            continue;
          }
          if (sPc.length === 1 && sMobile.length === 1) {
            paired.push({ key: subKey, role, pcId: sPc[0].id, mobileId: sMobile[0].id });
            continue;
          }
          for (const node of sPc) unmatched.push({ key: subKey, end: "pc-only", id: node.id });
          for (const node of sMobile) unmatched.push({ key: subKey, end: "mobile-only", id: node.id });
        }
        continue;
      }
    }
    if (problem || (hasBothEnds && (pcNodes.length > 1 || mobileNodes.length > 1))) {
      ambiguous.push({
        key, role, reason: problem || "duplicate-module",
        pcIds: pcNodes.map((node) => node.id), mobileIds: mobileNodes.map((node) => node.id),
      });
      continue;
    }
    if (pcNodes.length === 1 && mobileNodes.length === 1) {
      paired.push({
        key, role, pcId: pcNodes[0].id, mobileId: mobileNodes[0].id,
      });
      continue;
    }
    for (const node of pcNodes) unmatched.push({ key, end: "pc-only", id: node.id });
    for (const node of mobileNodes) unmatched.push({ key, end: "mobile-only", id: node.id });
  }
  return { paired, unmatched, ambiguous };
}

function consumeFingerprintOf(doc) {
  return collectNodes(doc || {}).map((node) => ({
    id: node.id,
    status: node.status ?? null,
    role: node.role ?? null,
    pageBox: node.pageBox ?? null,
    parentBox: node.parentBox ?? null,
    rotation: node.rotation ?? null,
    sliceExport: node.sliceExport ?? null,
    pin: node.pin ?? null,
    langs: Array.isArray(node.langs) && node.langs.length ? node.langs : null,
    replaceable: node.replaceable === true ? true : null,
    assetKey: node.assetKey ?? null,
    text: node.text ? {
      fontFamily: node.text.fontFamily ?? null,
      fontWeight: node.text.fontWeight ?? null,
      fontSize: node.text.fontSize ?? null,
    } : null,
    fills: node.style?.fills ?? null,
  }));
}

export function endsOfDocs(pcDoc, mobileDoc) {
  const ends = [];
  if (pcDoc) ends.push("pc");
  if (mobileDoc) ends.push("mobile");
  return ends;
}

export function fingerprintInventories(pcDoc, mobileDoc) {
  const payload = {
    ends: endsOfDocs(pcDoc, mobileDoc),
    pc: pcDoc?.requestedNodeId ?? null,
    mobile: mobileDoc?.requestedNodeId ?? null,
    fileKey: pcDoc?.fileKey ?? mobileDoc?.fileKey ?? null,
    pcStatus: pcDoc?.status ?? null,
    mobileStatus: mobileDoc?.status ?? null,
    pcCounts: pcDoc?.counts ?? null,
    mobileCounts: mobileDoc?.counts ?? null,
    pcFields: pcDoc ? consumeFingerprintOf(pcDoc) : null,
    mobileFields: mobileDoc ? consumeFingerprintOf(mobileDoc) : null,
  };
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex").slice(0, 16);
}

const PACKED_ASSETS_REDIRECT = "切图 PNG 不进交接包。清单只写 sliceExport（整框 pageBox 1 倍 png）；做页按 node id 自己导出。";

function isUnknownImageSlice(node) {
  if (node?.status !== "unknown" || typeof node.id !== "string" || !node.id) return false;
  const fills = node.style?.fills;
  if (!Array.isArray(fills)) return false;
  return fills.some((fill) => fill && fill.visible !== false && fill.type === "IMAGE");
}

function isSliceNode(node) {
  /* Callers: pageSliceIds / collectAttachmentSlices / sliceIdsOf.
     Schema: inventory/v2 node.sliceExport. Unknown unnamed kv now needs a
     slice id so figma-assets exports the owner pageBox.
     User: 「补无名 kv 切图规则」. */
  if (typeof node.id !== "string" || !node.id) return false;
  if (node.status === "skipped") return false;
  if (isUnknownImageSlice(node)) return true;
  return needsSliceExport(node) || sliceExportMatches(node.sliceExport);
}

function pageSliceIds(doc) {
  return [...new Set((doc?.nodes || []).filter(isSliceNode).map((node) => node.id))];
}

function pageAndModalIds(doc) {
  const ids = new Set((doc?.nodes || []).map((node) => node.id).filter(Boolean));
  for (const modal of doc?.attachments?.modals || []) {
    for (const node of collectNodes(modal)) {
      if (node.id) ids.add(node.id);
    }
  }
  return ids;
}

function fromOnPageOrModal(from, pageAndModal) {
  const fromId = from?.id ?? from;
  const scope = from?.scope;
  if (scope === "page") return true;
  if (typeof scope === "string" && scope.startsWith("modal")) return true;
  return Boolean(fromId) && pageAndModal.has(fromId);
}

function scopeMatches(scope, kind, ids) {
  if (typeof scope !== "string" || !ids.size) return false;
  const prefix = `${kind}:`;
  for (const id of ids) {
    if (scope === `${prefix}${id}` || scope.startsWith(`${prefix}${id}:`)) return true;
  }
  return false;
}

function usedAttachmentIds(doc) {
  const setIds = new Set((doc?.attachments?.componentSets || []).map((set) => set.id).filter(Boolean));
  const componentIds = new Set((doc?.attachments?.components || []).map((component) => component.id).filter(Boolean));
  const usedSets = new Set();
  const usedComponents = new Set();
  const pageAndModal = pageAndModalIds(doc);
  const relations = doc?.relations || [];

  const fromUsed = (from) => (
    fromOnPageOrModal(from, pageAndModal)
    || scopeMatches(from?.scope, "component", usedComponents)
    || scopeMatches(from?.scope, "component-set", usedSets)
  );

  const absorb = (relation) => {
    if (relation.kind !== "instance-uses-variant" || !fromUsed(relation.from)) return false;
    const setId = relation.to?.componentSetId;
    const componentId = relation.to?.componentId;
    let grew = false;
    if (setId && setIds.has(setId) && !usedSets.has(setId)) {
      usedSets.add(setId);
      grew = true;
    }
    if (componentId && componentIds.has(componentId) && !usedComponents.has(componentId)) {
      usedComponents.add(componentId);
      grew = true;
    }
    return grew;
  };

  let grew = true;
  while (grew) {
    grew = false;
    for (const relation of relations) {
      if (absorb(relation)) grew = true;
    }
  }
  return { usedSets, usedComponents };
}

function collectAttachmentSlices(attachment, ids) {
  if (isSliceNode(attachment) || /^(img|bg|kv)\//.test(String(attachment?.name || ""))) {
    if (attachment?.id) ids.push(attachment.id);
  }
  for (const node of collectNodes(attachment)) {
    if (isSliceNode(node)) ids.push(node.id);
  }
}

function attachmentSliceIds(doc) {
  const ids = [];
  const { usedSets, usedComponents } = usedAttachmentIds(doc);
  for (const set of doc?.attachments?.componentSets || []) {
    if (usedSets.has(set.id)) collectAttachmentSlices(set, ids);
  }
  for (const component of doc?.attachments?.components || []) {
    if (usedComponents.has(component.id)) collectAttachmentSlices(component, ids);
  }
  for (const modal of doc?.attachments?.modals || []) {
    for (const node of collectNodes(modal)) {
      if (isSliceNode(node)) ids.push(node.id);
    }
  }
  return [...new Set(ids)];
}

export function sliceIdsOf(doc) {
  return [...new Set([...pageSliceIds(doc), ...attachmentSliceIds(doc)])];
}

function slicePlanOf(doc) {
  const ids = sliceIdsOf(doc);
  return {
    packed: false,
    exportBy: "page-build",
    sliceExport: { ...SLICE_EXPORT },
    ids,
  };
}

function packedAssetProblems(assets, ends = ["pc", "mobile"]) {
  if (!assets || typeof assets !== "object") return ["缺 assets 切图计划"];
  const problems = [];
  for (const end of ends) {
    const row = assets[end];
    if (!row || typeof row !== "object") {
      problems.push(`${end} 缺切图计划`);
      continue;
    }
    if (row.packed === true || row.ok === true || (Array.isArray(row.files) && row.files.length)) {
      problems.push(`${end} ${PACKED_ASSETS_REDIRECT}`);
    }
    if (row.exportBy !== "page-build") problems.push(`${end} 切图须由做页按清单自导`);
    if (!sliceExportMatches(row.sliceExport)) {
      problems.push(`${end} 切图契约必须是整框 pageBox 1 倍 png`);
    }
    if (!Array.isArray(row.ids)) problems.push(`${end} 缺 slice ids`);
  }
  return problems;
}

function pageRecord(path, doc) {
  if (!doc) return null;
  return {
    file: path ? basename(path) : null,
    requestedNodeId: doc.requestedNodeId,
    status: doc.status,
    counts: doc.counts ?? null,
  };
}

function loadPackInventory(full, fileName) {
  const path = join(full, fileName);
  if (!existsSync(path)) return { path, doc: null };
  return { path, doc: JSON.parse(readFileSync(path, "utf8")) };
}

function declaredEndsOf(manifest, pcDoc, mobileDoc) {
  const listed = Array.isArray(manifest?.ends) ? manifest.ends.filter((end) => end === "pc" || end === "mobile") : [];
  if (listed.length) return [...new Set(listed)];
  return endsOfDocs(pcDoc, mobileDoc);
}

export function validateHandoffPack(dirPath) {
  const full = resolve(dirPath);
  const manifestPath = join(full, "manifest.json");
  if (!existsSync(manifestPath)) {
    return { ok: false, problems: [`交接目录缺 manifest.json：${full}`] };
  }
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const workflowProblems = validateWorkflowMetadata(manifest.workflow);
  const pcLoaded = loadPackInventory(full, "inventory-pc.json");
  const mobileLoaded = loadPackInventory(full, "inventory-mobile.json");
  const pcDoc = pcLoaded.doc;
  const mobileDoc = mobileLoaded.doc;
  const problems = [...workflowProblems];
  if (manifest.schema !== HANDOFF_SCHEMA) {
    problems.push(`manifest.schema 必须是 ${HANDOFF_SCHEMA}，收到 ${manifest.schema ?? "(空)"}`);
  }
  if (manifest.kind === "green-draft") {
    problems.push(GREEN_DRAFT_REDIRECT);
  }
  const ends = declaredEndsOf(manifest, pcDoc, mobileDoc);
  if (!ends.length) problems.push("交接包至少要有 pc 或 mobile 一端");
  if (ends.includes("pc") && !pcDoc) problems.push(`交接目录缺 inventory-pc.json：${full}`);
  if (ends.includes("mobile") && !mobileDoc) problems.push(`交接目录缺 inventory-mobile.json：${full}`);
  if (!ends.includes("pc") && pcDoc) problems.push("manifest.ends 未声明 pc，但目录里有 inventory-pc.json");
  if (!ends.includes("mobile") && mobileDoc) problems.push("manifest.ends 未声明 mobile，但目录里有 inventory-mobile.json");
  const gate = validateHandoffPair(pcDoc, mobileDoc, { allowGreenDraft: false });
  if (!gate.ok) problems.push(...gate.problems);
  if (gate.ok && manifest.kind !== gate.kind) {
    problems.push(`manifest.kind 与闸门不一致：${manifest.kind ?? "(空)"} vs ${gate.kind}`);
  }
  const expectedReady = gate.kind === "ready";
  if (gate.ok && manifest.ready !== expectedReady) {
    problems.push(`manifest.ready 与 kind 不一致：ready=${manifest.ready} kind=${manifest.kind ?? gate.kind}`);
  }
  const expectedEnds = endsOfDocs(pcDoc, mobileDoc);
  if (gate.ok && JSON.stringify(manifest.ends ?? expectedEnds) !== JSON.stringify(expectedEnds)) {
    problems.push(`manifest.ends 与清单不一致：${JSON.stringify(manifest.ends ?? null)} vs ${JSON.stringify(expectedEnds)}`);
  }
  const expectedFingerprint = fingerprintInventories(pcDoc, mobileDoc);
  if (manifest.fingerprint !== expectedFingerprint) {
    problems.push(`manifest.fingerprint 过期或被篡改：${manifest.fingerprint ?? "(空)"} vs ${expectedFingerprint}`);
  }
  const pcPageId = manifest.pages?.pc?.requestedNodeId;
  const mobilePageId = manifest.pages?.mobile?.requestedNodeId;
  if (pcDoc && pcPageId && pcPageId !== pcDoc.requestedNodeId) {
    problems.push(`manifest.pages.pc.requestedNodeId 与清单不一致：${pcPageId} vs ${pcDoc.requestedNodeId}`);
  }
  if (mobileDoc && mobilePageId && mobilePageId !== mobileDoc.requestedNodeId) {
    problems.push(`manifest.pages.mobile.requestedNodeId 与清单不一致：${mobilePageId} vs ${mobileDoc.requestedNodeId}`);
  }
  problems.push(...packedAssetProblems(manifest.assets, expectedEnds));
  for (const [end, doc] of [["pc", pcDoc], ["mobile", mobileDoc]]) {
    if (!doc) continue;
    const expected = sliceIdsOf(doc).slice().sort();
    const actual = [...(manifest.assets?.[end]?.ids || [])].slice().sort();
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      problems.push(`${end} slice ids 与清单不一致`);
    }
  }
  const ok = problems.length === 0 && gate.ok;
  return {
    ok,
    kind: gate.kind ?? manifest.kind ?? null,
    ready: expectedReady,
    fingerprint: expectedFingerprint,
    ends: expectedEnds,
    problems,
    pcDoc,
    mobileDoc,
    manifest,
  };
}

export function validateHandoffPair(pcDoc, mobileDoc, {
  allowGreenDraft = false,
  referenceDoc = null,
} = {}) {
  const problems = [];
  const ends = endsOfDocs(pcDoc, mobileDoc);
  if (!ends.length) problems.push("至少要有 pc 或 mobile 一端 ready 清单");
  for (const [label, doc] of [["pc", pcDoc], ["mobile", mobileDoc]]) {
    if (!doc) continue;
    if (doc.schema !== INVENTORY_SCHEMA) problems.push(`${label} schema 必须是 ${INVENTORY_SCHEMA}`);
    if (doc.ok !== true) problems.push(`${label} 清单 ok 不为 true`);
    if (!INVENTORY_STATUSES.includes(doc.status)) problems.push(`${label} status 非法：${doc.status}`);
    if (!doc.requestedNodeId) problems.push(`${label} 缺少 requestedNodeId`);
    if (!doc.page?.id) problems.push(`${label} 缺少 page.id`);
  }
  if (pcDoc?.fileKey && mobileDoc?.fileKey && pcDoc.fileKey !== mobileDoc.fileKey) {
    problems.push(`PC/mobile fileKey 不一致：${pcDoc.fileKey} vs ${mobileDoc.fileKey}`);
  }
  if (pcDoc && mobileDoc && pcDoc.requestedNodeId && pcDoc.requestedNodeId === mobileDoc.requestedNodeId) {
    problems.push("PC/mobile 不能是同一 page id");
  }
  const presentDocs = [pcDoc, mobileDoc].filter(Boolean);
  const statuses = presentDocs.map((doc) => doc.status);
  const allReady = presentDocs.length > 0 && statuses.every((status) => status === "ready");
  const pcGate = pcDoc
    ? auditLikeCli(pcDoc, mobileDoc ? [mobileDoc] : [], { readyPair: allReady, referenceDoc })
    : { ok: true, problems: [], skipped: true };
  const mobileGate = mobileDoc
    ? auditLikeCli(mobileDoc, pcDoc ? [pcDoc] : [], { readyPair: allReady, referenceDoc })
    : { ok: true, problems: [], skipped: true };
  if (pcDoc && !pcGate.ok) problems.push(...pcGate.problems.map((item) => `pc completeness: ${item}`));
  if (mobileDoc && !mobileGate.ok) problems.push(...mobileGate.problems.map((item) => `mobile completeness: ${item}`));
  if (pcDoc) {
    const structure = auditDeclaredStructure(pcDoc);
    if (!structure.ok) problems.push(...structure.problems.map((item) => `pc structure: ${item}`));
  }
  if (mobileDoc) {
    const structure = auditDeclaredStructure(mobileDoc);
    if (!structure.ok) problems.push(...structure.problems.map((item) => `mobile structure: ${item}`));
  }
  for (const [label, doc] of [["pc", pcDoc], ["mobile", mobileDoc]]) {
    if (!doc) continue;
    for (const node of allNodesOf(doc)) {
      if (node.status !== "determined") continue;
      problems.push(...determinedReadyFieldProblems(node, { label }));
    }
  }

  const allDraft = presentDocs.length > 0 && statuses.every((status) => status === "draft");
  if (allowGreenDraft || allDraft) problems.push(GREEN_DRAFT_REDIRECT);

  let kind = null;
  if (allReady && !allowGreenDraft) kind = "ready";
  else if (new Set(statuses.filter(Boolean)).size > 1) {
    problems.push(`PC/mobile status 必须同档，收到 ${statuses.join(",")}`);
  } else if (!allReady && !allDraft) {
    problems.push(`已给的端必须都是 ready，收到 ${statuses.join(",") || "(空)"}`);
  }

  const determinedRoles = new Set();
  for (const doc of presentDocs) {
    for (const node of collectNodes(doc)) {
      if (node.status === "determined" && node.role && !INVENTORY_ROLES.includes(node.role)) {
        problems.push(`${node.id} 角色不在总表：${node.role}`);
      }
      if (node.status === "determined" && node.role) determinedRoles.add(node.role);
    }
  }

  return {
    ok: problems.length === 0 && Boolean(kind),
    kind,
    ends,
    problems,
    completeness: { pc: pcGate, mobile: mobileGate },
    determinedRoles: [...determinedRoles],
  };
}

export function buildManifest({ pcPath, mobilePath, pcDoc, mobileDoc, kind, assets = {}, workflow = null }) {
  const fingerprint = fingerprintInventories(pcDoc, mobileDoc);
  const ends = endsOfDocs(pcDoc, mobileDoc);
  const sameModules = sameModulesOf(pcDoc, mobileDoc);
  const assetPlan = {};
  if (pcDoc) assetPlan.pc = assets.pc ?? slicePlanOf(pcDoc);
  if (mobileDoc) assetPlan.mobile = assets.mobile ?? slicePlanOf(mobileDoc);
  return {
    schema: HANDOFF_SCHEMA,
    kind,
    ready: kind === "ready",
    fingerprint,
    ends,
    fileKey: pcDoc?.fileKey ?? mobileDoc?.fileKey ?? null,
    createdAt: new Date().toISOString(),
    warning: sameModules.ambiguous.length
      ? `双端模块对应不明确：${sameModules.ambiguous.length} 组未自动配对，详见 sameModules.ambiguous 和包内 README。`
      : null,
    ...(workflow ? { workflow } : {}),
    pages: {
      pc: pageRecord(pcPath, pcDoc),
      mobile: pageRecord(mobilePath, mobileDoc),
    },
    consume: {
      pc: pcDoc ? consumeSlice(pcDoc) : null,
      mobile: mobileDoc ? consumeSlice(mobileDoc) : null,
    },
    sameModules,
    assets: assetPlan,
    rules: {
      unknownNoInteraction: true,
      unknownModalTriggerNoWire: true,
      prefixOnly: true,
      sliceBounds: SLICE_EXPORT.bounds,
      sliceScale: SLICE_EXPORT.scale,
      sliceFormat: SLICE_EXPORT.format,
      fixPinsViewport: true,
      modalHiddenDefault: true,
      assetsMustCoverSliceIds: false,
      variantSlicesRequired: true,
      fillsAllLayers: true,
      rotationHonored: true,
      textVsSliceExclusive: true,
      roles: INVENTORY_ROLES,
    },
  };
}

export function writeHandoffPack({
  pcPath, mobilePath, pcDoc, mobileDoc, kind, outDir, assetsPc, assetsMobile, packedAssets = false, referenceDoc = null, workflow = null,
}) {
  if (kind === "green-draft") {
    throw new Error(GREEN_DRAFT_REDIRECT);
  }
  if (assetsPc || assetsMobile || packedAssets) {
    throw new Error(PACKED_ASSETS_REDIRECT);
  }
  const gate = validateHandoffPair(pcDoc, mobileDoc, {
    allowGreenDraft: false,
    referenceDoc,
  });
  if (!gate.ok) {
    throw new Error(gate.problems.join("\n"));
  }
  if (kind !== gate.kind) {
    throw new Error(`kind 与清单不一致：传入 ${kind}，实际 ${gate.kind}`);
  }
  const assets = {};
  if (pcDoc) assets.pc = slicePlanOf(pcDoc);
  if (mobileDoc) assets.mobile = slicePlanOf(mobileDoc);
  const manifest = buildManifest({ pcPath, mobilePath, pcDoc, mobileDoc, kind, assets, workflow });
  mkdirSync(outDir, { recursive: true });
  const pcOut = pcDoc ? join(outDir, "inventory-pc.json") : null;
  const mobileOut = mobileDoc ? join(outDir, "inventory-mobile.json") : null;
  if (pcDoc && pcPath && resolve(pcPath) !== resolve(pcOut)) cpSync(pcPath, pcOut);
  if (mobileDoc && mobilePath && resolve(mobilePath) !== resolve(mobileOut)) cpSync(mobilePath, mobileOut);
  writeFileSync(join(outDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  writeFileSync(join(outDir, "README.md"), packReadme(manifest, outDir));
  return { outDir, manifest, pcOut, mobileOut };
}

function packReadme(manifest, outDir) {
  const ends = Array.isArray(manifest.ends) ? manifest.ends.join(" / ") : "（未声明）";
  const pcId = manifest.pages?.pc?.requestedNodeId ?? "（本包无 PC）";
  const mobileId = manifest.pages?.mobile?.requestedNodeId ?? "（本包无 mobile）";
  const pairingIssues = manifest.sameModules?.ambiguous || [];
  const pairingNotice = pairingIssues.length ? [
    "双端对应待明确（不得按顺序或外观补配）：",
    ...pairingIssues.map((issue) =>
      `- ${issue.key}：${issue.reason}；PC ${issue.pcIds.join(", ") || "无候选"}；mobile ${issue.mobileIds.join(", ") || "无候选"}`),
  ].join("\n") : "";
  return `# 做页交接包 ${manifest.fingerprint}

- 种类：${manifest.kind}${manifest.ready ? "（可称 ready）" : ""}
- 端：${ends}
- PC：${pcId}
- mobile：${mobileId}
${pairingNotice}

做页只读本目录：
- \`manifest.json\` 的 \`ends\` 与已有的 \`consume.pc\` / \`consume.mobile\`（determined 接线，unknown 只画）
- 已装箱的 \`inventory-pc.json\` / \`inventory-mobile.json\` 全树（需要变体/关系时）
- 切图按节点 \`sliceExport\` 自己导出，包里不带 PNG

unknown 不赋交互。问题带 fingerprint \`${manifest.fingerprint}\` 开 issue。
目录：\`${outDir}\`
`;
}

export function writePromotedPair() {
  throw new Error(GREEN_DRAFT_REDIRECT);
}
