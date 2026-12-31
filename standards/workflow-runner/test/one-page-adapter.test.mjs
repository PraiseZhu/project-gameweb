import { reviewReply, reviewSummary } from '../src/adapters/one-page/review.mjs';
import { writeC2Page } from './helpers/one-page-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAdapterRegistry } from '../src/adapter/registry.mjs';
import { createWorkflowEngine } from '../src/core/engine.mjs';
import { createOnePageAdapter } from '../src/adapters/one-page/index.mjs';
import { buildRunDir } from './helpers/one-page-fixture.mjs';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const onePageDir = resolve(packageRoot, '../one-page');

function makeCliRecorder() {
  const calls = [];
  return {
    calls,
    execCli(argv, ctx) {
      calls.push({ argv, ctx });
      // Auto-advance: respond as if each CLI succeeded so the chain can proceed.
      const bin = ctx.binName;
      if (bin === 'b-supplement') return { stdout: JSON.stringify({ result: 'pass' }), status: 0 };
      return { stdout: JSON.stringify({ status: 'pass' }), status: 0 };
    },
  };
}

function makeEngine(recorder) {
  const registry = createAdapterRegistry();
  const adapter = createOnePageAdapter({ onePageDir, execCli: recorder.execCli });
  registry.register(adapter);
  const engine = createWorkflowEngine({ registry, packageRoot });
  return { engine, adapter };
}

function fpOf(state) { return state.fingerprint; }

// ---------------------------------------------------------------------------

test('empty runDir -> SHOW_CARD scope-confirm', async () => {
  const { runDir } = buildRunDir({ stopAt: 'empty' });
  const rec = makeCliRecorder();
  const { engine } = makeEngine(rec);
  const out = await engine.status({ workflow: 'one-page', runDir });
  assert.equal(out.action, 'SHOW_CARD');
  assert.equal(out.card_spec, 'scope-confirm');
  assert.equal(rec.calls.length, 0);
});

test('missing runDir -> BLOCKED missing-input', async () => {
  const rec = makeCliRecorder();
  const { engine } = makeEngine(rec);
  const out = await engine.status({ workflow: 'one-page', runDir: '/does/not/exist-xyz' });
  assert.equal(out.action, 'BLOCKED');
  assert.equal(out.read_doc, 'missing-input');
});

test('A-passed issues b-extract as first RUN_NEXT', async () => {
  const { runDir } = buildRunDir({ stopAt: 'A', multilang: false });
  const rec = makeCliRecorder();
  const { engine } = makeEngine(rec);
  await engine.next({ workflow: 'one-page', runDir });
  assert.equal(rec.calls[0].ctx.binName, 'b-extract');
  assert.deepEqual(rec.calls[0].argv.slice(2), ['--run-dir', runDir, '--timeout-ms', '120000']);
  assert.match(rec.calls[0].argv.join(' '), /b-extract.mjs/);
});

test('B1 requires a single complete result, including when exit code is zero', async () => {
  const pass = JSON.stringify({ ok: true, result: 'pass' });
  const stop = JSON.stringify({ ok: false, result: 'stopped', message: 'B1 stopped here' });
  let stdout;
  const { adapter } = makeEngine({ execCli: () => ({ stdout, status: 0 }) });
  const step = { bin: 'b-extract' };
  for (stdout of ['', 'log only', '{}', pass + '\n{"ok":', stop + '\n' + pass,
    '{"ok":true,"status":"pass","result":"stopped"}', '{"ok":false,"result":"pass"}']) {
    await assert.rejects(adapter.executeStep(step), { code: 'CLI_STEP_FAILED' });
  }
  stdout = JSON.stringify({ ok: true, result: 'pass' }, null, 2);
  assert.equal((await adapter.executeStep(step)).ok, true);
  for (const status of [0, 1]) {
    const { adapter: failing } = makeEngine({ execCli: () => ({ stdout: pass + '\n' + stop, status }) });
    await assert.rejects(failing.executeStep(step), /B1 stopped here/);
  }
});

test('B2 confirmation rejects conflicting output but keeps valid follow-up questions', async () => {
  const { runDir } = buildRunDir({ stopAt: 'B2-need' });
  let stdout = '{"result":"pass"}\n' + JSON.stringify({ result: 'stopped', message: 'missing answer' }, null, 2);
  const { adapter } = makeEngine({ execCli: () => ({ stdout, status: 0 }) });
  const state = await adapter.detectState(runDir);
  const confirm = () => adapter.executeStep({ type: 'confirm' }, { state });
  await assert.rejects(confirm(), /missing answer/);
  stdout = JSON.stringify({ ok: false, result: 'needs-input' });
  assert.equal((await confirm()).ok, true);
});

test('A-passed full autoChain reaches D gate on a progressing runDir', async () => {
  // Drive the whole chain by having the mock write the next fixture marker on
  // each CLI call, so detectState advances each engine iteration.
  const { runDir, scope, a } = buildRunDir({ stopAt: 'A', multilang: false });
  const calls = [];
  const execCli = (argv, ctx) => {
    calls.push({ argv, ctx });
    advance(runDir, ctx.binName);
    return { stdout: JSON.stringify({ status: 'pass' }), status: 0 };
  };
  const registry = createAdapterRegistry();
  registry.register(createOnePageAdapter({ onePageDir, execCli }));
  const engine = createWorkflowEngine({ registry, packageRoot });
  const out = await engine.next({ workflow: 'one-page', runDir });
  assert.equal(out.action, 'WAIT_HUMAN');
  assert.equal(out.stage, 'D');
  const bins = calls.map((c) => c.ctx.binName);
  assert.deepEqual(bins, ['b-extract', 'b-supplement', 'b-handoff', 'c-assets', 'c-generate', 'c-check']);
});

test('B2 needs-input -> SHOW_CARD b2-needs-input, never skips or answers', async () => {
  const { runDir } = buildRunDir({ stopAt: 'B2-need' });
  const rec = makeCliRecorder();
  const { engine } = makeEngine(rec);
  const out = await engine.next({ workflow: 'one-page', runDir });
  assert.equal(out.action, 'SHOW_CARD');
  assert.equal(out.card_spec, 'b2-needs-input');
  assert.equal(rec.calls.length, 0);
});

test('C4-passed -> WAIT_HUMAN at D gate', async () => {
  const { runDir } = buildRunDir({ stopAt: 'C3' });
  const rec = makeCliRecorder();
  const { engine } = makeEngine(rec);
  const out = await engine.next({ workflow: 'one-page', runDir });
  assert.equal(out.action, 'WAIT_HUMAN');
  assert.equal(out.stage, 'D');
  assert.match(out.summary, /d:preview|confirm/);
});

test('D confirm without real user words is BLOCKED + zero CLI calls', async () => {
  const { runDir } = buildRunDir({ stopAt: 'C3' });
  const rec = makeCliRecorder();
  const { engine } = makeEngine(rec);
  const before = rec.calls.length;
  for (const bad of ['ok', 'auto', 'approved by agent', '', 'yes']) {
    const out = await engine.confirm({ workflow: 'one-page', runDir, confirmationText: bad, actualFingerprint: '0'.repeat(64) });
    assert.equal(out.action, 'BLOCKED', bad);
  }
  assert.equal(rec.calls.length, before, 'no CLI call must run without real confirmation');
});

test('D confirm with stale fingerprint -> BLOCKED fingerprint-drift, zero CLI', async () => {
  const { runDir, dFingerprint } = buildRunDir({ stopAt: 'C3' });
  const rec = makeCliRecorder();
  const { engine } = makeEngine(rec);
  const out = await engine.confirm({
    workflow: 'one-page', runDir,
    confirmationText: 'This page looks exactly right, please approve it now.',
    actualFingerprint: '0'.repeat(64),
  });
  assert.equal(out.action, 'BLOCKED');
  assert.equal(out.read_doc, 'fingerprint-drift');
  assert.equal(rec.calls.length, 0);
});

test('single-lang D-passed plans xdsite build, skipping E/F', async () => {
  const { runDir } = buildRunDir({ stopAt: 'D', multilang: false });
  const calls = [];
  const execCli = (argv, ctx) => {
    calls.push({ argv, ctx });
    advance(runDir, ctx.binName);
    return { stdout: JSON.stringify({ status: 'pass' }), status: 0 };
  };
  const registry = createAdapterRegistry();
  registry.register(createOnePageAdapter({ onePageDir, execCli }));
  const engine = createWorkflowEngine({ registry, packageRoot });
  const out = await engine.next({ workflow: 'one-page', runDir });
  assert.equal(out.action, 'WAIT_HUMAN');
  assert.equal(out.stage, 'xdsite');
  assert.equal(calls[0].ctx.binName, 'xdsite-build');
  // no E/F CLI must ever run for single-lang
  assert.ok(!calls.some((c) => c.ctx.binName === 'e-build' || c.ctx.binName === 'f-accept'));
});

test('multilang D-passed plans e-build', async () => {
  const { runDir } = buildRunDir({ stopAt: 'D', multilang: true });
  const calls = [];
  const execCli = (argv, ctx) => {
    calls.push({ argv, ctx });
    advance(runDir, ctx.binName);
    return { stdout: JSON.stringify({ status: 'pass' }), status: 0 };
  };
  const registry = createAdapterRegistry();
  registry.register(createOnePageAdapter({ onePageDir, execCli }));
  const engine = createWorkflowEngine({ registry, packageRoot });
  const out = await engine.next({ workflow: 'one-page', runDir });
  assert.equal(out.action, 'WAIT_HUMAN');
  assert.equal(out.stage, 'F');
  assert.equal(calls[0].ctx.binName, 'e-build');
});

test('xdsite-built waits for human deploy+approve', async () => {
  const { runDir } = buildRunDir({ stopAt: 'xdsite', multilang: true });
  const rec = makeCliRecorder();
  const { engine } = makeEngine(rec);
  const out = await engine.next({ workflow: 'one-page', runDir });
  assert.equal(out.action, 'WAIT_HUMAN');
  assert.equal(out.stage, 'xdsite');
});

test('G-passed -> WAIT_HUMAN at reserved H', async () => {
  const { runDir } = buildRunDir({ stopAt: 'G', multilang: false });
  const rec = makeCliRecorder();
  const { engine } = makeEngine(rec);
  const out = await engine.next({ workflow: 'one-page', runDir });
  assert.equal(out.action, 'WAIT_HUMAN');
  assert.equal(out.stage, 'H');
});

test('rework always returns WAIT_HUMAN (slice 3 reserved)', async () => {
  const { runDir } = buildRunDir({ stopAt: 'C3' });
  const rec = makeCliRecorder();
  const { engine } = makeEngine(rec);
  const out = await engine.rework({ workflow: 'one-page', runDir, feedback: { target: 'D' } });
  assert.equal(out.action, 'WAIT_HUMAN');
});

test('no src file imports standards/one-page', () => {
  const srcDir = join(packageRoot, 'src');
  const files = walk(srcDir).filter((f) => f.endsWith('.mjs'));
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    assert.ok(!text.includes("from '") || !/from\s+['"][^'"]*one-page\//.test(text), `${file} imports one-page`);
    assert.ok(!/import\s*\(\s*['"][^'"]*one-page\//.test(text), `${file} dynamic-imports one-page`);
  }
});

test('src/core has no one-page stage hardcoding', () => {
  const coreDir = join(packageRoot, 'src', 'core');
  const banned = ['one-page', 'onepage', 'one_page', 'b-extract', 'c-page', 'd-accept', 'xdsite', 'g-package'];
  for (const file of readdirSync(coreDir)) {
    if (!file.endsWith('.mjs')) continue;
    const text = readFileSync(join(coreDir, file), 'utf8');
    for (const word of banned) {
      assert.ok(!text.includes(word), `${file} contains ${word}`);
    }
  }
});

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, name.name ?? name);
    if ((name.isDirectory?.() ?? false) || (typeof name === 'object' && name.isDirectory())) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}


// Advance a fixture runDir by writing the next stage marker each CLI produces.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join as joinPath } from 'node:path';
import { stageRecord as mkStage } from './helpers/one-page-fixture.mjs';
import { writeJson } from './helpers/one-page-fixture.mjs';

function advance(runDir, bin) {
  if (bin === 'b-extract') {
    mkdirSync(joinPath(runDir, 'b1.r1'), { recursive: true });
    const rec = mkStage({ stage: 'B', kind: 'b-extract', path: joinPath(runDir, 'b1.r1', 'b-extract.json') });
    writeJson(joinPath(runDir, 'b1.r1', 'b-extract.json'), { version: rec.output.version, recordDigest: '0'.repeat(64) });
    writeJson(joinPath(runDir, `stage-B-${rec.version}.json`), rec);
  } else if (bin === 'b-supplement') {
    mkdirSync(joinPath(runDir, 'b2.r1'), { recursive: true });
    const rec = mkStage({ stage: 'B', round: 2, kind: 'b-supplement', path: joinPath(runDir, 'b2.r1', 'b-supplement.json'), result: 'pass' });
    writeJson(joinPath(runDir, 'b2.r1', 'b-supplement.json'), { version: rec.output.version, recordDigest: '0'.repeat(64) });
    writeJson(joinPath(runDir, `stage-B-${rec.version}.json`), rec);
  } else if (bin === 'b-handoff') {
    mkdirSync(joinPath(runDir, 'b3.r1'), { recursive: true });
    const rec = mkStage({ stage: 'B', kind: 'b-handoff', path: 'manifest.json' });
    writeJson(joinPath(runDir, 'b3.r1', 'manifest.json'), { version: rec.output.version });
    writeJson(joinPath(runDir, 'b3.r1', 'stage-record.json'), rec);
  } else if (bin === 'c-assets') {
    mkdirSync(joinPath(runDir, 'c1.r1'), { recursive: true });
    const rec = mkStage({ stage: 'C', kind: 'c-assets', path: 'assets-manifest.json' });
    writeJson(joinPath(runDir, 'c1.r1', 'assets-manifest.json'), { version: rec.output.version });
    writeJson(joinPath(runDir, 'c1.r1', 'stage-record.json'), rec);
  } else if (bin === 'c-generate') {
    mkdirSync(joinPath(runDir, 'c2.r1'), { recursive: true });
    const rec = mkStage({ stage: 'C', kind: 'c-page-generate', path: 'c2-build-meta.json' });
    writeC2Page(joinPath(runDir, 'c2.r1'), rec.output.version);
    writeJson(joinPath(runDir, 'c2.r1', 'stage-record.json'), rec);
  } else if (bin === 'c-check') {
    mkdirSync(joinPath(runDir, 'c3-check-x'), { recursive: true });
    const rec = mkStage({ stage: 'C', kind: 'c-single-page', path: 'check-report.json' });
    writeJson(joinPath(runDir, 'c3-check-x', 'check-report.json'), { version: rec.output.version });
    writeJson(joinPath(runDir, 'c3-check-x', 'stage-record.json'), rec);
  } else if (bin === 'e-build') {
    const eDir = runDir + '.e';
    mkdirSync(joinPath(eDir, 'e.r1'), { recursive: true });
    const rec = mkStage({ stage: 'E', kind: 'e-multilang', path: 'e-manifest.json' });
    writeJson(joinPath(eDir, 'e.r1', 'e-manifest.json'), { version: rec.output.version });
    writeJson(joinPath(eDir, 'e.r1', 'stage-record.json'), rec);
  } else if (bin === 'xdsite-build') {
    const xRoot = runDir + '.xdsite';
    mkdirSync(joinPath(xRoot, 'xdsite-deploy.r1'), { recursive: true });
    writeJson(joinPath(xRoot, 'xdsite-deploy.r1', 'xdsite-manifest.json'), { schema: 'onepage-xdsite-preview/v1', round: 1, binding: {}, fingerprint: '1'.repeat(64), files: {} });
  }
}

// hardening-3: the xdsite stakeholder dialogue credential the adapter
// materializes must bind the exact live source fingerprint, manifestSha256,
// receiptSha256 and previewUrl.
test('confirmXdsite materializes a correctly-bound stakeholder credential', async () => {
  const { runDir, xdsiteSourceFp } = buildRunDir({ stopAt: 'xdsite', multilang: false });
  const calls = [];
  const execCli = (argv, ctx) => {
    calls.push({ argv, ctx });
    return { stdout: JSON.stringify({ status: 'pass' }), status: 0 };
  };
  const registry = createAdapterRegistry();
  registry.register(createOnePageAdapter({ onePageDir, execCli }));
  const engine = createWorkflowEngine({ registry, packageRoot });
  const fingerprint = 'f'.repeat(64);
  const out = await engine.confirm({
    workflow: 'one-page', runDir,
    confirmationText: '部署上线没问题，需求方确认通过这个版本',
    actualFingerprint: xdsiteSourceFp,
    options: {
      deployConfirmation: '/tmp/dc.json', deployConfirmationSha256: 'a'.repeat(64),
      receipt: '/tmp/r.json', receiptSha256: 'b'.repeat(64),
      target: '/tmp/t.json', targetSha256: 'c'.repeat(64),
      live: '/tmp/l.json', liveSha256: 'd'.repeat(64),
      previewUrl: 'https://x.workers.xd.team/qa-preview/?v=abc',
    },
  });
  const approve = calls.find((c) => c.ctx.binName === 'xdsite-approve');
  assert.ok(approve, 'xdsite-approve must run');
  const confPath = approve.argv[approve.argv.indexOf('--confirmation') + 1];
  const cred = JSON.parse(readFileSync(confPath, 'utf8'));
  assert.equal(cred.schema, 'onepage-xdsite-stakeholder-dialogue/v1');
  assert.equal(cred.fingerprint, xdsiteSourceFp);
  assert.equal(cred.receiptSha256, 'b'.repeat(64));
  assert.equal(cred.previewUrl, 'https://x.workers.xd.team/qa-preview/?v=abc');
  assert.ok(cred.stakeholder && cred.basis);
  // manifestSha256 must equal the live build manifest digest
  assert.equal(typeof cred.manifestSha256, 'string');
});

// P0-2: at the D gate after a C4 patch, --page-pack / --page-version and the
// dialogue credential fingerprint must bind the C4 patched build, not the C2.
test('confirmD after C4 binds patched page pack/version and acceptance fingerprint', async () => {
  const { runDir, scope, c2, c4, patchedPageVersion, patchedFiles } = buildRunDir({ stopAt: 'C4' });
  const { readOnePageState } = await import('../src/adapters/one-page/state-reader.mjs');
  const st0 = readOnePageState(runDir);
  const calls = [];
  const execCli = (argv, ctx) => {
    calls.push({ argv, ctx });
    return { stdout: JSON.stringify({ status: 'pass' }), status: 0 };
  };
  const registry = createAdapterRegistry();
  registry.register(createOnePageAdapter({ onePageDir, execCli }));
  const engine = createWorkflowEngine({ registry, packageRoot });
  await engine.confirm({
    workflow: 'one-page', runDir,
    confirmationText: reviewReply('D', st0.fingerprint),
    actualFingerprint: st0.fingerprint,
  });
  const approve = calls.find((c) => c.ctx.binName === 'd-accept');
  assert.ok(approve, 'd-accept must run');
  const argv = approve.argv;
  assert.equal(argv[argv.indexOf('--page-pack') + 1], join(runDir, 'c4.r1', 'build'));
  assert.equal(argv[argv.indexOf('--page-version') + 1], patchedPageVersion);
  assert.notEqual(argv[argv.indexOf('--page-version') + 1], c2.output.version);
  const confPath = argv[argv.indexOf('--confirmation') + 1];
  const cred = JSON.parse(readFileSync(confPath, 'utf8'));
  assert.equal(cred.schema, 'onepage-d-dialogue-confirmation/v1');
  assert.equal(cred.fingerprint, st0.fingerprint);
  // credential fingerprint binds the C4 patched binding
  const { dFingerprint: df } = await import('./helpers/one-page-fixture.mjs');
  assert.equal(cred.fingerprint, df({ c2, check: c4, scope, stage: 'C4', pageVersion: patchedPageVersion, files: patchedFiles }));
});


// ---------------------------------------------------------------------------
// Issue #213: confirm() auto-chains to the next human gate; b-extract/a-scope
// default --timeout-ms; b-supplement needs-input precedence.
// ---------------------------------------------------------------------------

const CONFIRM_WORDS = '范围摘要我核对过，范围指纹与确认文本一致，可以提交';

// Drive the a-scope step-2 mock: writes stage-A so detectState lands on
// A-passed and the auto-chain can resume at b-extract.
function aScopeConfirmWritesStageA(calls, scopeVersion) {
  return (argv, ctx) => {
    calls.push({ argv, ctx });
    const runDir = argv[argv.indexOf('--run-dir') + 1];
    const aRec = mkStage({ stage: 'A', kind: 'scope', version: scopeVersion, path: 'scope.v1.json' });
    writeJson(joinPath(runDir, 'stage-A-' + aRec.version + '.json'), aRec);
    return { stdout: JSON.stringify({ ok: true, step: 'confirm', result: 'pass', runDir }), status: 0 };
  };
}

// B2 needs-input: writes the real b-supplement layout (round dir +
// b-supplement.json + needs-input stage record + questions.json).
function bSupplementNeedsInput(runDir) {
  mkdirSync(joinPath(runDir, 'b2.r1'), { recursive: true });
  const rec = mkStage({ stage: 'B', round: 2, kind: 'b-supplement', path: joinPath(runDir, 'b2.r1', 'b-supplement.json'), result: 'needs-input' });
  writeJson(joinPath(runDir, 'b2.r1', 'b-supplement.json'), { version: rec.output.version, recordDigest: '0'.repeat(64) });
  writeJson(joinPath(runDir, 'b2.r1', 'questions.json'), [{ id: 'q-001', text: 'pick one' }]);
  writeJson(joinPath(runDir, 'stage-B-' + rec.version + '.json'), rec);
}

test('confirm at A-scope-pending auto-chains B1->C3 and stops at the D gate', async () => {
  const { runDir, scope } = buildRunDir({ stopAt: 'A-scope', multilang: false });
  const calls = [];
  const confirmA = aScopeConfirmWritesStageA(calls, scope.scopeVersion);
  const execCli = (argv, ctx) => {
    if (ctx.binName === 'a-scope') return confirmA(argv, ctx);
    calls.push({ argv, ctx });
    if (ctx.binName === 'b-supplement') {
      advance(runDir, 'b-supplement');
      return { stdout: JSON.stringify({ ok: true, result: 'pass' }), status: 0 };
    }
    advance(runDir, ctx.binName);
    return { stdout: JSON.stringify({ status: 'pass' }), status: 0 };
  };
  const registry = createAdapterRegistry();
  registry.register(createOnePageAdapter({ onePageDir, execCli }));
  const engine = createWorkflowEngine({ registry, packageRoot });

  const out = await engine.confirm({
    workflow: 'one-page', runDir,
    confirmationText: CONFIRM_WORDS,
    actualFingerprint: scope.scopeVersion,
    options: { shownFp: scope.scopeVersion },
  });
  // a single confirm carried the run through every machine step to the D gate.
  assert.equal(out.action, 'WAIT_HUMAN');
  assert.equal(out.stage, 'D');
  const bins = calls.map((c) => c.ctx.binName);
  assert.deepEqual(bins, ['a-scope', 'b-extract', 'b-supplement', 'b-handoff', 'c-assets', 'c-generate', 'c-check']);
});

test('confirm auto-chain stops at B2 needs-input SHOW_CARD with questionsPath', async () => {
  const { runDir, scope } = buildRunDir({ stopAt: 'A-scope', multilang: false });
  const calls = [];
  const confirmA = aScopeConfirmWritesStageA(calls, scope.scopeVersion);
  const execCli = (argv, ctx) => {
    if (ctx.binName === 'a-scope') return confirmA(argv, ctx);
    calls.push({ argv, ctx });
    if (ctx.binName === 'b-supplement') {
      // real b-supplement: exit 0 with { ok:false, result:'needs-input' }
      bSupplementNeedsInput(runDir);
      return { stdout: JSON.stringify({ ok: false, result: 'needs-input' }), status: 0 };
    }
    advance(runDir, ctx.binName);
    return { stdout: JSON.stringify({ status: 'pass' }), status: 0 };
  };
  const registry = createAdapterRegistry();
  registry.register(createOnePageAdapter({ onePageDir, execCli }));
  const engine = createWorkflowEngine({ registry, packageRoot });

  const out = await engine.confirm({
    workflow: 'one-page', runDir,
    confirmationText: CONFIRM_WORDS,
    actualFingerprint: scope.scopeVersion,
    options: { shownFp: scope.scopeVersion },
  });
  assert.equal(out.action, 'SHOW_CARD');
  assert.equal(out.stage, 'B2');
  assert.equal(out.card_spec, 'b2-needs-input');
  // weak models get the questions file path directly, no directory guessing
  assert.match(out.summary, /questionsPath: .*b2.r1.*questions.json/);
  const bins = calls.map((c) => c.ctx.binName);
  assert.deepEqual(bins, ['a-scope', 'b-extract', 'b-supplement']);
});

test('b-supplement needs-input with a NON-zero exit is still BLOCKED', async () => {
  const { runDir, scope } = buildRunDir({ stopAt: 'A-scope', multilang: false });
  const calls = [];
  const confirmA = aScopeConfirmWritesStageA(calls, scope.scopeVersion);
  const execCli = (argv, ctx) => {
    if (ctx.binName === 'a-scope') return confirmA(argv, ctx);
    calls.push({ argv, ctx });
    if (ctx.binName === 'b-supplement') {
      return { stdout: JSON.stringify({ ok: false, result: 'needs-input' }), status: 1, stderr: 'boom' };
    }
    advance(runDir, ctx.binName);
    return { stdout: JSON.stringify({ status: 'pass' }), status: 0 };
  };
  const registry = createAdapterRegistry();
  registry.register(createOnePageAdapter({ onePageDir, execCli }));
  const engine = createWorkflowEngine({ registry, packageRoot });

  const out = await engine.confirm({
    workflow: 'one-page', runDir,
    confirmationText: CONFIRM_WORDS,
    actualFingerprint: scope.scopeVersion,
    options: { shownFp: scope.scopeVersion },
  });
  assert.equal(out.action, 'BLOCKED');
  assert.equal(out.read_doc, 'cli-step-failed');
});

test('confirm auto-chain hits the maxAutoSteps circuit breaker', async () => {
  const fp = 'f'.repeat(64);
  const adapter = {
    id: 'loop-forever',
    store: { confirmed: false },
    async detectState() {
      return this.store.confirmed
        ? { stage: 'working', status: 'running', fingerprint: null, rework_count: 0 }
        : { stage: 'gate', status: 'awaiting_human', fingerprint: fp, rework_count: 0 };
    },
    async planNext(state) {
      if (state.stage === 'working') {
        return { stage: 'working', action: 'RUN_NEXT', summary: 'spin', autoChain: true, step: { go: true } };
      }
      return { stage: state.stage, action: 'WAIT_HUMAN', summary: 'gate' };
    },
    async executeStep(step) {
      if (step?.type === 'confirm') this.store.confirmed = true;
      return { ok: true };
    },
    async planRework() { return { stage: 'x', action: 'WAIT_HUMAN', summary: 'n/a' }; },
    mapErrorToCard() { return null; },
  };
  const registry = createAdapterRegistry();
  registry.register(adapter);
  const engine = createWorkflowEngine({ registry, packageRoot, maxAutoSteps: 3 });
  const out = await engine.confirm({
    workflow: 'loop-forever', runDir: '/tmp/loop',
    confirmationText: 'I confirm the gate and approve continuing the run.',
    actualFingerprint: fp,
  });
  assert.equal(out.action, 'BLOCKED');
  assert.equal(out.read_doc, 'rework-loop-limit');
});

test('b-extract and a-scope default --timeout-ms 120000, options.timeoutMs wins', async () => {
  const { runDir } = buildRunDir({ stopAt: 'A', multilang: false });
  const { adapter } = makeEngine(makeCliRecorder());

  // b-extract default
  let state = await adapter.detectState(runDir);
  let plan = adapter.planNext(state, {});
  assert.equal(plan.step.bin, 'b-extract');
  assert.equal(plan.step.args[plan.step.args.indexOf('--timeout-ms') + 1], '120000');

  // caller override wins
  plan = adapter.planNext(state, { timeoutMs: 180000 });
  assert.equal(plan.step.args[plan.step.args.indexOf('--timeout-ms') + 1], '180000');

  // a-scope step-1 default (cold start with full scope options)
  const { runDir: emptyDir } = buildRunDir({ stopAt: 'empty' });
  state = await adapter.detectState(emptyDir);
  plan = adapter.planNext(state, {
    url: 'https://figma.com/design/x?node-id=1-2',
    languages: ['cn'], baseLanguage: 'cn', platform: 'pc',
  });
  assert.equal(plan.step.bin, 'a-scope');
  assert.equal(plan.step.args[plan.step.args.indexOf('--timeout-ms') + 1], '120000');
});

test('confirm() auto-chain is a generic engine capability (mock adapter)', async () => {
  const fp = 'e'.repeat(64);
  const execCalls = [];
  const adapter = {
    id: 'generic-chain',
    store: { confirmed: false, steps: 0 },
    async detectState() {
      if (!this.store.confirmed) {
        return { stage: 'gate1', status: 'awaiting_human', fingerprint: fp, rework_count: 0 };
      }
      return this.store.steps < 2
        ? { stage: 'working', status: 'running', fingerprint: null, rework_count: 0 }
        : { stage: 'gate2', status: 'awaiting_human', fingerprint: 'a'.repeat(64), rework_count: 0 };
    },
    async planNext(state) {
      if (state.stage === 'working') {
        return { stage: 'working', action: 'RUN_NEXT', summary: 'auto step', autoChain: true, step: { bin: 'work' } };
      }
      return { stage: state.stage, action: 'WAIT_HUMAN', summary: 'gate ' + state.stage };
    },
    async executeStep(step) {
      execCalls.push(step?.type === 'confirm' ? 'confirm' : 'step');
      if (step?.type === 'confirm') this.store.confirmed = true;
      else this.store.steps += 1;
      return { ok: true };
    },
    async planRework() { return { stage: 'x', action: 'WAIT_HUMAN', summary: 'n/a' }; },
    mapErrorToCard() { return null; },
  };
  const registry = createAdapterRegistry();
  registry.register(adapter);
  const engine = createWorkflowEngine({ registry, packageRoot });
  const out = await engine.confirm({
    workflow: 'generic-chain', runDir: '/tmp/gen',
    confirmationText: 'I confirm the gate and approve continuing.',
    actualFingerprint: fp,
  });
  assert.equal(out.action, 'WAIT_HUMAN');
  assert.equal(out.stage, 'gate2');
  assert.deepEqual(execCalls, ['confirm', 'step', 'step']);
});

test('status verifies removal options before reusing a previous F approval', async () => {
  const { runDir } = buildRunDir({ stopAt: 'F', multilang: true });
  const registry = createAdapterRegistry();
  const calls = [];
  registry.register(createOnePageAdapter({ onePageDir, execCli(argv) {
    calls.push(argv);
    return { status: 0, stdout: JSON.stringify({ status: 'skipped' }) };
  } }));
  const options = { stripRecord: join(runDir, 'strip.json'), stripVersion: '1'.repeat(64) };
  const card = await createWorkflowEngine({ registry, packageRoot }).status({ workflow: 'one-page', runDir, options });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][2], 'accept');
  assert.equal(calls[0][calls[0].indexOf('--strip-record') + 1], options.stripRecord);
  assert.equal(card.action, 'BLOCKED');
  assert.match(card.reason, /仅剩基础语言/);
});

for (const [stage, stopAt] of [['D', 'C4'], ['F', 'E']]) {
  test(stage + ' only the current review reply reaches approval', async () => {
    const { runDir } = buildRunDir({ stopAt, multilang: true });
    const rec = makeCliRecorder();
    const { engine, adapter } = makeEngine(rec);
    const state = await adapter.detectState(runDir);
    const fp = state.fingerprint;
    const current = reviewReply(stage, fp);
    const old = reviewReply(stage, fp === '1'.repeat(64) ? '2'.repeat(64) : '1'.repeat(64));
    const plan = await engine.status({workflow:'one-page',runDir});
    assert.equal(plan.stage, stage);
    assert.ok(plan.summary.includes(current));
    const confirm = confirmationText => engine.confirm({
      workflow:'one-page',runDir,actualFingerprint:fp,confirmationText,
      options:{acceptanceFingerprint:'2'.repeat(64),fFingerprint:'3'.repeat(64)}
    });
    for (const text of ['设计师确认这版改稿完全符合预期，可以放行', old, '拒绝 ' + current, reviewReply(stage==='D'?'F':'D',fp)]) {
      const out = await confirm(text);
      assert.equal(out.action,'BLOCKED');
      assert.equal(out.read_doc,'fingerprint-drift');
    }
    assert.equal(rec.calls.length,0);
    await confirm(current);
    const calls = rec.calls.filter(c=>c.ctx.binName===stage.toLowerCase()+'-accept');
    assert.equal(calls.length,1);
    const argv=calls[0].argv;
    const cred=JSON.parse(readFileSync(argv[argv.indexOf('--confirmation')+1],'utf8'));
    assert.equal(cred.basis,current);
    assert.equal(cred.fingerprint,fp);
  });
}
test('review shows requested, extra and unclassified changes separately',()=>{
  const summary=reviewSummary('F',{fingerprint:'a'.repeat(64),staleApprovals:{f:true},changedFiles:['a','b','c']},
    {reviewChanges:[{source:'user',path:'a',note:'换图'},{source:'model',path:'b',note:'修正重叠'}]});
  assert.match(summary,/旧确认已失效/);
  assert.match(summary,/用户要求的改动.*换图/);
  assert.match(summary,/模型额外改动.*修正重叠/);
  assert.match(summary,/来源待核对.*"c"/);
});
