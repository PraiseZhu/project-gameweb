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

test('译文与变体文案不一致时拒绝采信（结构撞车保险丝）', () => {
  const { inventory, byId } = fixture();
  const out = variantCopyCeiling({ masterId: 'CN-COPY', inventory, byId, lang: 'en', translation: 'Wrong Text', baseLanguage: 'cn' });
  assert.equal(out, null);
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
