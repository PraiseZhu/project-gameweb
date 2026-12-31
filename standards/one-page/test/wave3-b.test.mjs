import assert from 'node:assert/strict';
import { combineSkip, ensureTmpDir, skipWithoutLocalFixtures, skipWithoutPlaywright } from './helpers/env.mjs';
import test from 'node:test';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
import { adapterSource, compactContract, validateDraft } from '../src/debug-data.mjs';
import { servePreview, startPreview } from '../src/d-preview.mjs';
import { previewShellFiles } from '../src/xdsite/build-preview-site.mjs';
import worker from '../xdsite/worker-template.js';
import { createServer } from 'node:http';
import { assembleDist } from '../src/g-package/assemble-dist.mjs';
import { fileHashes } from '../src/e-multilang/e-check.mjs';
import { packZip } from '../src/h-freeze/zip-pack.mjs';
import { verifyZip } from '../src/h-freeze/zip-verify.mjs';
import { triageComments } from '../src/xdsite/comment-triage.mjs';
import { designInstruction } from '../src/d-accept.mjs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';

const fingerprint = 'a'.repeat(64);
const contract = compactContract({
  fields: [
    { path:'featuredPlayers', bindingKind:'list', target:'list', valueTypes:['array'] },
    { path:'featuredPlayers.*.name', bindingKind:'field', target:'text', valueTypes:['string','number'] },
    { path:'featuredPlayers.*.score', bindingKind:'field', target:'text', valueTypes:['number','string'] },
    { path:'qualifiers.asia.groups', bindingKind:'slots', target:'slots', valueTypes:['array'] },
    { path:'videos', bindingKind:'list', target:'list', valueTypes:['array'] },
    { path:'videos.*.link', bindingKind:'field', target:'link', valueTypes:['string'] },
  ],
}, { obligations:[
  { status:'determined', kind:'external-link', contract:{ key:'site' }, evidence:{ social:false } },
  { status:'determined', kind:'video-link', contract:{ path:'link' }, evidence:{} },
]});

test('调试契约拒绝未声明外链、非法协议，并保留 0、false 与 null', () => {
  const baseline = { featuredPlayers:[{ name:'01', score:1, visible:false }], videos:[{ title:'A', link:'' }] };
  const draft = { base:'sample-0', items:{ featuredPlayers:[{ name:'73', score:0 }] }, links:{ site:'https://example.test/go' } };
  const good = validateDraft(contract, draft, baseline);
  assert.equal(good.ok, true);
  assert.equal(good.data.featuredPlayers[0].score, 0);
  assert.equal(good.data.featuredPlayers[0].visible, false);
  assert.equal(validateDraft(contract, { base:'sample-0', values:{ 'featuredPlayers.*.name':null } }, baseline).ok, true);
  assert.equal(validateDraft(contract, { ...draft, links:{ unknown:'https://example.test' } }, baseline).ok, false);
  assert.equal(validateDraft(contract, { ...draft, links:{ site:'javascript:alert(1)' } }, baseline).ok, false);
  assert.equal(validateDraft(contract, { base:'sample-0', data:{ featuredPlayers:[{ name:'01', score:{ bad:true } }] } }, baseline).ok, false);
  assert.equal(validateDraft(contract, { base:'sample-0', values:{ 'videos.*.link':27 } }, baseline).ok, false);
  assert.equal(validateDraft(contract, { base:'sample-0', values:{ videos:[{ url:27 }] } }, baseline).ok, false);
  assert.equal(validateDraft(contract, { base:'sample-0', items:{ videos:[{ link:27 }] } }, baseline).ok, false);
  const legacy = { featuredPlayers:[{ name:'01', score:{ legacy:true } }], videos:[{ link:'' }] };
  const kept = validateDraft(contract, { base:'sample-0', data:legacy }, legacy);
  assert.equal(kept.ok, false);
  assert.equal(legacy.featuredPlayers[0].score.legacy, true);
  assert.equal(validateDraft({ fields:[], links:[] }, { base:'sample-0' }, {}).ok, false);
  const workerSource = readFileSync(new URL('../xdsite/worker-template.js', import.meta.url), 'utf8');
  assert.match(workerSource, /function validateDraft\(contract, draft, baseline = \{\}\)/);
  assert.match(workerSource, /field\.target === 'link'\) return typeof value === 'string'/);
  assert.match(workerSource, /\['list', 'slots', 'object'\]\.includes\(field\.kind\)/);
  assert.equal(adapterSource(contract, fingerprint).includes('eval('), false);
});

test('designInstruction 成对放行合法请求并拒绝调试摘要', () => {
  const hex = (char) => char.repeat(64);
  const binding = { pageVersion:hex('a'), checkVersion:hex('b'), checkDigest:hex('c'), scopeVersion:hex('d') };
  const accepted = { fingerprint:hex('e'), binding, report:{ pixels:[] }, page:{ scopeVersion:binding.scopeVersion, tabBindings:[],
    nodes:[{ domId:'art', end:'pc', module:'1', nodeId:'1', role:'img', asset:{}, ancestors:[], designBox:{ x:0, y:0, w:10, h:10 } }] } };
  const request = { target:{ end:'pc', module:'1', nodeId:'1', domId:'art' }, property:'opacity', value:0.55, fingerprint:accepted.fingerprint };
  assert.equal(designInstruction(accepted, request).value, 0.55);
  for (const debugDraftDigest of ['5a7c43bf', '', null]) {
    assert.throws(() => designInstruction(accepted, { ...request, debugDraftDigest }), /调试意见/);
  }
});

test('调试评论不进入正式分诊', async () => {
  const { mkdirSync } = await import('node:fs');
  const round = { manifestSha256:fingerprint, roundDir:mkdtempSync(join(tmpdir(),'w3b-')), manifest:{ round:1, fingerprint, binding:{ languages:['cn'] } } };
  mkdirSync(join(round.roundDir,'assets/qa-preview'),{ recursive:true });
  writeFileSync(join(round.roundDir,'assets/qa-preview/config.json'), JSON.stringify({ language:'cn', nodes:[], cases:[] }));
  const normal = { commentId:'normal', version:1, lang:'cn', end:null, screen:null, text:'正式意见' };
  const debug = { ...normal, commentId:'debug', text:'调试意见', debugDraftDigest:'abc12345' };
  const triage = triageComments({ round, batches:[{ schema:'onepage-xdsite-comments/v1', version:1, fingerprint, comments:[normal, debug] }] });
  assert.deepEqual(triage.comments.map((row) => row.commentId), ['normal']);
  rmSync(round.roundDir, { recursive:true, force:true });
});

function binding() {
  return { language:'cn', fingerprint, pageVersion:'p', checkVersion:'c', checkDigest:'d', scopeVersion:'s', stage:'C3',
    files:{ 'page/cn.html':{ bytes:0, sha256:'' }, 'page/js/config.js':{ bytes:0, sha256:'' } } };
}

test('d-preview 调试路由只读且不改 real/sample', async () => {
  const root = mkdtempSync(join(tmpdir(),'w3b-preview-'));
  const page = join(root,'page');
  const html = '<!doctype html><html data-data-state="unpublished"><body><main data-device="pc"><section id="s" class="is-current" data-screen="1"></section></main></body></html>';
  const config = 'window.OnePageConfig = ' + JSON.stringify({ language:'zh-CN', links:{ site:null }, languageUrls:{}, social:{}, dataUrl:null, bindings:{}, actions:{} }) + ';';
  const { mkdirSync } = await import('node:fs');
  mkdirSync(join(page,'js'),{ recursive:true });
  writeFileSync(join(page,'cn.html'), html);
  writeFileSync(join(page,'js/config.js'), config);
  const files = { 'page/cn.html':{ bytes:Buffer.byteLength(html), sha256:'' }, 'page/js/config.js':{ bytes:Buffer.byteLength(config), sha256:'' } };
  const { createHash } = await import('node:crypto');
  for (const [key, value] of Object.entries(files)) value.sha256 = createHash('sha256').update(readFileSync(join(root,key))).digest('hex');
  const accepted = { binding:{ ...binding(), files }, page:{ b3:{ version:'b3', digest:'x' }, scopeVersion:'s', nodes:[{ end:'pc', role:'sec', domId:'s', nodeId:'1', module:'1' }], tabBindings:[] }, fingerprint, localeReview:{} };
  const preview = await servePreview({ pagePack:root }, accepted);
  const debugPreview = await servePreview({ pagePack:root, debugContract:contract }, accepted);
  try {
    const origin = new URL(preview.url).origin;
    assert.equal((await fetch(origin + '/product/debug/__data__')).status, 404);
    assert.equal((await fetch(origin + '/product/debug/cn.html', { method:'POST' })).status, 405);
    const debugOrigin = new URL(debugPreview.url).origin;
    const script = await fetch(debugOrigin + '/product/debug/js/config.js');
    assert.equal(script.headers.get('cache-control'), 'no-store');
    assert.match(script.headers.get('content-security-policy'), /frame-ancestors 'self'/);
    assert.match(await script.text(), /onepage-debug/);
    assert.equal(await (await fetch(origin + '/product/real/js/config.js')).text(), config);
    const info = await (await fetch(origin + '/qa-preview/config.json')).json();
    assert.equal(info.dataContract, null);
    assert.match(await (await fetch(new URL(debugPreview.url).origin + '/qa-preview/config.json')).text(), /featuredPlayers/);
  } finally { await preview.close(); await debugPreview.close(); rmSync(root,{ recursive:true, force:true }); }
});

test('xdsite Worker 调试脚本同源读取且 real/sample 字节不变', async () => {
  const samples = [{ testData:true, state:'success', data:{ featuredPlayers:[{ name:'01', score:1 }] } }];
  const config = 'window.OnePageConfig = {"links":{"site":null},"dataUrl":null};';
  const qaConfig = JSON.stringify({ dataContract:contract, fingerprint });
  const ASSETS = { fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === '/qa-preview/samples.json') return Response.json(samples);
    if (path === '/qa-preview/config.json') return new Response(qaConfig);
    if (path === '/product/js/config.js') return new Response(config,{ headers:{ 'Content-Type':'text/javascript' } });
    return new Response(null,{ status:404 });
  } };
  const get = (path, method='GET') => worker.fetch(new Request('https://preview.example' + path,{ method }),{ ASSETS });
  assert.equal((await get('/product/debug/__data__')).status, 404);
  assert.equal((await get('/product/debug/js/config.js','POST')).status, 405);
  assert.match(await (await get('/product/debug/js/config.js')).text(), /onepage-debug/);
  assert.equal(await (await get('/product/real/js/config.js')).text(), config);
  assert.match(await (await get('/product/sample-0/js/config.js')).text(), /sample-0\/__data__/);
  assert.equal((await get('/product/debug/js/config.js?x=1')).status, 404);
});

test('Chromium 调试抽屉改行、改外链、重置且不污染分享', { skip: skipWithoutPlaywright() }, async () => {
  const root = mkdtempSync(join(tmpdir(),'w3b-browser-'));
  const { mkdirSync } = await import('node:fs');
  const { createHash } = await import('node:crypto');
  mkdirSync(join(root,'page/js'),{ recursive:true });
  const html = '<!doctype html><html><body><div data-device="pc"><section id="s" class="is-current" data-screen="1"><output id="name"></output><output id="score"></output></section><section id="s2" data-screen="2"><button id="tab2" type="button" data-tab-group="tabs" data-content-key="second">页签</button><div id="carousel" data-carousel="pager"><div id="item-a" data-carousel-item data-item-key="a">A</div><div id="item-b" data-carousel-item data-item-key="b" hidden>B</div></div><button id="page2" type="button" data-carousel-page="1" data-carousel-target="carousel">第二页</button></section></div><script src="js/config.js"></script><script src="js/main.js" defer></script></body></html>';
  const runtime = '(()=>{const config=window.OnePageConfig;function show(id){for (const section of document.querySelectorAll("[data-screen]")){const on=section.id===id;section.hidden=!on;section.classList.toggle("is-current",on)}}document.addEventListener("keydown",(event)=>{if(event.key==="PageDown")show("s2");if(event.key==="PageUp")show("s")});document.getElementById("tab2").onclick=()=>document.getElementById("tab2").setAttribute("aria-selected","true");document.getElementById("page2").onclick=()=>{document.getElementById("item-a").hidden=true;document.getElementById("item-b").hidden=false};document.documentElement.dataset.dataState=config.dataUrl?"loading":"unpublished";if(!config.dataUrl)return;fetch(config.dataUrl).then(response=>response.json()).then(data=>{document.getElementById("name").textContent=data.featuredPlayers[0].name;document.getElementById("score").textContent=String(data.featuredPlayers[0].score);document.documentElement.dataset.dataState="ready"})})();';
  const config = 'window.OnePageConfig = {"language":"zh-CN","links":{"site":null},"languageUrls":{},"social":{},"dataUrl":null,"bindings":{"carousel":{"pagination":{"panels":["item-a","item-b"],"perPage":1}}},"actions":{}};';
  writeFileSync(join(root,'page/cn.html'),html);
  writeFileSync(join(root,'page/js/main.js'),runtime);
  writeFileSync(join(root,'page/js/config.js'),config);
  const files = Object.fromEntries(['cn.html','js/main.js','js/config.js'].map((path) => {
    const bytes = readFileSync(join(root,'page',path));
    return ['page/' + path,{ bytes:bytes.length, sha256:createHash('sha256').update(bytes).digest('hex') }];
  }));
  const accepted = { binding:{ ...binding(), files }, page:{ b3:{ version:'b3', digest:'x' }, scopeVersion:'s', nodes:[{ end:'pc', role:'sec', domId:'s', nodeId:'1', module:'1' },{ end:'pc', role:'sec', domId:'s2', nodeId:'2', module:'2' },{ end:'pc', role:'tab', domId:'tab2', nodeId:'tab2', module:'2' }], tabBindings:[] }, fingerprint, localeReview:{} };
  const options = { pagePack:root, handoffPack:null };
  const preview = await servePreview({ pagePack:root, debugContract:contract, debugSamples:[{ id:'success-full', testData:true, state:'success', label:'满数据', data:{ featuredPlayers:[{ name:'01', score:1 }] } }] }, accepted);
  let browser;
  try {
    ({ browser } = await launchChromium());
    const page = await browser.newPage({ viewport:{ width:1440, height:900 }, permissions:['clipboard-read','clipboard-write'] });
    await page.goto(preview.url);
    await page.locator('#product[data-locale-state=ready]').waitFor();
    await page.locator('#more-trigger').click();
    assert.equal(await page.locator('#debug-data').isVisible(), true);
    await page.locator('#more-trigger').click();
    await page.locator('#states').selectOption('sample-0',{ force:true });
    await page.locator('#product[data-locale-state=ready]').waitFor();
    await page.locator('#more-trigger').click();
    await page.locator('#debug-data').click();
    await page.locator('#debug-panel[aria-hidden=false]').waitFor();
    await page.locator('[data-list-rows="featuredPlayers"] input').first().fill('73');
    const requests = [];
    page.on('request',(request) => requests.push(request.url()));
    await page.locator('#apply-debug').click();
    await page.waitForTimeout(1000);
    const frame = page.frames().find((item) => item.url().includes('/product/'));
    await page.frameLocator('#product').locator('#name',{ hasText:'73' }).waitFor();
    await page.locator('#product[data-locale-state=ready]').waitFor();
    await page.locator('#next').click();
    await page.frameLocator('#product').locator('#s2.is-current').waitFor();
    await page.frameLocator('#product').locator('#tab2').click();
    await page.frameLocator('#product').locator('#page2').click();
    await page.locator('#tile').click();
    await page.locator('#tile[aria-pressed="true"]').waitFor();
    await page.frameLocator('iframe >> nth=1').locator('#s2.is-current').waitFor();
    assert.match(await page.locator('#simulation').textContent(), /自定义调试数据/);
    await page.locator('#share').click();
    const shared = new URL(await page.evaluate(() => navigator.clipboard.readText()));
    const params = new URLSearchParams(shared.hash.slice(1));
    assert.equal(params.get('state'), 'sample-0');
    assert.equal(params.has('debug'), false);
    assert.equal(params.get('screen'), 's2');
    assert.equal(params.get('tab'), 'tab2');
    assert.equal(params.get('pages'), 'pager:1');
    assert.equal(params.get('tile'), '1');
    assert.equal(params.get('peerScreen'), 's2');
    const clean = await browser.newContext({ viewport:{ width:1600, height:900 } });
    await clean.addInitScript(() => {
      const original = Storage.prototype.getItem;
      let reads = 0;
      Storage.prototype.getItem = function(key) {
        if (String(key).startsWith('onepage-debug')) reads += 1;
        return original.call(this, key);
      };
      Object.defineProperty(window, '__debugReads', { get:() => reads });
    });
    const fresh = await clean.newPage();
    await fresh.goto(shared.href);
    await fresh.locator('#product[data-locale-state=ready]').waitFor();
    assert.match(fresh.frames().find((frame) => frame.url().includes('/product/')).url(), /\/product\/sample-0\//);
    for (const frame of ['#product', 'iframe >> nth=1']) {
      const view = fresh.frameLocator(frame);
      await view.locator('#s2.is-current').waitFor();
      assert.equal(await view.locator('#tab2').getAttribute('aria-selected'), 'true');
      assert.equal(await view.locator('#item-b').isVisible(), true);
    }
    assert.equal(await fresh.locator('#tile').getAttribute('aria-pressed'), 'true');
    assert.equal(await fresh.evaluate(() => window.__debugReads), 0);
    const sampleFrames = fresh.frames().filter((frame) => frame.url().includes('/product/sample-0/'));
    assert.equal(sampleFrames.length, 2);
    for (const frame of sampleFrames) assert.equal(await frame.evaluate(() => window.__debugReads), 0);
    await fresh.locator('#more-trigger').click();
    await fresh.locator('#debug-data').click();
    await fresh.locator('#debug-panel[aria-hidden=false]').waitFor();
    await fresh.locator('#apply-debug').click();
    await fresh.waitForFunction(() => [...document.querySelectorAll('iframe')].filter((frame) => frame.src.includes('/product/debug/')).length === 2);
    const debugFrames = fresh.frames().filter((frame) => frame.url().includes('/product/debug/'));
    assert.equal(debugFrames.length, 2);
    for (const frame of debugFrames) {
      await frame.waitForFunction(() => window.__debugReads > 0);
      assert.ok(await frame.evaluate(() => window.__debugReads) > 0);
    }
    await clean.close();
    assert.equal((await fetch(new URL(preview.url).origin + '/product/real/js/config.js')).headers.get('content-security-policy') !== null, true);
    const other = 'onepage-debug:' + 'b'.repeat(64) + ':cn:sample-0:main';
    await page.evaluate((key) => sessionStorage.setItem(key, '{"keep":true}'), other);
    await page.locator('#reset-debug').click();
    assert.equal(await page.evaluate((key) => sessionStorage.getItem(key), other), '{"keep":true}');
    await page.locator('#product[data-locale-state=ready]').waitFor();
  } finally { await browser?.close(); await preview.close(); rmSync(root,{ recursive:true, force:true }); }
});

test('只改一个列表时保留其余列表、分支字段和视频外链', { skip: skipWithoutPlaywright() }, async () => {
  const local = compactContract({ fields:[
    { path:'featuredPlayers', bindingKind:'list', target:'list', valueTypes:['array'] },
    { path:'featuredPlayers.*.name', bindingKind:'field', target:'text', valueTypes:['string'] },
    { path:'videos', bindingKind:'list', target:'list', valueTypes:['array'] },
    { path:'videos.*.title', bindingKind:'field', target:'text', valueTypes:['string'] },
    { path:'videos.*.link', bindingKind:'field', target:'link', valueTypes:['string'] },
    { path:'featuredPlayers.*.status', bindingKind:'state', target:'text', valueTypes:['string'], mapping:{ values:{ confirmed:'已有选手' } } },
    { path:'bracket.online.sf.s1', bindingKind:'field', target:'text', valueTypes:['string'] },
    { path:'showCard', bindingKind:'show', target:'show', valueTypes:['boolean'] },
    { path:'qualifiers.asia.groups', bindingKind:'slots', target:'slots', valueTypes:['array'] },
  ]}, { obligations:[
    { status:'determined', kind:'external-link', contract:{ key:'site' }, evidence:{ social:false } },
    { status:'determined', kind:'video-link', contract:{ path:'link' }, evidence:{} },
  ]});
  const slots = { asia:{ groups:[{ groupId:'A', players:[{ name:'P1', link:'https://example.test/p' }] }] } };
  const data = { featuredPlayers:[{name:'01F',status:'confirmed'},{name:'02',status:'confirmed'},{name:'03',status:'confirmed'},{name:'04',status:'confirmed'}], videos:[{title:'开幕',link:'https://example.test/a'},{title:'复盘',link:'https://example.test/b'},{title:'C',link:''},{title:'D',link:''}], bracket:{ online:{ sf:{ s1:'AA' } } }, showCard:true, qualifiers:slots };
  const root = mkdtempSync(join(tmpdir(),'w3b-lists-'));
  const { mkdirSync } = await import('node:fs');
  const { createHash } = await import('node:crypto');
  mkdirSync(join(root,'page/js'),{ recursive:true });
  const html = '<!doctype html><html><body><div data-device="pc"><section id="s" class="is-current" data-screen="1"><output id="name"></output></section></div><script src="js/config.js"></script><script src="js/main.js" defer></script></body></html>';
  const runtime = '(()=>{const config=window.OnePageConfig;document.documentElement.dataset.dataState=config.dataUrl?"loading":"unpublished";if(!config.dataUrl)return;fetch(config.dataUrl).then(r=>r.json()).then(data=>{document.getElementById("name").textContent=data.featuredPlayers.map(row=>row.name).join(",");document.documentElement.dataset.dataState="ready"})})();';
  const config = 'window.OnePageConfig = {"language":"zh-CN","links":{"site":"https://example.test/site"},"languageUrls":{},"social":{},"dataUrl":null,"bindings":{},"actions":{}};';
  writeFileSync(join(root,'page/cn.html'),html);
  writeFileSync(join(root,'page/en.html'),html.replace('js/config.js','js/config-en.js'));
  writeFileSync(join(root,'page/js/main.js'),runtime);
  writeFileSync(join(root,'page/js/config.js'),config);
  writeFileSync(join(root,'page/js/config-en.js'),config);
  const files = Object.fromEntries(['cn.html','en.html','js/main.js','js/config.js','js/config-en.js'].map((path) => {
    const bytes = readFileSync(join(root,'page',path));
    return ['page/' + path,{ bytes:bytes.length, sha256:createHash('sha256').update(bytes).digest('hex') }];
  }));
  const accepted = { binding:{ ...binding(), files }, page:{ b3:{ version:'b3', digest:'x' }, scopeVersion:'s', nodes:[{ end:'pc', role:'sec', domId:'s', nodeId:'1', module:'1' }], tabBindings:[] }, fingerprint, localeReview:{ languages:['cn','en'], guide:{ cn:{ missingTranslations:[], missingImages:[], adjustments:[], translationWarnings:[] }, en:{ missingTranslations:[], missingImages:[], adjustments:[], translationWarnings:[] } } } };
  const preview = await servePreview({ pagePack:root, debugContract:local, debugSamples:[{ id:'success-full', testData:true, state:'success', label:'满数据', data }] }, accepted);
  let browser;
  try {
    ({ browser } = await launchChromium());
    const page = await browser.newPage({ viewport:{ width:1440, height:900 }, permissions:['clipboard-read','clipboard-write'] });
    await page.goto(preview.url);
    await page.locator('#product[data-locale-state=ready]').waitFor();
    await page.locator('#states').selectOption('sample-0',{ force:true });
    await page.locator('#product[data-locale-state=ready]').waitFor();
    const screen = await page.frameLocator('#product').locator('.is-current').getAttribute('id');
    await page.locator('#more-trigger').click();
    await page.locator('#debug-data').click();
    await page.locator('#debug-panel[aria-hidden=false]').waitFor();
    await page.locator('[data-debug-tab="all"]').click();
    assert.equal(await page.locator('[data-link="site"]').inputValue(), 'https://example.test/site');
    assert.equal(await page.locator('[data-link="site"]').locator('xpath=ancestor::article[1]').locator('.debug-link-state').textContent(), '已配置');
    assert.equal(await page.locator('[data-list-rows="videos"] details').first().locator('[data-link="link"]').count(), 1);
    assert.equal(await page.locator('[data-list-rows="featuredPlayers"] summary').first().textContent(), '#1 · 01F');
    await page.locator('[data-debug-tab="links"]').click();
    await page.locator('[data-link="site"]').locator('xpath=ancestor::article[1]').getByRole('button', { name: '清空' }).click();
    await page.locator('[data-debug-tab="all"]').click();
    await page.locator('#apply-debug').click();
    await page.frameLocator('#product').locator('#name', { hasText: '01F' }).waitFor();
    const cleared = await page.frameLocator('#product').locator('html').evaluate(async () => {
      const response = await fetch(window.OnePageConfig.dataUrl);
      return { data: await response.json(), site: window.OnePageConfig.links.site };
    });
    assert.equal(cleared.site, null, await page.locator('#status').textContent());
    assert.equal(cleared.data.videos[0].link, 'https://example.test/a');
    assert.equal(cleared.data.videos[1].link, 'https://example.test/b');
    assert.equal(await page.locator('[data-list-count="featuredPlayers"]').evaluate((node) => node.value), '4');
    assert.equal(await page.locator('[data-list-count="videos"]').evaluate((node) => node.value), '4');
    await page.locator('[data-list-rows="featuredPlayers"] input').first().fill('KEEP');
    await page.locator('section',{ has:page.locator('[data-list-count="featuredPlayers"]') }).getByRole('button',{ name:'+', exact:true }).click();
    assert.equal(await page.locator('[data-list-rows="featuredPlayers"] input').first().inputValue(), 'KEEP');
    await page.locator('section',{ has:page.locator('[data-list-count="featuredPlayers"]') }).getByRole('button',{ name:'1 条', exact:true }).click();
    assert.equal(await page.locator('[data-list-rows="featuredPlayers"] input').first().inputValue(), 'KEEP');
    await page.locator('[data-path="bracket.online.sf.s1"]').fill('BB');
    await page.locator('[data-path="showCard"]').selectOption('false');
    await page.locator('[data-link="link"]').first().fill('https://example.test/watch');
    await page.locator('#apply-debug').click();
    await page.frameLocator('#product').locator('#name',{ hasText:'KEEP' }).waitFor();
    assert.equal(await page.frameLocator('#product').locator('.is-current').getAttribute('id'), screen);
    const applied = await page.frameLocator('#product').locator('html').evaluate(async () => {
      const response = await fetch(window.OnePageConfig.dataUrl);
      return response.json();
    });
    assert.deepEqual(applied.featuredPlayers.map((row) => row.name), ['KEEP']);
    assert.equal(applied.videos.length, 4);
    assert.equal(applied.videos[0].link, 'https://example.test/watch');
    assert.equal(applied.bracket.online.sf.s1, 'BB');
    assert.equal(applied.showCard, false);
    assert.deepStrictEqual(applied.qualifiers, data.qualifiers);
    await page.locator('[data-link="link"]').first().fill('javascript:alert(1)');
    await page.locator('#apply-debug').click();
    await page.locator('#status',{ hasText:'外链无效' }).waitFor();
    await page.locator('#languages').selectOption('en');
    await page.locator('#product[data-locale-state=ready]').waitFor();
    assert.match(page.frames().find((frame) => frame.url().includes('/product/')).url(), /\/product\/debug\/en\.html$/);
  } finally { await browser?.close(); await preview.close(); rmSync(root,{ recursive:true, force:true }); }
});

test('C2 页面经 G/H 组装后逐字节不变且不含调试壳', { skip: skipWithoutLocalFixtures('runs/2026-12-03-FMGPo4jD-1429-3019-798d5989/c2gen/c2.r28/c2-build-meta.json') }, async () => {
  const pack = join(repoRoot, 'runs/2026-12-03-FMGPo4jD-1429-3019-798d5989/c2gen/c2.r28');
  const meta = JSON.parse(readFileSync(pack + '/c2-build-meta.json'));
  const root = mkdtempSync(join(tmpdir(),'w3b-gh-'));
  const dist = join(root,'dist');
  assembleDist(pack, dist, meta.files);
  assert.deepEqual(fileHashes(dist), meta.files);
  const archive = join(root,'page.zip');
  packZip(dist, meta.files, archive);
  const { mkdirSync } = await import('node:fs');
  const extracted = join(root,'unzipped');
  mkdirSync(extracted);
  verifyZip(readFileSync(archive), meta.files, extracted);
  assert.deepEqual(fileHashes(extracted), meta.files);
  const names = Object.keys(meta.files);
  assert.equal(names.some((name) => /qa-|debug/.test(name)), false);
  const text = names.map((name) => readFileSync(join(dist,name))).join('\n');
  assert.equal(text.includes('/product/debug/'), false);
  assert.equal(text.includes('onepage-debug'), false);
  rmSync(root,{ recursive:true, force:true });
});

test('真实 c2.r28 在 d-preview 中只改一个列表并保留当前屏', { skip: combineSkip(skipWithoutPlaywright(), skipWithoutLocalFixtures('runs/2026-12-03-FMGPo4jD-1429-3019-798d5989/c2gen/c2.r28/c2-build-meta.json')), timeout:240000 }, async () => {
  const run = join(repoRoot, 'runs/2026-12-03-FMGPo4jD-1429-3019-798d5989');
  const preview = await startPreview({
    pagePack: run + '/c2gen/c2.r28',
    pageVersion: '1fdf4756d248bce49475478382175bf5177ddac5d9a7dc555c3a698bd21b9c6f',
    ...(() => {
      const root = run + '/c3-w2-official-r21';
      const name = readdirSync(root).find((item) => item.startsWith('c3-check-'));
      const record = JSON.parse(readFileSync(root + '/' + name + '/stage-record.json', 'utf8'));
      return { check: root + '/' + name + '/stage-record.json', checkVersion: record.output.version };
    })(),
    scopeVersion: 'a3eb375bfa5c8abeaa8121b6c88ec3f2ed2a4b44022a48ed12214820b2aa6a3f',
    handoffPack: run + '/b3.r5',
  });
  let browser;
  try {
    ({ browser } = await launchChromium());
    const page = await browser.newPage({ viewport:{ width:1440, height:900 }, permissions:['clipboard-read','clipboard-write'] });
    await page.goto(preview.url);
    await page.locator('#product[data-locale-state=ready]').waitFor();
    await page.locator('#states').selectOption('sample-0',{ force:true });
    await page.locator('#product[data-locale-state=ready]').waitFor();
    await page.frameLocator('#product').locator('html[data-data-state="ready"]').waitFor();
    await page.locator('#next').click();
    const screen = await page.frameLocator('#product').locator('[data-screen].is-current').getAttribute('id');
    await page.locator('#more-trigger').click();
    await page.locator('#debug-data').click();
    await page.locator('#debug-panel[aria-hidden=false]').waitFor();
    await page.locator('[data-debug-tab="all"]').click();
    assert.equal(await page.locator('[data-list-count="featuredPlayers"]').evaluate((node) => node.value), '4');
    assert.equal(await page.locator('[data-list-count="videos"]').evaluate((node) => node.value), '4');
    const videoLinks = await page.locator('[data-list-rows="videos"] details').evaluateAll((cards) => cards.map((card) => card.querySelectorAll('[data-link="link"]').length));
    assert.equal(videoLinks.length, 4);
    assert.equal(videoLinks.every((count) => count === 1), true);
    await page.locator('section',{ has:page.locator('[data-list-count="featuredPlayers"]') }).getByRole('button',{ name:'1 条', exact:true }).click();
    await page.locator('#apply-debug').click();
    await page.frameLocator('#product').locator('html[data-data-state="ready"]').waitFor();
    assert.equal(await page.frameLocator('#product').locator('[data-screen].is-current').getAttribute('id'), screen);
    const applied = await page.frameLocator('#product').locator('html').evaluate(async () => (await fetch(window.OnePageConfig.dataUrl)).json());
    assert.equal(applied.featuredPlayers.length, 1);
    assert.equal(applied.videos.length, 4);
    await page.locator('#tile').click();
    await page.waitForFunction(() => [...document.querySelectorAll('iframe')].some((frame) => frame.src.includes('/product/debug/') && frame.name === 'peer'));
    await page.locator('#close-debug').click();
    await page.locator('#comment').fill('调试态意见');
    await page.locator('#comments button[type=submit]').click();
    const download = page.waitForEvent('download');
    await page.locator('#export').click();
    const exported = JSON.parse(readFileSync(await (await download).path(), 'utf8'));
    assert.equal(exported.located.length + exported.unlocated.length, 0);
    assert.match(exported.debug[0].debugDraftDigest, /^[0-9a-f]{8}$/);
    await page.locator('#share').click();
    const shared = new URL(await page.evaluate(() => navigator.clipboard.readText()));
    assert.equal(new URLSearchParams(shared.hash.slice(1)).has('debug'), false);
    const origin = new URL(preview.url).origin;
    assert.equal((await (await fetch(origin + '/product/real/js/config.js')).text()).includes('onepage-debug'), false);
    await page.locator('#more-trigger').click();
    await page.locator('#debug-data').click();
    await page.locator('#reset-debug').click();
    await page.locator('#product[data-locale-state=ready]').waitFor();
    assert.equal((await (await fetch(origin + '/product/sample-0/__data__')).json()).featuredPlayers.length, 4);
    writeFileSync(join(ensureTmpDir(),'w3b-real-preview.json'), JSON.stringify({ screen, featured:1, videos:4, digest:exported.debug[0].debugDraftDigest }, null, 2));
  } finally { await browser?.close(); await preview.close(); }
});

test('真实页面经本地 xdsite Worker 调试，非法字段被拒', { skip: combineSkip(skipWithoutPlaywright(), skipWithoutLocalFixtures('runs/2026-12-03-FMGPo4jD-1429-3019-798d5989/c2gen/c2.r28/c2-build-meta.json')), timeout:180000 }, async () => {
  const run = join(repoRoot, 'runs/2026-12-03-FMGPo4jD-1429-3019-798d5989');
  const meta = JSON.parse(readFileSync(run + '/c2gen/c2.r28/c2-build-meta.json'));
  const dataContract = compactContract(JSON.parse(readFileSync(run + '/b3.r5/production/data-contract.json')), JSON.parse(readFileSync(run + '/b3.r5/production/obligations.json')));
  const sample = JSON.parse(readFileSync(run + '/b3.r5/validation/data-samples.json')).samples.find((row) => row.id === 'success-full');
  const fingerprint = 'c'.repeat(64);
  const config = { entry:'cn.html', language:'cn', fingerprint,
    nodes: meta.nodes.filter((node) => node.role === 'sec').map(({ end,module,nodeId,domId,role }) => ({ end,module,nodeId,domId,role })),
    cases: [], states:[{ id:'real', label:'真实配置' },{ id:'sample-0', label:'success-full' }], dataContract };
  const shell = previewShellFiles(config, [sample]);
  const pageRoot = run + '/c2gen/c2.r28/page';
  const types = { html:'text/html; charset=utf-8', mjs:'text/javascript; charset=utf-8', js:'text/javascript; charset=utf-8', json:'application/json; charset=utf-8', css:'text/css; charset=utf-8', png:'image/png', webp:'image/webp', svg:'image/svg+xml', woff2:'font/woff2' };
  const ASSETS = { fetch(request) {
    const path = new URL(request.url).pathname;
    const type = types[path.split('.').at(-1)] ?? 'application/octet-stream';
    if (path.startsWith('/qa-preview/')) {
      const name = path.slice('/qa-preview/'.length) || 'index.html';
      const file = shell.get(name);
      return file ? new Response(file,{ headers:{ 'Content-Type': types[name.split('.').at(-1)] ?? type } }) : new Response(null,{ status:404 });
    }
    if (path.startsWith('/product/')) {
      try { return new Response(readFileSync(join(pageRoot, path.slice('/product/'.length))),{ headers:{ 'Content-Type': type } }); }
      catch { return new Response(null,{ status:404 }); }
    }
    return new Response(null,{ status:404 });
  } };
  const server = createServer(async (request, response) => {
    const result = await worker.fetch(new Request('http://127.0.0.1' + request.url,{ method:request.method }),{ ASSETS });
    response.writeHead(result.status, Object.fromEntries(result.headers)).end(Buffer.from(await result.arrayBuffer()));
  });
  await new Promise((resolve) => server.listen(0,'127.0.0.1',resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  let browser;
  try {
    assert.equal((await fetch(origin + '/product/debug/__data__')).status, 404);
    assert.equal((await fetch(origin + '/product/debug/js/config.js',{ method:'POST' })).status, 405);
    assert.equal((await (await fetch(origin + '/product/real/js/config.js')).text()).includes('onepage-debug'), false);
    ({ browser } = await launchChromium());
    const page = await browser.newPage({ viewport:{ width:1440, height:900 } });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(origin + '/qa-preview/');
    await page.waitForTimeout(1500);
    if (await page.locator('#product[data-locale-state=ready]').count() === 0) {
      throw new Error(JSON.stringify({ url:page.url(), errors, html:(await page.content()).slice(0,400) }));
    }
    await page.locator('#states').selectOption('sample-0',{ force:true });
    await page.locator('#product[data-locale-state=ready]').waitFor();
    const screen = await page.frameLocator('#product').locator('[data-screen].is-current').getAttribute('id');
    await page.locator('#more-trigger').click();
    await page.locator('#debug-data').click();
    await page.locator('[data-debug-tab="all"]').click();
    await page.locator('section',{ has:page.locator('[data-list-count="featuredPlayers"]') }).getByRole('button',{ name:'1 条', exact:true }).click();
    await page.locator('#apply-debug').click();
    await page.frameLocator('#product').locator('html[data-data-state="ready"]').waitFor();
    const applied = await page.frameLocator('#product').locator('html').evaluate(async () => (await fetch(window.OnePageConfig.dataUrl)).json());
    assert.equal(applied.featuredPlayers.length, 1);
    assert.equal(applied.videos.length, 4);
    assert.equal(await page.frameLocator('#product').locator('[data-screen].is-current').getAttribute('id'), screen);
    await page.evaluate((key) => {
      const draft = JSON.parse(sessionStorage.getItem(key));
      draft.items.featuredPlayers[0].score = { bad:true };
      sessionStorage.setItem(key, JSON.stringify(draft));
    }, 'onepage-debug:' + fingerprint + ':cn:sample-0:main');
    await page.locator('#product').evaluate((frame) => { frame.src = frame.src; });
    await page.frameLocator('#product').locator('html').waitFor();
    const rejected = await page.frameLocator('#product').locator('html').evaluate(async () => {
      const response = await fetch(window.OnePageConfig.dataUrl);
      return { status:response.status, body:await response.text() };
    });
    assert.equal(rejected.status, 422);
    assert.equal(rejected.body.includes('"bad"'), false);
    assert.equal((await (await fetch(origin + '/product/sample-0/__data__')).json()).featuredPlayers.length, 4);
    writeFileSync(join(ensureTmpDir(),'w3b-real-worker.json'), JSON.stringify({ screen, featured:1, videos:4, rejected:true }, null, 2));
  } finally { await browser?.close(); await new Promise((resolve) => server.close(resolve)); }
});


// ===== A-v1.24 A16 复审加固：正式验收层（checkSinglePageEntry）的豁免复核标记 =====
// 通过完整合成验收环境（摘要链逐字重建）走到真正会失败的那一层，
// 不再用伪造 accepted 绕过验收。
import { buildAcceptanceFixture } from './helpers/acceptance-fixture.mjs';
import { checkSinglePageEntry } from '../src/c-check/evidence.mjs';
import { inspectAcceptance } from '../src/d-proof.mjs';

const checkFixture = (fx) => checkSinglePageEntry(fx.stageRecord, {
  expectedStage: 'C', expectedOutputVersion: fx.checkVersion,
  pagePack: fx.pack, pageVersion: fx.pageVersion, scopeVersion: fx.scopeVersion,
});

test('checkSinglePageEntry 豁免复核：三处一致的合法复核状态通过验收（A16 正例）', () => {
  const fx = buildAcceptanceFixture();
  const out = checkFixture(fx);
  assert.ok(out.ok, '基线必须过正式验收：' + (out.reason ?? ''));
});

test('checkSinglePageEntry 豁免复核：只写一半字段、reviewer 非法、时间非 ISO 全部拒绝', () => {
  for (const [label, inputReviewed] of [
    ['只有 reviewedBy', { reviewedBy: 'user' }],
    ['只有 reviewedAt', { reviewedAt: '2026-12-10T12:00:00.000Z' }],
    ['reviewer 是数字', { reviewedBy: 1, reviewedAt: '2026-12-10T12:00:00.000Z' }],
    ['reviewer 是空串', { reviewedBy: '  ', reviewedAt: '2026-12-10T12:00:00.000Z' }],
    ['时间不是 ISO', { reviewedBy: 'user', reviewedAt: 'yesterday' }],
    ['时间缺 T 分隔', { reviewedBy: 'user', reviewedAt: '2026-12-10 12:00:00' }],
    // 严格 ISO 复审加固：Date.parse 会归一非法日历日、宽容解析尾部垃圾，都必须拒绝
    ['2 月 30 日被归一', { reviewedBy: 'user', reviewedAt: '2026-02-30T12:00:00.000Z' }],
    ['尾部带垃圾字符', { reviewedBy: 'user', reviewedAt: '2026-12-10T12:00:00.000Zjunk' }],
    ['缺时区后缀', { reviewedBy: 'user', reviewedAt: '2026-12-10T12:00:00' }],
    ['非法偏移量', { reviewedBy: 'user', reviewedAt: '2026-12-10T12:00:00+99:99' }],
    ['不存在的 25 点', { reviewedBy: 'user', reviewedAt: '2026-12-10T25:00:00Z' }],
  ]) {
    const fx = buildAcceptanceFixture({ inputReviewed });
    const out = checkFixture(fx);
    assert.equal(out.ok, false, label + ' 必须通过验收失败');
    assert.match(out.reason, /reviewedBy\/reviewedAt/, label + ' 的拒绝理由：' + out.reason);
  }
});

test('checkSinglePageEntry 豁免复核：输入行与报告/像素标记不一致拒绝（对账）', () => {
  // finding marker 漂移（reviewedAt 差一小时），输入行与像素标记一致也不行
  {
    const fx = buildAcceptanceFixture({
      findingReviewed: { reviewedBy: 'user', reviewedAt: '2026-12-10T13:00:00.000Z' },
    });
    const out = checkFixture(fx);
    assert.equal(out.ok, false);
    assert.match(out.reason, /报告豁免标记不一致/, out.reason);
  }
  // 像素 marker 漂移（reviewedBy 换人）
  {
    const fx = buildAcceptanceFixture({
      pixelReviewed: { reviewedBy: 'someone-else', reviewedAt: '2026-12-10T12:00:00.000Z' },
    });
    const out = checkFixture(fx);
    assert.equal(out.ok, false);
    assert.match(out.reason, /像素豁免标记不一致/, out.reason);
  }
  // 输入行单边去掉复核字段（markers 仍带）也拒绝——不能让复核状态靠半边隐身
  {
    const fx = buildAcceptanceFixture({ inputReviewed: null });
    const out = checkFixture(fx);
    assert.equal(out.ok, false);
    assert.match(out.reason, /reviewedBy\/reviewedAt|不一致/, out.reason);
  }
});

test('checkSinglePageEntry 豁免复核：严格 ISO 合法形式通过（Z、毫秒、正偏移）', () => {
  for (const reviewedAt of ['2026-12-10T12:00:00Z', '2026-12-10T12:00:00.000Z', '2026-12-10T12:00:00+08:00', '2026-12-10T12:00:00.500-05:30']) {
    const fx = buildAcceptanceFixture({ reviewed: { reviewedBy: 'user', reviewedAt } });
    const out = checkFixture(fx);
    assert.ok(out.ok, reviewedAt + ' 是合法 ISO 时间必须过验收：' + (out.reason ?? ''));
  }
});

test('checkSinglePageEntry 豁免复核：同 target 重复行拒绝，不静默取最后一行', () => {
  // 两行 target 相同、复核状态不同——即使报告/像素 marker 与其中一行一致也必须拒绝
  const fx = buildAcceptanceFixture({
    inputReviewed: { reviewedBy: 'user', reviewedAt: '2026-12-10T12:00:00.000Z' },
    extraWaiverRows: [{
      target: 'sec-a:default:btn-a',
      reason: '几何对齐误差 ≤0.5px，差异来自 Figma 与 Chrome 光栅差异，用户确认人工豁免，预览页显著标注由人复核。',
      geometryAligned: true, geometryMaxErrorPx: 0.5, rasterizationDifference: true, previewFlagRequired: true,
      decidedBy: 'user-via-orca-lead', decidedAt: '2026-12-10T09:00:00.000Z',
    }],
  });
  const out = checkFixture(fx);
  assert.equal(out.ok, false, '重复 target 必须通过验收失败');
  assert.match(out.reason, /重复 target/, out.reason);
});

test('checkSinglePageEntry 豁免复核：三处都不带复核字段（未复核豁免）仍通过', () => {
  const fx = buildAcceptanceFixture({ reviewed: null });
  const out = checkFixture(fx);
  assert.ok(out.ok, '未复核豁免不是非法状态，只是 QA 壳挂醒目横幅：' + (out.reason ?? ''));
});

test('d-preview 豁免复核下发：走正式验收函数而非伪造 accepted（A16 复审）', async () => {
  const fx = buildAcceptanceFixture();
  const accepted = inspectAcceptance({
    check: fx.stageRecord, pagePack: fx.pack,
    pageVersion: fx.pageVersion, checkVersion: fx.checkVersion, scopeVersion: fx.scopeVersion,
  });
  assert.ok(accepted.report.pixels.some((pixel) => pixel.waiver?.reviewedBy === 'user'), '验收产物保留复核标记');
  const preview = await servePreview({ pagePack: fx.pack }, accepted);
  try {
    const info = await (await fetch(new URL(preview.url).origin + '/qa-preview/config.json')).json();
    assert.equal(info.waivers.length, 1);
    const row = info.waivers[0];
    assert.equal(row.target, 'sec-a:default:btn-a');
    assert.equal(row.reviewedBy, 'user', '复核人随预览下发，QA 壳据此不挂红横幅');
    assert.equal(row.reviewedAt, '2026-12-10T12:00:00.000Z');
    assert.equal(row.decidedBy, 'user-via-orca-lead', '豁免决定人保留');
    assert.equal(row.originalStatus, 'fail', '原始失败状态保留');
  } finally {
    await preview.close();
    rmSync(fx.root, { recursive: true, force: true });
  }
});
