import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collectModalFlexFrames, flexFrameRules } from '../src/e-multilang/locale-flex-frames.mjs';
import { pageDomId } from '../src/e-multilang/locale-variant-dom.mjs';

// 弹窗 auto-layout frame flex 化（2026-12-17 Lead (c) 裁定）：
// 最小合成 fixture——modal(role=modal) > grp(role=grp) > frame(VERTICAL 无角色，
// 编译被压平) > copy×2 + btn(GROUP)。runs/ 不入库，真实 inventory 不做依赖。

function fixture() {
  const modal = { id: 'M1', type: 'FRAME', role: 'modal', name: 'modal/订阅', scope: 'page',
    parentId: null, box: { x: 720, y: 4772, w: 2400, h: 1440 }, layout: {} };
  const grp = { id: 'G1', type: 'FRAME', role: 'grp', name: 'grp/弹窗', scope: 'page',
    parentId: 'M1', ancestorIds: ['M1'], box: { x: 720, y: 4772, w: 2400, h: 1440 }, layout: {} };
  const frame = { id: 'F1', type: 'FRAME', name: '说明区', scope: 'page',
    parentId: 'G1', ancestorIds: ['G1', 'M1'], box: { x: 720, y: 5932, w: 2400, h: 204 },
    layout: { layoutMode: 'VERTICAL', itemSpacing: 10, counterAxisAlignItems: 'CENTER',
      layoutSizingHorizontal: 'HUG', layoutSizingVertical: 'HUG' } };
  const copyA = { id: 'T1', type: 'TEXT', role: 'copy', name: 'copy', scope: 'page',
    parentId: 'F1', ancestorIds: ['F1', 'G1', 'M1'], box: { x: 720, y: 5932, w: 1800, h: 60 },
    layout: { layoutSizingHorizontal: 'FIXED' }, text: { characters: 'line one' } };
  const btn = { id: 'B1', type: 'GROUP', role: 'btn', name: 'btn/下载日历文件', scope: 'page',
    parentId: 'F1', ancestorIds: ['F1', 'G1', 'M1'], box: { x: 1100, y: 6002, w: 400, h: 80 }, layout: {} };
  const copyB = { id: 'T2', type: 'TEXT', role: 'copy', name: 'copy', scope: 'page',
    parentId: 'F1', ancestorIds: ['F1', 'G1', 'M1'], box: { x: 720, y: 6092, w: 1800, h: 60 },
    layout: { layoutSizingHorizontal: 'FIXED' }, text: { characters: 'line two' } };
  // 非 auto-layout 的普通 frame（不命中）
  const plain = { id: 'P1', type: 'FRAME', name: 'plain', scope: 'page',
    parentId: 'G1', ancestorIds: ['G1', 'M1'], box: { x: 0, y: 0, w: 100, h: 100 }, layout: {} };
  // 弹窗外（非 modal 祖先）的 auto-layout frame（不命中）
  const outside = { id: 'F2', type: 'FRAME', name: 'outside', scope: 'page',
    parentId: null, box: { x: 0, y: 0, w: 100, h: 100 },
    layout: { layoutMode: 'VERTICAL', itemSpacing: 10 } };
  // INSTANCE 内部的 auto-layout frame（不命中，变体注入处理）
  const inInstance = { id: 'I1944:1;master-frame', type: 'FRAME', name: 'inner', scope: 'page',
    parentId: 'G1', ancestorIds: ['G1', 'M1'], box: { x: 0, y: 0, w: 100, h: 100 },
    layout: { layoutMode: 'VERTICAL', itemSpacing: 10 } };
  // 带编译角色的 frame（编译不压平，不命中）
  const roled = { id: 'F3', type: 'FRAME', role: 'img', name: 'img/底图', scope: 'page',
    parentId: 'G1', ancestorIds: ['G1', 'M1'], box: { x: 0, y: 0, w: 100, h: 100 },
    layout: { layoutMode: 'VERTICAL', itemSpacing: 10 } };
  const nodes = [modal, grp, frame, copyA, btn, copyB, plain, outside, inInstance, roled];
  const byId = new Map(nodes.map((n) => [n.id, n]));
  return { inventory: { nodes }, byId, nodes };
}

test('collectModalFlexFrames：modal 内无角色 auto-layout frame 命中', () => {
  const { inventory, byId } = fixture();
  const frames = collectModalFlexFrames({ end: 'pc', inventory, byId });
  assert.equal(frames.length, 1);
  assert.equal(frames[0].frameId, 'F1');
  assert.equal(frames[0].layoutMode, 'VERTICAL');
  assert.equal(frames[0].itemSpacing, 10);
  assert.equal(frames[0].counterAxisAlignItems, 'CENTER');
  assert.deepEqual(frames[0].directChildIds, ['T1', 'B1', 'T2']);
  assert.deepEqual(frames[0].grpBox, { x: 720, y: 4772, w: 2400, h: 1440 });
});

test('childDomIds 公式：btn child 的 domId 前缀 btn-，与 pageDomId 一致', () => {
  const { inventory, byId } = fixture();
  const [frame] = collectModalFlexFrames({ end: 'pc', inventory, byId });
  const btnNode = byId.get('B1');
  assert.equal(frame.childDomIds[1], pageDomId('pc', btnNode));
  assert.match(frame.childDomIds[1], /^btn-[0-9a-f]{16}$/);
  assert.match(frame.childDomIds[0], /^copy-[0-9a-f]{16}$/);
});

test('非 modal 内 / INSTANCE 内 / 带角色 / 无 layoutMode 的 frame 不命中', () => {
  const { inventory, byId } = fixture();
  const frames = collectModalFlexFrames({ end: 'pc', inventory, byId });
  const ids = frames.map((f) => f.frameId);
  assert.ok(!ids.includes('F2'), '弹窗外 auto-layout frame 不命中');
  assert.ok(!ids.includes('I1944:1;master-frame'), 'INSTANCE 内 frame 不命中');
  assert.ok(!ids.includes('F3'), '带编译角色的 frame 不命中');
  assert.ok(!ids.includes('P1'), '无 layoutMode 的 frame 不命中');
});

test('CSS 生成：wrapper 钉稿面位置、margin-top var 供实测钉底补偿', () => {
  const { inventory, byId } = fixture();
  const [frame] = collectModalFlexFrames({ end: 'pc', inventory, byId });
  const rules = flexFrameRules('en', frame);
  const wrapperRule = rules.find((r) => r.includes('.flex-frame-F1'));
  assert.ok(wrapperRule, 'wrapper 规则存在');
  assert.ok(wrapperRule.includes('display:flex'), 'flex 排版');
  assert.ok(wrapperRule.includes('flex-direction:column'), 'VERTICAL → column');
  assert.ok(wrapperRule.includes('gap:0.05rem'), 'itemSpacing 10/200');
  assert.ok(wrapperRule.includes('justify-self:start'), '统一 start（CENTER 不重居中）');
  assert.ok(wrapperRule.includes('width:auto'), 'HUG frame 不冻结稿宽（kr 实证字体度量差折行）');
  assert.ok(wrapperRule.includes('max-width:100%'), 'HUG 上限仍是容器剩余空间');
  assert.ok(wrapperRule.includes('margin-left:0.0rem'), '(720-720)/200');
  assert.ok(wrapperRule.includes('--flex-margin-top:5.8rem'), '(5932-4772)/200 = 5.8 存 var：' + wrapperRule);
  assert.ok(wrapperRule.includes('margin-top:var(--flex-margin-top)'), 'margin-top 吃 var');
  assert.ok(!wrapperRule.includes('margin-bottom'), '不写静态 margin-bottom（grid 语义不成立，钉底缘改实测 pass）');
  assert.ok(!wrapperRule.includes('height'), 'HUG 高度不写 height');
});

test('CSS 生成：CENTER counter axis → children align-self center；文本 child nowrap 豁免、宽度按稿', () => {
  const { inventory, byId } = fixture();
  const [frame] = collectModalFlexFrames({ end: 'pc', inventory, byId });
  const rules = flexFrameRules('en', frame);
  const copyRule = rules.find((r) => r.includes('#' + frame.childDomIds[0]));
  assert.ok(copyRule.includes('margin-left:0;margin-top:0;margin-bottom:0'), 'children margin 清零');
  assert.ok(copyRule.includes('align-self:center'), 'CENTER counter axis');
  assert.ok(copyRule.includes('white-space:pre-wrap'), '文本 child 自然换行');
  assert.ok(copyRule.includes('height:auto'), '文本 child HUG 高度');
  assert.ok(copyRule.includes('width:9.0rem'), 'FIXED 文本宽 1800/200：' + copyRule);
  const btnRule = rules.find((r) => r.includes('#' + frame.childDomIds[1]));
  assert.ok(btnRule.includes('margin-left:0'), 'btn child margin 清零');
  assert.ok(!btnRule.includes('white-space'), 'btn child 不写文本折行规则');
});

test('FILL 文本宽 100%（mobile 口径）', () => {
  const { inventory, byId } = fixture();
  byId.get('T1').layout.layoutSizingHorizontal = 'FILL';
  const [frame] = collectModalFlexFrames({ end: 'mobile', inventory, byId });
  const rules = flexFrameRules('zh-TW', frame);
  const copyRule = rules.find((r) => r.includes('#' + frame.childDomIds[0]));
  assert.ok(copyRule.includes('flex:1 1 auto'), 'FILL 文本占满容器剩余宽：' + copyRule);
});

test('CSS 生成：FIXED frame 照旧冻结稿宽', () => {
  const { inventory, byId } = fixture();
  const frames = collectModalFlexFrames({ end: 'pc', inventory, byId });
  const fixed = { ...frames[0], layoutSizingHorizontal: 'FIXED' };
  const rules = flexFrameRules('en', fixed);
  const wrapperRule = rules.find((r) => r.includes('.flex-frame-F1'));
  assert.ok(wrapperRule.includes('width:12.0rem'), 'FIXED frame 冻结稿宽 2400/200：' + wrapperRule);
});
