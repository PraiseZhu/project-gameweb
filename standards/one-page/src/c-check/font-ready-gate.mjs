// Wave 2-C SC-C3：字体就绪零系统回退门禁。
// 等待 document.fonts.ready（带超时），校验相关 @font-face 均已 loaded，
// 再通过 CDP CSS.getPlatformFontsForNode 逐节点确认真实平台字体为自定义字体、
// 字形数 > 0 且命中声明字族；任一节点发生系统字体回退即判失败。

function normalizeFamily(value) {
  return String(value ?? '').replace(/["']/g, '').trim().toLowerCase();
}

export async function verifyFontsReadyZeroFallback(page, {
  selectors = [],
  requiredFamilies = [],
  timeoutMs = 10000,
} = {}) {
  const violations = [];
  const results = [];
  const timeout = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0 ? Number(timeoutMs) : 10000;
  let timer;
  try {
    await Promise.race([
      page.evaluate(() => document.fonts.ready.then(() => true)),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('字体就绪等待超时')), timeout);
      }),
    ]);
  } catch (error) {
    if (timer) clearTimeout(timer);
    violations.push({ type: 'timeout', message: String(error?.message ?? error) });
    return { ok: false, ready: false, results, violations };
  }
  if (timer) clearTimeout(timer);

  let resolvedSelectors = Array.isArray(selectors) ? selectors.filter((item) => typeof item === 'string' && item) : [];
  if (!resolvedSelectors.length) {
    resolvedSelectors = await page.evaluate(() => {
      for (const old of document.querySelectorAll('[data-onepage-font-gate]')) old.removeAttribute('data-onepage-font-gate');
      const out = [];
      let index = 0;
      for (const el of document.querySelectorAll('body *')) {
        const hasDirectText = [...el.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.data.trim());
        if (!hasDirectText) continue;
        const rect = el.getBoundingClientRect();
        if (!el.getClientRects().length || rect.width <= 0 || rect.height <= 0) continue;
        const attr = 'fg-' + index;
        index += 1;
        el.setAttribute('data-onepage-font-gate', attr);
        out.push('[data-onepage-font-gate="' + attr + '"]');
      }
      return out;
    });
  }

  const faceStatus = await page.evaluate(({ selectors, requiredFamilies }) => {
    const specs = [];
    for (const family of requiredFamilies) {
      const clean = String(family ?? '').replace(/["']/g, '').trim().toLowerCase();
      if (clean) specs.push({ family: clean, weight: null, style: null, primary: false });
    }
    const missingSelectors = [];
    const selectorSpecs = [];
    for (const selector of selectors) {
      const el = document.querySelector(selector);
      if (!el) { missingSelectors.push(selector); continue; }
      const style = getComputedStyle(el);
      const weight = Number.parseFloat(style.fontWeight);
      const fontStyle = style.fontStyle || 'normal';
      const tokens = String(style.fontFamily || '').split(',')
        .map((token) => token.replace(/["']/g, '').trim().toLowerCase())
        .filter(Boolean);
      selectorSpecs.push({ selector, primaryFamily: tokens[0] ?? null, weight: Number.isFinite(weight) ? weight : null, style: fontStyle });
      for (const family of tokens) {
        specs.push({ family, weight: Number.isFinite(weight) ? weight : null, style: fontStyle, primary: false });
      }
    }
    const weightMatches = (descriptor, weight) => {
      if (weight == null) return true;
      if (!descriptor) return true;
      const parts = String(descriptor).trim().split(/\s+/).map(Number).filter(Number.isFinite);
      if (!parts.length) return true;
      const min = Math.min(...parts);
      const max = Math.max(...parts);
      return weight >= min - 0.01 && weight <= max + 0.01;
    };
    const faceMatchesSpec = (face, spec) => {
      const family = String(face.family ?? '').replace(/["']/g, '').trim().toLowerCase();
      const style = String(face.style || 'normal');
      return spec.family === family
        && weightMatches(face.weight, spec.weight)
        && (!spec.style || spec.style === style);
    };
    const relevantFaces = [...document.fonts].filter((face) => specs.some((spec) => faceMatchesSpec(face, spec)));
    const faces = relevantFaces.map((face) => ({ family: face.family, status: face.status, weight: face.weight, style: face.style }));
    const errorFaces = faces.filter((face) => face.status === 'error');
    const mainMissing = [];
    for (const info of selectorSpecs) {
      if (!info.primaryFamily) continue;
      const declared = [...document.fonts].filter((face) => {
        const family = String(face.family ?? '').replace(/["']/g, '').trim().toLowerCase();
        return family === info.primaryFamily
          && weightMatches(face.weight, info.weight)
          && String(face.style || 'normal') === info.style;
      });
      if (!declared.length) continue;
      if (!declared.some((face) => face.status === 'loaded')) {
        mainMissing.push({ selector: info.selector, family: info.primaryFamily,
          statuses: declared.map((face) => face.status) });
      }
    }
    return { faces, errorFaces, mainMissing, missingSelectors };
  }, { selectors: resolvedSelectors, requiredFamilies });

  for (const selector of faceStatus.missingSelectors) {
    violations.push({ type: 'selector-missing', selector, message: '字体门禁找不到节点：' + selector });
  }
  for (const face of faceStatus.errorFaces) {
    violations.push({
      type: 'font-face-error',
      family: face.family,
      status: face.status,
      message: '字体加载失败：' + face.family + ' (' + face.status + ')',
    });
  }
  for (const info of faceStatus.mainMissing) {
    violations.push({
      type: 'main-family-not-loaded',
      selector: info.selector,
      family: info.family,
      statuses: info.statuses,
      message: '节点主字族未就绪：' + info.selector + ' → ' + info.family + ' (' + info.statuses.join(',') + ')',
    });
  }
  const required = new Set(requiredFamilies.map(normalizeFamily).filter(Boolean));
  const loadedFaceFamilies = new Set(faceStatus.faces
    .filter((face) => face.status === 'loaded')
    .map((face) => normalizeFamily(face.family)));
  // 若 requiredFamilies 给出的是 @font-face 声明别名，document.fonts 已能证明该族加载；
  // 否则按 CDP 平台字体的真实 familyName 逐节点核对。
  const requiredSatisfiedByFaceAlias = [...required].some((family) => loadedFaceFamilies.has(family));
  const session = await page.context().newCDPSession(page);
  try {
    await session.send('DOM.enable');
    await session.send('CSS.enable');
    const { root } = await session.send('DOM.getDocument');
    for (const selector of resolvedSelectors) {
      if (faceStatus.missingSelectors.includes(selector)) continue;
      const { nodeId } = await session.send('DOM.querySelector', { nodeId: root.nodeId, selector });
      if (!nodeId) {
        violations.push({ type: 'selector-missing', selector, message: '字体门禁找不到节点：' + selector });
        continue;
      }
      let { fonts } = await session.send('CSS.getPlatformFontsForNode', { nodeId });
      // atomic-flow / atomic-token 包裹文本：合并宿主与全部 atomic 子 span 的 CDP 字体结果。
      const { nodeIds: atomicNodeIds } = await session.send('DOM.querySelectorAll', {
        nodeId, selector: '[data-atomic-flow], [data-atomic-token]',
      });
      if (Array.isArray(atomicNodeIds) && atomicNodeIds.length) {
        const mergedFonts = [];
        const seenFonts = new Set();
        const collect = (items) => {
          for (const item of items ?? []) {
            const key = JSON.stringify(item);
            if (seenFonts.has(key)) continue;
            seenFonts.add(key);
            mergedFonts.push(item);
          }
        };
        collect(fonts);
        for (const atomicNodeId of atomicNodeIds) {
          if (atomicNodeId === nodeId) continue;
          const nested = await session.send('CSS.getPlatformFontsForNode', { nodeId: atomicNodeId });
          collect(nested?.fonts);
        }
        fonts = mergedFonts;
      }
      const entry = { selector, fonts: fonts ?? [] };
      results.push(entry);
      if (!Array.isArray(fonts) || !fonts.length) {
        violations.push({ type: 'no-platform-font', selector, message: '节点未报告任何平台字体：' + selector });
        continue;
      }
      // 严格 100% 零系统回退：每个平台字体都必须是自定义字体且有字形。
      for (const font of fonts) {
        const familyName = String(font.familyName ?? font.family ?? '');
        if (font.isCustomFont !== true) {
          violations.push({
            type: 'system-font-fallback',
            selector,
            familyName,
            message: '发生系统字体回退：' + selector + ' → ' + (familyName || 'unknown'),
          });
        }
        if (!(Number(font.glyphCount) > 0)) {
          violations.push({
            type: 'zero-glyph',
            selector,
            familyName,
            message: '平台字体没有字形：' + selector + ' → ' + (familyName || 'unknown'),
          });
        }
        if (required.size && !requiredSatisfiedByFaceAlias && !required.has(normalizeFamily(familyName))) {
          violations.push({
            type: 'required-family-mismatch',
            selector,
            familyName,
            message: '平台字体未命中声明字族：' + selector + ' → ' + (familyName || 'unknown'),
          });
        }
      }
    }
  } finally {
    await session.detach();
  }

  return { ok: violations.length === 0, ready: true, results, violations };
}

export function assertFontsReadyZeroFallback(reportOrPage, options) {
  if (typeof reportOrPage?.evaluate === 'function') {
    return verifyFontsReadyZeroFallback(reportOrPage, options).then((report) => assertFontsReadyZeroFallback(report));
  }
  const report = reportOrPage;
  if (!report?.ok) {
    const detail = (report?.violations ?? []).map((item) => '[' + item.type + '] ' + item.message).join('；');
    throw new Error('字体就绪零回退门禁未通过：' + (detail || '未知违规'));
  }
  return report;
}
