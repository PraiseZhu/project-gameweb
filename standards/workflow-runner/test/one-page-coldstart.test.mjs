import { writeC2Page } from './helpers/one-page-fixture.mjs';
﻿import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAdapterRegistry } from '../src/adapter/registry.mjs';
import { createWorkflowEngine } from '../src/core/engine.mjs';
import { createOnePageAdapter } from '../src/adapters/one-page/index.mjs';
import { isWinLibuvTeardownCrash } from '../src/adapters/one-page/cli-runner.mjs';
import { readOnePageState } from '../src/adapters/one-page/state-reader.mjs';
import { createHash } from 'node:crypto';
import { buildRunDir, writeJson, sha256Hex, stageARecord, stageRecord, canonicalJson } from './helpers/one-page-fixture.mjs';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const onePageDir = resolve(packageRoot, '../one-page');

const SCOPE_OPTS = {
  url: 'https://figma.com/design/abc123def456?node-id=1-2',
  languages: 'cn',
  baseLanguage: 'cn',
  platform: 'pc',
};

function makeEngine(calls, execImpl) {
  const execCli = execImpl ?? ((argv, ctx) => {
    calls.push({ argv, ctx });
    return { stdout: JSON.stringify({ status: 'pass' }), status: 0 };
  });
  const registry = createAdapterRegistry();
  registry.register(createOnePageAdapter({ onePageDir, execCli }));
  return createWorkflowEngine({ registry, packageRoot });
}

// A realistic a:scope step-1 (validate) stdout: allocates runs/<runId> under
// the given --run-root and writes only run.json into it.
function aScopeValidate(calls, { writeRunJson = true } = {}) {
  return (argv, ctx) => {
    calls.push({ argv, ctx });
    const runRoot = argv[argv.indexOf('--run-root') + 1];
    const runsDir = join(runRoot, 'runs');
    mkdirSync(runsDir, { recursive: true });
    const allocated = join(runsDir, '2026-12-02-fk123456-1-2-abcd1234');
    mkdirSync(allocated, { recursive: true });
    if (writeRunJson) {
      writeJson(join(allocated, 'run.json'), {
        fileKey: 'fk123456', nodeId: '1:2', branchKey: null,
        createdAt: '2026-12-02T00:00:00Z', runId: '2026-12-02-fk123456-1-2-abcd1234',
      });
    }
    const fingerprint = sha256Hex('scope-summary-1');
    return {
      stdout: JSON.stringify({
        ok: true, step: 'validate', result: 'pass',
        summary: {
          link: SCOPE_OPTS.url, fileKey: 'fk123456', nodeId: '1:2',
          fileVersion: 'v42', languages: ['cn'], baseLanguage: 'cn', platform: 'pc',
        },
        fingerprint,
        fingerprintPrefix: fingerprint.slice(0, 12),
        runDir: allocated,
        runId: '2026-12-02-fk123456-1-2-abcd1234',
      }),
      status: 0,
    };
  };
}

// a:scope step 2 (confirm): writes scope.v1.json + stage-A into --run-dir.
function aScopeConfirm(calls) {
  return (argv, ctx) => {
    calls.push({ argv, ctx });
    const runDir = argv[argv.indexOf('--run-dir') + 1];
    const shownFp = argv[argv.indexOf('--shown-fp') + 1];
    const scopeBody = {
      link: SCOPE_OPTS.url, fileKey: 'fk123456', nodeId: '1:2',
      fileVersion: 'v42', languages: ['cn'], baseLanguage: 'cn', platform: 'pc',
    };
    // keep the pending fingerprint coherent: pending.fingerprint is a sha256,
    // the second step recomputes scopeVersion from the same summary in prod;
    // for tests the shown fp IS the scope version we were shown.
    const scopeVersion = shownFp.length === 64 ? shownFp : sha256Hex(scopeBody);
    const record = { ...scopeBody, scopeVersion, recordDigest: sha256Hex('rec') };
    writeJson(join(runDir, 'scope.v1.json'), record);
    // stage-A record must satisfy the reader canonical version fingerprint
    // (sha256 over canonicalJson of the record body minus the version key),
    // which is exactly what the fixture stageRecord() helper produces.
    const aRec = stageARecord(scopeVersion);
    aRec.output.path = join(runDir, 'scope.v1.json');
    const { version: _drop, ...aBody } = aRec;
    const aVer = createHash('sha256').update(canonicalJson(aBody), 'utf8').digest('hex');
    writeJson(join(runDir, 'stage-A-' + aVer + '.json'), { ...aBody, version: aVer });
    return {
      stdout: JSON.stringify({ ok: true, step: 'confirm', result: 'pass', runDir, runId: 'test-run' }),
      status: 0,
    };
  };
}

function pendingPath(dir) { return join(dir + '.wf-runner', 'a-scope-pending.json'); }
function pointerPath(dir) { return join(dir + '.wf-runner', 'run-pointer.json'); }

// ---------------------------------------------------------------------------
// 1. Stage A cold start via wf start
// ---------------------------------------------------------------------------

test('empty + scope options: wf start runs a:scope validate then SHOW_CARD with fingerprint + run_dir', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'wf-cold-'));
  const calls = [];
  const engine = makeEngine(calls, aScopeValidate(calls));

  const out = await engine.start({ workflow: 'one-page', runDir: scratch, options: SCOPE_OPTS });
  assert.equal(out.action, 'SHOW_CARD', JSON.stringify(out));
  assert.equal(out.card_spec, 'scope-confirm');
  // exactly one CLI call: a-scope validate with no confirm flags
  assert.equal(calls.length, 1);
  const argv = calls[0].argv;
  assert.equal(calls[0].ctx.binName, 'a-scope');
  assert.ok(!argv.includes('--confirm-quote'));
  assert.ok(!argv.includes('--shown-fp'));
  // run-root = the scratch dir itself (it is not inside runs/)
  assert.equal(argv[argv.indexOf('--run-root') + 1], scratch);
  // scratch had no run.json -> no --run-dir passed
  assert.ok(!argv.includes('--run-dir'));

  // pending marker lives ONLY at the allocated dir; scratch holds a single-hop
  // run-pointer instead of a second drifting copy
  const allocated = join(scratch, 'runs', '2026-12-02-fk123456-1-2-abcd1234');
  assert.ok(existsSync(pendingPath(allocated)));
  assert.ok(!existsSync(pendingPath(scratch)));
  const pointer = JSON.parse(readFileSync(pointerPath(scratch), 'utf8'));
  assert.equal(pointer.schema, 'wf-runner-run-pointer/v1');
  assert.equal(pointer.targetRunDir, allocated);

  // card shows fingerprint + allocated run_dir
  const pending = JSON.parse(readFileSync(pendingPath(allocated), 'utf8'));
  assert.match(out.summary, new RegExp('fingerprint: ' + pending.fingerprint));
  assert.match(out.summary, /fingerprintPrefix: [0-9a-f]{12}/);
  assert.equal(out.run_dir, pending.runDir);
  assert.match(out.summary, /link: https:\/\/figma\.com/);
  assert.match(out.summary, /platform: pc/);
});

test('cold start via wf next also drives a:scope validate once', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'wf-cold-'));
  const calls = [];
  const engine = makeEngine(calls, aScopeValidate(calls));
  const out = await engine.next({ workflow: 'one-page', runDir: scratch, options: SCOPE_OPTS });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].ctx.binName, 'a-scope');
  // next()'s auto-chain loop re-detects and lands on the pending gate
  assert.equal(out.action, 'SHOW_CARD');
  assert.equal(out.card_spec, 'scope-confirm');
});

test('empty + scope options with runDir already inside runs/ infers grandparent runRoot', async () => {
  const root = mkdtempSync(join(tmpdir(), 'wf-root-'));
  const runDir = join(root, 'runs', '2026-12-02-aaaaaaaa-1-2-deadbeef');
  mkdirSync(runDir, { recursive: true });
  const calls = [];
  const engine = makeEngine(calls, aScopeValidate(calls));
  await engine.start({ workflow: 'one-page', runDir, options: SCOPE_OPTS });
  const argv = calls[0].argv;
  assert.equal(argv[argv.indexOf('--run-root') + 1], root);
  // runDir had no run.json -> still no --run-dir
  assert.ok(!argv.includes('--run-dir'));
});

test('cold start passes --run-dir when scratch already owns run.json, and forwards envFile', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'wf-cold-'));
  writeJson(join(scratch, 'run.json'), {
    fileKey: 'fk123456', nodeId: '1:2', branchKey: null,
    createdAt: '2026-12-02T00:00:00Z', runId: 'scratch-run',
  });
  const calls = [];
  const execCli = (argv, ctx) => {
    calls.push({ argv, ctx });
    const runDir = argv[argv.indexOf('--run-dir') + 1];
    const fingerprint = sha256Hex('scope-summary-2');
    return {
      stdout: JSON.stringify({
        ok: true, step: 'validate', result: 'pass',
        summary: { link: SCOPE_OPTS.url, fileKey: 'fk123456', nodeId: '1:2', fileVersion: 'v1', languages: ['cn'], baseLanguage: 'cn', platform: 'pc' },
        fingerprint, fingerprintPrefix: fingerprint.slice(0, 12),
        runDir, runId: 'scratch-run',
      }),
      status: 0,
    };
  };
  const engine = makeEngine(calls, execCli);
  const out = await engine.start({
    workflow: 'one-page', runDir: scratch,
    options: { ...SCOPE_OPTS, envFile: '/env/file' },
  });
  assert.equal(out.action, 'SHOW_CARD');
  const argv = calls[0].argv;
  assert.equal(argv[argv.indexOf('--run-dir') + 1], scratch);
  assert.equal(argv[argv.indexOf('--env-file') + 1], '/env/file');
});

test('empty + missing scope inputs still SHOW_CARD without any CLI call', async () => {
  const { runDir } = buildRunDir({ stopAt: 'empty' });
  const calls = [];
  const engine = makeEngine(calls);
  for (const options of [{}, { url: SCOPE_OPTS.url }, { ...SCOPE_OPTS, platform: '' }]) {
    const out = await engine.start({ workflow: 'one-page', runDir, options });
    assert.equal(out.action, 'SHOW_CARD');
    assert.equal(out.card_spec, 'scope-confirm');
  }
  assert.equal(calls.length, 0);
});

// ---------------------------------------------------------------------------
// 2. approval-guard + real confirm drives a:scope step 2 and relocates run_dir
// ---------------------------------------------------------------------------

test('forged confirm is BLOCKED and never calls a-scope step 2', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'wf-cold-'));
  const calls = [];
  const engine = makeEngine(calls, aScopeValidate(calls));
  await engine.start({ workflow: 'one-page', runDir: scratch, options: SCOPE_OPTS });
  const before = calls.length;
  const out = await engine.confirm({
    workflow: 'one-page', runDir: scratch,
    confirmationText: 'ok', actualFingerprint: '0'.repeat(64),
  });
  assert.equal(out.action, 'BLOCKED');
  assert.equal(calls.length, before, 'no CLI call must run on forged confirmation');
});

test('real confirm calls a-scope step 2, clears pending, and follows allocated runDir', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'wf-cold-'));
  const calls = [];
  // dispatch on flag signature: step 1 has no --confirm-quote, step 2 does.
  const execCli = (argv, ctx) => {
    if (argv.includes('--confirm-quote')) return aScopeConfirm(calls)(argv, ctx);
    return aScopeValidate(calls)(argv, ctx);
  };
  // This mock only models the a-scope steps; wrap the adapter with
  // autoChain:false so confirm() still returns the single next RUN_NEXT
  // (Issue #213: confirm auto-chains only when the adapter opts in).
  const registry = createAdapterRegistry();
  const base = createOnePageAdapter({ onePageDir, execCli });
  registry.register({
    ...base,
    planNext(state, opts) {
      const plan = base.planNext(state, opts);
      return plan && plan.action === 'RUN_NEXT' ? { ...plan, autoChain: false } : plan;
    },
  });
  const engine = createWorkflowEngine({ registry, packageRoot });

  const start = await engine.start({ workflow: 'one-page', runDir: scratch, options: SCOPE_OPTS });
  const allocated = start.run_dir;
  const pending = JSON.parse(readFileSync(pendingPath(allocated), 'utf8'));

  const confirmed = await engine.confirm({
    workflow: 'one-page', runDir: scratch,
    confirmationText: '范围摘要我核对过，就是这份稿件和这套语言，请继续。',
    actualFingerprint: pending.fingerprint,
  });
  const second = calls.filter((c) => c.argv.includes('--confirm-quote'));
  assert.equal(second.length, 1);
  const argv = second[0].argv;
  // step 2 binds the ALLOCATED dir, not the caller scratch
  assert.equal(argv[argv.indexOf('--run-dir') + 1], allocated);
  assert.equal(argv[argv.indexOf('--shown-fp') + 1], pending.fingerprint);
  assert.equal(argv[argv.indexOf('--url') + 1], SCOPE_OPTS.url);
  assert.ok(argv.includes('--confirm-source'));

  // authoritative pending cleared; the scratch run-pointer intentionally
  // stays so mixed-path callers keep landing on the allocated run
  assert.ok(!existsSync(pendingPath(allocated)));
  assert.ok(existsSync(pointerPath(scratch)));

  // the follow-up plan reports the allocated dir and plans B1
  assert.equal(confirmed.run_dir, allocated);
  assert.equal(confirmed.action, 'RUN_NEXT');
  assert.equal(confirmed.stage, 'B1');
});

test('state-reader surfaces A-scope-pending gate from the marker alone', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'wf-cold-'));
  const calls = [];
  const engine = makeEngine(calls, aScopeValidate(calls));
  await engine.start({ workflow: 'one-page', runDir: scratch, options: SCOPE_OPTS });
  const allocated = join(scratch, 'runs', '2026-12-02-fk123456-1-2-abcd1234');
  for (const dir of [scratch, allocated]) {
    const state = readOnePageState(dir);
    assert.equal(state.stage, 'A-scope-pending', dir);
    assert.equal(state.status, 'awaiting_human');
    assert.ok(/^[0-9a-f]{64}$/.test(state.fingerprint));
    assert.equal(state.scope.pendingRunDir, allocated);
    assert.equal(state.scope.fingerprintPrefix.length, 12);
    // the reader always resolves the AUTHORITATIVE run dir
    assert.equal(state.runDir, allocated, dir);
  }
});

test('corrupt pending marker blocks (fail-closed)', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'wf-cold-'));
  mkdirSync(scratch + '.wf-runner', { recursive: true });
  writeFileSync(pendingPath(scratch), '{bad json');
  assert.throws(() => readOnePageState(scratch), { code: 'STAGE_RECORD_CORRUPT' });
});

test('pending marker without a 64-hex fingerprint blocks', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'wf-cold-'));
  mkdirSync(scratch + '.wf-runner', { recursive: true });
  writeJson(pendingPath(scratch), { schema: 'wf-runner-a-scope-pending/v1', fingerprint: 'short', summary: {}, runDir: scratch });
  assert.throws(() => readOnePageState(scratch), { code: 'STAGE_RECORD_CORRUPT' });
});

test('pending marker with wrong schema blocks', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'wf-cold-'));
  mkdirSync(scratch + '.wf-runner', { recursive: true });
  writeJson(pendingPath(scratch), {
    schema: 'something-else/v9',
    fingerprint: 'a'.repeat(64), summary: { link: 'x' }, runDir: scratch,
  });
  assert.throws(() => readOnePageState(scratch), { code: 'STAGE_RECORD_CORRUPT' });
});

test('pending marker pointing at a deleted runDir blocks', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'wf-cold-'));
  mkdirSync(scratch + '.wf-runner', { recursive: true });
  writeJson(pendingPath(scratch), {
    schema: 'wf-runner-a-scope-pending/v1',
    fingerprint: 'b'.repeat(64), summary: { link: 'x' },
    runDir: join(scratch, 'does-not-exist'),
  });
  assert.throws(() => readOnePageState(scratch), { code: 'STAGE_RECORD_CORRUPT' });
});

test('run-pointer pointing at a deleted runDir blocks (fail-closed)', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'wf-cold-'));
  mkdirSync(scratch + '.wf-runner', { recursive: true });
  writeJson(pointerPath(scratch), {
    schema: 'wf-runner-run-pointer/v1',
    targetRunDir: join(scratch, 'does-not-exist'),
  });
  assert.throws(() => readOnePageState(scratch), { code: 'STAGE_RECORD_CORRUPT' });
});

test('damaged pending marker blocks before any CLI call and remains intact', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'wf-cold-'));
  mkdirSync(runDir + '.wf-runner');
  writeFileSync(pendingPath(runDir), '{bad');
  const calls = [];
  const out = await makeEngine(calls).next({ workflow: 'one-page', runDir, options: SCOPE_OPTS });
  assert.equal(out.action, 'BLOCKED');
  assert.match(out.reason, /a-scope-pending/);
  assert.deepEqual(calls, []);
  assert.equal(readFileSync(pendingPath(runDir), 'utf8'), '{bad');
});

test('run-pointer never recurses: a pointer chain resolves a single hop only', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'wf-cold-'));
  const mid = mkdtempSync(join(tmpdir(), 'wf-mid-'));
  // mid points back at scratch but scratch points at mid: mutual pointers
  // must not loop; with nothing else in scratch the state stays 'empty'.
  mkdirSync(scratch + '.wf-runner', { recursive: true });
  mkdirSync(mid + '.wf-runner', { recursive: true });
  writeJson(pointerPath(scratch), { schema: 'wf-runner-run-pointer/v1', targetRunDir: mid });
  writeJson(pointerPath(mid), { schema: 'wf-runner-run-pointer/v1', targetRunDir: scratch });
  const state = readOnePageState(scratch);
  assert.equal(state.stage, 'empty');
  // single hop resolved to mid (which is also empty after its own pointer is
  // NOT followed recursively), so runDir is mid.
  assert.equal(state.runDir, mid);
});

// ---------------------------------------------------------------------------
// 3. --run-root / --env-file / --consumer-contract passthrough
// ---------------------------------------------------------------------------

test('b-handoff never receives --run-root even when one is supplied', async () => {
  const root = mkdtempSync(join(tmpdir(), 'wf-root-'));
  const { runDir } = buildRunDir({ stopAt: 'B2' });
  const calls = [];
  const execCli = (argv, ctx) => {
    calls.push({ argv, ctx });
    return { stdout: JSON.stringify({ status: 'pass' }), status: 0 };
  };
  const registry = createAdapterRegistry();
  const adapter = createOnePageAdapter({ onePageDir, execCli });
  registry.register(adapter);
  const engine = createWorkflowEngine({ registry, packageRoot });
  // planNext is what decides the args; call it directly to avoid auto-chain loops
  const state = await adapter.detectState(runDir);
  const plan = adapter.planNext(state, { runRoot: root, envFile: '/env/x' });
  assert.equal(plan.step.bin, 'b-handoff');
  // b-handoff resolves its run-root itself via dirname(dirname(run)); passing
  // --run-root would be an unknown flag, so it must never be forwarded.
  assert.ok(!plan.step.args.includes('--run-root'));
  assert.ok(!plan.step.args.includes('--env-file'));
});

test('b-extract and b-supplement get --run-root + --env-file', async () => {
  const { runDir } = buildRunDir({ stopAt: 'A' });
  const calls = [];
  const engine = makeEngine(calls);
  const root = mkdtempSync(join(tmpdir(), 'wf-root-'));
  await engine.next({ workflow: 'one-page', runDir, options: { runRoot: root, envFile: '/env/y' } });
  const b1 = calls.find((c) => c.ctx.binName === 'b-extract');
  assert.ok(b1);
  assert.equal(b1.argv[b1.argv.indexOf('--run-root') + 1], root);
  assert.equal(b1.argv[b1.argv.indexOf('--env-file') + 1], '/env/y');
});

test('options.consumerContract is forwarded to C-stage plans', async () => {
  const { runDir } = buildRunDir({ stopAt: 'B3' });
  const calls = [];
  const engine = makeEngine(calls);
  await engine.next({ workflow: 'one-page', runDir, options: { consumerContract: '/cc.json' } });
  const c1 = calls.find((c) => c.ctx.binName === 'c-assets');
  assert.ok(c1);
  assert.equal(c1.argv[c1.argv.indexOf('--consumer-contract') + 1], '/cc.json');
});


// ---------------------------------------------------------------------------
// 5. mixed-path regression (P1-1): scratch vs allocated after confirm
// ---------------------------------------------------------------------------

// Advance the fixture state by writing the next stage marker each CLI would
// have produced (mirrors the shared advance helper; MUST be synchronous --
// runner.run invokes execCli without awaiting it).
function advance(runDir, bin) {
  const mk = mkdirSync;
  const mkStage = stageRecord;
  if (bin === 'b-extract') {
    mk(join(runDir, 'b1.r1'), { recursive: true });
    const rec = mkStage({ stage: 'B', kind: 'b-extract', path: join(runDir, 'b1.r1', 'b-extract.json') });
    writeJson(join(runDir, 'b1.r1', 'b-extract.json'), { version: rec.output.version, recordDigest: '0'.repeat(64) });
    writeJson(join(runDir, 'stage-B-' + rec.version + '.json'), rec);
  } else if (bin === 'b-supplement') {
    mk(join(runDir, 'b2.r1'), { recursive: true });
    const rec = mkStage({ stage: 'B', round: 2, kind: 'b-supplement', path: join(runDir, 'b2.r1', 'b-supplement.json'), result: 'pass' });
    writeJson(join(runDir, 'b2.r1', 'b-supplement.json'), { version: rec.output.version, recordDigest: '0'.repeat(64) });
    writeJson(join(runDir, 'stage-B-' + rec.version + '.json'), rec);
  } else if (bin === 'b-handoff') {
    mk(join(runDir, 'b3.r1'), { recursive: true });
    const rec = mkStage({ stage: 'B', kind: 'b-handoff', path: 'manifest.json' });
    writeJson(join(runDir, 'b3.r1', 'manifest.json'), { version: rec.output.version });
    writeJson(join(runDir, 'b3.r1', 'stage-record.json'), rec);
  } else if (bin === 'c-assets') {
    mk(join(runDir, 'c1.r1'), { recursive: true });
    const rec = mkStage({ stage: 'C', kind: 'c-assets', path: 'assets-manifest.json' });
    writeJson(join(runDir, 'c1.r1', 'assets-manifest.json'), { version: rec.output.version });
    writeJson(join(runDir, 'c1.r1', 'stage-record.json'), rec);
  } else if (bin === 'c-generate') {
    mk(join(runDir, 'c2.r1'), { recursive: true });
    const rec = mkStage({ stage: 'C', kind: 'c-page-generate', path: 'c2-build-meta.json' });
    writeC2Page(join(runDir, 'c2.r1'), rec.output.version);
    writeJson(join(runDir, 'c2.r1', 'stage-record.json'), rec);
  } else if (bin === 'c-check') {
    mk(join(runDir, 'c3-check-x'), { recursive: true });
    const rec = mkStage({ stage: 'C', kind: 'c-single-page', path: 'check-report.json' });
    writeJson(join(runDir, 'c3-check-x', 'check-report.json'), { version: rec.output.version });
    writeJson(join(runDir, 'c3-check-x', 'stage-record.json'), rec);
  }
}

function dispatchExecCli(calls) {
  return (argv, ctx) => {
    if (ctx.binName === 'a-scope' && argv.includes('--confirm-quote')) {
      return aScopeConfirm(calls)(argv, ctx);
    }
    if (ctx.binName === 'a-scope') {
      return aScopeValidate(calls)(argv, ctx);
    }
    calls.push({ argv, ctx });
    // c-check takes its runDir via --out (not --run-dir); others use --run-dir.
    const flag = argv.includes('--run-dir') ? '--run-dir' : (argv.includes('--out') ? '--out' : null);
    const runDir = flag ? argv[argv.indexOf(flag) + 1] : null;
    if (runDir) advance(runDir, ctx.binName);
    return { stdout: JSON.stringify({ status: 'pass' }), status: 0 };
  };
}

test('CASE 1: scratch confirm -> scratch next still lands on the SAME run at B1 (no revalidate)', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'wf-cold-'));
  const calls = [];
  const engine = makeEngine(calls, dispatchExecCli(calls));

  await engine.start({ workflow: 'one-page', runDir: scratch, options: SCOPE_OPTS });
  const allocated = join(scratch, 'runs', '2026-12-02-fk123456-1-2-abcd1234');
  const pending = JSON.parse(readFileSync(pendingPath(allocated), 'utf8'));

  // confirm THROUGH THE SCRATCH dir (the weak model kept its original handle)
  const confirmed = await engine.confirm({
    workflow: 'one-page', runDir: scratch,
    confirmationText: '范围摘要我核对过，就是这份稿件和这套语言，请继续。',
    actualFingerprint: pending.fingerprint,
  });
  // confirm() auto-chains through to the D human gate.
  assert.equal(confirmed.action, 'WAIT_HUMAN');
  assert.equal(confirmed.stage, 'D');
  assert.equal(confirmed.run_dir, allocated);
  const validatesBefore = calls.filter((c) => c.ctx.binName === 'a-scope'
    && !c.argv.includes('--confirm-quote')).length;
  assert.equal(validatesBefore, 1);

  // now call wf next on scratch again with scope options still attached:
  // the run-pointer must redirect scratch -> allocated (A-passed) so NO second
  // a:scope validate allocates a fresh runs/<id>.
  const next = await engine.next({ workflow: 'one-page', runDir: scratch, options: SCOPE_OPTS });
  const validates = calls.filter((c) => c.ctx.binName === 'a-scope'
    && !c.argv.includes('--confirm-quote'));
  assert.equal(validates.length, 1, 'must not re-run a:scope validate');
  const bCalls = calls.filter((c) => c.ctx.binName === 'b-extract');
  assert.ok(bCalls.length >= 1, 'b-extract must run');
  assert.equal(bCalls[0].argv[bCalls[0].argv.indexOf('--run-dir') + 1], allocated);
  // auto-chain runs the B/C stages to completion and stops at the D human gate
  assert.equal(next.action, 'WAIT_HUMAN');
  assert.equal(next.stage, 'D');
});

test('CASE 2: allocatedDir confirm -> scratch status/next never deadlocks at A-scope-pending', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'wf-cold-'));
  const calls = [];
  const engine = makeEngine(calls, dispatchExecCli(calls));

  await engine.start({ workflow: 'one-page', runDir: scratch, options: SCOPE_OPTS });
  const allocated = join(scratch, 'runs', '2026-12-02-fk123456-1-2-abcd1234');
  const pending = JSON.parse(readFileSync(pendingPath(allocated), 'utf8'));

  // confirm THROUGH THE ALLOCATED dir this time
  const confirmed = await engine.confirm({
    workflow: 'one-page', runDir: allocated,
    confirmationText: '范围摘要我核对过，就是这份稿件和这套语言，请继续。',
    actualFingerprint: pending.fingerprint,
  });
  // confirm() auto-chains through to the D human gate.
  assert.equal(confirmed.action, 'WAIT_HUMAN');
  assert.equal(confirmed.stage, 'D');
  assert.ok(!existsSync(pendingPath(allocated)));

  // weak model still calls status/next against scratch -> pointer redirects
  // to allocated which is now at the D gate (confirm auto-chained the B/C
  // stages), never stuck at A-scope-pending and never hitting a-scope
  // scope-exists.
  const status = await engine.status({ workflow: 'one-page', runDir: scratch });
  assert.equal(status.stage, 'D');
  assert.notEqual(status.stage, 'A');
  assert.equal(status.run_dir, allocated);

  const next = await engine.next({ workflow: 'one-page', runDir: scratch });
  const aCalls = calls.filter((c) => c.ctx.binName === 'a-scope');
  assert.equal(aCalls.length, 2, 'exactly validate + confirm, no third a-scope');
  assert.equal(next.action, 'WAIT_HUMAN');
  assert.equal(next.stage, 'D');
  assert.equal(next.run_dir, allocated);
});

// ---------------------------------------------------------------------------
// 6. P1-2: engine.next() auto-chain follows execResult.runDir
// ---------------------------------------------------------------------------

test('engine.next() auto-chain relocates run_dir when a step returns a new runDir', async () => {
  // Generic flow proving the kernel (not just one-page) tracks relocation:
  // step A returns runDir=dirB; subsequent detectState/planNext must use dirB.
  const calls = [];
  const dirA = '/virtual/a';
  const dirB = '/virtual/b';
  const adapter = {
    id: 'reloc',
    store: { moved: false },
    async detectState(dir) {
      calls.push({ detect: dir });
      return this.store.moved
        ? { stage: 'done', status: 'idle', fingerprint: null, rework_count: 0 }
        : { stage: 'bootstrap', status: 'running', fingerprint: null, rework_count: 0 };
    },
    async planNext(state) {
      if (state.stage === 'done') {
        return { stage: 'done', action: 'SHOW_CARD', summary: 'finished', done: true };
      }
      return { stage: 'bootstrap', action: 'RUN_NEXT', summary: 'allocating', command: 'x', autoChain: true, step: { go: true } };
    },
    async executeStep() {
      this.store.moved = true;
      return { ok: true, runDir: dirB };
    },
    async planRework() { return { stage: 'done', action: 'WAIT_HUMAN', summary: 'n/a' }; },
    mapErrorToCard() { return null; },
  };
  const registry = createAdapterRegistry();
  registry.register(adapter);
  const engine = createWorkflowEngine({ registry, packageRoot });
  const out = await engine.next({ workflow: 'reloc', runDir: dirA });
  assert.equal(out.action, 'SHOW_CARD');
  assert.equal(out.run_dir, dirB);
  // second detectState must have used the relocated dir
  assert.equal(calls.filter((c) => c.detect === dirB).length, 1);
});

// ---------------------------------------------------------------------------
// 7. P2: shownFp 12-char floor
// ---------------------------------------------------------------------------

test('confirm rejects a shownFp prefix shorter than 12 hex chars', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'wf-cold-'));
  const calls = [];
  const execCli = (argv, ctx) => {
    if (ctx.binName === 'a-scope' && argv.includes('--confirm-quote')) {
      return aScopeConfirm(calls)(argv, ctx);
    }
    return aScopeValidate(calls)(argv, ctx);
  };
  const registry = createAdapterRegistry();
  const adapter = createOnePageAdapter({ onePageDir, execCli });
  registry.register(adapter);
  const engine = createWorkflowEngine({ registry, packageRoot });
  await engine.start({ workflow: 'one-page', runDir: scratch, options: SCOPE_OPTS });
  const allocated = join(scratch, 'runs', '2026-12-02-fk123456-1-2-abcd1234');
  const pending = JSON.parse(readFileSync(pendingPath(allocated), 'utf8'));

  // drive confirmA directly: the engine confirm needs a valid state fp, and
  // shownFp is an adapter-level a-scope guard exercised via executeStep.
  const state = readOnePageState(scratch); // pointer -> allocated pending gate
  for (const bad of ['abcdef12', 'abc123def4']) {
    await assert.rejects(
      () => adapter.executeStep(
        { type: 'confirm', stage: 'A-scope-pending' },
        { state, credential: { confirmation_text: 'x', fingerprint: pending.fingerprint }, options: { shownFp: bad, ...SCOPE_OPTS } },
      ),
      (err) => err.code === 'MISSING_INPUT' && /shown/i.test(err.message),
    );
  }
});

// ---------------------------------------------------------------------------
// 4. isWinLibuvTeardownCrash matrix
// ---------------------------------------------------------------------------

test('isWinLibuvTeardownCrash: win32 + UV_HANDLE_CLOSING + success JSON -> true', () => {
  assert.equal(isWinLibuvTeardownCrash({
    platform: 'win32',
    stderr: 'Assertion failed: !(handle->flags & UV_HANDLE_CLOSING)',
    stdout: JSON.stringify({ ok: true, step: 'validate' }),
  }), true);
  assert.equal(isWinLibuvTeardownCrash({
    platform: 'win32',
    stderr: 'UV_HANDLE_CLOSING at exit',
    stdout: JSON.stringify({ status: 'pass' }),
  }), true);
  assert.equal(isWinLibuvTeardownCrash({
    platform: 'win32',
    stderr: 'UV_HANDLE_CLOSING',
    stdout: JSON.stringify({ result: 'pass' }),
  }), true);
});

test('isWinLibuvTeardownCrash: non-win32 or no marker -> false', () => {
  for (const platform of ['linux', 'darwin']) {
    assert.equal(isWinLibuvTeardownCrash({
      platform, stderr: 'UV_HANDLE_CLOSING', stdout: JSON.stringify({ ok: true }),
    }), false, platform);
  }
  assert.equal(isWinLibuvTeardownCrash({
    platform: 'win32', stderr: 'some other crash', stdout: JSON.stringify({ ok: true }),
  }), false);
});

test('isWinLibuvTeardownCrash: failure JSON or missing stdout JSON -> false', () => {
  const base = { platform: 'win32', stderr: 'UV_HANDLE_CLOSING' };
  for (const stdout of [
    JSON.stringify({ ok: false }),
    JSON.stringify({ status: 'fail' }),
    JSON.stringify({ status: 'stopped' }),
    JSON.stringify({ result: 'stopped' }),
    'not json at all',
    '',
    JSON.stringify({ status: 'pass' }).slice(0, 10),
  ]) {
    assert.equal(isWinLibuvTeardownCrash({ ...base, stdout }), false, stdout.slice(0, 40));
  }
  // ambiguous JSON without explicit success -> false
  assert.equal(isWinLibuvTeardownCrash({ ...base, stdout: JSON.stringify({ hello: 1 }) }), false);
});
