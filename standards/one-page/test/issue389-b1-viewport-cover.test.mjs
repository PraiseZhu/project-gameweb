// SC-B1 / #389-B1 回归：多视口（PC 6 档 + 移动 4 档）全 5 屏背景铺满视口、
// 0 黑边、0 横向滚动条；背景盖层独立于内容舞台，内容舞台仍保持设计宽高比。
// 全部使用通用合成夹具与合成纯色 PNG，零业务词、零真实节点 ID。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import zlib from 'node:zlib';
import { buildPage } from '../src/c-page-render.mjs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { combineSkip, ensureTmpDir, loadPngClass, skipWithoutPlaywright, skipWithoutPngjs } from './helpers/env.mjs';

const SC_B1_VIEWPORTS = {
  pc: [[1158, 768], [1366, 768], [1440, 900], [1888, 768], [1920, 1080], [2560, 1080]],
  mobile: [[375, 667], [390, 844], [768, 1024], [975, 768]],
};

function png(width, height, color) {
  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * stride;
    for (let x = 0; x < width; x += 1) raw.set(color, row + 1 + x * 4);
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

function colorOf(end, screenNo) {
  return end === 'pc'
    ? [40 + screenNo * 25, 70 + screenNo * 10, 130, 255]
    : [30 + screenNo * 20, 90 + screenNo * 15, 160, 255];
}

// B3：所有清理先校验 realpath 位于自建隔离目录内、路径前缀带分隔符且父目录非根，
// 同时拒绝软链目标，避免误删隔离目录之外的文件。
function createIsolated(prefix) {
  const base = ensureTmpDir(prefix);
  const root = mkdtempSync(join(base, 't'));
  const resolved = realpathSync(root);
  assertIsolatedChild(base, root);
  return { base, root: resolved };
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

function cleanupIsolated(parent, child) {
  if (!existsSync(child)) return;
  const resolved = assertIsolatedChild(parent, child);
  assert.ok(resolved.startsWith(realpathSync(parent) + sep));
  rmSync(resolved, { recursive: true, force: true });
}

function makeInventory(end, width, height, roles = ['kv', 'kv', 'kv', 'kv', 'bg']) {
  const nodes = [];
  const assets = [];
  for (let n = 1; n <= 5; n += 1) {
    const offsetY = (n - 1) * height;
    const secId = 's' + n;
    const bgId = 'b' + n;
    const box = { x: 0, y: offsetY, w: width, h: height };
    nodes.push({
      id: secId, type: 'FRAME', role: 'sec', name: 'sec/' + n + '-屏' + n, label: String(n),
      status: 'determined', scope: 'page', parentId: null, ancestorIds: [],
      box, parentBox: { x: 0, y: 0, w: width, h: height }, pageBox: box,
    });
    nodes.push({
      id: bgId, type: 'RECTANGLE', role: roles[n - 1], name: roles[n - 1] + '/背景' + n,
      status: 'determined', scope: 'page', parentId: secId, ancestorIds: [secId],
      box: { x: 0, y: offsetY, w: width, h: height },
      parentBox: { x: 0, y: 0, w: width, h: height },
      pageBox: { x: 0, y: offsetY, w: width, h: height },
      style: { fills: [{ type: 'IMAGE', visible: true, scaleMode: 'FILL' }] },
    });
    assets.push({
      end, nodeId: bgId, path: 'assets/' + end + '-bg' + n + '.png',
      width, height, sha256: 'a'.repeat(64),
      box: { x: 0, y: offsetY, w: width, h: height },
    });
  }
  const cx = Math.round(width * 0.4), cy = Math.round(height * 0.4);
  nodes.push({
    id: 'marker', type: 'RECTANGLE', role: 'grp', name: 'grp/内容标记', status: 'determined', scope: 'page',
    parentId: 's1', ancestorIds: ['s1'],
    box: { x: cx, y: cy, w: Math.round(width * 0.2), h: Math.round(height * 0.2) },
    parentBox: { x: cx, y: cy, w: Math.round(width * 0.2), h: Math.round(height * 0.2) },
    pageBox: { x: cx, y: cy, w: Math.round(width * 0.2), h: Math.round(height * 0.2) },
    style: { fills: [{ type: 'SOLID', visible: true, color: { r: 0.8, g: 0.2, b: 0.2, a: 1 } }] },
  });
  return { assets, inventory: { nodes, attachments: {}, relations: [], fonts: { resources: {} } } };
}

function buildFixture(root) {
  const pc = makeInventory('pc', 3840, 2140);
  const mobile = makeInventory('mobile', 750, 1430);
  for (let n = 1; n <= 5; n += 1) {
    writeFileSync(join(root, 'assets', 'pc-bg' + n + '.png'), png(32, 18, colorOf('pc', n)));
    writeFileSync(join(root, 'assets', 'mobile-bg' + n + '.png'), png(20, 38, colorOf('mobile', n)));
  }
  const out = buildPage({
    baseLanguage: 'cn', ends: ['pc', 'mobile'],
    inventories: { pc: pc.inventory, mobile: mobile.inventory },
    manifest: { fonts: [], assets: [...pc.assets, ...mobile.assets] }, pairing: {},
  });
  mkdirSync(join(root, 'css'), { recursive: true });
  mkdirSync(join(root, 'js'), { recursive: true });
  for (const [name, content] of Object.entries(out.files)) writeFileSync(join(root, name), content);
  return out;
}

function backdropCaseInventory(width, height) {
  const nodes = [];
  const assets = [];
  const cases = [
    { id: 'first-below', index: 0, topRail: 100, kv: { x: 0, y: 100, w: width, h: height - 100 } },
    { id: 'second-below', index: 1, topRail: 100, kv: { x: 0, y: 100, w: width, h: height - 100 } },
    { id: 'third-full', index: 2, kv: { x: 0, y: 0, w: width, h: height } },
    { id: 'blocked', index: 3, kv: { x: 0, y: 0, w: width, h: height }, child: true },
    { id: 'transparent', index: 4, kv: { x: 0, y: 0, w: width, h: height }, extra: { transparentCrop: true } },
    { id: 'poster', index: 5, kv: { x: 0, y: 0, w: width, h: height }, extra: { embeddedPoster: true } },
  ];
  for (const item of cases) {
    const offsetY = item.index * height;
    const secId = item.id + '-sec';
    const kvId = item.id + '-kv';
    const secBox = { x: 0, y: offsetY, w: width, h: height };
    nodes.push({
      id: secId, type: 'FRAME', role: 'sec', name: 'sec/' + (item.index + 1) + '-屏', label: String(item.index + 1),
      status: 'determined', scope: 'page', parentId: null, ancestorIds: [],
      box: secBox, parentBox: { x: 0, y: 0, w: width, h: height }, pageBox: secBox,
    });
    if (item.topRail) {
      nodes.push({
        id: item.id + '-rail', type: 'FRAME', role: 'fix', name: 'fix/顶部导航', status: 'determined', scope: 'page',
        parentId: secId, ancestorIds: [secId],
        box: { x: 0, y: offsetY, w: width, h: item.topRail },
        parentBox: { x: 0, y: 0, w: width, h: item.topRail },
        pageBox: { x: 0, y: offsetY, w: width, h: item.topRail },
        layout: { constraints: { horizontal: 'CENTER', vertical: 'TOP' } },
      });
    }
    nodes.push({
      id: kvId, type: 'RECTANGLE', role: 'kv', name: 'kv/背景', status: 'determined', scope: 'page',
      parentId: secId, ancestorIds: [secId],
      box: { x: item.kv.x, y: offsetY + item.kv.y, w: item.kv.w, h: item.kv.h },
      parentBox: { ...item.kv }, pageBox: { x: item.kv.x, y: offsetY + item.kv.y, w: item.kv.w, h: item.kv.h },
      style: { fills: [{ type: 'IMAGE', visible: true, scaleMode: 'FILL' }] },
      ...(item.extra ?? {}),
    });
    assets.push({
      end: 'pc', nodeId: kvId, path: 'assets/' + kvId + '.png', width, height, sha256: 'a'.repeat(64),
      box: { x: item.kv.x, y: offsetY + item.kv.y, w: item.kv.w, h: item.kv.h },
    });
    if (item.child) {
      nodes.push({
        id: item.id + '-btn', type: 'FRAME', role: 'btn', name: 'btn/阻断子树', status: 'determined', scope: 'page',
        parentId: kvId, ancestorIds: [secId, kvId],
        box: { x: 10, y: offsetY + 10, w: 120, h: 40 },
        parentBox: { x: 10, y: 10, w: 120, h: 40 }, pageBox: { x: 10, y: offsetY + 10, w: 120, h: 40 },
      });
    }
  }
  return { assets, inventory: { nodes, attachments: {}, relations: [], fonts: { resources: {} } } };
}

function sectionChunks(html) {
  return html.split('<section').slice(1).map((chunk) => chunk.slice(0, chunk.indexOf('</section>')));
}

function assertStrictHorizontal(metrics, label) {
  const viewport = metrics.viewportWidth;
  assert.ok(Number.isInteger(viewport) && viewport > 0, label + ' 视口宽度必须为正整数');
  for (const key of ['rootScrollWidth', 'bodyScrollWidth', 'scrollingScrollWidth', 'scrollingClientWidth']) {
    const value = metrics[key];
    assert.ok(Number.isInteger(value), label + ' ' + key + ' 必须为整数宽度：' + value);
    assert.ok(value <= viewport, label + ' ' + key + '=' + value + ' 严格不得超出视口 ' + viewport);
  }
  assert.deepEqual(metrics.overflowSources ?? [], [], label + ' 不得存在真实越界源');
  assert.deepEqual(metrics.scrollOverflowSources ?? [], [], label + ' 可见滚动元素不得横向溢出');
  assert.equal(metrics.scrollXAfterAttempt, 0, label + ' 横向滚动实测必须为 0');
}

function assertCoverGeometry(rect, viewport, label) {
  assert.ok(rect.left <= 0.01, label + ' 背景左缘必须贴视口：' + rect.left);
  assert.ok(rect.top <= 0.01, label + ' 背景上缘必须贴视口：' + rect.top);
  assert.ok(rect.right >= viewport.width - 0.01, label + ' 背景右缘不得裁切：' + rect.right);
  assert.ok(rect.bottom >= viewport.height - 0.01, label + ' 背景下缘不得裁切：' + rect.bottom);
  assert.ok(rect.width >= viewport.width - 0.01, label + ' 背景宽度不得小于视口：' + rect.width);
  assert.ok(rect.height >= viewport.height - 0.01, label + ' 背景高度不得小于视口：' + rect.height);
}

function assertSolidColorPixel(pixel, expected, label) {
  assert.ok(pixel && pixel.length >= 4, label + ' 缺少采样像素');
  assert.equal(pixel[3], 255, label + ' 边缘像素不得透明：alpha=' + pixel[3]);
  for (let channel = 0; channel < 3; channel += 1) {
    assert.ok(Math.abs(pixel[channel] - expected[channel]) <= 2,
      label + ' 背景颜色不符：' + pixel.slice(0, 3).join(',') + ' vs ' + expected.slice(0, 3).join(','));
  }
}

function edgeSampleCoords(width, height) {
  const xs = [0, 1, Math.floor(width / 4), Math.floor(width / 2), Math.floor(width * 3 / 4), width - 2, width - 1];
  const ys = [0, 1, Math.floor(height / 4), Math.floor(height / 2), Math.floor(height * 3 / 4), height - 2, height - 1];
  const keys = new Set();
  const out = [];
  const add = (x, y) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const key = x + ',' + y;
    if (keys.has(key)) return;
    keys.add(key);
    out.push([x, y]);
  };
  for (const x of xs) { add(x, 0); add(x, height - 1); }
  for (const y of ys) { add(0, y); add(width - 1, y); }
  return out;
}

test('SC-B1 静态：任何屏满画布 kv 与 bg 都渲染为屏直属 cover；首屏保留 below-rail，非首屏只提升 full', () => {
  const { base, root } = createIsolated('issue389-b1-static');
  try {
    mkdirSync(join(root, 'assets'), { recursive: true });
    const out = buildFixture(root);
    const sections = sectionChunks(out.files['cn.html']);
    assert.equal(sections.length, 10, '双端各 5 屏');
    for (const section of sections) {
      const beforeStage = section.slice(0, section.indexOf('screen-content'));
      const afterStage = section.slice(section.indexOf('screen-content'));
      assert.match(beforeStage, /class="cover"/, '屏直属背景渲染为 img.cover');
      assert.doesNotMatch(afterStage, /class="cover"/, '背景不得落入 .screen-content 内容舞台');
    }
    const pcSections = sections.slice(0, 5);
    assert.match(pcSections[0], /class="screen[^"]*screen-first/);
    for (const section of pcSections) assert.match(section, /<img class="cover"/);

    const width = 1000, height = 800;
    const backdrop = backdropCaseInventory(width, height);
    for (const asset of backdrop.assets) {
      writeFileSync(join(root, 'assets', asset.path.split('/').at(-1)), png(16, 16, [80, 120, 160, 255]));
    }
    const built = buildPage({
      baseLanguage: 'cn', ends: ['pc'], inventories: { pc: backdrop.inventory },
      manifest: { fonts: [], assets: backdrop.assets }, pairing: {},
    });
    const cases = sectionChunks(built.files['cn.html']);
    assert.equal(cases.length, 6);
    const outside = (section) => section.slice(0, section.indexOf('screen-content'));
    const inside = (section) => section.slice(section.indexOf('screen-content'));
    // 首屏 below-rail 原语义保留：仍是屏直属 cover。
    assert.match(outside(cases[0]), /class="cover"/, '首屏 below-rail 正例保持 cover');
    assert.doesNotMatch(inside(cases[0]), /class="cover"/);
    // 非首屏 1000×800、顶栏 100、kv y=100 h=700：只能 full，禁止扩大 below-rail。
    assert.doesNotMatch(outside(cases[1]), /class="cover"/, '非首屏 below-rail 不得升级为 cover');
    assert.match(inside(cases[1]), /class="art"/, '非首屏 below-rail 留在内容舞台');
    // 非首屏真正满画布 kv：正例提升 cover。
    assert.match(outside(cases[2]), /class="cover"/, '非首屏满画布 kv 正例提升 cover');
    // 阻断子树（按钮）、透明裁切、嵌入海报反例均不得提升。
    for (const index of [3, 4, 5]) {
      assert.doesNotMatch(outside(cases[index]), /class="cover"/, '反例不得提升为 cover: 第' + (index + 1) + '屏');
      assert.match(inside(cases[index]), /class="art"/, '反例留在内容舞台: 第' + (index + 1) + '屏');
    }
  } finally {
    cleanupIsolated(base, root);
  }
});

test('SC-B1 负例：1px 横滚、透明边与 1px 裁切必须被严格检查器拒绝', () => {
  const good = {
    viewportWidth: 375, rootScrollWidth: 375, bodyScrollWidth: 375,
    scrollingScrollWidth: 375, scrollingClientWidth: 375,
    overflowSources: [], scrollOverflowSources: [], scrollXAfterAttempt: 0,
  };
  assert.doesNotThrow(() => assertStrictHorizontal(good, '正例'));
  for (const key of ['rootScrollWidth', 'bodyScrollWidth', 'scrollingScrollWidth', 'scrollingClientWidth']) {
    assert.throws(() => assertStrictHorizontal({ ...good, [key]: 376 }, '1px横滚负例'), /严格不得超出视口|不得超出/);
  }
  assert.throws(() => assertStrictHorizontal({ ...good, overflowSources: [{ id: 'one-px' }] }, '越界源负例'), /真实越界源/);
  assert.throws(() => assertStrictHorizontal({ ...good, scrollOverflowSources: [{ id: 'scroll-x' }] }, '滚动元素负例'), /滚动元素/);

  const rect = { left: 0, top: 0, right: 375, bottom: 667, width: 375, height: 667 };
  assert.doesNotThrow(() => assertCoverGeometry(rect, { width: 375, height: 667 }, '正例'));
  assert.throws(() => assertCoverGeometry({ ...rect, right: 374, width: 374 }, { width: 375, height: 667 }, '1px裁切'),
    /背景右缘不得裁切|背景宽度不得小于/);
  assert.throws(() => assertCoverGeometry({ ...rect, bottom: 666, height: 666 }, { width: 375, height: 667 }, '1px裁切'),
    /背景下缘不得裁切|背景高度不得小于/);

  const expected = [30, 90, 160];
  assert.doesNotThrow(() => assertSolidColorPixel([30, 90, 160, 255], expected, '正例'));
  assert.throws(() => assertSolidColorPixel([30, 90, 160, 0], expected, '透明'), /不得透明/);
  assert.throws(() => assertSolidColorPixel([10, 11, 16, 255], expected, '黑边'), /背景颜色不符/);
});

test('SC-B1：10 档视口 × 5 屏真实 Chromium——纯色截图四边与角点严格无黑边、0 横滚、50 组明细',
  { skip: combineSkip(skipWithoutPlaywright(), skipWithoutPngjs()), timeout: 180000 }, async () => {
    const PNG = loadPngClass();
    const { base, root } = createIsolated('issue389-b1-browser');
    mkdirSync(join(root, 'assets'), { recursive: true });
    const { browser } = await launchChromium(process.cwd());
    const details = [];
    try {
      buildFixture(root);
      const url = pathToFileURL(join(root, 'cn.html')).href;
      for (const [end, viewports] of Object.entries(SC_B1_VIEWPORTS)) {
        const design = end === 'pc' ? { w: 3840, h: 2140 } : { w: 750, h: 1430 };
        for (const [width, height] of viewports) {
          const page = await browser.newPage({ viewport: { width, height } });
          await page.emulateMedia({ reducedMotion: 'reduce' });
          await page.goto(url);
          await page.waitForFunction((end) => {
            const device = [...document.querySelectorAll('[data-device]')].find((el) => el.dataset.device === end && getComputedStyle(el).display !== 'none');
            return Boolean(device?.querySelector('.screen.is-current'));
          }, end);
          for (let screenNo = 1; screenNo <= 5; screenNo += 1) {
            if (screenNo > 1) {
              await page.keyboard.press('PageDown');
              await page.waitForFunction((n) => {
                const device = [...document.querySelectorAll('[data-device]')].find((el) => getComputedStyle(el).display !== 'none');
                const current = device?.querySelector('.screen.is-current');
                return current?.dataset.screen === String(n);
              }, screenNo);
            }
            await page.waitForFunction((n) => {
              const device = [...document.querySelectorAll('[data-device]')].find((el) => getComputedStyle(el).display !== 'none');
              const screen = device?.querySelector('.screen.is-current');
              if (!screen || screen.dataset.screen !== String(n)) return false;
              const covers = [...screen.querySelectorAll('img.cover')];
              return covers.length > 0 && covers.every((img) => img.complete && img.naturalWidth > 0);
            }, screenNo);
            await page.evaluate(async () => {
              const device = [...document.querySelectorAll('[data-device]')].find((el) => getComputedStyle(el).display !== 'none');
              const screen = device?.querySelector('.screen.is-current');
              await Promise.all([...screen.querySelectorAll('img.cover')].map((img) => img.decode().catch(() => {})));
              await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            });
            const metrics = await page.evaluate(({ width, height, n }) => {
              const device = [...document.querySelectorAll('[data-device]')].find((el) => getComputedStyle(el).display !== 'none');
              const screen = device.querySelector('.screen.is-current');
              const stage = screen.querySelector('.screen-content');
              const stageRect = stage.getBoundingClientRect();
              const covers = [...screen.querySelectorAll('img.cover')].map((img) => {
                const rect = img.getBoundingClientRect();
                const style = getComputedStyle(img);
                return {
                  id: img.id || img.getAttribute('src') || 'cover',
                  left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
                  width: rect.width, height: rect.height,
                  naturalWidth: img.naturalWidth, naturalHeight: img.naturalHeight,
                  objectFit: style.objectFit, display: style.display, visibility: style.visibility,
                };
              });
              const visible = (el) => !el.closest('[hidden],[inert]') && (() => {
                const rect = el.getBoundingClientRect();
                return rect.width > 0 && rect.height > 0;
              })();
              const overflowSources = [...document.querySelectorAll('*')].filter((el) => {
                if (!visible(el)) return false;
                const rect = el.getBoundingClientRect();
                return rect.left < -0.01 || rect.right > width + 0.01;
              }).slice(0, 8).map((el) => {
                const rect = el.getBoundingClientRect();
                const style = getComputedStyle(el);
                return { id: el.id, tag: el.tagName, left: rect.left, right: rect.right, position: style.position, width: style.width };
              });
              const scrollOverflowSources = [...document.querySelectorAll('*')].filter((el) => {
                if (!visible(el)) return false;
                const style = getComputedStyle(el);
                return (style.overflowX === 'auto' || style.overflowX === 'scroll')
                  && (el.scrollWidth > el.clientWidth || el.scrollWidth > width);
              }).slice(0, 8).map((el) => {
                const style = getComputedStyle(el);
                return { id: el.id, tag: el.tagName, scrollWidth: el.scrollWidth, clientWidth: el.clientWidth, overflowX: style.overflowX };
              });
              const scrolling = document.scrollingElement ?? document.documentElement;
              const top = scrolling.scrollTop;
              window.scrollTo({ left: 999, top });
              const scrollXAfterAttempt = window.scrollX;
              window.scrollTo({ left: 0, top });
              return {
                screen: screen.dataset.screen,
                viewportWidth: width,
                viewportHeight: height,
                rootScrollWidth: document.documentElement.scrollWidth,
                bodyScrollWidth: document.body.scrollWidth,
                scrollingScrollWidth: scrolling.scrollWidth,
                scrollingClientWidth: scrolling.clientWidth,
                scrollXAfterAttempt,
                overflowSources,
                scrollOverflowSources,
                stage: { x: stageRect.x, y: stageRect.y, width: stageRect.width, height: stageRect.height },
                covers,
              };
            }, { width, height, n: screenNo });
            const label = end + ' ' + width + 'x' + height + ' 第' + screenNo + '屏';
            assert.equal(metrics.screen, String(screenNo), label + ' 当前屏正确');
            assertStrictHorizontal(metrics, label);
            assert.ok(metrics.covers.length > 0, label + ' 必须有背景盖层');
            const expected = colorOf(end, screenNo);
            for (const cover of metrics.covers) {
              assert.equal(cover.objectFit, 'cover', label + ' 背景按 cover 铺满');
              assert.equal(cover.visibility, 'visible', label + ' 背景可见');
              assert.ok(cover.naturalWidth > 0 && cover.naturalHeight > 0, label + ' 背景图像已实际加载');
              assertCoverGeometry(cover, { width, height }, label);
            }
            const stageRatio = metrics.stage.width > 0 ? metrics.stage.height / metrics.stage.width : 0;
            const designRatio = design.h / design.w;
            assert.ok(Math.abs(stageRatio - designRatio) < 0.01,
              label + ' 内容舞台保持设计比例：' + stageRatio + ' vs ' + designRatio);
            assert.ok(metrics.stage.width <= width, label + ' 内容舞台不横向撑破：' + metrics.stage.width);

            const shot = await page.screenshot({ type: 'png' });
            const image = PNG.sync.read(shot);
            assert.equal(image.width, width, label + ' 截图宽度等于视口');
            assert.equal(image.height, height, label + ' 截图高度等于视口');
            const sampleCoords = edgeSampleCoords(width, height);
            const edgePixels = [];
            for (const [x, y] of sampleCoords) {
              const at = (y * width + x) * 4;
              const pixel = [...image.data.subarray(at, at + 4)];
              assertSolidColorPixel(pixel, expected, label + ' 边/角像素(' + x + ',' + y + ')');
              edgePixels.push({ x, y, pixel });
            }
            const detail = {
              end, width, height, screen: screenNo,
              expectedColor: expected,
              sampleCount: edgePixels.length,
              corners: edgePixels.filter(({ x, y }) => (x === 0 || x === width - 1) && (y === 0 || y === height - 1)),
              rootScrollWidth: metrics.rootScrollWidth,
              bodyScrollWidth: metrics.bodyScrollWidth,
              scrollingScrollWidth: metrics.scrollingScrollWidth,
              scrollingClientWidth: metrics.scrollingClientWidth,
              scrollXAfterAttempt: metrics.scrollXAfterAttempt,
              overflowSources: metrics.overflowSources,
              scrollOverflowSources: metrics.scrollOverflowSources,
              covers: metrics.covers,
              stage: metrics.stage,
              stageRatio,
            };
            details.push(detail);
            console.log('SC-B1_DETAIL ' + JSON.stringify(detail));
          }
          await page.close();
        }
      }
      assert.equal(details.length, 50, '10 档视口 × 5 屏真实 50 组明细');
    } finally {
      await browser.close().catch(() => {});
      cleanupIsolated(base, root);
    }
  });

test('SC-B1 负例：真实 Chromium 注入 1px 横向越界会被严格宽度检查捕获',
  { skip: combineSkip(skipWithoutPlaywright(), skipWithoutPngjs()), timeout: 60000 }, async () => {
    const { base, root } = createIsolated('issue389-b1-negative');
    mkdirSync(join(root, 'assets'), { recursive: true });
    const { browser } = await launchChromium(process.cwd());
    try {
      buildFixture(root);
      const page = await browser.newPage({ viewport: { width: 375, height: 667 } });
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.goto(pathToFileURL(join(root, 'cn.html')).href);
      await page.waitForFunction(() => Boolean(document.querySelector('.screen.is-current')));
      const readMetrics = () => page.evaluate(() => {
        const device = [...document.querySelectorAll('[data-device]')].find((el) => getComputedStyle(el).display !== 'none');
        const screen = device.querySelector('.screen.is-current');
        const width = innerWidth;
        const overflowSources = [...document.querySelectorAll('*')].filter((el) => {
          if (el.closest('[hidden],[inert]')) return false;
          const rect = el.getBoundingClientRect();
          if (!(rect.width > 0 && rect.height > 0)) return false;
          return rect.left < -0.01 || rect.right > width + 0.01;
        }).map((el) => ({ id: el.id, right: el.getBoundingClientRect().right })).slice(0, 8);
        const scrolling = document.scrollingElement ?? document.documentElement;
        const top = scrolling.scrollTop;
        window.scrollTo({ left: 999, top });
        const scrollXAfterAttempt = window.scrollX;
        window.scrollTo({ left: 0, top });
        return {
          viewportWidth: width,
          viewportHeight: innerHeight,
          rootScrollWidth: document.documentElement.scrollWidth,
          bodyScrollWidth: document.body.scrollWidth,
          scrollingScrollWidth: scrolling.scrollWidth,
          scrollingClientWidth: scrolling.clientWidth,
          scrollXAfterAttempt,
          overflowSources,
          scrollOverflowSources: [],
          screen: screen?.dataset.screen,
        };
      });
      const before = await readMetrics();
      assertStrictHorizontal(before, '未注入正例');
      await page.evaluate(() => {
        const el = document.createElement('div');
        el.id = 'sc-b1-one-px-overflow';
        el.style.cssText = 'position:absolute;left:0;top:0;width:' + (window.innerWidth + 1) + 'px;height:2px;background:red;z-index:9999';
        document.body.append(el);
      });
      const after = await readMetrics();
      assert.equal(after.rootScrollWidth, 376, '注入 1px 后根 scrollWidth 应为 376');
      assert.ok(after.overflowSources.some((item) => item.id === 'sc-b1-one-px-overflow'), '必须报告真实越界源');
      assert.throws(() => assertStrictHorizontal(after, '1px 横滚负例'), /严格不得超出视口|不得超出|真实越界源/);
      await page.evaluate(() => document.getElementById('sc-b1-one-px-overflow')?.remove());
      assertStrictHorizontal(await readMetrics(), '移除负例后恢复');
      await page.close();
    } finally {
      await browser.close().catch(() => {});
      cleanupIsolated(base, root);
    }
  });
