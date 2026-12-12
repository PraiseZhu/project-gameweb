// P 预览压缩（issue #250）测试：合成页 + 合成字体 + 合成 PNG，不用真实素材。
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { pillowPython } from './helpers/python.mjs';
import { buildAcceptanceFixture } from './helpers/acceptance-fixture.mjs';
import { approve } from '../src/d-accept.mjs';
import { runPCompress, checkPEntry, collectChars, subsetChars, compressTree, recompressWithParams, P_REPORT } from '../src/p-compress/p-compress.mjs';
import { byteDigest } from '../src/handoff-check.mjs';
import { sha256Hex } from '../src/canonical.mjs';

const python = process.env.PYTHON ?? 'python3';
function hasPythonEnv() {
  try {
    pillowPython();
    const r = execFileSync(python, ['-c', 'import brotli, fontTools; from PIL import Image'], { stdio: 'pipe' });
    return true;
  } catch { return false; }
}
const skipEnv = hasPythonEnv() ? false : '需要 Python + Pillow + fontTools + brotli';

function tmpRoot(t) {
  const root = mkdtempSync(join(tmpdir(), 'p-test-'));
  if (!process.env.KEEP_P_TMP) t.after(() => rmSync(root, { recursive: true, force: true }));
  else console.log('KEPT', root);
  return root;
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
fb.setupNameTable({"familyName": "PTest Sans", "styleName": "Regular"})
fb.setupPost()
fb.setupMaxp()
fb.save(sys.argv[1])
`;
  execFileSync(python, ['-c', code, path], { stdio: 'pipe' });
}

function noisyPng(width, height) {
  const scanline = height * (width * 4 + 1);
  const raw = Buffer.alloc(scanline);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 4 + 1) + 1;
    for (let x = 0; x < width; x++) {
      const v = Math.round((x / width) * 255);
      raw.set([v, Math.round((y / height) * 255), 128, 255], row + x * 4);
    }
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
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 0 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function translationsFile(root, targetLanguages = ['cn']) {
  const path = join(root, 'translations.json');
  writeFileSync(path, JSON.stringify({
    targetLanguages,
    matched: { cn: { 'copy.title': 'Title A', 'copy.body': '甲乙' } },
    pending: {},
  }));
  return path;
}

// 建立 D 验收（含字体+大图页）并返回上下文
function makeApprovedChain(t, { withFont = true, withImage = true } = {}) {
  const root = tmpRoot(t);
  const extraPageFiles = {};
  let fontSha;
  if (withFont) {
    const fontPath = join(root, 'ptest.ttf');
    buildFont(fontPath);
    const fontBytes = readFileSync(fontPath);
    fontSha = byteDigest(fontBytes);
    extraPageFiles['css/font/' + fontSha + '.ttf'] = fontBytes;
    extraPageFiles['css/font/' + fontSha + '.ttf.license.txt'] = 'synthetic license\n';
  }
  if (withImage) {
    extraPageFiles['assets/noise.png'] = noisyPng(64, 64);
  }
  // 引用：@font-face 并入 styles.css（白名单文件），html 引用图片
  let cssExtra = '';
  if (withFont) cssExtra = `@font-face{font-family:'PTest Sans';src:url(font/${fontSha}.ttf)}\n`;
  const htmlExtra = '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="css/styles.css"><title>x</title></head><body>'
    + '<script src="js/config.js"></script><script src="js/main.js"></script>'
    + (withImage ? '<img src="assets/noise.png">' : '') + '</body></html>';
  extraPageFiles['css/styles.css'] = cssExtra + 'body{margin:0}\n';
  extraPageFiles['cn.html'] = htmlExtra;
  const describeBytes = (bytes) => ({ bytes: bytes.length, sha256: byteDigest(Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes)) });
  const manifestAssets = [];
  const manifestFonts = [];
  if (withImage) manifestAssets.push({ path: 'assets/noise.png', format: 'png', lossless: true, hasAlpha: false,
    end: 'pc', nodeId: 'n:art', scope: 'page', ...describeBytes(extraPageFiles['assets/noise.png']) });
  let licenseBytes = 0;
  if (withFont) {
    const license = { path: 'css/font/' + fontSha + '.ttf.license.txt', ...describeBytes(extraPageFiles['css/font/' + fontSha + '.ttf.license.txt']) };
    manifestFonts.push({ path: 'css/font/' + fontSha + '.ttf', format: 'ttf', language: 'cn', source: 'synthetic',
      faces: ['f1'], ...describeBytes(extraPageFiles['css/font/' + fontSha + '.ttf']), license });
    licenseBytes = license.bytes;
  }
  const fontBytesTotal = withFont ? manifestFonts[0].bytes + licenseBytes : 0;
  const imageBytesTotal = withImage ? manifestAssets[0].bytes : 0;
  const fixture = buildAcceptanceFixture({ extraPageFiles, manifestAssets, manifestFonts,
    manifestMeasurement: { totalBytes: fontBytesTotal + imageBytesTotal, warnings: [] } });
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }));
  const confirmation = { schema: 'onepage-d-dialogue-confirmation/v1', basis: '合成验收', designer: '合成',
    fingerprint: undefined };
  const { inspectAcceptance } = requireDProof();
  const accepted = inspectAcceptance({ check: fixture.stageRecord, pagePack: fixture.pack, pageVersion: fixture.pageVersion,
    checkVersion: fixture.checkVersion, scopeVersion: fixture.scopeVersion });
  confirmation.fingerprint = accepted.fingerprint;
  const confirmationPath = join(root, 'confirmation.json');
  writeFileSync(confirmationPath, JSON.stringify(confirmation));
  const approvalDir = join(root, 'd-approved');
  const approved = approve({
    check: fixture.stageRecord, pagePack: fixture.pack, pageVersion: fixture.pageVersion,
    checkVersion: fixture.checkVersion, scopeVersion: fixture.scopeVersion,
    confirmation: confirmationPath, confirmationSha256: byteDigest(readFileSync(confirmationPath)),
    output: approvalDir,
  });
  return { root, fixture, approved, approval: join(approvalDir, 'stage-record.json'), approvalVersion: approved.version };
}

// d-proof exports through module; tiny indirection to keep the import list clean
import { inspectAcceptance as _inspectAcceptance } from '../src/d-proof.mjs';
function requireDProof() { return { inspectAcceptance: _inspectAcceptance }; }

function baseOptions(chain, root) {
  return {
    approval: chain.approval, approvalVersion: chain.approvalVersion,
    check: chain.fixture.stageRecord, pagePack: chain.fixture.pack,
    pageVersion: chain.fixture.pageVersion, checkVersion: chain.fixture.checkVersion,
    scopeVersion: chain.fixture.scopeVersion,
    translations: translationsFile(root),
    python,
  };
}

test('P：压缩副本产出——webp 重压、字体子集、引用改写、报告与回验', { skip: skipEnv }, (t) => {
  const chain = makeApprovedChain(t);
  const root = tmpRoot(t);
  const output = join(root, 'p-copy');
  mkdirSync(join(root, 'work'), { recursive: true });
  const result = runPCompress({ ...baseOptions(chain, root), output, evidence: join(root, 'p-evidence') });
  assert.equal(result.status, 'pass');
  assert.ok(result.actualBytes < 100_000, '合成副本应很小，实际 ' + result.actualBytes);
  // webp 重压
  assert.ok(existsSync(join(output, 'assets/noise.webp')), 'png 应转为 webp');
  assert.ok(!existsSync(join(output, 'assets/noise.png')), '原 png 应移除');
  // 字体子集
  const fonts = readdirSync(join(output, 'css/font')).filter((n) => n.endsWith('.woff2'));
  assert.equal(fonts.length, 1, '应有 1 个 pack.woff2');
  assert.ok(!readdirSync(join(output, 'css/font')).some((n) => n.endsWith('.ttf') && !n.endsWith('.license.txt')), '原 ttf 应移除');
  // 引用改写
  const html = readFileSync(join(output, 'cn.html'), 'utf8');
  assert.ok(html.includes('assets/noise.webp'), 'html 引用应改写为 webp');
  const css = readFileSync(join(output, 'css/styles.css'), 'utf8');
  assert.ok(css.includes('.pack.woff2'), 'css 字体引用应改写');
  // 报告证据在副本之外
  assert.ok(!existsSync(join(output, P_REPORT)), '报告不得混入副本');
  const report = JSON.parse(readFileSync(join(result.evidenceDir, P_REPORT), 'utf8'));
  assert.equal(report.parameters.quality, 70);
  assert.equal(report.result.overBudget, false);
  assert.ok(report.images.some((img) => img.action === 'compressed'), '应记录压缩图');
  assert.ok(report.fonts[0].family === 'PTest Sans' && report.fonts[0].weightClass === 400, '字体身份不变');
  // 回验
  const checked = checkPEntry(result.stagePath, { expectedOutputVersion: result.version, copyDir: output });
  assert.ok(checked.ok, checked.reason);
});

test('P：主链字节不变（前后 SHA 一致）', { skip: skipEnv }, (t) => {
  const chain = makeApprovedChain(t);
  const root = tmpRoot(t);
  const before = Object.fromEntries(readdirSync(chain.fixture.pack, { recursive: true })
    .filter((f) => typeof f === 'string').map((f) => [f, null]));
  const hashTree = (dir, prefix = '') => {
    const out = {};
    for (const name of readdirSync(join(dir, prefix))) {
      const rel = prefix ? prefix + '/' + name : name;
      try {
        const bytes = readFileSync(join(dir, rel));
        out[rel] = byteDigest(bytes);
      } catch { hashTree(dir, rel); Object.assign(out, hashTree(dir, rel)); }
    }
    return out;
  };
  const pre = hashTree(chain.fixture.pack);
  runPCompress({ ...baseOptions(chain, root), output: join(root, 'p-copy'), evidence: join(root, 'p-evidence') });
  const post = hashTree(chain.fixture.pack);
  assert.deepEqual(post, pre, '主链成品任何字节不得变化');
});

test('P：预估超预算停下（result=fail 不产 pass）', { skip: skipEnv }, (t) => {
  const chain = makeApprovedChain(t);
  const root = tmpRoot(t);
  const result = runPCompress({ ...baseOptions(chain, root), output: join(root, 'p-copy'), evidence: join(root, 'p-evidence'), budgetBytes: '10' });
  assert.equal(result.status, 'fail');
  assert.ok(result.estimateBytes > 10);
  const checked = checkPEntry(result.stagePath, { expectedOutputVersion: result.version, copyDir: join(root, 'p-copy') });
  assert.equal(checked.ok, false, '超预算报告不得通过回验');
});

test('P：全语言预估随目标语言数增长', { skip: skipEnv }, (t) => {
  const chain = makeApprovedChain(t);
  const root = tmpRoot(t);
  const one = runPCompress({ ...baseOptions(chain, root), output: join(root, 'p1'), evidence: join(root, 'pe1') });
  rmSync(join(root, 'translations.json'), { force: true });
  const options = { ...baseOptions(chain, root) };
  writeFileSync(options.translations, JSON.stringify({ targetLanguages: ['cn', 'en', 'ja', 'ko'], matched: { en: { a: 'Title A' }, ja: { a: '甲' } }, pending: {} }));
  const many = runPCompress({ ...options, output: join(root, 'p2'), evidence: join(root, 'pe2') });
  assert.ok(many.estimateBytes > one.estimateBytes, '多语言预估应更大');
});

test('P：xdsite 重压与 P 参数一致（同 quality 同子集文字，字节不放大）', { skip: skipEnv }, (t) => {
  const chain = makeApprovedChain(t);
  const root = tmpRoot(t);
  const first = runPCompress({ ...baseOptions(chain, root), output: join(root, 'p-copy'), evidence: join(root, 'p-evidence') });
  const report = JSON.parse(readFileSync(join(first.evidenceDir, P_REPORT), 'utf8'));
  // 模拟 xdsite：复制未压缩成品 → 按 P 参数重压
  const siteRoot = join(root, 'site-product');
  mkdirSync(siteRoot, { recursive: true });
  for (const rel of Object.keys(chain.fixture.metaBody.files)) {
    const target = join(siteRoot, rel.slice('page/'.length));
    mkdirSync(join(target, '..'), { recursive: true });
    writeFileSync(target, readFileSync(join(chain.fixture.pack, rel)));
  }
  const bytes = recompressWithParams(siteRoot, { parameters: report.parameters, subsetText: report.subsetText }, { python });
  assert.ok(bytes <= report.result.estimateBytes, '重压字节不得超 P 预估');
  assert.ok(existsSync(join(siteRoot, 'assets/noise.webp')), '重压应同样产出 webp');
  const css = readFileSync(join(siteRoot, 'css/styles.css'), 'utf8');
  assert.ok(css.includes('.pack.woff2'), '重压引用改写一致');
});

test('P：字体缺字时停下（子集不含翻译表需要的字）', { skip: skipEnv }, (t) => {
  const chain = makeApprovedChain(t);
  const root = tmpRoot(t);
  const options = baseOptions(chain, root);
  writeFileSync(options.translations, JSON.stringify({ targetLanguages: ['cn', 'ko'], matched: { ko: { a: '한국어' } }, pending: {} }));
  assert.throws(() => runPCompress({ ...options, output: join(root, 'p-copy'), evidence: join(root, 'p-evidence') }), /缺字|缺 \d+ 字/);
});

test('P：字符收集与子集文字来源（全部语言 + ASCII）', () => {
  const chars = collectChars({ a: { b: ['占位', 'XY'] } });
  assert.ok(chars.has('占') && chars.has('X') && chars.has('位'));
  const text = subsetChars({ targetLanguages: ['cn'], matched: { cn: { t: '占位甲' } } });
  assert.ok(text.includes('甲') && text.includes('A') && text.includes(' ') && text.includes('~'), '应含译文与 ASCII');
});

test('P：xdsite inspectRound 接受压缩副本、拒绝超预估/超预算清单', async (t) => {
  const { inspectRound } = await import('../src/xdsite/build-preview-site.mjs');
  const root = tmpRoot(t);
  const make = (compression) => {
    const roundDir = join(root, 'r' + Math.random().toString(36).slice(2), 'xdsite-deploy.r1');
    mkdirSync(join(roundDir, 'assets/product'), { recursive: true });
    writeFileSync(join(roundDir, 'assets/product/cn.html'), '<html></html>');
    writeFileSync(join(roundDir, 'assets/product/x.webp'), 'webp-bytes');
    const fileHashes = (dir, prefix = '') => {
      const out = {};
      for (const name of readdirSync(join(dir, prefix))) {
        const rel = prefix ? prefix + '/' + name : name;
        const full = join(dir, rel);
        try { out[rel] = { bytes: readFileSync(full).length, sha256: byteDigest(readFileSync(full)) }; }
        catch { Object.assign(out, fileHashes(dir, rel)); }
      }
      return out;
    };
    const binding = { project: 'p:1', files: { 'page/cn.html': { bytes: 12, sha256: 'a'.repeat(64) } } };
    const files = fileHashes(roundDir);
    const manifest = { schema: 'onepage-xdsite-preview/v1', round: 1, binding,
      fingerprint: sha256Hex(binding), ...(compression ? { compression } : {}), files };
    writeFileSync(join(roundDir, 'xdsite-manifest.json'), Buffer.from(JSON.stringify(manifest) + '\n'));
    return roundDir;
  };
  const good = make({ actualBytes: 100, estimateBytes: 200, budgetBytes: 15_000_000, parameters: { quality: 70 } });
  const checked = inspectRound(good);
  assert.equal(checked.manifest.round, 1);
  const badEstimate = make({ actualBytes: 300, estimateBytes: 200, budgetBytes: 15_000_000, parameters: { quality: 70 } });
  assert.throws(() => inspectRound(badEstimate), /超出 P 预估或预算/);
  const badBudget = make({ actualBytes: 100, estimateBytes: 200, budgetBytes: 50, parameters: { quality: 70 } });
  assert.throws(() => inspectRound(badBudget), /超出 P 预估或预算/);
});


// 浏览器核验（issue #250）：压缩副本在 HTTP 下引用无 404、字体族与字重不变、页面文字无缺字。
import { skipWithoutPlaywright } from './helpers/env.mjs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { createServer } from 'node:http';

test('P：压缩副本浏览器核验——引用无 404、字体族与字重不变、无缺字', { skip: skipEnv || skipWithoutPlaywright(), timeout: 60_000 }, async (t) => {
  const chain = makeApprovedChain(t);
  const root = tmpRoot(t);
  const output = join(root, 'p-copy');
  // 页面正文放翻译表内的文字，验证字体实际渲染（非 tofu）
  const result = runPCompress({ ...baseOptions(chain, root), output, evidence: join(root, 'p-evidence') });
  assert.equal(result.status, 'pass');
  // 给副本正文注入使用 PTest Sans 的文字节点（预览页正文属合成测试内容）
  const htmlPath = join(output, 'cn.html');
  writeFileSync(htmlPath, readFileSync(htmlPath, 'utf8').replace('</body>',
    '<div id="probe" style="font-family:\'PTest Sans\';font-weight:400">甲乙 Title A</div></body>'));

  const mime = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.webp': 'image/webp', '.png': 'image/png', '.woff2': 'font/woff2', '.txt': 'text/plain', '.json': 'application/json' };
  const missing = [];
  const server = createServer((req, res) => {
    const path = join(output, decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/+/, '') || 'cn.html');
    let bytes;
    try { bytes = readFileSync(path); } catch { if (!req.url.includes('favicon')) missing.push(req.url); res.statusCode = 404; return res.end(); }
    res.setHeader('content-type', mime[path.slice(path.lastIndexOf('.'))] ?? 'application/octet-stream');
    res.end(bytes);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const url = 'http://127.0.0.1:' + server.address().port + '/cn.html';

  const { browser } = await launchChromium();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const failed = [];
  page.on('requestfailed', (req) => failed.push(req.url()));
  page.on('response', (res) => { if (res.status() >= 400 && !res.url().includes('favicon')) failed.push(res.url()); });
  await page.goto(url, { waitUntil: 'networkidle' });
  await page.evaluate(() => document.fonts.ready);
  const facts = await page.evaluate(async () => {
    const probe = document.getElementById('probe');
    const style = getComputedStyle(probe);
    const loaded = [...document.fonts].map((f) => ({ family: f.family, weight: f.weight, status: f.status }));
    // 缺字检测：canvas 量宽，甲乙应与 .notdef  tofu 宽度不同——退而求其次：检查 document.fonts 已加载且字体包含字形
    const canvas = document.createElement('canvas').getContext('2d');
    canvas.font = '32px "PTest Sans"';
    const canvas2 = document.createElement('canvas').getContext('2d');
    canvas2.font = '32px serif';
    const fallbackWidth = canvas2.measureText('甲').width;
    return {
      fallbackWidth,
      family: style.fontFamily,
      weight: style.fontWeight,
      loaded,
      fontDebug: await Promise.all([...document.fonts].map(async (f) => { try { await f.load(); return { family: f.family, status: f.status }; } catch (e) { return { family: f.family, error: String(e) }; } })),
      widthJia: canvas.measureText('甲').width,
      widthTofu: canvas.measureText('\uFFFF').width,
    };
  });
  assert.equal(failed.length, 0, '引用不得 404/失败：' + failed.join(','));
  assert.equal(missing.length, 0, '服务端不得缺文件：' + missing.join(','));
  assert.ok(facts.family.includes('PTest Sans'), '字体族不变：' + facts.family);
  assert.equal(facts.weight, '400', '字重不变');
  assert.ok(facts.loaded.some((f) => f.family.includes('PTest Sans') && f.status === 'loaded'), 'woff2 子集字体应实际加载：' + JSON.stringify(facts.loaded) + ' debug=' + JSON.stringify(facts.fontDebug));
  assert.ok(facts.widthJia > 0 && Math.abs(facts.widthJia - facts.fallbackWidth) > 0.5, '甲 必须使用子集字体的字形宽度（区别于 serif 回退）：wJia=' + facts.widthJia + ' fallback=' + facts.fallbackWidth);
});

// —— TDZ 循环依赖回归与无字形字符过滤（真数据首跑暴露的两个 bug）——
test('P bin 直接 spawn 能起来（循环导入 TDZ 回归）', () => {
  const cli = fileURLToPath(new URL('../bin/p-compress.mjs', import.meta.url));
  const out = execFileSync(process.execPath, [cli, '--help'], { encoding: 'utf8', timeout: 10_000 });
  assert.ok(out.includes('p:compress'), '帮助输出应有用法行');
});

test('子集字符集排除换行/控制符/零宽字符，可见字符照常保留', () => {
  const chars = collectChars({ a: '甲\r\n乙 丙\u00ad丁\u200b', b: ['x', 'A', '\ufeff'] });
  assert.ok(!chars.has('\r') && !chars.has('\n'), '换行符必须排除');
  assert.ok(!chars.has(' '), '软连字符必须排除');
  assert.ok(!chars.has('​'), '零宽空格必须排除');
  assert.ok(!chars.has('﻿'), 'BOM 必须排除');
  assert.ok(chars.has('甲') && chars.has('乙') && chars.has('丙') && chars.has('丁'), '可见 CJK 必须保留');
  assert.ok(chars.has('x') && chars.has('A'), '可见 ASCII 必须保留');
  // subsetChars 同样口径
  const subset = subsetChars(JSON.stringify({ targetLanguages: ['cn'], matched: { cn: { k: '甲\r\n乙' } }, pending: {} }));
  assert.ok(!subset.includes('\r') && !subset.includes('\n'), 'subsetChars 不得含换行');
  assert.ok(subset.includes('甲') && subset.includes('乙'), 'subsetChars 保留可见字符');
});

test('P 端到端：带 CRLF 换行的翻译不再误报缺字，可见字符缺字仍 fail', { skip: skipEnv }, (t) => {
  // 正：translations 每条文案含 \r\n（复刻真实 B3 形状），合成字体 cmap 无换行符——
  // 修复前必报「字体子集缺字：缺 1 字（如 000a）」，修复后通过。
  const chain = makeApprovedChain(t);
  const root = tmpRoot(t);
  const trPath = join(root, 'translations.json');
  const output = join(root, 'p-copy');
  const posBase = { ...baseOptions(chain, root), translations: trPath, output, evidence: join(root, 'p-evidence') };
  writeFileSync(trPath, JSON.stringify({
    targetLanguages: ['cn'],
    matched: { cn: {
      'copy.title': 'Title A\r\nSecond line',
      'copy.body': '\u7532\u4e59\r\n\u4e59\u7532',
      'copy.note': 'line1\r\nline2\r\nline3',
      'copy.a': 'a\r\nb', 'copy.b': 'c\r\nd', 'copy.c': 'e\r\nf',
      'copy.d': 'g\r\nh', 'copy.e': 'i\r\nj',
    } },
    pending: {},
  }));
  const result = runPCompress(posBase);
  assert.equal(result.status, 'pass', '带 CRLF 翻译不应误报缺字：' + (result.reason ?? ''));
  assert.equal(JSON.parse(readFileSync(join(result.evidenceDir, P_REPORT), 'utf8')).coverage.missing, 0);

  // 反：可见字符缺字（丙丁不在合成字体 cmap——cmap 只有甲乙）必须 fail。
  // 合成字体 cmap 含 0x20-0x7E + 甲乙；用「丙丁」之外的缺字字符：汉字「馈」
  const chain2 = makeApprovedChain(t);
  const root2 = tmpRoot(t);
  const tr2 = join(root2, 'translations.json');
  // 注意：baseOptions 的 translationsFile(root2) 会向同一路径写默认内容——
  // 必须先求值 base、再写 tr2，避免默认内容覆写馈字符（顺序陷阱）。
  const negBase = { ...baseOptions(chain2, root2), output: join(root2, 'p-copy'), evidence: join(root2, 'p-evidence') };
  writeFileSync(tr2, JSON.stringify({
    targetLanguages: ['cn'],
    matched: { cn: { 'copy.x': '\u9988\u8d60' } },
    pending: {},
  }));
  assert.throws(() => runPCompress({ ...negBase, translations: tr2 }), /缺字/, '真实可见字符缺字必须 fail');
});
