import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path, { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import zlib from 'node:zlib';
import { runAScope } from '../src/a-scope.mjs';
import { runBExtract } from '../src/b-extract.mjs';
import { runBSupplement as runBSupplementRaw } from '../src/b-supplement.mjs';
import { pathsOverlap, runCReferences } from '../src/c-references.mjs';
import { checkedReferences } from '../src/c-check/references.mjs';
import { byteDigest, HANDOFF_CONSUMER, isDigest } from '../src/handoff-check.mjs';
import { pixelScope, criticalModules } from '../src/c-check/pixel-scope.mjs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { skipWithoutPlaywright } from './helpers/env.mjs';

const ISOLATED_FONT_DISCOVERY = Object.freeze({ directories: [] });
const runBSupplement = (options = {}) => runBSupplementRaw({ fontDiscovery: ISOLATED_FONT_DISCOVERY, ...options });
const bin = (name) => fileURLToPath(new URL('../bin/' + name + '.mjs', import.meta.url));
const json = (path) => JSON.parse(readFileSync(path, 'utf8'));
const temp = (context, name) => {
  const dir = mkdtempSync(join(tmpdir(), 'onepage-workflow-gates-' + name + '-'));
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const cliEnv = () => {
  const env = { ...process.env, ONEPAGE_FONT_DIRS: '' };
  delete env.NODE_TEST_CONTEXT;
  return env;
};
const spawnJson = (args) => {
  const result = spawnSync(process.execPath, args, { encoding: 'utf8', env: cliEnv() });
  return { ...result, value: result.stdout.trim() ? JSON.parse(result.stdout) : null };
};

function frame(id, name, children = [], props = {}) {
  return { id, name, type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width: 3840, height: 2160 }, children, ...props };
}

function designDocument({ nodeId, fileVersion }) {
  const document = { id: nodeId, name: '门禁测试页', type: 'CANVAS', children: [
    frame('10:1', 'cn_pc', [frame('10:2', 'sec/1-首页', [
      frame('10:3', 'btn/立即参与'),
      frame('10:4', 'kv/主视觉'),
    ])]),
  ] };
  return { version: fileVersion, nodes: { [nodeId]: { document } } };
}

async function questionRun(root, { nodeId = '1:2', fileKey = 'GATEFILE', fileVersion = '4321' } = {}) {
  const body = designDocument({ nodeId, fileVersion });
  const fetchImpl = async () => ({ ok: true, json: async () => body });
  const tokenValue = 'gate-fixture-token';
  const options = {
    url: 'https://www.figma.com/design/' + fileKey + '/name?node-id=1-2',
    languages: 'cn', baseLanguage: 'cn', platform: 'pc', runRoot: root, tokenValue, fetchImpl,
  };
  const draft = await runAScope(options);
  assert.equal(draft.ok, true, draft.message);
  const scope = await runAScope({
    ...options, runDir: draft.runDir, shownFp: draft.fingerprintPrefix,
    confirmQuote: '确认，按这个范围做', confirmSource: 'cindy-card',
  });
  assert.equal(scope.ok, true, scope.message);
  const b1 = await runBExtract({ runRoot: root, runDir: draft.runDir, tokenValue, fetchImpl });
  assert.equal(b1.ok, true, JSON.stringify(b1.problems));
  const before = await runBSupplement({ runRoot: root, runDir: draft.runDir, tokenValue });
  assert.equal(before.result, 'needs-input', JSON.stringify(before));
  const questions = json(before.questionsPath);
  const card = questions.find((item) => item.type === 'button-action');
  assert.ok(card, '测试夹具应产生按钮动作卡片');
  return { root, runDir: draft.runDir, tokenValue, before, card, questions, fileKey, fileVersion };
}

function crc32(bytes) {
  let table = crc32.table;
  if (!table) {
    table = crc32.table = Array.from({ length: 256 }, (_, index) => {
      let value = index;
      for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
      return value >>> 0;
    });
  }
  let crc = 0xffffffff;
  for (const byte of bytes) crc = table[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type), data]);
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), 8 + data.length);
  return out;
}

function png(width, height, rgba = [255, 255, 255, 255]) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const row = Buffer.alloc(1 + width * 4);
  for (let x = 0; x < width; x += 1) row.set(rgba, 1 + x * 4);
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function fakeC2Meta({ root, b3, extraNodes = [] }) {
  const scopeVersion = b3.scopeVersion;
  const nodes = [
    { end: 'pc', nodeId: '10:2', role: 'sec', domId: 'sec-gate', module: null, designBox: { x: 0, y: 0, w: 3840, h: 2160 } },
    { end: 'pc', nodeId: '10:3', role: 'btn', domId: 'btn-gate', module: '10:2', designBox: { x: 960, y: 1080, w: 960, h: 216 } },
    { end: 'pc', nodeId: '10:4', role: 'kv', domId: 'kv-gate', module: '10:2', designBox: { x: 0, y: 0, w: 3840, h: 2160 } },
    ...extraNodes,
  ];
  const body = {
    schema: 'onepage-c-page/v1', baseLanguage: 'cn', ends: ['pc'], scopeVersion,
    b3: { kind: 'b-handoff', version: b3.version, digest: b3.manifestSha256 },
    c1: { kind: 'c-assets', version: '1'.repeat(64), digest: '2'.repeat(64) },
    files: {}, nodes, tabBindings: [], componentInputs: [],
  };
  const version = byteDigest(Buffer.from(JSON.stringify(body)));
  const meta = { ...body, version };
  const pack = join(root, 'c2-fixture');
  mkdirSync(pack, { recursive: true });
  writeFileSync(join(pack, 'c2-build-meta.json'), JSON.stringify(meta, null, 2) + '\n');
  return { pack, meta };
}

function figmaImageFetch({ width, height, calls }) {
  const image = png(width, height);
  return async (url, options = {}) => {
    calls.push(String(url));
    const text = String(url);
    if (text.startsWith('https://api.figma.com/v1/images/')) {
      const query = new URL(text).searchParams;
      assert.equal(query.get('scale'), '0.5');
      assert.equal(query.get('version'), '4321');
      assert.equal(query.get('format'), 'png');
      assert.equal(options.headers?.['X-Figma-Token'], 'gate-fixture-token');
      return {
        ok: true,
        json: async () => ({ images: { '10:2': 'https://cdn.example.test/reference.png' } }),
      };
    }
    assert.equal(text, 'https://cdn.example.test/reference.png');
    return { ok: true, arrayBuffer: async () => image.buffer.slice(image.byteOffset, image.byteOffset + image.byteLength) };
  };
}

test('B2 CLI 缺用户确认回执硬失败；合法回执写盘后可过 B3 门禁', async (context) => {
  const root = temp(context, 'b2');
  const input = await questionRun(join(root, 'runroot'));
  const answersPath = join(root, 'answers.json');
  writeFileSync(answersPath, JSON.stringify({ answers: [{ id: input.card.id, fingerprint: input.card.fingerprint, value: { choice: 'next-section' } }] }) + '\n');
  const base = [bin('b-answer'), '--run-root', join(root, 'runroot'), '--run-dir', input.runDir, '--answers', answersPath];

  const missing = spawnJson([...base]);
  assert.equal(missing.status, 1);
  assert.equal(missing.value.code, 'b2-confirm-required');
  assert.match(missing.value.message, /禁止 Agent 跳过卡片代答/);
  assert.equal(existsSync(join(input.runDir, 'b2.r1', 'b2-confirmation.json')), false);

  const confirmed = spawnJson([...base, '--confirm-source', 'cindy-card', '--confirm-quote', '用户已确认选择下一屏', '--confirmed-at', '2026-12-03T00:00:00.000Z']);
  assert.equal(confirmed.status, 0, confirmed.stdout + confirmed.stderr);
  const receiptPath = join(input.runDir, 'b2.r1', 'b2-confirmation.json');
  assert.equal(existsSync(receiptPath), true);
  const receipt = json(receiptPath);
  assert.equal(receipt.schema, 'onepage-b2-confirmation/v1');
  assert.equal(receipt.confirmSource, 'cindy-card');
  assert.equal(receipt.confirmQuote, '用户已确认选择下一屏');
  assert.ok(isDigest(receipt.questionsDigest));
  assert.ok(isDigest(receipt.answersDigest));
  assert.ok(isDigest(receipt.configDigest));

  const after = await runBSupplement({ runRoot: join(root, 'runroot'), runDir: input.runDir, tokenValue: input.tokenValue });
  assert.equal(after.result, 'pass', JSON.stringify(after));
  const b2Version = json(after.supplementPath).version;
  const handoff = spawnJson([bin('b-handoff'), '--run-dir', input.runDir, '--b2-version', b2Version]);
  assert.equal(handoff.status, 0, handoff.stdout + handoff.stderr);
  assert.equal(handoff.value.ok, true);

  rmSync(receiptPath);
  const blocked = spawnJson([bin('b-handoff'), '--run-dir', input.runDir, '--b2-version', b2Version]);
  assert.equal(blocked.status, 1);
  assert.match(blocked.value.message, /b2-confirm-missing/);
});

test('c:references 生成同版索引并通过 checkedReferences 全量校验', async (context) => {
  const root = temp(context, 'references');
  const input = await questionRun(join(root, 'runroot'));
  const answersValue = {
    confirmSource: 'cindy-card',
    confirmQuote: '用户已确认选择下一屏',
    confirmedAt: '2026-12-03T00:00:00.000Z',
    answers: [{ id: input.card.id, fingerprint: input.card.fingerprint, value: { choice: 'next-section' } }],
  };
  const { runBAnswer } = await import('../src/b-answer.mjs');
  const answered = await runBAnswer({ runRoot: join(root, 'runroot'), runDir: input.runDir, tokenValue: input.tokenValue, answersValue });
  assert.equal(answered.result, 'pass', JSON.stringify(answered));
  const b2Version = json(answered.supplementPath).version;
  const handoff = spawnJson([bin('b-handoff'), '--run-dir', input.runDir, '--b2-version', b2Version]);
  assert.equal(handoff.status, 0, handoff.stdout + handoff.stderr);
  const b3 = handoff.value;
  const { pack, meta } = fakeC2Meta({ root, b3 });
  assert.equal(pixelScope(meta).length, 1);
  assert.equal(criticalModules(meta, pixelScope(meta)[0].screen, pixelScope(meta)[0]).length, 2);
  const calls = [];
  const out = join(root, 'reference-out');
  const result = await runCReferences({
    handoff: b3.pack,
    pack,
    out,
    tokenValue: input.tokenValue,
    fetchImpl: figmaImageFetch({ width: 1920, height: 1080, calls }),
  });
  assert.equal(result.ok, true);
  assert.equal(result.count, 1);
  assert.ok(isDigest(result.referencesSha256));
  assert.ok(calls.some((url) => url.includes('scale=0.5')));
  const findings = [];
  const cases = checkedReferences(result.references, result.referencesSha256, meta, pack, findings, []);
  assert.equal(cases.length, 1);
  assert.equal(findings.length, 0);
  assert.equal(cases[0].viewport.width, 1920);
  assert.equal(cases[0].viewport.height, 1080);
  assert.deepEqual(cases[0].requiredLocal.sort(), ['btn-gate', 'kv-gate'].sort());
});

test('c:references 对出血关键模块按视口裁剪、视口外模块显式跳过而非整块漏检', async (context) => {
  const root = temp(context, 'clip');
  const input = await questionRun(join(root, 'runroot'));
  const answersValue = {
    confirmSource: 'cindy-card',
    confirmQuote: '用户已确认选择下一屏',
    confirmedAt: '2026-12-03T00:00:00.000Z',
    answers: [{ id: input.card.id, fingerprint: input.card.fingerprint, value: { choice: 'next-section' } }],
  };
  const { runBAnswer } = await import('../src/b-answer.mjs');
  const answered = await runBAnswer({ runRoot: join(root, 'runroot'), runDir: input.runDir, tokenValue: input.tokenValue, answersValue });
  assert.equal(answered.result, 'pass', JSON.stringify(answered));
  const b2Version = json(answered.supplementPath).version;
  const handoff = spawnJson([bin('b-handoff'), '--run-dir', input.runDir, '--b2-version', b2Version]);
  assert.equal(handoff.status, 0, handoff.stdout + handoff.stderr);
  const b3 = handoff.value;
  // kv-bleed：x=-8 轻微出血，应裁剪到视口交集继续像素复比（clipped:true）；
  // btn-offscreen：设计框完全在屏视口外，交集面积为 0，只能显式记录为 skippedLocal。
  const { pack, meta } = fakeC2Meta({ root, b3, extraNodes: [
    { end: 'pc', nodeId: '10:5', role: 'kv', domId: 'kv-bleed', module: '10:2', designBox: { x: -8, y: 0, w: 3844, h: 2160 } },
    { end: 'pc', nodeId: '10:6', role: 'btn', domId: 'btn-offscreen', module: '10:2', designBox: { x: 20, y: -1800, w: 210, h: 80 } },
  ] });
  const result = await runCReferences({
    handoff: b3.pack,
    pack,
    out: join(root, 'clip-out'),
    tokenValue: input.tokenValue,
    fetchImpl: figmaImageFetch({ width: 1920, height: 1080, calls: [] }),
  });
  assert.equal(result.ok, true);
  const index = json(result.references);
  const screen = index.screens[0];
  assert.deepEqual(screen.skippedLocal, ['btn-offscreen']);
  const bleed = screen.local.find((row) => row.domId === 'kv-bleed');
  assert.ok(bleed, '出血关键模块必须保留在局部复比清单内');
  assert.equal(bleed.clipped, true);
  assert.deepEqual(bleed.region, [0, 0, 1918, 1080]);
  const inside = screen.local.find((row) => row.domId === 'btn-gate');
  assert.ok(inside);
  assert.equal(inside.clipped, undefined);

  const findings = [];
  const cases = checkedReferences(result.references, result.referencesSha256, meta, pack, findings, []);
  assert.equal(findings.length, 0);
  assert.deepEqual(cases[0].skippedLocal, ['btn-offscreen']);
  assert.ok(!cases[0].requiredLocal.includes('btn-offscreen'), '视口外模块不再要求提供不可能的局部参考框');
  assert.ok(cases[0].requiredLocal.includes('kv-bleed'), '出血模块仍在必验清单内');
  const edges = cases[0].local.find((row) => row.domId === 'kv-bleed').edges;
  assert.ok(Math.abs(edges[0]) < 1e-9 && Math.abs(edges[2] - 1918) < 0.01, JSON.stringify(edges));

  // 防退化：把视口外模块强行塞进 local，或把可见模块标成 skipped，都必须被校验拒绝
  const tampered = JSON.parse(JSON.stringify(index));
  tampered.screens[0].local.push({ domId: 'btn-offscreen', region: [0, 0, 10, 10] });
  tampered.screens[0].skippedLocal = [];
  const tamperedDir = join(root, 'tampered-evidence');
  mkdirSync(tamperedDir, { recursive: true });
  const tamperedPath = join(tamperedDir, 'tampered.json');
  const { cpSync } = await import('node:fs');
  cpSync(join(root, 'clip-out', 'refs'), join(tamperedDir, 'refs'), { recursive: true });
  writeFileSync(tamperedPath, JSON.stringify(tampered) + '\n');
  assert.throws(() => checkedReferences(tamperedPath, byteDigest(readFileSync(tamperedPath)), meta, pack, [], []), /视口外关键模块/);
});

test('c:check 缺 references 时 D04 必须 not_run 且绝不能 pass', () => {
  const findings = [];
  const meta = {
    baseLanguage: 'cn', scopeVersion: '0'.repeat(64), b3: { digest: '1'.repeat(64) }, ends: ['pc'],
    nodes: [{ end: 'pc', nodeId: '10:2', role: 'sec', domId: 'sec-gate', designBox: { x: 0, y: 0, w: 3840, h: 2160 } }],
    tabBindings: [], nodesLength: 1,
  };
  const cases = checkedReferences(null, undefined, meta, '/tmp/product-pack', findings, []);
  assert.deepEqual(cases, []);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].check, 'D04');
  assert.equal(findings[0].status, 'not_run');
  assert.match(findings[0].detail, /npm run c:references/);
});

test('c:references 物理隔离校验拦截 Windows 分隔符与符号链接祖先绕过', async (context) => {
  assert.equal(pathsOverlap('C:\\pack', 'C:\\pack\\out', path.win32), true);
  assert.equal(pathsOverlap('C:\\pack', 'c:\\PACK\\nested\\out', path.win32), true);
  assert.equal(pathsOverlap('C:\\pack\\out', 'C:\\pack', path.win32), true);
  assert.equal(pathsOverlap('C:\\pack', 'C:\\pack-out', path.win32), false);
  assert.equal(pathsOverlap('C:\\pack', 'D:\\out', path.win32), false);

  const root = temp(context, 'refs-isolation');
  const packDir = join(root, 'c2-pack');
  const handoffDir = join(root, 'b3-handoff');
  mkdirSync(packDir, { recursive: true });
  mkdirSync(handoffDir, { recursive: true });
  const packLink = join(root, 'pack-link');
  const handoffLink = join(root, 'handoff-link');
  symlinkSync(packDir, packLink, 'junction');
  symlinkSync(handoffDir, handoffLink, 'junction');

  for (const out of [
    join(packDir, 'refs'),
    join(packLink, 'refs-not-yet-created'),
    join(handoffLink, 'nested', 'refs'),
    root,
  ]) {
    await assert.rejects(
      () => runCReferences({ handoff: handoffDir, pack: packDir, out }),
      /物理分离/,
    );
  }
});

test('Chromium 硬依赖可解析到本机 Chrome，不再静默依赖人工环境变量', { skip: skipWithoutPlaywright() }, async () => {
  const loaded = await launchChromium(null, { headless: true });
  try {
    assert.ok(loaded.executablePath && existsSync(loaded.executablePath));
    if (process.platform === 'darwin') {
      assert.match(loaded.executablePath, /Google Chrome\.app\/Contents\/MacOS\/Google Chrome$/);
    }
    assert.equal(typeof loaded.browser.version, 'function');
    assert.match(await loaded.browser.version(), /^\d+\./);
  } finally {
    await loaded.browser.close();
  }
});
