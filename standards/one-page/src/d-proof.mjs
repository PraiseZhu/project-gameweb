import { pixelScope } from './c-check/pixel-scope.mjs';
import { basename, dirname } from 'node:path';
import { loadPagePixelApi, pagePixelsPass, parameters, pixelDifferenceLimit, SMALL_ELEMENT_SIDE } from '../../stop1-figma-pixel/tool/src/one-page-pixel.mjs';
import { canonicalJson, sha256Hex, strictIsoTime } from './canonical.mjs';
import { byteDigest, isDigest } from './handoff-check.mjs';
import { assertSeparated, checkSinglePageEntry, readRegular } from './c-check/evidence.mjs';
import { checkPage } from './c-page-check.mjs';

export const APPROVED = 'd-design-approved';
export const APPROVAL_FILE = 'design-approved.json';
export const same = (left, right) => canonicalJson(left) === canonicalJson(right);
export function requireD(condition, message) {
  if (!condition) throw new Error(message);
}

// 人工豁免标记与 C3 写入端 / 正式验收链同口径：三点证明（geometryAligned 由
// originalStatus=fail + geometry 无 fail 证据在验收链里核验；行内必须带光栅差异
// 实质说明、预览显著标注承诺与 ≤0.5px 几何误差）、决定人/决定时间齐全、
// 复核标记 reviewedBy/reviewedAt 成对且时间合法。verifyPixels 运行在
// checkSinglePageEntry 之后，豁免行的完整输入清单—报告—像素三方对账已由
// 证据链核验（残缺/伪造行根本到不了这里）；本函数的行内校验是纵深防御，
// 凡行内形状不齐的一律按无豁免处理，照旧过 small-element 硬门。
export function validWaiverMarker(waiver) {
  if (!waiver || typeof waiver !== 'object') return false;
  if (waiver.kind !== 'manual-waiver-with-reason' || waiver.originalStatus !== 'fail') return false;
  if (typeof waiver.reason !== 'string' || waiver.reason.length < 40
    || !/光栅|Figma|Chrome/.test(waiver.reason) || !/用户|人/.test(waiver.reason)) return false;
  if (waiver.previewFlagRequired !== true) return false;
  if (!Number.isFinite(waiver.geometryMaxErrorPx) || waiver.geometryMaxErrorPx > 0.5) return false;
  if (typeof waiver.decidedBy !== 'string' || !waiver.decidedBy.trim()) return false;
  if (!strictIsoTime(waiver.decidedAt)) return false;
  const validReviewedBy = typeof waiver.reviewedBy === 'string' && waiver.reviewedBy.trim().length > 0;
  const validReviewedAt = typeof waiver.reviewedAt === 'string' && strictIsoTime(waiver.reviewedAt);
  if (validReviewedBy !== validReviewedAt) return false;
  if ((waiver.reviewedBy !== undefined && !validReviewedBy) || (waiver.reviewedAt !== undefined && !validReviewedAt)) return false;
  return true;
}

export function verifyPixels(report, root) {
  const navigation = report.navigationSelection;
  let pixelApi;
  for (const pixel of report.pixels) {
    const { engine, binding, viewport, imageSize, region, referenceSha256, screenshotSha256, textMasks, designMasks } = pixel;
    const confirmed = navigation?.cases.find(row=>row.screenId===pixel.screenId && row.caseId===pixel.caseId);
    requireD(confirmed ? pixel.ready?.navigationSelection===sha256Hex(confirmed.proof)
      && binding===sha256Hex({page:report.pageVersion,index:navigation.indexSha256,scopeVersion:report.scopeVersion,
        screen:pixel.screenId,state:pixel.caseId,target:pixel.domId,ready:pixel.ready})
      : pixel.ready?.navigationSelection===undefined,'像素指纹缺同版 B2 确认导航绑定');
    const indicator=report.indicatorEvidence?.cases.find(row=>row.screenId===pixel.screenId && row.caseId===pixel.caseId);
    requireD(indicator ? pixel.ready?.indicatorEvidence===sha256Hex(indicator.proof)
      && binding===sha256Hex({page:report.pageVersion,index:report.indicatorEvidence.indexSha256,scopeVersion:report.scopeVersion,
        screen:pixel.screenId,state:pixel.caseId,target:pixel.domId,ready:pixel.ready})
      : pixel.ready?.indicatorEvidence===undefined,'像素指纹缺同版指示条派生绑定');
    const masks = designMasks?.length ? { designMasks } : {};
    requireD(engine?.name === 'pixelmatch' && typeof engine.version === 'string' && engine.version
      && same(pixel.parameters, parameters) && isDigest(binding) && isDigest(referenceSha256) && isDigest(screenshotSha256)
      && Number.isSafeInteger(pixel.effectivePixels) && pixel.effectivePixels > 0
      && Number.isSafeInteger(pixel.differingPixels) && pixel.differingPixels >= 0
      && (pixel.waiver?.kind === 'manual-waiver-with-reason' && pixel.status === 'pass'
        || pixel.differingPixels / pixel.effectivePixels <= pixelDifferenceLimit(...(region ? region.slice(2) : [imageSize?.width ?? viewport.width, imageSize?.height ?? viewport.height])))

      && (pixel.evidenceType === 'variant-panel') === Boolean(imageSize)
      && (!imageSize || ([imageSize.width,imageSize.height].every((side) => Number.isSafeInteger(side) && side > 0)
        && imageSize.width <= viewport.width && imageSize.height <= viewport.height && !textMasks.length && !designMasks?.length))
      && pixel.fingerprint === byteDigest(Buffer.from(JSON.stringify({ engine, parameters, binding, viewport, ...(imageSize ? { imageSize } : {}), region,
        referenceSha256, screenshotSha256, textMasks, ...masks }))), '像素证据的规则或指纹不是当前版');
    const geometry = imageSize ?? viewport;
    const size = region ? region.slice(2) : [geometry.width,geometry.height];
    for (const role of ['reference', 'actual', 'diff']) {
      const bytes = readRegular(root, pixel.artifacts[role]);
      requireD(bytes.length >= 33 && bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
        && bytes.toString('ascii', 12, 16) === 'IHDR' && same([bytes.readUInt32BE(16), bytes.readUInt32BE(20)], size)
        && byteDigest(bytes) === report.evidence[pixel.artifacts[role]].sha256, '缺当前版非空三图或截图尺寸不符');
      if (!region && role !== 'diff') requireD(byteDigest(bytes) === (role === 'reference' ? referenceSha256 : screenshotSha256), '整屏图与像素输入不符');
    }
    // vacuousOwnText 行跳过依据必须与 C3 记 vacuous 的证据同一份：遮罩矩形是
    // pixel.fingerprint 的输入之一（引擎/参数/binding/viewport/region/三图 sha/textMasks）
    // 而 fingerprint 已在上方逐字核验——所以遮罩矩形不可编辑（编辑即指纹不符拒收）。
    // 剩余可自由篡改的只有 vacuousOwnText/differingPixels/effectivePixels/status 这几个
    // 非指纹输入字段，因此行内形状必须独立收紧，三者缺一不可：
    // 1. 数值形态：diff=0、effectivePixels=1（C3 把 total=0 抬成 1 的唯一形态）；
    // 2. 每条遮罩都带同版 live-text/pass 证据（binding 必须等于本行 binding、
    //    kind=live-text、result=pass、domId 非空、digest 是 64 位 hex——与
    //    compareOnePage 遮罩校验同口径），且没有任何 designMasks
    //    （设计确认遮罩存在即非「全自有文字」形态，C3 不会记 vacuous）；
    // 3. 遮盖并集必须实际铺满比对区域（region 尺寸；整屏行为 viewport/imageSize
    //    尺寸）——否则 C3 必有有效像素，total 不会为 0，vacuous 无从谈起。
    //    伪造者拿不掉真实差异：真实 PNG 内容本身指纹绑定，硬门跳过与否不改变
    //    上游 C3 的生产语义；此处收紧只防「虚假 vacuous 行」借道。
    const regionSize = pixel.region ? pixel.region.slice(2)
      : [(pixel.imageSize ?? pixel.viewport)?.width ?? 0, (pixel.imageSize ?? pixel.viewport)?.height ?? 0];
    const coveredArea = (() => {
      if (!Array.isArray(pixel.textMasks) || !pixel.textMasks.length) return 0;
      // 遮罩是整屏坐标，region 复比时先平移进裁剪框（与 compareOnePage 同口径）。
      const [rx, ry] = pixel.region ?? [0, 0];
      const [rw, rh] = regionSize;
      const bitmap = new Uint8Array(Math.max(0, rw * rh));
      let covered = 0;
      for (const { rect } of pixel.textMasks) {
        if (!Array.isArray(rect)) continue;
        const x0 = Math.max(0, Math.floor(rect[0] - rx)), y0 = Math.max(0, Math.floor(rect[1] - ry));
        const x1 = Math.min(rw, Math.ceil(rect[0] - rx + rect[2])), y1 = Math.min(rh, Math.ceil(rect[1] - ry + rect[3]));
        for (let y = y0; y < y1; y += 1) for (let x = x0; x < x1; x += 1) {
          const index = y * rw + x;
          if (!bitmap[index]) { bitmap[index] = 1; covered += 1; }
        }
      }
      return covered;
    })();
    const vacuousOwnText = pixel.vacuousOwnText === true && pixel.differingPixels === 0 && pixel.effectivePixels === 1
      && Array.isArray(pixel.textMasks) && pixel.textMasks.length > 0
      && !(pixel.designMasks ?? []).length
      && pixel.textMasks.every(({ evidence }) => evidence?.binding === binding && evidence?.kind === 'live-text'
        && evidence?.result === 'pass' && typeof evidence?.domId === 'string' && evidence.domId.length > 0
        && isDigest(evidence?.digest))
      && coveredArea >= regionSize[0] * regionSize[1];
    let waiverValid = false;
    if (validWaiverMarker(pixel.waiver)) {
      const finding = report.findings?.find((item) => item.id === 'D04:' + [pixel.screenId, pixel.caseId, pixel.domId].join(':'));
      const reviewOf = (item) => [item?.reviewedBy ?? null, item?.reviewedAt ?? null];
      waiverValid = finding?.status === 'pass' && validWaiverMarker(finding.detail?.waiver)
        && same(reviewOf(finding.detail.waiver), reviewOf(pixel.waiver));
    }
    if (Math.max(...size) <= SMALL_ELEMENT_SIDE && !waiverValid && !vacuousOwnText) {
      pixelApi ??= loadPagePixelApi();
      const masks = [...(textMasks ?? []), ...(designMasks ?? [])].flatMap((item) => Array.isArray(item?.rect) ? [item.rect] : []);
      const read = (role) => pixelApi.PNG.sync.read(readRegular(root, pixel.artifacts[role]));
      requireD(pagePixelsPass(pixelApi, read('reference'), read('actual'), masks), '小元素差异不在图形边缘，或是整数像素错位');
    }
  }
}

export function inspectAcceptance({ check, pagePack, pageVersion, checkVersion, scopeVersion }) {
  const checked = checkSinglePageEntry(check, { expectedStage: 'C', expectedOutputVersion: checkVersion, pagePack, pageVersion, scopeVersion });
  requireD(checked.ok, checked.reason);
  const built = checkPage({ pack: pagePack, expectVersion: pageVersion, scopeVersion });
  requireD(built.ok, built.reason);
  verifyPixels(checked.manifest, dirname(check));
  const { baseLanguage: language, files, c4 } = built.manifest;
  const binding = { pageVersion, checkVersion, scopeVersion, checkDigest: checked.record.output.digest,
    stageVersion: checked.record.version, stage: c4 ? 'C4' : 'C3', language, files };
  return { binding, fingerprint: sha256Hex(binding), page: built.manifest, report: checked.manifest };
}

export function validateConfirmation(confirmation, fingerprint) {
  requireD(confirmation && same(Object.keys(confirmation).sort(), ['basis', 'designer', 'fingerprint', 'schema'])
    && confirmation.schema === 'onepage-d-dialogue-confirmation/v1' && confirmation.fingerprint === fingerprint
    && ['designer', 'basis'].every((key) => typeof confirmation[key] === 'string' && confirmation[key].trim() && confirmation[key].length <= 300),
  '缺设计师对话确认，或确认未绑定当前验收指纹');
}

export const approvalInput = ({ checkVersion, checkDigest, scopeVersion }) =>
  [{ kind: 'c-single-page', version: checkVersion, digest: checkDigest, scopeVersion }];

export function checkDesignApproved(recordPath, options) {
  try {
    requireD(options.expectedStage === 'D' && basename(recordPath) === 'stage-record.json' && isDigest(options.expectedOutputVersion), '缺 D 阶段、记录或外传批准版本');
    const root = dirname(recordPath);
    assertSeparated(root, options.pagePack);
    assertSeparated(root, dirname(options.check));
    const bytes = readRegular(root, APPROVAL_FILE);
    const confirmationBytes = readRegular(root, 'confirmation.json');
    const manifest = JSON.parse(bytes);
    const { version, ...body } = manifest;
    const record = JSON.parse(readRegular(root, 'stage-record.json'));
    const { version: recordVersion, ...stage } = record;
    const current = inspectAcceptance(options);
    requireD(body.schema === 'onepage-d-design-approved/v1' && version === options.expectedOutputVersion && version === sha256Hex(body)
      && same(body.binding, current.binding) && body.fingerprint === current.fingerprint
      && byteDigest(confirmationBytes) === body.confirmationSha256 && same(body.confirmation, JSON.parse(confirmationBytes))
      && recordVersion === sha256Hex(stage) && stage.stage === 'D' && stage.result === 'pass'
      && same(stage.inputs, approvalInput(current.binding))
      && same(stage.output, { kind: APPROVED, version, path: APPROVAL_FILE, digest: byteDigest(bytes) }), '设计确认凭证或上游版本已漂移');
    validateConfirmation(body.confirmation, current.fingerprint);
    return { ok: true, record, manifest };
  } catch (error) {
    return { ok: false, reason: 'D 验包失败：' + error.message };
  }
}


export function previewCases(page) {
  return pixelScope(page).map(({screen,caseId,evidenceType,activator,panel,tab,selectedTabs}) => ({
    screen:screen.domId,caseId,evidenceType:evidenceType ?? 'full-screen',
    activator:activator ?? (tab ? {kind:'tab',opener:tab.domId} : null),
    panelDomId:panel?.domId ?? null,pageKey:activator?.kind === 'pagination' ? activator.logicalKey : null,
    selectedTabs,
  }));
}
