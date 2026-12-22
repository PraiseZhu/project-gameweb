import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compileOnePage } from '../../figma-naming/tool/src/onepage/compile.mjs';
import { buildPage, collectVectorManifest } from '../src/c-page-render.mjs';
import {
  collectModalAcceptancePlan,
  judgeModalAcceptance,
  parseCssColor,
  reachableModalIds,
  sameColor,
} from '../src/c-check/overlay-reference.mjs';
import {
  judgeFullscreenDialogs,
  planFullscreenDialogs,
  probeModalEntry,
  readVectorManifest,
  unreachableModalFinding,
} from '../src/c-check/browser-audit.mjs';
import { auditObligations, auditSource } from '../src/c-check/source-audit.mjs';
import { checkSinglePageEntry } from '../src/c-check/evidence.mjs';
import { byteDigest, endFile, PACK_FILES } from '../src/handoff-check.mjs';
import { deriveObligations, flattenedRef, OBLIGATIONS_RULE } from '../src/obligations.mjs';
import { sha256Hex } from '../src/canonical.mjs';
import { judgeOverlayEntryProof } from '../src/e-multilang/overlay-proof.mjs';
import { buildAcceptanceFixture } from './helpers/acceptance-fixture.mjs';
import { rmSync } from 'node:fs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { skipWithoutPlaywright } from './helpers/env.mjs';

// ── SC2：全屏弹窗背景色等价比较与实底 #0a0b10 验收口径 ────────────────
test('SC2 颜色等价：#rrggbb / rgb() / rgba(...,1) 归一比较，异色必拒', () => {
  assert.deepEqual(parseCssColor('#0a0b10'), { r: 10, g: 11, b: 16, a: 1 });
  assert.deepEqual(parseCssColor('rgb(10, 11, 16)'), { r: 10, g: 11, b: 16, a: 1 });
  assert.deepEqual(parseCssColor('rgba(10, 11, 16, 1)'), { r: 10, g: 11, b: 16, a: 1 });
  assert.equal(sameColor('rgb(10, 11, 16)', '#0a0b10'), true);
  assert.equal(sameColor('rgba(10,11,16,1)', '#0A0B10'), true);
  assert.equal(sameColor('rgb(11, 11, 16)', '#0a0b10'), false);
  assert.equal(sameColor('rgba(10, 11, 16, 0.6)', '#0a0b10'), false);
  assert.equal(sameColor('rgb(0, 0, 0)', '#0a0b10'), false);
});

function fullscreenHealth(backdrop = 'rgb(10, 11, 16)') {
  const plan = { modalId: 'modal-a', missingModal: false };
  return {
    plan, hit: true, openedModalId: 'modal-a', scrimAlpha: 1, backdrop, fullscreen: true, layered: true,
    closeOwnSize: { layoutScale: 1, closeScale: 1, closeInsideLayout: false },
    close: { hasControl: false, closed: true, residual: { hidden: true, visible: false, locked: false } },
    escape: { closed: true, residual: { hidden: true, visible: false, locked: false } },
    backdropDismiss: { applicable: false, closed: true, residual: { hidden: true, visible: false, locked: false } },
    scroll: { needed: false, scrolled: true },
    resize: { open: true },
  };
}

test('SC2 judgeModalAcceptance：全屏浏览器 rgb(10, 11, 16) 等价 #0a0b10 通过，异色仍报 fullscreen-backdrop', () => {
  assert.deepEqual(judgeModalAcceptance(fullscreenHealth('rgb(10, 11, 16)')), []);
  assert.deepEqual(judgeModalAcceptance(fullscreenHealth('rgba(10, 11, 16, 1)')), []);
  assert.ok(judgeModalAcceptance(fullscreenHealth('rgb(1, 2, 3)')).includes('fullscreen-backdrop'));
  assert.ok(judgeModalAcceptance(fullscreenHealth(null)).includes('fullscreen-backdrop'));
});

test('SC2 planFullscreenDialogs 全屏目标改校验实底 #0a0b10，judgeFullscreenDialogs 保留显式 needsScrim 契约', () => {
  const stage = { x: 0, y: 0, w: 750, h: 1624 };
  const inventory = {
    nodes: [
      { id: 'sec', scope: 'page', role: 'sec', status: 'determined', type: 'FRAME', parentId: null, box: { x: 0, y: 0, w: 750, h: 1624 } },
      { id: 'open-a', scope: 'page', role: 'btn', status: 'determined', type: 'FRAME', parentId: 'sec', box: stage,
        action: { type: 'open-modal', targets: [{ id: 'modal-a', scope: 'modal:modal-a' }] } },
      { id: 'modal-a', scope: 'modal:modal-a', role: 'modal', status: 'determined', type: 'FRAME', parentId: null,
        box: stage, parentBox: stage,
        style: { fills: [{ type: 'SOLID', color: { r: 0.04, g: 0.04, b: 0.06, a: 1 }, opacity: 1, visible: true }] } },
    ],
    attachments: { modals: [{ id: 'modal-a', nodes: [] }] },
  };
  const groups = planFullscreenDialogs({ mobile: inventory });
  assert.equal(groups.length, 1);
  const target = groups[0].targets[0];
  assert.equal(target.needsScrim, false);
  assert.equal(target.needsFullscreenBackdrop, true);
  const sound = {
    end: 'mobile', scope: 'modal:modal-a', targetNodeId: 'modal-a', domFullscreen: true, metaFullscreen: true,
    scrim: false, alpha: 1, backdrop: 'rgb(10, 11, 16)', scrimCovers: true, contentStayed: true,
    contentPosition: { ok: true }, close: false, anchored: true, openerFocus: { 'open-a': true },
  };
  assert.equal(judgeFullscreenDialogs(groups, [sound]).ok, true, JSON.stringify(judgeFullscreenDialogs(groups, [sound])));
  const wrongColor = judgeFullscreenDialogs(groups, [{ ...sound, backdrop: 'rgb(0, 0, 0)' }]);
  assert.equal(wrongColor.failures.includes('modal-a:fullscreen-backdrop'), true);
  const wrongCover = judgeFullscreenDialogs(groups, [{ ...sound, scrimCovers: false }]);
  assert.equal(wrongCover.failures.includes('modal-a:scrim-cover'), true);
  const lost = judgeFullscreenDialogs(groups, [{ ...sound, contentStayed: false }]);
  assert.equal(lost.failures.includes('modal-a:content'), true);
  // 显式 needsScrim: true 仍要求 alpha 0.55–0.65
  const scrimGroups = [{ end: 'mobile', screenId: 's', variant: '', targets: [
    { scope: 'modal:b', targetNodeId: 'b', needsClose: false, needsScrim: true, openers: [{ id: 'open-b', scope: 'page' }] },
  ] }];
  const scrimFact = {
    end: 'mobile', scope: 'modal:b', targetNodeId: 'b', domFullscreen: true, metaFullscreen: true,
    scrim: true, alpha: 0.6, scrimCovers: true, contentStayed: true, contentPosition: { ok: true },
    close: true, anchored: true, openerFocus: { 'open-b': true },
  };
  assert.equal(judgeFullscreenDialogs(scrimGroups, [scrimFact]).ok, true);
  assert.equal(judgeFullscreenDialogs(scrimGroups, [{ ...scrimFact, alpha: 1, scrim: false }]).failures.includes('b:scrim'), true);
});

// ── SC3：矢量清单排除透明热区与跳过原因节点，真实可见矢量继续收录 ─────
test('SC3 collectVectorManifest 排除透明 hot 与 ref/invisible/slice-child/fixed-asset-child', () => {
  const vector = (id, extra = {}) => ({
    id, type: 'VECTOR', scope: 'page', parentId: 'sec', visible: true,
    parentBox: { x: 0, y: 0, w: 24, h: 24 }, localSize: { w: 24, h: 24 },
    style: { fills: [{ type: 'SOLID', color: { r: 0, g: 0, b: 0 }, opacity: 1, visible: true }] },
    fillGeometry: [{ path: 'M0 0L24 0L24 24Z', windingRule: 'NONZERO' }],
    ...extra,
  });
  const nodes = [
    { id: 'sec', role: 'sec', scope: 'page', type: 'FRAME', parentBox: { x: 0, y: 0, w: 200, h: 200 } },
    vector('real'),
    vector('hot-zone', { role: 'hot', style: { fills: [{ type: 'SOLID', color: { r: 0, g: 0, b: 0, a: 0 }, opacity: 1, visible: true }] } }),
    vector('ref-node', { why: 'ref' }),
    vector('invisible-node', { why: 'invisible' }),
    vector('slice-node', { why: 'slice-child' }),
    vector('fixed-node', { why: 'fixed-asset-child' }),
  ];
  const manifest = collectVectorManifest(nodes, { end: 'pc', language: 'cn' });
  assert.deepEqual(manifest.map((row) => row.nodeId), ['real']);
});

test('SC3 矢量覆盖门 <template> 读取：内容在 content.textContent 时不再被空 textContent 遮蔽', { skip: skipWithoutPlaywright() }, async (t) => {
  const { browser } = await launchChromium();
  t.after(async () => { await browser.close(); });
  const page = await browser.newPage();
  await page.setContent('<!doctype html><html><body><template id="onepage-vector-manifest">[{"nodeId":"v1","nonempty":true}]</template></body></html>');
  const manifest = await readVectorManifest(page);
  assert.deepEqual(manifest, [{ nodeId: 'v1', nonempty: true }]);
});

// ── SC4：弹窗附件内 dropmenu 生成义务 + 内联原语宿主锚定 modal scope ───
test('SC4 obligations 从 scopeNodes 收集弹窗附件内 dropmenu 宿主并生成 logical-state / variant-action', () => {
  const setScope = 'component-set:set-1';
  const modalScope = 'modal:m1';
  const m1 = { id: 'm1', scope: modalScope, role: 'modal', status: 'determined', type: 'FRAME', parentId: null };
  const owner = { id: 'dm', scope: modalScope, role: 'dropmenu', status: 'determined', type: 'INSTANCE', parentId: 'm1', ancestorIds: ['m1'] };
  const off = { id: 'off', scope: setScope, role: null, status: 'determined', type: 'COMPONENT', parentId: 'set-1' };
  const on = { id: 'on', scope: setScope, role: null, status: 'determined', type: 'COMPONENT', parentId: 'set-1' };
  const row = {
    id: 'row-a', scope: setScope, role: 'btn', status: 'determined', type: 'FRAME', parentId: 'on', ancestorIds: ['set-1', 'on'],
    action: { type: 'open-link', key: 'demo', url: 'https://assets.synthetic.io/a' },
  };
  const inventory = {
    nodes: [{ id: 'sec', scope: 'page', role: 'sec', label: '1', status: 'determined', type: 'FRAME', parentId: null }],
    relations: [
      { kind: 'instance-uses-variant', status: 'determined', from: { id: 'dm', scope: modalScope }, to: { id: 'on', scope: setScope, componentSetId: 'set-1' } },
      { kind: 'component-set-has-variant', status: 'determined', from: { id: 'set-1', scope: setScope }, to: { id: 'on', scope: setScope } },
      { kind: 'component-set-has-variant', status: 'determined', from: { id: 'set-1', scope: setScope }, to: { id: 'off', scope: setScope } },
    ],
    attachments: {
      modals: [{ id: 'm1', nodes: [m1, owner] }],
      componentSets: [{
        id: 'set-1', name: 'dropmenu/synthetic', nodes: [off, on, row],
        componentPropertyDefinitions: { 'Property 1': { type: 'VARIANT', variantOptions: ['off', 'on'] } },
        variants: [
          { id: 'off', name: 'Property 1=off', nodes: [off] },
          { id: 'on', name: 'Property 1=on', nodes: [on, row] },
        ],
      }],
    },
  };
  const derived = deriveObligations({
    scope: { scopeVersion: 'a'.repeat(64), fileVersion: '1', languages: ['cn'], baseLanguage: 'cn' },
    inventories: { pc: inventory }, config: {},
  });
  const logical = derived.obligations.filter((row) => row.kind === 'logical-state');
  assert.ok(logical.length >= 2, JSON.stringify(derived.obligations.map((row) => row.kind)));
  assert.ok(logical.every((row) => row.evidence.owner.id === 'dm' && row.evidence.owner.scope === modalScope));
  const actions = derived.obligations.filter((row) => row.kind === 'variant-action' && row.subject.id === 'row-a');
  assert.equal(actions.length, 1, JSON.stringify(derived.obligations.map((row) => row.subject?.id)));
  assert.equal(actions[0].evidence.owner.scope, modalScope);
  assert.equal(actions[0].status, 'determined');
  assert.equal(actions[0].contract.action.type, 'open-link');
  const flat = flattenedRef('dm', 'row-a', modalScope);
  assert.equal(flat.scope, modalScope);
});

test('SC4 source-audit 内联原语宿主展开校验支持 modal: 作用域，页面路径保持', () => {
  const scopeVersion = 'a'.repeat(64);
  const box = { x: 0, y: 0, w: 100, h: 100 };
  const inventory = {
    nodes: [{ id: 'sec', scope: 'page', role: 'sec', label: '1', status: 'determined', type: 'FRAME', parentId: null, pageBox: box, behavior: 'section', via: 'prefix' }],
    relations: [],
    attachments: {
      modals: [{ id: 'm1', nodes: [
        { id: 'm1', scope: 'modal:m1', role: 'modal', status: 'determined', type: 'FRAME', parentId: null, pageBox: box, behavior: 'overlay', via: 'prefix' },
        { id: 'art', scope: 'modal:m1', type: 'VECTOR', status: 'skipped', why: 'invisible', visible: true, role: null,
          parentId: 'm1', ancestorIds: ['m1'], pageBox: box },
      ] }],
    },
  };
  const payloads = new Map([
    [endFile('pc'), Buffer.from(JSON.stringify({ inventory }))],
    [PACK_FILES.dataContract, Buffer.from(JSON.stringify({ c2: { scopeVersion, fileVersion: '1', tabs: [], componentInputs: [] } }))],
  ]);
  const handoff = {
    ends: ['pc'], payloads,
    manifest: { scope: { scopeVersion, fileVersion: '1', baseLanguage: 'cn' } },
  };
  const meta = {
    baseLanguage: 'cn',
    nodes: [
      { end: 'pc', nodeId: 'sec', domId: 'dom-sec', scope: 'page', role: 'sec', module: 'sec', text: null, asset: null, ancestors: [], designBox: box },
      { end: 'pc', nodeId: 'm1', domId: 'dom-m1', scope: 'modal:m1', role: 'modal', module: null, text: null, asset: null, ancestors: [], designBox: box },
      { end: 'pc', nodeId: 'art', domId: 'dom-art', scope: 'modal:m1', role: null, module: null, text: null, asset: null, shapeArt: true, ancestors: ['m1'], designBox: box },
    ],
    tabBindings: [],
  };
  const results = auditSource(handoff, meta, { assets: [] });
  const trace = results.find((row) => row.target === 'dom-art:trace');
  assert.ok(trace, JSON.stringify(results));
  assert.equal(trace.status, 'pass', JSON.stringify(trace));
});

// ── 复审补强：n_a detail 协议、E 段零入口、openChain 顺序/环路、D13 owner 隔离 ──
test('复审 HIGH：unreachableParent 的 n_a 行 detail 必须为非空字符串并通过 checkSinglePageEntry', () => {
  const { meta, config } = reachabilityFixture();
  const rowY = collectModalAcceptancePlan(meta, config).find((row) => row.openerDomId === 'openY');
  const target = 'open-y:modal-entry:dom-modalY';
  const entry = unreachableModalFinding(rowY, target);
  assert.equal(entry.status, 'n_a');
  assert.equal(typeof entry.detail, 'string');
  assert.ok(entry.detail.trim());
  const good = buildAcceptanceFixture({ extraFindings: [entry] });
  try {
    const out = checkSinglePageEntry(good.stageRecord, {
      expectedStage: 'C', expectedOutputVersion: good.checkVersion,
      pagePack: good.pack, pageVersion: good.pageVersion, scopeVersion: good.scopeVersion,
    });
    assert.ok(out.ok, '字符串 detail 的 n_a 行必须通过正式验收：' + (out.reason ?? ''));
  } finally { rmSync(good.root, { recursive: true, force: true }); }
  const bad = buildAcceptanceFixture({ extraFindings: [{ ...entry, detail: { unreachableParent: true } }] });
  try {
    const out = checkSinglePageEntry(bad.stageRecord, {
      expectedStage: 'C', expectedOutputVersion: bad.checkVersion,
      pagePack: bad.pack, pageVersion: bad.pageVersion, scopeVersion: bad.scopeVersion,
    });
    assert.equal(out.ok, false, '对象 detail 的 n_a 行必须被正式验收拒绝');
    assert.match(out.reason, /报告缺证|未通过/);
  } finally { rmSync(bad.root, { recursive: true, force: true }); }
});

test('复审 MEDIUM：E 段外语弹窗所有 opener 均为不可达父弹窗时不得静默 pass', () => {
  assert.equal(judgeOverlayEntryProof({ enforced: [], skipped: [] }).ok, true, '无跳过项保持原有兼容');
  assert.equal(judgeOverlayEntryProof({ enforced: [{ openerDomId: 'open', failures: [] }], skipped: [] }).ok, true);
  const { meta, config } = reachabilityFixture();
  const planRows = collectModalAcceptancePlan(meta, config).filter((row) => row.modalId === 'dom-modalY');
  assert.equal(planRows.length, 1);
  assert.equal(planRows[0].unreachableParent, true, 'Y 的唯一 opener 位于不可达父弹窗 X 内');
  const skippedFromPlan = planRows.map((row) => ({ openerDomId: row.openerDomId,
    reason: row.unreachableParent ? 'unreachable-parent' : 'missing-opener' }));
  const allUnreachable = judgeOverlayEntryProof({ enforced: [], skipped: [
    ...skippedFromPlan,
    { openerDomId: 'open-y-2', reason: 'missing-opener' },
  ] });
  assert.equal(allUnreachable.ok, false);
  assert.match(allUnreachable.reason, /无实际验证入口/);
  assert.match(allUnreachable.reason, /unreachable-parent/);
  assert.match(allUnreachable.reason, /missing-opener/);
  const failed = judgeOverlayEntryProof({ enforced: [{ openerDomId: 'open', failures: ['wrong-modal'] }], skipped: [] });
  assert.equal(failed.ok, false);
  assert.match(failed.reason, /wrong-modal/);
});

test('复审 MEDIUM：openChain BFS 不受行顺序影响，页面级直达优先且 A↔B 环路不成环', () => {
  const modal = (id) => ({ role: 'modal', domId: 'dom-' + id, nodeId: id, end: 'pc' });
  const btn = (id, ancestors = []) => ({ role: 'btn', domId: id, nodeId: 'n-' + id, end: 'pc', ancestors, module: 'sec' });
  const meta = { nodes: [
    { role: 'sec', domId: 'sec', nodeId: 'sec', end: 'pc' },
    // 弹窗内 opener 有意排在页面级 opener 之前（按 domId 排序也是 a- 在前）
    btn('a-open-a-from-b', ['modalA', 'modalB']),
    btn('m-open-b-from-a', ['modalA']),
    btn('z-open-a-page', []),
    modal('modalA'), modal('modalB'),
  ] };
  const config = { language: 'cn', actions: {
    'a-open-a-from-b': { type: 'open-modal', targets: ['dom-modalA'] },
    'm-open-b-from-a': { type: 'open-modal', targets: ['dom-modalB'] },
    'z-open-a-page': { type: 'open-modal', targets: ['dom-modalA'] },
  } };
  const plan = collectModalAcceptancePlan(meta, config);
  const pageRow = plan.find((row) => row.openerDomId === 'z-open-a-page');
  const openB = plan.find((row) => row.openerDomId === 'm-open-b-from-a');
  const cycleBackA = plan.find((row) => row.openerDomId === 'a-open-a-from-b');
  assert.equal(pageRow.unreachableParent, false);
  assert.equal(pageRow.openChain ?? undefined, undefined, '页面级直达 opener 不需要父链');
  assert.equal(openB.unreachableParent, false);
  assert.deepEqual(openB.openChain, [{ openerDomId: 'z-open-a-page', modalId: 'dom-modalA' }]);
  assert.equal(cycleBackA.unreachableParent, false);
  assert.deepEqual(cycleBackA.openChain, [
    { openerDomId: 'z-open-a-page', modalId: 'dom-modalA' },
    { openerDomId: 'm-open-b-from-a', modalId: 'dom-modalB' },
  ], 'A↔B 环路必须选页面级直达 A 的无环链，不能选到自身 opener');
});

test('复审 MEDIUM：D13 variant-action / logical-state 按 evidence.owner 隔离，页面动作不得替弹窗假绿', () => {
  const makeBytes = (rows) => {
    const body = { ruleVersion: OBLIGATIONS_RULE, obligations: rows };
    const source = { ...body, digest: sha256Hex(body) };
    const bytes = Buffer.from(JSON.stringify(source));
    return { bytes, meta: { digest: source.digest, version: source.ruleVersion, sha256: byteDigest(bytes) } };
  };
  const metaNodes = [
    { end: 'pc', scope: 'page', nodeId: 'open-modal', domId: 'dom-open-modal', role: 'btn', ancestors: [] },
    { end: 'pc', scope: 'modal:m1', nodeId: 'm1', domId: 'dom-m1', role: 'modal', ancestors: [] },
    { end: 'pc', scope: 'page', nodeId: 'dm', domId: 'dom-dm-page', role: 'dropmenu', ancestors: [] },
    { end: 'pc', scope: 'modal:m1', nodeId: 'dm', domId: 'dom-dm-modal', role: 'dropmenu', ancestors: ['m1'] },
    { end: 'pc', scope: 'component-set:set-1', nodeId: 'row-a', domId: 'leaf-dom-dm-page', role: 'btn', ancestors: [], panelState: { value: 'on' } },
    { end: 'pc', scope: 'component-set:set-1', nodeId: 'row-a', domId: 'leaf-dom-dm-modal', role: 'btn', ancestors: [] },
  ];
  const owner = { id: 'dm', scope: 'modal:m1' };
  const subject = { id: 'row-a', scope: 'component-set:set-1' };
  const variantRow = {
    id: 'variant-modal', basis: 'b1', status: 'determined', kind: 'variant-action', end: 'pc',
    subject, evidence: { owner }, contract: { action: { type: 'open-link', key: 'demo', url: 'https://assets.synthetic.io/a' } },
  };
  const vBytes = makeBytes([variantRow]);
  const vMeta = { obligations: vBytes.meta, nodes: metaNodes };
  const vConfig = {
    actions: {
      'dom-open-modal': { type: 'open-modal', targets: ['dom-m1'] },
      'leaf-dom-dm-page': { type: 'open-link', key: 'demo' },
    },
    links: { demo: 'https://assets.synthetic.io/a' },
  };
  const vBrowser = [{ status: 'pass', target: 'leaf-dom-dm-page:open-link' }];
  assert.equal(auditObligations(vBytes.bytes, vMeta, vConfig, vBrowser)[0].status, 'fail',
    '仅页面实例有动作时弹窗实例义务必须 fail');
  const vGoodConfig = { ...vConfig, actions: { ...vConfig.actions, 'leaf-dom-dm-modal': { type: 'open-link', key: 'demo' } } };
  const vGoodBrowser = [...vBrowser, { status: 'pass', target: 'leaf-dom-dm-modal:open-link' }];
  assert.equal(auditObligations(vBytes.bytes, vMeta, vGoodConfig, vGoodBrowser)[0].status, 'pass');

  const logicalRow = {
    id: 'logical-modal', basis: 'b2', status: 'determined', kind: 'logical-state', end: 'pc',
    subject, evidence: { owner }, contract: { logicalKey: 'on', activator: { kind: 'toggle', control: owner }, panel: subject },
  };
  const lBytes = makeBytes([logicalRow]);
  const lMeta = { obligations: lBytes.meta, nodes: metaNodes };
  assert.equal(auditObligations(lBytes.bytes, lMeta, vConfig, [])[0].status, 'fail',
    '仅页面实例有 panelState 时弹窗 logical-state 义务必须 fail');
  const lGoodNodes = metaNodes.map((node) => node.domId === 'leaf-dom-dm-modal' ? { ...node, panelState: { value: 'on' } } : node);
  assert.equal(auditObligations(lBytes.bytes, { ...lMeta, nodes: lGoodNodes }, vConfig, [])[0].status, 'pass');
});

// ── SC5：弹窗传递可达性与不可达父弹窗标记 ─────────────────────────────
function reachabilityFixture() {
  const modal = (id) => ({ role: 'modal', domId: 'dom-' + id, nodeId: id, end: 'pc' });
  const btn = (id, ancestors = []) => ({ role: 'btn', domId: id, nodeId: 'n-' + id, end: 'pc', ancestors, module: 'sec' });
  const meta = { nodes: [
    { role: 'sec', domId: 'sec', nodeId: 'sec', end: 'pc' },
    btn('openA'),
    btn('openB', ['modalA']),
    btn('openC', ['modalA', 'modalB']),
    btn('openX', ['modalZ']),
    btn('openY', ['modalX']),
    btn('closeB', ['modalA', 'modalB']),
    modal('modalA'), modal('modalB'), modal('modalC'), modal('modalX'), modal('modalY'), modal('modalZ'), modal('modalEn'),
  ] };
  const config = { language: 'cn', actions: {
    openA: { type: 'open-modal', targets: ['dom-modalA'], langTargets: { cn: 'dom-modalA', en: 'dom-modalEn' } },
    openB: { type: 'open-modal', targets: ['dom-modalB'] },
    openC: { type: 'open-modal', targets: ['dom-modalC'] },
    // modalZ 没有页面级入口：openX 位于不可达父 modalZ 内打开 modalX，
    // openY 位于 modalX 内打开 modalY，形成真实不可达父子链。
    openX: { type: 'open-modal', targets: ['dom-modalX'] },
    openY: { type: 'open-modal', targets: ['dom-modalY'] },
  } };
  return { meta, config };
}

test('SC5 传递可达集合与 unreachableParent：多层嵌套链可达，不可达父子链逐层标 n_a', async () => {
  const { meta, config } = reachabilityFixture();
  const reachable = reachableModalIds(meta, config, null, 'pc');
  assert.equal(reachable.has('dom-modalA'), true);
  assert.equal(reachable.has('dom-modalB'), true);
  assert.equal(reachable.has('dom-modalC'), true);
  assert.equal(reachable.has('dom-modalX'), false);
  assert.equal(reachable.has('dom-modalY'), false);
  assert.equal(reachable.has('dom-modalEn'), false, '外语分流 deferred 目标不得计入当前语言可达集');
  const plan = collectModalAcceptancePlan(meta, config);
  const rowA = plan.find((row) => row.openerDomId === 'openA' && row.modalId === 'dom-modalA');
  const rowB = plan.find((row) => row.openerDomId === 'openB');
  const rowC = plan.find((row) => row.openerDomId === 'openC');
  const rowX = plan.find((row) => row.openerDomId === 'openX');
  const rowY = plan.find((row) => row.openerDomId === 'openY');
  assert.equal(rowA.unreachableParent, false);
  assert.equal(rowB.unreachableParent, false);
  assert.equal(rowC.unreachableParent, false);
  assert.equal(rowX.unreachableParent, true);
  assert.equal(rowX.nestedParentDomId, 'dom-modalZ');
  assert.equal(rowY.unreachableParent, true);
  assert.equal(rowY.nestedParentDomId, 'dom-modalX');
  assert.deepEqual(rowC.openChain, [
    { openerDomId: 'openA', modalId: 'dom-modalA' },
    { openerDomId: 'openB', modalId: 'dom-modalB' },
  ]);
  const skipped = await probeModalEntry(null, rowY, meta, { width: 1280, height: 720 });
  assert.equal(skipped.skipped, true);
  assert.equal(skipped.reason, 'unreachable-parent');
  assert.deepEqual(judgeModalAcceptance(skipped), []);
});


// ── 一审新增：painted hot 矢量可见性、弹窗跨宿主隔离、不可达弹窗义务 n_a ──
test('一审 SC3：透明 hot 不进矢量清单；painted hot 保留并输出 inline-svg', () => {
  const rect = (x, y, w, h) => ({ x, y, w, h });
  const font = { sha256: '9'.repeat(64), faces: ['Face/400'], path: 'css/font/' + '9'.repeat(64) + '.woff2' };
  const screen = {
    id: 's1', role: 'sec', type: 'FRAME', name: 'sec/1', label: '1', status: 'determined', scope: 'page',
    parentId: null, box: rect(0, 0, 750, 1624), parentBox: rect(0, 0, 750, 1624), pageBox: rect(0, 0, 750, 1624), ancestorIds: [],
  };
  const hotBase = {
    role: 'hot', type: 'RECTANGLE', name: 'hot/视频播放区域', status: 'determined', scope: 'page',
    parentId: 's1', box: rect(100, 100, 640, 360), parentBox: rect(100, 100, 640, 360), pageBox: rect(100, 100, 640, 360),
    ancestorIds: ['s1'], action: { type: 'play-video', key: 'pv', targets: [] },
  };
  const clearHot = {
    ...hotBase, id: 'hot-clear',
    style: {
      fills: [{ type: 'SOLID', visible: true, opacity: 1, color: { r: 0, g: 0, b: 0, a: 0 } }],
      strokeWeight: 2, strokeColor: { r: 1, g: 1, b: 1, a: 0 },
    },
  };
  const paintedHot = {
    ...hotBase, id: 'hot-painted',
    style: {
      fills: [{ type: 'SOLID', visible: true, opacity: 1, color: { r: 0.19, g: 0.19, b: 0.19, a: 1 } }],
      strokeWeight: 1, strokeColor: { r: 1, g: 1, b: 1, a: 1 }, strokeAlign: 'INSIDE',
    },
  };
  const manifest = collectVectorManifest([screen, clearHot, paintedHot], { end: 'pc', language: 'cn' });
  assert.deepEqual(manifest.map((row) => row.nodeId), ['hot-painted'], '透明 hot 不得进入清单，painted hot 必须保留');
  assert.equal(manifest[0].nonempty, true);
  const inv = { nodes: [screen, clearHot, paintedHot], attachments: {}, fonts: { resources: { face: { digest: 'sha256:' + font.sha256, axes: { wght: { min: 100, max: 900 } } } } }, relations: [] };
  const built = buildPage({ baseLanguage: 'cn', ends: ['pc'], manifest: { fonts: [font], assets: [] }, pairing: {}, inventories: { pc: inv } });
  const row = (built.trace.vectorManifest ?? []).find((item) => item.nodeId === 'hot-painted');
  assert.ok(row, 'rendered vectorManifest 必须包含 painted hot');
  assert.equal(row.output, 'inline-svg');
  assert.equal(row.nonempty, true);
  assert.equal((built.trace.vectorManifest ?? []).some((item) => item.nodeId === 'hot-clear'), false);
  assert.match(built.files['cn.html'], /<svg class="art rect-art"/);
});

test('一审 SC4：跨两个无关弹窗的 indicator 不会错配彼此分页 switch，modal 义务 screen 归属宿主', () => {
  const scope = { scopeVersion: 'a'.repeat(64), fileVersion: '1', languages: ['cn'], baseLanguage: 'cn' };
  const modalScope = (id) => 'modal:' + id;
  const m1 = { id: 'm1', scope: modalScope('m1'), role: 'modal', status: 'determined', type: 'FRAME', parentId: null };
  const m2 = { id: 'm2', scope: modalScope('m2'), role: 'modal', status: 'determined', type: 'FRAME', parentId: null };
  const panel = (id, setId) => ({
    id, scope: 'component-set:' + setId, role: null, status: 'determined', type: 'COMPONENT', parentId: setId,
    name: 'Property 1=on',
  });
  const switchNode = (id, modalId, panelId, setId) => ({
    id, scope: modalScope(modalId), role: 'switch', status: 'determined', type: 'INSTANCE', parentId: modalId,
    ancestorIds: [modalId], pagination: { kind: 'panels', panels: [{ id: panelId, scope: 'component-set:' + setId }] },
  });
  const indicator = (id, modalId) => ({
    id, scope: modalScope(modalId), role: 'ind', status: 'determined', type: 'FRAME', parentId: modalId,
    ancestorIds: [modalId], indicatorMode: 'interactive',
  });
  const p1 = panel('panel1', 'set1');
  const p2 = panel('panel2', 'set2');
  const sw1 = switchNode('sw1', 'm1', 'panel1', 'set1');
  const sw2 = switchNode('sw2', 'm2', 'panel2', 'set2');
  const ind1 = indicator('ind1', 'm1');
  const ind2 = indicator('ind2', 'm2');
  const inventory = {
    nodes: [{ id: 'sec', scope: 'page', role: 'sec', label: '1', status: 'determined', type: 'FRAME', parentId: null }],
    relations: [],
    attachments: {
      modals: [
        { id: 'm1', nodes: [m1, sw1, ind1, p1] },
        { id: 'm2', nodes: [m2, sw2, ind2, p2] },
      ],
    },
  };
  const derived = deriveObligations({ scope, inventories: { pc: inventory }, config: {} });
  const indicatorRows = derived.obligations.filter((row) => row.kind === 'indicator');
  const ownersOf = (id) => indicatorRows.find((row) => row.subject.id === id)?.evidence.owners.map((ref) => ref.id).sort();
  assert.deepEqual(ownersOf('ind1'), ['sw1'], 'ind1 只能归属 modal:m1 的 switch');
  assert.deepEqual(ownersOf('ind2'), ['sw2'], 'ind2 只能归属 modal:m2 的 switch');
  assert.equal(indicatorRows.find((row) => row.subject.id === 'ind1')?.screen?.id, 'm1');
  assert.equal(indicatorRows.find((row) => row.subject.id === 'ind2')?.screen?.id, 'm2');
  const logicalRows = derived.obligations.filter((row) => row.kind === 'logical-state');
  assert.ok(logicalRows.some((row) => row.evidence.owner.id === 'sw1' && row.screen?.id === 'm1'));
  assert.ok(logicalRows.some((row) => row.evidence.owner.id === 'sw2' && row.screen?.id === 'm2'));
});

test('一审 SC4+SC5：不可达弹窗内义务统一 n_a（非空字符串 detail）并通过 checkSinglePageEntry', () => {
  const rows = [
    { id: 'logical:modal', basis: 'b1', status: 'determined', kind: 'logical-state', end: 'pc',
      subject: { id: 'panel1', scope: 'component-set:set1' },
      evidence: { owner: { id: 'dm1', scope: 'modal:m1' } },
      contract: { logicalKey: 'on', activator: { kind: 'toggle', control: { id: 'dm1', scope: 'modal:m1' } }, panel: { id: 'panel1', scope: 'component-set:set1' } } },
    { id: 'variant:modal', basis: 'b2', status: 'determined', kind: 'variant-action', end: 'pc',
      subject: { id: 'row-a', scope: 'component-set:set1' },
      evidence: { owner: { id: 'dm1', scope: 'modal:m1' } },
      contract: { action: { type: 'open-link', key: 'demo', url: 'https://assets.synthetic.io/a' } } },
  ];
  const body = { ruleVersion: OBLIGATIONS_RULE, obligations: rows };
  const source = { ...body, digest: sha256Hex(body) };
  const bytes = Buffer.from(JSON.stringify(source));
  const meta = {
    obligations: { digest: source.digest, version: source.ruleVersion, sha256: byteDigest(bytes) },
    nodes: [{ end: 'pc', role: 'modal', domId: 'dom-m1', nodeId: 'm1', scope: 'modal:m1' }],
  };
  const proof = auditObligations(bytes, meta, { language: 'cn', actions: {}, links: {} }, []);
  assert.equal(proof.length, 2);
  for (const row of proof) {
    assert.equal(row.status, 'n_a');
    assert.equal(typeof row.reason, 'string');
    assert.ok(row.reason.trim());
    assert.match(row.reason, /dom-m1/);
  }
  const fixtureProof = rows.map((row) => ({ id: row.id, basis: row.basis, status: 'n_a',
    reason: '所在弹层没有可达页面入口，义务不可达：m1', domIds: [], findings: [] }));
  const fx = buildAcceptanceFixture({ obligationRows: rows, obligationProof: fixtureProof });
  try {
    const out = checkSinglePageEntry(fx.stageRecord, {
      expectedStage: 'C', expectedOutputVersion: fx.checkVersion,
      pagePack: fx.pack, pageVersion: fx.pageVersion, scopeVersion: fx.scopeVersion,
    });
    assert.ok(out.ok, '不可达弹窗义务 n_a 必须通过正式验收：' + (out.reason ?? ''));
  } finally { rmSync(fx.root, { recursive: true, force: true }); }
});


test('二审 HIGH：可达弹窗内 switch（无 panelState）的 logical-state / variant-action 精确命中 panel-* 与 btn-*-panel-*', () => {
  const box = (x = 0, y = 0, width = 200, height = 100) => ({ x, y, width, height });
  const frame = (id, name, children = [], extra = {}) => ({
    id, name, type: 'FRAME', absoluteBoundingBox: extra.absoluteBoundingBox ?? box(), children, ...extra,
  });
  const btn = (id, name, bounds) => frame(id, name, [], { absoluteBoundingBox: bounds });
  const set = frame('20:1', 'switch/面板', [
    frame('20:2', 'Property 1=甲', [
      frame('20:4', 'grp/内容', [btn('20:5', 'btn/选项A@link=demo', box(10, 10, 100, 40))], { absoluteBoundingBox: box(0, 0, 180, 80) }),
    ], { absoluteBoundingBox: box(0, 0, 180, 80), type: 'COMPONENT', componentProperties: { 'Property 1': { value: '甲' } } }),
    frame('20:3', 'Property 1=乙', [
      frame('20:6', 'grp/内容', [btn('20:7', 'btn/选项B@link=demo', box(10, 10, 100, 40))], { absoluteBoundingBox: box(200, 0, 180, 80) }),
    ], { absoluteBoundingBox: box(200, 0, 180, 80), type: 'COMPONENT', componentProperties: { 'Property 1': { value: '乙' } } }),
  ], {
    type: 'COMPONENT_SET', absoluteBoundingBox: box(3000, 0, 400, 100),
    componentPropertyDefinitions: { 'Property 1': { type: 'VARIANT', defaultValue: '甲', variantOptions: ['甲', '乙'] } },
  });
  const sw = frame('30:1', 'switch/面板', [frame('30:2', 'grp/占位', [], { absoluteBoundingBox: box(20, 20, 100, 50) })],
    { type: 'INSTANCE', componentId: '20:2', absoluteBoundingBox: box(1500, 700, 180, 80) });
  const modal = frame('10:5', 'modal/说明', [sw], { absoluteBoundingBox: box(1500, 700, 400, 300) });
  const sec = frame('10:2', 'sec/1-首页', [btn('10:4', 'btn/打开@go=modal/说明', box(100, 100, 120, 40))],
    { absoluteBoundingBox: box(0, 0, 1920, 1080) });
  const page = frame('10:1', 'cn_pc', [sec, modal], { absoluteBoundingBox: box(0, 0, 1920, 1080) });
  const document = { id: '1:2', name: 'Canvas', type: 'CANVAS', children: [page, set] };
  const scope = { scopeVersion: 'a'.repeat(64), fileVersion: '1', languages: ['cn'], baseLanguage: 'cn' };
  const config = {
    links: { demo: { url: 'https://assets.synthetic.io/a' } },
    bindings: { 'node:30:1': { pagination: { kind: 'panels', panels: ['node:20:2', 'node:20:3'] } } },
  };
  const inventory = compileOnePage(document, { config });
  assert.equal(inventory.ok, true, JSON.stringify(inventory.issues));
  const obligations = deriveObligations({ scope, inventories: { pc: inventory }, config });
  const built = buildPage({ baseLanguage: 'cn', ends: ['pc'], manifest: { fonts: [], assets: [] }, pairing: {},
    inventories: { pc: inventory }, obligations });
  const metaNodes = built.trace.nodes;
  const panels = metaNodes.filter((row) => row.domId?.startsWith('panel-'));
  assert.equal(panels.length, 2, '弹窗内 switch 应产出两个 panel-* trace');
  assert.ok(panels.every((row) => !row.panelState), 'section=null 的弹窗面板不得写入 panelState（不污染 pixel-scope）');
  const switchTrace = metaNodes.find((row) => row.nodeId === '30:1');
  assert.ok(switchTrace?.domId, 'switch 宿主需有 trace domId');
  assert.ok(panels.every((row) => row.panelOwnerDomId === switchTrace.domId), 'panelTrace 必须写入 panelOwnerDomId');
  const controls = metaNodes.filter((row) => /btn-.*-panel-/.test(row.domId ?? ''));
  assert.equal(controls.length, 2, '面板内按钮 domId 应为 btn-*-panel-*');
  const builtConfig = JSON.parse(JSON.parse(built.files['js/config.js'].match(/JSON\.parse\((.*)\);/)[1]));
  assert.deepEqual([...builtConfig.bindings[switchTrace.domId].pagination.panels].sort(), panels.map((row) => row.domId).sort());
  const bytes = Buffer.from(JSON.stringify(obligations));
  const meta = { nodes: metaNodes, obligations: { digest: obligations.digest, version: obligations.ruleVersion, sha256: byteDigest(bytes) } };
  const runtime = [
    { check: 'D08', status: 'pass', target: switchTrace.domId + ':overlay', detail: { owner: switchTrace.domId } },
    ...controls.map((row) => ({ check: 'D08', status: 'pass', target: row.domId + ':open-link', detail: { actionId: row.domId } })),
  ];
  const audited = auditObligations(bytes, meta, builtConfig, runtime);
  const logical = audited.filter((row) => row.basis && obligations.obligations.find((item) => item.id === row.id)?.kind === 'logical-state');
  const variants = audited.filter((row) => obligations.obligations.find((item) => item.id === row.id)?.kind === 'variant-action');
  assert.equal(logical.length, 2);
  assert.ok(logical.every((row) => row.status === 'pass'), JSON.stringify(logical));
  assert.deepEqual(logical.flatMap((row) => row.domIds).sort(), panels.map((row) => row.domId).sort());
  assert.equal(variants.length, 2);
  assert.ok(variants.every((row) => row.status === 'pass'), JSON.stringify(variants));
  assert.deepEqual(variants.flatMap((row) => row.domIds).sort(), controls.map((row) => row.domId).sort());
  const withoutRuntime = auditObligations(bytes, meta, builtConfig, []);
  assert.ok(withoutRuntime.filter((row) => obligations.obligations.find((item) => item.id === row.id)?.kind === 'variant-action')
    .every((row) => row.status === 'fail'), '缺运行证据时 variant-action 必须 fail');
  const controlIds = new Set([...Object.keys(builtConfig.actions).filter((id) => id.includes('-panel-'))]);
  const missingActionConfig = {
    ...builtConfig,
    actions: Object.fromEntries(Object.entries(builtConfig.actions).filter(([id]) => !controlIds.has(id))),
  };
  const missingAction = auditObligations(bytes, meta, missingActionConfig, runtime);
  const missingVariants = missingAction.filter((row) => obligations.obligations.find((item) => item.id === row.id)?.kind === 'variant-action');
  assert.equal(missingVariants.length, 2);
  assert.ok(missingVariants.every((row) => row.status === 'fail'), '缺控件动作时 variant-action 必须 fail');
  const logicalMissingAction = missingAction.filter((row) => obligations.obligations.find((item) => item.id === row.id)?.kind === 'logical-state');
  assert.ok(logicalMissingAction.every((row) => row.status === 'pass'), '可达弹窗 logical-state 不依赖控件动作，保持 pass');
});
