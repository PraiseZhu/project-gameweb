import assert from 'node:assert/strict';
import { test } from 'node:test';
import { skipWithoutPlaywright } from './helpers/env.mjs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { createServer } from 'node:http';
import { buildPage } from '../src/c-page-render.mjs';
import { auditSource } from '../src/c-check/source-audit.mjs';
import { endFile, PACK_FILES } from '../src/handoff-check.mjs';

// 真实稿 FMGPo4jD-1943-609（run f6fbeddc）C3 回归集：四类真稿形态的专类测试。
// 1. shapeArt 原语在展平实例后代 / modal 组内 / 组件集变体面里的 trace 核验；
// 2. 自动布局容器里原语按设计坐标绝对定位（分隔线不得落进按钮重叠区）；
// 3. hot/ clipPath 真实 DOM 序下 fill/stroke 读取正确；
// 4. 弹层内菜单/变体面的形状原语运行时核验结构（宿主链进入）。

const rect = (x, y, w, h) => ({ x, y, w, h });
const font = { sha256: '9'.repeat(64), faces: ['Face/400'], path: 'css/font/' + '9'.repeat(64) + '.woff2' };
const fonts = { resources: { face: { digest: 'sha256:' + font.sha256, axes: { wght: { min: 100, max: 900 } } } } };

function node(id, type, role, parentId, box, extra = {}) {
  return {
    id, type, role, name: extra.name ?? (role ? role + '/x' : 'Rectangle 84217'), status: extra.status ?? (role ? 'determined' : 'skipped'),
    scope: extra.scope ?? 'page', parentId, box, parentBox: extra.parentBox ?? box, pageBox: extra.pageBox ?? box, ancestorIds: extra.ancestorIds ?? [],
    ...extra,
  };
}

function withAncestors(nodes) {
  for (const item of nodes) {
    if (!item.ancestorIds.length) {
      item.ancestorIds = [];
      for (let current = item; current.parentId;) {
        item.ancestorIds.push(current.parentId);
        current = nodes.find(({ id }) => id === current.parentId);
        if (!current) break;
      }
    }
  }
  return nodes;
}

function build(nodes, end = 'pc', extra = {}) {
  return buildPage({ baseLanguage: 'cn', ends: [end], manifest: { fonts: [font], assets: [] }, pairing: {},
    inventories: { [end]: { nodes, attachments: {}, fonts, relations: [], ...extra } } });
}

// —— Cat 4：自动布局容器里原语按设计坐标绝对定位 ——

test('真稿 C3：偏离朴素 flex 的自动布局容器，原语与按钮都按设计坐标绝对定位（-art 键）', () => {
  const screen = node('s1', 'FRAME', 'sec', null, rect(0, 0, 1920, 1080), { name: 'sec/1', label: '1' });
  const list = node('list1', 'FRAME', 'list', 's1', rect(400, 30, 568, 117), {
    name: 'list/顶部导航按钮', layout: { layoutMode: 'HORIZONTAL', itemSpacing: 54 } });
  const logo = node('logo1', 'RECTANGLE', 'btn', 'list1', rect(0, 15, 39, 3), { name: 'btn/语言', parentBox: rect(0, 15, 39, 3) });
  const sep = node('sep1', 'RECTANGLE', null, 'list1', rect(300, 0, 2, 60), {
    parentBox: rect(300, 0, 2, 60),
    style: { fills: [{ type: 'GRADIENT_LINEAR', blendMode: 'NORMAL',
      gradientHandlePositions: [{ x: 0.5, y: 0 }, { x: 0.5, y: 1 }],
      gradientStops: [{ color: { r: 1, g: 1, b: 1, a: 1 }, position: 0 }, { color: { r: 0, g: 0, b: 0, a: 1 }, position: 1 }] }] } });
  const btn = node('btn1', 'FRAME', 'btn', 'list1', rect(356, 0, 212, 60), { name: 'btn/进入官网', parentBox: rect(356, 0, 212, 60) });
  const nodes = withAncestors([screen, list, logo, sep, btn]);
  const built = build(nodes);
  const css = built.files['css/styles.css'] ?? '';
  const sepId = built.trace.nodes.find((row) => row.nodeId === 'sep1')?.domId;
  assert.ok(sepId?.endsWith('-art'), '分隔线 trace 行是 -art 元素');
  // 原语的精确位置选择器必须带 -art 后缀——不带后缀的旧键是空规则，
  // 真稿里分隔线因 flex 流起点位置落进了「进入官网」按钮重叠区。
  const escaped = sepId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  assert.match(css, new RegExp('\\.' + 'list-[0-9a-f]+' + '>\\.' + escaped + '\\{position:absolute'), '子级位置规则带 -art 后缀');
  assert.match(css, new RegExp('\\.' + escaped + '\\{[^}]*position:absolute'), '原语自身规则是合法选择器块');
  // CSS 不得有无选择器的裸声明泄漏（历史上 shapePrimitive 直接回吐声明串）。
  assert.ok(!/(^|\})--width:/.test(css.replace(/\{[^{}]*\}/g, '{}')), '无裸声明泄漏');
});

test('真稿 C3：规则生成器对 shapePrimitive 输出完整选择器块（不裸吐声明）', () => {
  const screen = node('s1', 'FRAME', 'sec', null, rect(0, 0, 1920, 1080), { name: 'sec/1', label: '1' });
  const sep = node('sep1', 'RECTANGLE', null, 's1', rect(300, 0, 2, 60), {
    parentBox: rect(300, 0, 2, 60),
    style: { fills: [{ type: 'SOLID', color: { r: 1, g: 1, b: 1, a: 1 } }] } });
  const built = build(withAncestors([screen, sep]));
  const sepId = built.trace.nodes.find((row) => row.nodeId === 'sep1')?.domId;
  const css = built.files['css/styles.css'] ?? '';
  assert.match(css, new RegExp('\\.' + sepId + '\\{--width'), '原语规则带选择器与完整括号');
});

// —— Cat 1：source-audit 原语 trace 口径 ——

function auditFixture(inventory, traceRows) {
  const build = { baseLanguage: 'cn', tabBindings: [], nodes: traceRows };
  const payloads = new Map([[endFile('pc'), JSON.stringify({ inventory })], [PACK_FILES.assets, '[]'], [PACK_FILES.dataContract, '{}']]);
  return new Map(auditSource({ ends: ['pc'], payloads, manifest: { scope: {} } }, build, { assets: [] })
    .map(({ target, status }) => [target, status]));
}

test('真稿 C3（D02）：页内非实例原语，宿主按文档可见且有渲染行 → trace 合法', () => {
  // modal/弹窗 组里的装饰线：锚是 modal（文档可见、有渲染行），原语 skipped 但宿主结构被展开。
  const modal = node('m1', 'FRAME', 'modal', null, rect(90, 90, 420, 300), { name: 'modal/详情', ancestorIds: [] });
  const group = node('g1', 'GROUP', null, 'm1', rect(0, 0, 400, 200), { name: 'grp/弹窗', status: 'determined' });
  const frame = node('f1', 'FRAME', null, 'g1', rect(0, 0, 400, 100), { name: 'Frame 58', status: 'skipped' });
  const line = node('ln1', 'VECTOR', null, 'f1', rect(0, 10, 691, 0.0002), { name: 'Line 1', status: 'skipped' });
  const inventory = { nodes: [modal, group, frame, line].map((n) => ({ ...n, ancestorIds: n.id === 'ln1' ? ['m1', 'g1', 'f1'] : n.ancestorIds })), attachments: {}, relations: [] };
  line.ancestorIds = ['m1', 'g1', 'f1'];
  group.ancestorIds = ['m1'];
  frame.ancestorIds = ['m1', 'g1'];
  const rows = [
    { end: 'pc', scope: 'page', nodeId: 'm1', role: 'modal', domId: 'modal-m1', module: 'm1', designBox: null, ancestors: [], text: null, asset: null },
    { end: 'pc', scope: 'page', nodeId: 'content1', role: 'img', domId: 'img-c1', module: 'm1', designBox: null, ancestors: ['m1', 'g1'], text: null, asset: null },
    { end: 'pc', scope: 'page', nodeId: 'ln1', role: null, domId: 'panel-x-art', module: 'm1', shapeArt: true, designBox: line.pageBox, ancestors: ['m1', 'g1', 'f1'], text: null, asset: null },
  ];
  const check = auditFixture(inventory, rows);
  assert.equal(check.get('panel-x-art:trace'), 'pass', '宿主 modal 有渲染行，页内原语 trace 合法');
});

test('真稿 C3（D02）：宿主不在本端渲染时原语登记仍是假红（口径未放宽）', () => {
  const modal = node('m1', 'FRAME', 'modal', null, rect(90, 90, 420, 300), { name: 'modal/详情', ancestorIds: [] });
  const group = node('g1', 'GROUP', null, 'm1', rect(0, 0, 400, 200), { name: 'grp/弹窗', status: 'determined' });
  const line = node('ln1', 'VECTOR', null, 'g1', rect(0, 10, 691, 0.0002), { name: 'Line 1', status: 'skipped' });
  modal.ancestorIds = []; group.ancestorIds = ['m1']; line.ancestorIds = ['m1', 'g1'];
  const inventory = { nodes: [modal, group, line], attachments: {}, relations: [] };
  const rows = [
    // modal 本体没有渲染行 —— 宿主未被渲染，原语登记必须判 fail。
    { end: 'pc', scope: 'page', nodeId: 'ln1', role: null, domId: 'panel-x-art', module: 'm1', shapeArt: true, designBox: line.pageBox, ancestors: ['m1', 'g1'], text: null, asset: null },
  ];
  const check = auditFixture(inventory, rows);
  assert.equal(check.get('panel-x-art:trace'), 'fail', '宿主未渲染时登记原语 = 假绿，必须 fail');
});

test('真稿 C3（D02）：展平实例后代原语按宿主实例渲染行判定', () => {
  const inst = node('1944:12405', 'INSTANCE', 'btn', 's1', rect(100, 100, 46, 38), { name: 'btn/勾选', status: 'determined' });
  const leaf = node('I1944:12405;1944:12433', 'BOOLEAN_OPERATION', null, '1944:12405', rect(0, 0, 46, 38),
    { name: 'Union', status: 'skipped', ancestorIds: ['1944:12405'] });
  const screen = node('s1', 'FRAME', 'sec', null, rect(0, 0, 750, 1624), { name: 'sec/1', label: '1', ancestorIds: [] });
  inst.ancestorIds = ['s1'];
  const inventory = { nodes: [screen, inst, leaf], attachments: {}, relations: [] };
  const rows = [
    { end: 'pc', scope: 'page', nodeId: '1944:12405', role: 'btn', domId: 'btn-x', module: 's1', designBox: null, ancestors: ['s1'], text: null, asset: null },
    { end: 'pc', scope: 'page', nodeId: 'I1944:12405;1944:12433', role: null, domId: 'panel-y-art', module: 's1', shapeArt: true, designBox: leaf.pageBox, ancestors: ['1944:12405'], text: null, asset: null },
  ];
  const check = auditFixture(inventory, rows);
  assert.equal(check.get('panel-y-art:trace'), 'pass', '宿主实例有渲染行 → 展平原语合法');
});

// —— Cat 2/3：浏览器端形态核验 ——

function serve(built) {
  const server = createServer((req, res) => {
    const path = decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '');
    const body = built.files[path] ?? (path === '' || path.endsWith('/') ? built.files['cn.html'] : null);
    if (body == null) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': path.endsWith('.js') ? 'application/javascript' : path.endsWith('.css') ? 'text/css' : 'text/html' });
    res.end(body);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

test('真稿 C3（hot）：clipPath 几何在前的真实 DOM 序下，fill/stroke 读取不命中裁剪定义', { skip: skipWithoutPlaywright() }, async () => {
  // hot/ 矩形带 INSIDE 描边 → rect-art 内 clipPath 裁剪 rect 在前、绘制 rect 在后。
  const screen = node('s1', 'FRAME', 'sec', null, rect(0, 0, 1920, 1080), { name: 'sec/1', label: '1', ancestorIds: [] });
  const hot = node('hot1', 'RECTANGLE', 'hot', 's1', rect(100, 100, 640, 360), {
    name: 'hot/视频播放区域', parentBox: rect(100, 100, 640, 360), pageBox: rect(100, 100, 640, 360), ancestorIds: ['s1'],
    action: { type: 'play-video', key: 'pv', targets: [] },
    style: { fills: [{ type: 'SOLID', blendMode: 'NORMAL', color: { r: 0.19, g: 0.19, b: 0.19, a: 1 } }], strokeWeight: 1, strokeColor: { r: 1, g: 1, b: 1, a: 1 }, strokeAlign: 'INSIDE' } });
  const built = build(withAncestors([screen, hot]));
  const html = built.files['cn.html'];
  // 真稿 DOM 序：clipPath 在前
  assert.ok(html.indexOf('<clipPath') < html.indexOf('clip-path='), 'clipPath 定义在绘制元素之前');
  const server = await serve(built);
  const { browser } = await launchChromium();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    await page.goto('http://127.0.0.1:' + server.address().port + '/cn.html');
    const fact = await page.evaluate(() => {
      const art = document.querySelector('svg.rect-art');
      // 与审计同口径：排除 clipPath 后代
      const shape = art ? [...art.querySelectorAll('rect,path')].find((item) => !item.closest('clipPath')) ?? null : null;
      return { fill: shape?.getAttribute('fill') ?? null, stroke: shape?.getAttribute('stroke') ?? null,
        strokeWidth: shape?.getAttribute('stroke-width') ?? null };
    });
    assert.equal(fact.fill, 'rgba(48,48,48,1)');
    assert.equal(fact.stroke, 'rgba(255,255,255,1)');
    assert.ok(Number(fact.strokeWidth) > 0);
    // 旧读取（不排除 clipPath）必命中裁剪 rect：fill 为 null —— 证明回归有效
    const legacy = await page.evaluate(() => {
      const art = document.querySelector('svg.rect-art');
      const shape = art?.querySelector('rect,path') ?? null;
      return { fill: shape?.getAttribute('fill') ?? null, inClip: Boolean(shape?.closest('clipPath')) };
    });
    assert.equal(legacy.fill, null, '旧口径命中 clipPath 几何读出 null，正是真稿假红');
    assert.equal(legacy.inClip, true);
  } finally { await browser.close(); server.close(); }
});

test('真稿 C3（运行时）：弹层内菜单的形状原语——宿主链不开不可见，沿链开后可见', { skip: skipWithoutPlaywright() }, async () => {
  // 手工组装嵌套 DOM：modal 里嵌 dropmenu 面板，面板里是原语 span——形状与真稿
  // （预约弹窗内区号下拉）同构。核验 onepage-audit-open-overlay 的 chain 进入语义。
  const { runtime } = await import('../src/c-page-runtime.mjs');
  const server = createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<meta name="viewport" content="width=device-width"><main data-device="pc"><section data-screen="1" id="s1"></section>'
      + '<div id="modal-m1" class="overlay" data-overlay data-dismiss-backdrop hidden inert role="dialog" aria-modal="true" tabindex="-1">'
      + '<div id="overlay-content"><div id="overlay-layout"><div id="grp1">'
      + '<div id="dropmenu-d1"><button class="menu-toggle" type="button" data-action id="dropmenu-d1-toggle" aria-expanded="false" aria-controls="dropmenu-d1-expanded">open</button>'
      + '<div class="menu-panel" data-overlay data-menu data-dismiss-outside hidden inert tabindex="-1" id="dropmenu-d1-expanded">'
      + '<button id="item-b1"><span id="panel-x-art" style="width:56px;height:27px;position:absolute;left:0;top:0;display:block">'
      + '<svg class="art vector-art" viewBox="0 0 150 68"><path d="M0 0L150 0L150 68L0 68Z" fill="rgba(255,255,255,1)"/></svg></span>台灣</button>'
      + '</div></div></div></div></div></div></main>');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { browser } = await launchChromium();
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const port = server.address().port;
    // 复审收口：审计驱动入口只在 QA 语境注册——C3 审计/QA 壳用 ?qa=1（或 iframe 嵌入），
    // 正式产品页顶层不带 qa 参数时 dispatch 无效。
    await page.goto('http://127.0.0.1:' + port + '/?qa=1');
    await page.evaluate((src) => { window.OnePageConfig = { language: 'cn', actions: {}, components: {}, bindings: {} }; eval(src); }, '(' + runtime.toString() + ')();');
    const measure = () => page.evaluate(() => {
      const host = document.getElementById('panel-x-art');
      const svg = host?.querySelector('svg.rect-art,svg.vector-art');
      return Boolean(svg && svg.checkVisibility({ visibilityProperty: true }) && (svg.getBoundingClientRect().width > 0 || svg.getBoundingClientRect().height > 0));
    });
    assert.equal(await measure(), false, '弹层未开原语不可见');
    // 只开内层（不带宿主链）：落在 inert 树里，依然不可见 —— 旧核验误判点
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('onepage-audit-open-overlay', { detail: { overlayId: 'dropmenu-d1-expanded', openerId: 'dropmenu-d1-toggle' } })));
    await page.waitForTimeout(120);
    assert.equal(await measure(), false, '宿主不开、只开菜单面板仍不可见');
    // 关闭重开：带宿主链
    await page.keyboard.press('Escape').catch(() => {});
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('onepage-audit-open-overlay', { detail: { overlayId: 'dropmenu-d1-expanded', openerId: 'dropmenu-d1-toggle', chain: ['modal-m1'] } })));
    await page.waitForTimeout(150);
    const state = await page.evaluate(() => ({
      modalHidden: document.getElementById('modal-m1').hidden,
      menuHidden: document.getElementById('dropmenu-d1-expanded').hidden,
      openerExpanded: document.getElementById('dropmenu-d1-toggle').getAttribute('aria-expanded'),
    }));
    assert.equal(state.modalHidden, false, '宿主 modal 已开');
    assert.equal(state.menuHidden, false, '菜单面板已开');
    assert.equal(state.openerExpanded, 'true', '菜单用真实 opener 开层并标 aria-expanded');
    assert.equal(await measure(), true, '沿链开后原语可见');
  } finally { await browser.close(); server.close(); }
});
