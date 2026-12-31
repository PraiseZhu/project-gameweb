import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { pillowPython } from './helpers/python.mjs';
import { skipWithoutPlaywright } from './helpers/env.mjs';
import { browserCaseMs } from './browser-test-budget.mjs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { buildPage } from '../src/c-page-render.mjs';
import { localeHtml } from '../src/e-multilang/locale-html.mjs';
import { measureLocale } from '../src/e-multilang/e-check.mjs';
import { runEBuild, verifyLocaleImage } from '../src/e-multilang/e-build.mjs';
import { runAutoOnePage } from '../src/orchestrator/auto-onepage.mjs';
import { runCCheck } from '../src/c-check/index.mjs';
import { approve } from '../src/d-accept.mjs';
import { inspectAcceptance } from '../src/d-proof.mjs';
import { projectConfigPath, writeProjectConfigAtomic } from '../src/project-config.mjs';
import { byteDigest, HANDOFF_CONSUMER } from '../src/handoff-check.mjs';
import {
  resampleLocaleImage,
} from '../src/e-multilang/locale-image-resample.mjs';

// gw #10 P0 回归：仅 FIT（contain 零裁切）允许外语 Logo 母版宽高比偏差 >1% 按实例框重采样；
// FILL（含缺省 cover）严格保留 1% 纵横比拦断，禁止静默裁掉大幅内容；
// 运行时可见性核验必须同时拒绝缺图占位、未加载与零尺寸。
function master(width, height, color = [50, 100, 200, 255]) {
  return execFileSync(pillowPython(), ['-B', '-c',
    'from PIL import Image; import sys, json; im=Image.new("RGBA",(int(sys.argv[1]),int(sys.argv[2])),tuple(json.loads(sys.argv[3]))); im.save(sys.stdout.buffer,"PNG")',
    String(width), String(height), JSON.stringify(color)]);
}

function setup(context) {
  const root = mkdtempSync(join(tmpdir(), 'gw10-logo-'));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'assets/retained/original/figma'), { recursive: true });
  return root;
}

test('gw10: 外语 Logo 母版宽高比偏差 >1% 仅 FIT 按实例框 contain 零裁切重采样', (context) => {
  const root = setup(context);
  // 简中实例框 400×100；英文 Logo 母版 800×120（宽高比 6.67 vs 4，偏差 66.7%）。
  writeFileSync(join(root, 'assets/retained/original/figma/logo-en.png'), master(800, 120));
  const next = { path: 'assets/logo-en.webp', width: 800, height: 120,
    original: { path: 'assets/retained/original/figma/logo-en.png' } };
  const base = { width: 400, height: 100, box: { w: 400, h: 100 } };
  const out = resampleLocaleImage({ root, base, next, scaleMode: 'FIT' });
  assert.ok(out.path && out.path.startsWith('assets/rs-'), 'FIT 必须生成按实例框 contain 的重采样切图');
  assert.equal(out.resampled.width, 400);
  assert.equal(out.resampled.height, 100);
  assert.equal(out.resampled.fit, 'contain');
  assert.ok(out.resampled.aspectDeviation > 0.01);
  assert.equal(readFileSync(join(root, out.path)).length > 0, true);
});

test('gw10: FILL（含缺省）宽高比偏差 >1% 必须返回 null 交给 verifyLocaleImage 拦断', (context) => {
  const root = setup(context);
  writeFileSync(join(root, 'assets/retained/original/figma/logo-cover.png'), master(800, 120));
  const next = { path: 'assets/logo-cover.webp', width: 800, height: 120,
    original: { path: 'assets/retained/original/figma/logo-cover.png' } };
  const base = { width: 400, height: 100, box: { w: 400, h: 100 } };
  for (const scaleMode of ['FILL', undefined]) {
    const out = resampleLocaleImage({ root, base, next, scaleMode });
    assert.equal(out.path, null, 'FILL/default must keep aspect guard: ' + String(scaleMode));
    assert.equal(out.resampled, null);
  }
});

test('gw10: 高分辨率等比母版按实例框 FILL cover 重采样（≤1% 容差内）', (context) => {
  const root = setup(context);
  writeFileSync(join(root, 'assets/retained/original/figma/logo-2x.png'), master(800, 200));
  const next = { path: 'assets/logo-2x.webp', width: 800, height: 200,
    original: { path: 'assets/retained/original/figma/logo-2x.png' } };
  const base = { width: 400, height: 100, box: { w: 400, h: 100 } };
  const out = resampleLocaleImage({ root, base, next, scaleMode: 'FILL' });
  assert.ok(out.path);
  assert.equal(out.resampled.width, 400);
  assert.equal(out.resampled.height, 100);
  assert.equal(out.resampled.fit, 'cover');
});

test('gw10: 外语图运行时可见性核验拒绝缺图占位/未加载/零尺寸并放行可见已加载图', async () => {
  const mod = await import('../src/e-multilang/e-check.mjs');
  assert.equal(typeof mod.judgeLocaleImages, 'function', '必须导出外语图可见性判定');
  const facts = [
    { id: 'ok', untranslatedImage: false, loaded: true, width: 400, height: 100, visible: true, src: 'assets/logo-en.webp' },
    { id: 'hidden-broken', untranslatedImage: true, loaded: false, width: 0, height: 0, visible: false, src: '' },
  ];
  assert.deepEqual(mod.judgeLocaleImages(facts), { ok: true, failures: [] });
  for (const bad of [
    { id: 'placeholder', untranslatedImage: true, loaded: true, width: 400, height: 100, visible: true, src: '' },
    { id: 'not-loaded', untranslatedImage: false, loaded: false, width: 400, height: 100, visible: true, src: 'assets/x.webp' },
    { id: 'zero-size', untranslatedImage: false, loaded: true, width: 0, height: 100, visible: true, src: 'assets/x.webp' },
  ]) {
    const verdict = mod.judgeLocaleImages([facts[0], bad]);
    assert.equal(verdict.ok, false, bad.id);
    assert.ok(verdict.failures.some((row) => row.id === bad.id), bad.id);
  }
});

// gw #10 B1 回归：缺切图时 locale-html 会删掉 src，只留 data-locale-image="missing" /
// data-untranslated-image；生成页真实 CSS `.is-enhanced img:not([src]){visibility:hidden}`
// 把 img 自身藏成 visibility:hidden。只要宿主可见，这张缺图仍必须被正式核验拦下；
// 宿主真隐藏（hidden / visibility:hidden / display:none）放行；e-build 预览与标记保留。
// 页面 CSS 直接取生产 buildPage 生成的 styles.css，标记直接取生产 localeHtml 输出，
// 量测跑生产 measureLocale，不使用任何模拟实现。

function generatedPageStyles() {
  const screen = { id:'screen', scope:'page', role:'sec', status:'determined', type:'FRAME', label:'1',
    box:{ x:0, y:0, w:390, h:844 }, pageBox:{ x:0, y:0, w:390, h:844 }, parentBox:{ x:0, y:0, w:390, h:844 } };
  const built = buildPage({ baseLanguage:'cn', ends:['pc'],
    inventories:{ pc:{ nodes:[screen], relations:[], attachments:{} } },
    manifest:{ assets:[], fonts:[] }, pairing:{} });
  const styles = built.files['css/styles.css'];
  assert.ok(styles.includes('.is-enhanced img:not([src]){visibility:hidden}'),
    '真实生成页 CSS 必须含 .is-enhanced img:not([src]) 规则');
  return styles;
}

async function mountMissingLocaleImage(browser, root, { hostStyle = '', hostAttr = '' } = {}) {
  const probe = await browser.newPage();
  let html;
  try {
    const source = '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><script src="js/config.js" defer></script></head><body>'
      + '<div data-device="pc"><section class="screen is-current" data-screen="one" id="pc-screen">'
      + '<div id="logo" class="host" style="position:relative;width:400px;height:100px' + hostStyle + '"' + hostAttr + '>'
      + '<img class="art" src="assets/logo-en.webp" alt="" style="width:400px;height:100px"></div>'
      + '</section></div></body></html>';
    html = await localeHtml(probe, source, { tag:'en', lang:'en', rows:[],
      images:[{ id:'logo', asset:'assets/logo-en.webp', replacement:null }] }, 'zh-CN');
  } finally { await probe.close(); }
  const imageTag = html.match(/<img[^>]*>/)?.[0] ?? '';
  assert.match(imageTag, /data-locale-image="missing"/);
  assert.match(imageTag, /data-untranslated-image/);
  assert.doesNotMatch(imageTag, /\ssrc=/);
  const finalHtml = html
    .replace('<head>', '<head><style>' + generatedPageStyles() + '</style>')
    .replace('<html lang="en">', '<html lang="en" class="is-enhanced">');
  mkdirSync(join(root, 'js'), { recursive: true });
  writeFileSync(join(root, 'en.html'), finalHtml);
  writeFileSync(join(root, 'js/config-en.js'), 'window.OnePageConfig={language:"en",actions:{},bindings:{}};');
}

const measuredLocale = { lang:'en', tag:'en', rows:[], excluded:[] };
const measuredMeta = { ends:['pc'], nodes:[] };

test('gw10 B1: 真实 Chromium 生成页 .is-enhanced CSS 下可见宿主缺图必须被 measureLocale 拦断',
  { skip: skipWithoutPlaywright(), timeout: browserCaseMs }, async (context) => {
    const root = mkdtempSync(join(tmpdir(), 'gw10-b1-visible-'));
    context.after(() => rmSync(root, { recursive: true, force: true }));
    const { browser } = await launchChromium();
    try {
      await mountMissingLocaleImage(browser, root);
      await assert.rejects(
        measureLocale(browser, root, measuredLocale, measuredMeta),
        /外语图不可见或未加载.*缺切图占位/);
    } finally { await browser.close(); }
  });

test('gw10 B1: 真隐藏宿主缺图在真实 Chromium 下必须放行',
  { skip: skipWithoutPlaywright(), timeout: browserCaseMs }, async (context) => {
    const { browser } = await launchChromium();
    try {
      for (const variant of [
        { name:'hidden 属性', hostAttr:' hidden' },
        { name:'visibility:hidden', hostStyle:';visibility:hidden' },
        { name:'display:none', hostStyle:';display:none' },
      ]) {
        const root = mkdtempSync(join(tmpdir(), 'gw10-b1-hidden-'));
        context.after(() => rmSync(root, { recursive: true, force: true }));
        await mountMissingLocaleImage(browser, root, variant);
        const records = await measureLocale(browser, root, measuredLocale, measuredMeta);
        assert.ok(records.length > 0, variant.name + ' 真隐藏页面应完成量测');
      }
    } finally { await browser.close(); }
  });

test('gw10 SC-02: e-build 预览保留缺图 missing 标记且不吞其他异常',
  { skip: skipWithoutPlaywright(), timeout: browserCaseMs }, async (context) => {
    const root = mkdtempSync(join(tmpdir(), 'gw10-sc02-'));
    context.after(() => rmSync(root, { recursive: true, force: true }));
    const { browser } = await launchChromium();
    try {
      // 预览：缺切图不抛错，成品保留 data-locale-image="missing" 与 data-untranslated-image，去掉 src。
      await mountMissingLocaleImage(browser, root);
      const html = readFileSync(join(root, 'en.html'), 'utf8');
      assert.match(html, /data-locale-image="missing"[^>]*data-untranslated-image|data-untranslated-image[^>]*data-locale-image="missing"/);
      // 其他真实错误照常拦下，不能被静默吞掉。
      const probe = await browser.newPage();
      try {
        const broken = '<!doctype html><html lang="zh-CN"><head><script src="js/config.js" defer></script></head>'
          + '<body><div id="other"><img src="assets/logo-en.webp" alt=""></div></body></html>';
        await assert.rejects(
          localeHtml(probe, broken, { tag:'en', lang:'en', rows:[],
            images:[{ id:'logo', asset:'assets/logo-en.webp', replacement:null }] }, 'zh-CN'),
          /缺成品图片锚点/);
      } finally { await probe.close(); }
      const base = { width:400, height:100, box:{ w:400, h:100 } };
      assert.equal(verifyLocaleImage(base, { width:400, height:100, box:{ w:400, h:100 }, path:'assets/logo.webp' }, 'logo'), 'assets/logo.webp');
      assert.throws(
        () => verifyLocaleImage(base, { width:800, height:120, box:{ w:400, h:100 }, path:'assets/logo.webp' }, 'logo'),
        /外语图尺寸或比例与已批准布局不符/);
    } finally { await browser.close(); }
  });

// gw #10 R1 回归：默认 runEBuild 在“当前屏已登记 missingImages”时，预览构建仍必须发布包、
// 页面可读且保留缺图标记、locale-guide.json 有对应条目；同一产出页的正式 measureLocale
// （默认严格）仍必须拒绝可见缺图。夹具走真实 A→B→C→D→E 合成链，不模拟入口、不用 diagnose。
const fixtureFrame = (id, name, width, height, children, extra) => ({ id, name, type:'FRAME', children,
  absoluteBoundingBox:{ x:0, y:0, width, height }, ...extra });

async function buildDefaultE(context, { enImage = 'missing' } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'gw10-r1-'));
  const prefix = join(tmpdir(), 'gw10-r1-');
  context.after(() => {
    assert.ok(root.startsWith(prefix) && root.length > prefix.length, '隔离根路径断言：' + root);
    rmSync(root, { recursive: true, force: true });
  });
  const word = fixtureFrame('10:3', '标题', 600, 130, [],
    { type:'TEXT', characters:'首页', style:{ fontFamily:'One Page Fixture', fontWeight:400, fontSize:44 } });
  const logoVariant = { id:'50:2', name:'lang=cn', type:'COMPONENT', absoluteBoundingBox:{ x:0, y:0, width:400, height:100 },
    componentProperties:{ 'lang#0:0':{ type:'VARIANT', value:'cn' } },
    children:[{ id:'50:2:fill', name:'Rectangle 1', type:'RECTANGLE', absoluteBoundingBox:{ x:0, y:0, width:400, height:100 },
      fills:[{ type:'SOLID', visible:true, color:{ r:1, g:0, b:0, a:1 } }] }] };
  const enW = enImage === 'missing' ? 400 : 800;
  const enH = enImage === 'missing' ? 100 : 120;
  const imageFill = (scaleMode) => ({ type:'IMAGE', imageRef:'img-en', scaleMode, visible:true });
  const imageRect = (id, scaleMode, visible = true) => ({ id, name:'Rectangle 1', type:'RECTANGLE', visible,
    absoluteBoundingBox:{ x:0, y:0, width:enW, height:enH }, fills:[imageFill(scaleMode)] });
  const hiddenGroup = (id, scaleMode) => ({ id, name:'Hidden Backup', type:'FRAME', visible:false,
    absoluteBoundingBox:{ x:0, y:0, width:enW, height:enH }, children:[imageRect(id + ':fit', scaleMode)] });
  const enChildren = (() => {
    switch (enImage) {
      case 'fit': return [imageRect('50:3:fill', 'FIT')];
      case 'fill': return [imageRect('50:3:fill', 'FILL')];
      case 'hidden-fit-before-fill': return [imageRect('50:3:hidden-fit', 'FIT', false), imageRect('50:3:visible-fill', 'FILL')];
      case 'hidden-fill-before-fit': return [imageRect('50:3:hidden-fill', 'FILL', false), imageRect('50:3:visible-fit', 'FIT')];
      case 'hidden-group-fit-before-fill': return [hiddenGroup('50:3:hidden-group', 'FIT'), imageRect('50:3:visible-fill', 'FILL')];
      case 'hidden-group-fill-before-fit': return [hiddenGroup('50:3:hidden-group', 'FILL'), imageRect('50:3:visible-fit', 'FIT')];
      default: return [{ id:'50:3:fill', name:'Rectangle 1', type:'RECTANGLE', absoluteBoundingBox:{ x:0, y:0, width:enW, height:enH },
        fills:[{ type:'SOLID', visible:true, color:{ r:0, g:0, b:1, a:1 } }] }];
    }
  })();
  // missing：en 变体本身不可见——组件集仍提供 en 变体（B 阶段外语闸放行），但 E 阶段
  // 拿不到可导出的 en 切图 → 登记 missingImages。fit/fill/隐藏备用层：en 变体可见，
  // IMAGE/FIT 或 IMAGE/FILL 写在子层 RECTANGLE 上（编译后的扁平清单根无 children）。
  const enLogoVariant = { id:'50:3', name:'lang=en', type:'COMPONENT', visible:enImage !== 'missing',
    absoluteBoundingBox:{ x:0, y:0, width:enW, height:enH },
    componentProperties:{ 'lang#0:0':{ type:'VARIANT', value:'en' } },
    children:enChildren };
  const logoSet = { id:'50:1', name:'img/logo', type:'COMPONENT_SET', absoluteBoundingBox:{ x:0, y:0, width:enW, height:enH },
    componentPropertyDefinitions:{ 'lang#0:0':{ type:'VARIANT', defaultValue:'cn', variantOptions:['cn','en'] } },
    children:[logoVariant, enLogoVariant] };
  const logoInst = { id:'10:9', name:'img/logo', type:'INSTANCE', componentId:'50:2',
    absoluteBoundingBox:{ x:1200, y:100, width:400, height:100 }, children:[] };
  const section = fixtureFrame('10:2', 'sec/1-首页', 1920, 1080, [word, logoInst]);
  const document = { id:'1:2', name:'R1 fixture', type:'CANVAS',
    children:[fixtureFrame('10:1', 'cn_pc', 1920, 1080, [section]), logoSet] };
  const boxes = new Map();
  const walk = (node) => {
    if (node?.id && node.absoluteBoundingBox) boxes.set(node.id, node.absoluteBoundingBox);
    for (const child of node?.children ?? []) walk(child);
  };
  walk(document);
  const renderCache = new Map();
  const renderFor = (id) => {
    const box = boxes.get(id) ?? { width:400, height:100 };
    const key = box.width + 'x' + box.height;
    if (!renderCache.has(key)) {
      renderCache.set(key, execFileSync(pillowPython(), ['-B', '-c',
        'from PIL import Image; import sys; im=Image.new("RGB",(int(sys.argv[1]),int(sys.argv[2])),(200,40,40)); im.save(sys.stdout.buffer,"PNG")',
        String(box.width), String(box.height)]));
    }
    return renderCache.get(key);
  };
  const fetchImpl = async (address) => {
    const url = new URL(address);
    if (url.hostname === 'api.figma.com' || url.hostname === 'api.fixture.invalid') {
      if (url.pathname.endsWith('/nodes')) return Response.json({ version:'1', nodes:{ '1:2':{ document } } });
      if (url.pathname.includes('/images/')) {
        const images = {};
        for (const id of (url.searchParams.get('ids') ?? '').split(',').filter(Boolean)) images[id] = 'https://render.fixture.invalid/' + encodeURIComponent(id) + '.bin';
        return Response.json({ images });
      }
    }
    if (url.hostname === 'render.fixture.invalid') {
      const id = decodeURIComponent(url.pathname.slice(1)).replace(/\.bin$/, '');
      return new Response(renderFor(id));
    }
    return Response.json({ images:{} });
  };
  const options = { url:'https://www.figma.com/design/RTEST/fixture?node-id=1-2', languages:'cn,en', baseLanguage:'cn', platform:'pc',
    runRoot:join(root, 'producer'), tokenValue:'r1-offline-synthetic-token', fetchImpl };
  const stateDir = join(root, 'auto');
  mkdirSync(stateDir);
  const { tokenValue, fetchImpl:fixtureFetch, ...scopeOptions } = options;
  const engine = { stateDir, stages:{ A:scopeOptions } };
  const local = { A:{ tokenValue, fetchImpl:fixtureFetch }, B1:{ tokenValue, fetchImpl:fixtureFetch },
    B2:{ tokenValue, fontDiscovery:{ directories:[] } }, C1:{ tokenValue, fetchImpl:fixtureFetch, python:pillowPython() } };
  const waiting = await runAutoOnePage(engine, local);
  assert.equal(waiting.group, 1, JSON.stringify(waiting));
  const configPath = projectConfigPath(options.runRoot, 'RTEST', '1:2');
  const baseFont = readFileSync(new URL('./fixtures/fonts/one-page-variable.otf', import.meta.url));
  const englishFont = Buffer.from(readFileSync(new URL('./fixtures/fonts/e-copy-fixture.otf.base64', import.meta.url), 'utf8'), 'base64');
  const font = (file, bytes) => ({ file, format:'otf', weights:[400], source:'fixture', license:'fixture license', digest:'sha256:' + byteDigest(bytes) });
  writeProjectConfigAtomic(configPath, { actions:{}, fonts:{ faces:{ 'One Page Fixture/400':{ cn:'cn', en:'en' } },
    resources:{ cn:font('cn.otf', baseFont), en:font('en.otf', englishFont) } } });
  writeFileSync(join(dirname(configPath), 'cn.otf'), baseFont);
  writeFileSync(join(dirname(configPath), 'en.otf'), englishFont);
  const l10nSnapshot = join(root, 'translations.json');
  writeFileSync(l10nSnapshot, JSON.stringify({ source:{ range:'fixture!A1:B2' }, values:[['简中','英语'],['首页','Home']] }));
  engine.stages = { A:{ ...scopeOptions, shownFp:waiting.details.fingerprintPrefix, confirmQuote:'合成测试确认', confirmSource:'test' },
    B2:{ l10nSnapshot, fontDiscovery:{ directories:[] } }, C1:{ runDir:join(root, 'c1') }, C2:{ runDir:join(root, 'c2') } };
  const untilC3 = await runAutoOnePage(engine, local);
  assert.equal(untilC3.step, 'C3', JSON.stringify(untilC3));
  const state = JSON.parse(readFileSync(join(stateDir, 'auto-onepage.json'), 'utf8'));
  const byStep = (step) => state.receipts.find((entry) => entry.step === step);
  const [scopeEntry, b3Entry, c1Entry, c2Entry] = ['A','B3','C1','C2'].map(byStep);
  const b3 = { pack:dirname(b3Entry.path), version:b3Entry.version, scopeVersion:scopeEntry.version };
  const upstream = { pack:b3.pack, expectVersion:b3.version, scopeVersion:b3.scopeVersion, consumerContract:HANDOFF_CONSUMER };
  const assets = { assetsPack:dirname(c1Entry.path), assetsVersion:c1Entry.version,
    assetsSha256:JSON.parse(readFileSync(c1Entry.path, 'utf8')).output.digest };
  const c2 = { pack:dirname(c2Entry.path), version:c2Entry.version };
  const meta = JSON.parse(readFileSync(join(c2.pack, 'c2-build-meta.json'), 'utf8'));
  const viewport = { width:1280, height:720 };
  const refs = join(root, 'refs');
  mkdirSync(refs);
  const refPng = execFileSync(pillowPython(), ['-B', '-c',
    'from PIL import Image; import sys; image=Image.new("RGB",(1280,720),"#0a0b10"); image.save(sys.stdout.buffer,"PNG")']);
  writeFileSync(join(refs, 'screen-0.png'), refPng);
  const screens = [{ end:'pc', nodeId:section.id, viewport, path:'screen-0.png', sha256:byteDigest(refPng) }];
  const index = Buffer.from(JSON.stringify({ schema:'onepage-pixel-reference/v1', baseLanguage:meta.baseLanguage,
    scopeVersion:meta.scopeVersion, b3Digest:meta.b3.digest, screens }));
  const references = join(refs, 'index.json');
  writeFileSync(references, index);
  const out = join(root, 'c3');
  mkdirSync(out);
  const checked = await runCCheck({ ...upstream, handoffPack:b3.pack, pack:c2.pack, expectVersion:meta.version, out,
    references, referencesSha256:byteDigest(index) });
  assert.equal(checked.status, 'pass', JSON.stringify(checked.rounds?.[0]?.problems ?? checked));
  const approvalInput = { check:join(checked.rounds[0].root, 'stage-record.json'), pagePack:c2.pack, pageVersion:meta.version,
    checkVersion:checked.rounds[0].version, scopeVersion:b3.scopeVersion };
  const acceptance = inspectAcceptance(approvalInput);
  const confirmation = join(root, 'confirmation.json');
  const confirmationBytes = Buffer.from(JSON.stringify({ schema:'onepage-d-dialogue-confirmation/v1',
    designer:'合成夹具', basis:'仅用于测试', fingerprint:acceptance.fingerprint }));
  writeFileSync(confirmation, confirmationBytes);
  const approvalRoot = join(root, 'approval');
  mkdirSync(approvalRoot);
  const approved = approve({ ...approvalInput, output:join(approvalRoot, 'approved'), confirmation, confirmationSha256:byteDigest(confirmationBytes) });
  const eInputs = { ...approvalInput, ...assets, approval:approved.record, approvalVersion:approved.version,
    handoffPack:b3.pack, handoffVersion:b3.version, consumerContract:HANDOFF_CONSUMER, runDir:join(root, 'e'),
    fetchImpl, tokenValue, python:pillowPython() };
  const built = await runEBuild(eInputs);
  return { built, meta, section, root };
}

test('gw10 R1: 默认 runEBuild 在当前屏已登记 missingImages 时仍发布预览包，正式核验仍严格拒缺图',
  { skip: skipWithoutPlaywright(), timeout: browserCaseMs }, async (context) => {
    const { built, meta } = await buildDefaultE(context);
    assert.equal(built.result, 'pass', JSON.stringify(built));
    const enHtml = readFileSync(join(built.pack, 'page/en.html'), 'utf8');
    assert.match(enHtml, /<img[^>]*data-locale-image="missing"/);
    assert.match(enHtml, /<img[^>]*data-untranslated-image/);
    const guide = JSON.parse(readFileSync(join(built.pack, 'locale-guide.json'), 'utf8'));
    assert.ok(Array.isArray(guide.en?.missingImages) && guide.en.missingImages.length >= 1, JSON.stringify(guide.en));
    const entry = guide.en.missingImages[0];
    const imageNode = meta.nodes.find((row) => row.end === 'pc' && row.nodeId === '10:9');
    assert.ok(imageNode, 'C2 清单应有缺图节点 trace');
    assert.equal(entry.id, imageNode.domId);
    assert.ok(enHtml.includes('id="' + entry.id + '"'), '导览条目的 domId 应对应预览页缺图锚点');
    const { browser } = await launchChromium();
    try {
      await assert.rejects(
        measureLocale(browser, join(built.pack, 'page'), { lang:'en', tag:'en', rows:[], excluded:[] }, { ends:['pc'], nodes:[] }),
        /外语图不可见或未加载.*缺切图占位/);
    } finally { await browser.close(); }
  });

test('gw10 R1: 预览核验只放行精确登记的缺图占位，未登记或错配身份仍拦',
  { skip: skipWithoutPlaywright(), timeout: browserCaseMs }, async (context) => {
    const root = mkdtempSync(join(tmpdir(), 'gw10-r1-allow-'));
    const prefix = join(tmpdir(), 'gw10-r1-allow-');
    context.after(() => {
      assert.ok(root.startsWith(prefix) && root.length > prefix.length, '隔离根路径断言：' + root);
      rmSync(root, { recursive: true, force: true });
    });
    const { browser } = await launchChromium();
    try {
      await mountMissingLocaleImage(browser, root);
      const strict = /外语图不可见或未加载.*缺切图占位/;
      await assert.rejects(measureLocale(browser, root, measuredLocale, measuredMeta), strict);
      const allowed = await measureLocale(browser, root, measuredLocale, measuredMeta, null,
        { previewMissingImages: [{ end:'pc', id:'logo', nodeId:'10:9', screen:'10:2' }] });
      assert.ok(allowed.length > 0);
      await assert.rejects(measureLocale(browser, root, measuredLocale, measuredMeta, null,
        { previewMissingImages: [{ end:'pc', id:'other', nodeId:'10:9', screen:'10:2' }] }), strict);
      await assert.rejects(measureLocale(browser, root, measuredLocale, measuredMeta, null,
        { previewMissingImages: [{ end:'mobile', id:'logo', nodeId:'10:9', screen:'10:2' }] }), strict);
      const mod = await import('../src/e-multilang/e-check.mjs');
      assert.equal(mod.judgeLocaleImages([{ id:'placeholder', untranslatedImage:true, loaded:true, width:400, height:100,
        visible:true, src:'', previewMissing:true }]).ok, true);
      assert.equal(mod.judgeLocaleImages([{ id:'not-loaded', untranslatedImage:false, loaded:false, width:400, height:100,
        visible:true, src:'assets/x.webp', previewMissing:true }]).ok, false);
    } finally { await browser.close(); }
  });

// gw #10 PR432 B1：真实 compileOnePage → allNodesOf 扁平清单（根无 children），目标变体把
// IMAGE/FIT 写在子层 RECTANGLE；默认 runEBuild 必须从同端同 scope 的目标子树取到 FIT，
// 400×100 对 800×120 按 contain 重采样；FILL 与缺省仍按严格 1% 拦断。
function imageDims(path) {
  return execFileSync(pillowPython(), ['-B', '-c',
    'from PIL import Image; import sys; im=Image.open(sys.argv[1]); print(im.width, im.height)', path]).toString().trim();
}

test('gw10 PR432 B1: 扁平清单子层 IMAGE/FIT 经真实编译与默认 runEBuild 按 FIT contain 重采样',
  { skip: skipWithoutPlaywright(), timeout: browserCaseMs }, async (context) => {
    const { built } = await buildDefaultE(context, { enImage:'fit' });
    assert.equal(built.result, 'pass', JSON.stringify(built));
    const enHtml = readFileSync(join(built.pack, 'page/en.html'), 'utf8');
    const resampled = enHtml.match(/assets\/rs-[0-9a-f]+\.webp/)?.[0];
    assert.ok(resampled, 'en 页必须引用按 FIT contain 重采样的产物');
    assert.equal(imageDims(join(built.pack, 'page', resampled)), '400 100');
    const manifest = JSON.parse(readFileSync(join(built.pack, 'e-manifest.json'), 'utf8'));
    assert.ok(JSON.stringify(manifest).includes('"scaleMode":"FIT"') && JSON.stringify(manifest).includes('"fit":"contain"'),
      'E 清单应记录 FIT contain 重采样元数据');
  });

test('gw10 PR432 B1: 子层 IMAGE/FILL 与缺省 FILL 超 1% 仍严格拦断',
  { skip: skipWithoutPlaywright(), timeout: browserCaseMs }, async (context) => {
    for (const enImage of ['fill', 'default']) {
      const { built } = await buildDefaultE(context, { enImage });
      assert.equal(built.result, 'stopped', enImage + ' 必须拦断：' + JSON.stringify(built));
      assert.match(String(built.reason ?? ''), /外语图尺寸或比例与已批准布局不符/, enImage + '：' + String(built.reason));
    }
  });

// gw #10 PR432 复审 R1：隐藏节点/隐藏父组里的备用 IMAGE fill（node visible:false 但
// fill.visible:true）带 why=invisible，不得参与生产 scaleMode 取值；可见层仍可见。
test('gw10 PR432 R1: 隐藏 FIT 备用层或隐藏父组在可见 FILL 前仍按可见 FILL 严格拦断',
  { skip: skipWithoutPlaywright(), timeout: browserCaseMs }, async (context) => {
    for (const enImage of ['hidden-fit-before-fill', 'hidden-group-fit-before-fill']) {
      const { built } = await buildDefaultE(context, { enImage });
      assert.equal(built.result, 'stopped', enImage + ' 必须按可见 FILL 拦断：' + JSON.stringify(built));
      assert.match(String(built.reason ?? ''), /外语图尺寸或比例与已批准布局不符/, enImage + '：' + String(built.reason));
    }
  });

test('gw10 PR432 R1: 隐藏 FILL 备用层或隐藏父组在可见 FIT 前仍按可见 FIT contain 重采样',
  { skip: skipWithoutPlaywright(), timeout: browserCaseMs }, async (context) => {
    for (const enImage of ['hidden-fill-before-fit', 'hidden-group-fill-before-fit']) {
      const { built } = await buildDefaultE(context, { enImage });
      assert.equal(built.result, 'pass', enImage + ' 必须按可见 FIT 通过：' + JSON.stringify(built));
      const enHtml = readFileSync(join(built.pack, 'page/en.html'), 'utf8');
      const resampled = enHtml.match(/assets\/rs-[0-9a-f]+\.webp/)?.[0];
      assert.ok(resampled, enImage + ' 必须引用 FIT contain 重采样产物');
      assert.equal(imageDims(join(built.pack, 'page', resampled)), '400 100');
    }
  });

// gw #10 PR432 B2：可见宿主内 img[data-locale-image="replaced"] 永久无 src（只有 data-src 或
// 两者都无）会被生成页真实 .is-enhanced img:not([src]) 藏成 visibility:hidden；默认
// measureLocale 必须拦下，真隐藏放行；预览只豁免已登记缺图，不能豁免 replaced。
async function mountReplacedImagePage(browser, root, { mode = 'data-src', hostAttr = '' } = {}) {
  const probe = await browser.newPage();
  let html;
  try {
    const source = '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><script src="js/config.js" defer></script></head><body>'
      + '<div data-device="pc"><section class="screen is-current" data-screen="one" id="pc-screen">'
      + '<div id="logo" class="host" style="position:relative;width:400px;height:100px"' + hostAttr + '>'
      + '<img class="art" data-src="assets/logo-en.webp" alt="" style="width:400px;height:100px"></div>'
      + '</section></div></body></html>';
    html = await localeHtml(probe, source, { tag:'en', lang:'en', rows:[],
      images:[{ id:'logo', asset:'assets/logo-en.webp', replacement:'assets/logo-en-replaced.webp' }] }, 'zh-CN');
  } finally { await probe.close(); }
  const imageTag = html.match(/<img[^>]*>/)?.[0] ?? '';
  assert.match(imageTag, /data-locale-image="replaced"/);
  assert.doesNotMatch(imageTag, /\ssrc=/);
  if (mode === 'none') html = html.replace(imageTag, imageTag.replace(/\sdata-src="[^"]*"/, ''));
  if (mode === 'with-src') html = html.replace(imageTag, imageTag.replace(/\sdata-src="[^"]*"/, ' src="assets/logo.png"'));
  const finalHtml = html
    .replace('<head>', '<head><style>' + generatedPageStyles() + '</style>')
    .replace('<html lang="en">', '<html lang="en" class="is-enhanced">');
  mkdirSync(join(root, 'js'), { recursive: true });
  writeFileSync(join(root, 'en.html'), finalHtml);
  writeFileSync(join(root, 'js/config-en.js'), 'window.OnePageConfig={language:"en",actions:{},bindings:{}};');
  if (mode === 'with-src') {
    mkdirSync(join(root, 'assets'), { recursive: true });
    writeFileSync(join(root, 'assets/logo.png'), master(400, 100));
  }
}

test('gw10 PR432 B2: 可见宿主 replaced 永久无 src 必须被默认 measureLocale 拦断，真隐藏与有源放行',
  { skip: skipWithoutPlaywright(), timeout: browserCaseMs }, async (context) => {
    const { browser } = await launchChromium();
    const openRoot = (tag) => {
      const root = mkdtempSync(join(tmpdir(), 'gw10-pr432-b2-'));
      const prefix = join(tmpdir(), 'gw10-pr432-b2-');
      context.after(() => {
        assert.ok(root.startsWith(prefix) && root.length > prefix.length, '隔离根路径断言：' + root);
        rmSync(root, { recursive: true, force: true });
      });
      return root;
    };
    try {
      for (const [mode, pattern] of [['data-src', /外语图未加载或解码失败/], ['none', /外语图缺图片地址/]]) {
        const root = openRoot(mode);
        await mountReplacedImagePage(browser, root, { mode });
        await assert.rejects(measureLocale(browser, root, measuredLocale, measuredMeta), pattern, mode + ' 默认严格必须拦');
        await assert.rejects(measureLocale(browser, root, measuredLocale, measuredMeta, null,
          { previewMissingImages: [{ end:'pc', id:'logo', nodeId:'10:9', screen:'10:2' }] }), pattern, mode + ' 预览也不能豁免 replaced');
      }
      const hidden = openRoot('hidden');
      await mountReplacedImagePage(browser, hidden, { mode:'data-src', hostAttr:' hidden' });
      assert.ok((await measureLocale(browser, hidden, measuredLocale, measuredMeta)).length > 0, '真隐藏宿主必须放行');
      const sourced = openRoot('src');
      await mountReplacedImagePage(browser, sourced, { mode:'with-src' });
      assert.ok((await measureLocale(browser, sourced, measuredLocale, measuredMeta)).length > 0, '有 src 正常图必须放行（不扩修原 P2）');
    } finally { await browser.close(); }
  });
