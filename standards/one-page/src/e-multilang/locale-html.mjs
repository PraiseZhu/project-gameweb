import { allNodesOf } from '../../../figma-naming/tool/src/inventory.mjs';
import { endFile, PACK_FILES } from '../handoff-check.mjs';
import { auditCopy, checkedLocale, translationIndex } from './locale-copy-audit.mjs';
import { missingGlyphs } from '../cmap.mjs';
import { localeSelector, readLocaleLocks, boxCeiling } from './locale-css-fit.mjs';
import { masterPartOf, variantCopyCeiling } from './locale-variant-fit.mjs';
import { hugHorizontalCeiling, hugVerticalCeiling } from './locale-hug-fit.mjs';
import { need } from './e-check.mjs';
import { fontWeightDescriptor } from '../c-page-render.mjs';

export const payloadJson = (b3, name) => JSON.parse(b3.payloads.get(name));
const keyOf = (end, id) => JSON.stringify([end, id]);
const formatName = (format) => ({ otf:'opentype', ttf:'truetype' })[format] ?? format;

// 语言可见性标注（issue #253，B2 人确认通道）：inventory 节点 hiddenInLocales 命中
// 当前语言即该语言不出现。归并规则：
// 1) 标注节点隐藏；2) open-modal 触发器全隐藏的弹层连带隐藏（任一仍在的触发器能开它就不藏）；
// 3) 隐藏节点/弹层内的内容（文案/图片）不做外语制作也不计缺译文缺图——外语核验按「不该出现」验。
// 简中字节不变：标注含基础语言或范围外语言都是数据矛盾，直接拒。
export function localeHiddenNodes({ byEnd, meta, lang, scopeLanguages }) {
  const targets = scopeLanguages ?? null;
  const hiddenNodes = new Set();
  const triggers = new Map(); // modalNodeKey -> [triggerNode]
  for (const end of meta.ends) {
    for (const node of byEnd[end].values()) {
      if (Array.isArray(node.hiddenInLocales) && node.hiddenInLocales.length) {
        if (node.hiddenInLocales.includes(meta.baseLanguage)) throw new Error('语言可见性标注包含基础语言（数据矛盾）：' + end + ' / ' + node.id);
        if (targets && node.hiddenInLocales.some((l) => !targets.includes(l))) throw new Error('语言可见性标注超出范围语言（数据矛盾）：' + end + ' / ' + node.id);
        if (node.hiddenInLocales.includes(lang)) hiddenNodes.add(end + ':' + node.id);
      }
      const action = node.action;
      if (action?.type === 'open-modal') {
        for (const target of [...(action.targets ?? []), ...(action.target ? [action.target] : []), ...Object.values(action.langTargets ?? {})]) {
          if (!target?.id) continue;
          const key = end + ':' + target.id;
          if (!triggers.has(key)) triggers.set(key, []);
          triggers.get(key).push(node);
        }
      }
    }
  }
  // 内容继承：祖先链含隐藏节点即隐藏（弹层内 copy/img 跟着豁免）。
  const isHidden = (end, node) => hiddenNodes.has(end + ':' + node.id)
    || (node.ancestorIds ?? []).some((aid) => hiddenNodes.has(end + ':' + aid));
  // 弹层传递隐藏，迭代到收敛（弹层内触发器被藏会连锁藏它开的弹层）。
  for (;;) {
    let changed = false;
    for (const end of meta.ends) {
      const modals = [...byEnd[end].values()].filter((node) => node.role === 'modal');
      for (const modal of modals) {
        const key = end + ':' + modal.id;
        if (hiddenNodes.has(key)) continue;
        const owners = triggers.get(key) ?? [];
        if (owners.length && owners.every((trigger) => isHidden(end, trigger))) { hiddenNodes.add(key); changed = true; }
      }
    }
    if (!changed) break;
  }
  return { hiddenNodes, isHidden };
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
  const faceByLocation = new Map();
  for (const face of fonts.faces) for (const loc of face.locations) {
    const key = keyOf(loc.end, loc.nodeId);
    need(!faceByLocation.has(key), '字体位置歧义：' + key);
    faceByLocation.set(key, face);
  }
  const byEnd = Object.fromEntries(meta.ends.map((end) => [end, new Map(allNodesOf(payloadJson(b3, endFile(end)).inventory).map((node) => [node.id, node]))]));
  const inventories = Object.fromEntries(meta.ends.map((end) => [end, payloadJson(b3, endFile(end)).inventory]));
  const hidden = localeHiddenNodes({ byEnd, meta, lang, scopeLanguages });
  const hiddenNodeKeys = hidden.hiddenNodes;
  const isHiddenKey = (end, nodeId) => hiddenNodeKeys.has(end + ':' + nodeId)
    || (byEnd[end].get(nodeId)?.ancestorIds ?? []).some((aid) => hiddenNodeKeys.has(end + ':' + aid));
  const files = new Map();
  const rules = new Set();
  const addFont = (resource, weight) => {
    const file = 'font/' + resource.sha256 + '.' + resource.format;
    const family = 'locale-' + lang + '-' + resource.sha256;
    files.set('css/' + file, b3.payloads.get(resource.path));
    files.set('css/' + file + '.license.txt', resource.license);
    rules.add('@font-face{font-family:' + family + ';src:url("' + file + '") format("' + formatName(resource.format) + '");font-weight:' + fontWeightDescriptor(weight, resource.axes?.wght) + ';font-display:swap}');
    return family;
  };
  const lists = { missingTranslations:[], missingImages:[], translationWarnings:[], adjustments:[] };
  const rows = [];
  for (const trace of meta.nodes.filter((item) => item.text?.trim())) {
    const key = keyOf(trace.end, trace.nodeId);
    const node = byEnd[trace.end].get(trace.nodeId);
    const source = translations.get(key);
    need(node?.text && (!source || source.source === trace.text), '成品文案与 B3 译文来源不同，须先补齐当前版：' + key);
    const anchor = { end:trace.end, screen:trace.module, nodeId:trace.nodeId, id:trace.domId };
    if (isHiddenKey(trace.end, trace.nodeId)) {
      // 该语言不出现的节点：不做外语制作（保留原文）、不计缺译文、不分配外语字体。
      rows.push({ ...anchor, source:trace.text, text:trace.text, untranslated:false, hidden:true, parent:node.parentId,
        role:trace.role, box:node.parentBox, fontSize:node.text.fontSize });
      continue;
    }
    const ceiling = boxCeiling(node, byEnd[trace.end]);
    // 外语变体框（2026-12-14 Lead 裁定）：稿上组件集有 lang 轴且含该语言时，
    // box-grow 上限取该语言变体内同位置 copy 的框（设计师给的外语框），不按简中锁死。
    // 与 maxWidth/maxHeight ceiling 并存取较宽者；变体框更小不构成上限（由 maxWidth 链与溢出核验兜底）。
    const variantCeiling = variantCopyCeiling({ masterId: masterPartOf(trace.nodeId), inventory: inventories[trace.end], byId: byEnd[trace.end],
      lang, translation: source?.translation, baseLanguage: meta.baseLanguage });
    // HUG 语义适配（2026-12-15 Lead 裁定批准 A）：稿上 HUG 文本节点的简中快照尺寸
    // 不是设计上限。hug 上限与 boxCeiling/variantCeiling 并存取交集（都是硬边界——
    // HUG 包络与 maxWidth 链各自独立成立，可长空间是两边的共同部分）；无交集时
    // hug 上限单独生效。FIXED 行 hug 为 null，行为完全不变。
    const hugCeil = (() => {
      if (trace.role !== 'copy') return null;
      const hc = hugHorizontalCeiling(node, byEnd[trace.end]);
      const vc = hugVerticalCeiling(node, byEnd[trace.end]);
      if (!hc) return null;
      return { maxWidth: hc.maxWidth, direction: hc.direction, envelope: hc.envelope, evidence: hc.evidence,
        ...(vc ? { maxHeight: vc.maxHeight } : {}) };
    })();
    const mergedCeiling = (() => {
      const out = { ...(ceiling ?? {}) };
      if (variantCeiling) {
        if (variantCeiling.w != null && (out.w == null || variantCeiling.w > out.w)) out.w = variantCeiling.w;
        if (variantCeiling.h != null && (out.h == null || variantCeiling.h > out.h)) out.h = variantCeiling.h;
      }
      if (hugCeil) {
        if (hugCeil.maxWidth != null && (out.w == null || hugCeil.maxWidth < out.w)) out.w = hugCeil.maxWidth;
        if (hugCeil.maxHeight != null && (out.h == null || hugCeil.maxHeight < out.h)) out.h = hugCeil.maxHeight;
      }
      return Object.keys(out).length ? out : null;
    })();
    const face = faceByLocation.get(key);
    const resource = fonts.resources[face?.langs?.[lang]?.resource];
    const font = resource && b3.payloads.get(resource.path);
    const { text, untranslated, warnings } = auditCopy({ source:trace.text, translation:source?.translation, font, target:key });
    if (untranslated) lists.missingTranslations.push(anchor);
    if (warnings.length) lists.translationWarnings.push({ ...anchor, warnings });
    const selector = localeSelector(tag, trace.domId);
    // 无字体分配的未翻译行回落到第一个覆盖目标语言的 face：保证外语原文字形可渲染，
    // 否则按历史 system-ui 口径渲染成方框（字形核验彻底失真）。有 face 的正常行不受影响。
    need(face || untranslated, '译文行缺字体分配：' + key);
    const effectiveFace = face ?? fonts.faces.find((candidate) => candidate.langs?.[lang]?.resource);
    if (!effectiveFace && untranslated) rules.add(selector + '[data-untranslated]{font-family:system-ui,sans-serif}');
    if (effectiveFace) {
      const effectiveResource = fonts.resources[effectiveFace.langs?.[lang]?.resource];
      const effectiveFontBytes = effectiveResource && b3.payloads.get(effectiveResource.path);
      if (effectiveFontBytes) {
        const weight = Number(effectiveFace.key.split('/').at(-1));
        need(Number.isInteger(weight) && weight > 0 && weight <= 1000, '字体字重无效：' + key);
        const family = addFont(effectiveResource, weight);
        rules.add(selector + '{font-family:' + family + ',sans-serif}');
      }
    }
    // 未翻译文案也按目标语字体排版（2026-12-13 修复）：原稿本身就是外语的文字
    //（韩文隐私说明等）在对应语言页不该被 system-ui 替换字体——系统字体未必有
    // 该字形会渲染成「—」方框，导致后续核验拿不到真实字体与墨迹。未翻译的
    // 中文底字落到外语字形会缺字，那是翻译缺口本身要拦的表现，不该靠换字体掩盖。
    rows.push({ ...anchor, source:trace.text, text, untranslated, parent:node.parentId,
      role:trace.role, box:node.parentBox, fontSize:node.text.fontSize, fontSource:node.text.fontSize,
      ...(mergedCeiling ? { ceiling:mergedCeiling } : {}), ...(hugCeil ? { hug:hugCeil } : {}) });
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
  // domId 归并：隐藏的清单节点映射到成品 domId（含连带隐藏的弹层根）。
  const hiddenDomIds = [];
  for (const key of hiddenNodeKeys) {
    const [end, nodeId] = key.split(':');
    const trace = meta.nodes.find((item) => item.end === end && item.nodeId === nodeId);
    if (trace?.domId) hiddenDomIds.push(trace.domId);
  }
  return { lang, tag, rows, rules, files, lists, images, locked, byEnd, hiddenNodeKeys, hiddenDomIds };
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

export async function localeHtml(page, source, { tag, lang, rows, images, excluded = [], localizedRuntime = false }, baseTag) {
  return page.evaluate(({ source, tag, lang, rows, images, excluded, localizedRuntime, baseTag }) => {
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
          continue;
        }
        const copy = [...target.childNodes].filter((child) => child.nodeType === Node.TEXT_NODE && child.data.trim());
        if (copy.length !== 1 || normNl(copy[0].data) !== normNl(row.source)) throw new Error('成品文字已漂移：' + row.id);
        copy[0].data = normNl(row.text);
        if (row.untranslated) node.setAttribute('data-untranslated', '');
        // <title> 文本经 HTML 空白折叠规则处理（\r\n/\n/\t/连续空格→单个空格），
        // 永远不含换行，不能与 body 文本同一规则比——按折叠后的空白语义比较与写回。
        const collapsed = (value) => normNl(value).replace(/\s+/g, ' ').trim();
        if (node.tagName === 'H1' && collapsed(oldTitle) === collapsed(row.source) && doc.title === oldTitle) doc.title = collapsed(row.text);
      }
    }
    for (const image of images) {
      const nodes = anchors(image.id);
      if (!nodes.length) throw new Error('缺成品图片锚点：' + image.id);
      for (const node of nodes) {
        if (!image.replacement) node.setAttribute('data-untranslated-image', '');
        for (const art of node.querySelectorAll(':scope > img, :scope > noscript > img')) {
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
  }, { source, tag, lang, rows, images, excluded, localizedRuntime, baseTag });
}
