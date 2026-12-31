import assert from 'node:assert/strict';
import { combineSkip, ensureTmpDir, skipWithoutLocalFixtures, skipWithoutPlaywright } from './helpers/env.mjs';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { foregroundAnchor, planScreenLayers } from '../src/foreground-layout.mjs';
import { proveStateHosts } from '../src/state-hosts.mjs';
import { judgeStateFaces, menuPlan, occlusionPlan, readForegroundOcclusion, readMenuHits, readStateFaces } from '../src/c-check/browser-audit.mjs';
import { servePreview, startPreview } from '../src/d-preview.mjs';
import { compactContract, validateDraft } from '../src/debug-data.mjs';
import { buildPage, rejectStructuralOverride, rejectVariantCycle } from '../src/c-page-render.mjs';
import { compileOnePage } from '../../figma-naming/tool/src/onepage/compile.mjs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));

test('默认前景夹着固定块时仍压在正文下面', () => {
  const children = [
    { role: 'bg' },
    { role: 'img', part: 'foreground' },
    { role: 'fix' },
    { role: 'img', part: 'foreground' },
    { role: 'grp' },
  ];
  const plan = planScreenLayers(children);
  const z = Object.fromEntries(plan.layers.map((item) => [item.index, item.z]));
  assert.equal(z[0], -1);
  assert.ok(z[1] < z[2] && z[2] < z[3] && z[3] < z[4]);
  assert.equal(plan.conflicts.length, 0);
});

test('正文夹在固定块和前景之间时拆开环并留下记录', () => {
  const plan = planScreenLayers([
    { role: 'grp' },
    { role: 'fix' },
    { role: 'img', part: 'foreground' },
  ]);
  const z = Object.fromEntries(plan.layers.map((item) => [item.index, item.z]));
  assert.ok(z[2] < z[0] && z[0] < z[1]);
  assert.ok(plan.conflicts.some((item) => item.code === 'layerConflict'));
});

test('没有前景的屏不改原顺序', () => {
  const plan = planScreenLayers([{ role: 'bg' }, { role: 'grp' }, { role: 'fix' }]);
  assert.equal(plan.passthrough, true);
});

test('标了 top 的前景压住正文', () => {
  const plan = planScreenLayers([
    { role: 'grp' },
    { role: 'img', part: 'foreground', layer: 'top' },
  ]);
  const z = Object.fromEntries(plan.layers.map((item) => [item.index, item.z]));
  assert.ok(z[1] > z[0]);
});

test('非默认面板的状态宿主能从清单里补出来', { skip: skipWithoutLocalFixtures('runs/2026-12-03-FMGPo4jD-1429-3019-798d5989/b3.r5/production') }, () => {
  const run = join(repoRoot, 'runs/2026-12-03-FMGPo4jD-1429-3019-798d5989/b3.r5/production');
  const inventories = {
    pc: JSON.parse(readFileSync(join(run, 'inventory-pc.json'), 'utf8')).inventory,
    mobile: JSON.parse(readFileSync(join(run, 'inventory-mobile.json'), 'utf8')).inventory,
  };
  const hosts = proveStateHosts({ inventories, dataContract: JSON.parse(readFileSync(join(run, 'data-contract.json'), 'utf8')) });
  const derived = hosts.filter((host) => !host.declared && host.leafField === 'rankTier');
  assert.equal(derived.length, 16);
  assert.ok(derived.some((host) => host.end === 'pc' && host.outerVariant === '亚服'));
  assert.ok(derived.some((host) => host.end === 'mobile' && host.outerVariant === '国际服'));
});

test('靠边的可见装饰贴视口边，画面中间的装饰仍留在舞台上', () => {
  const stage = { w: 3840, h: 2160 };
  const box = { x: 2800, y: 1500, w: 900, h: 600 };
  const painted = { x: 3500, y: 1700, w: 280, h: 400 };
  const edge = foregroundAnchor(box, stage, 0, painted);
  assert.equal(edge.hAnchor, 'right');
  assert.match(edge.css, /right:/);
  const center = foregroundAnchor({ x: 1600, y: 800, w: 500, h: 300 }, stage, 0, { x: 1700, y: 860, w: 200, h: 160 });
  assert.equal(center.hAnchor, 'stage');
});

test('主视觉标成前景顶层时不能当成背景放过', () => {
  const plan = planScreenLayers([
    { role: 'kv', part: 'foreground', layer: 'top' },
    { role: 'grp' },
  ]);
  assert.equal(plan.passthrough, false);
  const z = Object.fromEntries(plan.layers.map((item) => [item.index, item.z]));
  assert.ok(z[0] > z[1]);
});

test('同图冒充、缺状态和占位文案会分别被拒', () => {
  const row = (hostId, value, source, text) => ({ hostId, stateKey: 'rankTier', value, visibleCount: 1, decoded: true, sources: [source], fields: [{ key: 'name', value: text }] });
  const expected = [
    { hostId: 'pc:host', stateKey: 'rankTier', label: 'gold', fields: [{ key: 'name', value: 'name-1' }], assets: ['assets/gold.webp'] },
    { hostId: 'pc:host', stateKey: 'rankTier', label: 'silver', fields: [{ key: 'name', value: 'name-2' }], assets: ['assets/silver.webp'] },
    { hostId: 'pc:host', stateKey: 'rankTier', label: 'purple', fields: [{ key: 'name', value: 'name-3' }], assets: ['assets/purple.webp'] },
    { hostId: 'mobile:host', stateKey: 'rankTier', label: '1', fields: [{ key: 'name', value: 'name-1' }], assets: ['assets/mobile-gold.webp'] },
    { hostId: 'mobile:host', stateKey: 'rankTier', label: '2', fields: [{ key: 'name', value: 'name-2' }], assets: ['assets/mobile-silver.webp'] },
  ];
  const honest = [
    row('pc:host', 'gold', 'https://page.test/assets/gold.webp', 'name-1'),
    row('pc:host', 'silver', 'https://page.test/assets/silver.webp', 'name-2'),
    row('pc:host', 'purple', 'https://page.test/assets/purple.webp', 'name-3'),
    row('mobile:host', '1', 'https://page.test/assets/mobile-gold.webp', 'name-1'),
    row('mobile:host', '2', 'https://page.test/assets/mobile-silver.webp', 'name-2'),
  ];
  assert.equal(judgeStateFaces(expected, honest).length, 0);
  const onlyGold = [row('pc:host', 'gold', 'https://page.test/assets/gold.webp', '占位文案')];
  const incomplete = judgeStateFaces(expected.filter((item) => item.hostId === 'pc:host'), onlyGold);
  assert.ok(incomplete.some((item) => item.startsWith('state-missing:pc:host:rankTier:silver')));
  assert.ok(incomplete.some((item) => item.startsWith('state-text:pc:host:rankTier:gold:name')));
  const pcSpoof = judgeStateFaces(expected.filter((item) => item.hostId === 'pc:host'), honest.map((item) => item.hostId === 'pc:host' && item.value === 'silver' ? { ...item, sources: ['https://page.test/assets/gold.webp'] } : item));
  const mobileSpoof = judgeStateFaces(expected.filter((item) => item.hostId === 'mobile:host'), honest.map((item) => item.hostId === 'mobile:host' && item.value === '2' ? { ...item, sources: ['https://page.test/assets/mobile-gold.webp'] } : item));
  assert.ok(pcSpoof.some((item) => item.startsWith('state-asset:pc:host:rankTier:silver')));
  assert.ok(mobileSpoof.some((item) => item.startsWith('state-asset:mobile:host:rankTier:2')));
  const undecoded = judgeStateFaces(expected.filter((item) => item.hostId === 'pc:host'), honest.map((item) => item.value === 'purple' ? { ...item, decoded: false } : item));
  assert.ok(undecoded.some((item) => item.startsWith('state-decode:pc:host:rankTier:purple')));
  const duplicated = judgeStateFaces([
    { hostId: 'pc:host', stateKey: 'rankTier', label: 'gold', assets: ['assets/a.webp', 'assets/b.webp'] },
  ], [{ hostId: 'pc:host', stateKey: 'rankTier', value: 'gold', visibleCount: 1, decoded: true, sources: ['https://page.test/assets/a.webp', 'https://page.test/assets/a.webp'], fields: [] }]);
  assert.ok(duplicated.some((item) => item.startsWith('state-asset:pc:host:rankTier:gold')));
  assert.equal(judgeStateFaces([
    { hostId: 'pc:host', stateKey: 'rankTier', label: 'gold', assets: ['assets/a.webp', 'assets/a.webp'] },
  ], [{ hostId: 'pc:host', stateKey: 'rankTier', value: 'gold', visibleCount: 1, decoded: true, sources: ['https://page.test/assets/a.webp', 'https://page.test/assets/a.webp'], fields: [] }]).length, 0);
});

test('没声明的状态值不能写进草稿', () => {
  const contract = compactContract({ fields: [{ path: 'rank', bindingKind: 'state', target: 'state', valueTypes: ['string'], mapping: { values: { no1: 'a', no2: 'b', no3: 'c' } } }] });
  const rejected = validateDraft(contract, { base: 'sample-0', values: { rank: 'undeclared-state' } }, {});
  assert.equal(rejected.ok, false);
  const accepted = validateDraft(contract, { base: 'sample-0', values: { rank: 'no2' } }, {});
  assert.equal(accepted.ok, true);
});

test('环和无法还原的结构覆写会报出来', () => {
  assert.throws(() => rejectVariantCycle(new Set(['set-a']), 'set-a', 'pc / 3 / node'), /状态变体无法展开/);
  assert.throws(() => rejectStructuralOverride(['fills'], [], new Set(), 'pc / 3 / node'), /结构覆写无法还原/);
  assert.doesNotThrow(() => rejectStructuralOverride(['name', 'pluginData'], ['Property 1'], new Set(['Property 1']), 'pc / 3 / node'));
});

test('半透明前景压住正文时正式判定会失败', { skip: skipWithoutPlaywright(), timeout: 60000 }, async () => {
  const { browser } = await launchChromium(repoRoot, { headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 375, height: 812 }, deviceScaleFactor: 1 });
    await page.setContent('<section data-screen="1" class="is-current"><div class="screen-content"><p class="module" id="copy" style="position:absolute;left:10px;top:10px;z-index:1">正文</p></div><div data-foreground id="fg" style="position:absolute;left:0;top:0;width:80px;height:40px;z-index:5;pointer-events:none"><img class="art" width="80" height="40"></div></section>');
    await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 80; canvas.height = 40;
      const context = canvas.getContext('2d');
      context.fillStyle = 'rgba(200,40,40,0.8)';
      context.fillRect(0, 0, 80, 40);
      document.querySelector('img').src = canvas.toDataURL();
    });
    await page.waitForFunction(() => document.images[0].complete);
    const covered = await page.evaluate(readForegroundOcclusion);
    assert.ok(covered.some((item) => item.startsWith('foreground-cover:')));
    await page.evaluate(() => { document.getElementById('fg').style.zIndex = '0'; });
    assert.equal((await page.evaluate(readForegroundOcclusion)).length, 0);
  } finally { await browser.close(); }
});

test('交集中点透明但左侧不透明盖住正文时会被拒', { skip: skipWithoutPlaywright(), timeout: 60000 }, async () => {
  const { browser } = await launchChromium(repoRoot, { headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 375, height: 812 }, deviceScaleFactor: 1 });
    await page.setContent('<section data-screen="1" class="is-current"><div class="screen-content"><p class="module" id="copy" style="position:absolute;left:0;top:0;width:100px;height:40px;z-index:1">正文</p></div><div data-foreground id="fg" style="position:absolute;left:0;top:0;width:100px;height:40px;z-index:5;pointer-events:none"><img class="art" width="100" height="40"></div></section>');
    await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 100; canvas.height = 40;
      const context = canvas.getContext('2d');
      context.clearRect(0, 0, 100, 40);
      context.fillStyle = 'rgba(220,30,30,0.9)';
      context.fillRect(0, 0, 45, 40);
      document.querySelector('img').src = canvas.toDataURL();
    });
    await page.waitForFunction(() => document.images[0].complete);
    const covered = await page.evaluate(readForegroundOcclusion);
    assert.ok(covered.some((item) => item.startsWith('foreground-cover:')));
  } finally { await browser.close(); }
});

test('传计划时不透明前景盖住正文按钮会被拒', { skip: skipWithoutPlaywright(), timeout: 60000 }, async () => {
  const { browser } = await launchChromium(repoRoot, { headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 375, height: 812 }, deviceScaleFactor: 1 });
    await page.setContent('<section data-screen="1" id="s1" class="is-current"><div class="screen-content"><button class="module" id="go" style="position:absolute;left:0;top:0;width:100px;height:40px;z-index:1">按钮</button></div><div data-foreground id="fg" style="position:absolute;left:0;top:0;width:100px;height:40px;z-index:5;pointer-events:none"><img class="art" width="100" height="40"></div></section>');
    await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 100; canvas.height = 40;
      const context = canvas.getContext('2d');
      context.fillStyle = 'rgba(220,30,30,0.95)';
      context.fillRect(0, 0, 100, 40);
      document.querySelector('img').src = canvas.toDataURL();
    });
    await page.waitForFunction(() => document.images[0].complete && document.images[0].naturalWidth > 0);
    const covered = await page.evaluate(readForegroundOcclusion, [{ id: 'fg', screen: 's1', end: 'pc', piece: false }]);
    assert.ok(covered.some((item) => item.startsWith('foreground-cover:fg')), covered.join('，'));
  } finally { await browser.close(); }
});

test('复合卡片里的头像被前景盖住时会被拒，前景在卡片下面时可以通过', { skip: skipWithoutPlaywright(), timeout: 60000 }, async () => {
  const { browser } = await launchChromium(repoRoot, { headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 375, height: 812 }, deviceScaleFactor: 1 });
    await page.setContent('<style>.art{position:absolute;inset:0;width:100%;height:100%;pointer-events:none}</style><section data-screen="1" id="s1" class="is-current"><div class="screen-content"><article class="module" id="card" style="position:absolute;left:0;top:0;width:100px;height:40px;z-index:2"><img class="art" id="avatar" width="50" height="40" style="position:absolute;left:0;top:0;width:50px;height:40px"><p class="module copy" style="position:absolute;left:50px;top:0;width:50px;height:40px;margin:0">标题</p></article></div><div data-foreground id="fg" style="position:absolute;left:0;top:0;width:45px;height:40px;z-index:5;pointer-events:none"><img class="art" width="45" height="40"></div></section>');
    await page.evaluate(() => {
      const paint = (width, height) => {
        const canvas = document.createElement('canvas');
        canvas.width = width; canvas.height = height;
        const context = canvas.getContext('2d');
        context.fillStyle = 'rgba(220,30,30,0.95)';
        context.fillRect(0, 0, width, height);
        return canvas.toDataURL();
      };
      document.getElementById('avatar').src = paint(50, 40);
      document.querySelector('#fg img').src = paint(45, 40);
    });
    await page.waitForFunction(() => [...document.images].every((image) => image.complete && image.naturalWidth > 0));
    const plan = [{ id: 'fg', screen: 's1', end: 'pc', piece: false }];
    const covered = await page.evaluate(readForegroundOcclusion, plan);
    assert.ok(covered.some((item) => item.startsWith('foreground-cover:fg')), covered.join('，'));
    await page.evaluate(() => { document.getElementById('fg').style.zIndex = '0'; });
    assert.equal((await page.evaluate(readForegroundOcclusion, plan)).length, 0);
  } finally { await browser.close(); }
});

test('打不开或没有菜单项时不能算通过', { skip: skipWithoutPlaywright(), timeout: 60000 }, async () => {
  const { browser } = await launchChromium(repoRoot, { headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 375, height: 812 } });
    await page.setContent('<button id="m-toggle" class="menu-toggle" type="button">开</button><div id="m-expanded" hidden></div>');
    await page.evaluate(() => { document.getElementById('m-toggle').addEventListener('click', () => { document.getElementById('m-expanded').hidden = false; }); });
    const expected = [{ id: 'a', actionKey: 'a' }, { id: 'b', actionKey: 'b' }];
    const empty = await page.evaluate(readMenuHits, [{ id: 'm', toggleId: 'm-toggle', panelId: 'm-expanded', expectedItems: 2, items: expected }]);
    assert.ok(empty.problems.some((item) => item.startsWith('menu-item:a')), empty.problems.join('，'));
    await page.evaluate(() => { document.getElementById('m-toggle').disabled = true; });
    const blocked = await page.evaluate(readMenuHits, [{ id: 'm', toggleId: 'm-toggle', panelId: 'm-expanded', expectedItems: 2, items: expected }]);
    assert.ok(blocked.problems.some((item) => item.startsWith('menu-missing:m')));
    assert.equal(blocked.checkedMenus, 0);
  } finally { await browser.close(); }
});

test('正式包把英语按钮的动作偷换成日语时必须被拒', { skip: combineSkip(skipWithoutPlaywright(), skipWithoutLocalFixtures('runs/2026-12-03-FMGPo4jD-1429-3019-798d5989/c2gen/c2.r28')), timeout: 120000 }, async () => {
  const run = join(repoRoot, 'runs/2026-12-03-FMGPo4jD-1429-3019-798d5989');
  const meta = JSON.parse(readFileSync(join(run, 'c2gen/c2.r29/c2-build-meta.json'), 'utf8'));
  const source = readFileSync(join(run, 'c2gen/c2.r29/page/js/config.js'), 'utf8');
  const actions = JSON.parse(JSON.parse(source.slice(source.indexOf('(') + 1, source.lastIndexOf(')')))).actions;
  const plan = menuPlan(meta, 'pc', actions);
  const { browser } = await launchChromium(repoRoot, { headless: true });
  const server = (await import('node:child_process')).spawn('python3', ['-m', 'http.server', '8805', '--bind', '127.0.0.1'], { cwd: join(run, 'c2gen/c2.r29/page'), stdio: 'ignore' });
  try {
    const page = await browser.newPage({ viewport: { width: 2560, height: 720 } });
    await page.goto('http://127.0.0.1:8805/cn.html', { waitUntil: 'load' });
    const visible = await page.evaluate((menus) => menus.find((menu) => document.getElementById(menu.toggleId)?.getClientRects().length)?.id, plan);
    const menu = plan.find((item) => item.id === visible);
    const english = menu.items.find((item) => item.action?.key === 'en');
    const japanese = menu.items.find((item) => item.action?.key === 'jp');
    assert.ok(english && japanese);
    await page.evaluate(({ enId, jpId }) => { document.getElementById(enId).dataset.originalAction = jpId; }, { enId: english.id, jpId: japanese.id });
    const fact = await page.evaluate(readMenuHits, plan);
    assert.ok(fact.problems.some((item) => item.includes(english.id) && item.includes('expected:open-link:en') && item.includes('actual:open-link:jp')), fact.problems.join('，'));
  } finally { await browser.close(); server.kill(); }
});

test('正式包英语按钮的空动作串必须被拒，去掉该属性则通过', { skip: combineSkip(skipWithoutPlaywright(), skipWithoutLocalFixtures('runs/2026-12-03-FMGPo4jD-1429-3019-798d5989/c2gen/c2.r28')), timeout: 120000 }, async () => {
  const run = join(repoRoot, 'runs/2026-12-03-FMGPo4jD-1429-3019-798d5989');
  const meta = JSON.parse(readFileSync(join(run, 'c2gen/c2.r30/c2-build-meta.json'), 'utf8'));
  const source = readFileSync(join(run, 'c2gen/c2.r30/page/js/config.js'), 'utf8');
  const actions = JSON.parse(JSON.parse(source.slice(source.indexOf('(') + 1, source.lastIndexOf(')')))).actions;
  const plan = menuPlan(meta, 'pc', actions);
  const { browser } = await launchChromium(repoRoot, { headless: true });
  const server = (await import('node:child_process')).spawn('python3', ['-m', 'http.server', '8806', '--bind', '127.0.0.1'], { cwd: join(run, 'c2gen/c2.r30/page'), stdio: 'ignore' });
  try {
    const page = await browser.newPage({ viewport: { width: 2560, height: 720 } });
    await page.goto('http://127.0.0.1:8806/cn.html', { waitUntil: 'load' });
    const visible = await page.evaluate((menus) => menus.find((menu) => document.getElementById(menu.toggleId)?.getClientRects().length)?.id, plan);
    const english = plan.find((item) => item.id === visible).items.find((item) => item.action?.key === 'en');
    assert.ok(english);
    await page.evaluate((id) => { document.getElementById(id).dataset.originalAction = ''; }, english.id);
    const blank = await page.evaluate(readMenuHits, plan);
    assert.ok(blank.problems.some((item) => item.includes(english.id) && item.includes('expected:open-link:en')), blank.problems.join('，'));
    await page.evaluate((id) => { document.getElementById(id).removeAttribute('data-original-action'); }, english.id);
    const restored = await page.evaluate(readMenuHits, plan);
    assert.equal(restored.problems.length, 0, restored.problems.join('，'));
    assert.equal(restored.checkedMenus, restored.expectedMenus);
    assert.ok(restored.checkedItems >= restored.expectedItems);
  } finally { await browser.close(); server.kill(); }
});

test('普通正文里的下拉菜单在超宽屏上跟内容贴合', { skip: skipWithoutPlaywright(), timeout: 120000 }, async () => {
  const box = { x: 0, y: 0, width: 140, height: 520 };
  const frame = (id, name, children = [], props = {}) => ({ id, name, type: 'FRAME', absoluteBoundingBox: { ...box }, children, ...props });
  const menu = frame('2:4', 'dropmenu/菜单', [
    frame('2:4:0', 'State=off', [frame('2:4:0:1', 'grp/闭')], { type: 'COMPONENT', absoluteBoundingBox: { x: 0, y: 0, width: 140, height: 40 } }),
    frame('2:4:1', 'State=on', [frame('2:4:1:1', 'grp/开')], { type: 'COMPONENT' }),
  ], { type: 'COMPONENT_SET', componentPropertyDefinitions: { State: { type: 'VARIANT', variantOptions: ['off', 'on'] } } });
  const section = frame('2:3', 'sec/1-首页', [
    frame('2:6', 'dropmenu/菜单', [], { type: 'INSTANCE', componentId: '2:4:0' }),
  ], { absoluteBoundingBox: { x: 0, y: 0, width: 3840, height: 2160 } });
  const document = frame('2:1', 'Canvas', [frame('2:2', 'design', [section]), menu], { type: 'CANVAS', absoluteBoundingBox: { x: 0, y: 0, width: 3840, height: 2160 } });
  const inventory = compileOnePage(document, { requestedNodeId: '2:2', config: { bindings: {}, actions: {} } });
  assert.equal(inventory.ok, true, JSON.stringify(inventory.issues));
  const built = buildPage({ baseLanguage: 'cn', ends: ['pc'], inventories: { pc: inventory }, manifest: { fonts: [], assets: [] }, pairing: {} });
  const root = mkdtempSync(join(ensureTmpDir(), 'w6-menu-'));
  mkdirSync(join(root, 'css'), { recursive: true });
  mkdirSync(join(root, 'js'), { recursive: true });
  for (const [path, text] of Object.entries(built.files)) writeFileSync(join(root, path), text);
  const { browser } = await launchChromium(repoRoot, { headless: true });
  const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };
  const server = createServer((req, res) => {
    const pathname = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
    const file = join(root, pathname === '/' ? 'cn.html' : pathname.slice(1));
    let body;
    try {
      body = readFileSync(file);
    } catch {
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': types[extname(file)] || 'application/octet-stream' });
    res.end(body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  try {
    const page = await browser.newPage({ viewport: { width: 2560, height: 720 } });
    await page.goto(`http://127.0.0.1:${address.port}/cn.html`, { waitUntil: 'load' });
    await page.locator('.menu-toggle').click();
    const gap = await page.evaluate(() => {
      const panel = document.querySelector('.menu-panel');
      const box = panel.getBoundingClientRect();
      const kids = [...panel.querySelectorAll('.module')].map((node) => node.getBoundingClientRect()).filter((rect) => rect.width > 0 && rect.height > 0);
      const bottom = Math.max(...kids.map((rect) => rect.bottom));
      const right = Math.max(...kids.map((rect) => rect.right));
      const hit = document.elementFromPoint(box.left + box.width / 2, box.bottom - 1);
      // 非交互正文模块按 #238 为 pointer-events:none，命中会落回 panel 本身。
      const hitsContent = Boolean(hit) && (hit === panel || panel.contains(hit));
      return { heightGap: box.bottom - bottom, widthGap: box.right - right, hitsContent };
    });
    assert.ok(gap.heightGap <= 1 && gap.widthGap <= 1 && gap.hitsContent, JSON.stringify(gap));
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('正式包超宽语言菜单不裁字，压短 14px 必须被拒', { skip: combineSkip(skipWithoutPlaywright(), skipWithoutLocalFixtures('runs/2026-12-03-FMGPo4jD-1429-3019-798d5989/c2gen/c2.r28')), timeout: 120000 }, async () => {
  const run = join(repoRoot, 'runs/2026-12-03-FMGPo4jD-1429-3019-798d5989');
  const meta = JSON.parse(readFileSync(join(run, 'c2gen/c2.r31/c2-build-meta.json'), 'utf8'));
  const source = readFileSync(join(run, 'c2gen/c2.r31/page/js/config.js'), 'utf8');
  const actions = JSON.parse(JSON.parse(source.slice(source.indexOf('(') + 1, source.lastIndexOf(')')))).actions;
  const plan = menuPlan(meta, 'pc', actions);
  const { browser } = await launchChromium(repoRoot, { headless: true });
  const server = (await import('node:child_process')).spawn('python3', ['-m', 'http.server', '8807', '--bind', '127.0.0.1'], { cwd: join(run, 'c2gen/c2.r30/page'), stdio: 'ignore' });
  try {
    const page = await browser.newPage({ viewport: { width: 2560, height: 720 } });
    await page.goto('http://127.0.0.1:8807/cn.html', { waitUntil: 'load' });
    const visible = await page.evaluate((menus) => menus.find((menu) => document.getElementById(menu.toggleId)?.getClientRects().length)?.id, plan);
    const menu = plan.find((item) => item.id === visible);
    const korean = menu.items.find((item) => item.action?.key === 'kr');
    assert.ok(korean);
    const open = await page.evaluate(readMenuHits, plan);
    assert.equal(open.problems.length, 0, open.problems.join('，'));
    assert.equal(open.checkedMenus, open.expectedMenus);
    assert.ok(open.checkedItems >= open.expectedItems);
    await page.evaluate((id) => {
      const panel = document.getElementById(id);
      panel.hidden = false;
      const height = panel.getBoundingClientRect().height;
      panel.style.height = (height - 14) + 'px';
      panel.hidden = true;
    }, menu.panelId);
    const clipped = await page.evaluate(readMenuHits, plan);
    assert.ok(clipped.problems.includes('menu-clip:' + korean.id), clipped.problems.join('，'));
  } finally { await browser.close(); server.kill(); }
});

test('正式包把语言按钮换成禁用占位时必须被拒', { skip: combineSkip(skipWithoutPlaywright(), skipWithoutLocalFixtures('runs/2026-12-03-FMGPo4jD-1429-3019-798d5989/c2gen/c2.r28')), timeout: 120000 }, async () => {
  const run = join(repoRoot, 'runs/2026-12-03-FMGPo4jD-1429-3019-798d5989');
  const meta = JSON.parse(readFileSync(join(run, 'c2gen/c2.r29/c2-build-meta.json'), 'utf8'));
  const plan = menuPlan(meta, 'pc');
  const menu = plan.find((item) => item.items.length >= 5);
  assert.ok(menu);
  const { browser } = await launchChromium(repoRoot, { headless: true });
  const server = (await import('node:child_process')).spawn('python3', ['-m', 'http.server', '8804', '--bind', '127.0.0.1'], { cwd: join(run, 'c2gen/c2.r29/page'), stdio: 'ignore' });
  try {
    const page = await browser.newPage({ viewport: { width: 2560, height: 720 } });
    await page.goto('http://127.0.0.1:8804/cn.html', { waitUntil: 'load' });
    const replaced = await page.evaluate((id) => {
      const button = document.getElementById(id);
      const fake = document.createElement('button');
      fake.type = 'button';
      fake.disabled = true;
      fake.textContent = '占位';
      fake.className = button.className;
      button.replaceWith(fake);
      return id;
    }, menu.items[0].id);
    const fact = await page.evaluate(readMenuHits, plan);
    assert.ok(fact.problems.some((item) => item.endsWith(replaced)), fact.problems.join('，'));
  } finally { await browser.close(); server.kill(); }
});

test('清空的视频和站点外链在重开后再提交仍然是空', { skip: skipWithoutPlaywright(), timeout: 180000 }, async () => {
  const root = mkdtempSync(join(ensureTmpDir(), 'w6-clear-'));
  mkdirSync(join(root, 'page/js'), { recursive: true });
  const html = '<!doctype html><html><body><div data-device="pc"><section id="s5" data-screen="5"></section><section id="s6" data-screen="6" class="is-current"></section></div><script src="js/config.js"></script><script src="js/main.js" defer></script></body></html>';
  const runtime = '(()=>{const config=window.OnePageConfig;document.documentElement.dataset.dataState="ready";if(!config.dataUrl)return;fetch(config.dataUrl).then((response)=>response.json()).then(()=>{document.documentElement.dataset.dataState="ready"})})();';
  const config = 'window.OnePageConfig = {"language":"zh-CN","links":{"official":"https://example.test/site"},"languageUrls":{},"social":{},"dataUrl":null,"bindings":{},"actions":{}};';
  writeFileSync(join(root, 'page/cn.html'), html);
  writeFileSync(join(root, 'page/js/main.js'), runtime);
  writeFileSync(join(root, 'page/js/config.js'), config);
  const files = Object.fromEntries(['cn.html', 'js/main.js', 'js/config.js'].map((path) => {
    const bytes = readFileSync(join(root, 'page', path));
    return ['page/' + path, { bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }];
  }));
  const contract = compactContract({
    fields: [
      { path: 'videos', bindingKind: 'list', target: 'list', valueTypes: ['array'], locations: [{ nodeId: 'v', scope: 'page', end: 'pc' }] },
      { path: 'videos.*.title', bindingKind: 'field', target: 'text', valueTypes: ['string'] },
      { path: 'featuredPlayers', bindingKind: 'list', target: 'list', valueTypes: ['array'], locations: [{ nodeId: 'p', scope: 'page', end: 'pc' }] },
      { path: 'featuredPlayers.*.name', bindingKind: 'field', target: 'text', valueTypes: ['string'] },
    ],
  }, { obligations: [
    { status: 'determined', kind: 'video-link', subject: { id: 'v', scope: 'page' }, contract: { path: 'link' } },
    { status: 'determined', kind: 'external-link', subject: { id: 'site', scope: 'page' }, contract: { key: 'official', url: 'https://example.test/site' } },
  ] });
  const accepted = { binding: { language: 'cn', fingerprint: 'b'.repeat(64), pageVersion: 'p', checkVersion: 'c', checkDigest: 'd', scopeVersion: 's', stage: 'C3', files }, page: { b3: { version: 'b3', digest: 'x' }, scopeVersion: 's', nodes: [{ end: 'pc', role: 'sec', domId: 's5', nodeId: '5', module: '5' }, { end: 'pc', role: 'sec', domId: 's6', nodeId: '6', module: '6' }], tabBindings: [] }, fingerprint: 'b'.repeat(64), localeReview: { languages: ['cn'], guide: { cn: { missingTranslations: [], missingImages: [], adjustments: [], translationWarnings: [] } } } };
  const data = { videos: [{ title: 'A', link: 'https://example.test/a' }, { title: 'B', link: 'https://example.test/b' }], featuredPlayers: [] };
  const preview = await servePreview({ pagePack: root, debugContract: contract, debugSamples: [{ id: 'success-full', testData: true, state: 'success', label: '满数据', data }] }, accepted);
  const { browser } = await launchChromium(repoRoot, { headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.addInitScript(() => {
      window.__acks = [];
      addEventListener('message', (event) => { if (event.data?.type === 'onepage-debug-ack') window.__acks.push(event.data); });
    });
    await page.goto(preview.url);
    await page.locator('#product[data-locale-state=ready]').waitFor();
    await page.locator('#states').selectOption('sample-0', { force: true });
    await page.locator('#product[data-locale-state=ready]').waitFor();
    await page.locator('#more-trigger').click();
    await page.locator('#debug-data').click();
    await page.locator('[data-debug-tab="all"]').click();
    const videos = page.locator('[data-list-rows="videos"]');
    await videos.locator('details').nth(0).locator('button', { hasText: '清空' }).click();
    await page.locator('.debug-link button', { hasText: '清空' }).evaluate((button) => button.click());
    await page.locator('#apply-debug').click();
    await page.waitForFunction(() => window.__acks.some((ack) => ack.applySeq === 1 && ack.ok === true));
    const first = await page.frameLocator('#product').locator('html').evaluate(async () => (await fetch(window.OnePageConfig.dataUrl)).json());
    assert.equal(first.videos[0].link, null);
    assert.equal(first.videos[1].link, 'https://example.test/b');
    await page.locator('#close-debug').click();
    await page.locator('#more-trigger').click();
    await page.locator('#debug-data').click();
    await page.locator('[data-debug-tab="all"]').click();
    await page.locator('[data-list-rows="featuredPlayers"]').locator('xpath=ancestor::section[1]').locator('button', { hasText: '+' }).click();
    await page.locator('[data-list-rows="featuredPlayers"] [data-leaf="name"]').fill('新选手');
    await page.locator('#apply-debug').click();
    await page.waitForFunction(() => window.__acks.some((ack) => ack.applySeq === 2 && ack.ok === true));
    const second = await page.frameLocator('#product').locator('html').evaluate(async () => (await fetch(window.OnePageConfig.dataUrl)).json());
    assert.deepEqual(second.videos.map((row) => row.link), [null, 'https://example.test/b']);
    assert.equal(second.featuredPlayers.length, 1);
    assert.equal(second.featuredPlayers[0].name, '新选手');
  } finally {
    await browser.close();
    await preview.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('正式包禁用当前屏语言开关时菜单命中必须失败', { skip: combineSkip(skipWithoutPlaywright(), skipWithoutLocalFixtures('runs/2026-12-03-FMGPo4jD-1429-3019-798d5989/c2gen/c2.r28')), timeout: 120000 }, async () => {
  const run = join(repoRoot, 'runs/2026-12-03-FMGPo4jD-1429-3019-798d5989');
  const meta = JSON.parse(readFileSync(join(run, 'c2gen/c2.r29/c2-build-meta.json'), 'utf8'));
  const plan = menuPlan(meta, 'pc');
  assert.ok(plan.some((menu) => menu.expectedItems >= 5));
  const { browser } = await launchChromium(repoRoot, { headless: true });
  const server = (await import('node:child_process')).spawn('python3', ['-m', 'http.server', '8803', '--bind', '127.0.0.1'], { cwd: join(run, 'c2gen/c2.r29/page'), stdio: 'ignore' });
  try {
    const page = await browser.newPage({ viewport: { width: 2560, height: 720 } });
    await page.goto('http://127.0.0.1:8803/cn.html', { waitUntil: 'load' });
    const disabled = await page.evaluate((menus) => {
      const toggle = menus.map((menu) => document.getElementById(menu.toggleId)).find((node) => node && node.getClientRects().length);
      if (!toggle) return '';
      toggle.disabled = true;
      return toggle.id;
    }, plan);
    assert.ok(disabled);
    const fact = await page.evaluate(readMenuHits, plan);
    assert.ok(fact.problems.some((item) => item.startsWith('menu-missing:' + disabled.replace(/-toggle$/, ''))), fact.problems.join('，'));
  } finally { await browser.close(); server.kill(); }
});

test('真实预览重开抽屉后第二次跨屏提交仍被接受', { skip: combineSkip(skipWithoutPlaywright(), skipWithoutLocalFixtures('runs/2026-12-03-FMGPo4jD-1429-3019-798d5989/b3.r5', '_tmp/w2p6/consumer.json')), timeout: 240000 }, async () => {
  const run = join(repoRoot, 'runs/2026-12-03-FMGPo4jD-1429-3019-798d5989');
  const preview = await startPreview({
    pagePack: join(run, 'c2gen/c2.r29'),
    pageVersion: 'cb3bebc2cac1affba8994aa09f3f0e6cf102b35777a4ec12e99c47ecf54725f5',
    check: join(run, 'c3-w2-official-r26/c3-check-BnMNNc/stage-record.json'),
    checkVersion: 'a47a66fbb5e28e94904b329809618981a3c939f34dc9427a8375b15dcf741393',
    scopeVersion: 'a3eb375bfa5c8abeaa8121b6c88ec3f2ed2a4b44022a48ed12214820b2aa6a3f',
    handoffPack: join(run, 'b3.r5'),
    handoffVersion: '17e3a4d3a486360314fa1a4f754fda81790e8f358786dcc4e3c9a35c3e00f54a',
    consumerContract: join(repoRoot, '_tmp/w2p6/consumer.json'),
    assetsPack: join(run, 'c1.r5-official'),
    assetsVersion: 'f02de9c4976636b246b80d614bbe3c02dbe7de2b4f08f3a6d3f3869ec5d867f1',
    assetsSha256: '87a5feec6cb6f087b9d14007a3e337db2a01fd3c941032dc359b339444f777ec',
  });
  const { browser } = await launchChromium(repoRoot, { headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.exposeBinding('__noop', () => {});
    await page.addInitScript(() => {
      window.__acks = [];
      addEventListener('message', (event) => {
        if (event.data?.type === 'onepage-debug-ack') window.__acks.push(event.data);
      });
    });
    await page.goto(preview.url);
    await page.locator('#product[data-locale-state=ready]').waitFor();
    await page.locator('#screen-trigger').click();
    await page.locator('#screens button').first().click();
    await page.locator('#more-trigger').click();
    await page.locator('#debug-data').click();
    await page.locator('[data-debug-tab="all"]').click();
    const players = page.locator('[data-list-rows="featuredPlayers"]');
    await players.locator('xpath=ancestor::section[1]').locator('button', { hasText: '+' }).click();
    await players.locator('xpath=ancestor::section[1]').locator('button', { hasText: '+' }).click();
    await page.locator('#apply-debug').click();
    await page.waitForFunction(() => window.__acks.some((ack) => ack.applySeq === 1 && ack.ok === true));
    await page.locator('#close-debug').click();
    await page.locator('#more-trigger').click();
    await page.locator('#debug-data').click();
    await page.locator('[data-debug-tab="all"]').click();
    assert.equal(await page.locator('[data-list-rows="featuredPlayers"] details').count(), 2);
    assert.equal(await page.locator('.debug-dirty').isHidden(), true);
 page.locator('#screen-trigger').click();
 page.locator('#screens button').click();
    const videos = page.locator('[data-list-rows="videos"]');
    await videos.locator('xpath=ancestor::section[1]').locator('button', { hasText: '+' }).click();
    await videos.locator('xpath=ancestor::section[1]').locator('button', { hasText: '+' }).click();
    const links = videos.locator('[data-link="link"]');
    await links.nth(0).fill('https://example.test/one');
    await links.nth(1).fill('https://example.test/two');
    await page.locator('#apply-debug').click();
    await page.waitForFunction(() => window.__acks.some((ack) => ack.applySeq === 2 && ack.ok === true));
    assert.equal(await page.locator('.debug-dirty').isHidden(), true);
    const data = await page.frameLocator('#product').locator('html').evaluate(async () => (await fetch(window.OnePageConfig.dataUrl)).json());
    assert.equal(data.featuredPlayers.length, 2);
    assert.equal(data.videos.length, 2);
    assert.equal(data.videos[0].link, 'https://example.test/one');
  } finally {
    await browser.close();
    await preview.close();
  }
});

test('正式包非首屏左下角晶体压住正文时会被拒', { skip: combineSkip(skipWithoutPlaywright(), skipWithoutLocalFixtures('runs/2026-12-03-FMGPo4jD-1429-3019-798d5989/c2gen/c2.r28')), timeout: 120000 }, async () => {
  const run = join(repoRoot, 'runs/2026-12-03-FMGPo4jD-1429-3019-798d5989');
  const pageRoot = join(run, 'c2gen/c2.r28/page');
  const inventories = {
    pc: JSON.parse(readFileSync(join(run, 'b3.r5/production/inventory-pc.json'), 'utf8')).inventory,
    mobile: JSON.parse(readFileSync(join(run, 'b3.r5/production/inventory-mobile.json'), 'utf8')).inventory,
  };
  const meta = JSON.parse(readFileSync(join(run, 'c2gen/c2.r28/c2-build-meta.json'), 'utf8'));
  const manifest = JSON.parse(readFileSync(join(run, 'c1.r5-official/assets/manifest.json'), 'utf8'));
  const plan = occlusionPlan({ inventories, meta, manifest, assetsRoot: pageRoot });
  const screen = inventories.mobile.nodes.find((node) => node.role === 'sec' && (node.name === 'sec/2' || String(node.label) === '2'));
  const owner = meta.nodes.find((node) => node.end === 'mobile' && node.nodeId === screen.id);
  const piece = (meta.nodes.find((node) => node.end === 'mobile' && node.module === screen.id && node.pieces)?.pieces ?? []).find((item) => item.anchor === 'left-bottom');
  assert.ok(piece && plan.some((item) => item.id === piece.pieceId && item.screen === owner.domId));
  const { browser } = await launchChromium(repoRoot, { headless: true });
  const server = (await import('node:child_process')).spawn('python3', ['-m', 'http.server', '8795', '--bind', '127.0.0.1'], { cwd: pageRoot, stdio: 'ignore' });
  try {
    const page = await browser.newPage({ viewport: { width: 375, height: 667 }, deviceScaleFactor: 1 });
    await page.goto('http://127.0.0.1:8795/cn.html', { waitUntil: 'load' });
    await page.evaluate((id) => {
      const node = document.getElementById(id);
      node.style.zIndex = '20';
      node.style.pointerEvents = 'none';
      const group = node.closest('[data-foreground-group]');
      if (group) group.style.display = 'contents';
    }, piece.pieceId);
    const covered = await page.evaluate(readForegroundOcclusion, plan);
    assert.ok(covered.some((item) => item.startsWith('foreground-cover:' + piece.pieceId)), covered.join('，'));
  } finally {
    await browser.close();
    server.kill();
  }
});

test('正式包把激活状态用样式藏起来时两端都会被拒', { skip: combineSkip(skipWithoutPlaywright(), skipWithoutLocalFixtures('runs/2026-12-03-FMGPo4jD-1429-3019-798d5989/c2gen/c2.r28')), timeout: 180000 }, async () => {
  const run = join(repoRoot, 'runs/2026-12-03-FMGPo4jD-1429-3019-798d5989');
  const contract = JSON.parse(readFileSync(join(run, 'b3.r5/production/data-contract.json'), 'utf8'));
  const inventories = {
    pc: JSON.parse(readFileSync(join(run, 'b3.r5/production/inventory-pc.json'), 'utf8')).inventory,
    mobile: JSON.parse(readFileSync(join(run, 'b3.r5/production/inventory-mobile.json'), 'utf8')).inventory,
  };
  const hosts = proveStateHosts({ inventories, dataContract: contract }).filter((host) => host.leafField === 'rankTier');
  const { browser } = await launchChromium(repoRoot, { headless: true });
  const server = (await import('node:child_process')).spawn('python3', ['-m', 'http.server', '8797', '--bind', '127.0.0.1'], { cwd: join(run, 'c2gen/c2.r28/page'), stdio: 'ignore' });
  try {
    for (const end of ['pc', 'mobile']) {
      const page = await browser.newPage({ viewport: end === 'mobile' ? { width: 375, height: 812 } : { width: 1440, height: 900 } });
      await page.goto('http://127.0.0.1:8797/cn.html', { waitUntil: 'load' });
      const plan = hosts.filter((host) => host.end === end).map((host) => ({ hostId: host.end + ':' + host.hostRef.id, marker: host.hostRef.id, listId: host.listRef?.id, screen: host.screen, stateKey: host.leafField }));
      const before = await page.evaluate(readStateFaces, plan);
      const expected = before.filter((row) => row.value && row.visibleCount === 1).map((row) => ({
        hostId: row.hostId, stateKey: row.stateKey, label: row.value,
        fields: (row.fields ?? []).map((field) => ({ key: field.key, value: field.value })),
        assets: (row.sources ?? []).map((source) => source.split('/').pop()),
      }));
      assert.ok(expected.length, end);
      assert.equal(judgeStateFaces(expected, before).length, 0, end);
      await page.evaluate(() => {
        for (const face of document.querySelectorAll('[data-device]:not([hidden]) [data-variant-value]:not([hidden])')) face.style.visibility = 'hidden';
      });
      const after = await page.evaluate(readStateFaces, plan);
      const failures = judgeStateFaces(expected, after);
      assert.ok(failures.some((item) => item.startsWith('state-value:' + end + ':') || item.startsWith('state-text:' + end + ':')), failures.join('，'));
      await page.close();
    }
  } finally {
    await browser.close();
    server.kill();
  }
});

test('正式包上换掉非默认状态的图会被拒', { skip: combineSkip(skipWithoutPlaywright(), skipWithoutLocalFixtures('runs/2026-12-03-FMGPo4jD-1429-3019-798d5989/c2gen/c2.r28')), timeout: 180000 }, async () => {
  const run = join(repoRoot, 'runs/2026-12-03-FMGPo4jD-1429-3019-798d5989');
  const pageRoot = join(run, 'c2gen/c2.r28/page');
  const contract = JSON.parse(readFileSync(join(run, 'b3.r5/production/data-contract.json'), 'utf8'));
  const inventories = {
    pc: JSON.parse(readFileSync(join(run, 'b3.r5/production/inventory-pc.json'), 'utf8')).inventory,
    mobile: JSON.parse(readFileSync(join(run, 'b3.r5/production/inventory-mobile.json'), 'utf8')).inventory,
  };
  const manifest = JSON.parse(readFileSync(join(run, 'c1.r5-official/assets/manifest.json'), 'utf8'));
  const hosts = proveStateHosts({ inventories, dataContract: contract }).filter((host) => host.leafField === 'rankTier' && host.outerVariant && host.outerVariant !== '国服' && host.slot === 'A');
  assert.ok(hosts.some((host) => host.end === 'pc') && hosts.some((host) => host.end === 'mobile'));
  const { browser } = await launchChromium(repoRoot, { headless: true });
  const server = (await import('node:child_process')).spawn('python3', ['-m', 'http.server', '8792', '--bind', '127.0.0.1'], { cwd: pageRoot, stdio: 'ignore' });
  try {
    for (const end of ['pc', 'mobile']) {
      const page = await browser.newPage({ viewport: end === 'mobile' ? { width: 375, height: 812 } : { width: 1440, height: 900 } });
      await page.goto('http://127.0.0.1:8792/cn.html', { waitUntil: 'load' });
      await page.waitForFunction(() => ['ready', 'unavailable', 'unpublished'].includes(document.documentElement.dataset.dataState));
      const swapped = await page.evaluate(() => {
        const device = document.querySelector('[data-device]:not([hidden])');
        let count = 0;
        for (const host of device.querySelectorAll('[data-state-host]')) {
          const faces = [...host.querySelectorAll(':scope [data-variant-value]')].filter((face) => face.closest('[data-state-host]') === host);
          const shown = faces.find((face) => !face.hidden);
          const donor = faces.find((face) => face !== shown)?.querySelector('img.art');
          const image = shown?.querySelector('img.art');
          const source = donor?.getAttribute('data-src') || donor?.getAttribute('src');
          if (!image || !source || source === (image.getAttribute('data-src') || image.getAttribute('src'))) continue;
          image.setAttribute('data-src', source);
          image.src = source;
          count += 1;
        }
        return count;
      });
      assert.ok(swapped > 0, end);
      const endHosts = hosts.filter((host) => host.end === end);
      const plan = endHosts.map((host) => ({ hostId: host.end + ':' + host.hostRef.id, marker: host.hostRef.id, listId: host.listRef?.id, screen: host.screen, stateKey: host.leafField }));
      const facts = await page.evaluate(readStateFaces, plan);
      const expected = endHosts.flatMap((host) => host.faces.map((face) => ({
        hostId: host.end + ':' + host.hostRef.id, stateKey: host.leafField, label: face.label,
        assets: face.assetNodeIds.map((id) => manifest.assets.find((asset) => asset.end === host.end && asset.nodeId === id)?.path).filter(Boolean),
      })));
      const failures = judgeStateFaces(expected, facts);
      assert.ok(failures.some((item) => item.startsWith('state-asset:' + end + ':') && item.includes('rankTier')), failures.filter((item) => item.includes(end + ':')).join('，'));
      await page.close();
    }
  } finally {
    await browser.close();
    server.kill();
  }
});
