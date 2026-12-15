import assert from 'node:assert/strict';
import { test } from 'node:test';

// fit 链修复回归（2026-12-14，真数据实证）：
// 1) font-scale 规则不得引用不存在的 --line-height（calc(var(--undefined)) 整句失效，
//    行高永远缩不动，单行盒恒高溢出）。
// 2) font-scale 不再强行写 line-height：百分比行高（--leading %）随字号自动等比。
// 3) semantic-wrap 只作用于当前宽度溢出的行；纯高度溢出或宽已够的行不被换行
//    （单行盒一换行两行高度必爆）。
import { readFileSync } from 'node:fs';
import { fitGroups } from '../src/e-multilang/locale-css-fit.mjs';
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

// 对称分栏 fitGroups（2026-12-17 Lead 时间组裁定）：带 splitGroup 的行跨卡成组，
// 标题对标题、日期对日期——两侧同步缩放/换行，不允许一边大一边小。
test('fitGroups：splitGroup 行按条带与 y 带跨卡成组，普通行不受影响', () => {
  const mk = (id, extra) => ({ id, end: 'pc', screen: 'sec1', parent: 'frame1', role: 'copy', overflow: true, fontPx: 30, designFontPx: 30, box: { w: 100, h: 30 }, ...extra });
  const sg = (band, side) => ({ divider: 2686, stripAbsX: 1619, stripW: 2143, band, side, key: 'img-x' });
  const t1 = mk('t1', { parent: 'cardA', splitGroup: sg(0, 'left') });
  const t2 = mk('t2', { parent: 'cardB', splitGroup: sg(0, 'right') });
  const d1 = mk('d1', { parent: 'cardA', splitGroup: sg(2, 'left') });
  const d2 = mk('d2', { parent: 'cardB', splitGroup: sg(2, 'right') });
  const other = mk('other');
  const groups = fitGroups([t1, t2, d1, d2, other]);
  const titleGroup = groups.find((g) => g.some((r) => r.id === 't1'));
  const dateGroup = groups.find((g) => g.some((r) => r.id === 'd1'));
  const otherGroup = groups.find((g) => g.some((r) => r.id === 'other'));
  assert.equal(new Set(titleGroup.map((r) => r.id)).size, 2);
  assert.deepEqual(new Set(titleGroup.map((r) => r.id)), new Set(['t1', 't2']), '两标题跨卡同组');
  assert.deepEqual(new Set(dateGroup.map((r) => r.id)), new Set(['d1', 'd2']), '两日期跨卡同组');
  assert.equal(otherGroup.length, 1, '普通行不并入分栏组');
  assert.notEqual(titleGroup, dateGroup, '标题与日期不同组（各自统一缩放）');
});
