import assert from 'node:assert/strict';
import test from 'node:test';
import { localeRuntime } from '../src/e-multilang/locale-html.mjs';
import { runtime } from '../src/c-page-runtime.mjs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { skipWithoutPlaywright } from './helpers/env.mjs';
import { verifyObligationDelta } from '../src/c-patch-conflict.mjs';
import { auditObligations } from '../src/c-check/source-audit.mjs';
import { sha256Hex } from '../src/canonical.mjs';
import { byteDigest } from '../src/handoff-check.mjs';
import { diffObligations, OBLIGATIONS_RULE } from '../src/obligations.mjs';

test('E/F H31 对同一列表过滤后多页、单页与空态同步', { skip: skipWithoutPlaywright() }, async () => {
  const {browser} = await launchChromium();
  try {
    const page = await browser.newPage({reducedMotion:'reduce'});
    const origin = 'http://wave2-locale.internal';
    const bindingPath = ['rows',{itemOf:'list'},'name'];
    const source = '('+runtime.toString()+')();';
    const localized = localeRuntime(source,[{owner:'list',path:bindingPath}]);
    const config = {language:'en',dataUrl:origin+'/data',components:{},links:{},
      actions:{arrow:{type:'next-page',targets:['switch']}},
      bindings:{switch:{pagination:{kind:'cards',perPage:2,list:'list'}},list:{data:{kind:'list',path:['rows']}},
        name:{fields:{field:{path:bindingPath,target:'text'}}}}};
    const html = '<meta charset="utf-8"><style>[hidden]{display:none!important}button[data-page-arrow]:disabled{filter:grayscale(1)}#track{width:200px;height:10px;display:flex}#track[data-ind-single]{justify-content:center}[data-ind-active]{width:44px}</style>'
      + '<main data-stage><div data-device="pc"><section data-screen="1" id="screen"><div id="switch" data-carousel="switch">'
      + '<div id="list" data-node-key="list"><template data-item-template><div id="card" data-carousel-item><span id="name">设计值</span></div></template>'
      + '</div><button id="arrow" data-page-arrow data-action>Next</button><span data-pager-for="switch"></span><div id="track" data-ind-for="switch"><span data-carousel-design>old</span><template data-ind-art><span data-ind-active aria-hidden="true"><svg width="44" height="10"><rect width="44" height="10"/></svg></span></template></div></div></section></div></main><output id="site-status"></output>'
      + '<script>window.OnePageConfig='+JSON.stringify(config)+';'+localized+'</script>';
    let keep = 3;
    await page.route(origin+'/**',async(route) => {
      if (new URL(route.request().url()).pathname === '/data') {
        const rows = Array.from({length:3},(_,i)=>({name:{zh_CN:'数据 '+i,...(i<keep ? {en_US:'Row '+i} : {})}}));
        return route.fulfill({json:{rows}});
      }
      return route.fulfill({contentType:'text/html; charset=utf-8',body:html});
    });
    for (const count of [3,1,0]) {
      keep = count;
      await page.goto(origin);
      await page.waitForFunction(()=>document.documentElement.dataset.dataState==='ready');
      const arrow = page.locator('#arrow');
      const pager = page.locator('[data-pager-for]');
      assert.equal(await arrow.isHidden(),count===0);
      assert.equal(await arrow.isDisabled(),count<=1);
      assert.equal(await arrow.getAttribute('aria-disabled'),count===1?'true':null);
      assert.equal(await pager.isHidden(),count===0);
      const indicator=page.locator('#track');
      assert.equal(await indicator.isHidden(),count===0);
      assert.equal(await indicator.locator('button').count(),count===3?2:0);
      assert.equal(await indicator.locator('[data-ind-active]').count(),count===1?1:0);
      if (count===1) {
        const a=await indicator.boundingBox(), b=await indicator.locator('[data-ind-active]').boundingBox();
        assert.equal(b.width,44);
        assert.equal(a.x+a.width/2,b.x+b.width/2);
      }
      if (count===3) {
        await indicator.locator('button').last().click();
        assert.equal(await indicator.locator('[aria-pressed=true]').getAttribute('data-carousel-page'),'1');
        await indicator.locator('button').first().click();
      }
      if (count) {
        assert.equal(await pager.textContent(),count===1?'01/01':'01/02');
        assert.deepEqual(await page.locator('[data-carousel-item]:visible span').allTextContents(),
          count===1?['Row 0']:['Row 0','Row 1']);
      } else {
        // #222：稿上没画空态时 0 条什么都不显示，运行时不得凭空创建兜底文案
        assert.equal(await page.locator('[data-empty-for]:visible').count(),0);
        assert.equal(await page.locator('.list-empty-fallback').count(),0);
      }
    }
  } finally { await browser.close(); }
});

test('义务源拒删条、同源绑定缺失必红，B4 变更拒复用 C4', () => {
  const subject={id:'panel',scope:'page'};
  const field={id:'field',scope:'page'};
  const entry={id:'obligation',basis:'basis',status:'determined',kind:'panel-data',end:'pc',subject,evidence:{},
    contract:{fields:[{node:field,field:{path:['score']}}]}};
  const make = (...obligations) => {
    const body={ruleVersion:OBLIGATIONS_RULE,obligations};
    return {...body,digest:sha256Hex(body)};
  };
  const source=make(entry);
  const bytes=Buffer.from(JSON.stringify(source));
  const meta={obligations:{digest:source.digest,version:source.ruleVersion,sha256:byteDigest(bytes)},nodes:[
    {nodeId:field.id,scope:field.scope,end:'pc',ancestors:[subject.id],domId:'copy'},
  ]};
  assert.throws(()=>auditObligations(Buffer.from(JSON.stringify(make())),meta,{bindings:{}},[]),/义务规则或摘要/);
  assert.equal(auditObligations(bytes,meta,{bindings:{}},[])[0].status,'fail');
  assert.equal(auditObligations(bytes,meta,{bindings:{copy:{fields:{field:{path:['score']}}}}},[])[0].status,'pass');
  const after=make({...entry,contract:{fields:[{node:field,field:{path:['replacement']}}]}});
  const delta=diffObligations(source,after);
  assert.throws(()=>verifyObligationDelta(meta,delta,diffObligations(source,source)),/对账不符/);
  assert.throws(()=>verifyObligationDelta(meta,delta,delta),/凭据已失效/);
});
