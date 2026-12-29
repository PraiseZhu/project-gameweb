import { basename, dirname } from 'node:path';
import { assertSeparated, readRegular } from './c-check/evidence.mjs';
import { SC_B1_VIEWPORTS, assertG1Evidence, assertG2OverlaySignoff } from './c-check/gate-contract.mjs';
import { sha256Hex } from './canonical.mjs';
import { byteDigest, isDigest } from './handoff-check.mjs';
import { checkEEntry, checkInputs, E_BROWSER_RULE, E_KIND, equal, need, OVERLAY_EXCLUSION_REASONS, readJson, resolveHiddenDomIdsByLang } from './e-multilang/e-check.mjs';
import { applyStripRecord } from './f-strip-lang.mjs';

export const F_KIND = 'f-design-approved';
export const F_FILE = 'f-design-approved.json';
export const F_SCHEMA = 'onepage-f-design-approved/v1';

export function readBound(path, digest) {
  need(path && isDigest(digest), '必须提供外置文件与 SHA-256');
  const bytes = readRegular(dirname(path),basename(path));
  need(byteDigest(bytes) === digest, '外置文件 SHA-256 不一致');
  return { bytes, value:JSON.parse(bytes) };
}

export function verifyBrowserEvidence(root, targets, meta, {
  b3,
  hiddenDomIdsByLang,
  strictG1 = false,
  strictG2 = false,
  c3Report = null,
  c3G1 = null,
  requiredInteractions,
  requiredMenuKinds,
  requireOverlayStackMarkers = false,
} = {}) {
  const reportBytes = readRegular(root,'browser-checks.json');
  const report = JSON.parse(reportBytes);
  const index = readJson(root,'browser-screenshots.json');
  need(index.rule === E_BROWSER_RULE && index.reportSha256 === byteDigest(reportBytes)
    && equal(Object.keys(report).sort(), [...targets].sort()) && Array.isArray(index.screenshots)
    && index.screenshots.length === targets.length * meta.ends.length, 'E 浏览器规则、报告或截图索引缺损');
  // 外语弹窗核验观测（C3 deferred 义务）：条目存在时必须逐条合式、pass 结论、
  // 三图工件齐备且尺寸与视口一致；覆盖完整性由 checkEEntry 闭环闸核验。
  for (const proof of index.overlayProofs ?? []) {
    need(proof && targets.includes(proof.lang) && typeof proof.overlayId === 'string'
      && proof.status === 'pass' && isDigest(proof.figmaReferenceSha256) && isDigest(proof.compositeSha256)
      && isDigest(proof.fingerprint) && proof.detail?.status !== 'fail'
      && meta.nodes.some((node) => node.end === proof.end && node.nodeId === proof.nodeId && node.domId === proof.overlayId),
      'E 外语弹窗核验观测不合式或未通过：' + (proof?.overlayId ?? 'unknown'));
    const viewport = proof.detail?.viewport;
    need([viewport?.width, viewport?.height].every((value) => Number.isSafeInteger(value) && value > 0), 'E 外语弹窗核验缺整数视口');
    for (const role of ['reference', 'actual', 'diff']) {
      const path = proof.artifacts?.[role];
      need(typeof path === 'string' && path.startsWith('browser-screenshots/'), 'E 外语弹窗核验缺三图工件：' + proof.overlayId);
      const png = readRegular(root, path);
      need(png.length >= 33 && png.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' && png.toString('ascii', 12, 16) === 'IHDR'
        && png.readUInt32BE(16) === viewport.width && png.readUInt32BE(20) === viewport.height, 'E 外语弹窗核验工件尺寸或格式不符');
    }
  }
  // 外语弹窗显式排除记录（issue #385）：逐条严格合式，且 locale-hidden 必须与
  // 真实 hiddenDomIds 真相源交叉核验；未被语言隐藏的弹层不得冒用绕过核验。
  const exclusions = index.overlayExclusions ?? [];
  need(Array.isArray(exclusions), 'E 外语弹窗排除记录不合式');
  const seenExclusion = new Set();
  let usesLocaleHidden = false;
  for (const excluded of exclusions) {
    need(excluded && targets.includes(excluded.lang) && typeof excluded.overlayId === 'string'
      && excluded.status === 'excluded' && OVERLAY_EXCLUSION_REASONS.includes(excluded.reason)
      && meta.nodes.some((node) => node.end === excluded.end && node.nodeId === excluded.nodeId && node.domId === excluded.overlayId),
      'E 外语弹窗排除记录不合式：' + (excluded?.overlayId ?? 'unknown'));
    const key = excluded.lang + '|' + excluded.overlayId;
    need(!seenExclusion.has(key), 'E 外语弹窗排除记录重复：' + key);
    seenExclusion.add(key);
    need(!(index.overlayProofs ?? []).some((proof) => proof?.lang === excluded.lang && proof?.overlayId === excluded.overlayId),
      'E 外语弹窗同语言同时存在核验与排除记录：' + key);
    if (excluded.reason === 'locale-hidden') usesLocaleHidden = true;
  }
  let resolvedHiddenForExclusions = hiddenDomIdsByLang;
  if (usesLocaleHidden) {
    const resolved = hiddenDomIdsByLang ?? resolveHiddenDomIdsByLang({ b3, meta, targets });
    resolvedHiddenForExclusions = resolved;
    need(resolved != null, 'E 外语弹窗语言隐藏排除记录缺少可核验的 hiddenDomIds 真相源');
    for (const excluded of exclusions.filter((item) => item.reason === 'locale-hidden')) {
      const hidden = Object.hasOwn(resolved, excluded.lang) ? resolved[excluded.lang] : null;
      need(hidden instanceof Set || Array.isArray(hidden),
        'E 外语弹窗语言隐藏排除记录缺少可核验的 hiddenDomIds 真相源：' + excluded.overlayId + ' / ' + excluded.lang);
      const hiddenSet = hidden instanceof Set ? hidden : new Set(hidden);
      need(hiddenSet.has(excluded.overlayId),
        'E 外语弹窗语言隐藏排除记录与真实隐藏清单不符：' + excluded.overlayId + ' / ' + excluded.lang);
    }
  }
  for (const lang of targets) for (const end of meta.ends) {
    const shot = index.screenshots.find((row) => row.lang === lang && row.end === end);
    const path = 'browser-screenshots/' + lang + '-' + end + '.png';
    let width;
    let height;
    if (strictG1) {
      width = shot?.width;
      height = shot?.height;
      const inContract = [width, height].every((value) => Number.isSafeInteger(value) && value > 0)
        && SC_B1_VIEWPORTS[end].some(([expectedWidth, expectedHeight]) => expectedWidth === width && expectedHeight === height);
      const legacy = end === 'pc' ? width === 1280 && height === 720 : width === 320 && height === 568;
      need(inContract || legacy, 'E 截图视口不在 SC-B1 矩阵或兼容视口');
    } else {
      [width, height] = end === 'pc' ? [1280, 720] : [320, 568];
    }
    need(shot?.path === path && shot.width === width && shot.height === height
      && meta.nodes.some((node) => node.role === 'sec' && node.end === end && node.domId === shot.state)
      && Array.isArray(report[lang]) && report[lang].some((row) => row.end === end && row.width === width && row.height === height && row.state === shot.state)
      && report[lang].every((row) => Array.isArray(row.rows) && row.rows.every(({ fontLoaded, overflow, occluded }) => fontLoaded === true && overflow === false && occluded === false)), 'E 截图未绑定最终通过的语言/视口/状态');
    const bytes = readRegular(root,path);
    need(bytes.length >= 33 && bytes.subarray(0,8).toString('hex') === '89504e470d0a1a0a' && bytes.toString('ascii',12,16) === 'IHDR'
      && bytes.readUInt32BE(16) === width && bytes.readUInt32BE(20) === height && byteDigest(bytes) === shot.sha256, 'E 截图为空、尺寸不对或摘要漂移');
  }
  if (strictG1) {
    const languages = [meta.baseLanguage, ...targets];
    const reportWithBase = { ...report };
    const baseSurfaces = Array.isArray(c3Report?.g1) ? c3Report.g1 : Array.isArray(c3G1) ? c3G1 : [];
    if (baseSurfaces.length) {
      reportWithBase[meta.baseLanguage] = [...(reportWithBase[meta.baseLanguage] ?? []), ...baseSurfaces];
    }
    assertG1Evidence({ languages, evidence: reportWithBase, requiredInteractions, requiredMenuKinds,
      requireOverlayStackMarkers });
  }
  if (strictG2) {
    assertG2OverlaySignoff({ baseLanguage: meta.baseLanguage, targets, meta,
      basePixels: c3Report?.pixels ?? [], deferredOverlayProofs: c3Report?.deferredOverlayProofs ?? [],
      overlayProofs: index.overlayProofs ?? [], overlayExclusions: index.overlayExclusions ?? [],
      hiddenDomIdsByLang: resolvedHiddenForExclusions });
  }
  return index;
}

export function inspectF(options) {
  const upstream = checkInputs(options);
  const { meta, targets, inputs, b3 } = upstream;
  if (!targets.length) return { status:'skipped', reason:'D 已确认的范围没有目标外语' };
  need(options.eRecord, '缺 E 阶段记录');
  const checked = checkEEntry(options.eRecord,{ expectedStage:'E',expectedOutputVersion:options.eVersion,scopeVersion:options.scopeVersion, check:options.check, b3, meta, targets });
  need(checked.ok,checked.reason);
  const { manifest, record } = checked;
  const root = dirname(options.eRecord);
  need(equal(manifest.inputs,inputs) && equal(manifest.targets,targets) && manifest.baseLanguage === meta.baseLanguage,
    'E 未绑定当前 D/B3/C1 或完整语言范围');
  for (const [path, hash] of Object.entries(meta.files)) if (path !== 'page/css/locales.css') {
    need(equal(manifest.files[path],hash),'E 基础成品漂移：' + path);
  }
  const languages = [meta.baseLanguage,...targets];
  need(equal(Object.keys(manifest.files).filter((path) => /^page\/[^/]+\.html$/.test(path)).sort(),languages.map((lang) => 'page/' + lang + '.html').sort()), '独立语言页缺损或超范围');
  const c3Report = options.g1Gate || options.g2Gate ? readJson(dirname(options.check), 'check-report.json') : null;
  const browser = verifyBrowserEvidence(root, targets, meta, {
    b3,
    strictG1: options.g1Gate === true,
    strictG2: options.g2Gate === true,
    c3Report,
    requireOverlayStackMarkers: options.requireOverlayStackMarkers === true,
  });
  const guide = readJson(root,'locale-guide.json');
  const adjustments = readJson(root,'locale-adjustments.json');
  need(equal(Object.keys(guide).sort(),[...targets].sort()) && equal(Object.keys(adjustments).sort(),[...targets].sort()),'E 导览范围不匹配');
  for (const lang of targets) need(['missingTranslations','missingImages','translationWarnings','adjustments'].every((key) => Array.isArray(guide[lang][key]))
    && equal(guide[lang].adjustments,adjustments[lang].adjustments),'E 四类导览缺损');
  const files = Object.fromEntries(Object.entries(manifest.files).filter(([path]) => path.startsWith('page/')));
  const binding = { scopeVersion:options.scopeVersion, languages, d:inputs[0], e:{ kind:E_KIND,version:manifest.version,digest:record.output.digest,
    scopeVersion:options.scopeVersion }, files, browserRule:browser.rule };
  const accepted = { status:'pass', root, binding, fingerprint:sha256Hex(binding), guide, meta, upstream, manifest };
  if (options.stripRecord !== undefined || options.stripVersion !== undefined) {
    need(options.stripRecord && isDigest(options.stripVersion),'需要完整的剥离凭证');
    return applyStripRecord(accepted,options.stripRecord,options.stripVersion);
  }
  return accepted;
}

export function requireGroupConfirmation(confirmation, accepted) {
  need(confirmation && equal(Object.keys(confirmation).sort(),['basis','designer','fingerprint','languages','schema'])
    && confirmation.schema === 'onepage-f-dialogue-confirmation/v1' && confirmation.fingerprint === accepted.fingerprint
    && equal(confirmation.languages,accepted.binding.languages)
    && ['basis','designer'].every((key) => typeof confirmation[key] === 'string' && confirmation[key].trim() && confirmation[key].length <= 300),
  '缺整组设计师对话确认，或确认未绑定当前语言及成品');
}

export function checkFApproved(recordPath, options) {
  try {
    const accepted = inspectF(options);
    const root = dirname(recordPath);
    need(accepted.status === 'pass' && options.expectedStage === 'F' && basename(recordPath) === 'stage-record.json'
      && isDigest(options.expectedOutputVersion),'缺 F 阶段、版本或多语成品');
    assertSeparated(root, accepted.root);
    const bytes = readRegular(root,F_FILE);
    const manifest = JSON.parse(bytes);
    const { version,...body } = manifest;
    const record = readJson(root,'stage-record.json');
    const { version:recordVersion,...fields } = record;
    const stored = readBound(root + '/confirmation.json',body.confirmationSha256);
    need(body.schema === F_SCHEMA && version === options.expectedOutputVersion && version === sha256Hex(body)
      && body.fingerprint === accepted.fingerprint && equal(body.binding,accepted.binding) && equal(body.confirmation,stored.value)
      && recordVersion === sha256Hex(fields) && fields.stage === 'F' && fields.result === 'pass'
      && equal(fields.inputs,[accepted.binding.d,accepted.binding.e])
      && equal(fields.output,{ kind:F_KIND,version,path:F_FILE,digest:byteDigest(bytes) }), 'F 签发凭证或上游已漂移');
    requireGroupConfirmation(stored.value,accepted);
    return { ok:true, manifest, record };
  } catch (error) { return { ok:false,reason:'F 验包失败：' + error.message }; }
}
