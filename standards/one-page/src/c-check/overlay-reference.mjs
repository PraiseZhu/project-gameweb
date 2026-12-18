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

/**
 * 全量弹窗验收清单。只认真实 open-modal / @go 义务，不按弹窗名称过滤。
 */
export function collectModalAcceptancePlan(meta, config, obligations = null) {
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
    for (const id of opener.ancestors ?? []) {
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
  for (const row of rows) {
    if (!row.nestedParentDomId || row.parentOpenerDomId) continue;
    const parent = rows.find((item) => item.modalId === row.nestedParentDomId && item.end === row.end && item.openerDomId);
    if (parent) row.parentOpenerDomId = parent.openerDomId;
  }
  rows.sort((left, right) => String(left.end).localeCompare(String(right.end))
    || String(left.openerDomId).localeCompare(String(right.openerDomId))
    || String(left.modalId).localeCompare(String(right.modalId)));
  return rows;
}

function residualOpen(residual) {
  return Boolean(residual && (residual.visible || !residual.hidden || residual.locked));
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
    const fact = (facts ?? []).find((item) => item.nodeId === row.nodeId || (row.domId && item.domId === row.domId));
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
  if (observation.fullscreen) {
    if (observation.backdrop && observation.backdrop !== MODAL_ACCEPTANCE_RULE.fullscreenBackdrop) failures.push('fullscreen-backdrop');
  } else if (!(observation.scrimAlpha >= MODAL_ACCEPTANCE_RULE.scrimAlpha - MODAL_ACCEPTANCE_RULE.scrimTolerance
    && observation.scrimAlpha <= MODAL_ACCEPTANCE_RULE.scrimAlpha + MODAL_ACCEPTANCE_RULE.scrimTolerance)) {
    failures.push('scrim');
  }
  if (!observation.layered) failures.push('content-backdrop-flattened');
  failures.push(...judgeCloseOwnSize(observation.closeOwnSize));
  if (observation.close?.hasControl && (!observation.close.closed || residualOpen(observation.close.residual))) failures.push('close-button');
  if (!observation.escape?.closed || residualOpen(observation.escape.residual)) failures.push('escape');
  if (observation.backdropDismiss?.applicable && (!observation.backdropDismiss.closed || residualOpen(observation.backdropDismiss.residual))) {
    failures.push('backdrop');
  }
  if (plan.nestedParentDomId) {
    const nested = observation.nested ?? {};
    if (!nested.parentOpen || !nested.childOpen || !nested.childAbove) failures.push('nested');
  }
  if (observation.scroll?.needed && !observation.scroll.scrolled) failures.push('scroll');
  if (observation.resize && observation.resize.open === false) failures.push('resize-lost');
  if (observation.switchEnd?.applicable && observation.switchEnd.open === false) failures.push('switch-end-lost');
  if (observation.switchLanguage?.applicable && observation.switchLanguage.open === false) failures.push('switch-language-lost');
  return failures;
}
