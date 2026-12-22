import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import test from 'node:test';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { symlinkProbe } from './helpers/symlink.mjs';
import { skipWithoutPlaywright } from './helpers/env.mjs';
import { browserCaseMs } from './browser-test-budget.mjs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { buildPage } from '../src/c-page-render.mjs';
import { servePreview } from '../src/d-preview.mjs';
import { byteDigest } from '../src/handoff-check.mjs';
import { waitForFrameCondition } from '../qa-shell/qa-chrome.mjs';

function fixture(context, prefix, files, extraAccepted = {}) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const pageRoot = join(root, 'page');
  mkdirSync(pageRoot, { recursive: true });
  const manifest = {};
  for (const [rel, content] of Object.entries(files)) {
    const bytes = Buffer.isBuffer(content) ? content : Buffer.from(content);
    const full = join(pageRoot, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, bytes);
    manifest['page/' + rel] = { bytes: bytes.length, sha256: byteDigest(bytes) };
  }
  const accepted = {
    binding: {
      language: 'cn',
      pageVersion: 'a'.repeat(64),
      checkVersion: 'b'.repeat(64),
      checkDigest: 'c'.repeat(64),
      scopeVersion: 'd'.repeat(64),
      files: manifest,
    },
    page: {
      nodes: [{ end: 'pc', role: 'sec', domId: 'sec-1', nodeId: 'node-1', module: 'mod-1' }],
      tabBindings: [],
    },
    fingerprint: 'e'.repeat(64),
    report: {},
    localeReview: {},
    ...extraAccepted,
  };
  return { root, pageRoot, manifest, accepted };
}

function staticFiles(count = 0) {
  const files = {
    'cn.html': '<!doctype html><html><body><main data-device="pc"><section id="sec-1" class="is-current" data-screen="1"></section></main></body></html>',
    'css/styles.css': 'body{color:#111}\n',
    'js/main.js': 'window.__synth = 1;\n',
    'js/config.js': 'window.OnePageConfig = {"language":"zh-CN","bindings":{},"actions":{}};\n',
    'assets/hero.bin': Buffer.from([0, 1, 2, 3, 4, 5, 6, 7]),
  };
  for (let index = 0; index < count; index += 1) {
    const name = String(index).padStart(3, '0');
    files['assets/item-' + name + '.bin'] = Buffer.alloc(4096, (index % 251) + 1);
    if (index % 10 === 0) files['nested/part-' + name + '/data.bin'] = Buffer.alloc(4096, (index % 241) + 1);
  }
  return files;
}

async function expectBlocked(origin, paths, { method = 'GET' } = {}) {
  for (const path of paths) {
    const response = await fetch(origin + path, { method });
    assert.equal(response.status, 409, `${method} ${path} 必须 409`);
    if (method !== 'HEAD') assert.match(await response.text(), /必须重新验收/, `${method} ${path} 必须提示重新验收`);
  }
}

async function expectOk(origin) {
  const css = await fetch(origin + '/product/real/css/styles.css');
  assert.equal(css.status, 200);
  assert.match(await css.text(), /#111/);
  assert.equal((await fetch(origin + '/product/real/cn.html')).status, 200);
  assert.equal((await fetch(origin + '/qa-preview/config.json')).status, 200);
}

test('issue302 纯 Node HTTP：静态整树每次核对拦截篡改/恢复mtime/增删/隐藏空目录/文件与目录链接并恢复200', async (t) => {
  const files = staticFiles();
  const { root, pageRoot, accepted } = fixture(t, 'issue302-http-', files);
  const cssPath = join(pageRoot, 'css/styles.css');
  const heroPath = join(pageRoot, 'assets/hero.bin');
  const originalCss = readFileSync(cssPath);
  const originalHero = readFileSync(heroPath);
  const fixedTime = new Date('2024-01-02T03:04:05.000Z');
  utimesSync(cssPath, fixedTime, fixedTime);
  const fixedMtime = statSync(cssPath).mtime;
  const preview = await servePreview({
    pagePack: root,
    debugSamples: [{ id: 'sample-one', testData: true, state: 'success', label: '合成样例', data: { ok: true } }],
  }, accepted);
  t.after(() => preview.close());
  const origin = new URL(preview.url).origin;
  await expectOk(origin);
  for (const path of [
    '/product/real/css/styles.css',
    '/product/sample-0/css/styles.css',
    '/product/debug/css/styles.css',
  ]) {
    assert.equal((await fetch(origin + path)).status, 200, path);
  }
  assert.equal((await fetch(origin + '/product/real/css/styles.css', { method: 'HEAD' })).status, 200);
  assert.equal((await fetch(origin + '/product/sample-0/css/styles.css', { method: 'HEAD' })).status, 200);
  assert.equal((await fetch(origin + '/product/debug/js/config.js', { method: 'HEAD' })).status, 200);
  assert.match(await (await fetch(origin + '/product/sample-0/js/config.js')).text(), /dataUrl/);

  // 同长度改 1 字节：请求自身、不同静态资源、sample/debug、HEAD、HTML、config 全部 409；恢复后 200。
  const mutated = Buffer.from(originalCss);
  mutated[mutated.length - 1] ^= 0x01;
  writeFileSync(cssPath, mutated);
  try {
    await expectBlocked(origin, [
      '/product/real/css/styles.css',
      '/product/real/js/main.js',
      '/product/sample-0/css/styles.css',
      '/product/debug/css/styles.css',
      '/product/real/cn.html',
      '/qa-preview/config.json',
    ]);
    await expectBlocked(origin, ['/product/real/css/styles.css'], { method: 'HEAD' });
  } finally {
    writeFileSync(cssPath, originalCss);
  }
  await expectOk(origin);

  // 同长度改 1 字节并恢复 mtime，仍必须按字节内容拒绝。
  writeFileSync(cssPath, mutated);
  utimesSync(cssPath, fixedTime, fixedMtime);
  try {
    await expectBlocked(origin, ['/product/real/js/main.js', '/product/real/css/styles.css']);
  } finally {
    writeFileSync(cssPath, originalCss);
    utimesSync(cssPath, fixedTime, fixedMtime);
  }
  await expectOk(origin);

  // 删除资源文件。
  rmSync(heroPath);
  try {
    await expectBlocked(origin, ['/product/real/css/styles.css', '/product/real/cn.html', '/qa-preview/config.json']);
  } finally {
    writeFileSync(heroPath, originalHero);
  }
  await expectOk(origin);

  // 新增隐藏文件、普通多余文件、空目录、隐藏空目录。
  for (const mutate of [
    ['hidden file', () => writeFileSync(join(pageRoot, 'assets/.hidden'), 'x'), () => rmSync(join(pageRoot, 'assets/.hidden'))],
    ['extra file', () => writeFileSync(join(pageRoot, 'extra.txt'), 'x'), () => rmSync(join(pageRoot, 'extra.txt'))],
    ['empty dir', () => mkdirSync(join(pageRoot, 'empty-dir')), () => rmSync(join(pageRoot, 'empty-dir'), { recursive: true })],
    ['hidden dir', () => mkdirSync(join(pageRoot, '.cache')), () => rmSync(join(pageRoot, '.cache'), { recursive: true })],
  ]) {
    mutate[1]();
    try {
      await expectBlocked(origin, ['/product/real/css/styles.css', '/product/real/cn.html', '/qa-preview/config.json']);
    } finally {
      mutate[2]();
    }
    await expectOk(origin);
  }

  // 文件符号链接替换：外部文件内容完全相同也必须拒绝。
  const externalHero = join(root, 'external-hero.bin');
  writeFileSync(externalHero, originalHero);
  rmSync(heroPath);
  await symlinkProbe(t, 'issue302 文件链接替换拒绝同内容链接', externalHero, heroPath, async () => {
    try {
      await expectBlocked(origin, ['/product/real/css/styles.css', '/product/real/cn.html', '/qa-preview/config.json']);
    } finally {
      rmSync(heroPath, { force: true });
      writeFileSync(heroPath, originalHero);
    }
    await expectOk(origin);
  });
  if (!existsSync(heroPath)) writeFileSync(heroPath, originalHero);

  // 目录符号链接替换：同内容目录链接也不能作为可信目录。
  const assetsPath = join(pageRoot, 'assets');
  const realAssets = join(root, 'real-assets');
  await t.test('issue302 目录链接替换拒绝', async (probe) => {
    renameSync(assetsPath, realAssets);
    try {
      symlinkSync(realAssets, assetsPath, process.platform === 'win32' ? 'junction' : 'dir');
    } catch (error) {
      renameSync(realAssets, assetsPath);
      if (error.code === 'EPERM') {
        probe.skip('Directory symlink creation denied (EPERM)');
        return;
      }
      throw error;
    }
    try {
      await expectBlocked(origin, ['/product/real/css/styles.css', '/product/real/cn.html', '/qa-preview/config.json']);
    } finally {
      rmSync(assetsPath, { recursive: true, force: true });
      renameSync(realAssets, assetsPath);
    }
    await expectOk(origin);
  });
});

test('issue302 大量文件串行静态请求只核字节不逐次全量重哈希', async (t) => {
  const fileCount = 72;
  const files = staticFiles(fileCount);
  const { root, accepted } = fixture(t, 'issue302-hash-', files);
  const preview = await servePreview({ pagePack: root, debugSamples: [] }, accepted);
  t.after(() => preview.close());
  const origin = new URL(preview.url).origin;
  const stats = { calls: 0, bytes: 0 };
  const originalCreateHash = crypto.createHash;
  crypto.createHash = function patchedCreateHash(...args) {
    const hash = originalCreateHash.apply(this, args);
    stats.calls += 1;
    const originalUpdate = hash.update;
    hash.update = function patchedUpdate(data, ...rest) {
      if (Buffer.isBuffer(data) || data instanceof Uint8Array) stats.bytes += data.byteLength;
      else if (typeof data === 'string') stats.bytes += Buffer.byteLength(data);
      return originalUpdate.call(this, data, ...rest);
    };
    return hash;
  };
  syncBuiltinESMExports();
  t.after(() => {
    crypto.createHash = originalCreateHash;
    syncBuiltinESMExports();
  });

  const totalBytes = Object.values(files).reduce((sum, value) => sum + (Buffer.isBuffer(value) ? value.length : Buffer.byteLength(value)), 0);
  const hashedFiles = Object.keys(files).length;
  const first = await fetch(origin + '/product/real/css/styles.css');
  assert.equal(first.status, 200);
  assert.equal(stats.calls, hashedFiles + 1, '首次基准逐文件哈希一次，再核对本次返回文件一次');
  assert.equal(stats.bytes, totalBytes + Buffer.byteLength(files['css/styles.css']));

  const warm = { ...stats };
  const requestPaths = [];
  for (let index = 0; index < 36; index += 1) {
    const groups = [
      ['assets/item-' + String(index % fileCount).padStart(3, '0') + '.bin'],
      ['nested/part-' + String((index % fileCount) - ((index % fileCount) % 10)).padStart(3, '0') + '/data.bin'],
    ];
    requestPaths.push('/product/real/' + groups[index % 2][0]);
  }
  for (const path of requestPaths) {
    const response = await fetch(origin + path);
    assert.equal(response.status, 200, path);
    await response.arrayBuffer();
  }
  const requestCount = requestPaths.length;
  assert.equal(stats.calls - warm.calls, requestCount, '串行请求每次只核对返回文件一次，不重算整树哈希');
  assert.equal(stats.bytes - warm.bytes, requestCount * 4096, '实际哈希字节只覆盖返回文件，不随文件总数放大');
  assert.ok(stats.calls - warm.calls < hashedFiles * requestCount, '禁止 N×请求全量重哈希');
});

test('issue302 纯 Node：等待帧状态成功/超时/error/取消', async () => {
  let frames = 0;
  const ready = await waitForFrameCondition({
    probe: () => (frames >= 2 ? 'ready' : 'waiting'),
    timeoutMs: 100,
    now: () => frames * 10,
    frameDelay: async () => { frames += 1; },
  });
  assert.equal(ready, 'ready');
  assert.equal(frames, 2);

  let clock = 0;
  let timeoutFrames = 0;
  const timedOut = await waitForFrameCondition({
    probe: () => 'waiting',
    timeoutMs: 35,
    now: () => clock,
    frameDelay: async () => { timeoutFrames += 1; clock += 10; },
  });
  assert.equal(timedOut, 'timeout');
  assert.ok(timeoutFrames >= 3 && timeoutFrames <= 5);

  let errorFrames = 0;
  const errored = await waitForFrameCondition({
    probe: () => (errorFrames >= 1 ? 'error' : 'waiting'),
    timeoutMs: 1000,
    now: () => errorFrames * 10,
    frameDelay: async () => { errorFrames += 1; },
  });
  assert.equal(errored, 'error');
  assert.equal(errorFrames, 1);

  let cancelledFrames = 0;
  const cancelled = await waitForFrameCondition({
    probe: () => 'waiting',
    timeoutMs: 1000,
    cancelled: () => cancelledFrames >= 2,
    now: () => cancelledFrames * 10,
    frameDelay: async () => { cancelledFrames += 1; },
  });
  assert.equal(cancelled, 'cancelled');
  assert.equal(cancelledFrames, 2);

  let probeCalls = 0;
  const preCancelled = await waitForFrameCondition({
    probe: () => { probeCalls += 1; return 'ready'; },
    timeoutMs: 1000,
    cancelled: () => true,
  });
  assert.equal(preCancelled, 'cancelled');
  assert.equal(probeCalls, 0);
});

function syntheticInventory() {
  const pcStage = { x: 0, y: 0, w: 1920, h: 1080 };
  const mobileStage = { x: 0, y: 0, w: 750, h: 1600 };
  const fill = (r, g, b) => ({ type: 'SOLID', color: { r: r / 255, g: g / 255, b: b / 255, a: 1 }, opacity: 1, visible: true });
  const det = { status: 'determined', visible: true, designVisible: true };
  const box = (x, y, w, h) => ({ x, y, w, h });
  const node = (id, scope, role, parentId, ancestors, bounds, extra = {}) => ({
    ...det, id, scope, role, name: role + '/' + id, type: 'FRAME', parentId, ancestorIds: ancestors,
    box: bounds, pageBox: bounds, parentBox: bounds, ...extra,
  });
  const pc = {
    nodes: [
      node('sec-1', 'page', 'sec', null, [], pcStage, { name: 'sec/1', style: { fills: [fill(220, 220, 220)] } }),
      node('open-a', 'page', 'btn', 'sec-1', ['sec-1'], box(100, 100, 200, 70), {
        label: 'Open A', action: { type: 'open-modal', targets: [{ id: 'modal-a', scope: 'modal:a' }] },
        style: { fills: [fill(40, 80, 160)] },
      }),
      node('page-target', 'page', 'btn', 'sec-1', ['sec-1'], box(100, 300, 240, 70), {
        label: 'Page Target', style: { fills: [fill(60, 140, 90)] },
      }),
    ],
    relations: [],
    attachments: {
      modals: [{
        id: 'a',
        nodes: [
          node('modal-a', 'modal:a', 'modal', null, [], pcStage, {}),
          node('modal-a-card', 'modal:a', 'panel', 'modal-a', ['modal-a'], box(660, 340, 600, 400), {
            name: 'card', style: { fills: [fill(80, 80, 140)] },
          }),
          node('modal-a-inner', 'modal:a', 'btn', 'modal-a-card', ['modal-a', 'modal-a-card'], box(80, 100, 240, 70), {
            label: 'Inner A', style: { fills: [fill(120, 160, 80)] },
          }),
        ],
      }],
    },
  };
  const mobile = {
    nodes: [
      node('sec-m', 'page', 'sec', null, [], mobileStage, { name: 'sec/1', style: { fills: [fill(230, 230, 230)] } }),
      node('m-cta', 'page', 'btn', 'sec-m', ['sec-m'], box(60, 300, 300, 90), {
        label: 'Mobile CTA', style: { fills: [fill(50, 120, 150)] },
      }),
    ],
    relations: [],
    attachments: { modals: [] },
  };
  return { pc, mobile };
}

function guideFor(languages) {
  return Object.fromEntries(languages.map((lang) => [lang, {
    missingTranslations: [], missingImages: [], adjustments: [], translationWarnings: [],
  }]));
}

test('issue302 Chromium：四语种弹窗跨语种背景/弹窗跳回、延迟HTML>6s、快速改点与零pageerror', {
  skip: skipWithoutPlaywright(),
  timeout: browserCaseMs,
}, async (t) => {
  const { pc, mobile } = syntheticInventory();
  const built = buildPage({
    baseLanguage: 'cn', ends: ['pc', 'mobile'], inventories: { pc, mobile },
    manifest: { assets: [], fonts: [] }, pairing: {},
  });
  const languages = ['cn', 'en', 'ja', 'ko'];
  const baseHtml = built.files['cn.html'];
  const localized = (lang) => baseHtml
    .replace(/<html lang="[^"]*"/, '<html lang="' + lang + '"')
    .replace('<head>', '<head><meta name="synth-lang" content="' + lang + '">');
  const packRoot = mkdtempSync(join(tmpdir(), 'issue302-browser-'));
  t.after(() => rmSync(packRoot, { recursive: true, force: true }));
  const pageRoot = join(packRoot, 'page');
  mkdirSync(pageRoot, { recursive: true });
  const files = {};
  for (const [rel, content] of Object.entries(built.files)) {
    const bytes = Buffer.from(rel === 'cn.html' ? localized('cn') : content);
    const full = join(pageRoot, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, bytes);
    files['page/' + rel] = { bytes: bytes.length, sha256: byteDigest(bytes) };
  }
  const byNodeId = new Map(built.trace.nodes.map((row) => [row.nodeId, row]));
  const domId = (nodeId) => {
    const row = byNodeId.get(nodeId);
    assert.ok(row, '缺少 trace 节点：' + nodeId);
    return row.domId;
  };
  const ids = {
    secPc: domId('sec-1'), openA: domId('open-a'), pageTarget: domId('page-target'),
    modalA: domId('modal-a'), modalAInner: domId('modal-a-inner'),
  };
  for (const lang of languages.slice(1)) {
    const bytes = Buffer.from(localized(lang));
    writeFileSync(join(pageRoot, lang + '.html'), bytes);
    files['page/' + lang + '.html'] = { bytes: bytes.length, sha256: byteDigest(bytes) };
  }
  const preview = await servePreview({ pagePack: packRoot, debugSamples: [] }, {
    binding: {
      language: 'cn',
      pageVersion: '1'.repeat(64),
      checkVersion: '2'.repeat(64),
      checkDigest: '3'.repeat(64),
      scopeVersion: '4'.repeat(64),
      files,
    },
    page: built.trace,
    fingerprint: '5'.repeat(64),
    report: {},
    localeReview: { languages, guide: guideFor(languages) },
  });
  t.after(() => preview.close());

  const { browser } = await launchChromium();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1450, height: 960 } });
  const errors = [];
  const consoleErrors = [];
  const iconMisses = [];
  const iconResponses = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  page.on('console', (message) => { if (message.type() === 'error') consoleErrors.push(message.text()); });
  page.on('response', (response) => {
    const url = response.url();
    if (!url.endsWith('/qa-preview/qa-icon.svg') && !url.endsWith('/favicon.ico')) return;
    if (response.status() >= 400) iconMisses.push(response.status() + ' ' + url);
    if (url.endsWith('/qa-preview/qa-icon.svg')) iconResponses.push({ status: response.status(), type: response.headers()['content-type'] ?? '' });
  });
  t.after(() => page.close().catch(() => {}));

  let delayJa = false;
  await page.route('**/product/real/ja.html', async (route) => {
    if (delayJa) {
      delayJa = false;
      await new Promise((resolve) => setTimeout(resolve, 6300));
    }
    await route.continue();
  });

  const frame = page.frameLocator('#product');
  const waitLang = async (lang, timeout = 20000) => {
    await frame.locator('meta[name="synth-lang"][content="' + lang + '"]').waitFor({ state: 'attached', timeout });
    await page.locator('#product[data-locale-state=ready]').waitFor({ timeout });
    assert.equal(await page.locator('#languages').inputValue(), lang);
  };
  const ensureCommentsOpen = async () => {
    if ((await page.locator('#toggle-comments').getAttribute('aria-expanded')) !== 'true') {
      await page.locator('#toggle-comments').click();
    }
  };
  const commentIdOf = async (text) => {
    const row = page.locator('#notes li', { hasText: text });
    await row.waitFor({ timeout: 5000 });
    return row.getAttribute('data-comment-id');
  };
  const hoverAndSubmit = async (targetDomId, text) => {
    await page.locator('#locate').click();
    const target = frame.locator('#' + targetDomId);
    await target.waitFor({ state: 'visible', timeout: 5000 });
    const box = await target.boundingBox();
    assert.ok(box, '目标元素不可见：' + targetDomId);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.locator('.qa-hover-box').waitFor({ timeout: 5000 });
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await page.locator('#comment').fill(text);
    await page.locator('#comments button[type=submit]').click();
  };
  const clickNote = async (text) => {
    await page.locator('#notes li', { hasText: text }).locator('.qc-note-jump').click();
  };
  const openModalA = async () => {
    await frame.locator('#' + ids.openA).click();
    await frame.locator('#' + ids.modalA).waitFor({ state: 'visible', timeout: 5000 });
  };
  const retryNavigation = async (lang, action) => {
    const url = '**/product/real/' + lang + '.html';
    const [request, response] = await Promise.all([
      page.waitForRequest(url, { timeout: 15000 }),
      page.waitForResponse(url, { timeout: 25000 }),
      action(),
    ]);
    assert.ok(request.isNavigationRequest());
    assert.equal(response.request(), request);
    assert.equal(response.status(), 200);
    await waitLang(lang, 25000);
  };
  const markOldHighlight = async () => {
    const old = page.locator('.qc-jump-highlight');
    if (await old.count()) await old.evaluateAll((nodes) => nodes.forEach((node) => { node.dataset.staleHighlight = '1'; }));
  };
  const assertFreshHighlight = async () => {
    await page.locator('.qc-jump-highlight:not([data-stale-highlight])').waitFor({ state: 'visible', timeout: 5000 });
    assert.equal(await page.locator('.qc-jump-highlight[data-stale-highlight]').count(), 0, '旧高亮必须移除');
  };

  const iconResponsePromise = page.waitForResponse((response) => response.url().endsWith('/qa-preview/qa-icon.svg'), { timeout: 10000 });
  await page.goto(preview.url);
  await page.locator('#product[data-locale-state=ready]').waitFor({ timeout: 20000 });
  assert.equal((await iconResponsePromise).status(), 200);
  assert.ok(iconResponses.some((row) => row.status === 200 && /^image\/svg\+xml/.test(row.type)), '同源图标必须实际可达且为 SVG：' + JSON.stringify(iconResponses));
  assert.deepEqual(iconMisses, [], '初访图标/favicon 不得 404：' + iconMisses.join(','));
  assert.deepEqual(consoleErrors, [], '初访不得有 console.error：' + consoleErrors.join(' | '));
  assert.deepEqual(errors, [], '初访不得有 pageerror：' + errors.join(' | '));

  // 合成四个语种的评论：en 背景、ja 弹窗、ko 弹窗。
  await page.locator('#languages').selectOption('en');
  await waitLang('en');
  await ensureCommentsOpen();
  await hoverAndSubmit(ids.pageTarget, '背景en');
  await page.locator('.qc-pin:not(.is-modal-pin)').waitFor({ timeout: 5000 });
  const bgId = await commentIdOf('背景en');

  await page.locator('#languages').selectOption('ja');
  await waitLang('ja');
  await openModalA();
  await ensureCommentsOpen();
  await hoverAndSubmit(ids.modalAInner, '弹窗ja');
  await page.locator('.qc-pin.is-modal-pin').waitFor({ timeout: 5000 });
  const jaId = await commentIdOf('弹窗ja');
  await page.keyboard.press('Escape');
  await frame.locator('#' + ids.modalA).waitFor({ state: 'hidden', timeout: 5000 });

  await page.locator('#languages').selectOption('ko');
  await waitLang('ko');
  await openModalA();
  await ensureCommentsOpen();
  await hoverAndSubmit(ids.modalAInner, '弹窗ko');
  await page.locator('.qc-pin.is-modal-pin').waitFor({ timeout: 5000 });
  const koId = await commentIdOf('弹窗ko');
  await page.keyboard.press('Escape');
  await frame.locator('#' + ids.modalA).waitFor({ state: 'hidden', timeout: 5000 });

  // 已打开 cn 弹窗时跨语种点击 en 背景评论：关弹窗、恢复 en 背景目标高亮与背景图钉。
  await page.locator('#languages').selectOption('cn');
  await waitLang('cn');
  await openModalA();
  await ensureCommentsOpen();
  await clickNote('背景en');
  await waitLang('en', 15000);
  await frame.locator('#' + ids.modalA).waitFor({ state: 'hidden', timeout: 5000 });
  await page.locator('.qc-jump-highlight').waitFor({ state: 'visible', timeout: 5000 });
  const bgPins = page.locator('.qc-pin:not(.is-modal-pin)');
  await bgPins.waitFor({ timeout: 5000 });
  assert.equal(await bgPins.getAttribute('data-comment-id'), bgId);
  assert.equal(await page.locator('.qc-pin.is-modal-pin').count(), 0);
  assert.doesNotMatch(await page.locator('#status').textContent(), /尚未就绪/);

  // 已打开 en 弹窗时跨语种点击 ja 弹窗评论，ja HTML 延迟 >6s，仍须等待成功并恢复弹窗/高亮/图钉。
  await openModalA();
  await ensureCommentsOpen();
  delayJa = true;
  const started = Date.now();
  await clickNote('弹窗ja');
  await waitLang('ja', 25000);
  const elapsed = Date.now() - started;
  assert.ok(elapsed >= 6000, 'ja 语言 HTML 延迟必须超过 6s 才进入 ready：' + elapsed);
  await frame.locator('#' + ids.modalA).waitFor({ state: 'visible', timeout: 5000 });
  await page.locator('.qc-jump-highlight').waitFor({ state: 'visible', timeout: 5000 });
  const jaPins = page.locator('.qc-pin.is-modal-pin');
  await jaPins.waitFor({ timeout: 5000 });
  assert.equal(await jaPins.getAttribute('data-comment-id'), jaId);
  assert.equal(await page.locator('.qc-pin:not(.is-modal-pin)').count(), 0);
  assert.doesNotMatch(await page.locator('#status').textContent(), /尚未就绪/);

  // 已 loading 同语种续跳：手动切到延迟的 ja 还在加载时立刻点 ja 弹窗评论，等待 25s 成功而不是 6s 超时。
  await page.locator('#languages').selectOption('en');
  await waitLang('en');
  await ensureCommentsOpen();
  delayJa = true;
  const continuationStarted = Date.now();
  await page.locator('#languages').selectOption('ja');
  await clickNote('弹窗ja');
  await waitLang('ja', 25000);
  const continuationElapsed = Date.now() - continuationStarted;
  assert.ok(continuationElapsed >= 6000, '同语种 loading 续跳等待应覆盖 >6s 延迟：' + continuationElapsed);
  await frame.locator('#' + ids.modalA).waitFor({ state: 'visible', timeout: 5000 });
  await page.locator('.qc-jump-highlight').waitFor({ state: 'visible', timeout: 5000 });
  await page.locator('.qc-pin.is-modal-pin[data-comment-id="' + jaId + '"]').waitFor({ timeout: 5000 });
  assert.doesNotMatch(await page.locator('#status').textContent(), /尚未就绪/);

  // 快速连续改点：同一事件循环先点 en 背景再点 ko 弹窗，最终只能是 ko 弹窗状态。
  await ensureCommentsOpen();
  await page.evaluate(() => {
    const jump = (text) => {
      const row = [...document.querySelectorAll('#notes li')].find((item) => item.textContent.includes(text));
      row?.querySelector('.qc-note-jump')?.click();
    };
    jump('背景en');
    jump('弹窗ko');
  });
  await waitLang('ko', 20000);
  await frame.locator('#' + ids.modalA).waitFor({ state: 'visible', timeout: 5000 });
  await page.locator('.qc-jump-highlight').waitFor({ state: 'visible', timeout: 5000 });
  const koPins = page.locator('.qc-pin.is-modal-pin');
  await koPins.waitFor({ timeout: 5000 });
  assert.equal(await koPins.getAttribute('data-comment-id'), koId);
  assert.equal(await page.locator('.qc-pin:not(.is-modal-pin)').count(), 0);
  await page.waitForTimeout(300);
  assert.equal(await page.locator('#languages').inputValue(), 'ko');
  await frame.locator('#' + ids.modalA).waitFor({ state: 'visible', timeout: 5000 });
  assert.equal(await koPins.getAttribute('data-comment-id'), koId);
  assert.doesNotMatch(await page.locator('#status').textContent(), /尚未就绪/);
  // A failed navigation must leave loading promptly and preserve the load error.
  await page.route('**/product/real/en.html', (route) => route.abort());
  await ensureCommentsOpen();
  await clickNote('背景en');
  await page.locator('#product[data-locale-state=error]').waitFor({ state: 'attached', timeout: 5000 });
  assert.match(await page.locator('#status').textContent(), /无法加载语言页.*en/);
  assert.equal(await page.locator('#retry-language').isVisible(), true);
  assert.equal(await page.locator('#retry-language').isEnabled(), true);
  await page.unroute('**/product/real/en.html');

  // en 背景评论：unroute 后同一条评论再点，等待新导航请求与 200，恢复 en 背景目标高亮、准确图钉且弹窗隐藏。
  await markOldHighlight();
  await retryNavigation('en', () => clickNote('背景en'));
  await frame.locator('#' + ids.modalA).waitFor({ state: 'hidden', timeout: 5000 });
  await assertFreshHighlight();
  await page.locator('.qc-pin:not(.is-modal-pin)[data-comment-id="' + bgId + '"]').waitFor({ timeout: 5000 });
  assert.equal(await page.locator('.qc-pin.is-modal-pin').count(), 0);
  assert.equal(await page.locator('#retry-language').isVisible(), false);
  assert.doesNotMatch(await page.locator('#status').textContent(), /尚未就绪|无法加载/);

  // ja 弹窗评论：abort 后 5s 内进入清晰错误，unroute 后同一条评论再点恢复真实语种、弹窗、高亮与准确图钉。
  await page.unroute('**/product/real/ja.html');
  await page.route('**/product/real/ja.html', (route) => route.abort());
  await ensureCommentsOpen();
  await clickNote('弹窗ja');
  await page.locator('#product[data-locale-state=error]').waitFor({ state: 'attached', timeout: 5000 });
  assert.match(await page.locator('#status').textContent(), /无法加载语言页.*ja/);
  assert.equal(await page.locator('#retry-language').isVisible(), true);
  await page.unroute('**/product/real/ja.html');
  await markOldHighlight();
  await retryNavigation('ja', () => clickNote('弹窗ja'));
  await frame.locator('#' + ids.modalA).waitFor({ state: 'visible', timeout: 5000 });
  await assertFreshHighlight();
  const jaRetryPins = page.locator('.qc-pin.is-modal-pin');
  await jaRetryPins.waitFor({ timeout: 5000 });
  assert.equal(await jaRetryPins.getAttribute('data-comment-id'), jaId);
  assert.equal(await page.locator('.qc-pin:not(.is-modal-pin)').count(), 0);
  assert.equal(await page.locator('#retry-language').isVisible(), false);
  assert.doesNotMatch(await page.locator('#status').textContent(), /尚未就绪|无法加载/);

  // 错误态重试当前语言按钮：同 URL 强制重载，loading/ready 隐藏。
  await page.route('**/product/real/ko.html', (route) => route.abort());
  await page.locator('#languages').selectOption('ko');
  await page.locator('#product[data-locale-state=error]').waitFor({ state: 'attached', timeout: 5000 });
  assert.equal(await page.locator('#languages').inputValue(), 'ko');
  assert.match(await page.locator('#status').textContent(), /无法加载语言页.*ko/);
  const koFailure = page.locator('#languages option[data-locale-failure]');
  assert.equal(await koFailure.count(), 1, '错误态只允许一个临时失败项');
  assert.equal(await koFailure.getAttribute('value'), 'ko');
  assert.equal(await koFailure.evaluate((node) => node.disabled && node.hidden), true, '临时失败项必须 disabled + hidden');
  assert.equal(await page.locator('#languages').inputValue(), 'ko', '选中临时项仍保留 languages.value');
  assert.deepEqual(await page.locator('#languages').evaluate((select) => {
    select.value = 'ko';
    const chosen = select.selectedOptions[0];
    return { value: select.value, failure: chosen?.dataset.localeFailure === '1', text: chosen?.textContent };
  }), { value: 'ko', failure: false, text: 'ko' }, '同 value 程序化赋值必须选回原项');
  await page.unroute('**/product/real/ko.html');
  await page.route('**/product/real/ko.html', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 400));
    await route.continue();
  });
  const retry = page.locator('#retry-language');
  await retryNavigation('ko', async () => {
    await retry.click();
    await page.locator('#product[data-locale-state=loading]').waitFor({ state: 'attached', timeout: 1000 });
    assert.equal(await retry.isVisible(), false, 'loading 时重试按钮必须隐藏');
  });
  assert.equal(await retry.isVisible(), false, 'ready 时重试按钮必须隐藏');
  assert.equal(await page.locator('#languages').inputValue(), 'ko');
  assert.equal(await page.locator('#languages option[data-locale-failure]').count(), 0, '离开 error 必须移除临时失败项');
  await page.unroute('**/product/real/ko.html');

  // 原生同语重选：错误态临时失败项紧邻原项，focus + ArrowUp 选回原项并真实触发 change 重试同 URL。
  await page.route('**/product/real/en.html', (route) => route.abort());
  await page.locator('#languages').selectOption('en');
  await page.locator('#product[data-locale-state=error]').waitFor({ state: 'attached', timeout: 5000 });
  assert.match(await page.locator('#status').textContent(), /无法加载语言页.*en/);
  const enFailure = page.locator('#languages option[data-locale-failure]');
  assert.equal(await enFailure.count(), 1);
  assert.equal(await enFailure.getAttribute('value'), 'en');
  assert.equal(await page.locator('#languages').inputValue(), 'en');
  await page.unroute('**/product/real/en.html');
  await page.locator('#languages').focus();
  await retryNavigation('en', () => page.keyboard.press('ArrowUp'));
  assert.equal(await page.locator('#languages').inputValue(), 'en');
  assert.equal(await page.locator('#languages option[data-locale-failure]').count(), 0);
  assert.equal(await page.locator('#retry-language').isVisible(), false);

  // 同语重试被快速另一语评论覆盖：迟到的 ja 载入不得覆盖后发出的 ko 评论跳转。
  await page.route('**/product/real/ja.html', (route) => route.abort());
  await page.locator('#languages').selectOption('ja');
  await page.locator('#product[data-locale-state=error]').waitFor({ state: 'attached', timeout: 5000 });
  assert.match(await page.locator('#status').textContent(), /无法加载语言页.*ja/);
  await page.unroute('**/product/real/ja.html');
  await ensureCommentsOpen();
  let release;
  const blocked = new Promise((resolve) => { release = resolve; });
  await page.route('**/product/real/ja.html', async (route) => {
    await blocked;
    await route.continue();
  });
  try {
    await Promise.all([page.waitForRequest('**/product/real/ja.html'), clickNote('弹窗ja')]);
    await clickNote('弹窗ko');
    await waitLang('ko', 20000);
  } finally {
    release();
  }
  await frame.locator('#' + ids.modalA).waitFor({ state: 'visible', timeout: 5000 });
  const koOverridePins = page.locator('.qc-pin.is-modal-pin');
  await koOverridePins.waitFor({ timeout: 5000 });
  assert.equal(await koOverridePins.getAttribute('data-comment-id'), koId);
  assert.equal(await page.locator('.qc-pin:not(.is-modal-pin)').count(), 0);
  await page.unrouteAll({ behavior: 'wait' });
  await page.waitForTimeout(300);
  assert.equal(await page.locator('#languages').inputValue(), 'ko');
  await frame.locator('#' + ids.modalA).waitFor({ state: 'visible', timeout: 5000 });
  assert.equal(await koOverridePins.getAttribute('data-comment-id'), koId);
  assert.doesNotMatch(await page.locator('#status').textContent(), /尚未就绪|无法加载/);
  assert.deepEqual(iconMisses, [], '图标/favicon 请求不得失败：' + iconMisses.join(','));
  assert.equal(errors.length, 0, '无未捕获异常：' + errors.join(' | '));
});
