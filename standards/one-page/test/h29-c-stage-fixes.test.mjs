import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { deriveObligations } from '../src/obligations.mjs';
import { resolveTabBindings } from '../src/c-page-render.mjs';
import { proveStateHosts } from '../src/state-hosts.mjs';
import { c1AssetPlan, endFile, PACK_FILES } from '../src/handoff-check.mjs';
import { runCGenerate } from '../src/c-page-generate.mjs';
import { buildPage } from '../src/c-page-render.mjs';
import { auditStatic } from '../src/c-check/static-audit.mjs';
import { ASSET_MEDIA_TYPES, contentChecks, interactionChecks, stateAuditRounds } from '../src/c-check/browser-audit.mjs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { skipWithoutPlaywright } from './helpers/env.mjs';
import { auditSource } from '../src/c-check/source-audit.mjs';
import { notRunOf } from '../src/c-check/index.mjs';
import { summarizeChecks } from '../src/c-check/evidence.mjs';

const scope = { scopeVersion: 'a'.repeat(64), fileVersion: '123', languages: ['cn'] };
const ref = (id, sc = 'page') => ({ id, scope: sc });

// ── ① H29：义务合同里的面板 scope 必须是 component-set，且与做页侧 pagination.panels 同口径 ──
function h29Fixture() {
  const PANEL_SET = 'pset', TAB_SET = 'tset';
  const pScope = 'component-set:' + PANEL_SET, tScope = 'component-set:' + TAB_SET;
  const values = ['国服', '国际服'];
  const tVariants = values.map((value, vi) => ({
    id: 'tv' + vi, name: 'prop=' + value,
    nodes: values.map((name) => ({ id: 'leaf' + vi + '-' + name, scope: tScope, parentId: 'tv' + vi, ancestorIds: [TAB_SET, 'tv' + vi],
      role: 'btn', name: 'btn/' + name, label: name, type: 'FRAME', status: 'determined' })),
  }));
  const panels = values.map((value, pi) => {
    const tabInstanceId = 'tabinst' + pi;
    const flatBtns = values.map((name, bi) => ({
      id: 'I' + tabInstanceId + ';' + tVariants[pi].nodes[bi].id, scope: pScope, parentId: tabInstanceId,
      ancestorIds: [PANEL_SET, 'pv' + pi, tabInstanceId], role: 'btn', name: 'btn/' + name, label: name, type: 'FRAME', status: 'determined',
    }));
    const nodes = [
      { id: 'pv' + pi, scope: pScope, type: 'COMPONENT', name: 'Property 1=' + value, parentId: PANEL_SET, ancestorIds: [PANEL_SET], status: 'unknown' },
      { id: tabInstanceId, scope: pScope, parentId: 'pv' + pi, ancestorIds: [PANEL_SET, 'pv' + pi], role: 'tab', name: 'tab/切换按钮',
        type: 'INSTANCE', status: 'determined', componentProperties: { prop: { value, type: 'VARIANT', boundVariables: {} } } },
      ...flatBtns,
    ];
    return { id: 'pv' + pi, name: 'Property 1=' + value, nodes };
  });
  const host = { id: 'host', scope: 'page', role: 'switch', name: 'switch/模块切换', status: 'determined', type: 'INSTANCE',
    parentId: 'sec1', ancestorIds: ['sec1'],
    pagination: { kind: 'panels', panels: panels.map((p) => ({ id: p.id, scope: pScope })) } };
  const section = { id: 'sec1', scope: 'page', role: 'sec', name: 'sec/1-首页', label: '1', status: 'determined', type: 'FRAME' };
  const flattenedTab = { id: 'Ihost;tabinst0', scope: 'page', role: 'tab', name: 'tab/切换按钮', status: 'determined',
    type: 'INSTANCE', parentId: 'host', ancestorIds: ['sec1', 'host'] };
  const flatPageBtns = values.map((name, bi) => ({
    id: 'Ihost;tabinst0;' + tVariants[0].nodes[bi].id, scope: 'page', parentId: 'Ihost;tabinst0', ancestorIds: ['sec1', 'host', 'Ihost;tabinst0'],
    role: 'btn', name: 'btn/' + name, label: name, type: 'FRAME', status: 'determined',
    implicitClick: { kind: 'tab-item', tab: ref('Ihost;tabinst0'), switch: ref('host') },
  }));
  const inventory = {
    nodes: [section, host, flattenedTab, ...flatPageBtns],
    relations: [
      { kind: 'tab', from: ref('Ihost;tabinst0'), to: ref('host'), status: 'determined' },
      { kind: 'instance-uses-variant', from: ref('host'), to: { id: 'pv0', scope: pScope, componentSetId: PANEL_SET }, status: 'determined' },
      ...values.map((_, pi) => ({ kind: 'component-set-has-variant', status: 'determined',
        from: { id: PANEL_SET, scope: pScope }, to: { id: 'pv' + pi, scope: pScope } })),

      ...values.map((_, pi) => ({ kind: 'instance-uses-variant', from: { id: 'tabinst' + pi, scope: pScope },
        to: { id: 'tv' + pi, scope: tScope, componentSetId: TAB_SET }, status: 'determined' })),
    ],
    attachments: {
      componentSets: [
        { id: PANEL_SET, nodes: panels.flatMap((p) => p.nodes), variants: panels,
          componentPropertyDefinitions: { 'Property 1': { type: 'VARIANT', variantOptions: values } } },
        { id: TAB_SET, nodes: tVariants.flatMap((v) => v.nodes), variants: tVariants,
          componentPropertyDefinitions: { prop: { type: 'VARIANT', variantOptions: values } } },
      ],
    },
  };
  return { inventory, panels, pScope };
}

test('① H29：义务合同的面板带 component-set scope，且面板确实是该 switch 组件集的变体', () => {
  const { inventory, pScope } = h29Fixture();
  const result = deriveObligations({ scope, inventories: { pc: inventory }, config: {} });
  const rows = result.obligations.filter((row) => row.kind === 'variant-action' && row.contract?.action?.type === 'switch-tab');
  assert.ok(rows.length > 0, 'fixture 应产出 switch-tab 合同行');
  const set = inventory.attachments.componentSets[0];
  const variantIds = new Set(set.variants.map((variant) => variant.id));
  for (const row of rows) {
    const panel = row.contract.action.panel;
    assert.equal(panel.scope, pScope, '面板 scope 是 component-set:<setId>，不是 page');
    assert.ok(variantIds.has(panel.id), '合同面板是该组件集的真实变体');
  }
  const bindings = resolveTabBindings({ pc: inventory }, [], 'cn', result);
  assert.ok(bindings.length > 0, '义务要进入做页绑定');
  for (const row of rows) {
    const panel = row.contract.action.panel;
    const bound = bindings.find((item) => item.panel.id === panel.id && item.panel.scope === panel.scope);
    assert.ok(bound, '最终绑定用合同里的面板');
    assert.equal(bound.panel.scope, pScope);
  }
  const broken = structuredClone(result);
  broken.obligations.find((row) => row.kind === 'variant-action').contract.action.panel.id = 'outside';
  assert.throws(() => resolveTabBindings({ pc: inventory }, [], 'cn', broken), /H29/);
});

test('A4 免卡页签的推出绑定计入 bound-tab-scope，多或少都报出', () => {
  const { inventory } = h29Fixture();
  const obligations = deriveObligations({ scope, inventories: { pc: inventory }, config: {} });
  const bindings = resolveTabBindings({ pc: inventory }, [], 'cn', obligations);
  const traced = bindings.map((row) => ({ end: row.end, tab: row.tab, switch: row.switch, panel: row.panel, selection: row.selection }));
  const handoff = { ends: ['pc'], manifest: { scope: { baseLanguage: 'cn' } }, payloads: new Map([
    [endFile('pc'), JSON.stringify({ inventory })],
    [PACK_FILES.dataContract, '{}'],
    [PACK_FILES.obligations, JSON.stringify(obligations)],
  ]) };
  const meta = { baseLanguage: 'cn', nodes: [], tabBindings: traced };
  const status = () => auditSource(handoff, meta, { assets: [] }).find((item) => item.target === 'bound-tab-scope').status;
  assert.equal(status(), 'pass');
  meta.tabBindings = traced.slice(1);
  assert.equal(status(), 'fail');
  meta.tabBindings = [...traced, { ...traced[0], panel: { ...traced[0].panel, id: 'extra' } }];
  assert.equal(status(), 'fail');
});

// ── ② array-order 槽位：按序号定位槽位；错误透出具体原因 ──
function arrayOrderContractFixture() {
  const tScope = 'component-set:cset1';
  const fields = [
    { bindingKind: 'slots', path: 'qualifiers.cn.groups', mapping: { kind: 'array-order' },
      slots: null, slotsByEnd: { pc: [ref('group0'), ref('group1')] }, locations: [{ end: 'pc', nodeId: 'list-root', scope: 'page' }] },
    { bindingKind: 'list', path: 'qualifiers.cn.groups.slot:0.players', template: null,
      templateByEnd: { pc: ref('tmpl0', tScope) }, locations: [{ end: 'pc', nodeId: 'players0', scope: 'page' }] },
    { bindingKind: 'state', path: 'qualifiers.cn.groups.slot:0.players.*.rankTier',
      mapping: { property: 'Property 1', values: { 1: 'no.1' } },
      locations: [{ end: 'pc', nodeId: 'player0', scope: 'page', section: 2 }] },
  ];
  const inventory = {
    nodes: [
      { id: 'player0', scope: 'page', parentId: 'players0', role: 'item', status: 'determined', params: { state: 'rankTier' } },
      { id: 'players0', scope: 'page', parentId: 'group0', role: 'list', status: 'determined' },
    ],
    relations: [
      { kind: 'instance-uses-variant', from: ref('player0'), to: { id: 'v1', scope: tScope, componentSetId: 'cset1' }, status: 'determined' },
      { kind: 'instance-uses-variant', from: { id: 'tmpl0', scope: tScope }, to: { id: 'v1', scope: tScope, componentSetId: 'cset1' }, status: 'determined' },
    ],
    attachments: { componentSets: [{ id: 'cset1', variants: [{ id: 'v1', name: 'Property 1=no.1', nodes: [] }],
      nodes: [{ id: 'tmpl0', scope: tScope, parentId: 'cs-players', role: 'item', status: 'determined', params: { state: 'rankTier' } }] }] },
  };
  return { inventory, fields };
}

test('② array-order 槽位按序号定位，不再报「槽位没有唯一来源」', () => {
  const { inventory, fields } = arrayOrderContractFixture();
  const hosts = proveStateHosts({ inventories: { pc: inventory }, dataContract: { fields } });
  assert.ok(hosts.length > 0, '按序号槽位应能证明状态宿主');
  const host = hosts.find((item) => item.listPathTokens);
  assert.ok(host, 'list 派生宿主应带 listPathTokens');
  assert.deepEqual(host.listPathTokens, ['qualifiers', 'cn', 'groups', { slotOf: 'group0', index: 0 }, 'players'], 'array-order 槽位展开为 {slotOf, index}');
  assert.deepEqual(host.statePathTokens, ['qualifiers', 'cn', 'groups', { slotOf: 'group0', index: 0 }, 'players', { itemOf: 'cs-players' }, 'rankTier']);
});

test('② 键名槽位（非 array-order）仍按键名定位，互不串扰', () => {
  const { inventory, fields } = arrayOrderContractFixture();
  const keyed = structuredClone(fields);
  keyed[0].mapping = { kind: 'key', keys: ['group-a'], field: 'groupId' };
  keyed[1].path = 'qualifiers.cn.groups.slot:group-a.players';
  keyed[2].path = 'qualifiers.cn.groups.slot:group-a.players.*.rankTier';
  keyed[0].slotsByEnd = { pc: [ref('groupA')] };
  const hosts = proveStateHosts({ inventories: { pc: inventory }, dataContract: { fields: keyed } });
  const host = hosts.find((item) => item.listPathTokens);
  assert.deepEqual(host.listPathTokens, ['qualifiers', 'cn', 'groups', { slotOf: 'groupA', field: ['groupId'], key: 'group-a' }, 'players']);
});

test('② array-order 检查数据按序号注入，能看到第 2 名和 name-2', () => {
  const rounds = stateAuditRounds({
    dataContract: { fields: [
      { bindingKind: 'slots', path: 'qualifiers.cn.groups', mapping: { kind: 'array-order' } },
      { bindingKind: 'field', path: 'qualifiers.cn.groups.slot:0.players.*.name', target: 'text', valueTypes: ['string'] },
    ] },
    hosts: [{
      end: 'pc', listPath: 'qualifiers.cn.groups.slot:0.players', leafField: 'rankTier',
      hostRef: { id: 'host' }, mapping: { values: { 1: 'no.1', 2: 'no.2', 3: 'no.3' } },
      faces: [{ key: '1', fields: ['name'] }, { key: '2', fields: ['name'] }, { key: '3', fields: ['name'] }],
    }],
    manifest: { assets: [] },
  });
  const players = rounds[0].payload.qualifiers.cn.groups[0].players;
  assert.deepEqual(players.map((row) => row.rankTier), ['1', '2', '3']);
  assert.equal(players[1].name, 'name-2');
  assert.equal(rounds[0].expected[1].label, 'no.2');
  assert.equal(rounds[0].expected[1].fields[0].value, 'name-2');
});

test('② 数组越界时报错文案写清槽位路径与序号', () => {
  const { inventory, fields } = arrayOrderContractFixture();
  const broken = structuredClone(fields);
  broken[1].path = 'qualifiers.cn.groups.slot:9.players';
  assert.throws(
    () => proveStateHosts({ inventories: { pc: inventory }, dataContract: { fields: broken } }),
    /slot:9（kind array-order，第 9 槽不存在）/,
  );
});

test('②b 内部错误保留 code，没有 code 时给 internal；预期停止不带 code', () => {
  const crash = (code, message) => new Proxy({}, { get() { const error = new Error(message); if (code) error.code = code; throw error; } });
  const disk = runCGenerate(crash('EIO', 'disk'));
  assert.equal(disk.code, 'EIO');
  assert.match(disk.message, /disk/);
  assert.equal(disk.ok, false);
  assert.equal(runCGenerate(crash('', 'plain')).code, 'internal');
  const expected = runCGenerate({});
  assert.equal(expected.code, undefined);
  assert.equal(expected.message, 'B3 版本、范围、消费契约或完整性核验失败');
});

// ── ③ 组件集内 fontExportText 节点也要有自己的导出计划 ──
test('③ c1AssetPlan：展平实例目标命中时，组件集内同文字叶子节点同样登记导出', () => {
  const leaf = { id: '1462:4317', scope: 'component-set:cs1', role: 'copy', status: 'determined',
    text: { characters: 'ETHRIA' }, visible: true, ancestorIds: ['cs1', 'v0'], parentId: 'v0' };
  const flat = { id: 'I1462:3844;1462:4317', scope: 'page', role: 'copy', status: 'determined',
    text: { characters: 'ETHRIA' }, visible: true, ancestorIds: ['sec1', '1462:3844'], parentId: '1462:3844' };
  const inventory = {
    nodes: [
      { id: 'sec1', scope: 'page', role: 'sec', name: 'sec/1', label: '1', status: 'determined' },
      { id: '1462:3844', scope: 'page', role: 'item', status: 'determined', parentId: 'sec1', ancestorIds: ['sec1'] },
      flat,
    ],
    relations: [],
    attachments: { componentSets: [{ id: 'cs1', nodes: [leaf], variants: [{ id: 'v0', name: 'p=1', nodes: [leaf] }] }] },
  };
  const fonts = { exports: [{ key: 'Segoe UI Historic/400', nodes: [{ end: 'pc', scope: 'page', nodeId: 'I1462:3844;1462:4317' }] }] };
  const plan = c1AssetPlan({ pc: inventory }, fonts, 'cn');
  const target = plan.filter((item) => item.nodeId === '1462:4317' && item.scope === 'component-set:cs1');
  assert.ok(target.length > 0, '组件集内叶子也应有导出计划');
  const payloads = new Map([
    [endFile('pc'), JSON.stringify({ inventory })],
    [PACK_FILES.dataContract, '{}'],
    [PACK_FILES.fonts, JSON.stringify(fonts)],
  ]);
  const handoff = { ends: ['pc'], payloads, manifest: { scope: { baseLanguage: 'cn' } } };
  const trace = { baseLanguage: 'cn', nodes: [], tabBindings: [] };
  const assets = plan.map(({ end, nodeId, visualFingerprint }) => ({ end, nodeId, visualFingerprint }));
  const d06 = (rows) => auditSource(handoff, trace, { assets: rows }).find((item) => item.target === 'b3-export-plan');
  assert.equal(d06(assets).status, 'pass', 'D06 与 c1AssetPlan 同口径，含字图和组件集叶子');
  assert.equal(d06(assets.filter((item) => item.nodeId !== '1462:4317')).status, 'fail', '漏掉组件集叶子必须判计划不一致');
});

// ── ④ D06 静态检查：fontExportText PNG 不要求保留原图 ──
test('④ D06：按字图导出政策的 PNG（fontExportText 带 alt）不因缺原图而失败，缺 alt 仍失败', () => {
  const pack = mkdtempSync(join(tmpdir(), 'h29-static-'));
  mkdirSync(join(pack, 'page', 'css'), { recursive: true });
  mkdirSync(join(pack, 'page', 'js'), { recursive: true });
  writeFileSync(join(pack, 'page', 'cn.html'), '<!doctype html><script src="js/config.js"></script><script src="js/main.js"></script>');
  writeFileSync(join(pack, 'page', 'css', 'styles.css'), '');
  writeFileSync(join(pack, 'page', 'css', 'mobile.css'), '');
  writeFileSync(join(pack, 'page', 'css', 'locales.css'), '');
  writeFileSync(join(pack, 'page', 'js', 'config.js'), 'window.OnePageConfig = JSON.parse("{}");');
  writeFileSync(join(pack, 'page', 'js', 'main.js'), '');
  const asset = (alt) => ({
    path: 'assets/img-x.png', format: 'png', width: 8, height: 8, bytes: 4, lossless: true, hasAlpha: true,
    fontExportText: alt == null ? undefined : { alt },
  });
  const writeManifest = (assets) => writeFileSync(join(pack, 'page', 'assets', 'manifest.json'), JSON.stringify({
    assets, retained: [], fonts: [], measurement: { totalBytes: 0, warnings: [] },
  }));
  mkdirSync(join(pack, 'page', 'assets'), { recursive: true });
  writeFileSync(join(pack, 'page', 'assets', 'img-x.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  writeManifest([asset('ETHRIA')]);
  const meta = { baseLanguage: 'cn' };
  let result = auditStatic(pack, meta);
  const row = result.results.find((item) => item.target === 'assets/img-x.png:original');
  assert.equal(row.status, 'pass', 'fontExportText PNG 不要求原图');
  writeManifest([asset('  ')]);
  result = auditStatic(pack, meta);
  assert.equal(result.results.find((item) => item.target === 'assets/img-x.png:original').status, 'fail', 'alt 为空仍按缺原图失败');
  rmSync(join(pack, 'page', 'assets', 'img-x.png'));
  result = auditStatic(pack, meta);
  assert.equal(result.results.find((item) => item.target === 'assets/img-x.png').status, 'fail', '缺切图文件仍报 D06');
  const typeOf = (format, mime) => ASSET_MEDIA_TYPES[format] === String(mime).split(';')[0];
  assert.equal(typeOf('png', 'image/png'), true, '存在的字图 PNG 按 image/png 通过 D06 格式');
  assert.equal(typeOf('png', 'image/webp'), false, '格式不符仍失败');
  assert.equal(typeOf('webp', 'image/webp'), true);
});

test('④ 缺切图的文字节点：页面里没有对应 img 时 D02 不通过', { skip: skipWithoutPlaywright() }, async () => {
  const { browser } = await launchChromium();
  try {
    const page = await browser.newPage();
    await page.setContent('<main data-device="pc"><section id="sec" data-screen="sec"><p id="copy">ETHRIA</p></section></main>');
    const meta = { nodes: [{ end: 'pc', domId: 'copy', module: 'sec1', text: 'ETHRIA', asset: 'assets/img-x.png', role: 'copy', nodeId: 'n1' },
      { end: 'pc', domId: 'sec', role: 'sec', nodeId: 'sec1' }] };
    const [row] = await contentChecks(page, meta, 'pc');
    assert.equal(row.image, false, '没有切图 img 时 D02 的 image 不通过');
  } finally { await browser.close(); }
});

test('⑥ 被挡住的页签仍报 D08，不因复位放宽', { skip: skipWithoutPlaywright() }, async () => {
  const { browser } = await launchChromium();
  try {
    const page = await browser.newPage({ viewport: { width: 400, height: 200 } });
    await page.setContent('<main data-device="pc"><button id="tab1" data-tab-group="g" data-content-key="a" data-tab-target="panel1" aria-selected="true" style="position:absolute;left:10px;top:10px;width:80px;height:30px">A</button><div id="panel1"></div><div id="cover" style="position:fixed;inset:0"></div></main>');
    const meta = { nodes: [
      { end: 'pc', scope: 'page', nodeId: 't', domId: 'tab1', module: 'sec1' },
      { end: 'pc', scope: 'page', nodeId: 'p', domId: 'panel1', module: 'sec1' },
    ], tabBindings: [{ end: 'pc', tab: { id: 't', scope: 'page' }, panel: { id: 'p', scope: 'page' } }] };
    const found = [];
    await interactionChecks(page, meta, 'pc', { nodeId: 'sec1' }, {}, (check, target, ok) => found.push({ check, target, ok }));
    const row = found.find((item) => item.target === 'tab1:activation');
    assert.equal(row?.ok, false, '点不到的页签必须是 D08 fail');
  } finally { await browser.close(); }
});

// ── ④b D05 字体检查跳过规则：noscript 文本不能弄脏判断 ──
function copyImageExported(node) {
  const TEXT_NODE = 3;
  return [...node.childNodes].every((child) => child.nodeType !== TEXT_NODE || !child.textContent.trim())
    && ![...node.children].some((child) => child.tagName !== 'NOSCRIPT' && child.tagName !== 'IMG')
    && [...node.querySelectorAll('img[alt]')].some((image) => image.getAttribute('alt').trim());
}

test('④ D05 跳过规则：noscript 文本子节点不影响「切图即文字」判定', () => {
  const img = { tagName: 'IMG', nodeType: 1, getAttribute: () => '2026 EWS' };
  const noscriptText = { nodeType: 3, textContent: '<img class="art" alt="2026 EWS" src="x.png">' };
  const noscript = { tagName: 'NOSCRIPT', nodeType: 1 };
  const copyNode = { childNodes: [img, noscript], children: [img, noscript], querySelectorAll: () => [img] };
  assert.equal(copyImageExported(copyNode), true, '只含 IMG+NOSCRIPT 的节点按切图认');
  const flatNode = { childNodes: [img, noscript, noscriptText], children: [img, noscript], querySelectorAll: () => [img] };
  assert.equal(copyImageExported(flatNode), false, 'noscript 文本被展平时不跳过');
  const realText = { nodeType: 3, textContent: 'ETHRIA' };
  const textNode = { childNodes: [realText], children: [], querySelectorAll: () => [] };
  assert.equal(copyImageExported(textNode), false, '真文字节点不被跳过');
});

// ── ⑤ 义务确认的翻屏箭头不是装饰图：不输出 pointer-events:none，渲染为按钮 ──
test('⑤ 义务确定为 next-section 的箭头渲染成可点按钮，且不输出 pointer-events:none', () => {
  const arrow = { id: '1462:2803', scope: 'page', role: 'img', name: 'img/下滑示意箭头', status: 'determined', type: 'FRAME',
    parentId: 'fix1', ancestorIds: ['sec1', 'fix1'], parentBox: { x: 0, y: 0, w: 54, h: 29 }, sliceExport: { format: 'png' } };
  const fix = { id: 'fix1', scope: 'page', role: 'fix', name: 'fix/底部固定背景', status: 'determined', type: 'FRAME',
    parentId: 'sec1', ancestorIds: ['sec1'], parentBox: { x: 0, y: 100, w: 3840, h: 138 }, layout: { constraints: { vertical: 'BOTTOM' } } };
  const section = { id: 'sec1', scope: 'page', role: 'sec', name: 'sec/1-首页', label: '1', status: 'determined', type: 'FRAME',
    box: { x: 0, y: 0, w: 3840, h: 2160 } };
  const inventory = { nodes: [section, fix, arrow], relations: [], attachments: {} };
  const obligations = deriveObligations({ scope, inventories: { pc: inventory }, config: {
    dataContract: { obligations: { 'next-section:anything': { basis: 'x', value: { action: 'next-section' } } } },
  } });
  const row = { id: 'r1', kind: 'next-section', end: 'pc', screen: ref('sec1'), subject: ref('1462:2803'),
    status: 'determined', evidence: {}, contract: { action: 'next-section', visibleOnly: true, last: 'home' } };
  const built = buildPage({
    baseLanguage: 'cn', ends: ['pc'], inventories: { pc: inventory },
    manifest: { fonts: [], assets: [{ end: 'pc', nodeId: '1462:2803', path: 'assets/x.png', sha256: 'a'.repeat(64), width: 8, height: 8 }] },
    pairing: {}, tabDeclarations: [], componentInputs: [], obligations: { obligations: [row] },
  });
  const css = built.files['css/styles.css'];
  const rules = css.match(new RegExp('\\.img-[a-f0-9]+\\{[^}]*\\}', 'g')) ?? [];
  assert.ok(rules.length > 0, '箭头应输出 CSS 规则');
  assert.ok(!rules.some((line) => line.includes('pointer-events:none') && !line.includes('fix-')),
    '箭头本体不再带 pointer-events:none');
  assert.match(built.files['cn.html'], /data-next-section/, '箭头渲染成 data-next-section 按钮');
  assert.ok(obligations, 'fixture obligations 可用');
});

// ── ⑦ c:check 可见性：--help 写明 handoff 参数与 not_run 语义；notRun 汇总可枚举 ──
test('⑦ c:check --help 写明 --handoff-pack/--consumer-contract 与 not_run 语义', () => {
  const out = execFileSync(process.execPath, [fileURLToPath(new URL('../bin/c-check.mjs', import.meta.url)), '--help'], { encoding: 'utf8' });
  assert.match(out, /--handoff-pack/);
  assert.match(out, /--consumer-contract/);
  assert.match(out, /not_run/);
});

test('⑦ notRun 汇总：混合缺证据要列出，纯失败不算没跑，没发现的检查不冒充通过', () => {
  const coverage = summarizeChecks([
    { id: 'D01:a', check: 'D01', status: 'pass' },
    { id: 'D08:a', check: 'D08', status: 'pass' },
  ]);
  assert.equal(coverage.D09.status, 'not_run');
  assert.equal(coverage.D11.status, 'not_run');
  assert.equal(coverage.D13.status, 'not_run');
  const listed = notRunOf([
    { check: 'D04', status: 'pass', target: 'a' },
    { check: 'D04', status: 'not_run', target: 'pc:sec:x' },
    { check: 'D06', status: 'fail', target: 'b3' },
  ]);
  assert.deepEqual(listed.map((row) => row.check), ['D04']);
  assert.deepEqual(listed[0].targets, ['pc:sec']);
});
