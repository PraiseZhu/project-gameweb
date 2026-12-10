import assert from 'node:assert/strict';
import { combineSkip, loadPngClass, skipWithoutPlaywright, skipWithoutPngjs } from './helpers/env.mjs';
import test from 'node:test';
import { buildPage } from '../src/c-page-render.mjs';
import { runtime } from '../src/c-page-runtime.mjs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';

test('重复导航不按顺序改目标，新配置拒绝测试外链', () => {
  const box = {x:0,y:0,w:80,h:60};
  const node = (id, role, props = {}) => ({id,role,name:role,status:'determined',scope:'page',box,parentBox:box,pageBox:box,...props});
  const target = (id) => ({id,scope:'page'});
  const sections = [1,2,3].map((label) => node('section'+label,'sec',{label:String(label)}));
  const list = node('navigation','list',{parentId:sections[0].id,ancestorIds:[sections[0].id]});
  const controls = [1,1,2].map((label,index) => node('nav'+index,'btn',{parentId:list.id,ancestorIds:[sections[0].id,list.id],
    action:{type:'go-section',target:target('section'+label)}}));
  const inventory = {nodes:[...sections,list,...controls],relations:[]};
  const build = () => buildPage({baseLanguage:'cn',ends:['pc'],inventories:{pc:inventory},manifest:{assets:[],fonts:[]},pairing:{}});
  const page = build();
  const config = JSON.parse(JSON.parse(page.files['js/config.js'].match(/JSON\.parse\((.*)\)/)[1]));
  const idOf = (id) => page.trace.nodes.find((node) => node.nodeId === id).domId;
  assert.deepEqual(controls.map((node) => config.actions[idOf(node.id)].targets), [1,1,2].map((n) => [idOf('section'+n)]));
  controls[2].action = {type:'open-link',key:'test',url:'https://example.com/fixture'};
  assert.throws(build,/生产外链含测试地址/);
});

test('链接鼠键三态、末屏箭头循环、数据隐藏当前屏与导航同步', { skip: skipWithoutPlaywright() }, async () => {
  const {browser} = await launchChromium();
  try {
    const page = await browser.newPage({reducedMotion:'reduce'});
    const origin = 'http://wave2-runtime.invalid';
    const html = '<main data-stage><div data-device="pc"><section class="screen" data-screen="1" id="s1" tabindex="-1">'
      + '<button id="next1" data-action>Next</button><button id="video" data-dynamic-link="" data-missing-link="视频待公布">Video</button></section>'
      + '<section class="screen" data-screen="2" id="s2" tabindex="-1"><button id="next2" data-action>Next</button></section>'
      + '<button id="nav2" data-action>Two</button><button id="locale" data-action>语言</button></div></main><output id="site-status"></output>';
    const config = {language:'zh-CN',dataUrl:origin+'/data',links:{locale:null},components:{},
      bindings:{s2:{fields:{show:{path:['visible']}}},video:{fields:{field:{path:['video'],target:'link'}}}},
      actions:{next1:{type:'next-section',targets:[]},next2:{type:'next-section',targets:[]},
        nav2:{type:'go-section',targets:['s2']},locale:{type:'open-link',key:'locale',targets:[]}}};
    let payload;
    let resolveData;
    await page.route(origin+'/**', async (route) => {
      if (new URL(route.request().url()).pathname === '/data') {
        return route.fulfill({json:await new Promise((resolve) => { resolveData = () => resolve(payload); })});
      }
      return route.fulfill({contentType:'text/html; charset=utf-8',body:html+'<script>window.OnePageConfig='+JSON.stringify(config)
        + ';window.opened=[];window.open=(url)=>opened.push(url);('+runtime.toString()+')();</script>'});
    });
    for (const url of ['https://destination.fixture.internal/video',undefined,'javascript:void(0)']) {
      payload = {visible:false,video:url};
      resolveData = undefined;
      await page.goto(origin,{waitUntil:'domcontentloaded'});
      await page.locator('#next1').click();
      assert.equal(await page.locator('.is-current').getAttribute('id'),'s2');
      await page.locator('#next2').click();
      assert.equal(await page.locator('.is-current').getAttribute('id'),'s1');
      await page.locator('#next1').click();
      await page.locator('#next2').focus();
      await page.waitForFunction(()=>document.documentElement.dataset.dataState==='loading');
      while (!resolveData) await page.waitForTimeout(10);
      resolveData();
      await page.waitForFunction(()=>document.documentElement.dataset.dataState==='ready');
      assert.equal(await page.locator('.is-current').getAttribute('id'),'s1');
      assert.equal(await page.locator('#nav2').isHidden(),true);
      assert.equal(await page.evaluate(()=>document.activeElement.id),'s1');
      await page.locator('#video').press('Enter');
      if (url?.startsWith('https:')) {
        assert.deepEqual(await page.evaluate(()=>window.opened),[url]);
      } else {
        assert.deepEqual(await page.evaluate(()=>window.opened),[]);
        assert.equal(await page.locator('#site-status').textContent(),'视频待公布');
      }
      await page.locator('#locale').click();
      assert.deepEqual(await page.evaluate(()=>window.opened),url?.startsWith('https:') ? [url] : []);
      assert.notEqual(await page.locator('#site-status').textContent(),'');
    }
  } finally { await browser.close(); }
});

test('分页审计拒绝空态露箭头、单页全亮和多页不能恢复', { skip: skipWithoutPlaywright() }, async () => {
  const { auditDataPresentation } = await import('../src/c-check/data-presentation.mjs');
  const { browser } = await launchChromium();
  try {
    const page = await browser.newPage();
    const config = {bindings:{owner:{pagination:{list:'list',perPage:1}},list:{data:{kind:'list',path:['rows']}}},
      actions:{arrow:{type:'next-page',targets:['owner']}}};
    for (const [count, controls] of [[0,''],[1,''],[2,'disabled aria-disabled="true"']]) {
      const cards = Array.from({length:count}, (_, index) => '<div id="card'+index+'" data-carousel-item'+(index?' hidden inert':'')+'></div>');
      await page.setContent('<div data-device="pc"><div id="owner"><div id="list">'+cards.join('')
        +'</div></div><button id="arrow" '+controls+'>Next</button></div>');
      const findings = [];
      await auditDataPresentation({page,end:'pc',config,sample:{id:'negative',data:{rows:Array(count).fill({})}},add:(...row)=>findings.push(row)});
      assert.equal(findings.length,1);
      assert.equal(findings[0][2],false);
      assert.equal(findings[0][3].pageCount,count);
    }
  } finally { await browser.close(); }
});


test('原稿禁用图层只接受同组件集显式变体，合成保留原色', { skip: skipWithoutPngjs() }, async () => {
  const { authoredDisabledArrow } = await import('../src/c2-contract.mjs');
  const { composeDisabledArrows } = await import('../src/c-check/references.mjs');
  const PNG = loadPngClass();
  const scope = 'component-set:set';
  const arrow = {id:'arrow',scope:'page',box:{w:1,h:1}};
  const root = {id:'disabled',scope};
  const layer = {id:'image',scope,role:'img',status:'determined',parentId:'disabled',parentBox:{x:0,y:0,w:1,h:1}};
  const inventory = {
    relations:[
      {kind:'instance-uses-variant',status:'determined',from:arrow,to:{id:'bright',scope,componentSetId:'set'}},
      {kind:'component-set-has-variant',status:'determined',from:{id:'set',scope},to:root},
    ],
    attachments:{componentSets:[{id:'set',componentPropertyDefinitions:{State:{type:'VARIANT'}},
      variants:[{id:'disabled',name:'State=Disabled',nodes:[root,layer]}]}]},
  };
  assert.equal(authoredDisabledArrow(inventory,arrow),layer);
  inventory.relations[1].status = 'needs_b2';
  assert.equal(authoredDisabledArrow(inventory,arrow),null);
  const pixel = (...rgba) => {
    const png = new PNG({width:1,height:1});
    png.data.set(rgba);
    return PNG.sync.write(png);
  };
  const bright = pixel(255,0,0,255);
  const background = pixel(0,0,0,255);
  const authored = pixel(23,32,72,255);
  assert.deepEqual([...PNG.sync.read(composeDisabledArrows(bright,background,[{region:[0,0,1,1],arrow:bright,authored}])).data],
    [23,32,72,255]);
  assert.throws(() => composeDisabledArrows(bright,background,[{region:[0,0,1,1],arrow:authored}]),/无法复现/);
});

test('未命名有图按钮进入 B 素材计划，可见文字排除并沿用版本化降亮', { skip: skipWithoutPngjs() }, async () => {
  const {assetPlan}=await import('../src/handoff-check.mjs');
  const parent={id:'arrow',scope:'page',role:'btn',status:'determined',visualFingerprint:'a'.repeat(64)};
  const art={id:'unknown',scope:'page',parentId:'arrow',type:'RECTANGLE',status:'unknown',box:{w:100,h:100},style:{fills:[{type:'IMAGE'}]}};
  const inventory={fileKey:'fixture',nodes:[parent,art]};
  assert.deepEqual(assetPlan({pc:inventory}).map(({nodeId,exportPolicy})=>[nodeId,exportPolicy]),[['arrow',{kind:'button-artwork'}]]);
  assert.deepEqual(assetPlan({pc:{...inventory,nodes:[parent,art,{...art,id:'text',type:'TEXT'}]}}),[]);
  const {composeDisabledArrows}=await import('../src/c-check/references.mjs');
  const PNG = loadPngClass();
  const pixel=(value)=>{const image=new PNG({width:1,height:1});image.data.set([value,value,value,255]);return PNG.sync.write(image)};
  const white=pixel(255);
  const result=PNG.sync.read(composeDisabledArrows(white,pixel(10),[{region:[0,0,1,1],arrow:white}]));
  assert.deepEqual([...result.data],[103,103,103,255]);
});

test('白色箭头的禁用态在浅底、深底均产生可见像素差，分页和行标识保持真实', { skip: combineSkip(skipWithoutPlaywright(), skipWithoutPngjs()) }, async () => {
  const PNG = loadPngClass();
  const design={x:0,y:0,w:100,h:60};
  const node=(id,role,parent,props={})=>({id,role,name:id,status:'determined',label:id,scope:'page',
    box:design,parentBox:design,pageBox:design,parentId:parent,
    ancestorIds:parent?['screen',...parent==='screen'?[]:[parent]]:[],...props});
  const target={id:'pages',scope:'page'};
  const inventory={nodes:[node('screen','sec',null,{label:'1',box:{x:0,y:0,w:3840,h:2160}}),
    node('pages','switch','screen',{pagination:{kind:'cards',list:{id:'list',scope:'page'},perPage:1}}),
    node('list','list','pages',{dataBinding:{kind:'list',path:['rows']}}),
    node('row','item','list',{template:true,ancestorIds:['screen','pages','list']}),
    // 空态按稿上真实尺寸画（与视口同尺度的设计稿坐标），否则缩放后字号达不到可见阈值
    node('emptyface','grp','screen',{part:'empty',box:{x:0,y:0,w:1920,h:1080},parentBox:{x:0,y:0,w:3840,h:2160},pageBox:{x:0,y:0,w:3840,h:2160}}),
    // 设计坐标 100px = .5rem；1920 视口 1rem=100px → fontSize 28 → .14rem = 14px
    node('emptytext','copy','emptyface',{text:{characters:'COMING SOON',fontFamily:'FakeSans',fontWeight:400,fontSize:28},ancestorIds:['screen','emptyface'],
      box:{x:0,y:0,w:400,h:40},parentBox:{x:0,y:0,w:1920,h:1080},pageBox:{x:0,y:0,w:3840,h:2160}}),
    node('arrow','btn','screen',{action:{type:'next-page',target}})],relations:[
    {kind:'empty',status:'determined',from:{id:'emptyface',scope:'page'},to:{id:'list',scope:'page'},source:'figma:ancestor'}]};
  const built=buildPage({baseLanguage:'cn',ends:['pc'],inventories:{pc:inventory},
    manifest:{assets:[{end:'pc',nodeId:'arrow',path:'arrow.svg',width:100,height:60}],
      fonts:[{sha256:'b'.repeat(64),faces:['FakeSans/400'],path:'css/font/'+'b'.repeat(64)+'.woff2'}]},pairing:{}});
  const id=(nodeId)=>built.trace.nodes.find((row)=>row.nodeId===nodeId).domId;
  let payload;
  let background;
  const {browser}=await launchChromium();
  try {
    const page=await browser.newPage({viewport:{width:1920,height:1080},reducedMotion:'reduce'});
    const host='http://pagination.fixture.internal';
    await page.route(host+'/**',(route)=>{
      const url=new URL(route.request().url());
      const path=url.pathname.slice(1);
      if(path==='data')return route.fulfill({json:{rows:payload}});
      if(path==='arrow.svg')return route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 60"><path fill="white" d="M20 10H48L80 30L48 50H20L51 30Z"/></svg>'});
      if(path==='js/config.js')return route.fulfill({contentType:'text/javascript',body:built.files[path]+'window.OnePageConfig.dataUrl="'+host+'/data";'});
      if(path==='css/styles.css')return route.fulfill({contentType:'text/css',body:built.files[path]+'body{background:'+background+'} #'+id('arrow')+'{z-index:20;}'});
      return route.fulfill({contentType:path.endsWith('.html')?'text/html':path.endsWith('.css')?'text/css':'text/javascript',body:built.files[path]??''});
    });
    const control=page.locator('#'+id('arrow'));
    async function load(rows) {
      payload=rows;
      await page.goto(host+'/cn.html');
      await page.waitForFunction(()=>document.documentElement.dataset.dataState==='ready');
    }
    for(background of ['#f3f3f3','#211539']) {
      await load([{id:'record-a'}]);
      assert.equal(await control.isDisabled(),true);
      assert.equal(await control.innerText(),'');
      await control.locator('img').evaluate((image)=>image.decode());
      const disabled=PNG.sync.read(await control.screenshot());
      await load([{id:'record-a'},{}]);
      await control.locator('img').evaluate((image)=>image.decode());
      const enabled=PNG.sync.read(await control.screenshot());
      let different=0;
      for(let i=0;i<enabled.data.length;i+=4)if(Math.abs(enabled.data[i]-disabled.data[i])>=24)different++;
      assert.ok(different>50,background+' 实际变更像素 '+different);
      assert.equal(await page.locator('[data-row-key="record-a"]:visible').count(),1);
      await control.click();
      assert.equal(await page.locator('[data-row-index="1"]:visible:not([data-row-key])').count(),1);
      await load([]);
      assert.equal(await control.isHidden(),true);
      const empty=page.locator('#'+id('emptyface'));
      assert.equal(await empty.isVisible(),true);
      const copy=empty.locator('#'+id('emptytext'));
      assert.ok(await copy.evaluate((node)=>Number.parseFloat(getComputedStyle(node).fontSize)>=14));
      // #222：空态画在列表旁/空态变体时才显示；运行时不得凭空创建「暂无内容」兜底节点
      assert.equal(await page.locator('.list-empty-fallback').count(),0);
    }
  } finally {await browser.close();}
});

test('导航弹窗 S1 → S3 → S1 同步切换渐变字与底线，保留独立强调并归焦', { skip: skipWithoutPlaywright() }, async () => {
  const box = (x,y,w,h) => ({x,y,w,h});
  const scope = 'modal:menu';
  const variantScope = 'component-set:nav';
  const node = (id,role,parentId,rect,props = {}) => ({
    id,role,name:role,parentId,status:'determined',scope:'page',box:rect,parentBox:rect,pageBox:rect,...props,
  });
  const sections = [1,2,3,4].map(number => node('s'+number,'sec',null,box(0,0,750,1450),{label:String(number)}));
  const openers = sections.map(section => node('open-'+section.id,'btn',section.id,box(20,20,150,70),{
    ancestorIds:[section.id],label:'Menu',action:{type:'open-modal',target:{id:'menu',scope}},
  }));
  const modal = node('menu','modal',null,sections[0].box,{scope,label:'Navigation'});
  const controls = sections.map((section,index) => node('nav'+(index+1),'btn',modal.id,box(30,130*index+100,260,90),{
    scope,ancestorIds:[modal.id],action:{type:'go-section',target:{id:section.id,scope:'page'}},
  }));
  const color = {
    gradient:{type:'GRADIENT_LINEAR',gradientHandlePositions:[{x:0,y:0},{x:0,y:1}],
      gradientStops:[{position:0,color:{r:1,g:.6,b:.2}},{position:1,color:{r:1,g:1,b:1}}]},
    normal:{r:0,g:.4,b:.8},
    emphasis:{r:0,g:.8,b:.4},
  };
  const labels = controls.map((control,index) => node('label'+(index+1),'copy',control.id,box(10,5,180,50),{
    scope,ancestorIds:[modal.id,control.id],
    text:{characters:'Section '+(index+1),fontFamily:'Fixture',fontSize:32,lineHeight:40,fontWeight:index === 0 ? 700 : 400,
      color:index === 0 ? color.gradient : index === 3 ? color.emphasis : color.normal},
  }));
  const underline = node('underline','img','selected',box(10,66,180,8),{scope:variantScope});
  const nativeArt = node('Inav1;underline','img',controls[0].id,underline.box,{scope,ancestorIds:[modal.id,controls[0].id]});
  const variants = [{id:'selected',name:'State=Selected',nodes:[underline]},{id:'normal',name:'State=Normal',nodes:[]}];
  const relations = controls.map((control,index) => ({
    kind:'instance-uses-variant',status:'determined',from:control,
    to:{id:index === 0 ? 'selected' : 'normal',scope:variantScope,componentSetId:'nav'},
  }));
  const built = buildPage({baseLanguage:'cn',ends:['mobile'],pairing:{},
    manifest:{fonts:[{sha256:'a'.repeat(64),faces:['Fixture/400','Fixture/700'],path:'css/font/'+'a'.repeat(64)+'.woff2'}],assets:[underline,nativeArt].map(layer => ({
      end:'mobile',nodeId:layer.id,path:'underline.svg',width:180,height:8,
    }))},
    inventories:{mobile:{nodes:[...sections,...openers],relations,attachments:{
      modals:[{id:modal.id,nodes:[modal,...controls,...labels,nativeArt]}],componentSets:[{id:'nav',variants,nodes:[underline]}],
    }}},
  });
  const idOf = id => built.trace.nodes.find(node => node.nodeId === id).domId;
  const {browser} = await launchChromium();
  try {
    const page = await browser.newPage({viewport:{width:390,height:844},reducedMotion:'reduce'});
    const origin = 'http://navigation.fixture.internal';
    await page.route(origin+'/**', route => {
      const path = new URL(route.request().url()).pathname.slice(1);
      if (path === 'underline.svg') return route.fulfill({contentType:'image/svg+xml',
        body:'<svg xmlns="http://www.w3.org/2000/svg" width="180" height="8"><rect width="180" height="8" fill="white"/></svg>'});
      return route.fulfill({contentType:path.endsWith('.js') ? 'text/javascript' : path.endsWith('.css') ? 'text/css' : 'text/html',
        body:built.files[path] ?? ''});
    });
    await page.goto(origin+'/cn.html');
    const dialog = page.getByRole('dialog',{name:'Navigation'});
    for (const [screen,next] of [[1,3],[3,1],[1,null]]) {
      const opener = page.locator('#'+idOf('open-s'+screen));
      await opener.click();
      const current = dialog.locator('[data-nav-control][aria-current="true"]');
      assert.equal(await current.count(),1);
      assert.equal(await current.getAttribute('id'),idOf('nav'+screen));
      const snapshot = await dialog.locator('[data-nav-control]').evaluateAll(async nodes => Promise.all(nodes.map(async node => {
        const text = node.querySelector('.copy');
        const style = getComputedStyle(text);
        const visibleArt = [...node.querySelectorAll('img')].filter(img => img.checkVisibility({visibilityProperty:true,opacityProperty:true}));
        await Promise.all(visibleArt.map(img => img.decode()));
        return {color:style.color,gradient:style.backgroundImage,clip:style.webkitBackgroundClip,weight:style.fontWeight,art:visibleArt.length};
      })));
      assert.match(snapshot[screen-1].gradient,/^linear-gradient\(/);
      assert.equal(snapshot[screen-1].clip,'text');
      assert.equal(snapshot[screen-1].weight,'700');
      assert.equal(snapshot[screen-1].art,1);
      for (const index of [0,1,2].filter(index => index !== screen-1)) {
        assert.deepEqual(snapshot[index],{color:'rgb(0, 102, 204)',gradient:'none',clip:'border-box',weight:'400',art:0});
      }
      assert.deepEqual(snapshot[3],{color:'rgb(0, 204, 102)',gradient:'none',clip:'border-box',weight:'400',art:0});
      await page.keyboard.press('Escape');
      await dialog.waitFor({state:'hidden'});
      assert.equal(await opener.evaluate(node => document.activeElement === node),true);
      if (next) {
        await opener.click();
        await dialog.locator('#'+idOf('nav'+next)).click();
      }
    }
  } finally { await browser.close(); }
});

test('装饰下滑提示不翻屏，只在当前屏跳动并尊重降动效', { skip: skipWithoutPlaywright() }, async () => {
  const {deriveObligations,obligationCards} = await import('../src/obligations.mjs');
  const {applyAnswers} = await import('../src/apply-answers.mjs');
  const box = {x:0,y:0,w:750,h:1450};
  const node = (id,role,props = {}) => ({
    id,role,name:role,status:'determined',scope:'page',box,parentBox:box,pageBox:box,...props,
  });
  const cueBox = {x:320,y:1250,w:110,h:60};
  const cue = node('cue','img',{name:'img/scroll-down',parentId:'s1',ancestorIds:['s1'],box:cueBox,parentBox:cueBox,pageBox:cueBox});
  const inventory = {nodes:[node('s1','sec',{label:'1'}),node('s2','sec',{label:'2'}),cue],relations:[]};
  const facts = {inventories:{mobile:inventory},scope:{scopeVersion:'fixture',fileVersion:'fixture',languages:['cn']}};
  const card = obligationCards(deriveObligations(facts)).find(row => row.object === 'next-section');
  assert.ok(card);
  const answer = {id:card.id,fingerprint:card.fingerprint};
  assert.throws(() => applyAnswers({questions:[card],answers:[{...answer,value:{action:'decorative',motion:'other'}}]}),/义务确认值/);
  const config = applyAnswers({questions:[card],answers:[{...answer,value:{choice:'decorative'}}]});
  const obligations = deriveObligations({...facts,config});
  assert.deepEqual(obligations.obligations.find(row => row.id === card.id).contract,{action:'decorative',motion:'scroll-cue'});
  const built = buildPage({...facts,obligations,baseLanguage:'cn',ends:['mobile'],pairing:{},manifest:{fonts:[],
    assets:[{end:'mobile',nodeId:cue.id,path:'cue.svg',width:110,height:60}]}});
  const {browser} = await launchChromium();
  try {
    const page = await browser.newPage({viewport:{width:390,height:844},reducedMotion:'no-preference'});
    const origin = 'http://scroll-cue.fixture.internal';
    await page.route(origin+'/**',route => {
      const path = new URL(route.request().url()).pathname.slice(1);
      if (path === 'cue.svg') return route.fulfill({contentType:'image/svg+xml',
        body:'<svg xmlns="http://www.w3.org/2000/svg" width="110" height="60"><path fill="white" d="M0 0H110L55 60Z"/></svg>'});
      return route.fulfill({contentType:path.endsWith('.js') ? 'text/javascript' : path.endsWith('.css') ? 'text/css' : 'text/html',
        body:built.files[path] ?? ''});
    });
    await page.goto(origin+'/cn.html');
    const arrow = page.locator('[data-scroll-cue="bounce"]');
    const geometry = await arrow.evaluate(el => {
      const animation = el.getAnimations()[0];
      const initialState = animation?.playState;
      el.style.transform = 'rotate(17deg)';
      animation.currentTime = 0;
      const top = el.getBoundingClientRect().top;
      const transform = getComputedStyle(el).transform;
      animation.currentTime = 640;
      const moved = el.getBoundingClientRect().top;
      const rotationRetained = getComputedStyle(el).transform === transform;
      return {top,moved,rotationRetained,initialState,tag:el.tagName,action:el.hasAttribute('data-action')};
    });
    assert.equal(geometry.tag,'DIV');
    assert.equal(geometry.action,false);
    assert.equal(geometry.initialState,'running');
    assert.ok(geometry.moved - geometry.top > 1);
    assert.equal(geometry.rotationRetained,true);
    const hit = await arrow.boundingBox();
    await page.mouse.click(hit.x+hit.width/2,hit.y+hit.height/2);
    const screen = page.locator('.is-current');
    assert.equal(await screen.getAttribute('data-screen'),'1');
    await page.keyboard.press('PageDown');
    await page.locator('[data-screen="2"].is-current').waitFor();
    assert.equal(await arrow.evaluate(el => getComputedStyle(el).animationPlayState),'paused');
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.goto(origin+'/cn.html');
    await page.locator('[data-screen="1"].is-current').waitFor();
    const reduced = await arrow.evaluate(el => {
      el.style.transform = 'rotate(17deg)';
      return {animations:el.getAnimations().length,translate:getComputedStyle(el).translate,top:el.getBoundingClientRect().top};
    });
    assert.deepEqual(reduced,{animations:0,translate:'none',top:geometry.top});
  } finally { await browser.close(); }
});

test('独立禁用参照保留重叠底板并按半像素落位，错底图必拒', { skip: skipWithoutPngjs() }, async () => {
  const {composeLayeredDisabledArrows} = await import('../src/c-check/references.mjs');
  const PNG = loadPngClass();
  const png = (width,height,rgba) => {
    const image = new PNG({width,height});
    for(let i=0;i<width*height;i++) image.data.set(rgba,i*4);
    return PNG.sync.write(image);
  };
  const clip=[0,0,1,1];
  const plan={scale:.5,region:clip,stack:[
    {nodeId:'background',stage:'sibling',scale:.5,box:clip,clip,bytes:png(1,1,[20,20,20,255])},
    {nodeId:'plate',stage:'sibling',scale:.5,box:clip,clip,bytes:png(1,1,[100,100,100,255])},
    {nodeId:'arrow',stage:'arrow',scale:1,box:[.5,0,.5,1],clip,bytes:png(1,2,[200,0,0,255])},
  ]};
  const source=png(1,1,[150,50,50,255]);
  const render=(stack)=>composeLayeredDisabledArrows(source,[{...plan,stack}],row=>row.bytes);
  const result=PNG.sync.read(render(plan.stack));
  assert.deepEqual([...result.data],[81,81,81,255]);
  assert.throws(()=>render(plan.stack.filter(row=>row.nodeId!=='plate')),/无法复现/);
  const incorrectlyAligned = [...plan.stack.slice(0,-1),{...plan.stack.at(-1),box:[0,0,1,1]}];
  assert.throws(()=>render(incorrectlyAligned),/尺寸/);
  const opaqueArrow={...plan.stack.at(-1),box:clip,bytes:png(2,2,[200,0,0,255])};
  const layered=[{...plan,stack:[...plan.stack.slice(0,-1),opaqueArrow]}];
  assert.doesNotThrow(()=>composeLayeredDisabledArrows(png(1,1,[201,0,0,255]),layered,row=>row.bytes));
  assert.throws(()=>composeLayeredDisabledArrows(png(1,1,[203,0,0,255]),layered,row=>row.bytes),/无法复现/);
});
