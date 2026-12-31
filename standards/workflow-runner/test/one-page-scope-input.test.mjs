import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../bin/workflow-run.mjs', import.meta.url));
const url = 'https://figma.com/design/Example/page?node-id=1-2';

// Each call starts a fresh runner and the real a-scope CLI. Only HTTP is stubbed.
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'wf-input-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const runDir = join(root, 'task');
  mkdirSync(runDir);
  const preload = join(root, 'offline.cjs');
  const probes = join(root, 'probes');
  writeFileSync(probes, '');
  writeFileSync(preload, [
    "globalThis.fetch = async (address) => {",
    "  require('node:fs').appendFileSync(process.env.PROBES, new URL(address).pathname + '\\n');",
    "  return Response.json({ version: '1', nodes: { '1:2': { document: { type: 'CANVAS' } } } });",
    "};",
  ].join('\n'));
  function run(command, options) {
    const result = spawnSync(process.execPath, [cli, command, '--workflow', 'one-page', '--run-dir', runDir,
      '--options-json', JSON.stringify(options)], {
      encoding: 'utf8', timeout: 20000,
      env: { ...process.env, FIGMA_ACCESS_TOKEN: 'offline-test', PROBES: probes,
        NODE_OPTIONS: '--require="' + preload.replaceAll('\\', '/') + '"' },
    });
    assert.ifError(result.error);
    const out = JSON.parse(result.stdout);
    assert.equal(result.status, out.action === 'BLOCKED' ? 1 : 0);
    return out;
  }
  return { run, runDir, probes: () => readFileSync(probes, 'utf8').trim().split('\n').filter(Boolean) };
}

test('A: link-only start asks just for missing fields and accepts a later single-language reply', (t) => {
  const { run, runDir, probes } = fixture(t);
  const first = run('start', { url: url + '&t=share-param' });
  assert.equal(first.card_spec, 'scope-confirm');
  assert.match(first.summary, /语言/);
  assert.match(first.summary, /端别/);
  assert.doesNotMatch(first.summary, /请.*链接/);
  assert.deepEqual(probes(), []);
  assert.deepEqual(readdirSync(runDir), []);
  const draft = join(runDir + '.wf-runner', 'a-scope-input.json');
  assert.doesNotMatch(readFileSync(draft, 'utf8'), /share-param/);

  const pending = run('next', { languages: ['jp'], platform: 'mobile' });
  assert.equal(pending.action, 'SHOW_CARD');
  assert.equal(pending.card_spec, 'scope-confirm');
  assert.match(pending.summary, /baseLanguage: jp/);
  assert.match(pending.summary, /platform: mobile/);
  assert.deepEqual(probes(), ['/v1/files/Example/nodes']);
  assert.equal(existsSync(join(pending.run_dir, 'scope.v1.json')), false);
  assert.equal(existsSync(draft), false);
});

test('A: a single language in a complete start defaults to itself', (t) => {
  const { run, probes } = fixture(t);
  const pending = run('start', { url, languages: 'cn', platform: 'pc' });
  assert.deepEqual(probes(), ['/v1/files/Example/nodes']);
  assert.match(pending.summary, /baseLanguage: cn/);
});

test('A: multiple languages prompt only for the base and retain the non-first choice', (t) => {
  const { run, probes } = fixture(t);
  const first = run('start', { url, languages: 'cn,en', platform: 'pc' });
  assert.equal(first.card_spec, 'scope-confirm');
  assert.match(first.summary, /基础语言/);
  assert.doesNotMatch(first.summary, /链接|语言集合|交付语言|端别/);
  assert.deepEqual(probes(), []);
  const pending = run('next', { baseLanguage: 'en' });
  assert.match(pending.summary, /languages: cn,en/);
  assert.match(pending.summary, /baseLanguage: en/);
  assert.deepEqual(probes(), ['/v1/files/Example/nodes']);
  assert.match(run('status', {}).summary, /baseLanguage: en/);
});

test('A: the pending card shows the validated base language, not the first language', (t) => {
  const { run } = fixture(t);
  const out = run('start', { url, languages: ['cn', 'en'], platform: 'pc', baseLanguage: 'en' });
  assert.match(out.summary, /baseLanguage: en/);
});

test('A: conflicting base or unknown single language is rejected before any HTTP call', (t) => {
  const { run, probes } = fixture(t);
  const conflict = run('start', { url, languages: 'cn', platform: 'pc', baseLanguage: 'en' });
  assert.equal(conflict.action, 'BLOCKED');
  assert.match(conflict.summary, /基础语言必须是 cn/);
  const unknown = run('start', { url, languages: 'xx', platform: 'pc' });
  assert.equal(unknown.action, 'BLOCKED');
  assert.match(unknown.summary, /语言代码非法.*xx/);
  assert.deepEqual(probes(), []);
});

test('A: status does not fill the draft and a new design link does not inherit another scope', (t) => {
  const { run, probes } = fixture(t);
  run('start', { url, platform: 'mobile' });
  run('status', { url: url.replace('Example', 'Other'), languages: 'jp' });
  const missing = run('next', {});
  assert.match(missing.summary, /语言/);
  assert.doesNotMatch(missing.summary, /请.*链接|端别/);
  const other = run('start', { url: url.replace('Example', 'Other'), languages: 'cn' });
  assert.match(other.summary, /端别/);
  assert.doesNotMatch(other.summary, /请.*链接|基础语言/);
  const invalid = run('start', { url: url.split('?')[0], languages: 'cn', platform: 'pc' });
  assert.equal(invalid.action, 'BLOCKED');
  assert.match(run('next', { languages: 'cn', platform: 'pc' }).summary, /页面链接/);
  assert.deepEqual(probes(), []);
});
