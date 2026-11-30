const SELF_APPROVE_PATTERNS = [
  /\bauto\b/i,
  /\bself[-_ ]?approved\b/i,
  /\bapproved by (the )?(agent|bot|ai|assistant|model|llm)\b/i,
  /\bbypass\b/i,
  /\bskip\b/i,
  /\byolo\b/i,
  /\bforce\b/i,
];

const BARE_WORD_RE = /^\s*(ok|yes|go|lgtm|continue|proceed|confirm|approved|good|fine)\s*[.!。！]?\s*$/i;
const SHA256_RE = /^[0-9a-f]{64}$/;
const CJK_RE = /[一-鿿]/g;

function isMeaninglessConfirmation(text) {
  if (typeof text !== 'string') return true;
  const trimmed = text.trim();
  if (!trimmed) return true;
  if (BARE_WORD_RE.test(trimmed)) return true;
  if (SELF_APPROVE_PATTERNS.some((pattern) => pattern.test(trimmed))) return true;
  const cjkCount = (trimmed.match(CJK_RE) ?? []).length;
  if (cjkCount >= 2) return false;
  return trimmed.length < 8;
}

export function verifyHumanConfirmation({ confirmationText, expectedFingerprint, actualFingerprint }) {
  const problems = [];

  if (isMeaninglessConfirmation(confirmationText)) {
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
      confirmation_text: confirmationText.trim(),
      fingerprint: actualFingerprint,
    },
  };
}