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

test('collectB2：dropmenu 非语言行仍按原逻辑处理（出卡且卡覆盖不报）', () => {
  const result = collectModules([
    frame('22:1', 'dropmenu/语言', [
      frame('22:2', 'btn/普通选项'),
    ]),
  ]);
  const cards = buttonCards(result);
  assert.ok(cards.some((card) => (card.locations || []).some((loc) => loc.nodeId === '22:2')),
    '非语言行仍要出按钮卡：' + JSON.stringify(result.questions));
  // 卡覆盖后不重复报 ACTION_MISSING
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
