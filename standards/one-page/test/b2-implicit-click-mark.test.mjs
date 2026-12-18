import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collectB2 } from '../src/b-collect.mjs';
import { buildButtonQuestions } from '../src/questions.mjs';

function box(x, y, w, h) {
  return { x, y, width: w, height: h };
}

function frame(id, name, children = [], extra = {}) {
  const { absoluteBoundingBox, ...rest } = extra;
  return {
    id, name, type: 'FRAME',
    absoluteBoundingBox: absoluteBoundingBox || box(0, 0, 400, 300),
    children, ...rest,
  };
}

function textNode(id, name, characters) {
  return { id, name, type: 'TEXT', characters, absoluteBoundingBox: box(0, 0, 100, 20) };
}

function clickSnapshot(modules) {
  return {
    fileKey: 'TESTFILEKEY',
    fileVersion: '4242',
    document: {
      id: '1:2',
      name: '规范页',
      type: 'CANVAS',
      children: [frame('10:1', 'cn_pc', [
        frame('10:2', 'sec/1-首页', [
          frame('10:3', 'title/标题'),
          ...modules,
        ], { absoluteBoundingBox: box(0, 0, 1920, 1080) }),
      ], { absoluteBoundingBox: box(0, 0, 1920, 1080) })],
    },
  };
}

const scope = { platform: 'pc', languages: ['cn'], baseLanguage: 'cn' };
const fontDiscovery = { directories: [] };
const collect = (snapshot) => collectB2({ snapshot, scope, config: {}, fontDiscovery });

function collectModules(modules) {
  return collect(clickSnapshot(modules));
}

function buttonCards(result) {
  return result.questions.filter((row) => row.type === 'button-action');
}

test('collectB2：tab 页签内的无动作 btn 不出按钮卡、不报 ACTION_MISSING', () => {
  const result = collectModules([
    frame('20:1', 'switch/总决赛模块切换', [
      frame('20:2', 'tab/切换按钮', [
        frame('20:3', 'btn/切换按钮'),
        frame('20:4', 'btn/线上赛'),
      ]),
    ]),
  ]);
  assert.deepEqual(buttonCards(result), [], JSON.stringify(result.questions));
  assert.deepEqual((result.problems || []).filter((item) => item.code === 'ACTION_MISSING' && ['20:3', '20:4'].includes(item.nodeId)), []);
});

test('collectB2：dropmenu 语言行不出按钮卡、不报 ACTION_MISSING', () => {
  const result = collectModules([
    frame('21:1', 'dropmenu/语言', [
      frame('21:2', 'btn/简体中文'),
      frame('21:3', 'btn/行', [textNode('21:4', '文字', ' 한국어 ')]),
    ]),
  ]);
  assert.deepEqual(buttonCards(result), [], JSON.stringify(result.questions));
  assert.deepEqual((result.problems || []).filter((item) => item.code === 'ACTION_MISSING' && ['21:2', '21:3'].includes(item.nodeId)), []);
});

test('collectB2：dropmenu 非语言行按 A9 打标 menu-select，不出按钮卡也不报 ACTION_MISSING', () => {
  const result = collectModules([
    frame('22:1', 'dropmenu/语言', [
      frame('22:2', 'btn/普通选项'),
    ]),
  ]);
  const cards = buttonCards(result);
  assert.ok(!cards.some((card) => (card.locations || []).some((loc) => loc.nodeId === '22:2')),
    '普通值行不应再出外链按钮卡：' + JSON.stringify(result.questions));
  assert.deepEqual((result.problems || []).filter((item) => item.code === 'ACTION_MISSING' && item.nodeId === '22:2'), []);
});

test('collectB2：带显式 @link 的按钮不出卡、无标记需求', () => {
  const result = collectB2({
    snapshot: clickSnapshot([frame('23:1', 'btn/官网@link=site')]),
    scope, config: { links: { site: { url: null } } }, fontDiscovery,
  });
  assert.deepEqual(buttonCards(result), [], JSON.stringify(result.questions));
  assert.deepEqual((result.problems || []).filter((item) => item.code === 'ACTION_MISSING'), []);
});

test('buildButtonQuestions 只读 implicitClick 标记：伪造标记同样豁免，未打标仍出卡', () => {
  const inventory = {
    nodes: [
      { id: 'p', type: 'FRAME', status: 'determined', role: 'sec', label: '1-首页', parentId: 'root' },
      { id: 'a', type: 'FRAME', status: 'determined', role: 'btn', label: '页签项', parentId: 'p', implicitClick: { kind: 'tab-item' } },
      { id: 'b', type: 'FRAME', status: 'determined', role: 'btn', label: '普通按钮', parentId: 'p' },
    ],
  };
  const result = buildButtonQuestions({ pc: inventory });
  assert.deepEqual(result.questions.filter((card) => (card.locations || []).some((loc) => loc.nodeId === 'a')), []);
  assert.ok(result.questions.some((card) => (card.locations || []).some((loc) => loc.nodeId === 'b')),
    '未打标的 btn 必须出卡');
});

// ── PR-2：语言行接通（#221 验收 (a) 收集链路） ─────────────────────────
// Figma 结构快照：dropmenu 是组件集实例（on 面板五行语言行），compile 对展平实例
// 打 implicitClick lang-option；义务层直接 determined + todos 收 link-url-pending；
// 「한국인」行不打标，出卡且带 switch-language 答法。
function dropmenuSnapshot(texts) {
  const box = { x: 0, y: 0, width: 210, height: 80 };
  const mkRow = (id, characters) => ({
    id, name: 'btn/切换语言', type: 'FRAME', absoluteBoundingBox: box,
    children: [{ id: id + '-t', name: '文字', type: 'TEXT', characters,
      absoluteBoundingBox: { x: 0, y: 0, width: 100, height: 20 }, style: { fontFamily: 'FakeSans', fontWeight: 400 } }],
  });
  const setNode = {
    id: 'dmset', name: 'dropmenu/多语言', type: 'COMPONENT_SET',
    componentPropertyDefinitions: { 'Property 1': { type: 'VARIANT', defaultValue: 'off', variantOptions: ['off', 'on'] } },
    children: [
      { id: 'dmv0', name: 'Property 1=off', type: 'COMPONENT', absoluteBoundingBox: box, children: [] },
      { id: 'dmv1', name: 'Property 1=on', type: 'COMPONENT', absoluteBoundingBox: box, children: [
        { id: 'dmlist', name: 'list/多语言按钮', type: 'FRAME', absoluteBoundingBox: box, children: texts.map((text, index) => mkRow('row' + index, text)) },
      ] },
    ],
  };
  const inst = {
    id: 'dm1', name: 'dropmenu/多语言', type: 'INSTANCE', componentId: 'dmv1',
    componentProperties: { 'Property 1': { value: 'on', type: 'VARIANT' } },
    absoluteBoundingBox: box,
    children: [{ id: 'Idm1;dmlist', name: 'list/多语言按钮', type: 'FRAME', absoluteBoundingBox: box,
      children: texts.map((text, index) => mkRow('Idm1;row' + index, text)) }],
  };
  return {
    fileKey: 'TESTFILEKEY', fileVersion: '1',
    document: { id: '1:2', name: '测试', type: 'CANVAS', children: [
      frame('10:1', 'cn_pc', [
        frame('10:2', 'sec/1-首页', [inst], { absoluteBoundingBox: { x: 0, y: 0, width: 1920, height: 1080 } }),
        setNode,
      ], { absoluteBoundingBox: { x: 0, y: 0, width: 1920, height: 1080 } }),
    ] },
  };
}

test('collectB2：lang-option 打通义务与待办——4 条 determined 语言义务进 link-url-pending，「한국인」行出卡带切语言答法', () => {
  const result = collectB2({
    snapshot: dropmenuSnapshot(['简体中文', '繁體中文', 'English', '日本語', '한국인']),
    scope: { platform: 'pc', languages: ['cn'], baseLanguage: 'cn' },
    config: {}, fontDiscovery,
  });
  const languageRows = result.obligations.obligations.filter((row) => row.kind === 'language-action');
  assert.equal(languageRows.length, 4, '四条自称表行各一条语言义务');
  for (const row of languageRows) {
    assert.equal(row.status, 'determined');
    assert.equal(row.contract.url, null);
    assert.ok(['cn', 'tw', 'en', 'jp', 'kr'].includes(row.contract.language));
    assert.match(row.contract.key, /^language-[a-f0-9]{16}$/);
    assert.equal(row.evidence.via, 'self-name');
  }
  // 编译期打标口径的投影：组件集定义内部的展平副本（宿主是变体）不产生义务
  assert.ok(languageRows.every((row) => row.subject.id.startsWith('Idm1;')), '只有页实例行，变体定义内部不算');
  // todos 含 link-url-pending 且带语言标识
  const langTodos = result.todos.filter((row) => row.kind === 'link-url-pending' && row.language);
  assert.equal(langTodos.length, 4, '语言行进 link-url-pending 待办');
  assert.deepEqual(langTodos.map((row) => row.language).sort(), ['cn', 'en', 'jp', 'tw'].sort());
  for (const todo of langTodos) {
    assert.ok(todo.locations.some((loc) => loc.end === 'pc' && String(loc.nodeId).startsWith('Idm1;')));
    assert.equal(todo.blocking, false);
  }
  // 「한국인」行：不打标、不出义务，仍出卡一次由人确认，卡上有切语言答法
  assert.ok(!languageRows.some((row) => row.subject.id === 'Idm1;row4'));
  const cards = result.questions.filter((card) => card.type === 'obligation' && card.object === 'variant-action');
  assert.equal(cards.length, 1, '只有 한국인 行出卡');
  assert.equal(cards[0].locations[0].nodeId, 'row4');
  const option = cards[0].options.find((item) => item.id === 'switch-language');
  assert.ok(option, '卡面带 switch-language 答法');
  assert.deepEqual(option.extra, ['locale']);
  assert.equal(option.value.url, null);
  assert.equal(option.value.action, 'open-link');
});
