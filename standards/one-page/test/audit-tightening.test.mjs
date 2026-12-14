import assert from 'node:assert/strict';
import { test } from 'node:test';
import { skipWithoutPlaywright } from './helpers/env.mjs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { createServer } from 'node:http';
import { shapeRuntimeVerdict } from '../src/c-check/browser-audit.mjs';

// 复审收口（8633473..5bdec68 审查五项）回归集：
// 1. shape-coverage 可见性必须 checkVisibility + 非零盒同时成立（visibility:hidden 假绿）；
// 2. 变体核验每面「本面可见、其它状态隐藏」——base 面始终可见的坏页必须 fail；
// 5. 审计/QA 驱动入口只在 QA 语境注册，正式产品页 dispatch 无效。

// —— 变体核验纯逻辑（shapeRuntimeVerdict）——

test('复审收口（D08 变体）：初始面在本面可见且其它状态隐藏 → pass', () => {
  const verdict = shapeRuntimeVerdict({ opened: true, inInitial: true, visibleAtT0: true,
    flipped: true, visibleInOwnState: true, hiddenInOtherStates: true });
  assert.equal(verdict.pass, true);
});

test('复审收口（D08 变体）：base 面始终显示的坏页必须判 fail（重叠渲染不能漏）', () => {
  // base 面：T0 可见（本面正确），但驱动到其它状态后仍然可见——hiddenInOtherStates=false。
  const verdict = shapeRuntimeVerdict({ opened: true, inInitial: true, visibleAtT0: true,
    flipped: true, visibleInOwnState: true, hiddenInOtherStates: false });
  assert.equal(verdict.pass, false, '初始面在其它状态下仍可见必须 fail');
  assert.match(verdict.reason, /其它状态下原语仍然可见/);
});

test('复审收口（D08 变体）：非初始面本态可见但其它态泄露同样 fail；不翻转 fail；本态不可见 fail', () => {
  assert.equal(shapeRuntimeVerdict({ opened: true, inInitial: false, visibleAtT0: false,
    flipped: true, visibleInOwnState: true, hiddenInOtherStates: true }).pass, true, '健康面通过');
  assert.equal(shapeRuntimeVerdict({ opened: true, inInitial: false, visibleAtT0: false,
    flipped: true, visibleInOwnState: true, hiddenInOtherStates: false }).pass, false, '泄露到其它状态 fail');
  assert.equal(shapeRuntimeVerdict({ opened: true, inInitial: false, visibleAtT0: false,
    flipped: false, visibleInOwnState: false, hiddenInOtherStates: true }).pass, false, '翻不进本态 fail');
  assert.equal(shapeRuntimeVerdict({ opened: true, inInitial: false, visibleAtT0: false,
    flipped: true, visibleInOwnState: false, hiddenInOtherStates: true }).pass, false, '本态不可见 fail');
  assert.equal(shapeRuntimeVerdict({ opened: true, inInitial: false, visibleAtT0: true,
    flipped: true, visibleInOwnState: true, hiddenInOtherStates: true }).pass, false, 'T0 泄露 fail');
  assert.equal(shapeRuntimeVerdict({ opened: false, inInitial: true, visibleAtT0: true,
    flipped: true, visibleInOwnState: true, hiddenInOtherStates: true }).pass, false, '弹层开不了 fail');
});

// —— 浏览器回归（本机有 playwright 时跑；CI 跳过）——

function runtimePageServer(extraHead = '') {
  return createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<meta name="viewport" content="width=device-width">' + extraHead
      + '<main data-device="pc"><section data-screen="1" id="s1">'
      + '<div id="variant-host" data-state="off">'
      + '<div data-variant-value="on" hidden inert>'
      + '<span id="face-art" style="width:56px;height:27px;position:absolute;left:0;top:0;display:block">'
      + '<svg class="art vector-art" viewBox="0 0 150 68"><path d="M0 0L150 0L150 68L0 68Z" fill="rgba(255,255,255,1)"/></svg></span></div>'
      + '<div data-variant-value="off"><p>base</p></div>'
      + '</div>'
      + '<div id="hidden-primitive" style="visibility:hidden;width:56px;height:27px">'
      + '<svg class="art vector-art" viewBox="0 0 10 10"><rect width="10" height="10" fill="#fff"/></svg></div>'
      + '</section></main>');
  });
}

test('复审收口（审计入口）：正式产品页顶层不带 qa 时 dispatch 审计事件无效', { skip: skipWithoutPlaywright() }, async () => {
  const { runtime } = await import('../src/c-page-runtime.mjs');
  const server = runtimePageServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { browser } = await launchChromium();
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const port = server.address().port;
    // 正式产品页：顶层打开、URL 不带 qa 参数。
    await page.goto('http://127.0.0.1:' + port + '/');
    await page.evaluate((src) => { window.OnePageConfig = { language: 'cn', actions: {}, components: {}, bindings: {} }; eval(src); }, '(' + runtime.toString() + ')();');
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('onepage-audit-set-variant', { detail: { hostId: 'variant-host', value: 'on' } })));
    await page.waitForTimeout(120);
    const state = await page.evaluate(() => document.getElementById('variant-host').dataset.state);
    assert.equal(state, 'off', '正式页 dispatch onepage-audit-set-variant 不得改变变体状态');
    // 对照：带 qa=1 时同一事件生效（审计/QA 语境）。
    await page.goto('http://127.0.0.1:' + port + '/?qa=1');
    await page.evaluate((src) => { window.OnePageConfig = { language: 'cn', actions: {}, components: {}, bindings: {} }; eval(src); }, '(' + runtime.toString() + ')();');
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('onepage-audit-set-variant', { detail: { hostId: 'variant-host', value: 'on' } })));
    await page.waitForTimeout(120);
    const qaState = await page.evaluate(() => document.getElementById('variant-host').dataset.state);
    assert.equal(qaState, 'on', 'QA 语境下审计事件生效');
  } finally { await browser.close(); server.close(); }
});

test('复审收口（D08 可见性）：visibility:hidden 的原语必须量出不可见（假绿回归）', { skip: skipWithoutPlaywright() }, async () => {
  // 与审计同口径的量法：checkVisibility 必须参与。旧口径（盒子非零即可见）对
  // visibility:hidden 的元素仍判 visible=true，是审查指出的假绿。
  const server = runtimePageServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { browser } = await launchChromium();
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto('http://127.0.0.1:' + server.address().port + '/');
    const fact = await page.evaluate(() => {
      const host = document.getElementById('hidden-primitive');
      const svg = host?.querySelector('svg.rect-art,svg.vector-art');
      const box = svg?.getBoundingClientRect();
      const auditVisible = Boolean(svg && svg.checkVisibility({ visibilityProperty: true }) && (box.width > 0 || box.height > 0));
      const legacyVisible = Boolean(svg && box.width > 0 && box.height > 0);
      return { auditVisible, legacyVisible };
    });
    assert.equal(fact.legacyVisible, true, '旧口径对 visibility:hidden 判可见——正是被修的假绿');
    assert.equal(fact.auditVisible, false, '新口径必须判不可见（常显宿主内隐藏原语 fail）');
  } finally { await browser.close(); server.close(); }
});

test('复审收口（D08 变体端到端）：base 面始终显示的坏页经审计口径量出泄露', { skip: skipWithoutPlaywright() }, async () => {
  // 端到端浏览器回归：造一个「base 面始终显示」的坏结构（on 面原语 svg 不在
  // 隐藏面里，而是直接常显），驱动到 on 态后量 off 态原语仍可见 → 按审计口径
  // hiddenInOtherStates=false → shapeRuntimeVerdict 判 fail。
  const { runtime } = await import('../src/c-page-runtime.mjs');
  const server = createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<meta name="viewport" content="width=device-width"><main data-device="pc"><section data-screen="1" id="s1">'
      + '<div id="variant-host" data-state="off">'
      + '<div data-variant-value="on" hidden inert><p>on face</p></div>'
      + '<div data-variant-value="off"><p>base</p></div>'
      + '</div>'
      // 坏页形态：原语画在 off 面语义里，但 DOM 上常显（不在 hidden 面内）——重叠渲染。
      + '<span id="off-face-art" style="width:56px;height:27px;position:absolute;left:0;top:0;display:block">'
      + '<svg class="art vector-art" viewBox="0 0 150 68"><path d="M0 0L150 0L150 68L0 68Z" fill="rgba(255,255,255,1)"/></svg></span>'
      + '</section></main>');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { browser } = await launchChromium();
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto('http://127.0.0.1:' + server.address().port + '/?qa=1');
    await page.evaluate((src) => { window.OnePageConfig = { language: 'cn', actions: {}, components: {}, bindings: {} }; eval(src); }, '(' + runtime.toString() + ')();');
    const measure = () => page.evaluate(() => {
      const host = document.getElementById('off-face-art');
      const svg = host?.querySelector('svg.rect-art,svg.vector-art');
      const box = svg?.getBoundingClientRect();
      return Boolean(svg && svg.checkVisibility({ visibilityProperty: true }) && (box.width > 0 || box.height > 0));
    });
    const visibleAtT0 = await measure();
    assert.equal(visibleAtT0, true, '坏页 base 面 T0 可见（本面正确的一面）');
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('onepage-audit-set-variant', { detail: { hostId: 'variant-host', value: 'on' } })));
    await page.waitForTimeout(120);
    const after = await page.evaluate(() => document.getElementById('variant-host').dataset.state);
    const visibleInOnState = await measure();
    assert.equal(after, 'on', '审计事件驱动到 on 态');
    assert.equal(visibleInOnState, true, '坏页原语在 on 态仍可见——泄露必须被量到');
    const verdict = shapeRuntimeVerdict({ opened: true, inInitial: true, visibleAtT0,
      flipped: after === 'on', visibleInOwnState: visibleAtT0, hiddenInOtherStates: !visibleInOnState });
    assert.equal(verdict.pass, false, 'base 面始终显示的坏页必须判 fail');
  } finally { await browser.close(); server.close(); }
});
