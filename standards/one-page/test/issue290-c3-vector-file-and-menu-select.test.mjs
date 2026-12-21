import assert from 'node:assert/strict';
import { test } from 'node:test';
import { judgeVectorCoverage } from '../src/c-check/overlay-reference.mjs';
import { readVectorFacts } from '../src/c-check/browser-audit.mjs';
import { actionCoverageFindings, resolveActionHostModal } from '../src/c-check/index.mjs';
import { skipWithoutPlaywright } from './helpers/env.mjs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';

const VALID_PNG_DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const BROKEN_DATA_URL = 'data:image/png;base64,invalid-png-bytes';

test('SC1 纯 JS：judgeVectorCoverage 按 modalId 精确匹配并兼容缺省 modalId', () => {
  const manifest = [
    { nodeId: 'shared-art', domId: 'art-a', modalId: 'modal-a', nonempty: true, output: 'file', position: { x: 0, y: 0, w: 10, h: 10 } },
    { nodeId: 'shared-art', domId: 'art-b', modalId: 'modal-b', nonempty: true, output: 'file', position: { x: 0, y: 0, w: 10, h: 10 } },
  ];
  const facts = [
    { nodeId: 'shared-art', domId: 'art-a', modalId: 'modal-a', present: true, transparent: false, visible: true, dormant: false, opened: true, offscreen: false },
    { nodeId: 'shared-art', domId: 'art-b', modalId: 'modal-b', present: true, transparent: true, visible: true, dormant: false, opened: true, offscreen: false },
  ];
  assert.deepEqual(judgeVectorCoverage(manifest, facts), ['shared-art:transparent']);

  // 兼容旧测试：fact 未提供 modalId 时仍可匹配。
  assert.deepEqual(judgeVectorCoverage([manifest[0]], [
    { nodeId: 'shared-art', domId: 'art-a', present: true, transparent: false, visible: true, dormant: false, opened: true, offscreen: false },
  ]), []);
});

test('SC1 Chromium：output=file 图片与多弹层逐个开启态实测、inline-svg 透明拦截', { skip: skipWithoutPlaywright() }, async () => {
  const { browser } = await launchChromium(null, { headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 800, height: 600 } });
    const page = await context.newPage();
    await page.setContent(`
      <!doctype html>
      <html>
        <head>
          <style>
            [hidden] { display: none !important; }
            .box { width: 24px; height: 24px; display: block; }
            img { width: 24px; height: 24px; display: block; }
          </style>
        </head>
        <body>
          <div id="screen-main" data-screen class="is-current">
            <div id="ok-host" class="box" data-vector-node="ok-file"><img class="art" src="${VALID_PNG_DATA_URL}" alt="" /></div>
            <div id="no-img-host" class="box" data-vector-node="no-img"><span>empty</span></div>
            <div id="empty-src-host" class="box" data-vector-node="empty-src"><img class="art" alt="" /></div>
            <div id="broken-host" class="box" data-vector-node="broken-src"><img class="art" src="${BROKEN_DATA_URL}" alt="" /></div>
            <div id="active-datasrc-host" class="box" data-vector-node="active-datasrc"><img class="art" data-src="${VALID_PNG_DATA_URL}" alt="" /></div>
            <div id="svg-trans-host" class="box" data-vector-node="svg-trans"><svg class="vector-art" width="24" height="24"><path d="M0 0L24 24" fill="none" stroke="none"></path></svg></div>
            <div data-state="on">
              <div data-variant-value="off">
                <div id="dormant-datasrc" class="box" data-vector-node="dormant-datasrc"><img class="art" data-src="${VALID_PNG_DATA_URL}" alt="" /></div>
                <div id="dormant-broken" class="box" data-vector-node="dormant-broken"><img class="art" src="${BROKEN_DATA_URL}" alt="" /></div>
              </div>
            </div>
          </div>
          <div id="screen-other" data-screen>
            <div id="offscreen-datasrc" class="box" data-vector-node="offscreen-datasrc"><img class="art" data-src="${VALID_PNG_DATA_URL}" alt="" /></div>
          </div>
          <div id="modal-a" data-overlay hidden>
            <div id="modal-a-art" class="box" data-vector-node="modal-a-art"><img class="art" src="${VALID_PNG_DATA_URL}" alt="" /></div>
          </div>
          <div id="modal-b" data-overlay hidden>
            <div id="modal-b-art" class="box" data-vector-node="modal-b-art"><img class="art" src="${VALID_PNG_DATA_URL}" alt="" /></div>
          </div>
          <script>
            window.addEventListener('onepage-audit-open-overlay', (event) => {
              const id = typeof event.detail === 'object' ? event.detail.overlayId : event.detail;
              for (const el of document.querySelectorAll('[data-overlay]')) el.hidden = el.id !== id;
            });
          </script>
        </body>
      </html>
    `);

    const manifest = [
      { nodeId: 'ok-file', domId: 'ok-host', modalId: null, output: 'file', nonempty: true, position: { x: 0, y: 0, w: 24, h: 24 } },
      { nodeId: 'no-img', domId: 'no-img-host', modalId: null, output: 'file', nonempty: true, position: { x: 0, y: 0, w: 24, h: 24 } },
      { nodeId: 'empty-src', domId: 'empty-src-host', modalId: null, output: 'file', nonempty: true, position: { x: 0, y: 0, w: 24, h: 24 } },
      { nodeId: 'broken-src', domId: 'broken-host', modalId: null, output: 'file', nonempty: true, position: { x: 0, y: 0, w: 24, h: 24 } },
      { nodeId: 'active-datasrc', domId: 'active-datasrc-host', modalId: null, output: 'file', nonempty: true, position: { x: 0, y: 0, w: 24, h: 24 } },
      { nodeId: 'svg-trans', domId: 'svg-trans-host', modalId: null, output: 'inline-svg', nonempty: true, position: { x: 0, y: 0, w: 24, h: 24 } },
      { nodeId: 'dormant-datasrc', domId: 'dormant-datasrc', modalId: null, output: 'file', nonempty: true, position: { x: 0, y: 0, w: 24, h: 24 } },
      { nodeId: 'dormant-broken', domId: 'dormant-broken', modalId: null, output: 'file', nonempty: true, position: { x: 0, y: 0, w: 24, h: 24 } },
      { nodeId: 'offscreen-datasrc', domId: 'offscreen-datasrc', modalId: null, output: 'file', nonempty: true, position: { x: 0, y: 0, w: 24, h: 24 } },
    ];
    const facts = await readVectorFacts(page, manifest);
    const byId = Object.fromEntries(facts.map((row) => [row.nodeId, row]));
    assert.equal(byId['ok-file'].transparent, false);
    assert.equal(byId['ok-file'].visible, true);
    assert.equal(byId['no-img'].transparent, true);
    assert.equal(byId['empty-src'].transparent, true);
    assert.equal(byId['broken-src'].transparent, true);
    assert.equal(byId['active-datasrc'].transparent, true);
    assert.equal(byId['svg-trans'].transparent, true);
    assert.equal(byId['dormant-datasrc'].dormant, true);
    assert.equal(byId['dormant-datasrc'].transparent, false);
    assert.equal(byId['dormant-broken'].dormant, true);
    assert.equal(byId['dormant-broken'].transparent, true);
    assert.equal(byId['offscreen-datasrc'].offscreen, true);
    assert.equal(byId['offscreen-datasrc'].transparent, false);

    // 模拟单弹层模型下逐个打开弹层并立即实测。
    const modalManifest = [
      { nodeId: 'modal-a-art', domId: 'modal-a-art', modalId: 'modal-a', output: 'file', nonempty: true, position: { x: 0, y: 0, w: 24, h: 24 } },
      { nodeId: 'modal-b-art', domId: 'modal-b-art', modalId: 'modal-b', output: 'file', nonempty: true, position: { x: 0, y: 0, w: 24, h: 24 } },
    ];
    const modalFacts = [];
    for (const modalId of ['modal-a', 'modal-b']) {
      await page.evaluate((id) => window.dispatchEvent(new CustomEvent('onepage-audit-open-overlay', { detail: { overlayId: id } })), modalId);
      modalFacts.push(...await readVectorFacts(page, modalManifest.filter((row) => row.modalId === modalId)));
    }
    assert.deepEqual(modalFacts.map((row) => row.opened), [true, true]);
    assert.deepEqual(modalFacts.map((row) => row.transparent), [false, false]);
    assert.deepEqual(judgeVectorCoverage(modalManifest, modalFacts), []);
    await context.close();
  } finally {
    await browser.close();
  }
});

test('SC2 纯 JS：menu-select 纳入支持动作且通过/失败都不叠报 not_run', () => {
  const meta = {
    nodes: [
      { end: 'pc', nodeId: 'opt-1', domId: 'dropmenu-region-opt-1', role: 'btn', ancestors: [] },
      { end: 'pc', nodeId: 'opt-2', domId: 'dropmenu-region-opt-2', role: 'btn', ancestors: [] },
    ],
  };
  const config = {
    actions: {
      'dropmenu-region-opt-1': { type: 'menu-select', value: 'A', targets: ['region-label'] },
      'dropmenu-region-opt-2': { type: 'menu-select', value: 'B', targets: ['region-label'] },
    },
  };
  const coveredFindings = [
    { check: 'D08', target: '1920x1080:dropmenu-region-opt-1:menu-select', status: 'pass', detail: { actionId: 'dropmenu-region-opt-1', ok: true } },
    { check: 'D08', target: '1920x1080:dropmenu-region-opt-2:menu-select', status: 'fail', detail: { actionId: 'dropmenu-region-opt-2', ok: false } },
  ];
  assert.deepEqual(actionCoverageFindings(meta, config, coveredFindings), []);

  const missingFindings = actionCoverageFindings(meta, config, []);
  assert.equal(missingFindings.length, 2);
  assert.ok(missingFindings.every((row) => row.status === 'not_run' && row.detail.includes('menu-select')));
});

test('SC3 纯 JS：组件集展开控件通过 hiddenOverlay/panelOwnerDomId/opener 追溯弹层宿主并支持环路保护', () => {
  const meta = {
    nodes: [
      { end: 'pc', nodeId: 'sec-1', domId: 'sec-1', role: 'sec', ancestors: [] },
      { end: 'pc', nodeId: 'modal-hidden', domId: 'modal-hidden', role: 'modal', ancestors: ['sec-1'] },
      { end: 'pc', nodeId: 'modal-open', domId: 'modal-open', role: 'modal', ancestors: ['sec-1'] },
      { end: 'pc', nodeId: 'open-btn', domId: 'btn-open', role: 'btn', ancestors: ['sec-1'] },
      { end: 'pc', nodeId: 'dm-hidden', domId: 'dropmenu-hidden', role: 'dropmenu', ancestors: ['modal-hidden'] },
      { end: 'pc', nodeId: 'dm-open', domId: 'dropmenu-open', role: 'dropmenu', ancestors: ['modal-open'] },
      // 组件集展开控件：ancestors 不含 modal，靠 hiddenOverlay.ownerNodeId 指向弹层内 dropmenu。
      { end: 'pc', nodeId: 'opt-hidden-owner', domId: 'opt-hidden-owner', role: 'btn', ancestors: [], hiddenOverlay: { ownerNodeId: 'dm-hidden' } },
      // 靠 panelOwnerDomId 指向弹层内 dropmenu。
      { end: 'pc', nodeId: 'opt-hidden-panel', domId: 'opt-hidden-panel', role: 'btn', ancestors: [], panelOwnerDomId: 'dropmenu-hidden' },
      // 靠 hiddenOverlay.opener（带 -toggle 后缀）指向弹层内 dropmenu。
      { end: 'pc', nodeId: 'opt-hidden-opener', domId: 'opt-hidden-opener', role: 'btn', ancestors: [], hiddenOverlay: { opener: 'dropmenu-hidden-toggle' } },
      // 同结构但位于可达弹层内。
      { end: 'pc', nodeId: 'opt-open-owner', domId: 'opt-open-owner', role: 'btn', ancestors: [], hiddenOverlay: { ownerNodeId: 'dm-open' } },
      // 环路保护测试。
      { end: 'pc', nodeId: 'cycle-a', domId: 'cycle-a', role: 'btn', ancestors: [], hiddenOverlay: { ownerNodeId: 'cycle-b' } },
      { end: 'pc', nodeId: 'cycle-b', domId: 'cycle-b', role: 'btn', ancestors: [], hiddenOverlay: { ownerNodeId: 'cycle-a' } },
    ],
  };
  const config = {
    actions: {
      'btn-open': { type: 'open-modal', targets: ['modal-open'] },
      'opt-hidden-owner': { type: 'menu-select', value: 'X', targets: ['label'] },
      'opt-hidden-panel': { type: 'menu-select', value: 'Y', targets: ['label'] },
      'opt-hidden-opener': { type: 'menu-select', value: 'Z', targets: ['label'] },
      'opt-open-owner': { type: 'menu-select', value: 'W', targets: ['label'] },
      'cycle-a': { type: 'open-link', targets: [] },
    },
  };
  assert.equal(resolveActionHostModal(meta, 'opt-hidden-owner')?.domId, 'modal-hidden');
  assert.equal(resolveActionHostModal(meta, 'opt-hidden-panel')?.domId, 'modal-hidden');
  assert.equal(resolveActionHostModal(meta, 'opt-hidden-opener')?.domId, 'modal-hidden');
  assert.equal(resolveActionHostModal(meta, 'opt-open-owner')?.domId, 'modal-open');
  assert.equal(resolveActionHostModal(meta, 'cycle-a'), null);

  const findings = actionCoverageFindings(meta, config, [
    { check: 'D08', target: 'btn-open:action', status: 'pass', detail: { actionId: 'btn-open' } },
  ]);
  const byTarget = Object.fromEntries(findings.map((row) => [row.target, row]));
  for (const id of ['opt-hidden-owner', 'opt-hidden-panel', 'opt-hidden-opener']) {
    assert.equal(byTarget[id + ':action'].status, 'n_a');
    assert.equal(typeof byTarget[id + ':action'].detail, 'string');
    assert.ok(byTarget[id + ':action'].detail.length > 0);
  }
  assert.equal(byTarget['opt-open-owner:action'].status, 'not_run');
  assert.equal(byTarget['cycle-a:action'].status, 'not_run');
});
