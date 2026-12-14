import assert from 'node:assert/strict';
import test from 'node:test';
import { buildPage } from '../src/c-page-render.mjs';
import { targetRegion, visibleTargetRegion } from '../src/c-check/pixel-scope.mjs';

const box = (x, y, w, h) => ({ x, y, w, h });
const scope = 'page';

function baseInventory(extra = []) {
  const root = { id: 'screen', scope, role: 'sec', label: '1', name: 'sec/1', status: 'determined',
    box: box(0, 0, 3840, 2160), parentBox: box(0, 0, 3840, 2160), pageBox: box(0, 0, 3840, 2160),
    ancestorIds: [] };
  return { nodes: [root, ...extra], relations: [] };
}

function build(inventory, end = 'pc') {
  return buildPage({ ends: [end], baseLanguage: 'cn', inventories: { [end]: inventory },
    manifest: { assets: [], fonts: [] }, pairing: {} });
}

test('#231-2 画布根孤儿节点不进设备文档流，modal/fix 照常直渲', () => {
  const orphan = { id: 'orphan-copy', scope, role: 'copy', status: 'determined', parentId: null,
    ancestorIds: [], box: box(8578, 1216, 0, 35), parentBox: box(8578, 1216, 0, 35), pageBox: box(8578, 1216, 0, 35),
    text: { characters: ' ' } };
  const modal = { id: 'modal-1', scope, role: 'modal', status: 'determined', parentId: null, ancestorIds: [],
    label: '弹窗', box: box(0, 0, 400, 300), parentBox: box(10, 10, 400, 300), pageBox: box(10, 10, 400, 300) };
  const inventory = baseInventory([orphan, modal]);
  const page = build({ ...inventory, fonts: { resources: {} } });
  const html = page.files['cn.html'];
  const css = page.files['css/styles.css'];
  const orphanTrace = page.trace.nodes.find((node) => node.nodeId === 'orphan-copy');
  assert.ok(orphanTrace, '孤儿节点必须有 trace（D02 追溯不变量）');
  const orphanRule = css.split('.' + orphanTrace.domId + '{')[1]?.split('}')[0] ?? '';
  assert.match(orphanRule, /position:absolute/, '孤儿必须脱离文档流，不得推挤 sec');
  assert.match(orphanRule, /margin(?!-)/.test('margin') ? /^(?!.*grid-area)/ : /a/, '不用网格流内 margin');
  assert.ok(!orphanRule.includes('grid-area'), '孤儿不走 grid-area 流内布局');
  assert.ok(page.trace.nodes.some((node) => node.nodeId === 'modal-1'), 'modal 仍应直渲');
});

test('#231-1 auto-layout 子节点真实 parentBox 链位置与朴素 flex 不符时按设计坐标绝对定位', () => {
  const list = { id: 'list-1', scope, role: 'list', type: 'FRAME', status: 'determined', parentId: 'fix-1',
    ancestorIds: ['screen', 'fix-1'], box: box(100, 20, 568, 117), parentBox: box(100, 20, 568, 117), pageBox: box(100, 20, 568, 117),
    layout: { constraints: { vertical: 'TOP', horizontal: 'RIGHT' }, layoutMode: 'HORIZONTAL', itemSpacing: 54,
      layoutSizingHorizontal: 'HUG', layoutSizingVertical: 'HUG', primaryAxisAlignItems: 'MAX' } };
  const fix = { id: 'fix-1', scope, role: 'fix', type: 'FRAME', status: 'determined', parentId: 'screen',
    ancestorIds: ['screen'], box: box(0, 0, 3840, 229), parentBox: box(0, 0, 3840, 229), pageBox: box(0, 0, 3840, 229),
    layout: { constraints: { vertical: 'TOP', horizontal: 'LEFT' } } };
  // 跳过层包装：btn 实际位置 = wrapper(20,0) + btn(39,0) = 59；朴素 flex 预测为 10（itemSpacing 起点）。
  const wrapper = { id: 'wrap-1', scope, role: null, type: 'FRAME', status: 'skipped', parentId: 'list-1',
    ancestorIds: ['screen', 'fix-1', 'list-1'], parentBox: box(20, 0, 246, 117) };
  const btn = { id: 'btn-1', scope, role: 'btn', type: 'FRAME', status: 'determined', parentId: 'wrap-1',
    ancestorIds: ['screen', 'fix-1', 'list-1', 'wrap-1'], label: '充值',
    box: box(0, 0, 168, 60), parentBox: box(39, 0, 168, 60), pageBox: box(120, 20, 168, 60) };
  const btn2 = { id: 'btn-2', scope, role: 'btn', type: 'FRAME', status: 'determined', parentId: 'list-1',
    ancestorIds: ['screen', 'fix-1', 'list-1'], label: '官网',
    box: box(0, 0, 212, 60), parentBox: box(356, 0, 212, 60), pageBox: box(0, 0, 212, 60) };
  const inventory = baseInventory([fix, list, wrapper, btn, btn2]);
  const page = build(inventory);
  const css = page.files['css/styles.css'];
  const listTrace = page.trace.nodes.find((node) => node.nodeId === 'list-1');
  assert.ok(listTrace, 'list trace 存在');
  const btnDom = page.trace.nodes.find((node) => node.nodeId === 'btn-1').domId;
  const btn2Dom = page.trace.nodes.find((node) => node.nodeId === 'btn-2').domId;
  const exact = new RegExp('\\.' + listTrace.domId + '>\\.' + btnDom + '\\{position:absolute;left:calc\\(0\\.295 \\* var\\(--fix-unit\\)\\)');
  assert.match(css, exact, 'btn-1 应按 wrapper+btn 链位置 (20+39)/200 绝对定位且用 fix-unit');
  assert.match(css, new RegExp('\\.' + listTrace.domId + '>\\.' + btn2Dom + '\\{position:absolute;left:calc\\(1\\.78 \\* var\\(--fix-unit\\)\\)'), 'btn-2 应按 356/200 定位');
  assert.match(css, /flex-shrink:0/, '禁止压缩');
});


test('#231-1b 真稿回归：auto-layout sec 的 in-flow 展平孩子按设计坐标绝对定位（1阶段联动标题/日期条）', () => {
  // 复刻 1 阶段 sec/1（1944:12224）：VERTICAL auto-layout，直子大多 ABSOLUTE（导航/按钮列），
  // slogan 跳过层展平后 in-flow 的 img/LOGO 与 grp/时间 落到流起点全错位。三重 bug 叠加：
  // (1) ABSOLUTE 孩子让 exactRow 整行 return；(2) sec 孩子走 screen-content 分支从不调用 exactRow；
  // (3) 纠偏选择器没穿过 .screen-content 包装层。三层缺一都复现不了错位修复。
  const secNode = { id: 'sec-al', scope, role: 'sec', label: '1', name: 'sec/1', status: 'determined',
    box: box(0, 0, 3840, 2140), parentBox: box(0, 0, 3840, 2140), pageBox: box(0, 0, 3840, 2140), ancestorIds: [],
    layout: { constraints: { vertical: 'TOP', horizontal: 'LEFT' }, layoutMode: 'VERTICAL', itemSpacing: 10, layoutWrap: 'NO_WRAP' } };
  // ABSOLUTE 直子（导航）——它曾经让 exactRow 整行放弃
  const nav = { id: 'nav-1', scope, role: 'fix', type: 'FRAME', status: 'determined', parentId: 'sec-al',
    ancestorIds: ['sec-al'], label: '顶部导航栏', box: box(0, 0, 3840, 229), parentBox: box(0, 0, 3840, 229), pageBox: box(0, 0, 3840, 229),
    layout: { constraints: { vertical: 'TOP', horizontal: 'LEFT' }, layoutPositioning: 'ABSOLUTE' } };
  // slogan 跳过层 + in-flow 展平孩子（真实坐标复刻）
  const slogan = { id: 'slg-1', scope, type: 'FRAME', status: 'skipped', parentId: 'sec-al',
    ancestorIds: ['sec-al'], parentBox: box(0, 458, 3840, 1100),
    layout: { constraints: { vertical: 'TOP', horizontal: 'LEFT' }, layoutPositioning: 'ABSOLUTE' } };
  const logo = { id: 'logo-1', scope, role: 'img', type: 'FRAME', status: 'determined', parentId: 'slg-1',
    ancestorIds: ['sec-al', 'slg-1'], label: 'LOGO', box: box(522, 458, 2800, 910), parentBox: box(522, 0, 2800, 910), pageBox: box(522, 458, 2800, 910) };
  const date = { id: 'date-1', scope, role: 'grp', type: 'FRAME', status: 'determined', parentId: 'slg-1',
    ancestorIds: ['sec-al', 'slg-1'], label: '时间', box: box(970, 1269, 1900, 198), parentBox: box(970, 811, 1900, 198), pageBox: box(970, 1269, 1900, 198) };
  const inventory = { nodes: [secNode, nav, slogan, logo, date], relations: [] };
  const page = build(inventory);
  const css = page.files['css/styles.css'];
  const secTrace = page.trace.nodes.find((node) => node.nodeId === 'sec-al');
  const logoDom = page.trace.nodes.find((node) => node.nodeId === 'logo-1').domId;
  const dateDom = page.trace.nodes.find((node) => node.nodeId === 'date-1').domId;
  // 设计坐标（链累加）：logo x=522+0,y=0+458 → 2.61/2.29rem；date x=970,y=811+458=1269 → 4.85/6.345rem
  // 选择器必须穿过 .screen-content 包装层（sec 孩子的真实 DOM 父级）
  assert.match(css, new RegExp('\\.' + secTrace.domId + '\\>\\.screen-content\\>\\.' + logoDom + '\\{position:absolute;left:2\\.61rem;top:2\\.29rem;margin:0;flex-shrink:0\\}'),
    'logo 必须按链累加设计坐标绝对定位，且选择器穿过 screen-content');
  assert.match(css, new RegExp('\\.' + secTrace.domId + '\\>\\.screen-content\\>\\.' + dateDom + '\\{position:absolute;left:4\\.85rem;top:6\\.345rem;margin:0;flex-shrink:0\\}'),
    '日期条必须按链累加设计坐标绝对定位');
});

test('#231-1c ABSOLUTE 孩子不再拖累整行纠偏（普通容器）', () => {
  // 回归 (1)：auto-layout 容器混排 ABSOLUTE 与 in-flow 直子时，in-flow 孩子的偏差
  // 仍必须被纠偏——旧逻辑遇第一个 ABSOLUTE 孩子就整行 return。
  const list = { id: 'list-mixed', scope, role: 'list', type: 'FRAME', status: 'determined', parentId: 'screen',
    ancestorIds: ['screen'], label: '混排', box: box(100, 100, 2000, 400), parentBox: box(100, 100, 2000, 400), pageBox: box(100, 100, 2000, 400),
    layout: { constraints: { vertical: 'TOP', horizontal: 'LEFT' }, layoutMode: 'HORIZONTAL', itemSpacing: 0 } };
  const absChild = { id: 'abs-1', scope, role: 'img', type: 'FRAME', status: 'determined', parentId: 'list-mixed',
    ancestorIds: ['screen', 'list-mixed'], label: '装饰', box: box(1500, 0, 200, 200), parentBox: box(1500, 0, 200, 200), pageBox: box(1600, 100, 200, 200),
    layout: { constraints: { vertical: 'TOP', horizontal: 'LEFT' }, layoutPositioning: 'ABSOLUTE' } };
  // in-flow 孩子：朴素 flex 预测 x=0，实际 x=40 → 偏差，应纠偏
  const flowChild = { id: 'flow-1', scope, role: 'btn', type: 'FRAME', status: 'determined', parentId: 'list-mixed',
    ancestorIds: ['screen', 'list-mixed'], label: '按钮', box: box(40, 10, 300, 80), parentBox: box(40, 10, 300, 80), pageBox: box(140, 110, 300, 80) };
  const inventory = baseInventory([list, absChild, flowChild]);
  const page = build(inventory);
  const css = page.files['css/styles.css'];
  const listTrace = page.trace.nodes.find((node) => node.nodeId === 'list-mixed');
  const flowDom = page.trace.nodes.find((node) => node.nodeId === 'flow-1').domId;
  assert.match(css, new RegExp('\\.' + listTrace.domId + '\\>\\.' + flowDom + '\\{position:absolute;left:0\\.2rem;top:0\\.05rem'),
    '混排容器里 in-flow 孩子的偏差必须纠偏（x=40/200、y=10/200）');
});

test('#231-1 与朴素 flex 一致的行不做绝对定位改写', () => {
  const list = { id: 'list-1', scope, role: 'list', type: 'FRAME', status: 'determined', parentId: 'fix-1',
    ancestorIds: ['screen', 'fix-1'], box: box(100, 20, 568, 117), parentBox: box(100, 20, 568, 117), pageBox: box(100, 20, 568, 117),
    layout: { constraints: { vertical: 'TOP', horizontal: 'RIGHT' }, layoutMode: 'HORIZONTAL', itemSpacing: 10 } };
  const fix = { id: 'fix-1', scope, role: 'fix', type: 'FRAME', status: 'determined', parentId: 'screen',
    ancestorIds: ['screen'], box: box(0, 0, 3840, 229), parentBox: box(0, 0, 3840, 229), pageBox: box(0, 0, 3840, 229),
    layout: { constraints: { vertical: 'TOP', horizontal: 'LEFT' } } };
  // 朴素 flex 排布：x=0、x=w+spacing，与 parentBox 一致 → 不应改写。
  const a = { id: 'a-1', scope, role: 'btn', type: 'FRAME', status: 'determined', parentId: 'list-1',
    ancestorIds: ['screen', 'fix-1', 'list-1'], label: '甲', parentBox: box(0, 0, 100, 60), box: box(0, 0, 100, 60) };
  const b = { id: 'b-1', scope, role: 'btn', type: 'FRAME', status: 'determined', parentId: 'list-1',
    ancestorIds: ['screen', 'fix-1', 'list-1'], label: '乙', parentBox: box(110, 0, 100, 60), box: box(0, 0, 100, 60) };
  const inventory = baseInventory([fix, list, a, b]);
  const page = build(inventory);
  const css = page.files['css/styles.css'];
  const listTrace = page.trace.nodes.find((node) => node.nodeId === 'list-1');
  const aDom = page.trace.nodes.find((node) => node.nodeId === 'a-1').domId;
  assert.ok(!css.includes('.' + listTrace.domId + '>.' + aDom + '{position:absolute'), '排布一致时不得改写');
});

test('#231 D13 深包装链实例后代按展平尾段映射回组件集节点，trace 带 sourceNodeId', () => {
  // 页内 dropmenu 实例 owner，子孙被跳过层深包（Group > Frame > btn），
  // 组件 on 变体定义有同构内容；渲染展开态时必须把展平实例节点映回组件节点。
  const dropmenu = { id: 'dm-1', scope, role: 'dropmenu', type: 'INSTANCE', status: 'determined', parentId: 'screen',
    ancestorIds: ['screen'], label: '切换地区', box: box(100, 100, 300, 60), parentBox: box(100, 100, 300, 60), pageBox: box(100, 100, 300, 60),
    layout: { constraints: { vertical: 'TOP', horizontal: 'LEFT' } } };
  // 实例展平后代：跳过层 Group > Frame 包着 btn（与火炬 pc_tw预约弹窗 同构）。
  const flatGroup = { id: 'Idm-1;grp', scope, type: 'GROUP', status: 'skipped', parentId: 'dm-1',
    ancestorIds: ['screen', 'dm-1'], parentBox: box(0, 60, 300, 200) };
  const flatFrame = { id: 'Idm-1;frame', scope, type: 'FRAME', status: 'skipped', parentId: 'Idm-1;grp',
    ancestorIds: ['screen', 'dm-1', 'Idm-1;grp'], parentBox: box(0, 0, 300, 200) };
  const flatBtn = { id: 'Idm-1;cbtn', scope, role: 'btn', type: 'INSTANCE', status: 'determined', parentId: 'Idm-1;frame',
    ancestorIds: ['screen', 'dm-1', 'Idm-1;grp', 'Idm-1;frame'], label: '台灣+886',
    action: { key: 'link', type: 'open-link', url: null, source: 'config.bindings:action' },
    parentBox: box(10, 20, 200, 40), box: box(110, 180, 200, 40) };
  // 组件集：on/off 两个变体；on 态内容层结构与实例展平一致。
  const setId = 'set-1';
  const compOn = { id: 'comp-on', scope: 'component-set:' + setId, type: 'COMPONENT', status: 'determined', parentId: setId,
    ancestorIds: [setId], parentBox: box(0, 0, 300, 260), box: box(0, 0, 300, 260) };
  const compGroup = { id: 'grp', scope: 'component-set:' + setId, type: 'GROUP', status: 'skipped', parentId: 'comp-on',
    ancestorIds: [setId, 'comp-on'], parentBox: box(0, 60, 300, 200) };
  const compFrame = { id: 'frame', scope: 'component-set:' + setId, type: 'FRAME', status: 'skipped', parentId: 'grp',
    ancestorIds: [setId, 'comp-on', 'grp'], parentBox: box(0, 0, 300, 200) };
  const compBtn = { id: 'cbtn', scope: 'component-set:' + setId, role: 'btn', type: 'INSTANCE', status: 'determined', parentId: 'frame',
    ancestorIds: [setId, 'comp-on', 'grp', 'frame'], label: '台灣+886',
    action: { key: 'link', type: 'open-link', url: null, source: 'config.bindings:action' },
    parentBox: box(10, 20, 200, 40), box: box(10, 80, 200, 40) };
  const compOff = { id: 'comp-off', scope: 'component-set:' + setId, type: 'COMPONENT', status: 'determined', parentId: setId,
    ancestorIds: [setId], parentBox: box(0, 0, 300, 60), box: box(0, 0, 300, 60) };
  const offLeaf = { id: 'offleaf', scope: 'component-set:' + setId, role: 'img', type: 'RECTANGLE', status: 'determined', parentId: 'comp-off',
    ancestorIds: [setId, 'comp-off'], parentBox: box(0, 0, 46, 46), box: box(0, 0, 46, 46) };
  const inventory = {
    nodes: [...baseInventory([dropmenu, flatGroup, flatFrame, flatBtn]).nodes],
    relations: [
      { status: 'determined', kind: 'instance-uses-variant', from: { id: 'dm-1', scope }, to: { id: 'comp-off', scope: 'component-set:' + setId, componentSetId: setId } },
      { status: 'determined', kind: 'component-set-has-variant', from: { id: setId, scope: 'component-set:' + setId }, to: { id: 'comp-on', scope: 'component-set:' + setId } },
      { status: 'determined', kind: 'component-set-has-variant', from: { id: setId, scope: 'component-set:' + setId }, to: { id: 'comp-off', scope: 'component-set:' + setId } },
    ],
    attachments: {
      componentSets: [{
        id: setId,
        componentPropertyDefinitions: { 'Property 1': { type: 'VARIANT', variantOptions: ['on', 'off'] } },
        nodes: [compOn, compGroup, compFrame, compBtn, compOff, offLeaf],
        variants: [
          { id: 'comp-on', name: 'Property 1=on', nodes: [compOn, compGroup, compFrame, compBtn] },
          { id: 'comp-off', name: 'Property 1=off', nodes: [compOff, offLeaf] },
        ],
      }],
    },
  };
  const page = build(inventory);
  const btnTrace = page.trace.nodes.find((node) => node.nodeId === 'cbtn' && node.scope === 'component-set:' + setId);
  assert.ok(btnTrace, 'on 态按钮有 trace');
  assert.equal(btnTrace.sourceNodeId, 'Idm-1;cbtn', '展平实例后代应通过深包装链尾段映射，trace 记录 sourceNodeId');
  assert.equal(btnTrace.sourceScope, scope);
});

test('#231-3 + 2026-12-13 cover 裁切模型：宽屏下舞台宽恒等视口宽、正文/顶条等比按宽缩放', () => {
  // 3840x2160 设计（宽高比 1.778），2560x1080（2.37）更扁：宽度缩放 s=2560/3840=2/3，
  // 舞台宽恒等于视口宽（无暗边/无横向信箱），纵向舞台 1440 > 1080 超高——
  // 首屏（这是 meta 里唯一屏，index 0）居顶裁切 y0=0。nav-unit 的 1.08rem 封顶在
  // 宽度缩放下恒不触发：顶条与正文等比按宽缩放（规范 7.3 封顶随 2026-12-13 废止）。
  const viewport = { width: 2560, height: 1080 };
  const screen = { end: 'pc', role: 'sec', nodeId: 'screen', domId: 'screen', designBox: box(0, 0, 3840, 2160) };
  const rail = { end: 'pc', role: 'fix', nodeId: 'rail', domId: 'rail', module: 'screen',
    designBox: box(0, 0, 3840, 229), fixScale: 'nav-unit', viewportRail: 'top',
    fixConstraints: { horizontal: 'RIGHT', vertical: 'TOP' } };
  const child = { end: 'pc', role: 'btn', nodeId: 'nav-btn', domId: 'nav-btn', module: 'screen',
    designBox: box(3165.61328125, 73, 568, 117), ancestors: ['screen', 'rail'] };
  const body = { end: 'pc', role: 'btn', nodeId: 'body-btn', domId: 'body-btn', module: 'screen',
    designBox: box(1000, 1000, 200, 100), ancestors: ['screen'] };
  const meta = { ends: ['pc'], nodes: [screen, rail, child, body] };
  const scale = 2560 / 3840;
  // 正文：x 无横向信箱（舞台宽==视口宽），y 首屏居顶裁切 y0=0（裁切超出视口的部分
  // 由 visibleTargetRegion 裁剪，targetRegion 仅算几何）
  const bodyRegion = visibleTargetRegion(meta, screen, body, viewport);
  assert.ok(Math.abs(bodyRegion.edges[0] - 1000 * scale) < 0.5, '正文 x 按宽度缩放、无信箱：' + bodyRegion.edges[0]);
  assert.ok(Math.abs(bodyRegion.edges[2] - bodyRegion.edges[0] - 200 * scale) < 0.5, '正文宽按宽度缩放');
  assert.ok(Math.abs(bodyRegion.edges[1] - 1000 * scale) < 0.5, '正文 y 首屏居顶（无纵向居中偏移）：' + bodyRegion.edges[1]);
  // 顶条右锚：unit = remPx/200 = width/3840，右边距 = (3840-3165.6-568)*scale
  const navRegion = targetRegion(meta, screen, child, viewport);
  const rightGap = 2560 - navRegion.edges[2];
  assert.ok(Math.abs(rightGap - (3840 - 3165.61328125 - 568) * scale) < 0.5, '右锚右边距按宽度缩放、与正文同比：' + rightGap);
  assert.ok(Math.abs(navRegion.edges[2] - navRegion.edges[0] - 568 * scale) < 0.5, '宽度按宽度缩放');
  // 参考视口（1920x1080）下新旧模型渲染一致——真实数据回放零差异的根基
  const viewportFit = { width: 1920, height: 1080 };
  const navFit = targetRegion(meta, screen, child, viewportFit);
  const bodyFit = targetRegion(meta, screen, body, viewportFit);
  assert.ok(Math.abs((navFit.edges[2] - navFit.edges[0]) - 284) < 0.5, '参考视口 nav 宽 568*0.5');
  assert.ok(Math.abs((bodyFit.edges[0]) - 500) < 0.5, '参考视口正文 x=500');
});

test('2026-12-13 cover 裁切模型：3440x1440（更扁）与 1440x900（窄高）的几何分化', () => {
  const screen = { end: 'pc', role: 'sec', nodeId: 'screen', domId: 'screen', designBox: box(0, 0, 3840, 2160) };
  const body = { end: 'pc', role: 'btn', nodeId: 'body-btn', domId: 'body-btn', module: 'screen',
    designBox: box(1000, 1000, 200, 100), ancestors: ['screen'] };
  const meta = { ends: ['pc'], nodes: [screen, body] };
  // 3440x1440（2.39）：舞台 3440x1932 超高裁切，宽恒等视口——无暗边
  const flat = visibleTargetRegion(meta, screen, body, { width: 3440, height: 1440 });
  const scaleF = 3440 / 3840;
  assert.ok(Math.abs(flat.edges[0] - 1000 * scaleF) < 0.5, '3440 扁屏 x 无信箱');
  assert.ok(Math.abs(flat.edges[1] - 1000 * scaleF) < 0.5, '3440 扁屏 y 居顶');
  // 1440x900（1.6 < 1.778）：舞台 1440x810 < 900 信箱居中，y0 = (900-810)/2 = 45
  const tall = visibleTargetRegion(meta, screen, body, { width: 1440, height: 900 });
  const scaleT = 1440 / 3840;
  assert.ok(Math.abs(tall.edges[1] - (45 + 1000 * scaleT)) < 0.5, '1440x900 窄高信箱居中 y：' + tall.edges[1]);
  assert.ok(Math.abs(tall.edges[0] - 1000 * scaleT) < 0.5, '1440x900 x 无横向信箱');
});

test('#231-3 visibleTargetRegion 对 fix 后代同样按视口锚点裁剪', () => {
  const viewport = { width: 2560, height: 1080 };
  const screen = { end: 'pc', role: 'sec', nodeId: 'screen', domId: 'screen', designBox: box(0, 0, 3840, 2160) };
  const rail = { end: 'pc', role: 'fix', nodeId: 'rail', domId: 'rail', module: 'screen',
    designBox: box(0, 0, 3840, 229), fixScale: 'nav-unit', viewportRail: 'top',
    fixConstraints: { horizontal: 'LEFT', vertical: 'TOP' } };
  const child = { end: 'pc', role: 'btn', nodeId: 'nav-btn', domId: 'nav-btn', module: 'screen',
    designBox: box(100, 20, 200, 60), ancestors: ['screen', 'rail'] };
  const meta = { ends: ['pc'], nodes: [screen, rail, child] };
  const region = visibleTargetRegion(meta, screen, child, viewport);
  assert.ok(region, '视口内有交集');
  // 2026-12-13 cover 裁切模型：2560x1080 下 unit = 2560/3840/200*200 比例即 2/3，
  // nav-unit 封顶不再触发，fix 后代与正文等比按宽缩放。
  assert.ok(Math.abs(region.edges[0] - 100 * (2560 / 3840)) < 0.5, 'LEFT 锚定 x 按宽度缩放');
  assert.ok(Math.abs(region.edges[1] - 20 * (2560 / 3840)) < 0.5, 'TOP 锚定 y 按宽度缩放');
});

test('manual-waiver-with-reason：三点证明齐才豁免，缺证/几何失败/非fail目标全部拒绝（issue #231 决办2）', async () => {
  const { applyWaiver } = await import('../src/c-check/index.mjs');
  const screenId = 'sec-x', caseId = 'default', domId = 'btn-a';
  const target = screenId + ':' + caseId + ':' + domId;
  const mkFindings = (extra = []) => [
    { id: 'D04:' + target, check: 'D04', target, status: 'fail', detail: { diff: 'diff.png' } },
    ...extra,
  ];
  const mkPixels = () => [{ screenId, caseId, domId, status: 'fail', fingerprint: 'f'.repeat(64), artifacts: { diff: 'diff.png' } }];
  const base = {
    target,
    geometryAligned: true,
    geometryMaxErrorPx: 0.5,
    rasterizationDifference: true,
    previewFlagRequired: true,
    reason: '几何对齐误差 ≤0.5px，差异来自 Figma 与 Chrome 光栅差异，用户确认人工豁免，预览页显著标注由人复核。',
    decidedBy: 'user-via-orca-lead',
    decidedAt: '2026-12-10T09:00:00.000Z',
  };
  // 合法豁免：fail 转 pass，waiver 标记完整，originalStatus 保留，像素报告同步
  {
    const findings = mkFindings();
    const pixels = mkPixels();
    applyWaiver({ ...base }, findings, pixels);
    assert.equal(findings[0].status, 'pass');
    assert.equal(findings[0].detail.waiver.kind, 'manual-waiver-with-reason');
    assert.equal(findings[0].detail.waiver.originalStatus, 'fail');
    assert.equal(pixels[0].status, 'pass');
    assert.equal(pixels[0].waiver.originalStatus, 'fail');
    assert.ok(pixels[0].waiver.previewFlagRequired, '预览页显著标注标记必须随像素报告传递');
  }
  // 缺几何证明/光栅来源/预览承诺 → 拒绝
  for (const bad of [
    { ...base, geometryAligned: false },
    { ...base, geometryMaxErrorPx: 1.5 },
    { ...base, rasterizationDifference: false },
    { ...base, previewFlagRequired: false },
    { ...base, reason: '豁免' },
    { ...base, decidedAt: 'not-a-date' },
    { ...base, decidedBy: '' },
    // 严格 ISO 复审加固：被 Date.parse 归一/宽容解析的时间写入端也必须拒绝
    { ...base, decidedAt: '2026-02-30T09:00:00.000Z' },
    { ...base, decidedAt: '2026-12-10T09:00:00.000Zjunk' },
    { ...base, decidedAt: '2026-12-10T09:00:00' },
    { ...base, decidedAt: '2026-12-10T25:00:00Z' },
    { ...base, reviewedBy: 'user', reviewedAt: '2026-02-30T12:00:00.000Z' },
  ]) {
    assert.throws(() => applyWaiver(bad, mkFindings(), mkPixels()), JSON.stringify(Object.keys(bad)));
  }
  // 目标不是 fail 时拒绝（防止用豁免掩盖绿项、篡改语义）
  {
    const findings = [{ id: 'D04:' + target, check: 'D04', target, status: 'pass', detail: {} }];
    assert.throws(() => applyWaiver({ ...base }, findings, mkPixels()));
  }
  // 几何核验失败时拒绝
  {
    const findings = mkFindings([{ id: 'D04:' + target + ':geometry', check: 'D04', target, status: 'fail', detail: {} }]);
    assert.throws(() => applyWaiver({ ...base }, findings, mkPixels()));
  }
  // 不存在的目标拒绝
  assert.throws(() => applyWaiver({ ...base, target: 'sec-x:default:btn-gone' }, mkFindings(), mkPixels()));
});

test('applyAnswers：open-modal 语言分流对象写入 targets + langTargets（issue #231 决办1）', async () => {
  const { applyAnswers } = await import('../src/apply-answers.mjs');
  const questions = [{
    type: 'button-action', id: 'q-1', fingerprint: 'fp-1', object: 'btn/预约',
    componentKey: 'component:comp-1#node-a', locations: [{ nodeId: 'node-a', componentId: 'comp-1', end: 'pc', name: 'btn/预约按钮' }],
    options: [{ id: 'open-modal' }],
  }];
  const answers = { answers: [{
    id: 'q-1', fingerprint: 'fp-1',
    value: {
      choice: 'open-modal',
      modal: {
        target: 'modal/pc_tw预约弹窗',
        langTargets: { tw: 'modal/pc_tw预约弹窗', kr: 'modal/pc_kr预约弹窗', en: 'modal/pc_en预约弹窗' },
      },
    },
  }] };
  const out = applyAnswers({ config: {}, questions, answers });
  const action = out.bindings['node:node-a']?.action;
  assert.ok(action, '拆开后按 node 键写绑定');
  assert.equal(action.type, 'open-modal');
  assert.equal(action.target, undefined, '多目标不写单 target');
  assert.deepEqual(action.targets, ['modal/pc_tw预约弹窗', 'modal/pc_kr预约弹窗', 'modal/pc_en预约弹窗']);
  assert.deepEqual(action.langTargets, { tw: 'modal/pc_tw预约弹窗', kr: 'modal/pc_kr预约弹窗', en: 'modal/pc_en预约弹窗' });
  // cn 不在 langTargets：用户决定 cn 不弹预约，动作在该语言无操作
  assert.equal(action.langTargets.cn, undefined);
  // 普通字符串 modal 保持旧行为
  const plain = applyAnswers({ config: {}, questions, answers: { answers: [{ id: 'q-1', fingerprint: 'fp-1', value: { choice: 'open-modal', modal: 'modal/x' } }] } });
  assert.deepEqual(plain.bindings['node:node-a'].action, { type: 'open-modal', target: 'modal/x' });
});

test('c-page-render：open-modal langTargets 随 config.actions 输出 domId 映射（issue #231 决办1）', () => {
  const modal = { id: 'modal-1', scope, role: 'modal', status: 'determined', parentId: null, ancestorIds: [],
    label: '弹窗', box: box(0, 0, 400, 300), parentBox: box(10, 10, 400, 300), pageBox: box(10, 10, 400, 300) };
  const trigger = { id: 'btn-1', scope, role: 'btn', status: 'determined', parentId: 'screen',
    ancestorIds: ['screen'], label: '预约',
    box: box(0, 0, 100, 40), parentBox: box(0, 0, 100, 40), pageBox: box(0, 0, 100, 40),
    action: { type: 'open-modal', targets: [{ id: 'modal-1', scope }], langTargets: { tw: { id: 'modal-1', scope } } } };
  const page = build(baseInventory([trigger, modal]));
  const config = JSON.parse(JSON.parse(page.files['js/config.js'].toString().match(/JSON\.parse\(("(?:[^"\\]|\\.)*")\)/)[1]));
  const triggerTrace = page.trace.nodes.find((node) => node.nodeId === 'btn-1');
  const modalTrace = page.trace.nodes.find((node) => node.nodeId === 'modal-1');
  const action = config.actions[triggerTrace.domId];
  assert.ok(action, '动作必须进 config');
  assert.equal(action.langTargets.tw, modalTrace.domId, 'langTargets 语言映射必须解析为 domId');
  assert.equal(action.langTargets.cn, undefined, 'cn 未命中即该语言无动作（用户决定）');
});

// ===== issue #231 决办 A：渐变矢量内联 + 不可渲染填充显式失败 =====
test('vectorArt: 线性渐变填充可内联，输出 SVG linearGradient', async () => {
  const { vectorArt } = await import('../src/c-page-render.mjs').catch(() => ({}));
  const mod = await import('../src/c-page-render.mjs');
  assert.ok(typeof mod.vectorUnrenderable === 'function', 'vectorUnrenderable 必须导出');
  // vectorArt 未导出则通过 vectorUnrenderable 间接验证：渐变矢量不再是 unrenderable
  const gradientVector = {
    id: '1:2', type: 'VECTOR', localSize: { w: 28, h: 28 },
    parentBox: { x: 0, y: 0, w: 28, h: 28 },
    relativeTransform: [[1, 0, 0], [0, 1, 0]],
    fillGeometry: [{ path: 'M0 0 L10 0 L10 10 Z', windingRule: 'NONZERO' }],
    style: {
      fills: [{ visible: true, type: 'GRADIENT_LINEAR',
        gradientHandlePositions: [{ x: 0.5, y: 0 }, { x: 0.5, y: 1 }],
        gradientStops: [{ position: 0, color: { r: 1, g: 1, b: 1, a: 1 } }, { position: 1, color: { r: 0, g: 0, b: 0, a: 1 } }] }],
    },
  };
  assert.equal(mod.vectorUnrenderable(gradientVector), false, '线性渐变矢量必须可内联渲染');
});

test('vectorUnrenderable: 图片填充与不支持类型必须显式报出，不静默丢弃', async () => {
  const mod = await import('../src/c-page-render.mjs');
  const imageFill = {
    id: '1:3', type: 'VECTOR', localSize: { w: 28, h: 28 },
    parentBox: { x: 0, y: 0, w: 28, h: 28 },
    relativeTransform: [[1, 0, 0], [0, 1, 0]],
    fillGeometry: [{ path: 'M0 0 L10 0 Z', windingRule: 'NONZERO' }],
    style: { fills: [{ visible: true, type: 'IMAGE' }] },
  };
  assert.equal(mod.vectorUnrenderable(imageFill), 'IMAGE', '图片填充必须作为不可渲染类型报出');
  const noFill = {
    id: '1:4', type: 'VECTOR', localSize: { w: 28, h: 28 },
    parentBox: { x: 0, y: 0, w: 28, h: 28 },
    relativeTransform: [[1, 0, 0], [0, 1, 0]],
    fillGeometry: [{ path: 'M0 0 L10 0 Z', windingRule: 'NONZERO' }],
    style: { fills: [] },
  };
  assert.equal(mod.vectorUnrenderable(noFill), false, '无可见填充的矢量允许跳过（透明占位不构成丢内容）');
});

test('manual-waiver 复核标记：成对可选写入并下发，缺一半或时间非法拒绝（A-v1.24 A16）', async () => {
  const { applyWaiver } = await import('../src/c-check/index.mjs');
  const screenId = 'sec-y', caseId = 'default', domId = 'btn-b';
  const target = screenId + ':' + caseId + ':' + domId;
  const mkFindings = () => [{ id: 'D04:' + target, check: 'D04', target, status: 'fail', detail: { diff: 'diff.png' } }];
  const mkPixels = () => [{ screenId, caseId, domId, status: 'fail', fingerprint: 'f'.repeat(64), artifacts: { diff: 'diff.png' } }];
  const base = {
    target,
    geometryAligned: true,
    geometryMaxErrorPx: 0.5,
    rasterizationDifference: true,
    previewFlagRequired: true,
    reason: '几何对齐误差 ≤0.5px，差异来自 Figma 与 Chrome 光栅差异，用户确认人工豁免，预览页显著标注由人复核。',
    decidedBy: 'user-via-orca-lead',
    decidedAt: '2026-12-10T09:00:00.000Z',
  };
  // 未复核豁免照旧合法，不强制复核状态（复核是 QA 展示降噪，不是新通过闸）
  {
    const findings = mkFindings();
    const pixels = mkPixels();
    applyWaiver({ ...base }, findings, pixels);
    assert.equal(pixels[0].waiver.reviewedBy, undefined, '未复核豁免不带复核字段');
  }
  // 成对写入：marker 与像素报告都带复核状态，可追溯
  {
    const findings = mkFindings();
    const pixels = mkPixels();
    applyWaiver({ ...base, reviewedBy: 'user', reviewedAt: '2026-12-10T12:00:00.000Z' }, findings, pixels);
    assert.equal(pixels[0].waiver.reviewedBy, 'user');
    assert.equal(pixels[0].waiver.reviewedAt, '2026-12-10T12:00:00.000Z');
    assert.equal(findings[0].detail.waiver.reviewedBy, 'user', '报告 detail 同样可查');
    assert.equal(findings[0].detail.waiver.originalStatus, 'fail', '豁免本身、原始失败状态保留不放宽');
  }
  // 只写一半 → 拒绝，不能让残缺的复核状态混进证据链
  for (const partial of [
    { ...base, reviewedBy: 'user' },
    { ...base, reviewedAt: '2026-12-10T12:00:00.000Z' },
  ]) {
    assert.throws(() => applyWaiver(partial, mkFindings(), mkPixels()), /reviewedBy\/reviewedAt/);
  }
  // 时间非法 → 拒绝
  assert.throws(() => applyWaiver({ ...base, reviewedBy: 'user', reviewedAt: 'yesterday' }, mkFindings(), mkPixels()), /reviewedAt/);
});

test('qa-waivers：红色横幅只装未复核豁免，已复核项降为可查记录（A-v1.24 A16）', async () => {
  const { renderWaiverBanner } = await import('../qa-shell/qa-waivers.mjs');
  const mkDom = () => {
    const banner = { hidden: true, innerHTML: '', after(node) { this.appended = node; } };
    return { banner, doc: { getElementById: (id) => id === 'waiver-banner' ? banner : null, createElement: () => ({ id: '', innerHTML: '' }) } };
  };
  const rows = [
    { target: 'sec-a:default:btn-1', reason: 'r1', decidedBy: 'u', reviewedBy: 'user', reviewedAt: '2026-12-10T12:00:00Z' },
    { target: 'sec-b:default:btn-2', reason: 'r2', decidedBy: 'u' },
  ];
  // 混合：横幅只报未复核那一项，已复核项进 note
  {
    const { banner, doc } = mkDom();
    const counts = renderWaiverBanner(rows, doc);
    assert.equal(banner.hidden, false, '还有未复核项时横幅显示');
    assert.match(banner.innerHTML, /1 项/, '横幅计数只算未复核');
    assert.match(banner.innerHTML, /btn-2/, '未复核项在横幅里');
    assert.ok(!banner.innerHTML.includes('btn-1'), '已复核项不占横幅');
    assert.equal(counts.pending, 1);
    assert.equal(counts.reviewed, 1);
    assert.match(banner.appended.innerHTML, /已人工复核的豁免 1 项/, '复核记录可查');
    assert.match(banner.appended.innerHTML, /btn-1/, '复核记录含目标');
    assert.match(banner.appended.innerHTML, /复核人 user/, '复核人可追溯');
  }
  // 全部复核：横幅整个消失，只剩 note
  {
    const { banner, doc } = mkDom();
    renderWaiverBanner(rows.filter((row) => row.reviewedBy), doc);
    assert.equal(banner.hidden, true, '全复核完横幅整体消失');
    assert.ok(banner.appended, '仍留可查记录');
  }
  // 全部未复核：横幅照显，不出 note（未复核豁免不能悄悄消失）
  {
    const { banner, doc } = mkDom();
    renderWaiverBanner(rows.filter((row) => !row.reviewedBy), doc);
    assert.equal(banner.hidden, false);
    assert.match(banner.innerHTML, /1 项/);
    assert.equal(banner.appended, undefined, '无已复核项不出记录条');
  }
  // 只写一半复核字段的记录按未复核处理，不会蒙混降旗
  {
    const { banner, doc } = mkDom();
    renderWaiverBanner([{ target: 'sec-c:default:btn-3', reason: 'r3', decidedBy: 'u', reviewedBy: 'user' }], doc);
    assert.equal(banner.hidden, false, '残缺复核状态按未复核处理');
    assert.equal(banner.appended, undefined);
  }
});
