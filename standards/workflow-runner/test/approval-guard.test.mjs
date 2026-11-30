import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { verifyHumanConfirmation } from '../src/core/approval-guard.mjs';

const FINGERPRINT = createHash('sha256').update('state').digest('hex');

test('empty confirmation text is rejected', () => {
  const out = verifyHumanConfirmation({ confirmationText: '', expectedFingerprint: FINGERPRINT, actualFingerprint: FINGERPRINT });
  assert.equal(out.ok, false);
  assert.equal(out.read_doc, 'self-approve-blocked');
});

test('whitespace-only confirmation is rejected', () => {
  const out = verifyHumanConfirmation({ confirmationText: '   \n\t ', expectedFingerprint: FINGERPRINT, actualFingerprint: FINGERPRINT });
  assert.equal(out.ok, false);
});

test('self-approve placeholder phrases are rejected', () => {
  for (const text of ['auto', 'self-approved', 'approved by agent', 'skip', 'ok', 'yes', 'lgtm', 'I approve']) {
    const out = verifyHumanConfirmation({ confirmationText: text, expectedFingerprint: FINGERPRINT, actualFingerprint: FINGERPRINT });
    assert.equal(out.ok, false, `expected rejection for ${JSON.stringify(text)}`);
    assert.equal(out.read_doc, 'self-approve-blocked');
  }
});

test('missing fingerprint is rejected', () => {
  const out = verifyHumanConfirmation({ confirmationText: 'The layout matches the supplied design mock and I want it published.', expectedFingerprint: null, actualFingerprint: FINGERPRINT });
  assert.equal(out.ok, false);
  assert.equal(out.read_doc, 'fingerprint-drift');
});

test('non-sha256 fingerprint is rejected', () => {
  const out = verifyHumanConfirmation({ confirmationText: 'The layout matches the supplied design mock and I want it published.', expectedFingerprint: 'abc123', actualFingerprint: FINGERPRINT });
  assert.equal(out.ok, false);
  assert.equal(out.read_doc, 'fingerprint-drift');
});

test('fingerprint drift is rejected', () => {
  const other = createHash('sha256').update('other').digest('hex');
  const out = verifyHumanConfirmation({ confirmationText: 'The layout matches the supplied design mock and I want it published.', expectedFingerprint: FINGERPRINT, actualFingerprint: other });
  assert.equal(out.ok, false);
  assert.equal(out.read_doc, 'fingerprint-drift');
});

test('valid confirmation returns a credential for audit', () => {
  const text = 'The hero banner and CTA look right, publish it.';
  const out = verifyHumanConfirmation({ confirmationText: text, expectedFingerprint: FINGERPRINT, actualFingerprint: FINGERPRINT });
  assert.equal(out.ok, true);
  assert.equal(out.credential.confirmation_text, text);
  assert.equal(out.credential.fingerprint, FINGERPRINT);
});