import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildPage } from '../src/c-page-render.mjs';
import { skipWithoutPlaywright } from './helpers/env.mjs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';

// issue #318: synthetic fixtures only. No real projects, paths, Figma ids, or business names.

const box = (x = 0, y = 0, w = 100, h = 100) => ({ x, y, w, h });
const pageRef = (id) => ({ id, scope: 'page' });
const setScope = 'component-set:cs-1';
const link = (tail) => ({ type: 'open-link', url: 'https://demo.public/' + tail });

function makeFixture({ variants = ['a', 'b'], indicator = true, controls = false, bottomBtn = false, hostBox = box(0, 0, 400, 400), bottomBox = box(80, 80, 140, 80), panelImage = false, overlapPeerBtn = false, wrapInGrp = false, panelSwitch = true, variantScroll = false, lateInteractive = false, tabBound = false, bottomAtSection = false, skippedWrapper = false, panelDataLink = false, lateOverlap = null,
  nestedImage = false, indicatorY = null, fullImage = false, childLink = false } = {}) {
  const secBox = box(0, 0, 750, 1600);
  const section = {
    id: 'sec-1', scope: 'page', type: 'FRAME', role: 'sec', label: '1', name: 'sec/1', status: 'determined',
    parentId: null, ancestorIds: [], box: secBox, parentBox: secBox, pageBox: secBox,
  };
  const panels = variants.map((value) => ({ id: 'var-cs-1-' + value, scope: setScope }));
  const hostParent = skippedWrapper ? 'wrap-skip-1' : (wrapInGrp ? 'grp-1' : 'sec-1');
  const hostAncestors = skippedWrapper ? ['sec-1', 'wrap-skip-1'] : (wrapInGrp ? ['sec-1', 'grp-1'] : ['sec-1']);
  const bottomParent = (bottomAtSection || skippedWrapper) ? 'sec-1' : hostParent;
  const bottomAncestors = bottomParent === 'sec-1' ? ['sec-1'] : hostAncestors;
  const host = {
    id: 'sw-1', scope: 'page', type: 'INSTANCE', role: 'switch', name: 'switch/demo', status: 'determined',
    parentId: hostParent, ancestorIds: hostAncestors, box: hostBox, parentBox: hostBox, pageBox: hostBox,
    ...(panelSwitch ? { pagination: { kind: 'panels', panels } } : {}),
    layout: { layoutPositioning: 'ABSOLUTE' },
  };
  const nodes = [section];
  const assets = [];
  const tabDeclarations = [];
  let bottom = null;
  if (bottomBtn) {
    const b = bottomBox;
    bottom = {
      id: 'bottom-btn', scope: 'page', type: 'FRAME', role: 'btn', name: 'btn/demo', status: 'determined',
      parentId: bottomParent, ancestorIds: bottomAncestors, box: b, parentBox: b, pageBox: b,
      action: link('bottom'), layout: { layoutPositioning: 'ABSOLUTE' },
    };
    if (bottomParent === 'sec-1') nodes.push(bottom);
  }
  if (wrapInGrp) {
    nodes.push({
      id: 'grp-1', scope: 'page', type: 'FRAME', role: 'grp', name: 'grp/demo', status: 'determined',
      parentId: 'sec-1', ancestorIds: ['sec-1'], box: hostBox, parentBox: hostBox, pageBox: hostBox,
      layout: { layoutPositioning: 'ABSOLUTE' },
    });
  }
  if (skippedWrapper) {
    nodes.push({
      id: 'wrap-skip-1', scope: 'page', type: 'FRAME', name: 'wrap/skip', status: 'skipped', why: 'art-fragment',
      parentId: 'sec-1', ancestorIds: ['sec-1'], box: hostBox, parentBox: hostBox, pageBox: hostBox,
    });
  }
  if (bottom && bottomParent !== 'sec-1') nodes.push(bottom);
  nodes.push(host);

  const relations = panelSwitch ? [
    { kind: 'instance-uses-variant', status: 'determined', from: pageRef('sw-1'), to: { id: 'var-cs-1-' + variants[0], scope: setScope, componentSetId: 'cs-1' } },
    ...panels.map((panel) => ({ kind: 'component-set-has-variant', status: 'determined', from: { id: 'cs-1', scope: setScope }, to: panel })),
  ] : [];
  if (indicator && variants.length > 1) {
    variants.forEach((_, index) => {
      const id = 'page-ind-' + (index + 1);
      const b = box(0, 0, 20, 20);
      nodes.push({
        id, scope: 'page', type: 'FRAME', role: 'ind', name: 'ind/page-' + index, status: 'determined',
        parentId: 'sw-1', ancestorIds: ['sec-1', 'sw-1'], box: b, parentBox: b, pageBox: b,
      });
      relations.push({ kind: 'ind', status: 'determined', from: pageRef(id), to: pageRef('sw-1') });
    });
  }

  const variantRoots = [];
  const indicatorRows = [];
  for (const value of variants) {
    const rootId = 'var-cs-1-' + value;
    const rootBox = box(0, 0, hostBox.w, hostBox.h);
    const root = {
      id: rootId, scope: setScope, type: 'COMPONENT', ...(variantScroll ? { role: 'scroll' } : {}), name: 'State=' + value, parentId: 'cs-1',
      ancestorIds: ['cs-1'], status: 'determined', box: rootBox, parentBox: rootBox, pageBox: rootBox,
    };
    const variantNodes = [root];
    const addChild = (child) => {
      const full = {
        scope: setScope, parentId: rootId, ancestorIds: ['cs-1', rootId], status: 'determined',
        layout: { layoutPositioning: 'ABSOLUTE' }, ...child,
      };
      variantNodes.push(full);
      return full;
    };
    if (indicator) {
      ['1', '2'].forEach((segment, index) => {
        const id = 'ind-' + value + '-' + segment;
        const selected = variants.length === 1 && index === 0;
        const b = box((indicatorY == null ? 0 : hostBox.w / 2 - 90) + index * 100, indicatorY ?? 0, 80, 40);
        addChild({
          id, role: 'ind', type: selected ? 'VECTOR' : 'FRAME', name: selected ? 'ind-selected' : 'ind-idle-' + index,
          box: b, parentBox: b, pageBox: b,
        });
        indicatorRows.push({
          end: 'mobile', kind: 'indicator', status: 'determined', subject: { id, scope: setScope },
          contract: { owner: pageRef('sw-1'), mode: 'interactive' },
        });
      });
    }
    if (controls) {
      const specs = [
        ['ctrl-btn-' + value, { role: 'btn', name: 'btn/demo', type: 'FRAME', action: link('btn') }],
        ['ctrl-hot-' + value, { role: 'hot', name: 'hot/demo', type: 'FRAME', action: link('hot') }],
        ['ctrl-tab-' + value, { role: 'tab', name: 'tab/demo', type: 'FRAME', action: link('tab') }],
        ['ctrl-drop-' + value, { role: 'dropmenu', name: 'dropmenu/demo', type: 'FRAME', action: link('drop') }],
        ['ctrl-scroll-' + value, { role: 'scroll', name: 'scroll/demo', type: 'FRAME' }],
        ['ctrl-input-' + value, { role: 'copy', name: 'copy/input', type: 'TEXT', text: { characters: '' }, input: { kind: 'email' } }],
      ];
      specs.forEach(([id, extra], index) => {
        const b = box(0, 60 + index * 50, 120, 40);
        addChild({ id, box: b, parentBox: b, pageBox: b, ...extra });
      });
    }
    let imageBox = null;
    if (panelImage) {
      imageBox = fullImage ? rootBox : box(Math.max(0, (hostBox.w - 200) / 2), Math.max(0, (hostBox.h - 200) / 2), 200, 200);
      const id = 'panel-image-' + value;
      const wrapper = 'image-wrapper-' + value;
      if (nestedImage) {
        addChild({ id: wrapper, role: 'img', type: 'FRAME', name: 'img/wrapper',
          box: imageBox, parentBox: imageBox, pageBox: imageBox });
        assets.push({ end: 'mobile', nodeId: wrapper, path: 'assets/wrapper-' + value + '.webp',
          box: imageBox, width: imageBox.w, height: imageBox.h });
      }
      addChild({
        id, role: 'img', type: 'RECTANGLE', name: 'img/demo',
        box: imageBox, parentBox: imageBox, pageBox: imageBox,
        ...(nestedImage && { parentId: wrapper, ancestorIds: ['cs-1', rootId, wrapper],
          parentBox: box(0, 0, imageBox.w, imageBox.h) }),
      });
      assets.push({
        end: 'mobile', nodeId: id, path: 'assets/demo-' + value + '.webp', box: imageBox, width: 200, height: 200,
      });
    }
    if (panelImage && overlapPeerBtn) {
      const id = 'peer-btn-' + value;
      addChild({
        id, role: 'btn', type: 'FRAME', name: 'btn/peer', action: link('peer'),
        box: imageBox, parentBox: imageBox, pageBox: imageBox,
      });
    }
    if (panelImage && (panelDataLink || childLink)) {
      const id = 'panel-link-' + value;
      addChild({
        id, role: 'copy', type: 'FRAME', name: 'copy/panel-link',
        box: imageBox, parentBox: imageBox, pageBox: imageBox,
        ...(childLink && { parentId: 'panel-image-' + value, ancestorIds: ['cs-1', rootId, 'panel-image-' + value],
          box: box(20, 20, 30, 30), parentBox: box(20 - imageBox.x, 20 - imageBox.y, 30, 30) }),
      });
      indicatorRows.push({
        end: 'mobile', kind: 'panel-data', status: 'determined',
        subject: { id: rootId, scope: setScope },
        evidence: { owner: pageRef('sw-1') },
        contract: { fields: [{ node: { id, scope: setScope }, field: { path: ['panelLink'], target: 'link', raw: 'panelLink', source: 'synthetic' } }] },
      });
    }
    if (lateInteractive) {
      const variantId = 'late-variant-' + value;
      const variantBox = panelImage && lateOverlap === 'variant' ? imageBox : box(0, 360, 120, 40);
      addChild({
        id: variantId, role: 'copy', type: 'FRAME', name: 'copy/late-variant',
        box: variantBox, parentBox: variantBox, pageBox: variantBox,
      });
      indicatorRows.push({
        end: 'mobile', kind: 'variant-action', status: 'determined',
        subject: { id: variantId, scope: setScope },
        evidence: { owner: pageRef('sw-1'), panel: { id: rootId, scope: setScope } },
        contract: { action: { type: 'open-link', value: null, key: 'late-variant-key-' + value, targets: [], url: 'https://demo.public/late-' + value } },
      });
      const linkId = 'late-link-' + value;
      const linkBox = box(0, 420, 120, 40);
      addChild({
        id: linkId, role: 'copy', type: 'FRAME', name: 'copy/late-link',
        bindings: { field: { path: ['demoLink'], target: 'link' } },
        box: linkBox, parentBox: linkBox, pageBox: linkBox,
      });
    }
    if (tabBound && value === variants[0]) {
      const tabId = 'tab-bound-' + value;
      const tabBox = panelImage && lateOverlap === 'tab' ? imageBox : box(0, 480, 120, 40);
      addChild({
        id: tabId, role: 'copy', type: 'FRAME', name: 'copy/tab-bound',
        box: tabBox, parentBox: tabBox, pageBox: tabBox,
      });
      relations.push({ kind: 'tab', status: 'determined', from: { id: tabId, scope: setScope }, to: pageRef('sw-1') });
      tabDeclarations.push({
        end: 'mobile', tab: { id: tabId, scope: setScope }, switch: pageRef('sw-1'),
        panel: { id: rootId, scope: setScope }, source: 'synthetic',
      });
    }
    variantRoots.push({ ...root, nodes: variantNodes });
  }
  const componentSet = {
    id: 'cs-1', type: 'COMPONENT_SET', name: 'set/demo', box: box(0, 0, 100, 100),
    variants: variantRoots.map((root) => ({ id: root.id, name: root.name, nodes: root.nodes })),
    componentPropertyDefinitions: { State: { type: 'VARIANT', variantOptions: variants } },
    nodes: variantRoots.flatMap((root) => root.nodes),
  };
  return {
    inventory: { nodes, attachments: { componentSets: [componentSet] }, relations, fonts: { resources: {} } },
    obligations: { obligations: indicatorRows },
    tabDeclarations,
    variants,
    assets,
    bottomId: bottom?.id ?? null,
  };
}

function buildFixture(options = {}) {
  const fixture = makeFixture(options);
  const built = buildPage({
    baseLanguage: 'cn', ends: ['mobile'], manifest: { fonts: [], assets: fixture.assets }, pairing: {},
    inventories: { mobile: fixture.inventory }, obligations: fixture.obligations, tabDeclarations: fixture.tabDeclarations,
  });
  return { fixture, built };
}

const domId = (built, nodeId) => built.trace.nodes.find((row) => row.nodeId === nodeId)?.domId;
const layoutCss = (built) => built.files['css/mobile.css'];
const ruleBody = (css, id) => {
  const matches = [...css.matchAll(new RegExp('\\.' + id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\{([^}]*)\\}', 'g'))];
  return matches.map((match) => match[1]).join('\n');
};
const inlinePage = (built) => {
  const css = built.files['css/styles.css'] + '\n' + built.files['css/mobile.css'];
  return built.files['cn.html']
    .replace(/<link\b[^>]*>/g, '')
    .replace(/<script\b[^>]*>\s*<\/script>/g, '')
    .replace('</head>', '<style>' + css.replace(/<\/style>/g, '') + '</style></head>');
};

function centerOf(page, selector) {
  return page.evaluate((query) => {
    const element = document.querySelector(query);
    if (!element) return null;
    const rect = element.getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, width: rect.width, height: rect.height };
  }, selector);
}

test('issue #318: generated CSS keeps interactive segments auto, static segments none, switch/panel shells none', () => {
  const multi = buildFixture({ variants: ['a', 'b'], indicator: true });
  const multiCss = layoutCss(multi.built);
  for (const nodeId of ['ind-a-1', 'ind-a-2', 'ind-b-1', 'ind-b-2']) {
    const id = domId(multi.built, nodeId);
    assert.ok(id);
    assert.doesNotMatch(ruleBody(multiCss, id), /pointer-events:none/);
  }
  const staticOne = buildFixture({ variants: ['a'], indicator: true });
  assert.match(ruleBody(layoutCss(staticOne.built), domId(staticOne.built, 'ind-a-1')), /pointer-events:none/);
  const shell = buildFixture({ variants: ['a'], indicator: false, bottomBtn: true, hostBox: box(0, 0, 750, 1600) });
  const shellCss = layoutCss(shell.built);
  assert.match(ruleBody(shellCss, domId(shell.built, 'sw-1')), /pointer-events:none/);
  assert.match(ruleBody(shellCss, domId(shell.built, 'var-cs-1-a')), /pointer-events:none/);
  const drag = buildFixture({ variants: ['a', 'b'], indicator: false, panelImage: true, bottomBtn: true, hostBox: box(0, 0, 750, 1600) });
  assert.match(ruleBody(layoutCss(drag.built), domId(drag.built, 'panel-image-a')), /pointer-events:auto/);
  const compact = buildFixture({ variants: ['a', 'b'], indicator: false, bottomBtn: true, hostBox: box(0, 0, 400, 400), bottomBox: box(600, 120, 80, 80) });
  assert.doesNotMatch(ruleBody(layoutCss(compact.built), domId(compact.built, 'sw-1')), /pointer-events:none/);
  assert.doesNotMatch(ruleBody(layoutCss(compact.built), domId(compact.built, 'var-cs-1-a')), /pointer-events:none/);
});

test('issue #318: clickable multi-page ind segments do not keep pointer-events:none', { skip: skipWithoutPlaywright() }, async () => {
  const { built } = buildFixture({ variants: ['a', 'b'], indicator: true });
  const ids = ['ind-a-1', 'ind-a-2', 'ind-b-1', 'ind-b-2'].map((nodeId) => domId(built, nodeId));
  assert.ok(ids.every(Boolean), 'all segment buttons render');
  const html = built.files['cn.html'];
  assert.ok((html.match(/<button\b[^>]*data-carousel-segment\b[^>]*data-carousel-page=/g) ?? []).length >= 2);
  for (const id of ids) assert.doesNotMatch(ruleBody(layoutCss(built), id), /pointer-events:none/);

  const { browser } = await launchChromium();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
    await page.setContent(inlinePage(built));
    const selector = '#' + ids[0];
    const center = await centerOf(page, selector);
    const facts = await page.evaluate((query) => {
      const element = document.querySelector(query);
      const rect = element.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
      window.__segmentClicks = 0;
      element.addEventListener('click', () => { window.__segmentClicks += 1; });
      return { pointerEvents: getComputedStyle(element).pointerEvents, hitSelf: hit === element || element.contains(hit) };
    }, selector);
    assert.equal(facts.pointerEvents, 'auto');
    assert.equal(facts.hitSelf, true);
    await page.mouse.click(center.x, center.y);
    assert.equal(await page.evaluate(() => window.__segmentClicks), 1);
  } finally { await browser.close(); }
});

test('issue #318: static single-page ind segment stays pointer-events:none and not clickable', { skip: skipWithoutPlaywright() }, async () => {
  const { built } = buildFixture({ variants: ['a'], indicator: true });
  const selectedId = domId(built, 'ind-a-1');
  assert.ok(selectedId);
  assert.match(built.files['cn.html'], /<span\b[^>]*data-carousel-segment-static/);
  assert.match(ruleBody(layoutCss(built), selectedId), /pointer-events:none/);

  const { browser } = await launchChromium();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
    await page.setContent(inlinePage(built));
    const selector = '#' + selectedId;
    const center = await centerOf(page, selector);
    assert.ok(center && center.width > 0 && center.height > 0);
    const facts = await page.evaluate((query) => {
      const element = document.querySelector(query);
      const rect = element.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
      window.__staticClicks = 0;
      element.addEventListener('click', () => { window.__staticClicks += 1; });
      return { pointerEvents: getComputedStyle(element).pointerEvents, hitSelf: hit === element };
    }, selector);
    assert.equal(facts.pointerEvents, 'none');
    assert.equal(facts.hitSelf, false);
    await page.mouse.click(center.x, center.y);
    assert.equal(await page.evaluate(() => window.__staticClicks), 0);
  } finally { await browser.close(); }
});

test('issue #318: switch shell and panel pass through blank clicks to underlying button', { skip: skipWithoutPlaywright() }, async () => {
  const secBox = box(0, 0, 750, 1600);
  const { built } = buildFixture({ variants: ['a'], indicator: false, bottomBtn: true, hostBox: secBox });
  const switchId = domId(built, 'sw-1');
  const panelId = domId(built, 'var-cs-1-a');
  const buttonId = domId(built, 'bottom-btn');
  assert.ok(switchId && panelId && buttonId);
  const css = layoutCss(built);
  assert.match(ruleBody(css, switchId), /pointer-events:none/);
  assert.match(ruleBody(css, panelId), /pointer-events:none/);

  const { browser } = await launchChromium();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
    await page.setContent(inlinePage(built));
    const selector = '#' + buttonId;
    const center = await centerOf(page, selector);
    assert.ok(center && center.width > 0 && center.height > 0);
    const hitSelf = await page.evaluate((query) => {
      const element = document.querySelector(query);
      const rect = element.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
      window.__bottomClicks = 0;
      element.addEventListener('click', () => { window.__bottomClicks += 1; });
      return hit === element || element.contains(hit);
    }, selector);
    assert.equal(hitSelf, true);
    await page.mouse.click(center.x, center.y);
    assert.equal(await page.evaluate(() => window.__bottomClicks), 1);
  } finally { await browser.close(); }
});

test('issue #318: controls inside passive panel and switch remain hit-testable', { skip: skipWithoutPlaywright() }, async () => {
  const { built } = buildFixture({ variants: ['a', 'b'], indicator: true, controls: true, hostBox: box(0, 0, 750, 1600) });
  const switchId = domId(built, 'sw-1');
  const panelId = domId(built, 'var-cs-1-a');
  const controlIds = [
    'ind-a-1', 'ctrl-btn-a', 'ctrl-hot-a', 'ctrl-tab-a', 'ctrl-drop-a', 'ctrl-scroll-a', 'ctrl-input-a',
  ].map((nodeId) => domId(built, nodeId));
  assert.ok(switchId && panelId && controlIds.every(Boolean));
  const css = layoutCss(built);
  assert.match(ruleBody(css, switchId), /pointer-events:none/);
  assert.match(ruleBody(css, panelId), /pointer-events:none/);

  const { browser } = await launchChromium();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
    await page.setContent(inlinePage(built));
    const facts = await page.evaluate(({ ids, sw, panel }) => {
      const switchEl = document.getElementById(sw);
      const panelEl = document.getElementById(panel);
      return {
        switchPointer: getComputedStyle(switchEl).pointerEvents,
        panelPointer: getComputedStyle(panelEl).pointerEvents,
        controls: ids.map((id) => {
          const element = document.getElementById(id);
          const rect = element.getBoundingClientRect();
          const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
          return {
            id,
            pointerEvents: getComputedStyle(element).pointerEvents,
            hitSelf: hit === element || element.contains(hit),
            width: rect.width,
            height: rect.height,
          };
        }),
      };
    }, { ids: controlIds, sw: switchId, panel: panelId });
    assert.equal(facts.switchPointer, 'none');
    assert.equal(facts.panelPointer, 'none');
    for (const control of facts.controls) {
      assert.equal(control.pointerEvents, 'auto', control.id + ' computed pointer-events');
      assert.ok(control.width > 0 && control.height > 0, control.id + ' has geometry');
      assert.equal(control.hitSelf, true, control.id + ' hit-testable');
    }
  } finally { await browser.close(); }
});

test('issue #318: full-width passive switch keeps panel artwork as carousel drag surface', { skip: skipWithoutPlaywright() }, async () => {
  const { built } = buildFixture({ variants: ['a', 'b'], indicator: false, panelImage: true, bottomBtn: true, hostBox: box(0, 0, 750, 1600) });
  const switchId = domId(built, 'sw-1');
  const panelId = domId(built, 'var-cs-1-a');
  const imageId = domId(built, 'panel-image-a');
  const buttonId = domId(built, 'bottom-btn');
  assert.ok(switchId && panelId && imageId && buttonId);
  const css = layoutCss(built);
  assert.match(ruleBody(css, switchId), /pointer-events:none/);
  assert.match(ruleBody(css, panelId), /pointer-events:none/);
  assert.match(ruleBody(css, imageId), /pointer-events:auto/);

  const { browser } = await launchChromium();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
    await page.setContent(inlinePage(built));
    const buttonCenter = await centerOf(page, '#' + buttonId);
    const buttonHit = await page.evaluate((query) => {
      const element = document.querySelector(query);
      const rect = element.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
      window.__bottomClicks = 0;
      element.addEventListener('click', () => { window.__bottomClicks += 1; });
      return hit === element || element.contains(hit);
    }, '#' + buttonId);
    assert.equal(buttonHit, true);
    await page.mouse.click(buttonCenter.x, buttonCenter.y);
    assert.equal(await page.evaluate(() => window.__bottomClicks), 1);

    const imageCenter = await centerOf(page, '#' + imageId);
    assert.ok(imageCenter && imageCenter.width > 0 && imageCenter.height > 0);
    const imageFacts = await page.evaluate(({ sw, image, button }) => {
      const switchEl = document.getElementById(sw);
      const imageEl = document.getElementById(image);
      const buttonEl = document.getElementById(button);
      const rect = imageEl.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
      window.__ownerDrag = 0;
      switchEl.addEventListener('pointerdown', () => { window.__ownerDrag += 1; });
      return {
        insideSwitch: Boolean(hit && switchEl.contains(hit)),
        insideCarousel: Boolean(hit && hit.closest('[data-carousel]')),
        notButton: hit !== buttonEl,
        hitPointer: hit ? getComputedStyle(hit).pointerEvents : null,
      };
    }, { sw: switchId, image: imageId, button: buttonId });
    assert.equal(imageFacts.insideSwitch, true);
    assert.equal(imageFacts.insideCarousel, true);
    assert.equal(imageFacts.notButton, true);
    assert.equal(imageFacts.hitPointer, 'auto');
    await page.mouse.move(imageCenter.x, imageCenter.y);
    await page.mouse.down();
    await page.mouse.up();
    assert.equal(await page.evaluate(() => window.__ownerDrag), 1);
  } finally { await browser.close(); }
});

test('issue #318: compact non-overlapping switch keeps its hit surface', { skip: skipWithoutPlaywright() }, async () => {
  const { built } = buildFixture({
    variants: ['a', 'b'], indicator: false, bottomBtn: true,
    hostBox: box(0, 0, 400, 400), bottomBox: box(600, 120, 80, 80),
  });
  const switchId = domId(built, 'sw-1');
  const panelId = domId(built, 'var-cs-1-a');
  assert.ok(switchId && panelId);
  const css = layoutCss(built);
  assert.doesNotMatch(ruleBody(css, switchId), /pointer-events:none/);
  assert.doesNotMatch(ruleBody(css, panelId), /pointer-events:none/);

  const { browser } = await launchChromium();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
    await page.setContent(inlinePage(built));
    const facts = await page.evaluate(({ sw, panel }) => {
      const switchEl = document.getElementById(sw);
      const panelEl = document.getElementById(panel);
      const rect = switchEl.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
      return {
        switchPointer: getComputedStyle(switchEl).pointerEvents,
        panelPointer: getComputedStyle(panelEl).pointerEvents,
        hitInsideSwitch: Boolean(hit && switchEl.contains(hit)),
      };
    }, { sw: switchId, panel: panelId });
    assert.equal(facts.switchPointer, 'auto');
    assert.equal(facts.panelPointer, 'auto');
    assert.equal(facts.hitInsideSwitch, true);
  } finally { await browser.close(); }
});

test('issue #318: panel artwork does not swallow same-panel interactive peer', { skip: skipWithoutPlaywright() }, async () => {
  const { built } = buildFixture({
    variants: ['a', 'b'], indicator: false, panelImage: true, overlapPeerBtn: true, hostBox: box(0, 0, 750, 1600),
  });
  const imageId = domId(built, 'panel-image-a');
  const peerId = domId(built, 'peer-btn-a');
  assert.ok(imageId && peerId);
  const css = layoutCss(built);
  assert.match(ruleBody(css, imageId), /pointer-events:none/);
  assert.doesNotMatch(ruleBody(css, peerId), /pointer-events:none/);

  const { browser } = await launchChromium();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
    await page.setContent(inlinePage(built));
    const peerCenter = await centerOf(page, '#' + peerId);
    assert.ok(peerCenter && peerCenter.width > 0 && peerCenter.height > 0);
    const hitPeer = await page.evaluate((query) => {
      const element = document.querySelector(query);
      const rect = element.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
      return hit === element || element.contains(hit);
    }, '#' + peerId);
    assert.equal(hitPeer, true);
  } finally { await browser.close(); }
});

test('issue #318: panel artwork does not swallow lower interactive sibling inside ancestor group', { skip: skipWithoutPlaywright() }, async () => {
  const imageBox = box(275, 700, 200, 200);
  const buttonBox = box(300, 720, 120, 80);
  const { built } = buildFixture({
    variants: ['a', 'b'], indicator: false, panelImage: true, bottomBtn: true, wrapInGrp: true,
    bottomAtSection: true, hostBox: box(0, 0, 750, 1600), bottomBox: buttonBox,
  });
  const imageId = domId(built, 'panel-image-a');
  const buttonId = domId(built, 'bottom-btn');
  assert.ok(imageId && buttonId);
  const css = layoutCss(built);
  assert.match(ruleBody(css, imageId), /pointer-events:none/);
  assert.match(ruleBody(css, domId(built, 'sw-1')), /pointer-events:none/);
  assert.match(ruleBody(css, domId(built, 'var-cs-1-a')), /pointer-events:none/);

  const { browser } = await launchChromium();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
    await page.setContent(inlinePage(built));
    const buttonCenter = await centerOf(page, '#' + buttonId);
    assert.ok(buttonCenter && buttonCenter.width > 0 && buttonCenter.height > 0);
    const hitButton = await page.evaluate((query) => {
      const element = document.querySelector(query);
      const rect = element.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
      window.__groupBtnClicks = 0;
      element.addEventListener('click', () => { window.__groupBtnClicks += 1; });
      return hit === element || element.contains(hit);
    }, '#' + buttonId);
    assert.equal(hitButton, true);
    await page.mouse.click(buttonCenter.x, buttonCenter.y);
    assert.equal(await page.evaluate(() => window.__groupBtnClicks), 1);
  } finally { await browser.close(); }
});

test('issue #318: compact switch inside passive group stays explicitly auto', { skip: skipWithoutPlaywright() }, async () => {
  const { built } = buildFixture({
    variants: ['a', 'b'], indicator: false, panelSwitch: false, wrapInGrp: true, hostBox: box(0, 0, 400, 400),
  });
  const switchId = domId(built, 'sw-1');
  const groupId = domId(built, 'grp-1');
  assert.ok(switchId && groupId);
  const css = layoutCss(built);
  assert.match(ruleBody(css, groupId), /pointer-events:none/);
  assert.match(ruleBody(css, switchId), /pointer-events:auto/);
  assert.doesNotMatch(ruleBody(css, switchId), /pointer-events:none/);

  const { browser } = await launchChromium();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
    await page.setContent(inlinePage(built));
    const facts = await page.evaluate((query) => {
      const element = document.querySelector(query);
      const rect = element.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
      return { pointerEvents: getComputedStyle(element).pointerEvents, hitSelf: hit === element };
    }, '#' + switchId);
    assert.equal(facts.pointerEvents, 'auto');
    assert.equal(facts.hitSelf, true);
  } finally { await browser.close(); }
});

test('issue #318: scroll variant panel inside pass-through switch is auto and scrollable', { skip: skipWithoutPlaywright() }, async () => {
  const { built } = buildFixture({
    variants: ['a', 'b'], indicator: false, variantScroll: true, hostBox: box(0, 0, 750, 1600),
  });
  const switchId = domId(built, 'sw-1');
  const panelId = domId(built, 'var-cs-1-a');
  assert.ok(switchId && panelId);
  const css = layoutCss(built);
  assert.match(ruleBody(css, switchId), /pointer-events:none/);
  assert.match(ruleBody(css, panelId), /pointer-events:auto/);
  assert.match(built.files['cn.html'], new RegExp('id="' + panelId + '"[^>]*data-scrollable'));

  const { browser } = await launchChromium();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
    await page.setContent(inlinePage(built));
    const facts = await page.evaluate((query) => {
      const element = document.querySelector(query);
      const rect = element.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
      return {
        pointerEvents: getComputedStyle(element).pointerEvents,
        scrollable: element.hasAttribute('data-scrollable'),
        hitSelf: hit === element,
      };
    }, '#' + panelId);
    assert.deepEqual(facts, { pointerEvents: 'auto', scrollable: true, hitSelf: true });
  } finally { await browser.close(); }
});

test('issue #318: late-promoted variant-action, tab-bound and dynamic-link controls avoid pointer-events:none', () => {
  const { built } = buildFixture({
    variants: ['a', 'b'], indicator: false, lateInteractive: true, tabBound: true, hostBox: box(0, 0, 750, 1600),
  });
  const css = layoutCss(built);
  for (const nodeId of ['late-variant-a', 'late-variant-b', 'late-link-a', 'late-link-b', 'tab-bound-a']) {
    const id = domId(built, nodeId);
    assert.ok(id, nodeId + ' renders');
    assert.doesNotMatch(ruleBody(css, id), /pointer-events:none/, nodeId + ' rule');
  }
  const html = built.files['cn.html'];
  assert.match(html, /data-dynamic-link/);
  assert.match(html, /data-tab-group/);
  assert.match(html, /data-action/);
});

test('issue #318: skipped unnamed wrapper ancestor still blocks overlapping panel artwork', { skip: skipWithoutPlaywright() }, async () => {
  const buttonBox = box(300, 720, 120, 80);
  const { built } = buildFixture({
    variants: ['a', 'b'], indicator: false, panelImage: true, bottomBtn: true, skippedWrapper: true,
    hostBox: box(0, 0, 750, 1600), bottomBox: buttonBox,
  });
  const imageId = domId(built, 'panel-image-a');
  const buttonId = domId(built, 'bottom-btn');
  assert.ok(imageId && buttonId);
  const css = layoutCss(built);
  assert.match(ruleBody(css, imageId), /pointer-events:none/);
  assert.match(ruleBody(css, domId(built, 'sw-1')), /pointer-events:none/);
  assert.match(ruleBody(css, domId(built, 'var-cs-1-a')), /pointer-events:none/);

  const { browser } = await launchChromium();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
    await page.setContent(inlinePage(built));
    const buttonCenter = await centerOf(page, '#' + buttonId);
    assert.ok(buttonCenter && buttonCenter.width > 0 && buttonCenter.height > 0);
    const hitButton = await page.evaluate((query) => {
      const element = document.querySelector(query);
      const rect = element.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
      window.__skippedWrapperClicks = 0;
      element.addEventListener('click', () => { window.__skippedWrapperClicks += 1; });
      return hit === element || element.contains(hit);
    }, '#' + buttonId);
    assert.equal(hitButton, true);
    await page.mouse.click(buttonCenter.x, buttonCenter.y);
    assert.equal(await page.evaluate(() => window.__skippedWrapperClicks), 1);
  } finally { await browser.close(); }
});

test('issue #318: panel-data dynamic link peer blocks overlapping panel artwork', { skip: skipWithoutPlaywright() }, async () => {
  const { built } = buildFixture({
    variants: ['a', 'b'], indicator: false, panelImage: true, panelDataLink: true, hostBox: box(0, 0, 750, 1600),
  });
  const imageId = domId(built, 'panel-image-a');
  const linkId = domId(built, 'panel-link-a');
  assert.ok(imageId && linkId);
  const css = layoutCss(built);
  assert.match(ruleBody(css, imageId), /pointer-events:none/);
  assert.doesNotMatch(ruleBody(css, linkId), /pointer-events:none/);
  assert.match(built.files['cn.html'], /data-dynamic-link/);

  const { browser } = await launchChromium();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
    await page.setContent(inlinePage(built));
    const linkCenter = await centerOf(page, '#' + linkId);
    assert.ok(linkCenter && linkCenter.width > 0 && linkCenter.height > 0);
    const facts = await page.evaluate((query) => {
      const element = document.querySelector(query);
      const rect = element.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
      return { hitSelf: hit === element || element.contains(hit), pointerEvents: getComputedStyle(element).pointerEvents };
    }, '#' + linkId);
    assert.deepEqual(facts, { hitSelf: true, pointerEvents: 'auto' });
  } finally { await browser.close(); }
});

test('issue #318: late-promoted variant-action and tab-bound buttons win over overlapping panel artwork', { skip: skipWithoutPlaywright() }, async () => {
  const cases = [
    {
      name: 'variant-action',
      options: { variants: ['a', 'b'], indicator: false, panelImage: true, lateInteractive: true, lateOverlap: 'variant', hostBox: box(0, 0, 750, 1600) },
      nodeId: 'late-variant-a',
    },
    {
      name: 'tab-bound',
      options: { variants: ['a', 'b'], indicator: false, panelImage: true, tabBound: true, lateOverlap: 'tab', hostBox: box(0, 0, 750, 1600) },
      nodeId: 'tab-bound-a',
    },
  ];
  const { browser } = await launchChromium();
  try {
    for (const item of cases) {
      const { built } = buildFixture(item.options);
      const imageId = domId(built, 'panel-image-a');
      const buttonId = domId(built, item.nodeId);
      assert.ok(imageId && buttonId, item.name + ' renders');
      const css = layoutCss(built);
      assert.match(ruleBody(css, imageId), /pointer-events:none/, item.name + ' image none');
      assert.doesNotMatch(ruleBody(css, buttonId), /pointer-events:none/, item.name + ' button auto');
      const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
      try {
        await page.setContent(inlinePage(built));
        const center = await centerOf(page, '#' + buttonId);
        assert.ok(center && center.width > 0 && center.height > 0, item.name + ' geometry');
        const hitSelf = await page.evaluate((query) => {
          const element = document.querySelector(query);
          const rect = element.getBoundingClientRect();
          const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
          return hit === element || element.contains(hit);
        }, '#' + buttonId);
        assert.equal(hitSelf, true, item.name + ' hitSelf');
      } finally { await page.close(); }
    }
  } finally { await browser.close(); }
});

const dragFixture = { hostBox: box(0, 0, 750, 1600), panelImage: true, indicatorY: 870 };

test('issue #322: bottom indicators leave a draggable center and pass-through whitespace', { skip: skipWithoutPlaywright() }, async () => {
  const { browser } = await launchChromium();
  try {
    for (const nestedImage of [false, true]) {
      const { built } = buildFixture({ ...dragFixture, nestedImage });
      const page = await browser.newPage({ viewport: { width: 390, height: 800 }, reducedMotion: 'reduce' });
      await page.setContent(inlinePage(built));
      for (const file of ['js/config.js', 'js/main.js']) await page.addScriptTag({ content: built.files[file] });
      const selector = (key) => '#' + domId(built, key);
      const panel = selector('var-cs-1-a');
      const center = await centerOf(page, panel);
      const image = selector('panel-image-a');
      assert.equal(await page.locator(image).evaluate((el) => getComputedStyle(el).pointerEvents), 'none');
      assert.equal(await page.evaluate(({ center, panel }) => {
        const hit = document.elementFromPoint(center.x, center.y);
        return document.querySelector(panel).contains(hit) && !document.elementFromPoint(20, 40)?.closest('[data-carousel]');
      }, { center, panel }), true);
      await page.mouse.move(center.x, center.y);
      await page.mouse.down();
      await page.mouse.move(center.x - 80, center.y, { steps: 4 });
      await page.mouse.up();
      await page.locator(selector('var-cs-1-b')).waitFor({ state: 'visible', timeout: 2000 });
      // The runtime suppresses the click immediately following a drag for 350 ms.
      await page.waitForTimeout(370);
      const dot = await centerOf(page, selector('ind-b-1'));
      await page.mouse.click(dot.x, dot.y);
      await page.locator(panel).waitFor({ state: 'visible', timeout: 2000 });
      await page.close();
    }
  } finally { await browser.close(); }
});

test('issue #322: only independent indicators below center permit a restricted drag surface', () => {
  for (const options of [{ overlapPeerBtn: true }, { panelDataLink: true }, { childLink: true },
    { bottomBtn: true, wrapInGrp: true, bottomAtSection: true, bottomBox: box(300, 880, 40, 10) },
    { fullImage: true }, { indicatorY: 790 }, { hostBox: box(0, 0, 400, 400), indicatorY: 270 }]) {
    const { built } = buildFixture({ ...dragFixture, ...options });
    const css = layoutCss(built);
    const id = domId(built, 'panel-image-a');
    assert.ok(!css.includes('.' + id + '::after'), JSON.stringify(options));
    assert.match(ruleBody(css, id), /pointer-events:none/);
  }
  const { built } = buildFixture({ ...dragFixture, nestedImage: true, indicatorY: null });
  assert.match(ruleBody(layoutCss(built), domId(built, 'panel-image-a')), /pointer-events:auto/);
});
