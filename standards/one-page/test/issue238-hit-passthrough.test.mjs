import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { skipWithoutPlaywright } from './helpers/env.mjs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';

const renderSource = () => readFileSync(new URL('../src/c-page-render.mjs', import.meta.url), 'utf8');

test('issue #238 渲染契约：无交互容器 pointer-events:none，交互元素统一恢复 auto', () => {
  const source = renderSource();
  // 无交互结构容器的判定与输出
  assert.match(source, /hasInteractiveSubtree/);
  assert.match(source, /passive \? 'none'/);
  // 交互元素恢复命中的统一 CSS（button/input 在 none 子树里同样点不到，必须显式恢复）
  assert.match(source, /\[data-action\],\[data-tab-group\],\[data-carousel-page\],\[data-dynamic-link\],input\[data-input-kind\]\{pointer-events:auto\}/);
  // 弹层 overlay/menu 与分屏不参与被动化
  assert.match(source, /!\['sec', 'modal'\]\.includes\(node\.role\)/);
});

test('issue #238 真实命中：透明满幅容器盖在按钮上方时按钮仍可点', { skip: skipWithoutPlaywright() }, async () => {
  const { browser } = await launchChromium();
  try {
    const page = await browser.newPage();
    // 复刻渲染层产物形态：满幅无交互容器 z-index 高盖住按钮，按钮带 data-action
    await page.setContent(`
      <style>
        [data-action],[data-tab-group],[data-carousel-page],[data-dynamic-link],input[data-input-kind]{pointer-events:auto}
        .cover{position:absolute;inset:0;width:100%;height:100%;z-index:7;pointer-events:none}
        .btn{position:absolute;left:20px;top:20px;width:80px;height:40px;z-index:6}
      </style>
      <button class="btn" id="social" data-action type="button">社媒</button>
      <div class="cover" id="time-cover">
        <div style="position:absolute;left:200px;top:200px;width:50px;height:20px">时间文字</div>
      </div>`);
    const facts = await page.evaluate(() => {
      const btn = document.getElementById('social');
      const box = btn.getBoundingClientRect();
      const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      let clicks = 0;
      btn.addEventListener('click', () => { clicks += 1; });
      btn.click();
      // 容器空白处应穿透到下层（命中不是容器自身）
      const probe = document.elementFromPoint(innerWidth / 2, innerHeight - 10);
      return {
        hitsButton: hit === btn,
        clicked: clicks === 1,
        probeNotCover: probe?.id !== 'time-cover',
      };
    });
    assert.deepEqual(facts, { hitsButton: true, clicked: true, probeNotCover: true });
  } finally { await browser.close(); }
});

test('issue #238 交互后代在 none 容器内仍可点（显式 auto 恢复）', { skip: skipWithoutPlaywright() }, async () => {
  const { browser } = await launchChromium();
  try {
    const page = await browser.newPage();
    await page.setContent(`
      <style>
        [data-action],[data-tab-group],[data-carousel-page],[data-dynamic-link],input[data-input-kind]{pointer-events:auto}
        .passive{position:absolute;inset:0;width:300px;height:300px;pointer-events:none}
      </style>
      <div class="passive">
        <button id="inner" data-action type="button" style="position:absolute;left:20px;top:20px;width:80px;height:40px">内按钮</button>
      </div>`);
    const facts = await page.evaluate(() => {
      const btn = document.getElementById('inner');
      const box = btn.getBoundingClientRect();
      const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      let clicks = 0;
      btn.addEventListener('click', () => { clicks += 1; });
      btn.click();
      return { hitsButton: hit === btn, clicked: clicks === 1 };
    });
    // Chrome 实测：pointer-events:none 会让整个子树（含内部 button）不可命中，
    // 恢复必须显式 auto——这条测试锁住「只加 none 不补 auto」的回归
    assert.deepEqual(facts, { hitsButton: true, clicked: true });
  } finally { await browser.close(); }
});
