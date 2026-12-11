import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { measureAssets } from '../src/assets-manifest.mjs';
import { dedupeStored } from '../src/c-assets.mjs';
import { buildPage } from '../src/c-page-render.mjs';
import { runtime } from '../src/c-page-runtime.mjs';
import { collectDataFields, designHints } from '../src/data-contract.mjs';
import { deriveObligations } from '../src/obligations.mjs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { skipWithoutPlaywright } from './helpers/env.mjs';

const node = (id, role, extra = {}) => ({ id, role, status: 'determined', scope: 'page', name: role + '/' + id, ancestorIds: [], ...extra });

test('页码字段不进合同并只出一条提示，普通字段还在', () => {
  const inventory = { nodes: [
    node('sec', 'sec'),
    node('pager', 'dyn', { part: 'pager', ancestorIds: ['sec'], name: 'dyn/页码@part=pager@field=页码', bindings: { field: { path: ['页码'], target: 'text' } } }),
    node('name', 'copy', { ancestorIds: ['sec'], bindings: { field: { path: ['name'], target: 'text' } } }),
    node('outer', 'btn', { parentId: 'sec', ancestorIds: ['sec'], name: 'btn/外层' }),
    node('inner', 'btn', { parentId: 'outer', ancestorIds: ['sec', 'outer'], name: 'btn/内层' }),
  ], attachments: { modals: [{ id: 'm', nodes: [
    node('m', 'modal', { scope: 'modal:m' }),
    node('m-outer', 'btn', { parentId: 'm', scope: 'modal:m', name: 'btn/弹窗外层' }),
    node('m-inner', 'btn', { parentId: 'm-outer', scope: 'modal:m', name: 'btn/弹窗内层' }),
  ] }] } };
  const fields = collectDataFields({ pc: inventory });
  assert.equal(fields.some((row) => row.path === '页码'), false);
  assert.equal(fields.some((row) => row.path === 'name'), true);
  const hints = designHints({ pc: inventory });
  assert.deepEqual(hints.map((row) => row.kind), ['pager-field', 'nested-button']);
  assert.deepEqual(hints.find((row) => row.kind === 'nested-button').locations.map((row) => row.nodeId), ['inner', 'm-inner']);
  assert.equal(hints.every((row) => row.blocking === false), true);
});

test('按钮里的按钮不出义务，渲染成图形，点击仍走外层', { skip: skipWithoutPlaywright() }, async () => {
  const scope = { scopeVersion: 'a'.repeat(64), fileVersion: '1', languages: ['cn'], baseLanguage: 'cn' };
  const link = { type: 'open-link', key: 'social', url: 'https://onepage.internal/social', source: 'figma:name:@link' };
  const inventory = { nodes: [
    node('sec', 'sec', { label: '1', box: { x: 0, y: 0, w: 750, h: 1624 }, parentBox: { x: 0, y: 0, w: 750, h: 1624 }, pageBox: { x: 0, y: 0, w: 750, h: 1624 } }),
    node('outer', 'btn', { parentId: 'sec', ancestorIds: ['sec'], action: link, type: 'INSTANCE', box: { x: 0, y: 0, w: 72, h: 72 }, parentBox: { x: 0, y: 0, w: 72, h: 72 }, pageBox: { x: 0, y: 0, w: 72, h: 72 } }),
    node('inner', 'btn', { parentId: 'outer', ancestorIds: ['sec', 'outer'], action: link, type: 'VECTOR', box: { x: 8, y: 8, w: 56, h: 56 }, parentBox: { x: 8, y: 8, w: 56, h: 56 }, pageBox: { x: 8, y: 8, w: 56, h: 56 } }),
  ], relations: [], attachments: {} };
  const obligations = deriveObligations({ scope, inventories: { mobile: inventory }, config: {}, frozenPackSha256: 'b'.repeat(64) });
  assert.equal(obligations.obligations.some((row) => row.subject?.id === 'inner'), false);
  const font = { sha256: '9'.repeat(64), faces: ['Face/400'], path: 'css/font/' + '9'.repeat(64) + '.woff2' };
  const built = buildPage({ baseLanguage: 'cn', ends: ['mobile'], pairing: {}, tabDeclarations: [], obligations,
    manifest: { fonts: [font], assets: [] }, inventories: { mobile: { ...inventory, fonts: { resources: { face: { digest: 'sha256:' + font.sha256, axes: { wght: { min: 100, max: 900 } } } } } } } });
  const id = (key) => built.trace.nodes.find((row) => row.nodeId === key).domId;
  const html = built.files['cn.html'];
  assert.equal([...html.matchAll(/<button\b/g)].length, 1);
  assert.match(html, new RegExp('<button[^>]*id="' + id('outer') + '"'));
  assert.doesNotMatch(html, new RegExp('<button[^>]*id="' + id('inner') + '"'));
  const { browser } = await launchChromium();
  try {
    const page = await browser.newPage();
    await page.setContent(html.replace(/src="js\/[^"]+"/g, ''));
    const config = JSON.parse(JSON.parse(built.files['js/config.js'].match(/JSON\.parse\(("(?:\\.|[^"])*")\)/)[1]));
    const opened = await page.evaluate((payload) => {
      window.opened = [];
      window.open = (url) => window.opened.push(url);
      window.OnePageConfig = payload.config;
      const run = new Function('return (' + payload.runtime + ')();');
      run();
      document.getElementById(payload.inner).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      return window.opened;
    }, { config, runtime: runtime.toString(), inner: id('inner') });
    assert.deepEqual(opened, ['https://onepage.internal/social']);
  } finally { await browser.close(); }
});

test('多页指示条用稿上的选中和未选中图', { skip: skipWithoutPlaywright() }, async () => {
  const { browser } = await launchChromium();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
    await page.setContent('<div data-device="pc"><section id="s" data-screen="1" class="is-current"><div id="owner" data-carousel="c"><div id="list">'
      + '<div data-carousel-item data-item-key="a"></div><div data-carousel-item data-item-key="b"></div><div data-carousel-item data-item-key="c"></div></div></div>'
      + '<div data-ind-for="owner"><span data-carousel-design><span data-ind-selected>ON</span><span>OFF</span></span></div></section></div>');
    await page.evaluate((config) => { window.OnePageConfig = config; }, { language: 'zh-CN', actions: {}, components: {},
      bindings: { owner: { pagination: { kind: 'cards', list: 'list', perPage: 1 } } } });
    await page.addScriptTag({ content: '(' + runtime.toString() + ')();' });
    const marks = await page.locator('[data-carousel-page]').evaluateAll((nodes) => nodes.map((node) => node.dataset.indArtwork + ':' + node.textContent));
    assert.deepEqual(marks, ['selected:ON', 'idle:OFF', 'idle:OFF']);
  } finally { await browser.close(); }
});

test('同内容素材只留一份，体积按去重后计并写明原图', () => {
  const root = mkdtempSync(join(tmpdir(), 'c3-dedupe-'));
  try {
    writeFileSync(join(root, 'a.webp'), 'same');
    writeFileSync(join(root, 'b.webp'), 'same');
    writeFileSync(join(root, 'a.png'), 'png');
    writeFileSync(join(root, 'b.png'), 'png');
    const described = (path, sha) => ({ path, bytes: path.endsWith('.png') ? 3 : 4, sha256: sha });
    const assets = dedupeStored(root, [
      { ...described('a.webp', 'web'), original: described('a.png', 'raw') },
      { ...described('b.webp', 'web'), original: described('b.png', 'raw') },
    ]);
    assert.deepEqual(assets.map((row) => [row.path, row.original.path]), [['a.webp', 'a.png'], ['a.webp', 'a.png']]);
    const measured = measureAssets([
      { path: 'assets/a.webp', bytes: 70_000_000 },
      { path: 'assets/retained/original/figma/a.png', bytes: 60_000_000 },
      { path: 'assets/a.webp', bytes: 70_000_000 },
      { path: 'assets/retained/original/figma/a.png', bytes: 60_000_000 },
    ]);
    assert.equal(measured.totalBytes, 130_000_000);
    assert.equal(measured.warnings[0].beforeBytes, 260_000_000);
    assert.equal(measured.warnings[0].originalEntries, 2);
    assert.equal(measured.warnings[0].originalBytes, 60_000_000);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
