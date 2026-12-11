import assert from 'node:assert/strict';
import { test } from 'node:test';
import { skipWithoutPlaywright } from './helpers/env.mjs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { createServer } from 'node:http';
import { buildPage, vectorUnrenderable } from '../src/c-page-render.mjs';

const rect = (x, y, w, h) => ({ x, y, w, h });
const font = { sha256: '9'.repeat(64), faces: ['Face/400'], path: 'css/font/' + '9'.repeat(64) + '.woff2' };
const fonts = { resources: { face: { digest: 'sha256:' + font.sha256, axes: { wght: { min: 100, max: 900 } } } } };

// 勾选按钮组件集 fixture：变体内部是无名的布尔运算（带填充路径）、
// 矩形（透明填充 + 内描边）、矢量（空填充）——与火炬真机 1944:12030 同构。
const HI_PATH = 'M46.4 2.6L37.4 11L37.4 38.7L0 38.7L0 1.3L37.4 1.3L37.4 6L43.9 0L46.4 2.6Z';
const NO_PATH = 'M37.4 37.4L0 37.4L0 0L37.4 0L37.4 37.4ZM3.1 34.2L34.2 34.2L34.2 3.1L3.1 3.1L3.1 34.2Z';

function mkVariant(vid, name, y, boolId, rectId, boolPath) {
  return {
    id: vid, type: 'COMPONENT', name, box: rect(9078, y, 46.4, 38.7), order: 0, status: 'unknown', behavior: 'none', componentProperties: {},
    nodes: [
      { id: vid, scope: 'component-set:set1', type: 'COMPONENT', name, status: 'unknown',
        box: rect(9078, y, 46.4, 38.7), parentBox: rect(20, y - 10742, 46.4, 38.7), parentId: 'set1',
        style: { fills: [{ type: 'SOLID', visible: false, color: { r: 1, g: 1, b: 1, a: 1 } }] }, ancestorIds: ['set1'] },
      { id: boolId, scope: 'component-set:set1', type: 'BOOLEAN_OPERATION', name: 'Union', status: 'skipped', why: 'art-fragment',
        parentId: vid, box: rect(9078, y, 46.4, 38.7), parentBox: rect(0, 0, 46.4, 38.7),
        localSize: { w: 46.4, h: 38.7 }, fillGeometry: [{ path: boolPath, windingRule: 'NONZERO' }],
        relativeTransform: [[1, 0, 0], [0, 1, 0]],
        style: { fills: [{ type: 'SOLID', blendMode: 'NORMAL', color: { r: 1, g: 0.96, b: 0.93, a: 1 } }] }, ancestorIds: ['set1', vid] },
      { id: rectId, scope: 'component-set:set1', type: 'RECTANGLE', name: 'Rectangle 34', status: 'skipped', why: 'art-fragment',
        parentId: vid, box: rect(9078, y + 1.3, 37.4, 37.4), parentBox: rect(0, 1.3, 37.4, 37.4),
        style: { fills: [{ type: 'SOLID', opacity: 0, color: { r: 1, g: 1, b: 1, a: 1 } }], strokeColor: { r: 1, g: 1, b: 1, a: 1 }, strokeWeight: 3.1, strokeAlign: 'INSIDE' },
        ancestorIds: ['set1', vid] },
    ],
  };
}

function checkboxInventory(extra = {}) {
  const variantHi = mkVariant('v31', 'Property 1=highlight', 10762, 'v32', 'v33', HI_PATH);
  const variantNo = mkVariant('v35', 'Property 1=normal', 10820, 'v36', 'v37', NO_PATH);
  const componentSet = {
    id: 'set1', type: 'COMPONENT_SET', name: 'btn/勾选按钮',
    box: rect(9058, 10742, 86.4, 137.4),
    componentPropertyDefinitions: { 'Property 1': { type: 'VARIANT', variantOptions: ['highlight', 'normal'] } },
    variants: [variantHi, variantNo],
    nodes: [
      { id: 'set1', scope: 'component-set:set1', type: 'COMPONENT_SET', name: 'btn/勾选按钮', status: 'determined', role: 'btn' },
      ...variantHi.nodes, ...variantNo.nodes,
    ],
  };
  const screen = { id: 's1', role: 'sec', parentId: null, box: rect(0, 0, 750, 1624), parentBox: rect(0, 0, 750, 1624), pageBox: rect(0, 0, 750, 1624), status: 'determined', scope: 'page', name: 'sec/1', label: '1', ancestorIds: [] };
  const inst = {
    id: 'inst1', role: 'btn', type: 'INSTANCE', name: 'btn/勾选按钮', status: 'determined', scope: 'page',
    parentId: 's1', box: rect(100, 100, 46.4, 38.7), parentBox: rect(100, 100, 46.4, 38.7), pageBox: rect(100, 100, 46.4, 38.7),
    componentId: 'v31',
    action: { type: 'toggle-state', target: { id: 'inst1', scope: 'page' }, property: 'Property 1' },
    bindings: { state: { mapping: { property: 'Property 1', values: { highlight: 'highlight', normal: 'normal' } } } },
    ancestorIds: ['s1'],
    ...extra,
  };
  return {
    nodes: [screen, inst],
    attachments: { componentSets: [componentSet] },
    fonts,
    relations: [{ status: 'determined', kind: 'instance-uses-variant', from: { id: 'inst1', scope: 'page' }, to: { id: 'v31', componentSetId: 'set1', scope: 'component-set:set1' } }],
  };
}

function build(inv) {
  return buildPage({ baseLanguage: 'cn', ends: ['mobile'], manifest: { fonts: [font], assets: [] }, pairing: {}, inventories: { mobile: inv } });
}

test('issue #236：btn/ 组件集变体内无名布尔运算/矩形内联成变体面，不再报缺可发布素材', () => {
  const built = build(checkboxInventory());
  const html = built.files['cn.html'];
  // 两态都有布尔运算的 SVG 路径（highlight 带勾选折线，normal 只有方框）
  assert.match(html, /data-variant-value="highlight"[^>]*>\s*<span[^>]*>\s*<svg/);
  const hiIdx = html.indexOf('data-variant-value="highlight"');
  const noIdx = html.indexOf('data-variant-value="normal"');
  assert.ok(hiIdx > 0 && noIdx > hiIdx);
  const hiSlice = html.slice(hiIdx, noIdx);
  const noSlice = html.slice(noIdx);
  assert.ok(hiSlice.includes(HI_PATH.slice(0, 30)), 'highlight 面应有带勾选的布尔路径');
  assert.ok(noSlice.includes(NO_PATH.slice(0, 30)), 'normal 面应有方框布尔路径');
  // 矩形的内描边画法（透明填充 + INSIDE stroke → SVG rect + 加宽描边裁切）
  assert.match(html, /rect-art/);
  assert.match(html, /clip-path="url\(#rc-[^)]+\)"/);
  assert.match(html, /stroke="rgba\(255,255,255,1\)"/);
});

test('issue #236：空填充矢量仍可跳过，图片填充的原语显式失败不静默丢', () => {
  // 空填充 Vector 7 不在输出里（fixture 已无该节点，验证 vectorUnrenderable 判定）
  const emptyVec = { type: 'VECTOR', style: { fills: [] }, parentBox: rect(0, 0, 10, 10), localSize: { w: 10, h: 10 } };
  assert.equal(vectorUnrenderable(emptyVec), false);
  // 图片填充的矩形：无法内联，必须显式失败
  const imgRect = { type: 'RECTANGLE', style: { fills: [{ type: 'IMAGE', blendMode: 'NORMAL' }] }, parentBox: rect(0, 0, 10, 10) };
  assert.equal(vectorUnrenderable(imgRect), 'IMAGE');
  // 图片填充的布尔运算同理
  const imgBool = { type: 'BOOLEAN_OPERATION', style: { fills: [{ type: 'IMAGE', blendMode: 'NORMAL' }] }, parentBox: rect(0, 0, 10, 10), localSize: { w: 10, h: 10 } };
  assert.equal(vectorUnrenderable(imgBool), 'IMAGE');
  // 角度渐变不支持
  const angularVec = { type: 'VECTOR', style: { fills: [{ type: 'GRADIENT_ANGULAR' }] }, parentBox: rect(0, 0, 10, 10), localSize: { w: 10, h: 10 }, fillGeometry: [{ path: 'M0 0L10 10Z', windingRule: 'NONZERO' }] };
  assert.equal(vectorUnrenderable(angularVec), 'GRADIENT_ANGULAR');
  // 可画矩形不算失败
  const okRect = { type: 'RECTANGLE', style: { fills: [{ type: 'SOLID', color: { r: 1, g: 0, b: 0, a: 1 } }] }, parentBox: rect(0, 0, 10, 10) };
  assert.equal(vectorUnrenderable(okRect), false);
});

// 固定语义的回归：set-state 只把目标设为配置 value，不轮转（State=win 这类固定目标）。
function fixedInventory() {
  const inv = checkboxInventory();
  const inst = inv.nodes.find((node) => node.id === 'inst1');
  inst.action = { type: 'set-state', target: { id: 'inst1', scope: 'page' }, property: 'Property 1', value: 'normal' };
  return inv;
}

test('issue #236：set-state 保持固定 value 语义——设成 normal 后连点不再变化', { skip: skipWithoutPlaywright() }, async () => {
  const built = build(fixedInventory());
  const domId = built.trace.nodes.find((row) => row.nodeId === 'inst1')?.domId;
  assert.ok(domId);
  const server = createServer((req, res) => {
    const path = decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '');
    const body = built.files[path] ?? (path === '' || path.endsWith('/') ? built.files['cn.html'] : null);
    if (body == null) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': path.endsWith('.js') ? 'application/javascript' : path.endsWith('.css') ? 'text/css' : 'text/html' });
    res.end(body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { browser } = await launchChromium();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await page.goto('http://127.0.0.1:' + server.address().port + '/cn.html');
    await page.waitForTimeout(300);
    const seq = await page.evaluate((id) => {
      const el = document.getElementById(id);
      const states = [el.dataset.state];
      el.click(); states.push(el.dataset.state);
      el.click(); states.push(el.dataset.state);
      return states;
    }, domId);
    // 初始 highlight，点击设为 normal，再点仍是 normal——不轮转回 highlight
    assert.deepEqual(seq, ['highlight', 'normal', 'normal']);
  } finally { await browser.close(); server.close(); }
});

test('issue #236：toggle-state 在勾选框上来回切换（highlight → normal → highlight）', { skip: skipWithoutPlaywright() }, async () => {
  const built = build(checkboxInventory());
  const domId = built.trace.nodes.find((row) => row.nodeId === 'inst1')?.domId;
  assert.ok(domId);
  const server = createServer((req, res) => {
    const path = decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '');
    const body = built.files[path] ?? (path === '' || path.endsWith('/') ? built.files['cn.html'] : null);
    if (body == null) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': path.endsWith('.js') ? 'application/javascript' : path.endsWith('.css') ? 'text/css' : 'text/html' });
    res.end(body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { browser } = await launchChromium();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await page.goto('http://127.0.0.1:' + server.address().port + '/cn.html');
    await page.waitForTimeout(300);
    const seq = await page.evaluate((id) => {
      const el = document.getElementById(id);
      const states = [];
      const snap = () => {
        const visible = [...el.querySelectorAll('[data-variant-value]')].find((face) => !face.hidden);
        states.push({
          state: el.dataset.state,
          visibleFace: visible?.dataset.variantValue ?? null,
          visiblePathHead: visible?.querySelector('svg path')?.getAttribute('d')?.slice(0, 5) ?? null,
        });
      };
      snap();
      el.click(); snap();
      el.click(); snap();
      el.click(); snap();
      return states;
    }, domId);
    assert.deepEqual(seq.map((row) => row.state), ['highlight', 'normal', 'highlight', 'normal']);
    // 面孔跟随切换：highlight 面显勾选路径（M46.4），normal 面显方框路径（M37.4）
    assert.deepEqual(seq.map((row) => row.visiblePathHead), ['M46.4', 'M37.4', 'M46.4', 'M37.4']);
  } finally { await browser.close(); server.close(); }
});

test('issue #236：勾选按钮两态外观——布尔填充色与矩形描边如实输出', () => {
  const built = build(checkboxInventory());
  const css = built.files['css/mobile.css'] ?? '';
  const html = built.files['cn.html'];
  // 奶油色实心填充的 SVG（米白 #FFF5ED ≈ rgba(255,245,237,1)）
  assert.match(html, /fill="rgba\(255,245,237,1\)"/);
  // 白色内描边 3.1px → SVG 加宽描边（2×）+ clipPath 裁出 INSIDE 对齐
  assert.match(html, /stroke="rgba\(255,255,255,1\)" stroke-width=/);
});

// D08 审计侧：toggle-state 断言切到下一态、再点回到原态；set-state 断言固定 value（issue #236 决办）。
test('D08 toggle-state 审计：下一态通过、回到原态通过；set-state 固定值语义不破', { skip: skipWithoutPlaywright() }, async () => {
  const { interactionChecks } = await import('../src/c-check/browser-audit.mjs');
  const built = build(checkboxInventory());
  const domId = built.trace.nodes.find((row) => row.nodeId === 'inst1')?.domId;
  assert.ok(domId);
  const server = createServer((req, res) => {
    const path = decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '');
    const body = built.files[path] ?? (path === '' || path.endsWith('/') ? built.files['cn.html'] : null);
    if (body == null) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': path.endsWith('.js') ? 'application/javascript' : path.endsWith('.css') ? 'text/css' : 'text/html' });
    res.end(body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { browser } = await launchChromium();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await page.goto('http://127.0.0.1:' + server.address().port + '/cn.html');
    await page.waitForTimeout(300);
    const findings = [];
    const add = (check, id, ok, detail) => findings.push({ check, id, ok, detail });
    const screenRow = built.trace.nodes.find((row) => row.role === 'sec');
    const meta = {
      nodes: [
        { domId: screenRow.domId, nodeId: 's1', end: 'mobile', role: 'sec' },
        { domId, nodeId: 'inst1', end: 'mobile', module: 's1' },
      ],
      tabBindings: [],
      obligations: null,
    };
    const config = {
      language: 'cn',
      actions: { [domId]: { type: 'toggle-state', property: 'Property 1', targets: [domId] } },
      bindings: {},
    };
    await interactionChecks(page, meta, 'mobile', meta.nodes[0], config, add);
    const hit = findings.find((row) => row.id.includes(':toggle-state'));
    assert.ok(hit, '应有 toggle-state 审计记录：' + JSON.stringify(findings.map((f) => f.id)));
    assert.equal(hit.ok, true, JSON.stringify(hit.detail));
    assert.deepEqual(hit.detail.initial, ['highlight']);
    assert.deepEqual(hit.detail.first, ['normal']);
    assert.deepEqual(hit.detail.second, ['highlight']);
  } finally { await browser.close(); server.close(); }
});
