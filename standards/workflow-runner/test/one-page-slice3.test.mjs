import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAdapterRegistry } from '../src/adapter/registry.mjs';
import { createWorkflowEngine } from '../src/core/engine.mjs';
import { createOnePageAdapter } from '../src/adapters/one-page/index.mjs';
import { readOnePageState } from '../src/adapters/one-page/state-reader.mjs';
import { buildRunDir, writeJson, stageRecord, sha256Hex } from './helpers/one-page-fixture.mjs';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const onePageDir = resolve(packageRoot, '../one-page');

function makeEngine(execCli, options = {}) {
  const registry = createAdapterRegistry();
  registry.register(createOnePageAdapter({ onePageDir, execCli, options }));
  return createWorkflowEngine({ registry, packageRoot });
}
const ZERO = '0'.repeat(64);

function recorder(overrides = {}) {
  const calls = [];
  const execCli = (argv, ctx) => {
    calls.push({ argv, ctx });
    const fn = overrides[ctx.binName];
    if (fn) return fn(argv, ctx);
    return { stdout: JSON.stringify({ status: 'pass' }), status: 0 };
  };
  return { calls, execCli };
}

// ---- manual-edit hard gate --------------------------------------------------

test('rework BLOCKED when feedback asks to hand-edit deliverables', async () => {
  const { runDir } = buildRunDir({ stopAt: 'C3' });
  const rec = recorder();
  for (const fb of [
    { directEdit: true }, { manualEdit: true }, { mode: 'manual-edit' },
    { files: ['page/css/styles.css'] }, { path: 'page/en.html' }, { file: 'page/js/main.js' },
  ]) {
    const out = await makeEngine(rec.execCli).rework({ workflow: 'one-page', runDir, feedback: fb });
    assert.equal(out.action, 'BLOCKED', JSON.stringify(fb));
    assert.equal(out.read_doc, 'manual-edit-forbidden');
    assert.equal(out.command, null);
  }
  assert.equal(rec.calls.length, 0);
});

// ---- D gate rework routing --------------------------------------------------

test('D figma-delta with deltaPack routes to c-patch', async () => {
  const { runDir } = buildRunDir({ stopAt: 'C3' });
  const rec = recorder();
  const out = await makeEngine(rec.execCli).rework({ workflow: 'one-page', runDir,
    feedback: { kind: 'figma-delta', deltaPack: '/x/b4.r1', deltaVersion: ZERO } });
  assert.equal(out.action, 'RUN_NEXT');
  assert.equal(out.rework_target, 'C4');
  assert.ok(out.command.includes('c-patch'));
  assert.ok(out.command.includes('--delta-pack'));
});

test('D figma-delta without deltaPack waits for b-delta', async () => {
  const { runDir } = buildRunDir({ stopAt: 'C3' });
  const out = await makeEngine(recorder().execCli).rework({ workflow: 'one-page', runDir,
    feedback: { kind: 'figma-delta' } });
  assert.equal(out.action, 'WAIT_HUMAN');
  assert.ok(out.command.includes('b-delta'));
});

test('D design tweak with bound instruction routes to c-patch --design', async () => {
  const { runDir } = buildRunDir({ stopAt: 'C3' });
  const out = await makeEngine(recorder().execCli).rework({ workflow: 'one-page', runDir,
    feedback: { kind: 'design', design: '/x/design.json', designSha256: ZERO } });
  assert.equal(out.action, 'RUN_NEXT');
  assert.ok(out.command.includes('--design'));
});

test('D design tweak unbound emits d:accept --design command', async () => {
  const { runDir } = buildRunDir({ stopAt: 'C3' });
  const out = await makeEngine(recorder().execCli).rework({ workflow: 'one-page', runDir,
    feedback: { kind: 'design' } });
  assert.equal(out.action, 'WAIT_HUMAN');
  assert.ok(out.command.includes('d-accept'));
  assert.ok(out.command.includes('--design'));
});

test('D ambiguous/conflict feedback is WAIT_HUMAN rework-conflict', async () => {
  const { runDir } = buildRunDir({ stopAt: 'C3' });
  for (const fb of [{}, { kind: 'conflict' }, { newRequirement: true }]) {
    const out = await makeEngine(recorder().execCli).rework({ workflow: 'one-page', runDir, feedback: fb });
    assert.equal(out.action, 'WAIT_HUMAN');
    assert.equal(out.read_doc, 'rework-conflict');
  }
});

// ---- F gate rework routing --------------------------------------------------

test('F shared file routes to C4 with E re-run note', async () => {
  const { runDir } = buildRunDir({ stopAt: 'E', multilang: true });
  const out = await makeEngine(recorder().execCli).rework({ workflow: 'one-page', runDir,
    feedback: { scope: 'shared', file: 'styles.css', note: 'widen gap' } });
  assert.equal(out.action, 'RUN_NEXT');
  assert.equal(out.rework_target, 'C4');
});

test('F locale rows route to E with --previous-e', async () => {
  const { runDir } = buildRunDir({ stopAt: 'E', multilang: true });
  const out = await makeEngine(recorder().execCli).rework({ workflow: 'one-page', runDir,
    feedback: { scope: 'locale', rows: [{ lang: 'en', note: 'x' }] } });
  assert.equal(out.action, 'RUN_NEXT');
  assert.equal(out.rework_target, 'E');
  assert.ok(out.command.includes('--previous-e'));
});

test('F locale without rows is rework-conflict', async () => {
  const { runDir } = buildRunDir({ stopAt: 'E', multilang: true });
  const out = await makeEngine(recorder().execCli).rework({ workflow: 'one-page', runDir,
    feedback: { scope: 'locale' } });
  assert.equal(out.action, 'WAIT_HUMAN');
  assert.equal(out.read_doc, 'rework-conflict');
});

test('F strip-lang without decision creds is rework-conflict', async () => {
  const { runDir } = buildRunDir({ stopAt: 'E', multilang: true });
  const out = await makeEngine(recorder().execCli).rework({ workflow: 'one-page', runDir,
    feedback: { scope: 'strip-lang', lang: 'en' } });
  assert.equal(out.action, 'WAIT_HUMAN');
  assert.equal(out.read_doc, 'rework-conflict');
});

// ---- xdsite rework routing ---------------------------------------------------

function triageOf(routes) {
  return {
    schema: 'onepage-xdsite-triage/v1', manifestSha256: ZERO,
    comments: routes.map((route, i) => ({ commentId: 'c' + i, route, version: 1, lang: 'cn', text: 't', end: null, screen: null, decision: {}, conflicts: [] })),
  };
}

test('xdsite triage all E routes -> E rebuild', async () => {
  const { runDir } = buildRunDir({ stopAt: 'xdsite', multilang: true });
  const out = await makeEngine(recorder().execCli).rework({ workflow: 'one-page', runDir,
    feedback: { triage: triageOf(['E', 'E']) } });
  assert.equal(out.action, 'RUN_NEXT');
  assert.equal(out.rework_target, 'E');
});

test('xdsite triage with C4-then-E -> C4', async () => {
  const { runDir } = buildRunDir({ stopAt: 'xdsite', multilang: true });
  const out = await makeEngine(recorder().execCli).rework({ workflow: 'one-page', runDir,
    feedback: { triage: triageOf(['E', 'C4-then-E']) } });
  assert.equal(out.action, 'RUN_NEXT');
  assert.equal(out.rework_target, 'C4');
});

test('xdsite triage manual/conflict/empty -> WAIT_HUMAN rework-conflict', async () => {
  const { runDir } = buildRunDir({ stopAt: 'xdsite', multilang: true });
  for (const fb of [
    { triage: triageOf(['manual']) },
    { triage: { schema: 'onepage-xdsite-triage/v1', comments: [{ commentId: 'c1', route: 'E', decision: { conflict: true }, conflicts: [] }] } },
    { triage: { schema: 'onepage-xdsite-triage/v1', comments: [] } },
  ]) {
    const out = await makeEngine(recorder().execCli).rework({ workflow: 'one-page', runDir, feedback: fb });
    assert.equal(out.action, 'WAIT_HUMAN');
    assert.equal(out.read_doc, 'rework-conflict');
  }
});

// ---- G-stopped rework --------------------------------------------------------

test('G-stopped with C4 returnTo routes to c-patch', async () => {
  const { runDir } = buildRunDir({ stopAt: 'xdsite-approved', multilang: false });
  mkdirSync(runDir + '.wf-runner', { recursive: true });
  writeJson(runDir + '.wf-runner/g-outcome.json', { status: 'stopped', problems: [{ reason: 'dirty', returnTo: 'C4' }] });
  const out = await makeEngine(recorder().execCli).rework({ workflow: 'one-page', runDir, feedback: {} });
  assert.equal(out.action, 'RUN_NEXT');
  assert.equal(out.rework_target, 'C4');
});

test('G-stopped with mixed routes is WAIT_HUMAN rework-conflict', async () => {
  const { runDir } = buildRunDir({ stopAt: 'xdsite-approved', multilang: false });
  mkdirSync(runDir + '.wf-runner', { recursive: true });
  writeJson(runDir + '.wf-runner/g-outcome.json', { status: 'stopped', problems: [{ reason: 'x', returnTo: 'C4' }, { reason: 'y', returnTo: 'E' }] });
  const out = await makeEngine(recorder().execCli).rework({ workflow: 'one-page', runDir, feedback: {} });
  assert.equal(out.action, 'WAIT_HUMAN');
  assert.equal(out.read_doc, 'rework-conflict');
});

// ---- rework loop fuse --------------------------------------------------------

test('rework_count counts c4 rounds + extra e rounds; fuse BLOCKED at maxReworkLoops', async () => {
  const { runDir } = buildRunDir({ stopAt: 'C4', multilang: false });
  // c4.r1 already exists (1 rework). Add c4.r2 + c4.r3 => rework_count >= 3.
  for (const n of [2, 3]) {
    mkdirSync(join(runDir, `c4.r${n}`, 'check'), { recursive: true });
    const rec = stageRecord({ stage: 'C', kind: 'c-single-page', path: 'check-report.json' });
    writeJson(join(runDir, `c4.r${n}`, 'check', 'check-report.json'), { version: rec.output.version });
    writeJson(join(runDir, `c4.r${n}`, 'check', 'stage-record.json'), rec);
    writeJson(join(runDir, `c4.r${n}`, 'build', 'c2-build-meta.json'), { schema: 'onepage-c-page/v1', baseLanguage: 'cn', scopeVersion: '0'.repeat(64), version: sha256Hex('p' + n), files: {} });
  }
  const state = readOnePageState(runDir);
  assert.equal(state.rework_count, 3);
  const out = await makeEngine(recorder().execCli).rework({ workflow: 'one-page', runDir, feedback: { kind: 'design' } });
  assert.equal(out.action, 'BLOCKED');
  assert.equal(out.read_doc, 'rework-loop-limit');
});

// ---- H freeze gate -----------------------------------------------------------

test('G-passed -> WAIT_HUMAN H gate with bound fingerprint', async () => {
  const { runDir } = buildRunDir({ stopAt: 'G', multilang: false });
  const out = await makeEngine(recorder().execCli).next({ workflow: 'one-page', runDir });
  assert.equal(out.action, 'WAIT_HUMAN');
  assert.equal(out.stage, 'H');
  const state = readOnePageState(runDir);
  assert.equal(state.status, 'awaiting_human');
  assert.match(state.fingerprint, /^[0-9a-f]{64}$/);
});

test('confirm at G-passed without real words is BLOCKED, h-freeze never called', async () => {
  const { runDir } = buildRunDir({ stopAt: 'G', multilang: false });
  const rec = recorder();
  const out = await makeEngine(rec.execCli).confirm({ workflow: 'one-page', runDir, confirmationText: '', actualFingerprint: ZERO });
  assert.equal(out.action, 'BLOCKED');
  assert.equal(rec.calls.length, 0);
});

test('stale H pack (bound to old G) is ignored -> stays G-passed', async () => {
  const { runDir, g } = buildRunDir({ stopAt: 'G', multilang: false });
  const hRoot = runDir + '.h/deliverables/proj-v1.0/handoff-evidence';
  mkdirSync(hRoot, { recursive: true });
  // freeze.json bound to a DIFFERENT g than current -> stale.
  const body = { schema: 'onepage-h-freeze/v1', slug: 'proj', release: 'v1.0', round: 1, project: 'p', g: { kind: 'g-package', version: 'f'.repeat(64), path: 'g-report.json', digest: 'f'.repeat(64) }, files: {}, zipSha256: ZERO, evidence: {} };
  writeJson(join(hRoot, 'freeze.json'), { ...body, version: sha256Hex(body) });
  const rec = stageRecord({ stage: 'H', kind: 'h-freeze', path: 'freeze.json', version: sha256Hex(body), inputs: [{ kind: 'g-package', version: 'f'.repeat(64), path: 'g-report.json', digest: 'f'.repeat(64) }] });
  writeJson(join(hRoot, 'stage-record.json'), rec);
  const state = readOnePageState(runDir);
  assert.equal(state.stage, 'G-passed', 'stale H must not advance to H-passed');
});

test('valid H pack bound to current G -> H-passed terminal', async () => {
  const { runDir, g } = buildRunDir({ stopAt: 'G', multilang: false });
  const hRoot = runDir + '.h/deliverables/proj-v1.0/handoff-evidence';
  mkdirSync(hRoot, { recursive: true });
  const bound = { kind: g.output.kind, version: g.output.version, path: g.output.path, digest: g.output.digest };
  const body = { schema: 'onepage-h-freeze/v1', slug: 'proj', release: 'v1.0', round: 1, project: 'p', g: bound, files: {}, zipSha256: ZERO, evidence: {} };
  writeJson(join(hRoot, 'freeze.json'), { ...body, version: sha256Hex(body) });
  const rec = stageRecord({ stage: 'H', kind: 'h-freeze', path: 'freeze.json', version: sha256Hex(body), inputs: [bound] });
  writeJson(join(hRoot, 'stage-record.json'), rec);
  const state = readOnePageState(runDir);
  assert.equal(state.stage, 'H-passed');
  assert.equal(state.status, 'completed');
  const out = await makeEngine(recorder().execCli).next({ workflow: 'one-page', runDir });
  assert.equal(out.action, 'WAIT_HUMAN');
  assert.ok(out.summary.includes('proj'));
});

test('corrupt freeze.json fails closed', async () => {
  const { runDir } = buildRunDir({ stopAt: 'G', multilang: false });
  const hRoot = runDir + '.h/deliverables/proj-v1.0/handoff-evidence';
  mkdirSync(hRoot, { recursive: true });
  writeFileSync(join(hRoot, 'freeze.json'), '{bad');
  writeJson(join(hRoot, 'stage-record.json'), stageRecord({ stage: 'H', kind: 'h-freeze', path: 'freeze.json' }));
  const { StateReadError } = await import('../src/adapters/one-page/state-reader.mjs');
  assert.throws(() => readOnePageState(runDir), StateReadError);
});
