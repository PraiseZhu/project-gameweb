import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { spawnSync } from 'node:child_process';
import { buildPlan, checkDeployment } from '../src/xdsite/deploy-xdsite.mjs';
import { inspectRound, pEvidenceRoot, previewShellFiles, renderWorkerTemplate } from '../src/xdsite/build-preview-site.mjs';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { sha256Hex } from '../src/canonical.mjs';
import { byteDigest } from '../src/handoff-check.mjs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { browserCaseMs } from './browser-test-budget.mjs';
import { skipWithoutPlaywright } from './helpers/env.mjs';

const target = { project:'fixture:1:2',siteId:'fixture',slug:'internal-preview',url:'https://internal-preview.workers.xd.team/',
  exposure:'internal',accessMode:'acl',acl:['synthetic-team'] };
const manifestSha256 = 'a'.repeat(64);
const round = { manifestSha256,manifest:{ binding:{ project:target.project },round:1,files:{ 'worker-template.js':{ bytes:1,sha256:'b'.repeat(64) } } } };
const site = { schema:'onepage-xdsite-project-target/v1',...target };
const live = { schema:'onepage-xdsite-plugin-readback/v1',...target,deploymentId:'prior' };
const confirmation = { schema:'onepage-xdsite-deploy-confirmation/v1',target,manifestSha256,previousDeploymentId:'prior',basis:'仅用于隔离测试' };

// worker-template.js 的 qaFiles 白名单由 build 按实际产出文件派生（占位符替换）；
// 测试必须消费「渲染后」的 worker——原始模板的白名单占位是故意不完整的。
async function renderedWorker(shellNames, getSdk) {
  const dir = mkdtempSync(join(tmpdir(),'xdsite-worker-'));
  const file = join(dir,'worker.mjs');
  writeFileSync(file,renderWorkerTemplate(shellNames ?? previewShellFiles({ entry:'cn.html',language:'cn',fingerprint:manifestSha256,siteRound:1,nodes:[],cases:[],states:[] },[]).keys()));
  const worker = await import(pathToFileURL(file));
  return getSdk ? worker.createWorker({ getSdk }) : worker.default;
}

test('xdsite：固定项目、可信目标读回、SSO 和部署基线缺一拒绝',() => {
  const plan = buildPlan(round,site,live,confirmation);
  assert.equal(plan.previewUrl,target.url + 'qa-preview/?v=' + manifestSha256.slice(0,12));
  for (const patch of [{ accessMode:'anonymous' },{ exposure:'public' },{ acl:[] },{ url:'https://nested.internal-preview.workers.xd.team/' }]) {
    assert.throws(() => buildPlan(round,{ ...site,...patch },live,confirmation),/SSO/);
  }
  assert.throws(() => buildPlan(round,{ ...site,project:'different' },live,confirmation),/固定项目/);
  assert.throws(() => buildPlan(round,site,{ ...live,siteId:'different' },confirmation),/可信/);
  assert.throws(() => buildPlan(round,site,{ ...live,deploymentId:'changed' },confirmation),/现网基线/);
  const receipt = { schema:'onepage-xdsite-plugin-receipt/v1',ok:true,target,previousDeploymentId:'prior',manifestSha256,
    verifiedFiles:plan.files,previewUrl:plan.previewUrl,result:{ status:'succeeded',site:{ slug:target.slug },target:{ url:target.url },
      deployment:{ status:'succeeded',id:'local-stub-id',siteId:target.siteId,buildRevision:plan.sourceRevision } } };
  assert.deepEqual(checkDeployment(plan,receipt),{ deploymentId:'local-stub-id',previewUrl:plan.previewUrl });
  for (const patch of [{ ok:false },{ previewUrl:target.url },{ verifiedFiles:{} },{ previousDeploymentId:'stale' },{ manifestSha256:'c'.repeat(64) }]) {
    assert.throws(() => checkDeployment(plan,{ ...receipt,...patch }),/回执/);
  }
});

test('xdsite Worker：隔离真实与模拟配置，保留样例 HTTP 状态，不开放写入',async () => {
  const worker = await renderedWorker();
  const samples = [{ testData:true,state:'missing' },{ testData:true,state:'404' },{ testData:true,state:'failure' },
    { testData:true,state:'success',data:[] },{ testData:true,state:'success',data:[{ name:'one' },{ name:'two' }] }];
  const config = 'window.OnePageConfig = {dataUrl:"/real.json"};';
  const ASSETS = { fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === '/qa-preview/samples.json') return Response.json(samples);
    if (path === '/qa-preview/config.json') return Response.json({
      fingerprint:manifestSha256,
      dataContract:{ fields:[{ path:'title',tokens:['title'],kind:'field',target:'text',types:['string'] }],links:[] },
    });
    if (path === '/product/js/config.js') return new Response(config,{ headers:{ 'Content-Type':'text/javascript' } });
    return new Response(null,{ status:404 });
  } };
  const get = (path,method) => worker.fetch(new Request(new URL(path,target.url),{ method }),{ ASSETS });
  assert.equal(await (await get('/product/real/js/config.js')).text(),config);
  assert.match(await (await get('/product/sample-0/js/config.js')).text(),/dataUrl = null/);
  assert.match(await (await get('/product/sample-4/js/config.js')).text(),/sample-4\/__data__/);
  const debugOk = await get('/product/debug/js/config.js');
  assert.equal(debugOk.status,200);
  assert.match(await debugOk.text(),/function validateDraft/);
  const debugMissing = await get('/product/debug/js/config-missing.js');
  assert.equal(debugMissing.status,404);
  assert.equal(await debugMissing.text(),'');
  for (const [index,status] of [404,404,503,200,200,404].entries()) assert.equal((await get('/product/sample-' + index + '/__data__')).status,status);
  assert.deepEqual(await (await get('/product/sample-3/__data__')).json(),[]);
  assert.deepEqual(await (await get('/product/sample-4/__data__')).json(),samples[4].data);
  assert.equal((await get('/product/sample-4/__data__','HEAD')).body,null);
  assert.equal((await get('/product/real/__data__')).status,404);
  assert.equal((await get('/qa-preview/samples.json')).status,404);
  assert.equal((await get('/product/real/js%2fconfig.js')).status,404);
  assert.equal((await get('/product/real/js/config.js?product=1')).status,404);
  assert.equal((await get('/qa-preview/','POST')).status,405);
});

test('xdsite Chromium：同源预览、二级模拟菜单、分享参数、正文保护和编辑例外',
  { skip:process.env.ONEPAGE_XDSITE_BROWSER !== '1',timeout:browserCaseMs },async () => {
    const worker = await renderedWorker();
    const sample = { testData:true,state:'success',data:[] };
    const config = { entry:'cn.html',language:'cn',fingerprint:manifestSha256,siteRound:1,
      nodes:[{ end:'pc',role:'sec',domId:'first',nodeId:'1:2',module:'1:2' },
        {end:'pc',role:'sec',domId:'second',nodeId:'1:3',module:'1:3'}],cases:[],
      states:[{ id:'real',label:'真实配置' },{ id:'sample-0',label:'空态' }] };
    const files = new Map([...previewShellFiles(config,[sample])].map(([name,data]) => ['/qa-preview/' + name,data]));
    files.set('/product/cn.html','<!doctype html><html lang="zh-CN"><title>合成</title><div data-device="pc"><section id="first" class="is-current" data-screen="1">合成</section><section id="second" data-screen="2" inert>第二屏</section></div><script src="js/config.js"></script><script>document.addEventListener("keydown",e=>{if(e.key==="PageDown"){first.classList.remove("is-current");first.inert=true;second.inert=false;second.classList.add("is-current")}})</script>');
    files.set('/product/js/config.js','window.OnePageConfig = {dataUrl:null};');
    const types = { html:'text/html',css:'text/css',mjs:'text/javascript',js:'text/javascript',json:'application/json' };
    const ASSETS = { fetch(request) {
      const path = new URL(request.url).pathname;
      if (!files.has(path)) return new Response(null,{ status:404 });
      return new Response(files.get(path),{ headers:{ 'Content-Type':types[path.split('.').at(-1)] } });
    } };
    const server = createServer(async (request,response) => {
      try {
        const result = await worker.fetch(new Request('http://127.0.0.1:' + server.address().port + request.url),{ ASSETS });
        response.writeHead(result.status,Object.fromEntries(result.headers)).end(Buffer.from(await result.arrayBuffer()));
      } catch { response.writeHead(500).end(); }
    });
    await new Promise((resolve) => server.listen(0,'127.0.0.1',resolve));
    let browser;
    try {
      ({ browser } = await launchChromium());
      const origin = 'http://127.0.0.1:' + server.address().port;
      const page = await browser.newPage({ viewport:{ width:1450,height:900 },permissions:['clipboard-read','clipboard-write'] });
      const version = manifestSha256.slice(0,12);
      await page.goto(origin + '/qa-preview/?v=' + version + '&sample=0&product=1');
      const product = page.frameLocator('#product');
      await product.locator('#first').waitFor();
      assert.equal(await page.locator('#states').isVisible(),false);
      assert.equal(await page.locator('#simulation').isVisible(),false);
      await page.locator('#next').click();
      await product.locator('#second.is-current').waitFor();
      await page.locator('#data-menu summary').click();
      await page.locator('#states').selectOption('sample-0');
      await page.waitForFunction(() => document.getElementById('product').contentWindow?.OnePageConfig?.dataUrl?.endsWith('/__data__'));
      await product.locator('#second.is-current').waitFor();
      assert.match(await page.locator('#simulation').textContent(),/模拟数据/);
      assert.equal(await page.locator('#simulation').evaluate((element) => getComputedStyle(element).backgroundColor),'rgb(255, 155, 54)');
      assert.deepEqual(await page.evaluate(async () => (await fetch('/product/sample-0/__data__')).json()),[]);
      await page.locator('#share').click();
      await page.waitForFunction(() => document.getElementById('status').textContent.startsWith('已复制'));
      const shared = new URL(await page.evaluate(() => navigator.clipboard.readText()));
      assert.equal(shared.origin+shared.pathname+shared.search,origin + '/qa-preview/?v=' + version);
      assert.equal(new URLSearchParams(shared.hash.slice(1)).get('state'),'sample-0');
      assert.equal(await page.locator('header strong').evaluate((node) => node.dispatchEvent(new Event('copy',{ bubbles:true,cancelable:true }))),false);
      await page.locator('#comment').fill('可编辑且不需要定位');
      assert.equal(await page.locator('#comment').evaluate((node) => node.dispatchEvent(new Event('copy',{ bubbles:true,cancelable:true }))),true);
      await page.locator('#comments button[type=submit]').click();
      assert.match(await page.locator('#notes li').textContent(),/未定位：可编辑/);
    } finally {
      try { await browser?.close(); } finally { await new Promise((resolve) => server.close(resolve)); }
    }
  });

test('xdsite 单语预览轮清单契约：单语集合与外语义务缺一拒绝，合规通过',(t) => {
  // 单语预览是「简中先行给人看」的交付形态，不是终审多语交付。
  // 清单必须自证身份：monolingualPreview 为真时 binding.languages 必须只剩单语，
  // 且必须随带 deferredForeignObligations，否则外语义务会被悄悄抹掉。
  const root = mkdtempSync(join(tmpdir(),'xdsite-mono-round-'));
  t.after(() => rmSync(root,{ recursive:true,force:true }));
  const roundDir = join(root,'xdsite-deploy.r1');
  mkdirSync(roundDir,{ recursive:true });
  // 放一个伪造 product 文件让 files 集合非空可核对
  mkdirSync(join(roundDir,'assets/product'),{ recursive:true });
  writeFileSync(join(roundDir,'assets/product/index.html'),'<html></html>');
  const htmlBytes = Buffer.from('<html></html>');
  const htmlMeta = { bytes:htmlBytes.length,sha256:byteDigest(htmlBytes) };
  const binding = { project:'fixture:1:2',languages:['cn'],files:{ 'page/index.html':htmlMeta } };
  const write_manifest = (extra,languages=['cn']) => {
    const manifest = { schema:'onepage-xdsite-preview/v1',round:1,binding:{ ...binding,languages },
      fingerprint:sha256Hex({ ...binding,languages }),
      files:{ 'assets/product/index.html':htmlMeta },...extra };
    writeFileSync(join(roundDir,'xdsite-manifest.json'),JSON.stringify(manifest));
    return manifest;
  };
  // 磁盘 index.html 与 binding.files 逐字节一致，直接验证单语预览轮清单契约。
  write_manifest({ monolingualPreview:true,deferredForeignObligations:[{ id:'x' }] });
  assert.ok(inspectRound(roundDir).manifest.monolingualPreview,'合规单语轮必须通过 inspectRound');
  write_manifest({ monolingualPreview:true,deferredForeignObligations:[] },['cn','en']);
  assert.throws(() => inspectRound(roundDir),/单语预览轮语言集合不合法/);
  write_manifest({ monolingualPreview:true });
  assert.throws(() => inspectRound(roundDir),/单语预览轮缺外语义务清单/);
});

test('pEvidenceRoot：--p-record 传 stage-record.json 文件路径或目录同口径定位证据目录',(t) => {
  const root = mkdtempSync(join(tmpdir(),'p-evidence-root-'));
  t.after(() => rmSync(root,{ recursive:true,force:true }));
  mkdirSync(join(root,'evidence'),{ recursive:true });
  writeFileSync(join(root,'evidence','stage-record.json'),'{}');
  assert.equal(pEvidenceRoot(join(root,'evidence','stage-record.json')),join(root,'evidence'),'文件路径必须 dirname 到证据目录');
  assert.equal(pEvidenceRoot(join(root,'evidence')),join(root,'evidence'),'目录路径保持原样');
  assert.throws(() => pEvidenceRoot(join(root,'不存在')),'缺失路径必须拒绝');
});

test('bin/xdsite-build.mjs：--p-record 传文件路径不再报「证据路径不合法」（真工件）',() => {
  // 直接 spawn bin 复刻用户真实调用：--p-record 指向 stage-record.json 文件（不是目录）。
  // 修复前 plainPath 拿到文件路径后 readRegular(<文件>, 'compression-report.json') 必炸；
  // 修复后 dirname 归位，正常走完构建。真工件为左阶段验收链，缺失时跳过。
  const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
  const worktree = join(repoRoot,'../../.cindy-worktrees/upbeat-lovelace/runs/2026-12-11-FMGPo4jD-1943-609-2b5ebf7b');
  const need_paths = [
    join(repoRoot,'tmp/mono-test/left/d-approved/stage-record.json'),
    join(repoRoot,'tmp/p-real-left2/p-evidence/stage-record.json'),
    join(repoRoot,'tmp/replay/consumer-contract.json'),
    join(worktree,'c2.r3/c2-build-meta.json'), join(worktree,'c2-check.r4'),
    join(worktree,'b3.r2/manifest.json'), join(worktree,'c1.r3/stage-record.json'),
  ];
  if (need_paths.some((p) => !existsSync(p))) return;
  const approval = join(repoRoot,'tmp/mono-test/left/d-approved/stage-record.json');
  const approvalVersion = JSON.parse(readFileSync(approval,'utf8')).output.version;
  const pEvidenceFile = join(repoRoot,'tmp/p-real-left2/p-evidence/stage-record.json');
  const pVersion = JSON.parse(readFileSync(pEvidenceFile,'utf8')).output.version;
  const c1Record = JSON.parse(readFileSync(join(worktree,'c1.r3/stage-record.json'),'utf8'));
  const output = mkdtempSync(join(tmpdir(),'xdsite-bin-file-precord-'));
  const args = [
    'standards/one-page/bin/xdsite-build.mjs',
    '--monolingual-preview','true',
    '--approval',approval,'--approval-version',approvalVersion,
    '--page-pack',join(worktree,'c2.r3'),'--page-version','6d0e7313fd0c427c253ff692c9a5367cc69bb4343ffa4f3b6bf2c5640d7bf56f',
    '--check',join(worktree,'c2-check.r4/c3-check-cruk6Q/stage-record.json'),'--check-version','212253134623cbfed7fcac18ffd6e7be6d05530c3b1cbf24e5486525cb8f7a5a',
    '--scope-version','899dcbae9d15bf0edbdd3c40fe38f3b75af1e75614c8a97ca441262fe5c91dde',
    '--handoff-pack',join(worktree,'b3.r2'),'--handoff-version','dd84cf14c2e4983353cf1b24bc68a1a490a1912cc5c49ac4ae0dc3c406f8d5be',
    '--consumer-contract',join(repoRoot,'tmp/replay/consumer-contract.json'),
    '--assets-pack',join(worktree,'c1.r3'),'--assets-version',c1Record.output.version,'--assets-sha256',c1Record.output.digest,
    '--p-record',pEvidenceFile,'--p-version',pVersion,
    '--output',output,
  ];
  const result = spawnSync(process.execPath,args,{ encoding:'utf8',cwd:repoRoot,timeout:600_000 });
  assert.equal(result.status,0,'bin 必须以文件形态 --p-record 成功构建：' + (result.stderr||'').slice(0,300) + (result.stdout||'').slice(-200));
  assert.ok(existsSync(join(output,'xdsite-deploy.r1','xdsite-manifest.json')),'轮次目录必须产出');
  rmSync(output,{ recursive:true,force:true });
});

test('xdsite QA 壳白名单对账：所有被 import / 被 index.html 引用的壳文件都在产物清单与 worker 白名单内',() => {
  // 线上事故回归：xdsite-toolbar.mjs 静态 import ./qa-waivers.mjs（A16 豁免横幅），
  // 但 worker-template.js 的 qaFiles 手抄清单漏了它 → 线上 404 → 整个模块图加载失败，
  // QA 壳全空（设备下拉空、画布黑、无报错显示）。此后白名单由 build 按产物清单派生，
  // 本测试双锁：(a) 模块图与 index.html 引用的文件必须全部在产物清单内（防 import 打错字）；
  // (b) 产物清单必须原样进渲染后 worker 白名单（防派生链断掉）。
  const shellDir = fileURLToPath(new URL('../qa-shell/',import.meta.url));
  const shell = previewShellFiles({ entry:'cn.html',language:'cn',fingerprint:manifestSha256,siteRound:1,nodes:[],cases:[],states:[] },[]);
  const emitted = new Set(shell.keys());
  // (b) 白名单派生：渲染后的 worker 必须覆盖全部产物文件
  const rendered = renderWorkerTemplate(shell.keys()).toString('utf8');
  const whitelist = /const qaFiles = new Set\(\[([^\]]*)\]\)/.exec(rendered)?.[1] ?? '';
  const whitelisted = new Set([...whitelist.matchAll(/"([^"]+)"/g)].map((m) => m[1]));
  for (const name of emitted) assert.ok(whitelisted.has(name),'worker 白名单缺产物文件：' + name);
  assert.ok(emitted.has('qa-icon.svg'),'同源 favicon 必须在产物清单内');
  assert.ok(rendered.includes('"qa-waivers.mjs"'),'qa-waivers.mjs 必须在白名单（2026-12-13 线上事故）');
  assert.ok(!rendered.includes('/*QA_FILES*/'),'占位符必须被替换');
  // (a) 模块图闭包 + index.html 引用 ⊆ 产物清单
  const queue = ['xdsite-toolbar.mjs','index.html'];
  const seen = new Set();
  const imports = /(?:^|\n)\s*import\s[^'"]*['"]\.\/([\w.-]+)['"]/g;
  while (queue.length) {
    const name = queue.pop();
    if (seen.has(name)) continue;
    seen.add(name);
    const disk = name === 'xdsite-toolbar.mjs' ? 'qa-toolbar.mjs' : name;
    let source;
    try { source = readFileSync(join(shellDir,disk),'utf8'); } catch { assert.fail('产物清单引用了不存在的壳文件：' + name); }
    assert.ok(emitted.has(name) || name === 'index.html','被引用的壳文件不在产物清单：' + name);
    if (name === 'index.html') {
      for (const m of source.matchAll(/(?:src|href)="(?!https?:|{{)([\w.-]+\.(?:mjs|js|css|json))"/g)) {
        if (emitted.has(m[1])) queue.push(m[1]);
        else assert.fail('index.html 引用未产出的文件：' + m[1]);
      }
    } else {
      for (const m of source.matchAll(imports)) queue.push(m[1]);
    }
  }
  assert.ok(seen.has('qa-waivers.mjs'),'模块图闭包必须覆盖 qa-waivers.mjs（否则本测试抓不到这类回归）');
});

test('xdsite QA 壳 boot：本机起渲染后 worker，/qa-preview/ 设备下拉有内容、画布加载、壳模块无 404',{ skip:skipWithoutPlaywright(),timeout:browserCaseMs },async () => {
  // 复刻线上事故的端到端门禁：真实 previewShellFiles 产物 + 渲染后 worker，本机 HTTP + Chromium。
  // 事故形态是「模块图静默全灭」——设备下拉空、画布黑、无任何报错显示——只有真浏览器能抓住。
  const sample = { testData:true,state:'success',data:[] };
  const config = { entry:'cn.html',language:'cn',fingerprint:manifestSha256,siteRound:1,
    nodes:[{ end:'pc',role:'sec',domId:'first',nodeId:'1:2',module:'1:2' }],cases:[],
    states:[{ id:'real',label:'真实配置' },{ id:'sample-0',label:'空态' }] };
  const shell = previewShellFiles(config,[sample]);
  const files = new Map([...shell].map(([name,data]) => ['/qa-preview/' + name,data]));
  files.set('/product/cn.html','<!doctype html><html lang="zh-CN"><title>boot 合成</title><div data-device="pc"><section id="first" class="is-current" data-screen="1">boot</section></div>');
  const types = { html:'text/html',css:'text/css',mjs:'text/javascript',js:'text/javascript',json:'application/json',svg:'image/svg+xml' };
  const ASSETS = { fetch(request) {
    const path = new URL(request.url).pathname;
    if (!files.has(path)) return new Response(null,{ status:404 });
    return new Response(files.get(path),{ headers:{ 'Content-Type':types[path.split('.').at(-1)] } });
  } };
  // 模拟已登录的空评论页，保留所有控制台错误。
  const worker = await renderedWorker(shell.keys(), async () => ({
    getCurrentUser: () => ({ id:'viewer' }),
    createRuntime: () => ({ kv:{ get:async () => null, put:async () => {}, list:async () => ({ keys:[],list_complete:true }) } }),
  }));
  const server = createServer(async (request,response) => {
    try {
      const result = await worker.fetch(new Request('http://127.0.0.1:' + server.address().port + request.url),{ ASSETS });
      response.writeHead(result.status,Object.fromEntries(result.headers)).end(Buffer.from(await result.arrayBuffer()));
    } catch { response.writeHead(500).end(); }
  });
  await new Promise((resolve) => server.listen(0,'127.0.0.1',resolve));
  let browser;
  try {
    ({ browser } = await launchChromium());
    const page = await browser.newPage({ viewport:{ width:1450,height:900 } });
    const qaMisses = [];
    const consoleErrors = [];
    const iconResponses = [];
    page.on('response',(res) => {
      if (res.url().includes('/qa-preview/') && res.status() >= 400) qaMisses.push(res.status() + ' ' + res.url().split('/qa-preview/')[1]);
      if (res.url().endsWith('/qa-preview/qa-icon.svg')) iconResponses.push({ status:res.status(),type:res.headers()['content-type'] ?? '' });
    });
    page.on('console',(message) => { if (message.type() === 'error') consoleErrors.push({ text:message.text(), url:message.location()?.url ?? '' }); });
    const pageErrors = [];
    page.on('pageerror',(err) => pageErrors.push(String(err).slice(0,120)));
    const iconResponsePromise = page.waitForResponse((res) => res.url().endsWith('/qa-preview/qa-icon.svg'),{ timeout:10000 });
    await page.goto('http://127.0.0.1:' + server.address().port + '/qa-preview/?v=' + manifestSha256.slice(0,12));
    // 事故形态1：设备下拉空——qa-devices.json 或模块图加载失败时 options 永远为空
    await page.waitForFunction(() => document.getElementById('devices')?.options.length > 0,null,{ timeout:20000 });
    // 事故形态2：画布黑——产品 iframe 必须真正加载出页面内容
    await page.frameLocator('#product').locator('#first').waitFor({ timeout:20000 });
    // 图标为同源 SVG，浏览器实际请求可达且 MIME 正确（CSP default-src self 下不能退回 data:）。
    assert.equal(await page.locator('link[rel=icon]').getAttribute('href'),'qa-icon.svg');
    assert.equal((await iconResponsePromise).status(),200);
    assert.ok(iconResponses.some((row) => row.status === 200 && /^image\/svg\+xml/.test(row.type)),'图标 MIME 必须为 SVG：' + JSON.stringify(iconResponses));
    // 事故形态3：无报错显示——壳资源不得有 4xx（这正是 qa-waivers.mjs 404 的形态）
    assert.deepEqual(qaMisses,[],'qa-preview 壳资源有 4xx/5xx（模块图会静默全灭）：' + qaMisses.join(','));
    assert.deepEqual(consoleErrors,[],'控制台不得有 error：' + JSON.stringify(consoleErrors));
    assert.deepEqual(pageErrors,[],'页面级 JS 异常：' + pageErrors.join(' | '));
  } finally {
    try { await browser?.close(); } finally { await new Promise((resolve) => server.close(resolve)); }
  }
});
