import assert from 'node:assert/strict';
import { skipWithoutPlaywright } from './helpers/env.mjs';
import test from 'node:test';
import { buildPage, fontWeightDescriptor } from '../src/c-page-render.mjs';
import { auditDataPresentation } from '../src/c-check/data-presentation.mjs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';

const rect = (x,y,w,h) => ({x,y,w,h});
const figmaNode = (id,role,parentId,box,extra = {}) => ({
  id,role,parentId,box,parentBox:box,pageBox:box,status:'determined',scope:'page',name:role,...extra,
});
const vector = (id,role,parentId,x,y,w,h,extra = {}) => figmaNode(id,role,parentId,rect(x,y,w,h),{
  type:'VECTOR',localSize:{w,h},relativeTransform:[[1,0,x],[0,1,y]],
  fillGeometry:[{path:'M0 0L10 0L10 10Z',windingRule:'NONZERO'}],
  style:{fills:[{type:'SOLID',color:{r:1,g:1,b:1}}]},...extra,
});
const font = {sha256:'9'.repeat(64),faces:['Face/400','Face/500','Face/700'],path:'css/font/'+'9'.repeat(64)+'.woff2'};
const fonts = {resources:{face:{digest:'sha256:'+font.sha256,axes:{wght:{min:100,max:900}}}}};
const h = (id) => '#' + id;
function pageFrom(nodes,modals=[],assets=[]) {
  for (const group of [nodes,...modals.map((modal)=>modal.nodes)]) {
    for (const node of group) {
      node.ancestorIds = [];
      for (let current = node; current.parentId;) {
        node.ancestorIds.push(current.parentId);
        current = group.find(({id})=>id===current.parentId);
      }
    }
  }
  return buildPage({baseLanguage:'cn',ends:['mobile'],manifest:{fonts:[font],assets},pairing:{},
    inventories:{mobile:{nodes,attachments:{modals},fonts,relations:[]}}});
}

test('V1 全屏弹窗遮住原页，等价链接图标保留单一键盘入口与原尺寸', { skip: skipWithoutPlaywright() }, async () => {
  const screen = figmaNode('screen','sec',null,rect(0,0,750,1624),{label:'1'});
  const scope = 'modal:overlay';
  const link = {type:'open-link',key:'channel',url:'https://destination.fixture.internal/'};
  const dialog = figmaNode('overlay','modal',null,screen.box,{scope});
  const modalNodes = [dialog,figmaNode('back','bg','overlay',screen.box,{scope}),
    figmaNode('rail','list','overlay',rect(55,1322,640,72),{scope,layout:{layoutMode:'HORIZONTAL',itemSpacing:70}}),
    figmaNode('primary','btn','rail',rect(0,0,72,72),{scope,action:link,type:'INSTANCE'}),
    vector('icon','btn','primary',2,6,68,60,{scope,action:link}),
    figmaNode('next','btn','rail',rect(142,0,72,72),{scope,action:{...link,key:'other'},type:'INSTANCE'}),
    vector('graphic',null,'next',2,6,68,60,{scope,status:'skipped'}),
  ];
  const opener = figmaNode('open','btn','screen',rect(0,0,90,90),{action:{type:'open-modal',target:{id:dialog.id,scope}}});
  const built = pageFrom([screen,opener],[{id:dialog.id,nodes:modalNodes}]);
  const id = (key) => built.trace.nodes.find((row)=>row.nodeId===key).domId;
  const {browser} = await launchChromium();
  try {
    const page = await browser.newPage({viewport:{width:375,height:812},reducedMotion:'reduce'});
    await page.route('http://phase5.invalid/**', (route) => {
      const file = new URL(route.request().url()).pathname.slice(1);
      return route.fulfill({body:built.files[file]??'',contentType:file.endsWith('.js')?'application/javascript':file.endsWith('.css')?'text/css':'text/html'});
    });
    await page.goto('http://phase5.invalid/cn.html');
    await page.locator(h(id('open'))).click();
    const observed = await page.locator(h(id('overlay'))).evaluate((modal,[primary,icon,next]) => ({
      shown:modal.matches(':popover-open'),background:getComputedStyle(modal).backgroundColor,
      bounds:[modal.clientWidth,modal.clientHeight],buttonCount:modal.querySelectorAll('button').length,
      iconTag:document.getElementById(icon).tagName,ink:modal.innerText.trim(),
      buttons:[primary,next].map((key)=>{
        const b=document.getElementById(key);
        const {x,width}=b.getBoundingClientRect();
        return {x,width,graphics:b.querySelectorAll('svg').length};
      }),
    }),[id('primary'),id('icon'),id('next')]);
    assert.deepEqual(observed,{shown:true,background:'rgb(10, 11, 16)',bounds:[375,812],buttonCount:2,iconTag:'SPAN',ink:'',
      buttons:[{x:27.5,width:36,graphics:1},{x:98.5,width:36,graphics:1}]});
  } finally { await browser.close(); }
});

test('短视口导航使用单层全宽背景，滚动后可点击底部链接', { skip: skipWithoutPlaywright() }, async () => {
  // #230 之后全屏设计按实际 sec 高精确缩放，设计框本身在任何视口都不会溢出
  // （宽度驱动时等比高度恒小于视口，高度驱动时正好等于视口）。要保留
  // 「内容超出视口时滚到底部链接仍可点」的本意，fixture 必须让内容真的高过
  // 设计框——导航菜单内容超出全屏框（多语言文案增高）是真实场景：把底部
  // 按钮放到设计框高度之外，断言前置条件（真的可滚动、按钮真的在屏外）成立。
  const screen = figmaNode('screen','sec',null,rect(0,0,750,1624),{label:'1'});
  const scope = 'modal:overlay';
  const dialog = figmaNode('overlay','modal',null,screen.box,{scope});
  const backdrop = figmaNode('back','bg',dialog.id,screen.box,{scope});
  const target = 'https://destination.fixture.internal/';
  const site = figmaNode('site','btn',dialog.id,rect(41,1700,669,92),{
    scope,label:'前往官网',action:{type:'open-link',key:'site',url:target},
  });
  const opener = figmaNode('open','btn','screen',rect(0,0,90,90),{action:{type:'open-modal',target:{id:dialog.id,scope}}});
  const built = pageFrom([screen,opener],[{id:dialog.id,nodes:[dialog,backdrop,site]}],
    [{end:'mobile',nodeId:backdrop.id,path:'assets/back.svg',width:750,height:1624}]);
  assert.match(built.files['css/styles.css'],/body\{[^}]*-webkit-font-smoothing:antialiased;-moz-osx-font-smoothing:grayscale/);
  assert.match(built.files['css/styles.css'],/button\{[^}]*-webkit-font-smoothing:auto;-moz-osx-font-smoothing:auto/);
  const id = (key) => built.trace.nodes.find((row)=>row.nodeId===key).domId;
  const {browser} = await launchChromium();
  try {
    const page = await browser.newPage({viewport:{width:390,height:664},reducedMotion:'reduce'});
    await page.addInitScript(() => { window.open = (url) => { window.testOpened = url; }; });
    await page.route('http://phase5.invalid/**', (route) => {
      const file = new URL(route.request().url()).pathname.slice(1);
      if (file === 'assets/back.svg') return route.fulfill({contentType:'image/svg+xml',
        body:'<svg xmlns="http://www.w3.org/2000/svg" width="750" height="1624"><rect width="750" height="1624" fill="purple"/></svg>'});
      return route.fulfill({body:built.files[file]??'',contentType:file.endsWith('.js')?'application/javascript':file.endsWith('.css')?'text/css':'text/html'});
    });
    await page.goto('http://phase5.invalid/cn.html');
    await page.locator(h(id('open'))).click();
    const image = page.locator('.overlay-fullscreen > .overlay-backdrop > img[src]');
    const art = async () => image.evaluate(async (el) => {
      await el.decode();
      const {x,y,width,height} = el.getBoundingClientRect();
      return {x,y,width,height,fit:getComputedStyle(el).objectFit};
    });
    const expected = {x:0,y:0,width:390,height:664,fit:'cover'};
    assert.deepEqual(await art(),expected);
    const button = page.locator(h(id('site')));
    // 前置条件：内容真的溢出（可滚动），按钮初始位置在视口之外。
    assert.ok(await page.evaluate(() => {
      const scroller = document.querySelector('[data-overlay-content]');
      return scroller.scrollHeight > scroller.clientHeight;
    }), 'fixture 前置失败：弹窗内容应可滚动');
    assert.ok((await button.boundingBox()).y > 664, 'fixture 前置失败：底部链接初始应在视口外');
    await page.mouse.move(195,550);
    await page.mouse.wheel(0,500);
    await page.waitForFunction(() => document.querySelector('[data-overlay-content]').scrollTop > 0);
    assert.deepEqual(await art(),expected);
    assert.ok(await button.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return r.bottom <= innerHeight && el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
    }));
    await button.click();
    assert.equal(await page.evaluate(() => window.testOpened),target);
  } finally { await browser.close(); }
});

test('V3–V6 版面保留数字矢量前缀、字距、变量字重、大小写和设计指示条', () => {
  const screen = figmaNode('screen','sec',null,rect(0,0,750,1624),{label:'1'});
  const card = figmaNode('card','grp','screen',rect(0,0,600,120));
  const copy = (id,characters,x,y,textCase) => figmaNode(id,'copy','card',rect(x,y,150,40),{
    text:{characters,fontFamily:'Face',fontSize:30,fontWeight:500,textCase},
  });
  const ind = figmaNode('ind','ind','screen',rect(0,160,300,10),{layout:{layoutMode:'HORIZONTAL'}});
  const parts = [vector('prefix',null,'card',10,0,20,30,{status:'skipped'}),
    vector('unrelated',null,'card',10,70,20,30,{status:'skipped'}),
    vector('authored','ind','screen',0,130,120,10),
    vector('segment',null,'ind',0,0,100,10,{status:'unknown'})];
  const {files,trace} = pageFrom([screen,card,copy('amount','1000',30,0),copy('date','11/07    -    11/08',30,55),
    copy('name','kekker',30,100,'UPPER'),ind,...parts]);
  // issue #245：grp 里可见的无名矢量（unrelated）同样按设计内联画出，不再静默丢。
  assert.equal([...files['cn.html'].matchAll(/class="art vector-art"/g)].length,4);
  assert.ok(files['cn.html'].includes('11/07    -    11/08'));
  assert.match(files['cn.html'],/data-carousel-design/);
  // 内联原语进 trace 并标 shapeArt（覆盖核验与 C3 双保险的依据）
  for (const nodeId of ['prefix','segment','unrelated']) {
    const row = trace.nodes.find((entry) => entry.nodeId === nodeId);
    assert.ok(row?.shapeArt, nodeId + ' 应有 shapeArt trace 行');
  }
  assert.match(files['css/mobile.css'],/white-space:pre;/);
  assert.match(files['css/mobile.css'],/text-transform:uppercase;/);
  assert.match(files['css/styles.css'],/font-synthesis:none/);
  assert.equal([...files['css/styles.css'].matchAll(/font-weight:100 900;/g)].length,1);
  assert.equal(fontWeightDescriptor(700,{min:200,max:600}),'700');
});


test('V6 数据态分页审计接受隐藏装饰，并拒绝可见或可聚焦的装饰', { skip: skipWithoutPlaywright() }, async () => {
  const {browser} = await launchChromium();
  try {
    const page = await browser.newPage();
    await page.setContent('<main data-device="pc"><div id="owner"><div id="list"><div id="item" data-carousel-item></div></div>'
      + '<div data-ind-for="owner" hidden inert><span data-carousel-design aria-hidden="true" hidden inert></span></div></div></main>');
    const config = {actions:{},bindings:{
      list:{data:{kind:'list',path:['players']}},owner:{pagination:{list:'list',perPage:4}},
    }};
    const check = async () => {
      const results = [];
      await auditDataPresentation({page,end:'pc',config,sample:{id:'one',data:{players:[{}]}},add:(dimension,id,ok)=>results.push(ok)});
      return results;
    };
    assert.deepEqual(await check(),[true]);
    await page.locator('[data-carousel-design]').evaluate((node)=>{node.inert=false;});
    assert.deepEqual(await check(),[false]);
  } finally { await browser.close(); }
});
