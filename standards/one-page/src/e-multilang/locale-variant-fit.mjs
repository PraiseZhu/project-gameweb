// 外语变体框适配（2026-12-14 Lead 裁定，回 report yd3526gbsuopz05eisxfcnza）：
// 适配链第 0 步 box-grow 的本义是「先看 Figma 稿给 frame 的尺寸，在稿允许的范围内长大」。
// 稿上带 lang 轴的组件集（如 fix/顶部导航栏）本来就画了外语变体的宽版布局
// （en 999/kr 1112/tw 818 vs cn 568），外语变体框就是设计师给的外语上限。
// 因此对稿上真有 lang 变体（组件集有 lang 轴且含该语言）的容器内 copy，
// box-grow 的 ceiling 取该语言变体内同位置 copy 的框（按实例/变体宽度比折算），
// 不再按简中框锁死。简中布局、简中像素门、C3 语义都不动；外语页不新增像素门。
// 没有 lang 变体的容器保持原 maxWidth/maxHeight ceiling 行为。
//
// 映射可靠性：Figma 各变体内部节点 id 不复用（实测 cn copy 1944:12654 vs en copy
// 1944:12682），必须按结构路径（祖先链 名字|类型|兄弟序号）对齐；对齐结果唯一且
// 译文与变体内文案完全一致时才采纳——结构大改或对不上时保守回落 maxWidth 链，
// 不静默用错框。
function variantLangOf(setNode, variantNode) {
  // lang 轴值：variantOptions 声明 + 变体名 lang=<精确小写> 双锚；属性表为准。
  const props = variantNode?.componentProperties?.lang?.value;
  if (typeof props === 'string') return props;
  const match = /^lang=(\w+)$/.exec(variantNode?.name ?? '');
  return match ? match[1] : null;
}

function structuralKey(node, byId, stopId) {
  // 节点到 stopId（变体根）的结构路径：从叶子向上，每层记 名字|类型|在同名兄弟中的序号。
  // 例外：叶子（copy 文本节点自身）不记名字——外语变体里 copy 的名字就是本地化后的文案，
  // 按名字对齐永远对不上；同层 TEXT 兄弟极罕见，类型+序号足够区分。
  const parts = [];
  let current = node;
  let leaf = true;
  while (current && current.id !== stopId) {
    const parent = byId.get(current.parentId);
    if (!parent) return null;
    const siblings = (parent.children ?? []).length
      ? parent.children
      : [...byId.values()].filter((item) => item.parentId === parent.id);
    const named = siblings.filter((item) => (leaf ? item.type === current.type : item.name === current.name && item.type === current.type));
    const index = named.findIndex((item) => item.id === current.id);
    parts.push([leaf ? '' : current.name ?? '', current.type ?? '', Math.max(index, 0)].join('|'));
    leaf = false;
    current = parent;
  }
  if (!current) return null;
  return parts.reverse().join('/');
}

function byStructuralKey(variantNodes, byId, rootId, key) {
  if (!key) return null;
  const matches = variantNodes.filter((node) => structuralKey(node, byId, rootId) === key);
  return matches.length === 1 ? matches[0] : null;
}

function normalizeCopyText(value) {
  // 译文校验的规范化（2026-12-14 Lead 裁定精神：变体框是设计师给的外语框）：
  // 译表与稿文案在标点/大小写/空白上常有人工微调（如译表 "PRE-REGISTER NOW!" vs
  // 稿上 "PRE-REGISTER NOW"），但结构对齐本身已是位置主锚——校验只为挡结构撞车，
  // 规范化到字母数字+CJK 核心字符比较，不被标点差异误杀。
  return String(value ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

/**
 * 计算 copy 行在外语页允许长大的设计上限（变体框）。
 * @param masterId 页内 copy 复合 id 的母版部分（去掉 I{instance}; 前缀），页直挂 copy 即自身 id
 * @param inventory 该端 inventory 对象（含 attachments.componentSets）
 * @param byId 扁平节点表（allNodesOf 构建）
 * @param lang 目标语言（精确小写五码）
 * @param translation 该 copy 的目标语言译文（精确校验用，可选）
 * @returns {{w:number,h:number}|null} 上限；无变体/对不上/校验失败返回 null
 */
export function variantCopyCeiling({ masterId, inventory, byId, lang, translation, baseLanguage = 'cn' }) {
  if (!masterId || !inventory || !lang || lang === baseLanguage) return null;
  const master = byId.get(masterId);
  if (!master) return null;
  // 找母版所在的变体根：祖先链上 scope 为 component-set: 且 name 形如 lang=xx 的节点
  const chain = [master];
  let cursor = master;
  const seen = new Set();
  while (cursor?.parentId && !seen.has(cursor.id)) {
    seen.add(cursor.id);
    cursor = byId.get(cursor.parentId);
    if (cursor) chain.push(cursor);
  }
  const cnVariantRoot = chain.find((node) => String(node.scope ?? '').startsWith('component-set:') && /^lang=\w+$/.test(node.name ?? ''));
  if (!cnVariantRoot) return null;
  const setId = String(cnVariantRoot.scope).slice('component-set:'.length);
  const set = (inventory.attachments?.componentSets ?? []).find((item) => item.id === setId);
  if (!set) return null;
  // lang 轴核验：组件集必须有 VARIANT 类型 lang 轴且声明包含该语言
  const axis = set.componentPropertyDefinitions?.lang;
  if (axis?.type !== 'VARIANT' || !Array.isArray(axis.variantOptions) || !axis.variantOptions.includes(lang)) return null;
  const variantDecl = (set.variants ?? []).find((item) => item.id !== cnVariantRoot.id && variantLangOf(item, item) === lang)
    ?? (set.variants ?? []).find((item) => item.id !== cnVariantRoot.id && item.name === 'lang=' + lang);
  if (!variantDecl) return null;
  const variantNodes = variantDecl.nodes ?? [];
  if (!variantNodes.length) return null;
  // 变体根在 variantNodes 里的承载节点（id 与声明一致）；byId 含全集
  const rootId = variantDecl.id;
  const key = structuralKey(master, byId, cnVariantRoot.id);
  if (!key) return null;
  const target = byStructuralKey(variantNodes, byId, rootId, key);
  if (!target || target.type !== master.type) return null;
  // 译文校验（规范化比较）：变体文案与译文核心字符一致才采信（结构撞车保险丝）
  const chars = target.text?.characters ?? target.characters;
  // 2026-12-15 用户原则 C：变体文字与译表冲突时以稿为准，不拒绝——记录冲突由调用方上报。
  const conflictsTranslation = translation != null && typeof chars === 'string' && normalizeCopyText(chars) !== normalizeCopyText(translation);
  const w = target.box?.w, h = target.box?.h;
  if (!Number.isFinite(w) || w <= 0) return null;
  // 折算：页实例相对 cn 变体根的缩放比，外语框按同比例换算到页面坐标
  const cnRootW = cnVariantRoot.box?.w;
  const targetRootW = variantDecl.box?.w;
  const ratio = Number.isFinite(cnRootW) && cnRootW > 0 && Number.isFinite(targetRootW) && targetRootW > 0
    ? targetRootW / cnRootW : 1;
  return { w: w * ratio, h: Number.isFinite(h) && h > 0 ? h * ratio : null, ratio,
    variantText: typeof chars === "string" ? chars : null, conflictsTranslation };
}

/** 页内 copy 节点 id 拆出母版部分（I{instance};{master} / 嵌套 {instance};{master}），无实例前缀即自身 */
export function masterPartOf(nodeId) {
  if (typeof nodeId !== 'string') return null;
  const idx = nodeId.indexOf(';');
  if (idx < 0) return nodeId;
  return nodeId.slice(idx + 1) || null;
}


// ── 实例级变体布局（step 2，2026-12-15 Lead 裁定两步授权之二）──
// 适配链四步（box-grow/semantic-wrap/letter-spacing/font-scale）用尽后仍溢出或遮挡的
// copy，若其母版属于带该语言变体的组件集，按稿上该语言变体的布局重排：
// 画稿尺寸、实例尺寸、子元素位置、字号全部按变体抄；锚定口径取简中页实例的
// constraints（LEFT/TOP → 左/上边距模型，与成品 CSS margin 模型一致）。
// 适用范围严格限定：只对链用尽的实例启用，不扩散到链能解决的节点。
// 与相邻元素冲突（实例需变大但会撞到邻居）时拦下报人，不静默压缩。

/**
 * 计算 copy 行的实例级变体布局。
 * @returns {null | {
 *   scale:number, variantLang:string,
 *   copy:{x:number,y:number,w:number,h:number,fontSize:number},
 *   artworkSameGeometry:boolean, resizeNeeded:boolean,
 *   marginLeftRem:number, marginTopRem:number, widthRem:number, heightRem:number, fontSizeRem:number
 * }} 布局参数；无变体/结构对不上/译文校验失败返回 null；需调整实例尺寸时 resizeNeeded=true（由调用方拦下报人）
 */
export function variantInstanceLayout({ masterId, instanceId, inventory, byId, lang, translation, baseLanguage = 'cn' }) {
  if (!masterId || !inventory || !lang || lang === baseLanguage) return null;
  const master = byId.get(masterId);
  if (!master) return null;
  // 与 variantCopyCeiling 同一套链式定位：找母版所在 cn 变体根与组件集
  const chain = [master];
  let cursor = master;
  const seen = new Set();
  while (cursor?.parentId && !seen.has(cursor.id)) {
    seen.add(cursor.id);
    cursor = byId.get(cursor.parentId);
    if (cursor) chain.push(cursor);
  }
  const cnVariantRoot = chain.find((node) => String(node.scope ?? '').startsWith('component-set:') && /^lang=\w+$/.test(node.name ?? ''));
  if (!cnVariantRoot) return null;
  const setId = String(cnVariantRoot.scope).slice('component-set:'.length);
  const set = (inventory.attachments?.componentSets ?? []).find((item) => item.id === setId);
  if (!set) return null;
  const axis = set.componentPropertyDefinitions?.lang;
  if (axis?.type !== 'VARIANT' || !Array.isArray(axis.variantOptions) || !axis.variantOptions.includes(lang)) return null;
  const variantDecl = (set.variants ?? []).find((item) => item.id !== cnVariantRoot.id && variantLangOf(item, item) === lang)
    ?? (set.variants ?? []).find((item) => item.id !== cnVariantRoot.id && item.name === 'lang=' + lang);
  if (!variantDecl) return null;
  const variantNodes = variantDecl.nodes ?? [];
  if (!variantNodes.length) return null;
  // 结构对齐 copy 节点（与 variantCopyCeiling 同一保险丝：译文校验）
  const key = structuralKey(master, byId, cnVariantRoot.id);
  if (!key) return null;
  const target = byStructuralKey(variantNodes, byId, variantDecl.id, key);
  if (!target || target.type !== master.type) return null;
  const chars = target.text?.characters ?? target.characters;
  // 2026-12-15 用户原则 C：变体文字与译表冲突时以稿为准，不拒绝——记录冲突由调用方上报。
  const conflictsTranslation = translation != null && typeof chars === 'string' && normalizeCopyText(chars) !== normalizeCopyText(translation);
  if (!target.box || !cnVariantRoot.box || !variantDecl.box) return null;
  // 页实例缩放：抄稿实例的 uniformScaleFactor（等比缩放实例的标准做法），
  // 无该字段时按 实例宽/简中变体根宽 折算；锚定取实例 layout.constraints。
  const instance = instanceId ? byId.get(instanceId) : null;
  const scale = Number.isFinite(instance?.layout?.uniformScaleFactor) && instance.layout.uniformScaleFactor > 0
    ? instance.layout.uniformScaleFactor
    : (Number.isFinite(instance?.box?.w) && Number.isFinite(cnVariantRoot.box?.w) && cnVariantRoot.box.w > 0
      ? instance.box.w / cnVariantRoot.box.w : 1);
  const constraints = instance?.layout?.constraints;
  // 非 LEFT/TOP 锚定的实例不在本规则的机械推导范围内（居中/拉伸的 margin 口径不同），
  // 返回 null 保守回落，绝不猜错方向。
  if (constraints && (constraints.horizontal !== 'LEFT' || constraints.vertical !== 'TOP')) return null;
  // 变体根内坐标 → 页实例坐标（缩放后），margin 按变体 copy 相对变体根的偏移。
  const relX = target.box.x - variantDecl.box.x;
  const relY = target.box.y - variantDecl.box.y;
  // 画稿几何比对：变体内画稿（非 TEXT 的兄弟节点）与简中变体同位置画稿的几何比，
  // 差异 >1% 说明实例尺寸/画稿需要调整——按裁定拦下报人（resizeNeeded），不自动改实例。
  const cnSiblings = (cnVariantRoot.children?.length ? cnVariantRoot.children : [...byId.values()].filter((n) => n.parentId === cnVariantRoot.id));
  const vSiblings = variantNodes.filter((n) => n.parentId === variantDecl.id);
  const artworkOf = (list) => list.find((n) => n.type !== 'TEXT');
  const cnArt = artworkOf(cnSiblings);
  const vArt = artworkOf(vSiblings);
  let resizeNeeded = false;
  let artworkSameGeometry = true;
  if (cnArt?.box && vArt?.box && cnVariantRoot.box.w > 0 && variantDecl.box.w > 0) {
    // 几何比：偏移与宽高各自归一到根宽/根高，跨变体比较不受根尺寸差异影响
    const ratio = (box, root) => [(box.x - root.x) / (root.w || 1), (box.y - root.y) / (root.h || 1), box.w / (root.w || 1), box.h / (root.h || 1)];
    const cnR = ratio(cnArt.box, cnVariantRoot.box);
    const vR = ratio(vArt.box, variantDecl.box);
    artworkSameGeometry = cnR.every((v, i) => Math.abs(v - vR[i]) <= 0.01);
    if (!artworkSameGeometry) resizeNeeded = true;
  }
  // 变体根尺寸不同（宽版变体）→ 实例需要变大；检查与相邻元素冲突由调用方裁定。
  if (Math.abs((variantDecl.box.w ?? 0) - (cnVariantRoot.box.w ?? 0)) > 0.5
    || Math.abs((variantDecl.box.h ?? 0) - (cnVariantRoot.box.h ?? 0)) > 0.5) resizeNeeded = true;
  const fontSize = target.text?.fontSize ?? target.fontSize;
  return {
    scale,
    variantLang: lang,
    copy: { x: relX, y: relY, w: target.box.w, h: target.box.h, fontSize: Number.isFinite(fontSize) ? fontSize : null },
    artworkSameGeometry,
    resizeNeeded,
    // rem 口径与成品 CSS 一致：设计坐标/200（成品根字号 calc(100vw / (设计宽/200))，
    // 1rem = 设计宽/200 CSS px = 200 设计 px——实证：cn copy 宽 184px ↔ CSS --width 0.92rem；
    // 曾错用 /100 导致变体布局 margin/宽高/字号全部放大一倍，外语按钮文字「溢出」是假溢出。
    marginLeftRem: relX * scale / 200,
    marginTopRem: relY * scale / 200,
    widthRem: target.box.w * scale / 200,
    heightRem: target.box.h * scale / 200,
    fontSizeRem: Number.isFinite(fontSize) ? fontSize * scale / 200 : null,
    variantText: typeof chars === "string" ? chars : null, conflictsTranslation,
  };
}

/**
 * 母版节点是否存在于该语言的变体里（原则 A：变体里没有的元素在该语言下不存在）。
 * 结构对齐与 variantCopyCeiling 同型（名字|类型|同名兄弟序号路径；TEXT 叶子不按名字）。
 * @returns {null|boolean} null=母版不属于 lang 变体组件集（不适用原则 A，回退简中）
 */
export function variantNodePresence({ masterId, inventory, byId, lang, baseLanguage = 'cn' }) {
  if (!masterId || !inventory || !lang || lang === baseLanguage) return null;
  const master = byId.get(masterId);
  if (!master) return null;
  const chain = [master];
  let cursor = master;
  const seen = new Set();
  while (cursor?.parentId && !seen.has(cursor.id)) {
    seen.add(cursor.id);
    cursor = byId.get(cursor.parentId);
    if (cursor) chain.push(cursor);
  }
  const cnVariantRoot = chain.find((node) => String(node.scope ?? '').startsWith('component-set:') && /^lang=\w+$/.test(node.name ?? ''));
  if (!cnVariantRoot) return null;
  const setId = String(cnVariantRoot.scope).slice('component-set:'.length);
  const set = (inventory.attachments?.componentSets ?? []).find((item) => item.id === setId);
  if (!set) return null;
  const axis = set.componentPropertyDefinitions?.lang;
  const langOptions = axis?.variantOptions ?? [];
  if (!langOptions.includes(lang)) return null;
  const variantDecl = (set.variants ?? []).find((item) => item.id !== cnVariantRoot.id && variantLangOf(item, item) === lang)
    ?? (set.variants ?? []).find((item) => item.id !== cnVariantRoot.id && item.name === 'lang=' + lang);
  if (!variantDecl) return null;
  const key = structuralKey(master, byId, cnVariantRoot.id);
  if (!key) return null;
  const target = byStructuralKey(variantDecl.nodes ?? [], byId, variantDecl.id, key);
  return Boolean(target);
}
