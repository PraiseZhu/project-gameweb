import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { browserCaseMs } from './browser-test-budget.mjs';
import { skipWithoutPlaywright } from './helpers/env.mjs';
import { buildPage } from '../src/c-page-render.mjs';
import { servePreview } from '../src/d-preview.mjs';
import { byteDigest } from '../src/handoff-check.mjs';
import { locateElement } from '../qa-shell/qa-comments.mjs';
import { activeOverlayIn, currentScreen, frameState, openOverlaysIn } from '../qa-shell/locale-switcher.mjs';

// ── 极小假 DOM：仅覆盖 qa-shell 定位/状态读取所需的 DOM 子集 ──────────────

function attrValue(node, name) {
  if (name === 'hidden') return node.hidden;
  if (name === 'inert') return node.inert;
  if (name === 'id') return node.id || false;
  if (name === 'role') return node._attrs.get('role');
  if (name === 'aria-selected') return node._attrs.get('aria-selected');
  if (name.startsWith('data-')) {
    const camel = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
    if (Object.hasOwn(node.dataset, camel)) return node.dataset[camel] === undefined ? '' : node.dataset[camel];
    if (node._attrs.has(name)) return node._attrs.get(name);
    return undefined;
  }
  return node._attrs.get(name);
}

function simpleMatch(node, selector) {
  const text = selector.trim();
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '[') {
      const end = text.indexOf(']', i);
      if (end < 0) throw new Error('bad selector: ' + selector);
      const body = text.slice(i + 1, end);
      const eq = body.indexOf('=');
      const name = eq < 0 ? body : body.slice(0, eq);
      const wanted = eq < 0 ? null : body.slice(eq + 1).replace(/^['"]|['"]$/g, '');
      const value = attrValue(node, name);
      if (wanted === null) {
        if (value === undefined || value === null || value === false) return false;
      } else if (String(value) !== wanted) return false;
      i = end + 1;
    } else if (ch === '.') {
      let j = i + 1;
      while (j < text.length && /[\w-]/.test(text[j])) j += 1;
      if (!node._classes.has(text.slice(i + 1, j))) return false;
      i = j;
    } else if (text.startsWith(':not(', i)) {
      let depth = 1;
      let j = i + 5;
      while (j < text.length && depth > 0) {
        if (text[j] === '(') depth += 1;
        else if (text[j] === ')') depth -= 1;
        j += 1;
      }
      if (simpleMatch(node, text.slice(i + 5, j - 1))) return false;
      i = j;
    } else if (ch === '*') {
      i += 1;
    } else {
      let j = i;
      while (j < text.length && /[\w-]/.test(text[j])) j += 1;
      if (j === i) throw new Error('unsupported selector: ' + selector);
      if (node.tagName !== text.slice(i, j).toUpperCase()) return false;
      i = j;
    }
  }
  return true;
}

function makeEl({ tag = 'div', id = '', classes = [], dataset = {}, attrs = {}, hidden = false, inert = false, visible = true, children = [] } = {}) {
  const node = {
    tagName: tag.toUpperCase(),
    id,
    dataset: { ...dataset },
    hidden,
    inert,
    visible,
    _attrs: new Map(Object.entries(attrs)),
    _classes: new Set(classes),
    children: [],
    parentElement: null,
    ownerDocument: null,
    classList: {
      contains: (name) => node._classes.has(name),
      add: (name) => node._classes.add(name),
      remove: (name) => node._classes.delete(name),
      toggle: (name, force) => (force === undefined ? (node._classes.has(name) ? node._classes.delete(name) : node._classes.add(name)) : (force ? node._classes.add(name) : node._classes.delete(name))),
    },
    getAttribute: (name) => (node._attrs.has(name) ? node._attrs.get(name) : null),
    setAttribute: (name, value) => { node._attrs.set(name, String(value)); },
    getClientRects: () => (node.visible ? [{}] : []),
    matches(selector) {
      return selector.split(',').some((part) => simpleMatch(node, part));
    },
    closest(selector) {
      for (let cursor = node; cursor; cursor = cursor.parentElement) {
        if (cursor.matches(selector)) return cursor;
      }
      return null;
    },
    contains(other) {
      for (let cursor = other; cursor; cursor = cursor.parentElement) {
        if (cursor === node) return true;
      }
      return false;
    },
    querySelectorAll(selector) {
      const out = [];
      const walk = (current) => {
        for (const child of current.children) {
          if (child.matches(selector)) out.push(child);
          walk(child);
        }
      };
      walk(node);
      return out;
    },
    querySelector(selector) {
      return node.querySelectorAll(selector)[0] ?? null;
    },
  };
  for (const child of children) {
    child.parentElement = node;
    node.children.push(child);
  }
  return node;
}

function makeDoc(...roots) {
  const doc = {};
  const all = [];
  const walk = (node) => {
    node.ownerDocument = doc;
    all.push(node);
    for (const child of node.children) walk(child);
  };
  for (const root of roots) walk(root);
  doc.getElementById = (id) => all.find((node) => node.id === id) ?? null;
  doc.querySelectorAll = (selector) => all.filter((node) => node.matches(selector));
  doc.documentElement = roots[0] ?? null;
  return doc;
}

function overlayFixture({ screenInert = true, overlayOpen = true, deviceHidden = false, deviceInert = false } = {}) {
  const tab = makeEl({ tag: 'button', id: 'tab-1', dataset: { tabGroup: 'g', contentKey: 'k' }, attrs: { 'aria-selected': 'true' } });
  const panel = makeEl({ tag: 'div', id: 'panel-1', attrs: { role: 'tabpanel' } });
  const item = makeEl({ tag: 'div', id: 'item-1', dataset: { carouselItem: '', itemKey: 'a' } });
  const carousel = makeEl({ tag: 'div', id: 'carousel-1', dataset: { carousel: 'g1' }, children: [item] });
  const hiddenChild = makeEl({ tag: 'div', id: 'tab-hidden', hidden: true, dataset: { tabGroup: 'g', contentKey: 'hidden' }, attrs: { 'aria-selected': 'true' } });
  const screen = makeEl({
    tag: 'section', id: 'sec-1', classes: ['is-current'], dataset: { screen: '1' },
    hidden: false, inert: screenInert, visible: true, children: [tab, panel, carousel, hiddenChild],
  });
  const overlay = makeEl({
    id: 'modal-a', dataset: { overlay: '' }, hidden: !overlayOpen, inert: !overlayOpen, visible: true,
    children: [makeEl({ id: 'modal-content', dataset: { overlayContent: '' } })],
  });
  const device = makeEl({
    tag: 'div', dataset: { device: 'pc' }, hidden: deviceHidden, inert: deviceInert, visible: true,
    children: [screen, overlay],
  });
  const otherScreen = makeEl({
    tag: 'section', id: 'sec-hidden-device', classes: ['is-current'], dataset: { screen: '1' },
    hidden: true, visible: false,
  });
  const hiddenDevice = makeEl({ tag: 'div', dataset: { device: 'mobile' }, hidden: true, visible: false, children: [otherScreen] });
  const doc = makeDoc(device, hiddenDevice);
  const frame = {
    contentDocument: doc,
    contentWindow: { OnePageConfig: { bindings: { 'carousel-1': { pagination: { panels: ['item-1'], perPage: 1 } } } } },
  };
  return { doc, frame, device, screen, overlay };
}

test('issue300 单元：开弹窗置底屏 inert 时 currentScreen/frameState 仍取底屏状态；手动 inert 与隐藏端不误匹配', () => {
  const opened = overlayFixture({ screenInert: true, overlayOpen: true });
  assert.equal(currentScreen(opened.frame), 'sec-1');
  assert.ok(activeOverlayIn(opened.doc, opened.device) === opened.overlay);
  const state = frameState(opened.frame);
  assert.equal(state.screen, 'sec-1');
  assert.equal(state.number, '1');
  assert.equal(state.end, 'pc');
  assert.deepEqual(state.tabs, [{ group: 'g', key: 'k', id: 'tab-1' }]);
  assert.deepEqual(state.panels, ['panel-1', 'item-1']);
  assert.deepEqual(state.pages, [{ group: 'g1', index: 0, anchor: 'a' }]);

  const manualInert = overlayFixture({ screenInert: true, overlayOpen: false });
  assert.equal(openOverlaysIn(manualInert.doc, manualInert.device).length, 0);
  assert.equal(currentScreen(manualInert.frame), undefined);
  assert.equal(frameState(manualInert.frame), null);

  const hiddenDevice = overlayFixture({ screenInert: false, overlayOpen: true, deviceHidden: true });
  assert.equal(currentScreen(hiddenDevice.frame), undefined);

  const inertDevice = overlayFixture({ screenInert: false, overlayOpen: true, deviceInert: true });
  assert.equal(currentScreen(inertDevice.frame), undefined);

  const inactiveOverlay = overlayFixture({ screenInert: true, overlayOpen: false });
  inactiveOverlay.overlay.hidden = true;
  inactiveOverlay.overlay.inert = true;
  inactiveOverlay.overlay.visible = false;
  assert.equal(currentScreen(inactiveOverlay.frame), undefined);
});

function locateFixture({ overlayOpen = true, screenInert = true } = {}) {
  const screen = makeEl({
    tag: 'section', id: 'sec-1', classes: ['is-current'], dataset: { screen: '1' },
    hidden: false, inert: screenInert, visible: true,
  });
  const bgButton = makeEl({ tag: 'button', id: 'bg-btn', children: [] });
  screen.children.push(bgButton);
  bgButton.parentElement = screen;
  const overlayContent = makeEl({ id: 'overlay-content', dataset: { overlayContent: '' } });
  const backdrop = makeEl({ tag: 'div', id: 'overlay-backdrop', classes: ['overlay-backdrop'] });
  const card = makeEl({ id: 'modal-card' });
  const inner = makeEl({ tag: 'button', id: 'modal-inner' });
  card.children.push(inner);
  inner.parentElement = card;
  overlayContent.children.push(card);
  card.parentElement = overlayContent;
  const overlay = makeEl({
    id: 'modal-a', dataset: { overlay: '' }, hidden: !overlayOpen, inert: !overlayOpen, visible: true,
    children: [backdrop, overlayContent],
  });
  backdrop.parentElement = overlay;
  overlayContent.parentElement = overlay;
  const device = makeEl({ tag: 'div', dataset: { device: 'pc' }, visible: true, children: [screen, overlay] });
  const hiddenOverlayContent = makeEl({ id: 'hidden-modal-inner' });
  const hiddenOverlay = makeEl({
    id: 'modal-hidden', dataset: { overlay: '' }, hidden: true, inert: true, visible: true, children: [hiddenOverlayContent],
  });
  hiddenOverlayContent.parentElement = hiddenOverlay;
  device.children.push(hiddenOverlay);
  hiddenOverlay.parentElement = device;
  const doc = makeDoc(device);
  const hits = new Map();
  doc.elementFromPoint = (x, y) => hits.get(x + ',' + y) ?? null;
  const nodes = new Map([
    ['sec-1', { domId: 'sec-1', nodeId: 'sec-node', module: 'sec-node', end: 'pc', role: 'sec' }],
    ['bg-btn', { domId: 'bg-btn', nodeId: 'bg-node', module: 'sec-node', end: 'pc', role: 'btn' }],
    ['modal-card', { domId: 'modal-card', nodeId: 'm-card', module: null, end: 'pc', role: 'panel' }],
    ['modal-inner', { domId: 'modal-inner', nodeId: 'm-inner', module: null, end: 'pc', role: 'btn' }],
    ['hidden-modal-inner', { domId: 'hidden-modal-inner', nodeId: 'h-inner', module: null, end: 'pc', role: 'btn' }],
  ]);
  const frame = {
    contentDocument: doc,
    contentWindow: { innerWidth: 1440, innerHeight: 900, getComputedStyle: () => ({ pointerEvents: 'auto' }) },
  };
  return { doc, frame, nodes, hits, screen, overlay, backdrop, card, inner, bgButton, hiddenOverlayContent };
}

test('issue300 单元：locateElement 匹配 module:null 弹窗子树、父级扩大不越界、黑遮罩命中返回 null、无弹窗不误取隐藏弹窗', () => {
  const fx = locateFixture({ overlayOpen: true, screenInert: true });
  fx.hits.set('100,100', fx.inner);
  const config = { nodes: fx.nodes };

  const hit0 = locateElement(fx.frame, { x: 100, y: 100 }, config, { parentSteps: 0 });
  assert.equal(hit0.node.domId, 'modal-inner');
  assert.equal(hit0.overlayId, 'modal-a');
  assert.equal(hit0.canExpand, true);
  assert.equal(hit0.maxDepth, 1);

  const hit1 = locateElement(fx.frame, { x: 100, y: 100 }, config, { parentSteps: 1 });
  assert.equal(hit1.node.domId, 'modal-card');
  assert.equal(hit1.overlayId, 'modal-a');
  const hitBeyond = locateElement(fx.frame, { x: 100, y: 100 }, config, { parentSteps: 99 });
  assert.equal(hitBeyond.node.domId, 'modal-card', '父级扩大必须止于当前弹窗，不得越界到底屏');

  fx.hits.set('10,10', fx.overlay);
  assert.equal(locateElement(fx.frame, { x: 10, y: 10 }, config), null, '悬停 60% 黑遮罩空白处不得误框整个遮罩');
  fx.hits.set('20,20', fx.backdrop);
  assert.equal(locateElement(fx.frame, { x: 20, y: 20 }, config), null, '悬停 overlay-backdrop 不得误选');
  const explicitBackdrop = locateElement(fx.frame, { x: 20, y: 20 }, config, { targetElement: fx.backdrop });
  assert.equal(explicitBackdrop, null, '背板不在配置节点中，显式目标同样不得穿透');

  const closed = locateFixture({ overlayOpen: false, screenInert: false });
  const closedConfig = { nodes: closed.nodes };
  closed.hits.set('300,300', closed.hiddenOverlayContent);
  assert.equal(locateElement(closed.frame, { x: 300, y: 300 }, closedConfig), null,
    '无打开弹窗时不得把隐藏弹窗内的 module:null 节点匹配进当前页');
  closed.hits.set('400,400', closed.bgButton);
  const pageHit = locateElement(closed.frame, { x: 400, y: 400 }, closedConfig);
  assert.equal(pageHit?.node.domId, 'bg-btn');
  assert.equal(pageHit?.overlayId, null);
});

test('issue300 单元：全屏弹窗壳层（overlay-content/overlay-layout/overlay 根）不得被命中或纳入父级链', () => {
  const screen = makeEl({
    tag: 'section', id: 'sec-1', classes: ['is-current'], dataset: { screen: '1' },
    hidden: false, inert: true, visible: true,
  });
  const layout = makeEl({ id: 'full-layout', classes: ['overlay-layout'] });
  const card = makeEl({ id: 'modal-full-card' });
  const inner = makeEl({ tag: 'button', id: 'modal-full-inner' });
  card.children.push(inner);
  inner.parentElement = card;
  layout.children.push(card);
  card.parentElement = layout;
  const content = makeEl({ id: 'full-content', classes: ['overlay-content'], dataset: { overlayContent: '' }, children: [layout] });
  layout.parentElement = content;
  const overlay = makeEl({ id: 'modal-full', dataset: { overlay: '' }, hidden: false, inert: false, visible: true, children: [content] });
  content.parentElement = overlay;
  const device = makeEl({ tag: 'div', dataset: { device: 'pc' }, visible: true, children: [screen, overlay] });
  const doc = makeDoc(device);
  const hits = new Map();
  doc.elementFromPoint = (x, y) => hits.get(x + ',' + y) ?? null;
  const nodes = new Map([
    ['sec-1', { domId: 'sec-1', nodeId: 'sec-node', module: 'sec-node', end: 'pc', role: 'sec' }],
    ['modal-full', { domId: 'modal-full', nodeId: 'm-full', module: null, end: 'pc', role: 'modal' }],
    ['modal-full-card', { domId: 'modal-full-card', nodeId: 'm-full-card', module: null, end: 'pc', role: 'panel' }],
    ['modal-full-inner', { domId: 'modal-full-inner', nodeId: 'm-full-inner', module: null, end: 'pc', role: 'btn' }],
  ]);
  const frame = {
    contentDocument: doc,
    contentWindow: { innerWidth: 1920, innerHeight: 1080, getComputedStyle: () => ({ pointerEvents: 'auto' }) },
  };
  const config = { nodes };

  hits.set('10,10', layout);
  assert.equal(locateElement(frame, { x: 10, y: 10 }, config), null, '命中 .overlay-layout 空白遮罩不得出蓝框');
  hits.set('20,20', content);
  assert.equal(locateElement(frame, { x: 20, y: 20 }, config), null, '命中 .overlay-content 空白遮罩不得出蓝框');
  hits.set('30,30', overlay);
  assert.equal(locateElement(frame, { x: 30, y: 30 }, config), null, '命中全屏弹窗根不得框住整个遮罩');

  hits.set('100,100', inner);
  const hit0 = locateElement(frame, { x: 100, y: 100 }, config, { parentSteps: 0 });
  assert.equal(hit0?.node.domId, 'modal-full-inner');
  assert.equal(hit0?.maxDepth, 1, '全屏弹窗根带 data-overlay-content 壳层，不得纳入父级链');
  const hitBeyond = locateElement(frame, { x: 100, y: 100 }, config, { parentSteps: 99 });
  assert.equal(hitBeyond?.node.domId, 'modal-full-card');
});

// ── 真实结构 Chromium E2E：buildPage + c-page-runtime + d-preview config.json ──

function modalFixtureInventory() {
  const pcStage = { x: 0, y: 0, w: 1920, h: 1080 };
  const mobileStage = { x: 0, y: 0, w: 750, h: 1600 };
  const fill = (r, g, b) => ({ type: 'SOLID', color: { r: r / 255, g: g / 255, b: b / 255, a: 1 }, opacity: 1, visible: true });
  const det = { status: 'determined', visible: true, designVisible: true };
  const box = (x, y, w, h) => ({ x, y, w, h });
  const node = (id, scope, role, parentId, ancestors, bounds, extra = {}) => ({
    ...det, id, scope, role, name: role + '/' + id, type: 'FRAME', parentId, ancestorIds: ancestors,
    box: bounds, pageBox: bounds, parentBox: bounds, ...extra,
  });
  const pc = {
    nodes: [
      node('sec-1', 'page', 'sec', null, [], pcStage, { name: 'sec/1', style: { fills: [fill(220, 220, 220)] } }),
      node('open-a', 'page', 'btn', 'sec-1', ['sec-1'], box(100, 100, 200, 70), {
        label: 'Open A', action: { type: 'open-modal', targets: [{ id: 'modal-a', scope: 'modal:a' }] },
        style: { fills: [fill(40, 80, 160)] },
      }),
      node('open-b', 'page', 'btn', 'sec-1', ['sec-1'], box(400, 100, 200, 70), {
        label: 'Open B', action: { type: 'open-modal', targets: [{ id: 'modal-b', scope: 'modal:b' }] },
        style: { fills: [fill(160, 80, 40)] },
      }),
      node('open-full', 'page', 'btn', 'sec-1', ['sec-1'], box(700, 100, 200, 70), {
        label: 'Open Full', action: { type: 'open-modal', targets: [{ id: 'modal-full', scope: 'modal:full' }] },
        style: { fills: [fill(90, 60, 130)] },
      }),
      node('page-target', 'page', 'btn', 'sec-1', ['sec-1'], box(100, 300, 240, 70), {
        label: 'Page Target', style: { fills: [fill(60, 140, 90)] },
      }),
    ],
    relations: [],
    attachments: {
      modals: [
        {
          id: 'a',
          nodes: [
            node('modal-a', 'modal:a', 'modal', null, [], pcStage, {}),
            node('modal-a-card', 'modal:a', 'panel', 'modal-a', ['modal-a'], box(660, 340, 600, 400), {
              name: 'card', style: { fills: [fill(80, 80, 140)] },
            }),
            node('modal-a-inner', 'modal:a', 'btn', 'modal-a-card', ['modal-a', 'modal-a-card'], box(80, 100, 240, 70), {
              label: 'Inner A', style: { fills: [fill(120, 160, 80)] },
            }),
          ],
        },
        {
          id: 'b',
          nodes: [
            node('modal-b', 'modal:b', 'modal', null, [], pcStage, {}),
            node('modal-b-card', 'modal:b', 'panel', 'modal-b', ['modal-b'], box(560, 300, 800, 450), {
              name: 'card', style: { fills: [fill(70, 110, 110)] },
            }),
            node('modal-b-inner', 'modal:b', 'btn', 'modal-b-card', ['modal-b', 'modal-b-card'], box(100, 120, 260, 70), {
              label: 'Inner B', style: { fills: [fill(150, 110, 80)] },
            }),
          ],
        },
        {
          id: 'full',
          nodes: [
            node('modal-full', 'modal:full', 'modal', null, [], pcStage, {
              style: { fills: [fill(10, 11, 16)] },
            }),
            node('modal-full-card', 'modal:full', 'panel', 'modal-full', ['modal-full'], box(560, 300, 800, 450), {
              name: 'card', style: { fills: [fill(70, 90, 130)] },
            }),
            node('modal-full-inner', 'modal:full', 'btn', 'modal-full-card', ['modal-full', 'modal-full-card'], box(100, 120, 260, 70), {
              label: 'Inner Full', style: { fills: [fill(130, 90, 70)] },
            }),
          ],
        },
      ],
    },
  };
  const mobile = {
    nodes: [
      node('sec-m', 'page', 'sec', null, [], mobileStage, { name: 'sec/1', style: { fills: [fill(230, 230, 230)] } }),
      node('m-cta', 'page', 'btn', 'sec-m', ['sec-m'], box(60, 300, 300, 90), {
        label: 'Mobile CTA', style: { fills: [fill(50, 120, 150)] },
      }),
    ],
    relations: [],
    attachments: { modals: [] },
  };
  return { pc, mobile };
}

test('issue300 真实结构 Chromium：弹窗 inert 底屏下背景图钉隐藏、蓝框点选/展开、背景/弹窗跳回与跨端恢复', { skip: skipWithoutPlaywright(), timeout: browserCaseMs }, async (t) => {
  const { pc, mobile } = modalFixtureInventory();
  const built = buildPage({
    baseLanguage: 'cn', ends: ['pc', 'mobile'], inventories: { pc, mobile },
    manifest: { assets: [], fonts: [] }, pairing: {},
  });
  const byNodeId = new Map(built.trace.nodes.map((row) => [row.nodeId, row]));
  const domId = (nodeId) => {
    const row = byNodeId.get(nodeId);
    assert.ok(row, '缺少 trace 节点：' + nodeId);
    return row.domId;
  };
  const ids = {
    secPc: domId('sec-1'), openA: domId('open-a'), openB: domId('open-b'), pageTarget: domId('page-target'),
    modalA: domId('modal-a'), modalACard: domId('modal-a-card'), modalAInner: domId('modal-a-inner'),
    modalB: domId('modal-b'), modalBInner: domId('modal-b-inner'),
    openFull: domId('open-full'), modalFull: domId('modal-full'),
    modalFullCard: domId('modal-full-card'), modalFullInner: domId('modal-full-inner'),
    secMobile: domId('sec-m'),
  };
  assert.equal(byNodeId.get('modal-full').fullscreen, true, '不透明满铺弹窗应判为全屏实底');

  const packRoot = mkdtempSync(join(tmpdir(), 'onepage-300-preview-'));
  t.after(() => rmSync(packRoot, { recursive: true, force: true }));
  const pageRoot = join(packRoot, 'page');
  mkdirSync(pageRoot, { recursive: true });
  const files = {};
  for (const [rel, content] of Object.entries(built.files)) {
    const full = join(pageRoot, rel);
    mkdirSync(dirname(full), { recursive: true });
    const bytes = Buffer.from(content);
    writeFileSync(full, bytes);
    files['page/' + rel] = { bytes: bytes.length, sha256: byteDigest(bytes) };
  }
  const preview = await servePreview({ pagePack: packRoot }, {
    binding: { language: 'cn', files },
    page: built.trace,
    fingerprint: 'e'.repeat(64),
    report: {},
    localeReview: {},
  });
  t.after(() => preview.close());

  const config = await (await fetch(preview.url + 'config.json')).json();
  const configNode = (nodeId) => config.nodes.find((row) => row.domId === domId(nodeId));
  assert.equal(configNode('modal-a').module, null, '真实预览 config.json 中弹窗根节点 module 应为 null');
  assert.equal(configNode('modal-a-inner').module, null, '真实预览 config.json 中弹窗子节点 module 应为 null');
  assert.equal(configNode('modal-full').module, null, '真实预览 config.json 中全屏弹窗根节点 module 应为 null');

  const { browser } = await launchChromium();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1450, height: 960 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  t.after(() => page.close().catch(() => {}));

  const frame = page.frameLocator('#product');
  await page.goto(preview.url);
  await page.locator('#product[data-locale-state=ready]').waitFor({ timeout: 20000 });

  const ensureCommentsOpen = async () => {
    if ((await page.locator('#toggle-comments').getAttribute('aria-expanded')) !== 'true') {
      await page.locator('#toggle-comments').click();
    }
  };
  const commentIdOf = async (text) => {
    const row = page.locator('#notes li', { hasText: text });
    await row.waitFor({ timeout: 5000 });
    return row.getAttribute('data-comment-id');
  };
  const hoverAndSubmit = async (targetDomId, text) => {
    await page.locator('#locate').click();
    const target = frame.locator('#' + targetDomId);
    await target.waitFor({ state: 'visible', timeout: 5000 });
    const box = await target.boundingBox();
    assert.ok(box, '目标元素不可见：' + targetDomId);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.locator('.qa-hover-box').waitFor({ timeout: 5000 });
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await page.locator('#comment').fill(text);
    await page.locator('#comments button[type=submit]').click();
  };

  // 先建立页面已有评论图钉
  await hoverAndSubmit(ids.pageTarget, '背景页意见');
  await page.locator('.qc-pin:not(.is-modal-pin)').waitFor({ timeout: 5000 });
  assert.equal(await page.locator('.qc-pin.is-modal-pin').count(), 0);

  // 场景 1：打开弹窗 A -> 底屏 inert，背景图钉隐藏；关弹窗恢复
  await frame.locator('#' + ids.openA).click();
  await frame.locator('#' + ids.modalA).waitFor({ state: 'visible', timeout: 5000 });
  assert.equal(await frame.locator('#' + ids.secPc).evaluate((el) => el.inert === true), true, '运行时开弹窗后底屏应被置 inert');
  await page.waitForFunction(() => document.querySelectorAll('.qc-pin:not(.is-modal-pin)').length === 0, null, { timeout: 3000 });
  await page.keyboard.press('Escape');
  await frame.locator('#' + ids.modalA).waitFor({ state: 'hidden', timeout: 5000 });
  await page.waitForFunction(() => document.querySelectorAll('.qc-pin:not(.is-modal-pin)').length === 1, null, { timeout: 3000 });

  // 场景 2：弹窗 A 内点选、黑遮罩空白不误选、父级扩大不越界、提交生成弹窗图钉
  await frame.locator('#' + ids.openA).click();
  await frame.locator('#' + ids.modalA).waitFor({ state: 'visible', timeout: 5000 });
  assert.equal(await frame.locator('#' + ids.secPc).evaluate((el) => el.inert === true), true);
  await page.locator('#locate').click();
  const modalBox = await frame.locator('#' + ids.modalA).boundingBox();
  assert.ok(modalBox);
  await page.mouse.move(modalBox.x + modalBox.width * 0.04, modalBox.y + modalBox.height * 0.04);
  await page.waitForTimeout(120);
  assert.equal(await page.locator('.qa-hover-box').count(), 0, '悬停弹窗 60% 黑遮罩空白处不得出现蓝框');

  const innerBox = await frame.locator('#' + ids.modalAInner).boundingBox();
  assert.ok(innerBox);
  await page.mouse.move(innerBox.x + innerBox.width / 2, innerBox.y + innerBox.height / 2);
  await page.locator('.qa-hover-box.is-modal-box').waitFor({ timeout: 5000 });
  assert.match(await page.locator('.qa-hover-tag').textContent(), new RegExp(ids.modalAInner));

  let expanded = false;
  for (let index = 0; index < 6; index += 1) {
    const expand = page.locator('.qa-expand-parent');
    if (await expand.count() === 0) break;
    expanded = true;
    await expand.click();
    const tag = (await page.locator('.qa-hover-tag').textContent()) ?? '';
    assert.ok(!tag.includes(ids.secPc), '父级扩大不得越界到背景屏：' + tag);
    assert.ok(!tag.includes(ids.pageTarget), '父级扩大不得越界到背景元素：' + tag);
    assert.equal(await page.locator('.qa-hover-box.is-modal-box').count(), 1);
  }
  assert.equal(expanded, true, '弹窗内元素应可扩大到父级');
  for (let index = 0; index < 8; index += 1) {
    const shrink = page.locator('.qa-shrink-child');
    if (await shrink.count() === 0) break;
    await shrink.click();
  }
  assert.match(await page.locator('.qa-hover-tag').textContent(), new RegExp(ids.modalAInner));
  await page.mouse.click(innerBox.x + innerBox.width / 2, innerBox.y + innerBox.height / 2);
  assert.match(await page.locator('#location').textContent(), new RegExp(ids.modalAInner + ' \\[弹窗\\]'));
  await page.locator('#comment').fill('弹窗A意见');
  await page.locator('#comments button[type=submit]').click();
  await page.locator('.qc-pin.is-modal-pin').waitFor({ timeout: 5000 });
  assert.equal(await page.locator('.qc-pin.is-modal-pin').count(), 1);
  assert.equal(await page.locator('.qc-pin:not(.is-modal-pin)').count(), 0, '弹窗打开时背景图钉必须继续隐藏');
  const modalACommentId = await commentIdOf('弹窗A意见');

  // 场景 3：弹窗 A 打开期间点击背景页评论 -> 自动关弹窗、底屏高亮、无 6s 超时
  await ensureCommentsOpen();
  await page.locator('#notes li', { hasText: '背景页意见' }).locator('.qc-note-jump').click();
  await frame.locator('#' + ids.modalA).waitFor({ state: 'hidden', timeout: 3000 });
  await page.locator('.qc-jump-highlight').waitFor({ timeout: 3000 });
  assert.equal(await frame.locator('#' + ids.secPc).evaluate((el) => el.inert === false), true);
  assert.doesNotMatch(await page.locator('#status').textContent(), /尚未就绪/);

  // 场景 4：建立弹窗 B 评论；打开 A 期间点击弹窗 B 评论 -> 关 A 开 B，仅展示 B 图钉
  await frame.locator('#' + ids.openB).click();
  await frame.locator('#' + ids.modalB).waitFor({ state: 'visible', timeout: 5000 });
  await hoverAndSubmit(ids.modalBInner, '弹窗B意见');
  await page.locator('.qc-pin.is-modal-pin').waitFor({ timeout: 5000 });
  const modalBCommentId = await commentIdOf('弹窗B意见');
  await page.keyboard.press('Escape');
  await frame.locator('#' + ids.modalB).waitFor({ state: 'hidden', timeout: 5000 });
  await page.waitForFunction(() => document.querySelectorAll('.qc-pin.is-modal-pin').length === 0, null, { timeout: 3000 });

  await frame.locator('#' + ids.openA).click();
  await frame.locator('#' + ids.modalA).waitFor({ state: 'visible', timeout: 5000 });
  await ensureCommentsOpen();
  await page.locator('#notes li', { hasText: '弹窗B意见' }).locator('.qc-note-jump').click();
  await frame.locator('#' + ids.modalA).waitFor({ state: 'hidden', timeout: 3000 });
  await frame.locator('#' + ids.modalB).waitFor({ state: 'visible', timeout: 5000 });
  await page.locator('.qc-jump-highlight').waitFor({ timeout: 3000 });
  assert.doesNotMatch(await page.locator('#status').textContent(), /尚未就绪/);
  const pinsAfterB = page.locator('.qc-pin.is-modal-pin');
  await pinsAfterB.waitFor({ timeout: 5000 });
  assert.equal(await pinsAfterB.count(), 1);
  assert.equal(await pinsAfterB.getAttribute('data-comment-id'), modalBCommentId);
  assert.equal(await page.locator('.qc-pin:not(.is-modal-pin)').count(), 0);

  // 场景 5：弹窗关闭且切到移动端后点击弹窗 A 评论 -> 自动恢复 PC、打开弹窗 A、高亮并仅显示 A 图钉
  await page.keyboard.press('Escape');
  await frame.locator('#' + ids.modalB).waitFor({ state: 'hidden', timeout: 5000 });
  await page.locator('[data-device-group="iPhone"]').click();
  assert.equal(await page.locator('[data-device-group="iPhone"]').getAttribute('aria-pressed'), 'true');
  await frame.locator('#' + ids.secMobile + '.is-current').waitFor({ state: 'visible', timeout: 5000 });
  await ensureCommentsOpen();
  await page.locator('#notes li', { hasText: '弹窗A意见' }).locator('.qc-note-jump').click();
  await page.waitForFunction(() => document.querySelector('[data-device-group="PC"]')?.getAttribute('aria-pressed') === 'true', null, { timeout: 10000 });
  await frame.locator('#' + ids.modalA).waitFor({ state: 'visible', timeout: 5000 });
  await page.locator('.qc-jump-highlight').waitFor({ timeout: 5000 });
  assert.doesNotMatch(await page.locator('#status').textContent(), /尚未就绪/);
  const pinsAfterA = page.locator('.qc-pin.is-modal-pin');
  await pinsAfterA.waitFor({ timeout: 5000 });
  assert.equal(await pinsAfterA.count(), 1);
  assert.equal(await pinsAfterA.getAttribute('data-comment-id'), modalACommentId);
  assert.equal(await page.locator('.qc-pin:not(.is-modal-pin)').count(), 0);

  // 全屏不透明弹窗：壳层空白不得框住整个遮罩，父级扩大不得扩到全屏 modal 根
  await page.keyboard.press('Escape');
  await frame.locator('#' + ids.modalA).waitFor({ state: 'hidden', timeout: 5000 });
  await frame.locator('#' + ids.openFull).click();
  await frame.locator('#' + ids.modalFull).waitFor({ state: 'visible', timeout: 5000 });
  assert.equal(await frame.locator('#' + ids.modalFull).evaluate((el) => el.classList.contains('overlay-fullscreen')), true,
    '全屏不透明弹窗 DOM 必须带 .overlay-fullscreen');
  assert.equal(await frame.locator('#' + ids.secPc).evaluate((el) => el.inert === true), true,
    '全屏弹窗打开时底屏也必须被置 inert');
  const cornerHit = await frame.locator('body').evaluate(() => {
    const el = document.elementFromPoint(innerWidth * 0.04, innerHeight * 0.04);
    return { id: el?.id ?? null, classes: String(el?.className ?? '') };
  });
  assert.match(cornerHit.classes, /overlay-layout|overlay-content/,
    '全屏弹窗 4% 空白角落应由 .overlay-layout/.overlay-content 命中：' + JSON.stringify(cornerHit));
  await page.locator('#locate').click();
  const fullBox = await frame.locator('#' + ids.modalFull).boundingBox();
  assert.ok(fullBox);
  await page.mouse.move(fullBox.x + fullBox.width * 0.04, fullBox.y + fullBox.height * 0.04);
  await page.waitForTimeout(120);
  assert.equal(await page.locator('.qa-hover-box').count(), 0, '全屏弹窗 4% 空白角落不得出现蓝框');
  const fullInnerBox = await frame.locator('#' + ids.modalFullInner).boundingBox();
  assert.ok(fullInnerBox);
  await page.mouse.move(fullInnerBox.x + fullInnerBox.width / 2, fullInnerBox.y + fullInnerBox.height / 2);
  await page.locator('.qa-hover-box.is-modal-box').waitFor({ timeout: 5000 });
  assert.match(await page.locator('.qa-hover-tag').textContent(), new RegExp(ids.modalFullInner));
  let fullExpanded = false;
  for (let index = 0; index < 6; index += 1) {
    const expand = page.locator('.qa-expand-parent');
    if (await expand.count() === 0) break;
    fullExpanded = true;
    await expand.click();
    const tag = ((await page.locator('.qa-hover-tag').textContent()) ?? '').split(' · ')[0];
    assert.notEqual(tag, ids.modalFull, '全屏弹窗父级扩大不得命中全屏 modal 根');
    assert.notEqual(tag, ids.secPc, '全屏弹窗父级扩大不得越界到背景屏');
    assert.equal(await page.locator('.qa-hover-box.is-modal-box').count(), 1);
  }
  assert.equal(fullExpanded, true, '全屏弹窗内卡片元素应可扩大到父级');
  assert.equal(await page.locator('.qa-hover-box.is-modal-box').count(), 1);

  assert.equal(errors.length, 0, '无未捕获异常：' + errors.join(' | '));
});
