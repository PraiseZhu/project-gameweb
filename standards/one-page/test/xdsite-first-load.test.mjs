import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { shellFiles } from '../qa-shell/shell-files.mjs';
import { pruneDeadAssets } from '../src/xdsite/build-preview-site.mjs';

// xdsite-first-load：首访性能修复的单元测试。
// 覆盖：壳 HTML 预写产品 src + config 预载、死资产裁剪、缓存头模板、运行时预取存在性、mobile.css media。

test('壳 HTML：entry 已知时预写产品 iframe src 并预载 config.json', () => {
  const files = shellFiles({ remote: true, entry: 'cn.html' });
  const html = files.get('index.html').toString();
  assert.match(html, /src="\/product\/real\/cn\.html"/);
  assert.match(html, /<link rel="preload" href="config\.json" as="fetch"/);
});

test('壳 HTML：entry 未知时保持原行为（不写 src、不预载）', () => {
  const files = shellFiles({ remote: true });
  const html = files.get('index.html').toString();
  assert.doesNotMatch(html, /src="\/product\/real\//);
  assert.doesNotMatch(html, /rel="preload" href="config\.json"/);
});

test('壳 HTML：非法 entry 拒绝注入（防 XSS/路径穿越）', () => {
  for (const bad of ['../x.html', 'a b.html', 'x.html"', 'CN.HTML']) {
    const files = shellFiles({ remote: true, entry: bad });
    const html = files.get('index.html').toString();
    assert.doesNotMatch(html, /src="\/product\/real\//, '非法 entry 不得注入 src：' + bad);
  }
});

test('pruneDeadAssets：retained 原件与未引用资产删除，被引用与许可文件保留，空目录清扫', () => {
  const dir = mkdtempSync(join(tmpdir(), 'prune-'));
  const product = join(dir, 'product');
  mkdirSync(join(product, 'assets/retained/original/figma'), { recursive: true });
  mkdirSync(join(product, 'css'), { recursive: true });
  writeFileSync(join(product, 'cn.html'), '<img data-src="assets/pc-used.webp">');
  writeFileSync(join(product, 'css/styles.css'), '@font-face{src:url(/assets/font-used.woff2)}');
  writeFileSync(join(product, 'assets/manifest.json'), '{"x":1}');
  writeFileSync(join(product, 'assets/pc-used.webp'), 'used');
  writeFileSync(join(product, 'assets/pc-dead.webp'), 'dead');
  writeFileSync(join(product, 'assets/font-used.woff2'), 'font');
  writeFileSync(join(product, 'assets/font-used.license.txt'), 'license');
  writeFileSync(join(product, 'assets/retained/original/figma/pc-src.webp'), 'retained');
  const dropped = pruneDeadAssets(product);
  assert.equal(existsSync(join(product, 'assets/pc-used.webp')), true, '被引用资产必须保留');
  assert.equal(existsSync(join(product, 'assets/font-used.woff2')), true, 'css 引用的字体必须保留');
  assert.equal(existsSync(join(product, 'assets/font-used.license.txt')), true, '许可文件必须保留');
  assert.equal(existsSync(join(product, 'assets/pc-dead.webp')), false, '未引用资产必须删除');
  assert.equal(existsSync(join(product, 'assets/retained')), false, 'retained 整树必须删除（含空目录清扫）');
  assert.equal(existsSync(join(product, 'assets/manifest.json')), true, 'manifest 不裁');
  assert.deepEqual(dropped.map((d) => d.reason).sort(), ['retained-source', 'unreferenced']);
  rmSync(dir, { recursive: true, force: true });
});

test('pruneDeadAssets：manifest 不进入扫描语料（登记全部资产，扫它等于白名单）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'prune-m-'));
  const product = join(dir, 'product');
  mkdirSync(join(product, 'assets'), { recursive: true });
  writeFileSync(join(product, 'cn.html'), '<html></html>');
  writeFileSync(join(product, 'assets/manifest.json'), '{"files":{"assets/pc-only-in-manifest.webp":{}}}');
  writeFileSync(join(product, 'assets/pc-only-in-manifest.webp'), 'x');
  const dropped = pruneDeadAssets(product);
  assert.equal(existsSync(join(product, 'assets/pc-only-in-manifest.webp')), false, '只在 manifest 里出现的资产仍算死资产');
  assert.equal(dropped.length, 1);
  rmSync(dir, { recursive: true, force: true });
});

test('worker 模板：哈希资产 immutable、config 直通 no-cache 且不重写 etag、壳 mjs immutable', () => {
  const tpl = readFileSync(new URL('../xdsite/worker-template.js', import.meta.url), 'utf8');
  assert.match(tpl, /max-age=31536000, immutable/);
  assert.match(tpl, /hashedAssetName/);
  // 重写路径（sample/debug）的 config 必须 no-store——响应体被改写，上游 ETag 失效
  assert.match(tpl, /no-store/);
  // 直通路径不得对 html/css/js/config 继承上游缓存头（防 XD Sites 默认长缓存击穿 no-cache 语义）
  assert.match(tpl, /no-cache/);
});

test('页面运行时：空闲预取只碰 data-src，不动 data-remote-src', () => {
  const runtime = readFileSync(new URL('../src/c-page-runtime.mjs', import.meta.url), 'utf8');
  assert.match(runtime, /prefetchOverlayImages/);
  const body = runtime.slice(runtime.indexOf('function prefetchOverlayImages'));
  assert.doesNotMatch(body.slice(0, 1500), /remote-src/);
});

test('页面渲染：双端/PC 页 mobile.css 带 media，纯 mobile 页不带', () => {
  const render = readFileSync(new URL('../src/c-page-render.mjs', import.meta.url), 'utf8');
  assert.match(render, /media="\(max-width: 1024px\)"/);
  // 条件必须区分纯 mobile 页（桌面视口查看手机页时规则仍须生效）
  assert.match(render, /ends\.length/);
});

test('pruneDeadAssets：任一语言页面引用的资产都保留（slogan lang 变体不被误裁）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'prune-lang-'));
  const product = join(dir, 'product');
  mkdirSync(join(product, 'assets'), { recursive: true });
  // 多语言产物：cn/tw/en/kr 各自 html 同目录并存。tw 版 slogan 图只被 tw.html 引用，
  // 也必须按「包内全部语言页面的引用」判定为活资产——不能因为 cn.html 不用就删。
  writeFileSync(join(product, 'cn.html'), '<img data-src="assets/pc-slogan-cn.webp">');
  writeFileSync(join(product, 'tw.html'), '<img data-src="assets/pc-slogan-tw.webp">');
  writeFileSync(join(product, 'en.html'), '<img data-src="assets/pc-slogan-en.webp">');
  writeFileSync(join(product, 'kr.html'), '<img data-src="assets/pc-slogan-kr.webp">');
  writeFileSync(join(product, 'assets/manifest.json'), '{}');
  for (const lang of ['cn', 'tw', 'en', 'kr']) writeFileSync(join(product, `assets/pc-slogan-${lang}.webp`), lang);
  writeFileSync(join(product, 'assets/pc-unused-slogan-jp.webp'), 'jp');
  const dropped = pruneDeadAssets(product);
  for (const lang of ['cn', 'tw', 'en', 'kr']) {
    assert.equal(existsSync(join(product, `assets/pc-slogan-${lang}.webp`)), true, lang + ' 变体被对应语言页引用，必须保留');
  }
  assert.equal(existsSync(join(product, 'assets/pc-unused-slogan-jp.webp')), false, '没有任何语言页引用的才裁');
  assert.equal(dropped.length, 1);
  assert.equal(dropped[0].path, 'assets/pc-unused-slogan-jp.webp');
  rmSync(dir, { recursive: true, force: true });
});
