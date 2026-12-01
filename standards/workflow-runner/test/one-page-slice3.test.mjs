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

import { createHash } from 'node:crypto';
function xdsiteManifestSha(runDir) {
  const bytes = readFileSync(join(runDir + '.xdsite', 'xdsite-deploy.r1', 'xdsite-manifest.json'));
  return createHash('sha256').update(bytes).digest('hex');
}
function triageOf(routes, manifestSha256) {
  return {
    schema: 'onepage-xdsite-triage/v1', manifestSha256,
    comments: routes.map((route, i) => ({ commentId: 'c' + i, route, version: 1, lang: 'cn', text: 't', end: null, screen: null, decision: {}, conflicts: [] })),
  };
}

test('xdsite triage all E routes -> E rebuild', async () => {
  const { runDir } = buildRunDir({ stopAt: 'xdsite', multilang: true });
  const sha = xdsiteManifestSha(runDir);
  const out = await makeEngine(recorder().execCli).rework({ workflow: 'one-page', runDir,
    feedback: { triage: triageOf(['E', 'E'], sha) } });
  assert.equal(out.action, 'RUN_NEXT');
  assert.equal(out.rework_target, 'E');
});

test('xdsite triage with C4-then-E -> C4', async () => {
  const { runDir } = buildRunDir({ stopAt: 'xdsite', multilang: true });
  const sha = xdsiteManifestSha(runDir);
  const out = await makeEngine(recorder().execCli).rework({ workflow: 'one-page', runDir,
    feedback: { triage: triageOf(['E', 'C4-then-E'], sha) } });
  assert.equal(out.action, 'RUN_NEXT');
  assert.equal(out.rework_target, 'C4');
});

test('xdsite triage manual/conflict/empty -> WAIT_HUMAN rework-conflict', async () => {
  const { runDir } = buildRunDir({ stopAt: 'xdsite', multilang: true });
  const sha = xdsiteManifestSha(runDir);
  for (const fb of [
    { triage: triageOf(['manual'], sha) },
    { triage: { schema: 'onepage-xdsite-triage/v1', manifestSha256: sha, comments: [{ commentId: 'c1', route: 'E', decision: { conflict: true }, conflicts: [] }] } },
    { triage: { schema: 'onepage-xdsite-triage/v1', manifestSha256: sha, comments: [] } },
  ]) {
    const out = await makeEngine(recorder().execCli).rework({ workflow: 'one-page', runDir, feedback: fb });
    assert.equal(out.action, 'WAIT_HUMAN');
    assert.equal(out.read_doc, 'rework-conflict');
  }
});

test('stale xdsite triage manifestSha256 is fail-closed', async () => {
  const { runDir } = buildRunDir({ stopAt: 'xdsite', multilang: true });
  const out = await makeEngine(recorder().execCli).rework({ workflow: 'one-page', runDir,
    feedback: { triage: triageOf(['E'], ZERO) } });
  assert.equal(out.action, 'WAIT_HUMAN');
  assert.equal(out.read_doc, 'rework-conflict');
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

// P1-2: a frozen pack needs dist dir + zip to be a real artifact.
function hArtifacts(runDir, name) {
  mkdirSync(join(runDir + '.h', 'deliverables', name, name), { recursive: true });
  writeJson(join(runDir + '.h', 'deliverables', name, name + '.zip'), { zip: true });
}

test('stale H pack (bound to old G) is ignored -> stays G-passed', async () => {
  const { runDir, g } = buildRunDir({ stopAt: 'G', multilang: false });
  hArtifacts(runDir, 'proj-v1.0');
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
  hArtifacts(runDir, 'proj-v1.0');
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

// ---- h:freeze input contract (P0-1 / P0-2) ---------------------------------

// Drive engine.confirm at G-passed with a real fingerprint + human words, and
// capture the exact h:freeze --input JSON the adapter writes.
async function confirmFreeze(runDir, execCli, options = {}) {
  const state = readOnePageState(runDir, options);
  const engine = makeEngine(execCli, options);
  return engine.confirm({
    workflow: 'one-page', runDir,
    confirmationText: '设计师明确确认冻结发布此交付',
    actualFingerprint: state.fingerprint,
    options,
  });
}

// capture the JSON passed to h-freeze --input
function readHFreezeInput(rec) {
  const call = rec.calls.find((c) => c.ctx.binName === 'h-freeze');
  if (!call) return null;
  const idx = call.argv.indexOf('--input');
  return JSON.parse(readFileSync(call.argv[idx + 1], 'utf8'));
}
function readHConfirmation(rec, runDir) {
  return JSON.parse(readFileSync(join(runDir + '.wf-runner', 'h-freeze-confirmation.json'), 'utf8'));
}

test('h:freeze first release omits previousZipSha256; upgrade binds it', async () => {
  const { runDir, g } = buildRunDir({ stopAt: 'G', multilang: false });

  // v1.0: no frozen history -> confirmation must NOT carry previousZipSha256.
  let rec = recorder({ 'h-freeze': () => ({ stdout: JSON.stringify({ status: 'pass' }), status: 0 }) });
  let out = await confirmFreeze(runDir, rec.execCli, { slug: 'proj', version: 'v1.0' });
  assert.equal(out.action, 'WAIT_HUMAN', JSON.stringify(out));
  let conf = readHConfirmation(rec, runDir);
  assert.equal(conf.previousZipSha256, undefined, 'first release must not reference previous ZIP');
  let input = readHFreezeInput(rec);
  assert.equal(input.slug, 'proj');
  assert.equal(input.version, 'v1.0');

  // Land a v1.0 frozen pack bound to an OLDER g (stale, so stage stays
  // G-passed) but still recorded in latestFrozenBySlug; then upgrade to v1.1
  // and the adapter must auto-bind previousZipSha256 = v1.0 zipSha256.
  const zipSha = 'a'.repeat(64);
  hArtifacts(runDir, 'proj-v1.0');
  const hRoot = runDir + '.h/deliverables/proj-v1.0/handoff-evidence';
  mkdirSync(hRoot, { recursive: true });
  const bound = { kind: 'g-package', version: 'f'.repeat(64), path: 'g-report.json', digest: 'f'.repeat(64) };
  const body = { schema: 'onepage-h-freeze/v1', slug: 'proj', release: 'v1.0', round: 1, project: 'p', g: bound, files: {}, zipSha256: zipSha, evidence: {} };
  writeJson(join(hRoot, 'freeze.json'), { ...body, version: sha256Hex(body) });
  writeJson(join(hRoot, 'stage-record.json'), stageRecord({ stage: 'H', kind: 'h-freeze', path: 'freeze.json', version: sha256Hex(body), inputs: [bound] }));

  rec = recorder({ 'h-freeze': () => ({ stdout: JSON.stringify({ status: 'pass' }), status: 0 }) });
  out = await confirmFreeze(runDir, rec.execCli, { slug: 'proj', version: 'v1.1' });
  assert.equal(out.action, 'WAIT_HUMAN', JSON.stringify(out));
  conf = readHConfirmation(rec, runDir);
  assert.equal(conf.previousZipSha256, zipSha, 'upgrade must bind previous ZIP sha');
});

test('h:freeze rejects v1.0 with a previous ZIP / v1.1 downgrade / tampered sha', async () => {
  const { runDir, g } = buildRunDir({ stopAt: 'G', multilang: false });
  // v1.0 must not carry a previous ZIP.
  let rec = recorder();
  let out = await confirmFreeze(runDir, rec.execCli, { slug: 'proj', version: 'v1.0', previousZipSha256: 'a'.repeat(64) });
  assert.equal(out.action, 'BLOCKED');
  assert.equal(rec.calls.length, 0);

  // v1.1 with NO frozen history is rejected (must be v1.0 first).
  out = await confirmFreeze(runDir, recorder().execCli, { slug: 'proj', version: 'v1.1' });
  assert.equal(out.action, 'BLOCKED');

  // Freeze a v1.0, then v1.0-again (not an upgrade) and a tampered sha -> blocked.
  const zipSha = 'a'.repeat(64);
  hArtifacts(runDir, 'proj-v1.0');
  const hRoot = runDir + '.h/deliverables/proj-v1.0/handoff-evidence';
  mkdirSync(hRoot, { recursive: true });
  const bound = { kind: 'g-package', version: 'f'.repeat(64), path: 'g-report.json', digest: 'f'.repeat(64) };
  const body = { schema: 'onepage-h-freeze/v1', slug: 'proj', release: 'v1.0', round: 1, project: 'p', g: bound, files: {}, zipSha256: zipSha, evidence: {} };
  writeJson(join(hRoot, 'freeze.json'), { ...body, version: sha256Hex(body) });
  writeJson(join(hRoot, 'stage-record.json'), stageRecord({ stage: 'H', kind: 'h-freeze', path: 'freeze.json', version: sha256Hex(body), inputs: [bound] }));

  rec = recorder();
  out = await confirmFreeze(runDir, rec.execCli, { slug: 'proj', version: 'v1.0' });
  assert.equal(out.action, 'BLOCKED', 'downgrade/re-freeze v1.0 must be rejected');
  out = await confirmFreeze(runDir, rec.execCli, { slug: 'proj', version: 'v1.1', previousZipSha256: 'b'.repeat(64) });
  assert.equal(out.action, 'BLOCKED', 'tampered previousZipSha256 must be rejected');
});

test('h:freeze input carries sizeConfirmationSha256 for an over-size G round', async () => {
  const { runDir, g } = buildRunDir({ stopAt: 'G', multilang: false });
  // Archive a size-confirmation.json inside the G round and re-mark the report
  // as over-size, so the reader surfaces sizeConfirmationSha256.
  const gDir = join(runDir + '.g', 'g-package.r1');
  writeJson(join(gDir, 'size-confirmation.json'), { schema: 'onepage-g-size-confirmation/v1', fingerprint: 'x', actor: 'u', basis: 'ok', details: {} });
  const rec = recorder({ 'h-freeze': () => ({ stdout: JSON.stringify({ status: 'pass' }), status: 0 }) });
  const out = await confirmFreeze(runDir, rec.execCli, { slug: 'proj', version: 'v1.0' });
  assert.equal(out.action, 'WAIT_HUMAN', JSON.stringify(out));
  const input = readHFreezeInput(rec);
  const expectSha = (await import('node:crypto')).createHash('sha256').update(readFileSync(join(gDir, 'size-confirmation.json'))).digest('hex');
  assert.equal(input.sizeConfirmationSha256, expectSha);
});

test('h:freeze input carries skipXdsite + skipConfirmationSha256 for skip-xdsite G', async () => {
  const { runDir, g } = buildRunDir({ stopAt: 'G', multilang: false });
  const gDir = join(runDir + '.g', 'g-package.r1');
  // Re-write g-report.json with gate.kind = approved-skip to simulate a
  // skip-xdsite round, and archive the skip confirmation file.
  const report = JSON.parse(readFileSync(join(gDir, 'g-report.json'), 'utf8'));
  report.gate = { kind: 'approved-skip', confirmation: { sha256: ZERO } };
  writeJson(join(gDir, 'g-report.json'), report);
  writeJson(join(gDir, 'skip-confirmation.json'), { schema: 'onepage-g-skip-confirmation/v1', fingerprint: 'x', actor: 'u', basis: 'ok', details: {} });
  // drop the xdsite approval so the gate is genuinely skip-xdsite
  const rec = recorder({ 'h-freeze': () => ({ stdout: JSON.stringify({ status: 'pass' }), status: 0 }) });
  const out = await confirmFreeze(runDir, rec.execCli, { slug: 'proj', version: 'v1.0', skipXdsite: true });
  assert.equal(out.action, 'WAIT_HUMAN', JSON.stringify(out));
  const input = readHFreezeInput(rec);
  assert.equal(input.skipXdsite, true);
  const expectSha = (await import('node:crypto')).createHash('sha256').update(readFileSync(join(gDir, 'skip-confirmation.json'))).digest('hex');
  assert.equal(input.skipConfirmationSha256, expectSha);
});
