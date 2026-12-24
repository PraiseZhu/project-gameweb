import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { createSafeStaticServer } from '../../stop1-figma-pixel/tool/src/safe-server.mjs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { skipWithoutPlaywright } from './helpers/env.mjs';
import { buildPage } from '../src/c-page-render.mjs';
import {
  probeModalEntry,
  probeWidthPanelShortViewport,
  WIDTH_PANEL_SHORT_VIEWPORT,
  widthPanelShortViewportEligible,
} from '../src/c-check/browser-audit.mjs';
import { collectModalAcceptancePlan, judgeModalAcceptance } from '../src/c-check/overlay-reference.mjs';

// issue #330: synthetic fixtures only. No real projects, paths, Figma ids, or business names.
const stage = { x: 0, y: 0, w: 800, h: 1440 };
const det = { status: 'determined', visible: true, designVisible: true };
const closeBox = { x: 700, y: 40, w: 64, h: 64 };
const narrowFrameCloseBox = { x: 320, y: 24, w: 48, h: 48 };
const solid = (r, g, b) => ({ type: 'SOLID', color: { r, g, b, a: 1 }, opacity: 1, visible: true });

const ONE_PIXEL_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

function makeFixture(mode) {
  const fullArt = ['widthPanel', 'video', 'videoVariant', 'videoVariantScope', 'fullscreen', 'noControls', 'bottomGap'].includes(mode);
  const frameBox = mode === 'narrowFrame' ? { x: 200, y: 200, w: 400, h: 700 } : stage;
  const panelCloseBox = mode === 'narrowFrame' ? narrowFrameCloseBox : closeBox;
  const section = {
    ...det, id: 'sec-1', scope: 'page', role: 'sec', name: 'sec/1', label: '1', type: 'FRAME',
    parentId: null, ancestorIds: [], box: stage, pageBox: stage, parentBox: stage, style: { fills: [solid(0.8, 0.7, 0.6)] },
  };
  const opener = {
    ...det, id: 'open-panel', scope: 'page', role: 'btn', name: 'btn/open', label: 'Open', type: 'FRAME',
    parentId: 'sec-1', ancestorIds: ['sec-1'],
    box: { x: 40, y: 40, w: 220, h: 96 }, pageBox: { x: 40, y: 40, w: 220, h: 96 }, parentBox: { x: 40, y: 40, w: 220, h: 96 },
    action: { type: 'open-modal', targets: [{ id: 'modal-demo', scope: 'modal:demo' }] }, style: { fills: [solid(0.2, 0.3, 0.5)] },
  };
  const modalScope = 'modal:demo';
  const modalNodes = [];
  const assets = [];
  const modal = {
    ...det, id: 'modal-demo', scope: modalScope, role: 'modal', name: 'modal/demo', type: 'FRAME',
    parentId: null, ancestorIds: [], box: frameBox, pageBox: frameBox, parentBox: frameBox,
    ...(mode === 'fullscreen' ? { style: { fills: [solid(0.04, 0.04, 0.06)] } } : {}),
  };
  modalNodes.push(modal);
  const addModal = (node) => {
    const full = { ...det, scope: modalScope, parentId: 'modal-demo', ancestorIds: ['modal-demo'], type: 'FRAME', ...node };
    modalNodes.push(full);
    return full;
  };
  const addAsset = (id, path, box) => assets.push({ end: 'mobile', nodeId: id, path, box, width: 100, height: 100 });

  if (fullArt) {
    const grpBox = { x: 0, y: 0, w: 800, h: 1440 };
    addModal({ id: 'grp-bg', role: 'grp', name: 'grp/bg', box: grpBox, pageBox: grpBox, parentBox: grpBox });
    const artBox = { x: 0, y: 0, w: 800, h: 1440 };
    modalNodes.push({
      ...det, id: 'art-bg', scope: modalScope, role: 'img', name: 'img/bg', type: 'RECTANGLE',
      parentId: 'grp-bg', ancestorIds: ['modal-demo', 'grp-bg'], box: artBox, pageBox: artBox, parentBox: artBox,
      style: { fills: [solid(0.3, 0.4, 0.5)] },
    });
    addAsset('art-bg', 'assets/art-bg.png', artBox);
    const decoBox = { x: -180, y: 80, w: 1160, h: 1200 };
    addModal({ id: 'wide-deco', role: 'img', name: 'img/wide-deco', type: 'RECTANGLE',
      box: decoBox, pageBox: decoBox, parentBox: decoBox, style: { fills: [solid(0.5, 0.2, 0.2)] } });
    addAsset('wide-deco', 'assets/wide-deco.png', decoBox);
  } else if (mode === 'narrow') {
    const artBox = { x: 200, y: 240, w: 400, h: 800 };
    addModal({ id: 'art-narrow', role: 'img', name: 'img/narrow', type: 'RECTANGLE',
      box: artBox, pageBox: artBox, parentBox: artBox, style: { fills: [solid(0.3, 0.4, 0.5)] } });
    addAsset('art-narrow', 'assets/art-narrow.png', artBox);
  } else if (mode === 'narrowFrame') {
    const artBox = { x: 0, y: 0, w: 400, h: 700 };
    addModal({ id: 'art-frame', role: 'img', name: 'img/frame-bg', type: 'RECTANGLE',
      box: artBox, pageBox: artBox, parentBox: artBox, style: { fills: [solid(0.3, 0.4, 0.5)] } });
    addAsset('art-frame', 'assets/art-frame.png', artBox);
  } else if (mode === 'skippedArt' || mode === 'unknownArt') {
    const artBox = { x: 0, y: 0, w: 800, h: 1440 };
    const artId = mode === 'skippedArt' ? 'art-skip' : 'art-unknown';
    modalNodes.push({
      status: mode === 'skippedArt' ? 'skipped' : 'unknown', why: 'art-fragment', visible: true, designVisible: true,
      id: artId, scope: modalScope, name: 'img/skip-bg', type: 'RECTANGLE',
      parentId: 'modal-demo', ancestorIds: ['modal-demo'], box: artBox, pageBox: artBox, parentBox: artBox,
      style: { fills: [solid(0.3, 0.4, 0.5)] },
    });
    addAsset(artId, 'assets/' + artId + '.png', artBox);
  } else if (mode === 'hiddenMulti') {
    const hiddenBox = { x: 0, y: 0, w: 800, h: 1440 };
    addModal({ id: 'grp-hidden', role: 'grp', name: 'grp/hidden', box: hiddenBox, pageBox: hiddenBox, parentBox: hiddenBox,
      style: { opacity: 0, fills: [solid(0.2, 0.2, 0.2)] } });
    modalNodes.push({
      ...det, id: 'art-hidden', scope: modalScope, role: 'img', name: 'img/hidden', type: 'RECTANGLE',
      parentId: 'grp-hidden', ancestorIds: ['modal-demo', 'grp-hidden'],
      box: hiddenBox, pageBox: hiddenBox, parentBox: hiddenBox,
      style: { fills: [solid(0.3, 0.4, 0.5)] },
    });
    addAsset('art-hidden', 'assets/art-hidden.png', hiddenBox);
    const visibleBox = { x: 0, y: 200, w: 800, h: 600 };
    addModal({ id: 'art-visible', role: 'img', name: 'img/visible', type: 'RECTANGLE',
      box: visibleBox, pageBox: visibleBox, parentBox: visibleBox, style: { fills: [solid(0.4, 0.5, 0.6)] } });
    addAsset('art-visible', 'assets/art-visible.png', visibleBox);
  }

  if ((fullArt && mode !== 'noControls') || mode === 'skippedArt' || mode === 'unknownArt') {
    const bottomBox = mode === 'bottomGap' ? { x: 240, y: 120, w: 320, h: 72 } : { x: 240, y: 1320, w: 320, h: 72 };
    addModal({ id: 'bottom-btn', role: 'btn', name: 'btn/bottom', label: 'Bottom', type: 'FRAME',
      box: bottomBox, pageBox: bottomBox, parentBox: bottomBox, style: { fills: [solid(0.7, 0.6, 0.2)] },
      action: { type: 'open-link', key: 'bottom-key', url: 'https://demo.public/bottom' } });
  }
  if (mode === 'video') {
    const playBox = { x: 320, y: 600, w: 160, h: 120 };
    addModal({ id: 'play-hot', role: 'hot', name: 'hot/play', label: 'Play', type: 'FRAME',
      box: playBox, pageBox: playBox, parentBox: playBox, style: { fills: [solid(0.9, 0.9, 0.9)] },
      action: { type: 'play-video', key: 'video-key' } });
  }
  if (mode === 'videoVariant' || mode === 'videoVariantScope') {
    const setScope = 'component-set:cs-menu';
    const hostBox = { x: 0, y: 0, w: 200, h: 80 };
    addModal({ id: 'open-menu', role: 'dropmenu', name: 'dropmenu/video-host', type: 'INSTANCE',
      box: hostBox, pageBox: hostBox, parentBox: hostBox });
    const variantNodes = [];
    const variantRoots = [];
    for (const value of ['off', 'on']) {
      const rootId = 'var-cs-menu-' + value;
      const rootBox = { x: 0, y: 0, w: 200, h: 80 };
      const root = {
        ...det, id: rootId, scope: setScope, type: 'COMPONENT', name: 'State=' + value, parentId: 'cs-menu',
        ancestorIds: ['cs-menu'], box: rootBox, parentBox: rootBox, pageBox: rootBox,
      };
      const playBox = { x: 20, y: 8, w: 80, h: 48 };
      const content = value === 'on'
        ? {
          ...det, id: 'play-on', scope: setScope, role: 'hot', name: 'hot/play-on', type: 'FRAME',
          parentId: rootId, ancestorIds: ['cs-menu', rootId], box: playBox, parentBox: playBox, pageBox: playBox,
          style: { fills: [solid(0.9, 0.9, 0.9)] },
          ...(mode === 'videoVariantScope' ? { action: { type: 'play-video', key: 'video-key' } } : {}),
        }
        : {
          ...det, id: 'menu-static-' + value, scope: setScope, role: 'panel', name: 'panel/menu-static', type: 'FRAME',
          parentId: rootId, ancestorIds: ['cs-menu', rootId], box: rootBox, parentBox: rootBox, pageBox: rootBox,
          style: { fills: [solid(0.4, 0.4, 0.4)] },
        };
      const nodes = [root, content];
      variantRoots.push({ id: rootId, name: 'State=' + value, nodes });
      variantNodes.push(...nodes);
      if (value === 'on' && mode === 'videoVariant') {
        modalNodes.push({
          ...det, id: 'Iopen-menu;play-on', scope: modalScope, role: 'hot', name: 'hot/play-source-on', type: 'FRAME',
          parentId: 'not-rendered', ancestorIds: ['modal-demo', 'open-menu'],
          box: playBox, pageBox: playBox, parentBox: playBox,
          style: { fills: [solid(0.9, 0.9, 0.9)] }, action: { type: 'play-video', key: 'video-key' },
        });
      }
    }
    modalNodes.__componentSet = {
      id: 'cs-menu', type: 'COMPONENT_SET', name: 'set/menu', box: { x: 0, y: 0, w: 100, h: 100 },
      variants: variantRoots,
      componentPropertyDefinitions: { State: { type: 'VARIANT', variantOptions: ['off', 'on'] } },
      nodes: variantNodes,
    };
    modalNodes.__relations = [{
      kind: 'instance-uses-variant', status: 'determined',
      from: { id: 'open-menu', scope: modalScope },
      to: { id: 'var-cs-menu-off', scope: setScope, componentSetId: 'cs-menu' },
    }];
  }

  addModal({ id: 'close-btn', role: 'btn', name: 'btn/close', label: 'Close', type: 'FRAME',
    box: panelCloseBox, pageBox: panelCloseBox, parentBox: panelCloseBox, style: { fills: [solid(0.9, 0.9, 0.9)] },
    action: { type: 'close-modal', targets: [{ id: 'modal-demo', scope: modalScope }] } });

  const inventory = {
    nodes: [section, opener],
    relations: modalNodes.__relations ?? [],
    attachments: {
      modals: [{ id: 'demo', nodes: modalNodes }],
      ...(modalNodes.__componentSet ? { componentSets: [modalNodes.__componentSet] } : {}),
    },
  };
  const built = buildPage({
    baseLanguage: 'cn', ends: ['mobile'], inventories: { mobile: inventory },
    manifest: { assets, fonts: [] }, pairing: {},
  });
  for (const item of assets) built.files[item.path] = ONE_PIXEL_PNG;
  return { built, assets };
}

function parseConfig(built) {
  const source = built.files['js/config.js'];
  const call = source.slice(source.indexOf('JSON.parse(') + 'JSON.parse('.length, source.lastIndexOf(');'));
  return JSON.parse(JSON.parse(call));
}

function writeBuilt(dir, built) {
  for (const [relPath, content] of Object.entries(built.files)) {
    const full = join(dir, relPath);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
}

function modalTrace(built) {
  return built.trace.nodes.find((node) => node.nodeId === 'modal-demo');
}

function planFor(built, trace) {
  const config = parseConfig(built);
  const meta = { baseLanguage: 'cn', ends: ['mobile'], nodes: built.trace.nodes, tabBindings: built.trace.tabBindings };
  const row = collectModalAcceptancePlan(meta, config).find((item) => item.modalId === trace.domId);
  assert.ok(row, '需要真实 modal plan 行');
  return { meta, config, row };
}

async function startSite(t, mode) {
  const fixture = makeFixture(mode);
  const built = fixture.built;
  const trace = modalTrace(built);
  const openerTrace = built.trace.nodes.find((node) => node.nodeId === 'open-panel');
  const dir = mkdtempSync(join(tmpdir(), 'onepage-330-' + mode + '-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeBuilt(dir, built);
  const server = createSafeStaticServer(dir);
  const origin = await server.listen();
  t.after(() => server.close());
  return { built, trace, openerTrace, origin, ...planFor(built, trace) };
}

async function openModal(browser, site, viewport, css = '') {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1, reducedMotion: 'reduce' });
  const page = await context.newPage();
  await page.goto(site.origin + '/cn.html', { waitUntil: 'load' });
  if (css) await page.addStyleTag({ content: css });
  await page.click('#' + site.openerTrace.domId);
  await page.locator('#' + site.trace.domId).waitFor({ state: 'visible', timeout: 3000 });
  return { context, page };
}

async function probeSite(browser, site, viewport, css = '') {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1, reducedMotion: 'reduce' });
  const page = await context.newPage();
  try {
    await page.goto(site.origin + '/cn.html', { waitUntil: 'load' });
    if (css) await page.addStyleTag({ content: css });
    const observation = await probeModalEntry(page, site.row, site.meta, viewport);
    return { observation, failures: judgeModalAcceptance(observation) };
  } finally {
    await context.close();
  }
}

test('#330 widthPanel 判定：等宽底图+角落关闭命中，窄图/窄框/视频/全屏不命中', () => {
  const hit = makeFixture('widthPanel');
  const hitModal = modalTrace(hit.built);
  assert.ok(hitModal.widthPanel, '等宽底图+角落关闭必须命中 widthPanel');
  const artTrace = hit.built.trace.nodes.find((node) => node.nodeId === 'art-bg');
  const closeTrace = hit.built.trace.nodes.find((node) => node.nodeId === 'close-btn');
  assert.equal(hitModal.widthPanel.artId, artTrace.domId);
  assert.equal(hitModal.widthPanel.frameWidth, 800);
  assert.equal(hitModal.widthPanel.frameHeight, 1440);
  assert.deepEqual(hitModal.widthPanel.artBox, { x: 0, y: 0, w: 800, h: 1440 });
  assert.deepEqual(hitModal.widthPanel.closeBox, closeBox);
  assert.equal(hitModal.widthPanel.closeId, closeTrace.domId);
  const html = hit.built.files['cn.html'];
  assert.match(html, /data-width-panel="1"/);
  assert.match(html, /data-width-panel-art="[^"]+"/);
  assert.match(html, /data-width-panel-frame-width="800"/);

  for (const [mode, nodeId] of [['skippedArt', 'art-skip'], ['unknownArt', 'art-unknown']]) {
    const skipped = makeFixture(mode);
    const skippedModal = modalTrace(skipped.built);
    const skippedRow = skipped.built.trace.nodes.find((node) => node.nodeId === nodeId);
    assert.ok(skippedModal.widthPanel, mode + ' 资产实绘层应命中 widthPanel');
    assert.ok(skippedRow.domId.endsWith('-art'));
    assert.equal(skippedModal.widthPanel.artId, skippedRow.domId, mode + ' 资产 artId 必须带 -art 后缀匹配实际 DOM');
    assert.ok(skipped.built.files['cn.html'].includes('id="' + skippedModal.widthPanel.artId + '"'));
  }

  const hiddenMulti = makeFixture('hiddenMulti');
  const hiddenModal = modalTrace(hiddenMulti.built);
  const visibleRow = hiddenMulti.built.trace.nodes.find((node) => node.nodeId === 'art-visible');
  assert.ok(hiddenModal.widthPanel, '多候选时应选择实际可见实绘层');
  assert.equal(hiddenModal.widthPanel.artId, visibleRow.domId, '隐藏祖先内更大面积底图不得压过实际可见层');

  for (const mode of ['narrow', 'narrowFrame', 'video', 'videoVariant', 'videoVariantScope', 'fullscreen']) {
    const fixture = makeFixture(mode);
    const trace = modalTrace(fixture.built);
    assert.equal(trace.widthPanel, undefined, mode + ' 不应命中 widthPanel');
    assert.equal(fixture.built.files['cn.html'].includes('data-width-panel='), false, mode + ' 不应带 widthPanel 标记');
    if (mode === 'videoVariant' || mode === 'videoVariantScope') {
      const config = parseConfig(fixture.built);
      const playTrace = fixture.built.trace.nodes.find((node) => node.nodeId === 'play-on');
      assert.ok(playTrace, mode + ' 需要实际渲染变体子层 play-on');
      assert.equal(config.actions[playTrace.domId]?.type, 'play-video',
        mode + ' 最终配置动作必须是实际解析出的 play-video: ' + JSON.stringify(config.actions[playTrace.domId]));
      assert.equal(Object.values(config.actions).filter((action) => action?.type === 'play-video').length, 1,
        mode + ' 最终配置应只有该有效 play-video 动作');
    }
  }
});

test('#330 judgeModalAcceptance 缺失 widthPanel 实测与关闭尺寸偏离均具名失败', () => {
  const base = {
    plan: { modalId: 'modal-demo' }, hit: true, openedModalId: 'modal-demo',
    layered: true, closeOwnSize: { layoutScale: 1, closeScale: 1, closeInsideLayout: false },
    close: { hasControl: true, closed: true, residual: { hidden: true, visible: false, locked: false } },
    escape: { closed: true, residual: { hidden: true, visible: false, locked: false } },
    backdropDismiss: { applicable: false, closed: true, residual: { hidden: true, visible: false, locked: false } },
    expectedFullscreen: false, fullscreen: false, backdrop: 'rgba(0, 0, 0, 0.6)', scrimAlpha: 0.6,
  };
  const expected = { artId: 'art-bg', frameWidth: 800, frameHeight: 1440, artBox: { x: 0, y: 0, w: 800, h: 1440 }, closeBox, closeId: 'close' };
  const missing = judgeModalAcceptance({ ...base, widthPanelExpected: expected, widthPanel: null });
  assert.ok(missing.includes('width-panel-missing'));
  const measured = {
    expected, domMarker: true, artPresent: true, artVisible: true,
    artRect: { left: 0, right: 430, top: 0, bottom: 774, width: 430, height: 774 },
    layoutRect: { left: 0, right: 430, top: 0, bottom: 774, width: 430, height: 774 },
    viewport: { width: 430, height: 540 },
    closePresent: true, closeRect: { x: 400, y: 40, width: 24, height: 24 },
    closeCenterError: { x: 0, y: 0 }, closeSizeError: { width: 0, height: 0 }, closeHit: true,
    scroll: { needed: true, max: 234, endTop: 234, maxReached: true, scrolled: true, bottomReachable: true, backTop: true },
  };
  assert.deepEqual(judgeModalAcceptance({ ...base, widthPanelExpected: expected, widthPanel: measured }), []);
  const sizeBad = judgeModalAcceptance({
    ...base, widthPanelExpected: expected,
    widthPanel: { ...measured, closeSizeError: { width: 12, height: 12 } },
  });
  assert.deepEqual(sizeBad, ['width-panel-close-size']);
});

test('#330 短宽 D08 分支小函数：仅命中行、固定 430x540、异常也关闭 context', async () => {
  const row = { end: 'mobile', openerDomId: 'opener', modalId: 'modal', languages: ['direct'] };
  const panel = { artId: 'art', frameWidth: 800, frameHeight: 1440, closeBox, closeId: 'close' };
  assert.equal(widthPanelShortViewportEligible(row, null, { width: 393, height: 852 }), false);
  assert.equal(widthPanelShortViewportEligible({ ...row, deferred: true }, panel, { width: 393, height: 852 }), false);
  assert.equal(widthPanelShortViewportEligible({ ...row, expectClosed: true }, panel, { width: 393, height: 852 }), false);
  assert.equal(widthPanelShortViewportEligible({ ...row, unreachableParent: true }, panel, { width: 393, height: 852 }), false);
  assert.equal(widthPanelShortViewportEligible({ ...row, openerDomId: null }, panel, { width: 393, height: 852 }), false);
  assert.equal(widthPanelShortViewportEligible(row, panel, { width: 430, height: 540 }), false);
  assert.equal(widthPanelShortViewportEligible(row, panel, { width: 393, height: 852 }), true);

  const calls = [];
  let closed = 0;
  const setup = async (viewport) => {
    calls.push(viewport);
    return { page: { id: 'short-page' }, context: { close: async () => { closed += 1; } } };
  };
  const probe = async (page, rowArg, viewport) => ({ pageId: page.id, row: rowArg, viewport });
  const skipped = await probeWidthPanelShortViewport({ row, panelMeta: null, viewport: { width: 393, height: 852 }, setup, probe });
  assert.deepEqual(skipped, []);
  assert.equal(calls.length, 0);
  const alreadyShort = await probeWidthPanelShortViewport({ row, panelMeta: panel, viewport: { width: 430, height: 540 }, setup, probe });
  assert.deepEqual(alreadyShort, []);
  assert.equal(calls.length, 0);
  const ran = await probeWidthPanelShortViewport({ row, panelMeta: panel, viewport: { width: 393, height: 852 }, setup, probe });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], WIDTH_PANEL_SHORT_VIEWPORT);
  assert.deepEqual(calls[0], { width: 430, height: 540 });
  assert.equal(closed, 1);
  assert.equal(ran.length, 1);
  assert.equal(ran[0].observation.pageId, 'short-page');
  assert.deepEqual(ran[0].observation.viewport, { width: 430, height: 540 });
  closed = 0;
  await assert.rejects(() => probeWidthPanelShortViewport({
    row, panelMeta: panel, viewport: { width: 393, height: 852 }, setup,
    probe: async () => { throw new Error('probe-failed'); },
  }), /probe-failed/);
  assert.equal(closed, 1, 'probe 抛错也必须关闭短宽 context');
});

test('#330 合成 buildPage + Chromium：短宽移动视口宽度面板贴合/关闭尺寸对齐/滚动可达/重开 resize', { skip: skipWithoutPlaywright() }, async (t) => {
  const { browser } = await launchChromium();
  t.after(() => browser.close());
  const site = await startSite(t, 'widthPanel');
  const { built, trace } = site;
  const bottomTrace = built.trace.nodes.find((node) => node.nodeId === 'bottom-btn');
  const panel = trace.widthPanel;

  const measure = (page) => page.evaluate(({ modalId, panelId, closeId, panelBox, frameWidth }) => {
    const modal = document.getElementById(modalId);
    const layout = modal.querySelector('.overlay-layout');
    const content = modal.querySelector('.overlay-content');
    const artHost = document.getElementById(panelId);
    const image = artHost.tagName === 'IMG' ? artHost : artHost.querySelector('img');
    const close = document.getElementById(closeId);
    const layoutBox = layout.getBoundingClientRect();
    const artBox = image.getBoundingClientRect();
    const closeBoxNow = close.getBoundingClientRect();
    const ratio = layoutBox.width / frameWidth;
    const expectedX = layoutBox.left + (panelBox.x + panelBox.w / 2) * ratio;
    const expectedY = layoutBox.top + (panelBox.y + panelBox.h / 2) * ratio;
    const actualX = closeBoxNow.left + closeBoxNow.width / 2;
    const actualY = closeBoxNow.top + closeBoxNow.height / 2;
    const rootFont = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const expectedCloseWidth = panelBox.w * rootFont / 200;
    const expectedCloseHeight = panelBox.h * rootFont / 200;
    return {
      viewportWidth: innerWidth, viewportHeight: innerHeight,
      artLeft: artBox.left, artRight: artBox.right,
      layoutLeft: layoutBox.left, layoutRight: layoutBox.right,
      layoutHeight: layoutBox.height,
      closeErrorX: Math.abs(actualX - expectedX), closeErrorY: Math.abs(actualY - expectedY),
      closeSizeErrorW: Math.abs(closeBoxNow.width - expectedCloseWidth),
      closeSizeErrorH: Math.abs(closeBoxNow.height - expectedCloseHeight),
      closeHit: close.contains(document.elementFromPoint(actualX, actualY)),
      zoom: Number(getComputedStyle(layout).zoom) || 1,
      scrollTop: content.scrollTop, scrollHeight: content.scrollHeight, clientHeight: content.clientHeight,
      open: !modal.hidden,
    };
  }, { modalId: trace.domId, panelId: panel.artId, closeId: panel.closeId, panelBox: panel.closeBox, frameWidth: panel.frameWidth });

  for (const [width, height] of [[430, 540], [393, 852], [800, 1440]]) {
    const { context, page } = await openModal(browser, site, { width, height });
    try {
      const fact = await measure(page);
      assert.ok(Math.abs(fact.artLeft) <= 2 && Math.abs(fact.artRight - width) <= 2, `${width}x${height} 底图左右边缝应 <=2: ${JSON.stringify(fact)}`);
      assert.ok(Math.abs(fact.layoutLeft) <= 2 && Math.abs(fact.layoutRight - width) <= 2, `${width}x${height} layout 应撑满宽度: ${JSON.stringify(fact)}`);
      assert.ok(fact.closeErrorX <= 2 && fact.closeErrorY <= 2 && fact.closeHit, `${width}x${height} 关闭中心应对齐且可点: ${JSON.stringify(fact)}`);
      assert.ok(fact.closeSizeErrorW <= 1 && fact.closeSizeErrorH <= 1, `${width}x${height} 关闭尺寸应保持设计closeBox*根字号/200: ${JSON.stringify(fact)}`);

      const scrolled = await page.evaluate(({ modalId, closeId, bottomId }) => {
        const modal = document.getElementById(modalId);
        const content = modal.querySelector('.overlay-content');
        const close = document.getElementById(closeId);
        const bottom = document.getElementById(bottomId);
        content.scrollTop = content.scrollHeight;
        const endTop = content.scrollTop;
        const bottomBox = bottom.getBoundingClientRect();
        const bottomHit = bottom.contains(document.elementFromPoint(
          Math.min(innerWidth - 1, Math.max(1, bottomBox.left + bottomBox.width / 2)),
          Math.min(innerHeight - 1, Math.max(1, bottomBox.top + bottomBox.height / 2))));
        const closeBoxNow = close.getBoundingClientRect();
        const closeVisible = closeBoxNow.top >= -1 && closeBoxNow.bottom <= innerHeight + 1
          && close.contains(document.elementFromPoint(closeBoxNow.left + closeBoxNow.width / 2, closeBoxNow.top + closeBoxNow.height / 2));
        content.scrollTop = 0;
        return { endTop, needed: content.scrollHeight > content.clientHeight + 1,
          bottomInView: bottomBox.top >= -2 && bottomBox.bottom <= innerHeight + 2, bottomHit,
          closeVisible, backTop: content.scrollTop, open: !modal.hidden };
      }, { modalId: trace.domId, closeId: panel.closeId, bottomId: bottomTrace.domId });
      assert.equal(scrolled.open, true, '滚动不得误关弹窗');
      assert.ok(scrolled.bottomInView && scrolled.bottomHit, `${width}x${height} 滚到底底部控件应可达: ${JSON.stringify(scrolled)}`);
      assert.ok(scrolled.closeVisible, `${width}x${height} 滚动时关闭按钮应留在可视区可点`);
      if (scrolled.needed) assert.ok(scrolled.endTop > 0, `${width}x${height} 内容应能向下滚动`);
      assert.ok(scrolled.backTop <= 0.5, `${width}x${height} 应能回到顶部`);

      if (width === 430) {
        await page.mouse.move(width / 2, height / 2);
        await page.mouse.wheel(0, 900);
        await page.waitForTimeout(80);
        const wheel = await page.evaluate((modalId) => {
          const modal = document.getElementById(modalId);
          const content = modal.querySelector('.overlay-content');
          const top = content.scrollTop;
          content.scrollTop = 0;
          return { top, open: !modal.hidden };
        }, trace.domId);
        assert.equal(wheel.open, true, '滚轮滚动不得误关弹窗');
        assert.ok(wheel.top > 0, '真实滚轮应能滚动宽度面板内容');
      }

      await page.click('#' + panel.closeId);
      await page.locator('#' + trace.domId).waitFor({ state: 'hidden', timeout: 3000 });
      await page.click('#' + site.openerTrace.domId);
      await page.locator('#' + trace.domId).waitFor({ state: 'visible', timeout: 3000 });
      const reopened = await page.evaluate((modalId) => document.getElementById(modalId).querySelector('.overlay-content').scrollTop, trace.domId);
      assert.ok(reopened <= 0.5, '重开应归顶');

      if (width === 430) {
        await page.setViewportSize({ width: 393, height: 852 });
        await page.waitForTimeout(80);
        const resized = await measure(page);
        assert.equal(resized.open, true, 'resize 不应关掉弹窗');
        assert.ok(Math.abs(resized.artLeft) <= 2 && Math.abs(resized.artRight - 393) <= 2, 'resize 后底图应重新贴合: ' + JSON.stringify(resized));
        assert.ok(Math.abs(resized.layoutLeft) <= 2 && Math.abs(resized.layoutRight - 393) <= 2, 'resize 后 layout 应重新贴合');
        assert.ok(resized.closeErrorX <= 2 && resized.closeErrorY <= 2 && resized.closeHit, 'resize 后关闭中心应重新对齐');
        assert.ok(resized.closeSizeErrorW <= 1 && resized.closeSizeErrorH <= 1, 'resize 后关闭尺寸仍保持原尺寸');
      }
    } finally {
      await context.close();
    }
  }

  // 真实 probeModalEntry + judgeModalAcceptance：430x540 底部按钮、393x852 正常页、无控件长图。
  const base430 = await probeSite(browser, site, { width: 430, height: 540 });
  assert.deepEqual(base430.failures, []);
  assert.equal(base430.observation.widthPanel.scroll.controlCount, 1);
  assert.ok(base430.observation.widthPanel.closeSizeError.width <= 1 && base430.observation.widthPanel.closeSizeError.height <= 1);
  const base393 = await probeSite(browser, site, { width: 393, height: 852 });
  assert.deepEqual(base393.failures, []);

  const noControlsSite = await startSite(t, 'noControls');
  const noControls = await probeSite(browser, noControlsSite, { width: 430, height: 540 });
  assert.deepEqual(noControls.failures, []);
  assert.equal(noControls.observation.widthPanel.scroll.controlCount, 0);
  assert.equal(noControls.observation.widthPanel.scroll.maxReached, true);
  assert.equal(noControls.observation.widthPanel.scroll.bottomReachable, true);

  const skippedSite = await startSite(t, 'skippedArt');
  const skippedProbe = await probeSite(browser, skippedSite, { width: 430, height: 540 });
  assert.deepEqual(skippedProbe.failures, [], 'skipped 资产实绘 DOM 应按 -art 命中并通过实测');
  assert.ok(skippedProbe.observation.widthPanel.artId.endsWith('-art'));
  const skippedExists = await (async () => {
    const { context, page } = await openModal(browser, skippedSite, { width: 430, height: 540 });
    try {
      return await page.evaluate(({ modalId, artId }) => {
        const host = document.getElementById(artId);
        const image = host?.tagName === 'IMG' ? host : host?.querySelector('img');
        const box = image?.getBoundingClientRect();
        return { inModal: Boolean(host && document.getElementById(modalId).contains(host)), image: Boolean(image && box && box.width > 0) };
      }, { modalId: skippedSite.trace.domId, artId: skippedSite.trace.widthPanel.artId });
    } finally {
      await context.close();
    }
  })();
  assert.deepEqual(skippedExists, { inModal: true, image: true });

  const hiddenControl = await probeSite(browser, site, { width: 430, height: 540 }, '#' + bottomTrace.domId + '{display:none!important}');
  assert.deepEqual(hiddenControl.failures, []);
  assert.equal(hiddenControl.observation.widthPanel.scroll.controlCount, 0, '隐藏控件不得计入末控件');

  const bottomGapSite = await startSite(t, 'bottomGap');
  const bottomGap = await probeSite(browser, bottomGapSite, { width: 430, height: 540 });
  assert.deepEqual(bottomGap.failures, [], '底边留白大时控件应滚到可见位置验证，不要求最大scrollTop时仍可见');
  assert.equal(bottomGap.observation.widthPanel.scroll.controlCount, 1);
  assert.equal(bottomGap.observation.widthPanel.scroll.bottomReachable, true);

  // 负向注入：每次先验证基线为 []，再断言新增具名失败。
  const injections = [
    { name: '缩窄', css: '[data-width-panel] .overlay-layout{width:50%!important;zoom:0.5!important}', expected: 'width-panel-layout-offset' },
    { name: '移走关闭', css: '[data-width-panel]>[data-dialog-close]{left:4px!important;top:4px!important;right:auto!important;transform:none!important}', expected: 'width-panel-close-offset' },
    { name: '不可滚动', css: '[data-width-panel]>.overlay-content{overflow:visible!important;max-height:none!important}', expected: 'width-panel-scroll' },
    { name: '透明底图', css: '[data-width-panel-art]{opacity:0!important}', expected: 'width-panel-art-missing' },
    { name: '错误关闭尺寸', css: '[data-width-panel]>[data-dialog-close]{zoom:1.5!important}', expected: 'width-panel-close-size' },
  ];
  for (const injection of injections) {
    const baseline = await probeSite(browser, site, { width: 430, height: 540 });
    assert.deepEqual(baseline.failures, [], injection.name + ' 注入前基线必须为 []');
    const injected = await probeSite(browser, site, { width: 430, height: 540 }, injection.css);
    assert.ok(injected.failures.includes(injection.expected),
      injection.name + ' 应返回 ' + injection.expected + '，实际: ' + JSON.stringify(injected.failures));
  }
});

test('#330 反例真实点击：窄图/窄框弹窗在短宽视口仍按原窄宽渲染且不带宽度面板分支', { skip: skipWithoutPlaywright() }, async (t) => {
  const { browser } = await launchChromium();
  t.after(() => browser.close());
  const narrow = await startSite(t, 'narrow');
  const narrowFrame = await startSite(t, 'narrowFrame');
  for (const [site, expectedWidth] of [[narrow, 300], [narrowFrame, 150]]) {
    const { context, page } = await openModal(browser, site, { width: 430, height: 540 });
    try {
      const fact = await page.evaluate((modalId) => {
        const modal = document.getElementById(modalId);
        const layout = modal.querySelector('.overlay-layout');
        const box = layout.getBoundingClientRect();
        return { width: box.width, hasPanel: modal.hasAttribute('data-width-panel'), zoom: getComputedStyle(layout).zoom };
      }, site.trace.domId);
      assert.equal(fact.hasPanel, false);
      assert.ok(Math.abs(fact.width - expectedWidth) <= 2,
        '反例应按稿缩放为 ' + expectedWidth + 'px 窄宽，不被撑宽: ' + JSON.stringify(fact));
    } finally {
      await context.close();
    }
  }
});

test('#330 嵌套弹层关闭恢复父宽度面板：保留父滚动位置并恢复单次监听', { skip: skipWithoutPlaywright() }, async (t) => {
  const { browser } = await launchChromium();
  t.after(() => browser.close());
  const site = await startSite(t, 'widthPanel');
  const { context, page } = await openModal(browser, site, { width: 430, height: 540 });
  t.after(() => context.close());
  const modalId = site.trace.domId;
  const closeId = site.trace.widthPanel.closeId;
  await page.evaluate(({ modalId }) => {
    const parent = document.getElementById(modalId);
    const nested = document.createElement('div');
    nested.id = 'nested-modal';
    nested.className = 'overlay';
    nested.setAttribute('data-overlay', '');
    nested.setAttribute('data-dismiss-backdrop', '');
    nested.hidden = true;
    nested.inert = true;
    nested.style.zIndex = '60';
    nested.innerHTML = '<div class="overlay-content"><div class="overlay-layout"><div class="module" style="width:400px;height:300px;background:#334466"></div></div></div>';
    parent.appendChild(nested);
    const opener = document.createElement('button');
    opener.id = 'nested-open';
    opener.type = 'button';
    opener.setAttribute('data-action', '');
    opener.textContent = 'OpenNested';
    opener.style.cssText = 'position:absolute;left:20px;top:20px;z-index:20;width:120px;height:40px';
    parent.appendChild(opener);
    window.OnePageConfig.actions['nested-open'] = { type: 'open-modal', targets: ['nested-modal'] };
  }, { modalId });
  const closeCenterError = () => page.evaluate(({ modalId, closeId }) => {
    const modal = document.getElementById(modalId);
    const layout = modal.querySelector('.overlay-layout').getBoundingClientRect();
    const close = document.getElementById(closeId).getBoundingClientRect();
    const box = window.__closeBox || null;
    return { x: close.left + close.width / 2 - layout.left, y: close.top + close.height / 2, layoutTop: layout.top,
      closeTop: close.top, visible: !modal.hidden };
  }, { modalId, closeId });

  for (let round = 0; round < 2; round += 1) {
    const scrollBefore = await page.evaluate((modalId) => {
      const content = document.getElementById(modalId).querySelector('.overlay-content');
      content.scrollTop = 180;
      return content.scrollTop;
    }, modalId);
    assert.ok(scrollBefore > 100);
    await page.click('#nested-open');
    await page.locator('#nested-modal').waitFor({ state: 'visible', timeout: 3000 });
    const during = await page.evaluate((modalId) => {
      const parent = document.getElementById(modalId);
      return { parentOpen: !parent.hidden, scroll: parent.querySelector('.overlay-content').scrollTop };
    }, modalId);
    assert.equal(during.parentOpen, true, '嵌套弹层打开时父层保持打开');
    assert.equal(during.scroll, scrollBefore, '打开嵌套弹层不得重置父滚动位置');
    await page.keyboard.press('Escape');
    await page.locator('#nested-modal').waitFor({ state: 'hidden', timeout: 3000 });
    const restored = await page.evaluate((modalId) => {
      const parent = document.getElementById(modalId);
      return { parentOpen: !parent.hidden, scroll: parent.querySelector('.overlay-content').scrollTop };
    }, modalId);
    assert.equal(restored.parentOpen, true, '关闭嵌套后应恢复父弹窗');
    assert.equal(restored.scroll, scrollBefore, '关闭嵌套后应保留父滚动位置');
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const synced = await page.evaluate(({ modalId, closeId }) => {
      const modal = document.getElementById(modalId);
      const close = document.getElementById(closeId);
      const layoutBox = modal.querySelector('.overlay-layout').getBoundingClientRect();
      const closeBoxNow = close.getBoundingClientRect();
      const panelBox = modal.dataset.widthPanelCloseBox.split(',').map(Number);
      const frameWidth = Number(modal.dataset.widthPanelFrameWidth);
      const ratio = innerWidth / frameWidth;
      const rawY = layoutBox.top + (panelBox[1] + panelBox[3] / 2) * ratio - closeBoxNow.height / 2;
      const expectedY = Math.min(Math.max(rawY, 0), Math.max(0, innerHeight - closeBoxNow.height));
      const actualX = closeBoxNow.left + closeBoxNow.width / 2;
      const actualY = closeBoxNow.top + closeBoxNow.height / 2;
      const hit = close.contains(document.elementFromPoint(actualX, actualY));
      const content = modal.querySelector('.overlay-content');
      content.scrollTop = 0;
      return { errorY: Math.abs(closeBoxNow.top - expectedY), hit, clampTop: closeBoxNow.top >= -1 };
    }, { modalId, closeId });
    assert.ok(synced.clampTop && synced.errorY <= 2 && synced.hit,
      '恢复父弹窗后关闭按钮应重新同步、钳在可视区并保持可点: ' + JSON.stringify(synced));
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const topAligned = await page.evaluate(({ modalId, closeId }) => {
      const modal = document.getElementById(modalId);
      const layoutBox = modal.querySelector('.overlay-layout').getBoundingClientRect();
      const closeBoxNow = document.getElementById(closeId).getBoundingClientRect();
      const panelBox = modal.dataset.widthPanelCloseBox.split(',').map(Number);
      const frameWidth = Number(modal.dataset.widthPanelFrameWidth);
      const ratio = innerWidth / frameWidth;
      const expectedX = (panelBox[0] + panelBox[2] / 2) * ratio;
      const expectedY = layoutBox.top + (panelBox[1] + panelBox[3] / 2) * ratio;
      const actualX = closeBoxNow.left + closeBoxNow.width / 2;
      const actualY = closeBoxNow.top + closeBoxNow.height / 2;
      return { errorX: Math.abs(actualX - expectedX), errorY: Math.abs(actualY - expectedY),
        scroll: modal.querySelector('.overlay-content').scrollTop };
    }, { modalId, closeId });
    assert.ok(topAligned.scroll <= 0.5 && topAligned.errorX <= 2 && topAligned.errorY <= 2,
      '恢复监听后滚动回顶应即时同步关闭按钮: ' + JSON.stringify(topAligned));
  }
});
