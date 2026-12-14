import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compileOnePage } from '../../figma-naming/tool/src/onepage/compile.mjs';
import { resolveLocaleImageTarget } from '../src/e-multilang/locale-html.mjs';
import { allNodesOf } from '../../figma-naming/tool/src/inventory.mjs';

const box = { x: 0, y: 0, width: 100, height: 40 };
function componentSet(id, name, variants) {
  return {
    id, name, type: 'COMPONENT_SET', absoluteBoundingBox: { x: 0, y: 0, width: 400, height: 400 },
    componentPropertyDefinitions: {
      'lang#0:0': { type: 'VARIANT', defaultValue: 'cn', variantOptions: ['cn', 'en', 'kr', 'tw'] },
    },
    children: variants,
  };
}
function variant(id, lang) {
  return {
    id, name: 'lang=' + lang, type: 'COMPONENT', absoluteBoundingBox: box,
    componentProperties: { 'lang#0:0': { type: 'VARIANT', value: lang } },
    children: [
      { id: id + ':fill', name: 'Rectangle 1', type: 'RECTANGLE', absoluteBoundingBox: box,
        fills: [{ type: 'SOLID', visible: true, color: { r: 1, g: 0, b: 0, a: 1 } }] },
    ],
  };
}
function pageFrame(instanceId, componentId) {
  return {
    id: '1:2', name: 'cn_pc', type: 'CANVAS', children: [
      { id: '10:1', name: '首页', type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width: 1920, height: 1080 }, children: [
        { id: '10:2', name: 'sec/1-首屏', type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width: 1920, height: 1080 }, children: [
          { id: instanceId, name: 'img/slogan', type: 'INSTANCE', componentId, absoluteBoundingBox: box, children: [] },
        ] },
      ] },
    ],
  };
}
// 快照结构：CANVAS 同时挂页面 FRAME 与货架组件集（同货架）。
function snapshot(instanceId, variantId, setVariants) {
  const set = componentSet('50:1', 'img/slogan', setVariants);
  return {
    id: '0:1', name: '货架', type: 'CANVAS',
    children: [pageFrame(instanceId, variantId).children[0], set],
  };
}
function compile(doc) {
  return compileOnePage(doc, { config: {}, inventoryOptions: {} });
}

const cnV = variant('50:2', 'cn');
const enV = variant('50:3', 'en');
const krV = variant('50:4', 'kr');
const twV = variant('50:5', 'tw');

test('img/ lang 轴变体根带 langs 与切图，实例继承所选变体语言', () => {
  const result = compile(snapshot('10:9', '50:2', [cnV, enV, krV, twV]));
  assert.equal(result.ok !== false, true, JSON.stringify(result.issues?.slice(0, 3)));
  const nodes = allNodesOf(result);
  const cn = nodes.find((n) => n.id === '50:2');
  const en = nodes.find((n) => n.id === '50:3');
  assert.ok(cn && en, '变体根必须在清单节点里');
  assert.deepEqual(cn.langs, ['cn'], 'cn 变体根必须标 langs=[cn]');
  assert.deepEqual(en.langs, ['en'], 'en 变体根必须标 langs=[en]');
  assert.ok(cn.sliceExport, '合法 lang 变体根必须带切图（img/ 命名即切图，不依赖 exportSettings）');
  assert.ok(en.sliceExport, 'en 变体根同样必须带切图');
  const instance = nodes.find((n) => n.id === '10:9');
  assert.deepEqual(instance.langs, ['cn'], '页实例必须继承所选变体的语言');
});

test('非 img/ 前缀的 lang 集（语言壳）不按本条标 langs', () => {
  // 无前缀组件集（语言壳）+ img 实例语义不同：本条只管 img/。
  const set = componentSet('50:1', '切换语言', [cnV, enV]);
  const doc = {
    id: '0:1', name: '货架', type: 'CANVAS',
    children: [pageFrame('10:9', '50:2').children[0], set],
  };
  const result = compile(doc);
  const nodes = allNodesOf(result);
  const cn = nodes.find((n) => n.id === '50:2');
  assert.ok(cn?.langs == null || !cn.langs.length, '非 img/ 语言壳变体不走 img 替换标注');
});

function nodesMap(list) {
  return new Map(list.map((n) => [n.id, n]));
}
test('E 替换目标：img/ lang 轴实例命中目标语言变体根', () => {
  const nodes = nodesMap([
    { id: '10:9', role: 'img', status: 'determined', scope: 'page', langs: ['cn'], componentId: '50:2', parentId: '10:2' },
    { id: '50:2', role: 'img', status: 'determined', scope: 'component-set:50:1', langs: ['cn'], parentId: '50:1' },
    { id: '50:3', role: 'img', status: 'determined', scope: 'component-set:50:1', langs: ['en'], parentId: '50:1' },
    { id: '50:4', role: 'img', status: 'determined', scope: 'component-set:50:1', langs: ['kr'], parentId: '50:1' },
  ]);
  const hit = resolveLocaleImageTarget({ node: nodes.get('10:9'), nodes, lang: 'en', baseLanguage: 'cn' });
  assert.equal(hit.target?.id, '50:3', 'en 必须命中 en 变体根');
  assert.equal(hit.inLangSet, true);
  const kr = resolveLocaleImageTarget({ node: nodes.get('10:9'), nodes, lang: 'kr', baseLanguage: 'cn' });
  assert.equal(kr.target?.id, '50:4');
});

test('E 替换目标：缺目标语言变体时 inLangSet=true 触发 missingImages 闸', () => {
  const nodes = nodesMap([
    { id: '10:9', role: 'img', status: 'determined', scope: 'page', langs: ['cn'], componentId: '50:2', parentId: '10:2' },
    { id: '50:2', role: 'img', status: 'determined', scope: 'component-set:50:1', langs: ['cn'], parentId: '50:1' },
    { id: '50:3', role: 'img', status: 'determined', scope: 'component-set:50:1', langs: ['en'], parentId: '50:1' },
  ]);
  const tw = resolveLocaleImageTarget({ node: nodes.get('10:9'), nodes, lang: 'tw', baseLanguage: 'cn' });
  assert.equal(tw.target, null, '没有 tw 变体不得命中');
  assert.equal(tw.inLangSet, true, 'lang 轴集实例缺语言必须走 missingImages 闸——不能悄悄回落中文');
});

test('E 替换目标：同语言多颗变体是歧义不命中', () => {
  const nodes = nodesMap([
    { id: '10:9', role: 'img', status: 'determined', scope: 'page', langs: ['cn'], componentId: '50:2', parentId: '10:2' },
    { id: '50:2', role: 'img', status: 'determined', scope: 'component-set:50:1', langs: ['cn'], parentId: '50:1' },
    { id: '50:3', role: 'img', status: 'determined', scope: 'component-set:50:1', langs: ['en'], parentId: '50:1' },
    { id: '50:6', role: 'img', status: 'determined', scope: 'component-set:50:1', langs: ['en'], parentId: '50:1' },
  ]);
  const en = resolveLocaleImageTarget({ node: nodes.get('10:9'), nodes, lang: 'en', baseLanguage: 'cn' });
  assert.equal(en.ambiguous, true, '同语言两颗必须按歧义拦下');
});

test('E 替换目标：非 lang 轴实例不进 missingImages 闸（普通 img 语义不变）', () => {
  const nodes = nodesMap([
    { id: '10:9', role: 'img', status: 'determined', scope: 'page', langs: ['cn'], parentId: '10:2' },
  ]);
  const en = resolveLocaleImageTarget({ node: nodes.get('10:9'), nodes, lang: 'en', baseLanguage: 'cn' });
  assert.equal(en.target, null);
  assert.equal(en.inLangSet, false, '普通 img 缺外语图不进新闸——保持旧语义');
});
