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
          .map((row) => ({ domId: row.domId, nodeId: row.nodeId, expectedSvg: row.shapeSvg ?? null }));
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
  const round = (value, digits = 3) => {
    const number = Number(value);
    if (!Number.isFinite(number)) return value;
    const factor = 10 ** digits;
    const rounded = Math.round(number * factor) / factor;
    return Object.is(rounded, -0) ? 0 : rounded;
  };
  const parseTransformMatrix = (value) => {
    let matrix = [1, 0, 0, 1, 0, 0];
    const multiply = (left, right) => [
      left[0] * right[0] + left[2] * right[1], left[1] * right[0] + left[3] * right[1],
      left[0] * right[2] + left[2] * right[3], left[1] * right[2] + left[3] * right[3],
      left[0] * right[4] + left[2] * right[5] + left[4], left[1] * right[4] + left[3] * right[5] + left[5],
    ];
    const text = String(value ?? '').trim();
    if (!text || text === 'none') return matrix;
    const pattern = /([a-zA-Z]+)\s*\(([^)]*)\)/g;
    let match;
    while ((match = pattern.exec(text))) {
      const name = match[1].toLowerCase();
      const args = match[2].split(/[\s,]+/).filter(Boolean).map(Number);
      let next = [1, 0, 0, 1, 0, 0];
      if (name === 'matrix' && args.length === 6) next = args;
      else if (name === 'translate') next = [1, 0, 0, 1, args[0] || 0, args[1] || 0];
      else if (name === 'scale') next = [args[0] ?? 1, 0, 0, args[1] ?? args[0] ?? 1, 0, 0];
      else if (name === 'rotate') {
        const angle = (args[0] || 0) * Math.PI / 180;
        const cos = Math.cos(angle), sin = Math.sin(angle);
        next = [cos, sin, -sin, cos, 0, 0];
        if (args.length > 2) {
          next = multiply(multiply([1, 0, 0, 1, args[1], args[2]], next), [1, 0, 0, 1, -args[1], -args[2]]);
        }
      } else if (name === 'skewx') next = [1, 0, Math.tan((args[0] || 0) * Math.PI / 180), 1, 0, 0];
      else if (name === 'skewy') next = [1, Math.tan((args[0] || 0) * Math.PI / 180), 0, 1, 0, 0];
      matrix = multiply(matrix, next);
    }
    return matrix.map((item) => round(item, 4));
  };
  const colorProbe = document.createElement('span');
  const normalizeColor = (value) => {
    const text = String(value ?? '').trim();
    if (!text) return '';
    if (text === 'none' || text === 'transparent') return text;
    if (/^url\(/i.test(text)) return text;
    colorProbe.style.color = '';
    colorProbe.style.color = text;
    return colorProbe.style.color || text;
  };
  const pathMatches = (actual, expectedPath) => {
    if (!actual) return false;
    try {
      const pathname = decodeURIComponent(new URL(actual, location.href).pathname).replace(/^\/+/, '');
      const wanted = String(expectedPath).replace(/^\/+/, '');
      return pathname === wanted;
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
  const painted = (node, computed = getComputedStyle(node)) => {
    const alphaZero = (value) => !value || value === 'none' || value === 'transparent'
      || /rgba?\([^)]*,\s*0(?:\.0+)?\s*\)/.test(value);
    const fill = computed.fill;
    const stroke = computed.stroke;
    const width = Number.parseFloat(computed.strokeWidth) || 0;
    return (!alphaZero(fill)) || (!alphaZero(stroke) && width > 0);
  };
  const findSvgById = (root, id) => {
    if (!id || !root) return null;
    if (root.getAttribute?.('id') === id) return root;
    return [...root.querySelectorAll('*')].find((node) => node.getAttribute?.('id') === id) ?? null;
  };
  const gradientCanonical = (root, id) => {
    const node = findSvgById(root, id);
    if (!node || !/^(lineargradient|radialgradient)$/i.test(node.tagName)) return null;
    const attrs = {};
    for (const attr of node.attributes ?? []) {
      if (attr.name === 'id') continue;
      if (attr.name === 'gradientTransform') attrs[attr.name] = parseTransformMatrix(attr.value);
      else if (['x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'fx', 'fy'].includes(attr.name) && !Number.isNaN(Number.parseFloat(attr.value))) {
        attrs[attr.name] = round(Number.parseFloat(attr.value));
      } else attrs[attr.name] = String(attr.value).trim();
    }
    const stops = [...node.querySelectorAll('stop')].map((stop) => {
      const item = {};
      for (const attr of stop.attributes ?? []) {
        if (attr.name === 'offset' && !Number.isNaN(Number.parseFloat(attr.value))) item.offset = round(Number.parseFloat(attr.value), 4);
        else if (attr.name === 'stop-color') item.color = normalizeColor(attr.value);
        else if (attr.name === 'stop-opacity' && !Number.isNaN(Number.parseFloat(attr.value))) item.opacity = round(Number.parseFloat(attr.value), 4);
        else item[attr.name] = String(attr.value).trim();
      }
      return item;
    });
    return { tag: node.tagName.toLowerCase(), attrs, stops };
  };
  const paintCanonical = (root, raw) => {
    const text = String(raw ?? 'none').trim();
    const ref = /^url\(\s*["']?#([^"')]+)["']?\s*\)$/i.exec(text);
    if (ref) return { gradient: gradientCanonical(root, ref[1]) };
    return { color: normalizeColor(text || 'none') };
  };
  const actualPaint = (node, root, computed, property, attrName, fallback) => {
    let value = computed[property];
    if (!value || value === '') value = node.getAttribute(attrName) ?? fallback;
    return paintCanonical(root, value);
  };
  const attrNumber = (node, name, fallback = 0) => {
    const raw = node.getAttribute(name);
    if (raw == null || raw === '') return fallback;
    const number = Number.parseFloat(raw);
    return Number.isFinite(number) ? round(number, 4) : String(raw);
  };
  const geometryCanonical = (node) => {
    const tag = node.tagName.toLowerCase();
    if (tag === 'rect') return { x: attrNumber(node, 'x'), y: attrNumber(node, 'y'), width: attrNumber(node, 'width'), height: attrNumber(node, 'height'), rx: attrNumber(node, 'rx'), ry: attrNumber(node, 'ry') };
    if (tag === 'path') return { d: String(node.getAttribute('d') ?? '').replace(/\s+/g, ' ').trim(), fillRule: node.getAttribute('fill-rule') ?? null };
    if (tag === 'line') return { x1: attrNumber(node, 'x1'), y1: attrNumber(node, 'y1'), x2: attrNumber(node, 'x2'), y2: attrNumber(node, 'y2') };
    if (tag === 'polygon' || tag === 'polyline') return { points: String(node.getAttribute('points') ?? '').replace(/\s+/g, ' ').trim() };
    return {};
  };
  const clipCanonical = (root, raw) => {
    const text = String(raw ?? '').trim();
    const ref = /^url\(\s*["']?#([^"')]+)["']?\s*\)$/i.exec(text);
    if (!ref) return null;
    const node = findSvgById(root, ref[1]);
    if (!node || node.tagName.toLowerCase() !== 'clippath') return { missing: true };
    const children = [...node.children].map((child) => {
      const tag = child.tagName.toLowerCase();
      if (!['rect', 'path', 'line', 'polygon', 'polyline'].includes(tag)) return null;
      return { tag, geometry: geometryCanonical(child) };
    }).filter(Boolean);
    return { tag: 'clipPath', units: node.getAttribute('clipPathUnits') ?? 'userSpaceOnUse', children };
  };
  const expectedSvgRoot = (markup) => {
    if (typeof markup !== 'string' || !markup.trim()) return null;
    try {
      const parsed = new DOMParser().parseFromString(markup, 'image/svg+xml');
      if (parsed.querySelector('parsererror')) return null;
      const root = parsed.documentElement;
      return root && root.tagName.toLowerCase() === 'svg' ? root : null;
    } catch { return null; }
  };
  const drawCanonical = (node, root, isActual) => {
    const tag = node.tagName.toLowerCase();
    if (tag === 'defs' || tag === 'clippath') return null;
    const computed = isActual ? getComputedStyle(node) : null;
    const transform = isActual
      ? parseTransformMatrix(computed.transform)
      : parseTransformMatrix(node.getAttribute('transform'));
    if (tag === 'g') {
      const children = [...node.children].map((child) => drawCanonical(child, root, isActual)).filter(Boolean);
      const opacity = isActual ? round(Number.parseFloat(computed.opacity) || 1, 4) : round(Number.parseFloat(node.getAttribute('opacity') ?? '1') || 1, 4);
      return { tag: 'g', transform, opacity, children };
    }
    if (!['path', 'rect', 'line', 'polygon', 'polyline'].includes(tag)) return null;
    const fill = isActual
      ? actualPaint(node, root, computed, 'fill', 'fill', 'black')
      : paintCanonical(root, node.getAttribute('fill') ?? 'black');
    const stroke = isActual
      ? actualPaint(node, root, computed, 'stroke', 'stroke', 'none')
      : paintCanonical(root, node.getAttribute('stroke') ?? 'none');
    const fillOpacity = isActual ? round(Number.parseFloat(computed.fillOpacity) || 1, 4) : round(Number.parseFloat(node.getAttribute('fill-opacity') ?? '1') || 1, 4);
    const strokeOpacity = isActual ? round(Number.parseFloat(computed.strokeOpacity) || 1, 4) : round(Number.parseFloat(node.getAttribute('stroke-opacity') ?? '1') || 1, 4);
    const strokeWidth = isActual ? round(Number.parseFloat(computed.strokeWidth) || 0, 4) : round(Number.parseFloat(node.getAttribute('stroke-width') ?? '1') || 0, 4);
    const opacity = isActual ? round(Number.parseFloat(computed.opacity) || 1, 4) : round(Number.parseFloat(node.getAttribute('opacity') ?? '1') || 1, 4);
    const clipRaw = isActual ? (computed.clipPath && computed.clipPath !== 'none' ? computed.clipPath : node.getAttribute('clip-path')) : node.getAttribute('clip-path');
    return { tag, geometry: geometryCanonical(node), transform, fill, fillOpacity, stroke, strokeOpacity, strokeWidth, opacity,
      clip: clipCanonical(root, clipRaw) };
  };
  const canonicalPaintVisible = (paint, opacity) => {
    if (!(opacity > 0)) return false;
    if (!paint) return false;
    if (paint.gradient) return true;
    const color = paint.color;
    if (!color || color === 'none' || color === 'transparent') return false;
    if (/rgba?\([^)]*,\s*0(?:\.0+)?\s*\)/.test(color)) return false;
    return true;
  };
  const canonicalHasPaint = (node) => {
    if (!node) return false;
    if (node.tag === 'g') return node.opacity > 0 && (node.children ?? []).some(canonicalHasPaint);
    if (!(node.opacity > 0)) return false;
    return (canonicalPaintVisible(node.fill, node.fillOpacity) || canonicalPaintVisible(node.stroke, node.strokeOpacity) && node.strokeWidth > 0);
  };
  const compareViewBox = (left, right) => {
    const parse = (value) => String(value ?? '').trim().split(/[\s,]+/).filter(Boolean).map(Number).map((item) => round(item, 4));
    const a = parse(left), b = parse(right);
    return a.length === b.length && a.every((item, index) => item === b[index]);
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
    if (segmentImages.length !== segment.assets.length) {
      failures.push('segment-image-count:' + segment.domId + ':' + segmentImages.length + '/' + segment.assets.length);
    }
    for (const image of segmentImages) {
      const source = image.currentSrc || image.src || image.getAttribute('src');
      if (![...expectedPaths].some((path) => pathMatches(source, path))) failures.push('segment-wrong-image:' + segment.domId);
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
      for (const image of segmentImages) {
        if (!pathMatches(image.currentSrc || image.src || image.getAttribute('src'), asset.path)) continue;
        if (!host.contains(image) && image !== host) failures.push('asset-wrong-host:' + asset.domId);
      }
    }
    const expectedShapeIds = new Set(segment.shapes.map((shape) => shape.domId));
    const actualShapeHosts = [...el.querySelectorAll('[data-vector-node]')].filter((node) => node.tagName === 'SPAN' && node.classList.contains('module'));
    if (actualShapeHosts.length !== segment.shapes.length) {
      failures.push('shape-host-count:' + segment.domId + ':' + actualShapeHosts.length + '/' + segment.shapes.length);
    }
    for (const host of actualShapeHosts) {
      if (!expectedShapeIds.has(host.id)) failures.push('shape-host-unexpected:' + segment.domId + ':' + host.id);
    }
    for (const shape of segment.shapes) {
      const host = document.getElementById(shape.domId);
      if (!host) { failures.push('shape-missing:' + shape.domId); continue; }
      if (!panelEl.contains(host) || !el.contains(host)) failures.push('shape-outside-segment:' + shape.domId);
      if (!visibleMeaningful(host)) failures.push('shape-host-hidden:' + shape.domId);
      const svg = host.matches?.('svg') ? host : host.querySelector('svg.art,svg.vector-art,svg.rect-art');
      if (!svg) { failures.push('shape-svg-missing:' + shape.domId); continue; }
      if (!visibleMeaningful(svg)) failures.push('shape-svg-hidden:' + shape.domId);
      const expectedRoot = expectedSvgRoot(shape.expectedSvg);
      if (!expectedRoot) { failures.push('shape-evidence-missing:' + shape.domId); continue; }
      if (!compareViewBox(expectedRoot.getAttribute('viewBox'), svg.getAttribute('viewBox'))) {
        failures.push('shape-viewbox-mismatch:' + shape.domId);
      }
      const expectedDrawing = [...expectedRoot.children].map((child) => drawCanonical(child, expectedRoot, false)).filter(Boolean);
      const actualDrawing = [...svg.children].map((child) => drawCanonical(child, svg, true)).filter(Boolean);
      if (JSON.stringify(expectedDrawing) !== JSON.stringify(actualDrawing)) {
        failures.push('shape-drawing-mismatch:' + shape.domId);
      }
      const expectedPainted = expectedDrawing.some(canonicalHasPaint);
      const actualPainted = actualDrawing.some(canonicalHasPaint);
      if (expectedPainted && !actualPainted) failures.push('shape-unpainted:' + shape.domId);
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
