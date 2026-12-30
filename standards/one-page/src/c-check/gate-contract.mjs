export const WAVE1_G_RULE = 'onepage-wave1-g/v1';

export const SC_B1_VIEWPORTS = Object.freeze({
  pc: Object.freeze([
    [1158, 768],
    [1366, 768],
    [1440, 900],
    [1888, 768],
    [1920, 1080],
    [2560, 1080],
  ]),
  mobile: Object.freeze([
    [375, 667],
    [390, 844],
    [768, 1024],
    [975, 768],
  ]),
});

export const OVERLAY_EXCLUSION_REASONS = Object.freeze(['unreachable-parent', 'not-target-locale', 'unreachable-modal', 'locale-hidden']);

export const G1_REQUIRED_INTERACTIONS = Object.freeze([
  'menu-toggle',
  'menu-select',
  'state-switch',
  'screen-nav-overlay',
  'secondary-overlay-return',
]);

export const G1_REQUIRED_MENU_KINDS = Object.freeze(['language', 'area-code', 'benefit']);

export const GATE_SELECTORS = Object.freeze({
  localeRoot: 'html[lang]',
  activeDevice: '[data-device]:not([hidden])',
  activeScreen: '[data-screen].is-current:not([hidden]):not([inert])',
  inactiveScreen: '[data-screen]:not(.is-current)[inert][aria-hidden="true"]',
  navCurrent: '[data-action][data-nav-control][aria-current="true"]',
  tabSelected: '[data-tab-group][aria-selected="true"]:not([hidden]):not([inert])',
  menuToggle: '[data-action][aria-controls][aria-expanded]',
  openMenu: '[data-overlay][data-menu]:not([hidden]):not([inert])',
  openModal: '[data-overlay]:not([data-menu]):not([hidden]):not([inert])',
  closedOverlay: '[data-overlay][hidden][inert]',
  stateHost: '[data-state][data-state-host]',
  stateFace: '[data-variant-value]',
  activeStateFace: '[data-variant-value]:not([hidden]):not([inert])',
  foreignNode: '[data-foreign-lang-node][data-foreign-langs]',
  injectedVariant: '[data-variant-slot].variant-injected',
  overlayClose: '[data-dialog-close]',
  overlayDepth: '[data-overlay][data-modal-stack-depth]',
  overlayParent: '[data-overlay][data-modal-parent]',
});

const LOCALE_TAGS = Object.freeze({ cn: 'zh-CN', tw: 'zh-TW', en: 'en', jp: 'ja', kr: 'ko' });

export function localeTag(language) {
  return LOCALE_TAGS[language] ?? language;
}

export function viewportKey(end, width, height) {
  return `${end}:${width}x${height}`;
}

export function flattenG1Viewports() {
  return Object.entries(SC_B1_VIEWPORTS).flatMap(([end, rows]) => rows.map(([width, height]) => ({ end, width, height })));
}

function validRect(rect) {
  return rect && ['left', 'right', 'top', 'bottom', 'width', 'height'].every((key) => Number.isFinite(rect[key]));
}

export function judgeOverlayStackMarkers({
  parentId,
  childId,
  parentDepth,
  childDepth,
  childParent,
  present = true,
} = {}) {
  if (!present) return { ok: false, failures: ['overlay-stack-markers-missing'] };
  const failures = [];
  if (!Number.isSafeInteger(parentDepth) || parentDepth < 0) failures.push('parent-depth-invalid');
  if (!Number.isSafeInteger(childDepth) || childDepth !== parentDepth + 1) failures.push('child-depth-invalid');
  if (childParent !== parentId) failures.push('parent-link-mismatch');
  if (!parentId || !childId || parentId === childId) failures.push('overlay-identity-invalid');
  return { ok: failures.length === 0, failures };
}

export function judgeG1Geometry(surface, expected = {}) {
  const failures = [];
  const geometry = surface?.geometry;
  const width = expected.width ?? surface?.width;
  const height = expected.height ?? surface?.height;
  const end = expected.end ?? surface?.end;
  if (!geometry || typeof geometry !== 'object') return { ok: false, failures: ['geometry-missing'] };
  if (geometry.innerWidth !== width || geometry.innerHeight !== height) failures.push('viewport-size-mismatch');
  if (geometry.device !== end) failures.push('device-mismatch');
  if (geometry.visibleDeviceCount !== 1) failures.push('visible-device-count');
  if (geometry.horizontalOverflow !== false) failures.push('horizontal-overflow');
  for (const cover of geometry.covers ?? []) {
    if (!cover.pass) failures.push('cover-edge:' + (cover.id || 'unknown'));
  }
  const members = geometry.sideMembers ?? [];
  for (const member of members) {
    if (!validRect(member.rect)) {
      failures.push('side-rect-invalid:' + member.id);
      continue;
    }
    if (member.rect.left < -1 || member.rect.right > width + 1
      || member.rect.top < -1 || member.rect.bottom > height + 1) {
      failures.push('side-clipped:' + member.id);
    }
  }
  for (let leftIndex = 0; leftIndex < members.length; leftIndex += 1) {
    const left = members[leftIndex];
    if (!validRect(left.rect)) continue;
    for (let rightIndex = leftIndex + 1; rightIndex < members.length; rightIndex += 1) {
      const right = members[rightIndex];
      if (!validRect(right.rect) || left.side !== right.side) continue;
      const horizontalOverlap = Math.min(left.rect.right, right.rect.right) - Math.max(left.rect.left, right.rect.left);
      const verticalOverlap = Math.min(left.rect.bottom, right.rect.bottom) - Math.max(left.rect.top, right.rect.top);
      if (horizontalOverlap > 1 && verticalOverlap > 1) {
        failures.push('side-overlap:' + left.id + ':' + right.id);
        continue;
      }
      if (horizontalOverlap > 1) {
        const gap = Math.max(left.rect.top, right.rect.top) - Math.min(left.rect.bottom, right.rect.bottom);
        if (gap < 16) failures.push('side-gap:' + left.id + ':' + right.id);
      }
    }
  }
  const topRail = geometry.topRail;
  if (topRail?.present) {
    for (const control of topRail.controls ?? []) {
      if (!control.inside) failures.push('top-rail-clipped:' + control.id);
    }
    if (!Number.isFinite(topRail.rightMargin)) failures.push('top-rail-right-margin-missing');
  }
  return { ok: failures.length === 0, failures };
}

function rowMenuKind(row) {
  return row?.menuKind ?? null;
}

export function judgeG1Interactions(surface, {
  requiredInteractions = G1_REQUIRED_INTERACTIONS,
  requiredMenuKinds = G1_REQUIRED_MENU_KINDS,
  requireOverlayStackMarkers = false,
} = {}) {
  const failures = [];
  const rows = Array.isArray(surface?.interactions) ? surface.interactions : [];
  for (const row of rows) {
    if (row?.status !== 'pass') failures.push('interaction-failed:' + (row?.kind ?? 'unknown'));
    if (row?.kind === 'screen-nav-overlay' && row.ariaCurrent !== true) failures.push('aria-current-missing');
    if (row?.kind === 'state-switch' && row.visibleFaces !== 1) failures.push('state-visible-faces:' + (row.hostId ?? 'unknown'));
    if (row?.kind === 'secondary-overlay-return') {
      if (row.parentVisibleAfterClose !== true) failures.push('overlay-parent-not-restored');
      if (row.childHiddenAfterClose !== true) failures.push('overlay-child-not-closed');
      if (requireOverlayStackMarkers && row.markers?.ok !== true) failures.push('overlay-stack-contract');
    }
  }
  for (const kind of requiredInteractions ?? []) {
    if (!rows.some((row) => row?.kind === kind && row.status === 'pass')) failures.push('required-interaction-missing:' + kind);
  }
  if ((requiredMenuKinds ?? []).length) {
    const observed = new Set(rows.filter((row) => row?.kind === 'menu-toggle' && row.status === 'pass')
      .map(rowMenuKind).filter(Boolean));
    for (const kind of requiredMenuKinds) {
      if (!observed.has(kind)) failures.push('required-menu-kind-missing:' + kind);
    }
  }
  if (surface?.locale?.ok !== true) failures.push('locale-visible-variant-contract');
  return { ok: failures.length === 0, failures };
}

function collectG1Surfaces(evidence) {
  const surfaces = [];
  if (Array.isArray(evidence)) {
    for (const item of evidence) {
      if (item?.g1) surfaces.push(item.g1);
      else if (item?.rule === WAVE1_G_RULE) surfaces.push(item);
    }
    return surfaces;
  }
  if (evidence && typeof evidence === 'object') {
    for (const value of Object.values(evidence)) {
      if (Array.isArray(value)) surfaces.push(...collectG1Surfaces(value));
      else if (value?.g1) surfaces.push(value.g1);
      else if (value?.rule === WAVE1_G_RULE) surfaces.push(value);
    }
  }
  return surfaces;
}

export function judgeG1Evidence({
  languages,
  evidence,
  ends = ['pc', 'mobile'],
  requiredInteractions = G1_REQUIRED_INTERACTIONS,
  requiredMenuKinds = G1_REQUIRED_MENU_KINDS,
  requireOverlayStackMarkers = false,
} = {}) {
  const failures = [];
  const surfaces = collectG1Surfaces(evidence);
  const index = new Map(surfaces.map((surface) => [
    `${surface.language}|${viewportKey(surface.end, surface.width, surface.height)}`,
    surface,
  ]));
  for (const language of languages ?? []) {
    for (const end of ends) {
      for (const [width, height] of SC_B1_VIEWPORTS[end] ?? []) {
        const key = `${language}|${viewportKey(end, width, height)}`;
        const surface = index.get(key);
        if (!surface) {
          failures.push('G1 视口证据缺失：' + language + '/' + end + '/' + width + 'x' + height);
          continue;
        }
        if (surface.language !== language || surface.tag !== localeTag(language)) {
          failures.push('G1 语言根不符：' + key);
        }
        const geometry = judgeG1Geometry(surface, { end, width, height });
        for (const failure of geometry.failures) failures.push(key + ':' + failure);
        const interactions = judgeG1Interactions(surface, { requiredInteractions, requiredMenuKinds, requireOverlayStackMarkers });
        for (const failure of interactions.failures) failures.push(key + ':' + failure);
      }
    }
  }
  for (const end of ends) {
    for (const [width, height] of SC_B1_VIEWPORTS[end] ?? []) {
      const margins = (languages ?? []).map((language) => {
        const surface = index.get(`${language}|${viewportKey(end, width, height)}`);
        return { language, margin: surface?.geometry?.topRail?.present ? surface.geometry.topRail.rightMargin : null };
      });
      if (!margins.some((item) => Number.isFinite(item.margin))) continue;
      for (const item of margins) {
        if (!Number.isFinite(item.margin)) failures.push('G1 顶栏右边距缺失：' + item.language + '/' + end + '/' + width + 'x' + height);
      }
      const values = margins.map((item) => item.margin).filter(Number.isFinite);
      if (values.length && Math.max(...values) - Math.min(...values) > 2) {
        failures.push('G1 顶栏右边距跨语种偏差超过 2px：' + end + '/' + width + 'x' + height);
      }
    }
  }
  return { ok: failures.length === 0, failures };
}

export function assertG1Evidence(options) {
  const verdict = judgeG1Evidence(options);
  if (!verdict.ok) throw new Error('G1 证据未通过：' + verdict.failures.join('；'));
  return verdict;
}

function proofKey(language, end, overlayId) {
  return `${language}|${end}|${overlayId}`;
}

function exclusionReasonValid(reason) {
  return OVERLAY_EXCLUSION_REASONS.includes(reason);
}

export function judgeG2OverlaySignoff({
  baseLanguage,
  targets,
  meta,
  basePixels = [],
  deferredOverlayProofs = [],
  overlayProofs = [],
  overlayExclusions = [],
  hiddenDomIdsByLang = null,
  requireArtifacts = true,
} = {}) {
  const failures = [];
  const targetLanguages = [...new Set(targets ?? [])];
  const languages = [baseLanguage, ...targetLanguages].filter(Boolean);
  const modalNodes = (meta?.nodes ?? []).filter((node) => node?.role === 'modal' && node.domId);
  const proofsByKey = new Map();
  for (const proof of overlayProofs ?? []) {
    if (!proof || typeof proof !== 'object') continue;
    const key = proofKey(proof.lang, proof.end, proof.overlayId);
    if (proofsByKey.has(key)) failures.push('G2 弹窗证明重复：' + key);
    else proofsByKey.set(key, proof);
    if (proof.status === 'fail') failures.push('G2 弹窗视觉签核失败：' + key);
  }
  const exclusionsByKey = new Map();
  for (const exclusion of overlayExclusions ?? []) {
    if (!exclusion || typeof exclusion !== 'object') continue;
    const key = proofKey(exclusion.lang, exclusion.end, exclusion.overlayId);
    if (exclusionsByKey.has(key)) failures.push('G2 弹窗排除记录重复：' + key);
    else exclusionsByKey.set(key, exclusion);
  }
  const baseProofs = new Map();
  for (const pixel of basePixels ?? []) {
    if (pixel?.caseId !== 'overlay') continue;
    const overlayId = pixel.domId ?? pixel.overlayId;
    if (overlayId && pixel.status === 'pass') baseProofs.set(overlayId, pixel);
  }
  const deferredById = new Map((deferredOverlayProofs ?? []).map((row) => [row?.overlayId, row]));
  for (const modal of modalNodes) {
    for (const language of languages) {
      const key = proofKey(language, modal.end, modal.domId);
      if (language === baseLanguage) {
        if (baseProofs.has(modal.domId)) continue;
        const deferred = deferredById.get(modal.domId);
        const baseReachable = Boolean(deferred) && deferred.verifyIn !== 'foreign-target'
          && (deferred.languages ?? []).some((value) => value === 'direct' || value === baseLanguage || value === localeTag(baseLanguage));
        if (deferred && !baseReachable) continue;
        failures.push('G2 弹窗视觉签核漏测：' + key);
        continue;
      }
      const proof = proofsByKey.get(key);
      if (proof) {
        if (proof.status !== 'pass') failures.push('G2 弹窗视觉签核未通过：' + key);
        if (requireArtifacts) {
          for (const role of ['reference', 'actual', 'diff']) {
            if (typeof proof.artifacts?.[role] !== 'string' || !proof.artifacts[role]) {
              failures.push('G2 弹窗像素工件缺失：' + key + ':' + role);
            }
          }
        }
        continue;
      }
      const exclusion = exclusionsByKey.get(key);
      if (exclusion) {
        if (exclusion.status !== 'excluded' || !exclusionReasonValid(exclusion.reason)) {
          failures.push('G2 弹窗排除记录不合式：' + key);
          continue;
        }
        if (exclusion.reason === 'locale-hidden') {
          const hidden = hiddenDomIdsByLang && Object.hasOwn(hiddenDomIdsByLang, language)
            ? hiddenDomIdsByLang[language] : null;
          const values = hidden instanceof Set ? hidden : Array.isArray(hidden) ? new Set(hidden) : null;
          if (!values || !values.has(modal.domId)) failures.push('G2 语言隐藏排除缺少真相源：' + key);
        }
        continue;
      }
      failures.push('G2 弹窗视觉签核漏测：' + key);
    }
  }
  return { ok: failures.length === 0, failures };
}

export function assertG2OverlaySignoff(options) {
  const verdict = judgeG2OverlaySignoff(options);
  if (!verdict.ok) throw new Error('G2 弹窗视觉签核未通过：' + verdict.failures.join('；'));
  return verdict;
}
