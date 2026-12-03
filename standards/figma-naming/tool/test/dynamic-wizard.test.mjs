import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanDynamicCandidates, buildDynamicRenamePlan } from '../src/onepage/dynamic-wizard.mjs';
import { applyMatched, matchEntries, undoMatched, validatePlan } from '../plugin/apply-plan.mjs';

const node = (id, name, children = [], extra = {}) => ({
  id, name, type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width: 240, height: 120 }, children, ...extra,
});
const text = (id, name, characters = name) => node(id, name, [], { type: 'TEXT', characters });
const instance = (id, componentId, children = [], name = 'grp/card') => node(id, name, children, { type: 'INSTANCE', componentId });
const component = (id, name, children = []) => node(id, name, children, { type: 'COMPONENT' });
const set = (id, property, values) => node(id, 'grp/' + id, values.map((value, i) => component(id + i, property + '=' + value)), {
  type: 'COMPONENT_SET', componentPropertyDefinitions: { [property]: { type: 'VARIANT', variantOptions: values } },
});
const snapshot = (children, definitions = []) => ({
  fileKey: 'example-file', sectionId: 'page',
  document: node('page', 'cn_pc', [node('first', 'sec/1-Home'), node('second', 'sec/2-Rank', children), ...definitions]),
});
const dynamic = path => ({ choice: 'dynamic', path });
const list = (layoutMode = 'VERTICAL') => node('players', 'list/Players', [
  node('item1', 'item/First', [
    text('player', '选手名字'), text('region', 'Region', '华东'), text('empty', '', '空名'),
    node('avatar', 'img/Avatar [replaceable]', [text('baked', '切好的占位1')]),
    text('existing', 'Title@field=title', '标题'),
  ]),
  node('item2', 'item/Second', [text('other', '第二项')]),
], { layoutMode });

function fixture(layoutMode) {
  return snapshot([
    list(layoutMode), text('amount', '金额 ￥800'), text('date', '2026-12-05'), text('caption', '独立标题'),
    node('image', 'img/Hero'), instance('status', 'status-set0'), instance('lang', 'lang-set0'),
    instance('drop', 'drop-set0', [], 'dropmenu/options'), instance('toggle', 'drop-set0'),
    instance('button', 'button-set0', [], 'btn/press@sec=next'),
  ], [
    set('status-set', 'Stage', ['ready', 'finished']), set('lang-set', 'lang', ['cn', 'en']),
    set('drop-set', 'Visible', ['on', 'off']), set('button-set', 'Mode', ['hover', 'pressed', 'disabled']),
  ]);
}

test('确定性扫描五类候选，默认全部静态', () => {
  const source = fixture();
  const options = { extraFields: ['caption', 'image', 'other'] };
  const scan = scanDynamicCandidates(source, options);
  assert.deepEqual(scan, scanDynamicCandidates(source, options));
  assert.deepEqual(scan.candidates.map(row => [row.nodeId, row.kind]), [
    ['second', 'show'], ['players', 'list'], ['player', 'text'], ['region', 'text'],
    ['empty', 'text'], ['avatar', 'image'], ['other', 'text'], ['amount', 'text'],
    ['date', 'text'], ['caption', 'text'], ['image', 'image'], ['status', 'state'],
  ]);
  assert(scan.candidates.every(row => row.choice === 'static'));
  assert.deepEqual(scan.candidates[1].choices, ['static', 'list', 'slots']);
  assert.equal(scan.candidates[1].templateId, 'item1');
  assert.equal(scan.candidates[1].autoLayout, true);
  assert.equal(scanDynamicCandidates(fixture('NONE')).candidates[1].autoLayout, false);
  assert.deepEqual(buildDynamicRenamePlan(source).plan?.entries, []);
});

test('建议模式生成模板、非正文用途名和示例，并走插件校验、写入、撤回', () => {
  const source = fixture();
  const original = structuredClone(source);
  const answers = {
    second: dynamic(), players: 'list', player: dynamic('playerName'), avatar: dynamic('avatarUrl'),
    amount: dynamic(), status: dynamic(),
  };
  const result = buildDynamicRenamePlan(source, { answers });
  assert.deepEqual(source, original);
  assert.deepEqual(result, buildDynamicRenamePlan(source, { answers }));
  assert.equal(result.preflight.ok, true, JSON.stringify(result.preflight));
  const renames = new Map(result.plan.entries.map(row => [row.nodeId, row.to]));
  assert.equal(renames.get('players'), 'list/Players@data=list:rank.players');
  assert.equal(renames.get('item1'), 'item/First@template');
  assert(!renames.has('item2'));
  assert.equal(renames.get('player'), 'playerName@field=playerName');
  assert.equal(renames.get('avatar'), 'img/Avatar@field=avatarUrl');
  assert.match(renames.get('status'), /@state=/);
  assert.deepEqual(result.suggested.example.rank.players, [{ title: '', playerName: '', avatarUrl: 'https://example.com/image.png' }]);
  assert.match(result.markdown, /建议接口字段对照表/);
  const lookup = new Map();
  function visit(layer, parentType) {
    const data = new Map();
    lookup.set(layer.id, { ...layer, parentType, getPluginData: key => data.get(key), setPluginData: (key, value) => data.set(key, value) });
    for (const child of layer.children) visit(child, layer.type);
  }
  visit(source.document);
  validatePlan(result.plan);
  const matched = matchEntries(result.plan, id => lookup.get(id));
  assert.deepEqual(matched.rejected, []);
  for (const { node: layer } of matched.ok) assert.notEqual(layer.parentType, 'COMPONENT_SET');
  assert.equal(applyMatched(matched.ok, result.plan).length, result.plan.entries.length);
  assert.equal(undoMatched([...lookup.values()], result.plan.runId), result.plan.entries.length);
  assert.deepEqual(matchEntries(result.plan, id => lookup.get(id)).rejected, []);
});

test('API 字段与枚举保留原样，槽位按数组顺序，无模板', () => {
  const source = snapshot([list(), instance('status', 'status-set0')], [set('status-set', 'Stage', ['ready', 'finished'])]);
  const apiSample = {
    ShowRank: true, Payload: { 'player.rows': [{ 'Display@Name': 'A', title: 'A' }, { title: 'B' }] }, Status: 3,
  };
  const options = { apiSample, answers: {
    second: dynamic('ShowRank'),
    players: { choice: 'slots', path: 'Payload["player.rows"]' },
    player: dynamic('Payload["player.rows"][0]["Display@Name"]'),
    status: { ...dynamic('Status'), property: 'Stage', values: { 3: 'ready' } },
  } };
  const result = buildDynamicRenamePlan(source, options);
  assert.equal(result.preflight.ok, true, JSON.stringify(result.preflight));
  const apiRows = result.apiPaths.find(row => row.path === 'Payload["player.rows"]');
  assert.deepEqual(apiRows.items.find(row => row.path === 'title').values, ['A', 'B']);
  assert.deepEqual(result.apiPaths.find(row => row.path === 'Payload["player.rows"][1].title').values, ['B']);
  assert.equal(result.suggested, null);
  assert(!result.plan.entries.some(row => row.to.includes('@template')));
  assert.equal(result.config.bindings['node:players'].slotMapping.kind, 'array-order');
  assert.deepEqual(result.config.bindings['node:status'].state, { property: 'Stage', values: { 3: 'ready' } });
  const bad = buildDynamicRenamePlan(source, { ...options, answers: { ...options.answers, second: dynamic('showRank') } });
  assert.equal(bad.plan, null);
  assert(bad.preflight.diagnostics.some(row => row.code === 'DATA_SAMPLE_PATH'));
  const invalid = buildDynamicRenamePlan(source, { ...options, answers: { second: dynamic('rows[*]') } });
  assert.equal(invalid.preflight.ok, false);
  const missingIndex = buildDynamicRenamePlan(source, { ...options, answers: {
    players: { choice: 'list', path: 'Payload["player.rows"]' },
    player: dynamic('Payload["player.rows"][9]["Display@Name"]'),
  } });
  assert.equal(missingIndex.plan, null);
  assert(missingIndex.preflight.diagnostics.some(row => /所选数组字段/.test(row.message)));
});

test('组件共用字段写入真实母版，结构回退和实例改名传播', () => {
  const source = snapshot([
    instance('1:2', 'master', [text('I1:2;5:6', 'Title', '甲')]),
    instance('3:4', 'master', [text('fallback', 'Title', '乙')]),
  ], [component('master', 'grp/card', [text('5:6', 'Title', '母版')])]);
  const options = { extraFields: ['I1:2;5:6', 'fallback'], answers: {
    'I1:2;5:6': dynamic('title'), fallback: dynamic('title'),
  } };
  const same = buildDynamicRenamePlan(source, options);
  assert.equal(same.preflight.ok, true, JSON.stringify(same.preflight));
  assert.deepEqual(same.plan.entries, [{ nodeId: '5:6', from: 'Title', to: 'Title@field=title', source: 'dynamic-wizard:master' }]);
  const different = buildDynamicRenamePlan(source, { ...options,
    apiSample: { groupA: { title: 'A' }, groupB: { title: 'B' } },
    answers: { 'I1:2;5:6': dynamic('groupA.title'), fallback: dynamic('groupB.title') },
  });
  assert.equal(different.preflight.ok, true, JSON.stringify(different.preflight));
  assert.deepEqual(different.plan.entries.map(row => [row.nodeId, row.to]), [
    ['1:2', 'grp/card@data=object:groupA'], ['3:4', 'grp/card@data=object:groupB'], ['5:6', 'Title@field=title'],
  ]);
  const bare = buildDynamicRenamePlan(source, { ...options, apiSample: [{ title: 'A' }, { title: 'B' }],
    answers: { 'I1:2;5:6': dynamic('$[0].title'), fallback: dynamic('$[1].title') },
  });
  assert.deepEqual(bare.plan?.entries, []);
  assert.deepEqual(bare.manualActions[0].nodes.map(row => row.path), ['$[0].title', '$[1].title']);
});

test('Auto Layout 和空原名明确提示，编译错误禁止插件计划', () => {
  const missing = buildDynamicRenamePlan(fixture('NONE'), { answers: { players: 'list' } });
  assert.equal(missing.plan, null);
  assert.equal(missing.warnings[0].code, 'AUTO_LAYOUT');
  assert(missing.preflight.diagnostics.some(row => row.code === 'LIST_LAYOUT'));
  const empty = buildDynamicRenamePlan(fixture(), { answers: { empty: dynamic() } });
  assert.equal(empty.manualActions[0].code, 'EMPTY_ORIGINAL_NAME');
  assert.match(empty.renames[0].to, /@field=/);
  assert.deepEqual(empty.plan.entries, []);
});

test('CLI 写出确定性双产物，失败目录没有插件计划', t => {
  const cwd = mkdtempSync(join(process.cwd(), '.dynamic-wizard-test-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const cli = fileURLToPath(new URL('../bin/dynamic-wizard.mjs', import.meta.url));
  writeFileSync(join(cwd, 'snapshot.json'), JSON.stringify(fixture()));
  writeFileSync(join(cwd, 'answers.json'), JSON.stringify({ players: 'list', player: dynamic('name') }));
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8' });
  const scan = run('scan', '--snapshot', 'snapshot.json');
  assert.equal(scan.status, 0, scan.stderr);
  assert(JSON.parse(scan.stdout).candidates.length > 0);
  const plan = run('plan', '--snapshot', 'snapshot.json', '--answers', 'answers.json', '--out', 'output');
  assert.equal(plan.status, 0, plan.stderr);
  validatePlan(JSON.parse(readFileSync(join(cwd, 'output', 'apply-plan.json'), 'utf8')));
  assert.match(readFileSync(join(cwd, 'output', 'renames.md'), 'utf8'), /建议接口字段对照表/);
  writeFileSync(join(cwd, 'snapshot.json'), JSON.stringify(fixture('NONE')));
  const blocked = run('plan', '--snapshot', 'snapshot.json', '--answers', 'answers.json', '--out', 'blocked');
  assert.equal(blocked.status, 1);
  assert.throws(() => readFileSync(join(cwd, 'blocked', 'apply-plan.json')), { code: 'ENOENT' });
});

test('母版传播遇到明确静态或未选的实例时保留原稿', () => {
  const source = snapshot([
    instance('1:1', 'master', [text('I1:1;5:6', 'Title', '1')]),
    instance('2:2', 'master', [text('I2:2;5:6', 'Title', '2')]),
  ], [component('master', 'grp/card', [text('5:6', 'Title', '1')])]);
  for (const other of [{}, { 'I2:2;5:6': 'static' }]) {
    const result = buildDynamicRenamePlan(source, { answers: { 'I1:1;5:6': dynamic('chosen'), ...other } });
    assert.equal(result.preflight.ok, true, JSON.stringify(result.preflight));
    assert.deepEqual(result.plan.entries, []);
    assert.equal(result.manualActions[0].code, 'MASTER_STATIC_CONFLICT');
    assert.deepEqual(result.manualActions[0].nodes.map(row => row.nodeId), ['I1:1;5:6', 'I2:2;5:6']);
  }
});

test('样本中同名根字段和对象内字段分别按所选路径编译', () => {
  const source = snapshot([node('group', 'grp/group@data=object:person', [text('title', 'Title', '1')])]);
  for (const [path, expected] of [['name', '$.name'], ['person.name', '$.person.name']]) {
    const result = buildDynamicRenamePlan(source, {
      apiSample: { name: 'selected', person: { name: 'wrong' } },
      answers: { title: dynamic(path) },
    });
    assert.equal(result.preflight.ok, true, JSON.stringify(result.preflight));
    assert.equal(result.plan.entries[0].to, 'Title@field=' + expected);
  }
});

test('按钮的 highlight/selected/current 交互态不误判为后台状态候选', () => {
  const navSet = node('nav-set', 'btn/顶部导航按钮', [
    component('nav-on', 'Property 1=highlight'),
    component('nav-off', 'Property 1=normal'),
  ], { type: 'COMPONENT_SET', componentPropertyDefinitions: { 'Property 1': { type: 'VARIANT', variantOptions: ['highlight', 'normal'] } } });
  const cardSet = node('card-set', 'item/角色选手卡片', [
    component('card-ok', 'Property 1=已有选手'),
    component('card-tbd', 'Property 1=待确定选手'),
  ], { type: 'COMPONENT_SET', componentPropertyDefinitions: { 'Property 1': { type: 'VARIANT', variantOptions: ['已有选手', '待确定选手'] } } });
  const source = snapshot([
    instance('nav-inst', 'nav-on', [], 'btn/顶部导航按钮@sec=2'),
    instance('card-inst', 'card-ok', [], 'item/角色选手卡片'),
  ], [navSet, cardSet]);
  const scanned = scanDynamicCandidates(source);
  const states = scanned.candidates.filter(row => row.kind === 'state').map(row => row.nodeId);
  assert.deepEqual(states, ['card-inst']);
});
