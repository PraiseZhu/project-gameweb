import { allNodesOf } from '../../../figma-naming/tool/src/inventory.mjs';
import { viewportRail } from '../viewport-layout.mjs';
import { indicatorSources } from './indicator-reference.mjs';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { compareOnePage } from '../../../stop1-figma-pixel/tool/src/one-page-pixel.mjs';
import { endFile, byteDigest, checkHandoff, PACK_FILES } from '../handoff-check.mjs';
import { sha256Hex, strictIsoTime } from '../canonical.mjs';
import { checkPage } from '../c-page-check.mjs';
import { buildStageRecord } from '../stage-record.mjs';
import { auditStatic, finding, usesData } from './static-audit.mjs';
import { auditObligations, auditSource, definitionEvidencePaths, handoffObligations } from './source-audit.mjs';
import { auditBrowser, planFullscreenDialogs } from './browser-audit.mjs';
import { reachableModalIds } from './overlay-reference.mjs';
import { assertSeparated, CHECKS, inputBinding, readRegular, REPORT, SINGLE_PAGE, summarizeChecks } from './evidence.mjs';
import { runRepairLoop } from './repair-loop.mjs';
import { criticalModules, foreignLangExcludedMasks, pixelScope, targetRegion } from './pixel-scope.mjs';
import { hasPagingResult, pagingKey, requiredPaging, requiredTouchPaging } from './pagination-audit.mjs';
import { approvedDesignRegions, verifyDesign } from '../c-patch-design.mjs';
import { verifyLinkProof } from '../c-patch-links.mjs';
import { verifyDeltaConflicts } from '../c-patch-conflict.mjs';
import { verifyLeaves } from '../c-patch-leaves.mjs';
import { verifyFontProof } from '../c-patch-fonts.mjs';
import { assertNavigationRegions } from './navigation-reference.mjs';
import { checkedReferences } from './references.mjs';
import { verifyInstanceReferences } from '../c-references.mjs';

const json = (value) => Buffer.from(JSON.stringify(value, null, 2) + '\n');

const REQUIRED_WAIVER_KEYS = ['target', 'reason', 'decidedBy', 'decidedAt'];
const rectIntersects = (a, b) => a[0] < b[0] + b[2] && a[0] + a[2] > b[0] && a[1] < b[1] + b[3] && a[1] + a[3] > b[1];

export function applyWaiver(waiver, findings, pixels) {
  if (!waiver || typeof waiver !== 'object' || Array.isArray(waiver)) throw new Error('豁免必须是对象');
  for (const key of REQUIRED_WAIVER_KEYS) {
    if (typeof waiver[key] !== 'string' || !waiver[key].trim()) throw new Error('豁免缺必填字段：' + key);
  }
  if (!strictIsoTime(waiver.decidedAt)) {
    throw new Error('豁免 decidedAt 必须是严格 ISO 时间（带时区、字段不得被归一）');
  }
  // 三点证明缺一不可（用户决办原文要件）。
  if (waiver.geometryAligned !== true || !Number.isFinite(waiver.geometryMaxErrorPx) || waiver.geometryMaxErrorPx > 0.5) {
    throw new Error('豁免缺几何对齐证明（geometryAligned + geometryMaxErrorPx ≤ 0.5）：' + waiver.target);
  }
  if (waiver.rasterizationDifference !== true) throw new Error('豁免缺光栅差异来源证明：' + waiver.target);
  if (waiver.previewFlagRequired !== true) throw new Error('豁免缺预览页显著标注承诺：' + waiver.target);
  // reason 必须实质说明三点，不接受空套话。
  const reason = String(waiver.reason);
  if (reason.length < 40 || !/光栅|Figma|Chrome/.test(reason) || !/用户|人/.test(reason)) {
    throw new Error('豁免 reason 必须说明几何对齐、光栅差异来源与用户确认：' + waiver.target);
  }
  const id = 'D04:' + waiver.target;
  const target = findings.find((row) => row.id === id);
  if (!target) throw new Error('豁免目标不存在：' + id);
  if (target.status !== 'fail') throw new Error('豁免目标不是 fail，不需要豁免：' + id + '（' + target.status + '）');
  const geometryKey = 'D04:' + waiver.target + ':geometry';
  if (findings.some((row) => row.id === geometryKey && row.status === 'fail')) {
    throw new Error('豁免目标几何核验失败，不允许豁免：' + id);
  }
  // 已人工复核状态（A-v1.24 A16）：reviewedBy/reviewedAt 成对可选，
  // 标明差异已被人在 QA 预览页核过。两者缺其一即拒绝，时间不合法同样拒绝；
  // 未复核豁免照旧显示醒目红色横幅，复核不能靠缺省偷偷发生。
  const hasReviewedBy = typeof waiver.reviewedBy === 'string' && waiver.reviewedBy.trim();
  const hasReviewedAt = typeof waiver.reviewedAt === 'string' && waiver.reviewedAt.trim();
  if (Boolean(hasReviewedBy) !== Boolean(hasReviewedAt)) {
    throw new Error('豁免复核标记 reviewedBy/reviewedAt 必须成对出现：' + waiver.target);
  }
  if (hasReviewedAt && !strictIsoTime(waiver.reviewedAt)) {
    throw new Error('豁免 reviewedAt 必须是严格 ISO 时间（带时区、字段不得被归一）');
  }
  const marker = {
    kind: 'manual-waiver-with-reason',
    reason,
    decidedBy: waiver.decidedBy.trim(),
    decidedAt: waiver.decidedAt.trim(),
    geometryMaxErrorPx: waiver.geometryMaxErrorPx,
    previewFlagRequired: true,
    originalStatus: 'fail',
    ...(hasReviewedBy ? { reviewedBy: waiver.reviewedBy.trim(), reviewedAt: waiver.reviewedAt.trim() } : {}),
    artifacts: target.detail && typeof target.detail === 'object' ? { ...target.detail } : undefined,
  };
  const [screenId, caseId, domId] = waiver.target.split(':');
  const pixel = pixels.find((item) => item.screenId === screenId && item.caseId === caseId && item.domId === domId);
  if (!pixel) throw new Error('豁免目标缺像素报告：' + id);
  pixel.status = 'pass';
  pixel.waiver = { ...marker };
  target.status = 'pass';
  target.detail = { ...(typeof target.detail === 'object' && target.detail ? target.detail : {}), waiver: { ...marker } };
}

export const notRunOf = (findings) => CHECKS.filter((check) => findings.some((row) => row.check === check && row.status === 'not_run'))
  .map((check) => ({ check, targets: [...new Set(findings.filter((row) => row.check === check && row.status === 'not_run').map((row) => row.target.split(':').slice(0, 2).join(':')))].slice(0, 8) }));

export function resolveActionHostModal(meta, actionId) {
  const nodes = meta?.nodes ?? [];
  const domId = actionId.endsWith('-toggle') ? actionId.slice(0, -'-toggle'.length) : actionId;
  const start = nodes.find((row) => row.domId === domId) ?? nodes.find((row) => row.domId === actionId);
  if (!start) return null;
  const end = start.end;
  const sameEnd = (predicate) => nodes.find((row) => row.end === end && predicate(row));
  const visited = new Set();
  const queue = [start];
  while (queue.length) {
    const current = queue.shift();
    if (!current) continue;
    const key = current.domId ?? current.nodeId;
    if (key && visited.has(key)) continue;
    if (key) visited.add(key);
    if (current.role === 'modal') return current;
    const ancestorModal = (current.ancestors ?? [])
      .map((nodeId) => sameEnd((row) => row.nodeId === nodeId && row.role === 'modal'))
      .filter(Boolean)
      .at(-1);
    if (ancestorModal) return ancestorModal;
    if (typeof current.scope === 'string' && current.scope.startsWith('modal:')) {
      const scopeId = current.scope.slice('modal:'.length);
      const scopeModal = sameEnd((row) => row.nodeId === scopeId && row.role === 'modal');
      if (scopeModal) return scopeModal;
    }
    // 严格优先无歧义 domId 指针，禁止先用裸 nodeId 跨 scope 猜宿主。
    const directOwners = [];
    if (current.panelOwnerDomId) {
      const owner = sameEnd((row) => row.domId === current.panelOwnerDomId);
      if (owner) directOwners.push(owner);
    }
    const container = current.hiddenOverlay?.container;
    if (typeof container === 'string' && container) {
      const containerBase = container.endsWith('-expanded') ? container.slice(0, -'-expanded'.length) : container;
      const owner = sameEnd((row) => row.domId === container)
        ?? (containerBase !== container ? sameEnd((row) => row.domId === containerBase) : null);
      if (owner) directOwners.push(owner);
    }
    const opener = current.hiddenOverlay?.opener;
    if (typeof opener === 'string' && opener) {
      const openerBase = opener.endsWith('-toggle') ? opener.slice(0, -'-toggle'.length) : opener;
      const openerNode = sameEnd((row) => row.domId === openerBase || row.domId === opener);
      if (openerNode) directOwners.push(openerNode);
    }
    if (directOwners.length) {
      queue.push(...directOwners);
      continue;
    }
    const ownerNodeId = current.hiddenOverlay?.ownerNodeId;
    if (ownerNodeId) {
      const candidates = nodes.filter((row) => row.end === end && row.nodeId === ownerNodeId);
      if (candidates.length === 1) {
        queue.push(candidates[0]);
      } else if (candidates.length > 1) {
        const byDomId = current.domId
          ? candidates.filter((row) => row.domId && current.domId.includes(row.domId))
          : [];
        if (byDomId.length === 1) {
          queue.push(byDomId[0]);
        } else if (typeof current.scope === 'string' && current.scope && !current.scope.startsWith('component-set:')) {
          const byScope = candidates.filter((row) => row.scope === current.scope);
          if (byScope.length === 1) queue.push(byScope[0]);
          else return null;
        } else {
          // 多候选无法唯一定位时保守返回 null，不误判可达动作 n_a。
          return null;
        }
      }
    }
  }
  return null;
}

export function actionCoverageFindings(meta, config, existingFindings = [], expectedPaging = []) {
  const out = [];
  const supported = ['go-section', 'next-section', 'open-modal', 'open-menu', 'toggle-menu', 'close-modal', 'close-menu',
    'menu-select', 'next-page', 'previous-page', 'open-link', 'show-target', 'hide-target', 'set-state', 'toggle-state', 'copy-text', 'play-video'];
  for (const [id, action] of Object.entries(config?.actions ?? {})) {
    const covered = ['next-page', 'previous-page'].includes(action.type) ? expectedPaging.some((row) => row.actionId === id)
      : existingFindings.some((row) => row.detail?.actionId === id);
    if (!supported.includes(action.type) || !covered) {
      const host = resolveActionHostModal(meta, id);
      const reachable = !host || reachableModalIds(meta, config, null, host.end).has(host.domId);
      out.push(reachable
        ? finding('D08', id + ':action', 'not_run', '未能进入并实测已声明动作：' + action.type)
        : finding('D08', id + ':action', 'n_a', '所在弹层没有打开它的动作，控件不可达：' + host.domId));
    }
  }
  return out;
}
async function auditRound(options, round) {
  const { pack, scopeVersion, expectVersion, out } = options;
  const product = checkPage({ pack, scopeVersion, expectVersion });
  if (!product.ok) throw new Error(product.reason);
  const meta = product.manifest;
  const root = mkdtempSync(join(out, 'c3-check-'));
  const evidence = {};
  const write = (path, bytes) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), bytes, { flag: 'wx' });
    evidence[path] = { bytes: bytes.length, sha256: byteDigest(bytes) };
    return path;
  };
  const { results: findings, config, manifest } = auditStatic(pack, meta);
  const tweaks = meta.c4?.designDigest ? verifyDesign(meta, options.patchSource?.design) : [];
  let samples;
  let obligationBytes;
  let obligations;
  let motionSkipped = [];
  let fileVersion;
  let referenceInventories;
  let referenceContract = null;
  let referenceHandoff;
  if (options.handoffPack) {
    const checked = checkHandoff({ pack: options.handoffPack, expectVersion: meta.b3.version, scopeVersion, consumerContract: options.consumerContract }, { includePayloads: true });
    if (checked.ok && checked.manifestSha256 === meta.b3.digest) {
      verifyInstanceReferences(meta,checked);
      referenceHandoff=checked;
      fileVersion = checked.manifest.scope.fileVersion;
      referenceInventories = Object.fromEntries(checked.ends.map(end => [end,JSON.parse(checked.payloads.get(endFile(end))).inventory]));
      referenceContract = JSON.parse(checked.payloads.get(PACK_FILES.dataContract));
      if (meta.obligations || checked.payloads.has(PACK_FILES.obligations)) obligationBytes = handoffObligations(checked);
      motionSkipped = JSON.parse(checked.payloads.get(PACK_FILES.todos)).filter((row) => row.kind === 'motion-skipped');
      samples = JSON.parse(checked.payloads.get(PACK_FILES.samples)).samples;
      findings.push(finding('D02', 'handoff-binding', 'pass', { version: checked.version, digest: checked.manifestSha256 }));
      let revised = [];
      let retained = [];
      if (meta.c4?.deltaDigest) {
        const { delta, material } = options.patchSource ?? {};
        const { version, ...body } = material ?? {};
        const changes = delta?.manifest?.affectedAssets;
        const materialDigest = meta.c4.deltaMaterialDigest ?? meta.c4.materialDigest;
        if (!delta?.ok || meta.c4.deltaDigest !== delta.manifestSha256 || materialDigest !== sha256Hex(material)
          || version !== sha256Hex(body) || material.delta.version !== delta.manifest.version
          || material.delta.digest !== delta.manifestSha256 || material.source.fileVersion !== delta.manifest.source.fileVersion
          || material.source.fileKey !== checked.manifest.scope.fileKey || changes.length !== material.assets.length
          || !material.assets.every((asset) => changes.some((item) => item.end === asset.end && item.nodeId === asset.nodeId
            && item.visualFingerprint === asset.visualFingerprint))) {
          throw new Error('C4 局部素材缺同版来源证明');
        }
        ({ revised,retained } = verifyDeltaConflicts(meta,delta.manifest,material,manifest));
        if (!revised.every((asset) => manifest.assets.some((item) => item.end === asset.end && item.nodeId === asset.nodeId
          && item.visualFingerprint === asset.visualFingerprint && item.sha256 === asset.sha256))) throw new Error('C4 换图与材料不符');
        findings.push(finding('D06', 'patch-source', 'pass', { delta:meta.c4.deltaDigest, material:materialDigest }));
        if (material.links) verifyLinkProof(config,delta.manifest,material.links);
        if (material.leaves) verifyLeaves(meta,delta.manifest,material.leaves);
        if (material.fonts) verifyFontProof(manifest,delta.manifest,material.fonts);
      }
      findings.push(...auditSource(checked, meta, manifest, [...revised,...retained], meta.c4?.deltaDigest ? options.patchSource.material.leaves : []));
    } else findings.push(finding('D02', 'handoff', 'not_run', checked.message ?? 'B3 不属于这份 C2'));
  } else findings.push(finding('D02', 'handoff', 'not_run', '需要同版 B3 清单独立对账，不能仅凭 C2 追溯自证'));
  let references = [];
  try { references = checkedReferences(options.references, options.referencesSha256, meta, pack, findings, tweaks, fileVersion, config, referenceInventories, JSON.parse(obligationBytes ?? 'null'), referenceHandoff?.payloads?.has(PACK_FILES.translations) ? JSON.parse(referenceHandoff.payloads.get(PACK_FILES.translations)) : null); }
  catch (error) { findings.push(finding('D04', 'references', 'not_run', error.message)); }
  let navigationSelection;
  const navigationCases=references.filter(item=>item.navigationSelection);
  const captureNavigation=new Map();
  if (navigationCases.length) {
    const manifest=readRegular(options.handoffPack,'manifest.json');
    if (byteDigest(manifest)!==meta.b3.digest) throw new Error('检查期间 B3 导航来源发生改变');
    navigationSelection={
      indexSha256:options.referencesSha256,
      manifest:write('navigation/b3-manifest.json',manifest),
      inventories:Object.fromEntries([...new Set(navigationCases.map(item=>item.end))].map(end=>[end,
        write('navigation/inventory-'+end+'.json',referenceHandoff.payloads.get(endFile(end)))])),
      cases:navigationCases.map(item=>{
        const copied=new Map(),res=dirname(resolve(options.references));
        const save=row=>{
          if (!copied.has(row.path)) {
            const bytes=readRegular(res,row.path);
            if (byteDigest(bytes)!==row.sha256) throw new Error('检查期间导航源图发生改变');
            copied.set(row.path,write('navigation/'+item.domId+'/'+item.caseId+'/'+copied.size+'.png',bytes));
          }
          return {...row,path:copied.get(row.path)};
        };
        const original=item.navigationSelection;
        const proof={...original,source:save(original.source),
          plans:original.plans.map(({before,after,...plan})=>({...plan,before:before.map(save),after:after.map(save)}))};
        captureNavigation.set(item,{digest:sha256Hex(proof),plans:proof.plans});
        return {screenId:item.domId,caseId:item.caseId,viewport:item.viewport,proof};
      }),
    };
  }
  let indicatorEvidence;
  const indicatorCases=references.filter(item=>item.indicatorEvidence);
  const captureIndicators=new Map();
  if (indicatorCases.length) {
    const manifest=readRegular(options.handoffPack,'manifest.json');
    if (byteDigest(manifest)!==meta.b3.digest) throw new Error('检查期间 B3 指示条来源发生改变');
    indicatorEvidence={
      indexSha256:options.referencesSha256,manifest:write('indicator/b3-manifest.json',manifest),
      inventories:Object.fromEntries([...new Set(indicatorCases.map(item=>item.end))].map(end=>[end,
        write('indicator/inventory-'+end+'.json',referenceHandoff.payloads.get(endFile(end)))])),
      cases:indicatorCases.map(item=>{
        const proof=structuredClone(item.indicatorEvidence);
        const copied=new Map(), directory=dirname(resolve(options.references));
        for (const row of indicatorSources(proof)) {
          if (!copied.has(row.path)) {
            const bytes=readRegular(directory,row.path);
            if (byteDigest(bytes)!==row.sha256) throw new Error('检查期间指示条源图发生改变');
            copied.set(row.path,write('indicator/'+item.domId+'/'+item.caseId+'/'+copied.size+'.png',bytes));
          }
          row.path=copied.get(row.path);
        }
        captureIndicators.set(item,{digest:sha256Hex(proof),plans:proof.plans});
        return {screenId:item.domId,caseId:item.caseId,viewport:item.viewport,proof};
      }),
    };
  }
  const sourceRails=referenceInventories ? Object.entries(referenceInventories).flatMap(([end,inventory])=>{
    const nodes=allNodesOf(inventory).filter(node=>node.designVisible!==false && node.visible!==false);
    return nodes.flatMap(node=>{
      const host=nodes.find(row=>node.scope===row.scope && node.parentId===row.id && row.role==='sec');
      const edge=viewportRail(node,host);
      if (!edge) return [];
      const screen=meta.nodes.find(row=>row.end===end && row.nodeId===host.id && row.role==='sec');
      const rail=meta.nodes.find(row=>row.end===end && row.nodeId===node.id && row.module===host.id);
      if (!screen || !rail || rail.viewportRail!==edge) {
        findings.push(finding('D07',end+':rail:'+node.id,'fail','同版通栏缺定位投影'));
        return [];
      }
      return [{end,screen:screen.domId,domId:rail.domId,edge}];
    });
  }) : [];
  let browser = { results: [], screenshots: [], environment: null };
  const foreignLangMasks = [];
  try {
    browser = await auditBrowser({ root: join(pack, 'page'), meta, config, manifest, samples, referenceCases: references, sourceRails, sourceInventories: referenceInventories, dataContract: referenceContract, obligations: obligationBytes ? JSON.parse(obligationBytes) : null,
      g1: options.g1Gate === true,
      g2TargetLanguages: options.g2Gate === true
        ? (referenceHandoff?.manifest?.scope?.languages ?? []).filter((language) => language !== meta.baseLanguage)
        : null,
      designDialogs: planFullscreenDialogs(referenceInventories ?? {}, meta.baseLanguage),
      capture: async (item, screenshot, readiness, diagnostics) => (await Promise.all([{ domId: item.panelDomId ?? item.domId, region: null }, ...item.local.filter((target) =>
        item.panelSize || !item.approved.some((approval) => approval.domId === target.domId))].map(async (target) => {
        try {
        const nav=captureNavigation.get(item);
        const indicator=captureIndicators.get(item);
        const ready={...readiness,...(nav ? {navigationSelection:nav.digest} : {}),...(indicator ? {indicatorEvidence:indicator.digest} : {})};
        if (indicator) assertNavigationRegions(indicator.plans,[...ready.liveText.map(row=>row.rect),...item.approved.map(row=>row.rect)]);
        if (nav) assertNavigationRegions(nav.plans,[...ready.liveText.map(row=>row.rect),...item.approved.map(row=>row.rect)]);
        const binding = sha256Hex({ page: meta.version, index: options.referencesSha256, scopeVersion, screen: item.domId, state: item.caseId, target: target.domId, ready });
        // live 文本遮罩同时适用于整屏和关键局部复比：参考图是 Figma 轮廓文字，
        // 浏览器是 live 排版，两者光栅不可逐像素一致（issue #231-4）。遮罩矩形
        // 为整屏坐标，compareOnePage 在局部复比时平移进裁剪框并拒绝跨区域遮罩。
        const textMasks = item.panelSize ? [] : ready.liveText.map((proof) => ({ rect: proof.rect,
          evidence: { binding, kind: 'live-text', result: 'pass', domId: proof.domId, digest: sha256Hex(proof) } }));
        // ownTextDomIds：区域目标自身后代 live 文本——结构上不可逐像素比较，不计外来遮罩
        // 面积上限（issue #231-4；满文字小按钮本就无法做文字像素核验，责任由 D02/字体承接）。
        const targetMeta = target.domId !== item.domId
          ? meta.nodes.find((row) => row.domId === target.domId && row.end === item.end) : null;
        // issue #251：弹窗整帧复比时，弹窗后代的 live 文本同为「区域自身文字」——
        // 弹窗本来就以文字为主（预约条款/表单），按外来遮罩计 40% 上限会把合法
        // 文字对话框整块打成 not_run。责任承接与区域复比相同：liveTextProof 验证
        // + 元素盒几何核验 + D02/字体。
        const overlayHost = item.overlayId
          ? meta.nodes.find((row) => row.domId === item.overlayId && row.end === item.end) : null;
        const ownTextDomIds = targetMeta
          ? meta.nodes.filter((row) => row.end === item.end && row.text?.trim() && (row.ancestors ?? []).includes(targetMeta.nodeId))
              .map((row) => row.domId)
          : overlayHost
            ? meta.nodes.filter((row) => row.end === item.end && row.text?.trim() && (row.ancestors ?? []).includes(overlayHost.nodeId))
                .map((row) => row.domId)
            : [];
        const screenRow = item.panelSize ? null : meta.nodes.find((row) => row.end === item.end && row.role === 'sec' && row.domId === item.domId);
        const foreignMasks = screenRow && referenceInventories?.[item.end]
          ? foreignLangExcludedMasks(meta, screenRow, referenceInventories[item.end], item.viewport) : [];
        if (target.domId === (item.panelDomId ?? item.domId) && !item.panelSize && foreignMasks.length) {
          for (const entry of foreignMasks) {
            const reportEntry = { end: item.end, screenId: screenRow.domId, screenNodeId: screenRow.nodeId, caseId: item.caseId, domId: entry.domId,
              nodeId: entry.nodeId, role: entry.role, langs: entry.langs, baseLanguage: entry.baseLanguage,
              rect: entry.rect, digest: entry.digest, reason: entry.reason };
            if (!foreignLangMasks.some((row) => JSON.stringify([row.end, row.screenId, row.caseId, row.domId]) === JSON.stringify([reportEntry.end, reportEntry.screenId, reportEntry.caseId, reportEntry.domId]))) foreignLangMasks.push(reportEntry);
            const findingId = 'D04:' + screenRow.domId + ':' + item.caseId + ':' + entry.domId + ':foreign-lang-excluded';
            if (!findings.some((row) => row.id === findingId)) findings.push(finding('D04', screenRow.domId + ':' + item.caseId + ':' + entry.domId + ':foreign-lang-excluded', 'n_a', {
              nodeId: entry.nodeId, role: entry.role, langs: entry.langs, baseLanguage: entry.baseLanguage,
              screenNodeId: screenRow.nodeId, rect: entry.rect, reason: entry.reason }));
          }
        }
        const foreignDesignMasks = item.panelSize ? [] : foreignMasks
          .filter((entry) => !target.region || rectIntersects(entry.rect, target.region))
          .map((entry) => ({ rect: entry.rect, evidence: { binding, kind: 'designer-confirmed', domId: entry.domId,
            digest: entry.digest, reason: entry.reason, nodeId: entry.nodeId, langs: entry.langs, baseLanguage: entry.baseLanguage } }));
        const designMasks = [
          ...(target.region || item.panelSize ? [] : item.approved.map(({ domId, rect, digest }) => ({ rect,
            evidence: { binding, kind: 'designer-confirmed', domId, digest } }))),
          ...foreignDesignMasks,
        ];
        return { ...await compareOnePage({ reference: item.reference, screenshot, region: target.region,
          referenceSha256: item.sha256, viewport: item.viewport, imageSize:item.panelSize, textMasks, designMasks, binding, ownTextDomIds,
          write: (name, bytes) => write('pixels/' + item.domId + '/' + item.caseId + '/' + target.domId + '/' + name, bytes) }),
        domId: target.domId, caseId: item.caseId, screenId: item.domId, viewport: item.viewport, region: target.region, ready,
          ...(item.evidenceType ? { evidenceType:item.evidenceType } : {}) };
        } catch (error) {
          diagnostics.push(finding('D04',item.domId + ':' + item.caseId + ':' + target.domId + ':compare','not_run',error.message));
          return null;
        }
      }))).filter(Boolean) });
    findings.push(...browser.results, ...browser.screenshots.map((item) => finding('D04', item.screenId + ':' + item.caseId + ':' + item.domId, item.status, item.artifacts)));
  } catch (error) {
    findings.push(finding('D01', 'chromium', 'not_run', error.message));
  }
  if (browser.environment && config && !usesData(config)) findings.push(finding('D09', 'bindings', 'n_a', '集中配置无数据绑定'));
  if (browser.environment && !meta.nodes.some((row) => row.text?.trim()) && !manifest.fonts.length) {
    findings.push(finding('D05', 'live-text', 'n_a', '设计未声明原生文案或字体'));
  }
  if (browser.environment && config && !Object.keys(config.actions).length && !meta.tabBindings.length
      && !meta.nodes.some((row) => row.role === 'carousel') && meta.nodes.filter((row) => row.role === 'sec').length === meta.ends.length
      && !findings.some((row) => row.check === 'D08')) findings.push(finding('D08', 'controls', 'n_a', '本页每端仅一屏，无动作、TAB 或轮播'));
  const pagingSamples = (samples ?? []).filter((sample) => sample.testData === true).map((sample) => ({ id:sample.id,
    ...(sample.coverage?.ends ? { ends:Object.keys(sample.coverage.ends) } : {}) }));
  const expectedPaging = requiredPaging(meta, config, pagingSamples);
  for (const scope of expectedPaging) if (!hasPagingResult(browser.results, scope)) {
    findings.push(finding('D08', pagingKey(scope) + ':pagination-coverage', 'not_run', scope));
  }
  findings.push(...actionCoverageFindings(meta, config, findings, expectedPaging));
  for (const { owner,sampleId } of requiredTouchPaging(meta,config,samples)) {
    const target=owner + ':touch:' + sampleId;
    if (!findings.some((row) => row.check === 'D08' && row.target === target)) {
      findings.push(finding('D08', target + ':continuous', 'not_run', '有适用翻页，但缺真实触摸连续轨道证据'));
    }
  }
  for (const [id, binding] of Object.entries(config?.bindings ?? {})) {
    if (['list','slots'].includes(binding.data?.kind) && !findings.some((row) => row.check === 'D09' && row.target.startsWith(id + ':presentation:'))) {
      findings.push(finding('D09', id + ':presentation', 'not_run', '缺可运行的同版数据样例或产品节点'));
    }
    if (binding.fields?.field?.target === 'image' && !findings.some((row) => row.check === 'D11' && row.target.startsWith(id + ':fallback:'))) {
      findings.push(finding('D11', id + ':fallback', 'not_run', '缺可实跑的当前图绑定与离网失败样例'));
    }
  }
  if (config?.components?.backgroundVideo?.src) findings.push(finding('D11', 'video', 'not_run', '尚缺已配置视频的异常和再入场场景'));
  if (obligationBytes) {
    try {
      const proof = auditObligations(obligationBytes,meta,config,browser.results,referenceInventories);
      obligations = {source:write('obligations.json',obligationBytes),proof};
      const paths = definitionEvidencePaths(obligationBytes,proof);
      if (paths) {
        const manifest = readRegular(options.handoffPack,'manifest.json');
        if (byteDigest(manifest) !== meta.b3.digest) throw new Error('检查期间 B3 指示条定义来源发生改变');
        write(paths.manifest,manifest);
        for (const [end,path] of Object.entries(paths.inventories)) write(path,referenceHandoff.payloads.get(endFile(end)));
        obligations.definitionEvidence = paths;
      }
      for (const entry of proof) {
        findings.push(finding('D13','obligation:'+entry.id,entry.status,
          entry.status === 'n_a' ? (entry.reason || 'B3 确认不适用') : entry));
      }
    } catch (error) { findings.push(finding('D13','obligations','fail',error.message)); }
  } else {
    findings.push(finding('D13','obligations','not_run','缺已核验 B3 的独立义务清单'));
  }
  // manual-waiver-with-reason 官方通道（issue #231 决办）：豁免必须逐条绑定 D04 像素
  // fail 目标，三点证明齐——几何误差 ≤0.5px（geometryAligned）、差异来源为
  // Figma 与 Chrome 光栅差异（rasterizationDifference）、预览页显著标注由人复核
  // （previewFlagRequired）——且用户确认（decidedBy/decidedAt）。豁免不改变实测量，
  // 只改判定；详情保留 originalStatus 与 diff 图路径供复核。
  let waiverEvidence;
  if (options.waivers?.length) {
    // 同一 target 重复行直接拒绝（写入端与验收端同口径，A16 复审加固）：
    // 重复意味着复核状态可能冲突，不能静默只生效一行。
    const targets = options.waivers.map((row) => row?.target);
    if (new Set(targets).size !== targets.length) throw new Error('豁免清单存在重复 target，拒绝写入');
    for (const waiver of options.waivers) {
      applyWaiver(waiver, findings, browser.screenshots);
    }
    waiverEvidence = { source: write('waivers.json', json(options.waivers)) };
  }
  for (const check of CHECKS.slice(0, -1)) if (!findings.some((row) => row.check === check)) findings.push(finding(check, 'coverage', 'not_run', '缺适用场景或实跑证据'));
  const problems = findings.filter((row) => !['pass', 'n_a'].includes(row.status));
  findings.push(finding('D13', 'coverage', problems.length ? 'fail' : 'pass', { unresolved: problems.map((row) => row.id) }));
  write('browser-log.json', json({ environment: browser.environment, findings: browser.results }));
  if (meta.c4 && options.patchSource?.patchMeta) write('c4-patch-meta.json', json(options.patchSource.patchMeta));
  const current = checkPage({ pack, scopeVersion, expectVersion });
  if (!current.ok) throw new Error('检查期间成品改变：' + current.reason);
  const notRun = notRunOf(findings);
  // 外语分流弹窗核验义务（issue #251 后续批）：C3 已完成开层/懒加载/几何结构核验，
  // 像素核验因基础语言页缺外语真实字形而移交 E。机器可核清单进报告体，
  // E 的 runEBuild/闭环闸必须逐条消费，缺一条即 build 失败，绝不允许静默跳过。
  const deferredOverlayProofs = browser.deferredOverlays ?? [];
  const body = { schema: 'onepage-c-single-page/v1', status: problems.length ? 'fail' : 'pass', notRun, round,
    ...(waiverEvidence ? { waivers: waiverEvidence } : {}),
    pageVersion: meta.version, scopeVersion, files: meta.files, findings, ...(obligations ? {obligations} : {}), ...(navigationSelection ? {navigationSelection} : {}), ...(indicatorEvidence ? {indicatorEvidence} : {}), ...(foreignLangMasks.length ? { foreignLangMasks } : {}), pagingSamples, motionSkipped, coverage: summarizeChecks(findings), evidence: { ...evidence }, pixels: browser.screenshots,
    ...(deferredOverlayProofs.length ? { deferredOverlayProofs } : {}), ...(browser.g1?.length ? { g1: browser.g1 } : {}) };
  const version = sha256Hex(body);
  write(REPORT, json({ ...body, version }));
  const stage = json(buildStageRecord({ stage: 'C', round: round + 1, inputs: inputBinding(meta),
    result: body.status, output: { kind: SINGLE_PAGE, version, path: REPORT, digest: evidence[REPORT].sha256 }, problems }));
  if (body.status === 'pass') options.beforePublish?.(join(root,'stage-record.json'),stage,{pagePack:pack,pageVersion:meta.version,scopeVersion});
  write('stage-record.json',stage);
  return { root, version, pageVersion: meta.version, status: body.status, notRun, findings, problems };
}

export async function runCCheck(options, { repair } = {}) {
  if (!options.pack || !options.out) throw new Error('缺 C2 成品或已存在的独立证据目录');
  const initial = { ...options, pack: realpathSync(options.pack), out: realpathSync(options.out) };
  return runRepairLoop({ initial, audit: (input, round) => {
    assertSeparated(input.pack, initial.out);
    return auditRound({ ...initial, pack: input.pack, expectVersion: input.expectVersion }, round);
  }, repair: repair && (async (context) => {
    const revised = await repair(context);
    if (!revised?.pack || !revised?.expectVersion) throw new Error('返修必须返回成品和版本，不得改验收范围');
    return { ...initial, pack: realpathSync(revised.pack), expectVersion: revised.expectVersion };
  }) });
}
