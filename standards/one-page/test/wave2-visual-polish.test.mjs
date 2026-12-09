import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { launchChromium, resolveModule } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { combineSkip, skipWithoutPlaywright, skipWithoutPngjs } from './helpers/env.mjs';
import { buildPage } from '../src/c-page-render.mjs';
import { generateSamples } from '../src/data-contract.mjs';

const fieldNames=['name','score','date'];
const fieldPaths=['regionOne','zoneTwo'];
const fields=fieldPaths.flatMap(path=>[
  { path,tokens:[path],bindingKind:'list',valueTypes:['array'],perPage:{pc:4,mobile:4} },
  ...fieldNames.map(name=>({ path:path+'.*.'+name,tokens:[path,{itemOf:path},name],target:'text',valueTypes:['string','number'],locations:[{end:'pc'},{end:'mobile'}] })),
]);
const samples=generateSamples(fields,{pc:{},mobile:{}});
const full=samples.find(row=>row.id==='success-full').data;
const long=samples.find(row=>row.id==='long-copy').data;

test('QA 短值首字符显示序号，同行区分组别，长文案使用独立样例',()=>{
  assert.deepEqual(full.regionOne.map(row=>row.name),['01R','02R','03R','04R']);
  assert.deepEqual(full.zoneTwo.map(row=>row.name),['01Z','02Z','03Z','04Z']);
  assert.deepEqual(full.regionOne.map(row=>row.score),[1,2,3,4]);
  assert.deepEqual(full.regionOne.map(row=>row.date),['08.01','08.02','08.03','08.04']);
  assert.ok(long.regionOne[0].name.length>100 && long.regionOne[0].date.length>100);
});

test('Chromium 双端姓名、比分和日期可见且不越界，缺链接提示可读',{ skip: combineSkip(skipWithoutPlaywright(), skipWithoutPngjs()) },async()=>{
  const box=(x,y,w,h)=>({x,y,w,h});
  const inventory=end=>{
    const unit=end==='pc'?2:1;
    const scaled=(...dimensions)=>box(...dimensions.map(value=>value*unit));
    const node=(id,role,geometry,props={})=>({id,role,name:role,scope:'page',status:'determined',
      box:geometry,parentBox:geometry,pageBox:geometry,...props});
    const card=(id,geometry)=>node(id,'grp',geometry,{parentId:'screen',ancestorIds:['screen']});
    const rows=[0,1].flatMap(index=>{
      const cardId='card'+index, y=50+index*90;
      return [card(cardId,scaled(40,y,295,78)),...fieldNames.map((field,column)=>{
        const x=[10,116,167][column], width=[98,44,115][column];
        return node(field+index,'copy',scaled(x,20,width,32),{parentId:cardId,ancestorIds:['screen',cardId],
          pageBox:scaled(40+x,y+20,width,32),text:{characters:'',fontSize:unit*25,lineHeight:unit*29,align:'LEFT',
            color:{type:'SOLID',color:{r:1,g:1,b:1,a:1}}},
          bindings:{field:{target:'text',path:['regionOne',index,field]}}});
      })];
    });
    const link=node('link','btn',scaled(40,250,180,55),{parentId:'screen',ancestorIds:['screen'],label:'Video',
      bindings:{field:{target:'link',path:['video'],missingMessage:{cn:'链接未配'}}}});
    return {nodes:[node('screen','sec',end==='pc'?box(0,0,3840,2160):box(0,0,750,1430),{label:'1'}),...rows,link],relations:[]};
  };
  const built=buildPage({baseLanguage:'cn',ends:['pc','mobile'],pairing:{},manifest:{assets:[],fonts:[]},
    inventories:{pc:inventory('pc'),mobile:inventory('mobile')}});
  const origin='http://visual-polish.fixture.internal';
  const {browser}=await launchChromium();
  const pngPath=resolveModule('pngjs');
  const {PNG}=createRequire(pngPath)(pngPath);
  try {
    for(const viewport of [{width:1920,height:1080},{width:390,height:664}]) {
      const page=await browser.newPage({viewport,reducedMotion:'reduce'});
      let payload=full;
      await page.route(origin+'/**',route=>{
        const path=new URL(route.request().url()).pathname.slice(1);
        if (path==='data') return route.fulfill({json:payload});
        const kind=path.endsWith('.js')?'text/javascript':path.endsWith('.css')?'text/css':'text/html';
        return route.fulfill({contentType:kind+'; charset=utf-8',body:(built.files[path]??'')
          +(path==='js/config.js' ? 'window.OnePageConfig.dataUrl='+JSON.stringify(origin+'/data')+';' : '')});
      });
      const load=async()=>{await page.goto(origin+'/cn.html');
        await page.waitForFunction(()=>document.documentElement.dataset.dataState==='ready');};
      await load();
      const receiver=page.locator('[data-bound-text]:visible');
      const short=await receiver.evaluateAll(nodes=>nodes.map(node=>{
        const range=document.createRange();
        range.selectNodeContents(node);
        const ink=range.getBoundingClientRect(), slot=node.getBoundingClientRect(), card=node.parentElement.getBoundingClientRect();
        return {value:node.textContent, fits:[slot,card].every(rect=>ink.left>=rect.left-.5 && ink.right<=rect.right+.5)
          && ink.top>=card.top-.5 && ink.bottom<=card.bottom+.5};
      }));
      assert.deepEqual(short,[full.regionOne[0],full.regionOne[1]].flatMap(row=>fieldNames.map(field=>({value:String(row[field]),fits:true}))));
      const status=page.locator('#site-status');
      assert.equal(await status.isHidden(),true);
      await page.locator('[data-dynamic-link]:visible').click();
      assert.equal(await status.textContent(),'链接未配');
      const toast=await status.evaluate(node=>{
        const css=getComputedStyle(node), box=node.getBoundingClientRect();
        return {visible:box.width>0 && box.height>0, font:parseFloat(css.fontSize),color:css.color,
          background:css.backgroundColor, gap:innerHeight-box.bottom, edges:box.left>0 && box.right<innerWidth,
          pointerEvents:css.pointerEvents, live:node.getAttribute('aria-live')};
      });
      assert.ok(toast.visible && toast.font>=14 && toast.gap>=20 && toast.edges,JSON.stringify(toast));
      assert.equal(toast.color,'rgb(255, 255, 255)');
      assert.equal(toast.background,'rgba(18, 20, 32, 0.92)');
      assert.equal(toast.pointerEvents,'none');
      assert.equal(toast.live,'polite');
      payload=long;
      await load();
      const first=receiver.first();
      const slot=await first.evaluate(node=>{
        const css=getComputedStyle(node);
        return {width:node.clientWidth,scroll:node.scrollWidth,overflow:css.overflow,ellipsis:css.textOverflow};
      });
      assert.ok(slot.scroll>slot.width && slot.overflow==='hidden' && slot.ellipsis==='ellipsis');
      const bounds=await first.boundingBox();
      const ink=PNG.sync.read(await page.screenshot({scale:'css'}));
      await first.evaluate(node=>node.style.visibility='hidden');
      const noInk=PNG.sync.read(await page.screenshot({scale:'css'}));
      let changed=0, spilled=0;
      for(let offset=0;offset<ink.data.length;offset+=4){
        if(ink.data.readUInt32BE(offset)===noInk.data.readUInt32BE(offset)) continue;
        changed++;
        const x=offset/4%ink.width,y=Math.floor(offset/4/ink.width);
        if(x<Math.floor(bounds.x)||x>=Math.ceil(bounds.x+bounds.width)
          ||y<Math.floor(bounds.y)||y>=Math.ceil(bounds.y+bounds.height)) spilled++;
      }
      assert.ok(changed>0);
      assert.equal(spilled,0);
      await page.close();
    }
  } finally { await browser.close(); }
});
