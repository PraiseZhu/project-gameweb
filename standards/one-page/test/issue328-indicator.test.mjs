import assert from 'node:assert/strict';
import test from 'node:test';
import zlib from 'node:zlib';
import { buildPage } from '../src/c-page-render.mjs';
import { runtime } from '../src/c-page-runtime.mjs';
import { attachRotatedIndicatorSizes } from '../src/b-handoff.mjs';
import { auditIndicators, auditTouchPages } from '../src/c-check/data-presentation.mjs';
import { buildIndicatorExpectation, inspectIndicatorState } from '../src/c-check/indicator-audit.mjs';
import { auditObligations } from '../src/c-check/source-audit.mjs';
import { OBLIGATIONS_RULE } from '../src/obligations.mjs';
import { sha256Hex } from '../src/canonical.mjs';
import { byteDigest } from '../src/handoff-check.mjs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { combineSkip, loadPngClass, skipWithoutPngjs, skipWithoutPlaywright } from './helpers/env.mjs';

// issue #328: 全部为合成通用 fixture / 路径 / 标识，不使用任何真实项目素材。

const box = (x = 0, y = 0, w = 100, h = 100) => ({ x, y, w, h });
const pageRef = (id) => ({ id, scope: 'page' });
const white = { r: 1, g: 1, b: 1, a: 1 };
const red = { r: 1, g: 0.2, b: 0.2, a: 1 };
const blue = { r: 0.1, g: 0.2, b: 1, a: 1 };
const solid = (color) => ({ fills: [{ type: 'SOLID', color }] });

function rgbaPng(color = [255, 0, 0, 255]) {
  const width = 24, height = 24;
  const raw = Buffer.alloc(height * (width * 4 + 1));
  for (let y = 0; y < height; y++) {
    const row = y * (width * 4 + 1) + 1;
    for (let x = 0; x < width; x++) {
      const center = x >= 4 && x < 20 && y >= 4 && y < 20;
      raw[row + x * 4] = center ? color[0] : 0;
      raw[row + x * 4 + 1] = center ? color[1] : 0;
      raw[row + x * 4 + 2] = center ? color[2] : 0;
      raw[row + x * 4 + 3] = center ? 255 : 0;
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
  ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function rotatedAabb(w, h, theta) {
  const c = Math.abs(Math.cos(theta)), s = Math.abs(Math.sin(theta));
  return { w: c * w + s * h, h: s * w + c * h };
}

function endFixture(end, opts = {}) {
  const { colors = ['a', 'b'], rotation = Math.PI / 6 } = opts;
  const options = opts.options ?? opts;
  const prefix = end;
  const secId = prefix + '-sec';
  const swId = prefix + '-sw';
  const setScope = 'component-set:cs-' + prefix;
  const setId = 'cs-' + prefix;
  const secBox = box(0, 0, 750, 1200);
  const hostBox = box(0, 0, 420, 420);
  const section = { id: secId, scope: 'page', type: 'FRAME', role: 'sec', label: '1', name: 'sec/1', status: 'determined',
    parentId: null, ancestorIds: [], box: secBox, parentBox: secBox, pageBox: secBox };
  const panels = colors.map((value) => ({ id: 'var-' + setId + '-' + value, scope: setScope }));
  const host = { id: swId, scope: 'page', type: 'INSTANCE', role: 'switch', name: 'switch/demo', status: 'determined',
    parentId: secId, ancestorIds: [secId], box: hostBox, parentBox: hostBox, pageBox: hostBox,
    pagination: { kind: 'panels', panels }, layout: { layoutPositioning: 'ABSOLUTE' } };
  const nodes = [section, host];
  const relations = [
    { kind: 'instance-uses-variant', status: 'determined', from: pageRef(swId),
      to: { ...panels[0], componentSetId: setId } },
    ...panels.map((panel) => ({ kind: 'component-set-has-variant', status: 'determined',
      from: { id: setId, scope: setScope }, to: panel })),
  ];
  const assets = [];
  const assetBytes = {};
  const componentSets = [];
  const variantRoots = [];
  const obligations = [];
  for (const [vIndex, value] of colors.entries()) {
    if (vIndex < panels.length) {
      const pageInd = { id: 'page-ind-' + prefix + '-' + (vIndex + 1), scope: 'page', type: 'FRAME', role: 'ind',
        name: 'ind/page-' + vIndex, status: 'determined', parentId: swId, ancestorIds: [secId, swId],
        box: box(0, 0, 100, 60), parentBox: box(0, 0, 100, 60), pageBox: box(0, 0, 100, 60) };
      nodes.push(pageInd);
      relations.push({ kind: 'ind', status: 'determined', from: pageRef(pageInd.id), to: pageRef(swId) });
    }
    const rootId = 'var-' + setId + '-' + value;
    const rootBox = box(0, 0, hostBox.w, hostBox.h);
    const root = { id: rootId, scope: setScope, type: 'COMPONENT', name: 'State=' + value, parentId: setId,
      ancestorIds: [setId], status: 'determined', box: rootBox, parentBox: rootBox, pageBox: rootBox };
    const variantNodes = [root];
    const addChild = (child) => {
      const full = { scope: setScope, parentId: rootId, ancestorIds: [setId, rootId], status: 'determined',
        layout: { layoutPositioning: 'ABSOLUTE' }, ...child };
      variantNodes.push(full);
      return full;
    };
    // 面板自身主图：用于验证切页后 incoming 面板真实加载，非初页在切换前保持 data-src。
    const panelImgId = prefix + '-panel-img-' + value;
    const panelImgBox = box(20, 200, 120, 100);
    addChild({ id: panelImgId, role: 'img', type: 'RECTANGLE', name: 'img/panel-' + value,
      box: panelImgBox, parentBox: panelImgBox, pageBox: panelImgBox });
    assets.push({ end, nodeId: panelImgId, path: 'assets/' + end + '-panel-' + value + '.png',
      box: panelImgBox, width: 24, height: 24 });
    assetBytes['assets/' + end + '-panel-' + value + '.png'] = rgbaPng(
      value === colors[0] ? [60, 120, 255, 255] : [40, 200, 90, 255]);
    for (let segIndex = 0; segIndex < 2; segIndex++) {
      const segId = 'seg-' + prefix + '-' + value + '-' + segIndex;
      const segBox = box(10 + segIndex * 130, 10, 110, 80);
      addChild({ id: segId, role: 'ind', type: 'FRAME', name: 'ind-seg-' + segIndex,
        box: segBox, parentBox: segBox, pageBox: segBox });
      obligations.push({ end, kind: 'indicator', status: 'determined', subject: { id: segId, scope: setScope },
        contract: { owner: pageRef(swId), mode: 'interactive' } });
      if (!options.noSegmentImages) {
        const imgId = 'seg-img-' + prefix + '-' + value + '-' + segIndex;
        const imgLocal = box(4, 4, 24, 24);
        const imgBox = box(segBox.x + imgLocal.x, segBox.y + imgLocal.y, imgLocal.w, imgLocal.h);
        addChild({ id: imgId, role: 'img', type: 'RECTANGLE', name: 'img/seg-' + segIndex,
          parentId: segId, ancestorIds: [setId, rootId, segId], box: imgBox, parentBox: imgLocal, pageBox: imgBox });
        assets.push({ end, nodeId: imgId, path: 'assets/' + end + '-seg-' + value + '-' + segIndex + '.png',
          box: imgBox, width: 24, height: 24 });
        const palette = [[255, 40, 40, 255], [40, 220, 60, 255], [40, 80, 255, 255]];
        assetBytes['assets/' + end + '-seg-' + value + '-' + segIndex + '.png'] = rgbaPng(palette[(segIndex + vIndex) % palette.length]);
      }
      if (!options.noRotated && (segIndex === 0 || options.rotatedEverySegment)) {
        const rotId = 'seg-rot-' + prefix + '-' + value + (segIndex ? '-' + segIndex : '');
        const rw = segIndex ? 70 : 80, rh = segIndex ? 30 : 20;
        const theta = segIndex ? rotation - Math.PI / 5 : rotation;
        const aabb = rotatedAabb(rw, rh, theta);
        const rotLocal = box(30, 2, aabb.w, aabb.h);
        const rotBox = box(segBox.x + rotLocal.x, segBox.y + rotLocal.y, rotLocal.w, rotLocal.h);
        addChild({ id: rotId, type: 'RECTANGLE', name: '', status: 'skipped', why: 'art-fragment',
          parentId: segId, ancestorIds: [setId, rootId, segId], box: rotBox, parentBox: rotLocal, pageBox: rotBox,
          rotation: theta, localSize: { w: rw, h: rh },
          style: { fills: [segIndex === 0 && options.gradientRotated
            ? { type: 'GRADIENT_LINEAR', gradientHandlePositions: [{ x: 0, y: 0 }, { x: 1, y: 0 }],
              gradientStops: [{ position: 0, color: red }, { position: 1, color: blue }] }
            : { type: 'SOLID', color: segIndex ? blue : red }], strokeWeight: 4, strokeAlign: 'INSIDE',
            strokeColor: segIndex ? red : blue } });
        if (segIndex === 0 && options.omittedLocalSize) delete variantNodes[variantNodes.length - 1].localSize;
        if (segIndex === 0 && options.tamperedLocalSize) variantNodes[variantNodes.length - 1].localSize = { w: 50, h: 50 };
      }
      if (!options.noRotated && options.transparentVector && segIndex === 0) {
        const tvLocal = box(70, 4, 20, 20);
        const tvBox = box(segBox.x + tvLocal.x, segBox.y + tvLocal.y, tvLocal.w, tvLocal.h);
        addChild({ id: 'seg-trans-' + prefix + '-' + value, type: 'VECTOR', name: '', status: 'skipped', why: 'art-fragment',
          parentId: segId, ancestorIds: [setId, rootId, segId], box: tvBox, parentBox: tvLocal, pageBox: tvBox,
          localSize: { w: 20, h: 20 }, fillGeometry: [{ path: 'M0 0H20V20H0Z', windingRule: 'NONZERO' }],
          style: { fills: [{ type: 'SOLID', color: { r: 1, g: 0, b: 0, a: 0 } }] } });
      }
      if (!options.noRaster && segIndex === 1) {
        const rasterId = 'raster-rot-' + prefix + '-' + value;
        const rLocal = box(60, 40, 30, 30);
        const rBox = box(segBox.x + rLocal.x, segBox.y + rLocal.y, rLocal.w, rLocal.h);
        addChild({ id: rasterId, role: 'img', type: 'RECTANGLE', name: 'img/raster-rot',
          parentId: segId, ancestorIds: [setId, rootId, segId], box: rBox, parentBox: rLocal, pageBox: rBox,
          rotation: Math.PI / 4 });
        assets.push({ end, nodeId: rasterId, path: 'assets/' + end + '-raster-' + value + '.png',
          box: rBox, width: 24, height: 24 });
        assetBytes['assets/' + end + '-raster-' + value + '.png'] = rgbaPng([200, 160, 40, 255]);
      }
    }
    variantRoots.push({ ...root, nodes: variantNodes });
  }
  const componentSet = {
    id: setId, type: 'COMPONENT_SET', name: 'set/demo', box: box(0, 0, 100, 100),
    variants: variantRoots.map((root) => ({ id: root.id, name: root.name, nodes: root.nodes })),
    componentPropertyDefinitions: { State: { type: 'VARIANT', variantOptions: colors } },
    nodes: variantRoots.flatMap((root) => root.nodes),
  };
  componentSets.push(componentSet);
  return {
    inventory: { nodes, attachments: { componentSets }, relations, fonts: { resources: {} } },
    assets, assetBytes, colors, setId, obligations,
  };
}

function buildDual(options = {}) {
  const pc = endFixture('pc', options.pc || {});
  const mobile = endFixture('mobile', options.mobile || {});
  const assets = [...pc.assets, ...mobile.assets];
  const built = buildPage({
    baseLanguage: 'cn', ends: ['pc', 'mobile'], manifest: { fonts: [], assets }, pairing: {},
    obligations: { obligations: [...pc.obligations, ...mobile.obligations] },
    inventories: { pc: pc.inventory, mobile: mobile.inventory },
  });
  return { built, assets, assetBytes: { ...pc.assetBytes, ...mobile.assetBytes }, ends: { pc, mobile } };
}

function buildPairedDual(flags = {}) {
  const pc = endFixture('pc', flags.pc || {});
  const mobile = endFixture('mobile', flags.mobile || {});
  const pairing = { paired: [
    { pcId: 'pc-sw', mobileId: 'mobile-sw', key: 'switch' },
    { pcId: 'var-cs-pc-a', mobileId: 'var-cs-mobile-a', key: 'panel-a' },
    { pcId: 'var-cs-pc-b', mobileId: 'var-cs-mobile-b', key: 'panel-b' },
  ] };
  const built = buildPage({
    baseLanguage: 'cn', ends: ['pc', 'mobile'],
    manifest: { fonts: [], assets: [...pc.assets, ...mobile.assets] }, pairing,
    obligations: { obligations: [...pc.obligations, ...mobile.obligations] },
    inventories: { pc: pc.inventory, mobile: mobile.inventory },
  });
  return { built, assetBytes: { ...pc.assetBytes, ...mobile.assetBytes }, pc, mobile };
}

function indicatorObligationPack(built, fixture) {
  const rows = fixture.obligations.map((row, index) => ({
    id: 'indicator:mobile:' + (index + 1), kind: 'indicator', end: 'mobile', status: 'determined',
    basis: 'a'.repeat(64), subject: row.subject, evidence: { owner: row.contract.owner }, contract: row.contract,
  }));
  const body = { ruleVersion: OBLIGATIONS_RULE, source: {}, obligations: rows };
  const bytes = Buffer.from(JSON.stringify({ ...body, digest: sha256Hex(body) }));
  const meta = { baseLanguage: 'cn', ends: ['pc', 'mobile'], nodes: built.trace.nodes,
    tabBindings: built.trace.tabBindings,
    obligations: { version: OBLIGATIONS_RULE, digest: sha256Hex(body), sha256: byteDigest(bytes) } };
  return { bytes, meta, rows };
}

function buildSingle(flags = {}) {
  const pc = endFixture('pc', flags);
  const built = buildPage({
    baseLanguage: 'cn', ends: ['pc'], manifest: { fonts: [], assets: pc.assets }, pairing: {},
    obligations: { obligations: pc.obligations },
    inventories: { pc: pc.inventory },
  });
  return { built, assetBytes: pc.assetBytes, fixture: pc };
}

function pageLevelIndInventory(rects) {
  const secBox = box(0, 0, 750, 1200);
  const indBox = box(20, 20, 500, 300);
  const section = { id: 'pg-sec', scope: 'page', type: 'FRAME', role: 'sec', label: '1', name: 'sec/1', status: 'determined',
    parentId: null, ancestorIds: [], box: secBox, parentBox: secBox, pageBox: secBox };
  const ind = { id: 'pg-ind', scope: 'page', type: 'FRAME', role: 'ind', name: 'ind/page', status: 'determined',
    parentId: 'pg-sec', ancestorIds: ['pg-sec'], box: indBox, parentBox: indBox, pageBox: indBox };
  const nodes = [section, ind];
  for (const rect of rects) {
    const aabb = rotatedAabb(rect.size.w, rect.size.h, rect.rotation);
    const localBox = box(rect.x, rect.y, aabb.w, aabb.h);
    const pageBox = box(indBox.x + rect.x, indBox.y + rect.y, aabb.w, aabb.h);
    nodes.push({ id: rect.id, scope: 'page', type: 'RECTANGLE', name: '', status: 'skipped', why: 'art-fragment',
      parentId: 'pg-ind', ancestorIds: ['pg-sec', 'pg-ind'], box: pageBox, parentBox: localBox, pageBox,
      rotation: rect.rotation, ...(rect.localSize === undefined ? {} : { localSize: rect.localSize }),
      style: { fills: [{ type: 'SOLID', color: red }], strokeWeight: 4, strokeAlign: 'INSIDE', strokeColor: blue } });
  }
  return { section, ind, nodes, inventory: { nodes, attachments: { componentSets: [] }, relations: [], fonts: { resources: {} } } };
}

function inlinePage(built, base = 'http://demo.test/') {
  const css = built.files['css/styles.css'] + '\n' + built.files['css/mobile.css'];
  return built.files['cn.html']
    .replace(/<link\b[^>]*>/g, '')
    .replace(/<script\b[^>]*src="[^"]*"[^>]*><\/script>/g, '')
    .replace('<head>', '<head><base href="' + base + '">')
    .replace('</head>', '<style>' + css.replace(/<\/style>/g, '') + '</style></head>')
    .replace('</body>', '<script>' + built.files['js/config.js'] + '</script><script>'
      + built.files['js/main.js'] + '</script></body>');
}

function configOf(built) {
  return JSON.parse(JSON.parse(built.files['js/config.js'].match(/JSON\.parse\(("(?:\\.|[^"])*")\)/)[1]));
}

async function openBuilt(page, built, assetBytes) {
  const html = inlinePage(built);
  await page.route('http://demo.test/**', async (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\//, '');
    if (path === 'index.html' || path === '') {
      await route.fulfill({ contentType: 'text/html; charset=utf-8', body: html });
      return;
    }
    const bytes = assetBytes[path];
    if (bytes) await route.fulfill({ contentType: 'image/png', body: bytes });
    else await route.fulfill({ status: 404, body: '' });
  });
  await page.goto('http://demo.test/index.html', { waitUntil: 'load' });
}

const traceId = (built, end, nodeId) => built.trace.nodes.find((row) => row.end === end && row.nodeId === nodeId)?.domId;

// ── B3：同版 snapshot 局部尺寸透传与拒绝路径 ──────────────────────────────
function b3Fixture() {
  const theta30 = Math.PI / 6, theta45 = Math.PI / 4, thetaNeg = -Math.PI / 4;
  const mkRect = (id, x, y, theta, size, extra = {}) => {
    const aabb = rotatedAabb(size.x, size.y, theta);
    return { id, name: '', type: 'RECTANGLE', rotation: theta, size,
      absoluteBoundingBox: { x, y, width: extra.width ?? aabb.w, height: extra.height ?? aabb.h }, children: [], ...extra };
  };
  const sameW = rotatedAabb(80, 20, theta45).w;
  const document = {
    id: 'doc', type: 'CANVAS', children: [
      { id: 'page-pc', name: 'pc', type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width: 750, height: 1200 }, children: [
        { id: 'sec-pc', name: 'sec/1', type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width: 750, height: 1200 }, children: [
          { id: 'ind-pc', name: 'ind/dot', type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width: 100, height: 40 }, children: [
            mkRect('rot-page', 10, 10, theta30, { x: 80, y: 20 }),
            mkRect('keep-page', 100, 10, theta30, { x: 40, y: 10 }),
            mkRect('same-small', 200, 10, theta45, { x: 50, y: 50 }, { width: sameW, height: sameW }),
            mkRect('same-large', 300, 10, theta45, { x: 80, y: 20 }, { width: sameW, height: sameW }),
            mkRect('flat-page', 0, 80, 0, { x: 30, y: 10 }),
            { id: 'frame-page', name: 'grp/frame', type: 'FRAME', rotation: theta30, size: { x: 40, y: 20 },
              absoluteBoundingBox: { x: 0, y: 0, width: 40, height: 20 }, children: [] },
          ] },
          mkRect('nonind-page', 10, 200, theta30, { x: 30, y: 10 }),
        ] },
      ] },
      { id: 'page-mobile', name: 'mobile', type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width: 390, height: 800 }, children: [
        { id: 'sec-mobile', name: 'sec/1', type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width: 390, height: 800 }, children: [
          { id: 'ind-mobile', name: 'ind/dot', type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width: 100, height: 40 }, children: [
            mkRect('rot-mobile', 10, 10, thetaNeg, { x: 30, y: 10 }),
          ] },
        ] },
      ] },
      { id: 'set-1', name: 'ind/set', type: 'COMPONENT_SET', absoluteBoundingBox: { x: 0, y: 0, width: 200, height: 100 }, children: [
        { id: 'var-a', name: 'State=a', type: 'COMPONENT', absoluteBoundingBox: { x: 0, y: 0, width: 100, height: 100 }, children: [
          { id: 'cs-ind', name: 'ind/dot', type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width: 100, height: 40 }, children: [
            mkRect('rot-cs', 10, 10, thetaNeg, { x: 30, y: 10 }),
          ] },
        ] },
      ] },
    ],
  };
  const pageRow = (id, extra = {}) => ({ id, scope: 'page', type: 'RECTANGLE', ...extra });
  const pcNodes = [
    { id: 'ind-pc', scope: 'page', type: 'FRAME', role: 'ind', ancestorIds: ['page-pc', 'sec-pc'] },
    pageRow('rot-page', { rotation: theta30, ancestorIds: ['page-pc', 'sec-pc', 'ind-pc'] }),
    pageRow('keep-page', { rotation: theta30, ancestorIds: ['page-pc', 'sec-pc', 'ind-pc'], localSize: { w: 40, h: 10 } }),
    pageRow('same-small', { rotation: theta45, ancestorIds: ['page-pc', 'sec-pc', 'ind-pc'] }),
    pageRow('same-large', { rotation: theta45, ancestorIds: ['page-pc', 'sec-pc', 'ind-pc'] }),
    pageRow('flat-page', { rotation: 0, ancestorIds: ['page-pc', 'sec-pc', 'ind-pc'] }),
    { id: 'frame-page', scope: 'page', type: 'FRAME', rotation: theta30, ancestorIds: ['page-pc', 'sec-pc', 'ind-pc'] },
    pageRow('nonind-page', { rotation: theta30, ancestorIds: ['page-pc', 'sec-pc'] }),
  ];
  const mobileNodes = [
    { id: 'ind-mobile', scope: 'page', type: 'FRAME', role: 'ind', ancestorIds: ['page-mobile', 'sec-mobile'] },
    pageRow('rot-mobile', { rotation: thetaNeg, ancestorIds: ['page-mobile', 'sec-mobile', 'ind-mobile'] }),
  ];
  const csRows = [
    { id: 'cs-ind', scope: 'component-set:set-1', type: 'FRAME', role: 'ind', ancestorIds: ['set-1', 'var-a'] },
    { id: 'rot-cs', scope: 'component-set:set-1', type: 'RECTANGLE', rotation: thetaNeg,
      ancestorIds: ['set-1', 'var-a', 'cs-ind'] },
  ];
  const clone = (row) => structuredClone(row);
  const componentSet = {
    id: 'set-1', nodes: csRows.map(clone),
    variants: [{ id: 'var-a', nodes: csRows.map(clone) }],
  };
  const inventories = {
    pc: { page: { id: 'page-pc' }, nodes: pcNodes, attachments: { componentSets: [componentSet] } },
    mobile: { page: { id: 'page-mobile' }, nodes: mobileNodes, attachments: { componentSets: [] } },
  };
  return { snapshot: { document, fileVersion: 'v1' }, inventories, document, componentSet };
}

test('issue #328 B3：同版页面与组件变体透传 localSize，非目标不动，同 AABB / 近 45° 不猜方形', () => {
  const fixture = b3Fixture();
  const result = attachRotatedIndicatorSizes({ ...fixture, expectedFileVersion: 'v1' });
  assert.ok(result.updated > 0);
  const byId = (rows, id) => rows.find((row) => row.id === id);
  assert.deepEqual(byId(fixture.inventories.pc.nodes, 'rot-page').localSize, { w: 80, h: 20 });
  assert.deepEqual(byId(fixture.inventories.pc.nodes, 'keep-page').localSize, { w: 40, h: 10 });
  assert.deepEqual(byId(fixture.inventories.pc.nodes, 'same-small').localSize, { w: 50, h: 50 });
  assert.deepEqual(byId(fixture.inventories.pc.nodes, 'same-large').localSize, { w: 80, h: 20 });
  assert.equal(byId(fixture.inventories.pc.nodes, 'flat-page').localSize, undefined);
  assert.equal(byId(fixture.inventories.pc.nodes, 'frame-page').localSize, undefined);
  assert.equal(byId(fixture.inventories.pc.nodes, 'nonind-page').localSize, undefined);
  assert.deepEqual(byId(fixture.inventories.mobile.nodes, 'rot-mobile').localSize, { w: 30, h: 10 });
  for (const rows of [fixture.componentSet.nodes, fixture.componentSet.variants[0].nodes]) {
    assert.deepEqual(byId(rows, 'rot-cs').localSize, { w: 30, h: 10 });
    assert.equal(byId(rows, 'cs-ind').localSize, undefined);
  }
});

test('issue #328 B3：错作用域/错类型/错 ID/缺证/冲突/歧义/版本不符均显式拒绝', () => {
  const cases = [
    ['wrong-scope', (fx) => {
      fx.inventories.pc.nodes.find((row) => row.id === 'rot-page').ancestorIds = ['page-pc', 'sec-pc', 'other-ind'];
      // 另一个 ind 仍用于识别，但实际祖先链不匹配
    }, /祖先链|错作用域/],
    ['wrong-type', (fx) => {
      const raw = fx.document.children[0].children[0].children[0].children[0];
      raw.type = 'FRAME';
    }, /类型|RECTANGLE/],
    ['wrong-id', (fx) => {
      fx.inventories.pc.nodes.find((row) => row.id === 'rot-page').id = 'rot-missing';
    }, /找不到|错作用域|错 ID/],
    ['missing-evidence', (fx) => {
      delete fx.document.children[0].children[0].children[0].children[0].size;
    }, /缺证|size/],
    ['conflict', (fx) => {
      fx.inventories.pc.nodes.find((row) => row.id === 'rot-page').localSize = { w: 32, h: 12 };
    }, /冲突/],
    ['ambiguous', (fx) => {
      fx.document.children[0].children[0].children[0].children.push(
        structuredClone(fx.document.children[0].children[0].children[0].children[0]));
    }, /重复|歧义/],
  ];
  for (const [name, mutate, pattern] of cases) {
    const fixture = b3Fixture();
    mutate(fixture);
    assert.throws(() => attachRotatedIndicatorSizes({ ...fixture, expectedFileVersion: 'v1' }), pattern, name);
  }
  const version = b3Fixture();
  assert.throws(() => attachRotatedIndicatorSizes({ ...version, expectedFileVersion: 'v2' }), /版本/);
});

test('issue #328 B3：同 ID 跨端/跨 scope 角色隔离与仅目标版本门禁', () => {
  const fixture = b3Fixture();
  const theta = Math.PI / 6;
  const sharedSize = { x: 20, y: 10 };
  const aabb = rotatedAabb(sharedSize.x, sharedSize.y, theta);
  const sharedNode = (x = 0) => ({ id: 'shared-rot', name: '', type: 'RECTANGLE', rotation: theta, size: sharedSize,
    absoluteBoundingBox: { x, y: 0, width: aabb.w, height: aabb.h }, children: [] });
  const pcPage = fixture.document.children[0];
  const pcInd = pcPage.children[0].children[0];
  pcInd.children.push(sharedNode(400));
  fixture.inventories.pc.nodes.push({ id: 'shared-rot', scope: 'page', type: 'RECTANGLE', rotation: theta,
    ancestorIds: ['page-pc', 'sec-pc', 'ind-pc'] });
  // 同端 component-set scope：同 ID/同旋转但祖先不是 ind，必须保持非目标不动。
  const csVariant = fixture.document.children[2].children[0];
  const csPlain = { id: 'plane-cs', name: 'grp/plain', type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width: 100, height: 100 },
    children: [sharedNode(500)] };
  csVariant.children.push(csPlain);
  fixture.inventories.pc.attachments.componentSets[0].nodes.push(
    { id: 'plane-cs', scope: 'component-set:set-1', type: 'FRAME', role: 'grp', ancestorIds: ['set-1', 'var-a'] },
    { id: 'shared-rot', scope: 'component-set:set-1', type: 'RECTANGLE', rotation: theta,
      ancestorIds: ['set-1', 'var-a', 'plane-cs'] });
  fixture.inventories.pc.attachments.componentSets[0].variants[0].nodes.push(
    { id: 'shared-rot', scope: 'component-set:set-1', type: 'RECTANGLE', rotation: theta,
      ancestorIds: ['set-1', 'var-a', 'plane-cs'] });
  // 跨端 scope：mobile 页同 ID/同旋转但祖先角色不是 ind。
  const mobileSec = fixture.document.children[1].children[0];
  const mobilePlain = { id: 'plane-mobile', name: 'grp/plain', type: 'FRAME',
    absoluteBoundingBox: { x: 0, y: 0, width: 100, height: 100 }, children: [sharedNode(600)] };
  mobileSec.children.push(mobilePlain);
  fixture.inventories.mobile.nodes.push(
    { id: 'plane-mobile', scope: 'page', type: 'FRAME', role: 'grp', ancestorIds: ['page-mobile', 'sec-mobile'] },
    { id: 'shared-rot', scope: 'page', type: 'RECTANGLE', rotation: theta,
      ancestorIds: ['page-mobile', 'sec-mobile', 'plane-mobile'] });
  const result = attachRotatedIndicatorSizes({ ...fixture, scopeFileVersion: 'v1' });
  assert.ok(result.updated > 0);
  const sharedPage = fixture.inventories.pc.nodes.find((row) => row.id === 'shared-rot');
  assert.deepEqual(sharedPage.localSize, { w: 20, h: 10 }, '当前端当前 page scope 的 ind 目标仍应补尺寸');
  assert.equal(fixture.inventories.mobile.nodes.find((row) => row.id === 'shared-rot').localSize, undefined,
    '跨端同 ID 但角色非 ind 不得被另一端的 ind 角色污染');
  for (const rows of [fixture.inventories.pc.attachments.componentSets[0].nodes,
    fixture.inventories.pc.attachments.componentSets[0].variants[0].nodes]) {
    assert.equal(rows.find((row) => row.id === 'shared-rot').localSize, undefined,
      '同端跨 scope 同 ID 但角色非 ind 必须保持非目标不动');
  }
  // 仅需补目标时 snapshot.fileVersion 与 scope.fileVersion 必须非空且相等。
  for (const mutate of [
    (fx) => { delete fx.snapshot.fileVersion; },
    (fx) => { fx.snapshot.fileVersion = ''; },
    (fx) => { fx.snapshot.fileVersion = null; },
  ]) {
    const bad = b3Fixture();
    mutate(bad);
    assert.throws(() => attachRotatedIndicatorSizes({ ...bad, scopeFileVersion: 'v1' }), /版本|fileVersion/);
  }
  for (const scopeVersion of ['', null, undefined, 'v2']) {
    const bad = b3Fixture();
    assert.throws(() => attachRotatedIndicatorSizes({ ...bad, scopeFileVersion: scopeVersion }), /版本|fileVersion/);
  }
  // 无目标旧包不受版本门禁影响：snapshot/scope 版本缺失也返回 0 且不改清单。
  const noTarget = {
    snapshot: { document: { id: 'doc2', type: 'CANVAS', children: [{ id: 'page-pc2', name: 'pc', type: 'FRAME', children: [] }] } },
    inventories: { pc: { page: { id: 'page-pc2' }, nodes: [], attachments: { componentSets: [] } } },
    scopeFileVersion: '',
  };
  assert.deepEqual(attachRotatedIndicatorSizes(noTarget), { updated: 0 });
});

// ── C2：旋转矩形局部尺寸、AABB、像素与描边；旧包/篡改拒绝；已栅格化不二次旋转 ──
test('issue #328 C2：旋转矩形沿用原外框和 viewBox，同 AABB 不同长宽各自旋转，局部尺寸缺/错显式失败', () => {
  const { built, ends } = buildDual();
  const pcTrace = built.trace.nodes.filter((row) => row.end === 'pc');
  const rotId = pcTrace.find((row) => row.nodeId === 'seg-rot-pc-a').domId;
  const html = built.files['cn.html'];
  assert.ok(html.includes('id="' + rotId + '"'));
  const block = html.slice(html.indexOf('id="' + rotId + '"'), html.indexOf('</span>', html.indexOf('id="' + rotId + '"')));
  assert.match(block, /viewBox="0 0 [0-9.]+ [0-9.]+"/);
  assert.match(block, /<g transform="translate\([0-9.]+ [0-9.]+\) rotate\([0-9.]+\) translate\(-40 -10\)">/);
  assert.match(block, /<rect width="80" height="20"/);
  assert.match(block, /<clipPath id="[^"]+"><rect width="80" height="20"/);
  assert.match(block, /stroke-width="8"/);
  // 栅格化节点只输出 img，不生成旋转原语。
  const rasterTrace = pcTrace.find((row) => row.nodeId === 'raster-rot-pc-a');
  assert.ok(rasterTrace && !rasterTrace.shapeArt);
  assert.ok(html.includes('data-src="assets/pc-raster-a.png"'));
  assert.ok(!html.includes('data-vector-node="raster-rot-pc-a"'));
  // 同 AABB 不同长宽：两个 45° 矩形外框相同但局部尺寸不同。
  const same = [{ id: 'one', localSize: { w: 80, h: 20 } }, { id: 'two', localSize: { w: 50, h: 50 } }];
  const w = rotatedAabb(80, 20, Math.PI / 4).w;
  const mkInventory = () => {
    const scope = 'component-set:cs-same';
    const panels = [{ id: 'var-a', scope }, { id: 'var-b', scope }];
    const section = { id: 'sec', scope: 'page', type: 'FRAME', role: 'sec', label: '1', name: 'sec/1', status: 'determined',
      parentId: null, ancestorIds: [], box: box(0, 0, 400, 400), parentBox: box(0, 0, 400, 400), pageBox: box(0, 0, 400, 400) };
    const host = { id: 'sw', scope: 'page', type: 'INSTANCE', role: 'switch', status: 'determined',
      parentId: 'sec', ancestorIds: ['sec'], box: box(0, 0, 400, 400), parentBox: box(0, 0, 400, 400), pageBox: box(0, 0, 400, 400),
      pagination: { kind: 'panels', panels }, layout: { layoutPositioning: 'ABSOLUTE' } };
    const nodes = [section, host];
    const relations = [{ kind: 'instance-uses-variant', status: 'determined', from: pageRef('sw'),
      to: { ...panels[0], componentSetId: 'cs-same' } }, ...panels.map((p) => ({ kind: 'component-set-has-variant',
      status: 'determined', from: { id: 'cs-same', scope }, to: p }))];
    for (let i = 0; i < 2; i++) {
      const pind = { id: 'pi-' + i, scope: 'page', type: 'FRAME', role: 'ind', status: 'determined',
        parentId: 'sw', ancestorIds: ['sec', 'sw'], box: box(0, 0, 100, 100), parentBox: box(0, 0, 100, 100), pageBox: box(0, 0, 100, 100) };
      nodes.push(pind);
      relations.push({ kind: 'ind', status: 'determined', from: pageRef(pind.id), to: pageRef('sw') });
    }
    const roots = panels.map((panel, i) => {
      const value = ['a', 'b'][i];
      const root = { id: panel.id, scope, type: 'COMPONENT', name: 'State=' + value, parentId: 'cs-same',
        ancestorIds: ['cs-same'], status: 'determined', box: box(0, 0, 300, 200), parentBox: box(0, 0, 300, 200), pageBox: box(0, 0, 300, 200) };
      const segs = [0, 1].map((segIndex) => {
        const segId = 'seg-' + value + '-' + segIndex;
        return { id: segId, scope, type: 'FRAME', role: 'ind', status: 'determined', parentId: panel.id,
          ancestorIds: ['cs-same', panel.id], box: box(10 + segIndex * 120, 10, 100, 100),
          parentBox: box(10 + segIndex * 120, 10, 100, 100), pageBox: box(10 + segIndex * 120, 10, 100, 100),
          __children: [] };
      });
      const children = [...segs];
      for (const [sIndex, seg] of segs.entries()) {
        const spec = same[(sIndex + i) % 2];
        const rot = { id: 'same-rot-' + value + '-' + sIndex, scope, type: 'RECTANGLE', name: '', status: 'skipped',
          why: 'art-fragment', parentId: seg.id, ancestorIds: ['cs-same', panel.id, seg.id],
          rotation: Math.PI / 4, size: { x: spec.localSize.w, y: spec.localSize.h }, localSize: spec.localSize,
          box: box(0, 0, w, w), parentBox: box(0, 0, w, w), pageBox: box(0, 0, w, w),
          style: { fills: [{ type: 'SOLID', color: red }] } };
        children.push(rot);
      }
      const variantNodes = [root, ...children.map(({ __children, ...row }) => row)];
      return { root, variantNodes };
    });
    const componentSet = {
      id: 'cs-same', type: 'COMPONENT_SET', name: 'set/same', box: box(0, 0, 100, 100),
      variants: roots.map(({ root, variantNodes }) => ({ id: root.id, name: root.name, nodes: variantNodes })),
      componentPropertyDefinitions: { State: { type: 'VARIANT', variantOptions: ['a', 'b'] } },
      nodes: roots.flatMap(({ variantNodes }) => variantNodes),
    };
    return { nodes, relations, attachments: { componentSets: [componentSet] }, fonts: { resources: {} } };
  };
  const sameBuilt = buildPage({ baseLanguage: 'cn', ends: ['mobile'], manifest: { fonts: [], assets: [] }, pairing: {},
    inventories: { mobile: mkInventory() } });
  const sameHtml = sameBuilt.files['cn.html'];
  assert.match(sameHtml, /translate\(-40 -10\)/);
  assert.match(sameHtml, /translate\(-25 -25\)/);
  const viewBoxes = [...sameHtml.matchAll(/viewBox="0 0 ([0-9.]+) ([0-9.]+)"/g)]
    .map((match) => [Number(match[1]), Number(match[2])]);
  assert.ok(viewBoxes.some(([vw, vh]) => Math.abs(vw - w) < 0.01 && Math.abs(vh - w) < 0.01));
  // 旧包（缺 localSize）与篡改（localSize 与外框不符）显式失败，不从 AABB 反推。
  assert.throws(() => buildDual({ pc: { omittedLocalSize: true } }), /缺可靠局部尺寸|旧包/);
  assert.throws(() => buildDual({ pc: { tamperedLocalSize: true } }), /不符|拒绝从 AABB/);
});

test('issue #328 C2：页级 ind 下旋转矩形同样走 localSize，缺证据/篡改显式失败', () => {
  const theta = -Math.PI / 6;
  const fixture = pageLevelIndInventory([{ id: 'page-rot', x: 20, y: 20, rotation: theta, size: { w: 80, h: 20 }, localSize: { w: 80, h: 20 } }]);
  const built = buildPage({ baseLanguage: 'cn', ends: ['pc'], manifest: { fonts: [], assets: [] }, pairing: {},
    inventories: { pc: fixture.inventory } });
  const shapeRow = built.trace.nodes.find((row) => row.nodeId === 'page-rot');
  assert.ok(shapeRow?.shapeArt && shapeRow.shapeSvg, '页级 ind 目标应渲染并带预期 SVG 证据');
  const html = built.files['cn.html'];
  const block = html.slice(html.indexOf('id="' + shapeRow.domId + '"'), html.indexOf('</span>', html.indexOf('id="' + shapeRow.domId + '"')));
  assert.match(block, /<g transform="translate\([0-9.]+ [0-9.]+\) rotate\(-29\.9[0-9]+\) translate\(-40 -10\)">/);
  assert.match(block, /<rect width="80" height="20"/);
  const missing = pageLevelIndInventory([{ id: 'page-rot', x: 20, y: 20, rotation: theta, size: { w: 80, h: 20 } }]);
  assert.throws(() => buildPage({ baseLanguage: 'cn', ends: ['pc'], manifest: { fonts: [], assets: [] }, pairing: {},
    inventories: { pc: missing.inventory } }), /缺可靠局部尺寸|旧包/);
  const tampered = pageLevelIndInventory([{ id: 'page-rot', x: 20, y: 20, rotation: theta, size: { w: 80, h: 20 }, localSize: { w: 50, h: 50 } }]);
  assert.throws(() => buildPage({ baseLanguage: 'cn', ends: ['pc'], manifest: { fonts: [], assets: [] }, pairing: {},
    inventories: { pc: tampered.inventory } }), /不符|拒绝从 AABB/);
  // 非 ind 目标不改旋转、不写预期证据。
  const nonTarget = pageLevelIndInventory([{ id: 'page-rot', x: 20, y: 20, rotation: theta, size: { w: 80, h: 20 }, localSize: { w: 80, h: 20 } }]);
  nonTarget.nodes.push({ id: 'plain-rot', scope: 'page', type: 'RECTANGLE', name: '', status: 'skipped', why: 'art-fragment',
    parentId: 'pg-sec', ancestorIds: ['pg-sec'], box: box(300, 20, 79.282, 57.320), parentBox: box(300, 20, 79.282, 57.320),
    pageBox: box(300, 20, 79.282, 57.320), rotation: theta, localSize: { w: 80, h: 20 },
    style: { fills: [{ type: 'SOLID', color: red }] } });
  const plainBuilt = buildPage({ baseLanguage: 'cn', ends: ['pc'], manifest: { fonts: [], assets: [] }, pairing: {},
    inventories: { pc: nonTarget.inventory } });
  const plainRow = plainBuilt.trace.nodes.find((row) => row.nodeId === 'plain-rot');
  assert.ok(plainRow?.shapeArt && plainRow.shapeSvg === undefined, '非 ind 原语不写预期 SVG 证据');
  const plainBlock = plainBuilt.files['cn.html'].slice(plainBuilt.files['cn.html'].indexOf('id="' + plainRow.domId + '"'));
  assert.doesNotMatch(plainBlock.slice(0, plainBlock.indexOf('</span>') + 7), /<g transform=/);
});

test('issue #328 页级 ind 负角度/近 45° 像素对照', {
  skip: combineSkip(skipWithoutPlaywright(), skipWithoutPngjs()),
}, async () => {
  const { browser } = await launchChromium();
  const PNG = loadPngClass();
  const rects = [
    { id: 'page-neg', x: 20, y: 20, rotation: -Math.PI / 6, size: { w: 80, h: 20 }, localSize: { w: 80, h: 20 } },
    { id: 'page-45', x: 180, y: 20, rotation: Math.PI / 4, size: { w: 80, h: 20 }, localSize: { w: 80, h: 20 } },
  ];
  const fixture = pageLevelIndInventory(rects);
  const built = buildPage({ baseLanguage: 'cn', ends: ['pc'], manifest: { fonts: [], assets: [] }, pairing: {},
    inventories: { pc: fixture.inventory } });
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
    await page.setContent(inlinePage(built), { waitUntil: 'load' });
    for (const rect of rects) {
      const row = built.trace.nodes.find((item) => item.nodeId === rect.id);
      const svgBox = await page.locator('#' + row.domId + ' svg.rect-art').boundingBox();
      const aabb = rotatedAabb(rect.size.w, rect.size.h, rect.rotation);
      assert.ok(Math.abs(svgBox.width / svgBox.height - aabb.w / aabb.h) < 0.05, rect.id + ' AABB 比例');
      const png = PNG.sync.read(await page.screenshot({ clip: svgBox }));
      const pixel = (x, y) => {
        const px = Math.round(x), py = Math.round(y);
        const i = (py * png.width + px) * 4;
        return [png.data[i], png.data[i + 1], png.data[i + 2]];
      };
      const center = pixel(png.width / 2, png.height / 2);
      assert.ok(center[0] > 180 && center[1] < 100 && center[2] < 100, rect.id + ' 中心填充 ' + center);
      const corner = pixel(2, 2);
      assert.ok(corner[0] < 60 && corner[1] < 60 && corner[2] < 80, rect.id + ' AABB 角底 ' + corner);
      const scale = png.width / aabb.w;
      const sx = png.width / 2 + 38 * Math.cos(rect.rotation) * scale;
      const sy = png.height / 2 + 38 * Math.sin(rect.rotation) * scale;
      const stroke = pixel(sx, sy);
      assert.ok(stroke[2] > 150 && stroke[0] < 120, rect.id + ' 内描边 ' + stroke);
    }
    await page.close();
  } finally { await browser.close(); }
});

test('issue #328 浏览器：透明角、中心/边角像素、描边与真实加载/点击/切回/真实拖拽', {
  skip: combineSkip(skipWithoutPlaywright(), skipWithoutPngjs()),
}, async () => {
  const { browser } = await launchChromium();
  const { built, assetBytes, ends } = buildDual();
  const config = configOf(built);
  const PNG = loadPngClass();
  try {
    for (const [end, viewport] of [['pc', { width: 1200, height: 800 }], ['mobile', { width: 390, height: 800 }]]) {
      const context = await browser.newContext({ viewport, hasTouch: end === 'mobile' });
      const page = await context.newPage();
      await openBuilt(page, built, assetBytes);
      const owner = traceId(built, end, end + '-sw');
      const expectation = buildIndicatorExpectation({ meta: { nodes: built.trace.nodes },
        config, end, owner });
      try {
        assert.equal(expectation.errors.length, 0, JSON.stringify(expectation));
        assert.equal(expectation.panels.length, 2);
        // 初始只加载当前面板主图，隐藏面板不预载。
        const panelA = expectation.panels[0].domId;
        const panelB = expectation.panels[1].domId;
        const initialImages = await page.evaluate(({ a, b }) => {
          const inspect = (panelId, imageId) => {
            const panel = document.getElementById(panelId);
            const img = panel?.querySelector('img');
            return { panelId, hasSrc: Boolean(img?.getAttribute('src')), hasDataSrc: img?.hasAttribute('data-src') ?? false };
          };
          return { a: inspect(a, null), b: inspect(b, null) };
        }, { a: panelA, b: panelB });
        assert.equal(initialImages.a.hasDataSrc, false);
        assert.equal(initialImages.b.hasDataSrc, true, '隐藏页主图不得在初载被预载');
        const audit = await auditIndicators(page, owner, expectation);
        assert.ok(audit.length >= 4);
        assert.ok(audit.every((row) => row.ok), JSON.stringify(audit.filter((row) => !row.ok)));
        // 点第二页：真实命中、面板自身变体、非初页图片解码。
        const segB = traceId(built, end, 'seg-' + end + '-a-1');
        const segA = traceId(built, end, 'seg-' + end + '-a-0');
        assert.ok(segA && segB);
        const boxB = await page.locator('[data-carousel-page="1"][data-carousel-target="' + owner + '"]:visible').boundingBox();
        await page.mouse.click(boxB.x + boxB.width / 2, boxB.y + boxB.height / 2);
        await page.waitForFunction(() => !document.querySelector('[data-moving-track]'));
        const after = await page.evaluate(({ panelB, owner }) => {
          const panel = document.getElementById(panelB);
          const img = panel?.querySelector('img');
          const pressed = [...document.querySelectorAll('button[data-carousel-segment][data-carousel-target="' + owner + '"]:not([data-carousel-segment-static])')]
            .filter((node) => node.checkVisibility() && !node.closest('[hidden],[inert]'))
            .map((node) => [node.id, node.dataset.carouselPage, node.getAttribute('aria-pressed')]);
          return { panelVisible: Boolean(panel && !panel.hidden && !panel.inert && panel.checkVisibility()),
            imgSrc: img?.getAttribute('src') ?? null, imgDataSrc: img?.hasAttribute('data-src') ?? true,
            complete: Boolean(img?.complete), naturalWidth: img?.naturalWidth ?? 0, pressed };
        }, { panelB, owner });
        assert.equal(after.panelVisible, true);
        assert.match(after.imgSrc ?? '', new RegExp('assets/' + end + '-panel-' + ends[end].colors[1] + '\\.png'));
        assert.equal(after.imgDataSrc, false);
        assert.equal(after.complete && after.naturalWidth > 0, true);
        assert.equal(after.pressed.filter((row) => row[2] === 'true').length, 1);
        const expectedBIds = expectation.panels[1].segments.map((segment) => segment.domId);
        assert.ok(after.pressed.every((row) => expectedBIds.includes(row[0])), JSON.stringify({ pressed: after.pressed, expectedBIds }));
        assert.equal(after.pressed.find((row) => row[2] === 'true')[1], '1');
        // 切回第一页重新核验。
        const boxA = await page.locator('[data-carousel-page="0"][data-carousel-target="' + owner + '"]:visible').boundingBox();
        await page.mouse.click(boxA.x + boxA.width / 2, boxA.y + boxA.height / 2);
        await page.waitForFunction(() => !document.querySelector('[data-moving-track]'));
        const restored = await auditIndicators(page, owner, expectation);
        assert.ok(restored.every((row) => row.ok), JSON.stringify(restored.filter((row) => !row.ok)));

        if (end === 'pc') {
          // AABB 与中心/边角像素、内描边。
          const rotId = traceId(built, 'pc', 'seg-rot-pc-a');
          const svgBox = await page.locator('#' + rotId + ' svg.rect-art').boundingBox();
          const theta = Math.PI / 6;
          const aabb = rotatedAabb(80, 20, theta);
          assert.ok(Math.abs(svgBox.width / svgBox.height - aabb.w / aabb.h) < 0.05);
          const png = PNG.sync.read(await page.screenshot({ clip: svgBox }));
          const pixel = (x, y) => {
            const px = Math.round(x), py = Math.round(y);
            const i = (py * png.width + px) * 4;
            return [png.data[i], png.data[i + 1], png.data[i + 2]];
          };
          const center = pixel(png.width / 2, png.height / 2);
          assert.ok(center[0] > 180 && center[1] < 100 && center[2] < 100, '中心应为填充色 ' + center);
          const corner = pixel(2, 2);
          assert.ok(corner[0] < 60 && corner[1] < 60 && corner[2] < 80, 'AABB 角应透明/露底色 ' + corner);
          const scale = png.width / aabb.w;
          const sx = png.width / 2 + 38 * Math.cos(theta) * scale;
          const sy = png.height / 2 + 38 * Math.sin(theta) * scale;
          const stroke = pixel(sx, sy);
          assert.ok(stroke[2] > 150 && stroke[0] < 120, '内描边应命中描边色 ' + stroke);
          // 透明角 PNG 原样解码，中心有色、角透明。
          const segImgId = traceId(built, 'pc', 'seg-img-pc-a-0');
          const decoded = await page.evaluate(async (id) => {
            const host = document.getElementById(id);
            const img = host?.querySelector('img');
            if (!img) return null;
            await img.decode();
            const canvas = document.createElement('canvas');
            canvas.width = img.naturalWidth; canvas.height = img.naturalHeight;
            const ctx = canvas.getContext('2d');
            ctx.drawImage(img, 0, 0);
            const at = (x, y) => [...ctx.getImageData(x, y, 1, 1).data];
            return { w: img.naturalWidth, h: img.naturalHeight, center: at(12, 12), corner: at(0, 0) };
          }, segImgId);
          assert.equal(decoded?.corner?.[3], 0, '素材透明角必须保持透明');
          assert.equal(decoded?.center?.[3], 255);
        }
        if (end === 'mobile') {
          // 真实触摸拖拽切页，拖动后自动重验指示器与图片。
          const row = { owner, id: owner, ids: expectation.panels.map((panel) => panel.domId), perPage: 1, pageCount: 2 };
          const swipe = await auditTouchPages(page, context, row, expectation);
          assert.ok(swipe.ok, JSON.stringify(swipe));
          assert.ok(swipe.steps.length === 2);
          assert.ok(swipe.steps.every((step) => step.indicator?.ok), JSON.stringify(swipe.steps.map((step) => step.indicator)));
        }
      } finally { await context.close(); }
    }
    // 无动画（reduced-motion）路径：点击后 incoming 面板图片也要真实加载。
    const reducedContext = await browser.newContext({ viewport: { width: 1200, height: 800 }, reducedMotion: 'reduce' });
    const reducedPage = await reducedContext.newPage();
    try {
      await openBuilt(reducedPage, built, assetBytes);
      const owner = traceId(built, 'pc', 'pc-sw');
      const expectation = buildIndicatorExpectation({ meta: { nodes: built.trace.nodes }, config, end: 'pc', owner });
      const panelB = expectation.panels[1].domId;
      const before = await reducedPage.evaluate((id) => document.getElementById(id)?.querySelector('img')?.hasAttribute('data-src'), panelB);
      assert.equal(before, true);
      const hit = await reducedPage.locator('[data-carousel-page="1"][data-carousel-target="' + owner + '"]:visible').boundingBox();
      await reducedPage.mouse.click(hit.x + hit.width / 2, hit.y + hit.height / 2);
      await reducedPage.waitForFunction((id) => {
        const img = document.getElementById(id)?.querySelector('img');
        return img && !img.hasAttribute('data-src') && img.complete && img.naturalWidth > 0;
      }, panelB, { timeout: 3000 });
      const audit = await auditIndicators(reducedPage, owner, expectation);
      assert.ok(audit.every((row) => row.ok));
    } finally { await reducedContext.close(); }
  } finally { await browser.close(); }
});

test('issue #328 负例：丢图/坏 src/仅 data-src/错 pressed/错面板/漏 target/整组消失/底色描边污染均判失败', {
  skip: combineSkip(skipWithoutPlaywright(), skipWithoutPngjs()),
}, async () => {
  const { browser } = await launchChromium();
  const { built, assetBytes } = buildDual();
  const config = configOf(built);
  const owner = traceId(built, 'pc', 'pc-sw');
  const expectation = buildIndicatorExpectation({ meta: { nodes: built.trace.nodes }, config, end: 'pc', owner });
  const segPaths = ['seg-pc-a-0', 'seg-pc-a-1'].map((id) => traceId(built, 'pc', id));
  const panelA = expectation.panels[0].domId;
  const panelB = expectation.panels[1].domId;
  const defects = [
    ['丢图', 'remove-image', /asset-image-missing/],
    ['错误 src', 'wrong-src', /asset-wrong-src|segment-wrong-image/],
    ['失效 src', 'broken-src', /asset-wrong-src|asset-decode/],
    ['仅 data-src', 'data-src-only', /asset-data-src|asset-decode|asset-wrong-src/],
    ['错 pressed', 'wrong-pressed', /pressed-index/],
    ['错面板', 'wrong-panel', /active-panel-count/],
    ['漏 target', 'missing-target', /segment-target/],
    ['漏段', 'missing-segment', /visible-segment-count|missing-segment|segment-indices/],
    ['整组绑定消失', 'remove-all-segments', /visible-segment-count|missing-segment|segment-indices/],
    ['底色描边污染', 'style-pollution', /segment-background-polluted|segment-shadow-polluted|segment-border-polluted|segment-radius-polluted/],
  ];
  try {
    for (const [name, kind, pattern] of defects) {
      const context = await browser.newContext({ viewport: { width: 1200, height: 800 } });
      const page = await context.newPage();
      try {
        await openBuilt(page, built, assetBytes);
        await page.evaluate(({ kind, seg0, seg1, panelA, panelB }) => {
          const dom = document;
          const image0 = () => dom.querySelector('#' + seg0 + ' img');
          if (kind === 'remove-image') image0()?.remove();
          else if (kind === 'wrong-src') image0()?.setAttribute('src', 'http://demo.test/assets/not-expected.png');
          else if (kind === 'broken-src') image0()?.setAttribute('src', 'data:image/png;base64,AAAA');
          else if (kind === 'data-src-only') {
            const img = image0();
            img?.removeAttribute('src');
            img?.setAttribute('data-src', 'assets/pc-seg-a-0.png');
          } else if (kind === 'wrong-pressed') {
            const buttons = [...dom.querySelectorAll('#' + panelA + ' button[data-carousel-segment]')];
            buttons[0]?.setAttribute('aria-pressed', 'false');
            buttons[1]?.setAttribute('aria-pressed', 'true');
          } else if (kind === 'wrong-panel') {
            const panel = dom.getElementById(panelB);
            if (panel) { panel.hidden = false; panel.inert = false; }
          } else if (kind === 'missing-target') {
            dom.querySelector('#' + seg1)?.removeAttribute('data-carousel-target');
          } else if (kind === 'missing-segment') {
            dom.querySelector('#' + seg1)?.remove();
          } else if (kind === 'remove-all-segments') {
            dom.querySelectorAll('[data-carousel-segment]').forEach((node) => node.remove());
          } else if (kind === 'style-pollution') {
            const node = dom.querySelector('#' + seg0);
            node?.style.setProperty('background', 'rgb(220, 229, 245)');
            node?.style.setProperty('box-shadow', '0 0 0 1px rgb(37, 35, 59)');
            node?.style.setProperty('border', '1px solid red');
            node?.style.setProperty('border-radius', '1em');
          }
        }, { kind, seg0: segPaths[0], seg1: segPaths[1], panelA, panelB });
        const facts = await auditIndicators(page, owner, expectation);
        assert.ok(facts.length > 0, name + ' 应仍有预期段事实');
        const failures = facts.filter((row) => !row.ok);
        assert.ok(failures.length > 0, name + ' 必须判失败：' + JSON.stringify(facts));
        const detail = JSON.stringify(failures);
        assert.match(detail, pattern, name + ' 失败原因不符：' + detail);
        if (name === '整组绑定消失') {
          // 不允许因实际 DOM 无绑定就返回空而漏报；保留预期段 id 供 D13 证据落账。
          assert.ok(facts.every((row) => segPaths.includes(row.id) || expectation.panels.some((panel) => panel.segments.some((seg) => seg.domId === row.id))));
        }
      } finally { await context.close(); }
    }
  } finally { await browser.close(); }
});

test('issue #328 D08 SVG 预期绘制证据：互换/错色/错旋转/错几何/额外图片/缺预期/透明占位', {
  skip: combineSkip(skipWithoutPlaywright(), skipWithoutPngjs()),
}, async () => {
  const { browser } = await launchChromium();
  const { built, assetBytes } = buildSingle({ rotatedEverySegment: true, transparentVector: true });
  const config = configOf(built);
  const owner = traceId(built, 'pc', 'pc-sw');
  const expectation = buildIndicatorExpectation({ meta: { nodes: built.trace.nodes }, config, end: 'pc', owner });
  const rectShapes = expectation.panels[0].segments.map((segment) =>
    segment.shapes.find((shape) => shape.nodeId?.startsWith('seg-rot-')));
  const transShape = expectation.panels[0].segments[0].shapes.find((shape) => shape.nodeId?.startsWith('seg-trans-'));
  assert.ok(rectShapes[0]?.expectedSvg && rectShapes[1]?.expectedSvg && transShape?.expectedSvg);
  const shape0 = rectShapes[0], shape1 = rectShapes[1];
  const PIXEL = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
  try {
    // 正常对照通过（含透明占位：无可见描绘不要求 painted）。
    {
      const context = await browser.newContext({ viewport: { width: 1200, height: 800 } });
      const page = await context.newPage();
      try {
        await openBuilt(page, built, assetBytes);
        const facts = await auditIndicators(page, owner, expectation);
        assert.ok(facts.every((row) => row.ok), JSON.stringify(facts.filter((row) => !row.ok)));
      } finally { await context.close(); }
    }
    const defects = [
      ['已绘制 SVG 互换', 'swap-svg', { a: shape0.domId, b: shape1.domId }, /shape-drawing-mismatch|shape-viewbox-mismatch/],
      ['CSS 覆盖错色', 'css-color', { id: shape0.domId }, /shape-drawing-mismatch/],
      ['错旋转', 'wrong-rotate', { id: shape0.domId }, /shape-drawing-mismatch/],
      ['错几何', 'wrong-geometry', { id: shape0.domId }, /shape-drawing-mismatch/],
      ['透明占位变有色', 'opaque-transparent', { id: transShape.domId }, /shape-drawing-mismatch/],
    ];
    for (const [name, kind, data, pattern] of defects) {
      const context = await browser.newContext({ viewport: { width: 1200, height: 800 } });
      const page = await context.newPage();
      try {
        await openBuilt(page, built, assetBytes);
        await page.evaluate(({ kind, data }) => {
          const dom = document;
          if (kind === 'swap-svg') {
            const a = dom.getElementById(data.a).querySelector('svg');
            const b = dom.getElementById(data.b).querySelector('svg');
            const temp = a.innerHTML;
            a.innerHTML = b.innerHTML;
            b.innerHTML = temp;
          } else if (kind === 'css-color') {
            const style = dom.createElement('style');
            style.textContent = '#' + data.id + ' svg rect, #' + data.id + ' svg path { fill: rgb(0, 255, 0) !important; }';
            dom.head.append(style);
          } else if (kind === 'wrong-rotate') {
            const g = dom.getElementById(data.id).querySelector('svg g');
            if (g) g.setAttribute('transform', 'translate(40 40) rotate(90) translate(-40 -10)');
          } else if (kind === 'wrong-geometry') {
            const rect = [...dom.getElementById(data.id).querySelectorAll('svg rect')].find((node) => !node.closest('clipPath'));
            if (rect) rect.setAttribute('width', '40');
          } else if (kind === 'opaque-transparent') {
            const path = dom.getElementById(data.id).querySelector('svg path');
            if (path) path.setAttribute('fill', 'rgb(255, 0, 0)');
          }
        }, { kind, data });
        const pressed = await page.evaluate((owner) => [...document.querySelectorAll('button[data-carousel-segment][data-carousel-target="' + owner + '"]')]
          .filter((node) => node.checkVisibility() && !node.closest('[hidden],[inert]'))
          .filter((node) => node.getAttribute('aria-pressed') === 'true').map((node) => node.dataset.carouselPage), owner);
        assert.deepEqual(pressed, ['0'], name + ' 注入时 pressed 仍正确');
        const facts = await auditIndicators(page, owner, expectation);
        const failures = facts.filter((row) => !row.ok);
        assert.ok(failures.length > 0, name + ' 必须失败：' + JSON.stringify(facts));
        assert.match(JSON.stringify(failures), pattern, name + ' 失败归因');
      } finally { await context.close(); }
    }
    // 缺预期不能默默 pass。
    {
      const broken = structuredClone(expectation);
      const target = broken.panels[0].segments[0].shapes.find((shape) => shape.domId === shape0.domId);
      target.expectedSvg = null;
      const context = await browser.newContext({ viewport: { width: 1200, height: 800 } });
      const page = await context.newPage();
      try {
        await openBuilt(page, built, assetBytes);
        const facts = await auditIndicators(page, owner, broken);
        assert.match(JSON.stringify(facts.filter((row) => !row.ok)), /shape-evidence-missing/);
      } finally { await context.close(); }
    }
    // 渐变 id 正规化：改 id 与引用但保留同一梯度仍可通过；改色标必须失败。
    {
      const gradient = buildSingle({ rotatedEverySegment: true, gradientRotated: true });
      const gradientConfig = configOf(gradient.built);
      const gradientOwner = traceId(gradient.built, 'pc', 'pc-sw');
      const gradientExpectation = buildIndicatorExpectation({ meta: { nodes: gradient.built.trace.nodes }, config: gradientConfig, end: 'pc', owner: gradientOwner });
      const gradientShape = gradientExpectation.panels[0].segments[0].shapes.find((shape) => shape.nodeId === 'seg-rot-pc-a');
      assert.match(gradientShape.expectedSvg, /linearGradient/);
      const context = await browser.newContext({ viewport: { width: 1200, height: 800 } });
      const page = await context.newPage();
      try {
        await openBuilt(page, gradient.built, gradient.assetBytes);
        await page.evaluate((id) => {
          const host = document.getElementById(id);
          const svg = host.querySelector('svg');
          const grad = svg.querySelector('linearGradient');
          if (!grad) return;
          const oldId = grad.id;
          const newId = 'renamed-gradient-id';
          grad.id = newId;
          for (const node of svg.querySelectorAll('[fill]')) {
            if (node.getAttribute('fill') === 'url(#' + oldId + ')') node.setAttribute('fill', 'url(#' + newId + ')');
          }
        }, gradientShape.domId);
        const baseline = await auditIndicators(page, gradientOwner, gradientExpectation);
        assert.ok(baseline.every((row) => row.ok), JSON.stringify(baseline.filter((row) => !row.ok)));
        await page.evaluate((id) => {
          const stop = document.getElementById(id).querySelector('svg linearGradient stop');
          if (stop) stop.setAttribute('stop-color', 'rgb(0, 255, 0)');
        }, gradientShape.domId);
        const changed = await auditIndicators(page, gradientOwner, gradientExpectation);
        assert.match(JSON.stringify(changed.filter((row) => !row.ok)), /shape-drawing-mismatch/);
      } finally { await context.close(); }
    }
    // 纯矢量段额外图片也失败。
    {
      const pure = buildSingle({ rotatedEverySegment: true, noSegmentImages: true, noRaster: true });
      const pureConfig = configOf(pure.built);
      const pureOwner = traceId(pure.built, 'pc', 'pc-sw');
      const pureExpectation = buildIndicatorExpectation({ meta: { nodes: pure.built.trace.nodes }, config: pureConfig, end: 'pc', owner: pureOwner });
      assert.ok(pureExpectation.panels[0].segments.every((segment) => segment.assets.length === 0 && segment.shapes.length > 0));
      const context = await browser.newContext({ viewport: { width: 1200, height: 800 } });
      const page = await context.newPage();
      try {
        await openBuilt(page, pure.built, pure.assetBytes);
        const baseline = await auditIndicators(page, pureOwner, pureExpectation);
        assert.ok(baseline.every((row) => row.ok), JSON.stringify(baseline.filter((row) => !row.ok)));
        await page.evaluate(({ segId, pixel }) => {
          const img = document.createElement('img');
          img.src = pixel;
          img.style.cssText = 'position:absolute;left:0;top:0;width:8px;height:8px;display:block';
          document.getElementById(segId).append(img);
        }, { segId: pureExpectation.panels[0].segments[0].domId, pixel: PIXEL });
        const facts = await auditIndicators(page, pureOwner, pureExpectation);
        assert.match(JSON.stringify(facts.filter((row) => !row.ok)), /segment-image-count|segment-wrong-image/);
      } finally { await context.close(); }
    }
  } finally { await browser.close(); }
});

test('issue #328 D08 验收：两阶段正常对照通过，首次显示/首次激活故障注入逐项失败且证据可归因', {
  skip: combineSkip(skipWithoutPlaywright(), skipWithoutPngjs()),
}, async () => {
  const { browser } = await launchChromium();
  const { built, assetBytes } = buildDual();
  const config = configOf(built);
  const owner = traceId(built, 'pc', 'pc-sw');
  const expectation = buildIndicatorExpectation({ meta: { nodes: built.trace.nodes }, config, end: 'pc', owner });
  const panelA = expectation.panels[0].domId;
  const panelB = expectation.panels[1].domId;
  const expectedIds = new Set(expectation.panels.flatMap((panel) => panel.segments.map((segment) => segment.domId)));
  const clickPanel = async (page, index) => {
    const hit = await page.locator('[data-carousel-page="' + index + '"]'
      + '[data-carousel-target="' + owner + '"]:visible').boundingBox();
    assert.ok(hit, '应命中可见段 ' + index);
    await page.mouse.click(hit.x + hit.width / 2, hit.y + hit.height / 2);
    await page.waitForFunction(() => !document.querySelector('[data-moving-track]'));
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  };
  const d08 = async (page) => await auditIndicators(page, owner, expectation);
  const assertD08Fail = async (page, name, pattern) => {
    const facts = await d08(page);
    assert.ok(facts.length > 0, name + ' 应产出预期段事实');
    const failures = facts.filter((row) => !row.ok);
    assert.ok(failures.length > 0, name + ' 生产 D08 必须失败：' + JSON.stringify(facts));
    const detail = JSON.stringify(failures);
    assert.match(detail, pattern, name + ' D08 证据不可归因：' + detail);
    assert.ok(failures.every((row) => expectedIds.has(row.id) || row.id === owner), name + ' 事实 id 应保留预期段/D13 证据');
  };
  try {
    // 正常对照两阶段：首次显示、隐藏面板第一次激活分别通过。
    {
      const context = await browser.newContext({ viewport: { width: 1200, height: 800 } });
      const page = await context.newPage();
      try {
        await openBuilt(page, built, assetBytes);
        // 首次显示：当前面板加载完成，隐藏面板主图与段图保留 data-src 未加载。
        const initial = await page.evaluate(({ panelA, panelB }) => {
          const inspect = (panelId) => {
            const panel = document.getElementById(panelId);
            const main = panel?.querySelector('img');
            const segImg = panel?.querySelector('button[data-carousel-segment] img');
            return { mainDataSrc: main?.hasAttribute('data-src') ?? null, segDataSrc: segImg?.hasAttribute('data-src') ?? null,
              segLoaded: Boolean(segImg?.complete && segImg.naturalWidth > 0) };
          };
          return { a: inspect(panelA), b: inspect(panelB) };
        }, { panelA, panelB });
        assert.equal(initial.a.segDataSrc, false);
        assert.equal(initial.a.segLoaded, true);
        assert.equal(initial.b.mainDataSrc, true, '隐藏面板主图首次显示阶段不得预载');
        assert.equal(initial.b.segDataSrc, true, '隐藏面板段图首次显示阶段不得预载');
        const stage1 = await inspectIndicatorState(page, owner, expectation);
        assert.equal(stage1.ok, true, '首次显示阶段 D08 应通过：' + JSON.stringify(stage1.failures));
        // 隐藏面板第一次激活：真实点击后进入面板 B，使用 B 自身变体并加载/解码其素材。
        await clickPanel(page, 1);
        const stage2 = await inspectIndicatorState(page, owner, expectation, { panelIndex: 1 });
        assert.equal(stage2.ok, true, '隐藏面板首次激活阶段 D08 应通过：' + JSON.stringify(stage2.failures));
        const activated = await page.evaluate((panelB) => {
          const panel = document.getElementById(panelB);
          const img = panel?.querySelector('img');
          const segImgs = [...panel.querySelectorAll('button[data-carousel-segment] img')];
          return { mainDataSrc: img?.hasAttribute('data-src') ?? true, mainLoaded: Boolean(img?.complete && img.naturalWidth > 0),
            segsLoaded: segImgs.length > 0 && segImgs.every((image) => !image.hasAttribute('data-src') && image.complete && image.naturalWidth > 0) };
        }, panelB);
        assert.equal(activated.mainDataSrc, false);
        assert.equal(activated.mainLoaded, true);
        assert.equal(activated.segsLoaded, true);
      } finally { await context.close(); }
    }
    const cases = [
      ['首次显示 data-src 残留未加载', { kind: 'initial-data-src' }, /asset-data-src|asset-decode/],
      ['首次显示解码失败', { broken: 'assets/pc-seg-a-0.png' }, /asset-decode/],
      ['隐藏面板首次激活 data-src 残留未加载', { kind: 'activation-data-src', activate: 1 }, /asset-data-src|asset-decode/],
      ['隐藏面板首次激活解码失败', { broken: 'assets/pc-seg-b-0.png', activate: 1 }, /asset-decode/],
      ['两态同尺寸可解码素材错配但 pressed 正确', { kind: 'swap-raster-assets' }, /asset-wrong-src|segment-wrong-image/],
      ['可见 SVG 变体反置（隐藏原语只留位图）', { kind: 'hide-svg' }, /shape-host-hidden|shape-svg-hidden|shape-missing/],
      ['可见位图变体反置（换成另一变体同尺寸图）', { kind: 'reverse-bitmap-variant' }, /asset-wrong-src|segment-wrong-image/],
      ['缺单段', { kind: 'missing-segment' }, /visible-segment-count|missing-segment|segment-indices/],
      ['整组丢 data-ind-for 绑定', { kind: 'drop-ind-for' }, /segment-ind-for/],
      ['整组绑定消失', { kind: 'drop-all-segments' }, /visible-segment-count|missing-segment|segment-indices/],
    ];
    for (const [name, spec, pattern] of cases) {
      const context = await browser.newContext({ viewport: { width: 1200, height: 800 } });
      const page = await context.newPage();
      try {
        const bytes = spec.broken ? { ...assetBytes, [spec.broken]: Buffer.from('not-a-valid-png') } : assetBytes;
        await openBuilt(page, built, bytes);
        if (spec.activate != null) {
          // 故障注入前确认隐藏面板第一次激活前确实保留 data-src（正常控制）。
          const before = await page.evaluate((id) => document.getElementById(id)
            ?.querySelector('button[data-carousel-segment] img')?.hasAttribute('data-src'), panelB);
          assert.equal(before, true, name + ' 注入前隐藏面板应保留 data-src');
          await clickPanel(page, spec.activate);
        }
        await page.evaluate(({ kind, panelA, otherVariantPath }) => {
          const dom = document;
          const panel = dom.getElementById(panelA);
          const firstImage = () => panel?.querySelector('button[data-carousel-segment] img');
          if (kind === 'initial-data-src') {
            const img = firstImage();
            img?.removeAttribute('src');
            img?.setAttribute('data-src', 'assets/pc-seg-a-0.png');
          } else if (kind === 'activation-data-src') {
            const img = firstImage();
            img?.removeAttribute('src');
            img?.setAttribute('data-src', 'assets/pc-seg-b-0.png');
          } else if (kind === 'swap-raster-assets') {
            const imgs = [...panel.querySelectorAll('button[data-carousel-segment] img')];
            const left = imgs[0]?.getAttribute('src'), right = imgs[1]?.getAttribute('src');
            if (left && right) { imgs[0].setAttribute('src', right); imgs[1].setAttribute('src', left); }
          } else if (kind === 'hide-svg') {
            const host = panel?.querySelector('span[data-vector-node]');
            if (host) host.style.display = 'none';
          } else if (kind === 'reverse-bitmap-variant') {
            firstImage()?.setAttribute('src', otherVariantPath);
          } else if (kind === 'missing-segment') {
            [...panel.querySelectorAll('button[data-carousel-segment]')].at(-1)?.remove();
          } else if (kind === 'drop-ind-for') {
            dom.querySelectorAll('button[data-carousel-segment]').forEach((node) => node.removeAttribute('data-ind-for'));
          } else if (kind === 'drop-all-segments') {
            dom.querySelectorAll('[data-carousel-segment]').forEach((node) => node.remove());
          }
        }, { kind: spec.kind ?? '', panelA: spec.activate != null ? panelB : panelA, otherVariantPath: 'assets/pc-seg-b-0.png' });
        if (spec.kind === 'swap-raster-assets') {
          const pressed = await page.evaluate((owner) => [...document.querySelectorAll('button[data-carousel-segment][data-carousel-target="' + owner + '"]')]
            .filter((node) => node.checkVisibility() && !node.closest('[hidden],[inert]'))
            .map((node) => [node.dataset.carouselPage, node.getAttribute('aria-pressed')])
            .filter((row) => row[1] === 'true'), owner);
          assert.deepEqual(pressed, [['0', 'true']], '错配故障注入不得同时改错 pressed');
        }
        await assertD08Fail(page, name, pattern);
      } finally { await context.close(); }
    }
  } finally { await browser.close(); }
});

test('issue #328 生产接线：C2 鼠标拖拽/切回、auditTouchPages 指示段/roundtrip 与 D08/D13 正反证据', {
  skip: combineSkip(skipWithoutPlaywright(), skipWithoutPngjs()),
}, async () => {
  const { browser } = await launchChromium();
  const { built, assetBytes, mobile } = buildPairedDual();
  const config = configOf(built);
  const owner = traceId(built, 'mobile', 'mobile-sw');
  const expectation = buildIndicatorExpectation({ meta: { nodes: built.trace.nodes }, config, end: 'mobile', owner });
  const row = { owner, id: owner, ids: expectation.panels.map((panel) => panel.domId), perPage: 1, pageCount: 2 };
  const pack = indicatorObligationPack(built, mobile);
  const open = async (context, viewport = { width: 390, height: 800 }) => {
    const page = await context.newPage();
    await page.setViewportSize(viewport);
    await openBuilt(page, built, assetBytes);
    return page;
  };
  const directDrag = async (page, fromFraction, toFraction) => {
    const coords = await page.evaluate(({ owner, fromFraction, toFraction }) => {
      const el = document.getElementById(owner);
      const rect = el.getBoundingClientRect();
      for (const fy of [0.5, 0.3, 0.7]) {
        const y = rect.top + rect.height * fy;
        const x0 = rect.left + rect.width * fromFraction;
        const x1 = rect.left + rect.width * toFraction;
        const first = document.elementFromPoint(x0, y), last = document.elementFromPoint(x1, y);
        if (el.contains(first) && el.contains(last) && Math.abs(x1 - x0) >= 45) return { x0, y, x1 };
      }
      return null;
    }, { owner, fromFraction, toFraction });
    assert.ok(coords, '应找到 owner 内可直达拖动点');
    await page.mouse.move(coords.x0, coords.y);
    await page.mouse.down();
    await page.mouse.move((coords.x0 + coords.x1) / 2, coords.y, { steps: 3 });
    await page.mouse.move(coords.x1, coords.y, { steps: 3 });
    await page.mouse.up();
    await page.waitForFunction(() => !document.querySelector('[data-moving-track]'));
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  };
  const browserResults = (facts, swipe) => {
    const rows = facts.map((fact) => ({ id: 'D08:' + fact.id + ':indicator:@initial', check: 'D08',
      target: fact.id + ':indicator:@initial', status: fact.ok ? 'pass' : 'fail', detail: fact }));
    rows.push({ id: 'D08:' + owner + ':touch:@initial', check: 'D08', target: owner + ':touch:@initial',
      status: swipe.ok ? 'pass' : 'fail', detail: swipe });
    if (swipe.roundtrip) rows.push({ id: 'D07:' + owner + ':state-roundtrip:@initial', check: 'D07',
      target: owner + ':state-roundtrip:@initial', status: swipe.roundtrip.ok ? 'pass' : 'fail', detail: swipe.roundtrip });
    return rows;
  };
  const obligationFor = (nodeId) => pack.rows.find((item) => item.subject?.id === nodeId)?.id;
  try {
    // 真实 C2 生成页鼠标拖拽及切回，pressed/面板同步。
    {
      const context = await browser.newContext({ viewport: { width: 390, height: 800 } });
      const page = await open(context);
      try {
        await directDrag(page, 0.75, 0.3);
        const next = await inspectIndicatorState(page, owner, expectation, { panelIndex: 1 });
        assert.equal(next.ok, true, JSON.stringify(next.failures));
        assert.equal(next.panelId, expectation.panels[1].domId);
        assert.deepEqual(next.pressed, [1]);
        await directDrag(page, 0.3, 0.75);
        const back = await inspectIndicatorState(page, owner, expectation, { panelIndex: 0 });
        assert.equal(back.ok, true, JSON.stringify(back.failures));
        assert.equal(back.panelId, expectation.panels[0].domId);
        assert.deepEqual(back.pressed, [0]);
      } finally { await context.close(); }
    }
    // 基线：auditTouchPages 指示段/roundtrip 通过 -> D08 pass -> auditObligations D13 pass。
    {
      const context = await browser.newContext({ viewport: { width: 390, height: 800 }, hasTouch: true });
      const page = await open(context);
      try {
        const swipe = await auditTouchPages(page, context, row, expectation);
        assert.equal(swipe.ok, true, JSON.stringify({ vertical: swipe.vertical, steps: swipe.steps.map((s) => ({ ok: s.ok, indicator: s.indicator?.ok, failures: s.indicator?.failures })) }));
        assert.ok(swipe.roundtrip && swipe.roundtrip.ok && swipe.roundtrip.indicator?.ok,
          JSON.stringify({ roundtrip: swipe.roundtrip && { ok: swipe.roundtrip.ok, anchor: swipe.roundtrip.anchor, peer: swipe.roundtrip.peerHasAnchor, ind: swipe.roundtrip.indicator } }));
        assert.ok(swipe.steps.every((step) => step.indicator?.ok));
        await page.waitForTimeout(400);
        const facts = await auditIndicators(page, owner, expectation);
        assert.ok(facts.every((fact) => fact.ok), JSON.stringify(facts.filter((fact) => !fact.ok)));
        const results = auditObligations(pack.bytes, pack.meta, config, browserResults(facts, swipe));
        assert.equal(results.length, pack.rows.length);
        assert.ok(results.every((item) => item.status === 'pass'), JSON.stringify(results));
      } finally { await context.close(); }
    }
    // 指示段故障：auditTouchPages 指示段失败 -> D08 fail -> D13 对应义务 fail。
    {
      const context = await browser.newContext({ viewport: { width: 390, height: 800 }, hasTouch: true });
      const page = await open(context);
      try {
        const segment = expectation.panels[0].segments[0];
        const shapeId = segment.shapes[0].domId;
        await page.evaluate((id) => { document.getElementById(id).style.display = 'none'; }, shapeId);
        const swipe = await auditTouchPages(page, context, row, expectation);
        assert.equal(swipe.ok, false, JSON.stringify(swipe));
        assert.ok(swipe.steps.some((step) => step.indicator && !step.indicator.ok), 'auditTouchPages 指示段应失败');
        await page.waitForTimeout(400);
        const facts = await auditIndicators(page, owner, expectation);
        assert.ok(facts.some((fact) => fact.id === segment.domId && !fact.ok), '生产 D08 指示段应失败');
        const results = auditObligations(pack.bytes, pack.meta, config, browserResults(facts, swipe));
        const obligationId = obligationFor(segment.nodeId);
        assert.ok(obligationId, '应找到对应段义务');
        assert.equal(results.find((item) => item.id === obligationId)?.status, 'fail', JSON.stringify(results));
      } finally { await context.close(); }
    }
    // roundtrip 故障：切端恢复后指标段被破坏，roundtrip 指示段失败并反向进 D08/D13。
    {
      const context = await browser.newContext({ viewport: { width: 390, height: 800 }, hasTouch: true });
      const page = await open(context);
      try {
        const segment = expectation.panels[1].segments[0];
        const shapeId = segment.shapes[0].domId;
        await page.evaluate((id) => {
          window.__roundtripFault = false;
          window.addEventListener('resize', () => {
            if (window.__roundtripFault || innerWidth > 1024) return;
            window.__roundtripFault = true;
            const host = document.getElementById(id);
            if (host) host.style.display = 'none';
          });
        }, shapeId);
        const swipe = await auditTouchPages(page, context, row, expectation);
        assert.ok(swipe.roundtrip, '配对端应触发 roundtrip 证据');
        assert.equal(swipe.roundtrip.ok, false, JSON.stringify(swipe.roundtrip));
        assert.equal(swipe.roundtrip.indicator?.ok, false, '恢复后指示段核验应失败');
        assert.equal(swipe.ok, false, 'roundtrip 失败必须让 auditTouchPages ok 失败');
        await page.waitForTimeout(400);
        const facts = await auditIndicators(page, owner, expectation);
        const failedFact = facts.find((fact) => fact.id === segment.domId);
        assert.ok(failedFact && !failedFact.ok, '恢复后生产 D08 指示段应失败');
        const results = auditObligations(pack.bytes, pack.meta, config, browserResults(facts, swipe));
        const obligationId = obligationFor(segment.nodeId);
        assert.ok(obligationId);
        assert.equal(results.find((item) => item.id === obligationId)?.status, 'fail', JSON.stringify(results));
      } finally { await context.close(); }
    }
  } finally { await browser.close(); }
});

test('issue #328 被动轮播壳内背景起拖：唯一候选回退、直接命中优先、按钮链接/空白/其他 owner/重叠/单页不误触', {
  skip: skipWithoutPlaywright(),
}, async () => {
  const { browser } = await launchChromium();
  const PIXEL = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
  const panelMarkup = (id, panels, { left = 120, top = 30, width = 300, height = 180, segments = true, staticSegment = false } = {}) => (
    `<div id="${id}" class="shell" data-carousel="${id}">`
    + panels.map((panelId, index) => `<div id="${panelId}" data-carousel-item data-item-key="${panelId}"${index ? ' hidden inert' : ''}`
      + ` style="position:absolute;inset:0"><img id="${panelId}-img" src="${PIXEL}"`
      + ` style="position:absolute;left:${left}px;top:${top}px;width:${width}px;height:${height}px;pointer-events:auto"></div>`).join('')
    + (segments ? `<div id="${id}-ind" style="position:absolute;left:${left}px;top:${top + height + 8}px;pointer-events:auto">`
      + panels.map((_, index) => `<button type="button" data-carousel-segment data-carousel-page="${index}"`
        + ` data-carousel-target="${id}" data-ind-for="${id}">${index}</button>`).join('') + '</div>'
      : staticSegment ? `<span data-carousel-segment data-carousel-segment-static data-carousel-segment-selected`
        + ` data-ind-for="${id}" aria-hidden="true">S</span>` : '')
    + '</div>'
  );
  const baseConfig = (bindings) => ({
    language: 'zh-CN', actions: {}, components: {}, links: {}, languageUrls: {}, social: {}, bindings,
  });
  const panelsBinding = (...owners) => Object.fromEntries(owners.map(([owner, panels]) =>
    [owner, { pagination: { kind: 'panels', panels } }]));
  const setup = async (page, body, bindings, options = {}) => {
    const background = options.background ?? 'raster';
    const bgMarkup = background === 'raster'
      ? `<span class="module" aria-hidden="true" style="position:absolute;inset:0;display:block;pointer-events:auto">`
        + `<img id="bg" class="raster-art" src="${PIXEL}" style="position:absolute;inset:0;width:100%;height:100%;display:block;pointer-events:auto"></span>`
      : background === 'marker'
        ? `<img id="bg" data-screen-bg src="${PIXEL}" style="position:absolute;inset:0;width:100%;height:100%;display:block;pointer-events:auto">`
        : background === 'arbitrary'
          ? `<img id="bg" src="${PIXEL}" style="position:absolute;inset:0;width:100%;height:100%;display:block;pointer-events:auto">`
          : background === 'decor'
            ? `<span class="module" aria-hidden="true" style="position:absolute;inset:0;display:block;pointer-events:auto">`
              + `<img id="bg" class="art" src="${PIXEL}" style="position:absolute;inset:0;width:100%;height:100%;display:block;pointer-events:auto"></span>`
            : '';
    await page.setContent('<style>*{box-sizing:border-box}body{margin:0;background:#111}'
      + '[data-device]{position:relative;width:1200px;height:700px}'
      + '[data-screen]{position:relative;width:1200px;height:700px;overflow:hidden}'
      + '.screen-content{position:absolute;inset:0}'
      + '.shell{position:absolute;pointer-events:none}'
      + '.shell img{display:block}.shell button{width:24px;height:20px;pointer-events:auto}</style>'
      + '<div data-device="pc"><section id="screen" data-screen="1" class="is-current">'
      + `<div class="screen-content"${background === 'none' ? ' style="pointer-events:none"' : ''}>`
      + bgMarkup + body + '</div></section></div>');
    await page.evaluate((config) => { window.OnePageConfig = config; }, baseConfig(bindings));
    await page.addScriptTag({ content: '(' + runtime.toString() + ')();' });
    await page.waitForTimeout(30);
  };
  const state = (page, owner, panels) => page.evaluate(({ owner, panels }) => {
    const root = document.getElementById(owner);
    const items = panels.map((id) => {
      const node = document.getElementById(id);
      return { id, hidden: node.hidden, inert: node.inert, visible: node.checkVisibility() && !node.closest('[hidden],[inert]') };
    });
    const pressed = [...root.querySelectorAll('button[data-carousel-segment][data-carousel-page]')]
      .filter((node) => node.checkVisibility() && !node.closest('[hidden],[inert]'))
      .filter((node) => node.getAttribute('aria-pressed') === 'true')
      .map((node) => node.dataset.carouselPage);
    return { items, active: items.filter((item) => item.visible && !item.hidden && !item.inert).map((item) => item.id), pressed };
  }, { owner, panels });
  const drag = async (page, from, to) => {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 3 });
    await page.mouse.move(to.x, to.y, { steps: 3 });
    await page.mouse.up();
    await page.waitForTimeout(30);
  };
  try {
    // 主场景：壳内背景起拖（画面外左缘）向右反拖，再反向拖回；pressed 同步；直接命中仍优先。
    {
      const context = await browser.newContext({ viewport: { width: 1200, height: 700 } });
      const page = await context.newPage();
      try {
        const shellCss = 'left:40px;top:40px;width:520px;height:260px;';
        await setup(page,
          `<div id="owner" class="shell" style="${shellCss}" data-carousel="owner">`
          + `<div id="owner-a" data-carousel-item data-item-key="a" style="position:absolute;inset:0">`
          + `<img id="owner-a-img" src="${PIXEL}" style="position:absolute;left:120px;top:30px;width:300px;height:180px;pointer-events:auto"></div>`
          + `<div id="owner-b" data-carousel-item data-item-key="b" hidden inert style="position:absolute;inset:0">`
          + `<img id="owner-b-img" src="${PIXEL}" style="position:absolute;left:120px;top:30px;width:300px;height:180px;pointer-events:auto"></div>`
          + `<div id="owner-ind" style="position:absolute;left:120px;top:218px;pointer-events:auto">`
          + `<button type="button" data-carousel-segment data-carousel-page="0" data-carousel-target="owner" data-ind-for="owner">0</button>`
          + `<button type="button" data-carousel-segment data-carousel-page="1" data-carousel-target="owner" data-ind-for="owner">1</button>`
          + '</div></div>',
          panelsBinding(['owner', ['owner-a', 'owner-b']]));
        assert.deepEqual(await state(page, 'owner', ['owner-a', 'owner-b']), {
          items: [{ id: 'owner-a', hidden: false, inert: false, visible: true },
            { id: 'owner-b', hidden: true, inert: true, visible: false }],
          active: ['owner-a'], pressed: ['0'],
        });
        // 起点 (80,120)：在壳矩形内、有效图片左缘 x=160 外，命中下层背景 img。
        const hit = await page.evaluate(() => document.elementFromPoint(80, 120)?.id);
        assert.equal(hit, 'bg');
        await drag(page, { x: 80, y: 120 }, { x: 300, y: 120 });
        let current = await state(page, 'owner', ['owner-a', 'owner-b']);
        assert.deepEqual(current.active, ['owner-b'], '壳内背景右拖应回退到上一面板');
        assert.deepEqual(current.pressed, ['1']);
        // 反向：壳内背景右缘外向左拖回下一面板。
        await drag(page, { x: 500, y: 120 }, { x: 280, y: 120 });
        current = await state(page, 'owner', ['owner-a', 'owner-b']);
        assert.deepEqual(current.active, ['owner-a']);
        assert.deepEqual(current.pressed, ['0']);
        // 空白单击不翻页。
        await page.mouse.click(80, 120);
        await page.waitForTimeout(30);
        current = await state(page, 'owner', ['owner-a', 'owner-b']);
        assert.deepEqual(current.active, ['owner-a']);
        // 直接命中有效图片优先：从图片内起拖仍由原生 owner 处理。
        await drag(page, { x: 300, y: 120 }, { x: 100, y: 120 });
        current = await state(page, 'owner', ['owner-a', 'owner-b']);
        assert.deepEqual(current.active, ['owner-b']);
        assert.deepEqual(current.pressed, ['1']);
      } finally { await context.close(); }
    }
    // 下层按钮/链接：正常点击生效；从其起拖不触发轮播。
    {
      const context = await browser.newContext({ viewport: { width: 1200, height: 700 } });
      const page = await context.newPage();
      try {
        await setup(page,
          panelMarkup('owner', ['owner-a', 'owner-b']).replace('class="shell"', 'class="shell" style="left:40px;top:40px;width:520px;height:260px"')
          + `<button id="under-btn" style="position:absolute;left:60px;top:200px;width:90px;height:30px;pointer-events:auto">B</button>`
          + `<a id="under-link" href="#x" style="position:absolute;left:200px;top:200px;width:80px;height:30px;display:block;pointer-events:auto">L</a>`,
          panelsBinding(['owner', ['owner-a', 'owner-b']]));
        await page.evaluate(() => {
          window.clicks = { btn: 0, link: 0 };
          document.getElementById('under-btn').addEventListener('click', () => { window.clicks.btn += 1; });
          document.getElementById('under-link').addEventListener('click', (event) => { event.preventDefault(); window.clicks.link += 1; });
        });
        await page.mouse.click(105, 215);
        await page.mouse.click(240, 215);
        await page.waitForTimeout(30);
        assert.deepEqual(await page.evaluate(() => window.clicks), { btn: 1, link: 1 });
        assert.deepEqual((await state(page, 'owner', ['owner-a', 'owner-b'])).active, ['owner-a']);
        await drag(page, { x: 105, y: 215 }, { x: 300, y: 215 });
        assert.deepEqual((await state(page, 'owner', ['owner-a', 'owner-b'])).active, ['owner-a'], '下层按钮起拖不得翻页');
        await page.waitForTimeout(380);
        await drag(page, { x: 240, y: 215 }, { x: 420, y: 215 });
        assert.deepEqual((await state(page, 'owner', ['owner-a', 'owner-b'])).active, ['owner-a'], '下层链接起拖不得翻页');
      } finally { await context.close(); }
    }
    // 其他 owner 与跨 owner 抬起不误触。
    {
      const context = await browser.newContext({ viewport: { width: 1200, height: 700 } });
      const page = await context.newPage();
      try {
        const a = panelMarkup('ownerA', ['a0', 'a1'], { left: 60, width: 150 }).replace('class="shell"', 'class="shell" style="left:40px;top:40px;width:300px;height:200px"');
        const b = panelMarkup('ownerB', ['b0', 'b1'], { left: 60, width: 150 }).replace('class="shell"', 'class="shell" style="left:400px;top:40px;width:300px;height:200px"');
        await setup(page, a + b, panelsBinding(['ownerA', ['a0', 'a1']], ['ownerB', ['b0', 'b1']]));
        await drag(page, { x: 420, y: 100 }, { x: 520, y: 100 });
        assert.deepEqual((await state(page, 'ownerB', ['b0', 'b1'])).active, ['b1']);
        assert.deepEqual((await state(page, 'ownerA', ['a0', 'a1'])).active, ['a0']);
        // 起点在 A 壳内，抬起落 B 壳内：两台都不应被这次手势翻页。
        await drag(page, { x: 80, y: 100 }, { x: 500, y: 100 });
        assert.deepEqual((await state(page, 'ownerA', ['a0', 'a1'])).active, ['a0']);
        assert.deepEqual((await state(page, 'ownerB', ['b0', 'b1'])).active, ['b1']);
      } finally { await context.close(); }
    }
    // 多个重叠候选：背景起拖不猜单一候选；但直接命中仍优先由原生 owner 处理。
    {
      const context = await browser.newContext({ viewport: { width: 1200, height: 700 } });
      const page = await context.newPage();
      try {
        const a = panelMarkup('ownerA', ['a0', 'a1']).replace('class="shell"', 'class="shell" style="left:40px;top:40px;width:520px;height:260px"');
        const b = panelMarkup('ownerB', ['b0', 'b1']).replace('class="shell"', 'class="shell" style="left:40px;top:40px;width:520px;height:260px"');
        await setup(page, a + b, panelsBinding(['ownerA', ['a0', 'a1']], ['ownerB', ['b0', 'b1']]));
        await drag(page, { x: 80, y: 120 }, { x: 300, y: 120 });
        assert.deepEqual((await state(page, 'ownerA', ['a0', 'a1'])).active, ['a0']);
        assert.deepEqual((await state(page, 'ownerB', ['b0', 'b1'])).active, ['b0']);
        const direct = await page.evaluate(() => document.elementFromPoint(300, 120)?.closest('[data-carousel]')?.id);
        assert.equal(direct, 'ownerB');
        await drag(page, { x: 300, y: 120 }, { x: 100, y: 120 });
        assert.deepEqual((await state(page, 'ownerB', ['b0', 'b1'])).active, ['b1']);
        assert.deepEqual((await state(page, 'ownerA', ['a0', 'a1'])).active, ['a0']);
      } finally { await context.close(); }
    }
    // 静态单页与无交互 segment 绑定的多面板被动壳均不得触发。
    {
      const context = await browser.newContext({ viewport: { width: 1200, height: 700 } });
      const page = await context.newPage();
      try {
        const staticShell = panelMarkup('ownerStatic', ['s0'], { segments: false, staticSegment: true })
          .replace('class="shell"', 'class="shell" style="left:40px;top:40px;width:520px;height:260px"');
        const dotsShell = panelMarkup('ownerDots', ['d0', 'd1'], { segments: false })
          .replace('class="shell"', 'class="shell" style="left:620px;top:40px;width:420px;height:260px"');
        await setup(page, staticShell + dotsShell,
          panelsBinding(['ownerStatic', ['s0']], ['ownerDots', ['d0', 'd1']]));
        await drag(page, { x: 80, y: 120 }, { x: 300, y: 120 });
        await drag(page, { x: 680, y: 120 }, { x: 900, y: 120 });
        assert.deepEqual((await state(page, 'ownerStatic', ['s0'])).active, ['s0']);
        assert.deepEqual((await state(page, 'ownerDots', ['d0', 'd1'])).active, ['d0']);
        const staticVisible = await page.evaluate(() => document.querySelector('[data-carousel-segment-static]')?.checkVisibility());
        assert.equal(staticVisible, true);
      } finally { await context.close(); }
    }
  } finally { await browser.close(); }
});

test('issue #328 触摸隐式捕获/真实落点、取消与严格屏背景白名单', {
  skip: skipWithoutPlaywright(),
}, async () => {
  const { browser } = await launchChromium();
  const PIXEL = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
  const shellMarkup = (id = 'owner', left = 40, top = 40, width = 520, height = 260) => (
    `<div id="${id}" class="shell" style="left:${left}px;top:${top}px;width:${width}px;height:${height}px" data-carousel="${id}">`
    + `<div id="${id}-a" data-carousel-item data-item-key="a" style="position:absolute;inset:0">`
    + `<img id="${id}-a-img" src="${PIXEL}" style="position:absolute;left:120px;top:30px;width:300px;height:180px;pointer-events:auto"></div>`
    + `<div id="${id}-b" data-carousel-item data-item-key="b" hidden inert style="position:absolute;inset:0">`
    + `<img id="${id}-b-img" src="${PIXEL}" style="position:absolute;left:120px;top:30px;width:300px;height:180px;pointer-events:auto"></div>`
    + `<div style="position:absolute;left:120px;top:218px;pointer-events:auto">`
    + [0, 1].map((index) => `<button type="button" data-carousel-segment data-carousel-page="${index}"`
      + ` data-carousel-target="${id}" data-ind-for="${id}">${index}</button>`).join('')
    + '</div></div>'
  );
  const setup = async (page, { body = '', bindings = {}, actions = {}, background = 'raster',
    screens = 1, dualDevice = false, modal = false } = {}) => {
    const bg = background === 'raster'
      ? `<span class="module" aria-hidden="true" style="position:absolute;inset:0;display:block;pointer-events:auto">`
        + `<img id="bg" class="raster-art" src="${PIXEL}" style="position:absolute;inset:0;width:100%;height:100%;display:block;pointer-events:auto"></span>`
      : background === 'marker'
        ? `<img id="bg" data-screen-bg src="${PIXEL}" style="position:absolute;inset:0;width:100%;height:100%;display:block;pointer-events:auto">`
        : background === 'arbitrary'
          ? `<img id="bg" src="${PIXEL}" style="position:absolute;inset:0;width:100%;height:100%;display:block;pointer-events:auto">`
          : background === 'decor'
            ? `<span class="module" aria-hidden="true" style="position:absolute;inset:0;display:block;pointer-events:auto">`
              + `<img id="bg" class="art" src="${PIXEL}" style="position:absolute;inset:0;width:100%;height:100%;display:block;pointer-events:auto"></span>`
            : background === 'partial'
              ? `<span class="module" aria-hidden="true" style="position:absolute;left:0;top:0;width:260px;height:100%;display:block;pointer-events:auto">`
                + `<img id="bg" class="raster-art" src="${PIXEL}" style="position:absolute;inset:0;width:100%;height:100%;display:block;pointer-events:auto"></span>`
              : '';
    const bgTop = background === 'top'
      ? `<span class="module" aria-hidden="true" style="position:absolute;inset:0;display:block;pointer-events:auto">`
        + `<img id="bg" class="raster-art" src="${PIXEL}" style="position:absolute;inset:0;width:100%;height:100%;display:block;pointer-events:auto"></span>`
      : '';
    const screensMarkup = `<section id="screen" data-screen="1" class="is-current"><div class="screen-content">`
      + (bgTop ? body : bg + body) + bgTop + '</div></section>'
      + (screens > 1 ? `<section id="screen2" data-screen="2"><div class="screen-content"></div></section>` : '');
    const mobileMarkup = dualDevice
      ? '<div data-device="mobile"><section id="mscreen" data-screen="1" class="is-current"><div class="screen-content"></div></section></div>'
      : '';
    const modalMarkup = modal
      ? `<button id="opener" type="button" data-action style="position:absolute;left:10px;top:10px;width:30px;height:20px">O</button>`
        + `<div id="modal" data-overlay hidden inert role="dialog" style="position:fixed;inset:0;pointer-events:auto">`
        + `<button id="closer" type="button" data-action>X</button></div>`
      : '';
    await page.setContent('<style>*{box-sizing:border-box}body{margin:0;background:#111}'
      + '[data-device]{position:relative;width:1200px;height:700px}'
      + '[data-screen]{position:relative;width:1200px;height:700px;overflow:hidden}'
      + '.screen-content{position:absolute;inset:0}'
      + '.shell{position:absolute;pointer-events:none}'
      + '.shell img{display:block}.shell button{width:24px;height:20px;pointer-events:auto}'
      + '[data-screen],.screen-content,#bg{touch-action:pan-y}</style>'
      + `<div data-device="pc">${screensMarkup}${modalMarkup}</div>${mobileMarkup}`);
    await page.evaluate((config) => { window.OnePageConfig = config; }, {
      language: 'zh-CN', actions, components: {}, links: {}, languageUrls: {}, social: {}, bindings,
    });
    await page.addScriptTag({ content: '(' + runtime.toString() + ')();' });
    await page.waitForTimeout(30);
  };
  const binding = (id = 'owner') => ({ [id]: { pagination: { kind: 'panels', panels: [id + '-a', id + '-b'] } } });
  const panelState = (page, id = 'owner') => page.evaluate((id) => {
    const a = document.getElementById(id + '-a'), b = document.getElementById(id + '-b');
    const pressed = [...document.getElementById(id).querySelectorAll('button[data-carousel-segment]')]
      .filter((node) => node.getAttribute('aria-pressed') === 'true').map((node) => node.dataset.carouselPage);
    return { aHidden: a.hidden, aInert: a.inert, bHidden: b.hidden, bInert: b.inert, pressed };
  }, id);
  const baseState = { aHidden: false, aInert: false, bHidden: true, bInert: true, pressed: ['0'] };
  const miss = { aHidden: false, aInert: false, bHidden: true, bInert: true, pressed: ['0'] };
  const touchGesture = async (context, page, points, cancel = false) => {
    const session = await context.newCDPSession(page);
    try {
      await session.send('Emulation.setTouchEmulationEnabled', { enabled: true });
      await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: points[0].x, y: points[0].y }] });
      for (const point of points.slice(1)) {
        await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: point.x, y: point.y }] });
      }
      if (cancel) await session.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
      else await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    } finally { await session.detach(); }
    await page.waitForTimeout(40);
  };
  const mouseDrag = async (page, from, to, mid = null) => {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 2 });
    if (mid) await mid();
    await page.mouse.move(to.x, to.y, { steps: 2 });
    await page.mouse.up();
    await page.waitForTimeout(30);
  };
  try {
    // 真实触摸隐式捕获：pointerup.target 仍是起点背景 img，但 elementFromPoint 真实落点在 owner 内。
    {
      const context = await browser.newContext({ viewport: { width: 1200, height: 700 }, hasTouch: true });
      const page = await context.newPage();
      try {
        await setup(page, { body: shellMarkup(), bindings: binding() });
        await page.evaluate(() => {
          window.__pt = [];
          const log = (type) => (event) => window.__pt.push({ type, target: event.target.id || event.target.tagName,
            x: event.clientX, y: event.clientY, id: event.pointerId,
            landed: document.elementFromPoint(event.clientX, event.clientY)?.id ?? null });
          document.addEventListener('pointerdown', log('down'), true);
          document.addEventListener('pointerup', log('up'), true);
        });
        await touchGesture(context, page, [{ x: 80, y: 120 }, { x: 150, y: 120 }, { x: 300, y: 120 }]);
        const logs = await page.evaluate(() => window.__pt);
        assert.equal(logs.find((row) => row.type === 'down')?.target, 'bg');
        assert.equal(logs.find((row) => row.type === 'up')?.target, 'bg', '触摸隐式捕获下 pointerup.target 仍是起点背景');
        assert.equal(logs.find((row) => row.type === 'up')?.landed, 'owner-a-img');
        assert.deepEqual(await panelState(page), { aHidden: true, aInert: true, bHidden: false, bInert: false, pressed: ['1'] });
        // 反向触摸拖回。
        await touchGesture(context, page, [{ x: 500, y: 120 }, { x: 400, y: 120 }, { x: 280, y: 120 }]);
        assert.deepEqual(await panelState(page), baseState);
        // 捕获目标仍是起点，但真实落点在 owner 外：不得翻页。
        await touchGesture(context, page, [{ x: 80, y: 120 }, { x: 400, y: 120 }, { x: 760, y: 120 }]);
        assert.deepEqual(await panelState(page), baseState);
        // pointercancel 取消手势。
        await touchGesture(context, page, [{ x: 80, y: 120 }, { x: 220, y: 120 }, { x: 340, y: 120 }], true);
        assert.deepEqual(await panelState(page), baseState);
      } finally { await context.close(); }
    }
    // 同 pointerId / primary 校验、跨屏、切端、弹层开又关、隐藏/移除/候选变化都不误触。
    {
      const context = await browser.newContext({ viewport: { width: 1200, height: 700 } });
      const page = await context.newPage();
      try {
        await setup(page, { body: shellMarkup(), bindings: binding() });
        await page.evaluate(() => {
          const bg = document.getElementById('bg');
          bg.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, isPrimary: true,
            button: 0, pointerId: 77, pointerType: 'touch', clientX: 80, clientY: 120 }));
          document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, isPrimary: true,
            button: 0, pointerId: 78, pointerType: 'touch', clientX: 300, clientY: 120 }));
        });
        assert.deepEqual(await panelState(page), baseState, '不同 pointerId 的抬指不得触发');
        await page.evaluate(() => {
          document.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerId: 77 }));
          const bg = document.getElementById('bg');
          bg.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, isPrimary: false,
            button: 0, pointerId: 79, pointerType: 'touch', clientX: 80, clientY: 120 }));
          bg.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, isPrimary: false,
            button: 0, pointerId: 79, pointerType: 'touch', clientX: 300, clientY: 120 }));
        });
        assert.deepEqual(await panelState(page), baseState, '非 primary 手势不得触发');
      } finally { await context.close(); }
    }
    // 跨屏取消。
    {
      const context = await browser.newContext({ viewport: { width: 1200, height: 700 } });
      const page = await context.newPage();
      try {
        await setup(page, { body: shellMarkup(), bindings: binding(), screens: 2 });
        await mouseDrag(page, { x: 80, y: 120 }, { x: 300, y: 120 }, async () => {
          await page.evaluate(() => {
            document.getElementById('screen').dispatchEvent(new WheelEvent('wheel', { deltaY: 120, bubbles: true, cancelable: true }));
          });
          await page.waitForTimeout(20);
        });
        assert.equal(await page.evaluate(() => document.getElementById('screen2').classList.contains('is-current')), true);
        assert.deepEqual(await panelState(page), baseState, '跨屏后抬手不得触发原屏轮播');
      } finally { await context.close(); }
    }
    // 切端取消。
    {
      const context = await browser.newContext({ viewport: { width: 1200, height: 700 } });
      const page = await context.newPage();
      try {
        await setup(page, { body: shellMarkup(), bindings: binding(), dualDevice: true });
        await mouseDrag(page, { x: 80, y: 120 }, { x: 300, y: 120 }, async () => {
          await page.setViewportSize({ width: 800, height: 700 });
          await page.waitForTimeout(30);
        });
        assert.deepEqual(await panelState(page), baseState, '切端后抬手不得触发原端轮播');
      } finally { await context.close(); }
    }
    // 弹层打开后又关闭（epoch 已变化）取消。
    {
      const context = await browser.newContext({ viewport: { width: 1200, height: 700 } });
      const page = await context.newPage();
      try {
        await setup(page, { body: shellMarkup(), bindings: binding(), modal: true,
          actions: { opener: { type: 'open-modal', targets: ['modal'] }, closer: { type: 'close-modal', targets: ['modal'] } } });
        await mouseDrag(page, { x: 80, y: 120 }, { x: 300, y: 120 }, async () => {
          await page.evaluate(() => {
            document.getElementById('opener').click();
            document.getElementById('closer').click();
          });
          await page.waitForTimeout(20);
        });
        assert.deepEqual(await panelState(page), baseState, '手势中弹层开又关仍应取消');
      } finally { await context.close(); }
    }
    // 隐藏又显示、移除又放回、候选变化（新增第二个重叠候选）取消。
    for (const [name, mutate] of [
      ['隐藏又恢复', () => {
        const owner = document.getElementById('owner');
        owner.style.display = 'none';
        owner.style.display = '';
      }],
      ['移除又放回', () => {
        const owner = document.getElementById('owner');
        const parent = owner.parentElement;
        owner.remove();
        parent.append(owner);
      }],
      ['候选增加', () => {
        const extra = document.getElementById('extra');
        extra.removeAttribute('hidden');
        extra.removeAttribute('inert');
      }],
    ]) {
      const context = await browser.newContext({ viewport: { width: 1200, height: 700 } });
      const page = await context.newPage();
      try {
        const extra = mutate && String(mutate).includes('extra')
          ? `<div id="extra" data-carousel="extra" hidden inert style="position:absolute;left:40px;top:40px;width:520px;height:260px;pointer-events:none">`
            + `<div id="extra-a" data-carousel-item style="position:absolute;inset:0"></div>`
            + `<div id="extra-b" data-carousel-item hidden inert style="position:absolute;inset:0"></div>`
            + `<button type="button" data-carousel-segment data-carousel-page="0" data-carousel-target="extra" data-ind-for="extra" style="pointer-events:auto">0</button>`
            + `<button type="button" data-carousel-segment data-carousel-page="1" data-carousel-target="extra" data-ind-for="extra" style="pointer-events:auto">1</button></div>`
          : '';
        await setup(page, { body: shellMarkup() + extra, bindings: { ...binding(), extra: { pagination: { kind: 'panels', panels: ['extra-a', 'extra-b'] } } } });
        await mouseDrag(page, { x: 80, y: 120 }, { x: 300, y: 120 }, async () => {
          await page.evaluate(mutate);
          await page.waitForTimeout(10);
        });
        assert.deepEqual(await panelState(page), baseState, name + ' 后抬手不得触发');
      } finally { await context.close(); }
    }
    // 严格白名单：显式背景标记 / 屏本身真实空白可触发；普通 img、装饰素材、非整屏、盖在上层均不可。
    for (const [name, background, shouldFlip, extra] of [
      ['显式背景标记', 'marker', true],
      ['屏本身真实空白', 'none', true],
      ['普通非交互 IMG', 'arbitrary', false],
      ['装饰 IMG.art', 'decor', false],
      ['非整屏 raster-art', 'partial', false],
      ['盖在轮播上层 raster-art', 'top', false],
    ]) {
      const context = await browser.newContext({ viewport: { width: 1200, height: 700 } });
      const page = await context.newPage();
      try {
        await setup(page, { body: shellMarkup(), bindings: binding(), background });
        const target = await page.evaluate(() => {
          const hit = document.elementFromPoint(80, 120);
          return { id: hit?.id ?? null, tag: hit?.tagName ?? null };
        });
        if (background === 'none') assert.ok(target.id === 'screen' || target.tag === 'DIV', '空白起点应落在屏/屏内容');
        await mouseDrag(page, { x: 80, y: 120 }, { x: 300, y: 120 });
        const after = await panelState(page);
        if (shouldFlip) assert.deepEqual(after, { aHidden: true, aInert: true, bHidden: false, bInert: false, pressed: ['1'] }, name);
        else assert.deepEqual(after, baseState, name);
      } finally { await context.close(); }
    }
    // P1-1：壳内背景到背景（移动超阈值但真实落点未命中 owner 有效区域）不翻页。
    {
      const context = await browser.newContext({ viewport: { width: 1200, height: 700 } });
      const page = await context.newPage();
      try {
        await setup(page, { body: shellMarkup(), bindings: binding() });
        const target = await page.evaluate(() => document.elementFromPoint(150, 120)?.id);
        assert.equal(target, 'bg');
        await mouseDrag(page, { x: 80, y: 120 }, { x: 150, y: 120 });
        assert.deepEqual(await panelState(page), baseState, '背景到背景横拖超过阈值也不得翻页');
      } finally { await context.close(); }
    }
    // MutationObserver 不因无关 class/style 变化取消合法手势。
    {
      const context = await browser.newContext({ viewport: { width: 1200, height: 700 } });
      const page = await context.newPage();
      try {
        await setup(page, { body: shellMarkup() + '<div id="unrelated" style="position:absolute;left:10px;top:10px;width:10px;height:10px"></div>',
          bindings: binding() });
        await mouseDrag(page, { x: 80, y: 120 }, { x: 300, y: 120 }, async () => {
          await page.evaluate(() => {
            const node = document.getElementById('unrelated');
            node.classList.add('harmless-change');
            node.style.opacity = '0.5';
          });
          await page.waitForTimeout(10);
        });
        assert.deepEqual(await panelState(page), { aHidden: true, aInert: true, bHidden: false, bInert: false, pressed: ['1'] },
          '无关 class/style 变化不得取消合法手势');
      } finally { await context.close(); }
    }
  } finally { await browser.close(); }
});

test('issue #328 单页静态段保留 span、通用圆点保持原行为', {
  skip: skipWithoutPlaywright(),
}, async () => {
  const { browser } = await launchChromium();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
    // 单页静态段：运行时仍输出 aria-hidden 的非按钮 span，不套用多页按段重置。
    await page.setContent('<style>div[data-carousel-item]{width:240px;height:80px}'
      + '[data-carousel-page]:not([data-carousel-segment]){background:#dce5f5;box-shadow:0 0 0 1px #25233b}'
      + 'button[data-carousel-segment]{background:transparent;border:0;padding:0;box-shadow:none;border-radius:0}</style>'
      + '<div data-device="pc"><section id="screen" data-screen="1" class="is-current">'
      + '<div id="owner" data-carousel="static"><div id="list"><div id="p0" data-carousel-item data-item-key="a"></div></div></div>'
      + '<span id="static-seg" data-ind-for="owner" data-carousel-segment data-carousel-segment-static data-carousel-segment-selected aria-hidden="true">S</span>'
      + '</section></div>');
    await page.evaluate((config) => { window.OnePageConfig = config; }, {
      language: 'zh-CN', actions: {}, components: {}, links: {}, languageUrls: {}, social: {},
      bindings: { owner: { pagination: { kind: 'panels', list: 'list', perPage: 1 } } },
    });
    await page.addScriptTag({ content: '(' + runtime.toString() + ')();' });
    const staticState = await page.evaluate(() => {
      const node = document.querySelector('#static-seg');
      return { tag: node?.tagName, hidden: node?.hidden, aria: node?.getAttribute('aria-hidden') };
    });
    assert.deepEqual(staticState, { tag: 'SPAN', hidden: false, aria: 'true' });

    // 通用圆点（生成型 / ind-artwork）原行为保留：非 segment 的 data-carousel-page 仍带默认底色/阴影。
    await page.setContent('<style>'
      + '[data-carousel-page]:not([data-carousel-segment]){flex:1 1 0;min-width:0;height:100%;background:#dce5f5;box-shadow:0 0 0 1px #25233b;border-radius:1em;opacity:.65}'
      + '[data-carousel-page][aria-pressed=true]:not([data-carousel-segment]){opacity:1;background:#fff}'
      + '[data-carousel-page][data-ind-artwork]:not([data-carousel-segment]){background:none;box-shadow:none;opacity:1}'
      + 'button[data-carousel-segment]{background:transparent;border:0;padding:0;box-shadow:none;border-radius:0}</style>'
      + '<div data-device="pc"><section id="screen" data-screen="1" class="is-current">'
      + '<div id="owner" data-carousel="dots"><div id="list">'
      + '<div data-carousel-item data-item-key="a"></div><div data-carousel-item data-item-key="b" hidden></div></div></div>'
      + '<div data-ind-for="owner"><span data-carousel-design><span data-ind-selected>ON</span><span>OFF</span></span></div>'
      + '<div id="owner2" data-carousel="dots2"><div id="list2">'
      + '<div data-carousel-item data-item-key="a"></div><div data-carousel-item data-item-key="b" hidden></div></div></div>'
      + '<div id="ind2" data-ind-for="owner2"></div>'
      + '</section></div>');
    await page.evaluate((config) => { window.OnePageConfig = config; }, {
      language: 'zh-CN', actions: {}, components: {}, links: {}, languageUrls: {}, social: {},
      bindings: {
        owner: { pagination: { kind: 'cards', list: 'list', perPage: 1 } },
        owner2: { pagination: { kind: 'cards', list: 'list2', perPage: 1 } },
      },
    });
    await page.addScriptTag({ content: '(' + runtime.toString() + ')();' });
    const evalDots = () => page.evaluate(() => {
      const read = (owner) => [...document.querySelectorAll('[data-ind-for="' + owner + '"] > button[data-carousel-page]')]
        .map((node) => ({ segmentation: node.hasAttribute('data-carousel-segment'),
          artwork: node.dataset.indArtwork, pressed: node.getAttribute('aria-pressed'),
          background: getComputedStyle(node).backgroundColor, shadow: getComputedStyle(node).boxShadow }));
      return { owner: read('owner'), owner2: read('owner2') };
    });
    const { owner: dots, owner2: plainDots } = await evalDots();
    assert.equal(dots.length, 2);
    assert.ok(dots.every((row) => !row.segmentation));
    assert.equal(dots[0].artwork, 'selected');
    assert.equal(dots[1].artwork, 'idle');
    assert.equal(dots[0].pressed, 'true');
    assert.equal(dots[0].shadow, 'none');
    assert.equal(dots[0].background, 'rgba(0, 0, 0, 0)');
    assert.equal(plainDots.length, 2);
    assert.ok(plainDots.every((row) => !row.segmentation && !row.artwork));
    assert.equal(plainDots[0].pressed, 'true');
    assert.notEqual(plainDots[0].shadow, 'none');
    assert.notEqual(plainDots[0].background, 'rgba(0, 0, 0, 0)');
  } finally { await browser.close(); }
});
