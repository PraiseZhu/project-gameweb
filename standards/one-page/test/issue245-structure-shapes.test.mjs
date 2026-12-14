import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildPage, vectorUnrenderable } from '../src/c-page-render.mjs';

// issue #245：结构容器（list/、grp/、fix/ 等）里可见的无名简单图形（实心/渐变矩形、
// 矢量、布尔）按设计内联画出并参与自动布局位置；不可渲染显式失败；可见但未渲染的
// 节点由 C2 覆盖核验炸出来，不再静默丢。

const rect = (x, y, w, h) => ({ x, y, w, h });
const font = { sha256: '9'.repeat(64), faces: ['Face/400'], path: 'css/font/' + '9'.repeat(64) + '.woff2' };
const fonts = { resources: { face: { digest: 'sha256:' + font.sha256, axes: { wght: { min: 100, max: 900 } } } } };

function node(id, type, role, parentId, box, extra = {}) {
  return {
    id, type, role, name: extra.name ?? (role ? role + '/x' : 'Rectangle 84217'), status: extra.status ?? (role ? 'determined' : 'skipped'),
    scope: 'page', parentId, box, parentBox: box, pageBox: box, ancestorIds: extra.ancestorIds ?? [],
    why: extra.why ?? (role ? undefined : 'art-fragment'),
    ...extra,
  };
}

function fixture(children, extraNodes = []) {
  const screen = node('s1', 'FRAME', 'sec', null, rect(0, 0, 750, 1624), { name: 'sec/1', label: '1' });
  const nav = node('fix1', 'INSTANCE', 'fix', 's1', rect(0, 0, 750, 80), { name: 'fix/顶部导航栏', layout: { layoutMode: 'HORIZONTAL' } });
  const list = node('list1', 'FRAME', 'list', 'fix1', rect(100, 10, 500, 60), { name: 'list/顶部导航按钮', layout: { layoutMode: 'HORIZONTAL' } });
  const nodes = [screen, nav, list, ...children, ...extraNodes];
  for (const item of nodes) {
    if (!item.ancestorIds.length) {
      item.ancestorIds = [];
      for (let current = item; current.parentId;) {
        item.ancestorIds.push(current.parentId);
        current = nodes.find(({ id }) => id === current.parentId);
        if (!current) break;
      }
    }
  }
  return { nodes, attachments: {}, fonts, relations: [] };
}

function build(inv) {
  return buildPage({ baseLanguage: 'cn', ends: ['mobile'], manifest: { fonts: [font], assets: [] }, pairing: {}, inventories: { mobile: inv } });
}

const GRADIENT_FILL = { fills: [{ type: 'GRADIENT_LINEAR', blendMode: 'NORMAL',
  gradientHandlePositions: [{ x: 0.5, y: 0 }, { x: 0.5, y: 1 }],
  gradientStops: [{ color: { r: 1, g: 1, b: 1, a: 1 }, position: 0 }, { color: { r: 0.79, g: 0.76, b: 0.72, a: 1 }, position: 1 }] }] };

test('issue #245：list/ 里的渐变分隔线矩形按设计内联画出，参与布局', () => {
  const sep = node('sep1', 'RECTANGLE', null, 'list1', rect(200, 10, 2, 60), { style: GRADIENT_FILL });
  const built = build(fixture([sep]));
  const html = built.files['cn.html'];
  assert.match(html, /<svg class="art rect-art"/, '分隔线内联成 rect-art');
  assert.match(html, /linearGradient/, '渐变填充保留');
  const row = built.trace.nodes.find((entry) => entry.nodeId === 'sep1');
  assert.ok(row?.shapeArt, '分隔线有 shapeArt trace 行');
  assert.ok(html.includes('id="' + row.domId + '"'), 'span 带 domId 供 C3 核验');
});

test('issue #245：stroke-only 退化装饰线（无 fillGeometry）合成路径画出', () => {
  const line = node('line1', 'VECTOR', null, 'list1', rect(0, 60, 691, 0.0001), {
    localSize: { w: 691, h: 0.0001 },
    style: { strokeWeight: 0.93, strokeColor: { r: 1, g: 0.96, b: 0.93, a: 1 } },
    fillGeometry: [],
  });
  const built = build(fixture([line]));
  const html = built.files['cn.html'];
  assert.match(html, /<svg class="art vector-art"/, '装饰线内联成 vector-art');
  assert.match(html, /stroke-width="0.93"/, '描边宽度照设计');
});

test('issue #245 附则：纯描边斜线矢量用 strokeGeometry 轮廓按描边色填充画出', () => {
  // 勾选框对勾（真稿 1944:12034）：fillGeometry 为空、strokeGeometry 有展开后的
  // 描边轮廓路径——轮廓已含描边宽度，按 strokeColor 填充输出，不再叠加 stroke。
  const tick = node('tick1', 'VECTOR', null, 'list1', rect(10, 10, 24, 18), {
    localSize: { w: 24, h: 18 },
    // 颜色照真稿快照的实际值 #EFD8CD（rgba 239,216,205）——不是 #EFE0CD。
    style: { strokeWeight: 3.6, strokeColor: { r: 0.9372549, g: 0.8470588, b: 0.8039216, a: 1 } },
    fillGeometry: [],
    strokeGeometry: [{ path: 'M8.96041 24.9333L2.13333 18.1062L0 20.2396L8.96041 29.2L24 14.1604L21.8667 12.0271Z', windingRule: 'NONZERO' }],
  });
  const html = build(fixture([tick])).files['cn.html'];
  assert.match(html, /<svg class="art vector-art"/, '斜线内联成 vector-art');
  const path = html.match(/<path[^>]*d="(M8\.96041[^"]*)"([^>]*)>/);
  assert.ok(path, '轮廓路径如实输出');
  assert.match(path[2], /fill="rgba\(239,216,205,1\)"/, '按描边色 #EFD8CD 填充');
  assert.ok(!/stroke=/.test(path[2]), '轮廓路径不再叠加 stroke');
  assert.equal(vectorUnrenderable(tick), false, '有 strokeGeometry 的纯描边矢量不算不可渲染');
});

test('issue #245 附则：纯描边矢量连 strokeGeometry 也没有时显式失败（非退化线）', () => {
  const bare = node('bare1', 'VECTOR', null, 'list1', rect(10, 10, 24, 18), {
    localSize: { w: 24, h: 18 },
    style: { strokeWeight: 3.6, strokeColor: { r: 1, g: 1, b: 1, a: 1 } },
    fillGeometry: [], strokeGeometry: [],
  });
  assert.throws(() => build(fixture([bare])), /无法内联渲染/);
});

test('issue #245：旋转的退化线不支持，显式失败不静默丢', () => {
  const line = node('line1', 'VECTOR', null, 'list1', rect(0, 60, 100, 0.0001), {
    localSize: { w: 100, h: 0.0001 },
    rotation: 45,
    style: { strokeWeight: 1, strokeColor: { r: 1, g: 1, b: 1, a: 1 } },
    fillGeometry: [],
  });
  assert.throws(() => build(fixture([line])), /无法内联渲染/);
});

test('issue #245：IMAGE 填充的无名形状在非栅格化容器里显式失败', () => {
  const bad = node('img1', 'RECTANGLE', null, 'list1', rect(0, 0, 20, 20), {
    status: 'unknown',
    style: { fills: [{ type: 'IMAGE', blendMode: 'NORMAL' }] },
  });
  assert.throws(() => build(fixture([bad])), /无法内联渲染|覆盖核验失败/);
});

test('issue #245/#243 附则：未旋转的 FRAME 容器带简单实心填充按设计内联画出', () => {
  // hot/ 视频播放框在稿上可能是 FRAME 而非 RECTANGLE：简单实心/渐变填充或描边
  // 的未旋转容器与矩形同一口径内联，不再误报无法渲染。
  const paintedFrame = node('pf1', 'FRAME', null, 'list1', rect(0, 0, 50, 50), {
    style: { fills: [{ type: 'SOLID', color: { r: 1, g: 0, b: 0, a: 1 } }], strokeWeight: 2, strokeColor: { r: 1, g: 1, b: 1, a: 1 }, strokeAlign: 'INSIDE' },
  });
  const html = build(fixture([paintedFrame])).files['cn.html'];
  assert.match(html, /fill="rgba\(255,0,0,1\)"/, 'FRAME 填充内联');
  assert.match(html, /stroke-width="4"/, 'INSIDE 描边加宽裁切');
});

test('issue #245：覆盖核验——绕过渲染的可见绘制节点被炸出来', () => {
  // 旋转容器带可见填充：rect 画法不支持旋转，必须显式失败不静默丢。
  const rotatedFrame = node('pf1', 'FRAME', null, 'list1', rect(0, 0, 50, 50), {
    rotation: 30,
    style: { fills: [{ type: 'SOLID', color: { r: 1, g: 0, b: 0, a: 1 } }] },
  });
  assert.throws(() => build(fixture([rotatedFrame])), /无法内联渲染/);
});

test('issue #245：零面积节点（Figma null bounds）不算丢内容', () => {
  const degenerate = node('deg1', 'BOOLEAN_OPERATION', null, 'list1', { x: 0, y: 0, w: 0, h: 0 }, {
    box: null, parentBox: undefined, pageBox: undefined,
    style: { fills: [{ type: 'SOLID', color: { r: 1, g: 1, b: 1, a: 1 } }] },
  });
  // 不炸：null bounds 的退化 boolean 在稿上无可见像素
  build(fixture([degenerate]));
});

test('issue #245：栅格化宿主（asset）内部的形状不内联也不报', () => {
  const inner = node('inner1', 'RECTANGLE', null, 'list1', rect(0, 0, 20, 20), {
    style: { fills: [{ type: 'SOLID', color: { r: 1, g: 0, b: 0, a: 1 } }] },
  });
  const inv = fixture([inner]);
  // list1 自己整颗栅格化（宿主 asset）——内部原语由 PNG 承载
  const built = buildPage({ baseLanguage: 'cn', ends: ['mobile'],
    manifest: { fonts: [font], assets: [{ end: 'mobile', nodeId: 'list1', path: 'assets/x.webp', box: rect(100, 10, 500, 60), width: 500, height: 60 }] },
    pairing: {}, inventories: { mobile: inv } });
  assert.ok(!built.files['cn.html'].includes('rect-art'), '栅格化宿主内部不内联');
});
