import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { spawnSync } from 'node:child_process';
import worker from '../xdsite/worker-template.js';
import { buildPlan, checkDeployment } from '../src/xdsite/deploy-xdsite.mjs';
import { inspectRound, pEvidenceRoot, previewShellFiles } from '../src/xdsite/build-preview-site.mjs';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256Hex } from '../src/canonical.mjs';
import { byteDigest } from '../src/handoff-check.mjs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { browserCaseMs } from './browser-test-budget.mjs';

const target = { project:'fixture:1:2',siteId:'fixture',slug:'internal-preview',url:'https://internal-preview.workers.xd.team/',
  exposure:'internal',accessMode:'acl',acl:['synthetic-team'] };
const manifestSha256 = 'a'.repeat(64);
const round = { manifestSha256,manifest:{ binding:{ project:target.project },round:1,files:{ 'worker-template.js':{ bytes:1,sha256:'b'.repeat(64) } } } };
const site = { schema:'onepage-xdsite-project-target/v1',...target };
const live = { schema:'onepage-xdsite-plugin-readback/v1',...target,deploymentId:'prior' };
const confirmation = { schema:'onepage-xdsite-deploy-confirmation/v1',target,manifestSha256,previousDeploymentId:'prior',basis:'仅用于隔离测试' };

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
  // 非压缩路径要求副本与 binding.files 严格一致 —— sha 不一致会在压缩分支外触发，
  // 所以这三例都挂 compression 标记绕开文件级一致性（本测试只关心单语契约形状）。
  const compression = { actualBytes:1,estimateBytes:2,budgetBytes:15e6 };
  write_manifest({ monolingualPreview:true,deferredForeignObligations:[{ id:'x' }],compression });
  assert.ok(inspectRound(roundDir).manifest.monolingualPreview,'合规单语轮必须通过 inspectRound');
  write_manifest({ monolingualPreview:true,deferredForeignObligations:[],compression },['cn','en']);
  assert.throws(() => inspectRound(roundDir),/单语预览轮语言集合不合法/);
  write_manifest({ monolingualPreview:true,compression });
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
