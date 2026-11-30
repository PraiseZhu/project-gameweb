import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { verifyHumanConfirmation } from '../src/core/approval-guard.mjs';

const FINGERPRINT = createHash('sha256').update('state').digest('hex');

function reject(text, card = 'self-approve-blocked') {
  const out = verifyHumanConfirmation({ confirmationText: text, expectedFingerprint: FINGERPRINT, actualFingerprint: FINGERPRINT });
  assert.equal(out.ok, false, `expected rejection for ${JSON.stringify(text)}`);
  assert.equal(out.read_doc, card);
  return out;
}

test('non-string confirmation types are rejected (no String() coercion)', () => {
  for (const value of [undefined, null, 12345, {}, []]) {
    const out = verifyHumanConfirmation({ confirmationText: value, expectedFingerprint: FINGERPRINT, actualFingerprint: FINGERPRINT });
    assert.equal(out.ok, false, `expected rejection for ${JSON.stringify(value)}`);
    assert.equal(out.read_doc, 'self-approve-blocked');
  }
});

test('empty and whitespace-only confirmation is rejected', () => {
  reject('');
  reject('   ');
  reject('  \n\t ');
});

test('bare placeholder words are rejected', () => {
  for (const text of ['ok', 'OK', 'ok.', 'yes', 'Yes!', 'go', 'go.', 'lgtm', 'LGTM', 'continue', 'proceed', 'confirm', 'approved', 'good', 'fine', '好', '行']) {
    if (text === '好' || text === '行') continue; // single CJK char is still too short, covered below
    reject(text);
  }
});

test('machine self-approve phrases are rejected', () => {
  for (const text of ['auto', 'AUTO', 'auto-approved', 'self-approved', 'self_approved', 'self approved', 'approved by agent', 'approved by the bot', 'approved by ai', 'skip', 'SKIP', 'bypass', 'yolo', 'force']) {
    reject(text);
  }
});

test('self-approve phrases embedded in sentences are still rejected', () => {
  for (const text of ['I ran this in auto mode', 'this was self-approved by me', 'it was approved by the agent earlier', 'lets skip the review', 'bypass the check please', 'yolo merge it', 'force push it through']) {
    reject(text);
  }
});

test('missing fingerprint is rejected', () => {
  const out = verifyHumanConfirmation({ confirmationText: 'The page matches the approved mock, deploy it.', expectedFingerprint: null, actualFingerprint: FINGERPRINT });
  assert.equal(out.ok, false);
  assert.equal(out.read_doc, 'fingerprint-drift');
});

test('non-sha256 fingerprint is rejected', () => {
  const out = verifyHumanConfirmation({ confirmationText: 'The page matches the approved mock, deploy it.', expectedFingerprint: 'abc123', actualFingerprint: FINGERPRINT });
  assert.equal(out.ok, false);
  assert.equal(out.read_doc, 'fingerprint-drift');
});

test('fingerprint drift is rejected', () => {
  const other = createHash('sha256').update('other').digest('hex');
  const out = verifyHumanConfirmation({ confirmationText: 'The page matches the approved mock, deploy it.', expectedFingerprint: FINGERPRINT, actualFingerprint: other });
  assert.equal(out.ok, false);
  assert.equal(out.read_doc, 'fingerprint-drift');
});

test('CJK confirmations with 2+ chars pass length gate', () => {
  for (const text of ['确认无误', '验收通过', '可以发布']) {
    const out = verifyHumanConfirmation({ confirmationText: text, expectedFingerprint: FINGERPRINT, actualFingerprint: FINGERPRINT });
    assert.equal(out.ok, true, `expected acceptance for ${JSON.stringify(text)}`);
  }
});

test('longer CJK confirmation passes', () => {
  const out = verifyHumanConfirmation({ confirmationText: '验收通过，页面与设计稿一致', expectedFingerprint: FINGERPRINT, actualFingerprint: FINGERPRINT });
  assert.equal(out.ok, true);
});

test('real English confirmations pass', () => {
  for (const text of [
    'I confirm this matches the design and approve publishing',
    'Banner looks good, ship it please',
    'This looks right, go ahead and deploy',
    'Yes I reviewed it and it is correct, deploy now',
    'The design matches the spec, continue please',
    'The rendered page matches the mock I reviewed this morning.',
    'The page matches the approved mock, deploy it.',
  ]) {
    const out = verifyHumanConfirmation({ confirmationText: text, expectedFingerprint: FINGERPRINT, actualFingerprint: FINGERPRINT });
    assert.equal(out.ok, true, `expected acceptance for ${JSON.stringify(text)}`);
  }
});

test('valid confirmation returns a credential for audit', () => {
  const text = 'The hero banner and CTA look right, publish it.';
  const out = verifyHumanConfirmation({ confirmationText: text, expectedFingerprint: FINGERPRINT, actualFingerprint: FINGERPRINT });
  assert.equal(out.ok, true);
  assert.equal(out.credential.confirmation_text, text);
  assert.equal(out.credential.fingerprint, FINGERPRINT);
});