import { reviewReply } from '../src/review-reply.mjs';
import assert from 'node:assert/strict';
import { combineSkip, ensureTmpDir, skipWithoutLocalFixtures, skipWithoutPlaywright } from './helpers/env.mjs';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
import { fullscreenModal } from '../src/c-page-render.mjs';
import { judgeFullscreenDialogs, screenDialogGroups } from '../src/c-check/browser-audit.mjs';
import { buildDebugUi, cleanDebugLabel, compactContract, validateDraft } from '../src/debug-data.mjs';
import { checkHandoff, endFile, PACK_FILES } from '../src/handoff-check.mjs';
import { inspectAcceptance } from '../src/d-proof.mjs';
import { servePreview, startPreview } from '../src/d-preview.mjs';
import { approve } from '../src/d-accept.mjs';
import { buildPreviewSite } from '../src/xdsite/build-preview-site.mjs';

const stage = { w: 750, h: 1624 };

test('四边贴齐且具备不透明底或全屏导航语义才算全画布实底弹窗', () => {
  const transparentFull = { role: 'modal', parentBox: { x: 0, y: 0, w: 750, h: 1624 }, box: { x: 0, y: 0, w: 750, h: 1624 } };
  assert.equal(fullscreenModal(transparentFull, [], stage), false);
  const opaqueFull = { ...transparentFull, style: { fills: [{ type: 'SOLID', color: { r: 0.04, g: 0.04, b: 0.06, a: 1 }, opacity: 1, visible: true }] } };
  assert.equal(fullscreenModal(opaqueFull, [], stage), true);
  const shifted = { role: 'modal', parentBox: { x: 40, y: 0, w: 750, h: 1624 }, box: { w: 750, h: 1624 },
    style: { fills: [{ type: 'SOLID', color: { r: 0, g: 0, b: 0, a: 1 }, opacity: 1, visible: true }] } };
  assert.equal(fullscreenModal(shifted, [], stage), false);
  const small = { role: 'modal', parentBox: { x: 100, y: 200, w: 400, h: 500 }, box: { w: 400, h: 500 } };
  assert.equal(fullscreenModal(small, [{ role: 'bg', parentBox: { x: 0, y: 0, w: 400, h: 500 } }], stage), false);
});

test('同屏两个全画布弹窗缺标记或暗幕时真实门禁拒签', () => {
  const groups = [{ end: 'mobile', screenId: 's3', variant: '', targets: [
    { scope: 'modal:a', targetNodeId: 'a', needsClose: true, needsScrim: true, openers: ['open-a'] },
    { scope: 'modal:b', targetNodeId: 'b', needsClose: true, needsScrim: true, openers: ['open-b'] },
  ] }];
  const sound = { domFullscreen: true, metaFullscreen: true, scrim: true, alpha: 0.6, scrimCovers: true, contentPosition: { ok: true }, close: true, anchored: true, contentStayed: true };
  const observed = [
    { end: 'mobile', scope: 'modal:a', targetNodeId: 'a', ...sound, openerFocus: { 'open-a': true } },
    { end: 'mobile', scope: 'modal:b', targetNodeId: 'b', ...sound, domFullscreen: false, metaFullscreen: false, scrim: false, alpha: 1, openerFocus: { 'open-b': true } },
  ];
  const rejected = judgeFullscreenDialogs(groups, observed);
  assert.equal(rejected.ok, false);
  assert.equal(rejected.failures.includes('b:fullscreen'), true);
  assert.equal(rejected.failures.includes('b:scrim'), true);
  assert.equal(judgeFullscreenDialogs(groups, observed.map((row) => row.targetNodeId === 'b' ? { ...row, ...sound, openerFocus: row.openerFocus } : row)).ok, true);
});

test('调试展示名去掉技术前缀并且两次结果相同', { skip: skipWithoutLocalFixtures('runs/2026-12-03-FMGPo4jD-1429-3019-798d5989/b3.r5', 'runs/2026-12-03-FMGPo4jD-1429-3019-798d5989/c2gen/c2.r18/c2-build-meta.json', '_tmp/w2p6/consumer.json') }, () => {
  assert.equal(cleanDebugLabel('list/duiwu@data=slots:qualifiers.cn.groups'), 'duiwu');
  assert.equal(cleanDebugLabel('item/角色选手卡片@template@state=status'), '角色选手卡片');
  assert.equal(cleanDebugLabel('item/xuanshou@template@state=rankTier'), 'xuanshou');
  assert.equal(cleanDebugLabel('list/undefined'), '');
  const handoff = checkHandoff({
    pack: join(repoRoot, 'runs/2026-12-03-FMGPo4jD-1429-3019-798d5989/b3.r5'),
    expectVersion: '17e3a4d3a486360314fa1a4f754fda81790e8f358786dcc4e3c9a35c3e00f54a',
    scopeVersion: 'a3eb375bfa5c8abeaa8121b6c88ec3f2ed2a4b44022a48ed12214820b2aa6a3f',
    consumerContract: join(repoRoot, '_tmp/w2p6/consumer.json'),
  }, { includePayloads: true });
  assert.equal(handoff.ok, true, handoff.message);
  const dataContract = JSON.parse(handoff.payloads.get(PACK_FILES.dataContract));
  const obligations = JSON.parse(handoff.payloads.get(PACK_FILES.obligations));
  assert.match(readFileSync(new URL('../src/c-page-runtime.mjs', import.meta.url), 'utf8'), /overlay-layout/);
  const meta = JSON.parse(readFileSync(join(repoRoot, 'runs/2026-12-03-FMGPo4jD-1429-3019-798d5989/c2gen/c2.r18/c2-build-meta.json'), 'utf8'));
  const inventories = Object.fromEntries(['pc', 'mobile'].map((end) => [end, JSON.parse(handoff.payloads.get(endFile(end))).inventory]));
  const mapped = buildDebugUi({ dataContract, obligations, inventories, page: { nodes: meta.nodes } });
  const players = mapped.fields.find((field) => field.path === 'featuredPlayers');
  const pc5 = mapped.screens.find((screen) => screen.end === 'pc' && screen.index === 5);
  const mobile5 = mapped.screens.find((screen) => screen.end === 'mobile' && screen.index === 5);
  assert.ok(players.screenIds.includes(pc5.id) && players.screenIds.includes(mobile5.id));
  assert.match(pc5.label, /第 5 屏 · /);
  assert.equal(mapped.fields.filter((field) => field.screenIds?.length === 1 && field.screenIds[0] === mapped.screens.find((screen) => screen.end === 'mobile' && screen.index === 1).id).length < mapped.fields.length, true);
  assert.equal(mapped.links.social.some((link) => String(link.label).includes('social ·')), false);
  assert.equal(mapped.links.languageUrls.some((link) => String(link.label).includes('languageUrls ·')), false);
  const name = mapped.fields.find((field) => field.path === 'featuredPlayers.*.name');
  assert.equal(name.label, '选手名');
  assert.deepEqual(['qualifiers.cn.groups', 'qualifiers.asia.groups', 'qualifiers.global.groups'].map((path) => mapped.fields.find((field) => field.path === path)?.label), ['国服', '亚服', '国际服']);
  const visible = [...mapped.screens.map((screen) => screen.label), ...mapped.fields.map((field) => field.label), ...Object.values(mapped.links).flat().map((link) => link.label)];
  assert.equal(visible.some((text) => /undefined|null|@template|@state=|@data=/.test(String(text))), false);
  assert.deepEqual(mapped.links.languageUrls.map((link) => link.label).sort(), ['English', '简体中文', '繁體中文', '日本語', '한국인'].sort());
});

test('点击 LANGUAGE 标题栏不误关弹窗', { skip: skipWithoutPlaywright() }, async () => {
  const { runtime } = await import('../src/c-page-runtime.mjs');
  const { browser } = await launchChromium();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await page.setContent('<!doctype html><style>.overlay{position:fixed;inset:0}.overlay-layout{position:relative;width:280px;height:360px;margin:48px}.module{position:absolute;left:12px;top:12px;width:200px;height:48px;pointer-events:none}</style><html class="no-js"><body><div data-device="mobile"><button id="open" data-action>语言</button><div id="modal" class="overlay overlay-fullscreen" data-overlay data-dismiss-backdrop hidden inert><button id="close" data-dialog-close data-action>关闭</button><div class="overlay-content"><div class="overlay-layout"><div id="img-title" class="module">LANGUAGE</div></div></div></div></div></body></html>');
    await page.evaluate(() => { window.OnePageConfig = { language: 'zh-CN', actions: { open: { type: 'open-modal', targets: ['modal'] }, close: { type: 'close-modal', targets: ['modal'] } }, links: {}, languageUrls: {}, social: {}, components: {}, bindings: {} }; });
    await page.evaluate(runtime);
    await page.click('#open');
    const point = await page.locator('#img-title').evaluate((node) => { const box = node.getBoundingClientRect(); return { x: box.left + 16, y: box.top + 16 }; });
    await page.mouse.click(point.x, point.y);
    assert.equal(await page.locator('#modal').evaluate((node) => !node.hidden), true);
    const outside = await page.evaluate(() => {
      const dialog = document.getElementById('modal');
      const boxes = [...dialog.querySelectorAll('.overlay-layout > .module')].map((node) => node.getBoundingClientRect());
      for (let y = 8; y < innerHeight - 8; y += 20) for (let x = 8; x < innerWidth - 8; x += 20) {
        const node = document.elementFromPoint(x, y);
        const inside = boxes.some((box) => x >= box.left && x <= box.right && y >= box.top && y <= box.bottom);
        if (!inside && (node === dialog || node?.classList?.contains('overlay-layout') || node?.classList?.contains('overlay-content'))) return { x, y };
      }
      return null;
    });
    assert.ok(outside);
    await page.mouse.click(outside.x, outside.y);
    assert.equal(await page.locator('#modal').evaluate((node) => node.hidden), true);
  } finally { await browser.close(); }
});

test('所有弹窗统一 60% 黑色遮罩，缺遮罩或颜色不对会被拒绝（issue #237）', { skip: skipWithoutPlaywright() }, async () => {
  const { browser } = await launchChromium();
  try {
    const page = await browser.newPage();
    await page.setContent('<style>.overlay{background:rgba(0,0,0,.6)}</style><div id="good" class="overlay overlay-fullscreen"></div><div id="bad" class="overlay overlay-fullscreen" style="background:none"></div>');
    const alpha = await page.locator('#good, #bad').evaluateAll((nodes) => nodes.map((node) => {
      const color = getComputedStyle(node).backgroundColor;
      const parts = color.match(/rgba?\(([^)]+)\)/)?.[1].split(',').map((part) => part.trim()) ?? [];
      return parts.length >= 4 ? Number(parts[3]) : 1;
    }));
    assert.ok(alpha[0] >= 0.55 && alpha[0] <= 0.65);
    assert.equal(alpha[1] >= 0.55 && alpha[1] <= 0.65, false);
    const source = readFileSync(new URL('../src/c-page-render.mjs', import.meta.url), 'utf8');
    assert.match(source, /rgba\(0,0,0,\.6\)/);
    assert.doesNotMatch(source, /data-overlay-scrim/);
  } finally { await browser.close(); }
});

test('d-preview 和 xdsite 的调试展示来自同一次真实输出', { skip: combineSkip(skipWithoutPlaywright(), skipWithoutLocalFixtures('runs/2026-12-03-FMGPo4jD-1429-3019-798d5989/b3.r5', '_tmp/w2p6/consumer.json')) }, async () => {
  const run = join(repoRoot, 'runs/2026-12-03-FMGPo4jD-1429-3019-798d5989');
  const shared = {
    pagePack: join(run, 'c2gen/c2.r28'),
    pageVersion: '1fdf4756d248bce49475478382175bf5177ddac5d9a7dc555c3a698bd21b9c6f',
    ...(() => {
      const root = join(run, 'c3-w2-official-r21');
      const name = readdirSync(root).find((item) => item.startsWith('c3-check-'));
      const record = JSON.parse(readFileSync(join(root, name, 'stage-record.json'), 'utf8'));
      return { check: join(root, name, 'stage-record.json'), checkVersion: record.output.version };
    })(),
    scopeVersion: 'a3eb375bfa5c8abeaa8121b6c88ec3f2ed2a4b44022a48ed12214820b2aa6a3f',
    handoffPack: join(run, 'b3.r5'),
    handoffVersion: '17e3a4d3a486360314fa1a4f754fda81790e8f358786dcc4e3c9a35c3e00f54a',
    consumerContract: join(repoRoot, '_tmp/w2p6/consumer.json'),
    assetsPack: join(run, 'c1.r5-official'),
    assetsVersion: 'f02de9c4976636b246b80d614bbe3c02dbe7de2b4f08f3a6d3f3869ec5d867f1',
    assetsSha256: '87a5feec6cb6f087b9d14007a3e337db2a01fd3c941032dc359b339444f777ec',
  };
  const accepted = inspectAcceptance(shared);
  const root = mkdtempSync(join(ensureTmpDir(), 'w4-preview-'));
  const confirmationPath = join(root, 'confirmation.json');
  writeFileSync(confirmationPath, JSON.stringify({
    schema: 'onepage-d-dialogue-confirmation/v1', fingerprint: accepted.fingerprint, designer: '对照测试', basis: reviewReply('D', accepted.fingerprint),
  }));
  const approved = approve({ ...shared, confirmation: confirmationPath, confirmationSha256: createHash('sha256').update(readFileSync(confirmationPath)).digest('hex'), output: join(root, 'approved') });
  const preview = await startPreview({ ...shared, handoffPack: shared.handoffPack });
  const site = mkdirSync(join(root, 'site'), { recursive: true }) || join(root, 'site');
  try {
    const served = await (await fetch(new URL('/qa-preview/config.json', preview.url))).json();
    const built = buildPreviewSite({ ...shared, approval: approved.record, approvalVersion: approved.version, output: join(root, 'site') });
    const written = JSON.parse(readFileSync(join(built.roundDir, 'assets/qa-preview/config.json'), 'utf8'));
    assert.deepStrictEqual(served.debugUi, written.debugUi);
  } finally {
    await preview.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('同屏第二个变体缺全画布标记时真实门禁拒签', () => {
  const groups = screenDialogGroups([
    { end: 'mobile', screenId: 's', variant: 'one', targets: [{ scope: 'modal:a', targetNodeId: 'a', needsClose: false, needsScrim: false, openers: ['open-a'] }] },
    { end: 'mobile', screenId: 's', variant: 'two', targets: [{ scope: 'modal:b', targetNodeId: 'b', needsClose: false, needsScrim: false, openers: ['open-b'] }] },
    { end: 'pc', screenId: 's', variant: 'other', targets: [] },
  ], 'mobile', 's');
  assert.equal(groups.length, 2);
  const sound = { domFullscreen: true, metaFullscreen: true, scrim: false, alpha: 1, close: false, anchored: true, contentStayed: true };
  const observed = [
    { end: 'mobile', scope: 'modal:a', targetNodeId: 'a', ...sound, openerFocus: { 'open-a': true } },
    { end: 'mobile', scope: 'modal:b', targetNodeId: 'b', ...sound, domFullscreen: false, metaFullscreen: false, openerFocus: { 'open-b': true } },
  ];
  const rejected = judgeFullscreenDialogs(groups, observed);
  assert.equal(rejected.ok, false);
  assert.equal(rejected.failures.includes('b:fullscreen'), true);
});

test('正式契约没有视频叶子字段时，链接仍只改被操作的那一条', () => {
  const contract = compactContract({
    fields: [
      { path: 'videos', bindingKind: 'list', target: 'list', valueTypes: ['array'], locations: [{ nodeId: 'list-1', scope: 'page', end: 'pc' }] },
      { path: 'videos.*.title', bindingKind: 'field', target: 'text', valueTypes: ['string'] },
    ],
  }, { obligations: [{ status: 'determined', kind: 'video-link', subject: { id: 'list-1', scope: 'page' }, contract: { path: 'link' } }] });
  assert.deepEqual(contract.links, [{ key: 'link', group: 'field', listPath: 'videos' }]);
  const baseline = { videos: [{ title: '开幕', link: 'https://example.test/a' }, { title: '复盘', link: 'https://example.test/b' }] };
  const changed = validateDraft(contract, { base: 'sample-0', items: { videos: [{ link: 'https://example.test/new' }, {}] } }, baseline);
  assert.equal(changed.ok, true);
  assert.equal(changed.data.videos[0].link, 'https://example.test/new');
  assert.equal(changed.data.videos[1].link, 'https://example.test/b');
  const cleared = validateDraft(contract, { base: 'sample-0', items: { videos: [{ link: null }, {}] } }, baseline);
  assert.equal(cleared.ok, true);
  assert.equal(cleared.data.videos[0].link, null);
  assert.equal(cleared.data.videos[1].link, 'https://example.test/b');
  assert.equal(validateDraft(contract, { base: 'sample-0', items: { videos: [{ link: 'javascript:alert(1)' }] } }, baseline).ok, false);
  assert.equal(validateDraft(contract, { base: 'sample-0', items: { videos: [{ link: 27 }] } }, baseline).ok, false);
});

test('正式契约的视频卡可以改第一条并单独清空', { skip: skipWithoutPlaywright() }, async () => {
  const local = compactContract({
    fields: [
      { path: 'videos', bindingKind: 'list', target: 'list', valueTypes: ['array'], locations: [{ nodeId: 'list-1', scope: 'page', end: 'pc' }] },
      { path: 'videos.*.title', bindingKind: 'field', target: 'text', valueTypes: ['string'] },
    ],
  }, { obligations: [{ status: 'determined', kind: 'video-link', subject: { id: 'list-1', scope: 'page' }, contract: { path: 'link' } }] });
  const data = { videos: [{ title: '开幕', link: 'https://example.test/a' }, { title: '复盘', link: 'https://example.test/b' }] };
  const root = mkdtempSync(join(ensureTmpDir(), 'w4-video-'));
  mkdirSync(join(root, 'page/js'), { recursive: true });
  const html = '<!doctype html><html><body><div data-device="pc"><section id="s" class="is-current" data-screen="1"><output id="name"></output></section></div><script src="js/config.js"></script><script src="js/main.js" defer></script></body></html>';
  const runtime = '(()=>{const config=window.OnePageConfig;if(!config.dataUrl)return;fetch(config.dataUrl).then(r=>r.json()).then(data=>{document.getElementById("name").textContent=data.videos.map(row=>row.link||"").join(",");document.documentElement.dataset.dataState="ready"})})();';
  const config = 'window.OnePageConfig = {"language":"zh-CN","links":{},"languageUrls":{},"social":{},"dataUrl":null,"bindings":{},"actions":{}};';
  writeFileSync(join(root, 'page/cn.html'), html);
  writeFileSync(join(root, 'page/js/main.js'), runtime);
  writeFileSync(join(root, 'page/js/config.js'), config);
  const files = Object.fromEntries(['cn.html', 'js/main.js', 'js/config.js'].map((path) => {
    const bytes = readFileSync(join(root, 'page', path));
    return ['page/' + path, { bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }];
  }));
  const accepted = { binding: { language: 'cn', fingerprint: 'a'.repeat(64), pageVersion: 'p', checkVersion: 'c', checkDigest: 'd', scopeVersion: 's', stage: 'C3', files }, page: { b3: { version: 'b3', digest: 'x' }, scopeVersion: 's', nodes: [{ end: 'pc', role: 'sec', domId: 's', nodeId: '1', module: '1' }], tabBindings: [] }, fingerprint: 'a'.repeat(64), localeReview: { languages: ['cn'], guide: { cn: { missingTranslations: [], missingImages: [], adjustments: [], translationWarnings: [] } } } };
  const preview = await servePreview({ pagePack: root, debugContract: local, debugSamples: [{ id: 'success-full', testData: true, state: 'success', label: '满数据', data }] }, accepted);
  let browser;
  try {
    ({ browser } = await launchChromium());
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(preview.url);
    await page.locator('#product[data-locale-state=ready]').waitFor();
    await page.locator('#states').selectOption('sample-0', { force: true });
    await page.locator('#product[data-locale-state=ready]').waitFor();
    await page.locator('#more-trigger').click();
    await page.locator('#debug-data').click();
    await page.locator('[data-debug-tab="all"]').click();
    const cards = page.locator('[data-list-rows="videos"] details');
    assert.equal(await cards.count(), 2);
    assert.equal(await cards.nth(0).locator('[data-link="link"]').count(), 1);
    assert.equal(await cards.nth(1).locator('[data-link="link"]').count(), 1);
    await cards.nth(0).locator('[data-link="link"]').fill('https://example.test/new');
    await page.locator('#apply-debug').click();
    await page.frameLocator('#product').locator('#name', { hasText: 'https://example.test/new' }).waitFor();
    let applied = await page.frameLocator('#product').locator('html').evaluate(async () => (await fetch(window.OnePageConfig.dataUrl)).json());
    assert.equal(applied.videos[0].link, 'https://example.test/new');
    assert.equal(applied.videos[1].link, 'https://example.test/b');
    await cards.nth(0).locator('button', { hasText: '清空' }).click();
    await page.locator('#apply-debug').click();
    await page.frameLocator('#product').locator('#name', { hasText: 'https://example.test/b' }).waitFor();
    applied = await page.frameLocator('#product').locator('html').evaluate(async () => (await fetch(window.OnePageConfig.dataUrl)).json());
    assert.equal(applied.videos[0].link, null);
    assert.equal(applied.videos[1].link, 'https://example.test/b');
  } finally {
    await browser?.close();
    await preview.close();
    rmSync(root, { recursive: true, force: true });
  }
});
