import assert from 'node:assert/strict';
import { combineSkip, ensureTmpDir, skipWithoutLocalFixtures, skipWithoutPlaywright } from './helpers/env.mjs';
import test from 'node:test';
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { allNodesOf } from '../../figma-naming/tool/src/inventory.mjs';
import { checkHandoff, endFile } from '../src/handoff-check.mjs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { bitmapToDesign, bottomAnchorCandidate, bottomAnchorHits, foregroundAnchor, heroKvCover, mobileFontSize, pieceArtOffset, pieceGridStable, sameAnchor, sideFix, splitTransparentIslands, stageMetrics } from '../src/foreground-layout.mjs';
const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
import { adaptiveExpected, designFixUnit, judgeAdaptive, judgeAdaptiveViewport, positionConsistent, readAdaptiveInPage, readFlips } from '../src/c-check/browser-audit.mjs';
import { compactContract, validateDraft, valueAt } from '../src/debug-data.mjs';
import vm from 'node:vm';
import { foregroundWarnings } from '../../figma-naming/tool/src/foreground-diagnostic.mjs';

test('前景贴边保留设计间距，标准视口与舞台坐标重合', () => {
  const stage = { w: 3840, h: 2160 };
  const left = foregroundAnchor({ x: 8, y: 40, w: 200, h: 80 }, stage, 0);
  assert.equal(left.hAnchor, 'left');
  assert.match(left.css, /left:0\.04rem/);
  const centered = foregroundAnchor({ x: 1200, y: 400, w: 300, h: 80 }, stage, 0);
  assert.equal(centered.hAnchor, 'stage');
});

test('半透明阴影只沿完全透明缝拆开', () => {
  const width = 8;
  const height = 4;
  const data = new Uint8ClampedArray(width * height * 4);
  const paint = (x, y, alpha) => { data[(y * width + x) * 4 + 3] = alpha; };
  paint(0, 1, 20);
  paint(1, 1, 255);
  for (let x = 2; x <= 5; x += 1) paint(x, 1, 20);
  paint(6, 1, 255);
  paint(7, 1, 30);
  assert.equal(splitTransparentIslands({ width, height, data }, { scaleX: 1, scaleY: 1, stageW: width, stageH: height }).length, 0);
  const wide = 80;
  const tall = 40;
  const pixels = new Uint8ClampedArray(wide * tall * 4);
  const mark = (x, y) => { pixels[(y * wide + x) * 4 + 3] = 255; };
  for (let y = 0; y < 8; y += 1) for (let x = 0; x < 12; x += 1) mark(x, y);
  for (let y = 30; y < 40; y += 1) for (let x = 60; x < 80; x += 1) mark(x, y);
  const pieces = splitTransparentIslands({ width: wide, height: tall, data: pixels }, { scaleX: 1, scaleY: 1, stageW: wide, stageH: tall });
  assert.equal(pieces.length, 2);
  const anchors = pieces.map((piece) => foregroundAnchor({ x: piece.x, y: piece.y, w: piece.w, h: piece.h }, { w: wide, h: tall }, 0));
  assert.equal(sameAnchor(anchors), false);
  assert.equal(sameAnchor([anchors[0], anchors[0]]), true);
  const design = bitmapToDesign({ parentBox: { x: 10, y: 20, w: 8, h: 4 }, pageBox: { x: 0, y: 0, w: 8, h: 4 } }, { x: 0, y: 0, w: 8, h: 4 }, { x: 1, y: 1, w: 2, h: 2 }, { width: 16, height: 8 });
  assert.equal(design.w, 1);
});

test('无顶栏留白的 kv 不能铺满', () => {
  const section = { box: { w: 750, h: 1624 } };
  const poster = { role: 'kv', parentBox: { x: 0, y: 160, w: 750, h: 1464 } };
  assert.equal(heroKvCover(poster, section, [], 0), false);
  const full = { role: 'kv', parentBox: { x: 0, y: 0, w: 750, h: 1624 } };
  assert.equal(heroKvCover(full, section, [], 0).mode, 'full');
  const buttoned = { id: 'kv', role: 'kv', parentBox: { x: 0, y: 0, w: 750, h: 1624 } };
  assert.equal(heroKvCover(buttoned, section, [], 0, [{ id: 'btn', parentId: 'kv', role: 'btn', action: { type: 'open-link' } }]), false);
});

test('短屏会撞到正文时不改贴底', () => {
  const stage = { w: 750, h: 1624 };
  const candidate = { x: 20, y: 1500, w: 700, h: 100 };
  assert.ok(bottomAnchorCandidate(candidate, stage, 0));
  const blocked = bottomAnchorCandidate({ x: 20, y: 400, w: 100, h: 40 }, stage, 0);
  assert.equal(blocked, null);
});

test('自定义槽位键只接受白名单并且失败不改原数据', () => {
  const contract = compactContract({ fields: [
    { path: 'regions', bindingKind: 'slots', target: 'slots', valueTypes: ['array'], mapping: { field: 'regionCode', keys: ['cn', 'sea'] } },
    { path: 'regions.slot:cn.name', bindingKind: 'field', target: 'text', valueTypes: ['string'] },
  ] }, { obligations: [] });
  assert.equal(contract.fields[0].slot.keyField, 'regionCode');
  const baseline = { regions: [{ regionCode: 'cn', name: '国服' }] };
  const ok = validateDraft(contract, { base: 'sample-0', values: { 'regions.slot:cn.name': '中国' } }, baseline);
  assert.equal(ok.ok, true);
  assert.equal(ok.data.regions[0].name, '中国');
  const rejected = validateDraft(contract, { base: 'sample-0', values: { 'regions.slot:eu.name': '欧洲' } }, baseline);
  assert.equal(rejected.ok, false);
  assert.equal(baseline.regions.length, 1);
});

test('普通角标不是侧栏', () => {
  const section = { id: 's', box: { w: 3840, h: 2160 } };
  const badge = { role: 'fix', parentId: 's', parentBox: { x: 3600, y: 20, w: 80, h: 80 }, announcement: true };
  assert.equal(sideFix(badge, section, []), null);
  const tools = { role: 'fix', parentId: 's', parentBox: { x: 3600, y: 400, w: 120, h: 500 } };
  const stacked = [{ role: 'btn', parentBox: { x: 3610, y: 420, w: 80, h: 80 } }, { role: 'btn', parentBox: { x: 3612, y: 540, w: 80, h: 80 } }];
  assert.equal(sideFix(tools, section, stacked), 'right');
  assert.equal(sideFix(tools, section, [{ role: 'btn', parentBox: { x: 3610, y: 420, w: 80, h: 80 } }, { role: 'btn', parentBox: { x: 3720, y: 430, w: 80, h: 80 } }]), null);
});

test('多视口门禁按清单对账，删掉目标或只留 8:3 规则都不能过', () => {
  const expected = { foreground: [{ id: 'fg--p0', anchor: 'right-top' }], kv: [{ id: 'kv' }], slogans: [{ id: 'slogan', screen: 's', railId: 'rail' }], fixes: [{ id: 'side', kind: 'side', expectedWidth: 87, expectedHeight: 400 }], actions: [{ openerId: 'open', panelId: 'panel', side: 'right' }] };
  const actual = { width: 2560, height: 720, foreground: [{ id: 'fg--p0', anchor: 'right-top', left: 2400, right: 2558, top: 10, bottom: 400 }], kv: [{ id: 'kv', cover: true, left: 0, right: 2560, bottom: 720 }], slogans: [{ id: 'slogan', bottom: 640, screen: 's' }], rails: [{ id: 'rail', edge: 'bottom', top: 670, screen: 's' }], fixes: [{ id: 'side', width: 87, height: 400, bottom: 400 }], flips: [{ id: 'open', opened: true, inside: true, safe: true, overflow: false, scrollable: true }] };
  assert.equal(judgeAdaptiveViewport(expected, actual).length, 0);
  assert.ok(judgeAdaptiveViewport(expected, { ...actual, foreground: [] }).some((item) => item.startsWith('missing:')));
  assert.ok(judgeAdaptiveViewport(expected, { ...actual, kv: [] }).includes('kv:kv'));
  assert.ok(judgeAdaptiveViewport(expected, { ...actual, slogans: [{ id: 'slogan', bottom: 700, screen: 's' }] }).includes('slogan-rail:slogan'));
  assert.ok(judgeAdaptiveViewport(expected, { ...actual, fixes: [{ id: 'side', width: 43, height: 200, bottom: 200 }] }).includes('fix-unit:side'));
  assert.ok(judgeAdaptiveViewport(expected, { ...actual, flips: [{ id: 'open', opened: false }] }).includes('flip:open'));
  const screen = { id: 's', role: 'sec', scope: 'page', box: { w: 750, h: 1624 } };
  const poster = { id: 'kv', role: 'kv', parentId: 's', scope: 'page', parentBox: { x: 0, y: 0, w: 750, h: 1624 } };
  const fromDesign = adaptiveExpected({ nodes: [screen, poster], ids: [{ nodeId: 'kv', domId: 'kv-1' }] }, 'mobile', { width: 375, height: 667 });
  assert.equal(fromDesign.kv[0].id, 'kv-1');
  assert.ok(judgeAdaptiveViewport(fromDesign, { width: 375, height: 667, foreground: [], kv: [{ id: 'kv-1', cover: true, left: 10, right: 11, top: 0, bottom: 1 }], slogans: [], rails: [], fixes: [], flips: [] }).includes('kv-edge:kv-1'));
  assert.equal(typeof readAdaptiveInPage, 'function');
  const odd = designFixUnit({ width: 2000, height: 1000 }, { w: 2000, h: 1000 }, { w: 130, h: 650 }, 'side');
  assert.equal(Math.round(odd), 200);
  assert.notEqual(stageMetrics({ w: 2000, h: 1000 }).unitW, 19.2);
});


test('D02 位置断言 positionConsistent：错过半判红、厘米级偏差不误报（真稿 1 阶段回归口径）', () => {
  // 真稿事故口径（1920×1080）：联动标题期望 x=261,y=229,w=1400,h=455，错位实测 x=0,y=0——
  // 交集面积比 40% < 50% 必红；日期条期望 x=485,y=634.5,w=950,h=99，错位实测 x=0,y=713——10% 必红。
  const box = (x, y, w, h) => ({ x, y, w, h, position: 'absolute', display: 'grid' });
  const titleExpected = { x: 261, y: 229, w: 1400, h: 455 };
  assert.equal(positionConsistent(titleExpected, box(0, 0, 1400, 455)).verdict, false, '标题错位（交集 40%）必红');
  const dateExpected = { x: 485, y: 634.5, w: 950, h: 99 };
  assert.equal(positionConsistent(dateExpected, box(0, 713, 950, 99)).verdict, false, '日期条错位（交集 10%）必红');
  // 修复后的正确渲染（x/y 差 1px 内）必须绿
  assert.equal(positionConsistent(titleExpected, box(261, 229, 1400, 455)).verdict, true);
  assert.equal(positionConsistent(titleExpected, box(262, 230, 1400, 455)).verdict, true, '亚像素/1px 偏差不误报');
  // 字体度量级的流内偏差（差 5px 高 2px）必须绿——不为厘米级差异误报
  assert.equal(positionConsistent({ x: 500, y: 300, w: 200, h: 40 }, box(505, 302, 200, 40)).verdict, true);
  // 完全出框（交集 0）必红
  assert.equal(positionConsistent({ x: 100, y: 100, w: 100, h: 50 }, box(800, 800, 100, 50)).verdict, false);
  // 不可判定形态跳过：零尺寸/contents/none/缺数据
  assert.equal(positionConsistent({ x: 0, y: 0, w: 100, h: 50 }, { x: 0, y: 0, w: 0, h: 0, position: 'static', display: 'grid' }).verdict, null);
  assert.equal(positionConsistent({ x: 0, y: 0, w: 100, h: 50 }, box(0, 0, 100, 50)).verdict, true);
  assert.equal(positionConsistent({ x: 0, y: 0, w: 100, h: 50 }, { ...box(500, 500, 100, 50), display: 'contents' }).verdict, null);
  assert.equal(positionConsistent({ x: 0, y: 0, w: 100, h: 50 }, { ...box(500, 500, 100, 50), display: 'none' }).verdict, null);
});

test('调试草稿不接受整包数据，重复槽和越界索引会被拒，索引槽按序补齐', () => {
  const contract = compactContract({ fields: [
    { path: 'groups', bindingKind: 'slots', target: 'slots', valueTypes: ['array'], mapping: { field: 'code', keys: ['a', 'b'] } },
    { path: 'groups.slot:a.title', bindingKind: 'field', target: 'text', valueTypes: ['string'] },
    { path: 'pages', bindingKind: 'slots', target: 'slots', valueTypes: ['array'], mapping: { kind: 'index', maxSlots: 4 } },
    { path: 'pages.slot:2.label', bindingKind: 'field', target: 'text', valueTypes: ['string'] },
  ] }, { obligations: [] });
  const duplicated = { groups: [{ code: 'a', title: '甲' }, { code: 'a', title: '乙' }] };
  assert.equal(validateDraft(contract, { base: 'sample-0', values: { 'groups.slot:a.title': '改' } }, duplicated).ok, false);
  assert.equal(duplicated.groups[0].title, '甲');
  const titled = validateDraft(contract, { base: 'sample-0', data: { title: '覆盖' } }, { title: '原' });
  assert.equal(titled.ok, false);
  const padded = validateDraft(contract, { base: 'sample-0', values: { 'pages.slot:2.label': '第三页' } }, { pages: [{ label: '第一页' }] });
  assert.equal(padded.ok, true);
  assert.equal(padded.data.pages.length, 3);
  assert.equal(padded.data.pages[1].label, undefined);
  assert.equal(padded.data.pages[2].label, '第三页');
  const grown = validateDraft(contract, { base: 'sample-0', rows: { groups: 2 } }, { groups: [{ code: 'a', title: '甲' }] });
  assert.equal(grown.ok, true);
  assert.deepEqual(grown.data.groups.map((row) => row.code), ['a', 'b']);
  const stage = { w: 750, h: 1624 };
  const candidate = { x: 0, y: 1400, w: 750, h: 174 };
  const rail = { role: 'fix', rail: 'bottom', parentBox: { x: 0, y: 1574, w: 750, h: 50 } };
  assert.equal(bottomAnchorHits(candidate, [rail], stage, 50), false);
  const body = { role: 'grp', parentBox: { x: 0, y: 1200, w: 750, h: 300 } };
  assert.equal(bottomAnchorHits(candidate, [body], stage, 50), true);
  const astra = { x: 0, y: 1490, w: 200, h: 80 };
  const column = { role: 'grp', parentBox: { x: 0, y: 1300, w: 200, h: 60 } };
  assert.equal(mobileFontSize({ w: 375, h: 667 }), 667 / 7.15);
  assert.equal(bottomAnchorHits(astra, [column], stage, 50), true);
});

test('索引槽在 debug-data、qa-debug 与 worker-template 中读写和图片基准路径校验一致', () => {
  const contract = compactContract({ fields: [
    { path: 'pages', bindingKind: 'slots', target: 'slots', valueTypes: ['array'], mapping: { kind: 'index', maxSlots: 4 } },
    { path: 'pages.slot:0.image', bindingKind: 'field', target: 'image', valueTypes: ['string'] },
    { path: 'pages.slot:2.label', bindingKind: 'field', target: 'text', valueTypes: ['string'] },
  ] }, { obligations: [] });
  const imageField = contract.fields.find((field) => field.path === 'pages.slot:0.image');
  const labelField = contract.fields.find((field) => field.path === 'pages.slot:2.label');
  const baseline = { pages: [{ image: 'assets/existing.webp' }] };

  assert.equal(valueAt(baseline, imageField.tokens), 'assets/existing.webp');
  assert.equal(validateDraft(contract, { base: 'real', values: { 'pages.slot:0.image': 'assets/existing.webp' } }, baseline).ok, true);
  assert.equal(validateDraft(contract, { base: 'real', values: { 'pages.slot:0.image': 'assets/other.webp' } }, baseline).ok, false);

  const qaDebugSource = readFileSync(new URL('../qa-shell/qa-debug.mjs', import.meta.url), 'utf8').replace(/\bexport\s+(?=function\b)/g, '');
  const qaHelpers = vm.runInNewContext(qaDebugSource + '\n;({ valueAt, setAt, validateDraft })', { URL, structuredClone });
  assert.equal(qaHelpers.valueAt(baseline, imageField.tokens), 'assets/existing.webp');
  assert.equal(qaHelpers.validateDraft(contract, { base: 'real', values: { 'pages.slot:0.image': 'assets/existing.webp' } }, baseline).ok, true);
  assert.equal(qaHelpers.validateDraft(contract, { base: 'real', values: { 'pages.slot:0.image': 'assets/other.webp' } }, baseline).ok, false);
  const edited = structuredClone(baseline);
  qaHelpers.setAt(edited, imageField.tokens, 'https://example.test/next.webp');
  qaHelpers.setAt(edited, labelField.tokens, '第三页');
  assert.equal(edited.pages[0].image, 'https://example.test/next.webp');
  assert.equal(edited.pages[2].label, '第三页');
  assert.equal(qaHelpers.valueAt(edited, labelField.tokens), '第三页');

  const workerSource = readFileSync(new URL('../xdsite/worker-template.js', import.meta.url), 'utf8')
    .replace(/\bexport\s+default\b/, 'const _worker =')
    .replace(/\bexport\s+(?=(?:async\s+)?function\b)/g, '');
  const debugAdapterSource = vm.runInNewContext(workerSource + '\n;debugAdapterSource', { URL, structuredClone });
  const adapterScript = debugAdapterSource(contract, 'a'.repeat(64));
  let workerValidateDraft;
  const invoke = adapterScript.replace(/^\s*;?\(function install\([\s\S]*?\n\s*\}\)\(/, '((_c, _f, fn) => { capture(fn); })(');
  assert.notEqual(invoke, adapterScript, 'adapterScript should wrap install IIFE');
  vm.runInNewContext(invoke, { URL, structuredClone, capture: (fn) => { workerValidateDraft = fn; } });
  assert.equal(typeof workerValidateDraft, 'function');
  assert.equal(workerValidateDraft(contract, { base: 'real', values: { 'pages.slot:0.image': 'assets/existing.webp' } }, baseline).ok, true);
  assert.equal(workerValidateDraft(contract, { base: 'real', values: { 'pages.slot:0.image': 'assets/other.webp' } }, baseline).ok, false);
});

test('丢前景或单位不符时真实门禁拒签', () => {
  const expected = [{ id: 'fg', kind: 'foreground', left: 12, top: 20 }, { id: 'rail', kind: 'fix', size: 48 }];
  assert.equal(judgeAdaptive(expected, [{ id: 'fg', left: 12, top: 20 }, { id: 'rail', size: 80 }]).ok, false);
  assert.equal(judgeAdaptive(expected, [{ id: 'rail', size: 48 }]).failures.includes('fg:missing'), true);
});

test('离散跨边前景才提示拆开', () => {
  const warnings = foregroundWarnings([{ id: 'a', part: 'foreground', children: [{ box: { x: 0, y: 0, w: 10, h: 10 } }, { box: { x: 40, y: 40, w: 10, h: 10 } }] }]);
  assert.equal(warnings.length, 1);
  assert.equal(foregroundWarnings([{ id: 'b', part: 'foreground', children: [{ box: { x: 0, y: 0, w: 20, h: 10 } }, { box: { x: 10, y: 0, w: 20, h: 10 } }] }]).length, 0);
  const stage = { w: 750, h: 1624 };
  assert.equal(foregroundWarnings([{ id: 'mid', part: 'foreground', stage, children: [{ box: { x: 200, y: 700, w: 40, h: 40 } }, { box: { x: 280, y: 780, w: 40, h: 40 } }] }]).length, 0);
  assert.equal(foregroundWarnings([{ id: 'edge', part: 'foreground', stage, children: [{ box: { x: 0, y: 0, w: 40, h: 40 } }, { box: { x: 700, y: 1560, w: 40, h: 40 } }] }]).length, 1);
});

test('首屏按屏号而不是数组顺序，动作目标按 scope 和 id 解析', () => {
  const box = { w: 750, h: 1624 };
  const screen = (n) => ({ id: 's' + n, role: 'sec', label: String(n), name: 'sec/' + n, scope: 'page', box });
  const kv = { id: 'kv', role: 'kv', parentId: 's1', scope: 'page', parentBox: { x: 0, y: 0, w: 750, h: 1624 } };
  const ordered = adaptiveExpected({ nodes: [screen(2), screen(3), screen(1), kv], ids: [{ nodeId: 'kv', domId: 'kv-1' }] }, 'mobile', { width: 375, height: 812 });
  assert.equal(ordered.kv[0]?.id, 'kv-1');
  const side = { id: 'side', role: 'fix', parentId: 's1', scope: 'page', parentBox: { x: 680, y: 200, w: 60, h: 400 } };
  const opener = { id: 'b', role: 'btn', parentId: 'side', scope: 'page', parentBox: { x: 10, y: 20, w: 40, h: 40 }, action: { type: 'open-menu', targets: [{ scope: 'page', id: 'menu' }] } };
  const second = { id: 'b2', role: 'btn', parentId: 'side', scope: 'page', parentBox: { x: 10, y: 80, w: 40, h: 40 } };
  const menu = { id: 'menu', role: 'modal', scope: 'page' };
  const actions = adaptiveExpected({ nodes: [screen(1), side, opener, second, menu], ids: [{ nodeId: 'b', domId: 'btn-b' }, { nodeId: 'menu', domId: 'dom-m1' }, { nodeId: 'side', domId: 'side-1' }] }, 'pc', { width: 2560, height: 720 });
  assert.deepEqual(actions.actions, [{ openerId: 'btn-b', panelId: 'dom-m1', side: 'right', screen: 's1', screenNumber: 1 }]);
  const clipped = { parentBox: { x: 0, y: 0, w: 80, h: 80 }, pageBox: { x: 0, y: 0, w: 80, h: 80 }, clipsContent: true };
  const asset = { x: -5, y: -3, w: 100, h: 100 };
  const design = bitmapToDesign(clipped, asset, { x: 0, y: 0, w: 40, h: 40 }, { width: 200, height: 200 });
  const offset = pieceArtOffset(clipped, asset, design);
  assert.equal(offset.left, (0 + (asset.x - 0) - design.x) / 200);
  assert.equal(offset.top, (0 + (asset.y - 0) - design.y) / 200);
  assert.ok(offset.left < 0 && offset.top < 0);
});

test('正式包删掉前景碎片或把首屏图缩成 1 像素会被拒', { skip: combineSkip(skipWithoutPlaywright(), skipWithoutLocalFixtures('runs/2026-12-03-FMGPo4jD-1429-3019-798d5989/b3.r5', 'runs/2026-12-03-FMGPo4jD-1429-3019-798d5989/c1.r5-official/assets/manifest.json', 'runs/2026-12-03-FMGPo4jD-1429-3019-798d5989/c2gen/c2.r28/c2-build-meta.json', '_tmp/w2p6/consumer.json')), timeout: 180000 }, async () => {
  const run = join(repoRoot, 'runs/2026-12-03-FMGPo4jD-1429-3019-798d5989');
  const handoff = checkHandoff({ pack: join(run, 'b3.r5'), expectVersion: '17e3a4d3a486360314fa1a4f754fda81790e8f358786dcc4e3c9a35c3e00f54a', scopeVersion: 'a3eb375bfa5c8abeaa8121b6c88ec3f2ed2a4b44022a48ed12214820b2aa6a3f', consumerContract: join(repoRoot, '_tmp/w2p6/consumer.json') }, { includePayloads: true });
  const inventory = JSON.parse(handoff.payloads.get(endFile('mobile'))).inventory;
  const manifest = JSON.parse(readFileSync(join(run, 'c1.r5-official/assets/manifest.json'), 'utf8'));
  const meta = JSON.parse(readFileSync(join(run, 'c2gen/c2.r28/c2-build-meta.json'), 'utf8'));
  const source = { nodes: allNodesOf(inventory), ids: meta.nodes.filter((node) => node.end === 'mobile').map((node) => ({ nodeId: node.nodeId, domId: node.domId, scope: node.scope })), assets: manifest.assets.filter((item) => item.end === 'mobile'), assetsRoot: join(run, 'c2gen/c2.r28/page') };
  const expected = adaptiveExpected(source, 'mobile', { width: 375, height: 812 });
  assert.ok(expected.kv.length >= 1);
  assert.ok(expected.foreground.filter((item) => item.owner).length >= 6);
  const server = spawn('python3', ['-m', 'http.server', '8791', '--bind', '127.0.0.1'], { cwd: join(run, 'c2gen/c2.r28/page'), stdio: 'ignore' });
  const { browser } = await launchChromium(repoRoot, { headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 375, height: 812 } });
    await page.goto('http://127.0.0.1:8791/cn.html', { waitUntil: 'domcontentloaded' });
    await page.evaluate(() => document.documentElement.classList.add('is-enhanced', 'is-aligning'));
    const removed = await page.evaluate(() => {
      const nodes = [...document.querySelectorAll('[data-device="mobile"] [data-foreground-piece]')];
      for (const node of nodes) node.remove();
      return nodes.length;
    });
    assert.ok(removed >= 6);
    const missing = judgeAdaptiveViewport(expected, await page.evaluate(readAdaptiveInPage, 'mobile'));
    assert.ok(missing.some((item) => item.startsWith('missing:')));
    await page.reload({ waitUntil: 'domcontentloaded' });
    const stripped = await page.evaluate(() => {
      const images = [...document.querySelectorAll('[data-device="mobile"] [data-foreground-piece] > img')];
      for (const image of images) image.remove();
      return images.length;
    });
    assert.ok(stripped >= 6);
    const bare = judgeAdaptiveViewport(expected, await page.evaluate(readAdaptiveInPage, 'mobile'));
    assert.ok(bare.some((item) => item.startsWith('piece-image:') || item.startsWith('missing:')));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.evaluate((id) => {
      document.documentElement.classList.add('is-enhanced', 'is-aligning');
      const root = document.getElementById(id);
      const image = root?.querySelector('img') ?? root;
      image.style.setProperty('width', '1px', 'important');
      image.style.setProperty('height', '1px', 'important');
      image.classList.remove('cover');
      image.removeAttribute('data-hero-background');
    }, expected.kv[0].id);
    const shrunk = judgeAdaptiveViewport(expected, await page.evaluate(readAdaptiveInPage, 'mobile'));
    assert.ok(shrunk.some((item) => item.startsWith('kv')));
  } finally {
    await browser.close();
    server.kill();
  }
});

test('2 倍裁切和分数坐标不能拆出和原图不同的像素', { skip: skipWithoutPlaywright(), timeout: 120000 }, async () => {
  const node = { parentBox: { x: 14.25, y: 10.5, w: 80, h: 60 }, pageBox: { x: 14.25, y: 10.5, w: 80, h: 60 }, clipsContent: true, part: 'foreground' };
  const asset = { x: 9.25, y: 7.5, w: 90, h: 70 };
  const paint = (scale) => {
    const width = 90 * scale;
    const height = 70 * scale;
    const data = new Uint8ClampedArray(width * height * 4);
    const put = (x, y, r, g, b, a) => { const i = (y * width + x) * 4; data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = a; };
    for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
      const dx = x / scale; const dy = y / scale;
      if (dy < 3 && dx >= 8 && dx < 28) put(x, y, 20, 20, 20, 80);
      else if (dx >= 8 && dx < 28 && dy >= 10 && dy < 50) put(x, y, 220, 30, 40, 180);
      else if (dx >= 62 && dx < 84 && dy >= 12 && dy < 52) put(x, y, 30, 80, 220, 150);
    }
    return { width, height, data };
  };
  const htmlFor = (image) => {
    const stable = pieceGridStable(node, asset, image);
    const islands = stable ? splitTransparentIslands(image, { scaleX: image.width / 90, scaleY: image.height / 70, stageW: 150, stageH: 105 }) : [];
    const pieces = islands.map((island) => {
      const design = bitmapToDesign(node, asset, island, image);
      const art = pieceArtOffset(node, asset, design);
      return { design, art };
    });
    const body = pieces.length > 1
      ? pieces.map((piece) => '<div class="piece" style="left:' + (piece.design.x) + 'px;top:' + (piece.design.y) + 'px;width:' + piece.design.w + 'px;height:' + piece.design.h + 'px"><img style="left:' + (piece.art.left * 200) + 'px;top:' + (piece.art.top * 200) + 'px"></div>').join('')
      : '<div class="node"><img></div>';
    return { stable, body };
  };
  const { browser } = await launchChromium(repoRoot, { headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 360, height: 260 }, deviceScaleFactor: 1 });
    for (const scale of [1, 2]) {
      const image = paint(scale);
      const drawn = htmlFor(image);
      if (scale === 2) assert.equal(drawn.stable, false);
      await page.setContent('<style>body{margin:0}.stage{position:relative;width:150px;height:105px;background:#10141c}.back{position:absolute;left:0;top:70px;width:150px;height:20px;background:#334155}.front{position:absolute;left:46px;top:28px;width:28px;height:22px;background:rgba(0,170,70,.6);z-index:5}.node{position:absolute;left:14.25px;top:10.5px;width:80px;height:60px;overflow:hidden;z-index:2}.node img,.piece img{position:absolute;left:-5px;top:-3px;width:90px;height:70px}.piece{position:absolute;overflow:hidden;z-index:2}.piece img{max-width:none}</style><div id="reference" class="stage"><div class="back"></div><div class="node"><img></div><div class="front"></div></div><div id="split" class="stage"><div class="back"></div>' + drawn.body + '<div class="front"></div></div>');
      await page.evaluate((pixels) => {
        const canvas = document.createElement('canvas');
        canvas.width = pixels.width; canvas.height = pixels.height;
        canvas.getContext('2d').putImageData(new ImageData(Uint8ClampedArray.from(pixels.data), pixels.width, pixels.height), 0, 0);
        const url = canvas.toDataURL();
        for (const image of document.querySelectorAll('img')) image.src = url;
      }, { width: image.width, height: image.height, data: [...image.data] });
      await page.waitForFunction(() => [...document.images].every((image) => image.complete && image.naturalWidth > 0));
      const left = await page.locator('#reference').screenshot({ type: 'png' });
      const right = await page.locator('#split').screenshot({ type: 'png' });
      const dir = ensureTmpDir('w5');
      writeFileSync(join(dir, 'rgba-' + scale + '-a.png'), left);
      writeFileSync(join(dir, 'rgba-' + scale + '-b.png'), right);
      const compared = spawnSync('python3', ['-c', 'from PIL import Image; a=list(Image.open("' + join(dir, 'rgba-' + scale + '-a.png') + '").convert("RGBA").getdata()); b=list(Image.open("' + join(dir, 'rgba-' + scale + '-b.png') + '").convert("RGBA").getdata()); print(sum(p!=q for p,q in zip(a,b)))'], { encoding: 'utf8' });
      assert.equal(Number(compared.stdout.trim()), 0, scale + 'x diff ' + compared.stdout + compared.stderr);
    }
  } finally { await browser.close(); }
});

test('异屏侧栏和同号异范围弹层点到正确的一块', { skip: skipWithoutPlaywright(), timeout: 60000 }, async () => {
  const box = { w: 1920, h: 1080 };
  const screen = (n) => ({ id: 's' + n, role: 'sec', label: String(n), name: 'sec/' + n, scope: 'page', box });
  const side = { id: 'side', role: 'fix', parentId: 's2', scope: 'page', parentBox: { x: 1800, y: 200, w: 80, h: 360 } };
  const opener = { id: 'open', role: 'btn', parentId: 'side', scope: 'page', parentBox: { x: 1810, y: 220, w: 60, h: 40 }, action: { type: 'open-menu', targets: [{ scope: 'page', id: 'm1' }] } };
  const peer = { id: 'open2', role: 'btn', parentId: 'side', scope: 'page', parentBox: { x: 1810, y: 280, w: 60, h: 40 } };
  const pageMenu = { id: 'm1', role: 'modal', scope: 'page' };
  const otherMenu = { id: 'm1', role: 'modal', scope: 'other' };
  const plan = adaptiveExpected({ nodes: [screen(1), screen(2), side, opener, peer, pageMenu, otherMenu], ids: [
    { nodeId: 's2', scope: 'page', domId: 'screen-2' }, { nodeId: 'open', scope: 'page', domId: 'open-2' },
    { nodeId: 'm1', scope: 'page', domId: 'page-m1' }, { nodeId: 'm1', scope: 'other', domId: 'other-m1' }, { nodeId: 'side', scope: 'page', domId: 'side-2' },
  ] }, 'pc', { width: 2560, height: 720 });
  assert.equal(plan.actions[0].panelId, 'page-m1');
  assert.equal(plan.actions[0].screen, 'screen-2');
  assert.notEqual(plan.actions[0].screenNumber, 1);
  const { browser } = await launchChromium(repoRoot, { headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 500 }, deviceScaleFactor: 1 });
    await page.setContent('<style>.screen{position:absolute;inset:0;opacity:0;pointer-events:none}.screen.is-current{opacity:1;pointer-events:auto}button{position:absolute;left:700px;top:40px;width:60px;height:40px}#page-m1,#other-m1{position:absolute;width:120px;height:80px;background:#234}</style><section id="screen-1" class="screen is-current" data-screen="1"><div id="other-m1" hidden></div></section><section id="screen-2" class="screen" data-screen="2"><button id="open-2"></button><div id="page-m1" hidden></div></section>');
    await page.evaluate(() => { document.getElementById('open-2').addEventListener('click', () => { document.getElementById('page-m1').hidden = false; }); });
    const flips = await page.evaluate(readFlips, plan.actions);
    assert.equal(flips[0].panelId, 'page-m1');
    assert.equal(flips[0].opened, true);
    assert.equal(flips[0].hit, true);
    assert.equal(await page.locator('#screen-2').evaluate((node) => node.classList.contains('is-current')), true);
    assert.equal(await page.locator('#page-m1').evaluate((node) => node.hidden), true);
    assert.equal(await page.locator('#other-m1').evaluate((node) => node.hidden), true);
  } finally { await browser.close(); }
});
