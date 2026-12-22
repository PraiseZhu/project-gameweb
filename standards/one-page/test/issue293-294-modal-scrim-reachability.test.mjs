import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { createSafeStaticServer } from '../../stop1-figma-pixel/tool/src/safe-server.mjs';
import { launchChromium, resolveModule } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { skipWithoutPlaywright } from './helpers/env.mjs';
import { buildPage, fullscreenModal, hasOpaqueFill } from '../src/c-page-render.mjs';
import { interactionChecks, planFullscreenDialogs, probeModalEntry } from '../src/c-check/browser-audit.mjs';
import {
  collectModalAcceptancePlan,
  compositeOverlayReference,
  isBlackScrimColor,
  judgeModalAcceptance,
  reachableModalIds,
} from '../src/c-check/overlay-reference.mjs';
import { assertOverlayProofCoverage } from '../src/e-multilang/e-check.mjs';
import { measureOverlayProofs } from '../src/e-multilang/overlay-proof.mjs';

const stage = { x: 0, y: 0, w: 1920, h: 1080 };
const opaqueFill = (opacity = 1, a = 1) => ({ type: 'SOLID', color: { r: 0.04, g: 0.04, b: 0.06, a }, opacity, visible: true });

function loadPng() {
  const path = resolveModule('pngjs');
  return createRequire(path)(path).PNG;
}

function solidPng(width, height, [r, g, b, a]) {
  const PNG = loadPng();
  const img = new PNG({ width, height });
  for (let i = 0; i < width * height; i += 1) {
    const at = i * 4;
    img.data[at] = r;
    img.data[at + 1] = g;
    img.data[at + 2] = b;
    img.data[at + 3] = a;
  }
  return PNG.sync.write(img);
}

// ── #293: 透明全画布框 vs 真全屏实底判定 ──────────────────────────────────

test('#293 fullscreenModal: 透明全画布框与仅含 ref/背景 的框不得判为全屏实底', () => {
  const transparentFrame = { role: 'modal', parentBox: stage, box: stage };
  assert.equal(hasOpaqueFill(transparentFrame), false);
  assert.equal(fullscreenModal(transparentFrame, [], stage), false);

  const translucentFrame = { role: 'modal', parentBox: stage, box: stage, style: { fills: [opaqueFill(0.6, 1)] } };
  assert.equal(fullscreenModal(translucentFrame, [], stage), false);

  const hiddenFillFrame = { role: 'modal', parentBox: stage, box: stage, style: { fills: [{ ...opaqueFill(1, 1), visible: false }] } };
  assert.equal(fullscreenModal(hiddenFillFrame, [], stage), false);

  const refOnlyBg = [{ role: 'bg', why: 'ref', parentBox: { x: 0, y: 0, w: 1920, h: 1080 }, style: { fills: [opaqueFill(1, 1)] } }];
  assert.equal(fullscreenModal(transparentFrame, refOnlyBg, stage), false);

  const translucentBg = [{ role: 'bg', parentBox: { x: 0, y: 0, w: 1920, h: 1080 }, style: { fills: [opaqueFill(0.6, 1)] } }];
  assert.equal(fullscreenModal(transparentFrame, translucentBg, stage), false);
});

test('#293 fullscreenModal: 不透明填充、非 ref 满铺不透明背景或明确全屏导航语义判为全屏实底', () => {
  const opaqueFrame = { role: 'modal', parentBox: stage, box: stage, style: { fills: [opaqueFill(1, 1)] } };
  assert.equal(hasOpaqueFill(opaqueFrame), true);
  assert.equal(fullscreenModal(opaqueFrame, [], stage), true);

  const nonRefOpaqueBg = [{ role: 'bg', parentBox: { x: 0, y: 0, w: 1920, h: 1080 }, style: { fills: [opaqueFill(1, 1)] } }];
  const transparentFrame = { role: 'modal', parentBox: stage, box: stage };
  assert.equal(fullscreenModal(transparentFrame, nonRefOpaqueBg, stage), true);

  const navGroup = { id: 'nav-group', layout: { layoutMode: 'VERTICAL', itemSpacing: 16 } };
  const closeBtn = { id: 'close-btn', action: { type: 'close-modal' } };
  const navItems = [
    { id: 'go-1', action: { type: 'go-section' } },
    { id: 'go-2', action: { type: 'go-section' } },
  ];
  assert.equal(fullscreenModal(transparentFrame, [closeBtn, navGroup], stage, (n) => n === navGroup ? navItems : []), true);
  assert.equal(fullscreenModal(transparentFrame, [closeBtn, navGroup], stage, (n) => n === navGroup ? navItems.slice(0, 1) : []), false);
});

test('#293 style.opacity 与 node.opacity 参与容器、填充、渐变、IMAGE 与满铺 bg 的不透明乘积判定', () => {
  const transparentFrame = { role: 'modal', parentBox: stage, box: stage };
  const solidOpaque = opaqueFill(1, 1);

  // 容器自身 style.opacity: 0 / 0.6 / 1（保留显式 0，不得回退为 1）
  assert.equal(hasOpaqueFill({ ...transparentFrame, style: { opacity: 0, fills: [solidOpaque] } }), false);
  assert.equal(hasOpaqueFill({ ...transparentFrame, style: { opacity: 0.6, fills: [solidOpaque] } }), false);
  assert.equal(hasOpaqueFill({ ...transparentFrame, style: { opacity: 1, fills: [solidOpaque] } }), true);
  assert.equal(fullscreenModal({ ...transparentFrame, style: { opacity: 0, fills: [solidOpaque] } }, [], stage), false);
  assert.equal(fullscreenModal({ ...transparentFrame, style: { opacity: 0.6, fills: [solidOpaque] } }, [], stage), false);
  assert.equal(fullscreenModal({ ...transparentFrame, style: { opacity: 1, fills: [solidOpaque] } }, [], stage), true);

  // 兼容 node.opacity，优先 style.opacity（显式 0 覆盖 node.opacity: 1）
  assert.equal(hasOpaqueFill({ ...transparentFrame, opacity: 0.5, style: { fills: [solidOpaque] } }), false);
  assert.equal(hasOpaqueFill({ ...transparentFrame, opacity: 1, style: { opacity: 0, fills: [solidOpaque] } }), false);

  // 自身带填充的 bg
  const bgFill = (styleOpacity, fill = solidOpaque) => [{ role: 'bg', parentBox: { x: 0, y: 0, w: 1920, h: 1080 }, style: { opacity: styleOpacity, fills: [fill] } }];
  assert.equal(fullscreenModal(transparentFrame, bgFill(0), stage), false);
  assert.equal(fullscreenModal(transparentFrame, bgFill(0.6), stage), false);
  assert.equal(fullscreenModal(transparentFrame, bgFill(1), stage), true);

  // 无 fills 的 bg（style.opacity 优先、兼容 child.opacity、transparent 排除）
  const bareBg = (extra) => [{ role: 'bg', parentBox: { x: 0, y: 0, w: 1920, h: 1080 }, ...extra }];
  assert.equal(fullscreenModal(transparentFrame, bareBg({ style: { opacity: 0 } }), stage), false);
  assert.equal(fullscreenModal(transparentFrame, bareBg({ style: { opacity: 0.6 } }), stage), false);
  assert.equal(fullscreenModal(transparentFrame, bareBg({ style: { opacity: 1 } }), stage), true);
  assert.equal(fullscreenModal(transparentFrame, bareBg({ opacity: 0.5 }), stage), false);
  assert.equal(fullscreenModal(transparentFrame, bareBg({ opacity: 1, style: { opacity: 0 } }), stage), false);
  assert.equal(fullscreenModal(transparentFrame, bareBg({ style: { opacity: 1 }, transparent: true }), stage), false);

  // 父层 modal 半透明/透明 + 子 bg 自身不透明 → 整体乘积低于阈值，不得判全屏实底
  assert.equal(fullscreenModal({ ...transparentFrame, style: { opacity: 0.6 } }, bgFill(1), stage), false);
  assert.equal(fullscreenModal({ ...transparentFrame, style: { opacity: 0 } }, bareBg({ style: { opacity: 1 } }), stage), false);
  assert.equal(fullscreenModal({ ...transparentFrame, opacity: 0.6 }, bareBg({ opacity: 1 }), stage), false);

  // 乘积低于阈值（SOLID / GRADIENT / IMAGE）
  assert.equal(hasOpaqueFill({ ...transparentFrame, style: { opacity: 0.99, fills: [opaqueFill(0.99, 1)] } }), false);
  const gradFill = { type: 'GRADIENT_LINEAR', opacity: 1, visible: true, gradientStops: [{ color: { r: 0, g: 0, b: 0, a: 1 } }, { color: { r: 0, g: 0, b: 0, a: 0.95 } }] };
  assert.equal(hasOpaqueFill({ ...transparentFrame, style: { opacity: 1, fills: [gradFill] } }), false);
  const imageFill = { type: 'IMAGE', opacity: 1, visible: true };
  assert.equal(hasOpaqueFill({ ...transparentFrame, style: { opacity: 0.9, fills: [imageFill] } }), false);
  assert.equal(hasOpaqueFill({ ...transparentFrame, style: { opacity: 1, fills: [imageFill] } }), true);
});

test('#293 planFullscreenDialogs 排除透明全画布普通弹窗，保留真全屏实底弹窗', () => {
  const inventory = {
    nodes: [
      { id: 'sec', scope: 'page', role: 'sec', type: 'FRAME', parentId: null, box: stage },
      { id: 'open-normal', scope: 'page', role: 'btn', type: 'FRAME', parentId: 'sec', box: stage,
        action: { type: 'open-modal', targets: [{ id: 'modal-normal', scope: 'modal:normal' }] } },
      { id: 'open-full', scope: 'page', role: 'btn', type: 'FRAME', parentId: 'sec', box: stage,
        action: { type: 'open-modal', targets: [{ id: 'modal-full', scope: 'modal:full' }] } },
      { id: 'modal-normal', scope: 'modal:normal', role: 'modal', type: 'FRAME', parentId: null, box: stage, parentBox: stage },
      { id: 'modal-full', scope: 'modal:full', role: 'modal', type: 'FRAME', parentId: null, box: stage, parentBox: stage,
        style: { fills: [opaqueFill(1, 1)] } },
    ],
    attachments: { modals: [{ id: 'normal', nodes: [] }, { id: 'full', nodes: [] }] },
  };
  const groups = planFullscreenDialogs({ pc: inventory });
  const targetIds = groups.flatMap((g) => g.targets.map((t) => t.targetNodeId));
  assert.deepEqual(targetIds, ['modal-full']);
});

test('#293 isBlackScrimColor 与 judgeModalAcceptance 校验黑色 0.55–0.65 并防 DOM 全屏自证', () => {
  assert.equal(isBlackScrimColor('rgba(0, 0, 0, 0.6)'), true);
  assert.equal(isBlackScrimColor('rgba(0, 0, 0, 0.55)'), true);
  assert.equal(isBlackScrimColor('rgba(0, 0, 0, 0.65)'), true);
  assert.equal(isBlackScrimColor('rgba(0, 0, 0, 0.54)'), false);
  assert.equal(isBlackScrimColor('rgba(0, 0, 0, 0.66)'), false);
  assert.equal(isBlackScrimColor('rgb(0, 0, 0)'), false);
  assert.equal(isBlackScrimColor('rgba(10, 11, 16, 0.6)'), false);

  const base = {
    plan: { modalId: 'modal-normal' },
    hit: true,
    openedModalId: 'modal-normal',
    layered: true,
    closeOwnSize: { layoutScale: 1, closeScale: 1, closeInsideLayout: false },
    close: { hasControl: true, closed: true, residual: { hidden: true, visible: false, locked: false } },
    escape: { closed: true, residual: { hidden: true, visible: false, locked: false } },
    backdropDismiss: { applicable: true, closed: true, residual: { hidden: true, visible: false, locked: false } },
  };
  assert.deepEqual(judgeModalAcceptance({
    ...base, expectedFullscreen: false, fullscreen: false, backdrop: 'rgba(0, 0, 0, 0.6)', scrimAlpha: 0.6,
  }), []);
  const spoofedFullscreen = judgeModalAcceptance({
    ...base, expectedFullscreen: false, fullscreen: true, backdrop: 'rgb(10, 11, 16)', scrimAlpha: 1,
  });
  assert.ok(spoofedFullscreen.includes('fullscreen-mismatch'));
  assert.ok(spoofedFullscreen.includes('scrim'));
  const wrongColorScrim = judgeModalAcceptance({
    ...base, expectedFullscreen: false, fullscreen: false, backdrop: 'rgba(10, 11, 16, 0.6)', scrimAlpha: 0.6,
  });
  assert.ok(wrongColorScrim.includes('scrim'));
  const missingFullscreenClass = judgeModalAcceptance({
    ...base, expectedFullscreen: true, fullscreen: false, backdrop: 'rgb(10, 11, 16)', scrimAlpha: 1,
  });
  assert.ok(missingFullscreenClass.includes('fullscreen-mismatch'));
});

test('#293 BASE_CSS 保留透明框点透关闭与通用关闭按钮锚定', () => {
  const renderSource = readFileSync(new URL('../src/c-page-render.mjs', import.meta.url), 'utf8');
  assert.match(renderSource, /\.overlay:not\(\.overlay-fullscreen\)>\.overlay-content\{pointer-events:none\}/);
  assert.match(renderSource, /\.overlay:not\(\.overlay-fullscreen\)>\.overlay-content>\.overlay-layout\{[^}]*pointer-events:none/);
  assert.match(renderSource, /\.overlay > \[data-dialog-close\]\{position:absolute;/);
  assert.match(renderSource, /:where\(\.overlay:not\(\.overlay-fullscreen\)>\.overlay-content>\.overlay-layout>\.module:not\(\.overlay-backdrop\)\)\{pointer-events:auto\}/);
  assert.equal(renderSource.includes('.overlay:not(.overlay-fullscreen)>.overlay-content>.overlay-layout>.module:not(.overlay-backdrop){pointer-events:auto}'), false,
    '透明弹窗直接子模块必须用 :where(...) 零特异性，不得覆盖被动装饰层的 pointer-events:none');
});

test('#293 compositeOverlayReference: 非全屏按底图*0.4+参考alpha合成，全屏用 #0a0b10', { skip: skipWithoutPlaywright() }, () => {
  const PNG = loadPng();
  const base = solidPng(4, 4, [200, 100, 50, 255]);
  const overlay = solidPng(4, 4, [0, 0, 0, 0]);
  const scrimOut = PNG.sync.read(compositeOverlayReference({
    baseScreenshot: base, overlayPng: overlay, placement: { x: 0, y: 0 }, viewport: { width: 4, height: 4 }, fullscreen: false,
  }));
  assert.deepEqual([...scrimOut.data.slice(0, 4)], [80, 40, 20, 255]);
  const fullOut = PNG.sync.read(compositeOverlayReference({
    baseScreenshot: null, overlayPng: overlay, placement: { x: 0, y: 0 }, viewport: { width: 4, height: 4 }, fullscreen: true,
  }));
  assert.deepEqual([...fullOut.data.slice(0, 4)], [0x0a, 0x0b, 0x10, 255]);
});

// ── #294: 多语言弹窗可达性闭包与显式排除 ──────────────────────────────────

function multilangReachabilityFixture() {
  const modal = (id) => ({ role: 'modal', domId: 'modal-' + id, nodeId: id, end: 'pc' });
  const btn = (id, ancestors = []) => ({ role: 'btn', domId: id, nodeId: 'n-' + id, end: 'pc', ancestors, module: 'sec' });
  const meta = {
    baseLanguage: 'cn',
    ends: ['pc'],
    nodes: [
      { role: 'sec', domId: 'sec', nodeId: 'sec', end: 'pc' },
      btn('open-shared-jp', []),
      btn('open-jp-child', ['shared-jp']),
      btn('open-orphan-child', ['orphan-parent']),
      modal('shared-jp'),
      modal('jp-child'),
      modal('orphan-parent'),
      modal('orphan-child'),
    ],
  };
  const configFor = (language) => ({
    language,
    actions: {
      'open-shared-jp': { type: 'open-modal', langTargets: { jp: 'modal-shared-jp' } },
      'open-jp-child': { type: 'open-modal', targets: ['modal-jp-child'] },
      'open-orphan-child': { type: 'open-modal', targets: ['modal-orphan-child'] },
    },
  });
  return { meta, configFor };
}

test('#294 reachableModalIds: 仅目标语种可达的嵌套子弹窗与全站不可达父子链准确分流', () => {
  const { meta, configFor } = multilangReachabilityFixture();
  const jpReach = reachableModalIds(meta, configFor('jp'), null, 'pc');
  const enReach = reachableModalIds(meta, configFor('en'), null, 'pc');
  assert.equal(jpReach.has('modal-shared-jp'), true);
  assert.equal(jpReach.has('modal-jp-child'), true);
  assert.equal(jpReach.has('modal-orphan-parent'), false);
  assert.equal(jpReach.has('modal-orphan-child'), false);
  assert.equal(enReach.has('modal-shared-jp'), false);
  assert.equal(enReach.has('modal-jp-child'), false);
  assert.equal(enReach.has('modal-orphan-child'), false);

  const enPlan = collectModalAcceptancePlan(meta, configFor('en'));
  const childRow = enPlan.find((row) => row.modalId === 'modal-jp-child');
  assert.equal(childRow.unreachableParent, true);
});

test('#294 assertOverlayProofCoverage 兼容 overlayExclusions 并拒绝未覆盖/非法排除', () => {
  const obligations = [
    { overlayId: 'modal-jp-child', verifyOn: ['jp', 'en'], languages: ['jp', 'en'] },
  ];
  assert.doesNotThrow(() => assertOverlayProofCoverage({
    obligations,
    targets: ['jp', 'en'],
    overlayProofs: [{ overlayId: 'modal-jp-child', lang: 'jp', status: 'pass' }],
    overlayExclusions: [{ overlayId: 'modal-jp-child', lang: 'en', status: 'excluded', reason: 'unreachable-parent' }],
  }));
  assert.throws(() => assertOverlayProofCoverage({
    obligations,
    targets: ['jp', 'en'],
    overlayProofs: [{ overlayId: 'modal-jp-child', lang: 'jp', status: 'pass' }],
    overlayExclusions: [],
  }), /未覆盖/);
  assert.throws(() => assertOverlayProofCoverage({
    obligations,
    targets: ['jp', 'en'],
    overlayProofs: [{ overlayId: 'modal-jp-child', lang: 'jp', status: 'pass' }],
    overlayExclusions: [{ overlayId: 'modal-jp-child', lang: 'en', status: 'excluded', reason: 'dom-missing' }],
  }), /不合式/);
});

test('#293+#294 浏览器回归: 透明全画布框遮罩/点击关闭/Esc/嵌套/关闭按钮不缩放，E 分流与可达缺失入口必败', { skip: skipWithoutPlaywright() }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'onepage-293-294-'));
  const { browser } = await launchChromium();
  try {
    const html = `<!doctype html><html><head><meta charset="utf-8"><style>
      html,body{margin:0;width:100%;height:100%}
      .overlay{position:fixed;inset:0;margin:0;width:auto;min-height:0;display:grid;place-items:center;z-index:50;background:rgba(0,0,0,.6)}
      .overlay:not(.overlay-fullscreen)>.overlay-content{pointer-events:none;position:relative;display:grid;max-height:100dvh;overflow:auto;z-index:1}
      .overlay:not(.overlay-fullscreen)>.overlay-content>.overlay-layout{display:grid;position:relative;width:400px;height:300px;pointer-events:none}
      .overlay:not(.overlay-fullscreen)>.overlay-content>.overlay-layout>.module{grid-area:1/1}
      .overlay:not(.overlay-fullscreen)>.overlay-content>.overlay-layout>.module:not(.overlay-backdrop){pointer-events:auto}
      .overlay>[data-dialog-close]{position:absolute;z-index:4;top:16px;right:16px;transform:none;flex-shrink:0}
      [hidden]{display:none!important}
      .card{width:160px;height:120px;margin:auto;background:#334466}
    </style></head><body>
      <div data-device="pc">
        <button id="open-a">Open A</button>
        <div id="modal-a" class="overlay" data-overlay data-dismiss-backdrop hidden inert>
          <button id="close-a" data-dialog-close>X</button>
          <div class="overlay-content"><div class="overlay-layout">
            <div class="module card"><button id="open-b">Open B</button></div>
          </div></div>
        </div>
        <div id="modal-b" class="overlay" style="z-index:60" data-overlay data-dismiss-backdrop hidden inert>
          <div class="overlay-content"><div class="overlay-layout"><div class="module card">Child</div></div></div>
        </div>
      </div>
      <script>
        window.OnePageConfig = {
          language: 'en',
          actions: {
            'open-a': { type: 'open-modal', targets: ['modal-a'] },
            'open-b': { type: 'open-modal', targets: ['modal-b'] },
            'open-a-missing': { type: 'open-modal', targets: ['modal-a'] },
            'open-orphan-child': { type: 'open-modal', targets: ['modal-orphan-child'] }
          }
        };
        const show = (id) => { const el = document.getElementById(id); el.hidden = false; el.inert = false; document.documentElement.classList.add('is-locked'); };
        const hide = (id) => { const el = document.getElementById(id); el.hidden = true; el.inert = true; if (![...document.querySelectorAll('[data-overlay]')].some(x => !x.hidden)) document.documentElement.classList.remove('is-locked'); };
        document.getElementById('open-a').onclick = () => show('modal-a');
        document.getElementById('open-b').onclick = () => show('modal-b');
        document.getElementById('close-a').onclick = () => hide('modal-a');
        document.getElementById('modal-a').onclick = (e) => { if (e.target === e.currentTarget) hide('modal-a'); };
        document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { if (!document.getElementById('modal-b').hidden) hide('modal-b'); else hide('modal-a'); } });
        window.addEventListener('onepage-audit-open-overlay', (e) => show(e.detail));
      </script>
    </body></html>`;
    writeFileSync(join(dir, 'en.html'), html);

    const context = await browser.newContext({ viewport: { width: 400, height: 300 } });
    const page = await context.newPage();
    await page.setContent(html);
    await page.click('#open-a');
    assert.equal(await page.locator('#modal-a').isVisible(), true);
    const bg = await page.locator('#modal-a').evaluate((el) => getComputedStyle(el).backgroundColor);
    assert.equal(isBlackScrimColor(bg), true, 'expected 60% black scrim, got ' + bg);
    const closeInfo = await page.locator('#modal-a').evaluate((el) => {
      const close = el.querySelector('[data-dialog-close]');
      const layout = el.querySelector('.overlay-layout');
      return { inside: Boolean(layout?.contains(close)), transform: getComputedStyle(close).transform };
    });
    assert.equal(closeInfo.inside, false);
    assert.equal(closeInfo.transform, 'none');
    await page.mouse.click(10, 10);
    assert.equal(await page.locator('#modal-a').isVisible(), false);
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains('is-locked')), false);
    await page.click('#open-a');
    await page.setViewportSize({ width: 400, height: 260 });
    assert.equal(await page.locator('#modal-a').isVisible(), true);
    await page.click('#open-b');
    assert.equal(await page.locator('#modal-b').isVisible(), true);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#modal-b').isVisible(), false);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#modal-a').isVisible(), false);
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains('is-locked')), false);
    await context.close();

    const meta = {
      baseLanguage: 'cn',
      ends: ['pc'],
      nodes: [
        { role: 'sec', domId: 'sec', nodeId: 'sec', end: 'pc' },
        { role: 'btn', domId: 'open-a', nodeId: 'n-open-a', end: 'pc', ancestors: [], module: 'sec' },
        { role: 'btn', domId: 'open-a-missing', nodeId: 'n-open-a-missing', end: 'pc', ancestors: [], module: 'sec' },
        { role: 'btn', domId: 'open-orphan-child', nodeId: 'n-open-orphan', end: 'pc', ancestors: ['orphan-parent'], module: 'sec' },
        { role: 'modal', domId: 'modal-a', nodeId: 'modal-a', end: 'pc', fullscreen: false },
        { role: 'modal', domId: 'modal-orphan-parent', nodeId: 'orphan-parent', end: 'pc', fullscreen: false },
        { role: 'modal', domId: 'modal-orphan-child', nodeId: 'orphan-child', end: 'pc', fullscreen: false },
      ],
    };
    const orphanEntry = {
      overlayId: 'modal-orphan-child', end: 'pc', nodeId: 'orphan-child', languages: ['jp'],
      viewport: { width: 400, height: 300 }, figmaReferenceSha256: '0'.repeat(64), reference: solidPng(400, 300, [0, 0, 0, 0]),
    };
    const proofs = await measureOverlayProofs({
      browser, pageRoot: dir, lang: 'en', deferredEntries: [orphanEntry], meta, write: () => 'unused.png',
    });
    assert.equal(proofs.length, 1);
    assert.equal(proofs[0].status, 'excluded');
    assert.equal(proofs[0].detail.exclusionReason, 'unreachable-parent');
  } finally {
    await browser.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('#293 生产 buildPage 端到端 Chromium: 透明全画布普通弹窗 60% 遮罩像素+点透关闭，真全屏不透明实底 #0a0b10+锚点关闭', { skip: skipWithoutPlaywright() }, async (t) => {
  const pcStage = { x: 0, y: 0, w: 1920, h: 1080 };
  const baseRgb = { r: 220, g: 120, b: 80 };
  const baseFill = { type: 'SOLID', color: { r: baseRgb.r / 255, g: baseRgb.g / 255, b: baseRgb.b / 255, a: 1 }, opacity: 1, visible: true };
  const cardFill = { type: 'SOLID', color: { r: 0.2, g: 0.3, b: 0.5, a: 1 }, opacity: 1, visible: true };
  const fullFill = { type: 'SOLID', color: { r: 0x0a / 255, g: 0x0b / 255, b: 0x10 / 255, a: 1 }, opacity: 1, visible: true };
  const closeFill = { type: 'SOLID', color: { r: 0.9, g: 0.9, b: 0.9, a: 1 }, opacity: 1, visible: true };

  const makeBox = (x, y, w, h) => ({ x, y, w, h });
  const det = { status: 'determined', visible: true, designVisible: true };
  const inventory = {
    nodes: [
      { ...det, id: 'sec-1', scope: 'page', role: 'sec', name: 'sec/1', type: 'FRAME', parentId: null, ancestorIds: [],
        box: pcStage, pageBox: pcStage, parentBox: pcStage, style: { fills: [baseFill] } },
      { ...det, id: 'open-normal', scope: 'page', role: 'btn', name: 'btn/normal', label: 'Open Normal', type: 'FRAME',
        parentId: 'sec-1', ancestorIds: ['sec-1'],
        box: makeBox(80, 80, 200, 60), pageBox: makeBox(80, 80, 200, 60), parentBox: makeBox(80, 80, 200, 60),
        action: { type: 'open-modal', targets: [{ id: 'modal-normal', scope: 'modal:normal' }] },
        style: { fills: [cardFill] } },
      { ...det, id: 'open-full', scope: 'page', role: 'btn', name: 'btn/full', label: 'Open Full', type: 'FRAME',
        parentId: 'sec-1', ancestorIds: ['sec-1'],
        box: makeBox(320, 80, 200, 60), pageBox: makeBox(320, 80, 200, 60), parentBox: makeBox(320, 80, 200, 60),
        action: { type: 'open-modal', targets: [{ id: 'modal-full', scope: 'modal:full' }] },
        style: { fills: [cardFill] } },
    ],
    relations: [],
    attachments: {
      modals: [
        {
          id: 'normal',
          nodes: [
            { ...det, id: 'modal-normal', scope: 'modal:normal', role: 'modal', name: 'modal/normal', type: 'FRAME',
              parentId: null, ancestorIds: [], box: pcStage, pageBox: pcStage, parentBox: pcStage },
            { ...det, id: 'normal-card', scope: 'modal:normal', role: 'panel', name: 'card', type: 'FRAME',
              parentId: 'modal-normal', ancestorIds: ['modal-normal'],
              box: makeBox(660, 340, 600, 400), pageBox: makeBox(660, 340, 600, 400), parentBox: makeBox(660, 340, 600, 400),
              style: { fills: [cardFill] } },
            { ...det, id: 'normal-close', scope: 'modal:normal', role: 'btn', name: 'btn/close', label: 'Close', type: 'FRAME',
              parentId: 'modal-normal', ancestorIds: ['modal-normal'],
              box: makeBox(1820, 40, 60, 60), pageBox: makeBox(1820, 40, 60, 60), parentBox: makeBox(1820, 40, 60, 60),
              action: { type: 'close-modal', targets: [{ id: 'modal-normal', scope: 'modal:normal' }] }, style: { fills: [closeFill] } },
          ],
        },
        {
          id: 'full',
          nodes: [
            { ...det, id: 'modal-full', scope: 'modal:full', role: 'modal', name: 'modal/full', type: 'FRAME',
              parentId: null, ancestorIds: [], box: pcStage, pageBox: pcStage, parentBox: pcStage,
              style: { fills: [fullFill] } },
            { ...det, id: 'full-card', scope: 'modal:full', role: 'panel', name: 'card', type: 'FRAME',
              parentId: 'modal-full', ancestorIds: ['modal-full'],
              box: makeBox(660, 340, 600, 400), pageBox: makeBox(660, 340, 600, 400), parentBox: makeBox(660, 340, 600, 400),
              style: { fills: [cardFill] } },
            { ...det, id: 'full-close', scope: 'modal:full', role: 'btn', name: 'btn/close', label: 'Close', type: 'FRAME',
              parentId: 'modal-full', ancestorIds: ['modal-full'],
              box: makeBox(1820, 40, 60, 60), pageBox: makeBox(1820, 40, 60, 60), parentBox: makeBox(1820, 40, 60, 60),
              action: { type: 'close-modal', targets: [{ id: 'modal-full', scope: 'modal:full' }] }, style: { fills: [closeFill] } },
          ],
        },
      ],
    },
  };

  const built = buildPage({
    baseLanguage: 'cn',
    ends: ['pc'],
    inventories: { pc: inventory },
    manifest: { assets: [], fonts: [] },
    pairing: {},
  });

  const dir = mkdtempSync(join(tmpdir(), 'onepage-293-buildpage-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [relPath, content] of Object.entries(built.files)) {
    const full = join(dir, relPath);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }

  const normalTrace = built.trace.nodes.find((n) => n.nodeId === 'modal-normal');
  const fullTrace = built.trace.nodes.find((n) => n.nodeId === 'modal-full');
  const openNormalTrace = built.trace.nodes.find((n) => n.nodeId === 'open-normal');
  const openFullTrace = built.trace.nodes.find((n) => n.nodeId === 'open-full');
  assert.ok(normalTrace && fullTrace && openNormalTrace && openFullTrace);
  assert.equal(Boolean(normalTrace.fullscreen), false, '透明全画布普通弹窗 trace.fullscreen 必须为 falsy');
  assert.equal(fullTrace.fullscreen, true, '不透明满铺全屏弹窗 trace.fullscreen 必须为 true');

  const server = createSafeStaticServer(dir);
  const origin = await server.listen();
  t.after(() => server.close());

  const { browser } = await launchChromium();
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
  const page = await context.newPage();
  const PNG = loadPng();
  const pixelAt = (pngBytes, x, y) => {
    const img = PNG.sync.read(pngBytes);
    const idx = (y * img.width + x) * 4;
    return [img.data[idx], img.data[idx + 1], img.data[idx + 2], img.data[idx + 3]];
  };

  await page.goto(origin + '/cn.html', { waitUntil: 'load' });
  // 将底层页面 body 设为高对比亮底色（不改任何 .overlay 样式），用于实测 60% 黑遮罩是否透出底图 vs 真全屏实底覆盖
  await page.evaluate(({ r, g, b }) => { document.body.style.background = `rgb(${r},${g},${b})`; }, baseRgb);
  const basePx = pixelAt(await page.screenshot({ animations: 'allow', scale: 'css' }), 20, 20);
  assert.ok(Math.abs(basePx[0] - baseRgb.r) <= 2 && Math.abs(basePx[1] - baseRgb.g) <= 2 && Math.abs(basePx[2] - baseRgb.b) <= 2,
    '底层基准像素与预期不符: ' + JSON.stringify(basePx));

  // 1) 透明全画布普通弹窗：无 overlay-fullscreen 类，背景 rgba(0,0,0,.6)，外围像素=底图*0.4，点外围遮罩关闭
  await page.click('#' + openNormalTrace.domId);
  const normalEl = page.locator('#' + normalTrace.domId);
  await normalEl.waitFor({ state: 'visible', timeout: 3000 });
  const normalState = await normalEl.evaluate((el) => {
    const close = el.querySelector('[data-dialog-close]');
    const layout = el.querySelector('.overlay-layout');
    return {
      hasFullscreen: el.classList.contains('overlay-fullscreen'),
      bg: getComputedStyle(el).backgroundColor,
      closeOutside: Boolean(close && !layout?.contains(close)),
      closeTransform: close ? getComputedStyle(close).transform : null,
    };
  });
  assert.equal(normalState.hasFullscreen, false, '透明全画布普通弹窗不得带 overlay-fullscreen 类');
  assert.equal(isBlackScrimColor(normalState.bg), true, '透明全画布普通弹窗 computed backgroundColor 必须是 60% 黑色: ' + normalState.bg);
  assert.equal(normalState.closeOutside, true, '全画布外框普通弹窗角标关闭按钮必须留在 .overlay-layout 外');
  assert.equal(normalState.closeTransform, 'none', '关闭按钮不得随内容缩放');

  const normalPx = pixelAt(await page.screenshot({ animations: 'allow', scale: 'css' }), 20, 20);
  const expectedDim = [Math.round(basePx[0] * 0.4), Math.round(basePx[1] * 0.4), Math.round(basePx[2] * 0.4)];
  assert.ok(
    Math.abs(normalPx[0] - expectedDim[0]) <= 3 && Math.abs(normalPx[1] - expectedDim[1]) <= 3 && Math.abs(normalPx[2] - expectedDim[2]) <= 3,
    `普通弹窗外围遮罩像素应为底图*0.4 (${expectedDim.join(',')})，实测 (${normalPx.slice(0, 3).join(',')})`,
  );

  await page.mouse.click(20, 20);
  await normalEl.waitFor({ state: 'hidden', timeout: 3000 });
  assert.equal(await page.evaluate(() => document.documentElement.classList.contains('is-locked')), false, '点击遮罩关闭后不得残留 is-locked');

  // 2) 不透明填充真全屏弹窗：带 overlay-fullscreen 类，背景 #0a0b10，外围像素=实底 [10,11,16]，锚点关闭按钮可关闭
  await page.click('#' + openFullTrace.domId);
  const fullEl = page.locator('#' + fullTrace.domId);
  await fullEl.waitFor({ state: 'visible', timeout: 3000 });
  const fullState = await fullEl.evaluate((el) => {
    const close = el.querySelector('[data-dialog-close]');
    const layout = el.querySelector('.overlay-layout');
    return {
      hasFullscreen: el.classList.contains('overlay-fullscreen'),
      bg: getComputedStyle(el).backgroundColor,
      closeOutside: Boolean(close && !layout?.contains(close)),
      closeTransform: close ? getComputedStyle(close).transform : null,
      closeId: close?.id ?? null,
    };
  });
  assert.equal(fullState.hasFullscreen, true, '不透明填充真全屏弹窗必须带 overlay-fullscreen 类');
  assert.equal(fullState.bg, 'rgb(10, 11, 16)', '真全屏弹窗 computed backgroundColor 必须是 #0a0b10');
  assert.equal(fullState.closeOutside, true, '真全屏弹窗关闭按钮必须锚定在 .overlay-layout 外');
  assert.equal(fullState.closeTransform, 'none', '真全屏弹窗关闭按钮不得随内容缩放');
  assert.ok(fullState.closeId, '真全屏弹窗必须渲染可点击关闭按钮');

  const fullPx = pixelAt(await page.screenshot({ animations: 'allow', scale: 'css' }), 20, 20);
  assert.ok(
    Math.abs(fullPx[0] - 0x0a) <= 2 && Math.abs(fullPx[1] - 0x0b) <= 2 && Math.abs(fullPx[2] - 0x10) <= 2,
    `真全屏弹窗外围像素应为实底 (10,11,16)，实测 (${fullPx.slice(0, 3).join(',')})`,
  );

  await page.click('#' + fullState.closeId);
  await fullEl.waitFor({ state: 'hidden', timeout: 3000 });
  assert.equal(await page.evaluate(() => document.documentElement.classList.contains('is-locked')), false, '点击全屏锚点关闭按钮后不得残留 is-locked');
});

// ── #294 一审补强：兄弟替换 vs 真 DOM 嵌套 + 可达失败全分支真断言 ────────────

function nestedEHtml({ lang, domNested, parentFill = '#334466', extraBody = '', extraScript = '', actions }) {
  const childHtml = `<div id="modal-child" class="overlay" style="z-index:60" data-overlay data-dismiss-backdrop hidden inert role="dialog" aria-modal="true" tabindex="-1">
    <div class="overlay-content" data-overlay-content><div class="overlay-layout" style="--overlay-width:400px;--overlay-height:300px">
      <div class="module" style="position:absolute;inset:0;pointer-events:none"></div>
    </div></div>
  </div>`;
  const parentHtml = `<div id="modal-parent" class="overlay" style="z-index:50" data-overlay data-dismiss-backdrop hidden inert role="dialog" aria-modal="true" tabindex="-1">
    <div class="overlay-content" data-overlay-content><div class="overlay-layout" style="--overlay-width:400px;--overlay-height:300px">
      <div class="module" style="position:absolute;left:100px;top:70px;width:200px;height:160px;background:${parentFill};pointer-events:auto">
        <button id="open-child" type="button" style="width:120px;height:40px">Open Child</button>
      </div>
    </div></div>
    ${domNested ? childHtml : ''}
  </div>`;
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    html,body{margin:0;width:100%;height:100%;background:#ffffff}
    [hidden]{display:none!important}
    .overlay{position:fixed;inset:0;margin:0;width:auto;min-height:0;display:grid;place-items:center;background:rgba(0,0,0,.6)}
    .overlay:not(.overlay-fullscreen)>.overlay-content{position:relative;display:grid;max-height:100dvh;overflow:auto;pointer-events:none}
    .overlay:not(.overlay-fullscreen)>.overlay-content>.overlay-layout{display:grid;position:relative;width:var(--overlay-width,400px);height:var(--overlay-height,300px);pointer-events:none}
    .overlay:not(.overlay-fullscreen)>.overlay-content>.overlay-layout>.module{grid-area:1/1}
    button{cursor:pointer}
  </style></head><body>
    <main data-device="pc">
      <button id="open-parent" type="button" style="position:absolute;left:10px;top:10px;width:100px;height:36px">Open Parent</button>
      ${extraBody}
      ${parentHtml}
      ${domNested ? '' : childHtml}
    </main>
    <script>
      window.OnePageConfig = { language: ${JSON.stringify(lang)}, actions: ${JSON.stringify(actions)} };
      const stack = [];
      const syncLock = () => document.documentElement.classList.toggle('is-locked', stack.length > 0);
      const hideEl = (el) => { el.hidden = true; el.inert = true; };
      const openOverlay = (id) => {
        const el = document.getElementById(id);
        if (!el) return;
        const top = stack.at(-1);
        if (top === el) return;
        const nested = Boolean(top && top.contains(el));
        if (!nested && top) {
          while (stack.length) hideEl(stack.pop());
        }
        el.hidden = false; el.inert = false;
        stack.push(el);
        syncLock();
      };
      const closeTop = () => {
        const top = stack.pop();
        if (top) hideEl(top);
        syncLock();
      };
      document.getElementById('open-parent')?.addEventListener('click', () => openOverlay('modal-parent'));
      document.getElementById('open-child')?.addEventListener('click', () => openOverlay('modal-child'));
      for (const id of ['modal-parent', 'modal-child']) {
        const el = document.getElementById(id);
        el?.addEventListener('click', (e) => { if (e.target === el) closeTop(); });
      }
      document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeTop(); });
      window.addEventListener('onepage-audit-open-overlay', (e) => openOverlay(e.detail));
      ${extraScript}
    </script>
  </body></html>`;
}

function nestedMetaFixture() {
  return {
    baseLanguage: 'cn',
    ends: ['pc'],
    nodes: [
      { role: 'sec', domId: 'sec-1', nodeId: 'sec-1', end: 'pc' },
      { role: 'btn', domId: 'open-parent', nodeId: 'n-open-parent', end: 'pc', ancestors: [], module: 'sec-1' },
      { role: 'btn', domId: 'open-child', nodeId: 'n-open-child', end: 'pc', ancestors: ['mp'], module: 'sec-1' },
      { role: 'modal', domId: 'modal-parent', nodeId: 'mp', end: 'pc', fullscreen: false },
      { role: 'modal', domId: 'modal-child', nodeId: 'mc', end: 'pc', fullscreen: false },
    ],
  };
}

test('#294 judgeModalAcceptance 区分真实 DOM 堆叠与兄弟替换，不普遍放宽 nested', () => {
  const base = {
    plan: { modalId: 'modal-child', nestedParentDomId: 'modal-parent' },
    hit: true, openedModalId: 'modal-child', fullscreen: false, expectedFullscreen: false,
    backdrop: 'rgba(0, 0, 0, 0.6)', scrimAlpha: 0.6, layered: true,
    closeOwnSize: { layoutScale: 1, closeScale: 1, closeInsideLayout: false },
    close: { hasControl: false, closed: true },
    escape: { closed: true, residual: { hidden: true, visible: false, locked: false } },
    backdropDismiss: { applicable: true, closed: true, residual: { hidden: true, visible: false, locked: false } },
  };
  assert.deepEqual(judgeModalAcceptance({
    ...base, nested: { domNested: false, parentChainOk: true, parentOpen: false, childOpen: true, childAbove: true },
  }), []);
  assert.ok(judgeModalAcceptance({
    ...base, nested: { domNested: false, parentChainOk: false, parentOpen: false, childOpen: true, childAbove: true },
  }).includes('parent-chain'));
  assert.ok(judgeModalAcceptance({
    ...base, nested: { domNested: true, parentChainOk: true, parentOpen: false, childOpen: true, childAbove: true },
  }).includes('nested'));
  assert.ok(judgeModalAcceptance({
    ...base, nested: { domNested: true, parentChainOk: true, parentOpen: true, childOpen: true, childAbove: false },
  }).includes('nested'));
  assert.deepEqual(judgeModalAcceptance({
    ...base, nested: { domNested: true, parentChainOk: true, parentOpen: true, childOpen: true, childAbove: true },
  }), []);
});

test('#294 measureOverlayProofs Chromium: jp 兄弟替换与真 DOM 嵌套均 pass，en 显式 excluded，可达缺失/不可点/错目标/父链断裂均 fail', { skip: skipWithoutPlaywright() }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'onepage-294-nested-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { browser } = await launchChromium();
  t.after(() => browser.close());
  const transparentRef = solidPng(400, 300, [0, 0, 0, 0]);
  const childEntry = {
    overlayId: 'modal-child', end: 'pc', nodeId: 'mc', languages: ['jp'],
    viewport: { width: 400, height: 300 }, figmaReferenceSha256: '1'.repeat(64), reference: transparentRef,
  };
  const baseActions = {
    'open-parent': { type: 'open-modal', langTargets: { jp: 'modal-parent' } },
    'open-child': { type: 'open-modal', targets: ['modal-child'] },
  };
  const meta = nestedMetaFixture();

  // 1) jp 兄弟 DOM 替换：像素 + 真入口 pass
  writeFileSync(join(dir, 'jp-sib.html'), nestedEHtml({ lang: 'jp', domNested: false, actions: baseActions }));
  const sibPass = await measureOverlayProofs({
    browser, pageRoot: dir, lang: 'jp-sib', deferredEntries: [childEntry], meta, write: () => 'unused.png',
  });
  assert.equal(sibPass[0].status, 'pass', 'jp 兄弟替换嵌套弹窗应通过: ' + JSON.stringify(sibPass[0].detail.reason));

  // 2) jp 真 DOM 嵌套：先强开父层再截底图，像素 + 真入口 pass
  writeFileSync(join(dir, 'jp-nest.html'), nestedEHtml({ lang: 'jp', domNested: true, actions: baseActions }));
  const nestPass = await measureOverlayProofs({
    browser, pageRoot: dir, lang: 'jp-nest', deferredEntries: [childEntry], meta, write: () => 'unused.png',
  });
  assert.equal(nestPass[0].status, 'pass', 'jp 真 DOM 嵌套弹窗应通过: ' + JSON.stringify(nestPass[0].detail.reason));

  // 3) en 非目标语种：显式 excluded（unreachable-parent）
  writeFileSync(join(dir, 'en.html'), nestedEHtml({ lang: 'en', domNested: false, actions: baseActions }));
  const enExcluded = await measureOverlayProofs({
    browser, pageRoot: dir, lang: 'en', deferredEntries: [childEntry], meta, write: () => 'unused.png',
  });
  assert.equal(enExcluded[0].status, 'excluded');
  assert.equal(enExcluded[0].detail.exclusionReason, 'unreachable-parent');

  // 4) 父链断裂（父按钮未打开父弹窗）-> fail parent-chain
  writeFileSync(join(dir, 'jp-broken-parent.html'), nestedEHtml({
    lang: 'jp', domNested: false, actions: baseActions,
    extraScript: `document.getElementById('open-parent').replaceWith(document.getElementById('open-parent').cloneNode(true));`,
  }));
  const brokenParent = await measureOverlayProofs({
    browser, pageRoot: dir, lang: 'jp-broken-parent', deferredEntries: [childEntry], meta, write: () => 'unused.png',
  });
  assert.equal(brokenParent[0].status, 'fail');
  assert.match(brokenParent[0].detail.reason, /parent-chain/);

  // 5) 可达多入口其中一路缺 DOM（open-a-missing），即使另一路 open-a 成功仍必须 fail missing-opener
  const multiMeta = {
    baseLanguage: 'cn', ends: ['pc'],
    nodes: [
      { role: 'sec', domId: 'sec-1', nodeId: 'sec-1', end: 'pc' },
      { role: 'btn', domId: 'open-a', nodeId: 'n-open-a', end: 'pc', ancestors: [], module: 'sec-1' },
      { role: 'btn', domId: 'open-a-missing', nodeId: 'n-open-a-missing', end: 'pc', ancestors: [], module: 'sec-1' },
      { role: 'modal', domId: 'modal-a', nodeId: 'ma', end: 'pc', fullscreen: false },
    ],
  };
  const modalAEntry = {
    overlayId: 'modal-a', end: 'pc', nodeId: 'ma', languages: ['jp'],
    viewport: { width: 400, height: 300 }, figmaReferenceSha256: '2'.repeat(64), reference: transparentRef,
  };
  const makeSimplePage = ({ extraBody = '', openTarget = 'modal-a', actions }) => `<!doctype html><html><head><meta charset="utf-8"><style>
    html,body{margin:0;width:100%;height:100%;background:#ffffff}[hidden]{display:none!important}
    .overlay{position:fixed;inset:0;display:grid;place-items:center;background:rgba(0,0,0,.6)}
    .overlay>.overlay-content{pointer-events:none}.overlay>.overlay-content>.overlay-layout{width:400px;height:300px;pointer-events:none}
  </style></head><body><main data-device="pc">
    <button id="open-a" type="button" style="position:absolute;left:10px;top:10px;width:100px;height:36px">Open A</button>
    ${extraBody}
    <div id="modal-a" class="overlay" data-overlay data-dismiss-backdrop hidden inert role="dialog" aria-modal="true" tabindex="-1">
      <div class="overlay-content"><div class="overlay-layout"></div></div>
    </div>
    <div id="modal-wrong" class="overlay" data-overlay data-dismiss-backdrop hidden inert role="dialog" aria-modal="true" tabindex="-1">
      <div class="overlay-content"><div class="overlay-layout"></div></div>
    </div>
  </main><script>
    window.OnePageConfig = { language: 'jp', actions: ${JSON.stringify(actions)} };
    const show = (id) => { const el = document.getElementById(id); el.hidden = false; el.inert = false; };
    const hideAll = () => { for (const el of document.querySelectorAll('[data-overlay]')) { el.hidden = true; el.inert = true; } };
    document.getElementById('open-a').addEventListener('click', () => show(${JSON.stringify(openTarget)}));
    for (const el of document.querySelectorAll('[data-overlay]')) el.addEventListener('click', (e) => { if (e.target === el) hideAll(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideAll(); });
    window.addEventListener('onepage-audit-open-overlay', (e) => show(e.detail));
  </script></body></html>`;

  writeFileSync(join(dir, 'jp-missing-opener.html'), makeSimplePage({
    actions: {
      'open-a': { type: 'open-modal', targets: ['modal-a'] },
      'open-a-missing': { type: 'open-modal', targets: ['modal-a'] },
    },
  }));
  const missingOpener = await measureOverlayProofs({
    browser, pageRoot: dir, lang: 'jp-missing-opener', deferredEntries: [modalAEntry], meta: multiMeta, write: () => 'unused.png',
  });
  assert.equal(missingOpener[0].status, 'fail');
  assert.match(missingOpener[0].detail.reason, /missing-opener/);

  // 6) 可达按钮不可点（被遮挡）-> fail opener-not-hit
  const singleMeta = {
    ...multiMeta,
    nodes: multiMeta.nodes.filter((n) => n.domId !== 'open-a-missing'),
  };
  writeFileSync(join(dir, 'jp-blocked.html'), makeSimplePage({
    extraBody: '<div style="position:absolute;left:0;top:0;width:140px;height:60px;z-index:5;background:rgba(0,0,0,0)"></div>',
    actions: { 'open-a': { type: 'open-modal', targets: ['modal-a'] } },
  }));
  const blocked = await measureOverlayProofs({
    browser, pageRoot: dir, lang: 'jp-blocked', deferredEntries: [modalAEntry], meta: singleMeta, write: () => 'unused.png',
  });
  assert.equal(blocked[0].status, 'fail');
  assert.match(blocked[0].detail.reason, /opener-not-hit/);

  // 7) 可达按钮打开错目标 -> fail wrong-modal
  writeFileSync(join(dir, 'jp-wrong.html'), makeSimplePage({
    openTarget: 'modal-wrong',
    actions: { 'open-a': { type: 'open-modal', targets: ['modal-a'] } },
  }));
  const wrong = await measureOverlayProofs({
    browser, pageRoot: dir, lang: 'jp-wrong', deferredEntries: [modalAEntry], meta: singleMeta, write: () => 'unused.png',
  });
  assert.equal(wrong[0].status, 'fail');
  assert.match(wrong[0].detail.reason, /wrong-modal/);
});

// ── #298: 透明全画布弹窗内高位被动装饰层不得拦截交互 ─────────────────────

test('#298 生产 buildPage 真 Chromium: 透明全画布弹窗高位被动 img/grp 点透，关闭/外链/交互审计全部通过', { skip: skipWithoutPlaywright() }, async (t) => {
  const pcStage = { x: 0, y: 0, w: 1920, h: 1080 };
  const baseRgb = { r: 200, g: 120, b: 80 };
  const baseFill = { type: 'SOLID', color: { r: baseRgb.r / 255, g: baseRgb.g / 255, b: baseRgb.b / 255, a: 1 }, opacity: 1, visible: true };
  const cardFill = { type: 'SOLID', color: { r: 0.2, g: 0.3, b: 0.5, a: 1 }, opacity: 1, visible: true };
  const fullFill = { type: 'SOLID', color: { r: 0x0a / 255, g: 0x0b / 255, b: 0x10 / 255, a: 1 }, opacity: 1, visible: true };
  const closeFill = { type: 'SOLID', color: { r: 0.9, g: 0.9, b: 0.9, a: 1 }, opacity: 1, visible: true };
  const partnerUrl = 'https://partner.example/landing';
  const font = { sha256: 'c'.repeat(64), faces: ['Fixture/400'], path: 'css/font/' + 'c'.repeat(64) + '.woff2' };
  const makeBox = (x, y, w, h) => ({ x, y, w, h });
  const det = { status: 'determined', visible: true, designVisible: true };
  const textStyle = { fontFamily: 'Fixture', fontWeight: 400, fontSize: 36, lineHeight: 44, color: { r: 1, g: 1, b: 1, a: 1 } };

  const inventory = {
    nodes: [
      { ...det, id: 'sec-1', scope: 'page', role: 'sec', name: 'sec/1', label: '1', type: 'FRAME', parentId: null, ancestorIds: [],
        box: pcStage, pageBox: pcStage, parentBox: pcStage, style: { fills: [baseFill] } },
      { ...det, id: 'open-normal', scope: 'page', role: 'btn', name: 'btn/open-normal', label: 'Open normal', type: 'FRAME',
        parentId: 'sec-1', ancestorIds: ['sec-1'],
        box: makeBox(80, 80, 200, 60), pageBox: makeBox(80, 80, 200, 60), parentBox: makeBox(80, 80, 200, 60),
        action: { type: 'open-modal', targets: [{ id: 'modal-normal', scope: 'modal:normal' }] }, style: { fills: [cardFill] } },
      { ...det, id: 'open-full', scope: 'page', role: 'btn', name: 'btn/open-full', label: 'Open full', type: 'FRAME',
        parentId: 'sec-1', ancestorIds: ['sec-1'],
        box: makeBox(320, 80, 200, 60), pageBox: makeBox(320, 80, 200, 60), parentBox: makeBox(320, 80, 200, 60),
        action: { type: 'open-modal', targets: [{ id: 'modal-full', scope: 'modal:full' }] }, style: { fills: [cardFill] } },
    ],
    relations: [],
    fonts: { resources: {} },
    attachments: {
      modals: [
        {
          id: 'normal',
          nodes: [
            { ...det, id: 'modal-normal', scope: 'modal:normal', role: 'modal', name: 'modal/normal', type: 'FRAME',
              parentId: null, ancestorIds: [], box: pcStage, pageBox: pcStage, parentBox: pcStage },
            { ...det, id: 'normal-card', scope: 'modal:normal', role: 'grp', name: 'grp/card', type: 'FRAME',
              parentId: 'modal-normal', ancestorIds: ['modal-normal'],
              box: makeBox(660, 340, 600, 400), pageBox: makeBox(660, 340, 600, 400), parentBox: makeBox(660, 340, 600, 400),
              style: { fills: [cardFill] } },
            { ...det, id: 'normal-close', scope: 'modal:normal', role: 'btn', name: 'btn/close', label: 'Close', type: 'FRAME',
              parentId: 'modal-normal', ancestorIds: ['modal-normal'],
              box: makeBox(1200, 340, 60, 60), pageBox: makeBox(1200, 340, 60, 60), parentBox: makeBox(1200, 340, 60, 60),
              action: { type: 'close-modal', targets: [{ id: 'modal-normal', scope: 'modal:normal' }] }, style: { fills: [closeFill] } },
            { ...det, id: 'normal-deco-img', scope: 'modal:normal', role: 'img', name: 'img/decor', type: 'RECTANGLE',
              parentId: 'modal-normal', ancestorIds: ['modal-normal'],
              box: makeBox(5, 5, 1910, 1067), pageBox: makeBox(5, 5, 1910, 1067), parentBox: makeBox(5, 5, 1910, 1067) },
            { ...det, id: 'normal-deco-grp', scope: 'modal:normal', role: 'grp', name: 'grp/decor', type: 'FRAME',
              parentId: 'modal-normal', ancestorIds: ['modal-normal'],
              box: makeBox(0, 0, 1920, 1080), pageBox: makeBox(0, 0, 1920, 1080), parentBox: makeBox(0, 0, 1920, 1080) },
            { ...det, id: 'normal-card-title', scope: 'modal:normal', role: 'copy', name: 'copy/title', type: 'TEXT',
              parentId: 'normal-card', ancestorIds: ['modal-normal', 'normal-card'],
              box: makeBox(40, 50, 320, 44), parentBox: makeBox(40, 50, 320, 44), pageBox: makeBox(700, 390, 320, 44),
              text: { characters: 'Panel caption', ...textStyle } },
            { ...det, id: 'normal-link', scope: 'modal:normal', role: 'btn', name: 'btn/partner', label: 'Open partner', type: 'FRAME',
              parentId: 'normal-card', ancestorIds: ['modal-normal', 'normal-card'],
              box: makeBox(60, 180, 320, 70), parentBox: makeBox(60, 180, 320, 70), pageBox: makeBox(720, 520, 320, 70),
              action: { type: 'open-link', key: 'partner', url: partnerUrl }, style: { fills: [closeFill] } },
            { ...det, id: 'normal-link-label', scope: 'modal:normal', role: 'copy', name: 'copy/label', type: 'TEXT',
              parentId: 'normal-link', ancestorIds: ['modal-normal', 'normal-card', 'normal-link'],
              box: makeBox(0, 0, 320, 70), parentBox: makeBox(0, 0, 320, 70), pageBox: makeBox(720, 520, 320, 70),
              text: { characters: 'Open partner', ...textStyle } },
          ],
        },
        {
          id: 'full',
          nodes: [
            { ...det, id: 'modal-full', scope: 'modal:full', role: 'modal', name: 'modal/full', type: 'FRAME',
              parentId: null, ancestorIds: [], box: pcStage, pageBox: pcStage, parentBox: pcStage,
              style: { fills: [fullFill] } },
            { ...det, id: 'full-card', scope: 'modal:full', role: 'panel', name: 'panel/card', type: 'FRAME',
              parentId: 'modal-full', ancestorIds: ['modal-full'],
              box: makeBox(660, 340, 600, 400), pageBox: makeBox(660, 340, 600, 400), parentBox: makeBox(660, 340, 600, 400),
              style: { fills: [cardFill] } },
            { ...det, id: 'full-close', scope: 'modal:full', role: 'btn', name: 'btn/close', label: 'Close', type: 'FRAME',
              parentId: 'modal-full', ancestorIds: ['modal-full'],
              box: makeBox(1820, 40, 60, 60), pageBox: makeBox(1820, 40, 60, 60), parentBox: makeBox(1820, 40, 60, 60),
              action: { type: 'close-modal', targets: [{ id: 'modal-full', scope: 'modal:full' }] }, style: { fills: [closeFill] } },
          ],
        },
      ],
    },
  };

  const obligations = {
    schema: 'onepage-obligations/v1',
    source: { frozenPackSha256: null },
    obligations: [{
      end: 'pc', kind: 'external-link', status: 'determined',
      subject: { id: 'normal-link', scope: 'modal:normal' },
      contract: { key: 'partner', url: partnerUrl, language: null, identity: 'partner' },
      evidence: {},
    }],
  };
  const built = buildPage({
    baseLanguage: 'cn', ends: ['pc'], inventories: { pc: inventory },
    manifest: { assets: [], fonts: [font] }, pairing: {}, obligations,
  });
  const dir = mkdtempSync(join(tmpdir(), 'onepage-298-overlay-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [relPath, content] of Object.entries(built.files)) {
    const full = join(dir, relPath);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  const css = built.files['css/styles.css'];
  const ruleFor = (domId) => css.split('.' + domId + '{')[1]?.split('}')[0] ?? '';
  const domId = (nodeId) => built.trace.nodes.find((node) => node.nodeId === nodeId)?.domId;
  const secDom = domId('sec-1');
  const openNormalDom = domId('open-normal');
  const openFullDom = domId('open-full');
  const modalNormalDom = domId('modal-normal');
  const modalFullDom = domId('modal-full');
  const cardDom = domId('normal-card');
  const linkDom = domId('normal-link');
  const closeDom = domId('normal-close');
  const decoImgDom = domId('normal-deco-img');
  const decoGrpDom = domId('normal-deco-grp');
  const fullCloseDom = domId('full-close');
  for (const value of [secDom, openNormalDom, openFullDom, modalNormalDom, modalFullDom, cardDom, linkDom, closeDom, decoImgDom, decoGrpDom, fullCloseDom]) {
    assert.ok(value, '每个节点都必须产出 trace.domId');
  }
  assert.match(ruleFor(decoImgDom), /pointer-events:none/, '装饰 img 必须生成 pointer-events:none');
  assert.match(ruleFor(decoGrpDom), /pointer-events:none/, '被动 grp 必须生成 pointer-events:none');
  assert.doesNotMatch(ruleFor(cardDom), /pointer-events:none/, '含交互子树的卡片不得 pointer-events:none');
  assert.doesNotMatch(ruleFor(closeDom), /pointer-events:none/, '关闭按钮不得 pointer-events:none');
  assert.doesNotMatch(ruleFor(linkDom), /pointer-events:none/, '外链按钮不得 pointer-events:none');
  assert.equal(built.trace.nodes.find((node) => node.nodeId === 'modal-normal').fullscreen, undefined, '透明全画布普通弹窗不得有 fullscreen trace');
  assert.equal(built.trace.nodes.find((node) => node.nodeId === 'modal-full').fullscreen, true, '真全屏实底弹窗必须标 fullscreen');
  const config = JSON.parse(JSON.parse(built.files['js/config.js'].match(/JSON\.parse\((.*)\)/)[1]));
  assert.equal(config.links.partner, partnerUrl);

  const server = createSafeStaticServer(dir);
  const origin = await server.listen();
  t.after(() => server.close());
  const { browser } = await launchChromium();
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
  await context.addInitScript(() => {
    window.c3Opened = [];
    window.open = (url, target, features) => { window.c3Opened.push({ url, target, features }); return null; };
  });
  const page = await context.newPage();
  const PNG = loadPng();
  const pixelAt = (pngBytes, x, y) => {
    const img = PNG.sync.read(pngBytes);
    const idx = (y * img.width + x) * 4;
    return [img.data[idx], img.data[idx + 1], img.data[idx + 2], img.data[idx + 3]];
  };
  await page.goto(origin + '/cn.html', { waitUntil: 'load' });
  await page.evaluate(({ r, g, b }) => { document.body.style.background = `rgb(${r},${g},${b})`; }, baseRgb);
  const basePx = pixelAt(await page.screenshot({ animations: 'allow', scale: 'css' }), 20, 20);
  assert.ok(Math.abs(basePx[0] - baseRgb.r) <= 2 && Math.abs(basePx[1] - baseRgb.g) <= 2 && Math.abs(basePx[2] - baseRgb.b) <= 2,
    '底层基准像素与预期不符: ' + JSON.stringify(basePx));

  // 1) 打开透明全画布普通弹窗：命中属性、遮罩色与外围遮罩像素
  await page.click('#' + openNormalDom);
  const normalEl = page.locator('#' + modalNormalDom);
  await normalEl.waitFor({ state: 'visible', timeout: 3000 });
  const normalFacts = await normalEl.evaluate((el, { cardDom, linkDom, closeDom, decoImgDom, decoGrpDom }) => {
    const layout = el.querySelector('.overlay-layout');
    const close = el.querySelector('#' + closeDom);
    return {
      hasFullscreen: el.classList.contains('overlay-fullscreen'),
      bg: getComputedStyle(el).backgroundColor,
      closeInsideLayout: Boolean(close && layout?.contains(close)),
      pointerEvents: {
        decoImg: getComputedStyle(el.querySelector('#' + decoImgDom)).pointerEvents,
        decoGrp: getComputedStyle(el.querySelector('#' + decoGrpDom)).pointerEvents,
        card: getComputedStyle(el.querySelector('#' + cardDom)).pointerEvents,
        close: getComputedStyle(el.querySelector('#' + closeDom)).pointerEvents,
        link: getComputedStyle(el.querySelector('#' + linkDom)).pointerEvents,
      },
    };
  }, { cardDom, linkDom, closeDom, decoImgDom, decoGrpDom });
  assert.equal(normalFacts.hasFullscreen, false);
  assert.equal(isBlackScrimColor(normalFacts.bg), true, '透明全画布普通弹窗 computed backgroundColor 必须是 60% 黑色: ' + normalFacts.bg);
  assert.equal(normalFacts.closeInsideLayout, true, '卡片内非角标关闭按钮必须直接留在 .overlay-layout 内');
  assert.deepEqual(normalFacts.pointerEvents, {
    decoImg: 'none', decoGrp: 'none', card: 'auto', close: 'auto', link: 'auto',
  });
  const outerHit = await page.evaluate((modalId) => document.elementFromPoint(20, 20)?.id === modalId, modalNormalDom);
  assert.equal(outerHit, true, '弹窗外围透明区应命中遮罩 overlay 本身，而不是高位被动装饰层');
  const normalPx = pixelAt(await page.screenshot({ animations: 'allow', scale: 'css' }), 20, 20);
  const expectedDim = [Math.round(basePx[0] * 0.4), Math.round(basePx[1] * 0.4), Math.round(basePx[2] * 0.4)];
  assert.ok(
    Math.abs(normalPx[0] - expectedDim[0]) <= 3 && Math.abs(normalPx[1] - expectedDim[1]) <= 3 && Math.abs(normalPx[2] - expectedDim[2]) <= 3,
    `普通弹窗外围遮罩像素应为底图*0.4 (${expectedDim.join(',')})，实测 (${normalPx.slice(0, 3).join(',')})`,
  );

  // 2) 点卡片区域不关闭，点外围透明遮罩关闭且无 is-locked 残留
  const cardBox = await page.locator('#' + cardDom).boundingBox();
  await page.mouse.click(cardBox.x + cardBox.width * 0.8, cardBox.y + cardBox.height * 0.12);
  assert.equal(await normalEl.isVisible(), true, '点击卡片内容区不应关闭弹窗');
  await page.mouse.click(20, 20);
  await normalEl.waitFor({ state: 'hidden', timeout: 3000 });
  assert.equal(await page.evaluate(() => document.documentElement.classList.contains('is-locked')), false, '点击外围遮罩关闭后不得残留 is-locked');

  // 3) 重开后点击内部外链按钮真实触发外链，点击关闭按钮真实关闭
  await page.click('#' + openNormalDom);
  await normalEl.waitFor({ state: 'visible', timeout: 3000 });
  await page.evaluate(() => window.c3Opened.splice(0));
  await page.click('#' + linkDom);
  const openedLinks = await page.evaluate(() => window.c3Opened.splice(0));
  assert.equal(openedLinks.length, 1, '点击内部外链按钮必须触发一次外链');
  assert.equal(openedLinks[0].url, new URL(partnerUrl).href);
  assert.equal(openedLinks[0].target, '_blank');
  assert.match(String(openedLinks[0].features), /noopener/);
  await page.click('#' + closeDom);
  await normalEl.waitFor({ state: 'hidden', timeout: 3000 });
  assert.equal(await page.evaluate(() => document.documentElement.classList.contains('is-locked')), false, '点击关闭按钮后不得残留 is-locked');

  // 4) interactionChecks 真浏览器核验 overlay-space / modal-link / close
  const meta = {
    baseLanguage: 'cn', ends: ['pc'], obligations: { obligations: [] }, tabBindings: [],
    nodes: [
      { role: 'sec', domId: secDom, nodeId: 'sec-1', end: 'pc' },
      { role: 'btn', domId: openNormalDom, nodeId: 'open-normal', end: 'pc', ancestors: [], module: 'sec-1' },
      { role: 'btn', domId: openFullDom, nodeId: 'open-full', end: 'pc', ancestors: [], module: 'sec-1' },
      { role: 'modal', domId: modalNormalDom, nodeId: 'modal-normal', end: 'pc', fullscreen: false },
      { role: 'modal', domId: modalFullDom, nodeId: 'modal-full', end: 'pc', fullscreen: true },
      { role: 'btn', domId: linkDom, nodeId: 'normal-link', end: 'pc', ancestors: ['normal-card', 'modal-normal'], module: 'sec-1' },
      { role: 'btn', domId: closeDom, nodeId: 'normal-close', end: 'pc', ancestors: ['modal-normal'], module: 'sec-1' },
    ],
  };
  const findings = [];
  await interactionChecks(page, meta, 'pc', { domId: secDom, nodeId: 'sec-1' }, config,
    (check, target, ok, detail) => findings.push({ check, target, ok, detail }));
  const named = (check, target) => findings.find((row) => row.check === check && row.target === target);
  const overlaySpace = named('D08', `${secDom}:${openNormalDom}:overlay-space`);
  assert.ok(overlaySpace?.ok === true, 'D08 overlay-space 必须 PASS: ' + JSON.stringify(overlaySpace));
  const modalLink = named('D10', `${secDom}:modal-link:${linkDom}`);
  assert.ok(modalLink?.ok === true, 'D10 modal-link 必须 PASS: ' + JSON.stringify(modalLink));
  const closeCheck = named('D08', `${secDom}:${closeDom}:close`);
  assert.ok(closeCheck?.ok === true, 'D08 close 必须 PASS: ' + JSON.stringify(closeCheck));
  const fullSpaceCheck = named('D08', `${secDom}:${openFullDom}:overlay-space`);
  assert.ok(fullSpaceCheck?.ok === true, '全屏弹窗 D08 overlay-space 必须 PASS: ' + JSON.stringify(fullSpaceCheck));
  const fullCloseCheck = named('D08', `${secDom}:${fullCloseDom}:close`);
  assert.ok(fullCloseCheck?.ok === true, '全屏弹窗 D08 close 必须 PASS: ' + JSON.stringify(fullCloseCheck));
  const openerOverlay = named('D08', `${secDom}:${openNormalDom}:overlay`);
  assert.ok(openerOverlay?.ok === true, 'D08 overlay 必须 PASS: ' + JSON.stringify(openerOverlay));

  // 5) probeModalEntry + judgeModalAcceptance 真入口核验普通与全屏弹窗
  const rows = collectModalAcceptancePlan(meta, config, null);
  const normalRow = rows.find((row) => row.modalId === modalNormalDom);
  const fullRow = rows.find((row) => row.modalId === modalFullDom);
  assert.ok(normalRow && fullRow, '弹窗验收清单必须覆盖普通与全屏两个弹窗');
  const normalProbe = await probeModalEntry(page, normalRow, meta, { width: 1280, height: 720 });
  assert.equal(normalProbe.expectedFullscreen, false);
  assert.deepEqual(judgeModalAcceptance(normalProbe), [], '普通弹窗入口实测必须零失败: ' + JSON.stringify(normalProbe));
  const fullProbe = await probeModalEntry(page, fullRow, meta, { width: 1280, height: 720 });
  assert.equal(fullProbe.expectedFullscreen, true);
  assert.deepEqual(judgeModalAcceptance(fullProbe), [], '全屏弹窗入口实测必须零失败: ' + JSON.stringify(fullProbe));

  // 6) 真全屏实底弹窗无退化：overlay-fullscreen / #0a0b10 / 锚点关闭可点
  await page.waitForTimeout(50);
  await page.click('#' + openFullDom);
  const fullEl = page.locator('#' + modalFullDom);
  await fullEl.waitFor({ state: 'visible', timeout: 3000 });
  const fullFacts = await fullEl.evaluate((el) => ({
    hasFullscreen: el.classList.contains('overlay-fullscreen'),
    canvasAttr: el.getAttribute('data-overlay-canvas'),
    bg: getComputedStyle(el).backgroundColor,
    closeOutside: Boolean(el.querySelector('[data-dialog-close]') && !el.querySelector('.overlay-layout')?.contains(el.querySelector('[data-dialog-close]'))),
  }));
  assert.equal(fullFacts.hasFullscreen, true);
  assert.equal(fullFacts.canvasAttr, null, '真全屏弹窗不得带 data-overlay-canvas 属性');
  assert.equal(fullFacts.bg, 'rgb(10, 11, 16)');
  assert.equal(fullFacts.closeOutside, true);
  const fullPx = pixelAt(await page.screenshot({ animations: 'allow', scale: 'css' }), 20, 20);
  assert.ok(
    Math.abs(fullPx[0] - 0x0a) <= 2 && Math.abs(fullPx[1] - 0x0b) <= 2 && Math.abs(fullPx[2] - 0x10) <= 2,
    `真全屏弹窗外围像素应为实底 (10,11,16)，实测 (${fullPx.slice(0, 3).join(',')})`,
  );
  await page.click('#' + fullCloseDom);
  await fullEl.waitFor({ state: 'hidden', timeout: 3000 });
  assert.equal(await page.evaluate(() => document.documentElement.classList.contains('is-locked')), false);
});

// ── #298 复审返修: 满画布被动装饰层不挡遮罩，信息卡片/标题栏仍不可误关 ──

test('#298 复审 真 Chromium: 透明全画布弹窗点纯信息卡片/标题栏不误关，满画布被动装饰层点外围遮罩可关，紧凑弹窗不误关', { skip: skipWithoutPlaywright() }, async (t) => {
  const pcStage = { x: 0, y: 0, w: 1920, h: 1080 };
  const cardFill = { type: 'SOLID', color: { r: 0.2, g: 0.3, b: 0.5, a: 1 }, opacity: 1, visible: true };
  const titleFill = { type: 'SOLID', color: { r: 0.1, g: 0.15, b: 0.25, a: 1 }, opacity: 1, visible: true };
  const font = { sha256: 'd'.repeat(64), faces: ['Fixture/400'], path: 'css/font/' + 'd'.repeat(64) + '.woff2' };
  const makeBox = (x, y, w, h) => ({ x, y, w, h });
  const det = { status: 'determined', visible: true, designVisible: true };
  const textStyle = { fontFamily: 'Fixture', fontWeight: 400, fontSize: 36, lineHeight: 44, color: { r: 1, g: 1, b: 1, a: 1 } };

  const inventory = {
    nodes: [
      { ...det, id: 'sec-1', scope: 'page', role: 'sec', name: 'sec/1', label: '1', type: 'FRAME', parentId: null, ancestorIds: [],
        box: pcStage, pageBox: pcStage, parentBox: pcStage },
      { ...det, id: 'open-info', scope: 'page', role: 'btn', name: 'btn/open-info', label: 'Open info', type: 'FRAME',
        parentId: 'sec-1', ancestorIds: ['sec-1'],
        box: makeBox(80, 80, 240, 60), pageBox: makeBox(80, 80, 240, 60), parentBox: makeBox(80, 80, 240, 60),
        action: { type: 'open-modal', targets: [{ id: 'modal-info', scope: 'modal:info' }] }, style: { fills: [cardFill] } },
      { ...det, id: 'open-compact', scope: 'page', role: 'btn', name: 'btn/open-compact', label: 'Open compact', type: 'FRAME',
        parentId: 'sec-1', ancestorIds: ['sec-1'],
        box: makeBox(360, 80, 240, 60), pageBox: makeBox(360, 80, 240, 60), parentBox: makeBox(360, 80, 240, 60),
        action: { type: 'open-modal', targets: [{ id: 'modal-compact', scope: 'modal:compact' }] }, style: { fills: [cardFill] } },
    ],
    relations: [],
    fonts: { resources: {} },
    attachments: {
      modals: [
        {
          id: 'info',
          nodes: [
            { ...det, id: 'modal-info', scope: 'modal:info', role: 'modal', name: 'modal/info', type: 'FRAME',
              parentId: null, ancestorIds: [], box: pcStage, pageBox: pcStage, parentBox: pcStage },
            { ...det, id: 'info-close', scope: 'modal:info', role: 'btn', name: 'btn/close', label: 'Close', type: 'FRAME',
              parentId: 'modal-info', ancestorIds: ['modal-info'],
              box: makeBox(1820, 40, 60, 60), pageBox: makeBox(1820, 40, 60, 60), parentBox: makeBox(1820, 40, 60, 60),
              action: { type: 'close-modal', targets: [{ id: 'modal-info', scope: 'modal:info' }] }, style: { fills: [cardFill] } },
            { ...det, id: 'info-title', scope: 'modal:info', role: 'grp', name: 'grp/info-title', type: 'FRAME',
              parentId: 'modal-info', ancestorIds: ['modal-info'],
              box: makeBox(120, 120, 480, 60), pageBox: makeBox(120, 120, 480, 60), parentBox: makeBox(120, 120, 480, 60),
              style: { fills: [titleFill] } },
            { ...det, id: 'info-title-copy', scope: 'modal:info', role: 'copy', name: 'copy/title', type: 'TEXT',
              parentId: 'info-title', ancestorIds: ['modal-info', 'info-title'],
              box: makeBox(0, 0, 480, 60), parentBox: makeBox(0, 0, 480, 60), pageBox: makeBox(120, 120, 480, 60),
              text: { characters: 'Info title', ...textStyle } },
            { ...det, id: 'info-card', scope: 'modal:info', role: 'grp', name: 'grp/info-card', type: 'FRAME',
              parentId: 'modal-info', ancestorIds: ['modal-info'],
              box: makeBox(660, 340, 600, 400), pageBox: makeBox(660, 340, 600, 400), parentBox: makeBox(660, 340, 600, 400),
              style: { fills: [cardFill] } },
            { ...det, id: 'info-card-copy', scope: 'modal:info', role: 'copy', name: 'copy/body', type: 'TEXT',
              parentId: 'info-card', ancestorIds: ['modal-info', 'info-card'],
              box: makeBox(40, 40, 520, 120), parentBox: makeBox(40, 40, 520, 120), pageBox: makeBox(700, 380, 520, 120),
              text: { characters: 'Info card copy', ...textStyle } },
            { ...det, id: 'info-deco-img', scope: 'modal:info', role: 'img', name: 'img/decor', type: 'RECTANGLE',
              parentId: 'modal-info', ancestorIds: ['modal-info'],
              box: makeBox(5, 5, 1910, 1067), pageBox: makeBox(5, 5, 1910, 1067), parentBox: makeBox(5, 5, 1910, 1067) },
          ],
        },
        {
          id: 'compact',
          nodes: [
            { ...det, id: 'modal-compact', scope: 'modal:compact', role: 'modal', name: 'modal/compact', type: 'FRAME',
              parentId: null, ancestorIds: [], box: makeBox(0, 0, 600, 400), pageBox: makeBox(0, 0, 600, 400), parentBox: makeBox(0, 0, 600, 400) },
            { ...det, id: 'compact-card', scope: 'modal:compact', role: 'grp', name: 'grp/compact-card', type: 'FRAME',
              parentId: 'modal-compact', ancestorIds: ['modal-compact'],
              box: makeBox(0, 0, 600, 400), pageBox: makeBox(0, 0, 600, 400), parentBox: makeBox(0, 0, 600, 400),
              style: { fills: [cardFill] } },
            { ...det, id: 'compact-copy', scope: 'modal:compact', role: 'copy', name: 'copy/body', type: 'TEXT',
              parentId: 'compact-card', ancestorIds: ['modal-compact', 'compact-card'],
              box: makeBox(40, 40, 520, 120), parentBox: makeBox(40, 40, 520, 120), pageBox: makeBox(40, 40, 520, 120),
              text: { characters: 'Compact copy', ...textStyle } },
            { ...det, id: 'compact-close', scope: 'modal:compact', role: 'btn', name: 'btn/close', label: 'Close', type: 'FRAME',
              parentId: 'modal-compact', ancestorIds: ['modal-compact'],
              box: makeBox(540, 20, 40, 40), pageBox: makeBox(540, 20, 40, 40), parentBox: makeBox(540, 20, 40, 40),
              action: { type: 'close-modal', targets: [{ id: 'modal-compact', scope: 'modal:compact' }] }, style: { fills: [cardFill] } },
          ],
        },
      ],
    },
  };

  const built = buildPage({
    baseLanguage: 'cn', ends: ['pc'], inventories: { pc: inventory },
    manifest: { assets: [], fonts: [font] }, pairing: {},
  });
  const dir = mkdtempSync(join(tmpdir(), 'onepage-298-recheck-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [relPath, content] of Object.entries(built.files)) {
    const full = join(dir, relPath);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  const domId = (nodeId) => built.trace.nodes.find((node) => node.nodeId === nodeId)?.domId;
  const openInfoDom = domId('open-info');
  const openCompactDom = domId('open-compact');
  const modalInfoDom = domId('modal-info');
  const modalCompactDom = domId('modal-compact');
  const infoTitleDom = domId('info-title');
  const infoTitleCopyDom = domId('info-title-copy');
  const infoCardDom = domId('info-card');
  const infoCardCopyDom = domId('info-card-copy');
  const infoDecoDom = domId('info-deco-img');
  const infoCloseDom = domId('info-close');
  const compactCardDom = domId('compact-card');
  for (const value of [openInfoDom, openCompactDom, modalInfoDom, modalCompactDom, infoTitleDom, infoTitleCopyDom, infoCardDom, infoCardCopyDom, infoDecoDom, infoCloseDom, compactCardDom]) {
    assert.ok(value, '每个节点都必须产出 trace.domId');
  }
  assert.equal(built.trace.nodes.find((node) => node.nodeId === 'modal-info').fullscreen, undefined);
  assert.equal(built.trace.nodes.find((node) => node.nodeId === 'modal-compact').fullscreen, undefined);

  const server = createSafeStaticServer(dir);
  const origin = await server.listen();
  t.after(() => server.close());
  const { browser } = await launchChromium();
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
  const page = await context.newPage();
  const clickCenter = async (selector) => {
    const box = await page.locator(selector).boundingBox();
    assert.ok(box && box.width > 0 && box.height > 0, '待点击元素必须有可见几何: ' + selector);
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  };
  await page.goto(origin + '/cn.html', { waitUntil: 'load' });

  // 1) 透明全画布普通弹窗：信息卡片/标题栏/满画布装饰层均为 pointer-events:none，关闭按钮锚定在 layout 外
  await page.click('#' + openInfoDom);
  const infoEl = page.locator('#' + modalInfoDom);
  await infoEl.waitFor({ state: 'visible', timeout: 3000 });
  const infoFacts = await infoEl.evaluate((el, { infoTitleDom, infoCardDom, infoDecoDom, infoCloseDom }) => {
    const layout = el.querySelector('.overlay-layout');
    const close = el.querySelector('#' + infoCloseDom);
    return {
      hasFullscreen: el.classList.contains('overlay-fullscreen'),
      closeOutsideLayout: Boolean(close && layout && !layout.contains(close) && close.hasAttribute('data-dialog-close')),
      pointerEvents: {
        title: getComputedStyle(el.querySelector('#' + infoTitleDom)).pointerEvents,
        card: getComputedStyle(el.querySelector('#' + infoCardDom)).pointerEvents,
        deco: getComputedStyle(el.querySelector('#' + infoDecoDom)).pointerEvents,
        close: getComputedStyle(el.querySelector('#' + infoCloseDom)).pointerEvents,
      },
    };
  }, { infoTitleDom, infoCardDom, infoDecoDom, infoCloseDom });
  assert.equal(infoFacts.hasFullscreen, false);
  assert.equal(infoFacts.closeOutsideLayout, true, '角标关闭按钮必须被 anchorClose 提取到 .overlay-layout 外');
  assert.deepEqual(infoFacts.pointerEvents, { title: 'none', card: 'none', deco: 'none', close: 'auto' });

  // 2) 点击纯信息卡片中心、卡片内被动文案、独立被动标题栏都不误关弹窗
  await clickCenter('#' + infoCardDom);
  assert.equal(await infoEl.isVisible(), true, '点击纯信息卡片中心不得误关弹窗');
  assert.equal(await infoEl.evaluate((el) => el.hidden), false);
  await clickCenter('#' + infoCardCopyDom);
  assert.equal(await infoEl.isVisible(), true, '点击卡片内被动文案不得误关弹窗');
  await clickCenter('#' + infoTitleDom);
  assert.equal(await infoEl.isVisible(), true, '点击独立被动标题栏不得误关弹窗');
  await clickCenter('#' + infoTitleCopyDom);
  assert.equal(await infoEl.isVisible(), true, '点击独立被动标题栏文案不得误关弹窗');

  // 3) 点击卡片外围 60% 黑遮罩（满画布被动装饰层之上）正常关闭且无 is-locked 残留
  await page.mouse.click(20, 20);
  await infoEl.waitFor({ state: 'hidden', timeout: 3000 });
  assert.equal(await page.evaluate(() => document.documentElement.classList.contains('is-locked')), false, '遮罩点击关闭后不得残留 is-locked');

  // 4) 重开后点击角标关闭按钮正常关闭
  await page.click('#' + openInfoDom);
  await infoEl.waitFor({ state: 'visible', timeout: 3000 });
  await page.click('#' + infoCloseDom);
  await infoEl.waitFor({ state: 'hidden', timeout: 3000 });
  assert.equal(await page.evaluate(() => document.documentElement.classList.contains('is-locked')), false, '关闭按钮点击后不得残留 is-locked');

  // 5) 紧凑非全屏普通弹窗（600×400 满框纯信息卡片）：点卡片中心不误关，点外围遮罩可关闭
  await page.click('#' + openCompactDom);
  const compactEl = page.locator('#' + modalCompactDom);
  await compactEl.waitFor({ state: 'visible', timeout: 3000 });
  assert.equal(await compactEl.evaluate((el) => el.classList.contains('overlay-fullscreen')), false);
  assert.equal(await compactEl.locator('#' + compactCardDom).evaluate((el) => getComputedStyle(el).pointerEvents), 'none');
  await clickCenter('#' + compactCardDom);
  assert.equal(await compactEl.isVisible(), true, '紧凑普通弹窗点击满框纯信息卡片中心不得误关');
  assert.equal(await compactEl.evaluate((el) => el.hidden), false);
  await page.mouse.click(20, 20);
  await compactEl.waitFor({ state: 'hidden', timeout: 3000 });
  assert.equal(await page.evaluate(() => document.documentElement.classList.contains('is-locked')), false, '紧凑弹窗遮罩点击关闭后不得残留 is-locked');
});

// ── #298 复审 146fc8e2 返修: 宽而矮紧凑弹窗 + 满画布被动包组嵌套信息卡片 ──

test('#298 复审2 真 Chromium: 宽而矮紧凑纯信息弹窗不误关，满画布被动 grp 包组内嵌卡片/标题栏不误关且外围遮罩可关', { skip: skipWithoutPlaywright() }, async (t) => {
  const pcStage = { x: 0, y: 0, w: 1920, h: 1080 };
  const cardFill = { type: 'SOLID', color: { r: 0.2, g: 0.3, b: 0.5, a: 1 }, opacity: 1, visible: true };
  const titleFill = { type: 'SOLID', color: { r: 0.1, g: 0.15, b: 0.25, a: 1 }, opacity: 1, visible: true };
  const font = { sha256: 'e'.repeat(64), faces: ['Fixture/400'], path: 'css/font/' + 'e'.repeat(64) + '.woff2' };
  const makeBox = (x, y, w, h) => ({ x, y, w, h });
  const det = { status: 'determined', visible: true, designVisible: true };
  const textStyle = { fontFamily: 'Fixture', fontWeight: 400, fontSize: 36, lineHeight: 44, color: { r: 1, g: 1, b: 1, a: 1 } };

  const inventory = {
    nodes: [
      { ...det, id: 'sec-1', scope: 'page', role: 'sec', name: 'sec/1', label: '1', type: 'FRAME', parentId: null, ancestorIds: [],
        box: pcStage, pageBox: pcStage, parentBox: pcStage },
      { ...det, id: 'open-wide', scope: 'page', role: 'btn', name: 'btn/open-wide', label: 'Open wide', type: 'FRAME',
        parentId: 'sec-1', ancestorIds: ['sec-1'],
        box: makeBox(80, 80, 240, 60), pageBox: makeBox(80, 80, 240, 60), parentBox: makeBox(80, 80, 240, 60),
        action: { type: 'open-modal', targets: [{ id: 'modal-wide', scope: 'modal:wide' }] }, style: { fills: [cardFill] } },
      { ...det, id: 'open-nested', scope: 'page', role: 'btn', name: 'btn/open-nested', label: 'Open nested', type: 'FRAME',
        parentId: 'sec-1', ancestorIds: ['sec-1'],
        box: makeBox(360, 80, 240, 60), pageBox: makeBox(360, 80, 240, 60), parentBox: makeBox(360, 80, 240, 60),
        action: { type: 'open-modal', targets: [{ id: 'modal-nested', scope: 'modal:nested' }] }, style: { fills: [cardFill] } },
    ],
    relations: [],
    fonts: { resources: {} },
    attachments: {
      modals: [
        {
          id: 'wide',
          nodes: [
            { ...det, id: 'modal-wide', scope: 'modal:wide', role: 'modal', name: 'modal/wide', type: 'FRAME',
              parentId: null, ancestorIds: [], box: makeBox(0, 0, 1850, 400), pageBox: makeBox(0, 0, 1850, 400), parentBox: makeBox(0, 0, 1850, 400) },
            { ...det, id: 'wide-card', scope: 'modal:wide', role: 'grp', name: 'grp/wide-card', type: 'FRAME',
              parentId: 'modal-wide', ancestorIds: ['modal-wide'],
              box: makeBox(0, 0, 1850, 400), pageBox: makeBox(0, 0, 1850, 400), parentBox: makeBox(0, 0, 1850, 400),
              style: { fills: [cardFill] } },
            { ...det, id: 'wide-copy', scope: 'modal:wide', role: 'copy', name: 'copy/body', type: 'TEXT',
              parentId: 'wide-card', ancestorIds: ['modal-wide', 'wide-card'],
              box: makeBox(40, 40, 1600, 100), parentBox: makeBox(40, 40, 1600, 100), pageBox: makeBox(40, 40, 1600, 100),
              text: { characters: 'Wide info copy', ...textStyle } },
          ],
        },
        {
          id: 'nested',
          nodes: [
            { ...det, id: 'modal-nested', scope: 'modal:nested', role: 'modal', name: 'modal/nested', type: 'FRAME',
              parentId: null, ancestorIds: [], box: pcStage, pageBox: pcStage, parentBox: pcStage },
            { ...det, id: 'nested-close', scope: 'modal:nested', role: 'btn', name: 'btn/close', label: 'Close', type: 'FRAME',
              parentId: 'modal-nested', ancestorIds: ['modal-nested'],
              box: makeBox(1820, 40, 60, 60), pageBox: makeBox(1820, 40, 60, 60), parentBox: makeBox(1820, 40, 60, 60),
              action: { type: 'close-modal', targets: [{ id: 'modal-nested', scope: 'modal:nested' }] }, style: { fills: [cardFill] } },
            { ...det, id: 'nested-shell', scope: 'modal:nested', role: 'grp', name: 'grp/shell', type: 'FRAME',
              parentId: 'modal-nested', ancestorIds: ['modal-nested'],
              box: makeBox(0, 0, 1920, 1080), pageBox: makeBox(0, 0, 1920, 1080), parentBox: makeBox(0, 0, 1920, 1080) },
            { ...det, id: 'nested-card', scope: 'modal:nested', role: 'grp', name: 'grp/info-card', type: 'FRAME',
              parentId: 'nested-shell', ancestorIds: ['modal-nested', 'nested-shell'],
              box: makeBox(660, 340, 600, 400), parentBox: makeBox(660, 340, 600, 400), pageBox: makeBox(660, 340, 600, 400),
              style: { fills: [cardFill] } },
            { ...det, id: 'nested-card-copy', scope: 'modal:nested', role: 'copy', name: 'copy/body', type: 'TEXT',
              parentId: 'nested-card', ancestorIds: ['modal-nested', 'nested-shell', 'nested-card'],
              box: makeBox(40, 40, 520, 120), parentBox: makeBox(40, 40, 520, 120), pageBox: makeBox(700, 380, 520, 120),
              text: { characters: 'Nested card copy', ...textStyle } },
            { ...det, id: 'nested-title', scope: 'modal:nested', role: 'grp', name: 'grp/info-title', type: 'FRAME',
              parentId: 'nested-shell', ancestorIds: ['modal-nested', 'nested-shell'],
              box: makeBox(120, 120, 480, 60), parentBox: makeBox(120, 120, 480, 60), pageBox: makeBox(120, 120, 480, 60),
              style: { fills: [titleFill] } },
            { ...det, id: 'nested-title-copy', scope: 'modal:nested', role: 'copy', name: 'copy/title', type: 'TEXT',
              parentId: 'nested-title', ancestorIds: ['modal-nested', 'nested-shell', 'nested-title'],
              box: makeBox(0, 0, 480, 60), parentBox: makeBox(0, 0, 480, 60), pageBox: makeBox(120, 120, 480, 60),
              text: { characters: 'Nested title', ...textStyle } },
          ],
        },
      ],
    },
  };

  const built = buildPage({
    baseLanguage: 'cn', ends: ['pc'], inventories: { pc: inventory },
    manifest: { assets: [], fonts: [font] }, pairing: {},
  });
  const dir = mkdtempSync(join(tmpdir(), 'onepage-298-recheck2-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [relPath, content] of Object.entries(built.files)) {
    const full = join(dir, relPath);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  const domId = (nodeId) => built.trace.nodes.find((node) => node.nodeId === nodeId)?.domId;
  const openWideDom = domId('open-wide');
  const openNestedDom = domId('open-nested');
  const modalWideDom = domId('modal-wide');
  const modalNestedDom = domId('modal-nested');
  const wideCardDom = domId('wide-card');
  const nestedShellDom = domId('nested-shell');
  const nestedCardDom = domId('nested-card');
  const nestedCardCopyDom = domId('nested-card-copy');
  const nestedTitleDom = domId('nested-title');
  const nestedTitleCopyDom = domId('nested-title-copy');
  const nestedCloseDom = domId('nested-close');
  for (const value of [openWideDom, openNestedDom, modalWideDom, modalNestedDom, wideCardDom, nestedShellDom, nestedCardDom, nestedCardCopyDom, nestedTitleDom, nestedTitleCopyDom, nestedCloseDom]) {
    assert.ok(value, '每个节点都必须产出 trace.domId');
  }
  assert.equal(built.trace.nodes.find((node) => node.nodeId === 'modal-wide').fullscreen, undefined);
  assert.equal(built.trace.nodes.find((node) => node.nodeId === 'modal-nested').fullscreen, undefined);

  const server = createSafeStaticServer(dir);
  const origin = await server.listen();
  t.after(() => server.close());
  const { browser } = await launchChromium();
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
  const page = await context.newPage();
  const clickCenter = async (selector) => {
    const box = await page.locator(selector).boundingBox();
    assert.ok(box && box.width > 0 && box.height > 0, '待点击元素必须有可见几何: ' + selector);
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  };
  await page.goto(origin + '/cn.html', { waitUntil: 'load' });

  // 1) 宽而矮紧凑纯信息弹窗（1850×400）：无 data-overlay-canvas / overlay-fullscreen，点卡片不误关，外围遮罩可关
  await page.click('#' + openWideDom);
  const wideEl = page.locator('#' + modalWideDom);
  await wideEl.waitFor({ state: 'visible', timeout: 3000 });
  const wideFacts = await wideEl.evaluate((el, { wideCardDom }) => ({
    canvasAttr: el.getAttribute('data-overlay-canvas'),
    hasFullscreen: el.classList.contains('overlay-fullscreen'),
    cardPointerEvents: getComputedStyle(el.querySelector('#' + wideCardDom)).pointerEvents,
  }), { wideCardDom });
  assert.equal(wideFacts.canvasAttr, '0', '1850×400 宽而矮紧凑弹窗必须显式标 data-overlay-canvas="0"');
  assert.equal(wideFacts.hasFullscreen, false);
  assert.equal(wideFacts.cardPointerEvents, 'none');
  await clickCenter('#' + wideCardDom);
  assert.equal(await wideEl.isVisible(), true, '宽而矮紧凑纯信息弹窗点击卡片中心不得误关');
  assert.equal(await wideEl.evaluate((el) => el.hidden), false);
  await page.mouse.click(20, 20);
  await wideEl.waitFor({ state: 'hidden', timeout: 3000 });
  assert.equal(await page.evaluate(() => document.documentElement.classList.contains('is-locked')), false, '宽而矮弹窗遮罩关闭后不得残留 is-locked');

  // 2) 满画布被动包组嵌套纯信息卡片/标题栏：带 data-overlay-canvas，点内嵌卡片/文案/标题栏均不误关
  await page.click('#' + openNestedDom);
  const nestedEl = page.locator('#' + modalNestedDom);
  await nestedEl.waitFor({ state: 'visible', timeout: 3000 });
  const nestedFacts = await nestedEl.evaluate((el, { nestedShellDom, nestedCardDom, nestedTitleDom, nestedCloseDom }) => {
    const layout = el.querySelector('.overlay-layout');
    const close = el.querySelector('#' + nestedCloseDom);
    return {
      canvasAttr: el.getAttribute('data-overlay-canvas'),
      hasFullscreen: el.classList.contains('overlay-fullscreen'),
      closeOutsideLayout: Boolean(close && layout && !layout.contains(close) && close.hasAttribute('data-dialog-close')),
      pointerEvents: {
        shell: getComputedStyle(el.querySelector('#' + nestedShellDom)).pointerEvents,
        card: getComputedStyle(el.querySelector('#' + nestedCardDom)).pointerEvents,
        title: getComputedStyle(el.querySelector('#' + nestedTitleDom)).pointerEvents,
      },
    };
  }, { nestedShellDom, nestedCardDom, nestedTitleDom, nestedCloseDom });
  assert.equal(nestedFacts.canvasAttr, '1', '1920×1080 透明弹窗必须显式标 data-overlay-canvas="1"');
  assert.equal(nestedFacts.hasFullscreen, false);
  assert.equal(nestedFacts.closeOutsideLayout, true);
  assert.deepEqual(nestedFacts.pointerEvents, { shell: 'none', card: 'none', title: 'none' });
  await clickCenter('#' + nestedCardDom);
  assert.equal(await nestedEl.isVisible(), true, '满画布被动包组内嵌纯信息卡片点击不得误关');
  assert.equal(await nestedEl.evaluate((el) => el.hidden), false);
  await clickCenter('#' + nestedCardCopyDom);
  assert.equal(await nestedEl.isVisible(), true, '满画布被动包组内嵌卡片文案点击不得误关');
  await clickCenter('#' + nestedTitleDom);
  assert.equal(await nestedEl.isVisible(), true, '满画布被动包组内嵌标题栏点击不得误关');
  await clickCenter('#' + nestedTitleCopyDom);
  assert.equal(await nestedEl.isVisible(), true, '满画布被动包组内嵌标题栏文案点击不得误关');
  await page.mouse.click(20, 20);
  await nestedEl.waitFor({ state: 'hidden', timeout: 3000 });
  assert.equal(await page.evaluate(() => document.documentElement.classList.contains('is-locked')), false, '满画布包组弹窗遮罩关闭后不得残留 is-locked');
  await page.click('#' + openNestedDom);
  await nestedEl.waitFor({ state: 'visible', timeout: 3000 });
  await page.click('#' + nestedCloseDom);
  await nestedEl.waitFor({ state: 'hidden', timeout: 3000 });
  assert.equal(await page.evaluate(() => document.documentElement.classList.contains('is-locked')), false, '满画布包组弹窗关闭按钮点击后不得残留 is-locked');
});

// ── #298 补充: 移动端全宽短纯信息弹窗不误关 ──

test('#298 移动端 375×812 真 Chromium: 全宽短非满屏透明纯信息弹窗点卡片/文案不误关，外围遮罩可关', { skip: skipWithoutPlaywright() }, async (t) => {
  const mobileStage = { x: 0, y: 0, w: 750, h: 1600 };
  const cardFill = { type: 'SOLID', color: { r: 0.2, g: 0.3, b: 0.5, a: 1 }, opacity: 1, visible: true };
  const font = { sha256: 'f'.repeat(64), faces: ['Fixture/400'], path: 'css/font/' + 'f'.repeat(64) + '.woff2' };
  const makeBox = (x, y, w, h) => ({ x, y, w, h });
  const det = { status: 'determined', visible: true, designVisible: true };
  const textStyle = { fontFamily: 'Fixture', fontWeight: 400, fontSize: 36, lineHeight: 44, color: { r: 1, g: 1, b: 1, a: 1 } };

  const inventory = {
    nodes: [
      { ...det, id: 'sec-m1', scope: 'page', role: 'sec', name: 'sec/1', label: '1', type: 'FRAME', parentId: null, ancestorIds: [],
        box: mobileStage, pageBox: mobileStage, parentBox: mobileStage },
      { ...det, id: 'open-mobile-info', scope: 'page', role: 'btn', name: 'btn/open-mobile-info', label: 'Open info', type: 'FRAME',
        parentId: 'sec-m1', ancestorIds: ['sec-m1'],
        box: makeBox(80, 80, 240, 60), pageBox: makeBox(80, 80, 240, 60), parentBox: makeBox(80, 80, 240, 60),
        action: { type: 'open-modal', targets: [{ id: 'modal-mobile-info', scope: 'modal:mobile-info' }] }, style: { fills: [cardFill] } },
    ],
    relations: [],
    fonts: { resources: {} },
    attachments: {
      modals: [
        {
          id: 'mobile-info',
          nodes: [
            { ...det, id: 'modal-mobile-info', scope: 'modal:mobile-info', role: 'modal', name: 'modal/mobile-info', type: 'FRAME',
              parentId: null, ancestorIds: [], box: makeBox(0, 0, 750, 600), pageBox: makeBox(0, 0, 750, 600), parentBox: makeBox(0, 0, 750, 600) },
            { ...det, id: 'mobile-info-card', scope: 'modal:mobile-info', role: 'grp', name: 'grp/mobile-info-card', type: 'FRAME',
              parentId: 'modal-mobile-info', ancestorIds: ['modal-mobile-info'],
              box: makeBox(0, 0, 750, 600), pageBox: makeBox(0, 0, 750, 600), parentBox: makeBox(0, 0, 750, 600),
              style: { fills: [cardFill] } },
            { ...det, id: 'mobile-info-copy', scope: 'modal:mobile-info', role: 'copy', name: 'copy/body', type: 'TEXT',
              parentId: 'mobile-info-card', ancestorIds: ['modal-mobile-info', 'mobile-info-card'],
              box: makeBox(40, 40, 600, 100), parentBox: makeBox(40, 40, 600, 100), pageBox: makeBox(40, 40, 600, 100),
              text: { characters: 'Mobile info copy', ...textStyle } },
          ],
        },
      ],
    },
  };

  const built = buildPage({
    baseLanguage: 'cn', ends: ['mobile'], inventories: { mobile: inventory },
    manifest: { assets: [], fonts: [font] }, pairing: {},
  });
  const dir = mkdtempSync(join(tmpdir(), 'onepage-298-mobile-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [relPath, content] of Object.entries(built.files)) {
    const full = join(dir, relPath);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  const domId = (nodeId) => built.trace.nodes.find((node) => node.nodeId === nodeId)?.domId;
  const openDom = domId('open-mobile-info');
  const modalDom = domId('modal-mobile-info');
  const cardDom = domId('mobile-info-card');
  const copyDom = domId('mobile-info-copy');
  for (const value of [openDom, modalDom, cardDom, copyDom]) assert.ok(value, '每个节点都必须产出 trace.domId');
  assert.equal(built.trace.nodes.find((node) => node.nodeId === 'modal-mobile-info').fullscreen, undefined);

  const server = createSafeStaticServer(dir);
  const origin = await server.listen();
  t.after(() => server.close());
  const { browser } = await launchChromium();
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 375, height: 812 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
  const page = await context.newPage();
  const clickCenter = async (selector) => {
    const box = await page.locator(selector).boundingBox();
    assert.ok(box && box.width > 0 && box.height > 0, '待点击元素必须有可见几何: ' + selector);
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  };
  await page.goto(origin + '/cn.html', { waitUntil: 'load' });

  await page.click('#' + openDom);
  const modalEl = page.locator('#' + modalDom);
  await modalEl.waitFor({ state: 'visible', timeout: 3000 });
  const facts = await modalEl.evaluate((el, { cardDom, copyDom }) => ({
    canvasAttr: el.getAttribute('data-overlay-canvas'),
    hasFullscreen: el.classList.contains('overlay-fullscreen'),
    cardPointerEvents: getComputedStyle(el.querySelector('#' + cardDom)).pointerEvents,
    copyPointerEvents: getComputedStyle(el.querySelector('#' + copyDom)).pointerEvents,
  }), { cardDom, copyDom });
  assert.equal(facts.canvasAttr, '0', '移动端 750×600 全宽短弹窗必须显式标 data-overlay-canvas="0"');
  assert.equal(facts.hasFullscreen, false);
  assert.equal(facts.cardPointerEvents, 'none');
  assert.equal(facts.copyPointerEvents, 'none');

  await clickCenter('#' + cardDom);
  assert.equal(await modalEl.isVisible(), true, '移动端全宽短弹窗点击卡片中心不得误关');
  assert.equal(await modalEl.evaluate((el) => el.hidden), false);
  await clickCenter('#' + copyDom);
  assert.equal(await modalEl.isVisible(), true, '移动端全宽短弹窗点击卡片被动文案不得误关');
  assert.equal(await modalEl.evaluate((el) => el.hidden), false);
  await page.mouse.click(20, 20);
  await modalEl.waitFor({ state: 'hidden', timeout: 3000 });
  assert.equal(await page.evaluate(() => document.documentElement.classList.contains('is-locked')), false, '移动端全宽短弹窗遮罩关闭后不得残留 is-locked');
});

// ── #298 收口 1: 满画布被动组内非裁剪卡片溢出 .module 子元素仍算命中 ──

test('#298 收口1 真 Chromium: 满画布被动组内未裁剪卡片伸出的可见 .module 子元素点击不误关，外围遮罩可关', { skip: skipWithoutPlaywright() }, async (t) => {
  const pcStage = { x: 0, y: 0, w: 1920, h: 1080 };
  const cardFill = { type: 'SOLID', color: { r: 0.2, g: 0.3, b: 0.5, a: 1 }, opacity: 1, visible: true };
  const badgeFill = { type: 'SOLID', color: { r: 0.6, g: 0.25, b: 0.2, a: 1 }, opacity: 1, visible: true };
  const makeBox = (x, y, w, h) => ({ x, y, w, h });
  const det = { status: 'determined', visible: true, designVisible: true };

  const inventory = {
    nodes: [
      { ...det, id: 'sec-1', scope: 'page', role: 'sec', name: 'sec/1', label: '1', type: 'FRAME', parentId: null, ancestorIds: [],
        box: pcStage, pageBox: pcStage, parentBox: pcStage },
      { ...det, id: 'open-overflow', scope: 'page', role: 'btn', name: 'btn/open-overflow', label: 'Open overflow', type: 'FRAME',
        parentId: 'sec-1', ancestorIds: ['sec-1'],
        box: makeBox(80, 80, 240, 60), pageBox: makeBox(80, 80, 240, 60), parentBox: makeBox(80, 80, 240, 60),
        action: { type: 'open-modal', targets: [{ id: 'modal-overflow', scope: 'modal:overflow' }] }, style: { fills: [cardFill] } },
    ],
    relations: [],
    fonts: { resources: {} },
    attachments: {
      modals: [
        {
          id: 'overflow',
          nodes: [
            { ...det, id: 'modal-overflow', scope: 'modal:overflow', role: 'modal', name: 'modal/overflow', type: 'FRAME',
              parentId: null, ancestorIds: [], box: pcStage, pageBox: pcStage, parentBox: pcStage },
            { ...det, id: 'overflow-shell', scope: 'modal:overflow', role: 'grp', name: 'grp/shell', type: 'FRAME',
              parentId: 'modal-overflow', ancestorIds: ['modal-overflow'],
              box: makeBox(0, 0, 1920, 1080), pageBox: makeBox(0, 0, 1920, 1080), parentBox: makeBox(0, 0, 1920, 1080) },
            { ...det, id: 'overflow-card', scope: 'modal:overflow', role: 'grp', name: 'grp/info-card', type: 'FRAME',
              parentId: 'overflow-shell', ancestorIds: ['modal-overflow', 'overflow-shell'],
              box: makeBox(660, 340, 600, 400), parentBox: makeBox(660, 340, 600, 400), pageBox: makeBox(660, 340, 600, 400),
              style: { fills: [cardFill] } },
            { ...det, id: 'overflow-badge', scope: 'modal:overflow', role: 'grp', name: 'grp/overflow-badge', type: 'FRAME',
              parentId: 'overflow-card', ancestorIds: ['modal-overflow', 'overflow-shell', 'overflow-card'],
              box: makeBox(1110, 590, 300, 200), parentBox: makeBox(450, 250, 300, 200), pageBox: makeBox(1110, 590, 300, 200),
              style: { fills: [badgeFill] } },
          ],
        },
      ],
    },
  };

  const built = buildPage({
    baseLanguage: 'cn', ends: ['pc'], inventories: { pc: inventory },
    manifest: { assets: [], fonts: [] }, pairing: {},
  });
  const dir = mkdtempSync(join(tmpdir(), 'onepage-298-overflow-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [relPath, content] of Object.entries(built.files)) {
    const full = join(dir, relPath);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  const domId = (nodeId) => built.trace.nodes.find((node) => node.nodeId === nodeId)?.domId;
  const openDom = domId('open-overflow');
  const modalDom = domId('modal-overflow');
  const shellDom = domId('overflow-shell');
  const cardDom = domId('overflow-card');
  const badgeDom = domId('overflow-badge');
  for (const value of [openDom, modalDom, shellDom, cardDom, badgeDom]) assert.ok(value, '每个节点都必须产出 trace.domId');

  const server = createSafeStaticServer(dir);
  const origin = await server.listen();
  t.after(() => server.close());
  const { browser } = await launchChromium();
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
  const page = await context.newPage();
  await page.goto(origin + '/cn.html', { waitUntil: 'load' });

  await page.click('#' + openDom);
  const modalEl = page.locator('#' + modalDom);
  await modalEl.waitFor({ state: 'visible', timeout: 3000 });
  const facts = await modalEl.evaluate((el, { shellDom, cardDom, badgeDom }) => ({
    canvasAttr: el.getAttribute('data-overlay-canvas'),
    shellPointerEvents: getComputedStyle(el.querySelector('#' + shellDom)).pointerEvents,
    cardPointerEvents: getComputedStyle(el.querySelector('#' + cardDom)).pointerEvents,
    badgePointerEvents: getComputedStyle(el.querySelector('#' + badgeDom)).pointerEvents,
  }), { shellDom, cardDom, badgeDom });
  assert.equal(facts.canvasAttr, '1');
  assert.deepEqual([facts.shellPointerEvents, facts.cardPointerEvents, facts.badgePointerEvents], ['none', 'none', 'none']);

  const cardBox = await page.locator('#' + cardDom).boundingBox();
  const badgeBox = await page.locator('#' + badgeDom).boundingBox();
  assert.ok(cardBox && badgeBox);
  const outsideCardX = (cardBox.x + cardBox.width + badgeBox.x + badgeBox.width) / 2;
  const outsideCardY = badgeBox.y + badgeBox.height / 2;
  assert.ok(outsideCardX > cardBox.x + cardBox.width && outsideCardX < badgeBox.x + badgeBox.width, '点击点必须落在卡片外、溢出子元素内');
  assert.ok(outsideCardY >= badgeBox.y && outsideCardY <= badgeBox.y + badgeBox.height);
  await page.mouse.click(outsideCardX, outsideCardY);
  assert.equal(await modalEl.isVisible(), true, '点击伸出卡片外的可见被动 .module 子元素不得误关弹窗');
  assert.equal(await modalEl.evaluate((el) => el.hidden), false);

  await page.mouse.click(20, 20);
  await modalEl.waitFor({ state: 'hidden', timeout: 3000 });
  assert.equal(await page.evaluate(() => document.documentElement.classList.contains('is-locked')), false, '溢出子元素弹窗遮罩关闭后不得残留 is-locked');
});

// ── #298 收口 2: 短视口 1920×400 下 1850×400 紧凑弹窗依赖显式属性=0 ──

test('#298 收口2 真 Chromium: 短视口 1920×400 下 1850×400 紧凑纯信息弹窗标 0，点卡片中心/下半部不误关', { skip: skipWithoutPlaywright() }, async (t) => {
  const pcStage = { x: 0, y: 0, w: 1920, h: 1080 };
  const cardFill = { type: 'SOLID', color: { r: 0.2, g: 0.3, b: 0.5, a: 1 }, opacity: 1, visible: true };
  const makeBox = (x, y, w, h) => ({ x, y, w, h });
  const det = { status: 'determined', visible: true, designVisible: true };

  const inventory = {
    nodes: [
      { ...det, id: 'sec-1', scope: 'page', role: 'sec', name: 'sec/1', label: '1', type: 'FRAME', parentId: null, ancestorIds: [],
        box: pcStage, pageBox: pcStage, parentBox: pcStage },
      { ...det, id: 'open-short', scope: 'page', role: 'btn', name: 'btn/open-short', label: 'Open short', type: 'FRAME',
        parentId: 'sec-1', ancestorIds: ['sec-1'],
        box: makeBox(80, 80, 240, 60), pageBox: makeBox(80, 80, 240, 60), parentBox: makeBox(80, 80, 240, 60),
        action: { type: 'open-modal', targets: [{ id: 'modal-short', scope: 'modal:short' }] }, style: { fills: [cardFill] } },
    ],
    relations: [],
    fonts: { resources: {} },
    attachments: {
      modals: [
        {
          id: 'short',
          nodes: [
            { ...det, id: 'modal-short', scope: 'modal:short', role: 'modal', name: 'modal/short', type: 'FRAME',
              parentId: null, ancestorIds: [], box: makeBox(0, 0, 1850, 400), pageBox: makeBox(0, 0, 1850, 400), parentBox: makeBox(0, 0, 1850, 400) },
            { ...det, id: 'short-card', scope: 'modal:short', role: 'grp', name: 'grp/short-card', type: 'FRAME',
              parentId: 'modal-short', ancestorIds: ['modal-short'],
              box: makeBox(0, 0, 1850, 400), pageBox: makeBox(0, 0, 1850, 400), parentBox: makeBox(0, 0, 1850, 400),
              style: { fills: [cardFill] } },
          ],
        },
      ],
    },
  };

  const built = buildPage({
    baseLanguage: 'cn', ends: ['pc'], inventories: { pc: inventory },
    manifest: { assets: [], fonts: [] }, pairing: {},
  });
  const dir = mkdtempSync(join(tmpdir(), 'onepage-298-short-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [relPath, content] of Object.entries(built.files)) {
    const full = join(dir, relPath);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  const domId = (nodeId) => built.trace.nodes.find((node) => node.nodeId === nodeId)?.domId;
  const openDom = domId('open-short');
  const modalDom = domId('modal-short');
  const cardDom = domId('short-card');
  for (const value of [openDom, modalDom, cardDom]) assert.ok(value, '每个节点都必须产出 trace.domId');

  const server = createSafeStaticServer(dir);
  const origin = await server.listen();
  t.after(() => server.close());
  const { browser } = await launchChromium();
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1920, height: 400 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
  const page = await context.newPage();
  await page.goto(origin + '/cn.html', { waitUntil: 'load' });

  await page.click('#' + openDom);
  const modalEl = page.locator('#' + modalDom);
  await modalEl.waitFor({ state: 'visible', timeout: 3000 });
  const facts = await modalEl.evaluate((el, { cardDom }) => ({
    canvasAttr: el.getAttribute('data-overlay-canvas'),
    hasFullscreen: el.classList.contains('overlay-fullscreen'),
    cardPointerEvents: getComputedStyle(el.querySelector('#' + cardDom)).pointerEvents,
  }), { cardDom });
  assert.equal(facts.canvasAttr, '0', '短视口 1850×400 紧凑弹窗必须显式标 data-overlay-canvas="0"');
  assert.equal(facts.hasFullscreen, false);
  assert.equal(facts.cardPointerEvents, 'none');

  const cardBox = await page.locator('#' + cardDom).boundingBox();
  assert.ok(cardBox);
  await page.mouse.click(cardBox.x + cardBox.width / 2, cardBox.y + cardBox.height / 2);
  assert.equal(await modalEl.isVisible(), true, '短视口紧凑弹窗点击卡片中心不得误关');
  assert.equal(await modalEl.evaluate((el) => el.hidden), false);
  await page.mouse.click(cardBox.x + cardBox.width / 2, cardBox.y + cardBox.height * 0.85);
  assert.equal(await modalEl.isVisible(), true, '短视口紧凑弹窗点击卡片下半部空白区域不得误关');
  assert.equal(await modalEl.evaluate((el) => el.hidden), false);
});
