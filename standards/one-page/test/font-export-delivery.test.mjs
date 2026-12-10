import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { pillowPython } from './helpers/python.mjs';
import { assembleDist } from '../src/g-package/assemble-dist.mjs';
import { fileHashes } from '../src/e-multilang/e-check.mjs';
import { copyFonts, exportAssets } from '../src/c-assets.mjs';
import { describeFile } from '../src/assets-manifest.mjs';
import { PACK_FILES, byteDigest, endFile } from '../src/handoff-check.mjs';
import { buildPage } from '../src/c-page-render.mjs';
import { packZip } from '../src/h-freeze/zip-pack.mjs';
import { verifyZip } from '../src/h-freeze/zip-verify.mjs';

const root = resolve(import.meta.dirname, '../../..');
const textBox = (x, y, w, h) => ({ x, y, w, h });
const fontFiles = [
  ['main', 'standards/one-page/test/fixtures/fonts/one-page-variable.otf', 'otf'],
  ['sc', 'skills/torchlight-web/fonts/NotoSansSC-VF.ttf', 'ttf'],
  ['kr', 'skills/yise-web-ui/fonts/NotoSansKR-VF.ttf', 'ttf'],
];

function rgbaPng(width, height, color, transparent = false) {
  const script = 'from PIL import Image; import sys; im=Image.new("RGBA", (int(sys.argv[1]),int(sys.argv[2])), (0,0,0,0) if sys.argv[4]=="1" else tuple(map(int,sys.argv[3].split(",")))); '
    + 'im.putpixel((1,1),tuple(map(int,sys.argv[3].split(",")))); im.save(sys.stdout.buffer,"PNG")';
  return execFileSync(pillowPython(), ['-B', '-c', script, String(width), String(height), color.join(','), transparent ? '1' : '0']);
}

function imageInventory(document) {
  const page = document.children[0];
  const screen = page.children[0];
  const art = screen.children[0];
  const segoe = art.children.find((node) => node.type === 'TEXT');
  const fingerprints = new Map();
  const visit = (node) => {
    const row = { id: node.id, type: node.type, visible: node.visible !== false, opacity: node.opacity ?? null,
      blendMode: node.blendMode ?? null, bounds: node.absoluteBoundingBox ?? null, characters: node.characters ?? null,
      style: node.style ?? null, imageRef: node.imageRef ?? null, fills: node.fills ?? null, strokes: node.strokes ?? null,
      effects: node.effects ?? null, vectorPaths: node.vectorPaths ?? null, fillGeometry: node.fillGeometry ?? null,
      strokeGeometry: node.strokeGeometry ?? null, children: (node.children ?? []).map(visit) };
    fingerprints.set(node.id, row);
    return row;
  };
  visit(document);
  const fp = (id) => {
    // Match indexVisualFingerprints' canonical input using its real implementation on this tree.
    return id;
  };
  return { page, screen, art, segoe, fingerprints, fp };
}

function fingerprint(document, id) {
  // Imported lazily to keep the fixture's visual source identical to C's validation path.
  return import('../src/visual-fingerprint.mjs').then(({ indexVisualFingerprints }) => indexVisualFingerprints(document).get(id));
}

test('⑥ C 导出独立透明 PNG，img 宿主排除同一文字', async (context) => {
  const temp = mkdtempSync(join(tmpdir(), 'onepage-font-image-'));
  context.after(() => rmSync(temp, { recursive: true, force: true }));
  const fileKey = 'C1FONTIMAGE';
  const fileVersion = 'font-image-version';
  const pageFrame = (id, name, type, x, y, w, h, children = [], extra = {}) => ({ id, name, type,
    absoluteBoundingBox: { x, y, width: w, height: h }, absoluteRenderBounds: { x, y, width: w, height: h }, children, ...extra });
  const segoeText = pageFrame('10:5', '2026 ETHRIA WORLD SUMMIT', 'TEXT', 5, 0, 10, 10, [], {
    characters: '2026 ETHRIA WORLD SUMMIT', style: { fontFamily: 'Segoe UI Historic', fontWeight: 400 },
  });
  const shape = pageFrame('10:4', 'shape', 'VECTOR', 0, 0, 20, 10, [], { fills: [{ type: 'SOLID', color: { r: 0, g: 0, b: 1, a: 1 } }] });
  const artNode = pageFrame('10:3', 'img/Composite', 'FRAME', 0, 0, 20, 10, [shape, segoeText]);
  const screen = pageFrame('10:2', 'sec/1-home', 'FRAME', 0, 0, 20, 10, [artNode]);
  const page = pageFrame('10:1', 'cn_pc', 'FRAME', 0, 0, 20, 10, [screen]);
  const document = { id: '1:2', name: 'font fixture', type: 'CANVAS', absoluteBoundingBox: { x: 0, y: 0, width: 20, height: 10 }, children: [page] };
  const facts = imageInventory(document);
  const artFp = await fingerprint(document, artNode.id);
  const textFp = await fingerprint(document, segoeText.id);
  const inventory = { fileKey, page: { id: page.id }, nodes: [
    { id: screen.id, scope: 'page', role: 'sec', status: 'determined', label: '1', name: screen.name, type: 'FRAME',
      box: textBox(0,0,20,10), parentBox: textBox(0,0,20,10), pageBox: textBox(0,0,20,10), parentId: page.id, ancestorIds: [page.id] },
    { id: artNode.id, scope: 'page', role: 'img', status: 'determined', name: artNode.name, type: 'FRAME', visualFingerprint: artFp,
      box: textBox(0,0,20,10), parentBox: textBox(0,0,20,10), pageBox: textBox(0,0,20,10), parentId: screen.id,
      ancestorIds: [page.id, screen.id], exportPolicy: { kind: 'image-with-separate-text', excludeTextIds: [] } },
    { id: segoeText.id, scope: 'page', role: 'copy', status: 'determined', name: segoeText.name, type: 'TEXT', visualFingerprint: textFp,
      box: textBox(5,0,10,10), parentBox: textBox(5,0,10,10), pageBox: textBox(5,0,10,10), parentId: artNode.id,
      ancestorIds: [page.id, screen.id, artNode.id], text: { characters: segoeText.characters, fontFamily: 'Segoe UI Historic', fontWeight: 400 } },
  ], relations: [] };
  const fontIndex = { faces: [], resources: {}, exports: [{ key: 'Segoe UI Historic/400', reason: 'image fixture', nodes: [
    { end: 'pc', scope: 'page', nodeId: segoeText.id, alt: segoeText.characters },
  ] }] };
  const input = { manifest: { scope: { fileKey, fileVersion, nodeId: document.id, baseLanguage: 'cn' } }, ends: ['pc'], payloads: new Map([
    [endFile('pc'), Buffer.from(JSON.stringify({ inventory }))], [PACK_FILES.fonts, Buffer.from(JSON.stringify(fontIndex))],
  ]) };
  const imageBytes = { [shape.id]: rgbaPng(20, 10, [12, 34, 220, 255]), [segoeText.id]: rgbaPng(10, 10, [230, 15, 25, 255], true) };
  const fetchImpl = async (address, init = {}) => {
    const url = new URL(address);
    if (url.hostname === 'cdn.c1.test') return new Response(imageBytes[url.pathname.split('/')[1]]);
    assert.equal(init.headers['X-Figma-Token'], 'font-image-token');
    if (url.pathname.endsWith('/nodes')) return new Response(JSON.stringify({ version: fileVersion, nodes: { [document.id]: { document } } }));
    assert.equal(url.pathname, '/v1/images/' + fileKey);
    const id = url.searchParams.get('ids');
    return new Response(JSON.stringify({ images: { [id]: 'https://cdn.c1.test/' + id + '/png' } }));
  };
  const assets = await exportAssets(input, { pc: new Map(inventory.nodes.map((node) => [node.id, node])) }, temp, {
    fetchImpl, tokenValue: 'font-image-token', python: pillowPython(), compositeTextExcluded: true,
  });
  const textAsset = assets.find((asset) => asset.nodeId === segoeText.id);
  const ownerAsset = assets.find((asset) => asset.nodeId === artNode.id);
  assert.equal(textAsset.format, 'png');
  assert.equal(textAsset.hasAlpha, true);
  assert.equal(textAsset.fontExportText.alt, segoeText.characters);
  const composed = readFileSync(join(temp, ownerAsset.original.path));
  const pixel = JSON.parse(execFileSync(pillowPython(), ['-B', '-c', 'from PIL import Image; import io,json,sys; print(json.dumps(Image.open(io.BytesIO(sys.stdin.buffer.read())).convert("RGBA").getpixel((6,1))) )'], { input: composed, encoding: 'utf8' }));
  assert.deepEqual(pixel, [12, 34, 220, 255], '宿主切图保留自己的底图，未重复烘焙 Segoe 文字');
  assert.ok(facts.segoe, 'fixture text node found');
});

test('⑤ C 资源栈进入 G dist 和 H ZIP，逐字节摘要对齐', async (context) => {
  const temp = mkdtempSync(join(tmpdir(), 'onepage-font-delivery-'));
  context.after(() => rmSync(temp, { recursive: true, force: true }));
  const fonts = Object.fromEntries(fontFiles.map(([key, file, format]) => {
    const bytes = readFileSync(join(root, file));
    const sha256 = byteDigest(bytes);
    return [key, { bytes, info: { sha256, format, path: 'resources/fonts/' + sha256 + '.' + format,
      source: 'checked-in test font', license: 'OFL-1.1' } }];
  }));
  const fallbackChain = ['sc', 'kr'].map((resource) => ({ resource, digest: fonts[resource].info.sha256 }));
  const index = { faces: [{ key: 'Noto Sans/500', locations: [{ end: 'pc', nodeId: 'font-text', characters: 'A汉한' }],
    langs: { cn: { resource: 'main' } }, substitution: { reason: 'test stack', fallbacks: fallbackChain } }],
  resources: Object.fromEntries(Object.entries(fonts).map(([key, value]) => [key, value.info])) };
  const input = { manifest: { scope: { baseLanguage: 'cn' } }, payloads: new Map([[PACK_FILES.fonts, JSON.stringify(index)]]) };
  for (const { info, bytes } of Object.values(fonts)) input.payloads.set(info.path, bytes);
  const nodes = { pc: new Map([['font-text', { id: 'font-text', parentId: null, text: { characters: 'A汉한' } }]]) };
  const cRoot = join(temp, 'c-assets');
  const gDist = join(temp, 'g-dist');
  const hExtract = join(temp, 'h-extract');
  mkdirSync(cRoot);
  mkdirSync(gDist);
  mkdirSync(hExtract);
  const cFonts = copyFonts(input, nodes, cRoot);
  assert.equal(cFonts.length, 3);
  const stackByOrder = new Map(cFonts.flatMap((font) => (font.faceStacks ?? []).map(({ order }) => [order, font])));
  assert.deepEqual([...stackByOrder.keys()].sort(), [0, 1, 2]);
  const copied = new Map(cFonts.map((font) => [font.sha256, font]));
  for (const { info } of Object.values(fonts)) assert.equal(copied.has(info.sha256), true);
  const manifest = fileHashes(cRoot);
  assembleDist(cRoot, gDist, manifest);
  const fallback = cFonts.find((font) => font.sha256 === fonts.kr.info.sha256);
  assert.equal(describeFile(gDist, fallback.path).sha256, fonts.kr.info.sha256);
  const archive = join(temp, 'delivery.zip');
  packZip(gDist, manifest, archive);
  verifyZip(readFileSync(archive), manifest, hExtract);
  assert.equal(byteDigest(readFileSync(join(hExtract, fallback.path))), fonts.kr.info.sha256);
});

test('⑤ render 的 :root 字体变量包含按序 fallbacks，⑥ HTML 用原文 alt 的图片', () => {
  const fontAssets = fontFiles.map(([key, file, format], order) => {
    const bytes = readFileSync(join(root, file));
    const sha256 = byteDigest(bytes);
    return { path: 'css/font/' + sha256 + '.' + format, sha256,
      faces: ['Noto Sans/500'], faceStacks: [{ face: 'Noto Sans/500', order }], width: 1, height: 1 };
  });
  const screen = { id: 'screen', scope: 'page', role: 'sec', label: '1', name: 'sec/1-home', type: 'FRAME', status: 'determined',
    box: textBox(0,0,100,80), parentBox: textBox(0,0,100,80), pageBox: textBox(0,0,100,80), parentId: null, ancestorIds: [] };
  const imageText = { id: 'segoe', scope: 'page', role: 'copy', name: '2026 EWS', type: 'TEXT', status: 'determined', parentId: 'screen', ancestorIds: ['screen'],
    box: textBox(0,0,80,20), parentBox: textBox(0,0,80,20), pageBox: textBox(0,0,80,20),
    text: { characters: '2026 EWS', fontFamily: 'Segoe UI Historic', fontWeight: 400 } };
  const plainText = { id: 'plain', scope: 'page', role: 'copy', name: 'copy/body', type: 'TEXT', status: 'determined', parentId: 'screen', ancestorIds: ['screen'],
    box: textBox(0,25,80,20), parentBox: textBox(0,25,80,20), pageBox: textBox(0,25,80,20),
    text: { characters: 'A汉한', fontFamily: 'Noto Sans', fontWeight: 500, fontSize: 12 } };
  const resources = Object.fromEntries(fontFiles.map(([key, file, format]) => {
    const sha256 = byteDigest(readFileSync(join(root, file)));
    return [key, { digest: 'sha256:' + sha256, format, axes: {} }];
  }));
  const built = buildPage({ baseLanguage: 'cn', ends: ['pc'], inventories: { pc: { nodes: [screen, imageText, plainText], relations: [],
    fonts: { resources } } }, pairing: {}, manifest: { assets: [{ end: 'pc', nodeId: 'segoe', path: 'assets/segoe.png', width: 80, height: 20,
      box: textBox(0,0,80,20), fontExportText: { alt: '2026 EWS', faces: ['Segoe UI Historic/400'] } }], fonts: fontAssets } });
  const css = built.files['css/styles.css'];
  const stack = fontAssets.map((font) => 'type-' + font.sha256.slice(0, 16)).join(',');
  assert.ok(css.includes(stack + ',sans-serif'), 'CSS 栈顺序应为主字体、SC、KR');
  assert.match(built.files['cn.html'], /<img[^>]*alt="2026 EWS"/);
  assert.doesNotMatch(built.files['cn.html'], />2026 EWS</);
  assert.doesNotMatch(css, /Segoe UI Historic/);
});
