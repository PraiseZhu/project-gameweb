import assert from 'node:assert/strict';
import { test } from 'node:test';

// fit 链修复回归（2026-12-14，真数据实证）：
// 1) font-scale 规则不得引用不存在的 --line-height（calc(var(--undefined)) 整句失效，
//    行高永远缩不动，单行盒恒高溢出）。
// 2) font-scale 不再强行写 line-height：百分比行高（--leading %）随字号自动等比。
// 3) semantic-wrap 只作用于当前宽度溢出的行；纯高度溢出或宽已够的行不被换行
//    （单行盒一换行两行高度必爆）。
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const src = readFileSync(fileURLToPath(new URL('../src/e-multilang/e-build.mjs', import.meta.url)), 'utf8');

test('font-scale 规则不引用不存在的 --line-height 变量', () => {
  assert.ok(!src.includes('var(--line-height)'), 'must not use undefined --line-height');
});

test('font-scale 规则只写字号，不写行高（百分比行高随字号自动等比）', () => {
  const rule = src.match(/localeSelector\(locale\.tag, change\.id\) \+ '([^']+)'/);
  assert.ok(rule, 'font-scale rule exists');
  assert.ok(rule[1].includes('font-size:calc(var(--font-size)'));
  assert.ok(!rule[1].includes('line-height'), 'no line-height clause');
});

test('semantic-wrap 跳过当前宽度不溢出的行（防单行盒换行撑爆高度）', () => {
  assert.ok(src.includes('row.overflowH && !row.currentOverflowW'), 'skip condition present');
  // 跳过条件出现两处：applicable 的整步不适用判断（2026-12-16 starvation 修复新增）
  // 与行级 continue。行级 continue 附近必须仍保留宽溢出行的 pre-wrap 规则。
  const indices = [];
  let at = -1;
  while ((at = src.indexOf('row.overflowH && !row.currentOverflowW', at + 1)) >= 0) indices.push(at);
  assert.ok(indices.some((idx) => src.slice(idx - 100, idx + 400).includes('pre-wrap')),
    'wrap rule still exists for width-overflow rows near the row-level skip');
});

test('观测合并跟踪本轮溢出（currentOverflowW/currentOverflowH）', () => {
  assert.ok(src.includes('currentOverflowW:row.overflowW ?? row.overflow'));
  assert.ok(src.includes('currentOverflowH:row.overflowH ?? row.overflow'));
});
