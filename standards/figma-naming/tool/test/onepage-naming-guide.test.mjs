import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { LEGACY_ONLY, NEW_PARAMS, PARAM_NAMES, PREFIX_NAMES } from '../../spec/onepage.mjs';
import { renderGuide } from '../../scripts/build-onepage-naming-guide.mjs';
import { parseOnePageName } from '../src/onepage/names.mjs';

const root = new URL('../../', import.meta.url);
const spec = new URL('spec/', root);
const { html, md } = renderGuide();
const tick = String.fromCharCode(96);

test('copyable quoting examples in the HTML and Markdown round-trip through the one-page parser', () => {
  const page = readFileSync(new URL('onepage-naming-guide.html', spec), 'utf8');
  const markdown = readFileSync(new URL('onepage-naming-guide.md', spec), 'utf8');
  const htmlText = /<section id="start">[\s\S]*?<pre data-find>([^<]+)<\/pre>/.exec(page)[1];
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
  const searchPanel = { hidden: true };
  const search = { value: '', closest: () => searchPanel, addEventListener: (_, callback) => { search.input = callback; } };
  const status = { textContent: '' };
  const entries = ['title/ 每屏模块外层 Frame', 'title/', 'Frame'].map(textContent => ({ textContent, hidden: false }));
  const section = { querySelector: () => entries.find(entry => !entry.hidden), hidden: false };
  const link = { hash: '#prefixes', addEventListener: (_, callback) => { link.click = callback; } };
  const selectors = { '[data-find]': entries, 'main section, [data-group]': [section], 'a[href^="#"]': [link] };
  const document = {
    querySelector: selector => ({ '#search': search, '#results': status })[selector],
    querySelectorAll: selector => selectors[selector],
    getElementById: id => id === 'prefixes' ? section : null,
  };
  runInNewContext(script, { document }, { timeout: 1000 });
  assert.equal(searchPanel.hidden, false);
  function input(value) {
    search.value = value;
    search.input();
    return entries.filter(entry => !entry.hidden).map(entry => entry.textContent);
  }
  assert.deepEqual(input('  FRAME\t  title/  '), [entries[0].textContent]);
  assert.equal(status.textContent, '找到 1 项');
  assert.equal(input('   ').length, entries.length);
  assert.equal(status.textContent, '');
  assert.deepEqual(input('title/ 不存在'), []);
  assert.match(status.textContent, /没有匹配/);
  assert.equal(section.hidden, true);
  link.click();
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

test('16 guide rows cover all 17 parameter names in both formats', () => {
  const htmlRows = [...html.matchAll(/data-params="([a-z ]+)"/g)].map(match => match[1].split(' '));
  const mdRows = [...md.matchAll(/^\| ([^|]+) \| /gm)].map(match =>
    [...match[1].matchAll(new RegExp(tick + '@([a-z]+)' + tick, 'g'))].map(name => name[1])).filter(row => row.length);
  assert.equal(htmlRows.length, 16);
  assert.deepEqual(mdRows, htmlRows);
  assert.deepEqual(htmlRows.find(row => row.length > 1), ['x', 'y']);
  assert.equal(PARAM_NAMES.length, 17);
  assert.equal(NEW_PARAMS.length, 9);
  assert.deepEqual(htmlRows.flat().toSorted(), PARAM_NAMES.toSorted());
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
  const htmlLinks = [...html.matchAll(/<a href="([^"]+)"/g)].map(match => match[1]);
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
