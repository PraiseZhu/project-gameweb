import assert from 'node:assert/strict';
import { test } from 'node:test';
import { matchTranslations } from '../src/translations.mjs';

// 多行格拆行匹配（2026-12-14 Lead 裁定）：翻译表一格多行（\n 分隔），稿上拆成多个节点。
// 节点文字等于某格某一行（规范化比较）即命中，取外语格同序号那一行。行数不一致拦下报错。

const values = [
  ['简中', '英语', '繁中', '韩语'],
  ['赛季前瞻  1月8日 20:00\n赛季开启  1月15日10:00',
   'WATCH THE PREVIEW:Jan 8, 9 AM PST\nNEW SEASON LAUNCH: Jan 14, 6 PM PST',
   '賽季前瞻發佈會：1月8日 20:00\n全新賽季開啟：1月15日 10:00',
   '시즌 프리뷰 라이브 방송: 1월8일 21:00\n시즌 오픈 시간: 1월15일 11:00'],
];
const columns = [
  { index: 0, lang: 'cn' }, { index: 1, lang: 'en' }, { index: 2, lang: 'tw' }, { index: 3, lang: 'kr' },
];
const run = (texts, vals = values) => matchTranslations({ values: vals, columns, batches: [], selectedBatchIds: null, texts, targetLanguages: ['en', 'tw', 'kr'] });

test('节点文字等于多行格第二行 → 取外语格第二行', () => {
  const out = run([{ characters: '赛季开启  1月15日10:00', nodeId: 'n1', end: 'mobile' }]);
  assert.equal(out.matched.length, 1);
  assert.equal(out.matched[0].byLang.en, 'NEW SEASON LAUNCH: Jan 14, 6 PM PST');
  assert.equal(out.matched[0].byLang.tw, '全新賽季開啟：1月15日 10:00');
});

test('节点文字等于多行格第一行 → 取外语格第一行', () => {
  const out = run([{ characters: '赛季前瞻  1月8日 20:00', nodeId: 'n2', end: 'mobile' }]);
  assert.equal(out.matched[0].byLang.en, 'WATCH THE PREVIEW:Jan 8, 9 AM PST');
});

test('规范化匹配：多余空白与标点差异不碍命中', () => {
  const out = run([{ characters: '赛季开启 1月15日 10:00', nodeId: 'n3', end: 'mobile' }]);
  assert.equal(out.matched.length, 1);
});

test('外语格行数与简中不一致 → 显式拦下报错', () => {
  const bad = JSON.parse(JSON.stringify(values));
  bad[1][1] = 'ONLY ONE LINE';
  assert.throws(() => run([{ characters: '赛季开启  1月15日10:00', nodeId: 'n4', end: 'mobile' }], bad), /行数与简中不一致/);
});

test('整格完全匹配优先于拆行（行为不变）', () => {
  const out = run([{ characters: values[1][0], nodeId: 'n5', end: 'mobile' }]);
  assert.equal(out.matched.length, 1);
  assert.ok(out.matched[0].byLang.en.includes('\n'), 'whole-cell keeps multiline translation');
});

// 标题+日期成对拆分（2026-12-14 Lead 裁定第二轮）：稿面把行拆成标题/日期两个相邻节点。
// 简中行连续空白切两段且分别等于相邻节点时，外语行按分隔冒号（前字符非数字者，唯一）切两段。

const pairTexts = [
  { characters: '赛季前瞻', nodeId: 'p-t1', end: 'pc', section: 1 },
  { characters: '1月8日  20:00', nodeId: 'p-d1', end: 'pc', section: 1 },
  { characters: '赛季开启', nodeId: 'p-t2', end: 'pc', section: 1 },
  { characters: '1月15日  10:00', nodeId: 'p-d2', end: 'pc', section: 1 },
];
const runPair = (vals, txts = pairTexts) => matchTranslations({ values: vals, columns, batches: [], selectedBatchIds: null, texts: txts, targetLanguages: ['en', 'tw', 'kr'] });

test('成对拆分：标题节点拿冒号前段，日期节点拿冒号后段', () => {
  const out = runPair(values);
  const byId = Object.fromEntries(out.matched.map((m) => [m.nodeId, m.byLang]));
  assert.equal(byId['p-t1'].en, 'WATCH THE PREVIEW');
  assert.equal(byId['p-d1'].en, 'Jan 8, 9 AM PST');
  assert.equal(byId['p-t2'].kr, '시즌 오픈 시간');
  assert.equal(byId['p-d2'].kr, '1월15일 11:00');
  assert.equal(byId['p-t1'].tw, '賽季前瞻發佈會');
  assert.equal(byId['p-d1'].tw, '1月8日 20:00');
});

test('成对拆分：时间里的冒号（digit 相邻）不算分隔', () => {
  // en 行 PST 时间无 digit:colon 形态也能命中；kr 行 1월8일 21:00 尾部含时间冒号不干扰
  const out = runPair(values);
  assert.equal(out.matched.length, 4);
});

test('成对拆分：外语行无分隔冒号 → 拦下报错', () => {
  const bad = JSON.parse(JSON.stringify(values));
  bad[1][1] = 'WATCH THE PREVIEW Jan 8\nNEW SEASON LAUNCH Jan 14';
  assert.throws(() => runPair(bad), /分隔冒号缺失或不唯一/);
});

test('成对拆分：多个分隔候选冒号 → 拦下报错不猜', () => {
  const bad = JSON.parse(JSON.stringify(values));
  bad[1][1] = 'WATCH: THE PREVIEW: Jan 8\nNEW SEASON LAUNCH: Jan 14, 6 PM PST';
  assert.throws(() => runPair(bad), /分隔冒号缺失或不唯一/);
});

test('成对拆分：日期对不上相邻节点 → 保持 pending 不报错', () => {
  const txts = [
    { characters: '赛季前瞻', nodeId: 'q-t1', end: 'pc', section: 1 },
    { characters: '1月9日 20:00', nodeId: 'q-d1', end: 'pc', section: 1 },
  ];
  const out = runPair(values, txts);
  assert.equal(out.matched.length, 0);
  assert.equal(out.pending.length, 2);
});

test('成对拆分：不同端/不同屏不成对', () => {
  const txts = [
    { characters: '赛季前瞻', nodeId: 'x-t1', end: 'pc', section: 1 },
    { characters: '1月8日  20:00', nodeId: 'x-d1', end: 'mobile', section: 1 },
  ];
  const out = runPair(values, txts);
  assert.equal(out.matched.length, 0);
});
