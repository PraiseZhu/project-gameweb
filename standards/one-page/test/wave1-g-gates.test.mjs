import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { runtime } from '../src/c-page-runtime.mjs';
import { auditOverlayReference } from '../src/c-check/browser-audit.mjs';
import { auditG1BrowserPage } from '../src/c-check/gate-browser.mjs';
import {
  G1_REQUIRED_INTERACTIONS,
  G1_REQUIRED_MENU_KINDS,
  SC_B1_VIEWPORTS,
  WAVE1_G_RULE,
  assertG1Evidence,
  assertG2OverlaySignoff,
  judgeG1Evidence,
  judgeOverlayStackMarkers,
} from '../src/c-check/gate-contract.mjs';
import { E_BROWSER_RULE, measureLocale } from '../src/e-multilang/e-check.mjs';
import { measureOverlayProofs } from '../src/e-multilang/overlay-proof.mjs';
import { verifyBrowserEvidence } from '../src/f-proof.mjs';
import { byteDigest } from '../src/handoff-check.mjs';
import { combineSkip, skipWithoutPlaywright, skipWithoutPngjs } from './helpers/env.mjs';

const LOCALES = [
  { code: 'cn', tag: 'zh-CN' },
  { code: 'tw', tag: 'zh-TW' },
  { code: 'en', tag: 'en' },
  { code: 'kr', tag: 'ko' },
];

function png(width, height, paint = () => [255, 255, 255, 255]) {
  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * stride;
    for (let x = 0; x < width; x += 1) {
      const at = row + 1 + x * 4;
      raw.set(paint(x, y, width, height), at);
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
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function fixtureActions(end) {
  const prefix = end;
  return {
    [prefix + '-nav-1']: { type: 'go-section', targets: [prefix + '-screen-1'] },
    [prefix + '-nav-2']: { type: 'go-section', targets: [prefix + '-screen-2'] },
    [prefix + '-lang-toggle']: { type: 'toggle-menu', targets: [prefix + '-lang-menu'] },
    [prefix + '-lang-en']: { type: 'open-link', key: prefix + '-lang-key-en' },
    [prefix + '-lang-kr']: { type: 'open-link', key: prefix + '-lang-key-kr' },
    [prefix + '-code-toggle']: { type: 'toggle-menu', targets: [prefix + '-code-menu'] },
    [prefix + '-code-1']: { type: 'menu-select', targets: [prefix + '-code-dyn'], value: '+1' },
    [prefix + '-code-86']: { type: 'menu-select', targets: [prefix + '-code-dyn'], value: '+86' },
    [prefix + '-benefit-toggle']: { type: 'toggle-menu', targets: [prefix + '-benefit-menu'] },
    [prefix + '-benefit-a']: { type: 'menu-select', targets: [prefix + '-benefit-dyn'], value: 'A' },
    [prefix + '-benefit-b']: { type: 'menu-select', targets: [prefix + '-benefit-dyn'], value: 'B' },
    [prefix + '-time-before']: { type: 'set-state', targets: [prefix + '-time-state'], value: 'before' },
    [prefix + '-time-after']: { type: 'set-state', targets: [prefix + '-time-state'], value: 'after' },
    [prefix + '-open-parent']: { type: 'open-modal', targets: [prefix + '-parent-modal'] },
    [prefix + '-open-child']: { type: 'open-modal', targets: [prefix + '-child-modal'] },
    [prefix + '-close-child']: { type: 'close-modal', targets: [prefix + '-child-modal'] },
    [prefix + '-open-nav']: { type: 'open-modal', targets: [prefix + '-nav-modal'] },
    [prefix + '-close-nav']: { type: 'close-modal', targets: [prefix + '-nav-modal'] },
  };
}

function fixtureMenu(prefix, name, labels) {
  const buttons = labels.map((label, index) => {
    const suffix = name === 'code' ? (index === 0 ? '1' : '86') : name === 'benefit' ? (index === 0 ? 'a' : 'b') : label.toLowerCase();
    return '<button id="' + prefix + '-' + name + '-' + suffix + '" type="button" data-action>' + label + '</button>';
  }).join('');
  return '<button id="' + prefix + '-' + name + '-toggle" class="menu-toggle" type="button" data-action aria-expanded="false" aria-controls="' + prefix + '-' + name + '-menu">' + name + '</button>'
    + '<div id="' + prefix + '-' + name + '-menu" class="menu-panel" data-overlay data-menu data-dismiss-outside hidden inert tabindex="-1">' + buttons + '</div>';
}

function fixtureDevice(end) {
  const prefix = end;
  return '<main data-device="' + end + '">'
    + '<div id="' + prefix + '-top-rail" class="top-rail" data-viewport-rail="top">'
    + '<div class="top-nav"><button id="' + prefix + '-nav-1" type="button" data-action data-nav-control aria-current="true" class="is-selected">1</button>'
    + '<button id="' + prefix + '-nav-2" type="button" data-action data-nav-control>2</button></div>'
    + '<div class="top-icons"><button id="' + prefix + '-icon-a" type="button" aria-label="icon-a">A</button>'
    + '<button id="' + prefix + '-icon-b" type="button" aria-label="icon-b">B</button></div></div>'
    + '<div id="' + prefix + '-side-left-a" class="float left-a" data-viewport-side="left"></div>'
    + '<div id="' + prefix + '-side-left-b" class="float left-b" data-viewport-side="left"></div>'
    + '<div id="' + prefix + '-side-right" class="float right-a" data-viewport-side="right"></div>'
    + '<div id="' + prefix + '-fg-right" class="float right-bottom" data-foreground data-fg-anchor="right-bottom"></div>'
    + '<div class="menu-stack">'
    + fixtureMenu(prefix, 'lang', ['EN', 'KR'])
    + fixtureMenu(prefix, 'code', ['+1', '+86'])
    + fixtureMenu(prefix, 'benefit', ['A', 'B'])
    + '</div>'
    + '<section id="' + prefix + '-screen-1" class="screen is-current" data-screen="1">'
    + '<img class="cover" src="cover.png" alt=""><div class="screen-content"><div class="control-row">'
    + '<span id="' + prefix + '-code-dyn" class="copy">+1</span><span id="' + prefix + '-benefit-dyn" class="copy">A</span>'
    + '<button id="' + prefix + '-time-before" type="button" data-action>before</button>'
    + '<button id="' + prefix + '-time-after" type="button" data-action>after</button>'
    + '<div id="' + prefix + '-time-state" data-state="before" data-state-host="' + prefix + '-time-host">'
    + '<div data-variant-value="before">Before</div><div data-variant-value="after" hidden inert>After</div></div>'
    + '<button id="' + prefix + '-open-parent" type="button" data-action>parent</button>'
    + '</div></div></section>'
    + '<section id="' + prefix + '-screen-2" class="screen" data-screen="2">'
    + '<img class="cover" src="cover.png" alt=""><div class="screen-content"><div class="control-row">'
    + '<button id="' + prefix + '-open-nav" type="button" data-action>nav</button>'
    + '</div></div></section>'
    + '<div id="' + prefix + '-parent-modal" class="overlay" data-overlay role="dialog" aria-modal="true" tabindex="-1" hidden inert style="--overlay-width:320px;--overlay-height:220px">'
    + '<div class="overlay-content" data-overlay-content><div class="overlay-layout">'
    + '<button id="' + prefix + '-open-child" type="button" data-action>child</button>'
    + '<div id="' + prefix + '-child-modal" class="overlay" data-overlay role="dialog" aria-modal="true" tabindex="-1" hidden inert style="--overlay-width:280px;--overlay-height:180px">'
    + '<div class="overlay-content" data-overlay-content><div class="overlay-layout">'
    + '<button id="' + prefix + '-close-child" type="button" data-action>close child</button>'
    + '</div></div></div></div></div></div>'
    + '<div id="' + prefix + '-nav-modal" class="overlay" data-overlay role="dialog" aria-modal="true" tabindex="-1" hidden inert style="--overlay-width:320px;--overlay-height:220px">'
    + '<div class="overlay-content" data-overlay-content><div class="overlay-layout">'
    + '<button id="' + prefix + '-close-nav" type="button" data-action>close nav</button>'
    + '</div></div></div>'
    + '</main>';
}

const FIXTURE_CSS = 'html,body{margin:0;width:100%;height:100%;font:16px sans-serif;background:#fff}'
  + '[hidden]{display:none!important}'
  + '[data-device]{position:relative;min-height:100vh;overflow:hidden}'
  + '.screen{display:none;position:relative;min-height:100vh;overflow:hidden}.screen.is-current{display:block}'
  + '.screen>.cover{position:absolute;inset:0;width:100vw;height:100vh;object-fit:cover}'
  + '.screen-content{position:relative;z-index:2;box-sizing:border-box;padding:170px 24px 110px 72px;max-width:100%}'
  + '.control-row{display:flex;flex-wrap:wrap;align-items:center;gap:8px;max-width:100%}'
  + '[data-state]{display:flex;gap:4px}'
  + '.float{position:fixed;z-index:20;background:#ddd}.left-a{left:8px;top:120px;width:44px;height:80px}.left-b{left:8px;top:220px;width:44px;height:80px}'
  + '.right-a{right:8px;top:120px;width:44px;height:80px}.right-bottom{right:8px;bottom:20px;width:54px;height:54px}'
  + '.top-rail{position:fixed;left:0;right:0;top:0;height:48px;z-index:30;display:flex;align-items:center;box-sizing:border-box;padding:0 16px;background:#eee}'
  + '.top-nav{display:flex;gap:12px}.top-icons{margin-left:auto;display:flex;gap:10px}.top-rail button{width:40px;height:30px}'
  + '.menu-stack{position:fixed;left:64px;top:70px;z-index:35;display:flex;gap:10px}'
  + '.menu-stack>.menu-toggle{width:52px;height:28px;flex:0 0 auto}'
  + '.menu-panel{position:fixed!important;left:150px!important;top:115px!important;width:180px;min-height:40px;box-sizing:border-box;background:#fff;border:1px solid #444;z-index:90}'
  + '.menu-panel button{display:block;width:160px;height:24px;margin:4px}'
  + '.overlay{position:fixed;inset:0;margin:0;display:grid;place-items:center;z-index:80;background:rgba(0,0,0,.6)}'
  + '.overlay:popover-open{display:grid;position:fixed;inset:0;width:100%;height:100%;max-width:none;max-height:none;border:0;padding:0;background:rgba(0,0,0,.6)}'
  + '.overlay-content{position:relative;display:grid;max-height:100dvh;overflow:auto}'
  + '.overlay-layout{display:grid;position:relative;width:var(--overlay-width,320px);height:var(--overlay-height,220px);max-width:100%;max-height:100dvh}';

function fixtureConfig(tag) {
  return {
    language: tag,
    bindings: {}, components: {}, social: {}, links: {},
    languageUrls: {
      'pc-lang-key-en': 'en.html', 'pc-lang-key-kr': 'kr.html',
      'mobile-lang-key-en': 'en.html', 'mobile-lang-key-kr': 'kr.html',
    },
    actions: { ...fixtureActions('pc'), ...fixtureActions('mobile') },
  };
}

function fixtureHtml(locale, { breakSecondary = false } = {}) {
  const config = fixtureConfig(locale.tag);
  const breakScript = breakSecondary
    ? '<script>document.addEventListener("click", (event) => { if (event.target.closest("#pc-close-child")) document.getElementById("pc-parent-modal").hidden = true; }, false);</script>'
    : '';
  return '<!doctype html><html lang="' + locale.tag + '" class="no-js"><head><meta charset="utf-8"><style>' + FIXTURE_CSS + '</style></head><body>'
    + fixtureDevice('pc') + fixtureDevice('mobile') + '<output id="site-status"></output>'
    + '<script>window.OnePageConfig = JSON.parse(' + JSON.stringify(JSON.stringify(config)) + ');</script>'
    + '<script>(' + runtime.toString() + ')();</script>' + breakScript + '</body></html>';
}

function buildG1Fixture(context, options = {}) {
  const root = mkdtempSync(join(tmpdir(), 'wave1-g1-'));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'cover.png'), png(2, 2, () => [255, 255, 255, 255]));
  for (const locale of LOCALES) writeFileSync(join(root, locale.code + '.html'), fixtureHtml(locale, options));
  return root;
}

function surfaceRecords(measured) {
  return measured.filter((record) => record.g1).map((record) => record.g1);
}

test('Wave 1-G 纯校验：SC-B1 视口、几何、动态交互与漏测均判对', () => {
  assert.deepEqual(SC_B1_VIEWPORTS.pc, [[1158, 768], [1366, 768], [1440, 900], [1888, 768], [1920, 1080], [2560, 1080]]);
  assert.deepEqual(SC_B1_VIEWPORTS.mobile, [[375, 667], [390, 844], [768, 1024], [975, 768]]);
  const surface = {
    rule: WAVE1_G_RULE, language: 'en', tag: 'en', end: 'pc', width: 1158, height: 768,
    geometry: { innerWidth: 1158, innerHeight: 768, device: 'pc', visibleDeviceCount: 1, horizontalOverflow: false,
      covers: [{ id: 'cover', pass: true }], sideMembers: [], topRail: { present: true, controls: [{ id: 'icon', inside: true }], rightMargin: 16 } },
    locale: { ok: true, htmlLang: 'en', violations: [] },
    interactions: [
      { kind: 'menu-toggle', status: 'pass', menuKind: 'language' },
      { kind: 'menu-toggle', status: 'pass', menuKind: 'area-code' },
      { kind: 'menu-toggle', status: 'pass', menuKind: 'benefit' },
      { kind: 'menu-select', status: 'pass' },
      { kind: 'state-switch', status: 'pass', visibleFaces: 1 },
      { kind: 'screen-nav-overlay', status: 'pass', ariaCurrent: true },
      { kind: 'secondary-overlay-return', status: 'pass', parentVisibleAfterClose: true, childHiddenAfterClose: true },
    ],
  };
  const surfaces = SC_B1_VIEWPORTS.pc.map(([width, height]) => ({ ...structuredClone(surface), width, height,
    geometry: { ...structuredClone(surface.geometry), innerWidth: width, innerHeight: height } }));
  const verdict = judgeG1Evidence({ languages: ['en'], evidence: { en: surfaces }, ends: ['pc'], requiredInteractions: G1_REQUIRED_INTERACTIONS,
    requiredMenuKinds: G1_REQUIRED_MENU_KINDS });
  assert.equal(verdict.ok, true, verdict.failures.join('；'));
  const missingViewport = judgeG1Evidence({ languages: ['en'], evidence: { en: surfaces }, ends: ['pc', 'mobile'],
    requiredInteractions: [], requiredMenuKinds: [] });
  assert.equal(missingViewport.ok, false);
  assert.equal(judgeOverlayStackMarkers({ parentId: 'modal-a', childId: 'modal-b', parentDepth: 0, childDepth: 1, childParent: 'modal-a' }).ok, true);
  assert.equal(judgeOverlayStackMarkers({ parentId: 'modal-a', childId: 'modal-b', parentDepth: 0, childDepth: 2, childParent: 'modal-a' }).ok, false);
  assert.equal(judgeOverlayStackMarkers({ parentId: 'modal-a', childId: 'modal-b', parentDepth: 0, childDepth: 1, childParent: 'modal-c' }).ok, false);
});

test('Wave 1-G Chromium：cn/tw/en/kr × SC-B1 十档真实交互与几何门禁', {
  skip: skipWithoutPlaywright(), timeout: 300000,
}, async (context) => {
  const root = buildG1Fixture(context);
  const { browser } = await launchChromium();
  context.after(() => browser.close());
  const evidence = {};
  for (const locale of LOCALES) {
    const measured = await measureLocale(browser, root, { lang: locale.code, tag: locale.tag, rows: [], filterCases: [] },
      { ends: ['pc', 'mobile'] }, undefined, { g1: true, viewports: SC_B1_VIEWPORTS,
        requiredInteractions: G1_REQUIRED_INTERACTIONS, requiredMenuKinds: G1_REQUIRED_MENU_KINDS,
        requireOverlayStackMarkers: true });
    const surfaces = surfaceRecords(measured);
    assert.equal(surfaces.length, 10, locale.code + ' 必须产出 6 PC + 4 移动端 G1 证据');
    assert.ok(surfaces.some((item) => item.end === 'pc' && item.width === 1158 && item.height === 768));
    assert.ok(surfaces.some((item) => item.end === 'mobile' && item.width === 975 && item.height === 768));
    evidence[locale.code] = measured;
  }
  assertG1Evidence({ languages: LOCALES.map((locale) => locale.code), evidence,
    requiredInteractions: G1_REQUIRED_INTERACTIONS, requiredMenuKinds: G1_REQUIRED_MENU_KINDS });
  const broken = structuredClone(evidence);
  broken.kr = broken.kr.filter((record) => !(record.g1 && record.g1.end === 'mobile' && record.g1.width === 975));
  assert.throws(() => assertG1Evidence({ languages: LOCALES.map((locale) => locale.code), evidence: broken }), /视口证据缺失/);
  const moved = structuredClone(evidence);
  moved.tw.find((record) => record.g1?.end === 'pc' && record.g1.width === 1158).g1.geometry.topRail.rightMargin += 3;
  assert.throws(() => assertG1Evidence({ languages: LOCALES.map((locale) => locale.code), evidence: moved }), /右边距/);

  const packRoot = mkdtempSync(join(tmpdir(), 'wave1-g1-pack-'));
  context.after(() => rmSync(packRoot, { recursive: true, force: true }));
  const writePack = (path, bytes) => {
    const file = join(packRoot, path);
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, bytes);
  };
  const targets = ['tw', 'en', 'kr'];
  const report = Object.fromEntries(targets.map((language) => [language, evidence[language]]));
  const meta = { baseLanguage: 'cn', ends: ['pc', 'mobile'], nodes: [
    { role: 'sec', end: 'pc', domId: 'pc-screen-1', nodeId: 'pc:screen:1' },
    { role: 'sec', end: 'mobile', domId: 'mobile-screen-1', nodeId: 'mobile:screen:1' },
  ] };
  const screenshots = [];
  for (const language of targets) for (const end of ['pc', 'mobile']) {
    const [width, height] = SC_B1_VIEWPORTS[end][0];
    const state = end + '-screen-1';
    const path = 'browser-screenshots/' + language + '-' + end + '.png';
    const bytes = png(width, height);
    writePack(path, bytes);
    screenshots.push({ lang: language, end, state, width, height, path, sha256: byteDigest(bytes) });
  }
  const reportBytes = Buffer.from(JSON.stringify(report));
  writePack('browser-checks.json', reportBytes);
  const index = { rule: E_BROWSER_RULE, reportSha256: byteDigest(reportBytes), screenshots };
  writePack('browser-screenshots.json', Buffer.from(JSON.stringify(index)));
  const c3Report = { g1: evidence.cn.filter((record) => record.g1).map((record) => record.g1) };
  verifyBrowserEvidence(packRoot, targets, meta, { strictG1: true, c3Report });
  const brokenReport = structuredClone(report);
  brokenReport.kr = brokenReport.kr.filter((record) => !(record.g1 && record.g1.end === 'mobile' && record.g1.width === 975));
  const brokenBytes = Buffer.from(JSON.stringify(brokenReport));
  writePack('browser-checks.json', brokenBytes);
  writePack('browser-screenshots.json', Buffer.from(JSON.stringify({ ...index, reportSha256: byteDigest(brokenBytes) })));
  assert.throws(() => verifyBrowserEvidence(packRoot, targets, meta, { strictG1: true, c3Report }), /G1.*缺失/);
});

test('Wave 1-G Chromium 反例：几何破版和次级弹窗未返回上一级均阻断', {
  skip: combineSkip(skipWithoutPlaywright()), timeout: 120000,
}, async (context) => {
  const root = buildG1Fixture(context);
  const brokenRoot = buildG1Fixture(context, { breakSecondary: true });
  const { browser } = await launchChromium();
  context.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1158, height: 768 } });
  await page.goto(pathToFileURL(join(root, 'cn.html')).href);
  await page.waitForFunction(() => document.documentElement.classList.contains('is-enhanced'));
  await page.evaluate(() => { document.body.style.width = '5000px'; });
  await assert.rejects(() => auditG1BrowserPage(page, { language: 'cn', end: 'pc', width: 1158, height: 768,
    requiredInteractions: [], requiredMenuKinds: [] }), /horizontal-overflow|G1 视口与几何/);
  await page.close();
  const brokenPage = await browser.newPage({ viewport: { width: 1158, height: 768 } });
  await brokenPage.goto(pathToFileURL(join(brokenRoot, 'cn.html')).href);
  await assert.rejects(() => auditG1BrowserPage(brokenPage, { language: 'cn', end: 'pc', width: 1158, height: 768 }),
    /次级弹窗关闭未正确返回上一层/);
});

const G2_VIEWPORTS = Object.freeze({
  pc: Object.freeze({ width: 1050, height: 600 }),
  mobile: Object.freeze({ width: 400, height: 667 }),
});

function g2Actions() {
  const actions = {};
  for (const end of ['pc', 'mobile']) {
    for (const letter of ['a', 'b']) {
      actions[end + '-open-' + letter] = { type: 'open-modal', targets: [end + '-modal-' + letter] };
    }
  }
  return actions;
}

const G2_CSS = 'html,body{margin:0;width:100%;height:100%;background:#fff}'
  + '[hidden]{display:none!important}[data-device]{position:relative;min-height:100vh}'
  + '.screen{display:none;position:relative;min-height:100vh}.screen.is-current{display:block}'
  + '.open{position:absolute;left:8px;top:8px;width:58px;height:24px}'
  + '.overlay{position:fixed;inset:0;margin:0;display:grid;place-items:center;z-index:50;background:rgba(0,0,0,.6)}'
  + '.overlay:popover-open{display:grid;position:fixed;inset:0;width:100%;height:100%;max-width:none;max-height:none;border:0;padding:0;background:rgba(0,0,0,.6)}'
  + '.overlay-content{position:relative;display:grid;max-height:100dvh;overflow:auto}'
  + '.overlay-layout{display:grid;position:relative;width:var(--overlay-width);height:var(--overlay-height);max-width:100%;max-height:100dvh}'
  + '.overlay-layout>.module{grid-area:1/1}img{display:block}';

function g2Html(locale) {
  const actions = g2Actions();
  const config = { language: locale.tag, bindings: {}, components: {}, social: {}, links: {}, actions };
  const devices = ['pc', 'mobile'].map((end) => {
    const viewport = G2_VIEWPORTS[end];
    const modals = ['a', 'b'].map((letter) => '<div id="' + end + '-modal-' + letter + '" class="overlay" data-overlay role="dialog" aria-modal="true" tabindex="-1" hidden inert style="--overlay-width:' + viewport.width + 'px;--overlay-height:' + viewport.height + 'px">'
      + '<div class="overlay-content" data-overlay-content><div class="overlay-layout">'
      + '<div class="module" style="position:absolute;inset:0"><img class="art" alt="" style="position:absolute;left:0;top:0;width:' + viewport.width / 2 + 'px;height:' + viewport.height + 'px" data-src="half-red.png"></div>'
      + '</div></div></div>').join('');
    return '<main data-device="' + end + '"><section class="screen is-current" data-screen="1" id="' + end + '-screen">'
      + '<button id="' + end + '-open-a" class="open" type="button" data-action>Open A</button>'
      + '<button id="' + end + '-open-b" class="open" type="button" data-action style="top:36px">Open B</button>'
      + '</section>' + modals + '</main>';
  }).join('');
  return '<!doctype html><html lang="' + locale.tag + '" class="no-js"><head><meta charset="utf-8"><style>' + G2_CSS + '</style></head><body>'
    + devices + '<output id="site-status"></output>'
    + '<script>window.OnePageConfig = JSON.parse(' + JSON.stringify(JSON.stringify(config)) + ');</script>'
    + '<script>(' + runtime.toString() + ')();</script></body></html>';
}

function buildG2Fixture(context) {
  const root = mkdtempSync(join(tmpdir(), 'wave1-g2-'));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'half-red.png'), png(4, 4, () => [200, 30, 40, 255]));
  for (const locale of LOCALES) writeFileSync(join(root, locale.code + '.html'), g2Html(locale));
  const nodes = [];
  for (const end of ['pc', 'mobile']) {
    nodes.push({ role: 'sec', end, nodeId: end + ':screen', domId: end + '-screen',
      designBox: { x: 0, y: 0, w: end === 'pc' ? 3840 : 750, h: end === 'pc' ? 2160 : 1430 } });
    for (const letter of ['a', 'b']) {
      nodes.push({ role: 'modal', end, nodeId: end + ':modal:' + letter, domId: end + '-modal-' + letter,
        designBox: { x: 0, y: 0, w: G2_VIEWPORTS[end].width, h: G2_VIEWPORTS[end].height }, ancestors: [] });
    }
  }
  return { root, meta: { baseLanguage: 'cn', ends: ['pc', 'mobile'], nodes } };
}

function g2Reference(end) {
  const viewport = G2_VIEWPORTS[end];
  return png(viewport.width, viewport.height, (x, y, width) => x < width / 2
    ? [200, 30, 40, 255] : [0, 0, 0, 0]);
}

test('Wave 1-G2 Chromium：四语双端全部合成弹窗视觉签核，漏测/失败/缺工件均阻断', {
  skip: combineSkip(skipWithoutPlaywright(), skipWithoutPngjs()),
  timeout: 300000,
}, async (context) => {
  const fixture = buildG2Fixture(context);
  const { browser } = await launchChromium();
  context.after(() => browser.close());
  const artifacts = new Map();
  const referenceByEnd = { pc: g2Reference('pc'), mobile: g2Reference('mobile') };
  const proofsByLanguage = {};
  for (const locale of LOCALES) {
    const languageProofs = [];
    for (const end of ['pc', 'mobile']) {
      const viewport = G2_VIEWPORTS[end];
      const reference = referenceByEnd[end];
      const entries = ['a', 'b'].map((letter) => ({
        overlayId: end + '-modal-' + letter,
        end,
        nodeId: end + ':modal:' + letter,
        languages: ['direct'],
        viewport,
        figmaReferenceSha256: byteDigest(reference),
        reference,
      }));
      const measured = await measureOverlayProofs({ browser, pageRoot: fixture.root, lang: locale.code,
        deferredEntries: entries, meta: fixture.meta,
        write: (entry, name, bytes) => {
          const path = 'browser-screenshots/overlay-' + locale.code + '-' + entry.overlayId + '-' + name;
          artifacts.set(path, bytes);
          return path;
        } });
      for (const row of measured) {
        assert.equal(row.status, 'pass', locale.code + ' ' + row.overlayId + ' 像素签核失败：' + JSON.stringify(row.detail));
        assert.ok(row.artifacts, locale.code + ' ' + row.overlayId + ' 缺三图工件');
        languageProofs.push({ lang: locale.code, overlayId: row.overlayId, end: row.detail.end, nodeId: row.detail.nodeId,
          status: row.status, figmaReferenceSha256: row.detail.figmaReferenceSha256,
          compositeSha256: row.detail.compositeSha256, fingerprint: row.detail.fingerprint,
          artifacts: {
            reference: 'browser-screenshots/overlay-' + locale.code + '-' + row.overlayId + '-reference.png',
            actual: 'browser-screenshots/overlay-' + locale.code + '-' + row.overlayId + '-actual.png',
            diff: 'browser-screenshots/overlay-' + locale.code + '-' + row.overlayId + '-diff.png',
          }, detail: row.detail });
      }
    }
    proofsByLanguage[locale.code] = languageProofs;
  }
  for (const locale of LOCALES) {
    assert.equal(proofsByLanguage[locale.code].length, 4, locale.code + ' 必须覆盖双端全部 2×2 个弹窗');
  }
  const basePixels = proofsByLanguage.cn.map((row) => ({ caseId: 'overlay', domId: row.overlayId, status: row.status, end: row.end }));
  const targetProofs = ['tw', 'en', 'kr'].flatMap((language) => proofsByLanguage[language]);
  assertG2OverlaySignoff({ baseLanguage: 'cn', targets: ['tw', 'en', 'kr'], meta: fixture.meta,
    basePixels, deferredOverlayProofs: [], overlayProofs: targetProofs, overlayExclusions: [] });
  const missingProof = targetProofs.filter((row) => !(row.lang === 'kr' && row.overlayId === 'mobile-modal-b'));
  assert.throws(() => assertG2OverlaySignoff({ baseLanguage: 'cn', targets: ['tw', 'en', 'kr'], meta: fixture.meta,
    basePixels, deferredOverlayProofs: [], overlayProofs: missingProof, overlayExclusions: [] }), /漏测.*kr[\/|]mobile[\/|]mobile-modal-b/);
  const failedProof = structuredClone(targetProofs);
  failedProof.find((row) => row.lang === 'tw' && row.overlayId === 'pc-modal-a').status = 'fail';
  assert.throws(() => assertG2OverlaySignoff({ baseLanguage: 'cn', targets: ['tw', 'en', 'kr'], meta: fixture.meta,
    basePixels, deferredOverlayProofs: [], overlayProofs: failedProof, overlayExclusions: [] }), /失败|未通过/);
  const noArtifacts = structuredClone(targetProofs);
  noArtifacts.find((row) => row.lang === 'en' && row.overlayId === 'pc-modal-b').artifacts.actual = '';
  assert.throws(() => assertG2OverlaySignoff({ baseLanguage: 'cn', targets: ['tw', 'en', 'kr'], meta: fixture.meta,
    basePixels, deferredOverlayProofs: [], overlayProofs: noArtifacts, overlayExclusions: [] }), /工件缺失/);
  assert.throws(() => assertG2OverlaySignoff({ baseLanguage: 'cn', targets: ['tw', 'en', 'kr'], meta: fixture.meta,
    basePixels: basePixels.filter((row) => row.domId !== 'pc-modal-a'), deferredOverlayProofs: [],
    overlayProofs: targetProofs, overlayExclusions: [] }), /漏测.*cn[\/|]pc[\/|]pc-modal-a/);

  const packRoot = mkdtempSync(join(tmpdir(), 'wave1-g2-pack-'));
  context.after(() => rmSync(packRoot, { recursive: true, force: true }));
  const writePack = (path, bytes) => {
    const file = join(packRoot, path);
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, bytes);
  };
  for (const [path, bytes] of artifacts) writePack(path, bytes);
  const targets = ['tw', 'en', 'kr'];
  const report = {};
  const screenshots = [];
  for (const language of targets) {
    report[language] = [];
    for (const end of ['pc', 'mobile']) {
      const width = end === 'pc' ? 1280 : 320;
      const height = end === 'pc' ? 720 : 568;
      const state = end + '-screen';
      const path = 'browser-screenshots/' + language + '-' + end + '.png';
      const bytes = png(width, height);
      writePack(path, bytes);
      report[language].push({ end, width, height, state, rows: [] });
      screenshots.push({ lang: language, end, state, width, height, path, sha256: byteDigest(bytes) });
    }
  }
  const reportBytes = Buffer.from(JSON.stringify(report));
  writePack('browser-checks.json', reportBytes);
  const index = { rule: E_BROWSER_RULE, reportSha256: byteDigest(reportBytes), screenshots, overlayProofs: targetProofs };
  writePack('browser-screenshots.json', Buffer.from(JSON.stringify(index)));
  const c3Report = { pixels: basePixels, deferredOverlayProofs: [] };
  verifyBrowserEvidence(packRoot, targets, fixture.meta, { strictG2: true, c3Report });
  index.overlayProofs = targetProofs.filter((row) => !(row.lang === 'en' && row.overlayId === 'mobile-modal-a'));
  writePack('browser-screenshots.json', Buffer.from(JSON.stringify(index)));
  assert.throws(() => verifyBrowserEvidence(packRoot, targets, fixture.meta, { strictG2: true, c3Report }),
    /G2.*漏测.*en[\/|]mobile[\/|]mobile-modal-a/);
});

test('Wave 1-G2 C3：为直连弹窗追加全目标语种义务并保留基础语言核验', {
  skip: combineSkip(skipWithoutPlaywright(), skipWithoutPngjs()),
  timeout: 120000,
}, async (context) => {
  const fixture = buildG2Fixture(context);
  const { browser } = await launchChromium();
  context.after(() => browser.close());
  const browserContext = await browser.newContext({ viewport: G2_VIEWPORTS.pc, deviceScaleFactor: 1, reducedMotion: 'reduce' });
  context.after(() => browserContext.close());
  const page = await browserContext.newPage();
  await page.goto(pathToFileURL(join(fixture.root, 'cn.html')).href + '?qa=1', { waitUntil: 'load' });
  const reference = g2Reference('pc');
  const overlayRef = { overlayId: 'pc-modal-a', nodeId: 'pc:modal:a', end: 'pc', caseId: 'overlay', path: 'pc-modal-a.png',
    viewport: G2_VIEWPORTS.pc, frameWidth: G2_VIEWPORTS.pc.width, frameHeight: G2_VIEWPORTS.pc.height,
    languages: ['direct'], verifyIn: 'current-or-direct', reference, sha256: byteDigest(reference) };
  const hostScreen = fixture.meta.nodes.find((node) => node.role === 'sec' && node.end === 'pc');
  const results = [];
  const screenshots = [];
  const deferredOverlays = [];
  let captures = 0;
  await auditOverlayReference({ page, context: browserContext, overlayRef, hostScreen, meta: fixture.meta, chromium: 'test',
    capture: async () => { captures += 1; return []; },
    add: (check, target, ok, detail) => results.push({ check, target, status: ok ? 'pass' : 'fail', detail }),
    screenshots, results: [], deferredOverlays, g2TargetLanguages: ['tw', 'en', 'kr'] });
  const g2 = deferredOverlays.find((row) => row.g2AllTargetLocales === true);
  assert.ok(g2, 'g2TargetLanguages 必须追加 G2 全语种签核义务');
  assert.deepEqual(g2.verifyOn, ['tw', 'en', 'kr']);
  assert.equal(captures, 1, '直连弹窗的基础语言像素核验必须保留');
  assert.equal(results.some((row) => row.status === 'fail'), false, JSON.stringify(results.filter((row) => row.status !== 'pass')));
});
