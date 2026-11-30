import test from 'node:test';
import assert from 'node:assert/strict';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const bin = resolve(packageRoot, 'bin', 'workflow-run.mjs');

function runCli(args) {
  const result = spawnSync(process.execPath, [bin, ...args], { encoding: 'utf8' });
  return result;
}

function parseStdout(result) {
  const text = (result.stdout ?? '').trim();
  assert.ok(text.length > 0, 'stdout must contain JSON');
  return JSON.parse(text.split('\n').pop());
}

test('--help prints usage and exits 0', () => {
  const result = runCli(['--help']);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /workflow-run/);
});

test('missing command is BLOCKED with exit != 0', () => {
  const result = runCli(['--workflow', 'longpage', '--run-dir', '/tmp/x']);
  assert.notEqual(result.status, 0);
  const out = parseStdout(result);
  assert.equal(out.action, 'BLOCKED');
  assert.equal(out.schema, 'workflow-next/v1');
});

test('unknown command is BLOCKED', () => {
  const result = runCli(['dance', '--workflow', 'longpage', '--run-dir', '/tmp/x']);
  assert.notEqual(result.status, 0);
  assert.equal(parseStdout(result).action, 'BLOCKED');
});

test('missing --workflow is BLOCKED', () => {
  const result = runCli(['status', '--run-dir', '/tmp/x']);
  assert.notEqual(result.status, 0);
  assert.equal(parseStdout(result).action, 'BLOCKED');
});

test('missing --run-dir is BLOCKED', () => {
  const result = runCli(['status', '--workflow', 'longpage']);
  assert.notEqual(result.status, 0);
  assert.equal(parseStdout(result).action, 'BLOCKED');
});

test('unknown workflow returns BLOCKED JSON', () => {
  const result = runCli(['status', '--workflow', 'nope', '--run-dir', '/tmp/x']);
  assert.notEqual(result.status, 0);
  const out = parseStdout(result);
  assert.equal(out.action, 'BLOCKED');
  assert.equal(out.workflow, 'nope');
});

test('invalid --options-json is BLOCKED', () => {
  const result = runCli(['status', '--workflow', 'longpage', '--run-dir', '/tmp/x', '--options-json', '{bad']);
  assert.notEqual(result.status, 0);
  const out = parseStdout(result);
  assert.equal(out.action, 'BLOCKED');
});

test('stdout is always parseable workflow-next/v1 JSON', () => {
  const result = runCli(['status', '--workflow', 'longpage', '--run-dir', '/tmp/x']);
  const out = parseStdout(result);
  assert.equal(out.schema, 'workflow-next/v1');
  for (const key of ['workflow', 'run_dir', 'stage', 'action', 'summary', 'command', 'card_spec', 'preview_url', 'rework_target', 'read_doc', 'reason']) {
    assert.ok(key in out, `missing ${key}`);
  }
});

test('value flags without a value are reported as missing', () => {
  for (const flag of ['--workflow', '--run-dir', '--confirmation', '--fingerprint', '--feedback-json', '--options-json', '--adapter-module']) {
    const result = runCli(['status', '--workflow', 'demo', '--run-dir', '/tmp/x', flag]);
    assert.notEqual(result.status, 0, flag);
    const out = parseStdout(result);
    assert.equal(out.action, 'BLOCKED', flag);
    assert.match(out.summary, /requires a value|missing/, flag);
  }
});

test('value flag followed by another flag is reported as missing', () => {
  const result = runCli(['status', '--workflow', 'demo', '--run-dir', '--fingerprint', 'x']);
  assert.notEqual(result.status, 0);
  const out = parseStdout(result);
  assert.equal(out.action, 'BLOCKED');
  assert.match(out.summary, /--run-dir requires a value|missing --run-dir/);
});

test('--adapter-module loads a real adapter and runs status', async () => {
  const { writeFileSync, mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'wf-adapter-'));
  const modPath = join(dir, 'mock-adapter.mjs');
  writeFileSync(modPath, `export const adapter = {
    id: 'mockflow',
    async detectState() { return { stage: 'done', status: 'idle', fingerprint: null, rework_count: 0 }; },
    async planNext() { return { stage: 'done', action: 'SHOW_CARD', summary: 'all done', card_spec: 'final', done: true }; },
    async planRework() { return { stage: 'done', action: 'WAIT_HUMAN', summary: 'rework?', ambiguous: true }; },
    async executeStep() {},
    mapErrorToCard() { return null; },
  };\n`);
  const result = runCli(['status', '--workflow', 'mockflow', '--run-dir', '/tmp/run', '--adapter-module', modPath]);
  assert.equal(result.status, 0, result.stderr);
  const out = parseStdout(result);
  assert.equal(out.action, 'SHOW_CARD');
  assert.equal(out.workflow, 'mockflow');
  assert.equal(out.stage, 'done');
});

test('--adapter-module rejects a module without adapter export', async () => {
  const { writeFileSync, mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'wf-adapter-'));
  const modPath = join(dir, 'empty.mjs');
  writeFileSync(modPath, 'export const nothing = 1;\n');
  const result = runCli(['status', '--workflow', 'mockflow', '--run-dir', '/tmp/run', '--adapter-module', modPath]);
  assert.notEqual(result.status, 0);
  const out = parseStdout(result);
  assert.equal(out.action, 'BLOCKED');
  assert.match(out.summary, /adapter module load failed/);
});

test('--adapter-module rejects a missing file', () => {
  const result = runCli(['status', '--workflow', 'mockflow', '--run-dir', '/tmp/run', '--adapter-module', '/does/not/exist.mjs']);
  assert.notEqual(result.status, 0);
  const out = parseStdout(result);
  assert.equal(out.action, 'BLOCKED');
});