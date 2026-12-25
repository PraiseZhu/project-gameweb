import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire, registerHooks } from 'node:module';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { createSafeStaticServer } from '../../stop1-figma-pixel/tool/src/safe-server.mjs';
import { launchChromium, resolveModule } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { skipWithoutPlaywright } from './helpers/env.mjs';
import { buildPage, floatingVideoPlayer, floatingVideoRelativeBox, fullscreenModal } from '../src/c-page-render.mjs';
import { auditFloatingVideoOverlay, auditFloatingVideoOverlays, auditOverlayReference, interactionChecks, judgeFloatingVideoCoverage, planFloatingVideoOverlays, planFullscreenDialogs } from '../src/c-check/browser-audit.mjs';
import { compileOnePage } from '../../figma-naming/tool/src/onepage/compile.mjs';
import { runAScope } from '../src/a-scope.mjs';
import { runBExtract } from '../src/b-extract.mjs';
import { runBSupplement } from '../src/b-supplement.mjs';
import { runBHandoff } from '../src/b-handoff.mjs';
import { runCAssets } from '../src/c-assets.mjs';
import { runCGenerate } from '../src/c-page-generate.mjs';
import { byteDigest, HANDOFF_CONSUMER } from '../src/handoff-check.mjs';
import { projectConfigPath, writeProjectConfigAtomic } from '../src/project-config.mjs';

const require = createRequire(import.meta.url);
const SYNTHETIC_VIDEO_URL = 'https://media.synthetic-demo.dev/media/pv.webm';
const stage = { x: 0, y: 0, w: 400, h: 800 };
const solid = (r, g, b, opacity = 1) => ({ type: 'SOLID', color: { r: r / 255, g: g / 255, b: b / 255, a: 1 }, opacity, visible: true });

function videoModalFixture(overrides = {}) {
  const modal = {
    id: 'modal-video', scope: 'modal:video', role: 'modal', type: 'FRAME', parentId: null, ancestorIds: [],
    box: stage, parentBox: stage, pageBox: stage, status: 'determined', visible: true, designVisible: true,
    style: { fills: [solid(255, 255, 255)] },
    ...overrides.modal,
  };
  const refBg = {
    id: 'ref-bg', scope: 'modal:video', role: 'bg', why: 'ref', type: 'RECTANGLE', parentId: 'modal-video', ancestorIds: ['modal-video'],
    box: stage, parentBox: stage, pageBox: stage, status: 'skipped', visible: true, designVisible: true,
    style: { fills: [solid(0, 0, 0)] },
  };
  const player = {
    id: 'hot-video', scope: 'modal:video', role: 'hot', type: 'RECTANGLE', parentId: 'modal-video', ancestorIds: ['modal-video'],
    box: { x: 20, y: 300, w: 360, h: 200 }, parentBox: { x: 20, y: 300, w: 360, h: 200 }, pageBox: { x: 20, y: 300, w: 360, h: 200 },
    status: 'determined', visible: true, designVisible: true, style: { fills: [solid(51, 153, 77)] },
    action: { type: 'play-video', key: 'pv', targets: [] },
    ...overrides.player,
  };
  const close = {
    id: 'close-video', scope: 'modal:video', role: 'btn', type: 'FRAME', parentId: 'modal-video', ancestorIds: ['modal-video'],
    box: { x: 340, y: 20, w: 40, h: 40 }, parentBox: { x: 340, y: 20, w: 40, h: 40 }, pageBox: { x: 340, y: 20, w: 40, h: 40 },
    status: 'determined', visible: true, designVisible: true,
    action: { type: 'close-modal', targets: [{ id: 'modal-video', scope: 'modal:video' }] },
    ...overrides.close,
  };
  const extra = overrides.extra ?? [];
  const childOf = new Map();
  const add = (node) => {
    const list = childOf.get(node.parentId) ?? [];
    list.push(node);
    childOf.set(node.parentId, list);
  };
  add(refBg); add(player); add(close); for (const node of extra) add(node);
  const children = (node) => childOf.get(node.id) ?? node.children ?? [];
  return { modal, refBg, player, close, extra, children, all: [refBg, player, close, ...extra] };
}

function parseConfigSource(source) {
  const match = /^window\.OnePageConfig = JSON\.parse\(("(?:[^"\\]|\\.)*")\);\s*$/.exec(source);
  assert.ok(match, 'config.js 格式应可解析');
  return JSON.parse(JSON.parse(match[1]));
}

function parseBuiltConfig(built) {
  return parseConfigSource(built.files['js/config.js']);
}

function buildVideoInventoryWithAction(action, extraVideos = undefined) {
  const inventory = buildVideoInventory();
  const modal = inventory.attachments.modals[0];
  const hot = modal.nodes.find((node) => node.id === 'hot-video');
  if (action === undefined) delete hot.action;
  else hot.action = action;
  return { inventory, modal, hot };
}

function buildVideoInventory() {
  const det = { status: 'determined', visible: true, designVisible: true };
  const box = (x, y, w, h) => ({ x, y, w, h });
  const fixture = videoModalFixture();
  const modalNodes = [
    { ...det, ...fixture.modal, id: 'modal-video', name: 'video modal' },
    { ...det, ...fixture.refBg, id: 'ref-bg', name: 'ref background' },
    { ...det, ...fixture.player, id: 'hot-video', name: 'play area' },
    { ...det, ...fixture.close, id: 'close-video', name: 'close control', style: { fills: [solid(240, 240, 240)] } },
  ];
  return {
    nodes: [
      { ...det, id: 'sec-1', scope: 'page', role: 'sec', name: 'sec/1', type: 'FRAME', parentId: null, ancestorIds: [],
        box: stage, parentBox: stage, pageBox: stage },
      { ...det, id: 'page-color-left', scope: 'page', role: 'hot', name: 'page left', type: 'RECTANGLE',
        parentId: 'sec-1', ancestorIds: ['sec-1'], box: box(0, 0, 200, 800), parentBox: box(0, 0, 200, 800), pageBox: box(0, 0, 200, 800),
        style: { fills: [solid(220, 80, 40)] } },
      { ...det, id: 'page-color-right', scope: 'page', role: 'hot', name: 'page right', type: 'RECTANGLE',
        parentId: 'sec-1', ancestorIds: ['sec-1'], box: box(200, 0, 200, 800), parentBox: box(200, 0, 200, 800), pageBox: box(200, 0, 200, 800),
        style: { fills: [solid(40, 120, 220)] } },
      { ...det, id: 'open-video', scope: 'page', role: 'btn', name: 'open video', label: 'Open Video', type: 'FRAME',
        parentId: 'sec-1', ancestorIds: ['sec-1'], box: box(20, 20, 120, 60), parentBox: box(20, 20, 120, 60), pageBox: box(20, 20, 120, 60),
        action: { type: 'open-modal', targets: [{ id: 'modal-video', scope: 'modal:video' }] } },
    ],
    relations: [],
    attachments: { modals: [{ id: 'video', nodes: modalNodes }] },
  };
}

function loadPng() {
  const path = resolveModule('pngjs');
  return createRequire(path)(path).PNG;
}

function pixelAt(png, x, y) {
  const offset = (y * png.width + x) * 4;
  return [png.data[offset], png.data[offset + 1], png.data[offset + 2], png.data[offset + 3]];
}

async function createLocalPlayableVideo(browser) {
  const page = await browser.newPage();
  try {
    await page.setContent('<!doctype html><canvas id="media-canvas" width="64" height="64"></canvas>');
    const recorded = await page.evaluate(async () => {
      const canvas = document.getElementById('media-canvas');
      const ctx = canvas.getContext('2d');
      let tick = 0;
      const draw = () => {
        ctx.fillStyle = tick % 2 === 0 ? '#00ff00' : '#00ffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        tick += 1;
      };
      draw();
      const stream = canvas.captureStream(15);
      const mime = ['video/webm;codecs=vp8', 'video/webm;codecs=vp9', 'video/webm']
        .find((type) => MediaRecorder.isTypeSupported(type));
      if (!mime) throw new Error('MediaRecorder 不支持本地 webm 生成');
      const chunks = [];
      const recorder = new MediaRecorder(stream, { mimeType: mime });
      recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
      const stopped = new Promise((resolve) => { recorder.onstop = resolve; });
      recorder.start(100);
      const timer = setInterval(draw, 60);
      await new Promise((resolve) => setTimeout(resolve, 2600));
      clearInterval(timer);
      recorder.stop();
      await stopped;
      stream.getTracks().forEach((track) => track.stop());
      const bytes = new Uint8Array(await new Blob(chunks, { type: 'video/webm' }).arrayBuffer());
      let binary = '';
      for (let offset = 0; offset < bytes.length; offset += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
      }
      return { base64: btoa(binary), mime: 'video/webm', size: bytes.length };
    });
    return { bytes: Buffer.from(recorded.base64, 'base64'), mime: recorded.mime, size: recorded.size };
  } finally { await page.close(); }
}

function createTestCleanup() {
  const buckets = { contexts: new Set(), browsers: new Set(), servers: new Set(), dirs: new Set() };
  const pendingErrors = [];
  const assertClosable = (kind, value) => {
    if (!value || typeof value.close !== 'function') {
      throw new TypeError(kind + ' 注册必须是带 close() 函数的真实资源，拒绝包装对象');
    }
  };
  const closeAll = async (kind, close, errors) => {
    const items = [...buckets[kind]].reverse();
    buckets[kind].clear();
    for (const item of items) {
      try { await close(item); } catch (error) { errors.push(error); }
    }
  };
  return {
    context(context) { assertClosable('context', context); buckets.contexts.add(context); return context; },
    async closeContext(context) {
      if (!buckets.contexts.has(context)) return;
      buckets.contexts.delete(context);
      try {
        await context.close();
      } catch (error) {
        // 早关失败保留该 context 给最终清理重试，并显式抛出错误；错误同时累计到最终 AggregateError。
        buckets.contexts.add(context);
        pendingErrors.push(error);
        throw error;
      }
    },
    browser(browser) { assertClosable('browser', browser); buckets.browsers.add(browser); return browser; },
    server(server) { assertClosable('server', server); buckets.servers.add(server); return server; },
    dir(dir) {
      if (typeof dir !== 'string' || !dir) throw new TypeError('dir 注册必须是有效临时目录路径');
      buckets.dirs.add(dir);
      return dir;
    },
    async close() {
      const errors = [...pendingErrors];
      pendingErrors.length = 0;
      await closeAll('contexts', (context) => context.close(), errors);
      await closeAll('browsers', (browser) => browser.close(), errors);
      await closeAll('servers', (server) => server.close(), errors);
      await closeAll('dirs', (dir) => rmSync(dir, { recursive: true, force: true }), errors);
      if (errors.length) throw new AggregateError(errors, '测试资源清理失败：' + errors.length + ' 项');
    },
  };
}

async function writeBuiltDir(built, extraCss = '', extraScript = '') {
  const dir = mkdtempSync(join(tmpdir(), 'onepage-329-'));
  for (const [relPath, content] of Object.entries(built.files)) {
    const full = join(dir, relPath);
    mkdirSync(dirname(full), { recursive: true });
    let output = content;
    if (relPath === 'css/styles.css') output += '\n' + extraCss;
    if (extraScript && relPath.endsWith('.html')) output = output.replace('</body>', '<script>' + extraScript + '</script></body>');
    writeFileSync(full, output);
  }
  return dir;
}


const ISOLATED_AUDIT_BASE_URL = new URL('../src/c-check/browser-audit.mjs', import.meta.url).href;
const ISOLATED_SERVER_SPECIFIER = '../../../stop1-figma-pixel/tool/src/safe-server.mjs';
const ISOLATED_PLAYWRIGHT_SPECIFIER = '../../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
const ISOLATED_SERVER_REAL_URL = new URL('../../stop1-figma-pixel/tool/src/safe-server.mjs', import.meta.url).href;
const ISOLATED_PLAYWRIGHT_REAL_URL = new URL('../../stop1-figma-pixel/tool/src/resolve-playwright.mjs', import.meta.url).href;

function isolatedDualFixture() {
  const inventory = buildVideoInventory();
  const built = buildPage({
    baseLanguage: 'cn', ends: ['pc', 'mobile'],
    inventories: { pc: inventory, mobile: inventory },
    manifest: { assets: [], fonts: [] }, pairing: {},
    videos: { pv: { url: SYNTHETIC_VIDEO_URL } },
  });
  const meta = { baseLanguage: 'cn', ends: ['pc', 'mobile'], nodes: built.trace.nodes };
  const config = parseBuiltConfig(built);
  const manifest = { assets: [], fonts: [] };
  const plans = planFloatingVideoOverlays({ pc: inventory, mobile: inventory }, meta);
  return { inventory, built, meta, config, manifest, plans };
}

function dataModuleUrl(source) {
  return 'data:text/javascript;base64,' + Buffer.from(source, 'utf8').toString('base64');
}

async function importIsolatedAudit(id, serverSource, playwrightSource) {
  const auditUrl = ISOLATED_AUDIT_BASE_URL + '?isolated=' + encodeURIComponent(id);
  const scopedServerSource = serverSource + '\n// isolated-case:' + id + '\n';
  const scopedPlaywrightSource = playwrightSource + '\n// isolated-case:' + id + '\n';
  const serverUrl = dataModuleUrl(scopedServerSource);
  const playwrightUrl = dataModuleUrl(scopedPlaywrightSource);
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (context.parentURL === auditUrl) {
        if (specifier === ISOLATED_SERVER_SPECIFIER) return { url: serverUrl, shortCircuit: true };
        if (specifier === ISOLATED_PLAYWRIGHT_SPECIFIER) return { url: playwrightUrl, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
      if (url === serverUrl) return { format: 'module', source: scopedServerSource, shortCircuit: true };
      if (url === playwrightUrl) return { format: 'module', source: scopedPlaywrightSource, shortCircuit: true };
      return nextLoad(url, context);
    },
  });
  try {
    const [mod, serverMock, playwrightMock] = await Promise.all([
      import(auditUrl), import(serverUrl), import(playwrightUrl),
    ]);
    return { mod, serverMock, playwrightMock, serverUrl, playwrightUrl };
  } finally {
    hooks.deregister();
  }
}

async function importIsolatedAuditWithRealRecorder(id) {
  const sharedSource = `export const records = {
  order: [],
  serverCreate: [],
  serverListen: [],
  serverClose: [],
  serverRequested: [],
  browserCreate: [],
  browserClose: [],
  browserDisconnect: [],
  contextCreate: [],
  contextClose: [],
};
// recorder-case:${id}
`;
  const sharedUrl = dataModuleUrl(sharedSource);
  const serverSource = `import { records } from ${JSON.stringify(sharedUrl)};
import { createSafeStaticServer as realCreateServer } from ${JSON.stringify(ISOLATED_SERVER_REAL_URL)};
export function createSafeStaticServer(root) {
  const id = records.serverCreate.length + 1;
  records.serverCreate.push({ id });
  records.order.push('server-create-' + id);
  const server = realCreateServer(root);
  const originalListen = server.listen.bind(server);
  const originalClose = server.close.bind(server);
  const originalRequested = server.requestedPaths.bind(server);
  return {
    server: server.server,
    rootReal: server.rootReal,
    async listen(...args) {
      records.serverListen.push({ id });
      records.order.push('server-listen-' + id);
      return originalListen(...args);
    },
    requestedPaths() {
      records.serverRequested.push({ id });
      records.order.push('server-requested-' + id);
      return originalRequested();
    },
    async close() {
      records.serverClose.push({ id });
      records.order.push('server-close-start-' + id);
      const result = await originalClose();
      records.order.push('server-close-done-' + id);
      return result;
    },
  };
}
`;
  const playwrightSource = `import { records } from ${JSON.stringify(sharedUrl)};
import { launchChromium as realLaunchChromium, resolveModule } from ${JSON.stringify(ISOLATED_PLAYWRIGHT_REAL_URL)};
export { resolveModule };
export async function launchChromium(...args) {
  const id = records.browserCreate.length + 1;
  records.browserCreate.push({ id });
  records.order.push('browser-create-' + id);
  const launched = await realLaunchChromium(...args);
  const browser = launched.browser;
  browser.on('disconnected', () => {
    records.browserDisconnect.push({ id });
    records.order.push('browser-disconnect-' + id);
  });
  const originalClose = browser.close.bind(browser);
  browser.close = async (...closeArgs) => {
    records.browserClose.push({ id });
    records.order.push('browser-close-start-' + id);
    try {
      return await originalClose(...closeArgs);
    } finally {
      records.order.push('browser-close-done-' + id);
    }
  };
  const originalNewContext = browser.newContext.bind(browser);
  browser.newContext = async (...contextArgs) => {
    const contextId = records.contextCreate.length + 1;
    records.contextCreate.push({ id: contextId, browserId: id, options: contextArgs[0] ?? {} });
    records.order.push('context-create-' + contextId);
    const context = await originalNewContext(...contextArgs);
    const originalContextClose = context.close.bind(context);
    context.close = async (...closeArgs) => {
      records.contextClose.push({ id: contextId, browserId: id });
      records.order.push('context-close-' + contextId);
      return originalContextClose(...closeArgs);
    };
    return context;
  };
  return launched;
}
`;
  const { mod } = await importIsolatedAudit(id, serverSource, playwrightSource);
  const shared = await import(sharedUrl);
  return { mod, records: shared.records };
}

function mockServerModuleSource() {
  return `
export const state = {
  created: [],
  listenCalls: [],
  closeCalls: [],
  requestedPathsCalls: [],
  listenFailAt: 0,
  closeFailAt: 0,
  requestedEntries: [],
};
export function createSafeStaticServer(root) {
  const id = state.created.length + 1;
  state.created.push({ id, root });
  let active = false;
  return {
    async listen() {
      state.listenCalls.push({ id, root });
      if (state.listenFailAt === id) throw new Error('mock-server-listen-failed');
      active = true;
      return 'http://synthetic.invalid/' + id;
    },
    requestedPaths() {
      state.requestedPathsCalls.push({ id, afterClose: !active });
      return state.requestedEntries.map((entry) => ({ ...entry }));
    },
    async close() {
      state.closeCalls.push({ id, active });
      if (state.closeFailAt === id) throw new Error('mock-server-close-failed');
      active = false;
    },
  };
}
`;
}

function mockPlaywrightModuleSource() {
  return `
export const state = {
  launchCalls: [],
  launches: [],
  contexts: [],
  gotos: [],
  contextCloseCalls: [],
  browserCloseCalls: [],
  browserDisconnectCalls: [],
  cdpSessions: [],
  launchFailAt: 0,
  contextFailAt: 0,
  contextCloseFailAt: 0,
  browserCloseFailAt: 0,
  emulateMediaFailAt: 0,
  detachFailAt: 0,
};
export function resolveModule(name) {
  throw new Error('unexpected-resolve-module:' + name);
}
export async function launchChromium(...args) {
  const id = state.launchCalls.length + 1;
  state.launchCalls.push({ id, args });
  if (state.launchFailAt === id) throw new Error('mock-browser-launch-failed');
  const record = { id, closed: false, contextCount: 0, pid: 2147483647 };
  state.launches.push(record);
  const disconnected = [];
  const browser = {
    version() { return 'mock-browser'; },
    on(event, listener) {
      if (event === 'disconnected') disconnected.push(listener);
      return browser;
    },
    once(event, listener) {
      if (event === 'disconnected') disconnected.push(listener);
      return browser;
    },
    isConnected() { return !record.closed; },
    async newBrowserCDPSession() {
      const sessionRecord = { browserId: id, detached: false };
      state.cdpSessions.push(sessionRecord);
      return {
        async send(method) {
          if (method !== 'SystemInfo.getProcessInfo') throw new Error('unexpected-cdp-method');
          return { processInfo: [{ type: 'browser', id: record.pid }] };
        },
        async detach() {
          sessionRecord.detached = true;
          if (state.detachFailAt === id) throw new Error('mock-cdp-detach-failed');
        },
      };
    },
    async newContext(options = {}) {
      record.contextCount += 1;
      if (state.contextFailAt === id) throw new Error('mock-context-create-failed');
      const contextRecord = { id: state.contexts.length + 1, browserId: id, options, closed: false, pageCount: 0 };
      state.contexts.push(contextRecord);
      const page = {
        on() {},
        once() {},
        async waitForFunction() { return true; },
        locator() {
          return {
            async count() { return 1; },
            async evaluate() { return {}; },
            async evaluateAll() { return []; },
          };
        },
        keyboard: { async press() {} },
        mouse: { async move() {}, async click() {} },
        async emulateMedia() {
          if (state.emulateMediaFailAt === id) throw new Error('mock-emulate-media-failed');
        },
        async evaluate() { return {}; },
        async goto(url) {
          state.gotos.push({ browserId: id, url });
          return { ok: () => true, status: () => 200, url: () => url };
        },
        async screenshot() { throw new Error('mock-screenshot-not-expected'); },
      };
      return {
        async route() {},
        async addInitScript() {},
        async newPage() {
          contextRecord.pageCount += 1;
          return page;
        },
        on() {},
        async close() {
          state.contextCloseCalls.push({ contextId: contextRecord.id, browserId: id });
          contextRecord.closed = true;
          if (state.contextCloseFailAt === id) throw new Error('mock-context-close-failed');
        },
      };
    },
    async close() {
      state.browserCloseCalls.push({ id });
      const fail = state.browserCloseFailAt === id;
      record.closed = true;
      for (const listener of disconnected) listener();
      state.browserDisconnectCalls.push({ id });
      if (fail) throw new Error('mock-browser-close-failed');
    },
  };
  return { browser };
}
`;
}

// ── #329 单测：悬浮视频播放器识别与全屏实底边界 ───────────────────────────

test('#329 floatingVideoPlayer: 悬浮视频弹窗识别、根填充不算全屏实底，ref/与隐藏内容忽略', () => {
  const { modal, children, player } = videoModalFixture();
  assert.equal(floatingVideoPlayer(modal, children(modal), stage, children), player);
  assert.equal(fullscreenModal(modal, children(modal), stage, children), false);

  const hiddenExtra = { id: 'hidden-copy', scope: 'modal:video', role: 'copy', type: 'TEXT', parentId: 'modal-video', ancestorIds: ['modal-video'],
    parentBox: { x: 0, y: 0, w: 100, h: 30 }, visible: false, designVisible: false, text: { characters: 'hidden' }, style: { fills: [solid(0, 0, 0)] } };
  const hiddenSecondHot = { ...player, id: 'hot-hidden', visible: false, designVisible: false, parentBox: { x: 0, y: 0, w: 100, h: 100 } };
  const hiddenFixture = videoModalFixture({ extra: [hiddenExtra, hiddenSecondHot] });
  assert.equal(floatingVideoPlayer(hiddenFixture.modal, hiddenFixture.children(hiddenFixture.modal), stage, hiddenFixture.children), hiddenFixture.player);
  assert.equal(fullscreenModal(hiddenFixture.modal, hiddenFixture.children(hiddenFixture.modal), stage, hiddenFixture.children), false);

  const hiddenHot = { ...player, visible: false };
  const hiddenHotFixture = videoModalFixture({ player: hiddenHot });
  assert.equal(floatingVideoPlayer(hiddenHotFixture.modal, hiddenHotFixture.children(hiddenHotFixture.modal), stage, hiddenHotFixture.children), null);
});

test('#329 floatingVideoPlayer: 排除非ref实底、满铺播放器、混合内容、无效/越界矩形与导航弹窗', () => {
  const nonRefOpaque = { id: 'solid-bg', scope: 'modal:video', role: 'bg', type: 'RECTANGLE', parentId: 'modal-video', ancestorIds: ['modal-video'],
    box: stage, parentBox: stage, pageBox: stage, status: 'determined', visible: true, designVisible: true,
    style: { fills: [solid(0, 0, 0)] } };
  let fixture = videoModalFixture({ extra: [nonRefOpaque] });
  assert.equal(floatingVideoPlayer(fixture.modal, fixture.children(fixture.modal), stage, fixture.children), null);
  assert.equal(fullscreenModal(fixture.modal, fixture.children(fixture.modal), stage, fixture.children), true);

  fixture = videoModalFixture({ player: { box: stage, parentBox: stage, pageBox: stage } });
  assert.equal(floatingVideoPlayer(fixture.modal, fixture.children(fixture.modal), stage, fixture.children), null);

  fixture = videoModalFixture({ player: { box: { x: 0, y: 0, w: 399, h: 800 }, parentBox: { x: 0, y: 0, w: 399, h: 800 }, pageBox: { x: 0, y: 0, w: 399, h: 800 } } });
  assert.equal(floatingVideoPlayer(fixture.modal, fixture.children(fixture.modal), stage, fixture.children), null, '仅一维留出 1px 仍按满铺拒绝');

  fixture = videoModalFixture({ player: { box: { x: -2, y: 300, w: 360, h: 200 }, parentBox: { x: -2, y: 300, w: 360, h: 200 }, pageBox: { x: -2, y: 300, w: 360, h: 200 } } });
  assert.equal(floatingVideoPlayer(fixture.modal, fixture.children(fixture.modal), stage, fixture.children), null, '越界矩形拒绝');

  fixture = videoModalFixture({ player: { box: { x: 20, y: 300, w: 0, h: 200 }, parentBox: { x: 20, y: 300, w: 0, h: 200 }, pageBox: { x: 20, y: 300, w: 0, h: 200 } } });
  assert.equal(floatingVideoPlayer(fixture.modal, fixture.children(fixture.modal), stage, fixture.children), null, '无效宽高拒绝');

  const mixedCopy = { id: 'mixed-copy', scope: 'modal:video', role: 'copy', type: 'TEXT', parentId: 'modal-video', ancestorIds: ['modal-video'],
    parentBox: { x: 20, y: 40, w: 120, h: 30 }, box: { x: 20, y: 40, w: 120, h: 30 }, pageBox: { x: 20, y: 40, w: 120, h: 30 },
    status: 'determined', visible: true, designVisible: true, text: { characters: '标题' } };
  fixture = videoModalFixture({ extra: [mixedCopy] });
  assert.equal(floatingVideoPlayer(fixture.modal, fixture.children(fixture.modal), stage, fixture.children), null, '混合页面文案拒绝');

  const extraAction = { id: 'extra-go', scope: 'modal:video', role: 'btn', type: 'FRAME', parentId: 'modal-video', ancestorIds: ['modal-video'],
    parentBox: { x: 20, y: 40, w: 120, h: 30 }, status: 'determined', visible: true, designVisible: true,
    action: { type: 'go-section', targets: ['sec-1'] } };
  fixture = videoModalFixture({ extra: [extraAction] });
  assert.equal(floatingVideoPlayer(fixture.modal, fixture.children(fixture.modal), stage, fixture.children), null, '额外动作拒绝');

  const navGroup = { id: 'nav-group', scope: 'modal:video', role: 'grp', type: 'FRAME', parentId: 'modal-video', ancestorIds: ['modal-video'],
    parentBox: { x: 0, y: 100, w: 200, h: 300 }, layout: { layoutMode: 'VERTICAL', itemSpacing: 8 }, visible: true, designVisible: true };
  const goOne = { id: 'go-1', scope: 'modal:video', role: 'btn', parentId: 'nav-group', ancestorIds: ['modal-video', 'nav-group'], action: { type: 'go-section' }, visible: true, designVisible: true };
  const goTwo = { id: 'go-2', scope: 'modal:video', role: 'btn', parentId: 'nav-group', ancestorIds: ['modal-video', 'nav-group'], action: { type: 'go-section' }, visible: true, designVisible: true };
  navGroup.children = [goOne, goTwo];
  const navFixture = videoModalFixture({ extra: [] });
  // 导航弹窗：close + 竖排两 go-section + 根不透明填充 → 不得算悬浮视频，仍是全屏实底反例
  const navModal = { ...navFixture.modal };
  const navKids = [navFixture.close, navGroup];
  const navCollect = (node) => node === navGroup ? [goOne, goTwo] : (node.children ?? []);
  assert.equal(floatingVideoPlayer(navModal, navKids, stage, navCollect), null);
  assert.equal(fullscreenModal(navModal, navKids, stage, navCollect), true);
});

test('#329 floatingVideoPlayer: 普通不透明根弹窗不误命中', () => {
  const modal = {
    id: 'modal-normal', scope: 'modal:normal', role: 'modal', type: 'FRAME', parentId: null,
    box: stage, parentBox: stage, status: 'determined', visible: true, designVisible: true,
    style: { fills: [solid(10, 11, 16)] },
  };
  const card = { id: 'card', scope: 'modal:normal', role: 'panel', type: 'FRAME', parentId: 'modal-normal',
    parentBox: { x: 100, y: 200, w: 200, h: 300 }, style: { fills: [solid(51, 68, 102)] }, visible: true, designVisible: true };
  const children = (node) => node.id === 'modal-normal' ? [card] : [];
  assert.equal(floatingVideoPlayer(modal, children(modal), stage, children), null);
  assert.equal(fullscreenModal(modal, children(modal), stage, children), true);
});

function metaForVideoInventory(inventory) {
  return {
    baseLanguage: 'cn', ends: ['pc'],
    nodes: [
      { end: 'pc', nodeId: 'sec-1', scope: 'page', role: 'sec', domId: 'sec-1-dom' },
      { end: 'pc', nodeId: 'open-video', scope: 'page', role: 'btn', domId: 'open-video-dom' },
      { end: 'pc', nodeId: 'modal-video', scope: 'modal:video', role: 'modal', domId: 'modal-video-dom', fullscreen: false },
      { end: 'pc', nodeId: 'hot-video', scope: 'modal:video', role: 'hot', domId: 'hot-video-dom' },
      { end: 'pc', nodeId: 'close-video', scope: 'modal:video', role: 'btn', domId: 'close-video-dom' },
    ],
  };
}

test('#329 planner 可见性过滤：skipped 切图子层/外语节点不误伤，无名图元不丢弃，D08 不误判实底', () => {
  const inventory = buildVideoInventory();
  const modal = inventory.attachments.modals[0];
  modal.nodes.push(
    { id: 'baked-slice', scope: 'modal:video', role: 'img', type: 'RECTANGLE', status: 'skipped', why: 'slice-child',
      parentId: 'modal-video', ancestorIds: ['modal-video'], visible: true, designVisible: true,
      parentBox: { x: 0, y: 0, w: 30, h: 30 }, style: { fills: [solid(1, 2, 3)] } },
    { id: 'baked-fixed', scope: 'modal:video', role: 'img', type: 'RECTANGLE', status: 'skipped', why: 'fixed-asset-child',
      parentId: 'modal-video', ancestorIds: ['modal-video'], visible: true, designVisible: true,
      parentBox: { x: 0, y: 40, w: 30, h: 30 }, style: { fills: [solid(1, 2, 3)] } },
    { id: 'lang-en-copy', scope: 'modal:video', role: 'copy', type: 'TEXT', status: 'determined', langs: ['en'],
      parentId: 'modal-video', ancestorIds: ['modal-video'], visible: true, designVisible: true,
      parentBox: { x: 20, y: 80, w: 120, h: 24 }, text: { characters: 'EN only' }, style: { fills: [solid(1, 2, 3)] } },
  );
  const meta = metaForVideoInventory(inventory);
  const plan = planFloatingVideoOverlays({ pc: inventory }, meta);
  assert.equal(plan.length, 1, 'skipped 已烘焙子层与外语节点不得把可见视频候选误判成混合');
  assert.deepEqual(plan[0].missing, []);
  assert.deepEqual(planFullscreenDialogs({ pc: inventory }, 'cn'), [], 'D08 不得把该悬浮视频误判成全屏实底');
  assert.equal(planFloatingVideoOverlays({ pc: inventory }, { ...meta, baseLanguage: 'en' }).length, 0,
    '英文基础页外语节点变为可见混合内容后不再命中悬浮视频');

  const primitiveInventory = buildVideoInventory();
  primitiveInventory.attachments.modals[0].nodes.push({
    id: 'unnamed-primitive', scope: 'modal:video', type: 'RECTANGLE', status: 'skipped',
    parentId: 'modal-video', ancestorIds: ['modal-video'], visible: true, designVisible: true,
    parentBox: { x: 5, y: 5, w: 12, h: 12 }, style: { fills: [solid(9, 9, 9)] },
  });
  assert.equal(planFloatingVideoOverlays({ pc: primitiveInventory }, metaForVideoInventory(primitiveInventory)).length, 0,
    '实际渲染的无名图元不得被无差别丢弃');
});

test('#329 planner 缺屏/缺 player 映射：移除任取 sec 兜底，别屏存在仍 missing screen', () => {
  const inventory = buildVideoInventory();
  const baseMeta = metaForVideoInventory(inventory);
  const withoutTargetScreen = {
    ...baseMeta,
    nodes: [
      ...baseMeta.nodes.filter((row) => row.nodeId !== 'sec-1'),
      { end: 'pc', nodeId: 'sec-other', scope: 'page', role: 'sec', domId: 'sec-other-dom' },
    ],
  };
  const missingScreen = planFloatingVideoOverlays({ pc: inventory }, withoutTargetScreen);
  assert.equal(missingScreen.length, 1);
  assert.ok(missingScreen[0].missing.includes('screen'), '目标屏缺失必须 missing screen，不得任取别屏');
  assert.equal(missingScreen[0].hostScreenDomId, null);

  const withoutPlayerRow = {
    ...baseMeta,
    nodes: baseMeta.nodes.filter((row) => row.nodeId !== 'hot-video'),
  };
  const missingPlayer = planFloatingVideoOverlays({ pc: inventory }, withoutPlayerRow);
  assert.equal(missingPlayer.length, 1);
  assert.ok(missingPlayer[0].missing.includes('player'));
  assert.equal(missingPlayer[0].playerDomId, null);
});

test('#329 floatingVideoRelativeBox：wrapper(100,100)+hot(20,200)=(120,300)，嵌套越界拒绝且防环', () => {
  const inventory = buildVideoInventory();
  const modal = inventory.attachments.modals[0].nodes.find((node) => node.id === 'modal-video');
  const hot = inventory.attachments.modals[0].nodes.find((node) => node.id === 'hot-video');
  const wrapper = {
    id: 'player-wrap', scope: 'modal:video', role: 'grp', type: 'FRAME', status: 'determined', visible: true, designVisible: true,
    parentId: 'modal-video', ancestorIds: ['modal-video'],
    box: { x: 100, y: 100, w: 300, h: 300 }, parentBox: { x: 100, y: 100, w: 300, h: 300 }, pageBox: { x: 100, y: 100, w: 300, h: 300 },
  };
  inventory.attachments.modals[0].nodes.push(wrapper);
  hot.parentId = 'player-wrap';
  hot.ancestorIds = ['modal-video', 'player-wrap'];
  hot.parentBox = { x: 20, y: 200, w: 100, h: 100 };
  hot.box = { x: 120, y: 300, w: 100, h: 100 };
  hot.pageBox = { x: 120, y: 300, w: 100, h: 100 };
  const nodes = inventory.nodes.concat(inventory.attachments.modals[0].nodes);
  const kids = (owner) => nodes.filter((item) => item.parentId === owner.id && item.scope === owner.scope);
  const box = floatingVideoRelativeBox(modal, hot, kids);
  assert.deepEqual(box, { x: 120, y: 300, w: 100, h: 100 });
  assert.equal(floatingVideoPlayer(modal, kids(modal), stage, kids), hot);
  const plan = planFloatingVideoOverlays({ pc: inventory }, metaForVideoInventory(inventory));
  assert.deepEqual(plan[0].playerDesign, { x: 120, y: 300, w: 100, h: 100 }, 'planner playerDesign 必须复用同一 modal 相对坐标');

  const outFixture = videoModalFixture();
  const outWrapper = {
    id: 'out-wrap', scope: 'modal:video', role: 'grp', type: 'FRAME', status: 'determined', visible: true, designVisible: true,
    parentId: 'modal-video', ancestorIds: ['modal-video'], parentBox: { x: 350, y: 100, w: 200, h: 200 },
  };
  outFixture.extra.push(outWrapper);
  outFixture.player.parentId = 'out-wrap';
  outFixture.player.parentBox = { x: 20, y: 200, w: 100, h: 100 };
  const outNodes = [outFixture.modal, ...outFixture.all];
  const outKids = (owner) => outNodes.filter((item) => item.parentId === owner.id && item.scope === owner.scope);
  assert.equal(floatingVideoPlayer(outFixture.modal, outKids(outFixture.modal), stage, outKids), null, '嵌套越界必须拒绝');
  const cyclic = new Map([['a', ['b']], ['b', ['a']]]);
  const cycleKids = (owner) => (cyclic.get(owner.id) ?? []).map((id) => ({ id, scope: 'modal:video', parentBox: { x: 1, y: 1, w: 2, h: 2 } }));
  assert.equal(floatingVideoRelativeBox({ id: 'a', scope: 'modal:video' }, { id: 'target', scope: 'modal:video' }, cycleKids), null, '环路不得死循环');
});

test('#329 生产覆盖闭环：无执行记录/缺映射/实际输出动作不符均 D04 fail', async () => {
  const inventory = buildVideoInventory();
  const meta = metaForVideoInventory(inventory);
  const plan = planFloatingVideoOverlays({ pc: inventory }, meta);
  const target = plan[0].modalDomId + ':floating-video';
  const missingResult = judgeFloatingVideoCoverage(plan, []);
  assert.equal(missingResult.ok, false);
  assert.deepEqual(missingResult.missingResults, [target]);
  assert.equal(judgeFloatingVideoCoverage(plan, [{ check: 'D04', target, ok: true }]).ok, true);

  const missingMeta = {
    ...meta,
    nodes: meta.nodes.filter((row) => row.nodeId !== 'hot-video'),
  };
  const missingPlan = planFloatingVideoOverlays({ pc: inventory }, missingMeta);
  assert.equal(judgeFloatingVideoCoverage(missingPlan, []).ok, false);
  assert.equal(judgeFloatingVideoCoverage(missingPlan, [{ check: 'D04', target: missingPlan[0].modalDomId + ':floating-video', ok: true }]).ok, false,
    '缺映射即使有执行记录也必须 coverage fail');

  const findings = [];
  const add = (check, key, ok, detail) => findings.push({ id: check + ':' + key, check, target: key, ok, status: ok ? 'pass' : 'fail', detail });
  let setupCalls = 0;
  const neverSetup = async () => { setupCalls += 1; throw new Error('缺映射不应启动 setup'); };
  await auditFloatingVideoOverlays({
    sourceInventories: { pc: inventory }, meta: missingMeta, config: { actions: {} }, manifest: { assets: [], fonts: [] },
    setup: neverSetup, add, results: findings,
  });
  assert.equal(setupCalls, 0);
  assert.ok(findings.some((row) => row.check === 'D04' && row.target === missingPlan[0].modalDomId + ':floating-video' && row.status === 'fail'));
  assert.ok(findings.some((row) => row.check === 'D04' && row.target === 'floating-video-coverage' && row.status === 'fail'));

  const mismatchFindings = [];
  const mismatchAdd = (check, key, ok, detail) => mismatchFindings.push({ check, target: key, ok, detail });
  await auditFloatingVideoOverlays({
    sourceInventories: { pc: inventory }, meta, config: { actions: {} }, manifest: { assets: [], fonts: [] },
    setup: neverSetup, add: mismatchAdd, results: mismatchFindings,
  });
  assert.equal(setupCalls, 0, '实际输出动作不符应在启动 setup 前 D04 fail');
  assert.ok(mismatchFindings.some((row) => row.check === 'D04' && row.target === target && row.ok === false
    && String(row.detail?.reason).includes('实际输出动作不匹配')));
});

test('#329 生产 runner 视频声明必验：错键/漏键/漏表/继承键/缺 url fail，合法 null 通过', async () => {
  const inventory = buildVideoInventory();
  const built = buildPage({
    baseLanguage: 'cn', ends: ['pc'], inventories: { pc: inventory },
    manifest: { assets: [], fonts: [] }, pairing: {},
    videos: { pv: { url: SYNTHETIC_VIDEO_URL } },
  });
  const baseConfig = parseBuiltConfig(built);
  const meta = { baseLanguage: 'cn', ends: ['pc'], nodes: built.trace.nodes };
  const plan = planFloatingVideoOverlays({ pc: inventory }, meta);
  assert.equal(plan.length, 1);
  assert.equal(plan[0].playerKey, 'pv', 'planner 行必须带源 player.action.key');
  const playerId = plan[0].playerDomId;
  const closeId = plan[0].closeDomId;
  const target = plan[0].modalDomId + ':floating-video';
  assert.equal(baseConfig.actions[playerId].type, 'play-video');
  assert.equal(baseConfig.actions[playerId].key, 'pv');
  assert.equal(baseConfig.actions[closeId].type, 'close-modal');
  assert.deepEqual(baseConfig.videos, { pv: { url: SYNTHETIC_VIDEO_URL } });
  const cloneConfig = () => JSON.parse(JSON.stringify(baseConfig));
  const runWithConfig = async (config) => {
    const findings = [];
    const add = (check, targetId, ok, detail) => findings.push({ check, target: targetId, ok, status: ok ? 'pass' : 'fail', detail });
    let setupCalls = 0;
    const setup = async () => { setupCalls += 1; throw new Error('setup-reached'); };
    await auditFloatingVideoOverlays({
      sourceInventories: { pc: inventory }, meta, config, manifest: { assets: [], fonts: [] },
      setup, add, results: findings,
    });
    const row = findings.find((item) => item.check === 'D04' && item.target === target);
    assert.ok(row, '必须产出独立 D04 行');
    return { findings, row, setupCalls };
  };

  const invalidCases = [
    ['错键', 'player-key-mismatch', (cfg) => { cfg.actions[playerId].key = 'other'; }],
    ['漏键', 'player-key-missing', (cfg) => { delete cfg.actions[playerId].key; }],
    ['漏 videos 表', 'video-config-missing', (cfg) => { delete cfg.videos; }],
    ['漏表项', 'video-config-missing', (cfg) => { delete cfg.videos.pv; }],
    ['继承表项', 'video-config-missing', (cfg) => { cfg.videos = Object.create({ pv: { url: SYNTHETIC_VIDEO_URL } }); }],
    ['继承 actions 动作', 'player-action-missing', (cfg) => { cfg.actions = Object.create({ [playerId]: cfg.actions[playerId] }); }],
    ['漏 url', 'video-url-missing', (cfg) => { cfg.videos.pv = {}; }],
    ['非法协议', 'video-url-invalid', (cfg) => { cfg.videos.pv = { url: 'javascript:alert(1)' }; }],
    ['带凭据 URL', 'video-url-invalid', (cfg) => { cfg.videos.pv = { url: 'https://user:pass@media.synthetic-demo.dev/media/pv.webm' }; }],
  ];
  for (const [label, expectedMismatch, mutate] of invalidCases) {
    const config = cloneConfig();
    mutate(config);
    const { row, setupCalls } = await runWithConfig(config);
    assert.equal(setupCalls, 0, label + ' 必须在 setup 前被输出声明门禁拦截');
    assert.equal(row.ok, false, label + ' 必须 D04 fail');
    assert.equal(row.detail?.reason, '实际输出动作不匹配', label + ' 必须按输出动作不匹配失败，不得降级 pending');
    assert.equal(row.detail?.mismatch, expectedMismatch, label + ' mismatch 原因应为 ' + expectedMismatch);
  }

  // 源侧缺 key 同样必须 fail（plan 行 playerKey 为空）
  const missingSource = buildVideoInventoryWithAction({ type: 'play-video', targets: [] });
  const missingSourceBuilt = buildPage({
    baseLanguage: 'cn', ends: ['pc'], inventories: { pc: missingSource.inventory },
    manifest: { assets: [], fonts: [] }, pairing: {}, videos: { pv: { url: SYNTHETIC_VIDEO_URL } },
  });
  const missingSourceMeta = { baseLanguage: 'cn', ends: ['pc'], nodes: missingSourceBuilt.trace.nodes };
  const missingSourcePlan = planFloatingVideoOverlays({ pc: missingSource.inventory }, missingSourceMeta);
  assert.equal(missingSourcePlan.length, 1);
  assert.equal(missingSourcePlan[0].playerKey, null);
  const sourceFindings = [];
  let sourceSetupCalls = 0;
  await auditFloatingVideoOverlays({
    sourceInventories: { pc: missingSource.inventory }, meta: missingSourceMeta,
    config: parseBuiltConfig(missingSourceBuilt), manifest: { assets: [], fonts: [] },
    setup: async () => { sourceSetupCalls += 1; throw new Error('setup-reached'); },
    add: (check, targetId, ok, detail) => sourceFindings.push({ check, target: targetId, ok, detail }),
    results: sourceFindings,
  });
  const sourceRow = sourceFindings.find((item) => item.check === 'D04' && item.target === missingSourcePlan[0].modalDomId + ':floating-video');
  assert.equal(sourceSetupCalls, 0);
  assert.equal(sourceRow?.detail?.mismatch, 'source-key-missing');

  // 合法显式 null：输出声明门禁放行并进入实际实测（setup 被调用），不得误判 pending 失败
  const nullConfig = cloneConfig();
  nullConfig.videos.pv = { url: null };
  const nullRun = await runWithConfig(nullConfig);
  assert.equal(nullRun.setupCalls, 1, '合法 null 必须通过输出声明门禁进入 setup');
  assert.notEqual(nullRun.row.detail?.reason, '实际输出动作不匹配');
  assert.equal(nullRun.row.detail?.reason, 'setup-reached');
  assert.equal(nullRun.row.detail?.mismatch, undefined);
});

test('#329 无浏览器资源管理：逆序清理、拒绝包装对象、单失败继续释放并抛 AggregateError', async () => {
  const tmp1 = mkdtempSync(join(tmpdir(), 'onepage-329-cleanup-'));
  const order = [];
  const cleanup1 = createTestCleanup();
  const ctx1 = { close: async () => { order.push('ctx1'); } };
  const ctx2 = { close: async () => { order.push('ctx2'); } };
  const browser1 = { close: async () => { order.push('browser1'); } };
  const server1 = { close: async () => { order.push('server1'); } };
  cleanup1.context(ctx1);
  cleanup1.context(ctx2);
  cleanup1.browser(browser1);
  cleanup1.server(server1);
  cleanup1.dir(tmp1);
  assert.throws(() => cleanup1.browser({ browser: browser1 }), /close\(\)|包装对象/);
  assert.throws(() => cleanup1.server({ browser: browser1 }), /close\(\)|包装对象/);
  await cleanup1.close();
  assert.deepEqual(order, ['ctx2', 'ctx1', 'browser1', 'server1'], 'contexts 逆序→browser→server');
  assert.equal(existsSync(tmp1), false, '目录最后删除');

  const tmp2 = mkdtempSync(join(tmpdir(), 'onepage-329-cleanup-'));
  const order2 = [];
  const cleanup2 = createTestCleanup();
  cleanup2.context({ close: async () => { order2.push('ctx-fail'); throw new Error('ctx-close-fail'); } });
  cleanup2.browser({ close: async () => { order2.push('browser'); } });
  cleanup2.server({ close: async () => { order2.push('server'); } });
  cleanup2.dir(tmp2);
  let aggregate = null;
  try { await cleanup2.close(); } catch (error) { aggregate = error; }
  assert.ok(aggregate instanceof AggregateError, '清理失败必须抛 AggregateError');
  assert.equal(aggregate.errors.length, 1);
  assert.match(aggregate.errors[0].message, /ctx-close-fail/);
  assert.deepEqual(order2, ['ctx-fail', 'browser', 'server'], '单个 context 失败不得阻断后续释放');
  assert.equal(existsSync(tmp2), false, '后续目录仍需释放');

  const order3 = [];
  let closeCalls = 0;
  const flaky = {
    close: async () => {
      closeCalls += 1;
      order3.push('close-' + closeCalls);
      if (closeCalls === 1) throw new Error('early-close-fail');
    },
  };
  const cleanup3 = createTestCleanup();
  cleanup3.context(flaky);
  await assert.rejects(() => cleanup3.closeContext(flaky), /early-close-fail/);
  assert.equal(closeCalls, 1);
  let retryError = null;
  try { await cleanup3.close(); } catch (error) { retryError = error; }
  assert.equal(closeCalls, 2, 'closeContext 失败必须保留到最终清理重试');
  assert.ok(retryError instanceof AggregateError);
  assert.ok(retryError.errors.some((error) => /early-close-fail/.test(error.message)), '早关错误必须显式累计');
});

test('#339 隔离无浏览器：启动失败显式 D04/coverage 失败且不进入下一计划', async () => {
  const { inventory, meta, config, manifest, plans } = isolatedDualFixture();
  assert.equal(plans.length, 2);
  const { mod, serverMock, playwrightMock } = await importIsolatedAudit('startup-failure', mockServerModuleSource(), mockPlaywrightModuleSource());
  playwrightMock.state.launchFailAt = 1;
  serverMock.state.requestedEntries = [{ path: 'missing-item', status: 404, source: 'mock', detail: { keep: true } }];
  const results = [];
  const errors = [];
  const missing = [];
  const add = (check, target, ok, detail) => results.push({ check, target, ok, status: ok ? 'pass' : 'fail', detail });
  await assert.rejects(() => mod.auditIsolatedFloatingVideoOverlays({
    root: 'isolated-root', meta, config, manifest,
    sourceInventories: { pc: inventory, mobile: inventory },
    add, results, deferredOverlays: [], errors, missing,
  }), /mock-browser-launch-failed/);
  assert.equal(playwrightMock.state.launchCalls.length, 1, '首计划启动失败后不得进入第二计划');
  assert.equal(serverMock.state.created.length, 1, '不得为第二计划创建新 server');
  assert.deepEqual(serverMock.state.listenCalls.map((row) => row.id), [1]);
  assert.deepEqual(serverMock.state.closeCalls.map((row) => row.id), [1]);
  assert.equal(serverMock.state.requestedPathsCalls.length, 1);
  assert.equal(serverMock.state.requestedPathsCalls[0].afterClose, true, 'requestedPaths 必须在 close 完成后读取');
  assert.deepEqual(missing, [{ path: 'missing-item', status: 404, source: 'mock', detail: { keep: true } }], 'missing 必须保留完整条目而非投影');
  const target1 = plans[0].modalDomId + ':floating-video';
  const target2 = plans[1].modalDomId + ':floating-video';
  const row1 = results.find((row) => row.check === 'D04' && row.target === target1);
  assert.ok(row1 && row1.ok === false && /mock-browser-launch-failed/.test(String(row1.detail?.reason)));
  assert.equal(results.some((row) => row.check === 'D04' && row.target === target2), false, '后续计划不得执行或产出行');
  const coverage = results.find((row) => row.check === 'D04' && row.target === 'floating-video-coverage');
  assert.ok(coverage && coverage.ok === false, '启动失败后 coverage 必须失败');
  assert.ok(errors.some((entry) => entry.kind === 'floating-instance' && /mock-browser-launch-failed/.test(String(entry.message))));
});

test('#339 隔离无浏览器：清理异常逐项关闭 context/browser/server 并停止下一计划', async () => {
  const { inventory, meta, config, manifest, plans } = isolatedDualFixture();
  const { mod, serverMock, playwrightMock } = await importIsolatedAudit('cleanup-failure', mockServerModuleSource(), mockPlaywrightModuleSource());
  playwrightMock.state.emulateMediaFailAt = 1;
  playwrightMock.state.contextCloseFailAt = 1;
  playwrightMock.state.browserCloseFailAt = 1;
  serverMock.state.requestedEntries = [{ path: 'missing-item', status: 404, source: 'mock', detail: { keep: true } }];
  const results = [];
  const errors = [];
  const missing = [];
  const add = (check, target, ok, detail) => results.push({ check, target, ok, status: ok ? 'pass' : 'fail', detail });
  let rejection = null;
  try {
    await mod.auditIsolatedFloatingVideoOverlays({
      root: 'isolated-root', meta, config, manifest,
      sourceInventories: { pc: inventory, mobile: inventory },
      add, results, deferredOverlays: [], errors, missing,
    });
  } catch (error) {
    rejection = error;
  }
  assert.ok(rejection, '隔离清理异常必须显式抛出而不是吞掉');
  assert.match(rejection.message, /mock-context-close-failed/);
  assert.match(rejection.message, /mock-browser-close-failed/);
  assert.equal(playwrightMock.state.launchCalls.length, 1, '清理失败后不得进入第二计划');
  assert.equal(serverMock.state.created.length, 1);
  assert.equal(playwrightMock.state.contexts.length, 1);
  assert.deepEqual(playwrightMock.state.contextCloseCalls.map((row) => row.contextId), [1]);
  assert.deepEqual(playwrightMock.state.browserCloseCalls.map((row) => row.id), [1]);
  assert.deepEqual(serverMock.state.closeCalls.map((row) => row.id), [1], 'browser.close 报错后仍须关闭 server');
  assert.equal(playwrightMock.state.cdpSessions.length, 1);
  assert.equal(playwrightMock.state.cdpSessions[0].detached, true);
  assert.equal(serverMock.state.requestedPathsCalls.length, 1);
  assert.equal(serverMock.state.requestedPathsCalls[0].afterClose, true);
  assert.deepEqual(missing, [{ path: 'missing-item', status: 404, source: 'mock', detail: { keep: true } }]);
  const target1 = plans[0].modalDomId + ':floating-video';
  const target2 = plans[1].modalDomId + ':floating-video';
  const row1 = results.find((row) => row.check === 'D04' && row.target === target1);
  const isolatedRow = results.find((row) => row.check === 'D04' && row.target === target1 + ':isolated-instance');
  assert.ok(row1 && row1.ok === false);
  assert.ok(isolatedRow && isolatedRow.ok === false
    && /mock-context-close-failed/.test(String(isolatedRow.detail?.reason))
    && /mock-browser-close-failed/.test(String(isolatedRow.detail?.reason)));
  assert.equal(results.some((row) => row.check === 'D04' && row.target === target2), false);
  const coverage = results.find((row) => row.check === 'D04' && row.target === 'floating-video-coverage');
  assert.ok(coverage && coverage.ok === false);
  assert.ok(errors.some((entry) => entry.kind === 'floating-instance' && entry.phase === 'context-close'
    && /mock-context-close-failed/.test(String(entry.message))));
  assert.ok(errors.some((entry) => entry.kind === 'floating-instance' && entry.phase === 'cleanup-browser'
    && /mock-browser-close-failed/.test(String(entry.message))));
});

test('#339 隔离无浏览器：无浮层计划不创建 server/browser', async () => {
  const { meta } = isolatedDualFixture();
  const { mod, serverMock, playwrightMock } = await importIsolatedAudit('no-plan', mockServerModuleSource(), mockPlaywrightModuleSource());
  const emptyInventory = {
    nodes: [
      { id: 'sec-1', scope: 'page', role: 'sec', type: 'FRAME', status: 'determined', visible: true, designVisible: true,
        parentId: null, box: { x: 0, y: 0, w: 400, h: 800 }, parentBox: { x: 0, y: 0, w: 400, h: 800 }, pageBox: { x: 0, y: 0, w: 400, h: 800 } },
    ],
    relations: [],
    attachments: { modals: [] },
  };
  const results = [];
  const errors = [];
  const missing = [];
  const add = (check, target, ok, detail) => results.push({ check, target, ok, status: ok ? 'pass' : 'fail', detail });
  const out = await mod.auditIsolatedFloatingVideoOverlays({
    root: 'isolated-root', meta, config: null, manifest: { assets: [], fonts: [] },
    sourceInventories: { pc: emptyInventory },
    add, results, deferredOverlays: [], errors, missing,
  });
  assert.deepEqual(out.plans, []);
  assert.equal(out.coverage.ok, true);
  assert.equal(serverMock.state.created.length, 0);
  assert.equal(playwrightMock.state.launchCalls.length, 0);
  assert.equal(results.length, 0);
});

test('#339 隔离入口：合成双计划串行且各用首个 context，正例通过与不透明/双层黑原因拦截', { skip: skipWithoutPlaywright() }, async (t) => {
  const cleanup = createTestCleanup();
  t.after(() => cleanup.close());
  const { inventory, built, meta, config, manifest, plans } = isolatedDualFixture();
  assert.equal(plans.length, 2);
  assert.deepEqual(plans.map((row) => row.end), ['pc', 'mobile']);
  const { mod, records } = await importIsolatedAuditWithRealRecorder('dual-plan');
  const resetRecords = () => {
    for (const value of Object.values(records)) if (Array.isArray(value)) value.length = 0;
  };
  const run = async (dir) => {
    resetRecords();
    const results = [];
    const errors = [];
    const missing = [];
    const add = (check, target, ok, detail) => results.push({ check, target, ok, status: ok ? 'pass' : 'fail', detail });
    const out = await mod.auditIsolatedFloatingVideoOverlays({
      root: dir, meta, config, manifest,
      sourceInventories: { pc: inventory, mobile: inventory },
      add, results, deferredOverlays: [], errors, missing,
      sizes: { pc: [[1280, 2560]], mobile: [[400, 800]] },
    });
    return { out, results, errors, missing, records: JSON.parse(JSON.stringify(records)) };
  };
  const assertSerialRecords = (snapshot) => {
    const rec = snapshot.records;
    assert.equal(rec.serverCreate.length, 2);
    assert.equal(rec.browserCreate.length, 2);
    assert.equal(rec.contextCreate.length, 2);
    assert.equal(rec.contextClose.length, 2);
    assert.equal(rec.browserClose.length, 2);
    assert.equal(rec.browserDisconnect.length, 2);
    assert.equal(rec.serverClose.length, 2);
    assert.equal(rec.contextCreate[0].browserId, 1);
    assert.equal(rec.contextCreate[1].browserId, 2);
    assert.equal(rec.contextCreate.filter((row) => row.browserId === 1).length, 1, '首实例只能使用第一个 context');
    assert.equal(rec.contextCreate.filter((row) => row.browserId === 2).length, 1, '第二实例只能使用第一个 context');
    const at = (label) => rec.order.indexOf(label);
    for (const label of ['server-close-done-1', 'browser-close-done-1', 'browser-disconnect-1', 'context-close-1', 'server-requested-1']) {
      assert.ok(at(label) >= 0, '缺少清理记录：' + label);
    }
    assert.ok(at('server-close-done-1') < at('server-create-2'), '首实例 server 关闭完成后才能启动下一 server');
    assert.ok(at('browser-close-done-1') < at('browser-create-2'), '首实例 browser 关闭完成后才能启动下一 browser');
    assert.ok(at('browser-disconnect-1') < at('browser-create-2'), '首实例 disconnected 后才能启动下一 browser');
    assert.ok(at('server-close-done-1') < at('server-requested-1'), 'requestedPaths 必须在 close 完成后读取');
    assert.ok(at('server-requested-1') < at('server-create-2'), '首实例请求记录读取完成后再启动下一 server');
    assert.equal(snapshot.errors.length, 0);
  };
  const d04Rows = (results) => results.filter((row) => row.check === 'D04' && row.target !== 'floating-video-coverage');
  const target1 = plans[0].modalDomId + ':floating-video';
  const target2 = plans[1].modalDomId + ':floating-video';

  const positive = await run(cleanup.dir(await writeBuiltDir(built)));
  assertSerialRecords(positive);
  assert.deepEqual(d04Rows(positive.results).map((row) => row.target), [target1, target2], '必须按计划顺序串行产出两端结果');
  for (const row of d04Rows(positive.results)) {
    assert.equal(row.ok, true, JSON.stringify(row));
    assert.equal(row.status, 'pass');
    assert.ok(row.detail?.maxScrimDiff <= 2, '遮罩误差应<=2：' + row.detail?.maxScrimDiff);
    assert.ok(row.detail?.maxRestoreDiff <= 2, '恢复误差应<=2：' + row.detail?.maxRestoreDiff);
    assert.deepEqual(row.detail?.styleIssues, []);
  }
  const positiveCoverage = positive.results.find((row) => row.check === 'D04' && row.target === 'floating-video-coverage');
  assert.ok(positiveCoverage && positiveCoverage.ok === true, JSON.stringify(positiveCoverage));

  for (const [label, css, reason] of [
    ['不透明', '.overlay:popover-open,.overlay{background:#ffffff !important}', /遮罩像素不符/],
    ['双层黑', '.overlay:popover-open,.overlay{background:rgba(0,0,0,.6) !important;box-shadow:inset 0 0 0 100vmax rgba(0,0,0,.6)}', /遮罩像素不符/],
  ]) {
    const snapshot = await run(cleanup.dir(await writeBuiltDir(built, css)));
    assertSerialRecords(snapshot);
    const rows = d04Rows(snapshot.results);
    assert.deepEqual(rows.map((row) => row.target), [target1, target2]);
    for (const row of rows) {
      assert.equal(row.ok, false, label + '必须 D04 fail');
      assert.equal(row.status, 'fail');
      assert.ok(reason.test(String(row.detail?.reason)), label + '失败原因应为遮罩像素不符，实际：' + row.detail?.reason);
    }
  }
});

// ── #329 正式配置：play-video key/videos 落盘与安全边界 ────────────────────

test('#329 buildPage 仅保留被引用且有合法自有视频声明的 play-video key 与最小 {url}', () => {
  const build = (action, videos) => {
    const { inventory } = buildVideoInventoryWithAction(action);
    const built = buildPage({
      baseLanguage: 'cn', ends: ['pc'], inventories: { pc: inventory },
      manifest: { assets: [], fonts: [] }, pairing: {},
      ...(videos === undefined ? {} : { videos }),
    });
    const config = parseBuiltConfig(built);
    const hotRow = built.trace.nodes.find((row) => row.nodeId === 'hot-video');
    assert.ok(hotRow);
    return { config, action: config.actions[hotRow.domId], videos: config.videos };
  };

  const valid = build({ type: 'play-video', key: 'pv', targets: [] }, {
    pv: { url: SYNTHETIC_VIDEO_URL, extra: 'drop-me', title: 'drop-me-too' },
    unused: { url: 'https://media.synthetic-demo.dev/media/unused.webm' },
  });
  assert.equal(valid.action.key, 'pv');
  assert.deepEqual(valid.videos, { pv: { url: SYNTHETIC_VIDEO_URL } });
  assert.equal(Object.hasOwn(valid.videos, 'unused'), false, '未引用视频不得进入生成配置');

  const nullUrl = build({ type: 'play-video', key: 'pv', targets: [] }, { pv: { url: null } });
  assert.equal(nullUrl.action.key, 'pv');
  assert.deepEqual(nullUrl.videos, { pv: { url: null } }, '显式 null 缺值声明保留');

  for (const [label, action, videos] of [
    ['缺 key', { type: 'play-video', targets: [] }, { pv: { url: SYNTHETIC_VIDEO_URL } }],
    ['空 key', { type: 'play-video', key: '', targets: [] }, { '': { url: SYNTHETIC_VIDEO_URL } }],
    ['空白 key', { type: 'play-video', key: '   ', targets: [] }, { '   ': { url: SYNTHETIC_VIDEO_URL } }],
    ['非字符串 key', { type: 'play-video', key: 42, targets: [] }, { 42: { url: SYNTHETIC_VIDEO_URL } }],
    ['错键不回落', { type: 'play-video', key: 'pv', targets: [] }, { other: { url: SYNTHETIC_VIDEO_URL } }],
    ['继承键不认', { type: 'play-video', key: 'pv', targets: [] }, Object.create({ pv: { url: SYNTHETIC_VIDEO_URL } })],
    ['缺 url', { type: 'play-video', key: 'pv', targets: [] }, { pv: { title: 'x' } }],
    ['非对象声明', { type: 'play-video', key: 'pv', targets: [] }, { pv: SYNTHETIC_VIDEO_URL }],
    ['数组声明', { type: 'play-video', key: 'pv', targets: [] }, { pv: [{ url: SYNTHETIC_VIDEO_URL }] }],
    ['javascript 协议', { type: 'play-video', key: 'pv', targets: [] }, { pv: { url: 'javascript:alert(1)' } }],
    ['ftp 协议', { type: 'play-video', key: 'pv', targets: [] }, { pv: { url: 'ftp://media.synthetic-demo.dev/pv.webm' } }],
    ['带凭据 URL', { type: 'play-video', key: 'pv', targets: [] }, { pv: { url: 'https://user:pass@media.synthetic-demo.dev/media/pv.webm' } }],
    ['空 URL 字符串', { type: 'play-video', key: 'pv', targets: [] }, { pv: { url: '   ' } }],
  ]) {
    const result = build(action, videos);
    assert.equal(Object.hasOwn(result.action, 'key'), false, label + ' 不得保留 action.key');
    assert.equal(result.videos, undefined, label + ' 不得输出 config.videos');
  }

  // 安全自有属性：__proto__ 作为自有键时按自有声明保留，且不污染任何原型
  const protoVideos = JSON.parse('{"__proto__":{"url":"https://media.synthetic-demo.dev/media/proto.webm","extra":1}}');
  const polluted = build({ type: 'play-video', key: '__proto__', targets: [] }, protoVideos);
  assert.equal(polluted.action.key, '__proto__');
  assert.equal(Object.hasOwn(polluted.videos, '__proto__'), true);
  assert.equal(Object.getPrototypeOf(polluted.videos), Object.prototype);
  assert.deepEqual(Object.keys(polluted.videos), ['__proto__']);
  assert.deepEqual(polluted.videos.__proto__, { url: 'https://media.synthetic-demo.dev/media/proto.webm' });
  assert.equal(({}).url, undefined, '不得发生原型污染');
});

test('#329 非 play-video 动作与链接逻辑不受视频配置逻辑影响', () => {
  const inventory = buildVideoInventory();
  const modal = inventory.attachments.modals[0];
  const hot = modal.nodes.find((node) => node.id === 'hot-video');
  hot.action = { type: 'copy-text', value: 'copied' };
  const built = buildPage({
    baseLanguage: 'cn', ends: ['pc'], inventories: { pc: inventory },
    manifest: { assets: [], fonts: [] }, pairing: {},
    videos: { pv: { url: SYNTHETIC_VIDEO_URL } },
  });
  const config = parseBuiltConfig(built);
  const hotRow = built.trace.nodes.find((row) => row.nodeId === 'hot-video');
  assert.equal(config.actions[hotRow.domId].type, 'copy-text');
  assert.equal(Object.hasOwn(config.actions[hotRow.domId], 'key'), false);
  assert.equal(config.videos, undefined);
});

function syntheticHotNode(id, name, bounds, rgb) {
  return {
    id, name, type: 'RECTANGLE', absoluteBoundingBox: bounds, children: [],
    fills: [{ type: 'SOLID', color: { r: rgb[0] / 255, g: rgb[1] / 255, b: rgb[2] / 255, a: 1 }, opacity: 1, visible: true }],
  };
}

function syntheticDocument(nodes) {
  const b = (x, y, width, height) => ({ x, y, width, height });
  return {
    id: '1:2', name: 'Issue 329 Synthetic', type: 'CANVAS',
    children: [{
      id: '10:1', name: 'cn_pc', type: 'FRAME', absoluteBoundingBox: b(0, 0, 400, 800), children: [{
        id: '10:2', name: 'sec/1-首页', type: 'FRAME', absoluteBoundingBox: b(0, 0, 400, 800), children: nodes,
      }],
    }],
  };
}

async function runSyntheticC2(t, { nodes, config }, cleanup = null) {
  const root = mkdtempSync(join(tmpdir(), 'onepage-329-c2-'));
  if (cleanup) cleanup.dir(root);
  else t.after(() => rmSync(root, { recursive: true, force: true }));
  const producer = join(root, 'producer');
  const nodeId = '1:2';
  const fileKey = 'ISSUE329SYN';
  const version = '32901';
  const tokenValue = 'issue329-fixture-token';
  const document = syntheticDocument(nodes);
  const compiled = compileOnePage(document, { config });
  assert.equal(compiled.ok, true, JSON.stringify(compiled.issues?.slice(0, 3)));
  const snapshot = { version, nodes: { [nodeId]: { document } } };
  const response = (body) => new Response(JSON.stringify(body));
  const scope = {
    url: `https://www.figma.com/design/${fileKey}/name?node-id=1-2`,
    languages: 'cn', baseLanguage: 'cn', platform: 'pc',
    runRoot: producer, tokenValue, fetchImpl: async () => response(snapshot),
  };
  const draft = await runAScope(scope);
  assert.equal(draft.ok, true, JSON.stringify(draft));
  const { runDir } = draft;
  const confirmed = await runAScope({ ...scope, runDir, shownFp: draft.fingerprintPrefix, confirmQuote: '确认', confirmSource: 'test' });
  assert.equal(confirmed.ok, true, JSON.stringify(confirmed));
  const extract = await runBExtract({ ...scope, runDir });
  assert.equal(extract.ok, true, JSON.stringify(extract));
  const configPath = projectConfigPath(producer, fileKey, nodeId);
  writeProjectConfigAtomic(configPath, config);
  const b2 = await runBSupplement({ ...scope, runDir, fontDiscovery: { directories: [] } });
  assert.equal(b2.ok && b2.result === 'pass', true, JSON.stringify(b2));
  const b3 = runBHandoff({ runDir, b2Version: JSON.parse(readFileSync(b2.supplementPath, 'utf8')).version });
  assert.equal(b3.ok, true, JSON.stringify(b3));
  const isolated = join(root, 'b3');
  cpSync(b3.pack, isolated, { recursive: true });
  rmSync(producer, { recursive: true });
  const fetchImpl = async (address, init) => {
    const url = new URL(address);
    assert.equal(url.pathname.endsWith('/nodes'), true, '无外部图片请求');
    assert.equal(init.headers['X-Figma-Token'], tokenValue);
    return response(snapshot);
  };
  const c1 = await runCAssets({
    pack: isolated, runDir: join(root, 'runs', 'c1'), expectVersion: b3.version, scopeVersion: b3.scopeVersion,
    consumerContract: HANDOFF_CONSUMER, tokenValue, fetchImpl,
  });
  assert.equal(c1.ok, true, JSON.stringify(c1));
  const c2 = runCGenerate({
    pack: isolated, expectVersion: b3.version, scopeVersion: c1.scopeVersion,
    consumerContract: HANDOFF_CONSUMER, runDir: join(root, 'runs', 'c2'),
    assetsPack: c1.pack, assetsVersion: c1.version, assetsSha256: c1.manifestSha256,
    tokenValue, fetchImpl,
  });
  assert.equal(c2.ok, true, JSON.stringify(c2));
  const generatedConfig = parseConfigSource(readFileSync(join(c2.pack, 'page', 'js', 'config.js'), 'utf8'));
  const b3Config = JSON.parse(readFileSync(join(isolated, 'production', 'config.json'), 'utf8'));
  return { root, isolated, b3, c1, c2, document, config, generatedConfig, b3Config };
}

test('#329 合法合成 B3→C1→C2 runCGenerate：多键 play-video 投影且不泄漏未引用键/额外字段', async (t) => {
  const secondUrl = 'https://media.synthetic-demo.dev/media/pv2.webm';
  const unusedUrl = 'https://media.synthetic-demo.dev/media/unused.webm';
  const nodes = [
    syntheticHotNode('10:3', 'hot/视频播放区域一', { x: 20, y: 300, width: 360, height: 100 }, [51, 153, 77]),
    syntheticHotNode('10:4', 'hot/视频播放区域二', { x: 20, y: 420, width: 360, height: 100 }, [51, 153, 77]),
  ];
  const config = {
    bindings: {
      'node:10:3': { action: { type: 'play-video', key: 'pv' } },
      'node:10:4': { action: { type: 'play-video', key: 'pv2' } },
    },
    videos: {
      pv: { url: SYNTHETIC_VIDEO_URL, extra: 'drop-me-1' },
      pv2: { url: secondUrl, title: 'drop-me-2' },
      unused: { url: unusedUrl, extra: 'drop-me-3' },
    },
  };
  const { isolated, c2, generatedConfig, b3Config } = await runSyntheticC2(t, { nodes, config });
  const plays = Object.entries(generatedConfig.actions).filter(([, action]) => action.type === 'play-video');
  assert.equal(plays.length, 2);
  assert.deepEqual(plays.map(([, action]) => action.key).sort(), ['pv', 'pv2']);
  assert.deepEqual(generatedConfig.videos, {
    pv: { url: SYNTHETIC_VIDEO_URL },
    pv2: { url: secondUrl },
  }, '仅输出实际渲染 play-video 引用的键和最小 {url} 投影');
  const pageConfigSource = readFileSync(join(c2.pack, 'page', 'js', 'config.js'), 'utf8');
  assert.doesNotMatch(pageConfigSource, /drop-me|unused|media\/unused/);
  assert.deepEqual(b3Config.videos, config.videos, 'B3 原配置保留全部声明；投影只发生在生成页配置');
  const b3Inventory = JSON.parse(readFileSync(join(isolated, 'production', 'inventory-pc.json'), 'utf8')).inventory;
  assert.ok(b3Inventory);
});

test('#329 上游 compile 拒绝缺 videos/错键/非法协议；合法 null 经 runCGenerate 保留缺值占位', async (t) => {
  const node = syntheticHotNode('10:3', 'hot/视频播放区域', { x: 20, y: 300, width: 360, height: 200 }, [51, 153, 77]);
  const document = syntheticDocument([node]);
  const baseBinding = { 'node:10:3': { action: { type: 'play-video', key: 'pv' } } };
  for (const [label, config, code] of [
    ['缺 videos', { bindings: baseBinding }, 'VIDEO_CONFIG'],
    ['错键', { bindings: baseBinding, videos: { other: { url: SYNTHETIC_VIDEO_URL } } }, 'VIDEO_CONFIG'],
    ['非法协议', { bindings: baseBinding, videos: { pv: { url: 'javascript:alert(1)' } } }, 'VIDEO_URL'],
    ['缺 key', { bindings: { 'node:10:3': { action: { type: 'play-video' } } }, videos: { pv: { url: SYNTHETIC_VIDEO_URL } } }, 'ACTION_VALUE'],
  ]) {
    const compiled = compileOnePage(document, { config });
    assert.equal(compiled.ok, false, label + ' 必须由上游 compile 拒绝');
    assert.ok(compiled.issues.some((issue) => issue.code === code), label + ' 期望 ' + code + '，实际 ' + JSON.stringify(compiled.issues));
  }
  const nullConfig = {
    bindings: baseBinding,
    videos: { pv: { url: null, extra: 'drop-me' }, unused: { url: SYNTHETIC_VIDEO_URL } },
  };
  const { generatedConfig, c2 } = await runSyntheticC2(t, { nodes: [node], config: nullConfig });
  const play = Object.entries(generatedConfig.actions).find(([, action]) => action.type === 'play-video');
  assert.ok(play);
  assert.equal(play[1].key, 'pv');
  assert.deepEqual(generatedConfig.videos, { pv: { url: null } });
  assert.doesNotMatch(readFileSync(join(c2.pack, 'page', 'js', 'config.js'), 'utf8'), /drop-me|unused/);
});

// ── #329 浏览器端到端与篡改判定 ────────────────────────────────────────────

test('#329 buildPage + 独立 D04：悬浮视频弹窗保留页面透视/热区实色/关闭恢复，不透明或双层黑必败', { skip: skipWithoutPlaywright() }, async (t) => {
  const cleanup = createTestCleanup();
  t.after(() => cleanup.close());
  const inventory = buildVideoInventory();
  const built = buildPage({
    baseLanguage: 'cn', ends: ['pc'], inventories: { pc: inventory },
    manifest: { assets: [], fonts: [] }, pairing: {},
    videos: { pv: { url: SYNTHETIC_VIDEO_URL, title: 'ignored' }, unused: { url: 'https://media.synthetic-demo.dev/media/unused.webm' } },
  });
  const modalTrace = built.trace.nodes.find((row) => row.nodeId === 'modal-video');
  assert.ok(modalTrace);
  assert.equal(Boolean(modalTrace.fullscreen), false, '悬浮视频弹窗 trace.fullscreen 必须 falsy');

  const meta = { baseLanguage: 'cn', ends: ['pc'], nodes: built.trace.nodes };
  const sourceInventories = { pc: inventory };
  const builtConfig = parseBuiltConfig(built);
  const manifest = { assets: [], fonts: [] };
  const plan = planFloatingVideoOverlays(sourceInventories, meta);
  assert.equal(plan.length, 1);
  assert.deepEqual(plan[0].missing, []);
  assert.ok(plan[0].modalDomId && plan[0].playerDomId && plan[0].closeDomId && plan[0].openerDomId);
  assert.equal(plan[0].playerKey, 'pv');
  assert.equal(builtConfig.actions[plan[0].playerDomId].key, 'pv');
  assert.deepEqual(builtConfig.videos, { pv: { url: SYNTHETIC_VIDEO_URL } });
  // 不应用 trace.fullscreen（或 DOM fullscreen）决定必查清单
  const forcedMeta = { ...meta, nodes: meta.nodes.map((row) => row.nodeId === 'modal-video' ? { ...row, fullscreen: true } : row) };
  assert.equal(planFloatingVideoOverlays(sourceInventories, forcedMeta).length, 1);

  const dir = cleanup.dir(await writeBuiltDir(built));
  const server = cleanup.server(createSafeStaticServer(dir));
  const origin = await server.listen();
  const { browser: launchedBrowser } = await launchChromium(null, { args: ['--disable-gpu'] });
  const browser = cleanup.browser(launchedBrowser);
  const PNG = loadPng();
  const localVideo = await createLocalPlayableVideo(browser);
  assert.ok(localVideo.size > 0, '本地合成视频必须有字节');
  const routeMedia = async (context) => context.route('https://media.synthetic-demo.dev/**', (route) => {
    if (route.request().url() === SYNTHETIC_VIDEO_URL) {
      return route.fulfill({ status: 200, contentType: localVideo.mime, body: localVideo.bytes });
    }
    return route.abort();
  });
  const openManualPage = async (targetOrigin) => {
    const context = cleanup.context(await browser.newContext({ viewport: { width: 400, height: 800 }, deviceScaleFactor: 1, reducedMotion: 'reduce' }));
    const page = await context.newPage();
    await routeMedia(context);
    await page.goto(targetOrigin + '/cn.html?qa=1', { waitUntil: 'load' });
    return { context, page };
  };
  const runAudit = async ({ extraCss = '', extraScript = '', initScript = '' } = {}) => {
    const targetDir = extraCss || extraScript ? cleanup.dir(await writeBuiltDir(built, extraCss, extraScript)) : dir;
    const targetServer = extraCss || extraScript ? cleanup.server(createSafeStaticServer(targetDir)) : server;
    const targetOrigin = extraCss || extraScript ? await targetServer.listen() : origin;
    const findings = [];
    const add = (check, target, ok, detail) => findings.push({ id: check + ':' + target, check, target, ok, status: ok ? 'pass' : 'fail', detail });
    const setup = async (viewport, options = {}) => {
      const context = cleanup.context(await browser.newContext({ viewport, deviceScaleFactor: 1, ...options }));
      if (initScript) await context.addInitScript(initScript);
      const page = await context.newPage();
      await routeMedia(context);
      await page.goto(targetOrigin + '/cn.html?qa=1', { waitUntil: 'load' });
      return { page, context };
    };
    await auditFloatingVideoOverlays({
      sourceInventories, meta, config: builtConfig, manifest, setup, add, results: findings,
      sizes: { pc: [[400, 800]] },
    });
    const target = plan[0].modalDomId + ':floating-video';
    const row = findings.find((item) => item.check === 'D04' && item.target === target);
    const coverage = findings.find((item) => item.check === 'D04' && item.target === 'floating-video-coverage');
    return { row, coverage, findings, fact: row?.detail ?? null };
  };

  // 正常页：生产清单执行 + coverage 通过，遮罩/纯色内部/关闭区恢复误差在阈值内
  {
    const { row, coverage, fact } = await runAudit();
    assert.ok(row && row.ok === true, JSON.stringify(row));
    assert.ok(coverage && coverage.ok === true, JSON.stringify(coverage));
    assert.equal(fact.ok, true);
    assert.ok(fact.sampleCount >= 2, '至少两个有效有亮度分离样本');
    assert.ok(fact.maxScrimDiff <= 2, '外部遮罩每通道误差<=2：' + fact.maxScrimDiff);
    assert.ok(fact.maxRestoreDiff <= 2, '关闭恢复误差<=2：' + fact.maxRestoreDiff);
    assert.equal(fact.close.hidden, true);
    assert.equal(fact.close.locked, false);
    assert.deepEqual(fact.styleIssues, []);
    assert.ok(fact.solidProof && fact.solidProof.pass === true && fact.solidProof.count >= 2, '纯色 hot 内部多点必须匹配：' + JSON.stringify(fact.solidProof));
    assert.ok(fact.restore.playerCount >= 1 && fact.restore.closeCount >= 1 && fact.restore.externalCount >= 2);
    // 手工复验：真实打开、外部遮罩=底图*0.4、播放器内部实色、点击关闭恢复
    const { context, page } = await openManualPage(origin);
    const basePng = PNG.sync.read(await page.screenshot({ scale: 'css' }));
    await page.locator('#' + plan[0].openerDomId).click();
    const modal = page.locator('#' + plan[0].modalDomId);
    await modal.waitFor({ state: 'visible', timeout: 3000 });
    const modalStyle = await modal.evaluate((node) => ({
      cls: node.className,
      bg: getComputedStyle(node).backgroundColor,
    }));
    assert.equal(modalStyle.cls.includes('overlay-fullscreen'), false);
    assert.equal(modalStyle.bg.replace(/\s/g, ''), 'rgba(0,0,0,0.6)');
    await page.waitForTimeout(80);
    const openPng = PNG.sync.read(await page.screenshot({ scale: 'css' }));
    const exterior = pixelAt(openPng, 10, 60);
    const baseExterior = pixelAt(basePng, 10, 60);
    for (let channel = 0; channel < 3; channel += 1) {
      const expected = Math.round(baseExterior[channel] * 0.4);
      assert.ok(Math.abs(exterior[channel] - expected) <= 2, `外部遮罩通道 ${channel} 应≈${expected}，实测 ${exterior[channel]}`);
    }
    const interior = pixelAt(openPng, 200, 400);
    assert.ok(Math.abs(interior[0] - 51) <= 1 && Math.abs(interior[1] - 153) <= 1 && Math.abs(interior[2] - 77) <= 1,
      '播放器内部保留热区实色，实测 ' + JSON.stringify(interior));
    // 有地址用例：点击热区插入本地可播放媒体，验证真实播放与播放器区不被遮罩盖暗
    await page.locator('#' + plan[0].playerDomId).click();
    await page.waitForFunction((id) => {
      const hot = document.getElementById(id);
      const media = hot?.querySelector(':scope > [data-video-inline] video');
      return Boolean(media && media.readyState >= 2 && media.currentTime > 0);
    }, plan[0].playerDomId, { timeout: 5000 });
    const playbackBefore = await page.evaluate((id) => {
      const hot = document.getElementById(id);
      const media = hot.querySelector(':scope > [data-video-inline] video');
      const box = media.getBoundingClientRect();
      return { time: media.currentTime, paused: media.paused, controls: media.controls, playsInline: media.playsInline,
        src: media.currentSrc, box: { x: box.x, y: box.y, width: box.width, height: box.height } };
    }, plan[0].playerDomId);
    await page.waitForTimeout(450);
    const playbackAfter = await page.evaluate((id) => {
      const media = document.getElementById(id)?.querySelector(':scope > [data-video-inline] video');
      return { time: media?.currentTime ?? 0, paused: media?.paused ?? true };
    }, plan[0].playerDomId);
    assert.ok(playbackAfter.time > playbackBefore.time + 0.1, `视频 currentTime 必须真实前进：${playbackBefore.time} -> ${playbackAfter.time}`);
    assert.equal(playbackBefore.controls, true);
    assert.equal(playbackBefore.playsInline, true);
    assert.equal(playbackBefore.src, SYNTHETIC_VIDEO_URL);
    assert.ok(playbackBefore.box.width > 0 && playbackBefore.box.height > 0);
    const playingPng = PNG.sync.read(await page.screenshot({ scale: 'css' }));
    const videoCenter = pixelAt(playingPng, Math.round(playbackBefore.box.x + playbackBefore.box.width / 2), Math.round(playbackBefore.box.y + playbackBefore.box.height / 2));
    assert.ok(Math.max(videoCenter[0], videoCenter[1], videoCenter[2]) >= 180,
      '播放器区颜色不得被遮罩盖暗，实测 ' + JSON.stringify(videoCenter));
    const playingExterior = pixelAt(playingPng, 10, 60);
    for (let channel = 0; channel < 3; channel += 1) {
      const expected = Math.round(baseExterior[channel] * 0.4);
      assert.ok(Math.abs(playingExterior[channel] - expected) <= 2, '视频播放时外部遮罩仍应为底图*0.4');
    }
    await page.locator('#' + plan[0].closeDomId).click();
    await page.waitForFunction((id) => document.getElementById(id)?.hidden === true, plan[0].modalDomId, { timeout: 2000 });
    assert.equal(await modal.isVisible(), false);
    const closedPng = PNG.sync.read(await page.screenshot({ scale: 'css' }));
    const restored = pixelAt(closedPng, 10, 60);
    for (let channel = 0; channel < 3; channel += 1) {
      assert.ok(Math.abs(restored[channel] - baseExterior[channel]) <= 2, '关闭后底页恢复误差<=2');
    }
    await cleanup.closeContext(context);
  }

  // 负例：不透明/双层黑/opacity/brightness(0)/关闭残留/锁残留 均须独立 D04 fail
  const closeSelector = '#' + plan[0].closeDomId;
  const lockResidualInit = "(() => { const original = DOMTokenList.prototype.remove; DOMTokenList.prototype.remove = function (...args) { if (String(this.value || '').includes('is-locked') || (this.contains && this.contains('is-locked'))) args = args.filter((item) => item !== 'is-locked'); return original.apply(this, args); }; })();";
  const negatives = [
    { label: '不透明', options: { extraCss: '.overlay:popover-open,.overlay{background:#ffffff !important}' }, reason: /遮罩像素不符/ },
    { label: '双层黑', options: { extraCss: '.overlay:popover-open,.overlay{background:rgba(0,0,0,.6) !important;box-shadow:inset 0 0 0 100vmax rgba(0,0,0,.6)}' }, reason: /遮罩像素不符/ },
    { label: 'opacity 篡改', options: { extraCss: '.overlay:popover-open,.overlay{opacity:.5 !important}' }, reason: /播放器或祖先存在意外 filter\/opacity\/visibility/ },
    { label: 'brightness(0)', options: { extraCss: '.overlay-layout{filter:brightness(0) !important}' }, reason: /播放器或祖先存在意外 filter\/opacity\/visibility/ },
    { label: '关闭残留', options: { extraScript: "document.addEventListener('click', (event) => { if (event.target.closest && event.target.closest(" + JSON.stringify(closeSelector) + ")) { event.preventDefault(); event.stopImmediatePropagation(); } }, true);" }, reason: /关闭后弹层未 hidden/ },
    { label: '锁残留', options: { initScript: lockResidualInit }, reason: /关闭后页面仍锁定/ },
  ];
  for (const entry of negatives) {
    const { row, coverage, fact } = await runAudit(entry.options);
    assert.equal(row?.ok, false, entry.label + '必须使独立 D04 fail');
    assert.equal(row?.status, 'fail');
    assert.equal(fact.ok, false);
    assert.equal(fact.geometry?.inViewport, true, entry.label + ' 失败不得因越界假绿');
    assert.equal(fact.geometry?.matched, true, entry.label + ' 失败不得因几何不匹配假绿');
    assert.ok(entry.reason.test(String(fact.reason)), entry.label + ' 失败原因：' + fact.reason);
    assert.ok(Array.isArray(fact.styleIssues), entry.label + ' styleIssues 必须是数组');
    assert.ok((fact.styleIssues ?? []).every((issue) => issue && typeof issue.element === 'string'
      && ['filter', 'opacity', 'visibility'].includes(issue.property) && typeof issue.value === 'string'),
      entry.label + ' styleIssues 结构必须含 element/property/value：' + JSON.stringify(fact.styleIssues));
    if (entry.label === 'opacity 篡改') {
      const opacityIssue = (fact.styleIssues ?? []).find((issue) => issue.property === 'opacity');
      assert.ok(opacityIssue, 'opacity 必须命中样式检查：' + JSON.stringify(fact.styleIssues));
      assert.equal(opacityIssue.value, '0.5', 'opacity 样式实测值应为 0.5');
    }
    if (entry.label === 'brightness(0)') {
      const filterIssue = (fact.styleIssues ?? []).find((issue) => issue.property === 'filter');
      assert.ok(filterIssue, 'brightness(0) 必须命中 filter 样式检查：' + JSON.stringify(fact.styleIssues));
      assert.match(filterIssue.value, /brightness\(0\)/, 'filter 样式实测值应包含 brightness(0)');
    }
    if (entry.label === '关闭残留' || entry.label === '锁残留') assert.equal(coverage?.ok, true, entry.label + ' 已有执行记录，coverage 仍应闭环');
  }
});

test('#329 实际 deferred 记录不豁免独立悬浮视频 D04：opacity 篡改仍 fail', { skip: skipWithoutPlaywright() }, async (t) => {
  const cleanup = createTestCleanup();
  t.after(() => cleanup.close());
  const inventory = buildVideoInventory();
  const built = buildPage({
    baseLanguage: 'cn', ends: ['pc'], inventories: { pc: inventory },
    manifest: { assets: [], fonts: [] }, pairing: {},
    videos: { pv: { url: SYNTHETIC_VIDEO_URL } },
  });
  const meta = { baseLanguage: 'cn', ends: ['pc'], nodes: built.trace.nodes };
  const plan = planFloatingVideoOverlays({ pc: inventory }, meta);
  assert.equal(plan.length, 1);
  const dir = cleanup.dir(await writeBuiltDir(built));
  const server = cleanup.server(createSafeStaticServer(dir));
  const origin = await server.listen();
  const { browser: launchedBrowser } = await launchChromium();
  const browser = cleanup.browser(launchedBrowser);
  const PNG = loadPng();
  // 构造真实 deferred 记录：外语分流弹窗经 auditOverlayReference 实际开层并产出 deferred 义务
  const normalContext = cleanup.context(await browser.newContext({ viewport: { width: 400, height: 800 }, deviceScaleFactor: 1, reducedMotion: 'reduce' }));
  const normalPage = await normalContext.newPage();
  await normalPage.goto(origin + '/cn.html?qa=1', { waitUntil: 'load' });
  const referencePng = new PNG({ width: 400, height: 800 });
  for (let index = 0; index < referencePng.data.length; index += 4) referencePng.data[index + 3] = 255;
  const reference = PNG.sync.write(referencePng);
  const overlayRef = {
    overlayId: plan[0].modalDomId, end: 'pc', nodeId: 'modal-video',
    languages: ['en'], verifyIn: 'foreign-target', viewport: { width: 400, height: 800 },
    frameWidth: 400, frameHeight: 800, reference, sha256: byteDigest(reference), path: 'refs/deferred-video.png',
  };
  const deferredResults = [];
  const deferredOverlays = [];
  const deferredAdd = (check, target, ok, detail) => deferredResults.push({ check, target, ok, detail });
  await auditOverlayReference({
    page: normalPage, context: normalContext, overlayRef,
    hostScreen: meta.nodes.find((row) => row.end === 'pc' && row.role === 'sec'),
    meta, chromium: browser.version(), capture: async () => { throw new Error('deferred 不得走像素 capture'); },
    add: deferredAdd, screenshots: [], results: deferredResults, deferredOverlays,
  });
  assert.equal(deferredOverlays.length, 1, '必须产出真实 deferred 记录');
  assert.ok(deferredResults.some((row) => row.check === 'D04' && row.target === plan[0].modalDomId + ':overlay:deferred' && row.ok === true));
  await cleanup.closeContext(normalContext);

  // opacity 篡改页：即使已有 deferred 记录，独立悬浮视频 D04 仍执行并 fail
  const tamperedDir = cleanup.dir(await writeBuiltDir(built, '.overlay:popover-open,.overlay{opacity:.5 !important}'));
  const tamperedServer = cleanup.server(createSafeStaticServer(tamperedDir));
  const tamperedOrigin = await tamperedServer.listen();
  const findings = [];
  const add = (check, target, ok, detail) => findings.push({ check, target, ok, detail, status: ok ? 'pass' : 'fail' });
  const setup = async (viewport, options = {}) => {
    const context = cleanup.context(await browser.newContext({ viewport, deviceScaleFactor: 1, ...options }));
    const page = await context.newPage();
    await page.goto(tamperedOrigin + '/cn.html?qa=1', { waitUntil: 'load' });
    return { page, context };
  };
  const syntheticSizes = { pc: [[400, 800]] };
  // 先证明同一 400x800 有效视口下，无篡改页 + 真实 deferred 记录独立 D04 pass
  const cleanFindings = [];
  const cleanAdd = (check, target, ok, detail) => cleanFindings.push({ check, target, ok, detail, status: ok ? 'pass' : 'fail' });
  const cleanSetup = async (viewport, options = {}) => {
    const context = cleanup.context(await browser.newContext({ viewport, deviceScaleFactor: 1, ...options }));
    const page = await context.newPage();
    await page.goto(origin + '/cn.html?qa=1', { waitUntil: 'load' });
    return { page, context };
  };
  await auditFloatingVideoOverlays({
    sourceInventories: { pc: inventory }, meta, config: parseBuiltConfig(built), manifest: { assets: [], fonts: [] },
    setup: cleanSetup, add: cleanAdd, results: cleanFindings, deferredOverlays, sizes: syntheticSizes,
  });
  const cleanRow = cleanFindings.find((item) => item.check === 'D04' && item.target === plan[0].modalDomId + ':floating-video');
  assert.ok(cleanRow && cleanRow.ok === true, '无篡改页独立 D04 必须先 pass：' + JSON.stringify(cleanRow));
  const cleanCoverage = cleanFindings.find((item) => item.check === 'D04' && item.target === 'floating-video-coverage');
  assert.ok(cleanCoverage && cleanCoverage.ok === true, '无篡改页 coverage 必须 pass：' + JSON.stringify(cleanCoverage));

  await auditFloatingVideoOverlays({
    sourceInventories: { pc: inventory }, meta, config: parseBuiltConfig(built), manifest: { assets: [], fonts: [] },
    setup, add, results: findings, deferredOverlays, sizes: syntheticSizes,
  });
  const row = findings.find((item) => item.check === 'D04' && item.target === plan[0].modalDomId + ':floating-video');
  assert.ok(row && row.ok === false, 'deferred 记录存在时 opacity 篡改仍须独立 D04 fail：' + JSON.stringify(row));
  assert.equal(row.detail?.geometry?.inViewport, true, '失败不得因玩家区越界假绿');
  assert.equal(row.detail?.geometry?.matched, true, '失败不得因几何不匹配假绿');
  assert.ok((row.detail?.styleIssues ?? []).some((issue) => /opacity/.test(issue.property)), 'opacity 篡改必须命中样式检查：' + JSON.stringify(row.detail?.styleIssues));
  assert.ok(/样式|遮罩|纯色/.test(String(row.detail?.reason)), '失败原因应来自 opacity/样式而非越界：' + row.detail?.reason);
  const coverage = findings.find((item) => item.check === 'D04' && item.target === 'floating-video-coverage');
  assert.ok(coverage && coverage.ok === true, '有执行记录后 coverage 闭环：' + JSON.stringify(coverage));
});

test('#329 导航弹窗真实浏览器反例：close+竖排两 go-section 实底保持全屏 #0a0b10 并可开关', { skip: skipWithoutPlaywright() }, async (t) => {
  const cleanup = createTestCleanup();
  t.after(() => cleanup.close());
  const det = { status: 'determined', visible: true, designVisible: true };
  const box = (x, y, w, h) => ({ x, y, w, h });
  const fullFill = solid(0x0a, 0x0b, 0x10);
  const navInventory = {
    nodes: [
      { ...det, id: 'sec-1', scope: 'page', role: 'sec', name: 'sec/1', type: 'FRAME', parentId: null, ancestorIds: [],
        box: stage, parentBox: stage, pageBox: stage },
      { ...det, id: 'nav-color-left', scope: 'page', role: 'hot', name: 'nav left', type: 'RECTANGLE',
        parentId: 'sec-1', ancestorIds: ['sec-1'], box: box(0, 0, 200, 800), parentBox: box(0, 0, 200, 800), pageBox: box(0, 0, 200, 800),
        style: { fills: [solid(220, 80, 40)] } },
      { ...det, id: 'nav-color-right', scope: 'page', role: 'hot', name: 'nav right', type: 'RECTANGLE',
        parentId: 'sec-1', ancestorIds: ['sec-1'], box: box(200, 0, 200, 800), parentBox: box(200, 0, 200, 800), pageBox: box(200, 0, 200, 800),
        style: { fills: [solid(40, 120, 220)] } },
      { ...det, id: 'open-nav', scope: 'page', role: 'btn', name: 'open nav', label: 'Open Nav', type: 'FRAME',
        parentId: 'sec-1', ancestorIds: ['sec-1'], box: box(20, 20, 120, 60), parentBox: box(20, 20, 120, 60), pageBox: box(20, 20, 120, 60),
        action: { type: 'open-modal', targets: [{ id: 'modal-nav', scope: 'modal:nav' }] } },
    ],
    relations: [],
    attachments: {
      modals: [{
        id: 'nav',
        nodes: [
          { ...det, id: 'modal-nav', scope: 'modal:nav', role: 'modal', name: 'navigation dialog', type: 'FRAME',
            parentId: null, ancestorIds: [], box: stage, parentBox: stage, pageBox: stage, style: { fills: [fullFill] } },
          { ...det, id: 'nav-close', scope: 'modal:nav', role: 'btn', name: 'close', label: 'Close', type: 'FRAME',
            parentId: 'modal-nav', ancestorIds: ['modal-nav'], box: box(340, 20, 40, 40), parentBox: box(340, 20, 40, 40), pageBox: box(340, 20, 40, 40),
            action: { type: 'close-modal', targets: [{ id: 'modal-nav', scope: 'modal:nav' }] } },
          { ...det, id: 'nav-group', scope: 'modal:nav', role: 'grp', name: 'nav list', type: 'FRAME',
            parentId: 'modal-nav', ancestorIds: ['modal-nav'], box: box(0, 100, 400, 300), parentBox: box(0, 100, 400, 300), pageBox: box(0, 100, 400, 300),
            layout: { layoutMode: 'VERTICAL', itemSpacing: 8 } },
          { ...det, id: 'nav-go-1', scope: 'modal:nav', role: 'btn', name: 'go 1', label: 'Go 1', type: 'FRAME',
            parentId: 'nav-group', ancestorIds: ['modal-nav', 'nav-group'], box: box(0, 0, 200, 60), parentBox: box(0, 0, 200, 60), pageBox: box(0, 0, 200, 60),
            action: { type: 'go-section', targets: [{ id: 'sec-1', scope: 'page' }] } },
          { ...det, id: 'nav-go-2', scope: 'modal:nav', role: 'btn', name: 'go 2', label: 'Go 2', type: 'FRAME',
            parentId: 'nav-group', ancestorIds: ['modal-nav', 'nav-group'], box: box(0, 80, 200, 60), parentBox: box(0, 80, 200, 60), pageBox: box(0, 80, 200, 60),
            action: { type: 'go-section', targets: [{ id: 'sec-1', scope: 'page' }] } },
        ],
      }],
    },
  };
  const built = buildPage({
    baseLanguage: 'cn', ends: ['pc'], inventories: { pc: navInventory },
    manifest: { assets: [], fonts: [] }, pairing: {},
  });
  const modalTrace = built.trace.nodes.find((row) => row.nodeId === 'modal-nav');
  assert.ok(modalTrace);
  assert.equal(modalTrace.fullscreen, true, '导航弹窗必须保留全屏实底判定');
  const meta = { baseLanguage: 'cn', ends: ['pc'], nodes: built.trace.nodes };
  assert.equal(planFloatingVideoOverlays({ pc: navInventory }, meta).length, 0, '导航弹窗不得进入悬浮视频必验清单');

  const dir = cleanup.dir(await writeBuiltDir(built));
  const server = cleanup.server(createSafeStaticServer(dir));
  const origin = await server.listen();
  const { browser: launchedBrowser } = await launchChromium();
  const browser = cleanup.browser(launchedBrowser);
  const PNG = loadPng();
  const context = cleanup.context(await browser.newContext({ viewport: { width: 400, height: 800 }, deviceScaleFactor: 1, reducedMotion: 'reduce' }));
  const page = await context.newPage();
  await page.goto(origin + '/cn.html?qa=1', { waitUntil: 'load' });
  const basePng = PNG.sync.read(await page.screenshot({ scale: 'css' }));
  const openerDom = meta.nodes.find((row) => row.nodeId === 'open-nav')?.domId;
  const modalDom = modalTrace.domId;
  const closeDom = meta.nodes.find((row) => row.nodeId === 'nav-close')?.domId;
  assert.ok(openerDom && closeDom);
  await page.locator('#' + openerDom).click();
  const modal = page.locator('#' + modalDom);
  await modal.waitFor({ state: 'visible', timeout: 3000 });
  const facts = await modal.evaluate((node) => ({
    fullscreen: node.classList.contains('overlay-fullscreen'),
    bg: getComputedStyle(node).backgroundColor,
    close: Boolean(node.querySelector('[data-dialog-close]')),
  }));
  assert.equal(facts.fullscreen, true, '导航弹窗打开时应带 overlay-fullscreen');
  assert.equal(facts.bg.replace(/\s/g, ''), 'rgb(10,11,16)', '导航弹窗实底必须为 #0a0b10');
  assert.equal(facts.close, true);
  const openPng = PNG.sync.read(await page.screenshot({ scale: 'css' }));
  const openExterior = pixelAt(openPng, 10, 60);
  assert.ok(Math.abs(openExterior[0] - 0x0a) <= 1 && Math.abs(openExterior[1] - 0x0b) <= 1 && Math.abs(openExterior[2] - 0x10) <= 1,
    '导航实底外围应为 rgb(10,11,16)，实测 ' + JSON.stringify(openExterior));
  await page.locator('#' + closeDom).click();
  await page.waitForFunction((id) => document.getElementById(id)?.hidden === true, modalDom, { timeout: 2000 });
  assert.equal(await modal.isVisible(), false);
  const closedPng = PNG.sync.read(await page.screenshot({ scale: 'css' }));
  const closedExterior = pixelAt(closedPng, 10, 60);
  const baseExterior = pixelAt(basePng, 10, 60);
  for (let channel = 0; channel < 3; channel += 1) {
    assert.ok(Math.abs(closedExterior[channel] - baseExterior[channel]) <= 2, '导航弹窗关闭后底页恢复误差<=2');
  }
});

test('#329 runCGenerate 生成页多键真实播放：点击进度、暂停/续播、第二键映射', { skip: skipWithoutPlaywright() }, async (t) => {
  const cleanup = createTestCleanup();
  t.after(() => cleanup.close());
  const secondUrl = 'https://media.synthetic-demo.dev/media/pv2.webm';
  const unusedUrl = 'https://media.synthetic-demo.dev/media/unused.webm';
  const nodes = [
    syntheticHotNode('10:3', 'hot/视频播放区域一', { x: 20, y: 300, width: 360, height: 100 }, [51, 153, 77]),
    syntheticHotNode('10:4', 'hot/视频播放区域二', { x: 20, y: 420, width: 360, height: 100 }, [51, 153, 77]),
  ];
  const config = {
    bindings: {
      'node:10:3': { action: { type: 'play-video', key: 'pv' } },
      'node:10:4': { action: { type: 'play-video', key: 'pv2' } },
    },
    videos: {
      pv: { url: SYNTHETIC_VIDEO_URL, extra: 'drop-me-1' },
      pv2: { url: secondUrl, extra: 'drop-me-2' },
      unused: { url: unusedUrl, extra: 'drop-me-3' },
    },
  };
  const { c2, generatedConfig } = await runSyntheticC2(t, { nodes, config }, cleanup);
  const playActions = Object.entries(generatedConfig.actions).filter(([, action]) => action.type === 'play-video');
  assert.equal(playActions.length, 2);
  assert.deepEqual(generatedConfig.videos, { pv: { url: SYNTHETIC_VIDEO_URL }, pv2: { url: secondUrl } });
  const domByKey = Object.fromEntries(playActions.map(([domId, action]) => [action.key, domId]));

  const server = cleanup.server(createSafeStaticServer(join(c2.pack, 'page')));
  const origin = await server.listen();
  const { browser: launchedBrowser } = await launchChromium(null, { args: ['--disable-gpu'] });
  const browser = cleanup.browser(launchedBrowser);
  const PNG = loadPng();
  const localVideo = await createLocalPlayableVideo(browser);
  const context = cleanup.context(await browser.newContext({ viewport: { width: 400, height: 800 }, deviceScaleFactor: 1, reducedMotion: 'reduce' }));
  const page = await context.newPage();
  const requested = [];
  await context.route('https://media.synthetic-demo.dev/**', (route) => {
    const url = route.request().url();
    requested.push(url);
    if (url === SYNTHETIC_VIDEO_URL || url === secondUrl) {
      return route.fulfill({ status: 200, contentType: localVideo.mime, body: localVideo.bytes });
    }
    return route.abort();
  });
  await page.goto(origin + '/cn.html?qa=1', { waitUntil: 'load' });
  const readMedia = (domId) => page.evaluate((id) => {
    const media = document.getElementById(id)?.querySelector(':scope > [data-video-inline] video');
    const box = media?.getBoundingClientRect();
    return media ? {
      time: media.currentTime, paused: media.paused, controls: media.controls, playsInline: media.playsInline,
      src: media.currentSrc, readyState: media.readyState,
      box: box ? { x: box.x, y: box.y, width: box.width, height: box.height } : null,
    } : null;
  }, domId);
  const waitPlaying = (domId) => page.waitForFunction((id) => {
    const media = document.getElementById(id)?.querySelector(':scope > [data-video-inline] video');
    return Boolean(media && media.readyState >= 2 && media.currentTime > 0.05 && !media.paused);
  }, domId, { timeout: 6000 });

  // 第一键：真实点击播放，进度前进
  await page.locator('#' + domByKey.pv).click();
  await waitPlaying(domByKey.pv);
  const first = await readMedia(domByKey.pv);
  assert.equal(first.controls, true);
  assert.equal(first.playsInline, true);
  assert.equal(first.src, SYNTHETIC_VIDEO_URL);
  assert.ok(first.box && first.box.width > 0 && first.box.height > 0);
  await page.waitForTimeout(450);
  const progressed = await readMedia(domByKey.pv);
  assert.ok(progressed.time > first.time + 0.1, `生成页视频进度必须前进：${first.time} -> ${progressed.time}`);

  // 再激活热区暂停，进度停住（键盘激活按钮，避开原生 video 点击默认动作与运行时切换叠加）
  await page.locator('#' + domByKey.pv).focus();
  await page.keyboard.press('Enter');
  await page.waitForFunction((id) => document.getElementById(id)?.querySelector(':scope > [data-video-inline] video')?.paused === true,
    domByKey.pv, { timeout: 2000 });
  const paused = await readMedia(domByKey.pv);
  await page.waitForTimeout(300);
  const stillPaused = await readMedia(domByKey.pv);
  assert.equal(stillPaused.paused, true, '再次点击应暂停');
  assert.ok(Math.abs(stillPaused.time - paused.time) <= 0.05, '暂停期间进度不得明显前进');

  // 再激活热区续播，进度继续前进
  await page.locator('#' + domByKey.pv).focus();
  await page.keyboard.press('Enter');
  await page.waitForFunction((id) => document.getElementById(id)?.querySelector(':scope > [data-video-inline] video')?.paused === false,
    domByKey.pv, { timeout: 2000 });
  await page.waitForTimeout(450);
  const resumed = await readMedia(domByKey.pv);
  assert.equal(resumed.paused, false, '再次点击应续播');
  assert.ok(resumed.time > paused.time + 0.1, `续播后进度必须继续前进：${paused.time} -> ${resumed.time}`);
  t.diagnostic(JSON.stringify({
    scope: 'enter-keyboard',
    key: 'pv',
    firstTime: first.time,
    progressedTime: progressed.time,
    pauseTime: paused.time,
    stillTime: stillPaused.time,
    resumeTime: resumed.time,
    pausedAfterPause: stillPaused.paused,
    pausedAfterResume: resumed.paused,
  }));
  const playingPng = PNG.sync.read(await page.screenshot({ scale: 'css' }));
  const center = pixelAt(playingPng, Math.round(resumed.box.x + resumed.box.width / 2), Math.round(resumed.box.y + resumed.box.height / 2));
  assert.ok(Math.max(center[0], center[1], center[2]) >= 80, '播放器区应为可见视频画面而非空黑：' + JSON.stringify(center));

  // 第二键：映射第二 URL，未引用键不得被请求或误选
  await page.locator('#' + domByKey.pv2).click();
  await waitPlaying(domByKey.pv2);
  const second = await readMedia(domByKey.pv2);
  assert.equal(second.src, secondUrl);
  await page.waitForTimeout(400);
  const secondProgressed = await readMedia(domByKey.pv2);
  assert.ok(secondProgressed.time > second.time + 0.1, '第二键视频进度必须前进');
  assert.equal(requested.includes(SYNTHETIC_VIDEO_URL), true);
  assert.equal(requested.includes(secondUrl), true);
  assert.equal(requested.includes(unusedUrl), false, '未引用键不得被请求');
  assert.ok(requested.every((url) => url === SYNTHETIC_VIDEO_URL || url === secondUrl), '不得请求清单外 URL：' + JSON.stringify(requested));
});

test('#329 runCGenerate 生成页 null 缺值提示：不播放、不请求任何 URL', { skip: skipWithoutPlaywright() }, async (t) => {
  const cleanup = createTestCleanup();
  t.after(() => cleanup.close());
  const node = syntheticHotNode('10:3', 'hot/视频播放区域', { x: 20, y: 300, width: 360, height: 200 }, [51, 153, 77]);
  const config = {
    bindings: { 'node:10:3': { action: { type: 'play-video', key: 'pv' } } },
    videos: { pv: { url: null, extra: 'drop-me' }, unused: { url: SYNTHETIC_VIDEO_URL } },
  };
  const { c2, generatedConfig } = await runSyntheticC2(t, { nodes: [node], config }, cleanup);
  assert.deepEqual(generatedConfig.videos, { pv: { url: null } });
  const play = Object.entries(generatedConfig.actions).find(([, action]) => action.type === 'play-video');
  assert.ok(play);
  assert.equal(play[1].key, 'pv');
  const server = cleanup.server(createSafeStaticServer(join(c2.pack, 'page')));
  const origin = await server.listen();
  const { browser: launchedBrowser } = await launchChromium();
  const browser = cleanup.browser(launchedBrowser);
  const context = cleanup.context(await browser.newContext({ viewport: { width: 400, height: 800 }, deviceScaleFactor: 1, reducedMotion: 'reduce' }));
  const page = await context.newPage();
  const requested = [];
  await context.route('https://media.synthetic-demo.dev/**', (route) => {
    requested.push(route.request().url());
    return route.abort();
  });
  await page.goto(origin + '/cn.html?qa=1', { waitUntil: 'load' });
  await page.locator('#' + play[0]).click();
  await page.waitForFunction(() => (document.getElementById('site-status')?.textContent ?? '').includes('待公布'), null, { timeout: 2000 });
  const facts = await page.evaluate((id) => ({
    players: document.getElementById(id)?.querySelectorAll(':scope > [data-video-inline]').length ?? -1,
    status: document.getElementById('site-status')?.textContent ?? '',
  }), play[0]);
  assert.equal(facts.players, 0);
  assert.equal(facts.status.includes('待公布'), true);
  assert.deepEqual(requested, []);
});

test('#329 缺键/错键/非法协议反例：上游拒绝，渲染防御不得播放或误选其他 URL', { skip: skipWithoutPlaywright() }, async (t) => {
  const cleanup = createTestCleanup();
  t.after(() => cleanup.close());
  const cases = [
    {
      name: '缺 key',
      action: { type: 'play-video', targets: [] },
      videos: { pv: { url: SYNTHETIC_VIDEO_URL }, other: { url: 'https://media.synthetic-demo.dev/media/other.webm' } },
      expectKey: false,
      expectVideos: undefined,
    },
    {
      name: '错键不得回退',
      action: { type: 'play-video', key: 'missing', targets: [] },
      videos: {
        pv: { url: SYNTHETIC_VIDEO_URL },
        other: { url: 'https://media.synthetic-demo.dev/media/other.webm' },
      },
      expectKey: false,
      expectVideos: undefined,
    },
    {
      name: '非法协议',
      action: { type: 'play-video', key: 'pv', targets: [] },
      videos: {
        pv: { url: 'javascript:alert(1)' },
        other: { url: 'https://media.synthetic-demo.dev/media/other.webm' },
      },
      expectKey: false,
      expectVideos: undefined,
    },
  ];
  const { browser: launchedBrowser } = await launchChromium();
  const browser = cleanup.browser(launchedBrowser);
  for (const entry of cases) {
    const { inventory } = buildVideoInventoryWithAction(entry.action);
    const built = buildPage({
      baseLanguage: 'cn', ends: ['pc'], inventories: { pc: inventory },
      manifest: { assets: [], fonts: [] }, pairing: {},
      videos: entry.videos,
    });
    const config = parseBuiltConfig(built);
    const hotRow = built.trace.nodes.find((row) => row.nodeId === 'hot-video');
    assert.ok(hotRow, entry.name + ' 缺 hot trace');
    assert.equal(Object.hasOwn(config.actions[hotRow.domId], 'key'), entry.expectKey, entry.name + ' action.key 审计');
    assert.deepEqual(config.videos, entry.expectVideos, entry.name + ' config.videos 审计');
    const dir = cleanup.dir(await writeBuiltDir(built));
    const server = cleanup.server(createSafeStaticServer(dir));
    const origin = await server.listen();
    const context = cleanup.context(await browser.newContext({ viewport: { width: 400, height: 800 }, deviceScaleFactor: 1, reducedMotion: 'reduce' }));
    const page = await context.newPage();
    const externalRequests = [];
    await context.route('https://media.synthetic-demo.dev/**', (route) => {
      externalRequests.push(route.request().url());
      return route.abort();
    });
    await page.goto(origin + '/cn.html?qa=1', { waitUntil: 'load' });
    const op = built.trace.nodes.find((row) => row.nodeId === 'open-video');
    assert.ok(op, entry.name + ' 缺 opener trace');
    await page.locator('#' + op.domId).click();
    await page.locator('#' + hotRow.domId).waitFor({ state: 'visible', timeout: 3000 });
    await page.locator('#' + hotRow.domId).click();
    await page.waitForFunction(() => (document.getElementById('site-status')?.textContent ?? '').includes('待公布'), null, { timeout: 2000 });
    const facts = await page.evaluate((id) => ({
      players: document.getElementById(id)?.querySelectorAll(':scope > [data-video-inline]').length ?? -1,
      status: document.getElementById('site-status')?.textContent ?? '',
    }), hotRow.domId);
    assert.equal(facts.players, 0, entry.name + ' 不得插入播放器');
    assert.equal(facts.status.includes('待公布'), true, entry.name + ' 应提示待公布');
    assert.deepEqual(externalRequests, [], entry.name + ' 不得请求任何外部视频 URL');
    await cleanup.closeContext(context);
  }
});

async function installMediaEventLog(page) {
  await page.evaluate(() => {
    window.__mediaEvents = [];
    for (const type of ['play', 'pause', 'playing', 'ended']) {
      document.addEventListener(type, (event) => {
        if (event.target?.tagName !== 'VIDEO') return;
        window.__mediaEvents.push({ type, paused: event.target.paused, currentTime: event.target.currentTime });
      }, true);
    }
  });
}

async function readMediaEventState(page, selector) {
  return page.evaluate((targetSelector) => {
    const media = document.querySelector(targetSelector);
    const box = media?.getBoundingClientRect();
    return {
      paused: media?.paused ?? null,
      currentTime: Number.isFinite(media?.currentTime) ? media.currentTime : null,
      readyState: media?.readyState ?? null,
      box: box ? { x: box.x, y: box.y, width: box.width, height: box.height } : null,
      events: (window.__mediaEvents ?? []).map((event) => event.type),
    };
  }, selector);
}

async function findNativePlayButtonCenter(context, page) {
  const session = await context.newCDPSession(page);
  try {
    await session.send('DOM.enable');
    await session.send('Accessibility.enable');
    const { nodes } = await session.send('Accessibility.getFullAXTree');
    const labels = /^(播放|暂停|play|pause)$/i;
    const centerOf = (quad) => ({ x: (quad[0] + quad[2] + quad[4] + quad[6]) / 4, y: (quad[1] + quad[3] + quad[5] + quad[7]) / 4 });
    for (const node of nodes ?? []) {
      if (node.role?.value !== 'button') continue;
      const label = String(node.name?.value ?? '').trim();
      if (!labels.test(label) || !node.backendDOMNodeId) continue;
      try {
        const { model } = await session.send('DOM.getBoxModel', { backendNodeId: node.backendDOMNodeId });
        const quad = model.content;
        const point = centerOf(quad);
        if (Number.isFinite(point.x) && Number.isFinite(point.y) && quad[2] > quad[0] && quad[5] > quad[1]) {
          return { x: point.x, y: point.y, label, source: 'Accessibility.getFullAXTree', backendNodeId: node.backendDOMNodeId, quad };
        }
      } catch { /* 尝试下一个候选 */ }
    }
    // 兜底：DOM.getDocument(pierce) 进入 UA shadow root 找原生按钮节点
    const { root } = await session.send('DOM.getDocument', { depth: -1, pierce: true });
    const uaButtons = [];
    const walk = (node, inUa) => {
      if (!node) return;
      const ua = inUa || node.shadowRootType === 'user-agent';
      if (ua && node.nodeName === 'BUTTON' && node.nodeId) uaButtons.push(node);
      for (const child of node.children ?? []) walk(child, ua);
      for (const shadow of node.shadowRoots ?? []) walk(shadow, ua || shadow.shadowRootType === 'user-agent');
    };
    walk(root, false);
    for (const button of uaButtons) {
      try {
        const { model } = await session.send('DOM.getBoxModel', { nodeId: button.nodeId });
        const quad = model.content;
        const point = centerOf(quad);
        if (Number.isFinite(point.x) && Number.isFinite(point.y) && quad[2] > quad[0] && quad[5] > quad[1]) {
          return { x: point.x, y: point.y, label: button.nodeName, source: 'DOM.getDocument(pierce)', nodeId: button.nodeId, quad };
        }
      } catch { /* 尝试下一个 UA 按钮 */ }
    }
    return null;
  } finally { await session.detach(); }
}

async function probeMountedHotOverlap(page, hotDomId) {
  return page.evaluate((hotId) => {
    const hot = document.getElementById(hotId);
    const wrap = hot?.querySelector(':scope > [data-video-inline]');
    const media = wrap?.querySelector('video');
    if (!hot) return { error: 'hot-missing' };
    const box = hot.getBoundingClientRect();
    const points = [
      ['top-left', box.left + 4, box.top + 4],
      ['top-right', box.right - 4, box.top + 4],
      ['bottom-left', box.left + 4, box.bottom - 4],
      ['bottom-right', box.right - 4, box.bottom - 4],
      ['center', box.left + box.width / 2, box.top + box.height / 2],
    ];
    const hits = points.map(([name, x, y]) => {
      const hit = document.elementFromPoint(Math.round(x), Math.round(y));
      const insideWrap = Boolean(hit && wrap && (hit === wrap || wrap.contains(hit)));
      const insideHotOutsideWrap = Boolean(hit && (hit === hot || hot.contains(hit)) && !insideWrap);
      return { name, hitTag: hit?.tagName ?? null, hitId: hit?.id ?? null, insideWrap, insideVideo: Boolean(hit === media), insideHotOutsideWrap };
    });
    return {
      hits,
      outerHotIndependentlyClickable: hits.some((row) => row.insideHotOutsideWrap),
      allPointsCoveredByVideoWrap: hits.every((row) => row.insideWrap),
    };
  }, hotDomId);
}

async function assertSurfacePauseResume(page, context, { label, selector, countPlayers }) {
  const read = () => readMediaEventState(page, selector);
  const clear = () => page.evaluate(() => { window.__mediaEvents = []; });
  const playPauseEvents = (events) => (events ?? []).filter((type) => type === 'play' || type === 'pause');
  const count = () => page.evaluate(countPlayers);
  const playing = await read();
  assert.equal(playing.paused, false, label + ' 起始应处于播放中');
  assert.equal(await count(), 1, label + ' 播放器必须唯一');

  // 画面中心：pause 一次且停住，再 play 一次且时间增加
  await clear();
  const center = { x: playing.box.x + playing.box.width / 2, y: playing.box.y + playing.box.height / 2 };
  await page.mouse.click(center.x, center.y);
  await page.waitForFunction((target) => document.querySelector(target)?.paused === true, selector, { timeout: 1500 }).catch(() => {});
  await page.waitForTimeout(180);
  const centerPaused = await read();
  assert.deepEqual(playPauseEvents(centerPaused.events), ['pause'], label + ' 画面中心单击必须恰一次 pause');
  assert.equal(centerPaused.paused, true, label + ' 画面中心暂停后 paused 应为 true');
  assert.equal(await count(), 1, label + ' 中心暂停后播放器仍唯一');
  await page.waitForTimeout(250);
  const centerStill = await read();
  assert.ok(Math.abs(centerStill.currentTime - centerPaused.currentTime) <= 0.05, label + ' 中心暂停后时间必须停止');
  await clear();
  await page.mouse.click(center.x, center.y);
  await page.waitForFunction(({ target, base }) => {
    const media = document.querySelector(target);
    return Boolean(media && media.paused === false && media.currentTime > base + 0.02);
  }, { target: selector, base: centerPaused.currentTime }, { timeout: 2500 }).catch(() => {});
  await page.waitForTimeout(200);
  const centerResumed = await read();
  assert.deepEqual(playPauseEvents(centerResumed.events), ['play'], label + ' 画面中心再次单击必须恰一次 play');
  assert.equal(centerResumed.paused, false, label + ' 画面中心续播后 paused 应为 false');
  assert.ok(centerResumed.currentTime > centerPaused.currentTime + 0.05, label + ' 画面中心续播后时间必须增加');
  assert.equal(await count(), 1, label + ' 中心续播后播放器仍唯一');

  // 原生 UA 控件：本页独立 CDP 定位按钮中心，pause 一次且停住，再独立定位 play 一次且时间增加
  await clear();
  const pauseButton = await findNativePlayButtonCenter(context, page);
  assert.ok(pauseButton, label + ' 必须在当前页面独立定位到 UA play-button');
  await page.mouse.click(pauseButton.x, pauseButton.y);
  await page.waitForFunction((target) => document.querySelector(target)?.paused === true, selector, { timeout: 1500 }).catch(() => {});
  await page.waitForTimeout(180);
  const controlPaused = await read();
  assert.deepEqual(playPauseEvents(controlPaused.events), ['pause'], label + ' UA 控件单击必须恰一次 pause');
  assert.equal(controlPaused.paused, true, label + ' UA 控件暂停后 paused 应为 true');
  assert.equal(await count(), 1, label + ' 控件暂停后播放器仍唯一');
  await page.waitForTimeout(250);
  const controlStill = await read();
  assert.ok(Math.abs(controlStill.currentTime - controlPaused.currentTime) <= 0.05, label + ' UA 控件暂停后时间必须停止');
  await clear();
  const playButton = await findNativePlayButtonCenter(context, page);
  assert.ok(playButton, label + ' 暂停后必须在当前页面重新独立定位 UA play-button');
  await page.mouse.click(playButton.x, playButton.y);
  await page.waitForFunction(({ target, base }) => {
    const media = document.querySelector(target);
    return Boolean(media && media.paused === false && media.currentTime > base + 0.02);
  }, { target: selector, base: controlPaused.currentTime }, { timeout: 2500 }).catch(() => {});
  await page.waitForTimeout(200);
  const controlResumed = await read();
  assert.deepEqual(playPauseEvents(controlResumed.events), ['play'], label + ' UA 控件续播必须恰一次 play');
  assert.equal(controlResumed.paused, false, label + ' UA 控件续播后 paused 应为 false');
  assert.ok(controlResumed.currentTime > controlPaused.currentTime + 0.05, label + ' UA 控件续播后时间必须增加');
  assert.equal(await count(), 1, label + ' 控件续播后播放器仍唯一');
  const controlInfo = (button) => ({
    source: button.source,
    label: button.label,
    x: Math.round(button.x * 100) / 100,
    y: Math.round(button.y * 100) / 100,
  });
  const sequenceOf = (rows) => playPauseEvents(rows);
  return {
    surface: label,
    center: {
      source: 'video-center',
      x: Math.round(center.x * 100) / 100,
      y: Math.round(center.y * 100) / 100,
      pauseTime: centerPaused.currentTime,
      stillTime: centerStill.currentTime,
      resumeTime: centerResumed.currentTime,
      pauseEvents: centerPaused.events,
      resumeEvents: centerResumed.events,
      pauseSequence: sequenceOf(centerPaused.events),
      resumeSequence: sequenceOf(centerResumed.events),
      eventCounts: { pause: centerPaused.events.length, resume: centerResumed.events.length },
      playerCount: 1,
    },
    control: {
      pauseButton: controlInfo(pauseButton),
      playButton: controlInfo(playButton),
      pauseTime: controlPaused.currentTime,
      stillTime: controlStill.currentTime,
      resumeTime: controlResumed.currentTime,
      pauseEvents: controlPaused.events,
      resumeEvents: controlResumed.events,
      pauseSequence: sequenceOf(controlPaused.events),
      resumeSequence: sequenceOf(controlResumed.events),
      eventCounts: { pause: controlPaused.events.length, resume: controlResumed.events.length },
      playerCount: 1,
    },
  };
}

test('#329 同媒同尺寸对照：原生独立 video 与官方生成页各自中心/UA 控件单次暂停续播', { skip: skipWithoutPlaywright() }, async (t) => {
  const cleanup = createTestCleanup();
  t.after(() => cleanup.close());
  const node = syntheticHotNode('10:3', 'hot/视频播放区域', { x: 20, y: 300, width: 360, height: 200 }, [51, 153, 77]);
  const config = {
    bindings: { 'node:10:3': { action: { type: 'play-video', key: 'pv' } } },
    videos: { pv: { url: SYNTHETIC_VIDEO_URL } },
  };
  const { c2, generatedConfig } = await runSyntheticC2(t, { nodes: [node], config }, cleanup);
  const playEntry = Object.entries(generatedConfig.actions).find(([, action]) => action.type === 'play-video');
  assert.ok(playEntry);
  const [hotDomId] = playEntry;
  const server = cleanup.server(createSafeStaticServer(join(c2.pack, 'page')));
  const origin = await server.listen();
  const { browser: launchedBrowser } = await launchChromium(null, { args: ['--disable-gpu'] });
  const browser = cleanup.browser(launchedBrowser);
  const localVideo = await createLocalPlayableVideo(browser);
  const routeMedia = (context) => context.route('https://media.synthetic-demo.dev/**', (route) => {
    if (route.request().url() === SYNTHETIC_VIDEO_URL) {
      return route.fulfill({ status: 200, contentType: localVideo.mime, body: localVideo.bytes });
    }
    return route.abort();
  });

  // 1. 原生独立 video：同媒体/同 360x200 尺寸/同 controls playsinline 状态
  {
    const context = cleanup.context(await browser.newContext({ viewport: { width: 400, height: 800 }, deviceScaleFactor: 1, reducedMotion: 'reduce' }));
    const page = await context.newPage();
    await routeMedia(context);
    await page.route(origin + '/native.html', (route) => route.fulfill({
      status: 200, contentType: 'text/html', body: '<!doctype html><html><head><meta charset="utf-8"><style>'
        + 'html,body{margin:0;width:100%;height:100%;background:#0a0b10}'
        + '#native-video{position:absolute;left:20px;top:300px;width:360px;height:200px;object-fit:contain;display:block}'
        + '</style></head><body><video id="native-video" controls playsinline preload="metadata" src="'
        + SYNTHETIC_VIDEO_URL + '"></video></body></html>',
    }));
    await page.goto(origin + '/native.html', { waitUntil: 'load' });
    await page.waitForFunction(() => {
      const video = document.getElementById('native-video');
      return Boolean(video && video.readyState >= 2);
    }, null, { timeout: 6000 });
    await installMediaEventLog(page);
    const selector = '#native-video';
    const nativeStartButton = await findNativePlayButtonCenter(context, page);
    assert.ok(nativeStartButton, '原生独立 video 必须先经 AX/DOM 定位到 UA play-button');
    await page.mouse.click(nativeStartButton.x, nativeStartButton.y);
    await page.waitForFunction((target) => {
      const media = document.querySelector(target);
      return Boolean(media && !media.paused && media.currentTime > 0.05);
    }, selector, { timeout: 4000 });
    await page.waitForTimeout(100);
    const nativeResult = await assertSurfacePauseResume(page, context, {
      label: '原生独立 video', selector,
      countPlayers: () => document.querySelectorAll('#native-video').length,
    });
    t.diagnostic(JSON.stringify(nativeResult));
    assert.ok(nativeResult.center.resumeTime > nativeResult.center.pauseTime + 0.05);
    assert.ok(nativeResult.control.resumeTime > nativeResult.control.pauseTime + 0.05);
    await cleanup.closeContext(context);
  }

  // 2. 正式生成页：独立定位与独立坐标，不共用原生对照坐标
  {
    const context = cleanup.context(await browser.newContext({ viewport: { width: 400, height: 800 }, deviceScaleFactor: 1, reducedMotion: 'reduce' }));
    const page = await context.newPage();
    await routeMedia(context);
    await page.goto(origin + '/cn.html?qa=1', { waitUntil: 'load' });
    await installMediaEventLog(page);
    await page.locator('#' + hotDomId).click();
    await page.waitForFunction((id) => {
      const media = document.getElementById(id)?.querySelector(':scope > [data-video-inline] video');
      return Boolean(media && media.readyState >= 2 && !media.paused && media.currentTime > 0.05);
    }, hotDomId, { timeout: 6000 });
    await page.waitForTimeout(120);
    const mountedHot = await probeMountedHotOverlap(page, hotDomId);
    assert.equal(mountedHot.outerHotIndependentlyClickable, false,
      '挂载后外层热区已全被视频覆盖，应如实记录不可独立点击：' + JSON.stringify(mountedHot.hits));
    assert.equal(mountedHot.allPointsCoveredByVideoWrap, true, '热区采样点应全部落在视频包裹层内');
    const selector = '#' + hotDomId + ' > [data-video-inline] video';
    const generatedResult = await assertSurfacePauseResume(page, context, {
      label: '正式生成页', selector,
      countPlayers: () => document.querySelectorAll('[data-video-inline] video').length,
    });
    t.diagnostic(JSON.stringify(generatedResult));
    assert.ok(generatedResult.center.resumeTime > generatedResult.center.pauseTime + 0.05);
    assert.ok(generatedResult.control.resumeTime > generatedResult.control.pauseTime + 0.05);
    await cleanup.closeContext(context);
  }
});

test('#329 D08 有地址负例：正式生成页 good 通过，double/none 因实测序列 fail', { skip: skipWithoutPlaywright() }, async (t) => {
  const cleanup = createTestCleanup();
  t.after(() => cleanup.close());
  const node = syntheticHotNode('10:3', 'hot/视频播放区域', { x: 20, y: 300, width: 360, height: 200 }, [51, 153, 77]);
  const config = {
    bindings: { 'node:10:3': { action: { type: 'play-video', key: 'pv' } } },
    videos: { pv: { url: SYNTHETIC_VIDEO_URL } },
  };
  const { c2, generatedConfig } = await runSyntheticC2(t, { nodes: [node], config }, cleanup);
  const builtMeta = JSON.parse(readFileSync(join(c2.pack, 'c2-build-meta.json'), 'utf8'));
  const meta = { baseLanguage: builtMeta.baseLanguage ?? 'cn', ends: builtMeta.ends ?? ['pc'], nodes: builtMeta.nodes ?? [], tabBindings: builtMeta.tabBindings ?? [] };
  const playEntry = Object.entries(generatedConfig.actions).find(([, action]) => action.type === 'play-video');
  assert.ok(playEntry, '生成页 config 应含 play-video 动作');
  const [hotDomId] = playEntry;
  const screen = meta.nodes.find((row) => row.end === meta.ends[0] && row.role === 'sec' && row.domId);
  assert.ok(screen, '生成页 meta 应含屏行');
  const server = cleanup.server(createSafeStaticServer(join(c2.pack, 'page')));
  const origin = await server.listen();
  const { browser: launchedBrowser } = await launchChromium(null, { args: ['--disable-gpu'] });
  const browser = cleanup.browser(launchedBrowser);
  const localVideo = await createLocalPlayableVideo(browser);
  for (const mode of ['good', 'double', 'none']) {
    const context = cleanup.context(await browser.newContext({ viewport: { width: 400, height: 800 }, deviceScaleFactor: 1, reducedMotion: 'reduce' }));
    await context.addInitScript(() => {
      window.c3Opened = [];
      window.__mediaAudit = { errors: [], events: [] };
      document.addEventListener('error', (event) => {
        if (event.target?.tagName !== 'VIDEO') return;
        window.__mediaAudit.errors.push({ code: event.target.error?.code ?? null, message: event.target.error?.message ?? '' });
      }, true);
      for (const type of ['play', 'pause', 'playing', 'ended']) {
        document.addEventListener(type, (event) => {
          if (event.target?.tagName !== 'VIDEO') return;
          window.__mediaAudit.events.push({ type, paused: event.target.paused, currentTime: event.target.currentTime });
        }, true);
      }
    });
    if (mode !== 'good') {
      await context.addInitScript((badMode) => {
        document.addEventListener('click', (event) => {
          if (event.target?.tagName !== 'VIDEO') return;
          event.preventDefault();
          event.stopPropagation();
          if (badMode === 'double') {
            event.target.pause();
            event.target.play().catch(() => {});
          }
        }, true);
      }, mode);
    }
    const page = await context.newPage();
    const requested = [];
    await context.route('https://media.synthetic-demo.dev/**', (route) => {
      const url = route.request().url();
      requested.push(url);
      if (url === SYNTHETIC_VIDEO_URL) {
        return route.fulfill({ status: 200, contentType: localVideo.mime, body: localVideo.bytes });
      }
      return route.abort();
    });
    await page.goto(origin + '/cn.html?qa=1', { waitUntil: 'load' });
    const findings = [];
    const add = (check, target, ok, detail) => findings.push({ check, target, ok, status: ok ? 'pass' : 'fail', detail });
    await interactionChecks(page, meta, meta.ends[0], screen, generatedConfig, add);
    const row = findings.find((item) => item.check === 'D08' && item.target === screen.domId + ':' + hotDomId + ':video-inline');
    assert.ok(row, mode + ' 必须产出 D08 有地址核验行：' + JSON.stringify(findings));
    const hitDiag = row ? JSON.stringify({
      rowDetail: row.detail,
      pausePoint: row.detail?.pause?.point ?? null,
      pausePointReason: row.detail?.pause?.pointReason ?? null,
      resumePoint: row.detail?.resume?.point ?? null,
      resumePointReason: row.detail?.resume?.pointReason ?? null,
    }) : 'no-row';
    // 在进度断言前记录 row.detail 摘要（显式字段，不含 URL/路径）
    const rowDetailSummary = row ? {
      ok: row.ok,
      firstClick: row.detail?.firstClick ?? null,
      loaded: row.detail?.loaded ?? null,
      inserted: row.detail?.inserted ?? null,
      toggled: row.detail?.toggled ?? null,
      pauseSeq: row.detail?.pauseSeq ?? null,
      resumeSeq: row.detail?.resumeSeq ?? null,
      reason: row.detail?.reason ?? null,
      firstActivation: row.detail?.firstActivation ?? null,
      pause: {
        clicked: row.detail?.pause?.clicked ?? null,
        point: row.detail?.pause?.point ?? null,
        pointReason: row.detail?.pause?.pointReason ?? null,
        paused: row.detail?.pause?.paused ?? null,
        currentTime: row.detail?.pause?.currentTime ?? null,
        afterTime: row.detail?.pause?.afterTime ?? null,
        stopped: row.detail?.pause?.stopped ?? null,
        ok: row.detail?.pause?.ok ?? null,
      },
      resume: {
        clicked: row.detail?.resume?.clicked ?? null,
        point: row.detail?.resume?.point ?? null,
        pointReason: row.detail?.resume?.pointReason ?? null,
        paused: row.detail?.resume?.paused ?? null,
        currentTime: row.detail?.resume?.currentTime ?? null,
        ok: row.detail?.resume?.ok ?? null,
      },
    } : null;
    t.diagnostic(JSON.stringify({ scope: 'd08-row-detail', mode, rowDetailSummary }));
    assert.equal(row.detail.firstActivation?.hotClickCount, 1, mode + ' 首击至首播前只能有一次热区激活：' + hitDiag);
    assert.equal(row.detail.firstActivation?.clickTargets?.[0]?.trusted, true, mode + ' 首击必须是 trusted 真实点击：' + hitDiag);
    assert.equal(row.detail.firstActivation?.pauseBeforePlaying, false, mode + ' 首击至首个 playing 前不得出现提前 pause：' + hitDiag);
    assert.ok(Number.isInteger(row.detail.firstActivation?.firstPlayingIndex)
      && row.detail.firstActivation.firstPlayingIndex >= 0, mode + ' 首击必须到达首个 playing 事件：' + hitDiag);
    const after = await page.evaluate(() => {
      const videos = [...document.querySelectorAll('[data-video-inline] video')];
      return {
        players: videos.length,
        progress: videos[0]?.currentTime ?? null,
        paused: videos[0]?.paused ?? null,
        mediaErrors: window.__mediaAudit?.errors ?? [],
        mediaEvents: window.__mediaAudit?.events ?? [],
      };
    });
    assert.equal(after.mediaErrors.length, 0, mode + ' 不得有媒体错误：' + JSON.stringify(after.mediaErrors));
    assert.equal(after.players, 1, mode + ' 结束后播放器必须唯一');
    assert.ok(Number.isFinite(after.progress) && after.progress > 0.05, mode + ' 首击应真实起播并推进：' + JSON.stringify(after));
    assert.ok(requested.includes(SYNTHETIC_VIDEO_URL), mode + ' 应请求本地合成媒体');
    assert.ok(requested.every((url) => url === SYNTHETIC_VIDEO_URL), mode + ' 不得请求其他 URL：' + JSON.stringify(requested));
    assert.equal(row.detail.inserted, 1, mode + ' 首击必须插入单实例播放器');
    assert.equal(row.detail.firstClick, true, mode + ' 首击必须成功（非未起播泛化失败）');
    assert.equal(row.detail.loaded, true, mode + ' 首击后必须真实起播');
    t.diagnostic(JSON.stringify({
      scope: 'd08-negative',
      mode,
      requests: requested.length,
      mediaErrors: after.mediaErrors.length,
      progress: after.progress,
      paused: after.paused,
      firstClick: row.detail.firstClick,
      loaded: row.detail.loaded,
      pauseSeq: row.detail.pauseSeq,
      resumeSeq: row.detail.resumeSeq,
      toggled: row.detail.toggled,
      reason: row.detail.reason ?? null,
    }));
    if (mode === 'good') {
      assert.equal(row.ok, true, '正式生成页 good 正例必须通过：' + hitDiag);
      assert.equal(row.detail.toggled, true, 'good 必须完成 pause/play 切换：' + hitDiag);
      assert.deepEqual(row.detail.pauseSeq, ['pause'], 'good 暂停序列应为单个 pause：' + hitDiag);
      assert.deepEqual(row.detail.resumeSeq, ['play'], 'good 续播序列应为单个 play：' + hitDiag);
      assert.ok(row.detail.pause?.point && row.detail.pause?.pointReason, 'good 暂停必须记录命中点与原因：' + hitDiag);
      assert.ok(row.detail.resume?.point && row.detail.resume?.pointReason, 'good 续播必须记录命中点与原因：' + hitDiag);
    } else if (mode === 'double') {
      assert.equal(row.ok, false, 'double 负例必须 fail：' + hitDiag);
      assert.equal(row.detail.toggled, false, 'double 不得判绿：' + hitDiag);
      assert.deepEqual(row.detail.pauseSeq, ['pause', 'play'], 'double 必须形成 pause→play 双切序列：' + hitDiag);
      assert.ok(/pause-not-single-or-not-stopped/.test(String(row.detail.reason)), 'double 必须命中指定原因：' + row.detail.reason + ' / ' + hitDiag);
      assert.doesNotMatch(String(row.detail.reason), /playback-not-started/, 'double 不得因未起播泛化失败：' + hitDiag);
    } else {
      assert.equal(row.ok, false, 'none 负例必须 fail：' + hitDiag);
      assert.equal(row.detail.toggled, false, 'none 不得判绿：' + hitDiag);
      assert.deepEqual(row.detail.pauseSeq, [], 'none 必须为空序列：' + hitDiag);
      assert.ok(/pause-not-single-or-not-stopped/.test(String(row.detail.reason)), 'none 必须命中指定原因：' + row.detail.reason + ' / ' + hitDiag);
      assert.doesNotMatch(String(row.detail.reason), /playback-not-started/, 'none 不得因未起播泛化失败：' + hitDiag);
    }
    await cleanup.closeContext(context);
  }
});
