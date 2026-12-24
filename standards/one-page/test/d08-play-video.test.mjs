import assert from 'node:assert/strict';
import { test } from 'node:test';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { interactionChecks } from '../src/c-check/browser-audit.mjs';
import { runtime } from '../src/c-page-runtime.mjs';

// issue #236 / 任务跟进：play-video 是 D08 支持的实测动作。
// 有地址——点击后热区原位插入 controls+playsInline 播放器，src 与 config.videos 一致，
// 再点触发暂停/续播且不重复插入；地址 null——出现「待公布」提示、不跳外链、不插空播放器。

const VIDEO_URL = 'http://127.0.0.1:43219/assets/pv.webm';

// 合成可播放无声 WebM（canvas.captureStream + MediaRecorder）；替代不可播放的 64 字节占位。
async function createLocalPlayableVideo(browser) {
  const page = await browser.newPage();
  try {
    await page.setContent('<!doctype html><canvas id="media-canvas" width="64" height="64"></canvas>');
    const recorded = await page.evaluate(async () => {
      const canvas = document.getElementById('media-canvas');
      const ctx = canvas.getContext('2d');
      let tick = 0;
      const draw = () => {
        ctx.fillStyle = tick % 2 === 0 ? '#00ff00' : '#00ffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        tick += 1;
      };
      draw();
      const stream = canvas.captureStream(15);
      const mime = ['video/webm;codecs=vp8', 'video/webm;codecs=vp9', 'video/webm']
        .find((type) => MediaRecorder.isTypeSupported(type));
      if (!mime) throw new Error('MediaRecorder 不支持本地 webm 生成');
      const chunks = [];
      const recorder = new MediaRecorder(stream, { mimeType: mime });
      recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
      const stopped = new Promise((resolve) => { recorder.onstop = resolve; });
      recorder.start(100);
      const timer = setInterval(draw, 60);
      await new Promise((resolve) => setTimeout(resolve, 2600));
      clearInterval(timer);
      recorder.stop();
      await stopped;
      stream.getTracks().forEach((track) => track.stop());
      const bytes = new Uint8Array(await new Blob(chunks, { type: 'video/webm' }).arrayBuffer());
      let binary = '';
      for (let offset = 0; offset < bytes.length; offset += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
      }
      return { base64: btoa(binary), mime: 'video/webm', size: bytes.length };
    });
    return { bytes: Buffer.from(recorded.base64, 'base64'), mime: recorded.mime, size: recorded.size };
  } finally { await page.close(); }
}

function harnessPage(actionKey, videos) {
  const config = {
    language: 'zh-CN',
    bindings: {},
    actions: { 'hot-pv': { type: 'play-video', key: actionKey, targets: [] } },
    videos,
    components: {},
  };
  const html = '<!doctype html><html><head><meta charset="utf-8"><style>'
    + 'button{margin:0;padding:0;border:0;background:none;color:inherit;font:inherit;cursor:pointer}'
    + '[data-video-inline]{position:absolute;inset:0;z-index:2;background:#000}'
    + '[data-video-inline] video{width:100%;height:100%;object-fit:contain;display:block}'
    + '</style></head><body>'
    + '<main class="stage" data-stage><div data-device="pc">'
    + '<section id="sec-aaaabbbbccccdddd" data-screen="1" tabindex="-1" style="position:relative;width:800px;height:600px">'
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

async function serve(page, html, video) {
  await page.route('http://127.0.0.1:43219/', (route) => route.fulfill({ contentType: 'text/html', body: html }));
  await page.route(VIDEO_URL, (route) => video
    ? route.fulfill({ status: 200, contentType: video.mime, body: video.bytes })
    : route.abort());
  await page.goto('http://127.0.0.1:43219/');
}

test('D08 play-video：有地址时点击在热区原位插入播放器、再点暂停/续播不重复插入',
  { skip: process.env.ONEPAGE_C3_BROWSER !== '1' }, async () => {
    const { browser } = await launchChromium(null, { args: ['--disable-gpu'] });
    try {
      const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
      const { html, config } = harnessPage('pv', { pv: { url: VIDEO_URL } });
      const video = await createLocalPlayableVideo(browser);
      await serve(page, html, video);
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
    const { browser } = await launchChromium(null, { args: ['--disable-gpu'] });
    try {
      const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
      const { html, config } = harnessPage('pv', { pv: { url: null } });
      await serve(page, html, null);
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
    const { browser } = await launchChromium(null, { args: ['--disable-gpu'] });
    try {
      const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
      const { html, config } = harnessPage(undefined, undefined);
      await serve(page, html, null);
      const findings = await auditFixture(page, config);
      const hit = findings.find((row) => row.id.includes('video-pending'));
      assert.ok(hit, '应有 video-pending 审计记录：' + JSON.stringify(findings.map((f) => f.id)));
      assert.equal(hit.ok, true, JSON.stringify(hit.detail));
      assert.equal(hit.detail.status.includes('待公布'), true, '提示是本地化「待公布」而非 true：' + hit.detail.status);
    } finally { await browser.close(); }
  });

test('issue #243：播放器插入落在 hot 框内（inset:0 覆盖），视频框 svg 在底层',
  { skip: process.env.ONEPAGE_C3_BROWSER !== '1' }, async () => {
    const { browser } = await launchChromium(null, { args: ['--disable-gpu'] });
    try {
      const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
      // 热区带 rect-art 视频框（灰底白描边，与真稿 #303030 同构）
      const config = {
        language: 'zh-CN',
        bindings: {},
        actions: { 'hot-pv': { type: 'play-video', key: 'pv', targets: [] } },
        videos: { pv: { url: VIDEO_URL } },
        components: {},
      };
      const html = '<!doctype html><html><head><meta charset="utf-8"><style>'
        + '[data-video-inline]{position:absolute;inset:0;z-index:2;background:#000}'
        + '[data-video-inline] video{width:100%;height:100%;object-fit:contain;display:block}'
        + 'button{margin:0;padding:0;border:0;background:none}'
        + '</style></head><body>'
        + '<main class="stage" data-stage><div data-device="pc">'
        + '<section id="sec-aaaabbbbccccdddd" data-screen="1" tabindex="-1">'
        + '<button id="hot-pv" type="button" data-action aria-label="视频播放区域"'
        + ' style="position:absolute;left:20px;top:20px;width:200px;height:120px">'
        + '<svg class="art rect-art" aria-hidden="true" viewBox="0 0 640 360" style="position:absolute;inset:0;width:100%;height:100%">'
        + '<rect width="640" height="360" fill="rgba(48,48,48,1)" stroke="rgba(255,255,255,1)" stroke-width="2"/></svg>'
        + '<span class="sr-only">视频播放区域</span></button>'
        + '</section></div></main>'
        + '<output class="status" id="site-status" role="status" aria-live="polite"></output>'
        + '<script>window.OnePageConfig=' + JSON.stringify(config) + ';window.c3Opened=[];('
        + runtime.toString() + ')();</script></body></html>';
      const video = await createLocalPlayableVideo(browser);
      await serve(page, html, video);
      // 点击前：视频框可见，没有播放器
      const before = await page.evaluate(() => {
        const button = document.getElementById('hot-pv');
        const art = button.querySelector('svg.rect-art');
        const box = art?.getBoundingClientRect();
        const hostBox = button.getBoundingClientRect();
        return {
          artVisible: Boolean(art && box.width >= hostBox.width - 1 && box.height >= hostBox.height - 1),
          fill: art?.querySelector('rect')?.getAttribute('fill') ?? null,
          players: button.querySelectorAll('[data-video-inline]').length,
        };
      });
      assert.equal(before.artVisible, true, '点击前视频框 svg 覆盖热区');
      assert.equal(before.fill, 'rgba(48,48,48,1)', '灰底颜色照设计');
      assert.equal(before.players, 0);
      // 点击后：播放器插入 hot 按钮内、几何与框重合
      await page.mouse.click(120, 80);
      await page.waitForTimeout(200);
      const after = await page.evaluate(() => {
        const button = document.getElementById('hot-pv');
        const wrap = button.querySelector(':scope > [data-video-inline]');
        const hostBox = button.getBoundingClientRect();
        const wrapBox = wrap?.getBoundingClientRect();
        return {
          inside: Boolean(wrap),
          players: button.querySelectorAll('[data-video-inline]').length,
          aligned: Boolean(wrapBox && Math.abs(wrapBox.left - hostBox.left) <= 1 && Math.abs(wrapBox.top - hostBox.top) <= 1
            && Math.abs(wrapBox.width - hostBox.width) <= 1 && Math.abs(wrapBox.height - hostBox.height) <= 1),
          artStillThere: Boolean(button.querySelector('svg.rect-art')),
        };
      });
      assert.equal(after.inside, true, '播放器插入在 hot 按钮内部');
      assert.equal(after.players, 1);
      assert.equal(after.aligned, true, '播放器几何与视频框重合（框内播放）');
      assert.equal(after.artStillThere, true, '视频框 svg 不被移除');
    } finally { await browser.close(); }
  });
