import { test } from "node:test";
import assert from "node:assert/strict";
import { buildInventory } from "../src/inventory.mjs";

function node(id, type, name, children = [], extra = {}) {
  return {
    id, type, name, children,
    absoluteBoundingBox: extra.box || { x: 0, y: 0, width: 80, height: 40 },
    ...extra,
  };
}

function checkboxSet() {
  return node("set-check", "COMPONENT_SET", "btn/勾选", [
    node("v-on", "COMPONENT", "Property 1=on", [
      node("v-on-icon", "INSTANCE", "btn/勾选", [], { componentId: "v-on" }),
    ], { componentProperties: { "Property 1": "on" } }),
    node("v-off", "COMPONENT", "Property 1=off", [
      node("v-off-icon", "RECTANGLE", "框"),
    ], { componentProperties: { "Property 1": "off" } }),
  ], {
    componentPropertyDefinitions: {
      "Property 1": { type: "VARIANT", defaultValue: "off", variantOptions: ["on", "off"] },
    },
  });
}

test("页面子树跳过普通容器里嵌套的组件定义，实例和组件集附件仍在", () => {
  const set = checkboxSet();
  const page = node("board", "FRAME", "cn_pc", [
    node("s1", "FRAME", "sec/1", [
      node("use", "INSTANCE", "btn/勾选", [], { componentId: "v-on", box: { x: 0, y: 0, width: 40, height: 40 } }),
    ], { box: { x: 0, y: 0, width: 800, height: 400 } }),
    node("s2", "FRAME", "sec/2", [], { box: { x: 900, y: 0, width: 800, height: 400 } }),
    node("shelf", "FRAME", "组件货架", [set], { box: { x: 0, y: 500, width: 400, height: 200 } }),
    node("grouped", "GROUP", "再包一层", [
      node("inner", "COMPONENT", "btn/单独", [
        node("inner-child", "INSTANCE", "btn/单独", [], { componentId: "inner" }),
      ]),
    ]),
  ], { box: { x: 0, y: 0, width: 1800, height: 800 } });

  const inv = buildInventory(page, { requestedNodeId: "board" });
  const ids = new Set(inv.nodes.map((item) => item.id));
  assert.equal(ids.has("use"), true);
  assert.equal(ids.has("shelf"), true);
  assert.equal(ids.has("grouped"), true);
  for (const hidden of ["set-check", "v-on", "v-off", "v-on-icon", "v-off-icon", "inner", "inner-child"]) {
    assert.equal(ids.has(hidden), false, hidden);
  }
  const attached = inv.attachments.componentSets.find((item) => item.id === "set-check");
  assert.ok(attached, "被页面实例引用的组件集仍要进 attachments");
  assert.ok(attached.variants.some((item) => item.id === "v-on"));
  assert.ok(attached.nodes.some((item) => item.id === "v-on-icon"));
  const relation = inv.relations.find((item) => item.kind === "instance-uses-variant" && item.from?.id === "use");
  assert.equal(relation?.status, "determined");
  assert.equal(relation?.to?.id, "v-on");
  assert.equal(inv.nodes.some((item) => item.scope !== "page"), false);
});
