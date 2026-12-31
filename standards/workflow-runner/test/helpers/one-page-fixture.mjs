import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';

function canonicalize(v){if(Array.isArray(v))return v.map(canonicalize);if(v&&typeof v==='object'){const o={};for(const k of Object.keys(v).sort()){if(v[k]===undefined)continue;o[k]=canonicalize(v[k])}return o}return v}
const canonicalJsonInner=(v)=>JSON.stringify(canonicalize(v));
const sha256Hex = (v) => createHash('sha256').update(typeof v === 'string' ? v : canonicalJsonInner(v),'utf8').digest('hex');
const byteDigest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const digest = () => createHash('sha256').update(String(Math.random())).digest('hex');

export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalJson(value[k])).join(',') + '}';
}

export function stageRecord({ stage, round = 1, kind, version, path = 'manifest.json', result = 'pass', inputs = [], problems = [], tools = [], devTodo = [] }) {
  const body = { stage, round, inputs, output: { kind, version: version ?? digest(), path, digest: digest() }, result, problems, tools, devTodo };
  return { ...body, version: sha256Hex(body) };
}

export function writeJson(path, value) {
  mkdirSync(resolve(path, '..'), { recursive: true });
  writeFileSync(path, JSON.stringify(value, null, 2) + '\n');
}

export function writeBytes(path, bytes) {
  mkdirSync(resolve(path, '..'), { recursive: true });
  writeFileSync(path, bytes);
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

// Real c:generate writes c2.rN/c2-build-meta.json holding a files map of
// 'page/<rel>' -> { bytes, sha256 }, plus the page payload under c2.rN/page/.
const PAGE_FILES = {
  'page/cn.html': '<html>cn</html>',
  'page/en.html': '<html>en</html>',
  'page/css/styles.css': 'body{}',
  'page/css/mobile.css': 'body{}',
  'page/css/locales.css': '',
  'page/js/config.js': 'x',
  'page/js/main.js': 'x',
  'page/README.md': 'x',
  'page/assets-manifest.json': '{}',
};
function pageFileMap(extra = {}) {
  const files = {};
  for (const [path, text] of Object.entries({ ...PAGE_FILES, ...extra })) {
    const bytes = Buffer.from(text, 'utf8');
    files[path] = { bytes: bytes.length, sha256: byteDigest(bytes) };
  }
  return files;
}
function writePagePack(dir, extra = {}) {
  for (const [path, text] of Object.entries({ ...PAGE_FILES, ...extra })) {
    writeBytes(join(dir, path), Buffer.from(text, 'utf8'));
  }
}

// Acceptance fingerprint replicates the real d-proof.mjs binding:
// sha256Hex({pageVersion,checkVersion,scopeVersion,checkDigest,stageVersion,
//   stage:'C3'|'C4',language,files})
export function dFingerprint({ c2, check, scope, stage = 'C3', pageVersion, files }) {
  return sha256Hex({
    pageVersion: pageVersion ?? c2.output.version,
    checkVersion: check.output.version,
    scopeVersion: scope.scopeVersion,
    checkDigest: check.output.digest,
    stageVersion: check.version,
    stage,
    language: scope.baseLanguage,
    files: files ?? pageFileMap(),
  });
}
export { pageFileMap, writePagePack, sha256Hex, byteDigest, PAGE_FILES };

// f-proof.mjs binding: sha256Hex({scopeVersion,languages,d,e,files,browserRule})
export function fFingerprint({ e, scope, d, files, browserRule = 'onepage-e-browser/v1' }) {
  // e-check.mjs inputs[0] shape: {kind,version,digest,scopeVersion}
  return sha256Hex({
    scopeVersion: scope.scopeVersion,
    languages: [scope.baseLanguage, ...scope.languages.filter(lang => lang !== scope.baseLanguage)],
    d: { kind: 'd-design-approved', version: d.output.version, digest: d.output.digest, scopeVersion: scope.scopeVersion },
    e: { kind: 'e-multilang', version: e.manifestVersion, digest: e.output.digest, scopeVersion: scope.scopeVersion },
    files,
    browserRule,
  });
}

// xdsite source fingerprint replicates inspectSiteSource binding:
// sha256Hex({project,approval,d,c,pageVersion,languages,files})
export function xdsiteFingerprint({ scope, d, pageVersion, files }) {
  return sha256Hex({
    project: scope.fileKey + ':' + scope.nodeId,
    approval: { kind: 'd-design-approved', version: d.output.version, digest: d.output.digest, scopeVersion: scope.scopeVersion },
    d: { kind: 'd-design-approved', version: d.output.version, digest: d.output.digest, scopeVersion: scope.scopeVersion },
    c: '0'.repeat(64),
    pageVersion,
    languages: scope.languages,
    files,
  });
}

// Build a minimal valid runDir advanced to a target stage, matching the REAL
// on-disk layout of standards/one-page:
//   runDir/{run.json, scope.vN.json, stage-A-*.json, stage-B-*.json,
//           b1.rN/, b2.rN/, b3.rN/, c1.rN/, c2.rN/, c4.rN/{check,build},
//           c3-check-*/stage-record.json}
//   runDir.e/e.rN/{e-manifest.json,stage-record.json}
//   runDir.xdsite/xdsite-deploy.rN/xdsite-manifest.json
//   runDir.g/g-package.rN/{g-report.json,stage-record.json}
//   runDir.confirm-{d,f,xdsite}[.rN]/{<manifest>,stage-record.json,confirmation.json}
export function buildRunDir({ stopAt = 'empty', multilang = false, baseLanguage = 'cn' } = {}) {
  const runDir = makeRunDir();
  const langs = multilang ? ['cn', 'en'] : ['cn'];
  const scope = scopeRecord({ languages: langs, baseLanguage });
  const runId = 'test-run';
  writeJson(join(runDir, 'run.json'), { fileKey: scope.fileKey, nodeId: scope.nodeId, branchKey: null, createdAt: '2026-01-01T00:00:00Z', runId });
  const ctx = { runDir, runId, scope };
  if (stopAt === 'empty') return ctx;

  writeJson(join(runDir, 'scope.v1.json'), scope);
  if (stopAt === 'A-scope') return ctx;

  const a = stageARecord(scope.scopeVersion);
  writeJson(join(runDir, `stage-A-${a.version}.json`), a);
  ctx.a = a;
  if (stopAt === 'A') return ctx;

  mkdirSync(join(runDir, 'b1.r1'), { recursive: true });
  const b1 = stageRecord({ stage: 'B', kind: 'b-extract', path: join(runDir, 'b1.r1', 'b-extract.json') });
  writeJson(join(runDir, 'b1.r1', 'b-extract.json'), { version: b1.output.version, recordDigest: digest() });
  writeJson(join(runDir, `stage-B-${b1.version}.json`), b1);
  ctx.b1 = b1;
  if (stopAt === 'B1') return ctx;

  mkdirSync(join(runDir, 'b2.r1'), { recursive: true });
  const b2Result = stopAt === 'B2-need' ? 'needs-input' : 'pass';
  const b2 = stageRecord({ stage: 'B', round: 2, kind: 'b-supplement', path: join(runDir, 'b2.r1', 'b-supplement.json'), result: b2Result });
  writeJson(join(runDir, 'b2.r1', 'b-supplement.json'), { version: b2.output.version, recordDigest: digest(), questions: [] });
  if (b2Result === 'needs-input') writeJson(join(runDir, 'b2.r1', 'questions.json'), [{ id: 'q-001', text: 'pick one' }]);
  writeJson(join(runDir, `stage-B-${b2.version}.json`), b2);
  ctx.b2 = b2;
  if (stopAt === 'B2-need' || stopAt === 'B2') return ctx;

  mkdirSync(join(runDir, 'b3.r1'), { recursive: true });
  const b3 = stageRecord({ stage: 'B', kind: 'b-handoff', path: 'manifest.json' });
  writeJson(join(runDir, 'b3.r1', 'manifest.json'), { version: b3.output.version, scope: { fileKey: scope.fileKey, nodeId: scope.nodeId, baseLanguage: scope.baseLanguage, languages: langs }, ends: ['pc'] });
  writeJson(join(runDir, 'b3.r1', 'stage-record.json'), b3);
  ctx.b3 = b3;
  if (stopAt === 'B3') return ctx;

  mkdirSync(join(runDir, 'c1.r1'), { recursive: true });
  const c1 = stageRecord({ stage: 'C', kind: 'c-assets', path: 'assets-manifest.json' });
  writeJson(join(runDir, 'c1.r1', 'assets-manifest.json'), { version: c1.output.version, baseLanguage: scope.baseLanguage });
  writeJson(join(runDir, 'c1.r1', 'stage-record.json'), c1);
  ctx.c1 = c1;
  if (stopAt === 'C1') return ctx;

  mkdirSync(join(runDir, 'c2.r1'), { recursive: true });
  const c2 = stageRecord({ stage: 'C', kind: 'c-page-generate', path: 'c2-build-meta.json' });
  const c2Files = pageFileMap();
  writeJson(join(runDir, 'c2.r1', 'c2-build-meta.json'), { schema: 'onepage-c-page/v1', baseLanguage: scope.baseLanguage, scopeVersion: scope.scopeVersion, version: c2.output.version, files: c2Files });
  writePagePack(join(runDir, 'c2.r1'));
  writeJson(join(runDir, 'c2.r1', 'stage-record.json'), c2);
  ctx.c2 = c2;
  if (stopAt === 'C2') return ctx;

  mkdirSync(join(runDir, 'c3-check-abc'), { recursive: true });
  const c3 = stageRecord({ stage: 'C', kind: 'c-single-page', path: 'check-report.json' });
  writeJson(join(runDir, 'c3-check-abc', 'check-report.json'), { version: c3.output.version });
  writeJson(join(runDir, 'c3-check-abc', 'stage-record.json'), c3);
  ctx.c3 = c3;
  ctx.check = c3;
  ctx.checkStage = 'C3';
  if (stopAt === 'C3') return ctx;

  // Optional C4 patch round: c4.rN/{check,build}
  mkdirSync(join(runDir, 'c4.r1', 'check'), { recursive: true });
  mkdirSync(join(runDir, 'c4.r1', 'build'), { recursive: true });
  const c4 = stageRecord({ stage: 'C', kind: 'c-single-page', path: 'check-report.json' });
  writeJson(join(runDir, 'c4.r1', 'check', 'check-report.json'), { version: c4.output.version });
  writeJson(join(runDir, 'c4.r1', 'check', 'stage-record.json'), c4);
  // A real C4 patch recomputes page.version and the files map; use a DISTINCT
  // patched version/files so tests can prove the patched binding is used.
  const patchedFiles = pageFileMap({ 'page/cn.html': '<html>cn patched</html>' });
  const patchedPageVersion = sha256Hex({ patched: true, seed: digest() });
  writeJson(join(runDir, 'c4.r1', 'build', 'c2-build-meta.json'), { schema: 'onepage-c-page/v1', baseLanguage: scope.baseLanguage, scopeVersion: scope.scopeVersion, version: patchedPageVersion, files: patchedFiles, c4: { deltaDigest: digest() } });
  writePagePack(join(runDir, 'c4.r1', 'build'), { 'page/cn.html': '<html>cn patched</html>' });
  ctx.c4 = c4;
  ctx.check = c4;
  ctx.checkStage = 'C4';
  ctx.patchedPageVersion = patchedPageVersion;
  ctx.patchedFiles = patchedFiles;
  if (stopAt === 'C4') return ctx;

  // D approval: <runDir>.confirm-d/design-approved.json + stage-record.json
  const dDir = runDir + '.confirm-d';
  mkdirSync(dDir, { recursive: true });
  const d = stageRecord({ stage: 'D', kind: 'd-design-approved', path: 'design-approved.json' });
  const dFp = dFingerprint({ c2, check: ctx.check, scope, stage: ctx.checkStage, pageVersion: ctx.patchedPageVersion, files: ctx.patchedFiles });
  const dBody = { schema: 'onepage-d-design-approved/v1', binding: {}, fingerprint: dFp, confirmation: {}, confirmationSha256: digest() };
  writeJson(join(dDir, 'design-approved.json'), { ...dBody, version: sha256Hex(dBody) });
  writeJson(join(dDir, 'confirmation.json'), { schema: 'onepage-d-dialogue-confirmation/v1', designer: 'user', basis: 'ok', fingerprint: dFp });
  writeJson(join(dDir, 'stage-record.json'), d);
  ctx.d = d;
  ctx.dFingerprint = dFp;
  if (stopAt === 'D') return ctx;

  let e = null;
  if (multilang) {
    const eDir = runDir + '.e';
    mkdirSync(join(eDir, 'e.r1'), { recursive: true });
    const eFiles = Object.fromEntries(Object.entries(pageFileMap()).filter(([p]) => p.startsWith('page/')));
    const eManifestVersion = digest();
    e = stageRecord({ stage: 'E', kind: 'e-multilang', path: 'e-manifest.json', version: eManifestVersion });
    writeJson(join(eDir, 'e.r1', 'e-manifest.json'), { schema: 'onepage-e-multilang/v1', scopeVersion: scope.scopeVersion, baseLanguage: scope.baseLanguage, targets: langs.filter((l) => l !== scope.baseLanguage), version: eManifestVersion, files: eFiles, inputs: [] });
    writeJson(join(eDir, 'e.r1', 'browser-screenshots.json'), { rule: 'onepage-e-browser/v1', reportSha256: digest(), screenshots: [] });
    writeJson(join(eDir, 'e.r1', 'stage-record.json'), e);
    e.manifestVersion = eManifestVersion;
    ctx.e = e;
  }
  if (stopAt === 'E') return ctx;

  let f = null, fFp = null;
  if (multilang) {
    const fDir = runDir + '.confirm-f';
    mkdirSync(fDir, { recursive: true });
    f = stageRecord({ stage: 'F', kind: 'f-design-approved', path: 'f-design-approved.json' });
    const eFiles = Object.fromEntries(Object.entries(pageFileMap()).filter(([p]) => p.startsWith('page/')));
    fFp = fFingerprint({ e, scope, d, files: eFiles });
    const fBody = { schema: 'onepage-f-design-approved/v1', fingerprint: fFp, binding: {}, confirmation: {}, confirmationSha256: digest() };
    writeJson(join(fDir, 'f-design-approved.json'), { ...fBody, version: sha256Hex(fBody) });
    writeJson(join(fDir, 'confirmation.json'), { schema: 'onepage-f-dialogue-confirmation/v1', designer: 'user', basis: 'ok', fingerprint: fFp, languages: langs });
    writeJson(join(fDir, 'stage-record.json'), f);
  }
  ctx.f = f;
  ctx.fFingerprint = fFp;
  if (stopAt === 'F') return ctx;

  // xdsite build: <runDir>.xdsite/xdsite-deploy.r1/xdsite-manifest.json
  const xRoot = runDir + '.xdsite';
  mkdirSync(join(xRoot, 'xdsite-deploy.r1'), { recursive: true });
  const srcFp = xdsiteFingerprint({ scope, d, pageVersion: c2.output.version, files: pageFileMap() });
  writeJson(join(xRoot, 'xdsite-deploy.r1', 'xdsite-manifest.json'), { schema: 'onepage-xdsite-preview/v1', round: 1, binding: {}, fingerprint: srcFp, files: {} });
  ctx.xdsiteSourceFp = srcFp;
  if (stopAt === 'xdsite') return ctx;

  const xaDir = runDir + '.confirm-xdsite';
  mkdirSync(xaDir, { recursive: true });
  const xa = stageRecord({ stage: 'xdsite', kind: 'xdsite-stakeholder-approved', path: 'xdsite-stakeholder-approved.json' });
  const xaBody = { schema: 'onepage-xdsite-stakeholder-approved/v1', binding: {}, round: 1, manifestSha256: srcFp, fingerprint: srcFp, evidenceSha256: {} };
  writeJson(join(xaDir, 'xdsite-stakeholder-approved.json'), { ...xaBody, version: sha256Hex(xaBody) });
  writeJson(join(xaDir, 'stage-record.json'), xa);
  ctx.xa = xa;
  if (stopAt === 'xdsite-approved') return ctx;

  // G: <runDir>.g/g-package.r1/{g-report.json,stage-record.json}
  const gRoot = runDir + '.g';
  mkdirSync(join(gRoot, 'g-package.r1'), { recursive: true });
  const g = stageRecord({ stage: 'G', kind: 'g-package', path: 'g-report.json' });
  writeJson(join(gRoot, 'g-package.r1', 'g-report.json'), { schema: 'onepage-g-package/v1', version: g.output.version });
  writeJson(join(gRoot, 'g-package.r1', 'stage-record.json'), g);
  ctx.g = g;
  return ctx;
}

export function writeC2Page(dir, version, scopeVersion) {
  writeJson(join(dir, 'c2-build-meta.json'), { schema: 'onepage-c-page/v1', baseLanguage: 'cn', scopeVersion, version, files: pageFileMap() });
  writePagePack(dir);
}
