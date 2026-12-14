import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { sha256Hex } from '../src/canonical.mjs';
import { byteDigest } from '../src/handoff-check.mjs';
import { OBLIGATIONS_RULE } from '../src/obligations.mjs';
import { auditDataPresentation } from '../src/c-check/data-presentation.mjs';
import { auditObligations } from '../src/c-check/source-audit.mjs';
import { judgeStateFaces, offlineImageProbeOk, pageAssetPaths, prematureAssets, readStateFaces } from '../src/c-check/browser-audit.mjs';
import { runtime } from '../src/c-page-runtime.mjs';
import { compareOnePage } from '../../stop1-figma-pixel/tool/src/one-page-pixel.mjs';
import { loadPngApi } from '../../stop1-figma-pixel/tool/src/png-compare.mjs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { skipWithoutPlaywright, skipWithoutPngjs } from './helpers/env.mjs';

const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');

test('empty none 不要求空态，画了空态仍要求可见，箭头隐藏仍要查', { skip: skipWithoutPlaywright() }, async () => {
  const { browser } = await launchChromium();
  try {
    const page = await browser.newPage();
    const html = (empty, arrow) => '<main data-device="pc"><div id="owner"><div id="list"></div>'
      + '<div data-empty-for="list"' + (empty ? ' style="display:block;width:40px;height:20px"' : ' hidden') + '>暂无</div>'
      + '<button id="next"' + (arrow ? '' : ' hidden inert') + '>下</button></div></main>';
    const config = { actions: { next: { type: 'next-page', targets: ['owner'] } },
      bindings: { list: { data: { kind: 'list', path: ['players'] } }, owner: { pagination: { list: 'list', perPage: 4 } } } };
    const sample = { id: 'empty', data: { players: [] } };
    const run = async (empty, arrow, emptyNone) => {
      await page.setContent(html(empty, arrow));
      const results = [];
      await auditDataPresentation({ page, end: 'pc', config, sample, emptyNone, add: (_d, _id, ok) => results.push(ok) });
      return results;
    };
    assert.deepEqual(await run(false, false, { list: true }), [true], '没画空态且数量为 0 时通过');
    assert.deepEqual(await run(false, false, undefined), [false], '画了空态但没显示时不通过');
    assert.deepEqual(await run(true, false, undefined), [true], '空态可见时通过');
    assert.deepEqual(await run(false, true, { list: true }), [false], '空态 none 仍要求箭头隐藏');
  } finally { await browser.close(); }
});

test('D13 list-empty 跟着数量为 0 的 D09', () => {
  const obligations = [{ id: 'le', kind: 'list-empty', end: 'pc', status: 'determined', basis: 'test',
    subject: { id: 'list', scope: 'page' }, evidence: {}, contract: { empty: 'none', successOnly: true } }];
  const body = { ruleVersion: OBLIGATIONS_RULE, obligations };
  const source = { ...body, digest: sha256Hex(body) };
  const bytes = Buffer.from(JSON.stringify(source));
  const meta = { obligations: { digest: source.digest, version: OBLIGATIONS_RULE, sha256: byteDigest(bytes) },
    nodes: [{ end: 'pc', scope: 'page', nodeId: 'list', domId: 'list' }] };
  const d09 = (status) => [{ check: 'D09', status, target: 'list:presentation:empty', detail: { count: 0 } }];
  const row = (browser) => auditObligations(bytes, meta, { actions: {} }, browser)[0];
  assert.equal(row(d09('pass')).status, 'pass');
  assert.equal(row(d09('fail')).status, 'fail');
});

test('分页藏起的状态行先翻页再读，缺的状态面仍报出', { skip: skipWithoutPlaywright() }, async () => {
  const { browser } = await launchChromium();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.setContent('<div data-device="pc"><section id="s" data-screen="1" class="is-current"><div id="owner" data-carousel="c" style="width:200px;height:80px"><div id="list">'
      + '<div id="a" data-carousel-item data-item-key="a" data-row-index="0"><div data-state-host="shown" data-variant-value="已确认" style="width:20px;height:20px">已确认</div></div>'
      + '<div id="b" data-carousel-item data-item-key="b" data-row-index="1" hidden inert><div data-state-host="host" data-variant-value="待确认" style="width:20px;height:20px">待确认</div></div>'
      + '</div></div></section></div>');
    await page.evaluate((config) => { window.OnePageConfig = config; }, { language: 'zh-CN', actions: {}, components: {},
      bindings: { owner: { pagination: { kind: 'cards', list: 'list', perPage: 1 } } } });
    await page.addScriptTag({ content: '(' + runtime.toString() + ')();' });
    const plan = [{ hostId: 'pc:host', marker: 'host', stateKey: 'rank', screenId: 's' }];
    const facts = await page.evaluate(readStateFaces, plan);
    const row = facts.find((item) => item.value === '待确认');
    assert.equal(row?.visibleCount, 1);
    assert.ok(judgeStateFaces([{ hostId: 'pc:host', stateKey: 'rank', label: '不存在' }], facts).some((item) => item.startsWith('state-missing:')));
  } finally { await browser.close(); }
});

test('离线兜底只算探针开始后的增量，真失败仍报出', () => {
  const cases = [
    [{ rendered: [{ fallback: true }], attempts: 1 }, true],
    [{ rendered: [{ fallback: true }], attempts: 0, prior: 1 }, true],
    [{ rendered: [{ fallback: true }, { fallback: true }], attempts: 0, prior: 1 }, true],
    [{ rendered: [{ fallback: true }], attempts: 0 }, false],
    [{ rendered: [{ fallback: true }], attempts: 1, prior: 1 }, false],
    [{ rendered: [{ fallback: true }], attempts: 2 }, false],
    [{ rendered: [{ fallback: false }], attempts: 1 }, false],
    [{ rendered: [], attempts: 1 }, false],
  ];
  for (const [input, expected] of cases) assert.equal(offlineImageProbeOk(input), expected);
});

test('首屏计数只看当前页自己的请求', { skip: skipWithoutPlaywright() }, async () => {
  const { browser } = await launchChromium();
  try {
    const open = async (url) => {
      const page = await browser.newPage();
      await page.route('**/*', (route) => route.fulfill({ status: 200, body: 'ok', contentType: 'text/plain' }));
      const paths = pageAssetPaths(page, new URL(url).origin);
      await page.goto(url);
      return { page, paths };
    };
    const early = await open('http://page-a.invalid/assets/early.webp');
    const first = await open('http://page-b.invalid/cn.html');
    assert.deepEqual(prematureAssets(first.paths, ['assets/early.webp']), []);
    // load 事件之后的请求不算 premature（xdsite-first-load）：空闲预取/后续导航
    // 不阻塞首屏渲染，只有 load 前发出的非首屏资产才违反初始网络约束。
    await first.page.goto('http://page-b.invalid/assets/early.webp');
    assert.deepEqual(prematureAssets(first.paths, ['assets/early.webp']), []);
    // load 前发出的非首屏资产仍然拦截：直接构造带 loadBoundary 的序列验证边界逻辑。
    const boundaryPaths = ['cn.html', 'assets/early.webp', 'assets/late.webp'];
    boundaryPaths.loadBoundary = 2;
    assert.deepEqual(prematureAssets(boundaryPaths, ['assets/early.webp', 'assets/late.webp']), ['assets/early.webp']);
    boundaryPaths.loadBoundary = null;
    assert.deepEqual(prematureAssets(boundaryPaths, ['assets/early.webp', 'assets/late.webp']), ['assets/early.webp', 'assets/late.webp']);
    await early.page.close();
    await first.page.close();
  } finally { await browser.close(); }
});

test('小元素抗锯齿放行，整数错位、缺图、换图和大图差异仍报出', { skip: skipWithoutPngjs() }, async () => {
  const { PNG } = await loadPngApi();
  const paint = (w, h, fn) => {
    const png = new PNG({ width: w, height: h });
    for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) {
      const [r, g, b] = fn(x, y);
      const i = (y * w + x) * 4;
      png.data[i] = r; png.data[i + 1] = g; png.data[i + 2] = b; png.data[i + 3] = 255;
    }
    return png;
  };
  const glyph = (w, shift = 0) => paint(w, w, (x, y) => {
    const X = x - shift;
    const on = X >= 4 && X < w - 4 && y >= 4 && y < w - 4 && !(X >= 10 && X < w - 10 && y >= 10 && y < w - 10);
    return on ? [20, 30, 160] : [240, 240, 245];
  });
  const copyOf = (base, edits) => paint(base.width, base.height, (x, y) => {
    const edited = edits.find((spot) => spot.x === x && spot.y === y);
    if (edited) return edited.color;
    const i = (y * base.width + x) * 4;
    return [base.data[i], base.data[i + 1], base.data[i + 2]];
  });
  const fringe = (base, count = 55) => {
    const edge = new Uint8Array(base.width * base.height);
    for (let y = 0; y < base.height; y += 1) for (let x = 0; x < base.width; x += 1) {
      const i = (y * base.width + x) * 4;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= base.width || ny >= base.height) continue;
        if (base.data[i] !== base.data[(ny * base.width + nx) * 4]) { edge[y * base.width + x] = 1; break; }
      }
    }
    const ring = [];
    for (let y = 1; y < base.height - 1; y += 1) for (let x = 1; x < base.width - 1; x += 1) {
      if (edge[y * base.width + x]) continue;
      if ([[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => edge[(y + dy) * base.width + x + dx])) ring.push({ x, y, color: [0, 255, 0] });
    }
    return copyOf(base, ring.slice(0, count));
  };
  const compare = async (baseline, actual) => {
    const reference = PNG.sync.write(baseline);
    const screenshot = PNG.sync.write(actual);
    return (await compareOnePage({ reference, screenshot, viewport: { width: baseline.width, height: baseline.height },
      referenceSha256: hash(reference), binding: hash('page'), write: () => 'x' })).status;
  };
  const icon = glyph(27);
  const wide = paint(100, 100, (x, y) => (y * 100 + x < 700 ? [0, 0, 0] : [255, 255, 255]));
  const cases = [
    [icon, fringe(icon), 'pass'],
    [glyph(66), fringe(glyph(66), 320), 'pass'],
    [glyph(66), copyOf(glyph(66), Array.from({ length: 320 }, (_, n) => ({ x: 24 + n % 8, y: 22 + (n / 8 | 0), color: [200, 20, 20] }))), 'fail'],
    [icon, copyOf(icon, Array.from({ length: 50 }, (_, n) => ({ x: 5 + n % 5, y: 6 + (n / 5 | 0), color: [200, 20, 20] }))), 'fail'],
    [icon, glyph(27, 1), 'fail'],
    [icon, paint(27, 27, () => [255, 255, 255]), 'fail'],
    [icon, paint(27, 27, (x, y) => (Math.hypot(x - 13, y - 13) < 8 ? [200, 20, 20] : [240, 240, 245])), 'fail'],
    [paint(100, 100, () => [255, 255, 255]), wide, 'fail'],
  ];
  for (const [baseline, actual, expected] of cases) assert.equal(await compare(baseline, actual), expected);
});
