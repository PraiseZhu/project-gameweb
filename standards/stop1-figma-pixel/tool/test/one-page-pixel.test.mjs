import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { loadPngApi } from '../src/png-compare.mjs';
import { compareOnePage } from '../src/one-page-pixel.mjs';

const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');

test('one-page 校验三图、指纹、有效像素、严格尺寸与关键局部差异', async () => {
  const { PNG } = await loadPngApi();
  const white = new PNG({ width: 20, height: 20 });
  white.data.fill(255);
  const different = new PNG({ width: 20, height: 20 });
  different.data.fill(255);
  for (let channel = 0; channel < 3; channel++) different.data[channel] = 0;
  const reference = PNG.sync.write(white);
  const screenshot = PNG.sync.write(different);
  const artifacts = new Map();
  const input = { reference, screenshot, viewport: { width: 20, height: 20 }, referenceSha256: hash(reference),
    binding: hash('current page'), write: (path, bytes) => { artifacts.set(path, bytes); return path; } };
  const baseline = await compareOnePage(input);
  assert.equal(baseline.status, 'pass');
  assert.equal(baseline.effectivePixels, 400);
  assert.equal((await compareOnePage(input)).fingerprint, baseline.fingerprint);
  const local = await compareOnePage({ ...input, region: [0,0,1,1] });
  assert.equal(local.status, 'fail');
  assert.notEqual(local.fingerprint, baseline.fingerprint);
  assert.deepEqual([...artifacts.keys()], ['reference.png', 'actual.png', 'diff.png']);
  assert.equal(PNG.sync.read(artifacts.get('diff.png')).width, 1);
  await assert.rejects(compareOnePage({ ...input, referenceSha256: hash('old image') }), /缺失或不匹配/);
  await assert.rejects(compareOnePage({ ...input, viewport: { width: 21, height: 20 } }), /尺寸不符/);
  await assert.rejects(compareOnePage({ ...input, textMasks: [{ rect: [0,0,1,1] }] }), /遮罩缺同版/);
  const evidence = { binding: input.binding, kind: 'live-text', result: 'pass', domId: 'copy', digest: hash('text evidence') };
  await assert.rejects(compareOnePage({ ...input, textMasks: [{ rect: [0,0,19,19], evidence }] }), /超上限/);
  const masked = await compareOnePage({ ...input, textMasks: [{ rect: [0,0,1,1], evidence }] });
  assert.equal(masked.effectivePixels, 399);
  assert.equal(masked.differingPixels, 0);
});

test('one-page 局部复比接受并裁剪整屏坐标文字遮罩（issue #231-4）', async () => {
  const { PNG } = await loadPngApi();
  // 20x20 图：第 2 行整行不同（模拟文字光栅差异），其余相同
  const white = new PNG({ width: 20, height: 20 });
  white.data.fill(255);
  const different = PNG.sync.read(PNG.sync.write(white));
  for (let x = 0; x < 20; x++) for (let c = 0; c < 3; c++) different.data[(2 * 20 + x) * 4 + c] = 0;
  const reference = PNG.sync.write(white);
  const screenshot = PNG.sync.write(different);
  const artifacts = new Map();
  const binding = hash('page');
  const write = (path, bytes) => { artifacts.set(path, bytes); return path; };
  const base = { reference, screenshot, viewport: { width: 20, height: 20 }, referenceSha256: hash(reference), binding, write };
  const evidence = { binding, kind: 'live-text', result: 'pass', domId: 'copy-x', digest: hash('proof') };
  // 无遮罩：第 2 行整块差异在区域内，fail
  const bare = await compareOnePage({ ...base, region: [0, 0, 20, 10] });
  assert.equal(bare.status, 'fail');
  // 整屏坐标遮罩 [0,0,20,4] 完全落在区域 [0,0,20,10] 内：平移后遮掉差异行，pass
  const masked = await compareOnePage({ ...base, region: [0, 0, 20, 10], textMasks: [{ rect: [0, 0, 20, 4], evidence }] });
  assert.equal(masked.status, 'pass');
  assert.ok(masked.maskedPixels > 0);
  // 跨越区域边界的遮罩被裁剪而非拒绝：区域从 y=1 起，遮罩 [0,0,20,4] 跨 y=1 边界
  const clipped = await compareOnePage({ ...base, region: [0, 1, 20, 9], textMasks: [{ rect: [0, 0, 20, 4], evidence }] });
  assert.equal(clipped.status, 'pass');
  // 完全在区域外的遮罩被丢弃：遮罩在 y=15..19，区域 [0,0,20,10]，差异行未遮仍 fail
  const outside = await compareOnePage({ ...base, region: [0, 0, 20, 10], textMasks: [{ rect: [0, 15, 20, 4], evidence }] });
  assert.equal(outside.status, 'fail');
  // 遮罩坐标按整屏给出：裁剪后 [0,0,20,4] 相对区域 [0,1,20,9] 平移成 [0,-1]→裁剪 [0,0,20,3]
  // 与未平移语义区分：如果用裁剪坐标则遮错位置，差异行 y=2 相对区域是 y=1，漏遮会 fail
  const shifted = await compareOnePage({ ...base, region: [0, 1, 20, 9], textMasks: [{ rect: [0, 1, 20, 3], evidence }] });
  assert.equal(shifted.status, 'pass');
});
