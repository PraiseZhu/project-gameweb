import test from 'node:test';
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
import { buildRunDir, writeJson, sha256Hex } from './helpers/one-page-fixture.mjs';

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
    const stageBody = {
      stage: 'A', round: 1, inputs: [],
      output: { kind: 'scope', version: scopeVersion, path: join(runDir, 'scope.v1.json'), digest: sha256Hex('out') },
      result: 'pass', problems: [], tools: [], devTodo: [],
    };
    writeJson(join(runDir, `stage-A-${sha256Hex(stageBody)}.json`), { ...stageBody, version: sha256Hex(stageBody) });
    return {
      stdout: JSON.stringify({ ok: true, step: 'confirm', result: 'pass', runDir, runId: 'test-run' }),
      status: 0,
    };
  };
}

function pendingPath(dir) { return join(dir + '.wf-runner', 'a-scope-pending.json'); }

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

  // pending marker persisted under the allocated dir AND mirrored to scratch
  const allocated = join(scratch, 'runs', '2026-12-02-fk123456-1-2-abcd1234');
  assert.ok(existsSync(pendingPath(allocated)));
  assert.ok(existsSync(pendingPath(scratch)));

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
  const engine = makeEngine(calls, execCli);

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

  // pending cleared in both places
  assert.ok(!existsSync(pendingPath(allocated)));
  assert.ok(!existsSync(pendingPath(scratch)));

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
  }
});

test('corrupt pending marker stays empty (fail-closed)', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'wf-cold-'));
  mkdirSync(scratch + '.wf-runner', { recursive: true });
  writeFileSync(pendingPath(scratch), '{bad json');
  const state = readOnePageState(scratch);
  assert.equal(state.stage, 'empty');
});

test('pending marker without a 64-hex fingerprint stays empty', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'wf-cold-'));
  mkdirSync(scratch + '.wf-runner', { recursive: true });
  writeJson(pendingPath(scratch), { schema: 'wf-runner-a-scope-pending/v1', fingerprint: 'short', summary: {} });
  const state = readOnePageState(scratch);
  assert.equal(state.stage, 'empty');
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
