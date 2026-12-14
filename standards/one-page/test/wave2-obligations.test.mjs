import assert from 'node:assert/strict';
import test from 'node:test';
import {deriveObligations,diffObligations,obligationCards,isTestUrl,languageLinkKey} from '../src/obligations.mjs';
import {applyAnswers} from '../src/apply-answers.mjs';
import {generateSamples} from '../src/data-contract.mjs';
const scope = {scopeVersion:'a'.repeat(64),fileVersion:'123',languages:['cn','en']};
const ref = (id, scope = 'page') => ({id,scope});
const node = (id, role, props = {}) => ({...ref(id),name:role+'/'+id,status:'determined',role,...props});
const relation = (kind, from, to) => ({kind,from,to,status:'determined'});
const derive = (nodes, relations = [], config, attachments) =>
  deriveObligations({scope,inventories:{pc:{nodes,relations,attachments}},config});

test('义务独立查漏，重复导航、高亮错位和仅已画箭头出卡；显隐答案必须绑定来源', () => {
  const a = node('a','sec',{label:'1'}), b = node('b','sec',{label:'2',bindings:{show:{path:['visible']}}});
  const group = node('nav','list',{parentId:'a',ancestorIds:['a']});
  const action = {type:'go-section',target:ref('b')};
  const nav = ['one','two'].map((id)=>node(id,'btn',{parentId:'nav',ancestorIds:['a','nav'],action}));
  const arrow = node('arrow','img',{label:'向下箭头',parentId:'a',ancestorIds:['a']});
  const used = {...ref('selected','component-set:set'),componentSetId:'set'};
  const inv = [a,b,group,...nav,arrow];
  const relations = [relation('instance-uses-variant',ref('one'),used)];
  const attachments = {componentSets:[{id:'set',nodes:[],variants:[{id:'selected',name:'State=selected'}]}]};
  const pack = derive(inv,relations,{},attachments);
  assert.deepEqual(pack.obligations.filter((r)=>r.kind==='navigation-target').map((r)=>r.status),['needs_b2','needs_b2']);
  assert.ok(pack.obligations.find((r)=>r.kind==='navigation-selection' && r.subject.id==='one').evidence.selectedHere);
  assert.deepEqual(pack.obligations.filter((r)=>r.kind==='next-section').map((r)=>r.subject.id),['arrow']);
  assert.equal(pack.obligations.find((r)=>r.subject.id==='b').contract.hideNavigation,true);
  assert.equal(pack.obligations.find((r)=>r.subject.id==='a').status,'not_applicable');
  const card = obligationCards(pack).find((c)=>c.object==='next-section');
  assert.throws(()=>applyAnswers({questions:[card],answers:[{id:card.id,fingerprint:'stale',value:{action:'next-section'}}]}),/过期/);
  const config = applyAnswers({questions:[card],answers:[{id:card.id,fingerprint:card.fingerprint,value:{action:'next-section'}}]});
  const next = derive(inv,relations,config,attachments);
  assert.equal(next.obligations.find((r)=>r.id===card.id).contract.action,'next-section');
  assert.ok(diffObligations(pack,next).invalidated.some((r)=>r.screen.id==='a'));
  assert.equal(derive([...inv.slice(0,-1),{...arrow,name:'changed'}],relations,config,attachments)
    .obligations.find((r)=>r.id===card.id).status,'needs_b2');
});

test('变体、视频、空态、指示、外链分别保留未决，明确 null 可待开发填写', () => {
  const section = node('screen','sec',{label:'1'});
  const panelScope = 'component-set:set';
  const initial = node('initial',null,{scope:panelScope,name:'mode=primary'});
  const alternate = node('alt',null,{scope:panelScope,name:'mode=alternate'});
  const field = node('copy','copy',{scope:panelScope,parentId:'alt',ancestorIds:['alt'],text:{characters:'TBD'}});
  const owner = node('owner','switch',{parentId:'screen',pagination:{kind:'panels',panels:[ref('initial',panelScope),ref('alt',panelScope)]}});
  const list = node('videos','list',{parentId:'screen',dataBinding:{kind:'list',path:['clips']}});
  const pager = node('pager','switch',{parentId:'screen',pagination:{kind:'cards',list:ref('videos')}});
  const indicator = node('ind','ind',{parentId:'pager',indicatorMode:'static'});
  const safe = node('safe','btn',{action:{type:'open-link',key:'safe',url:null}});
  const fake = node('fake','btn',{action:{type:'open-link',key:'fake',url:'https://cdn.example.com/a'}});
  const result = derive([section,owner,list,pager,indicator,safe,fake],[
    relation('ind',ref('ind'),ref('pager')),
    relation('instance-uses-variant',ref('owner'),{...ref('initial',panelScope),componentSetId:'set'}),
  ],{}, {componentSets:[{id:'set',nodes:[initial,alternate,field],variants:[initial,alternate]}]});
  const cards = obligationCards(result);
  assert.ok(cards.some((c)=>c.object==='video-link'));
  // #222 PR-A ②：稿上没画空态不再是未决卡——直接 determined {empty:'none'}（9.4d 不显示空态）
  const emptyRows = result.obligations.filter((r)=>r.kind==='list-empty');
  assert.ok(emptyRows.every((r)=>r.status==='determined' && r.contract.empty==='none'));
  assert.ok(!cards.some((c)=>c.object==='list-empty'),'没画空态不出卡');
  assert.ok(cards.some((c)=>c.object==='panel-data' && c.locations[0].nodeId==='alt'));
  assert.ok(result.obligations.some((r)=>r.kind==='logical-state' && r.contract.logicalKey==='alternate'));
  assert.equal(result.obligations.find((r)=>r.kind==='indicator').contract.mode,'static');
  assert.equal(result.obligations.find((r)=>r.subject.id==='safe').status,'determined');
  assert.ok(cards.some((c)=>c.locations[0].nodeId==='fake'));
  assert.equal(isTestUrl('https://example.com.safe.org/'),false);
  assert.equal(isTestUrl('https://cdn.example.com./'),true);
});

test('QA 多区样例在各自行保持序号并覆盖短尾页', () => {
  const fields = ['north','south'].flatMap((name)=>[
    {path:name,tokens:[name],bindingKind:'list',valueTypes:['array'],perPage:{pc:4},locations:[{end:'pc'}]},
    {path:name+'.*.name',tokens:[name,{itemOf:name},'name'],target:'text',valueTypes:['string'],locations:[{end:'pc'}]},
  ]);
  const samples = generateSamples(fields,{pc:{}});
  const full = samples.find((row)=>row.id==='success-full');
  assert.notEqual(full.data.north[0].name,full.data.south[0].name);
  const short = samples.find((row)=>row.id==='last-page-short');
  assert.equal(short.data.north.length,5);
  assert.match(short.data.north.at(-1).name,/^05/);
  assert.equal(new Set(short.data.north.map((row)=>row.name)).size,5);
});

test('结构化义务拒绝跨分页宿主、无效槽位范围和未画出的变体目标', async () => {
  const {checkObligationAnswer} = await import('../src/obligations.mjs');
  const {panelBindingProjection} = await import('../src/panel-bindings.mjs');
  const ref = id => ({id,scope:'page'});
  const indicator = {object:'indicator',evidence:{owners:[ref('owner')]}};
  assert.equal(checkObligationAnswer(indicator,{owner:'owner',mode:'clickable'},[]),true);
  assert.equal(checkObligationAnswer(indicator,{owner:'other',mode:'clickable'},[]),false);
  const control = {object:'variant-action',evidence:{owner:ref('owner'),choices:{
    tabs:[ref('variant-b')],pagination:ref('owner'),
  }}};
  assert.equal(checkObligationAnswer(control,{action:'switch-tab',panel:'variant-b'},[]),true);
  assert.equal(checkObligationAnswer(control,{action:'switch-tab',panel:'variant-ghost'},[]),false);
  assert.equal(checkObligationAnswer(control,{action:'previous-page',owner:'other'},[]),false);
  const component = (id,parentId,role,params,layout) => ({id,parentId,role,params,layout,scope:'component-set:variant'});
  const content = [component('root','variant','list',{data:'slots:regional.groups'}),
    component('group','root','item',{}),component('players','group','list',{data:'list:players'},{layoutMode:'VERTICAL'}),
    component('player','players','item',{template:true}),component('name','player','copy',{field:'name'})];
  const defaults = [{dataBinding:{kind:'slots',slots:[ref('default-group')],
    mapping:{kind:'key',field:'groupId',keys:['A']},missing:'design-default'}}];
  const projection = panelBindingProjection(content,defaults);
  assert.deepEqual(projection.fields.at(-1).field.path,['regional','groups',
    {slotOf:'root',field:['groupId'],key:'A'},'players',{itemOf:'players'},'name']);
  const panel = {object:'panel-data',evidence:{projection}};
  assert.equal(checkObligationAnswer(panel,{bindings:'same-structure'},[]),true);
  assert.equal(panelBindingProjection(content,[{dataBinding:{...defaults[0].dataBinding,slots:[]}}]),null);
  assert.equal(panelBindingProjection([...content,component('extra','players','item',{template:true})],defaults),null);
  assert.equal(checkObligationAnswer({object:'panel-data',evidence:{}},{bindings:'same-structure'},[]),false);
});

test('语言菜单的组件变体使用已确认的独立语言键', () => {
  const definition = 'component-set:languages';
  const root = node('menu','dropmenu',{scope:definition,name:'Open=on'});
  const choices = ['first','second'].map(id => node(id,'btn',{scope:definition,parentId:root.id,
    ancestorIds:[root.id],label:'语言入口',action:{type:'open-link',key:'placeholder',url:null}}));
  const nodes = [node('screen','sec',{label:'1'}),node('opener','dropmenu',{parentId:'screen',ancestorIds:['screen']})];
  const scopeRelations = [relation('instance-uses-variant',ref('opener'),{...ref(root.id,definition),componentSetId:'languages'})];
  const attachments = {componentSets:[{id:'languages',nodes:[root,...choices],variants:[root]}]};
  const cards = obligationCards(derive(nodes,scopeRelations,{},attachments)).filter(card => card.object === 'language-action');
  const languages = new Map([['first','cn'],['second','en']]);
  assert.equal(cards.length,2);
  // 语言行链接键唯一合法值是渲染散列键（A-v1.24 A9-6）：写键校验拒绝业务键，
  // 这里按义务主体（本卡 evidence.subject 就是回放用的同一主体）算散列键作答。
  const canonicalKeyOf = (card) => languageLinkKey(card.evidence.subject);
  assert.ok(canonicalKeyOf(cards[0]).startsWith('language-'));
  const config = applyAnswers({questions:cards,answers:cards.map(card => {
    const lang = languages.get(card.locations[0].nodeId);
    return {id:card.id,fingerprint:card.fingerprint,value:{key:canonicalKeyOf(card),identity:lang,url:null}};
  })});
  const rows = derive(nodes,scopeRelations,config,attachments).obligations.filter(row => row.kind === 'variant-action');
  assert.equal(rows.length,2);
  // 不同语言行落出不同散列键（先前列一行的业务键会在写键阶段被拒绝）
  const keys = new Set(rows.map(row => row.contract.action.key));
  assert.ok(rows.every(row => row.status === 'determined' && row.contract.action.key?.startsWith('language-')));
  assert.equal(keys.size, 2, '两行语言入口各自独立键');
});
