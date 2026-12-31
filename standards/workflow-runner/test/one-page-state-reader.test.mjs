import test from 'node:test';
import assert from 'node:assert/strict';
import { unlinkSync, existsSync, mkdirSync, symlinkSync, writeFileSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
import { join } from 'node:path';
import { readOnePageState, StateReadError } from '../src/adapters/one-page/state-reader.mjs';
import { buildRunDir, makeRunDir, writeJson, stageRecord, canonicalJson, dFingerprint, fFingerprint, pageFileMap, sha256Hex } from './helpers/one-page-fixture.mjs';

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

test('G-passed reaches the H-freeze human gate (awaiting_human)', () => {
  const { runDir } = buildRunDir({ stopAt: 'G', multilang: false });
  const state = readOnePageState(runDir);
  assert.equal(state.stage, 'G-passed');
  assert.equal(state.status, 'awaiting_human');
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


// P1-1: a D approval whose bound upstream fingerprint no longer matches the
// current C3/C4+scope binding must NOT advance the chain (stale approval).
test('stale D approval is dropped -> stage falls back to the D gate', () => {
  const { runDir, scope } = buildRunDir({ stopAt: 'D', multilang: false });
  // Replace the D manifest's fingerprint with a wrong one (upstream drifted).
  const path = join(runDir + '.confirm-d', 'design-approved.json');
  const manifest = JSON.parse(readFileSync(path, 'utf8'));
  manifest.fingerprint = '0'.repeat(64);
  writeFileSync(path, JSON.stringify(manifest));
  const state = readOnePageState(runDir);
  assert.equal(state.staleApprovals.d, true);
  assert.notEqual(state.stage, 'D-passed');
  assert.equal(state.stage, 'C4-passed');
});

test('fresh D approval with matching fingerprint stays passed', () => {
  const { runDir, dFingerprint: fp } = buildRunDir({ stopAt: 'D', multilang: false });
  const state = readOnePageState(runDir);
  assert.equal(state.staleApprovals.d, false);
  assert.equal(state.stage, 'D-passed');
  assert.equal(state.entries.d.fingerprint, fp);
});

test('xdsite approval bound to an old source fingerprint is dropped', () => {
  const { runDir } = buildRunDir({ stopAt: 'xdsite-approved', multilang: false });
  const path = join(runDir + '.confirm-xdsite', 'xdsite-stakeholder-approved.json');
  const manifest = JSON.parse(readFileSync(path, 'utf8'));
  manifest.fingerprint = '0'.repeat(64);
  writeFileSync(path, JSON.stringify(manifest));
  const state = readOnePageState(runDir);
  assert.equal(state.staleApprovals.xdsite, true);
  assert.equal(state.stage, 'xdsite-built');
});

// P0-5: g-package writes nothing for needs-input/stopped; the adapter records
// the outcome and the reader must surface a stable human gate.
test('g outcome marker exposes G-needs-input gate with fingerprint/details', () => {
  const { runDir } = buildRunDir({ stopAt: 'xdsite-approved', multilang: false });
  mkdirSync(join(runDir + '.wf-runner'), { recursive: true });
  const fp = 'a'.repeat(64);
  writeJson(join(runDir + '.wf-runner', 'g-outcome.json'), {
    status: 'needs-input', fingerprint: fp,
    warnings: [{ code: 'DIRECTORY_SIZE' }], top10: [], totalBytes: 42, severity: 'yellow',
  });
  const state = readOnePageState(runDir);
  assert.equal(state.stage, 'G-needs-input');
  assert.equal(state.status, 'awaiting_human');
  assert.equal(state.gOutcome.fingerprint, fp);
});

test('g outcome marker exposes G-stopped gate (defect, not size)', () => {
  const { runDir } = buildRunDir({ stopAt: 'xdsite-approved', multilang: false });
  mkdirSync(join(runDir + '.wf-runner'), { recursive: true });
  writeJson(join(runDir + '.wf-runner', 'g-outcome.json'), {
    status: 'stopped', problems: [{ reason: 'audit failed', returnTo: 'C4' }],
  });
  const state = readOnePageState(runDir);
  assert.equal(state.stage, 'G-stopped');
  assert.equal(state.status, 'awaiting_human');
});

// P0-1: the D-gate fingerprint IS the real d-proof acceptance binding, not a
// stage-record output.version.
test('D gate fingerprint equals the d-proof binding sha256 (not output.version)', () => {
  const { runDir, c2, c3, scope, patchedPageVersion, patchedFiles } = buildRunDir({ stopAt: 'C4', multilang: false });
  const state = readOnePageState(runDir);
  assert.equal(state.stage, 'C4-passed');
  const { c4 } = buildRunDir ? {} : {};
  // recompute the real binding with the C4 check record + patched page data
  const real = dFingerprint({ c2, check: state.entries.c4.record, scope, stage: 'C4', pageVersion: patchedPageVersion, files: patchedFiles });
  assert.equal(state.fingerprint, real);
  // and it must NOT collapse back to a stage-record output.version
  assert.notEqual(state.fingerprint, state.entries.c4.record.output.version);
  assert.notEqual(state.fingerprint, state.entries.c3?.record?.output?.version);
});

test('D gate fingerprint is null (fail-closed) when the binding cannot be computed', () => {
  const { runDir } = buildRunDir({ stopAt: 'C4', multilang: false });
  // corrupt the c4 build meta so files/pageVersion can no longer be read
  writeFileSync(join(runDir, 'c4.r1', 'build', 'c2-build-meta.json'), '{bad');
  assert.throws(() => readOnePageState(runDir), StateReadError);
});

// P0-1: F gate fingerprint equals the real f-proof binding.
test('F confirms base language first without mutating the scope or invalidating approval', () => {
  for (const stopAt of ['E', 'F']) {
    const { runDir, scope, e, d } = buildRunDir({ stopAt, multilang: true, baseLanguage: 'en' });
    const state = readOnePageState(runDir);
    assert.deepEqual(state.languages, ['cn', 'en']);
    assert.deepEqual(state.fLanguages, ['en', 'cn']);
    assert.equal(state.stage, stopAt + '-passed');
    assert.equal(state.staleApprovals.f, false);
    if (stopAt === 'E') {
      const files = Object.fromEntries(Object.entries(pageFileMap()).filter(([p]) => p.startsWith('page/')));
      assert.equal(state.fingerprint, fFingerprint({ e, scope, d, files }));
    }
  }
});

test('F never accepts an incomplete or rejected language removal', () => {
  const { runDir } = buildRunDir({ stopAt: 'F', multilang: true });
  const stripRecord = join(runDir, 'missing.json');
  const stripVersion = '1'.repeat(64);
  for (const options of [{ stripRecord }, { stripVersion }, { stripRecord, stripVersion }]) {
    assert.throws(() => readOnePageState(runDir, options), StateReadError);
  }
  assert.equal(readOnePageState(runDir).stage, 'F-passed');
});

test('F gate fingerprint equals the f-proof binding sha256 (not e output.version)', () => {
  const { runDir, scope, d, e } = buildRunDir({ stopAt: 'E', multilang: true });
  const state = readOnePageState(runDir);
  assert.equal(state.stage, 'E-passed');
  const files = Object.fromEntries(Object.entries(pageFileMap()).filter(([p]) => p.startsWith('page/')));
  const real = fFingerprint({ e, scope, d, files });
  assert.equal(state.fingerprint, real);
  assert.notEqual(state.fingerprint, state.entries.e.record.output.version);
});

// P0: the F binding MUST include d.scopeVersion (e-check inputs[0] shape) and
// read browser.rule from the real E evidence, byte-identical to f-proof.mjs.
test('F fingerprint requires d.scopeVersion and evidence browser.rule', () => {
  const { runDir, scope, d, e } = buildRunDir({ stopAt: 'E', multilang: true });
  const state = readOnePageState(runDir);
  const files = Object.fromEntries(Object.entries(pageFileMap()).filter(([p]) => p.startsWith('page/')));
  // independent recomputation of the exact f-proof.mjs binding object
  const binding = {
    scopeVersion: scope.scopeVersion,
    languages: scope.languages,
    d: { kind: 'd-design-approved', version: d.output.version, digest: d.output.digest, scopeVersion: scope.scopeVersion },
    e: { kind: 'e-multilang', version: e.manifestVersion, digest: e.output.digest, scopeVersion: scope.scopeVersion },
    files,
    browserRule: 'onepage-e-browser/v1',
  };
  const expected = sha256Hex(binding);
  assert.equal(state.fingerprint, expected);
  // dropping d.scopeVersion must change the fingerprint (guards the fix)
  const noScope = { ...binding, d: { kind: 'd-design-approved', version: d.output.version, digest: d.output.digest } };
  assert.notEqual(state.fingerprint, sha256Hex(noScope));
});

// P1-1: stale F approval is dropped (parity with the D/xdsite stale cases).
test('stale F approval bound to an old fingerprint is dropped', () => {
  const { runDir } = buildRunDir({ stopAt: 'F', multilang: true });
  const path = join(runDir + '.confirm-f', 'f-design-approved.json');
  const manifest = JSON.parse(readFileSync(path, 'utf8'));
  manifest.fingerprint = '0'.repeat(64);
  writeFileSync(path, JSON.stringify(manifest));
  const state = readOnePageState(runDir);
  assert.equal(state.staleApprovals.f, true);
  assert.notEqual(state.stage, 'F-passed');
});

// P0-2: C4 patched page version/files flow into the fingerprint AND the page
// pack the adapter hands to downstream CLIs.
test('C4 patched page version/files drive the D gate fingerprint', () => {
  const { runDir, c2, c4, scope, patchedPageVersion, patchedFiles } = buildRunDir({ stopAt: 'C4' });
  const state = readOnePageState(runDir);
  // the real binding uses the C4 check record (checkVersion/digest/stageVersion)
  const real = dFingerprint({ c2, check: c4, scope, stage: 'C4', pageVersion: patchedPageVersion, files: patchedFiles });
  assert.equal(state.fingerprint, real);
  // sanity: the patched fingerprint differs from the stale-C2 fingerprint
  const stale = dFingerprint({ c2, check: c4, scope, stage: 'C4' });
  assert.notEqual(state.fingerprint, stale);
});

test('damaged G outcome must not restart an earlier stage', () => {
  const { runDir } = buildRunDir({ stopAt: 'C2' });
  mkdirSync(runDir + '.wf-runner', { recursive: true });
  for (const bad of ['{', '{}', '{"status":"pass"}']) {
    writeFileSync(join(runDir + '.wf-runner', 'g-outcome.json'), bad);
    assert.throws(() => readOnePageState(runDir), /g-outcome/);
  }
});

test('missing latest C2 record blocks; temporary directories are ignored', () => {
  const { runDir } = buildRunDir({ stopAt: 'C2' });
  mkdirSync(join(runDir, '.c2-writing-example'));
  assert.ok(readOnePageState(runDir).entries.c2);
  mkdirSync(join(runDir, 'c2.r2'));
  assert.throws(() => readOnePageState(runDir), /stage-record/);
});

for (const [stage, dir] of [['C2', 'c2.r1'], ['C4', 'c4.r1/build']]) {
  test(stage + ' missing declared page must block', () => {
    const { runDir } = buildRunDir({ stopAt: stage });
    unlinkSync(join(runDir, dir, 'page/cn.html'));
    assert.throws(() => readOnePageState(runDir), /cn\.html/);
  });
}

test('confirmed scope ignores obsolete scratch markers and C4 supersedes old C2 files', () => {
  const { runDir } = buildRunDir({ stopAt: 'C4' });
  const before = readOnePageState(runDir);
  mkdirSync(runDir + '.wf-runner', { recursive: true });
  for (const name of ['a-scope-pending.json', 'run-pointer.json']) {
    writeFileSync(join(runDir + '.wf-runner', name), '{');
  }
  unlinkSync(join(runDir, 'c2.r1', 'page/cn.html'));
  assert.equal(readOnePageState(runDir).stage, before.stage);
});

test('复验展示旧版被移除且未经声明的文件', () => {
  for (const [stopAt, name] of [['D','design-approved.json'],['F','f-design-approved.json']]) {
    const {runDir}=buildRunDir({stopAt,multilang:true});
    const path=join(runDir+'.confirm-'+stopAt.toLowerCase(),name);
    const old=JSON.parse(readFileSync(path,'utf8'));
    old.fingerprint='0'.repeat(64);
    old.binding={files:{'page/removed.svg':'old'}};
    writeFileSync(path,JSON.stringify(old));
    const state=readOnePageState(runDir);
    assert.ok(state.changedFiles.includes('page/removed.svg'));
  }
});
