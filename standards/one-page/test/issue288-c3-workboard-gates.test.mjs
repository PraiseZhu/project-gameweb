import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collectVectorManifest } from '../src/c-page-render.mjs';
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
} from '../src/c-check/browser-audit.mjs';
import { auditSource } from '../src/c-check/source-audit.mjs';
import { endFile, PACK_FILES } from '../src/handoff-check.mjs';
import { deriveObligations, flattenedRef } from '../src/obligations.mjs';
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
        box: stage, parentBox: stage },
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
test('SC3 collectVectorManifest 排除 hot/ 热区与 ref/invisible/slice-child/fixed-asset-child', () => {
  const vector = (id, extra = {}) => ({
    id, type: 'VECTOR', scope: 'page', parentId: 'sec', visible: true,
    parentBox: { x: 0, y: 0, w: 24, h: 24 }, localSize: { w: 24, h: 24 },
    style: { fills: [{ type: 'SOLID', color: { r: 0, g: 0, b: 0 }, opacity: 1, visible: true }] },
    fillGeometry: [{ path: 'M0 0L24 0L24 24L0 24Z', windingRule: 'NONZERO' }],
    ...extra,
  });
  const nodes = [
    { id: 'sec', role: 'sec', scope: 'page', type: 'FRAME', parentBox: { x: 0, y: 0, w: 200, h: 200 } },
    vector('real'),
    vector('hot-zone', { role: 'hot' }),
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

// ── SC5：弹窗传递可达性与不可达父弹窗标记 ─────────────────────────────
function reachabilityFixture() {
  const modal = (id) => ({ role: 'modal', domId: 'dom-' + id, nodeId: id, end: 'pc' });
  const btn = (id, ancestors = []) => ({ role: 'btn', domId: id, nodeId: 'n-' + id, end: 'pc', ancestors, module: 'sec' });
  const meta = { nodes: [
    { role: 'sec', domId: 'sec', nodeId: 'sec', end: 'pc' },
    btn('openA'),
    btn('openB', ['modalA']),
    btn('openC', ['modalA', 'modalB']),
    btn('openX', ['modalX']),
    btn('openY', ['modalX', 'modalY']),
    btn('closeB', ['modalA', 'modalB']),
    modal('modalA'), modal('modalB'), modal('modalC'), modal('modalX'), modal('modalY'), modal('modalEn'),
  ] };
  const config = { language: 'cn', actions: {
    openA: { type: 'open-modal', targets: ['dom-modalA'], langTargets: { cn: 'dom-modalA', en: 'dom-modalEn' } },
    openB: { type: 'open-modal', targets: ['dom-modalB'] },
    openC: { type: 'open-modal', targets: ['dom-modalC'] },
    openX: { type: 'open-modal', targets: ['dom-modalX'] },
    openY: { type: 'open-modal', targets: ['dom-modalY'] },
  } };
  // 人为构造：不存在页面级触发器打开 modalX，因此 modalX / modalY 不可达。
  // 把 openX 放在不可达弹窗 modalZ 内，再让 modalX 由 modalZ 打开，形成不可达父链。
  meta.nodes.push(modal('modalZ'));
  meta.nodes.find((row) => row.domId === 'openX').ancestors = ['modalZ'];
  meta.nodes.push(btn('openZ', ['modalZ']));
  // 让 openZ 所在 modalZ 无页面入口：删除该 action，openX 仍由 modalZ 打开 modalX。
  delete config.actions.openX;
  config.actions.openX = { type: 'open-modal', targets: ['dom-modalX'] };
  config.actions.openY = { type: 'open-modal', targets: ['dom-modalY'] };
  return { meta, config };
}

test('SC5 传递可达集合与 unreachableParent：多层嵌套链可达，不可达父弹窗内触发器标 n_a', async () => {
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
  const rowY = plan.find((row) => row.openerDomId === 'openY');
  assert.equal(rowA.unreachableParent, false);
  assert.equal(rowB.unreachableParent, false);
  assert.equal(rowC.unreachableParent, false);
  assert.equal(rowY.unreachableParent, true);
  assert.equal(rowY.nestedParentDomId, 'dom-modalY');
  assert.deepEqual(rowC.openChain, [
    { openerDomId: 'openA', modalId: 'dom-modalA' },
    { openerDomId: 'openB', modalId: 'dom-modalB' },
  ]);
  const skipped = await probeModalEntry(null, rowY, meta, { width: 1280, height: 720 });
  assert.equal(skipped.skipped, true);
  assert.equal(skipped.reason, 'unreachable-parent');
  assert.deepEqual(judgeModalAcceptance(skipped), []);
});
