import assert from 'node:assert/strict';
import test from 'node:test';
import { runtime } from '../src/c-page-runtime.mjs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { skipWithoutPlaywright } from './helpers/env.mjs';

// issue #380: 左右翻页切换时轮播点跟随移动的回归测试。
// 全部为合成 fixture / 图形，不使用任何真实项目素材或生产树。

const PIXEL = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
const SVG = '<svg class="idle-art" width="26" height="22" viewBox="0 0 26 22" aria-hidden="true">'
  + '<rect x="1" y="1" width="24" height="20" fill="none" stroke="currentColor"></rect></svg>';

const CSS = `
*{box-sizing:border-box}
:root{--track-duration:420ms}
body{margin:0;background:#111}
[data-device]{position:relative;width:1200px;height:700px}
[data-screen]{position:relative;width:1200px;height:700px;overflow:hidden}
.screen-content{position:absolute;inset:0}
.carousel-viewport{position:relative;overflow:clip;min-width:0;width:100%}
.carousel-track{display:flex;width:100%}
.carousel-page{flex:0 0 100%;min-width:0;box-sizing:border-box}
.switch{position:absolute}
.panel{position:relative;width:400px;height:240px;background:#222}
.panel .label{position:absolute;left:12px;top:10px;color:#fff;font:14px sans-serif}
.list{position:absolute;left:20px;top:200px;display:flex;gap:10px;pointer-events:auto}
button[data-carousel-segment]{display:block;width:26px;height:22px;padding:0;border:0;margin:0;background:none;pointer-events:auto;color:#fff}
button[data-carousel-segment] .selected-art{display:none;width:26px;height:22px}
button[data-carousel-segment][aria-pressed="true"] .selected-art{display:block}
button[data-carousel-segment][aria-pressed="true"] .idle-art{display:none}
.control{position:absolute;width:64px;height:30px;pointer-events:auto;z-index:5;color:#fff;background:#345}
`;

const segment = (owner, panelId, page) => (
  `<button id="ind-${owner}-${panelId}-${page}" type="button" data-carousel-segment`
  + ` data-ind-for="${owner}" data-carousel-target="${owner}" data-carousel-page="${page}" aria-label="${page + 1}">`
  + `<img class="selected-art" src="${PIXEL}" alt=""><span class="idle-wrap">${SVG}</span></button>`
);

const panel = (id, owner, { hidden = false, body = '', wrap = true, segments = 2, after = '' } = {}) => (
  `<div id="${id}" class="panel" data-carousel-item data-item-key="${id}"${hidden ? ' hidden inert' : ''}>`
  + `<span class="label">${id}</span>${body}`
  + (wrap
    ? `<div id="list-${id}" class="list">${Array.from({ length: segments }, (_, page) => segment(owner, id, page)).join('')}</div>`
    : Array.from({ length: segments }, (_, page) => segment(owner, id, page)).join(''))
  + after
  + '</div>'
);

const baseConfig = (bindings = {}, actions = {}) => ({
  language: 'zh-CN', actions, components: {}, links: {}, languageUrls: {}, social: {}, bindings,
});
const panelBinding = (owner, panels) => ({ [owner]: { pagination: { kind: 'panels', panels } } });

async function setup(page, body, { bindings = {}, actions = {}, contentStyle = '' } = {}) {
  await page.setContent(
    '<style>' + CSS + '</style>'
    + '<div data-device="pc"><section id="screen" data-screen="1" class="is-current">'
    + `<div class="screen-content"${contentStyle ? ` style="${contentStyle}"` : ''}>${body}</div>`
    + '</section></div>'
  );
  await page.evaluate((config) => { window.OnePageConfig = config; }, baseConfig(bindings, actions));
  await page.addScriptTag({ content: '(' + runtime.toString() + ')();' });
  await page.waitForTimeout(40);
}

async function installProbe(page) {
  await page.evaluate(() => {
    window.__carouselProbe = {
      allSegments(owner) {
        return [...document.querySelectorAll('button[data-carousel-segment]:not([data-carousel-segment-static])')]
          .filter((node) => node.dataset.indFor === owner || node.dataset.carouselTarget === owner);
      },
      visualSegments(owner) {
        return this.allSegments(owner).filter((node) => {
          const rect = node.getBoundingClientRect();
          if (!(rect.width > 0 && rect.height > 0)) return false;
          if (getComputedStyle(node).visibility === 'hidden') return false;
          if (node.closest('[hidden],[inert]')) return false;
          return true;
        });
      },
      rects(owner) {
        const entries = this.visualSegments(owner).map((node) => {
          const rect = node.getBoundingClientRect();
          return [node.dataset.carouselPage, {
            x: rect.left, y: rect.top, w: rect.width, h: rect.height,
            pressed: node.getAttribute('aria-pressed'),
            inPin: Boolean(node.closest('[data-moving-indicators]')),
            inTrack: Boolean(node.closest('[data-moving-track]')),
          }];
        });
        return Object.fromEntries(entries);
      },
      state(owner, panels) {
        const root = document.getElementById(owner);
        const track = document.querySelector('[data-moving-track]');
        const pin = document.querySelector('[data-moving-indicators]');
        const inTrackVisible = track
          ? this.allSegments(owner).filter((node) => node.closest('[data-moving-track]'))
            .filter((node) => {
              const rect = node.getBoundingClientRect();
              return rect.width > 0 && rect.height > 0 && getComputedStyle(node).visibility !== 'hidden'
                && getComputedStyle(node).display !== 'none';
            }).length
          : 0;
        const active = document.activeElement;
        return {
          rects: this.rects(owner),
          pressed: this.visualSegments(owner).map((node) => [node.dataset.carouselPage, node.getAttribute('aria-pressed')]),
          activePanels: panels.filter((id) => {
            const node = document.getElementById(id);
            return node && !node.hidden && !node.inert && !node.closest('[hidden],[inert]');
          }),
          track: Boolean(track),
          trackDirection: track?.dataset.movingTrack ?? null,
          trackLeft: track ? track.getBoundingClientRect().left : null,
          pinCount: document.querySelectorAll('[data-moving-indicators]').length,
          inTrackVisible,
          panelOwners: panels.map((id) => document.getElementById(id)?.parentElement?.id ?? null),
          rootHasMovingChildren: Boolean(root?.querySelector('[data-moving-viewport],[data-moving-track],[data-moving-indicators]')),
          active: active ? {
            id: active.id ?? null,
            page: active.dataset?.carouselPage ?? null,
            owner: active.dataset?.indFor ?? null,
            inPin: Boolean(active.closest?.('[data-moving-indicators]')),
            inTrack: Boolean(active.closest?.('[data-moving-track]')),
          } : null,
          leftoverInlineStyles: (() => {
            const segments = this.allSegments(owner);
            const hosts = [...new Set(segments.map((node) => {
              const parent = node.parentElement;
              return parent && !parent.hasAttribute('data-carousel-item') ? parent : null;
            }).filter(Boolean))];
            return [
              ...segments.filter((node) => node.hasAttribute('style')).map((node) => 'segment:' + node.id),
              ...hosts.filter((node) => node.hasAttribute('style')).map((node) => 'host:' + (node.id || node.className)),
            ];
          })(),
          indicatorPlacement: this.allSegments(owner).map((node) => ({
            id: node.id,
            parentId: node.parentElement?.id ?? null,
            inPin: Boolean(node.closest('[data-moving-indicators]')),
            inTrack: Boolean(node.closest('[data-moving-track]')),
          })),
        };
      },
    };
  });
}

const startSampling = (page, owner, ms = 900) => page.evaluate(({ owner, ms }) => {
  const probe = window.__carouselProbe;
  window.__samples = [];
  const start = performance.now();
  const tick = () => {
    const state = probe.state(owner, []);
    window.__samples.push({
      t: performance.now() - start,
      track: state.track,
      trackDirection: state.trackDirection,
      trackLeft: state.trackLeft,
      pinCount: state.pinCount,
      inTrackVisible: state.inTrackVisible,
      rects: state.rects,
      active: state.active,
    });
    if (performance.now() - start < ms) requestAnimationFrame(tick);
    else window.__sampling = false;
  };
  window.__sampling = true;
  requestAnimationFrame(tick);
}, { owner, ms });

const waitSamplingDone = (page) => page.waitForFunction(() => window.__sampling === false, null, { timeout: 4000 });

function assertStable(before, after, label, tolerance = 0.5) {
  assert.deepEqual(Object.keys(after).sort(), Object.keys(before).sort(), label + ' 可见指示点集合');
  for (const key of Object.keys(before)) {
    const a = before[key];
    const b = after[key];
    assert.ok(Math.abs(a.x - b.x) <= tolerance, `${label} page ${key} x 偏移 ${b.x - a.x}px`);
    assert.ok(Math.abs(a.y - b.y) <= tolerance, `${label} page ${key} y 偏移 ${b.y - a.y}px`);
    assert.ok(Math.abs(a.w - b.w) <= tolerance, `${label} page ${key} 宽偏移 ${b.w - a.w}px`);
    assert.ok(Math.abs(a.h - b.h) <= tolerance, `${label} page ${key} 高偏移 ${b.h - a.h}px`);
  }
}

function assertAnimationSamples(samples, baseline, label, tolerance = 0.5) {
  const during = samples.filter((sample) => sample.track);
  assert.ok(during.length >= 2, label + ' 应采样到动画进行中帧');
  const directions = new Set(during.map((sample) => sample.trackDirection).filter(Boolean));
  assert.ok(directions.size >= 1, label + ' 应有 moving track 方向');
  const trackLefts = [...new Set(during.map((sample) => sample.trackLeft).filter((value) => Number.isFinite(value)))];
  assert.ok(trackLefts.length >= 2, label + ' 轨道应在平移（trackLeft 采样值 ' + trackLefts.join(',') + '）');
  for (const sample of during) {
    assert.equal(sample.inTrackVisible, 0, label + ' 动画进行中 moving-track 内不得有可见指示点');
    assert.ok(sample.pinCount >= 1, label + ' 动画进行中应有静止指示点叠加层');
    assertStable(baseline, sample.rects, label + ' 动画中', tolerance);
  }
}

const assertCleanAfter = (state, { owner, panels, expectedPanels, expectedPressed, parentPattern = /^list-panel-/ }) => {
  assert.deepEqual(state.activePanels, expectedPanels, owner + ' 最终激活面板');
  assert.deepEqual(state.pressed.filter(([, value]) => value === 'true').map(([page]) => page), [expectedPressed],
    owner + ' 最终 aria-pressed');
  assert.equal(state.track, false, owner + ' 动画结束后无 moving-track');
  assert.equal(state.pinCount, 0, owner + ' 动画结束后无 moving-indicators');
  assert.equal(state.rootHasMovingChildren, false, owner + ' 根节点无残留移动层');
  assert.deepEqual(state.leftoverInlineStyles, [], owner + ' 指示点无残留 inline 定位/可见性样式');
  assert.deepEqual(state.panelOwners, panels.map(() => owner), owner + ' 面板归位到宿主');
  for (const placement of state.indicatorPlacement) {
    assert.equal(placement.inPin, false, placement.id + ' 不在 pin 中');
    assert.equal(placement.inTrack, false, placement.id + ' 不在 track 中');
    assert.match(placement.parentId, parentPattern, placement.id + ' 归位回原列表');
  }
};

const buildSwitch = ({ owner = 'owner', idPrefix = 'panel', wrap = true } = {}) => (
  `<div id="${owner}" class="switch" data-carousel="pair-${owner}" style="left:100px;top:80px">`
  + panel(`${idPrefix}-a`, owner, { wrap })
  + panel(`${idPrefix}-b`, owner, { hidden: true, wrap })
  + '</div>'
  + '<button id="prev" class="control" style="left:20px;top:20px" data-action>Prev</button>'
  + '<button id="next" class="control" style="left:100px;top:20px" data-action>Next</button>'
);

const switchConfig = (owner = 'owner', panels = ['panel-a', 'panel-b']) => ({
  bindings: panelBinding(owner, panels),
  actions: {
    prev: { type: 'previous-page', targets: [owner] },
    next: { type: 'next-page', targets: [owner] },
  },
});

test('issue #380 正例：左右翻页动画全程与静止态指示点坐标固定', { skip: skipWithoutPlaywright() }, async () => {
  const { browser } = await launchChromium();
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 700 } });
    try {
      const config = switchConfig();
      await setup(page, buildSwitch(), config);
      await installProbe(page);
      const baseline = await page.evaluate(() => window.__carouselProbe.state('owner', ['panel-a', 'panel-b']));
      assert.deepEqual(baseline.activePanels, ['panel-a']);
      assert.deepEqual(baseline.pressed, [['0', 'true'], ['1', 'false']]);

      // Next: 0 -> 1
      await startSampling(page, 'owner');
      await page.locator('#next').click();
      await waitSamplingDone(page);
      const nextSamples = await page.evaluate(() => window.__samples);
      assertAnimationSamples(nextSamples, baseline.rects, 'Next');
      const afterNext = await page.evaluate(() => window.__carouselProbe.state('owner', ['panel-a', 'panel-b']));
      assertStable(baseline.rects, afterNext.rects, 'Next 结束');
      assertCleanAfter(afterNext, { owner: 'owner', panels: ['panel-a', 'panel-b'], expectedPanels: ['panel-b'], expectedPressed: '1' });
      assert.ok(nextSamples.some((sample) => sample.trackDirection === '1'), 'Next 方向为 1');

      // Prev: 1 -> 0
      await startSampling(page, 'owner');
      await page.locator('#prev').click();
      await waitSamplingDone(page);
      const prevSamples = await page.evaluate(() => window.__samples);
      assertAnimationSamples(prevSamples, baseline.rects, 'Prev');
      assert.ok(prevSamples.some((sample) => sample.trackDirection === '-1'), 'Prev 方向为 -1');
      const afterPrev = await page.evaluate(() => window.__carouselProbe.state('owner', ['panel-a', 'panel-b']));
      assertStable(baseline.rects, afterPrev.rects, 'Prev 结束');
      assertCleanAfter(afterPrev, { owner: 'owner', panels: ['panel-a', 'panel-b'], expectedPanels: ['panel-a'], expectedPressed: '0' });
    } finally { await page.close(); }
  } finally { await browser.close(); }
});

test('issue #380 正例：点击指示点与键盘 Enter 切页，焦点与两态图形正确保持', { skip: skipWithoutPlaywright() }, async () => {
  const { browser } = await launchChromium();
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 700 } });
    try {
      const config = switchConfig();
      await setup(page, buildSwitch(), config);
      await installProbe(page);
      const baseline = await page.evaluate(() => window.__carouselProbe.state('owner', ['panel-a', 'panel-b']));

      // 点击当前面板 page=1 指示点：0 -> 1
      await startSampling(page, 'owner');
      await page.locator('#ind-owner-panel-a-1').click();
      await waitSamplingDone(page);
      const clickedSamples = await page.evaluate(() => window.__samples);
      assertAnimationSamples(clickedSamples, baseline.rects, '点击指示点');
      const afterClick = await page.evaluate(() => window.__carouselProbe.state('owner', ['panel-a', 'panel-b']));
      assertCleanAfter(afterClick, { owner: 'owner', panels: ['panel-a', 'panel-b'], expectedPanels: ['panel-b'], expectedPressed: '1' });
      assertStable(baseline.rects, afterClick.rects, '点击指示点结束');
      assert.equal(afterClick.active?.id, 'ind-owner-panel-b-1', '点击后焦点落在新激活指示点');
      const artwork = await page.evaluate(() => {
        const info = (id) => {
          const node = document.getElementById(id);
          return {
            img: Boolean(node.querySelector('img')),
            svg: Boolean(node.querySelector('svg')),
            selectedDisplay: getComputedStyle(node.querySelector('.selected-art')).display,
            idleDisplay: getComputedStyle(node.querySelector('.idle-art')).display,
          };
        };
        return { active0: info('ind-owner-panel-b-0'), active1: info('ind-owner-panel-b-1') };
      });
      assert.deepEqual(artwork, {
        active0: { img: true, svg: true, selectedDisplay: 'none', idleDisplay: 'inline' },
        active1: { img: true, svg: true, selectedDisplay: 'block', idleDisplay: 'none' },
      }, '两态图形随 aria-pressed 切换');

      // 键盘：聚焦当前激活面板 page=0 指示点并 Enter 切到 0
      await page.locator('#ind-owner-panel-b-0').focus();
      await startSampling(page, 'owner');
      await page.keyboard.press('Enter');
      await waitSamplingDone(page);
      const keyboardSamples = await page.evaluate(() => window.__samples);
      assertAnimationSamples(keyboardSamples, baseline.rects, '键盘 Enter');
      const afterKeyboard = await page.evaluate(() => window.__carouselProbe.state('owner', ['panel-a', 'panel-b']));
      assertCleanAfter(afterKeyboard, { owner: 'owner', panels: ['panel-a', 'panel-b'], expectedPanels: ['panel-a'], expectedPressed: '0' });
      assertStable(baseline.rects, afterKeyboard.rects, '键盘 Enter 结束');
      assert.equal(afterKeyboard.active?.id, 'ind-owner-panel-a-0', '键盘切页后焦点保持在新激活指示点');
      assert.ok(keyboardSamples.filter((sample) => sample.track).some((sample) => sample.active?.inPin
        && sample.active?.page === '0'), '动画中焦点跟随固定层指示点');
    } finally { await page.close(); }
  } finally { await browser.close(); }
});

test('issue #380 正例：动画中途连点（rapid flip）无残留 DOM/样式且最终状态准确', { skip: skipWithoutPlaywright() }, async () => {
  const { browser } = await launchChromium();
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 700 } });
    try {
      const config = switchConfig();
      await setup(page, buildSwitch(), config);
      await installProbe(page);
      const baseline = await page.evaluate(() => window.__carouselProbe.state('owner', ['panel-a', 'panel-b']));
      const waitTrack = () => page.waitForFunction(() => Boolean(document.querySelector('[data-moving-track]')), null, { timeout: 2000 });
      const waitSettled = () => page.waitForFunction(
        () => !document.querySelector('[data-moving-track]') && !document.querySelector('[data-moving-indicators]'),
        null, { timeout: 3000 });

      // 连续翻页：第二次触发时第一次仍在动画中。
      await startSampling(page, 'owner', 1100);
      await page.locator('#next').click();
      await waitTrack();
      const mid = await page.evaluate(() => window.__carouselProbe.state('owner', ['panel-a', 'panel-b']));
      assert.equal(mid.track, true, '第一次翻页仍在动画中');
      await page.locator('#next').click();
      await waitSamplingDone(page);
      const samples = await page.evaluate(() => window.__samples);
      assertAnimationSamples(samples, baseline.rects, 'rapid flip');
      assert.equal(samples.filter((sample) => sample.pinCount > 1).length, 0, '不会叠加多个 pin 层');
      const after = await page.evaluate(() => window.__carouselProbe.state('owner', ['panel-a', 'panel-b']));
      assertCleanAfter(after, { owner: 'owner', panels: ['panel-a', 'panel-b'], expectedPanels: ['panel-a'], expectedPressed: '0' });
      assertStable(baseline.rects, after.rects, 'rapid flip 结束');

      // 动画进行中真实指针命中点击 pinned 指示点（验证 pin pointer-events:none 与按钮命中不退化）。
      await page.locator('#next').click();
      await waitTrack();
      const pinned = await page.evaluate(() => {
        const node = document.querySelector('[data-moving-indicators] #ind-owner-panel-b-0');
        if (!node) return null;
        const rect = node.getBoundingClientRect();
        const x = rect.left + rect.width / 2;
        const y = rect.top + rect.height / 2;
        const hit = document.elementFromPoint(x, y);
        return {
          id: node.id,
          page: node.dataset.carouselPage,
          x,
          y,
          hit: Boolean(hit && node.contains(hit)),
        };
      });
      assert.equal(pinned?.id, 'ind-owner-panel-b-0', '动画中 incoming 指示点位于固定层内');
      assert.equal(pinned?.page, '0');
      assert.equal(pinned?.hit, true, '动画中 pinned 指示点应可被真实指针命中');
      await page.mouse.click(pinned.x, pinned.y);
      await waitSettled();
      const afterPinned = await page.evaluate(() => window.__carouselProbe.state('owner', ['panel-a', 'panel-b']));
      assertCleanAfter(afterPinned, { owner: 'owner', panels: ['panel-a', 'panel-b'], expectedPanels: ['panel-a'], expectedPressed: '0' });
      assertStable(baseline.rects, afterPinned.rects, 'pinned 指示点点击结束');

      // 动画进行中触发 resize -> align(true) -> finishTracks() 的干净归位。
      await page.locator('#next').click();
      await waitTrack();
      await page.evaluate(() => window.dispatchEvent(new Event('resize')));
      await waitSettled();
      const afterResize = await page.evaluate(() => window.__carouselProbe.state('owner', ['panel-a', 'panel-b']));
      assertCleanAfter(afterResize, { owner: 'owner', panels: ['panel-a', 'panel-b'], expectedPanels: ['panel-b'], expectedPressed: '1' });
      assertStable(baseline.rects, afterResize.rects, 'resize finishTracks 结束');
    } finally { await page.close(); }
  } finally { await browser.close(); }
});

test('issue #380 正例：auto-layout 面板固定列表时不引起后续兄弟重排', { skip: skipWithoutPlaywright() }, async () => {
  const { browser } = await launchChromium();
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 700 } });
    try {
      const config = switchConfig();
      const autoPanel = (id, hidden = false) => (
        `<div id="${id}" class="panel" data-carousel-item data-item-key="${id}"${hidden ? ' hidden inert' : ''}>`
        + `<span class="label">${id}</span>`
        + `<div id="list-${id}" class="list">${segment('owner', id, 0)}${segment('owner', id, 1)}</div>`
        + `<div class="after-sibling" id="after-${id}">after</div>`
        + '</div>'
      );
      const body = '<style>'
        + '.auto .panel{display:flex;flex-direction:column}'
        + '.auto .list{position:static;left:auto;top:auto;height:22px;margin-top:6px;flex:0 0 auto}'
        + '.after-sibling{height:20px;flex:0 0 auto}'
        + '</style>'
        + '<div id="owner" class="switch auto" data-carousel="pair-owner" style="left:100px;top:80px">'
        + autoPanel('panel-a') + autoPanel('panel-b', true) + '</div>'
        + '<button id="prev" class="control" style="left:20px;top:20px" data-action>Prev</button>'
        + '<button id="next" class="control" style="left:100px;top:20px" data-action>Next</button>';
      await setup(page, body, config);
      await installProbe(page);
      const baseline = await page.evaluate(() => ({
        state: window.__carouselProbe.state('owner', ['panel-a', 'panel-b']),
        afterATop: document.getElementById('after-panel-a').getBoundingClientRect().top,
        listStyles: [...document.querySelectorAll('#owner .list')].map((node) => node.hasAttribute('style')),
      }));
      assert.equal(baseline.state.track, false);
      assert.deepEqual(baseline.listStyles, [false, false]);

      await startSampling(page, 'owner', 900);
      await page.evaluate(() => {
        window.__afterSamples = [];
        const start = performance.now();
        const tick = () => {
          const a = document.getElementById('after-panel-a');
          const b = document.getElementById('after-panel-b');
          window.__afterSamples.push({
            t: performance.now() - start,
            track: Boolean(document.querySelector('[data-moving-track]')),
            aTop: a.getBoundingClientRect().top,
            bTop: b.getBoundingClientRect().top,
            placeholders: document.querySelectorAll('[data-carousel-indicator-placeholder]').length,
          });
          if (performance.now() - start < 900) requestAnimationFrame(tick);
          else window.__afterDone = true;
        };
        requestAnimationFrame(tick);
      });
      await page.locator('#next').click();
      await waitSamplingDone(page);
      await page.waitForFunction(() => window.__afterDone === true, null, { timeout: 3000 });
      const samples = await page.evaluate(() => window.__samples);
      const afterSamples = await page.evaluate(() => window.__afterSamples);
      assertAnimationSamples(samples, baseline.state.rects, 'auto-layout');
      const during = afterSamples.filter((sample) => sample.track);
      assert.ok(during.length >= 2, 'auto-layout 应采样到动画帧');
      for (const sample of during) {
        assert.ok(sample.placeholders >= 1, 'in-flow 列表固定期间应有占位元素');
        assert.ok(Math.abs(sample.bTop - baseline.afterATop) <= 0.5,
          `auto-layout 后续兄弟 top 不应重排：${sample.bTop} vs ${baseline.afterATop}`);
      }
      const after = await page.evaluate(() => ({
        state: window.__carouselProbe.state('owner', ['panel-a', 'panel-b']),
        placeholders: document.querySelectorAll('[data-carousel-indicator-placeholder]').length,
        listStyles: [...document.querySelectorAll('#owner .list')].map((node) => node.hasAttribute('style')),
        afterBTop: document.getElementById('after-panel-b').getBoundingClientRect().top,
      }));
      assert.equal(after.placeholders, 0, 'finish() 后占位元素消失');
      assert.deepEqual(after.listStyles, [false, false], 'finish() 后列表宿主 style 属性完全清理');
      assert.ok(Math.abs(after.afterBTop - baseline.afterATop) <= 0.5, 'finish() 后当前可见面板后续兄弟位置与基线一致');
      assertCleanAfter(after.state, {
        owner: 'owner', panels: ['panel-a', 'panel-b'], expectedPanels: ['panel-b'], expectedPressed: '1',
      });
    } finally { await page.close(); }
  } finally { await browser.close(); }
});

test('issue #380 正例：原有 inline !important 样式精确还原且无空 style 残留', { skip: skipWithoutPlaywright() }, async () => {
  const { browser } = await launchChromium();
  try {
    // 宿主（.list）带原有 inline !important：既做 outgoing 隐藏，也做 incoming 固定。
    {
      const page = await browser.newPage({ viewport: { width: 1200, height: 700 } });
      try {
        const config = switchConfig();
        const styledPanel = '<div id="panel-a" class="panel" data-carousel-item data-item-key="panel-a">'
          + '<span class="label">panel-a</span>'
          + '<div id="list-panel-a" class="list" style="outline: 1px solid red !important; visibility: visible !important">'
          + segment('owner', 'panel-a', 0) + segment('owner', 'panel-a', 1) + '</div></div>';
        const body = '<div id="owner" class="switch" data-carousel="pair-owner" style="left:100px;top:80px">'
          + styledPanel + panel('panel-b', 'owner', { hidden: true }) + '</div>'
          + '<button id="prev" class="control" style="left:20px;top:20px" data-action>Prev</button>'
          + '<button id="next" class="control" style="left:100px;top:20px" data-action>Next</button>';
        await setup(page, body, config);
        await installProbe(page);
        const snapshot = () => page.evaluate(() => {
          const snap = (id) => {
            const el = document.getElementById(id);
            return {
              hasStyle: el.hasAttribute('style'),
              cssText: el.style.cssText,
              entries: Array.from(el.style, (prop) => [prop, el.style.getPropertyValue(prop), el.style.getPropertyPriority(prop)]).sort(),
            };
          };
          return {
            listA: snap('list-panel-a'), listB: snap('list-panel-b'),
            segA0: snap('ind-owner-panel-a-0'), segB0: snap('ind-owner-panel-b-0'),
          };
        });
        const initial = await snapshot();
        assert.equal(initial.listA.hasStyle, true);
        assert.equal(initial.listB.hasStyle, false);
        assert.equal(initial.segA0.hasStyle, false);
        assert.deepEqual(initial.listA.entries.find(([prop]) => prop === 'visibility'), ['visibility', 'visible', 'important']);
        assert.equal(initial.listA.entries.find(([prop]) => prop === 'outline-style')?.[2], 'important');
        assert.equal(initial.listA.entries.find(([prop]) => prop === 'outline-color')?.[2], 'important');
        assert.equal(initial.listA.entries.find(([prop]) => prop === 'outline-width')?.[2], 'important');

        // Next：panel-a list 带原 visibility !important 被 outgoing 覆盖为 hidden !important。
        await page.locator('#next').click();
        await page.waitForFunction(() => Boolean(document.querySelector('[data-moving-track]')), null, { timeout: 2000 });
        const duringNext = await page.evaluate(() => {
          const listA = document.getElementById('list-panel-a');
          const listB = document.getElementById('list-panel-b');
          return {
            aVisibility: [listA.style.getPropertyValue('visibility'), listA.style.getPropertyPriority('visibility'), getComputedStyle(listA).visibility],
            bPosition: [listB.style.getPropertyValue('position'), listB.style.getPropertyPriority('position')],
            placeholders: document.querySelectorAll('[data-carousel-indicator-placeholder]').length,
          };
        });
        assert.deepEqual(duringNext.aVisibility, ['hidden', 'important', 'hidden'], 'outgoing 原有 important visibility 应被临时覆盖');
        assert.deepEqual(duringNext.bPosition, ['absolute', 'important'], 'incoming 固定定位应带 important');
        await page.waitForFunction(
          () => !document.querySelector('[data-moving-track]') && !document.querySelector('[data-moving-indicators]'),
          null, { timeout: 3000 });
        const afterNext = await snapshot();
        assert.deepEqual(afterNext.listA, initial.listA, '带原 inline !important 的宿主精确还原值与 priority');
        assert.deepEqual(afterNext.listB, initial.listB, '原无 style 的宿主结束后不留 style 属性');
        assert.deepEqual(afterNext.segA0, initial.segA0, '原无 style 的按钮结束后不留 style 属性');
        assert.deepEqual(afterNext.segB0, initial.segB0, '原无 style 的按钮结束后不留 style 属性');

        // Prev：panel-a list 变为 incoming，被 pin 添加定位后再精确还原。
        await page.locator('#prev').click();
        await page.waitForFunction(() => Boolean(document.querySelector('[data-moving-track]')), null, { timeout: 2000 });
        const duringPrev = await page.evaluate(() => {
          const listA = document.getElementById('list-panel-a');
          const listB = document.getElementById('list-panel-b');
          return {
            aPosition: [listA.style.getPropertyValue('position'), listA.style.getPropertyPriority('position')],
            bVisibility: [listB.style.getPropertyValue('visibility'), listB.style.getPropertyPriority('visibility')],
          };
        });
        assert.deepEqual(duringPrev.aPosition, ['absolute', 'important'], 'incoming 固定定位应带 important');
        assert.deepEqual(duringPrev.bVisibility, ['hidden', 'important'], 'outgoing visibility 覆盖应带 important');
        await page.waitForFunction(
          () => !document.querySelector('[data-moving-track]') && !document.querySelector('[data-moving-indicators]'),
          null, { timeout: 3000 });
        const afterPrev = await snapshot();
        assert.deepEqual(afterPrev, initial, '来回翻页后全部原有样式与无 style 状态精确一致');
      } finally { await page.close(); }
    }
    // 直接子按钮（无 list 包裹）带原有 inline !important。
    {
      const page = await browser.newPage({ viewport: { width: 1200, height: 700 } });
      try {
        const config = switchConfig();
        const styledButton = segment('owner', 'panel-a', 0)
          .replace('<button ', '<button style="outline: 1px solid red !important; visibility: visible !important" ');
        const directPanel = (id, buttons, hidden = false) => (
          `<div id="${id}" class="panel" data-carousel-item data-item-key="${id}"${hidden ? ' hidden inert' : ''}>`
          + `<span class="label">${id}</span>${buttons.join('')}</div>`
        );
        const body = '<div id="owner" class="switch" data-carousel="pair-owner" style="left:100px;top:80px">'
          + directPanel('panel-a', [styledButton, segment('owner', 'panel-a', 1)])
          + directPanel('panel-b', [segment('owner', 'panel-b', 0), segment('owner', 'panel-b', 1)], true)
          + '</div>'
          + '<button id="prev" class="control" style="left:20px;top:20px" data-action>Prev</button>'
          + '<button id="next" class="control" style="left:100px;top:20px" data-action>Next</button>';
        await setup(page, body, config);
        await installProbe(page);
        const snapshot = () => page.evaluate(() => {
          const snap = (id) => {
            const el = document.getElementById(id);
            return {
              hasStyle: el.hasAttribute('style'),
              cssText: el.style.cssText,
              entries: Array.from(el.style, (prop) => [prop, el.style.getPropertyValue(prop), el.style.getPropertyPriority(prop)]).sort(),
            };
          };
          return {
            a0: snap('ind-owner-panel-a-0'), a1: snap('ind-owner-panel-a-1'),
            b0: snap('ind-owner-panel-b-0'), b1: snap('ind-owner-panel-b-1'),
          };
        });
        const initial = await snapshot();
        assert.equal(initial.a0.hasStyle, true);
        assert.equal(initial.a1.hasStyle, false);
        await page.locator('#next').click();
        await page.waitForFunction(() => Boolean(document.querySelector('[data-moving-track]')), null, { timeout: 2000 });
        const during = await page.evaluate(() => {
          const a0 = document.getElementById('ind-owner-panel-a-0');
          const b0 = document.getElementById('ind-owner-panel-b-0');
          return {
            a0Visibility: [a0.style.getPropertyValue('visibility'), a0.style.getPropertyPriority('visibility'), getComputedStyle(a0).visibility],
            b0Position: [b0.style.getPropertyValue('position'), b0.style.getPropertyPriority('position')],
            placeholders: document.querySelectorAll('[data-carousel-indicator-placeholder]').length,
          };
        });
        assert.deepEqual(during.a0Visibility, ['hidden', 'important', 'hidden']);
        assert.deepEqual(during.b0Position, ['absolute', 'important']);
        assert.ok(during.placeholders >= 1, '直接子按钮固定期间应有占位元素');
        await page.waitForFunction(
          () => !document.querySelector('[data-moving-track]') && !document.querySelector('[data-moving-indicators]'),
          null, { timeout: 3000 });
        const after = await snapshot();
        assert.deepEqual(after.a0, initial.a0, '按钮原有 inline !important 值与 priority 精确还原');
        for (const key of ['a1', 'b0', 'b1']) {
          assert.deepEqual(after[key], initial[key], key + ' 原无 style 节点结束后无 style 属性');
        }
      } finally { await page.close(); }
    }
  } finally { await browser.close(); }
});

test('issue #380 正例：缩放容器（scale 0.75）与无 list 包裹的直接子段坐标补偿准确', { skip: skipWithoutPlaywright() }, async () => {
  const { browser } = await launchChromium();
  try {
    // 缩放容器：外层 transform scale(0.75)，层尺寸补偿后仍与静止态重合。
    {
      const page = await browser.newPage({ viewport: { width: 1200, height: 700 } });
      try {
        const config = switchConfig();
        const scaledBody = '<div id="scaled" style="position:absolute;left:80px;top:60px;width:600px;height:400px;transform:scale(0.75);transform-origin:0 0">'
          + buildSwitch() + '</div>';
        await setup(page, scaledBody, config);
        await installProbe(page);
        const baseline = await page.evaluate(() => window.__carouselProbe.state('owner', ['panel-a', 'panel-b']));
        const beforeRect = baseline.rects['0'];
        assert.ok(Math.abs(beforeRect.w - 26 * 0.75) <= 0.75, '缩放后指示点宽应按 0.75 缩放');
        await startSampling(page, 'owner');
        await page.locator('#next').click();
        await waitSamplingDone(page);
        const samples = await page.evaluate(() => window.__samples);
        assertAnimationSamples(samples, baseline.rects, 'scale(0.75)');
        const after = await page.evaluate(() => window.__carouselProbe.state('owner', ['panel-a', 'panel-b']));
        assertStable(baseline.rects, after.rects, 'scale(0.75) 结束');
        assertCleanAfter(after, { owner: 'owner', panels: ['panel-a', 'panel-b'], expectedPanels: ['panel-b'], expectedPressed: '1' });
      } finally { await page.close(); }
    }
    // 无 list/ 包裹的直接子段：逐个 button 作为固定宿主。
    {
      const page = await browser.newPage({ viewport: { width: 1200, height: 700 } });
      try {
        const config = switchConfig();
        await setup(page, buildSwitch({ wrap: false }), config);
        await installProbe(page);
        const baseline = await page.evaluate(() => window.__carouselProbe.state('owner', ['panel-a', 'panel-b']));
        await startSampling(page, 'owner');
        await page.locator('#next').click();
        await waitSamplingDone(page);
        const samples = await page.evaluate(() => window.__samples);
        assertAnimationSamples(samples, baseline.rects, '无 list 包裹');
        const after = await page.evaluate(() => window.__carouselProbe.state('owner', ['panel-a', 'panel-b']));
        assertStable(baseline.rects, after.rects, '无 list 包裹结束');
        assertCleanAfter(after, { owner: 'owner', panels: ['panel-a', 'panel-b'], expectedPanels: ['panel-b'], expectedPressed: '1', parentPattern: /^panel-/ });
      } finally { await page.close(); }
    }
  } finally { await browser.close(); }
});

test('issue #380 反例/边界：面板外独立指示器不建固定层，嵌套子轮播不被外层劫持', { skip: skipWithoutPlaywright() }, async () => {
  const { browser } = await launchChromium();
  try {
    // 面板外独立指示器：collect 找不到内嵌指示点，不生成 pin，行为不变。
    {
      const page = await browser.newPage({ viewport: { width: 1200, height: 700 } });
      try {
        const outsideBody = '<div id="outside" class="switch" data-carousel="pair-outside" style="left:100px;top:80px">'
          + '<div id="out-a" class="panel" data-carousel-item data-item-key="out-a"><span class="label">out-a</span></div>'
          + '<div id="out-b" class="panel" data-carousel-item data-item-key="out-b" hidden inert><span class="label">out-b</span></div>'
          + '</div>'
          + '<div id="outside-ind" class="list" style="left:120px;top:340px">'
          + '<button id="outside-dot-0" type="button" data-carousel-segment data-ind-for="outside" data-carousel-target="outside" data-carousel-page="0" aria-label="1">0</button>'
          + '<button id="outside-dot-1" type="button" data-carousel-segment data-ind-for="outside" data-carousel-target="outside" data-carousel-page="1" aria-label="2">1</button>'
          + '</div>'
          + '<button id="out-next" class="control" style="left:20px;top:20px" data-action>Next</button>';
        await setup(page, outsideBody, {
          bindings: panelBinding('outside', ['out-a', 'out-b']),
          actions: { 'out-next': { type: 'next-page', targets: ['outside'] } },
        });
        await installProbe(page);
        const before = await page.evaluate(() => {
          const probe = window.__carouselProbe;
          const dot = document.getElementById('outside-dot-0').getBoundingClientRect();
          return { rects: probe.rects('outside'), dot: { x: dot.left, y: dot.top }, pressed: probe.state('outside', []).pressed };
        });
        await startSampling(page, 'outside');
        await page.locator('#out-next').click();
        await waitSamplingDone(page);
        const samples = await page.evaluate(() => window.__samples);
        const during = samples.filter((sample) => sample.track);
        assert.ok(during.length >= 2, '面板外指示器场景仍应采样到轨道动画');
        assert.ok(during.every((sample) => sample.pinCount === 0), '面板外指示器不应生成 [data-moving-indicators]');
        assert.ok(during.every((sample) => sample.inTrackVisible === 0), 'track 内仍无可见指示点');
        const after = await page.evaluate(() => {
          const probe = window.__carouselProbe;
          const dot = document.getElementById('outside-dot-0').getBoundingClientRect();
          return {
            rects: probe.rects('outside'), dot: { x: dot.left, y: dot.top },
            pressed: probe.state('outside', []).pressed, active: probe.state('outside', ['out-a', 'out-b']).activePanels,
            pinCount: probe.state('outside', []).pinCount,
          };
        });
        assert.deepEqual(after.active, ['out-b'], '面板外指示器仍正常切页');
        assert.deepEqual(after.pressed, [['0', 'false'], ['1', 'true']], 'aria-pressed 正常切换');
        assert.equal(after.pinCount, 0, '结束无 pin 残留');
        assert.ok(Math.abs(before.dot.x - after.dot.x) <= 0.5 && Math.abs(before.dot.y - after.dot.y) <= 0.5, '面板外指示器坐标不变');
        assertStable(before.rects, after.rects, '面板外指示器结束');
      } finally { await page.close(); }
    }
    // 嵌套子轮播：外层翻页不劫持内层 data-carousel-segment，也不把它们移入 pin。
    {
      const page = await browser.newPage({ viewport: { width: 1200, height: 700 } });
      try {
        const inner = '<div id="inner" class="switch" data-carousel="pair-inner" style="position:absolute;left:200px;top:60px;width:160px;height:120px">'
          + '<div id="inner-a" class="panel" data-carousel-item data-item-key="inner-a" style="width:160px;height:120px">'
          + '<span class="label">inner-a</span>'
          + '<div id="list-inner-a" class="list" style="left:8px;top:90px">'
          + '<button id="inner-dot-a0" type="button" data-carousel-segment data-ind-for="inner" data-carousel-target="inner" data-carousel-page="0" aria-label="1">0</button>'
          + '<button id="inner-dot-a1" type="button" data-carousel-segment data-ind-for="inner" data-carousel-target="inner" data-carousel-page="1" aria-label="2">1</button>'
          + '</div></div>'
          + '<div id="inner-b" class="panel" data-carousel-item data-item-key="inner-b" hidden inert style="width:160px;height:120px"><span class="label">inner-b</span></div>'
          + '</div>';
        const body = '<div id="owner" class="switch" data-carousel="pair-owner" style="left:100px;top:80px">'
          + panel('panel-a', 'owner', { body: inner })
          + panel('panel-b', 'owner', { hidden: true })
          + '</div>'
          + '<button id="next" class="control" style="left:20px;top:20px" data-action>Next</button>';
        const config = {
          bindings: {
            ...panelBinding('owner', ['panel-a', 'panel-b']),
            ...panelBinding('inner', ['inner-a', 'inner-b']),
          },
          actions: { next: { type: 'next-page', targets: ['owner'] } },
        };
        await setup(page, body, config);
        await installProbe(page);
        const baseline = await page.evaluate(() => window.__carouselProbe.state('owner', ['panel-a', 'panel-b']));
        await startSampling(page, 'owner');
        await page.locator('#next').click();
        await waitSamplingDone(page);
        const samples = await page.evaluate(() => window.__samples);
        assertAnimationSamples(samples, baseline.rects, '嵌套子轮播外层翻页');
        // 采样 window 里只记录 owner 的 rects；单独回放一次验证内层段从未被固定。
        const after = await page.evaluate(() => window.__carouselProbe.state('owner', ['panel-a', 'panel-b']));
        assertCleanAfter(after, { owner: 'owner', panels: ['panel-a', 'panel-b'], expectedPanels: ['panel-b'], expectedPressed: '1' });
        const innerState = await page.evaluate(() => {
          const probe = window.__carouselProbe;
          const innerSegments = probe.allSegments('inner');
          return {
            count: innerSegments.length,
            inlineStyled: innerSegments.filter((node) => node.style.position || node.style.left || node.style.top
              || node.style.width || node.style.height || node.style.visibility).map((node) => node.id),
            inPin: innerSegments.filter((node) => node.closest('[data-moving-indicators]')).length,
            parents: innerSegments.map((node) => node.parentElement?.id ?? null),
          };
        });
        assert.equal(innerState.count, 2);
        assert.deepEqual(innerState.inlineStyled, [], '外层翻页不得给内层段写固定样式');
        assert.equal(innerState.inPin, 0, '内层段不得被移入外层 pin');
        assert.deepEqual(innerState.parents, ['list-inner-a', 'list-inner-a'], '内层段留在原内层列表');
        // 再做一次外层翻页并在动画中检查内层段不被固定。
        await page.evaluate(() => {
          window.__innerCheck = [];
          const start = performance.now();
          const tick = () => {
            const pin = document.querySelector('[data-moving-indicators]');
            const innerSegments = window.__carouselProbe.allSegments('inner');
            window.__innerCheck.push({
              track: Boolean(document.querySelector('[data-moving-track]')),
              pinInner: pin ? [...pin.querySelectorAll('button[data-carousel-segment]')]
                .filter((node) => node.dataset.indFor === 'inner' || node.dataset.carouselTarget === 'inner').length : 0,
              innerInPin: innerSegments.filter((node) => node.closest('[data-moving-indicators]')).length,
              innerInline: innerSegments.filter((node) => node.style.position || node.style.left || node.style.top
                || node.style.width || node.style.height || node.style.visibility).length,
            });
            if (performance.now() - start < 700) requestAnimationFrame(tick);
            else window.__innerDone = true;
          };
          requestAnimationFrame(tick);
        });
        await page.locator('#next').click();
        await page.waitForFunction(() => window.__innerDone === true, null, { timeout: 3000 });
        const innerSamples = await page.evaluate(() => window.__innerCheck);
        const innerDuring = innerSamples.filter((sample) => sample.track);
        assert.ok(innerDuring.length >= 2, '内层隔离采样到外层动画帧');
        for (const sample of innerDuring) {
          assert.equal(sample.pinInner, 0, '外层 pin 不含内层指示点');
          assert.equal(sample.innerInPin, 0, '内层指示点不在 pin 内');
          assert.equal(sample.innerInline, 0, '内层指示点无固定 inline 样式');
        }
      } finally { await page.close(); }
    }
  } finally { await browser.close(); }
});
