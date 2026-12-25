// issue #347 回归：外语 dropmenu 展开面板越界裁剪（overflow-x:hidden）、层叠抬升与 fitMenu 向上翻转。
// 夹具、域名与几何均为通用合成，不引用真实项目节点号、路径或业务数据。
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
  switch (mode) {
    case 'overflow':
      return {
        on: box(1000, 500, 50, 60),
        bg: box(860, 570, 190, 200),
        group: box(900, 590, 100, 150),
        options: [box(900, 590, 100, 50), box(900, 640, 100, 50), box(900, 690, 100, 50)],
      };
    case 'upward':
      return {
        on: box(1000, 500, 50, 60),
        bg: box(1000, 380, 50, 140),
        group: box(1000, 390, 50, 120),
        options: [box(1000, 390, 50, 35), box(1000, 430, 50, 35), box(1000, 470, 50, 35)],
      };
    case 'upwardBottom':
      // 自然高度 > 视口内 trigger 上方空间：fitMenu 向上翻转并贴顶，重复叠加 panelTop 会越出视口顶部。
      return {
        on: box(1000, 1900, 50, 60),
        bg: box(1000, 1800, 50, 2000),
        group: box(1000, 1810, 50, 180),
        options: [box(1000, 1810, 50, 50), box(1000, 1870, 50, 50), box(1000, 1930, 50, 50)],
      };
    case 'rightdown':
      return {
        on: box(1000, 500, 50, 60),
        bg: box(1000, 500, 120, 140),
        group: box(1000, 560, 100, 70),
        options: [box(1000, 561, 100, 20), box(1000, 584, 100, 20), box(1000, 607, 100, 20)],
      };
    case 'fix':
      return {
        on: box(1000, 500, 50, 60),
        bg: box(860, 380, 190, 200),
        group: box(900, 390, 100, 120),
        options: [box(900, 390, 100, 40), box(900, 430, 100, 40), box(900, 470, 100, 40)],
      };
    default:
      return {
        on: box(1000, 500, 50, 60),
        bg: box(1000, 500, 50, 60),
        group: box(1000, 502, 50, 56),
        options: [box(1000, 503, 50, 16), box(1000, 521, 50, 16), box(1000, 539, 50, 16)],
      };
  }
}

function makeFixture(mode = 'overflow', { fixHost = false, onRootFills = false } = {}) {
  const { secDomId } = shellPage();
  const shape = shapeFor(mode);
  const metaNodes = [{ end: 'pc', role: 'sec', nodeId: 'sec-1', domId: secDomId, scope: 'page',
    designBox: { x: 0, y: 0, w: 3840, h: 2160 } }];
  if (fixHost) {
    metaNodes.push({ end: 'pc', role: 'fix', nodeId: 'fix-1', domId: 'foreign-fix-host', scope: 'page',
      designBox: { x: 900, y: 450, w: 200, h: 200 } });
  }
  const meta = { ends: ['pc'], baseLanguage: 'cn', nodes: metaNodes };
  const sec = {
    id: 'sec-1', scope: 'page', type: 'FRAME', role: 'sec', label: '1', name: 'sec/1',
    status: 'determined', pageBox: box(0, 0, 3840, 2160), parentId: null, ancestorIds: [],
  };
  const fix = fixHost ? {
    id: 'fix-1', scope: 'page', type: 'FRAME', role: 'fix', name: 'fix/宿主',
    status: 'determined', pageBox: box(900, 450, 200, 200), parentBox: box(900, 450, 200, 200),
    parentId: 'sec-1', ancestorIds: ['sec-1'],
  } : null;
  const dm = {
    id: 'dm-1', scope: 'page', type: 'INSTANCE', role: 'dropmenu', name: 'dropmenu/多语言@lang=en',
    status: 'determined', langs: ['en'], pageBox: shape.on, parentBox: shape.on,
    parentId: fixHost ? 'fix-1' : 'sec-1', ancestorIds: fixHost ? ['sec-1', 'fix-1'] : ['sec-1'],
  };
  const offRoot = {
    id: 'off-1', scope: setScope, type: 'COMPONENT', name: 'Property 1=off', status: 'determined',
    componentProperties: { 'Property 1': 'off' }, pageBox: box(0, 0, 50, 60), parentBox: box(0, 0, 50, 60),
    parentId: 'set-1', ancestorIds: ['set-1'], fills: solid(0.2, 0.2, 0.2),
  };
  const onRoot = {
    id: 'on-1', scope: setScope, type: 'COMPONENT', name: 'Property 1=on', status: 'determined',
    componentProperties: { 'Property 1': 'on' }, pageBox: shape.on, parentBox: shape.on,
    parentId: 'set-1', ancestorIds: ['set-1'],
    ...(onRootFills ? { fills: solid(0.5, 0.6, 0.7) } : {}),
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
    status: 'determined', langs: ['en'], pageBox: box(0, 0, 50, 60),
    variants: [
      { id: 'off-1', name: 'Property 1=off', nodes: [offRoot] },
      { id: 'on-1', name: 'Property 1=on', nodes: [onRoot, bg, group, ...options] },
    ],
    nodes: [offRoot, onRoot, bg, group, ...options],
  };
  const inventory = {
    nodes: [sec, ...(fix ? [fix] : []), dm],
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

  assert.match(allRules, new RegExp('#' + escapeRe(domId) + '\\{[^}]*--menu-width:0\\.950000rem;--menu-height:1\\.350000rem'));
  assert.ok(ruleLine(plan, '#' + panelId + '{').includes('left:-0.700000rem'), '面板须左移 -0.700000rem');
  assert.ok(!ruleLine(plan, '#' + panelId + '{').includes('--menu-top-shift'), 'panelTop=0 不应写 --menu-top-shift');
  assert.match(allRules, new RegExp('#' + escapeRe(panelId) + '>\\.foreign-art-fill\\{position:absolute;left:0\\.700000rem;top:0\\.000000rem;width:0\\.250000rem;height:0\\.300000rem;pointer-events:none\\}'));
  assert.ok(allRules.includes('#' + domId + ':is(:has(.menu-panel:not([hidden])),:has([data-menu]:not([hidden])),.has-open-menu){z-index:45}'));

  // 子元素坐标须全部非负且落在 panelBox（0.95rem × 1.35rem）内。
  const childRules = [...allRules.matchAll(new RegExp('#' + escapeRe(panelId) + '(?:-[a-f0-9]{10})+\\{position:absolute;left:(-?[0-9.]+)rem;top:(-?[0-9.]+)rem;width:([0-9.]+)rem;height:([0-9.]+)rem;', 'g'))];
  assert.ok(childRules.length >= 5, '应包含背景、选项组与 3 个选项按钮规则');
  for (const match of childRules) {
    const [, left, top, width, height] = match.map(Number);
    assert.ok(left >= -1e-9 && top >= -1e-9, '子元素 left/top 不得为负：' + match[0]);
    assert.ok(left + width <= 0.95 + 1e-9, '子元素横向须落在 panelBox 内：' + match[0]);
    assert.ok(top + height <= 1.35 + 1e-9, '子元素纵向须落在 panelBox 内：' + match[0]);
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

test('issue #347 单测：向上溢出输出 --menu-top-shift 与 top:var(--menu-offset,...)', () => {
  const { plan } = makeFixture('upward');
  const domId = plan.fragments[0].html.match(/id="(dropmenu-[a-f0-9]+)"/)[1];
  const panelId = domId + '-expanded';
  const panelRule = ruleLine(plan, '#' + panelId + '{');
  assert.ok(panelRule.includes('--menu-top-shift:-0.600000rem'), panelRule);
  assert.ok(panelRule.includes('top:var(--menu-offset,-0.600000rem)'), panelRule);
  assert.ok(!panelRule.includes('top:calc('), '不得再叠加 calc(var(--menu-offset) + ...)');
  assert.ok(!panelRule.includes('left:'), 'panelLeft=0 不应写 left 覆写');
});

test('issue #347 单测：仅向右/向下溢出只扩大宽高，不写 left 与 --menu-top-shift', () => {
  const { plan } = makeFixture('rightdown');
  const domId = plan.fragments[0].html.match(/id="(dropmenu-[a-f0-9]+)"/)[1];
  const panelId = domId + '-expanded';
  const panelRule = ruleLine(plan, '#' + panelId + '{');
  assert.equal(panelRule, '', '无左/上偏移时不应生成 #panel 的 left/top 覆写');
  const nodeRule = ruleLine(plan, '#' + domId + '{');
  assert.ok(nodeRule.includes('--menu-width:0.600000rem;--menu-height:0.700000rem'), nodeRule);
  assert.ok(!nodeRule.includes('--menu-top-shift'));
});

test('issue #347 单测：fixUnit 宿主的长度全部输出 calc(... * var(--fix-unit))', () => {
  const { plan } = makeFixture('fix', { fixHost: true });
  const domId = plan.fragments[0].html.match(/id="(dropmenu-[a-f0-9]+)"/)[1];
  const panelId = domId + '-expanded';
  const nodeRule = ruleLine(plan, '#' + domId + '{');
  const panelRule = ruleLine(plan, '#' + panelId + '{');
  const fillRule = ruleLine(plan, '#' + panelId + '>.foreign-art-fill{');
  assert.ok(nodeRule.includes('--menu-width:calc(0.950000 * var(--fix-unit));--menu-height:calc(1.000000 * var(--fix-unit))'), nodeRule);
  assert.ok(panelRule.includes('left:calc(-0.700000 * var(--fix-unit))'), panelRule);
  assert.ok(panelRule.includes('--menu-top-shift:calc(-0.600000 * var(--fix-unit))'), panelRule);
  assert.ok(panelRule.includes('top:var(--menu-offset,calc(-0.600000 * var(--fix-unit)))'), panelRule);
  assert.ok(fillRule.includes('left:calc(0.700000 * var(--fix-unit))'), fillRule);
  assert.ok(fillRule.includes('top:calc(0.600000 * var(--fix-unit))'), fillRule);
  assert.ok(fillRule.includes('width:calc(0.250000 * var(--fix-unit))'), fillRule);
  assert.ok(fillRule.includes('height:calc(0.300000 * var(--fix-unit))'), fillRule);
});

test('issue #347 单测：panelExpanded 且 onRootPaint.css 非空时根 paint 归到 foreign-art-fill 并锁在 onBox 区域', () => {
  const { plan } = makeFixture('overflow', { onRootFills: true });
  const domId = plan.fragments[0].html.match(/id="(dropmenu-[a-f0-9]+)"/)[1];
  const panelId = domId + '-expanded';
  const panelRule = ruleLine(plan, '#' + panelId + '{');
  assert.ok(!panelRule.includes('background-color'), '#panel 自身不应写入根 paint background-color：' + panelRule);
  assert.ok(plan.fragments[0].html.includes(`id="${panelId}"><div class="foreign-art-fill" aria-hidden="true"></div>`),
    '#panel 内容最前应插入 foreign-art-fill 占位 div');
  const fillRule = ruleLine(plan, '#' + panelId + '>.foreign-art-fill{');
  assert.match(fillRule, /position:absolute;left:0\.700000rem;top:0\.000000rem;width:0\.250000rem;height:0\.300000rem;pointer-events:none;background-color:rgba\(/);
});

function makeBrowserPage({ mode = 'overflow', extras = '' } = {}) {
  const { built } = shellPage();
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
  return { root, locale, plan, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test('issue #347 真 Playwright 正例：溢出 dropmenu 真实点击命中，展开态抬升覆盖 z-index:25 兄弟', { skip: skipWithoutPlaywright() }, async () => {
  const peers = '<button id="peer-low" type="button" style="position:absolute;left:4.5rem;top:2.95rem;width:.5rem;height:.3rem;z-index:1;pointer-events:auto">low</button>'
    + '<button id="peer-high" type="button" style="position:absolute;left:4.5rem;top:2.95rem;width:.5rem;height:.3rem;z-index:25;pointer-events:auto">high</button>';
  const fixture = makeBrowserPage({ mode: 'overflow', extras: peers });
  try {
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
    }
  } finally {
    fixture.cleanup();
  }
});

test('issue #347 真 Playwright 反例：真实 z-index:60 遮挡层仍必须拦截选项点击', { skip: skipWithoutPlaywright() }, async () => {
  const occluder = '<div id="real-occluder" style="position:absolute;left:4.25rem;top:2.85rem;width:1.1rem;height:1.1rem;z-index:60;pointer-events:auto"></div>';
  const fixture = makeBrowserPage({ mode: 'overflow', extras: occluder });
  try {
    const { browser } = await launchChromium();
    try {
      await assert.rejects(
        () => verifyLocaleForeignNodes(browser, fixture.root, fixture.locale),
        /intercepts pointer events|Timeout/i,
      );
    } finally {
      await browser.close();
    }
  } finally {
    fixture.cleanup();
  }
});

test('issue #347 真 Playwright：向上溢出且 trigger 靠视口底部时 fitMenu 向上翻转且不重复叠加 panelTop', { skip: skipWithoutPlaywright() }, async () => {
  const fixture = makeBrowserPage({ mode: 'upwardBottom' });
  try {
    const { browser } = await launchChromium();
    try {
      const checked = await verifyLocaleForeignNodes(browser, fixture.root, fixture.locale);
      assert.equal(checked.length, 1);
      assert.equal(checked[0].status, 'pass');
      assert.deepEqual(checked[0].options, ['opt-1', 'opt-2', 'opt-3']);
      const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
      try {
        await page.goto('file:///' + join(fixture.root, 'en.html').replace(/\\/g, '/'));
        const toggleId = fixture.plan.records[0].toggleDomId;
        const panelId = fixture.plan.records[0].panelDomId;
        await page.locator('#' + toggleId).click();
        const geom = await page.evaluate(({ toggleId, panelId }) => {
          const trigger = document.getElementById(toggleId).getBoundingClientRect();
          const panel = document.getElementById(panelId).getBoundingClientRect();
          return { top: panel.top, bottom: panel.bottom, height: panel.height, triggerBottom: trigger.bottom };
        }, { toggleId, panelId });
        assert.ok(geom.height > 0, '面板应已展开');
        assert.ok(geom.top >= 0, '面板顶部不得越出视口：' + JSON.stringify(geom));
        assert.ok(geom.bottom <= geom.triggerBottom + 2, '向上翻转后底边应贴合 trigger 底边：' + JSON.stringify(geom));
      } finally {
        await page.close();
      }
    } finally {
      await browser.close();
    }
  } finally {
    fixture.cleanup();
  }
});
