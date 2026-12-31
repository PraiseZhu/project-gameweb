import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { pillowPython } from './helpers/python.mjs';
import { skipWithoutPlaywright } from './helpers/env.mjs';
import { browserCaseMs } from './browser-test-budget.mjs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { buildPage } from '../src/c-page-render.mjs';
import { localeHtml } from '../src/e-multilang/locale-html.mjs';
import { measureLocale } from '../src/e-multilang/e-check.mjs';
import { verifyLocaleImage } from '../src/e-multilang/e-build.mjs';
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
