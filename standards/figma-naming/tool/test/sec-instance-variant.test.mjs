import test from "node:test";
import assert from "node:assert/strict";
import { buildInventory } from "../src/inventory.mjs";
import { compileOnePage } from "../src/onepage/compile.mjs";

const rect = (x, y, width, height) => ({ x, y, width, height });
const solidFill = (r, g, b, a = 1) => [{ type: "SOLID", visible: true, opacity: a, color: { r, g, b, a } }];
const textStyle = (fontSize = 48, fontWeight = 700, fontFamily = "TestSans") => ({
  fontFamily,
  fontWeight,
  fontSize,
  lineHeightPx: Math.round(fontSize * 1.3),
  textAlignHorizontal: "LEFT",
});

function makePhaseComponentSet() {
  return {
    id: "cs:phase",
    name: "sec/1-首屏组件集",
    type: "COMPONENT_SET",
    visible: true,
    absoluteBoundingBox: rect(2400, 0, 1920, 2240),
    componentPropertyDefinitions: {
      phase: {
        type: "VARIANT",
        defaultValue: "phase 1",
        variantOptions: ["phase 1", "phase 1.5"],
      },
    },
    children: [
      {
        id: "comp:phase1",
        name: "phase=phase 1",
        type: "COMPONENT",
        visible: true,
        absoluteBoundingBox: rect(2400, 0, 1920, 1080),
        children: [
          {
            id: "comp:phase1:title",
            name: "title/阶段1标题",
            type: "FRAME",
            visible: true,
            absoluteBoundingBox: rect(2520, 180, 1200, 120),
            children: [
              {
                id: "comp:phase1:text",
                name: "阶段1文案",
                type: "TEXT",
                visible: true,
                characters: "PHASE 1 首屏内容",
                absoluteBoundingBox: rect(2520, 180, 1200, 90),
                fills: solidFill(1, 1, 1),
                style: textStyle(56, 700),
              },
            ],
          },
        ],
      },
      {
        id: "comp:phase15",
        name: "phase=phase 1.5",
        type: "COMPONENT",
        visible: true,
        absoluteBoundingBox: rect(2400, 1160, 1920, 1080),
        children: [
          {
            id: "comp:phase15:title",
            name: "title/阶段1.5标题",
            type: "FRAME",
            visible: true,
            absoluteBoundingBox: rect(2520, 1340, 1200, 120),
            children: [
              {
                id: "comp:phase15:text",
                name: "阶段1.5文案",
                type: "TEXT",
                visible: true,
                characters: "PHASE 1.5 首屏内容",
                absoluteBoundingBox: rect(2520, 1340, 1200, 90),
                fills: solidFill(1, 0.9, 0.6),
                style: textStyle(56, 700),
              },
            ],
          },
        ],
      },
    ],
  };
}

function makePhaseInstanceSec1() {
  return {
    id: "inst:sec1",
    name: "sec/1-首屏@state=phase",
    type: "INSTANCE",
    visible: true,
    componentId: "comp:phase1",
    componentProperties: {
      phase: { type: "VARIANT", value: "phase 1" },
    },
    absoluteBoundingBox: rect(0, 0, 1920, 1080),
    children: [
      {
        id: "Iinst:sec1;comp:phase1:title",
        name: "title/阶段1标题",
        type: "FRAME",
        visible: true,
        absoluteBoundingBox: rect(120, 180, 1200, 120),
        children: [
          {
            id: "Iinst:sec1;comp:phase1:text",
            name: "阶段1文案",
            type: "TEXT",
            visible: true,
            characters: "PHASE 1 首屏内容",
            absoluteBoundingBox: rect(120, 180, 1200, 90),
            fills: solidFill(1, 1, 1),
            style: textStyle(56, 700),
          },
        ],
      },
    ],
  };
}

function makeFrameSec2() {
  return {
    id: "frame:sec2",
    name: "sec/2-次屏",
    type: "FRAME",
    visible: true,
    absoluteBoundingBox: rect(0, 1280, 1920, 1080),
    children: [
      {
        id: "frame:sec2:copy",
        name: "次屏正文",
        type: "TEXT",
        visible: true,
        characters: "普通 FRAME 次屏内容",
        absoluteBoundingBox: rect(120, 1400, 800, 60),
        fills: solidFill(1, 1, 1),
        style: textStyle(32, 400),
      },
    ],
  };
}

function workboardDoc(children) {
  return {
    id: "canvas:root",
    name: "工作台",
    type: "CANVAS",
    children: [
      {
        id: "frame:cn_pc",
        name: "cn_pc",
        type: "FRAME",
        visible: true,
        absoluteBoundingBox: rect(0, 0, 4500, 2600),
        children,
      },
    ],
  };
}

test("buildInventory：仅 INSTANCE sec/1 + COMPONENT_SET 工作区触发 stackedWorkboardLayout 并收录 componentSets", () => {
  const doc = workboardDoc([makePhaseInstanceSec1(), makePhaseComponentSet()]);
  const inv = buildInventory(doc, { requestedNodeId: "frame:cn_pc" });
  assert.equal(inv.ok, true);
  assert.deepEqual(inv.page.pageBox, { x: 0, y: 0, w: 1920, h: 1080 });
  assert.equal(inv.page.resolvedFrom, "requested-is-workboard-page");

  const sec1 = inv.nodes.find((n) => n.id === "inst:sec1");
  assert.equal(sec1?.type, "INSTANCE");
  assert.equal(sec1?.role, "sec");
  assert.deepEqual(sec1?.pageBox, { x: 0, y: 0, w: 1920, h: 1080 });

  assert.equal(inv.attachments.componentSets.length, 1);
  assert.equal(inv.attachments.componentSets[0].id, "cs:phase");
  assert.deepEqual(
    inv.attachments.componentSets[0].variants.map((v) => v.name),
    ["phase=phase 1", "phase=phase 1.5"],
  );
  assert.ok(inv.relations.some((r) => r.kind === "instance-uses-variant" && r.from?.id === "inst:sec1" && r.to?.componentSetId === "cs:phase"));
});

test("buildInventory：INSTANCE sec/1 与 FRAME sec/2 共存时顺序竖排叠页，sec/2 不叠到 y=0", () => {
  const doc = workboardDoc([makePhaseInstanceSec1(), makeFrameSec2(), makePhaseComponentSet()]);
  const inv = buildInventory(doc, { requestedNodeId: "frame:cn_pc" });
  assert.equal(inv.ok, true);
  assert.deepEqual(inv.page.pageBox, { x: 0, y: 0, w: 1920, h: 2160 });

  const sec1 = inv.nodes.find((n) => n.id === "inst:sec1");
  const sec2 = inv.nodes.find((n) => n.id === "frame:sec2");
  const sec2Copy = inv.nodes.find((n) => n.id === "frame:sec2:copy");
  assert.deepEqual(sec1?.pageBox, { x: 0, y: 0, w: 1920, h: 1080 });
  assert.deepEqual(sec2?.pageBox, { x: 0, y: 1080, w: 1920, h: 1080 });
  assert.deepEqual(sec2Copy?.pageBox, { x: 120, y: 1200, w: 800, h: 60 });
});

test("compileOnePage：INSTANCE sec/1@state=phase 正确绑定状态映射且保持双屏叠页尺寸", () => {
  const doc = workboardDoc([makePhaseInstanceSec1(), makeFrameSec2(), makePhaseComponentSet()]);
  const compiled = compileOnePage(doc, {
    requestedNodeId: "frame:cn_pc",
    config: {
      bindings: {
        "node:inst:sec1": {
          state: {
            path: "phase",
            property: "phase",
            values: { "phase 1": "phase 1", "phase 1.5": "phase 1.5" },
          },
        },
      },
    },
  });
  assert.equal(compiled.ok, true);
  assert.equal(compiled.status, "ready");
  assert.deepEqual(compiled.issues, []);
  assert.deepEqual(compiled.page.pageBox, { x: 0, y: 0, w: 1920, h: 2160 });

  const sec1 = compiled.nodes.find((n) => n.id === "inst:sec1");
  assert.equal(sec1?.role, "sec");
  assert.equal(sec1?.bindings?.state?.mapping?.property, "phase");
  assert.deepEqual(sec1?.bindings?.state?.mapping?.values, {
    "phase 1": "phase 1",
    "phase 1.5": "phase 1.5",
  });
  assert.deepEqual(compiled.nodes.find((n) => n.id === "frame:sec2")?.pageBox, { x: 0, y: 1080, w: 1920, h: 1080 });
});
