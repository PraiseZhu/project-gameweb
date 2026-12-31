import assert from 'node:assert/strict';
import { combineSkip, skipWithoutLocalFixtures, skipWithoutPlaywright } from './helpers/env.mjs';
import test from 'node:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { railControlGroups, tightHorizontalGroup } from '../src/rail-groups.mjs';
import { panelScalarFields, validateDraft } from '../src/debug-data.mjs';
import { readRailGroups } from '../src/c-check/browser-audit.mjs';
import { viewportWidthLimits } from '../qa-shell/qa-chrome.mjs';
import { armScreenPaint, attachImageEditor } from '../qa-shell/qa-visual.mjs';
import { servePreview, startPreview } from '../src/d-preview.mjs';
import { runtime } from '../src/c-page-runtime.mjs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
const box = (x, y, w, h) => ({ x, y, w, h });

test('左右两个独立水平组不会并成一组', () => {
  const nodes = [
    { id: 'sec', role: 'sec', scope: 'page', box: { w: 750, h: 1600 }, pageBox: box(0, 0, 750, 1600) },
    { id: 'rail', role: 'fix', scope: 'page', parentId: 'sec', pageBox: box(0, 0, 750, 80) },
    { id: 'wrap', scope: 'page', parentId: 'rail', pageBox: box(0, 0, 750, 80), layout: { layoutMode: 'HORIZONTAL' } },
    { id: 'left', scope: 'page', parentId: 'wrap', pageBox: box(16, 10, 180, 40), layout: { layoutMode: 'HORIZONTAL', layoutWrap: 'NO_WRAP' } },
    { id: 'right', scope: 'page', parentId: 'wrap', pageBox: box(520, 10, 180, 40), layout: { layoutMode: 'HORIZONTAL' } },
    { id: 'a', role: 'btn', scope: 'page', parentId: 'left', ancestorIds: ['rail', 'wrap', 'left'], pageBox: box(16, 10, 40, 40) },
    { id: 'b', role: 'btn', scope: 'page', parentId: 'left', ancestorIds: ['rail', 'wrap', 'left'], pageBox: box(70, 10, 40, 40) },
    { id: 'c', role: 'btn', scope: 'page', parentId: 'right', ancestorIds: ['rail', 'wrap', 'right'], pageBox: box(520, 10, 40, 40) },
    { id: 'd', role: 'btn', scope: 'page', parentId: 'right', ancestorIds: ['rail', 'wrap', 'right'], pageBox: box(580, 10, 40, 40) },
  ];
  assert.equal(tightHorizontalGroup(nodes[5], nodes[1], nodes).id, 'left');
  assert.equal(tightHorizontalGroup(nodes[7], nodes[1], nodes).id, 'right');
  const groups = railControlGroups({ nodes }, 'mobile');
  assert.deepEqual(groups.map((group) => group.groupId).sort(), ['left', 'right']);
});

test('整组平移但间距不变时栏边距检查会拒绝', { skip: skipWithoutPlaywright() }, async () => {
  const { browser } = await launchChromium(repoRoot, { headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 375, height: 812 } });
    await page.setContent('<div id="rail" style="position:relative;width:375px;height:80px"><button id="a" style="position:absolute;left:10px;width:40px;height:40px">甲</button><button id="b" style="position:absolute;left:60px;width:40px;height:40px">乙</button></div>');
    const plan = [{ groupId: 'g', railDomId: 'rail', members: [{ domId: 'a', gap: 0 }, { domId: 'b', gap: 20 }], quadrant: 'start', edge: 10, edgeRight: 0, span: 90 }];
    await page.evaluate(() => { for (const id of ['a', 'b']) document.getElementById(id).style.left = (parseFloat(document.getElementById(id).style.left) + 30) + 'px'; });
    const shifted = await page.evaluate(readRailGroups, plan);
    assert.ok(shifted.problems.some((item) => item.startsWith('rail-edge:')), shifted.problems.join('，'));
    await page.evaluate(() => { document.getElementById('a').style.left = '10px'; document.getElementById('b').style.left = '80px'; });
    const gapped = await page.evaluate(readRailGroups, plan);
    assert.ok(gapped.problems.some((item) => item.startsWith('rail-gap:')), gapped.problems.join('，'));
  } finally { await browser.close(); }
});

test('紧凑的两个按钮仍算同一组', () => {
  const nodes = [
    { id: 'sec', role: 'sec', scope: 'page', box: { w: 750, h: 1600 }, pageBox: box(0, 0, 750, 1600) },
    { id: 'rail', role: 'fix', scope: 'page', parentId: 'sec', pageBox: box(0, 0, 750, 80) },
    { id: 'pair', scope: 'page', parentId: 'rail', pageBox: box(20, 8, 120, 40), layout: { layoutMode: 'HORIZONTAL' } },
    { id: 'a', role: 'btn', scope: 'page', parentId: 'pair', ancestorIds: ['rail', 'pair'], pageBox: box(20, 8, 40, 40) },
    { id: 'b', role: 'btn', scope: 'page', parentId: 'pair', ancestorIds: ['rail', 'pair'], pageBox: box(80, 8, 40, 40) },
  ];
  assert.equal(tightHorizontalGroup(nodes[3], nodes[1], nodes).id, 'pair');
  assert.equal(railControlGroups({ nodes }, 'mobile')[0].members.length, 2);
});

test('视口宽度按端放开到 320 和 4096', () => {
  assert.deepEqual(viewportWidthLimits(['pc', 'mobile']), [320, 4096]);
  assert.deepEqual(viewportWidthLimits(['mobile']), [320, 1024]);
  assert.deepEqual(viewportWidthLimits(['pc']), [1025, 4096]);
});

test('已确认的线下赛标量会进入调试契约', { skip: skipWithoutLocalFixtures('runs/2026-12-03-FMGPo4jD-1429-3019-798d5989/b3.r5/production') }, () => {
  const run = join(repoRoot, 'runs/2026-12-03-FMGPo4jD-1429-3019-798d5989');
  const obligations = JSON.parse(readFileSync(join(run, 'b3.r5/production/obligations.json'), 'utf8'));
  const inventories = {
    pc: JSON.parse(readFileSync(join(run, 'b3.r5/production/inventory-pc.json'), 'utf8')).inventory,
    mobile: JSON.parse(readFileSync(join(run, 'b3.r5/production/inventory-mobile.json'), 'utf8')).inventory,
  };
  const fields = panelScalarFields(obligations, inventories);
  const offline = fields.filter((field) => field.path.startsWith('bracket.offline.'));
  const online = fields.filter((field) => field.path.startsWith('bracket.online.'));
  assert.equal(offline.length, 13);
  assert.equal(online.length, 28);
  assert.ok(offline.every((field) => field.locations.some((item) => item.screenId && item.name.startsWith('线下赛'))));
  assert.ok(online.every((field) => field.locations.some((item) => item.screenId && item.name.startsWith('线上赛'))));
});

test('图片地址只接受空、普通外链和本会话上传路径', () => {
  const contract = { fields: [{ path: 'avatar', kind: 'field', target: 'image', types: ['string'], tokens: ['avatar'] }], links: [] };
  assert.equal(validateDraft(contract, { base: 'real', values: { avatar: null } }, {}).ok, true);
  assert.equal(validateDraft(contract, { base: 'real', values: { avatar: 'https://example.test/a.png' } }, {}).ok, true);
  assert.equal(validateDraft(contract, { base: 'real', values: { avatar: '/qa-preview/debug-image/' + 'a'.repeat(32) + '.png' } }, {}).ok, true);
  assert.equal(validateDraft(contract, { base: 'real', values: { avatar: 'https://example.test/qa-preview/debug-image/' + 'a'.repeat(32) + '.png' } }, {}).ok, true);
  assert.equal(validateDraft(contract, { base: 'real', values: { avatar: 'assets/sample.webp' } }, { avatar: 'assets/sample.webp' }).ok, true);
  assert.equal(validateDraft(contract, { base: 'real', values: { avatar: 'assets/other.webp' } }, { avatar: 'assets/sample.webp' }).ok, false);
  assert.equal(validateDraft(contract, { base: 'real', values: { avatar: 'not-a-url' } }, {}).ok, false);
});

test('上传只认本会话，坏图和超限会被拒绝', { skip: skipWithoutLocalFixtures('runs/2026-12-03-FMGPo4jD-1429-3019-798d5989/c2gen/c2.r31'), timeout: 60000 }, async () => {
  const preview = await servePreview({ pagePack: join(repoRoot, 'runs/2026-12-03-FMGPo4jD-1429-3019-798d5989/c2gen/c2.r31'), debugContract: { fields: [{ path: 'avatar', kind: 'field', target: 'image', types: ['string'], tokens: ['avatar'] }] }, debugSamples: [] }, {
    binding: { language: 'cn', fingerprint: 'c'.repeat(64), pageVersion: 'p', checkVersion: 'c', checkDigest: 'd', scopeVersion: 's', stage: 'C3', files: {} },
    page: { b3: { version: 'b3', digest: 'x' }, scopeVersion: 's', nodes: [], tabBindings: [] },
    fingerprint: 'c'.repeat(64),
    localeReview: { languages: ['cn'], guide: { cn: { missingTranslations: [], missingImages: [], adjustments: [], translationWarnings: [] } } },
  });
  try {
    const origin = new URL(preview.url).origin;
    const first = await fetch(preview.url);
    const cookie = (first.headers.get('set-cookie') ?? '').split(';')[0];
    assert.match(cookie, /^onepage-qa=[a-f0-9]{64}$/);
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mP8z8BQz0AEYBxVSF+FABJADveWkH6oAAAAAElFTkSuQmCC', 'base64');
    const posted = await fetch(origin + '/qa-preview/debug-image', { method: 'POST', headers: { cookie, origin, 'content-type': 'application/octet-stream' }, body: png });
    assert.equal(posted.status, 200);
    const saved = await posted.json();
    assert.match(saved.url, new RegExp('^' + origin + '/qa-preview/debug-image/[a-f0-9]{32}\\.png$'));
    const id = saved.url.split('/').at(-1);
    assert.equal((await fetch(saved.url, { headers: { cookie } })).status, 200);
    assert.equal((await fetch(saved.url)).status, 404);
    const other = await fetch(preview.url);
    const otherCookie = (other.headers.get('set-cookie') ?? '').split(';')[0];
    assert.equal((await fetch(saved.url, { headers: { cookie: otherCookie } })).status, 404);
    assert.equal((await fetch(origin + '/qa-preview/debug-image', { method: 'POST', headers: { cookie, origin }, body: Buffer.from('not-an-image') })).status, 415);
    const broken = Buffer.concat([png.subarray(0, 20), Buffer.alloc(32)]);
    assert.equal((await fetch(origin + '/qa-preview/debug-image', { method: 'POST', headers: { cookie, origin }, body: broken })).status, 400);
    assert.equal(id.length > 0, true);
  } finally { await preview.close(); }
});

function latestOfficialCheck() {
  const run = join(repoRoot, 'runs/2026-12-03-FMGPo4jD-1429-3019-798d5989');
  const round = readdirSync(run).filter((name) => /^c3-w2-official-r\d+$/.test(name)).sort((left, right) => Number(left.slice(16)) - Number(right.slice(16))).at(-1);
  const dir = readdirSync(join(run, round)).find((name) => name.startsWith('c3-check-'));
  const stage = JSON.parse(readFileSync(join(run, round, dir, 'stage-record.json'), 'utf8'));
  const pageVersion = stage.inputs[0].version;
  const pageRound = readdirSync(join(run, 'c2gen')).filter((name) => /^c2\.r\d+$/.test(name)).find((name) => JSON.parse(readFileSync(join(run, 'c2gen', name, 'stage-record.json'), 'utf8')).output.version === pageVersion);
  return { check: join(run, round, dir, 'stage-record.json'), checkVersion: stage.output.version, pagePack: join(run, 'c2gen', pageRound), pageVersion };
}

test('真实预览壳能打开画布直编，第 4 屏能看到线下赛', { skip: combineSkip(skipWithoutPlaywright(), skipWithoutLocalFixtures('runs/2026-12-03-FMGPo4jD-1429-3019-798d5989/b3.r5', '_tmp/w2p6/consumer.json')), timeout: 180000 }, async () => {
  const run = join(repoRoot, 'runs/2026-12-03-FMGPo4jD-1429-3019-798d5989');
  const signed = latestOfficialCheck();
  const preview = await startPreview({
    pagePack: signed.pagePack,
    pageVersion: signed.pageVersion,
    check: signed.check,
    checkVersion: signed.checkVersion,
    scopeVersion: 'a3eb375bfa5c8abeaa8121b6c88ec3f2ed2a4b44022a48ed12214820b2aa6a3f',
    handoffPack: join(run, 'b3.r5'),
    handoffVersion: '17e3a4d3a486360314fa1a4f754fda81790e8f358786dcc4e3c9a35c3e00f54a',
    consumerContract: join(repoRoot, '_tmp/w2p6/consumer.json'),
    assetsPack: join(run, 'c1.r5-official'),
    assetsVersion: 'f02de9c4976636b246b80d614bbe3c02dbe7de2b4f08f3a6d3f3869ec5d867f1',
  });
  const { browser } = await launchChromium(repoRoot, { headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(preview.url);
    await page.locator('#product[data-locale-state=ready]').waitFor();
    assert.equal(await page.locator('#visual-edit').count(), 1);
    assert.ok(await page.locator('input[type=file]').count() >= 1);
 page.locator('#screen-trigger').click();
 page.locator('#screens button').click();
    await page.locator('#more-trigger').click();
    await page.locator('#debug-data').click();
    await page.locator('[data-debug-tab="screen"]').click();
    await page.locator('#debug-body').getByText('线下赛').first().waitFor();
    const body = await page.locator('#debug-body').innerText();
    assert.equal(body.split('线下赛').length - 1, 13);
    assert.equal(body.split('线上赛').length - 1, 28);
    await page.locator('[data-debug-tab="all"]').click();
    for (const path of ['videos', 'featuredPlayers']) {
      await page.locator('[data-list-count="' + path + '"]').locator('xpath=ancestor::section[1]').locator('button', { hasText: '+' }).click();
    }
    const ratios = await page.locator('.image-card').evaluateAll((nodes) => nodes.map((node) => ({ path: node.previousElementSibling?.dataset?.path || '', ratio: Number(node.dataset.ratio) })));
    const cover = ratios.find((item) => item.path === 'videos.*.cover')?.ratio;
    const avatar = ratios.find((item) => item.path === 'featuredPlayers.*.avatar')?.ratio;
    assert.ok(cover > 1.4, JSON.stringify(ratios.slice(0, 6)));
    assert.ok(avatar > 0 && avatar < 1, JSON.stringify(ratios.slice(0, 6)));
    await page.locator('#more-trigger').click();
    await page.locator('#visual-edit').click();
    await page.locator('#canvas .visual-hit[data-path="bracket.online.sf.s1"][data-kind="text"]').first().evaluate((node) => node.click());
    await page.locator('.visual-editor').waitFor({ state: 'visible' });
    await page.frameLocator('#product').locator('[data-field-key="bracket.online.sf.s1"]').filter({ visible: true }).first().evaluate((node) => { node.textContent = '直编甲'; });
    await page.locator('.visual-editor button', { hasText: '取消' }).click();
    await page.locator('.visual-editor').waitFor({ state: 'hidden' });
    assert.notEqual(await page.frameLocator('#product').locator('[data-field-key="bracket.online.sf.s1"]').filter({ visible: true }).first().innerText(), '直编甲');
 page.locator('#screen-trigger').click();
 page.locator('#screens button').click();
    await page.waitForFunction(() => {
      const screen = document.getElementById('product').contentDocument?.querySelector('[data-screen].is-current');
      return screen?.dataset.screen === '6' && Number(getComputedStyle(screen).opacity) > 0.98 && document.querySelector('#canvas .visual-hit[data-kind="image"]');
    });
    const imageHits = await page.locator('#canvas .visual-hit').evaluateAll((nodes) => nodes.map((node) => node.dataset.kind + ':' + node.dataset.path));
    const visibleFields = await page.locator('#product').evaluate((frame) => {
      const screen = frame.contentDocument.querySelector('[data-screen].is-current');
      const sample = [...screen.querySelectorAll('[data-field-key]')].find((node) => node.getClientRects().length);
      return { screen: screen?.dataset.screen, opacity: getComputedStyle(screen).opacity, hidden: Boolean(sample?.closest('[hidden], [inert], [aria-hidden="true"]')), visible: sample?.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) };
    });
    assert.ok(imageHits.some((item) => item.startsWith('image:')), JSON.stringify({ imageHits, visibleFields }));
    await page.waitForFunction(() => {
      const screen = document.getElementById('product').contentDocument?.querySelector('[data-screen].is-current');
      const hit = document.querySelector('#canvas .visual-hit[data-kind="image"]');
      if (!(screen && Number(getComputedStyle(screen).opacity) > 0.98 && hit)) return false;
      if (!hit.dataset.opened) { hit.dataset.opened = '1'; hit.click(); }
      const editor = document.querySelector('.visual-editor');
      return editor?.querySelector('input[type=file]') && [...editor.querySelectorAll('button')].some((node) => node.textContent === '换图' && !node.hidden);
    });
    await page.evaluate(() => [...document.querySelectorAll('.visual-editor button')].find((node) => node.textContent.includes('取消') && !node.textContent.includes('确认'))?.click());
    await page.waitForFunction(() => document.querySelector('.visual-editor').hidden);
    await page.locator('#tile').click();
    await page.locator('.qa-view iframe').waitFor();
    await page.waitForFunction(() => document.querySelector('.qa-view .visual-layer') && document.querySelector('#canvas .visual-layer .visual-hit'));
    assert.ok(await page.locator('#canvas .visual-layer').count() >= 1);
    assert.ok(await page.locator('.qa-view .visual-layer').count() >= 1);
    await page.locator('#tile').click();
    assert.equal(await page.locator('.qa-view .visual-layer').count(), 0);
 page.locator('#screen-trigger').click();
 page.locator('#screens button').click();
    await page.waitForFunction(() => document.getElementById('product').contentDocument?.querySelector('[data-screen].is-current')?.dataset.screen === '1');
    await page.waitForFunction(() => ![...document.querySelectorAll('#canvas .visual-hit')].some((node) => node.dataset.path?.includes('featuredPlayers')));
 page.locator('#screen-trigger').click();
 page.locator('#screens button').click();
    await page.waitForFunction(() => [...document.querySelectorAll('#canvas .visual-hit')].some((node) => node.dataset.path?.includes('featuredPlayers')));
    const players = await page.locator('#canvas .visual-hit').evaluateAll((nodes) => nodes.map((node) => node.dataset.path));
    assert.ok(players.every((path) => path.includes('featuredPlayers')));
    assert.ok(!players.some((path) => path.includes('videos') || path.includes('bracket')));
 page.locator('#screen-trigger').click();
 page.locator('#screens button').click();
    await page.waitForFunction(() => document.getElementById('product').contentDocument?.querySelector('[data-screen].is-current')?.dataset.screen === '6');
    await page.waitForFunction(() => ![...document.querySelectorAll('#canvas .visual-hit')].some((node) => node.dataset.path?.includes('featuredPlayers') || node.dataset.path?.includes('bracket')));
    const videos = await page.locator('#canvas .visual-hit').evaluateAll((nodes) => nodes.map((node) => node.dataset.path));
    assert.ok(videos.every((path) => !path.includes('featuredPlayers')));
    await page.locator('#tile').click();
    await page.locator('.qa-view iframe').waitFor();
 page.locator('#screen-trigger').click();
 page.locator('#screens button').click();
    await page.waitForFunction(() => [...document.querySelectorAll('#canvas .visual-hit')].every((node) => node.dataset.path?.includes('featuredPlayers')) && document.querySelector('.qa-view .visual-hit'));
  } finally {
    await browser.close();
    await preview.close();
  }
});

test('跨过 1024 像素切换端时不重载页面', { skip: skipWithoutPlaywright(), timeout: 60000 }, async () => {
  const { browser } = await launchChromium(repoRoot, { headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.setContent('<div data-device="pc"><section data-screen="2" id="pc"></section></div><div data-device="mobile" hidden><section data-screen="2" id="mo"></section></div><script>window.OnePageConfig={language:"zh-CN",actions:{},bindings:{}};(' + runtime.toString() + ')();document.documentElement.dataset.live="1";</script>');
    await page.waitForFunction(() => document.querySelector('[data-device="pc"]:not([hidden])'));
    await page.setViewportSize({ width: 600, height: 900 });
    await page.waitForFunction(() => document.querySelector('[data-device="mobile"]:not([hidden])'));
    assert.equal(await page.evaluate(() => document.documentElement.dataset.live), '1');
    assert.equal(await page.evaluate(() => document.querySelector('[data-device="mobile"] [data-screen="2"]').id), 'mo');
  } finally { await browser.close(); }
});

test('高刷屏转场超过 60 帧后直编层仍会重画', { skip: combineSkip(skipWithoutPlaywright(), skipWithoutLocalFixtures('runs/2026-12-03-FMGPo4jD-1429-3019-798d5989/b3.r5', '_tmp/w2p6/consumer.json')) }, async () => {
  const { browser } = await launchChromium(repoRoot, { headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent('<section id="s" class="is-current" data-screen="6" style="transition:opacity 400ms linear;opacity:.2"></section><div id="layer"></div>');
    const result = await page.evaluate((source) => new Promise((resolve) => {
      const arm = new Function('return (' + source + ')')();
      const screen = document.getElementById('s');
      const layer = document.getElementById('layer');
      let frames = 0;
      requestAnimationFrame = () => { frames += 1; return 0; };
      const entry = {};
      const delays = [];
      const realTimeout = setTimeout;
      setTimeout = (fn, ms, ...rest) => { delays.push(ms); return realTimeout(fn, ms, ...rest); };
      let paints = 0;
      arm(entry, screen, () => { paints += 1; layer.textContent = 'ready'; });
      arm(entry, screen, () => { paints += 1; layer.textContent = 'ready'; });
      for (let i = 0; i < 70; i += 1) requestAnimationFrame(() => {});
      const early = layer.textContent;
      screen.style.opacity = '1';
      screen.dispatchEvent(new TransitionEvent('transitionend', { propertyName: 'opacity' }));
      const afterEnd = { paints, text: layer.textContent, delay: delays.at(-1) };
      layer.textContent = '';
      paints = 0;
      arm(entry, screen, () => { paints += 1; layer.textContent = 'ready'; });
      screen.style.opacity = '.2';
      realTimeout(() => {
        screen.style.opacity = '1';
        resolve({ frames, early, afterEnd, paints, text: layer.textContent, delay: delays.at(-1) });
      }, 520);
    }), armScreenPaint.toString());
    assert.ok(result.frames > 60);
    assert.equal(result.early, '');
    assert.equal(result.afterEnd.paints, 1);
    assert.equal(result.afterEnd.text, 'ready');
    assert.ok(result.afterEnd.delay >= 480 && result.afterEnd.delay <= 500);
    assert.equal(result.paints, 1);
    assert.equal(result.text, 'ready');
  } finally { await browser.close(); }
});

function signedPreview() {
  const run = join(repoRoot, 'runs/2026-12-03-FMGPo4jD-1429-3019-798d5989');
  const signed = latestOfficialCheck();
  return startPreview({
    pagePack: signed.pagePack,
    pageVersion: signed.pageVersion,
    check: signed.check,
    checkVersion: signed.checkVersion,
    scopeVersion: 'a3eb375bfa5c8abeaa8121b6c88ec3f2ed2a4b44022a48ed12214820b2aa6a3f',
    handoffPack: join(run, 'b3.r5'),
    handoffVersion: '17e3a4d3a486360314fa1a4f754fda81790e8f358786dcc4e3c9a35c3e00f54a',
    consumerContract: join(repoRoot, '_tmp/w2p6/consumer.json'),
    assetsPack: join(run, 'c1.r5-official'),
    assetsVersion: 'f02de9c4976636b246b80d614bbe3c02dbe7de2b4f08f3a6d3f3869ec5d867f1',
  });
}

test('Gate 2 预览壳角标、直编点击、裁切和上传开关', { skip: combineSkip(skipWithoutPlaywright(), skipWithoutLocalFixtures('runs/2026-12-03-FMGPo4jD-1429-3019-798d5989/b3.r5', '_tmp/w2p6/consumer.json', '_tmp/w7-quadrant.png')), timeout: 240000 }, async () => {
  const preview = await signedPreview();
  const { browser } = await launchChromium(repoRoot, { headless: true });
  const quadrant = join(repoRoot, '_tmp/w7-quadrant.png');
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(preview.url + '#w=600&h=800&tile=1');
    await page.locator('#product[data-locale-state=ready]').waitFor();
    await page.locator('.qa-view iframe').waitFor();
    await page.waitForFunction(() => {
      const peer = document.querySelector('.qa-view iframe');
      return peer?.contentWindow?.innerWidth > 1024 && document.querySelector('.qa-primary .end-badge')?.textContent === 'Mobile' && document.querySelector('.qa-view .end-badge')?.textContent === 'PC';
    });
    await page.locator('#viewport-tune-trigger').click();
    await page.locator('#viewport-width').fill('1440');
    await page.locator('#viewport-width').blur();
    await page.waitForFunction(() => {
      const peer = document.querySelector('.qa-view iframe');
      return peer?.contentWindow?.innerWidth <= 1024 && document.querySelector('.qa-view .end-badge')?.textContent === 'Mobile';
    });
    await page.locator('#viewport-width').fill('600');
    await page.locator('#viewport-width').blur();
    await page.waitForFunction(() => document.querySelector('.qa-view .end-badge')?.textContent === 'PC');

    await page.locator('#viewport-width').fill('1440');
    await page.locator('#viewport-width').blur();
    await page.locator('#viewport-tune-trigger').click();
 page.locator('#screen-trigger').click();
 page.locator('#screens button').click();
    await page.waitForFunction(() => document.getElementById('product').contentDocument?.querySelector('[data-device]:not([hidden]) [data-screen].is-current')?.dataset.screen === '4');
    await page.locator('#more-trigger').click();
    await page.locator('#visual-edit').click();
    await page.frameLocator('#product').locator('[data-device]:not([hidden]) [data-screen].is-current [role="tab"][data-tab-variant="线下赛"]:visible').click();
    try {
      await page.waitForFunction(() => {
        const paths = [...document.querySelectorAll('#canvas .visual-hit')].map((node) => node.dataset.path);
        const offline = paths.filter((path) => path?.startsWith('bracket.offline'));
        return offline.length === 13 && !paths.some((path) => path?.startsWith('bracket.online'));
      });
    } catch (error) {
      const paths = await page.evaluate(() => [...document.querySelectorAll('#canvas .visual-hit')].map((node) => node.dataset.path));
      assert.fail(JSON.stringify(paths) + ' ' + error.message);
    }
    await page.locator('#canvas .visual-hit[data-path^="bracket.offline"]').first().click();
    await page.locator('#product').evaluate((frame) => { frame.contentDocument.querySelector('[contenteditable]').textContent = '直编离线甲'; });
    await page.locator('.visual-editor button[type=submit]').click();
    await page.locator('#product[data-locale-state=ready]').waitFor();
    await page.waitForFunction(() => document.querySelector('#states')?.value === 'debug');
 page.locator('#screen-trigger').click();
 page.locator('#screens button').click();
    await page.frameLocator('#product').locator('[data-device]:not([hidden]) [data-screen].is-current [role="tab"][data-tab-variant="线下赛"]:visible').click();
    await page.frameLocator('#product').locator('[data-device]:not([hidden])').getByText('直编离线甲', { exact: true }).first().waitFor();

    await page.goto(preview.url);
    await page.locator('#product[data-locale-state=ready]').waitFor();
 page.locator('#screen-trigger').click();
 page.locator('#screens button').click();
    await page.waitForFunction(() => document.getElementById('product').contentDocument?.querySelector('[data-device]:not([hidden]) [data-screen].is-current')?.dataset.screen === '5');
    await page.locator('#more-trigger').click();
    await page.locator('#visual-edit').click();
    await page.locator('#canvas .visual-hit[data-kind="list"][data-path="featuredPlayers"]').click();
    await page.locator('.visual-editor button', { hasText: '新增第 1 条并编辑' }).click();
    await page.locator('.visual-editor > input[type=text]').fill('直编新选手');
    await page.locator('.visual-editor button[type=submit]').click();
    await page.locator('#product[data-locale-state=ready]').waitFor();
    await page.frameLocator('#product').locator('[data-device]:not([hidden])').getByText('直编新选手', { exact: true }).first().waitFor();

    await page.goto(preview.url);
    await page.locator('#product[data-locale-state=ready]').waitFor();
 page.locator('#screen-trigger').click();
 page.locator('#screens button').click();
    await page.waitForFunction(() => document.getElementById('product').contentDocument?.querySelector('[data-device]:not([hidden]) [data-screen].is-current')?.dataset.screen === '5');
    await page.locator('#more-trigger').click();
    await page.locator('#visual-edit').click();
    await page.locator('#canvas .visual-hit[data-kind="image"][data-path$=".avatar"]').first().click();
    await page.locator('.visual-editor input[type=file]').setInputFiles(quadrant);
    await page.locator('.visual-crop-stage canvas').waitFor();
    const covered = await page.locator('.visual-crop-stage canvas').evaluate((canvas) => {
      const ctx = canvas.getContext('2d');
      const points = [[1, 1], [canvas.width - 2, 1], [1, canvas.height - 2], [canvas.width - 2, canvas.height - 2], [canvas.width / 2, canvas.height / 2]];
      return points.every(([x, y]) => ctx.getImageData(x, y, 1, 1).data[3] === 255);
    });
    assert.equal(covered, true);
    await page.locator('.visual-editor input[type=range]').fill('200');
    const crop = await page.locator('.visual-crop-stage').boundingBox();
    await page.mouse.move(crop.x + crop.width / 2, crop.y + crop.height / 2);
    await page.mouse.down();
    await page.mouse.move(crop.x + crop.width / 2 + 240, crop.y + crop.height / 2 + 240, { steps: 4 });
    await page.mouse.up();
    await page.locator('.visual-editor button', { hasText: '确认裁切' }).click();
    await page.locator('#product[data-locale-state=ready]').waitFor();
    const avatar = await page.waitForFunction(() => {
      const img = [...document.getElementById('product').contentDocument.images].find((node) => node.currentSrc.includes('/qa-preview/debug-image/'));
      return img?.currentSrc || null;
    });
    const avatarUrl = await avatar.jsonValue();
    const avatarColor = await page.evaluate(async (url) => {
      const img = new Image();
      img.src = url;
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0);
      return [...ctx.getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data];
    }, avatarUrl);
    assert.ok(avatarColor[0] > 200 && avatarColor[1] < 40 && avatarColor[2] < 40, JSON.stringify(avatarColor));
 page.locator('#screen-trigger').click();
 page.locator('#screens button').click();
    await page.locator('#canvas .visual-hit[data-kind="image"][data-path$=".avatar"]').first().click();
    await page.locator('.visual-editor button', { hasText: '恢复原图' }).click();
    await page.locator('#product[data-locale-state=ready]').waitFor();
    await page.waitForFunction(() => ![...document.getElementById('product').contentDocument.images].some((node) => node.currentSrc.includes('/qa-preview/debug-image/')));

 page.locator('#screen-trigger').click();
 page.locator('#screens button').click();
    await page.locator('#more-trigger').click();
    await page.locator('#debug-data').click();
    await page.locator('[data-debug-tab="all"]').click();
    await page.locator('[data-list-count="videos"]').locator('xpath=ancestor::section[1]').locator('button', { hasText: '+' }).click();
    await page.locator('input[data-path="videos.*.cover"] + .image-card input[type=file]').first().setInputFiles(quadrant);
    await page.waitForFunction(() => document.querySelector('.visual-crop-stage:not([hidden])') || [...document.querySelectorAll('input[data-path="videos.*.cover"] + .image-card canvas')].some((node) => !node.closest('[hidden]') && !node.hidden));
    const onPage = await page.locator('.visual-crop-stage:visible').count();
    const canvas = page.locator(onPage ? '.visual-crop-stage' : 'input[data-path="videos.*.cover"] + .image-card canvas').first();
    await canvas.waitFor();
    await page.locator(onPage ? '.visual-toolbar input[type=range]' : 'input[data-path="videos.*.cover"] + .image-card input[type=range]').first().fill('200');
    const coverBox = await canvas.boundingBox();
    await page.mouse.move(coverBox.x + coverBox.width / 2, coverBox.y + coverBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(coverBox.x + coverBox.width, coverBox.y + coverBox.height, { steps: 4 });
    await page.mouse.up();
    await page.locator(onPage ? '.visual-toolbar button' : 'input[data-path="videos.*.cover"] + .image-card button', { hasText: '确认裁切' }).first().click();
    await page.waitForFunction(() => [...document.querySelectorAll('input[data-path="videos.*.cover"]')].some((node) => node.value.includes('/qa-preview/debug-image/')));
    const coverUrl = await page.locator('input[data-path="videos.*.cover"]').evaluateAll((nodes) => nodes.map((node) => node.value).find((value) => value.includes('/qa-preview/debug-image/')));
    const coverColor = await page.evaluate(async (url) => {
      const img = new Image();
      img.src = url;
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0);
      return [...ctx.getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data];
    }, coverUrl);
    const coverDistance = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0]].map((color) => Math.abs(color[0] - coverColor[0]) + Math.abs(color[1] - coverColor[1]) + Math.abs(color[2] - coverColor[2]));
    assert.ok(Math.min(...coverDistance) < 80, JSON.stringify(coverColor));

    await page.route('**/qa-preview/config.json', async (route) => {
      const response = await route.fetch();
      const json = await response.json();
      json.capabilities = { ...(json.capabilities ?? {}), imageUpload: false };
      await route.fulfill({ json });
    });
    await page.goto(preview.url);
    await page.locator('#product[data-locale-state=ready]').waitFor();
 page.locator('#screen-trigger').click();
 page.locator('#screens button').click();
    await page.locator('#more-trigger').click();
    await page.locator('#visual-edit').click();
    await page.locator('#canvas .visual-hit[data-kind="image"][data-path$=".avatar"]').first().click();
    assert.equal(await page.locator('.visual-editor button:visible', { hasText: '换图' }).count(), 0);
    await page.locator('.visual-editor input[type=url]:visible').waitFor();
  } finally {
    await browser.close();
    await preview.close();
  }
});

test('裁切小距离拖动按画布内部像素跟手', { skip: combineSkip(skipWithoutPlaywright(), skipWithoutLocalFixtures('_tmp/w7-quadrant.png')) }, async () => {
  const { browser } = await launchChromium(repoRoot, { headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 700 } });
    await page.setContent('<input id="source"><style>.crop-panel canvas{width:160px;height:auto}</style>');
    await page.evaluate((source) => {
      const attach = new Function('return (' + source + ')')();
      attach(document.getElementById('source'), { upload: false, ratio: 1, label: '四象限' });
    }, attachImageEditor.toString());
    await page.locator('.image-card input[type=file]').setInputFiles(join(repoRoot, '_tmp/w7-quadrant.png'));
    await page.locator('.crop-panel canvas').waitFor();
    await page.locator('.crop-panel input[type=range]').fill('200');
    const before = await page.locator('.crop-panel canvas').evaluate((canvas) => {
      const y = Math.floor(canvas.height / 4);
      const row = canvas.getContext('2d').getImageData(0, y, canvas.width, 1).data;
      for (let x = 1; x < canvas.width; x += 1) if (row[(x - 1) * 4] > row[(x - 1) * 4 + 1] && row[x * 4] <= row[x * 4 + 1]) return x;
      return -1;
    });
    const box = await page.locator('.crop-panel canvas').boundingBox();
    const drag = 20;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + drag, box.y + box.height / 2, { steps: 2 });
    await page.mouse.up();
    const after = await page.locator('.crop-panel canvas').evaluate((canvas) => {
      const rect = canvas.getBoundingClientRect();
      const y = Math.floor(canvas.height / 4);
      const row = canvas.getContext('2d').getImageData(0, y, canvas.width, 1).data;
      let split = -1;
      for (let x = 1; x < canvas.width; x += 1) if (row[(x - 1) * 4] > row[(x - 1) * 4 + 1] && row[x * 4] <= row[x * 4 + 1]) split = x;
      return { split, scale: rect.width > 0 ? canvas.width / rect.width : 1, width: canvas.width, shown: rect.width };
    });
    const expected = before + drag * after.scale;
    assert.ok(Math.abs(after.split - expected) <= 1, JSON.stringify({ before, after, expected }));
    assert.ok(Math.abs(after.split - (before + drag)) > 4, JSON.stringify({ before, after }));
  } finally { await browser.close(); }
});

test('淡入结束后线下赛会自己重画，清空头像跨屏仍保留', { skip: combineSkip(skipWithoutPlaywright(), skipWithoutLocalFixtures('runs/2026-12-03-FMGPo4jD-1429-3019-798d5989/b3.r5', '_tmp/w2p6/consumer.json', '_tmp/w7-quadrant.png')), timeout: 240000 }, async () => {
  const preview = await signedPreview();
  const { browser } = await launchChromium(repoRoot, { headless: true });
  const drafts = (page) => page.evaluate(() => Object.fromEntries(Object.entries(sessionStorage).filter(([key]) => /^onepage-debug:[0-9a-f]{64}:/.test(key)).map(([key, value]) => [key.split(':').at(-1), JSON.parse(value)])));
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.goto(preview.url);
    await page.locator('#product[data-locale-state=ready]').waitFor();
 page.locator('#screen-trigger').click();
 page.locator('#screens button').click();
    await page.waitForFunction(() => document.getElementById('product').contentDocument?.querySelector('[data-device]:not([hidden]) [data-screen].is-current')?.dataset.screen === '4');
    await page.locator('#more-trigger').click();
    await page.locator('#visual-edit').click();
    await page.frameLocator('#product').locator('[data-device]:not([hidden]) [data-screen].is-current [role="tab"][data-tab-variant="线下赛"]:visible').click();
    await page.waitForFunction(() => {
      const paths = [...document.querySelectorAll('#canvas .visual-hit')].map((node) => node.dataset.path);
      const offline = paths.filter((path) => path?.startsWith('bracket.offline'));
      return offline.length === 13 && !paths.some((path) => path?.startsWith('bracket.online'));
    });

    await page.locator('#states').selectOption('sample-0', { force: true });
    await page.locator('#product[data-locale-state=ready]').waitFor();
 page.locator('#screen-trigger').click();
 page.locator('#screens button').click();
    await page.waitForFunction(() => document.getElementById('product').contentDocument?.querySelector('[data-device]:not([hidden]) [data-screen].is-current')?.dataset.screen === '5');
    if (await page.locator('#visual-edit[aria-pressed="false"]').count()) { await page.locator('#more-trigger').click(); await page.locator('#visual-edit').click(); }
    await page.locator('#canvas .visual-hit[data-kind="image"][data-path$=".avatar"]').first().click();
    await page.locator('.visual-editor input[type=file]').setInputFiles(join(repoRoot, '_tmp/w7-quadrant.png'));
    await page.locator('.visual-editor button', { hasText: '确认裁切' }).click();
    await page.waitForFunction(() => Object.values(sessionStorage).some((value) => String(value).includes('featuredPlayers') && String(value).includes('/qa-preview/debug-image/')));
 page.locator('#screen-trigger').click();
 page.locator('#screens button').click();
    await page.locator('#canvas .visual-hit[data-kind="image"][data-path$=".avatar"]').first().click();
    await page.locator('.visual-editor button', { hasText: '恢复原图' }).waitFor();
    await page.evaluate(() => [...document.querySelectorAll('.visual-editor button')].find((node) => node.textContent === '恢复原图').click());
    await page.waitForFunction(() => Object.entries(sessionStorage).some(([key, value]) => key.endsWith(':main') && key.startsWith('onepage-debug:') && JSON.parse(value).items?.featuredPlayers?.[0]?.avatar === null));
    const restored = await drafts(page);
    assert.equal(restored.main?.items?.featuredPlayers?.[0]?.avatar, null);
    assert.equal(restored.peer?.items?.featuredPlayers?.[0]?.avatar, null);
    await page.locator('#more-trigger').click();
    await page.locator('#debug-data').click();
    await page.locator('[data-list-path="featuredPlayers"][data-leaf="avatar"][data-row="0"]').first().waitFor({ state: 'attached' });
    const flags = await page.locator('[data-list-path="featuredPlayers"][data-leaf="avatar"][data-row="0"]').evaluateAll((nodes) => nodes.map((node) => node.dataset.cleared));
    assert.ok(flags.length > 0 && flags.every((flag) => flag === '1'), JSON.stringify(flags));
 page.locator('#screen-trigger').click();
 page.locator('#screens button').click();
    await page.locator('[data-debug-tab="all"]').click();
    if ((await page.locator('[data-list-count="videos"]').innerText()).trim() === '0') {
      await page.locator('[data-list-count="videos"]').locator('xpath=ancestor::section[1]').locator('button', { hasText: '+' }).click();
    }
    await page.locator('[data-list-path="videos"][data-leaf="cover"][data-row="0"] + .image-card input[type=file]').first().setInputFiles(join(repoRoot, '_tmp/w7-quadrant.png'));
    const inPlaceCrop = page.locator('.visual-crop-stage canvas');
    const cardCrop = page.locator('[data-list-path="videos"][data-leaf="cover"][data-row="0"] + .image-card canvas').first();
    await inPlaceCrop.or(cardCrop).first().waitFor({ state: 'visible' });
    if (await inPlaceCrop.isVisible()) await page.locator('.visual-editor button', { hasText: '确认裁切' }).click();
    else await page.locator('[data-list-path="videos"][data-leaf="cover"][data-row="0"] + .image-card button', { hasText: '确认裁切' }).first().click();
    await page.waitForFunction(() => [...document.querySelectorAll('[data-list-path="videos"][data-leaf="cover"]')].some((node) => node.value.includes('/qa-preview/debug-image/')));
    await page.locator('#apply-debug').click();
    await page.waitForFunction(() => Object.entries(sessionStorage).some(([key, value]) => key.endsWith(':main') && key.startsWith('onepage-debug:') && JSON.parse(value).items?.videos?.[0]?.cover?.includes('/qa-preview/debug-image/') && JSON.parse(value).items?.featuredPlayers?.[0]?.avatar === null));
    const kept = await drafts(page);
    assert.equal(kept.main.items.featuredPlayers[0].avatar, null);
    assert.match(kept.main.items.videos[0].cover, /\/qa-preview\/debug-image\//);
    if (kept.peer) {
      assert.equal(kept.peer.items.featuredPlayers[0].avatar, null);
      assert.match(kept.peer.items.videos[0].cover, /\/qa-preview\/debug-image\//);
    }
  } finally {
    await browser.close();
    await preview.close();
  }
});

test('裁切拖出画面后松手再移向确认不会拖偏', { skip: combineSkip(skipWithoutPlaywright(), skipWithoutLocalFixtures('_tmp/w7-quadrant.png')) }, async () => {
  const { browser } = await launchChromium(repoRoot, { headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
    await page.setContent('<iframe id="product" style="position:fixed;inset:0;width:100%;height:100%;border:0" src="about:blank"></iframe><input id="source"><style>.crop-panel canvas{width:160px;height:auto}.image-card{position:relative;z-index:5;background:#111}</style>');
    await page.evaluate((source) => {
      const attach = new Function('return (' + source + ')')();
      attach(document.getElementById('source'), { upload: true, ratio: 1, label: '四象限' });
      window.__uploaded = null;
      window.fetch = async (_url, init) => {
        window.__uploaded = init.body;
        return new Response(JSON.stringify({ url: location.origin + '/qa-preview/debug-image/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png' }), { status: 200, headers: { 'content-type': 'application/json' } });
      };
    }, attachImageEditor.toString());
    const center = () => page.locator('.crop-panel canvas').evaluate((canvas) => [...canvas.getContext('2d').getImageData(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2), 1, 1).data]);
    await page.locator('.image-card input[type=file]').setInputFiles(join(repoRoot, '_tmp/w7-quadrant.png'));
    await page.locator('.crop-panel input[type=range]').fill('200');
    const before = await center();
    const box = await page.locator('.crop-panel canvas').boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(560, 560, { steps: 6 });
    await page.mouse.up();
    const parked = await center();
    const confirm = await page.locator('.crop-panel button', { hasText: '确认裁切' }).boundingBox();
    await page.mouse.move(confirm.x + confirm.width / 2, confirm.y + confirm.height / 2, { steps: 8 });
    const afterMove = await center();
    await page.locator('.crop-panel button', { hasText: '确认裁切' }).click();
    await page.waitForFunction(() => window.__uploaded instanceof Blob);
    const uploaded = await page.evaluate(async () => {
      const body = window.__uploaded;
      const bitmap = await createImageBitmap(body);
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(bitmap, 0, 0);
      return [...ctx.getImageData(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2), 1, 1).data];
    });
    assert.notDeepEqual(parked.slice(0, 3), before.slice(0, 3));
    assert.deepEqual(afterMove.slice(0, 3), parked.slice(0, 3));
    const drift = Math.abs(uploaded[0] - parked[0]) + Math.abs(uploaded[1] - parked[1]) + Math.abs(uploaded[2] - parked[2]);
    assert.ok(drift <= 12, JSON.stringify({ before, parked, afterMove, uploaded }));
    assert.ok(uploaded[0] > 200 && uploaded[1] < 40 && uploaded[2] < 40, JSON.stringify(uploaded));
  } finally { await browser.close(); }
});

test('抽屉里的视频封面按可见克隆算宽图比例', { skip: combineSkip(skipWithoutPlaywright(), skipWithoutLocalFixtures('runs/2026-12-03-FMGPo4jD-1429-3019-798d5989/b3.r5', '_tmp/w2p6/consumer.json', '_tmp/w7-quadrant.png')), timeout: 180000 }, async () => {
  const preview = await signedPreview();
  const { browser } = await launchChromium(repoRoot, { headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(preview.url);
    await page.locator('#product[data-locale-state=ready]').waitFor();
    await page.locator('#states').selectOption('sample-0', { force: true });
    await page.locator('#product[data-locale-state=ready]').waitFor();
 page.locator('#screen-trigger').click();
 page.locator('#screens button').click();
    await page.waitForFunction(() => {
      const screen = document.getElementById('product').contentDocument?.querySelector('[data-device]:not([hidden]) [data-screen].is-current');
      const cover = [...(screen?.querySelectorAll('[data-field-key="cover"], [data-motion-ref]') ?? [])].find((node) => node.getBoundingClientRect().width > 1);
      return screen?.dataset.screen === '6' && Boolean(cover);
    });
    await page.locator('#more-trigger').click();
    await page.locator('#debug-data').click();
    await page.locator('[data-debug-tab="all"]').click();
    const coverCard = page.locator('input[data-path="videos.*.cover"] + .image-card').first();
    await coverCard.waitFor();
    const coverRatio = Number(await coverCard.getAttribute('data-ratio'));
    assert.ok(coverRatio > 1.4, String(coverRatio));
    await coverCard.locator('input[type=file]').setInputFiles(join(repoRoot, '_tmp/w7-quadrant.png'));
    const coverAspect = await coverCard.locator('canvas').evaluate((canvas) => canvas.width / canvas.height);
    assert.ok(coverAspect > 1.4, String(coverAspect));
    const avatarCard = page.locator('input[data-path="featuredPlayers.*.avatar"] + .image-card').first();
    const avatarRatio = Number(await avatarCard.getAttribute('data-ratio'));
    assert.ok(avatarRatio > 0 && avatarRatio < 1, String(avatarRatio));
  } finally {
    await browser.close();
    await preview.close();
  }
});
