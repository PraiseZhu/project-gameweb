// Wave 2-D：动态组件状态机、表单/弹窗交互与常驻图预解码回归。
// 全部夹具为合成通用数据，零真实业务词、零线上链接、零本机路径。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compileOnePage } from '../../figma-naming/tool/src/onepage/compile.mjs';
import { deriveObligations, obligationCards } from '../src/obligations.mjs';
import { applyAnswers } from '../src/apply-answers.mjs';
import { buildPage } from '../src/c-page-render.mjs';
import { runtime } from '../src/c-page-runtime.mjs';
import { auditDynamicStateSelectors, auditPairedStateTransitions } from '../src/c-check/dynamic-state-audit.mjs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { skipWithoutPlaywright } from './helpers/env.mjs';

const FONT = { sha256: 'a'.repeat(64), faces: ['Fixture/400'], path: 'css/font/' + 'a'.repeat(64) + '.woff2' };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const box = (x = 0, y = 0, w = 200, h = 40) => ({ x, y, w, h });
const rect = (x = 0, y = 0, w = 200, h = 40) => ({ x, y, width: w, height: h });
const plainFonts = { resources: { face: { digest: 'sha256:' + FONT.sha256, axes: { wght: { min: 100, max: 900 } } } } };

function buildSingle(inventory, assets = []) {
  return buildPage({ baseLanguage: 'cn', ends: ['pc'], inventories: { pc: inventory },
    manifest: { fonts: [FONT], assets }, pairing: {} });
}

function navFixture() {
  const s = 'component-set:nav-set';
  const screen = { id: 's1', role: 'sec', parentId: null, box: box(0, 0, 1920, 1080), parentBox: box(0, 0, 1920, 1080), pageBox: box(0, 0, 1920, 1080), status: 'determined', scope: 'page', name: 'sec/1', label: '1', ancestorIds: [] };
  const offRoot = { id: 'nav-off', scope: s, type: 'COMPONENT', role: 'btn', name: 'Property 1=normal', status: 'determined', parentId: 'nav-set', box: box(0, 0, 120, 60), parentBox: box(0, 0, 120, 60), pageBox: box(0, 0, 120, 60), ancestorIds: ['nav-set'] };
  const onRoot = { id: 'nav-on-v', scope: s, type: 'COMPONENT', role: 'btn', name: 'Property 1=highlight', status: 'determined', parentId: 'nav-set', box: box(0, 120, 120, 60), parentBox: box(0, 120, 120, 60), pageBox: box(0, 120, 120, 60), ancestorIds: ['nav-set'] };
  const wrap = { id: 'wrap', scope: s, type: 'FRAME', role: 'grp', name: 'grp/wrap', status: 'determined', parentId: 'nav-on-v', box: box(0, 120, 120, 60), parentBox: box(0, 0, 120, 60), pageBox: box(0, 120, 120, 60), ancestorIds: ['nav-set', 'nav-on-v'] };
  const deco = { id: 'deco', scope: s, type: 'RECTANGLE', role: 'img', name: 'img/deco', status: 'determined', parentId: 'wrap', box: box(10, 130, 30, 30), parentBox: box(10, 10, 30, 30), pageBox: box(10, 130, 30, 30), ancestorIds: ['nav-set', 'nav-on-v', 'wrap'] };
  const set = { id: 'nav-set', scope: s, type: 'COMPONENT_SET', role: 'btn', name: 'btn/nav', status: 'determined', box: box(0, 0, 120, 200), componentPropertyDefinitions: { 'Property 1': { type: 'VARIANT', variantOptions: ['normal', 'highlight'] } }, variants: [
    { id: 'nav-off', name: 'Property 1=normal', componentProperties: { 'Property 1': 'normal' }, nodes: [offRoot] },
    { id: 'nav-on-v', name: 'Property 1=highlight', componentProperties: { 'Property 1': 'highlight' }, nodes: [onRoot, wrap, deco] },
  ], nodes: [offRoot, onRoot, wrap, deco] };
  const nav = { id: 'nav1', scope: 'page', type: 'INSTANCE', role: 'btn', name: 'btn/nav', status: 'determined', parentId: 's1', box: box(600, 60, 120, 60), parentBox: box(600, 60, 120, 60), pageBox: box(600, 60, 120, 60), ancestorIds: ['s1'], action: { type: 'go-section', targets: [{ id: 's1', scope: 'page' }] } };
  const wrapP = { id: 'Inav1;wrap', scope: 'page', type: 'FRAME', role: 'grp', name: 'grp/wrap', status: 'determined', parentId: 'nav1', box: box(600, 60, 120, 60), parentBox: box(0, 0, 120, 60), pageBox: box(600, 60, 120, 60), ancestorIds: ['s1', 'nav1'] };
  const decoP = { id: 'Inav1;deco', scope: 'page', type: 'RECTANGLE', role: 'img', name: 'img/deco', status: 'determined', parentId: 'Inav1;wrap', box: box(610, 70, 30, 30), parentBox: box(10, 10, 30, 30), pageBox: box(610, 70, 30, 30), ancestorIds: ['s1', 'nav1', 'Inav1;wrap'] };
  const assets = [
    { end: 'pc', nodeId: 'deco', path: 'assets/deco.png', box: box(10, 130, 30, 30), width: 1, height: 1 },
    { end: 'pc', nodeId: 'Inav1;deco', path: 'assets/deco.png', box: box(610, 70, 30, 30), width: 1, height: 1 },
  ];
  const inventory = { nodes: [screen, nav, wrapP, decoP], attachments: { componentSets: [set], modals: [] }, relations: [{ status: 'determined', kind: 'instance-uses-variant', from: { id: 'nav1', scope: 'page' }, to: { id: 'nav-on-v', componentSetId: 'nav-set', scope: s } }], fonts: plainFonts };
  return { built: buildSingle(inventory, assets), inventory };
}

function dropmenuFixture({ panelStyle = null, panelOpacity = null } = {}) {
  const scopeData = { scopeVersion: 'a'.repeat(64), fileVersion: '1', languages: ['cn'], baseLanguage: 'cn' };
  const frame = (id, name, children = [], extra = {}) => ({ id, name, type: 'FRAME', absoluteBoundingBox: extra.absoluteBoundingBox ?? rect(), children, ...extra });
  const text = (id, name, characters, extra = {}) => ({ id, name, type: 'TEXT', characters, absoluteBoundingBox: extra.absoluteBoundingBox ?? rect(0, 0, 100, 20), style: { fontFamily: 'Fixture', fontWeight: 400 }, ...extra });
  const rows = [['tw', '选项一'], ['hk', '选项二']].map(([key, label], index) => frame('row-' + key, 'btn/选项', [
    text('row-' + key + '-t', '文字', label, { absoluteBoundingBox: rect(10, 5, 100, 20) }),
    frame('row-' + key + '-mark', 'img/selected-mark', [], { absoluteBoundingBox: rect(120, 10, 16, 16) }),
    text('row-' + key + '-ticket-copy', 'Ticket', 'Ticket', { absoluteBoundingBox: rect(10, 25, 60, 12) }),
    frame('row-' + key + '-ticket', 'img/ticket', [], { absoluteBoundingBox: rect(80, 25, 16, 16) }),
    frame('row-' + key + '-check', 'img/check', [], { absoluteBoundingBox: rect(100, 25, 16, 16) }),
  ], { absoluteBoundingBox: rect(10, 10 + index * 50, 140, 40) }));
  const mkRows = (prefix) => rows.map((row) => ({ ...row, id: prefix + row.id, children: row.children.map((child) => ({ ...child, id: prefix + child.id })) }));
  const dyn = frame('dyn-off', 'dyn/当前值', [text('dyn-text', '文字', '+000', { absoluteBoundingBox: rect(0, 0, 80, 20) })], { absoluteBoundingBox: rect(10, 5, 100, 24) });
  const arrow = frame('dm-off-arrow', 'img/arrow', [], { absoluteBoundingBox: rect(120, 5, 20, 20) });
  const icon = frame('dm-off-icon', 'img/icon', [], { absoluteBoundingBox: rect(120, 26, 20, 10) });
  const arrowCopy = text('dm-off-copy', '下拉选择', '下拉选择', { absoluteBoundingBox: rect(0, 26, 80, 12) });
  dyn.absoluteBoundingBox = rect(10, 5, 100, 24);
  const set = frame('dm-set', 'dropmenu/选择', [
    { id: 'dm-off', name: 'Property 1=off', type: 'COMPONENT', absoluteBoundingBox: rect(0, 0, 160, 40), children: [dyn, arrow, icon, arrowCopy], componentProperties: { 'Property 1': 'off' } },
    { id: 'dm-on', name: 'Property 1=on', type: 'COMPONENT', absoluteBoundingBox: rect(0, 0, 160, 220), children: [frame('dm-list', 'list/选项', rows, { absoluteBoundingBox: rect(0, 0, 160, 220) })], componentProperties: { 'Property 1': 'on' } },
  ], { type: 'COMPONENT_SET', componentPropertyDefinitions: { 'Property 1': { type: 'VARIANT', defaultValue: 'off', variantOptions: ['off', 'on'] } } });
  const inst = { id: 'dm1', name: 'dropmenu/选择', type: 'INSTANCE', componentId: 'dm-on', absoluteBoundingBox: rect(100, 100, 160, 220), children: [frame('Idm1;dm-list', 'list/选项', mkRows('Idm1;'), { absoluteBoundingBox: rect(0, 0, 160, 220) })] };
  const collapse = frame('collapse-demo', 'grp/折叠面板', [
    text('collapse-title', '文字/标题', '标题', { absoluteBoundingBox: rect(50, 292, 300, 20) }),
    frame('collapse-trigger', 'btn/展开@action=collapseToggle', [], { absoluteBoundingBox: rect(50, 300, 300, 40) }),
    frame('collapse-panel', 'grp/内容', [
      frame('collapse-image', 'img/inside', [], { absoluteBoundingBox: rect(60, 350, 40, 40) }),
    ], { absoluteBoundingBox: rect(50, 340, 300, 140) }),
    frame('collapse-close', 'btn/收起@action=collapseClose', [], { absoluteBoundingBox: rect(50, 480, 300, 40) }),
  ], { absoluteBoundingBox: rect(50, 300, 300, 220) });
  const page = frame('page', 'cn_pc', [frame('sec1', 'sec/1', [frame('modal1', 'modal/面板', [inst], { absoluteBoundingBox: rect(50, 50, 700, 500) }), frame('open', 'btn/打开@go=modal/面板', [], { absoluteBoundingBox: rect(20, 600, 120, 40) }), collapse], { absoluteBoundingBox: rect(0, 0, 1440, 900) })], { absoluteBoundingBox: rect(0, 0, 1440, 900) });
  const document = { id: 'doc', name: 'Canvas', type: 'CANVAS', children: [frame('shelf', '货架', [page, set])] };
  const collapseActions = { collapseToggle: { type: 'copy-text', value: '' }, collapseClose: { type: 'copy-text', value: '' } };
  let inventory = compileOnePage(document, { requestedNodeId: 'page', config: { actions: collapseActions } });
  assert.equal(inventory.ok, true, JSON.stringify(inventory.issues));
  let obligations = deriveObligations({ scope: scopeData, inventories: { pc: inventory }, config: {} });
  const cards = obligationCards(obligations).filter((card) => card.options.some((item) => item.id === 'menu-select'));
  const answers = cards.map((card, index) => {
    const option = card.options.find((item) => item.id === 'menu-select');
    return { id: card.id, fingerprint: card.fingerprint, value: { ...option.value, ...(option.extra.includes('value') ? { value: index === 0 ? '+886' : '+852' } : {}) } };
  });
  const applied = applyAnswers({ config: {}, questions: cards, answers, inventories: { pc: inventory } });
  const compiled = compileOnePage(document, { requestedNodeId: 'page', config: { ...applied, actions: { ...(applied.actions ?? {}), ...collapseActions } } });
  assert.equal(compiled.ok, true, JSON.stringify(compiled.issues));
  inventory = compiled;
  obligations = deriveObligations({ scope: scopeData, inventories: { pc: inventory }, config: applied });
  const setInventory = inventory.attachments.componentSets.find((item) => item.id === 'dm-set');
  const onRoot = setInventory.variants.find((item) => item.id === 'dm-on').nodes.find((node) => node.id === 'dm-on');
  onRoot.style = panelStyle ? { ...panelStyle } : { radius: 16, strokeWeight: 2, strokeAlign: 'INSIDE', strokeColor: { r: 0.2, g: 0.3, b: 0.4, a: 1 }, fills: [{ type: 'SOLID', visible: true, opacity: 0.8, color: { r: 0.9, g: 0.9, b: 0.9, a: 1 } }] };
  onRoot.opacity = panelOpacity ?? 0.8;
  const assets = [
    { end: 'pc', nodeId: 'dm-off-arrow', path: 'assets/arrow.png', box: box(120, 5, 20, 20), width: 1, height: 1 },
    { end: 'pc', nodeId: 'dm-off-icon', path: 'assets/icon.png', box: box(120, 26, 20, 10), width: 1, height: 1 },
    { end: 'pc', nodeId: 'collapse-image', path: 'assets/inside.png', box: box(60, 350, 40, 40), width: 1, height: 1 },
    { end: 'pc', nodeId: 'row-tw-mark', path: 'assets/mark.png', box: box(130, 20, 16, 16), width: 1, height: 1 },
    { end: 'pc', nodeId: 'row-hk-mark', path: 'assets/mark.png', box: box(130, 70, 16, 16), width: 1, height: 1 },
    { end: 'pc', nodeId: 'row-tw-ticket', path: 'assets/ticket.png', box: box(90, 35, 16, 16), width: 1, height: 1 },
    { end: 'pc', nodeId: 'row-hk-ticket', path: 'assets/ticket.png', box: box(90, 85, 16, 16), width: 1, height: 1 },
    { end: 'pc', nodeId: 'row-tw-check', path: 'assets/check.png', box: box(110, 35, 16, 16), width: 1, height: 1 },
    { end: 'pc', nodeId: 'row-hk-check', path: 'assets/check.png', box: box(110, 85, 16, 16), width: 1, height: 1 },
  ];
  const built = buildPage({ baseLanguage: 'cn', ends: ['pc'], inventories: { pc: inventory }, manifest: { assets, fonts: [FONT] }, pairing: {}, obligations });
  return { built, inventory, compiledOk: compiled.ok };
}

function inputFixture() {
  const screen = { id: 's1', role: 'sec', parentId: null, box: box(0, 0, 1920, 1080), parentBox: box(0, 0, 1920, 1080), pageBox: box(0, 0, 1920, 1080), status: 'determined', scope: 'page', name: 'sec/1', label: '1', ancestorIds: [] };
  const wrapper = { id: 'inp', role: 'input', parentId: 's1', box: box(100, 100, 300, 60), parentBox: box(100, 100, 300, 60), pageBox: box(100, 100, 300, 60), status: 'determined', scope: 'page', name: 'input/字段', params: { kind: 'text' }, ancestorIds: ['s1'] };
  const copy = { id: 'inp-copy', role: 'copy', parentId: 'inp', box: box(100, 100, 300, 60), parentBox: box(100, 100, 300, 60), pageBox: box(100, 100, 300, 60), status: 'determined', scope: 'page', name: '文字', ancestorIds: ['s1', 'inp'], text: { characters: '占位', fontSize: 20, fontFamily: 'Fixture', fontWeight: 400, color: { r: 0.2, g: 0.4, b: 0.6, a: 1, opacity: 0.5 } } };
  const direct = { id: 'inp-direct', role: 'input', parentId: 's1', box: box(100, 200, 300, 60), parentBox: box(100, 200, 300, 60), pageBox: box(100, 200, 300, 60), status: 'determined', scope: 'page', name: 'input/电话', params: { kind: 'phone' }, ancestorIds: ['s1'], text: { characters: '号码', fontSize: 20, fontFamily: 'Fixture', fontWeight: 400, color: { r: 1, g: 1, b: 1, a: 1 } } };
  return buildSingle({ nodes: [screen, wrapper, copy, direct], attachments: {}, relations: [], fonts: plainFonts });
}

async function openBuilt(page, built, { width = 1280, height = 800 } = {}) {
  await page.setViewportSize({ width, height });
  const origin = 'http://fixture.invalid';
  await page.route(origin + '/**', async (route) => {
    const path = new URL(route.request().url()).pathname.slice(1) || 'cn.html';
    if (path.startsWith('assets/')) return route.fulfill({ status: 200, contentType: 'image/png', body: PNG });
    const body = built.files[path];
    if (body == null) return route.fulfill({ status: 404, body: '' });
    const type = { html: 'text/html', js: 'text/javascript', css: 'text/css', woff2: 'font/woff2' }[path.split('.').pop()] ?? 'application/octet-stream';
    return route.fulfill({ status: 200, contentType: type, body });
  });
  await page.goto(origin + '/cn.html', { waitUntil: 'load' });
  await page.waitForFunction(() => document.documentElement.classList.contains('is-enhanced'));
}

async function inlinePage(page, html, routes = {}) {
  const origin = 'http://inline.invalid';
  await page.route(origin + '/**', async (route) => {
    const path = new URL(route.request().url()).pathname.slice(1);
    if (Object.hasOwn(routes, path)) return routes[path](route);
    if (path === 'index.html' || path === '') return route.fulfill({ status: 200, contentType: 'text/html', body: html });
    return route.fulfill({ status: 404, body: '' });
  });
  await page.goto(origin + '/index.html', { waitUntil: 'load' });
  await page.waitForFunction(() => document.documentElement.classList.contains('is-enhanced'));
}

test('SC-D1 静态审计：检出脆性直接子代状态选择器，放行后代选择子与弹窗关闭定位规则', () => {
  const badCss = [
    '[data-nav-control][aria-current=true]>.nav-selection{visibility:visible}',
    '[data-nav-control]:not([aria-current=true])>.x{visibility:hidden}',
    '[data-menu]>.item{display:none}',
    '[data-tab-group][aria-selected=true]>.mark{opacity:1}',
    '[data-state="on"]>.face{display:block}',
    '[data-overlay]>.panel{opacity:0}',
  ].join('\n');
  const bad = auditDynamicStateSelectors(badCss);
  assert.equal(bad.ok, false);
  assert.ok(bad.violations.length >= 6, JSON.stringify(bad.violations));
  const goodCss = [
    '[data-nav-control] .nav-selection{visibility:hidden}',
    '[data-nav-control][aria-current="true"] .nav-selection{visibility:visible}',
    '[data-menu] [data-action][aria-selected="true"] .menu-selected-mark{visibility:visible}',
    '[data-tab-group][aria-selected="true"] [data-selected-art]{opacity:1}',
    '.overlay > [data-dialog-close]{position:absolute;z-index:999}',
  ].join('\n');
  const good = auditDynamicStateSelectors(goodCss);
  assert.equal(good.ok, true, JSON.stringify(good.violations));
  const afterImport = auditDynamicStateSelectors('@import url(x.css);\n[data-nav-control][aria-current=true]>.nav-selection{visibility:visible}');
  assert.equal(afterImport.ok, false, '@import 语句不得污染后续选择器解析');
  assert.ok(afterImport.violations.some((item) => item.selector.includes('[data-nav-control]')), JSON.stringify(afterImport.violations));
  const nestedHas = auditDynamicStateSelectors('[data-tab-group][aria-selected=true] :has(> [data-selected-art]){opacity:1}');
  assert.equal(nestedHas.ok, true, ':has() 内的 > 不得误报为脆性直接子代');
  for (const selector of [
    '[data-variant-value="on"] > .face{display:block}',
    '.overlay > [data-dialog-close][data-state="on"] > .face{display:block}',
    '.overlay > [data-dialog-close] .x[aria-selected="true"] > .y{display:block}',
    '[data-modal-stack-depth="0"] > .panel{opacity:0}',
    '[data-modal-parent] > .panel{opacity:0}',
  ]) {
    const result = auditDynamicStateSelectors(selector);
    assert.equal(result.ok, false, '应检出脆性状态规则：' + selector);
    assert.ok(result.violations.length >= 1, selector);
  }
});

test('SC-D1 渲染：导航装饰层位于中间包装层输出成对正反态后代选择器，状态样式全部严密作用域', () => {
  const { built } = navFixture();
  const html = built.files['cn.html'];
  const css = built.files['css/styles.css'];
  assert.match(html, /data-nav-control[^>]*aria-current="true"/, '选中态导航控件保留 aria-current');
  assert.match(css, /\[data-nav-control\] \.nav-selection\{visibility:hidden;pointer-events:none\}/);
  assert.match(css, /\[data-nav-control\]\[aria-current="true"\] \.nav-selection\{visibility:visible\}/);
  assert.match(css, /\[data-nav-control\]:not\(\[aria-current="true"\]\) \.(?:img|btn|panel)-[a-f0-9]+\{visibility:hidden\}/, '嵌套装饰层应生成非激活态隐藏后代规则');
  assert.match(css, /\[data-nav-control\]\[aria-current="true"\] \.(?:img|btn|panel)-[a-f0-9]+\{visibility:visible\}/, '嵌套装饰层应生成激活态显示后代规则');
  assert.doesNotMatch(css, /\[data-nav-control\]:not\(\[aria-current="true"\]\)>\./, '不得再输出旧式直接子代状态选择器');
  assert.match(css, /select\.module,\[data-menu\] select\{appearance:none;-webkit-appearance:none\}/);
  assert.match(css, /\[data-menu-open="true"\] \.menu-toggle \[data-menu-arrow\],\.menu-toggle\[aria-expanded="true"\] \[data-menu-arrow\]\{opacity:0;visibility:hidden\}/);
  assert.match(css, /\[data-tab-group\]:not\(\[aria-selected="true"\]\) \[data-selected-art\]\{opacity:0\}/);
  assert.match(css, /\[data-tab-group\]\[aria-selected="true"\] \[data-selected-art\]\{opacity:1\}/);
  assert.match(css, /\[data-state="disable" i\]\[data-action\]:not\(\[data-page-arrow\]\),\[data-state="disabled" i\]\[data-action\]:not\(\[data-page-arrow\]\),\[data-state="disable" i\] \[data-action\]:not\(\[data-page-arrow\]\),\[data-state="disabled" i\] \[data-action\]:not\(\[data-page-arrow\]\)\{pointer-events:none;cursor:not-allowed\}/);
  assert.match(css, /\[data-menu\] \[data-action\]\[aria-selected="true"\] \.menu-selected-mark\{visibility:visible\}/);
  assert.match(css, /\[data-menu\] \[data-action\]:not\(\[aria-selected="true"\]\) \.menu-selected-mark\{visibility:hidden\}/);
  assert.match(css, /\.overlay > \[data-dialog-close\]\{position:absolute;z-index:999;/);
  assert.match(css, /\.overlay > \[data-dialog-close\], \.overlay \[data-dialog-close\]\{z-index:999;pointer-events:auto\}/);
  assert.match(css, /\.menu-panel,\.overlay-content,\.page-footer-mount,\[data-scrollable\]\{scrollbar-width:none;-ms-overflow-style:none;overflow-x:hidden\}/);
  assert.match(css, /\[data-scrollable\]::-webkit-scrollbar\{display:none;width:0;height:0\}/);
  assert.match(css, /button\[data-authored-disabled\] \.disabled-arrow-art\{visibility:hidden\}/);
  assert.match(css, /button\[data-authored-disabled\]:disabled \.disabled-arrow-art\{visibility:visible;inset:0;width:100%;height:100%\}/);
  assert.equal(auditDynamicStateSelectors(css).ok, true, JSON.stringify(auditDynamicStateSelectors(css).violations));
});

test('SC-D2 渲染：语言 dropmenu 还原圆角/描边/透明度，输入位默认真实 input 且占位色 1:1 还原', () => {
  const { built } = dropmenuFixture();
  const css = built.files['css/styles.css'];
  assert.match(css, /#dropmenu-[a-f0-9]+-expanded\{border-radius:0\.08rem;box-shadow:inset 0 0 0 0\.01rem rgba\(51,77,102,1\);background:rgba\(230,230,230,0\.8\);opacity:0\.8;\}/,
    '展开面板应输出圆角/内描边/背景/透明度');
  assert.match(css, /input\.module\[data-input-kind\]::placeholder\{color:var\(--placeholder-color,currentColor\);opacity:1\}/);
  const input = inputFixture();
  const html = input.files['cn.html'];
  const inputCss = input.files['css/styles.css'];
  assert.match(html, /<input[^>]*data-input-kind="text"[^>]*type="text"[^>]*inputmode="text"[^>]*placeholder="占位"/);
  assert.match(html, /<input[^>]*data-input-kind="phone"[^>]*type="text"[^>]*inputmode="tel"[^>]*placeholder="号码"/);
  assert.match(inputCss, /--placeholder-color:rgba\(51,102,153,0\.5\)/, '占位色必须按 Figma ink 透明度 1:1 输出');
  const cfg = JSON.parse(JSON.parse(built.files['js/config.js'].match(/JSON\.parse\((.*)\)/)[1]));
  assert.ok(Object.values(cfg.actions).some((action) => action.type === 'toggle-menu'));
  assert.equal(Object.values(cfg.actions).filter((action) => action.type === 'menu-select').length, 2);
});

test('SC-D2 浏览器：成对正反态（nav / dropmenu / switch / modal）双向校验', { skip: skipWithoutPlaywright(), timeout: 120000 }, async () => {
  const { built } = navFixture();
  const { browser } = await launchChromium();
  try {
    const page = await browser.newPage();
    await openBuilt(page, built);
    const deco = built.trace.nodes.find((row) => row.nodeId === 'Inav1;deco');
    assert.ok(deco?.domId, JSON.stringify(built.trace.nodes.map((row) => row.nodeId)));
    const navAudit = await auditPairedStateTransitions(page, [{
      name: 'nav-selection', kind: 'nav',
      root: '[data-nav-control]',
      targets: ['#' + deco.domId],
    }]);
    assert.equal(navAudit.ok, true, JSON.stringify(navAudit.results));
    assert.equal(await page.locator('[data-nav-control]').getAttribute('aria-current'), 'true', '成对审计后必须恢复原 aria-current');
    await page.close();

    const css = built.files['css/styles.css'];
    const page2 = await browser.newPage();
    await page2.setContent('<!doctype html><html><head><style>' + css + '</style></head><body>'
      + '<div id="menu" data-menu><button id="opt-a" data-action aria-selected="false"><span id="mark-a" class="menu-selected-mark">*</span></button>'
      + '<button id="opt-b" data-action aria-selected="false"><span id="mark-b" class="menu-selected-mark">*</span></button></div>'
      + '<button id="tab-a" data-tab-group aria-selected="false"><span id="sel-a" data-selected-art>*</span></button>'
      + '<div id="modal-note" style="position:fixed;inset:0"><div id="modal-root" class="overlay" data-overlay hidden inert><button id="modal-close" data-dialog-close>*</button></div></div>'
      + '</body></html>');
    const cases = [
      { name: 'dropmenu-a', kind: 'dropmenu', root: '#opt-a', targets: ['#mark-a'] },
      { name: 'dropmenu-b', kind: 'dropmenu', root: '#opt-b', targets: ['#mark-b'] },
      { name: 'switch', kind: 'switch', root: '#tab-a', targets: ['#sel-a'] },
      { name: 'modal', kind: 'modal', root: '#modal-root', targets: ['#modal-close'] },
    ];
    const audit = await auditPairedStateTransitions(page2, cases.slice(0, 3));
    assert.equal(audit.ok, true, JSON.stringify(audit.results));
    assert.equal(await page2.locator('#opt-a').getAttribute('aria-selected'), 'false', '成对审计后恢复原选项属性');
    // modal 默认成对审计同步 hidden + inert，并在结束后完整恢复原状态
    const modalAudit = await auditPairedStateTransitions(page2, [{
      name: 'modal-hidden', kind: 'modal', root: '#modal-root', targets: ['#modal-close'],
    }]);
    assert.equal(modalAudit.ok, true, JSON.stringify(modalAudit.results));
    const modalRestored = await page2.evaluate(() => {
      const root = document.getElementById('modal-root');
      return { hidden: root.hasAttribute('hidden'), inert: root.hasAttribute('inert') };
    });
    assert.deepEqual(modalRestored, { hidden: true, inert: true }, 'modal 成对审计后必须恢复 hidden 与 inert 原状态');
    await page2.close();
  } finally {
    await browser.close();
  }
});

test('SC-D2 浏览器：表单下拉防遮挡、单箭头、选中态联动，折叠面板与菜单多处收起', { skip: skipWithoutPlaywright(), timeout: 120000 }, async () => {
  const css = navFixture().built.files['css/styles.css'];
  const config = { language: 'zh-CN', actions: {
    'menu-toggle': { type: 'toggle-menu', targets: ['menu-panel'] },
    'opt-a': { type: 'menu-select', value: '甲', targets: ['dyn-value'] },
    'opt-b': { type: 'menu-select', value: '乙', targets: ['dyn-value'] },
  }, components: {}, links: {}, languageUrls: {}, social: {}, bindings: {} };
  const html = '<!doctype html><html><head><meta charset="utf-8"><style>' + css
    + 'body{margin:0}[data-device]{position:relative;display:block;width:1280px;height:800px}[data-screen]{position:relative;display:block;width:1280px;height:800px}'
    + '.form-host{position:absolute;left:40px;top:40px;width:320px;height:420px;background:#222}'
    + '.form-input{display:block;position:absolute;left:20px;top:20px;width:240px;height:40px;font-size:16px;background:#fff}'
    + '.menu-toggle{position:absolute;left:20px;top:80px;width:240px;height:40px;background:#eee}'
    + '.menu-panel{width:240px;background:#fff}.menu-panel .menu-header,.menu-panel .menu-footer{height:30px;background:#ddd}'
    + '[data-collapse]{position:absolute;left:420px;top:40px;width:240px;background:#fff}'
    + '[data-collapse-panel]{height:100px;background:#bbb}'
    + '[data-scrollable]{position:absolute;left:700px;top:40px;width:160px;height:100px;overflow:auto;background:#eee}'
    + '</style></head><body><div data-device="pc"><section class="screen is-current" data-screen="1">'
    + '<div class="form-host" data-overlay id="form-host">'
    + '<input class="form-input" id="name-input" type="text">'
    + '<div class="module"><button id="menu-toggle" class="menu-toggle" type="button" data-action aria-expanded="false" aria-controls="menu-panel">'
    + '<span data-menu-arrow id="menu-arrow">v</span></button>'
    + '<div id="menu-panel" class="menu-panel" data-overlay data-menu data-dismiss-outside hidden inert tabindex="-1">'
    + '<div class="menu-header" id="menu-header">顶部</div>'
    + '<button type="button" data-action id="opt-a" aria-selected="false"><span class="menu-selected-mark">*</span>选项甲</button>'
    + '<button type="button" data-action id="opt-b" aria-selected="false"><span class="menu-selected-mark">*</span>选项乙</button>'
    + '<div class="menu-footer" id="menu-footer">底部</div></div></div>'
    + '<div id="dyn-value" class="copy" style="position:absolute;left:20px;top:140px">初始</div>'
    + '</div>'
    + '<div data-collapse id="collapse-1" data-state="off"><button type="button" data-collapse-toggle aria-expanded="false">展开</button>'
    + '<div data-collapse-panel hidden inert>内容</div><button type="button" data-collapse-close aria-expanded="false">收起</button></div>'
    + '<div id="outer" data-collapse data-state="off" style="left:420px;top:340px"><button type="button" data-collapse-toggle id="outer-toggle" aria-expanded="false">外展开</button>'
    + '<div id="inner" data-collapse data-state="off"><button type="button" data-collapse-toggle id="inner-toggle" aria-expanded="false">内展开</button>'
    + '<div data-collapse-panel hidden inert>内内容</div></div>'
    + '<div data-collapse-panel hidden inert>外内容</div></div>'
    + '<div id="scroller" data-scrollable><div style="height:400px">长内容</div></div>'
    + '</section></div><script>window.OnePageConfig=' + JSON.stringify(config) + ';(' + runtime.toString() + ')();</script></body></html>';
  const { browser } = await launchChromium();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.setContent(html);
    await page.waitForFunction(() => document.documentElement.classList.contains('is-enhanced'));
    const appearance = await page.evaluate(() => {
      const probe = document.createElement('select');
      probe.className = 'module';
      document.body.append(probe);
      const value = getComputedStyle(probe).appearance;
      probe.remove();
      return value;
    });
    assert.equal(appearance, 'none', '原生 select 箭头应被移除');
    await page.locator('#menu-toggle').click();
    await page.waitForTimeout(80);
    const menuFacts = await page.evaluate(() => {
      const panel = document.getElementById('menu-panel');
      const toggle = document.getElementById('menu-toggle');
      const input = document.getElementById('name-input');
      const overlap = (a, b) => !(a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom);
      const panelBox = panel.getBoundingClientRect();
      const toggleBox = toggle.getBoundingClientRect();
      const inputBox = input.getBoundingClientRect();
      return {
        openAttr: toggle.parentElement.getAttribute('data-menu-open'),
        expanded: toggle.getAttribute('aria-expanded'),
        arrowOpacity: getComputedStyle(document.getElementById('menu-arrow')).opacity,
        hidden: panel.hidden,
        panelTop: panelBox.top,
        toggleBottom: toggleBox.bottom,
        inputBottom: inputBox.bottom,
        overlapToggle: overlap(panelBox, toggleBox),
        overlapInput: overlap(panelBox, inputBox),
      };
    });
    assert.equal(menuFacts.openAttr, 'true');
    assert.equal(menuFacts.expanded, 'true');
    assert.equal(menuFacts.arrowOpacity, '0', '展开态触发器箭头隐藏，避免双箭头');
    assert.equal(menuFacts.hidden, false);
    assert.ok(menuFacts.panelTop >= menuFacts.toggleBottom - 0.5, '下拉面板起点不得遮挡触发器：' + JSON.stringify(menuFacts));
    assert.equal(menuFacts.overlapToggle, false);
    assert.equal(menuFacts.overlapInput, false, '下拉面板不得遮挡输入框');
    await page.locator('#opt-a').click();
    await page.waitForTimeout(360);
    const selected = await page.evaluate(() => ({
      text: document.getElementById('dyn-value').textContent,
      panelHidden: document.getElementById('menu-panel').hidden,
      openAttr: document.getElementById('menu-toggle').parentElement.hasAttribute('data-menu-open'),
      aSelected: document.getElementById('opt-a').getAttribute('aria-selected'),
      aClass: document.getElementById('opt-a').classList.contains('is-selected'),
      bSelected: document.getElementById('opt-b').getAttribute('aria-selected'),
      bClass: document.getElementById('opt-b').classList.contains('is-selected'),
      value: document.getElementById('menu-toggle').parentElement.dataset.selectedValue,
    }));
    assert.deepEqual(selected, { text: '甲', panelHidden: true, openAttr: false, aSelected: 'true', aClass: true, bSelected: 'false', bClass: false, value: '甲' });

    // 顶部/底部非交互空白区点击均收起
    for (const region of ['#menu-header', '#menu-footer']) {
      await page.locator('#menu-toggle').click();
      await page.waitForTimeout(80);
      assert.equal(await page.locator('#menu-panel').isVisible(), true);
      await page.locator(region).click();
      await page.waitForTimeout(360);
      assert.equal(await page.locator('#menu-panel').isHidden(), true, region + ' 点击应收起菜单');
    }
    // 外部点击收起
    await page.locator('#menu-toggle').click();
    await page.waitForTimeout(80);
    await page.mouse.click(1100, 500);
    await page.waitForTimeout(360);
    assert.equal(await page.locator('#menu-panel').isHidden(), true, '外部点击应收起菜单');

    // 折叠面板：顶部展开、底部收起、外部收起
    await page.locator('#collapse-1 [data-collapse-toggle]').click();
    let collapse = await page.evaluate(() => ({
      state: document.getElementById('collapse-1').dataset.state,
      expanded: document.getElementById('collapse-1').getAttribute('aria-expanded'),
      hidden: document.getElementById('collapse-1').querySelector('[data-collapse-panel]').hidden,
    }));
    assert.deepEqual(collapse, { state: 'on', expanded: 'true', hidden: false });
    await page.locator('#collapse-1 [data-collapse-close]').click();
    collapse = await page.evaluate(() => ({
      state: document.getElementById('collapse-1').dataset.state,
      expanded: document.getElementById('collapse-1').getAttribute('aria-expanded'),
      hidden: document.getElementById('collapse-1').querySelector('[data-collapse-panel]').hidden,
    }));
    assert.deepEqual(collapse, { state: 'off', expanded: 'false', hidden: true });
    await page.locator('#collapse-1 [data-collapse-toggle]').click();
    assert.equal((await page.evaluate(() => document.getElementById('collapse-1').dataset.state)), 'on');
    await page.mouse.click(1100, 500);
    assert.equal((await page.evaluate(() => document.getElementById('collapse-1').dataset.state)), 'off', '外部点击应收起折叠面板');

    // 嵌套折叠面板：打开 outer 后点击 inner-toggle，outer 保持 on、inner 切 on
    await page.locator('#outer-toggle').click();
    assert.equal(await page.locator('#outer').getAttribute('data-state'), 'on');
    await page.locator('#inner-toggle').click();
    let nested = await page.evaluate(() => ({
      outer: document.getElementById('outer').dataset.state,
      inner: document.getElementById('inner').dataset.state,
    }));
    assert.deepEqual(nested, { outer: 'on', inner: 'on' }, '嵌套折叠面板互不误关外层');
    await page.locator('#inner-toggle').click();
    nested = await page.evaluate(() => ({ outer: document.getElementById('outer').dataset.state, inner: document.getElementById('inner').dataset.state }));
    assert.deepEqual(nested, { outer: 'on', inner: 'off' }, '关闭内层不影响外层');
    await page.locator('#outer-toggle').click();

    // 长文滚动容器隐藏原生滚动条且仍可滚动
    const scrollFacts = await page.evaluate(() => {
      const node = document.getElementById('scroller');
      const before = node.scrollTop;
      node.scrollTop = 120;
      return { width: node.scrollbarWidth ?? getComputedStyle(node).scrollbarWidth, scrollTop: node.scrollTop, before,
        clientWidth: node.clientWidth, offsetWidth: node.offsetWidth };
    });
    assert.equal(scrollFacts.width, 'none');
    assert.ok(scrollFacts.scrollTop > 0, '隐藏滚动条后仍必须可滚动');
    assert.equal(scrollFacts.clientWidth, scrollFacts.offsetWidth, '滚动条不占宽度');
  } finally {
    await browser.close();
  }
});

test('SC-D2 浏览器：弹窗关闭按钮置顶不被遮挡，@back=modal 逐层回退，disable 变体写 aria-disabled', { skip: skipWithoutPlaywright(), timeout: 120000 }, async () => {
  const css = navFixture().built.files['css/styles.css'];
  const config = { language: 'zh-CN', actions: {
    'open-a': { type: 'open-modal', targets: ['modal-a'] },
    'open-b': { type: 'open-modal', targets: ['modal-b'] },
    'open-c': { type: 'open-modal', targets: ['modal-c'] },
    'back-b': { type: 'back-modal', targets: ['modal-b'] },
    'back-none': { type: 'back-modal', targets: [] },
    'back-a': { type: 'back-modal', targets: ['modal-a'] },
    'set-disable': { type: 'set-state', targets: ['state-host'], value: 'disable' },
    'set-on': { type: 'set-state', targets: ['state-host'], value: 'on' },
  }, components: {}, links: {}, languageUrls: {}, social: {}, bindings: {} };
  const html = '<!doctype html><html><head><meta charset="utf-8"><style>' + css
    + ':root{--screen-duration:0ms;--panel-duration:0ms;--track-duration:0ms}[data-device]{position:relative;display:block;width:1280px;height:800px}[data-screen]{position:relative;display:block;width:1280px;height:800px}'
    + '</style></head><body><div data-device="pc"><section class="screen is-current" data-screen="1">'
    + '<button id="open-a" data-action type="button">A</button>'
    + '<button id="set-disable" data-action type="button">disable</button><button id="set-on" data-action type="button">on</button>'
    + '<div id="state-host" data-state="on"><div data-variant-value="on">on</div><div data-variant-value="disable" hidden inert>disable</div></div>'
    + '</section>'
    + '<div id="modal-a" class="overlay" data-overlay hidden inert><button id="open-b" data-action type="button">B</button>'
    + '<div class="overlay-content"><div class="overlay-layout"><span>panel</span></div></div></div>'
    + '<div id="modal-b" class="overlay" data-overlay hidden inert><button id="open-c" data-action type="button">C</button>'
    + '<div class="overlay-content"><div class="overlay-layout"><span>panel</span></div></div></div>'
    + '<div id="modal-c" class="overlay" data-overlay hidden inert><button id="back-b" data-action type="button">back b</button>'
    + '<button id="back-none" data-action type="button">back none</button><button id="back-a" data-action type="button">back a</button>'
    + '<div class="overlay-content"><div class="overlay-layout"><span>panel</span></div></div></div>'
    + '<div id="stack-overlay" class="overlay" data-overlay>'
    + '<div style="position:absolute;inset:0;z-index:50;background:#000"></div>'
    + '<button id="close-top" data-dialog-close type="button">x</button></div>'
    + '</div><script>window.OnePageConfig=' + JSON.stringify(config) + ';(' + runtime.toString() + ')();</script></body></html>';
  const { browser } = await launchChromium();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.setContent(html);
    await page.waitForFunction(() => document.documentElement.classList.contains('is-enhanced'));

    const zFacts = await page.evaluate(() => {
      const button = document.getElementById('close-top');
      const rect = button.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      return { z: getComputedStyle(button).zIndex, hit: hit === button || button.contains(hit) };
    });
    assert.equal(zFacts.z, '999', '关闭按钮层级必须置顶');
    assert.equal(zFacts.hit, true, '关闭按钮不得被内容装饰层遮挡');
    await page.evaluate(() => { document.getElementById('stack-overlay').style.display = 'none'; });

    // disable 变体
    await page.locator('#set-disable').click();
    let stateFacts = await page.evaluate(() => ({ state: document.getElementById('state-host').dataset.state, disabled: document.getElementById('state-host').getAttribute('aria-disabled') }));
    assert.deepEqual(stateFacts, { state: 'disable', disabled: 'true' });
    await page.locator('#set-on').click();
    stateFacts = await page.evaluate(() => ({ state: document.getElementById('state-host').dataset.state, disabled: document.getElementById('state-host').getAttribute('aria-disabled') }));
    assert.deepEqual(stateFacts, { state: 'on', disabled: null });

    // @back=modal 栈回退
    await page.locator('#open-a').click();
    await page.locator('#open-b').click();
    await page.locator('#open-c').click();
    let stack = await page.evaluate(() => ['modal-a', 'modal-b', 'modal-c'].map((id) => {
      const node = document.getElementById(id);
      return { id, hidden: node.hidden, state: node.dataset.modalStackState, depth: node.dataset.modalStackDepth };
    }));
    assert.deepEqual(stack.map((row) => [row.hidden, row.state]), [[false, 'background'], [false, 'background'], [false, 'active']]);
    await page.locator('#back-b').click();
    stack = await page.evaluate(() => ['modal-a', 'modal-b', 'modal-c'].map((id) => document.getElementById(id).hidden));
    assert.deepEqual(stack, [false, false, true], 'back=modal/b 应只关掉上层 C 回到 B');
    await page.locator('#open-c').click();
    await page.locator('#back-none').click();
    stack = await page.evaluate(() => ['modal-a', 'modal-b', 'modal-c'].map((id) => document.getElementById(id).hidden));
    assert.deepEqual(stack, [false, false, true], '无目标 back 回退一层');
    await page.locator('#open-c').click();
    await page.locator('#back-a').click();
    stack = await page.evaluate(() => ['modal-a', 'modal-b', 'modal-c'].map((id) => document.getElementById(id).hidden));
    assert.deepEqual(stack, [false, true, true], 'back=modal/a 应逐层关闭直到 A 成为当前弹窗');
    const active = await page.evaluate(() => document.getElementById('modal-a').dataset.modalStackState);
    assert.equal(active, 'active');
  } finally {
    await browser.close();
  }
});

test('SC-D3 预解码：requestIdleCallback 降级可用，常驻图 load 后预解码且翻屏 0 重载', { skip: skipWithoutPlaywright(), timeout: 120000 }, async () => {
  const { browser } = await launchChromium();
  try {
    // 降级兼容：无 requestIdleCallback，setTimeout 分支仍完成预解码
    const page1 = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const html1 = '<!doctype html><html><head><meta charset="utf-8"></head><body>'
      + '<div data-device="pc"><section class="screen is-current" data-screen="1">'
      + '<div data-fixed id="fixed-rail"><img id="persist-img" data-src="persist.svg" alt=""></div>'
      + '</section></div><script>delete window.requestIdleCallback;window.OnePageConfig={language:"zh-CN",actions:{},components:{},links:{},languageUrls:{},social:{},bindings:{}};(' + runtime.toString() + ')();</script></body></html>';
    await inlinePage(page1, html1, { 'persist.svg': (route) => route.fulfill({ status: 200, contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><rect width="4" height="4" fill="#333"/></svg>' }) });
    await page1.waitForFunction(() => document.documentElement.dataset.persistentPredecoded === 'true', null, { timeout: 5000 });
    const fact1 = await page1.evaluate(() => {
      const img = document.getElementById('persist-img');
      return { predecoded: img.dataset.predecoded, hasSrc: Boolean(img.getAttribute('src')), dataSrc: img.getAttribute('data-src'), complete: img.complete };
    });
    assert.equal(fact1.predecoded, 'true');
    assert.equal(fact1.hasSrc, true);
    assert.equal(fact1.dataSrc, null, 'data-src 预解码后移除');
    await page1.close();

    // 顺序翻屏 sec/1→5：常驻图 1 次请求、0 重载、0 闪烁
    const page2 = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    let persistRequests = 0;
    const screens = [1, 2, 3, 4, 5].map((n) => '<section class="screen' + (n === 1 ? ' is-current' : '') + '" data-screen="' + n + '"><button id="next-' + n + '" data-action type="button">next</button></section>').join('');
    const config = { language: 'zh-CN', actions: Object.fromEntries([1, 2, 3, 4, 5].map((n) => ['next-' + n, { type: 'next-section' }])), components: {}, links: {}, languageUrls: {}, social: {}, bindings: {} };
    const html2 = '<!doctype html><html><head><meta charset="utf-8"><style>'
      + ':root{--screen-duration:0ms;--panel-duration:0ms;--track-duration:0ms}[data-device]{position:relative;display:block;width:1280px;height:800px}[data-screen]{position:relative;display:block;width:1280px;height:800px}'
      + '[data-fixed]{position:fixed;left:0;top:0;width:100%;height:40px;z-index:10;pointer-events:none}'
      + '.is-enhanced .screen{position:absolute;inset:0;opacity:0;pointer-events:none}.is-enhanced .screen.is-current{opacity:1;pointer-events:auto}'
      + '</style></head><body><div data-device="pc">'
      + '<div data-fixed id="fixed-rail"><img id="persist-img" data-src="persist.svg" alt=""></div>'
      + screens + '</div><script>window.OnePageConfig=' + JSON.stringify(config) + ';(' + runtime.toString() + ')();</script></body></html>';
    await inlinePage(page2, html2, { 'persist.svg': (route) => { persistRequests += 1; return route.fulfill({ status: 200, contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><rect width="4" height="4" fill="#333"/></svg>' }); } });
    await page2.waitForFunction(() => document.documentElement.dataset.persistentPredecoded === 'true', null, { timeout: 5000 });
    for (let n = 1; n <= 4; n += 1) {
      await page2.locator('#next-' + n).click();
      await page2.waitForTimeout(80);
      const step = await page2.evaluate(() => {
        const img = document.getElementById('persist-img');
        const current = [...document.querySelectorAll('[data-screen]')].find((node) => node.classList.contains('is-current'));
        return { screen: current?.dataset.screen, complete: img.complete, naturalWidth: img.naturalWidth, visible: img.checkVisibility(), sameNode: img === document.getElementById('persist-img') };
      });
      assert.equal(step.screen, String(n + 1));
      assert.equal(step.complete, true);
      assert.ok(step.naturalWidth > 0, '常驻图应已解码可用');
      assert.equal(step.visible, true, '翻屏过程中常驻图不得闪烁隐藏');
    }
    assert.equal(persistRequests, 1, '常驻图翻屏全程只应请求一次（0 重载）');
    await page2.close();
  } finally {
    await browser.close();
  }
});

test('SC-D3 浏览器：轮播 4 向切页（指示点/箭头/拖拽/键盘）在有箭头与无箭头场景全通，指示点固定', { skip: skipWithoutPlaywright(), timeout: 180000 }, async () => {
  const { browser } = await launchChromium();
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 700 }, reducedMotion: 'no-preference' });
    const css = `
      *{box-sizing:border-box}:root{--track-duration:420ms}
      [data-device]{position:relative;display:block;width:1200px;height:700px}
      [data-screen]{position:relative;display:block;width:1200px;height:700px;overflow:hidden}
      [data-carousel]{position:absolute;left:100px;top:80px;width:600px;height:260px;display:block}
      [data-carousel-item]{position:relative;width:600px;height:260px;background:#334}
      [data-carousel-item] .label{color:#fff;font:16px sans-serif;padding:10px}
      .ind-list{position:absolute;left:120px;top:400px;display:flex;gap:10px;pointer-events:auto;z-index:5}
      .ind-list button{width:24px;height:24px;padding:0;pointer-events:auto}
      .hit-area{position:absolute;inset:0;pointer-events:auto}
      .arrow{position:absolute;top:360px;width:60px;height:30px;pointer-events:auto;z-index:6}
      .passive-wrap{position:absolute;left:0;top:0;width:1200px;height:700px}
      .screen-bg{position:absolute;inset:0;background:#111}
    `;
    const indicatorHost = (owner) => '<div id="ind-' + owner + '" class="ind-list" data-ind-for="' + owner + '"></div>';
    const segmentMarkup = (owner) => [0, 1, 2].map((n) => '<button type="button" class="ind-btn" data-carousel-segment data-carousel-page="' + n + '" data-carousel-target="' + owner + '" data-ind-for="' + owner + '" aria-label="' + (n + 1) + '"></button>').join('');
    const buildHtml = ({ owner, arrows = true, passive = false, segments = false }) => {
      const panels = [0, 1, 2].map((n) => '<div id="' + owner + '-p' + n + '" data-carousel-item data-item-key="' + owner + '-p' + n + '"' + (n === 0 ? '' : ' hidden inert') + '><span class="label">page' + n + '</span><div class="hit-area"></div>'
        + (segments ? '<div class="ind-list">' + segmentMarkup(owner) + '</div>' : '') + '</div>').join('');
      const inds = segments ? '' : indicatorHost(owner);
      const arrowHtml = arrows
        ? '<button id="prev-btn" class="arrow" style="left:20px" type="button" data-action data-page-arrow>prev</button>'
          + '<button id="next-btn" class="arrow" style="left:100px" type="button" data-action data-page-arrow>next</button>'
        : '';
      return '<!doctype html><html><head><meta charset="utf-8"><style>' + css + '</style></head><body>'
        + '<div class="passive-wrap"><div class="screen-bg" id="screen-bg"></div>'
        + '<div data-device="pc"><section id="screen" class="screen is-current" data-screen="1"><div class="screen-content">'
        + (passive ? '<div id="' + owner + '" data-carousel="' + owner + '" style="pointer-events:none">' : '<div id="' + owner + '" data-carousel="' + owner + '">')
        + panels + '</div>'
        + inds
        + arrowHtml + '</div></section></div></div></body></html>';
    };
    const makeConfig = (owner, arrows) => ({
      language: 'zh-CN', components: {}, links: {}, languageUrls: {}, social: {},
      bindings: { [owner]: { pagination: { kind: 'panels', panels: [owner + '-p0', owner + '-p1', owner + '-p2'] } } },
      actions: arrows ? {
        'prev-btn': { type: 'previous-page', targets: [owner] },
        'next-btn': { type: 'next-page', targets: [owner] },
      } : {},
    });
    const pageState = (owner) => page.evaluate((id) => {
      const panels = [...document.querySelectorAll('#' + id + ' [data-carousel-item]')];
      const visiblePanels = panels.filter((node) => !node.hidden && !node.inert).map((node) => node.id);
      const pressed = [...document.querySelectorAll('[aria-pressed="true"]')].filter((node) => {
        const rect = node.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0 && !node.closest('[hidden],[inert]');
      }).map((node) => node.dataset.carouselPage);
      return { visiblePanels, pressed };
    }, owner);
    const visibleIndicator = (owner, pageNo) => page.locator('[data-carousel-item]:not([hidden]) [data-carousel-page="' + pageNo + '"]');

    // 场景 A：有箭头 + 普通指示点
    let owner = 'car-a';
    await page.setContent(buildHtml({ owner, arrows: true, segments: true }));
    await page.evaluate((config) => { window.OnePageConfig = config; }, makeConfig(owner, true));
    await page.addScriptTag({ content: '(' + runtime.toString() + ')();' });
    await page.waitForTimeout(40);
    // 1) 指示点点击 0 -> 2
    await visibleIndicator(owner, 2).click();
    await page.waitForTimeout(120);
    assert.deepEqual(await pageState(owner), { visiblePanels: [owner + '-p2'], pressed: ['2'] });
    // 2) 左右箭头 2 -> 0 -> 1
    await page.locator('#next-btn').click();
    await page.waitForTimeout(120);
    assert.deepEqual((await pageState(owner)).visiblePanels, [owner + '-p0']);
    await page.locator('#prev-btn').click();
    await page.waitForTimeout(120);
    assert.deepEqual((await pageState(owner)).visiblePanels, [owner + '-p2']);
    // 3) 鼠标拖拽（dx<0 下一页）
    await page.mouse.move(500, 200);
    await page.mouse.down();
    await page.mouse.move(300, 200, { steps: 4 });
    await page.mouse.up();
    await page.waitForTimeout(120);
    assert.deepEqual((await pageState(owner)).visiblePanels, [owner + '-p0'], '鼠标左滑应下一页');
    // 4) 触摸拖拽（dx>0 上一页）
    await page.evaluate(({ x, y }) => {
      const target = document.elementFromPoint(x, y);
      target.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 7, isPrimary: true, button: 0, pointerType: 'touch', clientX: x, clientY: y }));
      document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 7, isPrimary: true, button: 0, pointerType: 'touch', clientX: x + 160, clientY: y }));
    }, { x: 300, y: 200 });
    await page.waitForTimeout(120);
    assert.deepEqual((await pageState(owner)).visiblePanels, [owner + '-p2'], '触摸右滑应上一页');
    // 5) 键盘方向键（焦点在指示点，通过 data-carousel-page 目标轮播）
    await visibleIndicator(owner, 2).focus();
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(120);
    assert.deepEqual((await pageState(owner)).visiblePanels, [owner + '-p0'], 'ArrowRight 下一页');
    await page.keyboard.press('ArrowLeft');
    await page.waitForTimeout(120);
    assert.deepEqual((await pageState(owner)).visiblePanels, [owner + '-p2'], 'ArrowLeft 上一页');
    // 6) 键盘焦点在 body 时唯一可见多页轮播也能响应
    await page.evaluate(() => { document.activeElement?.blur(); });
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(120);
    assert.deepEqual((await pageState(owner)).visiblePanels, [owner + '-p0'], '箭头键应命中当前屏唯一可见轮播');
    // 7) #380 指示点固定：箭头翻页动画中指示点坐标不变
    const indicatorSelector = '[data-carousel-segment]';
    const before = await page.evaluate((selector) => Object.fromEntries([...document.querySelectorAll(selector)].map((node) => {
      const rect = node.getBoundingClientRect();
      return [node.dataset.carouselPage, { x: rect.left, y: rect.top, w: rect.width, h: rect.height }];
    })), indicatorSelector);
    await page.locator('#next-btn').click();
    await page.waitForTimeout(80);
    const during = await page.evaluate(({ selector }) => ({
      pin: document.querySelectorAll('[data-moving-indicators]').length,
      rects: Object.fromEntries([...document.querySelectorAll(selector)].filter((node) => {
        const rect = node.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0 && getComputedStyle(node).visibility !== 'hidden';
      }).map((node) => {
        const rect = node.getBoundingClientRect();
        return [node.dataset.carouselPage, { x: rect.left, y: rect.top, w: rect.width, h: rect.height }];
      })),
    }), { selector: indicatorSelector });
    assert.ok(during.pin >= 1, '翻页动画中应有固定指示点层');
    for (const key of Object.keys(before)) {
      assert.ok(during.rects[key], '动画中指示点 ' + key + ' 应可见');
      assert.ok(Math.abs(during.rects[key].x - before[key].x) <= 0.5 && Math.abs(during.rects[key].y - before[key].y) <= 0.5,
        '动画中指示点 ' + key + ' 坐标必须固定');
    }
    await page.waitForTimeout(500);

    // 场景 B：无箭头 + 普通指示点，正常轮播区直接拖拽内容切页
    const passiveOwner = 'car-b';
    await page.setContent(buildHtml({ owner: passiveOwner, arrows: false, passive: false }));
    await page.evaluate((config) => { window.OnePageConfig = config; }, makeConfig(passiveOwner, false));
    await page.addScriptTag({ content: '(' + runtime.toString() + ')();' });
    await page.waitForTimeout(40);
    assert.deepEqual((await pageState(passiveOwner)).visiblePanels, [passiveOwner + '-p0']);
    // 指示点仍可点
    await page.locator('#ind-' + passiveOwner + ' [data-carousel-page="1"]').click();
    await page.waitForTimeout(120);
    assert.deepEqual((await pageState(passiveOwner)).visiblePanels, [passiveOwner + '-p1']);
    // 直接拖拽轮播区/内容（无箭头、普通指示点）
    await page.evaluate((panelId) => {
      document.getElementById(panelId).dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 9, isPrimary: true, button: 0, pointerType: 'mouse', clientX: 500, clientY: 300 }));
      document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 9, isPrimary: true, button: 0, pointerType: 'mouse', clientX: 320, clientY: 300 }));
    }, passiveOwner + '-p1');
    await page.waitForTimeout(120);
    assert.deepEqual((await pageState(passiveOwner)).visiblePanels, [passiveOwner + '-p2'], '无箭头正常轮播也应支持直接拖拽内容切页');
    // 键盘方向键在无箭头场景仍通过 data-carousel-page 目标轮播工作
    await page.locator('#ind-' + passiveOwner + ' [data-carousel-page="2"]').focus();
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(120);
    assert.deepEqual((await pageState(passiveOwner)).visiblePanels, [passiveOwner + '-p0']);

    // 场景 B2：#328 契约——带分段指示器的被动轮播壳，仅当落点进入轮播内容才触发
    const segmentOwner = 'car-c';
    await page.setContent(buildHtml({ owner: segmentOwner, arrows: false, passive: true, segments: true }));
    await page.evaluate((config) => { window.OnePageConfig = config; }, makeConfig(segmentOwner, false));
    await page.addScriptTag({ content: '(' + runtime.toString() + ')();' });
    await page.waitForTimeout(40);
    await page.evaluate(({ owner }) => {
      document.getElementById('screen').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 11, isPrimary: true, button: 0, pointerType: 'mouse', clientX: 500, clientY: 300 }));
      document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 11, isPrimary: true, button: 0, pointerType: 'mouse', clientX: 320, clientY: 300 }));
    }, { owner: segmentOwner });
    await page.waitForTimeout(120);
    assert.deepEqual((await pageState(segmentOwner)).visiblePanels, [segmentOwner + '-p1'], '带分段指示器的被动轮播在落点进入内容时应触发切页');

    // 场景 C：同屏两个多页轮播 + 各自 data-action 箭头，键盘方向键精确命中焦点箭头对应轮播
    const twoCarouselHtml = '<!doctype html><html><head><meta charset="utf-8"><style>'
      + ':root{--track-duration:0ms}[data-device]{position:relative;display:block;width:1200px;height:700px}'
      + '[data-screen]{position:relative;display:block;width:1200px;height:700px}'
      + '[data-carousel]{position:absolute;width:400px;height:160px;display:block}[data-carousel-item]{width:400px;height:160px}'
      + '</style></head><body><div data-device="pc"><section class="screen is-current" data-screen="1">'
      + ['x', 'y'].map((key) => '<div id="car-' + key + '" data-carousel="car-' + key + '" style="left:' + (key === 'x' ? 20 : 500) + 'px;top:40px">'
        + [0, 1, 2].map((n) => '<div id="car-' + key + '-p' + n + '" data-carousel-item' + (n === 0 ? '' : ' hidden inert') + '>page' + n + '</div>').join('')
        + '</div>'
        + '<button id="' + key + '-prev" type="button" data-action data-page-arrow style="position:absolute;left:' + (key === 'x' ? 20 : 500) + 'px;top:220px">prev</button>'
        + '<button id="' + key + '-next" type="button" data-action data-page-arrow style="position:absolute;left:' + (key === 'x' ? 100 : 580) + 'px;top:220px">next</button>').join('')
      + '</section></div></body></html>';
    const twoConfig = {
      language: 'zh-CN', components: {}, links: {}, languageUrls: {}, social: {},
      bindings: { 'car-x': { pagination: { kind: 'panels', panels: ['car-x-p0', 'car-x-p1', 'car-x-p2'] } }, 'car-y': { pagination: { kind: 'panels', panels: ['car-y-p0', 'car-y-p1', 'car-y-p2'] } } },
      actions: { 'x-prev': { type: 'previous-page', targets: ['car-x'] }, 'x-next': { type: 'next-page', targets: ['car-x'] }, 'y-prev': { type: 'previous-page', targets: ['car-y'] }, 'y-next': { type: 'next-page', targets: ['car-y'] } },
    };
    await page.setContent(twoCarouselHtml);
    await page.evaluate((config) => { window.OnePageConfig = config; }, twoConfig);
    await page.addScriptTag({ content: '(' + runtime.toString() + ')();' });
    await page.waitForTimeout(40);
    await page.locator('#x-next').focus();
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(80);
    assert.deepEqual((await pageState('car-x')).visiblePanels, ['car-x-p1']);
    assert.deepEqual((await pageState('car-y')).visiblePanels, ['car-y-p0'], '焦点在 x 箭头时不得切换 y 轮播');
    await page.locator('#y-prev').focus();
    await page.keyboard.press('ArrowLeft');
    await page.waitForTimeout(80);
    assert.deepEqual((await pageState('car-x')).visiblePanels, ['car-x-p1'], '焦点在 y 箭头时不得切换 x 轮播');
    assert.deepEqual((await pageState('car-y')).visiblePanels, ['car-y-p2']);
    await page.close();
  } finally {
    await browser.close();
  }
});

test('SC-D1/P2-4 渲染：导航装饰层位于偏移包装层时累加父级偏移定位 .nav-selection', () => {
  const s = 'component-set:nav-set';
  const screen = { id: 's1', role: 'sec', parentId: null, box: box(0, 0, 1920, 1080), parentBox: box(0, 0, 1920, 1080), pageBox: box(0, 0, 1920, 1080), status: 'determined', scope: 'page', name: 'sec/1', label: '1', ancestorIds: [] };
  const offRoot = { id: 'nav-off', scope: s, type: 'COMPONENT', role: 'btn', name: 'Property 1=normal', status: 'determined', parentId: 'nav-set', box: box(0, 0, 120, 60), parentBox: box(0, 0, 120, 60), pageBox: box(0, 0, 120, 60), ancestorIds: ['nav-set'] };
  const onRoot = { id: 'nav-on-v', scope: s, type: 'COMPONENT', role: 'btn', name: 'Property 1=highlight', status: 'determined', parentId: 'nav-set', box: box(0, 120, 120, 60), parentBox: box(0, 120, 120, 60), pageBox: box(0, 120, 120, 60), ancestorIds: ['nav-set'] };
  const wrap = { id: 'wrap', scope: s, type: 'FRAME', role: 'grp', name: 'grp/wrap', status: 'determined', parentId: 'nav-on-v', box: box(5, 125, 110, 50), parentBox: box(5, 5, 110, 50), pageBox: box(5, 125, 110, 50), ancestorIds: ['nav-set', 'nav-on-v'] };
  const deco = { id: 'deco', scope: s, type: 'RECTANGLE', role: 'img', name: 'img/deco', status: 'determined', parentId: 'wrap', box: box(15, 135, 20, 20), parentBox: box(10, 10, 20, 20), pageBox: box(15, 135, 20, 20), ancestorIds: ['nav-set', 'nav-on-v', 'wrap'] };
  const set = { id: 'nav-set', scope: s, type: 'COMPONENT_SET', role: 'btn', name: 'btn/nav', status: 'determined', box: box(0, 0, 120, 200), componentPropertyDefinitions: { 'Property 1': { type: 'VARIANT', variantOptions: ['normal', 'highlight'] } }, variants: [
    { id: 'nav-off', name: 'Property 1=normal', componentProperties: { 'Property 1': 'normal' }, nodes: [offRoot] },
    { id: 'nav-on-v', name: 'Property 1=highlight', componentProperties: { 'Property 1': 'highlight' }, nodes: [onRoot, wrap, deco] },
  ], nodes: [offRoot, onRoot, wrap, deco] };
  const nav = { id: 'nav1', scope: 'page', type: 'INSTANCE', role: 'btn', name: 'btn/nav', status: 'determined', parentId: 's1', box: box(600, 60, 120, 60), parentBox: box(600, 60, 120, 60), pageBox: box(600, 60, 120, 60), ancestorIds: ['s1'], action: { type: 'go-section', targets: [{ id: 's1', scope: 'page' }] } };
  const assets = [{ end: 'pc', nodeId: 'deco', path: 'assets/deco.png', box: box(15, 135, 20, 20), width: 1, height: 1 }];
  const inventory = { nodes: [screen, nav], attachments: { componentSets: [set], modals: [] }, relations: [{ status: 'determined', kind: 'instance-uses-variant', from: { id: 'nav1', scope: 'page' }, to: { id: 'nav-off', componentSetId: 'nav-set', scope: s } }], fonts: plainFonts };
  const built = buildSingle(inventory, assets);
  assert.match(built.files['css/styles.css'], /\.btn-[a-f0-9]+ \.nav-selection\{left:0\.075rem;top:0\.075rem;width:0\.1rem;height:0\.1rem\}/,
    '包装层 (5,5) + 装饰层 (10,10) 应累加为 15/200=0.075rem');
});

test('SC-D2/P2-5 渲染：dropmenu 线性渐变透传 opacity，径向/角度渐变不误输出 linear-gradient', () => {
  const handle = [{ x: 0, y: 0 }, { x: 1, y: 1 }];
  const stops = [{ position: 0, color: { r: 1, g: 0, b: 0, a: 1 } }, { position: 1, color: { r: 0, g: 0, b: 1, a: 1 } }];
  const linear = dropmenuFixture({ panelStyle: { radius: 8, fills: [{ type: 'GRADIENT_LINEAR', visible: true, opacity: 0.5, gradientHandlePositions: handle, gradientStops: stops }] }, panelOpacity: 1 }).built;
  const linearCss = linear.files['css/styles.css'];
  assert.match(linearCss, /background:linear-gradient\([^)]*rgba\(255,0,0,0\.5\)[^)]*rgba\(0,0,255,0\.5\)[^)]*\)/, '线性渐变 stop 必须叠加 fill.opacity');
  const radial = dropmenuFixture({ panelStyle: { radius: 8, fills: [{ type: 'GRADIENT_RADIAL', visible: true, opacity: 0.5, gradientHandlePositions: handle, gradientStops: stops }] }, panelOpacity: 1 }).built;
  const radialPanel = radial.files['css/styles.css'].split('\n').find((line) => line.includes('-expanded{')) ?? '';
  assert.doesNotMatch(radialPanel, /linear-gradient/, '非 GRADIENT_LINEAR 不得按线性渐变输出');
});

test('SC-D2/P2-7 集成：buildPage 产物自带 data-menu-arrow / menu-selected-mark / data-collapse 并可端到端交互', { skip: skipWithoutPlaywright(), timeout: 120000 }, async () => {
  const fixture = dropmenuFixture();
  const { built } = fixture;
  assert.equal(fixture.compiledOk, true, '夹具必须 100% 通过 compileOnePage');
  const html = built.files['cn.html'];
  assert.match(html, /class="menu-toggle"[^>]*>[^]*?data-menu-arrow/, 'dropmenu 关闭态箭头应带 data-menu-arrow');
  assert.equal((html.match(/data-menu-arrow/g) ?? []).length, 1, '仅箭头层可带 data-menu-arrow，不得误伤 img/icon 或 copy');
  assert.match(html, /menu-selected-mark/, '展开态选项装饰层应带 menu-selected-mark 类');
  assert.match(html, /data-collapse[^>]*data-state="off"/, '合法 grp/折叠面板应输出 data-collapse 与初始 off');
  assert.match(html, /data-collapse-toggle[^>]*aria-expanded="false"|aria-expanded="false"[^>]*data-collapse-toggle/, '顶部触发器初始即带 aria-expanded="false"');
  assert.match(html, /data-collapse-close[^>]*aria-expanded="false"|aria-expanded="false"[^>]*data-collapse-close/, '底部收起按钮初始即带 aria-expanded="false"');
  assert.match(html, /data-collapse-panel[^>]*hidden[^>]*inert|data-collapse-panel[^>]*inert[^>]*hidden/, '内容面板初始隐藏且 inert');
  assert.equal((html.match(/data-collapse-panel/g) ?? []).length, 1, '仅内容面板带 data-collapse-panel，标题不得误标');
  const titleDomId = built.trace.nodes.find((row) => row.nodeId === 'collapse-title')?.domId;
  const panelDomId = built.trace.nodes.find((row) => row.nodeId === 'collapse-panel')?.domId;
  assert.ok(titleDomId && panelDomId, '折叠标题与面板 DOM id 可定位');
  assert.doesNotMatch(html.match(new RegExp('<[^>]*id="' + titleDomId + '"[^>]*>'))[0], /data-collapse-panel/, '标题不得带 data-collapse-panel');
  const { browser } = await launchChromium();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
    await openBuilt(page, built);
    await page.waitForTimeout(120);
    const config = JSON.parse(JSON.parse(built.files['js/config.js'].match(/JSON\.parse\((.*)\)/)[1]));
    const openEntry = Object.entries(config.actions).find(([, action]) => action.type === 'open-modal');
    const toggleEntry = Object.entries(config.actions).find(([, action]) => action.type === 'toggle-menu');
    const selectEntries = Object.entries(config.actions).filter(([, action]) => action.type === 'menu-select');
    assert.ok(openEntry && toggleEntry && selectEntries.length >= 2);
    await page.locator('#' + openEntry[0]).click();
    await page.waitForTimeout(120);
    const arrowFacts = await page.evaluate(() => {
      const toggle = document.querySelector('.menu-toggle');
      const arrowImg = toggle?.querySelector('img[src*="arrow.png"], img[data-src*="arrow.png"]');
      const iconImg = toggle?.querySelector('img[src*="icon.png"], img[data-src*="icon.png"]');
      const arrowHost = toggle?.querySelector('[data-menu-arrow]');
      const iconHost = iconImg?.closest('[data-menu-arrow]');
      const dropCopy = [...(toggle?.querySelectorAll('*') ?? [])].find((node) => node.children.length === 0 && node.textContent?.trim() === '下拉选择');
      return {
        arrowCount: toggle?.querySelectorAll('[data-menu-arrow]').length ?? 0,
        arrowHost: Boolean(arrowHost),
        arrowImagePresent: Boolean(arrowImg),
        iconHost: Boolean(iconHost),
        dropCopyMarked: Boolean(dropCopy?.closest('[data-menu-arrow]')),
        dropCopyText: dropCopy?.textContent?.trim() ?? null,
      };
    });
    assert.deepEqual(arrowFacts, { arrowCount: 1, arrowHost: true, arrowImagePresent: true, iconHost: false, dropCopyMarked: false, dropCopyText: '下拉选择' },
      '仅 img/arrow 可带 data-menu-arrow，img/icon 与 copy/下拉选择 不得命中');
    await page.locator('#' + toggleEntry[0]).click();
    await page.waitForTimeout(120);
    const visibility = await page.evaluate(() => {
      const toggle = document.querySelector('.menu-toggle');
      const arrowHost = toggle?.querySelector('[data-menu-arrow]');
      const iconImg = toggle?.querySelector('img[src*="icon.png"], img[data-src*="icon.png"]');
      const iconHost = iconImg?.closest('.module') ?? iconImg;
      return {
        arrowVisibility: arrowHost ? getComputedStyle(arrowHost).visibility : null,
        iconVisibility: iconImg ? getComputedStyle(iconImg).visibility : null,
        iconHostVisibility: iconHost ? getComputedStyle(iconHost).visibility : null,
      };
    });
    assert.equal(visibility.arrowVisibility, 'hidden', '展开菜单后箭头隐藏');
    assert.equal(visibility.iconVisibility, 'visible', '展开菜单后普通图标保持可见');
    assert.equal(visibility.iconHostVisibility, 'visible', '普通图标宿主保持可见');
    assert.equal(await page.locator('[data-menu] .menu-selected-mark').count() > 0, true, '展开态选中装饰层存在');
    const markFacts = await page.evaluate(() => {
      const menu = document.querySelector('[data-menu]');
      const ticketCopy = [...(menu?.querySelectorAll('*') ?? [])].find((node) => node.children.length === 0 && node.textContent?.trim() === 'Ticket');
      const ticketImg = menu?.querySelector('img[src*="ticket.png"], img[data-src*="ticket.png"]');
      const checkImgs = [...(menu?.querySelectorAll('img[src*="check.png"], img[data-src*="check.png"]') ?? [])];
      return {
        ticketCopyMarked: Boolean(ticketCopy?.closest('.menu-selected-mark')),
        ticketImgMarked: Boolean(ticketImg?.closest('.menu-selected-mark')),
        checkTotal: checkImgs.length,
        checkMarked: checkImgs.filter((img) => Boolean(img.closest('.menu-selected-mark'))).length,
      };
    });
    assert.equal(markFacts.ticketCopyMarked, false, 'copy 文案 Ticket 不得标 menu-selected-mark');
    assert.equal(markFacts.ticketImgMarked, false, 'img/ticket 不得标 menu-selected-mark');
    assert.ok(markFacts.checkTotal >= 1 && markFacts.checkMarked === markFacts.checkTotal, 'img/check 必须正确带 menu-selected-mark：' + JSON.stringify(markFacts));
    await page.locator('#' + selectEntries[0][0]).click();
    await page.waitForTimeout(300);
    await page.locator('#' + toggleEntry[0]).click();
    await page.waitForTimeout(120);
    const markVisible = await page.evaluate(() => {
      const selected = document.querySelector('[data-menu] [data-action][aria-selected="true"]');
      const mark = selected?.querySelector('.menu-selected-mark');
      return Boolean(selected && mark && getComputedStyle(mark).visibility === 'visible');
    });
    assert.equal(markVisible, true, '选中选项的 menu-selected-mark 应可见');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(260);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(260);

    // 折叠面板：展开 + 顶部/底部/外部三处收起
    assert.equal(await page.locator('[data-collapse-toggle]').getAttribute('aria-expanded'), 'false');
    const collapseState = () => page.evaluate(({ titleId, panelId }) => {
      const host = document.querySelector('[data-collapse]');
      const panels = [...(host?.querySelectorAll('[data-collapse-panel]') ?? [])];
      const panel = panels[0];
      const top = host?.querySelector('[data-collapse-toggle]');
      const close = host?.querySelector('[data-collapse-close]');
      const title = document.getElementById(titleId);
      return {
        state: host?.dataset.state, panelCount: panels.length, panelId: panel?.id, hidden: panel?.hidden, inert: panel?.inert,
        topExpanded: top?.getAttribute('aria-expanded'), closeExpanded: close?.getAttribute('aria-expanded'),
        titleVisible: Boolean(title && !title.closest('[hidden],[inert]') && getComputedStyle(title).visibility === 'visible' && title.getBoundingClientRect().height > 0),
        titleMarked: Boolean(title?.hasAttribute('data-collapse-panel')),
      };
    }, { titleId: titleDomId, panelId: panelDomId });
    const collapsedExpected = { state: 'off', panelCount: 1, panelId: panelDomId, hidden: true, inert: true, topExpanded: 'false', closeExpanded: 'false', titleVisible: true, titleMarked: false };
    const expandedExpected = { state: 'on', panelCount: 1, panelId: panelDomId, hidden: false, inert: false, topExpanded: 'true', closeExpanded: 'true', titleVisible: true, titleMarked: false };
    assert.deepEqual(await collapseState(), collapsedExpected);
    const collapseImageId = domIdOf(built, 'collapse-image');
    const imageBefore = await page.evaluate((id) => {
      const img = document.getElementById(id)?.querySelector('img') ?? document.getElementById(id);
      return { src: img?.getAttribute('src'), dataSrc: img?.getAttribute('data-src') ?? null };
    }, collapseImageId);
    assert.equal(imageBefore.src, null, '折叠态内部图片初始未加载（无 src）');
    await page.locator('[data-collapse-toggle]').click();
    assert.deepEqual(await collapseState(), expandedExpected);
    await page.waitForFunction((id) => {
      const img = document.getElementById(id)?.querySelector('img') ?? document.getElementById(id);
      return Boolean(img && img.getAttribute('src') && img.complete && img.naturalWidth > 0);
    }, collapseImageId, { timeout: 5000 });
    const imageAfter = await page.evaluate((id) => {
      const img = document.getElementById(id)?.querySelector('img') ?? document.getElementById(id);
      return { src: img?.getAttribute('src'), naturalWidth: img?.naturalWidth };
    }, collapseImageId);
    assert.ok(imageAfter.src?.includes('assets/inside.png'), '展开后应立即为内部图片赋值 src：' + JSON.stringify(imageAfter));
    assert.ok(imageAfter.naturalWidth > 0, '展开后内部图片应已加载完成');
    await page.locator('[data-collapse-toggle]').click();
    assert.deepEqual(await collapseState(), collapsedExpected, '顶部触发器应收起且标题保持常驻可见');
    await page.locator('[data-collapse-toggle]').click();
    await page.locator('[data-collapse-close]').click();
    assert.deepEqual(await collapseState(), collapsedExpected, '底部收起按钮应收起且标题保持常驻可见');
    await page.locator('[data-collapse-toggle]').click();
    await page.mouse.click(1220, 760);
    assert.deepEqual(await collapseState(), collapsedExpected, '外部点击应收起且标题保持常驻可见');
    await page.close();
  } finally {
    await browser.close();
  }
});


function collapseFixture({ hostName = 'grp/折叠面板', children, hostBox = rect(50, 300, 300, 220) }) {
  const frame = (id, name, kids = [], extra = {}) => ({ id, name, type: 'FRAME', absoluteBoundingBox: extra.absoluteBoundingBox ?? rect(), children: kids, ...extra });
  const text = (id, name, characters, extra = {}) => ({ id, name, type: 'TEXT', characters, absoluteBoundingBox: extra.absoluteBoundingBox ?? rect(0, 0, 100, 20), style: { fontFamily: 'Fixture', fontWeight: 400 }, ...extra });
  const collapseActions = { collapseToggle: { type: 'copy-text', value: '' }, collapseClose: { type: 'copy-text', value: '' } };
  const host = frame('collapse-demo', hostName, children, { absoluteBoundingBox: hostBox });
  const page = frame('page', 'cn_pc', [frame('sec1', 'sec/1', [host], { absoluteBoundingBox: rect(0, 0, 1440, 900) })], { absoluteBoundingBox: rect(0, 0, 1440, 900) });
  const document = { id: 'doc', name: 'Canvas', type: 'CANVAS', children: [frame('shelf', '货架', [page])] };
  const compiled = compileOnePage(document, { requestedNodeId: 'page', config: { actions: collapseActions } });
  assert.equal(compiled.ok, true, JSON.stringify(compiled.issues));
  const built = buildPage({ baseLanguage: 'cn', ends: ['pc'], inventories: { pc: compiled }, manifest: { fonts: [FONT], assets: [] }, pairing: {} });
  return { built, compiled };
}

function domIdOf(built, nodeId) {
  const row = built.trace.nodes.find((item) => item.nodeId === nodeId && item.end === 'pc');
  assert.ok(row?.domId, '缺少 trace domId: ' + nodeId);
  return row.domId;
}

function frameRect(id, name, children = [], extra = {}) {
  return { id, name, type: 'FRAME', absoluteBoundingBox: extra.absoluteBoundingBox ?? rect(), children, ...extra };
}
function textRect(id, name, characters, extra = {}) {
  return { id, name, type: 'TEXT', characters, absoluteBoundingBox: extra.absoluteBoundingBox ?? rect(0, 0, 100, 20), style: { fontFamily: 'Fixture', fontWeight: 400 }, ...extra };
}

test('P2-1 折叠面板唯一内容选择：grp/标题 + 文字/详情，以及嵌套折叠宿主不误选', { skip: skipWithoutPlaywright(), timeout: 120000 }, async () => {
  // 正例 1：标题 grp 带标题文本 + 文字/详情 作为唯一内容面板
  const fixture1 = collapseFixture({
    children: [
      frameRect('title-group', 'grp/标题', [textRect('title-copy', '文字', '标题', { absoluteBoundingBox: rect(10, 5, 120, 20) })], { absoluteBoundingBox: rect(50, 292, 300, 30) }),
      frameRect('trigger', 'btn/展开@action=collapseToggle', [], { absoluteBoundingBox: rect(50, 322, 300, 36) }),
      textRect('detail-copy', '文字/详情', '详情', { absoluteBoundingBox: rect(50, 362, 300, 80) }),
      frameRect('close', 'btn/收起@action=collapseClose', [], { absoluteBoundingBox: rect(50, 450, 300, 36) }),
    ],
  });
  const html1 = fixture1.built.files['cn.html'];
  const titleGroupId = domIdOf(fixture1.built, 'title-group');
  const titleCopyId = domIdOf(fixture1.built, 'title-copy');
  const detailId = domIdOf(fixture1.built, 'detail-copy');
  assert.doesNotMatch(html1.match(new RegExp('<[^>]*id="' + titleGroupId + '"[^>]*>'))[0], /data-collapse-panel/, 'grp/标题 不得带 data-collapse-panel');
  assert.doesNotMatch(html1.match(new RegExp('<[^>]*id="' + titleCopyId + '"[^>]*>'))[0], /data-collapse-panel/, '标题文本不得带 data-collapse-panel');
  assert.match(html1.match(new RegExp('<[^>]*id="' + detailId + '"[^>]*>'))[0], /data-collapse-panel[^>]*hidden[^>]*inert|data-collapse-panel[^>]*inert[^>]*hidden/, '文字/详情 应作为唯一内容面板隐藏 inert');
  assert.equal((html1.match(/data-collapse-panel/g) ?? []).length, 1, '只允许一个折叠面板标记');

  // 正例 2：外层宿主直接含内层嵌套宿主 + 外层 grp/内容
  const fixture2 = collapseFixture({
    children: [
      frameRect('outer-trigger', 'btn/展开@action=collapseToggle', [], { absoluteBoundingBox: rect(50, 300, 300, 36) }),
      frameRect('inner-host', 'grp/折叠内面板', [
        frameRect('inner-trigger', 'btn/展开@action=collapseToggle', [], { absoluteBoundingBox: rect(60, 340, 240, 30) }),
        frameRect('inner-content', 'grp/内容', [], { absoluteBoundingBox: rect(60, 374, 240, 40) }),
        frameRect('inner-close', 'btn/收起@action=collapseClose', [], { absoluteBoundingBox: rect(60, 418, 240, 30) }),
      ], { absoluteBoundingBox: rect(50, 340, 300, 120) }),
      frameRect('outer-content', 'grp/内容', [], { absoluteBoundingBox: rect(60, 470, 280, 40) }),
      frameRect('outer-close', 'btn/收起@action=collapseClose', [], { absoluteBoundingBox: rect(50, 514, 300, 34) }),
    ],
  });
  const html2 = fixture2.built.files['cn.html'];
  const innerHostId = domIdOf(fixture2.built, 'inner-host');
  const innerContentId = domIdOf(fixture2.built, 'inner-content');
  const outerContentId = domIdOf(fixture2.built, 'outer-content');
  assert.doesNotMatch(html2.match(new RegExp('<[^>]*id="' + innerHostId + '"[^>]*>'))[0], /data-collapse-panel/, '嵌套宿主自身不得标为面板');
  assert.match(html2.match(new RegExp('<[^>]*id="' + outerContentId + '"[^>]*>'))[0], /data-collapse-panel/, '外层 grp/内容 应标为面板');
  assert.match(html2.match(new RegExp('<[^>]*id="' + innerContentId + '"[^>]*>'))[0], /data-collapse-panel/, '内层宿主自己的 grp/内容 应标为内层面板');

  const { browser } = await launchChromium();
  try {
    const page1 = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
    await openBuilt(page1, fixture1.built);
    assert.equal(await page1.locator('#' + detailId).isHidden(), true);
    await page1.locator('[data-collapse-toggle]').click();
    assert.equal(await page1.locator('#' + detailId).isVisible(), true, '文字/详情 面板应可展开');
    await page1.locator('[data-collapse-close]').click();
    assert.equal(await page1.locator('#' + detailId).isHidden(), true, '文字/详情 面板应可收起');
    await page1.close();

    const page2 = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
    await openBuilt(page2, fixture2.built);
    const outerHostId = domIdOf(fixture2.built, 'collapse-demo');
    assert.equal(await page2.locator('#' + outerContentId).isHidden(), true);
    await page2.locator('#' + outerHostId + ' [data-collapse-toggle]').first().click();
    assert.equal(await page2.locator('#' + outerContentId).isVisible(), true, '外层内容面板应可展开');
    assert.equal(await page2.locator('#' + innerContentId).isHidden(), true, '外层展开不应连带显示内层内容');
    await page2.locator('#' + outerHostId + ' [data-collapse-close]').last().click();
    assert.equal(await page2.locator('#' + outerContentId).isHidden(), true, '外层内容面板应可收起');
    await page2.close();
  } finally {
    await browser.close();
  }
});

test('P2-2 禁用变体：初始 disable 实例渲染即带 aria-disabled，大写 Disabled 切态同步且阻断动作命中', { skip: skipWithoutPlaywright(), timeout: 120000 }, async () => {
  const variantRoot = (id, name, value) => ({ id, scope: 'component-set:set1', type: 'COMPONENT', name, status: 'unknown', box: rect(0, 0, 80, 36), parentBox: rect(0, 0, 80, 36), parentId: 'set1', ancestorIds: ['set1'], componentProperties: { 'Property 1': value } });
  const vNormal = { id: 'v-normal', name: 'Property 1=Normal', componentProperties: { 'Property 1': 'Normal' }, nodes: [variantRoot('v-normal', 'Property 1=Normal', 'Normal')] };
  const vDisabled = { id: 'v-disabled', name: 'Property 1=Disabled', componentProperties: { 'Property 1': 'Disabled' }, nodes: [variantRoot('v-disabled', 'Property 1=Disabled', 'Disabled')] };
  const componentSet = { id: 'set1', type: 'COMPONENT_SET', name: 'btn/状态按钮', box: rect(0, 0, 80, 80), componentPropertyDefinitions: { 'Property 1': { type: 'VARIANT', variantOptions: ['Normal', 'Disabled'] } }, variants: [vNormal, vDisabled], nodes: [
    { id: 'set1', scope: 'component-set:set1', type: 'COMPONENT_SET', name: 'btn/状态按钮', status: 'determined', role: 'btn' },
    ...vNormal.nodes, ...vDisabled.nodes,
  ] };
  const screen = { id: 's1', role: 'sec', parentId: null, box: box(0, 0, 750, 1400), parentBox: box(0, 0, 750, 1400), pageBox: box(0, 0, 750, 1400), status: 'determined', scope: 'page', name: 'sec/1', label: '1', ancestorIds: [] };
  const inst = { id: 'inst-disabled', role: 'btn', type: 'INSTANCE', name: 'btn/状态按钮', status: 'determined', scope: 'page', parentId: 's1', box: box(100, 100, 80, 36), parentBox: box(100, 100, 80, 36), pageBox: box(100, 100, 80, 36), ancestorIds: ['s1'], action: { type: 'toggle-state', target: { id: 'inst-disabled', scope: 'page' }, property: 'Property 1' }, bindings: { state: { mapping: { property: 'Property 1', values: { Normal: 'Normal', Disabled: 'Disabled' } } } } };
  const inventory = { nodes: [screen, inst], attachments: { componentSets: [componentSet] }, relations: [{ status: 'determined', kind: 'instance-uses-variant', from: { id: 'inst-disabled', scope: 'page' }, to: { id: 'v-disabled', componentSetId: 'set1', scope: 'component-set:set1' } }], fonts: plainFonts };
  const built = buildPage({ baseLanguage: 'cn', ends: ['mobile'], inventories: { mobile: inventory }, manifest: { fonts: [FONT], assets: [
    { end: 'mobile', nodeId: 'v-normal', path: 'assets/normal.png', box: box(0, 0, 80, 36), width: 1, height: 1 },
    { end: 'mobile', nodeId: 'v-disabled', path: 'assets/disabled.png', box: box(0, 0, 80, 36), width: 1, height: 1 },
  ] }, pairing: {} });
  const html = built.files['cn.html'];
  const css = built.files['css/styles.css'];
  assert.match(html, /data-state="Disabled"[^>]*aria-disabled="true"/, '初始 Disabled 实例渲染即带 aria-disabled=true');
  assert.match(css, /\[data-state="disable" i\]\[data-action\]:not\(\[data-page-arrow\]\),\[data-state="disabled" i\]\[data-action\]:not\(\[data-page-arrow\]\),\[data-state="disable" i\] \[data-action\]:not\(\[data-page-arrow\]\),\[data-state="disabled" i\] \[data-action\]:not\(\[data-page-arrow\]\)\{pointer-events:none;cursor:not-allowed\}/);

  const config = { language: 'zh-CN', actions: {
    'set-disabled': { type: 'set-state', targets: ['state-host'], value: 'Disabled' },
    'set-normal': { type: 'set-state', targets: ['state-host'], value: 'Normal' },
  }, components: {}, links: {}, languageUrls: {}, social: {}, bindings: {} };
  const synthetic = '<!doctype html><html><head><meta charset="utf-8"><style>' + css + '</style></head><body>'
    + '<div data-device="mobile"><section class="screen is-current" data-screen="1">'
    + '<button id="set-disabled" data-action type="button">disable</button><button id="set-normal" data-action type="button">normal</button>'
    + '<div id="state-host" data-state="Normal"><div data-variant-value="Normal"><button id="inside-action" data-action type="button">action</button></div>'
    + '<div data-variant-value="Disabled" hidden inert><button data-action type="button">action</button></div></div>'
    + '<div id="init-disabled" data-state="Disabled"><div data-variant-value="Disabled"><button id="init-action" data-action type="button">action</button></div></div>'
    + '</section></div><script>window.OnePageConfig=' + JSON.stringify(config) + ';(' + runtime.toString() + ')();</script></body></html>';
  const { browser } = await launchChromium();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 800 }, reducedMotion: 'reduce' });
    await page.setContent(synthetic);
    await page.waitForFunction(() => document.documentElement.classList.contains('is-enhanced'));
    assert.equal(await page.locator('#init-disabled').getAttribute('aria-disabled'), 'true', '运行时初始化同步大写 Disabled 的 aria-disabled');
    await page.locator('#set-disabled').click();
    const facts = await page.evaluate(() => ({
      state: document.getElementById('state-host').dataset.state,
      disabled: document.getElementById('state-host').getAttribute('aria-disabled'),
      pointerEvents: getComputedStyle(document.getElementById('inside-action')).pointerEvents,
    }));
    assert.deepEqual(facts, { state: 'Disabled', disabled: 'true', pointerEvents: 'none' });
    await page.locator('#set-normal').click();
    const reset = await page.evaluate(() => ({ disabled: document.getElementById('state-host').getAttribute('aria-disabled'), pointerEvents: getComputedStyle(document.getElementById('inside-action')).pointerEvents }));
    assert.deepEqual(reset, { disabled: null, pointerEvents: 'auto' });
    await page.close();

    // buildPage 产出的宿主自身带 data-action 且初始 Disabled：CSS 阻断命中，button.click() 也不得改变状态
    const builtPage = await browser.newPage({ viewport: { width: 390, height: 800 }, reducedMotion: 'reduce' });
    await openBuilt(builtPage, built, { width: 390, height: 800 });
    const hostButton = builtPage.locator('[data-state="Disabled"][data-action]');
    assert.equal(await hostButton.count(), 1, '渲染产物中 Disabled 宿主自身带 data-action');
    const builtBefore = await hostButton.evaluate((node) => ({ pointerEvents: getComputedStyle(node).pointerEvents, state: node.dataset.state, disabled: node.getAttribute('aria-disabled') }));
    assert.deepEqual(builtBefore, { pointerEvents: 'none', state: 'Disabled', disabled: 'true' });
    await hostButton.evaluate((node) => node.click());
    await builtPage.waitForTimeout(80);
    const builtAfter = await hostButton.evaluate((node) => ({ state: node.dataset.state, disabled: node.getAttribute('aria-disabled') }));
    assert.deepEqual(builtAfter, { state: 'Disabled', disabled: 'true' }, 'Disabled 宿主点击（含 button.click()）不得改变状态');
    await builtPage.close();
  } finally {
    await browser.close();
  }
});

test('P2-3 预解码不得抢占 data-remote-src 动态图：保留 data-src，翻到该屏后请求 remote 地址', { skip: skipWithoutPlaywright(), timeout: 120000 }, async () => {
  const html = '<!doctype html><html><head><meta charset="utf-8"><style>'
    + ':root{--screen-duration:0ms}[data-device]{position:relative;display:block;width:1280px;height:800px}'
    + '[data-screen]{position:relative;display:block;width:1280px;height:800px}[data-fixed]{position:fixed;left:0;top:0;width:100%;height:40px;pointer-events:none}'
    + '.is-enhanced .screen{position:absolute;inset:0;opacity:0;pointer-events:none}.is-enhanced .screen.is-current{opacity:1;pointer-events:auto}'
    + '</style></head><body><div data-device="pc">'
    + '<div data-fixed data-fixed-from="2" id="fixed2" hidden inert><img id="remote-img" data-src="fallback.svg" data-remote-src="http://inline.invalid/remote.svg" alt=""></div>'
    + '<section class="screen is-current" data-screen="1"><button id="next-1" data-action type="button">next</button></section>'
    + '<section class="screen" data-screen="2"><button id="next-2" data-action type="button">next</button></section>'
    + '</div><script>window.OnePageConfig=' + JSON.stringify({ language: 'zh-CN', actions: { 'next-1': { type: 'next-section' }, 'next-2': { type: 'next-section' } }, components: {}, links: {}, languageUrls: {}, social: {}, bindings: {} }) + ';(' + runtime.toString() + ')();</script></body></html>';
  let fallbackRequests = 0;
  let remoteRequests = 0;
  const svg = (color) => '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><rect width="4" height="4" fill="' + color + '"/></svg>';
  const { browser } = await launchChromium();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
    await inlinePage(page, html, {
      'fallback.svg': (route) => { fallbackRequests += 1; return route.fulfill({ status: 200, contentType: 'image/svg+xml', body: svg('#333') }); },
      'remote.svg': (route) => { remoteRequests += 1; return route.fulfill({ status: 200, contentType: 'image/svg+xml', body: svg('#f00') }); },
    });
    await page.waitForFunction(() => document.documentElement.dataset.persistentPredecoded === 'true', null, { timeout: 5000 });
    const afterLoad = await page.evaluate(() => {
      const img = document.getElementById('remote-img');
      return { dataSrc: img.getAttribute('data-src'), remoteSrc: img.getAttribute('data-remote-src'), src: img.getAttribute('src'), predecoded: img.dataset.predecoded ?? null };
    });
    assert.deepEqual(afterLoad, { dataSrc: 'fallback.svg', remoteSrc: 'http://inline.invalid/remote.svg', src: null, predecoded: null }, 'data-remote-src 图片必须完整保留给 images() 管线');
    assert.equal(fallbackRequests, 0, '预解码不得提前请求 fallback');
    await page.locator('#next-1').click();
    await page.waitForFunction(() => {
      const img = document.getElementById('remote-img');
      return img?.getAttribute('src')?.includes('remote.svg') && img.complete && img.naturalWidth > 0;
    }, null, { timeout: 5000 });
    await page.waitForTimeout(120);
    const afterFlip = await page.evaluate(() => ({ src: document.getElementById('remote-img').getAttribute('src'), visible: document.getElementById('remote-img').checkVisibility() }));
    assert.ok(afterFlip.src.includes('/remote.svg'), '翻到第 2 屏后应使用 remote 地址');
    assert.equal(afterFlip.visible, true);
    assert.ok(remoteRequests >= 1, '必须真实请求 /remote.svg');
    assert.equal(fallbackRequests, 0, '不得锁死在 fallback');
    await page.close();
  } finally {
    await browser.close();
  }
});

test('P2-4 fitMenu 表单避让：输入框在下方与短视口上方两种布局均零相交', { skip: skipWithoutPlaywright(), timeout: 120000 }, async () => {
  const css = navFixture().built.files['css/styles.css'];
  const baseConfig = { language: 'zh-CN', actions: { 'menu-toggle': { type: 'toggle-menu', targets: ['menu-panel'] } }, components: {}, links: {}, languageUrls: {}, social: {}, bindings: {} };
  const buildForm = ({ inputTop, triggerTop, viewportLabel }) => '<!doctype html><html><head><meta charset="utf-8"><style>' + css
    + 'body{margin:0}#form{position:absolute;left:20px;top:0;width:400px;height:100vh}'
    + '#below-input{position:absolute;left:20px;top:' + inputTop + 'px;width:240px;height:40px;font-size:16px}'
    + '.menu-toggle{position:absolute;left:20px;top:' + triggerTop + 'px;width:240px;height:36px;background:#eee;pointer-events:auto}'
    + '#menu-panel{--menu-height:220px;--menu-width:240px;width:240px}#menu-panel .opt{height:40px;background:#ddd}'
    + '</style></head><body><div data-device="pc"><form id="form">'
    + '<input id="below-input" type="text">'
    + '<button id="menu-toggle" class="menu-toggle" type="button" data-action aria-expanded="false" aria-controls="menu-panel">toggle</button>'
    + '<div id="menu-panel" class="menu-panel" data-overlay data-menu data-dismiss-outside hidden inert tabindex="-1">'
    + Array.from({ length: 6 }, (_, index) => '<div class="opt">opt' + index + '</div>').join('')
    + '</div></form></div><script>window.OnePageConfig=' + JSON.stringify(baseConfig) + ';(' + runtime.toString() + ')();</script></body></html>';
  const { browser } = await launchChromium();
  try {
    // 下方输入框：触发器 y=20..56，输入框 y=160..200，菜单自然高 220 > 净空间，应停在输入框上方
    const pageDown = await browser.newPage({ viewport: { width: 600, height: 700 }, reducedMotion: 'reduce' });
    await pageDown.setContent(buildForm({ inputTop: 160, triggerTop: 20 }));
    await pageDown.waitForFunction(() => document.documentElement.classList.contains('is-enhanced'));
    await pageDown.locator('#menu-toggle').click();
    await pageDown.waitForTimeout(80);
    const downFacts = await pageDown.evaluate(() => {
      const panel = document.getElementById('menu-panel').getBoundingClientRect();
      const input = document.getElementById('below-input').getBoundingClientRect();
      const trigger = document.getElementById('menu-toggle').getBoundingClientRect();
      const overlap = !(panel.right <= input.left || panel.left >= input.right || panel.bottom <= input.top || panel.top >= input.bottom);
      return { overlap, panel: panel.toJSON(), input: input.toJSON(), trigger: trigger.toJSON() };
    });
    assert.equal(downFacts.overlap, false, '下方输入框布局：菜单不得与输入框相交：' + JSON.stringify(downFacts));
    assert.ok(downFacts.panel.height > 0 && downFacts.panel.top >= downFacts.trigger.bottom - 0.5, JSON.stringify(downFacts));
    assert.ok(downFacts.panel.bottom <= downFacts.input.top + 0.5, JSON.stringify(downFacts));
    await pageDown.close();

    // 上方输入框 + 短视口：输入框 y=10..50，触发器 y=130..166，视口高 220，下方仅 54px、上方净 80px，应向上展开且不碰输入框
    const pageUp = await browser.newPage({ viewport: { width: 600, height: 220 }, reducedMotion: 'reduce' });
    await pageUp.setContent(buildForm({ inputTop: 10, triggerTop: 130 }));
    await pageUp.waitForFunction(() => document.documentElement.classList.contains('is-enhanced'));
    await pageUp.locator('#menu-toggle').click();
    await pageUp.waitForTimeout(80);
    const upFacts = await pageUp.evaluate(() => {
      const panel = document.getElementById('menu-panel').getBoundingClientRect();
      const input = document.getElementById('below-input').getBoundingClientRect();
      const trigger = document.getElementById('menu-toggle').getBoundingClientRect();
      const overlap = !(panel.right <= input.left || panel.left >= input.right || panel.bottom <= input.top || panel.top >= input.bottom);
      return { overlap, panel: panel.toJSON(), input: input.toJSON(), trigger: trigger.toJSON() };
    });
    assert.equal(upFacts.overlap, false, '上方输入框短视口布局：菜单不得与输入框相交：' + JSON.stringify(upFacts));
    assert.ok(upFacts.panel.height > 0, JSON.stringify(upFacts));
    assert.ok(upFacts.panel.bottom <= upFacts.trigger.top + 0.5, '应向上展开停在触发器上方：' + JSON.stringify(upFacts));
    assert.ok(upFacts.panel.top >= upFacts.input.bottom - 0.5, '菜单不得覆盖上方输入框：' + JSON.stringify(upFacts));
    await pageUp.close();
  } finally {
    await browser.close();
  }
});


test('P2-2 navArt 通过 selection.set 选取高亮变体独占装饰层，产出 nav-selection 与成对正反态规则', () => {
  const s = 'component-set:nav-set';
  const screen = { id: 's1', role: 'sec', parentId: null, box: box(0, 0, 1920, 1080), parentBox: box(0, 0, 1920, 1080), pageBox: box(0, 0, 1920, 1080), status: 'determined', scope: 'page', name: 'sec/1', label: '1', ancestorIds: [] };
  const normalRoot = { id: 'nav-normal', scope: s, type: 'COMPONENT', role: 'btn', name: 'Property 1=normal', status: 'determined', parentId: 'nav-set', box: box(0, 0, 120, 60), parentBox: box(0, 0, 120, 60), pageBox: box(0, 0, 120, 60), ancestorIds: ['nav-set'] };
  const normalIcon = { id: 'normal-icon', scope: s, type: 'RECTANGLE', role: 'img', name: 'img/icon', status: 'determined', parentId: 'nav-normal', box: box(10, 10, 20, 20), parentBox: box(10, 10, 20, 20), pageBox: box(10, 10, 20, 20), ancestorIds: ['nav-set', 'nav-normal'] };
  const highlightRoot = { id: 'nav-highlight', scope: s, type: 'COMPONENT', role: 'btn', name: 'Property 1=highlight', status: 'determined', parentId: 'nav-set', box: box(0, 120, 120, 60), parentBox: box(0, 120, 120, 60), pageBox: box(0, 120, 120, 60), ancestorIds: ['nav-set'] };
  const highlightIcon = { id: 'hi-icon', scope: s, type: 'RECTANGLE', role: 'img', name: 'img/icon', status: 'determined', parentId: 'nav-highlight', box: box(10, 130, 20, 20), parentBox: box(10, 10, 20, 20), pageBox: box(10, 130, 20, 20), ancestorIds: ['nav-set', 'nav-highlight'] };
  const highlightDeco = { id: 'hi-deco', scope: s, type: 'RECTANGLE', role: 'img', name: 'img/highlight-deco', status: 'determined', parentId: 'nav-highlight', box: box(40, 140, 30, 30), parentBox: box(40, 20, 30, 30), pageBox: box(40, 140, 30, 30), ancestorIds: ['nav-set', 'nav-highlight'] };
  const set = { id: 'nav-set', scope: s, type: 'COMPONENT_SET', role: 'btn', name: 'btn/nav', status: 'determined', box: box(0, 0, 120, 200), componentPropertyDefinitions: { 'Property 1': { type: 'VARIANT', variantOptions: ['normal', 'highlight'] } }, variants: [
    { id: 'nav-normal', name: 'Property 1=normal', componentProperties: { 'Property 1': 'normal' }, nodes: [normalRoot, normalIcon] },
    { id: 'nav-highlight', name: 'Property 1=highlight', componentProperties: { 'Property 1': 'highlight' }, nodes: [highlightRoot, highlightIcon, highlightDeco] },
  ], nodes: [normalRoot, normalIcon, highlightRoot, highlightIcon, highlightDeco] };
  const nav1 = { id: 'nav1', scope: 'page', type: 'INSTANCE', role: 'btn', name: 'btn/nav', status: 'determined', parentId: 's1', box: box(600, 60, 120, 60), parentBox: box(600, 60, 120, 60), pageBox: box(600, 60, 120, 60), ancestorIds: ['s1'], action: { type: 'go-section', targets: [{ id: 's1', scope: 'page' }] } };
  const nav1Deco = { id: 'Inav1;hi-deco', scope: 'page', type: 'RECTANGLE', role: 'img', name: 'img/highlight-deco', status: 'determined', parentId: 'nav1', box: box(640, 80, 30, 30), parentBox: box(40, 20, 30, 30), pageBox: box(640, 80, 30, 30), ancestorIds: ['s1', 'nav1'] };
  const nav2 = { id: 'nav2', scope: 'page', type: 'INSTANCE', role: 'btn', name: 'btn/nav', status: 'determined', parentId: 's1', box: box(800, 60, 120, 60), parentBox: box(800, 60, 120, 60), pageBox: box(800, 60, 120, 60), ancestorIds: ['s1'], action: { type: 'go-section', targets: [{ id: 's1', scope: 'page' }] } };
  const assets = [
    { end: 'pc', nodeId: 'normal-icon', path: 'assets/icon.png', sha256: '1'.repeat(64), box: box(10, 10, 20, 20), width: 1, height: 1 },
    { end: 'pc', nodeId: 'hi-icon', path: 'assets/icon.png', sha256: '1'.repeat(64), box: box(10, 130, 20, 20), width: 1, height: 1 },
    { end: 'pc', nodeId: 'hi-deco', path: 'assets/highlight.png', sha256: '2'.repeat(64), box: box(40, 140, 30, 30), width: 1, height: 1 },
    { end: 'pc', nodeId: 'Inav1;hi-deco', path: 'assets/highlight.png', sha256: '2'.repeat(64), box: box(640, 80, 30, 30), width: 1, height: 1 },
  ];
  const inventory = { nodes: [screen, nav1, nav1Deco, nav2], attachments: { componentSets: [set], modals: [] }, relations: [
    { status: 'determined', kind: 'instance-uses-variant', from: { id: 'nav1', scope: 'page' }, to: { id: 'nav-highlight', componentSetId: 'nav-set', scope: s } },
    { status: 'determined', kind: 'instance-uses-variant', from: { id: 'nav2', scope: 'page' }, to: { id: 'nav-normal', componentSetId: 'nav-set', scope: s } },
  ], fonts: plainFonts };
  const built = buildSingle(inventory, assets);
  const html = built.files['cn.html'];
  const css = built.files['css/styles.css'];
  assert.match(html, /class="art nav-selection"[^>]*data-src="assets\/highlight\.png"/, '非选中态实例应选用高亮独占装饰层 hi-deco 作为 nav-selection');
  assert.doesNotMatch(html.match(/<img class="art nav-selection"[^>]*>/)?.[0] ?? '', /assets\/icon\.png/, '不得误选跨变体复用素材的共享图标层');
  assert.match(css, /\[data-nav-control\]:not\(\[aria-current="true"\]\) \.img-[a-f0-9]+\{visibility:hidden\}/, '独占装饰层应输出非激活隐藏规则');
  assert.match(css, /\[data-nav-control\]\[aria-current="true"\] \.img-[a-f0-9]+\{visibility:visible\}/, '独占装饰层应输出激活显示规则');
});
