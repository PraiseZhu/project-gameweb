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
