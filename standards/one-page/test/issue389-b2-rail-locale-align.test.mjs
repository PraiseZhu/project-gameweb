import { reviewReply } from '../src/review-reply.mjs';
// SC-B2 / #389-B2 回归：左右悬浮块贴边、同侧间距≥16px、宽矮屏等比收敛；
// 移动顶栏右侧图标组外语与基础语种右边距偏差≤2px。合成夹具，零业务词。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import zlib from 'node:zlib';
import { buildPage } from '../src/c-page-render.mjs';
import { planSideGroupRects, SIDE_RAIL_MIN_GAP_PX, sideGroupFixUnitCss, sideGroupTopCss } from '../src/foreground-layout.mjs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { createSafeStaticServer } from '../../stop1-figma-pixel/tool/src/safe-server.mjs';
import { combineSkip, ensureTmpDir, skipWithoutPlaywright, skipWithoutPngjs } from './helpers/env.mjs';
import { pillowPython } from './helpers/python.mjs';
import { browserCaseMs } from './browser-test-budget.mjs';
import { runAutoOnePage } from '../src/orchestrator/auto-onepage.mjs';
import { runCCheck } from '../src/c-check/index.mjs';
import { approve } from '../src/d-accept.mjs';
import { inspectAcceptance } from '../src/d-proof.mjs';
import { byteDigest, HANDOFF_CONSUMER } from '../src/handoff-check.mjs';
import { projectConfigPath, writeProjectConfigAtomic } from '../src/project-config.mjs';
import { runEBuild } from '../src/e-multilang/e-build.mjs';
import { targetRegion } from '../src/c-check/pixel-scope.mjs';
import { crc32 } from '../src/h-freeze/zip-pack.mjs';
import { compileOnePage } from '../../figma-naming/tool/src/onepage/compile.mjs';
import { allNodesOf } from '../../figma-naming/tool/src/inventory.mjs';
import { variantClusterLayout } from '../src/e-multilang/locale-variant-fit.mjs';

const SC_B2_VIEWPORTS = {
  pc: [[1158, 768], [1366, 768], [1440, 900], [1888, 768], [1920, 1080], [2560, 1080]],
  mobile: [[375, 667], [390, 844], [768, 1024], [975, 768]],
};

function skipWithoutPillow() {
  try {
    pillowPython();
    return false;
  } catch (error) {
    return String(error?.message ?? error);
  }
}

function jsonFile(path) {
  return JSON.parse(readFileSync(path));
}

function figmaFrame(id, name, x, y, width, height, children = [], extra = {}) {
  return {
    id, name, type: extra.type ?? 'FRAME', children,
    absoluteBoundingBox: { x, y, width, height },
    ...extra,
  };
}

function solid(r, g, b, a = 1) {
  return [{ type: 'SOLID', visible: true, color: { r, g, b, a } }];
}

function railLocaleDocument() {
  const langProp = (lang) => ({ lang: { type: 'VARIANT', value: lang } });
  const listLayout = { layoutPositioning: 'ABSOLUTE', layoutMode: 'HORIZONTAL', fills: solid(0.1, 0.15, 0.3) };
  const cnList = figmaFrame('50:12', 'list/右侧图标', 2526, 12, 200, 62, [
    figmaFrame('50:13', 'grp/图标甲', 2534, 20, 88, 46, [], { fills: solid(0.2, 0.4, 0.9) }),
    figmaFrame('50:14', 'grp/图标乙', 2630, 20, 88, 46, [], { fills: solid(0.2, 0.5, 0.8) }),
  ], listLayout);
  const enList = figmaFrame('50:22', 'list/右侧图标', 2446, 112, 280, 62, [
    figmaFrame('50:23', 'grp/图标甲', 2454, 120, 128, 46, [], { fills: solid(0.2, 0.4, 0.9) }),
    figmaFrame('50:24', 'grp/图标乙', 2590, 120, 128, 46, [], { fills: solid(0.2, 0.5, 0.8) }),
  ], listLayout);
  const cnVariant = figmaFrame('50:2', 'lang=cn', 2000, 0, 750, 86, [cnList], {
    type: 'COMPONENT', componentProperties: langProp('cn'), fills: solid(0.05, 0.05, 0.1),
  });
  const enVariant = figmaFrame('50:3', 'lang=en', 2000, 100, 750, 86, [enList], {
    type: 'COMPONENT', componentProperties: langProp('en'), fills: solid(0.05, 0.05, 0.1),
  });
  const set = figmaFrame('50:1', 'fix/顶部导航', 2000, 0, 750, 200, [cnVariant, enVariant], {
    type: 'COMPONENT_SET',
    componentPropertyDefinitions: {
      lang: { type: 'VARIANT', defaultValue: 'cn', variantOptions: ['cn', 'en'] },
    },
  });
  const instanceList = figmaFrame('I11:9;50:12', 'list/右侧图标', 526, 12, 200, 62, [
    figmaFrame('I11:9;50:13', 'grp/图标甲', 534, 20, 88, 46, [], { fills: solid(0.2, 0.4, 0.9) }),
    figmaFrame('I11:9;50:14', 'grp/图标乙', 630, 20, 88, 46, [], { fills: solid(0.2, 0.5, 0.8) }),
  ], listLayout);
  const instance = figmaFrame('11:9', 'fix/顶部导航', 0, 0, 750, 86, [instanceList], {
    type: 'INSTANCE', componentId: '50:2', componentProperties: langProp('cn'),
    constraints: { vertical: 'TOP', horizontal: 'LEFT' }, fills: solid(0.05, 0.05, 0.1),
  });
  const word = figmaFrame('11:5', '标题', 40, 120, 400, 60, [], {
    type: 'TEXT', characters: '首页',
    style: { fontFamily: 'One Page Fixture', fontWeight: 400, fontSize: 36 },
    fills: solid(0.95, 0.95, 0.95),
  });
  const nav = figmaFrame('11:4', 'btn/下一屏@action=nextScreen', 40, 400, 280, 80, [], {
    fills: solid(0.15, 0.35, 0.7),
  });
  const mobileFirst = figmaFrame('11:2', 'sec/1-首页', 0, 0, 750, 1430, [instance, word, nav], {
    fills: solid(0.04, 0.05, 0.08),
  });
  const follow = { ...word, id: '11:6', absoluteBoundingBox: { x: 40, y: 1550, width: 400, height: 60 } };
  const mobileSecond = figmaFrame('11:3', 'sec/2-后页', 0, 1430, 750, 1430, [follow], {
    fills: solid(0.04, 0.05, 0.08),
  });
  const page = figmaFrame('11:1', 'cn_mobile', 0, 0, 750, 2860, [mobileFirst, mobileSecond]);
  return {
    document: { id: '1:2', name: 'SC-B2 rail locale', type: 'CANVAS', children: [page, set] },
    mobileFirst, mobileSecond, nav, instance,
  };
}

function indexNodeBoxes(root, map = new Map()) {
  if (root?.id && root.absoluteBoundingBox) map.set(root.id, root.absoluteBoundingBox);
  for (const child of root?.children ?? []) indexNodeBoxes(child, map);
  return map;
}

function svg(width, height) {
  return Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + height
    + '" viewBox="0 0 ' + width + ' ' + height + '"><rect width="100%" height="100%" fill="#224488"/></svg>',
  );
}

function makeOfflineFetch(document) {
  const boxes = indexNodeBoxes(document);
  return async (address) => {
    const url = new URL(address);
    if (url.hostname === 'api.figma.com') {
      if (url.pathname.endsWith('/nodes')) {
        return Response.json({ version: '1', nodes: { '1:2': { document } } });
      }
      if (url.pathname.includes('/images/')) {
        const ids = (url.searchParams.get('ids') ?? '').split(',').filter(Boolean);
        const format = url.searchParams.get('format') || 'png';
        const images = {};
        for (const id of ids) {
          images[id] = 'https://render.fixture.invalid/' + encodeURIComponent(id) + '.bin?format=' + encodeURIComponent(format);
        }
        return Response.json({ images });
      }
    }
    if (url.hostname === 'render.fixture.invalid') {
      const id = decodeURIComponent(url.pathname.slice(1)).replace(/\.bin$/, '');
      const box = boxes.get(id);
      const width = Math.max(1, Math.round(box?.width ?? 32));
      const height = Math.max(1, Math.round(box?.height ?? 32));
      const format = url.searchParams.get('format') || 'png';
      if (format === 'svg') return new Response(svg(width, height), { headers: { 'content-type': 'image/svg+xml' } });
      return new Response(png(width, height, [40, 70, 130, 255]), { headers: { 'content-type': 'image/png' } });
    }
    return Response.json({ images: {} });
  };
}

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
    crc.writeUInt32BE(crc32(Buffer.concat([name, data])));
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

function node(id, extra) {
  return { id, type: 'FRAME', status: 'determined', scope: 'page', ancestorIds: extra.ancestorIds ?? [], ...extra };
}

function stackedButtons(parentId, ancestors, pageX, pageY, prefix, railH) {
  return [0, 1].map((index) => {
    const local = { x: 4, y: 20 + index * 100, w: 72, h: 72 };
    assert.ok(local.y + local.h <= railH, '按钮必须落在侧栏块内');
    return node(prefix + '-b' + index, {
      role: 'btn', name: 'btn/' + prefix + index, parentId,
      ancestorIds: ancestors,
      parentBox: local,
      pageBox: { x: pageX + local.x, y: pageY + local.y, w: local.w, h: local.h },
      box: { x: pageX + local.x, y: pageY + local.y, w: local.w, h: local.h },
      action: { type: 'open-link', key: prefix + index, url: null },
    });
  });
}

function sideRail(id, sectionId, side, stage, y, h) {
  const w = Math.round(stage.w * 0.03);
  const x = side === 'left' ? 16 : stage.w - w - 16;
  const box = { x, y, w, h };
  const rail = node(id, {
    role: 'fix', name: 'fix/' + side + '-' + id, parentId: sectionId, ancestorIds: [sectionId],
    box, parentBox: box, pageBox: box,
    layout: { constraints: { horizontal: side === 'left' ? 'LEFT' : 'RIGHT', vertical: 'TOP' } },
  });
  return [rail, ...stackedButtons(id, [sectionId, id], x, y, id, h)];
}

function topRail(sectionId, stage) {
  const railH = Math.round(stage.h * 0.06);
  const rail = node('top-rail', {
    role: 'fix', name: 'fix/顶部导航', parentId: sectionId, ancestorIds: [sectionId],
    box: { x: 0, y: 0, w: stage.w, h: railH },
    parentBox: { x: 0, y: 0, w: stage.w, h: railH },
    pageBox: { x: 0, y: 0, w: stage.w, h: railH },
    layout: { constraints: { horizontal: 'CENTER', vertical: 'TOP' }, layoutMode: 'HORIZONTAL' },
  });
  const groupW = Math.round(stage.w * 0.28);
  const groupX = stage.w - groupW - 24;
  const list = node('icon-list', {
    role: 'list', name: 'list/右侧图标', parentId: 'top-rail', ancestorIds: [sectionId, 'top-rail'],
    box: { x: groupX, y: 12, w: groupW, h: railH - 20 },
    parentBox: { x: groupX, y: 12, w: groupW, h: railH - 20 },
    pageBox: { x: groupX, y: 12, w: groupW, h: railH - 20 },
    layout: { layoutMode: 'HORIZONTAL', layoutPositioning: 'ABSOLUTE' },
  });
  const btnW = Math.round(groupW / 2 - 8);
  const btns = [0, 1].map((index) => {
    const local = { x: 4 + index * (btnW + 8), y: 4, w: btnW, h: Math.max(railH - 28, 8) };
    assert.ok(local.x + local.w <= groupW && local.y + local.h <= railH - 20, '顶栏按钮必须落在右侧组内');
    return node('icon-btn-' + index, {
      role: 'btn', name: 'btn/icon' + index, parentId: 'icon-list',
      ancestorIds: [sectionId, 'top-rail', 'icon-list'],
      parentBox: local,
      pageBox: { x: groupX + local.x, y: 12 + local.y, w: local.w, h: local.h },
      box: { x: groupX + local.x, y: 12 + local.y, w: local.w, h: local.h },
      action: { type: 'open-link', key: 'icon' + index, url: null },
    });
  });
  return { rail, list, btns, groupX, groupW, railH };
}

function makeInventory(end, width, height) {
  const stage = { w: width, h: height };
  const secId = end + '-s1';
  const secBox = { x: 0, y: 0, w: width, h: height };
  const nodes = [
    node(secId, {
      role: 'sec', name: 'sec/1-屏', label: '1', parentId: null, ancestorIds: [],
      box: secBox, parentBox: { x: 0, y: 0, w: width, h: height }, pageBox: secBox,
    }),
    node(end + '-bg', {
      role: 'bg', name: 'bg/背景', parentId: secId, ancestorIds: [secId],
      box: secBox, parentBox: { x: 0, y: 0, w: width, h: height }, pageBox: secBox,
      style: { fills: [{ type: 'IMAGE', visible: true, scaleMode: 'FILL' }] },
    }),
  ];
  const top = topRail(secId, stage);
  nodes.push(top.rail, top.list, ...top.btns);
  const scatter = end === 'pc'
    ? [[40, 420], [900, 420], [980, 420]]
    : [[40, 280], [620, 280], [700, 280]];
  scatter.forEach(([y, h], index) => {
    nodes.push(...sideRail(end + '-left-' + index, secId, 'left', stage, y, h));
    nodes.push(...sideRail(end + '-right-' + index, secId, 'right', stage, y, h));
  });
  const assets = [{
    end, nodeId: end + '-bg', path: 'assets/' + end + '-bg.png',
    width, height, sha256: 'a'.repeat(64), box: secBox,
  }];
  return { assets, inventory: { nodes, attachments: {}, relations: [], fonts: { resources: {} } }, top };
}

function writePage(root) {
  const pc = makeInventory('pc', 3840, 2140);
  const mobile = makeInventory('mobile', 750, 1430);
  writeFileSync(join(root, 'assets', 'pc-bg.png'), png(32, 18, [40, 70, 130, 255]));
  writeFileSync(join(root, 'assets', 'mobile-bg.png'), png(20, 38, [30, 90, 160, 255]));
  const out = buildPage({
    baseLanguage: 'cn', ends: ['pc', 'mobile'],
    inventories: { pc: pc.inventory, mobile: mobile.inventory },
    manifest: { fonts: [], assets: [...pc.assets, ...mobile.assets] }, pairing: {},
  });
  mkdirSync(join(root, 'css'), { recursive: true });
  mkdirSync(join(root, 'js'), { recursive: true });
  for (const [name, content] of Object.entries(out.files)) writeFileSync(join(root, name), content);
  return { out, pc, mobile };
}

function assertNoOverlap(group, label) {
  const sorted = [...group].sort((a, b) => a.top - b.top);
  for (let index = 1; index < sorted.length; index += 1) {
    const gap = sorted[index].top - sorted[index - 1].bottom;
    assert.ok(gap >= SIDE_RAIL_MIN_GAP_PX, label + ' 同侧间距必须 ≥16px：' + gap);
  }
}

function assertPinned(item, label) {
  const expected = (item.designInset ?? 0) * (item.unit ?? 0) / 200;
  const actual = item.side === 'left' ? item.left : item.rightInset;
  assert.ok(item.width > 0 && item.height > 0, label + ' 元素非空');
  if (item.width > 0 && item.height > 0 && Number.isFinite(item.designW) && item.designW > 0 && Number.isFinite(item.designH) && item.designH > 0) {
    assert.ok(Math.abs(item.width / item.height - item.designW / item.designH) < 0.02, label + ' 长宽同比');
  }
  assert.ok(Math.abs(actual - expected) <= 2, label + ' 贴边 ' + actual + ' 期望 ' + expected);
  assert.ok(item.top >= -0.5, label + ' 上缘不得裁切：' + item.top);
}

function assertRightAlign(baseInset, otherInset, label, max = 2) {
  const delta = Math.abs(baseInset - otherInset);
  assert.ok(delta <= max, label + ' 右边距偏差 ' + delta + '（' + otherInset + ' vs ' + baseInset + '）');
}

test('SC-B2 单元：Node 20 用 zip-pack crc32 写 PNG，离线 /images/ 按节点尺寸给地址', async () => {
  assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926);
  const bytes = png(4, 3, [10, 20, 30, 255]);
  assert.equal(bytes.toString('hex', 0, 8), '89504e470d0a1a0a');
  assert.equal(bytes.toString('ascii', 12, 16), 'IHDR');
  assert.equal(bytes.readUInt32BE(16), 4);
  assert.equal(bytes.readUInt32BE(20), 3);
  const { document } = railLocaleDocument();
  const fetchImpl = makeOfflineFetch(document);
  const images = await (await fetchImpl('https://api.figma.com/v1/images/B2RAIL?ids=11:9,50:12&format=png')).json();
  assert.equal(images.images['11:9'], 'https://render.fixture.invalid/11%3A9.bin?format=png');
  const pngBytes = Buffer.from(await (await fetchImpl(images.images['11:9'])).arrayBuffer());
  assert.equal(pngBytes.readUInt32BE(16), 750);
  assert.equal(pngBytes.readUInt32BE(20), 86);
  const svgListed = await (await fetchImpl('https://api.figma.com/v1/images/B2RAIL?ids=11:9&format=svg')).json();
  const svgBody = await (await fetchImpl(svgListed.images['11:9'])).text();
  assert.match(svgBody, /width="750"/);
  assert.match(svgBody, /height="86"/);
});

test('SC-B2 单元：合成稿 lang 轴经 compileOnePage 后外语组 widthRem 1.4、右缘钉住、无碰撞', () => {
  const { document } = railLocaleDocument();
  const set = document.children.find((node) => node.type === 'COMPONENT_SET');
  assert.deepEqual(Object.keys(set.componentPropertyDefinitions), ['lang']);
  assert.equal(set.children[0].componentProperties.lang.value, 'cn');
  assert.equal(set.children[1].componentProperties.lang.value, 'en');
  const inventory = compileOnePage(document, { config: { actions: { nextScreen: { type: 'next-section' } } }, inventoryOptions: {} });
  assert.notEqual(inventory.ok, false, JSON.stringify(inventory.issues?.slice(0, 3)));
  assert.ok(inventory.attachments?.componentSets?.[0]?.componentPropertyDefinitions?.lang, '清单必须保留 lang 轴');
  const byId = new Map(allNodesOf(inventory).map((node) => [node.id, node]));
  const aligned = variantClusterLayout({ instanceId: '11:9', inventory, byId, lang: 'en' });
  assert.ok(aligned, 'lang 轴必须产出变体簇规则');
  assert.equal(aligned.collisions.length, 0, '外语组不得碰撞');
  assert.equal(aligned.rules.length, 3);
  const list = aligned.rules.find((row) => row.nodeId === 'I11:9;50:12');
  assert.ok(list, '右侧组必须有规则');
  assert.equal(list.widthRem, 1.4);
  assert.ok(Math.abs(list.leftRem - 2.23) < 0.01, 'leftRem 按简中右缘反推');
  assert.ok(Math.abs((list.leftRem + list.widthRem) - 3.63) < 0.01, 'left+width 钉在简中右缘');
  assert.equal(list.rightRem, undefined);
});

test('SC-B2 单元：同侧组等比收敛后间距≥16px、0 重叠、贴边', () => {
  const boxes = [
    { id: 'a', side: 'right', x: 3700, y: 80, w: 120, h: 1800, stageW: 3840 },
    { id: 'b', side: 'right', x: 3700, y: 120, w: 120, h: 1800, stageW: 3840 },
  ];
  const { rects } = planSideGroupRects(boxes, { viewportH: 768, socialUnitPx: 1158 / 19.2 });
  assert.equal(rects.length, 2);
  assertNoOverlap(rects, '1158×768');
  const gap = rects[1].top - rects[0].bottom;
  assert.ok(gap >= 16, '宽矮屏间距：' + gap);
  assert.ok(rects[0].bottom <= 768 && rects[1].bottom <= 768, '不得裁切视口');
  for (const row of rects) assertPinned(row, '1158×768 ' + row.id);
  const short = { ...rects[1], top: rects[0].bottom + 15 };
  assert.throws(() => assertNoOverlap([rects[0], short], '15px间距负例'), /间距必须/);
});

test('SC-B2 单元：三块偏离中心按前一块实际 bottom+16 顺延，并夹在屏底剩余高度内', () => {
  const boxes = [
    { id: 'a', side: 'right', x: 3720, y: 10, w: 120, h: 100, stageW: 3840 },
    { id: 'b', side: 'right', x: 3720, y: 500, w: 120, h: 100, stageW: 3840 },
    { id: 'c', side: 'right', x: 3720, y: 550, w: 120, h: 100, stageW: 3840 },
  ];
  const { rects } = planSideGroupRects(boxes, { viewportH: 768, socialUnitPx: 200 });
  assert.equal(rects.length, 3);
  assertNoOverlap(rects, '三块散布');
  assert.ok(rects[2].top >= rects[1].bottom + 16, '第三块不得用自身 y=550 去撞第二块 bottom');
  assert.ok(rects[2].bottom <= 768, '第三块不得裁切屏底');
  const css = sideGroupTopCss(boxes.map(({ y, h }) => ({ y, h })), 2, { stageH: 2140 });
  assert.match(css, /top:max\(/);
  assert.match(css, / - \(/);
  assert.match(css, /transform:none/);
  const zero = planSideGroupRects([
    { id: 'z', side: 'left', x: 0, y: 40, w: 80, h: 120, stageW: 3840 },
  ], { viewportH: 768, socialUnitPx: 200 });
  assert.equal(zero.rects[0].left, 0);
  assertPinned(zero.rects[0], '零边距');
});

test('SC-B2 单元：单块 --fix-unit 公式保持原单块限高；多块预留 16px', () => {
  const one = sideGroupFixUnitCss([{ y: 40, h: 1800 }]);
  assert.match(one, /100dvh - env\(safe-area-inset-top,0px\) - env\(safe-area-inset-bottom,0px\)\) \/ 9/);
  assert.doesNotMatch(one, /16px/);
  const two = sideGroupFixUnitCss([{ y: 40, h: 1800 }, { y: 80, h: 1800 }]);
  assert.match(two, /16px/);
  assert.match(sideGroupTopCss([{ y: 40, h: 1800 }, { y: 80, h: 1800 }], 0, { stageH: 2140 }), /top:max\(/);
  assert.match(sideGroupTopCss([{ y: 40, h: 1800 }, { y: 80, h: 1800 }], 1, { stageH: 2140 }), / - \(/);
});

test('SC-B2 静态：编译 CSS 对同侧两块共享 --fix-unit，移动顶栏右侧组 left:auto;right', () => {
  const { base, root } = createIsolated('issue389-b2-static');
  try {
    mkdirSync(join(root, 'assets'), { recursive: true });
    const { out } = writePage(root);
    const css = out.files['css/styles.css'] + '\n' + out.files['css/mobile.css'];
    assert.match(css, /--fix-unit:min\(var\(--social-unit\)/);
    assert.match(css, /16px/);
    assert.match(css, /top:max\(/);
    assert.match(css, / - \(/);
    const railEndRules = css.match(/\.module#[\w-]+\[data-rail-end\]\{[^}]+\}/g) ?? [];
    assert.ok(railEndRules.length >= 1, '必须写出顶栏右锚规则');
    for (const rule of railEndRules) {
      assert.match(rule, /left:auto;right:/);
      assert.doesNotMatch(rule, /en-|kr-|jp-/);
    }
    assert.match(out.files['cn.html'], /data-viewport-side="left"/);
    assert.match(out.files['cn.html'], /data-viewport-side="right"/);
    assert.match(out.files['cn.html'], /data-viewport-rail="top"/);
    assert.match(out.files['cn.html'], /data-rail-end="1"/);
    assert.match(out.files['css/mobile.css'], /\.module#[\w-]+\[data-rail-end\]\{left:auto;right:/);
  } finally {
    cleanupIsolated(base, root);
  }
});

test('SC-B2：10 档视口真实 Chromium——左右悬浮块贴边、间距≥16px、0 重叠裁切',
  { skip: combineSkip(skipWithoutPlaywright()), timeout: 180000 }, async () => {
    const { base, root } = createIsolated('issue389-b2-browser');
    mkdirSync(join(root, 'assets'), { recursive: true });
    const { browser } = await launchChromium(process.cwd());
    try {
      writePage(root);
      const url = pathToFileURL(join(root, 'cn.html')).href;
      for (const [end, viewports] of Object.entries(SC_B2_VIEWPORTS)) {
        for (const [width, height] of viewports) {
          const page = await browser.newPage({ viewport: { width, height } });
          await page.emulateMedia({ reducedMotion: 'reduce' });
          await page.goto(url);
          await page.waitForFunction((end) => {
            const device = [...document.querySelectorAll('[data-device]')].find((el) => el.dataset.device === end && getComputedStyle(el).display !== 'none');
            return Boolean(device?.querySelector('.screen.is-current'));
          }, end);
          const measured = await page.evaluate((end) => {
            const device = [...document.querySelectorAll('[data-device]')].find((el) => el.dataset.device === end && getComputedStyle(el).display !== 'none');
            const sides = [...device.querySelectorAll('[data-viewport-side]')].map((el) => {
              const rect = el.getBoundingClientRect();
              return {
                id: el.id, side: el.getAttribute('data-viewport-side'),
                left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
                width: rect.width, height: rect.height,
                rightInset: innerWidth - rect.right,
              };
            });
            return { width: innerWidth, height: innerHeight, sides };
          }, end);
          const label = end + ' ' + width + 'x' + height;
          const designW = Math.round((end === 'pc' ? 3840 : 750) * 0.03);
          const designH = end === 'pc' ? 420 : 280;
          const designInset = 16;
          assert.ok(measured.sides.filter((row) => row.side === 'left').length >= 3, label + ' 至少三块左侧栏');
          assert.ok(measured.sides.filter((row) => row.side === 'right').length >= 3, label + ' 至少三块右侧栏');
          for (const side of ['left', 'right']) {
            const group = measured.sides.filter((row) => row.side === side);
            assertNoOverlap(group, label + ' ' + side);
            for (const item of group) {
              assert.ok(item.width > 0 && item.height > 0, label + ' 元素非空');
              assert.ok(item.top >= -0.5 && item.bottom <= height + 0.5, label + ' 0 裁切');
              assert.ok(Math.abs(item.width / item.height - designW / designH) < 0.05, label + ' 长宽同比');
              const scale = item.width / designW;
              const expectedInset = designInset * scale;
              const actual = side === 'left' ? item.left : item.rightInset;
              assert.ok(Math.abs(actual - expectedInset) <= 2, label + ' 贴边 ' + actual + ' 期望 ' + expectedInset);
            }
          }
          await page.close();
        }
      }
    } finally {
      await browser.close().catch(() => {});
      cleanupIsolated(base, root);
    }
  });

test('SC-B2 冲突压力：生产 left:auto;right 压过手写 html:lang left（正例须走 runEBuild，本条不是 E 产物）',
  { skip: combineSkip(skipWithoutPlaywright()), timeout: 120000 }, async () => {
    const { base, root } = createIsolated('issue389-b2-locale');
    mkdirSync(join(root, 'assets'), { recursive: true });
    const { browser } = await launchChromium(process.cwd());
    try {
      writePage(root);
      const url = pathToFileURL(join(root, 'cn.html')).href;
      for (const [width, height] of SC_B2_VIEWPORTS.mobile) {
        const page = await browser.newPage({ viewport: { width, height } });
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await page.goto(url);
        await page.waitForFunction(() => {
          const device = [...document.querySelectorAll('[data-device]')].find((el) => el.dataset.device === 'mobile' && getComputedStyle(el).display !== 'none');
          return Boolean(device?.querySelector('[data-viewport-rail="top"]'));
        });
        const readRight = () => page.evaluate(() => {
          const device = [...document.querySelectorAll('[data-device]')].find((el) => el.dataset.device === 'mobile' && getComputedStyle(el).display !== 'none');
          const group = device.querySelector('[data-rail-end]');
          const rect = group.getBoundingClientRect();
          return { id: group.id, rightInset: innerWidth - rect.right, left: rect.left, width: rect.width, right: rect.right };
        });
        const baseGeom = await readRight();
        assert.ok(baseGeom.width > 0 && baseGeom.id, '右侧组必须存在');
        await page.evaluate(({ groupId, width }) => {
          let style = document.getElementById('sc-b2-locale');
          if (!style) {
            style = document.createElement('style');
            style.id = 'sc-b2-locale';
            document.head.append(style);
          }
          style.textContent = 'html:lang(en) #' + CSS.escape(groupId) + '{left:0;width:' + width + 'px}';
          document.documentElement.lang = 'en';
        }, { groupId: baseGeom.id, width: baseGeom.width + 80 });
        const foreignGeom = await readRight();
        const label = 'mobile ' + width + 'x' + height;
        assertRightAlign(baseGeom.rightInset, foreignGeom.rightInset, label);
        assert.ok(foreignGeom.width >= baseGeom.width + 79, label + ' 宽度须被外语规则加宽');
        await page.evaluate(() => {
          const group = [...document.querySelectorAll('[data-device]')].find((el) => el.dataset.device === 'mobile' && getComputedStyle(el).display !== 'none').querySelector('[data-rail-end]');
          const current = innerWidth - group.getBoundingClientRect().right;
          group.style.right = Math.max(0, current - 3) + 'px';
        });
        const broken = await readRight();
        assert.ok(Math.abs(broken.rightInset - baseGeom.rightInset) >= 3 - 0.01, label + ' 3px 右移必须可被测到');
        assert.throws(() => assertRightAlign(baseGeom.rightInset, broken.rightInset, '3px越界负例', 2), /右边距偏差/);
        await page.close();
      }
    } finally {
      await browser.close().catch(() => {});
      cleanupIsolated(base, root);
    }
  });

test('SC-B2：runEBuild 外语页顶栏右缘',
  { skip: combineSkip(skipWithoutPlaywright(), skipWithoutPngjs(), skipWithoutPillow()), timeout: browserCaseMs },
  async (context) => {
    const { base, root } = createIsolated('issue389-b2-e');
    context.after(() => cleanupIsolated(base, root));
    const { document, mobileFirst, mobileSecond, nav } = railLocaleDocument();
    const fetchImpl = makeOfflineFetch(document);
    const options = {
      url: 'https://www.figma.com/design/B2RAIL/fixture?node-id=1-2',
      languages: 'cn,en', baseLanguage: 'cn', platform: 'mobile',
      runRoot: join(root, 'producer'), tokenValue: 'b2-offline-synthetic-token', fetchImpl,
    };
    const stateDir = join(root, 'auto');
    mkdirSync(stateDir);
    const { tokenValue, fetchImpl: fixtureFetch, ...scopeOptions } = options;
    const engine = { stateDir, stages: { A: scopeOptions } };
    const local = {
      A: { tokenValue, fetchImpl: fixtureFetch },
      B1: { tokenValue, fetchImpl: fixtureFetch },
      B2: { tokenValue, fontDiscovery: { directories: [] } },
      C1: { tokenValue, fetchImpl: fixtureFetch, python: pillowPython() },
    };
    const waiting = await runAutoOnePage(engine, local);
    assert.equal(waiting.group, 1, 'A 必须停在确认：' + JSON.stringify(waiting));
    const configPath = projectConfigPath(options.runRoot, 'B2RAIL', '1:2');
    const cnFont = readFileSync(new URL('./fixtures/fonts/one-page-variable.otf', import.meta.url));
    const enFont = Buffer.from(readFileSync(new URL('./fixtures/fonts/e-copy-fixture.otf.base64', import.meta.url), 'utf8'), 'base64');
    const font = (file, bytes) => ({ file, format: 'otf', weights: [400], source: 'fixture', license: 'fixture license', digest: 'sha256:' + byteDigest(bytes) });
    writeProjectConfigAtomic(configPath, {
      actions: { nextScreen: { type: 'next-section' } },
      fonts: {
        faces: { 'One Page Fixture/400': { cn: 'cn', en: 'en' } },
        resources: { cn: font('cn.otf', cnFont), en: font('en.otf', enFont) },
      },
    });
    writeFileSync(join(dirname(configPath), 'cn.otf'), cnFont);
    writeFileSync(join(dirname(configPath), 'en.otf'), enFont);
    const l10nSnapshot = join(root, 'translations.json');
    writeFileSync(l10nSnapshot, JSON.stringify({ source: { range: 'fixture!A1:B2' }, values: [['简中', '英语'], ['首页', 'Home']] }));
    engine.stages = {
      A: { ...scopeOptions, shownFp: waiting.details.fingerprintPrefix, confirmQuote: '合成测试确认', confirmSource: 'test' },
      B2: { l10nSnapshot, fontDiscovery: { directories: [] } },
      C1: { runDir: join(root, 'c1') }, C2: { runDir: join(root, 'c2') },
    };
    const untilC3 = await runAutoOnePage(engine, local);
    if (untilC3.step === 'B2' && untilC3.status === 'waiting') {
      throw new Error('B2 出现未预置回答的题：' + JSON.stringify(untilC3.details?.questions ?? untilC3));
    }
    assert.equal(untilC3.step, 'C3', 'A→D 必须走到 C3：' + JSON.stringify(untilC3));
    const state = jsonFile(join(stateDir, 'auto-onepage.json'));
    assert.deepEqual(state.receipts.map(({ step }) => step), ['A', 'B1', 'B2', 'B3', 'C1', 'C2']);
    const [scopeEntry, b3Entry, c1Entry, c2Entry] = ['A', 'B3', 'C1', 'C2'].map((step) => state.receipts.find((entry) => entry.step === step));
    const b3 = { pack: dirname(b3Entry.path), version: b3Entry.version, scopeVersion: scopeEntry.version };
    const upstream = { pack: b3.pack, expectVersion: b3.version, scopeVersion: b3.scopeVersion, consumerContract: HANDOFF_CONSUMER };
    const assets = { assetsPack: dirname(c1Entry.path), assetsVersion: c1Entry.version, assetsSha256: jsonFile(c1Entry.path).output.digest };
    const c2 = { pack: dirname(c2Entry.path), version: c2Entry.version };
    const meta = jsonFile(join(c2.pack, 'c2-build-meta.json'));
    const viewport = { width: 375, height: 715 };
    const refs = join(root, 'refs');
    mkdirSync(refs);
    const { browser } = await launchChromium(process.cwd());
    const shots = new Map();
    try {
      const server = createSafeStaticServer(join(c2.pack, 'page'));
      const origin = await server.listen();
      try {
        const page = await browser.newPage({ viewport });
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await page.goto(origin + '/cn.html');
        await page.evaluate(() => document.fonts.ready.then(() => undefined));
        await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const first = meta.nodes.find((node) => node.end === 'mobile' && node.nodeId === mobileFirst.id && node.role === 'sec');
        const second = meta.nodes.find((node) => node.end === 'mobile' && node.nodeId === mobileSecond.id && node.role === 'sec');
        assert.ok(first && second, 'C2 必须有两屏 sec');
        shots.set(first.nodeId, await page.screenshot({ timeout: 5000 }));
        await page.keyboard.press('PageDown');
        await page.waitForFunction((id) => document.getElementById(id)?.classList.contains('is-current'), second.domId);
        await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        shots.set(second.nodeId, await page.screenshot({ timeout: 5000 }));
        await page.close();
      } finally {
        await server.close();
      }
    } finally {
      await browser.close().catch(() => {});
    }
    const screens = [mobileFirst, mobileSecond].map((section, number) => {
      const screen = meta.nodes.find((node) => node.nodeId === section.id);
      const control = meta.nodes.find((node) => node.nodeId === nav.id);
      const local = number === 0 && control ? [{ domId: control.domId, region: targetRegion(meta, screen, control, viewport).region }] : [];
      const path = 'mobile-' + number + '.png';
      writeFileSync(join(refs, path), shots.get(section.id));
      return { end: 'mobile', nodeId: section.id, viewport, path, sha256: byteDigest(shots.get(section.id)), local };
    });
    const index = Buffer.from(JSON.stringify({
      schema: 'onepage-pixel-reference/v1', baseLanguage: meta.baseLanguage, scopeVersion: meta.scopeVersion,
      b3Digest: meta.b3.digest, screens,
    }));
    const references = join(refs, 'index.json');
    writeFileSync(references, index);
    const out = join(root, 'c3');
    mkdirSync(out);
    const checked = await runCCheck({
      ...upstream, handoffPack: b3.pack, pack: c2.pack, expectVersion: c2.version, out,
      references, referencesSha256: byteDigest(index),
    });
    assert.equal(checked.status, 'pass', 'C3 必须过：' + JSON.stringify(checked.rounds?.[0]?.problems ?? checked));
    const approvalInput = {
      check: join(checked.rounds[0].root, 'stage-record.json'), pagePack: c2.pack, pageVersion: c2.version,
      checkVersion: checked.rounds[0].version, scopeVersion: b3.scopeVersion,
    };
    const acceptance = inspectAcceptance(approvalInput);
    const confirmation = join(root, 'confirmation.json');
    const confirmationBytes = Buffer.from(JSON.stringify({
      schema: 'onepage-d-dialogue-confirmation/v1', designer: '合成夹具', basis: reviewReply('D', acceptance.fingerprint), fingerprint: acceptance.fingerprint,
    }));
    writeFileSync(confirmation, confirmationBytes);
    const approvalRoot = join(root, 'approval');
    mkdirSync(approvalRoot);
    const approved = approve({
      ...approvalInput, output: join(approvalRoot, 'approved'), confirmation, confirmationSha256: byteDigest(confirmationBytes),
    });
    const eInputs = {
      ...approvalInput, ...assets, approval: approved.record, approvalVersion: approved.version,
      handoffPack: b3.pack, handoffVersion: b3.version, consumerContract: HANDOFF_CONSUMER, runDir: join(root, 'e'),
    };
    const built = await runEBuild(eInputs);
    assert.equal(built.result, 'pass', 'runEBuild 必须过：' + JSON.stringify(built));
    const cnHtml = readFileSync(join(built.pack, 'page/cn.html'), 'utf8');
    const enHtml = readFileSync(join(built.pack, 'page/en.html'), 'utf8');
    assert.match(cnHtml, /data-rail-end/);
    assert.match(enHtml, /data-rail-end/);
    assert.match(readFileSync(join(built.pack, 'page/css/locales.css'), 'utf8'), /html:lang\(en\)/);
    const { browser: measureBrowser } = await launchChromium(process.cwd());
    try {
      const server = createSafeStaticServer(join(built.pack, 'page'));
      const origin = await server.listen();
      try {
        for (const [width, height] of SC_B2_VIEWPORTS.mobile) {
          const measure = async (file) => {
            const page = await measureBrowser.newPage({ viewport: { width, height } });
            await page.emulateMedia({ reducedMotion: 'reduce' });
            await page.goto(origin + '/' + file);
            await page.waitForFunction(() => {
              const device = [...document.querySelectorAll('[data-device]')].find((el) => getComputedStyle(el).display !== 'none')
                ?? document.body;
              return Boolean(device.querySelector('[data-rail-end]'));
            });
            const geom = await page.evaluate(() => {
              const device = [...document.querySelectorAll('[data-device]')].find((el) => getComputedStyle(el).display !== 'none')
                ?? document.body;
              const group = device.querySelector('[data-rail-end]');
              const rect = group.getBoundingClientRect();
              return { id: group.id, width: rect.width, height: rect.height, left: rect.left, rightInset: innerWidth - rect.right };
            });
            await page.close();
            return geom;
          };
          const cn = await measure('cn.html');
          const en = await measure('en.html');
          const label = width + 'x' + height;
          assert.ok(cn.width > 0 && en.width > 0, label + ' cn/en 右侧组必须存在');
          assert.ok(en.width >= cn.width + 1, label + ' 外语宽必须变：en=' + en.width + ' cn=' + cn.width);
          assertRightAlign(cn.rightInset, en.rightInset, label);
        }
      } finally {
        await server.close();
      }
    } finally {
      await measureBrowser.close().catch(() => {});
    }
  });
