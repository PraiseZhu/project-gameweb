import assert from 'node:assert/strict';
import { test } from 'node:test';
import { masterPartOf, variantCopyCeiling } from '../src/e-multilang/locale-variant-fit.mjs';

// 外语变体框 ceiling（2026-12-14 Lead 裁定）：稿上带 lang 轴组件集的外语变体框是
// 设计师给的外语上限，box-grow 取变体框不按简中锁死。合成 fixture：导航组件集
// cn/en 两变体，en 按钮容器与 copy 均更宽，内部节点 id 不复用（拟真 Figma 行为）。

function textNode(id, parentId, name, x, y, w, h, characters) {
  return { id, parentId, type: 'TEXT', role: 'copy', name, status: 'determined',
    box: { x, y, w, h }, text: { characters, fontSize: 15 } };
}
function frameNode(id, parentId, type, name, x, y, w, h, extra = {}) {
  return { id, parentId, type, name, box: { x, y, w, h }, ...extra };
}

function fixture() {
  // cn 变体：根宽 3840，导航 list 内 copy 宽 120；en 变体：同构，copy 宽 310，id 全部不同
  const cnRoot = frameNode('V-CN', 'SET', 'COMPONENT', 'lang=cn', 0, 0, 3840, 229, { scope: 'component-set:SET' });
  const cnList = frameNode('CN-LIST', 'V-CN', 'FRAME', 'list/顶部导航按钮', 0, 0, 568, 117, { scope: 'component-set:SET' });
  const cnGrp = frameNode('CN-GRP', 'CN-LIST', 'GROUP', 'Group X', 0, 0, 246, 117, { scope: 'component-set:SET' });
  const cnCopy = textNode('CN-COPY', 'CN-GRP', '首充双倍', 60, 30, 120, 43, '首充双倍');
  const enRoot = frameNode('V-EN', 'SET', 'COMPONENT', 'lang=en', 0, 250, 3840, 229, { scope: 'component-set:SET' });
  const enList = frameNode('EN-LIST', 'V-EN', 'FRAME', 'list/顶部导航按钮', 0, 0, 999, 117, { scope: 'component-set:SET' });
  const enGrp = frameNode('EN-GRP', 'EN-LIST', 'GROUP', 'Group X', 0, 0, 310, 117, { scope: 'component-set:SET' });
  const enCopy = textNode('EN-COPY', 'EN-GRP', '1st Top-Up 2x Bonus', 0, 30, 310, 43, '1st Top-Up 2x Bonus');
  const nodes = [cnRoot, cnList, cnGrp, cnCopy, enRoot, enList, enGrp, enCopy];
  const inventory = {
    nodes: [],
    attachments: {
      componentSets: [{
        id: 'SET', type: 'COMPONENT_SET', name: 'fix/导航',
        componentPropertyDefinitions: { lang: { type: 'VARIANT', defaultValue: 'cn', variantOptions: ['cn', 'en', 'kr', 'tw'] } },
        variants: [
          { id: 'V-CN', name: 'lang=cn', box: { x: 0, y: 0, w: 3840, h: 229 }, nodes: [cnRoot, cnList, cnGrp, cnCopy] },
          { id: 'V-EN', name: 'lang=en', box: { x: 0, y: 250, w: 3840, h: 229 }, nodes: [enRoot, enList, enGrp, enCopy] },
        ],
        nodes,
      }],
    },
  };
  const byId = new Map(nodes.map((n) => [n.id, n]));
  return { inventory, byId };
}

test('lang 变体内同位置 copy 的宽成为 ceiling（结构对齐，id 不复用也命中）', () => {
  const { inventory, byId } = fixture();
  const out = variantCopyCeiling({ masterId: 'CN-COPY', inventory, byId, lang: 'en', translation: '1st Top-Up 2x Bonus', baseLanguage: 'cn' });
  assert.ok(out);
  assert.equal(out.w, 310);
  assert.equal(out.h, 43);
});

test('原则 C：译文与变体文案冲突时以稿为准——采信并记录冲突（2026-12-15 用户裁定）', () => {
  const { inventory, byId } = fixture();
  const out = variantCopyCeiling({ masterId: 'CN-COPY', inventory, byId, lang: 'en', translation: 'Wrong Text', baseLanguage: 'cn' });
  assert.notEqual(out, null);
  assert.equal(out.conflictsTranslation, true);
  assert.equal(typeof out.variantText, 'string');
  // 一致时无冲突标记
  const ok = variantCopyCeiling({ masterId: 'CN-COPY', inventory, byId, lang: 'en', translation: out.variantText, baseLanguage: 'cn' });
  assert.equal(ok.conflictsTranslation, false);
});

test('组件集无 lang 轴或不含该语言时返回 null', () => {
  const { inventory, byId } = fixture();
  const out = variantCopyCeiling({ masterId: 'CN-COPY', inventory, byId, lang: 'jp', translation: 'x', baseLanguage: 'cn' });
  assert.equal(out, null);
  inventory.attachments.componentSets[0].componentPropertyDefinitions = {};
  const out2 = variantCopyCeiling({ masterId: 'CN-COPY', inventory, byId, lang: 'en', translation: '1st Top-Up 2x Bonus', baseLanguage: 'cn' });
  assert.equal(out2, null);
});

test('基准语言自身不取变体框', () => {
  const { inventory, byId } = fixture();
  assert.equal(variantCopyCeiling({ masterId: 'CN-COPY', inventory, byId, lang: 'cn', baseLanguage: 'cn' }), null);
});

test('变体根宽度比折算：en 根比 cn 根窄时 ceiling 按比例缩', () => {
  const { inventory, byId } = fixture();
  // en 根宽度改为一半（1920 vs 3840）→ ceiling 310×0.5
  inventory.attachments.componentSets[0].variants[1].box.w = 1920;
  const out = variantCopyCeiling({ masterId: 'CN-COPY', inventory, byId, lang: 'en', translation: '1st Top-Up 2x Bonus', baseLanguage: 'cn' });
  assert.ok(out);
  assert.equal(out.w, 155);
});

test('masterPartOf 拆复合实例 id', () => {
  assert.equal(masterPartOf('I1944:12241;1944:12654'), '1944:12654');
  assert.equal(masterPartOf('1944:12654'), '1944:12654');
  assert.equal(masterPartOf('I1:2;3:4;5:6'), '3:4;5:6');
  assert.equal(masterPartOf(null), null);
});

test('无变体根的普通页内 copy 返回 null（保守回落 maxWidth 链）', () => {
  const { inventory, byId } = fixture();
  const orphan = textNode('ORPHAN', null, '孤文本', 0, 0, 100, 20, 'abc');
  byId.set('ORPHAN', orphan);
  assert.equal(variantCopyCeiling({ masterId: 'ORPHAN', inventory, byId, lang: 'en', translation: 'abc', baseLanguage: 'cn' }), null);
});


// ── 实例级变体布局（step 2，2026-12-15 Lead 裁定）──
import { variantInstanceLayout } from '../src/e-multilang/locale-variant-fit.mjs';

function btnFixture() {
  // 下载按钮组件集：根 544×160 恒定；cn copy x+180 y+47 字号 46；en copy x+91 y+55 宽 362 字号 34。
  // 页实例 344×101（uniformScaleFactor 0.632377）。拟真：变体内部 id 不复用。
  const mk = (prefix, rootId, ox, oy, copyId, copyName, x, y, w, h, fontSize, chars) => {
    const root = frameNode(rootId, 'BSET', 'COMPONENT', 'lang=' + prefix, 9191, oy, 544, 160, { scope: 'component-set:BSET' });
    const bg = frameNode(rootId + '-BG', rootId, 'INSTANCE', 'img/按钮背景', 9191, oy, 544, 160, { scope: 'component-set:BSET' });
    const copy = { id: copyId, parentId: rootId, type: 'TEXT', role: 'copy', name: copyName, status: 'determined',
      box: { x: 9191 + x, y: oy + y, w, h }, text: { characters: chars, fontSize }, scope: 'component-set:BSET' };
    return { root, bg, copy };
  };
  const cn = mk('cn', 'BV-CN', 0, 2883, 'BV-CN-COPY', '甲组按钮', 180, 47, 184, 66, 46, '甲组按钮');
  const en = mk('en', 'BV-EN', 0, 3243, 'BV-EN-COPY', 'ALPHA ACTION NOW', 91, 55, 362, 49, 34, 'ALPHA ACTION NOW');
  const kr = mk('kr', 'BV-KR', 0, 3423, 'BV-KR-COPY', '알파 버튼 라벨', 127, 47, 290, 66, 46, '알파 버튼 라벨');
  const instance = { id: 'INST', parentId: 'MOD', type: 'INSTANCE', name: 'btn/下载预约按钮',
    box: { x: 15691, y: 1567, w: 344.0135, h: 101.1805 },
    layout: { constraints: { vertical: 'TOP', horizontal: 'LEFT' }, uniformScaleFactor: 0.632377 } };
  const nodes = [cn.root, cn.bg, cn.copy, en.root, en.bg, en.copy, kr.root, kr.bg, kr.copy, instance];
  const inventory = {
    nodes: [instance],
    attachments: {
      componentSets: [{
        id: 'BSET', type: 'COMPONENT_SET', name: 'btn/下载预约按钮',
        componentPropertyDefinitions: { lang: { type: 'VARIANT', defaultValue: 'cn', variantOptions: ['cn', 'en', 'kr', 'tw'] } },
        variants: [
          { id: 'BV-CN', name: 'lang=cn', box: { x: 9191, y: 2883, w: 544, h: 160 }, nodes: [cn.root, cn.bg, cn.copy] },
          { id: 'BV-EN', name: 'lang=en', box: { x: 9191, y: 3243, w: 544, h: 160 }, nodes: [en.root, en.bg, en.copy] },
          { id: 'BV-KR', name: 'lang=kr', box: { x: 9191, y: 3423, w: 544, h: 160 }, nodes: [kr.root, kr.bg, kr.copy] },
        ],
      }],
    },
  };
  const byId = new Map(nodes.map((n) => [n.id, n]));
  return { inventory, byId };
}

test('变体布局：en 字号按变体 34px×实例缩放抄稿（margin/宽高同口径）', () => {
  const { inventory, byId } = btnFixture();
  const out = variantInstanceLayout({ masterId: 'BV-CN-COPY', instanceId: 'INST', inventory, byId, lang: 'en', translation: 'ALPHA ACTION NOW', baseLanguage: 'cn' });
  assert.ok(out);
  assert.equal(out.resizeNeeded, false);
  assert.ok(Math.abs(out.scale - 0.632377) < 1e-6);
  // margin-left = 91×0.632377/200 rem（成品根字号 1rem = 200 设计 px——cn copy 宽 184px ↔
  // CSS --width 0.92rem 实证；曾错用 /100 令变体布局全部放大一倍，外语按钮「溢出」是假溢出）
  assert.ok(Math.abs(out.marginLeftRem - 91 * 0.632377 / 200) < 1e-6);
  assert.ok(Math.abs(out.fontSizeRem - 34 * 0.632377 / 200) < 1e-6);
  assert.ok(Math.abs(out.widthRem - 362 * 0.632377 / 200) < 1e-6);
});

test('原则 C：kr 实证情形（译表与稿面文案语义不一致的实证情形）以稿为准并记录冲突', () => {
  const { inventory, byId } = btnFixture();
  const out = variantInstanceLayout({ masterId: 'BV-CN-COPY', instanceId: 'INST', inventory, byId, lang: 'kr', translation: '베타 다운로드', baseLanguage: 'cn' });
  assert.notEqual(out, null);
  assert.equal(out.conflictsTranslation, true);
  assert.equal(out.variantText, '알파 버튼 라벨');
});

test('变体布局：kr 译文与稿面一致时正常采信', () => {
  const { inventory, byId } = btnFixture();
  const out = variantInstanceLayout({ masterId: 'BV-CN-COPY', instanceId: 'INST', inventory, byId, lang: 'kr', translation: '알파 버튼 라벨', baseLanguage: 'cn' });
  assert.ok(out);
  assert.equal(out.copy.fontSize, 46);
});

test('变体布局：变体根尺寸与简中不同 → resizeNeeded 拦下报人', () => {
  const { inventory, byId } = btnFixture();
  inventory.attachments.componentSets[0].variants[1].box.w = 700;
  const out = variantInstanceLayout({ masterId: 'BV-CN-COPY', instanceId: 'INST', inventory, byId, lang: 'en', translation: 'ALPHA ACTION NOW', baseLanguage: 'cn' });
  assert.ok(out);
  assert.equal(out.resizeNeeded, true);
});

test('变体布局：实例非 LEFT/TOP 锚定时保守拒绝（不猜方向）', () => {
  const { inventory, byId } = btnFixture();
  byId.get('INST').layout.constraints = { vertical: 'CENTER', horizontal: 'CENTER' };
  const out = variantInstanceLayout({ masterId: 'BV-CN-COPY', instanceId: 'INST', inventory, byId, lang: 'en', translation: 'ALPHA ACTION NOW', baseLanguage: 'cn' });
  assert.equal(out, null);
});

test('变体布局：无实例缩放字段时按 实例宽/变体根宽 折算', () => {
  const { inventory, byId } = btnFixture();
  delete byId.get('INST').layout.uniformScaleFactor;
  const out = variantInstanceLayout({ masterId: 'BV-CN-COPY', instanceId: 'INST', inventory, byId, lang: 'en', translation: 'ALPHA ACTION NOW', baseLanguage: 'cn' });
  assert.ok(out);
  assert.ok(Math.abs(out.scale - 344.0135 / 544) < 1e-4);
});



// ── 实例级变体簇布局（2026-12-16 Lead 裁定）回归 ──
import { variantClusterLayout } from '../src/e-multilang/locale-variant-fit.mjs';

function clusterFixture() {
  // 拟真导航组件集：cn 变体 list 右对齐排按钮；en 变体 list 左移、按钮加宽。
  // 内部节点 id 跨变体不复用（Figma 真实行为），靠结构路径对齐。
  const mk = (id, parentId, type, name, x, y, w, h, extra = {}) =>
    ({ id, parentId, type, name, box: { x, y, w, h }, ...extra });
  const text = (id, parentId, name, x, y, w, h, characters, fontSize = 42) =>
    mk(id, parentId, 'TEXT', name, x, y, w, h, { text: { characters, fontSize } });
  // cn 变体根 (1000,0) 3840×229；en 变体根 (1000,300) 3840×229
  const cn = [
    mk('R-CN', 'SET', 'COMPONENT', 'lang=cn', 1000, 0, 3840, 229, { scope: 'component-set:SET' }),
    mk('CN-BG', 'R-CN', 'GROUP', 'img/导航背景', 1000, 0, 3840, 229, { scope: 'component-set:SET' }),
    mk('CN-LOGO', 'R-CN', 'INSTANCE', 'logo', 1069, 20, 609, 100, { scope: 'component-set:SET' }),
    mk('CN-LIST', 'R-CN', 'FRAME', 'list/顶部导航按钮', 4165.6, 73, 568.4, 117, { scope: 'component-set:SET' }),
    mk('CN-GRP', 'CN-LIST', 'FRAME', 'Frame 427321355', 4165.6, 73, 246.4, 117, { scope: 'component-set:SET' }),
    mk('CN-BTN1', 'CN-GRP', 'FRAME', 'btn/充值', 4204.8, 73, 168, 60, { scope: 'component-set:SET' }),
    text('CN-T1', 'CN-BTN1', '官方充值', 4204.8, 73, 168, 60, '官方充值'),
    mk('CN-DIV', 'CN-LIST', 'RECTANGLE', 'Rectangle 84217', 4466, 73, 2, 60, { scope: 'component-set:SET' }),
    mk('CN-BTN2', 'CN-LIST', 'FRAME', 'btn/官网', 4522, 73, 212, 60, { scope: 'component-set:SET' }),
    text('CN-T2', 'CN-BTN2', '进入官网', 4522, 73, 168, 60, '进入官网'),
  ];
  const en = [
    mk('R-EN', 'SET', 'COMPONENT', 'lang=en', 1000, 300, 3840, 229, { scope: 'component-set:SET' }),
    mk('EN-BG', 'R-EN', 'GROUP', 'img/导航背景', 1000, 300, 3840, 229, { scope: 'component-set:SET' }),
    mk('EN-LOGO', 'R-EN', 'INSTANCE', 'logo', 1069, 320, 609, 100, { scope: 'component-set:SET' }),
    mk('EN-LIST', 'R-EN', 'FRAME', 'list/顶部导航按钮', 3735, 373, 999, 117, { scope: 'component-set:SET' }),
    mk('EN-GRP', 'EN-LIST', 'FRAME', 'Frame 427321355', 3735, 373, 310, 117, { scope: 'component-set:SET' }),
    mk('EN-BTN1', 'EN-GRP', 'FRAME', 'btn/充值', 3772, 373, 236, 60, { scope: 'component-set:SET' }),
    text('EN-T1', 'EN-BTN1', 'Shop', 3900, 373, 108, 60, 'Shop'),
    mk('EN-DIV', 'EN-LIST', 'RECTANGLE', 'Rectangle 84217', 4099, 373, 2, 60, { scope: 'component-set:SET' }),
    mk('EN-BTN2', 'EN-LIST', 'FRAME', 'btn/官网', 4155, 373, 379, 60, { scope: 'component-set:SET' }),
    text('EN-T2', 'EN-BTN2', 'Official Website', 4155, 373, 335, 60, 'Official Website'),
  ];
  const nodes = [...cn, ...en];
  // 页实例复合节点（页坐标系）：实例 1944:12241，scale=1，子节点 id 带 I…; 前缀且
  // 母版部分是 cn 变体的节点 id（真实 inventory 行为）
  const pageNodes = [];
  for (const n of cn) {
    if (n.id === 'R-CN') continue;
    pageNodes.push({ ...n, id: 'I1944:12241;' + n.id, parentId: n.parentId === 'R-CN' ? '1944:12241' : 'I1944:12241;' + n.parentId,
      box: { ...n.box }, scope: 'page' });
  }
  const inventory = {
    nodes: [],
    attachments: {
      componentSets: [{
        id: 'SET', name: 'fix/导航',
        componentPropertyDefinitions: { lang: { type: 'VARIANT', defaultValue: 'cn', variantOptions: ['cn', 'en'] } },
        variants: [
          { id: 'R-CN', name: 'lang=cn', box: { x: 1000, y: 0, w: 3840, h: 229 }, nodes: cn },
          { id: 'R-EN', name: 'lang=en', box: { x: 1000, y: 300, w: 3840, h: 229 }, nodes: en },
        ],
        nodes,
      }],
    },
  };
  const byId = new Map([...nodes, ...pageNodes,
    { id: '1944:12241', type: 'INSTANCE', name: 'fix/顶部导航栏', box: { x: 765, y: 1793, w: 3840, h: 229 }, layout: { constraints: { vertical: 'TOP', horizontal: 'CENTER' } } },
  ].map((n) => [n.id, n]));
  return { inventory, byId };
}

test('变体簇布局：list 左移、按钮加宽、文本框按变体（en 导航真实比例）', () => {
  const { inventory, byId } = clusterFixture();
  const out = variantClusterLayout({ instanceId: '1944:12241', inventory, byId, lang: 'en' });
  assert.ok(out, 'en 变体存在必须出簇布局');
  const byMaster = new Map(out.rules.map((r) => [r.masterId, r]));
  // list：cn 相对根 x=3165.6 → en 2735 → dx=-430.6 设计px → -2.153rem
  const list = byMaster.get('CN-LIST');
  assert.ok(list, 'list 必须有规则');
  assert.ok(Math.abs(list.dxRem - (-2.153)) < 0.01, 'list dxRem ≈ -2.153, got ' + list.dxRem);
  assert.ok(Math.abs((list.widthRem ?? 0) - 999 / 200) < 0.01, 'list 宽按变体 999/200, got ' + list.widthRem);
  // 官网 btn：加宽到 379/200
  const btn2 = byMaster.get('CN-BTN2');
  assert.ok(btn2 && Math.abs((btn2.widthRem ?? 0) - 379 / 200) < 0.01, 'btn/官网 widthRem ≈ 1.895');
  // Official Website copy：宽按变体 335/200，位置相对父 btn
  const t2 = byMaster.get('CN-T2');
  assert.ok(t2 && Math.abs((t2.widthRem ?? 0) - 335 / 200) < 0.01, 'copy widthRem ≈ 1.675');
});

test('变体簇布局：cn 语言返回 null（不适用原则 A）', () => {
  const { inventory, byId } = clusterFixture();
  assert.equal(variantClusterLayout({ instanceId: '1944:12241', inventory, byId, lang: 'cn' }), null);
});

test('变体簇布局：碰撞检测——簇左移撞到不动的 logo 时拦下', () => {
  const { inventory, byId } = clusterFixture();
  // 把 logo 加宽到伸进 en list 的左缘区域：logo cn x 69(rel) w 609 → right 678；
  // en list rel x 2735 —— 不撞。构造碰撞：加宽 logo 到 2800。
  // 注意：碰撞语义是「变体布局后撞未随簇移动的兄弟」——cn/en 两侧都要改宽（只改 cn 侧
  // 会让 logo 自己也产出移动规则，脱离碰撞测试目标）。
  const cnLogo = inventory.attachments.componentSets[0].variants[0].nodes.find((n) => n.id === 'CN-LOGO');
  const enLogo = inventory.attachments.componentSets[0].variants[1].nodes.find((n) => n.id === 'EN-LOGO');
  cnLogo.box.w = 2800;
  enLogo.box.w = 2800;
  const out = variantClusterLayout({ instanceId: '1944:12241', inventory, byId, lang: 'en' });
  assert.ok(out.collisions.length >= 1, '加宽 logo 后 en 簇左移必须报碰撞');
  assert.equal(out.collisions[0].withNodeId, 'I1944:12241;CN-LOGO');
});

test('变体簇布局：满铺背景不算碰撞', () => {
  const { inventory, byId } = clusterFixture();
  const out = variantClusterLayout({ instanceId: '1944:12241', inventory, byId, lang: 'en' });
  assert.equal(out.collisions.length, 0, '导航背景满铺是设计本意不得报碰撞');
});

test('变体簇布局：无 lang 轴组件集的实例返回 null', () => {
  const byId = new Map([{ id: '1944:99999', type: 'INSTANCE', box: { x: 0, y: 0, w: 100, h: 100 } }].map((n) => [n.id, n]));
  assert.equal(variantClusterLayout({ instanceId: '1944:99999', inventory: { attachments: { componentSets: [] } }, byId, lang: 'en' }), null);
});

function attachMobileTopRail(inventory, byId) {
  const section = { id: 'm-s1', role: 'sec', type: 'FRAME', box: { x: 0, y: 0, w: 750, h: 1430 }, parentBox: { x: 0, y: 0, w: 750, h: 1430 } };
  const instance = byId.get('1944:12241');
  instance.role = 'fix';
  instance.parentId = 'm-s1';
  instance.parentBox = { x: 0, y: 0, w: 750, h: 86 };
  instance.layout = { constraints: { vertical: 'TOP', horizontal: 'CENTER' } };
  byId.set('m-s1', section);
  inventory.nodes = [section, instance];
  return { inventory, byId, instance };
}

test('变体簇布局：移动顶栏右侧组按基础语种右缘反推 leftRem+widthRem', () => {
  const seeded = clusterFixture();
  const { inventory, byId } = attachMobileTopRail(seeded.inventory, seeded.byId);
  const aligned = variantClusterLayout({ instanceId: '1944:12241', inventory, byId, lang: 'en' });
  const list = aligned.rules.find((row) => row.masterId === 'CN-LIST');
  assert.equal(list.rightRem, undefined);
  assert.ok(Math.abs(list.widthRem - 999 / 200) < 0.01, '宽按外语变体');
  assert.ok(Math.abs((list.leftRem + list.widthRem) - 3734 / 200) < 0.01, 'left+width 钉在简中右缘');
  const btn = aligned.rules.find((row) => row.masterId === 'CN-BTN2');
  assert.ok(btn && Math.abs((btn.widthRem ?? 0) - 379 / 200) < 0.01, '图标按钮宽按变体');
  assert.ok(!Number.isFinite(btn.rightRem));

  const enList = inventory.attachments.componentSets[0].variants[1].nodes.find((node) => node.id === 'EN-LIST');
  enList.box.x = 3500;
  const shifted = variantClusterLayout({ instanceId: '1944:12241', inventory, byId, lang: 'en' });
  const shiftedList = shifted.rules.find((row) => row.masterId === 'CN-LIST');
  assert.ok(Math.abs(shiftedList.leftRem - (3734 - 999) / 200) < 0.01, '外语左移仍按简中右缘反推 left');
  assert.ok(Math.abs((shiftedList.leftRem + shiftedList.widthRem) - 3734 / 200) < 0.01);
});

test('变体簇布局：非移动顶栏（PC / 弹窗 / 嵌套）不改 leftRem', () => {
  const pc = clusterFixture();
  const pcOut = variantClusterLayout({ instanceId: '1944:12241', inventory: pc.inventory, byId: pc.byId, lang: 'en' });
  const pcList = pcOut.rules.find((row) => row.masterId === 'CN-LIST');
  assert.ok(Math.abs(pcList.leftRem - 2735 / 200) < 0.01, 'PC 仍跟变体 left');

  const modal = clusterFixture();
  const inst = modal.byId.get('1944:12241');
  inst.role = 'modal';
  inst.parentId = 'm-s1';
  inst.parentBox = { x: 0, y: 0, w: 750, h: 400 };
  modal.byId.set('m-s1', { id: 'm-s1', role: 'sec', box: { x: 0, y: 0, w: 750, h: 1430 } });
  const modalOut = variantClusterLayout({ instanceId: '1944:12241', inventory: modal.inventory, byId: modal.byId, lang: 'en' });
  const modalList = modalOut.rules.find((row) => row.masterId === 'CN-LIST');
  assert.ok(Math.abs(modalList.leftRem - 2735 / 200) < 0.01, '弹窗不钉右缘');
});
