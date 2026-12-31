import assert from 'node:assert/strict';
import { combineSkip, skipWithoutLocalFixtures, skipWithoutPlaywright } from './helpers/env.mjs';
import test from 'node:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateDraft } from '../src/debug-data.mjs';
import { fitExportSize } from '../qa-shell/qa-visual.mjs';
import { startPreview } from '../src/d-preview.mjs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
const quadrant = join(repoRoot, '_tmp/w7-quadrant.png');

test('裁切导出限制最长边和像素', () => {
  for (const ratio of [0.05, 20]) {
    const size = fitExportSize(ratio);
    assert.ok(size.width >= 1 && size.height >= 1);
    assert.ok(Math.max(size.width, size.height) <= 1600, JSON.stringify(size));
    assert.ok(size.width * size.height <= 2_560_000, JSON.stringify(size));
    assert.ok(Math.abs(size.width / size.height - ratio) / ratio < 0.02, JSON.stringify(size));
  }
});

test('真实配置下只清空点过的列表', () => {
  const contract = {
    fields: [
      { path: 'videos', kind: 'list', types: ['object'], tokens: ['videos'] },
      { path: 'featuredPlayers', kind: 'list', types: ['object'], tokens: ['featuredPlayers'] },
    ],
    links: [],
  };
  const result = validateDraft(contract, { base: 'real', rows: { videos: 0 } }, {});
  assert.equal(result.ok, true);
  assert.deepEqual(result.data.videos, []);
  assert.equal(Object.hasOwn(result.data, 'featuredPlayers'), false);
});

function signedPreview() {
  const run = join(repoRoot, 'runs/2026-12-03-FMGPo4jD-1429-3019-798d5989');
  const round = readdirSync(run).filter((name) => /^c3-w2-official-r\d+$/.test(name)).sort((left, right) => Number(left.slice(16)) - Number(right.slice(16))).at(-1);
  const dir = readdirSync(join(run, round)).find((name) => name.startsWith('c3-check-'));
  const stage = JSON.parse(readFileSync(join(run, round, dir, 'stage-record.json'), 'utf8'));
  const pageVersion = stage.inputs[0].version;
  const pageRound = readdirSync(join(run, 'c2gen')).filter((name) => /^c2\.r\d+$/.test(name)).find((name) => JSON.parse(readFileSync(join(run, 'c2gen', name, 'stage-record.json'), 'utf8')).output.version === pageVersion);
  return startPreview({
    pagePack: join(run, 'c2gen', pageRound),
    pageVersion,
    check: join(run, round, dir, 'stage-record.json'),
    checkVersion: stage.output.version,
    scopeVersion: 'a3eb375bfa5c8abeaa8121b6c88ec3f2ed2a4b44022a48ed12214820b2aa6a3f',
    handoffPack: join(run, 'b3.r5'),
    handoffVersion: '17e3a4d3a486360314fa1a4f754fda81790e8f358786dcc4e3c9a35c3e00f54a',
    consumerContract: join(repoRoot, '_tmp/w2p6/consumer.json'),
    assetsPack: join(run, 'c1.r5-official'),
    assetsVersion: 'f02de9c4976636b246b80d614bbe3c02dbe7de2b4f08f3a6d3f3869ec5d867f1',
  });
}

test('原位直编和空列表', { skip: combineSkip(skipWithoutPlaywright(), skipWithoutLocalFixtures('runs/2026-12-03-FMGPo4jD-1429-3019-798d5989/b3.r5', '_tmp/w2p6/consumer.json', '_tmp/w7-quadrant.png')), timeout: 240000 }, async () => {
  const preview = await signedPreview();
  const { browser } = await launchChromium(repoRoot, { headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.goto(preview.url);
    await page.locator('#product[data-locale-state=ready]').waitFor();
 page.locator('#screen-trigger').click();
 page.locator('#screens button').click();
    await page.locator('#more-trigger').click();
    await page.locator('#debug-data').click();
    await page.locator('[data-debug-tab="all"]').click();
    const videos = page.locator('[data-list-count="videos"]').locator('xpath=ancestor::div[1]');
    await videos.locator('button', { hasText: '空(0)' }).click();
    assert.equal(await videos.locator('button', { hasText: '空(0)' }).getAttribute('aria-pressed'), 'true');
    await page.locator('#apply-debug').click();
    await page.locator('#product[data-locale-state=ready]').waitFor();
    await page.evaluate(() => {
      const frame = document.getElementById('product').contentDocument;
      const screen = frame.querySelector('[data-device]:not([hidden]) [data-empty-for], [data-device]:not([hidden]) .list-empty-fallback')?.closest('[data-screen]');
      if (screen) document.querySelector('#screens [data-screen-target="' + screen.id + '"]')?.click();
    });
    await page.frameLocator('#product').locator('[data-device]:not([hidden]) [data-screen].is-current').getByText(/COMING SOON|暂无内容/).first().waitFor();
 page.locator('#screen-trigger').click();
 page.locator('#screens button').click();
    await page.waitForFunction(() => document.getElementById('product').contentDocument?.querySelector('[data-device]:not([hidden]) [data-screen].is-current')?.dataset.screen === '5');
    const players = await page.frameLocator('#product').locator('[data-device]:not([hidden]) [data-screen].is-current').innerText();
    assert.equal(players.includes('暂无内容'), false);

    await page.goto(preview.url);
    await page.locator('#product[data-locale-state=ready]').waitFor();
 page.locator('#screen-trigger').click();
 page.locator('#screens button').click();
    await page.waitForFunction(() => document.getElementById('product').contentDocument?.querySelector('[data-device]:not([hidden]) [data-screen].is-current')?.dataset.screen === '4');
    await page.locator('#more-trigger').click();
    await page.locator('#visual-edit').click();
    await page.frameLocator('#product').locator('[data-device]:not([hidden]) [data-screen].is-current [role="tab"][data-tab-variant="线下赛"]:visible').click();
    await page.waitForFunction(() => [...document.querySelectorAll('#canvas .visual-hit')].filter((node) => node.dataset.path?.startsWith('bracket.offline')).length === 13);
    await page.locator('#canvas .visual-hit[data-path^="bracket.offline"][data-kind="text"]').first().click();
    const editable = page.frameLocator('#product').locator('[contenteditable]');
    await editable.waitFor();
    const original = await editable.innerText();
    await editable.evaluate((node) => { node.textContent = '临时改字'; });
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.getElementById('product').contentDocument?.querySelector('[contenteditable]'));
    assert.equal(await page.frameLocator('#product').locator('[data-device]:not([hidden])').getByText('临时改字', { exact: true }).count(), 0);
    assert.equal(await page.frameLocator('#product').locator('[data-device]:not([hidden])').getByText(original, { exact: true }).count() > 0, true);
    await page.locator('#canvas .visual-hit[data-path^="bracket.offline"][data-kind="text"]').first().click();
    await page.frameLocator('#product').locator('[contenteditable]').evaluate((node) => { node.textContent = '原位线下甲'; });
    await page.locator('.visual-toolbar button[type=submit]').click();
    await page.waitForFunction(() => document.querySelector('#states')?.value === 'debug');
 page.locator('#screen-trigger').click();
 page.locator('#screens button').click();
    await page.frameLocator('#product').locator('[data-device]:not([hidden]) [data-screen].is-current [role="tab"][data-tab-variant="线下赛"]:visible').click();
    await page.frameLocator('#product').locator('[data-device]:not([hidden])').getByText('原位线下甲', { exact: true }).first().waitFor();

    await page.goto(preview.url);
    await page.locator('#product[data-locale-state=ready]').waitFor();
 page.locator('#screen-trigger').click();
 page.locator('#screens button').click();
    await page.waitForFunction(() => document.getElementById('product').contentDocument?.querySelector('[data-device]:not([hidden]) [data-screen].is-current')?.dataset.screen === '5');
    await page.locator('#more-trigger').click();
    await page.locator('#visual-edit').click();
    await page.locator('#canvas .visual-hit[data-kind="image"][data-path$=".avatar"]').first().click();
    await page.locator('.visual-toolbar input[type=file]').setInputFiles(quadrant);
    await page.locator('.visual-crop-stage').waitFor();
    const placed = await page.evaluate(() => {
      const stage = document.querySelector('.visual-crop-stage').getBoundingClientRect();
      const frame = document.getElementById('product');
      const image = frame.contentDocument.querySelector('[data-device]:not([hidden]) [data-screen].is-current [data-field-key="avatar"] img, [data-device]:not([hidden]) [data-screen].is-current [data-kind="image"]');
      const target = [...frame.contentDocument.querySelectorAll('[data-device]:not([hidden]) [data-screen].is-current img')].find((node) => node.getBoundingClientRect().width > 20) ;
      const outer = frame.getBoundingClientRect();
      const inner = (image || target).getBoundingClientRect();
      const scale = outer.width / frame.clientWidth;
      const expected = { left: outer.left + inner.left * scale, top: outer.top + inner.top * scale, width: inner.width * scale, height: inner.height * scale };
      return { dx: Math.abs(stage.left - expected.left), dy: Math.abs(stage.top - expected.top), dw: Math.abs(stage.width - expected.width), dh: Math.abs(stage.height - expected.height) };
    });
    assert.ok(placed.dx <= 2 && placed.dy <= 2 && placed.dw <= 2 && placed.dh <= 2, JSON.stringify(placed));
    const beforeZoom = Number.parseInt(await page.locator('.visual-toolbar output').innerText(), 10);
    const handle = await page.locator('.crop-handle[data-corner="se"]').boundingBox();
    await page.mouse.move(handle.x + 5, handle.y + 5);
    await page.mouse.down();
    await page.mouse.move(handle.x + 80, handle.y + 80, { steps: 4 });
    await page.mouse.up();
    const afterZoom = Number.parseInt(await page.locator('.visual-toolbar output').innerText(), 10);
    assert.ok(afterZoom > beforeZoom + 20, JSON.stringify({ beforeZoom, afterZoom }));
    const stage = await page.locator('.visual-crop-stage').boundingBox();
    await page.mouse.move(stage.x + stage.width / 2, stage.y + stage.height / 2);
    await page.mouse.down();
    await page.mouse.move(40, 700, { steps: 4 });
    await page.mouse.up();
    await page.mouse.move(stage.x + 10, stage.y + 10, { steps: 3 });
    await page.locator('.visual-toolbar button', { hasText: '确认裁切' }).click();
    await page.waitForFunction(() => [...document.getElementById('product').contentDocument.images].some((node) => node.currentSrc.includes('/qa-preview/debug-image/')));
    const color = await page.evaluate(async () => {
      const img = [...document.getElementById('product').contentDocument.images].find((node) => node.currentSrc.includes('/qa-preview/debug-image/'));
      const bitmap = await createImageBitmap(await (await fetch(img.currentSrc)).blob());
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(bitmap, 0, 0);
      return [...ctx.getImageData(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2), 1, 1).data];
    });
    const distance = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0]].map((item) => Math.abs(item[0] - color[0]) + Math.abs(item[1] - color[1]) + Math.abs(item[2] - color[2]));
    assert.ok(Math.min(...distance) < 48, JSON.stringify(color));
 page.locator('#screen-trigger').click();
 page.locator('#screens button').click();
    await page.locator('#canvas .visual-hit[data-kind="image"][data-path$=".avatar"]').first().click();
    await page.locator('.visual-toolbar button', { hasText: '恢复原图' }).click();
    await page.waitForFunction(() => Object.entries(sessionStorage).some(([key, value]) => key.endsWith(':main') && key.startsWith('onepage-debug:') && JSON.parse(value).items?.featuredPlayers?.[0]?.avatar === null));
    await page.locator('#more-trigger').click();
    await page.locator('#debug-data').click();
    const flags = await page.locator('[data-list-path="featuredPlayers"][data-leaf="avatar"][data-row="0"]').evaluateAll((nodes) => nodes.map((node) => node.dataset.cleared));
    assert.ok(flags.length > 0 && flags.every((flag) => flag === '1'), JSON.stringify(flags));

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
    assert.equal(await page.locator('.visual-toolbar button:visible', { hasText: '换图' }).count(), 0);
    await page.locator('.visual-toolbar input[type=url]:visible').waitFor();
  } finally {
    await browser.close();
    await preview.close();
  }
});

test('右侧文字输入会定位并实时改到页面上', { skip: combineSkip(skipWithoutPlaywright(), skipWithoutLocalFixtures('runs/2026-12-03-FMGPo4jD-1429-3019-798d5989/b3.r5', '_tmp/w2p6/consumer.json')), timeout: 180000 }, async () => {
  const preview = await signedPreview();
  const { browser } = await launchChromium(repoRoot, { headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(preview.url);
    await page.locator('#product[data-locale-state=ready]').waitFor();
    assert.equal(await page.locator('#visual-edit[aria-pressed="true"]').count(), 0);
 page.locator('#screen-trigger').click();
 page.locator('#screens button').click();
    await page.frameLocator('#product').locator('[data-device]:not([hidden]) [data-screen].is-current [role="tab"][data-tab-variant="线下赛"]:visible').click();
    await page.locator('#more-trigger').click();
    await page.locator('#debug-data').click();
    await page.locator('[data-debug-tab="screen"]').click();
    const inputs = page.locator('#debug-panel input[data-path^="bracket.offline"]');
    await inputs.first().waitFor();
    let input = inputs.first();
    for (let index = 0; index < await inputs.count(); index += 1) {
      await inputs.nth(index).focus();
      if (await page.locator('.visual-locator:visible').count()) { input = inputs.nth(index); break; }
    }
    await page.locator('.visual-locator').waitFor();
    const gap = await page.evaluate(() => {
      const locator = document.querySelector('.visual-locator');
      const box = locator.getBoundingClientRect();
      const frame = document.getElementById('product');
      const node = frame.contentDocument.getElementById(locator.dataset.nodeId);
      const outer = frame.getBoundingClientRect();
      const inner = node.getBoundingClientRect();
      const scale = outer.width / frame.clientWidth;
      return Math.max(Math.abs(box.left - (outer.left + inner.left * scale)), Math.abs(box.top - (outer.top + inner.top * scale)), Math.abs(box.width - inner.width * scale), Math.abs(box.height - inner.height * scale));
    });
    assert.ok(gap <= 2, String(gap));
    await input.fill('右侧联动甲');
    await page.frameLocator('#product').locator('[data-device]:not([hidden])').getByText('右侧联动甲', { exact: true }).waitFor();
  } finally {
    await browser.close();
    await preview.close();
  }
});

test('右侧换图后在页面原位裁切', { skip: combineSkip(skipWithoutPlaywright(), skipWithoutLocalFixtures('runs/2026-12-03-FMGPo4jD-1429-3019-798d5989/b3.r5', '_tmp/w2p6/consumer.json', '_tmp/w7-quadrant.png')), timeout: 180000 }, async () => {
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
    await page.waitForFunction(() => document.getElementById('product').contentDocument?.querySelector('[data-device]:not([hidden]) [data-screen].is-current')?.dataset.screen === '5');
    await page.locator('#more-trigger').click();
    await page.locator('#debug-data').click();
    await page.locator('[data-debug-tab="all"]').click();
    const files = page.locator('input[data-leaf="avatar"] + .image-card input[type=file]');
    await files.first().waitFor();
    for (let index = 0; index < await files.count(); index += 1) {
      await files.nth(index).setInputFiles(quadrant);
      if (await page.locator('.visual-crop-stage:visible').count()) break;
    }
    if (!await page.locator('.visual-crop-stage:visible').count()) {
      assert.fail(await page.evaluate(() => (document.body.dataset.crop || 'not-called') + ' bound=' + document.querySelectorAll('input[data-editor="1"]').length) + ' files=' + await files.count());
    }
    assert.equal(await page.locator('.crop-handle').count(), 4);
    const gap = await page.evaluate(() => {
      const stage = document.querySelector('.visual-crop-stage').getBoundingClientRect();
      const frame = document.getElementById('product');
      const images = [...frame.contentDocument.querySelectorAll('[data-device]:not([hidden]) [data-screen].is-current img')].filter((node) => node.getBoundingClientRect().width > 20);
      const outer = frame.getBoundingClientRect();
      const scale = outer.width / frame.clientWidth;
      return Math.min(...images.map((image) => {
        const inner = image.getBoundingClientRect();
        return Math.max(Math.abs(stage.left - (outer.left + inner.left * scale)), Math.abs(stage.top - (outer.top + inner.top * scale)));
      }));
    });
    assert.ok(gap <= 2, String(gap));
    const handle = await page.locator('.crop-handle[data-corner="se"]').boundingBox();
    await page.mouse.move(handle.x + 4, handle.y + 4);
    await page.mouse.down();
    await page.mouse.move(handle.x + 70, handle.y + 70, { steps: 3 });
    await page.mouse.up();
    const stage = await page.locator('.visual-crop-stage').boundingBox();
    await page.mouse.move(stage.x + stage.width / 2, stage.y + stage.height / 2);
    await page.mouse.down();
    await page.mouse.move(30, 680, { steps: 3 });
    await page.mouse.up();
    await page.locator('.visual-toolbar button', { hasText: '确认裁切' }).click();
    await page.waitForFunction(() => [...document.getElementById('product').contentDocument.images].some((node) => node.currentSrc.includes('/qa-preview/debug-image/')));
    const color = await page.evaluate(async () => {
      const img = [...document.getElementById('product').contentDocument.images].find((node) => node.currentSrc.includes('/qa-preview/debug-image/'));
      const bitmap = await createImageBitmap(await (await fetch(img.currentSrc)).blob());
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      canvas.getContext('2d').drawImage(bitmap, 0, 0);
      return [...canvas.getContext('2d').getImageData(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2), 1, 1).data];
    });
    const distance = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0]].map((item) => Math.abs(item[0] - color[0]) + Math.abs(item[1] - color[1]) + Math.abs(item[2] - color[2]));
    assert.ok(Math.min(...distance) < 80, JSON.stringify(color));
    await page.locator('input[data-leaf="avatar"] + .image-card img:visible').first().waitFor();
    const thumb = await page.locator('.image-card img:not([hidden])').first().evaluate((image) => {
      const box = image.getBoundingClientRect();
      const card = image.closest('.image-card').getBoundingClientRect();
      const panel = document.getElementById('debug-panel');
      return { width: box.width, height: box.height, card: card.width, scroll: panel.scrollWidth, client: panel.clientWidth };
    });
    assert.ok(thumb.width <= thumb.card + 1 && thumb.height <= 124 && thumb.scroll <= thumb.client + 2, JSON.stringify(thumb));
  } finally {
    await browser.close();
    await preview.close();
  }
});

test('未应用的预览会收回，上传失败会说清楚', { skip: combineSkip(skipWithoutPlaywright(), skipWithoutLocalFixtures('runs/2026-12-03-FMGPo4jD-1429-3019-798d5989/b3.r5', '_tmp/w2p6/consumer.json', '_tmp/w7-quadrant.png')), timeout: 180000 }, async () => {
  const preview = await signedPreview();
  const { browser } = await launchChromium(repoRoot, { headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(preview.url);
    await page.locator('#product[data-locale-state=ready]').waitFor();
 page.locator('#screen-trigger').click();
 page.locator('#screens button').click();
    await page.frameLocator('#product').locator('[data-device]:not([hidden]) [data-screen].is-current [role="tab"][data-tab-variant="线下赛"]:visible').click();
    await page.locator('#more-trigger').click();
    await page.locator('#debug-data').click();
    await page.locator('[data-debug-tab="screen"]').click();
    const inputs = page.locator('#debug-panel input[data-path^="bracket.offline"]');
    await inputs.first().waitFor();
    let input = inputs.first();
    for (let index = 0; index < await inputs.count(); index += 1) {
      await inputs.nth(index).focus();
      if (await page.locator('.visual-locator:visible').count()) { input = inputs.nth(index); break; }
    }
    const before = await page.evaluate(() => document.querySelector('.visual-locator') && document.getElementById('product').contentDocument.getElementById(document.querySelector('.visual-locator').dataset.nodeId).textContent);
    await input.fill('W8_PREVIEW_LEAK_REPRO');
    await page.frameLocator('#product').locator('[data-device]:not([hidden])').getByText('W8_PREVIEW_LEAK_REPRO', { exact: true }).waitFor();
    await page.locator('#close-debug').click();
    await page.waitForFunction(() => ![...document.getElementById('product').contentDocument.querySelectorAll('[data-device]:not([hidden])')].some((node) => node.textContent.includes('W8_PREVIEW_LEAK_REPRO')));
    assert.equal(before.includes('W8_PREVIEW_LEAK_REPRO'), false);
    const restored = await page.evaluate(() => {
      const id = document.querySelector('.visual-locator')?.dataset.nodeId;
      return id ? document.getElementById('product').contentDocument.getElementById(id)?.textContent : '';
    });
    assert.equal(restored, before);
    await page.locator('#more-trigger').click();
    await page.locator('#debug-data').click();
    assert.equal(await input.inputValue(), '');
    assert.equal(await page.frameLocator('#product').locator('[data-device]:not([hidden])').getByText('W8_PREVIEW_LEAK_REPRO', { exact: true }).count(), 0);

    await page.locator('#more-trigger').click();
    await page.locator('#visual-edit').click();
    await page.locator('#canvas .visual-hit[data-kind="text"]').first().click();
    await page.frameLocator('#product').locator('[contenteditable]').evaluate((node) => {
      node.textContent = '画布临时';
      node.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await page.waitForFunction(() => [...document.querySelectorAll('#debug-panel input')].some((node) => node.value === '画布临时'));
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.getElementById('product').contentDocument.querySelector('[contenteditable]'));
    assert.equal(await page.locator('#debug-panel input').evaluateAll((nodes) => nodes.some((node) => node.value === '画布临时')), false);
    assert.equal(await page.frameLocator('#product').locator('[data-device]:not([hidden])').getByText('画布临时', { exact: true }).count(), 0);

    await page.route('**/qa-preview/debug-image', (route) => route.fulfill({ status: 413, body: 'too big' }));
 page.locator('#screen-trigger').click();
 page.locator('#screens button').click();
    await page.waitForFunction(() => document.getElementById('product').contentDocument?.querySelector('[data-device]:not([hidden]) [data-screen].is-current')?.dataset.screen === '5');
    await page.locator('#canvas .visual-hit[data-kind="image"]').first().click();
    await page.locator('.visual-toolbar input[type=file]').setInputFiles(quadrant);
    await page.locator('.visual-crop-stage').waitFor();
    await page.locator('.visual-toolbar button', { hasText: '确认裁切' }).click();
    await page.waitForFunction(() => /上传失败|超过大小|413/.test(document.querySelector('#status')?.textContent || ''));
    assert.equal(await page.locator('.visual-crop-stage:visible').count(), 1);
    assert.notEqual(await page.locator('#states').inputValue(), 'debug');
  } finally {
    await browser.close();
    await preview.close();
  }
});

test('Esc 和点选位置关闭抽屉时未应用预览会收回', { skip: combineSkip(skipWithoutPlaywright(), skipWithoutLocalFixtures('runs/2026-12-03-FMGPo4jD-1429-3019-798d5989/b3.r5', '_tmp/w2p6/consumer.json')), timeout: 180000 }, async () => {
  const preview = await signedPreview();
  const { browser } = await launchChromium(repoRoot, { headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(preview.url);
    await page.locator('#product[data-locale-state=ready]').waitFor();
 page.locator('#screen-trigger').click();
 page.locator('#screens button').click();
    await page.frameLocator('#product').locator('[data-device]:not([hidden]) [data-screen].is-current [role="tab"][data-tab-variant="线下赛"]:visible').click();
    const leak = async (text, dismiss) => {
      await page.locator('#more-trigger').click();
    await page.locator('#debug-data').click();
      await page.locator('[data-debug-tab="screen"]').click();
      const inputs = page.locator('#debug-panel input[data-path^="bracket.offline"]');
      await inputs.first().waitFor();
      let input = inputs.first();
      for (let index = 0; index < await inputs.count(); index += 1) {
        await inputs.nth(index).focus();
        if (await page.locator('.visual-locator:visible').count()) { input = inputs.nth(index); break; }
      }
      const before = await page.evaluate(() => {
        const id = document.querySelector('.visual-locator')?.dataset.nodeId;
        return document.getElementById('product').contentDocument.getElementById(id).textContent;
      });
      await input.fill(text);
      await page.frameLocator('#product').locator('[data-device]:not([hidden])').getByText(text, { exact: true }).waitFor();
      await dismiss();
      await page.waitForFunction((leakText) => ![...document.getElementById('product').contentDocument.querySelectorAll('[data-device]:not([hidden])')].some((node) => node.textContent.includes(leakText)), text);
      assert.equal(await page.locator('.visual-locator:visible').count(), 0);
      const restored = await page.evaluate(() => {
        const id = document.querySelector('.visual-locator')?.dataset.nodeId;
        return id ? document.getElementById('product').contentDocument.getElementById(id)?.textContent : '';
      });
      assert.equal(restored, before);
      if (await page.locator('#locate[aria-pressed="true"]').count()) await page.locator('#locate').click();
      await page.locator('#more-trigger').click();
    await page.locator('#debug-data').click();
      assert.equal(await input.inputValue(), '');
      await page.locator('#close-debug').click();
    };
    await leak('W8_ESC_LEAK', () => page.keyboard.press('Escape'));
    await leak('W8_LOCATE_LEAK', () => page.locator('#locate').click());
  } finally {
    await browser.close();
    await preview.close();
  }
});

test('提交成功后切标签不会把已保存的字改回去', { skip: combineSkip(skipWithoutPlaywright(), skipWithoutLocalFixtures('runs/2026-12-03-FMGPo4jD-1429-3019-798d5989/b3.r5', '_tmp/w2p6/consumer.json')), timeout: 180000 }, async () => {
  const preview = await signedPreview();
  const { browser } = await launchChromium(repoRoot, { headless: true });
  const text = 'W8_COMMIT_KEEP';
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(preview.url);
    await page.locator('#product[data-locale-state=ready]').waitFor();
 page.locator('#screen-trigger').click();
 page.locator('#screens button').click();
    await page.frameLocator('#product').locator('[data-device]:not([hidden]) [data-screen].is-current [role="tab"][data-tab-variant="线下赛"]:visible').click();
    await page.locator('#more-trigger').click();
    await page.locator('#debug-data').click();
    await page.locator('[data-debug-tab="screen"]').click();
    const inputs = page.locator('#debug-panel input[data-path^="bracket.offline"]');
    await inputs.first().waitFor();
    let input = inputs.first();
    for (let index = 0; index < await inputs.count(); index += 1) {
      await inputs.nth(index).focus();
      if (await page.locator('.visual-locator:visible').count()) { input = inputs.nth(index); break; }
    }
    const path = await input.getAttribute('data-path');
    await input.fill(text);
    await page.locator('#apply-debug').click();
    await page.waitForFunction((kept) => document.querySelector('#product')?.dataset.localeState === 'ready' && Object.values(sessionStorage).some((value) => String(value).includes(kept)), text);
    await page.frameLocator('#product').locator('[data-device]:not([hidden]) [data-screen].is-current [role="tab"][data-tab-variant="线上赛"]:visible').click();
    await page.frameLocator('#product').locator('[data-device]:not([hidden]) [data-screen].is-current [role="tab"][data-tab-variant="线下赛"]:visible').click();
    const keptInput = page.locator('#debug-panel input[data-path="' + path + '"]');
    assert.equal(await keptInput.inputValue(), text);
    await page.locator('#close-debug').click();
    await page.locator('#more-trigger').click();
    await page.locator('#debug-data').click();
    assert.equal(await keptInput.inputValue(), text);
    await page.frameLocator('#product').locator('[data-device]:not([hidden])').getByText(text, { exact: true }).first().waitFor();
    await page.locator('#apply-debug').click();
    await page.locator('#product[data-locale-state=ready]').waitFor();
    await page.waitForFunction((kept) => Object.values(sessionStorage).some((value) => String(value).includes(kept)), text);
    await page.frameLocator('#product').locator('[data-device]:not([hidden])').getByText(text, { exact: true }).first().waitFor();
  } finally {
    await browser.close();
    await preview.close();
  }
});
