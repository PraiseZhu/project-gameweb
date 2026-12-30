import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  ACTION_TYPES, ALIGN_VALUES, COPY_SHORTEN_FLOOR, LANG_WHITELIST_CONTRACT,
  MULTISHEET_CONTRACT, NEW_PARAMS, PARAM_NAMES, TIME_STATE_VARIANTS,
} from '../../spec/onepage.mjs';
import { parseOnePageName } from '../src/onepage/names.mjs';
import { compileOnePage } from '../src/onepage/compile.mjs';
import { renderGuide } from '../../scripts/build-onepage-naming-guide.mjs';

const box = (x, y, w, h) => ({ x, y, width: w, height: h });
const node = (id, name, children = [], extra = {}) => ({
  id, name, type: 'FRAME', absoluteBoundingBox: extra.box || box(0, 0, 400, 300), children, ...extra,
});
const text = (id, name, characters, extra = {}) => ({
  id, name, type: 'TEXT', characters, absoluteBoundingBox: extra.box || box(0, 0, 120, 24),
  style: { fontFamily: 'FakeSans', fontWeight: 400, fontSize: 20 }, ...extra,
});
const page = (children) => node('page', 'cn_pc', [
  node('s1', 'sec/1-首页', [], { box: box(0, 0, 1920, 1080) }),
  node('s2', 'sec/2-奖励', children, { box: box(0, 1080, 1920, 1080) }),
], { box: box(0, 0, 1920, 2160) });
const allNodes = (inv) => [
  ...(inv.nodes || []),
  ...(inv.attachments?.modals || []).flatMap((item) => item.nodes || []),
  ...(inv.attachments?.componentSets || []).flatMap((item) => item.nodes || []),
];
const hasIssue = (inv, code) => inv.issues.some((item) => item.code === code);

test('Wave 2-H 契约常量冻结且参数/动作枚举同步扩展', () => {
  assert.equal(PARAM_NAMES.length, 20);
  assert.equal(NEW_PARAMS.length, 12);
  assert.ok(PARAM_NAMES.includes('back'));
  assert.ok(PARAM_NAMES.includes('align'));
  assert.ok(ACTION_TYPES.includes('back-modal'));
  assert.deepEqual(ALIGN_VALUES, ['v-center']);
  assert.ok(Object.isFrozen(ALIGN_VALUES));
  assert.deepEqual(TIME_STATE_VARIANTS, ['disable', 'disabled']);
  assert.equal(MULTISHEET_CONTRACT.schema, 'l10n-multisheet/v1');
  assert.deepEqual(MULTISHEET_CONTRACT.topLevelKeys, ['sheets', 'tables']);
  assert.equal(LANG_WHITELIST_CONTRACT.defaultTemplatePath, 'standards/one-page/config/lang-whitelist.json');
  assert.equal(LANG_WHITELIST_CONTRACT.standardRepoMustBeEmpty, true);
  assert.equal(COPY_SHORTEN_FLOOR.mobile, 10);
  assert.equal(COPY_SHORTEN_FLOOR.desktop, 12);
});

test('@back 只允许 btn/hot 且必须指向 modal/<弹窗名>', () => {
  for (const name of ['btn/返回@back=modal/主弹窗', 'hot/返回热区@back=modal/主弹窗']) {
    const parsed = parseOnePageName(name);
    assert.deepEqual(parsed.problems, [], name);
    assert.equal(parsed.params.back, 'modal/主弹窗');
  }
  assert.ok(parseOnePageName('btn/返回@back=详情').problems.includes('@back 必须指向 modal/<弹窗名>'));
  assert.ok(parseOnePageName('btn/返回@back=modal/').problems.includes('@back 必须指向 modal/<弹窗名>'));
  assert.ok(parseOnePageName('grp/返回@back=modal/主弹窗').problems.some((item) => item.includes('不适用于 grp')));
});

test('@align 只允许指定角色且只接受 v-center', () => {
  for (const name of [
    'grp/正文@align=v-center',
    'switch/轮播@align=v-center',
    'item/卡片@align=v-center',
    '正文@align=v-center',
  ]) {
    const parsed = parseOnePageName(name, { type: 'TEXT', characters: '其它正文' });
    assert.deepEqual(parsed.problems, [], name);
    assert.equal(parsed.params.align, 'v-center');
  }
  assert.ok(parseOnePageName('grp/正文@align=center').problems.includes('@align 只接受 v-center'));
  assert.ok(parseOnePageName('img/图@align=v-center').problems.some((item) => item.includes('不适用于 img')));
  assert.ok(parseOnePageName('btn/按钮@align=v-center').problems.some((item) => item.includes('不适用于 btn')));
});

test('编译 @back：合法跨弹窗返回写入 back-modal 动作与 modal-back 关系', () => {
  const doc = node('page', 'cn_pc', [
    node('m1', 'modal/主弹窗', [node('m1c', 'grp/内容')], { box: box(0, 0, 400, 300) }),
    node('m2', 'modal/副弹窗', [
      node('back', 'btn/返回@back=modal/主弹窗', [], { box: box(10, 10, 80, 40) }),
    ], { box: box(500, 0, 400, 300) }),
    node('s1', 'sec/1-首页', [
      node('open', 'btn/打开@go=modal/副弹窗', [], { box: box(0, 0, 100, 40) }),
    ], { box: box(0, 0, 1920, 1080) }),
  ], { box: box(0, 0, 1920, 1080) });
  const inv = compileOnePage(doc, { requestedNodeId: 'page', config: {} });
  assert.equal(inv.ok, true, JSON.stringify(inv.issues));
  const back = allNodes(inv).find((item) => item.id === 'back');
  assert.equal(back.action.type, 'back-modal');
  assert.equal(back.action.source, 'figma:name:@back');
  assert.equal(back.action.fromModal.id, 'm2');
  assert.equal(back.action.targets[0].id, 'm1');
  const relation = inv.relations.find((row) => row.kind === 'modal-back');
  assert.equal(relation.from.id, 'back');
  assert.equal(relation.to.id, 'm1');
  assert.equal(relation.source, 'figma:name:@back');
});

test('编译 @back 反例：指自身、弹窗外、与 @go 冲突', () => {
  const selfDoc = node('page', 'cn_pc', [
    node('m1', 'modal/主弹窗', [node('back', 'btn/返回@back=modal/主弹窗')]),
    node('s1', 'sec/1-首页'),
  ], { box: box(0, 0, 1920, 1080) });
  const selfInv = compileOnePage(selfDoc, { requestedNodeId: 'page', config: {} });
  assert.ok(hasIssue(selfInv, 'BACK_SELF_MODAL'), JSON.stringify(selfInv.issues));

  const outsideDoc = node('page', 'cn_pc', [
    node('m1', 'modal/主弹窗'),
    node('s1', 'sec/1-首页', [node('back', 'btn/返回@back=modal/主弹窗')]),
  ], { box: box(0, 0, 1920, 1080) });
  const outsideInv = compileOnePage(outsideDoc, { requestedNodeId: 'page', config: {} });
  assert.ok(hasIssue(outsideInv, 'BACK_OUTSIDE_MODAL'), JSON.stringify(outsideInv.issues));

  const conflictDoc = node('page', 'cn_pc', [
    node('m1', 'modal/主弹窗'),
    node('m2', 'modal/副弹窗', [node('back', 'btn/返回@back=modal/主弹窗@go=modal/主弹窗')]),
    node('s1', 'sec/1-首页', [node('open', 'btn/打开@go=modal/副弹窗')]),
  ], { box: box(0, 0, 1920, 1080) });
  const conflictInv = compileOnePage(conflictDoc, { requestedNodeId: 'page', config: {} });
  assert.ok(hasIssue(conflictInv, 'ACTION_CONFLICT'), JSON.stringify(conflictInv.issues));
});

test('编译 @align=v-center 写入 verticalAlign，非法值不写入', () => {
  const inv = compileOnePage(page([
    node('g', 'grp/说明正文@align=v-center'),
    node('sw', 'switch/轮播@align=v-center'),
  ]), { requestedNodeId: 'page', config: {} });
  assert.equal(inv.ok, true, JSON.stringify(inv.issues));
  const group = inv.nodes.find((item) => item.id === 'g');
  assert.deepEqual(group.verticalAlign, { mode: 'center', source: 'figma:name:@align' });
  assert.deepEqual(inv.nodes.find((item) => item.id === 'sw').verticalAlign, { mode: 'center', source: 'figma:name:@align' });

  const invalid = compileOnePage(page([node('g', 'grp/说明@align=middle')]), { requestedNodeId: 'page', config: {} });
  assert.ok(hasIssue(invalid, 'NAME'));
  assert.equal(invalid.nodes.find((item) => item.id === 'g').verticalAlign, undefined);
});

test('编译器识别超宽弹窗底图：超过画布宽标记 cover-crop，不超宽不标记', () => {
  const doc = node('page', 'cn_pc', [
    node('m1', 'modal/详情', [
      node('bg-wide', 'bg/超宽背景', [], { box: box(-200, 0, 2320, 1080) }),
      node('img-wide', 'img/超宽素材', [], { box: box(0, 0, 2000, 1080) }),
    ], { box: box(0, 0, 1920, 1080) }),
    node('m2', 'modal/窄弹窗', [
      node('bg-normal', 'bg/正常背景', [], { box: box(0, 0, 1920, 1080) }),
    ], { box: box(0, 0, 1920, 1080) }),
    node('s1', 'sec/1-首页', [], { box: box(0, 0, 1920, 1080) }),
  ], { box: box(0, 0, 1920, 1080) });
  const inv = compileOnePage(doc, { requestedNodeId: 'page', config: {} });
  assert.equal(inv.ok, true, JSON.stringify(inv.issues));
  const nodes = allNodes(inv);
  const wideBg = nodes.find((item) => item.id === 'bg-wide');
  assert.equal(wideBg.wideModalBackdrop.wide, true);
  assert.equal(wideBg.wideModalBackdrop.modalId, 'm1');
  assert.equal(wideBg.wideModalBackdrop.nodeWidth, 2320);
  assert.equal(wideBg.wideModalBackdrop.canvasWidth, 1920);
  assert.equal(wideBg.wideModalBackdrop.overflowPx, 400);
  assert.equal(wideBg.wideModalBackdrop.layoutMode, 'viewport-cover-crop-x');
  assert.equal(nodes.find((item) => item.id === 'img-wide').wideModalBackdrop.overflowPx, 80);
  assert.equal(nodes.find((item) => item.id === 'bg-normal').wideModalBackdrop, undefined);
  const m1 = inv.attachments.modals.find((item) => item.id === 'm1').nodes.find((item) => item.id === 'm1');
  assert.equal(m1.wideBackdrop.nodeId, 'bg-wide');
  assert.equal(m1.wideBackdrop.nodeWidth, 2320);
  const m2 = inv.attachments.modals.find((item) => item.id === 'm2').nodes.find((item) => item.id === 'm2');
  assert.equal(m2.wideBackdrop, undefined);
});

test('编译器识别 disable 时间态变体并诊断重复写法', () => {
  const disableVar = node('v-disable', 'state=disable', [], { type: 'COMPONENT' });
  const normalVar = node('v-normal', 'state=normal', [], { type: 'COMPONENT' });
  const set = node('set-time', 'grp/时间态', [disableVar, normalVar], {
    type: 'COMPONENT_SET',
    componentPropertyDefinitions: { state: { type: 'VARIANT', variantOptions: ['disable', 'normal'] } },
  });
  const shelf = node('shelf', '货架', [page([node('inst', 'grp/时间态', [], { type: 'INSTANCE', componentId: 'v-normal' })]), set]);
  const inv = compileOnePage(shelf, { requestedNodeId: 'page', config: {} });
  assert.equal(inv.ok, true, JSON.stringify(inv.issues));
  const record = inv.attachments.componentSets.find((item) => item.id === 'set-time');
  assert.deepEqual(record.timeStateVariants, {
    hasDisable: true,
    canonicalState: 'disable',
    property: 'state',
    values: ['disable'],
    disableVariantIds: ['v-disable'],
  });
  const variantNode = allNodes(inv).find((item) => item.id === 'v-disable');
  assert.equal(variantNode.timeStateVariants.property, 'state');

  const dupSet = node('set-dup', 'grp/重复态', [
    node('d1', 'state=disable', [], { type: 'COMPONENT' }),
    node('d2', 'state=disabled', [], { type: 'COMPONENT' }),
  ], {
    type: 'COMPONENT_SET',
    componentPropertyDefinitions: { state: { type: 'VARIANT', variantOptions: ['disable', 'disabled'] } },
  });
  const dupShelf = node('shelf', '货架', [page([node('inst-dup', 'grp/重复态', [], { type: 'INSTANCE', componentId: 'd1' })]), dupSet]);
  const dupInv = compileOnePage(dupShelf, { requestedNodeId: 'page', config: {} });
  assert.ok(hasIssue(dupInv, 'TIME_STATE_VARIANT_DUPLICATE'), JSON.stringify(dupInv.issues));
  assert.equal(dupInv.attachments.componentSets.find((item) => item.id === 'set-dup').timeStateVariants.values.length, 2);
});

test('速查与机器规则文档同步 @back 与 @align', () => {
  const { html, md } = renderGuide();
  const rules = readFileSync(new URL('../docs/ONEPAGE-RULES.md', import.meta.url), 'utf8');
  for (const content of [html, md]) {
    assert.match(content, /@back=modal\//);
    assert.match(content, /@align=v-center/);
    assert.match(content, /20 个 @ 参数|20 个参数名|20\/20/);
  }
  assert.match(rules, /@back/);
  assert.match(rules, /@align/);
  assert.equal(md.includes('19 行参数对照') || md.includes('20/20'), true);
});
