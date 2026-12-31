import { reviewReply } from './review-reply.mjs';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readSync } from 'node:fs';
import { readRegular } from './c-check/evidence.mjs';
import { byteDigest, checkHandoff, endFile, HANDOFF_CONSUMER, PACK_FILES } from './handoff-check.mjs';
import { inspectAcceptance, requireD } from './d-proof.mjs';
import { previewCases } from './d-proof.mjs';
import { describeReviewShell } from './review-shell.mjs';
import { shellFiles } from '../qa-shell/shell-files.mjs';
import { adapterSource, buildDebugUi, compactContract } from './debug-data.mjs';
import { readRegularFileBytes, verifyDeliveryFiles } from './c-patch-fingerprint.mjs';

const imageSessions = new Map();
let imageBytes = 0;
let imageInflight = 0;
const imageLimit = 4 * 1024 * 1024;
function sweepImages() {
  const now = Date.now();
  for (const [id, session] of imageSessions) {
    if (now - session.seen <= 30 * 60 * 1000) continue;
    imageBytes -= session.bytes;
    imageSessions.delete(id);
  }
}
function imageMagic(bytes) {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpeg';
  if (bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  return '';
}
function decodeImage(bytes) {
  return new Promise((resolve) => {
    const child = spawn('python3', ['-c', `import sys
from io import BytesIO
from PIL import Image
Image.MAX_IMAGE_PIXELS = 16000000
data = sys.stdin.buffer.read()
im = Image.open(BytesIO(data))
w, h = im.size
if w < 1 or h < 1 or w > 4096 or h > 4096 or w * h > 16000000:
    raise SystemExit(2)
im.load()
fmt = {'PNG':'png','JPEG':'jpeg','WEBP':'webp'}.get(im.format)
if not fmt:
    raise SystemExit(3)
out = BytesIO()
im.save(out, im.format)
sys.stdout.buffer.write(fmt.encode() + b"\\n" + out.getvalue())`], { stdio: ['pipe', 'pipe', 'ignore'] });
    const chunks = [];
    child.stdout.on('data', (chunk) => chunks.push(chunk));
    child.on('close', (code) => {
      const body = Buffer.concat(chunks);
      const split = body.indexOf(10);
      resolve(code === 0 && split > 0 ? { format: body.subarray(0, split).toString(), body: body.subarray(split + 1) } : null);
    });
    child.stdin.end(bytes);
  });
}
function readBody(request, response, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    request.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > limit) {
        settled = true;
        response.writeHead(413, { Connection: 'close', 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
        response.end();
        request.destroy();
        reject(Object.assign(new Error('too-large'), { status: 413, sent: true }));
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => { if (!settled) resolve(Buffer.concat(chunks)); });
    request.on('error', () => { if (!settled) reject(Object.assign(new Error('broken'), { status: 400 })); });
  });
}
// 本地预览同样吃 entry 注入：产品与壳并行加载（xdsite-first-load）。
// shellFiles 按 entry 变体产出，不能直接模块级共享一份。
const shellCache = new Map();
function shellFor(entry) {
  const key = entry ?? '';
  if (!shellCache.has(key)) shellCache.set(key, shellFiles({ entry }));
  return shellCache.get(key);
}
const types = new Map(Object.entries({ html:'text/html; charset=utf-8', mjs:'text/javascript; charset=utf-8', js:'text/javascript; charset=utf-8',
  json:'application/json; charset=utf-8', css:'text/css; charset=utf-8', svg:'image/svg+xml', png:'image/png', jpg:'image/jpeg', jpeg:'image/jpeg',
  webp:'image/webp', gif:'image/gif', mp4:'video/mp4', webm:'video/webm', woff:'font/woff', woff2:'font/woff2', otf:'font/otf', ttf:'font/ttf' }));

function samplesFor(options, page) {
  if (options.debugSamples) return options.debugSamples;
  if (!options.handoffPack) {
    requireD(!options.consumerContract, '消费者契约缺对应 B3 包');
    return [];
  }
  const handoff = checkHandoff({ pack: options.handoffPack, expectVersion: page.b3.version, scopeVersion: page.scopeVersion,
    consumerContract: options.consumerContract ?? HANDOFF_CONSUMER }, { includePayloads: true });
  requireD(handoff.ok && handoff.manifestSha256 === page.b3.digest, 'QA 样例未绑定当前成品的 B3：' + (handoff.message ?? '摘要不符'));
  return JSON.parse(handoff.payloads.get(PACK_FILES.samples)).samples.filter((row) => row.testData === true);
}

function debugContract(options, page) {
  if (options.debugContract) return options.debugContract;
  if (!options.handoffPack) return null;
  const handoff = checkHandoff({ pack: options.handoffPack, expectVersion: page.b3.version, scopeVersion: page.scopeVersion,
    consumerContract: options.consumerContract ?? HANDOFF_CONSUMER }, { includePayloads: true });
  requireD(handoff.ok && handoff.manifestSha256 === page.b3.digest, '调试契约未绑定当前成品的 B3');
  const inventories = Object.fromEntries((handoff.ends ?? []).map((end) => [end, JSON.parse(handoff.payloads.get(endFile(end))).inventory]));
  const contract = compactContract(JSON.parse(handoff.payloads.get(PACK_FILES.dataContract)), JSON.parse(handoff.payloads.get(PACK_FILES.obligations)), inventories);
  return contract.fields.length || contract.links.length ? contract : null;
}

function debugPresentation(options, page) {
  if (!options.handoffPack) return buildDebugUi({ dataContract: options.debugContract, page });
  const handoff = checkHandoff({ pack: options.handoffPack, expectVersion: page.b3.version, scopeVersion: page.scopeVersion,
    consumerContract: options.consumerContract ?? HANDOFF_CONSUMER }, { includePayloads: true });
  if (!handoff.ok) return null;
  const inventories = Object.fromEntries((handoff.ends ?? []).map((end) => [end, JSON.parse(handoff.payloads.get(endFile(end))).inventory]));
  return buildDebugUi({ dataContract: JSON.parse(handoff.payloads.get(PACK_FILES.dataContract)),
    obligations: JSON.parse(handoff.payloads.get(PACK_FILES.obligations)), inventories, page });
}

const STATIC_BASELINE_LIMIT = 256 * 1024 * 1024;

function comparePreviewFile(path, expected, scratch) {
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size !== expected.length) return false;
    for (let offset = 0; offset < expected.length; offset += scratch.length) {
      const chunk = expected.subarray(offset, offset + scratch.length);
      if (readSync(fd, scratch, 0, chunk.length, offset) !== chunk.length
        || !scratch.subarray(0, chunk.length).equals(chunk)) return false;
    }
    return readSync(fd, scratch, 0, 1, expected.length) === 0;
  } finally {
    closeSync(fd);
  }
}

// Startup has validated the manifest. Derive exact directory membership from it,
// never from a later (potentially modified) snapshot of the product.
function createStaticSubresourceGate(root, files) {
  const dirs = new Map();
  let total = 0;
  for (const [key, row] of Object.entries(files)) {
    total += row.bytes;
    let dir = '';
    for (const name of key.slice('page/'.length).split('/')) {
      if (!dirs.has(dir)) dirs.set(dir, new Set());
      dirs.get(dir).add(name);
      dir = dir ? dir + '/' + name : name;
    }
  }
  const scratch = Buffer.allocUnsafe(64 * 1024);
  let baseline;
  let batch;

  function verify() {
    if (total > STATIC_BASELINE_LIMIT) {
      verifyDeliveryFiles(root, files, { prefix: 'page/', label: 'QA 预览成品目录' });
      return;
    }
    // Timestamps can collide or be restored. Compare all bytes against a private
    // SHA-256-verified copy and publish it only after a successful complete walk.
    const next = baseline ?? new Map();
    for (const [dir, children] of dirs) {
      const path = join(root, dir);
      if (!lstatSync(path).isDirectory()) throw new Error('交付目录类型异常：' + dir);
      const names = readdirSync(path);
      if (names.length !== children.size || names.some((name) => !children.has(name))) {
        throw new Error('交付目录存在新增未登记或缺失的条目：page/' + dir);
      }
      for (const name of children) {
        const rel = dir ? dir + '/' + name : name;
        if (dirs.has(rel)) continue;
        const expected = files['page/' + rel];
        if (!baseline) {
          const bytes = readRegularFileBytes(root, rel);
          if (bytes.length !== expected.bytes || byteDigest(bytes) !== expected.sha256) {
            throw new Error('交付文件 SHA-256 校验失败：' + rel);
          }
          next.set(rel, bytes);
        } else {
          const file = join(path, name);
          if (!lstatSync(file).isFile() || !comparePreviewFile(file, baseline.get(rel), scratch)) {
            throw new Error('交付文件已变更：' + rel);
          }
        }
      }
    }
    baseline = next;
  }

  // Only requests already waiting when the scan starts may share that scan.
  return () => {
    batch ??= new Promise((resolve, reject) => setImmediate(() => {
      batch = undefined;
      try {
        verify();
        resolve();
      } catch (error) {
        reject(new Error(error.message + '；必须重新验收', { cause: error }));
      }
    }));
    return batch;
  };
}

export async function startPreview(options) {
  const accepted = inspectAcceptance(options);
  verifyDeliveryFiles(join(options.pagePack, 'page'), accepted.binding.files, {
    prefix: 'page/',
    label: 'D 预览成品目录',
  });
  return servePreview(options, accepted);
}

export async function servePreview(options, accepted) {
  const { binding, page, fingerprint } = accepted;
  const productRoot = join(options.pagePack, 'page');
  const enforceManifest = Object.keys(binding.files ?? {}).length > 0;
  let staticGate = null;
  if (enforceManifest) {
    verifyDeliveryFiles(productRoot, binding.files, { prefix: 'page/', label: 'QA 预览成品目录' });
    staticGate = createStaticSubresourceGate(productRoot, binding.files);
  }
  const samples = samplesFor(options, page);
  const byState = new Map(samples.map((sample, index) => ['sample-' + index, sample]));
  const entry = binding.language + '.html';
  const port = options.port === undefined ? 0 : Number(options.port);
  requireD(Number.isInteger(port) && port >= 0 && port <= 65535, '预览端口无效');
  const bases = ['pageVersion', 'checkVersion', 'checkDigest', 'scopeVersion'];
  // manual-waiver-with-reason：被豁免的像素项必须随预览下发，QA 壳显著标注由人重点复核（issue #231 决办）。
  const waivers = (accepted.report?.pixels ?? []).filter((pixel) => pixel.waiver?.kind === 'manual-waiver-with-reason')
    .map((pixel) => ({
      target: [pixel.screenId, pixel.caseId, pixel.domId].join(':'),
      reason: pixel.waiver.reason,
      geometryMaxErrorPx: pixel.waiver.geometryMaxErrorPx,
      originalStatus: pixel.waiver.originalStatus,
      decidedBy: pixel.waiver.decidedBy,
      decidedAt: pixel.waiver.decidedAt,
      // 已人工复核（A-v1.24 A16）：复核标记随豁免记录下发，QA 壳据此只给未复核项挂红色横幅
      ...(pixel.waiver.reviewedBy ? { reviewedBy: pixel.waiver.reviewedBy, reviewedAt: pixel.waiver.reviewedAt } : {}),
    }));
  const info = { entry, language: binding.language, fingerprint, base: Object.fromEntries(bases.map((key) => [key, binding[key]])),
    ...accepted.localeReview,
    capabilities: { imageUpload: true },
    nodes: page.nodes.map(({ end, module, nodeId, domId, role }) => ({ end, module, nodeId, domId, role })),
    cases: previewCases(page),
    ...(waivers.length ? { waivers } : {}),
    states: [{ id:'real', label:'真实配置' }, ...[...byState].map(([id, sample]) => ({ id, label:sample.id, caption:sample.label ?? sample.coverage?.label ?? sample.scenario }))],
    dataContract: debugContract(options, page), debugUi: debugPresentation(options, page) };
  const reviewShell = describeReviewShell(info, accepted.localeReview ? 'f:preview' : 'd:preview');
  const server = createServer(async (request, response) => {
    function send(status, body = '', type = 'text/plain; charset=utf-8', policy = "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'", extra = {}) {
      response.writeHead(status, { 'Content-Type':type, 'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff',
        'Referrer-Policy':'no-referrer', 'Content-Security-Policy':policy, ...cookie, ...extra });
      response.end(request.method === 'HEAD' ? undefined : body);
    }
    const origin = 'http://127.0.0.1:' + server.address().port;
    sweepImages();
    const cookieId = /(?:^|; )onepage-qa=([a-f0-9]{64})/.exec(request.headers.cookie ?? '')?.[1];
    let session = cookieId && imageSessions.get(cookieId)?.server === server && imageSessions.get(cookieId)?.fingerprint === fingerprint ? imageSessions.get(cookieId) : null;
    const cookie = {};
    if (session) session.seen = Date.now();
    try {
      if (request.headers.host !== '127.0.0.1:' + server.address().port) return send(403);
      const requestUrl = new URL(request.url, origin);
      const entry = ['/qa-preview/', '/qa-preview/index.html', '/qa-preview/config.json'].includes(requestUrl.pathname);
      if (entry && !session && ['GET', 'HEAD'].includes(request.method)) {
        const id = randomBytes(32).toString('hex');
        session = { id, fingerprint, server, images: new Map(), bytes: 0, seen: Date.now() };
        imageSessions.set(id, session);
        cookie['Set-Cookie'] = 'onepage-qa=' + id + '; HttpOnly; SameSite=Strict; Path=/qa-preview/';
      }
      if (requestUrl.pathname === '/qa-preview/debug-image' && request.method === 'POST') {
        if (request.headers.origin !== origin || !session || cookieId !== session.id) return send(403);
        if (imageInflight >= 4) return send(429);
        imageInflight += 1;
        try {
          const bytes = await readBody(request, response, imageLimit);
          if (!imageMagic(bytes)) return send(415);
          const decoded = await decodeImage(bytes);
          if (!decoded?.body?.length) return send(400);
          if (session.images.size >= 32 || session.bytes + decoded.body.length > 32 * 1024 * 1024 || imageBytes + decoded.body.length > 64 * 1024 * 1024) return send(413);
          const id = randomBytes(16).toString('hex');
          session.images.set(id, decoded);
          session.bytes += decoded.body.length;
          imageBytes += decoded.body.length;
          const ext = decoded.format === 'jpeg' ? 'jpg' : decoded.format;
          return send(200, JSON.stringify({ url: origin + '/qa-preview/debug-image/' + id + '.' + ext }), types.get('json'));
        } catch (error) {
          if (!error.sent) return send(error.status || 400);
          return;
        } finally { imageInflight -= 1; }
      }
      const imageMatch = /^\/qa-preview\/debug-image\/([a-f0-9]{32})\.(png|jpe?g|webp)$/.exec(requestUrl.pathname);
      if (imageMatch) {
        if (!['GET', 'HEAD'].includes(request.method)) return send(405);
        const found = session?.images.get(imageMatch[1]);
        if (!found || cookieId !== session?.id) return send(404);
        const type = found.format === 'png' ? 'image/png' : found.format === 'webp' ? 'image/webp' : 'image/jpeg';
        return send(200, found.body, type);
      }
      if (!['GET','HEAD'].includes(request.method)) return send(405);
      const { pathname, search } = new URL(request.url, 'http://127.0.0.1');
      if (pathname === '/qa-preview/config.json' && !search) {
        if (enforceManifest) {
          verifyDeliveryFiles(productRoot, binding.files, { prefix: 'page/', label: 'QA 预览成品目录' });
        }
        return send(200, JSON.stringify(info), types.get('json'));
      }
      if (pathname === '/qa-preview/samples.json' && !search) return send(200, JSON.stringify(samples), types.get('json'));
      if (pathname.startsWith('/qa-preview/') && !search) {
        const file = pathname.slice('/qa-preview/'.length) || 'index.html';
        const shell = shellFor(entry);
        if (shell.has(file)) return send(200, shell.get(file), types.get(file.split('.').at(-1)));
      }
      const match = /^\/product\/(real|sample-\d+|debug)\/(.+)$/.exec(pathname);
      if (!match) return send(404);
      const [, state, path] = match;
      const sample = byState.get(state);
      if (state !== 'real' && state !== 'debug' && !sample) return send(404);
      if (state === 'debug' && path === '__data__') return send(404);
      if (path === '__data__' && sample) {
        const status = ['missing','404'].includes(sample.state) ? 404 : sample.state === 'failure' ? 503 : 200;
        return send(status, JSON.stringify(sample.data ?? null), types.get('json'));
      }
      if (enforceManifest) {
        if (/\.html?$/i.test(path)) verifyDeliveryFiles(productRoot, binding.files, { prefix: 'page/', label: 'QA 预览成品目录' });
        else await staticGate();
      }
      if (search || !Object.hasOwn(binding.files, 'page/' + path)) return send(404);
      let bytes = readRegular(productRoot, path);
      const expected = binding.files['page/' + path];
      if (bytes.length !== expected.bytes || byteDigest(bytes) !== expected.sha256) return send(409, '成品已变更；必须重新验收');
      if (/^js\/config(?:-[a-z]+)?\.js$/.test(path) && sample) {
        const url = sample.state === 'missing' ? 'null' : 'location.origin + ' + JSON.stringify('/product/' + state + '/__data__');
        bytes = Buffer.concat([bytes, Buffer.from('\nwindow.OnePageConfig.dataUrl = ' + url + ';\n')]);
      }
      if (state === 'debug' && request.method === 'GET' && /^js\/config(?:-[a-z]+)?\.js$/.test(path)) {
        bytes = Buffer.concat([Buffer.from(bytes), Buffer.from(adapterSource(info.dataContract, fingerprint))]);
      }
      return send(200, bytes, types.get(path.split('.').at(-1)) ?? 'application/octet-stream', "frame-ancestors 'self'; object-src 'none'; base-uri 'none'");
    } catch (error) { return send(409, error?.message || '不能读取已验收的同版文件；必须重新验收'); }
  });
  await new Promise((done, fail) => {
    server.once('error', fail);
    server.listen(port, '127.0.0.1', () => { server.off('error', fail); done(); });
  });
  const url = 'http://127.0.0.1:' + server.address().port + '/qa-preview/';
  return { url, reviewShell, reviewReply: reviewReply(accepted.localeReview ? 'F' : 'D', fingerprint), close: () => new Promise((done, fail) => server.close((error) => {
    for (const [id, item] of imageSessions) if (item.server === server) { imageBytes -= item.bytes; imageSessions.delete(id); }
    if (error) fail(error); else done();
  })) };
}
