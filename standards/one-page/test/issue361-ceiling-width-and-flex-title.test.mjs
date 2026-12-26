// issue #361 回归：
// 1) 弹窗标题不因下方不同 y 带奖品图里的烘焙竖分隔线被误收紧（同 y 带仍严格收紧）；
// 2) HUG 水平间隙不超过稿面真实兄弟间距（8px 不向内侵入原盒）；
// 3) 居中左右装饰图标的 HORIZONTAL HUG 帧可推开装饰（direction=both 整帧算宽），
//    但 2 文本兄弟 / 外层兄弟 / fixedAncestor 边界仍严格约束；
// 4) mergedCeiling 不缩盒、planAdjustments 不产出 <=1 的 box-grow；
// 5) horizontal-hug-row 生成 flex 规则、不打 flexAuto（打 flexPushRow），switch 面板
//    -panel-<hash> 后缀 domId 可解析；Chromium 正例 0 遮挡 0 溢出，反例四步链耗尽必拦。
// 夹具均为通用合成数据，不引用生产目录或真实项目数据。
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  hugHorizontalCeiling,
  isPushableHorizontalHugFrame,
  invisibleContainerCeiling,
  overlapsYBand,
} from '../src/e-multilang/locale-hug-fit.mjs';
import {
  collectHorizontalHugFlexFrames,
  flexFrameClassName,
  flexFrameRules,
} from '../src/e-multilang/locale-flex-frames.mjs';
import { prepareLocale } from '../src/e-multilang/locale-html.mjs';
import { planAdjustments } from '../src/e-multilang/e-build.mjs';
import { measureLocale } from '../src/e-multilang/e-check.mjs';
import { endFile, PACK_FILES } from '../src/handoff-check.mjs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { skipWithoutPlaywright } from './helpers/env.mjs';

// ── 1) dividerScan 按 y 带重叠过滤 ──────────────────────────────────────

test('issue #361 overlapsYBand：同 y 带重叠为真，分离 y 带为假', () => {
  const title = { box: { y: 2377, h: 53 } };
  assert.equal(overlapsYBand({ box: { y: 2377, h: 40 } }, title), true);
  assert.equal(overlapsYBand({ box: { y: 2545, h: 255 } }, title), false, '下方 115px 的奖品图不得算同 y 带');
  assert.equal(overlapsYBand({ box: { y: 2330, h: 50 } }, title), true);
  assert.equal(overlapsYBand({ box: { y: 2300, h: 10 } }, title), false);
});

test('issue #361 正例：invisibleContainerCeiling 忽略非同 y 带图片分隔线，标题取容器宽 750', () => {
  // 弹窗标题在可见容器 grp/弹窗 内；下方 115px 有满宽奖品图带竖分隔线。
  const title = { id: 'title', type: 'TEXT', parentId: 'grp', box: { x: 0, y: 2377, w: 200, h: 53 },
    layout: { layoutSizingHorizontal: 'FIXED', layoutSizingVertical: 'HUG' }, text: { align: 'CENTER' } };
  const grp = { id: 'grp', type: 'FRAME', role: 'grp', parentId: 'sec', box: { x: 0, y: 2377, w: 750, h: 500 },
    layout: {} };
  const prize = { id: 'prize', type: 'RECTANGLE', parentId: 'grp', box: { x: 0, y: 2545, w: 750, h: 255 },
    style: { fills: [{ type: 'IMAGE' }] }, layout: {} };
  const byId = new Map([title, grp, prize].map((n) => [n.id, n]));
  const scan = (n) => (n.id === 'prize' ? [{ x: 187.89, width: 2, deviation: 150 }] : null);
  const c = invisibleContainerCeiling(title, byId, { dividerScan: scan });
  assert.ok(c);
  assert.equal(c.maxWidth, 750, '标题应可长到整个容器宽，而不是被下方图分隔线裁成 187.89');
});

test('issue #361 正例：hugHorizontalCeiling 忽略非同 y 带图片分隔线，标题取容器宽 750', () => {
  const title = { id: 'title', type: 'TEXT', parentId: 'grp', box: { x: 275, y: 2377, w: 200, h: 53 },
    layout: { layoutSizingHorizontal: 'HUG', layoutSizingVertical: 'HUG', constraints: { horizontal: 'CENTER' } } };
  const grp = { id: 'grp', type: 'FRAME', role: 'grp', parentId: 'sec', box: { x: 0, y: 2377, w: 750, h: 500 },
    layout: {} };
  const prize = { id: 'prize', type: 'RECTANGLE', parentId: 'grp', box: { x: 0, y: 2545, w: 750, h: 255 },
    style: { fills: [{ type: 'IMAGE' }] }, layout: {} };
  const byId = new Map([title, grp, prize].map((n) => [n.id, n]));
  const scan = (n) => (n.id === 'prize' ? [{ x: 375, width: 2, deviation: 150 }] : null);
  const c = hugHorizontalCeiling(title, byId, { dividerScan: scan });
  assert.ok(c);
  assert.equal(c.direction, 'both');
  assert.equal(c.maxWidth, 750, '居中 HUG 标题应取满容器宽 750，而非被下方图分隔线裁小');
});

test('issue #361 反例（严守门禁）：同 y 带背景图中的真实竖分隔线仍严格收紧 ceiling.w', () => {
  const title = { id: 'title', type: 'TEXT', parentId: 'grp', box: { x: 0, y: 2377, w: 200, h: 53 },
    layout: { layoutSizingHorizontal: 'FIXED', layoutSizingVertical: 'HUG' }, text: { align: 'CENTER' } };
  const grp = { id: 'grp', type: 'FRAME', role: 'grp', parentId: 'sec', box: { x: 0, y: 2377, w: 750, h: 500 },
    layout: {} };
  const bg = { id: 'bg', type: 'RECTANGLE', parentId: 'grp', box: { x: 0, y: 2377, w: 750, h: 53 },
    style: { fills: [{ type: 'IMAGE' }] }, layout: {} };
  const byId = new Map([title, grp, bg].map((n) => [n.id, n]));
  const scan = (n) => (n.id === 'bg' ? [{ x: 300, width: 2, deviation: 150 }] : null);
  const c = invisibleContainerCeiling(title, byId, { dividerScan: scan });
  assert.ok(c);
  assert.ok(c.maxWidth < 300, '同 y 带分隔线必须收紧右界');
  assert.equal(c.envelope.right, 300 - 16, '右界止于分隔线减 16 设计 px');
});

// ── 2) MARGIN 不超过实际兄弟间距 ───────────────────────────────────────

function makeGapTree({ edge = 308 } = {}) {
  const text = { id: 't1', type: 'TEXT', parentId: 'row', box: { x: 100, y: 10, w: 200, h: 30 },
    layout: { layoutSizingHorizontal: 'HUG', layoutSizingVertical: 'HUG', constraints: { horizontal: 'LEFT' } } };
  const sib = { id: 's1', type: 'TEXT', parentId: 'row', box: { x: edge, y: 10, w: 80, h: 30 },
    layout: {}, text: { characters: 'x' } };
  const row = { id: 'row', type: 'FRAME', parentId: 'sec', box: { x: 0, y: 0, w: 1000, h: 80 },
    layout: { layoutMode: 'HORIZONTAL', layoutSizingHorizontal: 'FIXED', itemSpacing: 8 } };
  const byId = new Map([text, sib, row].map((n) => [n.id, n]));
  return { text, sib, row, byId };
}

test('issue #361 正例：非 pushable 水平帧 itemSpacing=8 不向内侵入 node.box', () => {
  const { text, byId } = makeGapTree({ edge: 308 }); // gap = 8
  assert.equal(isPushableHorizontalHugFrame(byId.get('row'), byId), false, 'FIXED 帧不是 pushable');
  const c = hugHorizontalCeiling(text, byId);
  assert.ok(c);
  assert.equal(c.direction, 'right');
  assert.ok(c.maxWidth >= text.box.w, 'maxWidth 不得小于 node.box.w（实际 ' + c.maxWidth + '）');
  assert.equal(c.maxWidth, 200, '实际间距 8px 时上限恰为原盒宽');
});

test('issue #361 对照：宽间距兄弟仍严格保留 24px 间隙', () => {
  const { text, byId } = makeGapTree({ edge: 400 }); // gap = 100 >= 24
  const c = hugHorizontalCeiling(text, byId);
  assert.ok(c);
  assert.equal(c.maxWidth, 400 - 24 - 100, '宽间距仍扣 24px 视觉间隙');
});

// ── 3) pushable 水平 HUG 帧判定与整帧算宽 ──────────────────────────────

function makePushableTree({
  secW = 3840, frameX = 1496, frameW = 848, frameY = 100,
  decoW = 115, decoH = 23, spacing = 29, textX = 1640, textW = 560, textH = 70,
  primary = 'CENTER', includeSibling = null,
} = {}) {
  const text = { id: 'copy', type: 'TEXT', role: 'copy', parentId: 'frame', ancestorIds: ['frame', 'grp'],
    box: { x: textX, y: frameY + 15, w: textW, h: textH },
    layout: { layoutSizingHorizontal: 'HUG', layoutSizingVertical: 'HUG' }, text: { align: 'CENTER' } };
  const decoL = { id: 'deco-l', type: 'RECTANGLE', parentId: 'frame', ancestorIds: ['frame', 'grp'],
    box: { x: frameX, y: frameY + 20, w: decoW, h: decoH }, layout: {} };
  const decoR = { id: 'deco-r', type: 'RECTANGLE', parentId: 'frame', ancestorIds: ['frame', 'grp'],
    box: { x: frameX + decoW + spacing + textW + spacing, y: frameY + 20, w: decoW, h: decoH }, layout: {} };
  const frame = { id: 'frame', type: 'FRAME', parentId: includeSibling ? 'outer' : 'grp',
    ancestorIds: includeSibling ? ['outer', 'grp'] : ['grp'],
    box: { x: frameX, y: frameY, w: frameW, h: 80 },
    layout: { layoutMode: 'HORIZONTAL', layoutSizingHorizontal: 'HUG', layoutSizingVertical: 'HUG',
      itemSpacing: spacing, primaryAxisAlignItems: primary } };
  const grp = { id: 'grp', type: 'FRAME', role: 'grp', parentId: 'sec',
    box: { x: 0, y: 0, w: secW, h: 500 }, layout: {} };
  const sec = { id: 'sec', type: 'FRAME', parentId: null, box: { x: 0, y: 0, w: secW, h: 500 },
    layout: { layoutSizingHorizontal: 'FIXED', layoutSizingVertical: 'FIXED' } };
  const nodes = [text, decoL, decoR, frame, grp, sec];
  if (includeSibling) {
    const outer = { id: 'outer', type: 'FRAME', parentId: 'sec', ancestorIds: ['sec'],
      box: { x: 0, y: 0, w: secW, h: 500 },
      layout: { layoutMode: 'HORIZONTAL', layoutSizingHorizontal: 'HUG', layoutSizingVertical: 'HUG' } };
    const sib = { id: 'outer-sib', type: 'RECTANGLE', parentId: 'outer', box: includeSibling,
      style: { fills: [{ type: 'SOLID', color: { r: 1, g: 0, b: 0 } }] }, layout: {} };
    nodes.push(outer, sib);
  }
  return { text, frame, grp, byId: new Map(nodes.map((n) => [n.id, n])) };
}

test('issue #361 正例：isPushableHorizontalHugFrame 判定与 PC 居中装饰标题 maxWidth=3552', () => {
  const { text, frame, byId } = makePushableTree();
  assert.equal(isPushableHorizontalHugFrame(frame, byId), true);
  const c = hugHorizontalCeiling(text, byId);
  assert.ok(c);
  assert.equal(c.direction, 'both');
  assert.equal(c.maxWidth, 3552, '3840 - (115+115 + 29*2) = 3552');
  assert.equal(c.pushableFrameId, 'frame');
});

test('issue #361 正例：移动端居中导航 460 宽、20×20 装饰、spacing=8 → maxWidth=404', () => {
  const { text, frame, byId } = makePushableTree({
    secW: 460, frameX: 52, frameW: 356, frameY: 20,
    decoW: 20, decoH: 20, spacing: 8, textX: 80, textW: 300, textH: 30,
  });
  assert.equal(isPushableHorizontalHugFrame(frame, byId), true);
  const c = hugHorizontalCeiling(text, byId);
  assert.ok(c);
  assert.equal(c.direction, 'both');
  assert.equal(c.maxWidth, 404, '460 - (20+20 + 8*2) = 404');
});

test('issue #361 反例（严守门禁）：2 个 TEXT 兄弟的水平 HUG 帧不是 pushable，文本兄弟仍互挡', () => {
  const { text, frame, byId } = makePushableTree();
  // 把右侧装饰改成 TEXT：两个文本兄弟 → 非 pushable
  const sibling = byId.get('deco-r');
  sibling.type = 'TEXT';
  sibling.text = { characters: 'x' };
  assert.equal(isPushableHorizontalHugFrame(frame, byId), false, '2 个 TEXT 兄弟必须判非 pushable');
  frame.layout.primaryAxisAlignItems = 'MIN';
  const c = hugHorizontalCeiling(text, byId);
  assert.ok(c);
  // 右侧兄弟是可见 TEXT barrier：rightBound = 右侧文本 x - min(24, gap)
  const gap = Math.max(0, sibling.box.x - (text.box.x + text.box.w));
  const expectedRight = sibling.box.x - Math.min(24, gap);
  assert.equal(c.maxWidth, expectedRight - text.box.x, '文本兄弟之间仍严格互挡');
  assert.ok(c.maxWidth < 2000, '不得按 pushable 整帧放行');
});

test('issue #361 反例（严守门禁）：pushable 帧仍受外层可见兄弟与 fixedAncestor 边界约束', () => {
  const siblingBox = { x: 3000, y: 100, w: 100, h: 80 };
  const { text, frame, byId } = makePushableTree({ includeSibling: siblingBox });
  assert.equal(isPushableHorizontalHugFrame(frame, byId), true);
  const c = hugHorizontalCeiling(text, byId);
  assert.ok(c);
  assert.equal(c.direction, 'both');
  const frameCenter = frame.box.x + frame.box.w / 2;
  const rightBound = siblingBox.x - 24;
  const expected = 2 * Math.min(frameCenter, rightBound - frameCenter) - (115 + 115 + 29 * 2);
  assert.equal(c.maxWidth, expected, '外层可见兄弟必须收紧整帧可用宽');
  assert.ok(c.maxWidth < 3552);

  // fixedAncestor 更窄：sec/grp 2x 都缩到 1500 居中时按 1500 收口
  const narrow = makePushableTree({ secW: 1500, frameX: 326, frameW: 848, textX: 470 });
  const cn = hugHorizontalCeiling(narrow.text, narrow.byId);
  assert.ok(cn);
  assert.equal(cn.maxWidth, 1500 - (115 + 115 + 29 * 2), 'fixedAncestor 边界严格约束整帧');
});

test('issue #361 反例（P1-1）：旋转 copy / ABSOLUTE 子节点 / WRAP 帧 / 非法 box 均被 isPushableHorizontalHugFrame 拒绝', () => {
  {
    const { frame, byId } = makePushableTree();
    byId.get('copy').rotation = 0.5;
    assert.equal(isPushableHorizontalHugFrame(frame, byId), false, '旋转 copy 必须拒绝');
  }
  {
    const { frame, byId } = makePushableTree();
    byId.get('deco-l').layout = { layoutPositioning: 'ABSOLUTE' };
    assert.equal(isPushableHorizontalHugFrame(frame, byId), false, 'ABSOLUTE 直接子节点必须拒绝');
  }
  {
    const { frame, byId } = makePushableTree();
    frame.layout.layoutWrap = 'WRAP';
    assert.equal(isPushableHorizontalHugFrame(frame, byId), false, 'layoutWrap=WRAP 必须拒绝');
  }
  {
    const { frame, byId } = makePushableTree();
    byId.get('copy').box = { x: 1640, y: 115, w: 0, h: 70 };
    assert.equal(isPushableHorizontalHugFrame(frame, byId), false, 'copy.box.w=0 必须拒绝');
  }
  {
    const { frame, byId } = makePushableTree();
    delete frame.box;
    assert.equal(isPushableHorizontalHugFrame(frame, byId), false, 'frame.box 缺失必须拒绝');
  }
});

// ── 4) mergedCeiling / planAdjustments 不缩盒 ─────────────────────────

test('issue #361 正例：planAdjustments 无扩大空间跳过 step 0，不输出 <=1 的 box-grow 缩放比', () => {
  const noRoom = {
    id: 'copy-no-room', end: 'pc', screen: 's1', parent: 'p1', role: 'copy',
    box: { w: 100, h: 30 }, ceiling: { w: 100, h: 30 }, flexPushRow: false,
    fontLoaded: true, overflow: true, overflowW: true, overflowH: false,
    fontPx: 16, designFontPx: 16, fontSource: 16, unit: 1,
  };
  const locale = { lang: 'en', tag: 'en', rows: [noRoom], rules: new Set(), lists: { adjustments: [] } };
  const observations = [{ end: 'pc', width: 1280, height: 720, state: 's1', rows: [noRoom] }];
  const broken = planAdjustments(locale, observations, 0);
  assert.ok(broken.some((row) => row.id === 'copy-no-room'));
  const rules = [...locale.rules];
  assert.equal(rules.some((rule) => rule.includes('width:calc(var(--width)')), false, '无扩大空间不得写 box-grow');
  assert.ok(rules.some((rule) => rule.includes('white-space:pre-wrap')), '应直接进入后续 semantic-wrap');
  assert.equal(locale.lists.adjustments.some((item) => item.kind === 'box-grow'), false);
  const growRule = rules.find((rule) => rule.includes('#copy-no-room'));
  if (growRule) assert.equal(/var\(--width\) \* (?:0\.|1\.0+\))/.test(growRule), false, '不得产出 <=1 的缩放比');
});

test('issue #361 正例：flexPushRow 行不参与 box-grow step 0', () => {
  const row = {
    id: 'copy-push', end: 'mobile', screen: 's1', parent: 'frame', role: 'copy',
    box: { w: 200, h: 40 }, ceiling: { w: 404 }, flexPushRow: true,
    hug: { direction: 'both', maxWidth: 404 },
    fontLoaded: true, overflow: true, overflowW: true, overflowH: false,
    fontPx: 16, designFontPx: 16, fontSource: 16, unit: 1,
  };
  const locale = { lang: 'en', tag: 'en', rows: [row], rules: new Set(), lists: { adjustments: [] } };
  const observations = [{ end: 'mobile', width: 375, height: 667, state: 's1', rows: [row] }];
  planAdjustments(locale, observations, 0);
  assert.ok([...locale.rules].some((rule) => rule.includes('white-space:pre-wrap')), '应跳过 box-grow 进入 wrap');
  assert.equal(locale.lists.adjustments.some((item) => item.kind === 'box-grow'), false);
});

// ── 5) prepareLocale 集成：mergedCeiling 不缩盒 + flexPushRow + maxCopyWidth ──

function makePrepareFixture() {
  const baseBytes = readFileSync(new URL('./fixtures/fonts/instance-probe.ttf', import.meta.url));
  const targetBytes = readFileSync(new URL('./fixtures/fonts/instance-probe-fallback.ttf', import.meta.url));
  const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
  const baseSha = sha(baseBytes);
  const targetSha = sha(targetBytes);
  const resource = (path, digest) => ({
    path, sha256: digest, format: 'ttf', source: 'test', license: 'OFL',
    licenseReview: { status: 'confirmed', evidence: 'fixture' }, weights: [400],
    axes: { wght: { min: 100, max: 900 } },
  });
  const text = {
    characters: 'A', fontFamily: 'Instance Probe', fontWeight: 400, fontStyle: 'Wide',
    fontPostScriptName: 'InstanceProbe-Wide', fontSize: 100, lineHeight: 120, autoResize: 'WIDTH_AND_HEIGHT',
  };
  const makeText = (id, extra) => ({
    id, name: id, type: 'TEXT', role: 'copy', status: 'determined', scope: 'page',
    parentId: 'frame-pc', ancestorIds: ['frame-pc', 'grp-pc'],
    box: { x: 0, y: 0, w: 560, h: 70 },
    parentBox: { x: 0, y: 0, w: 560, h: 70 }, pageBox: { x: 0, y: 0, w: 3840, h: 500 },
    renderBox: { x: 0, y: 0, w: 50, h: 70 }, rotation: 0,
    layout: { layoutSizingHorizontal: 'HUG', layoutSizingVertical: 'HUG' },
    text: { ...text }, ...extra,
  });
  const sec = {
    id: 'sec', name: 'sec', type: 'FRAME', scope: 'page', parentId: null,
    box: { x: 0, y: 0, w: 3840, h: 1000 },
    layout: { layoutSizingHorizontal: 'FIXED', layoutSizingVertical: 'FIXED' },
  };
  const grp = {
    id: 'grp-pc', name: 'grp/标题', type: 'FRAME', role: 'grp', scope: 'page',
    parentId: 'sec', ancestorIds: ['sec'], box: { x: 0, y: 0, w: 3840, h: 500 }, layout: {},
  };
  const decoL = { id: 'deco-l', name: 'deco-l', type: 'RECTANGLE', scope: 'page',
    parentId: 'frame-pc', ancestorIds: ['frame-pc', 'grp-pc'], box: { x: 1496, y: 120, w: 115, h: 23 }, layout: {} };
  const decoR = { id: 'deco-r', name: 'deco-r', type: 'RECTANGLE', scope: 'page',
    parentId: 'frame-pc', ancestorIds: ['frame-pc', 'grp-pc'], box: { x: 2229, y: 120, w: 115, h: 23 }, layout: {} };
  const frame = {
    id: 'frame-pc', name: 'title-row', type: 'FRAME', scope: 'page',
    parentId: 'grp-pc', ancestorIds: ['grp-pc'], box: { x: 1496, y: 100, w: 848, h: 80 },
    layout: { layoutMode: 'HORIZONTAL', layoutSizingHorizontal: 'HUG', layoutSizingVertical: 'HUG',
      itemSpacing: 29, primaryAxisAlignItems: 'CENTER' },
  };
  const titleCopy = makeText('title-copy', {
    parentId: 'frame-pc', ancestorIds: ['frame-pc', 'grp-pc'], box: { x: 1640, y: 115, w: 560, h: 70 },
  });
  // 紧贴兄弟（gap=8）：hug 上限 == box.w，mergedCeiling 不得保留 out.w
  const tightParent = {
    id: 'tight-parent', name: 'tight', type: 'FRAME', scope: 'page',
    parentId: 'sec', ancestorIds: ['sec'], box: { x: 0, y: 700, w: 3840, h: 100 },
    layout: { layoutMode: 'HORIZONTAL', layoutSizingHorizontal: 'FIXED', layoutSizingVertical: 'FIXED', itemSpacing: 8 },
  };
  const tightCopy = makeText('tight-copy', {
    parentId: 'tight-parent', ancestorIds: ['tight-parent', 'sec'],
    box: { x: 100, y: 710, w: 200, h: 30 },
  });
  const tightSib = {
    id: 'tight-sib', name: 'tight-sib', type: 'TEXT', status: 'determined', scope: 'page',
    parentId: 'tight-parent', ancestorIds: ['tight-parent', 'sec'],
    box: { x: 308, y: 710, w: 100, h: 30 }, layout: {}, text: { characters: 'x' },
  };
  // 紧贴容器的 pushable 行：maxWidth == box.w，mergedCeiling 删 out.w 后 maxCopyWidth 回退 box.w
  const tightGrp = { id: 'tight-grp', name: 'tight-grp', type: 'FRAME', role: 'grp', scope: 'page',
    parentId: 'sec', ancestorIds: ['sec'], box: { x: 0, y: 800, w: 460, h: 120 }, layout: {} };
  const tightDecoL = { id: 'tight-push-deco-l', name: 'tight-push-deco-l', type: 'RECTANGLE', scope: 'page',
    parentId: 'tight-frame', ancestorIds: ['tight-frame', 'tight-grp'], box: { x: 0, y: 820, w: 20, h: 20 }, layout: {} };
  const tightDecoR = { id: 'tight-push-deco-r', name: 'tight-push-deco-r', type: 'RECTANGLE', scope: 'page',
    parentId: 'tight-frame', ancestorIds: ['tight-frame', 'tight-grp'], box: { x: 440, y: 820, w: 20, h: 20 }, layout: {} };
  const tightFrame = { id: 'tight-frame', name: 'tight-frame', type: 'FRAME', scope: 'page',
    parentId: 'tight-grp', ancestorIds: ['tight-grp'], box: { x: 0, y: 820, w: 460, h: 80 },
    layout: { layoutMode: 'HORIZONTAL', layoutSizingHorizontal: 'HUG', layoutSizingVertical: 'HUG',
      itemSpacing: 8, primaryAxisAlignItems: 'CENTER' } };
  const tightPushCopy = makeText('tight-push-copy', {
    parentId: 'tight-frame', ancestorIds: ['tight-frame', 'tight-grp'], box: { x: 28, y: 835, w: 404, h: 40 },
    parentBox: { x: 28, y: 835, w: 404, h: 40 }, pageBox: { x: 28, y: 835, w: 404, h: 40 },
  });
  const nodes = [sec, grp, decoL, decoR, frame, titleCopy, tightParent, tightCopy, tightSib,
    tightGrp, tightDecoL, tightDecoR, tightFrame, tightPushCopy];
  const traces = [
    { end: 'pc', nodeId: 'title-copy', domId: 'copy-title', role: 'copy', module: 'sec', text: 'A' },
    { end: 'pc', nodeId: 'tight-copy', domId: 'copy-tight', role: 'copy', module: 'sec', text: 'A' },
    { end: 'pc', nodeId: 'deco-l', domId: 'img-deco-l', role: 'img', module: 'sec' },
    { end: 'pc', nodeId: 'deco-r', domId: 'img-deco-r', role: 'img', module: 'sec' },
    { end: 'pc', nodeId: 'tight-push-copy', domId: 'copy-tight-push', role: 'copy', module: 'sec', text: 'A' },
    { end: 'pc', nodeId: 'tight-push-deco-l', domId: 'img-tight-l', role: 'img', module: 'sec' },
    { end: 'pc', nodeId: 'tight-push-deco-r', domId: 'img-tight-r', role: 'img', module: 'sec' },
  ];
  const inventory = { nodes, relations: [], attachments: {} };
  const fonts = {
    faces: [{
      key: 'Instance Probe/400',
      locations: traces.filter((t) => t.text).map((trace) => ({ end: trace.end, nodeId: trace.nodeId })),
      langs: { cn: { resource: 'base', digest: baseSha }, en: { resource: 'target', digest: targetSha } },
    }],
    resources: {
      base: resource('resources/fonts/base.ttf', baseSha),
      target: resource('resources/fonts/target.ttf', targetSha),
    },
  };
  const textTraces = traces.filter((t) => t.text);
  const b3 = {
    payloads: new Map([
      [PACK_FILES.fonts, JSON.stringify(fonts)],
      [PACK_FILES.translations, JSON.stringify({
        matched: textTraces.map((trace) => ({ end: trace.end, nodeId: trace.nodeId, characters: 'A', byLang: { en: 'A' } })),
        pending: [],
      })],
      [PACK_FILES.assets, JSON.stringify({ assets: [], retained: [] })],
      [endFile('pc'), JSON.stringify({ inventory })],
      ['resources/fonts/base.ttf', baseBytes],
      ['resources/fonts/target.ttf', targetBytes],
    ]),
  };
  const meta = { ends: ['pc'], baseLanguage: 'cn', nodes: traces };
  return prepareLocale({
    b3, meta, lang: 'en', runtimeSource: "const m={en:['A','A']};", originalCss: '', scopeLanguages: ['cn', 'en'],
  });
}

test('issue #361 正例：mergedCeiling 无扩大余量删 out.w，horizontal-hug-row 标 flexPushRow 并写 maxCopyWidth', () => {
  const locale = makePrepareFixture();
  const byDom = new Map(locale.rows.map((row) => [row.id, row]));
  const titleRow = byDom.get('copy-title');
  const tightRow = byDom.get('copy-tight');
  assert.ok(titleRow && tightRow);
  assert.equal(titleRow.ceiling?.w, 3552, '居中装饰标题 merged ceiling.w 应为整帧可用宽 3552');
  assert.equal(titleRow.flexPushRow, true, 'horizontal-hug-row 内文案必须标 flexPushRow');
  assert.equal(titleRow.flexAuto, undefined, '绝不能给 horizontal-hug-row 打 flexAuto');
  assert.equal(tightRow.ceiling?.w, undefined, '无扩大余量时 mergedCeiling 必须删除 out.w 回退原设计盒宽');
  const tightPushRow = byDom.get('copy-tight-push');
  assert.ok(tightPushRow);
  assert.equal(tightPushRow.ceiling?.w, undefined, 'pushable 紧贴行无扩大余量也删 out.w');
  const frame = locale.flexFrames?.find((item) => item.kind === 'horizontal-hug-row' && item.frameId === 'frame-pc');
  assert.ok(frame, '应收集到 horizontal-hug-row 帧');
  assert.equal(frame.maxCopyWidth, 3552, 'maxCopyWidth 来自 copy row.ceiling.w');
  assert.deepEqual(frame.childDomIds, ['img-deco-l', 'copy-title', 'img-deco-r'], '子节点按 box.x 升序');
  const tightPushFrame = locale.flexFrames?.find((item) => item.kind === 'horizontal-hug-row' && item.frameId === 'tight-frame');
  assert.ok(tightPushFrame, '应收集到紧贴 pushable 帧');
  assert.equal(tightPushFrame.maxCopyWidth, 404, 'ceiling.w 缺失时 maxCopyWidth 回退 row.box.w');
  assert.equal(tightPushRow.flexPushRow, true);
  assert.equal(tightPushRow.flexAuto, undefined);
});

test('issue #361 正例：collectHorizontalHugFlexFrames 解析 switch 面板 -panel-<hash> domId，缺 domId/hidden 跳过', () => {
  const { text, frame, byId } = makePushableTree();
  const panelHash = '0123456789abcdef';
  const metaNodes = [
    { end: 'pc', nodeId: 'deco-l', domId: 'img-deco-l-panel-' + panelHash },
    { end: 'pc', nodeId: 'copy', domId: 'copy-title-panel-' + panelHash },
    { end: 'pc', nodeId: 'deco-r', domId: 'img-deco-r-panel-' + panelHash },
  ];
  const frames = collectHorizontalHugFlexFrames({ end: 'pc', byId, metaNodes });
  assert.equal(frames.length, 1);
  assert.equal(frames[0].kind, 'horizontal-hug-row');
  assert.equal(frames[0].direction, 'both');
  assert.deepEqual(frames[0].childDomIds, [
    'img-deco-l-panel-' + panelHash,
    'copy-title-panel-' + panelHash,
    'img-deco-r-panel-' + panelHash,
  ]);
  // hidden 子节点跳过整帧
  assert.equal(collectHorizontalHugFlexFrames({
    end: 'pc', byId, metaNodes, hiddenNodeKeys: new Set(['pc:deco-l']),
  }).length, 0);
  // 缺 domId 跳过整帧
  assert.equal(collectHorizontalHugFlexFrames({
    end: 'pc', byId, metaNodes: metaNodes.slice(0, 2),
  }).length, 0);
  // excludeFrameIds 跳过
  assert.equal(collectHorizontalHugFlexFrames({
    end: 'pc', byId, metaNodes, excludeFrameIds: new Set(['frame']),
  }).length, 0);

  // flexFrameRules：干净 class 清洗（冒号/分号）+ 行规则 + 不预写 pre-wrap
  assert.equal(flexFrameClassName('I123:1;frame'), 'flex-frame-I123_1_frame');
  const [record] = frames;
  const rules = flexFrameRules('en', { ...record, maxCopyWidth: 3552 });
  const cls = flexFrameClassName('frame', 'pc');
  assert.equal(record.className, cls);
  const wrapper = rules.find((rule) => rule.includes('.flex-frame.' + cls));
  assert.ok(wrapper, 'wrapper 规则存在');
  assert.ok(wrapper.includes('display:flex'));
  assert.ok(wrapper.includes('flex-direction:row'));
  assert.ok(wrapper.includes('align-items:flex-start'), '未指定 counterAxis 时默认 flex-start');
  const centeredRules = flexFrameRules('en', { ...record, counterAxisAlignItems: 'CENTER', maxCopyWidth: 3552 });
  assert.ok(centeredRules.some((rule) => rule.includes('.flex-frame.' + cls)
    && rule.includes('align-items:center')), 'counterAxisAlignItems=CENTER → align-items:center');
  assert.ok(wrapper.includes('gap:0.145rem'), 'spacing 29/200');
  assert.ok(wrapper.includes('width:max-content'));
  assert.ok(wrapper.includes('max-width:100%'));
  assert.ok(wrapper.includes('justify-self:center'), '居中且与容器中心偏差 <=2px');
  const textRule = rules.find((rule) => rule.includes('#copy-title-panel-' + panelHash));
  assert.ok(textRule);
  assert.ok(textRule.includes('flex:0 1 auto'));
  assert.ok(textRule.includes('min-width:var(--width)'));
  assert.ok(textRule.includes('width:max-content'));
  assert.ok(textRule.includes('min-height:var(--height)'), '文本子节点保留设计最小高');
  assert.ok(textRule.includes('height:auto'), 'semantic-wrap 折行时高度自然增长');
  assert.ok(textRule.includes('max-width:17.76rem'), 'maxCopyWidth 3552/200');
  assert.equal(textRule.includes('white-space:pre-wrap'), false, '严禁在行规则预写 pre-wrap');
  const decoRule = rules.find((rule) => rule.includes('#img-deco-l-panel-' + panelHash));
  assert.ok(decoRule.includes('flex:0 0 auto'));
});

test('issue #361 正例（P1-2）：switch 面板无 role COMPONENT 变体根优先于外层 COMPONENT_SET 成为 grpBox', () => {
  const { text, frame, byId } = makePushableTree();
  const compSet = { id: 'comp-set', type: 'COMPONENT_SET', role: 'switch', parentId: null,
    box: { x: 0, y: 0, w: 3840, h: 1000 }, layout: {} };
  const variantRoot = { id: 'variant-root', type: 'COMPONENT', parentId: 'comp-set', ancestorIds: ['comp-set'],
    box: { x: 10, y: 20, w: 500, h: 100 }, layout: {} };
  byId.set('comp-set', compSet);
  byId.set('variant-root', variantRoot);
  frame.parentId = 'variant-root';
  frame.ancestorIds = ['comp-set', 'variant-root'];
  const metaNodes = [
    { end: 'pc', nodeId: 'deco-l', domId: 'img-deco-l' },
    { end: 'pc', nodeId: 'copy', domId: 'copy-title' },
    { end: 'pc', nodeId: 'deco-r', domId: 'img-deco-r' },
  ];
  const frames = collectHorizontalHugFlexFrames({ end: 'pc', byId, metaNodes });
  assert.equal(frames.length, 1);
  assert.deepEqual(frames[0].grpBox, variantRoot.box, 'grpBox 必须取无 role 的 COMPONENT 变体根');
  const missingVariantBox = collectHorizontalHugFlexFrames({ end: 'pc', byId, metaNodes });
  assert.deepEqual(missingVariantBox[0].grpBox, variantRoot.box);
});

test('issue #361 正例（P2-3）：plain+suffixed trace 优先 suffixed，pc/mobile 同 frameId class 隔离，I...;... 帧保留', () => {
  const { text, frame, byId } = makePushableTree();
  const hash = '0123456789abcdef';
  const metaNodes = [
    { end: 'pc', nodeId: 'deco-l', domId: 'img-deco-l' },
    { end: 'pc', nodeId: 'deco-l', domId: 'img-deco-l-copy-' + hash },
    { end: 'pc', nodeId: 'copy', domId: 'copy-title' },
    { end: 'pc', nodeId: 'copy', domId: 'copy-title-copy-' + hash },
    { end: 'pc', nodeId: 'deco-r', domId: 'img-deco-r' },
    { end: 'pc', nodeId: 'deco-r', domId: 'img-deco-r-copy-' + hash },
  ];
  const pcFrames = collectHorizontalHugFlexFrames({ end: 'pc', byId, metaNodes });
  assert.equal(pcFrames.length, 1);
  assert.deepEqual(pcFrames[0].childDomIds, [
    'img-deco-l-copy-' + hash,
    'copy-title-copy-' + hash,
    'img-deco-r-copy-' + hash,
  ], '同 nodeId 的 plain 与 suffixed trace 并存时优先 suffixed');
  const mobileFrames = collectHorizontalHugFlexFrames({ end: 'mobile', byId, metaNodes: metaNodes.map((t) => ({ ...t, end: 'mobile' })) });
  assert.equal(mobileFrames.length, 1);
  assert.notEqual(pcFrames[0].className, mobileFrames[0].className, 'pc/mobile 同 frameId 必须生成独立 class');
  assert.equal(flexFrameClassName('frame', 'pc'), 'flex-frame-pc-frame');
  assert.equal(flexFrameClassName('frame', 'mobile'), 'flex-frame-mobile-frame');
  const pcRule = flexFrameRules('en', { ...pcFrames[0], maxCopyWidth: 3552 })
    .find((rule) => rule.includes('.flex-frame-pc-frame{'));
  const mobileRule = flexFrameRules('en', { ...mobileFrames[0], maxCopyWidth: 404 })
    .find((rule) => rule.includes('.flex-frame-mobile-frame{'));
  assert.ok(pcRule && mobileRule, '两端 wrapper 规则 class 不同，互不覆盖');

  // 实例内 I...;... 帧必须保留支持
  const inst = makePushableTree();
  const oldId = 'frame';
  const newId = 'I123:1;frame';
  for (const [key, value] of [...inst.byId]) {
    if (value.id === oldId) {
      inst.byId.delete(key);
      value.id = newId;
      inst.byId.set(newId, value);
    }
    if (value.parentId === oldId) value.parentId = newId;
    if (Array.isArray(value.ancestorIds)) value.ancestorIds = value.ancestorIds.map((id) => (id === oldId ? newId : id));
  }
  const instFrames = collectHorizontalHugFlexFrames({
    end: 'pc', byId: inst.byId,
    metaNodes: metaNodes.filter((t) => t.end === 'pc').map((t) => ({ ...t,
      nodeId: t.nodeId === 'copy' ? 'copy' : t.nodeId })),
  });
  assert.equal(instFrames.length, 1, '实例内 I...;... 帧不得被排除');
  assert.equal(instFrames[0].frameId, newId);
  assert.equal(instFrames[0].className, 'flex-frame-pc-I123_1_frame');
});

test('issue #361 正例（P1-2）：frame 自身或祖先在 hiddenNodeKeys 中时整帧跳过', () => {
  const { text, frame, byId } = makePushableTree();
  const metaNodes = [
    { end: 'pc', nodeId: 'deco-l', domId: 'img-deco-l' },
    { end: 'pc', nodeId: 'copy', domId: 'copy-title' },
    { end: 'pc', nodeId: 'deco-r', domId: 'img-deco-r' },
  ];
  assert.equal(collectHorizontalHugFlexFrames({
    end: 'pc', byId, metaNodes, hiddenNodeKeys: new Set(['pc:frame']),
  }).length, 0, 'frame 自身隐藏必须跳过');
  assert.equal(collectHorizontalHugFlexFrames({
    end: 'pc', byId, metaNodes, hiddenNodeKeys: new Set(['pc:grp']),
  }).length, 0, '祖先隐藏必须跳过');
});

// ── 6) 隔离 Chromium 正反例 ───────────────────────────────────────────

function buildHugRowFixture({
  end, containerX, containerW, decoW, decoH, spacing, textBoxW, textBoxH,
  fontSizePx, text, pageDesignW,
}) {
  const frameW = decoW + spacing + textBoxW + spacing + decoW;
  const frameX = containerX + (containerW - frameW) / 2;
  const frameY = 100;
  const frameCenter = frameX + frameW / 2;
  const decoL = { id: 'deco-l', type: 'RECTANGLE', parentId: 'frame', ancestorIds: ['frame', 'grp'],
    box: { x: frameX, y: frameY + 20, w: decoW, h: decoH }, layout: {}, name: 'img/装饰左' };
  const decoR = { id: 'deco-r', type: 'RECTANGLE', parentId: 'frame', ancestorIds: ['frame', 'grp'],
    box: { x: frameX + decoW + spacing + textBoxW + spacing, y: frameY + 20, w: decoW, h: decoH },
    layout: {}, name: 'img/装饰右' };
  const copy = { id: 'copy', type: 'TEXT', role: 'copy', parentId: 'frame', ancestorIds: ['frame', 'grp'],
    box: { x: frameX + decoW + spacing, y: frameY + 10, w: textBoxW, h: textBoxH },
    layout: { layoutSizingHorizontal: 'HUG', layoutSizingVertical: 'HUG' }, text: { align: 'CENTER' } };
  const frame = { id: 'frame', type: 'FRAME', name: end === 'pc' ? 'grp/标题-行' : 'btn/移动端导航-行',
    parentId: 'grp', ancestorIds: ['grp'],
    box: { x: frameX, y: frameY, w: frameW, h: Math.max(decoH + 20, textBoxH + 20) },
    layout: { layoutMode: 'HORIZONTAL', layoutSizingHorizontal: 'HUG', layoutSizingVertical: 'HUG',
      itemSpacing: spacing, primaryAxisAlignItems: 'CENTER', counterAxisAlignItems: 'CENTER' } };
  const grp = { id: 'grp', type: 'FRAME', role: 'grp', name: end === 'pc' ? 'grp/标题' : 'btn/移动端导航',
    parentId: 'sec', box: { x: containerX, y: 50, w: containerW, h: 300 }, layout: {} };
  const byId = new Map([decoL, decoR, copy, frame, grp].map((n) => [n.id, n]));
  const metaNodes = [
    { end, nodeId: 'deco-l', domId: 'img-deco-l' },
    { end, nodeId: 'copy', domId: 'copy-title' },
    { end, nodeId: 'deco-r', domId: 'img-deco-r' },
  ];
  const [frameRecord] = collectHorizontalHugFlexFrames({ end, byId, metaNodes });
  assert.ok(frameRecord, '应命中 horizontal-hug-row');
  assert.equal(frameRecord.direction, 'both');
  assert.equal(frameRecord.grpBox, grp.box);
  const hug = hugHorizontalCeiling(copy, byId);
  assert.ok(hug);
  assert.equal(hug.maxWidth, containerW - (decoW * 2 + spacing * 2), '整帧可用宽减去装饰与间隙占位');
  frameRecord.maxCopyWidth = hug.maxWidth;
  const rules = flexFrameRules('en', frameRecord);
  const rootPx = Math.round(pageDesignW / 200 * 1000) / 1000;
  // CSS 设计换算：1rem = 200 设计 px（--width 等用 calc(N / 200 * 1rem)）
  const remDesign = (px) => `calc(${px} / 200 * 1rem)`;
  const css = [
    '[hidden]{display:none!important}',
    `html{font-size:calc(100vw / ${pageDesignW / 200})}`,
    'html,body{margin:0;font-family:sans-serif}',
    '.screen{position:relative;display:grid;width:100vw;height:100vh;overflow:hidden}',
    `.grp{display:grid;position:relative;margin-left:${remDesign(containerX)};margin-top:${remDesign(50)};`
      + `width:${remDesign(containerW)};height:${remDesign(300)}}`,
    `#img-deco-l{background:#000;width:${remDesign(decoW)};height:${remDesign(decoH)}}`,
    `#img-deco-r{background:#000;width:${remDesign(decoW)};height:${remDesign(decoH)}}`,
    `#copy-title{margin:0;--width:${remDesign(textBoxW)};--font-size:${fontSizePx / 100}rem;`
      + `font-size:${remDesign(fontSizePx)};`
      + `line-height:1.1;color:#000;white-space:pre-wrap;overflow-wrap:normal;text-align:center}`,
    ...rules,
  ].join('\n');
  const wrapperClass = 'flex-frame ' + frameRecord.className;
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<link rel="icon" href="data:,">
<style>${css}</style>
</head>
<body>
<div data-device="${end}">
<section class="screen is-current" data-screen="s1" id="s1">
  <div class="grp">
    <div class="${wrapperClass}" data-flex-frame="${end}-frame">
      <div id="img-deco-l" class="module img-deco-l"></div>
      <p id="copy-title" class="module copy">${text}</p>
      <div id="img-deco-r" class="module img-deco-r"></div>
    </div>
  </div>
</section>
</div>
<script>window.OnePageConfig = { actions:{}, bindings:{}, social:{} };</script>
</body>
</html>`;
  const root = mkdtempSync(join(tmpdir(), 'issue361-'));
  writeFileSync(join(root, 'en.html'), html);
  const locale = {
    lang: 'en', tag: 'en',
    rows: [{
      end, id: 'copy-title', screen: 's1', parent: 'frame', role: 'copy',
      box: { w: textBoxW, h: textBoxH },
      ceiling: { w: hug.maxWidth }, hug: { direction: hug.direction, maxWidth: hug.maxWidth },
      flexPushRow: true, untranslated: true,
    }],
    rules: new Set(), lists: { adjustments: [] },
  };
  const meta = { ends: [end] };
  return { root, locale, meta, frameRecord, rootPx, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

const measuredRows = (measured) => measured.map((record) => ({
  record, row: record.rows.find((item) => item.id === 'copy-title'),
})).filter(({ row }) => row);

test('issue #361 Chromium 正例：PC grp/标题 + 移动端 btn/移动端导航 长英文单行推开左右装饰居中，0 遮挡 0 溢出',
  { skip: skipWithoutPlaywright() }, async () => {
    const fixtures = [
      buildHugRowFixture({
        end: 'pc', containerX: 0, containerW: 3840, decoW: 115, decoH: 23, spacing: 29,
        textBoxW: 560, textBoxH: 80, fontSizePx: 64, text: 'HYPERLIGHT CHRONICLES', pageDesignW: 3840,
      }),
      buildHugRowFixture({
        end: 'mobile', containerX: 145, containerW: 460, decoW: 20, decoH: 20, spacing: 8,
        textBoxW: 300, textBoxH: 44, fontSizePx: 30, text: 'NIGHTFALL ODYSSEY', pageDesignW: 750,
      }),
    ];
    try {
      const { browser } = await launchChromium();
      try {
        for (const fixture of fixtures) {
          assert.equal(fixture.frameRecord.kind, 'horizontal-hug-row');
          const measured = await measureLocale(browser, fixture.root, fixture.locale, fixture.meta);
          const rows = measuredRows(measured);
          assert.ok(rows.length > 0, '应测到目标标题');
          for (const { record, row } of rows) {
            assert.equal(row.occluded, false,
              `${fixture.locale.rows[0].end} ${record.width}x${record.height} 不得被装饰遮挡`);
            assert.equal(row.overflowW, false,
              `${fixture.locale.rows[0].end} ${record.width}x${record.height} 宽度不得溢出：`
              + JSON.stringify({ inkWidth: row.inkWidth, overflowW: row.overflowW }));
            assert.equal(row.overflowH, false,
              `${fixture.locale.rows[0].end} ${record.width}x${record.height} 高度不得溢出：`
              + JSON.stringify({ inkHeight: row.inkHeight, overflowH: row.overflowH }));
          }
        }
      } finally {
        await browser.close();
      }
    } finally {
      for (const fixture of fixtures) fixture.cleanup();
    }
  });

test('issue #361 Chromium 反例（严守门禁）：horizontal-hug-row 塞超长英文，四步链严格触发并抛错拦停',
  { skip: skipWithoutPlaywright() }, async () => {
    const longText = 'SUPERCALIFRAGILISTICEXPIALIDOCIOUS'.repeat(4);
    const fixture = buildHugRowFixture({
      end: 'mobile', containerX: 145, containerW: 460, decoW: 20, decoH: 20, spacing: 8,
      textBoxW: 300, textBoxH: 44, fontSizePx: 30, text: longText, pageDesignW: 750,
    });
    try {
      const { browser } = await launchChromium();
      try {
        const measured = await measureLocale(browser, fixture.root, fixture.locale, fixture.meta);
        const rows = measuredRows(measured);
        assert.ok(rows.length > 0, '应测到超长标题');
        assert.ok(rows.some(({ row }) => row.overflowW || row.overflowH), '超长文案必须真实溢出');
        let thrown = null;
        for (let round = 0; round < 6 && !thrown; round += 1) {
          try {
            planAdjustments(fixture.locale, measured, round);
          } catch (error) {
            thrown = error;
            break;
          }
        }
        assert.ok(thrown, '四步链耗尽仍溢出必须抛错，绝不放行');
        assert.match(thrown.message, /排版适配链四步用尽仍溢出/);
        const rules = [...fixture.locale.rules];
        assert.equal(fixture.locale.lists.adjustments.some((item) => item.kind === 'box-grow'), false,
          'flexPushRow 行不得走 box-grow');
        assert.ok(rules.some((rule) => rule.includes('white-space:pre-wrap')), '应走过 semantic-wrap');
        assert.ok(rules.some((rule) => rule.includes('letter-spacing')), '应走过 letter-spacing');
        assert.ok(rules.some((rule) => rule.includes('font-size:calc(var(--font-size)')), '应走过 font-scale');
      } finally {
        await browser.close();
      }
    } finally {
      fixture.cleanup();
    }
  });
