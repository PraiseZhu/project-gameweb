import { existsSync, realpathSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';

const CARD_NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

function normalizeSlashes(value) {
  return String(value).replaceAll('\\', '/');
}

export function cardsDir(packageRoot) {
  return join(packageRoot, 'docs', 'cards');
}

// Returns { ok, path?, cardPath?, reason? }.
export function resolveCard(readDoc, { packageRoot }) {
  if (typeof readDoc !== 'string' || !readDoc.trim()) {
    return { ok: false, reason: 'read_doc must be a non-empty string' };
  }
  const raw = readDoc.trim();
  const bad =
    raw.includes('\\') ||
    raw.startsWith('/') ||
    /^[a-zA-Z]:/.test(raw) ||
    raw.includes('..') ||
    raw.includes('/');
  if (bad) {
    return { ok: false, reason: 'read_doc must be a plain card name without path segments' };
  }
  if (!CARD_NAME_RE.test(raw)) {
    return { ok: false, reason: 'read_doc must be a lowercase slug like missing-input' };
  }
  const dir = cardsDir(packageRoot);
  const abs = join(dir, `${raw}.md`);
  if (!existsSync(abs) || !statSync(abs).isFile()) {
    return { ok: false, reason: `card not found: ${raw}` };
  }
  try {
    const realDir = normalizeSlashes(realpathSync(dir));
    const realFile = normalizeSlashes(realpathSync(abs));
    if (realFile !== `${realDir}/${basename(realFile)}`) {
      return { ok: false, reason: 'card escapes docs/cards/' };
    }
  } catch {
    return { ok: false, reason: 'cannot resolve card realpath' };
  }
  return { ok: true, path: `docs/cards/${raw}.md`, cardPath: abs };
}

export function assertCard(readDoc, opts) {
  const result = resolveCard(readDoc, opts);
  if (!result.ok) {
    const err = new Error(result.reason);
    err.code = 'CARD_INVALID';
    throw err;
  }
  return result;
}