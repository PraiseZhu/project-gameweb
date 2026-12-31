import { reviewReply } from '../src/review-reply.mjs';
// issue #306 回归：多语言 E/F 新增外语图片在 xdsite 重压轮次中的独立绑定与预算口径。
// 全部夹具、域名、路径与文案均为本地合成，不含任何真实业务或美术素材。
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runAScope } from '../src/a-scope.mjs';
import { runBExtract } from '../src/b-extract.mjs';
import { runBAnswer } from '../src/b-answer.mjs';
import { runBSupplement } from '../src/b-supplement.mjs';
import { runBHandoff } from '../src/b-handoff.mjs';
import { runCAssets } from '../src/c-assets.mjs';
import { runCGenerate } from '../src/c-page-generate.mjs';
import { CHECKS, inputBinding, REPORT, SINGLE_PAGE, summarizeChecks } from '../src/c-check/evidence.mjs';
import { targetRegion } from '../src/c-check/pixel-scope.mjs';
import { auditObligations } from '../src/c-check/source-audit.mjs';
import { auditStatic } from '../src/c-check/static-audit.mjs';
import { sha256Hex } from '../src/canonical.mjs';
import { snapshotDeliveryFiles } from '../src/c-patch-fingerprint.mjs';
import { approve } from '../src/d-accept.mjs';
import { inspectAcceptance } from '../src/d-proof.mjs';
import { checkEEntry, checkInputs, E_KIND, E_MANIFEST, E_SCHEMA, fileHashes } from '../src/e-multilang/e-check.mjs';
import { approveF } from '../src/f-accept.mjs';
import { inspectF } from '../src/f-proof.mjs';
import { P_REPORT, runPCompress } from '../src/p-compress/p-compress.mjs';
import { buildStageRecord } from '../src/stage-record.mjs';
import { byteDigest, HANDOFF_CONSUMER } from '../src/handoff-check.mjs';
import {
  buildPreviewSite,
  previewShellFiles,
  inspectRound,
  inspectSiteSource,
  SITE_MANIFEST,
  verifyRoundAgainstSource,
} from '../src/xdsite/build-preview-site.mjs';
import { deploymentPlan, verifyDeployRound } from '../src/xdsite/deploy-xdsite.mjs';
import { approveXdsite, checkXdsiteApproved } from '../src/xdsite/xdsite-record.mjs';
import { pillowPython } from './helpers/python.mjs';
import { parameters } from '../../stop1-figma-pixel/tool/src/one-page-pixel.mjs';

const repoRoot = realpathSync.native(fileURLToPath(new URL('../../..', import.meta.url)));
const PYTHON = process.env.PYTHON ?? 'python3';

function hasCompressPythonEnv() {
  try {
    pillowPython();
    execFileSync(PYTHON, ['-c', 'import brotli, fontTools; from PIL import Image'], { stdio: 'pipe' });
    return true;
  } catch { return false; }
}

function fixtureRoot(context, prefix) {
  const temp = join(repoRoot, '_tmp');
  mkdirSync(temp, { recursive: true });
  const dir = mkdtempSync(join(temp, prefix));
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  return realpathSync.native(dir);
}

function makeSolidPng(width, height) {
  const scanline = height * (width * 4 + 1);
  const raw = Buffer.alloc(scanline);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 4 + 1) + 1;
    for (let x = 0; x < width; x++) raw.set([16, 24, 32, 255], row + x * 4);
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
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 0 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function makeAssetImages(root) {
  const noisyPng = (name, width, height, phase) => join(root, name);
  const paths = {
    noisyA: join(root, 'noisy-a.png'),
    noisyB: join(root, 'noisy-b.png'),
    enRename: join(root, 'en-rename.png'),
    enInplace: join(root, 'en-inplace.webp'),
    enKept: join(root, 'en-kept.webp'),
    font: join(root, 'FixtureSans-Regular.ttf'),
  };
  execFileSync(PYTHON, ['-c', `
import math, sys
from PIL import Image
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen

def noisy(path, w, h, phase):
    img = Image.new('RGB', (w, h))
    img.putdata([
        (
            int(128 + 110 * math.sin((x + phase) / 6.0) * math.cos((y + phase) / 7.0)),
            int(128 + 110 * math.cos((x + y + phase) / 9.0)),
            int(128 + 110 * math.sin((x - y + phase) / 5.0)),
        )
        for y in range(h) for x in range(w)
    ])
    img.save(path, 'PNG')

noisy(sys.argv[1], 400, 300, 0.0)
noisy(sys.argv[2], 400, 300, 13.0)
with Image.open(sys.argv[2]) as img2:
    rgba = img2.convert('RGBA')
    rgba.putalpha(250)
    rgba.save(sys.argv[2], 'PNG')
noisy(sys.argv[3], 900, 675, 29.0)
noisy(sys.argv[4], 900, 675, 47.0)
with Image.open(sys.argv[4]) as master:
    master.save(sys.argv[5], 'WEBP', quality=98, method=6)
    Image.new('RGBA', (1, 1), (255, 0, 0, 128)).save(sys.argv[6], 'WEBP', lossless=True, method=6)

fb = FontBuilder(1000, isTTF=True)
glyphs = ['.notdef'] + ['u%04X' % c for c in range(0x20, 0x7F)] + ['u9996', 'u9875']
fb.setupGlyphOrder(glyphs)
cmap = {**{c: 'u%04X' % c for c in range(0x20, 0x7F)}, 0x9996: 'u9996', 0x9875: 'u9875'}
pen = TTGlyphPen(None)
pen.moveTo((100, 100)); pen.lineTo((400, 100)); pen.lineTo((400, 400)); pen.lineTo((100, 400)); pen.closePath()
g = pen.glyph()
fb.setupGlyf({name: g for name in glyphs})
fb.setupCharacterMap(cmap)
fb.setupHorizontalMetrics({name: (600, 0) for name in glyphs})
fb.setupHorizontalHeader(ascent=800, descent=-200)
fb.setupOS2(usWeightClass=400)
fb.setupNameTable({'familyName': 'PTest Sans', 'styleName': 'Regular'})
fb.setupPost()
fb.setupMaxp()
fb.save(sys.argv[7])
`, paths.noisyA, paths.noisyB, paths.enRename, join(root, 'en-master.png'), paths.enInplace, paths.enKept, paths.font], { stdio: 'pipe' });
  return paths;
}

async function buildApprovedChain(context, root, assets) {
  const py = PYTHON;
  const noisyABytes = readFileSync(assets.noisyA);
  const noisyBBytes = readFileSync(assets.noisyB);
  const node = (id, name, x, y, width, height, children = [], extra = {}) => ({
    id,
    name,
    type: 'FRAME',
    children,
    absoluteBoundingBox: { x, y, width, height },
    ...extra,
  });
  const noisyImg = node('30:3', 'img/主图', 100, 100, 400, 300, [], { type: 'RECTANGLE', fills: [{ type: 'IMAGE', imageRef: 'img-noisy' }] });
  const wordText = node('30:4', '标题', 100, 420, 400, 60, [], {
    type: 'TEXT',
    characters: '首页',
    style: { fontFamily: 'PTest Sans', fontWeight: 400, fontSize: 32, lineHeightPx: 40 },
    fills: [{ type: 'SOLID', color: { r: 0.1, g: 0.1, b: 0.1 } }],
  });
  const stampText = node('30:5', '角标', 600, 420, 400, 300, [], {
    type: 'TEXT',
    characters: '导出甲',
    style: { fontFamily: 'Export Face', fontWeight: 400, fontSize: 32, lineHeightPx: 40 },
    fills: [{ type: 'SOLID', color: { r: 0.1, g: 0.1, b: 0.1 } }],
  });
  const stampBg = node('30:7', '角标底', 600, 420, 400, 300, [], {
    type: 'RECTANGLE',
    fills: [{ type: 'SOLID', color: { r: 0.2, g: 0.3, b: 0.4 } }],
  });
  const stampHost = node('30:6', 'img/角标图', 600, 420, 400, 300, [stampBg, stampText]);
  const first = node('30:2', 'sec/1-首页', 0, 0, 3840, 2160, [noisyImg, wordText, stampHost]);
  const document = { id: '3:2', name: 'Issue 306 Fixture', type: 'CANVAS', children: [node('30:1', 'cn_pc', 0, 0, 3840, 2160, [first])] };
  const renderUrls = new Map();
  const fetchImpl = async (address) => {
    const url = new URL(address);
    if (url.hostname === 'api.figma.com' || url.hostname === 'api.fixture.invalid') {
      if (url.pathname.endsWith('/nodes')) return Response.json({ version: '1', nodes: { '3:2': { document } } });
      if (url.pathname.includes('/images/')) {
        const ids = (url.searchParams.get('ids') ?? '').split(',').filter(Boolean);
        const format = url.searchParams.get('format') ?? 'png';
        const images = {};
        for (const id of ids) {
          const href = 'https://render.fixture.invalid/' + encodeURIComponent(id) + '.bin?format=' + encodeURIComponent(format);
          renderUrls.set(href, id);
          images[id] = href;
        }
        return Response.json({ images });
      }
    }
    if (url.hostname === 'render.fixture.invalid') {
      const href = url.href;
      const id = renderUrls.get(href) ?? decodeURIComponent(url.pathname.slice(1)).replace(/\.bin$/, '');
      if (id === noisyImg.id) return new Response(noisyABytes);
      if (id === stampText.id) return new Response(noisyBBytes);
      return new Response(makeSolidPng(400, 300));
    }
    return Response.json({ images: { [noisyImg.id]: 'https://render.fixture.invalid/' + encodeURIComponent(noisyImg.id) + '.bin?format=png' } });
  };

  const scope = {
    url: 'https://www.figma.com/design/S306FIX/fixture?node-id=3-2',
    languages: 'cn,en',
    baseLanguage: 'cn',
    platform: 'pc',
    runRoot: join(root, 'producer'),
    tokenValue: 's306-fixture-token',
    fetchImpl,
  };
  const draft = await runAScope(scope);
  assert.equal(draft.ok, true, JSON.stringify(draft));
  const bArgs = { ...scope, runDir: draft.runDir };
  assert.equal((await runAScope({ ...bArgs, shownFp: draft.fingerprintPrefix, confirmQuote: '合成确认', confirmSource: 'test' })).ok, true);
  assert.equal((await runBExtract(bArgs)).ok, true);

  const fontDir = join(root, 'font-src');
  mkdirSync(fontDir, { recursive: true });
  const fontFile = join(fontDir, 'FixtureSans-Regular.ttf');
  cpSync(assets.font, fontFile);
  const l10nSnapshot = join(root, 'l10n-snapshot.json');
  writeFileSync(l10nSnapshot, JSON.stringify({
    source: { range: 'fixture!A1:B3' },
    values: [['简中', '英语'], ['首页', 'Home'], ['导出甲', 'Export A']],
  }));
  const fontDiscovery = { directories: [fontDir], libraryDir: join(root, 'font-library') };
  const b2Draft = await runBSupplement({ ...bArgs, fontDiscovery, l10nSnapshot });
  const answers = [];
  for (const item of b2Draft.questions ?? []) {
    if (item.type === 'font-candidates') {
      answers.push({ id: item.id, fingerprint: item.fingerprint, value: {
        confirmed: [{ id: item.options[0].id, license: 'SIL Open Font License 1.1', evidence: '合成测试许可' }],
      } });
    } else if (item.type === 'font-map' && String(item.object).startsWith('Export Face')) {
      answers.push({ id: item.id, fingerprint: item.fingerprint, value: { export: 'image', reason: '合成按图片导出' } });
    }
  }
  assert.ok(answers.length >= 2, 'B2 必须同时出现字体候选与按图片导出卡片：' + JSON.stringify(b2Draft.questions?.map((q) => [q.type, q.object])));
  const answersPath = join(root, 'b2-answers.json');
  writeFileSync(answersPath, JSON.stringify(answers));
  const b2 = await runBAnswer({
    ...bArgs,
    fontDiscovery,
    l10nSnapshot,
    answers: answersPath,
    confirmSource: 'user-explicit',
    confirmQuote: '合成确认',
    confirmedAt: '2026-12-18T00:00:00.000Z',
  });
  assert.equal(b2.result, 'pass', JSON.stringify(b2));
  const b3 = runBHandoff({ runDir: bArgs.runDir, b2Version: JSON.parse(readFileSync(b2.supplementPath, 'utf8')).version, fontDiscovery });
  assert.equal(b3.ok, true, JSON.stringify(b3));

  const upstream = { pack: b3.pack, expectVersion: b3.version, scopeVersion: b3.scopeVersion, consumerContract: HANDOFF_CONSUMER };
  const c1 = await runCAssets({ ...upstream, runDir: join(root, 'c1'), fetchImpl, tokenValue: scope.tokenValue, python: py, compositeTextExcluded: true });
  assert.equal(c1.ok, true, JSON.stringify(c1));
  const c2 = runCGenerate({ ...upstream, runDir: join(root, 'c2'), assetsPack: c1.pack, assetsVersion: c1.version, assetsSha256: c1.manifestSha256 });
  assert.equal(c2.ok, true, JSON.stringify(c2));

  const meta = JSON.parse(readFileSync(join(c2.pack, 'c2-build-meta.json'), 'utf8'));
  const screenNode = meta.nodes.find((row) => row.role === 'sec');
  const targetNodes = meta.nodes.filter((row) => row.role !== 'sec');
  const c3Dir = join(root, 'c3-evidence');
  mkdirSync(c3Dir, { recursive: true });
  const viewport = { width: 1200, height: 675 };
  const fullPng = makeSolidPng(viewport.width, viewport.height);
  for (const [name, bytes] of Object.entries({
    'reference-full.png': fullPng,
    'actual-full.png': fullPng,
    'diff-full.png': fullPng,
  })) writeFileSync(join(c3Dir, name), bytes);
  const engine = { name: 'pixelmatch', version: '6.0.0' };
  const pxBinding = '8'.repeat(64);
  const mkPixel = (domId, reg, pngBytes, artifacts) => {
    const sha = byteDigest(pngBytes);
    const fingerprint = byteDigest(Buffer.from(JSON.stringify({
      engine, parameters, binding: pxBinding, viewport, region: reg, referenceSha256: sha, screenshotSha256: sha, textMasks: [],
    })));
    return {
      screenId: screenNode.domId, caseId: 'default', domId, status: 'pass', fingerprint, engine, parameters, binding: pxBinding,
      viewport, region: reg, referenceSha256: sha, screenshotSha256: sha, textMasks: [], effectivePixels: 1000, differingPixels: 0, artifacts,
    };
  };
  const pixelFileNames = ['reference-full.png', 'actual-full.png', 'diff-full.png'];
  const localPixels = targetNodes.filter((child) => child.role !== 'text').map((child, idx) => {
    const reg = targetRegion(meta, screenNode, child, viewport).region;
    const pngBytes = makeSolidPng(reg[2], reg[3]);
    const refName = `reference-local-${idx}.png`;
    const actName = `actual-local-${idx}.png`;
    const diffName = `diff-local-${idx}.png`;
    writeFileSync(join(c3Dir, refName), pngBytes);
    writeFileSync(join(c3Dir, actName), pngBytes);
    writeFileSync(join(c3Dir, diffName), pngBytes);
    pixelFileNames.push(refName, actName, diffName);
    return mkPixel(child.domId, reg, pngBytes, { reference: refName, actual: actName, diff: diffName });
  });
  const obligationsBytes = readFileSync(join(b3.pack, 'production/obligations.json'));
  writeFileSync(join(c3Dir, 'obligations.json'), obligationsBytes);
  const { config: staticConfig } = auditStatic(c2.pack, meta);
  const baseFindings = [
    ...CHECKS.map((check) => ({ id: `${check}:coverage`, check, target: 'coverage', status: 'pass', detail: {} })),
    { id: 'D02:handoff-binding', check: 'D02', target: 'handoff', status: 'pass', detail: {} },
  ];
  const obligationProof = auditObligations(obligationsBytes, meta, staticConfig, baseFindings);
  const findings = [
    ...baseFindings,
    ...obligationProof.map((row) => ({
      id: 'D13:obligation:' + row.id,
      check: 'D13',
      target: 'obligation:' + row.id,
      status: row.status,
      detail: row.status === 'n_a' ? '单屏无需分屏可见切换' : row,
    })),
  ];
  const logBytes = Buffer.from(JSON.stringify({ environment: { chromium: 'synthetic' }, findings: [baseFindings[0]] }));
  writeFileSync(join(c3Dir, 'browser-log.json'), logBytes);
  const evidenceMap = {};
  for (const rel of ['browser-log.json', 'obligations.json', ...pixelFileNames]) {
    const bytes = readFileSync(join(c3Dir, rel));
    evidenceMap[rel] = { bytes: bytes.length, sha256: byteDigest(bytes) };
  }
  const reportBody = {
    schema: 'onepage-c-single-page/v1',
    status: 'pass',
    notRun: [],
    round: 0,
    pageVersion: c2.version,
    scopeVersion: b3.scopeVersion,
    files: meta.files,
    findings,
    obligations: { source: 'obligations.json', proof: obligationProof },
    pagingSamples: [],
    coverage: summarizeChecks(findings),
    evidence: evidenceMap,
    pixels: [
      mkPixel(screenNode.domId, null, fullPng, { reference: 'reference-full.png', actual: 'actual-full.png', diff: 'diff-full.png' }),
      ...localPixels,
    ],
  };
  const checkVersion = sha256Hex(reportBody);
  const reportBytes = Buffer.from(JSON.stringify({ ...reportBody, version: checkVersion }));
  writeFileSync(join(c3Dir, REPORT), reportBytes);
  const c3RecordPath = join(c3Dir, 'stage-record.json');
  writeFileSync(
    c3RecordPath,
    JSON.stringify(
      buildStageRecord({
        stage: 'C',
        round: 1,
        inputs: inputBinding(meta),
        result: 'pass',
        output: { kind: SINGLE_PAGE, version: checkVersion, path: REPORT, digest: byteDigest(reportBytes) },
      }),
      null,
      2,
    ) + '\n',
  );

  const acceptOpts = { check: c3RecordPath, checkVersion, pagePack: c2.pack, pageVersion: c2.version, scopeVersion: b3.scopeVersion };
  const inspectedD = inspectAcceptance(acceptOpts);
  const dConfirmDir = join(root, 'confirm');
  mkdirSync(dConfirmDir, { recursive: true });
  const dConfirmPath = join(dConfirmDir, 'd-confirm.json');
  const dConfirmBytes = Buffer.from(JSON.stringify({
    schema: 'onepage-d-dialogue-confirmation/v1',
    basis: reviewReply('D', inspectedD.fingerprint),
    designer: '合成验收',
    fingerprint: inspectedD.fingerprint,
  }));
  writeFileSync(dConfirmPath, dConfirmBytes);
  const dOutDir = join(root, 'd-out');
  mkdirSync(dOutDir, { recursive: true });
  const dApproved = approve({
    ...acceptOpts,
    confirmation: dConfirmPath,
    confirmationSha256: byteDigest(dConfirmBytes),
    output: join(dOutDir, 'd-approved'),
  });
  assert.equal(dApproved.status, 'pass');

  const translationsPath = join(root, 'p-translations.json');
  writeFileSync(translationsPath, JSON.stringify({
    targetLanguages: ['cn', 'en'],
    matched: { 'copy.title': '首页 Home' },
    pending: {},
  }));
  const pRes = runPCompress({
    approval: dApproved.record,
    approvalVersion: dApproved.version,
    ...acceptOpts,
    translations: translationsPath,
    output: join(root, 'p-copy'),
    evidence: join(root, 'p-evidence'),
    python: py,
  });
  assert.equal(pRes.status, 'pass', JSON.stringify(pRes));
  const pReportDisk = JSON.parse(readFileSync(join(pRes.evidenceDir, P_REPORT), 'utf8'));
  assert.ok(pReportDisk.images.some((row) => row.action === 'compressed' && row.path.endsWith('.webp') && row.from.endsWith('.png')),
    'P 报告必须包含基线 .png 转 .webp：' + JSON.stringify(pReportDisk.images));
  assert.ok(pReportDisk.images.some((row) => row.action === 'compressed' && row.from === row.path && row.path.endsWith('.webp')),
    'P 报告必须包含基线 .webp 原地压缩：' + JSON.stringify(pReportDisk.images));
  assert.ok(pReportDisk.fonts.length > 0, 'P 报告必须包含字体子集');

  const baseSiteInputs = {
    approval: dApproved.record,
    approvalVersion: dApproved.version,
    ...acceptOpts,
    handoffPack: b3.pack,
    handoffVersion: b3.version,
    consumerContract: HANDOFF_CONSUMER,
    assetsPack: c1.pack,
    assetsVersion: c1.version,
    assetsSha256: c1.manifestSha256,
    python: py,
  };
  return { py, assets, baseSiteInputs, pRes, translationsPath, meta, b3, c1, c2, c3RecordPath, acceptOpts, dApproved };
}

function writeJsonFile(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  const bytes = Buffer.from(JSON.stringify(value, null, 2) + '\n');
  writeFileSync(path, bytes);
  return bytes;
}

function buildSyntheticEF(root, chain) {
  const { baseSiteInputs, assets, meta } = chain;
  const { inputs } = checkInputs(baseSiteInputs);
  const eRoot = join(root, 'e-synthetic');
  mkdirSync(eRoot, { recursive: true });
  for (const rel of Object.keys(meta.files)) {
    const target = join(eRoot, rel);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, readFileSync(join(baseSiteInputs.pagePack, rel)));
  }
  const enHtml = '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Fixture</title></head><body>'
    + '<img src="assets/en-rename.png"><img src="assets/en-inplace.webp"><img src="assets/en-kept.webp">'
    + '<script src="js/config.js"></script><script src="js/main.js"></script></body></html>';
  writeFileSync(join(eRoot, 'page', 'en.html'), enHtml);
  for (const name of ['en-rename.png', 'en-inplace.webp', 'en-kept.webp']) {
    const source = name === 'en-rename.png' ? assets.enRename : name === 'en-inplace.webp' ? assets.enInplace : assets.enKept;
    writeFileSync(join(eRoot, 'page', 'assets', name), readFileSync(source));
  }
  const sec = meta.nodes.find((row) => row.role === 'sec');
  const reportBytes = Buffer.from(JSON.stringify({ en: [{ end: 'pc', width: 1280, height: 720, state: sec.domId, rows: [] }] }));
  writeFileSync(join(eRoot, 'browser-checks.json'), reportBytes);
  const shot = makeSolidPng(1280, 720);
  mkdirSync(join(eRoot, 'browser-screenshots'), { recursive: true });
  writeFileSync(join(eRoot, 'browser-screenshots', 'en-pc.png'), shot);
  writeJsonFile(join(eRoot, 'browser-screenshots.json'), {
    rule: 'onepage-e-browser/v1',
    reportSha256: byteDigest(reportBytes),
    screenshots: [{ lang: 'en', end: 'pc', path: 'browser-screenshots/en-pc.png', width: 1280, height: 720, state: sec.domId, sha256: byteDigest(shot) }],
  });
  writeJsonFile(join(eRoot, 'locale-guide.json'), {
    en: { missingTranslations: [], missingImages: [], translationWarnings: [], adjustments: [] },
  });
  writeJsonFile(join(eRoot, 'locale-adjustments.json'), { en: { adjustments: [] } });

  const files = fileHashes(eRoot);
  const body = {
    schema: E_SCHEMA,
    scopeVersion: baseSiteInputs.scopeVersion,
    baseLanguage: 'cn',
    targets: ['en'],
    inputs,
    exports: [],
    files,
  };
  const version = sha256Hex(body);
  const manifestBytes = writeJsonFile(join(eRoot, E_MANIFEST), { ...body, version });
  const record = buildStageRecord({
    stage: 'E',
    round: 1,
    inputs,
    result: 'pass',
    output: { kind: E_KIND, version, path: E_MANIFEST, digest: byteDigest(manifestBytes) },
  });
  const eRecord = join(eRoot, 'stage-record.json');
  writeJsonFile(eRecord, record);
  const checkedE = checkEEntry(eRecord, {
    expectedStage: 'E',
    expectedOutputVersion: version,
    scopeVersion: baseSiteInputs.scopeVersion,
    check: chain.c3RecordPath,
    targets: ['en'],
  });
  assert.equal(checkedE.ok, true, checkedE.reason);

  const accepted = inspectF({ ...baseSiteInputs, eRecord, eVersion: version });
  assert.equal(accepted.status, 'pass', JSON.stringify(accepted.reason ?? accepted.status));
  const confirmationPath = join(root, 'f-confirmation.json');
  const confirmationBytes = writeJsonFile(confirmationPath, {
    schema: 'onepage-f-dialogue-confirmation/v1',
    basis: reviewReply('F', accepted.fingerprint),
    designer: '合成验收',
    fingerprint: accepted.fingerprint,
    languages: accepted.binding.languages,
  });
  const fApproved = approveF({
    ...baseSiteInputs,
    eRecord,
    eVersion: version,
    confirmation: confirmationPath,
    confirmationSha256: byteDigest(confirmationBytes),
    output: join(root, 'f-approved'),
  });
  assert.equal(fApproved.status, 'pass', JSON.stringify(fApproved));
  return { eRecord, eVersion: version, fRecord: fApproved.record, fVersion: fApproved.version, accepted };
}

function makeApproveBundle(root, roundDir, manifestSha256, tag, siteOpts, project) {
  const evDir = join(root, 'ev-' + tag);
  mkdirSync(evDir, { recursive: true });
  const writeEv = (name, value, fileStem = name) => {
    const p = join(evDir, `${fileStem}.json`);
    const b = Buffer.from(JSON.stringify(value), 'utf8');
    writeFileSync(p, b);
    return { [name]: p, [name + 'Sha256']: byteDigest(b) };
  };
  const manifestObj = JSON.parse(readFileSync(join(roundDir, SITE_MANIFEST), 'utf8'));
  const target = {
    siteId: 'site-issue306',
    slug: 'issue306-preview',
    url: 'https://issue306-preview.workers.xd.team/',
    project: manifestObj.binding.project,
    exposure: 'internal',
    accessMode: 'org',
    acl: [],
  };
  const live = { schema: 'onepage-xdsite-plugin-readback/v1', ...target, deploymentId: 'dep-0' };
  const consent = {
    schema: 'onepage-xdsite-deploy-confirmation/v1',
    target,
    manifestSha256,
    previousDeploymentId: 'dep-0',
    basis: '合成部署确认',
  };
  const deployConsentEv = writeEv('confirmation', consent, 'deploy-confirmation');
  const deployArgs = {
    roundDir,
    manifestSha256,
    ...(siteOpts.pRecord ? { pRecord: siteOpts.pRecord, pVersion: siteOpts.pVersion } : {}),
    ...writeEv('target', { schema: 'onepage-xdsite-project-target/v1', ...target }),
    ...writeEv('live', live),
    ...deployConsentEv,
  };
  const previewUrl = new URL('/qa-preview/?v=' + manifestSha256.slice(0, 12), target.url).href;
  const receipt = {
    schema: 'onepage-xdsite-plugin-receipt/v1',
    ok: true,
    target,
    previousDeploymentId: 'dep-0',
    manifestSha256,
    verifiedFiles: manifestObj.files,
    previewUrl,
    result: {
      status: 'succeeded',
      site: { slug: target.slug },
      target: { url: target.url },
      deployment: { status: 'succeeded', id: 'dep-1', siteId: target.siteId, buildRevision: manifestSha256 },
    },
  };
  const receiptEv = writeEv('receipt', receipt);
  const dialogueEv = writeEv('confirmation', {
    schema: 'onepage-xdsite-stakeholder-dialogue/v1',
    stakeholder: '合成需求方',
    basis: '合成终审',
    fingerprint: manifestObj.fingerprint,
    manifestSha256,
    receiptSha256: receiptEv.receiptSha256,
    previewUrl,
  }, 'stakeholder-confirmation');
  return {
    deployArgs,
    approveArgs: {
      ...siteOpts,
      ...deployArgs,
      deployConfirmation: deployConsentEv.confirmation,
      deployConfirmationSha256: deployConsentEv.confirmationSha256,
      ...receiptEv,
      ...dialogueEv,
      output: join(root, 'approved-' + tag),
    },
    project,
  };
}

test('issue #306：多语言 E/F 新增外语图片独立绑定、预算与归档 P 验包正反例闭环', async (context) => {
  const py = hasCompressPythonEnv();
  if (!py) {
    context.skip('需要 Python + Pillow + fontTools + brotli');
    return;
  }
  const root = fixtureRoot(context, 'issue306-multilang-');
  const assets = makeAssetImages(root);
  const chain = await buildApprovedChain(context, root, assets);
  const { baseSiteInputs, pRes, meta } = chain;
  const ef = buildSyntheticEF(root, chain);
  const siteInputs = {
    ...baseSiteInputs,
    eRecord: ef.eRecord,
    eVersion: ef.eVersion,
    fRecord: ef.fRecord,
    fVersion: ef.fVersion,
    pRecord: pRes.stagePath,
    pVersion: pRes.version,
  };
  const xdsiteOut = join(root, 'xdsite-out');
  mkdirSync(xdsiteOut);
  const built = buildPreviewSite({ ...siteInputs, output: xdsiteOut });
  const roundInfo = inspectRound(built.roundDir, { pRecord: pRes.stagePath, pVersion: pRes.version });
  assert.deepEqual(roundInfo.reviewShell, built.reviewShell);
  assert.equal(built.reviewShell.compressed, true);
  assert.equal(built.reviewShell.mode, 'multilingual');
  assert.equal(built.reviewShell.commentMode, 'shared-configured');
  assert.equal(roundInfo.manifestSha256, built.manifestSha256);
  const compression = roundInfo.manifest.compression;
  assert.ok(compression.localeVariantImages && Object.keys(compression.localeVariantImages).length === 2,
    '必须登记 E 新增外语图两条变体记录：' + JSON.stringify(compression.localeVariantImages));
  const targets = Object.keys(compression.localeVariantImages);
  assert.ok(targets.some((rel) => rel === 'assets/en-rename.webp' && compression.localeVariantImages[rel].from === 'assets/en-rename.png'),
    'E 新增 .png 转 .webp 必须登记 localeVariantImages');
  assert.ok(targets.some((rel) => rel === 'assets/en-inplace.webp' && compression.localeVariantImages[rel].from === 'assets/en-inplace.webp'),
    'E 新增 .webp 原地压缩必须登记 localeVariantImages');
  const inPlaceEntry = compression.localeVariantImages['assets/en-inplace.webp'];
  assert.equal(compression.inPlaceProofs['assets/en-inplace.webp'].sha256, inPlaceEntry.sha256);
  // 外语 HTML 引用已自动改写，闭环重放通过
  const builtManifest = roundInfo.manifest;
  assert.ok(builtManifest.files['assets/product/assets/en-rename.webp'], '改写后的外语 .webp 必须存在');
  const enHtmlBuilt = readFileSync(join(built.roundDir, 'assets/product/en.html'), 'utf8');
  assert.match(enHtmlBuilt, /assets\/en-rename\.webp/);
  assert.ok(!enHtmlBuilt.includes('en-rename.png'), '外语 HTML 的 .png 引用必须改写为 .webp');
  assert.ok(builtManifest.files['assets/product/assets/en-kept.webp'], 'E 新增不可再压缩图必须原样保留');
  assert.equal(compression.mapping?.['assets/en-kept.webp'], undefined);
  assert.equal(compression.localeVariantImages['assets/en-kept.webp'], undefined);
  // 多语言总大小超出 P 预估但未超预算：基线仍受 P 预估约束
  assert.ok(builtManifest.compression.actualBytes > builtManifest.compression.estimateBytes,
    '本夹具必须命中 estimateBytes < actualBytes <= budgetBytes：' + JSON.stringify({
      actual: builtManifest.compression.actualBytes,
      estimate: builtManifest.compression.estimateBytes,
      budget: builtManifest.compression.budgetBytes,
    }));
  assert.ok(builtManifest.compression.actualBytes <= builtManifest.compression.budgetBytes);

  verifyDeployRound(built.roundDir, built.manifestSha256, { pRecord: pRes.stagePath, pVersion: pRes.version });
  const bundle = makeApproveBundle(root, built.roundDir, built.manifestSha256, 'ok', siteInputs, roundInfo.manifest.binding.project);
  assert.equal(deploymentPlan(bundle.deployArgs).status, 'plan-only');
  const approved = approveXdsite(bundle.approveArgs);
  assert.equal(approved.status, 'pass', JSON.stringify(approved));
  assert.equal(
    checkXdsiteApproved(approved.record, {
      ...siteInputs,
      roundDir: built.roundDir,
      expectedStage: 'xdsite',
      expectedOutputVersion: approved.version,
    }).ok,
    true,
  );
  // g:package 消费路径：不传 roundDir / pRecord，仅靠归档清单中的 P 与变体凭证验包
  const archivedSiteInputs = {
    ...baseSiteInputs,
    eRecord: ef.eRecord,
    eVersion: ef.eVersion,
    fRecord: ef.fRecord,
    fVersion: ef.fVersion,
  };
  assert.equal(
    checkXdsiteApproved(approved.record, {
      ...archivedSiteInputs,
      expectedStage: 'xdsite',
      expectedOutputVersion: approved.version,
    }).ok,
    true,
  );

  // 辅助：克隆真实已发布轮次并自洽改写磁盘字节 + manifest.files/actualBytes
  const cloneFrom = (baseDir, tag, mutate) => {
    const cloneParent = join(root, 'clone-' + tag);
    const cloneDir = join(cloneParent, 'xdsite-deploy.r1');
    mkdirSync(cloneParent, { recursive: true });
    cpSync(baseDir, cloneDir, { recursive: true });
    const manifestObj = JSON.parse(readFileSync(join(cloneDir, SITE_MANIFEST), 'utf8'));
    mutate(cloneDir, manifestObj);
    const productSnapshot = snapshotDeliveryFiles(join(cloneDir, 'assets/product')).files;
    if (manifestObj.compression) {
      manifestObj.compression.actualBytes = Object.values(productSnapshot).reduce((sum, entry) => sum + entry.bytes, 0);
    }
    manifestObj.files = snapshotDeliveryFiles(cloneDir, { ignore: [SITE_MANIFEST] }).files;
    const manifestBytes = Buffer.from(JSON.stringify(manifestObj, null, 2) + '\n');
    writeFileSync(join(cloneDir, SITE_MANIFEST), manifestBytes);
    return { cloneDir, manifestSha256: byteDigest(manifestBytes), manifest: manifestObj };
  };
  const cloneRound = (tag, mutate) => cloneFrom(built.roundDir, tag, mutate);
  const inspectClone = (cloneDir) => inspectRound(cloneDir, { pRecord: pRes.stagePath, pVersion: pRes.version });
  const refreshQaConfig = (cloneDir, manifest) => {
    const cfgPath = join(cloneDir, 'assets/qa-preview/config.json');
    const cfg = JSON.parse(readFileSync(cfgPath, 'utf8'));
    cfg.fingerprint = manifest.fingerprint;
    cfg.commentPageId = 'onepage-' + manifest.fingerprint.slice(0, 24) + '-r' + manifest.round;
    // 指纹改变后，入口的轮次资源路径必须同步生成，才能测到后续验收规则。
    writeFileSync(join(cloneDir, 'assets/qa-preview/index.html'), previewShellFiles(cfg, []).get('index.html'));
    writeFileSync(cfgPath, Buffer.from(JSON.stringify(cfg, null, 2) + '\n'));
  };
  const makeLowEstimatePReport = (lowEstimate) => {
    const disk = JSON.parse(readFileSync(join(pRes.evidenceDir, P_REPORT), 'utf8'));
    const { version: _v, subsetText, ...body } = disk;
    const lowBody = { ...body, result: { ...body.result, estimateBytes: lowEstimate, overBudget: false } };
    const lowVersion = sha256Hex(lowBody);
    const lowDir = join(root, 'p-evidence-low-' + lowEstimate);
    mkdirSync(lowDir, { recursive: true });
    writeFileSync(join(lowDir, P_REPORT), JSON.stringify({ ...lowBody, subsetText, version: lowVersion }));
    return { lowBody, lowVersion, lowDir };
  };
  const baselineTargetOf = (manifest) => {
    const sourceFiles = manifest.compression.pReport.sourceFiles;
    const target = Object.keys(manifest.compression.inPlaceProofs)
      .find((rel) => Object.hasOwn(sourceFiles, 'page/' + rel));
    assert.ok(target, '夹具必须存在 P 基线原地压缩图');
    return target;
  };

  // 反例 1a：篡改 E 新增图压缩产物磁盘字节、不改 manifest -> 交付清单摘要漂移
  const tamperDisk = cloneRound('disk-only', (cloneDir) => {
    const file = join(cloneDir, 'assets/product/assets/en-inplace.webp');
    const mutated = Buffer.from(readFileSync(file));
    mutated[mutated.length - 1] ^= 0x01;
    writeFileSync(file, mutated);
  });
  const tamperDiskManifestPath = join(tamperDisk.cloneDir, SITE_MANIFEST);
  // 手工回退 cloneRound 同步的 files，模拟只改盘不改 manifest
  {
    const originalBytes = readFileSync(join(built.roundDir, SITE_MANIFEST));
    const originalManifest = JSON.parse(originalBytes.toString('utf8'));
    const tampered = JSON.parse(readFileSync(tamperDiskManifestPath, 'utf8'));
    tampered.files = originalManifest.files;
    tampered.compression.actualBytes = originalManifest.compression.actualBytes;
    writeFileSync(tamperDiskManifestPath, Buffer.from(JSON.stringify(tampered, null, 2) + '\n'));
  }
  assert.throws(() => inspectClone(tamperDisk.cloneDir), /漂移|必须重新验收/);

  // 反例 1b：磁盘改字节并同步 manifest.files/actualBytes，但与 localeVariantImages 不符
  const tamperSelfConsistent = cloneRound('self-consistent', (cloneDir) => {
    const file = join(cloneDir, 'assets/product/assets/en-inplace.webp');
    const mutated = Buffer.from(readFileSync(file));
    mutated[mutated.length - 1] ^= 0x01;
    writeFileSync(file, mutated);
  });
  assert.throws(() => inspectClone(tamperSelfConsistent.cloneDir), /localeVariantImages.*不符|必须重新验收/);

  // 反例 2：篡改 localeVariantImages 的 sha256Before / bytesBefore
  const tamperBefore = cloneRound('before', (cloneDir, manifest) => {
    const entry = manifest.compression.localeVariantImages['assets/en-rename.webp'];
    entry.bytesBefore += 1;
    entry.sha256Before = '0'.repeat(64);
  });
  assert.throws(() => inspectClone(tamperBefore.cloneDir), /localeVariantImages 原件字节或 SHA-256 与 E\/F 绑定清单不符.*必须重新验收/);

  // 反例 3：将主语种 pSourceFiles 图伪装塞入 localeVariantImages
  const tamperBaseline = cloneRound('baseline', (cloneDir, manifest) => {
    const sourceFiles = manifest.compression.pReport.sourceFiles;
    const baselineTarget = Object.keys(manifest.compression.inPlaceProofs)
      .find((rel) => Object.hasOwn(sourceFiles, 'page/' + rel));
    assert.ok(baselineTarget, '夹具必须存在 P 基线原地压缩图');
    const proof = manifest.compression.inPlaceProofs[baselineTarget];
    manifest.compression.localeVariantImages[baselineTarget] = {
      from: baselineTarget,
      bytesBefore: proof.bytesBefore,
      sha256Before: proof.sha256Before,
      bytes: proof.bytes,
      sha256: proof.sha256,
    };
  });
  assert.throws(() => inspectClone(tamperBaseline.cloneDir), /localeVariantImages 与 P 基线报告冲突.*必须重新验收/);

  // 反例 4a：单语轮次塞入 localeVariantImages（monolingualPreview: true）
  const monoOut = join(root, 'mono-out');
  mkdirSync(monoOut);
  const monoBuilt = buildPreviewSite({ ...baseSiteInputs, monolingualPreview: true, pRecord: pRes.stagePath, pVersion: pRes.version, output: monoOut });
  assert.equal(monoBuilt.reviewShell.mode, 'single-preview');
  assert.equal(monoBuilt.reviewShell.command, 'xdsite:build');
  const monoClone = (() => {
    const cloneParent = join(root, 'clone-mono');
    const cloneDir = join(cloneParent, 'xdsite-deploy.r1');
    mkdirSync(cloneParent, { recursive: true });
    cpSync(monoBuilt.roundDir, cloneDir, { recursive: true });
    const manifestObj = JSON.parse(readFileSync(join(cloneDir, SITE_MANIFEST), 'utf8'));
    manifestObj.compression.localeVariantImages = {
      'assets/fake.webp': { from: 'assets/fake.png', bytesBefore: 100, sha256Before: '1'.repeat(64), bytes: 50, sha256: '2'.repeat(64) },
    };
    const productSnapshot = snapshotDeliveryFiles(join(cloneDir, 'assets/product')).files;
    manifestObj.compression.actualBytes = Object.values(productSnapshot).reduce((sum, entry) => sum + entry.bytes, 0);
    manifestObj.files = snapshotDeliveryFiles(cloneDir, { ignore: [SITE_MANIFEST] }).files;
    writeFileSync(join(cloneDir, SITE_MANIFEST), Buffer.from(JSON.stringify(manifestObj, null, 2) + '\n'));
    return { cloneDir };
  })();
  assert.throws(() => inspectClone(monoClone.cloneDir), /单语或非 E\/F 多语言轮次禁止声明 localeVariantImages.*必须重新验收/);

  // 反例 4b：单语成品（languages 长度 1、去掉 monolingualPreview 标记、actualBytes <= estimateBytes）注入 localeVariantImages 必须精确拒绝
  const monoNoFlag = cloneFrom(monoBuilt.roundDir, 'mono-no-flag', (cloneDir, manifest) => {
    delete manifest.monolingualPreview;
    delete manifest.deferredForeignObligations;
    manifest.compression.localeVariantImages = {
      'assets/fake.webp': { from: 'assets/fake.png', bytesBefore: 100, sha256Before: '1'.repeat(64), bytes: 50, sha256: '2'.repeat(64) },
    };
  });
  assert.equal(monoNoFlag.manifest.binding.languages.length, 1);
  assert.ok(monoNoFlag.manifest.compression.actualBytes <= monoNoFlag.manifest.compression.estimateBytes);
  assert.throws(() => inspectClone(monoNoFlag.cloneDir), /单语或非 E\/F 多语言轮次禁止声明 localeVariantImages.*必须重新验收/);

  // B1 反例：approval.kind 缺失 / 整个 approval 缺失 / 非 F kind 均不得放宽多语言基线预算与 localeVariantImages
  for (const [tag, mutateApproval] of [
    ['b1-delete-kind', (manifest) => { delete manifest.binding.approval.kind; }],
    ['b1-delete-approval', (manifest) => { delete manifest.binding.approval; }],
    ['b1-wrong-kind', (manifest) => { manifest.binding.approval.kind = 'd-design-approved'; }],
  ]) {
    const b1Clone = cloneRound(tag, (cloneDir, manifest) => {
      mutateApproval(manifest);
      manifest.fingerprint = sha256Hex(manifest.binding);
      refreshQaConfig(cloneDir, manifest);
    });
    assert.throws(() => inspectClone(b1Clone.cloneDir),
      /(?:超出 P 预估或预算|单语或非 E\/F 多语言轮次禁止声明 localeVariantImages)/,
      tag + ' 必须被拒绝');
  }

  // 反例 4c：localeVariantImages 含未出现在 mapping 中的孤立条目
  const tamperIsolatedVariant = cloneRound('isolated-variant', (cloneDir, manifest) => {
    const meta = manifest.binding.files['page/assets/en-kept.webp'];
    manifest.compression.localeVariantImages['assets/en-kept.webp'] = {
      from: 'assets/en-kept.webp',
      bytesBefore: meta.bytes,
      sha256Before: meta.sha256,
      bytes: 1,
      sha256: 'a'.repeat(64),
    };
  });
  assert.throws(() => inspectClone(tamperIsolatedVariant.cloneDir), /localeVariantImages 与压缩映射不一致.*必须重新验收/);

  // 反例 4d：原地变体缺少 / 篡改 inPlaceProofs（localeVariantImages 与磁盘保持自洽）
  const tamperInplaceMissing = cloneRound('inplace-missing', (cloneDir, manifest) => {
    delete manifest.compression.inPlaceProofs['assets/en-inplace.webp'];
  });
  assert.throws(() => inspectClone(tamperInplaceMissing.cloneDir), /缺少证明（inPlaceProofs）.*必须重新验收/);
  const tamperInplaceProof = cloneRound('inplace-proof-tampered', (cloneDir, manifest) => {
    manifest.compression.inPlaceProofs['assets/en-inplace.webp'].sha256 = '0'.repeat(64);
  });
  assert.throws(() => inspectClone(tamperInplaceProof.cloneDir), /外语变体原地压缩证明与原绑定或磁盘 SHA-256 不一致.*必须重新验收/);

  // 多语言 baselineBytes > estimateBytes 反例（actualBytes <= budgetBytes）
  {
    const low = makeLowEstimatePReport(1);
    const lowBaselineClone = cloneRound('baseline-over-estimate', (cloneDir, manifest) => {
      manifest.compression.estimateBytes = 1;
      manifest.compression.pVersion = low.lowVersion;
      manifest.compression.pReport = structuredClone(low.lowBody);
    });
    assert.ok(lowBaselineClone.manifest.compression.actualBytes <= lowBaselineClone.manifest.compression.budgetBytes);
    assert.throws(
      () => inspectRound(lowBaselineClone.cloneDir, { pRecord: low.lowDir, pVersion: low.lowVersion }),
      /超出 P 预估或预算/,
    );
  }

  // 反例 5：未在 E/F binding.files 登记的孤立文件塞入 localeVariantImages / mapping
  const tamperOrphan = cloneRound('orphan', (cloneDir, manifest) => {
    const orphanSource = join(cloneDir, 'assets/product/assets/orphan.png');
    const orphanTarget = join(cloneDir, 'assets/product/assets/orphan.webp');
    writeFileSync(orphanSource, readFileSync(assets.enRename));
    writeFileSync(orphanTarget, readFileSync(join(built.roundDir, 'assets/product/assets/en-rename.webp')));
    manifest.compression.mapping['assets/orphan.png'] = 'assets/orphan.webp';
    manifest.compression.localeVariantImages['assets/orphan.webp'] = {
      from: 'assets/orphan.png',
      bytesBefore: readFileSync(orphanSource).length,
      sha256Before: byteDigest(readFileSync(orphanSource)),
      bytes: readFileSync(orphanTarget).length,
      sha256: byteDigest(readFileSync(orphanTarget)),
    };
  });
  assert.throws(() => inspectClone(tamperOrphan.cloneDir), /不在 E\/F 绑定清单内|压缩映射源路径不在原绑定成品内.*必须重新验收/);

  // 反例 6：删除 localeVariantImages 对应条目但保留 E 新增图 mapping
  const tamperDropVariant = cloneRound('drop-variant', (cloneDir, manifest) => {
    delete manifest.compression.localeVariantImages['assets/en-rename.webp'];
  });
  assert.throws(() => inspectClone(tamperDropVariant.cloneDir), /缺少 P 报告或 E\/F 外语变体凭证.*必须重新验收/);

  // 反例 7a：E 新增图替换为非 WEBP 容器（自洽改写 manifest 与 localeVariantImages）
  const tamperNonWebp = cloneRound('non-webp', (cloneDir, manifest) => {
    const target = 'assets/en-inplace.webp';
    const fake = Buffer.from('not-a-webp-container');
    writeFileSync(join(cloneDir, 'assets/product', target), fake);
    manifest.compression.localeVariantImages[target].bytes = fake.length;
    manifest.compression.localeVariantImages[target].sha256 = byteDigest(fake);
    manifest.compression.inPlaceProofs[target].bytes = fake.length;
    manifest.compression.inPlaceProofs[target].sha256 = byteDigest(fake);
  });
  assert.throws(() => inspectClone(tamperNonWebp.cloneDir), /不是有效 WEBP 图像.*必须重新验收/);

  // 反例 7b：E 新增图未缩容（同长度/更大）字节
  const tamperNoShrink = cloneRound('no-shrink', (cloneDir, manifest) => {
    const target = 'assets/en-inplace.webp';
    const original = readFileSync(join(eRootPath(root), 'page', target));
    writeFileSync(join(cloneDir, 'assets/product', target), original);
    manifest.compression.localeVariantImages[target].bytes = original.length;
    manifest.compression.localeVariantImages[target].sha256 = byteDigest(original);
    manifest.compression.inPlaceProofs[target].bytes = original.length;
    manifest.compression.inPlaceProofs[target].sha256 = byteDigest(original);
  });
  assert.throws(() => inspectClone(tamperNoShrink.cloneDir), /未有效缩容|未发生有效体积缩减|必须重新验收/);

  // 反例 8a：localeVariantImages 注入未声明多余字段
  const tamperExtraKey = cloneRound('extra-key', (cloneDir, manifest) => {
    manifest.compression.localeVariantImages['assets/en-inplace.webp'].extra = 'unexpected';
  });
  assert.throws(() => inspectClone(tamperExtraKey.cloneDir), /localeVariantImages 条目格式非法.*必须重新验收/);

  // 反例 8b：localeVariantImages 为空对象 {}
  const tamperEmpty = cloneRound('empty', (cloneDir, manifest) => {
    manifest.compression.localeVariantImages = {};
  });
  assert.throws(() => inspectClone(tamperEmpty.cloneDir), /localeVariantImages 必须是非空对象.*必须重新验收/);

  // 归档 P 路径 verifyRoundAgainstSource 核心篡改反例（无 disk / 无 source.compression，靠 allowArchivedP + pinnedPVersion）
  const archivedSource = inspectSiteSource(archivedSiteInputs);
  assert.equal(archivedSource.compression, undefined);
  const verifyArchived = (manifest) => verifyRoundAgainstSource(manifest, archivedSource, {
    allowArchivedP: true,
    pinnedPVersion: manifest.compression.pVersion,
  });
  assert.doesNotThrow(() => verifyArchived(structuredClone(builtManifest)));
  for (const field of ['version', 'entry', 'siteRound', 'commentMode', 'compressed']) {
    const changed = structuredClone(builtManifest);
    changed.reviewShell[field] = 'incorrect';
    assert.throws(() => verifyArchived(changed), /工具栏来源记录/);
  }
  {
    const tampered = structuredClone(builtManifest);
    tampered.compression.localeVariantImages['assets/en-rename.webp'].sha256 = 'f'.repeat(64);
    assert.throws(() => verifyArchived(tampered), /部署轮次外语变体压缩图片与 localeVariantImages SHA-256 不符.*必须重新验收/);
  }
  {
    const tampered = structuredClone(builtManifest);
    tampered.compression.localeVariantImages['assets/en-rename.webp'].sha256Before = '0'.repeat(64);
    assert.throws(() => verifyArchived(tampered), /localeVariantImages 原件字节或 SHA-256 与 E\/F 绑定清单不符.*必须重新验收/);
  }
  {
    const tampered = structuredClone(builtManifest);
    const baselineTarget = baselineTargetOf(tampered);
    const proof = tampered.compression.inPlaceProofs[baselineTarget];
    tampered.compression.localeVariantImages[baselineTarget] = {
      from: baselineTarget,
      bytesBefore: proof.bytesBefore,
      sha256Before: proof.sha256Before,
      bytes: proof.bytes,
      sha256: proof.sha256,
    };
    assert.throws(() => verifyArchived(tampered), /localeVariantImages 与 P 基线报告冲突.*必须重新验收/);
  }
  {
    const tampered = structuredClone(builtManifest);
    delete tampered.compression.localeVariantImages['assets/en-rename.webp'];
    assert.throws(() => verifyArchived(tampered), /缺少 P 报告或 E\/F 外语变体凭证.*必须重新验收/);
  }
  {
    const tampered = structuredClone(builtManifest);
    delete tampered.compression.inPlaceProofs['assets/en-inplace.webp'];
    assert.throws(() => verifyArchived(tampered), /部署轮次外语变体原地压缩证明不一致.*必须重新验收/);
  }
  {
    const tampered = structuredClone(builtManifest);
    tampered.compression.inPlaceProofs['assets/en-inplace.webp'].sha256 = '0'.repeat(64);
    assert.throws(() => verifyArchived(tampered), /部署轮次外语变体原地压缩证明不一致.*必须重新验收/);
  }
  {
    const tampered = structuredClone(builtManifest);
    const meta = tampered.binding.files['page/assets/en-kept.webp'];
    tampered.compression.localeVariantImages['assets/en-kept.webp'] = {
      from: 'assets/en-kept.webp',
      bytesBefore: meta.bytes,
      sha256Before: meta.sha256,
      bytes: 1,
      sha256: 'a'.repeat(64),
    };
    assert.throws(() => verifyArchived(tampered), /localeVariantImages 与压缩映射不一致.*必须重新验收/);
  }
  {
    const tampered = structuredClone(builtManifest);
    tampered.compression.localeVariantImages['assets/en-inplace.webp'].sha256 = 'f'.repeat(64);
    assert.throws(() => verifyArchived(tampered), /部署轮次外语变体压缩图片与 localeVariantImages SHA-256 不符.*必须重新验收/);
  }
  {
    const tampered = structuredClone(builtManifest);
    delete tampered.binding.approval.kind;
    assert.throws(() => verifyArchived(tampered), /(?:轮次清单压缩字节统计或预算校验失败|单语或非 E\/F 多语言轮次禁止声明 localeVariantImages)/);
  }
  {
    const low = makeLowEstimatePReport(1);
    const tampered = structuredClone(builtManifest);
    tampered.compression.estimateBytes = 1;
    tampered.compression.pVersion = low.lowVersion;
    tampered.compression.pReport = structuredClone(low.lowBody);
    assert.throws(() => verifyArchived(tampered), /轮次清单压缩字节统计或预算校验失败.*必须重新验收/);
  }

  // 预算反例：actualBytes > budgetBytes 必须拒绝（P 预估本身仍 <= budget）
  const pBudgetPath = join(root, 'p-evidence-budget');
  const pBudgetRes = runPCompress({
    approval: baseSiteInputs.approval,
    approvalVersion: baseSiteInputs.approvalVersion,
    check: baseSiteInputs.check,
    pagePack: baseSiteInputs.pagePack,
    pageVersion: baseSiteInputs.pageVersion,
    checkVersion: baseSiteInputs.checkVersion,
    scopeVersion: baseSiteInputs.scopeVersion,
    translations: chain.translationsPath,
    output: join(root, 'p-copy-budget'),
    evidence: pBudgetPath,
    python: chain.py,
    budgetBytes: pRes.estimateBytes + 1,
  });
  assert.equal(pBudgetRes.status, 'pass', JSON.stringify(pBudgetRes));
  const budgetOut = join(root, 'xdsite-budget-out');
  mkdirSync(budgetOut);
  assert.throws(() => buildPreviewSite({
    ...siteInputs,
    pRecord: pBudgetRes.stagePath,
    pVersion: pBudgetRes.version,
    output: budgetOut,
  }), /超出 P 预估或预算/);

  // 单语超过 estimateBytes 继续拒绝：构造低预估 P 报告，单语构建必须抛错
  const lowEstimateDir = join(root, 'p-evidence-low-estimate');
  mkdirSync(lowEstimateDir, { recursive: true });
  const pReport = JSON.parse(readFileSync(join(pRes.evidenceDir, P_REPORT), 'utf8'));
  const { version: _version, subsetText, ...pBody } = pReport;
  pBody.result = { ...pBody.result, estimateBytes: 1, overBudget: false };
  const lowVersion = sha256Hex(pBody);
  writeFileSync(join(lowEstimateDir, P_REPORT), JSON.stringify({ ...pBody, subsetText, version: lowVersion }));
  const lowOut = join(root, 'xdsite-low-out');
  mkdirSync(lowOut);
  assert.throws(() => buildPreviewSite({
    ...baseSiteInputs,
    monolingualPreview: true,
    pRecord: lowEstimateDir,
    pVersion: lowVersion,
    output: lowOut,
  }), /超出 P 预估或预算/);
});

function eRootPath(root) {
  return join(root, 'e-synthetic');
}
