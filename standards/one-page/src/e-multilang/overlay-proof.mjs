// issue #251 后续批：外语分流弹窗像素核验的 E 段消费。
// C3 在基础语言页只做结构核验（开层/懒加载/几何）并移交 deferred 义务；E 制作外语页后，
// 外语文字具备真实字体与文案语境，这里在同一锁定口径下补齐像素核验：
// 静态服务外语页（?qa=1 审计入口）→ openOverlay 真实开层 → 懒加载等齐 → 几何核验 →
// compositeOverlayReference 合成期望图（底层实测量乘 0.4 / 全屏实底）→ liveTextProof
// 墨迹遮罩（字体已加载，走正常路径，绝不走 font-deferred）→ compareOnePage 逐像素比对
//（阈值/参数与 C3 capture 同口径）。任何一步不达标即该条 fail，由 runEBuild 收口 throw。

import { createHash } from 'node:crypto';
import { createSafeStaticServer } from '../../../stop1-figma-pixel/tool/src/safe-server.mjs';
import { compareOnePage } from '../../../stop1-figma-pixel/tool/src/one-page-pixel.mjs';
import { sha256Hex } from '../canonical.mjs';
import { byteDigest } from '../handoff-check.mjs';
import { collectModalAcceptancePlan, compositeOverlayReference, isBlackScrimColor, judgeModalAcceptance, MODAL_ACCEPTANCE_RULE, overlayPlacement, reachableModalIds, sameColor } from '../c-check/overlay-reference.mjs';
import { liveTextProof, probeModalEntry } from '../c-check/browser-audit.mjs';
import { need } from './e-check.mjs';
import { sameVariationAxes } from '../font-instance.mjs';

export const OVERLAY_PROOF_RULE = 'onepage-e-overlay-proof/v1';

// E 外语页 trace 投影：翻译后文字/目标字体身份/目标轴必须替换基础语预期；基础语多轴到
// 静态/仅 wght 目标时去掉基础语 fontInstance（不拿基础语 PS/轴/字形宽度当译文预期），
// 目标多轴则写回目标身份与预期轴（含已声明资源覆盖），且标记 projectedTranslation 让
// liveTextProof 走按预期轴独立排版的对照样本而非基础语源 renderBox。
export function projectLocaleMeta(meta, locale, lang = null) {
  const nodes = meta?.nodes ?? [];
  const hasText = nodes.some((trace) => trace.text?.trim() || trace.fontInstance);
  if (!locale || !Array.isArray(locale.rows)) {
    if (hasText) throw new Error('外语弹层缺目标 locale 投影，禁止退回基础语：' + (meta?.baseLanguage ?? '?'));
    return meta;
  }
  if (typeof locale.lang !== 'string' || !locale.lang) throw new Error('外语目标 locale 缺语言归属');
  if (lang && locale.lang !== lang) throw new Error('外语目标 locale 语言串用：' + locale.lang + ' != ' + lang);
  const rows = new Map();
  for (const row of locale.rows) {
    if (typeof row?.id !== 'string' || !row.id) throw new Error('外语制作行缺锚点 id');
    if (rows.has(row.id)) throw new Error('重复制作锚点：' + row.id);
    if (row.lang !== locale.lang) throw new Error('外语制作行语言归属不符：' + row.id + ' / ' + row.lang + ' != ' + locale.lang);
    if (typeof row.end !== 'string' || !row.end) throw new Error('外语制作行缺 end 归属：' + row.id);
    rows.set(row.id, row);
  }
  const validateResourceEvidence = (resource, domId, multiAxis) => {
    const prefix = multiAxis ? '外语目标多轴缺预期轴或资源覆盖证据：' : '外语目标资源证据不完整：';
    if (!resource || typeof resource.alias !== 'string' || !resource.alias
      || typeof resource.family !== 'string' || !resource.family
      || typeof resource.postscript !== 'string' || !resource.postscript
      || !Array.isArray(resource.postscriptAliases) || !resource.postscriptAliases.length
      || !resource.postscriptAliases.every((item) => typeof item === 'string' && item.trim())
      || !Array.isArray(resource.coveredChars)
      || !['static', 'wght-only', 'multi-axis'].includes(resource.identityMode)) {
      throw new Error(prefix + domId);
    }
    if (resource.familyAliases !== undefined
      && (!Array.isArray(resource.familyAliases) || !resource.familyAliases.length
        || !resource.familyAliases.every((item) => typeof item === 'string' && item.trim()))) {
      throw new Error(prefix + domId);
    }
    if (resource.identityMode === 'multi-axis') {
      if (!resource.expectedAxes || !Object.keys(resource.expectedAxes).length) {
        throw new Error('外语目标多轴资源缺预期轴证据：' + domId);
      }
    } else if (resource.expectedAxes) {
      throw new Error('静态/仅 wght 资源不得携带多轴预期：' + domId);
    }
  };
  return {
    ...meta,
    localeProjection: true,
    nodes: nodes.map((trace) => {
      const row = rows.get(trace.domId);
      if (!row) {
        if (trace.text?.trim() || trace.fontInstance) throw new Error('外语投影缺对应可见翻译行：' + String(trace.domId));
        return trace;
      }
      if (row.lang !== locale.lang) throw new Error('外语制作行语言归属不符：' + row.id);
      if (typeof row.end !== 'string' || !row.end || (trace.end && row.end !== trace.end)) {
        throw new Error('外语制作行 end 归属不符：' + trace.domId + ' / ' + row.end + ' != ' + trace.end);
      }
      if (row.hidden) return trace;
      const next = { ...trace, text: row.text, untranslated: row.untranslated === true };
      // 缺译占位行：清除基础语 fontInstance、投影占位文本，不要求 targetFont；沿用
      // 真实 data-untranslated + trace.untranslated 双条件走 deferredUntranslated 元素盒。
      if (row.untranslated === true) {
        delete next.fontInstance;
        return next;
      }
      const target = row.targetFont;
      if (!target?.alias || !target.identityMode) {
        throw new Error('外语目标缺已读字体身份证据：' + trace.domId);
      }
      // 从已读身份独立判别：只有身份明确为静态/仅 wght 才允许清基础轴；应含多轴时
      // 缺 targetFont 预期轴/资源覆盖等任何证据都不得退成静态放过。
      const multiAxis = target.multiAxis === true || target.identityMode === 'multi-axis';
      const resources = target.resources;
      if (!Array.isArray(resources) || !resources.length) {
        throw new Error((multiAxis ? '外语目标多轴缺预期轴或资源覆盖证据：' : '外语目标静态/仅 wght 缺资源覆盖证据：') + trace.domId);
      }
      const expectedMulti = multiAxis;
      resources.forEach((resource) => validateResourceEvidence(resource, trace.domId, expectedMulti));
      const primary = resources[0];
      if (multiAxis) {
        if (!target.styleApplied || !target.expectedAxes || !Object.keys(target.expectedAxes).length) {
          throw new Error('外语目标多轴缺预期轴或资源覆盖证据：' + trace.domId);
        }
        if (primary.alias !== target.alias) {
          throw new Error('外语目标首资源 alias 与目标不一致：' + trace.domId);
        }
        if (primary.identityMode !== target.identityMode) {
          throw new Error('外语目标首资源 identityMode 与目标不一致：' + trace.domId);
        }
        if (!sameVariationAxes(target.expectedAxes, primary.expectedAxes)) {
          throw new Error('外语目标首资源预期轴与目标不一致：' + trace.domId);
        }
        const base = trace.fontInstance ?? {};
        next.fontInstance = {
          ...base,
          ...(row.fontGeometry ?? {}),
          expectedAxes: { ...target.expectedAxes },
          variationSettings: target.variationSettings,
          firstAlias: target.alias,
          postscript: target.postscript,
          family: target.family,
          resources,
          text: row.text,
          projectedTranslation: true,
          expectedSampleOnly: true,
          renderBox: null,
          layoutWidth: null,
          source: 'locale-target',
        };
      } else {
        if (target.identityMode !== 'static' && target.identityMode !== 'wght-only') {
          throw new Error('外语目标字体身份模式非法：' + target.identityMode);
        }
        if (target.expectedAxes) throw new Error('静态/仅 wght 目标不得携带多轴预期：' + trace.domId);
        if (resources.some((resource) => resource.identityMode === 'multi-axis')) {
          throw new Error('静态/仅 wght 目标资源栈含多轴资源证据：' + trace.domId);
        }
        if (primary.alias !== target.alias) {
          throw new Error('外语目标首资源 alias 与目标不一致：' + trace.domId);
        }
        if (primary.identityMode !== target.identityMode) {
          throw new Error('外语目标首资源 identityMode 与目标不一致：' + trace.domId);
        }
        delete next.fontInstance;
      }
      return next;
    }),
  };
}

// 与 C3 auditOverlayReference 同一 in-page 逻辑（懒加载等齐）：弹层内所有可见 img
// 必须 complete 且解码成功，绝不在未就绪的截屏上量几何/做比对。
const lazyProbe = async (id) => {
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
};

// 与 C3 同口径的 overlay-layout 几何与背景读取。
const geometryProbe = (node) => {
  const layout = node.querySelector('.overlay-layout');
  const box = layout?.getBoundingClientRect();
  return box ? { x: box.x, y: box.y, width: box.width, height: box.height,
    fullscreen: node.classList.contains('overlay-fullscreen'),
    backgroundColor: getComputedStyle(node).backgroundColor,
    viewport: { width: innerWidth, height: innerHeight } } : null;
};

// 几何容差与 C3 auditOverlayReference 完全同口径。
export function judgeOverlayGeometry(geometry, expectedW, expectedH, viewport) {
  return Math.abs(geometry.width - expectedW) <= 1 && Math.abs(geometry.height - expectedH) <= 1
    && Math.abs(geometry.x - Math.max(0, (viewport.width - expectedW) / 2)) <= 2
    && (!geometry.fullscreen ? Math.abs(geometry.y - Math.max(0, (viewport.height - expectedH) / 2)) <= 2
      : geometry.y >= -2 && geometry.y <= 2);
}

/** 外语弹窗真入口验收判定：无实际执行入口且有跳过/不可达项时不得静默 pass。 */
export function judgeOverlayEntryProof({ enforced = [], skipped = [] } = {}) {
  const failures = [...new Set(enforced.flatMap((item) => item.failures ?? []))];
  if (failures.length) return { ok: false, reason: '外语弹窗真入口验收未通过：' + failures.join(',') };
  if (!enforced.length && skipped.length) {
    const detail = skipped.map((item) => (item.openerDomId ?? '(unknown)') + ':' + item.reason).join(',');
    return { ok: false, reason: '外语弹窗真入口无实际验证入口：' + detail };
  }
  return { ok: true, reason: null };
}

// E 外语弹层不得接受 font-deferred；仅允许既有 input-placeholder 合同与和缺译行匹配的
// untranslated-placeholder。调用方不得只取 rect 忽略 deferred 类型。
export function judgeOverlayLiveTextDeferred(liveText, proofMeta, entry) {
  for (const proof of liveText ?? []) {
    if (proof?.deferred == null) continue;
    if (proof.deferred === 'input-placeholder') continue;
    if (proof.deferred === 'untranslated-placeholder') {
      const trace = (proofMeta?.nodes ?? []).find((row) => row.end === entry.end && row.domId === proof.domId
        && (row.ancestors ?? []).includes(entry.nodeId));
      if (!trace || trace.untranslated !== true) {
        throw new Error('外语弹层不合法 deferred：untranslated-placeholder 与缺译行不匹配：' + proof.domId);
      }
      continue;
    }
    throw new Error('外语弹层禁止 deferred：' + proof.deferred + ' / ' + proof.domId);
  }
  return true;
}

/**
 * 单个外语弹窗义务的像素核验。entry 是 C3 报告 deferredOverlayProofs 行附加参考图 bytes：
 * { overlayId, end, nodeId, languages, viewport, figmaReferenceSha256, reference(bytes) }。
 * 返回 { overlayId, status, detail, artifacts }：artifacts 为 reference/actual/diff 三张 PNG
 * bytes（compareOnePage 产物），status 只有 pass/fail——任何核验断点都折成 fail，由上层收口。
 */
async function proveOneOverlay({ browser, origin, lang, entry, meta, locale, write }) {
  const proofMeta = projectLocaleMeta(meta, locale, lang);
  const detail = { overlayId: entry.overlayId, end: entry.end, nodeId: entry.nodeId, languages: entry.languages,
    viewport: entry.viewport, figmaReferenceSha256: entry.figmaReferenceSha256 };
  const fail = (reason, extra = {}) => ({ overlayId: entry.overlayId, status: 'fail', detail: { ...detail, reason, ...extra }, artifacts: null });
  const context = await browser.newContext({ viewport: entry.viewport, deviceScaleFactor: 1, reducedMotion: 'reduce', serviceWorkers: 'block' });
  try {
    await context.route('**/*', (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(origin + '/' + lang + '.html?qa=1', { waitUntil: 'load' });
    await page.waitForFunction(() => document.fonts.status === 'loaded');
    // issue #294：强制开层/像素/真入口核验前，先按本语言与本端的真实配置求页面触发器传递闭包。
    // 不可达弹窗或仅属于他语种的子弹窗显式排除并记录原因，不误拦；不通过 DOM 缺失推断不可达。
    const pageConfig = await page.evaluate(() => window.OnePageConfig ?? null);
    const reachabilityConfig = { ...(pageConfig ?? {}), language: lang || pageConfig?.language };
    const hasReachabilitySource = Boolean(
      (pageConfig && typeof pageConfig.actions === 'object' && pageConfig.actions !== null)
      || (meta?.nodes ?? []).some((node) => node.action?.type === 'open-modal'),
    );
    if (hasReachabilitySource) {
      const reachable = reachableModalIds(meta, reachabilityConfig, null, entry.end);
      if (!reachable.has(entry.overlayId)) {
        const planRows = collectModalAcceptancePlan(meta, reachabilityConfig)
          .filter((row) => (row.modalId === entry.overlayId || row.nodeId === entry.nodeId) && (!row.end || row.end === entry.end));
        const exclusionReason = planRows.some((row) => row.unreachableParent)
          ? 'unreachable-parent'
          : planRows.some((row) => row.expectClosed || row.deferred)
            ? 'not-target-locale'
            : 'unreachable-modal';
        return { overlayId: entry.overlayId, status: 'excluded',
          detail: { ...detail, excluded: true, exclusionReason, reachable: false }, artifacts: null };
      }
    }
    // 嵌套链准备：按当前端与语言配置求出可达打开链。
    // 若子弹窗 DOM 真实嵌套在父弹窗内，强开前先逐层打开父链并在父层可见后截取底图（真实父层）；
    // 若子弹窗是兄弟 DOM 替换（运行时会关闭父层），底图取底层页面再强开子层。
    const reachabilityPlan = hasReachabilitySource
      ? collectModalAcceptancePlan(meta, reachabilityConfig)
        .filter((row) => (row.modalId === entry.overlayId || row.nodeId === entry.nodeId) && (!row.end || row.end === entry.end))
      : [];
    const activeOpenRow = reachabilityPlan.find((row) => !row.deferred && !row.expectClosed && !row.unreachableParent && Array.isArray(row.openChain) && row.openChain.length)
      ?? reachabilityPlan.find((row) => !row.deferred && !row.expectClosed && !row.unreachableParent)
      ?? null;
    const ancestorChain = activeOpenRow
      ? (Array.isArray(activeOpenRow.openChain) && activeOpenRow.openChain.length
        ? activeOpenRow.openChain
        : (activeOpenRow.nestedParentDomId && activeOpenRow.parentOpenerDomId
          ? [{ openerDomId: activeOpenRow.parentOpenerDomId, modalId: activeOpenRow.nestedParentDomId }]
          : []))
      : [];
    const isDomNested = activeOpenRow?.nestedParentDomId
      ? await page.evaluate(({ parentId, childId }) => {
        const parent = document.getElementById(parentId);
        const child = document.getElementById(childId);
        return Boolean(parent && child && parent.contains(child));
      }, { parentId: activeOpenRow.nestedParentDomId, childId: entry.overlayId })
      : false;
    if (isDomNested && ancestorChain.length) {
      for (const step of ancestorChain) {
        await page.evaluate((id) => window.dispatchEvent(new CustomEvent('onepage-audit-open-overlay', { detail: id })), step.modalId);
        const parentLocator = page.locator('#' + step.modalId);
        await parentLocator.waitFor({ state: 'visible', timeout: 3000 }).catch(() => {});
        if (!await parentLocator.isVisible()) return fail('嵌套父弹窗无法打开：' + step.modalId);
      }
    }
    // 开层前整视口截图：非全屏弹窗合成的唯一实测底（与 C3 同口径；真 DOM 嵌套时反映真实父层）。
    const baseScreenshot = await page.screenshot({ animations: 'allow', scale: 'css' });
    await page.evaluate((id) => window.dispatchEvent(new CustomEvent('onepage-audit-open-overlay', { detail: id })), entry.overlayId);
    const overlayLocator = page.locator('#' + entry.overlayId);
    await overlayLocator.waitFor({ state: 'visible', timeout: 3000 }).catch(() => {});
    if (!await overlayLocator.isVisible()) return fail('openOverlay 后弹层仍不可见');
    await page.waitForTimeout(200);
    const lazy = await page.evaluate(lazyProbe, entry.overlayId);
    detail.lazy = lazy;
    if (lazy.missing) return fail('弹层节点不在页面 DOM 中');
    if (lazy.pendingSrc || lazy.unfinished.length) return fail('弹窗图片懒加载未完成');
    // 整页图片沉降（2026-12-13 修复）：fullscreen 弹窗的合成参照是「设计底页 + scrim」，
    // 底页图片没加载完时 scrim 透出纯黑，与参照的暗化稿图必然全屏假红。弹窗自身图片
    // 沉降（上）只覆盖弹层内部，底页可见图片也必须 decode 完成。未完成的视为破坏。
    const pageSettle = await page.evaluate(async (overlayId) => {
      const host = document.getElementById(overlayId);
      const isVisibleBackgroundImage = (image) => {
        if (host && host.contains(image)) return false;
        if (image.closest('[hidden]')) return false;
        const screen = image.closest('[data-screen]');
        if (screen && !screen.classList.contains('is-current')
          && (screen.inert || screen.getAttribute('aria-hidden') === 'true'
            || Boolean((screen.closest('[data-device]') ?? document).querySelector('[data-screen].is-current')))) {
          return false;
        }
        if (image.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return true;
        // .is-enhanced img:not([src]) { visibility: hidden } 会把当前可见底页上漏水合的 img[data-src]
        // 自身藏成 visibility:hidden；若图片本身非 display:none/opacity:0 且宿主容器可见，仍必须拦下。
        if (image.hasAttribute('data-src') && !image.hasAttribute('src')
          && image.dataset.src?.trim()
          && image.checkVisibility({ opacityProperty: true })
          && image.parentElement?.checkVisibility({ visibilityProperty: true, opacityProperty: true })) {
          return true;
        }
        return false;
      };
      const images = [...document.querySelectorAll('img')].filter(isVisibleBackgroundImage);
      const pendingSrc = images.filter((image) => image.hasAttribute('data-src')).map((image) => image.dataset.src);
      const unfinished = [];
      await Promise.race([
        Promise.all(images.map((image) => Promise.race([
          (image.complete && image.naturalWidth > 0 ? Promise.resolve() : image.decode()).catch(() => 'decode-error')
            .then((result) => { if (result === 'decode-error' || !image.complete || !image.naturalWidth) unfinished.push(image.getAttribute('src') ?? '(no-src)'); }),
          new Promise((resolve) => setTimeout(resolve, 8000)).then(() => {
            if (!image.complete || !image.naturalWidth) unfinished.push('timeout:' + (image.getAttribute('src') ?? '(no-src)'));
          }),
        ]))),
        new Promise((resolve) => setTimeout(resolve, 10000)),
      ]);
      return { total: images.length, pendingSrc, unfinished };
    }, entry.overlayId);
    detail.pageSettle = { total: pageSettle.total, pendingSrc: pageSettle.pendingSrc.length, unfinished: pageSettle.unfinished.length, ...(pageSettle.pendingSrc.length ? { pendingSrcSample: pageSettle.pendingSrc.slice(0, 5) } : {}) };
    if (pageSettle.pendingSrc.length) return fail('底页图片未水合（data-src 仍在）');
    if (pageSettle.unfinished.length) return fail('底页图片懒加载未完成');
    await page.waitForTimeout(150);
    const geometry = await overlayLocator.evaluate(geometryProbe);
    if (!geometry) return fail('弹层缺 overlay-layout 尺寸容器');
    const expectedW = entry.viewport.width;
    const expectedH = entry.viewport.height;
    const overlayHost = meta.nodes.find((row) => row.domId === entry.overlayId && row.end === entry.end);
    const expectedFullscreen = overlayHost ? overlayHost.fullscreen === true : geometry.fullscreen;
    detail.geometry = { x: geometry.x, y: geometry.y, width: geometry.width, height: geometry.height,
      fullscreen: expectedFullscreen, domFullscreen: geometry.fullscreen, backgroundColor: geometry.backgroundColor };
    if (overlayHost && geometry.fullscreen !== expectedFullscreen) {
      return fail('弹层 fullscreen 标记与设计判定不符', { expectedFullscreen, domFullscreen: geometry.fullscreen });
    }
    if (expectedFullscreen) {
      if (!sameColor(geometry.backgroundColor, MODAL_ACCEPTANCE_RULE.fullscreenBackdrop)) {
        return fail('全屏弹窗实底背景颜色不符', { expected: MODAL_ACCEPTANCE_RULE.fullscreenBackdrop, actual: geometry.backgroundColor });
      }
    } else if (!isBlackScrimColor(geometry.backgroundColor)) {
      return fail('普通弹窗遮罩必须为 60% 黑色半透明（0.55–0.65）', { actual: geometry.backgroundColor });
    }
    detail.geometryOk = judgeOverlayGeometry({ ...geometry, fullscreen: expectedFullscreen }, expectedW, expectedH, entry.viewport);
    if (!detail.geometryOk) return fail('弹层几何与设计不符', { expected: { width: expectedW, height: expectedH } });
    const overlayScreenshot = await page.screenshot({ animations: 'allow', scale: 'css' });
    const placement = overlayPlacement({ frameWidth: expectedW, frameHeight: expectedH,
      viewport: entry.viewport, fullscreen: expectedFullscreen });
    const composite = compositeOverlayReference({ baseScreenshot: expectedFullscreen ? null : baseScreenshot,
      overlayPng: entry.reference, placement, viewport: entry.viewport, fullscreen: expectedFullscreen });
    // 外语页字体已加载，liveTextProof 走正常墨迹遮罩路径——回落即炸，绝不放宽。
    const liveText = await liveTextProof(page, context, { end: entry.end, nodeId: null, overlayNodeId: entry.nodeId, textMasks: [] }, proofMeta);
    judgeOverlayLiveTextDeferred(liveText, proofMeta, entry);
    detail.liveText = liveText.length;
    const compositeSha = createHash('sha256').update(composite).digest('hex');
    detail.compositeSha256 = compositeSha;
    detail.baseScreenshotSha256 = expectedFullscreen ? null : byteDigest(baseScreenshot);
    detail.placement = placement;
    detail.fullscreen = expectedFullscreen;
    // 绑定囊括义务身份与实测输入，遮罩证据与像素指纹均锚定同一绑定（与 C3 机器可核同型）。
    const binding = sha256Hex({ rule: OVERLAY_PROOF_RULE, lang, overlayId: entry.overlayId, end: entry.end,
      nodeId: entry.nodeId, figmaReferenceSha256: entry.figmaReferenceSha256, viewport: entry.viewport,
      compositeSha256: compositeSha, placement, fullscreen: expectedFullscreen });
    const textMasks = liveText.map((proof) => ({ rect: proof.rect,
      evidence: { binding, kind: 'live-text', result: 'pass', domId: proof.domId, digest: sha256Hex(proof) } }));
    // 弹窗后代 live 文本同为「区域自身文字」（与 C3 弹窗整帧复比同口径），不计外来遮罩面积上限。
    const ownTextDomIds = overlayHost
      ? meta.nodes.filter((row) => row.end === entry.end && row.text?.trim() && (row.ancestors ?? []).includes(overlayHost.nodeId)).map((row) => row.domId)
      : [];
    try {
      const outcome = await compareOnePage({ reference: composite, screenshot: overlayScreenshot, region: null,
        referenceSha256: compositeSha, viewport: entry.viewport, binding, ownTextDomIds, textMasks,
        write: (name, bytes) => write(entry, name, bytes) });
      detail.differingPixels = outcome.differingPixels;
      detail.effectivePixels = outcome.effectivePixels;
      detail.fingerprint = outcome.fingerprint;
      detail.screenshotSha256 = outcome.screenshotSha256;
      detail.binding = binding;
      if (errors.length) detail.pageErrors = errors;
      if (outcome.status === 'pass') {
        // 像素核验期间弹层（及真嵌套父层）处于强开态，遮盖触发器；真入口核验前清完所有层回到可点击态。
        const clearAllOverlays = async () => {
          const openIds = () => page.evaluate(() => [...document.querySelectorAll('[data-overlay]')]
            .filter((node) => !node.hidden && !node.hasAttribute('data-menu'))
            .map((node) => node.id || '(anonymous)'));
          const maxSteps = await page.evaluate(() => document.querySelectorAll('[data-overlay]').length);
          for (let step = 0; step < maxSteps; step += 1) {
            if (!(await openIds()).length) return [];
            await page.keyboard.press('Escape').catch(() => {});
            await page.waitForTimeout(30);
          }
          return openIds();
        };
        const residualAfterPixel = await clearAllOverlays();
        if (residualAfterPixel.length) {
          return fail('真入口核验前无法清空已开弹层：' + residualAfterPixel.join(','));
        }
        await overlayLocator.waitFor({ state: 'hidden', timeout: 1000 }).catch(() => {});
        const plan = collectModalAcceptancePlan(meta, reachabilityConfig)
          .filter((row) => (row.modalId === entry.overlayId || row.nodeId === entry.nodeId) && (!row.end || row.end === entry.end));
        const enforced = [];
        const skipped = [];
        for (const row of plan) {
          if (row.deferred || row.expectClosed) continue;
          if (row.unreachableParent) {
            skipped.push({ openerDomId: row.openerDomId, reason: 'unreachable-parent' });
            continue;
          }
          if (await page.locator('#' + row.openerDomId).count() !== 1) {
            // 可达入口在 DOM 缺失时严禁记入 skipped 被另一路掩盖，必须 fail。
            enforced.push({ openerDomId: row.openerDomId, failures: ['missing-opener'] });
            continue;
          }
          const residualBeforeEntry = await clearAllOverlays();
          if (residualBeforeEntry.length) {
            enforced.push({ openerDomId: row.openerDomId, failures: ['residual-overlay:' + residualBeforeEntry.join(',')] });
            continue;
          }
          const observation = await probeModalEntry(page, row, meta, entry.viewport);
          const failures = judgeModalAcceptance(observation);
          enforced.push({ openerDomId: row.openerDomId, failures });
        }
        detail.entryProof = enforced;
        if (skipped.length) detail.entryProofSkipped = skipped;
        const verdict = judgeOverlayEntryProof({ enforced, skipped });
        if (!verdict.ok) return fail(verdict.reason, { entryProof: enforced, ...(skipped.length ? { entryProofSkipped: skipped } : {}) });
      }
      return { overlayId: entry.overlayId, status: outcome.status, detail,
        artifacts: { referenceSha256: compositeSha, actualSha256: outcome.screenshotSha256 } };
    } catch (error) {
      if (errors.length) detail.pageErrors = errors;
      return fail('像素比对无法完成：' + error.message);
    }
  } finally { await context.close(); }
}

/**
 * 消费某语言的全部 deferred 弹窗义务。deferredEntries 中的每条必须已附加 reference
 * （参考 PNG bytes，由 runEBuild 从 references.json 校验载入）。返回按 overlayId 排序的结论行。
 */
export async function measureOverlayProofs({ browser, pageRoot, lang, deferredEntries, meta, locale = null, write }) {
  if (!deferredEntries?.length) return [];
  const server = createSafeStaticServer(pageRoot);
  const origin = await server.listen();
  try {
    const rows = [];
    for (const entry of deferredEntries) {
      rows.push(await proveOneOverlay({ browser, origin, lang, entry, meta, locale, write }));
    }
    rows.sort((left, right) => left.overlayId.localeCompare(right.overlayId));
    need(!server.requestedPaths().some(({ status }) => status >= 400), '外语弹窗核验缺本地资源');
    return rows;
  } finally { await server.close(); }
}
