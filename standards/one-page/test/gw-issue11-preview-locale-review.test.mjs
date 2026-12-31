import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { browserCaseMs } from './browser-test-budget.mjs';
import { skipWithoutPlaywright } from './helpers/env.mjs';
import { translationIndex } from '../src/e-multilang/locale-copy-audit.mjs';
import { localeHtml } from '../src/e-multilang/locale-html.mjs';
import { showGuide } from '../qa-shell/multilang-guide.mjs';
import { clearPendingReviewHighlight, syncPendingReviewHighlight } from '../qa-shell/qa-chrome.mjs';
import { missingParts } from '../src/g-package/cleanliness-audit.mjs';

// gw #11 P0 回归：临时表未确认译文（confirmed:false）在制作与 QA 预览必须有
// 「待审」标记与独立导览清单；带字图片与独立文案分口径列示，切回简中仍走基础语页。
test('gw11: translationIndex 保留译文确认状态与来源版本，供预览标记待审', () => {
  const row = { end: 'pc', nodeId: 'copy-1', characters: '立即参与', byLang: { en: 'Join Now' },
    confirmed: false, sourceVersion: 'b3-v7' };
  const index = translationIndex({ matched: [row], pending: [] }, 'en');
  const value = index.get(JSON.stringify(['pc', 'copy-1']));
  assert.equal(value.confirmed, false);
  assert.equal(value.sourceVersion, 'b3-v7');
  const formal = translationIndex({ matched: [{ ...row, confirmed: true }], pending: [] }, 'en')
    .get(JSON.stringify(['pc', 'copy-1']));
  assert.equal(formal.confirmed, true);
});

function fakeDocument() {
  const make = (tag) => ({
    tag, textContent: '', children: [], listeners: [],
    dataset: {},
    append(...items) { this.children.push(...items); },
    addEventListener(name, fn) { this.listeners.push({ name, fn }); },
  });
  return { createElement: make };
}

test('gw11: 多语导览单列「待审译文」并保持未译与缺图分口径', () => {
  const previous = globalThis.document;
  globalThis.document = fakeDocument();
  try {
    const container = { children: [], append(...items) { this.children.push(...items); } };
    const guide = {
      en: {
        missingTranslations: [{ id: 'copy-missing' }],
        missingImages: [{ id: 'img-missing' }],
        pendingReviews: [{ id: 'copy-pending', sourceVersion: 'b3-v7' }],
        adjustments: [],
        translationWarnings: [],
      },
    };
    showGuide(container, guide, () => {});
    const summaries = container.children.map((group) => group.children[0].textContent);
    assert.ok(summaries.some((text) => /待审译文 \(1\)/.test(text)), summaries.join(' | '));
    assert.ok(summaries.some((text) => /未译 \(1\)/.test(text)));
    assert.ok(summaries.some((text) => /缺外语图 \(1\)/.test(text)));
    const pending = container.children.find((group) => /待审译文/.test(group.children[0].textContent));
    assert.equal(pending.children[1].textContent.includes('copy-pending'), true);
  } finally {
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
  }
});

test('gw11: 旧版导览数据缺 pendingReviews 时仍渲染四类，不崩不误报', () => {
  const previous = globalThis.document;
  globalThis.document = fakeDocument();
  try {
    const container = { children: [], append(...items) { this.children.push(...items); } };
    const guide = { en: { missingTranslations: [], missingImages: [], adjustments: [], translationWarnings: [] } };
    showGuide(container, guide, () => {});
    assert.equal(container.children.length, 4);
  } finally {
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
  }
});

test('gw11: 待审标记判定识别 confirmed:false / row.review=pending', async () => {
  const mod = await import('../src/e-multilang/locale-copy-audit.mjs');
  assert.equal(typeof mod.isPendingReviewRow, 'function');
  assert.equal(mod.isPendingReviewRow({ confirmed: false }), true);
  assert.equal(mod.isPendingReviewRow({ review: 'pending' }), true);
  assert.equal(mod.isPendingReviewRow({ confirmed: true }), false);
  assert.equal(mod.isPendingReviewRow({}), false);
});

function fakePreviewDocument(hasPending) {
  const head = { children: [], appendChild(node) { this.children.push(node); node.parentNode = this; },
    removeChild(node) { this.children = this.children.filter((row) => row !== node); node.parentNode = null; } };
  const doc = {
    head,
    pending: Boolean(hasPending),
    style: null,
    createElement(tag) { return { tag, id: '', textContent: '', parentNode: null, remove() { this.parentNode?.removeChild(this); } }; },
    getElementById(id) { return head.children.find((node) => node.id === id) ?? null; },
    querySelector(selector) { return selector === '[data-copy-review="pending"]' && doc.pending ? { id: 'pending-copy' } : null; },
  };
  return doc;
}

test('gw11: QA 预览壳仅向 iframe 注入待审橙色虚线高亮，切回简中/无待审项卸载无残留', () => {
  const doc = fakePreviewDocument(true);
  assert.equal(syncPendingReviewHighlight(doc), true);
  assert.equal(doc.head.children.length, 1);
  const style = doc.head.children[0];
  assert.equal(style.id, 'qa-pending-review-highlight');
  assert.match(style.textContent, /data-copy-review="pending"/);
  assert.match(style.textContent, /3px dashed #f5a524/);
  // 重复同步幂等，不叠加多份样式
  assert.equal(syncPendingReviewHighlight(doc), true);
  assert.equal(doc.head.children.length, 1);
  // 切到无待审的简中页：同步时自动卸载旧高亮样式
  assert.equal(syncPendingReviewHighlight(doc), true);
  doc.pending = false;
  assert.equal(syncPendingReviewHighlight(doc), false);
  assert.equal(doc.head.children.length, 0);
  // 加载/错误态显式清理
  doc.pending = true;
  syncPendingReviewHighlight(doc);
  assert.equal(clearPendingReviewHighlight(doc), true);
  assert.equal(doc.head.children.length, 0);
  assert.equal(clearPendingReviewHighlight(doc), false);
});

test('gw11: 交付审计 missingParts 对 data-copy-review=pending 出 R243 提醒且不误报非 pending', () => {
  const root = mkdtempSync(join(tmpdir(), 'gw11-missing-parts-'));
  try {
    writeFileSync(join(root, 'en.html'), '<p id="pending-copy" data-copy-review="pending">Join Now</p>\n'
      + '<p id="confirmed-copy" data-copy-review="confirmed">Done</p>\n');
    const warnings = missingParts(root, { 'en.html': {} });
    assert.deepEqual(warnings, [{ code: 'R243', file: 'en.html', marker: 'data-copy-review="pending"', id: 'pending-copy', line: 1 }]);
    const clean = join(root, 'clean');
    mkdirSync(clean);
    writeFileSync(join(clean, 'en.html'), '<p id="ok">Done</p>');
    assert.deepEqual(missingParts(clean, { 'en.html': {} }), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('gw11: 真实 Chromium localeHtml 只给待审普通文案与输入框打标，未标记/旧数据不误标且不改入参',
  { skip: skipWithoutPlaywright(), timeout: browserCaseMs }, async () => {
    const { browser } = await launchChromium();
    try {
      const context = await browser.newContext({ serviceWorkers: 'block' });
      await context.route('**/*', (route) => route.abort());
      const page = await context.newPage();
      const source = '<!doctype html><html lang="zh-CN"><head><title>首页</title>'
        + '<script src="js/config.js" defer></script></head>'
        + '<body><h1 id="title"><span data-slogan-ink>首页</span></h1>'
        + '<p id="copy-pending">立即参与</p>'
        + '<input id="input-pending" placeholder="请输入手机号" aria-label="请输入手机号">'
        + '<p id="copy-unmarked">了解更多</p>'
        + '<input id="input-unmarked" placeholder="请输入昵称" aria-label="请输入昵称">'
        + '<p id="copy-old">旧版文案</p></body></html>';
      const rows = [
        { id: 'title', source: '首页', text: 'Home' },
        { id: 'copy-pending', source: '立即参与', text: 'Join Now', review: 'pending', sourceVersion: 'b3-v7' },
        { id: 'input-pending', source: '请输入手机号', text: 'Enter phone', confirmed: false, sourceVersion: 'b3-v8' },
        { id: 'copy-unmarked', source: '了解更多', text: 'Learn More' },
        { id: 'input-unmarked', source: '请输入昵称', text: 'Enter nickname' },
        // 旧版数据缺少 confirmed 与 review 字段：不能误标待审。
        { id: 'copy-old', source: '旧版文案', text: 'Old copy' },
      ];
      const before = JSON.stringify(rows);
      const html = await localeHtml(page, source, { lang: 'en', tag: 'en', images: [], rows }, 'zh-CN');
      assert.equal(JSON.stringify(rows), before, 'localeHtml 不得改写调用方 rows');
      await page.setContent(html);
      assert.equal(await page.locator('html').getAttribute('lang'), 'en');
      assert.equal(await page.locator('#title span').textContent(), 'Home');
      assert.equal(await page.locator('#title').getAttribute('data-copy-review'), null);
      assert.equal(await page.locator('#copy-pending').textContent(), 'Join Now');
      assert.equal(await page.locator('#copy-pending').getAttribute('data-copy-review'), 'pending');
      assert.equal(await page.locator('#input-pending').getAttribute('placeholder'), 'Enter phone');
      assert.equal(await page.locator('#input-pending').getAttribute('aria-label'), 'Enter phone');
      assert.equal(await page.locator('#input-pending').getAttribute('data-copy-review'), 'pending');
      assert.equal(await page.locator('#copy-unmarked').textContent(), 'Learn More');
      assert.equal(await page.locator('#copy-unmarked').getAttribute('data-copy-review'), null);
      assert.equal(await page.locator('#input-unmarked').getAttribute('placeholder'), 'Enter nickname');
      assert.equal(await page.locator('#input-unmarked').getAttribute('data-copy-review'), null);
      assert.equal(await page.locator('#copy-old').textContent(), 'Old copy');
      assert.equal(await page.locator('#copy-old').getAttribute('data-copy-review'), null);
      assert.equal(await page.locator('[data-copy-review="pending"]').count(), 2);
    } finally {
      await browser.close();
    }
  });
