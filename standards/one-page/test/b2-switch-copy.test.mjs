// #338 Variant4：B2 补收实际可渲染 switch 宿主显式引用的 panels 变体内确定 copy。
// 全部使用合成通用 ID / 文案，不含真实业务数据。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collectB2 } from '../src/b-collect.mjs';
import { translationIndex } from '../src/e-multilang/locale-copy-audit.mjs';

const box = (x = 0, y = 0, width = 200, height = 40) => ({ x, y, width, height });
function frame(id, name, children = [], extra = {}) {
  return { id, name, type: 'FRAME', absoluteBoundingBox: box(), children, ...extra };
}
function text(id, characters, name = characters) {
  return { id, name, type: 'TEXT', characters, absoluteBoundingBox: box() };
}
function componentSet(id, name, variants) {
  return frame(id, name, variants.map(({ id: variantId, value, children }) =>
    frame(variantId, `State=${value}`, children, { type: 'COMPONENT' })), {
    type: 'COMPONENT_SET',
    componentPropertyDefinitions: { State: { type: 'VARIANT', variantOptions: variants.map((item) => item.value) } },
  });
}
function snapshotOf(pages) {
  return {
    fileKey: 'TESTFILEKEY',
    fileVersion: '1',
    document: {
      id: '1:2', name: '规范页', type: 'CANVAS',
      children: pages.map(({ id, name, children }) => frame(id, name, children)),
    },
  };
}
function run(snapshot, { platform = 'pc', languages = ['cn', 'en'], config = {}, sheet = null } = {}) {
  return collectB2({
    snapshot,
    scope: { platform, languages, baseLanguage: 'cn' },
    config,
    l10nSnapshot: sheet ?? { values: [['简中', '英语'], ['欢迎', 'Welcome']] },
  });
}
const nodeIds = (rows) => (rows || []).map((row) => row.nodeId);

test('双端补收非首面板标题与正文，保留原收集顺序与 E 精确键值', () => {
  const pcSet = componentSet('10:90', 'switch/面板', [
    { id: '10:91', value: 'A', children: [text('10:92', '甲标题'), text('10:93', '甲正文')] },
    { id: '10:95', value: 'B', children: [text('10:96', '乙标题'), text('10:97', '乙正文')] },
  ]);
  const mobileSet = componentSet('20:90', 'switch/面板', [
    { id: '20:91', value: 'A', children: [text('20:92', '移动甲标题'), text('20:93', '移动甲正文')] },
    { id: '20:95', value: 'B', children: [text('20:96', '移动乙标题'), text('20:97', '移动乙正文')] },
  ]);
  const snapshot = snapshotOf([
    {
      id: '10:1', name: 'cn_pc', children: [
        frame('10:2', 'sec/1-首页', [
          text('10:11', '页面开头'),
          frame('10:10', 'switch/面板宿主', [], { type: 'INSTANCE', componentId: '10:91' }),
          text('10:12', '页面结尾'),
        ]),
        pcSet,
      ],
    },
    {
      id: '20:1', name: 'cn_mobile', children: [
        frame('20:2', 'sec/1-首页', [
          text('20:11', '移动欢迎'),
          frame('20:10', 'switch/面板宿主', [], { type: 'INSTANCE', componentId: '20:91' }),
        ]),
        mobileSet,
      ],
    },
  ]);
  const config = { bindings: {
    'node:10:10': { pagination: { kind: 'panels', panels: ['node:10:91', 'node:10:95'] } },
    'node:20:10': { pagination: { kind: 'panels', panels: ['node:20:91', 'node:20:95'] } },
  } };
  const sheet = { values: [
    ['简中', '英语'],
    ['页面开头', 'Page Start'],
    ['页面结尾', 'Page End'],
    ['移动欢迎', 'Mobile Welcome'],
    ['甲标题', 'ATitle'], ['甲正文', 'ABody'],
    ['乙标题', 'BTitle'], ['乙正文', 'BBody'],
    ['移动甲标题', 'MATitle'], ['移动甲正文', 'MABody'],
    ['移动乙标题', 'MBTitle'], ['移动乙正文', 'MBBody'],
  ] };
  const result = run(snapshot, { platform: 'pc+mobile', config, sheet });
  assert.deepEqual(nodeIds(result.translations.matched), [
    '10:11', '10:12', '20:11',
    '10:92', '10:93', '10:96', '10:97',
    '20:92', '20:93', '20:96', '20:97',
  ]);
  assert.deepEqual(result.translations.pending, []);
  assert.equal(result.questions.some((card) => card.type === 'l10n-batches' || card.type === 'l10n-choice'), false);

  const index = translationIndex(result.translations, 'en');
  assert.deepEqual(index.get(JSON.stringify(['pc', '10:96'])), { source: '乙标题', translation: 'BTitle' });
  assert.deepEqual(index.get(JSON.stringify(['pc', '10:97'])), { source: '乙正文', translation: 'BBody' });
  assert.deepEqual(index.get(JSON.stringify(['mobile', '20:96'])), { source: '移动乙标题', translation: 'MBTitle' });
  assert.deepEqual(index.get(JSON.stringify(['mobile', '20:97'])), { source: '移动乙正文', translation: 'MBBody' });
  assert.equal(index.has(JSON.stringify(['pc', '10:11'])), true);
  assert.equal(index.size, 11);
});

test('只收显式引用变体内的可渲染正文：未引用变体、无关组件、重复面板与非正文/不可渲染项过滤', () => {
  const usedSet = componentSet('10:90', 'switch/面板', [
    {
      id: '10:91', value: 'A', children: [
        text('10:92', '复用标题'),
        frame('10:93', 'img/图', [text('10:94', '图内文字')]),
        frame('10:95', 'ref/参照', [text('10:96', '参照文字')]),
        frame('10:97', 'grp/不可见', [text('10:98', '不可见文字')], { visible: false }),
        frame('10:99', 'grp/外语区@lang=en', [text('10:100', '外语文字')]),
      ],
    },
    { id: '10:101', value: 'B', children: [text('10:102', '非首正文')] },
    { id: '10:103', value: 'C', children: [text('10:104', '未引用变体文字')] },
  ]);
  const unrelatedSet = componentSet('10:70', 'switch/无关', [
    { id: '10:71', value: 'X', children: [text('10:72', '无关组件文字')] },
  ]);
  const snapshot = snapshotOf([{
    id: '10:1', name: 'cn_pc', children: [
      frame('10:2', 'sec/1-首页', [
        frame('10:10', 'switch/宿主一', [], { type: 'INSTANCE', componentId: '10:91' }),
        frame('10:11', 'switch/宿主二', [], { type: 'INSTANCE', componentId: '10:91' }),
      ]),
      usedSet,
      unrelatedSet,
    ],
  }]);
  const config = { bindings: {
    'node:10:10': { pagination: { kind: 'panels', panels: ['node:10:91', 'node:10:101'] } },
    'node:10:11': { pagination: { kind: 'panels', panels: ['node:10:91'] } },
  } };
  const sheet = { values: [
    ['简中', '英语'],
    ['复用标题', 'Reuse'],
    ['非首正文', 'Body B'],
    ['图内文字', 'Image Text'],
    ['参照文字', 'Ref Text'],
    ['不可见文字', 'Hidden Text'],
    ['外语文字', 'Foreign Text'],
    ['未引用变体文字', 'Unused Variant'],
    ['无关组件文字', 'Unrelated Set'],
  ] };
  const result = run(snapshot, { config, sheet });
  assert.deepEqual(nodeIds(result.translations.matched), ['10:92', '10:102']);
  assert.deepEqual(result.translations.pending, []);
  assert.equal(nodeIds(result.translations.matched).filter((id) => id === '10:92').length, 1, '重复面板/多宿主按端去重');
  const all = JSON.stringify(result.translations);
  for (const forbidden of ['10:94', '10:96', '10:98', '10:100', '10:104', '10:72']) {
    assert.equal(all.includes(`"${forbidden}"`), false, forbidden + ' 不应进入翻译需求');
  }
});

test('混合语言：全目标语隐藏的变体文案与隐藏宿主排除，任一外语可见保留', () => {
  const mixedSet = componentSet('10:90', 'switch/面板', [
    {
      id: '10:91', value: 'A', children: [
        frame('10:92', 'grp/全隐藏@lang=cn', [text('10:93', '全隐藏文案')]),
        frame('10:94', 'grp/部分可见@lang=cn,en', [text('10:95', '部分可见文案')]),
      ],
    },
  ]);
  const hiddenSet = componentSet('10:80', 'switch/隐藏宿主面板', [
    { id: '10:81', value: 'B', children: [text('10:82', '宿主隐藏文案')] },
  ]);
  const snapshot = snapshotOf([{
    id: '10:1', name: 'cn_pc', children: [
      frame('10:2', 'sec/1-首页', [
        frame('10:10', 'switch/面板宿主', [], { type: 'INSTANCE', componentId: '10:91' }),
        frame('10:20', 'switch/隐藏宿主', [], { type: 'INSTANCE', componentId: '10:81' }),
      ]),
      mixedSet,
      hiddenSet,
    ],
  }]);
  const config = { bindings: {
    'node:10:10': { pagination: { kind: 'panels', panels: ['node:10:91'] } },
    'node:10:20': {
      pagination: { kind: 'panels', panels: ['node:10:81'] },
      visibility: { hiddenInLocales: ['en', 'tw'] },
    },
  } };
  const sheet = { values: [
    ['简中', '英语', '繁中'],
    ['全隐藏文案', 'All Hidden', '全隱藏'],
    ['部分可见文案', 'Partial', '部分可見'],
    ['宿主隐藏文案', 'Hidden Host', '宿主隱藏'],
  ] };
  const result = run(snapshot, { languages: ['cn', 'en', 'tw'], config, sheet });
  assert.deepEqual(nodeIds(result.translations.matched), ['10:95']);
  assert.deepEqual(result.translations.pending, []);
});

test('面板内同句异译按正常消歧出 l10n-choice 卡', () => {
  const set = componentSet('10:90', 'switch/面板', [
    { id: '10:91', value: 'A', children: [text('10:92', '同句')] },
    { id: '10:95', value: 'B', children: [text('10:96', '同句')] },
  ]);
  const snapshot = snapshotOf([{
    id: '10:1', name: 'cn_pc', children: [
      frame('10:2', 'sec/1-首页', [
        frame('10:10', 'switch/面板宿主', [], { type: 'INSTANCE', componentId: '10:91' }),
      ]),
      set,
    ],
  }]);
  const config = { bindings: {
    'node:10:10': { pagination: { kind: 'panels', panels: ['node:10:91', 'node:10:95'] } },
  } };
  const result = run(snapshot, {
    config,
    sheet: { values: [['简中', '英语'], ['同句', 'Same One'], ['同句', 'Same Two']] },
  });
  const card = result.questions.find((item) => item.type === 'l10n-choice');
  assert.ok(card, JSON.stringify(result.questions.map((item) => item.type)));
  assert.ok(card.options.some((option) => option.byLang.en === 'Same One'));
  assert.ok(card.options.some((option) => option.byLang.en === 'Same Two'));
  assert.equal(result.questions.some((item) => item.type === 'l10n-batches'), false);
});
