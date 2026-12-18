import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { compileOnePage } from '../../figma-naming/tool/src/onepage/compile.mjs';
import { buildInventory } from '../../figma-naming/tool/src/inventory.mjs';
import { deriveObligations, obligationCards, checkObligationAnswer, flattenedRef, languageLinkKey } from '../src/obligations.mjs';
import { applyAnswers } from '../src/apply-answers.mjs';
import { buildPage } from '../src/c-page-render.mjs';
import { menuPlan, readMenuHits } from '../src/c-check/browser-audit.mjs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { skipWithoutPlaywright } from './helpers/env.mjs';

// issue #247 / consumer-assumptions A9-4：
// dropmenu 普通值选项（menu-select）：点击后回 off，同菜单有 dyn/ 时把可见文案换成
// B2 卡填写的显示值，没有 dyn/ 只收起菜单。语言自称行继续 lang-option。

const scope = { scopeVersion: 'a'.repeat(64), fileVersion: '1', languages: ['cn'], baseLanguage: 'cn' };
const box = (x = 0, y = 0, w = 200, h = 40) => ({ x, y, width: w, height: h });
const frame = (id, name, children = [], extra = {}) => ({
  id, name, type: 'FRAME', absoluteBoundingBox: extra.absoluteBoundingBox ?? box(), children, ...extra,
});
const text = (id, name, characters, extra = {}) => ({
  id, name, type: 'TEXT', characters,
  absoluteBoundingBox: extra.absoluteBoundingBox ?? box(0, 0, 100, 20),
  style: { fontFamily: 'Fixture', fontWeight: 400 }, ...extra,
});

function regionRows(prefix, { includeLang = false } = {}) {
  const labels = includeLang
    ? ['简体中文', '台灣+886', '香港+852', '澳門+853']
    : ['台灣+886', '香港+852', '澳門+853'];
  const keys = includeLang ? ['cn', 'tw', 'hk', 'mo'] : ['tw', 'hk', 'mo'];
  return labels.map((label, index) => {
    const id = prefix + 'row-' + keys[index];
    return {
      ...frame(id, 'btn/号码地区选择', [text(id + '-t', '文字', label, { absoluteBoundingBox: box(10, 5, 100, 20) })]),
      absoluteBoundingBox: box(10, 10 + index * 50, 140, 40),
    };
  });
}

function regionDesign({ withDyn = true, twoMenus = false, includeLang = false, componentRows = false } = {}) {
  const dyn = frame('region-off-dyn', 'dyn/当前区号', [text('region-off-text', '文字', '+886', { absoluteBoundingBox: box(0, 0, 80, 20) })],
    { absoluteBoundingBox: box(10, 5, 100, 24) });
  const offChildren = withDyn ? [dyn] : [text('region-off-label', '文字', '地区', { absoluteBoundingBox: box(10, 5, 100, 20) })];
  const rowProps = (rows) => rows.map((row) => componentRows ? { ...row, componentId: 'row-master' } : row);
  const set = frame('region-set', 'dropmenu/切换地区', [
    { id: 'region-off', name: 'Property 1=off', type: 'COMPONENT', absoluteBoundingBox: box(0, 0, 160, 40), children: offChildren, componentProperties: { 'Property 1': 'off' } },
    { id: 'region-on', name: 'Property 1=on', type: 'COMPONENT', absoluteBoundingBox: box(0, 0, 160, 220),
      children: [frame('region-list', 'list/地区', rowProps(regionRows('', { includeLang })), { absoluteBoundingBox: box(0, 0, 160, 220) })],
      componentProperties: { 'Property 1': 'on' } },
  ], { type: 'COMPONENT_SET', componentPropertyDefinitions: { 'Property 1': { type: 'VARIANT', defaultValue: 'off', variantOptions: ['off', 'on'] } } });
  const mkInst = (id, x, y) => ({
    id, name: 'dropmenu/切换地区', type: 'INSTANCE', componentId: 'region-on',
    absoluteBoundingBox: box(x, y, 160, 220),
    children: [frame('I' + id + ';region-list', 'list/地区', rowProps(regionRows('I' + id + ';', { includeLang })),
      { absoluteBoundingBox: box(0, 0, 160, 220) })],
  });
  const instances = twoMenus ? [mkInst('dm1', 100, 100), mkInst('dm2', 400, 100)] : [mkInst('dm1', 100, 100)];
  const page = frame('page', 'cn_pc', [
    frame('sec1', 'sec/1-首屏', [
      frame('modal1', 'modal/预约', instances, { absoluteBoundingBox: box(50, 50, 700, 500) }),
      frame('open', 'btn/预约@go=modal/预约', [], { absoluteBoundingBox: box(20, 600, 120, 40) }),
    ], { absoluteBoundingBox: box(0, 0, 1440, 900) }),
  ], { absoluteBoundingBox: box(0, 0, 1440, 900) });
  const shelfChildren = [page, set];
  if (componentRows) {
    shelfChildren.push({ id: 'row-master', name: 'btn/行', type: 'COMPONENT', absoluteBoundingBox: box(0, 0, 140, 40), children: [text('row-master-t', '文字', '通用')] });
  }
  const document = { id: 'doc', name: 'Canvas', type: 'CANVAS', children: [frame('shelf', '货架', shelfChildren)] };
  return { document, set };
}

const compile = (design, config = {}) => compileOnePage(design.document, { requestedNodeId: 'page', config });
const derive = (inventory, config = {}) => deriveObligations({ scope, inventories: { pc: inventory }, config });
const rowIdOf = (card) => card.locations[0].nodeId;
const menuSelectOption = (card) => card.options.find((option) => option.id === 'menu-select');

function answerMenuSelects(cards, valuesByRow) {
  return cards.map((card) => {
    const option = menuSelectOption(card);
    const owner = card.evidence.owner.id;
    const row = rowIdOf(card);
    const value = typeof valuesByRow === 'function' ? valuesByRow(owner, row) : valuesByRow[row];
    return {
      id: card.id, fingerprint: card.fingerprint,
      value: { ...option.value, ...(option.extra.includes('value') ? { value } : {}) },
    };
  });
}

test('#247 编译：普通值行打 menu-select、语言自称行仍 lang-option，dyn 目标随菜单记录', () => {
  const design = regionDesign({ includeLang: true });
  const inventory = compile(design);
  assert.equal(inventory.ok, true, JSON.stringify(inventory.issues));
  const rows = Object.fromEntries(inventory.nodes.filter((node) => node.id.includes('row-')).map((node) => [node.id, node]));
  for (const key of ['tw', 'hk', 'mo']) {
    const row = rows['Idm1;row-' + key];
    assert.equal(row.implicitClick.kind, 'menu-select');
    assert.deepEqual(row.implicitClick.dropmenu, { id: 'dm1', scope: 'page' });
    assert.ok(row.implicitClick.dyn.some((item) => item.id === 'region-off-dyn'), JSON.stringify(row.implicitClick.dyn));
    assert.equal(row.action ?? null, null, '普通值行不生成 open-link 动作');
  }
  const lang = rows['Idm1;row-cn'];
  assert.equal(lang.implicitClick.kind, 'lang-option');
  assert.equal(lang.implicitClick.locale, 'zh-CN');
  assert.equal(inventory.devTodo.some((todo) => String(todo.node?.id).includes('row-tw')), false, '普通行不得生成链接待办');

  const noDyn = compile(regionDesign({ withDyn: false }));
  assert.equal(noDyn.ok, true, JSON.stringify(noDyn.issues));
  const plain = noDyn.nodes.find((node) => node.id === 'Idm1;row-tw');
  assert.equal(plain.implicitClick.kind, 'menu-select');
  assert.deepEqual(plain.implicitClick.dyn, []);
});

test('#247 反例：On/OFF 等错值变体不升 dropmenu 开合，也不被当作菜单选项', () => {
  const inventoryNode = (id, type, name, children = [], extra = {}) => ({
    id, type, name, children, absoluteBoundingBox: box(), ...extra,
  });
  const badSet = {
    ...inventoryNode('bad-set', 'COMPONENT_SET', 'dropmenu/错值', [
      inventoryNode('bad-on', 'COMPONENT', 'Property 1=On', [], { componentProperties: { 'Property 1': 'On' } }),
      inventoryNode('bad-off', 'COMPONENT', 'Property 1=OFF', [], { componentProperties: { 'Property 1': 'OFF' } }),
    ], { componentPropertyDefinitions: { 'Property 1': { type: 'VARIANT', defaultValue: 'On', variantOptions: ['On', 'OFF'] } } }),
  };
  const page = inventoryNode('page', 'FRAME', 'cn_pc', [
    inventoryNode('sec', 'FRAME', 'sec/1-首页', [inventoryNode('bad-inst', 'INSTANCE', 'dropmenu/错值', [], { componentId: 'bad-on' })]),
  ]);
  const shelf = inventoryNode('shelf', 'FRAME', '货架', [page, badSet]);
  const inv = buildInventory(shelf, { requestedNodeId: 'page' });
  const set = inv.attachments.componentSets.find((item) => item.id === 'bad-set');
  assert.ok(set);
  for (const variant of set.variants) {
    assert.notEqual(variant.role, 'dropmenu');
    assert.notEqual(variant.status, 'determined');
  }
  const inst = inv.nodes.find((item) => item.id === 'bad-inst');
  assert.equal(inst?.implicitClick, undefined, '错值变体实例不得被当成普通值菜单行');
});

test('#247 义务与 B2 卡：有 dyn 时只接受人工填写显示值，答案回放为 menu-select', () => {
  const design = regionDesign();
  let inventory = compile(design);
  let obligations = derive(inventory);
  const cards = obligationCards(obligations);
  assert.equal(cards.length, 3, '三行普通值选项各一张卡');
  for (const card of cards) {
    assert.equal(card.object, 'variant-action');
    const option = menuSelectOption(card);
    assert.ok(option, '卡面带 menu-select 选项：' + JSON.stringify(card.options));
    assert.deepEqual(option.extra, ['value'], '有 dyn 时必须填显示值');
    assert.equal(card.evidence.menuSelect.hasDyn, true);
    assert.equal(checkObligationAnswer(card, { action: 'menu-select' }, []), false, '缺显示值必须拒绝');
    assert.equal(checkObligationAnswer(card, { action: 'menu-select', value: '   ' }, []), false, '空白显示值必须拒绝');
    assert.equal(checkObligationAnswer(card, { action: 'menu-select', value: '+886' }, []), true);
  }
  const values = { 'row-tw': '+886', 'row-hk': '+852', 'row-mo': '+853' };
  const applied = applyAnswers({ config: {}, questions: cards, answers: answerMenuSelects(cards, values), inventories: { pc: inventory } });
  assert.deepEqual(Object.keys(applied.bindings).sort(), ['node:Idm1;row-hk', 'node:Idm1;row-mo', 'node:Idm1;row-tw']);
  for (const [key, value] of Object.entries(applied.bindings)) {
    assert.equal(value.action.type, 'menu-select', key);
    assert.ok(value.action.value, key);
  }
  inventory = compile(design, applied);
  assert.equal(inventory.ok, true, JSON.stringify(inventory.issues));
  obligations = derive(inventory, applied);
  const rows = obligations.obligations.filter((row) => row.kind === 'variant-action');
  assert.equal(rows.length, 3);
  for (const row of rows) {
    assert.equal(row.status, 'determined');
    assert.equal(row.contract.action.type, 'menu-select');
    assert.equal(row.contract.action.value, values[row.subject.id]);
    assert.ok(row.contract.action.targets.some((target) => target.id === 'region-off-dyn'));
  }
  assert.equal(obligationCards(obligations).length, 0, '答完后不再出卡');
  assert.equal(obligations.obligations.some((row) => row.kind === 'external-link' || row.kind === 'language-action'), false,
    '普通值行不产生外链/语言义务');
  assert.equal((inventory.devTodo || []).some((todo) => String(todo.node?.id).includes('row-')), false, '不生成链接待办');
});

test('#247 无 dyn 分支：卡面不给显示值填写项；答案只收起菜单，不产生替换目标', () => {
  const design = regionDesign({ withDyn: false });
  let inventory = compile(design);
  const cards = obligationCards(derive(inventory));
  assert.equal(cards.length, 3);
  for (const card of cards) {
    const option = menuSelectOption(card);
    assert.ok(option);
    assert.deepEqual(option.extra, [], '无 dyn 时不给显示值填写项');
    assert.equal(card.evidence.menuSelect.hasDyn, false);
    assert.equal(checkObligationAnswer(card, { action: 'menu-select' }, []), true);
  }
  const applied = applyAnswers({ config: {}, questions: cards, answers: answerMenuSelects(cards, {}), inventories: { pc: inventory } });
  for (const value of Object.values(applied.bindings)) {
    assert.deepEqual(value.action, { type: 'menu-select' });
  }
  inventory = compile(design, applied);
  assert.equal(inventory.ok, true, JSON.stringify(inventory.issues));
  const obligations = derive(inventory, applied);
  for (const row of obligations.obligations.filter((item) => item.kind === 'variant-action')) {
    assert.equal(row.status, 'determined');
    assert.equal(row.contract.action.type, 'menu-select');
    assert.equal(row.contract.action.value, null);
    assert.deepEqual(row.contract.action.targets, []);
  }
  const page = buildPage({ baseLanguage: 'cn', ends: ['pc'], inventories: { pc: inventory },
    manifest: { assets: [], fonts: [{ sha256: 'a'.repeat(64), faces: ['Fixture/400'], path: 'css/font/' + 'a'.repeat(64) + '.woff2' }] },
    pairing: {}, obligations });
  const config = JSON.parse(JSON.parse(page.files['js/config.js'].match(/JSON\.parse\((.*)\)/)[1]));
  const menuActions = Object.values(config.actions).filter((action) => action.type === 'menu-select');
  assert.equal(menuActions.length, 3);
  for (const action of menuActions) {
    assert.equal(action.value, null, '无 dyn 不生成显示值替换');
    assert.deepEqual(action.targets, [], '无 dyn 不生成替换目标');
  }
});

test('#247 共享组件两处实例：逐实例节点级绑定与动作互不串改，语言行保留同一散列键', () => {
  const design = regionDesign({ twoMenus: true, includeLang: true });
  let inventory = compile(design);
  const languages = derive(inventory).obligations.filter((row) => row.kind === 'language-action');
  assert.equal(languages.length, 2);
  assert.equal(new Set(languages.map((row) => row.contract.key)).size, 1, '两处语言行归并同一把 language-<sha> 键');
  const sharedKey = languageLinkKey(flattenedRef('dm1', 'row-cn'));
  assert.equal(languages[0].contract.key, sharedKey);
  assert.ok(sharedKey.startsWith('language-'));

  const cards = obligationCards(derive(inventory));
  assert.equal(cards.length, 6, '两个菜单各三行普通值选项（语言行不出卡）');
  const values = (owner, row) => owner === 'dm1'
    ? ({ tw: '+886', hk: '+852', mo: '+853' }[row.slice(-2)])
    : ({ tw: '+8860', hk: '+8520', mo: '+8530' }[row.slice(-2)]);
  const applied = applyAnswers({ config: {}, questions: cards, answers: answerMenuSelects(cards, values), inventories: { pc: inventory } });
  assert.deepEqual(Object.keys(applied.bindings).sort(), [
    'node:Idm1;row-hk', 'node:Idm1;row-mo', 'node:Idm1;row-tw',
    'node:Idm2;row-hk', 'node:Idm2;row-mo', 'node:Idm2;row-tw',
  ], '共享组件按展平实例行各写节点级绑定，不写 component: 绑定');
  for (const owner of ['dm1', 'dm2']) {
    const expected = owner === 'dm1' ? { tw: '+886', hk: '+852', mo: '+853' } : { tw: '+8860', hk: '+8520', mo: '+8530' };
    for (const key of ['tw', 'hk', 'mo']) assert.equal(applied.bindings['node:I' + owner + ';row-' + key].action.value, expected[key]);
  }
  inventory = compile(design, applied);
  assert.equal(inventory.ok, true, JSON.stringify(inventory.issues));
  const obligations = derive(inventory, applied);
  assert.equal(obligationCards(obligations).length, 0);
  const settled = obligations.obligations.filter((row) => row.kind === 'variant-action' && row.status === 'determined'
    && row.contract?.action?.type === 'menu-select');
  assert.equal(settled.length, 6);
  const byOwner = (owner) => settled.filter((row) => row.evidence.owner.id === owner);
  assert.deepEqual(byOwner('dm1').map((row) => row.contract.action.value).sort(), ['+852', '+853', '+886']);
  assert.deepEqual(byOwner('dm2').map((row) => row.contract.action.value).sort(), ['+8520', '+8530', '+8860']);
  const page = buildPage({ baseLanguage: 'cn', ends: ['pc'], inventories: { pc: inventory },
    manifest: { assets: [], fonts: [{ sha256: 'a'.repeat(64), faces: ['Fixture/400'], path: 'css/font/' + 'a'.repeat(64) + '.woff2' }] },
    pairing: {}, obligations });
  const config = JSON.parse(JSON.parse(page.files['js/config.js'].match(/JSON\.parse\((.*)\)/)[1]));
  const actions = Object.values(config.actions);
  const menuActions = actions.filter((action) => action.type === 'menu-select');
  assert.equal(menuActions.length, 6);
  for (const action of menuActions) {
    assert.equal(action.targets.length, 1);
    assert.ok(action.targets[0].includes('dropmenu-'), '替换目标落在各自菜单实例的 dyn 上');
  }
  const langActions = actions.filter((action) => action.type === 'open-link');
  assert.equal(langActions.length, 2);
  for (const action of langActions) {
    assert.equal(action.key, sharedKey);
    assert.equal(config.links[action.key], null);
  }
});

test('#247 反例：组件级 open-link 被拦在菜单行之外，不生成链接待办', () => {
  const design = regionDesign({ componentRows: true });
  const inventory = compile(design, {
    bindings: { 'component:row-master': { action: { type: 'open-link', key: 'bad', url: null } } },
    links: { bad: { url: null } },
  });
  assert.equal(inventory.ok, true, JSON.stringify(inventory.issues));
  for (const node of inventory.nodes.filter((item) => item.id.startsWith('Idm1;row-') && item.role === 'btn')) {
    assert.equal(node.implicitClick.kind, 'menu-select');
    assert.equal(node.action ?? null, null, '组件级 open-link 不得落到菜单行：' + node.id);
  }
  assert.equal((inventory.devTodo || []).length, 0, '不得为菜单行留下链接待办');
  const definition = [...(inventory.attachments?.componentSets ?? []).flatMap((set) => set.nodes ?? [])]
    .find((node) => node.id === 'row-master');
  assert.equal(definition?.action ?? null, null, '共享行母版也不接组件级 open-link');
});

test('#247 D08 浏览器实测：三行区号选择替换 dyn、收起菜单、菜单外关闭、语言行关闭，反例失败', { skip: skipWithoutPlaywright(), timeout: 120000 }, async () => {
  const design = regionDesign({ includeLang: true });
  let inventory = compile(design);
  const cards = obligationCards(derive(inventory));
  const values = { 'row-tw': '+886', 'row-hk': '+852', 'row-mo': '+853' };
  const applied = applyAnswers({ config: {}, questions: cards, answers: answerMenuSelects(cards, values), inventories: { pc: inventory } });
  inventory = compile(design, applied);
  const obligations = derive(inventory, applied);
  const built = buildPage({ baseLanguage: 'cn', ends: ['pc'], inventories: { pc: inventory },
    manifest: { assets: [], fonts: [{ sha256: 'a'.repeat(64), faces: ['Fixture/400'], path: 'css/font/' + 'a'.repeat(64) + '.woff2' }] },
    pairing: {}, obligations });
  const config = JSON.parse(JSON.parse(built.files['js/config.js'].match(/JSON\.parse\((.*)\)/)[1]));
  const menuSelects = Object.entries(config.actions).filter(([, action]) => action.type === 'menu-select');
  const toggle = Object.entries(config.actions).find(([, action]) => action.type === 'toggle-menu');
  const opener = Object.entries(config.actions).find(([, action]) => action.type === 'open-modal');
  const language = Object.entries(config.actions).find(([, action]) => action.type === 'open-link');
  assert.equal(menuSelects.length, 3);
  assert.deepEqual(menuSelects.map(([, action]) => action.value).sort(), ['+852', '+853', '+886']);
  assert.ok(toggle && opener && language);
  assert.ok(language[1].key.startsWith('language-'));
  assert.equal(config.links[language[1].key], null);

  const { browser } = await launchChromium(undefined, { headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const origin = 'http://127.0.0.1:43997';
    await page.route(origin + '/**', async (route) => {
      const path = new URL(route.request().url()).pathname.slice(1) || 'cn.html';
      const body = built.files[path];
      if (body == null) return route.fulfill({ status: 200, body: '' });
      const ext = path.split('.').pop();
      const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', woff2: 'font/woff2' };
      return route.fulfill({ status: 200, contentType: types[ext] ?? 'application/octet-stream', body });
    });
    const load = async () => {
      await page.goto(origin + '/cn.html', { waitUntil: 'load' });
      await page.evaluate(() => { window.__opened = []; window.open = (...args) => { window.__opened.push(args); return null; }; });
    };
    const menuState = () => page.evaluate(({ toggleId, panelId }) => {
      const toggleNode = document.getElementById(toggleId);
      const panel = document.getElementById(panelId);
      return {
        expanded: toggleNode?.getAttribute('aria-expanded') === 'true',
        closed: toggleNode?.getAttribute('aria-expanded') === 'false' && panel?.inert === true,
        hidden: Boolean(panel?.hidden),
      };
    }, { toggleId: toggle[0], panelId: toggle[1].targets[0] });
    const ensureReady = async () => {
      const modalOpen = await page.evaluate((openId) => {
        const modal = document.getElementById(openId)?.closest('[data-screen]');
        return Boolean(document.querySelector('.overlay:not([data-menu]):not([hidden])'));
      }, opener[0]);
      if (!modalOpen) {
        await page.locator('#' + opener[0]).click();
        await page.waitForTimeout(120);
      }
      const state = await menuState();
      if (!state.expanded) {
        await page.locator('#' + toggle[0]).click();
        await page.waitForTimeout(140);
      }
      assert.equal((await menuState()).expanded, true, '菜单需处于展开态');
    };

    await load();
    // 三行普通值选项逐个真实点击：显示值替换、菜单收起、无外链提示/无跳转，重开保持，菜单外关闭
    for (const [id, action] of menuSelects) {
      await ensureReady();
      const statusBefore = await page.textContent('#site-status');
      await page.locator('#' + id).click();
      await page.waitForTimeout(220);
      const after = await page.evaluate(({ targets }) => ({
        status: document.getElementById('site-status')?.textContent ?? '',
        opened: window.__opened.length,
        text: targets.map((target) => document.getElementById(target)?.querySelector('.copy')?.textContent?.trim()
          ?? document.getElementById(target)?.textContent?.trim() ?? null),
      }), action);
      assert.equal((await menuState()).closed, true, '点击后菜单回 off：' + action.value);
      assert.ok(after.text.length > 0 && after.text.every((value) => value === action.value),
        'dyn 显示值替换为 ' + action.value + '：' + JSON.stringify(after.text));
      assert.equal(after.opened, 0, '不打开外链');
      assert.equal(after.status, statusBefore, '不出现外链/错误提示：' + after.status);
      await page.locator('#' + toggle[0]).click();
      await page.waitForTimeout(140);
      const persisted = await page.evaluate((targets) => targets.map((target) => document.getElementById(target)?.querySelector('.copy')?.textContent?.trim()
        ?? document.getElementById(target)?.textContent?.trim() ?? null), action.targets);
      assert.ok(persisted.every((value) => value === action.value), '重开后保持当前值');
      await page.mouse.click(5, 5);
      await page.waitForTimeout(200);
      assert.equal((await menuState()).closed, true, '点菜单外关闭菜单');
    }
    // 语言行：仍按语言散列键路由并收起菜单（url:null 只提示待公布，不是外链未配置）
    await ensureReady();
    await page.locator('#' + language[0]).click();
    await page.waitForTimeout(220);
    assert.equal((await menuState()).closed, true, '语言行选中后也收起菜单');
    const langResult = await page.evaluate(() => ({ opened: window.__opened.length, status: document.getElementById('site-status')?.textContent ?? '' }));
    assert.equal(langResult.opened, 0);
    assert.equal(langResult.status.includes('未配置'), false, '语言行不报链接未配置：' + langResult.status);

    // C3 menuPlan + readMenuHits（真实 DOM 命中/菜单项/菜单外关闭/D08 证据）
    await load();
    const meta = { nodes: built.trace.nodes, tabBindings: [], obligations };
    const plan = menuPlan(meta, 'pc', config.actions);
    assert.ok(plan.length >= 1);
    const fact = await page.evaluate(readMenuHits, plan);
    assert.deepEqual(fact.problems, [], JSON.stringify(fact.problems));
    assert.equal(fact.checkedMenus, fact.expectedMenus);
    assert.equal(fact.menuSelects.length, 3);
    assert.ok(fact.menuSelects.every((row) => row.ok && row.closed && row.noLink && row.textOk && row.reopened && row.persistOk && row.outsideClosed),
      JSON.stringify(fact.menuSelects));
    if (process.env.D08_EVIDENCE_PATH) {
      writeFileSync(process.env.D08_EVIDENCE_PATH, JSON.stringify({
        check: 'D08 menu-select', viewport: '1280x800', fact,
        clickEvidence: menuSelects.map(([, action]) => ({ value: action.value, targets: action.targets })),
      }, null, 2) + '\n');
    }

    // 反例：把普通值行偷换成语言 open-link 动作，readMenuHits 必须报错不通过
    const hijackedId = menuSelects[0][0];
    await page.evaluate(({ id, languageId }) => {
      document.getElementById(id).dataset.originalAction = languageId;
    }, { id: hijackedId, languageId: language[0] });
    const badAction = await page.evaluate(readMenuHits, plan);
    assert.ok(badAction.problems.some((problem) => problem.includes(hijackedId) && problem.includes('expected:menu-select')),
      '偷换动作必须被拒：' + JSON.stringify(badAction.problems));
    await load();
    const wrongValuePlan = structuredClone(plan);
    for (const menu of wrongValuePlan) {
      for (const spec of menu.items ?? []) {
        if (spec.action?.type === 'menu-select') {
          spec.action = { ...spec.action, key: '+999', value: '+999' };
          break;
        }
      }
    }
    const badValue = await page.evaluate(readMenuHits, wrongValuePlan);
    assert.ok(badValue.problems.some((problem) => problem.includes('menu-action:') || problem.includes('menu-select:')),
      '显示值不符必须被拒：' + JSON.stringify(badValue.problems));
  } finally {
    await browser.close();
  }
});
