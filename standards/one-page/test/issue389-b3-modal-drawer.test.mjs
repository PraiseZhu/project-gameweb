// SC-B3 / #389-B3 回归：居中弹窗 min(w,h) 等比缩放（只缩不放）、
// 3280×863 超宽弹窗底图横向铺满自然裁切无硬切边、右侧抽屉贴右（<=1px）及超容差反例。
// 通用合成夹具与合成纯色 PNG，零业务词、零真实链接与节点 ID。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import zlib from 'node:zlib';
import { buildPage } from '../src/c-page-render.mjs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { combineSkip, ensureTmpDir, loadPngClass, skipWithoutPlaywright, skipWithoutPngjs } from './helpers/env.mjs';

const DRAWER_TOLERANCE_PX = 1;

function solidPng(width, height, rgba) {
  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      raw.set(rgba, y * stride + 1 + x * 4);
    }
  }
  const chunk = (type, data) => {
    const head = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    const name = Buffer.from(type, 'ascii');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(Buffer.concat([name, data])) >>> 0);
    return Buffer.concat([head, name, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function assertIsolatedChild(parent, child) {
  const parentReal = realpathSync(parent);
  const childReal = realpathSync(child);
  assert.ok(parentReal.length > 1 && dirname(parentReal) !== parentReal, '隔离父目录不得是根目录：' + parentReal);
  assert.ok(childReal !== parentReal, '清理目标不得等于隔离父目录：' + childReal);
  assert.ok(childReal.startsWith(parentReal + sep), '清理目标必须位于自建隔离目录内：' + childReal);
  assert.ok(childReal.length > parentReal.length + 1, '清理目标必须严格深于父目录：' + childReal);
  assert.equal(lstatSync(child).isSymbolicLink(), false, '清理目标自身不得是符号链接：' + child);
  return childReal;
}

function createIsolated(prefix) {
  const base = ensureTmpDir(prefix);
  const root = mkdtempSync(join(base, 't'));
  const resolved = realpathSync(root);
  assertIsolatedChild(base, root);
  return { base, root: resolved };
}

function cleanupIsolated(parent, child) {
  if (!existsSync(child)) return;
  const resolved = assertIsolatedChild(parent, child);
  assert.ok(resolved.startsWith(realpathSync(parent) + sep));
  rmSync(resolved, { recursive: true, force: true });
}

function addNode(nodes, node) {
  const full = { scope: 'page', status: 'determined', type: 'FRAME', ancestorIds: [], ...node };
  nodes.push(full);
  return full;
}

function addAsset(assets, end, nodeId, path, box) {
  assets.push({ end, nodeId, path, box, width: 2, height: 2 });
}

function box(x, y, w, h) {
  return { x, y, w, h };
}

function pcFixture() {
  const W = 3840, H = 2140;
  const stage = box(0, 0, W, H);
  const nodes = [];
  const assets = [];
  addNode(nodes, { id: 'sec-pc', role: 'sec', label: '1', name: 'sec/1', parentId: null, box: stage, parentBox: stage, pageBox: stage });

  const trigger = (id, index) => addNode(nodes, {
    id: 'open-' + id, role: 'btn', name: 'btn/open-' + id, label: 'open-' + id,
    parentId: 'sec-pc', ancestorIds: ['sec-pc'],
    box: box(120 + index * 360, 1900, 300, 90), parentBox: box(120 + index * 360, 1900, 300, 90),
    pageBox: box(120 + index * 360, 1900, 300, 90),
    action: { type: 'open-modal', targets: [{ id, scope: 'page' }] },
  });

  const addImage = (modalBox, id, relative, assetPath) => {
    const absolute = box(modalBox.x + relative.x, modalBox.y + relative.y, relative.w, relative.h);
    addNode(nodes, {
      id, role: 'img', name: 'img/' + id, type: 'RECTANGLE', parentId: modalBox.id, ancestorIds: [modalBox.id],
      box: absolute, parentBox: relative, pageBox: absolute,
    });
    addAsset(assets, 'pc', id, assetPath, absolute);
  };

  // 居中弹窗：设计框 4200×2600（大于舞台，宽/高都会触发只缩不放的 min(w,h)），
  // 内部含居中主图与右贴插图，用来反证“居中弹窗不得被误判成右侧抽屉”。
  const centerFrame = box(-180, -230, 4200, 2600);
  addNode(nodes, { id: 'modal-center', role: 'modal', name: 'modal/center', parentId: null, box: centerFrame, parentBox: centerFrame, pageBox: centerFrame });
  addImage({ ...centerFrame, id: 'modal-center' }, 'center-art', box(1400, 850, 1400, 900), 'assets/centered.png');
  addImage({ ...centerFrame, id: 'modal-center' }, 'center-right-art', box(3500, 600, 700, 1400), 'assets/centered.png');
  trigger('modal-center', 0);

  // 超宽底图弹窗：底图左右各超出弹窗框，需按视口独立铺满并自然裁切。
  const wideFrame = box(920, 370, 2000, 1400);
  addNode(nodes, { id: 'modal-ultrawide', role: 'modal', name: 'modal/ultrawide', parentId: null, box: wideFrame, parentBox: wideFrame, pageBox: wideFrame });
  addImage({ ...wideFrame, id: 'modal-ultrawide' }, 'bleed-art', box(-600, 0, 3600, 1400), 'assets/bleed.png');
  trigger('modal-ultrawide', 1);

  // 右侧抽屉：弹窗框本身窄于舞台且贴舞台右边。
  const drawerFrame = box(W - 1200, 200, 1200, 1600);
  addNode(nodes, { id: 'modal-drawer', role: 'modal', name: 'modal/drawer', parentId: null, box: drawerFrame, parentBox: drawerFrame, pageBox: drawerFrame });
  addImage({ ...drawerFrame, id: 'modal-drawer' }, 'drawer-art', box(0, 0, 1200, 1600), 'assets/panel.png');
  trigger('modal-drawer', 2);

  // 透明全舞台弹窗：唯一可见内容为右贴面板，需按右侧抽屉贴视口右边。
  const panelStage = box(0, 0, W, H);
  addNode(nodes, { id: 'modal-panel', role: 'modal', name: 'modal/panel', parentId: null, box: panelStage, parentBox: panelStage, pageBox: panelStage });
  addImage({ ...panelStage, id: 'modal-panel' }, 'panel-art', box(2688, 0, 1152, 1926), 'assets/panel.png');
  trigger('modal-panel', 3);

  return { inventory: { nodes, attachments: { componentSets: [], modals: [] }, relations: [], fonts: { resources: {} } }, assets };
}

function mobileFixture() {
  const W = 750, H = 1430;
  const stage = box(0, 0, W, H);
  const nodes = [];
  const assets = [];
  addNode(nodes, { id: 'sec-mobile', role: 'sec', label: '1', name: 'sec/1', parentId: null, box: stage, parentBox: stage, pageBox: stage });
  addNode(nodes, {
    id: 'open-modal-drawer-mobile', role: 'btn', name: 'btn/open-drawer-mobile', label: 'open-modal-drawer-mobile',
    parentId: 'sec-mobile', ancestorIds: ['sec-mobile'],
    box: box(80, 1200, 300, 90), parentBox: box(80, 1200, 300, 90), pageBox: box(80, 1200, 300, 90),
    action: { type: 'open-modal', targets: [{ id: 'modal-drawer-mobile', scope: 'page' }] },
  });

  const drawerFrame = box(W - 300, 100, 300, 1200);
  addNode(nodes, { id: 'modal-drawer-mobile', role: 'modal', name: 'modal/drawer-mobile', parentId: null, box: drawerFrame, parentBox: drawerFrame, pageBox: drawerFrame });
  const panelAbs = box(drawerFrame.x, drawerFrame.y, 300, 1200);
  addNode(nodes, {
    id: 'drawer-mobile-art', role: 'img', name: 'img/drawer-mobile-art', type: 'RECTANGLE',
    parentId: 'modal-drawer-mobile', ancestorIds: ['modal-drawer-mobile'],
    box: panelAbs, parentBox: box(0, 0, 300, 1200), pageBox: panelAbs,
  });
  addAsset(assets, 'mobile', 'drawer-mobile-art', 'assets/panel.png', panelAbs);
  return { inventory: { nodes, attachments: { componentSets: [], modals: [] }, relations: [], fonts: { resources: {} } }, assets };
}

function buildSite(root) {
  const pc = pcFixture();
  const mobile = mobileFixture();
  mkdirSync(join(root, 'css'), { recursive: true });
  mkdirSync(join(root, 'js'), { recursive: true });
  mkdirSync(join(root, 'assets'), { recursive: true });
  writeFileSync(join(root, 'assets', 'centered.png'), solidPng(8, 8, [60, 110, 200, 255]));
  writeFileSync(join(root, 'assets', 'bleed.png'), solidPng(800, 400, [230, 120, 30, 255]));
  writeFileSync(join(root, 'assets', 'panel.png'), solidPng(8, 8, [40, 170, 90, 255]));
  const built = buildPage({
    baseLanguage: 'cn', ends: ['pc', 'mobile'],
    inventories: { pc: pc.inventory, mobile: mobile.inventory },
    manifest: { fonts: [], assets: [...pc.assets, ...mobile.assets] },
    pairing: {}, assetsRoot: root,
  });
  for (const [name, content] of Object.entries(built.files)) writeFileSync(join(root, name), content);
  return built;
}

function assertDrawerFlush(rect, viewportWidth, label) {
  const delta = Math.abs(rect.right - viewportWidth);
  assert.ok(delta <= DRAWER_TOLERANCE_PX,
    label + '：抽屉右缘必须贴视口（|right - viewportW| <= ' + DRAWER_TOLERANCE_PX + 'px），实际 right=' + rect.right + ' viewportW=' + viewportWidth + ' delta=' + delta);
  return delta;
}

function modalTag(html, key) {
  const match = html.match(new RegExp('<div[^>]*data-modal-key="' + key + '"[^>]*>'));
  assert.ok(match, 'HTML 中应存在弹窗 ' + key);
  return match[0];
}

function samplePng(PNG, png, x, y) {
  const image = PNG.sync.read(png);
  const ix = Math.min(image.width - 1, Math.max(0, Math.round(x)));
  const iy = Math.min(image.height - 1, Math.max(0, Math.round(y)));
  const idx = (image.width * iy + ix) * 4;
  return [image.data[idx], image.data[idx + 1], image.data[idx + 2], image.data[idx + 3]];
}

test('SC-B3 静态：非全屏非宽度面板弹窗输出 min 缩放/抽屉右锚/超宽底图覆盖规则与抽屉标记', () => {
  const { base, root } = createIsolated('issue389-b3-static');
  try {
    const built = buildSite(root);
    const html = built.files['cn.html'];
    const css = built.files['css/styles.css'];
    assert.match(css, /zoom:min\(1,calc\(100vw \/ var\(--overlay-width,100vw\)\),calc\(var\(--viewport-height,100dvh\) \/ var\(--overlay-height,100dvh\)\)\)/,
      '居中弹窗应按 min(视口宽/设计宽, 视口高/设计高) 等比缩放（只缩不放）');
    assert.match(css, /\.module\.overlay:not\(\.overlay-fullscreen\)\{position:fixed;inset:0;[^}]*width:auto;height:auto;/, '非全屏弹窗应固定覆盖视口');
    assert.match(css, /\[data-overlay-drawer="right"\]\{place-items:center end\}/, '右侧抽屉应右锚对齐');
    assert.match(css, /\[data-overlay-drawer="right"\]>\.overlay-content\{justify-self:end;margin-left:auto;margin-right:0/, '抽屉内容层右边距清零');
    assert.match(css, /\.modal-[\w-]+>\.img-[\w-]+\{position:absolute;inset:0;margin:0;width:100vw;height:100dvh;/, '超宽底图应按视口铺满');
    assert.match(css, /\.modal-[\w-]+>\.img-[\w-]+>\.art[^{]*\{[^}]*object-fit:cover\}/, '超宽底图应 object-fit:cover 自然裁切');
    assert.match(modalTag(html, 'modal-drawer'), /data-overlay-drawer="right"/, '右锚弹窗框应识别为右侧抽屉');
    assert.match(modalTag(html, 'modal-panel'), /data-overlay-drawer="right"/, '透明全舞台唯一右贴面板应识别为右侧抽屉');
    assert.doesNotMatch(modalTag(html, 'modal-center'), /data-overlay-drawer/, '居中弹窗即使含右贴插图也不得误判为抽屉');
    assert.doesNotMatch(modalTag(html, 'modal-ultrawide'), /data-overlay-drawer/, '超宽底图弹窗不得误判为抽屉');
  } finally {
    cleanupIsolated(base, root);
  }
});

test('SC-B3 单元：抽屉贴右 1px 容差检查器对正例通过、超过 1px 反例必须拒绝', () => {
  assert.equal(assertDrawerFlush({ right: 1920 }, 1920, '正例贴边'), 0);
  assert.equal(assertDrawerFlush({ right: 1919 }, 1920, '正例差 1px 左'), 1);
  assert.equal(assertDrawerFlush({ right: 1921 }, 1920, '正例差 1px 右'), 1);
  assert.throws(() => assertDrawerFlush({ right: 1918 }, 1920, '反例偏左 2px'), /不超过|<= 1px|抽屉右缘必须贴视口/);
  assert.throws(() => assertDrawerFlush({ right: 1922 }, 1920, '反例偏右 2px'), /不超过|<= 1px|抽屉右缘必须贴视口/);
  assert.throws(() => assertDrawerFlush({ right: 1918.5 }, 1920, '反例偏左 1.5px'), /不超过|<= 1px|抽屉右缘必须贴视口/);
});

test('SC-B3 Chromium：居中弹窗三档等比缩放、3280×863 超宽底图无硬切、抽屉贴右及超容差反例', {
  skip: combineSkip(skipWithoutPlaywright(), skipWithoutPngjs()), timeout: 180000,
}, async (t) => {
  const PNG = loadPngClass();
  const { base, root } = createIsolated('issue389-b3-browser');
  const { browser } = await launchChromium(process.cwd());
  t.after(async () => {
    await browser.close();
    cleanupIsolated(base, root);
  });
  const built = buildSite(root);
  const domIds = Object.fromEntries(built.trace.nodes.filter((row) => row.end === 'pc' || row.end === 'mobile')
    .map((row) => [row.nodeId, row.domId]));
  const url = pathToFileURL(join(root, 'cn.html')).href;

  const openPage = async (width, height, end) => {
    const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
    const page = await context.newPage();
    await page.goto(url, { waitUntil: 'load' });
    await page.addStyleTag({ content: '*{transition:none!important;animation:none!important}' });
    await page.waitForFunction((end) => {
      const device = [...document.querySelectorAll('[data-device]')].find((node) => node.dataset.device === end && getComputedStyle(node).display !== 'none');
      return Boolean(device?.querySelector('.screen.is-current'));
    }, end);
    return { context, page };
  };

  const openModal = async (page, end, key) => {
    const deviceSel = '[data-device="' + end + '"]';
    await page.locator(deviceSel + ' [data-action]').filter({ hasText: 'open-' + key }).first().click();
    await page.waitForFunction(({ selector }) => {
      const modal = document.querySelector(selector);
      if (!modal || modal.hidden || modal.inert) return false;
      const style = getComputedStyle(modal);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      const images = [...modal.querySelectorAll('img')];
      return images.length > 0 && images.every((img) => img.complete && img.naturalWidth > 0);
    }, { selector: deviceSel + ' [data-modal-key="' + key + '"]' }, { timeout: 10000 });
    return page.evaluate(({ selector }) => {
      const modal = document.querySelector(selector);
      const rectOf = (node) => {
        const box = node.getBoundingClientRect();
        return { left: box.left, right: box.right, top: box.top, bottom: box.bottom, width: box.width, height: box.height };
      };
      const layout = modal.querySelector('.overlay-layout');
      return {
        modal: rectOf(modal), layout: rectOf(layout),
        zoom: Number(getComputedStyle(layout).zoom) || 1,
        rootFont: parseFloat(getComputedStyle(document.documentElement).fontSize),
        drawerAttr: modal.dataset.overlayDrawer || null,
      };
    }, { selector: deviceSel + ' [data-modal-key="' + key + '"]' });
  };

  // 居中弹窗三档视口：每档各自触发宽/高受限，验证 min(w,h) 等比缩放、双轴居中、只缩不放。
  for (const [width, height] of [[1920, 1080], [1440, 900], [2560, 1080]]) {
    const { context, page } = await openPage(width, height, 'pc');
    try {
      const modal = await openModal(page, 'pc', 'modal-center');
      const label = '居中弹窗 ' + width + 'x' + height;
      assert.equal(modal.drawerAttr, null, label + ' 不得被误判为抽屉');
      const designW = 4200 / 200 * modal.rootFont;
      const designH = 2600 / 200 * modal.rootFont;
      const expectedZoom = Math.min(1, width / designW, height / designH);
      assert.ok(Math.abs(modal.zoom - expectedZoom) <= 0.01,
        label + ' zoom 应等于 min(1, vw/设计宽, vh/设计高)：' + modal.zoom + ' vs ' + expectedZoom);
      assert.ok(modal.layout.width <= width + 1 && modal.layout.height <= height + 1,
        label + ' 弹窗应落在视口内：' + JSON.stringify(modal.layout));
      assert.ok(modal.layout.left >= -1 && modal.layout.right <= width + 1
        && modal.layout.top >= -1 && modal.layout.bottom <= height + 1, label + ' 弹窗不得被裁切：' + JSON.stringify(modal.layout));
      const ratio = modal.layout.width / modal.layout.height;
      const designRatio = 4200 / 2600;
      assert.ok(Math.abs(ratio - designRatio) / designRatio < 0.02,
        label + ' 应等比缩放（' + ratio.toFixed(3) + ' vs ' + designRatio.toFixed(3) + '）');
      assert.ok(Math.abs((modal.layout.left + modal.layout.right) / 2 - width / 2) <= 1.5, label + ' 水平居中');
      assert.ok(Math.abs((modal.layout.top + modal.layout.bottom) / 2 - height / 2) <= 1.5, label + ' 垂直居中');
      assert.ok(modal.layout.width <= modal.rootFont * 4200 / 200 + 1 && modal.layout.height <= modal.rootFont * 2600 / 200 + 1,
        label + ' 只缩不放');
      await page.keyboard.press('Escape');
    } finally {
      await context.close();
    }
  }

  // 3280×863 超宽视口：超宽底图横向铺满视口并自然裁切，四边与角点无硬切边/黑边。
  {
    const { context, page } = await openPage(3280, 863, 'pc');
    try {
      const modal = await openModal(page, 'pc', 'modal-ultrawide');
      assert.equal(modal.drawerAttr, null, '3280×863 超宽底图弹窗不得被判成抽屉');
      const bleed = await page.evaluate((domId) => {
        const host = document.getElementById(domId);
        const img = host.querySelector('img.art') ?? host;
        const box = img.getBoundingClientRect();
        const style = getComputedStyle(img);
        return { left: box.left, right: box.right, top: box.top, bottom: box.bottom, width: box.width, height: box.height, objectFit: style.objectFit };
      }, domIds['bleed-art']);
      assert.ok(bleed.left <= 0.5 && bleed.right >= 3279.5 && bleed.top <= 0.5 && bleed.bottom >= 862.5,
        '超宽底图必须铺满 3280×863 视口：' + JSON.stringify(bleed));
      assert.equal(bleed.objectFit, 'cover', '超宽底图须 object-fit:cover 自然裁切');
      const shot = await page.screenshot({ type: 'png' });
      for (const point of [[2, 2], [3277, 2], [2, 860], [3277, 860], [1640, 431], [1, 431], [3278, 431]]) {
        const px = samplePng(PNG, shot, point[0], point[1]);
        assert.ok(px[3] === 255 && px[0] > 170 && px[1] > 70 && px[1] < 170 && px[2] < 90,
          '超宽底图边缘/角点应显示底图颜色、不得出现硬切黑边：' + point + ' -> ' + px.slice(0, 4).join(','));
      }
      await page.keyboard.press('Escape');
    } finally {
      await context.close();
    }
  }

  // 右侧抽屉：PC 右锚框、PC 透明全舞台唯一右贴面板、移动宽屏 975×768。
  for (const item of [
    { width: 1920, height: 1080, end: 'pc', key: 'modal-drawer', imageNode: 'drawer-art', label: 'PC 右锚抽屉' },
    { width: 1920, height: 1080, end: 'pc', key: 'modal-panel', imageNode: 'panel-art', label: 'PC 透明全舞台右贴面板' },
    { width: 975, height: 768, end: 'mobile', key: 'modal-drawer-mobile', imageNode: 'drawer-mobile-art', label: '移动宽屏抽屉' },
  ]) {
    const { context, page } = await openPage(item.width, item.height, item.end);
    try {
      const modal = await openModal(page, item.end, item.key);
      assert.equal(modal.drawerAttr, 'right', item.label + ' 必须识别为右侧抽屉');
      assertDrawerFlush(modal.layout, item.width, item.label + ' 布局');
      const panel = await page.evaluate((domId) => {
        const host = document.getElementById(domId);
        const img = host.querySelector('img.art') ?? host;
        const rect = img.getBoundingClientRect();
        return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
      }, domIds[item.imageNode]);
      assertDrawerFlush(panel, item.width, item.label + ' 面板');
      if (item.label === 'PC 右锚抽屉') {
        // 真实浏览器反例：人为偏移 2px 后，同一检查器必须拒绝（超 1px 容差）。
        await page.addStyleTag({ content: '.overlay[data-overlay-drawer="right"]>.overlay-content{margin-right:2px!important}' });
        const shifted = await page.evaluate((selector) => {
          const modal = document.querySelector(selector);
          const layout = modal.querySelector('.overlay-layout');
          const box = layout.getBoundingClientRect();
          return { right: box.right };
        }, '[data-device="pc"] [data-modal-key="modal-drawer"]');
        assert.throws(() => assertDrawerFlush(shifted, item.width, item.label + ' 偏移反例'),
          /不超过|<= 1px|抽屉右缘必须贴视口/, '偏移 2px 的抽屉必须被 1px 容差检查器拒绝');
      }
      await page.keyboard.press('Escape');
    } finally {
      await context.close();
    }
  }
});
