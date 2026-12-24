import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { createSafeStaticServer } from '../../stop1-figma-pixel/tool/src/safe-server.mjs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { skipWithoutPlaywright } from './helpers/env.mjs';
import { buildPage } from '../src/c-page-render.mjs';
import { probeModalEntry } from '../src/c-check/browser-audit.mjs';
import { collectModalAcceptancePlan, judgeModalAcceptance } from '../src/c-check/overlay-reference.mjs';

// issue #330: synthetic fixtures only. No real projects, paths, Figma ids, or business names.
const stage = { x: 0, y: 0, w: 800, h: 1440 };
const det = { status: 'determined', visible: true, designVisible: true };
const closeBox = { x: 700, y: 40, w: 64, h: 64 };
const solid = (r, g, b) => ({ type: 'SOLID', color: { r, g, b, a: 1 }, opacity: 1, visible: true });

const ONE_PIXEL_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

function makeFixture(mode) {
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
    parentId: null, ancestorIds: [], box: stage, pageBox: stage, parentBox: stage,
    ...(mode === 'fullscreen' ? { style: { fills: [solid(0.04, 0.04, 0.06)] } } : {}),
  };
  modalNodes.push(modal);
  const addModal = (node) => {
    const full = { ...det, scope: modalScope, parentId: 'modal-demo', ancestorIds: ['modal-demo'], type: 'FRAME', ...node };
    modalNodes.push(full);
    return full;
  };
  const addAsset = (id, path, box) => assets.push({ end: 'mobile', nodeId: id, path, box, width: 100, height: 100 });

  if (mode === 'widthPanel' || mode === 'video' || mode === 'fullscreen') {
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
  }

  if (mode === 'widthPanel' || mode === 'video' || mode === 'fullscreen') {
    const bottomBox = { x: 240, y: 1320, w: 320, h: 72 };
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

  addModal({ id: 'close-btn', role: 'btn', name: 'btn/close', label: 'Close', type: 'FRAME',
    box: closeBox, pageBox: closeBox, parentBox: closeBox, style: { fills: [solid(0.9, 0.9, 0.9)] },
    action: { type: 'close-modal', targets: [{ id: 'modal-demo', scope: modalScope }] } });

  const inventory = {
    nodes: [section, opener],
    relations: [],
    attachments: { modals: [{ id: 'demo', nodes: modalNodes }] },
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

test('#330 widthPanel 判定：等宽底图+角落关闭命中，窄图/视频/全屏不命中', () => {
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

  for (const mode of ['narrow', 'video', 'fullscreen']) {
    const fixture = makeFixture(mode);
    const trace = modalTrace(fixture.built);
    assert.equal(trace.widthPanel, undefined, mode + ' 不应命中 widthPanel');
    assert.equal(fixture.built.files['cn.html'].includes('data-width-panel='), false, mode + ' 不应带 widthPanel 标记');
  }
});

test('#330 judgeModalAcceptance 缺失 widthPanel 实测必须具名失败', () => {
  const base = {
    plan: { modalId: 'modal-demo' }, hit: true, openedModalId: 'modal-demo',
    layered: true, closeOwnSize: { layoutScale: 1, closeScale: 1, closeInsideLayout: false },
    close: { hasControl: true, closed: true, residual: { hidden: true, visible: false, locked: false } },
    escape: { closed: true, residual: { hidden: true, visible: false, locked: false } },
    backdropDismiss: { applicable: false, closed: true, residual: { hidden: true, visible: false, locked: false } },
    expectedFullscreen: false, fullscreen: false, backdrop: 'rgba(0, 0, 0, 0.6)', scrimAlpha: 0.6,
  };
  const failures = judgeModalAcceptance({
    ...base,
    widthPanelExpected: { artId: 'art-bg', frameWidth: 800, frameHeight: 1440, artBox: { x: 0, y: 0, w: 800, h: 1440 }, closeBox, closeId: 'close' },
    widthPanel: null,
  });
  assert.ok(failures.includes('width-panel-missing'));
});

test('#330 合成 buildPage + Chromium：短宽移动视口宽度面板贴合/关闭对齐/滚动可达/重开 resize', { skip: skipWithoutPlaywright() }, async (t) => {
  const { built } = makeFixture('widthPanel');
  const trace = modalTrace(built);
  const openerTrace = built.trace.nodes.find((node) => node.nodeId === 'open-panel');
  const bottomTrace = built.trace.nodes.find((node) => node.nodeId === 'bottom-btn');
  const panel = trace.widthPanel;
  const dir = mkdtempSync(join(tmpdir(), 'onepage-330-panel-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeBuilt(dir, built);
  const server = createSafeStaticServer(dir);
  const origin = await server.listen();
  t.after(() => server.close());
  const { browser } = await launchChromium();
  t.after(() => browser.close());

  const measure = (page) => page.evaluate(({ modalId, panelId, closeId, bottomId, panelBox, frameWidth }) => {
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
    const hit = close.contains(document.elementFromPoint(actualX, actualY));
    const bottom = document.getElementById(bottomId);
    return {
      viewportWidth: innerWidth, viewportHeight: innerHeight,
      artLeft: artBox.left, artRight: artBox.right,
      layoutLeft: layoutBox.left, layoutRight: layoutBox.right,
      layoutHeight: layoutBox.height,
      closeErrorX: Math.abs(actualX - expectedX), closeErrorY: Math.abs(actualY - expectedY), closeHit: hit,
      zoom: Number(getComputedStyle(layout).zoom) || 1,
      scrollTop: content.scrollTop, scrollHeight: content.scrollHeight, clientHeight: content.clientHeight,
      open: !modal.hidden,
      bottomId: bottom.id,
    };
  }, { modalId: trace.domId, panelId: panel.artId, closeId: panel.closeId, bottomId: bottomTrace.domId,
    panelBox: panel.closeBox, frameWidth: panel.frameWidth });

  for (const [width, height] of [[430, 540], [393, 852], [800, 1440]]) {
    const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
    const page = await context.newPage();
    await page.goto(origin + '/cn.html', { waitUntil: 'load' });
    await page.click('#' + openerTrace.domId);
    await page.locator('#' + trace.domId).waitFor({ state: 'visible', timeout: 3000 });
    const fact = await measure(page);
    assert.ok(Math.abs(fact.artLeft) <= 2 && Math.abs(fact.artRight - width) <= 2, `${width}x${height} 底图左右边缝应 <=2: ${JSON.stringify(fact)}`);
    assert.ok(Math.abs(fact.layoutLeft) <= 2 && Math.abs(fact.layoutRight - width) <= 2, `${width}x${height} layout 应撑满宽度: ${JSON.stringify(fact)}`);
    assert.ok(fact.closeErrorX <= 2 && fact.closeErrorY <= 2 && fact.closeHit, `${width}x${height} 关闭中心应对齐且可点: ${JSON.stringify(fact)}`);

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
    await page.click('#' + openerTrace.domId);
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
    }
    await context.close();
  }

  // 负向注入：缩窄 / 移走关闭 / 不可滚动，D08 必须给出具名失败。
  const config = parseConfig(built);
  const meta = { baseLanguage: 'cn', ends: ['mobile'], nodes: built.trace.nodes, tabBindings: built.trace.tabBindings };
  const row = collectModalAcceptancePlan(meta, config).find((item) => item.modalId === trace.domId);
  assert.ok(row, '需要真实 modal plan 行');
  const injections = [
    { name: '缩窄', css: '[data-width-panel] .overlay-layout{width:50%!important;zoom:0.5!important}', expected: 'width-panel-layout-offset' },
    { name: '移走关闭', css: '[data-width-panel]>[data-dialog-close]{left:4px!important;top:4px!important;right:auto!important;transform:none!important}', expected: 'width-panel-close-offset' },
    { name: '不可滚动', css: '[data-width-panel]>.overlay-content{overflow:visible!important;max-height:none!important}', expected: 'width-panel-scroll' },
  ];
  for (const injection of injections) {
    const context = await browser.newContext({ viewport: { width: 430, height: 540 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
    const page = await context.newPage();
    await page.goto(origin + '/cn.html', { waitUntil: 'load' });
    await page.addStyleTag({ content: injection.css });
    const observation = await probeModalEntry(page, row, meta, { width: 430, height: 540 });
    const failures = judgeModalAcceptance(observation);
    assert.ok(failures.includes(injection.expected), injection.name + ' 应返回 ' + injection.expected + '，实际: ' + JSON.stringify(failures));
    await context.close();
  }
});

test('#330 反例真实点击：窄图弹窗在短宽视口仍按原窄宽渲染且不带宽度面板分支', { skip: skipWithoutPlaywright() }, async (t) => {
  const { built } = makeFixture('narrow');
  const trace = modalTrace(built);
  const openerTrace = built.trace.nodes.find((node) => node.nodeId === 'open-panel');
  assert.equal(trace.widthPanel, undefined);
  const dir = mkdtempSync(join(tmpdir(), 'onepage-330-narrow-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeBuilt(dir, built);
  const server = createSafeStaticServer(dir);
  const origin = await server.listen();
  t.after(() => server.close());
  const { browser } = await launchChromium();
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 430, height: 540 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
  t.after(() => context.close());
  const page = await context.newPage();
  await page.goto(origin + '/cn.html', { waitUntil: 'load' });
  await page.click('#' + openerTrace.domId);
  await page.locator('#' + trace.domId).waitFor({ state: 'visible', timeout: 3000 });
  const fact = await page.evaluate((modalId) => {
    const modal = document.getElementById(modalId);
    const layout = modal.querySelector('.overlay-layout');
    const box = layout.getBoundingClientRect();
    return { width: box.width, hasPanel: modal.hasAttribute('data-width-panel'), zoom: getComputedStyle(layout).zoom };
  }, trace.domId);
  assert.equal(fact.hasPanel, false);
  assert.ok(Math.abs(fact.width - 300) <= 2, '窄图弹窗应按稿缩放为 300px 窄宽，不被撑宽: ' + JSON.stringify(fact));
});
