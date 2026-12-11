// #222 PR-A 回归测试：① panel-data 手答崩溃、② list-empty 空态变体/空态不问人、④ 社媒 external-link 归并与 identity 开发待办。
import assert from 'node:assert/strict';
import test from 'node:test';
import { deriveObligations, obligationCards, validatedDecision, socialIdentityTodos } from '../src/obligations.mjs';
import { applyAnswers } from '../src/apply-answers.mjs';
import { buildDataContractResult, inferDataBinding } from '../src/data-contract.mjs';
import { buildPage } from '../src/c-page-render.mjs';
import { sha256Hex } from '../src/canonical.mjs';
import { byteDigest } from '../src/handoff-check.mjs';

const scope = { scopeVersion:'a'.repeat(64), fileVersion:'1', languages:['cn'] };
const ref = (id, scope = 'page') => ({ id, scope });
const node = (id, role, props = {}) => ({ ...ref(id), name:role + '/' + id, status:'determined', role, ...props });
const relation = (kind, from, to) => ({ kind, from, to, status:'determined' });
const derive = (nodes, relations = [], config, attachments) =>
  deriveObligations({ scope, inventories:{ pc:{ nodes, relations, attachments } }, config });

/** 无 projection 的简单面板：一个 copy 字段节点，稿上无任何 @field/@data 声明。 */
function plainPanelFixture() {
  const section = node('screen','sec',{ label:'1' });
  const owner = node('owner','switch',{ parentId:'screen', pagination:{ kind:'panels', panels:[ref('panelA'),ref('panelB')] } });
  const copy = node('copy1','copy',{ parentId:'panelB', ancestorIds:['screen','owner','panelB'], text:{ characters:'TBD' } });
  const badge = node('badge1','img',{ parentId:'panelB', ancestorIds:['screen','owner','panelB'] });
  const panelA = node('panelA','grp',{ parentId:'owner', ancestorIds:['screen','owner'] });
  const panelB = node('panelB','grp',{ parentId:'owner', ancestorIds:['screen','owner'] });
  return { nodes:[section,owner,panelA,panelB,copy,badge], owner, panelB, copy, badge };
}

test('① 手答 fields（无 projection 面板）落定后规范化为投影形状，流程不崩', async () => {
  const { nodes } = plainPanelFixture();
  const first = derive(nodes);
  const cards = obligationCards(first).filter((card) => card.object === 'panel-data');
  assert.equal(cards.length, 1, JSON.stringify(cards.map((c) => c.id)));
  const card = cards[0];
  const config = applyAnswers({ questions:[card], answers:[{ id:card.id, fingerprint:card.fingerprint, value:{
    fields:[{ nodeId:'copy1', path:'match.score' }, { nodeId:'badge1', path:'match.badge' }],
  } }] });
  const next = derive(nodes, [], config);
  const row = next.obligations.find((item) => item.id === card.obligationId);
  assert.equal(row.status, 'determined');
  const [copyField, badgeField] = row.contract.fields;
  // 归一后的唯一形状：{node:{id,scope}, field:{path(tokens),target,raw,source}, declaration}
  assert.deepEqual(copyField.node, { id:'copy1', scope:'page' });
  assert.deepEqual(copyField.field.path, ['match','score']);
  // 合同层 target 可以为空：角色恢复统一在消费侧 normalizePanelBinding 按渲染节点角色补，
  // 证据不携带 role，已答卡指纹不漂移。
  assert.equal(copyField.field.target, null);
  assert.equal(copyField.field.raw, 'match.score');
  assert.equal(copyField.field.source, 'b2-answer');
  assert.equal(copyField.nodeId, undefined);
  assert.deepEqual(badgeField.field.path, ['match','badge']);
  assert.equal(badgeField.field.target, null);
  // 消费侧恢复验证：copy→text、img→image
  const { normalizePanelBinding } = await import('../src/data-contract.mjs');
  assert.equal(normalizePanelBinding(copyField, null, { roleHint:'text' }).field.target, 'text');
  assert.equal(normalizePanelBinding(badgeField, null, { roleHint:'image' }).field.target, 'image');
});

test('① 手答 fields 保留 figma 声明 target，data 槽位形状兼容', () => {
  const { nodes } = plainPanelFixture();
  const list = node('list1','list',{ parentId:'panelB', ancestorIds:['screen','owner','panelB'], params:{ data:'list:rows' } });
  const item = node('item1','item',{ parentId:'list1', ancestorIds:['screen','owner','panelB','list1'], params:{ template:true } });
  const name = node('name1','copy',{ parentId:'item1', ancestorIds:['screen','owner','panelB','list1','item1'], params:{ field:'name' },
    bindings:{ field:{ path:['name'], raw:'name', source:'figma:name', target:'text' } } });
  const fixture = [...nodes, list, item, name];
  const first = derive(fixture);
  const card = obligationCards(first).find((row) => row.object === 'panel-data');
  assert.ok(card, '应出 panel-data 卡');
  const config = applyAnswers({ questions:[card], answers:[{ id:card.id, fingerprint:card.fingerprint, value:{
    fields:[{ nodeId:'name1', path:'rows[0].name' }],
  } }] });
  const next = derive(fixture, [], config);
  const row = next.obligations.find((item) => item.id === card.obligationId);
  assert.equal(row.status, 'determined');
  const [field] = row.contract.fields;
  assert.equal(field.field.target, 'text', 'role=copy 推定 text 目标');
  assert.equal(field.declaration, 'name', '保留稿上 params.field 声明原文');
});

test('① 手答直接答 list/slots 槽位节点：保留 data 声明形状，只更新 data.path/来源', () => {
  const { nodes } = plainPanelFixture();
  // list1 已带完整 dataBinding（kind/template/mapping/missing），但路径需要手答修正；
  // item 内的 name 只有声明没有绑定 → 面板出卡
  const list = node('list1','list',{
    parentId:'panelB', ancestorIds:['screen','owner','panelB'],
    params:{ data:'list:rows' },
    dataBinding:{ kind:'list', path:['stale'], template:ref('item1'),
      mapping:{ kind:'array-order' }, missing:'pending' },
  });
  const item = node('item1','item',{ parentId:'list1', ancestorIds:['screen','owner','panelB','list1'], params:{ template:true } });
  const name = node('name1','copy',{ parentId:'item1', ancestorIds:['screen','owner','panelB','list1','item1'], params:{ field:'name' } });
  const fixture = [...nodes, list, item, name];
  const first = derive(fixture);
  const card = obligationCards(first).find((row) => row.object === 'panel-data');
  assert.ok(card, '应出 panel-data 卡');
  const config = applyAnswers({ questions:[card], answers:[{ id:card.id, fingerprint:card.fingerprint, value:{
    fields:[{ nodeId:'list1', path:'rows' }],
  } }] });
  const next = derive(fixture, [], config);
  const row = next.obligations.find((item) => item.id === card.obligationId);
  assert.equal(row.status, 'determined');
  const [entry] = row.contract.fields;
  // data 形状必须保留：kind/template/mapping/missing 不丢，只更新 path 与来源，不得生成 field
  assert.equal(entry.field, undefined, 'list 接收器不得被写成普通 field');
  assert.ok(entry.data, '必须保留 data 槽位');
  assert.equal(entry.data.kind, 'list');
  assert.deepEqual(entry.data.path, ['rows'], '回答的路径更新 data.path');
  assert.equal(entry.data.source, 'b2-answer');
  assert.deepEqual(entry.data.template, ref('item1'), 'template 保留');
  assert.deepEqual(entry.data.mapping, { kind:'array-order' }, 'mapping 保留');
  assert.equal(entry.data.missing, 'pending', 'missing 保留');
  assert.equal(entry.declaration, 'list:rows', '保留稿上声明原文');
  // data-contract 推断不崩溃且产出 list 结构字段（带上 evidence.projection 与真实流程一致）
  const projection = { fields:[
    { node:{ id:'list1', scope:'page' }, data:{ kind:'list', path:['rows'], template:ref('item1'),
      mapping:{ kind:'array-order' }, missing:'pending', source:'figma:name' } },
  ] };
  const inventories = { pc:{ nodes:[node('screen','sec',{ label:'1' })], relations:[] } };
  const result = buildDataContractResult({ inventories, config:{}, languages:['cn'],
    obligations:{ obligations:[{ ...row, end:'pc', evidence:{ ...row.evidence, projection } }] } });
  const listField = result.fields.find((item) => item.bindingKind === 'list');
  assert.ok(listField, '推断出 list 结构字段');
  assert.equal(listField.template?.id ?? listField.template, 'item1');
  assert.equal(listField.missing, 'pending');
});

test('① 手答 fields 引用非 candidates 节点仍被拒', () => {
  const { nodes } = plainPanelFixture();
  const first = derive(nodes);
  const card = obligationCards(first).find((row) => row.object === 'panel-data');
  assert.throws(() => applyAnswers({ questions:[card], answers:[{ id:card.id, fingerprint:card.fingerprint, value:{
    fields:[{ nodeId:'ghost-not-in-panel', path:'match.score' }],
  } }] }), /缺合法义务确认值/);
  assert.throws(() => applyAnswers({ questions:[card], answers:[{ id:card.id, fingerprint:card.fingerprint, value:{
    fields:[{ nodeId:'copy1', path:'match score' }],
  } }] }), /缺合法义务确认值/, '非法路径仍拒绝');
});

test('① same-structure 在无 projection 时不出合同，有 projection 时合同原样', async () => {
  const { panelBindingProjection } = await import('../src/panel-bindings.mjs');
  const { checkObligationAnswer } = await import('../src/obligations.mjs');
  const component = (id, parentId, role, params, layout) => ({ id, parentId, role, params, layout, scope:'component-set:variant' });
  const content = [component('root','variant','list',{ data:'slots:regional.groups' }),
    component('group','root','item',{}), component('players','group','list',{ data:'list:players' },{ layoutMode:'VERTICAL' }),
    component('player','players','item',{ template:true }), component('name','player','copy',{ field:'name' })];
  const defaults = [{ dataBinding:{ kind:'slots', slots:[ref('default-group')],
    mapping:{ kind:'key', field:'groupId', keys:['A'] }, missing:'design-default' } }];
  const projection = panelBindingProjection(content, defaults);
  assert.equal(checkObligationAnswer({ object:'panel-data', evidence:{} }, { bindings:'same-structure' }, []), false);
  assert.equal(checkObligationAnswer({ object:'panel-data', evidence:{ projection } }, { bindings:'same-structure' }, []), true);
});

test('① data-contract 兼容双形状：旧 {nodeId,path} 配置不崩溃并推断字段', () => {
  const obligations = { obligations:[
    { id:'pd1', kind:'panel-data', end:'pc', status:'determined', subject:ref('panel'), screen:ref('screen'),
      evidence:{ projection:{ fields:[] } },
      contract:{ fields:[{ nodeId:'copy1', path:'match.score' }] } },
    { id:'pd2', kind:'panel-data', end:'pc', status:'determined', subject:ref('panel'), screen:ref('screen'),
      evidence:{ projection:{ fields:[] } },
      contract:{ fields:[{ node:{ id:'copy2', scope:'page' }, field:{ path:['match','badge'], target:'image', raw:'match.badge', source:'b2-answer' } }] } },
  ] };
  const inventories = { pc:{ nodes:[{ id:'screen', role:'sec', scope:'page', status:'determined' }], relations:[] } };
  const before = () => buildDataContractResult({ inventories, config:{}, languages:['cn'], obligations });
  assert.doesNotThrow(before);
  const result = before();
  const paths = result.fields.map((row) => row.path);
  assert.ok(paths.some((row) => row.includes('match') && row.includes('score')), JSON.stringify(paths));
  assert.ok(paths.some((row) => row.includes('match') && row.includes('badge')), JSON.stringify(paths));
});

test('① 旧 {nodeId,path} 从 evidence.projection 恢复 scope/target/data/bindingKind', () => {
  const scope2 = 'component-set:set';
  const projection = { fields:[
    { node:{ id:'copy1', scope:scope2 }, field:{ path:['match','score'], target:'text', raw:'score', source:'figma:name' } },
    { node:{ id:'list9', scope:scope2 }, data:{ kind:'list', path:['rows'], template:{ id:'itemX', scope:scope2 },
      mapping:{ kind:'array-order' }, missing:'pending', source:'figma:name' } },
  ] };
  const obligations = { obligations:[
    { id:'pd1', kind:'panel-data', end:'pc', status:'determined', subject:ref('panel'), screen:ref('screen'),
      evidence:{ projection },
      // 旧手答形状：无 .node/.field/.data，仅靠投影元数据恢复
      contract:{ fields:[{ nodeId:'copy1', path:'match.score' }, { nodeId:'list9', path:'rows' }] } },
  ] };
  const inventories = { pc:{ nodes:[{ id:'screen', role:'sec', scope:'page', status:'determined' }], relations:[] } };
  const result = buildDataContractResult({ inventories, config:{}, languages:['cn'], obligations });
  const field = result.fields.find((row) => row.bindingKind === 'field');
  assert.ok(field, '推断出文本字段');
  assert.equal(field.target, 'text', 'target 从投影恢复而不是 null');
  // scope/target/data 形状从投影恢复：直接对单条旧形状绑定走推断映射
  const inferredCopy = inferDataBinding({ nodeId:'copy1', path:'match.score' }, projection, ref('screen'));
  assert.equal(inferredCopy.scope, scope2, 'scope 从投影恢复为 component-set');
  assert.equal(inferredCopy.bindings.field.target, 'text', 'target 恢复为 text');
  assert.deepEqual(inferredCopy.bindings.field.path, ['match','score']);
  const inferredList = inferDataBinding({ nodeId:'list9', path:'rows' }, projection, ref('screen'));
  assert.equal(inferredList.dataBinding?.kind, 'list', 'list 槽位保持 data 形状不被写成 field');
  assert.equal(inferredList.dataBinding.template?.id, 'itemX');
  assert.equal(inferredList.dataBinding.missing, 'pending');
  assert.deepEqual(inferredList.dataBinding.path, ['rows'], '回答路径生效');
  assert.equal(inferredList.scope, scope2);
  const structure = result.fields.find((row) => row.bindingKind === 'list');
  assert.ok(structure, '推断出 list 结构字段而不是把 list9 写成普通 field');
  assert.equal(structure.template?.id ?? structure.template, 'itemX', 'template 从投影 data 恢复');
  assert.equal(structure.missing, 'pending');
  assert.deepEqual(structure.tokens, ['rows'], '回答路径生效');
});

test('① 渲染侧 obligationField 双读：旧手答形状在实例面板内落字段绑定', () => {
  const panelScope = 'component-set:set';
  const instanceId = 'I1462:1;99:1';
  const setNodes = [
    { id:'variantA', scope:panelScope, role:null, status:'determined', type:'COMPONENT',
      box:{ x:0, y:0, w:100, h:100 }, pageBox:{ x:0, y:0, w:100, h:100 }, parentBox:{ x:0, y:0, w:100, h:100 } },
    { id:'inner-copy', scope:panelScope, role:'copy', status:'determined', type:'TEXT', parentId:'variantA', ancestorIds:['variantA'],
      text:{ characters:'待定', fontFamily:'Fixture', fontWeight:400 }, box:{ x:0, y:0, w:80, h:20 }, pageBox:{ x:0, y:0, w:80, h:20 }, parentBox:{ x:0, y:0, w:100, h:100 } },
  ];
  const set = {
    id:'set', variants:[{ id:'variantA', name:'state=a', nodes:setNodes }],
    nodes:setNodes,
  };
  const owner = node('owner','switch',{ type:'INSTANCE', parentId:'screen', pagination:{ kind:'panels', panels:[{ id:'variantA', scope:panelScope }] },
    box:{ x:0, y:0, w:100, h:100 }, pageBox:{ x:0, y:0, w:100, h:100 }, parentBox:{ x:0, y:0, w:390, h:844 } });
  // 生产清单里实例后代以 I{instance};{master} 形式平铺在页面层，祖先链含 owner
  const instCopy = node('Iowner;inner-copy','copy',{
    type:'TEXT', parentId:'owner', ancestorIds:['owner'],
    text:{ characters:'待定', fontFamily:'Fixture', fontWeight:400 },
    box:{ x:0, y:0, w:80, h:20 }, pageBox:{ x:0, y:0, w:80, h:20 }, parentBox:{ x:0, y:0, w:100, h:100 },
  });
  const inventory = {
    nodes:[ node('screen','sec',{ label:'1', box:{ x:0, y:0, w:390, h:844 }, pageBox:{ x:0, y:0, w:390, h:844 }, parentBox:{ x:0, y:0, w:390, h:844 } }), owner, instCopy ],
    relations:[ relation('instance-uses-variant', ref('owner'), { id:'variantA', scope:panelScope, componentSetId:'set' }),
    relation('component-set-has-variant', { id:'set', scope:'component-set' }, { id:'variantA', scope:panelScope }) ],
    attachments:{ componentSets:[set] },
  };
  const legacy = { schema:'onepage-obligations/v1', obligations:[
    { id:'pd', kind:'panel-data', end:'pc', status:'determined', subject:ref('variantA', panelScope), screen:ref('screen'),
      evidence:{ owner:ref('owner') },
      contract:{ fields:[{ nodeId:'inner-copy', path:'match.score' }] } },
  ] };
  const build = (obligations) => buildPage({ baseLanguage:'cn', ends:['pc'], inventories:{ pc:inventory }, manifest:{ assets:[], fonts:[{ sha256:'a'.repeat(64), faces:['Fixture/400'], path:'css/font/' + 'a'.repeat(64) + '.woff2' }] }, pairing:{}, obligations });
  const page = build(legacy);
  const config = JSON.parse(JSON.parse(page.files['js/config.js'].match(/JSON\.parse\((.*)\)/)[1]));
  const copyNode = page.trace.nodes.find((row) => row.nodeId === 'inner-copy' && row.end === 'pc');
  assert.ok(copyNode, JSON.stringify(page.trace.nodes));
  assert.deepEqual(config.bindings[copyNode.domId]?.fields?.field?.path, ['match','score'], JSON.stringify(config.bindings));
});

/* ---------- ④ 社媒 external-link ---------- */

function socialFixture({ count = 6, socialName = '社媒' } = {}) {
  const defScope = 'component-set:3297';
  const variant = { id:'3298', name:'platform=a', scope:defScope, componentSetId:'3297' };
  const nodes = [ node('screen','sec',{ label:'1' }) ];
  const instances = [];
  for (let i = 0; i < count; i += 1) {
    const inst = node('inst' + i,'btn',{
      type:'INSTANCE', parentId:'screen', ancestorIds:['screen'], label:socialName,
      action:{ type:'open-link', key:'social-1', url:null },
    });
    nodes.push(inst);
    instances.push(inst);
  }
  const relations = instances.map((inst) => relation('instance-uses-variant', ref(inst.id), variant));
  const attachments = { componentSets:[{ id:'3297', nodes:[{ id:'3298', scope:defScope }], variants:[variant] }] };
  return { nodes, relations, attachments, instances };
}

test('④ 同组件社媒实例归并为一条义务行，identity 缺失不再成卡而是待开发确认', () => {
  const { nodes, relations, attachments, instances } = socialFixture({ count:6 });
  const config = { links:{ 'social-1':{ url:null } } };
  const result = derive(nodes, relations, config, attachments);
  const rows = result.obligations.filter((row) => row.kind === 'external-link');
  assert.equal(rows.length, 1, JSON.stringify(rows.map((row) => [row.subject, row.status])));
  assert.equal(rows[0].status, 'determined');
  assert.equal(rows[0].contract.key, 'social-1');
  assert.equal(rows[0].contract.identity ?? null, null);
  assert.equal(rows[0].contract.url, null);
  // 归并保留全部实例位置
  assert.equal(rows[0].evidence.instances?.length, 6);
  assert.deepEqual(rows[0].evidence.instances.map((item) => item.id).sort(), instances.map((inst) => inst.id).sort());
  assert.equal(obligationCards(result).filter((card) => card.object === 'external-link').length, 0);
});

test('④ identity 已落定（config 或稿上）不进开发待办、contract 带 identity', () => {
  const { nodes, relations, attachments } = socialFixture({ count:6 });
  const config = { links:{ 'social-1':{ url:null, identity:'discord' } } };
  const result = derive(nodes, relations, config, attachments);
  const rows = result.obligations.filter((row) => row.kind === 'external-link');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'determined');
  assert.equal(rows[0].contract.identity, 'discord');
  // 稿上 action.identity 同样可用
  const painted = nodes.map((item) => item.action ? { ...item, action:{ ...item.action, identity:'x' } } : item);
  const paintedRows = derive(painted, relations, config, attachments).obligations.filter((row) => row.kind === 'external-link');
  assert.equal(paintedRows.length, 1);
  assert.equal(paintedRows[0].contract.identity, 'x');
});

test('④ 测试域名或键冲突仍 needs_b2 成卡；手答 social 允许 identity null', () => {
  const { nodes, relations, attachments } = socialFixture({ count:2 });
  const testy = nodes.map((item) => item.action ? { ...item, action:{ ...item.action, url:'https://example.com/x' } } : item);
  const config = { links:{ 'social-1':{ url:null } } };
  const result = derive(testy, relations, config, attachments);
  const rows = result.obligations.filter((row) => row.kind === 'external-link');
  assert.equal(rows.length, 1, '测试域名仍归并为一行');
  assert.equal(rows[0].status, 'needs_b2');
  const card = obligationCards(result).find((row) => row.object === 'external-link');
  assert.ok(card);
  // 社媒卡手答 identity 可省略（=null），key/url 合法即落定
  const answered = applyAnswers({ questions:[card], answers:[{ id:card.id, fingerprint:card.fingerprint, value:{
    key:'social-1', url:null,
  } }] });
  const next = derive(testy, relations, answered, attachments);
  const after = next.obligations.find((row) => row.id === card.obligationId);
  assert.equal(after.status, 'determined');
  assert.equal(after.contract.identity ?? null, null);
  // 非社媒 external-link 手答仍必须有 identity
  const plain = node('site','btn',{ type:'INSTANCE', parentId:'screen', ancestorIds:['screen'], label:'官网', action:{ type:'open-link', key:'official', url:null } });
  const plainResult = derive([node('screen','sec',{ label:'1' }), plain], [], config);
  const plainRow = plainResult.obligations.find((row) => row.kind === 'external-link');
  assert.equal(plainRow.status, 'determined', '非社媒外链本就从不因 identity 缺失成卡（基线行为不变）');
  assert.equal(obligationCards(plainResult).some((row) => row.object === 'external-link'), false);
});

test('④ 渲染侧 confirmed external-link 按 key 兜底：未做主体的同键实例同样落定', () => {
  const { nodes, relations, attachments, instances } = socialFixture({ count:2 });
  const config = { links:{ 'social-1':{ url:null } } };
  const result = derive(nodes, relations, config, attachments);
  const inventory = { nodes, relations, attachments };
  const page = buildPage({ baseLanguage:'cn', ends:['pc'], inventories:{ pc:inventory }, manifest:{ assets:[], fonts:[] }, pairing:{},
    obligations:{ schema:'onepage-obligations/v1', source:{ frozenPackSha256:null }, obligations:result.obligations } });
  const domIds = instances.map((inst) => page.trace.nodes.find((row) => row.nodeId === inst.id && row.end === 'pc')?.domId).filter(Boolean);
  assert.equal(domIds.length, instances.length, JSON.stringify(page.trace.nodes));
  const parsed = JSON.parse(JSON.parse(page.files['js/config.js'].match(/JSON\.parse\((.*)\)/)[1]));
  for (const domId of domIds) {
    assert.equal(parsed.actions[domId]?.key, 'social-1', `实例 ${domId} 应使用合同键 social-1`);
  }
});

test('④ 无 identity 社媒产生按 key 一条的非阻塞开发待办，identity 落定后消失', async () => {
  const { collectB2 } = await import('../src/b-collect.mjs');
  const { nodes, relations, attachments } = socialFixture({ count:6 });
  const inventory = { nodes, relations, attachments };
  const make = (config) => deriveObligations({ scope, inventories:{ pc:inventory }, config });
  const pending = make({ links:{ 'social-1':{ url:null } } });
  const rows = pending.obligations.filter((row) => row.kind === 'external-link');
  assert.equal(rows.length, 1);
  const todos = collectB2.socialIdentityTodos ? collectB2.socialIdentityTodos(pending) : (await import('../src/obligations.mjs')).socialIdentityTodos(pending);
  assert.equal(todos.length, 1, JSON.stringify(todos));
  assert.equal(todos[0].kind, 'social-identity-pending');
  assert.equal(todos[0].blocking, false);
  assert.equal(todos[0].key, 'social-1');
  assert.equal(todos[0].instances?.length ?? todos[0].count, todos[0].instances?.length ?? 6);
  const confirmed = make({ links:{ 'social-1':{ url:null, identity:'discord' } } });
  const none = (await import('../src/obligations.mjs')).socialIdentityTodos(confirmed);
  assert.equal(none.length, 0);
});

/* ─────────── ② list-empty：空态变体与空态不问人 ─────────── */

/** cards 分页轮播：内部 list + pagination owner。emptyRel 控制 empty 关系有无/来源。 */
function carouselFixture({ withEmptyRelation = false, variantScoped = false } = {}) {
  const section = node('screen','sec',{ label:'2' });
  const list = node('list1','list',{ parentId:'sw1', ancestorIds:['screen','sw1'], dataBinding:{ kind:'list', path:['videos'] } });
  const owner = node('sw1','switch',{ parentId:'screen', ancestorIds:['screen'], pagination:{ kind:'cards', list:ref('list1'), perPage:2 } });
  const nodes = [section, owner, list];
  const relations = [];
  const attachments = {};
  if (withEmptyRelation && !variantScoped) {
    nodes.push(node('e1','grp',{ parentId:'screen', ancestorIds:['screen'], part:'empty', emptyPolicy:{ visibleOn:'successful-zero-items', failureIsEmpty:false } }));
    relations.push(relation('empty', ref('e1'), ref('sw1')));
  }
  if (withEmptyRelation && variantScoped) {
    // 空态画在组件集变体里：节点 scope 为 component-set:set1，祖先含变体（COMPONENT）v-empty
    const setNode = { ...node('set1','COMPONENT_SET',{}), scope:'component-set:set1', type:'COMPONENT_SET', role:null };
    const variantNode = { ...node('v-empty','COMPONENT',{}), scope:'component-set:set1', type:'COMPONENT', role:null, parentId:'set1', ancestorIds:['set1'] };
    const emptyNode = { ...node('e2','grp',{ part:'empty', emptyPolicy:{ visibleOn:'successful-zero-items', failureIsEmpty:false } }),
      scope:'component-set:set1', parentId:'v-empty', ancestorIds:['set1','v-empty'] };
    const withVideo = { ...node('v-full','COMPONENT',{}), scope:'component-set:set1', type:'COMPONENT', role:null, parentId:'set1', ancestorIds:['set1'] };
    relations.push(relation('empty', { id:'e2', scope:'component-set:set1' }, ref('sw1')));
    nodes.push(setNode, variantNode, emptyNode, withVideo);
    attachments.componentSets = [{ id:'set1', scope:'component-set:set1', type:'COMPONENT_SET',
      variants:[{ id:'v-full', nodes:[] }, { id:'v-empty', nodes:[emptyNode] }] }];
  }
  return { nodes, relations, attachments };
}

test('② 找到唯一空态变体（compile 建的 empty 关系）→ determined，合同带节点与变体 id，不出卡', () => {
  const { nodes, relations, attachments } = carouselFixture({ withEmptyRelation:true, variantScoped:true });
  const out = derive(nodes, relations, undefined, attachments.componentSets ? attachments : undefined);
  const rows = out.obligations.filter((item) => item.kind === 'list-empty');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'determined', '不出卡');
  assert.deepEqual(rows[0].contract.node, { id:'e2', scope:'component-set:set1' });
  assert.deepEqual(rows[0].contract.variant, { id:'v-empty', scope:'component-set:set1' });
  assert.equal(rows[0].contract.successOnly, true);
  assert.equal(obligationCards(out).filter((card) => card.object === 'list-empty').length, 0);
});

test('② 祖先链（列表旁）空态行为不变：determined，variant 为 null', () => {
  const { nodes, relations } = carouselFixture({ withEmptyRelation:true });
  const out = derive(nodes, relations);
  const rows = out.obligations.filter((item) => item.kind === 'list-empty');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'determined');
  assert.equal(rows[0].contract.variant, null);
  assert.deepEqual(rows[0].contract.node, { id:'e1', scope:'page' });
});

test('② 稿上什么都没画 → determined {empty:none}，不出卡（9.4d 不显示空态）', () => {
  const { nodes, relations } = carouselFixture({});
  const out = derive(nodes, relations);
  const rows = out.obligations.filter((item) => item.kind === 'list-empty');
  assert.equal(rows.length, 1, '义务行仍在但已定，不成卡');
  assert.equal(rows[0].status, 'determined');
  assert.deepEqual(rows[0].contract, { empty:'none', successOnly:true });
  assert.equal(obligationCards(out).filter((card) => card.object === 'list-empty').length, 0);
});

test('② 校验：{empty:none} 与变体形态接受；{text} 旧配置兼容；node 不在 evidence 拒', () => {
  // facts.empty 由推导期生成：每个条目带上宿主变体（变体画法时），校验成对一致
  const facts = { empty:[
    { id:'e2', scope:'component-set:set1', variant:{ id:'v-empty', scope:'component-set:set1' } },
    { id:'e1', scope:'page' },
  ] };
  const vd = (value) => validatedDecision('list-empty', value, facts, ['cn']);
  assert.deepEqual(vd({ empty:'none', successOnly:true })?.contract, { empty:'none', successOnly:true }, 'none 接受');
  const variantAnswer = { node:{ id:'e2', scope:'component-set:set1' }, variant:{ id:'v-empty', scope:'component-set:set1' }, successOnly:true };
  assert.equal(vd(variantAnswer)?.contract.node.id, 'e2', '变体形态接受');
  assert.equal(vd({ text:'暂无内容', successOnly:true })?.contract.text, '暂无内容', '{text} 兼容');
  assert.ok(!vd({ node:{ id:'ghost', scope:'page' }, successOnly:true }), '非 evidence 节点拒');
  assert.ok(!vd({ empty:'none' }), '缺 successOnly 拒');
});

test('② 校验：错的/不存在的 variant 不能落定；省略 variant 时从 facts 反推唯一变体', () => {
  const facts = { empty:[
    { id:'e2', scope:'component-set:set1', variant:{ id:'v-empty', scope:'component-set:set1' } },
  ] };
  const vd = (value) => validatedDecision('list-empty', value, facts, ['cn']);
  // 错变体拒：e2 的宿主变体是 v-empty，答 v-wrong / v-ghost 都不能落定
  assert.ok(!vd({ node:{ id:'e2', scope:'component-set:set1' }, variant:{ id:'v-wrong', scope:'component-set:set1' }, successOnly:true }), '错变体拒');
  assert.ok(!vd({ node:{ id:'e2', scope:'component-set:set1' }, variant:{ id:'v-ghost', scope:'component-set:set1' }, successOnly:true }), '不存在的变体拒');
  // 不带 variant 时从 facts 反推，合同被补全为唯一宿主变体
  const inferred = vd({ node:{ id:'e2', scope:'component-set:set1' }, successOnly:true });
  assert.ok(inferred?.contract, '省略 variant 仍可落定');
  assert.deepEqual(inferred.contract.variant, { id:'v-empty', scope:'component-set:set1' });
});

test('② 空态变体随页面渲染：data-empty-for 默认隐藏，实例内容照常', () => {
  // 视频轮播形态：list 在实例内部（页作用域），switch 实例用「有视频」变体，空态画在「空状态」变体里
  const scope2 = 'component-set:set1';
  const variantEmpty = { id:'v-empty', scope:scope2, type:'COMPONENT', name:'Property 1=空状态',
    nodes:[
      { id:'v-empty', scope:scope2, type:'COMPONENT', parentId:'set1', ancestorIds:['set1'] },
      { id:'empty-in-variant', scope:scope2, role:'grp', part:'empty', status:'determined', parentId:'v-empty', ancestorIds:['set1','v-empty'],
        box:{x:0,y:0,w:400,h:200}, parentBox:{x:0,y:0,w:400,h:200} },
      { id:'empty-label', scope:scope2, role:'copy', type:'TEXT', status:'determined', parentId:'empty-in-variant', ancestorIds:['set1','v-empty','empty-in-variant'],
        text:{ characters:'COMING SOON', fontFamily:'FakeSans', fontWeight:400, fontSize:16 }, box:{x:0,y:0,w:100,h:20}, parentBox:{x:0,y:0,w:100,h:20} },
    ] };
  const variantFull = { id:'v-full', scope:scope2, type:'COMPONENT', name:'Property 1=有视频', nodes:[
      { id:'v-full', scope:scope2, type:'COMPONENT', parentId:'set1', ancestorIds:['set1'] },
    ] };
  const design2 = { x:0,y:0,w:3840,h:2160 };
  const mk = (id,role,parent,props={}) => ({ id, role, name:id, status:'determined', label:id, scope:'page',
    box:design2, parentBox:design2, pageBox:design2, parentId:parent,
    ancestorIds:parent ? ['screen', ...(parent==='screen'?[]:[parent])] : [], ...props });
  const inventory = {
    nodes:[
      mk('screen','sec',null,{label:'2',box:design2}),
      mk('sw','switch','screen',{ type:'INSTANCE', pagination:{ kind:'cards', list:{id:'list',scope:'page'}, perPage:2 } }),
      mk('list','list','sw',{ dataBinding:{ kind:'list', path:['rows'] } }),
      mk('item','item','list',{ template:true, ancestorIds:['screen','sw','list'] }),
    ],
    relations:[
      { kind:'instance-uses-variant', status:'determined', from:{id:'sw',scope:'page'}, to:{id:'v-full',scope:scope2,componentSetId:'set1'} },
      // compile 现在会建的关系：变体内 @part=empty → 页面 switch 实例
      { kind:'empty', status:'determined', from:{id:'empty-in-variant',scope:scope2}, to:{id:'sw',scope:'page'}, source:'component-set:variant' },
    ],
    attachments:{ componentSets:[{ id:'set1', componentPropertyDefinitions:{'Property 1':{type:'VARIANT'}}, nodes:[...variantFull.nodes, ...variantEmpty.nodes], variants:[variantFull, variantEmpty] }] },
  };
  const built = buildPage({ baseLanguage:'cn', ends:['pc'], inventories:{ pc:inventory }, manifest:{ assets:[], fonts:[{ sha256:'0000000000000000000000000000000000000000000000000000000000000000', path:'css/font/0000000000000000000000000000000000000000000000000000000000000000.ttf', faces:['FakeSans/400'] }] }, pairing:{} });
  const html = built.files['cn.html'];
  assert.match(html, /data-empty-for="[^"]+" hidden/, '空态变体内容渲染为默认隐藏的 data-empty-for 节点');
  assert.match(html, /COMING SOON/, '空态文案随页面渲染');
});

test('① 旧 {nodeId,path} 命中 projection data 槽位：不生成多余 field，回答路径覆盖 projection 路径', () => {
  const scope2 = 'component-set:set';
  const projection = { fields:[
    { node:{ id:'list9', scope:scope2 }, data:{ kind:'list', path:['stale'], template:{ id:'itemX', scope:scope2 },
      mapping:{ kind:'array-order' }, missing:'pending', source:'figma:name' } },
  ] };
  // 回答路径与 projection 路径不同：必须用回答的路径与来源覆盖
  const normalized = inferDataBinding({ nodeId:'list9', path:'rows' }, projection, ref('screen'));
  assert.equal(normalized.dataBinding?.kind, 'list');
  assert.deepEqual(normalized.dataBinding.path, ['rows'], '回答路径覆盖 projection.data.path');
  assert.equal(normalized.dataBinding.source, 'b2-answer', '来源覆盖为 b2-answer');
  assert.equal(normalized.dataBinding.missing, 'pending', '其余声明保留');
  assert.deepEqual(normalized.bindings, {}, '有 data 时绝不生成普通 field');
  // 端到端：collectDataFields 不再多出一个错误的 field:rows
  const obligations = { obligations:[
    { id:'pd1', kind:'panel-data', end:'pc', status:'determined', subject:ref('panel'), screen:ref('screen'),
      evidence:{ projection }, contract:{ fields:[{ nodeId:'list9', path:'rows' }] } },
  ] };
  const inventories = { pc:{ nodes:[{ id:'screen', role:'sec', scope:'page', status:'determined' }], relations:[] } };
  const result = buildDataContractResult({ inventories, config:{}, languages:['cn'], obligations });
  assert.equal(result.fields.filter((row) => row.bindingKind === 'list').length, 1, '恰好一条 list 结构');
  assert.equal(result.fields.filter((row) => row.bindingKind === 'field').length, 0, '不得出现多余的 field:rows');
});

test('① source-audit 对旧 {nodeId,path} 的 list/slots 合同判 pass', async () => {
  const { auditObligations } = await import('../src/c-check/source-audit.mjs');
  const { OBLIGATIONS_RULE } = await import('../src/obligations.mjs');
  const scope2 = 'component-set:set';
  const projection = { fields:[
    { node:{ id:'list9', scope:scope2 }, data:{ kind:'list', path:['stale'], template:{ id:'itemX', scope:scope2 },
      mapping:{ kind:'array-order' }, missing:'pending', source:'figma:name' } },
  ] };
  const entry = { id:'obligation', basis:'basis', status:'determined', kind:'panel-data', end:'pc',
    subject:{ id:'panel', scope:'page' },
    evidence:{ projection },
    contract:{ fields:[{ nodeId:'list9', path:'rows' }] } };
  const body = { ruleVersion:OBLIGATIONS_RULE, obligations:[entry] };
  const source = { ...body, digest:sha256Hex(body) };
  const bytes = Buffer.from(JSON.stringify(source));
  const meta = { obligations:{ digest:source.digest, version:source.ruleVersion, sha256:byteDigest(bytes) }, nodes:[
    { nodeId:'list9', scope:scope2, end:'pc', ancestors:['panel'], domId:'lst' },
    { nodeId:'itemX', scope:scope2, end:'pc', ancestors:['panel'], domId:'itm' },
  ] };
  // 渲染产物里 data.template 保持 ref 形状（只有 slots 被重映射成 domId）
  const config = { bindings:{ lst:{ fields:{}, data:{ kind:'list', path:['rows'], template:{ id:'itemX', scope:scope2 },
    mapping:{ kind:'array-order' }, missing:'pending' } } } };
  const results = auditObligations(bytes, meta, config, []);
  assert.equal(results[0].status, 'pass', JSON.stringify(results));
});

test('① 渲染侧：旧 {nodeId,path} list 槽位生成 config.bindings[id].data，不生成 field', () => {
  const panelScope = 'component-set:set';
  // 与通过的 copy 夹具同型：list 定义在变体里，页作用域有实例后代 Iowner;list-def
  const setNodes = [
    { id:'variantA', scope:panelScope, role:null, status:'determined', type:'COMPONENT',
      box:{ x:0, y:0, w:100, h:100 }, pageBox:{ x:0, y:0, w:100, h:100 }, parentBox:{ x:0, y:0, w:100, h:100 } },
    { id:'list-def', scope:panelScope, role:'list', type:'FRAME', status:'determined', parentId:'variantA', ancestorIds:['variantA'],
      box:{ x:0, y:0, w:100, h:60 }, pageBox:{ x:0, y:0, w:100, h:60 }, parentBox:{ x:0, y:0, w:100, h:100 } },
  ];
  const set = {
    id:'set', variants:[{ id:'variantA', name:'state=a', nodes:setNodes }],
    nodes:setNodes,
  };
  const owner = node('owner','switch',{ type:'INSTANCE', parentId:'screen', pagination:{ kind:'panels', panels:[{ id:'variantA', scope:panelScope }] },
    box:{ x:0, y:0, w:100, h:100 }, pageBox:{ x:0, y:0, w:100, h:100 }, parentBox:{ x:0, y:0, w:390, h:844 } });
  const instList = node('Iowner;list-def','list',{
    type:'FRAME', parentId:'owner', ancestorIds:['owner'],
    box:{ x:0, y:0, w:100, h:60 }, pageBox:{ x:0, y:0, w:100, h:60 }, parentBox:{ x:0, y:0, w:100, h:100 },
  });
  const inventory = {
    nodes:[ node('screen','sec',{ label:'1', box:{ x:0, y:0, w:390, h:844 }, pageBox:{ x:0, y:0, w:390, h:844 }, parentBox:{ x:0, y:0, w:390, h:844 } }), owner, instList ],
    relations:[ relation('instance-uses-variant', ref('owner'), { id:'variantA', scope:panelScope, componentSetId:'set' }),
    relation('component-set-has-variant', { id:'set', scope:'component-set' }, { id:'variantA', scope:panelScope }) ],
    attachments:{ componentSets:[set] },
  };
  const legacy = { schema:'onepage-obligations/v1', obligations:[
    { id:'pd', kind:'panel-data', end:'pc', status:'determined', subject:ref('variantA', panelScope), screen:ref('screen'),
      evidence:{ owner:ref('owner'), projection:{ fields:[
        { node:{ id:'list-def', scope:panelScope }, data:{ kind:'list', path:['stale'], template:{ id:'itm', scope:panelScope },
          mapping:{ kind:'array-order' }, missing:'pending', source:'figma:name' } },
      ] } },
      contract:{ fields:[{ nodeId:'list-def', path:'rows' }] } },
  ] };
  const page = buildPage({ baseLanguage:'cn', ends:['pc'], inventories:{ pc:inventory }, manifest:{ assets:[], fonts:[] }, pairing:{}, obligations:legacy });
  const config = JSON.parse(JSON.parse(page.files['js/config.js'].match(/JSON\.parse\((.*)\)/)[1]));
  const listNode = page.trace.nodes.find((row) => row.nodeId === 'list-def' && row.end === 'pc');
  assert.ok(listNode, JSON.stringify(page.trace.nodes));
  const binding = config.bindings[listNode.domId];
  assert.ok(binding?.data, 'config 必须有 data：' + JSON.stringify(binding));
  assert.equal(binding.data.kind, 'list');
  assert.deepEqual(binding.data.path, ['rows'], '回答路径覆盖 projection 路径');
  assert.equal(binding.data.missing, 'pending', 'missing 保留');
  assert.deepEqual(binding.data.mapping, { kind:'array-order' }, 'mapping 保留');
  assert.equal(binding.fields?.field, undefined, 'list 槽位不得生成普通 field');
});


test('① 归一化角色映射：copy→text、img→image，其余角色保守留空不兜成 link', async () => {
  const { normalizePanelBinding } = await import('../src/data-contract.mjs');
  // 旧手答形状，无投影元数据：target 完全靠 roleHint 决定
  const asCopy = normalizePanelBinding({ nodeId:'n1', path:'match.score' }, null, { roleHint:'text' });
  assert.equal(asCopy.field.target, 'text');
  const asImg = normalizePanelBinding({ nodeId:'n2', path:'match.badge' }, null, { roleHint:'image' });
  assert.equal(asImg.field.target, 'image');
  // 无法识别的角色（btn/hot/list 等无 text/img 语义的）保守留空，绝不兜成 link
  const unknown = normalizePanelBinding({ nodeId:'n3', path:'match.x' }, null, { roleHint:null });
  assert.equal(unknown.field.target, null, '未知角色留空');
  const none = normalizePanelBinding({ nodeId:'n4', path:'match.x' }, null);
  assert.equal(none.field.target, null, '无 roleHint 留空，不出现 link 兜底');
});

test('④ 同组混合 URL（null 与测试域名/不同地址）→ needs_b2，不因遍历顺序 determined', () => {
  const variant = { id:'3298', name:'platform=a', scope:'component-set:3297', componentSetId:'3297' };
  const mk = (id, url) => node(id,'btn',{
    type:'INSTANCE', parentId:'screen', ancestorIds:['screen'], label:'社媒',
    action:{ type:'open-link', key:'social-1', url },
  });
  const screen = node('screen','sec',{ label:'1' });
  const group = [mk('s1', null), mk('s2', 'https://example.com/x')];
  const relations = group.map((inst) => relation('instance-uses-variant', ref(inst.id), variant));
  const attachments = { componentSets:[{ id:'3297', nodes:[{ id:'3298', scope:'component-set:3297' }], variants:[variant] }] };
  const result = derive([screen, ...group], relations, { links:{ 'social-1':{ url:null } } }, attachments);
  const rows = result.obligations.filter((row) => row.kind === 'external-link');
  assert.equal(rows.length, 1, '混合 URL 仍归并为一行');
  assert.equal(rows[0].status, 'needs_b2', '组内含测试域名 → needs_b2');
  // 全是真实地址但地址不一致同样 needs_b2
  const mixed = [mk('s1', 'https://discord.com/a'), mk('s2', 'https://x.com/b')];
  const mixedRows = derive([screen, ...mixed],
    mixed.map((inst) => relation('instance-uses-variant', ref(inst.id), variant)),
    { links:{ 'social-1':{ url:null } } }, attachments)
    .obligations.filter((row) => row.kind === 'external-link');
  assert.equal(mixedRows.length, 1);
  assert.equal(mixedRows[0].status, 'needs_b2', '组内地址不一致 → needs_b2');
});

test('④ 同组混合非空 identity → needs_b2；空字符串 identity 按缺失处理', () => {
  const variant = { id:'3298', name:'platform=a', scope:'component-set:3297', componentSetId:'3297' };
  const mk = (id, identity) => node(id,'btn',{
    type:'INSTANCE', parentId:'screen', ancestorIds:['screen'], label:'社媒',
    action:{ type:'open-link', key:'social-1', url:null, ...(identity !== undefined ? { identity } : {}) },
  });
  const screen = node('screen','sec',{ label:'1' });
  const attachments = { componentSets:[{ id:'3297', nodes:[{ id:'3298', scope:'component-set:3297' }], variants:[variant] }] };
  const relationsOf = (group) => group.map((inst) => relation('instance-uses-variant', ref(inst.id), variant));
  const config = { links:{ 'social-1':{ url:null } } };
  // discord + x 混合 → needs_b2
  const mixed = [mk('m1','discord'), mk('m2','x')];
  const mixedRows = derive([screen, ...mixed], relationsOf(mixed), config, attachments)
    .obligations.filter((row) => row.kind === 'external-link');
  assert.equal(mixedRows.length, 1);
  assert.equal(mixedRows[0].status, 'needs_b2', 'identity discord/x 混合 → needs_b2');
  assert.ok(mixedRows[0].evidence.conflictingIdentities?.length >= 1);
  // discord + 缺失/null：一致可 determined（缺失不阻塞）
  const partial = [mk('p1','discord'), mk('p2')];
  const partialRows = derive([screen, ...partial], relationsOf(partial), config, attachments)
    .obligations.filter((row) => row.kind === 'external-link');
  assert.equal(partialRows[0].status, 'determined');
  assert.equal(partialRows[0].contract.identity, 'discord');
  // 空字符串 identity 按缺失处理，不进 conflicting
  const emptyStr = [mk('e1',''), mk('e2','')];
  const emptyRows = derive([screen, ...emptyStr], relationsOf(emptyStr), config, attachments)
    .obligations.filter((row) => row.kind === 'external-link');
  assert.equal(emptyRows[0].status, 'determined');
  assert.equal(emptyRows[0].contract.identity ?? null, null, '空字符串按缺失');
});

test('④ 语言声明 semantic 不当社媒平台 identity：langs=["cn"] 无 identity → 出 social-identity-pending', () => {
  const variant = { id:'3298', name:'platform=a', scope:'component-set:3297', componentSetId:'3297' };
  const mk = (id) => node(id,'btn',{
    type:'INSTANCE', parentId:'screen', ancestorIds:['screen'], label:'社媒', langs:['cn'],
    action:{ type:'open-link', key:'social-1', url:null },
  });
  const screen = node('screen','sec',{ label:'1' });
  const group = [mk('s1'), mk('s2')];
  const result = derive([screen, ...group],
    group.map((inst) => relation('instance-uses-variant', ref(inst.id), variant)),
    { links:{ 'social-1':{ url:null } } },
    { componentSets:[{ id:'3297', nodes:[{ id:'3298', scope:'component-set:3297' }], variants:[variant] }] });
  const rows = result.obligations.filter((row) => row.kind === 'external-link');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'determined');
  assert.equal(rows[0].contract.identity, null, 'cn 是语言不是平台 identity');
  const todos = socialIdentityTodos(result);
  assert.equal(todos.length, 1, 'identity 缺失仍出 social-identity-pending');
});

test('④ action.identity 空字符串规范为缺失并回退 config.links identity', () => {
  const variant = { id:'3298', name:'platform=a', scope:'component-set:3297', componentSetId:'3297' };
  const mk = (id, identity) => node(id,'btn',{
    type:'INSTANCE', parentId:'screen', ancestorIds:['screen'], label:'社媒',
    action:{ type:'open-link', key:'social-1', url:null, ...(identity !== undefined ? { identity } : {}) },
  });
  const screen = node('screen','sec',{ label:'1' });
  const group = [mk('s1',''), mk('s2','')];
  const result = derive([screen, ...group],
    group.map((inst) => relation('instance-uses-variant', ref(inst.id), variant)),
    { links:{ 'social-1':{ url:null, identity:'discord' } } },
    { componentSets:[{ id:'3297', nodes:[{ id:'3298', scope:'component-set:3297' }], variants:[variant] }] });
  const rows = result.obligations.filter((row) => row.kind === 'external-link');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].contract.identity, 'discord', '空字符串回退 config identity');
  assert.equal(socialIdentityTodos(result).length, 0, 'config 已有 identity 不出待办');
});

test('④ 同 key 不同 source 的两组互不 ambiguous 且各自 determined；渲染兑底不跨 source 组', () => {
  const variantA = { id:'3298', name:'platform=a', scope:'component-set:3297', componentSetId:'3297' };
  const variantB = { id:'3299', name:'platform=b', scope:'component-set:3297', componentSetId:'3297' };
  const attachments = { componentSets:[{ id:'3297', nodes:[], variants:[variantA, variantB] }] };
  const mk = (id) => node(id,'btn',{
    type:'INSTANCE', parentId:'screen', ancestorIds:['screen'], label:'社媒',
    action:{ type:'open-link', key:'social-1', url:null, identity:'discord' },
  });
  const screen = node('screen','sec',{ label:'1' });
  const a = mk('a1'), b = mk('b1');
  const relations = [relation('instance-uses-variant', ref('a1'), variantA), relation('instance-uses-variant', ref('b1'), variantB)];
  const config = { links:{ 'social-1':{ url:null } } };
  const result = derive([screen,a,b], relations, config, attachments);
  const rows = result.obligations.filter((row) => row.kind === 'external-link');
  assert.equal(rows.length, 2, '不同 source 各出一行');
  assert.ok(rows.every((row) => row.status === 'determined'), '同 identity 一致的两组都 determined，不互相 ambiguous：' + rows.map((r) => r.status));
  // 渲染：b 组 needs_b2 时不得拿到 a 组合同——可观察差异：
  // a 组合同 url 为真实地址、b 组草稿 url 为另一个真实地址。若兜底按 key 泄漏，
  // b 会静默链到 a 的地址（绕过 B2）；正确行为是 b 用自己的草稿地址 → 同键两地址冲突显式报错。
  const aRow = rows.find((row) => row.subject.id === 'a1');
  aRow.contract = { ...aRow.contract, url:'https://discord.com/official' };
  a.action.url = 'https://discord.com/official';
  b.action.url = 'https://x.com/other';
  const mutated = rows.map((row) => row.subject.id === 'b1' ? { ...row, status:'needs_b2', contract:null } : row);
  const inventory = { nodes:[screen,a,b], relations, attachments };
  assert.throws(() => buildPage({ baseLanguage:'cn', ends:['pc'], inventories:{ pc:inventory }, manifest:{ assets:[], fonts:[] }, pairing:{},
    obligations:{ schema:'onepage-obligations/v1', source:{ frozenPackSha256:null }, obligations:mutated } }),
    /生产外链键或地址冲突/, 'needs_b2 组用自己的地址与 determined 组冲突，必须显式报错而不是静默错链');
});

test('④ 同 key 同 source 不同语言的两组各出义务行，不互相吞掉', () => {
  const variant = { id:'3298', name:'platform=a', scope:'component-set:3297', componentSetId:'3297' };
  const attachments = { componentSets:[{ id:'3297', nodes:[], variants:[variant] }] };
  const mk = (id,langs) => node(id,'btn',{
    type:'INSTANCE', parentId:'screen', ancestorIds:['screen'], label:'社媒', langs,
    action:{ type:'open-link', key:'social-1', url:null },
  });
  const screen = node('screen','sec',{ label:'1' });
  const group = [mk('c1',['cn']), mk('e1',['en'])];
  const result = derive([screen, ...group],
    group.map((inst) => relation('instance-uses-variant', ref(inst.id), variant)),
    { links:{ 'social-1':{ url:null } } }, attachments);
  const rows = result.obligations.filter((row) => row.kind === 'external-link');
  assert.equal(rows.length, 2, 'cn 与 en 两组都出义务行，第二组不被 continue 丢掉：' + rows.length);
});

test('① source-audit roleHint：copy 节点合同 target:null 时严格按 copy→text 核验，错误 target 被拒', async () => {
  const { auditObligations } = await import('../src/c-check/source-audit.mjs');
  const { OBLIGATIONS_RULE } = await import('../src/obligations.mjs');
  const make = (target) => {
    const entry = { id:'obligation', basis:'basis', status:'determined', kind:'panel-data', end:'pc',
      subject:{ id:'panel', scope:'page' },
      evidence:{},
      contract:{ fields:[{ nodeId:'copy1', path:'match.score' }] } };
    const body = { ruleVersion:OBLIGATIONS_RULE, obligations:[entry] };
    const source = { ...body, digest:sha256Hex(body) };
    const bytes = Buffer.from(JSON.stringify(source));
    const meta = { obligations:{ digest:source.digest, version:source.ruleVersion, sha256:byteDigest(bytes) }, nodes:[
      { nodeId:'copy1', scope:'page', end:'pc', ancestors:['panel'], domId:'cp', role:'copy' },
    ] };
    const config = { bindings:{ cp:{ fields:{ field:{ path:['match','score'], target } } } } };
    return auditObligations(bytes, meta, config, [])[0].status;
  };
  assert.equal(make('text'), 'pass', 'copy + target:text → pass');
  assert.equal(make('image'), 'fail', 'copy + target:image → fail（null 不再当通配）');
});

test('① source-audit roleHint：img 节点合同 target:null 时按 img→image 核验', async () => {
  const { auditObligations } = await import('../src/c-check/source-audit.mjs');
  const { OBLIGATIONS_RULE } = await import('../src/obligations.mjs');
  const make = (target) => {
    const entry = { id:'obligation', basis:'basis', status:'determined', kind:'panel-data', end:'pc',
      subject:{ id:'panel', scope:'page' },
      evidence:{},
      contract:{ fields:[{ nodeId:'img1', path:'match.badge' }] } };
    const body = { ruleVersion:OBLIGATIONS_RULE, obligations:[entry] };
    const source = { ...body, digest:sha256Hex(body) };
    const bytes = Buffer.from(JSON.stringify(source));
    const meta = { obligations:{ digest:source.digest, version:source.ruleVersion, sha256:byteDigest(bytes) }, nodes:[
      { nodeId:'img1', scope:'page', end:'pc', ancestors:['panel'], domId:'im', role:'img' },
    ] };
    const config = { bindings:{ im:{ fields:{ field:{ path:['match','badge'], target } } } } };
    return auditObligations(bytes, meta, config, [])[0].status;
  };
  assert.equal(make('image'), 'pass');
  assert.equal(make('text'), 'fail');
});

test('④ source-audit 归并社媒行覆盖全体成员：成员 key 错/无运行证据必 fail，全对才 pass', async () => {
  const { auditObligations } = await import('../src/c-check/source-audit.mjs');
  const { OBLIGATIONS_RULE } = await import('../src/obligations.mjs');
  const build = ({ badKey = false, noRuntime = false } = {}) => {
    const entry = { id:'obligation', basis:'basis', status:'determined', kind:'external-link', end:'pc',
      subject:{ id:'a1', scope:'page' },
      evidence:{ social:true, source:{ id:'3298', scope:'component-set:3297' },
        instances:[{ id:'a1', scope:'page' }, { id:'b1', scope:'page' }] },
      contract:{ key:'social-1', url:null, language:null, identity:'discord' } };
    const body = { ruleVersion:OBLIGATIONS_RULE, obligations:[entry] };
    const source = { ...body, digest:sha256Hex(body) };
    const bytes = Buffer.from(JSON.stringify(source));
    const meta = { obligations:{ digest:source.digest, version:source.ruleVersion, sha256:byteDigest(bytes) }, nodes:[
      { nodeId:'a1', scope:'page', end:'pc', ancestors:['screen'], domId:'da' },
      { nodeId:'b1', scope:'page', end:'pc', ancestors:['screen'], domId:'db' },
    ] };
    const config = {
      actions:{
        da:{ type:'open-link', key:'social-1' },
        db:{ type:'open-link', key:badKey ? 'wrong-key' : 'social-1' },
      },
      links:{ 'social-1':null },
    };
    const browser = noRuntime
      ? [{ status:'pass', target:'da:open-link' }]
      : [{ status:'pass', target:'da:open-link' }, { status:'pass', target:'db:open-link' }];
    return auditObligations(bytes, meta, config, browser)[0];
  };
  const good = build();
  assert.equal(good.status, 'pass', JSON.stringify(good));
  assert.deepEqual(good.domIds, ['da','db'], 'domIds 覆盖全体成员');
  assert.equal(build({ badKey:true }).status, 'fail', '成员 key 错必 fail（不能只审代表）');
  assert.equal(build({ noRuntime:true }).status, 'fail', '成员缺运行证据必 fail');
});

test('④ 端到端：同 key 同 source 多语言组 + 同 key 不同 source 组 最终状态全部 determined', () => {
  const variantA = { id:'3298', name:'platform=a', scope:'component-set:3297', componentSetId:'3297' };
  const variantB = { id:'3299', name:'platform=b', scope:'component-set:3297', componentSetId:'3297' };
  const attachments = { componentSets:[{ id:'3297', nodes:[], variants:[variantA, variantB] }] };
  const mk = (id,langs) => node(id,'btn',{
    type:'INSTANCE', parentId:'screen', ancestorIds:['screen'], label:'社媒', langs,
    action:{ type:'open-link', key:'social-1', url:null },
  });
  const screen = node('screen','sec',{ label:'1' });
  const group = [mk('c1',['cn']), mk('e1',['en'])];
  const b = mk('b2');
  const relations = [...group.map((inst) => relation('instance-uses-variant', ref(inst.id), variantA)),
    relation('instance-uses-variant', ref('b2'), variantB)];
  const result = derive([screen, ...group, b], relations, { links:{ 'social-1':{ url:null } } }, attachments);
  const rows = result.obligations.filter((row) => row.kind === 'external-link');
  assert.equal(rows.length, 3, 'cn 组 + en 组 + 另一 source 组共三行：' + rows.length);
  assert.ok(rows.every((row) => row.status === 'determined'),
    '全局 key 冲突检查不得误伤社媒归并行：' + rows.map((r) => r.status + '/' + (r.evidence.conflictingIdentities ?? '')).join(','));
});

test('④ 社媒 vs 非社媒同 key 不同地址（null 与真实地址混合）→ 都 needs_b2', () => {
  const variant = { id:'3298', name:'platform=a', scope:'component-set:3297', componentSetId:'3297' };
  const attachments = { componentSets:[{ id:'3297', nodes:[], variants:[variant] }] };
  const screen = node('screen','sec',{ label:'1' });
  const social = node('s1','btn',{
    type:'INSTANCE', parentId:'screen', ancestorIds:['screen'], label:'社媒',
    action:{ type:'open-link', key:'shared', url:null },
  });
  const plain = node('p1','btn',{
    type:'INSTANCE', parentId:'screen', ancestorIds:['screen'], label:'下载',
    action:{ type:'open-link', key:'shared', url:'https://official.com/x', identity:'official' },
  });
  const rows = derive([screen,social,plain],
    [relation('instance-uses-variant', ref('s1'), variant)],
    { links:{ shared:{ url:null } } }, attachments)
    .obligations.filter((row) => row.kind === 'external-link');
  assert.equal(rows.length, 2);
  assert.ok(rows.every((row) => row.status === 'needs_b2'),
    '跨类别地址冲突不能在渲染期才暴露：' + rows.map((r) => r.status));
});

test('④ 非社媒同 key 同 identity 不同真实地址 → needs_b2', () => {
  const screen = node('screen','sec',{ label:'1' });
  const mk = (id,url) => node(id,'btn',{
    type:'INSTANCE', parentId:'screen', ancestorIds:['screen'], label:'下载',
    action:{ type:'open-link', key:'shared', url, identity:'official' },
  });
  const rows = derive([screen, mk('p1','https://official.com/a'), mk('p2','https://official.com/b')], [], {})
    .obligations.filter((row) => row.kind === 'external-link');
  assert.equal(rows.length, 2);
  assert.ok(rows.every((row) => row.status === 'needs_b2'),
    '同键两个不同真实地址必须冲突：' + rows.map((r) => r.status));
  // 同地址同 identity 不冲突
  const same = derive([screen, mk('q1','https://official.com/a'), mk('q2','https://official.com/a')], [], {})
    .obligations.filter((row) => row.kind === 'external-link');
  assert.ok(same.every((row) => row.status === 'determined'), '同地址不构成冲突');
});

test('④ language-action 即使名字沾社媒也保留在全局 key 冲突检查里', () => {
  const screen = node('screen','sec',{ label:'1' });
  const drop = node('drop','dropmenu',{ parentId:'screen', ancestorIds:['screen'] });
  const zh = node('zh','btn',{
    type:'INSTANCE', parentId:'drop', ancestorIds:['screen','drop'], label:'社媒语言', langs:['cn'],
    action:{ type:'open-link', key:'lang-home', url:'https://example.cn/' },
  });
  const en = node('en','btn',{
    type:'INSTANCE', parentId:'drop', ancestorIds:['screen','drop'], label:'社媒语言', langs:['en'],
    action:{ type:'open-link', key:'lang-home', url:'https://example.en/' },
  });
  const rows = derive([screen,drop,zh,en], [], { languages:['cn','en'] })
    .obligations.filter((row) => row.kind === 'language-action');
  assert.ok(rows.length >= 1, 'language-action 行存在：' + rows.length);
  assert.ok(rows.every((row) => row.status === 'needs_b2'),
    '同键两个不同真实地址的语言入口仍被全局检查拦下：' + rows.map((r) => r.status));
});

test('④ 同 key 社媒组之间非空 identity 不一致 → needs_b2（同 URL 与 null URL 两种情况）', () => {
  const variantA = { id:'3298', name:'platform=a', scope:'component-set:3297', componentSetId:'3297' };
  const variantB = { id:'3299', name:'platform=b', scope:'component-set:3297', componentSetId:'3297' };
  const attachments = { componentSets:[{ id:'3297', nodes:[], variants:[variantA, variantB] }] };
  const screen = node('screen','sec',{ label:'1' });
  const mk = (id,url,identity) => node(id,'btn',{
    type:'INSTANCE', parentId:'screen', ancestorIds:['screen'], label:'社媒',
    action:{ type:'open-link', key:'shared', url, identity },
  });
  const rels = [relation('instance-uses-variant', ref('a1'), variantA), relation('instance-uses-variant', ref('b1'), variantB)];
  // 同真实地址 + discord/x → needs_b2（规范要求每个社媒目的地独立 key）
  const sameUrl = derive([screen, mk('a1','https://same.com/x','discord'), mk('b1','https://same.com/x','x')], rels, {}, attachments)
    .obligations.filter((row) => row.kind === 'external-link');
  assert.ok(sameUrl.every((row) => row.status === 'needs_b2'), '同地址 discord/x 同键 → needs_b2');
  // null 地址 + discord/x → needs_b2
  const nullUrl = derive([screen, mk('a1',null,'discord'), mk('b1',null,'x')], rels, { links:{ shared:{ url:null } } }, attachments)
    .obligations.filter((row) => row.kind === 'external-link');
  assert.ok(nullUrl.every((row) => row.status === 'needs_b2'), 'null 地址 discord/x 同键 → needs_b2');
  // 保留通过用例：同 key 同 source 同 identity → determined
  const sameSource = [mk('s1',null,'discord'), mk('s2',null,'discord')];
  const sameRows = derive([screen, ...sameSource],
    sameSource.map((inst) => relation('instance-uses-variant', ref(inst.id), variantA)),
    { links:{ shared:{ url:null } } }, attachments)
    .obligations.filter((row) => row.kind === 'external-link');
  assert.ok(sameRows.every((row) => row.status === 'determined'), '同 source 同 identity 合并行仍 determined');
  // 保留通过用例：不同 source 同 identity → determined
  const sameIdentity = derive([screen, mk('a1',null,'discord'), mk('b1',null,'discord')], rels,
    { links:{ shared:{ url:null } } }, attachments)
    .obligations.filter((row) => row.kind === 'external-link');
  assert.ok(sameIdentity.every((row) => row.status === 'determined'),
    '不同 source 同 identity 各行仍 determined：' + sameIdentity.map((r) => r.status));
});

test('② list-empty 回答校验按完整 (id, scope) 匹配，scope 缺省按 page 兼容', () => {
  const facts = { empty:[{ id:'e2', scope:'component-set:set1', variant:{ id:'v-empty', scope:'component-set:set1' } }] };
  const t = (value) => validatedDecision('list-empty', { successOnly:true, ...value }, facts, ['cn']);
  assert.ok(t({ node:{ id:'e2', scope:'component-set:set1' }, variant:{ id:'v-empty', scope:'component-set:set1' } }), '正确形状接受');
  assert.equal(t({ node:{ id:'e2', scope:'page' }, variant:{ id:'v-empty', scope:'component-set:set1' } }), null, 'wrong-node-scope 拒绝');
  assert.equal(t({ node:{ id:'e2', scope:'component-set:set1' }, variant:{ id:'v-empty', scope:'page' } }), null, 'wrong-variant-scope 拒绝');
  // 缺省 scope 兼容：facts 在 page 时省略 scope 视为 page
  const pageFacts = { empty:[{ id:'e3', scope:'page', variant:{ id:'vp', scope:'page' } }] };
  assert.ok(validatedDecision('list-empty', { successOnly:true, node:{ id:'e3' }, variant:{ id:'vp' } }, pageFacts, ['cn']), 'page facts + 省略 scope 兼容通过');
  assert.equal(t({ node:{ id:'e2' }, variant:{ id:'v-empty' } }), null, 'component-set facts + 省略 scope（当作 page）拒绝');
});

test('④ 组内 identity 缺失成员在前仍取唯一非空值；该组 + 另一 source x 组 → 两行 needs_b2', () => {
  const variantA = { id:'3298', name:'platform=a', scope:'component-set:3297', componentSetId:'3297' };
  const variantB = { id:'3299', name:'platform=b', scope:'component-set:3297', componentSetId:'3297' };
  const attachments = { componentSets:[{ id:'3297', nodes:[], variants:[variantA, variantB] }] };
  const screen = node('screen','sec',{ label:'1' });
  const mk = (id, identity) => node(id,'btn',{
    type:'INSTANCE', parentId:'screen', ancestorIds:['screen'], label:'社媒',
    action:{ type:'open-link', key:'shared', url:null, ...(identity !== undefined ? { identity } : {}) },
  });
  // 缺失成员在前 + discord 成员在后：同组归并后合同 identity 应取 discord，不出待办
  const group = [mk('m1'), mk('m2','discord')];
  const result = derive([screen, ...group],
    group.map((inst) => relation('instance-uses-variant', ref(inst.id), variantA)),
    { links:{ shared:{ url:null } } }, attachments);
  const row = result.obligations.find((item) => item.kind === 'external-link');
  assert.equal(row.status, 'determined');
  assert.equal(row.contract.identity, 'discord', '缺失在前不取 null，取唯一非空 discord');
  assert.equal(socialIdentityTodos(result).length, 0, 'identity 已落定不出待办');
  // 再加另一 source 的 x 组 → 全局 identity 冲突，两行 needs_b2
  const xg = [mk('m1'), mk('m2','discord'), mk('x1','x')];
  const conflicted = derive([screen, ...xg],
    [relation('instance-uses-variant', ref('m1'), variantA),
     relation('instance-uses-variant', ref('m2'), variantA),
     relation('instance-uses-variant', ref('x1'), variantB)],
    { links:{ shared:{ url:null } } }, attachments)
    .obligations.filter((item) => item.kind === 'external-link');
  assert.equal(conflicted.length, 2);
  assert.ok(conflicted.every((item) => item.status === 'needs_b2'),
    'discord 组与 x 组同键 → 两行 needs_b2：' + conflicted.map((r) => r.status + '/' + (r.contract?.identity ?? 'null')));
});

test('④ 同 key/source 的 [cn,en] 与 [en,cn] 归并为一行；undefined 与空数组同组', () => {
  const variantA = { id:'3298', name:'platform=a', scope:'component-set:3297', componentSetId:'3297' };
  const attachments = { componentSets:[{ id:'3297', nodes:[], variants:[variantA] }] };
  const screen = node('screen','sec',{ label:'1' });
  const mk = (id, langs) => node(id,'btn',{
    type:'INSTANCE', parentId:'screen', ancestorIds:['screen'], label:'社媒', langs,
    action:{ type:'open-link', key:'shared', url:null, identity:'discord' },
  });
  // 顺序不同但同集合 → 一行；undefined 与 [] 同键（同为「无语言声明」）；
  // ['cn','en'] 与 [] 语义不同（限定语言 vs 无声明），各为一组，共两行。
  const group = [mk('l1',['cn','en']), mk('l2',['en','cn']), mk('l3',undefined), mk('l4',[])];
  const rows = derive([screen, ...group],
    group.map((inst) => relation('instance-uses-variant', ref(inst.id), variantA)),
    { links:{ shared:{ url:null } } }, attachments)
    .obligations.filter((row) => row.kind === 'external-link');
  assert.equal(rows.length, 2, '两个语义组各一行：' + rows.length);
  const sizes = rows.map((row) => row.evidence.instances?.length ?? 1).sort();
  assert.deepEqual(sizes, [2, 2], '顺序不同归并为一组（2 实例）、undefined/[] 归并为一组（2 实例）');
  assert.ok(rows.every((row) => row.status === 'determined'));
});

test('④ 组内 URL 混合的社媒行（先 needs_b2）仍参与全局核对：同键非社媒真实地址行也被传染 needs_b2', () => {
  const variantA = { id:'3298', name:'platform=a', scope:'component-set:3297', componentSetId:'3297' };
  const attachments = { componentSets:[{ id:'3297', nodes:[], variants:[variantA] }] };
  const screen = node('screen','sec',{ label:'1' });
  const s1 = node('s1','btn',{
    type:'INSTANCE', parentId:'screen', ancestorIds:['screen'], label:'社媒',
    action:{ type:'open-link', key:'shared', url:null },
  });
  const s2 = node('s2','btn',{
    type:'INSTANCE', parentId:'screen', ancestorIds:['screen'], label:'社媒',
    action:{ type:'open-link', key:'shared', url:'https://a.co' },
  });
  const p1 = node('p1','btn',{
    type:'INSTANCE', parentId:'screen', ancestorIds:['screen'], label:'下载',
    action:{ type:'open-link', key:'shared', url:'https://b.io', identity:'official' },
  });
  const rows = derive([screen,s1,s2,p1],
    [relation('instance-uses-variant', ref('s1'), variantA), relation('instance-uses-variant', ref('s2'), variantA)],
    {}, attachments)
    .obligations.filter((row) => row.kind === 'external-link');
  const bySocial = rows.filter((row) => row.evidence.social);
  const plain = rows.filter((row) => !row.evidence.social);
  assert.equal(bySocial.length, 1, '社媒归并一行');
  assert.equal(bySocial[0].status, 'needs_b2', '社媒组内 URL 混合 → needs_b2');
  assert.equal(plain.length, 1);
  assert.equal(plain[0].status, 'needs_b2', '非社媒行也被传染（修前它静默 determined）');
  assert.ok(plain[0].evidence.conflictingUrls?.length >= 2, '带 conflictingUrls 证据');
});

test('④ 已 needs_b2 的社媒组 identity 与非社媒 identity 冲突同样传染', () => {
  const variantA = { id:'3298', name:'platform=a', scope:'component-set:3297', componentSetId:'3297' };
  const attachments = { componentSets:[{ id:'3297', nodes:[], variants:[variantA] }] };
  const screen = node('screen','sec',{ label:'1' });
  // 社媒组内 URL 混合（needs_b2）但 identity 是 discord；非社媒 identity 是 x → identity 冲突传染
  const s1 = node('s1','btn',{
    type:'INSTANCE', parentId:'screen', ancestorIds:['screen'], label:'社媒',
    action:{ type:'open-link', key:'shared', url:null, identity:'discord' },
  });
  const s2 = node('s2','btn',{
    type:'INSTANCE', parentId:'screen', ancestorIds:['screen'], label:'社媒',
    action:{ type:'open-link', key:'shared', url:'https://a.co', identity:'discord' },
  });
  const p1 = node('p1','btn',{
    type:'INSTANCE', parentId:'screen', ancestorIds:['screen'], label:'下载',
    action:{ type:'open-link', key:'shared', url:'https://a.co', identity:'x' },
  });
  const rows = derive([screen,s1,s2,p1],
    [relation('instance-uses-variant', ref('s1'), variantA), relation('instance-uses-variant', ref('s2'), variantA)],
    {}, attachments)
    .obligations.filter((row) => row.kind === 'external-link');
  const plain = rows.find((row) => !row.evidence.social);
  assert.equal(plain.status, 'needs_b2', '非社媒行被 identity 冲突传染');
  assert.ok(plain.evidence.conflictingIdentities?.includes('x') && plain.evidence.conflictingIdentities?.includes('discord'),
    'conflictingIdentities 证据齐全：' + JSON.stringify(plain.evidence.conflictingIdentities));
});

test('④ 规范锁定：同 key 同 source 的 cn/en 组 identity 不同（discord/x）→ 两行 needs_b2；相同或为 null → determined', () => {
  // 规范 onepage-naming.md：每种语言和每个社媒目的地需独立键——同 key 就是同一个目的地，
  // 两个目的地共用一个键必须 needs_b2。分组键只归并实例，不划分目的地命名空间。
  const variantA = { id:'3298', name:'platform=a', scope:'component-set:3297', componentSetId:'3297' };
  const attachments = { componentSets:[{ id:'3297', nodes:[], variants:[variantA] }] };
  const screen = node('screen','sec',{ label:'1' });
  const mk = (id, langs, identity) => node(id,'btn',{
    type:'INSTANCE', parentId:'screen', ancestorIds:['screen'], label:'社媒', langs,
    action:{ type:'open-link', key:'shared', url:null, ...(identity !== undefined ? { identity } : {}) },
  });
  const relsOf = (group) => group.map((inst) => relation('instance-uses-variant', ref(inst.id), variantA));
  // cn=discord、en=x → 两行 needs_b2 且带 conflictingIdentities
  const conflictGroup = [mk('c1',['cn'],'discord'), mk('e1',['en'],'x')];
  const conflicted = derive([screen, ...conflictGroup], relsOf(conflictGroup),
    { links:{ shared:{ url:null } } }, attachments)
    .obligations.filter((row) => row.kind === 'external-link');
  assert.equal(conflicted.length, 2);
  assert.ok(conflicted.every((row) => row.status === 'needs_b2'),
    'cn/discord 与 en/x 同键 → 两行 needs_b2：' + conflicted.map((r) => r.status));
  assert.ok(conflicted.every((row) => row.evidence.conflictingIdentities?.includes('discord')
    && row.evidence.conflictingIdentities?.includes('x')), '两行都带 conflictingIdentities');
  // cn/en 同 identity → 两行 determined
  const sameGroup = [mk('c1',['cn'],'discord'), mk('e1',['en'],'discord')];
  const sameRows = derive([screen, ...sameGroup], relsOf(sameGroup),
    { links:{ shared:{ url:null } } }, attachments)
    .obligations.filter((row) => row.kind === 'external-link');
  assert.equal(sameRows.length, 2);
  assert.ok(sameRows.every((row) => row.status === 'determined'), '同 identity 不冲突');
  // cn/en identity 都为 null → 两行 determined
  const nullGroup = [mk('c1',['cn']), mk('e1',['en'])];
  const nullRows = derive([screen, ...nullGroup], relsOf(nullGroup),
    { links:{ shared:{ url:null } } }, attachments)
    .obligations.filter((row) => row.kind === 'external-link');
  assert.equal(nullRows.length, 2);
  assert.ok(nullRows.every((row) => row.status === 'determined'), 'identity 都 null 按待填，不构成冲突');
});
