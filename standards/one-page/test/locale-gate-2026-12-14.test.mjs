import { test } from 'node:test';
import assert from 'node:assert/strict';
import { missingLangVariants } from '../src/fonts-b2.mjs';
import { applyAnswers } from '../src/apply-answers.mjs';

// 追加任务2：LANG_VARIANT_MISSING 按组件集实际提供的变体判定，不按实例所选变体。
function inv({ setId, setName, variants, instances }) {
  return {
    nodes: [
      ...instances.map((n) => ({ ...n, role: 'img', type: 'INSTANCE' })),
    ],
    attachments: {
      componentSets: [{ id: setId, name: setName, variants }],
    },
  };
}

test('组件集四语变体齐全：实例选 cn 不报 LANG_VARIANT_MISSING（误报修复）', () => {
  const inventory = inv({
    setId: 'set1', setName: 'img/LOGO',
    variants: [
      { id: 'v-cn', name: 'lang=cn', type: 'COMPONENT', componentProperties: { 'lang#1': { value: 'cn' } } },
      { id: 'v-tw', name: 'lang=tw', type: 'COMPONENT', componentProperties: { 'lang#1': { value: 'tw' } } },
      { id: 'v-en', name: 'lang=en', type: 'COMPONENT', componentProperties: { 'lang#1': { value: 'en' } } },
      { id: 'v-kr', name: 'lang=kr', type: 'COMPONENT', componentProperties: { 'lang#1': { value: 'kr' } } },
    ],
    instances: [{ id: 'p1', name: 'img/LOGO', componentId: 'v-cn', langs: ['cn'], status: 'determined', scope: 'page' }],
  });
  const result = missingLangVariants({ pc: inventory }, ['cn', 'tw', 'en', 'kr']);
  assert.equal(result.length, 0, '变体齐全不报');
});

test('组件集只有 cn 一个合法变体：不算跟语言，不报', () => {
  const inventory = inv({
    setId: 'set1', setName: 'img/x',
    variants: [
      { id: 'v-cn', name: 'lang=cn', type: 'COMPONENT', componentProperties: { 'lang#1': { value: 'cn' } } },
      { id: 'v-other', name: 'lang=other', type: 'COMPONENT', componentProperties: { 'lang#1': { value: 'other' } } },
    ],
    instances: [{ id: 'p1', name: 'img/x', componentId: 'v-cn', langs: ['cn'], status: 'determined', scope: 'page' }],
  });
  const result = missingLangVariants({ pc: inventory }, ['cn', 'tw', 'en', 'kr']);
  assert.equal(result.length, 0, '单变体不算跟语言');
});

test('组件集真缺变体：报缺，且指明缺哪些', () => {
  const inventory = inv({
    setId: 'set1', setName: 'img/x',
    variants: [
      { id: 'v-cn', name: 'lang=cn', type: 'COMPONENT', componentProperties: { 'lang#1': { value: 'cn' } } },
      { id: 'v-tw', name: 'lang=tw', type: 'COMPONENT', componentProperties: { 'lang#1': { value: 'tw' } } },
    ],
    instances: [{ id: 'p1', name: 'img/x', componentId: 'v-cn', langs: ['cn'], status: 'determined', scope: 'page' }],
  });
  const result = missingLangVariants({ pc: inventory }, ['cn', 'tw', 'en', 'kr']);
  assert.equal(result.length, 1);
  assert.ok(result[0].missing.includes('en'), 'en 缺');
  assert.ok(result[0].missing.includes('kr'), 'kr 缺');
  assert.ok(!result[0].missing.includes('cn') && !result[0].missing.includes('tw'), 'cn/tw 不缺');
});

// 追加任务3：font-map 修订通道
function baseConfig() {
  return {
    fonts: {
      faces: { 'Noto Serif SC/700': { cn: 'res-cn', kr: 'res-cn', tw: 'res-cn' } },
      resources: { 'res-cn': { file: 'fonts/x.ttf', license: 'ok 已确认商用且允许网页再分发', evidence: 'e' } },
    },
    bindings: {},
    meta: { answers: {}, migrations: [] },
  };
}

test('font-map-revision：修订 kr/tw 映射并留审计', () => {
  const config = baseConfig();
  const result = applyAnswers({
    config, questions: [],
    answers: { answers: [{
      id: 'font-map-revision',
      fingerprint: 'font-map-revision',
      value: { mappings: {
        'Noto Serif SC/700': {
          kr: { resourceId: 'noto-serif-kr-700', file: 'fonts/NotoSerifKR-VF.ttf', weights: [400, 700], format: 'ttf', source: 'fontlibrary', digest: 'sha256-x', license: 'SIL OFL 1.1 已确认商用且允许网页再分发', evidence: 'e' },
          tw: { resourceId: 'noto-serif-hk-700', file: 'fonts/NotoSerifHK-VF.ttf', weights: [400, 700], format: 'ttf', source: 'fontlibrary', digest: 'sha256-x', license: 'SIL OFL 1.1 已确认商用且允许网页再分发', evidence: 'e' },
        },
      } },
    }] },
  });
  const out = result;
  const f = out.fonts.faces['Noto Serif SC/700'];
  assert.equal(f.kr, 'noto-serif-kr-700', 'kr 改映射');
  assert.equal(f.tw, 'noto-serif-hk-700', 'tw 改映射');
  assert.equal(f.cn, 'res-cn', 'cn 不动');
  const revs = out.meta.fontMapRevisions;
  assert.equal(revs.length, 1, '审计留痕');
  assert.equal(revs[0].entries.length, 2);
  assert.equal(revs[0].entries.find((e) => e.lang === 'kr').before, 'res-cn', 'before 是旧映射');
});

test('font-map-revision：错误指纹拒绝', () => {
  assert.throws(() => applyAnswers({
    config: baseConfig(), questions: [],
    answers: { answers: [{
      id: 'font-map-revision', fingerprint: 'wrong',
      value: { mappings: { 'Noto Serif SC/700': { kr: { resourceId: 'x' } } } },
    }] },
  }), /指纹已过期/);
});

// 追加任务1：E 入口外语闸——空闸放行、有项硬拦
test('E 入口外语闸：无移交项放行，有项硬拦且指明问题', async () => {
  const { assertLocaleGate } = await import('../src/e-multilang/e-build.mjs');
  assert.doesNotThrow(() => assertLocaleGate([]));
  assert.doesNotThrow(() => assertLocaleGate(null));
  assert.throws(
    () => assertLocaleGate([{ code: 'FONT_GLYPH', lang: 'kr', object: 'Noto Serif SC/700', missing: '缺字：가' }]),
    (error) => error.code === 'LOCALE_GATE' && /Noto Serif SC\/700/.test(error.message) && /修字体映射/.test(error.message),
  );
});
