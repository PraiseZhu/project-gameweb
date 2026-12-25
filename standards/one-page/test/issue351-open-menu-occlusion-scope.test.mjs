// issue #351 回归：toggle-menu 展开态测量只核验弹层作用域内文案，不重复测量被合法覆盖的底层屏文案；
// 同时确保常态遮挡与弹层内真实遮挡仍必须被拦截。夹具、域名与几何均为通用合成，不引用真实项目数据。
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { measureLocale } from '../src/e-multilang/e-check.mjs';
import { planAdjustments } from '../src/e-multilang/e-build.mjs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { skipWithoutPlaywright } from './helpers/env.mjs';

function makePage({ baseOccluded = false, menuOccluded = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'issue351-'));
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<link rel="icon" href="data:,">
<style>
html,body{margin:0;font:16px sans-serif}
.screen{position:relative;width:1280px;height:720px;overflow:hidden}
.copy{position:absolute;font-size:20px;line-height:24px;white-space:nowrap;color:#000}
#copy-base{left:60px;top:120px}
#toggle-menu{position:absolute;left:20px;top:20px;z-index:30}
#menu-panel{position:absolute;left:0;top:0;width:640px;height:480px;background:rgba(0,0,0,0.8);z-index:20}
#copy-menu{left:100px;top:220px;color:#fff}
#base-occluder{position:absolute;left:40px;top:100px;width:300px;height:100px;background:#000;z-index:40}
#menu-occluder{position:absolute;left:80px;top:200px;width:320px;height:100px;background:#000;z-index:40}
</style>
</head>
<body>
<div data-device="pc">
<section class="screen is-current" data-screen="one" id="screen-one">
  <p class="copy" id="copy-base">Base copy</p>
  <button id="toggle-menu" data-action type="button">Menu</button>
  ${baseOccluded ? '<div id="base-occluder"></div>' : ''}
  <div id="menu-panel" data-menu hidden>
    <p class="copy" id="copy-menu">Menu copy</p>
    ${menuOccluded ? '<div id="menu-occluder"></div>' : ''}
  </div>
</section>
</div>
<script>
window.OnePageConfig = { actions: { 'toggle-menu': { type:'toggle-menu', targets:['menu-panel'] } }, bindings:{}, social:{} };
document.getElementById('toggle-menu').addEventListener('click', () => {
  const panel = document.getElementById('menu-panel');
  panel.hidden = !panel.hidden;
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') document.getElementById('menu-panel').hidden = true;
});
</script>
</body>
</html>`;
  writeFileSync(join(root, 'en.html'), html);
  const locale = {
    lang: 'en', tag: 'en',
    rows: [
      { end: 'pc', id: 'copy-base', untranslated: true },
      { end: 'pc', id: 'copy-menu', untranslated: true },
    ],
    rules: new Set(), lists: { adjustments: [] },
  };
  const meta = { ends: ['pc'] };
  return { root, locale, meta, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test('issue #351 正例：toggle-menu 展开态只测弹层内文案，被合法覆盖的底层屏 copy 不重复测入也不报遮挡',
  { skip: skipWithoutPlaywright() }, async () => {
    const fixture = makePage();
    try {
      const { browser } = await launchChromium();
      try {
        const measured = await measureLocale(browser, fixture.root, fixture.locale, fixture.meta);
        const normal = measured.filter((record) => record.state === 'screen-one');
        const expanded = measured.filter((record) => record.state === 'screen-one:toggle-menu');
        assert.ok(normal.length > 0, '常态必须完成测量');
        assert.ok(expanded.length > 0, '展开态必须完成测量');
        for (const record of normal) {
          const base = record.rows.find((row) => row.id === 'copy-base');
          assert.ok(base, '常态应测到底层屏 copy');
          assert.equal(base.occluded, false, '常态底层屏 copy 未被遮挡');
        }
        for (const record of expanded) {
          assert.ok(!record.rows.some((row) => row.id === 'copy-base'),
            '菜单展开态不应把作用域外底层屏 copy 重复测入');
          const menuCopy = record.rows.find((row) => row.id === 'copy-menu');
          assert.ok(menuCopy, '展开态应测到菜单面板内 copy');
          assert.equal(menuCopy.occluded, false, '菜单面板内 copy 未被遮挡');
        }
        assert.deepEqual(planAdjustments(fixture.locale, measured, 0), [],
          '正例不应产生 broken 或抛出遮挡');
      } finally {
        await browser.close();
      }
    } finally {
      fixture.cleanup();
    }
  });

test('issue #351 反例：常态下不透明兄弟元素遮挡底层屏 copy 仍必须拦截',
  { skip: skipWithoutPlaywright() }, async () => {
    const fixture = makePage({ baseOccluded: true });
    try {
      const { browser } = await launchChromium();
      try {
        const measured = await measureLocale(browser, fixture.root, fixture.locale, fixture.meta);
        const normal = measured.filter((record) => record.state === 'screen-one');
        assert.ok(normal.length > 0);
        for (const record of normal) {
          const base = record.rows.find((row) => row.id === 'copy-base');
          assert.ok(base, '常态应测到底层屏 copy');
          assert.equal(base.occluded, true, '常态下被不透明兄弟元素覆盖必须报遮挡');
        }
        assert.throws(() => planAdjustments(fixture.locale, measured, 0), /外语文案被遮挡/);
      } finally {
        await browser.close();
      }
    } finally {
      fixture.cleanup();
    }
  });

test('issue #351 反例：展开菜单面板内部文案被不透明兄弟元素遮挡仍必须拦截',
  { skip: skipWithoutPlaywright() }, async () => {
    const fixture = makePage({ menuOccluded: true });
    try {
      const { browser } = await launchChromium();
      try {
        const measured = await measureLocale(browser, fixture.root, fixture.locale, fixture.meta);
        const expanded = measured.filter((record) => record.state === 'screen-one:toggle-menu');
        assert.ok(expanded.length > 0);
        for (const record of expanded) {
          const menuCopy = record.rows.find((row) => row.id === 'copy-menu');
          assert.ok(menuCopy, '展开态应测到菜单面板内 copy');
          assert.equal(menuCopy.occluded, true, '展开菜单面板内被不透明兄弟元素覆盖必须报遮挡');
        }
        assert.throws(() => planAdjustments(fixture.locale, measured, 0), /外语文案被遮挡/);
      } finally {
        await browser.close();
      }
    } finally {
      fixture.cleanup();
    }
  });
