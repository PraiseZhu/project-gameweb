import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync, brotliCompressSync } from 'node:zlib';
import test from 'node:test';
import { assembleDist, deliveryReadme, publishRound, put } from '../src/g-package/assemble-dist.mjs';
import { auditCleanliness, missingParts } from '../src/g-package/cleanliness-audit.mjs';
import { confirmG, runGPackage } from '../src/g-package/g-package.mjs';
import { fileHashes } from '../src/e-multilang/e-check.mjs';
import { inspectFontBytes } from '../src/font-identity.mjs';
import { WOFF2_TAGS } from '../src/font-unpack.mjs';
import { symlinkProbe } from './helpers/symlink.mjs';

function fixture(context) {
  const parent = fileURLToPath(new URL('../../../_tmp/',import.meta.url));
  mkdirSync(parent,{ recursive:true });
  const root = mkdtempSync(join(parent,'g-package-'));
  context.after(() => rmSync(root,{ recursive:true,force:true }));
  return root;
}

test('G：零加工复制、R243 红头、H23、URL 大小写与反污染', async (context) => {
  const root = fixture(context);
  const source = join(root,'original');
  const dist = join(root,'dist');
  put(source,'en.html','<!doctype html><link rel="stylesheet" href="css/main.css"><img src="assets/Art.png"><script src="js/main.js"></script>\n<p id="copy" data-untranslated>—</p>');
  put(source,'css/main.css','@font-face{font-family:used;src:url(font/A.woff2)} body{font-family:used} section{background:url(../assets/Art.png)}');
  put(source,'css/font/A.woff2','test-font');
  put(source,'assets/Art.png','test-image');
  put(source,'assets/history/Spare.png','historical');
  put(source,'js/main.js','import "./scenes.mjs";');
  put(source,'js/scenes.mjs','export const example = () => fetch("assets/Art.png");');
  const originals = fileHashes(source);
  const warnings = missingParts(source,originals);
  assert.deepEqual(warnings,[{ code:'R243',file:'en.html',marker:'data-untranslated',id:'copy',line:2 }]);
  const readme = deliveryReadme(['en'],warnings);
  assert.match(readme.toString(),/^<h1 style="color:#b00020">🔴 R243/);
  const expected = assembleDist(source,dist,originals);
  assert.deepEqual(fileHashes(source),originals);
  assert.deepEqual(auditCleanliness(dist,expected).problems,[]);
  writeFileSync(join(dist,'js/scenes.mjs'),'export const example = () => fetch("assets/art.png");');
  put(dist,'qa-shell/index.html','qa');
  put(dist,'fixtures/list.json','{"testData":true}');
  put(dist,'css/font/Unused.woff2','font');
  put(dist,'js/config.js','const path = "/Users/fixture/art.png";');
  put(dist,'assets/.DS_Store','system');
  assert.throws(() => auditCleanliness(dist,expected),/SHA-256/);
  const problems = auditCleanliness(dist,fileHashes(dist)).problems;
  for (const path of ['js/scenes.mjs','qa-shell/index.html','fixtures/list.json','css/font/Unused.woff2','js/config.js','assets/.DS_Store']) assert.ok(problems.some((row) => row.file === path),path);
  await symlinkProbe(context,'分发副本拒绝包内符号链接',join(dist,'assets/Art.png'),join(dist,'assets/Alias.png'),() => {
    assert.throws(() => auditCleanliness(dist,fileHashes(dist)),/普通文件/);
  });
});

test('G：锁和原子轮号、体积阈值、确认绑定及拒读部署副本', async (context) => {
  const root = fixture(context);
  const first = await publishRound(root,async (scratch) => { put(scratch,'receipt','r1'); return { status:'pass' }; });
  assert.equal(first.pack,join(root,'g-package.r1'));
  assert.equal((await publishRound(root,async () => ({ status:'stopped' }))).status,'stopped');
  mkdirSync(join(root,'.g-package-lock'));
  await assert.rejects(publishRound(root,async () => ({ status:'pass' })),{ code:'EEXIST' });
  rmSync(join(root,'.g-package-lock'),{ recursive:true });
  const second = await publishRound(root,async (scratch) => { put(scratch,'receipt','r2'); return { status:'pass' }; });
  assert.equal(second.pack,join(root,'g-package.r2'));
  assert.deepEqual(readdirSync(root).sort(),['g-package.r1','g-package.r2']);
  await assert.rejects(runGPackage({ pagePack:join(root,'xdsite-deploy.r13','assets','product') }),/XD Sites 部署副本/);
  const pack = join(root,'size');
  put(pack,'assets/scene.mp4','x');
  truncateSync(join(pack,'assets/scene.mp4'),15_000_001);
  const audit = auditCleanliness(pack,fileHashes(pack));
  assert.deepEqual(audit.warnings,[{ code:'VIDEO_SIZE',path:'assets/scene.mp4',bytes:15_000_001,limit:15_000_000 }]);
  assert.equal(audit.top10[0].path,'assets/scene.mp4');
  const details = { warnings:audit.warnings,top10:audit.top10,totalBytes:audit.totalBytes };
  const value = { schema:'onepage-g-size-confirmation/v1',actor:'synthetic',basis:'同意测试放行',fingerprint:'current',details };
  const input = { value,bytes:Buffer.from(JSON.stringify(value)) };
  assert.equal(confirmG(input,'size','current',details).value,value);
  assert.throws(() => confirmG(input,'size','drift',details),/当前有效/);
  assert.throws(() => confirmG(input,'size','current',{...details,totalBytes:0}),/当前有效/);
  assert.throws(() => confirmG(input,'skip','current',details),/当前有效/);
});

test('G：阻断一般机器路径和跨块的可见资源路径，保留网站引用与 H23 字节', (context) => {
  const root = fixture(context);
  put(root,'assets/Art.png',Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,0x80]));
  put(root,'assets/history/Spare.webp',Buffer.concat([Buffer.from([0xff,0x99]),
    Buffer.from('riff/opt/looks/like/path\0https://cdn.example/opt/game\0/assets/Art.png\0')]));
  put(root,'index.html','<img src="/assets/Art.png?rev=1"><a href="https://cdn.example/opt/game">Go</a><img src="//cdn.example/opt/main.png">');
  const safe = fileHashes(root);
  assert.deepEqual(auditCleanliness(root,safe).problems,[]);
  assert.deepEqual(fileHashes(root),safe);

  put(root,'js/source.js','const source = "/opt/build-agent/private/page";');
  put(root,'js/debug.js','const source = "/unlisted/build/source";');
  put(root,'js/local.js','const source = ' + JSON.stringify('D:\\team\\build') + ';');
  put(root,'js/share.js','const source = ' + JSON.stringify('\\\\lab-server\\team\\work') + ';');
  put(root,'js/file.js','const source = "file:/srv/work/design";');
  put(root,'assets/shot.png',Buffer.concat([Buffer.from([0x89,0x50,0x4e,0x47]),Buffer.from('tEXtSource\0/opt/build/source.psd\0')]));
  put(root,'assets/history/Master.mp4',Buffer.concat([Buffer.alloc(64 * 1024 - 4,0x81),Buffer.from('\0/opt/capture/input.mov\0')]));
  put(root,'css/font/Private.woff2',Buffer.concat([Buffer.from('wOF2\0'),Buffer.from('/srv/font-build/input.ttf\0')]));
  const originals = fileHashes(root);
  const report = auditCleanliness(root,originals);
  for (const file of ['js/source.js','js/debug.js','js/local.js','js/share.js','js/file.js','assets/shot.png','assets/history/Master.mp4','css/font/Private.woff2']) {
    assert.ok(report.problems.some((problem) => problem.file === file && /本机绝对路径/.test(problem.reason)),file);
  }
  assert.ok(!report.problems.some((problem) => Object.hasOwn(safe,problem.file)));
  assert.deepEqual(fileHashes(root),originals);
});

test('G：短 Windows 根路径不能借转义形状绕过普通内容扫描', (context) => {
  const root = fixture(context);
  const short = '\\a\\b';
  put(root,'notes.txt','Working folder: ' + short);
  put(root,'index.html','<p>Folder: ' + short + '</p>');
  put(root,'js/comment.js','// "' + short + '"\nconst ok = true;');
  put(root,'js/value.js','const folder = ' + JSON.stringify(short) + ';');
  put(root,'js/identity.js','const mixed = "' + short + '";');
  put(root,'css/comment.css','/* .label { content: "\\31\\32"; } */');
  const files = fileHashes(root);
  assert.deepEqual(auditCleanliness(root,files).problems.map(({ file }) => file).sort(),Object.keys(files).sort());
  assert.deepEqual(fileHashes(root),files);
});

test('G：二进制字体表偶发 \\c\\e 与随机驱动器字节不误报，真实二进制泄露路径（含单字符首段）仍拦截', (context) => {
  const root = fixture(context);
  put(root,'index.html','<!doctype html><link rel="stylesheet" href="css/main.css">');
  put(root,'css/main.css','@font-face{font-family:a;src:url(font/Glyph.ttf)}@font-face{font-family:b;src:url(font/LeakUnc.ttf)}@font-face{font-family:c;src:url(font/LeakDrive.ttf)}@font-face{font-family:d;src:url(font/LeakShortDrive.ttf)}@font-face{font-family:e;src:url(font/LeakShortUnc.ttf)}body{font-family:a,b,c,d,e}');
  // 真实 16-bit TTF 偏移表字节序列含 `\\c\\e 与随机 D:\\\'z1P
  put(root,'css/font/Glyph.ttf',Buffer.concat([Buffer.from('00010000','hex'),Buffer.from('455c485c4e5c555c595c5e5c605c635c655c6e5c715c','hex'),Buffer.from('\0D:\\\'z1P\0')]));
  put(root,'css/font/LeakUnc.ttf',Buffer.concat([Buffer.from('00010000','hex'),Buffer.from('\0\\\\lab-server\\team\\work\0')]));
  put(root,'css/font/LeakDrive.ttf',Buffer.concat([Buffer.from('00010000','hex'),Buffer.from('\0D:\\team\\build\\font.ttf\0')]));
  put(root,'css/font/LeakShortDrive.ttf',Buffer.concat([Buffer.from('00010000','hex'),Buffer.from('\0D:\\a\\_work\\repo\0')]));
  put(root,'css/font/LeakShortUnc.ttf',Buffer.concat([Buffer.from('00010000','hex'),Buffer.from('\0\\\\a\\share\\repo\0')]));
  const files = fileHashes(root);
  const problems = auditCleanliness(root,files).problems;
  assert.equal(problems.some((row) => row.file === 'css/font/Glyph.ttf'), false, JSON.stringify(problems));
  for (const leaked of ['css/font/LeakUnc.ttf','css/font/LeakDrive.ttf','css/font/LeakShortDrive.ttf','css/font/LeakShortUnc.ttf']) {
    assert.equal(problems.some((row) => row.file === leaked && /本机绝对路径/.test(row.reason)), true, leaked + ': ' + JSON.stringify(problems));
  }
});

// 最小字体拼具：真实表目录（numTables、offset、length、4 字节对齐），字节内容自定。
function buildSfnt(flavor,tableEntries) {
  const entries = [...tableEntries].sort(([left],[right]) => left < right ? -1 : 1);
  const numTables = entries.length;
  const header = Buffer.alloc(12 + numTables * 16);
  Buffer.from(flavor,'latin1').copy(header,0);
  header.writeUInt16BE(numTables,4);
  let cursor = header.length;
  const parts = [header];
  entries.forEach(([tag,data],index) => {
    header.write(tag,12 + index * 16,'ascii');
    header.writeUInt32BE(cursor,12 + index * 16 + 8);
    header.writeUInt32BE(data.length,12 + index * 16 + 12);
    parts.push(data);
    cursor += data.length;
    if (data.length % 4) {
      const pad = 4 - (data.length % 4);
      parts.push(Buffer.alloc(pad));
      cursor += pad;
    }
  });
  return Buffer.concat(parts);
}

const buildTtf = (tables) => buildSfnt('\x00\x01\x00\x00',tables);
const buildOtf = (tables) => buildSfnt('OTTO',tables);

function buildWoff(flavor,tableEntries) {
  const entries = [...tableEntries].sort(([left],[right]) => left < right ? -1 : 1);
  const numTables = entries.length;
  const dirSize = 44 + numTables * 20;
  let cursor = dirSize;
  const rows = entries.map(([tag,data]) => {
    const packed = deflateSync(data);
    const compressed = packed.length < data.length;
    const stored = compressed ? packed : Buffer.from(data);
    const row = { tag,data,stored,compLength:compressed ? packed.length : data.length,offset:cursor };
    cursor += row.compLength;
    if (cursor % 4) cursor += 4 - (cursor % 4);
    return row;
  });
  const header = Buffer.alloc(dirSize);
  header.write('wOFF',0,'ascii');
  Buffer.from(flavor,'latin1').copy(header,4);
  header.writeUInt32BE(cursor,8);
  header.writeUInt16BE(numTables,12);
  rows.forEach((row,index) => {
    const rec = 44 + index * 20;
    header.write(row.tag,rec,'ascii');
    header.writeUInt32BE(row.offset,rec + 4);
    header.writeUInt32BE(row.compLength,rec + 8);
    header.writeUInt32BE(row.data.length,rec + 12);
  });
  const parts = [header];
  let position = dirSize;
  for (const row of rows) {
    if (position < row.offset) { parts.push(Buffer.alloc(row.offset - position)); position = row.offset; }
    parts.push(row.stored);
    position += row.stored.length;
  }
  const woff = Buffer.concat(parts);
  if (woff.length < cursor) return Buffer.concat([woff,Buffer.alloc(cursor - woff.length)]);
  return woff;
}

// WOFF2 打包器（测试用）：无变换、单块 brotli 压缩，tag 索引见 font-unpack 的 WOFF2_TAGS。
function writeBase128(value) {
  const bytes = [];
  let n = value;
  do { bytes.unshift(n & 0x7f); n = Math.floor(n / 128); } while (n > 0);
  for (let i = 0; i < bytes.length - 1; i += 1) bytes[i] |= 0x80;
  return Buffer.from(bytes);
}

function buildWoff2(tableEntries) {
  const parts = [];
  const datas = [];
  for (const [tag,data] of tableEntries) {
    const idx = WOFF2_TAGS.indexOf(tag);
    const flags = idx < 0 ? 63 : tag === 'glyf' || tag === 'loca' ? (3 << 6) | idx : idx;
    parts.push(Buffer.from([flags]));
    if (idx < 0) parts.push(Buffer.from(tag,'ascii'));
    parts.push(writeBase128(data.length));
    datas.push(data);
  }
  const compressed = brotliCompressSync(Buffer.concat(datas));
  const header = Buffer.alloc(48);
  header.write('wOF2',0,'ascii');
  header.writeUInt32BE(0x00010000,4);
  header.writeUInt16BE(tableEntries.length,12);
  header.writeUInt32BE(compressed.length,20);
  const out = Buffer.concat([header,...parts,compressed]);
  out.writeUInt32BE(out.length,8);
  return out;
}

const utf16be = (text) => {
  const buf = Buffer.alloc(text.length * 2);
  for (let index = 0; index < text.length; index++) buf.writeUInt16BE(text.charCodeAt(index),index * 2);
  return buf;
};
const macBytes = (text) => Buffer.from(text,'latin1');

// name 表：count 条记录 + string storage。
function buildNameTable(records) {
  let storageLength = 0;
  const rows = records.map(({ platform,bytes }) => {
    const row = { platform,bytes,offset:storageLength };
    storageLength += bytes.length;
    return row;
  });
  const head = Buffer.alloc(6 + rows.length * 12);
  head.writeUInt16BE(0,0);
  head.writeUInt16BE(rows.length,2);
  head.writeUInt16BE(6 + rows.length * 12,4);
  rows.forEach((row,index) => {
    const rec = 6 + index * 12;
    head.writeUInt16BE(row.platform,rec);
    head.writeUInt16BE(1,rec + 6);
    head.writeUInt16BE(row.bytes.length,rec + 8);
    head.writeUInt16BE(row.offset,rec + 10);
  });
  return Buffer.concat([head,...rows.map((row) => row.bytes)]);
}

function cffIndex(strings) {
  if (!strings.length) return Buffer.from([0,0]);
  const data = Buffer.concat(strings);
  const count = strings.length;
  const head = Buffer.alloc(3);
  head.writeUInt16BE(count,0);
  head[2] = 1;
  const offsets = Buffer.alloc(count + 1);
  let cursor = 1;
  strings.forEach((item,index) => {
    offsets[index] = cursor;
    cursor += item.length;
  });
  offsets[count] = cursor;
  return Buffer.concat([head,offsets,data]);
}

// CFF：header + Name INDEX + Top DICT INDEX + String INDEX，只够本扫描消费。
function buildCffTable({ name = 'Fixture',strings = [] } = {}) {
  const header = Buffer.from([1,0,4,4]);
  return Buffer.concat([header,cffIndex([Buffer.from(name,'latin1')]),cffIndex([]),cffIndex(strings.map((item) => Buffer.from(item,'latin1')))]);
}

// name 表头损坏（count 虚增超出表尾）：表目录仍有效，但内部解析必须失败。
// 存储区明文路径以 \0 起始：二进制整份扫描要求路径前是空字节边界才能命中。
function corruptNameTable(pathText) {
  const copy = Buffer.from(buildNameTable([{ platform:1,bytes:macBytes('\0' + pathText + '\0') }]));
  copy.writeUInt16BE(50,2);
  return copy;
}

// CFF String INDEX 损坏：count=2 时 3 个偏移读成 [1,2,0]（末偏移恰是明文路径的前导 \0），
// 非递增校验必然失败且与路径内容无关；路径前仍是空字节边界，回退整份扫描能命中。
function corruptCffTable(pathText) {
  const header = Buffer.from([1,0,4,4]);
  const names = cffIndex([Buffer.from('Fixture','latin1')]);
  const emptyTop = cffIndex([]);
  const badStrings = Buffer.concat([Buffer.from([0,2,1,1,2]),Buffer.from('\0' + pathText + '\0','latin1')]);
  return Buffer.concat([header,names,emptyTop,badStrings]);
}

// 同一布局但 String INDEX 合法且不含路径：对照组，证明损坏用例命中的是回退扫描。
function cleanCffTable() {
  return buildCffTable({ name:'Fixture' });
}

// meta 表（OpenType 标准布局）：16 字节头（version=1、flags、dataOffset、numDataMaps 在 +12）
// + DataMap 记录从 +16 起（tag + dataOffset 相对表头 + dataLength）。
function buildMetaTable(dataMaps) {
  const head = Buffer.alloc(16 + dataMaps.length * 12);
  head.writeUInt32BE(1,0);
  head.writeUInt32BE(16 + dataMaps.length * 12,8);
  head.writeUInt32BE(dataMaps.length,12);
  let cursor = 16 + dataMaps.length * 12;
  const parts = [head];
  dataMaps.forEach(({ tag,data },index) => {
    const rec = 16 + index * 12;
    head.write(tag,rec,'ascii');
    head.writeUInt32BE(cursor,rec + 4);
    head.writeUInt32BE(data.length,rec + 8);
    parts.push(data);
    cursor += data.length;
  });
  return Buffer.concat(parts);
}

// meta dataMap 越界：唯一映射指向表尾之后，结构不合法；值仍在表内，回退扫描能命中。
function corruptMetaTable(pathText) {
  const copy = Buffer.from(buildMetaTable([{ tag:'dlng',data:Buffer.from('\0' + pathText + '\0','latin1') }]));
  copy.writeUInt32BE(copy.length + 64,20);
  return copy;
}

// name 表尾截断：合法 family 记录（platform 3，UTF-16BE）在表内，第二条记录的
// 字符串偏移指向物理表尾之后（真越界）。身份解析（宽松模式）应跳过越界记录仍识别出 family；
// G 干净度（严格模式）必须整张表判解析失败并回退整份扫描，命中尾部的明文路径。
function truncatedNameTable(family,pathText) {
  const wide = utf16be(family);
  const head = Buffer.alloc(6 + 24);
  head.writeUInt16BE(2,2);
  head.writeUInt16BE(6 + 24,4);
  head.writeUInt16BE(3,6);
  head.writeUInt16BE(1,12);
  head.writeUInt16BE(wide.length,14);
  head.writeUInt16BE(0,16);
  head.writeUInt16BE(3,18);
  head.writeUInt16BE(1,24);
  head.writeUInt16BE(10,26);
  head.writeUInt16BE(wide.length + 128,28);
  return Buffer.concat([head,wide,Buffer.from('\0' + pathText + '\0','latin1')]);
}

test('G：字体只查文字信息（name/CFF/Debg/meta），字形与排版表不看，读不出表目录退回整份扫描', async (context) => {
  const leakUtf16 = '/opt/font-build/private';
  const leakMac = 'D:\\team\\build\\font';
  const pathBytes = Buffer.from('\0/opt/font-build/private\0','latin1');
  const cases = [
    ['glyf 字形字节不报',false,() => buildTtf([['glyf',pathBytes],['name',buildNameTable([{ platform:3,bytes:utf16be('Fixture') }])]])],
    ['gvar 字形字节不报',false,() => buildTtf([['gvar',pathBytes],['name',buildNameTable([{ platform:3,bytes:utf16be('Fixture') }])]])],
    ['GPOS/GSUB 排版字节不报',false,() => buildTtf([['GPOS',pathBytes],['GSUB',pathBytes],['name',buildNameTable([{ platform:3,bytes:utf16be('Fixture') }])]])],
    ['name UTF-16BE 本机路径报',true,() => buildTtf([['name',buildNameTable([{ platform:3,bytes:utf16be(leakUtf16) }])]])],
    ['name Mac 单字节本机路径报',true,() => buildTtf([['name',buildNameTable([{ platform:1,bytes:macBytes(leakMac) }])]])],
    ['name 只有 http(s) 网址不报',false,() => buildTtf([['name',buildNameTable([{ platform:3,bytes:utf16be('https://fonts.example/license') },{ platform:1,bytes:macBytes('http://fonts.example/about') }])]])],
    ['同内容打成 woff 结论相同',true,() => buildWoff('\x00\x01\x00\x00',[['glyf',pathBytes],['name',buildNameTable([{ platform:3,bytes:utf16be(leakUtf16) }])]])],
    ['同内容打成 woff2 结论相同',true,() => buildWoff2([['glyf',pathBytes],['name',buildNameTable([{ platform:3,bytes:utf16be(leakUtf16) }])]])],
    ['otf CFF String INDEX 本机路径报',true,() => buildOtf([['CFF ',buildCffTable({ strings:[leakMac] })],['name',buildNameTable([{ platform:3,bytes:utf16be('Fixture') }])]])],
    ['otf CFF Name INDEX 本机路径报',true,() => buildOtf([['CFF ',buildCffTable({ name:leakMac })],['name',buildNameTable([{ platform:3,bytes:utf16be('Fixture') }])]])],
    ['Debg 调试表本机路径报',true,() => buildTtf([['Debg',Buffer.from('{"built":"' + leakUtf16 + '"}','latin1')],['name',buildNameTable([{ platform:3,bytes:utf16be('Fixture') }])]])],
    ['meta 标准布局合法、dlng 值是本机路径报',true,() => buildTtf([['meta',buildMetaTable([{ tag:'dlng',data:macBytes('/opt/font-build/private') }])],['name',buildNameTable([{ platform:3,bytes:utf16be('Fixture') }])]])],
    ['meta 标准布局合法、dlng 值是 en-Latn 不报',false,() => buildTtf([['meta',buildMetaTable([{ tag:'dlng',data:macBytes('en-Latn') }])],['name',buildNameTable([{ platform:3,bytes:utf16be('Fixture') }])]])],
    ['meta numDataMaps=0 有效空表不报',false,() => buildTtf([['meta',buildMetaTable([])],['glyf',pathBytes],['name',buildNameTable([{ platform:3,bytes:utf16be('Fixture') }])]])],
    ['非首选 name 记录（platform 2 单字节）本机路径报',true,() => buildTtf([['name',buildNameTable([{ platform:3,bytes:utf16be('Fixture') },{ platform:2,bytes:macBytes(leakMac) }])]])],
    ['有效空 name 表不报',false,() => buildTtf([['name',buildNameTable([])],['glyf',pathBytes]])],
    ['目录有效但 name 内部损坏：回退整份扫描报出明文路径',true,() => buildTtf([['name',corruptNameTable('/opt/font-build/private')],['glyf',pathBytes]])],
    ['对照组：合法且不含路径的 CFF 不报',false,() => buildOtf([['CFF ',cleanCffTable()],['name',buildNameTable([{ platform:3,bytes:utf16be('Fixture') }])]])],
    ['目录有效但 CFF 内部损坏（INDEX 非递增）：回退整份扫描报出明文路径',true,() => buildOtf([['CFF ',corruptCffTable('D:\\team\\build\\font')],['name',buildNameTable([{ platform:3,bytes:utf16be('Fixture') }])]])],
    ['空表目录（numTables=0）：回退整份扫描报出明文路径',true,() => Buffer.concat([Buffer.from('\x00\x01\x00\x00','latin1'),Buffer.from([0,0,0,16,0,0,0,0]),pathBytes])],
    ['重复表目录：回退整份扫描报出明文路径',true,() => buildTtf([['name',corruptNameTable('/opt/font-build/private')],['name',buildNameTable([{ platform:3,bytes:utf16be('Fixture') }])]])],
    ['name 平台 3 奇数字节（严格模式判失败）：回退整份扫描报出明文路径',true,() => buildTtf([['name',buildNameTable([{ platform:3,bytes:macBytes('\0/opt/font-build/private\0') }])]])],
    ['meta dataMap 越界：回退整份扫描报出明文路径',true,() => buildTtf([['meta',corruptMetaTable('/opt/font-build/private')],['name',buildNameTable([{ platform:3,bytes:utf16be('Fixture') }])]])],
    ['woff 损坏回退：路径只在解包后的 sfnt 里（压缩原件不含）仍报',true,() => buildWoff('\x00\x01\x00\x00',[['glyf',pathBytes],['name',corruptNameTable('/opt/font-build/private')]])],
  ];
  for (const [title,shouldReport,build] of cases) {
    await context.test(title,(sub) => {
      const root = fixture(sub);
      put(root,'index.html','<!doctype html><link rel="stylesheet" href="css/main.css">');
      put(root,'css/main.css','@font-face{font-family:f;src:url(font/Target.ttf)}body{font-family:f}');
      put(root,'css/font/Target.ttf',build());
      const files = fileHashes(root);
      const problems = auditCleanliness(root,files).problems;
      const hit = problems.some((row) => row.file === 'css/font/Target.ttf' && /本机绝对路径/.test(row.reason));
      assert.equal(hit,shouldReport,JSON.stringify(problems));
    });
  }

  await context.test('name 尾截断：身份解析宽松跳过越界记录仍识别 family，G 严格模式回退整份扫描报出路径',(sub) => {
    const bytes = buildTtf([['name',truncatedNameTable('FamLeaked','/opt/font-build/private')]]);
    const identity = inspectFontBytes(bytes);
    assert.equal(identity.family,'FamLeaked',JSON.stringify({ family:identity.family,note:identity.note }));
    const root = fixture(sub);
    put(root,'index.html','<!doctype html><link rel="stylesheet" href="css/main.css">');
    put(root,'css/main.css','@font-face{font-family:f;src:url(font/Target.ttf)}body{font-family:f}');
    put(root,'css/font/Target.ttf',bytes);
    const files = fileHashes(root);
    const problems = auditCleanliness(root,files).problems;
    assert.ok(problems.some((row) => row.file === 'css/font/Target.ttf' && /本机绝对路径/.test(row.reason)),JSON.stringify(problems));
  });
});

test('G：按 JSON 和 JS 字符串语法识别转义，不放过字面 Windows 路径', (context) => {
  const root = fixture(context);
  const slash = String.fromCharCode(92);
  const escapes = (...parts) => parts.map((part) => slash + part).join('');
  const unicode = escapes('u0041','u0042');
  const controls = escapes('b','f','n','r','t','u0000');
  put(root,'data.json','{"unicode":"' + unicode + '","controls":"' + controls + '"}');
  put(root,'js/valid.js','const ratio = 10 / 2; const nul = "' + escapes('0','0') + '";');
  put(root,'js/division.js','const ratio = {} / 2; const nul = "' + escapes('0','0') + '"; const next = 10 / 2;');
  const tick = String.fromCharCode(96);
  put(root,'js/valid.mjs','const caption = ' + tick + 'Nested ' + '$' + '{' + tick + 'template' + tick + '}' + tick
    + '; export const glyphs = "' + escapes('u{1F600}','u{1F603}','0') + '";');
  put(root,'js/template-text.js','const value = ' + tick + '"' + unicode + '"' + tick + ';');
  const safe = fileHashes(root);
  assert.deepEqual(auditCleanliness(root,safe).problems,[]);

  put(root,'invalid.json','{"invalid":"' + unicode + '","nul":"' + escapes('0','0') + '"}');
  const rooted = escapes('u0041','u0042');
  put(root,'windows.json',JSON.stringify({ rooted }));
  put(root,'js/windows.js','const path = ' + JSON.stringify(rooted) + ';');
  put(root,'js/comment.js','const ratio = 10 / 2; // "' + unicode + '"');
  put(root,'js/template.js','const value = ' + tick + JSON.stringify(rooted).slice(1,-1) + tick + ';');
  put(root,'js/legacy.js','const text = "' + escapes('01','0') + '";');
  const files = fileHashes(root);
  assert.deepEqual(auditCleanliness(root,files).problems.map(({file}) => file).sort(),
    Object.keys(files).filter((file) => !Object.hasOwn(safe,file)).sort());
  assert.deepEqual(fileHashes(root),files);
});

test('G：各语言字面量先按语义解码再查绝对路径', (context) => {
  const root = fixture(context);
  const slash = String.fromCharCode(92);
  const tick = String.fromCharCode(96);
  const posix = slash + '2f opt' + slash + '2f build' + slash + '2f source.psd';
  const jsPath = slash + 'u002fopt' + slash + 'x2fbuild' + slash + 'u{2f}source.psd';
  const cases = {
    'css/property.css':'.x::before { cont' + slash + '65 nt: "' + posix + '"; }',
    'css/custom.css':'.x { --source: "' + posix + '"; }',
    'css/import.css':'@import "' + posix + '";',
    'css/quoted-url.css':'.x { background: url("' + posix + '"); }',
    'css/unquoted-url.css':'.x { background: u' + slash + '72 l(' + posix + '); }',
    'css/drive.css':'.x { --source: "C:' + slash + 'temp"; }',
    'css/file.css':'.x { --source: "file:' + slash + '/opt/source"; }',
    'css/comment.css':'/* "' + slash + '31' + slash + '32" */',
    'css/bad.css':'.x { --source: "' + slash + '31' + slash + '32\n}',
    'data.json':'{"source":"' + slash + 'u002fopt' + slash + 'u002fsource"}',
    'windows.json':'{"source":"' + slash + 'u005cUsers' + slash + 'u005csource"}',
    'js/posix.js':'const value = "' + jsPath + '";',
    'js/windows.js':'const value = "' + slash + 'x5cUsers' + slash + 'u{5c}source";',
    'js/template.mjs':'export const value = ' + tick + jsPath + '$' + '{1}' + tick + ';',
  };
  for (const [file,contents] of Object.entries(cases)) put(root,file,contents);
  put(root,'assets/Art.png','fixture');
  put(root,'css/safe.css','.x{ --label: "Score ' + slash + '31' + slash + '32"; background: u' + slash + '72 l(' + slash + '2f assets/Art.png); }');
  put(root,'js/safe.mjs','const ratio = 8 / 2; export const label = ' + tick + slash + '0$' + '{ratio}' + slash + 'u{1F600}' + tick + ';');
  const files = fileHashes(root);
  const { problems } = auditCleanliness(root,files);
  assert.deepEqual(problems.filter(({reason}) => reason === '本机绝对路径').map(({file}) => file).sort(),Object.keys(cases).sort());
  assert.ok(problems.every(({file}) => Object.hasOwn(cases,file)));
  assert.deepEqual(fileHashes(root),files);
});

test('G：JS 字符串和模板按同一语义处理身份转义', (context) => {
  const root = fixture(context);
  const slash = String.fromCharCode(92);
  const cases = [
    ['drive', 'C' + slash + ':' + slash.repeat(2) + 'Users' + slash.repeat(2) + 'designer' + slash.repeat(2) + 'source', true],
    ['posix', slash + '/'+ slash + 'opt' + slash + 'x2fbuild' + slash + 'u{2f}source', true],
    ['root', slash + 'x5c' + slash + 'Users' + slash + 'u005csource', true],
    ['file', 'file' + slash + ':' + slash + '/opt/source', true],
    ['prose', 'Score' + slash + ': 42' + slash + '! ' + slash + 'q' + slash + '😀' + slash + 'n' + slash + '0' + slash + 'u{1F600}', false],
    ...['01','8','9','xG0','u12G4','u{}','u{110000}'].map((escape,index) =>
      ['invalid-' + index, slash + escape + ' ' + slash + 'a' + slash + 'b', true]),
  ];
  const blocked = [];
  for (const [name,value,shouldBlock] of cases) {
    for (const [kind,quote] of [['single',"'"],['double','"'],['template',String.fromCharCode(96)]]) {
      const path = 'js/' + name + '-' + kind + '.mjs';
      put(root,path,'export const value = ' + quote + value + quote + ';');
      if (shouldBlock) blocked.push(path);
    }
  }
  const files = fileHashes(root);
  assert.deepEqual(auditCleanliness(root,files).problems.map(({file}) => file).sort(),blocked.sort());
  assert.deepEqual(fileHashes(root),files);
});

test('G：按解码后的 CSS content 字面量检查本机绝对路径', (context) => {
  const root = fixture(context);
  const encode = (value) => [...value].map((char) => '\\' + char.codePointAt(0).toString(16)).join('');
  const css = (value) => '.label::before { content: "' + value + '"; }';
  put(root,'css/windows.css',css(encode('\\Users\\designer\\source')));
  put(root,'css/posix.css',css('Source: \\00002f opt\\/build\\/input.psd'));
  put(root,'css/whitespace.css',css('Source: \\2f\r\nopt\\2f\tbuild\\2f\fsource'));
  put(root,'css/continuation.css',css('Source: \\2f opt\\\r\n/build/source'));
  put(root,'css/ordinary.css',css('Score \\31 \\32  \\! \\000041B \\"OK\\"'));
  put(root,'css/no-context.css','/* ' + css('\\31\\32') + ' */');
  const files = fileHashes(root);
  assert.deepEqual(auditCleanliness(root,files).problems.map(({file}) => file).sort(),
    ['css/continuation.css','css/no-context.css','css/posix.css','css/whitespace.css','css/windows.css']);
  assert.deepEqual(fileHashes(root),files);
});

test('G：识别 Windows 当前卷根路径，网页转义与固定种子混合资源不误报', (context) => {
  const root = fixture(context);
  function mixed(header,seed) {
    const bytes = Buffer.alloc(2 * 64 * 1024 + 137);
    let state = seed;
    for (let index = 0; index < bytes.length; index++) {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      bytes[index] = state & 0xff;
    }
    header.copy(bytes);
    Buffer.from('pixel/opt/build/asset\x80noise\\Design\\private\\master.psd\x81').copy(bytes,64 * 1024 - 12);
    return bytes;
  }
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489','hex');
  const mp4 = Buffer.from('000000186674797069736f6d0000020069736f6d6d703431','hex');
  put(root,'assets/Thumb.png',mixed(png,0x51f62e4d));
  put(root,'assets/history/Clip.mp4',mixed(mp4,0xa3e31897));
  put(root,'index.html','<img src="assets/Thumb.png"><p>&#92;n&#92;t</p>');
  put(root,'js/plain.js','const breaks = "\\n\\t"; const escaped = "\\u0041\\u0042"; const relative = "assets/Thumb.png";');
  put(root,'css/main.css','.icon::before { content: "\\31\\32"; }');
  const clean = fileHashes(root);
  assert.deepEqual(auditCleanliness(root,clean).problems,[]);
  assert.deepEqual(fileHashes(root),clean);

  put(root,'notes.txt','Working folder: \\Users\\designer\\source');
  put(root,'js/rooted.js','const rooted = ' + JSON.stringify('\\Design\\Build\\master.psd') + ';');
  const leaked = mixed(mp4,0x1de45f71);
  Buffer.from('\0\\Build\\Working\\Master.mov\0').copy(leaked,64 * 1024 - 4);
  put(root,'assets/history/Raw.mp4',leaked);
  const originals = fileHashes(root);
  const audit = auditCleanliness(root,originals);
  assert.deepEqual(audit.problems.map(({ file }) => file).sort(),['assets/history/Raw.mp4','js/rooted.js','notes.txt']);
  assert.ok(audit.problems.every(({reason}) => /本机绝对路径/.test(reason)));
  assert.deepEqual(fileHashes(root),originals);
});
