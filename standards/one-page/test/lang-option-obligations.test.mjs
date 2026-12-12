import assert from 'node:assert/strict';
import test from 'node:test';
import {
  deriveObligations,
  obligationCards,
  checkObligationAnswer,
  languageLinkKey,
  flattenedRef,
} from '../src/obligations.mjs';
import { aggregateLinkTodos } from '../src/b-collect.mjs';
import { applyAnswers } from '../src/apply-answers.mjs';
import { buildButtonQuestions } from '../src/questions.mjs';
import { LANG_CODES } from '../src/validate-inputs.mjs';
import {
  langCodeOf,
  langTagOf,
  localeOfSelfName,
  LANGUAGE_SELF_NAMES,
} from '../../figma-naming/tool/src/onepage/language-selfnames.mjs';
import { sha256Hex } from '../src/canonical.mjs';

const scope = { scopeVersion: 'a'.repeat(64), fileVersion: '123', languages: ['cn', 'tw', 'en', 'jp', 'kr'], baseLanguage: 'cn' };
const ref = (id, sc = 'page') => ({ id, scope: sc });
const relation = (kind, from, to, status = 'determined') => ({ kind, from, to, status });

/**
 * dropmenu 最小化 fixture，结构与真稿一致：
 *   dropmenu/多语言（owner，page scope）是组件集 dmset 的实例（变体 off/on）；
 *   on 面板里有 list/，list 里五行 btn/切换语言，行内 TEXT 文字为五种自称/非自称文字。
 * 展平页实例行 id = I<owner>;<leaf>，compile 对自称表行打 implicitClick lang-option；
 * 「한국인」行不打标。
 */
function dropmenuFixture({ texts = ['简体中文', '繁體中文', 'English', '日本語', '한국인'], marked = true } = {}) {
  const SET = 'dmset';
  const dScope = 'component-set:' + SET;
  const leafIds = texts.map((_, index) => 'row' + index);
  const panelOff = { id: 'dmv0', name: 'Property 1=off' };
  const panelOn = { id: 'dmv1', name: 'Property 1=on' };
  const listNode = { id: 'dmlist', scope: dScope, parentId: 'dmv1', ancestorIds: [SET, 'dmv1'], role: 'list', name: 'list/语言按钮', type: 'FRAME', status: 'determined' };
  const rows = texts.map((text, index) => ({
    id: leafIds[index], scope: dScope, parentId: 'dmlist', ancestorIds: [SET, 'dmv1', 'dmlist'],
    role: 'btn', name: 'btn/切换语言', label: '切换语言', type: 'INSTANCE', status: 'determined',
  }));
  const rowTexts = texts.map((text, index) => ({
    id: leafIds[index] + '-text', scope: dScope, parentId: leafIds[index], ancestorIds: [SET, 'dmv1', 'dmlist', leafIds[index]],
    role: 'copy', name: text, type: 'TEXT', status: 'determined', text: { characters: text },
  }));
  const owner = { id: 'dm1', scope: 'page', role: 'dropmenu', name: 'dropmenu/多语言', status: 'determined', type: 'INSTANCE', parentId: 'sec1', ancestorIds: ['sec1'] };
  const section = { id: 'sec1', scope: 'page', role: 'sec', name: 'sec/1-首页', label: '1', status: 'determined', type: 'FRAME' };
  // 展平页实例行：compile 打 implicitClick 的对象
  const flattenLeaf = (leaf, text) => ({
    id: 'Idm1;' + leaf, scope: 'page', parentId: 'Idm1;dmlist', ancestorIds: ['sec1', 'dm1', 'Idm1;dmlist'],
    role: 'btn', name: 'btn/切换语言', label: '切换语言', type: 'INSTANCE', status: 'determined',
    ...(marked && localeOfSelfName(text) ? { implicitClick: { kind: 'lang-option', dropmenu: ref('dm1'), locale: localeOfSelfName(text) } } : {}),
  });
  const flattenedRows = texts.map((text, index) => flattenLeaf(leafIds[index], text));
  const inventory = {
    nodes: [section, owner, { id: 'Idm1;dmlist', scope: 'page', parentId: 'dm1', ancestorIds: ['sec1', 'dm1'], role: 'list', name: 'list/语言按钮', type: 'FRAME', status: 'determined' }, ...flattenedRows],
    relations: [
      relation('instance-uses-variant', ref('dm1'), { id: 'dmv1', scope: dScope, componentSetId: SET }),
      relation('component-set-has-variant', ref(SET, dScope), ref('dmv0', dScope)),
      relation('component-set-has-variant', ref(SET, dScope), ref('dmv1', dScope)),
    ],
    attachments: {
      componentSets: [{
        id: SET,
        nodes: [
          { id: 'dmv1', scope: dScope, type: 'COMPONENT', name: 'Property 1=on', parentId: SET, ancestorIds: [SET], status: 'unknown' },
          listNode, ...rows, ...rowTexts,
        ],
        variants: [panelOff, panelOn].map((panel) => ({ id: panel.id, name: panel.name })),
        componentPropertyDefinitions: { 'Property 1': { type: 'VARIANT', variantOptions: ['off', 'on'] } },
      }],
    },
  };
  return { inventory, leafIds, texts };
}

const derive = (inventory, config = {}) => deriveObligations({ scope, inventories: { pc: inventory }, config });
const languageRows = (result) => result.obligations.filter((row) => row.kind === 'language-action');

test('lang-option：implicitClick 打标行直接 determined，url 为 null，language 是五码；未打标行不出义务', () => {
  const { inventory, texts } = dropmenuFixture();
  const result = derive(inventory);
  const rows = languageRows(result);
  const expectedLocales = texts.filter((text) => localeOfSelfName(text));
  assert.equal(rows.length, expectedLocales.length, '每个自称表行一条语言义务');
  for (const row of rows) {
    assert.equal(row.status, 'determined');
    assert.equal(row.contract.url, null);
    assert.ok(LANG_CODES.includes(row.contract.language), 'language 必须是五码：' + JSON.stringify(row.contract));
    assert.equal(typeof row.contract.key, 'string');
    assert.ok(row.contract.key.startsWith('language-'), '键沿用渲染端 language-<sha> 形态');
    assert.equal(row.evidence.via, 'self-name');
  }
  // 展平行的 locale → 五码 对照：zh-CN→cn、zh-TW→tw、en→en、ja→jp
  const languages = rows.map((row) => row.contract.language).sort();
  assert.deepEqual(languages, ['cn', 'en', 'jp', 'tw'].sort());
  // 反例：「한국인」行不在自称表、不打标，不产生 language-action，照旧出卡
  const koreanRow = rows.find((row) => row.subject.id === 'Idm1;row4');
  assert.equal(koreanRow, undefined);
  const cards = obligationCards(result).filter((card) => card.object === 'variant-action');
  assert.ok(cards.some((card) => card.locations[0].nodeId === 'row4'), '한국인 行仍出卡由人确认');
  // 反例强化：自称表认出的行（前四行）绝不再出卡
  assert.ok(!cards.some((card) => ['row0', 'row1', 'row2', 'row3'].includes(card.locations[0].nodeId)),
    '自称表认出的行不再出卡');
});

test('评审阻断 1 回归：显式 @link 语言行保留原地址，不生成 url:null 的语言合同', () => {
  const { inventory } = dropmenuFixture();
  // English 行（row2）：设计师在 Figma 上给了显式 @link=english。compile 因此不打标；
  // fixture 直接模拟编译后形态：无 implicitClick + figma 命名来源的显式 open-link 动作。
  const explicitRow = inventory.nodes.find((node) => node.id === 'Idm1;row2');
  delete explicitRow.implicitClick;
  explicitRow.componentId = 'btn-master';
  explicitRow.action = { type: 'open-link', key: 'english', url: 'https://example.com/en', source: 'figma:name:@link' };
  // 其余行共享同一组件来源（真实组件家族结构），检验 figma 显式例外不误伤
  for (const node of inventory.nodes.filter((item) => item.id.startsWith('Idm1;row') && item.id !== 'Idm1;row2')) {
    node.componentId = 'btn-master';
  }
  const result = derive(inventory);
  // 核心回归断言：任何涉及该行的义务都不得生成 determined 的 url:null 合同覆盖显式地址。
  for (const row of result.obligations.filter((item) => item.subject.id === 'Idm1;row2')) {
    assert.ok(!(row.status === 'determined' && row.contract?.url === null),
      '不得生成覆盖显式地址的 url:null 合同：' + row.kind);
  }
  // 显式行不再进 implicitClick 投影通道（该通道每条都是 determined+url:null）
  const implicitRow = result.obligations.find((row) => row.evidence?.via === 'self-name' && row.subject.id === 'Idm1;row2');
  assert.equal(implicitRow, undefined, '显式 @link 行不得进 implicitClick 语言义务投影');
  // 显式地址按原样进入通用投影：key/address 不被改写（该行走通用义务链路，未人工确认前 needs_b2，由人确认 key/url）
  const generic = result.obligations.find((row) => ['external-link','language-action'].includes(row.kind)
    && row.subject.id === 'Idm1;row2');
  assert.ok(generic, '显式行仍进通用外链义务投影');
  assert.equal(generic.evidence.key, 'english', '显式键不被改写');
  assert.equal(generic.evidence.urlDigest, sha256Hex('https://example.com/en'), '显式地址进入事实快照');
  // 其余 implicitClick 行不受影响：determined 且 url:null 的恰是三行（cn/tw/jp）；
  // 显式行那一条通用投影行是 needs_b2，不算在内
  const implicitRows = languageRows(result).filter((row) => row.status === 'determined' && row.contract?.url === null);
  assert.equal(implicitRows.length, 3, '其余三行（cn/tw/jp）仍直接 determined');
  assert.ok(implicitRows.every((row) => row.subject.id !== 'Idm1;row2'));
});

test('key 归并：同一组件多处实例同一 key（源链归一，非位置）；数组/对象输入同键', () => {
  const { inventory } = dropmenuFixture();
  const result = derive(inventory);
  const row = languageRows(result)[0];
  // 合同键 = 定义空间源链归一后的 languageLinkKey，与具体页实例位置无关
  const defSpaceChain = row.subject.id.replace(/^I/, '').replace(/^[^;]*;/, '');
  assert.equal(row.contract.key, 'language-' + sha256Hex(defSpaceChain).slice(0, 16), '键来自定义空间源链');
  assert.equal(row.contract.key, languageLinkKey(row.subject));
  assert.equal(languageLinkKey(row.subject), languageLinkKey([row.subject.scope, row.subject.id]), '两种输入形态同键');
  // 同一行复制到第二个 dropmenu 位置（dm2）后展平 id 不同，但 key 必须归并成同一个
  const positionA = { id: 'Idm1;row0', scope: 'page' };
  const positionB = { id: 'Idm2;row0', scope: 'page' };
  assert.equal(languageLinkKey(positionA), languageLinkKey(positionB), '同一组件多处实例归并同一 key');
  // 不同的行（不同定义空间源 id）必须不同键
  assert.notEqual(languageLinkKey(positionA), languageLinkKey({ id: 'Idm1;row1', scope: 'page' }), '不同行不同键');
  // 定义空间扁平 id 剥前导 I 后与页实例展平同键
  assert.equal(languageLinkKey({ id: 'row0', scope: 'component-set:dmset' }), languageLinkKey(positionA));
});

test('共享双向映射：五码 ↔ 页面语言 tag 互逆且与自称表键一致', () => {
  assert.equal(langCodeOf('zh-CN'), 'cn');
  assert.equal(langCodeOf('zh-TW'), 'tw');
  assert.equal(langCodeOf('en'), 'en');
  assert.equal(langCodeOf('ja'), 'jp');
  assert.equal(langCodeOf('ko'), 'kr');
  assert.equal(langTagOf('cn'), 'zh-CN');
  assert.equal(langTagOf('jp'), 'ja');
  assert.equal(langTagOf('kr'), 'ko');
  assert.equal(langTagOf('en'), 'en');
  assert.equal(langTagOf('tw'), 'zh-TW');
  // 映射的 tag 侧必须是自称表的全部 key（不引入第六种语言）
  for (const code of LANG_CODES) {
    assert.ok(Object.hasOwn(LANGUAGE_SELF_NAMES, langTagOf(code)), '五码映射必须落在自称表键集合内');
  }
  assert.equal(langCodeOf('xx'), null, '非法 tag 不猜');
});

test('人工指定 locale：switch-language 答法经确认回放后，同行出现 manual-locale 语言义务且进待办', () => {
  const { inventory } = dropmenuFixture();
  const first = derive(inventory);
  const cards = obligationCards(first).filter((card) => card.object === 'variant-action'
    && card.locations[0].nodeId === 'row4');
  assert.equal(cards.length, 1, '未答时该行 needs_b2 出卡');
  const card = cards[0];
  // 卡面带 switch-language 答法（activator 为 dropmenu toggle、panel 为 on 态）
  const option = card.options.find((item) => item.id === 'switch-language');
  assert.ok(option, '卡上有切到指定语言答法');
  assert.deepEqual(option.extra, ['locale']);
  assert.equal(option.value.action, 'open-link');
  assert.equal(option.value.url, null);
  // 非法 locale（不在五码集合）被拒绝
  assert.equal(checkObligationAnswer(card, { ...option.value, locale: 'xx' }, []), false, '非法 locale 必须拒绝');
  assert.equal(checkObligationAnswer(card, { ...option.value, language: 'zh-CN' }, []), false, '直写 language 非五码也要拒绝');
  // 按卡面真实字段提交 locale:'ko' → 转五码 kr 进合同（不传 language）
  const value = { ...option.value, locale: 'ko' };
  assert.equal(checkObligationAnswer(card, value, []), true, '卡面 locale 必须被接受并转换');
  const config = { dataContract: { obligations: { [card.obligationId]: { basis: card.basis, value } } } };
  const second = derive(inventory, config);
  const va = second.obligations.find((row) => row.id === card.obligationId);
  assert.equal(va.status, 'determined', '答完后该行 variant-action 转 determined');
  assert.equal(va.contract.action.language, 'kr');
  const manual = languageRows(second).find((row) => row.subject.id === 'Idm1;row4');
  assert.ok(manual, '同 subject 出现 language-action 义务');
  assert.equal(manual.status, 'determined');
  assert.equal(manual.contract.url, null);
  assert.equal(manual.contract.language, 'kr');
  assert.equal(manual.evidence.via, 'manual-locale');
  assert.equal(manual.evidence.manualLocale, true, 'evidence 带 manualLocale 审计标记');
  assert.ok(manual.contract.key.startsWith('language-'), 'key 与自称表行同一形态');
  // 人工行的 key 必须等于该行展平引用的共享键（与 renderer 同口径）
  assert.equal(manual.contract.key, languageLinkKey(flattenedRef('dm1', 'row4')));
  // 该行不再出卡
  assert.equal(obligationCards(second).filter((c) => c.object === 'variant-action').length, 0);
});

test('collectB2 todos 链路：aggregateLinkTodos 收 determined 且 url:null 的语言义务，kind 复用 link-url-pending', () => {
  const { inventory } = dropmenuFixture();
  inventory.devTodo = [];
  const obligations = derive(inventory);
  const todos = aggregateLinkTodos({ pc: inventory }, obligations);
  const languageTodos = todos.filter((row) => row.kind === 'link-url-pending' && row.language);
  assert.equal(languageTodos.length, 4, '自称表认出的四行进待办');
  for (const todo of languageTodos) {
    assert.equal(todo.kind, 'link-url-pending', '必须复用 link-url-pending kind，否则被 stage-record 过滤丢弃');
    assert.ok(LANG_CODES.includes(todo.language));
    assert.ok(todo.key.startsWith('language-'));
    assert.ok(todo.locations.some((loc) => loc.end === 'pc' && String(loc.nodeId).startsWith('Idm1;')));
    assert.equal(todo.blocking, false);
  }
  // 人工 locale 行答完后也进同一份待办
  const card = obligationCards(obligations).find((c) => c.object === 'variant-action' && c.locations[0].nodeId === 'row4');
  const option = card.options.find((item) => item.id === 'switch-language');
  const value = { ...option.value, locale: 'ko' };
  const config = { dataContract: { obligations: { [card.obligationId]: { basis: card.basis, value } } } };
  const second = derive(inventory, config);
  const todosAfter = aggregateLinkTodos({ pc: inventory }, second);
  const manual = todosAfter.find((row) => row.language === 'kr');
  assert.ok(manual, '人工指定 kr 的行也进 link-url-pending 待办');
  assert.equal(manual.kind, 'link-url-pending');
  assert.equal(manual.key, languageLinkKey(flattenedRef('dm1', 'row4')));
  assert.equal(languageRows(second).length, 5, '四条自称表 + 一条人工 locale');
  // 建议 1 回归：答卡回写的 url:null 绑定会让 compile 在同一节点生成 devTodo，
  // 义务行再聚一遍不得把同一位置计成两条
  inventory.devTodo = [{
    kind: 'link-url-pending', key: manual.key, node: { id: 'Idm1;row4', scope: 'page' }, section: 1,
  }];
  const todosDedup = aggregateLinkTodos({ pc: inventory }, second);
  const dedupRow = todosDedup.find((row) => row.language === 'kr');
  const row4Locations = dedupRow.locations.filter((loc) => loc.nodeId === 'Idm1;row4');
  assert.equal(row4Locations.length, 1, 'devTodo 与义务行同一位置只计一次：' + JSON.stringify(dedupRow.locations));
  inventory.devTodo = [];
});

test('dev-todos.md 序列化形状：语言待办与 links 键值双路径可见（H 留档 fence 的 details 结构）', () => {
  // H 阶段 freezeEvidence 把 todos + 成品 config.links/languageUrls 全量写入 dev-todos.md。
  // 此处直接断言该 details 结构语言键可断言出现（todos 段 + links 段），与 evidence-bundle.mjs 同形状。
  const { inventory } = dropmenuFixture();
  inventory.devTodo = [];
  const obligations = derive(inventory);
  const todos = aggregateLinkTodos({ pc: inventory }, obligations);
  // renderer 现状：键落在 config.links（languageUrls 留给开发覆盖，设计侧不预写）
  const links = Object.fromEntries(todos.filter((row) => row.language).map((row) => [row.key, null]));
  const details = { links, languageUrls: {}, social: {}, api: null, components: {}, todos };
  const markdown = '# 开发交接待办\n\n设计侧静态交付完成 ≠ 正式上线。\n\n~~~json\n' + JSON.stringify(details, null, 2) + '\n~~~\n';
  const key = languageLinkKey(flattenedRef('dm1', 'row0'));
  assert.ok(markdown.includes(key), 'dev-todos.md 含语言键');
  assert.ok(markdown.includes('"link-url-pending"'), 'todos 段出现 link-url-pending');
  assert.ok(markdown.includes('"language"'), '语言标识可见');
  assert.ok(markdown.includes('"links"'), 'links 段可见');
});

/* ---------- 评审阻断 3/4：渲染侧回归 ---------- */

test('评审阻断 4 回归：组件内社媒链接渲染不误报键不一致（断言只约束 language-action）', async () => {
  const { buildPage } = await import('../src/c-page-render.mjs');
  const panelScope = 'component-set:socialset';
  const defScope = panelScope;
  // 社媒按钮定义在组件集变体里，页实例展平成 Iowner;social-def；社媒走 external-link 业务键，
  // 若断言误伤 external-link，本用例会 fail-visible「语言义务键与渲染散列不一致」。
  const setNodes = [
    { id:'variantA', scope:defScope, role:null, status:'determined', type:'COMPONENT',
      box:{ x:0, y:0, w:100, h:100 }, pageBox:{ x:0, y:0, w:100, h:100 }, parentBox:{ x:0, y:0, w:100, h:100 } },
    { id:'social-def', scope:defScope, role:'btn', type:'INSTANCE', status:'determined', parentId:'variantA', ancestorIds:['variantA'],
      name:'btn/社媒', label:'社媒', action:{ type:'open-link', key:'social-1', url:'https://discord.example-real.com/x' },
      box:{ x:0, y:0, w:40, h:40 }, pageBox:{ x:0, y:0, w:40, h:40 }, parentBox:{ x:0, y:0, w:100, h:100 } },
  ];
  const owner = {
    id:'owner1', scope:'page', role:'switch', name:'switch/社媒组', status:'determined', type:'INSTANCE', parentId:'screen',
    ancestorIds:['screen'],
    pagination:{ kind:'panels', panels:[{ id:'variantA', scope:defScope }] },
    box:{ x:0, y:0, w:100, h:100 }, pageBox:{ x:0, y:0, w:100, h:100 }, parentBox:{ x:0, y:0, w:390, h:844 },
  };
  const instSocial = {
    id:'Iowner1;social-def', scope:'page', role:'btn', type:'INSTANCE', status:'determined', parentId:'owner1', ancestorIds:['screen','owner1'],
    name:'btn/社媒', label:'社媒', action:{ type:'open-link', key:'social-1', url:'https://discord.example-real.com/x' },
    box:{ x:0, y:0, w:40, h:40 }, pageBox:{ x:0, y:0, w:40, h:40 }, parentBox:{ x:0, y:0, w:100, h:100 },
  };
  const inventory = {
    nodes:[
      { id:'screen', scope:'page', role:'sec', name:'sec/1-首页', label:'1', status:'determined', type:'FRAME',
        box:{ x:0, y:0, w:390, h:844 }, pageBox:{ x:0, y:0, w:390, h:844 }, parentBox:{ x:0, y:0, w:390, h:844 } },
      owner, instSocial,
    ],
    relations:[
      relation('instance-uses-variant', ref('owner1'), { id:'variantA', scope:defScope, componentSetId:'socialset' }),
      relation('component-set-has-variant', { id:'socialset', scope:'component-set' }, { id:'variantA', scope:defScope }),
    ],
    attachments:{ componentSets:[{ id:'socialset', variants:[{ id:'variantA', name:'state=a', nodes:setNodes }], nodes:setNodes }] },
  };
  // 社媒义务 determined（归并行，业务键 social-1）——触发渲染侧 confirmed('external-link') 路径
  const socialRow = {
    id:'ext', kind:'external-link', end:'pc', status:'determined', subject:ref('social-def', defScope), screen:ref('screen'),
    evidence:{ key:'social-1', social:true, instances:[ref('Iowner1;social-def')] },
    contract:{ key:'social-1', url:'https://discord.example-real.com/x', identity:'discord' },
  };
  const payload = { schema:'onepage-obligations/v1', obligations:[socialRow] };
  let page;
  assert.doesNotThrow(() => {
    page = buildPage({ baseLanguage:'cn', ends:['pc'], inventories:{ pc:inventory }, manifest:{ assets:[], fonts:[] }, pairing:{}, obligations:payload });
  }, '组件内社媒链接不得触发语言键断言');
  const config = JSON.parse(JSON.parse(page.files['js/config.js'].match(/JSON\.parse\((.*)\)/)[1]));
  assert.equal(config.links['social-1'], 'https://discord.example-real.com/x', '社媒键值按义务合同兑现');
  // 且不得出现 language- 前缀键
  assert.ok(!Object.keys(config.links).some((key) => key.startsWith('language-')), '社媒渲染不得产生 language 键');
});

test('评审阻断 3 回归：同一行出现在两个 dropmenu 位置，config.actions 用同一个 key', async () => {
  const { buildPage } = await import('../src/c-page-render.mjs');
  const defScope = 'component-set:dmset2';
  // 行源定义在 dropmenu 组件集 on 变体里：rowA（简体中文，implicitClick 在页实例展平副本上）
  const offNodes = [
    { id:'variantOff', scope:defScope, role:null, status:'determined', type:'COMPONENT', name:'Property 1=off',
      box:{ x:0, y:0, w:120, h:30 }, pageBox:{ x:0, y:0, w:120, h:30 }, parentBox:{ x:0, y:0, w:120, h:30 } },
    { id:'offLabel', scope:defScope, role:'copy', type:'TEXT', status:'determined', parentId:'variantOff', ancestorIds:['variantOff'],
      name:'copy/语言', text:{ characters:'语言', fontFamily:'Fixture', fontWeight:400 },
      box:{ x:0, y:0, w:60, h:20 }, pageBox:{ x:0, y:0, w:60, h:20 }, parentBox:{ x:0, y:0, w:120, h:30 } },
  ];
  const setNodes = [
    { id:'variantOn', scope:defScope, role:null, status:'determined', type:'COMPONENT', name:'Property 1=on',
      box:{ x:0, y:0, w:120, h:120 }, pageBox:{ x:0, y:0, w:120, h:120 }, parentBox:{ x:0, y:0, w:120, h:120 } },
    { id:'rowA', scope:defScope, role:'btn', type:'INSTANCE', status:'determined', parentId:'variantOn', ancestorIds:['variantOn'],
      name:'btn/切换语言', label:'切换语言', componentId:'rowmaster',
      box:{ x:0, y:0, w:100, h:20 }, pageBox:{ x:0, y:0, w:100, h:20 }, parentBox:{ x:0, y:0, w:120, h:120 } },
  ];
  const sec = { id:'screen', scope:'page', role:'sec', name:'sec/1-首页', label:'1', status:'determined', type:'FRAME',
    box:{ x:0, y:0, w:390, h:844 }, pageBox:{ x:0, y:0, w:390, h:844 }, parentBox:{ x:0, y:0, w:390, h:844 } };
  // 两个 dropmenu 位置：导航 dmNav 与页脚 dmFoot，都引用同一变体
  const dm = (id) => ({ id, scope:'page', role:'dropmenu', name:'dropmenu/多语言', status:'determined', type:'INSTANCE', parentId:'screen',
    ancestorIds:['screen'],
    box:{ x:0, y:0, w:120, h:120 }, pageBox:{ x:0, y:0, w:120, h:120 }, parentBox:{ x:0, y:0, w:390, h:844 } });
  const dmNav = dm('dmNav'), dmFoot = dm('dmFoot');
  // 展平行：implicitClick 打标在页实例展平副本上，两处位置 id 不同
  const flat = (ownerId) => ({ id:'I' + ownerId + ';rowA', scope:'page', role:'btn', type:'INSTANCE', status:'determined',
    parentId:ownerId, ancestorIds:['screen',ownerId], name:'btn/切换语言', label:'切换语言', componentId:'rowmaster',
    implicitClick:{ kind:'lang-option', dropmenu:ref(ownerId), locale:'zh-CN' },
    box:{ x:0, y:0, w:100, h:20 }, pageBox:{ x:0, y:0, w:100, h:20 }, parentBox:{ x:0, y:0, w:120, h:120 } });
  const flatNav = flat('dmNav'), flatFoot = flat('dmFoot');
  const inventory = {
    nodes:[sec, dmNav, dmFoot, flatNav, flatFoot],
    relations:[
      relation('instance-uses-variant', ref('dmNav'), { id:'variantOn', scope:defScope, componentSetId:'dmset2' }),
      relation('instance-uses-variant', ref('dmFoot'), { id:'variantOn', scope:defScope, componentSetId:'dmset2' }),
      relation('component-set-has-variant', { id:'dmset2', scope:'component-set' }, { id:'variantOff', scope:defScope }),
      relation('component-set-has-variant', { id:'dmset2', scope:'component-set' }, { id:'variantOn', scope:defScope }),
    ],
    attachments:{ componentSets:[{ id:'dmset2', variants:[{ id:'variantOff', name:'Property 1=off', nodes:offNodes }, { id:'variantOn', name:'Property 1=on', nodes:setNodes }], nodes:[...offNodes, ...setNodes], componentPropertyDefinitions:{ 'Property 1':{ type:'VARIANT', variantOptions:['off','on'] } } }] },
  };
  // 义务：两处 determined language-action（compile/derive 的真实产物形状），url 为 null
  const keyExpected = languageLinkKey(flatNav);
  assert.equal(languageLinkKey(flatNav), languageLinkKey(flatFoot), '两处位置 key 归并一致');
  assert.equal(languageLinkKey(flatNav), languageLinkKey({ id:'rowA', scope:defScope }), '与定义空间源同键');
  const langRow = (subject, ownerRef) => ({
    id:'lang-' + subject.id, kind:'language-action', end:'pc', status:'determined', subject, screen:ref('screen'),
    evidence:{ key:keyExpected, via:'self-name', dropmenu:ownerRef, social:false },
    contract:{ key:keyExpected, url:null, language:'cn' },
  });
  const payload = { schema:'onepage-obligations/v1', obligations:[langRow(ref(flatNav.id), ref('dmNav')), langRow(ref(flatFoot.id), ref('dmFoot'))] };
  const page = buildPage({ baseLanguage:'cn', ends:['pc'], inventories:{ pc:inventory }, manifest:{ assets:[], fonts:[{ sha256:'a'.repeat(64), faces:['Fixture/400'], path:'css/font/' + 'a'.repeat(64) + '.woff2' }] }, pairing:{}, obligations:payload });
  const config = JSON.parse(JSON.parse(page.files['js/config.js'].match(/JSON\.parse\((.*)\)/)[1]));
  const langKeys = Object.keys(config.links).filter((key) => key.startsWith('language-'));
  assert.equal(langKeys.length, 1, '两个位置只产生一个语言键：' + JSON.stringify(config.links));
  assert.equal(langKeys[0], keyExpected, '渲染键与义务合同键、todos 键同一把');
  assert.equal(config.links[keyExpected], null, '语言待填地址为 null');
  // 两个展平行的 config.actions key 都必须指向同一把键
  const actionKeys = Object.values(config.actions ?? {}).filter((action) => action.type === 'open-link').map((action) => action.key);
  assert.ok(actionKeys.length >= 1);
  assert.ok(actionKeys.every((key) => key === keyExpected), 'config.actions 全部指向同一把 language 键：' + JSON.stringify(actionKeys));
  // todos 键同口径（aggregateLinkTodos 用义务合同 key，同一把已在上游断言，这里补一遍端到端）
  const obligationsDerived = deriveObligations({ scope, inventories:{ pc:inventory }, config:{} });
  const derivedKeys = new Set(obligationsDerived.obligations.filter((row) => row.kind === 'language-action' && row.status === 'determined').map((row) => row.contract.key));
  assert.equal(derivedKeys.size, 1, '义务层两处也归并一把键');
  assert.ok(derivedKeys.has(keyExpected), '义务 key、渲染 key 同一把');
});

test('评审二轮阻断 1 回归：@action 命名的语言行不走语言义务投影，原动作保留', () => {
  const { inventory } = dropmenuFixture();
  // English 行（row2）：设计师用 @action=copyit 命名给了 copy-text 动作（compile 的 source 是 config.actions:<name>）。
  const explicitRow = inventory.nodes.find((node) => node.id === 'Idm1;row2');
  delete explicitRow.implicitClick;
  explicitRow.componentId = 'btn-master';
  explicitRow.action = { type: 'copy-text', value: 'en', source: 'config.actions:copyit' };
  for (const node of inventory.nodes.filter((item) => item.id.startsWith('Idm1;row') && item.id !== 'Idm1;row2')) {
    node.componentId = 'btn-master';
  }
  const result = derive(inventory);
  // copy-text 不是 open-link 根本不进 linkNodes，但关键断言是：不得有 determined url:null 合同覆盖它
  for (const row of result.obligations.filter((item) => item.subject.id === 'Idm1;row2')) {
    assert.ok(!(row.status === 'determined' && row.contract?.url === null),
      '不得生成覆盖显式 @action 的 url:null 合同：' + row.kind);
  }
  const implicitRow = result.obligations.find((row) => row.evidence?.via === 'self-name' && row.subject.id === 'Idm1;row2');
  assert.equal(implicitRow, undefined, '@action 行不进 implicitClick 语言义务投影');
  // 其余 implicitClick 行不受影响
  const implicitRows = languageRows(result).filter((row) => row.status === 'determined' && row.contract?.url === null);
  assert.equal(implicitRows.length, 3);
});

test('评审二轮阻断 2 回归：switch-language 答法缺 locale 拒绝；constructor/toString/__proto__ 不是合法 locale', () => {
  const { inventory } = dropmenuFixture();
  const first = derive(inventory);
  const card = obligationCards(first).find((c) => c.object === 'variant-action' && c.locations[0].nodeId === 'row4');
  const option = card.options.find((item) => item.id === 'switch-language');
  // (a) 省略 locale/language：不得落成普通 open-link
  assert.equal(checkObligationAnswer(card, { ...option.value }, []), false, '缺 locale 必须拒绝，不得静默落成普通 open-link');
  // (b) 原型键伪装 locale
  for (const forged of ['constructor', 'toString', '__proto__']) {
    assert.equal(checkObligationAnswer(card, { ...option.value, locale: forged }, []), false, `原型键 ${forged} 不得被接受`);
    assert.equal(langCodeOf(forged), null, `langCodeOf(${forged}) 必须为 null`);
  }
  // 非字符串拒绝
  assert.equal(langCodeOf({}), null);
  assert.equal(langCodeOf(null), null);
  assert.equal(langCodeOf(1), null);
  // 合法值仍可用
  assert.equal(checkObligationAnswer(card, { ...option.value, locale: 'ko' }, []), true);
  assert.equal(langCodeOf('ko'), 'kr');
});

test('评审二轮阻断 3 回归：同 key 多位置人工 locale——一致归并一条，冲突不静默选边', () => {
  const { inventory } = dropmenuFixture();
  // 第二个 dropmenu 位置 dm2：同一行叶子 row4（同组件来源，key 归一后相同）
  const flat2 = {
    id: 'Idm2;row4', scope: 'page', parentId: 'Idm2;dmlist', ancestorIds: ['sec1', 'dm2', 'Idm2;dmlist'],
    role: 'btn', name: 'btn/切换语言', label: '切换语言', type: 'INSTANCE', status: 'determined',
  };
  inventory.nodes.push(
    { id: 'dm2', scope: 'page', role: 'dropmenu', name: 'dropmenu/多语言', status: 'determined', type: 'INSTANCE', parentId: 'sec1', ancestorIds: ['sec1'] },
    { id: 'Idm2;dmlist', scope: 'page', parentId: 'dm2', ancestorIds: ['sec1', 'dm2'], role: 'list', name: 'list/语言按钮', type: 'FRAME', status: 'determined' },
    flat2,
  );
  inventory.relations.push(relation('instance-uses-variant', ref('dm2'), { id: 'dmv1', scope: 'component-set:dmset', componentSetId: 'dmset' }));
  // dm2 也需要分页面板声明才能进入 variant-action 推导（dropmenu 以 on 面板为 activator 载体）
  inventory.nodes.find((n) => n.id === 'dm2').pagination = { kind: 'panels', panels: [{ id: 'dmv0', scope: 'component-set:dmset' }, { id: 'dmv1', scope: 'component-set:dmset' }] };
  inventory.nodes.find((n) => n.id === 'dm1').pagination ??= { kind: 'panels', panels: [{ id: 'dmv0', scope: 'component-set:dmset' }, { id: 'dmv1', scope: 'component-set:dmset' }] };
  assert.equal(languageLinkKey({ id: 'Idm1;row4', scope: 'page' }), languageLinkKey(flat2), '前提：两位置同 key');
  const first = derive(inventory);
  const cards = obligationCards(first).filter((c) => c.object === 'variant-action' && c.locations[0].nodeId === 'row4');
  // 两个位置各一张卡（subject 同为 row4 但 owner 不同 → obligation id 不同）
  assert.equal(cards.length, 2, '两个位置各出一张卡：' + JSON.stringify(cards.map((c) => c.id)));
  const answer = (card, locale) => ({ basis: card.basis, value: { ...card.options.find((o) => o.id === 'switch-language').value, locale } });
  // 场景一：两位置答同一 locale → 归并成一条 determined，instances 覆盖两处
  const sameConfig = { dataContract: { obligations: Object.fromEntries(cards.map((card) => [card.obligationId, answer(card, 'ko')])) } };
  const merged = derive(inventory, sameConfig);
  const manualRows = languageRows(merged).filter((row) => row.evidence?.manualLocale);
  assert.equal(manualRows.length, 1, '同 locale 归并为一条：' + JSON.stringify(manualRows.map((r) => r.id)));
  assert.equal(manualRows[0].status, 'determined');
  assert.equal(manualRows[0].contract.language, 'kr');
  assert.deepEqual(manualRows[0].evidence.instances.map((item) => item.id).sort(), ['Idm1;row4', 'Idm2;row4'].sort(), '两处位置进 instances');
  assert.equal(obligationCards(merged).filter((c) => c.object === 'variant-action' && c.locations[0].nodeId === 'row4').length, 0, '一致时 row4 不再有卡');
  assert.equal(obligationCards(merged).filter((c) => c.object === 'language-action').length, 0, '一致时无 language-action 卡');
  // 场景二：两位置答不同 locale → 不生成 determined，出 needs_b2 诊断行
  const conflictConfig = { dataContract: { obligations: {
    [cards[0].obligationId]: answer(cards[0], 'ko'),
    [cards[1].obligationId]: answer(cards[1], 'ja'),
  } } };
  const conflicted = derive(inventory, conflictConfig);
  const manualConflict = languageRows(conflicted).filter((row) => row.evidence?.manualLocale);
  assert.equal(manualConflict.length, 1, '冲突也只出一条（诊断行）');
  assert.equal(manualConflict[0].status, 'needs_b2', '冲突不得静默落成 determined');
  assert.equal(manualConflict[0].contract, null, '冲突不生成合同');
  assert.deepEqual(manualConflict[0].evidence.conflictingLocales, ['jp', 'kr'].sort(), '诊断列出冲突 locale');
  assert.ok(manualConflict[0].evidence.conflict, '带人读诊断');
  // 冲突行出 language-action 卡，可以重答统一 locale 后落定
  const langCard = obligationCards(conflicted).find((c) => c.object === 'language-action');
  assert.ok(langCard, '冲突转 language-action 卡提供重答路径');
  const reanswerValue = { key: manualConflict[0].evidence.key, identity: 'kr', url: null };
  assert.equal(checkObligationAnswer(langCard, reanswerValue, []), true, '重答统一 locale 合法');
  const resolved = derive(inventory, { dataContract: { obligations: {
    ...conflictConfig.dataContract.obligations,
    [langCard.obligationId]: { basis: langCard.basis, value: reanswerValue },
  } } });
  const afterRows = languageRows(resolved).filter((row) => row.evidence?.manualLocale);
  assert.equal(afterRows.length, 1);
  assert.equal(afterRows[0].status, 'determined', '重答后落定');
  assert.equal(afterRows[0].evidence.legacyKey, undefined, '散列键重答无需迁移，不留 legacyKey');
  // 存量业务键重答：回放时按义务主体同一迁移，原键进 evidence.legacyKey 审计
  //（与 add() 回放的迁移同一口径，冲突行通道不能丢掉原答案键的追溯）。
  const legacyReanswer = { key: 'link', identity: 'kr', url: null };
  const legacyResolved = derive(inventory, { dataContract: { obligations: {
    ...conflictConfig.dataContract.obligations,
    [langCard.obligationId]: { basis: langCard.basis, value: legacyReanswer },
  } } });
  const legacyRows = languageRows(legacyResolved).filter((row) => row.evidence?.manualLocale);
  assert.equal(legacyRows.length, 1);
  assert.equal(legacyRows[0].status, 'determined', '存量业务键重答也落定');
  assert.equal(legacyRows[0].contract.key, languageLinkKey({ id: 'Idm1;row4', scope: 'page' }), '合同键归一为渲染散列键');
  assert.equal(legacyRows[0].evidence.legacyKey, 'link', '原业务键进 evidence.legacyKey 审计');
  assert.equal(legacyRows[0].contract.url, null, 'url 原样保留');
  assert.equal(legacyRows[0].contract.language, 'kr', 'locale 原样保留');
});

test('按钮打开的弹窗里，不在自称表的行并入同文字的那张人工卡', () => {
  const { inventory } = dropmenuFixture();
  const scopeName = 'modal:m1';
  inventory.attachments.modals = [
    { id: 'm1', nodes: [
      { id: 'm1', scope: scopeName, role: 'modal', label: '语言', name: 'modal/语言', status: 'determined', type: 'FRAME' },
      { id: 'me', scope: scopeName, role: 'btn', label: 'English', name: 'btn/English', status: 'determined', type: 'INSTANCE', parentId: 'm1', ancestorIds: ['m1'], componentId: 'lang-row', implicitClick: { kind: 'lang-option', modal: { id: 'm1', scope: scopeName }, locale: 'en' } },
      { id: 'mb', scope: scopeName, role: 'btn', label: '切换语言', name: 'btn/多语言切换', status: 'determined', type: 'INSTANCE', parentId: 'm1', ancestorIds: ['m1'], componentId: 'lang-row' },
      { id: 'mt', scope: scopeName, role: 'copy', type: 'TEXT', status: 'determined', parentId: 'mb', ancestorIds: ['m1', 'mb'], text: { characters: '한국인' } },
    ] },
    { id: 'm2', nodes: [
      { id: 'm2', scope: 'modal:m2', role: 'modal', label: '其它', name: 'modal/其它', status: 'determined', type: 'FRAME' },
      { id: 'plain', scope: 'modal:m2', role: 'btn', label: '普通', name: 'btn/普通', status: 'determined', type: 'INSTANCE', parentId: 'm2', ancestorIds: ['m2'], componentId: 'plain' },
      { id: 'pt', scope: 'modal:m2', role: 'copy', type: 'TEXT', status: 'determined', parentId: 'plain', ancestorIds: ['m2', 'plain'], text: { characters: '한국인' } },
    ] },
  ];
  inventory.nodes.push(
    { id: 'opener', scope: 'page', role: 'btn', status: 'determined', action: { type: 'open-modal', targets: [{ id: 'm1' }] } },
    { id: 'opener2', scope: 'page', role: 'btn', status: 'determined', action: { type: 'open-modal', targets: [{ id: 'm2' }] } },
  );
  const cards = obligationCards(derive(inventory)).filter((card) => card.object === 'variant-action');
  assert.equal(cards.length, 1);
  assert.ok(cards[0].locations.some((loc) => loc.nodeId === 'mb'));
  assert.ok(!cards[0].locations.some((loc) => loc.nodeId === 'plain'));
  const buttonIds = buildButtonQuestions({ pc: inventory }).questions.flatMap((card) => card.locations.map((loc) => loc.nodeId));
  assert.ok(buttonIds.includes('plain') && !buttonIds.includes('mb'));
  const applied = applyAnswers({
    config: {}, questions: cards, inventories: { pc: inventory },
    answers: [{ id: cards[0].id, fingerprint: cards[0].fingerprint, value: { ...cards[0].options.find((opt) => opt.id === 'switch-language').value, locale: 'ko' } }],
  });
  const key = cards[0].options.find((opt) => opt.id === 'switch-language').value.key;
  assert.equal(applied.bindings['node:mb'].action.url, null);
  assert.equal(applied.bindings['node:mb'].action.key, key);
  inventory.attachments.modals[0].nodes.find((node) => node.id === 'mb').action = { ...applied.bindings['node:mb'].action, source: 'config.bindings:action' };
  const again = obligationCards(derive(inventory, applied));
  assert.ok(!again.some((card) => card.object === 'language-action' && card.locations.some((loc) => loc.nodeId === 'mb')));
  const settled = derive(inventory, applied).obligations.find((row) => row.kind === 'language-action' && row.status === 'determined' && row.contract?.language === 'kr');
  assert.equal(settled.contract.key, key);
});

test('存量迁移：language-action 旧业务键 answer 在回放时规范化为渲染散列键', () => {
  const { inventory } = dropmenuFixture();
  // 真稿形状：binding 写的 open-link(key='link') 落在 dropmenu 展平行上（配置来源不是
  // figma 命名），compile 后节点携带 action；因为没有 langs/implicitClick，classify 为
  // language 且 semantic 空 → needs_b2 语言义务行。人答旧键 'link'（B2 当时接受）。
  const flat = inventory.nodes.find((node) => node.id === 'Idm1;row0');
  delete flat.implicitClick;
  flat.action = { type: 'open-link', key: 'link', url: null, source: 'config.bindings:action' };
  const first = derive(inventory);
  const row = first.obligations.find((item) => item.kind === 'language-action'
    && item.subject.id === 'Idm1;row0' && !item.evidence?.via);
  assert.ok(row, 'binding 写的语言行进通用语言义务投影');
  assert.equal(row.status, 'needs_b2', '无 langs 语义先出卡');
  assert.equal(row.evidence.key, 'link', '事实保留原 compile 键');
  // 存量答案：旧业务键 'link'，basis 匹配证明主体同一
  const legacy = { key: 'link', identity: 'cn', url: null };
  const migrated = derive(inventory, { dataContract: { obligations: {
    [row.id]: { basis: row.basis, value: legacy },
  } } });
  const replayed = migrated.obligations.find((item) => item.id === row.id);
  assert.equal(replayed.status, 'determined', '存量答案仍能落定');
  const canonical = languageLinkKey({ id: 'Idm1;row0', scope: 'page' });
  assert.ok(canonical.startsWith('language-'));
  assert.equal(replayed.contract.key, canonical, '合同键规范化为渲染散列键，C2 键共享断言一致');
  assert.equal(replayed.contract.identity, 'cn', 'identity 原样保留');
  assert.equal(replayed.contract.url, null, 'url 原样保留');
  assert.equal(replayed.evidence.legacyKey, 'link', '原键进 evidence.legacyKey 审计');
});

test('写键校验：language-action 卡答案必须是散列键，业务键与错别字拒绝', () => {
  const { inventory } = dropmenuFixture();
  const flat = inventory.nodes.find((node) => node.id === 'Idm1;row0');
  delete flat.implicitClick;
  flat.action = { type: 'open-link', key: 'link', url: null, source: 'config.bindings:action' };
  const first = derive(inventory);
  const row = first.obligations.find((item) => item.kind === 'language-action'
    && item.subject.id === 'Idm1;row0' && !item.evidence?.via);
  const card = obligationCards(first).find((c) => c.object === 'language-action' && c.obligationId === row.id);
  assert.ok(card, '出语言卡');
  const canonical = languageLinkKey({ id: 'Idm1;row0', scope: 'page' });
  assert.equal(checkObligationAnswer(card, { key: 'link', identity: 'cn', url: null }, []), false,
    '业务键 answer 写键阶段拒绝，不再进配置');
  assert.equal(checkObligationAnswer(card, { key: 'language-typo', identity: 'cn', url: null }, []), false,
    '错别字键拒绝');
  assert.equal(checkObligationAnswer(card, { key: canonical, identity: 'cn', url: null }, []), true,
    '散列键 answer 合法');
  // 写入正确答案后回放：合同键就是散列键，不需要迁移
  const settled = derive(inventory, { dataContract: { obligations: {
    [row.id]: { basis: row.basis, value: { key: canonical, identity: 'cn', url: null } },
  } } });
  const replayed = settled.obligations.find((item) => item.id === row.id);
  assert.equal(replayed.status, 'determined');
  assert.equal(replayed.contract.key, canonical);
  assert.equal(replayed.evidence.legacyKey, undefined, '正确键不触发迁移审计');
});

test('写键校验：switch-language 的 open-link 键必须是散列键', () => {
  const { inventory } = dropmenuFixture();
  const first = derive(inventory);
  const card = obligationCards(first).find((c) => c.object === 'variant-action' && c.locations[0].nodeId === 'row4');
  const option = card.options.find((item) => item.id === 'switch-language');
  assert.equal(checkObligationAnswer(card, { ...option.value, key: 'link', locale: 'ko' }, []), false,
    '手动覆盖为业务键拒绝');
  assert.equal(checkObligationAnswer(card, { ...option.value, locale: 'ko' }, []), true,
    '卡面预填散列键仍合法');
});
