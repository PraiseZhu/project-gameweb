import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadPngClass, skipWithoutPlaywright, skipWithoutPngjs } from './helpers/env.mjs';
import { compareOnePage } from '../../stop1-figma-pixel/tool/src/one-page-pixel.mjs';
import { instancePageBox } from '../src/c-page-render.mjs';
import { panelGeometry, pixelScope } from '../src/c-check/pixel-scope.mjs';
import { byteDigest } from '../src/handoff-check.mjs';
import { verifyPixelCoverage } from '../src/c-check/evidence.mjs';
import { verifyPixels } from '../src/d-proof.mjs';
import { sharedExpansion, verifySharedExpansion } from '../src/c-patch-expansion.mjs';

const box = (x,y,w,h) => ({ x,y,w,h });

test('G3 在组件根上重定位实例，并拒绝损坏的祖先坐标', () => {
  const owner = { pageBox:box(0,4320,3840,1490) };
  const root = { id:'variant',scope:'fixture',box:box(580,120,3840,1490) };
  const frame = { id:'frame',scope:'fixture',parentId:'variant',box:box(680,210,800,200),parentBox:box(100,90,800,200) };
  const leaf = { id:'leaf',scope:'fixture',parentId:'frame',box:box(700,260,50,80),parentBox:box(20,50,50,80) };
  const parentOf = ({parentId}) => parentId === 'frame' ? frame : root;
  assert.deepEqual(instancePageBox(leaf,root,owner,parentOf),box(120,4460,50,80));
  frame.parentBox.x += 1;
  assert.throws(() => instancePageBox(leaf,root,owner,parentOf),/画布几何/);
});

const viewport = {width:1920,height:1080};
const screen = { end:'pc',role:'sec',nodeId:'screen',domId:'screen',designBox:box(0,0,3840,2160) };
const initial = { end:'pc',nodeId:'initial',domId:'initial',module:'screen',
  panelState:{owner:'owner',group:'group',logicalKey:'initial',initial:true,index:0,tabOpeners:{target:'opener'}} };
const panel = { end:'pc',nodeId:'target',domId:'target',module:'screen',pageDesignBox:box(12,10,10,15),
  panelState:{owner:'owner',group:'group',logicalKey:'target',initial:false,index:1,tabOpeners:{}} };
const hiddenControl = { end:'pc',nodeId:'hidden',module:'screen',domId:'hidden',role:'btn',
  hiddenOverlay:{opener:'menu',container:'overlay',variantNodeId:'on',ownerNodeId:'source'} };
const meta = { ends:['pc'],tabBindings:[],nodes:[screen,initial,panel,hiddenControl],files:{'page/css/styles.css':{sha256:'new'}} };

test('G4/G5 分段验收拒绝遗漏展开证据或真实面板断言，C4 扩验包含变体', () => {
  const [,state] = pixelScope(meta);
  const {expectedScreenBox:bounds,panelSize:imageSize} = panelGeometry(state,viewport);
  assert.deepEqual(bounds,[6,5,5,7.5]);
  assert.deepEqual(imageSize,{width:5,height:8});
  const proof = {box:bounds,states:[['initial',false,true,true],['target',true,false,false]],selected:['button'],selectedKey:'target',hit:true};
  const log = {findings:[
    {id:'D04:screen:target:in-page', status:'pass', detail:proof},
    {id:'D04:screen:default:hidden:hidden-overlay',status:'pass',
      detail:{...hiddenControl.hiddenOverlay,end:'pc',screen:'screen',state:'default',control:'hidden',closed:true,opened:true,hit:true}},
  ]};
  const report = {pixels:[
    {evidenceType:'full-screen',screenId:'screen',caseId:'default',domId:'screen',region:null,viewport,status:'pass'},
    {evidenceType:'variant-panel',screenId:'screen',caseId:'target',domId:'target',region:null,viewport,imageSize,status:'pass',ready:{panelProof:proof}},
  ]};
  verifyPixelCoverage(meta,report,log,{});
  assert.throws(() => verifyPixelCoverage(meta,report,{findings:log.findings.slice(0,1)},{}),/隐藏例外/);
  assert.throws(() => verifyPixelCoverage(meta,report,{findings:log.findings.slice(1)},{}),/真实页面断言/);
  const expansion=sharedExpansion(meta,{'page/css/styles.css':{sha256:'old'}});
  verifySharedExpansion(meta,report,expansion);
  assert.throws(() => verifySharedExpansion(meta,{pixels:report.pixels.slice(0,1)},expansion),/缺同版/);
});

test('G5 面板 PNG 无遮罩，Stage D 校验尺寸、摘要和像素指纹', { skip: skipWithoutPngjs() }, async (context) => {
  const PNG = loadPngClass();
  const root=mkdtempSync(join(process.cwd(),'.phase-3-fixture-'));
  context.after(() => rmSync(root,{recursive:true,force:true}));
  const imageSize={width:5,height:8};
  const bytes=PNG.sync.write(new PNG(imageSize));
  const evidence={};
  const write=(name,png) => {
    writeFileSync(join(root,name),png);
    evidence[name]={sha256:byteDigest(png),bytes:png.length};
    return name;
  };
  const pixel=await compareOnePage({ reference:bytes,screenshot:bytes,viewport,imageSize,
    referenceSha256:byteDigest(bytes),binding:'c'.repeat(64),write });
  assert.equal(pixel.status,'pass');
  const report={pixels:[{...pixel,viewport,evidenceType:'variant-panel'}],evidence};
  verifyPixels(report,root);
  const changed=Buffer.from(bytes);
  changed.writeUInt32BE(9,20);
  write('actual.png',changed);
  assert.throws(() => verifyPixels(report,root),/截图尺寸/);
  await assert.rejects(compareOnePage({reference:bytes,screenshot:bytes,viewport,imageSize:{width:5,height:7},
    referenceSha256:byteDigest(bytes),binding:'c'.repeat(64),write}),/尺寸/);
});

test('G6 底栏按版面归底，真正居中的社媒栏继续居中', async () => {
  const {buildPage}=await import('../src/c-page-render.mjs');
  const scope='page';
  const root={id:'root',scope,role:'sec',label:'1',name:'sec/1',status:'determined',
    box:box(0,0,3840,2160),parentBox:box(0,0,3840,2160),pageBox:box(0,0,3840,2160)};
  const fixed=(id,x,y,w,h)=>({id,scope,role:'fix',status:'determined',parentId:'root',ancestorIds:['root'],
    box:box(x,y,w,h),parentBox:box(x,y,w,h),pageBox:box(x,y,w,h),layout:{constraints:{vertical:'CENTER',horizontal:'LEFT'}}});
  const inventory={nodes:[root,fixed('bottom',0,2022,3840,138),fixed('social',3670,755,130,650)],relations:[]};
  const page=buildPage({ends:['pc'],baseLanguage:'cn',inventories:{pc:inventory},manifest:{assets:[],fonts:[]},pairing:{}});
  const css=page.files['css/styles.css'];
  for(const [id,position] of [['bottom',/top:auto;--bottom:0rem;bottom:var\(--bottom\)/],['social',/top:calc\(\(100dvh - var\(--height\)\) \/ 2\)/]]){
    const {domId}=page.trace.nodes.find((node)=>node.nodeId===id);
    const rule=css.split('.'+domId+'{')[1].split('}')[0];
    assert.match(rule,position);
  }
});

test('G4 Chromium 拒绝缺 opener 或展开后不可点的菜单', { skip: skipWithoutPlaywright() }, async () => {
  const {launchChromium}=await import('../../stop1-figma-pixel/tool/src/resolve-playwright.mjs');
  const {prepareInstanceCapture}=await import('../src/c-check/browser-audit.mjs');
  const {browser}=await launchChromium();
  try {
    const page=await browser.newPage();
    page.setDefaultTimeout(500);
    const data={domId:'screen',hiddenOverlays:[{opener:'open',container:'menu',control:'item'}]};
    await page.setContent('<section class="is-current" id="screen"><div id="menu" hidden inert><button id="item">项</button></div></section>');
    await assert.rejects(prepareInstanceCapture(page,data), /opener|Timeout/);
    await page.setContent('<section class="is-current" id="screen"><button id="open" onclick="menu.hidden=false;menu.inert=false">开启</button>'
      + '<div id="menu" hidden inert><button id="item" style="pointer-events:none">项</button></div></section>');
    await assert.rejects(prepareInstanceCapture(page,data), /展开后控制不可点/);
  } finally { await browser.close(); }
});
