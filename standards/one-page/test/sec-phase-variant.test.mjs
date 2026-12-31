import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { buildInventory } from '../../figma-naming/tool/src/inventory.mjs';
import { compileOnePage } from '../../figma-naming/tool/src/onepage/compile.mjs';
import { buildPage } from '../src/c-page-render.mjs';
import { hasPlaywright } from './helpers/env.mjs';
import { findChromiumExecutable, launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';

const rect = (x, y, width, height) => ({ x, y, width, height });
const solidFill = (r, g, b, a = 1) => [{ type: 'SOLID', visible: true, opacity: a, color: { r, g, b, a } }];
const textStyle = (fontSize = 48, fontWeight = 700, fontFamily = 'TestSans') => ({
  fontFamily,
  fontWeight,
  fontSize,
  lineHeightPx: Math.round(fontSize * 1.3),
  textAlignHorizontal: 'LEFT',
});

const DUMMY_FONT = {
  sha256: '0'.repeat(64),
  path: 'css/font/' + '0'.repeat(64) + '.woff2',
  faces: ['TestSans/400', 'TestSans/700'],
};

const TINY_PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=';

function makePhaseDoc({ extraOverrides = null, withAssets = false } = {}) {
  const phase1Children = [
    ...(withAssets ? [
      {
        id: 'comp:phase1:bg',
        name: 'bg/阶段1底图',
        type: 'RECTANGLE',
        visible: true,
        absoluteBoundingBox: rect(2400, 0, 1920, 1080),
        fills: [{ type: 'IMAGE', visible: true, imageRef: 'img-bg-1' }],
      },
      {
        id: 'comp:phase1:fg',
        name: 'img/阶段1前景@part=foreground',
        type: 'RECTANGLE',
        visible: true,
        absoluteBoundingBox: rect(2460, 600, 400, 480),
        fills: [{ type: 'IMAGE', visible: true, imageRef: 'img-fg-1' }],
      },
    ] : []),
    {
      id: 'comp:phase1:title',
      name: 'title/阶段1标题',
      type: 'FRAME',
      visible: true,
      absoluteBoundingBox: rect(2520, 180, 1200, 120),
      children: [
        {
          id: 'comp:phase1:text',
          name: '阶段1文案',
          type: 'TEXT',
          visible: true,
          characters: 'PHASE 1 首屏内容（初始阶段）',
          absoluteBoundingBox: rect(2520, 180, 1200, 90),
          fills: solidFill(1, 1, 1),
          style: textStyle(56, 700),
        },
      ],
    },
    {
      id: 'comp:phase1:desc',
      name: '阶段1说明',
      type: 'TEXT',
      visible: true,
      characters: '阶段 1 展示区：切到 phase 1.5 后隐藏',
      absoluteBoundingBox: rect(2520, 340, 1400, 60),
      fills: solidFill(0.75, 0.85, 1),
      style: textStyle(30, 400),
    },
  ];

  const phase15Children = [
    ...(withAssets ? [
      {
        id: 'comp:phase15:bg',
        name: 'bg/阶段1.5底图',
        type: 'RECTANGLE',
        visible: true,
        absoluteBoundingBox: rect(2400, 1160, 1920, 1080),
        fills: [{ type: 'IMAGE', visible: true, imageRef: 'img-bg-15' }],
      },
      {
        id: 'comp:phase15:fg',
        name: 'img/阶段1.5前景@part=foreground',
        type: 'RECTANGLE',
        visible: true,
        absoluteBoundingBox: rect(3800, 600 + 1160, 400, 480),
        fills: [{ type: 'IMAGE', visible: true, imageRef: 'img-fg-15' }],
      },
    ] : []),
    {
      id: 'comp:phase15:title',
      name: 'title/阶段1.5标题',
      type: 'FRAME',
      visible: true,
      absoluteBoundingBox: rect(2520, 1340, 1200, 120),
      children: [
        {
          id: 'comp:phase15:text',
          name: '阶段1.5文案',
          type: 'TEXT',
          visible: true,
          characters: 'PHASE 1.5 首屏内容（切换后阶段）',
          absoluteBoundingBox: rect(2520, 1340, 1200, 90),
          fills: solidFill(1, 0.88, 0.45),
          style: textStyle(56, 700),
        },
      ],
    },
    {
      id: 'comp:phase15:desc',
      name: '阶段1.5说明',
      type: 'TEXT',
      visible: true,
      characters: '阶段 1.5 展示区：运行时动态切换成功',
      absoluteBoundingBox: rect(2520, 1500, 1400, 60),
      fills: solidFill(1, 0.72, 0.84),
      style: textStyle(30, 400),
    },
  ];

  const componentSet = {
    id: 'cs:phase',
    name: 'sec/1-首屏组件集',
    type: 'COMPONENT_SET',
    visible: true,
    absoluteBoundingBox: rect(2400, 0, 1920, 2240),
    componentPropertyDefinitions: {
      phase: {
        type: 'VARIANT',
        defaultValue: 'phase 1',
        variantOptions: ['phase 1', 'phase 1.5'],
      },
    },
    children: [
      {
        id: 'comp:phase1',
        name: 'phase=phase 1',
        type: 'COMPONENT',
        visible: true,
        absoluteBoundingBox: rect(2400, 0, 1920, 1080),
        children: phase1Children,
      },
      {
        id: 'comp:phase15',
        name: 'phase=phase 1.5',
        type: 'COMPONENT',
        visible: true,
        absoluteBoundingBox: rect(2400, 1160, 1920, 1080),
        children: phase15Children,
      },
    ],
  };

  const sec1Instance = {
    id: 'inst:sec1',
    name: 'sec/1-首屏@state=phase',
    type: 'INSTANCE',
    visible: true,
    componentId: 'comp:phase1',
    componentProperties: {
      phase: { type: 'VARIANT', value: 'phase 1' },
    },
    ...(extraOverrides ? { overrides: extraOverrides } : {}),
    absoluteBoundingBox: rect(0, 0, 1920, 1080),
    children: [
      {
        id: 'Iinst:sec1;comp:phase1:title',
        name: 'title/阶段1标题',
        type: 'FRAME',
        visible: true,
        absoluteBoundingBox: rect(120, 180, 1200, 120),
        children: [
          {
            id: 'Iinst:sec1;comp:phase1:text',
            name: '阶段1文案',
            type: 'TEXT',
            visible: true,
            characters: 'PHASE 1 首屏内容（初始阶段）',
            absoluteBoundingBox: rect(120, 180, 1200, 90),
            fills: solidFill(1, 1, 1),
            style: textStyle(56, 700),
          },
        ],
      },
    ],
  };

  const sec2Frame = {
    id: 'frame:sec2',
    name: 'sec/2-次屏',
    type: 'FRAME',
    visible: true,
    absoluteBoundingBox: rect(0, 1280, 1920, 1080),
    children: [
      {
        id: 'frame:sec2:copy',
        name: '次屏正文',
        type: 'TEXT',
        visible: true,
        characters: '普通 FRAME 次屏内容',
        absoluteBoundingBox: rect(120, 1420, 800, 60),
        fills: solidFill(0.9, 0.9, 0.9),
        style: textStyle(32, 400),
      },
    ],
  };

  return {
    id: 'canvas:root',
    name: '工作台',
    type: 'CANVAS',
    children: [
      {
        id: 'frame:cn_pc',
        name: 'cn_pc',
        type: 'FRAME',
        visible: true,
        absoluteBoundingBox: rect(0, 0, 4500, 2600),
        children: [sec1Instance, sec2Frame, componentSet],
      },
    ],
  };
}

function compileAndBuild({ extraOverrides = null, withAssets = false, dataUrl = null } = {}) {
  const doc = makePhaseDoc({ extraOverrides, withAssets });
  const inv = buildInventory(doc, { requestedNodeId: 'frame:cn_pc' });
  assert.equal(inv.ok, true);
  assert.deepEqual(inv.page.pageBox, { x: 0, y: 0, w: 1920, h: 2160 });

  const compiled = compileOnePage(doc, {
    requestedNodeId: 'frame:cn_pc',
    config: {
      bindings: {
        'node:inst:sec1': {
          state: {
            path: 'phase',
            property: 'phase',
            values: { 'phase 1': 'phase 1', 'phase 1.5': 'phase 1.5' },
          },
        },
      },
    },
  });
  assert.equal(compiled.ok, true);
  assert.equal(compiled.status, 'ready');

  const assets = withAssets ? [
    { end: 'pc', nodeId: 'comp:phase1:bg', path: 'assets/bg1.png', width: 1, height: 1, box: rect(2400, 0, 1920, 1080) },
    { end: 'pc', nodeId: 'comp:phase1:fg', path: 'assets/fg1.png', width: 1, height: 1, box: rect(2460, 600, 400, 480) },
    { end: 'pc', nodeId: 'comp:phase15:bg', path: 'assets/bg15.png', width: 1, height: 1, box: rect(2400, 1160, 1920, 1080) },
    { end: 'pc', nodeId: 'comp:phase15:fg', path: 'assets/fg15.png', width: 1, height: 1, box: rect(3800, 1760, 400, 480) },
  ] : [];

  const built = buildPage({
    baseLanguage: 'cn',
    ends: ['pc'],
    inventories: { pc: compiled },
    manifest: { assets, fonts: [DUMMY_FONT] },
    pairing: {},
    ...(dataUrl ? { dataUrl } : {}),
  });
  return { inv, compiled, built };
}

test('buildPage：sec/1@state=phase 渲染 data-state / data-state-host 与完整分屏层级 .variant-face，普通 FRAME sec/2 零回归', () => {
  const { built } = compileAndBuild({ withAssets: true });
  const html = built.files['cn.html'];
  const css = built.files['css/styles.css'];

  assert.match(css, /\.screen>\.variant-face\{place-items:center;min-height:inherit\}/);

  const sec1Match = html.match(/<section[^>]*data-screen="1"[^>]*>[\s\S]*?<\/section>/);
  assert.ok(sec1Match, '应生成 data-screen="1"');
  const sec1Html = sec1Match[0];
  assert.match(sec1Html, /data-state="phase 1"/);
  assert.match(sec1Html, /data-state-host="inst:sec1"/);

  const face1Match = sec1Html.match(/<div class="variant-face" data-variant-value="phase 1">[\s\S]*?(?=<div class="variant-face" data-variant-value="phase 1\.5")/);
  const face15Match = sec1Html.match(/<div class="variant-face" data-variant-value="phase 1\.5" hidden inert>[\s\S]*<\/div><\/section>/);
  assert.ok(face1Match, '应存在默认可见的 phase 1 .variant-face');
  assert.ok(face15Match, '应存在初始 hidden inert 的 phase 1.5 .variant-face');

  // 每个变体面内都复用完整分屏层级：bg cover、首屏 hero-video、foreground、.screen-content
  for (const [label, snippet, expectedText] of [
    ['phase 1', face1Match[0], 'PHASE 1 首屏内容（初始阶段）'],
    ['phase 1.5', face15Match[0], 'PHASE 1.5 首屏内容（切换后阶段）'],
  ]) {
    assert.match(snippet, /class="cover"/, `${label} 应包含 bg cover`);
    assert.match(snippet, /class="hero-video" data-hero-video/, `${label} 应包含首屏 hero-video`);
    assert.match(snippet, /data-foreground/, `${label} 应包含 foreground 层`);
    assert.match(snippet, /<div class="screen-content">/, `${label} 应包含 .screen-content`);
    assert.ok(snippet.includes(expectedText), `${label} 应包含对应阶段文案`);
  }

  // 普通 FRAME 分屏 sec/2 零回归：直接挂 .screen-content，无 data-state / .variant-face
  const sec2Match = html.match(/<section[^>]*data-screen="2"[^>]*>[\s\S]*?<\/section>/);
  assert.ok(sec2Match, '应生成 data-screen="2"');
  const sec2Html = sec2Match[0];
  assert.doesNotMatch(sec2Html, /data-state=/);
  assert.doesNotMatch(sec2Html, /class="variant-face"/);
  assert.match(sec2Html, /<section[^>]*data-screen="2"[^>]*><div class="screen-content">/);
  assert.ok(sec2Html.includes('普通 FRAME 次屏内容'));
});

test('buildPage：sec/1@state=phase 仍保留 rejectStructuralOverride 校验', () => {
  assert.throws(
    () => compileAndBuild({
      extraOverrides: [{ id: 'inst:sec1', overriddenFields: ['size'] }],
    }),
    /结构覆写|无法在状态变体展开后还原|overriddenFields|size/,
  );
});

const chromeExecutable = findChromiumExecutable();
const skipWithoutBrowser = () => (hasPlaywright || chromeExecutable ? false : '需要本地 playwright-core 或 Chromium/Chrome');

test('运行时：headless Chrome 加载并切换 phase 1 ↔ phase 1.5，验证 DOM 可见性与真实截图差异', { skip: skipWithoutBrowser() }, async (context) => {
  const tmpDir = mkdtempSync(join(tmpdir(), 'onepage-sec-phase-'));
  context.after(() => rmSync(tmpDir, { recursive: true, force: true }));

  let currentPhase = 'phase 1';
  let built;
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/api/state') {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ phase: currentPhase }));
      return;
    }
    const rel = url.pathname === '/' ? 'cn.html' : url.pathname.replace(/^\/+/, '');
    let content = built.files[rel];
    if (content != null) {
      if (rel === 'js/config.js') {
        content = content + '\nwindow.OnePageConfig.dataUrl = ' + JSON.stringify(origin + '/api/state') + ';\n';
      }
      const ext = rel.split('.').at(-1);
      const types = { html: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8', js: 'application/javascript; charset=utf-8' };
      res.setHeader('content-type', types[ext] || 'application/octet-stream');
      res.end(content);
      return;
    }
    if (rel.startsWith('assets/') && rel.endsWith('.png')) {
      res.setHeader('content-type', 'image/png');
      res.end(Buffer.from(TINY_PNG_B64, 'base64'));
      return;
    }
    res.statusCode = 404;
    res.end('not found');
  });
  server.listen(0, '127.0.0.1');
  context.after(() => { server.close(); server.closeAllConnections(); });
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;

  ({ built } = compileAndBuild({ withAssets: false, dataUrl: origin + '/api/state' }));
  for (const [rel, content] of Object.entries(built.files)) {
    const full = join(tmpDir, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content, 'utf8');
  }

  const outDir = process.env.SEC_PHASE_SCREENSHOT_DIR || tmpDir;
  mkdirSync(outDir, { recursive: true });
  const shot1Path = join(outDir, 'after-phase1.png');
  const shot15Path = join(outDir, 'after-phase15.png');

  if (hasPlaywright) {
    const { browser } = await launchChromium();
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });

      // 1. 初始加载 phase 1
      await page.goto(origin + '/cn.html', { waitUntil: 'networkidle' });
      await page.waitForFunction(() => document.documentElement.dataset.dataState === 'ready', { timeout: 8000 });
      const phase1State = await page.evaluate(() => {
        const sec = document.querySelector('section[data-screen="1"]');
        const face1 = sec.querySelector(':scope > .variant-face[data-variant-value="phase 1"]');
        const face15 = sec.querySelector(':scope > .variant-face[data-variant-value="phase 1.5"]');
        const activeContent = sec.querySelector(':scope > .screen-content')
          ?? sec.querySelector(':scope > .variant-face:not([hidden]) > .screen-content');
        return {
          state: sec.dataset.state,
          host: sec.dataset.stateHost,
          face1Hidden: face1.hidden,
          face15Hidden: face15.hidden,
          activeText: activeContent?.textContent?.trim() ?? '',
          activeContentRect: activeContent?.getBoundingClientRect().toJSON() ?? null,
        };
      });
      assert.equal(phase1State.state, 'phase 1');
      assert.equal(phase1State.host, 'inst:sec1');
      assert.equal(phase1State.face1Hidden, false);
      assert.equal(phase1State.face15Hidden, true);
      assert.match(phase1State.activeText, /PHASE 1 首屏内容/);
      assert.ok(phase1State.activeContentRect.width > 0 && phase1State.activeContentRect.height > 0);
      await page.screenshot({ path: shot1Path });

      // 2. 切到 phase 1.5（真实数据接口下发 phase 1.5）
      currentPhase = 'phase 1.5';
      await page.goto(origin + '/cn.html', { waitUntil: 'networkidle' });
      await page.waitForFunction(() => document.documentElement.dataset.dataState === 'ready', { timeout: 8000 });
      const phase15State = await page.evaluate(() => {
        const sec = document.querySelector('section[data-screen="1"]');
        const face1 = sec.querySelector(':scope > .variant-face[data-variant-value="phase 1"]');
        const face15 = sec.querySelector(':scope > .variant-face[data-variant-value="phase 1.5"]');
        const activeContent = sec.querySelector(':scope > .screen-content')
          ?? sec.querySelector(':scope > .variant-face:not([hidden]) > .screen-content');
        return {
          state: sec.dataset.state,
          face1Hidden: face1.hidden,
          face15Hidden: face15.hidden,
          activeText: activeContent?.textContent?.trim() ?? '',
          activeContentRect: activeContent?.getBoundingClientRect().toJSON() ?? null,
        };
      });
      assert.equal(phase15State.state, 'phase 1.5');
      assert.equal(phase15State.face1Hidden, true);
      assert.equal(phase15State.face15Hidden, false);
      assert.match(phase15State.activeText, /PHASE 1\.5 首屏内容/);
      assert.ok(phase15State.activeContentRect.width > 0 && phase15State.activeContentRect.height > 0);
      await page.screenshot({ path: shot15Path });
    } finally {
      await browser.close();
    }
  } else {
    const runChrome = promisify(execFile);
    const baseArgs = ['--headless=new', '--disable-gpu', '--no-sandbox', '--hide-scrollbars', '--window-size=1280,900', '--virtual-time-budget=2500'];
    const dumpDom = async (url) => (await runChrome(chromeExecutable, [...baseArgs, '--dump-dom', url], { maxBuffer: 10 * 1024 * 1024 })).stdout;
    const snap = async (url, outFile) => { await runChrome(chromeExecutable, [...baseArgs, `--screenshot=${outFile}`, url], { maxBuffer: 10 * 1024 * 1024 }); };

    // 1. phase 1
    currentPhase = 'phase 1';
    const dom1 = await dumpDom(origin + '/cn.html?p=1');
    assert.match(dom1, /data-data-state="ready"/);
    assert.match(dom1, /data-state="phase 1"/);
    assert.match(dom1, /<div class="variant-face" data-variant-value="phase 1">/);
    assert.match(dom1, /<div class="variant-face" data-variant-value="phase 1\.5" hidden="" inert="">/);
    await snap(origin + '/cn.html?p=1', shot1Path);

    // 2. phase 1.5
    currentPhase = 'phase 1.5';
    const dom15 = await dumpDom(origin + '/cn.html?p=15');
    assert.match(dom15, /data-data-state="ready"/);
    assert.match(dom15, /data-state="phase 1\.5"/);
    assert.match(dom15, /<div class="variant-face" data-variant-value="phase 1" hidden="" inert="">/);
    assert.match(dom15, /<div class="variant-face" data-variant-value="phase 1\.5">/);
    await snap(origin + '/cn.html?p=15', shot15Path);
  }

  const png1 = readFileSync(shot1Path);
  const png15 = readFileSync(shot15Path);
  assert.ok(png1.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')));
  assert.ok(png15.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')));
  assert.equal(png1.equals(png15), false, 'phase 1 与 phase 1.5 渲染截图应有明显视觉差异');
});
