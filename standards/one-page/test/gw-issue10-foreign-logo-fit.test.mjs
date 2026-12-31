import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { pillowPython } from './helpers/python.mjs';
import {
  resampleLocaleImage,
} from '../src/e-multilang/locale-image-resample.mjs';

// gw #10 P0 回归：仅 FIT（contain 零裁切）允许外语 Logo 母版宽高比偏差 >1% 按实例框重采样；
// FILL（含缺省 cover）严格保留 1% 纵横比拦断，禁止静默裁掉大幅内容；
// 运行时可见性核验必须同时拒绝缺图占位、未加载与零尺寸。
function master(width, height, color = [50, 100, 200, 255]) {
  return execFileSync(pillowPython(), ['-B', '-c',
    'from PIL import Image; import sys, json; im=Image.new("RGBA",(int(sys.argv[1]),int(sys.argv[2])),tuple(json.loads(sys.argv[3]))); im.save(sys.stdout.buffer,"PNG")',
    String(width), String(height), JSON.stringify(color)]);
}

function setup(context) {
  const root = mkdtempSync(join(tmpdir(), 'gw10-logo-'));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'assets/retained/original/figma'), { recursive: true });
  return root;
}

test('gw10: 外语 Logo 母版宽高比偏差 >1% 仅 FIT 按实例框 contain 零裁切重采样', (context) => {
  const root = setup(context);
  // 简中实例框 400×100；英文 Logo 母版 800×120（宽高比 6.67 vs 4，偏差 66.7%）。
  writeFileSync(join(root, 'assets/retained/original/figma/logo-en.png'), master(800, 120));
  const next = { path: 'assets/logo-en.webp', width: 800, height: 120,
    original: { path: 'assets/retained/original/figma/logo-en.png' } };
  const base = { width: 400, height: 100, box: { w: 400, h: 100 } };
  const out = resampleLocaleImage({ root, base, next, scaleMode: 'FIT' });
  assert.ok(out.path && out.path.startsWith('assets/rs-'), 'FIT 必须生成按实例框 contain 的重采样切图');
  assert.equal(out.resampled.width, 400);
  assert.equal(out.resampled.height, 100);
  assert.equal(out.resampled.fit, 'contain');
  assert.ok(out.resampled.aspectDeviation > 0.01);
  assert.equal(readFileSync(join(root, out.path)).length > 0, true);
});

test('gw10: FILL（含缺省）宽高比偏差 >1% 必须返回 null 交给 verifyLocaleImage 拦断', (context) => {
  const root = setup(context);
  writeFileSync(join(root, 'assets/retained/original/figma/logo-cover.png'), master(800, 120));
  const next = { path: 'assets/logo-cover.webp', width: 800, height: 120,
    original: { path: 'assets/retained/original/figma/logo-cover.png' } };
  const base = { width: 400, height: 100, box: { w: 400, h: 100 } };
  for (const scaleMode of ['FILL', undefined]) {
    const out = resampleLocaleImage({ root, base, next, scaleMode });
    assert.equal(out.path, null, 'FILL/default must keep aspect guard: ' + String(scaleMode));
    assert.equal(out.resampled, null);
  }
});

test('gw10: 高分辨率等比母版按实例框 FILL cover 重采样（≤1% 容差内）', (context) => {
  const root = setup(context);
  writeFileSync(join(root, 'assets/retained/original/figma/logo-2x.png'), master(800, 200));
  const next = { path: 'assets/logo-2x.webp', width: 800, height: 200,
    original: { path: 'assets/retained/original/figma/logo-2x.png' } };
  const base = { width: 400, height: 100, box: { w: 400, h: 100 } };
  const out = resampleLocaleImage({ root, base, next, scaleMode: 'FILL' });
  assert.ok(out.path);
  assert.equal(out.resampled.width, 400);
  assert.equal(out.resampled.height, 100);
  assert.equal(out.resampled.fit, 'cover');
});

test('gw10: 外语图运行时可见性核验拒绝缺图占位/未加载/零尺寸并放行可见已加载图', async () => {
  const mod = await import('../src/e-multilang/e-check.mjs');
  assert.equal(typeof mod.judgeLocaleImages, 'function', '必须导出外语图可见性判定');
  const facts = [
    { id: 'ok', untranslatedImage: false, loaded: true, width: 400, height: 100, visible: true, src: 'assets/logo-en.webp' },
    { id: 'hidden-broken', untranslatedImage: true, loaded: false, width: 0, height: 0, visible: false, src: '' },
  ];
  assert.deepEqual(mod.judgeLocaleImages(facts), { ok: true, failures: [] });
  for (const bad of [
    { id: 'placeholder', untranslatedImage: true, loaded: true, width: 400, height: 100, visible: true, src: '' },
    { id: 'not-loaded', untranslatedImage: false, loaded: false, width: 400, height: 100, visible: true, src: 'assets/x.webp' },
    { id: 'zero-size', untranslatedImage: false, loaded: true, width: 0, height: 100, visible: true, src: 'assets/x.webp' },
  ]) {
    const verdict = mod.judgeLocaleImages([facts[0], bad]);
    assert.equal(verdict.ok, false, bad.id);
    assert.ok(verdict.failures.some((row) => row.id === bad.id), bad.id);
  }
});
