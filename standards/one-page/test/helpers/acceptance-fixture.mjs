// C3 正式验收的最小合成环境（checkSinglePageEntry / inspectAcceptance）：
// 一页一屏一按钮、一条 external-link 义务、一个被豁免的局部像素。
// 文件内容极简化，但摘要链（stage-record → report → evidence 字节摘要对账）
// 与真实管线逐字同构——任何一处 mutate 都会沿着 digest 链被发现，
// 这正是验收层要锁住的层。仅供测试使用。
import zlib from 'node:zlib';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { canonicalJson, sha256Hex } from '../../src/canonical.mjs';
import { byteDigest } from '../../src/handoff-check.mjs';
import { buildStageRecord } from '../../src/stage-record.mjs';
import { ASSET_MANIFEST, ASSET_SCHEMA } from '../../src/assets-manifest.mjs';
import { CHECKS, inputBinding, REPORT, SINGLE_PAGE, summarizeChecks } from '../../src/c-check/evidence.mjs';
import { PAGE_KIND, PAGE_META, PAGE_STAGE, PAGE_SCHEMA, pageInputs } from '../../src/c-page-check.mjs';
import { targetRegion } from '../../src/c-check/pixel-scope.mjs';
import { parameters } from '../../../stop1-figma-pixel/tool/src/one-page-pixel.mjs';
import { OBLIGATIONS_RULE, OBLIGATIONS_SCHEMA } from '../../src/obligations.mjs';

const hex = (byte) => Buffer.alloc(32, byte).toString('hex');

function png(width, height) {
  const scanline = height * (width * 4 + 1);
  const raw = Buffer.alloc(scanline);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 4 + 1) + 1;
    for (let x = 0; x < width; x++) raw.set([200, 200, 200, 255], row + x * 4);
  }
  const chunk = (type, data) => {
    const head = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    const name = Buffer.from(type, 'ascii');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(Buffer.concat([name, data])) >>> 0);
    return Buffer.concat([head, name, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6; // 8bit RGBA
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

export const VIEWPORT = { width: 1200, height: 675 };
export const TARGET = 'sec-a:default:btn-a';

function write(root, path, bytes) {
  const file = join(root, path);
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, bytes);
}

const jsonBytes = (value) => Buffer.from(JSON.stringify(value));

export function buildAcceptanceFixture(overrides = {}) {
  const root = mkdtempSync(join(tmpdir(), 'accept-fixture-'));
  const pack = join(root, 'product');
  const evidence = join(root, 'evidence');
  mkdirSync(evidence, { recursive: true });

  // ---- C2 成品包：单屏 3840x2160，一个 btn 节点（关键模块，需局部证据） ----
  const screenNode = { end: 'pc', role: 'sec', nodeId: 'n:screen', domId: 'sec-a', scope: 'page', designBox: { x: 0, y: 0, w: 3840, h: 2160 } };
  const btnNode = { end: 'pc', role: 'btn', nodeId: 'n:btn', domId: 'btn-a', module: 'n:screen', scope: 'page', designBox: { x: 400, y: 400, w: 400, h: 400 }, ancestors: ['n:screen'] };
  const nodes = [screenNode, btnNode];
  const config = {
    language: 'zh-CN', links: { site: 'https://example.test/' }, languageUrls: {}, social: {}, dataUrl: null,
    bindings: {}, actions: { 'btn-a': { type: 'open-link', key: 'site' } }, components: {},
  };
  const configJs = 'window.OnePageConfig = JSON.parse(' + JSON.stringify(JSON.stringify(config)) + ');\n';
  const mainJs = '(function(){})();\n';
  const html = '<!doctype html><html><head><meta charset="utf-8"><title>x</title></head><body>'
    + '<script src="js/config.js"></script><script src="js/main.js"></script></body></html>';
  const css = 'body{margin:0}\n';
  const manifestBody = {
    schema: ASSET_SCHEMA, baseLanguage: 'cn', assets: overrides.manifestAssets ?? [], fonts: overrides.manifestFonts ?? [], retained: overrides.manifestRetained ?? [],
    measurement: overrides.manifestMeasurement ?? { totalBytes: 0, warnings: [] },
    b3: { version: hex(1), scopeVersion: hex(2), manifestSha256: hex(3) },
  };
  const assetVersion = sha256Hex(manifestBody);
  const manifestJson = jsonBytes({ ...manifestBody, version: assetVersion });

  // obligations：一条 external-link 义务，合同 key site，主体就是按钮节点
  const obligationRow = {
    id: 'external-link:test', kind: 'external-link', end: 'pc', status: 'determined',
    basis: hex(9),
    subject: { id: 'n:btn', scope: 'page' },
    evidence: {},
    contract: { key: 'site', url: 'https://example.test/' },
  };
  const obligationRows = Array.isArray(overrides.obligationRows) ? overrides.obligationRows : [obligationRow];
  const obligationsBody = {
    schema: OBLIGATIONS_SCHEMA, ruleVersion: OBLIGATIONS_RULE,
    source: { scopeVersion: hex(2), fileVersion: 'fx', b1Version: null, b2Version: null, frozenPackSha256: null },
    obligations: obligationRows,
  };
  const obligationsJson = jsonBytes({ ...obligationsBody, digest: sha256Hex(obligationsBody) });

  const pageFiles = {
    'cn.html': html,
    'css/styles.css': css, 'css/mobile.css': css, 'css/locales.css': css,
    'js/config.js': configJs, 'js/main.js': mainJs, 'README.md': 'fixture\n', [ASSET_MANIFEST]: manifestJson.toString(),
    ...(overrides.extraPageFiles ?? {}),
  };
  const files = {};
  for (const [rel, content] of Object.entries(pageFiles)) {
    write(pack, 'page/' + rel, content);
    files['page/' + rel] = { bytes: Buffer.byteLength(content), sha256: byteDigest(Buffer.from(content)) };
  }
  const scopeVersion = hex(2);
  const c1 = { kind: 'c-assets', version: assetVersion, digest: byteDigest(manifestJson) };
  const metaBody = {
    schema: PAGE_SCHEMA, baseLanguage: 'cn', ends: ['pc'], scopeVersion,
    b3: { kind: 'b-handoff', version: hex(1), digest: hex(3) }, c1,
    obligations: { digest: sha256Hex(obligationsBody), version: OBLIGATIONS_RULE, sha256: byteDigest(obligationsJson) },
    nodes, tabBindings: [], files,
  };
  const pageVersion = sha256Hex(metaBody);
  const metaJson = jsonBytes({ ...metaBody, version: pageVersion });
  write(pack, PAGE_META, metaJson);
  write(pack, PAGE_STAGE, jsonBytes(buildStageRecord({
    stage: 'C', round: 1, inputs: pageInputs({ ...metaBody, version: pageVersion }), result: 'pass',
    output: { kind: PAGE_KIND, version: pageVersion, path: PAGE_META, digest: byteDigest(metaJson) },
  })));

  // ---- 证据：三图。整屏 1200x675（ref=actual 相同字节），按钮局部 125x125 ----
  const fullPng = png(VIEWPORT.width, VIEWPORT.height);
  const diffPng = png(VIEWPORT.width, VIEWPORT.height);
  const regionInfo = targetRegion({ ...metaBody, version: pageVersion }, screenNode, btnNode, VIEWPORT);
  const [rw, rh] = regionInfo.region.slice(2);
  const localPng = png(rw, rh);
  const localDiff = png(rw, rh);
  for (const [name, bytes] of Object.entries({
    'reference-full.png': fullPng, 'actual-full.png': fullPng, 'diff-full.png': diffPng,
    'reference-local.png': localPng, 'actual-local.png': localPng, 'diff-local.png': localDiff,
  })) write(evidence, name, bytes);

  const binding = hex(7);
  const engine = { name: 'pixelmatch', version: '6.0.0' };
  const mkPixel = ({ screenId, caseId, domId, region, referenceSha256, screenshotSha256, images }) => {
    const fingerprint = byteDigest(Buffer.from(JSON.stringify({
      engine, parameters, binding, viewport: VIEWPORT, region, referenceSha256, screenshotSha256, textMasks: [],
    })));
    return {
      screenId, caseId, domId, status: 'pass', fingerprint, engine, parameters, binding,
      viewport: VIEWPORT, region, referenceSha256, screenshotSha256, textMasks: [],
      effectivePixels: 1000, differingPixels: 0, artifacts: images,
    };
  };
  const fullPixel = mkPixel({
    screenId: 'sec-a', caseId: 'default', domId: 'sec-a', region: null,
    referenceSha256: byteDigest(fullPng), screenshotSha256: byteDigest(fullPng),
    images: { reference: 'reference-full.png', actual: 'actual-full.png', diff: 'diff-full.png' },
  });
  const baseWaiverMarker = {
    kind: 'manual-waiver-with-reason',
    reason: '几何对齐误差 ≤0.5px，差异来自 Figma 与 Chrome 光栅差异，用户确认人工豁免，预览页显著标注由人复核。',
    geometryMaxErrorPx: 0.5, originalStatus: 'fail', previewFlagRequired: true,
    decidedBy: 'user-via-orca-lead', decidedAt: '2026-12-10T09:00:00.000Z',
    artifacts: {},
  };
  // overrides.reviewed：三处一致的复核字段（基线用例）。overrides.findingReviewed / pixelReviewed
  // 可单独篡改 marker 制造对账不一致。overrides.inputReviewed 篡改输入清单。
  const reviewed = overrides.reviewed === undefined ? { reviewedBy: 'user', reviewedAt: '2026-12-10T12:00:00.000Z' } : overrides.reviewed;
  const findingReviewed = overrides.findingReviewed === undefined ? reviewed : overrides.findingReviewed;
  const pixelReviewed = overrides.pixelReviewed === undefined ? reviewed : overrides.pixelReviewed;
  const inputReviewed = overrides.inputReviewed === undefined ? reviewed : overrides.inputReviewed;
  const markerWith = (extra) => ({ ...baseWaiverMarker, ...extra });
  const findingMarker = markerWith(findingReviewed ?? {});
  const pixelMarker = markerWith(pixelReviewed ?? {});
  const localPixel = {
    ...mkPixel({
      screenId: 'sec-a', caseId: 'default', domId: 'btn-a', region: regionInfo.region,
      referenceSha256: byteDigest(localPng), screenshotSha256: byteDigest(localPng),
      images: { reference: 'reference-local.png', actual: 'actual-local.png', diff: 'diff-local.png' },
    }),
    waiver: pixelMarker,
  };
  const waiverInputRow = {
    target: TARGET,
    reason: baseWaiverMarker.reason,
    geometryAligned: true, geometryMaxErrorPx: 0.5, rasterizationDifference: true, previewFlagRequired: true,
    decidedBy: 'user-via-orca-lead', decidedAt: '2026-12-10T09:00:00.000Z',
    ...inputReviewed,
  };

  // findings：D01-D13 全覆盖；D04 含豁免行（pass）与其余 pass 行；log 需要 ≥1 行完全同构
  const findings = [];
  for (const check of CHECKS) findings.push({ id: check + ':coverage-row', check, target: 'coverage', status: 'pass', detail: {} });
  findings.push({ id: 'D02:handoff-binding', check: 'D02', target: 'handoff', status: 'pass', detail: {} });
  findings.push({ id: 'D04:' + TARGET, check: 'D04', target: TARGET, status: 'pass', detail: { waiver: findingMarker } });
  // D13 覆盖行：与 auditObligations 行逐字同构
  const obligationProof = Array.isArray(overrides.obligationProof) ? overrides.obligationProof
    : [{ id: obligationRow.id, basis: obligationRow.basis, status: 'pass', domIds: ['btn-a'], findings: ['D04:sec-a'] }];
  for (const proofRow of obligationProof) {
    findings.push({ id: 'D13:obligation:' + proofRow.id, check: 'D13', target: 'obligation:' + proofRow.id,
      status: proofRow.status, detail: proofRow.status === 'n_a' ? (proofRow.reason || 'B3 确认不适用') : proofRow });
  }
  findings.push({ id: 'D04:sec-a', check: 'D04', target: 'btn-a', status: 'pass', detail: { actionId: 'btn-a' } });
  if (Array.isArray(overrides.extraFindings)) findings.push(...overrides.extraFindings);

  write(evidence, 'obligations.json', obligationsJson);
  // overrides.extraWaiverRows：往清单追加行（例如同 target 的重复行，验收必须拒绝）。
  write(evidence, 'waivers.json', jsonBytes([waiverInputRow, ...(overrides.extraWaiverRows ?? [])]));
  const log = { environment: { chromium: 'synthetic' }, findings: [findings.find((row) => row.id === 'D04:sec-a')] };
  const logBytes = jsonBytes(log);
  write(evidence, 'browser-log.json', logBytes);

  const evidenceFiles = {};
  const body = {
    schema: 'onepage-c-single-page/v1', status: 'pass', notRun: [], round: 0,
    waivers: { source: 'waivers.json' },
    pageVersion, scopeVersion, files, findings,
    obligations: { source: 'obligations.json', proof: obligationProof },
    pagingSamples: [], coverage: summarizeChecks(findings),
    evidence: evidenceFiles, pixels: [fullPixel, localPixel],
  };
  // evidence 摘要对账：report.evidence 覆盖 files 列表——browser-log / waivers / obligations / 三图
  const evidenceFilesOnDisk = [
    'browser-log.json', 'waivers.json', 'obligations.json',
    'reference-full.png', 'actual-full.png', 'diff-full.png',
    'reference-local.png', 'actual-local.png', 'diff-local.png',
  ];
  for (const rel of evidenceFilesOnDisk) {
    const bytes = readFileSync(join(evidence, rel));
    evidenceFiles[rel] = { bytes: bytes.length, sha256: byteDigest(bytes) };
  }
  const reportVersion = sha256Hex(body);
  const reportJson = jsonBytes({ ...body, version: reportVersion });
  write(evidence, REPORT, reportJson);
  write(evidence, 'stage-record.json', jsonBytes(buildStageRecord({
    stage: 'C', round: 1, inputs: inputBinding({ ...metaBody, version: pageVersion }), result: 'pass',
    output: { kind: SINGLE_PAGE, version: reportVersion, path: REPORT, digest: byteDigest(reportJson) },
  })));
  return {
    root, pack, evidence,
    stageRecord: join(evidence, 'stage-record.json'),
    pageVersion, scopeVersion, checkVersion: reportVersion,
    metaBody: { ...metaBody, version: pageVersion },
  };
}

