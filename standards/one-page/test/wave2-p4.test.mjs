import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { servePreview } from '../src/d-preview.mjs';
import { byteDigest } from '../src/handoff-check.mjs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { ensureTmpDir, skipWithoutPlaywright } from './helpers/env.mjs';
import { shareState } from '../qa-shell/qa-chrome.mjs';

test('QA 分享 fragment 拒绝重复键、未知键和超界值', () => {
  const limits = {device:(value)=>value==='0'};
  assert.deepEqual(shareState('#device=0',limits),{device:'0'});
  for (const bad of ['#device=0&device=0','#device=1','#device=0&product=evil','#__proto__=test'])
    assert.equal(shareState(bad,limits),null);
});

test('QA 第二幅平铺的非默认态点选、独立分享重放及草稿隔离', { skip: skipWithoutPlaywright() }, async () => {
  const root = mkdtempSync(join(ensureTmpDir(),'w2p4-shell-'));
  const product = join(root,'page');
  mkdirSync(product);
  const nodes = ['pc','mobile'].flatMap((end) => {
    const host = 'second-'+end;
    const base = {end,module:host,scope:'page'};
    return [
      {...base,id:'first-'+end,role:'sec',module:'first-'+end},
      {...base,id:host,role:'sec'},
      {...base,id:'default-panel-'+end,role:'grp',panelState:{owner:'owner-'+end,initial:true,tabOpeners:{['panel-'+end]:'tab-'+end}}},
      {...base,id:'panel-'+end,role:'grp',panelState:{owner:'owner-'+end,initial:false,group:'tabs',index:1,logicalKey:'second'}},
      {...base,id:'copy-'+end,role:'copy'},
      {...base,id:'tab-'+end,role:'tab'},
    ].map(({id,...rest})=>({...rest,nodeId:id,domId:id}));
  });
  const html = '<meta charset=utf-8><style>[hidden]{display:none}section{position:fixed;inset:0} section:not(.is-current){opacity:0;pointer-events:none} [data-device=mobile]{display:none}'
    +'@media(max-width:1024px){[data-device=mobile]{display:block}[data-device=pc]{display:none}}'
    + 'button{margin:24px}article{padding:45px;background:navy;color:white}</style>'
    + ['pc','mobile'].map((end)=>'<div data-device="'+end+'"><section data-screen="1" id="first-'+end+'">首页</section>'
      + '<section data-screen="2" id="second-'+end+'"><button data-tab-group="tabs" data-tab-target="panel-'+end+'" data-content-key="second" id="tab-'+end+'">第二态</button>'
      + '<article role="tabpanel" id="panel-'+end+'" hidden><p id="copy-'+end+'">批注位置</p></article></section></div>').join('')
    + '<script>function current(n){document.querySelectorAll("[data-screen]").forEach(x=>{x.inert=x.dataset.screen!==n;x.classList.toggle("is-current",!x.inert)})}'
    + 'current("1");document.addEventListener("keydown",e=>{if(e.key==="PageDown")current("2");if(e.key==="PageUp")current("1")});'
    + 'document.querySelectorAll("button").forEach(b=>b.onclick=()=>{b.setAttribute("aria-selected","true");document.getElementById(b.dataset.tabTarget).hidden=false});'
    + 'document.documentElement.dataset.dataState="unpublished";</script>';
  writeFileSync(join(product,'cn.html'),html);
  const fingerprint = 'a'.repeat(64);
  const receipt = { binding:{language:'cn',files:{'page/cn.html':{bytes:Buffer.byteLength(html),sha256:byteDigest(html)}}},
    page:{nodes,tabBindings:[]},fingerprint };
  let preview, browser;
  try {
    preview = await servePreview({pagePack:root},receipt);
    ({browser} = await launchChromium());
    const context = await browser.newContext({ viewport:{width:1440,height:900},permissions:['clipboard-read','clipboard-write'] });
    const page=await context.newPage();
    await page.goto(preview.url);
    await page.locator('#product[data-locale-state=ready]').waitFor();
    assert.equal(await page.locator('#devices optgroup').count(),3);
    assert.equal(await page.locator('#devices option').count(),13);
    const devicePicker = page.locator('#devices');
    const originalDevice = await devicePicker.inputValue();
    const iframeSize = () => page.frameLocator('#product').locator('html').evaluate(()=>[innerWidth,innerHeight]);
    const stageBounds = async () => page.locator('#stage').evaluate(node=>({
      width:node.getBoundingClientRect().width,viewport:innerWidth,overflow:document.documentElement.scrollHeight-innerHeight,
    }));
    assert.deepEqual(await stageBounds(),{width:1440,viewport:1440,overflow:0});
    assert.equal(await page.locator('.bar > .row').count(),2);
    assert.equal(await page.locator('#comment-panel').getAttribute('aria-hidden'),'true');
    assert.equal(await page.locator('#comment').getAttribute('tabindex'),'-1');
    await page.locator('#toggle-comments').click();
    assert.equal(await page.locator('#comment-panel').getAttribute('aria-hidden'),'false');
    assert.deepEqual(await stageBounds(),{width:1440,viewport:1440,overflow:0});
    await page.locator('#close-comments').click();
    assert.equal(await page.locator('#toggle-comments').getAttribute('aria-expanded'),'false');
    assert.equal(await page.evaluate(()=>document.activeElement.id),'toggle-comments');
    await page.locator('#comment').focus();
    assert.equal(await page.locator('#comment-panel').getAttribute('aria-hidden'),'false');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#comment-panel').getAttribute('aria-hidden'),'true');
    await page.locator('#viewport-tune-trigger').click();
    await page.locator('#viewport-width').fill('1237');
    await page.locator('#viewport-height').fill('687');
    await page.locator('#viewport-height').press('Tab');
    assert.deepEqual(await iframeSize(),[1237,687]);
    assert.equal(await page.locator('#dimensions').textContent(),'自定义 · 1237×687');
    await page.locator('#viewport-range').press('ArrowRight');
    assert.deepEqual(await iframeSize(),[1238,687]);
    await page.locator('#viewport-tune-trigger').click();
    const handle = await page.locator('.qa-resize-se').boundingBox();
    await page.mouse.move(handle.x+handle.width/2,handle.y+handle.height/2);
    await page.mouse.down();
    await page.mouse.move(handle.x+handle.width/2+10,handle.y+handle.height/2+8,{steps:3});
    await page.mouse.up();
    assert.ok((await iframeSize())[0]>1238 && (await iframeSize())[1]>687);
    await page.locator('[data-device-group="iPhone"]').click();
    assert.deepEqual(await iframeSize(),[375,667]);
    assert.equal(await page.locator('#dimensions').textContent(),'375×667');
    await page.locator('#viewport-tune-trigger').click();
    assert.equal(await page.locator('#viewport-width').isDisabled(),false);
    assert.equal(await page.locator('#viewport-range').isDisabled(),false);
    assert.equal(await page.locator('#viewport-width').inputValue(),'375');
    await page.locator('#viewport-tune-trigger').click();
    await page.locator('#landscape').click();
    assert.deepEqual(await iframeSize(),[667,375]);
    const android = await devicePicker.locator('option').filter({hasText:'Pixel 7'}).getAttribute('value');
    await devicePicker.selectOption(android);
    assert.equal(await page.locator('[data-device-group="Android"]').getAttribute('aria-pressed'),'true');
    await page.locator('#portrait').click();
    assert.deepEqual(await iframeSize(),[412,915]);
    await page.locator('#fit').uncheck();
    assert.equal(await page.locator('#product').evaluate(node=>node.style.transform),'scale(1)');
    await page.locator('#fit').check();
    await page.locator('#screen-trigger').click();
    const second = page.locator('#screens button',{hasText:'第 2 屏'});
    await second.click();
    await page.frameLocator('#product').locator('#second-mobile.is-current').waitFor();
    await page.locator('#screens:not([aria-busy])').waitFor({ state: 'attached' });
    assert.equal(await second.getAttribute('aria-pressed'),'true');
    assert.equal(await page.locator('#screen-readout').textContent(),'第 2 屏 / 共 2 屏');
    assert.equal(await page.locator('#next').isDisabled(),true);
    assert.equal(await page.locator('#previous').isDisabled(),false);
    await page.frameLocator('#product').locator('#tab-mobile').focus();
    await page.keyboard.press('PageUp');
    await page.frameLocator('#product').locator('#first-mobile.is-current').waitFor({timeout:3000});
    await page.waitForFunction(()=>document.querySelector('#screens button[aria-pressed=true]')?.textContent==='第 1 屏',null,{timeout:3000});
    assert.equal(await page.locator('#screen-readout').textContent(),'第 1 屏 / 共 2 屏');
    assert.equal(await page.locator('#previous').isDisabled(),true);
    assert.equal(await page.locator('#next').isDisabled(),false);
    const markCheck = await page.evaluate(() => {
      const mark = document.getElementById('range-mark').getBoundingClientRect();
      const range = document.getElementById('viewport-range').getBoundingClientRect();
      const w = document.getElementById('viewport-width').getBoundingClientRect();
      return { inside: mark.left >= range.left - 4 && mark.right <= range.right + 4, clear: mark.left > w.right + 8 };
    });
    assert.deepEqual(markCheck, { inside: true, clear: true });
    await devicePicker.selectOption(originalDevice);
    assert.equal(await page.locator('[data-device-group="PC"]').getAttribute('aria-pressed'),'true');
    assert.equal(await page.locator('#landscape').isDisabled(),true);
    await page.locator('#tile').click();
    const peer=page.frameLocator('.qa-view iframe');
    await peer.locator('#first-mobile').waitFor();
    await peer.locator('#first-mobile').click();
    await page.locator('#next').click();
    await peer.locator('#tab-mobile').click();
    const target=await peer.locator('#copy-mobile').boundingBox();
    await page.locator('#locate').click();
    await page.mouse.click(target.x+target.width/2,target.y+target.height/2);
    assert.equal(await page.locator('#comment-panel').getAttribute('aria-hidden'),'false');
    await page.locator('#comment').fill('第二幅的意见');
    await page.locator('#comment-panel [type=submit]').click();
    assert.equal(await page.locator('#comment-count').textContent(),'1');
    await page.locator('#comment').fill('尚未提交的草稿');
    await page.locator('#share').click();
    await page.waitForFunction(()=>document.getElementById('status').textContent.includes('已复制'));
    const shared=await page.evaluate(()=>navigator.clipboard.readText());
    const fragment = new URLSearchParams(new URL(shared).hash.slice(1));
    assert.equal(fragment.get('screen'),'second-pc');
    assert.equal(fragment.get('peerScreen'),'second-mobile');
    assert.equal(fragment.get('peerCase'),'panel-mobile');
    assert.equal(new URL(shared).search,'');
    const reopened=await context.newPage();
    await reopened.goto(shared);
    await reopened.locator('#product:is([data-locale-state=ready],[data-locale-state=error])').waitFor({state:'attached'});
    assert.equal(await reopened.locator('#product').getAttribute('data-locale-state'),'ready',await reopened.locator('#status').textContent());
    const restored = await reopened.frameLocator('.qa-view iframe').locator('html').evaluate(() => ({state:document.querySelector('[data-device=mobile] .is-current')?.id,tab:document.querySelector('#tab-mobile').getAttribute('aria-selected'),size:innerWidth}));
    assert.equal(await reopened.locator('#screen-readout').textContent(),'第 2 屏 / 共 2 屏');
    assert.match(await reopened.locator('#screens button[aria-pressed=true]').getAttribute('data-screen-target'),/^second-(pc|mobile)$/);
    assert.deepEqual(restored,{state:'second-mobile',tab:'true',size:375},shared);
    await reopened.frameLocator('.qa-view iframe').locator('#copy-mobile').waitFor({timeout:3000});
    assert.equal(await reopened.locator('#comment').inputValue(),'尚未提交的草稿');
    assert.match(await reopened.locator('#notes').innerText(),/第二幅的意见/);
    const download=reopened.waitForEvent('download');
    await reopened.locator('#export').click();
    const exported=JSON.parse(readFileSync(await (await download).path(),'utf8'));
    assert.equal(exported.fingerprint,fingerprint);
    assert.equal(exported.located[0].location.target.end,'mobile');
    assert.equal(exported.located[0].location.screen,'second-mobile');
    assert.equal(exported.located[0].location.sampleId,'real');
    assert.equal(exported.located[0].location.caseId,'panel-mobile');
    assert.equal(exported.located[0].location.target.domId,'copy-mobile');
    await page.locator('#previous').click();
    await page.waitForFunction(()=>document.querySelector('#screens button[aria-pressed=true]')?.dataset.screenTarget?.startsWith('first-'),null,{timeout:3000});
    await page.locator('.qc-note-jump').first().click({timeout:3000});
    await page.waitForFunction(()=>document.querySelector('#screens button[aria-pressed=true]')?.dataset.screenTarget==='second-mobile',null,{timeout:3000});
    assert.equal(await page.locator('#screen-readout').textContent(),'第 2 屏 / 共 2 屏');
    assert.equal((await fetch(new URL('/qa-preview/?state=sample-1',preview.url))).status,404);
  } finally {
    await browser?.close();
    await preview?.close();
    rmSync(root,{recursive:true,force:true});
  }
});
