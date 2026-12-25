// issue #349 回归：外语 dropmenu 未构建语言选项（expectedTarget:null）保持可点击收起且不跳转，
// 同时不得放宽有目标选项的跳转门禁。夹具、域名均为通用合成，不引用真实项目节点号或业务数据。
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { buildPage } from '../src/c-page-render.mjs';
import { auditForeignObligations, mergeForeignConfig, planForeignNodes, serializeConfig, verifyLocaleForeignNodes } from '../src/e-multilang/locale-foreign-nodes.mjs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { skipWithoutPlaywright } from './helpers/env.mjs';

const setScope = 'component-set:set-1';
const solid = (r, g, b) => [{ type: 'SOLID', visible: true, opacity: 1, color: { r, g, b, a: 1 } }];
const box = (x, y, w, h) => ({ x, y, w, h });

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

function makeFixture() {
  const { secDomId } = shellPage();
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
    status: 'determined', langs: ['en'], pageBox: box(1000, 500, 80, 60), parentBox: box(1000, 500, 80, 60),
    parentId: 'sec-1', ancestorIds: ['sec-1'],
  };
  const btnExt = {
    id: 'btn-ext', scope: 'page', type: 'FRAME', role: 'btn', name: 'btn/外语外链@lang=en',
    status: 'determined', langs: ['en'], pageBox: box(300, 500, 120, 50), parentBox: box(300, 500, 120, 50),
    parentId: 'sec-1', ancestorIds: ['sec-1'],
    action: { type: 'open-link', key: 'btn-ext', url: 'https://example.test/out' },
  };
  const btnNull = {
    id: 'btn-null', scope: 'page', type: 'FRAME', role: 'btn', name: 'btn/外语占位@lang=en',
    status: 'determined', langs: ['en'], pageBox: box(500, 500, 120, 50), parentBox: box(500, 500, 120, 50),
    parentId: 'sec-1', ancestorIds: ['sec-1'],
    action: { type: 'open-link', key: 'btn-null', url: null },
  };
  const offRoot = {
    id: 'off-1', scope: setScope, type: 'COMPONENT', name: 'Property 1=off', status: 'determined',
    componentProperties: { 'Property 1': 'off' }, pageBox: box(0, 0, 80, 60), parentBox: box(0, 0, 80, 60),
    parentId: 'set-1', ancestorIds: ['set-1'], fills: solid(0.2, 0.2, 0.2),
  };
  const onRoot = {
    id: 'on-1', scope: setScope, type: 'COMPONENT', name: 'Property 1=on', status: 'determined',
    componentProperties: { 'Property 1': 'on' }, pageBox: box(1000, 500, 80, 60), parentBox: box(1000, 500, 80, 60),
    parentId: 'set-1', ancestorIds: ['set-1'],
  };
  const bg = {
    id: 'bg-1', scope: setScope, type: 'RECTANGLE', role: 'bg', name: 'bg/菜单底', status: 'determined',
    pageBox: box(1000, 500, 80, 200), parentBox: box(1000, 500, 80, 200), parentId: 'on-1', ancestorIds: ['set-1', 'on-1'],
    fills: solid(0.1, 0.1, 0.1),
  };
  const group = {
    id: 'grp-1', scope: setScope, type: 'FRAME', role: 'grp', name: 'grp/选项组', status: 'determined',
    pageBox: box(1000, 510, 80, 150), parentBox: box(1000, 510, 80, 150), parentId: 'on-1', ancestorIds: ['set-1', 'on-1'],
    fills: solid(0.15, 0.15, 0.2),
  };
  const optionDefs = [
    { id: 'row-en', name: 'btn/English', top: 510, language: 'en', key: 'lang-en' },
    { id: 'row-tw', name: 'btn/繁體', top: 560, language: 'tw', key: 'lang-tw' },
    { id: 'row-kr', name: 'btn/한국어', top: 610, language: 'kr', key: 'lang-kr' },
  ];
  const options = optionDefs.map((def, index) => ({
    id: def.id, scope: setScope, type: 'FRAME', role: 'btn', name: def.name,
    status: 'determined', pageBox: box(1000, def.top, 80, 45), parentBox: box(1000, def.top, 80, 45),
    parentId: 'grp-1', ancestorIds: ['set-1', 'on-1', 'grp-1'],
    fills: solid(0.3, 0.4 + index * 0.1, 0.7),
  }));
  const componentSet = {
    id: 'set-1', scope: setScope, type: 'COMPONENT_SET', role: 'dropmenu', name: 'dropmenu/多语言@lang=en',
    status: 'determined', langs: ['en'], pageBox: box(0, 0, 80, 200),
    variants: [
      { id: 'off-1', name: 'Property 1=off', nodes: [offRoot] },
      { id: 'on-1', name: 'Property 1=on', nodes: [onRoot, bg, group, ...options] },
    ],
    nodes: [offRoot, onRoot, bg, group, ...options],
  };
  const inventory = {
    nodes: [sec, dm, btnExt, btnNull],
    attachments: { componentSets: [componentSet] },
    relations: [{
      kind: 'instance-uses-variant', status: 'determined',
      from: { id: 'dm-1', scope: 'page' },
      to: { id: 'off-1', scope: setScope, componentSetId: 'set-1' },
    }],
  };
  const obligations = {
    obligations: [
      ...optionDefs.map((def) => ({
        id: 'lang-ob-' + def.language, kind: 'language-action', end: 'pc', status: 'determined',
        subject: { id: def.id, scope: setScope },
        evidence: { effectiveLangs: ['en'], owner: { id: 'dm-1', scope: 'page' }, panel: { id: 'on-1', scope: setScope } },
        contract: { key: def.key, url: null, language: def.language },
      })),
      { id: 'ext-ob-btn-ext', kind: 'external-link', end: 'pc', status: 'determined',
        subject: { id: 'btn-ext', scope: 'page' },
        evidence: { effectiveLangs: ['en'] },
        contract: { key: 'btn-ext', url: 'https://example.test/out' } },
      { id: 'ext-ob-btn-null', kind: 'external-link', end: 'pc', status: 'determined',
        subject: { id: 'btn-null', scope: 'page' },
        evidence: { effectiveLangs: ['en'] },
        contract: { key: 'btn-null', url: null } },
    ],
  };
  const plan = planForeignNodes({
    end: 'pc', lang: 'en', baseLanguage: 'cn', languages: ['cn', 'tw', 'en'],
    inventory, meta, obligations, translations: { matched: [], pending: [] },
    fileKey: 'FIXTURE', fontFamily: 'Fixture Sans', tag: 'en',
  });
  return { meta, inventory, obligations, plan };
}

function optionByNode(plan, nodeId) {
  const record = plan.records.find((item) => item.nodeId === 'dm-1');
  const option = record.options.find((item) => item.nodeId === nodeId);
  assert.ok(option, '应存在 dropmenu 选项：' + nodeId);
  return { record, option, key: plan.actions[option.domId].key };
}

function buttonKey(plan, nodeId) {
  const record = plan.records.find((item) => item.nodeId === nodeId);
  assert.ok(record, '应存在外语按钮：' + nodeId);
  const option = record.options.find((item) => item.nodeId === nodeId);
  assert.ok(option, '应有按钮动作记录：' + nodeId);
  return plan.actions[option.domId].key;
}

function makeBrowserPage({ mutateConfig } = {}) {
  const { built } = shellPage();
  const { plan, obligations } = makeFixture();
  const root = mkdtempSync(join(tmpdir(), 'issue349-'));
  const write = (rel, text) => {
    const file = join(root, rel);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  };
  const fragment = plan.fragments.map((item) => item.html).join('\n');
  const html = built.files['cn.html']
    .replace('<html lang="zh-CN"', '<html lang="en"')
    .replace('<div class="screen-content"></div>', '<div class="screen-content">' + fragment + '</div>')
    .replace('</head>', '<style>\n' + plan.rules.join('\n') + '\n</style></head>');
  const baseConfig = {
    language: 'en', links: {}, dataUrl: null, languageUrls: {}, social: {},
    components: { footer: {}, backgroundVideo: { src: null, options: {} }, tracking: {} },
    bindings: {}, actions: {},
  };
  const config = mergeForeignConfig(baseConfig, [plan]);
  if (mutateConfig) mutateConfig(config, plan);
  for (const [rel, text] of Object.entries(built.files)) {
    if (rel.endsWith('.html') || rel === 'README.md') continue;
    write(rel, text);
  }
  write('js/config.js', serializeConfig(config));
  write('en.html', html);
  const locale = { lang: 'en', foreignNodeCatalog: plan.catalog, foreignNodeRecords: plan.records };
  return { root, locale, plan, config, obligations, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test('issue #349 静态规划：未构建语言 kr 不写 languageUrls，links[krKey]=null，expectedTarget=null', () => {
  const { plan } = makeFixture();
  const en = optionByNode(plan, 'row-en');
  const tw = optionByNode(plan, 'row-tw');
  const kr = optionByNode(plan, 'row-kr');

  assert.equal(plan.languageUrls[en.key], 'en.html');
  assert.equal(en.option.expectedTarget, 'en.html');
  assert.equal(plan.languageUrls[tw.key], 'tw.html');
  assert.equal(tw.option.expectedTarget, 'tw.html');

  assert.equal(Object.hasOwn(plan.languageUrls, kr.key), false, '未构建语言不得写入 languageUrls');
  assert.equal(plan.links[kr.key], null);
  assert.equal(kr.option.expectedTarget, null);

  const extKey = buttonKey(plan, 'btn-ext');
  assert.equal(plan.links[extKey], 'https://example.test/out');
  assert.equal(Object.hasOwn(plan.languageUrls, extKey), false);
  const extRecord = plan.records.find((item) => item.nodeId === 'btn-ext');
  assert.equal(extRecord.options.find((item) => item.nodeId === 'btn-ext').expectedTarget, 'https://example.test/out');

  const nullKey = buttonKey(plan, 'btn-null');
  assert.equal(plan.links[nullKey], null);
  assert.equal(Object.hasOwn(plan.languageUrls, nullKey), false);
  const nullRecord = plan.records.find((item) => item.nodeId === 'btn-null');
  assert.equal(nullRecord.options.find((item) => item.nodeId === 'btn-null').expectedTarget, null);
});

test('issue #349 真浏览器正例：dropmenu 含未构建 kr 选项通过，按钮无目标占位不跳转通过，audit 全通过', { skip: skipWithoutPlaywright() }, async () => {
  const fixture = makeBrowserPage();
  try {
    const { browser } = await launchChromium();
    try {
      const checked = await verifyLocaleForeignNodes(browser, fixture.root, fixture.locale);
      const dm = checked.find((row) => row.nodeId === 'dm-1');
      assert.ok(dm, 'dropmenu 应有浏览器验收记录');
      assert.equal(dm.status, 'pass');
      assert.deepEqual(dm.options, ['row-en', 'row-tw', 'row-kr']);
      const btnExt = checked.find((row) => row.nodeId === 'btn-ext');
      const btnNull = checked.find((row) => row.nodeId === 'btn-null');
      assert.equal(btnExt.status, 'pass');
      assert.equal(btnNull.status, 'pass');

      const { plan, obligations } = fixture;
      const results = auditForeignObligations({
        b3: obligations, lang: 'en', foreignNodes: plan.records,
        config: fixture.config, meta: { baseLanguage: 'cn' }, browserFacts: checked,
      });
      assert.equal(results.length, 5);
      assert.ok(results.every((row) => row.status === 'pass'), JSON.stringify(results));
    } finally {
      await browser.close();
    }
  } finally {
    fixture.cleanup();
  }
});

test('issue #349 反例 1：en 有 expectedTarget 但未触发跳转必须拦截', { skip: skipWithoutPlaywright() }, async () => {
  const fixture = makeBrowserPage({
    mutateConfig(config, plan) {
      const { key } = optionByNode(plan, 'row-en');
      delete config.languageUrls[key];
    },
  });
  try {
    const { browser } = await launchChromium();
    try {
      await assert.rejects(
        () => verifyLocaleForeignNodes(browser, fixture.root, fixture.locale),
        /dropmenu 选项点击未触发跳转\/动作/,
      );
    } finally {
      await browser.close();
    }
  } finally {
    fixture.cleanup();
  }
});

test('issue #349 反例 2：en 目标为 en.html 却跳到 tw.html 必须拦截', { skip: skipWithoutPlaywright() }, async () => {
  const fixture = makeBrowserPage({
    mutateConfig(config, plan) {
      const { key } = optionByNode(plan, 'row-en');
      config.languageUrls[key] = 'tw.html';
    },
  });
  try {
    const { browser } = await launchChromium();
    try {
      await assert.rejects(
        () => verifyLocaleForeignNodes(browser, fixture.root, fixture.locale),
        /dropmenu 选项跳转目标不符/,
      );
    } finally {
      await browser.close();
    }
  } finally {
    fixture.cleanup();
  }
});

test('issue #349 反例 3：kr 无目标却意外触发跳转必须拦截', { skip: skipWithoutPlaywright() }, async () => {
  const fixture = makeBrowserPage({
    mutateConfig(config, plan) {
      const { key } = optionByNode(plan, 'row-kr');
      config.languageUrls[key] = 'kr.html';
    },
  });
  try {
    const { browser } = await launchChromium();
    try {
      await assert.rejects(
        () => verifyLocaleForeignNodes(browser, fixture.root, fixture.locale),
        /dropmenu 无目标选项点击不应触发跳转/,
      );
    } finally {
      await browser.close();
    }
  } finally {
    fixture.cleanup();
  }
});

test('issue #349 反例 4：外语按钮有目标却未触发跳转必须拦截', { skip: skipWithoutPlaywright() }, async () => {
  const fixture = makeBrowserPage({
    mutateConfig(config, plan) {
      const key = buttonKey(plan, 'btn-ext');
      delete config.links[key];
    },
  });
  try {
    const { browser } = await launchChromium();
    try {
      await assert.rejects(
        () => verifyLocaleForeignNodes(browser, fixture.root, fixture.locale),
        /外语按钮 open-link 未触发跳转\/动作/,
      );
    } finally {
      await browser.close();
    }
  } finally {
    fixture.cleanup();
  }
});
