import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { browserCaseMs } from './browser-test-budget.mjs';
import { skipWithoutPlaywright } from './helpers/env.mjs';
import { inspectRound, previewShellFiles, renderWorkerTemplate } from '../src/xdsite/build-preview-site.mjs';
import { sha256Hex } from '../src/canonical.mjs';
import { byteDigest } from '../src/handoff-check.mjs';

const FP = 'c'.repeat(64);

function makeMemoryKv() {
  const store = new Map();
  return {
    async get(key, options) {
      if (!store.has(key)) return null;
      const raw = store.get(key);
      return options?.type === 'json' ? JSON.parse(raw) : raw;
    },
    async put(key, value, options) {
      store.set(key, options?.type === 'json' ? JSON.stringify(value) : String(value));
    },
    async list({ prefix = '', limit = 100, cursor } = {}) {
      const names = [...store.keys()].filter((name) => name.startsWith(prefix)).sort();
      const start = cursor ? Number(cursor) : 0;
      const slice = names.slice(start, start + limit);
      const next = start + slice.length;
      const complete = next >= names.length;
      return {
        keys: slice.map((name) => ({ name })),
        list_complete: complete,
        ...(complete ? {} : { cursor: String(next) }),
      };
    },
  };
}

async function loadRenderedWorkerModule(t) {
  const dir = mkdtempSync(join(tmpdir(), 'xdsite-295-nav-worker-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const shell = previewShellFiles({
    entry: 'cn.html',
    language: 'cn',
    fingerprint: FP,
    siteRound: 1,
    nodes: [],
    cases: [],
    states: [],
  }, []);
  const file = join(dir, 'worker.mjs');
  writeFileSync(file, renderWorkerTemplate(shell.keys()));
  return await import(pathToFileURL(file).href + '?nav=' + Date.now());
}

test('导航专项 Chromium：点开弹窗标注、顶层图钉、关弹窗切端/切语言后跳回恢复原端语言弹窗并高亮、解决去钉', { skip: skipWithoutPlaywright(), timeout: browserCaseMs }, async (t) => {
  const mod = await loadRenderedWorkerModule(t);
  const kv = makeMemoryKv();
  const worker = mod.createWorker({
    getSdk: async () => ({
      getCurrentUser: () => ({ id: 'nav-u1', name: '导航测试' }),
      createRuntime: () => ({ kv }),
    }),
  });
  const config = {
    entry: 'cn.html',
    language: 'cn',
    languages: ['cn', 'en'],
    guide: {
      cn: { missingTranslations: [], missingImages: [], adjustments: [], translationWarnings: [] },
      en: { missingTranslations: [], missingImages: [], adjustments: [], translationWarnings: [] },
    },
    fingerprint: FP,
    siteRound: 1,
    commentApi: '/api/qa-comments',
    commentPageId: 'onepage-nav-295-r1',
    nodes: [
      { end: 'pc', role: 'sec', domId: 'sec-1-pc', nodeId: '1:1', module: '1:1' },
      { end: 'pc', role: 'text', domId: 'page-title', nodeId: '1:2', module: '1:1' },
      { end: 'pc', role: 'text', domId: 'modal-inner', nodeId: '1:3', module: '1:1' },
      { end: 'mobile', role: 'sec', domId: 'sec-1-m', nodeId: '2:1', module: '2:1' },
      { end: 'mobile', role: 'btn', domId: 'm-cta', nodeId: '2:2', module: '2:1' },
    ],
    cases: [
      { screen: 'sec-1-pc', caseId: 'c1', evidenceType: 'static', selectedTabs: [] },
      { screen: 'sec-1-m', caseId: 'c2', evidenceType: 'static', selectedTabs: [] },
    ],
    states: [{ id: 'real', label: '真实配置' }],
  };
  const makeHtml = (lang) => `<!doctype html><html lang="${lang === 'en' ? 'en' : 'zh-CN'}"><head><meta charset="utf-8"><style>
    html,body{margin:0;height:100%;font-family:sans-serif}
    [data-device="mobile"]{display:none}
    @media (max-width:1024px){[data-device="pc"]{display:none}[data-device="mobile"]{display:block}}
    [data-screen]{display:none;width:100vw;min-height:100vh;padding:40px;box-sizing:border-box}
    [data-screen].is-current{display:block}
    #page-title,#m-cta{display:inline-block;padding:12px 24px;background:#334155;color:#fff}
    [data-overlay]{position:fixed;inset:80px;background:rgba(0,0,0,.85);color:#fff;padding:28px;z-index:30}
    #modal-inner{display:inline-block;padding:16px 24px;background:#2563eb;color:#fff}
    [hidden]{display:none!important}
  </style></head><body>
    <div data-device="pc">
      <section id="sec-1-pc" class="is-current" data-screen="1">
        <div id="page-title">${lang === 'en' ? 'Title EN' : '主标题'}</div>
        <button id="open-modal" type="button" data-action="open-modal">${lang === 'en' ? 'Open Modal' : '打开弹窗'}</button>
        <div id="modal-info" data-overlay hidden>
          <div id="modal-inner">${lang === 'en' ? 'Modal Detail' : '弹窗详情文案'}</div>
        </div>
      </section>
    </div>
    <div data-device="mobile">
      <section id="sec-1-m" class="is-current" data-screen="1">
        <button id="m-cta" type="button">${lang === 'en' ? 'Mobile CTA' : '移动端按钮'}</button>
      </section>
    </div>
    <script>
      window.OnePageConfig = { actions: { 'open-modal': { type: 'open-modal', targets: ['modal-info'] } } };
      document.getElementById('open-modal').addEventListener('click', () => { document.getElementById('modal-info').hidden = false; });
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') document.getElementById('modal-info').hidden = true;
      });
    </script>
  </body></html>`;

  const files = new Map([...previewShellFiles(config, [])].map(([name, data]) => ['/qa-preview/' + name, data]));
  files.set('/product/cn.html', Buffer.from(makeHtml('cn')));
  files.set('/product/en.html', Buffer.from(makeHtml('en')));
  const types = { html: 'text/html', css: 'text/css', mjs: 'text/javascript', js: 'text/javascript', json: 'application/json' };
  const ASSETS = {
    fetch(request) {
      const path = new URL(request.url).pathname;
      if (!files.has(path)) return new Response(null, { status: 404 });
      return new Response(files.get(path), { headers: { 'Content-Type': types[path.split('.').at(-1)] || 'application/octet-stream' } });
    },
  };
  const server = createServer(async (request, response) => {
    try {
      const url = 'http://127.0.0.1:' + server.address().port + request.url;
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const result = await worker.fetch(new Request(url, {
        method: request.method,
        headers: request.headers,
        ...(['GET', 'HEAD'].includes(request.method) ? {} : { body: Buffer.concat(chunks) }),
      }), { ASSETS });
      response.writeHead(result.status, Object.fromEntries(result.headers)).end(Buffer.from(await result.arrayBuffer()));
    } catch {
      response.writeHead(500).end();
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  let browser;
  try {
    ({ browser } = await launchChromium());
    const page = await browser.newPage({ viewport: { width: 1450, height: 900 } });
    const errors = [];
    page.on('pageerror', (err) => errors.push(String(err)));

    await page.goto(origin + '/qa-preview/?v=' + FP.slice(0, 12));
    await page.locator('#product[data-locale-state=ready]').waitFor({ timeout: 20000 });

    // 1. 实际点开弹窗并断言弹窗可见
    await page.frameLocator('#product').locator('#open-modal').click();
    await page.frameLocator('#product').locator('#modal-info:not([hidden])').waitFor({ timeout: 5000 });

    // 2. 点选弹窗内 #modal-inner 并标注，检查弹窗蓝框与顶层图钉编号 1
    await page.locator('#locate').click();
    const innerBox = await page.frameLocator('#product').locator('#modal-inner').boundingBox();
    await page.mouse.move(innerBox.x + innerBox.width / 2, innerBox.y + innerBox.height / 2);
    await page.locator('.qa-hover-box.is-modal-box').waitFor({ timeout: 5000 });
    assert.match(await page.locator('.qa-hover-tag').textContent(), /modal-inner/);
    await page.mouse.click(innerBox.x + innerBox.width / 2, innerBox.y + innerBox.height / 2);
    await page.locator('#comment').fill('弹窗细节标注');
    await page.locator('#comments button[type=submit]').click();
    await page.locator('.qc-pin.is-modal-pin').waitFor({ timeout: 5000 });
    assert.equal(await page.locator('.qc-pin.is-modal-pin').textContent(), '1');

    // 3. 关闭弹窗，断言顶层弹窗图钉自动隐藏
    await page.keyboard.press('Escape');
    await page.frameLocator('#product').locator('#modal-info[hidden]').waitFor({ state: 'attached', timeout: 5000 });
    await page.waitForFunction(() => document.querySelectorAll('.qc-pin.is-modal-pin').length === 0, null, { timeout: 5000 });

    // 4. 切换语言到 en 并切换端别到 mobile
    await page.locator('#languages').selectOption('en');
    await page.locator('#product[data-locale-state=ready]').waitFor({ timeout: 10000 });
    await page.locator('[data-device-group="iPhone"]').click();
    await page.frameLocator('#product').locator('#sec-1-m.is-current').waitFor({ timeout: 5000 });
    assert.equal(await page.locator('[data-device-group="iPhone"]').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('#languages').inputValue(), 'en');

    // 5. 点击评论条目 -> 断言恢复 PC 端 + cn 语言 + 打开弹窗 + 高亮 + 顶层弹窗图钉
    await page.locator('#toggle-comments').click();
    await page.locator('#notes li').first().locator('.qc-note-jump').click();
    await page.waitForFunction(() => document.getElementById('languages')?.value === 'cn', null, { timeout: 10000 });
    await page.locator('#product[data-locale-state=ready]').waitFor({ timeout: 10000 });
    assert.equal(await page.locator('[data-device-group="PC"]').getAttribute('aria-pressed'), 'true');
    await page.frameLocator('#product').locator('#modal-info:not([hidden])').waitFor({ timeout: 5000 });
    await page.locator('.qc-jump-highlight').waitFor({ timeout: 5000 });
    await page.locator('.qc-pin.is-modal-pin').waitFor({ timeout: 5000 });

    // 6. 解决该评论 -> 断言不占编号、顶层弹窗图钉消失
    await page.locator('#notes li').first().locator('.qc-note-resolve').click();
    assert.equal(await page.locator('.qc-pin.is-modal-pin').count(), 0);
    assert.equal(await page.locator('#notes li').first().locator('.qc-note-num').textContent(), '已解决');
    assert.equal(errors.length, 0, '无未捕获异常：' + errors.join(' | '));
  } finally {
    try { await browser?.close(); } finally { await new Promise((resolve) => server.close(resolve)); }
  }
});

test('产包契约与篡改拒绝：开启 commentApi、隔离 commentPageId，篡改 worker-template.js 或壳文件必拒', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'xdsite-295-nav-pack-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const roundDir = join(root, 'xdsite-deploy.r1');
  mkdirSync(join(roundDir, 'assets/product'), { recursive: true });
  mkdirSync(join(roundDir, 'assets/qa-preview'), { recursive: true });

  const html = Buffer.from('<!doctype html><html><body>nav-fixture</body></html>');
  writeFileSync(join(roundDir, 'assets/product/cn.html'), html);
  const htmlMeta = { bytes: html.length, sha256: byteDigest(html) };
  const binding = { project: 'fixture:1:9', languages: ['cn'], files: { 'page/cn.html': htmlMeta } };
  const fingerprint = sha256Hex(binding);

  const shell = previewShellFiles({
    entry: 'cn.html',
    language: 'cn',
    fingerprint,
    siteRound: 1,
    nodes: [],
    cases: [],
    states: [],
  }, []);
  const files = { 'assets/product/cn.html': htmlMeta };
  for (const [name, buf] of shell) {
    writeFileSync(join(roundDir, 'assets/qa-preview', name), buf);
    files['assets/qa-preview/' + name] = { bytes: buf.length, sha256: byteDigest(buf) };
  }
  const workerBuf = renderWorkerTemplate(shell.keys());
  writeFileSync(join(roundDir, 'worker-template.js'), workerBuf);
  files['worker-template.js'] = { bytes: workerBuf.length, sha256: byteDigest(workerBuf) };
  const manifest = { schema: 'onepage-xdsite-preview/v1', round: 1, binding, fingerprint, files };
  writeFileSync(join(roundDir, 'xdsite-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

  inspectRound(roundDir);
  const cfg = JSON.parse(readFileSync(join(roundDir, 'assets/qa-preview/config.json'), 'utf8'));
  assert.equal(cfg.commentApi, '/api/qa-comments');
  assert.equal(cfg.commentPageId, 'onepage-' + fingerprint.slice(0, 24) + '-r1');

  for (const rel of ['worker-template.js', 'assets/qa-preview/qa-chrome.mjs', 'assets/qa-preview/qa-comments.mjs']) {
    const clone = join(root, 'bad-' + rel.replace(/[^\w]/g, '_'), 'xdsite-deploy.r1');
    cpSync(roundDir, clone, { recursive: true });
    const target = join(clone, rel);
    const modified = Buffer.concat([readFileSync(target), Buffer.from('\n')]);
    writeFileSync(target, modified);
    // SHA-256 漂移拦截
    assert.throws(() => inspectRound(clone), /不一致|不符|漂移/);
    // 伪造 manifest 同步 SHA-256 后仍被确定性模板核验拦截
    const forged = structuredClone(manifest);
    forged.files[rel] = { bytes: modified.length, sha256: byteDigest(modified) };
    writeFileSync(join(clone, 'xdsite-manifest.json'), JSON.stringify(forged, null, 2) + '\n');
    assert.throws(() => inspectRound(clone), /不一致|不符|漂移/);
  }
});
