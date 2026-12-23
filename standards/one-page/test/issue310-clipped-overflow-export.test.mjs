import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { exportSelectedAssets } from '../src/c-assets.mjs';
import { indexVisualFingerprints } from '../src/visual-fingerprint.mjs';
import { pillowPython } from './helpers/python.mjs';

const layout = { x: 0, y: 0, width: 8, height: 8 };
const glow = { x: -2, y: -2, width: 12, height: 12 };
const overflow = { x: -4, y: -4, width: 16, height: 16 };
const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8" viewBox="0 0 8 8"><path d="M0 0H8V8H0Z"/></svg>');

function png(size) {
  return execFileSync(pillowPython(), ['-B', '-c',
    'from PIL import Image; import sys; im=Image.new("RGBA", (int(sys.argv[1]),)*2, "red"); im.putpixel((0,0),(0,0,0,0)); im.save(sys.stdout.buffer,"PNG")',
    String(size)]);
}

function fixture(t, { ink = layout, clipped = true, role = null, source = {}, plan = {}, sizes = [8] } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'c1-overflow-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const scope = { nodeId: '10:1', fileKey: 'MOCK', fileVersion: '1' };
  const layer = { id: '10:2', name: 'Panel', type: 'FRAME', clipsContent: false,
    absoluteBoundingBox: layout, absoluteRenderBounds: ink,
    children: [{ id: '10:3', name: 'Fill', type: 'RECTANGLE', absoluteBoundingBox: overflow,
      fills: [{ type: 'IMAGE', imageRef: 'mock' }] }], ...source };
  const viewport = { id: '10:4', name: 'Viewport', type: 'FRAME', clipsContent: clipped,
    absoluteBoundingBox: ink, children: [layer] };
  const document = { id: scope.nodeId, name: 'Page', type: 'CANVAS', children: [viewport] };
  const box = { x: 0, y: 0, w: 8, h: 8 };
  const node = { id: layer.id, name: layer.name, role, box, scope: 'pc', sliceExport: { box } };
  const item = { end: 'pc', scope: node.scope, nodeId: node.id, fileKey: scope.fileKey,
    visualFingerprint: indexVisualFingerprints(document).get(node.id), sliceExport: node.sliceExport, ...plan };
  const calls = [];
  const fetchImpl = async (address) => {
    const url = new URL(address);
    if (url.pathname.endsWith('/nodes')) {
      return Response.json({ version: scope.fileVersion, nodes: { [scope.nodeId]: { document } } });
    }
    if (url.hostname === 'cdn.example.test') {
      return new Response(url.pathname === '/svg' ? svg : png(sizes[calls.length - 1]));
    }
    assert.equal(url.pathname, '/v1/images/' + scope.fileKey);
    assert.equal(url.searchParams.get('ids'), node.id);
    const format = url.searchParams.get('format');
    calls.push([format, url.searchParams.get('use_absolute_bounds')]);
    return Response.json({ images: { [node.id]: 'https://cdn.example.test/' + format } });
  };
  const run = async () => {
    const [asset] = await exportSelectedAssets({ scope, plans: [item], nodes: { pc: new Map([[node.id, node]]) },
      root, options: { python: pillowPython(), fetchImpl, tokenValue: 'mock' } });
    return asset;
  };
  return { run, calls, root };
}

function checkWebp(root, asset, size) {
  assert.deepEqual([asset.format, asset.width, asset.height], ['webp', size, size]);
  assert.equal(readFileSync(join(root, asset.path)).toString('ascii', 8, 12), 'WEBP');
  const original = readFileSync(join(root, asset.original.path));
  assert.deepEqual([original.readUInt32BE(16), original.readUInt32BE(20)], [size, size]);
}

test('ancestor-clipped slice uses layout bounds on the first request', async (t) => {
  const { run, calls, root } = fixture(t);
  checkWebp(root, await run(), 8);
  assert.deepEqual(calls, [['png', 'true']]);
});

test('unclipped shadow keeps its full render bounds', async (t) => {
  const { run, calls, root } = fixture(t, { ink: glow, clipped: false, sizes: [12],
    source: { children: [], effects: [{ type: 'DROP_SHADOW', radius: 2 }] } });
  checkWebp(root, await run(), 12);
  assert.deepEqual(calls, [['png', 'false']]);
});

test('partially clipped overflow retries before writing and preserves re-export conflict checks', async (t) => {
  const { run, calls, root } = fixture(t, { ink: glow, sizes: [16, 8, 16, 8, 16, 8] });
  const first = await run();
  checkWebp(root, first, 8);
  const second = await run();
  checkWebp(root, second, 8);
  assert.equal(second.sha256, first.sha256);
  assert.equal(second.original.path, first.original.path);
  assert.equal(second.original.sha256, first.original.sha256);

  const path = join(root, first.original.path);
  const changed = Buffer.from('changed');
  writeFileSync(path, changed);
  await assert.rejects(run, { code: 'EEXIST' });
  assert.deepEqual(readFileSync(path), changed);
  const pair = [['png', 'false'], ['png', 'true']];
  assert.deepEqual(calls, [...pair, ...pair, ...pair]);
});

test('undersized renders and mismatched absolute renders still fail', async (t) => {
  for (const [ink, sizes, flags] of [[glow, [6], ['false']], [layout, [16], ['true']], [glow, [16, 10], ['false', 'true']]]) {
    const { run, calls } = fixture(t, { ink, sizes });
    await assert.rejects(run, /Figma 位图尺寸不符，未裁切或缩放/);
    assert.deepEqual(calls, flags.map((flag) => ['png', flag]));
  }
});

test('text PNG, contained SVG, image and button exports select the expected bounds', async (t) => {
  for (const [settings, format, flag, extension] of [
    [{ source: { type: 'TEXT', characters: 'A', children: [] }, plan: { fontExportText: { alt: 'A' } } }, 'png', 'false', 'png'],
    [{ source: { type: 'VECTOR', children: [], fills: [{ type: 'SOLID' }] } }, 'svg', 'true', 'svg'],
    [{ role: 'img', ink: glow }, 'png', 'true', 'webp'],
    [{ plan: { exportPolicy: { kind: 'button-artwork' } }, ink: glow }, 'png', 'true', 'webp'],
  ]) {
    const { run, calls, root } = fixture(t, settings);
    const asset = await run();
    assert.deepEqual(calls, [[format, flag]]);
    assert.ok(asset.path.endsWith('.' + extension));
    if (extension === 'svg') assert.deepEqual(readFileSync(join(root, asset.path)), svg);
  }
});
