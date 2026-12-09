import assert from 'node:assert/strict';
import { skipWithoutPlaywright, skipWithoutPngjs } from './helpers/env.mjs';
import test from 'node:test';
import { createRequire } from 'node:module';
import { launchChromium, resolveModule } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { buildPage } from '../src/c-page-render.mjs';
import { auditHover, auditOverlaySpace, dialogCloseAnchor, railEdgeFact } from '../src/c-check/browser-audit.mjs';
import { indicatorRule, replayIndicatorEvidence } from '../src/c-check/indicator-reference.mjs';
import { viewportRail } from '../src/viewport-layout.mjs';
import { sha256Hex } from '../src/canonical.mjs';
import { byteDigest } from '../src/handoff-check.mjs';

function stylesheet() {
  const box={x:0,y:0,w:3840,h:2160};
  const screen={id:'screen',role:'sec',name:'sec',scope:'page',status:'determined',box,parentBox:box,pageBox:box};
  const product=buildPage({baseLanguage:'cn',ends:['pc'],inventories:{pc:{nodes:[screen],relations:[]}},
    manifest:{assets:[],fonts:[]},pairing:{}});
  return product.files['css/styles.css'];
}

test('只对贴边且占满宿主的固定条启用通栏', () => {
  const host={role:'sec',box:{w:800,h:450}};
  const node={role:'fix',parentBox:{x:0,y:0,w:800,h:50}};
  assert.equal(viewportRail(node,host),'top');
  assert.equal(viewportRail({...node,parentBox:{...node.parentBox,y:400}},host),'bottom');
  for (const role of ['bg','kv','title']) assert.equal(viewportRail({...node,role},host),null);
  assert.equal(viewportRail({...node,parentBox:{x:24,y:400,w:752,h:50}},host),null);
  assert.equal(viewportRail({...node,parentBox:{x:4,y:400,w:792,h:50}},host),null);
  assert.equal(viewportRail({...node,parentBox:{x:0,y:201,w:800,h:50}},host),null);
});

test('独立指示条重放拒绝一目标像素偏移、缺少锁版图层及伪造统计', { skip: skipWithoutPngjs() }, () => {
  const PNG=createRequire(import.meta.url)(resolveModule('pngjs')).PNG;
  const pixels=(w,h,art)=>{
    const image=new PNG({width:w,height:h});
    for (let y=0;y<h;y++) for (let x=0;x<w;x++) image.data.set(art(x,y),(y*w+x)*4);
    return PNG.sync.write(image);
  };
  const bg=[20,30,44,255], ink=[230,238,255,255];
  const assets={
    bg:pixels(16,8,()=>bg), art:pixels(2,2,()=>ink),
    native:pixels(16,8,(x,y)=>y>=2 && y<4 && ([2,3,10,11].includes(x))?ink:bg),
    half:pixels(8,4,(x,y)=>y===1 && [1,5].includes(x)?ink:bg),
  };
  const source=(nodeId,path)=>({nodeId,path,sha256:byteDigest(assets[path])});
  const layer=(nodeId,box,stage)=>({nodeId,box,stage,clip:[0,0,16,8],scale:1,bounds:'layout'});
  const background=layer('background',[0,0,16,8],'sibling');
  const art=x=>layer('segment',[x,2,2,2],'arrow');
  const plan={obligationId:'declared',domId:'track',region:[0,0,8,4],dimensions:[16,8],divisor:2,
    before:[background,art(2),art(10)],after:[background,art(6)]};
  const bind=layer=>({...layer,...source(layer.nodeId,layer.stage==='arrow'?'art':'bg')});
  const proof={fileVersion:'locked',sampler:indicatorRule,ruleDigest:sha256Hex(indicatorRule),
    native:source('screen','native'),source:source('screen','half'),
    plans:[{...plan,before:plan.before.map(bind),after:plan.after.map(bind)}]};
  const replay=(receipt,record)=>replayIndicatorEvidence(receipt,[plan],{nodeId:'screen'},'locked',path=>assets[path],undefined,record);
  const result=PNG.sync.read(replay(proof,true));
  assert.deepEqual([...result.data.subarray((8+3)*4,(8+4)*4)],ink);
  assert.deepEqual([...result.data.subarray((8+1)*4,(8+2)*4)],bg);
  assert.deepEqual([...result.data.subarray(0,4)],bg);
  assert.doesNotThrow(()=>replay(proof,false));
  const shifted=structuredClone(proof);
  shifted.plans[0].after[1].box[0]+=2;
  assert.throws(()=>replay(shifted,false),/几何不符/);
  const altered=structuredClone(proof);
  altered.plans[0].stats.partialEdges++;
  assert.throws(()=>replay(altered,false),/统计与记录不符/);
  assert.throws(()=>replay({...proof,native:{...proof.native,sha256:'0'.repeat(64)}},false),/源图 SHA-256/);
});

test('深色和纯白图形按钮提亮、复原、禁用与键盘可见聚焦均可观察', { skip: skipWithoutPlaywright() },async()=>{
  const {browser}=await launchChromium();
  try {
    const page=await browser.newPage({viewport:{width:1200,height:750}});
    await page.setContent('<style>'+stylesheet()+'</style><div style="margin:60px;background:#12141e">'
      +[['dark','#252732',''],['white','#fff',''],['disabled','#fff',' disabled']].map(([id,color,disabled])=>
        '<button id="'+id+'" style="margin:12px;padding:16px" data-action'+disabled+'><svg width="32" height="32">'
        +'<path shape-rendering="crispEdges" d="M16 8 L24 16 L16 24 L8 16 Z" fill="'+color+'"/></svg></button>').join('')+'</div>');
    for (const id of ['dark','white','disabled']) {
      const audit=await auditHover(page,'#'+id);
      assert.equal(audit.ok,true,JSON.stringify(audit));
      assert.equal(audit.pixels.changed>0,id!=='disabled');
      assert.equal(audit.pixels.unrestored,0);
      assert.equal(audit.pixels.blankCorners,4);
      assert.equal(audit.pixels.cornerChanges,0);
      assert.equal(audit.pixels.sha256[0],audit.pixels.sha256[2]);
    }
    const invisible=await page.addStyleTag({content:'button#white:hover{filter:brightness(1.12) drop-shadow(0 0 0 transparent)}'});
    const unchanged=await auditHover(page,'#white');
    assert.notEqual(unchanged.before.filter,unchanged.hovered.filter);
    assert.equal(unchanged.pixels.changed,0);
    assert.equal(unchanged.ok,false);
    await invisible.evaluate(node=>node.remove());
    await page.addStyleTag({content:'button#white:hover{box-shadow:0 0 0 3px black}'});
    assert.equal((await auditHover(page,'#white')).ok,false);
  } finally {await browser.close();}
});

test('经典滚动条环境下菜单末项可命中且隐藏两轴原生滚动条', { skip: skipWithoutPlaywright() },async()=>{
  const {browser}=await launchChromium(null,{ignoreDefaultArgs:['--hide-scrollbars'],args:['--disable-features=OverlayScrollbar,OverlayScrollbars']});
  try {
    const page=await browser.newPage({viewport:{width:1200,height:400}});
    await page.setContent('<style>'+stylesheet()+'</style><style>'
      +'#opener{position:absolute;top:183px;height:34px}#sample {position:absolute;top:217px;margin:0;width:250px;height:150px;--menu-height:400px;--menu-space:150px}'
      +'#sample button{display:block;height:34px;width:100px}#classic{width:100px;height:40px;overflow:scroll;}'
      +'#classic::-webkit-scrollbar{width:16px;height:16px}</style><button id="opener">菜单</button><div id="classic"><div style="width:180px;height:90px"></div></div>'
      +'<div id="sample" class="menu-panel" data-menu>'+Array.from({length:10},(_,i)=>'<button id="item'+i+'">Item</button>').join('')+'</div>');
    assert.equal(await page.locator('#classic').evaluate(node=>node.offsetWidth-node.clientWidth),16);
    const result=await auditOverlaySpace(page.locator('#sample'),page.locator('#opener'));
    assert.equal(result.ok,true,JSON.stringify(result));
    assert.equal(result.last,'item9');
    assert.equal(result.scrollable,true);
    assert.equal(result.fits,false);
    assert.equal(result.gutter[0],0);
    assert.equal(result.hit,true);
    await page.addStyleTag({content:'#sample{scrollbar-width:auto}#sample::-webkit-scrollbar{display:block;width:16px}'});
    assert.equal((await auditOverlaySpace(page.locator('#sample'),page.locator('#opener'))).ok,false);
  } finally {await browser.close();}
});

test('全屏弹窗短视口滚至末项时关闭按钮留在同一弹窗且保持命中', { skip: skipWithoutPlaywright() },async()=>{
  const {browser}=await launchChromium();
  try {
    const page=await browser.newPage({viewport:{width:320,height:568}});
    await page.setContent('<style>'+stylesheet()+'</style><style>'
      +'#dialog{--overlay-width:320px;--overlay-height:760px;--nav-content-bottom:694px;--nav-top-room:30px;'
      +'--nav-original-gap:10px;--nav-gaps:2;--dialog-close-top:20px;--dialog-close-left:268px;--dialog-close-right:16px}'
      +'#close{width:36px;height:36px}#first,#last{position:absolute;left:40px;width:220px;height:44px}'
      +'#first{top:180px}#last{top:644px}</style>'
      +'<button id="opener">菜单</button><dialog id="dialog" class="overlay overlay-fullscreen" data-nav-dialog popover><button id="close" data-dialog-close>关闭</button>'
      +'<div class="overlay-content" data-overlay-content><div class="overlay-layout"><button id="first">导航</button>'
      +'<button id="last">底部链接</button></div></div></dialog>');
    await page.locator('#dialog').evaluate(node=>node.showPopover());
    const dialog=page.locator('#dialog');
    const fact=await auditOverlaySpace(dialog,page.locator('#opener'));
    assert.equal(fact.ok,true,JSON.stringify(fact));
    assert.equal(fact.scrollable,true);
    assert.equal(fact.last,'last');
    const close=page.locator('#close');
    const before=await close.boundingBox();
    await dialog.locator('[data-overlay-content]').evaluate(node=>{node.scrollTop=node.scrollHeight;});
    assert.deepEqual(await close.boundingBox(),before);
    assert.equal(await close.evaluate(node=>{
      const rect=node.getBoundingClientRect();
      return node.closest('dialog')?.id==='dialog' && node.contains(document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2));
    }),true);
    await page.addStyleTag({content:'#close{top:600px!important}'});
    assert.equal(await close.evaluate(node=>node.getBoundingClientRect().top<innerHeight),false);
  } finally {await browser.close();}
});

test('菜单自然高度放得下时首末项无需滚动，压成 30px 即使滚到底可点也拒绝', { skip: skipWithoutPlaywright() },async()=>{
  const {browser}=await launchChromium();
  try {
    const page=await browser.newPage({viewport:{width:1280,height:1080}});
    await page.setContent('<style>'+stylesheet()+'</style><style>#opener{position:absolute;top:13px;height:30px}'
      +'#menu{position:absolute;top:43px;width:160px;height:90px;border:1px solid transparent;box-sizing:content-box}'
      +'#menu button{height:30px}</style><button id="opener">打开</button>'
      +'<div id="menu" class="menu-panel" data-menu><button id="first">一</button><button>二</button><button id="last">三</button></div>');
    const menu=page.locator('#menu'), opener=page.locator('#opener');
    const full=await auditOverlaySpace(menu,opener);
    assert.equal(full.ok,true,JSON.stringify(full));
    assert.equal(full.natural,90);
    assert.equal(full.available,1067);
    assert.deepEqual(full.initial,{first:true,last:true});
    assert.deepEqual(full.gutter,[0,0]);
    await page.addStyleTag({content:'#menu{height:30px}'});
    const clipped=await auditOverlaySpace(menu,opener);
    assert.equal(clipped.fits,true);
    assert.equal(clipped.end,60);
    assert.equal(clipped.hit,true);
    assert.equal(clipped.initial.last,false);
    assert.equal(clipped.ok,false);
  } finally {await browser.close();}
});

test('通栏满宽底图的绘图层跟着外框拉满', () => {
  const box = { x:0, y:0, w:3840, h:2160 };
  const node = (extra) => ({ status:'determined', scope:'page', langs:['cn'], ...extra });
  const screen = node({ id:'screen', role:'sec', name:'sec', box, parentBox:box, pageBox:box });
  const rail = node({ id:'rail', role:'fix', parentId:'screen', parentBox:{ x:0, y:0, w:3840, h:200 }, pageBox:{ x:0, y:0, w:3840, h:200 }, box:{ x:0, y:0, w:3840, h:200 } });
  const bar = node({ id:'bar', role:'img', parentId:'rail', parentBox:{ x:0, y:0, w:3840, h:180 }, pageBox:{ x:0, y:0, w:3840, h:180 }, box:{ x:0, y:0, w:3840, h:180 } });
  const line = node({ id:'line', role:'img', parentId:'rail', parentBox:{ x:-488, y:190, w:4816, h:8 }, pageBox:{ x:-488, y:0, w:4816, h:8 }, box:{ x:-488, y:190, w:4816, h:8 } });
  const product = buildPage({ baseLanguage:'cn', ends:['pc'], inventories:{ pc:{ nodes:[screen, rail, bar, line], relations:[] } },
    manifest:{ assets:[
      { end:'pc', nodeId:'bar', path:'a.webp', width:1920, height:90, box:{ x:0, y:0, w:3840, h:180 } },
      { end:'pc', nodeId:'line', path:'b.webp', width:2500, height:4, box:{ x:-600, y:0, w:5040, h:8 } },
    ], fonts:[] }, pairing:{} });
  const css = product.files['css/styles.css'];
  assert.match(css, /\.img-[^{]+>\.art\{width:100%;\}/);
  assert.match(css, />\.art\{width:calc\(100% \* /);
  assert.match(product.files['cn.html'], /data-rail-bleed="1"/);
});

test('外框已满宽但内部图未铺到右缘时通栏门禁拒签', { skip: skipWithoutPlaywright() }, async () => {
  const { browser } = await launchChromium();
  try {
    const page = await browser.newPage({ viewport:{ width:400, height:300 } });
    const pixel = 'data:image/gif;base64,R0lGODlhAQABAIAAAAUEBAAAACwAAAAAAQABAAACAkQBADs=';
    await page.setContent('<style>html,body{margin:0}#bar,#full{position:fixed;left:0;width:100%;height:40px}'
      + '#bar{top:0}#full{top:50px}#bg,#ok{position:relative;width:100%;height:40px}'
      + '#bg>.art{position:absolute;left:0;top:0;width:200px;height:40px}#ok>.art{position:absolute;inset:0;width:100%;height:40px}</style>'
      + '<div id="bar" data-viewport-rail="top"><div id="bg" data-rail-bleed="1"><img class="art" alt="" src="' + pixel + '"></div></div>'
      + '<div id="full" data-viewport-rail="bottom"><div id="ok" data-rail-bleed="1"><img class="art" alt="" src="' + pixel + '"></div></div>');
    const bad = await page.locator('#bar').evaluate(railEdgeFact);
    const good = await page.locator('#full').evaluate(railEdgeFact);
    assert.equal(Math.abs(bad.left) <= 1 && Math.abs(bad.right - 400) <= 1, true);
    assert.equal(bad.arts[0].covers, false);
    assert.equal(good.arts[0].covers, true);
    assert.equal(bad.arts.every((art) => art.covers) && good.arts.every((art) => art.covers), false);
  } finally { await browser.close(); }
});

test('关闭按钮跟着居中窄列时横屏门禁拒签', { skip: skipWithoutPlaywright() }, async () => {
  const { browser } = await launchChromium();
  try {
    const page = await browser.newPage({ viewport:{ width:375, height:812 } });
    await page.setContent('<style>html{font-size:100px}html,body{margin:0}'
      + '#dialog{position:fixed;inset:0;width:100%;height:100%;margin:0;--overlay-width:3.75rem;--dialog-close-left:3.2rem;--dialog-close-right:.22rem;--dialog-close-top:.2rem}'
      + '#dialog>[data-dialog-close]{position:absolute;top:var(--dialog-close-top);width:.33rem;height:.33rem}'
      + '#dialog.is-old>[data-dialog-close]{left:calc(max(0px,(100% - var(--overlay-width))/2) + var(--dialog-close-left));right:auto}'
      + '#dialog.is-anchored>[data-dialog-close]{left:auto;right:max(env(safe-area-inset-right, 0px), var(--dialog-close-right))}</style>'
      + '<div id="dialog" class="is-old"><button data-dialog-close>关闭</button></div>');
    const read = () => page.locator('#dialog').evaluate(dialogCloseAnchor);
    const oldBase = await read();
    await page.locator('#dialog').evaluate((node) => { node.className = 'is-anchored'; });
    const anchoredBase = await read();
    assert.ok(Math.abs(oldBase.left - anchoredBase.left) <= 1, JSON.stringify({ oldBase, anchoredBase }));
    assert.equal(anchoredBase.ok, true, JSON.stringify(anchoredBase));
    await page.setViewportSize({ width:812, height:375 });
    await page.addStyleTag({ content:'html{font-size:calc(100dvh / 7.15)}' });
    const anchored = await read();
    await page.locator('#dialog').evaluate((node) => { node.className = 'is-old'; });
    const drifted = await read();
    assert.equal(anchored.ok, true, JSON.stringify(anchored));
    assert.ok(anchored.gap < 40, JSON.stringify(anchored));
    assert.equal(drifted.ok, false, JSON.stringify(drifted));
    assert.ok(drifted.gap > 100, JSON.stringify(drifted));
  } finally { await browser.close(); }
});
