import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { describeFile } from '../src/assets-manifest.mjs';
import { applyAssets } from '../src/c-patch.mjs';

const picture = (id,path,child = '') => '<div id="' + id + '"><img data-src="' + path + '">'
  + '<noscript><img src="' + path + '"></noscript>' + child + '</div>';

// File identity, node ownership and archiving are independent of image encoding.
// c-patch.test.mjs exercises the production encoder, browser and rollback.
function fixture(t,{ sharedImage = true,sharedOriginal = true } = {}) {
  const build = mkdtempSync(join(tmpdir(),'onepage-c4-'));
  t.after(() => rmSync(build,{ recursive:true,force:true }));
  const root = join(build,'page');
  const source = join(build,'material');
  const put = (dir,path,bytes) => {
    mkdirSync(dirname(join(dir,path)),{ recursive:true });
    writeFileSync(join(dir,path),bytes);
  };
  function asset(dir,end,image,original) {
    const file = (name,format) => {
      const path = (format === 'png' ? 'assets/retained/original/' : 'assets/') + name + '.' + format;
      put(dir,path,name);
      return { ...describeFile(dir,path),format };
    };
    return { ...file(image,'webp'),original:file(original,'png'),end,nodeId:'1:2',module:'1:1',
      box:{ x:0,y:0,w:1,h:1 },visualFingerprint:image };
  }
  const pc = asset(root,'pc','left','raw');
  const mobile = asset(root,'mobile',sharedImage ? 'left' : 'right',sharedOriginal ? 'raw' : 'raw-right');
  const manifest = { assets:[pc,mobile],retained:[],fonts:[] };
  const page = { baseLanguage:'cn',nodes:[pc,mobile].map(({ end,nodeId,path }) => ({ end,nodeId,domId:end,asset:path })) };
  const render = (path) => picture('pc',path,picture('mobile',mobile.path));
  put(root,'cn.html',render(pc.path));
  for (const file of ['css/styles.css','css/mobile.css','css/locales.css','js/config.js']) put(root,file,'');
  const update = (end) => applyAssets(build,page,manifest,{ assets:[asset(source,end,'new-' + end,'original-' + end)] },source);
  return { root,pc,mobile,manifest,page,render,update };
}

for (const [sharedImage,sharedOriginal] of [[true,true],[true,false],[false,true]]) {
  test('C4 跨端同节点编号，交付图共享=' + sharedImage + '，原图共享=' + sharedOriginal, (t) => {
    const { root,pc,mobile,manifest,page,render,update } = fixture(t,{ sharedImage,sharedOriginal });
    update('pc');
    const [next,other] = manifest.assets;
    assert.deepEqual(other,mobile);
    assert.deepEqual(page.nodes.map((row) => row.asset),[next.path,mobile.path]);
    assert.equal(readFileSync(join(root,'cn.html'),'utf8'),render(next.path));
    for (const [file,shared] of [[pc,sharedImage],[pc.original,sharedOriginal]]) {
      assert.equal(existsSync(join(root,file.path)),shared);
      assert.equal(manifest.retained.some((row) => row.source === 'history/' + file.path),!shared);
    }
    // A later change to the last consumer must archive both original files once.
    update('mobile');
    for (const file of [mobile,mobile.original]) {
      assert.equal(existsSync(join(root,file.path)),false);
      const rows = manifest.retained.filter((row) => row.source === 'history/' + file.path);
      assert.equal(rows.length,1);
      assert.equal(rows[0].referenced,false);
      assert.equal(readFileSync(join(root,rows[0].path)).length,file.bytes);
    }
  });
}

for (const file of ['cn.html','css/styles.css','js/config.js']) {
  test('C4 共享图在 ' + file + ' 有无法归属的引用时拒绝点改', (t) => {
    const { root,pc,update } = fixture(t);
    const extra = file === 'cn.html' ? '<img src="' + pc.path + '">' : file.endsWith('.css')
      ? '.shared{background:url(../' + pc.path + ')}' : 'window.extra="' + pc.path + '"';
    writeFileSync(join(root,file),extra,{ flag:'a' });
    const html = readFileSync(join(root,'cn.html'),'utf8');
    assert.throws(() => update('pc'),/共享图.*完整生成链/);
    assert.equal(readFileSync(join(root,'cn.html'),'utf8'),html);
    assert.ok(existsSync(join(root,pc.path)) && existsSync(join(root,pc.original.path)));
  });
}

test('C4 共享图出现重复页面标识时阻断，即使图片数未改变', (t) => {
  const { root,pc,update } = fixture(t);
  writeFileSync(join(root,'cn.html'),picture('pc',pc.path,picture('pc',pc.path)));
  assert.throws(() => update('pc'),/共享图引用无法唯一定位/);
  assert.ok(existsSync(join(root,pc.path)) && existsSync(join(root,pc.original.path)));
});
