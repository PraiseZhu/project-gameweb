import assert from 'node:assert/strict';
import { test } from 'node:test';
import { filterLocaleGateByRevisions } from '../src/e-multilang/e-build.mjs';
import { revisionTargets } from '../src/fonts-b2.mjs';

// E 入口外语闸字体修订豁免（2026-12-15 Lead 裁定，#263/4567f7d 语义）：
// 登记过的 tw→Noto Serif HK / kr→Noto Serif KR / Sans tw→Noto Sans TC 豁免；
// 未登记同族区域变体照旧拦；sha 漂移照旧拦。

const REVISIONS = [{
  at: '2026-12-14T13:15:24.885Z',
  entries: [
    { key: 'Noto Serif SC/700', lang: 'tw', before: 'library-aaa', after: 'library-hk' },
    { key: 'Noto Serif SC/700', lang: 'kr', before: 'library-bbb', after: 'library-kr' },
    { key: 'Noto Sans SC/300', lang: 'tw', before: 'library-ccc', after: 'library-tc' },
  ],
}];

function item(code, object, lang) {
  return { kind: 'font', code, lang, object, missing: '字体身份不符', locations: [] };
}

test('登记过的 tw→HK 映射且当前映射仍指向登记资源 → 豁免', () => {
  const revised = revisionTargets(REVISIONS);
  const faces = { 'Noto Serif SC/700': { tw: 'library-hk' } };
  const out = filterLocaleGateByRevisions([item('FONT_IDENTITY', 'Noto Serif SC/700', 'tw')], revised, faces);
  assert.equal(out.length, 0);
});

test('FONT_FILE 类同属豁免范围（身份不唯一/缺字等已对目标字体核验）', () => {
  const revised = revisionTargets(REVISIONS);
  const faces = { 'Noto Serif SC/700': { tw: 'library-hk' } };
  const out = filterLocaleGateByRevisions([item('FONT_FILE', 'Noto Serif SC/700', 'tw')], revised, faces);
  assert.equal(out.length, 0);
});

test('未登记的同族区域变体（如 en→Noto Serif JP 无修订）照旧拦下', () => {
  const revised = revisionTargets(REVISIONS);
  const faces = { 'Noto Serif SC/700': { en: 'library-jp' } };
  const out = filterLocaleGateByRevisions([item('FONT_IDENTITY', 'Noto Serif SC/700', 'en')], revised, faces);
  assert.equal(out.length, 1);
});

test('映射漂移（当前不再指向登记 ref）不豁免', () => {
  const revised = revisionTargets(REVISIONS);
  const faces = { 'Noto Serif SC/700': { tw: 'library-drifted' } };
  const out = filterLocaleGateByRevisions([item('FONT_IDENTITY', 'Noto Serif SC/700', 'tw')], revised, faces);
  assert.equal(out.length, 1);
});

test('非 font 类或非身份类条目不受影响', () => {
  const revised = revisionTargets(REVISIONS);
  const faces = { 'Noto Serif SC/700': { tw: 'library-hk' } };
  const items = [
    { kind: 'variant', code: 'LANG_VARIANT_MISSING', lang: 'tw', object: 'img/x', missing: 'x', locations: [] },
    item('FONT_GLYPH', 'Noto Serif SC/700', 'tw'),
  ];
  const out = filterLocaleGateByRevisions(items, revised, faces);
  assert.equal(out.length, 2);
});

test('无修订登记时一切照旧', () => {
  const out = filterLocaleGateByRevisions([item('FONT_IDENTITY', 'Noto Serif SC/700', 'tw')], new Map(), {});
  assert.equal(out.length, 1);
});

test('只取最新一条修订（同键后写覆盖先写）', () => {
  const revised = revisionTargets([
    { entries: [{ key: 'Noto Serif SC/700', lang: 'tw', after: 'library-old' }] },
    { entries: [{ key: 'Noto Serif SC/700', lang: 'tw', after: 'library-new' }] },
  ]);
  assert.equal(revised.get('Noto Serif SC/700|tw'), 'library-new');
  const faces = { 'Noto Serif SC/700': { tw: 'library-new' } };
  assert.equal(filterLocaleGateByRevisions([item('FONT_IDENTITY', 'Noto Serif SC/700', 'tw')], revised, faces).length, 0);
});
