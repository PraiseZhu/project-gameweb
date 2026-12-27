// issue #357 回归：旋转角标（45° 角标等）不能被 HUG/不可见容器 ceiling 或 box-grow
// 当成轴对齐盒撑大——撑大写入的 width/height/margin-left 会把绝对定位的旋转角标推出视口。
// 夹具为通用合成页面，不引用生产目录或真实项目数据。
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  isRotatedNode,
  hugHorizontalCeiling,
  hugVerticalCeiling,
  invisibleContainerCeiling,
} from '../src/e-multilang/locale-hug-fit.mjs';
import { measureLocale } from '../src/e-multilang/e-check.mjs';
import { prepareLocale } from '../src/e-multilang/locale-html.mjs';
import { endFile, PACK_FILES } from '../src/handoff-check.mjs';
import { planAdjustments } from '../src/e-multilang/e-build.mjs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { skipWithoutPlaywright } from './helpers/env.mjs';

const ROT_MATRIX = 'matrix(0.709459027, -0.704746684, 0.704746684, 0.709459027, 0, 0)';

// ── 纯单测 ──────────────────────────────────────────────────────────────

test('issue #357 isRotatedNode：自身旋转、祖先旋转、relativeTransform 旋转、未旋转', () => {
  assert.equal(isRotatedNode({ rotation: 0.5 }, new Map()), true, '自身 rotation 非零应判旋转');
  assert.equal(isRotatedNode({ rotation: -0.782066 }, new Map()), true, '负 rotation 应判旋转');
  const ancestor = { id: 'anc', rotation: -0.782066 };
  const byId = new Map([[ancestor.id, ancestor]]);
  assert.equal(isRotatedNode({ rotation: 0, ancestorIds: ['anc'] }, byId), true, '祖先旋转应判旋转');
  assert.equal(isRotatedNode({
    rotation: 0,
    relativeTransform: [[0.709459027, -0.704746684, 0], [0.704746684, 0.709459027, 0]],
  }, new Map()), true, 'relativeTransform 非单位线性变换应判旋转');
  assert.equal(isRotatedNode({
    rotation: 0,
    relativeTransform: [[0.5, 0, 0], [0, 2, 0]],
  }, new Map()), true, 'relativeTransform 缩放非单位也应判旋转');
  assert.equal(isRotatedNode({ rotation: 0 }, new Map()), false, '无旋转应判未旋转');
  assert.equal(isRotatedNode({
    rotation: 0,
    relativeTransform: [[1, 0, 12], [0, 1, 34]],
  }, new Map()), false, '仅平移的单位线性变换应判未旋转');
  assert.equal(isRotatedNode({ rotation: 0, ancestorIds: ['flat'] }, new Map([['flat', { id: 'flat', rotation: 0 }]])), false,
    '祖先未旋转应判未旋转');
  // 边界：-0、±2π 是单位线性变换；NaN / 奇异矩阵 fail-closed。
  assert.equal(isRotatedNode({ rotation: -0 }, new Map()), false, '-0 应判未旋转');
  assert.equal(isRotatedNode({ rotation: 2 * Math.PI }, new Map()), false, '2π 应判未旋转');
  assert.equal(isRotatedNode({ rotation: -2 * Math.PI }, new Map()), false, '-2π 应判未旋转');
  assert.equal(isRotatedNode({ rotation: NaN }, new Map()), true, 'NaN rotation 必须 fail-closed 判旋转');
  assert.equal(isRotatedNode({ rotation: Infinity }, new Map()), true, 'Infinity rotation 必须 fail-closed 判旋转');
  assert.equal(isRotatedNode({ rotation: 0, relativeTransform: [[0, 0, 0], [0, 0, 0]] }, new Map()), true,
    '奇异 relativeTransform 必须 fail-closed 判旋转');
  const rtAncestor = {
    id: 'rt-anc', rotation: 0,
    relativeTransform: [[0.709459027, -0.704746684, 0], [0.704746684, 0.709459027, 0]],
  };
  assert.equal(isRotatedNode({ rotation: 0, ancestorIds: ['rt-anc'] }, new Map([['rt-anc', rtAncestor]])), true,
    '祖先 relativeTransform 旋转应判旋转');
  const parentRot = { id: 'parent-rot', rotation: -0.782066 };
  assert.equal(isRotatedNode({ id: 'child', rotation: 0, parentId: 'parent-rot' }, new Map([['parent-rot', parentRot]])), true,
    '仅 parentId（无 ancestorIds）的旋转祖先应判旋转');
  const cycleMap = new Map([
    ['a', { id: 'a', parentId: 'b' }],
    ['b', { id: 'b', parentId: 'a' }],
  ]);
  assert.equal(isRotatedNode(cycleMap.get('a'), cycleMap), false, 'parentId 环不得死循环');
});

test('issue #357 旋转节点的 HUG / 不可见容器 ceiling 均返回 null', () => {
  const frame = (id) => ({
    id, box: { x: 0, y: 0, w: 1000, h: 500 }, parentId: null,
    layout: { layoutSizingHorizontal: 'FIXED', layoutSizingVertical: 'FIXED' },
  });
  const baseNode = () => ({
    id: 'rot-copy', parentId: 'frame', box: { x: 100, y: 100, w: 100, h: 20 },
    layout: { layoutSizingHorizontal: 'HUG', layoutSizingVertical: 'HUG' },
  });
  const frameNode = frame('frame');
  const map = (node, parent = frameNode) => new Map([[parent.id, parent], [node.id, node]]);

  const rot = { ...baseNode(), rotation: -0.782066 };
  assert.equal(hugHorizontalCeiling(rot, map(rot)), null, '自身旋转 HUG 水平 ceiling 必须为 null');
  assert.equal(hugVerticalCeiling(rot, map(rot)), null, '自身旋转 HUG 垂直 ceiling 必须为 null');

  const ancestorRot = frame('frame');
  ancestorRot.rotation = -0.782066;
  const child = baseNode();
  child.ancestorIds = ['frame'];
  assert.equal(hugHorizontalCeiling(child, map(child, ancestorRot)), null, '祖先旋转 HUG 水平 ceiling 必须为 null');
  assert.equal(hugVerticalCeiling(child, map(child, ancestorRot)), null, '祖先旋转 HUG 垂直 ceiling 必须为 null');

  const rtRot = { ...baseNode(), relativeTransform: [[0.709459027, -0.704746684, 0], [0.704746684, 0.709459027, 0]] };
  assert.equal(hugHorizontalCeiling(rtRot, map(rtRot)), null, 'relativeTransform 旋转 HUG ceiling 必须为 null');

  const fixedRot = {
    id: 'fixed-rot', parentId: 'frame', box: { x: 100, y: 100, w: 100, h: 20 },
    layout: { layoutSizingHorizontal: 'FIXED', layoutSizingVertical: 'FIXED' },
    rotation: -0.782066,
  };
  assert.equal(invisibleContainerCeiling(fixedRot, map(fixedRot)), null,
    '旋转的不可见容器 FIXED 文本 ceiling 必须为 null');

  // 对照组：同样几何未旋转时 ceiling 正常产出，确保上面的 null 来自旋转闸而非几何缺失。
  const normal = baseNode();
  assert.ok(hugHorizontalCeiling(normal, map(normal)), '未旋转 HUG 水平 ceiling 应正常返回');
  assert.ok(hugVerticalCeiling(normal, map(normal)), '未旋转 HUG 垂直 ceiling 应正常返回');
  const fixedNormal = {
    id: 'fixed-normal', parentId: 'frame', box: { x: 100, y: 100, w: 100, h: 20 },
    layout: { layoutSizingHorizontal: 'FIXED', layoutSizingVertical: 'FIXED' },
  };
  assert.ok(invisibleContainerCeiling(fixedNormal, map(fixedNormal)), '未旋转 FIXED 文本 ceiling 应正常返回');
});

function localeRow(over = {}) {
  return {
    id: 'copy-unrotated', end: 'mobile', screen: 'modal', parent: 'grp-modal', role: 'copy',
    fontLoaded: true, box: { w: 100, h: 30 }, overflow: false, overflowW: false, overflowH: false,
    fontPx: 20, designFontPx: 20, fontSource: 40, unit: 0.5,
    ...over,
  };
}
function makeLocale(rows) {
  return { lang: 'en', tag: 'en', rows, rules: new Set(), lists: { adjustments: [] } };
}

test('issue #357 planAdjustments：同组未旋转溢出 + 旋转正常，step 0 只对未旋转节点写 box-grow', () => {
  const unrotated = localeRow({
    id: 'copy-unrotated', overflow: true, overflowW: true,
    ceiling: { w: 200, h: 40 }, hug: { direction: 'both', maxWidth: 200 },
  });
  const rotLeft = localeRow({
    id: 'rot-left', overflow: false, rotated: true,
    ceiling: { w: 400, h: 120 }, hug: { direction: 'both', maxWidth: 400 },
  });
  const rotRight = localeRow({
    id: 'rot-right', overflow: false, rotated: true,
    ceiling: { w: 400, h: 120 }, hug: { direction: 'both', maxWidth: 400 },
  });
  const locale = makeLocale([unrotated, rotLeft, rotRight]);
  const observations = [{ end: 'mobile', width: 375, height: 667, state: 'modal', rows: [unrotated, rotLeft, rotRight] }];
  const broken = planAdjustments(locale, observations, 0);
  assert.ok(broken.some((row) => row.id === 'copy-unrotated'), '未旋转溢出行应进入 broken');
  const rules = [...locale.rules];
  const unrotatedRule = rules.find((rule) => rule.includes('#copy-unrotated'));
  assert.ok(unrotatedRule, '未旋转节点应获得 box-grow 规则');
  assert.match(unrotatedRule, /width:calc\(var\(--width\)/, '未旋转节点应写 width box-grow');
  assert.match(unrotatedRule, /margin-left:calc\(var\(--margin-left(?:,\s*0px)?\)/, '未旋转居中节点应写 margin-left 补偿');
  for (const id of ['rot-left', 'rot-right']) {
    assert.equal(rules.some((rule) => rule.includes('#' + id)), false, `旋转节点 ${id} 绝不能被写任何 box-grow 规则`);
  }
  assert.equal(rules.some((rule) => /#rot-(left|right)[^{]*\{[^}]*(width|height|margin-left)/.test(rule)), false,
    '规则集不得含旋转节点的 width/height/margin-left');
});

test('issue #357 planAdjustments：仅旋转节点溢出时跳过 box-grow，按 semantic-wrap→letter-spacing→font-scale 推进并最终抛错', () => {
  const rot = localeRow({
    id: 'rot-only', overflow: true, overflowW: true, rotated: true,
    ceiling: { w: 400, h: 120 }, hug: { direction: 'both', maxWidth: 400 },
  });
  const locale = makeLocale([rot]);
  const observations = [{ end: 'mobile', width: 375, height: 667, state: 'modal', rows: [rot] }];

  planAdjustments(locale, observations, 0);
  let rules = [...locale.rules];
  assert.equal(rules.some((rule) => /#rot-only[^{]*\{[^}]*(width|height|margin-left)/.test(rule)), false,
    '仅旋转节点溢出也不得走 box-grow 写 width/height/margin-left');
  assert.ok(rules.some((rule) => rule.includes('#rot-only') && rule.includes('white-space:pre-wrap')),
    '第一步应直接进入 semantic-wrap');
  assert.equal(locale.lists.adjustments.at(-1)?.kind, 'semantic-wrap');

  planAdjustments(locale, observations, 1);
  rules = [...locale.rules];
  assert.ok(rules.some((rule) => rule.includes('#rot-only') && rule.includes('letter-spacing')),
    '第二步应进入 letter-spacing');
  assert.equal(locale.lists.adjustments.at(-1)?.kind, 'letter-spacing');

  planAdjustments(locale, observations, 2);
  rules = [...locale.rules];
  assert.ok(rules.some((rule) => rule.includes('#rot-only') && rule.includes('font-size')),
    '第三步应进入 font-scale');
  assert.equal(locale.lists.adjustments.at(-1)?.kind, 'font-scale');

  assert.throws(() => planAdjustments(locale, observations, 3), /排版适配链四步用尽仍溢出/,
    '四步耗尽仍溢出必须抛错拦截');
});

// 走真实 prepareLocale 的纯 Node 集成：自身旋转 / owner 旋转实例内 copy / 未旋转 copy。
test('issue #357 prepareLocale：旋转 copy 与 owner 旋转的实例内 copy 均无 ceiling/hug 且标 rotated', () => {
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
  const makeNode = (id, extra = {}) => ({
    id, name: id, type: 'TEXT', role: 'copy', status: 'determined', scope: 'page',
    parentId: 'sec', ancestorIds: ['sec'], box: { x: 0, y: 0, w: 400, h: 100 },
    parentBox: { x: 0, y: 0, w: 400, h: 100 }, pageBox: { x: 0, y: 0, w: 400, h: 100 },
    renderBox: { x: 0, y: 0, w: 50, h: 70 }, rotation: 0,
    layout: { layoutSizingHorizontal: 'HUG', layoutSizingVertical: 'HUG', maxWidth: 800 },
    text: { ...text }, ...extra,
  });
  const sec = {
    id: 'sec', name: 'sec', type: 'FRAME', scope: 'page', parentId: null,
    box: { x: 0, y: 0, w: 1200, h: 800 },
    layout: { layoutSizingHorizontal: 'FIXED', layoutSizingVertical: 'FIXED' },
  };
  const plain = makeNode('copy-plain');
  const rotated = makeNode('copy-rot', { rotation: -0.782066 });
  const instanceOwner = {
    id: 'inst1', name: 'inst1', type: 'INSTANCE', scope: 'page', parentId: 'sec', ancestorIds: ['sec'],
    box: { x: 0, y: 0, w: 400, h: 100 }, rotation: -0.782066, layout: {},
  };
  // 实例内母版 copy：自身 rotation=0，ancestorIds 不含 inst1；只有 owner 节点旋转。
  const instanceCopy = makeNode('Iinst1;master1', { rotation: 0, ancestorIds: ['sec'], parentId: 'sec' });
  // variant 面板 trace：component-set 母版 copy 自身 rotation=0，页面 owner 通过
  // panelOwnerDomId 关联到旋转的页面节点 owner-inst。
  const panelOwner = {
    id: 'owner-inst', name: 'owner-inst', type: 'INSTANCE', scope: 'page', parentId: 'sec', ancestorIds: ['sec'],
    box: { x: 0, y: 0, w: 400, h: 100 }, rotation: -0.782066, layout: {},
  };
  const masterCopy = makeNode('masterText', { rotation: 0, ancestorIds: ['sec'], parentId: 'sec' });
  const inventory = { nodes: [sec, plain, rotated, instanceOwner, instanceCopy, panelOwner, masterCopy], relations: [], attachments: {} };
  const traces = [
    { end: 'pc', nodeId: 'copy-plain', domId: 'copy-plain', role: 'copy', module: 'sec', text: 'A' },
    { end: 'pc', nodeId: 'copy-rot', domId: 'copy-rot', role: 'copy', module: 'sec', text: 'A' },
    { end: 'pc', nodeId: 'Iinst1;master1', domId: 'copy-inst', role: 'copy', module: 'sec', text: 'A' },
    { end: 'pc', nodeId: 'owner-inst', domId: 'owner-dom', role: 'btn', module: 'sec' },
    { end: 'pc', nodeId: 'masterText', domId: 'copy-master', role: 'copy', module: 'sec', text: 'A',
      panelOwnerDomId: 'owner-dom' },
  ];
  const fonts = {
    faces: [{
      key: 'Instance Probe/400',
      locations: traces.map((trace) => ({ end: trace.end, nodeId: trace.nodeId })),
      langs: { cn: { resource: 'base', digest: baseSha }, en: { resource: 'target', digest: targetSha } },
    }],
    resources: {
      base: resource('resources/fonts/base.ttf', baseSha),
      target: resource('resources/fonts/target.ttf', targetSha),
    },
  };
  const b3 = {
    payloads: new Map([
      [PACK_FILES.fonts, JSON.stringify(fonts)],
      [PACK_FILES.translations, JSON.stringify({
        matched: traces.map((trace) => ({ end: trace.end, nodeId: trace.nodeId, characters: 'A', byLang: { en: 'A' } })),
        pending: [],
      })],
      [PACK_FILES.assets, JSON.stringify({ assets: [], retained: [] })],
      [endFile('pc'), JSON.stringify({ inventory })],
      ['resources/fonts/base.ttf', baseBytes],
      ['resources/fonts/target.ttf', targetBytes],
    ]),
  };
  const meta = { ends: ['pc'], baseLanguage: 'cn', nodes: traces };
  const locale = prepareLocale({
    b3, meta, lang: 'en', runtimeSource: "const m={en:['A','A']};", originalCss: '', scopeLanguages: ['cn', 'en'],
  });
  const byDomId = new Map(locale.rows.map((row) => [row.id, row]));
  const plainRow = byDomId.get('copy-plain');
  const rotatedRow = byDomId.get('copy-rot');
  const instanceRow = byDomId.get('copy-inst');
  const masterRow = byDomId.get('copy-master');
  assert.ok(plainRow && rotatedRow && instanceRow && masterRow, '四条 copy 行都应产出');
  assert.ok(plainRow.ceiling, '未旋转 copy 应正常产出 ceiling');
  assert.ok(plainRow.hug, '未旋转 copy 应正常产出 hug');
  assert.ok(!plainRow.rotated, '未旋转 copy 的 rotated 应为 falsy');
  for (const [name, row] of [
    ['自身旋转 copy', rotatedRow],
    ['owner 旋转实例 copy', instanceRow],
    ['panelOwnerDomId 指向旋转 owner 的组件集母版 copy', masterRow],
  ]) {
    assert.equal(row.rotated, true, name + ' 应标 rotated:true');
    assert.equal(row.ceiling, undefined, name + ' ceiling 必须严格 undefined');
    assert.equal(row.hug, undefined, name + ' hug 必须严格 undefined');
  }
});

// ── Chromium 真实浏览器隔离正反例 ───────────────────────────────────────

function makePage({ longRotated = false, includeUnrotated = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'issue357-'));
  const rotText = longRotated ? 'AAAAAAAAAAAAAAAAAAAAAAAAAAAA' : 'AB';
  const unrotatedHtml = includeUnrotated
    ? '<div id="copy-unrotated">Wide copy text</div>'
    : '';
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<link rel="icon" href="data:,">
<link rel="stylesheet" href="locales.css">
<style>
[hidden]{display:none!important}
html{font-size:calc(100vw / 3.75)}
html,body{margin:0;font-family:sans-serif}
.screen{position:relative;width:100vw;height:100vh;overflow:hidden}
#copy-unrotated{--width:0.5rem;--height:0.15rem;--margin-left:0rem;
  position:absolute;left:0.3rem;top:0.5rem;width:var(--width);height:var(--height);margin:0;
  --font-size:0.12rem;font-size:0.12rem;line-height:1.2;color:#000;white-space:nowrap;overflow:visible}
.rot{--width:0.495rem;--height:0.15rem;--margin-left:0rem;
  position:absolute;left:var(--left);top:var(--top);width:var(--width);height:var(--height);margin:0;
  --font-size:0.12rem;font-size:0.12rem;line-height:1;color:#000;white-space:nowrap;overflow:visible;
  transform-origin:0 0;transform:${ROT_MATRIX}}
#rot-left{--left:0.195rem;--top:1.5rem}
#rot-right{--left:2.435rem;--top:1.5rem}
</style>
</head>
<body>
<div data-device="mobile">
<section class="screen is-current" data-screen="one" id="screen-one">
  ${unrotatedHtml}
  <div id="rot-left" class="rot">${rotText}</div>
  <div id="rot-right" class="rot">${rotText}</div>
</section>
</div>
</body>
</html>`;
  writeFileSync(join(root, 'en.html'), html);
  writeFileSync(join(root, 'locales.css'), '\n');
  const rows = [];
  if (includeUnrotated) {
    rows.push({
      end: 'mobile', id: 'copy-unrotated', untranslated: true, box: { w: 100, h: 30 },
      ceiling: { w: 200, h: 40 }, hug: { direction: 'both', maxWidth: 200 },
      fontPx: 20, designFontPx: 20, fontSource: 40, unit: 0.5,
    });
  }
  for (const id of ['rot-left', 'rot-right']) {
    rows.push({
      end: 'mobile', id, untranslated: true, rotated: true,
      // 旋转 45° 后 AABB：99×30 经 45° 旋转得到约 91.38×91.05，与生产 node.parentBox 同口径。
      box: { w: 91.38, h: 91.05 },
      fontPx: 20, designFontPx: 20, fontSource: 40, unit: 0.5,
    });
  }
  const locale = { lang: 'en', tag: 'en', rows, rules: new Set(), lists: { adjustments: [] } };
  const meta = { ends: ['mobile'] };
  return {
    root, locale, meta,
    writeRules: () => writeFileSync(join(root, 'locales.css'), [...locale.rules].join('\n') + '\n'),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

const rowFacts = (measured, id) => measured
  .map((record) => ({ record, row: record.rows.find((row) => row.id === id) }))
  .filter(({ row }) => row);

test('issue #357 正例：未旋转 copy box-grow 收敛，旋转角标不被推出视口且无 box-grow 规则',
  { skip: skipWithoutPlaywright() }, async () => {
    const fixture = makePage();
    try {
      const { browser } = await launchChromium();
      try {
        const attempt0 = await measureLocale(browser, fixture.root, fixture.locale, fixture.meta);
        for (const { record, row } of rowFacts(attempt0, 'copy-unrotated')) {
          assert.equal(row.overflowW, true, `${record.width}x${record.height} attempt0 未旋转 copy 应真实宽溢出`);
        }
        for (const id of ['rot-left', 'rot-right']) {
          const facts = rowFacts(attempt0, id);
          assert.ok(facts.length > 0, `${id} 应在各视口被测到`);
          for (const { record, row } of facts) {
            assert.equal(row.overflowW, false, `${record.width}x${record.height} attempt0 ${id} 不应溢出`);
            assert.equal(row.overflow, false, `${record.width}x${record.height} attempt0 ${id} 不应标 overflow`);
          }
        }
        const broken = planAdjustments(fixture.locale, attempt0, 0);
        assert.ok(Array.isArray(broken) && broken.some((row) => row.id === 'copy-unrotated'));
        const rules = [...fixture.locale.rules];
        assert.ok(rules.some((rule) => rule.includes('#copy-unrotated') && rule.includes('width:calc(var(--width)')),
          '未旋转 copy 应获得 box-grow width 规则');
        assert.equal(rules.some((rule) => /#rot-(left|right)[^{]*\{[^}]*(width|height|margin-left)/.test(rule)), false,
          '规则集不得含旋转角标的 width/height/margin-left');
        fixture.writeRules();

        const attempt1 = await measureLocale(browser, fixture.root, fixture.locale, fixture.meta);
        for (const { record, row } of rowFacts(attempt1, 'copy-unrotated')) {
          assert.equal(row.overflowW, false, `${record.width}x${record.height} attempt1 未旋转 copy 应收敛`);
          assert.equal(row.overflow, false, `${record.width}x${record.height} attempt1 未旋转 copy 不应 overflow`);
        }
        for (const id of ['rot-left', 'rot-right']) {
          const facts = rowFacts(attempt1, id);
          assert.ok(facts.length > 0, `${id} 应在各视口被测到`);
          for (const { record, row } of facts) {
            assert.equal(row.overflowW, false, `${record.width}x${record.height} attempt1 ${id} 必须保持 0 溢出`);
            assert.equal(row.overflow, false, `${record.width}x${record.height} attempt1 ${id} 不得被推出视口`);
          }
        }
      } finally {
        await browser.close();
      }
    } finally {
      fixture.cleanup();
    }
  });

test('issue #357 反例：45° 旋转角标真实局部超宽仍报 overflowW，四步耗尽必抛错拦截',
  { skip: skipWithoutPlaywright() }, async () => {
    const fixture = makePage({ longRotated: true, includeUnrotated: false });
    try {
      const { browser } = await launchChromium();
      try {
        const measured = await measureLocale(browser, fixture.root, fixture.locale, fixture.meta);
        for (const id of ['rot-left', 'rot-right']) {
          const facts = rowFacts(measured, id);
          assert.ok(facts.length > 0, `${id} 应在各视口被测到`);
          for (const { record, row } of facts) {
            assert.equal(row.overflowW, true,
              `${record.width}x${record.height} 旋转角标真实局部超宽（scrollWidth > clientWidth）必须报 overflowW`);
          }
        }
        let thrown = null;
        for (let round = 0; round < 5 && !thrown; round += 1) {
          let broken = null;
          try {
            broken = planAdjustments(fixture.locale, measured, round);
          } catch (error) {
            thrown = error;
            break;
          }
          assert.ok(Array.isArray(broken) && broken.some((row) => row.overflowW),
            `第 ${round} 轮溢出行应继续交给适配链`);
        }
        assert.ok(thrown, '四步用尽仍溢出必须抛出错误');
        assert.match(thrown.message, /排版适配链四步用尽仍溢出/);
        const rules = [...fixture.locale.rules];
        assert.ok(rules.some((rule) => rule.includes('white-space:pre-wrap')), '链应走过 semantic-wrap');
        assert.ok(rules.some((rule) => rule.includes('letter-spacing')), '链应走过 letter-spacing');
        assert.ok(rules.some((rule) => rule.includes('font-size:calc(var(--font-size)')), '链应走过 font-scale');
      } finally {
        await browser.close();
      }
    } finally {
      fixture.cleanup();
    }
  });
