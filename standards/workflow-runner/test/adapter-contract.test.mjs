import test from 'node:test';
import assert from 'node:assert/strict';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { AdapterRegistry, createAdapterRegistry } from '../src/adapter/registry.mjs';
import { validateWorkflowAdapter } from '../src/adapter/contract.mjs';
import { createWorkflowEngine } from '../src/core/engine.mjs';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const runDir = '/virtual/longpage-run';

function fp(stage) {
  return createHash('sha256').update(`longpage:${stage}`).digest('hex');
}

// Simulated "longpage" workflow to prove core is flow-agnostic.
// Stages: collect -> render -> review(human) -> done, with optional rework to render.
function makeLongpageAdapter(calls) {
  const store = { stage: 'collect', status: 'running', rework_count: 0 };
  return {
    id: 'longpage',
    store,
    async detectState() {
      return {
        stage: store.stage,
        status: store.status,
        fingerprint: fp(`${store.stage}:${store.status}:${store.rework_count}`),
        rework_count: store.rework_count,
      };
    },
    async planNext(state) {
      if (state.stage === 'done') {
        return { stage: 'done', action: 'SHOW_CARD', summary: 'workflow finished', done: true, card_spec: 'summary' };
      }
      if (state.status === 'awaiting_human') {
        return { stage: state.stage, action: 'WAIT_HUMAN', summary: `confirm ${state.stage}` };
      }
      if (state.stage === 'collect') {
        return { stage: 'collect', action: 'RUN_NEXT', summary: 'collect assets', command: 'echo collect', autoChain: true, step: { to: 'render' } };
      }
      if (state.stage === 'render') {
        return { stage: 'render', action: 'RUN_NEXT', summary: 'render page', command: 'echo render', autoChain: true, step: { to: 'review' } };
      }
      return { stage: state.stage, action: 'WAIT_HUMAN', summary: 'wait' };
    },
    async planRework(state, feedback) {
      if (feedback && feedback.target === 'unknown-stage') {
        return { stage: state.stage, action: 'WAIT_HUMAN', summary: 'unclear target', ambiguous: true, reason: 'ambiguous' };
      }
      return { stage: 'render', action: 'RUN_NEXT', summary: 'rework render', rework_target: 'render', autoChain: false, command: 'echo rework' };
    },
    async executeStep(step) {
      calls.push(step);
      if (step.type === 'confirm') {
        store.status = 'running';
        store.stage = 'done';
        return;
      }
      if (step.to) {
        store.stage = step.to;
        if (step.to === 'review') store.status = 'awaiting_human';
      }
    },
    mapErrorToCard(err) {
      if (/missing/i.test(err?.message ?? '')) return { card: 'missing-input', reason: err.message };
      return null;
    },
  };
}

function makeEngine(calls) {
  const registry = new AdapterRegistry();
  registry.register(makeLongpageAdapter(calls));
  return createWorkflowEngine({ registry, packageRoot, maxAutoSteps: 10, maxReworkLoops: 3 });
}

test('contract rejects non-object adapter', () => {
  assert.equal(validateWorkflowAdapter(null).ok, false);
  assert.equal(validateWorkflowAdapter('x').ok, false);
});

test('contract rejects bad id and missing methods', () => {
  const result = validateWorkflowAdapter({ id: 'Bad Slug!', detectState() {} });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.includes('id')));
  assert.ok(result.errors.some((e) => e.includes('planNext')));
});

test('contract accepts a complete adapter', () => {
  const result = validateWorkflowAdapter(makeLongpageAdapter([]));
  assert.equal(result.ok, true);
});

test('registry rejects duplicate registration', () => {
  const registry = createAdapterRegistry();
  registry.register(makeLongpageAdapter([]));
  assert.throws(() => registry.register(makeLongpageAdapter([])), /already registered/);
  assert.deepEqual(registry.list(), ['longpage']);
});

test('full lifecycle: start -> auto-chain -> WAIT_HUMAN -> confirm gate -> done', async () => {
  const calls = [];
  const engine = makeEngine(calls);

  const start = await engine.start({ workflow: 'longpage', runDir });
  assert.equal(start.action, 'RUN_NEXT');
  assert.equal(start.stage, 'collect');

  // next auto-chains collect + render, then stops at the human gate.
  const next = await engine.next({ workflow: 'longpage', runDir });
  assert.equal(next.action, 'WAIT_HUMAN');
  assert.equal(next.stage, 'review');
  assert.equal(calls.length, 2);

  // confirm without credentials must fail closed and never call executeStep.
  const before = calls.length;
  const bad = await engine.confirm({ workflow: 'longpage', runDir, confirmationText: 'auto', actualFingerprint: 'x'.repeat(64) });
  assert.equal(bad.action, 'BLOCKED');
  assert.equal(bad.read_doc, 'self-approve-blocked');
  assert.equal(calls.length, before);

  // Real confirmation with matching fingerprint passes and advances to done.
  const state = await engine.status({ workflow: 'longpage', runDir });
  const freshFp = fp('review:awaiting_human:0');
  const ok = await engine.confirm({
    workflow: 'longpage',
    runDir,
    confirmationText: 'Looks correct, please publish this page now.',
    actualFingerprint: freshFp,
  });
  assert.equal(ok.action, 'SHOW_CARD');
  assert.equal(ok.stage, 'done');
  assert.equal(calls.length, before + 1);
});

test('confirm rejects fingerprint drift', async () => {
  const calls = [];
  const engine = makeEngine(calls);
  await engine.next({ workflow: 'longpage', runDir });
  const drift = await engine.confirm({
    workflow: 'longpage',
    runDir,
    confirmationText: 'The rendered page matches the mock I reviewed this morning.',
    actualFingerprint: '0'.repeat(64),
  });
  assert.equal(drift.action, 'BLOCKED');
  assert.equal(drift.read_doc, 'fingerprint-drift');
  assert.equal(calls.filter((c) => c.type === 'confirm').length, 0);
});

test('rework returns explicit route and ambiguous maps to WAIT_HUMAN', async () => {
  const engine = makeEngine([]);
  const route = await engine.rework({ workflow: 'longpage', runDir, feedback: { target: 'render' } });
  assert.equal(route.action, 'RUN_NEXT');
  assert.equal(route.rework_target, 'render');

  const ambiguous = await engine.rework({ workflow: 'longpage', runDir, feedback: { target: 'unknown-stage' } });
  assert.equal(ambiguous.action, 'WAIT_HUMAN');
});

test('rework loop limit blocks beyond maxReworkLoops', async () => {
  const calls = [];
  const registry = new AdapterRegistry();
  const adapter = makeLongpageAdapter(calls);
  adapter.store.rework_count = 3;
  registry.register(adapter);
  const engine = createWorkflowEngine({ registry, packageRoot, maxReworkLoops: 3 });
  const out = await engine.rework({ workflow: 'longpage', runDir, feedback: {} });
  assert.equal(out.action, 'BLOCKED');
  assert.equal(out.read_doc, 'rework-loop-limit');
});

test('unknown workflow returns BLOCKED', async () => {
  const engine = makeEngine([]);
  for (const op of ['start', 'next', 'status', 'confirm', 'rework']) {
    const out = await engine[op]({ workflow: 'nope', runDir });
    assert.equal(out.action, 'BLOCKED', op);
    assert.match(out.reason, /unknown workflow/);
  }
});

test('adapter errors are mapped to BLOCKED with read_doc', async () => {
  const registry = new AdapterRegistry();
  const adapter = makeLongpageAdapter([]);
  adapter.detectState = async () => { throw new Error('missing manifest file'); };
  registry.register(adapter);
  const engine = createWorkflowEngine({ registry, packageRoot });
  const out = await engine.next({ workflow: 'longpage', runDir });
  assert.equal(out.action, 'BLOCKED');
  assert.equal(out.read_doc, 'missing-input');
});

test('invalid adapter output is normalized to BLOCKED', async () => {
  const registry = new AdapterRegistry();
  const adapter = makeLongpageAdapter([]);
  adapter.planNext = async () => ({ stage: 'collect', action: 'RUN_NEXT' }); // no summary
  registry.register(adapter);
  const engine = createWorkflowEngine({ registry, packageRoot });
  const out = await engine.next({ workflow: 'longpage', runDir });
  assert.equal(out.action, 'BLOCKED');
  assert.match(out.reason, /invalid adapter output/);
});