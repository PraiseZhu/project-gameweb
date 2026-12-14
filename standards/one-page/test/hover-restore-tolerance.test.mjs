import assert from 'node:assert/strict';
import { test } from 'node:test';
import { skipWithoutPlaywright } from './helpers/env.mjs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { createServer } from 'node:http';
import { auditHover, cornerGlowVerdict } from '../src/c-check/browser-audit.mjs';

// D08 hover 判据修复回归（review 两项）：
// 1. cornerChanges 改为「能否被 drop-shadow 光晕解释」——文字辉光进角落放行，实色涂角落照样 fail；
// 2. unrestored：单像素差 ≤2 色阶一律视为滤镜层光栅相位噪声（不误伤）；
//    任何像素差 >2 色阶是真未复原，hover 后真不复原（filter 残留或大面积不重画）必须照样 fail。

// —— 纯逻辑：cornerGlowVerdict ——

test('cornerGlowVerdict：光晕变亮放行、实色涂装/无 shadow/变暗反例全 fail', () => {
  const filter = 'brightness(1.12) drop-shadow(rgba(255, 255, 255, 0.28) 0px 0px 6px)';
  assert.equal(cornerGlowVerdict([], filter).ok, true, '无角落样本不判失败');
  assert.equal(cornerGlowVerdict([{ before: [16, 16, 18], hovered: [19, 20, 22] }], filter).ok, true, '朝白色温和变亮可解释');
  assert.equal(cornerGlowVerdict([{ before: [16, 16, 18], hovered: [220, 30, 30] }], filter).ok, false, '实色红涂进角落不可解释');
  assert.equal(cornerGlowVerdict([{ before: [16, 16, 18], hovered: [19, 20, 22] }], 'brightness(1.12)').ok, false, '无 drop-shadow 时角落变化判失败');
  assert.equal(cornerGlowVerdict([{ before: [200, 200, 200], hovered: [20, 20, 20] }], filter).ok, false, '变暗方向相反不可解释');
  assert.equal(cornerGlowVerdict([{ before: [16, 16, 18], hovered: [150, 150, 150] }], filter).ok, false, '超幅度跳变不可解释');
});

// —— 浏览器端到端 ——

function buttonPageServer(extraStyle = '', buttonHtml = '<button class="hot" data-action="open-link"><span style="color:#fff">进入官网</span><img src="data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%2214%22 height=%2214%22%3E%3Cpath d=%22M2 2 L12 12 M12 2 L2 12%22 stroke=%22white%22 stroke-width=%222%22/%3E%3C/svg%3E" alt=""></button>') {
  return createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<meta name="viewport" content="width=device-width"><style>'
      + ':root{--hover-duration:160ms;font-size:100px}'
      + '@media (prefers-reduced-motion:reduce){:root{--hover-duration:0ms}}'
      + 'body{margin:0;background:#0a0a10}'
      + '.hot{position:absolute;left:100px;top:100px;width:106px;height:30px;border:0;background:rgba(30,30,40,.4);display:flex;align-items:center;gap:8px;cursor:pointer;padding:0 8px}'
      + '@media(hover:hover){.hot{transition:filter var(--hover-duration) ease}.hot:hover{filter:brightness(1.12) drop-shadow(0 0 6px rgba(255,255,255,.28))}}'
      + extraStyle
      + '</style>' + buttonHtml);
  });
}

async function serve(server) {
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return server.address().port;
}

test('D08 hover 修复：健康辉光按钮通过（角落辉光不误伤、光栅抖动容差内）', async (t) => {
  if (skipWithoutPlaywright(t)) return;
  const server = buttonPageServer();
  const port = await serve(server);
  const { browser } = await launchChromium();
  try {
    const page = await (await browser.newContext({ viewport: { width: 800, height: 400 } })).newPage();
    await page.goto(`http://127.0.0.1:${port}/`);
    await page.waitForTimeout(300);
    const fact = await auditHover(page, '.hot');
    assert.equal(fact.pixels.cornerChanges > 0 || fact.pixels.changed > 0, true, 'hover 必须有可见变化');
    if (fact.pixels.cornerChanges > 0) {
      assert.equal(fact.pixels.cornerVerdict.ok, true, '辉光进角落应被解释放行：' + JSON.stringify(fact.pixels.cornerVerdict).slice(0, 200));
    }
    assert.equal(fact.ok, true, '健康按钮应通过：' + JSON.stringify({ ok: fact.ok, corner: fact.pixels.cornerVerdict, unrestored: fact.pixels.unrestored, hard: fact.pixels.hardUnrestored, before: fact.before, restored: fact.restored, hovered: fact.hovered.filter }).slice(0, 400));
  } finally {
    await browser.close();
    server.close();
  }
});

test('D08 hover 修复：实色涂进角落的坏按钮照样 fail', async (t) => {
  if (skipWithoutPlaywright(t)) return;
  // 坏按钮：hover 时给按钮本身加不透明实底——角落 2x2 会被实色覆盖，辉光解释不通
  const server = buttonPageServer('.hot:hover{background:rgb(220,40,40)!important}');
  const port = await serve(server);
  const { browser } = await launchChromium();
  try {
    const page = await (await browser.newContext({ viewport: { width: 800, height: 400 } })).newPage();
    await page.goto(`http://127.0.0.1:${port}/`);
    await page.waitForTimeout(300);
    const fact = await auditHover(page, '.hot');
    assert.equal(fact.pixels.cornerVerdict.ok, false, '实色涂角落必须解释不通');
    assert.equal(fact.ok, false, '实色涂角落必须 fail');
  } finally {
    await browser.close();
    server.close();
  }
});

test('D08 hover 修复：hover 后真不复原（filter 残留）照样 fail，不被容差放过', async (t) => {
  if (skipWithoutPlaywright(t)) return;
  // 坏按钮：mouse-out 后滤镜残留——用 stuck 类锁定 hover 滤镜（模拟真实「不复原」缺陷）
  const server = buttonPageServer('', '<button class="hot" data-action="open-link" style="filter:brightness(1.12) drop-shadow(0 0 6px rgba(255,255,255,.28))"><span style="color:#fff">进入官网</span><img src="data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%2214%22 height=%2214%22%3E%3Cpath d=%22M2 2 L12 12 M12 2 L2 12%22 stroke=%22white%22 stroke-width=%222%22/%3E%3C/svg%3E" alt=""></button>');
  const port = await serve(server);
  const { browser } = await launchChromium();
  try {
    const page = await (await browser.newContext({ viewport: { width: 800, height: 400 } })).newPage();
    await page.goto(`http://127.0.0.1:${port}/`);
    await page.waitForTimeout(300);
    const fact = await auditHover(page, '.hot');
    // before/restored filter 与常态不同（永远带滤镜）：before.filter===restored.filter 但
    // before 已不是 none——hovered.filter===before.filter 导致 changed 语义破坏，
    // 核心判据必须 fail（这锁的是「滤镜残留」类不复原）。
    assert.equal(fact.ok, false, '滤镜残留按钮必须 fail：' + JSON.stringify({ before: fact.before.filter, hovered: fact.hovered.filter }).slice(0, 200));
  } finally {
    await browser.close();
    server.close();
  }
});
