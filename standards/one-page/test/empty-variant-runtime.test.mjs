// #222 PR-A ②：空态运行时行为（真数据管道）。
// - 画了空态（data-empty-for 节点，含空态变体渲染产物）：成功 0 条显示、隐藏卡片/箭头/圆点/页码；非 0 条隐藏；加载失败不显示。
// - 没画空态：0 条什么都不显示，运行时不得凭空创建「暂无内容」兜底节点。
import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { skipWithoutPlaywright } from './helpers/env.mjs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { runtime } from '../src/c-page-runtime.mjs';

const markup = (withEmpty) => '<!doctype html><html class="no-js"><head><meta name="viewport" content="width=device-width">'
  + '<style>section{display:block}[hidden]{display:none!important}</style></head><body>'
  + '<main data-device="pc"><section data-screen="1" id="screen" class="is-current">'
  + '<div id="carousel" data-carousel="cards">'
  + '<div id="list" data-node-key="data-list">'
  + '<template data-item-template><article data-carousel-item id="card"><p id="name"></p></article></template>'
  + '<article data-carousel-item id="card"><p id="name">design</p></article>'
  + '</div>'
  + '<button id="prev" data-action>prev</button><button id="next" data-action>next</button>'
  + '<span data-pager-for="carousel">01/01</span>'
  + '<div data-ind-for="carousel" id="ind"></div>'
  + (withEmpty ? '<div id="empty-face" data-empty-for="list" hidden><span id="empty-copy">COMING SOON</span></div>' : '')
  + '</div></section></main><output id="site-status" role="status"></output></body></html>';

function config(origin, mode) {
  return {
    language:'cn',
    dataUrl: origin + '/api/' + mode,
    actions:{ prev:{ type:'previous-page', targets:['carousel'] }, next:{ type:'next-page', targets:['carousel'] } },
    bindings:{
      carousel:{ pagination:{ list:'list', perPage:2 } },
      list:{ data:{ kind:'list', path:['rows'] } },
      name:{ fields:{ field:{ target:'text', path:['rows', { itemOf:'data-list' }, 'name'] } } },
    },
  };
}

async function serve(context, withEmpty) {
  // 页面本身也必须经 HTTP 提供：setContent 停在 about:blank 时 fetch 同源 API 会被浏览器拦截。
  const server = createServer((request, response) => {
    const url = new URL(request.url, 'http://x');
    const path = url.pathname;
    if (path.startsWith('/api/')) {
      const mode = path.split('/').at(-1);
      response.statusCode = mode === 'error' ? 503 : 200;
      response.setHeader('content-type', 'application/json');
      const count = { empty:0, one:1, three:3 }[mode] ?? 0;
      response.end(JSON.stringify({ rows: Array.from({ length: count }, (_, index) => ({ name:'row' + index })) }));
      return;
    }
    response.setHeader('content-type', 'text/html; charset=utf-8');
    response.end(markup(withEmpty));
  });
  server.listen(0, '127.0.0.1');
  context.after(() => { server.close(); server.closeAllConnections(); });
  await once(server, 'listening');
  return 'http://127.0.0.1:' + server.address().port;
}

async function boot(page, origin, mode) {
  await page.goto(origin + '/');
  await page.evaluate((value) => { window.OnePageConfig = value; }, config(origin, mode));
  await page.addScriptTag({ content:'(' + runtime.toString() + ')();' });
}

const matrix = [
  ['empty', 'ready'],
  ['one', 'ready'],
  ['error', 'unavailable'],
];

test('② 画了的空态：0 条显示且隐藏卡片/箭头/圆点/页码；非 0 条隐藏；失败不显示', { skip: skipWithoutPlaywright() }, async (context) => {
  const { browser } = await launchChromium();
  try {
    const origin = await serve(context, true);
    const page = await browser.newPage();
    for (const [mode, state] of matrix) {
      await boot(page, origin, mode);
      await page.waitForFunction((expected) => document.documentElement.dataset.dataState === expected, state, { timeout: 8000 });
      const result = await page.evaluate(() => {
        const empty = document.getElementById('empty-face');
        const pager = document.querySelector('[data-pager-for="carousel"]');
        const ind = document.getElementById('ind');
        const prev = document.getElementById('prev');
        const next = document.getElementById('next');
        const cards = document.querySelectorAll('#list > [data-carousel-item]:not(template)');
        const fallback = document.querySelector('.list-empty-fallback');
        return { emptyHidden: empty.hidden, pagerHidden: pager.hidden, indHidden: ind.hidden,
          prevHidden: prev.hidden, nextHidden: next.hidden, visibleCards: [...cards].filter((node) => !node.hidden).length,
          fallbackExists: Boolean(fallback), copyVisible: !empty.hidden && Boolean(document.getElementById('empty-copy')) };
      });
      if (mode === 'empty') {
        assert.equal(result.emptyHidden, false, mode + '：0 条显示空态');
        assert.equal(result.copyVisible, true, mode + '：空态内容可见');
        assert.equal(result.pagerHidden, true, mode + '：隐藏页码');
        assert.equal(result.indHidden, true, mode + '：隐藏圆点');
        assert.equal(result.prevHidden && result.nextHidden, true, mode + '：隐藏箭头');
        assert.equal(result.visibleCards, 0, mode + '：隐藏卡片');
        assert.equal(result.fallbackExists, false, mode + '：不创建兜底');
      } else {
        assert.equal(result.emptyHidden, true, mode + '：非 0 条/失败时空态隐藏');
        assert.equal(result.fallbackExists, false, mode + '：不创建兜底');
      }
    }
    await browser.close();
  } catch (error) { await browser.close().catch(() => {}); throw error; }
});

test('② 没画空态：0 条什么都不显示，无「暂无内容」兜底节点，无卡片/箭头/圆点/页码', { skip: skipWithoutPlaywright() }, async (context) => {
  const { browser } = await launchChromium();
  try {
    const origin = await serve(context, false);
    const page = await browser.newPage();
    await boot(page, origin, 'empty');
    await page.waitForFunction(() => document.documentElement.dataset.dataState === 'ready', null, { timeout: 8000 });
    const result = await page.evaluate(() => ({
      fallback: Boolean(document.querySelector('.list-empty-fallback')),
      anyNotice: [...document.querySelectorAll('[data-empty-for]')].length,
      pagerHidden: document.querySelector('[data-pager-for="carousel"]').hidden,
      indHidden: document.getElementById('ind').hidden,
      prevHidden: document.getElementById('prev').hidden,
      nextHidden: document.getElementById('next').hidden,
      visibleCards: [...document.querySelectorAll('#list > [data-carousel-item]:not(template)')].filter((node) => !node.hidden).length,
      carouselText: document.getElementById('carousel').textContent,
    }));
    assert.equal(result.fallback, false, '不得创建 .list-empty-fallback');
    assert.equal(/暂无内容|No items/.test(result.carouselText), false, 'DOM 文本里不得出现兜底文案');
    assert.equal(result.pagerHidden, true);
    assert.equal(result.indHidden, true);
    assert.equal(result.prevHidden, true);
    assert.equal(result.nextHidden, true, '0 条时 next 也必须隐藏');
    assert.equal(result.visibleCards, 0, '0 条时不得有任何可见卡片');
    assert.equal(result.anyNotice, 0, '没画空态时不得出现任何 data-empty-for 节点');
    await browser.close();
  } catch (error) { await browser.close().catch(() => {}); throw error; }
});
