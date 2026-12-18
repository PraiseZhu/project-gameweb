import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { collectVectorManifest, vectorMarkupPainted } from '../src/c-page-render.mjs';
import { collectModalAcceptancePlan, judgeCloseOwnSize, judgeModalAcceptance, judgeVectorCoverage } from '../src/c-check/overlay-reference.mjs';
import { probeModalEntry, readVectorFacts } from '../src/c-check/browser-audit.mjs';
import { skipWithoutPlaywright } from './helpers/env.mjs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';

const box = { x: 0, y: 0, w: 24, h: 24 };

function vectorNode(id, extra = {}) {
  return {
    id, type: 'VECTOR', scope: 'page', parentId: 'sec', visible: true,
    parentBox: box, localSize: { w: 24, h: 24 },
    style: { fills: [{ type: 'SOLID', color: { r: 0, g: 0, b: 0 }, opacity: 1, visible: true }] },
    fillGeometry: [{ path: 'M0 0L24 0L24 24L0 24Z', windingRule: 'NONZERO' }],
    ...extra,
  };
}

test('弹窗清单覆盖全部 open-modal 与 @go，不按名字过滤', () => {
  const meta = { nodes: [
    { role: 'sec', domId: 'sec', end: 'pc', nodeId: 's' },
    { role: 'btn', domId: 'open-a', end: 'pc', nodeId: 'b1', module: 's', ancestors: [] },
    { role: 'btn', domId: 'open-b', end: 'pc', nodeId: 'b2', module: 's', ancestors: ['modal-a'] },
    { role: 'modal', domId: 'modal-odd-name', end: 'pc', nodeId: 'modal-a', name: 'modal/很冷门的名字' },
    { role: 'modal', domId: 'modal-child', end: 'pc', nodeId: 'modal-b', name: 'modal/子' },
  ] };
  const config = { language: 'cn', actions: {
    'open-a': { type: 'open-modal', targets: ['modal-odd-name'], langTargets: { en: 'modal-en' } },
    'open-b': { type: 'open-modal', targets: ['modal-child'] },
    'go-only': { type: 'open-link', targets: [] },
  } };
  const plan = collectModalAcceptancePlan(meta, config, [
    { end: 'pc', contract: { binding: 'btn/冷门@go=modal/没有登记的窗' } },
  ]);
  const ids = plan.map((row) => row.declaredModalId).filter(Boolean);
  assert.ok(ids.includes('modal-en'), '分流目标即使当前语言不打开也必须留在清单里');
  assert.equal(plan.find((row) => row.declaredModalId === 'modal-en').deferred, true);
  assert.equal(plan.find((row) => row.openerDomId === 'open-a' && row.expectClosed).expectClosed, true, '当前语言未命中 langTargets 时点击不得开窗');
  assert.ok(ids.includes('modal-child'));
  assert.ok(ids.includes('modal/没有登记的窗'), '名字再冷门也必须入清单');
  assert.equal(plan.find((row) => row.modalId === 'modal-child').nestedParentDomId, 'modal-odd-name');
  assert.equal(plan.some((row) => row.modalId === 'go-only'), false);
  assert.deepEqual(judgeModalAcceptance({ plan: { expectClosed: true }, openedModalId: 'modal-b' }), ['unexpected-open']);
  assert.deepEqual(judgeModalAcceptance({ plan: { deferred: true }, openedModalId: null }), []);
});

test('弹窗判定：错窗、残留、嵌套、切端丢失必红，健康实测必绿', () => {
  const plan = { modalId: 'modal-a', nestedParentDomId: 'modal-parent', missingModal: false };
  const healthy = {
    plan, hit: true, openedModalId: 'modal-a', scrimAlpha: 0.6, fullscreen: false, layered: true,
    closeOwnSize: { layoutScale: 0.5, closeScale: 1, closeInsideLayout: false },
    close: { hasControl: true, closed: true, residual: { hidden: true, visible: false, locked: false } },
    escape: { closed: true, residual: { hidden: true, visible: false, locked: false } },
    backdropDismiss: { applicable: true, closed: true, residual: { hidden: true, visible: false, locked: false } },
    nested: { parentOpen: true, childOpen: true, childAbove: true },
    scroll: { needed: true, scrolled: true },
    resize: { open: true },
    switchEnd: { applicable: true, open: true },
    switchLanguage: { applicable: true, open: true },
  };
  assert.deepEqual(judgeModalAcceptance(healthy), []);
  assert.ok(judgeModalAcceptance({ ...healthy, openedModalId: 'modal-b' }).includes('wrong-modal'));
  assert.ok(judgeModalAcceptance({ ...healthy, escape: { closed: true, residual: { hidden: true, visible: false, locked: true } } }).includes('escape'));
  assert.ok(judgeModalAcceptance({ ...healthy, nested: { parentOpen: true, childOpen: false, childAbove: false } }).includes('nested'));
  assert.ok(judgeModalAcceptance({ ...healthy, resize: { open: false } }).includes('resize-lost'));
  assert.ok(judgeModalAcceptance({ ...healthy, switchEnd: { applicable: true, open: false } }).includes('switch-end-lost'));
  assert.ok(judgeModalAcceptance({ ...healthy, switchLanguage: { applicable: true, open: false } }).includes('switch-language-lost'));
  assert.ok(judgeModalAcceptance({ ...healthy, close: { hasControl: true, closed: false, residual: { hidden: false, visible: true, locked: true } } }).includes('close-button'));
  assert.ok(judgeModalAcceptance({ ...healthy, scrimAlpha: 0.2 }).includes('scrim'));
  assert.ok(judgeModalAcceptance({ ...healthy, layered: false }).includes('content-backdrop-flattened'));
  assert.deepEqual(judgeCloseOwnSize({ layoutScale: 0.5, closeScale: 0.5, closeInsideLayout: true }), ['close-inside-scaled-layer', 'close-scaled-with-modal']);
});

test('矢量清单递归收录填充与纯描边，缺笔墨或透明空画布必红', () => {
  const stroke = vectorNode('tick', {
    parentId: 'modal',
    style: { fills: [], strokeWeight: 2, strokeColor: { r: 0, g: 0, b: 0 } },
    fillGeometry: [],
    strokeGeometry: [{ path: 'M2 12L10 20L22 4', windingRule: 'NONZERO' }],
  });
  const plus = vectorNode('plus', { parentId: 'modal' });
  const divider = vectorNode('line', {
    parentId: 'sec',
    style: { fills: [], strokeWeight: 1, strokeColor: { r: 1, g: 1, b: 1 } },
    fillGeometry: [],
    strokeGeometry: [],
    parentBox: { x: 0, y: 10, w: 40, h: 1 },
    localSize: { w: 40, h: 1 },
  });
  const nodes = [
    { id: 'sec', role: 'sec', scope: 'page', type: 'FRAME', parentBox: { x: 0, y: 0, w: 100, h: 100 } },
    { id: 'modal', role: 'modal', scope: 'page', name: 'modal/条款', type: 'FRAME', parentBox: { x: 0, y: 0, w: 80, h: 80 } },
    stroke, plus, divider,
  ];
  const manifest = collectVectorManifest(nodes, { end: 'pc', language: 'cn' });
  assert.deepEqual(manifest.map((row) => row.nodeId).sort(), ['line', 'plus', 'tick']);
  assert.equal(manifest.find((row) => row.nodeId === 'tick').geometry, 'stroke');
  assert.equal(manifest.find((row) => row.nodeId === 'tick').output, 'inline-svg');
  assert.equal(manifest.find((row) => row.nodeId === 'tick').modalId, 'modal');
  assert.equal(manifest.find((row) => row.nodeId === 'line').modalId, null);
  assert.equal(vectorMarkupPainted('<svg><path fill="none"></path></svg>'), false);
  assert.equal(vectorMarkupPainted('<svg><path fill="rgba(0,0,0,0)"></path></svg>'), false);
  const empty = { ...manifest.find((row) => row.nodeId === 'tick'), nonempty: false, output: 'missing' };
  assert.ok(judgeVectorCoverage([empty], [{ nodeId: 'tick', present: true, transparent: true, visible: true, opened: true }]).includes('tick:empty'));
  assert.ok(judgeVectorCoverage(manifest, manifest.map((row) => ({ nodeId: row.nodeId, present: true, transparent: true, visible: true, opened: true, offscreen: false })))
    .some((item) => item.endsWith(':transparent')));
  assert.deepEqual(judgeVectorCoverage(manifest, manifest.map((row) => ({
    nodeId: row.nodeId, present: true, transparent: false, visible: true, opened: !row.modalId ? false : true, dormant: false, offscreen: false,
  }))), []);
});

function pageCss() {
  return 'html,body{margin:0}[hidden]{display:none!important}'
    + '.overlay{position:fixed;inset:0;display:grid;place-items:center;z-index:50;background:rgba(0,0,0,.6)}'
    + '.overlay:popover-open{display:grid;position:fixed;inset:0;width:100%;height:100%;max-width:none;max-height:none;border:0;padding:0;background:rgba(0,0,0,.6)}'
    + '.overlay-content{position:relative;z-index:1;max-height:120px;overflow:auto}'
    + '.overlay-layout{position:relative;width:200px;height:80px}'
    + '[data-dialog-close]{position:absolute;top:8px;right:8px;width:32px;height:32px;transform:none}'
    + 'button{width:80px;height:32px}[data-device=mobile]{display:none}'
    + '@media(max-width:1024px){[data-device=pc]{display:none}[data-device=mobile]{display:block}}';
}

function device(end) {
  return '<div data-device="' + end + '"><section data-screen="1" id="' + end + '-sec" class="is-current" style="height:100vh">'
    + '<button id="' + end + '-open" data-action style="position:absolute;left:20px;top:20px">open</button></section>'
    + '<div id="' + end + '-parent" class="overlay" data-overlay data-dismiss-backdrop data-modal-key="parent" data-modal-pair="pair-parent" hidden inert role="dialog" tabindex="-1">'
    + '<button id="' + end + '-close" data-action data-dialog-close>x</button>'
    + '<div class="overlay-content"><div class="overlay-layout">'
    + '<button id="' + end + '-open-child" data-action style="position:absolute;left:8px;top:8px">child</button>'
    + '<div style="height:200px"></div>'
    + '<span id="' + end + '-tick" data-vector-node="tick"><svg class="vector-art" width="24" height="24"><path fill="#111" d="M0 0L24 0L24 24Z"></path></svg></span>'
    + '</div></div>'
    + '<div id="' + end + '-child" class="overlay" data-overlay data-dismiss-backdrop data-modal-key="child" data-modal-pair="pair-child" hidden inert role="dialog" tabindex="-1" style="z-index:70">'
    + '<div class="overlay-content"><div class="overlay-layout"><p>child body</p></div></div></div>'
    + '</div></div>';
}

function configScript() {
  const ends = ['pc', 'mobile'];
  const actions = {};
  for (const end of ends) {
    actions[end + '-open'] = { type: 'open-modal', targets: [end + '-parent'], langTargets: { cn: end + '-parent', en: end + '-parent' } };
    actions[end + '-close'] = { type: 'close-modal', targets: [end + '-parent'] };
    actions[end + '-open-child'] = { type: 'open-modal', targets: [end + '-child'] };
  }
  return '<script>window.OnePageConfig=' + JSON.stringify({ language: 'cn', actions, components: {}, bindings: {} }) + ';</script>';
}

function html() {
  return '<!doctype html><html><head><style>' + pageCss() + '</style></head><body>'
    + device('pc') + device('mobile') + configScript() + '</body></html>';
}

async function withPage(t, markup, { runtime: useRuntime = true } = {}) {
  const { runtime } = await import('../src/c-page-runtime.mjs');
  const server = createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    const body = useRuntime && markup.includes('</body>')
      ? markup.replace('</body>', '<script>(' + runtime.toString() + ')();</script></body>')
      : markup;
    res.end(body);
  });
  t.after(() => server.close());
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { browser } = await launchChromium();
  t.after(async () => { await browser.close(); });
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  await page.goto('http://127.0.0.1:' + server.address().port + '/cn.html?qa=1', { waitUntil: 'load' });
  return { page, context };
}

const meta = { nodes: [
  { role: 'sec', domId: 'pc-sec', end: 'pc', nodeId: 's' },
  { role: 'btn', domId: 'pc-open', end: 'pc', nodeId: 'b', module: 's', ancestors: [] },
  { role: 'btn', domId: 'pc-open-child', end: 'pc', nodeId: 'c', ancestors: ['parent'] },
  { role: 'modal', domId: 'pc-parent', end: 'pc', nodeId: 'parent', name: 'pair-parent' },
  { role: 'modal', domId: 'pc-child', end: 'pc', nodeId: 'child', name: 'pair-child' },
] };

test('浏览器：健康弹窗真入口必绿', { skip: skipWithoutPlaywright() }, async (t) => {
  const { page } = await withPage(t, html());
  const plan = collectModalAcceptancePlan(meta, await page.evaluate(() => window.OnePageConfig)).filter((row) => row.end === 'pc' && row.modalId === 'pc-parent');
  assert.equal(plan.length, 1);
  const observation = await probeModalEntry(page, plan[0], meta, { width: 1280, height: 720 });
  assert.deepEqual(judgeModalAcceptance(observation), [], JSON.stringify(observation));
  const facts = await readVectorFacts(page, [{ nodeId: 'tick', domId: 'pc-tick', modalId: 'parent' }]);
  assert.equal(facts[0].present, true);
  assert.equal(facts[0].transparent, false);
});

test('浏览器：错弹窗、空矢量、关闭后仍锁滚动必红', { skip: skipWithoutPlaywright() }, async (t) => {
  const broken = '<!doctype html><html><head><style>' + pageCss() + '</style></head><body>'
    + '<div data-device="pc"><section data-screen="1" id="pc-sec" class="is-current">'
    + '<button id="pc-open" data-action style="position:absolute;left:20px;top:20px">open</button></section>'
    + '<div id="pc-other" class="overlay" data-overlay hidden inert></div>'
    + '<div id="pc-parent" class="overlay" data-overlay data-dismiss-backdrop hidden inert>'
    + '<div class="overlay-content"><span id="pc-tick" data-vector-node="tick"><svg class="vector-art"><path fill="none" d="M0 0L1 1"></path></svg></span></div></div>'
    + '</div><script>window.OnePageConfig=' + JSON.stringify({ language: 'cn', actions: { 'pc-open': { type: 'open-modal', targets: ['pc-parent'] } }, components: {}, bindings: {} })
    + ';document.addEventListener("click",(event)=>{if(event.target.id==="pc-open"){document.getElementById("pc-other").hidden=false;document.documentElement.classList.add("is-locked");}},true);</script></body></html>';
  const { page } = await withPage(t, broken, { runtime: false });
  const row = collectModalAcceptancePlan(meta, { actions: { 'pc-open': { type: 'open-modal', targets: ['pc-parent'] } } }).find((item) => item.openerDomId === 'pc-open');
  const observation = await probeModalEntry(page, row, meta, { width: 1280, height: 720 });
  const failures = judgeModalAcceptance(observation);
  assert.ok(failures.includes('wrong-modal'), failures.join(','));
  const facts = await readVectorFacts(page, [{ nodeId: 'tick', domId: 'pc-tick', modalId: 'parent' }]);
  assert.equal(facts[0].transparent, true);
  assert.ok(judgeVectorCoverage([{ nodeId: 'tick', modalId: 'parent', nonempty: true, output: 'inline-svg', position: box }], facts).includes('tick:transparent'));
});
