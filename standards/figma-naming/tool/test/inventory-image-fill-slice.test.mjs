/**
 * Callers: npm test in standards/figma-naming/tool.
 * Locks: 无名 IMAGE 填充叶子与 hot/ 位图热区登记整框 pageBox 切图。
 * 边界：叶子才切；ref/invisible/slice-child 链内不切；带子层的不切。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildInventory } from "../src/inventory.mjs";

const imageFill = { type: "IMAGE", visible: true, scaleMode: "FILL" };
const solidFill = { type: "SOLID", visible: true, color: { r: 1, g: 1, b: 1, a: 1 } };

function page(children) {
  return {
    id: "page", name: "pc", type: "FRAME",
    absoluteBoundingBox: { x: 0, y: 0, width: 3840, height: 2143 },
    children,
  };
}

function rect(id, { fills = [imageFill], children = [], name = "Rectangle", x = 765, y = 1793, w = 3840, h = 2560, visible } = {}) {
  return {
    id, name, type: "RECTANGLE",
    absoluteBoundingBox: { x, y, width: w, height: h },
    fills,
    ...(visible === false ? { visible: false } : {}),
    children,
  };
}

test("真稿左阶段：sec 内无名 IMAGE 填充矩形登记整框 pageBox 切图", () => {
  const sec = {
    id: "sec1", name: "sec/1", type: "FRAME",
    absoluteBoundingBox: { x: 0, y: 0, width: 3840, height: 2143 },
    children: [rect("底图1"), rect("底图2", { h: 2143, x: 765 })],
  };
  const inv = buildInventory(page([sec]), { requestedNodeId: "page" });
  for (const id of ["底图1", "底图2"]) {
    const node = inv.nodes.find((n) => n.id === id);
    assert.equal(node.status, "unknown", id + " 状态保持 unknown（无设计前缀）");
    assert.equal(node.role, null);
    assert.ok(node.sliceExport, id + " 必须有 sliceExport");
    assert.equal(node.sliceExport.format, "png");
    assert.equal(node.sliceExport.scale, 1);
    assert.equal(node.sliceExport.bounds, "render");
    assert.deepEqual(node.sliceExport.box, node.pageBox, "整框切图 box = pageBox");
  }
});

test("真稿左阶段：混合填充（IMAGE + SOLID）同样登记切图（位图无法内联）", () => {
  const sec = {
    id: "sec1", name: "sec/1", type: "FRAME",
    absoluteBoundingBox: { x: 0, y: 0, width: 3840, height: 2143 },
    children: [rect("mix1", { fills: [imageFill, solidFill], name: "Rectangle" })],
  };
  const inv = buildInventory(page([sec]), { requestedNodeId: "page" });
  const node = inv.nodes.find((n) => n.id === "mix1");
  assert.ok(node.sliceExport, "含可见 IMAGE 填充就要切图，不能因为还有 SOLID 就走矢量内联");
});

test("真稿左阶段：切图链内（fixed-asset-child/slice-child）不重复登记", () => {
  const bg = {
    id: "bg1", name: "bg/底", type: "FRAME",
    absoluteBoundingBox: { x: 0, y: 0, width: 3840, height: 2143 },
    children: [rect("inside1")],
  };
  const inv = buildInventory(page([bg]), { requestedNodeId: "page" });
  const inner = inv.nodes.find((n) => n.id === "inside1");
  assert.equal(inner.status, "skipped");
  assert.ok(["fixed-asset-child", "slice-child"].includes(inner.why), "外观由宿主承载");
  assert.ok(!inner.sliceExport, "外观由宿主 bg/ 整图承载，不重复切图");
});

test("真稿左阶段：ref/ 链内与不可见节点不登记切图", () => {
  const ref = {
    id: "ref1", name: "ref/参考", type: "FRAME",
    absoluteBoundingBox: { x: 0, y: 0, width: 100, height: 100 },
    children: [rect("inRef")],
  };
  const hidden = rect("hidden1", { visible: false });
  const inv = buildInventory(page([ref, hidden]), { requestedNodeId: "page" });
  assert.ok(!inv.nodes.find((n) => n.id === "inRef").sliceExport, "ref 链内不切");
  assert.ok(!inv.nodes.find((n) => n.id === "hidden1").sliceExport, "不可见不切");
});

test("真稿左阶段：带可见子层的 IMAGE 填充容器不切图（子层可能被烙进光栅，照旧显式失败路径）", () => {
  const container = {
    id: "frame1", name: "Container", type: "FRAME",
    absoluteBoundingBox: { x: 0, y: 0, width: 100, height: 100 },
    fills: [imageFill],
    children: [{
      id: "text1", name: "文字", type: "TEXT",
      absoluteBoundingBox: { x: 0, y: 0, width: 50, height: 20 },
      characters: "字",
    }],
  };
  const inv = buildInventory(page([container]), { requestedNodeId: "page" });
  const node = inv.nodes.find((n) => n.id === "frame1");
  assert.ok(!node.sliceExport, "带子层的 IMAGE 填充容器不整框切——子层与位图同帧无法分离");
});

test("真稿左阶段：无 IMAGE 填充的无名形状不登记（SOLID 仍可内联，不扩大范围）", () => {
  const sec = {
    id: "sec1", name: "sec/1", type: "FRAME",
    absoluteBoundingBox: { x: 0, y: 0, width: 3840, height: 2143 },
    children: [rect("solid1", { fills: [solidFill] })],
  };
  const inv = buildInventory(page([sec]), { requestedNodeId: "page" });
  const node = inv.nodes.find((n) => n.id === "solid1");
  assert.ok(!node.sliceExport, "纯矢量可画内容不切图，照旧内联");
});

test("复审收口：有名字的 IMAGE 填充叶子不登记切图（走原有显式失败路径）", () => {
  // 设计师自定义命名（非 Figma 默认名）即使无合法前缀，也不能用切图悄悄豁免——
  // A15 的「无名形状」口径就是 Figma 默认名，词表不认的命名照旧显式失败。
  const sec = {
    id: "sec1", name: "sec/1", type: "FRAME",
    absoluteBoundingBox: { x: 0, y: 0, width: 3840, height: 2143 },
    children: [rect("named1", { name: "装饰底图" })],
  };
  const inv = buildInventory(page([sec]), { requestedNodeId: "page" });
  const node = inv.nodes.find((n) => n.id === "named1");
  assert.equal(node.status, "unknown");
  assert.ok(!node.sliceExport, "自定义命名不切图");
});

test("复审收口：未知前缀命名的 IMAGE 填充叶子不登记切图", () => {
  // xyz/装饰 这类「设计师标了但词表不认」的名字必须照旧 fail-visible，
  // 不能被切图路径化解成资产。
  const sec = {
    id: "sec1", name: "sec/1", type: "FRAME",
    absoluteBoundingBox: { x: 0, y: 0, width: 3840, height: 2143 },
    children: [rect("unk1", { name: "xyz/装饰" })],
  };
  const inv = buildInventory(page([sec]), { requestedNodeId: "page" });
  const node = inv.nodes.find((n) => n.id === "unk1");
  assert.ok(!node.sliceExport, "未知前缀命名不切图");
});

test("复审收口：非 NORMAL 混合模式填充不登记切图（合成依赖背景，照旧显式失败）", () => {
  const sec = {
    id: "sec1", name: "sec/1", type: "FRAME",
    absoluteBoundingBox: { x: 0, y: 0, width: 3840, height: 2143 },
    children: [rect("blend1", { fills: [{ ...imageFill, blendMode: "COLOR" }] })],
  };
  const inv = buildInventory(page([sec]), { requestedNodeId: "page" });
  const node = inv.nodes.find((n) => n.id === "blend1");
  assert.ok(!node.sliceExport, "fill blendMode 非 NORMAL 不切图");
});

test("复审收口：节点级混合模式与效果不登记切图", () => {
  const sec = {
    id: "sec1", name: "sec/1", type: "FRAME",
    absoluteBoundingBox: { x: 0, y: 0, width: 3840, height: 2143 },
    children: [
      { ...rect("nb1"), blendMode: "MULTIPLY" },
      { ...rect("ef1"), effects: [{ type: "BACKGROUND_BLUR", visible: true, radius: 12 }] },
      { ...rect("ef2"), effects: [{ type: "DROP_SHADOW", visible: true, color: { r: 0, g: 0, b: 0, a: 0.5 }, offset: { x: 0, y: 4 }, radius: 8 }] },
    ],
  };
  const inv = buildInventory(page([sec]), { requestedNodeId: "page" });
  assert.ok(!inv.nodes.find((n) => n.id === "nb1").sliceExport, "节点 blendMode 不切图");
  assert.ok(!inv.nodes.find((n) => n.id === "ef1").sliceExport, "BACKGROUND_BLUR 不切图");
  assert.ok(!inv.nodes.find((n) => n.id === "ef2").sliceExport, "DROP_SHADOW 不切图——A15 只收纯位图填充");
});

test("复审收口：NORMAL/PASS_THROUGH 混合模式的纯 IMAGE 填充仍登记（不误伤）", () => {
  const sec = {
    id: "sec1", name: "sec/1", type: "FRAME",
    absoluteBoundingBox: { x: 0, y: 0, width: 3840, height: 2143 },
    children: [{ ...rect("ok1"), blendMode: "NORMAL" }, rect("ok2", { fills: [{ ...imageFill, blendMode: "PASS_THROUGH" }] })],
  };
  const inv = buildInventory(page([sec]), { requestedNodeId: "page" });
  assert.ok(inv.nodes.find((n) => n.id === "ok1").sliceExport, "NORMAL 照常切图");
  assert.ok(inv.nodes.find((n) => n.id === "ok2").sliceExport, "PASS_THROUGH 照常切图");
});

function hotExtract(overrides) {
  const hot = { ...rect("target", { name: "hot/target" }), ...overrides };
  return buildInventory(page([hot]), { requestedNodeId: "page" }).nodes.find((n) => n.id === hot.id);
}

test("A14: hot image slices preserve click semantics and require safe leaf artwork", () => {
  const extract = hotExtract;
  for (const fills of [[imageFill], [solidFill, imageFill, { type: "VIDEO", visible: false }]]) {
    const node = extract({ fills });
    assert.equal(node.role, "hot");
    assert.equal(node.behavior, "click");
    assert.deepEqual(node.sliceExport.box, node.pageBox);
    assert.equal(node.sliceExport.format, "png");
  }
  for (const overrides of [
    { fills: [] }, { fills: [solidFill] }, { fills: [{ type: "GRADIENT_LINEAR" }] },
    { fills: [{ ...imageFill, visible: false }] }, { children: [rect("child")] },
    { blendMode: "MULTIPLY" }, { fills: [{ ...imageFill, blendMode: "SCREEN" }] },
    { effects: [{ type: "DROP_SHADOW" }] },
    ...["VIDEO", "GRADIENT_ANGULAR", "GRADIENT_DIAMOND"].map((type) => ({ fills: [imageFill, { type }] })),
  ]) assert.ok(!extract(overrides).sliceExport, JSON.stringify(overrides));
});

test("A14: hot image slices allow PASS_THROUGH blend and ignore hidden effects", () => {
  for (const overrides of [
    { blendMode: "PASS_THROUGH" },
    { effects: [{ type: "DROP_SHADOW", visible: false }] },
  ]) {
    const node = hotExtract(overrides);
    assert.ok(node.sliceExport, JSON.stringify(overrides));
    assert.deepEqual(node.sliceExport.box, node.pageBox);
  }
});

test("A14: hot image slices allow INSIDE stroke and reject CENTER/OUTSIDE", () => {
  const stroke = { type: "SOLID", visible: true, color: { r: 1, g: 1, b: 1, a: 1 } };
  const inside = hotExtract({ strokeWeight: 2, strokeAlign: "INSIDE", strokes: [stroke] });
  assert.ok(inside.sliceExport, "INSIDE 可见描边放行");
  assert.deepEqual(inside.sliceExport.box, inside.pageBox);
  for (const strokeAlign of ["CENTER", "OUTSIDE"]) {
    const node = hotExtract({ strokeWeight: 2, strokeAlign, strokes: [stroke] });
    assert.ok(!node.sliceExport, strokeAlign + " 描边不登记 sliceExport");
  }
});

test("A14: hot image slices ignore hidden or transparent strokes", () => {
  const stroke = { type: "SOLID", visible: true, color: { r: 1, g: 1, b: 1, a: 1 } };
  for (const hidden of [
    { ...stroke, visible: false },
    { ...stroke, opacity: 0 },
    { ...stroke, color: { r: 1, g: 1, b: 1, a: 0 } },
  ]) {
    const node = hotExtract({ strokeWeight: 2, strokeAlign: "CENTER", strokes: [hidden] });
    assert.ok(node.sliceExport, JSON.stringify(hidden));
    assert.equal(node.style?.strokeColor, undefined, "隐藏描边不写入 style.strokeColor");
  }
});

test("A14: hot image slices reject CENTER when a later stroke is visible", () => {
  const hidden = { type: "SOLID", visible: false, color: { r: 1, g: 1, b: 1, a: 1 } };
  const visible = { type: "SOLID", visible: true, color: { r: 1, g: 1, b: 1, a: 1 } };
  const node = hotExtract({ strokeWeight: 2, strokeAlign: "CENTER", strokes: [hidden, visible] });
  assert.ok(!node.sliceExport, "任一可见描边非 INSIDE 即不切图");
});

test("A14: hot image slices reject visible non-SOLID CENTER strokes", () => {
  const gradient = { type: "GRADIENT_LINEAR", visible: true, gradientStops: [] };
  const node = hotExtract({ strokeWeight: 2, strokeAlign: "CENTER", strokes: [gradient] });
  assert.ok(!node.sliceExport, "可见非 SOLID 描边走显式失败路径");
});
