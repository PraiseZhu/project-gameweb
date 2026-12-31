import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, writeFileSync, rmSync, mkdirSync, readFileSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { makeMemoryKv } from './fixtures/comment-kv.mjs';
import { browserCaseMs } from './browser-test-budget.mjs';
import { skipWithoutPlaywright } from './helpers/env.mjs';
import { shellFiles } from '../qa-shell/shell-files.mjs';
import { inspectRound, previewShellFiles, renderWorkerTemplate } from '../src/xdsite/build-preview-site.mjs';
import { sha256Hex } from '../src/canonical.mjs';
import { byteDigest } from '../src/handoff-check.mjs';
import {
  assignPinNumbers,
  createQaComments,
  locateElement,
  mergeCommentLists,
  normalizeCommentRow,
  resolveCommentApiUrl,
  toWireComment,
} from '../qa-shell/qa-comments.mjs';

const FP_A = 'a'.repeat(64);
const FP_B = 'b'.repeat(64);

async function loadRenderedWorkerModule(t) {
  const dir = mkdtempSync(join(tmpdir(), 'xdsite-295-worker-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const shell = previewShellFiles({
    entry: 'cn.html',
    language: 'cn',
    fingerprint: FP_A,
    siteRound: 1,
    nodes: [],
    cases: [],
    states: [],
  }, []);
  const file = join(dir, 'worker.mjs');
  writeFileSync(file, renderWorkerTemplate(shell.keys()));
  return await import(pathToFileURL(file).href + '?t=' + Date.now());
}

function makeWire(overrides = {}) {
  return {
    id: 'comment_000001',
    pageKey: 'onepage-fixture-r1',
    body: '按钮位置需要微调',
    context: { lang: 'cn', region: 'pc', state: 'real', composition: 'sec-1' },
    anchor: { path: ['pc', '1:2', '1:3', 'btn-primary'], u: 0.5, v: 0.25 },
    viewport: { width: 1440, height: 900 },
    resolved: false,
    replies: [],
    meta: { version: 1, lang: 'cn', end: 'pc', screen: 'sec-1' },
    ...overrides,
  };
}

function b64url(obj) {
  return Buffer.from(JSON.stringify(obj)).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function makePlatformHeaders({ userId = 'u1', name = '测试甲', anonymous = false, siteId = 'site-1', siteUuid = '0123456789abcdef0123456789abcdef', slug = 'preview-test', versionId = 'ver-1', traceId = 'trace-1', overrideUserHeader } = {}) {
  const payload = {
    purpose: 'internal_worker_jwt',
    anonymous,
    sub: anonymous ? 'anonymous' : userId,
    siteId,
    siteUuid,
    slug,
    routeId: 'route-1',
    versionId,
    policyVersion: 1,
    traceId,
    env: 'prod',
    ...(anonymous ? {} : { user: { id: userId, name, email: null, employeeStatus: 'active' } }),
  };
  const token = b64url({ alg: 'none', typ: 'JWT' }) + '.' + b64url(payload) + '.sig';
  return {
    'CF-Platform-Auth': token,
    'CF-Platform-User': overrideUserHeader ?? (anonymous ? 'anonymous' : userId),
    'CF-Platform-Site-Id': siteId,
    'CF-Platform-Site-Slug': slug,
    'CF-Platform-Version': versionId,
    'CF-Platform-Trace-Id': traceId,
  };
}

function makeGatewayEnv(kv, capability = 'cap-site-1') {
  return {
    XD_CELL_DATA_SITE_CAPABILITY: capability,
    XD_CELL_KV_GATEWAY: {
      async fetch(request) {
        const auth = request.headers.get('Authorization');
        if (auth !== 'Bearer ' + capability) {
          return Response.json({ ok: false, error: { code: 'UNAUTHORIZED', message: 'bad cap' } }, { status: 401 });
        }
        const path = new URL(request.url).pathname;
        const body = await request.json();
        if (path === '/v1/data/site/get') {
          const val = await kv.get(body.key, { type: body.type });
          return Response.json({ ok: true, found: val !== null, value: val });
        }
        if (path === '/v1/data/site/set') {
          await kv.put(body.key, body.value, { type: body.type });
          return Response.json({ ok: true });
        }
        if (path === '/v1/data/site/list') {
          const res = await kv.list(body);
          return Response.json({ ok: true, ...res });
        }
        return Response.json({ ok: false, error: { code: 'NOT_FOUND', message: 'unknown' } }, { status: 404 });
      },
    },
  };
}

test('SC1：渲染后单文件 worker 无裸依赖，default fetch 经真实平台绑定/JWT 头读写、拒匿名与伪造头、缺存储 503', async (t) => {
  const mod = await loadRenderedWorkerModule(t);
  assert.equal(typeof mod.default?.fetch, 'function');
  assert.equal(typeof mod.createWorker, 'function');
  assert.equal(typeof mod.handleComments, 'function');

  const kv = makeMemoryKv();
  const env = { ...makeGatewayEnv(kv), ASSETS: { fetch: () => new Response(null, { status: 404 }) } };
  const noKvEnv = { ASSETS: { fetch: () => new Response(null, { status: 404 }) } };

  // No auth header -> 401
  const rNoAuth = await mod.default.fetch(new Request('https://preview.invalid/api/qa-comments?pageKey=onepage-fixture-r1'), env);
  assert.equal(rNoAuth.status, 401);

  // Bare spoofed CF-Platform-User header without CF-Platform-Auth JWT -> 401
  const rSpoof = await mod.default.fetch(new Request('https://preview.invalid/api/qa-comments?pageKey=onepage-fixture-r1', {
    headers: { 'CF-Platform-User': 'spoofed-admin' },
  }), env);
  assert.equal(rSpoof.status, 401);

  // Anonymous JWT -> 401
  const rAnon = await mod.default.fetch(new Request('https://preview.invalid/api/qa-comments?pageKey=onepage-fixture-r1', {
    headers: makePlatformHeaders({ anonymous: true }),
  }), env);
  assert.equal(rAnon.status, 401);

  // Mismatched CF-Platform-User vs JWT sub -> 503
  const rMismatch = await mod.default.fetch(new Request('https://preview.invalid/api/qa-comments?pageKey=onepage-fixture-r1', {
    headers: makePlatformHeaders({ userId: 'u1', overrideUserHeader: 'u2' }),
  }), env);
  assert.equal(rMismatch.status, 503);

  // Authenticated but missing gateway/capability -> 503 (no fake sharing)
  const rNoKv = await mod.default.fetch(new Request('https://preview.invalid/api/qa-comments?pageKey=onepage-fixture-r1', {
    headers: makePlatformHeaders({ userId: 'u1', name: '测试甲' }),
  }), noKvEnv);
  assert.equal(rNoKv.status, 503);
  assert.equal(rNoKv.headers.get('cache-control'), 'no-store');
  assert.equal((await rNoKv.json()).error, 'shared_storage_unavailable');

  // Authenticated + real gateway binding -> POST & GET succeed via default.fetch (NO getSdk mock!)
  const authHeaders = makePlatformHeaders({ userId: 'u1', name: '测试甲' });
  const rPost = await mod.default.fetch(new Request('https://preview.invalid/api/qa-comments?pageKey=onepage-fixture-r1', {
    method: 'POST',
    headers: { ...authHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify(makeWire({ id: 'comment_default_01', body: '默认产包直写验证' })),
  }), env);
  assert.equal(rPost.status, 200);
  const postJson = await rPost.json();
  assert.equal(postJson.durable, true);
  assert.equal(postJson.comment.author.id, 'u1');

  const rGet = await mod.default.fetch(new Request('https://preview.invalid/api/qa-comments?pageKey=onepage-fixture-r1', {
    headers: makePlatformHeaders({ userId: 'u2', name: '测试乙' }),
  }), env);
  assert.equal(rGet.status, 200);
  const getJson = await rGet.json();
  assert.equal(getJson.durable, true);
  assert.equal(getJson.comments.length, 1);
  assert.equal(getJson.comments[0].body, '默认产包直写验证');
});

test('SC1：worker SSO 401、缺 KV 503 与非法子路径 404', async (t) => {
  const mod = await loadRenderedWorkerModule(t);
  const ASSETS = { fetch: () => new Response(null, { status: 404 }) };

  const anonWorker = mod.createWorker({
    getSdk: async () => ({
      getCurrentUser: () => null,
      createRuntime: () => ({ kv: makeMemoryKv() }),
    }),
  });
  const r401 = await anonWorker.fetch(new Request('https://preview.invalid/api/qa-comments?pageKey=pk-1'), { ASSETS });
  assert.equal(r401.status, 401);
  assert.equal((await r401.json()).error, 'login_required');

  const noKvWorker = mod.createWorker({
    getSdk: async () => ({
      getCurrentUser: () => ({ id: 'u1', name: '测试甲' }),
      createRuntime: () => ({ kv: null }),
    }),
  });
  const r503 = await noKvWorker.fetch(new Request('https://preview.invalid/api/qa-comments?pageKey=pk-1'), { ASSETS });
  assert.equal(r503.status, 503);
  assert.equal((await r503.json()).error, 'shared_storage_unavailable');

  const r404 = await noKvWorker.fetch(new Request('https://preview.invalid/api/qa-comments/unknown'), { ASSETS });
  assert.equal(r404.status, 404);
});

test('SC1：worker KV 独立键共享、多用户不互相覆盖、回复合并、轮次隔离与契约校验', async (t) => {
  const mod = await loadRenderedWorkerModule(t);
  const kv = makeMemoryKv();
  let currentUser = { id: 'u1', name: '测试甲' };
  const worker = mod.createWorker({
    getSdk: async () => ({
      getCurrentUser: () => currentUser,
      createRuntime: () => ({ kv }),
    }),
  });
  const ASSETS = { fetch: () => new Response(null, { status: 404 }) };
  const post = (pageKey, payload) => worker.fetch(new Request('https://preview.invalid/api/qa-comments?pageKey=' + encodeURIComponent(pageKey), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }), { ASSETS });
  const get = (pageKey) => worker.fetch(new Request('https://preview.invalid/api/qa-comments?pageKey=' + encodeURIComponent(pageKey)), { ASSETS });

  // Bad requests
  assert.equal((await get('')).status, 400);
  assert.equal((await worker.fetch(new Request('https://preview.invalid/api/qa-comments?pageKey=pk', { method: 'DELETE' }), { ASSETS })).status, 405);
  assert.equal((await worker.fetch(new Request('https://preview.invalid/api/qa-comments?pageKey=pk', { method: 'POST', body: '{bad' }), { ASSETS })).status, 400);
  assert.equal((await post('onepage-fixture-r1', { id: 'bad' })).status, 422);

  // Two users write concurrently to same pageKey
  currentUser = { id: 'u1', name: '测试甲' };
  const w1 = await post('onepage-fixture-r1', makeWire({ id: 'comment_user_001', body: '第一条评论', author: { id: 'spoof', name: '伪造' } }));
  assert.equal(w1.status, 200);
  const w1Body = await w1.json();
  assert.equal(w1Body.durable, true);
  assert.equal(w1Body.comment.author.id, 'u1');

  currentUser = { id: 'u2', name: '测试乙' };
  const w2 = await post('onepage-fixture-r1', makeWire({ id: 'comment_user_002', body: '第二条评论' }));
  assert.equal(w2.status, 200);

  // Update first comment with reply and resolved state
  const w1Update = await post('onepage-fixture-r1', makeWire({
    id: 'comment_user_001',
    resolved: true,
    replies: [{ id: 'reply_000001', body: '已确认修改', createdAt: 100 }],
  }));
  assert.equal(w1Update.status, 200);
  const u1Json = await w1Update.json();
  assert.equal(u1Json.comment.resolved, true);
  assert.equal(u1Json.comment.replies.length, 1);

  // Reply count limit (>30 -> 422)
  const tooMany = Array.from({ length: 31 }, (_, i) => ({ id: 'reply_limit_' + String(i).padStart(3, '0'), body: 'r' + i, createdAt: i }));
  assert.equal((await post('onepage-fixture-r1', makeWire({ id: 'comment_user_002', replies: tooMany }))).status, 422);

  // GET returns both comments on r1, and isolates r2
  const listR1 = await (await get('onepage-fixture-r1')).json();
  assert.equal(listR1.durable, true);
  assert.equal(listR1.source, 'independent-keys');
  assert.equal(listR1.comments.length, 2);
  assert.equal(listR1.comments.find((c) => c.id === 'comment_user_001').replies.length, 1);

  const listR2 = await (await get('onepage-fixture-r2')).json();
  assert.equal(listR2.durable, true);
  assert.equal(listR2.comments.length, 0);
});

test('SC1：previewShellFiles 输出确定性同源 commentApi 与轮次隔离 commentPageId', () => {
  const s1 = previewShellFiles({ entry: 'cn.html', language: 'cn', fingerprint: FP_A, siteRound: 1, nodes: [], cases: [], states: [] }, []);
  const s2 = previewShellFiles({ entry: 'cn.html', language: 'cn', fingerprint: FP_A, siteRound: 2, nodes: [], cases: [], states: [] }, []);
  const s3 = previewShellFiles({ entry: 'cn.html', language: 'cn', fingerprint: FP_B, siteRound: 1, nodes: [], cases: [], states: [] }, []);
  const c1 = JSON.parse(s1.get('config.json').toString('utf8'));
  const c2 = JSON.parse(s2.get('config.json').toString('utf8'));
  const c3 = JSON.parse(s3.get('config.json').toString('utf8'));

  assert.equal(c1.commentApi, '/api/qa-comments');
  assert.equal(c2.commentApi, '/api/qa-comments');
  assert.notEqual(c1.commentPageId, c2.commentPageId, '不同轮次 commentPageId 必须隔离');
  assert.notEqual(c1.commentPageId, c3.commentPageId, '不同页面 fingerprint commentPageId 必须隔离');
  // Re-running with same input produces identical bytes
  const s1Again = previewShellFiles({ entry: 'cn.html', language: 'cn', fingerprint: FP_A, siteRound: 1, nodes: [], cases: [], states: [] }, []);
  assert.deepEqual(s1.get('config.json'), s1Again.get('config.json'));
});

test('SC1：客户端 URL 解析、wire 转换与同步去重保护未同步记录', () => {
  assert.equal(resolveCommentApiUrl('/api/qa-comments?foo=1&pageKey=old#frag', 'pk-new'), '/api/qa-comments?foo=1&pageKey=pk-new');
  assert.equal(resolveCommentApiUrl('https://evil.invalid/api/qa-comments', 'pk-new'), null);
  assert.equal(resolveCommentApiUrl('//evil.invalid/api/qa-comments', 'pk-new'), null);

  const localPending = normalizeCommentRow({
    commentId: 'local_pending_1',
    text: '本地待同步意见',
    end: 'pc',
    screen: 'sec-1',
    lang: 'cn',
    resolved: true,
    createdAt: 20,
    updatedAt: 25,
  });
  const remoteOlder = toWireComment({
    commentId: 'local_pending_1',
    text: '远端旧版本',
    end: 'pc',
    screen: 'sec-1',
    lang: 'cn',
    resolved: false,
    location: null,
    replies: [],
  }, 'pk-1');
  remoteOlder.createdAt = 20;
  remoteOlder.updatedAt = 20;
  const remoteOther = toWireComment({
    commentId: 'remote_only_01',
    text: '远端同事意见',
    end: 'mobile',
    screen: 'sec-2',
    lang: 'cn',
    resolved: false,
    location: null,
    replies: [],
  }, 'pk-1');
  remoteOther.createdAt = 10;
  remoteOther.updatedAt = 10;

  const merged = mergeCommentLists([remoteOlder, remoteOther], [localPending], { pendingIds: new Set(['local_pending_1']) });
  assert.equal(merged.length, 2);
  assert.equal(merged[0].commentId, 'remote_only_01');
  assert.equal(merged[1].resolved, true, '未同步本地状态变更不得被远端旧快照覆盖');
});

test('SC2：assignPinNumbers 排除已解决项且编号连续', () => {
  const numbers = assignPinNumbers([
    { commentId: 'c1', resolved: false },
    { commentId: 'c2', resolved: true },
    { commentId: 'c3', resolved: false },
  ]);
  assert.equal(numbers.get('c1'), 1);
  assert.equal(numbers.has('c2'), false);
  assert.equal(numbers.get('c3'), 2);
});

test('SC2：locateElement 支持扩大到父级并识别弹窗 overlayId', () => {
  const screenEl = {
    id: 'sec-1',
    dataset: { screen: '1' },
    hidden: false,
    closest: (sel) => (sel === '[data-device]' ? { dataset: { device: 'pc' } } : null),
    querySelectorAll: () => [],
    getClientRects: () => [{ left: 0, top: 0, width: 1440, height: 900 }],
    parentElement: null,
  };
  const overlayEl = {
    id: 'modal-info',
    hidden: false,
    inert: false,
    closest: (sel) => (sel === '[data-overlay]:not([hidden]):not([inert])' ? overlayEl : null),
  };
  const parentEl = {
    id: 'card-wrap',
    dataset: {},
    closest: (sel) => (sel === '[data-overlay]:not([hidden]):not([inert])' ? overlayEl : null),
    parentElement: screenEl,
  };
  const childEl = {
    id: 'card-btn',
    dataset: {},
    closest: (sel) => (sel === '[data-overlay]:not([hidden]):not([inert])' ? overlayEl : null),
    querySelectorAll: () => [],
    parentElement: parentEl,
  };
  const doc = {
    getElementById: (id) => (id === 'sec-1' ? screenEl : null),
    querySelectorAll: (sel) => (sel === '[data-screen].is-current' ? [screenEl] : []),
    elementFromPoint: () => childEl,
  };
  const frame = {
    contentDocument: doc,
    contentWindow: { innerWidth: 1440, innerHeight: 900, getComputedStyle: () => ({ pointerEvents: 'auto' }) },
  };
  const nodes = new Map([
    ['sec-1', { domId: 'sec-1', nodeId: '1:1', module: '1:1', end: 'pc', role: 'sec' }],
    ['card-wrap', { domId: 'card-wrap', nodeId: '1:2', module: '1:1', end: 'pc', role: 'group' }],
    ['card-btn', { domId: 'card-btn', nodeId: '1:3', module: '1:1', end: 'pc', role: 'btn' }],
  ]);

  const hit0 = locateElement(frame, { x: 100, y: 100 }, { nodes }, { parentSteps: 0 });
  assert.equal(hit0.node.domId, 'card-btn');
  assert.equal(hit0.canExpand, true);
  assert.equal(hit0.overlayId, 'modal-info');

  const hit1 = locateElement(frame, { x: 100, y: 100 }, { nodes }, { parentSteps: 1 });
  assert.equal(hit1.node.domId, 'card-wrap');
  assert.equal(hit1.canExpand, true);
});

function makeEl(tag = 'div') {
  const listeners = new Map();
  const attrs = new Map();
  const classes = new Set();
  const children = [];
  return {
    tagName: tag.toUpperCase(),
    value: '',
    textContent: '',
    hidden: false,
    tabIndex: 0,
    dataset: {},
    style: {},
    children,
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      toggle: (c, force) => (force === undefined ? (classes.has(c) ? classes.delete(c) : classes.add(c)) : (force ? classes.add(c) : classes.delete(c))),
      contains: (c) => classes.has(c),
    },
    addEventListener: (type, fn) => {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatch: (type, event = {}) => {
      const ev = { preventDefault() { this.defaultPrevented = true; }, defaultPrevented: false, returnValue: undefined, ...event };
      for (const fn of listeners.get(type) ?? []) fn(ev);
      return ev;
    },
    setAttribute: (k, v) => attrs.set(k, String(v)),
    getAttribute: (k) => attrs.get(k) ?? null,
    removeAttribute: (k) => attrs.delete(k),
    append: (...nodes) => children.push(...nodes),
    prepend: (...nodes) => children.unshift(...nodes),
    insertBefore: (node) => children.push(node),
    replaceChildren: (...nodes) => { children.length = 0; children.push(...nodes); },
    querySelector: () => null,
    querySelectorAll: () => [],
    focus() {},
    click() { this.dispatch('click'); },
  };
}

test('SC3 & SC1：仅非空未发送草稿触发 beforeunload，提交清空，导出不抹草稿，离线自动回退', async (t) => {
  const storageMap = new Map();
  const windowListeners = new Map();
  let lastExportedText = null;

  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevLocalStorage = globalThis.localStorage;
  const prevSessionStorage = globalThis.sessionStorage;
  const prevFetch = globalThis.fetch;
  const prevURL = globalThis.URL;

  globalThis.localStorage = {
    getItem: (k) => storageMap.get(k) ?? null,
    setItem: (k, v) => storageMap.set(k, String(v)),
    removeItem: (k) => storageMap.delete(k),
  };
  globalThis.sessionStorage = {
    getItem: () => null,
    setItem() {},
    removeItem() {},
  };
  globalThis.window = {
    addEventListener: (type, fn) => {
      if (!windowListeners.has(type)) windowListeners.set(type, []);
      windowListeners.get(type).push(fn);
    },
  };
  globalThis.document = {
    hidden: false,
    createElement: (tag) => makeEl(tag),
    getElementById: () => null,
  };
  globalThis.fetch = async () => new Response(JSON.stringify({ error: 'shared_storage_unavailable' }), { status: 503 });
  globalThis.URL = Object.assign(class extends prevURL {}, {
    createObjectURL: (blob) => { lastExportedText = blob; return 'blob:fixture'; },
    revokeObjectURL: () => {},
  });

  t.after(() => {
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    globalThis.localStorage = prevLocalStorage;
    globalThis.sessionStorage = prevSessionStorage;
    globalThis.fetch = prevFetch;
    globalThis.URL = prevURL;
  });

  const fireBeforeUnload = () => {
    const ev = { defaultPrevented: false, returnValue: undefined, preventDefault() { this.defaultPrevented = true; } };
    for (const fn of windowListeners.get('beforeunload') ?? []) fn(ev);
    return ev;
  };

  const fields = {
    product: { src: 'https://preview.invalid/product/real/cn.html', contentDocument: { querySelectorAll: () => [], getElementById: () => null } },
    comment: makeEl('textarea'),
    comments: makeEl('form'),
    location: makeEl('output'),
    clear: makeEl('button'),
    notes: makeEl('ol'),
    export: makeEl('button'),
    'comment-panel': makeEl('aside'),
    'close-comments': makeEl('button'),
    'toggle-comments': makeEl('button'),
    'comment-count': makeEl('span'),
  };
  fields['toggle-comments'].setAttribute('aria-expanded', 'false');

  const comments = createQaComments({
    fields,
    config: {
      fingerprint: FP_A,
      siteRound: 1,
      language: 'cn',
      commentApi: '/api/qa-comments',
      commentPageId: 'onepage-fixture-r1',
    },
    focus: () => {},
  });
  t.after(() => comments.destroy());

  // 1. Empty draft -> beforeunload NOT prevented
  assert.equal(fireBeforeUnload().defaultPrevented, false);

  // 2. Non-empty unsent draft -> beforeunload IS prevented
  fields.comment.value = '尚未提交的草稿';
  fields.comment.dispatch('input');
  assert.equal(fireBeforeUnload().defaultPrevented, true);

  // 3. Submit -> clears draft, adds comment, beforeunload NOT prevented
  fields.comments.dispatch('submit');
  assert.equal(fields.comment.value, '');
  assert.equal(comments.getRows().length, 1);
  assert.equal(fireBeforeUnload().defaultPrevented, false);

  // 4. New unsent draft + Export -> exports JSON without erasing draft
  fields.comment.value = '导出时保留的草稿';
  fields.comment.dispatch('input');
  fields.export.dispatch('click');
  assert.equal(fields.comment.value, '导出时保留的草稿');
  assert.equal(fireBeforeUnload().defaultPrevented, true);
  assert.ok(lastExportedText);
  const exported = JSON.parse(await lastExportedText.text());
  assert.equal(exported.schema, 'onepage-xdsite-comments/v1');
  assert.equal(exported.comments.length, 1);
});

test('SC1：在途旧 GET 返回不得回滚已成功 POST 的解决状态，更新的远端版本仍正常合并', async (t) => {
  const storageMap = new Map();
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevLocalStorage = globalThis.localStorage;
  const prevSessionStorage = globalThis.sessionStorage;
  const prevFetch = globalThis.fetch;

  let resolveStaleGet;
  const staleGetPromise = new Promise((resolve) => { resolveStaleGet = resolve; });
  let getCount = 0;

  globalThis.localStorage = {
    getItem: (k) => storageMap.get(k) ?? null,
    setItem: (k, v) => storageMap.set(k, String(v)),
    removeItem: (k) => storageMap.delete(k),
  };
  globalThis.sessionStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  globalThis.window = { addEventListener() {} };
  globalThis.document = { hidden: false, createElement: (tag) => makeEl(tag), getElementById: () => null };
  globalThis.fetch = async (url, init = {}) => {
    const method = init.method || 'GET';
    if (method === 'GET') {
      getCount += 1;
      if (getCount === 1) {
        // First GET stays in flight while user resolves the comment via POST.
        await staleGetPromise;
        return Response.json({
          durable: true,
          pollIntervalMs: 60000,
          comments: [{ ...makeWire({ id: 'race_comment_01', body: '竞态测试', resolved: false }), createdAt: 100, updatedAt: 100 }],
        });
      }
      return Response.json({
        durable: true,
        pollIntervalMs: 60000,
        comments: [{ ...makeWire({ id: 'race_comment_01', body: '竞态测试', resolved: false }), createdAt: 100, updatedAt: 300 }],
      });
    }
    // POST succeeds immediately with authoritative updatedAt: 200
    const body = JSON.parse(init.body);
    return Response.json({
      durable: true,
      comment: { ...body, createdAt: 100, updatedAt: 200 },
    });
  };

  t.after(() => {
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    globalThis.localStorage = prevLocalStorage;
    globalThis.sessionStorage = prevSessionStorage;
    globalThis.fetch = prevFetch;
  });

  // Seed initial local row so user can resolve it while initial GET is in flight.
  storageMap.set('onepage-qa-queue:onepage-race-r1', JSON.stringify({
    rows: [{
      commentId: 'race_comment_01',
      version: 1,
      lang: 'cn',
      end: 'pc',
      screen: 'sec-1',
      location: null,
      text: '竞态测试',
      resolved: false,
      replies: [],
      createdAt: 100,
      updatedAt: 100,
    }],
    pendingIds: [],
  }));

  const fields = {
    product: { src: 'https://preview.invalid/product/real/cn.html', contentDocument: { querySelectorAll: () => [], getElementById: () => null } },
    comment: makeEl('textarea'),
    comments: makeEl('form'),
    location: makeEl('output'),
    clear: makeEl('button'),
    notes: makeEl('ol'),
    export: makeEl('button'),
    'comment-panel': makeEl('aside'),
    'close-comments': makeEl('button'),
    'toggle-comments': makeEl('button'),
    'comment-count': makeEl('span'),
  };
  fields['toggle-comments'].setAttribute('aria-expanded', 'false');

  const comments = createQaComments({
    fields,
    config: { fingerprint: FP_A, siteRound: 1, language: 'cn', commentApi: '/api/qa-comments', commentPageId: 'onepage-race-r1' },
    focus: () => {},
  });
  t.after(() => comments.destroy());

  // 1. User clicks Resolve while GET #1 is still in flight -> POST succeeds, clears pendingIds
  const resolveBtn = fields.notes.children[0].children[1];
  resolveBtn.dispatch('click');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(comments.getRows()[0].resolved, true);
  assert.equal(comments.getPinNumbers().size, 0);

  // 2. Now release the stale GET #1 (resolved: false, updatedAt: 100) -> MUST NOT roll back!
  resolveStaleGet();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(comments.getRows()[0].resolved, true, '旧 GET 返回不得回滚已解决状态');
  assert.equal(comments.getPinNumbers().size, 0, '旧 GET 返回后图钉不得复现');

  // 3. Newer remote update (updatedAt: 300, resolved: false) -> MUST apply cleanly!
  await comments.syncNow();
  assert.equal(comments.getRows()[0].resolved, false, '更新的远端版本仍应正常合并');
  assert.equal(comments.getPinNumbers().get('race_comment_01'), 1);
});

test('SC3/D单语导出契约：onepage-d-comments/v1 单语无 languages 时不写入 lang，unlocated 严格 { text, location: null }', async (t) => {
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevLocalStorage = globalThis.localStorage;
  const prevSessionStorage = globalThis.sessionStorage;
  const prevURL = globalThis.URL;

  const storageMap = new Map();
  let lastBlob = null;
  globalThis.localStorage = {
    getItem: (k) => storageMap.get(k) ?? null,
    setItem: (k, v) => storageMap.set(k, String(v)),
    removeItem: (k) => storageMap.delete(k),
  };
  globalThis.sessionStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  globalThis.window = { addEventListener() {} };
  globalThis.document = { hidden: false, createElement: (tag) => makeEl(tag), getElementById: () => null };
  globalThis.URL = Object.assign(class extends prevURL {}, {
    createObjectURL: (blob) => { lastBlob = blob; return 'blob:d-export'; },
    revokeObjectURL: () => {},
  });
  t.after(() => {
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    globalThis.localStorage = prevLocalStorage;
    globalThis.sessionStorage = prevSessionStorage;
    globalThis.URL = prevURL;
  });

  const fields = {
    product: { src: 'http://127.0.0.1/product/real/cn.html', contentDocument: { querySelectorAll: () => [], getElementById: () => null } },
    comment: makeEl('textarea'),
    comments: makeEl('form'),
    location: makeEl('output'),
    clear: makeEl('button'),
    notes: makeEl('ol'),
    export: makeEl('button'),
    'comment-panel': makeEl('aside'),
    'close-comments': makeEl('button'),
    'toggle-comments': makeEl('button'),
    'comment-count': makeEl('span'),
  };
  fields['toggle-comments'].setAttribute('aria-expanded', 'false');

  const comments = createQaComments({
    fields,
    config: { fingerprint: FP_A, language: 'cn', base: 'd-base' },
    focus: () => {},
  });
  t.after(() => comments.destroy());

  fields.comment.value = '未定位意见';
  fields.comments.dispatch('submit');
  assert.equal('lang' in comments.getRows()[0], false, 'D 单语行不得附加 lang');

  fields.export.dispatch('click');
  const exported = JSON.parse(await lastBlob.text());
  assert.equal(exported.schema, 'onepage-d-comments/v1');
  assert.deepEqual(exported.unlocated, [{ text: '未定位意见', location: null }]);
});

test('SC1/D旧草稿迁移：重复无 ID 行稳定去重、epoch 0 不覆盖已解决、连续 reload、写失败保护草稿不丢旧记录', async (t) => {
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevLocalStorage = globalThis.localStorage;
  const prevSessionStorage = globalThis.sessionStorage;

  const storageMap = new Map();
  let failQueueWrite = false;
  globalThis.localStorage = {
    getItem: (k) => storageMap.get(k) ?? null,
    setItem: (k, v) => {
      if (failQueueWrite && k.startsWith('onepage-qa-queue:')) throw new Error('quota exceeded');
      storageMap.set(k, String(v));
    },
    removeItem: (k) => storageMap.delete(k),
  };
  globalThis.sessionStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  globalThis.window = { addEventListener() {} };
  globalThis.document = { hidden: false, createElement: (tag) => makeEl(tag), getElementById: () => null };
  t.after(() => {
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    globalThis.localStorage = prevLocalStorage;
    globalThis.sessionStorage = prevSessionStorage;
  });

  const makeFields = () => {
    const fields = {
      product: { src: 'http://127.0.0.1/product/real/cn.html', contentDocument: { querySelectorAll: () => [], getElementById: () => null } },
      comment: makeEl('textarea'),
      comments: makeEl('form'),
      location: makeEl('output'),
      clear: makeEl('button'),
      notes: makeEl('ol'),
      export: makeEl('button'),
      'comment-panel': makeEl('aside'),
      'close-comments': makeEl('button'),
      'toggle-comments': makeEl('button'),
      'comment-count': makeEl('span'),
    };
    fields['toggle-comments'].setAttribute('aria-expanded', 'false');
    return fields;
  };

  const draftKey = 'onepage-qa-draft:' + FP_A;
  const queueKey = 'onepage-qa-queue:' + FP_A;

  // 1. Storage write failure: typing new draft MUST NOT erase sole legacy rows copy
  failQueueWrite = true;
  storageMap.set(draftKey, JSON.stringify({
    rows: [{ text: '重复旧意见', location: null }, { text: '重复旧意见', location: null }],
    text: '旧草稿',
  }));
  const fFail = makeFields();
  const cFail = createQaComments({ fields: fFail, config: { fingerprint: FP_A, language: 'cn' }, focus: () => {} });
  assert.equal(cFail.getRows().length, 2, '合法重复旧行必须保留两条');
  assert.notEqual(cFail.getRows()[0].commentId, cFail.getRows()[1].commentId, '重复旧行 ID 必须可区分');
  assert.equal(cFail.getRows()[0].updatedAt, 0, '缺时间戳旧行必须固定为 epoch 0');
  fFail.comment.value = '失败期新草稿';
  fFail.comment.dispatch('input');
  assert.equal(JSON.parse(storageMap.get(draftKey)).rows.length, 2, '队列写失败时输入草稿不得抹掉唯一旧 rows');
  cFail.destroy();

  // 2. Storage recovers: next input migrates once and normalizes draftKey to text-only
  failQueueWrite = false;
  const fRec = makeFields();
  const cRec = createQaComments({ fields: fRec, config: { fingerprint: FP_A, language: 'cn' }, focus: () => {} });
  const ids1 = cRec.getRows().map((r) => r.commentId);
  assert.equal(ids1.length, 2);
  assert.equal('rows' in JSON.parse(storageMap.get(draftKey)), false, '迁移成功后 draftKey 应规范为只留 text');
  assert.equal(JSON.parse(storageMap.get(draftKey)).text, '失败期新草稿');
  cRec.destroy();

  // 3. Continuous reload & typing new draft -> no duplication, IDs stable
  const fReload = makeFields();
  const cReload = createQaComments({ fields: fReload, config: { fingerprint: FP_A, language: 'cn' }, focus: () => {} });
  assert.deepEqual(cReload.getRows().map((r) => r.commentId), ids1, '连续 reload 后旧行 ID 必须稳定不重复');
  fReload.comment.value = '新草稿文本';
  fReload.comment.dispatch('input');
  cReload.destroy();

  const fReload2 = makeFields();
  const cReload2 = createQaComments({ fields: fReload2, config: { fingerprint: FP_A, language: 'cn' }, focus: () => {} });
  assert.equal(cReload2.getRows().length, 2);
  assert.equal(fReload2.comment.value, '新草稿文本');
  cReload2.destroy();

  // 4. Existing queue resolved:true (updatedAt: 500) MUST NOT be overwritten by legacy unresolved row (epoch 0)
  const existingId = ids1[0];
  storageMap.set(queueKey, JSON.stringify({
    rows: [{ commentId: existingId, text: '重复旧意见', location: null, resolved: true, createdAt: 100, updatedAt: 500 }],
    pendingIds: [],
  }));
  storageMap.set(draftKey, JSON.stringify({
    rows: [{ commentId: existingId, text: '重复旧意见', location: null, resolved: false }],
    text: '',
  }));
  const fMerge = makeFields();
  const cMerge = createQaComments({ fields: fMerge, config: { fingerprint: FP_A, language: 'cn' }, focus: () => {} });
  assert.equal(cMerge.getRows()[0].resolved, true, '已有队列已解决状态不得被旧未解决行覆盖');
  assert.equal(cMerge.getRows()[0].updatedAt, 500);
  cMerge.destroy();

  // 5. Pending queue row (resolved:true, createdAt:100, updatedAt:500, in pendingIds) MUST NOT be overwritten
  //    by legacy unresolved row with same ID and no timestamp; missing legacy ID MUST still be imported and draft kept.
  const missingLegacyId = 'legacy_missing_01';
  storageMap.set(queueKey, JSON.stringify({
    rows: [{ commentId: existingId, text: '队列已解决待同步', location: null, resolved: true, createdAt: 100, updatedAt: 500 }],
    pendingIds: [existingId],
  }));
  storageMap.set(draftKey, JSON.stringify({
    rows: [
      { commentId: existingId, text: '旧未解决快照', location: null, resolved: false },
      { commentId: missingLegacyId, text: '仅存在于旧草稿的新增行', location: null, resolved: false },
    ],
    text: '待保留草稿',
  }));
  const fPending = makeFields();
  const cPending = createQaComments({ fields: fPending, config: { fingerprint: FP_A, language: 'cn' }, focus: () => {} });
  const persisted1 = JSON.parse(storageMap.get(queueKey));
  const row1 = cPending.getRows().find((r) => r.commentId === existingId);
  assert.equal(cPending.getRows().length, 2, '应保留队列行并补入缺失旧行且无重复');
  assert.equal(row1.resolved, true, '待同步已解决行不得被旧未解决快照覆盖');
  assert.equal(row1.createdAt, 100);
  assert.equal(row1.updatedAt, 500);
  assert.equal(row1.text, '队列已解决待同步');
  assert.deepEqual(persisted1.pendingIds, [existingId], 'pendingIds 标记必须完整保留');
  assert.equal(cPending.getRows().some((r) => r.commentId === missingLegacyId), true, '缺失旧 ID 仍应导入');
  assert.equal(fPending.comment.value, '待保留草稿', '未发草稿不得丢失');
  assert.equal('rows' in JSON.parse(storageMap.get(draftKey)), false, '迁移落盘后 draftKey 应规范为仅含 text');
  cPending.destroy();

  // Reload again and verify identical state, no duplicates, pending flag still preserved
  const fPendingReload = makeFields();
  const cPendingReload = createQaComments({ fields: fPendingReload, config: { fingerprint: FP_A, language: 'cn' }, focus: () => {} });
  const persisted2 = JSON.parse(storageMap.get(queueKey));
  const row2 = cPendingReload.getRows().find((r) => r.commentId === existingId);
  assert.equal(cPendingReload.getRows().length, 2);
  assert.equal(row2.resolved, true);
  assert.equal(row2.createdAt, 100);
  assert.equal(row2.updatedAt, 500);
  assert.deepEqual(persisted2.pendingIds, [existingId]);
  assert.equal(fPendingReload.comment.value, '待保留草稿');
  cPendingReload.destroy();
});

test('SC1：在途旧 GET 返回 401/403/503/坏 JSON/异常体/网络异常均不得污染状态或锁死 authPaused；当前 401 仍正常暂停', async (t) => {
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevLocalStorage = globalThis.localStorage;
  const prevSessionStorage = globalThis.sessionStorage;
  const prevFetch = globalThis.fetch;

  t.after(() => {
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    globalThis.localStorage = prevLocalStorage;
    globalThis.sessionStorage = prevSessionStorage;
    globalThis.fetch = prevFetch;
  });

  const cases = [
    { label: '401', respond: () => new Response('unauthorized', { status: 401 }) },
    { label: '403', respond: () => new Response('forbidden', { status: 403 }) },
    { label: '503', respond: () => new Response('unavailable', { status: 503 }) },
    { label: 'bad-json', respond: () => new Response('{not-json', { status: 200, headers: { 'Content-Type': 'application/json' } }) },
    { label: 'non-durable', respond: () => Response.json({ durable: false, comments: [] }) },
    { label: 'network-error', respond: () => { throw new Error('offline'); } },
  ];

  for (const tc of cases) {
    const storageMap = new Map();
    storageMap.set('onepage-qa-queue:onepage-stale-' + tc.label, JSON.stringify({
      rows: [{
        commentId: 'stale_err_01',
        version: 1,
        lang: 'cn',
        end: 'pc',
        screen: 'sec-1',
        location: null,
        text: '旧 GET 异常隔离 ' + tc.label,
        resolved: false,
        replies: [],
        createdAt: 100,
        updatedAt: 100,
      }],
      pendingIds: [],
    }));
    let releaseGet;
    const gate = new Promise((resolve) => { releaseGet = resolve; });
    let getIdx = 0;

    globalThis.localStorage = {
      getItem: (k) => storageMap.get(k) ?? null,
      setItem: (k, v) => storageMap.set(k, String(v)),
      removeItem: (k) => storageMap.delete(k),
    };
    globalThis.sessionStorage = { getItem: () => null, setItem() {}, removeItem() {} };
    globalThis.window = { addEventListener() {} };
    globalThis.document = { hidden: false, createElement: (tag) => makeEl(tag), getElementById: () => null };
    globalThis.fetch = async (url, init = {}) => {
      if ((init.method || 'GET') === 'GET') {
        getIdx += 1;
        if (getIdx === 1) {
          await gate;
          return tc.respond();
        }
        return Response.json({
          durable: true,
          pollIntervalMs: 60000,
          comments: [{ ...makeWire({ id: 'stale_err_01', body: '旧 GET 异常隔离 ' + tc.label, resolved: true }), createdAt: 100, updatedAt: 250 }],
        });
      }
      const body = JSON.parse(init.body);
      return Response.json({ durable: true, comment: { ...body, createdAt: 100, updatedAt: 200 } });
    };

    const panel = makeEl('aside');
    const syncBar = makeEl('div');
    panel.querySelector = (sel) => (sel === '.qc-sync-bar' ? syncBar : null);
    const fields = {
      product: { src: 'https://preview.invalid/product/real/cn.html', contentDocument: { querySelectorAll: () => [], getElementById: () => null } },
      comment: makeEl('textarea'),
      comments: makeEl('form'),
      location: makeEl('output'),
      clear: makeEl('button'),
      notes: makeEl('ol'),
      export: makeEl('button'),
      'comment-panel': panel,
      'close-comments': makeEl('button'),
      'toggle-comments': makeEl('button'),
      'comment-count': makeEl('span'),
    };
    fields['toggle-comments'].setAttribute('aria-expanded', 'false');

    const comments = createQaComments({
      fields,
      config: { fingerprint: FP_A, siteRound: 1, language: 'cn', commentApi: '/api/qa-comments', commentPageId: 'onepage-stale-' + tc.label },
      focus: () => {},
    });
    // Resolve while GET #1 is in flight -> POST succeeds
    fields.notes.children[0].children[1].dispatch('click');
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(comments.getRows()[0].resolved, true, tc.label + ' POST 应已解决');
    assert.equal(syncBar.dataset.tone, 'ok', tc.label + ' POST 后状态应为 ok');

    // Release stale GET failure -> MUST NOT lock authPaused or overwrite ok status!
    releaseGet();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(comments.getRows()[0].resolved, true, tc.label + ' 旧 GET 不得回滚解决状态');
    assert.equal(syncBar.dataset.tone, 'ok', tc.label + ' 旧 GET 不得覆盖 ok 状态条');

    // Subsequent poll MUST still work (not locked by authPaused!)
    await comments.syncNow();
    assert.equal(getIdx >= 2, true, tc.label + ' 后续轮询必须正常发起');
    assert.equal(syncBar.dataset.tone, 'ok', tc.label + ' 后续轮询成功状态应保持 ok');
    comments.destroy();
  }

  // Current (non-stale) 401 MUST still pause auth and display warning status.
  globalThis.fetch = async () => new Response('unauthorized', { status: 401 });
  const panel = makeEl('aside');
  const syncBar = makeEl('div');
  panel.querySelector = (sel) => (sel === '.qc-sync-bar' ? syncBar : null);
  const cAuth = createQaComments({
    fields: {
      product: { src: 'https://preview.invalid/product/real/cn.html', contentDocument: { querySelectorAll: () => [], getElementById: () => null } },
      comment: makeEl('textarea'),
      comments: makeEl('form'),
      location: makeEl('output'),
      clear: makeEl('button'),
      notes: makeEl('ol'),
      export: makeEl('button'),
      'comment-panel': panel,
      'close-comments': makeEl('button'),
      'toggle-comments': makeEl('button'),
      'comment-count': makeEl('span'),
    },
    config: { fingerprint: FP_A, siteRound: 1, language: 'cn', commentApi: '/api/qa-comments', commentPageId: 'onepage-real-401' },
    focus: () => {},
  });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(syncBar.dataset.tone, 'warn', '当前有效 401 必须进入 warn/暂停重试状态');
  cAuth.destroy();
});

test('SC1：按 commentId 串行化 POST 队列，阻塞第一笔解决后快速重开，最终 KV/GET/UI 以重开为准且不并发覆盖', async (t) => {
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevLocalStorage = globalThis.localStorage;
  const prevSessionStorage = globalThis.sessionStorage;
  const prevFetch = globalThis.fetch;

  const storageMap = new Map();
  storageMap.set('onepage-qa-queue:onepage-serial-r1', JSON.stringify({
    rows: [{
      commentId: 'serial_000001',
      version: 1,
      lang: 'cn',
      end: 'pc',
      screen: 'sec-1',
      location: null,
      text: '串行写验证',
      resolved: false,
      replies: [],
      createdAt: 100,
      updatedAt: 100,
    }],
    pendingIds: [],
  }));

  const kvState = new Map([['serial_000001', { ...makeWire({ id: 'serial_000001', body: '串行写验证', resolved: false }), createdAt: 100, updatedAt: 100 }]]);
  let inFlightPosts = 0;
  let maxConcurrentPosts = 0;
  let postCall = 0;
  let releaseFirstPost;
  const firstPostGate = new Promise((resolve) => { releaseFirstPost = resolve; });

  globalThis.localStorage = {
    getItem: (k) => storageMap.get(k) ?? null,
    setItem: (k, v) => storageMap.set(k, String(v)),
    removeItem: (k) => storageMap.delete(k),
  };
  globalThis.sessionStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  globalThis.window = { addEventListener() {} };
  globalThis.document = { hidden: false, createElement: (tag) => makeEl(tag), getElementById: () => null };
  globalThis.fetch = async (url, init = {}) => {
    const method = init.method || 'GET';
    if (method === 'GET') {
      return Response.json({ durable: true, pollIntervalMs: 60000, comments: [...kvState.values()] });
    }
    inFlightPosts += 1;
    maxConcurrentPosts = Math.max(maxConcurrentPosts, inFlightPosts);
    const n = ++postCall;
    try {
      const payload = JSON.parse(init.body);
      if (n === 1) {
        // Block first write (resolve=true) BEFORE persisting to KV.
        await firstPostGate;
      }
      const saved = { ...payload, createdAt: 100, updatedAt: 100 + n * 100 };
      kvState.set(payload.id, saved);
      return Response.json({ durable: true, comment: saved });
    } finally {
      inFlightPosts -= 1;
    }
  };

  t.after(() => {
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    globalThis.localStorage = prevLocalStorage;
    globalThis.sessionStorage = prevSessionStorage;
    globalThis.fetch = prevFetch;
  });

  const fields = {
    product: { src: 'https://preview.invalid/product/real/cn.html', contentDocument: { querySelectorAll: () => [], getElementById: () => null } },
    comment: makeEl('textarea'),
    comments: makeEl('form'),
    location: makeEl('output'),
    clear: makeEl('button'),
    notes: makeEl('ol'),
    export: makeEl('button'),
    'comment-panel': makeEl('aside'),
    'close-comments': makeEl('button'),
    'toggle-comments': makeEl('button'),
    'comment-count': makeEl('span'),
  };
  fields['toggle-comments'].setAttribute('aria-expanded', 'false');

  const comments = createQaComments({
    fields,
    config: { fingerprint: FP_A, siteRound: 1, language: 'cn', commentApi: '/api/qa-comments', commentPageId: 'onepage-serial-r1' },
    focus: () => {},
  });
  t.after(() => comments.destroy());

  await new Promise((r) => setTimeout(r, 10));
  // Click Resolve (blocks POST #1 before KV write), then immediately click Reopen!
  fields.notes.children[0].children[1].dispatch('click');
  await new Promise((r) => setTimeout(r, 10));
  fields.notes.children[0].children[1].dispatch('click');

  // Even while blocked, concurrent POSTs for the same commentId MUST stay 1!
  assert.equal(maxConcurrentPosts, 1, '同一 commentId 不得并发发出两笔 POST');
  assert.equal(comments.getRows()[0].resolved, false, '本地 UI 应保持最新重开状态');

  // Release first POST gate -> serialized queue must follow up with POST #2 (resolved=false)
  releaseFirstPost();
  await new Promise((r) => setTimeout(r, 40));

  assert.equal(postCall, 2, '队列必须在第一笔完成后补发最新状态');
  assert.equal(maxConcurrentPosts, 1, '全程不得出现同一 commentId 并发 POST');
  assert.equal(kvState.get('serial_000001').resolved, false, '最终 KV 必须以最后一次重开操作为准');
  await comments.syncNow();
  assert.equal(comments.getRows()[0].resolved, false, '随后 GET 与 UI 必须保持重开状态');
  assert.equal(comments.getPinNumbers().get('serial_000001'), 1, '重开后编号图钉应为 1');
});

test('SC4：inspectRound 严格校验证书产包 API 配置并拒绝 worker-template/config/qa-comments 1 字节篡改', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'xdsite-295-tamper-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const roundDir = join(root, 'xdsite-deploy.r1');
  mkdirSync(join(roundDir, 'assets/product'), { recursive: true });
  mkdirSync(join(roundDir, 'assets/qa-preview'), { recursive: true });
  const htmlBytes = Buffer.from('<!doctype html><html><body>fixture</body></html>');
  writeFileSync(join(roundDir, 'assets/product/cn.html'), htmlBytes);
  const htmlMeta = { bytes: htmlBytes.length, sha256: byteDigest(htmlBytes) };
  const binding = { project: 'fixture:1:2', languages: ['cn'], files: { 'page/cn.html': htmlMeta } };
  const fingerprint = sha256Hex(binding);

  const shell = previewShellFiles({
    entry: 'cn.html',
    language: 'cn',
    fingerprint,
    siteRound: 1,
    nodes: [],
    cases: [],
    states: [],
  }, []);
  const files = { 'assets/product/cn.html': htmlMeta };
  for (const [name, buf] of shell) {
    writeFileSync(join(roundDir, 'assets/qa-preview', name), buf);
    files['assets/qa-preview/' + name] = { bytes: buf.length, sha256: byteDigest(buf) };
  }
  const workerBuf = renderWorkerTemplate(shell.keys());
  writeFileSync(join(roundDir, 'worker-template.js'), workerBuf);
  files['worker-template.js'] = { bytes: workerBuf.length, sha256: byteDigest(workerBuf) };

  const manifest = {
    schema: 'onepage-xdsite-preview/v1',
    round: 1,
    binding,
    fingerprint,
    files,
  };
  writeFileSync(join(roundDir, 'xdsite-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

  const inspected = inspectRound(roundDir);
  assert.equal(inspected.manifest.fingerprint, fingerprint);
  const cfg = JSON.parse(readFileSync(join(roundDir, 'assets/qa-preview/config.json'), 'utf8'));
  assert.equal(cfg.commentApi, '/api/qa-comments');
  assert.equal(cfg.commentPageId, 'onepage-' + fingerprint.slice(0, 24) + '-r1');
  const workerText = readFileSync(join(roundDir, 'worker-template.js'), 'utf8');
  assert.ok(workerText.includes('/api/qa-comments'));
  assert.ok(!workerText.includes('/*QA_FILES*/'));

  for (const rel of ['worker-template.js', 'assets/qa-preview/config.json', 'assets/qa-preview/qa-comments.mjs']) {
    const clone = join(root, 'tamper-sha-' + rel.replace(/[^\w]/g, '_'), 'xdsite-deploy.r1');
    cpSync(roundDir, clone, { recursive: true });
    const target = join(clone, rel);
    const tampered = Buffer.concat([readFileSync(target), Buffer.from(' ')]);
    writeFileSync(target, tampered);
    assert.throws(() => inspectRound(clone), /不一致|不符|漂移|指纹/, '1 字节篡改 ' + rel + ' 必须被 inspectRound 拒绝');
    if (rel !== 'assets/qa-preview/config.json') {
      // Static shell and worker-template.js must also be rejected even if manifest SHA is forged.
      const cloneManifest = structuredClone(manifest);
      cloneManifest.files[rel] = { bytes: tampered.length, sha256: byteDigest(tampered) };
      writeFileSync(join(clone, 'xdsite-manifest.json'), JSON.stringify(cloneManifest, null, 2) + '\n');
      assert.throws(() => inspectRound(clone), /不一致|不符|漂移/, '自洽伪造 manifest 后篡改 ' + rel + ' 仍必须被拒绝');
    } else {
      // config.json fingerprint/siteRound mismatch must be rejected even with forged manifest SHA.
      const badCfg = Buffer.from(JSON.stringify({ ...cfg, commentApi: 'https://evil.invalid', siteRound: 99 }, null, 2) + '\n');
      writeFileSync(target, badCfg);
      const cloneManifest = structuredClone(manifest);
      cloneManifest.files[rel] = { bytes: badCfg.length, sha256: byteDigest(badCfg) };
      writeFileSync(join(clone, 'xdsite-manifest.json'), JSON.stringify(cloneManifest, null, 2) + '\n');
      assert.throws(() => inspectRound(clone), /不一致|不符|漂移/, '篡改 config.json 绑定字段即使伪造 manifest 仍必须被拒绝');
    }
  }
});

test('SC1/SC2/SC3 Chromium：悬停蓝框、扩大父级、页面/弹窗图钉、切端/切语言/恢复弹窗滚动高亮、解决不占号、共享同步与仅草稿提示', { skip: skipWithoutPlaywright(), timeout: browserCaseMs }, async (t) => {
  const mod = await loadRenderedWorkerModule(t);
  const kv = makeMemoryKv();
  const worker = mod.createWorker({
    getSdk: async () => ({
      getCurrentUser: () => ({ id: 'u1', name: '测试同事' }),
      createRuntime: () => ({ kv }),
    }),
  });
  const config = {
    entry: 'cn.html',
    language: 'cn',
    languages: ['cn', 'en'],
    guide: {
      cn: { missingTranslations: [], missingImages: [], adjustments: [], translationWarnings: [] },
      en: { missingTranslations: [], missingImages: [], adjustments: [], translationWarnings: [] },
    },
    fingerprint: FP_A,
    siteRound: 1,
    commentApi: '/api/qa-comments',
    commentPageId: 'onepage-e2e-295-r1',
    nodes: [
      { end: 'pc', role: 'sec', domId: 'sec-1-pc', nodeId: '1:1', module: '1:1' },
      { end: 'pc', role: 'group', domId: 'card-wrap', nodeId: '1:2', module: '1:1' },
      { end: 'pc', role: 'btn', domId: 'card-btn', nodeId: '1:3', module: '1:1' },
      { end: 'pc', role: 'text', domId: 'modal-inner', nodeId: '1:4', module: '1:1' },
      { end: 'pc', role: 'sec', domId: 'sec-2-pc', nodeId: '2:1', module: '2:1' },
      { end: 'pc', role: 'text', domId: 'note-2', nodeId: '2:2', module: '2:1' },
      { end: 'mobile', role: 'sec', domId: 'sec-1-m', nodeId: '3:1', module: '3:1' },
      { end: 'mobile', role: 'btn', domId: 'm-btn', nodeId: '3:2', module: '3:1' },
    ],
    cases: [
      { screen: 'sec-1-pc', caseId: 'c1', evidenceType: 'static', selectedTabs: [] },
      { screen: 'sec-2-pc', caseId: 'c2', evidenceType: 'static', selectedTabs: [] },
      { screen: 'sec-1-m', caseId: 'c3', evidenceType: 'static', selectedTabs: [] },
    ],
    states: [{ id: 'real', label: '真实配置' }],
  };
  const makeProductHtml = (lang) => `<!doctype html><html lang="${lang === 'en' ? 'en' : 'zh-CN'}"><head><meta charset="utf-8"><style>
    html,body{margin:0;height:100%;font-family:sans-serif}
    [data-device="mobile"]{display:none}
    @media (max-width:1024px){[data-device="pc"]{display:none}[data-device="mobile"]{display:block}}
    [data-screen]{display:none;width:100vw;min-height:100vh;position:relative;padding:40px;box-sizing:border-box}
    [data-screen].is-current{display:block}
    #card-wrap{width:300px;height:180px;background:#223;padding:24px;box-sizing:border-box}
    #card-btn,#m-btn{display:inline-block;padding:12px 24px;background:#36f;color:#fff}
    #note-2{display:inline-block;padding:12px 24px;background:#396;color:#fff}
    [data-overlay]{position:fixed;inset:80px;background:rgba(0,0,0,.85);color:#fff;padding:24px;z-index:20}
    #modal-inner{display:inline-block;padding:14px 24px;background:#e11d48;color:#fff}
    [hidden]{display:none!important}
  </style></head><body>
    <div data-device="pc">
      <section id="sec-1-pc" class="is-current" data-screen="1">
        <div id="card-wrap"><button id="card-btn" type="button">${lang === 'en' ? 'Action' : '操作按钮'}</button></div>
        <button id="open-modal" type="button" data-action="open-modal">打开弹窗</button>
        <div id="modal-info" data-overlay hidden><div id="modal-inner">${lang === 'en' ? 'Modal body' : '弹窗内容'}</div></div>
      </section>
      <section id="sec-2-pc" data-screen="2"><div id="note-2">${lang === 'en' ? 'Screen 2' : '第二屏说明'}</div></section>
    </div>
    <div data-device="mobile">
      <section id="sec-1-m" class="is-current" data-screen="1"><button id="m-btn" type="button">${lang === 'en' ? 'Mobile' : '移动端按钮'}</button></section>
    </div>
    <script>
      window.OnePageConfig = { actions: { 'open-modal': { type: 'open-modal', targets: ['modal-info'] } } };
      document.getElementById('open-modal').addEventListener('click', () => { document.getElementById('modal-info').hidden = false; });
      const activeScreens = () => {
        const dev = innerWidth <= 1024 ? 'mobile' : 'pc';
        return [...document.querySelectorAll('[data-device="' + dev + '"] [data-screen]')];
      };
      const show = (next) => {
        const screens = activeScreens();
        const idx = Math.max(0, Math.min(screens.length - 1, next));
        screens.forEach((s, i) => s.classList.toggle('is-current', i === idx));
      };
      document.addEventListener('keydown', (e) => {
        const screens = activeScreens();
        const cur = screens.findIndex((s) => s.classList.contains('is-current'));
        if (e.key === 'PageDown') show((cur < 0 ? 0 : cur) + 1);
        if (e.key === 'PageUp') show((cur < 0 ? 0 : cur) - 1);
        if (e.key === 'Escape') document.getElementById('modal-info').hidden = true;
      });
    </script>
  </body></html>`;

  const files = new Map([...previewShellFiles(config, [])].map(([name, data]) => ['/qa-preview/' + name, data]));
  files.set('/product/cn.html', Buffer.from(makeProductHtml('cn')));
  files.set('/product/en.html', Buffer.from(makeProductHtml('en')));
  const types = { html: 'text/html', css: 'text/css', mjs: 'text/javascript', js: 'text/javascript', json: 'application/json' };
  const ASSETS = {
    fetch(request) {
      const path = new URL(request.url).pathname;
      if (!files.has(path)) return new Response(null, { status: 404 });
      return new Response(files.get(path), { headers: { 'Content-Type': types[path.split('.').at(-1)] || 'application/octet-stream' } });
    },
  };
  const server = createServer(async (request, response) => {
    try {
      const url = 'http://127.0.0.1:' + server.address().port + request.url;
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const init = {
        method: request.method,
        headers: request.headers,
        ...(['GET', 'HEAD'].includes(request.method) ? {} : { body: Buffer.concat(chunks) }),
      };
      const result = await worker.fetch(new Request(url, init), { ASSETS });
      response.writeHead(result.status, Object.fromEntries(result.headers)).end(Buffer.from(await result.arrayBuffer()));
    } catch {
      response.writeHead(500).end();
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  let browser;
  try {
    ({ browser } = await launchChromium());
    const context = await browser.newContext({ viewport: { width: 1450, height: 900 } });
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(String(err)));
    await page.goto(origin + '/qa-preview/?v=' + FP_A.slice(0, 12));
    await page.locator('#product[data-locale-state=ready]').waitFor({ timeout: 20000 });

    // 1. Hover blue box & expand to parent (#card-btn -> #card-wrap), then move mouse back over canvas!
    await page.locator('#locate').click();
    const btnBox = await page.frameLocator('#product').locator('#card-btn').boundingBox();
    // The second hit test for a passive button must also skip the decoration.
    await page.frameLocator('#product').locator('#card-btn').evaluate(btn => {
      btn.disabled = true;
      btn.style.pointerEvents = 'none';
      btn.parentElement.style.position = 'relative';
      const glass = document.createElement('div');
      glass.style.cssText = 'position:absolute;inset:0';
      btn.after(glass);
    });
    await page.mouse.move(btnBox.x + btnBox.width / 2, btnBox.y + btnBox.height / 2);
    await page.locator('.qa-hover-box').waitFor({ timeout: 5000 });
    assert.equal(await page.locator('.qa-hover-tag').textContent(), 'card-btn');
    await page.locator('.qa-expand-parent').click();
    assert.equal(await page.locator('.qa-hover-tag').textContent(), 'card-wrap');
    // Move pointer back over #card-btn inside #card-wrap -> MUST keep card-wrap (NOT reset to card-btn)!
    await page.mouse.move(btnBox.x + btnBox.width / 2, btnBox.y + btnBox.height / 2);
    assert.equal(await page.locator('.qa-hover-tag').textContent(), 'card-wrap', '移回画布后必须保留扩大后的父级选区');

    // Submit comment #1 on expanded parent -> MUST save EXACTLY card-wrap (NOT card-btn, NOT grandparent sec-1-pc)!
    await page.mouse.click(btnBox.x + btnBox.width / 2, btnBox.y + btnBox.height / 2);
    await page.locator('#comment').fill('第一屏卡片意见');
    await page.locator('#comments button[type=submit]').click();
    await page.locator('.qc-pin').first().waitFor({ timeout: 5000 });
    assert.equal(await page.locator('.qc-pin').first().textContent(), '1');
    const savedList1 = await page.evaluate(async () => {
      const res = await fetch('/api/qa-comments?pageKey=onepage-e2e-295-r1');
      return (await res.json()).comments;
    });
    assert.equal(savedList1[0].meta.location.target.domId, 'card-wrap', '提交保存的锚点 domId 必须精确为 card-wrap');

    // Submit clears draft -> beforeunload NOT prevented
    assert.equal(await page.evaluate(() => {
      const ev = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(ev);
      return ev.defaultPrevented;
    }), false, '提交后无草稿不得触发 beforeunload');

    // 2. Open modal, verify background page pin hides (no occlusion), pick #modal-inner, verify top-layer modal pin renders and hides on Escape
    await page.frameLocator('#product').locator('#open-modal').click();
    await page.frameLocator('#product').locator('#modal-info:not([hidden])').waitFor({ timeout: 5000 });
    await page.waitForFunction(() => document.querySelectorAll('.qc-pin:not(.is-modal-pin)').length === 0, null, { timeout: 5000 });
    await page.locator('#locate').click();
    const modalBox = await page.frameLocator('#product').locator('#modal-inner').boundingBox();
    await page.mouse.move(modalBox.x + modalBox.width / 2, modalBox.y + modalBox.height / 2);
    await page.locator('.qa-hover-box.is-modal-box').waitFor({ timeout: 5000 });
    await page.mouse.click(modalBox.x + modalBox.width / 2, modalBox.y + modalBox.height / 2);
    await page.locator('#comment').fill('弹窗文案意见');
    await page.locator('#comments button[type=submit]').click();
    await page.locator('.qc-pin.is-modal-pin').waitFor({ timeout: 5000 });
    assert.equal(await page.locator('.qc-pin.is-modal-pin').textContent(), '2');

    // Close modal via Escape -> modal pin must hide
    await page.keyboard.press('Escape');
    await page.frameLocator('#product').locator('#modal-info[hidden]').waitFor({ state: 'attached', timeout: 5000 });
    await page.waitForFunction(() => document.querySelectorAll('.qc-pin.is-modal-pin').length === 0, null, { timeout: 5000 });

    // 3. Switch language to en AND switch device to mobile
    await page.locator('#languages').selectOption('en');
    await page.locator('#product[data-locale-state=ready]').waitFor({ timeout: 10000 });
    await page.locator('[data-device-group="iPhone"]').click();
    await page.frameLocator('#product').locator('#sec-1-m.is-current').waitFor({ timeout: 5000 });

    // 4. Click comment #2 (cn / pc / modal-info) -> restores pc, switches back to cn, reopens modal, highlights!
    await page.locator('#toggle-comments').click();
    await page.locator('#notes li').nth(1).locator('.qc-note-jump').click();
    await page.waitForFunction(() => document.getElementById('languages')?.value === 'cn', null, { timeout: 10000 });
    await page.locator('#product[data-locale-state=ready]').waitFor({ timeout: 10000 });
    assert.equal(await page.locator('[data-device-group="PC"]').getAttribute('aria-pressed'), 'true');
    await page.frameLocator('#product').locator('#modal-info:not([hidden])').waitFor({ timeout: 5000 });
    await page.locator('.qc-jump-highlight').waitFor({ timeout: 5000 });
    await page.locator('.qc-pin.is-modal-pin').waitFor({ timeout: 5000 });

    // 5. Resolve comment #1 -> pin removed, comment #2 renumbers to 1
    await page.locator('#notes li').first().locator('.qc-note-resolve').click();
    assert.equal(await page.locator('.qc-pin.is-modal-pin').textContent(), '1', '解决第 1 条后弹窗图钉重编号为 1');
    assert.equal(await page.locator('.qc-pin:not(.is-modal-pin)').count(), 0, '已解决项不画钉');
    assert.equal(await page.locator('#notes li').first().locator('.qc-note-num').textContent(), '已解决');

    // 6. Non-empty unsent draft triggers beforeunload, and export does NOT erase it
    await page.locator('#comment').fill('保留草稿测试');
    assert.equal(await page.evaluate(() => {
      const ev = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(ev);
      return ev.defaultPrevented;
    }), true, '存在未发草稿时应触发 beforeunload');
    await page.locator('#export').click();
    assert.equal(await page.locator('#comment').inputValue(), '保留草稿测试', '导出不得抹掉未发草稿');

    // 7. Second browser tab syncs both comments via Worker KV
    const page2 = await context.newPage();
    await page2.goto(origin + '/qa-preview/?v=' + FP_A.slice(0, 12));
    await page2.locator('#product[data-locale-state=ready]').waitFor({ timeout: 20000 });
    await page2.waitForFunction(() => document.querySelectorAll('#notes li').length === 2, null, { timeout: 10000 });
    // Region comments share the existing Worker transport, including across reloads.
    const product = page2.frameLocator('#product');
    const screenBox = await product.locator('#sec-1-pc').boundingBox();
    const xy = (u, v) => [screenBox.x + screenBox.width * u, screenBox.y + screenBox.height * v];
    const drag = async (from, to) => {
      await page2.mouse.move(...from);
      await page2.mouse.down();
      await page2.mouse.move(...to, { steps: 5 });
    };
    await page2.locator('#locate').click();
    await drag(xy(.35, .3), xy(.65, .6));
    assert.equal(await page2.locator('.qa-region').count(), 1);
    await page2.keyboard.press('Escape');
    await page2.mouse.up();
    assert.equal(await page2.locator('.qa-region').count(), 0);
    assert.equal(await page2.locator('#comment-panel').getAttribute('aria-hidden'), 'true');

    const submitArea = async body => {
      await page2.locator('#comment').fill(body, { timeout: 3000 });
      const sent = page2.waitForResponse(r => r.request().method() === 'POST' && r.url().includes('/api/qa-comments'), { timeout: 5000 });
      await page2.locator('#comments [type=submit]').click();
      const { comment } = await (await sent).json();
      await page2.locator('#close-comments').click();
      return comment.meta.location;
    };
    for (const [u,v] of [[.35,.3],[.65,.6],[.65,.3],[.35,.6]]) {
      await page2.locator('#locate').click();
      await drag(xy(u,v), xy(1-u,.9-v));
      await page2.mouse.up();
      const body = 'region-' + u + '-' + v;
      const loc = await submitArea(body);
      assert.equal(loc.target.domId, 'sec-1-pc');
      for (const [k,n] of Object.entries({ x:.35, y:.3, w:.3, h:.3 })) assert.ok(Math.abs(loc.rect[k] - n) < .005, k);
    }
    await page2.reload();
    await page2.locator('#product[data-locale-state=ready]').waitFor();
    const pin = page2.locator('.qc-pin[aria-label*="region-"]').last();
    await pin.click({ timeout: 5000 });
    const mark = await page2.locator('.qc-jump-highlight').boundingBox();
    assert.ok(Math.abs(mark.width - screenBox.width * .3) < 3);
    assert.ok(Math.abs(mark.height - screenBox.height * .3) < 3);
    await page2.locator('#close-comments').click();
    // A separate browser context has no local copy and uses a different fit scale.
    const reader = await browser.newPage({ viewport: { width: 1180, height: 740 } });
    await reader.goto(page2.url());
    await reader.locator('#product[data-locale-state=ready]').waitFor({ timeout: 5000 });
    await reader.locator('#toggle-comments').click();
    await reader.locator('.qc-note-jump').filter({ hasText: 'region-' }).first().click({ timeout: 5000 });
    const fitted = await reader.frameLocator('#product').locator('#sec-1-pc').boundingBox();
    const highlight = await reader.locator('.qc-jump-highlight').boundingBox({ timeout: 5000 });
    assert.ok(Math.abs(highlight.x - fitted.x - fitted.width * .35) < 3);
    assert.ok(Math.abs(highlight.y - fitted.y - fitted.height * .3) < 3);
    assert.ok(Math.abs(highlight.width - fitted.width * .3) < 3);
    await reader.close();
    await product.locator('#open-modal').click();
    const modal = await product.locator('#modal-info').boundingBox();
    await page2.locator('#locate').click();
    await drag([modal.x + 10,modal.y + 10], [modal.x + 90,modal.y + 80]);
    await page2.mouse.up();
    const modalLoc = await submitArea('modal region');
    assert.equal(modalLoc.overlayId, 'modal-info');
    assert.ok(Math.abs(modalLoc.rect.w * modal.width - 80) < 2);
    await page2.keyboard.press('Escape');
    await product.locator('#modal-info').waitFor({ state:'hidden', timeout:3000 });
    // 弹窗在 iframe 内先关闭，外层图钉在下一次渲染时移除。
    await page2.waitForFunction(() => !document.querySelector('.qc-pin.is-modal-pin'), null, { timeout: 3000 });

    await page2.locator('#tile').click();
    const peer = page2.frameLocator('iframe[title="对比产品"]');
    await peer.locator('#sec-1-m').waitFor({timeout:5000});
    await page2.locator('#locate').click();
    const mobile = await page2.locator('.qa-picker').boundingBox();
    await drag([mobile.x + mobile.width / 2,mobile.y + 120], [mobile.x - 8,mobile.y + 200]);
    await page2.mouse.up();
    const mobileLoc = await submitArea('mobile region');
    assert.equal(mobileLoc.target.domId, 'sec-1-m');
    assert.equal(mobileLoc.rect.x, 0);
    assert.ok(Math.abs(mobileLoc.rect.w - .5) < .01);

    assert.equal(pageErrors.length, 0, '浏览器无未捕获 JS 异常：' + pageErrors.join(' | '));
  } finally {
    try { await browser?.close(); } finally { await new Promise((resolve) => server.close(resolve)); }
  }
});

test('预览入口：生成的 HTML 在脚本启动前就包含对应的评论指引', () => {
  const local = shellFiles().get('index.html').toString();
  const site = shellFiles({ remote: true }).get('index.html').toString();
  assert.match(local, /单语[^。]*d:preview/);
  assert.match(local, /多语[^。]*f:preview/);
  assert.match(local, /本机 HTTP 地址/);
  assert.match(site, /内部预览链接/);
  for (const html of [local, site]) {
    assert.match(html, /file:\/\/[^。]*无法评论/);
  }
});

async function assertCommentsUnavailable(page) {
  for (const id of ['locate', 'toggle-comments']) {
    const button = page.locator('#' + id);
    assert.equal(await button.count(), 1);
    assert.ok(await button.isHidden() || await button.isDisabled(), id + ' 未初始化时不可点击');
  }
}

test('预览入口 Chromium：文件直开时评论不可用，320px 下完整显示启动指引', { skip: skipWithoutPlaywright(), timeout: browserCaseMs }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'qa-file-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { browser } = await launchChromium();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 640 } });
  // 直接打开仓库里的模板时不会经过 shellFiles() 替换。
  await page.goto(new URL('../qa-shell/index.html', import.meta.url).href);
  await assertCommentsUnavailable(page);
  assert.match(await page.locator('#status').innerText(), /d:preview.*f:preview/s);
  for (const remote of [false, true]) {
    const folder = join(dir, remote ? 'site' : 'local');
    mkdirSync(folder);
    for (const [name, bytes] of shellFiles({ remote })) writeFileSync(join(folder, name), bytes);
    await page.goto(pathToFileURL(join(folder, 'index.html')).href);
    await assertCommentsUnavailable(page);
    assert.ok(await page.locator('#review').isHidden());
    const status = page.locator('#status');
    const hint = await status.innerText();
    assert.match(hint, remote ? /内部预览链接/ : /d:preview.*f:preview/s);
    if (remote) assert.doesNotMatch(hint, /[df]:preview/);
    assert.ok(await status.evaluate(el => {
      const box = el.getBoundingClientRect();
      return box.width > 0 && box.height > 0 && box.left >= 0 && box.right <= innerWidth
        && box.top >= 0 && box.bottom <= innerHeight
        && el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight;
    }), '启动指引应在首屏完整可见');
  }
});

test('SC3/D单语壳 Chromium：真实提交有定位与未定位评论并下载解析 onepage-d-comments/v1 精确断言', { skip: skipWithoutPlaywright(), timeout: browserCaseMs }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'd-shell-export-295-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const config = {
    entry: 'cn.html',
    language: 'cn',
    base: 'd-base',
    fingerprint: FP_B,
    nodes: [
      { end: 'pc', role: 'sec', domId: 'sec-1', nodeId: '1:1', module: '1:1' },
      { end: 'pc', role: 'img', domId: 'art-box', nodeId: '1:2', module: '1:1' },
    ],
    cases: [
      { screen: 'sec-1', caseId: 'default', evidenceType: 'static', selectedTabs: [] },
    ],
    states: [{ id: 'real', label: '真实设计态' }],
  };
  const files = new Map([...shellFiles({ remote: false, entry: 'cn.html' })].map(([name, buf]) => ['/qa-preview/' + name, buf]));
  files.set('/qa-preview/config.json', Buffer.from(JSON.stringify(config, null, 2) + '\n'));
  files.set('/product/real/cn.html', Buffer.from(
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>'
    + 'html,body{margin:0;height:100%}'
    + '[data-screen]{width:100vw;height:100vh;padding:40px;box-sizing:border-box}'
    + '#art-box{width:240px;height:120px;background:#ef4444}'
    + '</style></head><body><div data-device="pc"><section id="sec-1" class="is-current" data-screen="1">'
    + '<div id="art-box">合成图块</div><div id="glass" style="position:absolute;inset:0"></div></section></div></body></html>',
  ));
  const types = { html: 'text/html', css: 'text/css', mjs: 'text/javascript', js: 'text/javascript', json: 'application/json' };
  const server = createServer((req, res) => {
    const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
    if (pathname === '/') {
      res.writeHead(302, { Location: '/qa-preview/' }).end();
      return;
    }
    const key = pathname === '/qa-preview/' ? '/qa-preview/index.html' : pathname;
    if (!files.has(key)) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'Content-Type': types[key.split('.').at(-1)] || 'application/octet-stream' }).end(files.get(key));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  let browser;
  try {
    ({ browser } = await launchChromium());
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, acceptDownloads: true });
    const errors = [];
    page.on('pageerror', (err) => errors.push(String(err)));
    // 先阻塞配置，再返回失败，确认两种情况下都没有可点击的空按钮。
    const configUrl = origin + '/qa-preview/config.json';
    let release;
    const pending = new Promise(resolve => { release = resolve; });
    await page.route(configUrl, async route => {
      await pending;
      await route.fulfill({ status: 503 });
    });
    try {
      await Promise.all([
        page.waitForRequest(configUrl),
        page.goto(origin + '/qa-preview/', { waitUntil: 'commit' }),
      ]);
      await page.locator('#status').filter({ hasText: '正在加载预览配置' }).waitFor();
      await assertCommentsUnavailable(page);
    } finally { release(); }
    await page.locator('#status').filter({ hasText: '预览配置不可用' }).waitFor();
    await assertCommentsUnavailable(page);
    await page.unroute(configUrl);
    await page.reload();
    await page.locator('#product[data-locale-state=ready]').waitFor({ timeout: 20000 });
    assert.doesNotMatch(await page.locator('#status').innerText(), /file:\/\/|预览配置不可用/);
    await page.locator('#toggle-comments').click();
    assert.equal(await page.locator('#toggle-comments').getAttribute('aria-expanded'), 'true');
    await page.locator('#close-comments').click();

    // Submit located comment on #art-box
    await page.locator('#locate').click();
    const box = await page.frameLocator('#product').locator('#art-box').boundingBox();
    const glass = page.frameLocator('#product').locator('#glass');
    // A real control or opaque layer must block the image behind it.
    await glass.evaluate(el => el.setAttribute('role', 'button'));
    await page.mouse.move(box.x + 8, box.y + 8);
    assert.equal(await page.locator('.qa-hover-tag').textContent(), 'sec-1');
    await glass.evaluate(el => { el.removeAttribute('role'); el.style.background = 'white'; });
    await page.mouse.move(box.x + 12, box.y + 12);
    assert.equal(await page.locator('.qa-hover-tag').textContent(), 'sec-1');
    await glass.evaluate(el => el.style.removeProperty('background'));
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    assert.equal(await page.locator('.qa-hover-tag').textContent(), 'art-box');
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await page.locator('#comment').fill('调低不透明度');
    await page.locator('#comments [type=submit]').click();

    // Submit unlocated comment
    await page.locator('#comment').fill('未定位意见');
    await page.locator('#comments [type=submit]').click();

    // Trigger real browser download and verify exact exported JSON shape
    const downloadPromise = page.waitForEvent('download');
    await page.locator('#export').click();
    const download = await downloadPromise;
    assert.equal(download.suggestedFilename(), 'onepage-d-comments.json');
    const saved = join(dir, 'comments.json');
    await download.saveAs(saved);
    const exported = JSON.parse(readFileSync(saved, 'utf8'));
    assert.equal(exported.schema, 'onepage-d-comments/v1');
    assert.equal(exported.fingerprint, FP_B);
    assert.equal(exported.located.length, 1);
    assert.equal(exported.located[0].location.target.domId, 'art-box');
    assert.equal(exported.located[0].location.caseId, 'default');
    assert.equal('lang' in exported.located[0], false, 'D 单语导出 located 不得额外写 lang');
    assert.deepEqual(exported.unlocated, [{ text: '未定位意见', location: null }]);
    assert.equal(errors.length, 0, '无未捕获异常：' + errors.join(' | '));
  } finally {
    try { await browser?.close(); } finally { await new Promise((resolve) => server.close(resolve)); }
  }
});
