import { join as joinPath } from 'node:path';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { allNodesOf } from '../../../figma-naming/tool/src/inventory.mjs';
import { endFile, PACK_FILES } from '../handoff-check.mjs';
import { auditCopy, checkedLocale, isPendingReviewRow, translationIndex } from './locale-copy-audit.mjs';
import { extractAtomicTokenRanges, normalizeEnglishQuotesText } from './locale-typography.mjs';
import { missingGlyphs } from '../cmap.mjs';
import { localeSelector, readLocaleLocks, boxCeiling } from './locale-css-fit.mjs';
import { masterPartOf, variantCopyCeiling } from './locale-variant-fit.mjs';
import { hugHorizontalCeiling, hugVerticalCeiling, hugInstanceCeiling, invisibleContainerCeiling, isRotatedNode } from './locale-hug-fit.mjs';
import { collectModalFlexFrames, collectHorizontalHugFlexFrames } from './locale-flex-frames.mjs';
import { scanDividers } from '../webp-encoder.mjs';
import { variantNodePresence } from './locale-variant-fit.mjs';
import { need } from './e-check.mjs';
import { effectiveTextFont, fontWeightDescriptor } from '../c-page-render.mjs';
import { inspectFontBytes } from '../font-identity.mjs';
import { resolveFontInstance, postscriptAliasesForResource, familyAliasesForResource } from '../font-instance.mjs';
import { resolveLocaleHiddenNodeKeys, hiddenNodeKeysToDomIds, localeHiddenNodes } from '../locale-visibility.mjs';
export { localeHiddenNodes };

export const payloadJson = (b3, name) => JSON.parse(b3.payloads.get(name));
const keyOf = (end, id) => JSON.stringify([end, id]);
const formatName = (format) => ({ otf:'opentype', ttf:'truetype' })[format] ?? format;

// 与 locale-copy-audit.auditCopy 同口径，但按 B3 face 字体栈逐级合并缺字（合法补位可放行）。
const COPY_TOKEN = /\{\{\s*[\w.]+\s*\}\}|\{[\w.]+\}|%\d+\$[sdif]|%[sdif]/gu;
const copyTokens = (text) => [...text.matchAll(COPY_TOKEN)].map(([match]) => match.replace(/\s/g, '')).sort();
function auditLocaleCopy({ source, translation, fonts, target, lang = null }) {
  if (translation == null || typeof translation === 'string' && !translation.trim()) {
    return { text:'—', untranslated:true, warnings:[] };
  }
  if (typeof translation !== 'string' || JSON.stringify(copyTokens(source)) !== JSON.stringify(copyTokens(translation))) {
    throw new Error('动态占位符不一致：' + target);
  }
  const warnings = [];
  let text = translation;
  if (typeof lang === 'string' && /^en(?:-|$)/i.test(lang)) {
    const normalized = normalizeEnglishQuotesText(text, { lang });
    if (normalized !== text) {
      warnings.push('英文弯引号已规范为 ASCII 直引号');
      text = normalized;
    }
  }
  if (text !== text.trim() || /[\p{Cc}\p{Cf}\uFFFD]/u.test(text.replace(/[\n\t]/g, ''))) {
    warnings.push('译文包含边界空白、控制字符或替换字符');
  }
  if (!fonts?.length) throw new Error('缺目标语言核验字体：' + target);
  // 字体全栈缺 NBSP / U+2011 时先归一为等价 ASCII，避免 prepareLocale 提前缺字阻断后续 wrapAtomicTokens span 包裹。
  const stackCovers = (ch) => {
    let residualChar = missingGlyphs(fonts[0], ch);
    for (const bytes of fonts.slice(1)) {
      if (!residualChar.length) break;
      residualChar = missingGlyphs(bytes, residualChar.join(''));
    }
    return residualChar.length === 0;
  };
  if (text.includes('\u00A0') && !stackCovers('\u00A0')) text = text.replace(/\u00A0/g, ' ');
  if (text.includes('\u2011') && !stackCovers('\u2011')) text = text.replace(/\u2011/g, '-');
  let residual = missingGlyphs(fonts[0], text);
  for (const bytes of fonts.slice(1)) {
    if (!residual.length) break;
    residual = missingGlyphs(bytes, residual.join(''));
  }
  if (residual.length) throw new Error('目标语言字体缺字：' + target + ' / ' + residual.join(' '));
  return { text, untranslated:false, warnings };
}


/**
 * 外语图替换目标判定（可测单元，2026-12-13 用户口径）：
 * - 常规路径：同 parent 同 scope 的兄弟节点带 assetKey 一致 + 目标语言标注。
 * - img/ 组件集 lang 轴路径：页实例选了合法 lang 变体时，外语图是同组件集
 *   （component-set: scope）里带目标语言标注的变体根——compile 已打 langs。
 * 返回 { target, inLangSet }：inLangSet 表示实例属于 lang 轴集——拿不到目标语言图
 * 时必须进 missingImages 闸，不能悄悄回落中文。
 */
export function resolveLocaleImageTarget({ node, nodes, lang, baseLanguage }) {
  if (!node?.langs?.includes(baseLanguage) || node.langs.includes(lang)) return { target: null, inLangSet: false, skip: true };
  const all = [...nodes.values()];
  const siblings = all.filter((item) => item.parentId === node.parentId && item.scope === node.scope
    && item.role === node.role && item.status === 'determined' && item.langs?.includes(lang));
  const matching = siblings.filter((item) => node.assetKey && item.assetKey === node.assetKey);
  if (matching.length) return { target: matching.length === 1 ? matching[0] : null, inLangSet: false, ambiguous: matching.length > 1 };
  // 旧口径保持：同位兄弟存在但 assetKey 对不上 = 绑定断裂，显式失败不静默。
  if (siblings.length) return { target: null, inLangSet: false, ambiguous: true };
  if (node.componentId) {
    const usedVariant = nodes.get(node.componentId);
    if (usedVariant?.scope && String(usedVariant.scope).startsWith('component-set:')) {
      const variants = all.filter((item) => item.scope === usedVariant.scope
        && item.role === 'img' && item.status === 'determined' && item.langs?.includes(lang));
      return {
        target: variants.length === 1 ? variants[0] : null,
        inLangSet: true,
        ambiguous: variants.length > 1,
      };
    }
  }
  return { target: null, inLangSet: false };
}

export function prepareLocale({ b3, meta, lang, runtimeSource, originalCss, scopeLanguages }) {
  const tag = checkedLocale(lang);
  const translations = translationIndex(payloadJson(b3, PACK_FILES.translations), lang);
  const fonts = payloadJson(b3, PACK_FILES.fonts);
  const fontIdentityCache = new Map();
  const identityOfResource = (resource) => {
    const cacheKey = resource.sha256 ?? resource.path;
    if (!fontIdentityCache.has(cacheKey)) {
      fontIdentityCache.set(cacheKey, inspectFontBytes(b3.payloads.get(resource.path)));
    }
    return fontIdentityCache.get(cacheKey);
  };
  const faceByLocation = new Map();
  for (const face of fonts.faces) for (const loc of face.locations) {
    const key = keyOf(loc.end, loc.nodeId);
    need(!faceByLocation.has(key), '字体位置歧义：' + key);
    faceByLocation.set(key, face);
  }
  const byEnd = Object.fromEntries(meta.ends.map((end) => [end, new Map(allNodesOf(payloadJson(b3, endFile(end)).inventory).map((node) => [node.id, node]))]));
  const inventories = Object.fromEntries(meta.ends.map((end) => [end, payloadJson(b3, endFile(end)).inventory]));
  const nodeIdByDomKey = new Map((meta.nodes ?? []).filter((item) => item?.end && item?.domId && item?.nodeId).map((item) => [item.end + ':' + item.domId, item.nodeId]));
  const checkInstanceRotated = (endMap, id) => {
    if (!id) return false;
    if (isRotatedNode(endMap.get(id), endMap)) return true;
    if (id.includes(';')) {
      const instId = id.split(';')[0].replace(/^I/, '');
      const instNode = endMap.get(instId) ?? endMap.get('I' + instId);
      if (isRotatedNode(instNode, endMap)) return true;
    }
    return false;
  };
  const hidden = resolveLocaleHiddenNodeKeys({ byEnd, meta, lang, scopeLanguages });
  const hiddenNodeKeys = hidden.hiddenNodes;
  const nativeForeign = hidden.nativeForeign;
  const isHiddenKey = (end, nodeId) => hiddenNodeKeys.has(end + ':' + nodeId)
    || (byEnd[end].get(nodeId)?.ancestorIds ?? []).some((aid) => hiddenNodeKeys.has(end + ':' + aid));
  // 烘焙分隔线扫描（2026-12-16 Lead 裁定）：img/ 背景条带里烘焙的竖分隔线是可见元素，
  // 不可见容器放宽的横向边界必须止于分隔线。imageRef → 成品资产由 meta.nodes 的 img
  // trace 提供（asset 路径），页面包在 prepareLocale 运行时已复制进 scratch，这里从
  // meta.pageRoot 读文件。扫描按图缓存，同一条带多个 copy 只扫一次。扫描失败的图
  // 视为无分隔线（不拦链），但扫描器本身缺失会在 dividerScanErrors 留证。
  const dividerCache = new Map();
  const imageAssetByNodeId = new Map();
  for (const trace of meta.nodes ?? []) {
    if (trace.role === 'img' && trace.asset) imageAssetByNodeId.set(trace.end + ':' + trace.nodeId, trace.asset);
  }
  const dividerScan = meta.pageRoot ? (imageNode, end) => {
    if (!imageNode?.id) return null;
    const fills = imageNode.style?.fills ?? [];
    if (!fills.some((fill) => fill?.type === 'IMAGE') && imageNode.sliceExport == null && imageNode.role !== 'img') return null;
    const cacheKey = end + ':' + imageNode.id;
    if (dividerCache.has(cacheKey)) return dividerCache.get(cacheKey);
    let result = null;
    const asset = imageAssetByNodeId.get(cacheKey);
    if (asset) {
      try {
        const scanned = scanDividers(joinPath(meta.pageRoot, asset));
        if (scanned?.dividers?.length && Number.isFinite(scanned.width) && scanned.width > 0
          && Number.isFinite(imageNode.box?.w) && imageNode.box.w > 0 && Number.isFinite(imageNode.box?.x)) {
          const ratio = imageNode.box.w / scanned.width;
          result = scanned.dividers.map((d) => ({ x: imageNode.box.x + d.x * ratio, width: (d.width ?? 1) * ratio, deviation: d.deviation }));
        }
      } catch { result = null; }
    }
    dividerCache.set(cacheKey, result);
    return result;
  } : null;
  const files = new Map();
  const rules = new Set();
  const addFont = (resource, weight, wghtAxis = null) => {
    const file = 'font/' + resource.sha256 + '.' + resource.format;
    const family = 'locale-' + lang + '-' + resource.sha256;
    files.set('css/' + file, b3.payloads.get(resource.path));
    files.set('css/' + file + '.license.txt', resource.license);
    rules.add('@font-face{font-family:' + family + ';src:url("' + file + '") format("' + formatName(resource.format) + '");font-weight:' + fontWeightDescriptor(weight, resource.axes?.wght ?? wghtAxis) + ';font-display:swap}');
    return family;
  };
  const lists = { missingTranslations:[], missingImages:[], translationWarnings:[], adjustments:[], variantHidden:[], pendingReviews:[] };
  // 原则 A（2026-12-15 用户）：变体里没有的元素在该语言下不存在——隐藏、不需译文、
  // 不计缺译文。结构性存在按 variantNodePresence（名字|类型|序号路径，TEXT 叶子不按名字）。
  const variantPresenceCache = new Map();
  const presenceOf = (endName, nodeId) => {
    const cacheKey = endName + ':' + nodeId;
    if (!variantPresenceCache.has(cacheKey)) {
      const masterId = masterPartOf(nodeId);
      variantPresenceCache.set(cacheKey, masterId && nodeId.includes(';')
        ? variantNodePresence({ masterId, inventory: inventories[endName], byId: byEnd[endName], lang, baseLanguage: meta.baseLanguage })
        : null);
    }
    return variantPresenceCache.get(cacheKey);
  };
  // 母语弹窗（2026-12-17 Lead 裁定第 1 条）：open-modal langTargets 命中的弹窗是该语言的
  // 原生稿——稿面文字就是最终文字，不走译文表也不落虚线兜底（pc_en/tw/kr预约弹窗实证：
  // 稿面原生英文/繁中/韩文文案被误判为「缺译文」整窗虚线）。只有既非母语弹窗、
  // 又无变体、表里也没有的行才保留虚线并逐条上报。
  const nativeModalIds = new Map(); // end -> Set(nodeId)
  for (const endName of meta.ends) {
    const ids = new Set();
    for (const node of byEnd[endName].values()) {
      const lt = node.action?.langTargets?.[lang];
      const targetId = typeof lt === 'string' ? lt : lt?.id;
      if (targetId) ids.add(targetId);
    }
    for (const [modalId, langs] of nativeForeign.get(endName) ?? []) {
      if (langs.has(lang)) ids.add(modalId);
    }
    nativeModalIds.set(endName, ids);
  }
  // 组件集归属索引（2026-12-17 实证：tw 弹窗内 dropmenu 实例选中 on 变体，库存只展平
  // on 变体后代——off 变体里的母版 copy（如 1944:12015 区号初值）无任何实例行可查，
  // 反向实例化永远 miss，编译出的 closed 态 pill 只剩虚线）。母版 copy 属于某组件集、
  // 且母语弹窗内存在该组件集的实例（componentId 是该集任一变体），同样按母语取字。
  const nestedSetContainment = new Map(); // '<end>|<variantComponentId>|<outerSetId>' -> true
  const componentSetOfVariant = new Map(); // end -> Map<variantComponentId, setId>
  const masterVariantOfCopy = new Map();   // end -> Map<masterCopyId, topVariantComponentId>
  for (const endName of meta.ends) {
    const vmap = new Map();
    const mmap = new Map();
    for (const cset of inventories[endName]?.attachments?.componentSets ?? []) {
      for (const variant of cset.variants ?? []) {
        vmap.set(variant.id, cset.id);
      }
      // 组件集内 nodes 是扁平数组（parentId/ancestorIds 链接，非嵌套）——按 ancestorIds
      // 命中的变体 id 归属（实证：嵌套实例内 copy 1944:12026 在扁平列表里，递归 .nodes 走不到）。
      const variantIds = new Set((cset.variants ?? []).map((v) => v.id));
      const flat = [
        ...(cset.variants ?? []).flatMap((v) => v.nodes ?? []),
        ...(cset.nodes ?? []),
      ];
      for (const node of flat) {
        if (node.type !== 'TEXT') continue;
        const hit = (node.ancestorIds ?? []).find((aid) => variantIds.has(aid));
        if (hit) mmap.set(node.id, hit);
      }
      // 嵌套组件集包含关系：外层集变体内实例化了内层集的变体组件
      // （dropmenu 集 1944:12002 的 on 变体内有 btn/号码地区选择 实例 componentId=1944:12024，
      // 其母版 copy 台灣+886/香港+852/澳門+853 属嵌套集 1944:12023——缺这层传递归属，选项全虚线）。
      for (const node of flat) {
        if (node.type !== 'INSTANCE' || !node.componentId) continue;
        const inVariant = (node.ancestorIds ?? []).some((aid) => variantIds.has(aid));
        if (!inVariant) continue;
        const nestedKey = endName + '|' + node.componentId + '|' + cset.id;
        nestedSetContainment.set(nestedKey, true);
      }
    }
    componentSetOfVariant.set(endName, vmap);
    masterVariantOfCopy.set(endName, mmap);
  }
  const inNativeModal = (endName, node) => {
    const ids = nativeModalIds.get(endName);
    if (!ids?.size) return false;
    if (ids.has(node.id)) return true;
    if ((node.ancestorIds ?? []).some((aid) => ids.has(aid))) return true;
    // 实例母版 copy（I<实例>;<母版>）：母版自身的祖先在组件集里不含弹窗——
    // 按实例 id 查实例节点祖先（2026-12-17 实证：tw 预约弹窗内区号下拉
    // dropmenu 母版 copy 1944:12005/12015/选项被误判缺译文整组虚线）。
    if (node.id?.includes(';')) {
      const instanceId = 'I' + node.id.slice(1).split(';')[0];
      const instance = byEnd[endName].get(instanceId) ?? byEnd[endName].get(node.id.split(';')[0]);
      if (instance && (instance.ancestorIds ?? []).some((aid) => ids.has(aid))) return true;
    }
    // 纯母版 copy（无实例前缀）：被母语弹窗内某个实例引用时同样按母语取字——
    // dropmenu 选项母版（1944:12005 等）经实例 I1944:12413;... 挂在 tw 弹窗里，
    // 译文表没有这些选项条目，虚线化会让区号选择器只剩「—」。
    // 反向实例化映射：页面上存在 I<x>;<母版id> 实例节点且该实例祖先含母语弹窗。
    const instMatch = (candId) => {
      if (!candId?.includes(';')) return false;
      const semi = candId.indexOf(';');
      const masterPath = candId.slice(semi + 1); // 复合母版路径 1944:12010;1944:12026
      return masterPath === node.id || masterPath.endsWith(';' + node.id);
    };
    for (const candidate of byEnd[endName].values()) {
      if (!instMatch(candidate.id)) continue;
      if ((candidate.ancestorIds ?? []).some((aid) => ids.has(aid))) return true;
    }
    // 组件集归属回退：母版 copy 所在变体的组件集，与母语弹窗内某实例的 componentId 同集。
    // 「I<嵌套实例>;<母版copy>」形式的行（无外层页实例前缀，如 dropmenu 选项
    // I1944:12010;1944:12026）取末端母版段匹配——嵌套实例母版自身在组件集里。
    if (true) {
      const mmap = masterVariantOfCopy.get(endName);
      const masterTail = node.id.includes(';') ? node.id.split(';').pop() : node.id;
      const topVariant = mmap?.get(node.id) ?? mmap?.get(masterTail);
      if (topVariant) {
        const vmap = componentSetOfVariant.get(endName);
        const setId = vmap?.get(topVariant);
        if (setId) {
          for (const candidate of byEnd[endName].values()) {
            if (candidate.type !== 'INSTANCE') continue;
            const candSet = vmap.get(candidate.componentId);
            const sameSet = candSet === setId;
            // 传递归属：copy 属嵌套集 setId，候选实例属外层集 outerSet，且外层集包含 setId 的变体
            const transitive = !sameSet && candSet
              && nestedSetContainment.get(endName + '|' + topVariant + '|' + candSet) === true;
            if (!sameSet && !transitive) continue;
            if ((candidate.ancestorIds ?? []).some((aid) => ids.has(aid))) return true;
          }
        }
      }
    }
    return false;
  };
  const rows = [];
  for (const trace of meta.nodes.filter((item) => item.text?.trim())) {
    const key = keyOf(trace.end, trace.nodeId);
    const node = byEnd[trace.end].get(trace.nodeId);
    const source = translations.get(key);
    need(node?.text && (!source || source.source === trace.text), '成品文案与 B3 译文来源不同，须先补齐当前版：' + key);
    const anchor = { end:trace.end, screen:trace.module, nodeId:trace.nodeId, id:trace.domId };
    // 原则 A：变体不存在 → 隐藏（与 hiddenInLocales 同通道「不该出现」核验）。
    const presence = presenceOf(trace.end, trace.nodeId);
    if (presence === false) {
      hiddenNodeKeys.add(trace.end + ':' + trace.nodeId);
      lists.variantHidden.push(anchor);
    }
    if (presence === false || isHiddenKey(trace.end, trace.nodeId)) {
      // 该语言不出现的节点：不做外语制作（保留原文）、不计缺译文、不分配外语字体。
      rows.push({ ...anchor, lang, source:trace.text, text:trace.text, untranslated:false, hidden:true, parent:node.parentId,
        role:trace.role, box:node.parentBox, fontSize:node.text.fontSize });
      continue;
    }
    const rotated = isRotatedNode(node, byEnd[trace.end])
      || checkInstanceRotated(byEnd[trace.end], node?.id)
      || checkInstanceRotated(byEnd[trace.end], trace.sourceNodeId)
      || Boolean(trace.panelOwnerDomId && checkInstanceRotated(byEnd[trace.end], nodeIdByDomKey.get(trace.end + ':' + trace.panelOwnerDomId)));
    const ceiling = rotated ? null : boxCeiling(node, byEnd[trace.end]);
    // 外语变体框（2026-12-14 Lead 裁定）：稿上组件集有 lang 轴且含该语言时，
    // box-grow 上限取该语言变体内同位置 copy 的框（设计师给的外语框），不按简中锁死。
    // 与 maxWidth/maxHeight ceiling 并存取较宽者；变体框更小不构成上限（由 maxWidth 链与溢出核验兜底）。
    const variantCeiling = rotated ? null : variantCopyCeiling({ masterId: masterPartOf(trace.nodeId), inventory: inventories[trace.end], byId: byEnd[trace.end],
      lang, translation: source?.translation, baseLanguage: meta.baseLanguage });
    // HUG 语义适配（2026-12-15 Lead 裁定批准 A）：稿上 HUG 文本节点的简中快照尺寸
    // 不是设计上限。hug 上限与 boxCeiling/variantCeiling 并存取交集（都是硬边界——
    // HUG 包络与 maxWidth 链各自独立成立，可长空间是两边的共同部分）；无交集时
    // hug 上限单独生效。FIXED 行 hug 为 null，行为完全不变。
    const hugCeil = (() => {
      if (rotated || trace.role !== 'copy') return null;
      // 实例内 copy（nodeId 复合「I<实例>;<母版copy>」）：母版属变体组件集时，HUG
      // 上限取「实例框宽 - cn 变体内该 copy 的左右边距×缩放」（居中排版向两边长）。
      // 变体几何是稿面事实；实例尺寸不变。找不到 cn 变体/几何证据时回退自由节点模型。
      if (trace.nodeId?.includes(';')) {
        const instHug = hugInstanceCeilingForRow({ nodeId: trace.nodeId, inventory: inventories[trace.end], byId: byEnd[trace.end] });
        if (instHug) return instHug;
      }
      const hc = hugHorizontalCeiling(node, byEnd[trace.end], { dividerScan: dividerScan ? (imageNode) => dividerScan(imageNode, trace.end) : null });
      if (hc) {
        const vc = hugVerticalCeiling(node, byEnd[trace.end]);
        return { maxWidth: hc.maxWidth, direction: hc.direction, envelope: hc.envelope, evidence: hc.evidence,
          ...(hc.pushableFrameId ? { pushableFrameId: hc.pushableFrameId } : {}),
          ...(vc ? { maxHeight: vc.maxHeight } : {}) };
      }
      // 不可见 FIXED 容器放宽（2026-12-15 Lead 裁定）：FILL/FIXED 文本在纯定位容器链
      // 里时可长——上限是最近可见元素边界减稿面间距。有可见外观的 FIXED 返回 null 不变。
      const ic = invisibleContainerCeiling(node, byEnd[trace.end], { dividerScan: dividerScan ? (imageNode) => dividerScan(imageNode, trace.end) : null });
      if (ic) return { maxWidth: ic.maxWidth, maxHeight: ic.maxHeight, direction: ic.direction, envelope: ic.envelope, evidence: ic.evidence };
      return null;
    })();
    const mergedCeiling = (() => {
      const out = { ...(ceiling ?? {}) };
      if (variantCeiling) {
        if (variantCeiling.w != null && (out.w == null || variantCeiling.w > out.w)) out.w = variantCeiling.w;
        if (variantCeiling.h != null && (out.h == null || variantCeiling.h > out.h)) out.h = variantCeiling.h;
      }
      if (hugCeil) {
        // hug 上限是 cn 内容几何推导；设计师显式给的外语变体框（variantCeiling 来源）
        // 是更直接的稿面事实——变体框更宽时说明设计师已在外语变体里收紧了边距，
        // hug 的 cn 边距不构成上限（与既有「变体框更小不构成上限」条款同型）。
        // 无变体框来源时 hug 与 boxCeiling 取交集（两者都是硬边界）。
        const variantW = variantCeiling?.w != null;
        const variantH = variantCeiling?.h != null;
        if (hugCeil.maxWidth != null && !variantW) {
          const effectiveW = out.w == null ? hugCeil.maxWidth : Math.min(out.w, hugCeil.maxWidth);
          if (Number.isFinite(node.box?.w) && effectiveW <= node.box.w) delete out.w;
          else out.w = effectiveW;
        }
        if (hugCeil.maxHeight != null && !variantH) {
          const effectiveH = out.h == null ? hugCeil.maxHeight : Math.min(out.h, hugCeil.maxHeight);
          if (Number.isFinite(node.box?.h) && effectiveH <= node.box.h) delete out.h;
          else out.h = effectiveH;
        }
      }
      return Object.keys(out).length ? out : null;
    })();
    const face = faceByLocation.get(key);
    const resource = fonts.resources[face?.langs?.[lang]?.resource];
    const font = resource && b3.payloads.get(resource.path);
    const faceStackRefs = face ? [
      face.langs?.[lang]?.resource,
      ...(face.substitution?.fallbacks ?? []).map((item) => typeof item === 'string' ? item : item?.resource),
    ].filter((ref, index, all) => typeof ref === 'string' && ref && all.indexOf(ref) === index) : [];
    const faceStackFonts = faceStackRefs.map((ref) => fonts.resources[ref]).filter(Boolean)
      .map((resource) => b3.payloads.get(resource.path)).filter(Boolean);
    const sourceTranslation = source?.translation;
    const hasTranslation = typeof sourceTranslation === 'string' && Boolean(sourceTranslation.trim());
    const resolvedVariantCeiling = variantCeiling
      ?? (rotated && trace.nodeId?.includes(';')
        ? variantCopyCeiling({
          masterId: masterPartOf(trace.nodeId), inventory: inventories[trace.end], byId: byEnd[trace.end],
          lang, translation: sourceTranslation, baseLanguage: meta.baseLanguage,
        })
        : null);
    let variantNativeText = null;
    if (!hasTranslation && trace.nodeId?.includes(';')) {
      variantNativeText = typeof resolvedVariantCeiling?.variantText === 'string' && resolvedVariantCeiling.variantText.trim()
        ? resolvedVariantCeiling.variantText : null;
    }
    const effectiveTranslation = hasTranslation ? sourceTranslation : (variantNativeText ?? sourceTranslation);
    const audited = auditLocaleCopy({
      source:trace.text, translation:effectiveTranslation,
      fonts: faceStackFonts.length ? faceStackFonts : (font ? [font] : []), target:key, lang,
    });
    // 母语弹窗内的行：稿面原文即该语言定稿（裁定第 1 条），不计缺译文。
    const nativeCopy = audited.untranslated && inNativeModal(trace.end, node);
    const text = nativeCopy ? trace.text : audited.text;
    const untranslated = audited.untranslated && !nativeCopy;
    const warnings = audited.warnings;
    if (untranslated) lists.missingTranslations.push(anchor);
    const pendingReview = isPendingReviewRow(source);
    if (pendingReview) lists.pendingReviews.push({ ...anchor, sourceVersion: source?.sourceVersion ?? null });
    const selector = localeSelector(tag, trace.domId);
    // 无字体分配的未翻译行回落到第一个覆盖目标语言的 face：保证外语原文字形可渲染，
    // 否则按历史 system-ui 口径渲染成方框（字形核验彻底失真）。有 face 的正常行不受影响。
    need(face || untranslated || nativeCopy, '译文行缺字体分配：' + key);
    const effectiveFace = face ?? fonts.faces.find((candidate) => candidate.langs?.[lang]?.resource);
    if (!effectiveFace && untranslated) rules.add(selector + '[data-untranslated]{font-family:system-ui,sans-serif}');
    const effectiveStyle = effectiveTextFont(node.text);
    let targetFontBase = null;
    let targetStack = [];
    if (effectiveFace) {
      const weight = Number(effectiveFace.key.split('/').at(-1));
      need(Number.isInteger(weight) && weight > 0 && weight <= 1000, '字体字重无效：' + key);
      const targetWeight = Number.isFinite(effectiveStyle.weight) ? effectiveStyle.weight : weight;
      const resourceRefs = [
        effectiveFace.langs?.[lang]?.resource,
        ...(effectiveFace.substitution?.fallbacks ?? []).map((item) => typeof item === 'string' ? item : item?.resource),
      ].filter((ref, index, all) => typeof ref === 'string' && ref && all.indexOf(ref) === index);
      for (const [stackIndex, ref] of resourceRefs.entries()) {
        const effectiveResource = fonts.resources[ref];
        if (!effectiveResource) {
          if (stackIndex === 0) throw new Error('外语目标主字体资源不存在：' + key + ' / ' + ref);
          continue;
        }
        const effectiveFontBytes = b3.payloads.get(effectiveResource.path);
        if (!effectiveFontBytes) {
          // 主资源字节缺失必须直接失败，绝不能静默提升备用资源。
          if (stackIndex === 0) throw new Error('外语目标主字体缺字节：' + key + ' / ' + ref);
          continue;
        }
        const identity = identityOfResource(effectiveResource);
        if (effectiveResource.sha256 && identity.sha256 !== effectiveResource.sha256) {
          throw new Error('外语目标字体摘要与身份不一致：' + key);
        }
        const family = addFont(effectiveResource, targetWeight, identity.axes?.wght);
        const sameFamily = !identity.family || !effectiveStyle.family || identity.family === effectiveStyle.family;
        const targetFamily = identity.family ?? effectiveStyle.family;
        const resolution = resolveFontInstance({
          identity,
          resource: { sha256: effectiveResource.sha256 ?? identity.sha256 },
          // 目标族不同时不能把源族 PS 带过去；目标按自身命名实例/合法字重与 fvar 推导。
          text: {
            ...node.text,
            fontFamily: targetFamily,
            fontWeight: effectiveStyle.weight,
            fontStyle: effectiveStyle.style,
            fontPostScriptName: sameFamily ? effectiveStyle.postScriptName : null,
          },
          faceFamily: targetFamily,
        });
        const axisKeys = Object.keys(identity.axes ?? {});
        const hasMultiAxis = axisKeys.some((axis) => axis !== 'wght');
        const identityMode = hasMultiAxis ? 'multi-axis' : (axisKeys.includes('wght') ? 'wght-only' : 'static');
        if (hasMultiAxis !== resolution.applied || (hasMultiAxis && !resolution.axes)) {
          throw new Error('外语目标字体身份与轴解析不一致：' + key);
        }
        targetStack.push({
          alias: family,
          family: identity.family ?? null,
          familyAliases: familyAliasesForResource({ identity }),
          postscript: identity.postscript ?? null,
          postscriptAliases: postscriptAliasesForResource({
            identity,
            weight: targetWeight,
            axes: resolution.applied ? resolution.axes : null,
            instance: resolution.instance,
          }),
          expectedWeight: targetWeight,
          identityMode,
          multiAxis: hasMultiAxis,
          styleApplied: resolution.applied,
          expectedAxes: resolution.applied ? { ...resolution.axes } : null,
          variationSettings: resolution.applied ? resolution.variationSettings : null,
          bytes: effectiveFontBytes,
        });
      }
      if (targetStack.length) {
        const primary = targetStack[0];
        // 静态/仅 wght 目标也必须显式 normal 清掉基础语多轴残留，绝不沿用基础语轴/PS。
        const variation = primary.styleApplied
          ? 'font-variation-settings:' + primary.variationSettings + ';'
          : 'font-variation-settings:normal;';
        rules.add(selector + '{font-family:' + targetStack.map((item) => item.alias).join(',') + ',sans-serif;' + variation + '}');
        targetFontBase = {
          alias: primary.alias,
          family: primary.family,
          familyAliases: primary.familyAliases,
          postscript: primary.postscript,
          postscriptAliases: primary.postscriptAliases,
          identityMode: primary.identityMode,
          multiAxis: primary.multiAxis,
          styleApplied: primary.styleApplied,
          expectedWeight: primary.expectedWeight,
          expectedAxes: primary.expectedAxes,
          variationSettings: primary.variationSettings,
        };
      }
    }
    // 用户原则 C（2026-12-15）：稿上有该语言 lang 变体的实例，文字以变体稿为准；
    // 与译表冲突时记录到 variantConflicts 上报，不拦。无变体才用译表（原则 B 回退）。
    let finalText = text;
    if (!untranslated || true) {
      const vc = resolvedVariantCeiling;
      // 原则 C 取稿面文字的唯一有效情形就是「与译表不同」——规范化比较在标点级
      // 相同（如译表带尾标点、稿面不带）时 conflictsTranslation
      // 为假，但若按译表落字就带着稿上没有的标点渲染出来（2026-12-17 Lead 实审发现
      // en 下载按钮带感叹号）。只要拿到了变体文字就以变体为准；与译表规范化仍不同的
      // 记入 variantConflicts 上报，不拦。
      if (typeof vc?.variantText === 'string' && vc.variantText.trim() && vc.variantText !== finalText) {
        if (vc.conflictsTranslation) {
          lists.variantConflicts = lists.variantConflicts ?? [];
          lists.variantConflicts.push({ ...anchor, translation: source?.translation ?? null, variantText: vc.variantText });
        }
        finalText = vc.variantText;
      }
    }
    if (/^en(?:-|$)/i.test(String(lang ?? '')) && typeof finalText === 'string') {
      const normalizedFinal = normalizeEnglishQuotesText(finalText, { lang });
      if (normalizedFinal !== finalText) {
        if (!warnings.includes('英文弯引号已规范为 ASCII 直引号')) {
          warnings.push('英文弯引号已规范为 ASCII 直引号');
        }
        finalText = normalizedFinal;
      }
    }
    if (warnings.length) lists.translationWarnings.push({ ...anchor, warnings });
    // 未翻译文案也按目标语字体排版（2026-12-13 修复）：原稿本身就是外语的文字
    //（韩文隐私说明等）在对应语言页不该被 system-ui 替换字体——系统字体未必有
    // 该字形会渲染成「—」方框，导致后续核验拿不到真实字体与墨迹。未翻译的
    // 中文底字落到外语字形会缺字，那是翻译缺口本身要拦的表现，不该靠换字体掩盖。
    let targetFont = null;
    if (targetFontBase) {
      const textChars = [...new Set([...String(finalText)].filter((ch) => ![10, 13, 32].includes(ch.codePointAt(0))))];
      const resources = targetStack.map((item, index) => {
        let coveredChars = null;
        let missingChars = null;
        let coverageError = null;
        try {
          const missing = missingGlyphs(item.bytes, finalText);
          missingChars = textChars.filter((ch) => missing.includes(ch));
          coveredChars = textChars.filter((ch) => !missing.includes(ch));
        } catch (error) {
          coverageError = String(error?.message ?? error);
        }
        return {
          alias: item.alias,
          postscript: item.postscript,
          family: item.family,
          familyAliases: item.familyAliases,
          postscriptAliases: item.postscriptAliases,
          primary: index === 0,
          identityMode: item.identityMode,
          multiAxis: item.multiAxis,
          expectedAxes: item.expectedAxes,
          coveredChars,
          missingChars,
          coverageError,
        };
      });
      targetFont = { ...targetFontBase, resources };
    }
    const sourceFontSize = Number(node.text.fontSize);
    const lineHeight = Number(node.text.lineHeightPercent) > 0
      ? sourceFontSize * Number(node.text.lineHeightPercent) / 100
      : Number(node.text.lineHeight) > 0 ? Number(node.text.lineHeight) : sourceFontSize * 1.2;
    const effects = (node.text.effects ?? []).filter((effect) => ['DROP_SHADOW', 'INNER_SHADOW', 'LAYER_BLUR'].includes(effect?.type));
    const fontGeometry = {
      fontSize: node.text.fontSize ?? null,
      fontWeight: effectiveStyle.weight ?? node.text.fontWeight ?? null,
      fontItalic: /italic/i.test(String(effectiveStyle.style ?? effectiveStyle.postScriptName ?? node.text.fontStyle ?? node.text.fontPostScriptName ?? '')),
      letterSpacing: Number.isFinite(Number(node.text.letterSpacing)) ? Number(node.text.letterSpacing) : 0,
      lineHeight: Number.isFinite(lineHeight) ? lineHeight : null,
      autoResize: node.text.autoResize ?? null,
      autoWidth: node.text.autoResize === 'WIDTH_AND_HEIGHT',
      singleLine: typeof finalText === 'string' && !finalText.includes('\n'),
      noRotation: !(Number(node.rotation ?? 0) % 360),
      noEffects: effects.length === 0 && !(Number(node.text.strokeWeight) > 0),
      renderBox: node.renderBox ? { w: node.renderBox.w, h: node.renderBox.h } : null,
      layoutWidth: node.parentBox?.w ?? node.pageBox?.w ?? null,
    };
    rows.push({ ...anchor, lang, source:trace.text, text: finalText, untranslated,
      review: pendingReview ? 'pending' : null, ...(pendingReview ? { sourceVersion: source?.sourceVersion ?? null } : {}), parent:node.parentId,
      role:trace.role, box:node.parentBox, fontSize:node.text.fontSize, fontSource:node.text.fontSize,
      ...(targetFont ? { targetFont } : {}), fontGeometry,
      ...(mergedCeiling ? { ceiling:mergedCeiling } : {}), ...(hugCeil ? { hug:hugCeil } : {}),
      ...(rotated ? { rotated: true } : {}) });
  }
  const messageList = new RegExp("(?:^|[,{]\\s*)" + (tag === 'en' || tag === 'ja' || tag === 'ko' ? tag : "'" + tag + "'") + ":\\s*\\['([^']*)','([^']*)'\\]").exec(runtimeSource);
  need(messageList && messageList[1] && messageList[2], '无法定位当前运行时的提示文案：' + tag);
  const messages = messageList.slice(1);
  const messageResources = fonts.faces.filter((face) => face.key.endsWith('/400')).map((face) => fonts.resources[face.langs[lang].resource]);
  const messageFont = messageResources.find((font) => !missingGlyphs(b3.payloads.get(font.path), messages.join(' ')).length);
  need(messageFont, '缺覆盖当前语言 messages 的已核验字体：' + tag);
  rules.add(localeSelector(tag, 'site-status') + '{font-family:' + addFont(messageFont, 400) + ',sans-serif}');
  const locked = readLocaleLocks(originalCss, tag, rows);
  rows.forEach((row) => { row.locked = locked.includes(row.id); });
  const images = [];
  const assets = payloadJson(b3, PACK_FILES.assets);
  for (const trace of meta.nodes.filter((item) => item.asset)) {
    if (isHiddenKey(trace.end, trace.nodeId)) continue;
    const node = byEnd[trace.end].get(trace.nodeId);
    const resolved = resolveLocaleImageTarget({ node, nodes: byEnd[trace.end], lang, baseLanguage: meta.baseLanguage });
    if (resolved.skip) continue;
    need(!resolved.ambiguous, '缺唯一外语图绑定：' + keyOf(trace.end, trace.nodeId));
    const target = resolved.target;
    const plans = target ? assets.filter((item) => item.end === trace.end && item.nodeId === target.id) : [];
    need(!target || plans.length === 1, '缺外语图导出计划：' + keyOf(trace.end, trace.nodeId));
    images.push({ id:trace.domId, asset:trace.asset, plan:plans[0] });
    // 闸（2026-12-13 用户必修）：有 lang 变体体系（实例选了合法 lang 变体）却拿不到
    // 目标语言的外语图——无论变体不存在还是变体存在但导出计划缺失——必须报
    // missingImages，不能悄悄回落中文。
    if (!plans.length && (target || resolved.inLangSet)) lists.missingImages.push({ end:trace.end, screen:trace.module, nodeId:trace.nodeId, id:trace.domId });
  }
  // 非 copy 实例行（btn/img 等容器与图）的原则 A 隐藏：copy 循环只覆盖文本 trace，
  // 按钮行、装饰图等结构不在变体里的同样不存在于该语言。
  for (const trace of meta.nodes) {
    if (!trace.nodeId?.includes(';') || !trace.domId) continue;
    if (trace.role === 'copy') continue; // copy 已在主循环处理
    if (presenceOf(trace.end, trace.nodeId) === false && !hiddenNodeKeys.has(trace.end + ':' + trace.nodeId)) {
      hiddenNodeKeys.add(trace.end + ':' + trace.nodeId);
      lists.variantHidden.push({ end: trace.end, screen: trace.module, nodeId: trace.nodeId, id: trace.domId });
    }
  }
  // 对称分栏检测（2026-12-17 Lead「时间组视觉居中」裁定，同事反馈驱动）：
  // 「有可见分隔线、两侧镜像结构」的分组——分隔线固定，左右两卡关于分隔线对称。
  // 稿面设计真实几何中，cn 墨迹中心就是设计师的意图中心（时间组实证：cn 左右墨迹
  // 中心在分隔线两侧等距）。检测与居中因此不依赖条带内边距几何，而用镜像配对：
  // 同端、y 带重叠、盒中心水平间距显著（>2倍自身宽）、高度相近、结构上互为镜像的
  // copy 对配成一组；配对中心 = 分隔线位置，各行 cn 盒中心相对配对中心的偏移即
  // 「意图槽位」。外语行居中到同一槽位（墨迹对墨迹）。
  {
    const copyRows = rows.filter((row) => row.role === 'copy' && !row.hidden && row.box
      && Number.isFinite(row.box.x) && Number.isFinite(row.box.w));
    const byEndRows = new Map();
    for (const row of copyRows) {
      const list = byEndRows.get(row.end) ?? [];
      list.push(row);
      byEndRows.set(row.end, list);
    }
    for (const [endName, endRows] of byEndRows) {
      for (let i = 0; i < endRows.length; i++) {
        const a = endRows[i];
        if (a.splitGroup) continue;
        for (let j = i + 1; j < endRows.length; j++) {
          const b = endRows[j];
          if (b.splitGroup || a.id === b.id) continue;
          // y 带重叠且顶部对齐（同一张卡里的标题/日期 y 不同不会配对）
          const yOverlap = Math.min(a.box.y + a.box.h, b.box.y + b.box.h) - Math.max(a.box.y, b.box.y);
          if (yOverlap < Math.min(a.box.h, b.box.h) * 0.6) continue;
          if (Math.abs(a.box.y - b.box.y) > Math.min(a.box.h, b.box.h) * 0.5) continue;
          // 水平间距显著且高度相近
          const acx = a.box.x + a.box.w / 2, bcx = b.box.x + b.box.w / 2;
          const gap = Math.abs(bcx - acx);
          if (gap < Math.max(a.box.w, b.box.w) * 2) continue;
          if (Math.abs(a.box.h - b.box.h) > Math.min(a.box.h, b.box.h) * 0.4) continue;
          // 必须确有垂直分隔线：两盒之间的中点落在扫出的分隔线 ± 条带 5% 内，
          // 否则只是碰巧同行的两个文本（首屏并排按钮文案等）。
          const midCx = (acx + bcx) / 2;
          const node = byEnd[endName].get(a.nodeId);
          if (!node) continue;
          const chain = [node, ...(node.ancestorIds ?? []).map((id) => byEnd[endName].get(id)).filter(Boolean)];
          let stripHit = null;
          for (const anc of chain) {
            if (!Number.isFinite(anc.box?.w) || anc.box.w < 300) continue;
            const imgs = [anc, ...[...byEnd[endName].values()].filter((n) => (n.ancestorIds ?? []).includes(anc.id))]
              .filter((n) => ((n.style?.fills ?? []).some((fill) => fill?.type === 'IMAGE') || n.sliceExport != null || n.role === 'img'))
              .filter((n) => Number.isFinite(n.box?.w) && Number.isFinite(n.box?.x) && n.box.w >= anc.box.w * 0.4);
            for (const imgNode of imgs) {
              const scan = dividerScan ? dividerScan(imgNode, endName) : null;
              if (!scan?.length) continue;
              for (const d of scan) {
                if (Math.abs(d.x - midCx) < gap * 0.15 && d.x > Math.min(a.box.x + a.box.w, b.box.x + b.box.w)
                  && d.x < Math.max(a.box.x, b.box.x) + (a.box.x < b.box.x ? 0 : 0)) {
                  stripHit = { divider: d.x, imageNodeId: imgNode.id };
                  break;
                }
              }
              if (stripHit) break;
            }
            if (stripHit) break;
          }
          if (!stripHit) continue;
          // 配对成立：记双方 splitGroup。槽位 = cn 盒中心（设计绝对坐标，成品里
          // 变换链不改盒位置——仅 foreign 排版调整），居中 pass 用墨迹中心对齐。
          const band = Math.round(a.box.y / 20);
          for (const [row, cx] of [[a, acx], [b, bcx]]) {
            row.splitGroup = {
              divider: stripHit.divider, pairId: row === a ? b.id : a.id,
              slotCxDesign: cx, key: stripHit.imageNodeId, band,
            };
          }
          break;
        }
      }
    }
  }
  // domId 归并：隐藏的清单节点映射到成品 domId（含连带隐藏的弹层根）。
  // 弹窗 auto-layout frame flex 化（2026-12-17 Lead (c) 裁定）：弹窗内被编译压平的
  // 无角色 auto-layout frame 收集进 flexFrames（DOM 包裹 + CSS 生成消费），其子孙
  // copy 行标注 flexAuto——溢出判定豁免（flex 自然换行 + HUG 高度合法增长），
  // 遮挡判定保留。
  const flexFrames = [];
  for (const end of meta.ends ?? []) {
    let modalFrames = [];
    try { modalFrames = collectModalFlexFrames({ end, inventory: inventories[end], byId: byEnd[end] }); } catch { /* 单端失败不拖垮整体——无 frame 即空 */ }
    flexFrames.push(...modalFrames);
    try {
      const excludeFrameIds = new Set(modalFrames.map((frame) => frame.frameId));
      const hugFrames = collectHorizontalHugFlexFrames({ end, byId: byEnd[end], metaNodes: meta.nodes, excludeFrameIds, hiddenNodeKeys });
      flexFrames.push(...hugFrames);
    } catch { /* 单端失败不拖垮整体——无 frame 即空 */ }
  }
  if (flexFrames.length) {
    for (const frame of flexFrames) {
      if (frame.kind !== 'horizontal-hug-row') continue;
      const copyChild = (frame.children ?? []).find((child) => child.text);
      if (!copyChild) continue;
      const copyRow = rows.find((row) => row.end === frame.end && row.nodeId === copyChild.id);
      const maxCopyWidth = copyRow?.ceiling?.w ?? copyRow?.box?.w;
      if (Number.isFinite(maxCopyWidth) && maxCopyWidth > 0) frame.maxCopyWidth = maxCopyWidth;
    }
    for (const row of rows) {
      const node = byEnd[row.end]?.get(row.nodeId);
      const chain = [row.parent, ...(node?.ancestorIds ?? [])].filter(Boolean);
      if (flexFrames.some((frame) => frame.end === row.end && frame.kind !== 'horizontal-hug-row' && chain.includes(frame.frameId))) row.flexAuto = true;
      if (flexFrames.some((frame) => frame.end === row.end && frame.kind === 'horizontal-hug-row' && chain.includes(frame.frameId))) row.flexPushRow = true;
    }
  }
  const hiddenDomIds = hiddenNodeKeysToDomIds(hiddenNodeKeys, meta);
  return { lang, tag, rows, rules, files, lists, images, locked, byEnd, hiddenNodeKeys, hiddenDomIds, flexFrames };
}

// 实例内 copy 的 HUG 上限（2026-12-15 Lead 裁定 A 扩展）：母版 copy 在组件集里的
// autoResize WIDTH_AND_HEIGHT 就是 hug-contents——实例框宽减 cn 变体内左右边距即上限。
// 非变体体系实例或证据不全返回 null（调用方回退自由节点模型/无上限）。
function hugInstanceCeilingForRow({ nodeId, inventory, byId }) {
  const instanceId = /^I?([^;]+);/.exec(nodeId)?.[1];
  const masterId = masterPartOf(nodeId);
  if (!instanceId || !masterId) return null;
  const instance = byId?.get(instanceId);
  const instW = instance?.box?.w;
  if (!Number.isFinite(instW)) return null;
  const sets = inventory?.attachments?.componentSets ?? [];
  for (const set of sets) {
    for (const variant of set.variants ?? []) {
      const root = (variant.nodes ?? []).find((n) => n.type === 'COMPONENT');
      const copy = (variant.nodes ?? []).find((n) => n.id === masterId);
      if (!root || !copy) continue;
      // 变体语言判定与 step-2 同口径：优先 componentProperties.lang，回退名「lang=xx」。
      const props = variant.componentProperties ?? {};
      const rawLang = props.lang?.value ?? props.lang ?? (/lang=(\w+)/i.exec(variant.name ?? '')?.[1] ?? '');
      const lang = String(rawLang).toLowerCase();
      if (lang !== 'cn') continue;
      const lm = copy.box.x - root.box.x;
      const rm = (root.box.x + root.box.w) - (copy.box.x + copy.box.w);
      if (![lm, rm].every((v) => Number.isFinite(v) && v >= -1)) return null;
      const align = copy.text?.align;
      const out = hugInstanceCeiling({ lm, rm, instanceW: instW, scale: instW / root.box.w, align });
      return out ? { maxWidth: out.maxWidth, direction: out.direction, evidence: out.evidence } : null;
    }
  }
  return null;
}

export function parseConfig(source) {
  const contract = /^window\.OnePageConfig = JSON\.parse\((".*")\);\s*$/.exec(source);
  need(contract, '不支持的 C2/C4 基础配置格式');
  return JSON.parse(JSON.parse(contract[1]));
}

export function localeConfig(source, tag) {
  const config = parseConfig(source);
  config.language = tag;
  return 'window.OnePageConfig = JSON.parse(' + JSON.stringify(JSON.stringify(config)) + ');\n';
}

export function regionalActions(source, tag) {
  const config = parseConfig(source);
  return Object.entries(config.actions ?? {}).flatMap(([id, action]) => {
    const regional = action.type === 'open-link' && Object.hasOwn(config.social ?? {}, action.key) && config.social[action.key];
    return regional && typeof regional === 'object' && (regional.platform === 'wechat' && tag !== 'zh-CN'
      || regional.regions?.length && !regional.regions.includes(tag)) ? [id] : [];
  });
}

export function localeRuntime(source, filterCases) {
  if (!filterCases.length) return null;
  const byOwner = Object.create(null);
  for (const { owner, path } of filterCases) {
    const paths = byOwner[owner] ??= [];
    if (!paths.some((known) => JSON.stringify(known) === JSON.stringify(path))) paths.push(path);
  }
  const anchor = '      const rows = dataValue(data, binding.data.path);';
  need(source.split(anchor).length === 2, '已批准运行时缺唯一 H31 列表插入点');
  const replacement = [
    '      let rows = dataValue(data, binding.data.path);',
    '      const localePaths = own(JSON.parse(' + JSON.stringify(JSON.stringify(byOwner)) + '), id);',
    '      if (Array.isArray(rows) && localePaths) rows = rows.filter((row) => localePaths.every((path) => {',
    '        const value = locale(dataValue(data, path, row, node.dataset.nodeKey));',
    '        return value != null && (typeof value !== "string" || value.trim() !== "");',
    '      }));',
  ].join('\n');
  return source.replace(anchor, () => replacement);
}

export async function localeHtml(page, source, { tag, lang, rows, images, excluded = [], localizedRuntime = false, flexFrames = [] }, baseTag) {
  const preparedRows = rows.map((row) => {
    const pendingReview = isPendingReviewRow(row);
    if (row?.wrapAtomicTokens !== true) return { ...row, pendingReview };
    const normalized = String(row.text ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    return { ...row, pendingReview, atomicTokenRanges: extractAtomicTokenRanges(normalized) };
  });
  return page.evaluate(({ source, tag, lang, rows, images, excluded, localizedRuntime, baseTag, flexFrames }) => {
    const doc = new DOMParser().parseFromString(source, 'text/html');
    if (doc.documentElement.lang !== baseTag) throw new Error('基础语言标签不匹配');
    doc.documentElement.lang = tag;
    const config = doc.querySelector('script[src="js/config.js"]');
    if (!config) throw new Error('缺基础配置脚本锚点');
    config.setAttribute('src', 'js/config-' + lang + '.js');
    if (localizedRuntime) {
      const scripts = doc.querySelectorAll('script[src="js/main.js"]');
      if (scripts.length !== 1) throw new Error('缺唯一基础运行时锚点');
      scripts[0].setAttribute('src', 'js/main-' + lang + '.js');
    }
    const scopes = [doc];
    for (const scope of scopes) for (const template of scope.querySelectorAll('template')) scopes.push(template.content);
    const anchors = (id) => scopes.flatMap((scope) => [...scope.querySelectorAll('#' + CSS.escape(id))]);
    for (const id of excluded) for (const node of anchors(id)) {
      node.hidden = true;
      node.inert = true;
    }
    const visited = new Set();
    const oldTitle = doc.title;
    for (const row of rows) {
      if (visited.has(row.id)) throw new Error('重复制作锚点：' + row.id);
      visited.add(row.id);
      const nodes = anchors(row.id);
      if (!nodes.length) throw new Error('缺成品文案锚点：' + row.id);
      for (const node of nodes) {
        const target = node.querySelector(':scope > [data-slogan-ink]') ?? node;
        // HTML 规范：解析时 \r\n 与裸 \r 统一归一成 \n（issue：E 阶段 copy-\r\n 文案
        // 永远对不上成品 DOM）。比较前两側同归一；写回译文同样归一，保持一致。
        const normNl = (value) => String(value ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
        // 输入模拟 copy（issue #231 决办 B 的 <input data-input-kind>）：稿上原文在 placeholder/aria-label
        // 属性里而不在文本节点。属性值同样经 HTML 换行归一，比较与写回走 placeholder。
        if (target.tagName === 'INPUT') {
          const current = target.getAttribute('placeholder') ?? '';
          if (normNl(current) !== normNl(row.source)) throw new Error('成品文字已漂移：' + row.id);
          target.setAttribute('placeholder', normNl(row.text));
          if (target.getAttribute('aria-label') === current) target.setAttribute('aria-label', normNl(row.text));
          if (row.untranslated) node.setAttribute('data-untranslated', '');
          if (row.pendingReview) node.setAttribute('data-copy-review', 'pending');
          continue;
        }
        const copy = [...target.childNodes].filter((child) => child.nodeType === Node.TEXT_NODE && child.data.trim());
        if (copy.length !== 1 || normNl(copy[0].data) !== normNl(row.source)) throw new Error('成品文字已漂移：' + row.id);
        if (row.wrapAtomicTokens === true && Array.isArray(row.atomicTokenRanges) && row.atomicTokenRanges.length) {
          const value = normNl(row.text);
          const flow = doc.createElement('span');
          flow.setAttribute('data-atomic-flow', '');
          flow.setAttribute('style', 'display:inline');
          let cursor = 0;
          for (const range of row.atomicTokenRanges) {
            const start = Math.max(cursor, Math.min(value.length, range.start));
            const end = Math.max(start, Math.min(value.length, range.end));
            if (start > cursor) flow.appendChild(doc.createTextNode(value.slice(cursor, start)));
            if (end > start) {
              const span = doc.createElement('span');
              span.setAttribute('data-atomic-token', '');
              span.setAttribute('style', 'white-space:nowrap');
              span.textContent = value.slice(start, end);
              flow.appendChild(span);
            }
            cursor = end;
          }
          if (cursor < value.length) flow.appendChild(doc.createTextNode(value.slice(cursor)));
          copy[0].parentNode.replaceChild(flow, copy[0]);
        } else {
          copy[0].data = normNl(row.text);
        }
        if (row.untranslated) node.setAttribute('data-untranslated', '');
        if (row.pendingReview) node.setAttribute('data-copy-review', 'pending');
        // <title> 文本经 HTML 空白折叠规则处理（\r\n/\n/\t/连续空格→单个空格），
        // 永远不含换行，不能与 body 文本同一规则比——按折叠后的空白语义比较与写回。
        const collapsed = (value) => normNl(value).replace(/\s+/g, ' ').trim();
        if (node.tagName === 'H1' && collapsed(oldTitle) === collapsed(row.source) && doc.title === oldTitle) doc.title = collapsed(row.text);
      }
    }
    // 弹窗 flex frame DOM 包裹（2026-12-17 Lead (c) 裁定）：编译压平的 auto-layout
    // frame 在外语页重新包回 wrapper，children 按稿面 directChildIds 顺序移入，
    // 交给 CSS flex 原生语义排版。找不到任何 child 的 frame 静默跳过
    //（该弹窗可能此语言隐藏）。
    for (const frame of flexFrames ?? []) {
      const ids = frame.childDomIds ?? [];
      if (!ids.length) continue;
      const els = ids.map((id) => anchors(id)[0] ?? null);
      const hugRow = frame.kind === 'horizontal-hug-row';
      const cleanClass = hugRow
        ? (frame.className ?? 'flex-frame-' + String(frame.end ?? '').replace(/[^a-zA-Z0-9_-]/g, '_') + '-' + String(frame.frameId).replace(/[^a-zA-Z0-9_-]/g, '_'))
        : 'flex-frame-' + String(frame.frameId).replace(/[^a-zA-Z0-9_-]/g, '_');
      const frameData = hugRow ? String(frame.end ?? '') + '-' + String(frame.frameId) : String(frame.frameId);
      if (hugRow) {
        if (els.some((el) => !el)) continue;
        const parent = els[0].parentElement;
        if (!parent || els.some((el) => el.parentElement !== parent)) continue;
        const wrapper = doc.createElement('div');
        wrapper.setAttribute('data-flex-frame', frameData);
        wrapper.setAttribute('class', 'flex-frame ' + cleanClass);
        parent.insertBefore(wrapper, els[0]);
        for (const el of els) wrapper.appendChild(el);
        continue;
      }
      const first = els.find(Boolean);
      if (!first) continue;
      const parent = first.parentElement;
      if (!parent) continue;
      const wrapper = doc.createElement('div');
      wrapper.setAttribute('data-flex-frame', frameData);
      wrapper.setAttribute('class', 'flex-frame ' + cleanClass);
      parent.insertBefore(wrapper, first);
      for (const el of els) {
        if (el && el.parentElement === parent) wrapper.appendChild(el);
      }
    }
    for (const image of images) {
      const nodes = anchors(image.id);
      if (!nodes.length) throw new Error('缺成品图片锚点：' + image.id);
      for (const node of nodes) {
        if (!image.replacement) node.setAttribute('data-untranslated-image', '');
        for (const art of node.querySelectorAll(':scope > img, :scope > noscript > img')) {
          if (image.replacement) art.setAttribute('data-locale-image', 'replaced');
          else {
            art.setAttribute('data-locale-image', 'missing');
            art.setAttribute('data-untranslated-image', '');
          }
          for (const attribute of ['data-src','src']) if (art.getAttribute(attribute) === image.asset) {
            if (image.replacement) art.setAttribute(attribute, image.replacement);
            else art.removeAttribute(attribute);
          }
        }
      }
      for (const preload of doc.querySelectorAll('link[rel="preload"]')) if (preload.getAttribute('href') === image.asset) {
        if (image.replacement) preload.setAttribute('href', image.replacement);
        else preload.remove();
      }
    }
    return '<!doctype html>\n' + doc.documentElement.outerHTML + '\n';
  }, { source, tag, lang, rows: preparedRows, images, excluded, localizedRuntime, baseTag, flexFrames });
}

export const DEFAULT_LANG_WHITELIST_PATH = fileURLToPath(new URL('../../config/lang-whitelist.json', import.meta.url));

function normalizeWhitelistTerms(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((term) => typeof term === 'string' && term.trim()).map((term) => term))];
}

function mergeWhitelist(base, extra) {
  if (!extra || typeof extra !== 'object') return base;
  const global = normalizeWhitelistTerms([...base.global, ...normalizeWhitelistTerms(extra.global)]);
  const byLang = { ...base.byLang };
  if (extra.byLang && typeof extra.byLang === 'object' && !Array.isArray(extra.byLang)) {
    for (const [lang, terms] of Object.entries(extra.byLang)) {
      byLang[lang] = normalizeWhitelistTerms([...(byLang[lang] ?? []), ...normalizeWhitelistTerms(terms)]);
    }
  }
  return { version: 1, global, byLang };
}

export function loadLangWhitelist({ basePath = DEFAULT_LANG_WHITELIST_PATH, overridePath = null, inline = null } = {}) {
  let base = { version: 1, global: [], byLang: {} };
  if (basePath && existsSync(basePath)) {
    try {
      base = mergeWhitelist(base, JSON.parse(readFileSync(basePath, 'utf8')));
    } catch { /* 坏模板按空白名单处理 */ }
  }
  if (overridePath && existsSync(overridePath)) {
    try {
      base = mergeWhitelist(base, JSON.parse(readFileSync(overridePath, 'utf8')));
    } catch { /* 坏覆盖文件忽略 */ }
  }
  if (inline) base = mergeWhitelist(base, inline);
  return { version: 1, global: base.global, byLang: base.byLang };
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function whitelistTermsFor(whitelist, lang) {
  const terms = [
    ...normalizeWhitelistTerms(whitelist?.global),
    ...normalizeWhitelistTerms(whitelist?.byLang?.[lang]),
  ];
  return [...new Set(terms)].sort((a, b) => b.length - a.length);
}

function stripWhitelist(text, terms = []) {
  let out = String(text ?? '');
  for (const term of terms) {
    if (!term) continue;
    if (/^[\x00-\x7F]+$/.test(term)) {
      out = out.replace(new RegExp(escapeRegExp(term), 'gi'), '');
    } else {
      out = out.split(term).join('');
    }
  }
  return out;
}

const CJK_HAN = /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]/u;
const KANA = /[\u3040-\u309F\u30A0-\u30FF]/u;
const HAN_SCRIPT_TABLES_PATH = fileURLToPath(new URL('../../config/han-script-tables.json', import.meta.url));
// 基于权威 OpenCC STCharacters (Apache-2.0) 与 JIS X 0208 Level 1 离线生成的独立纯简体字集：
// - simplifiedForTw 与 simplifiedForJp 彼此解耦，互不干扰；
// - tw 排除现代合法繁体字并辅以 twSimplifiedWords；jp 排除 JIS 合法新字体并辅以 jpSimplifiedWords。
let cachedHanScriptSets = null;
function hanScriptSets() {
  if (cachedHanScriptSets) return cachedHanScriptSets;
  const raw = JSON.parse(readFileSync(HAN_SCRIPT_TABLES_PATH, 'utf8'));
  const twSimplified = new Set([...String(raw.simplifiedForTw ?? '')]);
  const jpSimplified = new Set([...String(raw.simplifiedForJp ?? '')]);
  const twSimplifiedWords = Array.isArray(raw.twSimplifiedWords)
    ? raw.twSimplifiedWords.filter((word) => typeof word === 'string' && word.length > 0)
    : [];
  const jpSimplifiedWords = Array.isArray(raw.jpSimplifiedWords)
    ? raw.jpSimplifiedWords.filter((word) => typeof word === 'string' && word.length > 0)
    : [];
  cachedHanScriptSets = { twSimplified, jpSimplified, twSimplifiedWords, jpSimplifiedWords };
  return cachedHanScriptSets;
}

function hasSimplifiedResidualForTw(text) {
  const { twSimplified, twSimplifiedWords } = hanScriptSets();
  const str = String(text ?? '');
  for (const ch of str) {
    if (twSimplified.has(ch)) return true;
  }
  for (const word of twSimplifiedWords) {
    if (str.includes(word)) return true;
  }
  return false;
}

function hasSimplifiedResidualForJp(text) {
  const { jpSimplified, jpSimplifiedWords } = hanScriptSets();
  const str = String(text ?? '');
  for (const ch of str) {
    if (jpSimplified.has(ch)) return true;
  }
  for (const word of jpSimplifiedWords) {
    if (str.includes(word)) return true;
  }
  return false;
}
const normalizeCompare = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();

export function scanSourceLanguageResiduals({ entries, lang, baseLanguage = 'cn', whitelist = null }) {
  const list = Array.isArray(entries) ? entries : [];
  if (lang === baseLanguage) return { ok: true, count: 0, lang, baseLanguage, residuals: [] };
  const terms = whitelistTermsFor(whitelist, lang);
  const residuals = [];
  for (const entry of list) {
    if (!entry || entry.visible === false) continue;
    const text = String(entry.text ?? '');
    if (!text.trim()) continue;
    const stripped = stripWhitelist(text, terms);
    const strippedNorm = normalizeCompare(stripped);
    if (!strippedNorm) continue;
    const sourceText = typeof entry.sourceText === 'string' ? entry.sourceText : '';
    const sourceStrippedNorm = sourceText ? normalizeCompare(stripWhitelist(sourceText, terms)) : '';
    let reason = null;
    if (baseLanguage === 'cn') {
      if (lang === 'en' || lang === 'kr') {
        if (CJK_HAN.test(stripped)) reason = 'cjk-in-non-han-locale';
      } else if (lang === 'jp') {
        if (hasSimplifiedResidualForJp(stripped)) {
          reason = 'source-han-residual-in-jp';
        } else if (!KANA.test(stripped) && sourceText && CJK_HAN.test(sourceText) && strippedNorm === sourceStrippedNorm) {
          reason = 'source-han-residual-in-jp';
        }
      } else if (lang === 'tw') {
        if (hasSimplifiedResidualForTw(stripped)) reason = 'simplified-han-in-tw';
      }
    } else if (sourceText && /[A-Za-z]/.test(sourceText)) {
      const cleaned = stripWhitelist(sourceText, terms).replace(/[\d\p{P}\p{S}\s]/gu, '');
      if (cleaned && strippedNorm === sourceStrippedNorm) reason = 'untranslated-source-text';
    }
    if (!reason) continue;
    residuals.push({
      text,
      strippedText: stripped,
      ...(sourceText ? { sourceText } : {}),
      ...(entry.domId != null ? { domId: entry.domId } : {}),
      ...(entry.selector != null ? { selector: entry.selector } : {}),
      reason,
    });
  }
  return { ok: residuals.length === 0, count: residuals.length, lang, baseLanguage, residuals };
}

const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
function decodeHtmlEntities(text) {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)));
}

function readHtmlAttr(attrs, name) {
  const re = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i');
  const m = re.exec(' ' + attrs);
  return m ? decodeHtmlEntities(m[1] ?? m[2] ?? m[3] ?? '') : null;
}

function isHiddenByAttrs(attrs) {
  const padded = ' ' + attrs;
  if (/\s(?:hidden|inert)(?:\s|=|$)/i.test(padded)) return true;
  const ariaHidden = readHtmlAttr(attrs, 'aria-hidden');
  if (ariaHidden && ariaHidden.trim().toLowerCase() === 'true') return true;
  const style = readHtmlAttr(attrs, 'style');
  if (style && /(?:display\s*:\s*none|visibility\s*:\s*hidden)\b/i.test(style)) return true;
  return false;
}

function extractVisibleTextEntries(html, sourceMap = null) {
  let source = String(html ?? '');
  source = source
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<template\b[^>]*>[\s\S]*?<\/template>/gi, '');
  const entries = [];
  const stack = [];
  let suppressed = 0;
  let cursor = 0;
  const currentDomId = () => {
    for (let i = stack.length - 1; i >= 0; i -= 1) if (stack[i].id) return stack[i].id;
    return undefined;
  };
  const pushVisible = (text, domId) => {
    const trimmed = String(text ?? '').trim();
    if (!trimmed) return;
    const mappedSource = domId && sourceMap && typeof sourceMap[domId] === 'string' ? sourceMap[domId] : undefined;
    entries.push({
      text: trimmed,
      visible: true,
      ...(domId ? { domId } : {}),
      ...(mappedSource ? { sourceText: mappedSource } : {}),
    });
  };
  const flushText = (end) => {
    if (end <= cursor) return;
    if (!suppressed) {
      const raw = source.slice(cursor, end);
      pushVisible(decodeHtmlEntities(raw), currentDomId());
    }
    cursor = end;
  };
  const tagPattern = /<\/?([a-zA-Z][\w:-]*)\b([^>]*)>/g;
  let match;
  while ((match = tagPattern.exec(source))) {
    flushText(match.index);
    const full = match[0];
    const tag = match[1].toLowerCase();
    const attrs = match[2] ?? '';
    const closing = /^<\//.test(full);
    const selfClosing = /\/>$/.test(full) || VOID_TAGS.has(tag);
    if (!closing) {
      const hiddenAttr = isHiddenByAttrs(attrs);
      const id = readHtmlAttr(attrs, 'id');
      if (!suppressed && !hiddenAttr) {
        for (const attrName of ['placeholder', 'aria-label', 'alt']) {
          const attrVal = readHtmlAttr(attrs, attrName);
          if (attrVal && attrVal.trim()) pushVisible(attrVal, id ?? currentDomId());
        }
      }
      if (!selfClosing && hiddenAttr) {
        stack.push({ tag, hidden: true, id });
        suppressed += 1;
      } else if (!selfClosing) {
        stack.push({ tag, hidden: false, id });
      }
    } else {
      for (let i = stack.length - 1; i >= 0; i -= 1) {
        if (stack[i].tag === tag) {
          const removed = stack.splice(i);
          for (const item of removed) if (item.hidden) suppressed = Math.max(0, suppressed - 1);
          break;
        }
      }
    }
    cursor = match.index + full.length;
  }
  flushText(source.length);
  return entries;
}

export function scanHtmlSourceResiduals({ html, lang, baseLanguage = 'cn', whitelist = null, sourceMap = null }) {
  const entries = extractVisibleTextEntries(html, sourceMap);
  return scanSourceLanguageResiduals({ entries, lang, baseLanguage, whitelist });
}
