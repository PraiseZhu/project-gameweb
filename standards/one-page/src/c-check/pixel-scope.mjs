import { resolveNodeElements } from '../foreground-layout.mjs';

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
  return { expectedScreenBox: [(viewport.width - screenBox.w * scale) / 2 + (box.x - screenBox.x) * scale,
    (viewport.height - screenBox.h * scale) / 2 + (box.y - screenBox.y) * scale, box.w * scale, box.h * scale],
  panelSize:{ width:Math.round(box.w * scale), height:Math.round(box.h * scale) } };
}

export const viewportScale = (screen,{ width,height }) => { const box = screen?.designBox ?? screen?.box; return (box?.w > 0 && box?.h > 0) ? Math.min(width / box.w, height / box.h) : (screen.end === 'pc' ? Math.min(width / 3840, height / 2160) : Math.min(width / 750, height / 1430)); };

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
  const scale = viewportScale(screen, { width, height });
  const x = (width - screenBox.w * scale) / 2 + (box.x - screenBox.x) * scale;
  const y = (height - screenBox.h * scale) / 2 + (box.y - screenBox.y) * scale;
  const edges = [x, y, x + box.w * scale, y + box.h * scale];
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
  const scale = viewportScale(screen, { width, height });
  const x = (width - screenBox.w * scale) / 2 + (box.x - screenBox.x) * scale;
  const y = (height - screenBox.h * scale) / 2 + (box.y - screenBox.y) * scale;
  const rawEdges = [x, y, x + box.w * scale, y + box.h * scale];
  if (!rawEdges.every(Number.isFinite) || box.w <= 0 || box.h <= 0) throw new Error('缺绑定的局部设计框');
  const left = Math.max(0, Math.min(width, Math.floor(Math.max(x, 0) + 1e-6)));
  const top = Math.max(0, Math.min(height, Math.floor(Math.max(y, 0) + 1e-6)));
  const right = Math.max(0, Math.min(width, Math.ceil(Math.min(x + box.w * scale, width) - 1e-6)));
  const bottom = Math.max(0, Math.min(height, Math.ceil(Math.min(y + box.h * scale, height) - 1e-6)));
  if (right <= left || bottom <= top) return null;
  const edges = [
    Math.max(0, Math.min(width, x)),
    Math.max(0, Math.min(height, y)),
    Math.max(0, Math.min(width, x + box.w * scale)),
    Math.max(0, Math.min(height, y + box.h * scale)),
  ];
  const clipped = x < -1e-6 || y < -1e-6 || x + box.w * scale > width + 1e-6 || y + box.h * scale > height + 1e-6;
  return { edges, region: [left, top, right - left, bottom - top], clipped };
}

export const criticalModules = (meta, screen, state) => meta.nodes.filter((node) => node.end === screen.end && node.module === screen.nodeId
  && (['btn', 'tab', 'nav', 'title', 'kv'].includes(node.role) || node.singleIndicator || meta.c4?.affectedDomIds.includes(node.domId))
  && (state.evidenceType !== 'variant-panel' || node.ancestors?.includes(state.panel.nodeId))
  && !state.hiddenPanels.some((id) => (meta.c4 && id === node.nodeId) || node.ancestors?.includes(id)));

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
