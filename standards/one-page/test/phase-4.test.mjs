import assert from 'node:assert/strict';
import { skipWithoutPlaywright } from './helpers/env.mjs';
import test from 'node:test';
import { buildPage } from '../src/c-page-render.mjs';
import { dataValue } from '../src/c-check/data-presentation.mjs';
import { requiredTouchPaging } from '../src/c-check/pagination-audit.mjs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';

const box = {x:0,y:0,w:80,h:60};
const node = (id,role,props={}) => ({id,role,name:role,status:'determined',scope:'page',
  box,parentBox:box,pageBox:box,...props});
const path = ['players',{itemOf:'list'},'avatar'];

test('G11 仅确定主定义映射进入状态模板克隆，离网回落同版图片', { skip: skipWithoutPlaywright() }, async () => {
  const scope='component-set:set';
  const root=node('face',null,{scope,type:'COMPONENT',name:'State=ready'});
  const variant=(id)=>node(id,'img',{scope,parentId:'face',ancestorIds:['face']});
  const actual=variant('picture');
  const unrelated=variant('decoration');
  const card=node('card','item',{type:'INSTANCE',parentId:'list',ancestorIds:['screen','list'],
    template:true,bindings:{state:{path:['players',{itemOf:'list'},'status'],mapping:{property:'State',values:{ready:'ready'}}}}});
  const config={
    nodes:[node('screen','sec',{label:'1',box:{x:0,y:0,w:3840,h:2160}}),
      node('list','list',{parentId:'screen',ancestorIds:['screen'],dataBinding:{kind:'list',path:['players']}}),card,
      node('Icard;picture','img',{parentId:'card',ancestorIds:['screen','list','card'],bindings:{field:{target:'image',path}}}),
      node('different;decoration','img',{parentId:'card',ancestorIds:['screen','list','card'],bindings:{field:{target:'image',path}}}),
    ],
    relations:[{kind:'instance-uses-variant',status:'determined',from:{id:'card',scope:'page'},to:{id:'face',scope,componentSetId:'set'}}],
    attachments:{componentSets:[{id:'set',nodes:[root,actual,unrelated],
      componentPropertyDefinitions:{State:{type:'VARIANT',variantOptions:['ready']}},
      variants:[{...root,nodes:[root,actual,unrelated]}]}]},
  };
  const assets=[actual,unrelated].map(({id})=>({end:'pc',nodeId:id,path:'assets/'+id+'.svg',width:80,height:60}));
  const built=buildPage({baseLanguage:'cn',ends:['pc'],inventories:{pc:config},manifest:{assets,fonts:[]},pairing:{}});
  const idOf=(key)=>built.trace.nodes.find(({nodeId})=>nodeId===key).domId;
  const picture=idOf('picture'), decoration=idOf('decoration');
  const {browser}=await launchChromium();
  try {
    const page=await browser.newPage();
    const origin='http://phase4.invalid';
    const remote='https://phase4-avatar.invalid/player.svg';
    let attempts=0;
    const art='<svg xmlns="http://www.w3.org/2000/svg" width="80" height="60"><rect width="80" height="60" fill="red"/></svg>';
    await page.route('**/*',async(route)=>{
      const url=route.request().url();
      if(url===remote){ attempts+=1; return route.abort(); }
      const rel=new URL(url).pathname.slice(1);
      if(rel==='api')return route.fulfill({json:{players:[{avatar:remote,status:'ready'}]}});
      if(rel==='js/config.js')return route.fulfill({contentType:'application/javascript',body:built.files[rel]+'\nwindow.OnePageConfig.dataUrl="'+origin+'/api";'});
      if(rel.startsWith('assets/'))return route.fulfill({contentType:'image/svg+xml',body:art});
      return route.fulfill({body:built.files[rel]??'',contentType:rel.endsWith('.js')?'application/javascript':rel.endsWith('.css')?'text/css':'text/html'});
    });
    await page.goto(origin+'/cn.html');
    await page.waitForFunction(()=>document.documentElement.dataset.dataState==='ready');
    const configured=await page.evaluate(()=>window.OnePageConfig.bindings);
    assert.deepEqual(configured[picture].fields.field.path,path);
    assert.equal(configured[decoration]?.fields?.field,undefined);
    const clone=page.locator('#'+picture+'-0 > img');
    await clone.evaluate(async(image)=>{image.loading='eager';await image.decode().catch(()=>{});});
    await page.waitForFunction(({picture,origin})=>{
      const image=document.querySelector('#'+picture+'-0 > img');
      return image.complete && image.naturalWidth===80 && image.src===origin+'/assets/picture.svg';
    },{picture,origin});
    assert.equal(attempts,1);
  } finally { await browser.close(); }
});

test('G9 触摸必测矩阵来自分页声明，即使没有 drag 证据也不丢掉多页样例', () => {
  const meta={nodes:[{domId:'owner',end:'pc',nodeId:'owner'}],tabBindings:[]};
  const config={bindings:{owner:{pagination:{list:'list',perPage:2}},list:{data:{path:['players']}}}};
  const sample=(count)=>({id:String(count),state:'success',testData:true,data:{players:Array.from({length:count},()=>({}))}});
  assert.deepEqual(requiredTouchPaging(meta,config,[sample(1),sample(3)]),[{owner:'owner',sampleId:'3'}]);
  assert.equal(dataValue({players:[{avatar:'a'},{avatar:'b'}]},path,1,'list'),'b');
  assert.equal(dataValue({players:[{avatar:'a'}]},path,0,'different'),undefined);
});

test('G7 Chromium Tab 对焦点错位和同时选中两个按钮判失败', { skip: skipWithoutPlaywright() }, async () => {
  const { interactionChecks } = await import('../src/c-check/browser-audit.mjs');
  const { runtime } = await import('../src/c-page-runtime.mjs');
  const { browser } = await launchChromium();
  const markup = '<main data-device="pc"><section id="screen" data-screen="1">'
    + '<button id="a" role="tab" data-tab-group="g" data-content-key="a" data-tab-target="pa">A</button>'
    + '<button id="b" role="tab" data-tab-group="g" data-content-key="b" data-tab-target="pb">B</button>'
    + '<div id="pa" role="tabpanel">First panel</div><div id="pb" role="tabpanel" hidden inert>Second panel</div>'
    + '<button id="outside">Outside</button></section></main>';
  const screen = { nodeId:'screen',domId:'screen',end:'pc',role:'sec' };
  const trace = (id) => ({ scope:'page',nodeId:id,domId:id,end:'pc',module:'screen' });
  const meta = { nodes:[screen,trace('a'),trace('b'),trace('pa'),trace('pb')],tabBindings:[
    {end:'pc',tab:{id:'a',scope:'page'},panel:{id:'pa',scope:'page'}},
  ] };
  const config = {language:'en',bindings:{},actions:{},links:{},components:{}};
  try {
    const page = await browser.newPage();
    for (const mode of ['expected','focus','duplicate']) {
      await page.goto('about:blank');
      await page.setContent(markup);
      await page.evaluate((config) => {window.OnePageConfig=config;},config);
      await page.addScriptTag({content:'('+runtime.toString()+')();'});
      await page.evaluate((mode)=>document.addEventListener('keydown',(event)=>{
        if (!event.key.startsWith('Arrow')) return;
        if (mode==='focus')document.getElementById('outside').focus();
        if (mode==='duplicate')for(const button of document.querySelectorAll('[role=tab]'))button.setAttribute('aria-selected','true');
      }),mode);
      const results=[];
      await interactionChecks(page,meta,'pc',screen,config,(_check,_target,ok)=>results.push(ok));
      assert.deepEqual(results,[mode==='expected']);
    }
  } finally { await browser.close(); }
});
