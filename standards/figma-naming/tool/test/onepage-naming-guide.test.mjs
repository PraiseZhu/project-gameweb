import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { DATA_KINDS, LEGACY_ONLY, NEW_PARAMS, PARAM_NAMES, PARTS, PREFIX_NAMES } from '../../spec/onepage.mjs';
import { renderGuide } from '../../scripts/build-onepage-naming-guide.mjs';
import { parseOnePageName } from '../src/onepage/names.mjs';

const root = new URL('../../', import.meta.url);
const spec = new URL('spec/', root);
const { html, md } = renderGuide();
const tick = String.fromCharCode(96);

test('copyable quoting examples in the HTML and Markdown round-trip through the one-page parser', () => {
  const page = readFileSync(new URL('onepage-naming-guide.html', spec), 'utf8');
  const markdown = readFileSync(new URL('onepage-naming-guide.md', spec), 'utf8');
  const htmlText = /id="start"[\s\S]*?<pre>([^<]+)<\/pre>/.exec(page)[1];
  const entities = { quot: '"', '#39': "'", amp: '&', lt: '<', gt: '>' };
  const htmlLines = htmlText.replace(/&(quot|#39|amp|lt|gt);/g, (_, name) => entities[name]).split('\n');
  const fence = tick.repeat(3);
  const mdLines = markdown.split(fence + 'text\n')[1].split('\n' + fence)[0].split('\n');
  const expected = [
    { type: 'TEXT', key: 'field', value: '["说明@版本"]' },
    { type: 'FRAME', key: 'link', value: 'details@event' },
  ];
  assert.deepEqual(htmlLines, mdLines);
  for (const examples of [htmlLines, mdLines]) {
    assert.equal(examples.length, expected.length);
    for (const [index, { type, key, value }] of expected.entries()) {
      const parsed = parseOnePageName(examples[index], { type });
      assert.deepEqual(parsed.problems, [], examples[index]);
      assert.deepEqual(Object.entries(parsed.params), [[key, value]]);
    }
  }
});

test('the emitted search script matches non-contiguous words and clears a hidden anchor target', () => {
  const page = readFileSync(new URL('onepage-naming-guide.html', spec), 'utf8');
  const script = /<script>([\s\S]+)<\/script>/.exec(page)[1];
  let toolbarHeight = 96;
  let onResize;
  const offsets = new Map();
  const searchPanel = { hidden: true, getBoundingClientRect: () => ({ height: toolbarHeight }) };
  const search = { value: '', closest: () => searchPanel, addEventListener: (_, callback) => { search.input = callback; } };
  const status = { textContent: '' };
  const entries = ['title/ 每屏模块外层 Frame', 'title/', 'Frame'].map(textContent => ({ textContent, hidden: false }));
  const section = { id: 'prefixes', querySelector: () => entries.find(entry => !entry.hidden), hidden: false };
  const panel = { id: 'param-data', open: false, hidden: false, querySelector: () => entries.find(entry => !entry.hidden) };
  const link = { hash: '#prefixes', addEventListener: (_, callback) => { link.click = callback; } };
  const selectors = { '[data-find]': entries, 'main section, [data-group]': [section, panel], 'details[data-advanced]': [panel], 'a[href^="#"]': [link] };
  const document = {
    documentElement: { style: { setProperty: (name, value) => offsets.set(name, value) } },
    querySelector: selector => ({ '#search': search, '#results': status })[selector],
    querySelectorAll: selector => selectors[selector],
    getElementById: id => id === 'prefixes' ? section : null,
  };
  class ResizeObserver {
    constructor(callback) { onResize = callback; }
    observe(panel) { assert.equal(panel, searchPanel); }
  }
  runInNewContext(script, { document, ResizeObserver }, { timeout: 1000 });
  assert.equal(searchPanel.hidden, false);
  assert.equal(offsets.get('--toolbar-height'), '96px');
  toolbarHeight = 124;
  onResize();
  assert.equal(offsets.get('--toolbar-height'), '124px');
  function input(value) {
    search.value = value;
    search.input();
    return entries.filter(entry => !entry.hidden).map(entry => entry.textContent);
  }
  assert.deepEqual(input('  FRAME\t  title/  '), [entries[0].textContent]);
  assert.equal(status.textContent, '找到 1 项');
  assert.equal(panel.open, true);
  assert.equal(input('   ').length, entries.length);
  assert.equal(status.textContent, '');
  assert.equal(panel.open, false);
  assert.deepEqual(input('title/ 不存在'), []);
  assert.match(status.textContent, /没有匹配/);
  assert.equal(section.hidden, true);
  toolbarHeight = 102;
  link.click();
  assert.equal(offsets.get('--toolbar-height'), '102px');
  assert.equal(search.value, '');
  assert.equal(section.hidden, false);
  assert.ok(entries.every(entry => !entry.hidden));
});

test('one-page guide covers 19 active prefixes and keeps legacy mix out', () => {
  const cards = [...html.matchAll(/data-prefix="([a-z]+)"/g)].map(match => match[1]);
  const mdPrefixes = [...md.matchAll(new RegExp('^- ' + tick + '([a-z]+)/' + tick + ' — ', 'gm'))].map(match => match[1]);
  assert.equal(cards.length, 19);
  assert.deepEqual(cards.toSorted(), PREFIX_NAMES.toSorted());
  assert.deepEqual(mdPrefixes.toSorted(), cards.toSorted());
  assert.ok(cards.includes('title'));
  for (const legacy of LEGACY_ONLY) {
    assert.ok(!cards.includes(legacy));
    assert.ok(html.includes(legacy + '/'));
    assert.ok(md.includes(legacy + '/'));
  }
});

test('19 guide rows cover all 20 parameter names in both formats', () => {
  const htmlRows = [...html.matchAll(/data-params="([a-z ]+)"/g)].map(match => match[1].split(' '));
  const mdRows = [...md.matchAll(/^\| ([^|]+) \| /gm)].map(match =>
    [...match[1].matchAll(new RegExp(tick + '@([a-z]+)' + tick, 'g'))].map(name => name[1])).filter(row => row.length);
  assert.equal(htmlRows.length, 19);
  assert.deepEqual(mdRows, htmlRows);
  assert.deepEqual(htmlRows.find(row => row.length > 1), ['x', 'y']);
  assert.equal(PARAM_NAMES.length, 20);
  assert.equal(NEW_PARAMS.length, 12);
  assert.deepEqual(htmlRows.flat().toSorted(), PARAM_NAMES.toSorted());
});

test('guide renders sticky toolbar, lookup grid, 3 parameter tables, handoff table, and distinct scene SVGs', () => {
  assert.match(html, /\.toolbar\{position:sticky/);
  assert.equal([...html.matchAll(/class="find"/g)].length, 19);
  assert.equal([...html.matchAll(/<table class="params">/g)].length, 3);
  assert.equal([...html.matchAll(/<table class="handoff-table">/g)].length, 1);
  assert.equal([...html.matchAll(/<details class="advanced"[^>]*data-advanced>/g)].length, 3);
  const coreTable = /<div class="param-group" id="param-core"[\s\S]*?<\/table><\/div>/.exec(html)[0];
  assert.match(coreTable, /data-params="part"/);
  assert.match(coreTable, /data-params="for"/);
  assert.doesNotMatch(coreTable, /data-params="field"/);
  assert.doesNotMatch(coreTable, /data-params="action"/);
  const svgs = [...html.matchAll(/<svg [^>]+>[\s\S]*?<\/svg>/g)].map(match => match[0]);
  assert.equal(svgs.length, 7);
  assert.equal(new Set(svgs).size, 7);
});

test('guide semantics align with one-page compiler boundaries for links, motion, pager, and @for', () => {
  for (const content of [html, md]) {
    assert.match(content, /url:\s*null/);
    assert.doesNotMatch(content, /未填 URL 时不阻断/);
    assert.match(content, /普通分区.*section-title/);
    assert.match(content, /first-screen/);
    assert.doesNotMatch(content, /@motion=title-in/);
    assert.match(content, /dyn\/页码@part=pager/);
    assert.match(content, /嵌套在目标 switch\//);
  }
  const sampleNames = [
    ['FRAME', 'sec/2-奖励'],
    ['FRAME', 'title/奖励标题'],
    ['FRAME', 'img/晶体装饰@part=foreground'],
    ['FRAME', 'btn/下一屏@sec=next'],
    ['FRAME', 'list/奖励@data=list:rewards'],
    ['FRAME', 'list/奖励@data=slots:rewards'],
    ['FRAME', 'grp/概览@data=object:summary'],
    ['FRAME', 'item/奖励卡@template'],
    ['TEXT', '奖励名称@field=name'],
    ['FRAME', 'dyn/页码@part=pager@for=switch/奖励轮播'],
    ['TEXT', '当前页@part=page-current'],
    ['TEXT', '总页数@part=page-total'],
    ['FRAME', 'grp/暂无奖励@part=empty@for=switch/奖励轮播'],
    ['FRAME', 'list/奖励@motion=rewards-entry'],
    ['FRAME', 'grp/报名@state=status'],
    ['FRAME', 'btn/返回@back=modal/主弹窗'],
    ['FRAME', 'grp/说明正文@align=v-center'],
  ];
  for (const [type, name] of sampleNames) {
    const parsed = parseOnePageName(name, { type });
    assert.deepEqual(parsed.problems, [], name);
  }
});

test('enum parameters (@part, @sec, @data, @x/@y) render Chinese-English glossaries with exact English tokens in both formats', () => {
  const partRow = /data-params="part"[\s\S]*?<\/tr>/.exec(html)[0];
  for (const part of PARTS) {
    assert.match(partRow, new RegExp(`<code>${part}</code><b>[^<]+</b>：<span>[^<]+</span>`));
    assert.match(md, new RegExp(`${tick}${part}${tick} \\*\\*[^*]+\\*\\*：[^<\\n]+`));
  }
  const dataRow = /data-params="data"[\s\S]*?<\/tr>/.exec(html)[0];
  for (const kind of DATA_KINDS) {
    assert.match(dataRow, new RegExp(`<code>${kind}:</code><b>[^<]+</b>：<span>[^<]+</span>`));
    assert.match(md, new RegExp(`${tick}${kind}:${tick} \\*\\*[^*]+\\*\\*：[^<\\n]+`));
  }
  const secRow = /data-params="sec"[\s\S]*?<\/tr>/.exec(html)[0];
  for (const [token, zh] of [['N', '指定第 N 屏'], ['next', '下一屏']]) {
    assert.match(secRow, new RegExp(`<code>${token}</code><b>${zh}</b>：<span>[^<]+</span>`));
    assert.match(md, new RegExp(`${tick}${token}${tick} \\*\\*${zh}\\*\\*：[^<\\n]+`));
  }
  const scrollRow = /data-params="x y"[\s\S]*?<\/tr>/.exec(html)[0];
  for (const [token, zh] of [['@x', '横向滚动'], ['@y', '纵向滚动']]) {
    assert.match(scrollRow, new RegExp(`<code>${token}</code><b>${zh}</b>：<span>[^<]+</span>`));
    assert.match(md, new RegExp(`${tick}${token}${tick} \\*\\*${zh}\\*\\*：[^<\\n]+`));
  }
});

test('checked-in guides match the renderer and rebuilding from a clean copy is idempotent', () => {
  const scratch = new URL('../../_tmp/', root);
  mkdirSync(scratch, { recursive: true });
  const temp = mkdtempSync(fileURLToPath(new URL('onepage-guide-test-', scratch)));
  try {
    mkdirSync(join(temp, 'scripts'));
    mkdirSync(join(temp, 'spec'));
    const script = join(temp, 'scripts', 'build-onepage-naming-guide.mjs');
    copyFileSync(new URL('scripts/build-onepage-naming-guide.mjs', root), script);
    for (const name of ['onepage.mjs', 'onepage-naming.md', 'spec.mjs']) {
      copyFileSync(new URL(name, spec), join(temp, 'spec', name));
    }
    for (let attempt = 0; attempt < 2; attempt += 1) {
      execFileSync(process.execPath, [script], { cwd: temp });
      for (const [ext, rendered] of Object.entries({ html, md })) {
        const name = 'onepage-naming-guide.' + ext;
        assert.equal(readFileSync(new URL(name, spec), 'utf8'), rendered);
        assert.equal(readFileSync(join(temp, 'spec', name), 'utf8'), rendered);
      }
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test('HTML keeps resources inline and both guides only use valid local links and anchors', () => {
  assert.match(html, /<style>[\s\S]*<\/style>/);
  assert.match(html, /<script>[\s\S]*<\/script>/);
  assert.match(html, /<svg [^>]+>/);
  assert.doesNotMatch(html, /\s(?:src|srcset|poster|xlink:href)\s*=|<(?:link|iframe|object|embed)\b|\burl\s*\(|@import|https?:\/\//i);
  const htmlIds = [...html.matchAll(/\sid="([a-z][\w-]*)"/g)].map(match => match[1]);
  const mdIds = [...md.matchAll(/<a id="([a-z][\w-]*)"><\/a>/g)].map(match => match[1]);
  const htmlLinks = [...html.matchAll(/<a\b[^>]*\shref="([^"]+)"/g)].map(match => match[1]);
  const mdLinks = [...md.matchAll(/\[[^\]]+\]\(([^()]+)\)/g)].map(match => match[1]);
  for (const [ids, links] of [[htmlIds, htmlLinks], [mdIds, mdLinks]]) {
    assert.equal(new Set(ids).size, ids.length);
    assert.ok(links.length >= 7);
    for (const link of links) {
      if (link.startsWith('#')) assert.ok(ids.includes(link.slice(1)), link);
      else {
        assert.equal(link, 'onepage-naming.md');
        assert.ok(existsSync(new URL(link, spec)), link);
      }
    }
  }
  assert.deepEqual(htmlLinks.filter(link => mdIds.includes(link.slice(1))), mdLinks.filter(link => link.startsWith('#')));
});
