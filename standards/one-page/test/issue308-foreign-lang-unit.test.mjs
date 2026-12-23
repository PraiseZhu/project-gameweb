import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { localeHiddenNodes, resolveLocaleImageTarget } from '../src/e-multilang/locale-html.mjs';
import { compileOnePage } from '../../figma-naming/tool/src/onepage/compile.mjs';
import { allNodesOf } from '../../figma-naming/tool/src/inventory.mjs';
import { attachForeignNodesToHtml, auditForeignObligations, foreignAssetPathMap, planForeignNodes } from '../src/e-multilang/locale-foreign-nodes.mjs';
import { deriveObligations } from '../src/obligations.mjs';
import { foreignLangExcludedMasks } from '../src/c-check/pixel-scope.mjs';
import { verifyPixelCoverage } from '../src/c-check/evidence.mjs';
import { sha256Hex } from '../src/canonical.mjs';
import { exportSelectedAssets } from '../src/c-assets.mjs';
import { projectStrip } from '../src/f-strip-lang.mjs';
import { normalizePostPackD03Findings } from '../src/g-package/post-pack-verify.mjs';
import { fileHashes } from '../src/e-multilang/e-check.mjs';
import { byteDigest } from '../src/handoff-check.mjs';
import zlib from 'node:zlib';
import { indexVisualFingerprints } from '../src/visual-fingerprint.mjs';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const baseMeta = (extra = {}) => ({
  ends: ['pc'], baseLanguage: 'cn', version: 'v1', scopeVersion: 's1',
  nodes: [
    { end: 'pc', role: 'sec', nodeId: 'sec1', domId: 'sec1-dom', scope: 'page', designBox: { x: 0, y: 0, w: 1000, h: 1000 } },
    { end: 'pc', role: 'sec', nodeId: 'sec2', domId: 'sec2-dom', scope: 'page', designBox: { x: 0, y: 1000, w: 1000, h: 1000 } },
    { end: 'pc', role: 'modal', nodeId: 'modal1', domId: 'modal1-dom', scope: 'modal:modal1' },
  ],
  tabBindings: [],
  ...extra,
});

const node = (id, name, extra = {}) => ({
  id, name, type: 'FRAME', status: 'determined', scope: 'page', role: 'grp',
  pageBox: { x: 0, y: 0, w: 100, h: 60 }, parentBox: { x: 0, y: 0, w: 100, h: 60 },
  ancestorIds: ['sec1'], parentId: 'sec1', ...extra,
});

test('H1 localeHiddenNodes 通用 @lang 生效与祖先隐藏', () => {
  const grpCn = node('grp-cn', 'grp/简中模块@lang=cn', { langs: ['cn'], role: 'grp' });
  const dm = node('dm-tw', 'dropmenu/多语言@lang=cn,tw', { langs: ['cn', 'tw'], role: 'dropmenu' });
  const nested = node('nested', '文字', { role: 'copy', type: 'TEXT', ancestorIds: ['sec1', 'grp-cn'], parentId: 'grp-cn' });
  const byEnd = { pc: new Map([[grpCn.id, grpCn], [dm.id, dm], [nested.id, nested]]) };
  const meta = baseMeta();
  const en = localeHiddenNodes({ byEnd, meta, lang: 'en', scopeLanguages: ['cn', 'tw', 'en'] });
  assert.ok(en.hiddenNodes.has('pc:grp-cn'));
  assert.ok(en.hiddenNodes.has('pc:dm-tw'));
  assert.equal(en.isHidden('pc', nested), true);
  const tw = localeHiddenNodes({ byEnd, meta, lang: 'tw', scopeLanguages: ['cn', 'tw', 'en'] });
  assert.ok(!tw.hiddenNodes.has('pc:dm-tw'), '@lang=cn,tw 在 tw 页可见');
  assert.ok(tw.hiddenNodes.has('pc:grp-cn'));
});

test('M1 openLink 相对 .html 正则收窄', () => {
  const src = readFileSync(new URL('../src/c-page-runtime.mjs', import.meta.url), 'utf8');
  const body = /function openLink\(url, tell\) \{[\s\S]*?\n  \}/.exec(src)[0];
  const opened = [];
  const http = (value) => { try { const u = new URL(value); return ['http:', 'https:'].includes(u.protocol) ? u : null; } catch { return null; } };
  const window = { open: (...args) => opened.push(args[0]) };
  const fn = new Function('http', 'window', 'announce', 'messages', body + '; return openLink;')(http, window, () => {}, ['x']);
  fn('en.html'); fn('./tw.html?a=1');
  assert.deepEqual(opened, ['en.html', './tw.html?a=1']);
  opened.length = 0;
  fn('../other.html'); fn('/admin/x.html'); fn('//evil.com/x.html'); fn('sub\\en.html');
  assert.deepEqual(opened, []);
});

test('M5 foreignLangExcludedMasks 要求 determined 且 unionBox 覆盖越界后代', () => {
  const meta = baseMeta();
  const screen = meta.nodes[0];
  const inventory = { nodes: [
    { id: 'sec1', scope: 'page', role: 'sec', status: 'determined', pageBox: { x: 0, y: 0, w: 1000, h: 1000 } },
    { id: 'fg', scope: 'page', role: 'grp', status: 'determined', langs: ['en'], pageBox: { x: 0, y: 0, w: 100, h: 100 }, ancestorIds: ['sec1'] },
    { id: 'child', scope: 'page', role: 'img', status: 'determined', pageBox: { x: 50, y: 50, w: 200, h: 200 }, ancestorIds: ['sec1', 'fg'] },
    { id: 'unknown-fg', scope: 'page', role: 'grp', status: 'unknown', langs: ['en'], pageBox: { x: 0, y: 0, w: 50, h: 50 }, ancestorIds: ['sec1'] },
  ] };
  const masks = foreignLangExcludedMasks(meta, screen, inventory, { width: 1000, height: 1000 });
  assert.equal(masks.length, 1);
  assert.deepEqual(masks[0].rect, [0, 0, 250, 250]);
});

test('M2 verifyPixelCoverage 拒绝篡改摘要与普通节点伪造外语遮罩', () => {
  const meta = baseMeta({ nodes: [
    { end: 'pc', role: 'sec', nodeId: 'sec1', domId: 'sec1-dom', scope: 'page', designBox: { x: 0, y: 0, w: 1000, h: 1000 } },
    { end: 'pc', role: 'copy', nodeId: 'rendered', domId: 'rendered-dom', scope: 'page', designBox: { x: 10, y: 10, w: 100, h: 20 } },
  ] });
  const binding = 'b'.repeat(64);
  const baseFinding = { id: 'D04:sec1-dom:default:foreign-lang:fg:foreign-lang-excluded', check: 'D04',
    target: 'sec1-dom:default:foreign-lang:fg:foreign-lang-excluded', status: 'n_a',
    detail: { nodeId: 'fg', role: 'grp', langs: ['en'], baseLanguage: 'cn', screenNodeId: 'sec1', rect: [0, 0, 100, 100], reason: 'foreign-lang-excluded' } };
  const digest = sha256Hex({ kind: 'foreign-lang-excluded', end: 'pc', screen: 'sec1', nodeId: 'fg', langs: ['en'], baseLanguage: 'cn', rect: [0, 0, 100, 100] });
  const foreignRecord = { end: 'pc', screenId: 'sec1-dom', screenNodeId: 'sec1', caseId: 'default',
    domId: 'foreign-lang:fg', nodeId: 'fg', role: 'grp', langs: ['en'], baseLanguage: 'cn',
    rect: [0, 0, 100, 100], digest, reason: 'foreign-lang-excluded' };
  const evidence = { binding, kind: 'designer-confirmed', domId: 'foreign-lang:fg', digest,
    reason: 'foreign-lang-excluded', nodeId: 'fg', langs: ['en'], baseLanguage: 'cn' };
  const report = { findings: [baseFinding], foreignLangMasks: [foreignRecord],
    pixels: [{ screenId: 'sec1-dom', caseId: 'default', domId: 'sec1-dom', region: null, status: 'pass',
      binding, designMasks: [{ rect: [0, 0, 100, 100], evidence }] }] };
  const log = { findings: [] };
  assert.doesNotThrow(() => verifyPixelCoverage(meta, report, log, {}));
  assert.throws(() => verifyPixelCoverage(meta, { ...report,
    foreignLangMasks: [{ ...foreignRecord, digest: '0'.repeat(64) }] }, log, {}), /摘要与身份不符/);
  const fakeDigest = sha256Hex({ kind: 'foreign-lang-excluded', end: 'pc', screen: 'sec1', nodeId: 'rendered', langs: ['en'], baseLanguage: 'cn', rect: [0, 0, 100, 100] });
  assert.throws(() => verifyPixelCoverage(meta, { ...report,
    findings: [{ ...baseFinding, id: baseFinding.id.replace('fg', 'rendered'), detail: { ...baseFinding.detail, nodeId: 'rendered' } }],
    foreignLangMasks: [{ ...foreignRecord, domId: 'foreign-lang:rendered', nodeId: 'rendered', digest: fakeDigest }] }, log, {}),
  /已渲染基础语言节点/);
});

function planFixture() {
  const meta = baseMeta();
  const dynText = node('dyn-text', '文字', { role: 'copy', type: 'TEXT', ancestorIds: ['on', 'dyn1'], parentId: 'dyn1', pageBox: { x: 4, y: 4, w: 60, h: 20 }, text: { characters: 'A', fontSize: 20, color: { r: 1, g: 1, b: 1, a: 1 } } });
  const dyn = node('dyn1', 'dyn/当前值', { scope: 'component-set:set', role: 'dyn', ancestorIds: ['on'], parentId: 'on', pageBox: { x: 0, y: 0, w: 100, h: 30 } });
  const rowText = node('row-text', '文字', { scope: 'component-set:set', role: 'copy', type: 'TEXT', ancestorIds: ['on', 'row'], parentId: 'row', pageBox: { x: 0, y: 0, w: 100, h: 30 }, text: { characters: 'English', fontSize: 20, letterSpacing: 2, vAlign: 'CENTER', color: { r: 0.1, g: 0.2, b: 0.3, a: 1 } } });
  const row = node('row', 'btn/English', { scope: 'component-set:set', role: 'btn', ancestorIds: ['on'], parentId: 'on', pageBox: { x: 0, y: 30, w: 100, h: 30 } });
  const on = node('on', 'Property 1=on', { scope: 'component-set:set', type: 'COMPONENT', role: 'dropmenu', langs: ['en'], ancestorIds: ['set'], parentId: 'set', pageBox: { x: 0, y: 0, w: 120, h: 60 } });
  const off = node('off', 'Property 1=off', { scope: 'component-set:set', type: 'COMPONENT', role: 'dropmenu', langs: ['en'], ancestorIds: ['set'], parentId: 'set', pageBox: { x: 0, y: 0, w: 120, h: 40 } });
  const dm = node('dm', 'dropmenu/多语言', { role: 'dropmenu', langs: ['en'], pageBox: { x: 100, y: 100, w: 120, h: 40 }, ancestorIds: ['sec1'], parentId: 'sec1' });
  const btnText = node('btn-text', '文字', { role: 'copy', type: 'TEXT', ancestorIds: ['btnA'], parentId: 'btnA', pageBox: { x: 10, y: 10, w: 80, h: 20 }, text: { characters: 'A', fontSize: 20, color: { r: 0.2, g: 0.3, b: 0.4, a: 1 } } });
  const btnA = node('btnA', 'btn/开窗', { role: 'btn', langs: ['en'], pageBox: { x: 300, y: 100, w: 100, h: 40 }, ancestorIds: ['sec1'], parentId: 'sec1',
    action: { type: 'open-modal', target: { id: 'modal1', scope: 'modal:modal1' }, targets: [{ id: 'modal1', scope: 'modal:modal1' }] } });
  const btnB = node('btnB', 'btn/跳屏', { role: 'btn', langs: ['en'], pageBox: { x: 300, y: 200, w: 100, h: 40 }, ancestorIds: ['sec1'], parentId: 'sec1',
    action: { type: 'go-section', section: 2 } });
  const grp = node('grp', 'grp/带底色文本@lang=en', { role: 'grp', langs: ['en'], pageBox: { x: 500, y: 100, w: 200, h: 100 }, ancestorIds: ['sec1'], parentId: 'sec1',
    style: { fills: [{ type: 'SOLID', visible: true, opacity: 1, color: { r: 0.5, g: 0.6, b: 0.7, a: 1 } }], radius: 8 } });
  const grpText = node('grp-text', '文字', { role: 'copy', type: 'TEXT', ancestorIds: ['grp'], parentId: 'grp', pageBox: { x: 10, y: 10, w: 180, h: 30 },
    text: { characters: '金币', fontSize: 24, letterSpacing: 1, vAlign: 'CENTER', color: { r: 0.9, g: 0.1, b: 0.2, a: 1 } } });
  const sec = node('sec1', 'sec/1-首页', { role: 'sec', pageBox: { x: 0, y: 0, w: 1000, h: 1000 }, ancestorIds: [], parentId: null });
  const sec2 = node('sec2', 'sec/2-奖励', { role: 'sec', label: '2-奖励', pageBox: { x: 0, y: 1000, w: 1000, h: 1000 }, ancestorIds: [], parentId: null });
  const inventory = {
    nodes: [sec, sec2, dm, btnA, btnText, btnB, grp, grpText],
    attachments: { componentSets: [{
      id: 'set', nodes: [node('set', 'dropmenu/多语言@lang=en', { scope: 'component-set:set', type: 'COMPONENT_SET', role: 'dropmenu', langs: ['en'], parentId: null, pageBox: { x: 0, y: 0, w: 120, h: 100 } }), off, on, dyn, dynText, row, rowText],
      variants: [{ id: 'off', name: 'Property 1=off' }, { id: 'on', name: 'Property 1=on' }],
    }] },
    relations: [
      { kind: 'instance-uses-variant', status: 'determined', from: { id: 'dm', scope: 'page' }, to: { id: 'off', scope: 'component-set:set', componentSetId: 'set' } },
      { kind: 'component-set-has-variant', status: 'determined', from: { id: 'set', scope: 'component-set:set' }, to: { id: 'off', scope: 'component-set:set' } },
      { kind: 'component-set-has-variant', status: 'determined', from: { id: 'set', scope: 'component-set:set' }, to: { id: 'on', scope: 'component-set:set' } },
    ],
  };
  const obligations = {
    obligations: [
      { id: 'dm-state', kind: 'logical-state', end: 'pc', status: 'determined', subject: { id: 'on', scope: 'component-set:set' },
        evidence: { effectiveLangs: ['en'], owner: { id: 'dm', scope: 'page' }, panel: { id: 'on', scope: 'component-set:set' } }, contract: {} },
      { id: 'dm-row', kind: 'variant-action', end: 'pc', status: 'determined', subject: { id: 'row', scope: 'component-set:set' },
        evidence: { effectiveLangs: ['en'], owner: { id: 'dm', scope: 'page' }, panel: { id: 'on', scope: 'component-set:set' } },
        contract: { action: { type: 'menu-select', value: 'B' } } },
    ],
  };
  const plan = planForeignNodes({ end: 'pc', lang: 'en', baseLanguage: 'cn', languages: ['cn', 'en'],
    inventory, meta, obligations, translations: { matched: [{ nodeId: 'grp-text', characters: '金币', byLang: { en: 'Coins' } }], pending: [] },
    fileKey: 'FILE', fontFamily: 'LocaleFont', tag: 'en' });
  return { meta, inventory, obligations, plan };
}

test('H2/H3 外语 plan：menu-select 保留 dyn 目标、非外链动作接线、样式/背景/不重复烘焙', () => {
  const { obligations, plan } = planFixture();
  const dmRecord = plan.records.find((record) => record.nodeId === 'dm');
  assert.ok(dmRecord, 'dropmenu 应注入');
  const toggle = plan.actions[dmRecord.toggleDomId];
  assert.deepEqual(toggle, { type: 'toggle-menu', targets: [dmRecord.panelDomId] });
  const option = dmRecord.options.find((item) => item.nodeId === 'row');
  assert.equal(plan.actions[option.domId].type, 'menu-select');
  assert.equal(plan.actions[option.domId].value, 'B');
  assert.ok(plan.actions[option.domId].targets.length >= 1, 'menu-select 必须带真实 dyn domId 目标');
  const btnRecord = plan.records.find((record) => record.nodeId === 'btnA');
  assert.ok(plan.actions[btnRecord.domId]);
  assert.equal(plan.actions[btnRecord.domId].type, 'open-modal');
  assert.deepEqual(plan.actions[btnRecord.domId].targets, ['modal1-dom']);
  const btnB = plan.records.find((record) => record.nodeId === 'btnB');
  assert.equal(plan.actions[btnB.domId].type, 'go-section');
  assert.deepEqual(plan.actions[btnB.domId].targets, ['sec2-dom']);
  assert.equal(plan.exportPlans.length, 0, '简单填充容器/按钮应走 CSS，不导位图烘焙文字');
  const css = plan.rules.join('\n');
  assert.match(css, /background-color:rgba\(/);
  assert.match(css, /color:rgba\(/);
  assert.match(css, /font-family:LocaleFont/);
  assert.match(css, /letter-spacing:/);
  assert.match(css, /justify-content:center/);
  const html = plan.fragments.map((item) => item.html).join('\n');
  assert.match(html, /Coins/);
  // H5：合法义务 + 浏览器事实通过；缺动作必须失败
  const config = { actions: plan.actions, links: plan.links, languageUrls: plan.languageUrls };
  const facts = [
    { lang: 'en', nodeId: 'dm', status: 'pass', options: ['row'] },
    { lang: 'en', nodeId: 'btnA', status: 'pass', options: ['btnA'] },
  ];
  const results = auditForeignObligations({ b3: obligations, lang: 'en', foreignNodes: plan.records, config, meta: { baseLanguage: 'cn' }, browserFacts: facts });
  assert.equal(results.length, 2);
  assert.ok(results.every((row) => row.status === 'pass'));
  const missing = { ...config, actions: { ...config.actions } };
  delete missing.actions[option.domId];
  assert.throws(() => auditForeignObligations({ b3: obligations, lang: 'en', foreignNodes: plan.records, config: missing, meta: { baseLanguage: 'cn' }, browserFacts: facts }), /E 外语专属义务核验失败/);
  // insertFragment 缺失 host 不误插
  const attached = attachForeignNodesToHtml({ html: '<main id="root"></main>',
    plans: [{ fragments: [{ html: '<div id="bad"></div>', hostDomId: 'absent-host', hostIsScreen: true }], images: [], records: [] }],
    assetPaths: new Map() });
  assert.equal(attached.html, '<main id="root"></main>');
  assert.ok(attached.records.some((row) => row.kind === 'foreign-host-missing'));
});

test('H6 归并义务含全语种成员时不打外语 effectiveLangs；全外语成员才写', () => {
  const scope = { scopeVersion: 'a'.repeat(64), fileVersion: '1', languages: ['cn', 'en'], baseLanguage: 'cn' };
  const mk = (foreignAncestor) => {
    const nodes = [
      { id: 'sec', scope: 'page', role: 'sec', status: 'determined', name: 'sec/1-首页', label: '1', type: 'FRAME' },
      { id: 'grpF', scope: 'page', role: 'grp', status: 'determined', name: 'grp/外语模块@lang=en', label: '外语模块', type: 'FRAME', langs: ['en'] },
      { id: 'a', scope: 'page', role: 'btn', status: 'determined', name: 'btn/社媒', label: '社媒', type: 'INSTANCE', componentId: 'c1', parentId: 'sec', ancestorIds: ['sec'] },
      { id: 'b', scope: 'page', role: 'btn', status: 'determined', name: 'btn/社媒', label: '社媒', type: 'INSTANCE', componentId: 'c1', parentId: foreignAncestor ? 'grpF' : 'sec',
        ancestorIds: foreignAncestor ? ['sec', 'grpF'] : ['sec'] },
      { id: 'grpF2', scope: 'page', role: 'grp', status: 'determined', name: 'grp/外语模块2@lang=en', label: '外语模块2', type: 'FRAME', langs: ['en'] },
    ];
    for (const id of ['a', 'b']) {
      const n = nodes.find((item) => item.id === id);
      n.action = { type: 'open-link', key: 'social', url: 'https://example.com/x', source: 'inferred:name-list' };
    }
    // 为了让 b 也归入外语，给 b 挂一个外语祖先；a 无 @lang 祖先即全语种。
    if (foreignAncestor) {
      const grp = nodes.find((item) => item.id === 'grpF');
      grp.status = 'determined';
    }
    return {
      nodes,
      relations: [
        { kind: 'instance-uses-variant', status: 'determined', from: { id: 'a', scope: 'page' }, to: { id: 'v1', scope: 'component-set:set' } },
        { kind: 'instance-uses-variant', status: 'determined', from: { id: 'b', scope: 'page' }, to: { id: 'v1', scope: 'component-set:set' } },
      ],
      attachments: { componentSets: [] },
    };
  };
  const mixed = deriveObligations({ scope, inventories: { pc: mk(true) }, config: {} });
  const mixedRow = mixed.obligations.find((row) => row.kind === 'external-link');
  assert.ok(mixedRow);
  assert.equal(mixedRow.evidence.effectiveLangs, undefined, '含全语种成员时整条归并不打外语限制');
  // 两个成员都挂外语祖先时才输出 effectiveLangs
  const inv = mk(true);
  inv.nodes.find((item) => item.id === 'a').parentId = 'grpF2';
  inv.nodes.find((item) => item.id === 'a').ancestorIds = ['sec', 'grpF2'];
  const allForeign = deriveObligations({ scope, inventories: { pc: inv }, config: {} });
  const foreignRow = allForeign.obligations.find((row) => row.kind === 'external-link');
  assert.ok(foreignRow);
  assert.deepEqual(foreignRow.evidence.effectiveLangs, ['en']);
});


test('HIGH-1：img/ lang 轴实例不被一般 @lang 隐藏门误伤，外语图替换目标正常', () => {
  const box = (x = 0, y = 0, w = 200, h = 100) => ({ x, y, width: w, height: h });
  const set = {
    id: 'imgset', name: 'img/标题', type: 'COMPONENT_SET', absoluteBoundingBox: box(), children: [
      { id: 'img-cn', name: 'lang=cn', type: 'COMPONENT', absoluteBoundingBox: box(), componentProperties: { lang: 'cn' }, children: [
        { id: 'art-cn', name: '图', type: 'RECTANGLE', absoluteBoundingBox: box(), fills: [{ type: 'IMAGE', visible: true }] },
      ] },
      { id: 'img-en', name: 'lang=en', type: 'COMPONENT', absoluteBoundingBox: box(), componentProperties: { lang: 'en' }, children: [
        { id: 'art-en', name: '图', type: 'RECTANGLE', absoluteBoundingBox: box(), fills: [{ type: 'IMAGE', visible: true }] },
      ] },
    ],
    componentPropertyDefinitions: { lang: { type: 'VARIANT', defaultValue: 'cn', variantOptions: ['cn', 'en'] } },
  };
  const page = {
    id: 'page', name: 'cn_pc', type: 'FRAME', absoluteBoundingBox: box(0, 0, 400, 300), children: [
      { id: 'sec', name: 'sec/1-首页', type: 'FRAME', absoluteBoundingBox: box(0, 0, 400, 300), children: [
        { id: 'inst', name: 'img/标题', type: 'INSTANCE', componentId: 'img-cn', absoluteBoundingBox: box(10, 10, 200, 100), children: [] },
      ] },
    ],
  };
  const document = { id: 'root', name: 'canvas', type: 'CANVAS', children: [page, set] };
  const inv = compileOnePage(document, { requestedNodeId: 'page' });
  assert.equal(inv.ok, true, JSON.stringify(inv.issues));
  const installed = inv.nodes.find((item) => item.id === 'inst');
  assert.deepEqual(installed.langs, ['cn']);
  const byEnd = { pc: new Map(allNodesOf(inv).map((item) => [item.id, item])) };
  const hidden = localeHiddenNodes({ byEnd, meta: { ends: ['pc'], baseLanguage: 'cn' }, lang: 'en', scopeLanguages: ['cn', 'en'] });
  assert.equal(hidden.hiddenNodes.has('pc:inst'), false, 'img 语言换图实例不得被 @lang 隐藏门误伤');
  const resolved = resolveLocaleImageTarget({ node: installed, nodes: byEnd.pc, lang: 'en', baseLanguage: 'cn' });
  assert.equal(resolved.inLangSet, true);
  assert.equal(resolved.target?.id, 'img-en');
});

test('HIGH-2：嵌套 @lang 子树级过滤且被排除子树进入底图剥离清单', () => {
  const meta = baseMeta();
  const sec = node('sec1', 'sec/1-首页', { role: 'sec', pageBox: { x: 0, y: 0, w: 1000, h: 1000 }, ancestorIds: [], parentId: null });
  const outer = node('outer', 'grp/外层@lang=tw,en', { role: 'grp', langs: ['tw', 'en'], pageBox: { x: 100, y: 100, w: 300, h: 200 }, ancestorIds: ['sec1'], parentId: 'sec1',
    style: { fills: [{ type: 'IMAGE', visible: true }] } });
  outer.visualFingerprint = 'a'.repeat(64);
  const visibleTwText = node('tw-text', 'TW', { role: 'copy', type: 'TEXT', ancestorIds: ['sec1', 'outer'], parentId: 'outer', pageBox: { x: 110, y: 110, w: 80, h: 20 }, text: { characters: 'TW ONLY' } });
  const inner = node('inner', 'grp/内层@lang=en', { role: 'grp', langs: ['en'], ancestorIds: ['sec1', 'outer'], parentId: 'outer', pageBox: { x: 110, y: 140, w: 200, h: 100 },
    style: { fills: [{ type: 'SOLID', visible: true, opacity: 1, color: { r: 1, g: 0, b: 0, a: 1 } }] } });
  const innerText = node('inner-text', 'EN', { role: 'copy', type: 'TEXT', ancestorIds: ['sec1', 'outer', 'inner'], parentId: 'inner', pageBox: { x: 120, y: 150, w: 80, h: 20 }, text: { characters: 'EN ONLY' } });
  const inventory = { nodes: [sec, outer, visibleTwText, inner, innerText], attachments: { componentSets: [] }, relations: [] };
  const plan = planForeignNodes({ end: 'pc', lang: 'tw', baseLanguage: 'cn', languages: ['cn', 'tw', 'en'],
    inventory, meta, obligations: { obligations: [] }, translations: { matched: [], pending: [] }, fileKey: 'F', fontFamily: null, tag: 'tw' });
  const html = plan.fragments.map((item) => item.html).join('\n');
  assert.ok(html.includes('TW ONLY'));
  assert.ok(!html.includes('EN ONLY'), '内层 @lang=en 文本在 tw 页绝不渲染');
  assert.ok(!html.includes('data-foreign-node="inner"'), '内层 @lang=en 子树在 tw 页绝不渲染');
  assert.ok(plan.exportPlans.length >= 1, '外层图片填充应走导图');
  const excluded = plan.exportPlans[0].exportPolicy?.excludeTextIds ?? [];
  assert.ok(excluded.includes('inner'), '被 @lang 排除的顶层子树根必须进入 excludeTextIds');
  assert.ok(!excluded.includes('inner-text'), '被排除子树内部文本由子树根整棵覆盖，不重复列入');
});

test('MEDIUM-1：auditForeignObligations 去掉空 options 真空兜底', () => {
  const record = { end: 'pc', nodeId: 'btnExt', role: 'grp', inserted: true,
    options: [{ domId: 'btnExt', nodeId: 'btnExt', actionType: 'open-link', expectedTarget: 'https://x.preview/' }] };
  const row = { id: 'ext-1', kind: 'external-link', end: 'pc', status: 'determined',
    subject: { id: 'btnExt', scope: 'page' }, evidence: { effectiveLangs: ['en'] }, contract: { key: 'k', url: 'https://x.preview/' } };
  const config = { actions: { btnExt: { type: 'open-link', key: 'k' } }, links: { k: 'https://x.preview/' } };
  assert.throws(() => auditForeignObligations({ b3: { obligations: [row] }, lang: 'en', foreignNodes: [record], config,
    meta: { baseLanguage: 'cn' }, browserFacts: [{ lang: 'en', nodeId: 'btnExt', status: 'pass', options: [] }] }),
  /E 外语专属义务核验失败/);
  const ok = auditForeignObligations({ b3: { obligations: [row] }, lang: 'en', foreignNodes: [record], config,
    meta: { baseLanguage: 'cn' }, browserFacts: [{ lang: 'en', nodeId: 'btnExt', status: 'pass', options: ['btnExt'] }] });
  assert.equal(ok[0].status, 'pass');
});


test('HIGH-2：带可见填充的容器无法安全剥离非目标语种子树时导出显式失败', async () => {
  const outer = { id: 'outer', name: 'grp/外层', type: 'FRAME', children: [
    { id: 'inner', name: 'grp/内层@lang=en', type: 'FRAME', fills: [{ type: 'SOLID', visible: true, color: { r: 1, g: 0, b: 0 } }], children: [
      { id: 'inner-text', name: '文字', type: 'TEXT', characters: 'EN ONLY', style: { fontFamily: 'F', fontWeight: 400, fontSize: 20, lineHeightPx: 24 } },
    ], absoluteBoundingBox: { x: 0, y: 0, width: 80, height: 40 } },
  ], fills: [{ type: 'SOLID', visible: true, color: { r: 0, g: 0, b: 1 } }], absoluteBoundingBox: { x: 0, y: 0, width: 100, height: 80 } };
  const document = { id: '3:2', name: 'Fixture', type: 'CANVAS', children: [{ id: 'pageRoot', name: 'pc', type: 'FRAME', children: [outer], absoluteBoundingBox: { x: 0, y: 0, width: 200, height: 200 } }] };
  const fingerprint = indexVisualFingerprints(document).get('outer');
  const root = mkdtempSync(join(tmpdir(), 'issue308-cass-'));
  try {
    const plan = { end: 'pc', nodeId: 'outer', scope: 'page', fileKey: 'F', visualFingerprint: fingerprint,
      exportPolicy: { mode: 'image-with-separate-text', kind: 'image-with-separate-text', excludeTextIds: ['inner'] } };
    const nodes = { pc: new Map([['outer', { id: 'outer', scope: 'page', role: 'grp', pageBox: { x: 0, y: 0, w: 100, h: 80 }, visualFingerprint: fingerprint }]]) };
    const fetchImpl = async () => Response.json({ version: '1', nodes: { '3:2': { document } } });
    await assert.rejects(exportSelectedAssets({
      scope: { fileKey: 'F', fileVersion: '1', nodeId: '3:2' }, plans: [plan], nodes, root,
      options: { compositeTextExcluded: true, tokenValue: 'fixture-token', fetchImpl },
    }), /含独立网页文字.*无法只读分层导出/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


function solidPng(width, height, rgba = [20, 40, 60, 255]) {
  const scanline = height * (width * 4 + 1);
  const raw = Buffer.alloc(scanline);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 4 + 1) + 1;
    for (let x = 0; x < width; x++) raw.set(rgba, row + x * 4);
  }
  const chunk = (type, data) => {
    const head = Buffer.alloc(4); head.writeUInt32BE(data.length);
    const name = Buffer.from(type, 'ascii');
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(Buffer.concat([name, data])) >>> 0);
    return Buffer.concat([head, name, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 0 })), chunk('IEND', Buffer.alloc(0))]);
}

test('HIGH-1：跨语种同节点不同导出策略独立生成资产路径与内容', async () => {
  const meta = baseMeta();
  const sec = node('sec1', 'sec/1-首页', { role: 'sec', pageBox: { x: 0, y: 0, w: 1000, h: 1000 }, ancestorIds: [], parentId: null });
  const icon = node('icon', 'img/图标', { role: 'img', type: 'RECTANGLE', pageBox: { x: 110, y: 110, w: 100, h: 100 }, ancestorIds: ['sec1', 'outer'],
    parentId: 'outer', style: { fills: [{ type: 'IMAGE', visible: true }] } });
  const inner = node('inner', 'grp/内层@lang=en', { role: 'grp', langs: ['en'], pageBox: { x: 120, y: 140, w: 80, h: 40 }, ancestorIds: ['sec1', 'outer'], parentId: 'outer',
    style: { fills: [{ type: 'SOLID', visible: true, opacity: 1, color: { r: 1, g: 0, b: 0, a: 1 } }] } });
  const outer = node('outer', 'grp/外层@lang=tw,en', { role: 'grp', type: 'VECTOR', langs: ['tw', 'en'], pageBox: { x: 100, y: 100, w: 200, h: 200 },
    ancestorIds: ['sec1'], parentId: 'sec1', style: { fills: [] } });
  const inventory = { nodes: [sec, outer, icon, inner], attachments: { componentSets: [] }, relations: [] };
  const document = {
    id: '3:2', name: 'Fixture', type: 'CANVAS',
    children: [{ id: 'pageRoot', name: 'pc', type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width: 300, height: 300 }, children: [
      { id: 'outer', name: 'grp/外层', type: 'VECTOR', absoluteBoundingBox: { x: 0, y: 0, width: 200, height: 200 }, fills: [], children: [
        { id: 'icon', name: 'img/图标', type: 'RECTANGLE', absoluteBoundingBox: { x: 10, y: 10, width: 100, height: 100 }, fills: [{ type: 'IMAGE', visible: true }] },
        { id: 'inner', name: 'grp/内层', type: 'FRAME', absoluteBoundingBox: { x: 20, y: 40, width: 80, height: 40 }, fills: [{ type: 'SOLID', visible: true, color: { r: 1, g: 0, b: 0 } }] },
      ] },
    ] }],
  };
  const fp = indexVisualFingerprints(document).get('outer');
  outer.visualFingerprint = fp;
  const makePlan = (lang) => planForeignNodes({ end: 'pc', lang, baseLanguage: 'cn', languages: ['cn', 'tw', 'en'],
    inventory, meta, obligations: { obligations: [] }, translations: { matched: [], pending: [] }, fileKey: 'F', fontFamily: null, tag: lang });
  const twPlan = makePlan('tw');
  const enPlan = makePlan('en');
  const twExport = twPlan.exportPlans.find((item) => item.nodeId === 'outer');
  const enExport = enPlan.exportPlans.find((item) => item.nodeId === 'outer');
  assert.ok(twExport?.exportPolicy?.excludeTextIds?.includes('inner'));
  assert.ok(twExport.exportVariantKey, 'tw 排除策略应带非空 exportVariantKey');
  // en 外层不含 TEXT/copy 且 inner 可见：无排除策略、无 exportVariantKey（可能无需导出，或按普通整图导出）
  assert.ok(!enExport || (!enExport.exportPolicy && !enExport.exportVariantKey));
  // 用实际导图导出两个计划并验证去重键 + 路径 + 内容独立
  const dedup = new Map();
  for (const plan of [twExport, enExport].filter(Boolean)) dedup.set(plan.end + '|' + plan.nodeId + '|' + (plan.exportVariantKey ?? ''), plan);
  assert.equal(dedup.size, [twExport, enExport].filter(Boolean).length);
  const root = mkdtempSync(join(tmpdir(), 'issue308-policy-'));
  try {
    const fetchImpl = async (address) => {
      const url = new URL(address);
      if (url.pathname.endsWith('/nodes')) return Response.json({ version: '1', nodes: { '3:2': { document } } });
      if (url.pathname.includes('/images/')) {
        const ids = (url.searchParams.get('ids') ?? '').split(',').filter(Boolean);
        const images = {};
        for (const id of ids) images[id] = 'https://render.fixture.invalid/' + encodeURIComponent(id) + '.png';
        return Response.json({ images });
      }
      if (url.hostname === 'render.fixture.invalid') {
        const id = decodeURIComponent(url.pathname.slice(1)).replace(/\.png$/, '');
        if (id === 'outer') return new Response(solidPng(200, 200, [80, 120, 160, 255]));
        if (id === 'icon') return new Response(solidPng(100, 100, [200, 30, 40, 255]));
        return new Response(solidPng(100, 100));
      }
      return Response.json({ images: {} });
    };
    const nodes = { pc: new Map([['outer', { id: 'outer', scope: 'page', role: 'grp', pageBox: { x: 0, y: 0, w: 200, h: 200 }, visualFingerprint: fp }]]) };
    const assets = await exportSelectedAssets({ scope: { fileKey: 'F', fileVersion: '1', nodeId: '3:2' },
      plans: [twExport, ...(enExport ? [enExport] : [])], nodes, root,
      options: { compositeTextExcluded: true, tokenValue: 'fixture-token', fetchImpl, python: 'python3' } });
    const twAsset = assets.find((asset) => asset.exportVariantKey === twExport.exportVariantKey);
    assert.ok(twAsset?.path, 'tw 变体应产出独立资产');
    if (enExport) {
      const enAsset = assets.find((asset) => asset.nodeId === 'outer' && !asset.exportVariantKey);
      assert.ok(enAsset?.path, 'en 无策略资产应独立产出');
      assert.notEqual(twAsset.path, enAsset.path);
      assert.notEqual(byteDigest(readFileSync(join(root, twAsset.path))), byteDigest(readFileSync(join(root, enAsset.path))));
    }
    const assetPaths = foreignAssetPathMap(assets, { assets: [] });
    const twAttached = attachForeignNodesToHtml({ html: '<div id="sec1-dom"></div>', plans: [twPlan], assetPaths });
    const enAttached = attachForeignNodesToHtml({ html: '<div id="sec1-dom"></div>', plans: [enPlan], assetPaths });
    if (twAsset) assert.ok(twAttached.html.includes(twAsset.path), 'tw HTML 必须引用 tw 策略资产');
    if (enExport) {
      const enAsset = assets.find((asset) => asset.nodeId === 'outer' && !asset.exportVariantKey);
      assert.ok(enAttached.html.includes(enAsset.path), 'en HTML 必须引用 en 无策略资产');
      assert.ok(!enAttached.html.includes(twAsset.path), 'en HTML 不得引用 tw 排除策略资产');
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('HIGH-2：projectStrip 剥离 html[lang] 与 html:lang 规则且保留其他语种，D03 白名单兼容', () => {
  const root = mkdtempSync(join(tmpdir(), 'issue308-strip-'));
  try {
    const files = {
      'page/cn.html': '<!doctype html><html lang="zh-CN"><head><link rel="stylesheet" href="css/locales.css"></head><body>cn</body></html>',
      'page/tw.html': '<!doctype html><html lang="zh-TW"><head><link rel="stylesheet" href="css/locales.css"></head><body>tw</body></html>',
      'page/en.html': '<!doctype html><html lang="en"><head><link rel="stylesheet" href="css/locales.css"></head><body>en</body></html>',
      'page/css/locales.css': [
        'html:lang(en) #a{font-family:locale-en-abc,sans-serif}\n',
        'html[lang="en"] #b{color:rgba(1,2,3,1);font-family:locale-en-abc,sans-serif}\n',
        'html:lang(zh-TW) #c{font-family:locale-tw-def,sans-serif}\n',
        'html[lang="zh-TW"] #d{color:rgba(4,5,6,1);font-family:locale-tw-def,sans-serif}\n',
      ].join(''),
    };
    for (const [rel, text] of Object.entries(files)) {
      const target = join(root, rel);
      mkdirSync(join(target, '..'), { recursive: true });
      writeFileSync(target, text);
    }
    const hashes = fileHashes(root);
    const accepted = { root, binding: { languages: ['cn', 'tw', 'en'], files: hashes }, meta: { files: {} } };
    const stripEn = projectStrip(accepted, 'en');
    const afterEn = stripEn.get('page/css/locales.css').toString();
    assert.ok(!afterEn.includes('html:lang(en)'));
    assert.ok(!afterEn.includes('html[lang="en"]'));
    assert.ok(afterEn.includes('html:lang(zh-TW) #c'));
    assert.ok(afterEn.includes('html[lang="zh-TW"] #d'));
    const stripTw = projectStrip(accepted, 'tw');
    const afterTw = stripTw.get('page/css/locales.css').toString();
    assert.ok(!afterTw.includes('html:lang(zh-TW)'));
    assert.ok(!afterTw.includes('html[lang="zh-TW"]'));
    assert.ok(afterTw.includes('html:lang(en) #a'));
    assert.ok(afterTw.includes('html[lang="en"] #b'));
    // 剥离 en 后保留 tw 的 html[lang]/html:lang 规则，postPackVerify D03 归一化应放行
    const fakeAudit = [{ id: 'D03:pc:css', check: 'D03', target: 'pc:css', status: 'fail', detail: {
      paths: ['/css/styles.css', '/css/mobile.css', '/css/locales.css'], styleNodes: 0,
      invalid: [
        { path: '/css/locales.css', selector: 'html:lang(zh-TW) #c', prop: 'font-family' },
        { path: '/css/locales.css', selector: 'html[lang="zh-TW"] #d', prop: 'color' },
        { path: '/css/locales.css', selector: 'html[lang="zh-TW"] #d', prop: 'font-family' },
      ],
    } }];
    const normalized = normalizePostPackD03Findings(fakeAudit, { baseLanguage: 'cn' }, ['cn', 'tw']);
    assert.equal(normalized[0].status, 'pass');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
