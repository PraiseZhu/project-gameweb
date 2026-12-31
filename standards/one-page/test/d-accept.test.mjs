import { reviewReply } from '../src/review-reply.mjs';
import assert from 'node:assert/strict';
import { pillowPython } from './helpers/python.mjs';
import { execFileSync } from 'node:child_process';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runAScope } from '../src/a-scope.mjs';
import { runBExtract } from '../src/b-extract.mjs';
import { runBSupplement } from '../src/b-supplement.mjs';
import { runBHandoff } from '../src/b-handoff.mjs';
import { runCAssets } from '../src/c-assets.mjs';
import { runCGenerate } from '../src/c-page-generate.mjs';
import { runCCheck } from '../src/c-check/index.mjs';
import { runCPatch } from '../src/c-patch.mjs';
import { checkEntry } from '../src/stage-record.mjs';
import { targetRegion } from '../src/c-check/pixel-scope.mjs';
import { byteDigest, HANDOFF_CONSUMER } from '../src/handoff-check.mjs';
import { projectConfigPath, writeProjectConfigAtomic } from '../src/project-config.mjs';
import { designInstruction } from '../src/d-accept.mjs';
import { inspectAcceptance, validateConfirmation, validWaiverMarker, verifyPixels } from '../src/d-proof.mjs';
import { qaFitScale } from '../qa-shell/qa-chrome.mjs';
import { framePoint } from '../qa-shell/qa-comments.mjs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { browserCaseMs, measureStage } from './browser-test-budget.mjs';

const json = (path) => JSON.parse(readFileSync(path));
const write = (path, value) => writeFileSync(path, JSON.stringify(value));
const digest = (path) => byteDigest(readFileSync(path));
const cli = fileURLToPath(new URL('../bin/d-accept.mjs', import.meta.url));
const viewport = { width:1280, height:720 };
const run = (mode, args) => JSON.parse(execFileSync(process.execPath, [cli, mode, ...args], { encoding:'utf8', timeout:10_000 }));

function fixtureRoot(context) {
  const checkout = realpathSync.native(fileURLToPath(new URL('../../..', import.meta.url)));
  const temp = join(checkout, '_tmp');
  try { mkdirSync(temp); } catch (error) { if (error.code !== 'EEXIST') throw error; }
  assert.ok(lstatSync(temp).isDirectory() && realpathSync.native(temp) === temp);
  const root = mkdtempSync(join(temp, 'd-fixture-'));
  const original = lstatSync(root);
  context.after(() => {
    const current = lstatSync(root);
    assert.ok(realpathSync.native(root) === root && current.dev === original.dev && current.ino === original.ino);
    rmSync(root, { recursive:true });
  });
  return root;
}

test('D：fitScale、iframe 坐标及确认指纹拒绝边界', () => {
  assert.equal(qaFitScale(700, 300, 1600, 900), 1 / 3);
  assert.equal(qaFitScale(0, 300, 1600, 900), null);
  const frame = { contentWindow:{ innerWidth:1280, innerHeight:720 }, getBoundingClientRect:() => ({ left:200, top:50, width:640, height:360 }) };
  assert.deepEqual(framePoint(frame, 360, 140), { x:320, y:180 });
  assert.equal(framePoint(frame, 840, 50), null);
  assert.throws(() => validateConfirmation({ schema:'onepage-d-dialogue-confirmation/v1', basis:'合成', designer:'合成', fingerprint:'old' }, 'new'), /未绑定/);
  assert.throws(() => verifyPixels({ pixels:[{ engine:{ name:'pixelmatch', version:'1' }, parameters:{ threshold:1 } }] }, '/unused'), /规则或指纹/);
  assert.throws(() => inspectAcceptance({}), /C3 验包失败/);
});

function node(id, name, x, y, width, height, children = [], extra = {}) {
  return { id, name, type:'FRAME', children, absoluteBoundingBox:{ x,y,width,height }, ...extra };
}

async function produce(context) {
  const root = fixtureRoot(context);
  const text = node('10:8','名称@field=name',160,500,250,80,[],{ type:'TEXT', characters:'首页',
    style:{ fontFamily:'One Page Fixture', fontWeight:400, fontSize:32 } });
  const art = node('10:3','img/方块',100,100,540,240,[],{ type:'VECTOR', fills:[{ type:'SOLID',color:{r:1,g:0,b:0} }] });
  const modal = node('11:1','modal/详情',200,200,1200,500,[node('11:2','grp/正文',200,200,400,180)]);
  const list = node('10:7','list/奖励@data=list:rewards',160,500,900,200,[node('10:9','item/条目@template',160,500,300,170,[text])],{ layoutMode:'HORIZONTAL' });
  const first = node('10:2','sec/1-首页',0,0,3840,2160,[art,node('10:4','btn/详情@action=details',1600,160,1000,300),
    node('10:6','switch/轮播',160,500,900,200,[list]), node('10:10','btn/下一页@action=nextCard',1150,500,240,80),
    node('10:11','btn/上一页@action=previousCard',1150,620,240,80)]);
  const second = node('10:5','sec/2-后页',0,2200,3840,2160);
  const document = { id:'1:2',name:'D fixture',type:'CANVAS',children:[node('10:1','cn_pc',0,0,3840,4360,[first,second]),modal] };
  const fetchImpl = async (address) => {
    const url = new URL(address);
    if (url.hostname === 'd.fixture') return new Response('<svg xmlns="http://www.w3.org/2000/svg" width="540" height="240" viewBox="0 0 540 240"><path fill="red" d="M0 0H540V240H0Z"/></svg>');
    assert.equal(url.hostname, 'api.figma.com');
    if (url.pathname.endsWith('/nodes')) return Response.json({ version:'123',nodes:{ '1:2':{ document } } });
    assert.equal(url.pathname, '/v1/images/DTEST');
    assert.equal(url.searchParams.get('ids'), art.id);
    return Response.json({ images:{ [art.id]:'https://d.fixture/art.svg' } });
  };
  const scope = { url:'https://www.figma.com/design/DTEST/fixture?node-id=1-2', languages:'cn', baseLanguage:'cn', platform:'pc',
    runRoot:join(root,'producer'), tokenValue:'d-fixture-token', fetchImpl };
  const draft = await runAScope(scope);
  assert.ok(draft.ok, JSON.stringify(draft));
  const args = { ...scope, runDir:draft.runDir };
  const font = readFileSync(new URL('./fixtures/fonts/one-page-static.otf', import.meta.url));
  const configPath = projectConfigPath(scope.runRoot,'DTEST','1:2');
  writeProjectConfigAtomic(configPath, { actions:{ details:{ type:'open-modal', targets:['modal/详情'] },
    nextCard:{ type:'next-page', targets:['switch/轮播'] }, previousCard:{ type:'previous-page', targets:['switch/轮播'] } },
    bindings:{ 'sec/1::switch/轮播':{ pagination:{ kind:'cards', list:'list/奖励', perPage:2 } } },
    fonts:{ faces:{ 'One Page Fixture/400':{ cn:'base' } }, resources:{ base:{ file:'base.otf', format:'otf', weights:[400], source:'fixture', license:'fixture license', digest:'sha256:' + byteDigest(font) } } } });
  writeFileSync(join(configPath,'..','base.otf'),font);
  const confirmed = await runAScope({ ...args, shownFp:draft.fingerprintPrefix, confirmQuote:'合成测试确认', confirmSource:'test' });
  assert.ok(confirmed.ok, JSON.stringify(confirmed));
  const b1 = await runBExtract(args);
  assert.ok(b1.ok, JSON.stringify(b1));
  const b2 = await runBSupplement({ ...args, fontDiscovery:{ directories:[] } });
  assert.equal(b2.result, 'pass', JSON.stringify(b2));
  const b3 = runBHandoff({ runDir:args.runDir, b2Version:json(b2.supplementPath).version });
  assert.ok(b3.ok, JSON.stringify(b3));
  const upstream = { pack:b3.pack, expectVersion:b3.version, scopeVersion:b3.scopeVersion, consumerContract:HANDOFF_CONSUMER };
  const c1 = await runCAssets({ ...upstream, runDir:join(root,'c1'), fetchImpl, tokenValue:scope.tokenValue, python:pillowPython() });
  assert.ok(c1.ok, JSON.stringify(c1));
  const c2 = runCGenerate({ ...upstream, runDir:join(root,'c2'), assetsPack:c1.pack, assetsVersion:c1.version, assetsSha256:c1.manifestSha256 });
  assert.ok(c2.ok, JSON.stringify(c2));
  const meta = json(join(c2.pack,'c2-build-meta.json'));
  return { root, b3, c2, meta, art:meta.nodes.find((item) => item.nodeId === art.id), open:meta.nodes.find((item) => item.nodeId === '10:4') };
}

function references(root, meta, art, designDigest) {
  const dir = mkdtempSync(join(root,'ref-'));
  const screens = meta.nodes.filter((item) => item.role === 'sec').map((screen, index) => {
    const region = index === 0 ? targetRegion(meta, screen, art, viewport).region : null;
    const actions = meta.nodes.filter((item) => item.module === screen.nodeId && item.nodeId === '10:4');
    const rectangles = [...(region ? [['red',region]] : []), ...actions.map((action) => ['#efefef',targetRegion(meta,screen,action,viewport).region])];
    const bytes = execFileSync(pillowPython(),['-B','-c','from PIL import Image, ImageDraw; import json,sys; image=Image.new("RGB",(1280,720),"white"); [(ImageDraw.Draw(image).rectangle((x,y,x+w-1,y+h-1),fill=color)) for color,(x,y,w,h) in json.loads(sys.argv[1])]; image.save(sys.stdout.buffer,"PNG")',JSON.stringify(rectangles)]);
    const path = 'screen-' + index + '.png';
    writeFileSync(join(dir,path),bytes);
    return { end:screen.end, nodeId:screen.nodeId, viewport, path, sha256:byteDigest(bytes), local:[
      ...(region ? [{ domId:art.domId, region }] : []),
      ...actions.map((action) => ({ domId:action.domId,region:targetRegion(meta,screen,action,viewport).region })) ] };
  });
  const index = join(dir,'index.json');
  write(index,{ schema:'onepage-pixel-reference/v1',baseLanguage:meta.baseLanguage,scopeVersion:meta.scopeVersion,b3Digest:meta.b3.digest,c4DesignDigest:designDigest,screens });
  return { references:index, referencesSha256:digest(index) };
}

function cliArgs({ check, pagePack, pageVersion, checkVersion, scopeVersion }) {
  return ['--check',check,'--page-pack',pagePack,'--page-version',pageVersion,'--check-version',checkVersion,'--scope-version',scopeVersion];
}

test('D Chromium：同版 C3、外置 QA 样例/定位/焦点、C4 局部确认、CLI 签发及漂移阻断',
  { skip:process.env.ONEPAGE_D_BROWSER !== '1', timeout:browserCaseMs }, async (context) => {
    const { root,b3,c2,meta,art,open } = await produce(context);
    const out = join(root,'check');
    mkdirSync(out);
    const inputs = { scopeVersion:b3.scopeVersion, handoffPack:b3.pack, consumerContract:HANDOFF_CONSUMER };
    const checked = await measureStage('D C3 signed input',() => runCCheck({ ...inputs, pack:c2.pack, expectVersion:c2.version, out, ...references(root,meta,art) }));
    assert.equal(checked.status,'pass',JSON.stringify(checked.rounds[0].problems));
    const options = { check:join(checked.rounds[0].root,'stage-record.json'), pagePack:c2.pack, pageVersion:c2.version,
      checkVersion:checked.rounds[0].version, scopeVersion:b3.scopeVersion };
    const accepted = run('accept',cliArgs(options));
    assert.equal(accepted.binding.stage,'C3');
    const { startPreview } = await import('../src/d-preview.mjs');
    const preview = await startPreview({ ...options, ...inputs });
    const { browser } = await launchChromium();
    try {
      await measureStage('D Chromium preview',async () => {
        const page = await browser.newPage({ viewport, reducedMotion:'reduce', acceptDownloads:true });
        await page.goto(preview.url);
        const frame = () => page.frames().find((item) => item.url().includes('/product/'));
        await page.waitForFunction(() => document.querySelector('iframe').contentDocument?.documentElement.dataset.dataState === 'unpublished');
        assert.equal(await page.locator('#simulation').isVisible(),false);
        assert.equal(new URL(frame().url()).search,'');
        await frame().locator('#' + open.domId).click();
        await frame().locator('[role=dialog]').waitFor({ state:'visible' });
        await page.locator('#next').click();
        assert.equal(await frame().locator('[role=dialog]').isVisible(),false);
        await frame().locator('[data-screen="2"].is-current').waitFor();
        await page.locator('#previous').click();
        await frame().locator('#' + open.domId).click();
        await page.locator('#comment').focus();
        await page.keyboard.press('Escape');
        assert.equal(await frame().locator('[role=dialog]').isVisible(),false);
        assert.equal(await frame().evaluate(() => document.activeElement.id),open.domId);
        assert.equal(await frame().evaluate(() => document.querySelector('[data-screen]').dispatchEvent(new Event('copy',{ bubbles:true,cancelable:true }))),false);
        assert.equal(await page.locator('#comment').evaluate((textarea) => textarea.dispatchEvent(new Event('copy',{ bubbles:true,cancelable:true }))),true);
        const box = await frame().locator('#' + art.domId).boundingBox();
        await page.locator('#locate').click();
        await page.mouse.click(box.x + box.width / 2,box.y + box.height / 2);
        await page.locator('#comment').fill('调低不透明度');
        await page.locator('[type=submit]').click();
        await page.locator('#comment').fill('未定位意见');
        await page.locator('[type=submit]').click();
        const download = page.waitForEvent('download');
        await page.locator('#export').click();
        const exported = join(root,'comments.json');
        await (await download).saveAs(exported);
        const comments = json(exported);
        assert.equal(comments.fingerprint,accepted.fingerprint);
        assert.equal(comments.located[0].location.target.domId,art.domId);
        assert.deepEqual(comments.unlocated,[{ text:'未定位意见', location:null }]);
        assert.equal(comments.located[0].location.caseId,'default');
        await page.locator('#data-menu summary').click();
        for (const [name,state] of [['empty-list','ready'],['request-failure','unavailable'],['request-missing','unpublished'],['list-many','ready'],['success-full','ready']]) {
          const option = page.locator('#states option[data-scenario="'+name+'"]');
          assert.equal(await option.count(),1, name);
          const old = frame().url();
          await page.locator('#states').selectOption(await option.getAttribute('value'));
          await page.waitForFunction(({ state,old }) => {
            const iframe = document.querySelector('iframe');
            return iframe.src !== old && iframe.contentDocument?.URL === iframe.src
              && iframe.contentDocument.documentElement?.dataset.dataState === state && iframe.dataset.localeState === 'ready';
          },{ state,old });
          const next = meta.nodes.find((node) => node.nodeId === '10:10');
          if (name === 'list-many') await frame().locator('#' + next.domId).waitFor({ state:'visible' });
          if (name === 'empty-list') assert.equal(await frame().locator('#' + next.domId).isVisible(),false);
          assert.equal(await page.locator('#simulation').isVisible(),true);
        }
        assert.equal((await fetch(new URL('/qa-preview/approve',preview.url),{ method:'POST' })).status,405);
        assert.equal((await fetch(new URL('/product/real/cn.html?product=1',preview.url))).status,404);
        await page.goto(new URL('../qa-shell/index.html',import.meta.url).href);
        assert.equal(await page.locator('#review').isVisible(),false);
        assert.match(await page.locator('#status').textContent(),/file:\/\//);
      });
    } finally { await browser.close(); await preview.close(); }
    assert.deepEqual(run('accept',cliArgs(options)),accepted);
    const current = inspectAcceptance(options);
    const { end,module,nodeId,domId } = art;
    const request = { target:{ end,module,nodeId,domId }, property:'opacity', value:0.55, caseId:'default', basis:'合成设计确认区域', fingerprint:accepted.fingerprint };
    assert.throws(() => designInstruction(current,{ ...request, caseId:'other' }),/未|必须/);
    const design = join(root,'design.json');
    write(design,designInstruction(current,request));
    const designSha256 = digest(design);
    const patchRoot = join(root,'patch');
    mkdirSync(patchRoot);
    const patched = await measureStage('D C4 designer-confirmed area',() => runCPatch({ ...inputs, ...options, baseCheck:options.check, baseCheckVersion:options.checkVersion,
      runDir:patchRoot,designPath:design,designSha256,...references(root,meta,art,designSha256) }));
    assert.equal(patched.result,'pass',JSON.stringify(patched));
    const after = { ...options, pagePack:join(patched.pack,'build'), check:join(patched.pack,'check/stage-record.json'),
      pageVersion:patched.pageVersion, checkVersion:patched.version };
    const repass = run('accept',cliArgs(after));
    assert.equal(repass.binding.stage,'C4');
    const confirmation = join(root,'confirmation.json');
    write(confirmation,{ schema:'onepage-d-dialogue-confirmation/v1',designer:'合成设计师',basis: reviewReply('D', repass.fingerprint),fingerprint:repass.fingerprint });
    const approvalRoot = join(root,'approval');
    mkdirSync(approvalRoot);
    const approveArgs = ['--confirmation',confirmation,'--confirmation-sha256',digest(confirmation),'--output',join(approvalRoot,'d1')];
    assert.throws(() => run('approve',[...cliArgs(options),...approveArgs]),/未绑定/);
    const approval = run('approve',[...cliArgs(after),...approveArgs]);
    const gate = { ...after,expectedStage:'D',expectedOutputKind:'d-design-approved',expectedOutputVersion:approval.version };
    assert.equal(checkEntry(approval.record,gate).ok,true);
    const report = json(join(patched.pack,'check/check-report.json'));
    const actual = join(patched.pack,'check',report.pixels.find((pixel) => pixel.designMasks?.length).artifacts.actual);
    const shot = readFileSync(actual);
    writeFileSync(actual,Buffer.alloc(0));
    assert.equal(checkEntry(approval.record,gate).ok,false);
    writeFileSync(actual,shot);
    const html = join(after.pagePack,'page/cn.html');
    writeFileSync(html,Buffer.concat([readFileSync(html),Buffer.from(' ')]));
    assert.equal(checkEntry(approval.record,gate).ok,false);
  });

// —— small-element 硬门与人工豁免的并口（main 合并引入的小元素判定必须让位于
// 已经通过验收链核验的合法豁免；伪造或残缺标记不得跳过）——
test('D 验包小元素硬门：合法豁免放行，无豁免拒绝，伪造残缺豁免仍拒绝', async (context) => {
  const { loadPngClass, skipWithoutPngjs } = await import('./helpers/env.mjs');
  const PNG = loadPngClass();
  if (!PNG) { context.diagnostic('需要本地 pngjs'); return; }
  const { compareOnePage } = await import('../../stop1-figma-pixel/tool/src/one-page-pixel.mjs');
  const smallViewport = { width: 60, height: 60 };
  const paint = (mutate) => {
    const png = new PNG({ width: 60, height: 60 });
    for (let y = 0; y < 60; y += 1) for (let x = 0; x < 60; x += 1) {
      const i = (y * 60 + x) * 4;
      png.data[i] = 128; png.data[i + 1] = 128; png.data[i + 2] = 128; png.data[i + 3] = 255;
    }
    if (mutate) for (const [x, y] of [[30, 30], [31, 30], [30, 31], [31, 31], [32, 30], [30, 32], [32, 32], [31, 31], [33, 33], [29, 29]]) {
      const i = (y * 60 + x) * 4;
      png.data[i] = 255; png.data[i + 1] = 0; png.data[i + 2] = 0;
    }
    return PNG.sync.write(png);
  };
  const ref = paint(false);
  const act = paint(true);
  const root = mkdtempSync(join(realpathSync.native(fileURLToPath(new URL('../../..', import.meta.url))), '_tmp', 'd-waiver-'));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(root, { recursive: true });
  const evidence = {};
  const write = (name, png) => {
    writeFileSync(join(root, name), png);
    evidence[name] = { sha256: byteDigest(png), bytes: png.length };
    return name;
  };
  const binding = 'c'.repeat(64);
  const basePixel = await compareOnePage({ reference: ref, screenshot: act, viewport: smallViewport,
    referenceSha256: byteDigest(ref), binding, write });
  // 约 2.8% 差异率，高于大元素 6% 上限的一半以下？——实测差异位置全部在图形内部，
  // pagePixelsPass 必须判 fail（差异不在图形边缘），但 ratio 本身低于任何上限。
  // 需要内部差异被 small-element 硬门拦截：先把差异率抬过 6% 大元素上限、不超过 12% 小元素上限。
  const paintHeavy = () => {
    const png = PNG.sync.read(act);
    for (let y = 21; y < 38; y += 1) for (let x = 21; x < 38; x += 1) {
      const i = (y * 60 + x) * 4;
      png.data[i] = 255; png.data[i + 1] = 0; png.data[i + 2] = 0;
    }
    return PNG.sync.write(png);
  };
  writeFileSync(join(root, 'actual.png'), paintHeavy());
  const heavy = readFileSync(join(root, 'actual.png'));
  evidence['actual.png'] = { sha256: byteDigest(heavy), bytes: heavy.length };
  const pixel = await compareOnePage({ reference: ref, screenshot: heavy, viewport: smallViewport,
    referenceSha256: byteDigest(ref), binding, write });
  assert.ok(pixel.differingPixels / pixel.effectivePixels > 0.06, '差异率必须超过大元素上限（预置条件）');
  assert.ok(pixel.differingPixels / pixel.effectivePixels <= 0.12, '差异率必须在小元素上限内（预置条件）');

  const legitWaiver = {
    kind: 'manual-waiver-with-reason',
    reason: '合成测试：几何对齐误差 ≤0.5px，差异来自 Figma 与 Chrome 光栅相位差异，用户确认人工豁免，预览页显著标注由人复核',
    decidedBy: 'user-via-test', decidedAt: '2026-12-10T09:00:00.000Z',
    geometryMaxErrorPx: 0.5, previewFlagRequired: true, originalStatus: 'fail',
    reviewedBy: 'user', reviewedAt: '2026-12-10T12:00:00Z',
  };
  const targetKey = ['screen', 'default', 'badge-test'].join(':');
  const makeReport = (waiver, findingWaiver = waiver) => {
    const row = { ...pixel, viewport: smallViewport, screenId: 'screen', caseId: 'default', domId: 'badge-test' };
    if (waiver) { row.status = 'pass'; row.waiver = waiver; }
    const findings = waiver ? [{ id: 'D04:' + targetKey, status: 'pass', detail: { waiver: findingWaiver } }] : [];
    return { pixels: [row], findings, evidence: { ...evidence } };
  };

  // 1. 无豁免：小元素内部差异必须被新判定拦下（main 语义不放松）
  assert.throws(() => verifyPixels(makeReport(null), root), /小元素差异不在图形边缘|整数像素错位|差异率/);
  // 2. 合法豁免：跳过 small-element 硬门，整体验收通过
  verifyPixels(makeReport(legitWaiver), root);
  // 3. 伪造豁免（kind 不对）仍然拒绝
  assert.throws(() => verifyPixels(makeReport({ ...legitWaiver, kind: 'self-declared' }), root), /小元素差异不在图形边缘|整数像素错位|差异率/);
  // 4. 残缺豁免（缺 geometryMaxErrorPx）仍然拒绝
  const incomplete = { ...legitWaiver };
  delete incomplete.geometryMaxErrorPx;
  assert.throws(() => verifyPixels(makeReport(incomplete), root), /小元素差异不在图形边缘|整数像素错位|差异率/);
  // 5. 残缺豁免（reviewedBy 有 reviewedAt 无）仍然拒绝
  assert.throws(() => verifyPixels(makeReport({ ...legitWaiver, reviewedAt: undefined }), root), /小元素差异不在图形边缘|整数像素错位|差异率/);
  // 6. 空套话 reason（无实质三点说明）仍然拒绝
  assert.throws(() => verifyPixels(makeReport({ ...legitWaiver, reason: '用户说豁免' }), root), /小元素差异不在图形边缘|整数像素错位|差异率/);

  // 6b. 复核字段与 finding 豁免标记不一致仍然拒绝（三方对账口径）
  verifyPixels(makeReport(legitWaiver), root);
  assert.throws(() => verifyPixels(makeReport(legitWaiver, { ...legitWaiver, reviewedBy: 'someone-else' }), root), /小元素差异不在图形边缘|整数像素错位|差异率/);
  // 6c. finding 豁免标记残缺（kind 伪造）仍然拒绝
  assert.throws(() => verifyPixels(makeReport(legitWaiver, { ...legitWaiver, kind: 'self-declared' }), root), /小元素差异不在图形边缘|整数像素错位|差异率/);

  // —— vacuousOwnText 行内形状守卫（非指纹字段伪造面）——
  {
    // 真数据形状：合法 vacuous 行 = diff=0 + eff=1 + 全 live-text/pass 证据遮罩铺满区域 + 无 designMasks。
    // 此处用合成数据：60×60 全屏行，单条遮罩铺满全屏。
    const vacEvidence = { binding, kind: 'live-text', result: 'pass', domId: 'copy-test', digest: 'f'.repeat(64) };
    const fullMask = { rect: [0, 0, 60, 60], evidence: vacEvidence };
    // 构造一个「文本铺满」的对比：reference 与 actual 完全一致（diff=0），
    // 由 compareOnePage 产出合法的指纹与证据，再叠加 vacuous 形态字段。
    const vacRoot = mkdtempSync(join(realpathSync.native(fileURLToPath(new URL('../../..', import.meta.url))), '_tmp', 'd-vac-'));
    context.after(() => rmSync(vacRoot, { recursive: true, force: true }));
    const vacEvidenceMap = {};
    const makeWriter = (sub) => {
      mkdirSync(join(vacRoot, sub), { recursive: true });
      return (name, png) => {
        writeFileSync(join(vacRoot, sub, name), png);
        vacEvidenceMap[sub + '/' + name] = { sha256: byteDigest(png), bytes: png.length };
        return sub + '/' + name;
      };
    };
    const vacWrite = makeWriter('full');
    const halfWrite = makeWriter('half');
    // compareOnePage 自行校验遮罩：evidence.binding 必须等于该行 binding、digest 必须 64 位 hex。
    // 用满屏遮罩产出 effectivePixels=0 → C3 口径抬成 1；这里直接调 compareOnePage 拿合法行。
    const vacRow = await compareOnePage({ reference: ref, screenshot: ref, viewport: smallViewport,
      referenceSha256: byteDigest(ref), binding, textMasks: [fullMask], ownTextDomIds: ['copy-test'], write: vacWrite });
    assert.equal(vacRow.vacuousOwnText, true, '预置：合成行应为 vacuous（compareOnePage 同口径）');
    const vacRep = { pixels: [{ ...vacRow, viewport: smallViewport }], evidence: { ...vacEvidenceMap }, findings: [] };
    // 正：合法 vacuous 行 verifyPixels 通过（跳过小元素硬门；comparePngs 对满遮罩必 false，恰好证明跳过生效）
    verifyPixels(vacRep, vacRoot);
    // 反 1：形状篡改 effectivePixels=2 → 形状不符走硬门 → 满遮罩 comparePngs 必拒
    const bad1 = JSON.parse(JSON.stringify(vacRep));
    bad1.pixels[0].effectivePixels = 2;
    assert.throws(() => verifyPixels(bad1, vacRoot), /小元素差异不在图形边缘|整数像素错位/);
    // 反 2：把 evidence.result 改成 fail —— evidence 是指纹输入，指纹不符先拒（纵深：行内守卫也在）
    const bad2 = JSON.parse(JSON.stringify(vacRep));
    bad2.pixels[0].textMasks[0].evidence.result = 'fail';
    assert.throws(() => verifyPixels(bad2, vacRoot), /规则或指纹|小元素/);
    // 反 3：遮罩只盖一半（重算指纹不可能——遮罩是指纹输入，这里直接验证守卫逻辑：
    // 用 compareOnePage 合法产出半遮罩行，它不会记 vacuous，effectivePixels 是真实值；
    // 攻击者只能改 vacuousOwnText/diff/eff 三个非指纹字段，形状永远凑不齐）
    const halfMask = { rect: [0, 0, 60, 30], evidence: vacEvidence };
    const halfRow = await compareOnePage({ reference: ref, screenshot: ref, viewport: smallViewport,
      referenceSha256: byteDigest(ref), binding, textMasks: [halfMask], ownTextDomIds: ['copy-test'], write: halfWrite });
    assert.notEqual(halfRow.vacuousOwnText, true, '预置：半遮罩行不应是 vacuous');
    const bad3row = { ...halfRow, viewport: smallViewport, vacuousOwnText: true, differingPixels: 0, effectivePixels: 1 };
    const bad3 = { pixels: [bad3row], evidence: { ...vacEvidenceMap }, findings: [] };
    // 行内守卫的覆盖率校验必须拒绝：半遮罩行被伪造成 vacuous 形状时，
    // 覆盖率 1800 < 3600，唯一拦截点就是覆盖率守卫（diff=0 时硬门本会放行）。
    // 旁证：硬门对「满遮罩面积」本身也有上限口径（mask 超 40% 拒），
    // 但伪造者借 vacuous 跳过的是这道门——守卫必须在更前面挡住。
    assert.throws(() => verifyPixels(bad3, vacRoot), /小元素差异不在图形边缘|整数像素错位|规则或指纹/);
    // 反 4：guard 逻辑的旁证——同一份行但 vacuousOwnText=false（不伪造形状）时
    // 覆盖率守卫不适用、走硬门：半遮罩超 40% 上限，硬门同样拒。两道口都立着。
    assert.throws(() => verifyPixels({ pixels: [{ ...bad3row, vacuousOwnText: false }], evidence: { ...vacEvidenceMap }, findings: [] }, vacRoot), /小元素差异不在图形边缘|整数像素错位/);
  }

  // validWaiverMarker 单元校验
  assert.equal(validWaiverMarker(legitWaiver), true);
  assert.equal(validWaiverMarker(null), false);
  assert.equal(validWaiverMarker({ ...legitWaiver, originalStatus: 'pass' }), false);
  assert.equal(validWaiverMarker({ ...legitWaiver, previewFlagRequired: false }), false);
  assert.equal(validWaiverMarker({ ...legitWaiver, decidedAt: 'not-a-date' }), false);
});
