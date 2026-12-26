import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import { combineSkip, loadPngClass, skipWithoutPlaywright, skipWithoutPngjs } from './helpers/env.mjs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { auditOverlayReference, judgeOverlayCoverage } from '../src/c-check/browser-audit.mjs';
import { compareOnePage } from '../../stop1-figma-pixel/tool/src/one-page-pixel.mjs';
import { observed } from '../src/c-check/static-audit.mjs';
import { measureOverlayProofs } from '../src/e-multilang/overlay-proof.mjs';
import { assertOverlayProofCoverage, checkEEntry, obligationTargetLanguages, validateDeferredRow } from '../src/e-multilang/e-check.mjs';
import { loadOverlayReferences } from '../src/e-multilang/e-build.mjs';
import { byteDigest } from '../src/handoff-check.mjs';
import { sha256Hex } from '../src/canonical.mjs';
import { buildStageRecord } from '../src/stage-record.mjs';
import { fileHashes } from '../src/e-multilang/e-check.mjs';

// issue #251 后续批：外语分流弹窗像素核验从 C3 延后到 E 的回归集。
// - C3：verifyIn=foreign-target 的弹窗照常开层/懒加载/几何核验，但跳过像素比对，
//   产出 pass 级 deferred 义务（绝不算 fail/not_run）；current-or-direct 行为不变；
//   overlay-coverage 闭环要求每个弹窗条目要么比对要么 deferred。
// - E：measureOverlayProofs 在外语页（?qa=1）同口径开层合成比对；参考被篡改必须 fail。
// - 闭环：缺参考参数 throw、义务缺覆盖 throw、checkEEntry 对缺失/失败结论拒验。

const PNG = loadPngClass();

function makePng(width, height, paint) {
  const png = new PNG({ width, height });
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const at = (y * width + x) * 4;
      const [r, g, b, a] = paint(x, y);
      png.data[at] = r;
      png.data[at + 1] = g;
      png.data[at + 2] = b;
      png.data[at + 3] = a;
    }
  }
  return PNG.sync.write(png);
}

// —— 合成页基建（与 overlay-pixel-audit.test.mjs 同型） ——

const WIDTH = 400;
const HEIGHT = 300;
const RED = [200, 30, 40];

function overlayPageCss() {
  return 'html{font-size:100px}body{margin:0;background:#fff}'
    + '[hidden]{display:none!important}'
    + '.overlay{position:fixed;inset:0;margin:0;display:grid;place-items:center;z-index:50;background:rgba(0,0,0,.6)}'
    + '.overlay:popover-open{display:grid;position:fixed;inset:0;width:100%;height:100%;max-width:none;max-height:none;border:0;padding:0;background:rgba(0,0,0,.6)}'
    + '.overlay-content{position:relative;display:grid;max-height:100dvh;overflow:auto}'
    + '.overlay:not(.overlay-fullscreen)>.overlay-content>.overlay-layout{display:grid;position:relative;width:var(--overlay-width);height:var(--overlay-height);max-width:100%;max-height:100dvh}'
    + '.overlay-layout>.module{grid-area:1/1}'
    + 'img{display:block}';
}

function overlayDom(id = 'modal-x') {
  return '<div id="' + id + '" class="overlay" data-overlay data-dismiss-backdrop hidden inert role="dialog" aria-modal="true" tabindex="-1"'
    + ' style="--overlay-width:400px;--overlay-height:300px">'
    + '<div class="overlay-content" data-overlay-content><div class="overlay-layout">'
    + '<div class="module" style="position:absolute;inset:0">'
    + '<img class="art" alt="" style="position:absolute;left:0;top:0;width:200px;height:300px" data-src="half-red.png">'
    + '</div></div></div></div>';
}

function pageHtml(dom) {
  return '<!doctype html><html><head><meta charset="utf-8"><style>' + overlayPageCss() + '</style></head><body>'
    + '<main data-device="pc"><section data-screen="1" id="sec-one" class="screen" style="width:400px;height:300px;position:relative">'
    + '<p style="margin:0">base page</p>'
    + '</section>' + dom + '</main>'
    + '<script>window.OnePageConfig={language:"cn",actions:{"btn-open":{type:"open-modal",targets:["modal-x"],langTargets:{en:"modal-en"}}},components:{},bindings:{}};</script>'
    + '</body></html>';
}

function referencePng() {
  return makePng(WIDTH, HEIGHT, (x) => (x < 200 ? [...RED, 255] : [0, 0, 0, 0]));
}

function overlayRefFixture({ overlayId = 'modal-x', nodeId = '2:1', verifyIn = 'current-or-direct', languages = ['direct'] } = {}) {
  const reference = referencePng();
  return {
    end: 'pc', overlayId, nodeId, caseId: 'overlay', path: 'refs/' + overlayId + '.png',
    viewport: { width: WIDTH, height: HEIGHT }, frameWidth: WIDTH, frameHeight: HEIGHT,
    languages, verifyIn,
    reference, sha256: createHash('sha256').update(reference).digest('hex'),
  };
}

const metaFixture = { nodes: [
  { role: 'sec', domId: 'sec-one', end: 'pc', nodeId: '1:1', designBox: { x: 0, y: 0, w: 3840, h: 2160 } },
  { role: 'modal', domId: 'modal-x', end: 'pc', nodeId: '2:1', designBox: { x: 0, y: 0, w: 3840, h: 2160 }, ancestors: [] },
  { role: 'modal', domId: 'modal-en', end: 'pc', nodeId: '2:2', designBox: { x: 0, y: 0, w: 3840, h: 2160 }, ancestors: [] },
] };

async function runOverlayAudit(t, { dom, overlayRef }) {
  const { runtime } = await import('../src/c-page-runtime.mjs');
  const artBytes = makePng(4, 4, () => [...RED, 255]);
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/half-red.png') {
      res.writeHead(200, { 'Content-Type': 'image/png' });
      return res.end(artBytes);
    }
    if (url.pathname === '/' || url.pathname === '/cn.html') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end(pageHtml(dom));
    }
    res.writeHead(404);
    res.end('not found');
  });
  t.after(() => server.close());
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { browser } = await launchChromium();
  t.after(async () => { await browser.close(); });
  const dir = mkdtempSync(join(tmpdir(), 'onepage-overlay-deferred-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const port = server.address().port;
  const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  await page.goto('http://127.0.0.1:' + port + '/cn.html?qa=1', { waitUntil: 'load' });
  await page.evaluate((src) => { eval(src); }, '(' + runtime.toString() + ')();');
  const results = [];
  const screenshots = [];
  const deferredOverlays = [];
  const add = (check, key, ok, detail) => results.push(observed(check, key, ok, detail));
  let captures = 0;
  const capture = async (item, screenshot, readiness) => {
    captures += 1;
    const outcomes = await compareOnePage({ reference: item.reference, screenshot, region: null,
      referenceSha256: item.sha256, viewport: item.viewport, binding: createHash('sha256').update('test-binding').digest('hex'),
      textMasks: [], write: (name, bytes) => { writeFileSync(join(dir, 'shot-' + captures + '-' + name), bytes); return 'shot-' + captures + '-' + name; } });
    return [{ ...outcomes, domId: item.domId, caseId: item.caseId, screenId: item.domId, viewport: item.viewport, region: null, ready: readiness }];
  };
  await auditOverlayReference({ page, context, overlayRef, hostScreen: metaFixture.nodes[0], meta: metaFixture,
    chromium: 'test', capture, add, screenshots, results, deferredOverlays });
  return { results, screenshots, deferredOverlays, captures, page, context };
}

const skipBrowser = combineSkip(skipWithoutPlaywright(), skipWithoutPngjs());

// —— 纯逻辑：覆盖闭环判定 ——

test('overlay-deferred judgeOverlayCoverage：像素比对行或 deferred 义务覆盖其一即闭环', { skip: skipWithoutPngjs() }, () => {
  const refs = [{ overlayId: 'modal-a' }, { overlayId: 'modal-b' }, { overlayId: 'modal-c' }];
  assert.deepEqual(judgeOverlayCoverage(refs, [], []), ['modal-a', 'modal-b', 'modal-c']);
  assert.deepEqual(judgeOverlayCoverage(refs, [{ domId: 'modal-a', caseId: 'overlay' }], [{ overlayId: 'modal-b' }]), ['modal-c']);
  assert.deepEqual(judgeOverlayCoverage(refs, [{ domId: 'modal-a', caseId: 'overlay' }, { domId: 'modal-b', caseId: 'overlay' }, { domId: 'modal-c', caseId: 'overlay' }], []), []);
  // caseId 不对不算覆盖（其它屏的比对不能顶包）。
  assert.deepEqual(judgeOverlayCoverage(refs, [{ domId: 'modal-a', caseId: 'default' }], []), ['modal-a', 'modal-b', 'modal-c']);
});

test('overlay-deferred validateDeferredRow：义务行字段不合式即拒绝', { skip: skipWithoutPngjs() }, () => {
  const reference = referencePng();
  const row = { overlayId: 'modal-en', end: 'pc', nodeId: '2:2', languages: ['en'],
    figmaReferenceSha256: byteDigest(reference), referenceSha256: byteDigest(reference),
    viewport: { width: WIDTH, height: HEIGHT } };
  assert.equal(validateDeferredRow(row), true);
  for (const broken of [
    { ...row, overlayId: 'sec-x' },
    { ...row, languages: 'en' },
    { ...row, figmaReferenceSha256: 'bad' },
    { ...row, viewport: { width: 0, height: HEIGHT } },
    null,
  ]) assert.equal(validateDeferredRow(broken), false);
});

test('overlay-deferred assertOverlayProofCoverage：缺义务覆盖或 fail 结论必须拒', { skip: skipWithoutPngjs() }, () => {
  const obligations = [
    { overlayId: 'modal-en', end: 'pc', nodeId: '2:2', languages: ['en'], verifyOn: ['en'], figmaReferenceSha256: 'a'.repeat(64), referenceSha256: 'a'.repeat(64), viewport: { width: 1, height: 1 } },
    { overlayId: 'modal-tw', end: 'pc', nodeId: '2:3', languages: ['tw'], verifyOn: ['tw'], figmaReferenceSha256: 'b'.repeat(64), referenceSha256: 'b'.repeat(64), viewport: { width: 1, height: 1 } },
  ];
  // 全覆盖且 pass：放行。
  assertOverlayProofCoverage({ obligations, targets: ['en', 'tw'], overlayProofs: [
    { overlayId: 'modal-en', lang: 'en', status: 'pass' },
    { overlayId: 'modal-tw', lang: 'tw', status: 'pass' },
  ] });
  // verifyOn 兜底：direct-only 义务没有 verifyOn 时按全 targets 展开（绝不零迭代通过）——
  // targets 为 ['en'] 时缺 en 证明必须拒。
  assert.throws(() => assertOverlayProofCoverage({ obligations: [{ ...obligations[0], languages: ['direct'] }], targets: ['en'], overlayProofs: [] }), /义务未覆盖/);
  assertOverlayProofCoverage({ obligations: [{ ...obligations[0], languages: ['direct'] }], targets: ['en'],
    overlayProofs: [{ overlayId: 'modal-en', lang: 'en', status: 'pass' }] });
  // 缺一条：拒。
  assert.throws(() => assertOverlayProofCoverage({ obligations, targets: ['en', 'tw'], overlayProofs: [
    { overlayId: 'modal-en', lang: 'en', status: 'pass' },
  ] }), /义务未覆盖.*modal-tw/);
  // fail 结论：拒。
  assert.throws(() => assertOverlayProofCoverage({ obligations, targets: ['en', 'tw'], overlayProofs: [
    { overlayId: 'modal-en', lang: 'en', status: 'pass' },
    { overlayId: 'modal-tw', lang: 'tw', status: 'fail', detail: { reason: '像素不一致' } },
  ] }), /像素核验未通过.*modal-tw/);
  // 目标语言之外的义务语言不强制（scope 外）。
  assertOverlayProofCoverage({ obligations, targets: ['en'], overlayProofs: [{ overlayId: 'modal-en', lang: 'en', status: 'pass' }] });
});

test('overlay-deferred loadOverlayReferences：有义务缺参数/索引缺条目/绑定不符全部 throw', { skip: skipWithoutPngjs() }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'onepage-overlay-refs-'));
  const reference = referencePng();
  const sha = byteDigest(reference);
  const meta = { baseLanguage: 'cn', scopeVersion: 's'.repeat(64), b3: { digest: 'c'.repeat(64) } };
  const obligation = { overlayId: 'modal-en', end: 'pc', nodeId: '2:2', languages: ['en'],
    figmaReferenceSha256: sha, referenceSha256: sha, viewport: { width: WIDTH, height: HEIGHT } };
  // 无义务：整段跳过，不传 references 也不报错（向后兼容）。
  assert.equal(loadOverlayReferences({ options: {}, meta, obligations: [] }).size, 0);
  // 有义务缺参数：必须 throw，绝不静默跳过。
  assert.throws(() => loadOverlayReferences({ options: {}, meta, obligations: [obligation] }), /references/);
  assert.throws(() => loadOverlayReferences({ options: { references: join(dir, 'references.json') }, meta, obligations: [obligation] }), /references/);
  // 索引绑定不符：throw。
  writeFileSync(join(dir, 'refs-modal-en.png'), reference);
  const index = (extra) => {
    const value = { schema: 'onepage-pixel-reference/v1', baseLanguage: meta.baseLanguage, scopeVersion: meta.scopeVersion,
      b3Digest: meta.b3.digest, screens: [{ overlayId: 'modal-en', end: 'pc', nodeId: '2:2', path: 'refs-modal-en.png',
        viewport: { width: WIDTH, height: HEIGHT }, sha256: sha }], ...extra };
    writeFileSync(join(dir, 'references.json'), JSON.stringify(value));
    return { references: join(dir, 'references.json'), referencesSha256: byteDigest(Buffer.from(JSON.stringify(value))) };
  };
  const good = index({});
  const entries = loadOverlayReferences({ options: good, meta, obligations: [obligation] });
  assert.equal(entries.get('modal-en').reference.length, reference.length);
  assert.equal(entries.get('modal-en').referencePath, 'refs-modal-en.png');
  const bad = index({ baseLanguage: 'en' });
  assert.throws(() => loadOverlayReferences({ options: bad, meta, obligations: [obligation] }), /绑定/);
  // 条目缺失：throw。
  writeFileSync(join(dir, 'references.json'), JSON.stringify({ schema: 'onepage-pixel-reference/v1', baseLanguage: meta.baseLanguage,
    scopeVersion: meta.scopeVersion, b3Digest: meta.b3.digest, screens: [] }));
  const missing = { references: join(dir, 'references.json'),
    referencesSha256: byteDigest(readFileSync(join(dir, 'references.json'))) };
  assert.throws(() => loadOverlayReferences({ options: missing, meta, obligations: [obligation] }), /缺失/);
  rmSync(dir, { recursive: true, force: true });
});

// —— 浏览器：C3 侧 deferred 路径 ——

test('overlay-deferred C3：foreign-target 弹窗结构核验照常、跳过像素比对、产出 pass 级 deferred 义务', { skip: skipBrowser }, async (t) => {
  const overlayRef = overlayRefFixture({ overlayId: 'modal-en', nodeId: '2:2', verifyIn: 'foreign-target', languages: ['en'] });
  const { results, screenshots, deferredOverlays, captures, context } = await runOverlayAudit(t, { dom: overlayDom('modal-en'), overlayRef });
  await context.close();
  const geometry = results.find((row) => row.target.endsWith(':geometry'));
  assert.ok(geometry, '几何核验必须照常入账');
  assert.equal(geometry.status, 'pass', JSON.stringify(geometry.detail));
  assert.equal(captures, 0, 'deferred 弹窗绝不做像素比对');
  assert.equal(screenshots.length, 0, 'deferred 弹窗不产生像素比对行');
  const deferred = results.find((row) => row.target === 'modal-en:overlay:deferred');
  assert.ok(deferred, '必须有 deferred 出账');
  assert.equal(deferred.status, 'pass', 'deferred 是 pass 级结构核验 + 义务移交，绝不算 fail/not_run');
  assert.equal(deferred.detail.overlayId, 'modal-en');
  assert.deepEqual(deferred.detail.languages, ['en']);
  assert.equal(deferred.detail.verifyIn, 'foreign-target');
  assert.equal(deferred.detail.figmaReferenceSha256, overlayRef.sha256);
  assert.equal(deferred.detail.referencePath, 'refs/modal-en.png');
  assert.equal(deferred.detail.geometryOk, true);
  assert.ok(typeof deferred.detail.reason === 'string' && deferred.detail.reason.length > 10);
  // auditBrowser 收集的义务清单（report body deferredOverlayProofs 的出处）。
  assert.equal(deferredOverlays.length, 1);
  assert.equal(deferredOverlays[0].overlayId, 'modal-en');
  assert.equal(deferredOverlays[0].nodeId, '2:2');
  assert.equal(deferredOverlays[0].end, 'pc');
  assert.ok(deferredOverlays[0].placement && typeof deferredOverlays[0].placement.x === 'number');
  assert.equal(typeof deferredOverlays[0].fullscreen, 'boolean');
  assert.equal(deferredOverlays[0].referenceSha256, overlayRef.sha256);
  assert.ok(!results.some((row) => row.status === 'fail' || row.status === 'not_run'), JSON.stringify(results));
});

test('overlay-deferred C3：current-or-direct 弹窗行为完全不变（照常像素比对，无 deferred）', { skip: skipBrowser }, async (t) => {
  const overlayRef = overlayRefFixture({ verifyIn: 'current-or-direct', languages: ['direct'] });
  const { results, screenshots, deferredOverlays, captures, context } = await runOverlayAudit(t, { dom: overlayDom('modal-x'), overlayRef });
  await context.close();
  assert.equal(captures, 1, '直连弹窗必须照常像素比对');
  assert.equal(screenshots.length, 1);
  assert.equal(screenshots[0].status, 'pass', '健康页像素必须一致');
  assert.equal(deferredOverlays.length, 0);
  assert.ok(!results.some((row) => row.target.endsWith(':deferred')), '直连弹窗不得产生 deferred');
});

test('overlay-deferred C3：foreign-target 但开层失败不得产出 deferred 义务', { skip: skipBrowser }, async (t) => {
  const overlayRef = overlayRefFixture({ overlayId: 'modal-en', nodeId: '2:2', verifyIn: 'foreign-target', languages: ['en'] });
  // DOM 里没有 modal-en——开层失败，结构核验 fail，义务绝不能移交（移交即漏验）。
  const { results, screenshots, deferredOverlays, captures, context } = await runOverlayAudit(t, { dom: '', overlayRef });
  await context.close();
  const open = results.find((row) => row.target.endsWith(':open'));
  assert.ok(open && open.status === 'fail');
  assert.equal(deferredOverlays.length, 0, '打不开的外语弹窗不得移交 deferred 义务');
  assert.equal(captures, 0);
  assert.equal(screenshots.length, 0);
  assert.ok(!results.some((row) => row.target.endsWith(':deferred')));
});

// —— 浏览器：E 侧像素核验流程 ——

async function serveEPage(t) {
  const { runtime } = await import('../src/c-page-runtime.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'onepage-overlay-e-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const artBytes = makePng(4, 4, () => [...RED, 255]);
  // 运行时直接内联进页面：与真实 E 产物（cn/en.html 引用 js/main.js）同一驱动体系，
  // ?qa=1 时 onepage-audit-open-overlay 监听注册，懒加载经运行时完整路径完成。
  const runtimeScript = '<script>(' + runtime.toString() + ')();<' + '/script>';
  const enHtml = pageHtml(overlayDom('modal-en'))
    .replace('language:"cn"', 'language:"en"')
    .replace('<p style="margin:0">base page</p>', '<p style="margin:0">base page</p><button id="btn-open" type="button" data-action="btn-open" style="position:absolute;right:0;bottom:0">Open</button>')
    .replace('</body>', runtimeScript + '</body>');
  writeFileSync(join(dir, 'en.html'), enHtml);
  writeFileSync(join(dir, 'half-red.png'), artBytes);
  return dir;
}

test('overlay-deferred E：measureOverlayProofs 外语页健康流程 pass 且产出三图工件', { skip: skipBrowser }, async (t) => {
  const dir = await serveEPage(t);
  const { browser } = await launchChromium();
  t.after(async () => { await browser.close(); });
  const reference = referencePng();
  const entry = { overlayId: 'modal-en', end: 'pc', nodeId: '2:2', languages: ['en'],
    viewport: { width: WIDTH, height: HEIGHT }, figmaReferenceSha256: byteDigest(reference), reference };
  const artifacts = new Map();
  const rows = await measureOverlayProofs({ browser, pageRoot: dir, lang: 'en', deferredEntries: [entry], meta: metaFixture,
    write: (item, name, bytes) => { artifacts.set(item.overlayId + '/' + name, bytes); return item.overlayId + '/' + name; } });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].overlayId, 'modal-en');
  assert.equal(rows[0].status, 'pass', '健康外语页必须像素通过：' + JSON.stringify(rows[0].detail.reason ?? rows[0].detail.differingPixels));
  assert.equal(rows[0].detail.geometryOk, true);
  for (const name of ['reference.png', 'actual.png', 'diff.png']) {
    assert.ok(artifacts.get('modal-en/' + name)?.length > 33, '三图工件必须产出：' + name);
  }
});

test('overlay-deferred E：参考图被篡改必须 fail（像素核验不是摆设）', { skip: skipBrowser }, async (t) => {
  const dir = await serveEPage(t);
  const { browser } = await launchChromium();
  t.after(async () => { await browser.close(); });
  // 篡改：右半也涂红——与合成期望不符，真实截图右半是遮罩后的白底。
  const tampered = makePng(WIDTH, HEIGHT, () => [...RED, 255]);
  const entry = { overlayId: 'modal-en', end: 'pc', nodeId: '2:2', languages: ['en'],
    viewport: { width: WIDTH, height: HEIGHT }, figmaReferenceSha256: byteDigest(tampered), reference: tampered };
  const rows = await measureOverlayProofs({ browser, pageRoot: dir, lang: 'en', deferredEntries: [entry], meta: metaFixture,
    write: (item, name) => item.overlayId + '/' + name });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'fail', '篡改参考必须像素 fail');
});

test('overlay-deferred E：弹层打不开必须 fail（结构问题在外语页同样要抓）', { skip: skipBrowser }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'onepage-overlay-e-broken-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'en.html'), pageHtml(''));
  writeFileSync(join(dir, 'half-red.png'), makePng(4, 4, () => [...RED, 255]));
  const { browser } = await launchChromium();
  t.after(async () => { await browser.close(); });
  const reference = referencePng();
  const entry = { overlayId: 'modal-en', end: 'pc', nodeId: '2:2', languages: ['en'],
    viewport: { width: WIDTH, height: HEIGHT }, figmaReferenceSha256: byteDigest(reference), reference };
  const rows = await measureOverlayProofs({ browser, pageRoot: dir, lang: 'en', deferredEntries: [entry], meta: metaFixture,
    write: (item, name) => item.overlayId + '/' + name });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'fail');
  assert.match(rows[0].detail.reason, /不可见|DOM/);
});

// —— 浏览器：底页沉降回归（issue #371） ——

async function serveEArrange(t, { css = '', screenInner = '', extraMain = '', afterRuntimeScript = '' } = {}) {
  const { runtime } = await import('../src/c-page-runtime.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'onepage-overlay-e-arrange-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const runtimeScript = '<script>(' + runtime.toString() + ')();<' + '/script>';
  const html = '<!doctype html><html><head><meta charset="utf-8"><style>'
    + overlayPageCss() + css + '</style></head><body>'
    + '<main data-device="pc"><section data-screen="1" id="sec-one" class="screen" style="width:400px;height:300px;position:relative">'
    + '<p style="margin:0">base page</p>' + screenInner
    + '<button id="btn-open" type="button" data-action="btn-open" style="position:absolute;right:0;bottom:0">Open</button>'
    + '</section>' + extraMain + overlayDom('modal-en') + '</main>'
    + '<script>window.OnePageConfig={language:"en",actions:{"btn-open":{type:"open-modal",targets:["modal-en"],langTargets:{en:"modal-en"}}},components:{},bindings:{}};</script>'
    + runtimeScript + afterRuntimeScript
    + '</body></html>';
  writeFileSync(join(dir, 'en.html'), html);
  writeFileSync(join(dir, 'half-red.png'), makePng(4, 4, () => [...RED, 255]));
  return dir;
}

async function withEProof(t, dir) {
  const { browser } = await launchChromium();
  t.after(async () => { await browser.close(); });
  const reference = referencePng();
  const entry = { overlayId: 'modal-en', end: 'pc', nodeId: '2:2', languages: ['en'],
    viewport: { width: WIDTH, height: HEIGHT }, figmaReferenceSha256: byteDigest(reference), reference };
  return measureOverlayProofs({ browser, pageRoot: dir, lang: 'en', deferredEntries: [entry], meta: metaFixture,
    write: (item, name) => item.overlayId + '/' + name });
}

const ENHANCED_CSS = '.is-enhanced .screen{opacity:0;pointer-events:none}'
  + '.is-enhanced .screen.is-current{opacity:1;pointer-events:auto}'
  + '.is-enhanced img:not([src]){visibility:hidden}'
  + '[data-nav-control][aria-current="true"]>.nav-selection{visibility:visible}';

const LEAK_ON_LOAD_SCRIPT = '<script>window.addEventListener("load", () => {'
  + 'const img = document.createElement("img"); img.className = "art"; img.dataset.src = "half-red.png";'
  + 'img.style.cssText = "position:absolute;left:0;top:0;width:200px;height:300px";'
  + 'document.getElementById("sec-one").appendChild(img); });<' + '/script>';

test('overlay-deferred E #371：非当前屏 inert/aria-hidden/opacity:0 内导航选中图未水合不得误算待水合', { skip: skipBrowser }, async (t) => {
  const dir = await serveEArrange(t, {
    css: ENHANCED_CSS,
    screenInner: '<img class="art" src="half-red.png" alt="" style="position:absolute;left:0;top:0;width:200px;height:300px">',
    extraMain: '<section data-screen="2" class="screen" style="width:400px;height:300px;position:relative">'
      + '<div data-nav-control aria-current="true"><img class="art nav-selection" data-src="half-red.png" alt="" style="display:block;width:32px;height:32px"></div>'
      + '</section><div hidden><img class="art" data-src="half-red.png" alt="" style="width:32px;height:32px"></div>',
  });
  const rows = await withEProof(t, dir);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'pass', JSON.stringify(rows[0].detail.reason ?? rows[0].detail.pageSettle));
  assert.equal(rows[0].detail.pageSettle.pendingSrc, 0);
  assert.equal(rows[0].detail.pageSettle.unfinished, 0);
});

test('overlay-deferred E #371：.is-enhanced 下当前可见底页 img[data-src] 漏水合必须 fail', { skip: skipBrowser }, async (t) => {
  const dir = await serveEArrange(t, {
    css: ENHANCED_CSS + '.screen{width:400px;height:300px;position:relative}',
    afterRuntimeScript: LEAK_ON_LOAD_SCRIPT,
  });
  const rows = await withEProof(t, dir);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'fail');
  assert.match(rows[0].detail.reason, /底页图片未水合（data-src 仍在）/);
  assert.ok(rows[0].detail.pageSettle.pendingSrc >= 1);
});

test('overlay-deferred E #371：无 .is-enhanced 样式普通可见底页 img[data-src] 漏水合必须 fail', { skip: skipBrowser }, async (t) => {
  const dir = await serveEArrange(t, { afterRuntimeScript: LEAK_ON_LOAD_SCRIPT });
  const rows = await withEProof(t, dir);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'fail');
  assert.match(rows[0].detail.reason, /底页图片未水合（data-src 仍在）/);
});

test('overlay-deferred E #371：当前可见底页 img 损坏未加载完成必须 fail', { skip: skipBrowser }, async (t) => {
  const dir = await serveEArrange(t, {
    screenInner: '<img class="art" src="broken-missing.png" alt="" style="position:absolute;left:0;top:0;width:200px;height:300px">',
  });
  writeFileSync(join(dir, 'broken-missing.png'), 'not-a-valid-png');
  const rows = await withEProof(t, dir);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'fail');
  assert.match(rows[0].detail.reason, /底页图片懒加载未完成/);
});

// —— verifyOn 展开：direct-only 回落义务必须在指定语言页被排期/闭环 ——

test('overlay-deferred obligationTargetLanguages：verifyOn 优先、缺失兑底全 targets、超范围数据矛盾', { skip: skipWithoutPngjs() }, () => {
  const row = { overlayId: 'modal-x', languages: ['direct'], verifyOn: ['kr'] };
  assert.deepEqual(obligationTargetLanguages(row, ['en', 'kr']), ['kr']);
  // 无 verifyOn：兑底全 targets。
  assert.deepEqual(obligationTargetLanguages({ overlayId: 'modal-x', languages: ['direct'] }, ['en', 'kr']), ['en', 'kr']);
  // verifyOn 含 'direct' 与 scope 外语言：过滤后只留目标外语言。
  assert.deepEqual(obligationTargetLanguages({ overlayId: 'modal-x', verifyOn: ['direct', 'en'] }, ['en', 'kr']), ['en']);
  // verifyOn=['kr']、kr 不在本批 targets：该语言未上架，本批无从验证——返回空（跳过本批闭环），绝不抛也不兜底错验。
  assert.deepEqual(obligationTargetLanguages({ overlayId: 'modal-x', verifyOn: ['kr'] }, ['en']), []);
});

test('overlay-deferred assertOverlayProofCoverage：languages=[direct]+verifyOn=[kr] 的义务在 kr 闭环闭环', { skip: skipWithoutPngjs() }, () => {
  const obligation = { overlayId: 'modal-en', end: 'pc', nodeId: '2:2', languages: ['direct'], verifyOn: ['kr'],
    figmaReferenceSha256: 'a'.repeat(64), referenceSha256: 'a'.repeat(64), viewport: { width: 1, height: 1 } };
  // kr 的 pass 证明存在：放行。
  assertOverlayProofCoverage({ obligations: [obligation], targets: ['en', 'kr'],
    overlayProofs: [{ overlayId: 'modal-en', lang: 'kr', status: 'pass' }] });
  // 拿掉 kr 的证明（或只有 en 的）：必须拒——义务绝不能静默漏验。
  assert.throws(() => assertOverlayProofCoverage({ obligations: [obligation], targets: ['en', 'kr'], overlayProofs: [] }), /义务未覆盖.*modal-en/);
  assert.throws(() => assertOverlayProofCoverage({ obligations: [obligation], targets: ['en', 'kr'],
    overlayProofs: [{ overlayId: 'modal-en', lang: 'en', status: 'pass' }] }), /义务未覆盖.*modal-en/);
});

test('overlay-deferred checkEEntry：direct-only + verifyOn=[kr] 的义务拿掉 kr 证明必须拒验', { skip: skipWithoutPngjs() }, () => {
  const scopeVersion = 'd'.repeat(64);
  const root = mkdtempSync(join(tmpdir(), 'onepage-overlay-entry-verifyon-'));
  const obligation = { overlayId: 'modal-en', end: 'pc', nodeId: '2:2', languages: ['direct'], verifyOn: ['kr'],
    figmaReferenceSha256: 'a'.repeat(64), referenceSha256: 'a'.repeat(64), viewport: { width: WIDTH, height: HEIGHT } };
  const check = writeC3Report(join(root, 'c3'), { deferredOverlayProofs: [obligation] });
  // E 包只有 en 的证明：验包必须拒（kr 义务未覆盖）。
  const bad = buildEPack(join(root, 'e-bad'), { scopeVersion, overlayProofs: [{ overlayId: 'modal-en', lang: 'en', status: 'pass' }] });
  const badResult = checkEEntry(bad.stagePath, { expectedStage: 'E', expectedOutputVersion: bad.version, scopeVersion, check, targets: ['en', 'kr'] });
  assert.equal(badResult.ok, false);
  assert.match(badResult.reason, /义务未覆盖/);
  // kr 证明齐全：放行。
  const good = buildEPack(join(root, 'e-good'), { scopeVersion, overlayProofs: [{ overlayId: 'modal-en', lang: 'kr', status: 'pass' }] });
  assert.equal(checkEEntry(good.stagePath, { expectedStage: 'E', expectedOutputVersion: good.version, scopeVersion, check, targets: ['en', 'kr'] }).ok, true);
  rmSync(root, { recursive: true, force: true });
});

// —— 闭环：checkEEntry 验包拒绝缺失/失败的外语弹窗结论 ——

function writeJson(root, path, value) {
  const bytes = Buffer.from(JSON.stringify(value, null, 2) + '\n');
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), bytes);
  return bytes;
}

function buildEPack(root, { scopeVersion, overlayProofs }) {
  mkdirSync(root, { recursive: true });
  writeJson(root, 'browser-checks.json', { en: [] });
  writeJson(root, 'browser-screenshots.json', { rule: 'onepage-e-browser/v1', reportSha256: 'x', screenshots: [],
    ...(overlayProofs ? { overlayProofs } : {}) });
  const files = fileHashes(root);
  const inputs = [{ kind: 'd-design-approved', version: 'a'.repeat(64), digest: 'b'.repeat(64), scopeVersion }];
  const body = { schema: 'onepage-e-multilang/v1', scopeVersion, baseLanguage: 'cn', targets: ['en'], inputs, exports: [], files };
  const version = sha256Hex(body);
  const manifestBytes = writeJson(root, 'e-manifest.json', { ...body, version });
  const record = buildStageRecord({ stage: 'E', round: 1, inputs, result: 'pass',
    output: { kind: 'e-multilang', version, path: 'e-manifest.json', digest: byteDigest(manifestBytes) } });
  writeJson(root, 'stage-record.json', record);
  return { version, stagePath: join(root, 'stage-record.json') };
}

function writeC3Report(root, { deferredOverlayProofs }) {
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, 'stage-record.json'), '{}');
  writeJson(root, 'check-report.json', { schema: 'onepage-c-single-page/v1', ...(deferredOverlayProofs ? { deferredOverlayProofs } : {}) });
  return join(root, 'stage-record.json');
}

test('overlay-deferred checkEEntry：义务缺失结论或 fail 拒验；覆盖齐 pass 放行；无字段向后兼容', { skip: skipWithoutPngjs() }, () => {
  const scopeVersion = 'd'.repeat(64);
  const root = mkdtempSync(join(tmpdir(), 'onepage-overlay-entry-'));
  const obligation = { overlayId: 'modal-en', end: 'pc', nodeId: '2:2', languages: ['en'], verifyOn: ['en'],
    figmaReferenceSha256: 'a'.repeat(64), referenceSha256: 'a'.repeat(64), viewport: { width: WIDTH, height: HEIGHT } };
  const check = writeC3Report(join(root, 'c3'), { deferredOverlayProofs: [obligation] });
  const legacyCheck = writeC3Report(join(root, 'c3-legacy'), {});
  const make = (name, overlayProofs) => {
    const pack = join(root, name);
    return buildEPack(pack, { scopeVersion, overlayProofs });
  };
  // 覆盖齐且 pass：放行。
  const good = make('e-good', [{ overlayId: 'modal-en', lang: 'en', status: 'pass' }]);
  assert.equal(checkEEntry(good.stagePath, { expectedStage: 'E', expectedOutputVersion: good.version, scopeVersion, check, targets: ['en'] }).ok, true);
  // 缺义务覆盖：拒验。
  const missingProof = make('e-missing', []);
  const missingResult = checkEEntry(missingProof.stagePath, { expectedStage: 'E', expectedOutputVersion: missingProof.version, scopeVersion, check, targets: ['en'] });
  assert.equal(missingResult.ok, false);
  assert.match(missingResult.reason, /义务未覆盖/);
  // fail 结论：拒验。
  const failing = make('e-fail', [{ overlayId: 'modal-en', lang: 'en', status: 'fail', detail: { reason: '像素不一致' } }]);
  const failResult = checkEEntry(failing.stagePath, { expectedStage: 'E', expectedOutputVersion: failing.version, scopeVersion, check, targets: ['en'] });
  assert.equal(failResult.ok, false);
  assert.match(failResult.reason, /像素核验未通过/);
  // 旧版 C3（无 deferredOverlayProofs 字段）：不校验，向后兼容。
  const legacy = make('e-legacy', []);
  assert.equal(checkEEntry(legacy.stagePath, { expectedStage: 'E', expectedOutputVersion: legacy.version, scopeVersion, check: legacyCheck, targets: ['en'] }).ok, true);
  // 不传 check：不校验（向后兼容）。
  assert.equal(checkEEntry(missingProof.stagePath, { expectedStage: 'E', expectedOutputVersion: missingProof.version, scopeVersion }).ok, true);
  rmSync(root, { recursive: true, force: true });
});

// —— alphaOver：标准非预乘 source-over 数值验证与浏览器 canvas 对照 ——

test('alphaOver 半透明叠加：数值与标准 source-over 公式逐通道一致', { skip: skipWithoutPngjs() }, async () => {
  const { alphaOver } = await import('../src/c-references.mjs');
  const PNGCtor = loadPngClass();
  // 底层：蓝、alpha 0.5（128/255）；上层：红、alpha 0.6（153/255）。
  // outA = 0.6 + 0.5×0.4 = 0.8；outR = 255×0.6/0.8 ≈ 191；outB = 255×0.5×0.4/0.8 ≈ 64。
  const cases = [
    { base: [0, 0, 255, 128], top: [255, 0, 0, 153], expected: [191, 0, 64, 204] },
    // 上层不透明：完全覆盖。
    { base: [0, 0, 255, 128], top: [255, 0, 0, 255], expected: [255, 0, 0, 255] },
    // 底透明：直接取上层。
    { base: [0, 0, 0, 0], top: [200, 100, 50, 102], expected: [200, 100, 50, 102] },
    // 上层半透明叠不透明底：alpha 恒 255，颜色按上层 alpha 混。
    { base: [0, 0, 255, 255], top: [255, 0, 0, 128], expected: [128, 0, 127, 255] },
    // 上层全透明：完全不动底。
    { base: [10, 20, 30, 40], top: [255, 0, 0, 0], expected: [10, 20, 30, 40] },
    // 两边半透明弱 alpha：0.2 over 0.3 → outA=0.44→112，色接近上层主导。
    { base: [0, 255, 0, 77], top: [255, 0, 0, 51], expected: [115, 140, 0, 113] },
  ];
  for (const { base, top, expected } of cases) {
    const canvas = new PNGCtor({ width: 1, height: 1 });
    base.forEach((v, i) => { canvas.data[i] = v; });
    const layer = new PNGCtor({ width: 1, height: 1 });
    top.forEach((v, i) => { layer.data[i] = v; });
    alphaOver(canvas, layer, 0, 0);
    const actual = [...canvas.data];
    for (let channel = 0; channel < 4; channel += 1) {
      assert.ok(Math.abs(actual[channel] - expected[channel]) <= 1,
        `base=${base} top=${top} channel ${channel}: 期望 ${expected[channel]} 实际 ${actual[channel]}`);
    }
  }
});

test('alphaOver 与浏览器 canvas source-over 合成一致（≤1 色阶容差）', { skip: skipBrowser }, async (t) => {
  const { alphaOver } = await import('../src/c-references.mjs');
  const PNGCtor = loadPngClass();
  const { browser } = await launchChromium();
  t.after(async () => { await browser.close(); });
  const page = await browser.newPage();
  // 三层半透明叠加：半透明 scrim 底 + 半透明面板 + 半透明高亮，逐层 source-over。
  const layers = [
    [30, 30, 40, 180],
    [200, 180, 120, 90],
    [255, 255, 255, 60],
  ];
  // 浏览器口径：canvas 2d fillRect 逐层叠，读出最终像素。
  const browserPixel = await page.evaluate((input) => {
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const ctx = canvas.getContext('2d');
    for (const [r, g, b, a] of input) {
      ctx.fillStyle = `rgba(${r},${g},${b},${a / 255})`;
      ctx.fillRect(0, 0, 1, 1);
    }
    return [...ctx.getImageData(0, 0, 1, 1).data];
  }, layers);
  // alphaOver 口径：从透明画布逐层叠。
  const canvas = new PNGCtor({ width: 1, height: 1 });
  for (const rgba of layers) {
    const layer = new PNGCtor({ width: 1, height: 1 });
    rgba.forEach((v, i) => { layer.data[i] = v; });
    alphaOver(canvas, layer, 0, 0);
  }
  const localPixel = [...canvas.data];
  for (let channel = 0; channel < 4; channel += 1) {
    assert.ok(Math.abs(localPixel[channel] - browserPixel[channel]) <= 2,
      `channel ${channel}: 浏览器 ${browserPixel[channel]} vs alphaOver ${localPixel[channel]}`);
  }
});

// —— 收口复审闸：verifyOn 白名单与分流一致性 ——

test('overlay-deferred validateDeferredRow：verifyOn 含非法语言码即不合式（防 xx 静默跳过）', { skip: skipWithoutPngjs() }, () => {
  const base = { overlayId: 'modal-en', end: 'pc', nodeId: '2:2', languages: ['en'],
    figmaReferenceSha256: 'a'.repeat(64), referenceSha256: 'a'.repeat(64), viewport: { width: 1, height: 1 } };
  assert.equal(validateDeferredRow({ ...base, verifyOn: ['en'] }), true);
  assert.equal(validateDeferredRow({ ...base, verifyOn: ['tw', 'en', 'kr'] }), true);
  assert.equal(validateDeferredRow({ ...base }), true, '旧版无 verifyOn 向后兼容');
  // 根本不存在的语言码：不合式（否则整条义务走 scope 外静默跳过）。
  assert.equal(validateDeferredRow({ ...base, verifyOn: ['xx'] }), false);
  assert.equal(validateDeferredRow({ ...base, verifyOn: ['en', 'xx'] }), false);
  assert.equal(validateDeferredRow({ ...base, verifyOn: ['cn'] }), true, 'cn 是合法语言码（虽然实践中不该出现）');
  assert.equal(validateDeferredRow({ ...base, verifyOn: [] }), false, '空数组不合式（空=缺失语义，只能省略字段）');
});

test('overlay-deferred obligationTargetLanguages：verifyOn 与分流语言零交集必须抛（防改写子集绕过）', { skip: skipWithoutPngjs() }, () => {
  // 路由义务 languages=['direct','en']：verifyOn=['kr'] 与分流语言零交集——篡改/错配必须抛。
  assert.throws(() => obligationTargetLanguages({ overlayId: 'modal-x', languages: ['direct', 'en'], verifyOn: ['kr'] }, ['kr']), /分流语言不符/);
  // 分流一致：verifyOn=['en'] 放行。
  assert.deepEqual(obligationTargetLanguages({ overlayId: 'modal-x', languages: ['direct', 'en'], verifyOn: ['en'] }, ['en', 'kr']), ['en']);
  // 回落义务 languages=['direct']（无分流语言）：任意 verifyOn 都是合法白名单展开。
  assert.deepEqual(obligationTargetLanguages({ overlayId: 'modal-x', languages: ['direct'], verifyOn: ['kr'] }, ['en', 'kr']), ['kr']);
  // 分流子集收缩 scope 外的跳过不受影响：verifyOn 与分流一致但语言未上架——返回空。
  assert.deepEqual(obligationTargetLanguages({ overlayId: 'modal-x', languages: ['direct', 'kr'], verifyOn: ['kr'] }, ['en']), []);
});
