import { isEndQuadrant } from '../rail-groups.mjs';
import { viewportRail } from '../viewport-layout.mjs';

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
  // 例外：叶子文本（copy 自身）不记名字——外语变体里 copy 的名字就是本地化后的文案，
  // 按名字对齐永远对不上；同层 TEXT 兄弟极罕见，类型+序号足够区分。
  // 但非文本节点（FRAME/INSTANCE 等）的名字跨变体稳定（btn/微软日历 四语言同名），
  // 必须参与键——2026-12-16 实证：一律弃名让 btn 行级键退化为纯序号 |FRAME|n，
  // 外语变体插入新行（en 日历多出 btn/outlook）后序号错位，cn 微软行错配 en outlook 行，
  // 微软文案被搬到 outlook 位置溢出按钮（E 闸 copy-27fd652bf74e94f2 遮挡/offscreen）。
  const parts = [];
  let current = node;
  let leaf = true;
  while (current && current.id !== stopId) {
    const parent = byId.get(current.parentId);
    if (!parent) return null;
    const siblings = (parent.children ?? []).length
      ? parent.children
      : [...byId.values()].filter((item) => item.parentId === parent.id);
    const isTextLeaf = leaf && current.type === 'TEXT';
    const named = siblings.filter((item) => (isTextLeaf ? item.type === current.type : item.name === current.name && item.type === current.type));
    const index = named.findIndex((item) => item.id === current.id);
    parts.push([isTextLeaf ? '' : current.name ?? '', current.type ?? '', Math.max(index, 0)].join('|'));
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

export function normalizeCopyText(value) {
  // 译文校验的规范化（2026-12-14 Lead 裁定精神：变体框是设计师给的外语框）：
  // 译表与稿文案在标点/大小写/空白上常有人工微调（如译表带尾标点、稿面不带），
  // 但结构对齐本身已是位置主锚——校验只为挡结构撞车，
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

/** 成品根字号口径：1rem = 200 设计 px。不要改成 /100。 */
export const VARIANT_DESIGN_PX_PER_REM = 200;

export function variantInstanceScale(instance, cnVariantRoot) {
  if (Number.isFinite(instance?.layout?.uniformScaleFactor) && instance.layout.uniformScaleFactor > 0) {
    return instance.layout.uniformScaleFactor;
  }
  if (Number.isFinite(instance?.box?.w) && Number.isFinite(cnVariantRoot?.box?.w) && cnVariantRoot.box.w > 0) {
    return instance.box.w / cnVariantRoot.box.w;
  }
  return 1;
}

export function variantDesignPxToRem(designPx, scale) {
  return designPx * scale / VARIANT_DESIGN_PX_PER_REM;
}

export function variantBoxRem(box, rootBox, scale) {
  const relX = box.x - rootBox.x;
  const relY = box.y - rootBox.y;
  return {
    relX,
    relY,
    marginLeftRem: variantDesignPxToRem(relX, scale),
    marginTopRem: variantDesignPxToRem(relY, scale),
    widthRem: variantDesignPxToRem(box.w, scale),
    heightRem: variantDesignPxToRem(box.h, scale),
  };
}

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
  const scale = variantInstanceScale(instance, cnVariantRoot);
  const constraints = instance?.layout?.constraints;
  // 非 LEFT/TOP 锚定的实例不在本规则的机械推导范围内（居中/拉伸的 margin 口径不同），
  // 返回 null 保守回落，绝不猜错方向。
  if (constraints && (constraints.horizontal !== 'LEFT' || constraints.vertical !== 'TOP')) return null;
  // 变体根内坐标 → 页实例坐标（缩放后），margin 按变体 copy 相对变体根的偏移。
  const placed = variantBoxRem(target.box, variantDecl.box, scale);
  const relX = placed.relX;
  const relY = placed.relY;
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
    marginLeftRem: placed.marginLeftRem,
    marginTopRem: placed.marginTopRem,
    widthRem: placed.widthRem,
    heightRem: placed.heightRem,
    fontSizeRem: Number.isFinite(fontSize) ? variantDesignPxToRem(fontSize, scale) : null,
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


// ── 实例级变体簇布局（2026-12-16 Lead 裁定：原则 A 的整体应用）──
// 带 lang 变体的实例，外语页上所有子元素（不只是文本框）都按变体布局：
// 位置、尺寸整体跟随外语变体；实例自身尺寸/锚点不变（锚点取页实例在简中页的
// constraints——如导航整实例 CENTER 占满屏宽，簇相对实例根的位置差就是稿面事实）。
// 与 variantInstanceLayout（只重排单条 copy）的区别：本函数产出整棵子树的
// 位置/尺寸增量规则，含非文本元素（按钮壳、分隔线、装饰图、折扣角标）。
// 定位口径：成品 CSS 对绝对定位子元素按「最近被 trace 的设计祖先」写 left/top
// （中间设计节点被编译摊平，但 DOM 里被压入同一上下文），对 copy 用直接设计父。
// 碰撞：簇内元素按变体布局后与同实例内、不属于本簇移动的兄弟（logo 等）重叠
// 时拦下报人，不静默压层。

function pagePrefix(instanceId) {
  return 'I' + instanceId + ';';
}

function isMobileTopRailHost(instance, inventory, byId) {
  if (!instance || instance.role === 'modal') return false;
  const host = {
    ...instance,
    role: instance.role || (String(instance.name ?? '').startsWith('fix/') ? 'fix' : instance.role),
    parentBox: instance.parentBox ?? instance.box,
  };
  if (host.role !== 'fix') return false;
  const section = instance.parentId
    ? (byId.get(instance.parentId) || (inventory.nodes ?? []).find((node) => node.id === instance.parentId))
    : null;
  if (section?.role !== 'sec' || !(section.box?.w > 0) || section.box.w > 1024) return false;
  return viewportRail(host, section) === 'top';
}

function endAnchorFields(cnRel, cnCtx, variantBox, scale, { allow } = {}) {
  if (!allow) return {};
  const contextW = cnCtx?.w ?? 0;
  if (!(contextW > 0) || !cnRel || !variantBox) return {};
  if (!isEndQuadrant(cnRel.x + cnRel.w / 2, contextW)) return {};
  const cnRight = cnRel.x + cnRel.w;
  return {
    leftRem: (cnRight - variantBox.w) * scale / 200,
    widthRem: variantBox.w * scale / 200,
  };
}

/**
 * 计算实例的变体簇布局。
 * @param instanceId 页实例 id（裸 id，如 1944:12241）
 * @param inventory 该端 inventory（attachments.componentSets）
 * @param byId 扁平节点表（含页实例复合节点 I<inst>;<master>）
 * @param lang 目标语言
 * @returns {null | {
 *   lang:string, scale:number, setId:string,
 *   rules:Array<{ nodeId:string, masterId:string, position:'absolute'|'flow',
 *     contextMasterId:string|null, dxRem:number, dyRem:number, widthRem:number|null, heightRem:number|null, fontSizeRem:number|null,
 *     variantBox:{x,y,w,h}, cnBox:{x,y,w,h} }>,
 *   collisions:Array<{ nodeId:string, withNodeId:string, overlap:number }>
 * }} null=实例不属于 lang 变体组件集
 */
export function variantClusterLayout({ instanceId, inventory, byId, lang, baseLanguage = 'cn', isTraced = null }) {
  if (!instanceId || !inventory || !lang || lang === baseLanguage) return null;
  const prefix = pagePrefix(instanceId);
  // 实例所属组件集：任取一个复合节点找 cn 变体根（与 variantInstanceLayout 同链）
  const composite = [...byId.keys()].find((id) => id.startsWith(prefix));
  if (!composite) return null;
  const masterId = masterPartOf(composite);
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
  if (axis?.type !== 'VARIANT' || !Array.isArray(axis.variantOptions) || !axis.variantOptions.includes(lang)) return null;
  const variantDecl = (set.variants ?? []).find((item) => item.id !== cnVariantRoot.id && variantLangOf(item, item) === lang)
    ?? (set.variants ?? []).find((item) => item.id !== cnVariantRoot.id && item.name === 'lang=' + lang);
  if (!variantDecl?.nodes?.length || !cnVariantRoot.box || !variantDecl.box) return null;
  // 实例缩放：uniformScaleFactor 或 实例宽/变体根宽（与 variantInstanceLayout 同口径）
  const instance = byId.get(instanceId);
  const scale = Number.isFinite(instance?.layout?.uniformScaleFactor) && instance.layout.uniformScaleFactor > 0
    ? instance.layout.uniformScaleFactor
    : (Number.isFinite(instance?.box?.w) && cnVariantRoot.box.w > 0 ? instance.box.w / cnVariantRoot.box.w : 1);
  if (!Number.isFinite(scale) || scale <= 0) return null;
  const cnNodes = (set.variants ?? []).find((item) => item.id === cnVariantRoot.id)?.nodes
    ?? variantNodesOf(set, cnVariantRoot.id);
  if (!cnNodes?.length) return null;
  // cn 树与变体树的结构对齐表：masterId(去前缀) → { cnNode, variantNode }
  // 结构 key 以各自变体根为 stopId，两遍独立计算同一 key。
  const cnByKey = new Map();
  for (const node of cnNodes) {
    const key = structuralKey(node, byId, cnVariantRoot.id);
    if (key && !cnByKey.has(key)) cnByKey.set(key, node);
  }
  const pairs = []; // { masterId, cnNode, variantNode }
  for (const vnode of variantDecl.nodes) {
    const key = structuralKey(vnode, byId, variantDecl.id);
    const cnNode = key && cnByKey.get(key);
    if (cnNode) pairs.push({ masterId: cnNode.id, cnNode, variantNode: vnode });
  }
  if (!pairs.length) return null;
  const cnNodeByMaster = new Map(pairs.map((p) => [p.masterId, p]));
  // 节点在树内的根相对坐标（cn 与变体各自坐标系，用各自根的 box 原点）
  const relBox = (node, root, treeNodes, rootId) => {
    // 树内坐标本就是绝对设计坐标（figma 约定）：直接减根原点
    return {
      x: node.box.x - root.box.x, y: node.box.y - root.box.y,
      w: node.box.w, h: node.box.h,
    };
  };
  const variantNodesById = new Map(variantDecl.nodes.map((n) => [n.id, n]));
  const cnNodesById = new Map(cnNodes.map((n) => [n.id, n]));
  const parentChainMasters = (node, nodesById) => {
    // 定位上下文：沿设计父链找「成对且有 DOM 元素（被 trace）」的最近祖先。
    // 成品编译把中间设计节点摊平，.module 一律 position:relative——DOM 里最近的
    // 定位上下文就是最近被 trace 的祖先；中间未 trace 的层没有自己的坐标系。
    const out = [];
    let cur = nodesById.get(node.parentId);
    const guard = new Set();
    while (cur && !guard.has(cur.id)) {
      guard.add(cur.id);
      const pair = cnNodeByMaster.get(cur.id);
      if (pair) out.push(cur.id);
      cur = nodesById.get(cur.parentId);
    }
    return out;
  };
  const tracedContextOf = (cnNode, cnNodesById) => {
    const chain = parentChainMasters(cnNode, cnNodesById);
    if (!isTraced) return chain[0] ?? null;
    for (const mid of chain) {
      if (isTraced(prefix + mid)) return mid;
    }
    return null; // 实例根本身（fix/section 壳）一定有 DOM 元素
  };
  const rules = [];
  for (const pair of pairs) {
    const { masterId: mid, cnNode, variantNode } = pair;
    // 嵌套实例（id 含 I...; 前缀，母版自身是实例内部件）的节点跳过——它们有自己的实例布局体系
    if (mid.includes(';')) continue;
    if (!cnNode.box || !variantNode.box) continue;
    // 位置上下文：沿设计父链找「也在成对表里的最近祖先」；顶层元素上下文是变体根（null）
    const contextMasterId = tracedContextOf(cnNode, cnNodesById);
    const cnCtx = contextMasterId ? cnNodeByMaster.get(contextMasterId).cnNode.box : cnVariantRoot.box;
    const vCtx = contextMasterId ? cnNodeByMaster.get(contextMasterId).variantNode.box : variantDecl.box;
    const cnRel = { x: cnNode.box.x - cnCtx.x, y: cnNode.box.y - cnCtx.y };
    const vRel = { x: variantNode.box.x - vCtx.x, y: variantNode.box.y - vCtx.y };
    // 中间被摊平的设计节点：DOM 定位上下文是最近被 trace 的祖先，增量仍以该祖先坐标系算。
    // （编译把中间节点的位置并入子孙的 left/top，祖先增量规则会整体带动后代。）
    const dx = (vRel.x - cnRel.x) * scale;
    const dy = (vRel.y - cnRel.y) * scale;
    const dw = (variantNode.box.w - cnNode.box.w) * scale;
    const dh = (variantNode.box.h - cnNode.box.h) * scale;
    const fontSize = variantNode.text?.fontSize ?? variantNode.fontSize;
    const cnFontSize = cnNode.text?.fontSize ?? cnNode.fontSize;
    const meaningful = Math.abs(dx) >= 0.5 || Math.abs(dy) >= 0.5 || Math.abs(dw) >= 0.5 || Math.abs(dh) >= 0.5
      || (Number.isFinite(fontSize) && Number.isFinite(cnFontSize) && Math.abs(fontSize - cnFontSize) >= 0.5);
    if (!meaningful) continue;
    // 位置钉住与自身增量解耦（2026-12-16 实证）：成品 margin 链在被摊平祖先坐标系里，
    // 族内任一祖先移动后，「自身 dx=0」的节点若不钉 absolute 坐标就会留在 cn 原位脱离父元素
    // （modal 日历 btn 移 391px、copy 不自移时实证脱离）。统一 absolute 坐标自带完备性，
    // 凡是簇内成对节点一律钉死变体坐标，与自身是否移动无关。
    rules.push({
      nodeId: prefix + mid, masterId: mid,
      // 定位通道（2026-12-16 三轮实证终版）：统一 position:absolute。
      // 第一轮「margin 增量」失败的真正原因不是通道选错，而是 structuralKey 把非文本节点
      // 名字也丢弃、btn 行级键退化为纯序号导致错配（微软行错位 391px）——错配修复后
      // margin 通道暴露更深问题：成品编译把中间设计层摊平，copy 的 margin-left 是
      // 15.82×fix-unit 这类「被摊平祖先坐标系」里的巨大偏移，与簇内元素 absolute 落位
      // 的坐标系根本不同构，增量叠加后 copy 飞出视口（实证 ink x 3032 @1920）。
      // 统一 absolute + 变体相对「最近被 trace 祖先」的 left/top 完全绕过摊平坐标系：
      // .module 皆 relative，祖先即真实定位上下文，坐标口径唯一且可验证。
      position: 'absolute',
      contextMasterId: contextMasterId ? prefix + contextMasterId : null,
      dxRem: dx / 200, dyRem: dy / 200,
      // 绝对定位口径：成品 CSS 的 left/top 是设计坐标×缩放（无独立自定义变量可引用）——
      // 变体相对定位上下文的绝对位置直接改写 left/top，比「calc(var(--left)+dx)」可靠
      //（--left/--top 在成品里并不存在，引用即整条规则失效；实证 nav en 2026-12-16）。
      leftRem: vRel.x * scale / 200, topRem: vRel.y * scale / 200,
      widthRem: Math.abs(dw) >= 0.5 ? variantNode.box.w * scale / 200 : null,
      heightRem: Math.abs(dh) >= 0.5 ? variantNode.box.h * scale / 200 : null,
      fontSizeRem: Number.isFinite(fontSize) && Number.isFinite(cnFontSize) && Math.abs(fontSize - cnFontSize) >= 0.5 ? fontSize * scale / 200 : null,
      variantBox: { x: vRel.x, y: vRel.y, w: variantNode.box.w, h: variantNode.box.h },
      cnBox: { x: cnRel.x, y: cnRel.y, w: cnNode.box.w, h: cnNode.box.h },
      ...endAnchorFields({ x: cnRel.x, y: cnRel.y, w: cnNode.box.w, h: cnNode.box.h }, cnCtx, variantNode.box, scale, {
        allow: isMobileTopRailHost(instance, inventory, byId)
          && cnNode.parentId === cnVariantRoot.id
          && (!contextMasterId || contextMasterId === cnVariantRoot.id),
      }),
    });
  }
  // 碰撞检测：变体布局下，移动元素与「未随簇移动的实例内兄弟」（不在成对表或位置不变）重叠。
  // 只检查实例根的直接子元素层（顶层簇元素），嵌套子元素随父移动不构成独立碰撞。
  const collisions = [];
  const rootChildren = pairs.filter((p) => {
    const cn = p.cnNode;
    return cn.parentId === cnVariantRoot.id;
  });
  const moving = new Set(rules.filter((r) => Math.abs(r.dxRem) >= 0.0025 || Math.abs(r.widthRem ?? 0) > 0).map((r) => r.masterId));
  for (const child of rootChildren) {
    if (!moving.has(child.masterId)) continue;
    // 变体布局下该元素的根相对框
    const vb = {
      x: child.variantNode.box.x - variantDecl.box.x, y: child.variantNode.box.y - variantDecl.box.y,
      w: child.variantNode.box.w, h: child.variantNode.box.h };
    for (const other of rootChildren) {
      if (other.masterId === child.masterId || moving.has(other.masterId)) continue;
      // 满铺背景（img/ 导航背景类，宽高≈变体根）压在一切之下是设计本意，不算碰撞。
      const cnW = other.cnNode.box?.w ?? 0, cnH = other.cnNode.box?.h ?? 0;
      if (cnW >= cnVariantRoot.box.w * 0.95 && cnH >= cnVariantRoot.box.h * 0.95) continue;
      // 未移动兄弟保持 cn 布局框（页实例坐标系与 cn 变体同构时成立；等比缩放下两边同尺）
      const ob = {
        x: other.cnNode.box.x - cnVariantRoot.box.x, y: other.cnNode.box.y - cnVariantRoot.box.y,
        w: other.cnNode.box.w, h: other.cnNode.box.h };
      const overlapX = Math.min(vb.x + vb.w, ob.x + ob.w) - Math.max(vb.x, ob.x);
      const overlapY = Math.min(vb.y + vb.h, ob.y + ob.h) - Math.max(vb.y, ob.y);
      if (overlapX > 1 && overlapY > 1) {
        collisions.push({ nodeId: prefix + child.masterId, withNodeId: prefix + other.masterId, overlap: Math.min(overlapX, overlapY) * scale });
      }
    }
  }
  return { lang, scale, setId, rules, collisions };
}

function variantNodesOf(set, rootId) {
  const decl = (set.variants ?? []).find((item) => item.id === rootId);
  return decl?.nodes ?? [];
}
