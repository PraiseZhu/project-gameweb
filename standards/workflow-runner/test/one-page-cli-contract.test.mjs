import { writeC2Page } from './helpers/one-page-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAdapterRegistry } from '../src/adapter/registry.mjs';
import { createWorkflowEngine } from '../src/core/engine.mjs';
import { createOnePageAdapter } from '../src/adapters/one-page/index.mjs';
import { buildRunDir } from './helpers/one-page-fixture.mjs';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const onePageDir = resolve(packageRoot, '../one-page');
const NODE = process.execPath;

// Replay an emitted argv against the REAL one-page bin and return combined
// stdout+stderr. Any outcome is fine except a flag-parse rejection.
function probe(binName, args, { extraArgs = [] } = {}) {
  const bin = resolve(onePageDir, 'bin', `${binName}.mjs`);
  try {
    const stdout = execFileSync(NODE, [bin, ...args, ...extraArgs], {
      encoding: 'utf8',
      timeout: 20000,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    return { status: 0, text: stdout };
  } catch (err) {
    return {
      status: typeof err.status === 'number' ? err.status : 1,
      text: String(err.stdout ?? '') + String(err.stderr ?? ''),
      timedOut: err.killed === true,
    };
  }
}

function flagProblem(out) {
  return /unknown option|Unknown option|ERR_PARSE_ARGS|to an option that was not defined/i.test(out.text);
}

// Sanity: real bins DO reject unknown flags, so the contract below is real.
test('real bins reject an unknown flag (probe sanity)', () => {
  for (const [bin, args] of [
    ['b-handoff', ['--run-dir', 'x']],
    ['c-assets', ['--pack', 'x']],
    ['d-accept', ['accept']],
    ['e-build', ['--approval', 'x']],
    ['g-package', ['--output', 'x']],
  ]) {
    const out = probe(bin, args, { extraArgs: ['--definitely-unknown-flag', 'v'] });
    assert.ok(out.status !== 0, `${bin} should fail on an unknown flag`);
    assert.ok(!out.timedOut, `${bin} probe timed out`);
  }
});

// P0-4/P1-4: every flag the adapter emits must be a flag the real CLI
// declares. We replay captured argv through the real bins and assert the
// parser never reports an unknown option.
test('adapter-emitted flags are legal for every real bin', async () => {
  const { runDir } = buildRunDir({ stopAt: 'A', multilang: false });
  const calls = [];
  const execCli = (argv, ctx) => {
    calls.push({ argv, ctx });
    advance(runDir, ctx.binName);
    return { stdout: JSON.stringify({ status: 'pass' }), status: 0 };
  };
  const registry = createAdapterRegistry();
  registry.register(createOnePageAdapter({ onePageDir, execCli }));
  const engine = createWorkflowEngine({ registry, packageRoot });
  await engine.next({ workflow: 'one-page', runDir });
  const bins = calls.map((c) => c.ctx.binName);
  assert.deepEqual(bins, ['b-extract', 'b-supplement', 'b-handoff', 'c-assets', 'c-generate', 'c-check']);

  for (const { argv, ctx } of calls) {
    const binArgv = argv.slice(2); // strip [node, binPath]
    const probeArgs = ctx.binName === 'a-scope' ? [...binArgv, '--timeout-ms', '2000'] : binArgv;
    const out = probe(ctx.binName, probeArgs);
    assert.ok(!out.timedOut, `${ctx.binName} probe timed out`);
    assert.ok(!flagProblem(out),
      `${ctx.binName} rejected emitted flags: ${binArgv.join(' ')}\n---\n${out.text.slice(0, 300)}`);
  }
});

test('approve-mode emitted flags are legal for d-accept / xdsite-approve / f-accept', () => {
  // Build argv exactly as confirmXxx would, then replay flags legality only.
  const cases = [
    ['d-accept', ['approve',
      '--check', 'x', '--check-version', '0'.repeat(64),
      '--page-pack', 'x', '--page-version', '0'.repeat(64),
      '--scope-version', '0'.repeat(64),
      '--confirmation', 'x', '--confirmation-sha256', '0'.repeat(64),
      '--output', 'x']],
    ['f-accept', ['approve',
      '--approval', 'x', '--approval-version', '0'.repeat(64),
      '--page-pack', 'x', '--page-version', '0'.repeat(64),
      '--check', 'x', '--check-version', '0'.repeat(64),
      '--scope-version', '0'.repeat(64),
      '--handoff-pack', 'x', '--handoff-version', '0'.repeat(64),
      '--assets-pack', 'x', '--assets-version', '0'.repeat(64), '--assets-sha256', '0'.repeat(64),
      '--e-record', 'x', '--e-version', '0'.repeat(64),
      '--confirmation', 'x', '--confirmation-sha256', '0'.repeat(64),
      '--output', 'x']],
    ['xdsite-approve', [
      '--approval', 'x', '--approval-version', '0'.repeat(64),
      '--page-pack', 'x', '--page-version', '0'.repeat(64),
      '--check', 'x', '--check-version', '0'.repeat(64),
      '--scope-version', '0'.repeat(64),
      '--handoff-pack', 'x', '--handoff-version', '0'.repeat(64),
      '--assets-pack', 'x', '--assets-version', '0'.repeat(64), '--assets-sha256', '0'.repeat(64),
      '--e-record', 'x', '--e-version', '0'.repeat(64),
      '--round-dir', 'x', '--manifest-sha256', '0'.repeat(64),
      '--target', 'x', '--target-sha256', '0'.repeat(64),
      '--live', 'x', '--live-sha256', '0'.repeat(64),
      '--deploy-confirmation', 'x', '--deploy-confirmation-sha256', '0'.repeat(64),
      '--receipt', 'x', '--receipt-sha256', '0'.repeat(64),
      '--confirmation', 'x', '--confirmation-sha256', '0'.repeat(64),
      '--output', 'x']],
    ['g-package', [
      '--approval', 'x', '--approval-version', '0'.repeat(64),
      '--page-pack', 'x', '--page-version', '0'.repeat(64),
      '--check', 'x', '--check-version', '0'.repeat(64),
      '--scope-version', '0'.repeat(64),
      '--handoff-pack', 'x', '--handoff-version', '0'.repeat(64),
      '--assets-pack', 'x', '--assets-version', '0'.repeat(64), '--assets-sha256', '0'.repeat(64),
      '--xdsite-record', 'x', '--xdsite-version', '0'.repeat(64),
      '--size-confirmation', 'x', '--size-confirmation-sha256', '0'.repeat(64),
      '--output', 'x']],
    ['g-package', [
      '--skip-xdsite',
      '--approval', 'x', '--approval-version', '0'.repeat(64),
      '--page-pack', 'x', '--page-version', '0'.repeat(64),
      '--check', 'x', '--check-version', '0'.repeat(64),
      '--scope-version', '0'.repeat(64),
      '--handoff-pack', 'x', '--handoff-version', '0'.repeat(64),
      '--assets-pack', 'x', '--assets-version', '0'.repeat(64), '--assets-sha256', '0'.repeat(64),
      '--skip-confirmation', 'x', '--skip-confirmation-sha256', '0'.repeat(64),
      '--output', 'x']],
    ['xdsite-build', [
      '--approval', 'x', '--approval-version', '0'.repeat(64),
      '--page-pack', 'x', '--page-version', '0'.repeat(64),
      '--check', 'x', '--check-version', '0'.repeat(64),
      '--scope-version', '0'.repeat(64),
      '--handoff-pack', 'x', '--handoff-version', '0'.repeat(64),
      '--assets-pack', 'x', '--assets-version', '0'.repeat(64), '--assets-sha256', '0'.repeat(64),
      '--e-record', 'x', '--e-version', '0'.repeat(64),
      '--f-record', 'x', '--f-version', '0'.repeat(64),
      '--output', 'x']],
  ];
  for (const [bin, args] of cases) {
    const out = probe(bin, args);
    assert.ok(!flagProblem(out),
      `${bin} rejected emitted flags\n---\n${out.text.slice(0, 300)}`);
  }
});

// Slice 3: every rework / H-freeze flag the adapter emits must also be a flag
// the real CLI declares (c-patch, d-accept design, f-accept strip-lang,
// b-delta, e-build --previous-e/--locale-locks, h-freeze, xdsite-triage).
test('rework + h-freeze emitted flags are legal for every real bin', () => {
  const ZERO = '0'.repeat(64);
  const upstream = [
    '--approval', 'x', '--approval-version', ZERO,
    '--page-pack', 'x', '--page-version', ZERO,
    '--check', 'x', '--check-version', ZERO,
    '--scope-version', ZERO,
    '--handoff-pack', 'x', '--handoff-version', ZERO,
    '--assets-pack', 'x', '--assets-version', ZERO, '--assets-sha256', ZERO,
  ];
  const cases = [
    ['c-patch', [
      '--base-check', 'x', '--base-check-version', ZERO,
      '--page-pack', 'x', '--page-version', ZERO,
      '--scope-version', ZERO,
      '--handoff-pack', 'x',
      '--run-dir', 'x',
      '--delta-pack', 'x', '--delta-version', ZERO]],
    ['c-patch', [
      '--base-check', 'x', '--base-check-version', ZERO,
      '--page-pack', 'x', '--page-version', ZERO,
      '--scope-version', ZERO,
      '--handoff-pack', 'x',
      '--run-dir', 'x',
      '--design', 'x', '--design-sha256', ZERO]],
    ['d-accept', ['accept',
      '--check', 'x', '--check-version', ZERO,
      '--page-pack', 'x', '--page-version', ZERO,
      '--scope-version', ZERO,
      '--design', 'x', '--design-sha256', ZERO]],
    ['f-accept', [...upstream,
      '--e-record', 'x', '--e-version', ZERO,
      'strip-lang', '--lang', 'en', '--decision', 'x', '--decision-sha256', ZERO, '--output', 'x']],
    ['b-delta', [
      '--run-dir', 'x', '--base-pack', 'x', '--expect-version', ZERO, '--scope-version', ZERO]],
    ['e-build', [...upstream,
      '--run-dir', 'x',
      '--previous-e', 'x', '--previous-e-version', ZERO,
      '--locale-locks', 'x', '--locale-locks-sha256', ZERO]],
    ['xdsite-triage', [
      '--round-dir', 'x', '--manifest-sha256', ZERO, '--comments', 'x', '--decisions', 'x']],
    ['h-freeze', ['--input', 'x', '--input-sha256', ZERO]],
  ];
  for (const [bin, args] of cases) {
    const out = probe(bin, args);
    assert.ok(!out.timedOut, `${bin} probe timed out`);
    assert.ok(!flagProblem(out),
      `${bin} rejected emitted flags: ${args.join(' ')}\n---\n${out.text.slice(0, 300)}`);
  }
});

// --- copied advance helper (same as adapter test) ---------------------------
import { join as joinPath } from 'node:path';
import { stageRecord as mkStage, writeJson } from './helpers/one-page-fixture.mjs';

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

test('C3 runs outside the page pack and its result is discovered on resume', async () => {
  const { runDir } = buildRunDir({ stopAt: 'C2' });
  const registry = createAdapterRegistry();
  const calls = [];
  registry.register(createOnePageAdapter({ onePageDir, execCli(argv, ctx) {
    calls.push(ctx.binName);
    const out = argv[argv.indexOf('--out') + 1];
    assert.equal(out, join(runDir, 'c3-evidence'));
    assert.ok(existsSync(out));
    advance(out, ctx.binName);
    return { status: 0, stdout: JSON.stringify({ status: 'pass' }) };
  } }));
  const engine = createWorkflowEngine({ registry, packageRoot });
  const card = await engine.next({ workflow: 'one-page', runDir });
  assert.deepEqual(calls, ['c-check']);
  assert.equal(card.stage, 'D');
});

test('C3 reports the exception message without the script location or stack', async () => {
  const { runDir } = buildRunDir({ stopAt: 'C2' });
  const registry = createAdapterRegistry();
  registry.register(createOnePageAdapter({ onePageDir, execCli: () => ({
    status: 1, stdout: '', stderr: 'file:///script.mjs:9\nthrow e;\nTypeError: C3_EXCEPTION\n    at run (script.mjs:9)',
  }) }));
  const card = await createWorkflowEngine({ registry, packageRoot }).next({ workflow: 'one-page', runDir });
  assert.equal(card.action, 'BLOCKED');
  assert.match(card.reason, /TypeError: C3_EXCEPTION/);
  assert.doesNotMatch(card.reason, /script.mjs/);
});
