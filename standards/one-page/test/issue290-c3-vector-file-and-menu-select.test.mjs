import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { judgeVectorCoverage } from '../src/c-check/overlay-reference.mjs';
import { collectVectorFactsByModal, menuHitFindings, readVectorFacts } from '../src/c-check/browser-audit.mjs';
import { actionCoverageFindings, resolveActionHostModal } from '../src/c-check/index.mjs';
import { skipWithoutPlaywright } from './helpers/env.mjs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';

const VALID_PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
const VALID_PNG_DATA_URL = 'data:image/png;base64,' + VALID_PNG_BYTES.toString('base64');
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

test('SC1 Chromium：output=file、隐藏/惰性祖先面板、自身隐藏与 inline-svg 透明拦截', { skip: skipWithoutPlaywright() }, async () => {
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
            .box, img { width: 24px; height: 24px; display: block; }
          </style>
        </head>
        <body>
          <div id="screen-main" data-screen class="is-current">
            <div id="ok-host" class="box" data-vector-node="ok-file"><img class="art" src="${VALID_PNG_DATA_URL}" alt="" /></div>
            <div id="no-img-host" class="box" data-vector-node="no-img"><span>empty</span></div>
            <div id="empty-src-host" class="box" data-vector-node="empty-src"><img class="art" alt="" /></div>
            <div id="broken-host" class="box" data-vector-node="broken-src"><img class="art" src="${BROKEN_DATA_URL}" alt="" /></div>
            <div id="active-datasrc-host" class="box" data-vector-node="active-datasrc"><img class="art" data-src="${VALID_PNG_DATA_URL}" alt="" /></div>
            <div id="self-hidden-host" class="box" hidden data-vector-node="self-hidden"><img class="art" src="${VALID_PNG_DATA_URL}" alt="" /></div>
            <div id="svg-trans-host" class="box" data-vector-node="svg-trans"><svg class="vector-art" width="24" height="24"><path d="M0 0L24 24" fill="none" stroke="none"></path></svg></div>
            <div data-state="on">
              <div data-variant-value="off">
                <div id="dormant-datasrc" class="box" data-vector-node="dormant-datasrc"><img class="art" data-src="${VALID_PNG_DATA_URL}" alt="" /></div>
                <div id="dormant-broken" class="box" data-vector-node="dormant-broken"><img class="art" src="${BROKEN_DATA_URL}" alt="" /></div>
              </div>
            </div>
            <div role="tabpanel" hidden>
              <div id="hidden-tabpanel-datasrc" class="box" data-vector-node="hidden-tabpanel-datasrc"><img class="art" data-src="${VALID_PNG_DATA_URL}" alt="" /></div>
            </div>
            <div inert>
              <div id="inert-panel-datasrc" class="box" data-vector-node="inert-panel-datasrc"><img class="art" data-src="${VALID_PNG_DATA_URL}" alt="" /></div>
            </div>
            <div data-overlay data-menu hidden>
              <div id="hidden-menu-datasrc" class="box" data-vector-node="hidden-menu-datasrc"><img class="art" data-src="${VALID_PNG_DATA_URL}" alt="" /></div>
            </div>
          </div>
          <div id="parent-modal-closed" data-overlay hidden>
            <div id="child-modal-open" data-overlay>
              <div id="child-in-closed-parent" class="box" data-vector-node="child-in-closed-parent"><img class="art" src="${VALID_PNG_DATA_URL}" alt="" /></div>
            </div>
          </div>
          <div id="screen-other" data-screen>
            <div id="offscreen-datasrc" class="box" data-vector-node="offscreen-datasrc"><img class="art" data-src="${VALID_PNG_DATA_URL}" alt="" /></div>
          </div>
        </body>
      </html>
    `);

    const manifest = [
      { nodeId: 'ok-file', domId: 'ok-host', modalId: null, output: 'file', nonempty: true, position: { x: 0, y: 0, w: 24, h: 24 } },
      { nodeId: 'no-img', domId: 'no-img-host', modalId: null, output: 'file', nonempty: true, position: { x: 0, y: 0, w: 24, h: 24 } },
      { nodeId: 'empty-src', domId: 'empty-src-host', modalId: null, output: 'file', nonempty: true, position: { x: 0, y: 0, w: 24, h: 24 } },
      { nodeId: 'broken-src', domId: 'broken-host', modalId: null, output: 'file', nonempty: true, position: { x: 0, y: 0, w: 24, h: 24 } },
      { nodeId: 'active-datasrc', domId: 'active-datasrc-host', modalId: null, output: 'file', nonempty: true, position: { x: 0, y: 0, w: 24, h: 24 } },
      { nodeId: 'self-hidden', domId: 'self-hidden-host', modalId: null, output: 'file', nonempty: true, position: { x: 0, y: 0, w: 24, h: 24 } },
      { nodeId: 'svg-trans', domId: 'svg-trans-host', modalId: null, output: 'inline-svg', nonempty: true, position: { x: 0, y: 0, w: 24, h: 24 } },
      { nodeId: 'dormant-datasrc', domId: 'dormant-datasrc', modalId: null, output: 'file', nonempty: true, position: { x: 0, y: 0, w: 24, h: 24 } },
      { nodeId: 'dormant-broken', domId: 'dormant-broken', modalId: null, output: 'file', nonempty: true, position: { x: 0, y: 0, w: 24, h: 24 } },
      { nodeId: 'hidden-tabpanel-datasrc', domId: 'hidden-tabpanel-datasrc', modalId: null, output: 'file', nonempty: true, position: { x: 0, y: 0, w: 24, h: 24 } },
      { nodeId: 'inert-panel-datasrc', domId: 'inert-panel-datasrc', modalId: null, output: 'file', nonempty: true, position: { x: 0, y: 0, w: 24, h: 24 } },
      { nodeId: 'offscreen-datasrc', domId: 'offscreen-datasrc', modalId: null, output: 'file', nonempty: true, position: { x: 0, y: 0, w: 24, h: 24 } },
      { nodeId: 'hidden-menu-datasrc', domId: 'hidden-menu-datasrc', modalId: null, output: 'file', nonempty: true, position: { x: 0, y: 0, w: 24, h: 24 } },
      { nodeId: 'child-in-closed-parent', domId: 'child-in-closed-parent', modalId: 'child-modal-open', output: 'file', nonempty: true, position: { x: 0, y: 0, w: 24, h: 24 } },
    ];
    const facts = await readVectorFacts(page, manifest);
    const byId = Object.fromEntries(facts.map((row) => [row.nodeId, row]));
    assert.equal(byId['ok-file'].transparent, false);
    assert.equal(byId['ok-file'].visible, true);
    assert.equal(byId['no-img'].transparent, true);
    assert.equal(byId['empty-src'].transparent, true);
    assert.equal(byId['broken-src'].transparent, true);
    assert.equal(byId['active-datasrc'].transparent, true);
    assert.equal(byId['self-hidden'].hiddenAncestor, false);
    assert.equal(byId['self-hidden'].visible, false);
    assert.equal(byId['svg-trans'].transparent, true);
    assert.equal(byId['dormant-datasrc'].dormant, true);
    assert.equal(byId['dormant-datasrc'].transparent, false);
    assert.equal(byId['dormant-broken'].dormant, true);
    assert.equal(byId['dormant-broken'].transparent, true);
    assert.equal(byId['hidden-tabpanel-datasrc'].hiddenAncestor, true);
    assert.equal(byId['hidden-tabpanel-datasrc'].transparent, false);
    assert.equal(byId['inert-panel-datasrc'].hiddenAncestor, true);
    assert.equal(byId['inert-panel-datasrc'].transparent, false);
    assert.equal(byId['offscreen-datasrc'].offscreen, true);
    assert.equal(byId['offscreen-datasrc'].transparent, false);
    // 非激活下拉面板 [data-overlay][data-menu][hidden] 内合法 data-src 不误报。
    assert.equal(byId['hidden-menu-datasrc'].hiddenAncestor, true);
    assert.equal(byId['hidden-menu-datasrc'].dormant, true);
    assert.equal(byId['hidden-menu-datasrc'].transparent, false);
    // 隐藏父弹层内的已展开子弹层绝不假绿，必须报错。
    assert.equal(byId['child-in-closed-parent'].hiddenAncestor, false);
    assert.equal(byId['child-in-closed-parent'].dormant, false);
    assert.equal(byId['child-in-closed-parent'].opened, true);
    assert.equal(byId['child-in-closed-parent'].visible, false);

    // 隐藏祖先面板里的合法未水合图不得误报 :transparent / :hidden；自身 hidden 与父层未开子弹层仍必红。
    assert.deepEqual(judgeVectorCoverage(
      [manifest[9], manifest[10], manifest[12]],
      [byId['hidden-tabpanel-datasrc'], byId['inert-panel-datasrc'], byId['hidden-menu-datasrc']],
    ), []);
    assert.deepEqual(judgeVectorCoverage([manifest[5]], [byId['self-hidden']]), ['self-hidden:hidden']);
    assert.deepEqual(judgeVectorCoverage([manifest[13]], [byId['child-in-closed-parent']]), ['child-in-closed-parent:hidden']);
    await context.close();
  } finally {
    await browser.close();
  }
});

test('SC1 Chromium：collectVectorFactsByModal 编排页面水合、平级/嵌套链、未知 modalId fail-closed', { skip: skipWithoutPlaywright() }, async () => {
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
            .box, img { width: 24px; height: 24px; display: block; }
          </style>
        </head>
        <body>
          <div id="screen-main" data-screen class="is-current">
            <div id="page-lazy" class="box" data-vector-node="page-lazy"><img class="art" data-src="${VALID_PNG_DATA_URL}" alt="" /></div>
          </div>
          <div id="dom-modal-a" data-overlay hidden>
            <div id="art-a" class="box" data-vector-node="art-a"><img class="art" data-src="${VALID_PNG_DATA_URL}" alt="" /></div>
          </div>
          <div id="dom-modal-b" data-overlay hidden>
            <div id="art-b" class="box" data-vector-node="art-b"><img class="art" src="${VALID_PNG_DATA_URL}" alt="" /></div>
            <div id="dom-modal-child" data-overlay hidden>
              <div id="art-child" class="box" data-vector-node="art-child"><img class="art" src="${VALID_PNG_DATA_URL}" alt="" /></div>
            </div>
          </div>
          <div id="dom-modal-stuck" data-overlay hidden>
            <div id="art-stuck" class="box" data-vector-node="art-stuck"><img class="art" data-src="${VALID_PNG_DATA_URL}" alt="" /></div>
          </div>
          <script>
            window.__openEvents = [];
            window.addEventListener('onepage-load-images', () => {
              for (const img of document.querySelectorAll('img[data-src]')) {
                if (img.closest('[hidden],[inert]')) continue;
                img.src = img.dataset.src;
                img.removeAttribute('data-src');
              }
            });
            window.addEventListener('onepage-audit-open-overlay', (event) => {
              const detail = typeof event.detail === 'object' ? event.detail : { overlayId: event.detail };
              window.__openEvents.push(detail);
              // 模拟某弹层未能真正打开（仍保持 hidden）。
              if (detail.overlayId === 'dom-modal-stuck') return;
              const keep = new Set([detail.overlayId, ...(detail.chain || [])]);
              for (const el of document.querySelectorAll('[data-overlay]')) {
                el.hidden = !keep.has(el.id);
              }
            });
          </script>
        </body>
      </html>
    `);

    const meta = {
      nodes: [
        { end: 'pc', nodeId: 'figma-modal-a', domId: 'dom-modal-a', role: 'modal', ancestors: [] },
        { end: 'pc', nodeId: 'figma-modal-b', domId: 'dom-modal-b', role: 'modal', ancestors: [] },
        { end: 'pc', nodeId: 'figma-modal-child', domId: 'dom-modal-child', role: 'modal', ancestors: ['figma-modal-b'] },
        { end: 'pc', nodeId: 'figma-modal-stuck', domId: 'dom-modal-stuck', role: 'modal', ancestors: [] },
        { end: 'pc', nodeId: 'figma-modal-ghost', domId: 'dom-modal-ghost', role: 'modal', ancestors: [] },
        { end: 'pc', nodeId: 'page-lazy', domId: 'page-lazy', role: 'img', ancestors: [] },
        { end: 'pc', nodeId: 'art-a', domId: 'art-a', role: 'img', ancestors: ['figma-modal-a'] },
        { end: 'pc', nodeId: 'art-b', domId: 'art-b', role: 'img', ancestors: ['figma-modal-b'] },
        { end: 'pc', nodeId: 'art-child', domId: 'art-child', role: 'img', ancestors: ['figma-modal-b', 'figma-modal-child'] },
        { end: 'pc', nodeId: 'art-stuck', domId: 'art-stuck', role: 'img', ancestors: ['figma-modal-stuck'] },
        { end: 'pc', nodeId: 'art-ghost', domId: 'art-ghost', role: 'img', ancestors: ['figma-modal-ghost'] },
      ],
    };
    const endManifest = [
      { nodeId: 'page-lazy', modalId: null, output: 'file', nonempty: true, position: { x: 0, y: 0, w: 24, h: 24 } },
      { nodeId: 'art-a', modalId: 'figma-modal-a', output: 'file', nonempty: true, position: { x: 0, y: 0, w: 24, h: 24 } },
      { nodeId: 'art-b', modalId: 'figma-modal-b', output: 'file', nonempty: true, position: { x: 0, y: 0, w: 24, h: 24 } },
      { nodeId: 'art-child', modalId: 'figma-modal-child', output: 'file', nonempty: true, position: { x: 0, y: 0, w: 24, h: 24 } },
      { nodeId: 'art-stuck', modalId: 'figma-modal-stuck', output: 'file', nonempty: true, position: { x: 0, y: 0, w: 24, h: 24 } },
      { nodeId: 'art-ghost', modalId: 'figma-modal-ghost', output: 'file', nonempty: true, position: { x: 0, y: 0, w: 24, h: 24 } },
      { nodeId: 'art-unknown', modalId: 'figma-modal-missing', output: 'file', nonempty: true, position: { x: 0, y: 0, w: 24, h: 24 } },
    ];

    const facts = await collectVectorFactsByModal(page, endManifest, meta, 'pc');
    const openEvents = await page.evaluate(() => window.__openEvents);
    assert.deepEqual(openEvents, [
      { overlayId: 'dom-modal-a' },
      { overlayId: 'dom-modal-b' },
      { overlayId: 'dom-modal-child', chain: ['dom-modal-b'] },
      { overlayId: 'dom-modal-stuck' },
      { overlayId: 'dom-modal-ghost' },
    ]);
    const failures = judgeVectorCoverage(endManifest, facts);
    assert.deepEqual(failures, ['art-stuck:missing-dom', 'art-ghost:missing-dom', 'art-unknown:missing-dom']);
    await context.close();
  } finally {
    await browser.close();
  }
});

test('SC1 Chromium：loading=lazy 视口外延迟图片切 eager 后成功与超时判定', { skip: skipWithoutPlaywright() }, async () => {
  const server = createServer((req, res) => {
    if (req.url === '/slow-ok.png') {
      setTimeout(() => {
        res.writeHead(200, { 'Content-Type': 'image/png' });
        res.end(VALID_PNG_BYTES);
      }, 60);
      return;
    }
    if (req.url === '/hang.png') {
      // 故意不返回，验证 timeoutMs 超时 fail-closed。
      setTimeout(() => { try { res.destroy(); } catch {} }, 500);
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const { browser } = await launchChromium(null, { headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 800, height: 600 } });
    const page = await context.newPage();
    await page.setContent(`
      <!doctype html>
      <html>
        <head><style>.spacer { height: 2400px; } .box, img { width: 24px; height: 24px; display: block; }</style></head>
        <body>
          <div class="spacer"></div>
          <div id="lazy-ok" class="box" data-vector-node="lazy-ok"><img class="art" loading="lazy" src="http://127.0.0.1:${port}/slow-ok.png" alt="" /></div>
          <div id="lazy-timeout" class="box" data-vector-node="lazy-timeout"><img class="art" loading="lazy" src="http://127.0.0.1:${port}/hang.png" alt="" /></div>
        </body>
      </html>
    `);
    const manifest = [
      { nodeId: 'lazy-ok', domId: 'lazy-ok', modalId: null, output: 'file', nonempty: true, position: { x: 0, y: 0, w: 24, h: 24 } },
      { nodeId: 'lazy-timeout', domId: 'lazy-timeout', modalId: null, output: 'file', nonempty: true, position: { x: 0, y: 0, w: 24, h: 24 } },
    ];
    const facts = await readVectorFacts(page, manifest, { timeoutMs: 150 });
    const byId = Object.fromEntries(facts.map((row) => [row.nodeId, row]));
    assert.equal(byId['lazy-ok'].transparent, false);
    assert.equal(byId['lazy-timeout'].transparent, true);
    await context.close();
  } finally {
    await browser.close();
    server.close();
  }
});

test('SC2 纯 JS：menuHitFindings + actionCoverageFindings 串联覆盖通过、失败与早失败路径', () => {
  const menu = {
    id: 'dropmenu-region',
    toggleId: 'dropmenu-region-toggle',
    items: [
      { id: 'dropmenu-region-opt-1', action: { type: 'menu-select', key: 'A' } },
      { id: 'dropmenu-region-opt-2', action: { type: 'menu-select', key: 'B' } },
    ],
  };
  const meta = {
    nodes: [
      { end: 'pc', nodeId: 'dm', domId: 'dropmenu-region', role: 'dropmenu', ancestors: [] },
      { end: 'pc', nodeId: 'opt-1', domId: 'dropmenu-region-opt-1', role: 'btn', ancestors: [] },
      { end: 'pc', nodeId: 'opt-2', domId: 'dropmenu-region-opt-2', role: 'btn', ancestors: [] },
    ],
  };
  const config = {
    actions: {
      'dropmenu-region-toggle': { type: 'toggle-menu', targets: ['dropmenu-region-expanded'] },
      'dropmenu-region-opt-1': { type: 'menu-select', value: 'A', targets: ['region-label'] },
      'dropmenu-region-opt-2': { type: 'menu-select', value: 'B', targets: ['region-label'] },
    },
  };

  // 1. 全绿路径
  const okFindings = menuHitFindings([menu], {
    problems: [],
    expectedMenus: 1,
    checkedMenus: 1,
    expectedItems: 2,
    checkedItems: 2,
    menuSelects: [
      { id: 'dropmenu-region-opt-1', ok: true },
      { id: 'dropmenu-region-opt-2', ok: true },
    ],
  }, '1920x1080');
  assert.deepEqual(actionCoverageFindings(meta, config, okFindings), []);
  assert.ok(okFindings.some((row) => row.target === '1920x1080:dropmenu-region-opt-1:menu-select' && row.status === 'pass'));

  // 2. 单项 menu-select 失败：压掉该项假绿 :menu-item，保留同菜单 toggle 与另一正常项，不叠报 not_run。
  const oneFailFindings = menuHitFindings([menu], {
    problems: ['menu-select:dropmenu-region-opt-2:{"ok":false}'],
    expectedMenus: 1,
    checkedMenus: 1,
    expectedItems: 2,
    checkedItems: 2,
    menuSelects: [
      { id: 'dropmenu-region-opt-1', ok: true },
      { id: 'dropmenu-region-opt-2', ok: false },
    ],
  }, '1920x1080');
  assert.ok(oneFailFindings.some((row) => row.target === '1920x1080:dropmenu-region-toggle:menu-toggle' && row.status === 'pass'));
  assert.ok(oneFailFindings.some((row) => row.target === '1920x1080:dropmenu-region-opt-1:menu-item' && row.status === 'pass'));
  assert.equal(oneFailFindings.some((row) => row.target === '1920x1080:dropmenu-region-opt-2:menu-item'), false);
  assert.ok(oneFailFindings.some((row) => row.target === '1920x1080:dropmenu-region-opt-2:menu-select' && row.status === 'fail'));
  assert.deepEqual(actionCoverageFindings(meta, config, oneFailFindings), []);

  // 3. 早失败路径（menu-missing / menu-closed / menu-hit / menu-action）：menuSelects 缺失仍显式发 :menu-select fail 且不叠报 not_run。
  for (const problem of [
    'menu-missing:dropmenu-region',
    'menu-closed:dropmenu-region',
    'menu-hit:dropmenu-region-opt-2',
    'menu-action:dropmenu-region-opt-2:expected:menu-select:B:actual:open-link:',
  ]) {
    const earlyFindings = menuHitFindings([menu], {
      problems: [problem],
      expectedMenus: 1,
      checkedMenus: problem.startsWith('menu-missing:') || problem.startsWith('menu-closed:') ? 0 : 1,
      expectedItems: 2,
      checkedItems: 0,
      menuSelects: [],
    }, '1920x1080');
    const selectFail = earlyFindings.find((row) => row.target === '1920x1080:dropmenu-region-opt-2:menu-select');
    assert.ok(selectFail && selectFail.status === 'fail' && selectFail.detail?.actionId === 'dropmenu-region-opt-2', problem);
    assert.equal(earlyFindings.some((row) => row.target === '1920x1080:dropmenu-region-opt-2:menu-item'), false, problem);
    const cov = actionCoverageFindings(meta, config, earlyFindings);
    assert.equal(cov.some((row) => row.target === 'dropmenu-region-opt-2:action'), false, problem);
  }

  // 4. menu-clip（菜单级或单项级）与 menuSelects ok:true 并存时，不得输出假绿 :menu-select pass。
  for (const clipProblem of ['menu-clip:dropmenu-region', 'menu-clip:dropmenu-region-opt-2']) {
    const clipFindings = menuHitFindings([menu], {
      problems: [clipProblem],
      expectedMenus: 1,
      checkedMenus: 1,
      expectedItems: 2,
      checkedItems: 2,
      menuSelects: [
        { id: 'dropmenu-region-opt-1', ok: true },
        { id: 'dropmenu-region-opt-2', ok: true },
      ],
    }, '1920x1080');
    const selectRow = clipFindings.find((row) => row.target === '1920x1080:dropmenu-region-opt-2:menu-select');
    assert.ok(selectRow && selectRow.status === 'fail', clipProblem);
    assert.equal(selectRow.detail?.actionId, 'dropmenu-region-opt-2', clipProblem);
    assert.ok(selectRow.detail?.problems?.includes(clipProblem), clipProblem);
    const cov = actionCoverageFindings(meta, config, clipFindings);
    assert.equal(cov.some((row) => row.target === 'dropmenu-region-opt-2:action'), false, clipProblem);
  }
});

test('SC3 纯 JS：scope modal、跨端隔离、同端同名 nodeId 消歧与环路保护', () => {
  const meta = {
    nodes: [
      { end: 'pc', nodeId: 'sec-1', domId: 'pc-sec-1', role: 'sec', ancestors: [] },
      { end: 'pc', nodeId: 'modal-hidden', domId: 'pc-modal-hidden', role: 'modal', ancestors: ['sec-1'] },
      { end: 'pc', nodeId: 'modal-open', domId: 'pc-modal-open', role: 'modal', ancestors: ['sec-1'] },
      { end: 'mobile', nodeId: 'modal-hidden', domId: 'm-modal-hidden', role: 'modal', ancestors: [] },
      { end: 'pc', nodeId: 'open-btn', domId: 'pc-btn-open', role: 'btn', ancestors: ['sec-1'] },
      { end: 'pc', nodeId: 'dm-hidden', domId: 'dropmenu-hidden', role: 'dropmenu', ancestors: ['modal-hidden'] },
      { end: 'pc', nodeId: 'dm-open', domId: 'dropmenu-open', role: 'dropmenu', ancestors: ['modal-open'] },
      // 同端多 scope 共享同名 nodeId：页面实例 + 不可达 modal 实例共存。
      { end: 'pc', nodeId: 'shared-dm', domId: 'page-shared-dm', role: 'dropmenu', scope: 'page', ancestors: ['sec-1'] },
      { end: 'pc', nodeId: 'shared-dm', domId: 'modal-shared-dm', role: 'dropmenu', scope: 'modal:modal-hidden', ancestors: ['modal-hidden'] },
      // 1) scope: 'modal:<id>' 独立解析。
      { end: 'pc', nodeId: 'scope-only', domId: 'scope-only', role: 'btn', scope: 'modal:modal-hidden', ancestors: [] },
      // 2) mobile 端同 nodeId：不能借用 pc 端的 modal-hidden 或 open-modal。
      { end: 'mobile', nodeId: 'm-btn', domId: 'm-btn', role: 'btn', scope: 'modal:modal-hidden', ancestors: [] },
      // 3) 靠无歧义 domId 指针精确指向页面实例 -> 必须判 not_run，绝不误判 n_a。
      { end: 'pc', nodeId: 'opt-page-opener', domId: 'opt-page-opener', role: 'btn', ancestors: [], hiddenOverlay: { ownerNodeId: 'shared-dm', opener: 'page-shared-dm-toggle' } },
      { end: 'pc', nodeId: 'opt-page-panel', domId: 'opt-page-panel', role: 'btn', ancestors: [], panelOwnerDomId: 'page-shared-dm', hiddenOverlay: { ownerNodeId: 'shared-dm' } },
      // 4) 靠无歧义 domId 指针（含真实渲染形态 <dropmenuDomId>-expanded，不放 opener）指向不可达 modal 实例 -> n_a。
      { end: 'pc', nodeId: 'opt-modal-container', domId: 'opt-modal-container', role: 'btn', ancestors: [], hiddenOverlay: { container: 'modal-shared-dm-expanded' } },
      { end: 'pc', nodeId: 'opt-page-container', domId: 'opt-page-container', role: 'btn', ancestors: [], hiddenOverlay: { container: 'page-shared-dm-expanded', ownerNodeId: 'shared-dm' } },
      { end: 'pc', nodeId: 'opt-hidden-owner', domId: 'opt-hidden-owner', role: 'btn', ancestors: [], hiddenOverlay: { ownerNodeId: 'dm-hidden' } },
      // 5) 多候选裸 ownerNodeId 无法唯一确定 -> 保守返回 null -> not_run。
      { end: 'pc', nodeId: 'opt-ambiguous', domId: 'opt-ambiguous', role: 'btn', scope: 'component-set:1', ancestors: [], hiddenOverlay: { ownerNodeId: 'shared-dm' } },
      // 6) 位于可达弹层内 -> not_run。
      { end: 'pc', nodeId: 'opt-open-owner', domId: 'opt-open-owner', role: 'btn', ancestors: [], hiddenOverlay: { ownerNodeId: 'dm-open' } },
      // 7) 环路保护。
      { end: 'pc', nodeId: 'cycle-a', domId: 'cycle-a', role: 'btn', ancestors: [], hiddenOverlay: { ownerNodeId: 'cycle-b' } },
      { end: 'pc', nodeId: 'cycle-b', domId: 'cycle-b', role: 'btn', ancestors: [], hiddenOverlay: { ownerNodeId: 'cycle-a' } },
    ],
  };
  const config = {
    actions: {
      'pc-btn-open': { type: 'open-modal', targets: ['pc-modal-open'] },
      'scope-only': { type: 'open-link', targets: [] },
      'm-btn': { type: 'open-link', targets: [] },
      'opt-page-opener': { type: 'menu-select', value: 'P1', targets: ['label'] },
      'opt-page-panel': { type: 'menu-select', value: 'P2', targets: ['label'] },
      'opt-modal-container': { type: 'menu-select', value: 'M1', targets: ['label'] },
      'opt-page-container': { type: 'menu-select', value: 'P3', targets: ['label'] },
      'opt-hidden-owner': { type: 'menu-select', value: 'M2', targets: ['label'] },
      'opt-ambiguous': { type: 'menu-select', value: 'A1', targets: ['label'] },
      'opt-open-owner': { type: 'menu-select', value: 'O1', targets: ['label'] },
      'cycle-a': { type: 'open-link', targets: [] },
    },
  };

  assert.equal(resolveActionHostModal(meta, 'scope-only')?.domId, 'pc-modal-hidden');
  assert.equal(resolveActionHostModal(meta, 'm-btn')?.domId, 'm-modal-hidden');
  assert.equal(resolveActionHostModal(meta, 'opt-page-opener'), null);
  assert.equal(resolveActionHostModal(meta, 'opt-page-panel'), null);
  assert.equal(resolveActionHostModal(meta, 'opt-modal-container')?.domId, 'pc-modal-hidden');
  assert.equal(resolveActionHostModal(meta, 'opt-page-container'), null);
  assert.equal(resolveActionHostModal(meta, 'opt-hidden-owner')?.domId, 'pc-modal-hidden');
  assert.equal(resolveActionHostModal(meta, 'opt-ambiguous'), null);
  assert.equal(resolveActionHostModal(meta, 'opt-open-owner')?.domId, 'pc-modal-open');
  assert.equal(resolveActionHostModal(meta, 'cycle-a'), null);

  const findings = actionCoverageFindings(meta, config, [
    { check: 'D08', target: 'pc-btn-open:action', status: 'pass', detail: { actionId: 'pc-btn-open' } },
  ]);
  const byTarget = Object.fromEntries(findings.map((row) => [row.target, row]));
  for (const id of ['scope-only', 'm-btn', 'opt-modal-container', 'opt-hidden-owner']) {
    assert.equal(byTarget[id + ':action'].status, 'n_a', id);
    assert.equal(typeof byTarget[id + ':action'].detail, 'string', id);
    assert.ok(byTarget[id + ':action'].detail.length > 0, id);
  }
  for (const id of ['opt-page-opener', 'opt-page-panel', 'opt-page-container', 'opt-ambiguous', 'opt-open-owner', 'cycle-a']) {
    assert.equal(byTarget[id + ':action'].status, 'not_run', id);
  }
});
