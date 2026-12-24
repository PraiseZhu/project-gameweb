// issue #251：弹窗参考合成。Figma 弹窗参考图是弹层帧整帧（通常半透明背景遮罩 +
// 不透明内容），浏览器截图是「底层页面 + 60% 黑遮罩 + 弹层内容」。C3 按锁定规则
// 合成期望图：截弹层打开前的底层页面截图作为唯一实测底，叠上遮罩/实底，再按
// PNG alpha 合成 Figma 参考图。全屏弹窗（overlay-fullscreen）底层是 CSS 不透明
// 实底 #0a0b10（与设计实底同规则），不看底层页面；普通弹窗底层页面统一乘 0.4
// （rgba(0,0,0,.6) 遮罩的等价合成）。
// 合成输入全部可追溯：Figma 参考图 sha256（references.json 锁定）、底层截图
// sha256、放置坐标与 fullscreen 判定，全部写进 D04 证据 detail。

import { createRequire } from 'node:module';
import { resolveModule } from '../../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';

export const OVERLAY_COMPOSITE_RULE = Object.freeze({
  version: 'overlay-composite/v1',
  scrim: Object.freeze({ rgb: [0, 0, 0], alpha: 0.6 }),
  fullscreenBackdrop: Object.freeze([0x0a, 0x0b, 0x10]),
});

function loadPng() {
  const path = resolveModule('pngjs');
  return createRequire(path)(path).PNG;
}

const dim = (value) => Math.round(value * (1 - OVERLAY_COMPOSITE_RULE.scrim.alpha));

/**
 * 合成期望的弹窗打开态视口截图。
 * @param baseScreenshot 底层页面（弹层未开）整视口截图 PNG bytes（非 fullscreen 必需）
 * @param overlayPng Figma 弹窗参考图 PNG bytes（尺寸 = 视口）
 * @param placement { x, y } 参考图在视口内的放置坐标（布局居中后的整数落点）
 * @param fullscreen 是否 overlay-fullscreen（实底 #0a0b10，不需要底层截图）
 */
export function compositeOverlayReference({ baseScreenshot, overlayPng, placement, viewport, fullscreen }) {
  if (![viewport?.width, viewport?.height].every((value) => Number.isSafeInteger(value) && value > 0)) {
    throw new Error('弹窗合成缺整数视口尺寸');
  }
  if (![placement?.x, placement?.y].every((value) => Number.isSafeInteger(value) && value >= 0)) {
    throw new Error('弹窗合成缺整数放置坐标');
  }
  const PNG = loadPng();
  const overlay = PNG.sync.read(overlayPng);
  if (overlay.width > viewport.width || overlay.height > viewport.height) throw new Error('弹窗参考图越出视口');
  if (placement.x + overlay.width > viewport.width || placement.y + overlay.height > viewport.height) {
    throw new Error('弹窗参考图放置越出视口');
  }
  let canvas;
  if (fullscreen) {
    canvas = new PNG({ width: viewport.width, height: viewport.height });
    const [r, g, b] = OVERLAY_COMPOSITE_RULE.fullscreenBackdrop;
    for (let index = 0; index < canvas.width * canvas.height; index += 1) {
      const at = index * 4;
      canvas.data[at] = r;
      canvas.data[at + 1] = g;
      canvas.data[at + 2] = b;
      canvas.data[at + 3] = 255;
    }
  } else {
    if (!baseScreenshot?.length) throw new Error('非全屏弹窗合成缺底层页面截图');
    canvas = PNG.sync.read(baseScreenshot);
    if (canvas.width !== viewport.width || canvas.height !== viewport.height) {
      throw new Error('底层页面截图尺寸与视口不符');
    }
    for (let index = 0; index < canvas.width * canvas.height; index += 1) {
      const at = index * 4;
      canvas.data[at] = dim(canvas.data[at]);
      canvas.data[at + 1] = dim(canvas.data[at + 1]);
      canvas.data[at + 2] = dim(canvas.data[at + 2]);
      canvas.data[at + 3] = 255;
    }
  }
  // Figma 直出 PNG 是非预乘 alpha：over 合成 C = Cs + Cd·(1-αs)，按通道取整。
  // 与浏览器合成器的逐像素误差在阈值 0.1 / 6% 容差内（像素比对沿用 sec 口径）。
  for (let row = 0; row < overlay.height; row += 1) {
    for (let column = 0; column < overlay.width; column += 1) {
      const source = (row * overlay.width + column) * 4;
      const alpha = overlay.data[source + 3] / 255;
      if (alpha === 0) continue;
      const target = ((placement.y + row) * canvas.width + placement.x + column) * 4;
      if (alpha === 1) {
        canvas.data[target] = overlay.data[source];
        canvas.data[target + 1] = overlay.data[source + 1];
        canvas.data[target + 2] = overlay.data[source + 2];
        canvas.data[target + 3] = 255;
      } else {
        const inverse = 1 - alpha;
        for (let channel = 0; channel < 3; channel += 1) {
          canvas.data[target + channel] = Math.round(overlay.data[source + channel] * alpha + canvas.data[target + channel] * inverse);
        }
        canvas.data[target + 3] = 255;
      }
    }
  }
  return PNG.sync.write(canvas);
}

/**
 * 弹窗布局的期望放置坐标：overlay 全视口 grid 居中（宽方向必然居中，
 * 高方向普通弹窗居中、全屏弹窗顶锚拉伸）。返回整数落点。
 */
export function overlayPlacement({ frameWidth, frameHeight, viewport, fullscreen }) {
  const x = Math.round((viewport.width - frameWidth) / 2);
  const y = fullscreen ? 0 : Math.round((viewport.height - frameHeight) / 2);
  return { x: Math.max(0, x), y: Math.max(0, y) };
}

/** 颜色规范化：同一颜色在 #rrggbb / rgb() / rgba() 下等价比较。 */
export function parseCssColor(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim().toLowerCase();
  if (!text) return null;
  if (text === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(text);
  if (hex) {
    const digits = hex[1];
    if (digits.length === 3) {
      return { r: parseInt(digits[0] + digits[0], 16), g: parseInt(digits[1] + digits[1], 16), b: parseInt(digits[2] + digits[2], 16), a: 1 };
    }
    return {
      r: parseInt(digits.slice(0, 2), 16),
      g: parseInt(digits.slice(2, 4), 16),
      b: parseInt(digits.slice(4, 6), 16),
      a: digits.length === 8 ? parseInt(digits.slice(6, 8), 16) / 255 : 1,
    };
  }
  const rgb = /^rgba?\(([^)]+)\)$/.exec(text);
  if (!rgb) return null;
  const parts = rgb[1].split(/[\s,/]+/).filter(Boolean).map(Number);
  if (parts.length < 3 || parts.slice(0, 3).some((part) => !Number.isFinite(part))) return null;
  const alpha = parts.length >= 4 ? parts[3] : 1;
  if (!Number.isFinite(alpha)) return null;
  return { r: Math.round(parts[0]), g: Math.round(parts[1]), b: Math.round(parts[2]), a: alpha };
}

export function sameColor(left, right) {
  const a = parseCssColor(left);
  const b = parseCssColor(right);
  if (!a || !b) return false;
  return a.r === b.r && a.g === b.g && a.b === b.b && Math.abs(a.a - b.a) <= 1e-6;
}

export const MODAL_ACCEPTANCE_RULE = Object.freeze({
  version: 'modal-acceptance/v1',
  scrimAlpha: 0.6,
  scrimTolerance: 0.05,
  fullscreenBackdrop: '#0a0b10',
  closeKeepsOwnSize: true,
  persistAcrossEndAndLanguage: true,
  separateContentAndBackdrop: true,
});

function modalTargetId(value) {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object') return value.domId || value.id || null;
  return null;
}

function goTarget(value) {
  const match = /@go=([^\s"'\\]+)/.exec(String(value ?? ''));
  return match?.[1] ?? null;
}

function modalOpenerHost(nodes, openerDomId, end) {
  const opener = nodes.find((node) => node.domId === openerDomId && (!end || node.end === end));
  if (!opener) return null;
  for (const id of [...(opener.ancestors ?? [])].reverse()) {
    const modal = nodes.find((node) => node.role === 'modal' && node.nodeId === id && (!opener.end || node.end === opener.end));
    if (modal) return modal.domId;
  }
  return null;
}

function buildModalAcceptanceRows(meta, config, obligations = null) {
  const nodes = Array.isArray(meta?.nodes) ? meta.nodes : [];
  const rows = [];
  const seen = new Set();
  const push = (row) => {
    const key = [row.end ?? '', row.openerDomId ?? '', row.modalId ?? '', [...(row.languages ?? [])].sort().join(',')].join('|');
    if (seen.has(key)) return;
    seen.add(key);
    rows.push(row);
  };
  const locate = (modalId) => nodes.find((node) => node.role === 'modal' && (node.domId === modalId || node.nodeId === modalId || node.name === modalId || node.label === modalId));
  const nestedParent = (openerDomId, end) => {
    const opener = nodes.find((node) => node.domId === openerDomId && (!end || node.end === end));
    if (!opener) return null;
    for (const id of [...(opener.ancestors ?? [])].reverse()) {
      const modal = nodes.find((node) => node.role === 'modal' && node.nodeId === id && (!opener.end || node.end === opener.end));
      if (modal) return modal.domId;
    }
    return null;
  };
  const pageLanguage = String(config?.language ?? meta?.baseLanguage ?? '').toLowerCase();
  const fiveCode = { 'zh-tw': 'tw', ko: 'kr', 'zh-cn': 'cn', ja: 'jp', en: 'en' }[pageLanguage] ?? pageLanguage.slice(0, 2);
  const describe = (openerDomId, modalId, languages, extra = {}) => {
    const modal = locate(modalId);
    const end = modal?.end ?? nodes.find((node) => node.domId === openerDomId)?.end ?? null;
    return {
      source: extra.source,
      end,
      openerDomId,
      modalId: modal?.domId ?? modalId,
      declaredModalId: modalId,
      nodeId: modal?.nodeId ?? null,
      languages,
      nestedParentDomId: extra.deferred || extra.expectClosed ? null : nestedParent(openerDomId, end),
      missingModal: Boolean(modalId) && !modal,
      deferred: Boolean(extra.deferred),
      expectClosed: Boolean(extra.expectClosed),
    };
  };
  const addAction = (openerDomId, action, source) => {
    if (action?.type !== 'open-modal') return;
    const langEntries = Object.entries(action.langTargets ?? {}).map(([lang, target]) => [lang, modalTargetId(target)]).filter(([, modalId]) => modalId);
    const directId = modalTargetId(action.targets?.[0]) ?? goTarget(action.go) ?? goTarget(action.target);
    if (langEntries.length) {
      const current = langEntries.find(([lang]) => lang === pageLanguage || lang === fiveCode);
      if (current) push(describe(openerDomId, current[1], [current[0]], { source }));
      else push(describe(openerDomId, null, [], { source, expectClosed: true }));
      for (const [lang, modalId] of langEntries) {
        if (current && (lang === current[0] || modalId === current[1])) continue;
        push(describe(openerDomId, modalId, [lang], { source, deferred: true }));
      }
      return;
    }
    if (directId) push(describe(openerDomId, directId, ['direct'], { source }));
  };
  for (const [openerDomId, action] of Object.entries(config?.actions ?? {})) addAction(openerDomId, action, 'config.actions');
  for (const node of nodes) if (node.action?.type === 'open-modal') addAction(node.domId, node.action, 'node.action');
  const obligationRows = obligations?.obligations ?? obligations ?? [];
  for (const row of Array.isArray(obligationRows) ? obligationRows : []) {
    const contract = row?.contract ?? row;
    const openerDomId = row?.subject?.domId ?? contract?.openerDomId ?? contract?.subjectDomId ?? null;
    if (contract?.action?.type === 'open-modal') addAction(openerDomId, contract.action, 'obligation');
    const go = goTarget(contract?.binding) ?? goTarget(contract?.answer) ?? goTarget(JSON.stringify(contract ?? {}));
    if (!go) continue;
    const modal = locate(go);
    push({
      source: 'obligation.@go',
      end: row?.end ?? modal?.end ?? null,
      openerDomId,
      modalId: modal?.domId ?? go,
      declaredModalId: go,
      nodeId: modal?.nodeId ?? null,
      languages: ['direct'],
      nestedParentDomId: openerDomId ? nestedParent(openerDomId, row?.end ?? modal?.end ?? null) : null,
      missingModal: !modal,
    });
  }
  rows.sort((left, right) => String(left.end).localeCompare(String(right.end))
    || String(left.openerDomId).localeCompare(String(right.openerDomId))
    || String(left.modalId).localeCompare(String(right.modalId)));
  return rows;
}

function annotateModalReachability(meta, rows) {
  const nodes = Array.isArray(meta?.nodes) ? meta.nodes : [];
  const reachableByEnd = new Map();
  const hostOf = (row) => modalOpenerHost(nodes, row.openerDomId, row.end);
  const activeRows = rows.filter((row) => !row.deferred && !row.expectClosed && row.modalId && row.openerDomId);
  const byEnd = Map.groupBy(activeRows, (row) => String(row.end ?? ''));
  for (const [end, endRows] of byEnd) {
    const visited = new Set();
    const openSteps = new Map();
    const byHost = new Map();
    for (const row of endRows) {
      const host = hostOf(row);
      if (!byHost.has(host)) byHost.set(host, []);
      byHost.get(host).push(row);
    }
    const queue = [];
    const visit = (host) => {
      for (const row of byHost.get(host) ?? []) {
        if (visited.has(row.modalId)) continue;
        const prefix = host ? openSteps.get(host) ?? [] : [];
        const steps = [...prefix, { openerDomId: row.openerDomId, modalId: row.modalId }];
        visited.add(row.modalId);
        openSteps.set(row.modalId, steps);
        queue.push(row.modalId);
      }
    };
    visit(null);
    while (queue.length) visit(queue.shift());
    reachableByEnd.set(end, visited);
    for (const row of rows) {
      if (String(row.end ?? '') !== end) continue;
      if (row.deferred || row.expectClosed || !row.modalId || !row.openerDomId) {
        row.unreachableParent = false;
        continue;
      }
      const host = hostOf(row);
      const hostReachable = !host || visited.has(host);
      row.unreachableParent = !hostReachable;
      if (!hostReachable) {
        delete row.openChain;
        delete row.parentOpenerDomId;
        continue;
      }
      const steps = host ? openSteps.get(host) ?? [] : [];
      if (steps.length) row.openChain = steps;
      else delete row.openChain;
      const parentOpener = steps.at(-1)?.openerDomId;
      if (parentOpener) row.parentOpenerDomId = parentOpener;
      else delete row.parentOpenerDomId;
    }
  }
  for (const row of rows) {
    if (byEnd.has(String(row.end ?? ''))) continue;
    row.unreachableParent = false;
    delete row.openChain;
    delete row.parentOpenerDomId;
  }
  return reachableByEnd;
}

/** 当前语言页真正可达的弹窗集合（页面级触发器的传递闭包，含多层嵌套链）。 */
export function reachableModalIds(meta, config, obligations = null, end = null) {
  const rows = buildModalAcceptanceRows(meta, config, obligations);
  const map = annotateModalReachability(meta, rows);
  if (end != null) return new Set(map.get(String(end)) ?? []);
  return new Set([...map.values()].flatMap((set) => [...set]));
}

/**
 * 全量弹窗验收清单。只认真实 open-modal / @go 义务，不按弹窗名称过滤。
 */
export function collectModalAcceptancePlan(meta, config, obligations = null) {
  const rows = buildModalAcceptanceRows(meta, config, obligations);
  annotateModalReachability(meta, rows);
  return rows;
}

function residualOpen(residual, allowLocked = false) {
  return Boolean(residual && (residual.visible || !residual.hidden || (!allowLocked && residual.locked)));
}

export function judgeCloseOwnSize({ layoutScale = 1, closeScale = 1, closeInsideLayout = false } = {}) {
  const failures = [];
  if (closeInsideLayout) failures.push('close-inside-scaled-layer');
  if (Number(layoutScale) < 0.98 && Math.abs(Number(closeScale) - Number(layoutScale)) < 0.05) failures.push('close-scaled-with-modal');
  return failures;
}

export function judgeVectorCoverage(manifest, facts) {
  const failures = [];
  const seen = new Set();
  for (const row of manifest ?? []) {
    const key = row.nodeId + ':' + (row.modalId ?? 'page');
    if (seen.has(key)) continue;
    seen.add(key);
    if (!row.nonempty || row.output === 'missing') failures.push(row.nodeId + ':empty');
    const rowModalId = row.modalId ?? null;
    const fact = (facts ?? []).find((item) => item.nodeId === row.nodeId
      && (item.modalId === undefined || item.modalId === rowModalId))
      ?? (row.domId ? (facts ?? []).find((item) => item.domId === row.domId
        && (item.modalId === undefined || item.modalId === rowModalId)) : undefined);
    if (!fact?.present) {
      failures.push(row.nodeId + ':missing-dom');
      continue;
    }
    if (fact.transparent) failures.push(row.nodeId + ':transparent');
    const mustShow = row.modalId ? Boolean(fact.opened && !fact.dormant) : !fact.dormant;
    if (mustShow && !fact.offscreen && !fact.visible) failures.push(row.nodeId + ':hidden');
    if (!row.position) failures.push(row.nodeId + ':no-position');
  }
  return failures;
}

export function isBlackScrimColor(backdrop, scrimAlpha) {
  const min = MODAL_ACCEPTANCE_RULE.scrimAlpha - MODAL_ACCEPTANCE_RULE.scrimTolerance;
  const max = MODAL_ACCEPTANCE_RULE.scrimAlpha + MODAL_ACCEPTANCE_RULE.scrimTolerance;
  if (typeof backdrop === 'string' && backdrop.trim()) {
    const parsed = parseCssColor(backdrop);
    if (!parsed) return false;
    return parsed.r === 0 && parsed.g === 0 && parsed.b === 0 && parsed.a >= min && parsed.a <= max;
  }
  return scrimAlpha >= min && scrimAlpha <= max;
}

/** 把一次真入口实测收成失败原因。observation.skipped 只用于页面上根本没有该触发器的像素补验。 */
export function judgeModalAcceptance(observation) {
  if (!observation || observation.skipped || observation.plan?.deferred) return [];
  const failures = [];
  const plan = observation.plan ?? {};
  if (plan.expectClosed) {
    if (observation.openedModalId) failures.push('unexpected-open');
    return failures;
  }
  if (plan.missingModal) failures.push('missing-modal');
  if (!observation.hit) failures.push('opener-not-hit');
  if (observation.openedModalId !== plan.modalId) failures.push('wrong-modal');
  const hasExpected = typeof observation.expectedFullscreen === 'boolean';
  const domFullscreen = Boolean(observation.fullscreen);
  if (hasExpected && domFullscreen !== observation.expectedFullscreen) {
    failures.push('fullscreen-mismatch');
  }
  const isFullscreen = hasExpected ? observation.expectedFullscreen : domFullscreen;
  if (isFullscreen) {
    if (!observation.backdrop || !sameColor(observation.backdrop, MODAL_ACCEPTANCE_RULE.fullscreenBackdrop)) {
      failures.push('fullscreen-backdrop');
    }
  } else if (!isBlackScrimColor(observation.backdrop, observation.scrimAlpha)) {
    failures.push('scrim');
  }
  if (!observation.layered) failures.push('content-backdrop-flattened');
  failures.push(...judgeCloseOwnSize(observation.closeOwnSize));
  const keepParentLocked = Boolean(plan.nestedParentDomId && observation.nested?.domNested === true && observation.nested?.parentOpen);
  if (observation.close?.hasControl && (!observation.close.closed || residualOpen(observation.close.residual, keepParentLocked))) failures.push('close-button');
  if (!observation.escape?.closed || residualOpen(observation.escape.residual, keepParentLocked)) failures.push('escape');
  if (observation.backdropDismiss?.applicable && (!observation.backdropDismiss.closed || residualOpen(observation.backdropDismiss.residual, keepParentLocked))) {
    failures.push('backdrop');
  }
  if (plan.nestedParentDomId) {
    const nested = observation.nested ?? {};
    if (nested.parentChainOk === false) {
      failures.push('parent-chain');
    } else if (nested.domNested === false) {
      // 触发链兄弟替换（子 DOM 不在父 DOM 内）：运行时打开同级弹层会关闭父层，
      // 严格要求父链每步已真实打开且子目标本身正确打开（wrong-modal 已在上文核验）。
      if (nested.parentChainOk !== true || !nested.childOpen) failures.push('nested');
    } else if (!nested.parentOpen || !nested.childOpen || !nested.childAbove) {
      // 真实 DOM 堆叠（或未上报 domNested 的既有观测）：保留父仍在且子在上的严格门禁。
      failures.push('nested');
    }
  }
  if (observation.scroll?.needed && !observation.scroll.scrolled) failures.push('scroll');
  const widthPanelExpected = observation.widthPanelExpected ?? observation.widthPanel?.expected ?? null;
  const widthPanel = observation.widthPanel ?? null;
  if (widthPanelExpected || widthPanel?.domMarker) {
    if (!widthPanel) {
      failures.push('width-panel-missing');
    } else {
      if (widthPanelExpected && !widthPanel.domMarker) failures.push('width-panel-missing');
      if (!widthPanelExpected && widthPanel.domMarker) failures.push('width-panel-meta-missing');
      const tolerance = 2;
      const viewportWidth = widthPanel.viewport?.width ?? 0;
      if (!widthPanel.artPresent || !widthPanel.artVisible || !widthPanel.artRect) {
        failures.push('width-panel-art-missing');
      } else if (Math.abs(widthPanel.artRect.left) > tolerance
        || Math.abs(widthPanel.artRect.right - viewportWidth) > tolerance) {
        failures.push('width-panel-art-offset');
      }
      if (!widthPanel.layoutRect || !(widthPanel.layoutRect.width > 0)) {
        failures.push('width-panel-layout-missing');
      } else if (Math.abs(widthPanel.layoutRect.left) > tolerance
        || Math.abs(widthPanel.layoutRect.right - viewportWidth) > tolerance) {
        failures.push('width-panel-layout-offset');
      }
      const needsClose = Boolean(widthPanelExpected?.closeBox || widthPanelExpected?.closeId);
      if (needsClose && (!widthPanel.closePresent || !widthPanel.closeRect)) {
        failures.push('width-panel-close-missing');
      } else if (widthPanel.closePresent && widthPanel.closeRect) {
        if (!widthPanel.closeHit) failures.push('width-panel-close-hit');
        const error = widthPanel.closeCenterError;
        if (needsClose && (!error || error.x > tolerance || error.y > tolerance)) failures.push('width-panel-close-offset');
        if (needsClose) {
          const sizeError = widthPanel.closeSizeError;
          if (!sizeError || sizeError.width > 1 || sizeError.height > 1) failures.push('width-panel-close-size');
        }
      }
      const scroll = widthPanel.scroll;
      if (!scroll || !scroll.backTop) failures.push('width-panel-scroll');
      else if (scroll.needed && (!scroll.scrolled || !scroll.bottomReachable)) failures.push('width-panel-scroll');
    }
  }
  if (observation.resize && observation.resize.open === false) failures.push('resize-lost');
  if (observation.switchEnd?.applicable && observation.switchEnd.open === false) failures.push('switch-end-lost');
  if (observation.switchLanguage?.applicable && observation.switchLanguage.open === false) failures.push('switch-language-lost');
  return failures;
}
