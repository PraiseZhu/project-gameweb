// issue #347 回归：外语 dropmenu 展开面板越界裁剪（overflow-x:hidden）与展开态层叠抬升。
// 夹具与域名均为合成，不引用真实项目路径或业务数据。
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { buildPage } from '../src/c-page-render.mjs';
import { mergeForeignConfig, planForeignNodes, serializeConfig, verifyLocaleForeignNodes } from '../src/e-multilang/locale-foreign-nodes.mjs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { skipWithoutPlaywright } from './helpers/env.mjs';

const setScope = 'component-set:set-1';
const solid = (r, g, b) => [{ type: 'SOLID', visible: true, opacity: 1, color: { r, g, b, a: 1 } }];
const box = (x, y, w, h) => ({ x, y, w, h });

// 真实 styles.css / runtime.js 来源：用一屏空 PC 页走 buildPage，取仓库当前样式与运行时。
let shellCache = null;
function shellPage() {
  if (shellCache) return shellCache;
  const stageBox = box(0, 0, 3840, 2160);
  const sec = {
    id: 'sec-1', scope: 'page', type: 'FRAME', role: 'sec', label: '1', name: 'sec/1',
    status: 'determined', parentId: null, ancestorIds: [], box: stageBox, parentBox: stageBox, pageBox: stageBox,
  };
  const built = buildPage({
    baseLanguage: 'cn', ends: ['pc'], manifest: { fonts: [], assets: [] }, pairing: {},
    inventories: { pc: { nodes: [sec], attachments: { componentSets: [] }, relations: [], fonts: { resources: {} } } },
    obligations: { obligations: [] }, tabDeclarations: [],
  });
  const secDomId = built.trace.nodes.find((row) => row.end === 'pc' && row.role === 'sec' && row.nodeId === 'sec-1').domId;
  shellCache = { built, secDomId };
  return shellCache;
}

function shapeFor(mode) {
  if (mode === 'overflow') {
    // 复现 2122:13509：on 根 46×60，背景 dx=-142/dy=+71/188×211，选项组 dx=-97/dy=+100/98×154。
    return {
      on: box(2122, 900, 46, 60),
      bg: box(1980, 971, 188, 211),
      group: box(2025, 1000, 98, 154),
      options: [box(2025, 1000, 98, 50), box(2025, 1050, 98, 50), box(2025, 1100, 98, 50)],
    };
  }
  if (mode === 'upward') {
    return {
      on: box(2122, 900, 46, 60),
      bg: box(2122, 780, 46, 140),
      group: box(2122, 790, 46, 120),
      options: [box(2122, 790, 46, 35), box(2122, 830, 46, 35), box(2122, 870, 46, 35)],
    };
  }
  return {
    on: box(2122, 900, 46, 60),
    bg: box(2122, 900, 46, 60),
    group: box(2122, 902, 46, 56),
    options: [box(2122, 903, 46, 16), box(2122, 921, 46, 16), box(2122, 939, 46, 16)],
  };
}

function makeFixture(mode = 'overflow') {
  const { secDomId } = shellPage();
  const shape = shapeFor(mode);
  const meta = {
    ends: ['pc'], baseLanguage: 'cn',
    nodes: [{ end: 'pc', role: 'sec', nodeId: 'sec-1', domId: secDomId, scope: 'page',
      designBox: { x: 0, y: 0, w: 3840, h: 2160 } }],
  };
  const sec = {
    id: 'sec-1', scope: 'page', type: 'FRAME', role: 'sec', label: '1', name: 'sec/1',
    status: 'determined', pageBox: box(0, 0, 3840, 2160), parentId: null, ancestorIds: [],
  };
  const dm = {
    id: 'dm-1', scope: 'page', type: 'INSTANCE', role: 'dropmenu', name: 'dropmenu/多语言@lang=en',
    status: 'determined', langs: ['en'], pageBox: box(2122, 900, 46, 60), parentBox: box(2122, 900, 46, 60),
    parentId: 'sec-1', ancestorIds: ['sec-1'],
  };
  const offRoot = {
    id: 'off-1', scope: setScope, type: 'COMPONENT', name: 'Property 1=off', status: 'determined',
    componentProperties: { 'Property 1': 'off' }, pageBox: box(0, 0, 46, 60), parentBox: box(0, 0, 46, 60),
    parentId: 'set-1', ancestorIds: ['set-1'], fills: solid(0.2, 0.2, 0.2),
  };
  const onRoot = {
    id: 'on-1', scope: setScope, type: 'COMPONENT', name: 'Property 1=on', status: 'determined',
    componentProperties: { 'Property 1': 'on' }, pageBox: shape.on, parentBox: shape.on,
    parentId: 'set-1', ancestorIds: ['set-1'],
  };
  const bg = {
    id: 'bg-1', scope: setScope, type: 'RECTANGLE', role: 'bg', name: 'bg/菜单底', status: 'determined',
    pageBox: shape.bg, parentBox: shape.bg, parentId: 'on-1', ancestorIds: ['set-1', 'on-1'],
    fills: solid(0.1, 0.1, 0.1),
  };
  const group = {
    id: 'grp-1', scope: setScope, type: 'FRAME', role: 'grp', name: 'grp/选项组', status: 'determined',
    pageBox: shape.group, parentBox: shape.group, parentId: 'on-1', ancestorIds: ['set-1', 'on-1'],
    fills: solid(0.15, 0.15, 0.2),
  };
  const options = shape.options.map((b, index) => ({
    id: 'opt-' + (index + 1), scope: setScope, type: 'FRAME', role: 'btn', name: 'btn/选项' + (index + 1),
    status: 'determined', pageBox: b, parentBox: b, parentId: 'grp-1', ancestorIds: ['set-1', 'on-1', 'grp-1'],
    fills: solid(0.3, 0.4 + index * 0.1, 0.7),
  }));
  const componentSet = {
    id: 'set-1', scope: setScope, type: 'COMPONENT_SET', role: 'dropmenu', name: 'dropmenu/多语言@lang=en',
    status: 'determined', langs: ['en'], pageBox: box(0, 0, 46, 60),
    variants: [
      { id: 'off-1', name: 'Property 1=off', nodes: [offRoot] },
      { id: 'on-1', name: 'Property 1=on', nodes: [onRoot, bg, group, ...options] },
    ],
    nodes: [offRoot, onRoot, bg, group, ...options],
  };
  const inventory = {
    nodes: [sec, dm],
    attachments: { componentSets: [componentSet] },
    relations: [{
      kind: 'instance-uses-variant', status: 'determined',
      from: { id: 'dm-1', scope: 'page' },
      to: { id: 'off-1', scope: setScope, componentSetId: 'set-1' },
    }],
  };
  const obligations = {
    obligations: options.map((option, index) => ({
      id: 'ob-' + (index + 1), kind: 'variant-action', end: 'pc', status: 'determined',
      subject: { id: option.id, scope: setScope },
      evidence: { effectiveLangs: ['en'], owner: { id: 'dm-1', scope: 'page' }, panel: { id: 'on-1', scope: setScope } },
      contract: { action: { type: 'open-link', key: 'ext-' + (index + 1), url: 'https://fixture.invalid/opt-' + (index + 1) } },
    })),
  };
  const plan = planForeignNodes({
    end: 'pc', lang: 'en', baseLanguage: 'cn', languages: ['cn', 'en'],
    inventory, meta, obligations, translations: { matched: [], pending: [] },
    fileKey: 'FIXTURE', fontFamily: 'Fixture Sans', tag: 'en',
  });
  return { plan, meta };
}

const ruleLine = (plan, needle) => plan.rules.find((line) => line.includes(needle)) ?? '';
const escapeRe = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

test('issue #347 单测：溢出 dropmenu 展开面板按 unionBox 扩宽高并左移，保留展开态 z-index:45', () => {
  const { plan } = makeFixture('overflow');
  const fragment = plan.fragments[0];
  const domId = fragment.html.match(/id="(dropmenu-[a-f0-9]+)"/)[1];
  const panelId = domId + '-expanded';
  const allRules = plan.rules.join('\n');

  assert.match(allRules, new RegExp('#' + escapeRe(domId) + '\\{[^}]*--menu-width:0\\.940000rem;--menu-height:1\\.410000rem'));
  assert.ok(ruleLine(plan, '#' + panelId + '{').includes('left:-0.710000rem'), '面板须左移 -0.710000rem');
  assert.ok(!ruleLine(plan, '#' + panelId + '{').includes('top:calc('), 'panelTop=0 不应写 top 覆写');
  assert.match(allRules, new RegExp('#' + escapeRe(panelId) + '>\\.foreign-art-fill\\{position:absolute;left:0\\.710000rem;top:0\\.000000rem;width:0\\.230000rem;height:0\\.300000rem;pointer-events:none\\}'));

  // 子元素坐标须全部非负且落在 panelBox（0.94rem × 1.41rem）内。
  const childRules = [...allRules.matchAll(new RegExp('#' + escapeRe(panelId) + '(?:-[a-f0-9]{10})+\\{position:absolute;left:(-?[0-9.]+)rem;top:(-?[0-9.]+)rem;width:([0-9.]+)rem;height:([0-9.]+)rem;', 'g'))];
  assert.ok(childRules.length >= 5, '应包含背景、选项组与 3 个选项按钮规则');
  for (const match of childRules) {
    const [, left, top, width, height] = match.map(Number);
    assert.ok(left >= -1e-9 && top >= -1e-9, '子元素 left/top 不得为负：' + match[0]);
    assert.ok(left + width <= 0.94 + 1e-9, '子元素横向须落在 panelBox 内：' + match[0]);
    assert.ok(top + height <= 1.41 + 1e-9, '子元素纵向须落在 panelBox 内：' + match[0]);
  }
});

test('issue #347 单测：未溢出 on 变体不多写 left/top 覆写', () => {
  const { plan } = makeFixture('normal');
  const domId = plan.fragments[0].html.match(/id="(dropmenu-[a-f0-9]+)"/)[1];
  const panelId = domId + '-expanded';
  const panelRule = ruleLine(plan, '#' + panelId + '{');
  assert.equal(panelRule, '', '未溢出时不应生成 #panel 的 left/top 覆写');
  const allRules = plan.rules.join('\n');
  assert.match(allRules, new RegExp('#' + escapeRe(panelId) + '>\\.foreign-art-fill\\{position:absolute;left:0;top:0;width:100%;height:100%;pointer-events:none\\}'));
  assert.ok(allRules.includes('#' + domId + ':is(:has(.menu-panel:not([hidden])),:has([data-menu]:not([hidden])),.has-open-menu){z-index:45}'));
});

test('issue #347 单测：向上溢出时 top 走 calc(var(--menu-offset,0px) + 偏移)', () => {
  const { plan } = makeFixture('upward');
  const domId = plan.fragments[0].html.match(/id="(dropmenu-[a-f0-9]+)"/)[1];
  const panelId = domId + '-expanded';
  const panelRule = ruleLine(plan, '#' + panelId + '{');
  assert.ok(panelRule.includes('top:calc(var(--menu-offset,0px) + -0.600000rem)'), panelRule);
  assert.ok(!panelRule.includes('left:'), 'panelLeft=0 不应写 left 覆写');
});

function makeBrowserPage({ mode = 'overflow', extras = '' } = {}) {
  const { built, secDomId } = shellPage();
  const { plan } = makeFixture(mode);
  const root = mkdtempSync(join(tmpdir(), 'issue347-'));
  const write = (rel, text) => {
    const file = join(root, rel);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  };
  const fragment = plan.fragments[0].html;
  const html = built.files['cn.html']
    .replace('<html lang="zh-CN"', '<html lang="en"')
    .replace('<div class="screen-content"></div>', '<div class="screen-content">' + fragment + extras + '</div>')
    .replace('</head>', '<style>\n' + plan.rules.join('\n') + '\n</style></head>');
  const baseConfig = {
    language: 'en', links: {}, dataUrl: null, languageUrls: {}, social: {},
    components: { footer: {}, backgroundVideo: { src: null, options: {} }, tracking: {} },
    bindings: {}, actions: {},
  };
  for (const [rel, text] of Object.entries(built.files)) {
    if (rel.endsWith('.html') || rel === 'README.md') continue;
    write(rel, text);
  }
  write('js/config.js', serializeConfig(mergeForeignConfig(baseConfig, [plan])));
  write('en.html', html);
  const locale = { lang: 'en', foreignNodeCatalog: plan.catalog, foreignNodeRecords: plan.records };
  return { root, locale, plan, secDomId, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test('issue #347 真 Playwright 正例：溢出 dropmenu 真实点击命中，展开态抬升覆盖 z-index:25 兄弟', { skip: skipWithoutPlaywright() }, async () => {
  const peers = '<button id="peer-low" type="button" style="position:absolute;left:10.05rem;top:5.05rem;width:.5rem;height:.5rem;z-index:1;pointer-events:auto">low</button>'
    + '<button id="peer-high" type="button" style="position:absolute;left:10.05rem;top:5.05rem;width:.5rem;height:.5rem;z-index:25;pointer-events:auto">high</button>';
  const fixture = makeBrowserPage({ mode: 'overflow', extras: peers });
  const { browser } = await launchChromium();
  try {
    const checked = await verifyLocaleForeignNodes(browser, fixture.root, fixture.locale);
    assert.equal(checked.length, 1);
    assert.equal(checked[0].status, 'pass');
    assert.equal(checked[0].options.length, 3);
    assert.deepEqual(checked[0].options, ['opt-1', 'opt-2', 'opt-3']);
    // 展开态计算值确为 45，高于同屏 z-index:25 兄弟。
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    try {
      await page.goto('file:///' + join(fixture.root, 'en.html').replace(/\\/g, '/'));
      const toggleId = fixture.plan.records[0].toggleDomId;
      await page.locator('#' + toggleId).click();
      const z = await page.locator('#' + fixture.plan.records[0].domId).evaluate((el) => getComputedStyle(el).zIndex);
      assert.equal(z, '45');
    } finally {
      await page.close();
    }
  } finally {
    await browser.close();
    fixture.cleanup();
  }
});

test('issue #347 真 Playwright 反例：真实 z-index:60 遮挡层仍必须拦截选项点击', { skip: skipWithoutPlaywright() }, async () => {
  const occluder = '<div id="real-occluder" style="position:absolute;left:9.85rem;top:4.85rem;width:1.2rem;height:1.2rem;z-index:60;pointer-events:auto"></div>';
  const fixture = makeBrowserPage({ mode: 'overflow', extras: occluder });
  const { browser } = await launchChromium();
  try {
    await assert.rejects(
      () => verifyLocaleForeignNodes(browser, fixture.root, fixture.locale),
      /intercepts pointer events|Timeout/i,
    );
  } finally {
    await browser.close();
    fixture.cleanup();
  }
});
