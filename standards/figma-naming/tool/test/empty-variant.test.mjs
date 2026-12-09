// Issue #222 PR-A ②：switch 状态变体里画的空态。
// 组件集内含 @part=empty 的变体就是空态变体，编译要把它和「使用该组件集的页面 switch 实例」
// 关联为 empty 关系；词表「空状态/空态/empty」只用于报错提示，不用于认定。
import test from 'node:test';
import assert from 'node:assert/strict';
import { compileOnePage } from '../src/onepage/compile.mjs';

const node = (id,name,children=[],extra={}) => ({id,name,type:'FRAME',absoluteBoundingBox:{x:40,y:20,width:400,height:300},children,...extra});
const text = (id,name,characters='示例') => node(id,name,[],{type:'TEXT',characters});
// switch/视频轮播 形态：列表画在变体里，空态标在「空状态」变体内。
const fixture = (emptyVariantName, emptyMarked = true, extraVariants = []) => {
  const items = [node('item1','item/卡@template',[text('name','名称@field=name')])];
  const withVideo = node('v1','Property 1=有视频',[
    node('list','list/视频@data=list:videos',items,{layoutMode:'HORIZONTAL'}),
  ],{type:'COMPONENT'});
  const emptyChildren = emptyMarked ? [node('e1','grp/空状态@part=empty',[text('et','占位文案','占位文案')])] : [node('e1','grp/空态装饰')];
  const emptyVariant = node('v2',emptyVariantName,emptyChildren,{type:'COMPONENT'});
  const variants = [withVideo, emptyVariant, ...extraVariants];
  const set = node('set','switch/视频轮播',variants,{type:'COMPONENT_SET',
    componentPropertyDefinitions:{'Property 1':{type:'VARIANT',variantOptions:variants.map((v)=>v.name.split('=').at(-1))}}});
  // Figma 实例把变体内容以实例子节点形式暴露：list 画在变体里时，实例有自己的 list 子树。
  const instance = node('inst','switch/视频轮播',[
    node('inst-list','list/视频@data=list:videos',[
      node('inst-item','item/卡@template',[text('inst-name','名称@field=name')]),
    ],{layoutMode:'HORIZONTAL'}),
  ],{type:'INSTANCE',componentId:'v1'});
  const document = node('page','cn_pc',[
    node('s1','sec/1-首页'),
    node('s2','sec/2-视频',[instance]),
    set,
  ]);
  return document;
};
const config = { bindings: { 'sec/2::switch/视频轮播': { pagination:{ kind:'cards', list:'list/视频', perPage:2 } } } };
const compile = (document) => compileOnePage(document,{requestedNodeId:'page',config,data:{videos:[{name:'x'}]}});
const empties = (inv) => inv.relations.filter((r) => r.kind === 'empty');

test('空态变体：组件集变体内的 @part=empty 关联到使用该组件集的页面 switch 实例', () => {
  const inv = compile(fixture('Property 1=空状态'));
  assert.equal(inv.ok, true, JSON.stringify(inv.issues));
  const rows = empties(inv);
  assert.equal(rows.length, 1, '恰好一条 empty 关系');
  assert.equal(rows[0].from.id, 'e1');
  assert.equal(rows[0].to.id, 'inst');
  assert.equal(rows[0].to.scope, 'page');
  assert.match(rows[0].source ?? '', /component-set:variant/);
});

test('空态变体：非空态变体照常承载数据，关系指向的是实例而不是变体', () => {
  const inv = compile(fixture('Property 1=空状态'));
  assert.equal(inv.ok, true, JSON.stringify(inv.issues));
  const rows = empties(inv);
  assert.notEqual(rows[0].to.id, 'v1', '不能指到当前使用的有视频变体');
  assert.notEqual(rows[0].to.id, 'v2', '不能指回空态变体自身');
});

test('EMPTY_VARIANT_UNMARKED：变体值落在封闭词表但变体内没有 @part=empty 时报错，不猜、不成卡依据', () => {
  for (const value of ['空状态','空态','empty']) {
    const inv = compile(fixture('Property 1=' + value, false));
    const rows = inv.issues.filter((issue) => issue.code === 'EMPTY_VARIANT_UNMARKED');
    assert.equal(rows.length, 1, value + ' 要报 UNMARKED');
    assert.match(rows[0].message, /set/);
    assert.equal(empties(inv).length, 0, '未标记不建关系');
  }
  // 词表只用于报错：其它名字的变体没有 @part=empty 不报错
  const silent = compile(fixture('Property 1=加载失败', false));
  assert.equal(silent.issues.filter((issue) => issue.code === 'EMPTY_VARIANT_UNMARKED').length, 0);
});

test('EMPTY_VARIANT_AMBIGUOUS：同一组件集多个变体含 @part=empty 时报错', () => {
  const third = node('v3','Property 1=加载中',[node('e2','grp/加载空@part=empty')],{type:'COMPONENT'});
  const inv = compile(fixture('Property 1=空状态', true, [third]));
  const rows = inv.issues.filter((issue) => issue.code === 'EMPTY_VARIANT_AMBIGUOUS');
  assert.equal(rows.length, 1);
  assert.equal(empties(inv).length, 0, '歧义时不猜任何关系');
});

test('空态变体不破坏普通空态与分页形态：祖先链空态行为不变，cards 分页不被当成页签', () => {
  // 祖先链空态（列表旁）行为不变：直接画在 list 外的 @part=empty 仍按 figma:ancestor 关联
  const withSibling = compileOnePage(node('page','cn_pc',[
    node('s1','sec/1-首页'),
    node('s2','sec/2-视频',[
      node('sw','switch/轮播',[node('l1','list/视频@data=list:videos',[node('it','item/卡@template',[text('tn','名称@field=name')])],{layoutMode:'HORIZONTAL'})]),
      node('sibling-empty','grp/空@part=empty@for=list/视频'),
    ]),
  ]),{requestedNodeId:'page',config:{ bindings: { 'sec/2::switch/轮播': { pagination:{ kind:'cards', list:'list/视频', perPage:2 } } } },data:{videos:[]}});
  assert.equal(withSibling.ok, true, JSON.stringify(withSibling.issues));
  const siblingRows = empties(withSibling);
  assert.equal(siblingRows.length, 1);
  assert.match(siblingRows[0].source ?? '', /for|ancestor/);
  // 空态变体形态下 switch 仍是 cards 分页，不因为多一个空态变体被当成多页轮播或页签
  const inv = compile(fixture('Property 1=空状态'));
  assert.equal(inv.ok, true, JSON.stringify(inv.issues));
  const inst = inv.nodes.find((node) => node.id === 'inst');
  assert.equal(inst.pagination?.kind, 'cards');
  assert.equal(inv.issues.filter((issue) => /TAB_VARIANT_MISMATCH/.test(issue.code)).length, 0);
});

test('empty 关系带结构化 evidence（componentSetId/variantId），可审计', () => {
  const inv = compile(fixture('Property 1=空状态'));
  const rows = empties(inv);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].evidence, { componentSetId:'set', variantId:'v2' });
});

test('一个已标空态变体 + 另一个词表命中未标：关系照建、未标变体仍报 UNMARKED', () => {
  const stray = node('v3','Property 1=empty',[node('e9','grp/装饰')],{type:'COMPONENT'});
  const inv = compile(fixture('Property 1=空状态', true, [stray]));
  const rows = inv.issues.filter((issue) => issue.code === 'EMPTY_VARIANT_UNMARKED');
  assert.equal(rows.length, 1, '第二个词表命中未标变体必须报');
  assert.match(rows[0].message, /v3/);
  const built = empties(inv);
  assert.equal(built.length, 1, '已标变体照常建关系');
  assert.equal(built[0].evidence?.variantId, 'v2');
});

test('非 switch 使用的组件集有 empty 命名变体不报错、不阻断页面', () => {
  // img/icon 组件集：变体名为「Property 1=empty」但没有 @part=empty，
  // 且页面上没有任何 switch 实例使用这个组件集 —— 不得报 EMPTY_VARIANT_UNMARKED。
  const iconVariant = node('iv1','Property 1=empty',[node('id1','shape')],{type:'COMPONENT'});
  const iconSet = node('iset','img/icon',[iconVariant],{type:'COMPONENT_SET',
    componentPropertyDefinitions:{'Property 1':{type:'VARIANT',variantOptions:['empty']}}});
  const iconInstance = node('iinst','img/icon',[],{type:'INSTANCE',componentId:'iv1'});
  const document = node('page','cn_pc',[
    node('s1','sec/1-首页'),
    node('s2','sec/2-视频',[iconInstance]),
    iconSet,
  ]);
  const inv = compileOnePage(document,{requestedNodeId:'page',config:{},data:{}});
  const issues = inv.issues.filter((issue) => /EMPTY_VARIANT/.test(issue.code));
  assert.equal(issues.length, 0, '非 switch 组件集不得触发 EMPTY_VARIANT_*');
  assert.equal(empties(inv).length, 0, '也不建立任何 empty 关系');
});

test('多轴变体（Property 1=empty,Property 2=cn）名称命中词表未标 @part=empty 必须报 UNMARKED', () => {
  // Luna 反例：只按最后一个「=」取值会取到 cn 漏报。
  const emptyAxisVariant = node('mv1','Property 1=empty,Property 2=cn',[node('mx','shape')],{type:'COMPONENT'});
  const normalVariant = node('mv2','Property 1=success,Property 2=cn',[node('my','shape')],{type:'COMPONENT'});
  const set = node('mset','switch/视频轮播',[emptyAxisVariant,normalVariant],{type:'COMPONENT_SET',
    componentPropertyDefinitions:{'Property 1':{type:'VARIANT',variantOptions:['empty','success']},'Property 2':{type:'VARIANT',variantOptions:['cn']}}});
  const instance = node('mi','switch/视频轮播',[],{type:'INSTANCE',componentId:'mv1'});
  const document = node('page','cn_pc',[
    node('s1','sec/1-首页'),
    node('s2','sec/2-视频',[instance]),
    set,
  ]);
  const inv = compileOnePage(document,{requestedNodeId:'page',config:{},data:{}});
  const unmarked = inv.issues.filter((issue) => issue.code === 'EMPTY_VARIANT_UNMARKED');
  assert.ok(unmarked.length >= 1, '多轴 empty 变体未标必须报 UNMARKED');
});

test('AMBIGUOUS 不吞 UNMARKED：两个已标变体 + 一个词表命中未标变体，两种报错都要出', () => {
  const base = fixture('Property 1=空状态');
  const set = base.children.find((n) => n.type === 'COMPONENT_SET');
  // 把原空态变体保留标记（已标之一），再加第二个已标变体 → 歧义；
  // 同时加一个词表命中但未标的变体 → UNMARKED 不能因为歧义分支被吞。
  set.children.push(
    node('v3','Property 1=备用空态',[node('e2x','grp/空态@part=empty',[text('t2','占位')])],{type:'COMPONENT'}),
    node('v4','Property 1=empty,Property 2=cn',[node('x3','shape')],{type:'COMPONENT'}),
  );
  const inv = compile(base);
  const codes = inv.issues.filter((issue) => /EMPTY_VARIANT/.test(issue.code)).map((issue) => issue.code);
  assert.ok(codes.includes('EMPTY_VARIANT_AMBIGUOUS'), '两个已标 → AMBIGUOUS：' + JSON.stringify(codes));
  assert.ok(codes.includes('EMPTY_VARIANT_UNMARKED'), '词表命中未标 → UNMARKED 不被吞：' + JSON.stringify(codes));
  // 歧义分支不建 empty 关系
  assert.equal(empties(inv).length, 0, '歧义时不建 empty 关系');
});
