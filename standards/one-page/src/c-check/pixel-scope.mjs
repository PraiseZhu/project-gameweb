import { resolveNodeElements } from '../foreground-layout.mjs';
import { sha256Hex } from '../canonical.mjs';

export const REFERENCE_VIEWPORTS = Object.freeze({
  pc: Object.freeze({ width: 1920, height: 1080, scale: '0.5' }),
  mobile: Object.freeze({ width: 750, height: 1624, scale: '1' }),
});

export function pixelScope(meta) {
  if (meta.nodes.some((node) => node.panelState || node.capturePrecondition)) return instancePixelScope(meta);
  const screens = meta.nodes.filter((node) => node.role === 'sec');
  const cases = screens.map((screen) => ({ screen, caseId: 'default' }));
  for (const row of meta.tabBindings) {
    const resolve = (ref) => meta.nodes.find((node) => node.end === row.end && node.nodeId === ref.id && node.scope === ref.scope);
    const tab = resolve(row.tab);
    const panel = resolve(row.panel);
    const screen = screens.find((node) => node.end === row.end && node.nodeId === tab?.module);
    if (!screen || !panel || panel.module !== screen.nodeId) throw new Error('必验 TAB 状态未绑定本端本屏');
    cases.push({ screen, caseId: tab.domId, tab, panel, group: [row.switch.scope, row.switch.id].join(':') });
  }
  const ordered = cases.filter((state) => state.tab).sort((left, right) => meta.nodes.indexOf(left.tab) - meta.nodes.indexOf(right.tab));
  return cases.map((state) => {
    const selected = new Map();
    const applicable = ordered.filter((item) => item.screen === state.screen);
    for (const item of applicable) if (!selected.has(item.group)) selected.set(item.group, item);
    if (state.tab) selected.set(state.group, state);
    const active = [...selected.values()];
    return { ...state, selectedTabs: active.map((item) => item.tab.domId),
      hiddenPanels: applicable.filter((item) => !active.includes(item)).map((item) => item.panel.nodeId) };
  });
}

function instancePixelScope(meta) {
  const states = [];
  for (const screen of meta.nodes.filter((node) => node.role === 'sec')) {
    const screenNodes = meta.nodes.filter((node) => node.end === screen.end && node.module === screen.nodeId);
    const panels = screenNodes.filter((node) => node.panelState);
    const initial = panels.filter((node) => node.panelState.initial);
    const capturePreconditions = screenNodes.flatMap((node) => node.capturePrecondition ? [node.capturePrecondition] : []);
    const hiddenPanels = panels.filter((node) => !node.panelState.initial).map((node) => node.nodeId);
    const selectedTabs = initial.flatMap((node) => node.panelState.tabOpeners[node.domId] ?? []);
    states.push({ screen, caseId: 'default', evidenceType:'full-screen', selectedTabs, hiddenPanels, capturePreconditions });
    for (const panel of panels.filter((node) => !node.panelState.initial)) {
      const { owner, group, index, logicalKey } = panel.panelState;
      const siblings = panels.filter((node) => node.panelState.owner === owner);
      const defaults = siblings.filter((node) => node.panelState.initial);
      if (defaults.length !== 1) throw new Error('缺唯一 B3 初始面板：' + panel.domId);
      const opener = defaults[0].panelState.tabOpeners[panel.domId];
      const activator = opener ? { kind:'tab', owner, opener, group, logicalKey }
        : { kind:'pagination', owner, index, logicalKey };
      states.push({ screen, panel, caseId:panel.domId, evidenceType:'variant-panel', activator, selectedTabs,
        siblingPanels:siblings.map((node) => node.domId),
        hiddenPanels:siblings.filter((node) => node !== panel).map((node) => node.nodeId), capturePreconditions:[] });
    }
  }
  return states;
}

export function panelGeometry(state, viewport) {
  const { screen, panel } = state;
  const box = panel.pageDesignBox;
  if (!box) throw new Error('缺同版面板实例坐标');
  const scale = viewportScale(screen, viewport);
  const screenBox = screen.designBox;
  // 参考生成只取 REFERENCE_VIEWPORTS（1920×1080 / 750×1624），宽屏裁切分支不会
  // 触发，居顶/居中分歧只在扁视口出现——这里保持居中即可；裁切核验走
  // visibleTargetRegion。
  return { expectedScreenBox: [(viewport.width - screenBox.w * scale) / 2 + (box.x - screenBox.x) * scale,
    (viewport.height - screenBox.h * scale) / 2 + (box.y - screenBox.y) * scale, box.w * scale, box.h * scale],
  panelSize:{ width:Math.round(box.w * scale), height:Math.round(box.h * scale) } };
}

// 2026-12-13 用户决定：PC 宽屏 cover 裁切模型——根字号始终按宽度缩放（100vw/unitW），
// 不再在扁视口切高度。几何模型必须与实际 CSS 一致：PC 缩放系数 = width/box.w，
// 舞台宽恒等于视口宽；纵向扁时裁切、窄高时信箱。mobile 端维持原 min 模型（本期
// 决定只针对 PC 窗口，手机横屏适配不在范围）。
export const viewportScale = (screen,{ width,height }) => { const box = screen?.designBox ?? screen?.box; return (box?.w > 0 && box?.h > 0) ? (screen.end === 'pc' ? width / box.w : Math.min(width / box.w, height / box.h)) : (screen.end === 'pc' ? width / 3840 : Math.min(width / 750, height / 1430)); };

/**
 * #231-3 按节点所在 rail/fix 的真实 CSS 缩放推导期望几何：
 * - 正文/屏内节点：整页 rem，均匀缩放 s = min(width/box.w, height/box.h)，且屏级元素
 *   相对视口按宽高比居中信箱（letterbox）。
 * - fix 顶/底条（nav-unit）：css 尺寸走 var(--fix-unit)。宽屏（aspect >= 设计宽高比
 *   且 width >= 1025）下 fix-unit=nav-unit=min(100vw/unitW, 1.08rem)；否则退 1rem。
 *   x 锚定按约束 LEFT/RIGHT/CENTER 分式，y 顶/底锚，不做居中信箱。
 * - fix 侧栏（social-unit）：min(100vw/unitW, (100dvh - safe) / railDesignHeight) 的高度封顶缩放。
 * 参考视口宽高比与设计一致时三者恰好重合，公式退化为原单一缩放；宽于设计时才分化。
 */
function scaleUnits(screen, viewport) {
  const box = screen?.designBox ?? screen?.box;
  const sRem = viewportScale(screen, viewport);
  const unitW = box?.w > 0 ? box.w / 200 : 19.2;
  const unitH = box?.h > 0 ? box.h / 200 : 10.8;
  const remPx = box?.w > 0 && box?.h > 0 ? (screen.end === 'pc' ? 200 * viewport.width / box.w : Math.min(200 * viewport.width / box.w, 200 * viewport.height / box.h)) : 100;
  // 2026-12-13：PC rem 恒按宽度缩放后，100vw/unitW 恒等于 rem——nav-unit 的 1.08rem
  // 封顶在 cover 模型下不再触发，fix 顶条与正文等比缩放（规范 7.3 封顶已废止）。
  const navCap = viewport.width >= 1025 && box?.w > 0 && box?.h > 0 && screen.end !== 'pc' && viewport.width * box.h >= viewport.height * box.w;
  const navUnit = navCap ? Math.min(viewport.width / unitW, 1.08 * remPx) : remPx;
  return { sRem, unitW, unitH, remPx, navUnit, designBox: box };
}

function fixScaleContext(meta, target, screen) {
  const ids = target.ancestors ?? [];
  let owner = null;
  for (const id of ids) {
    const row = meta.nodes.find((node) => node.end === target.end && node.nodeId === id && node.role === 'fix' && node.fixScale);
    if (row) owner = row;
  }
  if (!owner) return null;
  return { owner, kind: owner.fixScale, constraints: owner.fixConstraints ?? { horizontal: 'LEFT', vertical: 'TOP' }, railBox: owner.designBox };
}

export function scaledRect(meta, screen, target, viewport) {
  const { width, height } = viewport;
  const screenBox = screen.designBox;
  const box = target.pageDesignBox ?? target.designBox;
  const units = scaleUnits(screen, viewport);
  const rel = { x: box.x - screenBox.x, y: box.y - screenBox.y, w: box.w, h: box.h };
  const context = fixScaleContext(meta, target, screen);
  if (!context) {
    const scale = units.sRem;
    // 2026-12-13 cover 裁切模型：PC 首屏（screen-first）在扁视口居顶裁切
    // （align-items:start），其余屏与信箱方向一律居中。stage 超高时 y0<0 为
    // 有意裁切，visibleTargetRegion 已支持按视口交集裁剪。
    // 扁视口 = 视口宽高比 ≥ 设计宽高比（与 CSS min-aspect-ratio 同义），用乘法避免除法：
    // width/height ≥ W/H ⟺ width·H ≥ height·W。
    const pcFirstCrop = screen.end === 'pc' && screenIndex(meta, screen) === 0
      && screenBox.w > 0 && screenBox.h > 0 && width * screenBox.h >= height * screenBox.w;
    const y0 = pcFirstCrop ? 0 : (height - screenBox.h * scale) / 2;
    return {
      x: (width - screenBox.w * scale) / 2 + rel.x * scale,
      y: y0 + rel.y * scale,
      w: rel.w * scale,
      h: rel.h * scale,
    };
  }
  const railRelX = context.railBox ? rel.x - (context.railBox.x - screenBox.x) : rel.x;
  const railRelY = context.railBox ? rel.y - (context.railBox.y - screenBox.y) : rel.y;
  const railW = context.railBox?.w ?? screenBox.w;
  const railH = context.railBox?.h ?? 0;
  let unit;
  if (context.kind === 'social-unit') {
    unit = Math.min(viewport.width / units.unitW, railH > 0 ? viewport.height / (railH / 200) : Infinity) / 200;
  } else {
    unit = units.navUnit / 200;
  }
  const designW = screenBox.w;
  const horizontal = context.constraints.horizontal;
  let x;
  // fix rail 是 position:fixed 的视口锚点容器：LEFT/CENTER（居中容器 width:100vw，
  // 子节点坐标仍相对容器左缘）按左缘、RIGHT 按视口右缘回溯设计边距。
  if (horizontal === 'RIGHT') x = width - (designW - rel.x - rel.w) * unit - rel.w * unit;
  else x = rel.x * unit;
  const vertical = context.constraints.vertical;
  const railTopRel = context.railBox ? context.railBox.y - screenBox.y : 0;
  let y;
  if (vertical === 'BOTTOM') y = height - railH * unit + (rel.y - railTopRel) * unit;
  else if (vertical === 'CENTER') y = (height - railH * unit) / 2 + railRelY * unit;
  else y = rel.y * unit;
  return { x, y, w: rel.w * unit, h: rel.h * unit };
}

function screenIndex(meta, screen) {
  const secs = (meta?.nodes ?? []).filter((node) => node.end === screen.end && node.role === 'sec');
  const index = secs.indexOf(screen);
  if (index >= 0) return index;
  const byId = secs.findIndex((node) => node.nodeId === screen.nodeId);
  return byId >= 0 ? byId : 0;
}

export function caseTargetRegion(meta, state, target, viewport) {
  if (state.evidenceType !== 'variant-panel') return visibleTargetRegion(meta, state.screen, target, viewport);
  const { panelSize, expectedScreenBox } = panelGeometry(state, viewport);
  const visible = visibleTargetRegion(meta, state.screen, target, viewport);
  if (!visible) return null;
  const [x,y] = expectedScreenBox;
  const left = Math.max(0, Math.floor(visible.edges[0] - x + 1e-6));
  const top = Math.max(0, Math.floor(visible.edges[1] - y + 1e-6));
  const right = Math.min(panelSize.width, Math.ceil(visible.edges[2] - x - 1e-6));
  const bottom = Math.min(panelSize.height, Math.ceil(visible.edges[3] - y - 1e-6));
  return right > left && bottom > top ? { ...visible, region:[left,top,right-left,bottom-top] } : null;
}

export const overlayExceptions = (meta, state) => criticalModules(meta, state.screen, state)
  .filter((node) => node.hiddenOverlay).map((node) => ({
    ...node.hiddenOverlay, end:state.screen.end, screen:state.screen.domId, state:state.caseId, control:node.domId,
  }));

export function targetRegion(meta, screen, target, viewport) {
  const { width, height } = viewport;
  const screenBox = screen.designBox;
  const box = target.pageDesignBox ?? target.designBox;
  if (![width, height].every((size) => Number.isSafeInteger(size) && size > 0) || !screenBox || !box) throw new Error('缺绑定的局部设计框');
  const rect = scaledRect(meta, screen, target, viewport);
  const x = rect.x;
  const y = rect.y;
  const edges = [x, y, x + rect.w, y + rect.h];
  if (!edges.every(Number.isFinite) || box.w <= 0 || box.h <= 0 || edges[0] < -1e-6 || edges[1] < -1e-6
      || edges[2] > width + 1e-6 || edges[3] > height + 1e-6) throw new Error('局部设计框越出参考视口');
  const left = Math.floor(edges[0] + 1e-6);
  const top = Math.floor(edges[1] + 1e-6);
  return { edges, region: [left, top, Math.ceil(edges[2] - 1e-6) - left, Math.ceil(edges[3] - 1e-6) - top] };
}

/**
 * 按视口边界裁剪关键模块的局部框：
 * - 贴边出血（外发光、负偏移）裁剪到视口交集内，交集部分继续像素复比；
 * - 完全在视口外（交集面积为 0，如设计框外的固定导航/下拉节点）返回 null，
 *   由调用方显式记录并在验收时按 n_a 跳过，而不是把模块整块静默排除。
 */
export function foregroundPieceBoxes(root, domId) {
  return resolveNodeElements(root, domId).map((node) => node.getBoundingClientRect?.() ?? node);
}

export function visibleTargetRegion(meta, screen, target, viewport) {
  const { width, height } = viewport;
  const screenBox = screen.designBox;
  const box = target.pageDesignBox ?? target.designBox;
  if (![width, height].every((size) => Number.isSafeInteger(size) && size > 0) || !screenBox || !box) throw new Error('缺绑定的局部设计框');
  const rect = scaledRect(meta, screen, target, viewport);
  const x = rect.x;
  const y = rect.y;
  const rawEdges = [x, y, x + rect.w, y + rect.h];
  if (!rawEdges.every(Number.isFinite) || rect.w <= 0 || rect.h <= 0) throw new Error('缺绑定的局部设计框');
  const left = Math.max(0, Math.min(width, Math.floor(Math.max(x, 0) + 1e-6)));
  const top = Math.max(0, Math.min(height, Math.floor(Math.max(y, 0) + 1e-6)));
  const right = Math.max(0, Math.min(width, Math.ceil(Math.min(x + rect.w, width) - 1e-6)));
  const bottom = Math.max(0, Math.min(height, Math.ceil(Math.min(y + rect.h, height) - 1e-6)));
  if (right <= left || bottom <= top) return null;
  const edges = [
    Math.max(0, Math.min(width, x)),
    Math.max(0, Math.min(height, y)),
    Math.max(0, Math.min(width, x + rect.w)),
    Math.max(0, Math.min(height, y + rect.h)),
  ];
  const clipped = x < -1e-6 || y < -1e-6 || x + rect.w > width + 1e-6 || y + rect.h > height + 1e-6;
  return { edges, region: [left, top, right - left, bottom - top], clipped };
}

export const criticalModules = (meta, screen, state) => meta.nodes.filter((node) => node.end === screen.end && node.module === screen.nodeId
  && (['btn', 'tab', 'nav', 'title', 'kv'].includes(node.role) || node.singleIndicator || meta.c4?.affectedDomIds.includes(node.domId))
  && (state.evidenceType !== 'variant-panel' || node.ancestors?.includes(state.panel.nodeId))
  && !state.hiddenPanels.some((id) => (meta.c4 && id === node.nodeId) || node.ancestors?.includes(id)));

const screenNumber = (node) => Number(/^\s*(\d+)/.exec(String(node?.label ?? node?.name ?? ''))?.[1] ?? NaN);
const boxOfNode = (node) => node?.pageBox ?? node?.box ?? null;

/**
 * 基础语言页按契约不渲染的外语专属顶层节点（@lang 不含 baseLanguage）。
 * C3 D04 用它们生成精准设计遮罩：只遮确定不渲染的顶层节点，普通节点与非外语节点
 * 永不入选，严防误遮；坐标复用 visibleTargetRegion 的整屏参考几何（含 fix 缩放）。
 */
export function foreignLangExcludedMasks(meta, screen, inventory, viewport) {
  if (!inventory || !screen?.designBox) return [];
  const nodes = Array.isArray(inventory.nodes) ? inventory.nodes : [];
  const all = [...nodes, ...(inventory.attachments?.modals ?? []).flatMap((item) => item.nodes ?? [])];
  const byId = new Map(all.map((node) => [node.id, node]));
  const foreign = (node) => Array.isArray(node?.langs) && node.langs.length > 0 && !node.langs.includes(meta.baseLanguage);
  const visibleNode = (node) => node && node.visible !== false && node.designVisible !== false
    && node.why !== 'invisible' && node.why !== 'ref';
  const screenInventory = byId.get(screen.nodeId);
  const number = screenNumber(screenInventory);
  const fixCovers = (fix) => {
    if (!fix || fix.role !== 'fix') return false;
    const trace = (meta.nodes ?? []).find((row) => row.end === screen.end && row.role === 'fix' && row.nodeId === fix.id);
    if (trace?.module && trace.module === screen.nodeId) return true;
    const from = Number.parseInt(String(fix.params?.from ?? ''), 10);
    if (!Number.isFinite(from)) return true;
    return Number.isFinite(number) ? from <= number : false;
  };
  const belongs = (node) => {
    const ancestorIds = node.ancestorIds ?? [];
    if (node.id === screen.nodeId || ancestorIds.includes(screen.nodeId)) return true;
    return ancestorIds.some((id) => {
      const ancestor = byId.get(id);
      return ancestor && fixCovers(ancestor);
    });
  };
  const out = [];
  const unionBox = (a, b) => (!a ? b : !b ? a : (() => {
    const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
    return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
  })());
  for (const node of nodes) {
    if (node?.scope !== 'page' || node?.status !== 'determined' || !visibleNode(node) || !foreign(node)) continue;
    if ((node.ancestorIds ?? []).some((id) => foreign(byId.get(id)))) continue;
    if (!belongs(node)) continue;
    let designBox = boxOfNode(node);
    for (const other of all) {
      if (other === node || other.visible === false || other.designVisible === false || !(other.ancestorIds ?? []).includes(node.id)) continue;
      const childBox = boxOfNode(other);
      if (childBox) designBox = unionBox(designBox, childBox);
    }
    if (!designBox) continue;
    const targetLike = { end: screen.end, scope: node.scope, pageDesignBox: designBox, designBox,
      ancestors: [...new Set(node.ancestorIds ?? [])] };
    let visible;
    try { visible = visibleTargetRegion(meta, screen, targetLike, viewport); } catch { continue; }
    if (!visible) continue;
    const rect = visible.region;
    const digest = sha256Hex({ kind: 'foreign-lang-excluded', end: screen.end, screen: screen.nodeId,
      nodeId: node.id, langs: node.langs, baseLanguage: meta.baseLanguage, rect });
    out.push({
      domId: 'foreign-lang:' + node.id,
      nodeId: node.id,
      role: node.role,
      name: node.name,
      langs: [...node.langs],
      baseLanguage: meta.baseLanguage,
      reason: 'foreign-lang-excluded',
      rect,
      edges: visible.edges,
      digest,
    });
  }
  return out;
}

export function affectedDomIds(page, delta, material) {
  const ids = new Set([...(material.leaves ?? []).map((row) => row.domId),...(material.manual?.plan.keptLeaves ?? [])]);
  const targetsOf = (item) => page.nodes.filter((node) => node.end === item.end && node.nodeId === item.nodeId);
  for (const asset of material.assets) {
    const targets = targetsOf(asset).filter((node) => node.module);
    if (!targets.length) throw new Error('变化素材无法定位到需要实测的屏');
    for (const target of targets) ids.add(target.domId);
  }
  for (const related of delta.whiteboxScope.relatedModules) {
    const targets = targetsOf(related);
    if (!targets.length || targets.some((node) => !node.module)) throw new Error('B4 关联模块无法定位到需要实测的屏');
    for (const target of targets) if (target.role !== 'sec') ids.add(target.domId);
  }
  return [...ids].sort();
}

/**
 * issue #251：可打开弹窗（modal）的像素必验清单。
 * 来源是 C2 集中配置里真实声明的 open-modal/open-menu 动作 targets 与 langTargets，
 * 只认 meta 里确实存在、role='modal' 的节点；菜单面板（data-menu）不是全屏弹窗，
 * 由 D08 菜单实测覆盖，不在本清单。
 * 返回 { end, overlayId(domId), nodeId, languages, verifyIn }：
 * - languages：langTargets 里哪些语言命中该弹层（含通过 targets[0] 直连的 'direct'）；
 * - verifyIn：当前页面语言 langTargets 命中时 'current-language'，
 *   否则 'any-page'（弹层 DOM 与素材不随页面语言变化，基础语言页可实测全部分流目标，
 *   E/F 多语言页复核交互入口；绝不允许「不在当前语言开放」就跳过不验）。
 */
export function overlayCases(meta, config) {
  if (!Array.isArray(meta?.nodes) || !config?.actions) return [];
  const modals = new Map(meta.nodes.filter((node) => node.role === 'modal').map((node) => [node.domId, node]));
  const rows = new Map();
  for (const action of Object.values(config.actions)) {
    if (!['open-modal', 'open-menu'].includes(action?.type)) continue;
    const targets = new Map();
    for (const domId of action.targets ?? []) {
      if (modals.has(domId)) targets.set(domId, (targets.get(domId) ?? new Set()).add('direct'));
    }
    for (const [lang, domId] of Object.entries(action.langTargets ?? {})) {
      if (modals.has(domId)) targets.set(domId, (targets.get(domId) ?? new Set()).add(lang));
    }
    for (const [domId, languages] of targets) {
      const existing = rows.get(domId) ?? { languages: new Set() };
      for (const lang of languages) existing.languages.add(lang);
      rows.set(domId, existing);
    }
  }
  const cases = [];
  for (const [domId, row] of rows) {
    const node = modals.get(domId);
    if (!(node.designBox?.w > 0) || !(node.designBox?.h > 0)) continue;
    const languages = [...row.languages].sort();
    cases.push({ end: node.end, overlayId: domId, nodeId: node.nodeId, designBox: node.designBox,
      languages, direct: row.languages.has('direct'),
      verifyIn: row.languages.has(config.language) || row.languages.has('direct') ? 'current-or-direct' : 'foreign-target' });
  }
  cases.sort((a, b) => a.end.localeCompare(b.end) || a.overlayId.localeCompare(b.overlayId));
  return cases;
}

/**
 * 弹窗参考视口：与屏参考同一套口径（viewportFor）——视口高度取设计高按宽缩放，
 * 保证页面 rem 换算恰好落在参考像素尺寸上，合成对齐是整数像素。
 */
export function overlayViewport(caseRow, referenceViewports) {
  const base = referenceViewports[caseRow.end];
  if (!base) throw new Error('未知端别：' + caseRow.end);
  const scale = base.width / caseRow.designBox.w;
  return { width: base.width, height: Math.round(caseRow.designBox.h * scale) };
}

export const hasHiddenPaginationEvidence = (rows, { end, screen, caseId }, actionId, action) =>
  ['next-page','previous-page'].includes(action?.type) && action.targets.length > 0 && action.targets.every((owner) => rows.some((row) => {
    const detail = row.detail;
    return row.check === 'D08' && row.target === [end, screen, caseId, '@initial', owner, actionId, 'pagination-hidden'].join(':')
      && row.status === 'pass' && detail?.end === end && detail.screen === screen && detail.caseId === caseId
      && detail.sampleId === '@initial' && detail.owner === owner && detail.actionId === actionId && detail.hidden === true && detail.pages === 0;
  }));

export function initialPaginationPages(domId, end, meta, config) {
  const action = config?.actions?.[domId];
  if (!['next-page', 'previous-page'].includes(action?.type) || action.targets?.length !== 1) return null;
  return initialOwnerPages(action.targets[0], end, meta, config);
}

export function initialOwnerPages(ownerId, end, meta, config) {
  {
    const paging = config?.bindings?.[ownerId]?.pagination;
    if (!paging) return null;
    if (paging.kind === 'panels') return paging.panels?.length ?? 0;
    if (paging.kind === 'cards' && paging.list && paging.perPage >= 1) {
      const listNode = meta.nodes.find((node) => node.end === end && node.domId === paging.list);
      if (!listNode) return null;
      const items = meta.nodes.filter((node) => node.end === end && node.role === 'item'
        && node.ancestors?.at(-1) === listNode.nodeId);
      return Math.ceil(items.length / paging.perPage);
    }
    return null;
  }
}
