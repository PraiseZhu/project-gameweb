import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

function canonicalize(v){if(Array.isArray(v))return v.map(canonicalize);if(v&&typeof v==='object'){const o={};for(const k of Object.keys(v).sort()){if(v[k]===undefined)continue;o[k]=canonicalize(v[k])}return o}return v}
const canonicalJsonInner=(v)=>JSON.stringify(canonicalize(v));
const sha256Hex = (v) => createHash('sha256').update(typeof v === 'string' ? v : canonicalJsonInner(v),'utf8').digest('hex');
const digest = () => createHash('sha256').update(String(Math.random())).digest('hex');

export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

export function stageRecord({ stage, round = 1, kind, version, path = 'manifest.json', result = 'pass', inputs = [], problems = [], tools = [], devTodo = [] }) {
  const body = { stage, round, inputs, output: { kind, version: version ?? digest(), path, digest: digest() }, result, problems, tools, devTodo };
  return { ...body, version: sha256Hex(body) };
}

export function writeJson(path, value) {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, JSON.stringify(value, null, 2) + '\n');
}

export function scopeRecord({ languages = ['cn'], baseLanguage = 'cn', fileKey = 'fk123', nodeId = '1:2', fileVersion = 'v1', platform = 'pc', link = 'https://figma.com/design/x?node-id=1-2' } = {}) {
  const content = { link, fileKey, nodeId, fileVersion, languages, baseLanguage, platform };
  const scopeVersion = sha256Hex(content);
  const record = { ...content, scopeVersion, confirmedAt: '2026-01-01T00:00:00Z', confirmQuote: 'ok', confirmSource: 'test' };
  return { ...record, recordDigest: sha256Hex(record) };
}

export function stageARecord(scopeVersion) {
  return stageRecord({ stage: 'A', kind: 'scope', version: scopeVersion, path: 'scope.v1.json' });
}

export function makeRunDir() {
  return mkdtempSync(join(tmpdir(), 'op-run-'));
}

// Build a minimal valid runDir advanced to a target stage.
export function buildRunDir({ stopAt = 'empty', multilang = false } = {}) {
  const runDir = makeRunDir();
  const langs = multilang ? ['cn', 'en'] : ['cn'];
  const scope = scopeRecord({ languages: langs });
  const runId = 'test-run';
  writeJson(join(runDir, 'run.json'), { fileKey: scope.fileKey, nodeId: scope.nodeId, branchKey: null, createdAt: '2026-01-01T00:00:00Z', runId });
  if (stopAt === 'empty') return { runDir, runId, scope };

  writeJson(join(runDir, 'scope.v1.json'), scope);
  if (stopAt === 'A-scope') return { runDir, runId, scope };

  const a = stageARecord(scope.scopeVersion);
  writeJson(join(runDir, `stage-A-${a.version}.json`), a);
  if (stopAt === 'A') return { runDir, runId, scope, a };

  mkdirSync(join(runDir, 'b1.r1'), { recursive: true });
  const b1 = stageRecord({ stage: 'B', kind: 'b-extract', path: join(runDir, 'b1.r1', 'b-extract.json') });
  writeJson(join(runDir, 'b1.r1', 'b-extract.json'), { version: b1.output.version, recordDigest: digest() });
  writeJson(join(runDir, `stage-B-${b1.version}.json`), b1);
  if (stopAt === 'B1') return { runDir, runId, scope, a, b1 };

  mkdirSync(join(runDir, 'b2.r1'), { recursive: true });
  const b2Result = stopAt === 'B2-need' ? 'needs-input' : 'pass';
  const b2 = stageRecord({ stage: 'B', round: 2, kind: 'b-supplement', path: join(runDir, 'b2.r1', 'b-supplement.json'), result: b2Result });
  writeJson(join(runDir, 'b2.r1', 'b-supplement.json'), { version: b2.output.version, recordDigest: digest(), questions: [] });
  if (b2Result === 'needs-input') writeJson(join(runDir, 'b2.r1', 'questions.json'), [{ id: 'q-001', text: 'pick one' }]);
  writeJson(join(runDir, `stage-B-${b2.version}.json`), b2);
  if (stopAt === 'B2-need' || stopAt === 'B2') return { runDir, runId, scope, a, b1, b2 };

  mkdirSync(join(runDir, 'b3.r1'), { recursive: true });
  const b3 = stageRecord({ stage: 'B', kind: 'b-handoff', path: 'manifest.json' });
  writeJson(join(runDir, 'b3.r1', 'manifest.json'), { version: b3.output.version });
  writeJson(join(runDir, 'b3.r1', 'stage-record.json'), b3);
  if (stopAt === 'B3') return { runDir, runId, scope, a, b1, b2, b3 };

  mkdirSync(join(runDir, 'c1.r1'), { recursive: true });
  const c1 = stageRecord({ stage: 'C', kind: 'c-assets', path: 'assets-manifest.json' });
  writeJson(join(runDir, 'c1.r1', 'assets-manifest.json'), { version: c1.output.version });
  writeJson(join(runDir, 'c1.r1', 'stage-record.json'), c1);
  if (stopAt === 'C1') return { runDir, runId, scope, a, b1, b2, b3, c1 };

  mkdirSync(join(runDir, 'c2.r1'), { recursive: true });
  const c2 = stageRecord({ stage: 'C', kind: 'c-page-generate', path: 'c2-build-meta.json' });
  writeJson(join(runDir, 'c2.r1', 'c2-build-meta.json'), { version: c2.output.version });
  writeJson(join(runDir, 'c2.r1', 'stage-record.json'), c2);
  if (stopAt === 'C2') return { runDir, runId, scope, a, b1, b2, b3, c1, c2 };

  mkdirSync(join(runDir, 'c3-check-abc'), { recursive: true });
  const c3 = stageRecord({ stage: 'C', kind: 'c-single-page', path: 'check-report.json' });
  writeJson(join(runDir, 'c3-check-abc', 'check-report.json'), { version: c3.output.version });
  writeJson(join(runDir, 'c3-check-abc', 'stage-record.json'), c3);
  if (stopAt === 'C3') return { runDir, runId, scope, a, b1, b2, b3, c1, c2, c3 };

  const dDir = `${runDir}.confirm-d`;
  mkdirSync(dDir, { recursive: true });
  const dFp = digest();
  const d = stageRecord({ stage: 'D', kind: 'd-design-approved', path: 'design-approved.json' });
  writeJson(join(dDir, 'design-approved.json'), { schema: 'onepage-d-design-approved/v1', fingerprint: dFp, version: d.output.version });
  writeJson(join(dDir, 'stage-record.json'), d);
  if (stopAt === 'D') return { runDir, runId, scope, a, b1, b2, b3, c1, c2, c3, d, dFingerprint: dFp };

  let e = null;
  if (multilang) {
    const eDir = `${runDir}.e`;
    mkdirSync(join(eDir, 'e.r1'), { recursive: true });
    e = stageRecord({ stage: 'E', kind: 'e-multilang', path: 'e-manifest.json' });
    writeJson(join(eDir, 'e.r1', 'e-manifest.json'), { version: e.output.version });
    writeJson(join(eDir, 'e.r1', 'stage-record.json'), e);
  }
  if (stopAt === 'E') return { runDir, runId, scope, a, b1, b2, b3, c1, c2, c3, d, e, dFingerprint: dFp };

  let f = null, fFp = null;
  if (multilang) {
    const fDir = `${runDir}.confirm-f`;
    mkdirSync(fDir, { recursive: true });
    fFp = digest();
    f = stageRecord({ stage: 'F', kind: 'f-design-approved', path: 'f-design-approved.json' });
    writeJson(join(fDir, 'f-design-approved.json'), { schema: 'onepage-f-design-approved/v1', fingerprint: fFp, version: f.output.version });
    writeJson(join(fDir, 'stage-record.json'), f);
  }
  if (stopAt === 'F') return { runDir, runId, scope, a, b1, b2, b3, c1, c2, c3, d, e, f, dFingerprint: dFp, fFingerprint: fFp };

  mkdirSync(join(runDir, 'xdsite-deploy.r1'), { recursive: true });
  const srcFp = digest();
  writeJson(join(runDir, 'xdsite-deploy.r1', 'xdsite-manifest.json'), { schema: 'onepage-xdsite-preview/v1', round: 1, fingerprint: srcFp, files: {} });
  if (stopAt === 'xdsite') return { runDir, runId, scope, a, b1, b2, b3, c1, c2, c3, d, e, f, dFingerprint: dFp, fFingerprint: fFp, xdsiteSourceFp: srcFp };

  const xaDir = `${runDir}.confirm-xdsite`;
  mkdirSync(xaDir, { recursive: true });
  const xaFp = digest();
  const xa = stageRecord({ stage: 'xdsite', kind: 'xdsite-stakeholder-approved', path: 'xdsite-stakeholder-approved.json' });
  writeJson(join(xaDir, 'xdsite-stakeholder-approved.json'), { schema: 'onepage-xdsite-stakeholder-approved/v1', fingerprint: xaFp, version: xa.output.version });
  writeJson(join(xaDir, 'stage-record.json'), xa);
  if (stopAt === 'xdsite-approved') return { runDir, runId, scope, a, b1, b2, b3, c1, c2, c3, d, e, f, xa, dFingerprint: dFp, fFingerprint: fFp };

  mkdirSync(join(runDir, 'g-package.r1'), { recursive: true });
  const g = stageRecord({ stage: 'G', kind: 'g-package', path: 'g-report.json' });
  writeJson(join(runDir, 'g-package.r1', 'g-report.json'), { version: g.output.version });
  writeJson(join(runDir, 'g-package.r1', 'stage-record.json'), g);
  if (stopAt === 'G') return { runDir, runId, scope, a, b1, b2, b3, c1, c2, c3, d, e, f, xa, g };

  return { runDir, runId, scope, a, b1, b2, b3, c1, c2, c3, d, e, f, xa, g };
}
