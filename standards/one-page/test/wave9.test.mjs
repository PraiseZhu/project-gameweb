import assert from 'node:assert/strict';
import { combineSkip, skipWithoutLocalFixtures, skipWithoutPlaywright } from './helpers/env.mjs';
import test from 'node:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startPreview } from '../src/d-preview.mjs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
const run = join(repoRoot, 'runs/2026-12-03-FMGPo4jD-1429-3019-798d5989');

function preview() {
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

test('右侧改字能应用到画布，隐藏标签会自动打开', { skip: combineSkip(skipWithoutPlaywright(), skipWithoutLocalFixtures('runs/2026-12-03-FMGPo4jD-1429-3019-798d5989/b3.r5', '_tmp/w2p6/consumer.json')), timeout: 180000 }, async () => {
  const server = await preview();
  const { browser } = await launchChromium(repoRoot, { headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(server.url);
    await page.locator('#product[data-locale-state=ready]').waitFor();
 page.locator('#screen-trigger').click();
 page.locator('#screens button').click();
    await page.locator('#more-trigger').click();
    await page.locator('#debug-data').click();
    await page.locator('#reset-debug').click();
    await page.locator('#product[data-locale-state=ready]').waitFor();
    if (await page.locator('#debug-panel[aria-hidden="true"]').count()) { await page.locator('#more-trigger').click(); await page.locator('#debug-data').click(); }
    await page.locator('[data-debug-tab="all"]').click();
    const title = page.locator('#debug-panel input[data-path="videos.*.title"], #debug-panel input[data-leaf="title"]').first();
    if (await title.count()) {
      await title.fill('右侧视频甲');
      await page.locator('#apply-debug').click();
      await page.locator('#product[data-locale-state=ready]').waitFor();
      assert.equal((await page.locator('#status').innerText()).includes('行编辑无效'), false);
      await page.frameLocator('#product').locator('[data-device]:not([hidden])').getByText('右侧视频甲', { exact: true }).first().waitFor();
    }
    await page.evaluate(() => {
      const frame = document.getElementById('product').contentDocument;
      const tab = [...frame.querySelectorAll('[data-device]:not([hidden]) [data-tab-variant="线下赛"]')].find((node) => node.getBoundingClientRect().width > 0);
      const screen = tab?.closest('[data-screen]');
      if (screen) document.querySelector('#screens [data-screen-target="' + screen.id + '"]')?.click();
    });
    await page.frameLocator('#product').locator('[data-device]:not([hidden]) [data-screen].is-current [role="tab"][data-tab-variant="线上赛"]:visible').click();
    if (await page.locator('#debug-panel[aria-hidden="true"]').count()) { await page.locator('#more-trigger').click(); await page.locator('#debug-data').click(); }
    await page.locator('[data-debug-tab="screen"]').click();
    const offline = page.locator('#debug-panel input[data-path^="bracket.offline"]').first();
    await offline.focus();
    await page.waitForFunction(() => document.getElementById('product').contentDocument?.querySelector('[data-device]:not([hidden]) [data-screen].is-current [data-tab-variant="线下赛"][aria-selected="true"]'));
    await page.locator('.visual-locator').waitFor();
  } finally {
    await browser.close();
    await server.close();
  }
});

test('空列表直编是新增按钮，不是左上角小方框', { skip: combineSkip(skipWithoutPlaywright(), skipWithoutLocalFixtures('runs/2026-12-03-FMGPo4jD-1429-3019-798d5989/b3.r5', '_tmp/w2p6/consumer.json')), timeout: 240000 }, async () => {
  const server = await preview();
  const { browser } = await launchChromium(repoRoot, { headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(server.url);
    await page.locator('#product[data-locale-state=ready]').waitFor();
 page.locator('#screen-trigger').click();
 page.locator('#screens button').click();
    await page.locator('#more-trigger').click();
    await page.locator('#debug-data').click();
    await page.locator('[data-debug-tab="all"]').click();
    await page.locator('[data-list-count="videos"]').locator('xpath=ancestor::div[1]').locator('button', { hasText: '空(0)' }).click();
    await page.locator('#apply-debug').click();
    await page.locator('#product[data-locale-state=ready]').waitFor();
    await page.evaluate(() => {
      const frame = document.getElementById('product').contentDocument;
      const screen = frame.querySelector('[data-device]:not([hidden]) [data-empty-for]')?.closest('[data-screen]');
      document.querySelector('#screens [data-screen-target="' + screen.id + '"]')?.click();
    });
    await page.waitForFunction(() => {
      const frame = document.getElementById('product').contentDocument;
      const screen = frame.querySelector('[data-device]:not([hidden]) [data-screen].is-current');
      return screen?.querySelector('[data-empty-for]') && !screen.querySelector('[data-empty-for]').closest('[hidden]');
    });
    await page.locator('#more-trigger').click();
    await page.locator('#visual-edit').click();
    await page.waitForFunction(() => [...document.querySelectorAll('#canvas .visual-hit')].some((node) => node.textContent.includes('新增第 1 条')));
    const checkEmptyPill = () => page.evaluate(() => {
      const layer = document.querySelector('#canvas .visual-layer');
      const lr = layer.getBoundingClientRect();
      const hits = [...document.querySelectorAll('#canvas .visual-hit')].map((node) => {
        const r = node.getBoundingClientRect();
        return {
          text: node.textContent,
          kind: node.dataset.kind,
          path: node.dataset.path,
          isAdd: node.classList.contains('visual-add'),
          left: r.left,
          top: r.top,
          right: r.right,
          bottom: r.bottom,
          width: r.width,
          height: r.height,
          insideLayer: r.left >= lr.left - 1 && r.top >= lr.top - 1 && r.right <= lr.right + 1 && r.bottom <= lr.bottom + 1,
        };
      });
      return { lr: { left: lr.left, top: lr.top, right: lr.right, bottom: lr.bottom }, hits };
    });
    const desktopPill = await checkEmptyPill();
    const videoPills = desktopPill.hits.filter((item) => item.kind === 'list' && item.path === 'videos');
    assert.equal(videoPills.length, 1, JSON.stringify(desktopPill));
    assert.ok(videoPills[0].isAdd && videoPills[0].text.includes('新增第 1 条') && videoPills[0].insideLayer, JSON.stringify(desktopPill));
    assert.equal(desktopPill.hits.filter((item) => item.kind !== 'list' && item.width <= 45 && item.height <= 45 && item.text.trim() === '文字').length, 0, JSON.stringify(desktopPill));
    // Verify narrow/short viewport also clamps uniquely inside the visual layer
    await page.locator('#viewport-tune-trigger').click();
    await page.locator('#viewport-width').fill('375');
    await page.locator('#viewport-width').dispatchEvent('change');
    await page.locator('#viewport-height').fill('360');
    await page.locator('#viewport-height').dispatchEvent('change');
    await page.locator('#viewport-tune-trigger').click();
    await page.waitForFunction(() => document.getElementById('product')?.contentWindow?.innerWidth === 375 && document.getElementById('product')?.contentWindow?.innerHeight === 360);
    await page.waitForTimeout(300);
    const narrowPill = await checkEmptyPill();
    const narrowVideoPills = narrowPill.hits.filter((item) => item.kind === 'list' && item.path === 'videos');
    assert.equal(narrowVideoPills.length, 1, JSON.stringify(narrowPill));
    assert.ok(narrowVideoPills[0].insideLayer, JSON.stringify(narrowPill));
  } finally {
    await browser.close();
    await server.close();
  }
});

test('视频清空后用设计稿的空状态', { skip: combineSkip(skipWithoutPlaywright(), skipWithoutLocalFixtures('runs/2026-12-03-FMGPo4jD-1429-3019-798d5989/b3.r5', '_tmp/w2p6/consumer.json')), timeout: 180000 }, async () => {
  const server = await preview();
  const { browser } = await launchChromium(repoRoot, { headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(server.url);
    await page.locator('#product[data-locale-state=ready]').waitFor();
 page.locator('#screen-trigger').click();
 page.locator('#screens button').click();
    await page.locator('#more-trigger').click();
    await page.locator('#debug-data').click();
    await page.locator('[data-debug-tab="all"]').click();
    await page.locator('[data-list-count="videos"]').locator('xpath=ancestor::div[1]').locator('button', { hasText: '空(0)' }).click();
    await page.locator('#apply-debug').click();
    await page.locator('#product[data-locale-state=ready]').waitFor();
    await page.evaluate(() => {
      const frame = document.getElementById('product').contentDocument;
      const screen = frame.querySelector('[data-device]:not([hidden]) [data-empty-for]')?.closest('[data-screen]');
      document.querySelector('#screens [data-screen-target="' + screen.id + '"]')?.click();
    });
    await page.waitForFunction(() => {
      const screen = document.getElementById('product').contentDocument?.querySelector('[data-device]:not([hidden]) [data-screen].is-current');
      const image = screen?.querySelector('[data-empty-for]:not([hidden]) img, [data-empty-for] img');
      return screen?.contains(screen.querySelector('[data-empty-for]')) && image?.complete && image.naturalWidth > 0 && image.closest('[data-empty-for]')?.offsetWidth > 0;
    });
    const shown = await page.locator('#product').evaluate((frame) => {
      const screen = frame.contentDocument.querySelector('[data-device]:not([hidden]) [data-screen].is-current');
      const empty = screen.querySelector('[data-empty-for]');
      const bars = [...screen.querySelectorAll('[data-nonempty-for="' + empty.getAttribute('data-empty-for') + '"]')];
      return { text: empty.textContent.includes('COMING SOON'), width: empty.querySelector('img')?.naturalWidth || 0, hiddenBars: bars.length > 0 && bars.every((node) => node.hidden || Boolean(node.closest('[hidden]'))) };
    });
    assert.equal(shown.text, true);
    assert.ok(shown.width > 0, JSON.stringify(shown));
    assert.equal(shown.hiddenBars, true);
    const placed = async () => page.locator('#product').evaluate((frame) => {
      const view = frame.contentWindow;
      const screen = frame.contentDocument.querySelector('[data-device]:not([hidden]) [data-screen].is-current');
      const empty = [...screen.querySelectorAll('[data-empty-for]')].find((node) => !node.hidden && !node.closest('[hidden]'));
      if (!empty || empty.getBoundingClientRect().width < 1) {
        return { missing: true, screen: screen?.id, nodes: [...screen.querySelectorAll('[data-empty-for]')].map((node) => ({ id: node.id, hidden: node.hidden, display: frame.contentWindow.getComputedStyle(node).display, w: node.offsetWidth })) };
      }
      const host = empty.parentElement.getBoundingClientRect();
      const rects = [empty, empty.querySelector('img'), [...empty.querySelectorAll('*')].find((node) => node.textContent.trim() === 'COMING SOON')].map((node) => node.getBoundingClientRect());
      const inside = (rect) => rect && rect.width > 0 && rect.top >= host.top - 5 && rect.bottom <= host.bottom + 5 && rect.top >= 0 && rect.bottom <= view.innerHeight;
      const emp = rects[0];
      return { flags: rects.map((rect) => rect && { top: Math.round(rect.top), bottom: Math.round(rect.bottom), ok: inside(rect) }), host: { top: Math.round(host.top), bottom: Math.round(host.bottom) }, view: view.innerHeight, center: Math.abs((emp.left + emp.right) / 2 - (host.left + host.right) / 2) };
    });
    const pc = await placed();
    assert.ok(pc.flags.every((item) => item?.ok), JSON.stringify(pc));
    assert.ok(pc.center <= 30, JSON.stringify(pc));
    await page.locator('#viewport-tune-trigger').click();
    await page.locator('#viewport-width').fill('375');
    await page.locator('#viewport-width').blur();
    await page.locator('#viewport-tune-trigger').click();
    await page.evaluate(() => {
      const frame = document.getElementById('product').contentDocument;
      const screen = frame.querySelector('[data-device]:not([hidden]) [data-empty-for]')?.closest('[data-screen]');
      document.querySelector('#screens [data-screen-target="' + screen.id + '"]')?.click();
    });
    await page.waitForFunction(() => {
      const image = document.getElementById('product').contentDocument?.querySelector('[data-device]:not([hidden]) [data-screen].is-current [data-empty-for] img');
      return image?.complete && image.naturalWidth > 0;
    });
    const mobile = await placed();
    assert.ok(mobile.flags.every((item) => item?.ok), JSON.stringify(mobile));
    assert.ok(mobile.center <= 30, JSON.stringify(mobile));
  } finally {
    await browser.close();
    await server.close();
  }
});

test('连续两张图可以直接应用到画布', { skip: combineSkip(skipWithoutPlaywright(), skipWithoutLocalFixtures('runs/2026-12-03-FMGPo4jD-1429-3019-798d5989/b3.r5', '_tmp/w2p6/consumer.json', '_tmp/w7-quadrant.png', '_tmp/w9-noisy.png')), timeout: 300000 }, async () => {
  const server = await preview();
  const { browser } = await launchChromium(repoRoot, { headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(server.url);
    await page.locator('#product[data-locale-state=ready]').waitFor();
    await page.locator('#states').selectOption('sample-0', { force: true });
    await page.locator('#product[data-locale-state=ready]').waitFor();
 page.locator('#screen-trigger').click();
 page.locator('#screens button').click();
    await page.waitForFunction(() => document.getElementById('product').contentDocument?.querySelector('[data-device]:not([hidden]) [data-screen].is-current')?.dataset.screen === '5');
    await page.locator('#more-trigger').click();
    await page.locator('#debug-data').click();
    await page.locator('[data-debug-tab="all"]').click();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const files = page.locator('input[data-leaf="avatar"] + .image-card input[type=file]');
    const rowOf = (index) => files.nth(index).evaluate((node) => node.closest('.image-card')?.previousElementSibling?.dataset.row || '');
    let first = -1;
    for (let index = 0; index < await files.count(); index += 1) {
      await files.nth(index).setInputFiles(join(repoRoot, '_tmp/w7-quadrant.png'));
      try {
        await page.locator('.visual-crop-stage:visible').waitFor({ timeout: 800 });
        first = index;
        break;
      } catch { /* 这一张不在当前画面上 */ }
    }
    assert.ok(first >= 0, '第一张没有打开页面裁切');
    const firstRow = await rowOf(first);
    await page.locator('#product').evaluate((frame) => {
      const images = [...frame.contentDocument.querySelectorAll('[data-device]:not([hidden]) [data-screen].is-current [data-field-key="avatar"] img')];
      (images[1] || images[0])?.scrollIntoView({ block: 'center' });
    });
    await page.locator('.visual-toolbar button', { hasText: '确认裁切' }).click();
    await page.waitForTimeout(100);
    let second = -1;
    for (let index = 0; index < await files.count(); index += 1) {
      if (await rowOf(index) === firstRow) continue;
      second = index;
      break;
    }
    assert.ok(second >= 0);
    const secondRow = await rowOf(second);
    await files.nth(second).setInputFiles(join(repoRoot, '_tmp/w9-noisy.png'));
    await page.locator('#apply-debug').click();
    await page.waitForFunction(() => new Set([...document.querySelectorAll('input[data-leaf="avatar"]')].map((node) => node.value).filter((value) => value.includes('/qa-preview/debug-image/'))).size >= 2);
    await page.locator('#product[data-locale-state=ready]').waitFor();
    const status = await page.locator('#status, .debug-error').allInnerTexts();
    assert.deepEqual(errors, [], JSON.stringify({ status }));
    const rows = await page.locator('input[data-leaf="avatar"]').evaluateAll((nodes, wanted) => Object.fromEntries(wanted.map((row) => [row, nodes.filter((node) => node.dataset.row === row).map((node) => node.value)])), [firstRow, secondRow]);
    const pick = (row) => (rows[row] || []).find((value) => value.includes('/qa-preview/debug-image/')) || '';
    assert.match(pick(firstRow), /\/qa-preview\/debug-image\//, JSON.stringify({ rows, status, firstRow, secondRow }));
    assert.match(pick(secondRow), /\/qa-preview\/debug-image\//, JSON.stringify({ rows, status }));
    assert.notEqual(pick(firstRow), pick(secondRow));
    await page.locator('#tile').click();
    await page.waitForFunction(() => {
      const frames = [...document.querySelectorAll('iframe')];
      const ready = frames.map((frame) => new Set([...(frame.contentDocument?.images ?? [])].filter((node) => node.currentSrc.includes('/qa-preview/debug-image/') && node.complete && node.naturalWidth > 0).map((node) => node.currentSrc)).size);
      return frames.length >= 2 && ready.filter((count) => count >= 2).length >= 2;
    });
  } finally {
    await browser.close();
    await server.close();
  }
});
