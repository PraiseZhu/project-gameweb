// issue #308 回归：dropmenu/grp @lang 外语专属节点贯通 B2/B3 → C1/C2 → C3 D04 遮罩 →
// E 真浏览器生成/交互验收 → P 压缩 → xdsite:build → G 产包。所有夹具、域名与文案均为合成。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runAScope } from '../src/a-scope.mjs';
import { runAutoOnePage } from '../src/orchestrator/auto-onepage.mjs';
import { approve } from '../src/d-accept.mjs';
import { inspectAcceptance } from '../src/d-proof.mjs';
import { inspectF } from '../src/f-proof.mjs';
import { approveF } from '../src/f-accept.mjs';
import { byteDigest, HANDOFF_CONSUMER } from '../src/handoff-check.mjs';
import { projectConfigPath, writeProjectConfigAtomic } from '../src/project-config.mjs';
import { runCCheck } from '../src/c-check/index.mjs';
import { foreignLangExcludedMasks, targetRegion } from '../src/c-check/pixel-scope.mjs';
import { auditStatic } from '../src/c-check/static-audit.mjs';
import { sha256Hex } from '../src/canonical.mjs';
import { runEBuild } from '../src/e-multilang/e-build.mjs';
import { verifyLocaleForeignNodes } from '../src/e-multilang/locale-foreign-nodes.mjs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { createSafeStaticServer } from '../../stop1-figma-pixel/tool/src/safe-server.mjs';
import { runPCompress } from '../src/p-compress/p-compress.mjs';
import { buildPreviewSite, inspectRound } from '../src/xdsite/build-preview-site.mjs';
import { approveXdsite } from '../src/xdsite/xdsite-record.mjs';
import { SITE_MANIFEST } from '../src/xdsite/build-preview-site.mjs';
import { runGPackage } from '../src/g-package/g-package.mjs';
import { pillowPython } from './helpers/python.mjs';
import { browserCaseMs } from './browser-test-budget.mjs';

const PYTHON = process.env.PYTHON ?? 'python3';

function fixtureRoot(context) {
  const temp = join(realpathSync(fileURLToPath(new URL('../../..', import.meta.url))), '_tmp');
  mkdirSync(temp, { recursive: true });
  const dir = mkdtempSync(join(temp, 'issue308-'));
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeFixtureAssets(root) {
  const font = join(root, 'FixtureSans-Regular.ttf');
  const imgA = join(root, 'main.png');
  const imgB = join(root, 'foreign.png');
  const imgC = join(root, 'globe.png');
  const imgD = join(root, 'menubg.png');
  execFileSync(PYTHON, ['-c', `
import math, sys
from PIL import Image
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen

def noisy(path, w, h, phase):
    img = Image.new('RGB', (w, h))
    img.putdata([(
        int(128 + 110 * math.sin((x + phase) / 6.0) * math.cos((y + phase) / 7.0)),
        int(128 + 110 * math.cos((x + y + phase) / 9.0)),
        int(128 + 110 * math.sin((x - y + phase) / 5.0)),
    ) for y in range(h) for x in range(w)])
    img.save(path, 'PNG')
noisy(sys.argv[2], 400, 300, 0.0)
noisy(sys.argv[3], 400, 300, 17.0)
noisy(sys.argv[4], 120, 120, 33.0)
noisy(sys.argv[5], 240, 160, 51.0)

chars = sorted(set([chr(c) for c in range(0x20, 0x7F)] + list('首页金币外语模块说明日本語簡繁體公開予定コピーしました')))
fb = FontBuilder(1000, isTTF=True)
glyphs = ['.notdef'] + ['u%04X' % ord(c) for c in chars]
fb.setupGlyphOrder(glyphs)
cmap = {ord(c): 'u%04X' % ord(c) for c in chars}
pen = TTGlyphPen(None)
pen.moveTo((100, 100)); pen.lineTo((400, 100)); pen.lineTo((400, 400)); pen.lineTo((100, 400)); pen.closePath()
g = pen.glyph()
fb.setupGlyf({name: g for name in glyphs})
fb.setupCharacterMap(cmap)
fb.setupHorizontalMetrics({name: (600, 0) for name in glyphs})
fb.setupHorizontalHeader(ascent=800, descent=-200)
fb.setupOS2(usWeightClass=400)
fb.setupNameTable({'familyName': 'Fixture Sans', 'styleName': 'Regular'})
fb.setupPost()
fb.setupMaxp()
fb.save(sys.argv[1])
`, font, imgA, imgB, imgC, imgD], { stdio: 'pipe' });
  return { font, imgA, imgB, imgC, imgD };
}

function node(id, name, x, y, width, height, children = [], extra = {}) {
  return { id, name, type: 'FRAME', children, absoluteBoundingBox: { x, y, width, height }, ...extra };
}

function makeDocument() {
  const word = node('40:3', '首页', 100, 420, 400, 60, [], {
    type: 'TEXT', characters: '首页', style: { fontFamily: 'Fixture Sans', fontWeight: 400, fontSize: 44, lineHeightPx: 60 },
    fills: [{ type: 'SOLID', color: { r: 0.1, g: 0.1, b: 0.1 } }],
  });
  const baseImg = node('40:4', 'img/主图', 100, 100, 400, 300, [], {
    type: 'RECTANGLE', fills: [{ type: 'IMAGE', imageRef: 'img-main', visible: true }],
  });
  const foreignCopy = node('40:8', '外语说明', 620, 440, 400, 50, [], {
    type: 'TEXT', characters: '金币', style: { fontFamily: 'Fixture Sans', fontWeight: 400, fontSize: 36, lineHeightPx: 50 },
    fills: [{ type: 'SOLID', color: { r: 0.2, g: 0.2, b: 0.2 } }],
  });
  const foreignImg = node('40:7', 'img/外语图', 620, 120, 400, 300, [], {
    type: 'RECTANGLE', fills: [{ type: 'IMAGE', imageRef: 'img-foreign', visible: true }],
  });
  const foreignGrp = node('40:6', 'grp/外语模块@lang=en', 600, 100, 500, 420, [foreignImg, foreignCopy]);
  const globe = node('50:21', 'img/地球', 0, 0, 120, 120, [], {
    type: 'RECTANGLE', fills: [{ type: 'IMAGE', imageRef: 'img-globe', visible: true }],
  });
  const menuBg = node('50:40', 'bg/菜单底', 0, 0, 240, 160, [], {
    type: 'RECTANGLE', fills: [{ type: 'IMAGE', imageRef: 'img-menubg', visible: true }],
  });
  const rowEnText = node('50:32t', '文字', 0, 10, 240, 40, [], {
    type: 'TEXT', characters: 'English', style: { fontFamily: 'Fixture Sans', fontWeight: 400, fontSize: 28, lineHeightPx: 40 },
    fills: [{ type: 'SOLID', color: { r: 1, g: 1, b: 1 } }],
  });
  const rowJpText = node('50:33t', '文字', 0, 70, 240, 40, [], {
    type: 'TEXT', characters: '日本語', style: { fontFamily: 'Fixture Sans', fontWeight: 400, fontSize: 28, lineHeightPx: 40 },
    fills: [{ type: 'SOLID', color: { r: 1, g: 1, b: 1 } }],
  });
  const rowEn = node('50:32', 'btn/English', 0, 0, 240, 60, [rowEnText]);
  const rowJp = node('50:33', 'btn/日本語', 0, 60, 240, 60, [rowJpText]);
  const list = node('50:30', 'list/语言', 0, 0, 240, 120, [rowEn, rowJp]);
  const on = node('50:12', 'Property 1=on', 0, 0, 240, 160, [menuBg, list], { type: 'COMPONENT', componentProperties: { 'Property 1': 'on' } });
  const off = node('50:11', 'Property 1=off', 0, 0, 120, 120, [globe], { type: 'COMPONENT', componentProperties: { 'Property 1': 'off' } });
  const dropSet = node('50:10', 'dropmenu/多语言@lang=en,kr,tw', 0, 0, 240, 160, [off, on], {
    type: 'COMPONENT_SET',
    componentPropertyDefinitions: { 'Property 1': { type: 'VARIANT', defaultValue: 'off', variantOptions: ['off', 'on'] } },
  });
  const flatRowEn = node('I50:20;50:32', 'btn/English', 1200, 100, 240, 60);
  const flatRowJp = node('I50:20;50:33', 'btn/日本語', 1200, 160, 240, 60);
  const dropInst = node('50:20', 'dropmenu/多语言', 1200, 100, 120, 120, [flatRowEn, flatRowJp], { type: 'INSTANCE', componentId: '50:11' });
  const sec = node('40:2', 'sec/1-首页', 0, 0, 3840, 2160, [baseImg, word, foreignGrp, dropInst]);
  const page = node('40:1', 'cn_pc', 0, 0, 3840, 2160, [sec]);
  return { document: { id: '3:2', name: 'Issue 308 Fixture', type: 'CANVAS', children: [page, dropSet] }, sec, foreignGrp, dropInst };
}

function makeFetch(doc, assets) {
  const bytesById = new Map([
    ['40:4', readFileSync(assets.imgA)],
    ['40:7', readFileSync(assets.imgB)],
    ['50:21', readFileSync(assets.imgC)],
    ['50:40', readFileSync(assets.imgD)],
  ]);
  return async (address) => {
    const url = new URL(address);
    if (url.hostname === 'api.figma.com' || url.hostname === 'api.fixture.invalid') {
      if (url.pathname.endsWith('/nodes')) return Response.json({ version: '1', nodes: { '3:2': { document: doc.document } } });
      if (url.pathname.includes('/images/')) {
        const ids = (url.searchParams.get('ids') ?? '').split(',').filter(Boolean);
        const images = {};
        for (const id of ids) images[id] = 'https://render.fixture.invalid/' + encodeURIComponent(id) + '.bin';
        return Response.json({ images });
      }
    }
    if (url.hostname === 'render.fixture.invalid') {
      const id = decodeURIComponent(url.pathname.slice(1)).replace(/\.bin$/, '');
      return new Response(bytesById.get(id) ?? bytesById.get('40:4'));
    }
    return Response.json({ images: {} });
  };
}

test('issue #308：dropmenu/grp @lang 贯通 B2/B3→C1/C2→C3→E→P→xdsite→G 全链',
  { skip: process.env.ONEPAGE_E_BROWSER !== '1' || !existsSync(pillowPython()), timeout: browserCaseMs }, async (context) => {
    const root = fixtureRoot(context);
    const assets = makeFixtureAssets(root);
    const doc = makeDocument();
    const fetchImpl = makeFetch(doc, assets);
    const scope = {
      url: 'https://www.figma.com/design/S308FIX/fixture?node-id=3-2',
      languages: 'cn,en,jp', baseLanguage: 'cn', platform: 'pc',
      runRoot: join(root, 'producer'), tokenValue: 's308-fixture-token', fetchImpl,
    };
    const stateDir = join(root, 'auto');
    mkdirSync(stateDir);
    const engine = { stateDir, stages: { A: scope } };
    const local = {
      A: { tokenValue: scope.tokenValue, fetchImpl },
      B1: { tokenValue: scope.tokenValue, fetchImpl },
      B2: { tokenValue: scope.tokenValue, fontDiscovery: { directories: [] } },
      C1: { tokenValue: scope.tokenValue, fetchImpl, python: pillowPython() },
    };
    const waiting = await runAutoOnePage(engine, local);
    assert.equal(waiting.group, 1, JSON.stringify(waiting));
    const configPath = projectConfigPath(scope.runRoot, 'S308FIX', '3:2');
    const fontBytes = readFileSync(assets.font);
    const font = { file: 'fixture.ttf', format: 'ttf', weights: [400], source: 'fixture', license: 'fixture license', digest: 'sha256:' + byteDigest(fontBytes) };
    writeProjectConfigAtomic(configPath, {
      actions: {},
      fonts: { faces: { 'Fixture Sans/400': { cn: 'all', en: 'all', jp: 'all' } },
        resources: { all: font } },
    });
    writeFileSync(join(dirname(configPath), 'fixture.ttf'), fontBytes);
    const l10nSnapshot = join(root, 'translations.json');
    writeFileSync(l10nSnapshot, JSON.stringify({
      source: { range: 'fixture!A1:C5' },
      values: [
        ['简中', '英语', '日语'],
        ['首页', 'Home', 'Top'],
        ['金币', 'Coins', 'Coins'],
        ['English', 'English', 'English'],
        ['日本語', 'Japanese', 'Japanese'],
      ],
    }));
    engine.stages = {
      A: { ...scope, shownFp: waiting.details.fingerprintPrefix, confirmQuote: '合成确认', confirmSource: 'test' },
      B2: { l10nSnapshot, fontDiscovery: { directories: [] } },
      C1: { runDir: join(root, 'c1') }, C2: { runDir: join(root, 'c2') },
    };
    const untilC3 = await runAutoOnePage(engine, local);
    assert.equal(untilC3.step, 'C3', JSON.stringify(untilC3));
    const state = JSON.parse(readFileSync(join(stateDir, 'auto-onepage.json'), 'utf8'));
    assert.deepEqual(state.receipts.map((entry) => entry.step), ['A', 'B1', 'B2', 'B3', 'C1', 'C2']);
    const [scopeEntry, b3Entry, c1Entry, c2Entry] = ['A', 'B3', 'C1', 'C2'].map((step) => state.receipts.find((entry) => entry.step === step));
    const b3 = { pack: dirname(b3Entry.path), version: b3Entry.version, scopeVersion: scopeEntry.version };
    const assetsPack = { assetsPack: dirname(c1Entry.path), assetsVersion: c1Entry.version, assetsSha256: JSON.parse(readFileSync(c1Entry.path, 'utf8')).output.digest };
    const c2 = { pack: dirname(c2Entry.path), version: c2Entry.version };

    // 1) C1/C2 零污染：基础语言成品/资产清单/构建元数据不含外语专属节点。
    const c2Meta = JSON.parse(readFileSync(join(c2.pack, 'c2-build-meta.json'), 'utf8'));
    const baseHtml = readFileSync(join(c2.pack, 'page/cn.html'), 'utf8');
    const c1Assets = JSON.parse(readFileSync(join(c2.pack, 'page/assets/manifest.json'), 'utf8'));
    for (const foreignId of ['40:6', '40:7', '40:8', '50:20', '50:10', '50:11', '50:12', '50:21', '50:40', '50:32', '50:33']) {
      assert.ok(!baseHtml.includes('data-foreign-lang-node="' + foreignId + '"'), 'cn.html 污染 ' + foreignId);
      assert.ok(!c2Meta.nodes.some((row) => row.nodeId === foreignId), 'c2 meta 污染 ' + foreignId);
      assert.ok(!c1Assets.assets.some((row) => row.nodeId === foreignId), 'C1 清单污染 ' + foreignId);
    }
    assert.ok(baseHtml.includes('data-role') || baseHtml.includes('img-main') || baseHtml.includes('assets/'), '基础页应正常生成');
    const obligations = JSON.parse(readFileSync(join(b3.pack, 'production/obligations.json'), 'utf8'));
    const foreignObligations = obligations.obligations.filter((row) => row.evidence?.effectiveLangs && !row.evidence.effectiveLangs.includes('cn'));
    assert.ok(foreignObligations.length > 0, 'B3 必须保留外语专属节点义务');
    assert.ok(foreignObligations.some((row) => row.kind === 'logical-state'), 'dropmenu 逻辑态义务必须保留');

    // 2) C3 D04 像素门：参考图含外语专属节点像素时自动精准遮罩通过并留痕。
    const meta = c2Meta;
    const sectionRow = meta.nodes.find((row) => row.end === 'pc' && row.nodeId === doc.sec.id && row.role === 'sec');
    assert.ok(sectionRow, '缺基础页 sec trace');
    const viewport = { width: 1280, height: 720 };
    const referencesDir = join(root, 'references');
    mkdirSync(referencesDir);
    const { browser } = await launchChromium();
    let referencePng;
    let negativePng;
    try {
      const server = createSafeStaticServer(join(c2.pack, 'page'));
      const origin = await server.listen();
      try {
        const page = await browser.newPage({ viewport, reducedMotion: 'reduce' });
        await page.goto(origin + '/cn.html');
        await page.evaluate(() => document.fonts.ready.then(() => undefined));
        await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        referencePng = await page.screenshot({ timeout: 5000 });
        negativePng = Buffer.from(referencePng);
      } finally { await server.close(); }
    } finally { await browser.close(); }
    const inventoryPc = JSON.parse(readFileSync(join(b3.pack, 'production/inventory-pc.json'), 'utf8')).inventory;
    const foreignMasks = foreignLangExcludedMasks(meta, sectionRow, inventoryPc, viewport);
    assert.ok(foreignMasks.some((entry) => entry.nodeId === doc.foreignGrp.id), 'grp 外语专属节点应生成 D04 遮罩');
    assert.ok(foreignMasks.some((entry) => entry.nodeId === doc.dropInst.id), 'dropmenu 外语专属节点应生成 D04 遮罩');
    // 用 Pillow 在遮罩区域画出与基础页不同的像素（代表主画布参考图含外语专属节点）。
    const paint = (srcPath, dstPath, masks, extra) => {
      const spec = join(root, 'paint-' + Math.random().toString(36).slice(2) + '.json');
      writeFileSync(spec, JSON.stringify({ masks, extra }));
      execFileSync(pillowPython(), ['-B', '-c', `
import json, sys
from PIL import Image, ImageDraw
spec = json.load(open(sys.argv[1], encoding='utf-8'))
img = Image.open(sys.argv[2]).convert('RGB')
draw = ImageDraw.Draw(img)
for m in spec['masks']:
    x, y, w, h = m['rect']
    draw.rectangle([x, y, x + w - 1, y + h - 1], fill=(220, 20, 60))
if spec['extra']:
    x, y, w, h = spec['extra']
    draw.rectangle([x, y, x + w - 1, y + h - 1], fill=(10, 200, 80))
img.save(sys.argv[3], 'PNG')
`, spec, srcPath, dstPath], { stdio: 'pipe' });
    };
    const refPath = join(referencesDir, 'screen-0.png');
    // 先落临时参考原图，再画遮罩区域差异。
    const baseShot = join(referencesDir, 'actual-base.png');
    writeFileSync(baseShot, referencePng);
    paint(baseShot, refPath, foreignMasks, null);
    const refBytes = readFileSync(refPath);
    const refIndex = Buffer.from(JSON.stringify({
      schema: 'onepage-pixel-reference/v1', baseLanguage: meta.baseLanguage, scopeVersion: meta.scopeVersion,
      b3Digest: meta.b3.digest,
      screens: [{ end: 'pc', nodeId: doc.sec.id, viewport, path: 'screen-0.png', sha256: byteDigest(refBytes), local: [] }],
    }));
    const references = join(referencesDir, 'index.json');
    writeFileSync(references, refIndex);
    const upstream = { pack: b3.pack, expectVersion: b3.version, scopeVersion: b3.scopeVersion, consumerContract: HANDOFF_CONSUMER };
    const c3Out = join(root, 'c3');
    mkdirSync(c3Out);
    const checked = await runCCheck({ ...upstream, handoffPack: b3.pack, pack: c2.pack, expectVersion: c2.version, out: c3Out,
      references, referencesSha256: byteDigest(refIndex) });
    assert.equal(checked.status, 'pass', JSON.stringify(checked.rounds?.[0]?.problems ?? checked));
    const report = JSON.parse(readFileSync(join(checked.rounds[0].root, 'check-report.json'), 'utf8'));
    assert.ok(report.foreignLangMasks?.length >= 2, 'C3 报告必须留痕 foreignLangMasks');
    assert.ok(report.findings.some((row) => row.status === 'n_a' && row.target.endsWith(':foreign-lang-excluded')));
    const obligationOutcomes = report.findings.filter((row) => row.id.startsWith('D13:obligation:') && row.status === 'n_a');
    assert.ok(obligationOutcomes.length > 0, '基础语言 C3 外语义务必须记 n_a 移交 E');
    // 反例：普通区域差异不被外语遮罩放水，D04 必须报错。
    const negRef = join(referencesDir, 'negative-0.png');
    paint(baseShot, negRef, [], [20, 20, 500, 400]);
    const negBytes = readFileSync(negRef);
    const negIndex = Buffer.from(JSON.stringify({
      schema: 'onepage-pixel-reference/v1', baseLanguage: meta.baseLanguage, scopeVersion: meta.scopeVersion,
      b3Digest: meta.b3.digest,
      screens: [{ end: 'pc', nodeId: doc.sec.id, viewport, path: 'negative-0.png', sha256: byteDigest(negBytes), local: [] }],
    }));
    const negReferences = join(referencesDir, 'negative-index.json');
    writeFileSync(negReferences, negIndex);
    const negOut = join(root, 'c3-negative');
    mkdirSync(negOut);
    let negativeFailed = false;
    try {
      const neg = await runCCheck({ ...upstream, handoffPack: b3.pack, pack: c2.pack, expectVersion: c2.version, out: negOut,
        references: negReferences, referencesSha256: byteDigest(negIndex) });
      negativeFailed = neg.status !== 'pass';
    } catch (error) {
      negativeFailed = /D04|像素|未通过|fail/i.test(String(error?.message ?? error));
    }
    assert.equal(negativeFailed, true, '普通未遮罩差异必须照常报错，不能放水');

    // 3) D 验收 → P 压缩 → E 真浏览器生成/交互验收。
    const c3Record = join(checked.rounds[0].root, 'stage-record.json');
    const approvalInput = { check: c3Record, pagePack: c2.pack, pageVersion: c2.version,
      checkVersion: checked.rounds[0].version, scopeVersion: b3.scopeVersion };
    const acceptance = inspectAcceptance(approvalInput);
    const confirmation = join(root, 'd-confirmation.json');
    const confirmationBytes = Buffer.from(JSON.stringify({
      schema: 'onepage-d-dialogue-confirmation/v1', designer: '合成验收', basis: '夹具确认', fingerprint: acceptance.fingerprint,
    }));
    writeFileSync(confirmation, confirmationBytes);
    const approvalRoot = join(root, 'approval');
    mkdirSync(approvalRoot);
    const approved = approve({ ...approvalInput, output: join(approvalRoot, 'd-approved'),
      confirmation, confirmationSha256: byteDigest(confirmationBytes) });
    assert.equal(approved.status, 'pass', JSON.stringify(approved));
    const pTranslations = join(root, 'p-translations.json');
    cpSync(join(b3.pack, 'production/translations.json'), pTranslations);
    const pRes = runPCompress({ approval: approved.record, approvalVersion: approved.version, ...approvalInput,
      translations: pTranslations, output: join(root, 'p-copy'), evidence: join(root, 'p-evidence'), python: PYTHON });
    assert.equal(pRes.status, 'pass', JSON.stringify(pRes));
    const eInputs = { ...approvalInput, ...assetsPack, approval: approved.record, approvalVersion: approved.version,
      handoffPack: b3.pack, handoffVersion: b3.version, consumerContract: HANDOFF_CONSUMER,
      runDir: join(root, 'e'), fetchImpl, tokenValue: scope.tokenValue, python: PYTHON };
    const builtE = await runEBuild(eInputs);
    assert.equal(builtE.result, 'pass', JSON.stringify(builtE));
    const eManifest = JSON.parse(readFileSync(join(builtE.pack, 'e-manifest.json'), 'utf8'));
    assert.ok(eManifest.foreignNodes?.some((row) => row.lang === 'en' && row.nodeId === doc.dropInst.id), 'E 清单必须留痕外语专属节点');
    const enHtml = readFileSync(join(builtE.pack, 'page/en.html'), 'utf8');
    const jpHtml = readFileSync(join(builtE.pack, 'page/jp.html'), 'utf8');
    assert.ok(enHtml.includes('data-foreign-lang-node="' + doc.dropInst.id + '"'));
    assert.ok(enHtml.includes('data-foreign-lang-node="' + doc.foreignGrp.id + '"'));
    assert.ok(enHtml.includes('Coins'), '外语专属节点子文案应走当前语种翻译表');
    assert.ok(!jpHtml.includes('data-foreign-lang-node="' + doc.dropInst.id + '"'), '未命中语种 jp 不应出现 node');
    assert.ok(!jpHtml.includes('data-foreign-lang-node="' + doc.foreignGrp.id + '"'), '未命中语种 jp 不应出现 grp');
    assert.ok(!aReport(baseHtml, doc.dropInst.id), '基础语言 cn 页不应出现外语专属节点');
    const enConfig = readFileSync(join(builtE.pack, 'page/js/config-en.js'), 'utf8');
    assert.match(enConfig, /toggle-menu/, 'dropmenu 开合动作必须接线');
    assert.match(enConfig, /open-link/, '语言选项 open-link 动作必须接线');
    // 直接调用验收辅助确认真浏览器交互闭环（E 内部已跑过；这里断言其产出）。
    const guide = JSON.parse(readFileSync(join(builtE.pack, 'locale-guide.json'), 'utf8'));
    assert.ok(Array.isArray(guide.en?.foreignBrowserChecks) && guide.en.foreignBrowserChecks.length >= 1);

    // 4) F → xdsite:build（--p-record + --f-record）→ G 产包校验。
    const acceptedF = inspectF({ ...eInputs, eRecord: builtE.stagePath, eVersion: builtE.version });
    assert.equal(acceptedF.status, 'pass', JSON.stringify(acceptedF.reason ?? acceptedF.status));
    const fConfirm = join(root, 'f-confirmation.json');
    const fConfirmBytes = Buffer.from(JSON.stringify({
      schema: 'onepage-f-dialogue-confirmation/v1', designer: '合成验收', basis: '夹具确认',
      fingerprint: acceptedF.fingerprint, languages: acceptedF.binding.languages,
    }));
    writeFileSync(fConfirm, fConfirmBytes);
    const fApproved = approveF({ ...eInputs, eRecord: builtE.stagePath, eVersion: builtE.version,
      confirmation: fConfirm, confirmationSha256: byteDigest(fConfirmBytes), output: join(root, 'f-approved') });
    assert.equal(fApproved.status, 'pass', JSON.stringify(fApproved));
    const siteInputs = { ...eInputs, eRecord: builtE.stagePath, eVersion: builtE.version,
      fRecord: fApproved.record, fVersion: fApproved.version,
      pRecord: pRes.stagePath, pVersion: pRes.version };
    const xdsiteRoot = join(root, 'xdsite-out');
    mkdirSync(xdsiteRoot);
    const builtSite = buildPreviewSite({ ...siteInputs, output: xdsiteRoot });
    const round = inspectRound(builtSite.roundDir, { pRecord: pRes.stagePath, pVersion: pRes.version });
    assert.equal(round.manifestSha256, builtSite.manifestSha256);
    assert.ok(Object.keys(round.manifest.files).some((path) => path.endsWith('config-en.js')), 'xdsite 必须打包外语配置');
    // approveXdsite 需要部署回执/确认凭证。
    const writeEv = (name, value, stem = name) => {
      const dir = join(root, 'xdsite-ev');
      mkdirSync(dir, { recursive: true });
      const p = join(dir, stem + '.json');
      const b = Buffer.from(JSON.stringify(value));
      writeFileSync(p, b);
      return { [name]: p, [name + 'Sha256']: byteDigest(b) };
    };
    const manifestObj = JSON.parse(readFileSync(join(builtSite.roundDir, SITE_MANIFEST), 'utf8'));
    const target = { siteId: 'site-308', slug: 'issue308-preview', url: 'https://issue308-preview.workers.xd.team/',
      project: manifestObj.binding.project, exposure: 'internal', accessMode: 'org', acl: [] };
    const live = { schema: 'onepage-xdsite-plugin-readback/v1', ...target, deploymentId: 'dep-0' };
    const consent = { schema: 'onepage-xdsite-deploy-confirmation/v1', target, manifestSha256: builtSite.manifestSha256,
      previousDeploymentId: 'dep-0', basis: '合成部署确认' };
    const deployConsent = writeEv('confirmation', consent, 'deploy-confirmation');
    const targetEv = writeEv('target', { schema: 'onepage-xdsite-project-target/v1', ...target });
    const liveEv = writeEv('live', live);
    const previewUrl = new URL('/qa-preview/?v=' + builtSite.manifestSha256.slice(0, 12), target.url).href;
    const receipt = { schema: 'onepage-xdsite-plugin-receipt/v1', ok: true, target, previousDeploymentId: 'dep-0',
      manifestSha256: builtSite.manifestSha256, verifiedFiles: manifestObj.files, previewUrl,
      result: { status: 'succeeded', site: { slug: target.slug }, target: { url: target.url },
        deployment: { status: 'succeeded', id: 'dep-1', siteId: target.siteId, buildRevision: builtSite.manifestSha256 } } };
    const receiptEv = writeEv('receipt', receipt);
    const dialogueEv = writeEv('confirmation', {
      schema: 'onepage-xdsite-stakeholder-dialogue/v1', stakeholder: '合成需求方', basis: '合成终审',
      fingerprint: manifestObj.fingerprint, manifestSha256: builtSite.manifestSha256,
      receiptSha256: receiptEv.receiptSha256, previewUrl,
    }, 'stakeholder-confirmation');
    const approvedSite = approveXdsite({ ...siteInputs, roundDir: builtSite.roundDir,
      manifestSha256: builtSite.manifestSha256, pRecord: pRes.stagePath, pVersion: pRes.version,
      ...targetEv, ...liveEv, deployConfirmation: deployConsent.confirmation, deployConfirmationSha256: deployConsent.confirmationSha256,
      ...receiptEv, ...dialogueEv,
      output: join(root, 'xdsite-approved') });
    assert.equal(approvedSite.status, 'pass', JSON.stringify(approvedSite));
    const gOut = join(root, 'g-out');
    mkdirSync(gOut);
    const gPkg = await runGPackage({ ...siteInputs,
      xdsiteRecord: approvedSite.record, xdsiteVersion: approvedSite.version, output: gOut });
    assert.equal(gPkg.status, 'pass', JSON.stringify(gPkg));
    assert.ok(existsSync(join(gPkg.pack || join(gOut, 'g-package.r1'), 'dist', 'en.html')));
  });

function aReport(html, nodeId) {
  return html.includes('data-foreign-lang-node="' + nodeId + '"');
}
