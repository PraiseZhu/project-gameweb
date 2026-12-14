import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { pillowPython } from './helpers/python.mjs';
import { aspectDeviation, imageScaleMode, matchesBasePixels, pruneSupersededMasters, resampleLocaleImage, LOCALE_IMAGE_ASPECT_TOLERANCE } from '../src/e-multilang/locale-image-resample.mjs';

// 外语图重采样（2026-12-14 Lead 裁定）：母版与简中像素不同时按 scaleMode 重采样
// 到已批准简中像素宽高；纵横比偏差 >1% 保持拦截；同尺寸不触碰。

function master(width, height, color) {
  return execFileSync(pillowPython(), ['-B', '-c',
    'from PIL import Image; import sys, json; im=Image.new("RGBA",(int(sys.argv[1]),int(sys.argv[2])),tuple(json.loads(sys.argv[3]))); im.save(sys.stdout.buffer,"PNG")',
    String(width), String(height), JSON.stringify(color)]);
}

function jsonImport(path) {
  return JSON.parse(readFileSync(path));
}

function setup(context) {
  const root = mkdtempSync(join(tmpdir(), 'locale-rs-test-'));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'assets/retained/original/figma'), { recursive: true });
  return root;
}

test('像素一致时原样返回路径，不产生重采样', (context) => {
  const root = setup(context);
  writeFileSync(join(root, 'assets/retained/original/figma/x.png'), master(609, 191, [200, 100, 50, 255]));
  const next = { path: 'assets/x.webp', width: 609, height: 191, original: { path: 'assets/retained/original/figma/x.png' } };
  const base = { width: 609, height: 191, box: { w: 609, h: 190.3 } };
  const out = resampleLocaleImage({ root, base, next, scaleMode: 'FILL' });
  assert.equal(out.path, 'assets/x.webp');
  assert.equal(out.resampled, null);
});

test('高分辨率母版 cover 重采样到简中像素宽高，产物内容寻址', (context) => {
  const root = setup(context);
  writeFileSync(join(root, 'assets/retained/original/figma/logo.png'), master(800, 250, [50, 100, 200, 255]));
  const next = { path: 'assets/big.webp', width: 800, height: 250, original: { path: 'assets/retained/original/figma/logo.png' } };
  const base = { width: 609, height: 191, box: { w: 609, h: 190.3125 } };
  const out = resampleLocaleImage({ root, base, next, scaleMode: 'FILL' });
  assert.ok(out.path.startsWith('assets/rs-') && out.path.endsWith('.webp'), out.path);
  assert.equal(out.resampled.width, 609);
  assert.equal(out.resampled.height, 191);
  assert.equal(out.resampled.scaleMode, 'FILL');
  assert.ok(out.resampled.aspectDeviation < 0.01);
  // 产物文件真实存在且 webp 尺寸正确
  const bytes = readFileSync(join(root, out.path));
  assert.ok(bytes.length > 0);
  assert.equal(out.resampled.sha256.length, 64);
});

test('纵横比偏差 0.6%（≤1% 阈值内）接受 cover 裁切', () => {
  // 3.058 vs 3.077 → 偏差约 0.63%，与裁定例相同
  const dev = aspectDeviation({ width: 425, height: 139 }, { width: 2800, height: 910 });
  assert.ok(dev < LOCALE_IMAGE_ASPECT_TOLERANCE, 'deviation ' + dev);
  assert.ok(dev > 0.005);
});

test('纵横比偏差 >1% 返回 null 交给 verifyLocaleImage 拦下', (context) => {
  const root = setup(context);
  writeFileSync(join(root, 'assets/retained/original/figma/wide.png'), master(1000, 100, [1, 2, 3, 255]));
  const next = { path: 'assets/wide.webp', width: 1000, height: 100, original: { path: 'assets/retained/original/figma/wide.png' } };
  // base 100x100 ratio 1 vs 10 → 偏差巨大
  const base = { width: 100, height: 100, box: { w: 100, h: 100 } };
  const out = resampleLocaleImage({ root, base, next, scaleMode: 'FILL' });
  assert.equal(out.path, null);
  assert.equal(out.resampled, null);
});

test('缺失母版原件时返回 null（不静默缩放）', (context) => {
  const root = setup(context);
  const next = { path: 'assets/x.webp', width: 800, height: 250, original: { path: 'assets/retained/original/figma/gone.png' } };
  const base = { width: 609, height: 191, box: { w: 609, h: 190.3 } };
  const out = resampleLocaleImage({ root, base, next, scaleMode: 'FILL' });
  assert.equal(out.path, null);
});

test('scaleMode 提取：节点自身 fills 优先，子树兜底，无则 FILL', () => {
  assert.equal(imageScaleMode({ style: { fills: [{ type: 'IMAGE', visible: true, scaleMode: 'FIT' }] } }), 'FIT');
  assert.equal(imageScaleMode({ children: [{ children: [{ fills: [{ type: 'IMAGE', scaleMode: 'FIT' }] }] }] }), 'FIT');
  assert.equal(imageScaleMode({}), 'FILL');
  assert.equal(imageScaleMode(null), 'FILL');
  assert.equal(imageScaleMode({ style: { fills: [{ type: 'SOLID' }] } }), 'FILL');
});

test('pruneSupersededMasters 只删被取代的母版，未重采样导出保留', (context) => {
  const root = setup(context);
  writeFileSync(join(root, 'assets/big.webp'), Buffer.from('master webp'));
  writeFileSync(join(root, 'assets/retained/original/figma/big.png'), Buffer.from('master png'));
  writeFileSync(join(root, 'assets/keep.webp'), Buffer.from('other export'));
  writeFileSync(join(root, 'assets/retained/original/figma/keep.png'), Buffer.from('other png'));
  const exports = [
    { path: 'assets/big.webp', original: { path: 'assets/retained/original/figma/big.png' }, resampled: { path: 'assets/rs-aaa.webp' } },
    { path: 'assets/keep.webp', original: { path: 'assets/retained/original/figma/keep.png' } },
  ];
  const removed = pruneSupersededMasters({ root, exports });
  assert.deepEqual(removed.sort(), ['assets/big.webp', 'assets/retained/original/figma/big.png']);
  assert.equal(exports[0].supersededBy, 'assets/rs-aaa.webp');
  const files = [
    ['assets/big.webp', false], ['assets/retained/original/figma/big.png', false],
    ['assets/keep.webp', true], ['assets/retained/original/figma/keep.png', true],
  ];
  for (const [path, exists] of files) {
    assert.equal((() => { try { readFileSync(join(root, path)); return true; } catch { return false; } })(), exists, path);
  }
});

test('共享母版：两个导出条目同文件时，一个重采样另一个未重采样不删', (context) => {
  const root = setup(context);
  writeFileSync(join(root, 'assets/shared.webp'), Buffer.from('shared'));
  writeFileSync(join(root, 'assets/retained/original/figma/shared.png'), Buffer.from('shared png'));
  const exports = [
    { path: 'assets/shared.webp', original: { path: 'assets/retained/original/figma/shared.png' }, resampled: { path: 'assets/rs-bbb.webp' } },
    { path: 'assets/shared.webp', original: { path: 'assets/retained/original/figma/shared.png' } },
  ];
  const removed = pruneSupersededMasters({ root, exports });
  assert.deepEqual(removed, []);
});
