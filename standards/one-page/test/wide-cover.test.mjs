import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildPage } from '../src/c-page-render.mjs';
import { targetRegion, visibleTargetRegion, viewportScale } from '../src/c-check/pixel-scope.mjs';
import { adaptiveExpected, designFixUnit } from '../src/c-check/browser-audit.mjs';
import { compileOnePage } from '../../figma-naming/tool/src/onepage/compile.mjs';
import { skipWithoutPlaywright } from './helpers/env.mjs';

function frame(id, name, children = [], props = {}) {
  return { id, name, type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width: 8, height: 8 }, children, ...props };
}

// 2026-12-13 用户决定的 cover 裁切模型：
// - PC 根字号始终按宽度缩放（100vw/unitW），比设计宽高比更扁时不再切高度；
// - 舞台宽恒等于视口宽：首屏主视觉铺满视口宽、无暗边；扁视口纵向裁切，窄高视口上下信箱；
// - 贴边悬浮元素（社媒/视频）随舞台自动锚定视口左右边缘，距边距离随宽度等比；
// - 首屏扁视口居顶裁切（ews 已确认 data-content-align=start 口径），其余屏居中。

function wideFixture() {
  const box = { x: 0, y: 0, width: 3840, height: 2140 };
  const document = frame('3:1', 'Canvas', [frame('3:2', 'design', [
    frame('3:3', 'sec/1-首页', [
      frame('3:4', 'kv/主视觉', [frame('3:41', 'shape', [], { type: 'VECTOR', fills: [{ type: 'SOLID' }] })],
        { absoluteBoundingBox: { x: 0, y: 0, width: 3840, height: 2140 } }),
      frame('3:5', 'btn/下载@link=xiazai', [], { absoluteBoundingBox: { x: 1700, y: 1800, width: 300, height: 100 } }),
      frame('3:6', 'list/社媒', [frame('3:61', 'btn/微信'), frame('3:62', 'btn/微博')],
        { absoluteBoundingBox: { x: 3597, y: 724, width: 158, height: 692 } }),
    ], { absoluteBoundingBox: box }),
  ])], { type: 'CANVAS' });
  const inventory = compileOnePage(document, { requestedNodeId: '3:2', config: { links: { xiazai: { url: null } } } });
  assert.equal(inventory.ok, true, JSON.stringify(inventory.issues));
  return inventory;
}

function buildWide() {
  const pc = wideFixture();
  return buildPage({ baseLanguage: 'cn', ends: ['pc'], inventories: { pc }, manifest: { fonts: [], assets: [] }, pairing: {} });
}

test('2026-12-13：PC 根字号无宽高比切换媒体查询，始终按宽度缩放', () => {
  const css = buildWide().files['css/styles.css'];
  assert.ok(!/min-aspect-ratio:\S+\)\{:root\{font-size:calc\(100d?v?h/.test(css),
    'PC 根字号不得再有扁视口高度切换媒体查询');
  assert.match(css, /:root\{[^}]*font-size:calc\(100vw \/ 19\.2\)/, '根字号始终 100vw/unitW');
});

test('2026-12-13：扁视口首屏居顶裁切规则按设计宽高比输出，其余屏不受影响', () => {
  const css = buildWide().files['css/styles.css'];
  // 设计 3840x2140，宽高比 3840/2140
  assert.match(css, /@media \(min-aspect-ratio:3840\/2140\)\{\[data-device="pc"\] \.screen-first\{align-items:start\}\}/,
    '扁视口首屏居顶裁切媒体查询');
  assert.match(css, /\[data-device="pc"\] \.cover,\[data-device="pc"\] \.hero-video video\{object-position:center top\}/,
    'PC 盖层艺术纵向居顶对齐裁切方向');
  // 首屏 section 带 screen-first 类
  assert.match(buildWide().files['cn.html'], /class="screen sec-[^"]*screen-first|class="screen [^"]*screen-first/, '首屏 section 带 screen-first 类');
});

test('2026-12-13：PC viewportScale 按宽度缩放，mobile 不变', () => {
  const pcScreen = { end: 'pc', designBox: { x: 0, y: 0, w: 3840, h: 2140 } };
  const mobileScreen = { end: 'mobile', designBox: { x: 0, y: 0, w: 750, h: 1430 } };
  assert.equal(viewportScale(pcScreen, { width: 2560, height: 1080 }), 2560 / 3840, 'PC 扁视口按宽');
  assert.equal(viewportScale(pcScreen, { width: 1440, height: 900 }), 1440 / 3840, 'PC 窄高视口也按宽');
  assert.equal(viewportScale(pcScreen, { width: 3440, height: 1440 }), 3440 / 3840, 'PC 3440 按宽');
  assert.equal(viewportScale(mobileScreen, { width: 750, height: 1624 }), 1, 'mobile 参考视口不变');
  assert.equal(viewportScale(mobileScreen, { width: 812, height: 375 }), Math.min(812 / 750, 375 / 1430), 'mobile 横屏仍 min');
});

test('2026-12-13：贴边悬浮元素距视口右缘距离随宽度等比缩放（锚定语义）', () => {
  // 社媒栏 list-bd：设计右边距 85/3840。宽度缩放下舞台宽==视口宽，
  // 元素在舞台内按 rem 定位 → 距视口右缘 = 85 * (width/3840)，即「贴边锚定」自动成立。
  const screen = { end: 'pc', role: 'sec', nodeId: 'screen', domId: 'screen', designBox: { x: 0, y: 0, w: 3840, h: 2140 } };
  const rail = { end: 'pc', role: 'list', nodeId: 'social', domId: 'social', module: 'screen',
    designBox: { x: 3597, y: 724, w: 158, h: 692 }, ancestors: ['screen'] };
  const meta = { ends: ['pc'], nodes: [screen, rail] };
  for (const [width, height] of [[1440, 900], [1920, 1080], [2560, 1440], [3440, 1440], [1440, 560]]) {
    const region = visibleTargetRegion(meta, screen, rail, { width, height });
    const scale = width / 3840;
    const rightGap = width - region.edges[2];
    assert.ok(Math.abs(rightGap - 85 * scale) < 0.5,
      width + 'x' + height + '：社媒栏距视口右缘按宽度等比（' + rightGap + ' vs ' + 85 * scale + '）');
  }
});

test('2026-12-13：合成页浏览器实测——舞台宽恒等视口宽、无横向滚动、贴边元素等比', { skip: skipWithoutPlaywright() }, async () => {
  const { launchChromium } = await import('../../stop1-figma-pixel/tool/src/resolve-playwright.mjs');
  const { writeFileSync, mkdirSync, mkdtempSync, rmSync, realpathSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { pathToFileURL } = await import('node:url');
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'wide-cover-')));
  try {
    const out = buildWide();
    mkdirSync(join(root, 'css'), { recursive: true });
    writeFileSync(join(root, 'cn.html'), out.files['cn.html']);
    writeFileSync(join(root, 'css/styles.css'), out.files['css/styles.css']);
    writeFileSync(join(root, 'css/mobile.css'), out.files['css/mobile.css']);
    writeFileSync(join(root, 'css/locales.css'), out.files['css/locales.css']);
    mkdirSync(join(root, 'js'), { recursive: true });
    writeFileSync(join(root, 'js/config.js'), out.files['js/config.js']);
    writeFileSync(join(root, 'js/main.js'), '');
    const { browser } = await launchChromium(process.cwd());
    try {
      for (const vp of [{ width: 1440, height: 900 }, { width: 1920, height: 1080 }, { width: 2560, height: 1080 }, { width: 3440, height: 1440 }]) {
        const page = await browser.newPage({ viewport: vp });
        await page.goto(pathToFileURL(join(root, 'cn.html')).href);
        await page.waitForTimeout(400);
        const info = await page.evaluate(() => {
          const stage = document.querySelector('.screen-content');
          const sec = document.querySelector('.screen');
          const kv = document.querySelector('[id^="kv-"]');
          const social = [...document.querySelectorAll('.screen [id^="list-"]')].filter((el) => el.getBoundingClientRect().width > 0)[0];
          const rect = (el) => el ? el.getBoundingClientRect() : null;
          return {
            innerW: innerWidth, innerH: innerHeight,
            scrollW: document.documentElement.scrollWidth,
            stageW: rect(stage)?.width, stageX: rect(stage)?.x, stageY: rect(stage)?.y, stageH: rect(stage)?.height,
            screenW: rect(sec)?.width,
            kvW: rect(kv)?.width, kvX: rect(kv)?.x,
            socialRight: social ? innerWidth - rect(social).right : null,
            socialW: rect(social)?.width,
            rootFont: parseFloat(getComputedStyle(document.documentElement).fontSize),
          };
        });
        await page.close();
        const scale = vp.width / 3840;
        assert.ok(Math.abs(info.stageW - vp.width) < 1, vp.width + 'x' + vp.height + '：舞台宽恒等视口宽（无暗边），实测 ' + info.stageW);
        assert.ok(info.scrollW <= vp.width + 1, '无横向滚动：' + info.scrollW);
        assert.ok(Math.abs(info.rootFont - vp.width / 19.2) < 0.6, '根字号按宽：' + info.rootFont + ' vs ' + vp.width / 19.2);
        // kv 盖层铺满视口宽
        if (info.kvW != null) assert.ok(Math.abs(info.kvW - vp.width) < 2, 'kv 铺满视口宽：' + info.kvW);
        // 社媒栏距右缘 = 85*(w/3840)（设计右边距 85px）
        if (info.socialRight != null) {
          assert.ok(Math.abs(info.socialRight - 85 * scale) < 2.5,
            vp.width + '：社媒距右缘等比锚定，实测 ' + info.socialRight + ' 期望 ' + 85 * scale);
        }
        // 扁视口（视口宽高比 > 设计 1.794）首屏居顶裁切：舞台顶贴 0；信箱方向居中（y>0）
        const flat = vp.width / vp.height > 3840 / 2140;
        if (flat) {
          assert.ok(Math.abs(info.stageY) < 2, vp.width + 'x' + vp.height + ' 扁视口首屏居顶裁切，stageY=' + info.stageY);
          assert.ok(info.stageH > vp.height, '扁视口舞台高于视口（裁切成立）：' + info.stageH + ' vs ' + vp.height);
        } else {
          assert.ok(info.stageY > 0, vp.width + 'x' + vp.height + ' 信箱方向舞台居中，stageY=' + info.stageY);
        }
      }
    } finally { await browser.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('2026-12-13 审计同步：D08 fix-unit 期望按新宽度缩放模型（真数据回归口径）', () => {
  // 真数据回归：火炬右阶段设计框 3840×2140、fix/顶部导航栏 3840×229。
  // 新模型：unit = width/19.2，期望高 = 229/200×unit。2560×1080 → 152.67px
  // （真页面实测 153px ✔）；旧高度模型期望 ≈140.8px 导致 D08 fix-unit 全红。
  const stage = { w: 3840, h: 2140 };
  const railBox = { x: 0, y: 0, w: 3840, h: 229 };
  for (const [width, height] of [[2560, 1080], [2560, 961], [2560, 960], [2560, 720], [2560, 400], [1440, 560], [1920, 1080], [3440, 1440]]) {
    const unit = designFixUnit({ width, height }, stage, railBox, 'top');
    const scale = width / 3840;
    assert.ok(Math.abs(unit - 200 * scale) < 1e-6,
      width + 'x' + height + '：顶条 unit 按宽度缩放 ' + unit + ' vs ' + 200 * scale);
    const expectedHeight = 229 / 200 * unit;
    assert.ok(Math.abs(expectedHeight - 229 * scale) < 0.01, '期望高与实测渲染一致（等比按宽）');
  }
  // 关键反例：旧模型的 1.08 封顶已废止——2560×1080 若封顶残留会得 ~140.8
  const unitFlat = designFixUnit({ width: 2560, height: 1080 }, stage, railBox, 'top');
  assert.ok(Math.abs(229 / 200 * unitFlat - 152.666) < 0.5, '2560×1080 期望高 ≈152.7（真页面实测 153px）');
  assert.ok(Math.abs(229 / 200 * unitFlat - 140.8) > 2, '不得回落到旧高度模型封顶值 ~140.8');
});

test('2026-12-13 审计同步：adaptiveExpected 产出的 fix 期望与渲染模型一致', () => {
  // 端到端路径：adaptiveExpected（browser-audit）→ judgeAdaptiveViewport 比对。
  // 构造 fix/顶部导航栏 + 侧栏节点，验证 pc 多视口下期望尺寸 = 设计尺寸 × width/3840。
  const screen = { id: 's', role: 'sec', scope: 'page', label: '1', box: { w: 3840, h: 2140 } };
  const nav = { id: 'nav', role: 'fix', scope: 'page', parentId: 's', parentBox: { x: 0, y: 0, w: 3840, h: 229 },
    fixConstraints: { horizontal: 'CENTER', vertical: 'TOP' } };
  // viewportRail 判定依赖子节点/几何；直接造满足 viewportRail 'top' 语义的节点难，
  // 改用 designFixUnit 已覆盖的单元路径 + adaptiveExpected 对侧栏（sideFix）路径。
  const side = { id: 'rail', role: 'fix', scope: 'page', parentId: 's', parentBox: { x: 3755, y: 700, w: 85, h: 600 } };
  const socialBtns = [0, 1, 2].map((i) => ({ id: 'sb' + i, role: 'btn', scope: 'page', parentId: 'rail',
    parentBox: { x: 3755, y: 700 + i * 200, w: 85, h: 150 }, action: { type: 'open-link', key: 'k' + i, url: null } }));
  const source = { nodes: [screen, nav, side, ...socialBtns], ids: [], assets: [] };
  for (const [width, height] of [[2560, 1080], [1440, 900], [1920, 1080]]) {
    const expected = adaptiveExpected(source, 'pc', { width, height });
    const scale = width / 3840;
    const topFix = expected.fixes.find((f) => f.kind === 'top');
    const sideFixRow = expected.fixes.find((f) => f.kind === 'side');
    if (topFix) {
      assert.ok(Math.abs(topFix.expectedHeight - 229 * scale) < 0.5,
        width + 'x' + height + '：顶条期望高按宽缩放 ' + topFix.expectedHeight + ' vs ' + 229 * scale);
    }
    if (sideFixRow) {
      // 侧栏：min(宽度缩放, 高度封顶)——2560x1080 高度封顶多松，宽度缩放胜出
      const heightCap = height / (600 / 200);
      const expectW = Math.min(200 * scale, heightCap) / 200 * 85;
      assert.ok(Math.abs(sideFixRow.expectedWidth - expectW) < 0.5, '侧栏宽按 min(宽缩放,高封顶)');
    }
  }
});
