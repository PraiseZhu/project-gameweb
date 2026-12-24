// issue #328：轮播面板指示器的预期模型与运行时实查（仅本项 c-check 小模块）。
// 预期由 meta.nodes 同端同 owner 的 trace 段/素材/子图 + config 面板顺序构建；
// 运行时按真实可见面板、段索引、pressed、原图路径/解码与 SVG 绘制逐项核验。

export function buildIndicatorExpectation({ meta, config, end, owner }) {
  const panelIds = Array.isArray(config?.bindings?.[owner]?.pagination?.panels)
    ? config.bindings[owner].pagination.panels.filter((id) => typeof id === 'string' && id)
    : [];
  const rows = (meta?.nodes ?? []).filter((row) => row && row.end === end);
  const segmentRows = rows.filter((row) => row.indicator?.segment === true
    && row.indicator.mode === 'interactive' && row.indicator.owner === owner);
  const panels = panelIds.map((domId) => {
    const panelRows = rows.filter((row) => row.domId === domId && row.nodeId);
    const errors = [];
    if (panelRows.length !== 1) errors.push('panel-trace:' + panelRows.length);
    const panelTrace = panelRows.length === 1 ? panelRows[0] : null;
    const segments = [];
    if (panelTrace) {
      const matched = segmentRows.filter((row) => row.scope === panelTrace.scope
        && (row.ancestors ?? []).includes(panelTrace.nodeId))
        .sort((left, right) => (left.designBox?.x ?? 0) - (right.designBox?.x ?? 0)
          || (left.designBox?.y ?? 0) - (right.designBox?.y ?? 0) || String(left.domId).localeCompare(String(right.domId)));
      for (const segment of matched) {
        const descendants = rows.filter((row) => row !== segment && row.scope === segment.scope
          && (row.ancestors ?? []).includes(segment.nodeId)
          && (row.ancestors ?? []).includes(panelTrace.nodeId));
        const assets = [];
        if (segment.asset) assets.push({ domId: segment.domId, path: segment.asset, self: true, nodeId: segment.nodeId });
        for (const row of descendants) {
          if (row.asset) assets.push({ domId: row.domId, path: row.asset, self: false, nodeId: row.nodeId });
        }
        const shapes = descendants.filter((row) => row.shapeArt === true)
          .map((row) => ({ domId: row.domId, nodeId: row.nodeId }));
        segments.push({ domId: segment.domId, nodeId: segment.nodeId, scope: segment.scope,
          indexHint: segments.length, assets, shapes });
      }
    }
    return { domId, nodeId: panelTrace?.nodeId ?? null, scope: panelTrace?.scope ?? null,
      traceFound: Boolean(panelTrace), segments, errors };
  });
  const errors = [];
  if (panelIds.length < 2) errors.push('panel-count:' + panelIds.length);
  if (panels.some((panel) => !panel.traceFound)) errors.push('missing-panel-trace');
  if (panels.some((panel) => panel.segments.length !== panelIds.length)) errors.push('segment-count-mismatch');
  return { owner, end, pages: panelIds.length, panels, errors };
}

async function inspectInPage({ owner, expected, panelIndex }) {
  const failures = [];
  const ownerEl = document.getElementById(owner);
  if (!ownerEl) failures.push('owner-missing:' + owner);
  const device = ownerEl?.closest('[data-device]') ?? document;
  const visibleMeaningful = (node) => {
    if (!node) return false;
    const rect = node.getBoundingClientRect();
    return Boolean(node.checkVisibility({ visibilityProperty: true }) && !node.closest('[hidden],[inert]')
      && rect.width > 0 && rect.height > 0);
  };
  const panelRows = expected.panels.map((panel, index) => {
    const el = document.getElementById(panel.domId);
    const visible = Boolean(el && !el.hidden && !el.inert && visibleMeaningful(el));
    return { index, domId: panel.domId, panel, el, visible };
  });
  const shown = panelRows.filter((row) => row.visible);
  if (shown.length !== 1) failures.push('active-panel-count:' + shown.length);
  const activeIndex = shown.length === 1 ? shown[0].index : -1;
  if (panelIndex != null && activeIndex !== panelIndex) failures.push('active-panel-index:' + activeIndex + '!=' + panelIndex);
  if (activeIndex < 0) return { ok: false, failures, activeIndex, panels: panelRows.map((row) => ({ domId: row.domId, visible: row.visible })) };
  const current = expected.panels[activeIndex];
  const panelEl = document.getElementById(current.domId);
  if (!current.traceFound) failures.push(...(current.errors.length ? current.errors : ['missing-trace']));
  if (current.errors.length) failures.push(...current.errors);
  if (!current.segments.length) failures.push('no-expected-segments:' + current.domId);
  if (current.segments.length !== expected.pages) failures.push('expected-segment-count:' + current.segments.length + '!=' + expected.pages);
  const expectedIds = new Set(current.segments.map((segment) => segment.domId));
  const visibleSegments = [...device.querySelectorAll('button[data-carousel-segment]:not([data-carousel-segment-static])')]
    .filter((node) => visibleMeaningful(node) && (node.dataset.carouselTarget === owner || node.dataset.indFor === owner));
  if (visibleSegments.some((node) => !panelEl.contains(node))) failures.push('segment-outside-active-panel');
  const panelSegments = visibleSegments.filter((node) => panelEl.contains(node));
  if (panelSegments.length !== expected.pages) failures.push('visible-segment-count:' + panelSegments.length + '!=' + expected.pages);
  if (panelSegments.some((node) => !expectedIds.has(node.id))) failures.push('unexpected-segment');
  for (const segment of current.segments) if (!panelSegments.some((node) => node.id === segment.domId)) failures.push('missing-segment:' + segment.domId);
  const indices = panelSegments.map((node) => Number(node.dataset.carouselPage));
  const sortedIndices = [...indices].sort((left, right) => left - right);
  if (sortedIndices.length !== expected.pages || sortedIndices.some((value, index) => !Number.isInteger(value) || value !== index)) {
    failures.push('segment-indices:' + indices.join(','));
  }
  const pressed = panelSegments.filter((node) => node.getAttribute('aria-pressed') === 'true');
  if (pressed.length !== 1) failures.push('pressed-count:' + pressed.length);
  else if (Number(pressed[0].dataset.carouselPage) !== activeIndex) {
    failures.push('pressed-index:' + pressed[0].dataset.carouselPage + '!=' + activeIndex);
  }
  const parseAlpha = (value) => {
    if (!value || value === 'transparent') return 0;
    const match = /rgba?\(([^)]+)\)/.exec(value);
    if (!match) return 1;
    const parts = match[1].split(',').map((part) => part.trim());
    return parts.length >= 4 ? Number(parts[3]) : 1;
  };
  const pathMatches = (actual, expectedPath) => {
    if (!actual) return false;
    try {
      const pathname = decodeURIComponent(new URL(actual, location.href).pathname);
      const wanted = String(expectedPath).replace(/^\/+/, '');
      return pathname === '/' + wanted || pathname.endsWith('/' + wanted);
    } catch { return false; }
  };
  const decoded = async (image) => {
    if (image.hasAttribute('data-src')) return { ok: false, reason: 'data-src' };
    const source = image.currentSrc || image.src;
    if (!source) return { ok: false, reason: 'no-src' };
    let status = 'ok';
    try {
      status = await Promise.race([
        image.decode().then(() => 'ok', () => 'error'),
        new Promise((resolve) => setTimeout(() => resolve('timeout'), 3000)),
      ]);
    } catch { status = 'error'; }
    if (status !== 'ok') return { ok: false, reason: status, source };
    if (!image.complete || image.naturalWidth <= 0 || image.naturalHeight <= 0) return { ok: false, reason: 'dimensions', source };
    return { ok: true, source };
  };
  const painted = (node) => {
    const style = getComputedStyle(node);
    const alphaZero = (value) => !value || value === 'none' || value === 'transparent'
      || /rgba?\([^)]*,\s*0(?:\.0+)?\s*\)/.test(value);
    const fill = style.fill;
    const stroke = style.stroke;
    const width = Number.parseFloat(style.strokeWidth) || 0;
    return (!alphaZero(fill)) || (!alphaZero(stroke) && width > 0);
  };
  for (const segment of current.segments) {
    const el = document.getElementById(segment.domId);
    if (!el) { failures.push('segment-dom-missing:' + segment.domId); continue; }
    if (!panelEl.contains(el)) failures.push('segment-wrong-panel:' + segment.domId);
    if (!visibleMeaningful(el)) failures.push('segment-not-visible:' + segment.domId);
    if (!el.matches('button[data-carousel-segment]')) failures.push('segment-not-button:' + segment.domId);
    if (el.getAttribute('type') !== 'button') failures.push('segment-type:' + segment.domId);
    if (el.dataset.carouselTarget !== owner) failures.push('segment-target:' + segment.domId);
    if (el.dataset.indFor !== owner) failures.push('segment-ind-for:' + segment.domId);
    const style = getComputedStyle(el);
    if (parseAlpha(style.backgroundColor) !== 0 || style.backgroundImage !== 'none') failures.push('segment-background-polluted:' + segment.domId);
    if (style.boxShadow !== 'none') failures.push('segment-shadow-polluted:' + segment.domId);
    if (style.borderRadius.split(/[\/ ]+/).some((part) => Number.parseFloat(part) !== 0 && part !== '')) failures.push('segment-radius-polluted:' + segment.domId);
    for (const side of ['Top', 'Right', 'Bottom', 'Left']) {
      if ((Number.parseFloat(style['border' + side + 'Width']) || 0) !== 0 && style['border' + side + 'Style'] !== 'none') failures.push('segment-border-polluted:' + segment.domId);
    }
    for (const side of ['Top', 'Right', 'Bottom', 'Left']) {
      if ((Number.parseFloat(style['padding' + side]) || 0) !== 0) failures.push('segment-padding-polluted:' + segment.domId);
    }
    if (!(Number.parseFloat(style.opacity) > 0)) failures.push('segment-opacity-zero:' + segment.domId);
    const segmentImages = [...el.querySelectorAll('img')].filter((image) => !image.closest('noscript'));
    const expectedPaths = new Set(segment.assets.map((asset) => asset.path));
    if (expectedPaths.size) {
      for (const image of segmentImages) {
        const source = image.currentSrc || image.src || image.getAttribute('src');
        if (![...expectedPaths].some((path) => pathMatches(source, path))) failures.push('segment-wrong-image:' + segment.domId);
      }
    }
    for (const asset of segment.assets) {
      const host = asset.self ? el : document.getElementById(asset.domId);
      if (!host) { failures.push('asset-host-missing:' + asset.domId); continue; }
      if (!panelEl.contains(host) || !el.contains(host)) failures.push('asset-outside-segment:' + asset.domId);
      const candidates = [...(host.matches?.('img') ? [host] : host.querySelectorAll('img'))].filter((image) => !image.closest('noscript'));
      if (!candidates.length) { failures.push('asset-image-missing:' + asset.domId); continue; }
      if (candidates.some((image) => image.hasAttribute('data-src'))) failures.push('asset-data-src:' + asset.domId);
      const matched = candidates.filter((image) => pathMatches(image.currentSrc || image.src || image.getAttribute('src'), asset.path));
      if (!matched.length) {
        failures.push('asset-wrong-src:' + asset.domId + ':' + asset.path);
        continue;
      }
      for (const image of matched) {
        if (!visibleMeaningful(image)) failures.push('asset-not-visible:' + asset.domId);
        if (image.hasAttribute('data-src')) failures.push('asset-data-src:' + asset.domId);
        const fact = await decoded(image);
        if (!fact.ok) failures.push('asset-decode:' + asset.domId + ':' + fact.reason);
      }
    }
    for (const shape of segment.shapes) {
      const host = document.getElementById(shape.domId);
      if (!host) { failures.push('shape-missing:' + shape.domId); continue; }
      if (!panelEl.contains(host) || !el.contains(host)) failures.push('shape-outside-segment:' + shape.domId);
      if (!visibleMeaningful(host)) failures.push('shape-host-hidden:' + shape.domId);
      const svg = host.matches?.('svg') ? host : host.querySelector('svg.art,svg.vector-art,svg.rect-art');
      if (!svg) { failures.push('shape-svg-missing:' + shape.domId); continue; }
      if (!visibleMeaningful(svg)) failures.push('shape-svg-hidden:' + shape.domId);
      const primitives = [...svg.querySelectorAll('path,rect,line,polygon,polyline')]
        .filter((node) => !node.closest('clipPath') && !node.closest('defs'));
      if (!primitives.length || !primitives.some(painted)) failures.push('shape-unpainted:' + shape.domId);
    }
  }
  return {
    ok: failures.length === 0,
    failures: [...new Set(failures)],
    activeIndex,
    panelId: current.domId,
    pressed: pressed.map((node) => Number(node.dataset.carouselPage)),
    indices,
    visibleSegments: panelSegments.map((node) => node.id),
  };
}

export async function inspectIndicatorState(page, owner, expected, options = {}) {
  const panelIndex = options.panelIndex ?? null;
  return await page.evaluate(inspectInPage, { owner, expected, panelIndex });
}

async function clickSegment(page, owner, index) {
  const hit = await page.evaluate(({ owner, index }) => {
    const visible = (node) => {
      const rect = node.getBoundingClientRect();
      return Boolean(node.checkVisibility({ visibilityProperty: true }) && !node.closest('[hidden],[inert]')
        && rect.width > 0 && rect.height > 0);
    };
    const ownerEl = document.getElementById(owner);
    const device = ownerEl?.closest('[data-device]') ?? document;
    const nodes = [...device.querySelectorAll('button[data-carousel-segment][data-carousel-page="' + index
      + '"][data-carousel-target="' + CSS.escape(owner) + '"]:not([data-carousel-segment-static])')].filter(visible);
    if (nodes.length !== 1) return { ok: false, reason: 'candidate-count:' + nodes.length };
    const node = nodes[0];
    const rect = node.getBoundingClientRect();
    const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
    const target = document.elementFromPoint(x, y);
    return { ok: Boolean(rect.width > 0 && rect.height > 0 && target && node.contains(target)), x, y, id: node.id };
  }, { owner, index });
  if (!hit.ok) return hit;
  await page.mouse.click(hit.x, hit.y);
  await page.waitForFunction(() => !document.querySelector('[data-moving-track]'), undefined, { timeout: 3000 }).catch(() => {});
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  return hit;
}

export async function auditExpectedIndicators(page, owner, expected) {
  const results = new Map();
  const ensure = (id) => {
    if (!results.has(id)) results.set(id, { id, steps: [] });
    return results.get(id);
  };
  for (const panel of expected.panels) for (const segment of panel.segments) ensure(segment.domId);
  const record = (action, state, extra = {}) => {
    const panel = state.activeIndex >= 0 ? expected.panels[state.activeIndex] : null;
    const targets = panel?.segments?.length ? panel.segments : [...expected.panels.flatMap((entry) => entry.segments)];
    const step = { action, ...extra, activeIndex: state.activeIndex, panelId: state.panelId ?? null,
      failures: state.failures ?? [], pressed: state.pressed, indices: state.indices, ok: Boolean(extra.ok ?? state.ok) };
    if (!targets.length) {
      ensure(owner).steps.push(step);
      return;
    }
    for (const segment of targets) ensure(segment.domId).steps.push(step);
  };
  const initial = await inspectIndicatorState(page, owner, expected);
  record('initial', initial, { ok: initial.ok });
  const initialIndex = initial.activeIndex >= 0 ? initial.activeIndex : 0;
  for (let targetIndex = 0; targetIndex < expected.pages; targetIndex++) {
    const hit = await clickSegment(page, owner, targetIndex);
    const after = await inspectIndicatorState(page, owner, expected, { panelIndex: targetIndex });
    record('click', after, { targetIndex, hit, ok: Boolean(hit.ok && after.ok),
      failures: [...(hit.ok ? [] : ['hit:' + (hit.reason ?? 'failed')]), ...(after.failures ?? [])] });
    if (targetIndex !== initialIndex) {
      const back = await clickSegment(page, owner, initialIndex);
      const restored = await inspectIndicatorState(page, owner, expected, { panelIndex: initialIndex });
      record('restore', restored, { targetIndex, restoreIndex: initialIndex, hit: back,
        ok: Boolean(back.ok && restored.ok),
        failures: [...(back.ok ? [] : ['hit:' + (back.reason ?? 'failed')]), ...(restored.failures ?? [])] });
    }
  }
  const rows = [...results.values()];
  for (const row of rows) {
    if (!row.steps.length) row.steps.push({ action: 'unreached', ok: false, failures: ['expected-panel-unreached'] });
  }
  return rows.map((row) => ({ id: row.id, steps: row.steps, ok: row.steps.length > 0 && row.steps.every((step) => step.ok === true) }));
}
