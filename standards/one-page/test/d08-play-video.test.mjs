import assert from 'node:assert/strict';
import { test } from 'node:test';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { interactionChecks } from '../src/c-check/browser-audit.mjs';
import { runtime } from '../src/c-page-runtime.mjs';

// issue #236 / 任务跟进：play-video 是 D08 支持的实测动作。
// 有地址——点击后热区原位插入 controls+playsInline 播放器，src 与 config.videos 一致，
// 再点触发暂停/续播且不重复插入；地址 null——出现「待公布」提示、不跳外链、不插空播放器。

const VIDEO_URL = 'http://127.0.0.1:43219/assets/pv.mp4';

function harnessPage(actionKey, videos) {
  const config = {
    language: 'zh-CN',
    bindings: {},
    actions: { 'hot-pv': { type: 'play-video', key: actionKey, targets: [] } },
    videos,
    components: {},
  };
  const html = '<!doctype html><html><head><meta charset="utf-8"></head><body>'
    + '<main class="stage" data-stage><div data-device="pc">'
    + '<section id="sec-aaaabbbbccccdddd" data-screen="1" tabindex="-1">'
    + '<button id="hot-pv" type="button" data-action aria-label="视频播放区域"'
    + ' style="position:absolute;left:20px;top:20px;width:200px;height:120px">播放</button>'
    + '</section></div></main>'
    + '<output class="status" id="site-status" role="status" aria-live="polite"></output>'
    + '<script>window.OnePageConfig=' + JSON.stringify(config) + ';window.c3Opened=[];('
    + runtime.toString() + ')();</script></body></html>';
  return { html, config };
}

async function auditFixture(page, config) {
  const findings = [];
  const add = (check, id, ok, detail) => findings.push({ check, id, ok, detail });
  const meta = {
    nodes: [
      { domId: 'sec-aaaabbbbccccdddd', nodeId: '10:2', end: 'pc', role: 'sec' },
      { domId: 'hot-pv', nodeId: '10:9', end: 'pc', module: '10:2' },
    ],
    tabBindings: [],
    obligations: null,
  };
  await interactionChecks(page, meta, 'pc', meta.nodes[0], config, add);
  return findings;
}

async function serve(page, html) {
  await page.route('http://127.0.0.1:43219/', (route) => route.fulfill({ contentType: 'text/html', body: html }));
  await page.route(VIDEO_URL, (route) => route.fulfill({ contentType: 'video/mp4', body: Buffer.alloc(64) }));
  await page.goto('http://127.0.0.1:43219/');
}

test('D08 play-video：有地址时点击在热区原位插入播放器、再点暂停/续播不重复插入',
  { skip: process.env.ONEPAGE_C3_BROWSER !== '1' }, async () => {
    const { browser } = await launchChromium();
    try {
      const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
      const { html, config } = harnessPage('pv', { pv: { url: VIDEO_URL } });
      await serve(page, html);
      const findings = await auditFixture(page, config);
      const hit = findings.find((row) => row.id.includes('video-inline'));
      assert.ok(hit, '应有 video-inline 审计记录：' + JSON.stringify(findings.map((f) => f.id)));
      assert.equal(hit.ok, true, JSON.stringify(hit.detail));
      assert.equal(hit.detail.inserted, 1, '点击后热区内恰好一个播放器');
      assert.equal(hit.detail.controls, true);
      assert.equal(hit.detail.playsInline, true);
      assert.equal(hit.detail.srcMatches, true, 'src 与 config.videos 一致');
      assert.equal(hit.detail.duplicateAfterSecond, 1, '再点不重复插入');
      assert.equal(hit.detail.toggled, true, '再点触发暂停/续播动作');
    } finally { await browser.close(); }
  });

test('D08 play-video：地址为 null 时出现「待公布」提示、不跳外链、不插空播放器',
  { skip: process.env.ONEPAGE_C3_BROWSER !== '1' }, async () => {
    const { browser } = await launchChromium();
    try {
      const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
      const { html, config } = harnessPage('pv', { pv: { url: null } });
      await serve(page, html);
      const findings = await auditFixture(page, config);
      const hit = findings.find((row) => row.id.includes('video-pending'));
      assert.ok(hit, '应有 video-pending 审计记录：' + JSON.stringify(findings.map((f) => f.id)));
      assert.equal(hit.ok, true, JSON.stringify(hit.detail));
      assert.equal(hit.detail.inserted, 0, '不插入播放器');
      assert.equal(hit.detail.status.includes('待公布'), true, '提示出现「待公布」：' + hit.detail.status);
      assert.equal(hit.detail.externalLinks, 0, '不跳外链');
    } finally { await browser.close(); }
  });

test('D08 play-video：key 缺失/未配置 videos 同样按待公布处理',
  { skip: process.env.ONEPAGE_C3_BROWSER !== '1' }, async () => {
    const { browser } = await launchChromium();
    try {
      const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
      const { html, config } = harnessPage(undefined, undefined);
      await serve(page, html);
      const findings = await auditFixture(page, config);
      const hit = findings.find((row) => row.id.includes('video-pending'));
      assert.ok(hit, '应有 video-pending 审计记录：' + JSON.stringify(findings.map((f) => f.id)));
      assert.equal(hit.ok, true, JSON.stringify(hit.detail));
      assert.equal(hit.detail.status.includes('待公布'), true, '提示是本地化「待公布」而非 true：' + hit.detail.status);
    } finally { await browser.close(); }
  });
