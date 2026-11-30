import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, symlinkSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readOnePageState, StateReadError } from '../src/adapters/one-page/state-reader.mjs';
import { buildRunDir, makeRunDir, writeJson, stageRecord, canonicalJson } from './helpers/one-page-fixture.mjs';

test('empty runDir -> stage empty, scope null', () => {
  const { runDir } = buildRunDir({ stopAt: 'empty' });
  const state = readOnePageState(runDir);
  assert.equal(state.stage, 'empty');
  assert.equal(state.scope, null);
  assert.equal(state.status, 'running');
  assert.equal(state.fingerprint, null);
});

test('scope.v1 without stage-A -> A-scope-pending', () => {
  const { runDir } = buildRunDir({ stopAt: 'A-scope' });
  const state = readOnePageState(runDir);
  assert.equal(state.stage, 'A-scope-pending');
  assert.equal(state.status, 'awaiting_human');
  assert.ok(state.scope.scopeVersion);
  assert.equal(state.isMultilang, false);
});

test('single-language full chain markers resolve in order', () => {
  const { runDir } = buildRunDir({ stopAt: 'C3', multilang: false });
  const state = readOnePageState(runDir);
  assert.equal(state.stage, 'C4-passed');
  assert.equal(state.isMultilang, false);
  assert.equal(state.status, 'awaiting_human');
  assert.ok(state.entries.c3);
  assert.ok(state.entries.c2);
});

test('multilang D-passed -> E next', () => {
  const { runDir } = buildRunDir({ stopAt: 'D', multilang: true });
  const state = readOnePageState(runDir);
  assert.equal(state.stage, 'D-passed');
  assert.equal(state.isMultilang, true);
});

test('B2 needs-input surfaces questions', () => {
  const { runDir } = buildRunDir({ stopAt: 'B2-need' });
  const state = readOnePageState(runDir);
  assert.equal(state.stage, 'B2-needs-input');
  assert.equal(state.status, 'awaiting_human');
  assert.equal(state.b2NeedsInput, true);
  assert.equal(state.b2Questions.length, 1);
});

test('xdsite build round exposes source fingerprint', () => {
  const { runDir, xdsiteSourceFp } = buildRunDir({ stopAt: 'xdsite', multilang: true });
  const state = readOnePageState(runDir);
  assert.equal(state.stage, 'xdsite-built');
  assert.equal(state.entries.xdsite.build.sourceFingerprint, xdsiteSourceFp);
});

test('G-passed reaches terminal', () => {
  const { runDir } = buildRunDir({ stopAt: 'G', multilang: false });
  const state = readOnePageState(runDir);
  assert.equal(state.stage, 'G-passed');
  assert.equal(state.status, 'complete');
});

test('missing runDir throws MISSING_INPUT', () => {
  assert.throws(() => readOnePageState('/does/not/exist-xyz'), (err) => err.code === 'MISSING_INPUT');
});

test('runDir that is a file throws MISSING_INPUT', () => {
  const { runDir } = buildRunDir({ stopAt: 'empty' });
  const file = join(runDir, 'afile');
  writeFileSync(file, 'x');
  assert.throws(() => readOnePageState(file), (err) => err.code === 'MISSING_INPUT');
});

test('corrupt scope JSON fails closed', () => {
  const { runDir } = buildRunDir({ stopAt: 'empty' });
  writeFileSync(join(runDir, 'scope.v1.json'), '{bad json');
  assert.throws(() => readOnePageState(runDir), StateReadError);
});

test('tampered stage-record version fingerprint fails closed', () => {
  const { runDir, a } = buildRunDir({ stopAt: 'A' });
  // rewrite stage-A record with a wrong version fingerprint
  const path = join(runDir, `stage-A-${a.version}.json`);
  const rec = JSON.parse(readFileSync(path, 'utf8'));
  rec.version = '0'.repeat(64);
  writeFileSync(path, JSON.stringify(rec));
  assert.throws(() => readOnePageState(runDir), StateReadError);
});

test('symlinked stage-record fails closed', { skip: process.platform === 'win32' }, () => {
  const { runDir } = buildRunDir({ stopAt: 'A' });
  const target = join(runDir, '..', 'outside.json');
  writeJson(target, stageRecord({ stage: 'A', kind: 'scope' }));
  symlinkSync(target, join(runDir, `stage-A-${'f'.repeat(64)}.json`));
  assert.throws(() => readOnePageState(runDir), StateReadError);
});

test('symlinked round dir fails closed', { skip: process.platform === 'win32' }, () => {
  const { runDir } = buildRunDir({ stopAt: 'B1' });
  const outside = join(runDir, '..', 'b1-outside');
  mkdirSync(outside, { recursive: true });
  symlinkSync(outside, join(runDir, 'b1.r2'), 'junction');
  assert.throws(() => readOnePageState(runDir), StateReadError);
});

test('record output.path escaping runDir fails closed', () => {
  const { runDir, b1 } = buildRunDir({ stopAt: 'B1' });
  // point the b1 stage record's output.path outside the runDir
  const path = join(runDir, `stage-B-${b1.version}.json`);
  const rec = JSON.parse(readFileSync(path, 'utf8'));
  rec.output.path = '../../outside.json';
  // recompute version so shape check passes and the escape check is exercised
  rec.version = canonicalJson(rec);
  writeFileSync(path, JSON.stringify(rec));
  assert.throws(() => readOnePageState(runDir), StateReadError);
});

