import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { previewShellFiles, renderWorkerTemplate } from '../src/xdsite/build-preview-site.mjs';
import { SHELL_VERSION } from '../qa-shell/shell-files.mjs';

const config = { entry:'cn.html',language:'cn',fingerprint:'a'.repeat(64),
  nodes:[{end:'pc',role:'sec',domId:'first',nodeId:'1:2',module:'1:2'}],
  cases:[],states:[{id:'real',label:'真实配置'}] };
const filesFor = round => previewShellFiles({...config,siteRound:round,
  ...(round===1 ? {} : {reviewShellVersion:SHELL_VERSION})},[]);
const key = files => JSON.parse(files.get('config.json')).commentPageId;
const types = {html:'text/html',css:'text/css',mjs:'text/javascript',json:'application/json',svg:'image/svg+xml'};
const workerFor = async (files,kv) => (await import('data:text/javascript;base64,' +
  renderWorkerTemplate(files.keys()).toString('base64'))).createWorker({getSdk:async()=>({
    getCurrentUser:async()=>({id:'qa',name:'QA'}),createRuntime:()=>({kv})
  })});

test('工具栏强制重新验证，保留条件请求和白名单，产品图片继续长缓存',async()=>{
  const files=filesFor(2);
  const worker=await workerFor(files);
  const scope='/qa-preview/v'+SHELL_VERSION+'-'+key(files)+'/';
  const ASSETS={fetch(req){
    const status=req.headers.has('if-none-match')?304:200;
    assert.ok(!new URL(req.url).pathname.startsWith(scope));
    return new Response(null,{status,headers:{ETag:'"test"','Cache-Control':'public,max-age=31536000,immutable'}});
  }};
  const get=(path,options)=>worker.fetch(new Request('https://example.test'+path,options),{ASSETS});
  for(const path of ['/qa-preview/','/qa-preview/config.json',scope+'qa.css',scope+'config.json',scope+'qa-comments.mjs']){
    for(const options of [{},{method:'HEAD'},{headers:{'If-None-Match':'"test"'}}]){
      const response=await get(path,options);
      assert.equal(response.status,options.headers?304:200);
      assert.equal(response.headers.get('Cache-Control'),'no-cache');
      assert.equal(response.headers.get('ETag'),'"test"');
    }
  }
  for(const path of ['samples.json','unknown.mjs','index.html','nested/qa.css']){
    assert.equal((await get(scope+path)).status,404);
  }
  const image=await get('/product/real/assets/pc-'+'b'.repeat(64)+'.webp');
  assert.match(image.headers.get('Cache-Control'),/immutable/);
});

test('同源热缓存升级、换轮与回退使用当轮配置和评论页', {
  skip:process.env.ONEPAGE_XDSITE_BROWSER !== '1', timeout:60000
}, async t=>{
  const rounds = [null,filesFor(1),filesFor(2),filesFor(3)];
  const db=new Map();
  const worker = await workerFor(rounds[2],{
    get:async k=>db.get(k),put:async(k,v)=>db.set(k,v),
    list:async({prefix})=>({keys:[...db.keys()].filter(k=>k.startsWith(prefix)).map(name=>({name})),list_complete:true})
  });
  let round=1;
  const requests=[];
  const ASSETS = {fetch(req) {
    const path=new URL(req.url).pathname;
    const name=path.slice('/qa-preview/'.length);
    if (path.startsWith('/product/')) return new Response('<div data-end="pc"><section id="first" data-screen="1">test</section></div>',{headers:{'Content-Type':'text/html'}});
    const bytes=rounds[round].get(name);
    return bytes ? new Response(bytes,{headers:{'Content-Type':types[name.split('.').at(-1)],'Cache-Control':'public, max-age=31536000, immutable'}})
      : new Response(null,{status:404});
  }};
  const server=createServer(async(req,res)=>{
    try {
      const url=new URL(req.url,'http://127.0.0.1:'+server.address().port);
      requests.push(url.pathname);
      const body=[];
      for await (const chunk of req) body.push(chunk);
      const response=await worker.fetch(new Request(url,{method:req.method,headers:req.headers,
        ...(body.length ? {body:Buffer.concat(body)} : {})}),{ASSETS});
      const headers=Object.fromEntries(response.headers);
      // 历史 Worker 曾将整个预览目录长缓存一年。
      if(round===1 && url.pathname.startsWith('/qa-preview/')) headers['cache-control']='public, max-age=31536000, immutable';
      res.writeHead(response.status,headers).end(Buffer.from(await response.arrayBuffer()));
    } catch {res.writeHead(500).end();}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  const {browser}=await launchChromium();
  t.after(()=>browser.close());
  const page=await browser.newPage();
  const visited=new Set();
  page.setDefaultTimeout(5000);
  for(const current of [1,2,3,2,1]){
    round=current;
    requests.length=0;
    const api=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/qa-comments',{timeout:6500});
    await page.goto('http://127.0.0.1:'+server.address().port+'/qa-preview/?v='+current);
    const result=await api;
    assert.equal(result.status(),200);
    const actual=new URL(result.url()).searchParams.get('pageKey');
    t.diagnostic('第 '+current+' 轮，评论页 '+actual+'，主模块网络请求 '+requests.filter(p=>p.endsWith('qa-chrome.mjs')).length+' 次');
    assert.equal(actual,key(rounds[current]));
    const previous=(await result.json()).comments;
    assert.equal(previous.length,visited.has(current)?1:0);
    assert.ok(previous.every(row=>row.pageKey===actual));
    await page.locator('#toggle-comments').click();
    if(!visited.has(current)){
      await page.locator('#comment').fill('review '+current);
      const posted=page.waitForResponse(r=>r.request().method()==='POST' && r.url().includes('/api/qa-comments'));
      await page.locator('#comments [type=submit]').click();
      const response=await posted;
      assert.equal(response.ok(),true,'POST '+response.status());
      assert.equal(new URL(response.url()).searchParams.get('pageKey'),actual);
      visited.add(current);
    }
    if(current!==1) for(const name of ['config.json','qa-chrome.mjs','qa.css','qa-devices.json','xdsite-toolbar.mjs']){
      assert.ok(requests.some(p=>p.endsWith('/'+name)),name);
    }
  }
  // 同源冷启动应与刚才的热缓存结果一致。
  round=2;
  const cold=await browser.newPage();
  const coldRead=cold.waitForResponse(r=>new URL(r.url()).pathname==='/api/qa-comments',{timeout:6500});
  await cold.goto('http://127.0.0.1:'+server.address().port+'/qa-preview/?v=2');
  const rows=(await (await coldRead).json()).comments;
  assert.equal(rows.length,1);
  assert.equal(rows[0].pageKey,key(rounds[2]));
  await cold.close();
  // 搭错配置时不可发起评论请求。
  round=3;
  rounds[3].set('config.json',rounds[2].get('config.json'));
  requests.length=0;
  await page.goto('http://127.0.0.1:'+server.address().port+'/qa-preview/?v=mismatch');
  await page.locator('#status').filter({hasText:'轮次不一致'}).waitFor({state:'attached'});
  assert.equal(await page.locator('#toggle-comments').isVisible(),false);
  assert.ok(!requests.includes('/api/qa-comments'));
});
