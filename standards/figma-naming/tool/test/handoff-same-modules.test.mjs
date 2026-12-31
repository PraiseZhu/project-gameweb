import test from "node:test";
import assert from "node:assert/strict";
import { sameModulesOf } from "../src/handoff.mjs";

function page(end, sections = [], roots = []) {
  const pageId = `${end}-page`;
  const nodes = roots.map((node) => ({
    type: "FRAME", status: "determined", role: "grp", parentId: pageId, ...node,
  }));
  sections.forEach(({ number, caption = "内容", modules = [] }, index) => {
    const id = `${end}-section-${index}`;
    nodes.push({
      id, type: "FRAME", status: "determined", role: "sec",
      label: `${number}-${caption}`, parentId: pageId,
    });
    // Two ordinary wrappers distinguish ancestry traversal from checking only the parent.
    nodes.push({ id: `${id}-outer`, type: "FRAME", status: "skipped", parentId: id });
    nodes.push({ id: `${id}-inner`, type: "GROUP", status: "skipped", parentId: `${id}-outer` });
    for (const module of modules) {
      nodes.push({
        type: "FRAME", status: "determined", role: "grp",
        parentId: `${id}-inner`, ...module,
      });
    }
  });
  return { page: { id: pageId }, nodes };
}

const group = (id, label = "奖励说明", extra = {}) => ({ id, label, ...extra });
const pairs = (result) => result.paired.map(({ pcId, mobileId }) => [pcId, mobileId]);

test("sameModules：隔两层普通分组，跨屏同名 grp 按 sec 对应，不按遍历顺序", () => {
  const pc = page("pc", [
    { number: 1, modules: [group("pc-first")] },
    { number: 2, modules: [group("pc-second")] },
  ]);
  const mobile = page("mobile", [
    { number: 2, modules: [group("mobile-second")] },
    { number: 1, modules: [group("mobile-first")] },
  ]);
  const result = sameModulesOf(pc, mobile);
  assert.deepEqual(pairs(result).filter(([id]) => ["pc-first", "pc-second"].includes(id)), [
    ["pc-first", "mobile-first"], ["pc-second", "mobile-second"],
  ]);
  assert.deepEqual(result.ambiguous, []);
  assert.ok(result.paired.some((row) => row.key === "sec/2::grp/奖励说明" && row.role === "grp"));
});

test("sameModules：sec 按编号配对，说明名称可以不同", () => {
  const result = sameModulesOf(
    page("pc", [{ number: 2, caption: "奖励", modules: [group("pc-module")] }]),
    page("mobile", [{ number: 2, caption: "奖励移动版", modules: [group("mobile-module")] }]),
  );
  assert.ok(pairs(result).some(([pcId, mobileId]) => pcId === "pc-section-0" && mobileId === "mobile-section-0"));
  assert.ok(pairs(result).some(([pcId, mobileId]) => pcId === "pc-module" && mobileId === "mobile-module"));
});

test("sameModules：选中的页面根本身是 sec 时，子模块仍必须按屏限定", () => {
  const rootSection = (end, number) => ({
    page: { id: `${end}-root` },
    nodes: [
      { id: `${end}-root`, role: "sec", label: String(number), status: "determined", parentId: null },
      { id: `${end}-module`, role: "grp", label: "奖励说明", status: "determined", parentId: `${end}-root` },
    ],
  });
  assert.equal(sameModulesOf(rootSection("pc", 1), rootSection("mobile", 2)).paired.length, 0);
  assert.ok(pairs(sameModulesOf(rootSection("pc", 2), rootSection("mobile", 2)))
    .some(([pcId, mobileId]) => pcId === "pc-module" && mobileId === "mobile-module"));
});

test("sameModules：同名但属于不同 sec 的模块不能配对", () => {
  const result = sameModulesOf(
    page("pc", [{ number: 1, modules: [group("pc-module")] }]),
    page("mobile", [{ number: 2, modules: [group("mobile-module")] }]),
  );
  assert.equal(result.paired.length, 0);
  assert.ok(result.unmatched.some((row) => row.id === "pc-module" && row.end === "pc-only"));
  assert.ok(result.unmatched.some((row) => row.id === "mobile-module" && row.end === "mobile-only"));
});

test("sameModules：同屏同名的多个候选明确报歧义，不伪装单端", () => {
  const result = sameModulesOf(
    page("pc", [{ number: 2, modules: [group("pc-a"), group("pc-b")] }]),
    page("mobile", [{ number: 2, modules: [group("mobile-one")] }]),
  );
  assert.equal(result.paired.some((row) => row.role === "grp"), false);
  assert.equal(result.unmatched.some((row) => row.id === "pc-a" || row.id === "pc-b" || row.id === "mobile-one"), false);
  const issue = result.ambiguous.find((row) => row.key === "sec/2::grp/奖励说明");
  assert.equal(issue.reason, "duplicate-module");
  assert.deepEqual(issue.pcIds, ["pc-a", "pc-b"]);
  assert.deepEqual(issue.mobileIds, ["mobile-one"]);
});

test("sameModules：屏外固定块仍在页级唯一配对，不能与屏内同名块混配", () => {
  const pc = page("pc", [{ number: 1, modules: [group("pc-in")] }], [
    group("pc-fix", "顶部导航", { role: "fix" }),
    group("pc-out", "屏外说明"),
  ]);
  const mobile = page("mobile", [{ number: 1, modules: [group("mobile-in", "屏外说明")] }], [
    group("mobile-fix", "顶部导航", { role: "fix" }),
    group("mobile-out"),
  ]);
  const result = sameModulesOf(pc, mobile);
  assert.deepEqual(pairs({ paired: result.paired.filter((row) => row.role !== "sec") }), [["pc-fix", "mobile-fix"]]);
});

test("sameModules：同编号 sec 重复时，其下模块也不能擅自配对", () => {
  const result = sameModulesOf(
    page("pc", [
      { number: 2, modules: [group("pc-a", "A")] },
      { number: 2, modules: [group("pc-b", "B")] },
    ]),
    page("mobile", [{ number: 2, modules: [group("mobile-a", "A")] }]),
  );
  assert.equal(result.paired.length, 0);
  assert.ok(result.ambiguous.some((row) => row.pcIds.includes("pc-a") && row.reason === "duplicate-section"));
});

test("sameModules：父链缺失不能降级成屏外配对", () => {
  const pc = page("pc", [], [group("pc-module", "奖励说明", { parentId: "missing" })]);
  const mobile = page("mobile", [], [group("mobile-module")]);
  const result = sameModulesOf(pc, mobile);
  assert.equal(result.paired.length, 0);
  assert.ok(result.ambiguous.some((row) => row.pcIds.includes("pc-module") && row.reason === "missing-parent"));
});

test("sameModules：父链循环明确报告，不死循环或全页匹配", () => {
  const pc = page("pc", [], [group("pc-module", "奖励说明", { parentId: "wrapper" })]);
  pc.nodes.push({ id: "wrapper", type: "FRAME", parentId: "pc-module", status: "skipped" });
  const result = sameModulesOf(pc, page("mobile", [], [group("mobile-module")]));
  assert.equal(result.paired.length, 0);
  assert.ok(result.ambiguous.some((row) => row.reason === "parent-cycle"));
});

test("sameModules：无编号 sec 明确报告，不在全页寻找同名模块", () => {
  const result = sameModulesOf(
    page("pc", [{ number: "未知", modules: [group("pc-module")] }]),
    page("mobile", [{ number: 2, modules: [group("mobile-module")] }]),
  );
  assert.equal(result.paired.length, 0);
  assert.ok(result.ambiguous.some((row) => row.pcIds.includes("pc-module") && row.reason === "invalid-section"));
});

test("sameModules：单端保留实际节点，unknown 不加入配对", () => {
  const pc = page("pc", [{ number: 3, modules: [group("pc-only"), group("unknown", "不确定", { status: "unknown" })] }]);
  const result = sameModulesOf(pc, null);
  assert.equal(result.paired.length, 0);
  assert.ok(result.unmatched.some((row) => row.id === "pc-only"));
  assert.equal(result.unmatched.some((row) => row.id === "unknown"), false);
  assert.deepEqual(result.ambiguous, []);
});

test("sameModules：只交一端不要求消除另一端配对歧义", () => {
  const result = sameModulesOf(null, page("mobile", [{
    number: 2, modules: [group("mobile-a"), group("mobile-b")],
  }]));
  assert.equal(result.paired.length, 0);
  assert.deepEqual(result.ambiguous, []);
  assert.deepEqual(result.unmatched.filter((row) => row.id.startsWith("mobile-") && !row.id.includes("section")).map((row) => row.id), ["mobile-a", "mobile-b"]);
});

test("sameModules：限定 sec 后仍保留入口语言条件，不修改输入节点", () => {
  const pc = page("pc", [{ number: 2, modules: [group("pc-btn", "预约", { role: "btn", langs: ["cn"] })] }]);
  const mobile = page("mobile", [{ number: 2, modules: [group("mobile-btn", "预约", { role: "btn", langs: ["tw"] })] }]);
  const before = JSON.stringify([pc, mobile]);
  const result = sameModulesOf(pc, mobile);
  assert.equal(result.paired.some((row) => row.role === "btn"), false);
  assert.ok(result.unmatched.some((row) => row.id === "pc-btn"));
  assert.ok(result.unmatched.some((row) => row.id === "mobile-btn"));
  assert.equal(JSON.stringify([pc, mobile]), before);
});

test("sameModules：同名按钮 @sec 不同是不同模块，分别跨端配对，不折叠成歧义", () => {
  const pc = page("pc", [{ number: 2, modules: [
    group("pc-btn-first", "奖励入口", { role: "btn", params: { sec: "3" } }),
    group("pc-btn-second", "奖励入口", { role: "btn", params: { sec: "5" } }),
  ] }]);
  const mobile = page("mobile", [{ number: 2, modules: [
    group("mobile-btn-first", "奖励入口", { role: "btn", params: { sec: "3" } }),
    group("mobile-btn-second", "奖励入口", { role: "btn", params: { sec: "5" } }),
  ] }]);
  const result = sameModulesOf(pc, mobile);
  assert.deepEqual(result.ambiguous, []);
  assert.ok(pairs(result).some(([pcId, mobileId]) => pcId === "pc-btn-first" && mobileId === "mobile-btn-first"),
    JSON.stringify(result));
  assert.ok(pairs(result).some(([pcId, mobileId]) => pcId === "pc-btn-second" && mobileId === "mobile-btn-second"),
    JSON.stringify(result));
  const keys = result.paired.map((row) => row.key);
  assert.ok(keys.some((key) => key.includes("btn/奖励入口@sec=3")), JSON.stringify(keys));
  assert.ok(keys.some((key) => key.includes("btn/奖励入口@sec=5")), JSON.stringify(keys));
});

test("sameModules：同名同参数按钮跨端配对；一端多一个参数版本落单端", () => {
  const pc = page("pc", [{ number: 2, modules: [
    group("pc-btn-shared", "奖励入口", { role: "btn", params: { sec: "3" } }),
    group("pc-btn-extra", "奖励入口", { role: "btn", params: { sec: "5" } }),
  ] }]);
  const mobile = page("mobile", [{ number: 2, modules: [
    group("mobile-btn-shared", "奖励入口", { role: "btn", params: { sec: "3" } }),
  ] }]);
  const result = sameModulesOf(pc, mobile);
  assert.deepEqual(result.ambiguous, []);
  assert.ok(pairs(result).some(([pcId, mobileId]) => pcId === "pc-btn-shared" && mobileId === "mobile-btn-shared"));
  assert.ok(result.unmatched.some((row) => row.id === "pc-btn-extra" && row.end === "pc-only"));
});

test("sameModules：@motion 两端不同但 @sec 相同，仍跨端配对（表现参数不进模块身份）", () => {
  const pc = page("pc", [{ number: 2, modules: [
    group("pc-btn", "奖励入口", { role: "btn", params: { sec: "3", motion: "fade" } }),
  ] }]);
  const mobile = page("mobile", [{ number: 2, modules: [
    group("mobile-btn", "奖励入口", { role: "btn", params: { sec: "3", motion: "slide" } }),
  ] }]);
  const result = sameModulesOf(pc, mobile);
  assert.deepEqual(result.ambiguous, []);
  assert.deepEqual(result.unmatched.filter((row) => ["pc-btn", "mobile-btn"].includes(row.id)), [],
    JSON.stringify(result.unmatched));
  assert.ok(pairs(result).some(([pcId, mobileId]) => pcId === "pc-btn" && mobileId === "mobile-btn"),
    JSON.stringify(result));
});

test("sameModules：@link 值含 &/= 与白名单键碰撞时，两个按钮是不同模块", () => {
  const pc = page("pc", [{ number: 2, modules: [
    group("pc-btn-collide", "领奖", { role: "btn", params: { link: "x&sec=2" } }),
    group("pc-btn-plain", "领奖", { role: "btn", params: { link: "x", sec: "2" } }),
  ] }]);
  const mobile = page("mobile", [{ number: 2, modules: [
    group("mobile-btn-collide", "领奖", { role: "btn", params: { link: "x&sec=2" } }),
    group("mobile-btn-plain", "领奖", { role: "btn", params: { link: "x", sec: "2" } }),
  ] }]);
  const result = sameModulesOf(pc, mobile);
  assert.deepEqual(result.ambiguous, [], JSON.stringify(result.ambiguous));
  assert.ok(pairs(result).some(([pcId, mobileId]) => pcId === "pc-btn-collide" && mobileId === "mobile-btn-collide"),
    JSON.stringify(result));
  assert.ok(pairs(result).some(([pcId, mobileId]) => pcId === "pc-btn-plain" && mobileId === "mobile-btn-plain"),
    JSON.stringify(result));
  const keys = result.paired.map((row) => row.key);
  // 两个键必须不同：碰撞键被 percent-encode，裸键保持可读外形。
  const collideKey = keys.find((key) => key.includes("link=x"));
  assert.ok(keys.some((key) => key.includes("link=x%26sec%3D2")), JSON.stringify(keys));
  assert.ok(keys.some((key) => key.includes("link=x&sec=2")), JSON.stringify(keys));
});

test("sameModules：值 percent-encode 后无参关键词剥离正则仍按 @k=v 外形命中", async () => {
  // one-page same-modules.mjs 的剥离正则要求尾参外形保持 @key=value（值不含 @）。
  const { pairEnds } = await import("../../../one-page/src/same-modules.mjs");
  const pc = page("pc", [{ number: 2, modules: [
    group("pc-btn", "领奖", { role: "btn", params: { link: "x&sec=2" } }),
  ] }]);
  const result = pairEnds({
    platform: "pc+mobile", pc, mobile: page("mobile", [{ number: 2, modules: [] }]),
    pairingConfig: { singleEnd: ["btn/领奖"] },
  });
  assert.deepEqual(result.unmatchedDual, [], JSON.stringify(result));
  assert.ok(result.trueSingleEnd.some((row) => row.id === "pc-btn"));
});

test("sameModules：同画板跨命名版本容器的 sec/1 放行并按各自容器配对，不跨版串配", () => {
  const versionDoc = (end, containers) => {
    const pageId = `${end}:page`;
    const nodes = [];
    for (const { id, name, sections } of containers) {
      nodes.push({ id: `${end}:${id}`, name, type: "FRAME", role: null, status: "unknown", parentId: pageId });
      for (const sec of sections) {
        const secId = `${end}:${id}-sec${sec.number}${sec.suffix || ""}`;
        nodes.push({
          id: secId, name: `sec/${sec.number}`, type: "FRAME", role: "sec",
          label: String(sec.number), status: "determined", parentId: `${end}:${id}`,
        });
        for (const mod of sec.modules || []) {
          nodes.push({
            id: `${end}:${id}-${mod.id}`, type: "FRAME", status: "determined",
            role: mod.role || "btn", label: mod.label, parentId: secId,
          });
        }
      }
    }
    return { page: { id: pageId }, nodes };
  };

  const pc = versionDoc("pc", [
    { id: "v1", name: "v1", sections: [{ number: 1, modules: [{ id: "btn", label: "预约" }] }] },
    { id: "v2", name: "v2", sections: [{ number: 1, modules: [{ id: "btn", label: "预约" }] }] },
  ]);
  const mobile = versionDoc("mb", [
    { id: "v1", name: "v1", sections: [{ number: 1, modules: [{ id: "btn", label: "预约" }] }] },
    { id: "v2", name: "v2", sections: [{ number: 1, modules: [{ id: "btn", label: "预约" }] }] },
  ]);
  const result = sameModulesOf(pc, mobile);
  assert.deepEqual(result.ambiguous, [], JSON.stringify(result.ambiguous));
  assert.deepEqual(result.unmatched, [], JSON.stringify(result.unmatched));
  assert.deepEqual(
    result.paired.map((r) => [r.key, r.pcId, r.mobileId]),
    [
      ["v1::sec/1", "pc:v1-sec1", "mb:v1-sec1"],
      ["v1>sec/1::btn/预约", "pc:v1-btn", "mb:v1-btn"],
      ["v2::sec/1", "pc:v2-sec1", "mb:v2-sec1"],
      ["v2>sec/1::btn/预约", "pc:v2-btn", "mb:v2-btn"],
    ],
  );

  // 移动端只有 v1 与 v3 时：v1 正常配对，v2 落 pc-only，v3 落 mobile-only，绝不跨版串配
  const mobilePartial = versionDoc("mb", [
    { id: "v1", name: "v1", sections: [{ number: 1 }] },
    { id: "v3", name: "v3", sections: [{ number: 1 }] },
  ]);
  const partial = sameModulesOf(pc, mobilePartial);
  assert.deepEqual(partial.ambiguous, [], JSON.stringify(partial.ambiguous));
  assert.deepEqual(pairs(partial), [["pc:v1-sec1", "mb:v1-sec1"]]);
  assert.ok(partial.unmatched.some((r) => r.key === "v2::sec/1" && r.end === "pc-only" && r.id === "pc:v2-sec1"));
  assert.ok(partial.unmatched.some((r) => r.key === "v3::sec/1" && r.end === "mobile-only" && r.id === "mb:v3-sec1"));
});

test("sameModules：无同号分屏但分屏落在不同普通外框内时，不启用容器前缀，两端正常配对（B1 回归）", () => {
  const pc = {
    page: { id: "pc:page" },
    nodes: [
      { id: "pc:f1", name: "Frame 1", type: "FRAME", role: null, status: "skipped", parentId: "pc:page" },
      { id: "pc:sec1", name: "sec/1-首屏", type: "FRAME", role: "sec", label: "1-首屏", status: "determined", parentId: "pc:f1" },
      { id: "pc:btn1", name: "btn/预约", type: "FRAME", role: "btn", label: "预约", status: "determined", parentId: "pc:sec1" },
      { id: "pc:f2", name: "Frame 2", type: "FRAME", role: null, status: "skipped", parentId: "pc:page" },
      { id: "pc:sec2", name: "sec/2-次屏", type: "FRAME", role: "sec", label: "2-次屏", status: "determined", parentId: "pc:f2" },
      { id: "pc:btn2", name: "btn/领奖", type: "FRAME", role: "btn", label: "领奖", status: "determined", parentId: "pc:sec2" },
    ],
  };
  const mobile = page("mobile", [
    { number: 1, modules: [group("mb-btn1", "预约", { role: "btn" })] },
    { number: 2, modules: [group("mb-btn2", "领奖", { role: "btn" })] },
  ]);
  const result = sameModulesOf(pc, mobile);
  assert.deepEqual(result.ambiguous, [], JSON.stringify(result.ambiguous));
  assert.deepEqual(result.unmatched, [], JSON.stringify(result.unmatched));
  assert.ok(result.paired.some((r) => r.key === "sec/1" && r.pcId === "pc:sec1" && r.mobileId === "mobile-section-0"));
  assert.ok(result.paired.some((r) => r.key === "sec/2" && r.pcId === "pc:sec2" && r.mobileId === "mobile-section-1"));
  assert.ok(result.paired.some((r) => r.key === "sec/1::btn/预约" && r.pcId === "pc:btn1" && r.mobileId === "mb-btn1"));
  assert.ok(result.paired.some((r) => r.key === "sec/2::btn/领奖" && r.pcId === "pc:btn2" && r.mobileId === "mb-btn2"));
});

test("sameModules：同一父容器内重号分屏（含同名版本容器）仍报 duplicate-section", () => {
  const pcSameContainer = {
    page: { id: "pc:page" },
    nodes: [
      { id: "pc:v1", name: "v1", type: "FRAME", role: null, status: "unknown", parentId: "pc:page" },
      { id: "pc:sec1-a", name: "sec/1-A", type: "FRAME", role: "sec", label: "1-A", status: "determined", parentId: "pc:v1" },
      { id: "pc:sec1-b", name: "sec/1-B", type: "FRAME", role: "sec", label: "1-B", status: "determined", parentId: "pc:v1" },
      { id: "pc:v2", name: "v2", type: "FRAME", role: null, status: "unknown", parentId: "pc:page" },
      { id: "pc:sec1-v2", name: "sec/1", type: "FRAME", role: "sec", label: "1", status: "determined", parentId: "pc:v2" },
    ],
  };
  const mb = {
    page: { id: "mb:page" },
    nodes: [
      { id: "mb:v1", name: "v1", type: "FRAME", role: null, status: "unknown", parentId: "mb:page" },
      { id: "mb:sec1-v1", name: "sec/1", type: "FRAME", role: "sec", label: "1", status: "determined", parentId: "mb:v1" },
      { id: "mb:v2", name: "v2", type: "FRAME", role: null, status: "unknown", parentId: "mb:page" },
      { id: "mb:sec1-v2", name: "sec/1", type: "FRAME", role: "sec", label: "1", status: "determined", parentId: "mb:v2" },
    ],
  };
  const res = sameModulesOf(pcSameContainer, mb);
  assert.ok(res.ambiguous.some((r) => r.key === "v1::sec/1" && r.reason === "duplicate-section" && r.pcIds.includes("pc:sec1-a") && r.pcIds.includes("pc:sec1-b")));
  assert.ok(res.paired.some((r) => r.key === "v2::sec/1" && r.pcId === "pc:sec1-v2" && r.mobileId === "mb:sec1-v2"));

  // 两个不同 id 但同名的父容器（都叫 v1）下各有 sec/1，同样必须报 duplicate-section
  const pcSameName = {
    page: { id: "pc:page" },
    nodes: [
      { id: "pc:v1-first", name: "v1", type: "FRAME", role: null, status: "unknown", parentId: "pc:page" },
      { id: "pc:sec1-1", name: "sec/1", type: "FRAME", role: "sec", label: "1", status: "determined", parentId: "pc:v1-first" },
      { id: "pc:v1-second", name: "v1", type: "FRAME", role: null, status: "unknown", parentId: "pc:page" },
      { id: "pc:sec1-2", name: "sec/1", type: "FRAME", role: "sec", label: "1", status: "determined", parentId: "pc:v1-second" },
    ],
  };
  const resSameName = sameModulesOf(pcSameName, null);
  assert.ok(resSameName.ambiguous.some((r) => r.reason === "duplicate-section" && r.pcIds.length === 2));
});

test("sameModules：同屏跨 determined 语义父容器（忽略 skipped 包装层）的同名模块二阶段消歧并按容器路径配对", () => {
  const semanticDoc = (end, withWrappers) => {
    const pageId = `${end}:page`;
    const nodes = [
      { id: `${end}:sec1`, name: "sec/1", type: "FRAME", role: "sec", label: "1", status: "determined", parentId: pageId },
      { id: `${end}:grp1`, name: "grp/阶段1", type: "FRAME", role: "grp", label: "阶段1", status: "determined", parentId: `${end}:sec1` },
      { id: `${end}:grp2`, name: "grp/阶段2", type: "FRAME", role: "grp", label: "阶段2", status: "determined", parentId: `${end}:sec1` },
    ];
    if (withWrappers) {
      nodes.push({ id: `${end}:wrap1`, name: "Frame 1", type: "FRAME", status: "skipped", parentId: `${end}:grp1` });
      nodes.push({ id: `${end}:btn1`, name: "btn/预约", type: "FRAME", role: "btn", label: "预约", status: "determined", parentId: `${end}:wrap1` });
    } else {
      nodes.push({ id: `${end}:btn1`, name: "btn/预约", type: "FRAME", role: "btn", label: "预约", status: "determined", parentId: `${end}:grp1` });
    }
    nodes.push({ id: `${end}:btn2`, name: "btn/预约", type: "FRAME", role: "btn", label: "预约", status: "determined", parentId: `${end}:grp2` });
    return { page: { id: pageId }, nodes };
  };

  const result = sameModulesOf(semanticDoc("pc", true), semanticDoc("mb", false));
  assert.deepEqual(result.ambiguous, [], JSON.stringify(result.ambiguous));
  assert.deepEqual(result.unmatched, [], JSON.stringify(result.unmatched));
  assert.ok(result.paired.some((r) => r.key === "sec/1>grp/阶段1::btn/预约" && r.pcId === "pc:btn1" && r.mobileId === "mb:btn1"));
  assert.ok(result.paired.some((r) => r.key === "sec/1>grp/阶段2::btn/预约" && r.pcId === "pc:btn2" && r.mobileId === "mb:btn2"));
});

test("sameModules：二阶段消歧键与多容器键与 one-page pairEnds 的 singleEnd/allowRepeatedRoles/pairs 兼容（B2 回归）", async () => {
  const { pairEnds } = await import("../../../one-page/src/same-modules.mjs");

  // 1. 同屏跨语义容器 + 同容器重复：allowRepeatedRoles / singleEnd 必须按模块名命中
  const pc = {
    page: { id: "pc:page" },
    nodes: [
      { id: "pc:sec1", name: "sec/1", type: "FRAME", role: "sec", label: "1", status: "determined", parentId: "pc:page" },
      { id: "pc:nav", name: "grp/导航", type: "FRAME", role: "grp", label: "导航", status: "determined", parentId: "pc:sec1" },
      { id: "pc:s1", name: "btn/社媒按钮", type: "FRAME", role: "btn", label: "社媒按钮", status: "determined", parentId: "pc:nav" },
      { id: "pc:s2", name: "btn/社媒按钮", type: "FRAME", role: "btn", label: "社媒按钮", status: "determined", parentId: "pc:nav" },
      { id: "pc:foot", name: "grp/底部", type: "FRAME", role: "grp", label: "底部", status: "determined", parentId: "pc:sec1" },
      { id: "pc:s3", name: "btn/社媒按钮", type: "FRAME", role: "btn", label: "社媒按钮", status: "determined", parentId: "pc:foot" },
    ],
  };
  const mobile = {
    page: { id: "mb:page" },
    nodes: [
      { id: "mb:sec1", name: "sec/1", type: "FRAME", role: "sec", label: "1", status: "determined", parentId: "mb:page" },
      { id: "mb:nav", name: "grp/导航", type: "FRAME", role: "grp", label: "导航", status: "determined", parentId: "mb:sec1" },
      { id: "mb:s1", name: "btn/社媒按钮", type: "FRAME", role: "btn", label: "社媒按钮", status: "determined", parentId: "mb:nav" },
    ],
  };
  const pairedRes = pairEnds({
    platform: "pc+mobile",
    pc,
    mobile,
    pairingConfig: { allowRepeatedRoles: ["btn/社媒按钮"], singleEnd: ["btn/社媒按钮", "grp/底部"] },
  });
  assert.deepEqual(pairedRes.ambiguous, [], JSON.stringify(pairedRes.ambiguous));
  assert.deepEqual(pairedRes.unmatchedDual, [], JSON.stringify(pairedRes.unmatchedDual));
  for (const id of ["pc:s1", "pc:s2", "pc:s3", "mb:s1"]) {
    assert.ok(pairedRes.trueSingleEnd.some((r) => r.id === id), JSON.stringify(pairedRes.trueSingleEnd));
  }

  // 2. 多容器模块键在 pairEnds 中 singleEnd 命中且 pairs 正确提取 role='btn'
  const pcMulti = {
    page: { id: "pc:page" },
    nodes: [
      { id: "pc:v1", name: "v1", type: "FRAME", role: null, status: "unknown", parentId: "pc:page" },
      { id: "pc:v1-s1", name: "sec/1", type: "FRAME", role: "sec", label: "1", status: "determined", parentId: "pc:v1" },
      { id: "pc:v1-b1", name: "btn/PC预约", type: "FRAME", role: "btn", label: "PC预约", status: "determined", parentId: "pc:v1-s1" },
      { id: "pc:v2", name: "v2", type: "FRAME", role: null, status: "unknown", parentId: "pc:page" },
      { id: "pc:v2-s1", name: "sec/1", type: "FRAME", role: "sec", label: "1", status: "determined", parentId: "pc:v2" },
      { id: "pc:v2-b1", name: "btn/仅桌面", type: "FRAME", role: "btn", label: "仅桌面", status: "determined", parentId: "pc:v2-s1" },
    ],
  };
  const mbMulti = {
    page: { id: "mb:page" },
    nodes: [
      { id: "mb:v1", name: "v1", type: "FRAME", role: null, status: "unknown", parentId: "mb:page" },
      { id: "mb:v1-s1", name: "sec/1", type: "FRAME", role: "sec", label: "1", status: "determined", parentId: "mb:v1" },
      { id: "mb:v1-b1", name: "btn/移动预约", type: "FRAME", role: "btn", label: "移动预约", status: "determined", parentId: "mb:v1-s1" },
      { id: "mb:v2", name: "v2", type: "FRAME", role: null, status: "unknown", parentId: "mb:page" },
      { id: "mb:v2-s1", name: "sec/1", type: "FRAME", role: "sec", label: "1", status: "determined", parentId: "mb:v2" },
    ],
  };
  const multiRes = pairEnds({
    platform: "pc+mobile",
    pc: pcMulti,
    mobile: mbMulti,
    pairingConfig: {
      pairs: [{ pc: "v1>sec/1::btn/PC预约", mobile: "v1>sec/1::btn/移动预约" }],
      singleEnd: ["btn/仅桌面"],
    },
  });
  assert.deepEqual(multiRes.ambiguous, [], JSON.stringify(multiRes.ambiguous));
  assert.deepEqual(multiRes.unmatchedDual, [], JSON.stringify(multiRes.unmatchedDual));
  assert.ok(multiRes.paired.some((r) => r.pcId === "pc:v1-b1" && r.mobileId === "mb:v1-b1" && r.role === "btn"), JSON.stringify(multiRes.paired));
  assert.ok(multiRes.trueSingleEnd.some((r) => r.id === "pc:v2-b1"), JSON.stringify(multiRes.trueSingleEnd));
});

test("sameModules：同一语义容器内真重名仍报 duplicate-module；无冲突时保持原键兼容", () => {
  // 同一语义容器 grp/阶段1 内有两个 btn/预约 -> 真重名，报 duplicate-module
  const dupPc = {
    page: { id: "pc:page" },
    nodes: [
      { id: "pc:sec1", name: "sec/1", type: "FRAME", role: "sec", label: "1", status: "determined", parentId: "pc:page" },
      { id: "pc:grp1", name: "grp/阶段1", type: "FRAME", role: "grp", label: "阶段1", status: "determined", parentId: "pc:sec1" },
      { id: "pc:btn1", name: "btn/预约", type: "FRAME", role: "btn", label: "预约", status: "determined", parentId: "pc:grp1" },
      { id: "pc:btn2", name: "btn/预约", type: "FRAME", role: "btn", label: "预约", status: "determined", parentId: "pc:grp1" },
    ],
  };
  const dupMb = {
    page: { id: "mb:page" },
    nodes: [
      { id: "mb:sec1", name: "sec/1", type: "FRAME", role: "sec", label: "1", status: "determined", parentId: "mb:page" },
      { id: "mb:grp1", name: "grp/阶段1", type: "FRAME", role: "grp", label: "阶段1", status: "determined", parentId: "mb:sec1" },
      { id: "mb:btn1", name: "btn/预约", type: "FRAME", role: "btn", label: "预约", status: "determined", parentId: "mb:grp1" },
    ],
  };
  const dupRes = sameModulesOf(dupPc, dupMb);
  const dupIssue = dupRes.ambiguous.find((r) => r.reason === "duplicate-module" && r.role === "btn");
  assert.ok(dupIssue, JSON.stringify(dupRes));
  assert.deepEqual(dupIssue.pcIds, ["pc:btn1", "pc:btn2"]);
  assert.deepEqual(dupIssue.mobileIds, ["mb:btn1"]);

  // 无冲突时：两端 btn/预约 在不同 grp 下，但同屏各只有一个 -> 保持原键 sec/1::btn/预约 直接配对
  const noConflictPc = {
    page: { id: "pc:page" },
    nodes: [
      { id: "pc:sec1", name: "sec/1", type: "FRAME", role: "sec", label: "1", status: "determined", parentId: "pc:page" },
      { id: "pc:grpA", name: "grp/桌面主区", type: "FRAME", role: "grp", label: "桌面主区", status: "determined", parentId: "pc:sec1" },
      { id: "pc:btn", name: "btn/预约", type: "FRAME", role: "btn", label: "预约", status: "determined", parentId: "pc:grpA" },
    ],
  };
  const noConflictMb = {
    page: { id: "mb:page" },
    nodes: [
      { id: "mb:sec1", name: "sec/1", type: "FRAME", role: "sec", label: "1", status: "determined", parentId: "mb:page" },
      { id: "mb:grpB", name: "grp/移动底区", type: "FRAME", role: "grp", label: "移动底区", status: "determined", parentId: "mb:sec1" },
      { id: "mb:btn", name: "btn/预约", type: "FRAME", role: "btn", label: "预约", status: "determined", parentId: "mb:grpB" },
    ],
  };
  const okRes = sameModulesOf(noConflictPc, noConflictMb);
  assert.deepEqual(okRes.ambiguous, []);
  assert.ok(okRes.paired.some((r) => r.key === "sec/1::btn/预约" && r.pcId === "pc:btn" && r.mobileId === "mb:btn"));
});
