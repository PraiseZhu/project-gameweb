import { reviewReply } from '../src/review-reply.mjs';
// Wave 2-I 合成回归：正式交付三件套清理、隐私/敏感扫描、目标站点锁、部署后冒烟闸与 P retained 排除。
// 所有夹具、域名、路径、令牌与文案均为本地合成；冒烟仅访问本机 http.createServer。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import zlib from 'node:zlib';
import { pillowPython } from './helpers/python.mjs';
import { buildAcceptanceFixture } from './helpers/acceptance-fixture.mjs';
import { approve } from '../src/d-accept.mjs';
import { inspectAcceptance } from '../src/d-proof.mjs';
import { byteDigest } from '../src/handoff-check.mjs';
import { fileHashes } from '../src/e-multilang/e-check.mjs';
import { verifyChecksumsSha256, verifyDeliveryFiles } from '../src/c-patch-fingerprint.mjs';
import { auditCleanliness } from '../src/g-package/cleanliness-audit.mjs';
import { scanPrivacyAndSensitivity } from '../src/g-package/privacy-scan.mjs';
import { buildModeSwitchDiff } from '../src/g-package/mode-diff.mjs';
import { buildCleanDeliveryBundle } from '../src/h-freeze/clean-delivery.mjs';
import { verifyZip } from '../src/h-freeze/zip-verify.mjs';
import { runPCompress, checkPEntry, compressTree, directoryBytes, isRetainedPath, P_REPORT } from '../src/p-compress/p-compress.mjs';
import { buildPlan } from '../src/xdsite/deploy-xdsite.mjs';
import { main as xdsiteMain } from '../src/xdsite/xdsite-record.mjs';
import { inspectRound } from '../src/xdsite/build-preview-site.mjs';
import { collectSmokeTargets, runPostDeploySmoke, assertPostDeploySmoke } from '../src/xdsite/post-deploy-smoke.mjs';
import { sha256Hex } from '../src/canonical.mjs';

const PYTHON = process.env.PYTHON ?? 'python3';
function hasPythonEnv() {
  try {
    pillowPython();
    execFileSync(PYTHON, ['-c', 'import brotli, fontTools; from PIL import Image'], { stdio: 'pipe' });
    return true;
  } catch { return false; }
}
const skipEnv = hasPythonEnv() ? false : '需要 Python + Pillow + fontTools + brotli';

function tmpRoot(t, prefix = 'wave2i-') {
  const root = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function put(root, rel, bytes) {
  const target = join(root, rel);
  mkdirSync(join(target, '..'), { recursive: true });
  writeFileSync(target, bytes);
}

function noisyPng(width, height) {
  const scanline = height * (width * 4 + 1);
  const raw = Buffer.alloc(scanline);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 4 + 1) + 1;
    for (let x = 0; x < width; x++) raw.set([Math.round((x / width) * 255), Math.round((y / height) * 255), 128, 255], row + x * 4);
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
  ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 0 })), chunk('IEND', Buffer.alloc(0)),
  ]);
}

function buildFont(path) {
  const code = `
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen
import sys
fb = FontBuilder(1000, isTTF=True)
glyphs = [".notdef"] + ["u%04X" % c for c in range(0x20, 0x7F)] + ["u7532", "u4E59"]
fb.setupGlyphOrder(glyphs)
cmap = {**{c: "u%04X" % c for c in range(0x20, 0x7F)}, 0x7532: "u7532", 0x4E59: "u4E59"}
pen = TTGlyphPen(None)
pen.moveTo((100, 100)); pen.lineTo((400, 100)); pen.lineTo((400, 400)); pen.lineTo((100, 400)); pen.closePath()
g = pen.glyph()
fb.setupGlyf({name: g for name in glyphs})
fb.setupCharacterMap(cmap)
fb.setupHorizontalMetrics({name: (600, 0) for name in glyphs})
fb.setupHorizontalHeader(ascent=800, descent=-200)
fb.setupOS2(usWeightClass=400)
fb.setupNameTable({"familyName": "Wave Test Sans", "styleName": "Regular"})
fb.setupPost(); fb.setupMaxp(); fb.save(sys.argv[1])
`;
  execFileSync(PYTHON, ['-c', code, path], { stdio: 'pipe' });
}

// ---------- SC-I1: 正式交付三件套清理 + 隐私/开关扫描 ----------
function cleanSourceFixture(root, extra = {}) {
  const src = join(root, 'source');
  put(src, 'index.html', '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="css/styles.css">'
    + '<link rel="stylesheet" href="/qa-preview/qa.css"><script src="/qa-preview/qa-toolbar.mjs"></script>'
    + '<title>合成交付</title></head><body data-preview-mode="true" data-preview-bypass-validation="true">'
    + '<div data-validation-bypassed="true">合成正文</div><script src="js/config.js"></script><script src="js/main.js"></script>'
    + '<img src="assets/hero.png"></body></html>');
  put(src, 'css/styles.css', 'body{margin:0;color:#111}\n');
  put(src, 'js/config.js', 'window.OnePageConfig = { previewMode: true, previewBypassInputValidation: true, bypassInputValidation: true };\n');
  put(src, 'js/main.js', 'window.__ready = true;\n');
  put(src, 'assets/hero.png', noisyPng(16, 16));
  put(src, 'assets/manifest.json', JSON.stringify({
    schema: 'onepage-assets/v1', baseLanguage: 'cn', assets: [], fonts: [], retained: [],
    measurement: { totalBytes: 0, warnings: [] }, b3: { version: '1'.repeat(64), scopeVersion: '2'.repeat(64), manifestSha256: '3'.repeat(64) },
  }));
  put(src, 'README.md', '# 合成交付说明\n');
  put(src, 'qa-preview/qa-toolbar.mjs', 'export const toolbar = true;\n');
  put(src, 'assets/qa-preview/config.json', '{"fingerprint":"synthetic"}\n');
  put(src, 'qa-shell/index.html', '<html>qa shell</html>\n');
  put(src, 'worker-template.js', 'export default { fetch() {} };\n');
  put(src, 'samples.json', '[]\n');
  put(src, 'site-manifest.json', '{}\n');
  put(src, 'Thumbs.db', 'system');
  put(src, '.DS_Store', 'system');
  for (const [rel, content] of Object.entries(extra)) put(src, rel, content);
  return src;
}

test('SC-I1 正例：一键清洗产出干净三件套、开关差异清单、0 命中隐私报告与完整 ZIP/校验和', (t) => {
  const root = tmpRoot(t, 'wave2i-clean-');
  const src = cleanSourceFixture(root);
  const out = join(root, 'deliverables');
  const result = buildCleanDeliveryBundle({ sourceDir: src, outputDir: out, slug: 'synthetic-demo', version: 'v1.0' });
  assert.equal(result.status, 'pass', JSON.stringify(result.problems ?? result.reason));
  const pack = join(out, 'synthetic-demo-v1.0');
  assert.equal(result.pack, pack);
  const dist = join(pack, 'synthetic-demo-v1.0');
  const evidence = join(pack, 'handoff-evidence');
  const zip = join(pack, 'synthetic-demo-v1.0.zip');

  // 剔除预览壳/系统文件
  for (const rel of ['qa-preview/qa-toolbar.mjs', 'assets/qa-preview/config.json', 'qa-shell/index.html', 'worker-template.js', 'samples.json', 'site-manifest.json', 'Thumbs.db', '.DS_Store']) {
    assert.equal(existsSync(join(dist, rel)), false, '必须剔除 ' + rel);
  }
  // 清理 HTML 壳标签与预览免检开关
  const html = readFileSync(join(dist, 'index.html'), 'utf8');
  assert.ok(!html.includes('qa-preview'), 'HTML 不得残留 QA 预览壳');
  assert.ok(!html.includes('data-preview-mode') && !html.includes('data-preview-bypass-validation') && !html.includes('data-validation-bypassed'), 'HTML 预览开关必须清除');
  const configText = readFileSync(join(dist, 'js/config.js'), 'utf8');
  assert.ok(/previewMode\s*:\s*false/.test(configText), 'config.previewMode 必须归零');
  assert.ok(/previewBypassInputValidation\s*:\s*false/.test(configText) && /bypassInputValidation\s*:\s*false/.test(configText), 'config 校验旁路开关必须归零');
  assert.ok(result.strippedArtifacts.some((row) => row.action === 'excluded' && row.path === 'worker-template.js'));
  assert.ok(result.strippedArtifacts.some((row) => row.action === 'stripped-tag' && row.path === 'index.html'));
  assert.ok(result.strippedArtifacts.some((row) => row.action === 'reset-preview-switch' && row.path === 'js/config.js'));

  // 三件套证据文件
  for (const name of ['checksums.sha256', 'zip.sha256', 'mode-switch-diff.json', 'mode-switch-diff.md', 'privacy-audit.json', 'delivery-manifest.json']) {
    assert.ok(existsSync(join(evidence, name)), '缺证据 ' + name);
  }
  const manifest = JSON.parse(readFileSync(join(evidence, 'delivery-manifest.json'), 'utf8'));
  assert.equal(manifest.schema, 'onepage-clean-delivery/v1');
  verifyDeliveryFiles(dist, manifest.files, { label: '合成正式交付目录' });
  verifyChecksumsSha256(readFileSync(join(evidence, 'checksums.sha256')), manifest.files);
  const zipBytes = readFileSync(zip);
  assert.equal(byteDigest(zipBytes), manifest.zipSha256);
  assert.equal(readFileSync(join(evidence, 'zip.sha256'), 'utf8'), manifest.zipSha256 + '  synthetic-demo-v1.0.zip\n');
  const extract = join(root, 'extract');
  mkdirSync(extract);
  verifyZip(zipBytes, manifest.files, extract);
  assert.equal(byteDigest(readFileSync(join(extract, 'index.html'))), manifest.files['index.html'].sha256);

  const diff = JSON.parse(readFileSync(join(evidence, 'mode-switch-diff.json'), 'utf8'));
  assert.equal(diff.schema, 'onepage-mode-switch-diff/v1');
  assert.equal(diff.strictValidationEnforced, true);
  assert.equal(diff.violations.length, 0);
  assert.deepEqual(diff.switches.map((row) => row.id), ['qaPreviewShell', 'previewMode', 'previewBypassInputValidation', 'testDataSamples', 'previewAssetCompression']);
  assert.ok(diff.switches.every((row) => row.verified === true && Array.isArray(row.evidence)));
  assert.ok(readFileSync(join(evidence, 'mode-switch-diff.md'), 'utf8').includes('严格校验强制生效：是'));
  const privacy = JSON.parse(readFileSync(join(evidence, 'privacy-audit.json'), 'utf8'));
  assert.equal(privacy.schema, 'onepage-privacy-audit/v1');
  assert.equal(privacy.ok, true);
  assert.equal(privacy.hitCount, 0);
  assert.ok(privacy.scannedFiles.length > 0);

  // 禁止覆写已存在版本
  assert.throws(() => buildCleanDeliveryBundle({ sourceDir: src, outputDir: out, slug: 'synthetic-demo', version: 'v1.0' }), /禁止覆写/);
  // 源目录绝不被修改
  assert.ok(existsSync(join(src, 'qa-preview/qa-toolbar.mjs')));
  assert.ok(readFileSync(join(src, 'js/config.js'), 'utf8').includes('previewMode: true'));
});

test('SC-I1 正例：xdsite 预览轮次目录自动提取 assets/product 并清洗', (t) => {
  const root = tmpRoot(t, 'wave2i-clean-xdsite-');
  const src = join(root, 'xdsite-deploy.r1');
  put(src, 'assets/product/index.html', '<!doctype html><html><body><script src="js/config.js"></script></body></html>');
  put(src, 'assets/product/js/config.js', 'window.OnePageConfig = { previewMode: true };\n');
  const retainedPath = 'assets/retained/original/figma/x.png';
  const manifestCore = {
    schema: 'onepage-c-assets/v1', baseLanguage: 'cn', assets: [], fonts: [],
    retained: [{ path: retainedPath, kind: 'original', bytes: 12, sha256: 'a'.repeat(64), source: 'original/figma/x.png' }],
    measurement: { totalBytes: 12, warnings: [] },
    b3: { version: '1'.repeat(64), scopeVersion: '2'.repeat(64), manifestSha256: '3'.repeat(64) },
  };
  put(src, 'assets/product/assets/manifest.json', JSON.stringify({ ...manifestCore, version: sha256Hex(manifestCore) }));
  put(src, 'assets/product/qa-preview/stale.js', 'stale');
  put(src, 'assets/qa-preview/config.json', '{"fingerprint":"synthetic"}');
  put(src, 'worker-template.js', 'export default {};\n');
  put(src, 'xdsite-manifest.json', '{}\n');
  const result = buildCleanDeliveryBundle({ sourceDir: src, outputDir: join(root, 'out'), slug: 'preview-dir', version: 'v2.0' });
  assert.equal(result.status, 'pass', JSON.stringify(result.problems ?? result.reason));
  assert.ok(existsSync(join(result.dist, 'index.html')));
  assert.ok(!existsSync(join(result.dist, 'assets/product')));
  assert.ok(!existsSync(join(result.dist, 'qa-preview')));
  assert.ok(!readFileSync(join(result.dist, 'js/config.js'), 'utf8').includes('previewMode: true'));
  assert.ok(result.strippedArtifacts.some((row) => row.path === retainedPath && String(row.detail).includes('manifest.retained:')));
  const cleanedManifest = JSON.parse(readFileSync(join(result.dist, 'assets/manifest.json'), 'utf8'));
  assert.deepEqual(cleanedManifest.retained, [], '预览已裁剪的 retained 行必须同步清除');
  const { version: cleanedVersion, ...cleanedCore } = cleanedManifest;
  assert.equal(cleanedVersion, sha256Hex(cleanedCore), 'manifest.version 必须按去除 version 后重算');
});

test('SC-I1 隐私与敏感扫描：七类命中、白名单/对照零误报、auditCleanliness 拦截未关开关与 QA 残留', (t) => {
  const root = tmpRoot(t, 'wave2i-privacy-');
  // 对照组：.license.txt 邮箱跳过；运行时 === true 只读判断不误报；previewMode: false 不误报
  put(root, 'clean.js', "const bypass = config?.previewMode === true;\nconst attr = el.getAttribute('data-preview-mode') === 'true';\nconst cfg = { previewMode: false, previewBypassInputValidation: false };\n");
  put(root, 'fonts/synthetic.ttf.license.txt', 'Synthetic Font License\nContact: owner@synthetic.example.test\n');
  put(root, 'clean.html', '<!doctype html><html><body>合成正文</body></html>');
  put(root, 'assets/ui.css', '.task-dashboard-container{mask-image:url(mask-gradient-overlay.png)}\n');
  put(root, 'index.html', '<!doctype html><html><body><img src="assets/logo@2x.png"><img src="assets/icon@3x.webp"></body></html>');
  const clean = scanPrivacyAndSensitivity(root);
  assert.equal(clean.ok, true, JSON.stringify(clean.hits));

  // 七类命中逐项验证（合成密钥/令牌均拼接构造，避免静态字面量触发凭证扫描）
  const syntheticToken = 'g' + 'hp_' + 'a'.repeat(24);
  const syntheticSecret = 'synthetic-' + '00000000';
  const dir = join(root, 'hits');
  put(dir, 'js/config.js', 'window.OnePageConfig = { previewMode: true, previewBypassInputValidation: true };\nconst p = "/Users/fixture/work/page";\nconst ' + 'tok' + 'en = "' + syntheticToken + '";\n');
  put(dir, 'notes.txt', 'contact: synthetic.user@synthetic.example.test\nhttps://demo.workers.xd.team/page\nhttps://www.figma.com/design/SYNTH/file\n');
  put(dir, 'qa-preview/toolbar.js', 'export const x = 1;\n');
  put(dir, 'data.json', '{"testData": true}\n');
  put(dir, 'debug.js', '// TODO_REMOVE\nconst ' + 'api' + '_key = "' + syntheticSecret + '";\n');
  const jsonSecretKey = 'access' + '_token';
  const jsonSecret = 'synthetic-' + '11111111';
  put(dir, 'json-secret.json', '{' + JSON.stringify(jsonSecretKey) + ':' + JSON.stringify(jsonSecret) + '}\n');
  const escapedSecretKey = 'secret' + '_key';
  const escapedSecret = 'synthetic-' + '22222222';
  put(dir, 'escaped-secret.js', 'window.OnePageConfig = JSON.parse(' + JSON.stringify(JSON.stringify({ [escapedSecretKey]: escapedSecret })) + ');\n');
  const syntheticSk = 's' + 'k-proj-' + 'A'.repeat(24);
  put(dir, 'openai-key.js', 'const ' + 'api' + 'KeyValue = "' + syntheticSk + '";\n');
  const report = scanPrivacyAndSensitivity(dir);
  assert.equal(report.ok, false);
  const categories = new Set(report.hits.map((hit) => hit.category));
  for (const category of ['qa-preview', 'preview-switch', 'machine-path', 'personal-account', 'internal-url', 'secret-token', 'test-trace']) {
    assert.ok(categories.has(category), '应命中类别 ' + category + '，实际 ' + JSON.stringify(report.hits));
  }
  assert.equal(report.hitCount, report.hits.length);
  const serializedHits = JSON.stringify(report.hits);
  assert.ok(!serializedHits.includes(syntheticToken), 'detail 不得泄露完整令牌');
  assert.ok(!serializedHits.includes(syntheticSecret), 'detail 不得泄露完整密钥值');
  assert.ok(!serializedHits.includes(jsonSecret), 'detail 不得泄露 JSON 带引号键的完整密钥值');
  assert.ok(!serializedHits.includes(escapedSecret), 'detail 不得泄露 JSON.parse 转义引号键的完整密钥值');
  assert.ok(!serializedHits.includes(syntheticSk), 'detail 不得泄露完整 sk- 密钥值');
  assert.ok(report.hits.some((hit) => hit.category === 'secret-token' && hit.rule === 'openai-style-key' && hit.file === 'openai-key.js' && hit.detail === 'sk-p…[REDACTED]'), JSON.stringify(report.hits));
  assert.ok(report.hits.some((hit) => hit.category === 'personal-account' && hit.file === 'notes.txt' && hit.detail === 'synthetic.user@synthetic.example.test'));
  assert.ok(report.hits.some((hit) => hit.category === 'secret-token' && hit.rule === 'credential-assignment' && hit.detail === ('api' + '_key: [REDACTED]')), JSON.stringify(report.hits));
  assert.ok(report.hits.some((hit) => hit.category === 'secret-token' && hit.rule === 'credential-assignment' && hit.detail === ('access' + '_token: [REDACTED]') && hit.file === 'json-secret.json'), JSON.stringify(report.hits));
  assert.ok(report.hits.some((hit) => hit.category === 'secret-token' && hit.rule === 'credential-assignment' && hit.detail === ('secret' + '_key: [REDACTED]') && hit.file === 'escaped-secret.js'), JSON.stringify(report.hits));
  // allowEmails 白名单
  const allowed = scanPrivacyAndSensitivity(dir, undefined, { allowEmails: ['synthetic.user@synthetic.example.test'] });
  assert.ok(!allowed.hits.some((hit) => hit.category === 'personal-account'), '白名单邮箱不得命中');

  // auditCleanliness 拦截未关预览开关与 /api/qa-comments 残留
  const acRoot = join(root, 'audit');
  put(acRoot, 'index.html', '<!doctype html><html><body><script src="js/config.js"></script></body></html>');
  put(acRoot, 'js/config.js', 'window.OnePageConfig = { previewMode: true };\nconst ' + 'tok' + 'en = "' + syntheticToken + '";\n');
  let auditFiles = fileHashes(acRoot);
  let audit = auditCleanliness(acRoot, auditFiles);
  assert.ok(audit.problems.some((row) => row.file === 'js/config.js' && /预览免检开关未关闭/.test(row.reason)), JSON.stringify(audit.problems));
  assert.ok(!JSON.stringify(audit.problems).includes(syntheticToken), 'problems 不得泄露完整令牌');

  const qaRoot = join(root, 'audit-qa');
  put(qaRoot, 'index.html', '<!doctype html><html><body><script>fetch("/api/qa-comments?pageKey=x")</script></body></html>');
  auditFiles = fileHashes(qaRoot);
  audit = auditCleanliness(qaRoot, auditFiles);
  assert.ok(audit.problems.some((row) => row.file === 'index.html' && /QA 预览壳残留/.test(row.reason)), JSON.stringify(audit.problems));
});

test('SC-I1 JSON.parse 转义引号开关：privacy/audit/模式差异均检出，false 值不误报', (t) => {
  const root = tmpRoot(t, 'wave2i-escaped-');
  const config = { previewMode: true, previewBypassInputValidation: true, bypassInputValidation: true, testData: true };
  const dir = join(root, 'escaped');
  put(dir, 'js/config.js', 'window.OnePageConfig = JSON.parse(' + JSON.stringify(JSON.stringify(config)) + ');\n');
  put(dir, 'index.html', '<!doctype html><html><body><script src="js/config.js"></script></body></html>');
  const privacy = scanPrivacyAndSensitivity(dir);
  assert.ok(privacy.hits.some((hit) => hit.category === 'preview-switch' && hit.rule === 'assignment:previewMode'), JSON.stringify(privacy.hits));
  assert.ok(privacy.hits.some((hit) => hit.category === 'preview-switch' && hit.rule === 'assignment:previewBypassInputValidation'));
  assert.ok(privacy.hits.some((hit) => hit.category === 'test-trace' && hit.rule === 'test-data-samples'));
  const files = fileHashes(dir);
  const diff = buildModeSwitchDiff(dir, files);
  assert.equal(diff.strictValidationEnforced, false);
  assert.ok(diff.violations.some((row) => row.switch === 'previewMode' && row.file === 'js/config.js'));
  assert.ok(diff.violations.some((row) => row.switch === 'previewBypassInputValidation' && row.file === 'js/config.js'));
  assert.ok(diff.violations.some((row) => row.switch === 'testDataSamples' && row.file === 'js/config.js'));
  const audit = auditCleanliness(dir, files);
  assert.ok(audit.problems.some((row) => row.file === 'js/config.js' && /预览免检开关未关闭/.test(row.reason)));
  assert.ok(audit.problems.some((row) => row.file === 'js/config.js' && /模拟测试数据/.test(row.reason)));

  const cleanDir = join(root, 'clean');
  const cleanConfig = { previewMode: false, previewBypassInputValidation: false, bypassInputValidation: false, testData: false };
  put(cleanDir, 'js/config.js', 'window.OnePageConfig = JSON.parse(' + JSON.stringify(JSON.stringify(cleanConfig)) + ');\n');
  put(cleanDir, 'index.html', '<!doctype html><html><body><script src="js/config.js"></script></body></html>');
  const cleanPrivacy = scanPrivacyAndSensitivity(cleanDir);
  assert.equal(cleanPrivacy.ok, true, JSON.stringify(cleanPrivacy.hits));
  const cleanDiff = buildModeSwitchDiff(cleanDir, fileHashes(cleanDir));
  assert.equal(cleanDiff.strictValidationEnforced, true, JSON.stringify(cleanDiff.violations));
  assert.deepEqual(auditCleanliness(cleanDir, fileHashes(cleanDir)).problems, []);
});

test('SC-I1 JS 赋值语法预览开关：检出/阻断并清洗归零，比较运算不误报', (t) => {
  const root = tmpRoot(t, 'wave2i-assign-');
  const dir = join(root, 'assign');
  put(dir, 'js/config.js', 'window.OnePageConfig.previewMode = true;\nwindow.OnePageConfig.previewBypassInputValidation = true;\n');
  put(dir, 'index.html', '<!doctype html><html><body><script src="js/config.js"></script></body></html>');
  const privacy = scanPrivacyAndSensitivity(dir);
  assert.ok(privacy.hits.some((hit) => hit.category === 'preview-switch' && hit.rule === 'assignment:previewMode'), JSON.stringify(privacy.hits));
  assert.ok(privacy.hits.some((hit) => hit.category === 'preview-switch' && hit.rule === 'assignment:previewBypassInputValidation'), JSON.stringify(privacy.hits));
  const files = fileHashes(dir);
  const diff = buildModeSwitchDiff(dir, files);
  assert.equal(diff.strictValidationEnforced, false);
  assert.ok(diff.violations.some((row) => row.switch === 'previewMode' && row.file === 'js/config.js'));
  assert.ok(diff.violations.some((row) => row.switch === 'previewBypassInputValidation' && row.file === 'js/config.js'));
  const audit = auditCleanliness(dir, files);
  assert.ok(audit.problems.some((row) => row.file === 'js/config.js' && /预览免检开关未关闭/.test(row.reason)), JSON.stringify(audit.problems));

  const cmpDir = join(root, 'cmp');
  put(cmpDir, 'cmp.js', 'const a = config?.previewMode === true;\nif (config.previewMode !== true) {}\nconst b = config.previewBypassInputValidation == true;\n');
  assert.equal(scanPrivacyAndSensitivity(cmpDir).ok, true, '比较运算不得误报为预览开关');

  const src = cleanSourceFixture(join(root, 'src'), {
    'js/config.js': 'window.OnePageConfig.previewMode = true;\nwindow.OnePageConfig.previewBypassInputValidation = true;\n',
  });
  const result = buildCleanDeliveryBundle({ sourceDir: src, outputDir: join(root, 'out'), slug: 'assign-clean', version: 'v1.0' });
  assert.equal(result.status, 'pass', JSON.stringify(result.problems ?? result.reason));
  const cleaned = readFileSync(join(result.dist, 'js/config.js'), 'utf8');
  assert.ok(cleaned.includes('window.OnePageConfig.previewMode = false;'), cleaned);
  assert.ok(cleaned.includes('window.OnePageConfig.previewBypassInputValidation = false;'), cleaned);
  assert.ok(!/=\s*true\b/.test(cleaned), cleaned);
  assert.ok(result.strippedArtifacts.some((row) => row.action === 'reset-preview-switch' && row.path === 'js/config.js'));
});

test('SC-I1 JS 赋值语法 testData：auditCleanliness 与 buildModeSwitchDiff 同步检出并阻断', (t) => {
  const root = tmpRoot(t, 'wave2i-testdata-assign-');
  const dir = join(root, 'assign-testdata');
  put(dir, 'js/config.js', 'window.OnePageConfig.testData = true;\n');
  put(dir, 'index.html', '<!doctype html><html><body><script src="js/config.js"></script></body></html>');
  const files = fileHashes(dir);
  const audit = auditCleanliness(dir, files);
  assert.ok(audit.problems.length > 0, JSON.stringify(audit.problems));
  assert.ok(audit.problems.some((row) => row.file === 'js/config.js' && /模拟测试数据/.test(row.reason)), JSON.stringify(audit.problems));
  const diff = buildModeSwitchDiff(dir, files);
  assert.equal(diff.strictValidationEnforced, false);
  assert.ok(diff.violations.length > 0);
  assert.ok(diff.violations.some((row) => row.switch === 'testDataSamples' && row.file === 'js/config.js'), JSON.stringify(diff.violations));
});

test('SC-I1 反例：输出目录与源目录重叠或位于源目录内部硬拒绝且不修改源目录', (t) => {
  const root = tmpRoot(t, 'wave2i-overlap-');
  const src = cleanSourceFixture(root);
  const before = fileHashes(src);
  assert.throws(() => buildCleanDeliveryBundle({ sourceDir: src, outputDir: src, slug: 'overlap', version: 'v1.0' }), /不得与源目录重叠或互相包含/);
  const nested = join(src, 'deliverables');
  assert.throws(() => buildCleanDeliveryBundle({ sourceDir: src, outputDir: nested, slug: 'overlap', version: 'v1.0' }), /不得与源目录重叠或互相包含/);
  assert.deepEqual(fileHashes(src), before, '拒绝时不得修改源目录');
  assert.equal(existsSync(nested), false, '拒绝时不得创建输出目录');
});

test('SC-I1 反例：清洗后仍含本机路径/邮箱/令牌/内网链接/testData 一律阻断且不产出目录', (t) => {
  const cases = [
    ['machine-path', { 'notes.txt': '/Users/fixture/private/source.psd' }, 'machine-path'],
    ['email', { 'notes.txt': 'owner@synthetic.example.test' }, 'personal-account'],
    ['token', { 'js/config.js': 'window.OnePageConfig = { ' + 'tok' + 'en: "' + 'g' + 'hp_' + 'b'.repeat(24) + '" };\n' }, 'secret-token'],
    ['url', { 'notes.txt': 'https://demo.workers.xd.team/page' }, 'internal-url'],
    ['testData', { 'data.json': '{"testData": true}\n' }, 'test-trace'],
  ];
  const root = tmpRoot(t, 'wave2i-blocked-');
  for (const [label, extra, category] of cases) {
    const src = cleanSourceFixture(join(root, label), extra);
    const out = join(root, 'out-' + label);
    const slug = 'blocked-' + label.toLowerCase();
    const result = buildCleanDeliveryBundle({ sourceDir: src, outputDir: out, slug, version: 'v1.0' });
    assert.equal(result.status, 'blocked', label + ' 必须阻断');
    assert.ok(result.privacy.hits.some((hit) => hit.category === category), label + ' 应命中 ' + category + ': ' + JSON.stringify(result.privacy.hits));
    assert.equal(existsSync(join(out, slug + '-v1.0')), false, '阻断时不得发布交付包');
  }
});

// ---------- SC-I2: 目标站点锁 + 部署后冒烟闸（仅本机 http.createServer） ----------
const smokeTarget = {
  project: 'fixture:1:2', siteId: 'synthetic-site', slug: 'synthetic-smoke',
  url: 'https://synthetic-smoke.workers.xd.team/', exposure: 'internal', accessMode: 'org', acl: [],
};
const smokeSiteLock = {
  schema: 'onepage-xdsite-site-lock/v1', project: smokeTarget.project, siteId: smokeTarget.siteId,
  slug: smokeTarget.slug, url: smokeTarget.url, allowedSlugs: [smokeTarget.slug, 'other-allowed'],
};
const smokeManifest = {
  binding: { project: smokeTarget.project },
  files: {
    'assets/product/cn.html': { bytes: 1, sha256: 'a'.repeat(64) },
    'assets/product/en.html': { bytes: 1, sha256: 'b'.repeat(64) },
    'assets/product/js/config.js': { bytes: 1, sha256: 'c'.repeat(64) },
    'assets/product/css/main.css': { bytes: 1, sha256: 'd'.repeat(64) },
    'assets/product/assets/manifest.json': { bytes: 1, sha256: 'e'.repeat(64) },
  },
};

async function withSmokeServer(t) {
  const state = {
    requests: 0,
    enStatus: 200,
    enBody: '<!doctype html><html><body>EN</body></html>',
    commentsStatus: 200,
    commentsBody: '{"durable":true,"comments":[]}',
    jsStatus: 200,
    jsBody: 'window.__ready = true;\n',
    manifestStatus: 200,
    manifestBody: '{"schema":"synthetic"}\n',
    cssBody: 'body{margin:0}\n',
  };
  const server = createServer((req, res) => {
    state.requests += 1;
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/product/real/cn.html') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<html><body>CN</body></html>'); }
    if (url.pathname === '/product/real/en.html') { res.writeHead(state.enStatus, { 'content-type': 'text/html' }); return res.end(state.enBody); }
    if (url.pathname === '/api/qa-comments') {
      state.pageKey = url.searchParams.get('pageKey');
      res.writeHead(state.commentsStatus, { 'content-type': 'application/json' });
      return res.end(state.commentsBody);
    }
    if (url.pathname === '/product/real/js/config.js') { res.writeHead(state.jsStatus, { 'content-type': 'text/javascript' }); return res.end(state.jsBody); }
    if (url.pathname === '/product/real/assets/manifest.json') { res.writeHead(state.manifestStatus, { 'content-type': 'application/json' }); return res.end(state.manifestBody); }
    if (url.pathname === '/product/real/css/main.css') { res.writeHead(200, { 'content-type': 'text/css' }); return res.end(state.cssBody); }
    if (url.pathname === '/qa-preview/') { res.writeHead(state.shellStatus ?? 200, { 'content-type': 'text/html' }); return res.end('<html>qa</html>'); }
    res.writeHead(404); return res.end('not found');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const baseUrl = 'http://127.0.0.1:' + server.address().port + '/';
  return { state, baseUrl };
}

test('P0-19 仅评论故障允许预览，严格检查仍失败，重测只确认读取', async (t) => {
  const { state, baseUrl } = await withSmokeServer(t);
  const options = { baseUrl, languages: ['cn'], manifest: smokeManifest, siteLock: smokeSiteLock,
    target: smokeTarget, commentPageId: 'round-1' };
  state.commentsStatus = 503;
  const failed = await runPostDeploySmoke(options);
  assert.equal(failed.ok, false);
  assert.equal(failed.delivery.previewAllowed, true);
  assert.equal(failed.delivery.commentRead, 'failed');
  assert.match(failed.delivery.message, /评论异常.*503.*修复.*复验/);
  assert.equal(state.pageKey, 'round-1');
  await assert.rejects(assertPostDeploySmoke(options), /503/);
  state.commentsStatus = 200;
  const fixed = await runPostDeploySmoke(options);
  assert.equal(fixed.ok, true);
  assert.equal(fixed.delivery.commentRead, 'passed');
  assert.equal(fixed.delivery.commentWrite, 'unverified');
  assert.match(fixed.delivery.message, /写入未验证/);
  assert.equal(failed.delivery.commentRead, 'failed');
});

test('P0-19 登录、无效回执、未检查及混合故障分别处理', async (t) => {
  const { state, baseUrl } = await withSmokeServer(t);
  const run = (extra = {}) => runPostDeploySmoke({ baseUrl, languages: ['cn'], manifest: smokeManifest,
    siteLock: smokeSiteLock, target: smokeTarget, commentPageId: 'round-1', ...extra });
  for (const body of ['<html>Login</html>', '{}', '{"durable":false,"comments":[]}', '{"durable":true,"comments":{}}']) {
    state.commentsBody = body;
    const report = await run();
    assert.equal(report.ok, false);
    assert.equal(report.delivery.commentRead, 'failed');
    assert.equal(report.delivery.previewAllowed, true);
  }
  state.commentsStatus = 401;
  assert.match((await run()).delivery.message, /登录/);
  for (const extra of [{ commentApi: '' }, { commentPageId: '' }]) {
    const report = await run(extra);
    assert.equal(report.delivery.commentRead, 'unverified');
    assert.match(report.delivery.message, /评论未验证/);
  }
  state.shellStatus = 404;
  const mixed = await run();
  assert.equal(mixed.delivery.previewAllowed, false);
  assert.match(mixed.delivery.message, /评论异常/);
  assert.equal((await run({ siteLock: null })).delivery.previewAllowed, false);
  assert.equal((await run({ checkQaShell: false })).delivery.previewAllowed, false);
});

test('SC-I2 冒烟正例：200 全通、目标清单完整并返回通过报告', async (t) => {
  const { state, baseUrl } = await withSmokeServer(t);
  const targets = collectSmokeTargets({
    baseUrl, languages: ['cn', 'en'], commentPageId: 'page-synthetic', commentApi: '/api/qa-comments',
    manifest: smokeManifest, productPrefix: '/product/real/', checkQaShell: true,
  });
  assert.equal(targets.filter((row) => row.kind === 'html').length, 2);
  assert.ok(targets.some((row) => row.kind === 'comment-api' && row.url.includes('pageKey=page-synthetic')));
  assert.ok(targets.some((row) => row.kind === 'asset' && row.path.endsWith('/js/config.js')));
  assert.ok(targets.some((row) => row.kind === 'asset' && row.path.endsWith('/css/main.css')));
  assert.ok(targets.some((row) => row.kind === 'asset' && row.path.endsWith('/assets/manifest.json')));
  assert.ok(targets.some((row) => row.kind === 'qa-shell'));

  const report = await runPostDeploySmoke({
    baseUrl, languages: ['cn', 'en'], commentPageId: 'page-synthetic', manifest: smokeManifest,
    siteLock: smokeSiteLock, target: smokeTarget, requireSiteLock: true,
  });
  assert.equal(report.schema, 'onepage-xdsite-smoke-report/v1');
  assert.equal(report.ok, true, JSON.stringify(report.failures));
  assert.equal(report.checkedCount, 7);
  assert.equal(report.passedCount, 7);
  assert.equal(report.failedCount, 0);
  assert.equal(report.siteLock.slug, smokeTarget.slug);
  assert.ok(state.requests >= 7);
  const asserted = await assertPostDeploySmoke({
    baseUrl, languages: ['cn', 'en'], commentPageId: 'page-synthetic', manifest: smokeManifest,
    siteLock: smokeSiteLock, target: smokeTarget,
  });
  assert.equal(asserted.ok, true);
});

test('SC-I2 站点锁缺失/不匹配硬阻断且零 HTTP 请求；buildPlan 正反例', async (t) => {
  const { state, baseUrl } = await withSmokeServer(t);
  for (const lock of [undefined, { ...smokeSiteLock, project: 'other:9:9' }, { ...smokeSiteLock, siteId: 'other' }, { ...smokeSiteLock, slug: 'other' }, { ...smokeSiteLock, allowedSlugs: ['only-other'] }]) {
    state.requests = 0;
    const report = await runPostDeploySmoke({
      baseUrl, languages: ['cn'], manifest: smokeManifest, siteLock: lock, target: smokeTarget, requireSiteLock: true,
    });
    assert.equal(report.ok, false);
    assert.equal(report.blockedBy, 'site-lock');
    assert.equal(report.checkedCount, 0);
    assert.equal(report.passedCount, 0);
    assert.equal(report.failedCount, 1);
    assert.deepEqual(report.results, []);
    assert.equal(report.failures[0].kind, 'site-lock');
    assert.match(report.summary, /^目标站点锁定校验失败：/);
    assert.equal(state.requests, 0, '站点锁阻断禁止发出 HTTP 请求');
  }
  await assert.rejects(() => assertPostDeploySmoke({
    baseUrl, languages: ['cn'], manifest: smokeManifest, siteLock: undefined, target: smokeTarget,
  }), /目标站点锁定校验失败/);

  const manifestSha256 = 'a'.repeat(64);
  const round = { manifestSha256, manifest: { binding: { project: smokeTarget.project }, round: 1, files: { 'worker-template.js': { bytes: 1, sha256: 'b'.repeat(64) } } } };
  const site = { schema: 'onepage-xdsite-project-target/v1', ...smokeTarget };
  const live = { schema: 'onepage-xdsite-plugin-readback/v1', ...smokeTarget, deploymentId: 'prior' };
  const confirmation = { schema: 'onepage-xdsite-deploy-confirmation/v1', target: smokeTarget, manifestSha256, previousDeploymentId: 'prior', basis: '仅用于隔离测试' };
  const plan = buildPlan(round, site, live, confirmation, { siteLock: smokeSiteLock });
  assert.equal(plan.siteLock.slug, smokeTarget.slug);
  assert.equal(plan.siteLock.project, smokeTarget.project);
  assert.throws(() => buildPlan(round, site, live, confirmation, { siteLock: { ...smokeSiteLock, project: 'other:9:9' } }), /目标站点锁定校验失败/);
  assert.throws(() => buildPlan(round, site, live, confirmation, { requireSiteLock: true }), /目标站点锁定校验失败/);
});

test('SC-I2 反例：HTML 404、评论 API 500/非 JSON、关键静态资源 404/空体均阻断', async (t) => {
  const { state, baseUrl } = await withSmokeServer(t);
  const run = (extra = {}) => runPostDeploySmoke({
    baseUrl, languages: ['cn', 'en'], commentPageId: 'page-synthetic', manifest: smokeManifest,
    siteLock: smokeSiteLock, target: smokeTarget, ...extra,
  });

  state.enStatus = 404; state.enBody = 'missing';
  let report = await run();
  assert.equal(report.ok, false);
  assert.ok(report.failures.some((row) => row.kind === 'html' && row.language === 'en' && /HTTP 状态非 200/.test(row.reason)));
  state.enStatus = 200; state.enBody = '<!doctype html><html><body>EN</body></html>';

  state.commentsStatus = 500; state.commentsBody = 'server error';
  report = await run();
  assert.equal(report.ok, false);
  assert.ok(report.failures.some((row) => row.kind === 'comment-api' && /HTTP 状态非 200/.test(row.reason)));
  state.commentsStatus = 200; state.commentsBody = 'not-json';
  report = await run();
  assert.equal(report.ok, false);
  assert.ok(report.failures.some((row) => row.kind === 'comment-api' && /不是合法 JSON/.test(row.reason)));
  state.commentsBody = '{"durable":true,"comments":[]}';

  state.jsStatus = 404; state.jsBody = 'missing';
  report = await run();
  assert.equal(report.ok, false);
  assert.ok(report.failures.some((row) => row.kind === 'asset' && row.path.endsWith('/js/config.js') && /HTTP 状态非 200/.test(row.reason)));
  state.jsStatus = 200; state.jsBody = '';

  report = await run();
  assert.equal(report.ok, false);
  assert.ok(report.failures.some((row) => row.kind === 'asset' && row.path.endsWith('/js/config.js') && /响应体为空/.test(row.reason)));
  state.jsBody = 'window.__ready = true;\n';

  report = await run({ criticalAssets: ['assets/missing-extra.js'] });
  assert.equal(report.ok, false);
  assert.ok(report.failures.some((row) => row.kind === 'asset' && row.path.endsWith('/assets/missing-extra.js') && /HTTP 状态非 200/.test(row.reason)));
  await assert.rejects(() => assertPostDeploySmoke({
    baseUrl, languages: ['cn', 'en'], commentPageId: 'page-synthetic', manifest: smokeManifest,
    siteLock: smokeSiteLock, target: smokeTarget, criticalAssets: ['assets/missing-extra.js'],
  }), /部署后冒烟校验未通过/);
});

test('SC-I2 超时覆盖响应体：200 响应头后不结束响应体在 timeoutMs 内返回失败不挂起', async (t) => {
  const server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.write('<html><body>partial');
    // 故意不调用 res.end()，模拟响应体卡住
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => {
    server.closeAllConnections?.();
    server.close(resolve);
  }));
  const baseUrl = 'http://127.0.0.1:' + server.address().port + '/';
  const started = Date.now();
  const report = await runPostDeploySmoke({
    baseUrl, languages: ['cn'], commentApi: '', manifest: null,
    siteLock: smokeSiteLock, target: smokeTarget, requireSiteLock: true,
    timeoutMs: 150, checkQaShell: false,
  });
  const elapsed = Date.now() - started;
  assert.equal(report.ok, false);
  assert.ok(elapsed < 3000, '响应体超时必须及时返回，实际耗时 ' + elapsed + 'ms');
  assert.ok(report.failures.some((row) => row.kind === 'html'), JSON.stringify(report.failures));
});

test('SC-I2 CLI 参数边界：approve 不接受并静默忽略 site-lock，deploy 仍接受', () => {
  assert.equal(xdsiteMain('approve', ['--help', '--site-lock', 'synthetic.json']), 1);
  assert.equal(xdsiteMain('deploy', ['--help', '--site-lock', 'synthetic.json']), 0);
});

// ---------- #292: P 压缩排除 assets/retained/** ----------
function makeApprovedChain(t, { retained = false, illegalReference = false } = {}) {
  const root = tmpRoot(t, 'wave2i-p-');
  const fontPath = join(root, 'wave-test.ttf');
  buildFont(fontPath);
  const fontBytes = readFileSync(fontPath);
  const fontSha = byteDigest(fontBytes);
  const extraPageFiles = {
    ['css/font/' + fontSha + '.ttf']: fontBytes,
    ['css/font/' + fontSha + '.ttf.license.txt']: 'synthetic license\n',
    'assets/noise.png': noisyPng(64, 64),
  };
  const retainedPath = 'assets/retained/original/figma/synthetic-orig.png';
  let retainedBytes;
  if (retained) {
    retainedBytes = noisyPng(300, 200);
    extraPageFiles[retainedPath] = retainedBytes;
  }
  const htmlExtra = '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="css/styles.css"><title>x</title></head><body>'
    + '<script src="js/config.js"></script><script src="js/main.js"></script><img src="assets/noise.png">'
    + (illegalReference ? '<img src="' + retainedPath + '">' : '') + '</body></html>';
  extraPageFiles['css/styles.css'] = '@font-face{font-family:\'Wave Test Sans\';src:url(font/' + fontSha + '.ttf)}\nbody{margin:0}\n';
  extraPageFiles['cn.html'] = htmlExtra;
  const describeBytes = (bytes) => ({ bytes: bytes.length, sha256: byteDigest(Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes)) });
  const manifestAssets = [{ path: 'assets/noise.png', format: 'png', lossless: true, hasAlpha: false,
    end: 'pc', nodeId: 'n:art', scope: 'page', ...describeBytes(extraPageFiles['assets/noise.png']) }];
  const license = { path: 'css/font/' + fontSha + '.ttf.license.txt', ...describeBytes(extraPageFiles['css/font/' + fontSha + '.ttf.license.txt']) };
  const manifestFonts = [{ path: 'css/font/' + fontSha + '.ttf', format: 'ttf', language: 'cn', source: 'synthetic',
    faces: ['f1'], ...describeBytes(extraPageFiles['css/font/' + fontSha + '.ttf']), license }];
  const manifestRetained = retained ? [{ path: retainedPath, kind: 'original', source: 'assets/retained/original/figma/synthetic-orig.png', ...describeBytes(retainedBytes) }] : [];
  const fixture = buildAcceptanceFixture({
    extraPageFiles, manifestAssets, manifestFonts, manifestRetained,
    manifestMeasurement: { totalBytes: manifestAssets[0].bytes + manifestFonts[0].bytes + license.bytes + (retained ? retainedBytes.length : 0), warnings: [] },
  });
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }));
  const confirmation = { schema: 'onepage-d-dialogue-confirmation/v1', basis: '合成验收', designer: '合成', fingerprint: undefined };
  const accepted = inspectAcceptance({
    check: fixture.stageRecord, pagePack: fixture.pack, pageVersion: fixture.pageVersion,
    checkVersion: fixture.checkVersion, scopeVersion: fixture.scopeVersion,
  });
  confirmation.fingerprint = accepted.fingerprint;
  confirmation.basis = reviewReply('D', accepted.fingerprint);
  const confirmationPath = join(root, 'confirmation.json');
  writeFileSync(confirmationPath, JSON.stringify(confirmation));
  const approvalDir = join(root, 'd-approved');
  const approved = approve({
    check: fixture.stageRecord, pagePack: fixture.pack, pageVersion: fixture.pageVersion,
    checkVersion: fixture.checkVersion, scopeVersion: fixture.scopeVersion,
    confirmation: confirmationPath, confirmationSha256: byteDigest(readFileSync(confirmationPath)),
    output: approvalDir,
  });
  const translations = join(root, 'translations.json');
  writeFileSync(translations, JSON.stringify({ targetLanguages: ['cn'], matched: { cn: { 'copy.title': 'Title A', 'copy.body': '甲乙' } }, pending: {} }));
  return {
    root, fixture, retainedPath, retainedBytes,
    options: {
      approval: join(approvalDir, 'stage-record.json'), approvalVersion: approved.version,
      check: fixture.stageRecord, pagePack: fixture.pack, pageVersion: fixture.pageVersion,
      checkVersion: fixture.checkVersion, scopeVersion: fixture.scopeVersion,
      translations, python: PYTHON,
    },
  };
}

test('P(#292) 正例：retained 原件不计入预算/不转码、主链字节不变、sourceFiles 完整、checkPEntry 与压缩轮次对账通过', { skip: skipEnv }, (t) => {
  const chain = makeApprovedChain(t, { retained: true });
  assert.ok(chain.retainedBytes.length > 100_000, '合成 retained 必须足够大');
  const before = fileHashesForTree(chain.fixture.pack);
  const root = tmpRoot(t, 'wave2i-p-out-');
  const output = join(root, 'p-copy');
  const evidence = join(root, 'p-evidence');
  const result = runPCompress({ ...chain.options, output, evidence, budgetBytes: 100_000 });
  assert.equal(result.status, 'pass', result.reason ?? '');
  assert.equal(result.excludedRetainedBytes, chain.retainedBytes.length);
  assert.ok(result.actualBytes < 100_000 && result.estimateBytes <= 100_000, 'retained 不得撑破预算');
  const report = JSON.parse(readFileSync(join(evidence, P_REPORT), 'utf8'));
  assert.equal(report.result.excludedRetainedBytes, chain.retainedBytes.length);
  assert.equal(report.result.actualBytes, result.actualBytes);
  assert.deepEqual(report.excludedRetained, [{
    path: chain.retainedPath, bytes: chain.retainedBytes.length, sha256: byteDigest(chain.retainedBytes),
  }]);
  assert.equal(report.sourceFiles['page/' + chain.retainedPath], byteDigest(chain.retainedBytes), 'sourceFiles 必须保留 retained 指纹');
  assert.equal(report.sourceFiles['page/cn.html'], chain.fixture.metaBody.files['page/cn.html'].sha256);
  assert.equal(existsSync(join(output, chain.retainedPath)), false, '副本不得写入 retained');
  assert.equal(existsSync(join(output, chain.retainedPath.replace(/\.png$/, '.webp'))), false, 'retained 不得被转码');
  assert.ok(existsSync(join(output, 'assets/noise.webp')), '正文图片仍应正常压缩');
  const checked = checkPEntry(result.stagePath, { expectedOutputVersion: result.version, copyDir: output });
  assert.equal(checked.ok, true, checked.reason);
  assert.deepEqual(fileHashesForTree(chain.fixture.pack), before, '主链字节不得变化');

  // directoryBytes / compressTree 直接调用也排除 retained
  const bare = join(root, 'bare');
  put(bare, 'assets/retained/original/figma/orig.png', chain.retainedBytes);
  put(bare, 'assets/keep.png', noisyPng(32, 32));
  put(bare, 'index.html', '<img src="assets/keep.png">');
  assert.equal(directoryBytes(bare), statSync(join(bare, 'assets/keep.png')).size + statSync(join(bare, 'index.html')).size);
  assert.ok(isRetainedPath(chain.retainedPath));
  compressTree(bare, { quality: 70, chars: 'AB', python: PYTHON });
  assert.equal(readFileSync(join(bare, 'assets/retained/original/figma/orig.png')).length, chain.retainedBytes.length, 'retained 原样保留');
  assert.equal(existsSync(join(bare, 'assets/retained/original/figma/orig.webp')), false);

  // 与 buildPreviewSite 产出的压缩轮次结构对账：inspectRound 通过
  const roundParent = join(root, 'sites');
  const roundDir = join(roundParent, 'xdsite-deploy.r1');
  const productDir = join(roundDir, 'assets/product');
  const original = join(chain.fixture.pack, 'page');
  for (const rel of walk(join(output))) {
    put(productDir, rel, readFileSync(join(output, rel)));
  }
  const { version: pVersion, subsetText: _subsetText, ...pReportBody } = report;
  const pruned = [chain.retainedPath].sort();
  const origManifestBytes = readFileSync(join(original, 'assets/manifest.json'));
  const compression = {
    pVersion,
    pReport: pReportBody,
    estimateBytes: report.result.estimateBytes,
    budgetBytes: 100_000,
    actualBytes: report.result.actualBytes,
    parameters: report.parameters,
    mapping: report.mapping,
    assetManifestSource: origManifestBytes.toString('utf8'),
    pruned,
  };
  const binding = {
    project: 'fixture:1:2',
    approval: { kind: 'd-design-approved', version: chain.options.approvalVersion, digest: byteDigest(readFileSync(chain.options.approval)), scopeVersion: chain.options.scopeVersion },
    files: chain.fixture.metaBody.files,
  };
  const roundFiles = Object.fromEntries(walk(roundDir).map((rel) => [rel, { bytes: statSync(join(roundDir, rel)).size, sha256: byteDigest(readFileSync(join(roundDir, rel))) }]));
  const roundManifest = {
    schema: 'onepage-xdsite-preview/v1', round: 1, binding, fingerprint: sha256Hex(binding),
    compression, files: roundFiles,
  };
  put(roundDir, 'xdsite-manifest.json', Buffer.from(JSON.stringify(roundManifest) + '\n'));
  const verified = inspectRound(roundDir, { pRecord: evidence, pVersion });
  assert.equal(verified.manifest.round, 1);
  assert.ok(verified.manifest.files['assets/product/cn.html']);
  assert.ok(!Object.hasOwn(verified.manifest.files, 'assets/product/' + chain.retainedPath), '轮次副本不含 retained');
});

function walk(dir, prefix = '') {
  const out = [];
  for (const name of readdirSync(join(dir, prefix)).sort()) {
    const rel = prefix ? prefix + '/' + name : name;
    const stat = statSync(join(dir, rel));
    if (stat.isDirectory()) out.push(...walk(dir, rel));
    else if (stat.isFile()) out.push(rel);
  }
  return out;
}

function fileHashesForTree(dir) {
  return Object.fromEntries(walk(dir).map((rel) => [rel, byteDigest(readFileSync(join(dir, rel)))]));
}

test('P(#292) 反例：页面正文非法引用 retained 被拒绝；真实正文图片超预算仍 fail', { skip: skipEnv }, (t) => {
  const chain = makeApprovedChain(t, { retained: true, illegalReference: true });
  const root = tmpRoot(t, 'wave2i-p-neg-');
  assert.throws(() => runPCompress({
    ...chain.options, output: join(root, 'p-copy'), evidence: join(root, 'p-evidence'), budgetBytes: 100_000,
  }), /retained 溯源资产被页面文本直接引用，禁止排除/);

  const chain2 = makeApprovedChain(t, { retained: false });
  const root2 = tmpRoot(t, 'wave2i-p-budget-');
  const failed = runPCompress({
    ...chain2.options, output: join(root2, 'p-copy'), evidence: join(root2, 'p-evidence'), budgetBytes: 10,
  });
  assert.equal(failed.status, 'fail');
  assert.ok(failed.estimateBytes > 10);
  const checked = checkPEntry(failed.stagePath, { expectedOutputVersion: failed.version, copyDir: join(root2, 'p-copy') });
  assert.equal(checked.ok, false);
});
