const SELF_APPROVE_PATTERNS = [
  /\bauto\b/i,
  /\bself[-_ ]?approved\b/i,
  /\bapproved by (the )?(agent|bot|ai|assistant|model|llm)\b/i,
  /\bskip\b/i,
  /\bbypass\b/i,
  /\byolo\b/i,
  /\bforce\b/i,
  /\bok\b/i,
  /\bconfirm\b/i,
  /\bapproved\b/i,
  /yes/i,
  /go/i,
  /\ball good\b/i,
  /\blgtm\b/i,
  /\bcontinue\b/i,
  /\bproceed\b/i,
  /\blooks? (good|fine)\b/i,
  /\bship it\b/i,
  /\bno (issues?|problems?)\b/i,
  /\bI (confirm|approve|agree)\b/i,
  /\buser (confirmed|approved|agreed)\b/i,
  /\bhuman (confirmed|approved|agreed)\b/i,
];

const SHA256_RE = /^[0-9a-f]{64}$/;

function isMeaninglessConfirmation(text) {
  const trimmed = String(text).trim();
  if (!trimmed) return true;
  if (trimmed.length < 8) return true;
  return SELF_APPROVE_PATTERNS.some((pattern) => pattern.test(trimmed));
}

export function verifyHumanConfirmation({ confirmationText, expectedFingerprint, actualFingerprint }) {
  const problems = [];

  if (!isMeaninglessConfirmation(confirmationText)) {
    // ok
  } else {
    problems.push('confirmation_text_missing_or_weak');
  }

  const expectedOk = typeof expectedFingerprint === 'string' && SHA256_RE.test(expectedFingerprint);
  const actualOk = typeof actualFingerprint === 'string' && SHA256_RE.test(actualFingerprint);
  if (!expectedOk || !actualOk) {
    problems.push('fingerprint_missing_or_invalid');
  } else if (expectedFingerprint !== actualFingerprint) {
    problems.push('fingerprint_drift');
  }

  if (problems.length) {
    const card = problems.includes('confirmation_text_missing_or_weak')
      ? 'self-approve-blocked'
      : 'fingerprint-drift';
    return {
      ok: false,
      problems,
      read_doc: card,
      reason: 'human confirmation gate failed',
    };
  }

  return {
    ok: true,
    credential: {
      confirmation_text: String(confirmationText).trim(),
      fingerprint: actualFingerprint,
    },
  };
}