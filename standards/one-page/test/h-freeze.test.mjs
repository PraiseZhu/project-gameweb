import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { byteDigest } from '../src/handoff-check.mjs';
import { crc32, packZip } from '../src/h-freeze/zip-pack.mjs';
import { verifyZip } from '../src/h-freeze/zip-verify.mjs';
import { runHFreeze } from '../src/h-freeze/h-freeze.mjs';
import { runAutoOnePage } from '../src/orchestrator/auto-onepage.mjs';
import { interruptedProcess } from './helpers/interrupted-process.mjs';
import { symlinkProbe } from './helpers/symlink.mjs';

function fixture(context) {
  const temp = fileURLToPath(new URL('../../../_tmp/',import.meta.url));
  mkdirSync(temp,{recursive:true});
  const root = mkdtempSync(join(temp,'h-freeze-'));
  context.after(() => rmSync(root,{recursive:true,force:true}));
  return root;
}

test('H：UTF-8 ZIP 完整解压，拒绝不安全的条目、元数据与尾部数据',async context => {
  const root = fixture(context);
  const content = Buffer.from('123456789');
  assert.equal(crc32(content),0xcbf43926);
  const name = '中文.html';
  writeFileSync(join(root,name),content);
  const expected = { [name]:{bytes:content.length,sha256:byteDigest(content)} };
  const zip = join(root,'file.zip');
  packZip(root,expected,zip);
  const bytes = readFileSync(zip);
  const central = bytes.readUInt32LE(bytes.length - 6);
  assert.equal(bytes.readUInt16LE(6),0x800);
  assert.equal(bytes.readUInt16LE(central + 8),0x800);
  const output = join(root,'output');
  mkdirSync(output);
  verifyZip(bytes,expected,output);
  assert.deepEqual(readFileSync(join(output,name)),content);
  const empty = join(root,'empty');
  mkdirSync(empty);
  for (const mutate of [
    copy => {copy[30 + Buffer.byteLength(name)] ^= 1;},
    copy => copy.writeUInt32LE((0o120777 << 16) >>> 0,central + 38),
    copy => copy.writeUInt32LE((0o100777 << 16) >>> 0,central + 38),
    copy => copy.writeUInt16LE(0,6),
    copy => copy.writeUInt32LE(1,central + 42),
    copy => copy.writeUInt32LE(1,central + 34),
  ]) {
    const copy = Buffer.from(bytes);
    mutate(copy);
    assert.throws(() => verifyZip(copy,expected,empty),/ZIP 回验失败/);
    assert.deepEqual(readdirSync(empty),[]);
  }
  for (const name of ['../file.xxx','/1234567890','x/.DS_Store','Thumbs.db..']) {
    const replacement = Buffer.from(name);
    assert.equal(replacement.length,Buffer.byteLength('中文.html'));
    const copy = Buffer.from(bytes);
    replacement.copy(copy,30);
    replacement.copy(copy,central + 46);
    assert.throws(() => verifyZip(copy,{[name]:Object.values(expected)[0]},empty),/不安全/);
  }
  assert.throws(() => verifyZip(bytes.subarray(0,-1),expected),/结束记录/);
  assert.throws(() => verifyZip(Buffer.concat([bytes,Buffer.from('junk')]),expected),/尾部/);
  assert.throws(() => verifyZip(bytes,{}),/条目数/);
  await symlinkProbe(context,'ZIP 打包拒绝包内符号链接',join(root,name),join(root,'link.html'),() => {
    assert.throws(() => packZip(root,{'link.html':expected[name]},join(root,'link.zip')),/普通交付文件/);
  });
  assert.throws(() => runHFreeze({slug:'demo',version:'v1.0',output:root}),/G 验包失败/);
});

test('auto-onepage：实际 A 入口暂停，不代人确认，坏断点拒绝',async context => {
  const root = fixture(context);
  const stateDir = join(root,'state');
  mkdirSync(stateDir);
  const A = {url:'https://www.figma.com/design/HTEST/fixture?node-id=1-2',languages:'cn',baseLanguage:'cn',platform:'pc',runRoot:join(root,'run')};
  const document = {id:'1:2',name:'H fixture',type:'CANVAS',children:[{id:'2:1',name:'cn_pc',type:'FRAME',children:[]}]};
  const local = {A:{tokenValue:'h-offline-synthetic-token',fetchImpl:async () => Response.json({version:'1',nodes:{'1:2':{document}}})}};
  const input = {stateDir,stages:{A}};
  const first = await runAutoOnePage(input,local);
  assert.equal(first.status,'waiting',JSON.stringify(first));
  assert.equal(first.group,1);
  assert.deepEqual(await runAutoOnePage(input,local),first);
  const state = join(stateDir,'auto-onepage.json');
  const committed = readFileSync(state);
  writeFileSync(state + '.next','孤立的旧格式检查点');
  if (['darwin','linux'].includes(process.platform)) {
  const module = new URL('../src/orchestrator/auto-onepage.mjs',import.meta.url).href;
  await interruptedProcess(String.raw`
    import fs from 'node:fs';
    import {syncBuiltinESMExports} from 'node:module';
    const rename = fs.renameSync;
    fs.renameSync = (from,to) => {
      if (to.endsWith('/auto-onepage.json')) {
        fs.writeSync(1,'ready\n');
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0);
      }
      return rename(from,to);
    };
    syncBuiltinESMExports();
    const {runAutoOnePage} = await import(process.argv[1]);
    await runAutoOnePage(JSON.parse(process.argv[2]));
  `,[module,JSON.stringify({ ...input,stages:{A:{ ...A,shownFp:first.details.fingerprintPrefix,confirmQuote:'fixture',confirmSource:'test' }} })],async () => {
    await assert.rejects(runAutoOnePage(input,local),{code:'EEXIST'});
    assert.deepEqual(readFileSync(state),committed);
  });
    assert.deepEqual(await runAutoOnePage(input,local),first);
    assert.ok(!readdirSync(stateDir).some(name => name.includes('.work-')));
    assert.deepEqual(readFileSync(state),committed);
  }
  assert.equal(readFileSync(state + '.next','utf8'),'孤立的旧格式检查点');
  await assert.rejects(runAutoOnePage({ ...input,stages:{A:{ ...A,shownFp:'0'.repeat(12),confirmQuote:'fixture',confirmSource:'test' }} },local),/摘要不符/);
  writeFileSync(state,readFileSync(state,'utf8').replace('onepage-auto/v1','onepage-auto/v2'));
  await assert.rejects(runAutoOnePage(input,local),/编排记录漂移/);
});

test('auto-onepage：非 H 阶段已落盘但收据未提交时，只接回同版正式凭证',async context => {
  if (!['darwin','linux'].includes(process.platform)) return;
  const root = fixture(context);
  const stateDir = join(root,'state');
  mkdirSync(stateDir);
  const A = {url:'https://www.figma.com/design/HTEST/fixture?node-id=1-2',languages:'cn',baseLanguage:'cn',platform:'pc',runRoot:join(root,'run')};
  const document = {id:'1:2',name:'H fixture',type:'CANVAS',children:[{id:'2:1',name:'cn_pc',type:'FRAME',children:[]}]};
  const local = {A:{tokenValue:'h-offline-synthetic-token',fetchImpl:async () => Response.json({version:'1',nodes:{'1:2':{document}}})}};
  const input = {stateDir,stages:{A}};
  const first = await runAutoOnePage(input,local);
  assert.equal(first.group,1);
  Object.assign(A,{shownFp:first.details.fingerprintPrefix,confirmQuote:'fixture',confirmSource:'test'});
  const module = new URL('../src/orchestrator/auto-onepage.mjs',import.meta.url).href;
  await interruptedProcess(String.raw`
    import fs from 'node:fs';
    import {syncBuiltinESMExports} from 'node:module';
    const write = fs.writeFileSync;
    fs.writeFileSync = (path,...args) => {
      const result = write(path,...args);
      if (typeof path === 'string' && /stage-A-[a-f0-9]+\.json$/.test(path)) {
        fs.writeSync(1,'ready\n');
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0);
      }
      return result;
    };
    syncBuiltinESMExports();
    const {runAutoOnePage} = await import(process.argv[1]);
    const document = JSON.parse(process.argv[3]);
    await runAutoOnePage(JSON.parse(process.argv[2]),{A:{tokenValue:'h-offline-synthetic-token',fetchImpl:async () => Response.json({version:'1',nodes:{'1:2':{document}}})}});
  `,[module,JSON.stringify(input),JSON.stringify(document)],() => {});
  const published = readdirSync(first.details.runDir).filter(name => /^stage-A-/.test(name));
  assert.equal(published.length,1);
  const path = join(first.details.runDir,published[0]);
  const bytes = readFileSync(path);
  const state = join(stateDir,'auto-onepage.json');
  const pending = readFileSync(state);
  const changed = { ...input,stages:{A:{ ...A,confirmQuote:'another confirmation' }}};
  assert.equal((await runAutoOnePage(changed,{}, {reconcileOnly:true})).status,'stopped');
  const alternate = join(first.details.runDir,'alternate-' + published[0]);
  renameSync(path,alternate);
  assert.equal((await runAutoOnePage(input,{}, {reconcileOnly:true})).status,'stopped');
  renameSync(alternate,path);
  writeFileSync(path,Buffer.concat([bytes,Buffer.from(' ')]));
  assert.equal((await runAutoOnePage(input,{}, {reconcileOnly:true})).status,'stopped');
  assert.deepEqual(readFileSync(state),pending);
  writeFileSync(path,bytes);
  const reconciled = await runAutoOnePage(input,{}, {reconcileOnly:true});
  assert.equal(reconciled.status,'reconciled',JSON.stringify(reconciled));
  assert.equal(reconciled.receipt.path,path);
  assert.deepEqual(readFileSync(path),bytes);
  assert.deepEqual(readdirSync(first.details.runDir).filter(name => /^stage-A-/.test(name)),published);
});
