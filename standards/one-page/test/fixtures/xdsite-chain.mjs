import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { launchChromium } from '../../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { byteDigest } from '../../src/handoff-check.mjs';
import { fileHashes } from '../../src/e-multilang/e-check.mjs';
import { checkEntry } from '../../src/stage-record.mjs';
import { buildPreviewSite, inspectRound } from '../../src/xdsite/build-preview-site.mjs';
import { deploymentPlan, checkDeployment } from '../../src/xdsite/deploy-xdsite.mjs';
import { approveXdsite, main as xdsiteMain, reviewPreview } from '../../src/xdsite/xdsite-record.mjs';
import { triageComments } from '../../src/xdsite/comment-triage.mjs';
import { runGPackage } from '../../src/g-package/g-package.mjs';
import { runHFreeze } from '../../src/h-freeze/h-freeze.mjs';
import { interruptedProcess } from '../helpers/interrupted-process.mjs';
import { inspectSiteSource } from '../../src/xdsite/build-preview-site.mjs';
import { measureStage } from '../browser-test-budget.mjs';
import { makeMemoryKv } from './comment-kv.mjs';

export async function verifyXdsiteChain(options,root) {
  const output = join(root,'xdsite');
  mkdirSync(output);
  const eRoot = dirname(options.eRecord);
  const original = fileHashes(eRoot);
  assert.throws(() => buildPreviewSite({ ...options,output:eRoot }),/物理分离/);
  assert.throws(() => buildPreviewSite({ ...options,output,fVersion:'0'.repeat(64) }),/F 验包失败/);
  const alias = join(root,'f-record-alias');
  symlinkSync(dirname(options.fRecord),alias,'junction');
  assert.throws(() => buildPreviewSite({ ...options,output,fRecord:join(alias,'stage-record.json') }),/符号链接/);
  mkdirSync(join(output,'.xdsite-build-lock'));
  assert.throws(() => buildPreviewSite({ ...options,output }),{ code:'EEXIST' });
  rmdirSync(join(output,'.xdsite-build-lock'));
  const first = buildPreviewSite({ ...options,output });
  const second = buildPreviewSite({ ...options,output });
  const round = inspectRound(first.roundDir);
  assert.equal(round.manifest.round,1);
  assert.equal(inspectRound(second.roundDir).manifest.round,2);
  assert.deepEqual(fileHashes(eRoot),original);
  for (const [file,meta] of Object.entries(round.manifest.binding.files)) {
    assert.equal(byteDigest(readFileSync(join(first.roundDir,'assets/product',file.slice(5)))),meta.sha256);
  }

  function evidence(name,value) {
    const path = join(root,'xd-' + name + '.json');
    const bytes = JSON.stringify(value);
    writeFileSync(path,bytes);
    return { [name]:path,[name + 'Sha256']:byteDigest(bytes) };
  }
  const target = { siteId:'synthetic-site',slug:'synthetic-preview',url:'https://synthetic-preview.workers.xd.team/',
    project:round.manifest.binding.project,exposure:'internal',accessMode:'org',acl:[] };
  const live = { schema:'onepage-xdsite-plugin-readback/v1',...target,deploymentId:'previous-synthetic' };
  const deploy = { ...first,...evidence('target',{ schema:'onepage-xdsite-project-target/v1',...target }),...evidence('live',live) };
  const consent = { schema:'onepage-xdsite-deploy-confirmation/v1',manifestSha256:first.manifestSha256,target,
    previousDeploymentId:live.deploymentId,basis:'合成测试，不授权上线' };
  assert.throws(() => deploymentPlan({ ...deploy,...evidence('confirmation',{ ...consent,manifestSha256:second.manifestSha256 }) }),/本轮/);
  const { plan,plugin,status } = deploymentPlan({ ...deploy,...evidence('confirmation',consent) });
  assert.equal(status,'plan-only');
  assert.equal(plugin.args.proposed.exposure,'internal');
  const receipt = { schema:'onepage-xdsite-plugin-receipt/v1',ok:true,manifestSha256:first.manifestSha256,target,
    previousDeploymentId:live.deploymentId,verifiedFiles:plan.files,previewUrl:plan.previewUrl,
    result:{ status:'succeeded',site:{ slug:target.slug },target:{ url:target.url },
      deployment:{ status:'succeeded',id:'new-synthetic',siteId:target.siteId,buildRevision:plan.sourceRevision } } };
  assert.throws(() => checkDeployment(plan,{ ...receipt,previewUrl:target.url }),/回执/);
  const proof = evidence('receipt',receipt);
  const result = approveXdsite({ ...options,...deploy,...proof,...evidence('deployConfirmation',consent),
    ...evidence('confirmation',{ schema:'onepage-xdsite-stakeholder-dialogue/v1',stakeholder:'合成测试',basis:'只验本机夹具',
      fingerprint:round.manifest.fingerprint,manifestSha256:first.manifestSha256,receiptSha256:proof.receiptSha256,previewUrl:plan.previewUrl }),
    output:join(root,'xdsite-approved') });
  const check = { ...options,expectedStage:'xdsite',expectedOutputKind:'xdsite-stakeholder-approved',expectedOutputVersion:result.version };
  const parked = first.roundDir + '.parked';
  renameSync(first.roundDir,parked);
  try {
    const verified = checkEntry(result.record,check);
    assert.ok(verified.ok,verified.reason);
    assert.equal(verified.productRoot,join(eRoot,'page'));
    const file = join(eRoot,'page','en.html');
    const bytes = readFileSync(file);
    writeFileSync(file,Buffer.concat([bytes,Buffer.from(' ')]));
    try { assert.equal(checkEntry(result.record,check).ok,false); }
    finally { writeFileSync(file,bytes); }
    if (process.env.ONEPAGE_G_BROWSER === '1') await measureStage('G pack and isolated Chromium',async () => {
      const output = join(root,'g-output');
      mkdirSync(output);
      const gOptions = { ...options,output,xdsiteRecord:result.record,xdsiteVersion:result.version };
      await assert.rejects(runGPackage({ ...gOptions,xdsiteVersion:'0'.repeat(64) }),/xdsite 验包失败/);
      const pack = await runGPackage(gOptions);
      assert.equal(pack.status,'pass',JSON.stringify(pack));
      const entry = { ...gOptions,expectedStage:'G',expectedOutputKind:'g-package',expectedOutputVersion:pack.version };
      assert.ok(checkEntry(pack.record,entry).ok,checkEntry(pack.record,entry).reason);
      const packed = join(pack.pack,'dist','en.html');
      assert.deepEqual(readFileSync(packed),bytes);
      writeFileSync(packed,Buffer.concat([bytes,Buffer.from(' ')]));
      assert.equal(checkEntry(pack.record,entry).ok,false);
      writeFileSync(packed,bytes);
      const { fingerprint,binding } = inspectSiteSource(options);
      const skip = evidence('skipConfirmation',{ schema:'onepage-g-skip-confirmation/v1',actor:'合成',basis:'仅测试',fingerprint,details:binding.approval });
      const skipOptions = { ...options,output,...skip };
      await assert.rejects(runGPackage(skipOptions),/显式/);
      await assert.rejects(runGPackage({ ...skipOptions,skipXdsite:true,skipConfirmationSha256:'0'.repeat(64) }),/SHA-256/);
      const skipped = await runGPackage({ ...skipOptions,skipXdsite:true });
      assert.equal(skipped.status,'pass',JSON.stringify(skipped));
      const checkedSkip = checkEntry(skipped.record,{ ...skipOptions,skipXdsite:true,expectedStage:'G',expectedOutputKind:'g-package',expectedOutputVersion:skipped.version });
      assert.equal(checkedSkip.manifest?.gate.kind,'approved-skip',checkedSkip.reason);
      const deliverables = join(root,'direct-h','deliverables');
      mkdirSync(deliverables,{recursive:true});
      const freeze = (g,inputs,version,previousZipSha256) => {
        const slug = 'synthetic-preview';
        const gDigest = JSON.parse(readFileSync(g.record)).output.digest;
        const confirmation = evidence('freeze-' + version,{schema:'onepage-h-freeze-confirmation/v1',slug,version,gVersion:g.version,
          gDigest,previousZipSha256,actor:'合成测试',basis:'只验本机夹具'});
        return {...inputs,slug,version,output:deliverables,gRecord:g.record,gVersion:g.version,
          confirmation:confirmation['freeze-' + version],confirmationSha256:confirmation['freeze-' + version + 'Sha256']};
      };
      const hInput = freeze(pack,gOptions,'v1.0');
      assert.throws(() => runHFreeze({...hInput,gVersion:'0'.repeat(64)}),/G 验包失败/);
      const lock = join(deliverables,'.synthetic-preview-h-lock');
      mkdirSync(lock);
      assert.throws(() => runHFreeze(hInput),{code:'EEXIST'});
      rmdirSync(lock);
      if (['darwin','linux'].includes(process.platform)) {
        const module = new URL('../../src/h-freeze/h-freeze.mjs',import.meta.url).href;
        await interruptedProcess(String.raw`
          import fs from 'node:fs';
          import {syncBuiltinESMExports} from 'node:module';
          const write = fs.writeFileSync;
          fs.writeFileSync = (path,bytes,options) => {
            if (typeof path === 'string' && path.endsWith('.zip')) {
              write(path,bytes.subarray(0,31),options);
              fs.writeSync(1,'ready\n');
              Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0);
            }
            return write(path,bytes,options);
          };
          syncBuiltinESMExports();
          const {runHFreeze} = await import(process.argv[1]);
          runHFreeze(JSON.parse(process.argv[2]));
        `,[module,JSON.stringify(hInput)],() => {
          assert.throws(() => runHFreeze(hInput),{code:'EEXIST'});
          assert.equal(existsSync(join(deliverables,'synthetic-preview-v1.0')),false);
        });
        assert.equal(existsSync(join(deliverables,'synthetic-preview-v1.0')),false);
      }
      const frozen = runHFreeze(hInput);
      assert.ok(!readdirSync(deliverables).some(name => name.includes('.work-')));
      const initialFiles = fileHashes(frozen.pack);
      assert.deepEqual(runHFreeze(hInput,{resume:true}),frozen);
      assert.deepEqual(fileHashes(frozen.pack),initialFiles);
      const hCheck = {...hInput,expectedStage:'H',expectedOutputKind:'h-freeze',expectedOutputVersion:frozen.version};
      const verifiedH = checkEntry(frozen.record,hCheck);
      assert.ok(verifiedH.ok,verifiedH.reason);
      assert.deepEqual(fileHashes(frozen.dist),fileHashes(join(pack.pack,'dist')));
      assert.throws(() => runHFreeze(hInput),/禁止覆写/);
      const next = runHFreeze(freeze(skipped,{...skipOptions,skipXdsite:true},'v1.1',byteDigest(readFileSync(frozen.zip))));
      assert.deepEqual(fileHashes(frozen.pack),initialFiles);
      assert.ok(readFileSync(join(next.pack,'handoff-evidence','changelog-from-v1.0.md')).length);
      writeFileSync(packed,Buffer.concat([bytes,Buffer.from(' ')]));
      try { assert.equal(checkEntry(frozen.record,hCheck).ok,false); }
      finally { writeFileSync(packed,bytes); }
      return pack;
    });
  } finally { renameSync(parked,first.roundDir); }

  const { createWorker } = await import(pathToFileURL(join(first.roundDir,'worker-template.js')).href);
  const kv = makeMemoryKv();
  const worker = createWorker({ getSdk:async () => ({
    getCurrentUser:() => ({ id:'reviewer',name:'合成评审' }),
    createRuntime:() => ({ kv }),
  }) });
  const types = { html:'text/html',css:'text/css',js:'text/javascript',mjs:'text/javascript',json:'application/json',otf:'font/otf' };
  const ASSETS = { fetch(request) {
    const path = new URL(request.url).pathname.slice(1);
    if (!Object.hasOwn(plan.files,'assets/' + path)) return new Response(null,{ status:404 });
    return new Response(request.method === 'HEAD' ? null : readFileSync(join(first.roundDir,'assets',path)),{
      headers:{ 'Content-Type':types[path.split('.').at(-1)] ?? 'application/octet-stream' },
    });
  } };
  // 读真实组装包，网络只走本地 Worker。仅评论故障时仍应给出本轮预览地址。
  const deliveryInputs = { ...deploy,...evidence('confirmation',consent),
    ...evidence('siteLock',{ schema:'onepage-xdsite-site-lock/v1',...target }),...proof };
  const locked = deploymentPlan(deliveryInputs).plan;
  const transport = fault => ({
    fetchImpl:(url,init) => {
      if (new URL(url).pathname === fault) return new Response('offline',{ status:503 });
      return worker.fetch(new Request(url,init),{ ASSETS });
    },
  });
  const args = Object.entries(deliveryInputs).filter(([key]) => key !== 'status' && key !== 'reviewShell')
    .flatMap(([key,value]) => ['--' + key.replace(/[A-Z]/g, c => '-' + c.toLowerCase()),value]);
  const log = console.log;
  let cliResult;
  try {
    console.log = line => { cliResult = JSON.parse(line); };
    assert.equal(await xdsiteMain('deploy',args,transport('/api/qa-comments')),0);
  } finally { console.log = log; }
  assert.equal(cliResult.status,'preview');
  const warning = cliResult.delivery;
  assert.equal(warning.previewUrl,plan.previewUrl,warning.message);
  assert.ok(warning.message.includes(plan.previewUrl));
  assert.match(warning.message,/评论异常.*修复.*复验/);
  assert.equal(warning.deploymentId,receipt.result.deployment.id);
  assert.equal(warning.round,1);
  const blocked = await reviewPreview(locked,deliveryInputs,transport('/qa-preview/'));
  assert.equal(blocked.previewAllowed,false);
  assert.equal(blocked.previewUrl,undefined);
  const otherConfig = JSON.parse(readFileSync(join(second.roundDir,'assets/qa-preview/config.json'),'utf8'));
  const currentConfig = JSON.parse(readFileSync(join(first.roundDir,'assets/qa-preview/config.json'),'utf8'));
  for (const config of [otherConfig,{ ...currentConfig,languages:['cn'] }]) {
    const stale = await reviewPreview(locked,deliveryInputs,{
      fetchImpl:(url,init) => new URL(url).pathname === '/qa-preview/config.json'
        ? Response.json(config) : transport().fetchImpl(url,init),
    });
    assert.equal(stale.previewAllowed,false,'wrong deployment config');
    assert.equal(stale.previewUrl,undefined);
    assert.ok(stale.failures.some(row => row.kind === 'qa-config'));
  }
  const recovered = await reviewPreview(locked,deliveryInputs,transport());
  assert.equal(recovered.commentRead,'passed',recovered.message);
  assert.equal(recovered.commentWrite,'unverified');
  assert.equal(recovered.failures.length,0);

  const server = createServer(async (request,response) => {
    try {
      const result = await worker.fetch(new Request('http://127.0.0.1:' + server.address().port + request.url,{
        method:request.method,headers:request.headers,
        ...(request.method === 'POST' ? { body:request,duplex:'half' } : {}),
      }),{ ASSETS });
      response.writeHead(result.status,Object.fromEntries(result.headers));
      response.end(Buffer.from(await result.arrayBuffer()));
    } catch { response.writeHead(500).end(); }
  });
  await new Promise((resolve) => server.listen(0,'127.0.0.1',resolve));
  let browser;
  try {
    ({ browser } = await launchChromium());
    const origin = 'http://127.0.0.1:' + server.address().port;
    const context = await browser.newContext({ viewport:{ width:1450,height:900 },reducedMotion:'reduce',permissions:['clipboard-read','clipboard-write'] });
    await context.route('**/*',(route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    const page = await context.newPage();
    await page.goto(origin + '/?sample=example&v=' + first.manifestSha256.slice(0,12));
    const product = page.frameLocator('#product');
    await product.locator('html[lang=zh-CN] [data-screen].is-current').waitFor();
    const initial = await product.locator('[data-screen].is-current').getAttribute('id');
    await page.locator('#next').click();
    const secondScreen = await product.locator('[data-screen].is-current:not([id="' + initial + '"])').getAttribute('id');
    await page.locator('#languages').selectOption('en');
    await page.locator('#product[data-locale-state=ready]').waitFor({ state:'visible' });
    await product.locator('html[lang=en] #' + secondScreen + '.is-current').waitFor();
    await page.locator('#share').click();
    await page.waitForFunction(() => document.getElementById('status').textContent.startsWith('已复制'));
    const shared = new URL(await page.evaluate(() => navigator.clipboard.readText()));
    assert.equal(shared.origin+shared.pathname+shared.search,origin + '/qa-preview/?v=' + first.manifestSha256.slice(0,12));
    assert.equal(new URLSearchParams(shared.hash.slice(1)).get('screen'),secondScreen);
    const fresh = await browser.newContext({ viewport:{ width:1450,height:900 },reducedMotion:'reduce' });
    try {
      await fresh.route('**/*',route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
      const opened = await fresh.newPage();
      for (const reload of [false,true]) {
        const configResponse = opened.waitForResponse(res => new URL(res.url()).pathname ===
          `/qa-preview/v${currentConfig.reviewShellVersion}-${currentConfig.commentPageId}/config.json`);
        if (reload) await opened.reload();
        else await opened.goto(shared.href);
        assert.equal((await (await configResponse).json()).siteRound,plan.round);
        await opened.frameLocator('#product').locator('html[lang=en] #' + secondScreen + '.is-current').waitFor({ state:'visible' });
        for (const selector of ['#languages','#devices','#states']) {
          assert.equal(await opened.locator(selector).inputValue(),await page.locator(selector).inputValue(),selector);
        }
      }
    } finally { await fresh.close(); }
    assert.equal(await page.locator('#simulation').isVisible(),false);
    await page.locator('#comment').fill('未定位合成意见');
    await page.locator('#comments button[type=submit]').click();
    const downloadPromise = page.waitForEvent('download');
    await page.locator('#export').click();
    const batch = JSON.parse(readFileSync(await (await downloadPromise).path()));
    assert.equal(batch.comments[0].lang,'en');
    assert.equal(batch.comments[0].screen,secondScreen);
    assert.equal(batch.comments[0].location,null);
    const additional = { ...batch,comments:[{ ...batch.comments[0],commentId:'new-comment',text:'处理期间新增' }] };
    const triage = triageComments({ round,batches:[batch,additional],decisions:{ [batch.comments[0].commentId]:{ kind:'locale',basis:'合成已确认' } } });
    assert.deepEqual(triage.comments.map(({ route,addedDuringTriage,status }) => [route,addedDuringTriage,status]),[['E',false,'unresolved'],['manual',true,'unresolved']]);
    await verifyBuiltComments(browser,origin,first.roundDir);
  } finally {
    try { await browser?.close(); } finally { await new Promise((resolve) => server.close(resolve)); }
  }
  assert.deepEqual(fileHashes(eRoot),original);
}

async function verifyBuiltComments(browser,origin,roundDir) {
  const config = JSON.parse(readFileSync(join(roundDir,'assets/qa-preview/config.json'),'utf8'));
  const button = config.nodes.find(node => node.nodeId === '10:6');
  assert.ok(button,'组装产物应保留首页下一屏按钮');
  const viewport = { width:1450,height:900 };
  const page = await browser.newPage({ viewport,reducedMotion:'reduce' });
  page.setDefaultTimeout(5000);
  await page.goto(origin + '/qa-preview/');
  const product = page.frameLocator('#product');
  const screen = product.locator('[data-screen].is-current:visible');
  const submit = async text => {
    await page.locator('#comment').fill(text);
    const [response] = await Promise.all([
      page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/qa-comments'),
      page.locator('#comments button[type=submit]').click(),
    ]);
    assert.equal(response.status(),200,'评论必须写入组装包的 Worker');
    assert.equal(new URL(response.url()).searchParams.get('pageKey'),config.commentPageId);
    const { durable,comment } = await response.json();
    assert.equal(durable,true);
    assert.equal(comment.body,text);
    await page.locator('#close-comments').click();
    return comment.meta.location;
  };
  const btn = await product.locator('#' + button.domId).boundingBox();
  await page.locator('#locate').click();
  await page.mouse.click(btn.x + btn.width / 2,btn.y + btn.height / 2);
  const point = await submit('组装包点选');
  assert.equal(point.target.domId,button.domId);
  assert.equal(point.rect,undefined);

  await page.locator('#next').click();
  await product.locator('[data-screen].is-current:visible:not(#' + point.screen + ')').waitFor();
  const screenId = await screen.getAttribute('id');
  const box = await screen.boundingBox();
  await page.locator('#locate').click();
  await page.mouse.move(box.x + box.width * .35,box.y + box.height * .3);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * .65,box.y + box.height * .6,{ steps:5 });
  await page.mouse.up();
  const area = await submit('组装包框选');
  assert.equal(area.target.domId,screenId);
  for (const [key,value] of Object.entries({ x:.35,y:.3,w:.3,h:.3 })) {
    assert.ok(Math.abs(area.rect[key] - value) < .005,key);
  }

  // 新上下文没有提交端缓存，必须从组装包的共享接口恢复评论。
  const reader = await browser.newPage({ viewport,reducedMotion:'reduce' });
  reader.setDefaultTimeout(5000);
  await reader.goto(origin + '/qa-preview/');
  await reader.reload();
  await reader.locator('#toggle-comments').click();
  const jump = reader.locator('.qc-note-jump');
  await jump.filter({ hasText:'组装包点选' }).waitFor();
  await jump.filter({ hasText:'组装包框选' }).click();
  const target = reader.frameLocator('#product').locator('#' + screenId + '.is-current');
  const fitted = await target.boundingBox();
  const highlight = await reader.locator('.qc-jump-highlight').boundingBox();
  assert.ok(Math.abs(highlight.x - fitted.x - fitted.width * .35) < 3);
  assert.ok(Math.abs(highlight.y - fitted.y - fitted.height * .3) < 3);
  assert.ok(Math.abs(highlight.width - fitted.width * .3) < 3);
  assert.ok(Math.abs(highlight.height - fitted.height * .3) < 3);
}
