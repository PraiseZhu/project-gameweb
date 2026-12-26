// issue #373 回归：单轮内跨视口合并同一 row.id 时，occluded / occludedOutsideRects /
// zOrderOccluded 必须粘滞聚合，不得被后续正常视口覆盖；E 发布前逐视口自检对齐 f-proof.mjs。
// 全部用例使用通用合成数据，不引用任何真实项目路径或生产树。
import assert from 'node:assert/strict';
import test from 'node:test';
import { assertBrowserObservationsClean, planAdjustments } from '../src/e-multilang/e-build.mjs';

const COPY_ID = 'copy-viewport-body';

function makeLocale() {
  return {
    lang: 'en', tag: 'en',
    rows: [{
      end: 'mobile', id: COPY_ID, screen: 's1', parent: 'p1', role: 'copy',
      box: { w: 680, h: 68 }, ceiling: { w: 750, h: 181 },
      hug: { direction: 'left', maxWidth: 750 },
    }],
    rules: new Set(), lists: { adjustments: [] },
  };
}

function makeRow({ grown = false, overflow = false, occluded = false, occludedOutsideRects = 0, occludedRects = 0, fontLoaded = true } = {}) {
  return {
    id: COPY_ID, end: 'mobile', screen: 's1', parent: 'p1', role: 'copy',
    box: { w: 680, h: 68 }, ceiling: { w: 750, h: 181 },
    hug: { direction: 'left', maxWidth: 750 }, grown,
    fontLoaded, fontPx: 16, designFontPx: 16, fontSource: 16, unit: 1,
    overflow, overflowW: overflow, overflowH: false,
    occluded, occludedRects, occludedOutsideRects,
  };
}

function record(width, height, row) {
  return { end: width <= 600 ? 'mobile' : width <= 900 ? 'short' : 'pc', state: 's1', width, height, rows: [row] };
}

const normal = () => record(320, 568, makeRow());
const cleanLarge = () => record(1024, 768, makeRow());

function occlusionInViewport(width, height, opts = {}) {
  return record(width, height, makeRow({ occluded: true, occludedRects: 1, ...opts }));
}

test('issue #373 正例 1：单视口溢出驱动遮挡跨视口不被末视口覆盖，四步适配链自愈', () => {
  const locale = makeLocale();
  const build = (grown, mid) => [
    record(320, 568, makeRow({ grown })),
    record(844, 390, makeRow({ grown, ...mid })),
    record(1024, 768, makeRow({ grown })),
  ];
  const outside = { occluded: true, occludedOutsideRects: 1, occludedRects: 1 };

  const broken0 = planAdjustments(locale, build(false, outside), 0);
  assert.ok(Array.isArray(broken0) && broken0.some((row) => row.id === COPY_ID), 'round 0 应进入适配链');
  assert.equal(locale.rows[0].grown, true, 'step 0 应标记 grown');
  assert.ok(locale.lists.adjustments.some((item) => item.kind === 'box-grow'), 'round 0 应推进 box-grow');

  const broken1 = planAdjustments(locale, build(true, outside), 1);
  assert.ok(Array.isArray(broken1) && broken1.some((row) => row.id === COPY_ID), 'round 1 应推进而非被末视口覆盖放行');
  assert.ok([...locale.rules].some((rule) => rule.includes('white-space:pre-wrap')), 'step 1 应写 semantic-wrap');

  const broken2 = planAdjustments(locale, build(true, outside), 2);
  assert.ok(Array.isArray(broken2) && broken2.some((row) => row.id === COPY_ID), 'round 2 应推进');
  assert.ok([...locale.rules].some((rule) => rule.includes('letter-spacing:calc(var(--font-size) * -0.02)')), 'step 2 应写 letter-spacing');

  const broken3 = planAdjustments(locale, build(true, outside), 3);
  assert.ok(Array.isArray(broken3) && broken3.some((row) => row.id === COPY_ID), 'round 3 应推进');
  assert.ok([...locale.rules].some((rule) => rule.includes('font-size:calc(var(--font-size) * 0.75)')), 'step 3 应生成 font-size:calc(var(--font-size) * 0.75)');

  const healed = planAdjustments(locale, [
    record(320, 568, makeRow({ grown: true })),
    record(844, 390, makeRow({ grown: true, occluded: false, occludedOutsideRects: 0 })),
    record(1024, 768, makeRow({ grown: true })),
  ], 4);
  assert.deepEqual(healed, [], 'round 4 全视口 occluded:false 应返回 []');
});

test('issue #373 反例 1：单视口纯盒内真压字在首/中/末视口均立即硬停', () => {
  const positions = ['first', 'middle', 'last'];
  for (const position of positions) {
    const locale = makeLocale();
    const inside = occlusionInViewport(844, 390, { overflow: false, occludedOutsideRects: 0 });
    const records = position === 'first'
      ? [inside, normal(), cleanLarge()]
      : position === 'middle'
        ? [normal(), inside, cleanLarge()]
        : [normal(), cleanLarge(), inside];
    assert.throws(() => planAdjustments(locale, records, 0), /外语文案被遮挡/, `${position} 视口纯盒内压字必须立即硬停`);
  }
});

test('issue #373 反例 2：混合遮挡顺序无关，盒内真压字不被盒外遮挡/溢出视口掩盖', () => {
  const inside = occlusionInViewport(844, 390, { overflow: false, occludedOutsideRects: 0 });
  const outside = occlusionInViewport(1024, 768, { overflow: false, occludedOutsideRects: 1 });
  const overflowOnly = record(1024, 768, makeRow({ overflow: true, occluded: false, occludedOutsideRects: 0 }));
  const combos = [
    ['盒内+盒外(顺)', [inside, outside]],
    ['盒内+盒外(逆)', [outside, inside]],
    ['盒内+纯溢出(顺)', [inside, overflowOnly]],
    ['盒内+纯溢出(逆)', [overflowOnly, inside]],
  ];
  for (const [label, records] of combos) {
    const locale = makeLocale();
    assert.throws(() => planAdjustments(locale, records, 0), /外语文案被遮挡/, `${label} 必须立即硬停`);
  }
});

test('issue #373 反例 3：单视口溢出驱动遮挡四步耗尽仍严格拦截', () => {
  const locale = makeLocale();
  const build = (grown) => [
    record(320, 568, makeRow({ grown })),
    record(844, 390, makeRow({ grown, occluded: true, occludedRects: 1, occludedOutsideRects: 1 })),
    record(1024, 768, makeRow({ grown })),
  ];
  planAdjustments(locale, build(false), 0);
  planAdjustments(locale, build(true), 1);
  planAdjustments(locale, build(true), 2);
  planAdjustments(locale, build(true), 3);
  assert.throws(() => planAdjustments(locale, build(true), 4), /排版适配链四步用尽仍溢出（轮次耗尽）/);
});

test('issue #373 反例 4：assertBrowserObservationsClean 发布前自检对齐 f-proof.mjs', () => {
  const cleanRecord = { end: 'pc', state: 's1', width: 1280, height: 720,
    rows: [makeRow({ fontLoaded: true, overflow: false, occluded: false })] };
  assert.doesNotThrow(() => assertBrowserObservationsClean({ en: [cleanRecord] }, ['en']));

  const midOccluded = { end: 'short', state: 's1', width: 844, height: 390,
    rows: [makeRow({ fontLoaded: true, overflow: false, occluded: false }), makeRow({ fontLoaded: true, overflow: false, occluded: true })] };
  assert.throws(() => assertBrowserObservationsClean({ en: [cleanRecord, midOccluded] }, ['en']), /禁止发布/);

  const overflowRow = { ...cleanRecord, rows: [makeRow({ fontLoaded: true, overflow: true, occluded: false })] };
  assert.throws(() => assertBrowserObservationsClean({ en: [overflowRow] }, ['en']), /禁止发布/);

  const fontMissing = { ...cleanRecord, rows: [makeRow({ fontLoaded: false, overflow: false, occluded: false })] };
  assert.throws(() => assertBrowserObservationsClean({ en: [fontMissing] }, ['en']), /禁止发布/);

  const undefinedRow = makeRow({ fontLoaded: true, overflow: false, occluded: false });
  undefinedRow.occluded = undefined;
  const undefinedOccluded = { ...cleanRecord, rows: [undefinedRow] };
  assert.throws(() => assertBrowserObservationsClean({ en: [undefinedOccluded] }, ['en']), /禁止发布/);

  assert.throws(() => assertBrowserObservationsClean({}, ['en']), /缺语言记录/);
});
