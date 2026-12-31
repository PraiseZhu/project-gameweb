import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { createSafeStaticServer } from '../../../stop1-figma-pixel/tool/src/safe-server.mjs';
import { launchChromium, resolveModule } from '../../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { observed, finding, usesData } from './static-audit.mjs';
import { auditDataPresentation, auditIndicators, auditTouchPages, dataValue } from './data-presentation.mjs';
import { buildIndicatorExpectation } from './indicator-audit.mjs';
import { allNodesOf } from '../../../figma-naming/tool/src/inventory.mjs';
import { variantPropertyName, variantPropertyPairs, variantPropertyRaw } from '../../../figma-naming/tool/src/lang-axis.mjs';
import { scaledRect, viewportScale } from './pixel-scope.mjs';
import { viewportRail } from '../viewport-layout.mjs';
import { readRgba } from '../foreground-bitmap.mjs';
import { bitmapToDesign, bottomAnchorCandidate, bottomAnchorHits, canSplitForeground, designScale, foregroundAnchor, heroKvCover, opaquePixelBox, pieceGridStable, sameAnchor, sideFix, splitTransparentIslands } from '../foreground-layout.mjs';
import { existsSync } from 'node:fs';
import { railControlGroups } from '../rail-groups.mjs';
import { proveStateHosts } from '../state-hosts.mjs';
import { join } from 'node:path';
import { foregroundPieceBoxes, hasHiddenPaginationEvidence, pixelScope } from './pixel-scope.mjs';
import { activateCarouselPanel, auditPaging, observeIndicatorCount } from './pagination-audit.mjs';
import { floatingVideoPlayer, floatingVideoRelativeBox, fullscreenModal, soleCornerClose, visibleBackdrop } from '../c-page-render.mjs';
import { parseVariationSettings, sameVariationAxes, matchesPlatformFontResource } from '../font-instance.mjs';
import { c2NodeView } from '../c2-contract.mjs';
import { applyAffine, buildGeometryIndex, computeWorldTransform, geometryKey, invertAffine, isIdentityLinear, localCorners, multiplyAffine, multiplyLinear, resolveLocalSize } from '../rotation-geometry.mjs';
import { collectModalAcceptancePlan, compositeOverlayReference, judgeModalAcceptance, judgeVectorCoverage, overlayPlacement, sameColor, MODAL_ACCEPTANCE_RULE } from './overlay-reference.mjs';
import { auditG1BrowserPage } from './gate-browser.mjs';
import { G1_REQUIRED_INTERACTIONS, G1_REQUIRED_MENU_KINDS, SC_B1_VIEWPORTS } from './gate-contract.mjs';

export const ASSET_MEDIA_TYPES = Object.freeze({ svg: 'image/svg+xml', webp: 'image/webp', png: 'image/png' });

function planVisibleNodes(inventory, baseLanguage = 'cn') {
  const nodes = allNodesOf(inventory ?? {});
  const view = c2NodeView(inventory ?? {}, baseLanguage);
  const byKey = new Map(nodes.map((node) => [String(node.scope ?? '') + '\0' + String(node.id), node]));
  const parentOf = (node) => byKey.get(String(node.scope ?? '') + '\0' + String(node.parentId));
  const hiddenNode = (node) => !node || node.visible === false || node.designVisible === false
    || ['ref', 'invisible', 'slice-child', 'fixed-asset-child'].includes(node.why);
  const languageVisible = (node) => {
    const seen = new Set();
    for (let cur = node; cur && !seen.has(cur); cur = parentOf(cur)) {
      seen.add(cur);
      if (Array.isArray(cur.langs) && cur.langs.length && !cur.langs.includes(baseLanguage)) return false;
    }
    return true;
  };
  const hiddenAncestor = (node) => {
    const seen = new Set();
    for (let cur = parentOf(node); cur && !seen.has(cur); cur = parentOf(cur)) {
      seen.add(cur);
      if (hiddenNode(cur)) return true;
      if (['skipped', 'unknown'].includes(cur.status) && cur.role) return true;
    }
    return false;
  };
  const keep = (node) => {
    if (hiddenNode(node) || hiddenAncestor(node)) return false;
    // 旧合成夹具没有 status：按 determined 处理，但仍执行 C2 可见语言链过滤。
    if (node.status === undefined) return languageVisible(node);
    if (view.visible(node)) return true;
    if (!['skipped', 'unknown'].includes(node.status)) return false;
    if (!languageVisible(node)) return false;
    // skipped/unknown 带 role 的节点外观已由宿主宿主切图承载（渲染不内联）；无名图元保留，
    // 避免把实际渲染的 shapeArt/位图原语无差别丢弃。
    return !node.role;
  };
  return nodes.filter(keep);
}

export function planFullscreenDialogs(inventories, baseLanguage = 'cn') {
  const groups = new Map();
  for (const [end, inventory] of Object.entries(inventories ?? {})) {
    const nodes = planVisibleNodes(inventory, baseLanguage);
    const childrenOf = (node) => nodes.filter((item) => item.parentId === node.id && item.scope === node.scope);
    for (const opener of nodes.filter((node) => node.action?.type === 'open-modal')) {
      const target = opener.action.targets?.[0];
      const modal = nodes.find((node) => node.id === target?.id && node.scope === target?.scope) ?? nodes.find((node) => node.id === target?.id);
      if (!modal) continue;
      let screen = opener;
      const seen = new Set();
      while (screen && screen.role !== 'sec' && !seen.has(screen.id)) {
        seen.add(screen.id);
        screen = nodes.find((node) => node.id === screen.parentId);
      }
      if (screen?.role !== 'sec') continue;
      const stage = { w: screen.box?.w, h: screen.box?.h };
      const children = childrenOf(modal);
      if (!fullscreenModal(modal, children, stage, childrenOf)) continue;
      const variant = String(modal.variant ?? '');
      const key = [end, screen.id, variant].join('\n');
      const group = groups.get(key) ?? { end, screenId: screen.id, variant, targets: new Map() };
      const targetKey = (target.scope ?? modal.scope) + '\n' + target.id;
      const row = group.targets.get(targetKey) ?? {
        scope: target.scope ?? modal.scope, targetNodeId: target.id,
        needsClose: Boolean(soleCornerClose(children, modal, childrenOf)),
        // issue #237 决办：普通弹窗统一 60% 黑色遮罩；全屏弹窗按 modal-policy 用实底 #0a0b10，不叠第二层遮罩。
        needsScrim: false, needsFullscreenBackdrop: true, openers: [],
      };
      if (!row.openers.some((item) => (item.id ?? item) === opener.id)) row.openers.push({ id: opener.id, scope: opener.scope });
      group.targets.set(targetKey, row);
      groups.set(key, group);
    }
  }
  return [...groups.values()].map((group) => ({ ...group, targets: [...group.targets.values()] }));
}

function floatingVideoVisible(item) {
  return Boolean(item) && item.visible !== false && item.designVisible !== false
    && item.why !== 'ref' && item.why !== 'invisible'
    && item.why !== 'slice-child' && item.why !== 'fixed-asset-child';
}

function floatingVideoCloseNode(children, kidsOf) {
  const all = [];
  const seen = new Set();
  const walk = (list) => {
    for (const item of list ?? []) {
      if (!item || seen.has(item) || !floatingVideoVisible(item)) continue;
      seen.add(item);
      all.push(item);
      walk(kidsOf(item));
    }
  };
  walk(children);
  return all.find((item) => item.action?.type === 'close-modal') ?? null;
}

function opaqueSolidHotFill(node) {
  if (!node || node.role !== 'hot' || node.exportPath || node.asset || node.sliceExport) return null;
  const style = node.style ?? {};
  const nodeOpacity = Number.isFinite(style.opacity) ? style.opacity : (Number.isFinite(node.opacity) ? node.opacity : 1);
  if (nodeOpacity < 0.99) return null;
  if ((style.effects ?? []).some((effect) => effect && effect.visible !== false)) return null;
  const fills = (style.fills ?? []).filter((fill) => fill && fill.visible !== false);
  if (fills.length !== 1) return null;
  const fill = fills[0];
  if (fill.type !== 'SOLID') return null;
  const opacity = Number.isFinite(fill.opacity) ? fill.opacity : 1;
  const alpha = Number.isFinite(fill.color?.a) ? fill.color.a : 1;
  if (opacity * alpha < 0.99) return null;
  const channels = [fill.color?.r, fill.color?.g, fill.color?.b];
  if (!channels.every(Number.isFinite)) return null;
  return {
    r: Math.round(Math.max(0, Math.min(1, channels[0])) * 255),
    g: Math.round(Math.max(0, Math.min(1, channels[1])) * 255),
    b: Math.round(Math.max(0, Math.min(1, channels[2])) * 255),
  };
}

/**
 * issue #329：从源清单独立建立悬浮视频浮层必验清单。不读取 DOM fullscreen 或 trace.fullscreen
 * 决定是否需要核验；按 meta.nodes 的 end/nodeId/scope 对齐 domId，缺映射显式记录。
 */
export function planFloatingVideoOverlays(inventories, meta, options = {}) {
  const plans = [];
  const metaNodes = meta?.nodes ?? [];
  const baseLanguage = meta?.baseLanguage ?? 'cn';
  const declaredAssets = options?.manifest?.assets ?? options?.assets ?? [];
  const hasAsset = (end, node) => declaredAssets.some((item) => item && item.nodeId === node.id && (!item.end || item.end === end));
  const findMeta = (end, node) => node
    ? metaNodes.find((row) => row.end === end && row.nodeId === node.id && row.scope === node.scope && row.domId) ?? null
    : null;
  for (const [end, inventory] of Object.entries(inventories ?? {})) {
    if (!inventory) continue;
    const nodes = planVisibleNodes(inventory, baseLanguage);
    const childrenOf = (owner) => nodes.filter((item) => item.parentId === owner.id && item.scope === owner.scope);
    const findUp = (node, predicate) => {
      let cur = node;
      const seen = new Set();
      while (cur && !seen.has(String(cur.scope) + '\0' + String(cur.id))) {
        seen.add(String(cur.scope) + '\0' + String(cur.id));
        if (predicate(cur)) return cur;
        cur = nodes.find((item) => item.id === cur.parentId && item.scope === cur.scope);
      }
      return null;
    };
    const targetsModal = (action, modal) => {
      const targets = [...(action?.targets ?? []), ...Object.values(action?.langTargets ?? {})];
      return targets.some((target) => target && target.id === modal.id && (!target.scope || target.scope === modal.scope));
    };
    for (const modal of nodes.filter((node) => node.role === 'modal')) {
      const openers = nodes.filter((node) => node.action?.type === 'open-modal' && targetsModal(node.action, modal));
      const opener = openers.find((node) => findMeta(end, node))
        ?? openers.find((node) => findUp(node, (item) => item.role === 'sec'))
        ?? openers[0] ?? null;
      const screen = (opener && findUp(opener, (item) => item.role === 'sec'))
        ?? findUp(modal, (item) => item.role === 'sec')
        ?? null;
      const stage = screen?.box ?? modal.parentBox ?? modal.box;
      const children = childrenOf(modal);
      const player = floatingVideoPlayer(modal, children, stage, childrenOf);
      if (!player) continue;
      const close = floatingVideoCloseNode(children, childrenOf);
      const modalRow = findMeta(end, modal);
      const playerRow = findMeta(end, player);
      const closeRow = findMeta(end, close);
      const openerRow = findMeta(end, opener);
      const screenRow = screen ? findMeta(end, screen) : null;
      const missing = [];
      if (!modalRow) missing.push('modal');
      if (!playerRow) missing.push('player');
      if (!close) missing.push('close-node');
      else if (!closeRow) missing.push('close');
      if (!opener) missing.push('opener-node');
      else if (!openerRow) missing.push('opener');
      if (!screenRow) missing.push('screen');
      const modalBox = modal.box ?? modal.parentBox;
      const playerBox = floatingVideoRelativeBox(modal, player, childrenOf);
      if (!playerBox) missing.push('player-box');
      const closeBox = close ? floatingVideoRelativeBox(modal, close, childrenOf) : null;
      const solidFill = hasAsset(end, player) ? null : opaqueSolidHotFill(player);
      plans.push({
        end,
        modalNodeId: modal.id,
        modalScope: modal.scope,
        modalDomId: modalRow?.domId ?? null,
        playerNodeId: player.id,
        playerScope: player.scope,
        playerDomId: playerRow?.domId ?? null,
        playerKey: player.action?.key ?? null,
        closeNodeId: close?.id ?? null,
        closeScope: close?.scope ?? null,
        closeDomId: closeRow?.domId ?? null,
        openerNodeId: opener?.id ?? null,
        openerScope: opener?.scope ?? null,
        openerDomId: openerRow?.domId ?? null,
        hostScreenDomId: screenRow?.domId ?? null,
        modalDesign: { w: modalBox?.w ?? 0, h: modalBox?.h ?? 0 },
        playerDesign: { x: playerBox?.x ?? 0, y: playerBox?.y ?? 0, w: playerBox?.w ?? 0, h: playerBox?.h ?? 0 },
        closeDesign: closeBox ? { x: closeBox.x, y: closeBox.y, w: closeBox.w, h: closeBox.h } : null,
        playerSolidFill: solidFill,
        missing,
      });
    }
  }
  return plans;
}

function floatingVideoTarget(row) {
  return (row.modalDomId ?? (row.end + ':' + row.modalNodeId)) + ':floating-video';
}

async function waitForPageAnimations(page) {
  await page.waitForFunction(() => {
    if (document.fonts?.status === 'loading') return false;
    return !document.getAnimations().some((animation) => {
      const timing = animation.effect?.getComputedTiming?.();
      return Number.isFinite(timing?.endTime) && (animation.pending || animation.playState === 'running');
    });
  }, null, { timeout: 3000 }).catch(() => {});
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

function sampleFloatingVideoScrim({ base, open, playerBox, closeBox }) {
  const width = base.width, height = base.height;
  if (open.width !== width || open.height !== height) return { error: 'screenshot-size-mismatch' };
  const edge = 4;
  const inRect = (x, y, box, pad = 0) => Boolean(box && x >= box.left - pad && x <= box.right + pad
    && y >= box.top - pad && y <= box.bottom + pad);
  const step = Math.max(8, Math.floor(Math.min(width, height) / 40));
  const candidates = [];
  for (let y = edge; y < height - edge; y += step) {
    for (let x = edge; x < width - edge; x += step) {
      if (inRect(x, y, playerBox, 2) || inRect(x, y, closeBox, 2)) continue;
      const offset = (y * width + x) * 4;
      const basePx = [base.data[offset], base.data[offset + 1], base.data[offset + 2]];
      const brightness = Math.max(...basePx);
      if (brightness < 40) continue;
      candidates.push({ x, y, basePx, brightness });
    }
  }
  candidates.sort((left, right) => right.brightness - left.brightness);
  const picked = [];
  const minSep = Math.max(8, step);
  for (const candidate of candidates) {
    if (picked.length >= 24) break;
    if (picked.some((point) => Math.hypot(point.x - candidate.x, point.y - candidate.y) < minSep)) continue;
    picked.push(candidate);
  }
  const samples = picked.map((point) => {
    const offset = (point.y * width + point.x) * 4;
    const openPx = [open.data[offset], open.data[offset + 1], open.data[offset + 2]];
    const expected = point.basePx.map((value) => Math.round(value * 0.4));
    const deviation = Math.max(...openPx.map((value, channel) => Math.abs(value - expected[channel])));
    return { x: point.x, y: point.y, brightness: point.brightness, basePx: point.basePx, openPx, expected, deviation };
  });
  const maxDeviation = samples.length ? Math.max(...samples.map((sample) => sample.deviation)) : null;
  return {
    count: samples.length,
    maxDeviation,
    separated: samples.length >= 2,
    pass: samples.length >= 2 && samples.every((sample) => sample.deviation <= 2),
    samples,
  };
}

function interiorSamplePoints(box, width, height, { columns = 3, rows = 3, exclude = [] } = {}) {
  if (!box) return [];
  const left = Number.isFinite(box.left) ? box.left : box.x;
  const top = Number.isFinite(box.top) ? box.top : box.y;
  const boxWidth = Number.isFinite(box.width) ? box.width : (Number.isFinite(box.right) && Number.isFinite(left) ? box.right - left : 0);
  const boxHeight = Number.isFinite(box.height) ? box.height : (Number.isFinite(box.bottom) && Number.isFinite(top) ? box.bottom - top : 0);
  const right = Number.isFinite(box.right) ? box.right : left + boxWidth;
  const bottom = Number.isFinite(box.bottom) ? box.bottom : top + boxHeight;
  if (![left, top, right, bottom].every(Number.isFinite) || !(boxWidth > 0) || !(boxHeight > 0)) return [];
  const inset = Math.max(2, Math.min(8, Math.floor(Math.min(boxWidth, boxHeight) * 0.15)));
  const innerLeft = Math.ceil(left + inset);
  const innerRight = Math.floor(right - inset);
  const innerTop = Math.ceil(top + inset);
  const innerBottom = Math.floor(bottom - inset);
  const inExcluded = (x, y) => (exclude ?? []).some((rect) => rect
    && Number.isFinite(rect.left) && Number.isFinite(rect.top)
    && x >= rect.left - 2 && x <= rect.right + 2 && y >= rect.top - 2 && y <= rect.bottom + 2);
  const points = [];
  const push = (x, y) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    if (inExcluded(x, y)) return;
    if (points.some((point) => point.x === x && point.y === y)) return;
    points.push({ x, y });
  };
  if (innerLeft > innerRight || innerTop > innerBottom) {
    push(Math.floor(left + boxWidth / 2), Math.floor(top + boxHeight / 2));
    return points;
  }
  for (let row = 0; row < rows; row += 1) {
    const y = Math.round(innerTop + (innerBottom - innerTop) * (rows === 1 ? 0.5 : row / (rows - 1)));
    for (let column = 0; column < columns; column += 1) {
      const x = Math.round(innerLeft + (innerRight - innerLeft) * (columns === 1 ? 0.5 : column / (columns - 1)));
      push(x, y);
    }
  }
  return points;
}

/**
 * issue #329：单个悬浮视频弹窗的独立 D04 实测。真实 opener 点击开层，检查玩家区几何/视口/
 * 中心命中，网格采样外部遮罩（底图*0.4，排除玩家区/关闭控件/边缘），真实点击关闭并验证
 * hidden 与像素恢复。任何激活/几何/样本/不透明/叠遮罩/关闭失败都写 D04 fail。
 */
export async function auditFloatingVideoOverlay(page, row, add) {
  const target = floatingVideoTarget(row);
  const finish = (ok, detail) => {
    add('D04', target, ok, detail);
    return { ok, ...detail };
  };
  try {
    const missing = row.missing ?? [];
    if (!row.modalDomId || !row.playerDomId || !row.closeDomId || !row.openerDomId || missing.length) {
      return finish(false, { reason: '浮层映射缺失', missing, end: row.end, modalNodeId: row.modalNodeId });
    }
    if (!(Number.isFinite(row.modalDesign.w) && row.modalDesign.w > 0
      && Number.isFinite(row.modalDesign.h) && row.modalDesign.h > 0
      && Number.isFinite(row.playerDesign.x) && Number.isFinite(row.playerDesign.y)
      && Number.isFinite(row.playerDesign.w) && row.playerDesign.w > 0
      && Number.isFinite(row.playerDesign.h) && row.playerDesign.h > 0)) {
      return finish(false, { reason: '浮层设计几何无效', modalDesign: row.modalDesign, playerDesign: row.playerDesign });
    }
    await page.emulateMedia({ reducedMotion: 'reduce' });
    if (row.hostScreenDomId) {
      await showScreen(page, row.end, row.hostScreenDomId);
      await readyForCapture(page, idSelector(row.hostScreenDomId));
    }
    await page.mouse.move(-1, -1);
    await waitForHoverFilter(page);
    await waitForPageAnimations(page);
    const { PNG } = require(resolveModule('pngjs'));
    const base = PNG.sync.read(await page.screenshot({ scale: 'css' }));
    const openerSelector = idSelector(row.openerDomId);
    if (await page.locator(openerSelector).count() !== 1) return finish(false, { reason: '真实触发器缺失' });
    const openerHit = await hitTarget(page, openerSelector);
    if (!openerHit.ok) return finish(false, { reason: '触发器不可命中', openerHit });
    await page.mouse.click(openerHit.x, openerHit.y);
    const modalLocator = page.locator(idSelector(row.modalDomId));
    await modalLocator.waitFor({ state: 'visible', timeout: 3000 }).catch(() => {});
    await waitForPageAnimations(page);
    if (row.hostScreenDomId) await readyForCapture(page, idSelector(row.hostScreenDomId));
    await page.mouse.move(-1, -1);
    await waitForHoverFilter(page);
    const state = await page.evaluate(({ modalId, playerId, closeId, design }) => {
      const modal = document.getElementById(modalId);
      if (!modal) return { error: 'modal-missing' };
      const player = document.getElementById(playerId);
      const close = document.getElementById(closeId);
      const layout = modal.querySelector('.overlay-layout') ?? modal;
      const lb = layout.getBoundingClientRect();
      const pb = player?.getBoundingClientRect();
      const cb = close?.getBoundingClientRect();
      const hit = pb && pb.width > 0 ? document.elementFromPoint(pb.left + pb.width / 2, pb.top + pb.height / 2) : null;
      const scale = design.modalW > 0 ? lb.width / design.modalW : 0;
      return {
        opened: !modal.hidden && modal.checkVisibility({ visibilityProperty: true, opacityProperty: true }),
        playerExists: Boolean(player),
        playerVisible: Boolean(player?.checkVisibility({ visibilityProperty: true, opacityProperty: true })),
        closeExists: Boolean(close),
        modalBox: { left: lb.left, top: lb.top, right: lb.right, bottom: lb.bottom, width: lb.width, height: lb.height },
        playerBox: pb ? { left: pb.left, top: pb.top, right: pb.right, bottom: pb.bottom, width: pb.width, height: pb.height } : null,
        closeBox: cb ? { left: cb.left, top: cb.top, right: cb.right, bottom: cb.bottom, width: cb.width, height: cb.height } : null,
        expected: {
          left: lb.left + design.player.x * scale,
          top: lb.top + design.player.y * scale,
          width: design.player.w * scale,
          height: design.player.h * scale,
        },
        scale,
        centerHit: Boolean(player && hit && (hit === player || player.contains(hit))),
        centerHitId: hit?.id ?? hit?.tagName ?? null,
        styleIssues: (() => {
          const issues = [];
          for (let el = player; el; el = el.parentElement) {
            const style = getComputedStyle(el);
            if (style.filter && style.filter !== 'none') issues.push({ element: el.id || el.tagName, property: 'filter', value: style.filter });
            const opacity = Number(style.opacity);
            if (Number.isFinite(opacity) && opacity < 0.999) issues.push({ element: el.id || el.tagName, property: 'opacity', value: style.opacity });
            if (style.visibility !== 'visible') issues.push({ element: el.id || el.tagName, property: 'visibility', value: style.visibility });
          }
          return issues;
        })(),
        viewport: { width: innerWidth, height: innerHeight },
      };
    }, { modalId: row.modalDomId, playerId: row.playerDomId, closeId: row.closeDomId, design: { modalW: row.modalDesign.w, modalH: row.modalDesign.h, player: row.playerDesign } });
    if (state.error) return finish(false, { reason: state.error, ...state });
    if (!state.opened || !state.playerExists || !state.playerVisible || !state.closeExists || !state.playerBox) {
      return finish(false, { reason: '浮层激活失败', activation: state });
    }
    const pb = state.playerBox;
    const inViewport = pb.left >= -1 && pb.top >= -1 && pb.right <= state.viewport.width + 1
      && pb.bottom <= state.viewport.height + 1 && pb.width > 0 && pb.height > 0;
    const geometryError = {
      left: Math.abs(pb.left - state.expected.left),
      top: Math.abs(pb.top - state.expected.top),
      width: Math.abs(pb.width - state.expected.width),
      height: Math.abs(pb.height - state.expected.height),
    };
    const geometryMatched = Object.values(geometryError).every((value) => value <= 2);
    const open = PNG.sync.read(await page.screenshot({ scale: 'css' }));
    const scrim = sampleFloatingVideoScrim({ base, open, playerBox: pb, closeBox: state.closeBox });
    let solidProof = null;
    if (row.playerSolidFill) {
      const points = interiorSamplePoints(pb, open.width, open.height, { columns: 3, rows: 3, exclude: state.closeBox ? [state.closeBox] : [] });
      const samples = points.map((point) => {
        const offset = (point.y * open.width + point.x) * 4;
        const pixel = [open.data[offset], open.data[offset + 1], open.data[offset + 2]];
        const expected = [row.playerSolidFill.r, row.playerSolidFill.g, row.playerSolidFill.b];
        const deviation = Math.max(...pixel.map((value, channel) => Math.abs(value - expected[channel])));
        return { x: point.x, y: point.y, pixel, expected, deviation };
      });
      const maxDeviation = samples.length ? Math.max(...samples.map((sample) => sample.deviation)) : null;
      solidProof = {
        expected: [row.playerSolidFill.r, row.playerSolidFill.g, row.playerSolidFill.b],
        count: samples.length,
        maxDeviation,
        pass: samples.length >= 2 && samples.every((sample) => sample.deviation <= 2),
        samples,
      };
    }
    const closeSelector = idSelector(row.closeDomId);
    const closeHit = await hitTarget(page, closeSelector).catch(() => ({ ok: false }));
    let closeClicked = false;
    let closeHidden = false;
    let restore = { count: 0, externalCount: 0, playerCount: 0, closeCount: 0, maxDeviation: null, pass: false };
    let locked = true;
    if (closeHit.ok) {
      await page.mouse.click(closeHit.x, closeHit.y);
      closeClicked = true;
      await page.waitForFunction((id) => {
        const node = document.getElementById(id);
        return !node || node.hidden === true || !node.checkVisibility({ visibilityProperty: true });
      }, row.modalDomId, { timeout: 2000 }).catch(() => {});
      await waitForPageAnimations(page);
      const closedFacts = await page.evaluate((id) => {
        const node = document.getElementById(id);
        return { hidden: Boolean(node && node.hidden === true && !node.checkVisibility({ visibilityProperty: true })),
          locked: document.documentElement.classList.contains('is-locked') };
      }, row.modalDomId);
      closeHidden = closedFacts.hidden;
      locked = closedFacts.locked;
      const closed = PNG.sync.read(await page.screenshot({ scale: 'css' }));
      if (closed.width === base.width && closed.height === base.height) {
        const pixelAt = (x, y) => {
          const offset = (y * closed.width + x) * 4;
          return [base.data[offset], base.data[offset + 1], base.data[offset + 2],
            closed.data[offset], closed.data[offset + 1], closed.data[offset + 2]];
        };
        const externalPoints = (scrim.samples ?? []).map((sample) => ({ x: sample.x, y: sample.y, area: 'external' }));
        const playerPoints = interiorSamplePoints(pb, base.width, base.height, { columns: 3, rows: 3 })
          .map((point) => ({ ...point, area: 'player' }));
        const closePoints = state.closeBox
          ? interiorSamplePoints(state.closeBox, base.width, base.height, { columns: 3, rows: 3 }).map((point) => ({ ...point, area: 'close' }))
          : [];
        const restorePoints = [...externalPoints, ...playerPoints, ...closePoints];
        const restoreSamples = restorePoints.map((point) => {
          const values = pixelAt(point.x, point.y);
          const deviation = Math.max(...[0, 1, 2].map((channel) => Math.abs(values[channel] - values[channel + 3])));
          return { ...point, basePx: values.slice(0, 3), closedPx: values.slice(3), deviation };
        });
        const maxDeviation = restoreSamples.length ? Math.max(...restoreSamples.map((sample) => sample.deviation)) : null;
        const externalCount = externalPoints.length;
        const playerCount = playerPoints.length;
        const closeCount = closePoints.length;
        restore = {
          count: restoreSamples.length,
          externalCount,
          playerCount,
          closeCount,
          maxDeviation,
          pass: externalCount >= 2 && playerCount >= 1 && closeCount >= 1
            && restoreSamples.every((sample) => sample.deviation <= 2),
          samples: restoreSamples.filter((sample) => sample.deviation > 2).slice(0, 12),
        };
      }
    }
    const reasons = [];
    if (!inViewport) reasons.push('玩家区超出视口');
    if (!geometryMatched) reasons.push('玩家区几何不匹配');
    if (!state.centerHit) reasons.push('玩家区中心未命中');
    if (state.styleIssues?.length) reasons.push('播放器或祖先存在意外 filter/opacity/visibility');
    if (scrim.error) reasons.push(scrim.error);
    else if (scrim.count < 2) reasons.push('有效遮罩样本不足');
    else if (!scrim.pass) reasons.push('遮罩像素不符（不透明或叠遮罩）');
    if (solidProof && !solidProof.pass) reasons.push('纯色 hot 内部颜色不符');
    if (!closeClicked) reasons.push('关闭控件不可点击');
    if (closeClicked && !closeHidden) reasons.push('关闭后弹层未 hidden');
    if (closeClicked && locked) reasons.push('关闭后页面仍锁定');
    if (closeClicked && !restore.pass) reasons.push('关闭后页面或玩家/关闭区底图未恢复');
    const detail = {
      ok: reasons.length === 0,
      reason: reasons.length ? reasons.join('；') : null,
      end: row.end,
      modalNodeId: row.modalNodeId,
      playerNodeId: row.playerNodeId,
      closeNodeId: row.closeNodeId,
      activation: { opened: state.opened, playerVisible: state.playerVisible, closeExists: state.closeExists },
      geometry: {
        inViewport,
        matched: geometryMatched,
        playerBox: pb,
        expected: state.expected,
        maxError: Math.max(...Object.values(geometryError)),
        error: geometryError,
      },
      centerHit: state.centerHit,
      centerHitId: state.centerHitId,
      styleIssues: state.styleIssues ?? [],
      solidProof,
      sampleCount: scrim.count ?? 0,
      maxScrimDiff: scrim.maxDeviation ?? null,
      scrim,
      close: { clicked: closeClicked, hidden: closeHidden, locked },
      restore,
      maxRestoreDiff: restore.maxDeviation,
    };
    return finish(reasons.length === 0, detail);
  } catch (error) {
    return finish(false, { reason: '浮层核验异常：' + error.message, end: row.end, modalNodeId: row.modalNodeId });
  }
}

export function judgeFloatingVideoCoverage(plans, results) {
  const rows = plans ?? [];
  const targets = rows.map(floatingVideoTarget);
  const missingResults = targets.filter((target) => !(results ?? []).some((item) => item.check === 'D04' && item.target === target));
  const missingMappings = rows.filter((row) => row.missing?.length)
    .map((row) => ({ target: floatingVideoTarget(row), missing: row.missing }));
  return {
    total: rows.length,
    missingResults,
    missingMappings,
    ok: missingResults.length === 0 && missingMappings.length === 0,
  };
}

function floatingVideoOutputMismatch(row, config) {
  if (!config || !row?.playerDomId || !row?.closeDomId) return null;
  const sourceKey = row.playerKey;
  if (typeof sourceKey !== 'string' || !sourceKey.trim()) return 'source-key-missing';
  const actions = config.actions;
  if (!actions || typeof actions !== 'object' || Array.isArray(actions)
    || !Object.hasOwn(actions, row.playerDomId)) return 'player-action-missing';
  const player = actions[row.playerDomId];
  if (!player || player.type !== 'play-video') return 'player-action-type';
  if (!Object.hasOwn(player, 'key')) return 'player-key-missing';
  if (player.key !== sourceKey) return 'player-key-mismatch';
  const videos = config.videos;
  if (!videos || typeof videos !== 'object' || Array.isArray(videos)
    || !Object.hasOwn(videos, sourceKey)) return 'video-config-missing';
  const entry = videos[sourceKey];
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)
    || !Object.hasOwn(entry, 'url')) return 'video-url-missing';
  const url = entry.url;
  if (url !== null) {
    if (typeof url !== 'string' || !url.trim()) return 'video-url-invalid';
    let parsed;
    try { parsed = new URL(url); } catch { return 'video-url-invalid'; }
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) return 'video-url-invalid';
  }
  const close = actions[row.closeDomId];
  if (close?.type !== 'close-modal') return 'close-action-missing';
  return null;
}

/**
 * issue #329 生产 D04 悬浮视频清单执行 + 覆盖闭环。
 * 源清单独立建表，核对实际输出动作；缺映射/动作不符/无检查结果都显式 D04 fail。
 * setup 注入保留给既有测试；withPage 注入用于隔离进程执行（回调只能调用一次）。
 */
export async function auditFloatingVideoOverlays({ sourceInventories, meta, config = null, manifest = null, setup = null, withPage = null, add, results, deferredOverlays = [], sizes: sizeTable = sizes, plans: precomputedPlans = null }) {
  const plans = precomputedPlans ?? planFloatingVideoOverlays(sourceInventories, meta, { manifest });
  if (!plans.length) return { plans, coverage: { total: 0, missingResults: [], missingMappings: [], ok: true } };
  let fatalError = null;
  for (const row of plans) {
    const target = floatingVideoTarget(row);
    if (row.missing?.length) {
      add('D04', target, false, { reason: '浮层映射缺失', missing: row.missing, end: row.end, modalNodeId: row.modalNodeId });
      continue;
    }
    const mismatch = floatingVideoOutputMismatch(row, config);
    if (mismatch) {
      add('D04', target, false, { reason: '实际输出动作不匹配', mismatch, end: row.end, modalNodeId: row.modalNodeId,
        playerDomId: row.playerDomId, closeDomId: row.closeDomId });
      continue;
    }
    const viewportList = sizeTable?.[row.end] ?? sizes[row.end];
    const viewport = { width: viewportList?.[0]?.[0] ?? 1280, height: viewportList?.[0]?.[1] ?? 720 };
    let page = null;
    let context = null;
    try {
      if (withPage) {
        let callbackCount = 0;
        await withPage(viewport, async (providedPage) => {
          callbackCount += 1;
          if (callbackCount > 1) throw new Error('withPage 回调只能调用一次');
          await auditFloatingVideoOverlay(providedPage, row, add);
        });
        if (callbackCount !== 1) throw new Error('withPage 必须调用回调一次（实际 ' + callbackCount + ' 次）');
      } else {
        ({ page, context } = await setup(viewport, { reducedMotion: 'reduce' }));
        await auditFloatingVideoOverlay(page, row, add);
      }
    } catch (error) {
      if (withPage) {
        const alreadyReported = Array.isArray(results) && results.some((item) => item?.check === 'D04' && item?.target === target);
        add('D04', alreadyReported ? target + ':isolated-instance' : target, false, { reason: error.message, end: row.end, modalNodeId: row.modalNodeId });
        fatalError = error;
        break;
      }
      add('D04', target, false, { reason: error.message, end: row.end, modalNodeId: row.modalNodeId });
    } finally {
      if (context) await context.close().catch(() => {});
    }
  }
  // deferred 条目来自参考像素分流，不影响独立源清单必验；保留参数仅作调用口径对齐。
  void deferredOverlays;
  const coverage = judgeFloatingVideoCoverage(plans, results);
  add('D04', 'floating-video-coverage', coverage.ok, coverage);
  if (fatalError) throw fatalError;
  return { plans, coverage };
}

export async function auditIsolatedFloatingVideoOverlays({
  root, meta, config = null, manifest = null, sourceInventories = null,
  add, results = [], deferredOverlays = [], errors = [], missing = [],
  plans: precomputedPlans = null, sizes: sizeTable = sizes,
}) {
  const plans = precomputedPlans ?? planFloatingVideoOverlays(sourceInventories, meta, { manifest });
  if (!plans.length) {
    return { plans, coverage: { total: 0, missingResults: [], missingMappings: [], ok: true }, errors, missing };
  }
  const withPage = async (viewport, run) => {
    const phaseIssues = [];
    const addIssue = (phase, error) => {
      const message = error?.message ?? String(error);
      phaseIssues.push(phase + '：' + message);
      errors.push({ kind: 'floating-instance', end: null, phase, message });
    };
    let server = null;
    let browser = null;
    let context = null;
    let page = null;
    let primaryError = null;
    let failurePhase = 'startup';
    try {
      server = createSafeStaticServer(root);
      failurePhase = 'listen';
      const origin = await server.listen();
      failurePhase = 'launch';
      ({ browser } = await launchChromium(null, { headless: true }));
      if (typeof browser.on === 'function') browser.on('disconnected', () => auditLog('BROWSER-DISCONNECTED'));
      failurePhase = 'setup';
      const setup = createAuditSetup(browser, origin, meta, errors);
      const opened = await setup(viewport, { reducedMotion: 'reduce' });
      page = opened.page;
      context = opened.context;
      failurePhase = 'run';
      await run(page);
    } catch (error) {
      primaryError = error;
      addIssue(failurePhase, error);
    } finally {
      const contextsToClose = [];
      if (context) contextsToClose.push(context);
      else if (browser && typeof browser.contexts === 'function') {
        try { contextsToClose.push(...browser.contexts()); } catch (error) { addIssue('context-enumerate', error); }
      }
      for (const ctx of [...new Set(contextsToClose)]) {
        try { await ctx.close(); } catch (error) { addIssue('context-close', error); }
      }
      const browserClose = await closeBrowserFully(browser, '隔离浮层');
      for (const issue of browserClose.issues) addIssue('cleanup-browser', new Error(issue));
      const serverIssues = await closeServerFully(server, '隔离浮层');
      for (const issue of serverIssues) addIssue('cleanup-server', new Error(issue));
      if (server) {
        try {
          for (const entry of server.requestedPaths().filter(({ status }) => status >= 400)) missing.push(entry);
        } catch (error) { addIssue('cleanup-server', error); }
      }
    }
    if (primaryError || phaseIssues.length) {
      const messages = [];
      if (primaryError) messages.push(primaryError.message ?? String(primaryError));
      for (const issue of phaseIssues) if (!messages.includes(issue)) messages.push(issue);
      const error = new Error(messages.join('；'));
      error.auditErrorRecorded = true;
      throw error;
    }
  };
  try {
    const result = await auditFloatingVideoOverlays({
      sourceInventories, meta, config, manifest, add, results, deferredOverlays,
      sizes: sizeTable, plans, withPage,
    });
    return { plans, coverage: result.coverage, errors, missing };
  } catch (error) {
    if (!error?.auditErrorRecorded) {
      errors.push({ kind: 'floating-instance', end: null, phase: 'isolated', message: error?.message ?? String(error) });
    }
    throw error;
  }
}

export function screenDialogGroups(designDialogs, end, screenId) {
  return (designDialogs ?? []).filter((item) => item.end === end && item.screenId === screenId);
}

export function judgeAdaptive(expected, actual) {
  const failures = [];
  for (const row of expected ?? []) {
    const fact = (actual ?? []).find((item) => item.id === row.id);
    if (!fact) { failures.push(row.id + ':missing'); continue; }
    if (row.kind === 'foreground' && (Math.abs((fact.left ?? 99) - row.left) > 2 || Math.abs((fact.top ?? 99) - row.top) > 2)) failures.push(row.id + ':place');
    if (row.kind === 'kv' && (!fact.cover || fact.left > 2 || fact.right < (fact.viewportWidth ?? 0) - 2)) failures.push(row.id + ':cover');
    if (row.kind === 'copy' && (fact.bottom > (fact.viewportHeight ?? 0) + 2 || fact.overlapsBar)) failures.push(row.id + ':collision');
    if (row.kind === 'fix' && Math.abs((fact.size ?? 0) - row.size) > 2) failures.push(row.id + ':unit');
  }
  return { ok: failures.length === 0, failures };
}

export function judgeFullscreenDialogs(groups, observed) {
  const failures = [];
  for (const group of groups ?? []) {
    for (const target of group.targets ?? []) {
      const fact = (observed ?? []).find((row) => row.end === group.end && row.scope === target.scope && row.targetNodeId === target.targetNodeId);
      if (!fact) { failures.push(target.targetNodeId + ':missing'); continue; }
      if (!fact.domFullscreen || !fact.metaFullscreen) failures.push(target.targetNodeId + ':fullscreen');
      if (target.needsScrim && (!fact.scrim || !(fact.alpha >= 0.55 && fact.alpha <= 0.65))) failures.push(target.targetNodeId + ':scrim');
      if (target.needsScrim && fact.scrimCovers === false) failures.push(target.targetNodeId + ':scrim-cover');
      if (target.needsFullscreenBackdrop) {
        if (!fact.backdrop || !sameColor(fact.backdrop, MODAL_ACCEPTANCE_RULE.fullscreenBackdrop)) {
          failures.push(target.targetNodeId + ':fullscreen-backdrop');
        }
        if (fact.scrimCovers === false) failures.push(target.targetNodeId + ':scrim-cover');
        if (fact.contentStayed === false) failures.push(target.targetNodeId + ':content');
      }
      // issue #236 决办：弹窗内容必须按 modal 帧设计尺寸布局，核验相对视口的绝对位置，防止收缩后居中偏移
      if (fact.contentPosition && !fact.contentPosition.ok) failures.push(target.targetNodeId + ':position');
      if (target.needsClose && (!fact.close || fact.anchored === false)) failures.push(target.targetNodeId + ':close');
      if (target.needsScrim && fact.contentStayed === false) failures.push(target.targetNodeId + ':content');
      for (const opener of target.openers ?? []) {
        const openerId = opener?.id ?? opener;
        if (fact.openerFocus?.[openerId] !== true) failures.push(openerId + ':focus');
      }
    }
  }
  return { ok: failures.length === 0, failures };
}

const sizes = {
  pc: [[1280,720],[1366,768],[1440,810],[1440,900],[1840,1000],[1700,768],[1920,1080],[2560,1440],[2560,1080],[2560,720]],
  mobile: [[320,568],[375,667],[375,812],[390,844],[812,375],[844,390],[690,829],[768,1024],[1024,768]],
};

const auditLog = (label) => {
  if (process.env.C3_AUDIT_TRACE) console.error('[c3-audit] ' + label);
};

export function railEdgeFact(node) {
  const rect = node.getBoundingClientRect();
  const controls = [...node.querySelectorAll('button,[href]')].filter((el) => el.checkVisibility() && !el.closest('[inert],[hidden]'));
  const arts = [...node.querySelectorAll('[data-rail-bleed]')].flatMap((bleed) => {
    const painted = [...bleed.querySelectorAll(':scope > .art, :scope > .cover')];
    const targets = painted.length ? painted : [bleed];
    return targets.map((art) => {
      const box = art.getBoundingClientRect();
      return { id: bleed.id, left: box.left, right: box.right,
        covers: box.width > 0 && box.left <= 1 && box.right >= innerWidth - 1 };
    });
  });
  return { edge: node.dataset.viewportRail, left: rect.left, right: rect.right,
    controls: controls.map((control) => {
      const box = control.getBoundingClientRect();
      return { id: control.id, hit: box.left >= -1 && box.right <= innerWidth + 1 && box.top >= -1 && box.bottom <= innerHeight + 1
        && control.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)) };
    }), arts };
}

export async function readyForCapture(page, selector) {
  await page.waitForFunction((target) => {
    const section = document.querySelector(target);
    return section?.classList.contains('is-current') && document.fonts.status === 'loaded'
      && !document.getAnimations().some((animation) => Number.isFinite(animation.effect?.getComputedTiming().endTime) && (animation.pending || animation.playState === 'running'));
  }, selector);
  return page.evaluate(async (target) => {
    const scope = document.querySelector(target) ?? document;
    const visible = (node) => node.checkVisibility({ visibilityProperty: true, opacityProperty: true });
    const images = [...scope.querySelectorAll('img')].filter((image) => visible(image) && image.currentSrc
      && image.getBoundingClientRect().width > 0);
    await document.fonts.ready;
    await Promise.all(images.map((image) => Promise.race([
      image.decode().catch(() => {}),
      new Promise((resolve) => setTimeout(resolve, 10000)),
    ])));
    return { images: images.map((image) => new URL(image.currentSrc).pathname), fonts: [...document.fonts].filter((font) => font.status === 'loaded').map((font) => ({ family: font.family, weight: font.weight })) };
  }, selector);
}

export function isTextInkOutside(ink, box, { fontSize = 0, lineHeight = 0 } = {}) {
  if (ink[0] < box[0] - 4 || ink[2] > box[2] + 4) return true;
  const boxH = box[3] - box[1];
  const inkH = ink[3] - ink[1];
  const lineDelta = Math.max(0, lineHeight - boxH);
  const vSideTol = Math.max(4, Math.ceil(Math.max(fontSize * 0.2, lineDelta)));
  const vHeightTol = Math.max(8, Math.ceil(Math.max(fontSize * 0.32, lineDelta + 2)));
  return ink[1] < box[1] - vSideTol || ink[3] > box[3] + vSideTol || inkH > boxH + vHeightTol;
}

function fontInstanceFatal(message, detail = null) {
  const error = new Error(message);
  error.fontInstanceFatal = true;
  error.fontInstanceDetail = detail;
  return error;
}

function inkBoundsFromPng(bytes) {
  const { PNG } = require(resolveModule('pngjs'));
  const image = PNG.sync.read(bytes);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let y = 0; y < image.height; y += 1) {
    for (let x = 0; x < image.width; x += 1) {
      const index = (y * image.width + x) * 4;
      const alpha = image.data[index + 3];
      const brightness = Math.max(image.data[index], image.data[index + 1], image.data[index + 2]);
      if (alpha >= 64 && brightness >= 64) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (!Number.isFinite(minX)) return null;
  return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

// 对实际 DOM 文本样式克隆到隔离黑底白字容器（expected=true 时按 trace 预期字体/
// 字号/轴单独排版），局部截图解码取亮度 >=64 的墨迹，并读 Range 逐行宽度/行数。
// finally 清理克隆节点。预期轴绝不从当前 computed 复制。
async function measureTextSample(page, selector, trace, { expected = false } = {}) {
  const wrapperId = '__c3-font-ink-' + createHash('sha256').update(selector + (expected ? ':expected' : ':actual') + Math.random()).digest('hex').slice(0, 12);
  try {
    const setup = await page.locator(selector).evaluate((node, { wrapperId, trace, expected }) => {
      const style = getComputedStyle(node);
      const info = trace.fontInstance;
      // 隔离采样：顶层 popover + shadow root，避免页面 CSS/已打开弹窗/滚动影响；
      // 采样 host 使用整数 border-box 宽高与纯黑外延，杜绝 locator.screenshot 向外
      // 取整把页面亮背景边缘像素采进墨迹框。
      const wrap = document.createElement('div');
      wrap.id = wrapperId;
      wrap.setAttribute('popover', 'manual');
      wrap.style.cssText = 'all:initial !important;'
        + 'position:fixed !important;left:0 !important;top:0 !important;right:auto !important;bottom:auto !important;'
        + 'display:block !important;box-sizing:border-box !important;margin:0 !important;padding:16px !important;'
        + 'border:0 !important;border-radius:0 !important;'
        + 'background:#000 !important;color:#fff !important;'
        + 'overflow:visible !important;opacity:1 !important;visibility:visible !important;'
        + 'pointer-events:none !important;transform:none !important;filter:none !important;contain:none !important;'
        + 'isolation:isolate !important;z-index:2147483647 !important;';
      const clone = document.createElement('div');
      const props = ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'fontStretch', 'fontVariant',
        'fontFeatureSettings', 'fontVariationSettings', 'fontKerning', 'fontOpticalSizing', 'fontSynthesis',
        'letterSpacing', 'lineHeight', 'wordSpacing', 'textTransform', 'textAlign', 'whiteSpace',
        'overflowWrap', 'wordBreak', 'direction', 'textIndent', 'textRendering', 'tabSize'];
      for (const prop of props) clone.style[prop] = style[prop];
      const resources = Array.isArray(info?.resources) && info.resources.length
        ? info.resources
        : [{ alias: info?.firstAlias }];
      const px = (value) => Number.parseFloat(value) || 0;
      const padX = px(style.paddingLeft) + px(style.paddingRight);
      const borderX = px(style.borderLeftWidth) + px(style.borderRightWidth);
      const rawWidth = Number.parseFloat(style.width);
      const layoutContentWidth = Number.isFinite(rawWidth) && rawWidth > 0
        ? (style.boxSizing === 'border-box' ? Math.max(0, rawWidth - padX - borderX) : rawWidth)
        : (node.clientWidth > 0 ? Math.max(0, node.clientWidth - padX) : node.getBoundingClientRect().width);
      const shown = expected ? trace.text : (node.matches?.('input,textarea') ? (node.getAttribute('placeholder') ?? '') : node.textContent);
      if (expected) {
        const axes = info?.expectedAxes ?? {};
        const entries = Object.entries(axes);
        if (!entries.length) throw new Error('缺少预期轴，无法排版对照样本');
        clone.style.fontFamily = resources.map((row) => row.alias).filter(Boolean).join(',') + ',sans-serif';
        if (Number.isFinite(Number(info.fontSize)) && Number(info.fontSize) > 0) clone.style.fontSize = Number(info.fontSize) + 'px';
        if (Number.isFinite(Number(info.fontWeight))) clone.style.fontWeight = String(info.fontWeight);
        clone.style.fontStyle = info.fontItalic ? 'italic' : 'normal';
        clone.style.fontVariationSettings = entries.map(([tag, value]) => JSON.stringify(tag) + ' ' + Number(value)).join(', ');
        const computedFontSize = Number.parseFloat(style.fontSize) || 0;
        const sourceFontSize = Number(info.fontSize);
        const scale = sourceFontSize > 0 && computedFontSize > 0 ? computedFontSize / sourceFontSize : 1;
        const projected = info.projectedTranslation === true;
        if (projected) {
          // 投影译文对照：字号/行高/字距/布局宽按适配后最终 computed 状态只除一次 scale；
          // normal 保留 normal；whiteSpace/换行/固定内容宽按最终适配状态，不用基础语 autoSingle 强制 pre。
          const projectedMetric = (value) => {
            if (value == null || value === '' || value === 'normal') return 'normal';
            const number = Number.parseFloat(value);
            return Number.isFinite(number) ? (number / scale) + 'px' : 'normal';
          };
          clone.style.letterSpacing = projectedMetric(style.letterSpacing);
          clone.style.lineHeight = projectedMetric(style.lineHeight);
        } else {
          if (Number.isFinite(Number(info.letterSpacing))) clone.style.letterSpacing = Number(info.letterSpacing) + 'px';
          if (Number.isFinite(Number(info.lineHeight)) && Number(info.lineHeight) > 0) clone.style.lineHeight = Number(info.lineHeight) + 'px';
        }
        const autoSingle = !projected && info.autoWidth && info.singleLine && !String(shown).includes('\n');
        if (autoSingle) {
          clone.style.width = 'max-content';
          clone.style.whiteSpace = 'pre';
        } else if (projected) {
          // 字号缩放只换算一次；布局宽先按原元素 box-sizing 扣一次 padding/border，
          // 不使用 transform 后的包围盒宽，也不重复除缩放。
          const width = layoutContentWidth / scale;
          if (!(width > 0)) throw new Error('缺少译文固定框宽度，无法排版对照样本');
          clone.style.width = width + 'px';
          clone.style.whiteSpace = style.whiteSpace;
        } else if (Number.isFinite(Number(info.layoutWidth)) && Number(info.layoutWidth) > 0) {
          clone.style.width = Number(info.layoutWidth) + 'px';
          clone.style.whiteSpace = style.whiteSpace;
        } else {
          throw new Error('缺少固定框宽度，无法排版对照样本');
        }
      } else {
        const autoWidthSingle = !info?.projectedTranslation && info?.autoWidth && info?.singleLine && !String(shown).includes('\n');
        if (autoWidthSingle) {
          clone.style.width = 'max-content';
          clone.style.whiteSpace = 'pre';
        } else {
          clone.style.whiteSpace = style.whiteSpace;
          clone.style.width = (layoutContentWidth > 0 ? layoutContentWidth : 0) + 'px';
        }
      }
      clone.style.color = '#fff';
      clone.style.background = 'transparent';
      clone.style.backgroundImage = 'none';
      clone.style.textShadow = 'none';
      clone.style.filter = 'none';
      clone.style.webkitTextStroke = '0';
      clone.style.webkitTextFillColor = '#fff';
      clone.style.textDecoration = 'none';
      clone.style.textEmphasis = 'none';
      clone.style.outline = '0';
      clone.style.caretColor = 'transparent';
      clone.style.userSelect = 'none';
      clone.style.paintOrder = 'normal';
      clone.style.opacity = '1';
      clone.style.margin = '0';
      clone.style.padding = '0';
      clone.style.border = '0';
      clone.style.boxShadow = 'none';
      clone.style.transform = 'none';
      clone.style.display = 'block';
      clone.style.position = 'static';
      clone.style.minWidth = '0';
      clone.style.maxWidth = 'none';
      clone.style.maxHeight = 'none';
      clone.style.overflow = 'visible';
      clone.textContent = shown;
      const shadow = wrap.attachShadow({ mode: 'open' });
      shadow.appendChild(clone);
      // 采样 host 自身也可能被页面 div::before/::after 这类通用伪元素规则命中：
      // 用唯一 #id 高优先级 !important 规则杀掉 host 的伪元素装饰。
      const guard = document.createElement('style');
      guard.id = wrapperId + '-style';
      guard.textContent = '#' + wrapperId + '::before,#' + wrapperId + '::after'
        + '{content:none!important;display:none!important;visibility:hidden!important;background:none!important;border:0!important;}';
      document.documentElement.appendChild(guard);
      document.documentElement.appendChild(wrap);
      const previousFocus = document.activeElement;
      if (typeof wrap.showPopover === 'function') wrap.showPopover();
      else wrap.removeAttribute('popover');
      if (previousFocus && previousFocus !== document.activeElement && typeof previousFocus.focus === 'function') {
        previousFocus.focus({ preventScroll: true });
      }
      // 先按 clone 原始尺寸测量（不改变 clone 宽/行高），再把 host 的 border-box 外框
      // 向上取整为整数，并确保 content-box 不小于 clone，黑色 padding 覆盖整张截图。
      const beforeWrap = wrap.getBoundingClientRect();
      const cloneBox = clone.getBoundingClientRect();
      const pad = 16;
      const outerWidth = Math.ceil(cloneBox.width) + pad * 2;
      const outerHeight = Math.ceil(cloneBox.height) + pad * 2;
      wrap.style.setProperty('box-sizing', 'border-box', 'important');
      wrap.style.setProperty('width', outerWidth + 'px', 'important');
      wrap.style.setProperty('height', outerHeight + 'px', 'important');
      const afterWrap = wrap.getBoundingClientRect();
      const cloneAfter = clone.getBoundingClientRect();
      if (Math.abs(cloneAfter.width - cloneBox.width) > 0.01 || Math.abs(cloneAfter.height - cloneBox.height) > 0.01) {
        throw new Error('测量隔离改变 clone 尺寸：' + JSON.stringify({ before: cloneBox, after: cloneAfter }));
      }
      if (!(afterWrap.width > 0 && afterWrap.height > 0 && Math.abs(afterWrap.width - Math.round(afterWrap.width)) <= 0.01
        && Math.abs(afterWrap.height - Math.round(afterWrap.height)) <= 0.01)) {
        throw new Error('测量隔离外框未取整：' + JSON.stringify({ before: beforeWrap, after: afterWrap }));
      }
      const range = document.createRange();
      range.selectNodeContents(clone);
      const linesFrom = (target) => {
        const rects = [...target.getClientRects()].filter((rect) => rect.width > 0 && rect.height > 0)
          .map((rect) => ({ left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom }))
          .sort((a, b) => a.top - b.top || a.left - b.left);
        const grouped = [];
        for (const rect of rects) {
          const line = grouped.find((row) => Math.abs(row.top - rect.top) <= Math.max(2, (rect.bottom - rect.top) * 0.35));
          if (line) {
            line.left = Math.min(line.left, rect.left);
            line.right = Math.max(line.right, rect.right);
            line.top = Math.min(line.top, rect.top);
            line.bottom = Math.max(line.bottom, rect.bottom);
          } else grouped.push({ ...rect });
        }
        return grouped.map((line) => ({ width: line.right - line.left, left: line.left, top: line.top }));
      };
      const lines = linesFrom(range);
      const computedFontSize = Number.parseFloat(getComputedStyle(clone).fontSize) || 0;
      return { ok: true, lines, computedFontSize };
    }, { wrapperId, trace, expected });
    if (!setup?.ok) throw new Error('可变字体墨迹克隆失败：' + trace.domId);
    const png = await page.locator('#' + wrapperId).screenshot({ scale: 'css', animations: 'allow' });
    const ink = inkBoundsFromPng(png);
    if (!ink) throw new Error('可变字体活文字没有可测墨迹：' + trace.domId);
    return { ink, lines: setup.lines, lineWidths: setup.lines.map((line) => line.width), lineCount: setup.lines.length, computedFontSize: setup.computedFontSize };
  } finally {
    await page.evaluate((id) => {
      document.getElementById(id)?.remove();
      document.getElementById(id + '-style')?.remove();
    }, wrapperId).catch(() => {});
  }
}

async function verifyVariableLiveTextInner(page, session, root, screen, meta, inScope) {
  const traces = meta.nodes.filter((row) => row.end === screen.end && inScope(row)
    && row.fontInstance && row.untranslated !== true && row.text?.trim() && !row.asset && !['bg', 'kv'].includes(row.role));
  const evidence = new Map();
  if (!traces.length) return evidence;
  const normNl = (value) => String(value ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  await page.evaluate(() => document.fonts.ready);
  for (const trace of traces) {
    const info = trace.fontInstance;
    const selector = idSelector(trace.domId);
    const { nodeId } = await session.send('DOM.querySelector', { nodeId: root.nodeId, selector });
    if (!nodeId) throw fontInstanceFatal('多轴活文字目标缺失：' + trace.domId);
    const facts = await page.locator(selector).evaluate((node) => {
      const style = getComputedStyle(node);
      const range = document.createRange();
      range.selectNodeContents(node);
      const rangeBox = range.getBoundingClientRect();
      const rects = [...range.getClientRects()].filter((rect) => rect.width > 0 && rect.height > 0)
        .map((rect) => ({ left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom }))
        .sort((a, b) => a.top - b.top || a.left - b.left);
      const grouped = [];
      for (const rect of rects) {
        const line = grouped.find((row) => Math.abs(row.top - rect.top) <= Math.max(2, (rect.bottom - rect.top) * 0.35));
        if (line) {
          line.left = Math.min(line.left, rect.left);
          line.right = Math.max(line.right, rect.right);
          line.top = Math.min(line.top, rect.top);
          line.bottom = Math.max(line.bottom, rect.bottom);
        } else grouped.push({ ...rect });
      }
      const shown = node.matches?.('input,textarea') ? (node.getAttribute('placeholder') ?? '') : node.textContent;
      return {
        text: shown,
        visible: node.checkVisibility({ visibilityProperty: true }),
        fontFamily: style.fontFamily,
        fontWeight: style.fontWeight,
        variation: style.fontVariationSettings,
        fontSize: Number.parseFloat(style.fontSize) || 0,
        letterSpacing: style.letterSpacing,
        lineHeight: style.lineHeight,
        whiteSpace: style.whiteSpace,
        rangeWidth: rangeBox.width,
        lines: grouped.map((line) => ({ width: line.right - line.left, left: line.left, top: line.top })),
      };
    });
    if (!facts.visible) continue;
    const expectedText = trace.text.trim();
    if (normNl(facts.text.trim()) !== normNl(expectedText)) {
      throw fontInstanceFatal('多轴活文字内容与本语 trace 不一致：' + trace.domId, { expected: expectedText, actual: facts.text });
    }
    const actualAxes = parseVariationSettings(facts.variation);
    if (!sameVariationAxes(info.expectedAxes, actualAxes)) {
      throw fontInstanceFatal('多轴活文字 computed 轴与预期不一致：' + trace.domId,
        { expected: info.expectedAxes, actualAxes, computed: facts.variation });
    }
    const firstFamily = facts.fontFamily.split(',')[0].replace(/["']/g, '').trim();
    if (firstFamily !== info.firstAlias) {
      throw fontInstanceFatal('多轴活文字未使用第一资源别名：' + trace.domId,
        { expected: info.firstAlias, actual: firstFamily });
    }
    const loadedAlias = await page.locator(selector).evaluate((node, alias) => {
      const style = getComputedStyle(node);
      return [...document.fonts].some((face) => {
        const [min, max = min] = face.weight.split(' ').map(Number);
        const family = face.family.replace(/["']/g, '').trim();
        return family === alias && face.status === 'loaded' && Number(style.fontWeight) >= min && Number(style.fontWeight) <= max;
      });
    }, info.firstAlias);
    if (!loadedAlias) throw fontInstanceFatal('多轴活文字第一资源未加载：' + trace.domId + ' / ' + info.firstAlias);
    // 声明资源栈与覆盖依据必须完整，缺依据 fail closed。
    const resources = Array.isArray(info.resources) ? info.resources : [];
    if (!resources.length) throw fontInstanceFatal('多轴活文字缺已声明资源栈依据：' + trace.domId);
    for (const resource of resources) {
      if (typeof resource.alias !== 'string' || !Array.isArray(resource.coveredChars) || !Array.isArray(resource.postscriptAliases)) {
        throw fontInstanceFatal('多轴活文字资源缺别名或补字覆盖依据：' + trace.domId, resource);
      }
      if (resource.familyAliases !== undefined
        && (!Array.isArray(resource.familyAliases) || !resource.familyAliases.length
          || !resource.familyAliases.every((item) => typeof item === 'string' && item.trim()))) {
        throw fontInstanceFatal('多轴活文字资源缺别名或补字覆盖依据：' + trace.domId, resource);
      }
    }
    const textChars = [...new Set([...String(trace.text)].filter((ch) => ![10, 13, 32].includes(ch.codePointAt(0))))];
    const declaredCoverage = new Set(resources.flatMap((resource) => resource.coveredChars));
    if (!textChars.every((ch) => declaredCoverage.has(ch))) {
      throw fontInstanceFatal('已声明资源栈不覆盖活文字全部字符：' + trace.domId, { textChars, declared: [...declaredCoverage] });
    }
    const { fonts } = await session.send('CSS.getPlatformFontsForNode', { nodeId });
    if (!Array.isArray(fonts) || !fonts.length) {
      throw fontInstanceFatal('多轴活文字 CDP 未报告实际字体：' + trace.domId);
    }
    const matched = [];
    for (const font of fonts) {
      if (!font.isCustomFont) {
        throw fontInstanceFatal('多轴活文字发生系统字体回退：' + trace.domId, font);
      }
      if (!(Number(font.glyphCount) > 0)) {
        throw fontInstanceFatal('多轴活文字实际字体没有字形：' + trace.domId, font);
      }
      const index = resources.findIndex((resource) => matchesPlatformFontResource(resource, font));
      if (index < 0) {
        throw fontInstanceFatal('多轴活文字字体身份不匹配（同族不同 PS 或非声明自定义回退）：' + trace.domId,
          { declared: resources.map((row) => ({ alias: row.alias, family: row.family, familyAliases: row.familyAliases, postscriptAliases: row.postscriptAliases })), actual: font });
      }
      matched.push({ index, resource: resources[index], font });
    }
    const primary = resources[0];
    const primaryChars = new Set(primary.coveredChars);
    const primaryUsed = matched.some((row) => row.index === 0);
    const fallbackUsed = matched.filter((row) => row.index > 0);
    if (primaryChars.size > 0 && !primaryUsed) {
      throw fontInstanceFatal('多轴活文字主资源缺失（角色被错误替换）：' + trace.domId,
        { primary: primary.alias, matched: matched.map((row) => row.resource.alias) });
    }
    if (textChars.every((ch) => primaryChars.has(ch)) && fallbackUsed.length) {
      throw fontInstanceFatal('多轴活文字在主资源可覆盖时整段被补字资源替换：' + trace.domId,
        { primary: primary.alias, fallback: fallbackUsed.map((row) => row.resource.alias) });
    }
    for (const row of fallbackUsed) {
      const beyondPrimary = row.resource.coveredChars.some((ch) => !primaryChars.has(ch));
      if (!beyondPrimary) {
        throw fontInstanceFatal('多轴活文字使用了未承担补字的声明回退资源：' + trace.domId,
          { fallback: row.resource.alias, primary: primary.alias });
      }
    }
    const actualSample = await measureTextSample(page, selector, trace, { expected: false });
    const expectedSample = await measureTextSample(page, selector, trace, { expected: true });
    const sourceFontSize = Number(info.fontSize);
    const computedFontSize = Number(facts.fontSize);
    if (!(sourceFontSize > 0) || !(computedFontSize > 0)) {
      throw fontInstanceFatal('多轴活文字缺源字号或计算字号依据：' + trace.domId, { sourceFontSize, computedFontSize });
    }
    const scale = computedFontSize / sourceFontSize;
    const normalized = { w: actualSample.ink.w / scale, h: actualSample.ink.h / scale };
    const normalizeWidths = (widths) => widths.map((width) => width / scale);
    const actualDomLines = facts.lines.map((line) => line.width / scale);
    const actualCloneLines = normalizeWidths(actualSample.lineWidths);
    const expectedLines = expectedSample.lineWidths;
    const measure = {
      expectedAxes: info.expectedAxes,
      computedVariation: facts.variation,
      actualAxes,
      firstAlias: info.firstAlias,
      loadedAlias,
      resources: resources.map((row) => ({ alias: row.alias, family: row.family, postscript: row.postscript, coveredChars: row.coveredChars })),
      platformFonts: fonts,
      matchedResources: matched.map((row) => ({ alias: row.resource.alias, glyphCount: row.font.glyphCount, postscriptName: row.font.postScriptName })),
      postscript: info.postscript,
      family: info.family,
      sourceFontSize,
      computedFontSize,
      rangeWidth: facts.rangeWidth,
      normalizedRangeWidth: facts.rangeWidth / scale,
      domLineCount: facts.lines.length,
      domLineWidths: actualDomLines,
      cloneLineCount: actualSample.lineCount,
      cloneLineWidths: actualCloneLines,
      expectedLineCount: expectedSample.lineCount,
      expectedLineWidths: expectedLines,
      ink: actualSample.ink,
      normalizedInk: normalized,
      expectedInk: expectedSample.ink,
      renderBox: info.renderBox ?? null,
      layoutWidth: info.layoutWidth ?? null,
      autoResize: info.autoResize ?? null,
      autoWidth: info.autoWidth === true,
      singleLine: info.singleLine === true,
      noRotation: info.noRotation === true,
      noEffects: info.noEffects === true,
      source: info.source ?? null,
    };
    const directComparable = !info.expectedSampleOnly && !info.projectedTranslation
      && info.noRotation && info.noEffects && info.singleLine;
    if (directComparable) {
      if (!Number.isFinite(info.renderBox?.w) || !Number.isFinite(info.renderBox?.h)
        || !(info.renderBox.w > 0) || !(info.renderBox.h > 0)) {
        throw fontInstanceFatal('多轴活文字缺可直接比较的源 renderBox 依据：' + trace.domId, measure);
      }
      const tolW = Math.max(2, info.renderBox.w * 0.05);
      const tolH = Math.max(2, info.renderBox.h * 0.05);
      if (Math.abs(normalized.w - info.renderBox.w) > tolW || Math.abs(normalized.h - info.renderBox.h) > tolH) {
        throw fontInstanceFatal('多轴活文字墨迹宽高与源 renderBox 偏差超限：' + trace.domId, measure);
      }
    }
    if (info.autoWidth && info.singleLine && !info.expectedSampleOnly && !info.projectedTranslation) {
      if (!Number.isFinite(info.layoutWidth) || !(info.layoutWidth > 0)) {
        throw fontInstanceFatal('多轴活文字缺源排版宽度依据：' + trace.domId, measure);
      }
      const normalizedRange = facts.rangeWidth / scale;
      const tol = Math.max(2, info.layoutWidth * 0.03);
      if (Math.abs(normalizedRange - info.layoutWidth) > tol) {
        throw fontInstanceFatal('多轴活文字 Range 排版宽度与源宽度偏差超限：' + trace.domId, measure);
      }
    }
    // 期望样本（按 trace 预期字体/字号/轴独立排版）对比实际克隆墨迹、行数、逐行宽度：
    // 覆盖多行/固定框/旋转/效果等不能直接信源 renderBox 的场景，也统一校验真实墨迹。
    const inkTolW = Math.max(2, expectedSample.ink.w * 0.05);
    const inkTolH = Math.max(2, expectedSample.ink.h * 0.05);
    if (Math.abs(normalized.w - expectedSample.ink.w) > inkTolW || Math.abs(normalized.h - expectedSample.ink.h) > inkTolH) {
      throw fontInstanceFatal('多轴活文字相对预期样本墨迹宽高偏差超限：' + trace.domId, measure);
    }
    if (actualSample.lineCount !== expectedSample.lineCount) {
      throw fontInstanceFatal('多轴活文字行数与预期样本不一致：' + trace.domId, measure);
    }
    for (let i = 0; i < expectedLines.length; i += 1) {
      const expectedWidth = expectedLines[i];
      const actualWidth = actualCloneLines[i];
      const tol = Math.max(2, expectedWidth * 0.03);
      if (!Number.isFinite(actualWidth) || Math.abs(actualWidth - expectedWidth) > tol) {
        throw fontInstanceFatal('多轴活文字逐行宽度与预期样本偏差超限：' + trace.domId, measure);
      }
    }
    evidence.set(trace.domId, measure);
  }
  return evidence;
}

async function verifyVariableLiveText(page, session, root, screen, meta, inScope) {
  try {
    return await verifyVariableLiveTextInner(page, session, root, screen, meta, inScope);
  } catch (error) {
    if (error?.fontInstanceFatal) throw error;
    const fatal = fontInstanceFatal('可变实例验证异常：' + String(error?.message ?? error), { cause: String(error?.stack ?? error) });
    throw fatal;
  }
}

export async function liveTextProof(page, context, screen, meta) {
  // 参考图由 Figma 渲染，文字全部栅格化为轮廓；浏览器里文字是 live 排版。
  // 两者字形光栅不可逐像素一致，所以凡屏内 live 文本节点（不落关键局部区域的除外）
  // 都要提供设计几何锚定的遮罩，否则文字区永远假红（issue #231-4）。
  // 遮罩只在使用时被认可：文字内容与 trace 一致、字体已加载、无溢出、字形墨迹
  // 不越出设计框派生的遮罩矩形；不满足即抛错不放行。
  // screen.overlayNodeId 存在时按弹窗内部取 live 文本（issue #251：弹窗节点 module=null，
  // 归属按祖先链而不是 module 判定）；否则按屏 module 归属，口径不变。
  const inScope = screen.overlayNodeId
    ? (row) => (row.ancestors ?? []).includes(screen.overlayNodeId)
    : (row) => row.module === screen.nodeId;
  const traces = meta.nodes.filter((row) => row.end === screen.end && inScope(row)
    && row.domId?.startsWith('copy-') && !String(row.domId).includes('-dropmenu-') && row.text?.trim() && !row.asset && !['bg', 'kv'].includes(row.role));
  const variableTraces = meta.nodes.filter((row) => row.end === screen.end && inScope(row)
    && row.fontInstance && row.untranslated !== true && row.text?.trim() && !row.asset && !['bg', 'kv'].includes(row.role));
  if (!traces.length && !screen.textMasks?.length && !variableTraces.length) return [];
  const declared = new Map((screen.textMasks ?? []).map((row) => [row.domId, row]));
  const targets = [...new Set([...traces.map((row) => row.domId), ...declared.keys()])];
  if (!targets.length && !variableTraces.length) return [];
  const session = await context.newCDPSession(page);
  try {
    await session.send('DOM.enable');
    await session.send('CSS.enable');
    const { root } = await session.send('DOM.getDocument');
    const variableEvidence = await verifyVariableLiveText(page, session, root, screen, meta, inScope);
    // 第一遍：测量全部目标。字体回落按「同一段文字用了非自定义平台字体」判定。
    const normNl = (value) => String(value ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const entries = [];
    for (const target of targets) {
      const declaredMask = declared.get(target);
      const mask = declaredMask ?? { domId: target, rect: null };
      if (!declaredMask && !traces.some((row) => row.domId === target)) continue;
      const trace = meta.nodes.find((row) => row.domId === mask.domId && row.end === screen.end && inScope(row));
      if (!trace?.text?.trim() || trace.asset || ['bg','kv'].includes(trace.role)) throw new Error('遮罩对象不是选定屏的 live 文本');
      const selector = idSelector(mask.domId);
      const { nodeId } = await session.send('DOM.querySelector', { nodeId: root.nodeId, selector });
      if (!nodeId) continue; // 节点不在本屏 DOM（例如在弹层里），本屏截图不会出现，无需遮罩
      const { fonts } = await session.send('CSS.getPlatformFontsForNode', { nodeId });
      const measured = await page.locator(selector).evaluate((node) => {
        const range = document.createRange();
        range.selectNodeContents(node);
        const ink = range.getBoundingClientRect();
        const box = node.getBoundingClientRect();
        const style = getComputedStyle(node);
        const copy = style.fontFamily.split(',')[0].replace(/["']/g, '').trim();
        const loaded = [...document.fonts].some((face) => {
          const [min, max = min] = face.weight.split(' ').map(Number);
          return face.family === copy && face.status === 'loaded' && Number(style.fontWeight) >= min && Number(style.fontWeight) <= max;
        });
        const shown = node.matches?.('input,textarea') ? (node.getAttribute('placeholder') ?? '') : node.textContent;
        return { text: shown.trim(), visible: node.checkVisibility(), overflow: node.scrollWidth > node.clientWidth + 1,
          font: copy, weight: style.fontWeight, loaded, input: node.matches?.('input,textarea') === true,
          fontSize: Number.parseFloat(style.fontSize) || 0,
          lineHeight: Number.parseFloat(style.lineHeight) || (Number.parseFloat(style.fontSize) || 0),
          untranslated: node.hasAttribute?.('data-untranslated') === true,
          ink: [ink.x, ink.y, ink.right, ink.bottom], box: [box.x, box.y, box.right, box.bottom] };
      });
      if (!measured.visible) continue; // 隐藏的 live 文本（折叠面板内）不出现在截图，无需遮罩
      const textOk = normNl(measured.text) === normNl(trace.text.trim());
      // 未翻译占位（data-untranslated，E 明示的翻译缺口）按元素盒遮罩即可：字形比对
      // 对占位符没有设计意义，缺口本身由 E 的 missingTranslations 清单收口，不得在此炸核验。
      const fontOk = measured.loaded && fonts.length > 0 && fonts.every((font) => font.isCustomFont);
      const fontInstance = variableEvidence.get(mask.domId);
      entries.push({ mask, trace, measured: fontInstance ? { ...measured, fontInstance } : measured, fonts, textOk, fontOk });
    }
    // issue #251：外语分流弹窗的文字在基础语言页必然回落系统字体（基础页按设计
    // 只打包基础语言字体）。此时整层文字的墨迹测量都没有设计意义——一部分回落
    // 一部分不回落的混合态更无法逐枚判定，所以同层统一按元素盒遮罩（元素盒是
    // 设计锁定的 CSS 盒，不随排版漂移），非文字区照常逐像素复比，字形核验留待
    // E/F 对应语言页补验。回落证据写进遮罩行（deferred:'font-deferred'）。
    // C3 基础语弹层保留旧 font-deferred；E 目标语言投影（meta.localeProjection）禁止 font-deferred。
    const overlayDeferred = Boolean(screen.overlayNodeId) && meta?.localeProjection !== true
      && entries.some((entry) => (entry.textOk || (entry.measured.untranslated && entry.trace.untranslated === true))
        && !entry.measured.input && !entry.fontOk);
    const result = [];
    for (const { mask, trace, measured, fonts, textOk, fontOk } of entries) {
      const box = measured.box;
      // 元素盒贴视口左缘（x=0，如横屏全宽输入框）时 floor(x)-1 = -1 会产出非法遮罩矩形，
      // compareOnePage 校验 rect[0] >= 0 直接拒。遮罩语义是覆盖元素盒，出血只允许向内裁：
      // 左/上贴边的边不扩（0 起），右/下出血照算。
      const maskX = Math.max(0, Math.floor(box[0]) - 1);
      const maskY = Math.max(0, Math.floor(box[1]) - 1);
      const boxRect = [maskX, maskY,
        Math.ceil(box[2]) + 1 - maskX, Math.ceil(box[3]) + 1 - maskY];
      // 元素盒设计锁定遮罩适用两类（见上注释）：input 原生 placeholder，与弹窗
      // 字体回落整体缓验。两者都要求同版文字正确、无溢出——溢出意味着排版已经
      // 突破设计框，那是真错，不能遮。
      const deferredInput = measured.input === true;
      // 缺译占位必须 trace.untranslated===true 与真实 data-untranslated 同时成立；
      // 正常译文不能借 DOM 标记绕过字体/排版检查。占位文本仍须与 trace 一致。
      const deferredUntranslated = trace.untranslated === true && measured.untranslated === true;
      const deferredFont = !deferredInput && !deferredUntranslated && overlayDeferred;
      if (deferredInput || deferredFont || deferredUntranslated) {
        if (!textOk || measured.overflow) {
          throw new Error('同版文字或溢出未通过，不遮罩：' + mask.domId);
        }
        const kind = deferredInput ? 'input-placeholder' : deferredUntranslated ? 'untranslated-placeholder' : 'font-deferred';
        result.push({ domId: mask.domId, rect: boxRect, deferred: kind, measured: { ...measured, rect: boxRect }, fonts });
        continue;
      }
      // 遮罩矩形取字形墨迹盒（range）向外扩 1px 光栅出血，而不是元素盒：居中文本的
      // 元素盒常远宽于文字，按元素盒遮会把整片背景图艺术抹掉（例如满宽按钮标题），
      // 既超过 mask 面积上限也丢失可验证面。墨迹盒由浏览器实测，但合法性由内容一致、
      // 字体已加载、无溢出、且墨迹不越出元素盒 4px（防字号/折行错位退缩墨迹）共同锚定。
      const ink = measured.ink;
      const inkX = Math.max(0, Math.floor(ink[0]) - 1);
      const inkY = Math.max(0, Math.floor(ink[1]) - 1);
      const rect = [inkX, inkY, Math.ceil(ink[2]) + 1 - inkX, Math.ceil(ink[3]) + 1 - inkY];
      const inkArea = (ink[2] - ink[0]) * (ink[3] - ink[1]);
      const inkOutside = isTextInkOutside(ink, box, measured);
      if (measured.overflow || !measured.loaded || !textOk
        || !fonts.length || fonts.some((font) => !font.isCustomFont) || inkOutside || !(inkArea > 0)) {
            throw new Error('同版文字、真实字体或设计几何未通过，不遮罩：' + mask.domId + '，实测墨迹 ' + JSON.stringify(ink));
      }
      if (mask.rect && JSON.stringify(rect) !== JSON.stringify(mask.rect)) {
        throw new Error('声明遮罩与实测元素盒不符，不遮罩：' + mask.domId + '，实测 ' + JSON.stringify(rect));
      }
      result.push({ domId: mask.domId, rect, measured: { ...measured, rect }, fonts });
    }
    return result;
  } finally { await session.detach(); }
}

export async function hitTarget(page, selector, { d10Link = false } = {}) {
  return page.locator(selector).evaluate((node, allowLinkProbe) => {
    const box = node.getBoundingClientRect();
    const left = Math.max(box.left, 0), right = Math.min(box.right, innerWidth);
    const top = Math.max(box.top, 0), bottom = Math.min(box.bottom, innerHeight);
    const x = (left + right) / 2, y = (top + bottom) / 2;
    const hit = document.elementFromPoint(x, y);
    const center = { x, y, hit: hit?.id || hit?.tagName || null, ok: node.contains(hit) && !node.closest('[inert],[hidden]') };
    if (!allowLinkProbe) return center;

    const available = (el) => !el.closest('[inert],[hidden],[aria-hidden="true"],[disabled],:disabled,[aria-disabled="true"]')
      && el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
    if (left >= right || top >= bottom || !available(node)) return { ...center, ok: false };
    if (center.ok) return center;
    const control = hit?.closest('button,a[href],[role="button"],[data-action]');
    if (!control || control.contains(node) || !available(control) || !available(hit)
      || (!control.matches('button,a[href],[role="button"]') && !window.OnePageConfig?.actions?.[control.id]?.type)
      || ['[data-screen]', '[data-carousel-item]', '[role="tabpanel"]'].some((scope) => control.closest(scope) !== node.closest(scope))) {
      return center;
    }
    for (const [fx, fy] of [[.25,.5], [.75,.5], [.5,.25], [.5,.75], [.25,.25], [.75,.25], [.25,.75], [.75,.75]]) {
      const px = left + (right - left) * fx, py = top + (bottom - top) * fy;
      const candidate = document.elementFromPoint(px, py);
      if (node.contains(candidate)) return { x: px, y: py, hit: candidate.id || candidate.tagName, ok: true };
    }
    return center;
  }, d10Link);
}

const screenSelector = (end) => '[data-device="' + end + '"] [data-screen]';
const idSelector = (id) => '#' + id;

async function showScreen(page, end, id) {
  auditLog('show-enter:' + end + ':' + id);
  await page.locator('body').evaluate((body) => { document.activeElement?.blur(); body.focus(); });
  await page.keyboard.press('Home');
  auditLog('show-home:' + end + ':' + id);
  const screens = await page.locator(screenSelector(end)).evaluateAll((nodes) => nodes.map((node) => node.id));
  const order = screens.indexOf(id);
  if (order < 0) throw new Error('找不到外置追溯指定的屏：' + id);
  for (let index = 0; index < order; index++) {
    await readyForCapture(page, idSelector(screens[index]));
    await page.keyboard.press('PageDown');
  }
  auditLog('show-scanning:' + end + ':' + id);
  await readyForCapture(page, idSelector(id));
  auditLog('show-ready:' + end + ':' + id);
}

async function enterScreenState(page, { end, domId, selectedTabs, activation }) {
  await showScreen(page, end, domId);
  const section = page.locator(idSelector(domId));
  for (const id of selectedTabs) {
    const tab = section.locator(idSelector(id));
    if (await tab.count() !== 1) throw Error('所需 TAB 不在目标屏');
    if (id !== activation?.trigger && await tab.getAttribute('aria-selected') === 'true') continue;
    const hit = await hitTarget(page, idSelector(id));
    if (!hit.ok) throw Error('无法命中目标屏所需 TAB');
    await page.mouse.click(hit.x, hit.y);
    if (await tab.getAttribute('aria-selected') !== 'true') throw Error('目标屏所需 TAB 未激活');
  }
  if (activation) await page.waitForFunction(({ trigger, panel }) => document.getElementById(trigger)?.getAttribute('aria-selected') === 'true'
    && !document.getElementById(panel)?.closest('[hidden],[inert]'), activation);
  const ready = await readyForCapture(page, idSelector(domId));
  const actual = await section.locator('[role=tab][aria-selected=true]').evaluateAll((nodes) => nodes.map((node) => node.id).sort());
  if (JSON.stringify(actual) !== JSON.stringify([...selectedTabs].sort())) throw Error('实际选中的 TAB 与绑定状态不符');
  return ready;
}

const enterPagingState = (page, { screen, selectedTabs }) => enterScreenState(page, { ...screen, selectedTabs });

export async function contentChecks(page, meta, end, bindings = {}, options = {}) {
  return page.evaluate(({ nodes, end, listIds, extraNodes }) => {
    const indexOf = (root) => {
      const index = new Map();
      for (const node of root.querySelectorAll('[id]')) {
        if (!index.has(node.id)) index.set(node.id, []);
        index.get(node.id).push(node);
      }
      return index;
    };
    const index = indexOf(document);
    const listsWithoutBlueprint = listIds.flatMap((id) => (index.get(id) ?? []).filter((node) =>
      node.querySelectorAll(':scope > template[data-item-template]').length !== 1));
    const containers = [{ root: document, anchor: null }];
    const templates = [];
    for (const { root, anchor } of containers) {
      for (const template of root.querySelectorAll('template')) {
        const source = template.nextElementSibling;
        const blueprint = template.content.firstElementChild;
        const pairing = template.hasAttribute('data-item-template') && Boolean(blueprint?.id)
          && template.content.childElementCount === 1 && source?.id === blueprint.id;
        const sourceIds = source ? indexOf(source) : new Map();
        if (source?.id) sourceIds.set(source.id, [source, ...(sourceIds.get(source.id) ?? [])]);
        templates.push({ lookup: indexOf(template.content), source, sourceIds, pairing, declared: template.hasAttribute('data-item-template'), anchor: anchor ?? template });
        containers.push({ root: template.content, anchor: anchor ?? template });
      }
    }
    // HTML 解析会把源码里的 \r\n 归一化成 \n，而 trace 文本原样来自 Figma（\r\n 保留），
    // 直接全等比较会对合法多行文本误报 text:false（issue #231 D02）。两侧都归一化再比。
    const normNl = (value) => String(value ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const copies = (row, node) => {
      const leaf = node?.querySelector('.copy-text,[data-slogan-ink]') ?? node;
      const shown = leaf?.matches?.('input,textarea') ? (leaf.getAttribute('placeholder') ?? '') : leaf?.textContent;
      // 按字体面 export:"image" 导出的文字：节点里没有网页文字，按图片素材认——
      // 带原文 alt 的切图在节点里就算文字对应（字体与排版由 D04/D05 以外的方式核验）。
      const imageText = row.text != null && [...(node?.querySelectorAll('img[alt]') ?? [])]
        .some((image) => normNl(image.getAttribute('alt')).trim() === normNl(row.text).trim());
      return row.text == null || normNl(shown).trim() === normNl(row.text).trim()
        || [...(leaf?.childNodes ?? [])].some((child) => child.nodeType === Node.TEXT_NODE && normNl(child.textContent).trim() === normNl(row.text).trim())
        || imageText;
    };
    const art = (row, node) => {
      if (!row.asset) return true;
      const owns = (child) => child.matches?.('img') && (child.getAttribute('data-src') === row.asset || child.getAttribute('src') === row.asset);
      if ([...(node?.children ?? [])].some(owns)) return true;
      if (node?.hasAttribute('data-foreground-group') && [...node.querySelectorAll('[data-foreground] > img')].some(owns)) return true;
      // issue #240：btn/ 组件集变体宿主不柛格化底图，外观由变体面 SVG 原语画出。
      // 宿主有 data-state 且至少一个可见变体面含 SVG 画出内容，即视为「有图」。
      if (node?.hasAttribute?.('data-state')) {
        const faces = [...node.querySelectorAll('[data-variant-value]')];
        if (faces.some((face) => face.querySelector('svg.vector-art,svg.rect-art'))) return true;
      }
      return false;
    };
    const identityLinear = () => ({ a: 1, b: 0, c: 0, d: 1 });
    const multiplyLinear = (left, right) => ({
      a: left.a * right.a + left.c * right.b,
      b: left.b * right.a + left.d * right.b,
      c: left.a * right.c + left.c * right.d,
      d: left.b * right.c + left.d * right.d,
    });
    const measureLinear = (node) => {
      const win = node.ownerDocument.defaultView;
      let total = identityLinear();
      for (let current = node; current && current.nodeType === 1; current = current.parentElement) {
        const transform = win.getComputedStyle(current).transform;
        if (!transform || transform === 'none') continue;
        try {
          const matrix = new win.DOMMatrixReadOnly(transform);
          const own = { a: matrix.a, b: matrix.b, c: matrix.c, d: matrix.d };
          if ([own.a, own.b, own.c, own.d].every(Number.isFinite)) total = multiplyLinear(own, total);
        } catch {}
      }
      return total;
    };
    const measureGeometry = (node) => {
      if (!node || typeof node.getBoundingClientRect !== 'function') return null;
      const win = node.ownerDocument.defaultView;
      const originalAttrs = new Map();
      const originalStyles = new Map();
      const touched = [];
      const rememberNode = (element) => {
        if (!touched.includes(element)) touched.push(element);
      };
      const rememberAttr = (element, name) => {
        if (!originalAttrs.has(element)) originalAttrs.set(element, new Map());
        const attrs = originalAttrs.get(element);
        if (!attrs.has(name)) attrs.set(name, element.getAttribute(name));
        rememberNode(element);
      };
      const rememberStyle = (element) => {
        if (!originalStyles.has(element)) originalStyles.set(element, element.getAttribute('style'));
        rememberNode(element);
      };
      const setAttr = (element, name, value) => {
        rememberAttr(element, name);
        if (value === null) element.removeAttribute(name);
        else element.setAttribute(name, value);
      };
      const chain = [];
      for (let current = node; current && current.nodeType === 1; current = current.parentElement) chain.push(current);
      chain.reverse();
      try {
        // 隐藏状态面按真实 setVariant 语义隔离：暂时只显示目标 face，同级其他 face 隐藏；
        // 嵌套状态面逐层处理；touch 到的属性/style/data-state 全部记录原值，finally 逆序恢复。
        for (const current of chain) {
          const isStateFace = Boolean(current.classList?.contains('variant-face') && current.hasAttribute('data-variant-value'));
          const host = isStateFace ? current.parentElement : null;
          if (isStateFace && host && host.hasAttribute('data-state-host')) {
            const computedFace = win.getComputedStyle(current);
            const faceHidden = current.hasAttribute('hidden') || computedFace.display === 'none';
            if (faceHidden) {
              const faceValue = current.getAttribute('data-variant-value');
              if (faceValue !== null) setAttr(host, 'data-state', faceValue);
              const siblingFaces = [...host.children].filter((child) => child.classList?.contains('variant-face')
                && child.hasAttribute('data-variant-value'));
              for (const sibling of siblingFaces) {
                if (sibling === current) {
                  setAttr(sibling, 'hidden', null);
                  setAttr(sibling, 'inert', null);
                } else {
                  setAttr(sibling, 'hidden', '');
                  setAttr(sibling, 'inert', '');
                }
              }
              continue;
            }
          }
          const computed = win.getComputedStyle(current);
          if (computed.display === 'none' || current.hasAttribute('hidden')) {
            rememberAttr(current, 'hidden');
            if (current.hasAttribute('hidden')) current.removeAttribute('hidden');
            if (win.getComputedStyle(current).display === 'none') {
              rememberStyle(current);
              current.style.display = 'block';
            }
          }
        }
        const style = win.getComputedStyle(node);
        if (style.display === 'contents' || style.display === 'none') return null;
        const rect = node.getBoundingClientRect();
        const computedWidth = Number.parseFloat(style.width);
        const computedHeight = Number.parseFloat(style.height);
        const width = Number.isFinite(computedWidth) && computedWidth > 0 ? computedWidth : (node.offsetWidth || 0);
        const height = Number.isFinite(computedHeight) && computedHeight > 0 ? computedHeight : (node.offsetHeight || 0);
        const linear = measureLinear(node);
        const center = { x: (rect.left + rect.right) / 2, y: (rect.top + rect.bottom) / 2 };
        const section = node.closest('[data-screen]');
        let originNode = null;
        let originKind = null;
        let modalId = null;
        if (section) {
          originNode = section.querySelector(':scope > .screen-content')
            ?? section.querySelector(':scope > .variant-face:not([hidden]) > .screen-content')
            ?? section;
          originKind = 'screen';
        } else {
          const overlayLayout = node.closest('.overlay-layout');
          if (overlayLayout) {
            originNode = overlayLayout;
            originKind = 'modal';
            modalId = (node.closest('[data-overlay]') ?? node.closest('.overlay'))?.id ?? null;
          }
        }
        const originRect = originNode?.getBoundingClientRect();
        const origin = originRect ? { x: originRect.left, y: originRect.top } : { x: 0, y: 0 };
        const corners = [[-width / 2, -height / 2], [width / 2, -height / 2], [width / 2, height / 2], [-width / 2, height / 2]]
          .map(([dx, dy]) => ({
            x: center.x + linear.a * dx + linear.c * dy - origin.x,
            y: center.y + linear.b * dx + linear.d * dy - origin.y,
          }));
        return {
          localSize: { w: width, h: height }, linear, center, corners, screenOrigin: origin,
          viewportRect: { x: rect.x, y: rect.y, w: rect.width, h: rect.height },
          sectionId: section?.id ?? null, originKind, modalId,
          visible: typeof node.checkVisibility === 'function' ? node.checkVisibility({ visibilityProperty: true, opacityProperty: true }) : true,
        };
      } finally {
        for (const element of [...touched].reverse()) {
          if (originalStyles.has(element)) {
            const style = originalStyles.get(element);
            if (style === null) element.removeAttribute('style');
            else element.setAttribute('style', style);
          }
          const attrs = originalAttrs.get(element);
          if (attrs) {
            for (const [name, value] of attrs) {
              if (value === null) element.removeAttribute(name);
              else element.setAttribute(name, value);
            }
          }
        }
      }
    };
    // issue #245：内联形状原语行（shapeArt）不参与常规内容断言（无 asset/text 对象），
    // 由 D08 shape-coverage 专门核验存在性与几何。
    const rows = nodes.filter((row) => row.end === end && !row.shapeArt).map((row) => {
      const found = index.get(row.domId) ?? [];
      const node = found[0];
      const screen = node?.closest('[data-screen]');
      const module = nodes.find((entry) => entry.end === end && entry.role === 'sec' && entry.nodeId === row.module);
      const blueprintScopes = templates.flatMap(({ lookup, source, sourceIds, pairing, declared, anchor }) => {
        const matches = lookup.get(row.domId) ?? [];
        const sourceMatches = sourceIds.get(row.domId)?.length ?? 0;
        if (!matches.length && !(sourceMatches && declared)) return [];
        const valid = pairing && sourceMatches === 1 && anchor.closest('[data-device]')?.dataset.device === end
          && (!module || anchor.closest('[data-screen]')?.id === module.domId)
          && matches.length === 1 && copies(row, matches[0]) && art(row, matches[0]);
        return [{ item: source?.id ?? null, matches: matches.length, valid }];
      });
      for (const list of listsWithoutBlueprint) {
        if (node && list.contains(node)) blueprintScopes.push({ item: list.id, matches: 0, valid: false });
      }
      // 位置量测（D02 坐标断言用）：display:contents/隐藏/零尺寸元素 skip——
      // 流内元素位置由内容度量决定不可预测，服务端只对几何模型可解的行做严格比对。
      const measured = (() => {
        if (!node || typeof node.getBoundingClientRect !== 'function') return null;
        const rect = node.getBoundingClientRect();
        const style = node.ownerDocument.defaultView.getComputedStyle(node);
        return { x: rect.x, y: rect.y, w: rect.width, h: rect.height, position: style.position, display: style.display };
      })();
      return { id: row.domId, matches: found.length, text: copies(row, node), location: !module || screen?.id === module.domId,
        image: art(row, node), device: node?.closest('[data-device]')?.dataset.device === end, blueprintScopes, measured,
        scope: row.scope, nodeId: row.nodeId, role: row.role, module: row.module,
        geometry: measureGeometry(node) };
    });
    const geometryRows = (extraNodes ?? []).filter((row) => row.end === end).map((row) => {
      const found = index.get(row.domId) ?? [];
      return { id: row.domId, matches: found.length, geometryOnly: true, scope: row.scope, nodeId: row.nodeId,
        role: row.role, module: row.module, text: true, image: true, location: true, device: true, blueprintScopes: [],
        measured: null, geometry: measureGeometry(found[0]) };
    });
    return rows.concat(geometryRows);
  }, { nodes: meta.nodes, end, listIds: Object.entries(bindings).filter(([, binding]) => binding.data?.kind === 'list').map(([id]) => id),
    extraNodes: options.extraNodes ?? [] });
}

async function waitForHoverFilter(page) {
  await page.evaluate(async () => {
    // Flush the style change from pointer movement before reading transitions.
    document.documentElement.getBoundingClientRect();
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
      await Promise.allSettled(document.getAnimations()
        .filter(animation => animation.transitionProperty === 'filter')
        .map(animation => animation.finished));
    }
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  });
}

const require = createRequire(import.meta.url);

export async function auditHover(page, selector) {
  const control=page.locator(selector);
  const hit=await hitTarget(page,selector);
  if (!hit.ok) return {ok:false,hit};
  const measure=()=>control.evaluate(node=>{
    const style=getComputedStyle(node);
    return {filter:style.filter,shadow:style.boxShadow,border:style.border,disabled:node.disabled,
      focus:node.matches(':focus-visible') && style.outlineStyle!=='none' && parseFloat(style.outlineWidth)>0};
  });
  await page.mouse.move(-1,-1);
  await waitForHoverFilter(page);
  const geometry=await control.evaluate(node=>{
    const rect=node.getBoundingClientRect();
    const spread=Math.ceil(parseFloat(getComputedStyle(document.documentElement).fontSize)*.12)+2;
    const x=Math.max(0,Math.floor(rect.left)-spread), y=Math.max(0,Math.floor(rect.top)-spread);
    const width=Math.min(innerWidth,Math.ceil(rect.right)+spread)-x;
    const height=Math.min(innerHeight,Math.ceil(rect.bottom)+spread)-y;
    const art=[...node.querySelectorAll('svg,img')].filter(el=>el.checkVisibility({visibilityProperty:true}))
      .map(el=>el.getBoundingClientRect());
    // Only check corners outside the art and its glow. Full-bleed art may occupy all corners.
    const corners=[[rect.left,rect.top],[rect.right-2,rect.top],[rect.left,rect.bottom-2],[rect.right-2,rect.bottom-2]]
      .map(([left,top])=>[Math.ceil(left),Math.ceil(top)])
      .filter(([left,top])=>left>=x && top>=y && left+2<=x+width && top+2<=y+height
        && art.length>0 && art.every(box=>left+2<box.left-spread || left>box.right+spread
          || top+2<box.top-spread || top>box.bottom+spread));
    return {clip:{x,y,width,height},corners};
  });
  const {PNG}=require(resolveModule('pngjs'));
  const frame=async()=>{
    // Crop after rasterization so the clipped capture cannot move the compositor's origin.
    const image=PNG.sync.read(await page.screenshot({scale:'css'}));
    const {x,y,width,height}=geometry.clip;
    const crop=Buffer.alloc(width*height*4);
    for (let row=0;row<height;row++) {
      const source=((y+row)*image.width+x)*4;
      image.data.copy(crop,row*width*4,source,source+width*4);
    }
    return crop;
  };
  const before=await measure(), still=await frame();
  await page.mouse.move(hit.x,hit.y);
  await waitForHoverFilter(page);
  const hovered=await measure(), active=await frame();
  await page.mouse.move(-1,-1);
  await waitForHoverFilter(page);
  const restored=await measure(), after=await frame();
  const totalPixels = (geometry.clip.width * geometry.clip.height) || 1;
  let changed=0;
  const unrestoredSamples=[];
  const cornerSamples=[];
  let cornerChanges=0;
  // 单遍扫描合并三类统计（改动/角落/复原），判定口径不变：
  // · 角落变化的判定样本 cornerVerdictSamples 取全量——角落一共就 16 像素（4 角×2×2），
  //   截断意味着审判漏掉部分角落像素；pixels.cornerVerdict.samples 展示用仍只截前几个。
  // · 复原判定：单像素差 ≤2 色阶一律视为滤镜层光栅相位噪声（与时间无关、等多久都不消失、
  //   但视觉上不可辨），数量不设上限；任何像素差 >2 色阶是真未复原（中间态卡住/漏重画）。
  //   hover 滤镜亮度提升约 ±30 色阶，真实卡住远超 2，不会被放过。
  let rawUnrestored=0, hardUnrestored=0;
  const cornerVerdictSamples=[];
  for (let index=0; index<still.length; index+=4) {
    const beforePx=[still[index],still[index+1],still[index+2]];
    const afterPx=[after[index],after[index+1],after[index+2]];
    const maxDrift=Math.max(Math.abs(beforePx[0]-afterPx[0]),Math.abs(beforePx[1]-afterPx[1]),Math.abs(beforePx[2]-afterPx[2]));
    const restoredBytesEqual = still[index]===after[index] && still[index+1]===after[index+1]
      && still[index+2]===after[index+2] && still[index+3]===after[index+3];
    if (!restoredBytesEqual) {
      rawUnrestored++;
      if (maxDrift>2) hardUnrestored++;
      if (unrestoredSamples.length<8) {
        unrestoredSamples.push({offset:index/4,drift:maxDrift,before:beforePx,after:afterPx});
      }
    }
    const {x,y,width}=geometry.clip, pixel=index/4;
    const px=x+pixel%width, py=y+Math.floor(pixel/width);
    const isCorner=geometry.corners.some(([left,top])=>px>=left && px<left+2 && py>=top && py<top+2);
    if (still[index]!==active[index] || still[index+1]!==active[index+1]
      || still[index+2]!==active[index+2] || still[index+3]!==active[index+3]) {
      changed++;
      if (isCorner) {
        cornerChanges++;
        cornerVerdictSamples.push({
          before:[still[index],still[index+1],still[index+2]],
          hovered:[active[index],active[index+1],active[index+2]],
        });
        if (cornerSamples.length<12) cornerSamples.push({
          before:[still[index],still[index+1],still[index+2]],
          hovered:[active[index],active[index+1],active[index+2]],
        });
      }
    }
  }
  // 复原判据：单像素差 ≤2 色阶一律视为滤镜层光栅相位噪声（与时间无关、等多久都不消失、
  // 但视觉上不可辨），数量不设上限；任何像素差 >2 色阶是真未复原（中间态卡住/漏重画）。
  // hover 滤镜亮度提升约 ±30 色阶，真实卡住远超 2，不会被放过。
  const unrestoredCap=Math.min(64,Math.ceil(totalPixels*0.001));
  const unrestoredOk = hardUnrestored===0;
  const cornerVerdict = cornerGlowVerdict(cornerVerdictSamples, hovered.filter);
  if (!before.disabled) {
    await page.keyboard.press('Tab');
    await control.focus();
  }
  const focused=await measure();
  const pixels={region:geometry.clip,changed,unrestored:rawUnrestored,hardUnrestored,unrestoredCap,cornerChanges,blankCorners:geometry.corners.length,
    cornerVerdict,unrestoredSamples,
    sha256:[still,active,after].map(bytes=>createHash('sha256').update(bytes).digest('hex'))};
  return {before,hovered,restored,focused,pixels,ok:before.shadow===hovered.shadow && before.border===hovered.border
    && before.filter===restored.filter && unrestoredOk && cornerVerdict.ok
    && (before.disabled ? changed===0 && before.filter===hovered.filter
      : changed>0 && hovered.filter!==before.filter && hovered.filter.includes('brightness(1.12)')
        && hovered.filter.includes('drop-shadow(') && focused.focus)};
}

/**
 * 角落变化能否被设计 hover 滤镜的 drop-shadow 光晕解释（issue #251 后续审查收口）。
 * drop-shadow 是 alpha 感知光晕：角落透明区的变亮必须朝光晕颜色方向、且幅度
 * 被光晕 alpha 与亮度提升约束。底色/实色涂进角落（大幅、饱和、与光晕颜色无关）解释不通，判失败。
 * 没有 drop-shadow 时角落变化无解，直接失败。
 */
export function cornerGlowVerdict(samples, hoverFilter) {
  if (!samples.length) return { ok: true, explained: 0, unexplained: 0 };
  const match = typeof hoverFilter === 'string'
    ? hoverFilter.match(/drop-shadow\((rgba?\()?(\d+)[,\s]+(\d+)[,\s]+(\d+)[,\s/)]+([\d.]+)?/)
    : null;
  if (!match) return { ok: false, reason: '角落变化且无 drop-shadow 光晕可解释', explained: 0, unexplained: samples.length };
  const glow = [Number(match[2]), Number(match[3]), Number(match[4])];
  const alpha = match[5] == null ? 1 : Number(match[5]);
  let explained = 0;
  const bad = [];
  for (const sample of samples) {
    const delta = sample.hovered.map((value, channel) => value - sample.before[channel]);
    const maxAbs = Math.max(...delta.map(Math.abs));
    // 光晕解释得通：三色通道的移动方向都与「朝光晕颜色」一致或为零，
    // 幅度温和（光晕 alpha ≤1 的叠加在边缘只有几色阶）；异色相/大幅跳变解释不通。
    const directionOk = delta.every((d, channel) => d === 0 || Math.sign(d) === Math.sign(glow[channel] - sample.before[channel]) || Math.abs(d) <= 2);
    const gentle = maxAbs <= Math.max(8, Math.round(40 * alpha) + 4);
    if (directionOk && gentle) explained++;
    else bad.push({ ...sample, delta, maxAbs });
  }
  return bad.length
    ? { ok: false, reason: '角落变化超出 drop-shadow 光晕可解释范围', explained, unexplained: bad.length, samples: bad.slice(0, 4) }
    : { ok: true, explained, unexplained: 0 };
}

export async function auditOverlaySpace(target, opener) {
  const openerBox=await opener.boundingBox();
  return target.evaluate((node,openerBox)=>{
    const menu=node.hasAttribute('data-menu');
    const scroll=menu ? node : node.querySelector('[data-overlay-content]') ?? node;
    const style=getComputedStyle(scroll), box=scroll.getBoundingClientRect();
    const borders=['borderLeftWidth','borderRightWidth','borderTopWidth','borderBottomWidth'].map(key=>parseFloat(style[key]));
    const gutter=[scroll.offsetWidth-scroll.clientWidth-borders[0]-borders[1],
      scroll.offsetHeight-scroll.clientHeight-borders[2]-borders[3]];
    const viewport=window.visualViewport;
    const top=viewport?.offsetTop ?? 0, left=viewport?.offsetLeft ?? 0;
    const bottom=top+Math.min(innerHeight,viewport?.height ?? innerHeight);
    const right=left+Math.min(innerWidth,viewport?.width ?? innerWidth);
    const above=openerBox && Math.max(0,Math.min(bottom,openerBox.y+openerBox.height)-top);
    const below=openerBox && Math.max(0,bottom-Math.max(top,openerBox.y));
    // Menus include the trigger row in the expanded face. Dialogs occupy their own viewport.
    const available=menu ? Math.max(above,below) : bottom-top;
    const natural=scroll.scrollHeight;
    const fits=natural+borders[2]+borders[3]<=available+1;
    const clipped=box.left<left-1 || box.right>right+1 || box.top<top-1 || box.bottom>bottom+1;
    const before=scroll.scrollTop;
    const controls=[...scroll.querySelectorAll('button,[href],[data-action]')
      ].filter(el=>el.checkVisibility() && !el.closest('[inert],[hidden]'))
      .sort((a,b)=>a.getBoundingClientRect().top-b.getBoundingClientRect().top);
    const first=controls[0], last=controls.at(-1);
    const hitControl=control=>{
      if (!control) return false;
      const rect=control.getBoundingClientRect();
      return rect.width>0 && rect.height>0 && rect.left>=Math.max(left,box.left)-1 && rect.right<=Math.min(right,box.right)+1
        && rect.top>=Math.max(top,box.top)-1 && rect.bottom<=Math.min(bottom,box.bottom)+1
        && control.contains(document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2));
    };
    scroll.scrollTop=0;
    const initial={first:hitControl(first),last:hitControl(last)};
    scroll.scrollTop=scroll.scrollHeight;
    const end=scroll.scrollTop, hit=hitControl(last);
    scroll.scrollTop=before;
    const scrollable=natural>scroll.clientHeight+1;
    const noGutter=style.scrollbarWidth==='none' && gutter.every(value=>Math.abs(value)<=1) && scroll.scrollWidth<=scroll.clientWidth+1;
    // issue #236 决办：弹窗内容必须按 modal 帧设计尺寸布局，核验相对视口的绝对位置。
    // 宽度在 --overlay-width 设计换算值的容差内、水平居中（漂移 ≤2px）；
    // 上下居中当帧不高出视口时核验，高出时核验顶边不被裁进负区。
    const layoutNode=node.querySelector('.overlay-layout');
    let geometry=null;
    if (!menu && layoutNode) {
      const lbox=layoutNode.getBoundingClientRect();
      const widthToken=getComputedStyle(node).getPropertyValue('--overlay-width').trim();
      const probe=document.createElement('span');
      probe.style.cssText='position:absolute;visibility:hidden;width:'+(widthToken||'0px');
      document.body.appendChild(probe);
      const designWidth=widthToken ? probe.getBoundingClientRect().width : null;
      probe.remove();
      const horizontalCentered=Math.abs(lbox.left+lbox.width/2-right/2)<=2;
      const widthMatches=!designWidth || Math.abs(lbox.width-Math.min(designWidth,right))<=2;
      const verticalCentered=lbox.height>=bottom-2 ? lbox.top>=top-2 : Math.abs(lbox.top+lbox.height/2-(top+bottom)/2)<=Math.max(2,(bottom-top)*0.01);
      geometry={width:Math.round(lbox.width*10)/10,designWidth,centerDrift:Math.round((lbox.left+lbox.width/2-right/2)*10)/10,
        horizontalCentered,widthMatches,verticalCentered,ok:Boolean(horizontalCentered&&widthMatches&&verticalCentered)};
    }
    return {menu,gutter,scrollbarWidth:style.scrollbarWidth,clipped,scrollable,natural,available,above,below,fits,
      first:first?.id ?? null,last:last?.id ?? null,initial,hit,end,
      // opener 只用于菜单贴触手测距；对话框全视口布局不依赖 opener，嵌套/分流审计开层
      // 时没有可见 opener 也属于正常形态（issue #231 决办覆盖），不要求 openerBox。
      ok:Boolean(!clipped && noGutter && (!geometry || geometry.ok) && (fits ? !scrollable && (!last || initial.first && initial.last)
        : scrollable && end>0 && hit)), geometry};
  },openerBox);
}

export function dialogCloseAnchor(dialog) {
  const close = dialog.querySelector('[data-dialog-close]');
  const box = close?.getBoundingClientRect();
  const token = getComputedStyle(dialog).getPropertyValue('--dialog-close-right').trim();
  const probe = document.createElement('span');
  probe.style.cssText = 'position:absolute;visibility:hidden;width:' + (token || '0px');
  document.body.appendChild(probe);
  const expected = token ? probe.getBoundingClientRect().width : Number.NaN;
  probe.remove();
  const gap = box ? innerWidth - box.right : Number.NaN;
  const hit = Boolean(box && box.width > 0 && box.top >= -1 && box.bottom <= innerHeight + 1
    && close.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)));
  return { gap, expected, left: box?.left ?? null, right: box?.right ?? null, hit,
    ok: hit && Number.isFinite(expected) && Math.abs(gap - expected) <= 1 };
}

async function auditNavDialog(page,target,allVisible) {
  return target.evaluate((dialog,allVisible)=>{
    const scroll=dialog.querySelector('[data-overlay-content]');
    const close=dialog.querySelector('[data-dialog-close]');
    const visible=node=>node.checkVisibility() && !node.closest('[inert],[hidden]');
    const controls=[...dialog.querySelectorAll('[data-action]')].filter(visible);
    const hit=node=>{
      const box=node.getBoundingClientRect();
      return box.left>=-1 && box.right<=innerWidth+1 && box.top>=-1 && box.bottom<=innerHeight+1
        && node.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2));
    };
    const original=close.getBoundingClientRect();
    const initial=controls.map(node=>({id:node.id,hit:hit(node)}));
    const prior=scroll.scrollTop;
    const focus=dialog.contains(document.activeElement);
    const height=scroll.clientHeight, total=scroll.scrollHeight;
    scroll.scrollTop=total;
    const last=controls.filter(node=>scroll.contains(node)).sort((a,b)=>a.getBoundingClientRect().bottom-b.getBoundingClientRect().bottom).at(-1);
    const final=close.getBoundingClientRect();
    const fixed=hit(close) && original.x===final.x && original.y===final.y;
    const reachable=Boolean(last && hit(last));
    scroll.scrollTop=prior;
    const token=getComputedStyle(dialog).getPropertyValue('--dialog-close-right').trim();
    const probe=document.createElement('span');
    probe.style.cssText='position:absolute;visibility:hidden;width:'+(token||'0px');
    document.body.appendChild(probe);
    const expected=token?probe.getBoundingClientRect().width:Number.NaN;
    probe.remove();
    const edge=innerWidth-final.right;
    const anchored=Number.isFinite(expected) && Math.abs(edge-expected)<=1;
    return {initial,focus,height,total,close:close.id,fixed,reachable,anchored,edge,expected,
      ok:focus && fixed && reachable && anchored && (!allVisible || total<=height+1 && initial.length>0 && initial.every(row=>row.hit))};
  },allVisible);
}

export async function interactionChecks(page, meta, end, screen, config, add) {
  const active = async (id) => await page.locator(idSelector(id)).count() === 1 && await page.locator(idSelector(id)).evaluate((node) =>
    node.checkVisibility() && !node.closest('[inert],[hidden]'));
  const click = async (id, options) => {
    const hit = await hitTarget(page, idSelector(id), options);
    if (hit.ok) await page.mouse.click(hit.x, hit.y);
    return hit.ok;
  };
  // issue #236：play-video 热区的原位播放实测——有地址点击后插入 controls+playsInline
  // 播放器（src 与 config.videos 一致），再点触发暂停/续播不重复插入；无地址出现
  // 「待公布」提示、不跳外链、不插入空播放器。主屏循环与弹窗子动作循环共用。
  const videoLocalized = { 'zh-CN': '待公布', 'zh-TW': '待公佈', en: 'To be announced', ja: '公開予定', ko: '공개 예정' };
  const auditPlayVideo = async (screenDomId, id, action, hostPrefix = '') => {
    const entry = action.key && config.videos ? config.videos[action.key] : null;
    const url = entry && typeof entry.url === 'string' ? entry.url : null;
    await page.evaluate(() => {
      window.c3Opened.splice(0);
      window.c3VideoEvents = [];
      window.c3VideoClicks = [];
      if (!window.c3VideoEventHooked) {
        window.c3VideoEventHooked = true;
        for (const type of ['play', 'pause', 'playing', 'ended']) {
          document.addEventListener(type, (event) => {
            const media = event.target;
            if (!media || media.tagName !== 'VIDEO') return;
            const host = media.closest('[data-video-inline]')?.parentElement;
            window.c3VideoEvents.push({
              type, at: performance.now(), hostId: host?.id ?? null,
              paused: media.paused, currentTime: media.currentTime, readyState: media.readyState,
            });
          }, true);
        }
        document.addEventListener('click', (event) => {
          const action = event.target?.closest?.('[data-action]');
          if (!action) return;
          window.c3VideoClicks?.push({
            id: action.id, at: performance.now(), trusted: event.isTrusted,
            targetTag: event.target?.tagName ?? null, targetId: event.target?.id ?? null,
          });
        }, true);
      }
    });
    const clearVideoEvents = () => page.evaluate(() => { window.c3VideoEvents = []; });
    const readMediaState = (domId) => page.evaluate((targetId) => {
      const button = document.getElementById(targetId);
      const wraps = button ? [...button.querySelectorAll(':scope > [data-video-inline]')] : [];
      const media = wraps[0]?.querySelector('video') ?? null;
      const box = media?.getBoundingClientRect();
      return {
        wraps: wraps.length,
        controls: media?.controls ?? null,
        playsInline: media?.playsInline ?? null,
        src: media?.src ?? null,
        paused: media?.paused ?? null,
        currentTime: Number.isFinite(media?.currentTime) ? media.currentTime : null,
        readyState: media?.readyState ?? null,
        box: box ? { x: box.x, y: box.y, width: box.width, height: box.height } : null,
        events: (window.c3VideoEvents ?? []).filter((event) => event.hostId === targetId).map((event) => event.type),
        status: document.getElementById('site-status')?.textContent ?? '',
      };
    }, domId);
    const playPauseSeq = (events) => (events ?? []).filter((type) => type === 'play' || type === 'pause');
    const nativeControlBoxes = async (domId) => {
      const session = await page.context().newCDPSession(page);
      try {
        await session.send('DOM.enable');
        await session.send('Accessibility.enable');
        let hostBackendNodeId = null;
        try {
          const { root } = await session.send('DOM.getDocument', { depth: 0 });
          const { nodeId } = await session.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#' + domId });
          if (nodeId) {
            const { node } = await session.send('DOM.describeNode', { nodeId });
            hostBackendNodeId = node?.backendNodeId ?? null;
          }
        } catch { /* host button lookup optional */ }
        const boxOf = (quad) => ({
          left: Math.min(quad[0], quad[2], quad[4], quad[6]), top: Math.min(quad[1], quad[3], quad[5], quad[7]),
          right: Math.max(quad[0], quad[2], quad[4], quad[6]), bottom: Math.max(quad[1], quad[3], quad[5], quad[7]),
        });
        const controls = [];
        const { nodes } = await session.send('Accessibility.getFullAXTree');
        for (const node of nodes ?? []) {
          const role = node.role?.value;
          if (!['button', 'slider'].includes(role) || !node.backendDOMNodeId) continue;
          if (hostBackendNodeId && node.backendDOMNodeId === hostBackendNodeId) continue;
          try {
            const { model } = await session.send('DOM.getBoxModel', { backendNodeId: node.backendDOMNodeId });
            controls.push({ role, name: String(node.name?.value ?? ''), source: 'Accessibility.getFullAXTree', box: boxOf(model.border ?? model.content) });
          } catch { /* skip unboxed control */ }
        }
        try {
          const { root } = await session.send('DOM.getDocument', { depth: -1, pierce: true });
          const uaButtons = [];
          const walk = (node, inUa) => {
            if (!node) return;
            const inside = inUa || node.shadowRootType === 'user-agent';
            if (inside && node.nodeName === 'BUTTON' && node.nodeId) uaButtons.push(node);
            for (const child of node.children ?? []) walk(child, inside);
            for (const shadow of node.shadowRoots ?? []) walk(shadow, inside || shadow.shadowRootType === 'user-agent');
          };
          walk(root, false);
          for (const node of uaButtons) {
            try {
              const { model } = await session.send('DOM.getBoxModel', { nodeId: node.nodeId });
              controls.push({ role: 'ua-button', name: '', source: 'DOM.getDocument(pierce)', box: boxOf(model.border ?? model.content) });
            } catch { /* skip unboxed UA button */ }
          }
        } catch { /* pierce fallback optional */ }
        return controls;
      } finally { await session.detach(); }
    };
    const inControl = (point, controls) => (controls ?? []).find((control) => control?.box
      && point.x >= control.box.left - 1 && point.x <= control.box.right + 1
      && point.y >= control.box.top - 1 && point.y <= control.box.bottom + 1) ?? null;
    const chooseVideoPoint = (box, controls) => {
      const candidates = [{ fx: 0.5, fy: 0.5, reason: 'center' }];
      for (const fy of [0.08, 0.92, 0.2, 0.8, 0.35, 0.65]) {
        for (const fx of [0.08, 0.92, 0.2, 0.8, 0.35, 0.65]) {
          candidates.push({ fx, fy, reason: 'grid:' + fx + ',' + fy });
        }
      }
      const points = candidates.map((item) => ({
        ...item,
        x: Math.round(box.x + box.width * item.fx),
        y: Math.round(box.y + box.height * item.fy),
      }));
      const center = points[0];
      const centerOverlap = inControl(center, controls);
      for (const point of points) {
        if (inControl(point, controls)) continue;
        const reason = centerOverlap
          ? 'center-covered(' + (centerOverlap.role || 'control') + (centerOverlap.name ? ':' + centerOverlap.name : '') + ');chosen-uncovered(' + point.reason + ')'
          : 'center-uncovered';
        return { point: { x: point.x, y: point.y }, reason, controls, centerOverlap };
      }
      return { point: null, reason: 'no-uncovered-video-point', controls, centerOverlap };
    };
    const first = await click(id);
    let loaded = false;
    if (first && url) {
      loaded = await page.waitForFunction((domId) => {
        const media = document.getElementById(domId)?.querySelector(':scope > [data-video-inline] video');
        return Boolean(media && media.readyState >= 2 && !media.paused && media.currentTime > 0.02);
      }, id, { timeout: 5000 }).then(() => true, () => false);
    } else if (first) {
      await page.waitForTimeout(150);
    }
    const state1 = await readMediaState(id);
    const firstActivation = await page.evaluate(({ domId }) => {
      const clicks = (window.c3VideoClicks ?? []).filter((click) => click.id === domId);
      const events = (window.c3VideoEvents ?? []).filter((event) => event.hostId === domId).map((event) => event.type);
      const firstPlayingIndex = events.indexOf('playing');
      const beforeFirstPlaying = firstPlayingIndex >= 0 ? events.slice(0, firstPlayingIndex) : events.slice();
      return {
        hotClickCount: clicks.length,
        clickTargets: clicks.map((click) => ({ targetTag: click.targetTag, targetId: click.targetId, trusted: click.trusted === true })),
        mediaEvents: events,
        firstPlayingIndex,
        beforeFirstPlaying,
        pauseBeforePlaying: beforeFirstPlaying.includes('pause'),
      };
    }, { domId: id });
    const missingText = videoLocalized[config.language] ?? videoLocalized.en;
    if (url) {
      const srcMatches = typeof state1.src === 'string' && state1.src === new URL(url, page.url()).href;
      const firstClick = Boolean(first && state1.wraps === 1 && state1.controls === true && state1.playsInline === true && srcMatches && loaded);
      let pauseClick = false;
      let resumeClick = false;
      let pauseState = null;
      let pauseAfter = null;
      let resumeState = null;
      let pauseSeq = [];
      let resumeSeq = [];
      let pauseOk = false;
      let resumeOk = false;
      let pauseChoice = null;
      let resumeChoice = null;
      if (firstClick && state1.box && state1.box.width > 0 && state1.box.height > 0) {
        const controls = await nativeControlBoxes(id).catch(() => []);
        pauseChoice = chooseVideoPoint(state1.box, controls);
        if (pauseChoice.point) {
          await clearVideoEvents();
          await page.mouse.click(pauseChoice.point.x, pauseChoice.point.y);
          pauseClick = true;
          await page.waitForFunction((domId) => document.getElementById(domId)?.querySelector(':scope > [data-video-inline] video')?.paused === true,
            id, { timeout: 1500 }).catch(() => {});
          await page.waitForTimeout(250);
          pauseState = await readMediaState(id);
          pauseSeq = playPauseSeq(pauseState.events);
          const pausedAt = pauseState.currentTime;
          await page.waitForTimeout(250);
          pauseAfter = await readMediaState(id);
          const stopped = pauseState.paused === true && pauseAfter.paused === true
            && Number.isFinite(pausedAt) && Number.isFinite(pauseAfter.currentTime)
            && Math.abs(pauseAfter.currentTime - pausedAt) <= 0.05;
          pauseOk = pauseClick && pauseSeq.length === 1 && pauseSeq[0] === 'pause'
            && pauseState.paused === true && pauseState.wraps === 1 && stopped;
          if (pauseState.paused === true) {
            const resumeControls = await nativeControlBoxes(id).catch(() => controls);
            resumeChoice = chooseVideoPoint(state1.box, resumeControls.map((control) => control));
            if (resumeChoice.point) {
              await clearVideoEvents();
              await page.mouse.click(resumeChoice.point.x, resumeChoice.point.y);
              resumeClick = true;
              await page.waitForFunction((domId) => {
                const media = document.getElementById(domId)?.querySelector(':scope > [data-video-inline] video');
                return Boolean(media && media.paused === false && media.currentTime > 0.02);
              }, id, { timeout: 2500 }).catch(() => {});
              await page.waitForTimeout(300);
              resumeState = await readMediaState(id);
              resumeSeq = playPauseSeq(resumeState.events);
              resumeOk = resumeClick && resumeSeq.length === 1 && resumeSeq[0] === 'play'
                && resumeState.paused === false && resumeState.wraps === 1
                && Number.isFinite(pausedAt) && Number.isFinite(resumeState.currentTime)
                && resumeState.currentTime > pausedAt + 0.05;
            }
          }
        }
      }
      const toggles = pauseOk && resumeOk;
      const ok = Boolean(firstClick && pauseClick && resumeClick && pauseOk && resumeOk
        && (resumeState?.wraps ?? pauseState?.wraps ?? state1.wraps) === 1);
      add('D08', screenDomId + ':' + hostPrefix + id + ':video-inline', ok, {
        actionId: id, key: action.key, inserted: state1.wraps, controls: state1.controls,
        playsInline: state1.playsInline, srcMatches, src: state1.src,
        firstClick, loaded, firstActivation, duplicateAfterSecond: pauseState?.wraps ?? state1.wraps,
        duplicateAfterResume: resumeState?.wraps ?? pauseState?.wraps ?? state1.wraps,
        toggled: toggles, pauseSeq, resumeSeq,
        pause: {
          clicked: pauseClick, sequence: pauseSeq, paused: pauseState?.paused ?? null,
          currentTime: pauseState?.currentTime ?? null,
          afterTime: pauseAfter?.currentTime ?? null,
          point: pauseChoice?.point ?? null, pointReason: pauseChoice?.reason ?? null,
          controls: (pauseChoice?.controls ?? []).map((control) => ({ role: control.role, name: control.name, box: control.box })),
          stopped: Boolean(pauseState && pauseAfter && Math.abs((pauseAfter.currentTime ?? 0) - (pauseState.currentTime ?? 0)) <= 0.05),
          ok: pauseOk,
        },
        resume: {
          clicked: resumeClick, sequence: resumeSeq, paused: resumeState?.paused ?? null,
          currentTime: resumeState?.currentTime ?? null,
          point: resumeChoice?.point ?? null, pointReason: resumeChoice?.reason ?? null,
          controls: (resumeChoice?.controls ?? []).map((control) => ({ role: control.role, name: control.name, box: control.box })),
          ok: resumeOk,
        },
        reason: ok ? null : [
          !first && 'trigger-not-hit',
          !loaded && 'playback-not-started',
          state1.wraps !== 1 && 'player-count-not-one',
          state1.controls !== true && 'controls-missing',
          state1.playsInline !== true && 'playsinline-missing',
          !srcMatches && 'src-mismatch',
          pauseChoice && !pauseChoice.point && 'no-uncovered-video-point',
          !pauseOk && 'pause-not-single-or-not-stopped',
          !resumeOk && 'resume-not-single-or-not-progressed',
        ].filter(Boolean).join(','),
      });
    } else {
      const opened = await page.evaluate(() => window.c3Opened.splice(0));
      add('D08', screenDomId + ':' + hostPrefix + id + ':video-pending',
        first && state1.wraps === 0 && state1.status.includes(missingText) && opened.length === 0,
        { actionId: id, key: action.key ?? null, inserted: state1.wraps, status: state1.status,
          missingText, externalLinks: opened.length });
    }
  };

  // 同组前一个页签的测试会把面板切走，导致后一个页签的 canonical 副本落在非激活面板里
  // 被误报“点不了”。记录进场初始选择，测每个页签前先把所在组复位回初始面板。
  const selectedTabs = async () => page.evaluate((device) => Object.fromEntries([...document.querySelectorAll('[data-device="' + device + '"] [data-tab-group]')]
    .filter((node) => node.getAttribute('aria-selected') === 'true').map((node) => [node.dataset.tabGroup, node.dataset.contentKey])), end);
  const initialTabs = await selectedTabs();
  const resetTabGroup = async (group, want) => {
    const current = (await selectedTabs())[group];
    if (!want || current === want) return;
    const target = await page.evaluate(({ group, want, device }) => {
      const candidates = [...document.querySelectorAll('[data-device="' + device + '"] [data-tab-group="' + group + '"]')]
        .filter((node) => node.dataset.contentKey === want);
      const live = candidates.find((node) => node.checkVisibility() && !node.closest('[inert],[hidden]'));
      if (!live) return false;
      live.click();
      return true;
    }, { group, want, device: end });
    if (target) await page.waitForFunction(({ group, want, device }) => [...document.querySelectorAll('[data-device="' + device + '"] [data-tab-group="' + group + '"]')]
      .some((node) => node.checkVisibility() && node.getAttribute('aria-selected') === 'true' && node.dataset.contentKey === want), { group, want, device: end }, { timeout: 2000 }).catch(() => {});
  };
  for (const node of meta.nodes.filter((item) => item.end === end && item.module === screen.nodeId && item.scrollCue === 'bounce')) {
    const cue = page.locator(idSelector(node.domId));
    const fact = await cue.count() === 1 ? await cue.evaluate((element) => {
      const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
      const style = getComputedStyle(element);
      const animation = element.getAnimations().find((effect) => effect.animationName === 'onepage-scroll-cue-bounce');
      return { visible:element.checkVisibility(), passive:!element.matches('button,a,[data-action],[tabindex]')
        && element.getAttribute('aria-hidden') === 'true' && style.pointerEvents === 'none',
        motion:reduced ? element.getAnimations().length === 0 && style.translate === 'none'
          : Boolean(animation?.playState === 'running' && animation.effect.getKeyframes().some((frame) => /[1-9]/.test(frame.translate ?? ''))) };
    }) : null;
    add('D08',node.domId+':scroll-cue',Boolean(fact?.visible && fact.passive && fact.motion),fact);
  }
  for (const node of meta.nodes.filter(row => row.end === end && row.module === screen.nodeId
    && (row.indicator?.mode === 'static' || row.variantDecorative))) {
    const locator = page.locator(idSelector(node.domId));
    if (!await locator.isVisible()) continue;
    const passive = await locator.evaluate(el => !el.matches('button,a,[data-action],[tabindex]')
      && !el.querySelector('button,a,[data-action],[tabindex]'));
    add('D08',node.domId+(node.indicator ? ':indicator:static' : ':variant-decorative'),passive,{passive});
  }
  for (const row of meta.tabBindings.filter((entry) => entry.end === end)) {
    const find = (ref) => meta.nodes.find((node) => node.end === end && node.scope === ref.scope && node.nodeId === ref.id);
    const tab = find(row.tab);
    const panel = find(row.panel);
    if (!tab || !panel || tab.module !== screen.nodeId) continue;
    const group = await page.locator(idSelector(tab.domId)).count() === 1
      ? await page.locator(idSelector(tab.domId)).getAttribute('data-tab-group') : null;
    if (group) await resetTabGroup(group, initialTabs[group]);
    if (!await active(tab.domId)) {
      add('D08', tab.domId + ':activation', false, 'TAB 在适用屏不可操作');
      continue;
    }
    const snapshot = () => page.evaluate((group) => {
      const all = [...document.querySelectorAll('[data-tab-group]')].filter((node) => node.dataset.tabGroup === group
        && node.closest('[data-device]')?.checkVisibility());
      const live = all.filter((node) => node.checkVisibility() && !node.closest('[inert],[hidden]'));
      live.sort((a,b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left
        || a.getBoundingClientRect().top - b.getBoundingClientRect().top);
      const selected = live.filter((node) => node.getAttribute('aria-selected') === 'true');
      const panels = [...new Set(all.map((node) => node.dataset.tabTarget))].map((id) => document.getElementById(id));
      const active = panels.filter((node) => node?.checkVisibility() && !node.closest('[hidden],[inert]'));
      return { keys:live.map((node) => node.dataset.contentKey), selected:selected.map((node) => node.dataset.contentKey),
        id:selected[0]?.id, focused:document.activeElement?.id, panel:active[0]?.id,
        exclusive:active.length === 1 && panels.every((node) => node && (node === active[0] || node.hidden && node.inert)) };
    }, group);
    const clicked = await click(tab.domId);
    const initial = await snapshot();
    const expectedKey = await page.locator(idSelector(tab.domId)).getAttribute('data-content-key');
    const steps = [];
    if (initial.id) await page.locator(idSelector(initial.id)).focus();
    for (const [key, delta] of [['ArrowRight',1],['ArrowLeft',-1],['Home',0],['End',0]]) {
      for (let i = 0; i < (delta ? initial.keys.length : 1); i += 1) {
        const before = await snapshot();
        const index = before.keys.indexOf(before.selected[0]);
        const expected = key === 'Home' ? before.keys[0] : key === 'End' ? before.keys.at(-1)
          : before.keys[(index + delta + before.keys.length) % before.keys.length];
        await page.keyboard.press(key);
        const after = await snapshot();
        const focused = Boolean(after.id && after.id === after.focused);
        steps.push({ key,index,expected,selected:after.selected,focused,exclusive:after.exclusive });
      }
    }
    add('D08', tab.domId + ':activation', clicked && initial.panel === panel.domId && initial.exclusive
      && initial.selected.length === 1 && initial.selected[0] === expectedKey && steps.length > 0
      && steps.every((step) => step.index >= 0 && step.focused && step.exclusive && step.selected.length === 1 && step.selected[0] === step.expected),
    { clicked,initial,steps });
  }
  const selectedNav = async (id, expected) => {
    const node = page.locator(idSelector(id));
    if (await node.count() !== 1) return;
    const fact = await node.evaluate((control) => {
      const region = control.closest('[role=dialog],[data-screen],[data-device]');
      const deck = control.closest('.is-current');
      const current = control.getAttribute('aria-current') === 'true' && control.classList.contains('is-selected');
      const imageVisible = (image) => image.checkVisibility({ visibilityProperty: true })
        && image.getBoundingClientRect().height > 0
        && (image.tagName !== 'IMG' || (image.complete && image.naturalWidth));
      const selectionArts = [...control.querySelectorAll(':scope > img.nav-selection, [data-selected-art]')];
      let artPool = selectionArts;
      if (!selectionArts.length) {
        const images = [...control.querySelectorAll('img')];
        const baseline = images.filter(imageVisible);
        const had = control.getAttribute('aria-current');
        try {
          control.setAttribute('aria-current', had === 'true' ? 'false' : 'true');
          const toggled = new Set(images.filter(imageVisible));
          artPool = images.filter((image) => baseline.includes(image) !== toggled.has(image));
        } finally {
          if (had === null) control.removeAttribute('aria-current');
          else control.setAttribute('aria-current', had);
        }
      }
      const art = artPool.find(imageVisible);
      const peers = [...region.querySelectorAll('[data-nav-control][aria-current=true]')]
        .filter((button) => button.checkVisibility() && !button.closest('[hidden],[inert]'));
      return { current, selected:control.classList.contains('is-selected'), aria:control.getAttribute('aria-current'),
        unique:peers.length === 1 && (peers[0] === control) === current, art:art?.getAttribute('src'), screen:deck?.id };
    });
    add('D08',id+':navigation-selection:'+screen.domId,fact.unique && fact.current === expected
      && fact.selected === expected && (fact.aria === 'true') === expected && Boolean(fact.art) === expected,
    {actionId:id,expected,...fact});
  };
  for (const [id, action] of Object.entries(config?.actions ?? {})) {
    if (!['open-modal', 'open-menu', 'toggle-menu', 'go-section', 'next-section', 'show-target', 'hide-target', 'set-state', 'toggle-state', 'copy-text', 'open-link', 'play-video'].includes(action.type)) continue;
    const control = page.locator(idSelector(id));
    if (!await control.count()) continue;
    const owner = await control.evaluate((node) => ({ end: node.closest('[data-device]')?.dataset.device,
      screen: node.closest('[data-screen]')?.id, panels: [...document.querySelectorAll('[role=tabpanel]')].filter((panel) => panel.contains(node)).map((panel) => panel.id),
      carouselPanels: [...document.querySelectorAll('[data-carousel-item]')].filter((panel) => panel.contains(node)).map((panel) => ({ panelId: panel.id, ownerId: panel.closest('[data-carousel]')?.id ?? null })).filter((item) => item.panelId && item.ownerId) }));
    if (owner.end !== end || owner.screen && owner.screen !== screen.domId) continue;
    for (const panel of owner.panels) {
      const trigger = page.locator('[data-device="' + end + '"] [role=tab][aria-controls="' + panel + '"]').first();
      if (await trigger.count() && await active(await trigger.getAttribute('id'))) await click(await trigger.getAttribute('id'));
    }
    let carouselActivated = true;
    for (const item of owner.carouselPanels ?? []) {
      if (!await activateCarouselPanel(page, item.ownerId, item.panelId, config, hitTarget)) {
        add('D08', screen.domId + ':' + id + ':carousel-activate', false,
          { actionId: id, ownerId: item.ownerId, panelId: item.panelId });
        carouselActivated = false;
        break;
      }
    }
    if (!carouselActivated) continue;
    if (!await active(id)) continue;
    const order = await page.locator(screenSelector(end)).evaluateAll((nodes) => nodes.filter((node) => !node.hidden).map((node) => node.id));
    const overlayAction = ['open-modal', 'open-menu', 'toggle-menu'].includes(action.type);
    const hiddenBefore = !overlayAction || await page.locator(idSelector(action.targets[0])).evaluate((node) => node.hidden && node.inert);
    if (action.type === 'copy-text') {
      await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
      await page.evaluate(() => navigator.clipboard.writeText('c3-before-copy'));
    }
    if (action.type === 'open-link') await page.evaluate(() => window.c3Opened.splice(0));
    if (action.type === 'go-section' && meta.obligations) await selectedNav(id,screen.domId === action.targets[0]);
    // toggle-state 需要点击前的初始状态作为轮转参照（issue #236 决办：点击进下一态、再点回原态）。
    const initialStates = action.type === 'toggle-state' ? await page.evaluate((targets) => targets.map((target) => {
      const node = document.getElementById(target);
      const faces = node ? [...node.children].filter((child) => child.hasAttribute('data-variant-value')) : [];
      return { state: node?.dataset.state ?? null, faces: faces.map((child) => child.dataset.variantValue) };
    }), action.targets ?? [action.target]) : null;
    if (action.type === 'play-video') {
      await auditPlayVideo(screen.domId, id, action);
      continue;
    }
    const clicked = await click(id, action.type === 'open-link' ? { d10Link: true } : undefined);
    if (action.type === 'copy-text') {
      const copied = clicked && await page.waitForFunction(async (value) => await navigator.clipboard.readText() === String(value), action.value,
        { timeout: 1500 }).then(() => true, () => false);
      add('D12', id + ':copy-control', copied, { actionId: id, clipboardMatches: copied });
      continue;
    }
    if (action.type === 'open-link') {
      const social = config.social?.[action.key];
      const expected = Object.hasOwn(config.languageUrls ?? {}, action.key) ? config.languageUrls[action.key]
        : social && typeof social === 'object' ? (social.platform === 'wechat' || social.regions?.length && !social.regions.includes(config.language) ? null : social.url)
        : config.links[action.key];
      const opened = await page.evaluate(() => window.c3Opened.splice(0));
      add('D10', screen.domId + ':link:' + id, clicked && (expected ? opened.length === 1 && opened[0].url === new URL(expected).href
        && opened[0].target === '_blank' && opened[0].features?.includes('noopener') : opened.length === 0), { actionId: id, count: opened.length });
      continue;
    }
    if (['show-target', 'hide-target', 'set-state'].includes(action.type)) {
      const actual = await page.evaluate(({ targets, type }) => targets.map((target) => {
        const node = document.getElementById(target);
        return !node ? null : type === 'set-state' ? node.dataset.state : node.hidden;
      }), action);
      const expected = action.type === 'set-state' ? String(action.value) : action.type === 'hide-target';
      add('D08', screen.domId + ':' + id + ':state', clicked && actual.length > 0 && actual.every((value) => value === expected), { actionId: id, actual, expected });
      continue;
    }
    if (action.type === 'toggle-state') {
      // 来回切换核验：第一次点击必须按变体面顺序进到下一态，再点一次回到初始态（issue #236 决办）。
      const first = await page.evaluate((targets) => targets.map((target) => document.getElementById(target)?.dataset.state ?? null), action.targets ?? [action.target]);
      const click2 = await click(id);
      const second = await page.evaluate((targets) => targets.map((target) => document.getElementById(target)?.dataset.state ?? null), action.targets ?? [action.target]);
      const nextOf = (faces, value) => {
        const index = faces.indexOf(value);
        return index >= 0 && faces.length > 1 ? faces[(index + 1) % faces.length] : null;
      };
      const stepOk = initialStates.every((row, index) => row.faces.length > 1 && first[index] === nextOf(row.faces, row.state));
      const backOk = initialStates.every((row, index) => second[index] === row.state);
      add('D08', screen.domId + ':' + id + ':toggle-state', clicked && click2 && stepOk && backOk,
        { actionId: id, initial: initialStates.map((row) => row.state), first, second, stepOk, backOk });
      continue;
    }
    const targetId = action.type === 'next-section' ? order[(order.indexOf(screen.domId) + 1) % order.length] : action.targets[0];
    const target = page.locator(idSelector(targetId));
    if (['go-section','next-section'].includes(action.type)) {
      const selected = await target.count() === 1 && await target.evaluate((node) => node.classList.contains('is-current'));
      add('D08', screen.domId + ':' + id + ':navigation', clicked && selected, { actionId: id, selected, targetId });
      if (selected && screen.domId !== targetId) await showScreen(page, end, screen.domId);
      continue;
    }
    // 语言分流弹层（langTargets）：本页语言未命中即用户决定该语言无动作，
    // 点击必须不开任何弹层；分流目标仍逐一开层实测内部动作与关闭
    // （审计态直开，与 menu-hit 同理，不代替产品语义）。
    if (overlayAction && action.langTargets) {
      const expectedTarget = action.langTargets[config.language] ?? null;
      const nothingOpened = expectedTarget === null
        ? await Promise.all(action.targets.map((id) => active(id))).then((rows) => rows.every((visible) => !visible))
        : false;
      const openedTarget = expectedTarget ? await active(expectedTarget) : false;
      add('D08', screen.domId + ':' + id + ':lang-routing',
        clicked && (expectedTarget ? openedTarget : nothingOpened),
        { actionId: id, language: config.language, expectedTarget, nothingOpened, openedTarget });
      for (const targetDomId of action.targets) {
        const scopedTarget = page.locator(idSelector(targetDomId));
        // 走运行时审计入口完整开层（popover/inert/焦点链真实状态），
        // 不是 DOM 直改，避免 close-modal/focus-trap 状态被旁路。
        const directOpen = await page.evaluate((domId) => {
          window.dispatchEvent(new CustomEvent('onepage-audit-open-overlay', { detail: domId }));
          const node = document.getElementById(domId);
          return Boolean(node && !node.hidden);
        }, targetDomId).catch(() => false);
        if (!directOpen) continue;
        const directOpened = await active(targetDomId);
        if (directOpened && meta.obligations) {
          const layout = await auditOverlaySpace(scopedTarget, control);
          add('D08', screen.domId + ':' + id + ':' + targetDomId + ':overlay-space', layout.ok, layout);
        }
        if (directOpened) {
          const modalChildren = Object.entries(config.actions).filter(([child]) =>
            child !== id && !child.includes('-toggle') && !child.startsWith('dropmenu-'));
          // close-modal 会把宿主关掉，必须先测其他子动作、最后才测关闭按钮，
          // 否则排在 close 后面的按钮永远在 inert 弹窗里（同语言分流各弹窗的
          // close 按钮插队会让嵌套提交按钮全部误报不可点）。
          modalChildren.sort((a, b) =>
            (a[1].type === 'close-modal' ? 1 : 0) - (b[1].type === 'close-modal' ? 1 : 0));
          for (const [child, internal] of modalChildren) {
            if (await scopedTarget.locator(idSelector(child)).count() !== 1) continue;
            if (internal.type === 'open-link') {
              // dropmenu 项收在闭合面板里不可点属正确形态：先开宿主菜单再测，
              // 菜单外动作必须初始可点（inactive 跳过会让覆盖漏报，故 inactive 直接记 fail）。
              const inMenu = await scopedTarget.locator(idSelector(child)).evaluate((node) => node.closest('[data-menu-panel],[id$="-expanded"]')?.id ?? null);
              if (inMenu) {
                const toggleId = inMenu.replace(/-expanded$/, '-toggle');
                if (await active(toggleId)) {
                  await click(toggleId);
                  await page.waitForTimeout(60);
                }
              }
              await page.evaluate(() => window.c3Opened.splice(0));
              const clickable = await active(child);
              const activated = clickable && await click(child);
              const expected = config.languageUrls?.[internal.key] ?? config.links?.[internal.key] ?? config.social?.[internal.key]?.url;
              const links = await page.evaluate(() => window.c3Opened.splice(0));
              add('D10', screen.domId + ':modal-link:' + child, activated && (expected ? links.length === 1 && links[0].url === new URL(expected).href
                && links[0].target === '_blank' && links[0].features?.includes('noopener') : !links.length), { actionId: child, links, clickable, occluded: clickable && !activated });
              // 菜单保持打开会遮挡同弹层其它控件，测完即关（菜单是当前 overlay 时 Escape 只关菜单回宿主）。
              if (inMenu) {
                await page.keyboard.press('Escape');
                await page.waitForTimeout(60);
              }
            } else if (internal.type === 'open-modal' || internal.type === 'open-menu') {
              // 嵌套弹层（预约弹窗→详细规则/预约完成）：运行时是单弹层模型——
              // openOverlay 先关宿主再开目标（见 c-page-runtime），因此正确语义是
              // 「点击后宿主关闭、目标打开」，而不是两层叠开（issue #231 决办覆盖）。
              // 折叠面板内的详细按钮须先开宿主 dropmenu 才可点。
              const inMenuNested = await scopedTarget.locator(idSelector(child)).evaluate((node) => node.closest('[id$="-expanded"]')?.id ?? null);
              if (inMenuNested) {
                const toggleId = inMenuNested.replace(/-expanded$/, '-toggle');
                if (await active(toggleId)) {
                  await click(toggleId);
                  await page.waitForTimeout(60);
                }
              }
              const nestedId = internal.targets?.[0];
              if (!nestedId) continue;
              const nested = page.locator(idSelector(nestedId));
              const clickableNested = await active(child);
              // 预约确认带输入门控：实测嵌套「预约完成」前先填入合法值，
              // 空值拦截由 input-simulation 单独覆盖（issue #231 决办 B）。
              if (internal.validateInputs) {
                await scopedTarget.locator('input[data-input-kind]').evaluateAll((nodes) => {
                  for (const input of nodes) {
                    input.value = input.dataset.inputKind === 'email' ? 'qa@example.com' : '912345678';
                    input.dispatchEvent(new Event('input', { bubbles: true }));
                  }
                });
              }
              const activated = clickableNested && await click(child);
              const hostClosed = activated && !await active(targetDomId);
              const nestedOpened = activated && await active(nestedId);
              if (nestedOpened && meta.obligations) {
                const layout = await auditOverlaySpace(nested, scopedTarget);
                add('D08', screen.domId + ':' + child + ':overlay-space', layout.ok, layout);
              }
              if (nestedOpened) {
                for (const [grandchild, grand] of Object.entries(config.actions)) {
                  if (grandchild === child || grandchild === id || await nested.locator(idSelector(grandchild)).count() !== 1) continue;
                  const grandInMenu = await nested.locator(idSelector(grandchild)).evaluate((node) => node.closest('[id$="-expanded"]')?.id ?? null);
                  if (grandInMenu) {
                    const grandToggle = grandInMenu.replace(/-expanded$/, '-toggle');
                    if (await active(grandToggle)) {
                      await click(grandToggle);
                      await page.waitForTimeout(60);
                    }
                  }
                  if (grand.type === 'open-link') {
                    await page.evaluate(() => window.c3Opened.splice(0));
                    const grandClickable = await active(grandchild);
                    const activatedGrand = grandClickable && await click(grandchild);
                    const expected = config.languageUrls?.[grand.key] ?? config.links?.[grand.key] ?? config.social?.[grand.key]?.url;
                    const links = await page.evaluate(() => window.c3Opened.splice(0));
                    add('D10', screen.domId + ':modal-link:' + grandchild, activatedGrand && (expected ? links.length === 1 && links[0].url === new URL(expected).href
                      && links[0].target === '_blank' && links[0].features?.includes('noopener') : !links.length), { actionId: grandchild, links, clickable: grandClickable });
                  } else if (grand.type === 'play-video') {
                    if (await active(grandchild)) await auditPlayVideo(screen.domId, grandchild, grand);
                    else add('D08', screen.domId + ':' + grandchild + ':video-inline', false,
                      { actionId: grandchild, type: grand.type, activated: false });
                  } else if (['close-modal','close-menu','copy-text','toggle-menu','go-section','show-target','hide-target','set-state','toggle-state','next-page','previous-page'].includes(grand.type)) {
                    const grandActivated = await active(grandchild) && await click(grandchild);
                    add('D08', screen.domId + ':' + grandchild + ':modal-internal', grandActivated, { actionId: grandchild, type: grand.type, activated: grandActivated });
                  }
                }
              }
              await page.keyboard.press('Escape');
              const nestedClosed = !await active(nestedId);
              add('D08', screen.domId + ':' + id + ':' + child + ':nested-modal', activated && hostClosed && nestedOpened && nestedClosed,
                { actionId: child, nestedId, activated, clickableNested, hostClosed, nestedOpened, nestedClosed, singleOverlayModel: true });
              // 单弹层模型下宿主已被关闭，重开宿主以继续其余子动作实测。
              await page.evaluate((domId) => window.dispatchEvent(new CustomEvent('onepage-audit-open-overlay', { detail: domId })), targetDomId).catch(() => {});
              await page.waitForTimeout(80);
                        } else if (internal.type === 'play-video') {
              // 弹窗内的视频热区：同一套原位播放实测（issue #236）。
              if (await active(child)) await auditPlayVideo(screen.domId, child, internal);
              else add('D08', screen.domId + ':' + child + ':video-inline', false,
                { actionId: child, type: internal.type, activated: false });
            } else if (['close-modal','close-menu','copy-text','toggle-menu','go-section','show-target','hide-target','set-state','toggle-state','next-page','previous-page'].includes(internal.type)) {
              // 宿主弹层内的非链接动作：实测可点击并记覆盖证据（issue #231 决办覆盖）。
              const internalActivated = await active(child) && await click(child);
              add('D08', screen.domId + ':' + child + ':modal-internal', internalActivated, { actionId: child, type: internal.type, activated: internalActivated });
            }
          }
          add('D08', screen.domId + ':' + id + ':' + targetDomId + ':overlay', directOpened,
            { actionId: id, targetId: targetDomId, directOpened, auditOpen: true });
        }
        await page.keyboard.press('Escape');
        await scopedTarget.waitFor({ state:'hidden', timeout:1500 }).catch(async () => {
          await scopedTarget.evaluate((node) => { node.hidden = true; node.inert = true; }).catch(() => {});
        });
      }
      continue;
    }
    const opened = await active(targetId);
    if (opened && meta.obligations) {
      const layout=await auditOverlaySpace(target,control);
      add('D08',screen.domId+':'+id+':overlay-space',layout.ok,layout);
    }
    const focus = opened && await target.evaluate((node) => node.contains(document.activeElement));
    await page.keyboard.press('Tab');
    const trapped = opened && await target.evaluate((node) => node.contains(document.activeElement));
    if (opened && !await target.getAttribute('data-menu').then((value) => value !== null)) {
      const backgroundBlocked = await page.locator(idSelector(screen.domId)).evaluate((node) => Boolean(node.closest('[inert]')));
      await page.keyboard.press('Shift+Tab');
      const reverseTrapped = await target.evaluate((node) => node.contains(document.activeElement));
      add('D08', screen.domId + ':' + id + ':modal-boundary', backgroundBlocked && reverseTrapped,
        { actionId:id, backgroundBlocked, reverseTrapped });
      for (const [child, internal] of Object.entries(config.actions)) {
        if (internal.type === 'play-video' && await target.locator(idSelector(child)).count() === 1) {
          // 非分流弹窗内的视频热区：同一套原位播放实测（issue #236）。
          if (await active(child)) await auditPlayVideo(screen.domId, child, internal);
          else add('D08', screen.domId + ':' + child + ':video-inline', false,
            { actionId: child, type: internal.type, activated: false });
          continue;
        }
        if (!['open-link','go-section'].includes(internal.type) || await target.locator(idSelector(child)).count() !== 1) continue;
        if (await active(child)) {
          await target.locator(idSelector(child)).scrollIntoViewIfNeeded();
          if (internal.type === 'go-section' && meta.obligations) await selectedNav(child,screen.domId === internal.targets[0]);
        }
        if (internal.type === 'open-link') {
          await page.evaluate(() => window.c3Opened.splice(0));
          const activated = await active(child) && await click(child);
          const expected = config.languageUrls?.[internal.key] ?? config.links?.[internal.key] ?? config.social?.[internal.key]?.url;
          const links = await page.evaluate(() => window.c3Opened.splice(0));
          add('D10',screen.domId + ':modal-link:' + child,activated && (expected ? links.length === 1 && links[0].url === new URL(expected).href
            && links[0].target === '_blank' && links[0].features?.includes('noopener') : !links.length), { actionId:child, links });
        } else {
          const destination = page.locator(idSelector(internal.targets[0]));
          const activated = await active(child) && await click(child);
          const selected = await destination.evaluate((node) => node.classList.contains('is-current') && document.activeElement === node);
          const closed = !await active(targetId);
          add('D08',screen.domId + ':modal-navigation:' + child,activated && selected && closed,{ actionId:child, selected, closed });
          if (!closed) await page.keyboard.press('Escape');
          await showScreen(page,end,screen.domId);
          await click(id);
        }
      }
    }
    if (opened && meta.obligations && await target.getAttribute('data-menu') !== null) {
      for (const [child, internal] of Object.entries(config.actions)) {
        if (internal.type !== 'open-link' || await target.locator(idSelector(child)).count() !== 1) continue;
        await page.evaluate(() => window.c3Opened.splice(0));
        const activated = await active(child) && await click(child);
        const links = await page.evaluate(() => window.c3Opened.splice(0));
        const expected = config.links?.[internal.key];
        add('D10',screen.domId + ':menu-link:' + child,activated && (expected
          ? links.length === 1 && links[0].url === new URL(expected).href && links[0].features?.includes('noopener')
          : links.length === 0),{actionId:child,links});
      }
    }
    const closers = Object.entries(config.actions).filter(([, row]) => ['close-modal','close-menu'].includes(row.type) && row.targets.includes(targetId));
    for (const [closer] of closers) {
      if (await active(closer)) await page.locator(idSelector(closer)).scrollIntoViewIfNeeded();
      const activation = await active(closer) && await click(closer);
      const shut = !await active(targetId);
      add('D08', screen.domId + ':' + closer + ':close', activation && shut, { actionId: closer, activation, shut });
      if (shut) await click(id);
    }
    await page.keyboard.press('Escape');
    const closed = !await active(targetId);
    const restored = await page.evaluate((key) => document.activeElement?.id === key, id);
    add('D08', screen.domId + ':' + id + ':overlay', hiddenBefore && clicked && opened && focus && trapped && closed && restored,
      { actionId: id, targetId, hiddenBefore, opened, focus, trapped, closed, restored });
  }
  for (const [id, row] of Object.entries(config?.bindings ?? {})) {
    if (!row.pagination || !await active(id)) continue;
    if (meta.tabBindings.some((tab) => tab.end === end && meta.nodes.some((node) => node.domId === id && node.nodeId === tab.switch.id))) continue;
    const paging = row.pagination;
    const panels = paging.list
      ? await page.locator(idSelector(paging.list) + ' > [data-carousel-item]').evaluateAll((nodes) => nodes.map((node) => node.id))
      : paging.panels ?? [];
    const size = paging.list ? paging.perPage : 1;
    const visiblePanels = async () => {
      const found = [];
      for (const panel of panels) if (await active(panel)) found.push(panel);
      return found;
    };
    const count = Math.ceil(panels.length / size);
    if (count > 1) {
      const hit = await hitTarget(page, idSelector(id));
      const initial = await visiblePanels();
      const index = Math.floor(panels.indexOf(initial[0]) / size);
      const direction = hit.x >= 65 ? -1 : 1;
      const offset = -direction;
      const expectedIndex = (index + count + offset) % count;
      const expected = panels.slice(expectedIndex * size, (expectedIndex + 1) * size);
      if (hit.ok) {
        await page.mouse.move(hit.x, hit.y);
        await page.mouse.down();
        await page.mouse.move(hit.x + direction * 60, hit.y, { steps: 4 });
        await page.mouse.up();
      }
      const after = await visiblePanels();
      add('D08', screen.domId + ':' + id + ':drag', hit.ok && JSON.stringify(after) === JSON.stringify(expected), { hit, expected, after });
      if (paging.panels?.length > 1 && !meta.nodes.some((row) => row.panelState?.owner === id)) {
        await readyForCapture(page,idSelector(screen.domId));
        const expected = paging.kind === 'panels' && Array.isArray(paging.panels) && paging.panels.length > 1
          ? buildIndicatorExpectation({ meta, config, end, owner: id }) : null;
        const swipe = await auditTouchPages(page,page.context(),{ owner:id,id,ids:panels,perPage:size,pageCount:count },expected);
        for (const fact of await auditIndicators(page,id,expected)) add('D08',fact.id+':indicator:initial',fact.ok,fact);
        add('D08', id + ':touch:@initial',swipe.ok,swipe);
      }
    }
  }
}

export async function prepareInstanceCapture(page, reference) {
  const { activator, panelDomId, expectedScreenBox, siblingPanels, hiddenOverlays, capturePreconditions = [] } = reference;
  const screenshotOnly = new Set(capturePreconditions.map(({ opener }) => opener));
  const overlays = new Map();
  for (const overlay of [...hiddenOverlays, ...capturePreconditions]) {
    if (!overlays.has(overlay.opener)) overlays.set(overlay.opener,{ ...overlay, controls:[] });
    if (overlay.control) overlays.get(overlay.opener).controls.push(overlay);
  }
  const overlayProof = [];
  for (const [opener,{ container, controls }] of overlays) {
    const menu = page.locator(idSelector(container));
    const closed = await menu.count() === 1 && await menu.evaluate((el) => el.hidden && el.inert && !el.checkVisibility());
    if (!closed || !await hitTarget(page,idSelector(opener)).then(({ ok }) => ok)) throw new Error('隐藏例外缺关闭态或可点 opener：' + opener);
    for (const control of controls) {
      if (await page.locator(idSelector(control.control)).isVisible()) throw new Error('默认关闭态控制仍然可见：' + control.control);
    }
    await page.locator(idSelector(opener)).click();
    await readyForCapture(page,idSelector(reference.domId));
    for (const control of controls) {
      const locator = menu.locator(idSelector(control.control));
      const hit = await locator.count() === 1 && (await hitTarget(page,idSelector(control.control))).ok;
      if (!hit) throw new Error('展开后控制不可点：' + control.control);
      overlayProof.push({ ...control, closed:true, opened:true, hit:true });
    }
    if (!screenshotOnly.has(opener)) {
      await page.keyboard.press('Escape');
      await menu.waitFor({ state:'hidden' });
    }
  }
  if (!activator) return { overlayProof, panelProof:null };
  const owner = page.locator(idSelector(activator.owner));
  let touchProof;
  if (activator.kind === 'tab') {
    const hit = await hitTarget(page,idSelector(activator.opener));
    if (!hit.ok) throw new Error('变体 Tab 被遮挡：' + activator.opener);
    await page.mouse.click(hit.x,hit.y);
  } else {
    {
      const bounds = await owner.boundingBox();
      if (!bounds) throw new Error('分页控件没有可触达的轮播区域');
      const x = bounds.x + bounds.width * .7, y = bounds.y + bounds.height * .5;
      const distance = bounds.width * .35;
      const cdp = await page.context().newCDPSession(page);
      const send = (type,point) => cdp.send('Input.dispatchTouchEvent',{ type,touchPoints:point == null ? [] : [{x:point,y}] });
      try {
        await cdp.send('Emulation.setTouchEmulationEnabled',{ enabled:true });
        const steps = [];
        for (let i = 0; i < activator.index; i += 1) {
          await send('touchStart',x);
          await send('touchMove',x - distance/2);
          await send('touchMove',x - distance);
          await send('touchEnd');
          const movingTrack = await owner.locator('[data-moving-track]').count();
          await readyForCapture(page,idSelector(reference.domId));
          steps.push({ movingTrack });
        }
        if (!steps.length || steps.some(({ movingTrack }) => movingTrack !== 1)) throw new Error('面板触摸切换未观察到整轨过渡');
        touchProof = { owner:activator.owner, panel:panelDomId, steps };
      } finally { await cdp.detach(); }
    }
  }
  await readyForCapture(page,idSelector(reference.domId));
  const panel = page.locator(idSelector(panelDomId));
  const bounding = await panel.boundingBox();
  const box = bounding && [bounding.x,bounding.y,bounding.width,bounding.height];
  if (!box || box.some((value,index) => Math.abs(value - expectedScreenBox[index]) > .1)) {
    throw new Error('面板真实页面几何不符：' + panelDomId + ' ' + JSON.stringify(box));
  }
  const panelProof = await page.evaluate(({ panelDomId, siblingPanels, activator, box }) => {
    const node = document.getElementById(panelDomId);
    const states = siblingPanels.map((id) => {
      const sibling = document.getElementById(id);
      return [id, Boolean(sibling?.checkVisibility()), sibling?.hidden, sibling?.inert];
    });
    const selected = [...document.querySelectorAll('[role=tab][aria-selected=true]')]
      .filter((el) => el.dataset.tabGroup === activator.group && el.checkVisibility());
    const primary = activator.kind === 'tab' ? selected[0] : node;
    const rect = primary?.getBoundingClientRect();
    const hit = rect && document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2);
    return { box, states, selected:selected.map((el) => el.id),
      selectedKey:selected[0]?.dataset.contentKey ?? null, hit:Boolean(primary?.contains(hit)) };
  }, { panelDomId,siblingPanels,activator,box });
  if (!panelProof.hit || panelProof.states.some(([id,visible,hidden,inert]) => id === panelDomId ? !visible || hidden || inert : visible || !hidden || !inert)
    || activator.kind === 'tab' && (panelProof.selected.length !== 1 || panelProof.selectedKey !== activator.logicalKey)) {
    throw new Error('变体展开、互斥、选中或可点性不符：' + panelDomId + ' ' + JSON.stringify(panelProof));
  }
  return { overlayProof, panelProof, touchProof };
}

export async function captureInstancePanel(page, reference, proof) {
  const { panelDomId, panelSize } = reference;
  const panel = page.locator(idSelector(panelDomId));
  const id = idSelector(panelDomId);
  const style = await page.addStyleTag({ content:'html,body{background:transparent!important} body *{visibility:hidden!important}'
    + id + ',' + id + ' *{visibility:visible!important}' });
  try {
    const { x,y,width,height } = await panel.boundingBox();
    if ([x,y,width,height].some((value,index) => Math.abs(value-proof.box[index]) > .001)) throw new Error('隔离改变了面板几何');
    const stable = await page.evaluate(({ states,selected }) => states.every(([key,,hidden,inert]) => {
      const node = document.getElementById(key);
      return node?.hidden === hidden && node?.inert === inert;
    }) && selected.every((key) => document.getElementById(key)?.getAttribute('aria-selected') === 'true'),proof);
    if (!stable) throw new Error('隔离改变了面板选中态');
    return await page.screenshot({ omitBackground:true, scale:'css', clip:{ x:Math.floor(x),y:Math.floor(y),...panelSize } });
  } finally { await style.evaluate((el) => el.remove()); }
}

export async function auditTabMotion(page, screen, end, reduced) {
  await showScreen(page,end,screen.domId);
  return page.locator(idSelector(screen.domId)).evaluate((section,reduced) => {
    const visible = (node) => node.checkVisibility() && !node.closest('[hidden],[inert]');
    const groups = Map.groupBy([...section.querySelectorAll('[role=tab]')].filter(visible),(node) => node.dataset.tabGroup);
    return [...groups.values()].flatMap((tabs) => {
      const selected = tabs.find((tab) => tab.getAttribute('aria-selected') === 'true');
      const trigger = tabs.find((tab) => tab !== selected);
      if (!trigger) return [];
      trigger.click();
      const panel = document.getElementById(trigger.dataset.tabTarget);
      if (!panel || !visible(panel)) return [{id:trigger.id,ok:false}];
      const animations = panel.getAnimations({subtree:true}).filter((motion) => motion.effect?.target instanceof Element
        && visible(motion.effect.target) && Number.isFinite(motion.effect.getTiming().duration));
      const motion = animations.find((candidate) => candidate.effect.target === panel);
      const duration = motion?.effect.getTiming().duration;
      const read = (target) => {
        const style = getComputedStyle(target);
        return [style.opacity,style.transform];
      };
      let frames;
      if (motion && duration > 0) {
        motion.pause();
        frames = [0,duration/2,duration-1].map((time) => {
          motion.currentTime = time;
          return read(panel);
        });
        motion.finish();
      }
      const final = read(panel);
      const ok = reduced ? animations.length === 0 && final[0] === '1'
        : Boolean(frames && Number(frames[0][0]) < Number(frames[1][0]) && Number(frames[1][0]) < Number(frames[2][0])
          && frames[0][1] !== frames[1][1] && frames[1][1] !== frames[2][1]);
      return [{id:trigger.id,panel:panel.id,ok,reduced,duration:duration ?? 0,frames,final}];
    });
  },reduced);
}

// D02 位置断言：几何模型（scaledRect，与 D04 同一套）算出期望位置，与实测
// getBoundingClientRect 比对。判定设计为「错过半」：交集面积不足期望框 50% 才算红——
// 抓「在屏内但位置全错」（真稿 1 阶段联动标题偏 338px/日期条 x 应为 485 实为 0），
// 不为字体度量/亚像素/滚动偏移等厘米级差异误报（D04 像素闸继续管精排）。
// 只对几何可解的行判定：display:contents/隐藏/零尺寸/无设计框的跳过。
export function positionConsistent(expected, measured) {
  if (!expected || !measured || !(measured.w > 0) || !(measured.h > 0)) return { verdict: null };
  if (measured.display === 'contents' || measured.display === 'none') return { verdict: null };
  const ex = expected.w / 2 + 1e-9, ey = expected.h / 2 + 1e-9;
  const mx = measured.w / 2, my = measured.h / 2;
  const interX = Math.max(0, Math.min(expected.x + expected.w, measured.x + measured.w) - Math.max(expected.x, measured.x));
  const interY = Math.max(0, Math.min(expected.y + expected.h, measured.y + measured.h) - Math.max(expected.y, measured.y));
  const overlap = interX * interY;
  const area = expected.w * expected.h;
  const pass = overlap >= area * 0.5;
  return { verdict: pass ? true : false,
    detail: { expected: { x: Math.round(expected.x * 10) / 10, y: Math.round(expected.y * 10) / 10, w: Math.round(expected.w * 10) / 10, h: Math.round(expected.h * 10) / 10 },
      measured: { x: Math.round(measured.x * 10) / 10, y: Math.round(measured.y * 10) / 10, w: Math.round(measured.w * 10) / 10, h: Math.round(measured.h * 10) / 10 },
      overlapRatio: Math.round(overlap / area * 100) / 100 } };
}

const rotationHasPaint = (node) => {
  if (node?.role || node?.text?.characters?.trim()) return true;
  const style = node?.style ?? {};
  const fills = (style.fills ?? []).some((fill) => fill && fill.visible !== false);
  const stroke = (style.strokeWeight ?? 0) > 0 && Boolean(style.strokeColor);
  return fills || stroke;
};

function contractForStateEnd(dataContract, end) {
  if (!dataContract) return null;
  const fields = [];
  for (const field of dataContract.fields ?? []) {
    if (field?.bindingKind === 'state') {
      const locations = (field.locations ?? []).filter((location) => location?.end === end);
      if (!locations.length) continue;
      const mappingByEnd = Object.prototype.hasOwnProperty.call(field.mappingByEnd ?? {}, end)
        ? { [end]: field.mappingByEnd[end] } : undefined;
      fields.push({ ...field, locations, ...(mappingByEnd ? { mappingByEnd } : {}), ...(field.mapping !== undefined ? { mapping: field.mapping } : {}) });
    } else if (field?.bindingKind === 'list') {
      const locations = (field.locations ?? []).filter((location) => location?.end === end);
      const templateByEnd = Object.prototype.hasOwnProperty.call(field.templateByEnd ?? {}, end)
        ? { [end]: field.templateByEnd[end] } : undefined;
      if (!locations.length && !templateByEnd) continue;
      const slotsByEnd = Object.prototype.hasOwnProperty.call(field.slotsByEnd ?? {}, end)
        ? { [end]: field.slotsByEnd[end] } : undefined;
      fields.push({ ...field, locations, ...(templateByEnd ? { templateByEnd } : {}), ...(slotsByEnd ? { slotsByEnd } : {}) });
    } else if (field?.bindingKind === 'slots') {
      const slotsByEnd = Object.prototype.hasOwnProperty.call(field.slotsByEnd ?? {}, end)
        ? { [end]: field.slotsByEnd[end] } : undefined;
      fields.push({ ...field, ...(slotsByEnd ? { slotsByEnd } : {}) });
    }
  }
  return { ...dataContract, fields };
}

export function buildRotationExpectations({ inventory, end, metaNodes = [], assets = [], viewport, baseLanguage = null,
  dataContract = null, provedStateHosts = null, inventories = null }) {
  const declaredStateHosts = (() => {
    if (Array.isArray(provedStateHosts)) return provedStateHosts.filter((host) => !host?.end || host.end === end);
    if (!dataContract) return [];
    const full = inventories && inventories[end] ? inventories : null;
    const contract = full ? dataContract : contractForStateEnd(dataContract, end);
    return proveStateHosts({ inventories: full ?? { [end]: inventory }, dataContract: contract })
      .filter((host) => host.end === end);
  })();
  const nodeSlug = (node) => (node?.role ?? 'panel') + '-'
    + createHash('sha256').update(JSON.stringify([end, node?.scope, node?.id]), 'utf8').digest('hex').slice(0, 16);
  const allNodes = allNodesOf(inventory);
  const byKey = new Map(allNodes.map((node) => [geometryKey(node), node]));
  const index = buildGeometryIndex(inventory);
  const assetByNode = new Map();
  for (const asset of (assets ?? []).filter((item) => !item.end || item.end === end)) {
    if (asset?.nodeId) assetByNode.set(asset.nodeId, asset);
  }
  const wholeAssetBakes = (node) => {
    const asset = assetByNode.get(node.id);
    if (!asset) return false;
    const box = node.pageBox ?? node.box;
    if (!asset.box || !box) return true;
    return Math.abs(asset.box.x - box.x) <= 1 && Math.abs(asset.box.y - box.y) <= 1
      && Math.abs(asset.box.w - box.w) <= 1 && Math.abs(asset.box.h - box.h) <= 1;
  };
  const endMeta = metaNodes.filter((item) => item.end === end);
  const metaKeys = new Set(endMeta.map((row) => geometryKey({ scope: row.scope ?? 'page', id: row.nodeId })));
  const isLiveText = (node) => node?.role === 'copy' || node?.type === 'TEXT' || node?.text?.characters !== undefined;
  const relations = (inventory.relations ?? []).filter((row) => row?.status === 'determined' && row.kind === 'instance-uses-variant');
  const variantsBySet = new Map();
  for (const set of inventory.attachments?.componentSets ?? []) {
    const ids = new Set([...(set.variants ?? []).map((item) => item.id),
      ...(set.nodes ?? []).filter((item) => item.type === 'COMPONENT').map((item) => item.id)]);
    variantsBySet.set(String(set.id), ids);
  }
  const relationSetMatches = (relation, setId) => {
    const to = relation?.to;
    if (!to || relation?.status !== 'determined' || relation.kind !== 'instance-uses-variant') return false;
    const scopeSet = typeof to.scope === 'string' && to.scope.startsWith('component-set:')
      ? to.scope.slice('component-set:'.length) : null;
    if (to.componentSetId !== undefined && to.componentSetId !== null && String(to.componentSetId) !== setId) return false;
    if (scopeSet && scopeSet !== setId) return false;
    if (String(to.componentSetId ?? '') !== setId && scopeSet !== setId) return false;
    const variantIds = variantsBySet.get(setId);
    return Boolean(variantIds && variantIds.has(to.id));
  };
  const ownersBySet = new Map();
  for (const relation of relations) {
    const to = relation.to;
    if (!to) continue;
    const setId = to.componentSetId ?? (typeof to.scope === 'string' && to.scope.startsWith('component-set:')
      ? to.scope.slice('component-set:'.length) : null);
    if (!setId || !relationSetMatches(relation, setId)) continue;
    const owner = byKey.get(geometryKey({ scope: relation.from?.scope ?? 'page', id: relation.from?.id }));
    if (!owner || owner.type !== 'INSTANCE') continue;
    const owners = ownersBySet.get(setId) ?? new Map();
    owners.set(geometryKey(owner), owner);
    ownersBySet.set(setId, owners);
  }
  const parentNode = (node) => node?.parentId !== undefined && node?.parentId !== null
    ? byKey.get(geometryKey({ scope: node.scope ?? 'page', id: node.parentId })) : null;
  const ancestorIdsOf = (node) => {
    const out = [];
    const seen = new Set();
    let current = parentNode(node);
    while (current && !seen.has(current.id)) {
      seen.add(current.id);
      out.push(current.id);
      current = parentNode(current);
    }
    return out;
  };
  const isDescendantOf = (node, ancestorId) => Boolean(node && ancestorId
    && (node.parentId === ancestorId || (node.ancestorIds ?? []).includes(ancestorId) || ancestorIdsOf(node).includes(ancestorId)));
  const sameNumber = (left, right, tolerance = 1e-6) => Number.isFinite(left) && Number.isFinite(right)
    && Math.abs(left - right) <= tolerance;
  const findScreen = (node) => {
    const seen = new Set();
    for (let current = node; current && !seen.has(current.id); ) {
      if (current.role === 'sec') return current;
      seen.add(current.id);
      current = byKey.get(geometryKey({ scope: node.scope ?? 'page', id: current.parentId }))
        ?? [...(current.ancestorIds ?? [])].reverse().map((id) => byKey.get(geometryKey({ scope: node.scope ?? 'page', id }))).find(Boolean);
    }
    return null;
  };
  const findScreenForRow = (row, source) => {
    if (row.module) {
      const sectionMeta = endMeta.find((item) => item.role === 'sec' && item.nodeId === row.module);
      const section = byKey.get(geometryKey({ scope: sectionMeta?.scope ?? 'page', id: row.module }));
      if (section) return section;
    }
    return findScreen(source);
  };
  const foreignLanguage = (node) => {
    const seen = new Set();
    let current = node;
    while (current && !seen.has(current.id)) {
      if (Array.isArray(current.langs) && current.langs.length && baseLanguage && !current.langs.includes(baseLanguage)) return true;
      seen.add(current.id);
      current = byKey.get(geometryKey({ scope: node.scope ?? 'page', id: current.parentId }))
        ?? [...(current.ancestorIds ?? [])].reverse().map((id) => byKey.get(geometryKey({ scope: node.scope ?? 'page', id }))).find(Boolean);
    }
    return false;
  };
  const issue = (row, reason, detail = {}) => ({
    domId: row.domId ?? null, scope: row.scope ?? 'page', nodeId: row.nodeId, reason, ...detail,
  });
  const componentSetsById = new Map((inventory.attachments?.componentSets ?? []).map((set) => [String(set.id), set]));
  const componentIdToSet = new Map();
  for (const set of componentSetsById.values()) {
    const setId = String(set.id);
    for (const variant of set.variants ?? []) {
      componentIdToSet.set(String(variant.id), { setId, variantId: String(variant.id) });
      for (const node of variant.nodes ?? []) {
        if (node?.type === 'COMPONENT') componentIdToSet.set(String(node.id), { setId, variantId: String(node.id) });
      }
    }
    for (const node of set.nodes ?? []) {
      if (node?.type === 'COMPONENT' && variantsBySet.get(setId)?.has(node.id)) {
        componentIdToSet.set(String(node.id), { setId, variantId: String(node.id) });
      }
    }
  }
  const potentialOwnersBySet = new Map();
  for (const node of allNodes) {
    if (!node || node.type !== 'INSTANCE' || node.componentId === undefined || node.componentId === null) continue;
    const mapped = componentIdToSet.get(String(node.componentId));
    if (!mapped) continue;
    const owners = potentialOwnersBySet.get(mapped.setId) ?? new Map();
    owners.set(geometryKey(node), node);
    potentialOwnersBySet.set(mapped.setId, owners);
  }
  const variantValuesMap = (variant) => new Map([
    ...variantPropertyPairs(variant?.name ?? '').map(({ key, value }) => [variantPropertyName(key), String(value)]),
    ...Object.entries(variant?.componentProperties ?? {}).map(([key, value]) => [variantPropertyName(key), String(variantPropertyRaw(value))]),
  ]);
  const stateRequestCache = new Map();
  const declaredHostsFor = (owner, setId) => declaredStateHosts.filter((host) => host.end === end
    && ((host.hostRef?.id === owner.id && (!host.hostRef?.scope || host.hostRef.scope === (owner.scope ?? 'page')))
      || (String(host.componentSetId) === String(setId) && host.leafField && owner?.params?.state === host.leafField)));
  const stateRequestFor = (owner, setId) => {
    const cacheKey = geometryKey(owner) + '\0' + String(setId ?? '');
    if (stateRequestCache.has(cacheKey)) return stateRequestCache.get(cacheKey);
    const properties = new Set();
    const wanted = [];
    let toggle = false;
    let fromBinding = false;
    const addMapping = (mapping) => {
      if (!mapping || typeof mapping !== 'object') return;
      if (mapping.property !== undefined && mapping.property !== null) properties.add(variantPropertyName(mapping.property));
      for (const value of Object.values(mapping.values ?? {})) if (value !== undefined && value !== null) wanted.push(String(value));
    };
    const binding = owner?.bindings?.state?.mapping;
    if (binding && typeof binding === 'object') {
      fromBinding = true;
      addMapping(binding);
    }
    if (owner?.params?.state) {
      for (const host of declaredHostsFor(owner, setId)) addMapping(host.mapping);
    }
    // 声明式宿主即使没有 bindings/action，也按 C2 请求表登记其映射与值。
    for (const host of declaredHostsFor(owner, setId)) {
      if (host.hostRef?.id === owner.id && (!host.hostRef?.scope || host.hostRef.scope === (owner.scope ?? 'page'))) addMapping(host.mapping);
      else if (owner?.params?.state && host.leafField === owner.params.state) addMapping(host.mapping);
    }
    for (const node of allNodes) {
      const action = node?.action;
      if (!action || !['set-state', 'toggle-state'].includes(action.type)) continue;
      const targets = action.targets ?? (action.target ? [action.target] : []);
      if (!targets.some((target) => target && (target.id ?? target) === owner.id
        && ((target.scope ?? owner.scope ?? 'page') === (owner.scope ?? 'page')))) continue;
      if (action.property !== undefined && action.property !== null) properties.add(variantPropertyName(action.property));
      if (action.type === 'toggle-state') toggle = true;
      else if (action.value !== undefined && action.value !== null) wanted.push(String(action.value));
    }
    const property = properties.size === 1 ? [...properties][0] : (properties.size > 1 ? '__conflict__' : null);
    const inferredVariantIds = new Set();
    if (!(fromBinding || properties.size > 0 || wanted.length > 0 || toggle)) {
      // 直接调用模型未传 dataContract 时，声明式宿主仍可由 C2 实际渲染的该 owner 投影 trace 反推请求面。
      const ownerOccurrences = occurrencesForOwner(owner);
      const suffixes = ownerOccurrences.length
        ? ownerOccurrences.map((occurrence) => '-' + occurrence.ownerDomId)
        : ['-' + nodeSlug(owner)];
      for (const traceRow of endMeta) {
        if (traceRow?.scope !== `component-set:${setId}` || typeof traceRow.domId !== 'string') continue;
        if (!suffixes.some((suffix) => traceRow.domId.endsWith(suffix))) continue;
        const traceSource = byKey.get(geometryKey({ scope: traceRow.scope, id: traceRow.nodeId }));
        if (!traceSource) continue;
        const ownersInChain = ancestorIdsOf(traceSource).filter((id) => variantsBySet.get(String(setId))?.has(id));
        if (ownersInChain.length === 1) inferredVariantIds.add(ownersInChain[0]);
      }
    }
    const result = { requested: fromBinding || properties.size > 0 || wanted.length > 0 || toggle || inferredVariantIds.size > 0,
      property, wanted, toggle, conflictProperty: properties.size > 1, inferredVariantIds };
    stateRequestCache.set(cacheKey, result);
    return result;
  };
  const statePlanCache = new Map();
  const stateFacePlanFor = (owner, setId) => {
    const cacheKey = geometryKey(owner) + '\0' + setId;
    if (statePlanCache.has(cacheKey)) return statePlanCache.get(cacheKey);
    const request = stateRequestFor(owner, setId);
    const set = componentSetsById.get(String(setId));
    if (!request.requested || request.conflictProperty || !set) { statePlanCache.set(cacheKey, null); return null; }
    const ownerRelation = relations.find((relation) => relation.from?.id === owner.id
      && (relation.from?.scope ?? 'page') === (owner.scope ?? 'page') && relationSetMatches(relation, setId));
    const initialVariantId = ownerRelation?.to?.id ?? componentIdToSet.get(String(owner.componentId))?.variantId ?? null;
    const initialDef = (set.variants ?? []).find((variant) => variant.id === initialVariantId);
    if (!initialDef) { statePlanCache.set(cacheKey, null); return null; }
    const axes = Object.entries(set.componentPropertyDefinitions ?? {}).filter(([, definition]) => definition?.type === 'VARIANT');
    let axisEntries = request.property
      ? axes.filter(([key]) => variantPropertyName(key) === variantPropertyName(request.property)) : [];
    if (!axisEntries.length) {
      axisEntries = axes.filter(([, definition]) => definition.variantOptions?.length === 2
        && request.wanted.every((value) => definition.variantOptions.includes(value)));
    }
    if (axisEntries.length !== 1 && axes.length === 1) axisEntries = axes;
    if (axisEntries.length !== 1) { statePlanCache.set(cacheKey, null); return null; }
    const [axisKey, axisDefinition] = axisEntries[0];
    const propertyName = variantPropertyName(axisKey);
    const rawOptions = (axisDefinition.variantOptions ?? []).map(String);
    const rawOf = (face) => rawOptions.includes(face) ? face
      : rawOptions.find((option) => option.trim().toLowerCase() === String(face).trim().toLowerCase());
    const initialValues = variantValuesMap(initialDef);
    const initialRaw = initialValues.get(propertyName);
    // 仅登记实际请求的面（mapping/action 请求值 + 初始面）；toggle-state 与 C2 一致画同轴全部状态。
    // 未传 dataContract 的直接调用按 C2 实际渲染的投影 trace 只推断实际存在的面。
    const inferredFaces = request.inferredVariantIds?.size
      ? [...request.inferredVariantIds].map((variantId) => {
        const variantDef = (set.variants ?? []).find((variant) => variant.id === variantId);
        return variantDef ? variantValuesMap(variantDef).get(propertyName) : null;
      }).filter((face) => face !== undefined && face !== null).map(String) : [];
    const faceValues = [...new Set([...request.wanted, ...(initialRaw !== undefined ? [String(initialRaw)] : []),
      ...(request.toggle ? rawOptions : []), ...inferredFaces])];
    const faces = new Map();
    const variantToFace = new Map();
    for (const face of faceValues) {
      if (faces.has(face)) continue;
      const raw = rawOf(face);
      if (typeof raw !== 'string') continue;
      const candidates = (set.variants ?? []).filter((variant) => {
        const properties = variantValuesMap(variant);
        if (properties.get(propertyName) !== raw) return false;
        return axes.every(([otherKey]) => {
          const otherName = variantPropertyName(otherKey);
          return otherName === propertyName
            || (properties.has(otherName) && properties.get(otherName) === initialValues.get(otherName));
        });
      });
      if (candidates.length !== 1) continue;
      const variantDef = candidates[0];
      const variantRoot = byKey.get(geometryKey({ scope: `component-set:${setId}`, id: variantDef.id }));
      if (!variantRoot) continue;
      faces.set(face, { face, variantId: variantDef.id, variantRoot, variantDef });
      variantToFace.set(variantDef.id, face);
    }
    const plan = faces.size ? { faces, variantToFace, initialFace: initialRaw !== undefined ? String(initialRaw) : null, property: propertyName, setId } : null;
    statePlanCache.set(cacheKey, plan);
    return plan;
  };
  const ownerTraceRowsFor = (owner, ownerDomId = null) => owner
    ? endMeta.filter((item) => (item.scope ?? 'page') === (owner.scope ?? 'page') && item.nodeId === owner.id
      && (ownerDomId === null || item.domId === ownerDomId)) : [];
  const panelClueFor = (owner, setId, row = null) => {
    if (!owner) return false;
    if (owner.role === 'switch') return true;
    if ((owner.pagination?.panels ?? []).some((panel) => variantsBySet.get(setId)?.has(panel?.id ?? panel))) return true;
    const traces = ownerTraceRowsFor(owner);
    if (traces.length === 1 && traces[0].domId && endMeta.some((item) => item.panelState?.owner === traces[0].domId)) return true;
    return Boolean(row?.panelOwnerDomId && row.panelOwnerDomId === traces[0]?.domId);
  };

  const identityLinear = () => ({ a: 1, b: 0, c: 0, d: 1 });
  const affineLinear = (matrix) => ({ a: matrix.a, b: matrix.b, c: matrix.c, d: matrix.d });
  const affineCornersBox = (world, size) => {
    const corners = localCorners(size).map((point) => applyAffine(world, point.x, point.y));
    const xs = corners.map((point) => point.x), ys = corners.map((point) => point.y);
    return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
  };
  const occurrenceNodeSize = (node, entry) => {
    if (entry?.transformed) return entry.size;
    const box = node.pageBox ?? node.box;
    return resolveLocalSize(node, box, identityLinear());
  };
  const canonicalPath = (value) => String(value ?? '').split(';').map((part) => part.replace(/^I/, '')).join(';');
  const canonicalPageCandidates = (owner, source, occurrence = null) => {
    if (!owner || !source) return [];
    const rootOwner = occurrence ? occurrence.rootPageOwner : owner;
    const lookupScope = rootOwner?.scope ?? owner.scope ?? 'page';
    const prefix = occurrence ? occurrence.mirrorPrefix : canonicalPath(owner.id);
    const sourcePath = canonicalPath(source.id);
    const fullPath = prefix && sourcePath.startsWith(prefix + ';') ? sourcePath : canonicalPath(prefix + ';' + sourcePath);
    const modalRootId = lookupScope.startsWith('modal:') ? lookupScope.slice('modal:'.length) : null;
    const seen = new Set();
    const found = [];
    for (const node of allNodes) {
      if (!node || (node.scope ?? 'page') !== lookupScope || node.id === owner.id) continue;
      const id = String(node.id ?? '');
      if (!id.startsWith('I')) continue;
      if (canonicalPath(id) !== fullPath) continue;
      if (rootOwner && !isDescendantOf(node, rootOwner.id)) continue;
      if (modalRootId) {
        if (!(rootOwner.id === modalRootId || isDescendantOf(rootOwner, modalRootId))) continue;
        const nodeInModal = node.id === modalRootId || isDescendantOf(node, modalRootId);
        if (!nodeInModal) continue;
      }
      // 同 scope 重复镜像必须保留给歧义判定，不能去重取首条。
      found.push(node);
    }
    return found;
  };
  const ownerMapHas = (maps, owner) => {
    const key = geometryKey(owner);
    return maps.some((map) => {
      if (!map) return false;
      if (map.has?.(key)) return true;
      for (const inner of map.values()) if (inner?.has?.(key)) return true;
      return false;
    });
  };
  const ownerSetEntriesFor = (owner) => [...ownersBySet.entries()]
    .filter(([, map]) => map.has(geometryKey(owner)));
  const renderedVariantIdsForOwner = (owner, setId, occurrence) => {
    const variantIds = variantsBySet.get(setId) ?? new Set();
    if (owner.role === 'dropmenu') {
      const onOff = [...variantIds].filter((variantId) => {
        const node = byKey.get(geometryKey({ scope: `component-set:${setId}`, id: variantId }));
        const state = String(node?.name ?? '').split('=').at(-1).trim().toLowerCase();
        return state === 'on' || state === 'off';
      });
      return onOff.length ? onOff : [...variantIds];
    }
    const statePlan = stateFacePlanFor(owner, setId);
    if (statePlan) return [...statePlan.faces.values()].map((item) => item.variantId).filter((id) => variantIds.has(id));
    if (panelClueFor(owner, setId, null)) {
      const ownerDomIds = occurrence ? [occurrence.ownerDomId] : ownerTraceRowsFor(owner).map((item) => item.domId).filter(Boolean);
      const panelVariantIds = [...new Set([
        ...(owner.pagination?.panels ?? []).map((panel) => panel?.id ?? panel).filter(Boolean),
        ...endMeta.filter((item) => item.panelState && ownerDomIds.includes(item.panelState.owner))
          .map((item) => item.nodeId).filter(Boolean),
      ])].filter((variantId) => variantIds.has(variantId));
      return panelVariantIds.length ? panelVariantIds : [...variantIds];
    }
    return [];
  };
  const occurrenceList = new Map();
  const occurrenceByOwnerDom = new Map();
  const rootOccurrenceIds = new Set();
  const occurrencesForOwner = (owner) => occurrenceList.get(geometryKey(owner)) ?? [];
  const addOccurrence = (occurrence) => {
    const ownerKey = geometryKey(occurrence.owner);
    const list = occurrenceList.get(ownerKey) ?? [];
    list.push(occurrence);
    occurrenceList.set(ownerKey, list);
    const domKey = ownerKey + '\0' + occurrence.ownerDomId;
    const byDom = occurrenceByOwnerDom.get(domKey) ?? [];
    byDom.push(occurrence);
    occurrenceByOwnerDom.set(domKey, byDom);
  };
  const expandOccurrence = (occurrence, ancestry) => {
    const owner = occurrence.owner;
    for (const [setId] of ownerSetEntriesFor(owner)) {
      for (const variantId of renderedVariantIdsForOwner(owner, setId, occurrence)) {
        const variantRoot = byKey.get(geometryKey({ scope: `component-set:${setId}`, id: variantId }));
        if (!variantRoot) continue;
        const variantBox = variantRoot.pageBox ?? variantRoot.box;
        const nestedOwners = allNodes.filter((node) => node?.type === 'INSTANCE'
          && node.scope === `component-set:${setId}` && isDescendantOf(node, variantId)
          && ownerMapHas([ownersBySet, potentialOwnersBySet], node));
        for (const nested of nestedOwners) {
          const nestedDomId = nodeSlug(nested) + '-' + occurrence.ownerDomId;
          const pathKey = geometryKey(nested) + '\0' + nestedDomId + '\0' + variantId;
          if (ancestry.has(pathKey)) continue;
          const variantEntry = index.get(geometryKey({ scope: `component-set:${setId}`, id: variantId }));
          const nestedEntry = index.get(geometryKey(nested));
          if (!variantEntry || !nestedEntry) continue;
          const nestedWorld = multiplyAffine(occurrence.world,
            multiplyAffine(invertAffine(variantEntry.world), nestedEntry.world));
          const nestedSize = occurrenceNodeSize(nested, nestedEntry);
          const pageBox = nestedSize ? affineCornersBox(nestedWorld, nestedSize) : null;
          const nextAncestry = new Set(ancestry);
          nextAncestry.add(pathKey);
          const mirrorPrefix = occurrence.mirrorPrefix + ';' + canonicalPath(nested.id);
          const nestedTransformed = Boolean(occurrence.transformed) || Boolean(variantEntry.transformed)
            || Boolean(nestedEntry.transformed) || !isIdentityLinear(affineLinear(nestedWorld));
          const nestedDomOrigin = occurrence.domOrigin ? {
            x: occurrence.domOrigin.x + (nested.parentBox?.x ?? (nested.pageBox?.x ?? nested.box?.x ?? 0) - variantBox.x),
            y: occurrence.domOrigin.y + (nested.parentBox?.y ?? (nested.pageBox?.y ?? nested.box?.y ?? 0) - variantBox.y),
          } : null;
          const nestedOccurrence = {
            ...occurrence,
            owner: nested,
            ownerDomId: nestedDomId,
            parent: occurrence,
            parentVariantId: variantId,
            world: nestedWorld,
            transformed: nestedTransformed,
            domOrigin: nestedDomOrigin,
            pageBox,
            mirrorPrefix,
            ancestry: nextAncestry,
          };
          addOccurrence(nestedOccurrence);
          expandOccurrence(nestedOccurrence, nextAncestry);
        }
      }
    }
  };
  for (const node of allNodes) {
    if (node?.type !== 'INSTANCE') continue;
    const scope = node.scope ?? 'page';
    if (scope !== 'page' && !String(scope).startsWith('modal:')) continue;
    if (!ownerMapHas([ownersBySet, potentialOwnersBySet], node)) continue;
    const ownerEntry = index.get(geometryKey(node));
    const world = ownerEntry?.world ?? {
      ...identityLinear(),
      e: Number.isFinite(node.pageBox?.x) ? node.pageBox.x : (node.box?.x ?? 0),
      f: Number.isFinite(node.pageBox?.y) ? node.pageBox.y : (node.box?.y ?? 0),
    };
    const ownerSize = occurrenceNodeSize(node, ownerEntry);
    const occurrence = {
      owner: node,
      ownerDomId: nodeSlug(node),
      world,
      transformed: Boolean(ownerEntry?.transformed) || !isIdentityLinear(affineLinear(world)),
      pageBox: ownerSize ? affineCornersBox(world, ownerSize) : (node.pageBox ?? node.box ?? null),
      domOrigin: { x: node.pageBox?.x ?? node.box?.x ?? 0, y: node.pageBox?.y ?? node.box?.y ?? 0 },
      parent: null,
      rootPageOwner: node,
      mirrorPrefix: canonicalPath(node.id),
      ancestry: new Set(),
    };
    rootOccurrenceIds.add(geometryKey(node) + '\0' + occurrence.ownerDomId);
    addOccurrence(occurrence);
    expandOccurrence(occurrence, new Set());
  }
  const mirrorNodeForOccurrence = (occurrence) => {
    if (!occurrence?.parent) return null;
    const rootOwner = occurrence.rootPageOwner;
    const lookupScope = rootOwner?.scope ?? occurrence.owner?.scope ?? 'page';
    const modalRootId = lookupScope.startsWith('modal:') ? lookupScope.slice('modal:'.length) : null;
    if (modalRootId && !(rootOwner.id === modalRootId || isDescendantOf(rootOwner, modalRootId))) return null;
    const matches = [];
    for (const node of allNodes) {
      if (!node || (node.scope ?? 'page') !== lookupScope || !String(node.id).startsWith('I')) continue;
      if (canonicalPath(node.id) !== occurrence.mirrorPrefix) continue;
      if (!isDescendantOf(node, rootOwner.id)) continue;
      if (modalRootId && !(node.id === modalRootId || isDescendantOf(node, modalRootId))) continue;
      matches.push(node);
    }
    return matches.length === 1 ? matches[0] : null;
  };
  const stateHostAttrForOccurrence = (owner, occurrence) => {
    const mirror = mirrorNodeForOccurrence(occurrence);
    const declared = declaredStateHosts.find((host) => host.declared && host.end === end
      && (host.hostRef?.id === owner.id
        || (mirror && host.hostRef?.id === mirror.id)
        || String(host.hostRef?.id ?? '').endsWith(';' + String(owner.id).replace(/^I/, ''))));
    if (declared) return declared.hostRef.id;
    if (occurrence.parent && mirror?.bindings?.state) return mirror.id;
    return owner.id;
  };
  const expectedStateDomId = (source, occurrence) => nodeSlug(source) + '-' + occurrence.ownerDomId;
  const instanceGeometryFor = (owner, variantRoot, source, occurrence = null) => {
    const ownerEntry = index.get(geometryKey(owner));
    const variantEntry = index.get(geometryKey(variantRoot));
    const masterEntry = index.get(geometryKey(source));
    if (!variantEntry || !masterEntry) throw new Error('缺少实例几何');
    const ownerWorld = occurrence?.world ?? ownerEntry?.world;
    const variantWorld = variantEntry.world;
    const masterWorld = masterEntry.world;
    if (!ownerWorld || !variantWorld || !masterWorld) throw new Error('实例几何缺少世界变换');
    const masterBox = source.pageBox ?? source.box;
    const masterSize = masterEntry.transformed ? masterEntry.size : resolveLocalSize(source, masterBox, identityLinear());
    if (!masterSize) throw new Error('实例几何缺少局部尺寸');
    const world = multiplyAffine(ownerWorld, multiplyAffine(invertAffine(variantWorld), masterWorld));
    const linear = affineLinear(world);
    const corners = localCorners(masterSize).map((point) => applyAffine(world, point.x, point.y));
    const center = applyAffine(world, masterSize.w / 2, masterSize.h / 2);
    const xs = corners.map((point) => point.x), ys = corners.map((point) => point.y);
    const box = { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
    const ownerRotated = Boolean(occurrence?.transformed)
      || !isIdentityLinear(affineLinear(ownerWorld))
      || !isIdentityLinear(affineLinear(variantWorld))
      || Boolean(variantEntry.transformed);
    return { ownerRotated, world, linear, size: masterSize, corners, center, box };
  };

  const resolveMetaRow = (row) => {
    const key = geometryKey({ scope: row.scope ?? 'page', id: row.nodeId });
    const source = byKey.get(key);
    if (!source || source.role === 'sec' || !isLiveText(source) || wholeAssetBakes(source)) {
      return { source, claim: null, issues: [] };
    }
    const componentScope = typeof row.scope === 'string' && row.scope.startsWith('component-set:');
    if (!componentScope) return { source, claim: null, issues: [] };
    const masterEntry = index.get(key);
    const setId = String(row.scope).slice('component-set:'.length);
    const relevantOwners = ownersBySet.get(setId);
    const potentialOwners = potentialOwnersBySet.get(setId);
    const moduleFilter = (owner) => !row.module || (owner.ancestorIds ?? []).includes(row.module) || ancestorIdsOf(owner).includes(row.module);
    const allRelevantOwners = relevantOwners ? [...relevantOwners.values()] : [];
    const moduleOwners = allRelevantOwners.filter(moduleFilter);
    const scopedOwners = row.module && moduleOwners.length ? moduleOwners : allRelevantOwners;
    const allPotentialOwners = potentialOwners ? [...potentialOwners.values()] : [];
    const potentialModuleOwners = allPotentialOwners.filter(moduleFilter);
    const scopedPotentialOwners = row.module && potentialModuleOwners.length ? potentialModuleOwners : allPotentialOwners;
    // 预判该目标是否属于旋转投影：按真实 occurrence 世界变换/投影区分，
    // 不能用同集任意 owner 一票通过（会误标无旋转兄弟），也不能仅看 trace 字段（删/伪造会漏检）。
    if (!masterEntry?.transformed) {
      const rotationCandidates = [...new Set([...scopedOwners, ...scopedPotentialOwners])];
      const occurrenceStates = [];
      for (const candidateOwner of rotationCandidates) {
        const ownerEntry = index.get(geometryKey(candidateOwner));
        const directRotated = Boolean(ownerEntry?.transformed && !isIdentityLinear(ownerEntry.linear));
        const occurrences = occurrencesForOwner(candidateOwner);
        if (!occurrences.length) {
          occurrenceStates.push({ owner: candidateOwner, occurrence: null, transformed: directRotated });
          continue;
        }
        for (const occurrence of occurrences) {
          occurrenceStates.push({ owner: candidateOwner, occurrence,
            transformed: Boolean(occurrence.transformed) || directRotated });
        }
      }
      const rotated = occurrenceStates.filter((item) => item.transformed);
      const unrotated = occurrenceStates.filter((item) => !item.transformed);
      if (!rotated.length) return { source, claim: null, issues: [] };
      if (unrotated.length) {
        const rotatedDomIds = new Set(rotated.filter((item) => item.occurrence)
          .map((item) => expectedStateDomId(source, item.occurrence)));
        const unrotatedDomIds = new Set(unrotated.filter((item) => item.occurrence)
          .map((item) => expectedStateDomId(source, item.occurrence)));
        const rowDomId = typeof row.domId === 'string' ? row.domId : null;
        if (rowDomId && unrotatedDomIds.has(rowDomId) && !rotatedDomIds.has(rowDomId)) {
          return { source, claim: null, issues: [] };
        }
      }
    }
    const issues = [];
    const addIssue = (reason, detail = {}) => issues.push(issue(row, reason, detail));
    if (!relevantOwners || !relevantOwners.size) {
      return { source, claim: null, issues: [issue(row, 'instance-owner-relation-missing', { setId })] };
    }
    const hidden = row.hiddenOverlay && typeof row.hiddenOverlay === 'object' ? row.hiddenOverlay : null;
    const variantIds = variantsBySet.get(setId) ?? new Set();
    const masterVariants = ancestorIdsOf(source).filter((id) => variantIds.has(id));
    const variantId = masterVariants.length === 1 ? masterVariants[0] : null;
    if (!variantId) addIssue(masterVariants.length > 1 ? 'instance-variant-chain-ambiguous' : 'instance-variant-parent-missing', { setId });
    const variantRoot = variantId ? byKey.get(geometryKey({ scope: row.scope, id: variantId })) : null;
    if (!variantRoot) addIssue('instance-variant-root-missing', { setId, variantId });
    if (variantId && !isDescendantOf(source, variantId)) addIssue('instance-variant-chain-mismatch', { setId, variantId });

    // 由 B3 owner 实际角色/状态请求/面板线索与变体状态决定真实模式，不按 trace 字段分流。
    const ownerNodes = scopedOwners;
    const panelSignal = typeof row.panelOwnerDomId === 'string' && row.panelOwnerDomId.trim().length > 0;
    const variantState = String(variantRoot?.name ?? '').split('=').at(-1).trim().toLowerCase();
    const ownerModes = new Set();
    for (const candidateOwner of ownerNodes) {
      if (candidateOwner.role === 'dropmenu') { ownerModes.add('dropmenu'); continue; }
      if (stateFacePlanFor(candidateOwner, setId)) { ownerModes.add('state'); continue; }
      if (panelClueFor(candidateOwner, setId, row)) { ownerModes.add('panel'); continue; }
      ownerModes.add('unknown');
    }
    let mode = null;
    if (ownerModes.size === 1) {
      const ownerMode = [...ownerModes][0];
      if (ownerMode === 'dropmenu') {
        if (variantState === 'on') mode = 'overlay';
        else if (variantState === 'off') mode = 'inline';
        else if (hidden) mode = 'overlay';
        else if (panelSignal) mode = 'panel';
        else mode = 'inline';
      } else if (ownerMode === 'state' || ownerMode === 'panel') {
        mode = ownerMode;
      } else {
        addIssue('instance-owner-mode-ambiguous', { setId });
        mode = 'unknown';
      }
    } else {
      addIssue('instance-owner-mode-ambiguous', { setId });
      mode = 'unknown';
    }
    let owner = null;
    let ownerDomId = null;
    let ownerOccurrence = null;
    let ownerMeta = null;
    let panelTrace = null;
    let containerId = null;
    let openerId = null;
    let stateFaceValue = null;
    let stateHostAttr = null;
    let statePlan = null;
    if (mode === 'overlay') {
      if (row.panelOwnerDomId) addIssue('instance-mode-mismatch', { setId, mode });
      if (!hidden) addIssue('instance-overlay-missing', { setId });
      else {
        if (!hidden.ownerNodeId) addIssue('instance-overlay-owner-missing', { setId });
        if (!hidden.variantNodeId) addIssue('instance-overlay-variant-missing', { setId });
        else if (variantId && hidden.variantNodeId !== variantId) addIssue('instance-overlay-variant-mismatch', { setId, variantId });
        if (!hidden.container || !hidden.opener) addIssue('instance-overlay-container-missing', { setId });
      }
      const ownerId = hidden?.ownerNodeId ?? null;
      if (ownerId) {
        const matchingRelations = relations.filter((relation) => relation.from?.id === ownerId && relationSetMatches(relation, setId));
        const scopes = [...new Set(matchingRelations.map((relation) => relation.from?.scope ?? 'page'))];
        const preferredScope = row.sourceScope && scopes.includes(row.sourceScope) ? row.sourceScope
          : scopes.includes('page') ? 'page' : scopes[0];
        if (preferredScope) owner = byKey.get(geometryKey({ scope: preferredScope, id: ownerId })) ?? null;
        if (!owner) owner = allNodes.find((node) => node.id === ownerId && node.type === 'INSTANCE') ?? null;
        if (!owner) addIssue('instance-owner-node-missing', { ownerId });
        else {
          if (owner.type !== 'INSTANCE') addIssue('instance-owner-not-instance', { ownerId });
          if (owner.role !== 'dropmenu') addIssue('instance-owner-role-mismatch', { ownerId });
          if (!matchingRelations.some((relation) => (relation.from?.scope ?? 'page') === (owner.scope ?? 'page'))) {
            addIssue('instance-owner-relation-missing', { ownerId });
          }
          if (owner.componentId && !variantIds.has(owner.componentId)) addIssue('instance-owner-component-mismatch', { ownerId });
        }
      }
      const ownerTraces = owner ? endMeta.filter((item) => (item.scope ?? 'page') === (owner.scope ?? 'page') && item.nodeId === owner.id) : [];
      if (owner && !ownerTraces.length) addIssue('instance-owner-trace-missing', { ownerId: owner.id });
      if (owner && ownerTraces.length > 1) addIssue('instance-owner-trace-ambiguous', { ownerId: owner.id });
      ownerMeta = ownerTraces[0] ?? null;
      ownerDomId = ownerMeta?.domId ?? null;
      containerId = hidden?.container ?? null;
      openerId = hidden?.opener ?? null;
    } else if (mode === 'inline') {
      if (hidden) addIssue('instance-mode-mismatch', { setId, mode });
      if (row.panelOwnerDomId) addIssue('instance-mode-mismatch', { setId, mode });
      let ownerCandidates = scopedOwners;
      if (row.sourceNodeId && row.sourceScope) {
        const withMirror = ownerCandidates.filter((candidateOwner) => canonicalPageCandidates(candidateOwner, source)
          .some((candidate) => candidate.id === row.sourceNodeId && (candidate.scope ?? 'page') === row.sourceScope));
        if (withMirror.length === 1) ownerCandidates = withMirror;
        else if (withMirror.length > 1) { addIssue('instance-owner-ambiguous', { setId }); ownerCandidates = []; }
      }
      if (ownerCandidates.length !== 1) {
        addIssue(ownerCandidates.length > 1 ? 'instance-owner-ambiguous' : 'instance-owner-missing', { setId });
      } else {
        owner = ownerCandidates[0];
        if (owner.role !== 'dropmenu') addIssue('instance-owner-role-mismatch', { ownerId: owner.id });
        const matchingRelations = relations.filter((relation) => relation.from?.id === owner.id
          && (relation.from?.scope ?? 'page') === (owner.scope ?? 'page') && relationSetMatches(relation, setId));
        if (!matchingRelations.length) addIssue('instance-owner-relation-missing', { ownerId: owner.id });
        if (owner.componentId && !variantIds.has(owner.componentId)) addIssue('instance-owner-component-mismatch', { ownerId: owner.id });
        const ownerTraces = endMeta.filter((item) => (item.scope ?? 'page') === (owner.scope ?? 'page') && item.nodeId === owner.id);
        if (ownerTraces.length !== 1) {
          addIssue(ownerTraces.length > 1 ? 'instance-owner-trace-ambiguous' : 'instance-owner-trace-missing', { ownerId: owner.id });
        } else {
          ownerMeta = ownerTraces[0];
          ownerDomId = ownerMeta.domId ?? null;
          containerId = ownerDomId;
        }
        openerId = null;
      }
    } else if (mode === 'state') {
      if (hidden) addIssue('instance-mode-mismatch', { setId, mode });
      if (row.panelState) addIssue('instance-mode-mismatch', { setId, mode });
      const moduleForOccurrence = (occurrence) => {
        const rootOwner = occurrence.rootPageOwner;
        const viaAncestors = [...(rootOwner.ancestorIds ?? []), ...ancestorIdsOf(rootOwner)]
          .find((id) => byKey.get(geometryKey({ scope: rootOwner.scope ?? 'page', id }))?.role === 'sec');
        if (viaAncestors) return viaAncestors;
        if (rootOwner.role === 'sec') return rootOwner.id;
        return null;
      };
      const stateCandidates = [];
      const requestedOwners = ownerNodes.filter((candidateOwner) => stateFacePlanFor(candidateOwner, setId)?.variantToFace?.has(variantId));
      // 只登记实际请求的状态面；同集其他未请求面即使被 C2 画出也不进入 D02 门禁。
      if (!requestedOwners.length) return { source, claim: null, issues: [] };
      for (const candidateOwner of requestedOwners) {
        const plan = stateFacePlanFor(candidateOwner, setId);
        for (const occurrence of occurrencesForOwner(candidateOwner)) {
          if (expectedStateDomId(source, occurrence) !== row.domId) continue;
          const expectedModule = moduleForOccurrence(occurrence);
          if (row.module && expectedModule && row.module !== expectedModule) continue;
          stateCandidates.push({ owner: candidateOwner, occurrence, plan });
        }
      }
      if (stateCandidates.length === 0) {
        addIssue('state-owner-projection-mismatch', { setId, variantId });
      }
      if (stateCandidates.length !== 1) {
        addIssue(stateCandidates.length > 1 ? 'instance-owner-ambiguous' : 'instance-owner-missing', { setId });
      } else {
        owner = stateCandidates[0].owner;
        ownerOccurrence = stateCandidates[0].occurrence;
        statePlan = stateCandidates[0].plan;
        if (!statePlan?.variantToFace?.has(variantId)) addIssue('state-face-unrequested', { setId, variantId });
        else stateFaceValue = statePlan.variantToFace.get(variantId);
        const matchingRelations = relations.filter((relation) => relation.from?.id === owner.id
          && (relation.from?.scope ?? 'page') === (owner.scope ?? 'page') && relationSetMatches(relation, setId));
        if (!matchingRelations.length) addIssue('instance-owner-relation-missing', { ownerId: owner.id });
        if (owner.componentId && !variantIds.has(owner.componentId)) addIssue('instance-owner-component-mismatch', { ownerId: owner.id });
        const ownerTraces = ownerTraceRowsFor(owner, ownerOccurrence.ownerDomId);
        if (ownerTraces.length !== 1) {
          addIssue(ownerTraces.length > 1 ? 'state-host-trace-ambiguous' : 'state-host-trace-missing', { ownerId: owner.id });
        } else if (typeof ownerTraces[0].domId !== 'string' || !ownerTraces[0].domId.trim()) {
          addIssue('state-host-trace-missing', { ownerId: owner.id });
        } else {
          ownerMeta = ownerTraces[0];
          ownerDomId = ownerMeta.domId;
          stateHostAttr = stateHostAttrForOccurrence(owner, ownerOccurrence);
          if (row.panelOwnerDomId && ownerMeta.panelOwnerDomId !== row.panelOwnerDomId) {
            addIssue('instance-mode-mismatch', { setId, mode });
          }
        }
        containerId = null;
        openerId = null;
      }
    } else if (mode === 'panel') {
      if (hidden) addIssue('instance-mode-mismatch', { setId, mode });
      const panelOwnerDomId = typeof row.panelOwnerDomId === 'string' && row.panelOwnerDomId.trim().length > 0
        ? row.panelOwnerDomId.trim() : null;
      if (!panelOwnerDomId) addIssue('panel-owner-trace-missing', { setId });
      else {
        const ownerTraces = endMeta.filter((item) => item.end === end && item.domId === panelOwnerDomId);
        if (ownerTraces.length !== 1) {
          addIssue(ownerTraces.length > 1 ? 'panel-owner-trace-ambiguous' : 'panel-owner-trace-missing', { setId, panelOwnerDomId });
        } else {
          const trace = ownerTraces[0];
          const ownerNode = byKey.get(geometryKey({ scope: trace.scope ?? 'page', id: trace.nodeId }));
          if (!ownerNode || ownerNode.type !== 'INSTANCE') addIssue('panel-owner-node-missing', { setId, panelOwnerDomId });
          else {
            owner = ownerNode;
            if (owner.role === 'dropmenu') addIssue('instance-owner-role-mismatch', { ownerId: owner.id });
            const matchingRelations = relations.filter((relation) => relation.from?.id === owner.id
              && (relation.from?.scope ?? 'page') === (owner.scope ?? 'page') && relationSetMatches(relation, setId));
            if (!matchingRelations.length) addIssue('instance-owner-relation-missing', { ownerId: owner.id });
            if (owner.componentId && !variantIds.has(owner.componentId)) addIssue('instance-owner-component-mismatch', { ownerId: owner.id });
            ownerMeta = trace;
            ownerDomId = panelOwnerDomId;
          }
        }
        const panelTraces = endMeta.filter((item) => item.end === end && item.scope === row.scope && item.panelState
          && item.panelState.owner === panelOwnerDomId && item.nodeId === variantId);
        if (panelTraces.length !== 1) {
          addIssue(panelTraces.length > 1 ? 'panel-trace-ambiguous' : 'panel-trace-missing', { setId, panelOwnerDomId, variantId });
        } else {
          panelTrace = panelTraces[0];
          if (typeof panelTrace.domId !== 'string' || !panelTrace.domId.trim()) addIssue('panel-container-missing', { setId, panelOwnerDomId });
          else containerId = panelTrace.domId;
          if (panelTrace.panelOwnerDomId && panelTrace.panelOwnerDomId !== panelOwnerDomId) {
            addIssue('panel-owner-mismatch', { setId, panelOwnerDomId });
          }
        }
      }
    }

    if (!ownerOccurrence && owner) {
      const exactOccurrences = ownerDomId ? occurrenceByOwnerDom.get(geometryKey(owner) + '\0' + ownerDomId) ?? [] : [];
      if (exactOccurrences.length === 1) ownerOccurrence = exactOccurrences[0];
      else {
        const candidates = occurrencesForOwner(owner);
        ownerOccurrence = candidates.find((item) => !item.parent)
          ?? (candidates.length === 1 ? candidates[0] : null);
      }
    }
    const ownerBox = ownerOccurrence?.pageBox ?? (owner ? (owner.pageBox ?? owner.box) : null);
    const variantBox = variantRoot ? (variantRoot.pageBox ?? variantRoot.box) : null;
    const masterBox = source.pageBox ?? source.box;
    let derivedBox = null;
    let instanceGeom = null;
    if (owner && variantRoot && source && ownerBox && variantBox && masterBox) {
      try {
        instanceGeom = instanceGeometryFor(owner, variantRoot, source, ownerOccurrence);
      } catch {
        addIssue('instance-geometry-invalid', { ownerId: owner.id, variantId });
      }
      if (instanceGeom) derivedBox = instanceGeom.box;
    }
    const boxMatches = (box, rowBox) => Boolean(rowBox) && ['x', 'y', 'w', 'h']
      .every((side) => sameNumber(rowBox[side], box[side], 0.5));
    if (!derivedBox) addIssue('instance-derived-box-missing', { ownerId: owner?.id, variantId });
    else if (!boxMatches(derivedBox, row.pageDesignBox)) {
      addIssue('instance-pagebox-mismatch', { ownerId: owner?.id, variantId });
    }
    if (mode === 'panel' && panelTrace && ownerBox && variantBox) {
      const panelOrigin = ownerOccurrence?.domOrigin ?? { x: ownerBox.x, y: ownerBox.y };
      const expectedPanelBox = { x: panelOrigin.x, y: panelOrigin.y, w: variantBox.w, h: variantBox.h };
      if (!panelTrace.pageDesignBox || ['x', 'y', 'w', 'h'].some((side) => !sameNumber(panelTrace.pageDesignBox[side], expectedPanelBox[side], 0.5))) {
        addIssue('panel-pagebox-mismatch', { setId, panelOwnerDomId: ownerDomId });
      }
    }

    let candidate = null;
    if (owner && variantId) {
      const canonical = canonicalPageCandidates(owner, source, mode === 'state' ? ownerOccurrence : null);
      if (canonical.length > 1) addIssue('instance-source-ambiguous', { ownerId: owner.id });
      else if (canonical.length === 1) candidate = canonical[0];
      const hasRowSource = Boolean(row.sourceNodeId && row.sourceScope);
      if (candidate) {
        const nestedOccurrence = Boolean(ownerOccurrence?.parent);
        if (!hasRowSource) {
          if (!nestedOccurrence) addIssue('instance-source-trace-missing', { ownerId: owner.id });
        } else {
          if (candidate.id !== row.sourceNodeId) addIssue('instance-source-trace-mismatch', { ownerId: owner.id });
          if ((candidate.scope ?? 'page') !== row.sourceScope) addIssue('instance-source-trace-mismatch', { ownerId: owner.id });
        }
        if (candidate.type !== source.type || (candidate.role ?? null) !== (source.role ?? null)) addIssue('instance-source-child-mismatch', { ownerId: owner.id });
        const candidateOwnerId = ownerOccurrence?.rootPageOwner?.id ?? owner.id;
        if (!isDescendantOf(candidate, candidateOwnerId)) addIssue('instance-source-parent-mismatch', { ownerId: owner.id });
        const candidateBox = candidate.pageBox ?? candidate.box;
        if (!candidateBox || !['x', 'y', 'w', 'h'].every((side) => Number.isFinite(candidateBox[side]))) {
          addIssue('instance-source-box-missing', { ownerId: owner.id });
        } else if (derivedBox && ['x', 'y', 'w', 'h'].some((side) => !sameNumber(candidateBox[side], derivedBox[side], 0.5))) {
          addIssue('instance-source-pagebox-mismatch', { ownerId: owner.id });
        }
        const masterSize = source.localSize, pageSize = candidate.localSize;
        if (masterSize || pageSize) {
          if (!masterSize || !pageSize || !sameNumber(masterSize.w, pageSize.w, 0.01) || !sameNumber(masterSize.h, pageSize.h, 0.01)) {
            addIssue('instance-geometry-size-mismatch', { ownerId: owner.id });
          }
        }
        if (!sameNumber(Number(source.rotation ?? 0), Number(candidate.rotation ?? 0), 1e-6)) {
          addIssue('instance-geometry-rotation-mismatch', { ownerId: owner.id });
        }
        if (instanceGeom?.ownerRotated) {
          try {
            const mirrorEntry = index.get(geometryKey(candidate));
            const mirrorLinear = mirrorEntry?.linear;
            const maxLinearError = mirrorLinear ? Math.max(
              Math.abs(mirrorLinear.a - instanceGeom.linear.a), Math.abs(mirrorLinear.b - instanceGeom.linear.b),
              Math.abs(mirrorLinear.c - instanceGeom.linear.c), Math.abs(mirrorLinear.d - instanceGeom.linear.d)) : Infinity;
            if (!(maxLinearError <= 1e-4)) addIssue('instance-mirror-geometry-mismatch', { ownerId: owner.id });
          } catch {
            addIssue('instance-mirror-geometry-mismatch', { ownerId: owner.id });
          }
        }
      } else if (hasRowSource || mode === 'panel') {
        addIssue('instance-source-missing', { ownerId: owner.id });
      }
    }
    if (!ownerDomId && (mode === 'overlay' || mode === 'panel')) addIssue('instance-owner-trace-missing', { ownerId: owner?.id ?? null });
    if (issues.length) return { source, claim: null, issues };
    const ownerRotated = Boolean(instanceGeom?.ownerRotated);
    const sourceBox = instanceGeom?.box ?? derivedBox ?? candidate?.pageBox ?? candidate?.box;
    const pageKey = candidate
      ? geometryKey(candidate)
      : mode === 'state'
        ? 'expanded\0' + end + '\0' + geometryKey(owner) + '\0' + (ownerOccurrence?.ownerDomId ?? ownerDomId ?? '') + '\0' + variantId + '\0' + key
        : 'expanded\0' + end + '\0' + geometryKey(owner) + '\0' + variantId + '\0' + key;
    const entryKey = candidate ? geometryKey(candidate) : key;
    return {
      source,
      issues: [],
      claim: {
        end, domId: row.domId, scope: row.scope ?? 'page', nodeId: row.nodeId, mode,
        ownerId: owner.id, ownerScope: owner.scope ?? 'page', ownerKey: geometryKey(owner),
        rootOwnerId: ownerOccurrence?.rootPageOwner?.id ?? owner.id,
        rootOwnerScope: ownerOccurrence?.rootPageOwner?.scope ?? owner.scope ?? 'page',
        ownerDomId, ownerProjection: ownerOccurrence ? ownerOccurrence.parent?.ownerDomId ?? null : null,
        variantId, setId, masterKey: key,
        pageKey, pageNodeId: candidate?.id ?? null, pageScope: candidate?.scope ?? null, entryKey,
        sourceBox: { x: sourceBox.x, y: sourceBox.y, w: sourceBox.w, h: sourceBox.h },
        containerId, openerId, requiresContainer: mode !== 'inline' && mode !== 'state' || Boolean(containerId), requiresOpener: mode === 'overlay',
        containerIsOwner: mode === 'inline',
        stateFaceValue, stateHostAttr,
        stateHostValues: statePlan ? [...statePlan.faces.keys()] : null,
        stateInitialFace: statePlan?.initialFace ?? null,
        ownerRotated,
        linear: ownerRotated ? { a: instanceGeom.linear.a, b: instanceGeom.linear.b, c: instanceGeom.linear.c, d: instanceGeom.linear.d } : null,
        size: ownerRotated ? { w: instanceGeom.size.w, h: instanceGeom.size.h } : null,
      },
    };
  };
  const rawClaims = [];
  const issues = [];
  for (const row of endMeta) {
    const resolved = resolveMetaRow(row);
    if (resolved.claim) rawClaims.push(resolved.claim);
    issues.push(...resolved.issues);
  }
  const claimsByPageKey = new Map();
  for (const claim of rawClaims) {
    const list = claimsByPageKey.get(claim.pageKey) ?? [];
    list.push(claim);
    claimsByPageKey.set(claim.pageKey, list);
  }
  const invalidClaims = new Set();
  for (const [pageKey, list] of claimsByPageKey) {
    if (list.length > 1) {
      for (const claim of list) {
        invalidClaims.add(claim);
        issues.push({ domId: claim.domId, scope: claim.scope, nodeId: claim.nodeId, pageKey, reason: 'instance-claim-duplicate' });
      }
    }
    if (metaKeys.has(pageKey)) {
      for (const claim of list) {
        if (invalidClaims.has(claim)) continue;
        invalidClaims.add(claim);
        issues.push({ domId: claim.domId, scope: claim.scope, nodeId: claim.nodeId, pageKey, reason: 'instance-page-trace-duplicate' });
      }
    }
  }
  const claims = rawClaims.filter((claim) => !invalidClaims.has(claim));
  const claimByDom = new Map(claims.map((claim) => [claim.domId, claim]));
  const findModalRoot = (source) => {
    const seen = new Set();
    let current = source;
    while (current && !seen.has(current.id)) {
      if (current.role === 'modal') return current;
      seen.add(current.id);
      current = parentNode(current);
    }
    return null;
  };
  const stageScreen = allNodes.find((node) => node.role === 'sec' && !String(node.scope ?? '').startsWith('modal:'));
  const expectedOf = (row) => {
    const key = geometryKey({ scope: row.scope ?? 'page', id: row.nodeId });
    const source = byKey.get(key);
    if (!source || source.role === 'sec') return null;
    if (!isLiveText(source) || wholeAssetBakes(source)) return null;
    const componentScope = typeof row.scope === 'string' && row.scope.startsWith('component-set:');
    const claim = claimByDom.get(row.domId) ?? null;
    if (componentScope && !claim) return null;
    const modalScope = typeof row.scope === 'string' && row.scope.startsWith('modal:');
    let box = null;
    let linear = null;
    let geometrySource = source;
    if (claim) {
      box = claim.sourceBox;
      if (claim.ownerRotated) {
        linear = claim.linear;
        geometrySource = source;
      } else if (claim.pageNodeId) {
        const pageEntry = index.get(claim.pageKey);
        if (!pageEntry?.transformed) return null;
        linear = pageEntry.linear;
        geometrySource = byKey.get(claim.pageKey) ?? source;
      } else {
        const ownerEntry = index.get(claim.ownerKey);
        const masterEntry = index.get(claim.masterKey ?? key);
        if (!masterEntry?.transformed) return null;
        linear = ownerEntry ? multiplyLinear(ownerEntry.linear, masterEntry.linear) : masterEntry.linear;
        geometrySource = source;
      }
    } else {
      const entry = index.get(key);
      if (!entry?.transformed) return null;
      linear = entry.linear;
      if (modalScope) {
        const sourceBox = source.pageBox;
        const validSourceBox = Boolean(sourceBox)
          && ['x', 'y', 'w', 'h'].every((side) => Number.isFinite(sourceBox[side]))
          && sourceBox.w > 0 && sourceBox.h > 0;
        if (!validSourceBox) {
          issues.push(issue(row, sourceBox ? 'modal-sourcebox-invalid' : 'modal-sourcebox-missing', { scope: row.scope ?? 'page' }));
          return null;
        }
        if (row.designBox && ['x', 'y', 'w', 'h'].some((side) => !sameNumber(row.designBox[side], sourceBox[side], 0.5))) {
          issues.push(issue(row, 'modal-sourcebox-mismatch', { scope: row.scope ?? 'page' }));
          return null;
        }
        box = { x: sourceBox.x, y: sourceBox.y, w: sourceBox.w, h: sourceBox.h };
      } else {
        // 普通 page-scope 旋转文本只信同版 B3 源框；trace.pageDesignBox 不得自证。
        const sourceBox = source.pageBox;
        const validSourceBox = Boolean(sourceBox)
          && ['x', 'y', 'w', 'h'].every((side) => Number.isFinite(sourceBox[side]))
          && sourceBox.w > 0 && sourceBox.h > 0;
        if (!validSourceBox) {
          issues.push(issue(row, sourceBox ? 'page-sourcebox-invalid' : 'page-sourcebox-missing', { scope: row.scope ?? 'page' }));
          return null;
        }
        if (row.pageDesignBox && ['x', 'y', 'w', 'h'].some((side) => !sameNumber(row.pageDesignBox[side], sourceBox[side], 0.5))) {
          issues.push(issue(row, 'page-sourcebox-mismatch', { scope: row.scope ?? 'page' }));
          return null;
        }
        box = { x: sourceBox.x, y: sourceBox.y, w: sourceBox.w, h: sourceBox.h };
      }
    }
    if (!box || !(box.w > 0 && box.h > 0)) return null;
    let scale, origin, screenBox, screenId, screenDomId = null, originKind = null, modalDomId = null, coordinateKind = 'screen';
    const claimOwnerScope = claim?.rootOwnerScope ?? claim?.ownerScope;
    const claimModalScope = claimOwnerScope && String(claimOwnerScope).startsWith('modal:') ? claimOwnerScope : null;
    if ((modalScope && !claim) || claimModalScope) {
      const modalRoot = modalScope && !claim ? findModalRoot(source)
        : (allNodes.find((node) => node?.role === 'modal' && (node.scope ?? 'page') === claimModalScope)
          ?? findModalRoot(byKey.get(claim.ownerKey)));
      if (!modalRoot) {
        issues.push(issue(row, 'modal-root-missing', { scope: row.scope }));
        return null;
      }
      const rootMetas = endMeta.filter((item) => (item.scope ?? 'page') === (modalRoot.scope ?? 'page')
        && item.role === 'modal' && item.nodeId === modalRoot.id);
      const nonEmpty = rootMetas.filter((item) => typeof item.domId === 'string' && item.domId.trim().length > 0);
      const uniqueDomIds = new Set(nonEmpty.map((item) => item.domId));
      if (rootMetas.length !== 1 || nonEmpty.length !== 1 || uniqueDomIds.size !== 1) {
        issues.push(issue(row, nonEmpty.length === 0 ? 'modal-root-trace-missing' : 'modal-root-trace-ambiguous',
          { scope: row.scope, rootId: modalRoot.id, rootTraceCount: rootMetas.length }));
        return null;
      }
      const rootBox = modalRoot.pageBox ?? modalRoot.box;
      const stageBox = stageScreen?.box ?? stageScreen?.pageBox;
      if (!rootBox || !stageBox) return null;
      scale = viewportScale({ end, designBox: stageBox, box: stageBox }, viewport);
      origin = { x: Number.isFinite(rootBox.x) ? rootBox.x : 0, y: Number.isFinite(rootBox.y) ? rootBox.y : 0 };
      screenBox = rootBox;
      screenId = modalRoot.id;
      coordinateKind = 'modal';
      originKind = 'modal';
      modalDomId = nonEmpty[0].domId;
    } else {
      const screen = findScreenForRow(row, source);
      screenBox = screen?.pageBox ?? screen?.box;
      if (!screenBox) return null;
      scale = viewportScale({ end, designBox: screenBox, box: screenBox }, viewport);
      origin = { x: Number.isFinite(screenBox.x) ? screenBox.x : 0, y: Number.isFinite(screenBox.y) ? screenBox.y : 0 };
      screenId = screen.id;
      originKind = 'screen';
      const screenMeta = row.module ? endMeta.find((item) => item.role === 'sec' && item.nodeId === row.module) : null;
      screenDomId = screenMeta?.domId ?? null;
    }
    const linearSource = geometrySource;
    const size = claim?.ownerRotated ? claim.size : resolveLocalSize(linearSource, box, linear);
    const world = computeWorldTransform(linear, size, box);
    const corners = localCorners(size).map((point) => {
      const placed = applyAffine(world, point.x, point.y);
      return { x: (placed.x - origin.x) * scale, y: (placed.y - origin.y) * scale };
    });
    return {
      key, end, scope: row.scope ?? 'page', nodeId: row.nodeId, domId: row.domId, role: source.role ?? null,
      mode: 'css', size: { w: size.w * scale, h: size.h * scale }, designSize: size,
      linear: { a: world.a, b: world.b, c: world.c, d: world.d },
      corners, scale, screenId, screenBox, screenDomId, originKind, modalDomId, coordinateKind,
    };
  };
  const byDom = new Map();
  for (const row of endMeta) {
    const expected = expectedOf(row);
    if (expected) byDom.set(row.domId, expected);
  }
  const expectedMap = new Map();
  for (const node of allNodes) {
    if (!node || typeof node.scope === 'string' && node.scope.startsWith('component-set:')) continue;
    if (!isLiveText(node) || wholeAssetBakes(node)) continue;
    if (foreignLanguage(node)) continue;
    if (node.role === 'sec' || node.visible === false || node.designVisible === false) continue;
    if (['ref', 'invisible', 'slice-child', 'fixed-asset-child'].includes(node.why)) continue;
    const key = geometryKey(node);
    const entry = index.get(key);
    if (!entry?.transformed) continue;
    expectedMap.set(key, { key, scope: node.scope ?? 'page', nodeId: node.id, role: node.role ?? null, hasMeta: metaKeys.has(key) });
  }
  const registrationOwnersBySet = new Map();
  for (const sourceMap of [ownersBySet, potentialOwnersBySet]) {
    for (const [setId, ownerMap] of sourceMap) {
      const merged = registrationOwnersBySet.get(setId) ?? new Map();
      for (const [ownerKey, owner] of ownerMap) merged.set(ownerKey, owner);
      registrationOwnersBySet.set(setId, merged);
    }
  }
  for (const [setId, ownerMap] of registrationOwnersBySet) {
    const variantIds = variantsBySet.get(setId) ?? new Set();
    for (const owner of ownerMap.values()) {
      const ownerEntry = index.get(geometryKey(owner));
      const ownerRotated = Boolean(ownerEntry?.transformed && !isIdentityLinear(ownerEntry.linear));
      const statePlan = stateFacePlanFor(owner, setId);
      const targets = [];
      let ownerMode = 'panel';
      let faceValue = null;
      if (owner.role === 'dropmenu') {
        ownerMode = 'dropmenu';
        const onOff = [...variantIds].filter((variantId) => {
          const node = byKey.get(geometryKey({ scope: `component-set:${setId}`, id: variantId }));
          const state = String(node?.name ?? '').split('=').at(-1).trim().toLowerCase();
          return state === 'on' || state === 'off';
        });
        for (const variantId of (onOff.length ? onOff : [...variantIds])) targets.push({ variantId, face: null });
      } else if (statePlan) {
        ownerMode = 'state';
        for (const [face, item] of statePlan.faces) targets.push({ variantId: item.variantId, face });
      } else if (panelClueFor(owner, setId, null)) {
        ownerMode = 'panel';
        const ownerDomIds = ownerTraceRowsFor(owner).map((item) => item.domId).filter(Boolean);
        const panelVariantIds = [...new Set([
          ...(owner.pagination?.panels ?? []).map((panel) => panel?.id ?? panel).filter(Boolean),
          ...endMeta.filter((item) => item.panelState && ownerDomIds.includes(item.panelState.owner))
            .map((item) => item.nodeId).filter(Boolean),
        ])].filter((variantId) => variantIds.has(variantId));
        for (const variantId of (panelVariantIds.length ? panelVariantIds : [...variantIds])) targets.push({ variantId, face: null });
      } else {
        continue;
      }
      for (const { variantId, face } of targets) {
        const variantRoot = byKey.get(geometryKey({ scope: `component-set:${setId}`, id: variantId }));
        if (!variantRoot) continue;
        const occurrenceListForOwner = ownerMode === 'state' ? occurrencesForOwner(owner) : [null];
        if (ownerMode === 'state' && !occurrenceListForOwner.length) continue;
        for (const occurrence of occurrenceListForOwner) {
          for (const node of allNodes) {
            if (node.scope !== `component-set:${setId}` || !isLiveText(node) || wholeAssetBakes(node)) continue;
            if (node.role === 'sec' || node.visible === false || node.designVisible === false) continue;
            if (['ref', 'invisible', 'slice-child', 'fixed-asset-child'].includes(node.why)) continue;
            if (foreignLanguage(node) || !isDescendantOf(node, variantId)) continue;
            const nodeKey = geometryKey(node);
            const entry = index.get(nodeKey);
            if (!entry?.transformed && !ownerRotated && !occurrence?.transformed) continue;
            const canonical = canonicalPageCandidates(owner, node, occurrence);
            const candidate = canonical.length === 1 ? canonical[0] : null;
            const key = candidate
              ? geometryKey(candidate)
              : ownerMode === 'state' && occurrence
                ? 'expanded\0' + end + '\0' + geometryKey(owner) + '\0' + occurrence.ownerDomId + '\0' + variantId + '\0' + nodeKey
                : 'expanded\0' + end + '\0' + geometryKey(owner) + '\0' + variantId + '\0' + nodeKey;
            const existing = expectedMap.get(key);
            if (existing) {
              Object.assign(existing, { ownerId: owner.id, ownerDomId: occurrence?.ownerDomId ?? existing.ownerDomId ?? null,
                variantId, expanded: true, mode: ownerMode, face: face ?? null });
              continue;
            }
            expectedMap.set(key, { key, scope: node.scope ?? 'page', nodeId: node.id, role: node.role ?? null,
              ownerId: owner.id, ownerDomId: occurrence?.ownerDomId ?? null,
              variantId, expanded: true, mode: ownerMode, face: face ?? null,
              hasMeta: candidate ? metaKeys.has(key) : false });
          }
        }
      }
    }
  }
  const expectedTargets = [...expectedMap.values()];
  return { byDom, expectedTargets, index, claims, issues };
}

export function judgeRotationGeometry(expected, measured) {
  if (!expected) return { verdict: null };
  if (!measured || !measured.localSize || !(measured.localSize.w > 0) || !(measured.localSize.h > 0)) {
    return { verdict: false, detail: { mode: expected.mode, reason: 'missing-or-zero', expectedSize: expected.size } };
  }
  if (expected.originKind && measured.originKind !== expected.originKind) {
    return { verdict: false, detail: { mode: expected.mode, reason: 'origin-kind-mismatch',
      expectedOriginKind: expected.originKind, measuredOriginKind: measured.originKind ?? null } };
  }
  const modalExpected = expected.originKind === 'modal' || expected.coordinateKind === 'modal';
  if (modalExpected) {
    if (typeof expected.modalDomId !== 'string' || !expected.modalDomId.trim()) {
      return { verdict: false, detail: { mode: expected.mode, reason: 'modal-root-id-missing',
        expectedModalDomId: expected.modalDomId ?? null } };
    }
    if (typeof measured.modalId !== 'string' || !measured.modalId.trim() || measured.modalId !== expected.modalDomId) {
      return { verdict: false, detail: { mode: expected.mode, reason: 'modal-root-mismatch',
        expectedModalDomId: expected.modalDomId, measuredModalId: measured.modalId ?? null } };
    }
  } else if (expected.modalDomId && measured.modalId !== expected.modalDomId) {
    return { verdict: false, detail: { mode: expected.mode, reason: 'modal-root-mismatch',
      expectedModalDomId: expected.modalDomId, measuredModalId: measured.modalId ?? null } };
  }
  const cornerErrors = expected.corners.map((corner, index) => {
    const actual = measured.corners?.[index];
    if (!actual) return { index, dx: null, dy: null };
    return { index, dx: Math.abs(actual.x - corner.x), dy: Math.abs(actual.y - corner.y) };
  });
  const maxCornerDx = Math.max(...cornerErrors.map((item) => item.dx ?? Infinity));
  const maxCornerDy = Math.max(...cornerErrors.map((item) => item.dy ?? Infinity));
  const sizeDx = Math.abs(measured.localSize.w - expected.size.w);
  const sizeDy = Math.abs(measured.localSize.h - expected.size.h);
  const linearError = Math.max(
    Math.abs(measured.linear.a - expected.linear.a), Math.abs(measured.linear.b - expected.linear.b),
    Math.abs(measured.linear.c - expected.linear.c), Math.abs(measured.linear.d - expected.linear.d));
  const tolerance = 1 + 1e-6;
  const ok = Number.isFinite(maxCornerDx) && Number.isFinite(maxCornerDy)
    && maxCornerDx <= tolerance && maxCornerDy <= tolerance
    && sizeDx <= tolerance && sizeDy <= tolerance && linearError <= 0.05;
  const round = (value) => Number.isFinite(value) ? Math.round(value * 100) / 100 : null;
  return {
    verdict: ok,
    detail: ok ? null : {
      mode: expected.mode,
      maxCornerError: { x: round(maxCornerDx), y: round(maxCornerDy) },
      sizeError: { x: round(sizeDx), y: round(sizeDy) },
      linearError: round(linearError),
      expectedSize: { w: round(expected.size.w), h: round(expected.size.h) },
      measuredSize: { w: round(measured.localSize.w), h: round(measured.localSize.h) },
      expectedCorners: expected.corners.map((point) => ({ x: round(point.x), y: round(point.y) })),
      measuredCorners: (measured.corners ?? []).map((point) => ({ x: round(point.x), y: round(point.y) })),
      expectedLinear: expected.linear,
      measuredLinear: measured.linear,
    },
  };
}

export async function collectRotationClaimDomFacts(page, claims = []) {
  return page.evaluate((items) => {
    const idCounts = new Map();
    for (const node of document.querySelectorAll('[id]')) idCounts.set(node.id, (idCounts.get(node.id) ?? 0) + 1);
    const visibilityProbeByHost = new Map();
    const scratchStyle = document.createElement('div').style;
    return items.map((claim) => {
      const node = document.getElementById(claim.domId);
      const container = claim.containerId ? document.getElementById(claim.containerId) : null;
      const opener = claim.openerId ? document.getElementById(claim.openerId) : null;
      const owner = claim.ownerDomId ? document.getElementById(claim.ownerDomId) : null;
      let inContainer = false;
      for (let current = node; current; current = current.parentElement) {
        if (container && current === container) { inContainer = true; break; }
      }
      let state = null;
      if (claim.mode === 'state') {
        const stateHosts = [...document.querySelectorAll('[data-state-host]')];
        const hostEl = claim.ownerDomId ? document.getElementById(claim.ownerDomId) : null;
        const hostCount = stateHosts.filter((host) => host.id === claim.ownerDomId).length;
        const face = node?.closest('.variant-face[data-variant-value]') ?? node?.closest('[data-variant-value]') ?? null;
        const faceParent = face?.parentElement ?? null;
        const nearestHost = face?.closest('[data-state-host]') ?? node?.closest('[data-state-host]') ?? null;
        const directFaces = hostEl
          ? [...hostEl.children].filter((child) => child.classList.contains('variant-face') && child.hasAttribute('data-variant-value'))
          : [];
        const matchingFaces = directFaces.filter((child) => child.getAttribute('data-variant-value') === claim.stateFaceValue);
        let insideFace = false;
        for (let current = node; current; current = current.parentElement) {
          if (face && current === face) { insideFace = true; break; }
        }
        const visibilityOptions = { checkVisibilityCSS: true, visibilityProperty: true, checkOpacity: true };
        const isVisible = (element) => {
          if (!element) return false;
          if (typeof element.checkVisibility === 'function') return element.checkVisibility(visibilityOptions);
          const style = getComputedStyle(element);
          return !element.closest('[hidden]') && style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity) > 0;
        };
        const hostVisibility = hostEl ? getComputedStyle(hostEl).visibility : null;
        const directFaceStyles = directFaces.map((child) => getComputedStyle(child));
        let visibilityProbe = null;
        if (hostEl && ['hidden', 'collapse'].includes(hostVisibility)
          && directFaceStyles.some((style) => ['hidden', 'collapse'].includes(style.visibility))) {
          // 继承 visibility 的歧义情形：仅在直接宿主上临时 visibility:visible!important 一次，
          // 读取 face 自身规则下的 computed visibility；原各面 facts 保持未改动，finally 恢复宿主原 style 属性。
          if (!visibilityProbeByHost.has(hostEl)) {
            const originalHostStyle = hostEl.getAttribute('style');
            // 只在脱离 DOM 的 scratch style 上复制原 cssText 并合并临时规则；
            // 宿主仅用 setAttribute 写入，finally 按原属性原值（null/空串/含 !important）逐字恢复。
            scratchStyle.cssText = hostEl.style.cssText;
            scratchStyle.setProperty('visibility', 'visible', 'important');
            const probeStyleText = scratchStyle.cssText;
            const readings = new Map();
            try {
              hostEl.setAttribute('style', probeStyleText);
              for (const child of directFaces) readings.set(child, getComputedStyle(child).visibility);
            } finally {
              if (originalHostStyle === null) hostEl.removeAttribute('style');
              else hostEl.setAttribute('style', originalHostStyle);
            }
            visibilityProbeByHost.set(hostEl, readings);
          }
          visibilityProbe = visibilityProbeByHost.get(hostEl);
        }
        const faceFacts = directFaces.map((child, index) => {
          const style = directFaceStyles[index];
          return {
            value: child.getAttribute('data-variant-value'),
            hidden: child.hasAttribute('hidden'),
            inert: child.hasAttribute('inert'),
            display: style.display,
            visibility: style.visibility,
            opacity: Number.parseFloat(style.opacity),
            visible: isVisible(child),
            ...(visibilityProbe?.has(child) ? { ownVisibility: visibilityProbe.get(child) } : {}),
          };
        });
        const faceStyle = face ? getComputedStyle(face) : null;
        state = {
          hostExists: Boolean(hostEl), hostCount, hostId: hostEl?.id ?? null,
          hostStateHostAttr: hostEl?.getAttribute('data-state-host') ?? null,
          hostStateValue: hostEl?.getAttribute('data-state') ?? null,
          hostVisible: isVisible(hostEl),
          hostVisibility,
          faces: faceFacts,
          faceExists: Boolean(face), faceValue: face?.getAttribute('data-variant-value') ?? null,
          faceDirect: Boolean(face && faceParent === hostEl), insideFace,
          nearestHostId: nearestHost?.id ?? null, matchingFaceCount: matchingFaces.length,
          faceHidden: Boolean(face && face.hasAttribute('hidden')),
          faceInert: Boolean(face && face.hasAttribute('inert')),
          faceVisible: isVisible(face),
          faceDisplay: faceStyle?.display ?? null,
          faceVisibility: faceStyle?.visibility ?? null,
        };
      }
      return {
        domId: claim.domId, exists: Boolean(node), count: idCounts.get(claim.domId) ?? 0,
        inContainer, containerExists: Boolean(container), openerExists: Boolean(opener), ownerExists: Boolean(owner),
        containerUnderOwner: Boolean(container && owner && container.parentElement === owner),
        openerUnderOwner: Boolean(opener && owner && opener.parentElement === owner),
        containerIsMenu: Boolean(container && (container.hasAttribute('data-menu') || container.classList.contains('menu-panel'))),
        containerHidden: Boolean(container && container.closest('[hidden]')),
        hiddenByAttr: Boolean(node && node.closest('[hidden]')),
        state,
      };
    });
  }, claims);
}

export function judgeRotationInstanceClaims({ model, checks = [], domFacts = [] }) {
  const measuredByDom = new Map(checks.map((row) => [row.id, row]));
  const factByDom = new Map((domFacts ?? []).map((fact) => [fact.domId, fact]));
  const validPageKeys = new Set();
  const validClaims = [];
  const failures = [];
  for (const claim of model?.claims ?? []) {
    const fail = (reason, detail = {}) => failures.push({
      domId: claim.domId, scope: claim.scope, nodeId: claim.nodeId, pageKey: claim.pageKey, reason, ...detail,
    });
    const measured = measuredByDom.get(claim.domId);
    if (!measured || measured.matches !== 1 || !measured.geometry) {
      fail('instance-dom-not-unique', { matches: measured?.matches ?? 0 });
      continue;
    }
    const fact = factByDom.get(claim.domId);
    if (!fact || !fact.exists || fact.count !== 1) {
      fail('instance-dom-not-unique', { exists: fact?.exists ?? false, count: fact?.count ?? 0 });
      continue;
    }
    if (claim.mode === 'state') {
      const state = fact.state;
      if (!state || !state.hostExists || state.hostCount !== 1 || !state.hostId || state.hostId !== claim.ownerDomId) {
        fail('state-host-missing-or-ambiguous', { state });
        continue;
      }
      if (state.hostStateHostAttr !== claim.stateHostAttr) {
        fail('state-host-attr-mismatch', { expected: claim.stateHostAttr, actual: state.hostStateHostAttr });
        continue;
      }
      if (!state.hostStateValue || !Array.isArray(claim.stateHostValues) || !claim.stateHostValues.includes(state.hostStateValue)) {
        fail('state-host-state-mismatch', { expected: claim.stateHostValues ?? null, actual: state.hostStateValue });
        continue;
      }
      if (!state.faceExists || !state.insideFace || !state.faceDirect || state.nearestHostId !== state.hostId) {
        fail('state-face-wrong-host', { state });
        continue;
      }
      if (state.faceValue !== claim.stateFaceValue) {
        fail('state-face-wrong-value', { expected: claim.stateFaceValue, actual: state.faceValue });
        continue;
      }
      if (state.matchingFaceCount !== 1) {
        fail('state-face-ambiguous', { state });
        continue;
      }
      if (Array.isArray(state.faces)) {
        // 隔离完全恢复后按真实 setVariant 语义核对：宿主 data-state 对应唯一直接活动面，
        // 活动面非 hidden/inert 且自身 computed display/visibility 可见；非活动面 hidden+inert
        // 且 computed 不可见。hidden 祖先/弹窗/设备只放宽屏幕可见性，不放宽自身属性语义。
        const active = state.faces.filter((face) => !face.hidden && !face.inert);
        if (active.length !== 1 || !state.hostStateValue || active[0].value !== state.hostStateValue) {
          fail('state-active-face-mismatch', { expectedState: state.hostStateValue, active,
            faces: state.faces });
          continue;
        }
        if (!state.faces.some((face) => face.value === claim.stateFaceValue)) {
          fail('state-face-missing', { expected: claim.stateFaceValue, faces: state.faces });
          continue;
        }
        let faceSemanticFailure = null;
        for (const face of state.faces) {
          const isActive = face.value === state.hostStateValue;
          if (isActive) {
            if (face.hidden || face.inert) { faceSemanticFailure = 'state-active-face-attributes'; break; }
            if (face.display === 'none') { faceSemanticFailure = 'state-active-face-display'; break; }
            // opacity 不继承：无论宿主/祖先是否可见，活动面自身有限 opacity<=0 一律拒绝。
            if (Number.isFinite(face.opacity) && face.opacity <= 0) {
              faceSemanticFailure = 'state-active-face-display'; break;
            }
            if (face.visibility === 'hidden' || face.visibility === 'collapse') {
              const hostVisibility = typeof state.hostVisibility === 'string' ? state.hostVisibility : null;
              if (state.hostVisible !== false) {
                faceSemanticFailure = 'state-active-face-display'; break;
              }
              if (hostVisibility !== null && !['hidden', 'collapse'].includes(hostVisibility)) {
                faceSemanticFailure = 'state-active-face-display'; break;
              }
              if (hostVisibility !== null && ['hidden', 'collapse'].includes(hostVisibility)
                && (face.ownVisibility === 'hidden' || face.ownVisibility === 'collapse')) {
                faceSemanticFailure = 'state-active-face-display'; break;
              }
            }
            if (state.hostVisible !== false && face.visible !== true) {
              faceSemanticFailure = 'state-active-face-invisible'; break;
            }
          } else {
            if (!face.hidden || !face.inert) { faceSemanticFailure = 'state-inactive-face-attributes'; break; }
            if (face.display !== 'none' || face.visible === true) {
              faceSemanticFailure = 'state-inactive-face-display'; break;
            }
          }
        }
        if (faceSemanticFailure) {
          fail(faceSemanticFailure, { state });
          continue;
        }
      }
    }
    const needsOpener = claim.requiresOpener !== false;
    const containerOkay = claim.containerIsOwner
      ? fact.containerExists && fact.inContainer && fact.ownerExists
      : fact.containerExists && fact.inContainer && fact.ownerExists && fact.containerUnderOwner
        && (!needsOpener || (fact.openerExists && fact.openerUnderOwner));
    if (claim.requiresContainer && !containerOkay) {
      fail('instance-owner-container', {
        containerExists: fact.containerExists, inContainer: fact.inContainer, openerExists: fact.openerExists,
        ownerExists: fact.ownerExists, containerUnderOwner: fact.containerUnderOwner, openerUnderOwner: fact.openerUnderOwner,
        requiresOpener: needsOpener,
      });
      continue;
    }
    const expected = model?.byDom?.get(claim.domId);
    if (!expected) { fail('instance-expected-missing'); continue; }
    if (expected.screenDomId && measured.geometry.sectionId !== expected.screenDomId) {
      fail('instance-screen-mismatch', { expected: expected.screenDomId, actual: measured.geometry.sectionId });
      continue;
    }
    const geometry = judgeRotationGeometry(expected, measured.geometry);
    if (geometry.verdict !== true) {
      fail('instance-geometry-evidence', { geometry: geometry.detail ?? null });
      continue;
    }
    if (validPageKeys.has(claim.pageKey)) {
      fail('instance-claim-duplicate', { pageKey: claim.pageKey });
      continue;
    }
    validPageKeys.add(claim.pageKey);
    validClaims.push(claim);
  }
  return { validPageKeys, validClaims, failures };
}

export function designFixUnit(viewport, stage, box, kind) {
  // 2026-12-13 cover 裁切模型：PC 根字号恒按宽度缩放（100vw/unitW），扁视口不再
  // 切高度；nav-unit 的 1.08rem 封顶随之废止（min(100vw/unitW, 1.08rem) 在宽度
  // 缩放下恒等于前者）。fix 顶条与正文等比按宽缩放——本函数的唯一调用点就在
  // end==='pc' 分支内，移动端另有高度模型、不经由此处。side 侧栏仍保留高度
  // 封顶：栏高不得超过视口高度。
  const stageW = stage?.w > 0 ? stage.w : 3840;
  const stageH = stage?.h > 0 ? stage.h : 2160;
  const font = viewport.width / (stageW / 200);
  if (kind === 'side') return Math.min(font, viewport.height / Math.max((box?.h ?? stageH) / 200, 0.01));
  return font;
}

export function adaptiveExpected(source, end, viewport) {
  const nodes = source?.nodes ?? [];
  const idKey = (scope, id) => end + '\0' + (scope || 'page') + '\0' + id;
  const ids = new Map((source?.ids ?? []).map((row) => [idKey(row.scope, row.nodeId), row.domId]));
  const domOf = (id, scope) => ids.get(idKey(scope, id)) ?? id;
  const sectionNumber = (node) => Number.parseInt(node.label, 10) || Number(/^sec\/([0-9]+)/.exec(node.name ?? '')?.[1]) || Number.MAX_SAFE_INTEGER;
  const screens = nodes.filter((node) => node.role === 'sec').sort((left, right) => sectionNumber(left) - sectionNumber(right));
  const stage = screens[0]?.box ?? screens[0]?.parentBox ?? { w: end === 'mobile' ? 750 : 3840, h: end === 'mobile' ? 1624 : 2160 };
  const planned = new Map();
  const piecesOf = (node, screen, railH) => {
    if (planned.has(node.id)) return planned.get(node.id);
    const asset = (source.assets ?? []).find((item) => item.nodeId === node.id && (!item.end || item.end === end));
    const file = asset?.path && source.assetsRoot ? join(source.assetsRoot, asset.path) : '';
    let result = [];
    if (asset?.box && file && existsSync(file) && canSplitForeground(node)) {
      const image = readRgba(file);
      if (image && !pieceGridStable(node, asset.box, image)) { planned.set(node.id, []); return []; }
      const scale = image ? designScale(asset.box, image) : null;
      const islands = image ? splitTransparentIslands(image, { ...scale, stageW: screen.box?.w, stageH: screen.box?.h }) : [];
      const rows = islands.map((island) => {
        const design = bitmapToDesign(node, asset.box, island, image);
        return { design, anchor: foregroundAnchor(design, screen.box ?? stage, railH) };
      });
      if (rows.length > 1 && !sameAnchor(rows.map((item) => item.anchor))) result = rows;
    }
    planned.set(node.id, result);
    return result;
  };
  const childrenOf = (owner) => nodes.filter((node) => node.parentId === owner.id && node.scope === owner.scope);
  const foreground = [];
  const kv = [];
  const slogans = [];
  const fixes = [];
  const actions = [];
  screens.forEach((screen, index) => {
    const screenId = domOf(screen.id, screen.scope);
    const kids = childrenOf(screen).map((node) => ({ ...node, viewportRail: viewportRail(node, screen) }));
    const rail = kids.find((node) => node.viewportRail === 'bottom');
    for (const node of kids.filter((item) => item.part === 'foreground' && item.parentBox)) {
      const domId = domOf(node.id, node.scope);
      const pieces = piecesOf(node, screen, rail?.parentBox?.h ?? 0);
      if (pieces.length) pieces.forEach((piece, index) => foreground.push({ id: domId + '--p' + index, owner: domId, anchor: piece.anchor.hAnchor + '-' + piece.anchor.vAnchor, screen: screenId, piece: true, width: piece.design.w, height: piece.design.h, rightDesign: piece.anchor.hAnchor === 'right' ? (screen.box?.w ?? stage.w) - piece.design.x - piece.design.w : null, leftDesign: piece.anchor.hAnchor === 'left' ? piece.design.x : null }));
      else {
        const asset = (source.assets ?? []).find((item) => item.nodeId === node.id && (!item.end || item.end === end));
        const file = asset?.path && source.assetsRoot ? join(source.assetsRoot, asset.path) : '';
        const image = file && existsSync(file) ? readRgba(file) : null;
        const pixel = opaquePixelBox(image);
        const painted = pixel && asset?.box ? bitmapToDesign(node, asset.box, pixel, image) : null;
        const anchor = foregroundAnchor(node.parentBox, screen.box ?? stage, rail?.parentBox?.h ?? 0, painted);
        const stageW = screen.box?.w ?? stage.w;
        foreground.push({ id: domId, anchor: anchor.hAnchor + '-' + anchor.vAnchor, screen: screenId, rightDesign: anchor.hAnchor === 'right' ? stageW - node.parentBox.x - node.parentBox.w : null, leftDesign: anchor.hAnchor === 'left' ? node.parentBox.x : null });
      }
    }
    for (const node of kids.filter((item) => item.role === 'kv')) {
      const decision = heroKvCover(node, screen, kids, index, nodes.filter((item) => (item.ancestorIds ?? []).includes(node.id)));
      if (decision) kv.push({ id: domOf(node.id, node.scope), screen: screenId });
    }
    if (end === 'mobile') {
      for (const node of kids) {
        if (!node.parentBox || ['bg', 'kv', 'fix'].includes(node.role) || node.part === 'foreground') continue;
        const decision = bottomAnchorCandidate(node.parentBox, screen.box ?? stage, rail?.parentBox?.h ?? 0);
        const siblings = kids.filter((item) => item !== node);
        if (decision && !bottomAnchorHits(node.parentBox, siblings, screen.box ?? stage, rail?.parentBox?.h ?? 0)) {
          slogans.push({ id: domOf(node.id, node.scope), screen: screenId, railId: rail ? domOf(rail.id, rail.scope) : null });
        }
      }
    }
    if (end === 'pc') {
      for (const node of kids) {
        const side = sideFix(node, screen, childrenOf(node));
        const edge = viewportRail(node, screen);
        if (!side && edge !== 'top') continue;
        const kind = side ? 'side' : 'top';
        const unit = designFixUnit(viewport, screen.box ?? stage, node.parentBox, kind);
        fixes.push({ id: domOf(node.id, node.scope), kind, screen: screenId, expectedWidth: (node.parentBox?.w ?? 0) / 200 * unit, expectedHeight: (node.parentBox?.h ?? 0) / 200 * unit });
        if (side && viewport.width / viewport.height >= 8 / 3) {
          for (const child of childrenOf(node)) {
            const type = child.action?.type;
            if (type !== 'open-menu' && type !== 'toggle-menu' && type !== 'open-modal') continue;
            const raw = child.action?.targets?.[0] ?? child.action?.target;
            const targetId = raw && typeof raw === 'object' ? raw.id : raw;
            const targetScope = raw && typeof raw === 'object' ? raw.scope : child.scope;
            const panelNode = nodes.find((item) => item.id === targetId && item.scope === (targetScope || 'page'));
            const panelId = domOf(panelNode?.id ?? targetId, targetScope || panelNode?.scope);
            if (typeof panelId === 'string') actions.push({ openerId: domOf(child.id, child.scope), panelId, side, screen: screenId, screenNumber: sectionNumber(screen) });
          }
        }
      }
    }
  });
  return { foreground, kv, slogans, fixes, actions, flip: actions.length > 0, stage };
}

export function readAdaptiveInPage(device) {
  const box = (node) => {
    const rect = node.getBoundingClientRect();
    return { id: node.id, left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height };
  };
  const piecePainted = (node) => {
    if (!node.hasAttribute('data-foreground-piece')) return true;
    const image = node.querySelector(':scope > img.art');
    if (!image || !image.complete || image.naturalWidth <= 0 || image.naturalHeight <= 0) return false;
    const style = getComputedStyle(image);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) <= 0) return false;
    const rect = image.getBoundingClientRect();
    const clip = node.getBoundingClientRect();
    const width = Math.min(rect.right, clip.right) - Math.max(rect.left, clip.left);
    const height = Math.min(rect.bottom, clip.bottom) - Math.max(rect.top, clip.top);
    return rect.width > 0 && rect.height > 0 && width > 0 && height > 0;
  };
  const root = document.querySelector('[data-device="' + device + '"]');
  if (!root) return { width: window.innerWidth, height: window.innerHeight, foreground: [], kv: [], slogans: [], rails: [], fixes: [], popovers: [] };
  const screens = [...root.querySelectorAll('[data-screen]')];
  const saved = screens.map((screen) => screen.classList.contains('is-current'));
  const foreground = [];
  const kv = [];
  const slogans = [];
  const rails = [];
  for (const screen of screens) {
    screens.forEach((item) => item.classList.toggle('is-current', item === screen));
    foreground.push(...[...screen.querySelectorAll('[data-foreground], [data-foreground-group]')].map((node) => ({ ...box(node), anchor: node.getAttribute('data-fg-anchor') || '', owner: node.getAttribute('data-foreground-owner') || '', screen: screen.id, painted: piecePainted(node) })));
    kv.push(...[...screen.querySelectorAll('img.cover, img[data-hero-background]')].map((node) => ({ ...box(node), id: node.closest('[id]')?.id, cover: node.classList.contains('cover'), screen: screen.id })));
    const sloganNodes = new Set(screen.querySelectorAll('[data-slogan]'));
    for (const container of [screen, ...screen.querySelectorAll(':scope > .screen-content, :scope > .variant-face:not([hidden]) > .screen-content')]) {
      for (const child of container.children) {
        if (child.id && getComputedStyle(child).alignSelf === 'end') sloganNodes.add(child);
      }
    }
    slogans.push(...[...sloganNodes].map((node) => ({ ...box(node), screen: screen.id })));
    for (const rail of screen.querySelectorAll('[data-viewport-rail="bottom"]')) rails.push({ ...box(rail), edge: 'bottom', screen: screen.id });
  }
  screens.forEach((screen, index) => screen.classList.toggle('is-current', saved[index]));
  return {
    width: window.innerWidth, height: window.innerHeight, fontSize: Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 0, foreground, kv, slogans,
    rails,
    fixes: [...root.querySelectorAll('[data-viewport-side], [data-viewport-rail="top"]')].map((node) => {
      const was = node.hidden; node.hidden = false; const measured = box(node); node.hidden = was; return measured;
    }),
    popovers: [...root.querySelectorAll('[data-viewport-side] :is(.menu-panel,[data-side-popover],[data-overlay-inline])')].map((node) => ({ id: node.id, opener: node.dataset.opener || node.previousElementSibling?.id || '' })),
  };
}

export function judgeAdaptiveViewport(expected, actual) {
  const failures = [];
  const fact = actual ?? {};
  const plan = expected ?? {};
  if (!plan.foreground && !plan.kv && !plan.fixes) return ['missing-contract'];
  for (const item of plan.foreground ?? []) {
    const rows = (fact.foreground ?? []).filter((row) => row.id === item.id || row.owner === item.id);
    const pieces = rows.filter((row) => row.owner === item.id);
    const targets = pieces.length ? pieces : rows.filter((row) => row.id === item.id);
    if (!targets.length) { failures.push('missing:' + item.id); continue; }
    for (const found of targets) {
      if (item.piece && found.painted !== true) failures.push('piece-image:' + item.id);
      if (found.bottom > fact.height + 1 || found.top < -1) failures.push('foreground-crop:' + found.id);
      if (!pieces.length && item.anchor && found.anchor && found.anchor !== item.anchor) failures.push('anchor:' + item.id);
      const font = fact.fontSize || 0;
      if (String(found.anchor).includes('right')) {
        const gap = item.rightDesign == null ? 0 : item.rightDesign / 200 * font;
        if (Math.abs(fact.width - found.right - gap) > 8) failures.push('foreground-right:' + found.id);
      }
      if (String(found.anchor || '').startsWith('left')) {
        const gap = item.leftDesign == null ? 0 : item.leftDesign / 200 * font;
        if (Math.abs(found.left - gap) > 8) failures.push('foreground-left:' + found.id);
      }
    }
  }
  for (const item of plan.kv ?? []) {
    const found = (fact.kv ?? []).find((row) => row.id === item.id);
    if (!found || !found.cover) failures.push('kv:' + item.id);
    else if (found.left > 2 || found.right < fact.width - 2 || found.bottom < fact.height - 2) failures.push('kv-edge:' + item.id);
  }
  for (const item of plan.slogans ?? []) {
    const found = (fact.slogans ?? []).find((row) => row.id === item.id);
    const needsRail = Boolean(item.railId);
    const rail = needsRail
      ? (fact.rails ?? []).find((row) => row.id === item.railId) ?? (fact.rails ?? []).find((row) => row.edge === 'bottom' && row.screen === item.screen)
      : null;
    if (!found || (needsRail && !rail)) failures.push('slogan:' + item.id);
    else if ((rail && found.bottom > rail.top + 1) || found.bottom > fact.height + 1) failures.push('slogan-rail:' + item.id);
  }
  for (const item of plan.fixes ?? []) {
    const found = (fact.fixes ?? []).find((row) => row.id === item.id);
    if (!found) failures.push('fix:' + item.id);
    else if (item.kind === 'side' && Math.abs(found.width - item.expectedWidth) > 2) failures.push('fix-unit:' + item.id);
    else if (item.kind === 'top' && Math.abs(found.height - item.expectedHeight) > 2) failures.push('fix-unit:' + item.id);
    if (found && found.bottom > fact.height + 1) failures.push('fix-height:' + item.id);
  }
  if (plan.missingSource) failures.push('missing-source');
  for (const action of plan.actions ?? []) {
    const flip = (fact.flips ?? []).find((row) => row.id === action.openerId);
    if (!flip?.opened) failures.push('flip:' + action.openerId);
    else if (flip.inside !== true || flip.safe !== true) failures.push('flip-place:' + action.openerId);
    else if (flip.overflow && flip.scrollable !== true) failures.push('flip-scroll:' + action.openerId);
  }
  return failures;
}

export async function readFlips(actions) {
  document.documentElement.classList.add('is-enhanced', 'is-aligning');
  const results = [];
  for (const action of actions ?? []) {
    const opener = document.getElementById(action.openerId);
    const screen = action.screen ? document.getElementById(action.screen) : opener?.closest('[data-screen]');
    if (screen) for (const item of document.querySelectorAll('[data-screen]')) item.classList.toggle('is-current', item === screen);
    const rect = opener?.getBoundingClientRect();
    const hit = rect && rect.width > 0 && rect.height > 0 ? document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2) : null;
    if (!opener || !hit || (hit !== opener && !opener.contains(hit))) {
      results.push({ id: action.openerId, panelId: action.panelId, opened: false, hit: false });
      continue;
    }
    const panel = document.getElementById(action.panelId);
    const wasHidden = panel ? panel.hidden : true;
    opener.click();
    await new Promise((resolve) => requestAnimationFrame(resolve));
    const opened = Boolean(panel && !panel.hidden && panel.getClientRects().length);
    if (!opened) results.push({ id: action.openerId, panelId: action.panelId, opened: false, hit: true });
    else {
      const trigger = opener.getBoundingClientRect();
      const box = panel.getBoundingClientRect();
      const view = window.visualViewport;
      const safeTop = view?.offsetTop ?? 0;
      const safeLeft = view?.offsetLeft ?? 0;
      const safeRight = safeLeft + Math.min(innerWidth, view?.width ?? innerWidth);
      const safeBottom = safeTop + Math.min(innerHeight, view?.height ?? innerHeight);
      const inward = action.side === 'right' ? box.right <= trigger.left + 2 : box.left >= trigger.right - 2;
      results.push({ id: action.openerId, panelId: panel.id, opened: true, hit: true, inside: inward,
        safe: box.left >= safeLeft - 1 && box.right <= safeRight + 1 && box.top >= safeTop - 1 && box.bottom <= safeBottom + 1,
        overflow: panel.scrollHeight > panel.clientHeight + 1, scrollable: getComputedStyle(panel).overflowY === 'auto' || panel.scrollHeight > panel.clientHeight });
    }
    if (panel) {
      panel.hidden = wasHidden;
      if (panel.matches('[popover], :popover-open')) { try { panel.hidePopover(); } catch { /* 本来就不是弹出层 */ } }
    }
  }
  return results;
}

export function judgeStateFaces(expected, actual) {
  const failures = [];
  for (const face of expected ?? []) {
    const row = (actual ?? []).find((item) => item.hostId === face.hostId && item.stateKey === face.stateKey && item.value === face.label);
    const where = face.hostId + ':' + face.stateKey + ':' + (face.label ?? '');
    if (!row) { failures.push('state-missing:' + where); continue; }
    if (row.visibleCount !== 1) failures.push('state-value:' + where);
    for (const field of face.fields ?? []) {
      const found = (row.fields ?? []).find((item) => item.key === field.key);
      if (!found || found.value !== String(field.value)) failures.push('state-text:' + where + ':' + field.key);
    }
    const counts = (items) => {
      const tally = new Map();
      for (const item of items) tally.set(item, (tally.get(item) ?? 0) + 1);
      return tally;
    };
    const expectedAssets = face.assets ?? [];
    const actualAssets = (row.sources ?? []).map((source) => expectedAssets.find((asset) => source.endsWith('/' + asset) || source.endsWith(asset)) ?? source);
    if (expectedAssets.length > 0 && (row.decoded !== true || actualAssets.length !== expectedAssets.length)) failures.push('state-decode:' + where);
    const wanted = counts(expectedAssets);
    const seen = counts(actualAssets);
    if ([...wanted].some(([asset, count]) => seen.get(asset) !== count) || [...seen].some(([asset]) => !wanted.has(asset))) failures.push('state-asset:' + where);
    for (const field of face.fields ?? []) {
      const found = (row.fields ?? []).find((item) => item.key === field.key);
      if (found?.visible === false) failures.push('state-text:' + where + ':' + field.key);
    }
  }
  return [...new Set(failures)];
}

export function readStateFaces(plan) {
  const show = (screen) => {
    for (const item of document.querySelectorAll('[data-screen]')) {
      const on = item === screen;
      item.classList.toggle('is-current', on);
      item.inert = !on;
    }
  };
  return (async () => {
    const facts = [];
    for (const host of plan ?? []) {
      const device = document.querySelector('[data-device]:not([hidden])') || document;
      const sample = device.querySelector('[data-state-host="' + (host.marker || '') + '"]');
      const screen = sample?.closest('[data-screen]') || (host.screenId && document.getElementById(host.screenId)) || device.querySelector('[data-screen="' + host.screen + '"]');
      if (screen) {
        show(screen);
        window.dispatchEvent(new CustomEvent('onepage-show-screen', { detail: screen.id }));
        const started = performance.now();
        while (performance.now() - started < 800) {
          const style = getComputedStyle(screen);
          const box = screen.getBoundingClientRect();
          if (box.width > 0 && box.height > 0 && style.display !== 'none' && style.visibility === 'visible' && Number.parseFloat(style.opacity) > 0.9) break;
          await new Promise((resolve) => requestAnimationFrame(resolve));
        }
      }
      const samplePanel = sample?.closest('[role="tabpanel"]');
      if (samplePanel?.hidden) window.dispatchEvent(new CustomEvent('onepage-show-tab', { detail: samplePanel.id }));
      const list = host.listId ? document.querySelector('[data-node-key="' + host.listId + '"]') : null;
      const panel = (host.domId ? document.getElementById(host.domId) : null)?.closest('[role="tabpanel"]') || list?.closest('[role="tabpanel"]');
      if (panel?.hidden) window.dispatchEvent(new CustomEvent('onepage-show-tab', { detail: panel.id }));
      window.dispatchEvent(new Event('onepage-load-images'));
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const marked = [...device.querySelectorAll('[data-state-host="' + (host.marker || '') + '"]')];
      const rows = marked.length ? marked.map((node) => node.closest('[data-row-index]') || node)
        : (host.domId
          ? [...document.querySelectorAll('[data-row-index]')].filter((row) => row.dataset.motionRef === host.domId || row.id === host.domId || row.id.startsWith(host.domId + '-'))
          : [...(list?.querySelectorAll(':scope > [data-row-index]') ?? [])]);
      for (const row of rows) {
        const item = row.matches('[data-carousel-item]') ? row : row.closest('[data-carousel-item]');
        if (item?.hidden || item?.inert) {
          const list = item.parentElement;
          const items = [...list.children].filter((node) => node.hasAttribute('data-carousel-item'));
          const index = items.indexOf(item);
          const bindings = window.OnePageConfig?.bindings ?? {};
          const ownerId = Object.keys(bindings).find((id) => bindings[id]?.pagination?.list === list.id) || item.closest('[data-carousel]')?.id;
          const perPage = bindings[ownerId]?.pagination?.perPage;
          const size = Number.isInteger(perPage) && perPage >= 1 ? perPage : 1;
          if (ownerId && index >= 0) {
            window.dispatchEvent(new CustomEvent('onepage-show-carousel', { detail: { owner: ownerId, page: Math.floor(index / size) } }));
            const started = performance.now();
            while ((item.hidden || item.inert) && performance.now() - started < 800) await new Promise((resolve) => requestAnimationFrame(resolve));
          }
        }
        const faces = [...row.querySelectorAll('[data-variant-value]')].filter((face) => (face.closest('[data-row-index]') || row) === row);
        if (!faces.length) continue;
        const drawn = (node) => {
          if (!node) return false;
          const style = getComputedStyle(node);
          const box = node.getBoundingClientRect();
          const visibleApi = typeof node.checkVisibility !== 'function' || node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
          return visibleApi && box.width > 0 && box.height > 0 && style.display !== 'none' && style.visibility === 'visible' && Number.parseFloat(style.opacity) > 0;
        };
        const markedVisible = faces.filter((face) => !face.hidden);
        const shown = markedVisible.length === 1 ? markedVisible[0] : null;
        const painted = faces.filter((face) => drawn(face));
        window.dispatchEvent(new Event('resize'));
        await new Promise((resolve) => requestAnimationFrame(resolve));
        const images = shown ? [...shown.querySelectorAll('img.art')].filter((image) => !image.closest('noscript')) : [];
        await Promise.all(images.filter((image) => image.getAttribute('src') && !image.complete).map((image) => new Promise((resolve) => {
          image.addEventListener('load', resolve, { once: true });
          image.addEventListener('error', resolve, { once: true });
        })));
        let decoded = images.length > 0;
        for (const image of images) {
          if (!image.complete || image.naturalWidth <= 0) { decoded = false; continue; }
          try { await image.decode(); }
          catch { decoded = false; }
        }
        const fields = shown ? [...shown.querySelectorAll('[data-field-key]')].map((node) => ({ key: node.dataset.fieldKey, value: node.textContent, visible: drawn(node) })) : [];
        const textFields = fields.filter((field) => String(field.value ?? '').trim());
        const shownDrawn = painted.length === 1 && drawn(shown) && textFields.every((field) => field.visible) && images.every((image) => drawn(image));
        facts.push({ hostId: host.hostId, stateKey: host.stateKey, value: shown ? shown.dataset.variantValue : '',
          visibleCount: shownDrawn ? 1 : painted.length === 1 ? 0 : painted.length,
          fields,
          sources: images.map((image) => image.currentSrc || '').filter(Boolean), decoded });
      }
    }
    return facts;
  })();
}

export function occlusionPlan({ inventories, meta, manifest, assetsRoot }) {
  const plan = [];
  for (const end of ['pc', 'mobile']) {
    const inventory = inventories?.[end];
    if (!inventory) continue;
    const nodes = allNodesOf(inventory);
    const expected = adaptiveExpected({
      nodes,
      ids: (meta?.nodes ?? []).filter((node) => node.end === end).map((node) => ({ nodeId: node.nodeId, domId: node.domId, scope: node.scope })),
      assets: (manifest?.assets ?? []).filter((item) => !item.end || item.end === end),
      assetsRoot,
    }, end, end === 'mobile' ? { width: 375, height: 812 } : { width: 1920, height: 1080 });
    const tops = new Set(nodes.filter((node) => node.part === 'foreground' && (node.layer ?? node.params?.layer) === 'top').map((node) => (meta?.nodes ?? []).find((row) => row.end === end && row.nodeId === node.id && (row.scope || 'page') === (node.scope || 'page'))?.domId).filter(Boolean));
    for (const item of expected.foreground ?? []) {
      if (tops.has(item.owner || item.id)) continue;
      plan.push({ id: item.id, screen: item.screen, end, piece: Boolean(item.piece) });
    }
  }
  return plan;
}

export function readForegroundOcclusion(expected) {
  const failures = [];
  const plan = Array.isArray(expected) ? expected : null;
  const device = document.querySelector('[data-device]:not([hidden])');
  const screens = plan
    ? [...new Set(plan.map((item) => item.screen))].map((id) => document.getElementById(id)).filter((screen) => screen && (!device || device.contains(screen)))
    : [...document.querySelectorAll('[data-screen]')];
  const saved = [...document.querySelectorAll('[data-screen]')].map((screen) => screen.classList.contains('is-current'));
  const scan = (screen, pieces) => {
    const foreground = pieces ?? [...screen.querySelectorAll('[data-foreground]')].filter((node) => node.dataset.fgLayer !== 'top' && !node.querySelector('[data-foreground]'));
    const paintedFill = (node) => {
      const style = getComputedStyle(node);
      const color = style.backgroundColor || '';
      const channels = color.match(/[\d.]+/g)?.map(Number) ?? [];
      const opaque = channels.length >= 3 && (channels.length < 4 || channels[3] > 0);
      const image = style.backgroundImage && style.backgroundImage !== 'none';
      const border = ['Top', 'Right', 'Bottom', 'Left'].some((edge) => Number.parseFloat(style['border' + edge + 'Width']) > 0 && style['border' + edge + 'Style'] !== 'none');
      return opaque || image || border;
    };
    const content = [...screen.querySelectorAll('.screen-content :is(.module, button, a, .copy, img, svg, canvas)')].filter((node) => {
      if (node.closest('[data-foreground], [data-foreground-group], [data-viewport-rail]')) return false;
      if (node.matches('.cover, [data-hero-background]')) return false;
      if (node.matches('img, svg, canvas')) return true;
      const nested = [...node.querySelectorAll(':scope :is(.module, button, a, .copy, img, svg, canvas)')];
      if (node.matches('button, a, .copy') || nested.length === 0) return true;
      return paintedFill(node);
    });
    for (const piece of foreground) {
      const image = piece.querySelector('img.art, img');
      const pieceBox = piece.getBoundingClientRect();
      for (const block of content) {
        const blockBox = block.getBoundingClientRect();
        const left = Math.max(pieceBox.left, blockBox.left);
        const top = Math.max(pieceBox.top, blockBox.top);
        const right = Math.min(pieceBox.right, blockBox.right);
        const bottom = Math.min(pieceBox.bottom, blockBox.bottom);
        if (right - left < 2 || bottom - top < 2) continue;
        const imageBox = image?.getBoundingClientRect();
        const step = Math.max(2, Math.min(8, Math.floor(Math.min(right - left, bottom - top) / 4)));
        let hit = null;
        if (image?.complete && image.naturalWidth > 0 && imageBox?.width > 0 && imageBox?.height > 0) {
          const canvas = document.createElement('canvas');
          canvas.width = 1; canvas.height = 1;
          const context = canvas.getContext('2d', { willReadFrequently: true });
          for (let y = top + 1; y < bottom && !hit; y += step) for (let x = left + 1; x < right && !hit; x += step) {
            const sx = (x - imageBox.left) / imageBox.width * image.naturalWidth;
            const sy = (y - imageBox.top) / imageBox.height * image.naturalHeight;
            if (sx < 0 || sy < 0 || sx >= image.naturalWidth || sy >= image.naturalHeight) continue;
            context.clearRect(0, 0, 1, 1);
            context.drawImage(image, sx, sy, 1, 1, 0, 0, 1, 1);
            if (context.getImageData(0, 0, 1, 1).data[3] > 0) hit = { x, y };
          }
        }
        if (!hit) continue;
        const enableHit = (node) => {
          const value = node.style.getPropertyValue('pointer-events');
          const priority = node.style.getPropertyPriority('pointer-events');
          node.style.setProperty('pointer-events', 'auto', 'important');
          return () => {
            if (!value && !priority) node.style.removeProperty('pointer-events');
            else node.style.setProperty('pointer-events', value, priority);
          };
        };
        const restore = [piece, block].filter((node, index, list) => node && list.indexOf(node) === index).map(enableHit);
        let stack = [];
        try { stack = document.elementsFromPoint(hit.x, hit.y); }
        finally { restore.forEach((undo) => undo()); }
        const foregroundAt = stack.findIndex((node) => node === piece || piece.contains(node));
        const contentAt = stack.findIndex((node) => node === block || block.contains(node));
        if (foregroundAt >= 0 && contentAt >= 0 && foregroundAt < contentAt) failures.push('foreground-cover:' + (piece.id || screen.id));
      }
    }
  };
  const finish = () => {
    [...document.querySelectorAll('[data-screen]')].forEach((screen, index) => screen.classList.toggle('is-current', saved[index]));
    return failures;
  };
  if (!plan) {
    for (const screen of screens) {
      screens.forEach((item) => item.classList.toggle('is-current', item === screen));
      scan(screen);
    }
    return finish();
  }
  return (async () => {
    for (const screen of screens) {
      window.dispatchEvent(new CustomEvent('onepage-show-screen', { detail: screen.id }));
      window.dispatchEvent(new Event('onepage-load-images'));
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const wanted = plan.filter((item) => item.screen === screen.id);
      const pieces = [];
      for (const item of wanted) {
        const piece = document.getElementById(item.id);
        const image = piece?.querySelector('img.art, img');
        if (!piece || !image) { failures.push('foreground-load:' + item.id); continue; }
        if (image.getAttribute('src') && !image.complete) await new Promise((resolve) => {
          image.addEventListener('load', resolve, { once: true });
          image.addEventListener('error', resolve, { once: true });
        });
        let decoded = image.complete && image.naturalWidth > 0;
        if (decoded) { try { await image.decode(); } catch { decoded = false; } }
        if (!decoded) failures.push('foreground-load:' + item.id);
        else pieces.push(piece);
      }
      scan(screen, pieces);
    }
    return finish();
  })();
}

function actionContract(action) {
  if (!action || typeof action.type !== 'string') return null;
  if (action.type === 'menu-select') return {
    type: 'menu-select', key: action.value ?? null, value: action.value ?? null,
    targets: Array.isArray(action.targets) ? action.targets : [],
  };
  const key = action.key ?? action.target ?? (Array.isArray(action.targets) ? action.targets[0] : undefined) ?? action.value ?? null;
  return { type: action.type, key: key == null ? null : String(key) };
}

export function menuPlan(meta, end, actions = {}) {
  const nodes = meta?.nodes ?? [];
  // 弹层里的菜单（预约弹窗的地区下拉等）默认不可见，直接点 toggle 永远
  // menu-missing：先列出打开宿主弹层的动作链，审查时先展开宿主再测菜单（issue #231）。
  const openChain = (menu) => {
    const hosts = (menu.ancestors ?? []).map((id) => nodes.find((row) => row.end === end && row.nodeId === id))
      .filter((row) => row?.role === 'modal');
    if (!hosts.length) return [];
    const host = hosts.at(-1);
    return Object.entries(actions)
      .filter(([, action]) => action?.type === 'open-modal' && (action.targets ?? []).includes(host.domId))
      .map(([id]) => id);
  };
  return nodes.filter((node) => node.end === end && node.role === 'dropmenu' && String(node.domId).startsWith('dropmenu-') && !String(node.domId).includes('-dropmenu-')).map((menu) => ({
    id: menu.domId,
    toggleId: menu.domId + '-toggle',
    panelId: menu.domId + '-expanded',
    screenId: nodes.find((node) => node.end === end && node.role === 'sec' && node.nodeId === menu.module)?.domId ?? '',
    modalOpeners: openChain(menu),
    hostDomIds: (menu.ancestors ?? []).map((id) => nodes.find((row) => row.end === end && row.nodeId === id))
      .filter((row) => row?.role === 'modal').map((row) => row.domId),
    items: nodes.filter((node) => node.end === end && node.role === 'btn' && String(node.domId).includes(menu.domId) && node.domId !== menu.domId).map((node) => ({ id: node.domId, action: actionContract(actions[node.domId]) })),
  })).map((menu) => ({ ...menu, expectedItems: menu.items.length }));
}

export function readMenuHits(plan) {
  return (async () => {
    const problems = [];
    let checkedMenus = 0;
    let checkedItems = 0;
    let expectedItems = 0;
    const menuSelects = [];
    for (const menu of plan ?? []) {
      expectedItems += Number(menu.expectedItems) || 0;
      if (menu.screenId) {
        const screen = document.getElementById(menu.screenId);
        if (screen) {
          window.dispatchEvent(new CustomEvent('onepage-show-screen', { detail: screen.id }));
          await new Promise((resolve) => requestAnimationFrame(resolve));
        }
      }
      for (const openerId of menu.modalOpeners ?? []) {
        const opener = document.getElementById(openerId);
        if (!opener) continue;
        opener.click();
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      }
      // 语言分流的 open-modal 在本页语言未命中时点击无动作（用户决定，如 cn 不弹预约）；
      // 菜单仍在分流目标弹层内，审计态直接展开宿主弹层再测，与语言路由实测互补（issue #231）。
      const hostOverlay = (menu.hostDomIds ?? []).map((hostId) => document.getElementById(hostId)).find(Boolean);
      if (hostOverlay?.hidden) {
        hostOverlay.dataset.auditDirectOpen = 'true';
        window.dispatchEvent(new CustomEvent('onepage-audit-open-overlay', { detail: hostOverlay.id }));
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      const toggle = document.getElementById(menu.toggleId);
      if (!toggle || toggle.disabled || toggle.getClientRects().length === 0) {
        problems.push('menu-missing:' + menu.id);
        continue;
      }
      toggle.click();
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const panel = document.getElementById(menu.panelId);
      if (!panel || panel.hidden || panel.getClientRects().length === 0) {
        problems.push('menu-closed:' + menu.id);
        continue;
      }
      checkedMenus += 1;
      for (const spec of menu.items ?? []) {
        const control = document.getElementById(spec.id);
        if (!control || !panel.contains(control) || !control.hasAttribute('data-action')) {
          problems.push('menu-item:' + spec.id);
          continue;
        }
        if (control.disabled || control.getAttribute('aria-disabled') === 'true') {
          problems.push('menu-disabled:' + spec.id);
          continue;
        }
        if (!control.getClientRects().length) {
          problems.push('menu-hidden:' + spec.id);
          continue;
        }
        const box = control.getBoundingClientRect();
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        if (hit !== control && !control.contains(hit)) { problems.push('menu-hit:' + spec.id); continue; }
        const dispatchId = control.dataset.originalAction ?? control.id;
        const raw = window.OnePageConfig?.actions?.[dispatchId];
        const key = raw?.type === 'menu-select' ? (raw.value ?? null)
          : raw?.key ?? raw?.target ?? (Array.isArray(raw?.targets) ? raw.targets[0] : undefined) ?? raw?.value ?? null;
        const actual = raw && typeof raw.type === 'string' ? { type: raw.type, key: key == null ? null : String(key) } : null;
        if (!spec.action || !actual || spec.action.type !== actual.type || spec.action.key !== actual.key) {
          problems.push('menu-action:' + spec.id + ':expected:' + (spec.action?.type ?? '') + ':' + (spec.action?.key ?? '') + ':actual:' + (actual?.type ?? '') + ':' + (actual?.key ?? ''));
          continue;
        }
        checkedItems += 1;
      }
      const motions = typeof panel.getAnimations === 'function' ? panel.getAnimations() : [];
      if (motions.length) await Promise.all(motions.map((motion) => motion.finished.catch(() => {})));
      panel.scrollTop = 0;
      const panelBox = panel.getBoundingClientRect();
      const viewportBottom = (window.visualViewport?.offsetTop ?? 0) + (window.visualViewport?.height ?? innerHeight);
      if (viewportBottom - panelBox.bottom > 1) {
        if (panel.scrollHeight > panel.clientHeight + 1) problems.push('menu-clip:' + menu.id);
        const fits = (rect) => rect.top >= panelBox.top - 0.5 && rect.bottom <= panelBox.bottom + 0.5;
        for (const spec of menu.items ?? []) {
          const control = document.getElementById(spec.id);
          if (!control || !panel.contains(control)) continue;
          const box = control.getBoundingClientRect();
          const range = document.createRange();
          let ink = null;
          const walker = document.createTreeWalker(control, NodeFilter.SHOW_TEXT);
          while (walker.nextNode()) {
            if (!walker.currentNode.textContent.trim()) continue;
            range.selectNodeContents(walker.currentNode);
            const rect = range.getBoundingClientRect();
            if (rect.width <= 0 && rect.height <= 0) continue;
            ink = ink ? { top: Math.min(ink.top, rect.top), bottom: Math.max(ink.bottom, rect.bottom) } : { top: rect.top, bottom: rect.bottom };
          }
          if (!fits(box) || (ink && !fits(ink))) problems.push('menu-clip:' + spec.id);
        }
      }
      const selectSpecs = (menu.items ?? []).filter((spec) => spec.action?.type === 'menu-select');
      if (selectSpecs.length) {
        const nextFrames = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const settleAnimations = async () => {
          await nextFrames();
          const motions = typeof panel.getAnimations === 'function' ? panel.getAnimations() : [];
          if (motions.length) await Promise.all(motions.map((motion) => motion.finished.catch(() => {})));
          await new Promise((resolve) => requestAnimationFrame(resolve));
        };
        const openMenu = async () => {
          if (toggle.getAttribute('aria-expanded') === 'true' && !panel.hidden && !panel.inert) return;
          toggle.click();
          await settleAnimations();
        };
        for (const spec of selectSpecs) {
          await openMenu();
          const control = document.getElementById(spec.id);
          const value = spec.action.value ?? null;
          const targetIds = Array.isArray(spec.action.targets) ? spec.action.targets : [];
          const statusBefore = document.getElementById('site-status')?.textContent ?? '';
          const c3Before = Array.isArray(window.c3Opened) ? window.c3Opened.length : 0;
          const openedCapture = [];
          const originalOpen = window.open;
          window.open = (...args) => { openedCapture.push(args); return null; };
          let clicked = false;
          try {
            if (control) { control.click(); clicked = true; }
            await settleAnimations();
          } finally { window.open = originalOpen; }
          const closed = Boolean(toggle.getAttribute('aria-expanded') === 'false' && panel.inert === true
            && (panel.hidden || !panel.checkVisibility?.()));
          const statusAfter = document.getElementById('site-status')?.textContent ?? '';
          const noLink = openedCapture.length === 0 && (!Array.isArray(window.c3Opened) || window.c3Opened.length === c3Before)
            && statusAfter === statusBefore;
          const texts = [];
          let textOk = true;
          if (value == null) textOk = targetIds.length === 0;
          else if (!targetIds.length) textOk = false;
          else for (const targetId of targetIds) {
            const target = document.getElementById(targetId);
            if (!target) { textOk = false; texts.push(null); continue; }
            const leaf = target.matches?.('.copy') ? target : (target.querySelector?.('.copy') ?? target);
            const shown = (leaf.textContent ?? '').trim();
            texts.push(shown);
            if (shown !== value) textOk = false;
          }
          await openMenu();
          const reopened = toggle.getAttribute('aria-expanded') === 'true' && !panel.hidden && !panel.inert;
          let persistOk = true;
          if (value != null) for (const targetId of targetIds) {
            const target = document.getElementById(targetId);
            if (!target) { persistOk = false; continue; }
            const leaf = target.matches?.('.copy') ? target : (target.querySelector?.('.copy') ?? target);
            if ((leaf.textContent ?? '').trim() !== value) persistOk = false;
          }
          document.body.click();
          await settleAnimations();
          const outsideClosed = toggle.getAttribute('aria-expanded') === 'false' && panel.inert === true;
          const ok = clicked && closed && noLink && textOk && reopened && persistOk && outsideClosed;
          if (!ok) problems.push('menu-select:' + spec.id + ':' + JSON.stringify({ clicked, closed, noLink, textOk, reopened, persistOk, outsideClosed, texts, value }));
          menuSelects.push({ id: spec.id, ok, checked: true, value, targets: targetIds, texts,
            clicked, closed, noLink, textOk, reopened, persistOk, outsideClosed });
        }
      }
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      if (document.activeElement !== toggle) problems.push('menu-focus:' + menu.id);
    }
    return { problems, expectedMenus: (plan ?? []).length, checkedMenus, expectedItems, checkedItems, menuSelects };
  })();
}

export function readRailGroups(plan) {
  return (async () => {
    const problems = [];
    const rootStyle = getComputedStyle(document.documentElement);
    const rem = parseFloat(rootStyle.fontSize) || 16;
    const probe = document.createElement('div');
    probe.style.cssText = 'position:absolute;visibility:hidden;width:var(--fix-unit)';
    document.body.append(probe);
    const fix = probe.getBoundingClientRect().width || rem;
    probe.remove();
    for (const group of plan ?? []) {
      if (group.missing) { problems.push('rail-missing:' + group.groupId); continue; }
      const scale = (group.unit === 'fix' ? fix : rem) / 200;
      const screen = group.screenDomId ? document.getElementById(group.screenDomId) : null;
      if (screen) {
        window.dispatchEvent(new CustomEvent('onepage-show-screen', { detail: screen.id }));
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      const rail = document.getElementById(group.railDomId);
      const members = (group.members ?? []).map((item) => document.getElementById(item.domId));
      if (!rail || members.some((node) => !node)) { problems.push('rail-missing:' + group.groupId); continue; }
      const railBox = rail.getBoundingClientRect();
      const boxes = members.map((node) => node.getBoundingClientRect());
      for (let index = 1; index < boxes.length; index += 1) {
        const gap = boxes[index].left - boxes[index - 1].right;
        if (group.members[index].gap >= 0 && Math.abs(gap - group.members[index].gap * scale) > 2) problems.push('rail-gap:' + group.members[index].domId);
      }
      const left = Math.min(...boxes.map((box) => box.left)) - railBox.left;
      const right = railBox.right - Math.max(...boxes.map((box) => box.right));
      const bias = group.quadrant === 'center' ? (group.edge + group.span / 2 - group.railWidth / 2) * scale : 0;
      const expected = group.quadrant === 'end' ? group.edgeRight * scale : group.quadrant === 'center' ? railBox.width / 2 - group.span * scale / 2 + bias : group.edge * scale;
      if (Math.abs((group.quadrant === 'end' ? right : left) - expected) > 2) problems.push('rail-edge:' + group.groupId);
      for (const node of members) {
        const box = node.getBoundingClientRect();
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        if (hit !== node && !node.contains(hit)) problems.push('rail-hit:' + node.id);
      }
    }
    return { problems };
  })();
}

export function readPanelScalars(plan) {
  return (async () => {
    const problems = [];
    for (const item of plan ?? []) {
      const screen = item.screenId ? document.getElementById(item.screenId) : null;
      if (screen) {
        window.dispatchEvent(new CustomEvent('onepage-show-screen', { detail: screen.id }));
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      const tabs = item.label ? [...document.querySelectorAll('[data-tab-variant]')].filter((node) => node.dataset.tabVariant === item.label) : [];
      const tab = tabs.find((node) => node.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) || node.getClientRects().length);
      if (item.label && !tab) { problems.push('panel-tab:' + item.path); continue; }
      tab?.click();
      const matches = Object.entries(window.OnePageConfig?.bindings ?? {}).flatMap(([id, binding]) => {
        const path = (binding.fields?.field?.path ?? []).filter((part) => typeof part === 'string').join('.');
        return path === item.path ? [document.getElementById(id)] : [];
      }).filter(Boolean);
      const element = document.getElementById(item.domId) || matches.find((node) => node.closest('[data-device]') && !node.closest('[data-device]').hidden) || matches[0];
      if (!element) { problems.push('panel-missing:' + item.path); continue; }
      for (let attempt = 0; attempt < 12 && !element.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }); attempt += 1) {
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      if (!element.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true })) { problems.push('panel-hidden:' + item.path); continue; }
      const text = element.innerText?.replace(/\s+/g, ' ').trim() ?? '';
      if (text !== item.expected) problems.push('panel-value:' + item.path + ':' + text);
    }
    return { problems };
  })();
}

function writeListRows(data, path, rows, keyName) {
  const parts = path.split('.');
  let cursor = data;
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index];
    if (part.startsWith('slot:')) {
      const key = part.slice(5);
      if (!Array.isArray(cursor)) return;
      const slotIndex = !keyName && /^\d+$/.test(key) ? Number(key) : -1;
      let slot;
      if (slotIndex >= 0) {
        while (cursor.length <= slotIndex) cursor.push({});
        slot = cursor[slotIndex];
      } else {
        if (!keyName) return;
        slot = cursor.find((item) => item?.[keyName] === key);
        if (!slot) { slot = { [keyName]: key }; cursor.push(slot); }
      }
      const leaf = parts[index + 1];
      if (!leaf) return;
      if (index + 1 === parts.length - 1) slot[leaf] = rows;
      else { slot[leaf] ??= {}; cursor = slot[leaf]; }
      index += 1;
      continue;
    }
    if (index === parts.length - 1) { cursor[part] = rows; return; }
    const next = parts[index + 1];
    if (next?.startsWith('slot:')) cursor[part] = Array.isArray(cursor[part]) ? cursor[part] : [];
    else cursor[part] ??= {};
    cursor = cursor[part];
  }
}

export function stateAuditRounds({ dataContract, hosts, manifest }) {
  const fields = dataContract?.fields ?? [];
  const rounds = [];
  for (const end of [...new Set((hosts ?? []).map((host) => host.end))]) {
    const payload = {};
    const expected = [];
    const plan = [];
    for (const host of hosts.filter((item) => item.end === end)) {
      const keys = Object.keys(host.mapping?.values ?? {});
      if (!keys.length) continue;
      const children = [];
      for (const field of fields) {
        if (!field.path?.startsWith(host.listPath + '.*.')) continue;
        const leaf = field.path.split('.').at(-1);
        if (!leaf || leaf === host.leafField || children.some((item) => item.leaf === leaf) || !['text', 'image', 'link'].includes(field.target)) continue;
        children.push({ leaf, target: field.target, types: field.valueTypes ?? [] });
      }
      const rows = Array.from({ length: Math.max(keys.length, 2) }, (_, index) => {
        const key = keys[index % keys.length];
        const row = { [host.leafField]: key };
        for (const child of children) row[child.leaf] = child.types.includes('number') && !child.types.includes('string') ? index + 1 : child.leaf + '-' + (index + 1);
        return row;
      });
      const slotsPath = host.listPath.includes('.slot:') ? host.listPath.slice(0, host.listPath.indexOf('.slot:')) : '';
      const slots = fields.find((field) => field.bindingKind === 'slots' && field.path === slotsPath);
      writeListRows(payload, host.listPath, rows, slots?.mapping?.field ?? null);
      plan.push({ hostId: end + ':' + host.hostRef.id, marker: host.hostRef.id, listId: host.listRef?.id, screen: host.screen, stateKey: host.leafField });
      for (const row of rows) {
        const key = row[host.leafField];
        expected.push({
          hostId: end + ':' + host.hostRef.id, stateKey: host.leafField, label: host.mapping.values[key],
          fields: children.filter((child) => child.target === 'text' && (host.faces.find((face) => face.key === key)?.fields ?? []).includes(child.leaf)).map((child) => ({ key: child.leaf, value: String(row[child.leaf]) })),
          assets: (host.faces.find((face) => face.key === key)?.assetNodeIds ?? []).map((id) => manifest?.assets?.find((asset) => asset.end === end && asset.nodeId === id)?.path).filter(Boolean),
        });
      }
    }
    rounds.push({ end, viewport: end === 'mobile' ? { width: 375, height: 812 } : { width: 1440, height: 900 }, payload, expected, plan });
  }
  return rounds;
}


// issue #243 附则：hot/ 设计外观比对（纯色填充、渐变色标、描边颜色与宽度）。
// 纯函数便于单测；rgbCss 与渲染层 rgb() 输出同一格式 rgba(r,g,b,a4) 无空格。
export function hotAppearanceCss(color, opacity) {
  if (![color?.r, color?.g, color?.b].every(Number.isFinite)) return null;
  const a = (color.a ?? 1) * (opacity ?? 1);
  return 'rgba(' + [color.r, color.g, color.b].map((value) => Math.round(Math.max(0, Math.min(1, value)) * 255)).join(',')
    + ',' + Number(a.toFixed(4)) + ')';
}

export function checkHotAppearance(fact, design) {
  const rgbCss = hotAppearanceCss;
  const style = design?.style ?? {};
  const designFill = (style.fills ?? []).find((fill) => fill.visible !== false);
  const wantFill = designFill?.type === 'SOLID' ? rgbCss(designFill.color, designFill.opacity) : null;
  const wantStroke = style.strokeWeight > 0 ? rgbCss(style.strokeColor) : null;
  let fillOk;
  let wantFillDesc = wantFill;
  if (wantFill) {
    fillOk = fact.fill === wantFill;
  } else if (designFill && ['GRADIENT_LINEAR', 'GRADIENT_RADIAL'].includes(designFill.type)) {
    // 渐变填充：比对 SVG 色标数量/位置/颜色（色标颜色含整体 opacity 的乘算，与渲染层一致）。
    const wantTag = designFill.type === 'GRADIENT_LINEAR' ? 'lineargradient' : 'radialgradient';
    const wantStops = (designFill.gradientStops ?? []).map((stop) => ({
      offset: Math.max(0, Math.min(1, stop.position)),
      color: rgbCss(stop.color, designFill.opacity),
    }));
    fillOk = fact.gradientType === wantTag && Array.isArray(fact.stops)
      && fact.stops.length === wantStops.length
      && fact.stops.every((stop, index) => Math.abs(stop.offset - wantStops[index].offset) <= 0.001
        && stop.color === wantStops[index].color);
    wantFillDesc = JSON.stringify(wantStops);
  } else {
    // 设计没有可识别的可见填充：DOM 里不得多出任何填充（none 除外），否则是假绿。
    fillOk = !fact.fill || fact.fill === 'none';
  }
  // 描边宽度按设计 strokeWeight 核验：rect 的 INSIDE 描边用加宽 stroke + clipPath 模拟（×2），
  // 矢量路径直接描边（×1）。颜色与宽度都必须与设计一致，不能只要求大于零。
  const wantWidth = style.strokeWeight > 0 ? style.strokeWeight * (fact.shapeTag === 'rect' ? 2 : 1) : null;
  // 设计没有描边时，DOM 里不得多出任何描边（含非零宽度），否则是假绿。
  const strokeOk = wantStroke ? fact.stroke === wantStroke
    && Math.abs(Number(fact.strokeWidth) - wantWidth) <= 0.01
    : !fact.stroke && !(Number(fact.strokeWidth) > 0);
  return { pass: fact.hasArt && fact.artCount === 1 && fact.covers && fillOk && strokeOk,
    detail: { hasArt: fact.hasArt, covers: fact.covers, fill: fact.fill, wantFill: wantFillDesc, fillOk,
      stroke: fact.stroke, wantStroke, strokeWidth: fact.strokeWidth, wantStrokeWidth: wantWidth, strokeOk } };
}

// issue #314：hot/ 位图外观判定（纯函数便于单测）——可见宿主必须恰好一张覆盖
// 宿主的 img.art 且有 src/data-src，不得再叠 svg 原语；隐藏宿主即使尚未加载
// 图片也不算缺外观。
export function checkHotImageAppearance(fact) {
  const { imgCount, hasImgSrc, artCount, hostVisible, imgCovers } = fact;
  return { pass: imgCount === 1 && hasImgSrc && artCount === 0 && (!hostVisible || imgCovers),
    detail: { imgCount, hasImgSrc, artCount, hostVisible, imgCovers } };
}

// shape-coverage 可见性口径（静态层与运行时层共用）：checkVisibility 必须参与——
// visibility:hidden 的元素仍有非零盒子，只量盒子会把常显宿主里的隐藏原语判成
// 可见（假绿）。退化线（宽或高近零的水平/垂直线）有一侧非零即有可见像素。
// 该函数被注入页面 evaluate，保持零依赖、无闭包变量。
export function shapeSvgVisibleInPage(svg) {
  if (!svg) return false;
  const box = svg.getBoundingClientRect();
  return Boolean(svg.checkVisibility({ visibilityProperty: true }) && (box.width > 0 || box.height > 0));
}

// 运行时变体核验的纯逻辑判定（静态层/翻转实测数据的合并口径，独立于浏览器）：
// 每个面必须「本面可见、其它状态隐藏」——base 面始终可见的坏页（重叠渲染）必须
// 判 fail。facts 字段：inInitial / visibleAtT0 / flipped / visibleInOwnState /
// hiddenInOtherStates / opened / hostMeasured。
export function classifyShapeStatic(fact) {
  const overlay = fact.inHiddenOverlay;
  const hiddenPanel = fact.inHiddenPanel;
  const activeFace = fact.activeFace;
  // 需要运行时进入状态的行：在非初始变体面、初始隐藏弹层/菜单、或隐藏轮播/Tab 面板里。
  const needsRuntime = Boolean(fact.hasFace && (!activeFace || overlay || hiddenPanel)) || Boolean(overlay) || Boolean(hiddenPanel);
  // 初始态一致性：宿主初始可见（无隐藏弹层/隐藏面板、且是激活面或不在变体结构里）时
  // 原语必须可见；宿主初始隐藏时原语必须不可见。
  const initiallyShown = activeFace && !overlay && !hiddenPanel;
  const stateConsistent = initiallyShown ? fact.visible : !fact.visible;
  return { domId: fact.domId, present: fact.present, hasSvg: fact.hasSvg, visible: fact.visible,
    activeFace, inHiddenOverlay: overlay, inHiddenPanel: hiddenPanel, needsRuntime, initiallyShown, stateConsistent };
}

export async function readShapeStaticFacts(staticPage, domIds) {
  const raw = await staticPage.evaluate((domIds) => domIds.map((domId) => {
    const host = document.getElementById(domId);
    const svg = host?.querySelector('svg.rect-art,svg.vector-art');
    const box = svg?.getBoundingClientRect();
    // 退化线（宽或高近零的水平/垂直线）有一侧非零即有可见像素，不要求两侧都非零。
    // checkVisibility 必须参与：visibility:hidden 的元素仍有非零盒子，只量盒子会把
    // 常显宿主里的隐藏原语判成可见（假绿）。
    const visible = Boolean(svg && svg.checkVisibility({ visibilityProperty: true }) && (box.width > 0 || box.height > 0));
    const face = host?.closest('[data-variant-value]') ?? null;
    const stateHost = face?.closest('[data-state]') ?? null;
    const overlay = host?.closest('[data-overlay][hidden], [data-menu][hidden]') ?? null;
    const hiddenPanel = host?.closest('[data-carousel-item][hidden], [data-carousel-item][inert], [role="tabpanel"][hidden], [role="tabpanel"][inert]') ?? null;
    const activeFace = !face || !stateHost || face.dataset.variantValue === stateHost.dataset.state;
    return { domId, present: Boolean(host), hasSvg: Boolean(svg), visible, hasFace: Boolean(face), activeFace,
      inHiddenOverlay: Boolean(overlay), inHiddenPanel: Boolean(hiddenPanel) };
  }), domIds);
  return raw.map(classifyShapeStatic);
}

export function shapeRuntimeGroups(domIds) {
  const out = new Map();
  for (const domId of domIds) {
    const host = document.getElementById(domId);
    if (!host) continue;
    // 面板即弹层（menu-panel 自带 data-overlay，不再向上找）；菜单面板用
    // data-menu 识别，开层必须带真实 opener（运行时对菜单用 opener 定位/标态）。
    const overlay = host.closest('[data-overlay]');
    const face = host.closest('[data-variant-value]');
    const stateHost = face?.closest('[data-state]') ?? null;
    const menu = overlay?.hasAttribute('data-menu') ?? false;
    const openerId = menu ? (overlay.id.endsWith('-expanded') ? overlay.id.slice(0, -'-expanded'.length) + '-toggle' : null) : null;
    // 嵌套宿主链（最外→最内，不含目标面板自身）：菜单可嵌在弹窗里（预约弹窗内
    // 区号菜单），宿主不开面板的可见性永远为零，开层必须沿链逐层进入。
    const chain = [];
    for (let parent = overlay?.parentElement; parent; parent = parent.parentElement) {
      if (parent.hasAttribute('data-overlay')) chain.unshift(parent.id);
      if (parent.closest('[data-device]') === parent) break;
    }
    const overlayId = overlay?.id ?? '';
    const screenId = host.closest('[data-screen]')?.id ?? null;
    const panel = host.closest('[data-carousel-item][hidden], [data-carousel-item][inert], [role="tabpanel"][hidden], [role="tabpanel"][inert]');
    const panelId = panel?.id ?? null;
    const carouselOwnerId = panel?.matches('[data-carousel-item]') ? (panel.closest('[data-carousel]')?.id ?? null) : null;
    const tabPanelId = panel?.matches('[role="tabpanel"]') ? panel.id : null;
    const key = panelId ? [overlayId, screenId ?? '', panelId].join('::') : overlayId;
    if (!out.has(key)) out.set(key, []);
    out.get(key).push({ domId, overlayId,
      faceValue: face?.dataset.variantValue ?? null,
      stateHostId: stateHost?.id ?? null,
      initialState: stateHost?.dataset.state ?? null,
      screenId, panelId, carouselOwnerId, tabPanelId,
      menu, openerId, chain,
      end: host.closest('[data-device]')?.dataset.device ?? 'pc',
      hostPresent: Boolean(stateHost) });
  }
  return [...out.entries()].map(([groupKey, rows]) => ({
    groupKey, overlayId: rows.find((row) => row.overlayId)?.overlayId ?? rows[0]?.overlayId ?? '', rows }));
}

export function shapePanelRestoreTarget({ targetEnd, targetPanelId, carouselOwnerId, tabPanelId }) {
  const root = document.querySelector('[data-device="' + targetEnd + '"]') ?? document;
  if (tabPanelId) {
    const trigger = [...root.querySelectorAll('[role="tab"]')]
      .find((node) => node.getAttribute('aria-controls') === tabPanelId);
    const group = trigger?.dataset.tabGroup ?? null;
    const allowed = group === null ? null : new Set([...root.querySelectorAll('[role="tab"]')]
      .filter((node) => node.dataset.tabGroup === group)
      .flatMap((node) => (node.getAttribute('aria-controls') ?? '').split(/\s+/).filter(Boolean)));
    const current = [...root.querySelectorAll('[role="tabpanel"]')]
      .find((node) => node.id !== targetPanelId
        && (!allowed || allowed.has(node.id))
        && node.checkVisibility() && !node.closest('[hidden],[inert]'));
    return current ? { kind: 'tab', panelId: current.id } : null;
  }
  if (carouselOwnerId) {
    const owner = document.getElementById(carouselOwnerId);
    const current = [...(owner?.querySelectorAll('[data-carousel-item]') ?? [])]
      .find((node) => node.id !== targetPanelId && node.checkVisibility() && !node.closest('[hidden],[inert]'));
    return current ? { kind: 'carousel', ownerId: carouselOwnerId, panelId: current.id } : null;
  }
  return null;
}

export function shapeRuntimeVerdict(facts) {
  if (facts.opened === false) return { pass: false, reason: '宿主弹层无法打开' };
  if (facts.panelActivated === false) return { pass: false, reason: '隐藏面板未能激活' };
  if (facts.panelRestored === false) return { pass: false, reason: '隐藏面板无法切回初始面板' };
  if (facts.hiddenAfterRestore === false) return { pass: false, reason: '切回初始面板后原语仍然可见' };
  const t0Consistent = facts.inInitial ? Boolean(facts.visibleAtT0) : !facts.visibleAtT0;
  if (!t0Consistent) return { pass: false, reason: facts.inInitial ? '初始态下本面原语不可见' : '初始态下非本面原语泄露可见' };
  if (!facts.hiddenInOtherStates) return { pass: false, reason: '其它状态下原语仍然可见（本面泄露）' };
  if (!facts.inInitial) {
    if (!facts.flipped) return { pass: false, reason: '变体未能驱动到本面状态' };
    if (!facts.visibleInOwnState) return { pass: false, reason: '本面状态下原语不可见' };
  }
  return { pass: true, reason: null };
}

/**
 * issue #251：单个弹窗的像素核验流程（供 auditBrowser 主循环与测试复用）。
 * 经运行时 openOverlay 真实开层（懒加载先行完成），对开层后整视口截图与
 * 「底层页面实测截图 + 遮罩/实底 + Figma 弹窗参考图 alpha 合成」的期望图逐像素
 * 复比，文字遮罩/豁免/阈值与 sec default 同一套口径。打不开、懒加载未完成、
 * 缺参考图一律 fail 或 not_run，绝不静默当作通过。
 */
export async function auditOverlayReference({ page, context, overlayRef, hostScreen, meta, chromium, capture, add, screenshots, results = [], deferredOverlays = null, g2TargetLanguages = null }) {
  const target = overlayRef.overlayId + ':overlay';
  const g2Targets = Array.isArray(g2TargetLanguages)
    ? [...new Set(g2TargetLanguages.filter((lang) => typeof lang === 'string' && lang))] : [];
  auditLog('overlay-enter:' + overlayRef.overlayId);
  const ready = await enterScreenState(page, { end: overlayRef.end, domId: hostScreen.domId, selectedTabs: [] });
  await page.mouse.move(-1, -1);
  await waitForHoverFilter(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await readyForCapture(page, idSelector(hostScreen.domId));
  // 底层页面截图：非全屏弹窗合成的唯一实测底（遮罩按锁定规则乘 0.4）。
  const baseScreenshot = await page.screenshot({ animations: 'allow', scale: 'css' });
  await page.evaluate((id) => window.dispatchEvent(new CustomEvent('onepage-audit-open-overlay', { detail: id })), overlayRef.overlayId);
  const overlayLocator = page.locator(idSelector(overlayRef.overlayId));
  await overlayLocator.waitFor({ state: 'visible', timeout: 3000 }).catch(() => {});
  const opened = await overlayLocator.isVisible();
  if (!opened) {
    add('D04', target + ':open', false, { overlayId: overlayRef.overlayId, reason: 'openOverlay 后弹层仍不可见' });
    return results;
  }
  await page.waitForTimeout(200);
  // 懒加载等齐：弹层内所有可见 img 必须 complete 且解码成功；完不成即「懒加载
  // 未完成」fail，绝不拿未就绪的截屏当通过。
  const lazy = await page.evaluate(async (id) => {
    const host = document.getElementById(id);
    if (!host) return { missing: true };
    const visible = (node) => node.checkVisibility({ visibilityProperty: true }) && node.getBoundingClientRect().width > 0;
    const images = [...host.querySelectorAll('img')].filter(visible);
    const pendingSrc = images.filter((image) => image.hasAttribute('data-src')).length;
    await document.fonts.ready;
    const unfinished = [];
    await Promise.race([
      Promise.all(images.map((image) => Promise.race([
        (image.complete && image.naturalWidth > 0 ? Promise.resolve() : image.decode()).catch(() => 'decode-error')
          .then((result) => { if (result === 'decode-error' || !image.complete || !image.naturalWidth) unfinished.push(image.getAttribute('src') ?? image.dataset.src ?? '(no-src)'); }),
        new Promise((resolve) => setTimeout(resolve, 8000)).then(() => {
          if (!image.complete || !image.naturalWidth) unfinished.push('timeout:' + (image.getAttribute('src') ?? image.dataset.src ?? '(no-src)'));
        }),
      ]))),
      new Promise((resolve) => setTimeout(resolve, 10000)),
    ]);
    return { total: images.length, pendingSrc, unfinished };
  }, overlayRef.overlayId);
  if (lazy.missing) {
    results.push(finding('D04', target, 'not_run', '弹层节点不在页面 DOM 中'));
    return results;
  }
  if (lazy.pendingSrc || lazy.unfinished.length) {
    add('D04', target + ':lazy', false, { reason: '弹窗图片懒加载未完成', ...lazy });
    return results;
  }
  await page.waitForTimeout(150);
  const geometry = await overlayLocator.evaluate((node) => {
    const layout = node.querySelector('.overlay-layout');
    const box = layout?.getBoundingClientRect();
    return box ? { x: box.x, y: box.y, width: box.width, height: box.height,
      fullscreen: node.classList.contains('overlay-fullscreen'), viewport: { width: innerWidth, height: innerHeight } } : null;
  });
  if (!geometry) {
    results.push(finding('D04', target, 'not_run', '弹层缺 overlay-layout 尺寸容器'));
    return results;
  }
  const expectedW = overlayRef.frameWidth;
  const expectedH = overlayRef.frameHeight;
  const overlayMeta = (meta?.nodes ?? []).find((row) => row.domId === overlayRef.overlayId && row.end === overlayRef.end);
  const expectedFullscreen = overlayMeta ? overlayMeta.fullscreen === true : geometry.fullscreen;
  if (overlayMeta && geometry.fullscreen !== expectedFullscreen) {
    add('D04', target + ':fullscreen-mismatch', false, { expectedFullscreen, domFullscreen: geometry.fullscreen });
  }
  const geometryOk = Math.abs(geometry.width - expectedW) <= 1 && Math.abs(geometry.height - expectedH) <= 1
    && Math.abs(geometry.x - Math.max(0, (overlayRef.viewport.width - expectedW) / 2)) <= 2
    && (!expectedFullscreen ? Math.abs(geometry.y - Math.max(0, (overlayRef.viewport.height - expectedH) / 2)) <= 2
      : geometry.y >= -2 && geometry.y <= 2);
  add('D04', target + ':geometry', geometryOk, {
    expected: { width: expectedW, height: expectedH },
    actual: { x: geometry.x, y: geometry.y, width: geometry.width, height: geometry.height },
    fullscreen: expectedFullscreen, domFullscreen: geometry.fullscreen });
  const placement = overlayPlacement({ frameWidth: expectedW, frameHeight: expectedH,
    viewport: overlayRef.viewport, fullscreen: expectedFullscreen });
  // 外语分流弹窗（foreign-target）像素核验延后到 E（issue #251 后续批）：外语文字
  // 只在对应语言页有正确字体与文案语境；基础语言页上字形必然回落系统字体，
  // liveTextProof 的元素盒遮罩验证会炸，且即使遮住文字区，遮罩外围的笔画出血/字距
  // 差也会让非文字区像素比对假红——字体相关的核验在 C3 结构性上做不出可靠结论。
  // 这里只留结构核验（开层/懒加载/几何已照常入账），跳过合成与像素比对，写 pass 级
  // deferred 义务移交 E 强制消费（闭环闸在 e-build/f-proof）。deferred 绝不算 fail
  // 或 not_run：它是「结构核验通过 + 像素义务显式移交」的确定性结论。
  // 路由判定（不是 verifyIn）：languages 含除 'direct' 外任何语言码即该弹窗是外语分流
  // 目标（langTargets 命中）——其内容是该外语原文、基础页无对应字体，C3 结构性上无法
  // 可靠像素核验。languages 只有 'direct' 的才是基础语言弹窗，C3 全量验。
  const routed = overlayRef.languages?.some((lang) => lang !== 'direct');
  let fontFallback = false;
  let fontProbeError = null;
  let liveText = [];
  let liveTextError = null;
  if (!routed) {
    // 运行时字体事实判定：direct-only 弹窗仍可能是外语原文（translations 未覆盖的
    // legal/分流文案直接编译进基础语言 HTML）。基础页字体已加载时逐一测量字形字体——
    // 非自定义字体（系统回落）即 C3 无字体真相，必须移交 E。
    fontFallback = await page.evaluate((id) => {
      const host = document.getElementById(id);
      if (!host) return false;
      const nodes = [...host.querySelectorAll('p,span,div,h1,h2,h3')].filter((node) =>
        node.checkVisibility() && (node.textContent ?? '').trim()
        && [...node.childNodes].some((child) => child.nodeType === 3 && child.textContent.trim()));
      for (const node of nodes) {
        const style = getComputedStyle(node);
        const copy = style.fontFamily.split(',')[0].replace(/["']/g, '').trim();
        const loaded = [...document.fonts].some((face) => face.family === copy && face.status === 'loaded');
        if (!loaded) return true;
      }
      return false;
    }, overlayRef.overlayId).catch(() => false);
    // 文字可验性预验：遮罩验证失败（墨迹越出设计盒、字体不对、溢出）即该弹窗的文字
    // 在此页语境下无法像素核验——弹窗是文字主体，文字不可验就没有可比性，整体移交 E。
    // 注意不静默：失败原因原文进 deferred 证据，E 页上若同样失败会再次抛出变 fail。
    try {
      liveText = await liveTextProof(page, context, { ...overlayRef, overlayNodeId: overlayRef.nodeId, nodeId: null }, meta);
    } catch (error) {
      if (error?.fontInstanceFatal) throw error;
      liveTextError = error.message;
    }
  }
  const deferred = routed || fontFallback || Boolean(liveTextError);
  if (deferred) {
    // verifyOn：路由弹窗用 langTargets 语言；direct-only 回落弹窗内容所属语言无法从
    // 路由推出，逐目标语言页试验（字体齐备的语言页才可能出 pass，闭环闸要求至少一条）。
    const verifyOn = g2Targets.length ? g2Targets : routed
      ? overlayRef.languages.filter((lang) => lang !== 'direct')
      : (overlayRef.scopeTargets ?? []);
    const entry = { overlayId: overlayRef.overlayId, end: overlayRef.end, nodeId: overlayRef.nodeId,
      languages: overlayRef.languages, verifyIn: overlayRef.verifyIn, verifyOn,
      fontFallback: fontFallback || undefined, fontProbeError: fontProbeError ?? undefined,
      liveTextError: liveTextError ?? undefined,
      figmaReferenceSha256: overlayRef.sha256, referenceSha256: overlayRef.sha256,
      referencePath: overlayRef.path ?? null, viewport: overlayRef.viewport,
      placement, fullscreen: expectedFullscreen, domFullscreen: geometry.fullscreen, geometryOk,
      reason: routed
        ? '外语分流弹窗只在对应语言页具备真实字体与文案语境，C3 完成结构核验，像素核验移交 E'
        : liveTextError
          ? '弹窗文字遮罩验证失败（墨迹/字体与设计几何不符），此页语境下文字不可像素核验，整体移交 E 逐目标语言页试验'
          : '弹窗文案在基础语言页回落系统字体（译文未覆盖的外语原文），C3 无字体真相，像素核验移交 E 逐目标语言页试验' };
    add('D04', target + ':deferred', true, { ...entry, lazy });
    deferredOverlays?.push(entry);
    auditLog('overlay-deferred:' + overlayRef.overlayId);
    return results;
  }
  if (g2Targets.length) {
    const entry = { overlayId: overlayRef.overlayId, end: overlayRef.end, nodeId: overlayRef.nodeId,
      languages: overlayRef.languages, verifyIn: overlayRef.verifyIn, verifyOn: g2Targets,
      g2AllTargetLocales: true,
      figmaReferenceSha256: overlayRef.sha256, referenceSha256: overlayRef.sha256,
      referencePath: overlayRef.path ?? null, viewport: overlayRef.viewport,
      placement, fullscreen: expectedFullscreen, domFullscreen: geometry.fullscreen, geometryOk,
      reason: 'G2：F 阶段要求全部目标语种对每个可达弹窗完成视觉签核' };
    add('D04', target + ':g2-deferred', true, { ...entry, lazy });
    deferredOverlays?.push(entry);
    auditLog('overlay-g2-deferred:' + overlayRef.overlayId);
  }
  const overlayScreenshot = await page.screenshot({ animations: 'allow', scale: 'css' });
  const composite = compositeOverlayReference({ baseScreenshot: expectedFullscreen ? null : baseScreenshot,
    overlayPng: overlayRef.reference, placement, viewport: overlayRef.viewport, fullscreen: expectedFullscreen });
  liveText = await liveTextProof(page, context, { ...overlayRef, overlayNodeId: overlayRef.nodeId, nodeId: null }, meta);
  const compositeSha = createHash('sha256').update(composite).digest('hex');
  const overlayProof = { overlayId: overlayRef.overlayId, languages: overlayRef.languages, verifyIn: overlayRef.verifyIn,
    figmaReferenceSha256: overlayRef.sha256, baseScreenshotSha256: expectedFullscreen ? null : createHash('sha256').update(baseScreenshot).digest('hex'),
    placement, fullscreen: expectedFullscreen, domFullscreen: geometry.fullscreen, compositeSha256: compositeSha, lazy };
  screenshots.push(...await capture({ ...overlayRef, reference: composite, sha256: compositeSha,
    local: [], textMasks: [], approved: [], requiredLocal: [], hiddenOverlays: [], skippedLocal: [] },
    overlayScreenshot, { ...ready, chromium, liveText, overlayProof }, results));
  auditLog('overlay-done:' + overlayRef.overlayId);
  return results;
}

/**
 * 弹窗覆盖闭环判定（纯函数，供测试与主循环共用）：每个 overlayRefs 条目必须要么
 * 有像素比对行（screenshots 里同 overlayId/caseId=overlay），要么有 deferred 义务
 * 移交。两条出路都不存在即「核验静默漏掉」，返回未覆盖清单。
 */
export function judgeOverlayCoverage(overlayRefs, screenshots, deferredOverlays) {
  return (overlayRefs ?? []).filter((row) =>
    !screenshots.some((item) => item.domId === row.overlayId && item.caseId === 'overlay')
    && !(deferredOverlays ?? []).some((item) => item.overlayId === row.overlayId))
    .map((row) => row.overlayId);
}

function modalResidual(id) {
  const node = document.getElementById(id);
  const visible = Boolean(node && !node.hidden && node.checkVisibility({ visibilityProperty: true }));
  return { hidden: !node || node.hidden === true, inert: !node || node.inert === true, locked: document.documentElement.classList.contains('is-locked'), visible };
}

async function clickOpener(page, openerDomId) {
  const selector = idSelector(openerDomId);
  if (await page.locator(selector).count() !== 1) return { hit: false, reason: 'missing-opener' };
  const hit = await hitTarget(page, selector);
  if (!hit.ok) return { hit: false, reason: 'opener-not-hit' };
  await page.locator(selector).click();
  return { hit: true };
}

async function revealOpener(page, row, meta) {
  if (await page.locator(idSelector(row.openerDomId)).count() === 1 && (await hitTarget(page, idSelector(row.openerDomId))).ok) return;
  const opener = (meta?.nodes ?? []).find((node) => node.domId === row.openerDomId && (!row.end || node.end === row.end));
  const screen = opener?.module ? (meta?.nodes ?? []).find((node) => node.end === opener.end && node.role === 'sec' && node.nodeId === opener.module) : null;
  if (screen && row.end) {
    try { await showScreen(page, row.end, screen.domId); } catch { /* 触发器不在屏链上时仍尝试直接命中 */ }
  }
}

/** 从真实触发按钮打开弹窗并采集关闭 / 滚动 / resize / 切端 / 切语言事实。 */
export function unreachableModalFinding(row, target) {
  return finding('D08', target, 'n_a', '父弹窗没有可达页面入口链：' + row.nestedParentDomId);
}

export const WIDTH_PANEL_SHORT_VIEWPORT = Object.freeze({ width: 430, height: 540 });

export function widthPanelShortViewportEligible(row, panelMeta, viewport) {
  if (!panelMeta || !row) return false;
  if (row.deferred || row.expectClosed || row.unreachableParent || !row.openerDomId || !row.modalId) return false;
  return !(viewport?.width === WIDTH_PANEL_SHORT_VIEWPORT.width
    && viewport?.height === WIDTH_PANEL_SHORT_VIEWPORT.height);
}

export async function probeWidthPanelShortViewport({ row, panelMeta, viewport, setup, probe }) {
  if (!widthPanelShortViewportEligible(row, panelMeta, viewport)) return [];
  if (typeof setup !== 'function' || typeof probe !== 'function') throw new Error('短宽复测缺 setup/probe');
  const shortViewport = { ...WIDTH_PANEL_SHORT_VIEWPORT };
  const short = await setup(shortViewport);
  try {
    return [{ viewport: shortViewport, observation: await probe(short.page, row, shortViewport) }];
  } finally {
    await short.context.close();
  }
}

export async function probeModalEntry(page, row, meta, viewport) {
  if (row?.deferred) return { skipped: true, plan: row, reason: 'foreign-deferred' };
  if (row?.unreachableParent) return { skipped: true, plan: row, reason: 'unreachable-parent' };
  if (!row?.openerDomId) return { skipped: true, plan: row, reason: 'no-opener' };
  const openAncestors = async () => {
    const chain = Array.isArray(row.openChain) && row.openChain.length
      ? row.openChain
      : (row.nestedParentDomId && row.parentOpenerDomId
        ? [{ openerDomId: row.parentOpenerDomId, modalId: row.nestedParentDomId }]
        : []);
    if (!chain.length) return { ok: true, steps: [] };
    const steps = [];
    for (const step of chain) {
      await revealOpener(page, { ...row, openerDomId: step.openerDomId, nestedParentDomId: null }, meta);
      const stepOpen = await clickOpener(page, step.openerDomId);
      await page.locator(idSelector(step.modalId)).waitFor({ state: 'visible', timeout: 1000 }).catch(() => {});
      const stepVisible = await page.locator(idSelector(step.modalId)).count() === 1
        && await page.locator(idSelector(step.modalId)).isVisible().catch(() => false);
      steps.push({ ...step, hit: stepOpen.hit, reason: stepOpen.reason ?? null, opened: stepVisible });
      if (!stepOpen.hit || !stepVisible) break;
    }
    return { ok: steps.length === chain.length && steps.every((s) => s.hit && s.opened), steps };
  };
  if (row.expectClosed) {
    await revealOpener(page, row, meta);
    const opened = await clickOpener(page, row.openerDomId);
    const openedModalId = await page.evaluate(() => [...document.querySelectorAll('[data-overlay]')].find((item) => !item.hidden && !item.hasAttribute('data-menu'))?.id ?? null);
    return { plan: row, hit: opened.hit, openedModalId };
  }
  const parentChain = await openAncestors();
  await revealOpener(page, row, meta);
  const opened = await clickOpener(page, row.openerDomId);
  const modal = page.locator(idSelector(row.modalId));
  await modal.waitFor({ state: 'visible', timeout: 1000 }).catch(() => {});
  const visible = await modal.count() === 1 && await modal.isVisible();
  const openedModalId = await page.evaluate((expected) => {
    const node = document.getElementById(expected);
    if (node && !node.hidden) return node.id;
    return [...document.querySelectorAll('[data-overlay]')].find((item) => !item.hidden && !item.hasAttribute('data-menu'))?.id ?? null;
  }, row.modalId);
  const modalMeta = (meta?.nodes ?? []).find((item) => item.domId === row.modalId && (!row.end || item.end === row.end));
  const expectedWidthPanel = modalMeta?.widthPanel ?? null;
  if (visible && expectedWidthPanel) {
    await page.waitForFunction(({ modalId, artId }) => {
      const host = document.getElementById(modalId);
      if (!host || host.hidden) return false;
      if (host.getAnimations?.().some((animation) => animation.playState === 'running')) return false;
      const artHost = artId ? document.getElementById(artId) : null;
      const image = artHost ? (artHost.tagName === 'IMG' ? artHost : artHost.querySelector('img')) : null;
      return Boolean(image && image.complete && image.naturalWidth > 0);
    }, { modalId: row.modalId, artId: expectedWidthPanel.artId }, { timeout: 1500 }).catch(() => {});
  }
  const measured = visible ? await modal.evaluate((node, expectedPanel) => {
    const color = getComputedStyle(node).backgroundColor;
    const parts = color.match(/rgba?\(([^)]+)\)/)?.[1].split(',').map((part) => part.trim()) ?? [];
    const alpha = parts.length >= 4 ? Number(parts[3]) : (color === 'transparent' ? 0 : 1);
    const content = node.querySelector(':scope > .overlay-content, .overlay-content');
    const backdrop = node.querySelector('.overlay-backdrop');
    const layout = node.querySelector('.overlay-layout');
    const close = node.querySelector(':scope > [data-dialog-close], [data-dialog-close]');
    const closeInside = Boolean(close && layout?.contains(close));
    const scaleOf = (target) => {
      if (!target) return 1;
      const value = getComputedStyle(target).transform;
      if (!value || value === 'none') return 1;
      try { return new DOMMatrix(value).a || 1; } catch { return 1; }
    };
    const layoutScale = scaleOf(layout);
    const closeScale = scaleOf(close);
    const scroller = node.querySelector('.overlay-content');
    const domWidthPanel = node.hasAttribute('data-width-panel');
    const panelMode = Boolean(expectedPanel || domWidthPanel);
    let widthPanel = null;
    let panelNeeded = false;
    const panelScroller = content ?? scroller ?? node;
    if (panelMode) {
      panelScroller.scrollTop = 0;
      const panelArtId = expectedPanel?.artId ?? node.getAttribute('data-width-panel-art');
      const artHost = panelArtId ? document.getElementById(panelArtId) : null;
      const artImage = artHost ? (artHost.tagName === 'IMG' ? artHost : artHost.querySelector('img')) : null;
      const artBox = artImage ? artImage.getBoundingClientRect() : null;
      const chainVisible = (element) => {
        for (let current = element; current; current = current.parentElement) {
          const style = getComputedStyle(current);
          if (current.hidden || current.inert || style.display === 'none' || style.visibility === 'hidden'
            || Number(style.opacity) <= 0.01) return false;
          if (current === node) break;
        }
        return true;
      };
      const artLoaded = Boolean(artImage && artImage.complete && artImage.naturalWidth > 0);
      const artVisible = Boolean(artImage && artBox && artBox.width > 0 && artBox.height > 0
        && artLoaded && chainVisible(artImage));
      const layoutBox = layout?.getBoundingClientRect();
      const closeBoxNow = close?.getBoundingClientRect();
      const frameWidth = Number(expectedPanel?.frameWidth ?? node.dataset.widthPanelFrameWidth);
      const ratio = frameWidth > 0 ? innerWidth / frameWidth : null;
      const expectedCloseBox = expectedPanel?.closeBox ?? null;
      const rootFont = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      const closeSizeExpected = expectedCloseBox
        ? { width: expectedCloseBox.w * rootFont / 200, height: expectedCloseBox.h * rootFont / 200 }
        : null;
      const expectedClose = layoutBox && expectedCloseBox && ratio
        ? { x: (expectedCloseBox.x + expectedCloseBox.w / 2) * ratio,
          y: layoutBox.top + (expectedCloseBox.y + expectedCloseBox.h / 2) * ratio }
        : null;
      const actualClose = closeBoxNow && closeBoxNow.width > 0
        ? { x: closeBoxNow.left + closeBoxNow.width / 2, y: closeBoxNow.top + closeBoxNow.height / 2,
          width: closeBoxNow.width, height: closeBoxNow.height }
        : null;
      const closeHit = Boolean(close && closeBoxNow && closeBoxNow.width > 0
        && close.contains(document.elementFromPoint(closeBoxNow.left + closeBoxNow.width / 2, closeBoxNow.top + closeBoxNow.height / 2)));
      const scrollMaxBefore = Math.max(0, panelScroller.scrollHeight - panelScroller.clientHeight);
      panelNeeded = scrollMaxBefore > 1 || Boolean(layoutBox && layoutBox.height > innerHeight + 2);
      widthPanel = {
        expected: expectedPanel,
        domMarker: domWidthPanel,
        artId: panelArtId,
        artPresent: Boolean(artImage),
        artVisible,
        artLoaded,
        artRect: artBox ? { left: artBox.left, right: artBox.right, top: artBox.top, bottom: artBox.bottom, width: artBox.width, height: artBox.height } : null,
        layoutRect: layoutBox ? { left: layoutBox.left, right: layoutBox.right, top: layoutBox.top, bottom: layoutBox.bottom, width: layoutBox.width, height: layoutBox.height } : null,
        viewport: { width: innerWidth, height: innerHeight },
        closePresent: Boolean(actualClose),
        closeRect: actualClose,
        closeExpected: expectedClose,
        closeCenterError: expectedClose && actualClose ? { x: Math.abs(actualClose.x - expectedClose.x), y: Math.abs(actualClose.y - expectedClose.y) } : null,
        closeSizeExpected,
        closeSizeError: closeSizeExpected && actualClose
          ? { width: Math.abs(actualClose.width - closeSizeExpected.width), height: Math.abs(actualClose.height - closeSizeExpected.height) }
          : null,
        closeHit,
        scroll: { needed: panelNeeded },
      };
    }
    const needed = Boolean(scroller && scroller.scrollHeight > scroller.clientHeight + 2);
    if (needed) scroller.scrollTop = scroller.scrollHeight;
    const scrolledTop = scroller ? scroller.scrollTop : 0;
    if (panelMode) {
      const scrollHost = panelScroller;
      scrollHost.scrollTop = scrollHost.scrollHeight;
      const scrollMax = Math.max(0, scrollHost.scrollHeight - scrollHost.clientHeight);
      const endTop = scrollHost.scrollTop;
      const maxReached = Math.abs(endTop - scrollMax) <= 1;
      const layoutAfter = layout?.getBoundingClientRect();
      const controls = layout ? [...layout.querySelectorAll('button,[data-action],[href]')].filter((element) => {
        if (element.closest('[hidden],[inert]')) return false;
        if (typeof element.checkVisibility === 'function') {
          if (!element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
        } else if (element.offsetParent === null) return false;
        const box = element.getBoundingClientRect();
        return box.width > 0 && box.height > 0;
      }) : [];
      let bottomReachable = false;
      if (controls.length) {
        const last = controls.sort((left, right) => right.getBoundingClientRect().bottom - left.getBoundingClientRect().bottom)[0];
        const scrollRect = scrollHost.getBoundingClientRect();
        let lastBox = last.getBoundingClientRect();
        if (lastBox.top < scrollRect.top - 1 || lastBox.bottom > scrollRect.bottom + 1) {
          scrollHost.scrollTop += (lastBox.top + lastBox.height / 2) - (scrollRect.top + scrollRect.height / 2);
          lastBox = last.getBoundingClientRect();
        }
        const insideView = lastBox.top >= -2 && lastBox.bottom <= innerHeight + 2
          && lastBox.left >= -2 && lastBox.right <= innerWidth + 2;
        const centerX = Math.min(innerWidth - 1, Math.max(1, lastBox.left + lastBox.width / 2));
        const centerY = Math.min(innerHeight - 1, Math.max(1, lastBox.top + lastBox.height / 2));
        const hit = last.contains(document.elementFromPoint(centerX, centerY));
        bottomReachable = insideView && hit;
      } else {
        const bottomEdge = layoutAfter?.bottom;
        bottomReachable = maxReached && Number.isFinite(bottomEdge)
          && bottomEdge <= innerHeight + 2 && bottomEdge >= -2;
      }
      widthPanel.scroll = {
        needed: panelNeeded,
        max: scrollMax,
        endTop,
        maxReached,
        scrolled: endTop > 0.5,
        bottomReachable,
        controlCount: controls.length,
        scrollHeight: scrollHost.scrollHeight,
        clientHeight: scrollHost.clientHeight,
      };
      scrollHost.scrollTop = 0;
      widthPanel.scroll.backTop = scrollHost.scrollTop <= 0.5;
    }
    return {
      scrimAlpha: alpha,
      backdrop: color,
      fullscreen: node.classList.contains('overlay-fullscreen'),
      layered: Boolean(content && content !== node),
      closeInside,
      layoutScale, closeScale,
      scroll: { needed, scrolled: needed ? scrolledTop > 0 : true },
      pair: node.dataset.modalPair || '',
      widthPanel,
    };
  }, expectedWidthPanel) : { scrimAlpha: 0, layered: false, fullscreen: false, scroll: { needed: false, scrolled: true }, closeInside: false, layoutScale: 1, closeScale: 1, pair: '', widthPanel: null };
  if (visible && (expectedWidthPanel || measured.widthPanel?.domMarker)) {
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  }
  let nested = null;
  if (row.nestedParentDomId) {
    nested = await page.evaluate((ids) => {
      const parent = document.getElementById(ids.parent);
      const child = document.getElementById(ids.child);
      const parentBox = parent?.getBoundingClientRect();
      const childBox = child?.getBoundingClientRect();
      const parentZ = parent ? Number(getComputedStyle(parent).zIndex) || 0 : 0;
      const childZ = child ? Number(getComputedStyle(child).zIndex) || 0 : 0;
      const domNested = Boolean(parent && child && parent.contains(child));
      return {
        domNested,
        parentOpen: Boolean(parent && !parent.hidden),
        childOpen: Boolean(child && !child.hidden),
        childAbove: Boolean(childBox && parentBox && childZ > parentZ),
      };
    }, { parent: row.nestedParentDomId, child: row.modalId });
    nested.parentChainOk = parentChain.ok;
    nested.parentChainSteps = parentChain.steps;
  }
  const closeId = visible ? await page.evaluate((modalId) => {
    const host = document.getElementById(modalId);
    const marked = host?.querySelector('[data-dialog-close]');
    if (marked?.id) return marked.id;
    for (const button of host?.querySelectorAll('[data-action]') ?? []) {
      const action = window.OnePageConfig?.actions?.[button.id];
      if (['close-modal', 'close-menu'].includes(action?.type) && (action.targets ?? []).includes(modalId)) return button.id;
    }
    return null;
  }, row.modalId) : null;
  const reopen = async () => {
    await openAncestors();
    await clickOpener(page, row.openerDomId);
    await modal.waitFor({ state: 'visible', timeout: 1000 }).catch(() => {});
  };
  let close = { hasControl: Boolean(closeId), closed: true, residual: { hidden: true, visible: false, locked: false } };
  if (closeId) {
    const hit = await hitTarget(page, idSelector(closeId));
    if (hit.ok) await page.locator(idSelector(closeId)).click();
    else close = { hasControl: true, closed: false, residual: { hidden: false, visible: true, locked: true } };
    if (hit.ok) {
      await page.waitForTimeout(30);
      const closed = !(await modal.isVisible().catch(() => false));
      close = { hasControl: true, closed, residual: await page.evaluate(modalResidual, row.modalId) };
    }
  }
  await reopen();
  await page.keyboard.press('Escape');
  await page.waitForTimeout(30);
  const escape = { closed: !(await modal.isVisible().catch(() => false)), residual: await page.evaluate(modalResidual, row.modalId) };
  await reopen();
  const backdropDismiss = await page.evaluate((modalId) => {
    const host = document.getElementById(modalId);
    if (!host?.hasAttribute('data-dismiss-backdrop')) return { applicable: false, closed: true, residual: { hidden: true, visible: false, locked: false } };
    const hit = document.elementFromPoint(2, 2);
    const outside = Boolean(hit && (hit === host || hit.classList?.contains('overlay-backdrop') || hit.classList?.contains('overlay-mask')));
    return { applicable: outside, x: 2, y: 2 };
  }, row.modalId);
  if (backdropDismiss.applicable) {
    await page.mouse.click(backdropDismiss.x, backdropDismiss.y);
    await page.waitForTimeout(30);
    backdropDismiss.closed = !(await modal.isVisible().catch(() => false));
    backdropDismiss.residual = await page.evaluate(modalResidual, row.modalId);
  }
  await reopen();
  const width = viewport?.width ?? 1280;
  const height = viewport?.height ?? 720;
  await page.setViewportSize({ width, height: Math.max(320, height - 40) });
  await page.waitForTimeout(40);
  const resize = { open: await modal.isVisible().catch(() => false) };
  await page.setViewportSize({ width, height });
  let switchEnd = { applicable: false, open: true };
  if (measured.pair && row.end) {
    const other = row.end === 'mobile' ? 'pc' : 'mobile';
    const otherSize = sizes[other]?.[0];
    const paired = await page.locator('[data-device="' + other + '"] [data-modal-pair="' + measured.pair.replace(/"/g, '') + '"]').count();
    if (paired && otherSize) {
      switchEnd.applicable = true;
      await page.setViewportSize({ width: otherSize[0], height: otherSize[1] });
      await page.waitForTimeout(50);
      switchEnd.open = await page.locator('[data-device="' + other + '"] [data-modal-pair="' + measured.pair.replace(/"/g, '') + '"]').evaluate((node) => !node.hidden).catch(() => false);
      await page.setViewportSize({ width, height });
      await page.waitForTimeout(30);
    }
  }
  await reopen();
  const language = (row.languages ?? []).find((lang) => lang !== 'direct');
  let switchLanguage = { applicable: false, open: true };
  if (language) {
    switchLanguage.applicable = true;
    await page.evaluate((lang) => window.dispatchEvent(new CustomEvent('onepage-audit-set-language', { detail: lang })), language);
    await page.waitForTimeout(30);
    switchLanguage.open = await page.evaluate(() => [...document.querySelectorAll('[data-overlay]')].some((node) => !node.hidden && !node.hasAttribute('data-menu')));
  }
  await page.keyboard.press('Escape').catch(() => {});
  await page.keyboard.press('Escape').catch(() => {});
  const expectedFullscreen = modalMeta ? modalMeta.fullscreen === true : undefined;
  return {
    plan: row,
    hit: opened.hit,
    openedModalId,
    scrimAlpha: measured.scrimAlpha,
    backdrop: measured.backdrop,
    fullscreen: measured.fullscreen,
    ...(expectedFullscreen !== undefined ? { expectedFullscreen } : {}),
    layered: measured.layered,
    closeOwnSize: { layoutScale: measured.layoutScale, closeScale: measured.closeScale, closeInsideLayout: measured.closeInside },
    close, escape, backdropDismiss, nested,
    scroll: measured.scroll,
    widthPanel: measured.widthPanel,
    widthPanelExpected: expectedWidthPanel,
    resize, switchEnd, switchLanguage,
  };
}

export async function readVectorManifest(page) {
  return page.evaluate(() => {
    const node = document.getElementById('onepage-vector-manifest');
    const text = node?.content?.textContent || node?.textContent || '';
    if (!text.trim()) return [];
    try { return JSON.parse(text); } catch { return []; }
  });
}

export async function readVectorFacts(page, manifest, options = {}) {
  const timeoutMs = Number.isFinite(Number(options?.timeoutMs)) && Number(options.timeoutMs) > 0
    ? Number(options.timeoutMs)
    : 2000;
  return page.evaluate(async ({ rows, waitMs }) => Promise.all(rows.map(async (row) => {
    const host = (row.domId && document.getElementById(row.domId))
      || document.querySelector('[data-vector-node="' + CSS.escape(String(row.nodeId)) + '"]');
    const face = host?.closest('[data-variant-value]') ?? null;
    const stateHost = face?.closest('[data-state]') ?? null;
    const dormant = Boolean(face && stateHost && face.dataset.variantValue !== stateHost.dataset.state);
    const modal = host?.closest('[data-overlay]:not([data-menu])') ?? null;
    const screen = host?.closest('[data-screen]');
    const offscreen = Boolean(screen && !screen.classList.contains('is-current') && !modal);
    const opened = !row.modalId || Boolean(modal && !modal.hidden);
    const hiddenOverlayAncestor = host?.parentElement?.closest('[data-overlay]:not([data-menu])[hidden]') ?? null;
    const ancestor = host?.parentElement?.closest('[hidden],[inert]') ?? null;
    const hiddenAncestor = Boolean(
      ancestor
      && !ancestor.matches('[data-overlay]:not([data-menu])')
      && (!hiddenOverlayAncestor || hiddenOverlayAncestor === modal),
    );
    if (row.output === 'file') {
      const img = host?.matches?.('img') ? host : (host?.querySelector('img.art,img.cover,img.raster-art,img') ?? null);
      const box = (img ?? host)?.getBoundingClientRect();
      const src = img?.getAttribute('src')?.trim() || '';
      const dataSrc = img?.getAttribute('data-src')?.trim() || '';
      const hasSource = Boolean(img && (img.currentSrc || src || dataSrc));
      const active = Boolean(!dormant && !offscreen && !hiddenAncestor && opened);
      let transparent = false;
      if (!img) {
        transparent = true;
      } else if (active) {
        if ((src || img.currentSrc) && !img.complete) {
          img.loading = 'eager';
          await new Promise((resolve) => {
            let done = false;
            const finish = () => {
              if (done) return;
              done = true;
              clearTimeout(timer);
              img.removeEventListener('load', finish);
              img.removeEventListener('error', finish);
              resolve();
            };
            const timer = setTimeout(finish, waitMs);
            img.addEventListener('load', finish, { once: true });
            img.addEventListener('error', finish, { once: true });
            if (img.complete) finish();
          });
        }
        transparent = !(img.complete && img.naturalWidth > 0 && img.naturalHeight > 0);
      } else if (!hasSource || ((src || img.currentSrc) && img.complete && !(img.naturalWidth > 0 && img.naturalHeight > 0))) {
        transparent = true;
      }
      const visible = Boolean(host && host.checkVisibility({ visibilityProperty: true }) && box && (box.width > 0 || box.height > 0));
      return {
        nodeId: row.nodeId,
        domId: row.domId ?? host?.id ?? null,
        modalId: row.modalId ?? null,
        present: Boolean(host),
        transparent,
        visible,
        dormant: Boolean(dormant || hiddenAncestor),
        hiddenAncestor,
        opened,
        offscreen,
      };
    }
    const svg = host?.querySelector('svg.rect-art,svg.vector-art,svg') ?? (host?.matches?.('svg') ? host : null);
    const shape = svg ? [...svg.querySelectorAll('path,rect,line,polygon')].find((item) => !item.closest('clipPath')) : null;
    const fill = shape?.getAttribute('fill');
    const stroke = shape?.getAttribute('stroke');
    const transparent = !shape || ((fill == null || fill === 'none' || fill === 'transparent') && (stroke == null || stroke === 'none' || stroke === 'transparent'));
    const box = (svg ?? host)?.getBoundingClientRect();
    const visible = Boolean(host && host.checkVisibility({ visibilityProperty: true }) && box && (box.width > 0 || box.height > 0));
    return { nodeId: row.nodeId, domId: row.domId ?? host?.id ?? null, modalId: row.modalId ?? null, present: Boolean(host), transparent, visible, dormant: Boolean(dormant || hiddenAncestor), hiddenAncestor, opened, offscreen };
  })), { rows: manifest ?? [], waitMs: timeoutMs });
}

export async function collectVectorFactsByModal(page, endManifest, meta, end, options = {}) {
  const nodes = meta?.nodes ?? [];
  const resolveVectorRow = (row) => ({
    ...row,
    domId: row.domId ?? nodes.find((node) => node.end === end && node.nodeId === row.nodeId)?.domId ?? null,
  });
  await page.evaluate(() => new Promise((resolve) => {
    window.dispatchEvent(new Event('onepage-load-images'));
    requestAnimationFrame(() => resolve());
  }));
  const pageRows = (endManifest ?? []).filter((row) => !row.modalId).map(resolveVectorRow);
  const facts = pageRows.length ? [...await readVectorFacts(page, pageRows, options)] : [];
  const modalIds = [...new Set((endManifest ?? []).map((row) => row.modalId).filter(Boolean))];
  for (const modalId of modalIds) {
    const modalRows = (endManifest ?? []).filter((row) => row.modalId === modalId).map(resolveVectorRow);
    if (!modalRows.length) continue;
    const modalNode = nodes.find((node) => node.end === end && node.nodeId === modalId)
      ?? nodes.find((node) => node.end === end && node.role === 'modal' && (node.nodeId === modalId || node.domId === modalId));
    const domId = modalNode?.domId;
    if (!domId) {
      // 未知 modalId fail-closed：绝不按未开层静默放行。
      for (const row of modalRows) {
        facts.push({
          nodeId: row.nodeId,
          domId: null,
          modalId: row.modalId,
          present: false,
          transparent: false,
          visible: false,
          dormant: false,
          opened: false,
          offscreen: false,
        });
      }
      continue;
    }
    const chain = (modalNode.ancestors ?? [])
      .map((ancestorId) => nodes.find((node) => node.end === end && node.nodeId === ancestorId && node.role === 'modal')?.domId)
      .filter((id) => id && id !== domId);
    await page.evaluate(({ overlayId, chain: overlayChain }) => {
      window.dispatchEvent(new CustomEvent('onepage-audit-open-overlay', { detail: overlayChain.length ? { overlayId, chain: overlayChain } : { overlayId } }));
      window.dispatchEvent(new Event('onepage-load-images'));
    }, { overlayId: domId, chain });
    await page.waitForTimeout(30);
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve())));
    const openedOk = await page.evaluate(({ overlayId, chain: overlayChain, targetEnd }) => {
      const ids = [...overlayChain, overlayId];
      for (const id of ids) {
        const el = document.getElementById(id);
        if (!el || el.hidden) return false;
        const device = el.closest('[data-device]');
        if (device && device.getAttribute('data-device') !== targetEnd) return false;
      }
      const target = document.getElementById(overlayId);
      if (!target) return false;
      const hiddenParentOverlay = target.parentElement?.closest('[data-overlay]:not([data-menu])[hidden]');
      return !hiddenParentOverlay;
    }, { overlayId: domId, chain, targetEnd: end });
    if (!openedOk) {
      for (const row of modalRows) {
        facts.push({
          nodeId: row.nodeId,
          domId: null,
          modalId: row.modalId,
          present: false,
          transparent: false,
          visible: false,
          dormant: false,
          opened: false,
          offscreen: false,
        });
      }
      continue;
    }
    facts.push(...await readVectorFacts(page, modalRows, options));
  }
  return facts;
}

export function menuHitFindings(plan, fact, viewportLabel) {
  const out = [];
  const problems = Array.isArray(fact?.problems) ? fact.problems : [];
  const menuSelects = Array.isArray(fact?.menuSelects) ? fact.menuSelects : [];
  const add = (target, ok, detail) => out.push(observed('D08', target, ok, detail));
  add('menu-hit:' + viewportLabel, problems.length === 0 && fact.checkedMenus === fact.expectedMenus && fact.checkedItems >= fact.expectedItems, fact);
  const selectById = new Map();
  for (const row of menuSelects) {
    if (row?.id && !selectById.has(row.id)) selectById.set(row.id, row);
  }
  const itemProblemsOf = (id) => problems.filter((problem) => problem.endsWith(':' + id)
    || problem.startsWith('menu-action:' + id + ':')
    || problem.startsWith('menu-select:' + id + ':'));
  const reportedSelects = new Set();
  for (const menu of plan ?? []) {
    const menuProblems = problems.filter((problem) => problem.endsWith(':' + menu.id));
    if (menuProblems.length === 0) {
      add(viewportLabel + ':' + menu.toggleId + ':menu-toggle', true, { actionId: menu.toggleId, checked: true });
      for (const spec of menu.items ?? []) {
        if (itemProblemsOf(spec.id).length === 0) {
          add(viewportLabel + ':' + spec.id + ':menu-item', true, { actionId: spec.id, checked: true });
        }
      }
    }
    for (const spec of menu.items ?? []) {
      if (spec.action?.type !== 'menu-select' || reportedSelects.has(spec.id)) continue;
      reportedSelects.add(spec.id);
      const row = selectById.get(spec.id);
      const matchedProblems = [...menuProblems, ...itemProblemsOf(spec.id)];
      const ok = Boolean(row?.ok) && matchedProblems.length === 0;
      if (row) {
        add(viewportLabel + ':' + row.id + ':menu-select', ok, {
          ...row,
          ok,
          actionId: row.id,
          ...(matchedProblems.length ? { problems: matchedProblems } : {}),
        });
      } else {
        add(viewportLabel + ':' + spec.id + ':menu-select', false, {
          id: spec.id,
          actionId: spec.id,
          ok: false,
          checked: false,
          problems: matchedProblems,
        });
      }
    }
  }
  for (const row of menuSelects) {
    if (!row?.id || reportedSelects.has(row.id)) continue;
    reportedSelects.add(row.id);
    add(viewportLabel + ':' + row.id + ':menu-select', Boolean(row.ok), { ...row, actionId: row.id });
  }
  return out;
}

export function pageAssetPaths(page, origin) {
  const paths = [];
  page.on('request', (request) => {
    try {
      const url = new URL(request.url());
      if (origin && url.origin !== origin) return;
      const path = decodeURIComponent(url.pathname).replace(/^\/+/, '');
      if (path) paths.push(path);
    } catch { /* 非法 URL 不计入当前页 */ }
  });
  // 首次 load 事件完成前的请求才算「首屏网络」（xdsite-first-load）：
  // load 后的空闲预取/交互加载不阻塞首屏渲染，不是 premature；
  // 挂listener在 goto 之前，事件序严格对应请求序（数组下标即序位）。
  paths.loadBoundary = null;
  page.once('load', () => { if (paths.loadBoundary === null) paths.loadBoundary = paths.length; });
  return paths;
}

export function prematureAssets(paths, later) {
  const boundary = paths.loadBoundary ?? paths.length;
  return paths.slice(0, boundary).filter((path) => later.includes(path));
}

export function offlineImageProbeOk({ rendered, attempts, prior = 0 }) {
  return rendered.length > 0 && rendered.every((row) => row.fallback) && attempts <= 1 && prior + attempts === 1;
}

function metaNodesForDom(meta, end, domId) {
  return (meta.nodes ?? []).find((node) => node.end === end && node.domId === domId) ?? null;
}

async function readAuditBrowserPid(browser) {
  const session = await browser.newBrowserCDPSession();
  let result;
  let error = null;
  try {
    result = await session.send('SystemInfo.getProcessInfo');
  } catch (sendError) {
    error = sendError;
  } finally {
    try {
      await session.detach();
    } catch (detachError) {
      error = error
        ? new Error((error.message ?? String(error)) + '；CDP detach 失败：' + (detachError?.message ?? String(detachError)))
        : new Error('CDP detach 失败：' + (detachError?.message ?? String(detachError)));
    }
  }
  if (error) throw error;
  const rows = Array.isArray(result?.processInfo) ? result.processInfo : [];
  const browserProcess = rows.find((row) => row?.type === 'browser');
  const pid = Number(browserProcess?.id);
  if (!Number.isInteger(pid) || pid <= 0) throw new Error('未能从 SystemInfo.getProcessInfo 取得 browser PID');
  return pid;
}

function auditPidExists(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error?.code === 'ESRCH') return false;
    if (error?.code === 'EPERM') return true;
    throw error;
  }
}

async function waitForAuditPidExit(pid, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    if (!auditPidExists(pid)) return true;
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

async function closeBrowserFully(browser, label) {
  const issues = [];
  let pid = null;
  if (!browser) return { issues, pid };
  try {
    pid = await readAuditBrowserPid(browser);
  } catch (error) {
    issues.push(label + ' 读取 browser PID 失败：' + (error?.message ?? String(error)));
  }
  try {
    await browser.close();
  } catch (error) {
    issues.push(label + ' browser.close 失败：' + (error?.message ?? String(error)));
  }
  try {
    if (typeof browser.isConnected === 'function' && browser.isConnected()) {
      issues.push(label + ' browser.close 后仍 connected');
    }
  } catch (error) {
    issues.push(label + ' 检查 browser connected 失败：' + (error?.message ?? String(error)));
  }
  if (pid !== null) {
    try {
      if (!(await waitForAuditPidExit(pid))) issues.push(label + ' browser PID 未在限时内退出：' + pid);
    } catch (error) {
      issues.push(label + ' 等待 browser PID 退出失败：' + (error?.message ?? String(error)));
    }
  } else {
    issues.push(label + ' 无法确认 browser PID 已退出');
  }
  return { issues, pid };
}

async function closeServerFully(server, label) {
  if (!server) return [];
  try {
    await server.close();
    return [];
  } catch (error) {
    return [label + ' server.close 失败：' + (error?.message ?? String(error))];
  }
}

function createAuditSetup(browser, origin, meta, errors) {
  return async (viewport, options = {}, sample, probe) => {
      const context = await browser.newContext({ viewport, deviceScaleFactor: 1, serviceWorkers: 'block', ...options });
      const requests = [];
      const failedImages = new Map();
      const responseGate = Promise.withResolvers();
      if (probe) await context.addInitScript((probe) => {
        window.c3Opened = [];
        window.open = (url, target, features) => { window.c3Opened.push({ url, target, features }); return null; };
        if (probe !== true) Object.defineProperty(window, 'OnePageConfig', { configurable: true, set(value) {
          if (probe.link) {
            for (const key of Object.keys(value.links)) value.links[key] = probe.link;
            for (const key of Object.keys(value.languageUrls)) value.languageUrls[key] = probe.link;
            for (const social of Object.values(value.social)) if (social && typeof social === 'object') social.url = probe.link;
          }
          if (probe.video) {
            value.components.backgroundVideo.src = location.origin + '/__c3_video__';
            const calls = window.c3Video = { create: 0, play: 0, pause: 0 };
            window.createBackgroundVideo = (mount) => {
              calls.create++;
              return { play() { calls.play++; mount.dispatchEvent(new Event('playing')); }, pause() { calls.pause++; } };
            };
          }
          Object.defineProperty(window, 'OnePageConfig', { value, configurable: true });
        } });
      }, probe);
      if (sample) await context.addInitScript((enabled) => {
        Object.defineProperty(window, 'OnePageConfig', { configurable: true, set(value) {
          value.dataUrl = enabled ? location.origin + '/__c3_sample__' : null;
          Object.defineProperty(window, 'OnePageConfig', { value, writable: true, configurable: true });
        } });
      }, sample.state !== 'missing');
      await context.route('**/*', async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.origin !== origin) {
          if (sample && request.resourceType() === 'image') failedImages.set(url.href, (failedImages.get(url.href) ?? 0) + 1);
          return route.abort();
        }
        if (url.pathname === '/__c3_sample__' && sample) {
          requests.push({ method: request.method(), cookie: Boolean(request.headers().cookie) });
          await responseGate.promise;
          return route.fulfill({ status: sample.state === '404' ? 404 : sample.state === 'failure' ? 503 : 200, json: sample.data });
        }
        return route.continue();
      });
      const page = await context.newPage();
      const pagePaths = pageAssetPaths(page, origin);
      page.on('crash', () => auditLog('PAGE-CRASH'));
      page.on('close', () => auditLog('page-close'));
      page.on('pageerror', (error) => errors.push({ kind: 'pageerror', message: error.message }));
      page.on('console', (message) => {
        if (message.type() === 'error' && !(sample && (message.location().url.startsWith(origin + '/__c3_sample__?')
            || failedImages.has(message.location().url)))) errors.push({ kind: 'console', message: message.text() });
      });
      // C3 审计带 qa=1 导航，启用 QA/审计驱动入口（正式页不带该参数，入口不注册）。
      const response = await page.goto(origin + '/' + meta.baseLanguage + '.html?qa=1', { waitUntil: 'load' });
      if (!response?.ok()) throw new Error('基础语言 HTML 未正常返回');
      return { page, context, requests, failedImages, pagePaths, releaseResponse: responseGate.resolve };
  };
}

export async function auditBrowser({ root, meta, config, manifest, samples, referenceCases, sourceRails, designDialogs, capture, sourceInventories = null, dataContract = null, obligations = null,
  g1 = false, g1RequiredInteractions = G1_REQUIRED_INTERACTIONS, g1RequiredMenuKinds = G1_REQUIRED_MENU_KINDS,
  g1RequireOverlayStackMarkers = false, g2TargetLanguages = null }) {
  const server = createSafeStaticServer(root);
  const watchdog = setInterval(() => {}, 60000);
  const results = [];
  const screenshots = [];
  const g1Evidence = [];
  const g2Targets = Array.isArray(g2TargetLanguages)
    ? [...new Set(g2TargetLanguages.filter((lang) => typeof lang === 'string' && lang))] : [];
  // shape-coverage 需要进入弹层/变体状态才能量的行（静态层收集），运行时核验后合并出账。
  const shapeRuntimeRows = [];
  let browser;
  let provedStateHosts = null;
  let outerClosed = false;
  const add = (check, target, ok, detail) => results.push(observed(check, target, ok, detail));
  try {
    if (sourceInventories && dataContract) {
      provedStateHosts = proveStateHosts({ inventories: sourceInventories, dataContract });
    }
    const origin = await server.listen();
    ({ browser } = await launchChromium(null, { headless: true }));
    browser.on('disconnected', () => auditLog('BROWSER-DISCONNECTED'));
    const errors = [];
    const setup = createAuditSetup(browser, origin, meta, errors);
    for (const end of meta.ends) {
      auditLog('end-start:' + end);
      for (const [width, height] of sizes[end]) {
        auditLog('layout:' + end + ':' + width + 'x' + height);
        const { page, context } = await setup({ width, height }, { reducedMotion: 'reduce' });
        try {
          const tested = [];
          for (const screen of meta.nodes.filter((row) => row.end === end && row.role === 'sec')) {
            auditLog('layout-screen:' + end + ':' + screen.domId);
            await showScreen(page, end, screen.domId);
            auditLog('layout-shown:' + end + ':' + screen.domId);
            const fact = await page.evaluate(() => ({ width: innerWidth, height: innerHeight, documentWidth: document.documentElement.scrollWidth,
              ends: [...document.querySelectorAll('[data-device]')].filter((node) => node.checkVisibility()).map((node) => node.dataset.device) }));
            const rails=(sourceRails??[]).filter(row=>row.end===end && row.screen===screen.domId);
            for (const rail of rails) {
              const target=page.locator(idSelector(rail.domId));
              const box=await target.count()===1 ? await target.evaluate(railEdgeFact) : null;
              add('D07',rail.domId+':rail:'+width+'x'+height,Boolean(box && box.edge===rail.edge
                && Math.abs(box.left)<=1 && Math.abs(box.right-width)<=1 && box.controls.every(control=>control.hit)
                && box.arts.every((art)=>art.covers)),box);
            }
            if (end==='mobile' && [[375,667],[320,568],[812,375],[375,812],[390,844]].some(([w,h])=>w===width && h===height)) {
              for (const [id,action] of Object.entries(config.actions)) {
                if (action.type!=='open-modal' || !meta.nodes.some(row=>row.end===end && row.module===screen.nodeId && row.domId===id)
                  || !meta.nodes.some(row=>row.domId===action.targets[0] && row.navDialog)) continue;
                const opener=page.locator(idSelector(id));
                const modal=page.locator(idSelector(action.targets[0]));
                const hit=await hitTarget(page,idSelector(id));
                if (hit.ok) await page.mouse.click(hit.x,hit.y);
                const layout=hit.ok && await modal.isVisible() ? await auditNavDialog(page,modal,height>=667) : null;
                const scroll=layout && await auditOverlaySpace(modal,opener);
                await page.keyboard.press('Escape');
                const focus=await opener.evaluate(element=>document.activeElement===element);
                add('D08',id+':nav-dialog:'+width+'x'+height,Boolean(layout?.ok && scroll?.ok && focus),{layout,scroll,focus});
              }
            }
            // issue #236/237 决办：弹窗核验不再局限于手机视口，PC 常见尺寸同样核验
            if ((end === 'mobile' ? [[390,844],[375,812],[375,667],[320,568],[812,375]] : [[1920,1080],[1440,900]]).some(([w,h]) => w === width && h === height)) {
              for (const group of screenDialogGroups(designDialogs, end, screen.nodeId)) {
                const observed = [];
                for (const target of group.targets) {
                  const dialog = meta.nodes.find((row) => row.end === end && row.scope === target.scope && row.nodeId === target.targetNodeId);
                  const fact = { end, scope: target.scope, targetNodeId: target.targetNodeId, domFullscreen: false, metaFullscreen: dialog?.fullscreen === true, scrim: false, alpha: 0, backdrop: null, close: false, anchored: false, contentStayed: !(target.needsScrim || target.needsFullscreenBackdrop), openerFocus: {} };
                  for (const openerRef of target.openers) {
                    const openerId = openerRef?.id ?? openerRef;
                    const openerNode = meta.nodes.find((row) => row.end === end && row.nodeId === openerId && (!openerRef?.scope || row.scope === openerRef.scope));
                    const opener = openerNode ? page.locator(idSelector(openerNode.domId)) : null;
                    const hit = openerNode ? await hitTarget(page, idSelector(openerNode.domId)) : { ok:false };
                    if (hit.ok) await page.mouse.click(hit.x, hit.y);
                    const measured = dialog && hit.ok ? await page.locator(idSelector(dialog.domId)).evaluate((node) => {
                      const close = node.querySelector(':scope > [data-dialog-close]');
                      const token = getComputedStyle(node).getPropertyValue('--dialog-close-right').trim();
                      const probe = document.createElement('span');
                      probe.style.cssText = 'position:absolute;visibility:hidden;width:' + (token || '0px');
                      document.body.appendChild(probe);
                      const expected = token ? probe.getBoundingClientRect().width : null;
                      probe.remove();
                      const box = close?.getBoundingClientRect();
                      const color = getComputedStyle(node).backgroundColor;
                      const parts = color.match(/rgba?\(([^)]+)\)/)?.[1].split(',').map((part) => part.trim()) ?? [];
                      const alpha = parts.length >= 4 ? Number(parts[3]) : (color === 'transparent' ? 0 : 1);
                      const own = node.getBoundingClientRect();
                      // 内容帧核验：overlay-layout 设计宽高换算应贴合视口比例，中心不得偏移
                      const layout = node.querySelector(':scope > .overlay-content .overlay-layout, :scope > .overlay-content');
                      const layoutBox = layout?.getBoundingClientRect();
                      let contentPosition = null;
                      if (layoutBox) {
                        const widthVar = parseFloat(getComputedStyle(layout).width);
                        contentPosition = {
                          width: Math.round(layoutBox.width * 10) / 10,
                          viewport: innerWidth,
                          centerDrift: Math.round((layoutBox.left + layoutBox.width / 2 - innerWidth / 2) * 10) / 10,
                          ok: Math.abs(layoutBox.left + layoutBox.width / 2 - innerWidth / 2) <= 2
                            && Math.abs(widthVar - layoutBox.width) / Math.max(1, widthVar) < 0.05 || widthVar >= innerWidth - 2,
                        };
                      }
                      const rgbOk = parts.length >= 3 && Number(parts[0]) === 0 && Number(parts[1]) === 0 && Number(parts[2]) === 0;
                      return { domFullscreen: node.classList.contains('overlay-fullscreen') && !node.hidden,
                        close: Boolean(box?.width), gap: box ? innerWidth - box.right : null, expected,
                        scrim: rgbOk && alpha >= 0.55 && alpha <= 0.65, alpha, backdrop: color, contentPosition,
                        scrimCovers: own.width >= innerWidth - 1 && own.height >= innerHeight - 1 };
                    }) : null;
                    if (measured) {
                      fact.domFullscreen = measured.domFullscreen;
                      fact.scrim = measured.scrim;
                      fact.alpha = measured.alpha;
                      fact.backdrop = measured.backdrop;
                      fact.close = measured.close;
                      fact.contentPosition = measured.contentPosition;
                      fact.scrimCovers = measured.scrimCovers;
                      fact.anchored = !target.needsClose || (measured.close && measured.expected != null && Math.abs((measured.gap ?? 99) - measured.expected) <= 1);
                    }
                    if (hit.ok && (target.needsScrim || target.needsFullscreenBackdrop) && dialog) {
                      const point = await page.locator(idSelector(dialog.domId)).evaluate((node) => {
                        const child = node.querySelector('.overlay-layout > .module:not(.overlay-backdrop):not([data-dialog-close])');
                        const box = child?.getBoundingClientRect();
                        return box?.width ? { x: box.left + Math.min(16, box.width / 2), y: box.top + Math.min(16, box.height / 2) } : null;
                      });
                      if (point) {
                        await page.mouse.click(point.x, point.y);
                        fact.contentStayed = await page.locator(idSelector(dialog.domId)).evaluate((node) => !node.hidden);
                      }
                    }
                    if (hit.ok) await page.keyboard.press('Escape');
                    fact.openerFocus[openerId] = Boolean(hit.ok && opener && await opener.evaluate((element) => document.activeElement === element));
                  }
                  observed.push(fact);
                }
                const verdict = judgeFullscreenDialogs([group], observed);
                for (const target of group.targets) {
                  const reasons = verdict.failures.filter((item) => item.startsWith(target.targetNodeId) || target.openers.some((openerRef) => item.startsWith((openerRef?.id ?? openerRef) + ':')));
                  add('D08', group.screenId + ':' + target.targetNodeId + ':fullscreen:' + width + 'x' + height, reasons.length === 0, { reasons });
                }
              }
            }
            for (const row of meta.nodes.filter((item) => item.end === end && item.part === 'foreground' && item.module === screen.nodeId)) {
              const present = await page.locator(idSelector(row.domId)).count();
              add('D08', row.domId + ':foreground:' + width + 'x' + height, present === 1, { present });
            }
            tested.push({ screen: screen.domId, fact, ok: fact.width === width && fact.height === height && fact.documentWidth <= width
              && fact.ends.length === 1 && fact.ends[0] === end });
          }
          add('D07', end + ':' + width + 'x' + height, tested.length > 0 && tested.every((row) => row.ok), tested);
        } finally { await context.close(); }
      }
      const adaptive = end === 'pc'
        ? [[1920, 1080], [2560, 1080], [2560, 961], [2560, 960], [2560, 720], [2560, 400]]
        : [[375, 812], [360, 740], [375, 667], [320, 568], [768, 1024], [812, 375]];
      if (sourceInventories) for (const [width, height] of adaptive) {
        auditLog('adaptive:' + end + ':' + width + 'x' + height);
        const { page, context } = await setup({ width, height });
        try {
          const inventory = sourceInventories?.[end];
          const expected = inventory ? adaptiveExpected({
            nodes: allNodesOf(inventory),
            ids: meta.nodes.filter((node) => node.end === end).map((node) => ({ nodeId: node.nodeId, domId: node.domId, scope: node.scope })),
            assets: (manifest?.assets ?? []).filter((item) => !item.end || item.end === end),
            assetsRoot: root,
          }, end, { width, height }) : { missingSource: true };
          await page.evaluate(async () => {
            const images = [...document.querySelectorAll('[data-foreground-piece] > img')];
            await Promise.all(images.map((image) => {
              if (!image.getAttribute('src') && image.dataset.src) image.src = image.dataset.src;
              if (image.complete && image.naturalWidth > 0) return null;
              return new Promise((resolve) => {
                image.addEventListener('load', resolve, { once: true });
                image.addEventListener('error', resolve, { once: true });
              });
            }));
          });
          const fact = await page.evaluate(readAdaptiveInPage, end);
          if (expected.actions?.length) fact.flips = await page.evaluate(readFlips, expected.actions);
          const foreground = expected.foreground ?? [];
          const ownerId = foreground.find((item) => item.anchor)?.id?.split('--p')[0] ?? foreground[0]?.id ?? 'none';
          foregroundPieceBoxes({ querySelector(selector) {
            const id = String(selector).startsWith('#') ? selector.slice(1) : '';
            const node = (fact.foreground ?? []).find((row) => row.id === id);
            if (!node) return null;
            return { hasAttribute: (name) => name === 'data-foreground-group' && !node.anchor, querySelectorAll: () => (fact.foreground ?? []).filter((row) => row.owner === id) };
          } }, ownerId);
          const failures = judgeAdaptiveViewport(expected, fact);
          add('D08', end + ':adaptive:' + width + 'x' + height, failures.length === 0, { failures });
        } finally { await context.close(); }
      }
      const [width, height] = sizes[end][0];
      auditLog('static-nojs:' + end);
      const { page: staticPage, context: staticContext } = await setup({ width, height }, { javaScriptEnabled: false });
      try {
        const fact = await staticPage.locator(screenSelector(end)).evaluateAll((nodes) => nodes.map((node) => ({ id: node.id,
          screenVisible: node.checkVisibility(), images: [...node.querySelectorAll('img')].map((image) => ({ source: image.getAttribute('src'),
            visible: image.checkVisibility({ visibilityProperty: true }), loaded: image.complete && image.naturalWidth > 0 })) })));
        add('D01', end + ':no-js', fact.length > 0 && fact.every((screen) => screen.screenVisible
          && screen.images.every((image) => image.source ? image.loaded : !image.visible)), fact);
        const rotationModel = sourceInventories?.[end] ? buildRotationExpectations({
          inventory: sourceInventories[end], end, metaNodes: meta.nodes ?? [],
          assets: manifest?.assets ?? [], viewport: { width, height }, baseLanguage: meta.baseLanguage ?? null,
          provedStateHosts: provedStateHosts ? provedStateHosts.filter((host) => host.end === end) : null,
        }) : null;
        const geometryNodes = (meta.nodes ?? []).filter((node) => node.end === end && (node.shapeArt || node.rasterPrimitive));
        const checks = await contentChecks(staticPage, meta, end, config.bindings, { extraNodes: geometryNodes });
        const measuredByDom = new Map(checks.map((row) => [row.id, row]));
        const rotationClaimFacts = rotationModel?.claims?.length
          ? await collectRotationClaimDomFacts(staticPage, rotationModel.claims) : [];
        const rotationClaims = rotationModel
          ? judgeRotationInstanceClaims({ model: rotationModel, checks, domFacts: rotationClaimFacts }) : null;
        // D02 位置断言：元素必须在正确屏内（row.location）且几何上不能错得离谱。
        // 用与 D04 相同的 scaledRect 模型在参考视口算期望框——渲染几何确定性部分
        // （absolute/exactRow/fix）由此覆盖；错过半（交集 < 期望面积 50%）才判红，
        // 真稿回归要求：1 阶段联动标题错位 338px / 日期条 x 差 485px 必红，
        // 而厘米级的字体度量/对齐差异不误报（真数据两阶段回放对账）。
        const traceByDom = new Map((meta.nodes ?? []).filter((node) => node.end === end).map((node) => [node.domId, node]));
        const screenByNode = new Map((meta.nodes ?? []).filter((node) => node.end === end && node.role === 'sec').map((node) => [node.nodeId, node]));
        const secOrder = new Map((meta.nodes ?? []).filter((node) => node.end === end && node.role === 'sec').map((node, index) => [node.nodeId, index]));
        // scaledRect 是「屏内相对视口」几何：只对首屏在视口内的元素、以及 fix 视口锚定
        // 元素可解——后续屏在文档流里位于视口外（量测被裁掉），不可比，跳过不判。
        for (const row of checks) {
          if (row.geometryOnly) continue;
          let position = null;
          const trace = traceByDom.get(row.id);
          const screen = trace?.module ? screenByNode.get(trace.module) : null;
          const firstScreen = screen && (secOrder.get(trace.module) ?? 99) === 0;
          const fixAnchored = Boolean(trace?.fixScale || trace?.role === 'fix' || (trace?.ancestors ?? []).some((a) => {
            const owner = (meta.nodes ?? []).find((n) => n.end === end && n.nodeId === a);
            return owner?.fixScale;
          }));
          if (row.measured && screen && (firstScreen || fixAnchored) && (trace.designBox || trace.pageDesignBox)) {
            try {
              const expected = scaledRect(meta, screen, trace, { width, height });
              position = positionConsistent(expected, row.measured);
            } catch { position = null; }
          }
          const positionPass = !position || position.verdict !== false;
          const rotationExpected = rotationModel?.byDom.get(row.id);
          const rotationResult = rotationExpected ? judgeRotationGeometry(rotationExpected, row.geometry) : null;
          const rotationPass = !rotationResult || rotationResult.verdict !== false;
          const detail = { ...row };
          if (rotationExpected) detail.rotationVerified = rotationResult?.verdict === true;
          if (position?.verdict === false) detail.positionMismatch = position.detail;
          if (rotationResult?.verdict === false) detail.rotationMismatch = rotationResult.detail;
          add('D02', row.id, row.matches === 1 && row.text && row.location && row.image && row.device && positionPass && rotationPass
            && row.blueprintScopes.every(({ valid }) => valid), detail);
        }
        if (rotationModel) {
          for (const row of checks.filter((item) => item.geometryOnly)) {
            const expected = rotationModel.byDom.get(row.id);
            if (!expected) continue;
            const result = judgeRotationGeometry(expected, row.geometry);
            if (result.verdict === false) add('D02', row.id + ':rotation', false, { ...result.detail, scope: row.scope, nodeId: row.nodeId });
          }
          for (const item of rotationModel.issues ?? []) {
            add('D02', (item.domId ?? end + ':rotation-claim:' + item.scope + ':' + item.nodeId) + ':rotation-claim', false, item);
          }
          for (const failure of rotationClaims?.failures ?? []) {
            add('D02', failure.domId + ':rotation-claim', false, failure);
          }
          const claimedPageKeys = rotationClaims?.validPageKeys ?? new Set();
          for (const target of rotationModel.expectedTargets) {
            if (target.hasMeta || claimedPageKeys.has(target.key)) continue;
            add('D02', end + ':rotation:' + target.scope + ':' + target.nodeId + ':missing', false, {
              reason: 'expected-measurable-missing-trace', scope: target.scope, nodeId: target.nodeId, role: target.role,
            });
          }
          for (const expected of rotationModel.byDom.values()) {
            const measured = measuredByDom.get(expected.domId);
            if (measured && measured.matches >= 1) continue;
            if (!metaNodesForDom(meta, end, expected.domId)) continue;
            add('D02', expected.domId + ':rotation', false, {
              reason: 'expected-measurable-missing-dom', scope: expected.scope, nodeId: expected.nodeId, mode: expected.mode,
            });
          }
        }
        // issue #245：内联形状原语覆盖核验——凡 trace 记了 shapeArt 的节点，DOM 里必须有
        // 这颗 span 且内部有可见 svg（rect-art/vector-art）。生成期 C2 已硬性拦住未渲染
        // 节点，本查为运行时双保险（防运行时隐藏/移除）。
        // 真实稿 C3 修复：可见性按状态语义判定，不是无差别量尺寸——
        // 初始静态页里弹层没打开、非初始变体面/隐藏轮播面板按设计隐藏，这两类「隐藏」是正确的；
        // 它们的「在对应状态下可见」由后面的 shape-runtime 轮换实测补齐。静态层负责：
        //   · 存在性与 svg 产出（所有行）；
        //   · 初始态一致性——宿主初始可见时原语必须可见，宿主初始隐藏时绝不能显示；
        //   · 把需要状态进入的行记入 shapeRuntimeRows，交给运行时核验（不能漏）。
        const shapeStatic = await readShapeStaticFacts(staticPage,
          meta.nodes.filter((item) => item.end === end && item.shapeArt).map((item) => item.domId));
        for (const fact of shapeStatic) {
          if (fact.needsRuntime) {
            shapeRuntimeRows.push({ end, domId: fact.domId, staticFact: { present: fact.present, hasSvg: fact.hasSvg, stateConsistent: fact.stateConsistent } });
            // 静态部分（存在/svg/初始隐藏正确性）先行入账；运行时部分后面补记同一 target。
            if (!fact.present || !fact.hasSvg || !fact.stateConsistent) {
              add('D08', fact.domId + ':shape-coverage', false, { ...fact, phase: 'static' });
              shapeRuntimeRows.pop();
            }
          } else {
            add('D08', fact.domId + ':shape-coverage', fact.present && fact.hasSvg && fact.visible, { ...fact, phase: 'static' });
          }
        }
        // issue #243：hot/ 热区设计外观核验——painted 的必须有可见 svg 原语且填充/描边
        // 颜色与设计一致；transparent 的不能画任何东西（仍是隐形点击区）。
        const hotRows = meta.nodes.filter((row) => row.end === end && row.role === 'hot' && row.hotPaint);
        if (hotRows.length && sourceInventories) {
          const inventoryNodes = sourceInventories[end] ? allNodesOf(sourceInventories[end]) : [];
          const designByNode = new Map(inventoryNodes.map((node) => [node.id, node]));
          const facts = await staticPage.evaluate((rows) => rows.map(({ domId, nodeId }) => {
            const host = document.getElementById(domId);
            const art = host?.querySelector(':scope > svg.rect-art,:scope > svg.vector-art') ?? null;
            // 真稿修复：clipPath 里的几何是裁剪定义（无 fill/stroke），不是画的形状。
            // querySelector('rect,path') 按文档序会先命中 clipPath 里的 rect，把 fill/stroke
            // 读成 null 造成假红。排除 clipPath 后代，只看实际绘制的形状。
            const shape = art ? [...art.querySelectorAll('rect,path')].find((item) => !item.closest('clipPath')) ?? null : null;
            const box = art?.getBoundingClientRect();
            const hostBox = host?.getBoundingClientRect();
            const imgSelector = ':scope > img.art:not(.nav-selection):not(.disabled-arrow-art):not([data-selected-art])';
            const imgEl = host?.querySelector(imgSelector) ?? null;
            const imgCount = host?.querySelectorAll(imgSelector).length ?? 0;
            const hasImgSrc = Boolean(imgEl?.getAttribute('data-src') || imgEl?.getAttribute('src'));
            const hostVisible = Boolean(host && host.checkVisibility({ visibilityProperty: true })
              && hostBox && hostBox.width > 0 && hostBox.height > 0);
            const imgBox = imgEl?.getBoundingClientRect();
            const imgCovers = !hostVisible || Boolean(imgBox && hostBox
              && imgBox.width >= hostBox.width - 1 && imgBox.height >= hostBox.height - 1);
            const fill = shape?.getAttribute('fill') ?? null;
            // 渐变填充：解析 url(#id) 指向的色标，与设计的 gradientStops 比对（issue #243 附则）。
            const gradientRef = /^url\(#(.+)\)$/.exec(fill ?? '')?.[1];
            const gradientEl = gradientRef ? art?.querySelector('#' + CSS.escape(gradientRef)) : null;
            const stops = gradientEl ? [...gradientEl.querySelectorAll('stop')].map((stop) => ({
              offset: Number(stop.getAttribute('offset')), color: stop.getAttribute('stop-color') })) : null;
            return { domId, nodeId, hasArt: Boolean(art), fill, imgCount, hasImgSrc, hostVisible, imgCovers,
              shapeTag: shape?.tagName?.toLowerCase() ?? null,
              stroke: shape?.getAttribute('stroke') ?? null, strokeWidth: shape?.getAttribute('stroke-width') ?? null,
              gradientType: gradientEl?.tagName?.toLowerCase() ?? null, stops,
              covers: Boolean(box && hostBox && box.width >= hostBox.width - 1 && box.height >= hostBox.height - 1),
              artCount: host?.querySelectorAll(':scope > svg.rect-art,:scope > svg.vector-art').length ?? 0 };
          }), hotRows.map((row) => ({ domId: row.domId, nodeId: row.nodeId, hotPaint: row.hotPaint })));
          for (const fact of facts) {
            const row = hotRows.find((item) => item.domId === fact.domId);
            const design = designByNode.get(fact.nodeId);
            if (row?.hotPaint === 'painted') {
              const verdict = checkHotAppearance(fact, design);
              add('D08', fact.domId + ':hot-appearance', verdict.pass, verdict.detail);
            } else if (row?.hotPaint === 'image') {
              const verdict = checkHotImageAppearance(fact);
              add('D08', fact.domId + ':hot-image', verdict.pass, verdict.detail);
            } else {
              add('D08', fact.domId + ':hot-invisible', fact.artCount === 0 && fact.imgCount === 0,
                { artCount: fact.artCount, imgCount: fact.imgCount });
            }
          }
        }
        const ids = await staticPage.locator('[id]').evaluateAll((nodes) => nodes.map((node) => node.id));
        add('D03', end + ':unique-ids', new Set(ids).size === ids.length, { total: ids.length, unique: new Set(ids).size });
        const css = await staticPage.evaluate((end) => {
          const paths = [...document.styleSheets].map((sheet) => new URL(sheet.href).pathname);
          const invalid = [];
          const visit = (rules, path) => {
            for (const rule of rules) {
              if (rule.style && rule.selectorText) {
                const properties = ['animation-duration','transition-duration','color','font-family'];
                for (const prop of properties) {
                  const value = rule.style.getPropertyValue(prop).trim();
                  if (value && !/^(?:var\(|inherit$|initial$|unset$|currentcolor$|transparent$|0s$)/i.test(value)) invalid.push({ path, selector: rule.selectorText, prop });
                }
              }
              if (rule.cssRules) visit(rule.cssRules, path);
            }
          };
          for (const sheet of document.styleSheets) visit(sheet.cssRules, new URL(sheet.href).pathname);
          return { paths, invalid, styleNodes: document.querySelectorAll('style,[style]').length,
            device: document.querySelector('[data-device="' + end + '"]')?.dataset.device };
        }, end);
        add('D03', end + ':css', css.invalid.length === 0 && css.styleNodes === 0
          && JSON.stringify(css.paths) === JSON.stringify(['/css/styles.css','/css/mobile.css','/css/locales.css']), css);
      } finally { await staticContext.close(); }

      const tabScreens = meta.nodes.filter((screen) => screen.end === end && screen.role === 'sec'
        && meta.tabBindings.some((row) => row.end === end && meta.nodes.some((node) =>
          node.end === end && node.nodeId === row.tab.id && node.scope === row.tab.scope && node.module === screen.nodeId)));
      if (tabScreens.length) {
        for (const reduced of [false,true]) {
          const { page: motionPage, context: motionContext } = await setup({width,height},{reducedMotion:reduced ? 'reduce' : 'no-preference'});
          try {
            for (const screen of tabScreens) {
              const observations = await auditTabMotion(motionPage,screen,end,reduced);
              for (const observation of observations) add('D08',observation.id+':tab-motion:'+reduced,observation.ok,observation);
            }
          } finally { await motionContext.close(); }
        }
      }
      auditLog('reduced-assets:' + end);
      const { page, context, pagePaths } = await setup({ width, height }, { reducedMotion: 'reduce' }, undefined, true);
      try {
        const screens = meta.nodes.filter((row) => row.end === end && row.role === 'sec');
        const session = await context.newCDPSession(page);
        await session.send('DOM.enable');
        await session.send('CSS.enable');
        for (const screen of screens) {
          auditLog('screen:' + end + ':' + screen.domId);
          await showScreen(page, end, screen.domId);
          const selector = idSelector(screen.domId);
          const state = await readyForCapture(page, selector);
          if (screen === screens[0]) {
            const first = meta.nodes.filter((row) => row.end === end && (!row.module || row.module === screen.nodeId)).map((row) => row.asset);
            const later = meta.nodes.filter((row) => row.asset && (row.end !== end || (row.module && row.module !== screen.nodeId)) && !first.includes(row.asset)).map((row) => row.asset);
            const premature = prematureAssets(pagePaths, later);
            const hero = await page.locator('[data-device="' + end + '"] .is-current img[data-hero-background]').evaluateAll((images) => images.map((image) => ({
              url: image.currentSrc ? new URL(image.currentSrc).pathname : null, priority: image.fetchPriority, loading: image.loading, loaded: image.complete && image.naturalWidth > 0 })));
            add('D11', end + ':initial-network', premature.length === 0 && hero.every((image) => image.url && image.priority === 'high' && image.loading === 'eager' && image.loaded),
              { premature, hero, images: state.images });
          }
          add('D11', screen.domId + ':reduced', await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches
            && [...document.querySelectorAll('video')].every((video) => video.paused)), state);
          const targets = await page.locator('[data-device="' + end + '"] :is(button,a[href])').evaluateAll((nodes) => nodes
            .filter((node) => node.checkVisibility() && !node.closest('[inert],[hidden]') && node.getBoundingClientRect().width > 0)
            .map((node) => node.id).filter(Boolean));
          for (const id of targets) {
            const hit = await hitTarget(page, idSelector(id));
            add('D08', screen.domId + ':hit:' + id, hit.ok, hit);
          }
          const text = await page.locator(selector + ' .copy').evaluateAll((nodes) => nodes.filter((node) => node.checkVisibility()
            // 按字体面 export:"image" 导出的文字是图片素材不是网页文字：容器里已没有文本，
            // 取而代之的是带原文 alt 的切图，不走字体加载检查（切图有无与 alt 由 D02/D06 查）。
            // 注意 noscript 在启用脚本的 DOM 里是纯文本节点，会把 textContent 弄脏，
            // 所以先看元素子节点：只含 noscript + 带 alt 切图、没有其余元素/文字，就按切图认。
            && !([...node.childNodes].every((child) => child.nodeType !== Node.TEXT_NODE || !child.textContent.trim())
              && ![...node.children].some((child) => child.tagName !== 'NOSCRIPT' && child.tagName !== 'IMG')
              && [...node.querySelectorAll('img[alt]')].some((image) => image.getAttribute('alt').trim()))).map((node) => {
            const style = getComputedStyle(node);
            const font = style.fontFamily.split(',')[0].replace(/["']/g, '').trim();
            const range = document.createRange();
            range.selectNodeContents(node);
            const ink = [...range.getClientRects()];
            const ownControl = node.closest('button,a,[role=button],[role=tab]');
            const screen = node.closest('[data-screen]');
            const neighbours = [...(screen?.querySelectorAll('button,a,[role=button],[role=tab]') ?? [])].filter((control) =>
              control !== ownControl && !control.contains(node) && !node.contains(control)
              && control.checkVisibility() && !control.closest('[hidden],[inert]'));
            const overlaps = neighbours.flatMap((control) => {
              const bounds = control.getBoundingClientRect();
              const overlap = ink.some((rect) => Math.min(rect.right,bounds.right)-Math.max(rect.left,bounds.left)>1
                && Math.min(rect.bottom,bounds.bottom)-Math.max(rect.top,bounds.top)>1);
              return overlap ? [control.id] : [];
            });
            return { id: node.id, width: node.clientWidth, scroll: node.scrollWidth, weight: style.fontWeight, font, overlaps,
              loaded: [...document.fonts].some((face) => {
                const [lower, upper = lower] = face.weight.split(' ').map(Number);
                return face.family === font && face.status === 'loaded' && Number(style.fontWeight) >= lower && Number(style.fontWeight) <= upper;
              }) };
          }));
          const dom = await session.send('DOM.getDocument');
          for (const row of text) {
            const query = await session.send('DOM.querySelector', { nodeId: dom.root.nodeId, selector: idSelector(row.id) });
            const { fonts } = await session.send('CSS.getPlatformFontsForNode', { nodeId: query.nodeId });
            const trace = meta.nodes.find((node) => node.domId === row.id);
            const box = trace?.pageDesignBox ?? trace?.designBox;
            const unexpected = row.overlaps.filter((id) => {
              const candidate = meta.nodes.find((node) => node.domId === id);
              const other = candidate?.pageDesignBox ?? candidate?.designBox;
              return !box || !other || !(box.x < other.x+other.w && box.x+box.w > other.x
                && box.y < other.y+other.h && box.y+box.h > other.y);
            });
            add('D05', row.id, row.loaded && row.scroll <= row.width + 1 && fonts.length > 0
              && fonts.every((font) => font.isCustomFont) && !unexpected.length, { ...row,fonts,unexpected });

          }
          if (text.length) {
            const neutral = await page.locator(selector).evaluate((screen) => {
              const watched = [...screen.querySelectorAll('img.cover,[data-foreground]')].filter((node) => node.checkVisibility());
              const copy = [...screen.querySelectorAll('.copy')].filter((node) => node.checkVisibility());
              const textNodes = copy.flatMap((node) => {
                const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
                const nodes = [];
                for (let text = walker.nextNode(); text; text = walker.nextNode()) nodes.push([text, text.nodeValue]);
                return nodes;
              });
              const measure = () => watched.map((node) => {
                const { x, y, width, height } = node.getBoundingClientRect();
                return [x, y, width, height];
              });
              const before = measure();
              let empty;
              try {
                for (const [node] of textNodes) node.nodeValue = '';
                empty = measure();
              } finally { for (const [node, value] of textNodes) node.nodeValue = value; }
              const restored = measure();
              return { compared: watched.length, before, empty, restored,
                unchanged: JSON.stringify(before) === JSON.stringify(empty) && JSON.stringify(before) === JSON.stringify(restored) };
            });
            results.push(neutral.compared ? observed('D05', screen.domId + ':text-geometry', neutral.unchanged, neutral)
              : finding('D05', screen.domId + ':text-geometry', 'n_a', '本屏未声明底图或盖层，不适用文字推动它们的检查'));
          }
          auditLog('interactions:' + end + ':' + screen.domId);
          await interactionChecks(page, meta, end, screen, config, add);
          if (meta.obligations && await page.evaluate(()=>matchMedia('(hover: hover)').matches)) {
            const candidates=await page.locator(selector+' button:is([data-action],[data-tab-group],[data-dynamic-link]):visible:not([inert] *)')
              .evaluateAll(nodes=>nodes.filter(node=>node.id).flatMap(node=>{
                if (node.matches('[data-tab-group],[role=tab]')) return [{id:node.id,kind:'tab',selected:node.getAttribute('aria-selected')==='true'}];
                return node.querySelector('svg,img') ? [{id:node.id,kind:node.disabled?'disabled':'action'}] : [];
              }).sort((a,b)=>Number(Boolean(b.selected))-Number(Boolean(a.selected))));
            if (candidates.length) await readyForCapture(page,selector);
            for (const [kind,controls] of Map.groupBy(candidates,row=>row.kind)) {
              let candidate;
              for (const row of controls) {
                if (!(await hitTarget(page,idSelector(row.id))).ok) continue;
                candidate=row;
                break;
              }
              if (!candidate) {
                add('D08',screen.domId+':'+kind+':hover',false,{kind,candidates:controls.map(row=>row.id)});
                continue;
              }
              const fact=await auditHover(page,idSelector(candidate.id));
              add('D08',candidate.id+':hover',fact.ok,{...fact,kind,screen:screen.domId,selected:candidate.selected??null});
            }
          }
          auditLog('interactions-done:' + end + ':' + screen.domId);
        }
        auditLog('paging-enter:' + end);
        await auditPaging(page, { meta, config, end, enter: (state) => enterPagingState(page,state), hitTarget, add });
        auditLog('paging-done:' + end);
        const protectedEvents = await page.evaluate(() => {
          const content = document.querySelector('.is-current');
          const targets = [content, ...document.querySelectorAll('input,textarea,[contenteditable],[data-copy]')];
          return targets.flatMap((target, index) => ['selectstart','copy','cut','dragstart','contextmenu'].map((type) => {
            const event = new Event(type, { bubbles: true, cancelable: true });
            target.dispatchEvent(event);
            return { id: target.id, type, expected: index === 0, prevented: event.defaultPrevented };
          }));
        });
        add('D12', end + ':protection', protectedEvents.every(({ prevented, expected }) => prevented === expected), protectedEvents);
        const protectedStyle = await page.locator('.is-current').evaluate((node) => ({ selection: getComputedStyle(node).userSelect,
          images: [...node.querySelectorAll('img')].map((image) => ({ drag: getComputedStyle(image).webkitUserDrag, draggable: image.draggable })) }));
        add('D12', end + ':selection-drag', protectedStyle.selection === 'none' && protectedStyle.images.every((image) => image.drag === 'none'), protectedStyle);
        const runtime = await page.evaluate(() => ({ initialized: document.documentElement.classList.contains('is-enhanced'),
          missingComponents: !document.querySelector('#page-footer:not([hidden]),video[src]'),
          footerMount: Boolean(document.querySelector('#page-footer.page-footer-mount[inert][aria-hidden=true][tabindex="-1"]')),
          trackingNotRequested: !performance.getEntriesByType('resource').some(({ name }) => /tracking(?:-boot)?\.js$/.test(name)),
          videoNotRequested: !performance.getEntriesByType('resource').some(({ name }) => /background-video\.umd\.js$/.test(name)) }));
        add('D10', end + ':offline-defaults', runtime.initialized && runtime.missingComponents && runtime.footerMount
          && runtime.trackingNotRequested && runtime.videoNotRequested, runtime);
        const editable = page.locator('[data-device="' + end + '"] :is(input:not([type]),input[type=text],textarea,[contenteditable=true])');
        if (!await editable.count()) results.push(finding('D12', end + ':editable', 'n_a', '当前端成品无声明的编辑控件；独立运行时夹具不作成品证据'));
        for (let index = 0; index < await editable.count(); index++) {
          const field = editable.nth(index);
          if (!await field.isVisible() || !await field.isEditable()) continue;
          await context.grantPermissions(['clipboard-read', 'clipboard-write']);
          await field.fill('c3-edit');
          await field.press('ControlOrMeta+a');
          await field.press('ControlOrMeta+c');
          const copied = await page.evaluate(() => navigator.clipboard.readText());
          await field.press('ControlOrMeta+x');
          const empty = await field.evaluate((node) => (node.value ?? node.textContent) === '');
          await field.press('ControlOrMeta+v');
          const pasted = await field.evaluate((node) => node.value ?? node.textContent);
          add('D12', end + ':editable:' + index, copied === 'c3-edit' && empty && pasted === 'c3-edit', { copied: copied === 'c3-edit', empty, pasted: pasted === 'c3-edit' });
        }
        auditLog('asset-decode-enter:' + end);
        const assetEntries = manifest.assets.filter((row) => row.end === end);
        const decodes = await page.evaluate(async ({ entries, types }) => Promise.all(entries.map(async ({ path, format, width, height, original, hasAlpha, lossless }) => {
          try {
            const response = await fetch(path);
            const asset = await response.blob();
            const correctFormat = types[format] === asset.type.split(';')[0];
            const url = URL.createObjectURL(asset);
            try {
              const image = new Image();
              image.src = url;
              await image.decode();
              let pixels = null;
              let originalOk = true;
              if (original) {
                const response = await fetch(original.path);
                const source = await response.blob();
                const before = await createImageBitmap(source);
                if (typeof ImageDecoder !== 'function') throw new Error('ImageDecoder 不可用，无法核对透明通道原始字节');
                const decodeRaw = async (blob, type) => {
                  const decoder = new ImageDecoder({ data: await blob.arrayBuffer(), type, premultiplyAlpha:'none', colorSpaceConversion:'none' });
                  try {
                    const { image:frame } = await decoder.decode();
                    try {
                      const bytes = new Uint8Array(frame.allocationSize({ format:'RGBA' }));
                      await frame.copyTo(bytes,{ format:'RGBA' });
                      return bytes;
                    } finally { frame.close(); }
                  } finally { decoder.close(); }
                };
                const input = await decodeRaw(source,'image/png');
                const output = await decodeRaw(asset,asset.type.split(';')[0] || 'image/webp');
                if (input.length !== output.length) throw new Error('ImageDecoder RGBA 字节数不同');
                let alpha = false;
                let alphaChanged = false;
                let differing = 0;
                for (let offset = 0; offset < input.length; offset++) {
                  if (input[offset] !== output[offset]) {
                    differing++;
                    if (offset % 4 === 3) alphaChanged = true;
                  }
                  if (offset % 4 === 3 && input[offset] !== 255) alpha = true;
                }
                originalOk = response.ok && source.type === 'image/png' && before.width === image.naturalWidth
                  && before.height === image.naturalHeight && alpha === hasAlpha && !alphaChanged && (!lossless || differing === 0);
                pixels = { engine:'ImageDecoder',format:'RGBA',alpha,alphaChanged,differing };
                before.close();
              }
              return { path, ok: response.ok && correctFormat && (width === undefined || width === image.naturalWidth)
                && (height === undefined || height === image.naturalHeight) && originalOk, width: image.naturalWidth, height: image.naturalHeight, pixels };
            } finally { URL.revokeObjectURL(url); }
          } catch (error) { return { path,ok:false,engine:original ? 'ImageDecoder' : 'HTMLImageElement',error:String(error) }; }
        })), { entries: assetEntries, types: ASSET_MEDIA_TYPES });
        for (const row of decodes) add('D06', end + ':' + row.path, row.ok, row);
        auditLog('asset-decode-done:' + end);
      } finally { await context.close(); }
      const linkActions = Object.entries(config?.actions ?? {}).filter(([id, action]) => action.type === 'open-link'
        && meta.nodes.some((row) => row.end === end && row.domId === id));
      auditLog('link-actions:' + end);
      if (linkActions.length) {
        for (const link of [origin + '/__c3_external__', 'mailto:c3@example.invalid']) {
          const { page: linkPage, context: linkContext } = await setup({ width, height }, { reducedMotion: 'reduce' }, undefined, { link });
          try {
            for (const [id, action] of linkActions) {
              const source = meta.nodes.find((row) => row.end === end && row.domId === id);
              const screen = meta.nodes.find((row) => row.end === end && row.role === 'sec' && row.nodeId === source.module);
              if (screen) await showScreen(linkPage, end, screen.domId);
              const node = linkPage.locator(idSelector(id));
              if (!await node.isVisible() || await node.evaluate((element) => Boolean(element.closest('[inert],[hidden]')))) continue;
              const hit = await hitTarget(linkPage, idSelector(id), { d10Link: true });
              const oldCount = await linkPage.evaluate(() => window.c3Opened.length);
              if (hit.ok) await linkPage.mouse.click(hit.x, hit.y);
              const opens = await linkPage.evaluate((index) => window.c3Opened.slice(index), oldCount);
              const isHttp = link.startsWith(origin);
              const social = config.social?.[action.key];
              const blocked = !Object.hasOwn(config.languageUrls ?? {}, action.key) && social
                && (social.platform === 'wechat' || social.regions?.length && !social.regions.includes(config.language));
              const expected = isHttp && !blocked ? 1 : 0;
              add('D10', id + ':' + (isHttp ? 'stub-http' : 'blocked-protocol'), hit.ok && opens.length === expected
                && (!expected || opens[0].target === '_blank' && opens[0].url === link && opens[0].features.includes('noopener')),
              { expected, actual: opens.length });
            }
          } finally { await linkContext.close(); }
        }
      }
      auditLog('data-samples:' + end);
      if (usesData(config) && samples?.length) {
        const baseline = new Map();
        const donor = samples.find((row) => row.id === 'success-full');
        const bindings = meta.nodes.filter((row) => row.end === end && config.bindings[row.domId]?.fields?.field?.target === 'image');
        const imageGroups = new Map();
        for (const node of bindings) {
          const path = config.bindings[node.domId].fields.field.path;
          const fieldKey = JSON.stringify(path);
          if (!imageGroups.has(fieldKey)) imageGroups.set(fieldKey,{ path,nodes:[] });
          imageGroups.get(fieldKey).nodes.push(node);
        }
        const imageCases = donor ? [...imageGroups.values()].flatMap(({path,nodes}) => {
          const data = structuredClone(donor.data);
          const owner = path.find((token) => token?.itemOf)?.itemOf;
          const parent = dataValue(data,path.slice(0,-1),0,owner);
          const key = path.at(-1);
          if (!parent || typeof key !== 'string' || !Object.hasOwn(parent,key)) return [];
          const address = 'https://onepage-c3.invalid/' + nodes[0].domId + '.webp';
          if (typeof parent[key] === 'string') parent[key] = address;
          else if (parent[key] && typeof parent[key] === 'object') {
            const language = ({ cn:'zh_CN',tw:'zh_TW',en:'en_US',jp:'ja_JP',kr:'ko_KR' })[meta.baseLanguage];
            if (!Object.hasOwn(parent[key],language)) return [];
            parent[key][language] = address;
          } else return [];
          return [{ ...donor,id:'offline-' + nodes[0].domId,data,imageProbe:{nodes,owner,address} }];
        }) : [];
        for (const sample of [...samples].sort((left, right) => Number(right.state === 'missing') - Number(left.state === 'missing'))
          .concat({ id: 'request-404', state: '404', data: {}, testData: true }, imageCases)) {
          auditLog('sample:' + end + ':' + sample.id);
          if (sample.testData !== true || (sample.coverage?.ends && !(end in sample.coverage.ends))) continue;
          const { page: dataPage, context: dataContext, requests, failedImages, releaseResponse } = await setup({ width, height }, { hasTouch: true }, sample);
          try {
            const initial = await dataPage.evaluate(() => document.documentElement.dataset.dataState);
            releaseResponse();
            await dataPage.waitForFunction(() => ['unpublished', 'unavailable', 'ready'].includes(document.documentElement.dataset.dataState));
            const fact = await dataPage.evaluate((bindings) => ({ state: document.documentElement.dataset.dataState,
              lists: Object.entries(bindings).filter(([, row]) => row.data?.kind === 'list').map(([id, row]) => ({ id, path: row.data.path,
                items: document.getElementById(id)?.querySelectorAll(':scope > [data-carousel-item]').length })),
              fields: Object.entries(bindings).flatMap(([id, row]) => {
                const node = document.getElementById(id);
                if (!node) return [];
                const slots = row.data?.slots ?? [];
                return [{ id, text: node.textContent, hidden: node.hidden, state: node.dataset.state,
                  childElements: node.childElementCount, slots: slots.filter((target) => node.contains(document.getElementById(target))) }];
              }) }), config.bindings);
            const expected = ['missing', '404'].includes(sample.state) ? 'unpublished' : sample.state === 'failure' || sample.expected === 'reject' ? 'unavailable' : 'ready';
            const lists = fact.lists.filter(({ id }) => meta.nodes.some((node) => node.end === end && node.domId === id));
            const valueAt = (path) => Array.isArray(path) && path.every((key) => typeof key === 'string' || typeof key === 'number')
              ? path.reduce((value, key) => value != null && Object.hasOwn(value, key) ? value[key] : undefined, sample.data) : undefined;
            const expectedListCount = (path) => dataValue(sample.data,path)?.length;
            const configured = fact.fields.every((actual) => {
              const row = config.bindings[actual.id];
              const text = row.fields?.field;
              const show = valueAt(row.fields?.show?.path);
              const state = row.fields?.state?.mapping?.values?.[valueAt(row.fields?.state?.path)];
              let value = valueAt(text?.path);
              if (value && typeof value === 'object' && text?.target === 'text') value = value[({ cn: 'zh_CN', tw: 'zh_TW', en: 'en_US', jp: 'ja_JP', kr: 'ko_KR' })[meta.baseLanguage]];
              return (typeof show !== 'boolean' || actual.hidden === !show) && (state == null || actual.state === String(state))
                && (!['text', 'component-input'].includes(text?.target) || value == null || (actual.text === String(value) && actual.childElements === 0));
            });
            if (sample.state === 'missing') for (const field of fact.fields) baseline.set(field.id, field);
            const defaults = expected === 'ready' || baseline.size === fact.fields.length
              && fact.fields.every((row) => JSON.stringify(row) === JSON.stringify(baseline.get(row.id)));
            const fixedSlots = fact.fields.filter((field) => config.bindings[field.id].data?.kind === 'slots').every((field) => {
              const declared = config.bindings[field.id].data.slots ?? [];
              return declared.length === field.slots.length && declared.every((slot) => field.slots.includes(slot));
            });
            add('D09', end + ':' + sample.id, fact.state === expected && requests.length === (sample.state === 'missing' ? 0 : 1)
              && initial === (sample.state === 'missing' ? 'unpublished' : 'loading') && defaults && fixedSlots
              && requests.every((request) => request.method === 'GET' && !request.cookie)
              && (expected !== 'ready' || configured && lists.every((list) => expectedListCount(list.path) === undefined || list.items === expectedListCount(list.path))),
            { initial, state: fact.state, expected, requests, lists, defaults, fixedSlots, checkedFields: fact.fields.length });
            await auditPaging(dataPage, { meta, config, end, sampleId: sample.id, enter: (state) => enterPagingState(dataPage,state), hitTarget, add });
            await showScreen(dataPage, end, meta.nodes.find((row) => row.end === end && row.role === 'sec').domId);
            if (expected === 'ready' && fact.state === 'ready') {
              const emptyNone = Object.fromEntries((obligations?.obligations ?? []).flatMap((row) => {
                if (row.end !== end || row.kind !== 'list-empty' || row.contract?.empty !== 'none') return [];
                const node = meta.nodes.find((item) => item.end === end && item.nodeId === row.subject?.id && item.scope === (row.subject.scope ?? item.scope));
                return node ? [[node.domId, true]] : [];
              }));
              await auditDataPresentation({ page: dataPage, context: dataContext, end, config, sample, meta, add, emptyNone,
                enter: async (owner) => {
                  const trace = meta.nodes.find((node) => node.domId === owner && node.end === end);
                  const screen = meta.nodes.find((node) => node.nodeId === trace?.module && node.role === 'sec' && node.end === end);
                  if (!screen) throw new Error('分页宿主缺本端屏：' + owner);
                  const state = pixelScope(meta).find((row) => row.screen.domId === screen.domId
                    && !row.hiddenPanels.some((id) => trace.ancestors?.includes(id)));
                  if (!state) throw new Error('分页宿主缺可进入状态：' + owner);
                  await enterPagingState(dataPage,state);
                } });
              if (sample.imageProbe) {
                const { nodes, owner, address } = sample.imageProbe;
                const attemptsBefore = failedImages.get(address) ?? 0;
                const screen = meta.nodes.find((row) => row.end === end && row.role === 'sec' && row.nodeId === nodes[0].module);
                if (screen) await showScreen(dataPage,end,screen.domId);
                const rendered = [];
                for (const target of nodes) {
                  const id = owner ? target.domId + '-0' : target.domId;
                  const image = dataPage.locator(idSelector(id) + ' > img').first();
                  if (!await image.count()) continue;
                  if (await image.isVisible()) await image.evaluate((node) => {node.loading='eager';});
                  const fallback = await dataPage.waitForFunction(({id,asset,expectedOrigin}) => {
                    const image=document.getElementById(id)?.querySelector('img');
                    if (!image) return false;
                    return asset ? image.complete && image.naturalWidth > 0 && image.src === new URL(asset,expectedOrigin).href
                      : !image.hasAttribute('src') && !image.hasAttribute('data-remote-src');
                  },{id,asset:target.asset,expectedOrigin:origin},{timeout:3000}).then(() => true,() => false);
                  rendered.push({ id,fallback,asset:target.asset });
                }
                const attempts = (failedImages.get(address) ?? 0) - attemptsBefore;
                for (const target of nodes) {
                  add('D11',target.domId + ':fallback:' + sample.id,offlineImageProbeOk({ rendered, attempts, prior: attemptsBefore }),
                    { attempts,rendered,owner,rowIndex:0 });
                }
              }

            }
          } finally { releaseResponse(); await dataContext.close(); }
        }
      }
    }
    if (meta.ends.length === 2) {
      const { page, context } = await setup({ width: 1024, height: 768 }, { reducedMotion: 'reduce' });
      try {
        await page.keyboard.press('End');
        const selected = () => page.locator('.is-current').evaluateAll((nodes) => nodes.filter((node) => node.checkVisibility()).map((node) => ({
          screen: node.dataset.screen, end: node.closest('[data-device]').dataset.device,
          content: [...node.querySelectorAll('[role=tab][aria-selected=true]')].filter((tab) => tab.checkVisibility()).map((tab) => tab.dataset.contentKey).sort(),
          overlays: [...node.closest('[data-device]').querySelectorAll('[data-overlay]:not([hidden])')].length })));
        const before = await selected();
        await page.setViewportSize({ width: 1025, height: 768 });
        await page.waitForFunction(() => document.querySelector('[data-device=pc] .is-current')?.checkVisibility());
        const desktop = await selected();
        await page.setViewportSize({ width: 1024, height: 768 });
        await page.waitForFunction(() => document.querySelector('[data-device=mobile] .is-current')?.checkVisibility());
        const after = await selected();
        add('D07', 'breakpoint-roundtrip', before.length === 1 && after.length === 1 && desktop.length === 1
          && before[0].screen === desktop[0].screen && before[0].screen === after[0].screen
          && JSON.stringify(before[0].content) === JSON.stringify(after[0].content) && after[0].overlays === 0 && desktop[0].overlays === 0,
        { before, desktop, after });
        const pairedSwitch = async (end) => {
          await page.setViewportSize({ width: end === 'pc' ? 1025 : 1024, height: 768 });
          await page.waitForFunction((target) => document.querySelector('[data-device="' + target + '"] .is-current')?.checkVisibility(), end);
        };
        const pairedTabs = await page.locator('[data-device="mobile"] [role=tab]').evaluateAll((nodes) => nodes.flatMap((tab) => {
          const peer = [...document.querySelectorAll('[data-device="pc"] [role=tab]')].find((candidate) =>
            candidate.dataset.tabGroup === tab.dataset.tabGroup && candidate.dataset.contentKey === tab.dataset.contentKey);
          return peer && tab.closest('[data-screen]') ? [{ tab: tab.id, peer: peer.id, screen: tab.closest('[data-screen]').id, key:tab.dataset.contentKey }] : [];
        }));
        for (const row of pairedTabs) {
          await showScreen(page, 'mobile', row.screen);
          const hit = await hitTarget(page, idSelector(row.tab));
          if (hit.ok) await page.mouse.click(hit.x, hit.y);
          const tabFacts = (id) => page.locator(idSelector(id)).evaluate((node) => ({
            selected:node.getAttribute('aria-selected') === 'true',
            highlighted:node.classList.contains('is-selected'),
            key:node.dataset.contentKey,
            focused:document.activeElement === node,
            overlay:Boolean(node.closest('[data-device]').querySelector('[data-overlay]:not([hidden])')),
          }));
          if (hit.ok) await page.locator(idSelector(row.tab)).focus();
          const initial = await tabFacts(row.tab);
          await pairedSwitch('pc');
          const peer = await tabFacts(row.peer);
          await pairedSwitch('mobile');
          const restored = await tabFacts(row.tab);
          add('D07', row.tab + ':tab-roundtrip', hit.ok && [initial,peer,restored].every((fact) =>
            fact.selected && fact.highlighted && fact.key === row.key && fact.focused && !fact.overlay),{ hit,initial,peer,restored });
        }
        for (const [id, action] of Object.entries(config?.actions ?? {})) {
          if (!['open-modal','open-menu','toggle-menu'].includes(action.type)) continue;
          const trigger = page.locator('[data-device="mobile"] ' + idSelector(id));
          if (!await trigger.count()) continue;
          const screen = await trigger.evaluate((node) => node.closest('[data-screen]')?.id);
          if (screen) await showScreen(page, 'mobile', screen);
          if (!await trigger.isVisible() || await trigger.evaluate((node) => Boolean(node.closest('[inert],[hidden]')))) continue;
          // 语言分流弹层：本页语言未命中时点击不开层是用户决定的正确行为，
          // 无往返可测；命中时用语言解析出的目标层（issue #231 决办）。
          if (action.langTargets && !action.langTargets[config.language]) {
            const hit = await hitTarget(page, idSelector(id));
            if (hit.ok) await page.mouse.click(hit.x, hit.y);
            const anyOpened = await page.locator('[data-device="mobile"] [data-overlay]:not([hidden])').count() > 0;
            add('D07', id + ':overlay-roundtrip', hit.ok && !anyOpened, { langRouting: true, language: config.language, anyOpened });
            continue;
          }
          const hit = await hitTarget(page, idSelector(id));
          if (hit.ok) await page.mouse.click(hit.x, hit.y);
          const overlay = page.locator(idSelector(action.langTargets?.[config.language] ?? action.targets[0]));
          const opened = await overlay.isVisible();
          await pairedSwitch('pc');
          const locked = await page.evaluate(() => document.documentElement.classList.contains('is-locked'));
          await pairedSwitch('mobile');
          const restored = !await overlay.isVisible();
          add('D07', id + ':overlay-roundtrip', hit.ok && opened && !locked && restored, { opened, locked, restored });
        }
      } finally { await context.close(); }
    }
    auditLog('video-phase');
    const desktopScreens = meta.nodes.filter((row) => row.end === 'pc' && row.role === 'sec');
    if (desktopScreens.length > 1) {
      const { page, context } = await setup({ width: 1280, height: 720 }, {}, undefined, { video: true });
      try {
        const hero = desktopScreens[0].domId;
        const next = desktopScreens[1].domId;
        const mount = idSelector(hero) + ' [data-hero-video]';
        const videoFacts = () => page.evaluate((selector) => ({ ...window.c3Video, hidden: document.querySelector(selector)?.hidden }), mount);
        await page.waitForFunction(() => window.c3Video.play === 1);
        const first = await videoFacts();
        await showScreen(page, 'pc', next);
        const exited = await videoFacts();
        await showScreen(page, 'pc', hero);
        await page.waitForFunction(() => window.c3Video.play === 2);
        const reentered = await videoFacts();
        await page.locator(mount).dispatchEvent('error');
        const failed = await videoFacts();
        await showScreen(page, 'pc', next);
        await showScreen(page, 'pc', hero);
        const returned = await videoFacts();
        add('D11', 'video-stub-lifecycle', first.create === 1 && first.hidden === false && exited.pause === 1 && exited.hidden
          && reentered.create === 1 && reentered.hidden === false && failed.pause === 2 && failed.hidden && returned.play === 2 && returned.hidden,
        { first, exited, reentered, failed, returned, stub: '本地挂载协议替身，非正式视频' });
      } catch (error) {
        results.push(finding('D11', 'video-stub-lifecycle', 'not_run', error.message));
      } finally { await context.close(); }
    }
    auditLog('reference-cases:' + referenceCases.length);
    for (const reference of referenceCases) {
      const { page, context } = await setup(reference.viewport);
      try {
        auditLog('ref-enter:' + reference.domId + ':' + reference.caseId);
        const ready = reference.evidenceType ? (await showScreen(page,reference.end,reference.domId), await readyForCapture(page,idSelector(reference.domId)))
          : await enterScreenState(page, reference);
        const { overlayProof, panelProof, touchProof } = reference.evidenceType
          ? await prepareInstanceCapture(page, reference) : { overlayProof:[], panelProof:null };
        for (const proof of overlayProof) add('D04',reference.domId + ':' + reference.caseId + ':' + proof.control + ':hidden-overlay',true,proof);
        if (panelProof) add('D04',reference.domId + ':' + reference.caseId + ':in-page',true,panelProof);
        if (touchProof) add('D08',touchProof.owner + ':touch:variant:' + reference.caseId,true,touchProof);
        // Clear hover and let its transition finish before changing capture media.
        await page.mouse.move(-1,-1);
        await waitForHoverFilter(page);
        await page.emulateMedia({reducedMotion:'reduce'});
        await readyForCapture(page,idSelector(reference.domId));
        auditLog('ref-entered:' + reference.domId + ':' + reference.caseId);
        for (const domId of reference.requiredLocal) {
          if (reference.local.some((item) => item.domId === domId)) continue;
          const control = page.locator(idSelector(domId));
          const action = config?.actions?.[domId];
          if (!hasHiddenPaginationEvidence(results, { end:reference.end, screen:reference.domId, caseId:reference.caseId }, domId, action)
            || await control.count() !== 1 || !await control.evaluate((node) => node.hidden && node.inert && !node.checkVisibility())) {
            results.push(finding('D04', domId + ':' + reference.caseId + ':local', 'not_run', '缺当前可见关键模块的完整局部参考框'));
          }
        }
        for (const domId of reference.skippedLocal ?? []) {
          results.push(finding('D04', domId + ':' + reference.caseId + ':offscreen', 'n_a',
            '关键模块的设计框完全处于屏视口外，整屏参考图不包含该节点，像素复比对交互默认态不适用，由 D07/D08 动作实测覆盖'));
        }
        const liveText = await liveTextProof(page, context, reference, meta);
        for (const target of reference.local) {
          const bounds = await page.locator(idSelector(target.domId)).boundingBox();
          if (!bounds) {
            add('D04',reference.domId + ':' + reference.caseId + ':' + target.domId + ':geometry',false,{ expected:target.edges, actual:null });
            continue;
          }
          const liveEdges = target.clipped
            ? [
              Math.max(0, Math.min(reference.viewport.width, bounds.x)),
              Math.max(0, Math.min(reference.viewport.height, bounds.y)),
              Math.max(0, Math.min(reference.viewport.width, bounds.x + bounds.width)),
              Math.max(0, Math.min(reference.viewport.height, bounds.y + bounds.height)),
            ]
            : [bounds.x, bounds.y, bounds.x + bounds.width, bounds.y + bounds.height];
          if (liveEdges.some((value, index) => Math.abs(value - target.edges[index]) > 0.1)) {
            add('D04',reference.domId + ':' + reference.caseId + ':' + target.domId + ':geometry',false,{ expected:target.edges,actual:liveEdges });
          }
        }
        for (const approval of reference.approved ?? []) {
          const art = page.locator(idSelector(approval.domId) + ' > .art');
          const measured = await art.boundingBox();
          if (!measured || [measured.x, measured.y, measured.x + measured.width, measured.y + measured.height]
            .some((value, index) => Math.abs(value - approval.edges[index]) > 0.1)
            || Number(await art.evaluate((node) => getComputedStyle(node).opacity)) !== approval.value) {
            throw new Error('设计确认区与当前目标范围或样式不符：' + approval.domId);
          }
          add('D04', reference.domId + ':' + reference.caseId + ':' + approval.domId + ':designer-confirmed', true, approval);
        }
        auditLog('ref-shoot:' + reference.domId + ':' + reference.caseId);
        const png = panelProof ? await captureInstancePanel(page, reference, panelProof) : await page.screenshot({ animations: 'allow', scale: 'css' });
        for (const { container } of reference.capturePreconditions ?? []) {
          await page.keyboard.press('Escape');
          await page.locator(idSelector(container)).waitFor({ state:'hidden' });
        }
        auditLog('ref-shot:' + reference.domId + ':' + reference.caseId);
        screenshots.push(...await capture(reference, png, { ...ready, chromium: browser.version(), liveText, ...(panelProof ? { panelProof } : {}),
          ...(reference.disabledArrows ? { disabledArrows:reference.disabledArrows } : {}) }, results));
        if (meta.obligations) {
          const state = reference.panelDomId ?? reference.domId;
          if (reference.activator?.kind === 'pagination' || reference.evidenceType === 'full-screen') {
            const expected=meta.nodes.filter(row=>row.end===reference.end && row.module===reference.nodeId
              && row.indicator?.segment && row.indicator.mode==='interactive'
              && (!reference.panelDomId || row.ancestors.includes(reference.variantNodeId)));
            for (const [owner,segments] of Map.groupBy(expected,row=>row.indicator.owner)) {
              const pages=config.bindings[owner]?.pagination?.panels?.length;
              const fact=await observeIndicatorCount(page,owner,segments.map(row=>({domId:row.domId,ind:'segment'})),pages);
              add('D08',owner+':indicator-count:'+reference.caseId,fact.ok,fact);
            }
            const ownerRows = meta.nodes.filter(row => row.end === reference.end
              && (!row.module || row.module === reference.nodeId)
              && row.indicator?.segment && row.indicator.mode === 'interactive' && row.indicator.owner);
            const owners = [...new Set(ownerRows.map(row => row.indicator.owner))];
            if (owners.length && touchProof) await page.waitForTimeout(350);
            for (const owner of owners) {
              const pages = config.bindings[owner]?.pagination?.panels?.length ?? 0;
              if (pages <= 1) continue;
              const expectation = buildIndicatorExpectation({ meta, config, end: reference.end, owner });
              for (const fact of await auditIndicators(page,owner,expectation)) {
                add('D08',fact.id+':indicator:'+reference.caseId,fact.ok,fact);
              }
            }
          }
          const host = reference.panelDomId ?? reference.domId;
          const selected = await page.locator(idSelector(host) + ' [role=tab]:visible').evaluateAll(nodes =>
            nodes.map(node => node.id));
          const controls = meta.nodes.filter(node => node.end === reference.end
            && node.variantTabTarget && selected.includes(node.domId));
          for (const [index,node] of controls.entries()) {
            const control = page.locator(idSelector(node.domId));
            if (index && await control.evaluate(element => Boolean(element.closest('[inert],[hidden]')))) {
              const parentPanel = await control.evaluate(element => element.closest('[role=tabpanel]')?.id);
              const restore = page.locator('[role=tab][data-tab-target="'+parentPanel+'"]:visible:not([inert] *)').first();
              if (await restore.count()) await restore.click();
            }
            const hit = await hitTarget(page,idSelector(node.domId));
            if (hit.ok) await page.mouse.click(hit.x,hit.y);
            const fact = await control.evaluate((tab,targetId) => {
              const visible = (node) => node?.checkVisibility() && !node.closest('[hidden],[inert]');
              const target = document.getElementById(targetId);
              const group = tab.dataset.tabGroup;
              const live = [...document.querySelectorAll('[data-tab-group]')].filter(node => node.dataset.tabGroup === group && visible(node));
              const current = live.filter(node => node.getAttribute('aria-selected') === 'true');
              return {target:tab.dataset.tabTarget,visible:visible(target), selected:current.map(node => node.dataset.tabTarget)};
            },node.variantTabTarget);
            add('D08',node.domId+':variant-tab:'+reference.caseId,hit.ok && fact.target === node.variantTabTarget
              && fact.visible && fact.selected.length === 1 && fact.selected[0] === node.variantTabTarget,fact);
          }
        }
      } catch (error) {
        results.push(finding('D04', reference.domId + ':' + reference.caseId, 'not_run', error.message));
      } finally { await context.close(); }
    }
    // issue #251：弹窗内部像素核验。references.json 的弹窗条目逐一经运行时
    // openOverlay 真实开层（懒加载先行完成），对开层后整视口截图与「底层页面
    // 实测截图 + 遮罩/实底 + Figma 弹窗参考图 alpha 合成」的期望图逐像素复比，
    // 文字遮罩/豁免/阈值与 sec default 同一套口径。打不开、懒加载未完成、
    // 缺参考图一律 fail 或 not_run，绝不静默当作通过。
    const deferredOverlays = [];
    for (const overlayRef of referenceCases.overlayRefs ?? []) {
      const target = overlayRef.overlayId + ':overlay';
      const screensOfEnd = meta.nodes.filter((row) => row.end === overlayRef.end && row.role === 'sec');
      if (!screensOfEnd.length) {
        results.push(finding('D04', target, 'not_run', '弹窗所在端没有任何屏，无法打底'));
        continue;
      }
      const { page, context } = await setup(overlayRef.viewport);
      try {
        await auditOverlayReference({ page, context, overlayRef, hostScreen: screensOfEnd[0], meta,
          chromium: browser.version(), capture, add, screenshots, results, deferredOverlays,
          g2TargetLanguages: g2Targets });
      } catch (error) {
        results.push(finding('D04', target, 'not_run', error.message));
      } finally { await context.close(); }
    }
    // 弹窗覆盖闭环：references.json 的每个弹窗条目必须在 C3 有一条确定性出路——
    // 当前语言/直连的走完像素比对（有 screenshots 行），纯外语分流的移交 deferred。
    // 两边都没有意味着核验静默漏掉（例如开层失败中断后续），必须显式 fail。
    const uncovered = judgeOverlayCoverage(referenceCases.overlayRefs ?? [], screenshots, deferredOverlays);
    add('D04', 'overlay-coverage', uncovered.length === 0, { total: (referenceCases.overlayRefs ?? []).length, uncovered });
    if (sourceInventories && dataContract) {
      const hosts = provedStateHosts ?? proveStateHosts({ inventories: sourceInventories, dataContract });
      for (const round of stateAuditRounds({ dataContract, hosts, manifest })) {
        const { page, context } = await setup(round.viewport);
        try {
          await page.route('**/js/config.js', async (route) => {
            const response = await route.fetch();
            const origin = new URL(route.request().url()).origin;
            const body = (await response.text()).replace('\\"dataUrl\\":null', '\\"dataUrl\\":\\"' + origin + '/__state__.json\\"').replace('"dataUrl":null', '"dataUrl":"' + origin + '/__state__.json"');
            await route.fulfill({ contentType: 'text/javascript', body });
          });
          await page.route('**/__state__.json*', (route) => route.fulfill({ json: round.payload }));
          await page.reload({ waitUntil: 'load' });
          await page.waitForFunction(() => ['ready', 'unavailable', 'unpublished'].includes(document.documentElement.dataset.dataState));
          const facts = await page.evaluate(readStateFaces, round.plan);
          const stateFailures = judgeStateFaces(round.expected, facts);
          add('D08', 'state-hosts:' + round.end, stateFailures.length === 0, { failures: stateFailures, rows: facts.length });
        } finally { await context.close(); }
      }
      const { page, context } = await setup({ width: 1440, height: 900 });
      try {
        const viewports = [[1920, 1080], [2560, 720], [375, 812], [375, 667], [360, 740], [320, 568], [768, 1024], [812, 375]];
        for (const [width, height] of viewports) {
          await page.setViewportSize({ width, height });
          await page.waitForTimeout(50);
          const covered = await page.evaluate(readForegroundOcclusion, occlusionPlan({ inventories: sourceInventories, meta, manifest, assetsRoot: root }));
          add('D08', 'foreground-cover:' + width + 'x' + height, covered.length === 0, { failures: covered });
        }
      } finally { await context.close(); }
    }
    if (sourceInventories) {
      const plans = Object.entries(sourceInventories).flatMap(([end, inventory]) => railControlGroups(inventory, end).map((group) => {
        const rail = meta.nodes.find((node) => node.end === end && node.nodeId === group.railId);
        const screen = meta.nodes.find((node) => node.end === end && node.role === 'sec' && node.nodeId === group.screenId);
        const members = group.members.map((member) => ({ ...member, domId: meta.nodes.find((node) => node.end === end && node.nodeId === member.nodeId)?.domId || '' }));
        return { ...group, unit: end === 'pc' ? 'fix' : 'rem', railDomId: rail?.domId || '', screenDomId: screen?.domId || '', members, missing: !rail || !screen || members.some((member) => !member.domId) };
      }));
      for (const [width, height] of [[375, 812], [375, 667], [320, 568], [768, 1024], [812, 375], [1920, 1080], [2560, 720]]) {
        const { page, context } = await setup({ width, height });
        try {
          const fact = await page.evaluate(readRailGroups, plans.filter((group) => (width <= 1024) === (group.end === 'mobile')));
          add('D08', 'rail-group:' + width + 'x' + height, fact.problems.length === 0, fact);
        } finally { await context.close(); }
      }
      const scalars = [];
      const payload = {};
      for (const row of obligations?.obligations ?? []) {
        if (row.status !== 'determined' || row.kind !== 'panel-data') continue;
        const screen = meta.nodes.find((node) => node.end === row.end && node.role === 'sec' && node.nodeId === row.screen?.id);
        (row.contract?.fields ?? []).forEach((field) => {
          const path = typeof field.path === 'string' ? field.path : field.field?.raw || field.declaration;
          const nodeId = field.nodeId || field.node?.id;
          if (typeof path !== 'string' || !path.startsWith('bracket.') || !nodeId) return;
          const node = meta.nodes.find((item) => item.end === row.end && item.nodeId === nodeId);
          if (!path.startsWith('bracket.')) return;
          const expected = path;
          let cursor = payload;
          path.split('.').forEach((part, partIndex, parts) => {
            if (partIndex === parts.length - 1) cursor[part] = expected;
            else cursor = cursor[part] ?? (cursor[part] = {});
          });
          scalars.push({ end: row.end, domId: node?.domId || '', path, label: row.evidence?.logicalKey || '', screenId: screen?.domId || '', expected });
        });
      }
      if (scalars.length) {
        for (const end of ['pc', 'mobile']) {
          const { page, context } = await setup(end === 'pc' ? { width: 1440, height: 900 } : { width: 375, height: 812 });
          try {
            await page.route('**/js/config.js', async (route) => {
              const response = await route.fetch();
              const origin = new URL(route.request().url()).origin;
              const body = (await response.text()).replace('\\"dataUrl\\":null', '\\"dataUrl\\":\\"' + origin + '/__panel__.json\\"').replace('"dataUrl":null', '"dataUrl":"' + origin + '/__panel__.json"');
              await route.fulfill({ contentType: 'text/javascript', body });
            });
            await page.route('**/__panel__.json*', (route) => route.fulfill({ json: payload }));
            await page.reload({ waitUntil: 'load' });
            await page.waitForFunction(() => ['ready', 'unavailable', 'unpublished'].includes(document.documentElement.dataset.dataState));
            const fact = await page.evaluate(readPanelScalars, scalars.filter((item) => item.end === end));
            add('D08', 'panel-scalar:' + end, fact.problems.length === 0, fact);
          } finally { await context.close(); }
        }
      }
    }
    // 输入模拟提交门控（issue #231 决办 B）：对每一个含模拟输入的弹层实测——
    // 空值提交必须被阻止且输入标红，合法值提交必须通过门控（宿主按单弹层模型关闭）。
    const inputPlans = await (async () => {
      const { page, context } = await setup({ width: 1280, height: 720 });
      try {
        return await page.evaluate(() => {
          const out = [];
          for (const input of document.querySelectorAll('input[data-input-kind]')) {
            const modal = input.closest('[data-overlay]');
            if (modal) out.push({ inputId: input.id, modalId: modal.id, kind: input.dataset.inputKind, placeholder: input.placeholder,
              end: input.closest('[data-device]')?.dataset.device ?? 'pc' });
          }
          return out;
        });
      } finally { await context.close(); }
    })();
    for (const plan of inputPlans) {
      const { page, context } = await setup(plan.end === 'mobile' ? { width: 375, height: 812 } : { width: 1280, height: 720 });
      try {
        await page.evaluate((modalId) => window.dispatchEvent(new CustomEvent('onepage-audit-open-overlay', { detail: modalId })), plan.modalId);
        await page.waitForTimeout(200);
        const input = page.locator('#' + plan.inputId);
        const modal = page.locator('#' + plan.modalId);
        const facts = { kind: plan.kind, placeholder: plan.placeholder };
        facts.placeholderRendered = (await input.count()) === 1 && (await input.getAttribute('placeholder')) === plan.placeholder;
        // 弹层内 open-modal 触发器（提交键）
        const actionIds = await modal.evaluate((host) => [...host.querySelectorAll('[data-action]')].map((btn) => btn.id));
        // 只认带 validateInputs 的预约确认键，不把同层勾选/详细规则的 open-link 当成提交。
        const submitId = actionIds.find((id) => config?.actions?.[id]?.validateInputs) ?? null;
        facts.submitFound = Boolean(submitId);
        if (!facts.submitFound) facts.actionIds = actionIds.slice(0, 8);
        if (facts.submitFound) {
          // 空值提交：必须被阻止（宿主仍在），输入标红
          await input.fill('');
          await page.locator('#' + submitId).click();
          await page.waitForTimeout(150);
          facts.emptyBlocked = await modal.isVisible();
          facts.invalidMarked = await input.evaluate((node) => node.classList.contains('input-invalid'));
          // 非法格式（字母）也必须被阻止
          await input.fill('abc-def');
          await page.locator('#' + submitId).click();
          await page.waitForTimeout(150);
          facts.badFormatBlocked = await modal.isVisible();
          // 合法值：门控通过，宿主按单弹层模型关闭
          await input.fill(plan.kind === 'email' ? 'qa@example.com' : '912345678');
          await page.locator('#' + submitId).click();
          await page.waitForTimeout(200);
          facts.validPassed = !await modal.isVisible();
          facts.invalidCleared = !(await input.evaluate((node) => node.classList.contains('input-invalid')).catch(() => false));
        }
        const pass = facts.placeholderRendered && facts.submitFound && facts.emptyBlocked && facts.invalidMarked && facts.badFormatBlocked && facts.validPassed;
        add('D08', plan.inputId + ':input-simulation', Boolean(pass), facts);
      } catch (error) {
        results.push(finding('D08', plan.inputId + ':input-simulation', 'not_run', error.message));
      } finally { await context.close(); }
    }
    for (const [width, height] of [[1920, 1080], [2560, 720], [390, 844]]) {
      const { page, context } = await setup({ width, height });
      try {
        const plan = menuPlan(meta, width >= 1024 ? 'pc' : 'mobile', config?.actions);
        const fact = await page.evaluate(readMenuHits, plan);
        results.push(...menuHitFindings(plan, fact, width + 'x' + height));
      } finally { await context.close(); }
    }
    // 内联形状原语运行时核验（真实稿 C3 修复）：初始页里弹层未开、非初始变体面隐藏
    // 的形状原语，必须进入宿主的弹层/变体状态实测「该状态下可见、其它状态下隐藏」。
    // 只量存在不量状态是假绿；隐藏面不可见本身正确，不算失败。
    if (shapeRuntimeRows.length) {
      auditLog('shape-runtime');
      // 每端一组：pc 桌面视口、mobile 手机视口——设备切换会重排/换层，跨端量不准。
      for (const end of [...new Set(shapeRuntimeRows.map((item) => item.end))]) {
      const endRows = shapeRuntimeRows.filter((item) => item.end === end);
      const { page, context } = await setup(end === 'mobile' ? { width: 375, height: 812 } : { width: 1440, height: 900 });
      try {
        const rowsByOverlay = await page.evaluate(shapeRuntimeGroups, endRows.map((item) => item.domId));
        const runtimeResults = new Map();
        let currentScreen = await page.evaluate((targetEnd) =>
          document.querySelector('[data-device="' + targetEnd + '"] [data-screen].is-current')?.id ?? null, end).catch(() => null);
        const initialScreen = currentScreen;
        for (const group of rowsByOverlay) {
          const groupScreenId = group.rows.find((row) => row.screenId)?.screenId ?? null;
          if (!groupScreenId && initialScreen && currentScreen !== initialScreen) {
            await showScreen(page, end, initialScreen);
            currentScreen = initialScreen;
          }
          // 无弹层分组：行只需要变体状态/隐藏面板进入（宿主就在常显页面里），直接在当前页量；
          // 既没有弹层也没有状态宿主/面板宿主的行属于静态层漏收集，入账失败并给出诊断。
          let opened = true;
          if (!group.overlayId && group.rows.some((row) => !row.stateHostId && !row.panelId)) {
            for (const row of group.rows.filter((row) => !row.stateHostId && !row.panelId)) {
              runtimeResults.set(row.domId, { pass: false, detail: { error: '宿主既不在弹层也没有状态宿主，静态层应已入账，收集逻辑漏管' } });
            }
            if (!group.rows.some((row) => row.stateHostId || row.panelId)) continue;
          }
          // 进入宿主弹层（运行时完整开层路径，与 menu-hit 同一审计入口）。
          // 菜单面板必须带真实 opener（menu-toggle 按钮）——运行时对菜单用 opener 做
          // 定位与 aria-expanded 标注，空 opener 属滥用入口。
          const openerId = group.rows.find((row) => row.openerId)?.openerId ?? null;
          const chain = group.rows.find((row) => row.chain?.length)?.chain ?? null;
          const panelRow = group.rows.find((row) => row.panelId) ?? null;
          const panelId = panelRow?.panelId ?? null;
          // 隐藏面板在非当前屏时，即使所属弹层也要先切屏，避免祖先屏 inert 导致面板无法激活。
          if (panelId && panelRow.screenId && currentScreen !== panelRow.screenId) {
            await showScreen(page, end, panelRow.screenId);
            currentScreen = panelRow.screenId;
          }
          if (group.overlayId) opened = await page.evaluate(({ overlayId, openerId, chain }) => {
            const node = document.getElementById(overlayId);
            const opener = openerId ? document.getElementById(openerId) : null;
            if (openerId && !opener) return false;
            window.dispatchEvent(new CustomEvent('onepage-audit-open-overlay', { detail: { overlayId, openerId, chain } }));
            return Boolean(node && !node.hidden);
          }, { overlayId: group.overlayId, openerId, chain }).catch(() => false);
          let panelActivated = true;
          let panelRestore = null;
          if (panelId) {
            panelRestore = await page.evaluate(shapePanelRestoreTarget,
              { targetEnd: end, targetPanelId: panelId, carouselOwnerId: panelRow.carouselOwnerId, tabPanelId: panelRow.tabPanelId });
            if (panelRow.tabPanelId) {
              const shown = await page.evaluate((id) => {
                const node = document.getElementById(id);
                return Boolean(node && node.checkVisibility() && !node.closest('[hidden],[inert]'));
              }, panelId);
              if (!shown) {
                const selector = '[data-device="' + end + '"] [role=tab][aria-controls="'
                  + String(panelRow.tabPanelId).replace(/"/g, '\\"') + '"]';
                const trigger = page.locator(selector).first();
                if (await trigger.count()) {
                  const point = await trigger.evaluate((node) => {
                    const rect = node.getBoundingClientRect();
                    const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
                    return { x, y, ok: rect.width > 0 && rect.height > 0 && node.contains(document.elementFromPoint(x, y)) };
                  });
                  if (point.ok) await page.mouse.click(point.x, point.y);
                }
                await page.waitForTimeout(60);
              }
            }
            if (panelRow.carouselOwnerId && panelRow.panelId) {
              const activated = await activateCarouselPanel(page, panelRow.carouselOwnerId, panelRow.panelId, config, hitTarget);
              if (!activated) panelActivated = false;
            }
            if (panelRow.tabPanelId) {
              const shown = await page.evaluate((id) => {
                const node = document.getElementById(id);
                return Boolean(node && node.checkVisibility() && !node.closest('[hidden],[inert]'));
              }, panelId);
              if (!shown) panelActivated = false;
            }
          }
          const measure = () => page.evaluate((domIds) => Object.fromEntries(domIds.map((domId) => {
            const host = document.getElementById(domId);
            const svg = host?.querySelector('svg.rect-art,svg.vector-art');
            // 与静态层同口径（shapeSvgVisibleInPage）：退化线按宽度或高度非零即有
            // 可见像素；checkVisibility 必须参与，visibility:hidden 不算可见。
            const box = svg?.getBoundingClientRect();
            const visibleNow = Boolean(svg && svg.checkVisibility({ visibilityProperty: true }) && (box.width > 0 || box.height > 0));
            return [domId, visibleNow];
          })), group.rows.map((row) => row.domId));
          const t0 = opened ? await measure() : {};
          // 每个状态宿主翻转一次，覆盖另一面；同一宿主多行共用一次翻转。
          const hostIds = [...new Set(group.rows.map((row) => row.stateHostId).filter(Boolean))];
          const flips = new Map();
          for (const hostId of hostIds) {
            const hostRow = group.rows.find((row) => row.stateHostId === hostId);
            const states = new Set(group.rows.filter((row) => row.stateHostId === hostId).map((row) => row.faceValue));
            const initial = hostRow.initialState;
            const needed = [...states].filter((value) => value && value !== initial);
            if (!needed.length) continue;
            // 宿主按钮不一定声明 toggle-state 动作（装饰态/数据态宿主不可点），
            // 但审计要核的是「原语画在对应面里」，不是动作本身——经运行时同一 setVariant
            // 路径逐态驱动（onepage-audit-set-variant 审计入口），面的 hidden/inert 全部真实。
            const before = await page.evaluate((id) => document.getElementById(id)?.dataset.state ?? null, hostId);
            const byState = new Map();
            for (const value of needed) {
              await page.evaluate(({ hostId, value }) => {
                window.dispatchEvent(new CustomEvent('onepage-audit-set-variant', { detail: { hostId, value } }));
              }, { hostId, value });
              await page.waitForTimeout(120);
              const after = await page.evaluate((id) => document.getElementById(id)?.dataset.state ?? null, hostId);
              const measured = await measure();
              byState.set(value, { after, measured });
              flips.set(hostId, { before, byState });
            }
            // 翻回初始态，避免影响后续宿主/行的基准。
            if (initial) await page.evaluate(({ hostId, initial }) => {
              window.dispatchEvent(new CustomEvent('onepage-audit-set-variant', { detail: { hostId, value: initial } }));
            }, { hostId, initial });
            await page.waitForTimeout(120);
          }
          let restoredMeasure = {};
          let panelRestored = true;
          if (panelId) {
            if (!panelRestore) panelRestored = false;
            else {
              if (panelRestore.kind === 'tab') {
                const selector = '[data-device="' + end + '"] [role=tab][aria-controls="'
                  + String(panelRestore.panelId).replace(/"/g, '\\"') + '"]';
                const trigger = page.locator(selector).first();
                if (await trigger.count()) {
                  const point = await trigger.evaluate((node) => {
                    const rect = node.getBoundingClientRect();
                    const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
                    return { x, y, ok: rect.width > 0 && rect.height > 0 && node.contains(document.elementFromPoint(x, y)) };
                  });
                  if (point.ok) await page.mouse.click(point.x, point.y);
                  await page.waitForTimeout(60);
                }
                const restoredShown = await page.evaluate((id) => {
                  const node = document.getElementById(id);
                  return Boolean(node && node.checkVisibility() && !node.closest('[hidden],[inert]'));
                }, panelRestore.panelId);
                if (!restoredShown) panelRestored = false;
              } else {
                const restored = await activateCarouselPanel(page, panelRestore.ownerId, panelRestore.panelId, config, hitTarget);
                if (!restored) panelRestored = false;
              }
            }
            restoredMeasure = await measure();
          }
          for (const row of group.rows) {
            if (!opened) { runtimeResults.set(row.domId, { pass: false, detail: { error: '宿主弹层无法打开', overlayId: group.overlayId } }); continue; }
            const face = row.faceValue;
            const initial = row.initialState;
            const inInitial = !face || !row.stateHostId || face === initial;
            const visibleAtT0 = Boolean(t0[row.domId]);
            // 初始态一致性：该面是宿主初始态时必须在 T0 可见；非初始态在 T0 必须隐藏。
            // 其它状态隐藏核验：本面原语在任何翻转后的状态下都必须不可见——
            // base 面始终可见的坏页（重叠渲染）必须判 fail，不能只看本面可见。
            const flip = row.stateHostId ? flips.get(row.stateHostId) : null;
            const hiddenAfterRestore = !row.panelId || Boolean(panelRestored && !restoredMeasure[row.domId]);
            const hiddenInOtherStates = hiddenAfterRestore && (!flip || [...flip.byState.entries()]
              .filter(([value]) => value !== face || inInitial)
              .every(([, entry]) => !entry.measured?.[row.domId]));
            const entry = inInitial ? null : flip?.byState?.get(face) ?? null;
            const flipped = inInitial || Boolean(entry && entry.after === face);
            const visibleInOwnState = inInitial ? visibleAtT0 : Boolean(entry?.measured?.[row.domId]);
            const verdict = shapeRuntimeVerdict({ opened, inInitial, visibleAtT0, flipped, visibleInOwnState, hiddenInOtherStates,
              panelActivated: row.panelId ? panelActivated : undefined,
              panelRestored: row.panelId ? panelRestored : undefined,
              hiddenAfterRestore: row.panelId ? hiddenAfterRestore : undefined });
            runtimeResults.set(row.domId, {
              pass: verdict.pass,
              detail: { phase: 'runtime', overlayId: group.overlayId, screenId: row.screenId ?? null, panelId: row.panelId ?? null,
                panelActivated: row.panelId ? panelActivated : null, panelRestored: row.panelId ? panelRestored : null,
                faceValue: face, initialState: initial,
                flipped, flipBefore: flip?.before ?? null, flipAfter: entry?.after ?? null,
                hiddenBeforeFlip: !visibleAtT0, visibleInOwnState, hiddenInOtherStates, hiddenAfterRestore,
                reason: verdict.reason },
            });
          }
          // 关闭弹层，避免影响其它分组的上下文。
          await page.keyboard.press('Escape').catch(() => {});
          if (initialScreen && currentScreen !== initialScreen) {
            await showScreen(page, end, initialScreen);
            currentScreen = initialScreen;
          }
        }
        // 合并出账：静态部分（存在/svg/初始态一致）+ 运行时状态实测 共同构成结论。
        for (const item of endRows) {
          shapeRuntimeRows.splice(shapeRuntimeRows.indexOf(item), 1);
          const runtime = runtimeResults.get(item.domId);
          const pass = Boolean(item.staticFact.present && item.staticFact.hasSvg && item.staticFact.stateConsistent && runtime?.pass);
          add('D08', item.domId + ':shape-coverage', pass, { ...item.staticFact, ...(runtime?.detail ?? { error: '运行时核验未执行（结构不在弹层/变体映射内）' }) });
        }
      } catch (error) {
        for (const item of endRows) {
          if (shapeRuntimeRows.includes(item)) {
            shapeRuntimeRows.splice(shapeRuntimeRows.indexOf(item), 1);
            add('D08', item.domId + ':shape-coverage', false, { ...item.staticFact, error: '运行时核验中断：' + error.message });
          }
        }
      } finally { await context.close(); }
      }
    }
    try {
      const modalPlan = collectModalAcceptancePlan(meta, config);
      for (const end of meta.ends ?? []) {
        const viewport = { width: sizes[end][0][0], height: sizes[end][0][1] };
        const { page, context } = await setup(viewport);
        try {
          for (const row of modalPlan.filter((item) => !item.end || item.end === end)) {
            const target = (row.openerDomId || row.modalId) + ':modal-entry:' + row.modalId;
            if (row.unreachableParent) {
              results.push(unreachableModalFinding(row, target));
              continue;
            }
            const observation = await probeModalEntry(page, row, meta, viewport);
            const panelMeta = (meta?.nodes ?? []).find((item) => item.domId === row.modalId && (!row.end || item.end === row.end))?.widthPanel;
            const shortObservations = await probeWidthPanelShortViewport({
              row, panelMeta, viewport, setup,
              probe: (shortPage, shortRow, shortViewport) => probeModalEntry(shortPage, shortRow, meta, shortViewport),
            });
            const observations = [observation, ...shortObservations.map((item) => item.observation)];
            const failures = [...new Set(observations.flatMap((item) => judgeModalAcceptance(item)))];
            add('D08', target, failures.length === 0, { failures,
              ...(shortObservations.length ? { shortViewport: shortObservations } : {}) });
          }
          const manifest = await readVectorManifest(page);
          const endManifest = (manifest ?? []).filter((row) => !row.end || row.end === end);
          const facts = await collectVectorFactsByModal(page, endManifest, meta, end);
          const vectorFailures = judgeVectorCoverage(endManifest, facts);
          const vectorArt = await page.locator('[data-device="' + end + '"] svg.vector-art,[data-device="' + end + '"] svg.rect-art').count();
          if (!endManifest.length && vectorArt > 0) vectorFailures.push('manifest-missing');
          add('D08', end + ':vector-coverage', vectorFailures.length === 0, { failures: vectorFailures, total: endManifest.length });
        } finally { await context.close(); }
      }
    } catch (error) {
      add('D08', 'modal-entry', false, { error: error.message });
    }
    if (g1) {
      for (const end of meta.ends ?? []) {
        for (const [width, height] of SC_B1_VIEWPORTS[end] ?? []) {
          const { page, context } = await setup({ width, height }, { reducedMotion: 'reduce' });
          try {
            g1Evidence.push(await auditG1BrowserPage(page, {
              language: meta.baseLanguage,
              end,
              width,
              height,
              requiredInteractions: g1RequiredInteractions,
              requiredMenuKinds: g1RequiredMenuKinds,
              requireOverlayStackMarkers: g1RequireOverlayStackMarkers,
            }));
          } finally {
            await context.close();
          }
        }
      }
    }
    const floatingPlans = sourceInventories ? planFloatingVideoOverlays(sourceInventories, meta, { manifest }) : [];
    let missing;
    let chromiumVersion = null;
    if (floatingPlans.length) {
      chromiumVersion = browser.version();
      const floatingMissing = [];
      const outerIssues = [];
      const browserClose = await closeBrowserFully(browser, '外层');
      outerIssues.push(...browserClose.issues);
      const serverIssues = await closeServerFully(server, '外层');
      outerIssues.push(...serverIssues);
      outerClosed = true;
      const outerMissing = server.requestedPaths().filter(({ status }) => status >= 400);
      if (outerIssues.length) {
        const message = outerIssues.join('；');
        errors.push({ kind: 'floating-outer-cleanup', end: null, phase: 'handoff', message });
        for (const row of floatingPlans) {
          add('D04', floatingVideoTarget(row), false, {
            reason: '浮层隔离前外层清理失败：' + message, end: row.end, modalNodeId: row.modalNodeId,
          });
        }
        add('D04', 'floating-video-coverage', false, {
          total: floatingPlans.length, reason: 'outer-cleanup-failed', issues: outerIssues,
        });
      } else {
        try {
          await auditIsolatedFloatingVideoOverlays({
            root, meta, config, manifest, sourceInventories, add, results,
            deferredOverlays: deferredOverlays ?? [], errors, missing: floatingMissing,
            plans: floatingPlans, sizes,
          });
        } catch (error) {
          if (!error?.auditErrorRecorded) {
            errors.push({ kind: 'floating-isolated', end: error?.end ?? null, phase: 'isolated', message: error?.message ?? String(error) });
          }
          const missingTargets = floatingPlans.filter((row) => !(results ?? []).some((item) => item?.check === 'D04' && item?.target === floatingVideoTarget(row)));
          for (const row of missingTargets) {
            add('D04', floatingVideoTarget(row), false, {
              reason: '隔离浮层执行失败：' + (error?.message ?? String(error)), end: row.end, modalNodeId: row.modalNodeId,
            });
          }
          if (!(results ?? []).some((item) => item?.check === 'D04' && item?.target === 'floating-video-coverage')) {
            add('D04', 'floating-video-coverage', false, {
              total: floatingPlans.length, reason: 'isolated-failed', message: error?.message ?? String(error),
            });
          }
        }
      }
      missing = [...outerMissing, ...floatingMissing];
    } else {
      missing = server.requestedPaths().filter(({ status }) => status >= 400);
    }
    add('D01', 'runtime', errors.length === 0 && missing.length === 0, { errors, missing });
    return { results, screenshots, deferredOverlays, ...(g1Evidence.length ? { g1: g1Evidence } : {}),
      environment: { chromium: chromiumVersion ?? browser.version() } };
  } finally {
    clearInterval(watchdog);
    if (!outerClosed) {
      try {
        if (browser?.isConnected()) {
          // The disconnected event confirms Chromium has ended the audit session.
          // Playwright can still be waiting for its browser profile cleanup.
          await Promise.race([once(browser,'disconnected'),browser.close()]);
        }
      } finally {
        await server.close();
      }
    }
  }
}
