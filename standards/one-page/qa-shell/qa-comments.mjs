import { activeOverlayIn, frameState } from './locale-switcher.mjs';

const SYNC_BACKOFF_MS = [1000, 2000, 4000, 8000, 16000, 30000];
const DEFAULT_POLL_MS = 1000;
const REQUEST_TIMEOUT_MS = 10000;

function resolveNodeElements(root, domId) {
  const owner = root?.querySelector?.('#' + CSS.escape(domId));
  if (!owner) return [];
  if (owner.hasAttribute('data-foreground-group')) return [...owner.querySelectorAll('[data-foreground-owner="' + domId + '"]')];
  return [owner];
}

function clamp01(value) {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function safeId(value) {
  if (typeof value === 'string' && /^[a-zA-Z0-9_-]{8,100}$/.test(value)) return value;
  try {
    if (typeof globalThis.crypto?.randomUUID === 'function') return globalThis.crypto.randomUUID();
  } catch {}
  return 'c_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10);
}

export function resolveCommentApiUrl(commentApi, pageKey) {
  if (typeof commentApi !== 'string' || !commentApi.trim()) return null;
  const raw = commentApi.trim();
  if (!raw.startsWith('/') || raw.startsWith('//')) return null;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw)) return null;
  const key = typeof pageKey === 'string' ? pageKey.trim() : '';
  if (!key || key.length > 300) return null;
  const origin = typeof location !== 'undefined' && location.origin && location.origin !== 'null'
    ? location.origin : 'https://same-origin.invalid';
  const url = new URL(raw, origin);
  url.hash = '';
  url.searchParams.set('pageKey', key);
  return url.pathname + url.search;
}

export function assignPinNumbers(rows) {
  const numbers = new Map();
  let next = 1;
  for (const row of rows || []) {
    if (!row || row.resolved) continue;
    const id = row.commentId || row.id;
    if (id) numbers.set(id, next++);
  }
  return numbers;
}

function fnv1aHex(input) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function legacyCommentId(raw, index, fingerprint) {
  if (typeof raw?.commentId === 'string' && /^[a-zA-Z0-9_-]{8,100}$/.test(raw.commentId)) return raw.commentId;
  if (typeof raw?.id === 'string' && /^[a-zA-Z0-9_-]{8,100}$/.test(raw.id)) return raw.id;
  const sig = JSON.stringify([
    String(fingerprint ?? ''),
    index,
    typeof raw?.text === 'string' ? raw.text : typeof raw?.body === 'string' ? raw.body : '',
    raw?.location ?? null,
    raw?.lang ?? null,
    raw?.debugDraftDigest ?? null,
  ]);
  return 'legacy_' + index + '_' + fnv1aHex(sig);
}

export function normalizeCommentRow(raw, defaults = {}) {
  if (!raw || typeof raw !== 'object') return null;
  const text = typeof raw.text === 'string' ? raw.text : typeof raw.body === 'string' ? raw.body : '';
  if (!text.trim()) return null;
  const commentId = raw.commentId || raw.id || safeId();
  const location = raw.location ?? raw.meta?.location ?? null;
  const overlayId = raw.overlayId ?? raw.meta?.overlayId ?? location?.overlayId ?? null;
  const end = raw.end ?? raw.meta?.end ?? location?.target?.end ?? null;
  const screen = raw.screen ?? raw.meta?.screen ?? location?.screen ?? null;
  const hasExplicitLang = raw.lang !== undefined || raw.meta?.lang !== undefined || (raw.context?.lang !== undefined && raw.context.lang !== '');
  const lang = hasExplicitLang ? (raw.lang ?? raw.meta?.lang ?? raw.context?.lang) : defaults.lang;
  const version = raw.version ?? raw.meta?.version ?? defaults.version ?? undefined;
  const debugDraftDigest = raw.debugDraftDigest ?? raw.meta?.debugDraftDigest ?? undefined;
  const fallbackTs = Number.isFinite(defaults.fallbackTimestamp) ? defaults.fallbackTimestamp : Date.now();
  const createdAt = Number.isFinite(raw.createdAt) ? Number(raw.createdAt)
    : (typeof raw.createdAt === 'string' && raw.createdAt.trim() !== '' && Number.isFinite(Number(raw.createdAt)) ? Number(raw.createdAt) : fallbackTs);
  const updatedAt = Number.isFinite(raw.updatedAt) ? Number(raw.updatedAt)
    : (typeof raw.updatedAt === 'string' && raw.updatedAt.trim() !== '' && Number.isFinite(Number(raw.updatedAt)) ? Number(raw.updatedAt) : createdAt);
  const resolved = Boolean(raw.resolved);
  const replies = Array.isArray(raw.replies) ? raw.replies : [];
  const author = raw.author && typeof raw.author === 'object' ? raw.author : null;
  return {
    commentId,
    ...(version !== undefined ? { version } : {}),
    ...(lang !== undefined && lang !== null && lang !== '' ? { lang } : {}),
    ...(end !== null ? { end } : raw.end === null ? { end: null } : {}),
    ...(screen !== null ? { screen } : raw.screen === null ? { screen: null } : {}),
    ...(overlayId ? { overlayId } : {}),
    ...(debugDraftDigest ? { debugDraftDigest } : {}),
    location,
    text: text.trim(),
    resolved,
    replies,
    ...(author ? { author } : {}),
    createdAt,
    updatedAt,
  };
}

export function toWireComment(row, pageKey) {
  const location = row.location ?? null;
  const target = location?.target;
  const path = target
    ? [target.end, target.module, target.nodeId, target.domId].filter((part) => typeof part === 'string' && part.length > 0)
    : ['unlocated'];
  const vw = Number(location?.viewport?.width);
  const vh = Number(location?.viewport?.height);
  const px = Number(location?.point?.x);
  const py = Number(location?.point?.y);
  const u = vw > 0 && Number.isFinite(px) ? clamp01(px / vw) : 0;
  const v = vh > 0 && Number.isFinite(py) ? clamp01(py / vh) : 0;
  const meta = {
    ...(row.version != null ? { version: row.version } : {}),
    ...(row.lang != null ? { lang: String(row.lang) } : {}),
    ...(row.end === 'pc' || row.end === 'mobile' ? { end: row.end } : {}),
    ...(typeof row.screen === 'string' ? { screen: row.screen } : {}),
    ...(typeof row.overlayId === 'string' && row.overlayId ? { overlayId: row.overlayId } : {}),
    ...(typeof row.debugDraftDigest === 'string' && /^[a-f0-9]{8}$/.test(row.debugDraftDigest) ? { debugDraftDigest: row.debugDraftDigest } : {}),
    ...(location ? { location } : {}),
  };
  return {
    id: row.commentId,
    pageKey,
    body: row.text,
    context: {
      lang: String(row.lang ?? ''),
      region: String(row.end ?? ''),
      state: String(location?.sampleId ?? ''),
      composition: String(row.screen ?? ''),
    },
    anchor: {
      path: path.length ? path : ['unlocated'],
      u,
      v,
    },
    viewport: vw > 0 && vh > 0 ? { width: vw, height: vh } : null,
    resolved: Boolean(row.resolved),
    replies: Array.isArray(row.replies) ? row.replies : [],
    meta,
  };
}

export function mergeCommentLists(remoteRows, localRows, { pendingIds = new Set(), defaults = {} } = {}) {
  const byId = new Map();
  for (const raw of remoteRows || []) {
    const row = normalizeCommentRow(raw, defaults);
    if (!row) continue;
    const prev = byId.get(row.commentId);
    if (!prev || row.updatedAt >= prev.updatedAt) byId.set(row.commentId, row);
  }
  for (const raw of localRows || []) {
    const row = normalizeCommentRow(raw, defaults);
    if (!row) continue;
    const existing = byId.get(row.commentId);
    // Never overwrite unsynced local records, pending updates, or newer local versions with stale remote snapshots.
    if (!existing || pendingIds.has(row.commentId) || existing.updatedAt < row.updatedAt) {
      byId.set(row.commentId, row);
    }
  }
  return [...byId.values()].sort((a, b) => a.createdAt - b.createdAt || a.commentId.localeCompare(b.commentId));
}

export function framePoint(frame, clientX, clientY) {
  const { left, top, width, height } = frame.getBoundingClientRect();
  const view = frame.contentWindow;
  if (!width || !height || !view?.innerWidth || !view.innerHeight || !Number.isFinite(clientX) || !Number.isFinite(clientY)) return null;
  const fitScale = width / view.innerWidth;
  const point = { x: (clientX - left) / fitScale, y: (clientY - top) / (height / view.innerHeight) };
  return point.x >= 0 && point.y >= 0 && point.x < view.innerWidth && point.y < view.innerHeight ? point : null;
}

function matchNode(element, config) {
  return config.nodes.get(element?.id) ?? config.nodes.get(element?.dataset?.motionRef) ?? null;
}

// Only skip empty decoration inside the same parent. Never tunnel through
// a registered node, an interactive surface or an overlay boundary.
function isEmptyDecoration(element, config) {
  if (!element?.matches?.('div:empty, span:empty') || matchNode(element, config)
    || element.matches('[role], [tabindex], [contenteditable], [data-overlay], [data-overlay-content], .overlay-backdrop')
    || element.onclick) return false;
  const view = element.ownerDocument.defaultView;
  const style = view.getComputedStyle(element);
  return style.backgroundColor === 'rgba(0, 0, 0, 0)' && style.backgroundImage === 'none'
    && style.backdropFilter === 'none' && style.cursor !== 'pointer'
    && ['::before', '::after'].every(pseudo => view.getComputedStyle(element, pseudo).content === 'none');
}

function hitContent(document, point, config) {
  const top = document.elementFromPoint(point.x, point.y);
  if (!document.elementsFromPoint || !isEmptyDecoration(top, config)) return top;
  for (const hit of document.elementsFromPoint(point.x, point.y)) {
    if (hit === top) continue;
    if (!top.parentElement?.contains(hit)) break;
    if (!isEmptyDecoration(hit, config)) return hit;
  }
  return top;
}

export function locateElement(frame, point, config, { parentSteps = 0, targetElement = null } = {}) {
  const document = frame.contentDocument;
  const state = frameState(frame);
  if (!document || !state) return null;
  const screenEl = document.getElementById(state.screen);
  const device = screenEl?.closest?.('[data-device]') ?? null;
  const activeOverlay = activeOverlayIn(document, device);
  const hasOverlayShell = Boolean(activeOverlay?.querySelector?.('[data-overlay-content]'));
  let element = targetElement;
  if (!element) {
    if (!point) return null;
    element = hitContent(document, point, config);
    const passive = [...(element?.querySelectorAll('[id]') ?? [])].filter((node) => {
      if (!config.nodes.has(node.id) || node.closest('[hidden],[inert]')) return false;
      if (node.classList?.contains('overlay-backdrop')) return false;
      if (activeOverlay && !activeOverlay.contains(node)) return false;
      if (frame.contentWindow.getComputedStyle(node).pointerEvents !== 'none') return false;
      const box = node.getBoundingClientRect();
      return point.x >= box.left && point.x < box.right && point.y >= box.top && point.y < box.bottom;
    });
    if (passive.length) {
      const styles = passive.map((node) => [node.style.getPropertyValue('pointer-events'), node.style.getPropertyPriority('pointer-events')]);
      try {
        for (const node of passive) node.style.setProperty('pointer-events', 'auto', 'important');
        const hit = hitContent(document, point, config);
        if (element.contains(hit)) element = hit;
      } finally {
        passive.forEach((node, index) => node.style.setProperty('pointer-events', ...styles[index]));
      }
    }
  }
  if (!element) return null;
  if (activeOverlay) {
    if (!activeOverlay.contains(element)) return null;
    if (!targetElement && (element.classList?.contains('overlay-backdrop')
      || (hasOverlayShell && (element === activeOverlay || element.matches?.('[data-overlay-content], .overlay-content, .overlay-layout'))))) return null;
  }
  const item = element.closest?.('[data-carousel-item]') ?? null;
  const stableRow = item?.dataset.rowKey ?? null;
  const pieceOwner = element.closest?.('[data-foreground-group]') ?? null;
  if (pieceOwner && resolveNodeElements(document, pieceOwner.id).includes(element)) element = pieceOwner;

  const screen = config.nodes.get(state.screen);
  if (!screen) return null;
  const chain = [];
  let cursor = element;
  if (activeOverlay) {
    while (cursor && activeOverlay.contains(cursor)) {
      if (!cursor.classList?.contains('overlay-backdrop') && !(hasOverlayShell && cursor === activeOverlay)) {
        const candidate = matchNode(cursor, config);
        if (candidate && !cursor.closest('[hidden],[inert]')
          && candidate.end === screen.end
          && (candidate.module == null || candidate.module === screen.nodeId || candidate.domId === activeOverlay.id)) {
          chain.push({ element: cursor, node: candidate });
        }
      }
      cursor = cursor.parentElement;
    }
  } else {
    while (cursor) {
      if (!cursor.closest?.('[data-overlay]')) {
        const candidate = matchNode(cursor, config);
        if (candidate && !cursor.closest('[hidden],[inert]')
          && candidate.end === screen.end
          && (candidate.module === screen.nodeId || candidate.domId === state.screen)) {
          chain.push({ element: cursor, node: candidate });
        }
      }
      cursor = cursor.parentElement;
    }
  }
  if (!chain.length) return null;
  const steps = Math.max(0, Math.min(parentSteps, chain.length - 1));
  const picked = chain[steps];
  const overlayEl = picked.element.closest?.('[data-overlay]:not([hidden]):not([inert])') ?? null;
  const overlayId = overlayEl?.id || null;
  return {
    element: picked.element,
    node: picked.node,
    state,
    item,
    stableRow,
    overlayId,
    canExpand: steps < chain.length - 1,
    depth: steps,
    maxDepth: chain.length - 1,
  };
}

// Regions use the current screen as the registered target, even for blank space.
// For a modal, coordinates are relative to its own content instead of the page.
function regionSurface(screen, overlay) {
  return overlay?.querySelector('[data-overlay-content], .overlay-content') ?? overlay ?? screen;
}

export function visibleClipRect(element, win) {
  if (!element || !win) return null;
  let left = 0;
  let top = 0;
  let right = win.innerWidth || 0;
  let bottom = win.innerHeight || 0;
  if (right <= 0 || bottom <= 0) return null;
  const clipModes = new Set(['hidden', 'clip', 'auto', 'scroll']);
  const docEl = element.ownerDocument?.documentElement;
  for (let cursor = element.parentElement; cursor && cursor !== docEl; cursor = cursor.parentElement) {
    const style = win.getComputedStyle?.(cursor);
    if (!style) continue;
    const clipX = clipModes.has(style.overflowX);
    const clipY = clipModes.has(style.overflowY);
    if (!clipX && !clipY) continue;
    const box = cursor.getBoundingClientRect();
    if (clipX) {
      left = Math.max(left, box.left);
      right = Math.min(right, box.right);
    }
    if (clipY) {
      top = Math.max(top, box.top);
      bottom = Math.min(bottom, box.bottom);
    }
    if (right <= left || bottom <= top) return null;
  }
  return { left, top, right, bottom };
}

function isOpaqueOverlayingNode(node, win) {
  const style = win.getComputedStyle?.(node);
  if (!style) return false;
  if (style.visibility === 'hidden' || style.visibility === 'collapse') return false;
  const op = Number(style.opacity);
  if (Number.isFinite(op) && op <= 0.05) return false;
  if (style.pointerEvents === 'none') return false;
  if (style.backgroundImage && style.backgroundImage !== 'none') return true;
  const bg = style.backgroundColor || '';
  if (bg && bg !== 'transparent' && bg !== 'rgba(0, 0, 0, 0)') {
    const m = bg.match(/rgba\([^,]+,[^,]+,[^,]+,\s*([0-9.]+)\s*\)/);
    if (!m || Number(m[1]) >= 0.85) return true;
  }
  return node.matches?.('img,video,canvas,svg,button,a,[role="tabpanel"],[data-carousel-item],[data-slide]');
}

export function isAnchorVisibleAt(element, x, y, doc, win, config = null) {
  if (!element || !doc || !win) return false;
  if (element.closest?.('[hidden],[inert]') || !element.getClientRects?.().length) return false;
  for (let cursor = element; cursor && cursor !== doc.documentElement; cursor = cursor.parentElement) {
    const style = win.getComputedStyle?.(cursor);
    if (!style) continue;
    if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false;
    const opacity = Number(style.opacity);
    if (Number.isFinite(opacity) && opacity <= 0.05) return false;
  }
  const clip = visibleClipRect(element, win);
  if (!clip) return false;
  if (x < clip.left - 1 || x > clip.right + 1 || y < clip.top - 1 || y > clip.bottom + 1) return false;
  if (typeof doc.elementsFromPoint === 'function' && x >= 0 && y >= 0 && x < win.innerWidth && y < win.innerHeight) {
    const stack = doc.elementsFromPoint(x, y);
    const targetSlide = element.closest?.('[data-carousel-item],[role="tabpanel"],[data-slide]') ?? null;
    for (const hit of stack) {
      if (hit === element || element.contains(hit) || hit.contains(element)) break;
      if (config && isEmptyDecoration(hit, config)) continue;
      if (hit.closest?.('[data-foreground-group]')) continue;
      const hitSlide = hit.closest?.('[data-carousel-item],[role="tabpanel"],[data-slide]') ?? null;
      if (targetSlide && hitSlide && hitSlide !== targetSlide && isOpaqueOverlayingNode(hit, win)) return false;
      if (isOpaqueOverlayingNode(hit, win)) return false;
    }
  }
  return true;
}

export function matchesLocationState(location, state) {
  if (!location || !state) return true;
  if (Array.isArray(location.tabs) && location.tabs.length) {
    for (const saved of location.tabs) {
      const liveTab = (state.tabs ?? []).find((t) => t.group === saved.group);
      if (liveTab && liveTab.id !== saved.id && liveTab.key !== saved.key) return false;
    }
  }
  if (Array.isArray(location.pages) && location.pages.length) {
    for (const saved of location.pages) {
      const livePage = (state.pages ?? []).find((p) => p.group === saved.group);
      if (!livePage) continue;
      if (saved.anchor && livePage.anchor) {
        if (livePage.anchor !== saved.anchor) return false;
      } else if (Number.isInteger(saved.index) && livePage.index !== saved.index) {
        return false;
      }
    }
  }
  return true;
}

function scopedStateForElement(element, state, doc) {
  const tabs = [];
  const pages = [];
  if (!element || !state || !doc) return { tabs, pages };
  const panel = element.closest?.('[role="tabpanel"]');
  if (panel?.id) {
    for (const tab of state.tabs ?? []) {
      const tabEl = doc.getElementById?.(tab.id);
      if (tabEl?.dataset?.tabTarget === panel.id) tabs.push({ group: tab.group, key: tab.key, id: tab.id });
    }
  }
  const carousel = element.closest?.('[data-carousel]');
  if (carousel) {
    const group = carousel.dataset?.carousel || carousel.id;
    const match = (state.pages ?? []).find((p) => p.group === group);
    if (match) pages.push({ group: match.group, index: match.index, ...(match.anchor ? { anchor: match.anchor } : {}) });
  }
  return { tabs, pages };
}

function slidingAnchorForHit(hitEl, surface, win) {
  if (!hitEl || !surface || !surface.contains(hitEl)) return null;
  const direct = hitEl.closest?.('[data-carousel-item],[role="tabpanel"],[data-slide]');
  if (direct && direct !== surface && surface.contains(direct) && direct.id) return direct;
  const scrollModes = new Set(['auto', 'scroll', 'hidden', 'clip']);
  for (let cursor = hitEl; cursor && cursor !== surface; cursor = cursor.parentElement) {
    const parent = cursor.parentElement;
    if (!parent || !surface.contains(parent)) break;
    const pStyle = win?.getComputedStyle?.(parent);
    const gpStyle = parent.parentElement && surface.contains(parent.parentElement) ? win?.getComputedStyle?.(parent.parentElement) : null;
    const parentScrolls = Boolean(pStyle && (scrollModes.has(pStyle.overflowX) || scrollModes.has(pStyle.overflowY))
      && (parent.scrollWidth > parent.clientWidth + 2 || parent.scrollHeight > parent.clientHeight + 2));
    const parentSlides = Boolean(pStyle && pStyle.transform && pStyle.transform !== 'none'
      && gpStyle && (scrollModes.has(gpStyle.overflowX) || scrollModes.has(gpStyle.overflowY)));
    if ((parentScrolls || parentSlides) && cursor.id) return cursor;
  }
  return null;
}

export function regionBounds(target, location, overlay = null) {
  if (location?.anchorEl?.domId && location?.anchorEl?.rect) {
    const anchor = target?.ownerDocument?.getElementById?.(location.anchorEl.domId);
    const ar = location.anchorEl.rect;
    if (anchor && [ar.x, ar.y, ar.w, ar.h].every(Number.isFinite) && ar.w > 0 && ar.h > 0
      && ar.x >= -0.05 && ar.y >= -0.05 && ar.x + ar.w <= 1.05 && ar.y + ar.h <= 1.05) {
      const ab = anchor.getBoundingClientRect();
      if (ab.width > 0 && ab.height > 0) {
        return {
          left: ab.left + ab.width * ar.x,
          top: ab.top + ab.height * ar.y,
          width: ab.width * ar.w,
          height: ab.height * ar.h,
        };
      }
    }
  }
  const r = location?.rect;
  if (!r) return target.getBoundingClientRect();
  if (![r.x, r.y, r.w, r.h].every(Number.isFinite) || r.x < 0 || r.y < 0 ||
      r.w <= 0 || r.h <= 0 || r.x + r.w > 1.000001 || r.y + r.h > 1.000001) return null;
  const b = regionSurface(target, overlay).getBoundingClientRect();
  return { left: b.left + b.width * r.x, top: b.top + b.height * r.y,
    width: b.width * r.w, height: b.height * r.h };
}

export function regionAt(frame, config, start, end) {
  const state = frameState(frame);
  const doc = frame.contentDocument;
  const screen = doc?.getElementById(state?.screen);
  const node = config.nodes.get(state?.screen);
  if (!screen || !node || !node.domId) return null;
  const overlay = activeOverlayIn(doc, screen.closest('[data-device]'));
  const surface = regionSurface(screen, overlay);
  const b = surface.getBoundingClientRect();
  const box = frame.getBoundingClientRect();
  if (!box.width || !box.height) return null;
  const sx = frame.contentWindow.innerWidth / box.width;
  const sy = frame.contentWindow.innerHeight / box.height;
  const left = Math.max(0, b.left, (Math.min(start.x, end.x) - box.left) * sx);
  const top = Math.max(0, b.top, (Math.min(start.y, end.y) - box.top) * sy);
  const right = Math.min(frame.contentWindow.innerWidth, b.right, (Math.max(start.x, end.x) - box.left) * sx);
  const bottom = Math.min(frame.contentWindow.innerHeight, b.bottom, (Math.max(start.y, end.y) - box.top) * sy);
  if (right <= left || bottom <= top) return null;
  const point = { x: (left + right) / 2, y: (top + bottom) / 2 };
  const hitEl = hitContent(doc, point, config);
  const hit = { node, state, element: surface, stableRow: null, overlayId: overlay?.id, contextElement: hitEl, isRegion: true };
  const location = locationForHit(frame, point, config, hit);
  if (!location) return null;
  location.rect = { x: (left - b.left) / b.width, y: (top - b.top) / b.height,
    w: (right - left) / b.width, h: (bottom - top) / b.height };
  const anchorNode = slidingAnchorForHit(hitEl, surface, frame.contentWindow);
  if (anchorNode) {
    const ab = anchorNode.getBoundingClientRect();
    if (ab.width > 0 && ab.height > 0) {
      const rx = (left - ab.left) / ab.width;
      const ry = (top - ab.top) / ab.height;
      const rw = (right - left) / ab.width;
      const rh = (bottom - top) / ab.height;
      if (rx >= -0.05 && ry >= -0.05 && rx + rw <= 1.05 && ry + rh <= 1.05) {
        location.anchorEl = { domId: anchorNode.id, rect: { x: rx, y: ry, w: rw, h: rh } };
      }
    }
  }
  return { location, left: left / sx, top: top / sy, width: (right - left) / sx, height: (bottom - top) / sy };
}

export function locateComment(frame, point, config, options = {}) {
  const hit = locateElement(frame, point, config, options);
  return hit ? locationForHit(frame, point, config, hit) : null;
}

function locationForHit(frame, point, config, hit) {
  const { element, node, state, item, stableRow, overlayId, contextElement = null, isRegion = false } = hit;
  const document = frame.contentDocument;
  const { end, module, nodeId, domId, role } = node;
  const candidates = config.cases.filter((row) => row.screen === state.screen);
  const panels = candidates.filter((row) => row.evidenceType === 'variant-panel' && state.panels.includes(row.panelDomId));
  const selected = state.tabs.map((tab) => tab.id).sort().join(' ');
  const tabMatches = candidates.filter((row) => row.evidenceType !== 'variant-panel'
    && [...row.selectedTabs].sort().join(' ') === selected);
  const containing = panels.filter((row) => document.getElementById(row.panelDomId)?.contains(element));
  const exact = containing.length === 1 ? containing[0] : panels.length === 1 ? panels[0]
    : panels.length === 0 && tabMatches.length === 1 ? tabMatches[0] : null;
  if (!exact && !overlayId) return null;
  const rect = element.getBoundingClientRect();
  const anchorPoint = point ?? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  const rel = !isRegion && rect.width > 0 && rect.height > 0
    ? { x: clamp01((anchorPoint.x - rect.left) / rect.width), y: clamp01((anchorPoint.y - rect.top) / rect.height) }
    : null;
  const scoped = scopedStateForElement(contextElement || element, state, document);
  const sampleId = (() => {
    try { return new URL(frame.src).pathname.split('/')[2]; } catch { return 'real'; }
  })();
  return {
    target: { end, module, nodeId, domId },
    role,
    screen: state.screen,
    caseId: exact?.caseId ?? null,
    ...(overlayId ? { overlayId } : {}),
    point: anchorPoint,
    ...(rel ? { rel } : {}),
    ...(scoped.tabs.length ? { tabs: scoped.tabs } : {}),
    ...(scoped.pages.length ? { pages: scoped.pages } : {}),
    viewport: { width: frame.contentWindow.innerWidth, height: frame.contentWindow.innerHeight },
    sampleId,
    ...(stableRow !== null ? { rowKey: stableRow } : item?.dataset.rowIndex !== undefined ? { rowIndex: Number(item.dataset.rowIndex) } : {}),
  };
}

export function createQaComments({ fields, config, focus, getFrame = () => fields.product, onJump, onRowsChange }) {
  let location = null;
  let activeCommentId = null;
  let destroyed = false;
  let pollTimer = null;
  let retryTimer = null;
  let retryAttempt = 0;
  let authPaused = false;
  let syncInFlight = false;
  const defaults = {
    ...(config.languages || config.siteRound ? { lang: config.language } : {}),
    ...(config.siteRound ? { version: config.siteRound } : {}),
  };
  const draftKey = 'onepage-qa-draft:' + config.fingerprint;
  const pageKey = config.commentPageId || (config.siteRound ? 'onepage-' + String(config.fingerprint || 'preview').slice(0, 24) + '-r' + config.siteRound : null);
  const apiUrl = resolveCommentApiUrl(config.commentApi, pageKey);
  const queueKey = 'onepage-qa-queue:' + (pageKey || config.fingerprint);

  let rows = [];
  const pendingIds = new Set();

  function safeStorageGet(storage, key) {
    try { return storage.getItem(key); } catch { return null; }
  }
  function safeStorageSet(storage, key, value) {
    try { storage.setItem(key, value); return true; } catch { return false; }
  }
  function safeStorageRemove(storage, key) {
    try { storage.removeItem(key); return true; } catch { return false; }
  }

  // Load unsent draft (text only) and collect any legacy rows for lossless one-time migration.
  let legacyRawRows = null;
  let legacyRows = [];
  const legacyDefaults = { ...defaults, fallbackTimestamp: 0 };
  try {
    const rawDraft = safeStorageGet(localStorage, draftKey);
    if (rawDraft) {
      const parsed = JSON.parse(rawDraft);
      if (typeof parsed?.text === 'string') fields.comment.value = parsed.text;
      if (Array.isArray(parsed?.rows) && parsed.rows.length > 0) {
        legacyRawRows = parsed.rows;
        legacyRows = parsed.rows.map((row, index) => {
          if (!row || typeof row !== 'object') return null;
          const id = legacyCommentId(row, index, config.fingerprint);
          return normalizeCommentRow({ ...row, commentId: id }, legacyDefaults);
        }).filter(Boolean);
      }
    }
  } catch {}

  try {
    const rawQueue = safeStorageGet(localStorage, queueKey);
    if (rawQueue) {
      const parsed = JSON.parse(rawQueue);
      if (Array.isArray(parsed?.rows)) {
        rows = parsed.rows.map((row) => normalizeCommentRow(row, defaults)).filter(Boolean);
      }
      if (Array.isArray(parsed?.pendingIds)) {
        for (const id of parsed.pendingIds) if (typeof id === 'string') pendingIds.add(id);
      }
    }
  } catch {}

  let legacyMigrationPending = legacyRawRows !== null;
  if (legacyRows.length) {
    // Only backfill IDs missing from queue; never let legacy rows override existing queue rows (including pending ones).
    const existingIds = new Set(rows.map((row) => row.commentId));
    const missingLegacy = legacyRows.filter((row) => !existingIds.has(row.commentId));
    if (missingLegacy.length) {
      rows = mergeCommentLists(rows, missingLegacy, { pendingIds: new Set(), defaults });
    }
  }

  const panel = fields['comment-panel'];
  const toggle = fields['toggle-comments'];
  const closeButton = fields['close-comments'];
  const savedTabOrder = new Map();

  // Optional sync status bar inserted lazily inside comment panel.
  let syncBar = panel.querySelector('.qc-sync-bar');
  if (!syncBar) {
    syncBar = document.createElement('div');
    syncBar.className = 'qc-sync-bar';
    syncBar.hidden = true;
    const head = panel.querySelector('.qc-head');
    if (head?.nextSibling) panel.insertBefore(syncBar, head.nextSibling);
    else panel.prepend(syncBar);
  }
  // Optional sync status dot on toolbar toggle button (only visible when pending or error).
  let syncDot = typeof toggle?.querySelector === 'function' ? toggle.querySelector('.qc-sync-dot') : null;
  if (!syncDot && typeof toggle?.prepend === 'function' && typeof document?.createElement === 'function') {
    syncDot = document.createElement('span');
    syncDot.className = 'qc-sync-dot';
    syncDot.id = 'comment-sync-dot';
    syncDot.hidden = true;
    toggle.prepend(syncDot);
  }

  function updateSyncDot(message, tone) {
    if (!syncDot) return;
    const show = Boolean(message) && (tone === 'warn' || tone === 'pending');
    syncDot.hidden = !show;
    if (show) {
      syncDot.dataset.tone = tone;
      syncDot.title = message;
      syncDot.setAttribute('aria-label', message);
    } else {
      delete syncDot.dataset.tone;
      syncDot.removeAttribute('title');
      syncDot.removeAttribute('aria-label');
    }
  }

  function setSyncStatus(message, { showRetry = false, tone = 'info' } = {}) {
    updateSyncDot(message, tone);
    if (!message) {
      syncBar.hidden = true;
      syncBar.replaceChildren();
      return;
    }
    syncBar.hidden = false;
    syncBar.dataset.tone = tone;
    const text = document.createElement('span');
    text.textContent = message;
    syncBar.replaceChildren(text);
    if (showRetry) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'qc-btn qc-sync-retry';
      button.textContent = '立即重试同步';
      button.addEventListener('click', () => {
        authPaused = false;
        retryAttempt = 0;
        syncNow();
      });
      syncBar.append(button);
    }
    refresh();
  }

  const hasUnsentDraft = () => fields.comment.value.trim().length > 0;
  const isOpen = () => toggle.getAttribute('aria-expanded') === 'true';

  function persistDraft() {
    if (legacyMigrationPending) {
      // Retry persisting migrated queue before normalizing draftKey; never discard the sole legacy rows copy.
      if (persistRows()) {
        legacyMigrationPending = false;
        legacyRawRows = null;
      } else {
        safeStorageSet(localStorage, draftKey, JSON.stringify({ rows: legacyRawRows, text: fields.comment.value }));
        return;
      }
    }
    if (hasUnsentDraft()) {
      safeStorageSet(localStorage, draftKey, JSON.stringify({ text: fields.comment.value }));
    } else {
      safeStorageRemove(localStorage, draftKey);
    }
  }

  function persistRows() {
    return safeStorageSet(localStorage, queueKey, JSON.stringify({
      rows,
      pendingIds: [...pendingIds],
    }));
  }

  if (legacyMigrationPending) {
    if (persistRows()) {
      legacyMigrationPending = false;
      legacyRawRows = null;
      // Normalize draftKey immediately after queue write succeeds so submitted rows are migrated once.
      if (hasUnsentDraft()) {
        safeStorageSet(localStorage, draftKey, JSON.stringify({ text: fields.comment.value }));
      } else {
        safeStorageRemove(localStorage, draftKey);
      }
    }
  }

  function refresh() {
    const unresolvedCount = rows.filter((row) => !row.resolved).length;
    fields['comment-count'].textContent = unresolvedCount;
    for (const control of panel.querySelectorAll('button,textarea,select,input,summary,a[href]')) {
      if (!isOpen()) {
        if (!savedTabOrder.has(control)) savedTabOrder.set(control, control.getAttribute('tabindex'));
        control.tabIndex = -1;
      } else if (savedTabOrder.has(control)) {
        const original = savedTabOrder.get(control);
        if (original === null) control.removeAttribute('tabindex');
        else control.setAttribute('tabindex', original);
        savedTabOrder.delete(control);
      }
    }
  }

  let activeFilter = 'all';
  let replyingCommentId = null;

  let filterBar = panel.querySelector('.qc-filter-bar');
  if (!filterBar && typeof document?.createElement === 'function') {
    filterBar = document.createElement('div');
    filterBar.className = 'qc-filter-bar';
    filterBar.id = 'comment-filters';
    filterBar.setAttribute('role', 'group');
    filterBar.setAttribute('aria-label', '筛选评论状态');
    filterBar.hidden = true;
    for (const [key, label] of [['all', '全部'], ['open', '未解决'], ['resolved', '已解决']]) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'qc-filter-btn';
      btn.dataset.filter = key;
      btn.setAttribute('aria-pressed', String(key === activeFilter));
      btn.textContent = label;
      btn.addEventListener('click', () => {
        if (activeFilter === key) return;
        activeFilter = key;
        renderNotes();
      });
      filterBar.append(btn);
    }
    if (fields.notes?.parentElement === panel) panel.insertBefore(filterBar, fields.notes);
    else panel.append(filterBar);
  }
  let filterEmpty = panel.querySelector('.qc-filter-empty');
  if (!filterEmpty && typeof document?.createElement === 'function') {
    filterEmpty = document.createElement('p');
    filterEmpty.className = 'qc-filter-empty';
    filterEmpty.hidden = true;
    filterEmpty.textContent = '当前筛选下暂无评论';
    if (fields.notes?.parentElement === panel) panel.insertBefore(filterEmpty, fields.notes);
    else panel.append(filterEmpty);
  }

  function updateFilterBar() {
    if (!filterBar) return;
    const total = rows.length;
    const openCount = rows.filter((row) => !row.resolved).length;
    const resolvedCount = total - openCount;
    filterBar.hidden = total === 0;
    const labels = {
      all: '全部 (' + total + ')',
      open: '未解决 (' + openCount + ')',
      resolved: '已解决 (' + resolvedCount + ')',
    };
    for (const btn of filterBar.children) {
      const key = btn.dataset.filter;
      btn.textContent = labels[key] ?? btn.textContent;
      btn.setAttribute('aria-pressed', String(key === activeFilter));
    }
  }

  function renderNotes() {
    const numbers = assignPinNumbers(rows);
    updateFilterBar();
    const visibleRows = rows.filter((row) => {
      if (activeFilter === 'open') return !row.resolved;
      if (activeFilter === 'resolved') return Boolean(row.resolved);
      return true;
    });
    if (filterEmpty) filterEmpty.hidden = !(rows.length > 0 && visibleRows.length === 0);
    fields.notes.replaceChildren();
    for (const row of visibleRows) {
      const li = document.createElement('li');
      li.dataset.commentId = row.commentId;
      li.classList.toggle('is-resolved', Boolean(row.resolved));
      li.classList.toggle('is-active', row.commentId === activeCommentId);

      const jump = document.createElement('button');
      jump.type = 'button';
      jump.className = 'qc-note-jump';
      const badge = document.createElement('span');
      badge.className = 'qc-note-num';
      const num = numbers.get(row.commentId);
      badge.textContent = row.resolved ? '已解决' : String(num);
      const label = document.createElement('span');
      label.className = 'qc-note-text';
      label.textContent = (row.location?.target?.domId ?? '未定位') + '：' + row.text;
      jump.append(badge, label);
      const metaParts = [];
      if (row.author?.name) metaParts.push(row.author.name);
      if (row.end) metaParts.push(row.end === 'pc' ? 'PC' : 'Mobile');
      if (row.lang) metaParts.push(row.lang);
      if (row.overlayId || row.location?.overlayId) metaParts.push('弹窗');
      if (Array.isArray(row.replies) && row.replies.length) metaParts.push(row.replies.length + ' 条回复');
      if (metaParts.length) {
        const meta = document.createElement('span');
        meta.className = 'qc-note-meta';
        meta.textContent = metaParts.join(' · ');
        jump.append(meta);
      }
      jump.addEventListener('click', () => {
        activeCommentId = row.commentId;
        renderNotes();
        onJump?.(row);
      });

      const replyToggle = document.createElement('button');
      replyToggle.type = 'button';
      replyToggle.className = 'qc-note-reply-toggle';
      replyToggle.textContent = '回复';
      replyToggle.setAttribute('aria-expanded', String(replyingCommentId === row.commentId));
      replyToggle.addEventListener('click', () => {
        replyingCommentId = replyingCommentId === row.commentId ? null : row.commentId;
        renderNotes();
        if (replyingCommentId === row.commentId) {
          fields.notes.querySelector?.('[data-comment-id="' + CSS.escape(row.commentId) + '"] .qc-reply-input')?.focus?.();
        }
      });

      const resolveBtn = document.createElement('button');
      resolveBtn.type = 'button';
      resolveBtn.className = 'qc-note-resolve';
      resolveBtn.textContent = row.resolved ? '重开' : '解决';
      resolveBtn.addEventListener('click', () => {
        row.resolved = !row.resolved;
        row.updatedAt = Date.now();
        pendingIds.add(row.commentId);
        syncGeneration += 1;
        persistRows();
        renderNotes();
        refresh();
        onRowsChange?.(rows, assignPinNumbers(rows));
        if (apiUrl) {
          if (!authPaused) setSyncStatus('正在同步共享评论…', { tone: 'pending' });
          pushComment(row);
        }
        broadcast();
      });

      // Keep jump as children[0] and resolveBtn as children[1] for existing DOM structure invariants.
      li.append(jump, resolveBtn, replyToggle);

      if (Array.isArray(row.replies) && row.replies.length) {
        const list = document.createElement('div');
        list.className = 'qc-replies';
        for (const reply of row.replies) {
          const text = typeof reply?.body === 'string' ? reply.body : typeof reply?.text === 'string' ? reply.text : '';
          if (!text.trim()) continue;
          const item = document.createElement('div');
          item.className = 'qc-reply';
          if (reply?.author?.name) {
            const who = document.createElement('span');
            who.className = 'qc-reply-author';
            who.textContent = reply.author.name + '：';
            item.append(who);
          }
          const body = document.createElement('span');
          body.className = 'qc-reply-body';
          body.textContent = text.trim();
          item.append(body);
          list.append(item);
        }
        if (list.children.length) li.append(list);
      }

      if (replyingCommentId === row.commentId) {
        const form = document.createElement('form');
        form.className = 'qc-reply-form';
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'qc-reply-input';
        input.maxLength = 1000;
        input.placeholder = '输入回复内容…';
        input.setAttribute('aria-label', '回复该评论');
        input.addEventListener('keydown', (event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation?.();
            replyingCommentId = null;
            renderNotes();
            fields.notes.querySelector?.('[data-comment-id="' + CSS.escape(row.commentId) + '"] .qc-note-reply-toggle')?.focus?.();
          }
        });
        const send = document.createElement('button');
        send.type = 'submit';
        send.className = 'qc-btn qc-primary qc-reply-submit';
        send.textContent = '发送';
        const cancel = document.createElement('button');
        cancel.type = 'button';
        cancel.className = 'qc-btn qc-reply-cancel';
        cancel.textContent = '取消';
        cancel.addEventListener('click', () => {
          replyingCommentId = null;
          renderNotes();
        });
        form.addEventListener('submit', (event) => {
          event.preventDefault();
          const replyText = input.value.trim();
          if (!replyText) return;
          if (!Array.isArray(row.replies)) row.replies = [];
          row.replies.push({ id: safeId(), body: replyText, createdAt: Date.now() });
          row.updatedAt = Date.now();
          pendingIds.add(row.commentId);
          syncGeneration += 1;
          replyingCommentId = null;
          persistRows();
          renderNotes();
          if (apiUrl) {
            if (!authPaused) setSyncStatus('正在同步共享评论…', { tone: 'pending' });
            pushComment(row);
          }
          broadcast();
        });
        form.append(input, send, cancel);
        li.append(form);
      }

      fields.notes.append(li);
    }
    refresh();
    onRowsChange?.(rows, numbers);
  }

  function setOpen(open) {
    toggle.setAttribute('aria-expanded', String(open));
    panel.setAttribute('aria-hidden', String(!open));
    refresh();
  }
  const open = () => setOpen(true);
  const close = () => setOpen(false);
  function dismiss() {
    toggle.focus();
    close();
  }
  toggle.addEventListener('click', () => isOpen() ? dismiss() : (open(), closeButton.focus()));
  closeButton.addEventListener('click', dismiss);
  panel.addEventListener('focusin', open);
  setOpen(hasUnsentDraft());

  fields.comment.addEventListener('input', persistDraft);
  window.addEventListener('beforeunload', (event) => {
    if (hasUnsentDraft()) {
      event.preventDefault();
      event.returnValue = '';
    }
  });

  function setLocation(next) {
    location = next;
    if (!next) {
      fields.location.textContent = '未定位';
      return;
    }
    const overlayTag = next.overlayId ? ' [弹窗]' : '';
    fields.location.textContent = (next.rect ? '框选区域 · ' : '') + next.target.domId + overlayTag + ' · ' + next.point.x.toFixed(1) + ', ' + next.point.y.toFixed(1);
  }
  fields.clear.addEventListener('click', () => setLocation(null));

  let channel = null;
  try {
    if (typeof BroadcastChannel === 'function') {
      channel = new BroadcastChannel('onepage-qa-comments:' + (pageKey || config.fingerprint));
      channel.addEventListener('message', () => {
        if (apiUrl) {
          syncNow();
        } else {
          try {
            const parsed = JSON.parse(safeStorageGet(localStorage, queueKey) || '{}');
            if (Array.isArray(parsed.rows)) {
              rows = mergeCommentLists(parsed.rows, rows, { pendingIds, defaults });
              renderNotes();
            }
          } catch {}
        }
      });
    }
  } catch {}
  function broadcast() {
    try { channel?.postMessage({ type: 'updated', at: Date.now() }); } catch {}
  }

  async function fetchWithTimeout(url, init = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      return await fetch(url, { ...init, credentials: 'include', signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  function scheduleRetry() {
    if (destroyed || authPaused || !apiUrl) return;
    if (retryTimer) clearTimeout(retryTimer);
    const delay = SYNC_BACKOFF_MS[Math.min(retryAttempt, SYNC_BACKOFF_MS.length - 1)];
    retryAttempt += 1;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      syncNow();
    }, delay);
  }

  function schedulePoll(intervalMs = DEFAULT_POLL_MS) {
    if (destroyed || authPaused || !apiUrl) return;
    if (pollTimer) clearTimeout(pollTimer);
    const wait = Math.max(DEFAULT_POLL_MS, Number(intervalMs) || DEFAULT_POLL_MS);
    pollTimer = setTimeout(() => {
      pollTimer = null;
      if (typeof document !== 'undefined' && document.hidden) {
        schedulePoll(wait);
        return;
      }
      syncNow();
    }, wait);
  }

  let syncGeneration = 0;
  let lastPollIntervalMs = DEFAULT_POLL_MS;
  const postSeqById = new Map();
  const inFlightPostById = new Map();
  const needsFollowUpPost = new Set();

  function pushComment(rowOrId) {
    if (!apiUrl || authPaused || destroyed) return Promise.resolve('stopped');
    const id = typeof rowOrId === 'string' ? rowOrId : rowOrId?.commentId;
    if (!id) return Promise.resolve('stopped');
    // Serialize writes per commentId so an older POST can never reach KV after a newer one.
    if (inFlightPostById.has(id)) {
      needsFollowUpPost.add(id);
      return inFlightPostById.get(id);
    }
    const run = (async () => {
      try {
        while (!destroyed && !authPaused) {
          needsFollowUpPost.delete(id);
          const current = rows.find((item) => item.commentId === id);
          if (!current) {
            pendingIds.delete(id);
            return 'ok';
          }
          const writeSeq = (postSeqById.get(id) ?? 0) + 1;
          postSeqById.set(id, writeSeq);
          syncGeneration += 1;
          const response = await fetchWithTimeout(apiUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(toWireComment(current, pageKey)),
          });
          if (destroyed) return 'stopped';
          const supersededBeforeJson = needsFollowUpPost.has(id) || postSeqById.get(id) !== writeSeq;
          if (response.status === 401 || response.status === 403) {
            if (supersededBeforeJson) continue;
            authPaused = true;
            setSyncStatus('登录已失效，未同步记录已暂存本地', { showRetry: true, tone: 'warn' });
            return 'auth';
          }
          if (!response.ok) {
            if (supersededBeforeJson) continue;
            setSyncStatus('离线/本地缓存（等待重试同步）', { showRetry: true, tone: 'warn' });
            scheduleRetry();
            return 'failed';
          }
          let data;
          try {
            data = await response.json();
          } catch {
            if (destroyed) return 'stopped';
            if (needsFollowUpPost.has(id) || postSeqById.get(id) !== writeSeq) continue;
            setSyncStatus('共享存储返回异常，已回退本地保存', { showRetry: true, tone: 'warn' });
            scheduleRetry();
            return 'failed';
          }
          if (destroyed) return 'stopped';
          if (needsFollowUpPost.has(id) || postSeqById.get(id) !== writeSeq) {
            // A newer local change occurred while this POST was in flight; keep pendingIds and push latest state next.
            continue;
          }
          if (data?.durable !== true || !data.comment) {
            setSyncStatus('共享存储暂不可用，已回退本地保存', { showRetry: true, tone: 'warn' });
            scheduleRetry();
            return 'failed';
          }
          pendingIds.delete(id);
          syncGeneration += 1;
          const serverRow = normalizeCommentRow(data.comment, defaults);
          if (serverRow) {
            const idx = rows.findIndex((item) => item.commentId === id);
            if (idx >= 0) rows[idx] = serverRow;
            else rows.push(serverRow);
            rows.sort((a, b) => a.createdAt - b.createdAt || a.commentId.localeCompare(b.commentId));
          } else {
            rows = mergeCommentLists([data.comment], rows, { pendingIds, defaults });
          }
          persistRows();
          renderNotes();
          retryAttempt = 0;
          if (pendingIds.size > 0) {
            setSyncStatus('有 ' + pendingIds.size + ' 条评论待同步', { showRetry: true, tone: 'pending' });
          } else {
            setSyncStatus('已同步共享评论', { tone: 'ok' });
          }
          broadcast();
          schedulePoll(lastPollIntervalMs);
          if (!needsFollowUpPost.has(id)) return 'ok';
        }
        return 'stopped';
      } catch {
        if (destroyed) return 'stopped';
        if (!authPaused) {
          setSyncStatus('离线/本地缓存（将自动重试）', { showRetry: true, tone: 'warn' });
          scheduleRetry();
        }
        return 'failed';
      } finally {
        inFlightPostById.delete(id);
      }
    })();
    inFlightPostById.set(id, run);
    return run;
  }

  async function syncNow() {
    if (!apiUrl || syncInFlight || authPaused || destroyed) return;
    syncInFlight = true;
    let getGen = null;
    try {
      // Flush any unsynced local rows first so remote read never obscures them.
      for (const id of [...pendingIds]) {
        const localRow = rows.find((item) => item.commentId === id);
        if (!localRow) { pendingIds.delete(id); continue; }
        const status = await pushComment(id);
        if (destroyed) return;
        if (status !== 'ok') {
          if (status === 'stopped' && !authPaused) schedulePoll(lastPollIntervalMs);
          return;
        }
      }
      getGen = syncGeneration;
      const isStaleGet = () => destroyed || getGen !== syncGeneration;
      const response = await fetchWithTimeout(apiUrl, { method: 'GET' });
      // Check generation/destroyed BEFORE any status, authPaused, UI, or retry side effects!
      if (isStaleGet()) {
        if (!destroyed && !authPaused) schedulePoll(lastPollIntervalMs);
        return;
      }
      if (response.status === 401 || response.status === 403) {
        authPaused = true;
        setSyncStatus('请先登录后同步共享评论', { showRetry: true, tone: 'warn' });
        return;
      }
      if (!response.ok) {
        setSyncStatus('共享存储暂不可用，已回退本地模式', { showRetry: true, tone: 'warn' });
        scheduleRetry();
        return;
      }
      let data;
      try {
        data = await response.json();
      } catch {
        if (isStaleGet()) {
          if (!destroyed && !authPaused) schedulePoll(lastPollIntervalMs);
          return;
        }
        setSyncStatus('共享存储返回异常，已回退本地模式', { showRetry: true, tone: 'warn' });
        scheduleRetry();
        return;
      }
      if (isStaleGet()) {
        if (!destroyed && !authPaused) schedulePoll(lastPollIntervalMs);
        return;
      }
      if (data?.durable !== true || !Array.isArray(data.comments)) {
        setSyncStatus('共享存储返回异常，已回退本地模式', { showRetry: true, tone: 'warn' });
        scheduleRetry();
        return;
      }
      if (Number.isFinite(Number(data.pollIntervalMs)) && Number(data.pollIntervalMs) > 0) {
        lastPollIntervalMs = Number(data.pollIntervalMs);
      }
      rows = mergeCommentLists(data.comments, rows, { pendingIds, defaults });
      persistRows();
      renderNotes();
      retryAttempt = 0;
      if (pendingIds.size > 0) {
        setSyncStatus('有 ' + pendingIds.size + ' 条评论待同步', { showRetry: true, tone: 'pending' });
      } else {
        setSyncStatus('共享评论已连接', { tone: 'ok' });
      }
      schedulePoll(lastPollIntervalMs);
    } catch {
      if (destroyed) return;
      // Ignore stale GET network failures when a newer mutation/POST already updated state.
      if (getGen !== null && getGen !== syncGeneration) {
        if (!authPaused) schedulePoll(lastPollIntervalMs);
        return;
      }
      setSyncStatus('离线/本地缓存（将自动重试）', { showRetry: true, tone: 'warn' });
      scheduleRetry();
    } finally {
      syncInFlight = false;
    }
  }

  fields.comments.addEventListener('submit', (event) => {
    event.preventDefault();
    const text = fields.comment.value.trim();
    if (!text) return;
    const frame = getFrame();
    const lang = config.languages
      ? frame.src.split('/').at(-1).split('.')[0]
      : (config.siteRound ? config.language : undefined);
    const state = frameState(frame);
    const screen = state?.screen ?? null;
    const end = state?.end ?? null;
    const now = Date.now();
    const commentId = safeId();
    const anchor = config.siteRound
      ? (location?.screen === screen && location?.target?.end === end ? location : null)
      : location;
    const overlayId = anchor?.overlayId ?? null;
    const row = {
      commentId,
      ...(config.siteRound ? { version: config.siteRound } : {}),
      ...(lang ? { lang } : {}),
      end,
      screen,
      ...(overlayId ? { overlayId } : {}),
      location: anchor,
      text,
      resolved: false,
      replies: [],
      createdAt: now,
      updatedAt: now,
    };
    const language = lang ?? config.language;
    const active = safeStorageGet(sessionStorage, 'onepage-debug-active:' + config.fingerprint + ':' + language + ':main');
    const raw = document.getElementById('simulation')?.textContent.startsWith('自定义调试数据')
      ? safeStorageGet(sessionStorage, 'onepage-debug:' + config.fingerprint + ':' + language + ':' + active + ':main') : null;
    if (raw) {
      try {
        const canonical = JSON.stringify(JSON.parse(raw));
        let hash = 0x811c9dc5;
        for (let index = 0; index < canonical.length; index += 1) {
          hash ^= canonical.charCodeAt(index);
          hash = Math.imul(hash, 0x01000193);
        }
        row.debugDraftDigest = (hash >>> 0).toString(16).padStart(8, '0');
      } catch {}
    }
    rows.push(row);
    pendingIds.add(commentId);
    syncGeneration += 1;
    if (activeFilter === 'resolved') activeFilter = 'all';
    persistRows();
    // Clear unsent draft immediately so beforeunload does not fire after submit.
    fields.comment.value = '';
    persistDraft();
    renderNotes();
    setLocation(null);
    focus();
    broadcast();
    if (apiUrl) {
      if (!authPaused) setSyncStatus('正在同步共享评论…', { tone: 'pending' });
      pushComment(row);
    }
  });

  fields.export.addEventListener('click', () => {
    const exportedRows = rows.map((row) => {
      const hasReplies = Array.isArray(row.replies) && row.replies.length > 0;
      if (!config.siteRound) {
        const out = { text: row.text, location: row.location };
        if (config.languages && row.lang) out.lang = row.lang;
        if (row.debugDraftDigest) out.debugDraftDigest = row.debugDraftDigest;
        if (row.resolved) out.resolved = true;
        if (hasReplies) out.replies = row.replies;
        return out;
      }
      return {
        commentId: row.commentId,
        version: row.version ?? config.siteRound,
        lang: row.lang ?? config.language,
        end: row.end ?? null,
        screen: row.screen ?? null,
        location: row.location ?? null,
        text: row.text,
        resolved: Boolean(row.resolved),
        ...(hasReplies ? { replies: row.replies } : {}),
        ...(row.debugDraftDigest ? { debugDraftDigest: row.debugDraftDigest } : {}),
      };
    });
    const bundle = config.siteRound
      ? { schema: 'onepage-xdsite-comments/v1', version: config.siteRound, fingerprint: config.fingerprint, comments: exportedRows }
      : {
          schema: 'onepage-d-comments/v1',
          base: config.base,
          fingerprint: config.fingerprint,
          located: exportedRows.filter((row) => row.location && !row.debugDraftDigest),
          unlocated: exportedRows.filter((row) => !row.location && !row.debugDraftDigest),
          debug: exportedRows.filter((row) => row.debugDraftDigest),
        };
    const url = URL.createObjectURL(new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = config.siteRound ? 'onepage-xdsite-comments.json' : 'onepage-d-comments.json';
    link.click();
    // Exporting submitted comments must NOT erase any unsent draft text.
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  function selectComment(commentId) {
    activeCommentId = commentId;
    const target = rows.find((row) => row.commentId === commentId);
    if (target && ((activeFilter === 'open' && target.resolved) || (activeFilter === 'resolved' && !target.resolved))) {
      activeFilter = 'all';
    }
    renderNotes();
    open();
    const item = fields.notes.querySelector('[data-comment-id="' + CSS.escape(commentId) + '"]');
    item?.scrollIntoView?.({ block: 'nearest' });
  }

  function destroy() {
    destroyed = true;
    if (pollTimer) clearTimeout(pollTimer);
    if (retryTimer) clearTimeout(retryTimer);
    try { channel?.close(); } catch {}
  }

  renderNotes();
  if (apiUrl) syncNow();

  return {
    setLocation,
    open,
    close,
    isOpen,
    refresh,
    selectComment,
    getRows: () => rows.slice(),
    getPinNumbers: () => assignPinNumbers(rows),
    hasUnsentDraft,
    syncNow,
    destroy,
  };
}
