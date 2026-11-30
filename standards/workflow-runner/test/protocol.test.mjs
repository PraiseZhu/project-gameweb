import test from 'node:test';
import assert from 'node:assert/strict';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ACTIONS, SCHEMA_VERSION, createNextAction, validateNextAction } from '../src/core/protocol.mjs';
import { resolveCard } from '../src/core/cards.mjs';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function validPayload() {
  return createNextAction({
    workflow: 'demo',
    run_dir: '/tmp/run',
    stage: 'build',
    action: 'RUN_NEXT',
    summary: 'run the next step',
    command: 'npm run build',
  });
}

test('SCHEMA_VERSION is workflow-next/v1', () => {
  assert.equal(SCHEMA_VERSION, 'workflow-next/v1');
});

test('ACTIONS has exactly the 4 expected values', () => {
  assert.deepEqual([...ACTIONS], ['RUN_NEXT', 'SHOW_CARD', 'WAIT_HUMAN', 'BLOCKED']);
  assert.ok(Object.isFrozen(ACTIONS));
});

test('createNextAction fills all 12 fields', () => {
  const out = createNextAction({ workflow: 'demo' });
  assert.equal(out.schema, SCHEMA_VERSION);
  assert.equal(out.workflow, 'demo');
  for (const key of ['run_dir', 'stage', 'action', 'summary', 'command', 'card_spec', 'preview_url', 'rework_target', 'read_doc', 'reason']) {
    assert.ok(key in out, `missing field ${key}`);
  }
  assert.equal(Object.keys(out).length, 12);
});

test('valid RUN_NEXT payload passes validation', () => {
  const result = validateNextAction(validPayload(), { packageRoot });
  assert.equal(result.ok, true);
  assert.deepEqual(result.errors, []);
});

test('invalid action is rejected', () => {
  const payload = validPayload();
  payload.action = 'DO_THINGS';
  const result = validateNextAction(payload, { packageRoot });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.includes('action')));
});

test('missing required fields are rejected', () => {
  const result = validateNextAction({ schema: SCHEMA_VERSION }, { packageRoot });
  assert.equal(result.ok, false);
  assert.ok(result.errors.length >= 4);
});

test('extra unknown fields are rejected', () => {
  const payload = validPayload();
  payload.extra_stuff = 'x';
  const result = validateNextAction(payload, { packageRoot });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.includes('unknown field')));
});

test('read_doc accepts a real card name', () => {
  const payload = validPayload();
  payload.read_doc = 'missing-input';
  const result = validateNextAction(payload, { packageRoot });
  assert.equal(result.ok, true);
});

test('read_doc rejects path traversal', () => {
  for (const doc of ['../README', '..', 'a/b', 'docs/cards/missing-input', '/etc/passwd', 'C:\\\\x', 'missing_input!', '']) {
    const payload = validPayload();
    payload.read_doc = doc;
    const result = validateNextAction(payload, { packageRoot });
    assert.equal(result.ok, false, `expected rejection for ${JSON.stringify(doc)}`);
  }
});

test('read_doc rejects nonexistent card', () => {
  const payload = validPayload();
  payload.read_doc = 'no-such-card';
  const result = validateNextAction(payload, { packageRoot });
  assert.equal(result.ok, false);
});

test('resolveCard returns docs/cards path for valid name', () => {
  const result = resolveCard('self-approve-blocked', { packageRoot });
  assert.equal(result.ok, true);
  assert.equal(result.path, 'docs/cards/self-approve-blocked.md');
});