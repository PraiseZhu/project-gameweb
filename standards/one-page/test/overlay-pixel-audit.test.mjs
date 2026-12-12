import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { combineSkip, loadPngClass, skipWithoutPlaywright, skipWithoutPngjs } from './helpers/env.mjs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { overlayCases, overlayViewport, REFERENCE_VIEWPORTS } from '../src/c-check/pixel-scope.mjs';
import { compositeOverlayReference, overlayPlacement } from '../src/c-check/overlay-reference.mjs';
import { auditOverlayReference } from '../src/c-check/browser-audit.mjs';
import { compareOnePage } from '../../stop1-figma-pixel/tool/src/one-page-pixel.mjs';
import { observed, finding } from '../src/c-check/static-audit.mjs';

// issue #251：C3 弹窗内部像素核验回归集。
// - overlayCases：可打开弹窗清单由集中配置 open-modal 动作权威推导（含 langTargets 分流）；
// - compositeOverlayReference：遮罩/实底/alpha 合成数学锁定；
// - 合成弹窗端到端：缺底图、错位、懒加载未完成都必须 fail，健康页必须 pass。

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

// —— 纯逻辑：overlayCases 推导 ——

test('issue#251 overlayCases：open-modal targets 与 langTargets 分流目标全部入清单', () => {
  const meta = { nodes: [
    { role: 'sec', domId: 'sec-a', end: 'pc', nodeId: '1:1', designBox: { x: 0, y: 0, w: 3840, h: 2160 } },
    { role: 'modal', domId: 'modal-cn', end: 'pc', nodeId: '2:1', designBox: { x: 0, y: 0, w: 3840, h: 2160 } },
    { role: 'modal', domId: 'modal-tw', end: 'pc', nodeId: '2:2', designBox: { x: 0, y: 0, w: 3840, h: 2160 } },
    { role: 'modal', domId: 'modal-en', end: 'pc', nodeId: '2:3', designBox: { x: 0, y: 0, w: 3840, h: 2160 } },
    { role: 'modal', domId: 'modal-plain', end: 'mobile', nodeId: '2:4', designBox: { x: 0, y: 0, w: 750, h: 1334 } },
    // 没有任何动作指向的弹窗不验（不是可打开弹窗）。
    { role: 'modal', domId: 'modal-orphan', end: 'pc', nodeId: '2:9', designBox: { x: 0, y: 0, w: 3840, h: 2160 } },
  ] };
  // 真实形态（照真稿 config）：分流按钮的 langTargets 覆盖海外语言，targets[0] 是基础语言弹窗。
  const config = { language: 'cn', actions: {
    'btn-open': { type: 'open-modal', targets: ['modal-cn'], langTargets: { tw: 'modal-tw', en: 'modal-en' } },
    'btn-plain': { type: 'open-modal', targets: ['modal-plain'] },
    'btn-link': { type: 'open-link', targets: [] },
  } };
  const rows = overlayCases(meta, config);
  assert.deepEqual(rows.map((row) => row.overlayId).sort(), ['modal-cn', 'modal-en', 'modal-plain', 'modal-tw']);
  const cn = rows.find((row) => row.overlayId === 'modal-cn');
  assert.deepEqual(cn.languages, ['direct']);
  assert.equal(cn.verifyIn, 'current-or-direct');
  const tw = rows.find((row) => row.overlayId === 'modal-tw');
  assert.deepEqual(tw.languages, ['tw']);
  assert.equal(tw.verifyIn, 'foreign-target', '不在当前语言开放的弹窗标记为分流目标——仍要验，不得跳过');
  const mobile = rows.find((row) => row.overlayId === 'modal-plain');
  assert.equal(mobile.end, 'mobile');
  // PC 与手机分开出图：视口按端别缩放。
  const vpc = overlayViewport(cn, REFERENCE_VIEWPORTS);
  assert.deepEqual(vpc, { width: 1920, height: 1080 });
  const vm = overlayViewport(mobile, REFERENCE_VIEWPORTS);
  assert.deepEqual(vm, { width: 750, height: Math.round(1334 * 1) });
});

test('issue#251 overlayCases：菜单面板与非 modal 目标不入清单；无动作时报空', () => {
  const meta = { nodes: [
    { role: 'modal', domId: 'modal-a', end: 'pc', nodeId: '2:1', designBox: { x: 0, y: 0, w: 3840, h: 2160 } },
  ] };
  assert.deepEqual(overlayCases(meta, {}), []);
  assert.deepEqual(overlayCases(meta, null), []);
  const config = { language: 'cn', actions: { 'btn-x': { type: 'open-modal', targets: ['modal-missing'] } } };
  assert.deepEqual(overlayCases(meta, config), [], 'targets 指向不存在的节点不得造出假核验目标');
});

// —— 纯逻辑：合成数学 ——

test('issue#251 composite：非全屏=底层乘0.4遮罩，全屏=实底 #0a0b10，alpha over 合成', { skip: skipWithoutPngjs() }, () => {
  const viewport = { width: 4, height: 2 };
  // 底层纯白页面。
  const base = makePng(4, 2, () => [255, 255, 255, 255]);
  // 弹窗参考：左半不透明红，右半 50% alpha 蓝，最后一列全透明。
  const overlay = makePng(4, 2, (x) => {
    if (x === 3) return [0, 0, 0, 0];
    if (x < 2) return [200, 30, 40, 255];
    return [0, 0, 255, 128];
  });
  const out = PNG.sync.read(compositeOverlayReference({ baseScreenshot: base, overlayPng: overlay,
    placement: { x: 0, y: 0 }, viewport, fullscreen: false }));
  const px = (x, y) => [...out.data.subarray((y * 4 + x) * 4, (y * 4 + x) * 4 + 4)];
  assert.deepEqual(px(0, 0), [200, 30, 40, 255], '不透明区直接覆盖');
  const dimmed = Math.round(255 * 0.4);
  const halfBlue = [Math.round(0 * (128 / 255) + dimmed * (1 - 128 / 255)), Math.round(dimmed * (1 - 128 / 255)), Math.round(255 * (128 / 255) + dimmed * (1 - 128 / 255))];
  assert.deepEqual(px(2, 0).slice(0, 3), halfBlue, '半透明区 over 遮罩后的底层');
  assert.deepEqual(px(3, 0).slice(0, 3), [dimmed, dimmed, dimmed], '全透明区只剩遮罩后的底层页面');
  const full = PNG.sync.read(compositeOverlayReference({ baseScreenshot: null, overlayPng: overlay,
    placement: { x: 0, y: 0 }, viewport, fullscreen: true }));
  const fpx = (x, y) => [...full.data.subarray((y * 4 + x) * 4, (y * 4 + x) * 4 + 4)];
  assert.deepEqual(fpx(3, 0).slice(0, 3), [0x0a, 0x0b, 0x10], '全屏弹窗透明区是实底，不看底层页面');
  assert.deepEqual(overlayPlacement({ frameWidth: 100, frameHeight: 60, viewport: { width: 200, height: 200 }, fullscreen: false }), { x: 50, y: 70 });
  assert.deepEqual(overlayPlacement({ frameWidth: 200, frameHeight: 200, viewport: { width: 200, height: 200 }, fullscreen: true }), { x: 0, y: 0 });
  assert.throws(() => compositeOverlayReference({ baseScreenshot: base, overlayPng: overlay,
    placement: { x: 3, y: 0 }, viewport, fullscreen: false }), /越出视口/);
});

// —— 浏览器端到端：合成弹窗页 ——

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

function overlayDom({ art = 'half-red.png', artStyle = 'left:0;top:0;width:200px;height:300px', dataSrc = true } = {}) {
  const img = art === null ? ''
    : '<img class="art" alt="" style="position:absolute;' + artStyle + '" ' + (dataSrc ? 'data-src="' + art + '"' : 'src="' + art + '"') + '>';
  return '<div id="modal-x" class="overlay" data-overlay data-dismiss-backdrop hidden inert role="dialog" aria-modal="true" tabindex="-1"'
    + ' style="--overlay-width:400px;--overlay-height:300px">'
    + '<div class="overlay-content" data-overlay-content><div class="overlay-layout">'
    + '<div class="module" style="position:absolute;inset:0">' + img + '</div>'
    + '</div></div></div>';
}

function serveSynthetic(t, { artBytes, dom, extraRoutes = {} }) {
  const html = '<!doctype html><html><head><meta charset="utf-8"><style>' + overlayPageCss() + '</style></head><body>'
    + '<main data-device="pc"><section data-screen="1" id="sec-one" class="screen" style="width:400px;height:300px;position:relative">'
    + '<p style="margin:0">base page</p>'
    + '</section>' + dom + '</main>'
    + '<script>window.OnePageConfig={language:"cn",actions:{"btn-open":{type:"open-modal",targets:["modal-x"]}},components:{},bindings:{}};</script>'
    + '</body></html>';
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (extraRoutes[url.pathname]) return extraRoutes[url.pathname](req, res);
    if (url.pathname === '/half-red.png' && artBytes) {
      res.writeHead(200, { 'Content-Type': 'image/png' });
      return res.end(artBytes);
    }
    if (url.pathname === '/' || url.pathname === '/cn.html') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end(html);
    }
    res.writeHead(404);
    res.end('not found');
  });
  t.after(() => server.close());
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

// 参考图：左半不透明红（200x300），右半全透明——与页面 DOM 结构一一对应。
function referencePng() {
  return makePng(WIDTH, HEIGHT, (x) => (x < 200 ? [...RED, 255] : [0, 0, 0, 0]));
}

function overlayRefFixture() {
  const reference = referencePng();
  return {
    end: 'pc', overlayId: 'modal-x', nodeId: '2:1', caseId: 'overlay',
    viewport: { width: WIDTH, height: HEIGHT }, frameWidth: WIDTH, frameHeight: HEIGHT,
    languages: ['direct'], verifyIn: 'current-or-direct',
    reference, sha256: createHash('sha256').update(reference).digest('hex'),
  };
}

const metaFixture = { nodes: [
  { role: 'sec', domId: 'sec-one', end: 'pc', nodeId: '1:1', designBox: { x: 0, y: 0, w: 3840, h: 2160 } },
  { role: 'modal', domId: 'modal-x', end: 'pc', nodeId: '2:1', designBox: { x: 0, y: 0, w: 3840, h: 2160 }, ancestors: [] },
] };

async function runOverlayAudit(t, { dom, artBytes, extraRoutes }) {
  const { runtime } = await import('../src/c-page-runtime.mjs');
  const server = await serveSynthetic(t, { artBytes, dom, extraRoutes });
  const { browser } = await launchChromium();
  t.after(async () => { await browser.close(); });
  const dir = mkdtempSync(join(tmpdir(), 'onepage-overlay-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const port = server.address().port;
  const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  await page.goto('http://127.0.0.1:' + port + '/cn.html?qa=1', { waitUntil: 'load' });
  await page.evaluate((src) => { eval(src); }, '(' + runtime.toString() + ')();');
  const results = [];
  const screenshots = [];
  const add = (check, key, ok, detail) => results.push(observed(check, key, ok, detail));
  let sequence = 0;
  const capture = async (item, screenshot, readiness, diagnostics) => {
    const write = (name, bytes) => {
      const rel = 'shot-' + sequence + '-' + name;
      writeFileSync(join(dir, rel), bytes);
      return rel;
    };
    sequence += 1;
    const outcomes = await compareOnePage({ reference: item.reference, screenshot, region: null,
      referenceSha256: item.sha256, viewport: item.viewport, binding: createHash('sha256').update('test-binding').digest('hex'),
      textMasks: [], write });
    return [{ ...outcomes, domId: item.domId, caseId: item.caseId, screenId: item.domId, viewport: item.viewport, region: null, ready: readiness }];
  };
  await auditOverlayReference({ page, context, overlayRef: overlayRefFixture(), hostScreen: metaFixture.nodes[0], meta: metaFixture,
    chromium: 'test', capture, add, screenshots, results });
  return { results, screenshots, page, context };
}

const skipBrowser = combineSkip(skipWithoutPlaywright(), skipWithoutPngjs());

test('issue#251 弹窗核验：健康合成页通过（像素一致、懒加载等齐、几何命中）', { skip: skipBrowser }, async (t) => {
  const artBytes = makePng(4, 4, () => [...RED, 255]);
  const { results, screenshots, context } = await runOverlayAudit(t, { dom: overlayDom(), artBytes });
  await context.close();
  const geometry = results.find((row) => row.target.endsWith(':geometry'));
  assert.ok(geometry, '应有几何核验');
  assert.equal(geometry.status, 'pass', JSON.stringify(geometry.detail));
  assert.ok(screenshots.length >= 1, '应产出像素比对');
  const pixel = screenshots[0];
  assert.equal(pixel.status, 'pass', '健康页像素必须一致：diff=' + pixel.differingPixels + '/' + pixel.effectivePixels);
});

test('issue#251 弹窗核验：缺底图必须 fail（不能静默当通过）', { skip: skipBrowser }, async (t) => {
  const artBytes = makePng(4, 4, () => [...RED, 255]);
  // 坏页：弹窗内容里底图整个缺失（渲染漏画）。
  const { results, screenshots, context } = await runOverlayAudit(t, { dom: overlayDom({ art: null }), artBytes });
  await context.close();
  assert.ok(screenshots.length >= 1, '像素比对应发生（几何通过）');
  assert.equal(screenshots[0].status, 'fail', '缺底图必须像素 fail');
  const row = results.find((item) => item.target.includes(':overlay'));
  assert.ok(results.some((item) => item.check === 'D04'), '应有 D04 出账');
});

test('issue#251 弹窗核验：内容错位必须 fail', { skip: skipBrowser }, async (t) => {
  const artBytes = makePng(4, 4, () => [...RED, 255]);
  // 坏页：底图右移 24px。
  const { results, screenshots, context } = await runOverlayAudit(t, { dom: overlayDom({ artStyle: 'left:24px;top:0;width:200px;height:300px' }), artBytes });
  await context.close();
  assert.ok(screenshots.length >= 1);
  assert.equal(screenshots[0].status, 'fail', '错位必须像素 fail');
});

test('issue#251 弹窗核验：懒加载未完成必须 fail（不拿未就绪截屏当通过）', { skip: skipBrowser }, async (t) => {
  // 坏页：底图 src 指向 404——图片永远解码失败。
  const { results, screenshots, context } = await runOverlayAudit(t, { dom: overlayDom({ art: 'missing.png' }), artBytes: null });
  await context.close();
  const lazy = results.find((row) => row.target.endsWith(':lazy'));
  assert.ok(lazy, '应有懒加载核验出账：' + JSON.stringify(results.map((row) => row.target)));
  assert.equal(lazy.status, 'fail');
  assert.equal(screenshots.length, 0, '懒加载未完成不得进入像素比对');
});

test('issue#251 弹窗核验：弹层打不开必须 fail', { skip: skipBrowser }, async (t) => {
  // 坏页：DOM 里没有 modal-x 节点，openOverlay 无操作。
  const { results, screenshots, context } = await runOverlayAudit(t, { dom: '', artBytes: null });
  await context.close();
  const open = results.find((row) => row.target.endsWith(':open')) ?? results.find((row) => row.target.includes('modal-x'));
  assert.ok(open, '应有开层核验出账');
  assert.notEqual(open.status, 'pass', '打不开的弹窗绝不能通过');
  assert.equal(screenshots.length, 0);
});
