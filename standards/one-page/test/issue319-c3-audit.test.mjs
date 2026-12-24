import assert from 'node:assert/strict';
import test from 'node:test';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { skipWithoutPlaywright } from './helpers/env.mjs';
import {
  auditOverlaySpace, hitTarget, interactionChecks, isTextInkOutside,
  judgeAdaptiveViewport, readAdaptiveInPage, readShapeStaticFacts,
  shapePanelRestoreTarget, shapeRuntimeGroups, shapeRuntimeVerdict,
} from '../src/c-check/browser-audit.mjs';
import { activateCarouselPanel, auditPaging, hasPagingResult } from '../src/c-check/pagination-audit.mjs';
import { runtime } from '../src/c-page-runtime.mjs';

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const baseConfig = (bindings, actions, links = {}) => ({ language: 'zh-CN', bindings, actions, components: {}, links });

async function carouselPage(page, { actions, panels, links = {} }) {
  await page.setContent('<style>div[data-carousel-item]{width:240px;height:80px}button{display:inline-block;width:52px;height:28px}</style>'
    + '<main data-device="pc"><section id="screen" data-screen="1" class="is-current"><div id="owner" data-carousel="demo"><div id="list">'
    + panels.map((panel, index) => '<div id="' + panel.id + '" data-carousel-item data-item-key="' + panel.id + '"'
      + (index === 0 ? '' : ' hidden inert') + '>' + panel.body + '</div>').join('')
    + '</div></div></section></main>');
  const config = baseConfig({
    owner: { pagination: { kind: 'cards', list: 'list', perPage: 1, panels: panels.map((panel) => panel.id) } },
  }, actions, links);
  await page.evaluate((value) => { window.OnePageConfig = value; }, config);
  await page.addScriptTag({ content: '(' + runtime.toString() + ')();' });
  return config;
}

const pagingActions = {
  'next-a': { type: 'next-page', targets: ['owner'] },
  'prev-a': { type: 'previous-page', targets: ['owner'] },
  'next-b': { type: 'next-page', targets: ['owner'] },
  'prev-b': { type: 'previous-page', targets: ['owner'] },
  'next-c': { type: 'next-page', targets: ['owner'] },
  'prev-c': { type: 'previous-page', targets: ['owner'] },
};

const pagingPanels = [
  { id: 'panel-a', body: '<button id="next-a" data-action type="button">N</button><button id="prev-a" data-action type="button">P</button>' },
  { id: 'panel-b', body: '<button id="next-b" data-action type="button">N</button><button id="prev-b" data-action type="button">P</button>' },
  { id: 'panel-c', body: '<button id="next-c" data-action type="button">N</button><button id="prev-c" data-action type="button">P</button>' },
];

const pagingMeta = (actionIds) => ({
  ends: ['pc'],
  tabBindings: [],
  nodes: [
    { end: 'pc', role: 'sec', nodeId: 'screen', domId: 'screen' },
    { end: 'pc', nodeId: 'owner', domId: 'owner', module: 'screen' },
    ...actionIds.map((id) => ({ end: 'pc', nodeId: id, domId: id, module: 'screen' })),
  ],
});

test('shape-coverage：隐藏轮播面板内原语初始隐藏、切面后可见才通过', { skip: skipWithoutPlaywright() }, async () => {
  const { browser } = await launchChromium();
  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
    const config = await carouselPage(page, {
      actions: {
        'next-a': { type: 'next-page', targets: ['owner'] },
        'next-b': { type: 'next-page', targets: ['owner'] },
        'next-c': { type: 'next-page', targets: ['owner'] },
      },
      panels: [
        { id: 'panel-a', body: '<button id="next-a" data-action type="button">N</button><span id="shape-a"><svg class="rect-art" width="20" height="20"></svg></span>' },
        { id: 'panel-b', body: '<button id="next-b" data-action type="button">N</button><span id="shape-b"><svg class="rect-art" width="20" height="20"></svg></span>' },
        { id: 'panel-c', body: '<button id="next-c" data-action type="button">N</button><span id="shape-c"><svg class="rect-art" width="20" height="20" style="visibility:hidden"></svg></span>' },
      ],
    });
    const staticFacts = await readShapeStaticFacts(page, ['shape-a', 'shape-b', 'shape-c']);
    const [shapeA, shapeB, shapeC] = staticFacts;
    assert.equal(shapeA.inHiddenPanel, false);
    assert.equal(shapeA.stateConsistent, true);
    assert.equal(shapeB.inHiddenPanel, true);
    assert.equal(shapeB.visible, false);
    assert.equal(shapeB.needsRuntime, true);
    assert.equal(shapeB.stateConsistent, true);
    assert.equal(shapeC.inHiddenPanel, true);
    assert.equal(shapeC.stateConsistent, true);

    assert.equal(await activateCarouselPanel(page, 'owner', 'panel-b', config, hitTarget), true);
    const ownState = await page.evaluate(() => {
      const visible = (id) => {
        const svg = document.querySelector('#' + id + ' svg');
        const box = svg?.getBoundingClientRect();
        return Boolean(svg && svg.checkVisibility({ visibilityProperty: true }) && (box.width > 0 || box.height > 0));
      };
      return { b: visible('shape-b'), c: visible('shape-c') };
    });
    assert.equal(ownState.b, true);
    assert.equal(ownState.c, false);
    assert.equal(await activateCarouselPanel(page, 'owner', 'panel-a', config, hitTarget), true);
    const afterRestore = await page.evaluate(() => {
      const svg = document.querySelector('#shape-b svg');
      const box = svg?.getBoundingClientRect();
      return Boolean(svg && svg.checkVisibility({ visibilityProperty: true }) && (box.width > 0 || box.height > 0));
    });
    assert.equal(afterRestore, false);

    const common = { opened: true, inInitial: true, flipped: true, panelActivated: true, panelRestored: true, hiddenAfterRestore: true };
    const pass = shapeRuntimeVerdict({ ...common, visibleAtT0: ownState.b, visibleInOwnState: true, hiddenInOtherStates: true });
    assert.equal(pass.pass, true);
    const stillHidden = shapeRuntimeVerdict({ ...common, visibleAtT0: ownState.c, visibleInOwnState: false, hiddenInOtherStates: true });
    assert.equal(stillHidden.pass, false);

    // 初始态错误可见（inert 面板可见原语，无 hidden 隐藏）：静态必须判不一致。
    await page.setContent('<main data-device="pc"><div id="panel-x" data-carousel-item inert>'
      + '<span id="shape-x"><svg class="rect-art" width="20" height="20"></svg></span></div></main>');
    const wrong = (await readShapeStaticFacts(page, ['shape-x']))[0];
    assert.equal(wrong.inHiddenPanel, true);
    assert.equal(wrong.visible, true);
    assert.equal(wrong.needsRuntime, true);
    assert.equal(wrong.stateConsistent, false);

    // HIGH-2：初始可见轮播面板内的隐藏弹层/变体面不得被归为隐藏面板，不会触发面板恢复误报。
    await page.setContent('<main data-device="pc"><section id="screen" data-screen="1" class="is-current">'
      + '<div id="owner" data-carousel="c"><div id="panel-live" data-carousel-item>'
      + '<div id="mini-overlay" data-overlay hidden><span id="shape-overlay"><svg class="rect-art" width="20" height="20"></svg></span></div>'
      + '<div id="variant-live" data-state="a"><div data-variant-value="b" hidden><span id="shape-face"><svg class="rect-art" width="20" height="20"></svg></span></div></div>'
      + '</div></div></section></main>');
    const groups = await page.evaluate(shapeRuntimeGroups, ['shape-overlay', 'shape-face']);
    const rows = groups.flatMap((group) => group.rows);
    for (const id of ['shape-overlay', 'shape-face']) {
      const row = rows.find((item) => item.domId === id);
      assert.equal(row?.panelId, null, id + ' 不应被判定为隐藏面板');
      assert.equal(row?.carouselOwnerId, null);
    }
    const [overlayFact, faceFact] = await readShapeStaticFacts(page, ['shape-overlay', 'shape-face']);
    assert.equal(overlayFact.inHiddenPanel, false);
    assert.equal(overlayFact.inHiddenOverlay, true);
    assert.equal(overlayFact.stateConsistent, true);
    assert.equal(faceFact.inHiddenPanel, false);
    assert.equal(faceFact.needsRuntime, true);

    // HIGH-2 回归 1：隐藏弹层内的初始可见面板不是隐藏面板（panelId 必须为 null）。
    await page.setContent('<main data-device="pc">'
      + '<div id="overlay-hidden" data-overlay hidden>'
      + '<div id="ov-panel" data-carousel-item><span id="shape-ov-panel"><svg class="rect-art" width="20" height="20"></svg></span></div>'
      + '<div id="ov-tabpanel" role="tabpanel"><span id="shape-ov-tab"><svg class="rect-art" width="20" height="20"></svg></span></div>'
      + '</div></main>');
    const hiddenOverlayGroups = await page.evaluate(shapeRuntimeGroups, ['shape-ov-panel', 'shape-ov-tab']);
    for (const row of hiddenOverlayGroups.flatMap((group) => group.rows)) {
      assert.equal(row.panelId, null, row.domId + ' 隐藏弹层内的可见面板不得判为隐藏面板');
      assert.equal(row.carouselOwnerId, null);
      assert.equal(row.tabPanelId, null);
    }
    // HIGH-2 回归 2：非当前屏 inert 内的初始可见面板也不是隐藏面板。
    await page.setContent('<main data-device="pc">'
      + '<section id="other-screen" data-screen="2" inert>'
      + '<div id="screen-panel" data-carousel-item><span id="shape-screen-panel"><svg class="rect-art" width="20" height="20"></svg></span></div>'
      + '<div id="screen-tabpanel" role="tabpanel"><span id="shape-screen-tab"><svg class="rect-art" width="20" height="20"></svg></span></div>'
      + '</section></main>');
    const otherScreenGroups = await page.evaluate(shapeRuntimeGroups, ['shape-screen-panel', 'shape-screen-tab']);
    for (const row of otherScreenGroups.flatMap((group) => group.rows)) {
      assert.equal(row.panelId, null, row.domId + ' 非当前屏 inert 内的可见面板不得判为隐藏面板');
      assert.equal(row.carouselOwnerId, null);
      assert.equal(row.tabPanelId, null);
    }
    // 正例：真正带 hidden/inert 的非初始面板仍正确赋 panelId 及归属。
    await page.setContent('<main data-device="pc">'
      + '<div id="owner" data-carousel="c">'
      + '<div id="real-hidden-panel" data-carousel-item hidden><span id="shape-real-panel"><svg class="rect-art" width="20" height="20"></svg></span></div>'
      + '</div>'
      + '<div id="real-hidden-tab" role="tabpanel" hidden><span id="shape-real-tab"><svg class="rect-art" width="20" height="20"></svg></span></div>'
      + '</main>');
    const positiveGroups = await page.evaluate(shapeRuntimeGroups, ['shape-real-panel', 'shape-real-tab']);
    const positiveRows = positiveGroups.flatMap((group) => group.rows);
    const realPanelRow = positiveRows.find((row) => row.domId === 'shape-real-panel');
    assert.equal(realPanelRow?.panelId, 'real-hidden-panel');
    assert.equal(realPanelRow?.carouselOwnerId, 'owner');
    const realTabRow = positiveRows.find((row) => row.domId === 'shape-real-tab');
    assert.equal(realTabRow?.panelId, 'real-hidden-tab');
    assert.equal(realTabRow?.tabPanelId, 'real-hidden-tab');

    // HIGH-2：多组 Tab 恢复时只在目标 tab 的同一 data-tab-group 里寻找初始可见面板，不跨组误选。
    await page.setContent('<main data-device="pc">'
      + '<button id="tab-b1" role="tab" data-tab-group="gb" data-content-key="b1" aria-controls="panel-b1">B</button>'
      + '<div id="panel-b1" role="tabpanel">B1</div>'
      + '<button id="tab-a1" role="tab" data-tab-group="ga" data-content-key="a1" aria-controls="panel-a1">A1</button>'
      + '<button id="tab-a2" role="tab" data-tab-group="ga" data-content-key="a2" aria-controls="panel-a2">A2</button>'
      + '<div id="panel-a1" role="tabpanel">A1</div>'
      + '<div id="panel-a2" role="tabpanel" hidden inert>A2</div></main>');
    const restore = await page.evaluate(shapePanelRestoreTarget,
      { targetEnd: 'pc', targetPanelId: 'panel-a2', carouselOwnerId: null, tabPanelId: 'panel-a2' });
    assert.deepEqual(restore, { kind: 'tab', panelId: 'panel-a1' });
  } finally { await browser.close(); }
});

test('pagination-audit：perPage>1 指示点按页下标激活面板，缺目标页指示点或面板不存在失败', { skip: skipWithoutPlaywright() }, async () => {
  const { browser } = await launchChromium();
  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
    const setup = async ({ withPageOne = true } = {}) => {
      const panels = ['panel-a', 'panel-b', 'panel-c', 'panel-d'];
      await page.setContent('<style>div[data-carousel-item]{width:240px;height:80px}button{display:inline-block;width:52px;height:28px}</style>'
        + '<main data-device="pc"><section id="screen" data-screen="1" class="is-current">'
        + '<div id="owner" data-carousel="cards"><div id="list">'
        + panels.map((id, index) => '<div id="' + id + '" data-carousel-item data-item-key="' + id + '"'
          + (index < 2 ? '' : ' hidden inert') + '>' + id + '</div>').join('')
        + '</div></div>'
        + '<div data-ind-for="owner">'
        + '<button type="button" data-carousel-target="owner" data-carousel-page="0">1</button>'
        + (withPageOne ? '<button type="button" data-carousel-target="owner" data-carousel-page="1">2</button>' : '')
        + '</div></section></main>');
      await page.evaluate(() => {
        document.addEventListener('click', (event) => {
          const button = event.target.closest('button[data-carousel-page]');
          if (!button) return;
          const pageIndex = Number(button.dataset.carouselPage);
          const items = [...document.querySelectorAll('#list > [data-carousel-item]')];
          items.forEach((item, position) => {
            const active = Math.floor(position / 2) === pageIndex;
            item.hidden = !active;
            item.inert = !active;
          });
        });
      });
      return baseConfig({ owner: { pagination: { kind: 'cards', list: 'list', perPage: 2, panels } } });
    };
    // 正例：4 个面板、perPage=2，点击页下标 1 的指示点后激活目标面板。
    const config = await setup();
    assert.equal(await activateCarouselPanel(page, 'owner', 'panel-c', config, hitTarget), true);
    const active = await page.evaluate(() => [...document.querySelectorAll('#list > [data-carousel-item]')]
      .filter((item) => item.checkVisibility() && !item.hidden).map((item) => item.id));
    assert.deepEqual(active, ['panel-c', 'panel-d']);
    // 负例 1：缺少目标页指示点且无翻页箭头时失败。
    const missingIndicator = await setup({ withPageOne: false });
    assert.equal(await activateCarouselPanel(page, 'owner', 'panel-c', missingIndicator, hitTarget), false);
    // 负例 2：目标面板不存在时失败。
    const absentPanel = await setup();
    assert.equal(await activateCarouselPanel(page, 'owner', 'panel-missing', absentPanel, hitTarget), false);
  } finally { await browser.close(); }
});

test('pagination-audit：面板内各自翻页按钮可从任意起点连续翻完，缺按钮或不切页严格失败', { skip: skipWithoutPlaywright() }, async () => {
  const { browser } = await launchChromium();
  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
    const config = await carouselPage(page, { actions: pagingActions, panels: pagingPanels });
    const meta = pagingMeta(Object.keys(pagingActions));
    // 先把面板停到非首面板，验证 auditPaging 会先回到 action 所在面板再开始。
    assert.equal(await activateCarouselPanel(page, 'owner', 'panel-c', config, hitTarget), true);
    const rows = [];
    await auditPaging(page, {
      meta, config, end: 'pc', sampleId: '@initial', enter: async () => {},
      hitTarget, add: (check, target, ok, detail) => rows.push({ check, target, status: ok ? 'pass' : 'fail', detail }),
    });
    for (const actionId of Object.keys(pagingActions)) {
      const scope = { end: 'pc', screen: 'screen', caseId: 'default', sampleId: '@initial', owner: 'owner', actionId };
      assert.equal(hasPagingResult(rows, scope), true, actionId + ' 应通过：' + JSON.stringify(rows.filter((row) => String(row.target).includes(actionId))));
    }
    assert.equal(rows.filter((row) => String(row.target).includes(':pagination-action')).length, Object.keys(pagingActions).length);

    // 反例 1：某一面板缺少可见的同类翻页按钮。
    const missing = await carouselPage(page, {
      actions: {
        'next-a': { type: 'next-page', targets: ['owner'] },
        'prev-b': { type: 'previous-page', targets: ['owner'] },
        'next-c': { type: 'next-page', targets: ['owner'] },
        'prev-c': { type: 'previous-page', targets: ['owner'] },
      },
      panels: [
        { id: 'panel-a', body: '<button id="next-a" data-action type="button">N</button>' },
        { id: 'panel-b', body: '<button id="prev-b" data-action type="button">P</button>' },
        { id: 'panel-c', body: '<button id="next-c" data-action type="button">N</button><button id="prev-c" data-action type="button">P</button>' },
      ],
    });
    const missingRows = [];
    await auditPaging(page, {
      meta: pagingMeta(['next-a', 'prev-b', 'next-c', 'prev-c']), config: missing, end: 'pc', sampleId: '@initial',
      enter: async () => {}, hitTarget, add: (check, target, ok, detail) => missingRows.push({ check, target, status: ok ? 'pass' : 'fail', detail }),
    });
    assert.equal(hasPagingResult(missingRows, { end: 'pc', screen: 'screen', caseId: 'default', sampleId: '@initial', owner: 'owner', actionId: 'next-a' }), false);
    assert.equal(missingRows.some((row) => String(row.target).includes('next-a:pagination-action') && row.status === 'fail'), true);

    // 反例 2：按钮可见但点击后没有切页。
    const stuck = await carouselPage(page, {
      actions: {
        'next-a': { type: 'next-page', targets: ['owner'] },
        'next-b': { type: 'next-page', targets: ['owner'] },
      },
      panels: [
        { id: 'panel-a', body: '<button id="next-a" data-action type="button">N</button>' },
        { id: 'panel-b', body: '<button id="next-b" type="button">N</button>' },
        { id: 'panel-c', body: '<span>empty</span>' },
      ],
    });
    const stuckRows = [];
    await auditPaging(page, {
      meta: pagingMeta(['next-a', 'next-b']), config: stuck, end: 'pc', sampleId: '@initial',
      enter: async () => {}, hitTarget, add: (check, target, ok, detail) => stuckRows.push({ check, target, status: ok ? 'pass' : 'fail', detail }),
    });
    assert.equal(hasPagingResult(stuckRows, { end: 'pc', screen: 'screen', caseId: 'default', sampleId: '@initial', owner: 'owner', actionId: 'next-a' }), false);
    assert.equal(stuckRows.some((row) => String(row.target).includes('next-a:pagination-action') && row.status === 'fail'), true);
  } finally { await browser.close(); }
});

test('interactionChecks：非首面板内动作经真实轮播激活后实测', { skip: skipWithoutPlaywright() }, async () => {
  const { browser } = await launchChromium();
  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
    const config = await carouselPage(page, {
      actions: {
        'next-a': { type: 'next-page', targets: ['owner'] },
        'next-b': { type: 'next-page', targets: ['owner'] },
        'next-c': { type: 'next-page', targets: ['owner'] },
        'act-4': { type: 'open-link', targets: [], key: 'k' },
      },
      panels: [
        { id: 'panel-1', body: '<button id="next-a" data-action type="button">N</button>' },
        { id: 'panel-2', body: '<button id="next-b" data-action type="button">N</button>' },
        { id: 'panel-3', body: '<button id="next-c" data-action type="button">N</button>' },
        { id: 'panel-4', body: '<button id="act-4" data-action type="button">Go</button>' },
      ],
      links: { k: 'https://example.invalid/target' },
    });
    await page.evaluate(() => {
      window.c3Opened = [];
      window.open = (url, target, features) => { window.c3Opened.push({ url, target, features }); return null; };
    });
    const meta = { nodes: [], tabBindings: [], obligations: {} };
    const rows = [];
    await interactionChecks(page, meta, 'pc', { domId: 'screen', nodeId: 'screen' }, config,
      (check, target, ok, detail) => rows.push({ check, target, ok, detail }));
    assert.equal(rows.some((row) => String(row.target).includes('carousel-activate') && !row.ok), false);
    const link = rows.find((row) => row.target === 'screen:link:act-4');
    assert.equal(link?.ok, true, JSON.stringify(link));
  } finally { await browser.close(); }
});

test('navigation-selection：优先认选中态叠加层，普通图标不再冒充选中态', { skip: skipWithoutPlaywright() }, async () => {
  const { browser } = await launchChromium();
  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
    const run = async ({ target, selectionVisible, peerCurrent, authored = false, plainIcon = false }) => {
      await page.setContent('<style>.authored-art{visibility:hidden}[data-nav-control][aria-current=true]>.authored-art{visibility:visible}</style>'
        + '<main data-device="pc">'
        + '<section id="s1" data-screen="1" class="is-current">'
        + '<button id="nav" data-nav-control data-action type="button"'
        + (target === 's1' ? ' class="is-selected" aria-current="true"' : '')
        + ' style="position:absolute;left:20px;top:20px;width:100px;height:40px">'
        + (plainIcon ? ''
          : authored
            ? '<div class="authored-art" style="width:16px;height:16px"><img src="' + PNG + '" style="width:16px;height:16px"></div>'
            : '<img class="nav-selection" src="' + PNG + '" style="width:16px;height:16px;'
              + (selectionVisible ? '' : 'visibility:hidden;') + '">')
        + '<img class="icon" src="' + PNG + '" style="width:16px;height:16px"></button>'
        + (peerCurrent ? '<button id="peer" data-nav-control aria-current="true" class="is-selected" type="button" style="width:60px;height:30px">peer</button>' : '')
        + '</section><section id="s2" data-screen="2" style="height:400px"></section></main>');
      await page.waitForFunction(() => [...document.images].every((image) => image.complete && image.naturalWidth > 0));
      const config = { language: 'zh-CN', bindings: {}, links: {}, components: {}, actions: { nav: { type: 'go-section', targets: [target] } } };
      const meta = { nodes: [], tabBindings: [], obligations: {} };
      const rows = [];
      await interactionChecks(page, meta, 'pc', { domId: 's1', nodeId: 's1' }, config,
        (check, rowTarget, ok) => rows.push({ check, target: rowTarget, ok }));
      return rows.find((row) => row.target === 'nav:navigation-selection:s1')?.ok;
    };
    // 非当前项：隐藏的选中态叠加层 + 常显普通图标 => 不应被图标误判成选中。
    assert.equal(await run({ target: 's2', selectionVisible: false, peerCurrent: true }), true);
    // 当前项：选中态叠加层隐藏 / 缺图 => 必须失败。
    assert.equal(await run({ target: 's1', selectionVisible: false, peerCurrent: false }), false);
    // 当前项且选中态叠加层真实可见 => 通过。
    assert.equal(await run({ target: 's1', selectionVisible: true, peerCurrent: false }), true);
    // 作者手绘选中态层（无 .nav-selection 标记，靠 aria-current 切换显隐）：非当前项不得被普通图标误判，当前项必须通过。
    assert.equal(await run({ target: 's2', authored: true, peerCurrent: true }), true);
    assert.equal(await run({ target: 's1', authored: true, peerCurrent: false }), true);
    // HIGH-1：无选中态标记、仅有常显普通图标且无 aria-current 显隐变化：非当前项通过，当前项必须失败。
    assert.equal(await run({ target: 's2', plainIcon: true, peerCurrent: true }), true);
    assert.equal(await run({ target: 's1', plainIcon: true, peerCurrent: false }), false);
  } finally { await browser.close(); }
});

test('overlay-space：纯展示下拉菜单无交互控件不误报，含按钮被压扁裁切仍失败', { skip: skipWithoutPlaywright() }, async () => {
  const { browser } = await launchChromium();
  try {
    const page = await browser.newPage({ viewport: { width: 1000, height: 500 } });
    await page.setContent('<div id="opener" style="position:absolute;left:20px;top:100px;width:100px;height:30px"></div>'
      + '<div id="menu" data-menu style="position:absolute;left:20px;top:130px;width:200px;height:80px;overflow:hidden;scrollbar-width:none">'
      + '<div style="height:60px">info</div></div>');
    const pure = await auditOverlaySpace(page.locator('#menu'), page.locator('#opener'));
    assert.equal(pure.ok, true, JSON.stringify(pure));
    assert.equal(pure.last, null);

    await page.setContent('<div id="opener" style="position:absolute;left:20px;top:100px;width:100px;height:30px"></div>'
      + '<div id="menu" data-menu style="position:absolute;left:20px;top:130px;width:200px;height:60px;overflow:hidden;scrollbar-width:none">'
      + '<button id="first" type="button" style="display:block;width:120px;height:30px">A</button>'
      + '<button id="last" type="button" style="display:block;width:120px;height:120px;margin-top:80px">B</button></div>');
    const clipped = await auditOverlaySpace(page.locator('#menu'), page.locator('#opener'));
    assert.equal(clipped.last, 'last');
    assert.equal(clipped.ok, false, JSON.stringify(clipped));

    // 负例 1：无交互控件的纯展示菜单内容溢出（fits:false）必须失败。
    await page.setContent('<div id="opener" style="position:absolute;left:20px;top:100px;width:100px;height:30px"></div>'
      + '<div id="menu" data-menu style="position:absolute;left:20px;top:130px;width:200px;height:60px;overflow:hidden;scrollbar-width:none">'
      + '<div style="height:500px">info</div></div>');
    const overflowMenu = await auditOverlaySpace(page.locator('#menu'), page.locator('#opener'));
    assert.equal(overflowMenu.fits, false, JSON.stringify(overflowMenu));
    assert.equal(overflowMenu.ok, false, JSON.stringify(overflowMenu));

    // 负例 2：无交互控件的弹窗内容溢出视口高度（fits:false）必须失败。
    await page.setContent(
      '<div id="opener" style="position:absolute;left:20px;top:100px;width:100px;height:30px"></div>'
      + '<div id="dialog" data-overlay-content style="position:absolute;left:20px;top:20px;width:300px;height:200px;overflow:hidden;scrollbar-width:none">'
      + '<div style="height:1200px">info</div></div>');
    const overflowDialog = await auditOverlaySpace(page.locator('#dialog'), page.locator('#opener'));
    assert.equal(overflowDialog.fits, false, JSON.stringify(overflowDialog));
    assert.equal(overflowDialog.ok, false, JSON.stringify(overflowDialog));
  } finally { await browser.close(); }
});

test('mobile:adaptive：无底部 rail 时底对齐元素不越视口通过，越底或有 rail 缺失/重叠失败', { skip: skipWithoutPlaywright() }, async () => {
  const { browser } = await launchChromium();
  try {
    const page = await browser.newPage({ viewport: { width: 375, height: 812 } });
    await page.setContent('<div data-device="mobile"><section id="s" data-screen="1" style="display:flex;flex-direction:column;height:800px">'
      + '<div id="top" data-slogan style="height:20px">A</div>'
      + '<div class="screen-content" style="display:flex;flex-direction:column;flex:1">'
      + '<div id="wrapped" style="align-self:end;height:30px">B</div></div></section></div>');
    const fact = await page.evaluate(readAdaptiveInPage, 'mobile');
    assert.ok(fact.slogans.some((row) => row.id === 'wrapped'));
    assert.ok(fact.slogans.some((row) => row.id === 'top'));

    const plan = { foreground: [], kv: [], slogans: [{ id: 'wrapped', screen: 's', railId: null }] };
    const actual = { width: 375, height: 812, foreground: [], kv: [], rails: [],
      slogans: [{ id: 'wrapped', top: 746, bottom: 776, screen: 's' }] };
    assert.deepEqual(judgeAdaptiveViewport(plan, actual), []);
    assert.ok(judgeAdaptiveViewport(plan, { ...actual, height: 770 }).includes('slogan-rail:wrapped'));

    const withRail = { ...plan, slogans: [{ id: 'wrapped', screen: 's', railId: 'rail-1' }] };
    assert.ok(judgeAdaptiveViewport(withRail, actual).includes('slogan:wrapped'));
    const rail = { id: 'rail-1', edge: 'bottom', screen: 's', left: 0, right: 375, top: 780, bottom: 812 };
    assert.deepEqual(judgeAdaptiveViewport(withRail, { ...actual, rails: [rail] }), []);
    assert.ok(judgeAdaptiveViewport(withRail, { ...actual, rails: [rail],
      slogans: [{ id: 'wrapped', top: 760, bottom: 790, screen: 's' }] }).includes('slogan-rail:wrapped'));
  } finally { await browser.close(); }
});

test('isTextInkOutside：CJK 行高容差放行，折行/字号错/横向越界严格拒绝', () => {
  // 单行与两行 CJK：46px 字号、120% 行高、元素盒高 55、墨迹高 66（上下伸 5.5px）。
  const box = [100, 200, 300, 255];
  assert.equal(isTextInkOutside([102, 194.5, 240, 260.5], box, { fontSize: 46, lineHeight: 55.2 }), false);
  const twoLineBox = [100, 200, 300, 310];
  assert.equal(isTextInkOutside([102, 194.4, 240, 315.6], twoLineBox, { fontSize: 46, lineHeight: 55.2 }), false);
  // 20px 字号、143.7% 行高、元素盒高 23.6、墨迹高 29。
  const small = [50, 100, 200, 123.6];
  assert.equal(isTextInkOutside([52, 97.3, 180, 126.3], small, { fontSize: 20, lineHeight: 28.74 }), false);
  // 意外折行：墨迹高度暴增超过一行高容差。
  assert.equal(isTextInkOutside([102, 170, 240, 291.2], box, { fontSize: 46, lineHeight: 55.2 }), true);
  // 字号翻倍：墨迹高度随字号翻倍，超出容差。
  assert.equal(isTextInkOutside([102, 170, 240, 302], box, { fontSize: 92, lineHeight: 110.4 }), true);
  // +13% 中等字号偏差：52px / inkH=75 / diff=20 也拒绝。
  assert.equal(isTextInkOutside([102, 190, 240, 265], box, { fontSize: 52, lineHeight: 62.4 }), true);
  // 纵向整体偏移 12px 超过单侧容差。
  assert.equal(isTextInkOutside([102, 206.5, 240, 272.5], box, { fontSize: 46, lineHeight: 55.2 }), true);
  // 横向越界 > 4px。
  assert.equal(isTextInkOutside([95, 202, 240, 253], box, { fontSize: 46, lineHeight: 55.2 }), true);
  assert.equal(isTextInkOutside([102, 202, 306, 253], box, { fontSize: 46, lineHeight: 55.2 }), true);
});

test('issue #322: ordinary D10 links probe past controls but fail behind decoration', { skip: skipWithoutPlaywright() }, async () => {
  const { browser } = await launchChromium();
  try {
    const page = await browser.newPage();
    const config = baseConfig({}, { target: { type: 'open-link', key: 'k', targets: [] } }, { k: 'https://example.invalid/target' });
    await page.setContent('<style>#target,#cover{position:absolute;top:60px;left:80px;width:160px;height:80px}'
      + '#cover{left:140px;width:40px}</style><main data-device="pc"><section id="screen" data-screen="1" class="is-current">'
      + '<button id="target" data-action>Go</button><button id="cover">Other</button></section></main>');
    await page.evaluate((value) => {
      window.OnePageConfig = value;
      window.c3Opened = [];
      window.open = (url, target, features) => { window.c3Opened.push({ url, target, features }); return null; };
    }, config);
    await page.addScriptTag({ content: '(' + runtime.toString() + ')();' });
    const audit = async () => {
      const rows = [];
      await interactionChecks(page, pagingMeta(['target']), 'pc', { domId: 'screen', nodeId: 'screen' }, config,
        (check, target, ok, detail) => {
          if (check === 'D10' && target === 'screen:link:target') rows.push({ ok, count: detail.count });
        });
      return rows;
    };
    assert.deepEqual(await audit(), [{ ok: true, count: 1 }]);
    await page.locator('#cover').evaluate((node) => { node.outerHTML = '<div id="cover"></div>'; });
    assert.deepEqual(await audit(), [{ ok: false, count: 0 }]);
  } finally { await browser.close(); }
});

test('issue #322: only D10 may probe around an independent control at center', { skip: skipWithoutPlaywright() }, async () => {
  const { browser } = await launchChromium();
  try {
    const page = await browser.newPage({ viewport: { width: 400, height: 300 } });
    const setup = (cover, targetAttrs = '') => page.setContent(
      '<style>button, #cover {position:absolute;left:80px;top:60px;width:160px;height:80px;border:0;padding:0}'
      + '#cover{left:140px;width:40px}span{display:block;height:100%}</style>'
      + '<section data-screen><div data-carousel-item><button id="target" ' + targetAttrs + '>target</button>'
      + cover + '</div></section>');
    const probe = () => hitTarget(page, '#target', { d10Link: true });
    await setup('');
    assert.deepEqual(await probe(), { x: 160, y: 100, hit: 'target', ok: true });
    await setup('<button id="cover"><span id="child"></span></button>');
    await page.evaluate(() => {
      window.clicked = [];
      document.addEventListener('click', (event) => window.clicked.push(event.target.id));
    });
    assert.deepEqual(await hitTarget(page, '#target'), { x: 160, y: 100, hit: 'child', ok: false });
    const hit = await probe();
    assert.deepEqual(hit, { x: 120, y: 100, hit: 'target', ok: true });
    await page.mouse.click(hit.x, hit.y);
    assert.deepEqual(await page.evaluate(() => window.clicked), ['target']);
    for (const cover of [
      '<div id="cover"></div>', '<div id="cover" data-action></div>',
      '<button id="cover" style="left:80px;width:160px"></button>',
      '<button id="cover" disabled></button>', '<button id="cover" aria-disabled="true"></button>',
      '<button id="cover" style="opacity:0"></button>', '<button id="cover" aria-hidden="true"></button>',
      '<div data-carousel-item><button id="cover"></button></div>',
      '<section data-screen><button id="cover"></button></section>',
    ]) {
      await setup(cover);
      assert.equal((await probe()).ok, false, cover);
    }
    for (const attrs of ['hidden', 'inert', 'style="opacity:0"', 'style="width:0"', 'style="left:-200px"']) {
      await setup('', attrs);
      assert.equal((await probe()).ok, false, attrs);
    }
  } finally { await browser.close(); }
});
