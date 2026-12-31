import { sha256Hex } from '../src/canonical.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SHELL_VERSION, shellFiles } from '../qa-shell/shell-files.mjs';
import { describeReviewShell } from '../src/review-shell.mjs';
import { servePreview } from '../src/d-preview.mjs';
import { fileHashes } from '../src/e-multilang/e-check.mjs';
import { byteDigest } from '../src/handoff-check.mjs';
import { previewShellFiles, renderWorkerTemplate, inspectRound, SITE_MANIFEST } from '../src/xdsite/build-preview-site.mjs';

const base = {entry:'cn.html', language:'cn', nodes:[{end:'pc',role:'sec',domId:'s',nodeId:'1',module:'1'}],
  states:[{id:'real'}],dataContract:{fields:[],links:[]},fingerprint:'a'.repeat(64)};
function temp(t) {
  const dir=mkdtempSync(join(tmpdir(),'review-shell-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return dir;
}

test('模板发布版本覆盖本机和站点两套静态文件',()=>{
  const snapshot = [false,true].flatMap(remote => [...shellFiles({remote,entry:'cn.html',pageId:remote ? 'onepage-'+'a'.repeat(24)+'-r2' : null})]
    .map(([name,buf])=>[name,byteDigest(buf)]));
  const releases = { '1.0.2': 'faaa37911ddd80844445a3c269f75efee809d7ad70b00b2936d9081619ffa3ca', '1.0.1': '18d4bb5c506f4e2bc2c02cd43d42186ebf7c787901cc8ae541e42ca1a0db288e', '1.0.0': 'c17d4e5da2cdcc8cf97c2956dc42ba5da988ca9c650b129d325b4c3fa094050e' };
  assert.ok(releases[SHELL_VERSION] === byteDigest(Buffer.from(JSON.stringify(snapshot))),
    '共享壳模板变化，须更新 SHELL_VERSION 和发布快照');
});

test('D/F 返回记录与实际配置一致，不包含评论原文、人员或目录',async t=>{
  const root=temp(t);
  mkdirSync(join(root,'page'));
  for(const multi of [false,true]) {
    const accepted = {binding:{language:'cn',files:{}},fingerprint:base.fingerprint,
      page:{nodes:base.nodes,tabBindings:[],b3:{version:'b3',digest:'x'}},
      ...(multi?{localeReview:{languages:['cn','en'],guide:{}}}:{})};
    const preview=await servePreview({pagePack:root,debugContract:base.dataContract,debugSamples:[]},accepted);
    try {
      const config=await (await fetch(new URL('/qa-preview/config.json',preview.url))).json();
      const command=multi?'f:preview':'d:preview';
      assert.ok(preview.reviewReply.startsWith(multi?'确认通过 F-':'确认通过 D-'));
      assert.deepEqual(preview.reviewShell,describeReviewShell(config,command));
      assert.equal(preview.reviewShell.mode,multi?'multilingual':'single');
      assert.equal(preview.reviewShell.commentMode,'local');
      assert.equal(preview.reviewShell.siteRound,null);
      assert.equal(preview.reviewShell.imageUpload,true);
      assert.deepEqual(preview.reviewShell.devices,['pc']);
      assert.equal(preview.reviewShell.stateCount,1);
      assert.deepEqual(describeReviewShell({...config,author:'private',comment:'private',path:root},command),preview.reviewShell);
    } finally {await preview.close();}
  }
});

test('单语先行、场景、可调试能力及评论配置分开记录',()=>{
  const cfg={...base,siteRound:3,commentApi:'/api/qa-comments',states:[{},{}],
    capabilities:{imageUpload:false},dataContract:{fields:[{}],links:[{}]},nodes:[...base.nodes,{end:'mobile'}]};
  const site=describeReviewShell(cfg,'xdsite:build',{monolingualPreview:true});
  assert.equal(site.mode,'single-preview');
  assert.equal(site.commentMode,'shared-configured');
  assert.equal(site.stateCount,2);
  assert.equal(site.imageUpload,false);
  assert.ok(site.debugFields && site.debugLinks);
  assert.deepEqual(site.devices,['mobile','pc']);
  for(const commentApi of [null,'//invalid.test','https://invalid.test']) {
    assert.equal(describeReviewShell({...cfg,commentApi},'xdsite:build').commentMode,'invalid');
  }
});

test('站点可回读旧轮次，拒绝记录缺失、配置冲突及轮次错配',t=>{
  const dir=join(temp(t),'xdsite-deploy.r1');
  mkdirSync(join(dir,'assets/product'),{recursive:true});

  writeFileSync(join(dir,'assets/product/cn.html'),'demo');
  const binding={languages:['cn'],files:{'page/cn.html':fileHashes(dir)['assets/product/cn.html']}};
  const fingerprint=sha256Hex(binding);
  mkdirSync(join(dir,'assets/qa-preview'),{recursive:true});
  for(const legacy of [true,false]) {
    const shell=previewShellFiles({...base,fingerprint,siteRound:1,...(legacy?{}:{reviewShellVersion:SHELL_VERSION})},[]);
    for(const [name,bytes] of shell)writeFileSync(join(dir,'assets/qa-preview',name),bytes);
    writeFileSync(join(dir,'worker-template.js'),renderWorkerTemplate(shell.keys()));
    rmSync(join(dir,SITE_MANIFEST),{force:true});
    const files=fileHashes(dir);
    const manifest={schema:'onepage-xdsite-preview/v1',round:1,fingerprint,files,binding};
    const record=describeReviewShell(JSON.parse(shell.get('config.json')),'xdsite:build');
    const inspect=fields=>{
      writeFileSync(join(dir,SITE_MANIFEST),JSON.stringify({...manifest,...fields}));
      return inspectRound(dir).reviewShell;
    };
    if(legacy){assert.equal(inspect({}),null);continue;}
    assert.deepEqual(inspect({reviewShell:record}),record);
    assert.throws(()=>inspect({}),/工具栏来源/);
    for(const field of Object.keys(record)) {
      assert.throws(()=>inspect({reviewShell:{...record,[field]:'wrong'}}),/工具栏来源/);
    }
  }
});

test('两份记录可盲比，缺历史字段不补当前值', t=>{
  const root=temp(t);
  const cli=fileURLToPath(new URL('../bin/review-shell.mjs',import.meta.url));
  const input=(name,config)=>{
    const path=join(root,name+'.json');
    writeFileSync(path,JSON.stringify(config));
    return path;
  };
  const compare=(...files)=>execFileSync(process.execPath,[cli,...files],{encoding:'utf8'});
  const a=input('a',{reviewShell:describeReviewShell(base,'d:preview')});
  const a2=input('a2',{reviewShell:describeReviewShell(structuredClone(base),'d:preview')});
  const b=input('b',{reviewShell:describeReviewShell({...base,entry:'en.html',language:'en',languages:['en','cn']},'f:preview')});
  assert.match(compare(a,a2),/记录字段一致/);
  assert.match(compare(a,b),/生成命令.*d:preview.*f:preview/);
  assert.match(compare(a,b),/产品入口.*cn.html.*en.html/);
  assert.match(compare(input('old',{})),/未记录/);
});