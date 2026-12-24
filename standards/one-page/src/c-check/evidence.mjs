import { indicatorEvidenceFiles, verifyIndicatorEvidence } from './indicator-reference.mjs';
import { navigationEvidenceFiles, verifyNavigationEvidence } from './navigation-reference.mjs';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, join, sep } from 'node:path';
import { canonicalJson, sha256Hex, strictIsoTime } from '../canonical.mjs';
import { checkPage, PAGE_KIND } from '../c-page-check.mjs';
import { byteDigest, endFile, isDigest, safeRelative } from '../handoff-check.mjs';
import { affectedDomIds, caseTargetRegion, criticalModules, hasHiddenPaginationEvidence, overlayExceptions, panelGeometry, pixelScope, targetRegion } from './pixel-scope.mjs';
import { auditObligations, definitionEvidencePaths } from './source-audit.mjs';
import { auditStatic } from './static-audit.mjs';
import { hasPagingResult, requiredPaging } from './pagination-audit.mjs';
import { approvedDesignRegions, designRule, verifyDesign } from '../c-patch-design.mjs';
import { verifyLinkProof } from '../c-patch-links.mjs';
import { verifyDeltaConflicts, verifyObligationDelta } from '../c-patch-conflict.mjs';
import { verifyLeaves } from '../c-patch-leaves.mjs';
import { verifyFontProof } from '../c-patch-fonts.mjs';
import { verifySharedExpansion } from '../c-patch-expansion.mjs';
import { LANG_CODES } from '../validate-inputs.mjs';

export const SINGLE_PAGE = 'c-single-page';
export const REPORT = 'check-report.json';
export const CHECKS = Array.from({ length: 13 }, (_, index) => 'D' + String(index + 1).padStart(2, '0'));
export function summarizeChecks(findings) {
  return Object.fromEntries(CHECKS.map((check) => {
    const rows = findings.filter((row) => row.check === check);
    const status = rows.some((row) => row.status === 'fail') ? 'fail'
      : !rows.length || rows.some((row) => !['pass','n_a'].includes(row.status)) ? 'not_run'
        : rows.every((row) => row.status === 'n_a') ? 'n_a' : 'pass';
    return [check, { status, evidence: rows.map((row) => row.id).sort() }];
  }));
}
export const inputBinding = (meta) => [{ kind: PAGE_KIND, version: meta.version, scopeVersion: meta.scopeVersion }];
const same = (left, right) => canonicalJson(left) === canonicalJson(right);

export function readRegular(root, path) {
  if (!safeRelative(path) || !lstatSync(root).isDirectory()) throw new Error('证据路径不合法');
  const parts = path.split('/');
  let target = root;
  for (const [index, part] of parts.entries()) {
    target = join(target, part);
    const stat = lstatSync(target);
    if (!(index === parts.length - 1 ? stat.isFile() : stat.isDirectory())) throw new Error('证据只接受普通文件和目录');
  }
  const bytes = readFileSync(target);
  if (!bytes.length) throw new Error('证据为空');
  return bytes;
}

export function assertSeparated(left, right) {
  const one = realpathSync(left);
  const two = realpathSync(right);
  if (one === two || one.startsWith(two + sep) || two.startsWith(one + sep)) throw new Error('成品和证据必须物理分离');
}

export function verifyDefinitionEvidence(obligations, bytes, meta, read) {
  const paths = definitionEvidencePaths(bytes,obligations.proof);
  if (!paths && obligations.definitionEvidence === undefined) return {};
  if (!paths || !obligations.definitionEvidence || !same(paths,obligations.definitionEvidence)) {
    throw new Error('指示条定义证据端或路径不符');
  }
  const manifestBytes = read(paths.manifest);
  if (byteDigest(manifestBytes) !== meta.b3.digest) throw new Error('指示条定义证据缺同版 B3');
  const manifest = JSON.parse(manifestBytes);
  return Object.fromEntries(Object.entries(paths.inventories).map(([end,path]) => {
    const inventoryBytes = read(path);
    if (!manifest.ends.includes(end) || byteDigest(inventoryBytes) !== manifest.files[endFile(end)]?.sha256) {
      throw new Error('指示条定义证据缺同版节点清单');
    }
    return [end,JSON.parse(inventoryBytes).inventory];
  }));
}

export function checkSinglePageEntry(path, options) {
  try {
    const { expectedStage, expectedOutputVersion, scopeVersion, pagePack, pageVersion } = options;
    if (expectedStage !== 'C' || basename(path) !== 'stage-record.json' || !pagePack || !isDigest(expectedOutputVersion)) throw new Error('缺外传阶段、版本、范围或成品');
    const root = dirname(path);
    assertSeparated(root, pagePack);
    const page = checkPage({ pack: pagePack, expectVersion: pageVersion, scopeVersion });
    if (!page.ok) throw new Error(page.reason);
    if (!page.manifest.obligations) throw new Error('正式验收缺 obligations 版本绑定');
    const record = JSON.parse(readRegular(root, 'stage-record.json'));
    const { version, ...stage } = record;
    const reportBytes = readRegular(root, REPORT);
    const { version: reportVersion, ...report } = JSON.parse(reportBytes);
    if (version !== sha256Hex(stage) || stage.stage !== 'C' || stage.result !== 'pass' || !same(stage.inputs, inputBinding(page.manifest))
      || !same(stage.output, { kind: SINGLE_PAGE, version: expectedOutputVersion, path: REPORT, digest: byteDigest(reportBytes) })
      || reportVersion !== expectedOutputVersion || reportVersion !== sha256Hex(report) || report.status !== 'pass'
      || report.pageVersion !== pageVersion || report.scopeVersion !== scopeVersion || !same(report.files, page.manifest.files)
      || !same(report.coverage, summarizeChecks(report.findings)) || report.coverage.D13.status !== 'pass'
      || !report.findings.some((row) => row.id === 'D02:handoff-binding' && row.status === 'pass')
      || !CHECKS.every((check) => report.findings.some((row) => row.check === check))
      || !report.findings.every((row) => row.status === 'pass'
        || (row.status === 'n_a' && typeof row.detail === 'string' && row.detail.trim())
        || (row.status === 'n_a' && row.check === 'D04' && row.target.endsWith(':foreign-lang-excluded')
          && row.detail && typeof row.detail === 'object' && row.detail.reason === 'foreign-lang-excluded'
          && typeof row.detail.nodeId === 'string' && Array.isArray(row.detail.langs) && typeof row.detail.screenNodeId === 'string'))) throw new Error('报告缺证、未通过或绑定不符');
    const files = ['browser-log.json',...navigationEvidenceFiles(report.navigationSelection),...indicatorEvidenceFiles(report.indicatorEvidence)];
    let definitionInventories;
    if (page.manifest.obligations) {
      if (report.obligations?.source !== 'obligations.json') throw new Error('缺同版 B3 义务证据');
      files.push(report.obligations.source);
      definitionInventories = verifyDefinitionEvidence(report.obligations,readRegular(root,report.obligations.source),
        page.manifest,path => readRegular(root,path));
      const paths = report.obligations.definitionEvidence;
      if (paths) files.push(paths.manifest,...Object.values(paths.inventories));
    } else if (report.obligations?.definitionEvidence !== undefined) throw new Error('多余指示条定义证据');
    let tweaks = [];
    if (page.manifest.c4) {
      files.push('c4-patch-meta.json');
      const patch = JSON.parse(readRegular(root, 'c4-patch-meta.json'));
      verifySharedExpansion(page.manifest,report,patch.sharedAudit);
      if (patch.schema !== 'onepage-c4-patch/v1' || patch.pageVersion !== pageVersion) throw new Error('C4 元数据未绑定成品');
      if (page.manifest.c4.designDigest) {
        tweaks = verifyDesign(page.manifest, patch.design);
        const css = readRegular(pagePack, 'page/css/styles.css').toString();
        if (!same(tweaks,patch.manualTweaks) || !tweaks.every((anchor) => css.split('\n' + designRule(anchor) + '\n').length === 2)) {
          throw new Error('C4 微调锚点与成品不符');
        }
      }
      if (page.manifest.c4.deltaDigest) {
      const { material, delta } = patch;
      verifyObligationDelta(page.manifest,delta.obligationChanges,patch.obligationDelta);
      const { version: materialVersion, ...materialBody } = material;
      const { version: deltaVersion, newPackVersion, ...deltaBody } = delta;
      const { config, manifest } = auditStatic(pagePack, page.manifest);
      const { manualTweaks, revised } = verifyDeltaConflicts(page.manifest,delta,material,manifest);
      const css = readRegular(pagePack,'page/css/styles.css').toString();
      if (!page.manifest.c4.designDigest && (!same(patch.manualTweaks,manualTweaks) || !manualTweaks.every((anchor) => css.split('\n' + designRule(anchor) + '\n').length === 2)
        || material.manual?.prior.some((anchor) => !manualTweaks.some((kept) => kept.fingerprint === anchor.fingerprint)
          && css.includes('\n' + designRule(anchor) + '\n')))) throw new Error('B4 裁决与实际手调样式不符');
      const validAsset = (item) => manifest.assets.some((actual) => actual.end === item.end && actual.nodeId === item.nodeId
        && actual.visualFingerprint === item.visualFingerprint && actual.sha256 === item.sha256 && actual.bytes === item.bytes
        && actual.source.fileKey === material.source.fileKey && actual.source.fileVersion === item.source.fileVersion
        && (material.carried?.includes(JSON.stringify([item.end,item.nodeId])) ? isDigest(material.parentDelta) && actual.path === item.path
          : actual.source.fileVersion === material.source.fileVersion)
        && (actual.original?.sha256 ?? null) === (item.original?.sha256 ?? null));
      const materialDigest = page.manifest.c4.deltaMaterialDigest ?? page.manifest.c4.materialDigest;
      const affected = [...new Set([...affectedDomIds(page.manifest,delta,material),...tweaks.map((row) => row.target.domId)])].sort();
      if (sha256Hex(materialBody) !== materialVersion || sha256Hex(material) !== materialDigest
        || deltaVersion !== newPackVersion || deltaVersion !== sha256Hex(deltaBody) || deltaVersion !== material.delta.version
        || material.delta.digest !== page.manifest.c4.deltaDigest
        || sha256Hex(Buffer.from(JSON.stringify(delta, null, 2) + '\n')) !== material.delta.digest
        || delta.basePackVersion !== page.manifest.b3.version || delta.basePackDigest !== page.manifest.b3.digest
        || delta.baseScopeVersion !== scopeVersion || material.source.fileVersion !== delta.source.fileVersion
        || !same(affected, page.manifest.c4.affectedDomIds)
        || material.assets.length !== delta.affectedAssets.length
        || !delta.affectedAssets.every((item) => material.assets.filter((asset) => asset.end === item.end && asset.nodeId === item.nodeId
          && asset.visualFingerprint === item.visualFingerprint).length === 1) || !revised.every(validAsset)
        || !report.findings.some((row) => row.id === 'D06:patch-source' && row.status === 'pass'
          && same(row.detail, { delta:material.delta.digest, material:materialDigest }))) throw new Error('C4 素材来源证据未绑定');
      if (material.links) {
        verifyLinkProof(config,delta,material.links);
        if (!page.manifest.c4.designDigest && patch.expansion?.path !== 'js/config.js') throw new Error('C4 缺共用配置扩验记录');
      }
      if (material.leaves) verifyLeaves(page.manifest,delta,material.leaves);
      if (material.fonts) {
        verifyFontProof(manifest,delta,material.fonts);
        if (!page.manifest.c4.designDigest && !same(patch.expansion?.paths,['css/font/','css/styles.css'])) throw new Error('C4 缺共用字体扩验记录');
      }
      }
    }
    // manual-waiver-with-reason 正式验收：豁免清单必须逐字绑定报告 waivers.json，
    // 每条豁免三点证明齐、目标确为被豁免的 D04 fail 项，几何无 fail 证据（issue #231 决办）。
    const waiverRows = report.waivers ? JSON.parse(readRegular(root, report.waivers.source)) : [];
    if (report.waivers) files.push(report.waivers.source);
    const waivedTargets = new Set();
    for (const row of waiverRows) {
      if (!row || typeof row.target !== 'string' || typeof row.reason !== 'string' || row.reason.length < 40
        || !/光栅|Figma|Chrome/.test(row.reason) || !/用户|人/.test(row.reason)
        || row.geometryAligned !== true || !Number.isFinite(row.geometryMaxErrorPx) || row.geometryMaxErrorPx > 0.5
        || row.rasterizationDifference !== true || row.previewFlagRequired !== true
        || typeof row.decidedBy !== 'string' || !row.decidedBy.trim()
        || !strictIsoTime(row.decidedAt)) {
        throw new Error('豁免记录缺三点证明或用户确认：' + (row?.target ?? 'unknown'));
      }
      // 复核标记与 C3 写入端同口径（A-v1.24 A16）：非空字符串 reviewer + ISO 时间成对，
      // 缺一半、reviewer 不是非空字符串或时间不合法的记录不算有效复核，正式验收直接拒绝，
      // 不能让残缺的复核状态混进证据链。
      const validReviewedBy = typeof row.reviewedBy === 'string' && row.reviewedBy.trim().length > 0;
      const validReviewedAt = typeof row.reviewedAt === 'string' && strictIsoTime(row.reviewedAt);
      if (validReviewedBy !== validReviewedAt
        || (row.reviewedBy !== undefined && !validReviewedBy)
        || (row.reviewedAt !== undefined && !validReviewedAt)) {
        throw new Error('豁免复核标记 reviewedBy/reviewedAt 必须成对且时间合法：' + row.target);
      }
      if (waivedTargets.has(row.target)) {
        throw new Error('豁免清单存在重复 target，无法对账复核状态：' + row.target);
      }
      waivedTargets.add(row.target);
    }
    // 复核状态三处对账（A-v1.24 A16）：输入清单行、报告 finding 豁免标记、像素豁免标记
    // 的 reviewedBy/reviewedAt 必须逐字一致——预览页按像素标记隐藏横幅，证据链任一处
    // 漂移都会让「人核过」失去意义，宁可拒绝也不能让不同步的复核状态混进验收。
    const reviewOf = (item) => ({ reviewedBy: item?.reviewedBy ?? null, reviewedAt: item?.reviewedAt ?? null });
    const waiverInputRow = new Map(waiverRows.map((row) => [row.target, row]));
    for (const target of waivedTargets) {
      const id = 'D04:' + target;
      const row = report.findings.find((item) => item.id === id);
      if (!row || row.status !== 'pass' || row.detail?.waiver?.kind !== 'manual-waiver-with-reason'
        || row.detail.waiver.originalStatus !== 'fail' || row.detail.waiver.previewFlagRequired !== true) {
        throw new Error('豁免目标缺报告内豁免证据：' + target);
      }
      if (!same(reviewOf(waiverInputRow.get(target)), reviewOf(row.detail.waiver))) {
        throw new Error('豁免复核标记与报告豁免标记不一致：' + target);
      }
      if (report.findings.some((item) => item.id === id + ':geometry' && item.status === 'fail')) {
        throw new Error('豁免目标存在几何失败证据，正式验收不接受：' + target);
      }
    }
    for (const pixel of report.pixels) {
      if (pixel.status !== 'pass' || !isDigest(pixel.fingerprint)) throw new Error('D04 未通过');
      const key = [pixel.screenId, pixel.caseId, pixel.domId].join(':');
      if (pixel.waiver && !waivedTargets.has(key)) throw new Error('豁免未登记在豁免清单：' + key);
      if (!pixel.waiver && waivedTargets.has(key)) throw new Error('豁免清单目标缺像素豁免标记：' + key);
      if (pixel.waiver && (pixel.waiver.kind !== 'manual-waiver-with-reason' || pixel.waiver.originalStatus !== 'fail'
        || !pixel.artifacts?.diff)) throw new Error('像素豁免缺原始失败与差异图证据：' + key);
      if (pixel.waiver && waivedTargets.has(key) && !same(reviewOf(waiverInputRow.get(key)), reviewOf(pixel.waiver))) {
        throw new Error('豁免复核标记与像素豁免标记不一致：' + key);
      }
      files.push(...['reference', 'actual', 'diff'].map((role) => pixel.artifacts[role]));
    }
    if (!report.pixels.length || new Set(files).size !== files.length || files.length !== Object.keys(report.evidence).length) throw new Error('缺有效三图或存在重复证据');
    for (const file of files) {
      const bytes = readRegular(root, file);
      if (!same(report.evidence[file], { bytes: bytes.length, sha256: byteDigest(bytes) })) throw new Error('证据大小或 SHA-256 不符');
    }
    const log = JSON.parse(readRegular(root, 'browser-log.json'));
    if (!log.environment?.chromium || !Array.isArray(log.findings) || !log.findings.length
      || !log.findings.every((row) => report.findings.some((finding) => same(finding, row)))) throw new Error('缺同版浏览器实跑日志');
    const { config } = auditStatic(pagePack, page.manifest);
    if (page.manifest.obligations) {
      const rows = auditObligations(readRegular(root,report.obligations.source),page.manifest,config,log.findings,definitionInventories);
      const findings = report.findings.filter((item) => item.id.startsWith('D13:obligation:'));
      if (!same(rows,report.obligations.proof) || findings.length !== rows.length || rows.some((row) =>
        !['pass','n_a'].includes(row.status) || findings.filter((item) => item.id === 'D13:obligation:'+row.id
          && item.status === row.status).length !== 1)) throw new Error('B3 义务覆盖缺失、重复或过期');
    }
    if (!Array.isArray(report.pagingSamples) || !requiredPaging(page.manifest, config, report.pagingSamples)
      .every((scope) => hasPagingResult(log.findings, scope))) throw new Error('D08 缺精确分页动作证据');
    verifyPixelCoverage(page.manifest, report, log, config, tweaks);
    const obligations=JSON.parse(readRegular(root,report.obligations.source));
    verifyNavigationEvidence(page.manifest,report,obligations,rel=>readRegular(root,rel));
    verifyIndicatorEvidence(page.manifest,report,obligations,config,rel=>readRegular(root,rel));
    return { ok: true, record, manifest: { ...report, version: reportVersion } };
  } catch (error) {
    return { ok: false, reason: 'C3 验包失败：' + error.message };
  }
}

export function verifyPixelCoverage(meta, report, log, config, tweaks = []) {
    if (log.findings.some((row) => row.check === 'D04' && !['pass','n_a'].includes(row.status))) {
      throw new Error('D04 存在未通过的真实页面或参考图诊断');
    }
    const reportForeign = report.foreignLangMasks === undefined ? [] : report.foreignLangMasks;
    if (!Array.isArray(reportForeign)) throw new Error('D04 外语语言遮罩记录不合式');
    const rectIntersects = (a, b) => a[0] < b[0] + b[2] && a[0] + a[2] > b[0] && a[1] < b[1] + b[3] && a[1] + a[3] > b[1];
    const stateKeys = new Set(pixelScope(meta).map((state) => state.screen.domId + ':' + state.caseId));
    for (const row of reportForeign) {
      if (!row || typeof row.domId !== 'string' || typeof row.nodeId !== 'string' || typeof row.role !== 'string'
        || typeof row.screenNodeId !== 'string' || !row.screenNodeId
        || !Array.isArray(row.langs) || !row.langs.length
        || row.langs.some((code) => !LANG_CODES.includes(code)) || row.langs.includes(meta.baseLanguage)
        || row.baseLanguage !== meta.baseLanguage
        || row.reason !== 'foreign-lang-excluded' || !isDigest(row.digest)
        || !Array.isArray(row.rect) || row.rect.length !== 4 || !row.rect.every(Number.isSafeInteger)
        || !stateKeys.has(row.screenId + ':' + row.caseId)) throw new Error('D04 外语遮罩记录缺同版依据或越出必验状态');
      if (sha256Hex({ kind: 'foreign-lang-excluded', end: row.end, screen: row.screenNodeId,
        nodeId: row.nodeId, langs: row.langs, baseLanguage: row.baseLanguage, rect: row.rect }) !== row.digest) {
        throw new Error('D04 外语遮罩摘要与身份不符：' + row.domId);
      }
      if (meta.nodes.some((node) => node.end === row.end && node.nodeId === row.nodeId)) {
        throw new Error('D04 已渲染基础语言节点不得伪装为外语专属遮罩：' + row.nodeId);
      }
    }
    for (const state of pixelScope(meta)) {
      const { screen, caseId } = state;
      const pixels = report.pixels.filter((pixel) => pixel.screenId === screen.domId && pixel.caseId === caseId);
      const panel = state.evidenceType === 'variant-panel' ? state.panel : null;
      const full = pixels.filter((pixel) => pixel.domId === (panel?.domId ?? screen.domId) && pixel.region === null);
      if (full.length !== 1) throw new Error('D04 缺同版必验屏状态证据：' + caseId);
      if (pixels.some((pixel) => pixel.status !== 'pass' || pixel.evidenceType !== state.evidenceType)) throw new Error('D04 状态类型或像素结果不符：' + caseId);
      if (panel) {
        const { expectedScreenBox, panelSize } = panelGeometry(state,full[0].viewport);
        const proof = log.findings.find((row) => row.id === 'D04:' + screen.domId + ':' + caseId + ':in-page' && row.status === 'pass')?.detail;
        if (!proof?.hit || !same(full[0].ready?.panelProof,proof) || proof.box?.length !== 4
          || proof.box.some((n,i) => !Number.isFinite(n) || Math.abs(n - expectedScreenBox[i]) > .1)
          || !same(proof.states,state.siblingPanels.map((id) => [id,id === panel.domId,id !== panel.domId,id !== panel.domId]))
          || state.activator.kind === 'tab' && (proof.selected?.length !== 1 || proof.selectedKey !== state.activator.logicalKey)
          || pixels.some((pixel) => !same(pixel.imageSize,panelSize))) throw new Error('D04 缺同态面板真实页面断言：' + caseId);
      }
      const hidden = overlayExceptions(meta,state);
      for (const item of hidden) {
        if (!log.findings.some((row) => row.id === 'D04:' + screen.domId + ':' + caseId + ':' + item.control + ':hidden-overlay'
          && row.status === 'pass' && same(row.detail,{ ...item,closed:true,opened:true,hit:true }))
          || pixels.some((pixel) => pixel.domId === item.control)) throw new Error('D04 缺隐藏例外关闭与打开证据：' + item.control);
      }
      const approvals = approvedDesignRegions(tweaks, screen, caseId, full[0].viewport);
      const foreignRows = reportForeign.filter((row) => row.screenId === screen.domId && row.caseId === caseId);
      if (panel && foreignRows.length) throw new Error('D04 面板状态不能声明外语语言遮罩：' + caseId);
      for (const row of foreignRows) {
        if (row.end !== screen.end) throw new Error('D04 外语遮罩端别与屏幕不符：' + row.domId);
        if (row.screenNodeId !== screen.nodeId) throw new Error('D04 外语遮罩屏幕身份与状态不符：' + row.domId);
        const findingId = 'D04:' + screen.domId + ':' + caseId + ':' + row.domId + ':foreign-lang-excluded';
        const trace = report.findings.find((item) => item.id === findingId);
        if (!trace || trace.check !== 'D04' || trace.status !== 'n_a'
          || !same(trace.detail, { nodeId: row.nodeId, role: row.role, langs: row.langs,
            baseLanguage: row.baseLanguage, screenNodeId: row.screenNodeId, rect: row.rect, reason: row.reason })) {
          throw new Error('D04 外语遮罩缺对应 n_a 留痕：' + row.domId);
        }
      }
      const foreignEntriesFor = (binding) => foreignRows.map((row) => ({ rect: row.rect,
        evidence: { binding, kind: 'designer-confirmed', domId: row.domId, digest: row.digest,
          reason: row.reason, nodeId: row.nodeId, langs: row.langs, baseLanguage: row.baseLanguage } }));
      const fullForeign = foreignEntriesFor(full[0].binding);
      const masks = panel ? [] : [...approvals.map(({ domId, rect, digest }) => ({ rect, evidence:{ binding:full[0].binding, kind:'designer-confirmed', domId, digest } })), ...fullForeign];
      const localExpected = (pixel) => foreignRows.filter((row) => pixel.region && rectIntersects(row.rect, pixel.region))
        .map((row) => ({ rect: row.rect, evidence: { binding: pixel.binding, kind: 'designer-confirmed', domId: row.domId,
          digest: row.digest, reason: row.reason, nodeId: row.nodeId, langs: row.langs, baseLanguage: row.baseLanguage } }));
      if (!same(full[0].designMasks ?? [],masks)
        || pixels.some((pixel) => pixel !== full[0] && !same(pixel.designMasks ?? [], localExpected(pixel)))
        || !approvals.every((approval) => log.findings.some((row) => row.id === 'D04:' + screen.domId + ':' + caseId + ':' + approval.domId + ':designer-confirmed'
          && row.status === 'pass' && same(row.detail, { ...approval, edges:targetRegion(meta,screen,
            meta.nodes.find((node) => node.domId === approval.domId),full[0].viewport).edges })))) throw new Error('D04 设计确认缺精确同版证据');
      for (const module of criticalModules(meta, screen, state)) {
        if (hidden.some((row) => row.control === module.domId) || (!panel && approvals.some((approval) => approval.domId === module.domId))) continue;
        if (hasHiddenPaginationEvidence(log.findings, { end:screen.end, screen:screen.domId, caseId }, module.domId, config?.actions?.[module.domId])) continue;
        const visible = caseTargetRegion(meta, state, module, full[0].viewport);
        if (!visible) {
          if (!log.findings.some((row) => row.id === 'D04:' + module.domId + ':' + caseId + ':offscreen'
            && row.status === 'n_a' && typeof row.detail === 'string' && row.detail.trim())) {
            throw new Error('D04 视口外关键模块缺显式记录：' + module.domId);
          }
          continue;
        }
        if (!pixels.some((pixel) => pixel.domId === module.domId && same(pixel.viewport, full[0].viewport)
          && same(pixel.region, visible.region))) throw new Error('D04 缺完整局部证据：' + module.domId);
      }
    }
}
