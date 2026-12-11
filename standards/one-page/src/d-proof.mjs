import { pixelScope } from './c-check/pixel-scope.mjs';
import { basename, dirname } from 'node:path';
import { loadPagePixelApi, pagePixelsPass, parameters, pixelDifferenceLimit, SMALL_ELEMENT_SIDE } from '../../stop1-figma-pixel/tool/src/one-page-pixel.mjs';
import { canonicalJson, sha256Hex } from './canonical.mjs';
import { byteDigest, isDigest } from './handoff-check.mjs';
import { assertSeparated, checkSinglePageEntry, readRegular } from './c-check/evidence.mjs';
import { checkPage } from './c-page-check.mjs';

export const APPROVED = 'd-design-approved';
export const APPROVAL_FILE = 'design-approved.json';
export const same = (left, right) => canonicalJson(left) === canonicalJson(right);
export function requireD(condition, message) {
  if (!condition) throw new Error(message);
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
    if (Math.max(...size) <= SMALL_ELEMENT_SIDE) {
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
