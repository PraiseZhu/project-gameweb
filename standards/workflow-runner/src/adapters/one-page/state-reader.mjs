import { fArgs } from './approval-args.mjs';
import { createCliRunner, parseJsonResult } from './cli-runner.mjs';
import { existsSync, lstatSync, realpathSync, readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { createHash } from 'node:crypto';

export class StateReadError extends Error {
  constructor(message, code = 'STATE_READ') {
    super(message);
    this.code = code;
  }
}

const ROUND_DIR_RE = /^([a-z0-9-]+)\.r([1-9][0-9]*)$/;
const STAGE_FILE_RE = /^stage-([A-Z]|xdsite)-([0-9a-f]{64})\.json$/;
const SCOPE_FILE_RE = /^scope\.v([1-9][0-9]*)\.json$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const H_VERSION_RE = /^v([1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})$/;

function versionOrder(version) {
  const match = H_VERSION_RE.exec(String(version ?? ''));
  return match ? Number(match[1]) * 1_000_000 + Number(match[2]) : 0;
}

function corrupt(message) {
  return new StateReadError(message, 'STAGE_RECORD_CORRUPT');
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] === undefined) continue;
      out[key] = canonicalize(value[key]);
    }
    return out;
  }
  return value;
}

function canonicalJson(value) {
  return JSON.stringify(canonicalize(value));
}

function sha256Hex(value) {
  const text = typeof value === 'string' ? value : canonicalJson(value);
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function isDigest(value) {
  return typeof value === 'string' && SHA256_RE.test(value);
}

function fileDigest(filePath) {
  try {
    return createHash('sha256').update(readFileSync(filePath)).digest('hex');
  } catch {
    return null;
  }
}

function insideDir(rootReal, filePath) {
  const abs = resolve(filePath);
  let real;
  try {
    real = realpathSync(abs);
  } catch {
    return null;
  }
  const prefix = rootReal.endsWith(sep) ? rootReal : rootReal + sep;
  return real === rootReal || real.startsWith(prefix) ? real : null;
}

function assertInsideDir(rootReal, filePath, label) {
  const real = insideDir(rootReal, filePath);
  if (real === null) throw corrupt(`${label} 越出运行目录或无法解析: ${filePath}`);
  try {
    if (lstatSync(resolve(filePath)).isSymbolicLink()) {
      throw corrupt(`${label} 不能是符号链接: ${filePath}`);
    }
  } catch (err) {
    if (err instanceof StateReadError) throw err;
    throw corrupt(`${label} 无法读取属性: ${filePath}`);
  }
  return real;
}

function readJsonInside(rootReal, filePath, label) {
  assertInsideDir(rootReal, filePath, label);
  let text;
  try {
    text = readFileSync(filePath, 'utf8');
  } catch {
    throw corrupt(`${label} 无法读取: ${filePath}`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw corrupt(`${label} 不是合法 JSON: ${filePath}`);
  }
}

function verifyStageRecordShape(record, label) {
  if (!isPlainObject(record)) throw corrupt(`${label} 不是对象`);
  if (typeof record.stage !== 'string' || !record.stage) throw corrupt(`${label} 缺 stage`);
  if (!Number.isInteger(record.round) || record.round < 1) throw corrupt(`${label} round 非法`);
  if (typeof record.result !== 'string' || !record.result) throw corrupt(`${label} 缺 result`);
  if (!isPlainObject(record.output)
      || typeof record.output.kind !== 'string'
      || !SHA256_RE.test(String(record.output.version ?? ''))) {
    throw corrupt(`${label} output 形状非法`);
  }
  if (!SHA256_RE.test(String(record.version ?? ''))) throw corrupt(`${label} 缺 version 指纹`);
  const { version, ...body } = record;
  if (sha256Hex(body) !== version) {
    throw corrupt(`${label} 版本指纹与正文摘要不一致(疑似被改)`);
  }
}

function scanTopLevelStageFiles(runDirReal) {
  const out = [];
  for (const name of readdirSync(runDirReal)) {
    const match = STAGE_FILE_RE.exec(name);
    if (!match) continue;
    const path = join(runDirReal, name);
    const record = readJsonInside(runDirReal, path, `环节记录 ${name}`);
    verifyStageRecordShape(record, name);
    out.push({ stageLetter: match[1], name, path, record });
  }
  return out;
}

function scanScopeFiles(runDirReal) {
  const out = [];
  for (const name of readdirSync(runDirReal)) {
    const match = SCOPE_FILE_RE.exec(name);
    if (!match) continue;
    const path = join(runDirReal, name);
    const record = readJsonInside(runDirReal, path, `范围记录 ${name}`);
    if (!isPlainObject(record) || !SHA256_RE.test(String(record.scopeVersion ?? ''))) {
      throw corrupt(`范围记录缺 scopeVersion: ${name}`);
    }
    if (!Array.isArray(record.languages) || record.languages.length === 0) {
      throw corrupt(`范围记录缺 languages: ${name}`);
    }
    if (typeof record.baseLanguage !== 'string' || !record.baseLanguage) {
      throw corrupt(`范围记录缺 baseLanguage: ${name}`);
    }
    out.push({ serial: Number(match[1]), name, path, record });
  }
  out.sort((a, b) => a.serial - b.serial);
  return out;
}

function safeSiblingDir(path) {
  try {
    if (!existsSync(path)) return null;
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) {
      // A sibling output root that is a symlink must fail closed, not be
      // silently treated as "not built yet" (could mask a poisoned runDir).
      throw corrupt(`\${basename(path)} 兄弟输出根目录是符号链接: \${path}`);
    }
    if (!stat.isDirectory()) return null;
    return realpathSync(path);
  } catch (err) {
    if (err instanceof StateReadError) throw err;
    return null;
  }
}

function latestRoundDir(rootReal, prefix) {
  let best = null;
  for (const name of readdirSync(rootReal)) {
    const match = ROUND_DIR_RE.exec(name);
    if (!match || match[1] !== prefix) continue;
    const round = Number(match[2]);
    const path = join(rootReal, name);
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) throw corrupt(`轮次目录不能是符号链接: ${name}`);
    if (!stat.isDirectory()) continue;
    if (!best || round > best.round) best = { round, dir: path, name };
  }
  return best;
}

// Deliverable freeze packs are siblings of the runDir under <runDir>.h/
// (or an explicit options.hOutputDir). Each release lives at
// deliverables/<slug>-<version>/handoff-evidence/stage-record.json.
const H_DIR_RE = /^([a-z0-9]+(?:-[a-z0-9]+)*)-(v[1-9][0-9]{0,5}\.(?:0|[1-9][0-9]{0,5}))$/;

function scanHFreezeDir(hRootReal) {
  if (!hRootReal) return [];
  const out = [];
  let names;
  try {
    names = readdirSync(hRootReal);
  } catch {
    return out;
  }
  for (const name of names) {
    const match = H_DIR_RE.exec(name);
    if (!match) continue;
    const path = join(hRootReal, name);
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) throw corrupt(`H 鍐荤粨鐩綍涓嶈兘鏄鍙烽摼鎺? ${name}`);
    if (!stat.isDirectory()) continue;
    out.push({ slug: match[1], version: match[2], dir: path, name });
  }
  return out;
}

// Read + verify a frozen H deliverable's stage-record.json against the
// on-disk freeze.json proof. Returns { path, record, report, slug, version }
// or throws StateReadError on any corruption (fail-closed).
function readHFreezeRecord(hRootReal, hDir) {
  const evidenceDir = join(hDir.dir, 'handoff-evidence');
  const recordPath = join(evidenceDir, 'stage-record.json');
  if (!existsSync(recordPath)) return null;
  const record = readJsonInside(hRootReal, recordPath, `H stage-record ${hDir.name}`);
  verifyStageRecordShape(record, `H stage-record ${hDir.name}`);
  if (record.stage !== 'H') throw corrupt(`H 闃舵璁板綍 stage 涓嶆槸 H: ${hDir.name}`);
  if (record.output?.kind !== 'h-freeze') throw corrupt(`H 闃舵璁板綍 output.kind 涓嶆槸 h-freeze: ${hDir.name}`);
  const reportPath = join(evidenceDir, 'freeze.json');
  if (!existsSync(reportPath)) throw corrupt(`H 缂?freeze.json: ${hDir.name}`);
  const report = readJsonInside(hRootReal, reportPath, `H freeze.json ${hDir.name}`);
  if (!isPlainObject(report)) throw corrupt(`H freeze.json 涓嶆槸瀵硅薄: ${hDir.name}`);
  // Self-consistency: version field must equal sha256(body) AND equal the
  // stage-record's bound output.version, proving freeze.json was not swapped.
  const { version: proof, ...body } = report;
  if (!isDigest(proof) || sha256Hex(body) !== proof) {
    throw corrupt(`H freeze.json 鐗堟湰鎸囩汗涓嶈嚜娲? ${hDir.name}`);
  }
  if (record.output.version !== proof) {
    throw corrupt(`H stage-record.output.version != freeze.json version: ${hDir.name}`);
  }
  // P1-2 hardening: the frozen dist dir and its zip must exist as plain
  // (non-symlink) artifacts, else the pack is incomplete / poisoned.
  const distDir = join(hDir.dir, hDir.name);
  const zipFile = join(hDir.dir, hDir.name + '.zip');
  for (const [p, kind] of [[distDir, 'dir'], [zipFile, 'file']]) {
    if (!existsSync(p)) throw corrupt('H freeze missing ' + kind + ' artifact: ' + hDir.name);
    const stat = lstatSync(p);
    if (stat.isSymbolicLink()) throw corrupt('H freeze ' + kind + ' must not be a symlink: ' + hDir.name);
    if (kind === 'dir' && !stat.isDirectory()) throw corrupt('H dist is not a directory: ' + hDir.name);
    if (kind === 'file' && !stat.isFile()) throw corrupt('H zip is not a file: ' + hDir.name);
  }
  return { path: recordPath, record, report, reportPath, slug: hDir.slug, version: hDir.version };
}

export function c3EvidenceDir(runDirReal) {
  const dir = join(runDirReal, 'c3-evidence');
  const stat = lstatSync(dir, { throwIfNoEntry: false });
  if (stat && !stat.isDirectory()) throw corrupt('C3 证据目录必须是独立的真实目录，请检查 c3-evidence');
  return dir;
}

function latestC3CheckDir(runDirReal) {
  let best = null;
  // Also discover older runs that wrote checks directly under the run directory.
  for (const root of [c3EvidenceDir(runDirReal), runDirReal]) {
    if (!existsSync(root)) continue;
    for (const name of readdirSync(root)) {
      const match = /^c3-check-(.+)$/.exec(name);
      if (!match) continue;
      const path = join(root, name);
      const stat = lstatSync(path);
      if (stat.isSymbolicLink()) throw corrupt(`轮次目录不能是符号链接: ${name}`);
      if (!stat.isDirectory()) continue;
      const mtime = stat.mtimeMs;
      if (!best || mtime > best.mtime) best = { dir: path, name, mtime };
    }
  }
  return best;
}

function readStageRecordInDir(rootReal, dir, label, { required = false } = {}) {
  const path = join(dir, 'stage-record.json');
  if (!existsSync(path)) {
    if (required) throw corrupt(`${label} 缺失，请恢复本轮记录后重试：${path}`);
    return null;
  }
  const record = readJsonInside(rootReal, path, label);
  verifyStageRecordShape(record, label);
  return { path, record };
}

function readRunIdentity(runDirReal) {
  const path = join(runDirReal, 'run.json');
  if (!existsSync(path)) return null;
  const record = readJsonInside(runDirReal, path, 'run.json');
  if (!isPlainObject(record)) throw corrupt('run.json 不是对象');
  return record;
}

function findApprovalDirs(runDirReal) {
  const map = new Map();
  const parent = resolve(runDirReal, '..');
  const base = basename(runDirReal);
  let names;
  try {
    names = readdirSync(parent);
  } catch {
    return map;
  }
  const pattern = new RegExp(`^${escapeRe(base)}\\.confirm-(d|f|xdsite)(?:\\.r([1-9][0-9]*))?$`);
  for (const name of names) {
    const match = pattern.exec(name);
    if (!match) continue;
    const gate = match[1];
    const path = join(parent, name);
    const stat = lstatSync(path);
    if (stat.isSymbolicLink() || !stat.isDirectory()) continue;
    const round = match[2] ? Number(match[2]) : 1;
    const existing = map.get(gate);
    if (!existing || round > existing.round) map.set(gate, { dir: path, round, name });
  }
  return map;
}

function escapeRe(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Read an approval manifest's acceptance fingerprint. Real one-page stores the
 * acceptance fingerprint inside the approval manifest (design-approved.json /
 * f-design-approved.json / xdsite-stakeholder-approved.json), and it equals
 * sha256Hex(binding) of the upstream acceptance — not the file digest and not
 * output.version. When the manifest is missing/unreadable we return null so the
 * caller can decide (never silently fall back to a wrong value).
 */
function approvalFingerprint(dir) {
  return approvalManifest(dir)?.fingerprint ?? null;
}

function approvalManifest(approvalDir) {
  const dirReal = realpathSync(approvalDir.dir);
  const recordPath = join(approvalDir.dir, 'stage-record.json');
  const record = readJsonInside(dirReal, recordPath, 'approval stage-record.json');
  const rel = record.output?.path;
  if (typeof rel !== 'string' || !rel) return null;
  const abs = resolve(approvalDir.dir, rel);
  assertInsideDir(dirReal, abs, 'approval 成果文件');
  try {
    const manifest = JSON.parse(readFileSync(abs, 'utf8'));
    if (isDigest(manifest?.fingerprint)) return manifest;
  } catch {
    return null;
  }
  return null;
}

/**
 * Compute the *upstream* acceptance fingerprint a gate binds, from the live
 * upstream credentials. These formulas mirror one-page's d-proof/f-proof/
 * inspectSiteSource exactly (canonical sha256 of the binding object) — read-only
 * replication, no import of one-page sources.
 */
function computeUpstreamFingerprint(kind, ctx) {
  const { state, entries } = ctx;
  const check = entries.c4 ?? entries.c3;
  const page = entries.c2;

  if (kind === 'd') {
    if (!check || !page || !state.scope) return null;
    // P0-2: a C4 patch round rewrote c2-build-meta.json in c4.rN/build with a
    // NEW page.version and files map; bind those, never the stale C2 values.
    const c4Build = entries.c4?.build ?? null;
    const pageVersion = c4Build?.pageVersion ?? page.record.output.version;
    const files = c4Build?.files ?? manifestFiles(entries.c2, 'c2-build-meta.json');
    const binding = {
      pageVersion,
      checkVersion: check.record.output.version,
      scopeVersion: state.scope.scopeVersion,
      checkDigest: check.record.output.digest,
      stageVersion: check.record.version,
      stage: entries.c4 ? 'C4' : 'C3',
      language: state.scope.baseLanguage,
      files,
    };
    if (!binding.files || !isDigest(binding.pageVersion)) return null;
    return sha256Hex(binding);
  }

  if (kind === 'f') {
    if (!entries.e || !state.scope) return null;
    const languages = state.fLanguages;
    const eDirReal = realpathSync(entries.e.dir.dir);
    const manifest = readJsonInside(
      eDirReal,
      join(entries.e.dir.dir, 'e-manifest.json'),
      'e-manifest.json',
    );
    const files = Object.fromEntries(
      Object.entries(manifest.files ?? {}).filter(([p]) => p.startsWith('page/')),
    );
    if (!Object.keys(files).length) return null;
    // browserRule comes from the E browser evidence (browser-screenshots.json
    // .rule), exactly as f-proof.mjs verifyBrowserEvidence returns it. Missing
    // or unreadable evidence fails closed rather than guessing a constant.
    let browserRule = null;
    try {
      const index = JSON.parse(readFileSync(join(eDirReal, 'browser-screenshots.json'), 'utf8'));
      if (typeof index?.rule === 'string' && index.rule) browserRule = index.rule;
    } catch {
      browserRule = null;
    }
    const binding = {
      scopeVersion: state.scope.scopeVersion,
      languages,
      d: approvalOutputRef(entries.d, state.scope.scopeVersion),
      e: { kind: 'e-multilang', version: manifest.version, digest: entries.e.record.output.digest, scopeVersion: state.scope.scopeVersion },
      files,
      browserRule,
    };
    if (!binding.d || !binding.browserRule) return null;
    return sha256Hex(binding);
  }

  if (kind === 'xdsite') {
    const build = entries.xdsite.build;
    if (!build) return null;
    return isDigest(build.sourceFingerprint) ? build.sourceFingerprint : null;
  }
  return null;
}

// inputs[0] shape per e-check.mjs: {kind,version,digest,scopeVersion}.
function approvalOutputRef(entry, scopeVersion) {
  const o = entry?.record?.output;
  return o ? { kind: o.kind, version: o.version, digest: o.digest, scopeVersion } : null;
}

// 只比较待复验成品。旧凭证缺少文件清单时，明确提示无法定位。
function reviewChanges(stage, stale, entries, d, f) {
  const mono = stage === 'C4-passed' && stale.d;
  const multi = ['E-passed', 'E-skipped'].includes(stage) && stale.f;
  if (!mono && !multi) return [];
  const previous = approvalManifest(mono ? d : f)?.binding?.files;
  const current = mono
    ? entries.c4?.build?.files ?? manifestFiles(entries.c2, 'c2-build-meta.json')
    : manifestFiles(entries.e, 'e-manifest.json');
  if (!isPlainObject(previous) || !isPlainObject(current)) return null;
  const paths = new Set([...Object.keys(previous), ...Object.keys(current)]);
  return [...paths].filter(path => (mono || path.startsWith('page/'))
    && canonicalJson(previous[path] ?? null) !== canonicalJson(current[path] ?? null)).sort();
}

function manifestFiles(entry, metaName) {
  if (!entry) return null;
  try {
    const meta = JSON.parse(readFileSync(join(entry.dir.dir, metaName), 'utf8'));
    return meta.files ?? null;
  } catch {
    return null;
  }
}

// Validate only the active pack. A patched C4 build supersedes C2.
function readBuildMeta(runDirReal, buildDir, stage) {
  const metaPath = join(buildDir, 'c2-build-meta.json');
  const meta = readJsonInside(runDirReal, metaPath, stage + ' build meta');
  if (!isPlainObject(meta) || !isDigest(meta.version) || !isPlainObject(meta.files)) {
    throw corrupt(`${stage} 页面清单损坏，请恢复本轮构建目录后重试。`);
  }
  const { version: pageVersion, files } = meta;
  const pages = Object.keys(files).filter((name) => name.startsWith('page/'));
  if (!pages.some((name) => name.endsWith('.html'))) throw corrupt(`${stage} 页面清单缺少 HTML 入口，请恢复本轮构建目录。`);
  const root = realpathSync(buildDir);
  for (const name of pages) {
    const file = resolve(root, name);
    const label = `${stage} 页面文件 ${name} 缺失或不可用，请恢复本轮构建目录后重试`;
    assertInsideDir(root, file, label);
    if (!lstatSync(file).isFile()) throw corrupt(label);
  }
  return { dir: buildDir, metaPath, pageVersion, files, pagePack: buildDir };
}

// When a g-package round ends needs-input, the round dir carries no report; the
// fingerprint/details the CLI printed are not persisted. Surface them when the
// round wrote a marker file so confirmG can bind the size confirmation.
function gReportNeedsInput(gRoot, gDir) {
  if (!gRoot || !gDir) return null;
  const reportPath = join(gDir.dir, 'g-report.json');
  if (!existsSync(reportPath)) return null;
  try {
    const report = readJsonInside(gRoot, reportPath, 'g-report.json');
    return {
      fingerprint: isDigest(report.fingerprint) ? report.fingerprint : null,
      warnings: Array.isArray(report.warnings) ? report.warnings : null,
      top10: Array.isArray(report.top10) ? report.top10 : null,
      totalBytes: typeof report.totalBytes === 'number' ? report.totalBytes : null,
      problems: Array.isArray(report.problems) ? report.problems : null,
    };
  } catch {
    return null;
  }
}

// Read the full g-report.json manifest (the G pack's binding source). Needed
// for the H-freeze fingerprint (binds gVersion) and the h:freeze input's
// upstream fields. Returns null when absent/unreadable.
function readGReport(gRoot, gDir) {
  if (!gRoot || !gDir) return null;
  const reportPath = join(gDir, 'g-report.json');
  if (!existsSync(reportPath)) return null;
  try {
    const report = readJsonInside(gRoot, reportPath, 'g-report.json');
    return isPlainObject(report) ? report : null;
  } catch {
    return null;
  }
}

// SHA-256 of a G round's archived confirmation file, or null when absent.
// h:freeze re-verifies the G round via checkGPackage and requires the EXACT
// sha of skip-confirmation.json / size-confirmation.json when that gate ran.
function gConfirmationSha(gRoot, gDir, name) {
  const path = join(gDir, name);
  if (!existsSync(path)) return null;
  try {
    assertInsideDir(gRoot, path, `G ${name}`);
    return fileDigest(path);
  } catch {
    return null;
  }
}

// Only absent markers mean no pending work. Never restart after a failed read.
function readMarker(runDirReal, name, validate) {
  const dir = runDirReal + '.wf-runner';
  const path = join(dir, name);
  try {
    const parent = lstatSync(dir, { throwIfNoEntry: false });
    if (!parent) return null;
    if (!parent.isDirectory()) throw new Error('invalid marker directory');
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) return null;
    if (!stat.isFile()) throw new Error('invalid marker file');
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    const value = isPlainObject(parsed) && validate(parsed);
    if (value) return value;
  } catch {
    // Report missing targets, unreadable files and invalid JSON consistently.
  }
  throw corrupt(`流程记录 ${name} 损坏或目标目录不可用，请核对目录并从备份恢复记录后重试。`);
}

function readGOutcomeMarker(runDirReal) {
  return readMarker(runDirReal, 'g-outcome.json', (parsed) => {
    if (parsed.status !== 'needs-input' && parsed.status !== 'stopped') return null;
    return {
      status: parsed.status,
      fingerprint: isDigest(parsed.fingerprint) ? parsed.fingerprint : null,
      warnings: Array.isArray(parsed.warnings) ? parsed.warnings : null,
      top10: Array.isArray(parsed.top10) ? parsed.top10 : null,
      totalBytes: typeof parsed.totalBytes === 'number' ? parsed.totalBytes : null,
      problems: Array.isArray(parsed.problems) ? parsed.problems : null,
      reason: typeof parsed.reason === 'string' ? parsed.reason : null,
      severity: typeof parsed.severity === 'string' ? parsed.severity : null,
    };
  });
}

// ---- adapter-private Stage A pending marker ----------------------------------
// a:scope's first step only prints { ok, step:'validate', summary, fingerprint,
// fingerprintPrefix, runDir, runId } and writes run.json inside the ALLOCATED
// dir. The adapter persists that pending payload as a sibling marker at
// <allocatedRunDir>.wf-runner/a-scope-pending.json (mirrored at the originally
// requested dir when they differ), so a weak model can keep passing the OLD
// directory and still reach the same human confirmation gate.
const A_SCOPE_PENDING_SCHEMA = 'wf-runner-a-scope-pending/v1';
const A_SCOPE_PENDING_FILE = 'a-scope-pending.json';

function readAScopePending(runDirReal) {
  return readMarker(runDirReal, A_SCOPE_PENDING_FILE, (parsed) => {
    if (parsed.schema !== A_SCOPE_PENDING_SCHEMA) return null;
    if (!isDigest(parsed.fingerprint)) return null;
    if (!isPlainObject(parsed.summary)) return null;
    if (typeof parsed.runDir !== 'string' || !parsed.runDir.trim()) return null;
    return lstatSync(resolve(parsed.runDir)).isDirectory() ? parsed : null;
  });
}

// ---- single-hop run-pointer redirect -----------------------------------------
// Written by the adapter at <scratch>.wf-runner/run-pointer.json when a:scope
// allocated a DIFFERENT run dir than the one the caller passed. Reading an
// otherwise-empty dir follows exactly ONE hop (no recursion, so a pointer loop
// can never form) to the authoritative run dir.
const RUN_POINTER_SCHEMA = 'wf-runner-run-pointer/v1';
const RUN_POINTER_FILE = 'run-pointer.json';

function readRunPointer(runDirReal) {
  return readMarker(runDirReal, RUN_POINTER_FILE, (parsed) => {
    if (parsed.schema !== RUN_POINTER_SCHEMA) return null;
    const target = parsed.targetRunDir;
    if (typeof target !== 'string' || !target.trim() || !lstatSync(resolve(target)).isDirectory()) return null;
    const real = realpathSync(resolve(target));
    return real === runDirReal ? null : real;
  });
}

export function readOnePageState(runDir, options = {}, runner) {
  if (typeof runDir !== 'string' || !runDir.trim()) {
    throw new StateReadError('runDir 必填', 'MISSING_INPUT');
  }
  const absolute = resolve(runDir);
  if (!existsSync(absolute)) {
    throw new StateReadError(`运行目录不存在: ${runDir}`, 'MISSING_INPUT');
  }
  const stat = lstatSync(absolute);
  if (stat.isSymbolicLink()) {
    throw new StateReadError(`运行目录不能是符号链接: ${runDir}`, 'STAGE_RECORD_CORRUPT');
  }
  if (!stat.isDirectory()) {
    throw new StateReadError(`运行目录不是目录: ${runDir}`, 'MISSING_INPUT');
  }
  let runDirReal = realpathSync(absolute);

  // A bare scratch dir may carry only a single-hop run-pointer written when
  // the authoritative run dir was allocated elsewhere. Follow it once (never
  // recursively) so every entry point lands on the same run.
  {
    if (!existsSync(join(runDirReal, 'run.json'))
        && scanScopeFiles(runDirReal).length === 0
        && scanTopLevelStageFiles(runDirReal).length === 0) {
      runDirReal = readRunPointer(runDirReal) ?? runDirReal;
    }
  }

  const identity = readRunIdentity(runDirReal);
  const scopes = scanScopeFiles(runDirReal);
  const stageFiles = scanTopLevelStageFiles(runDirReal);

  const latestScope = scopes.length ? scopes[scopes.length - 1] : null;
  const aPass = stageFiles.filter((item) => item.stageLetter === 'A'
    && item.record.output.kind === 'scope' && item.record.result === 'pass');
  const currentA = latestScope
    ? (aPass.find((item) => item.record.output.version === latestScope.record.scopeVersion) ?? null)
    : null;

  const languages = latestScope ? latestScope.record.languages.map(String) : [];
  const baseLanguage = latestScope ? String(latestScope.record.baseLanguage) : null;
  const isMultilang = latestScope
    ? languages.filter((lang) => lang !== baseLanguage).length > 0
    : false;

  const b1Dir = latestRoundDir(runDirReal, 'b1');
  const b2Dir = latestRoundDir(runDirReal, 'b2');
  const b3Dir = latestRoundDir(runDirReal, 'b3');
  const c1Dir = latestRoundDir(runDirReal, 'c1');
  const c2Dir = latestRoundDir(runDirReal, 'c2');
  const c4Dir = latestRoundDir(runDirReal, 'c4');
  const eRoot = safeSiblingDir(runDirReal + '.e');
  const eDir = eRoot ? latestRoundDir(eRoot, 'e') : null;
  // xdsite / g rounds live in sibling output parents, never inside the runDir
  const xdsiteRoot = safeSiblingDir(runDirReal + '.xdsite');
  const xdsiteDir = xdsiteRoot ? latestRoundDir(xdsiteRoot, 'xdsite-deploy') : null;
  const gRoot = safeSiblingDir(runDirReal + '.g');
  const gDir = gRoot ? latestRoundDir(gRoot, 'g-package') : null;
  // H freeze packs: isolated deliverables under <runDir>.h/ (or options.hOutputDir).
  // Each release is a self-contained <slug>-<version>/ dir; a symlinked
  // deliverables root or pack dir fails closed, never silently skipped.
  const hRootOption = options?.hOutputDir;
  const hRootReal = hRootOption
    ? safeSiblingDir(resolve(hRootOption))
    : safeSiblingDir(runDirReal + '.h');
  // Freeze packs live under <hRoot>/deliverables/<slug>-<version>/.
  const hDeliverables = hRootReal ? safeSiblingDir(join(hRootReal, 'deliverables')) : null;
  const hDirs = scanHFreezeDir(hDeliverables);

  const bStages = stageFiles.filter((item) => item.stageLetter === 'B');
  const b1Record = b1Dir
    ? bStages.find((item) => item.record.output.kind === 'b-extract'
        && item.record.result === 'pass'
        && insideDir(b1Dir.dir, resolve(b1Dir.dir, item.record.output?.path ?? ''))) ?? null
    : null;
  const b2Records = b2Dir
    ? bStages.filter((item) => item.record.output.kind === 'b-supplement'
        && insideDir(b2Dir.dir, resolve(b2Dir.dir, item.record.output?.path ?? '')))
    : [];
  const b2Latest = b2Records.sort((a, b) => b.record.round - a.record.round)[0] ?? null;
  const b2NeedsInput = b2Latest?.record.result === 'needs-input';
  const b2QuestionsPath = b2Dir ? join(b2Dir.dir, 'questions.json') : null;
  const b2Questions = b2NeedsInput && b2QuestionsPath && existsSync(b2QuestionsPath)
    ? readJsonInside(runDirReal, b2QuestionsPath, 'b2 questions.json')
    : null;

  const b3 = b3Dir ? readStageRecordInDir(runDirReal, b3Dir.dir, 'b3 stage-record.json', { required: true }) : null;
  const c1 = c1Dir ? readStageRecordInDir(runDirReal, c1Dir.dir, 'c1 stage-record.json', { required: true }) : null;
  const c2 = c2Dir ? readStageRecordInDir(runDirReal, c2Dir.dir, 'c2 stage-record.json', { required: true }) : null;
  const c3Dir = latestC3CheckDir(runDirReal);
  const c3 = c3Dir ? readStageRecordInDir(runDirReal, c3Dir.dir, 'c3 stage-record.json') : null;
  // real c4 layout: c4.rN/check/stage-record.json, patched page pack at c4.rN/build/
  const c4 = c4Dir
    ? readStageRecordInDir(runDirReal, join(c4Dir.dir, 'check'), 'c4 stage-record.json', { required: true })
    : null;
  if (c2 && !c4) readBuildMeta(runDirReal, c2Dir.dir, 'C2');
  const e = eDir ? readStageRecordInDir(eRoot, eDir.dir, 'e stage-record.json', { required: true }) : null;
  const g = gDir ? readStageRecordInDir(gRoot, gDir.dir, 'g-package stage-record.json') : null;
  const gReport = gDir ? readGReport(gRoot, gDir.dir) : null;
  const aScopePending = !latestScope ? readAScopePending(runDirReal) : null;

  const runId = identity?.runId ?? basename(runDirReal);
  const approvals = findApprovalDirs(runDirReal);
  const dApproval = approvals.get('d');
  const fApproval = approvals.get('f');
  const xdsiteApproval = approvals.get('xdsite');

  const d = dApproval ? readStageRecordInDir(realpathSync(dApproval.dir), dApproval.dir, 'd stage-record.json') : null;
  const f = fApproval ? readStageRecordInDir(realpathSync(fApproval.dir), fApproval.dir, 'f stage-record.json') : null;
  const xdsiteAppr = xdsiteApproval
    ? readStageRecordInDir(realpathSync(xdsiteApproval.dir), xdsiteApproval.dir, 'xdsite approval stage-record.json')
    : null;

  let xdsiteBuild = null;
  if (xdsiteDir) {
    const manifestPath = join(xdsiteDir.dir, 'xdsite-manifest.json');
    if (existsSync(manifestPath)) {
      const manifest = readJsonInside(xdsiteRoot, manifestPath, 'xdsite-manifest.json');
      if (!isPlainObject(manifest)) throw corrupt('xdsite-manifest.json 不是对象');
      xdsiteBuild = {
        round: xdsiteDir.round,
        dir: xdsiteDir.dir,
        manifestPath,
        manifest,
        manifestSha256: fileDigest(manifestPath),
        sourceFingerprint: isDigest(manifest.fingerprint) ? manifest.fingerprint : null,
      };
    }
  }

  const entries = {
    scope: latestScope ? { ...latestScope } : null,
    a: currentA ? { path: currentA.path, record: currentA.record, name: currentA.name } : null,
    b1: b1Record ? { dir: b1Dir, path: b1Record.path, record: b1Record.record, name: b1Record.name } : null,
    b2: b2Latest ? {
      dir: b2Dir, path: b2Latest.path, record: b2Latest.record, name: b2Latest.name,
      needsInput: b2NeedsInput, questions: b2Questions, questionsPath: b2QuestionsPath,
    } : null,
    b3: b3 && b3Dir ? { dir: b3Dir, ...b3 } : null,
    c1: c1 && c1Dir ? { dir: c1Dir, ...c1 } : null,
    c2: c2 && c2Dir ? { dir: c2Dir, ...c2 } : null,
    c3: c3 && c3Dir ? { dir: c3Dir, ...c3 } : null,
    c4: c4 && c4Dir ? { dir: c4Dir, ...c4, build: readBuildMeta(runDirReal, join(c4Dir.dir, 'build'), 'C4'), pagePack: join(c4Dir.dir, 'build') } : null,
    d: d && dApproval ? { dir: dApproval, ...d, fingerprint: approvalFingerprint(dApproval) } : null,
    e: e && eDir ? { dir: eDir, ...e } : null,
    f: f && fApproval ? { dir: fApproval, ...f, fingerprint: approvalFingerprint(fApproval) } : null,
    xdsite: {
      build: xdsiteBuild,
      approval: xdsiteAppr && xdsiteApproval
        ? { dir: xdsiteApproval, ...xdsiteAppr, fingerprint: approvalFingerprint(xdsiteApproval) }
        : null,
    },
    g: g && gDir ? {
      dir: gDir, ...g, needsInput: gReportNeedsInput(gRoot, gDir), report: gReport,
      // h:freeze re-verifies this round; expose the skip/size confirmation
      // SHAs archived inside it so the adapter can bound them exactly.
      skipXdsite: gReport?.gate?.kind === 'approved-skip',
      skipConfirmationSha256: gConfirmationSha(gRoot, gDir.dir, 'skip-confirmation.json'),
      sizeConfirmationSha256: gConfirmationSha(gRoot, gDir.dir, 'size-confirmation.json'),
    } : null,
    h: null,
  };

  // ---- H freeze pack selection -------------------------------------------
  // Scan every <slug>-<version> deliverable dir; keep the latest VALID pack
  // (highest versionOrder). A pack is only "current" when its stage-record
  // inputs[0] still equals the live G record.output 鈥?an H frozen against an
  // older G is stale and must be ignored (fail-closed stays at G-passed).
  const gOutput = entries.g?.record?.output ?? null;
  let hCurrent = null;
  let hStaleSeen = false;
  // Latest frozen release per slug (regardless of whether its bound G is the
  // current one). Needed so confirmH can bind previousZipSha256 on upgrades.
  const latestFrozenBySlug = {};
  for (const hDir of hDirs) {
    let pack;
    try {
      pack = readHFreezeRecord(hDeliverables, hDir);
    } catch (err) {
      if (err instanceof StateReadError) throw err;
      continue;
    }
    if (!pack) continue;
    const order = versionOrder(pack.version);
    const prevForSlug = latestFrozenBySlug[hDir.slug];
    if (!prevForSlug || order > prevForSlug.order) {
      latestFrozenBySlug[hDir.slug] = {
        order,
        release: pack.version,
        slug: hDir.slug,
        zipSha256: pack.report?.zipSha256 ?? null,
        dir: hDir.dir,
      };
    }
    const inputs = Array.isArray(pack.record.inputs) ? pack.record.inputs : [];
    const bound = inputs[0] ?? null;
    const fresh = gOutput
      && bound
      && bound.kind === gOutput.kind
      && bound.version === gOutput.version
      && bound.path === gOutput.path
      && bound.digest === gOutput.digest;
    if (fresh) {
      if (!hCurrent || order > hCurrent.order) {
        hCurrent = { order, ...pack, dir: hDir.dir, name: hDir.name, slug: hDir.slug, release: hDir.version };
      }
    } else {
      hStaleSeen = true;
    }
  }
  entries.h = hCurrent
    ? { dir: hCurrent.dir, path: hCurrent.path, record: hCurrent.record,
        report: hCurrent.report, slug: hCurrent.slug, release: hCurrent.release,
        pack: hCurrent.dir, dist: join(hCurrent.dir, hCurrent.name), zip: join(hCurrent.dir, hCurrent.name + '.zip') }
    : null;

  const partial = { entries, scope: latestScope, isMultilang, languages, baseLanguage };

  // P1-1: a stale approval (its bound upstream fingerprint no longer matches the
  // current upstream) must NOT advance the chain — drop it and stay at the gate.
  const stale = { d: false, f: false, xdsite: false };
  if (entries.d) {
    const want = computeUpstreamFingerprint('d', { state: { scope: latestScope ? scopeSummary(latestScope) : null }, entries });
    const have = entries.d.fingerprint;
    // fail-closed: a missing/invalid approval fingerprint, or one we cannot
    // recompute against live upstream, is never trusted to advance the chain.
    if (!have || !want || want !== have) { stale.d = true; entries.d = null; }
  }
  // F signs the base language first. Keep A's original scope unchanged.
  let fLanguages = baseLanguage ? [baseLanguage, ...languages.filter(lang => lang !== baseLanguage)] : [];
  let fFingerprint = null;
  if (entries.e && entries.d && latestScope) {
    const scope = scopeSummary(latestScope);
    if (options.stripRecord !== undefined || options.stripVersion !== undefined) {
      if (!options.stripRecord || !isDigest(options.stripVersion)) throw corrupt('F 需要完整的语言移除凭证及版本');
      // Only the native verifier can reconstruct and verify the stripped files.
      const args = fArgs({ entries, scope, options });
      const result = (runner ?? createCliRunner()).run('f-accept', ['accept', ...args]);
      const accepted = parseJsonResult(result.stdout);
      const binding = accepted?.binding;
      if (result.ok && accepted?.status === 'skipped') {
        throw new StateReadError('移除后仅剩基础语言，请核对 D 验收和单语交付路径，不能继续多语确认。', 'MISSING_INPUT');
      }
      if (!result.ok || accepted?.status !== 'pass' || !binding || !isDigest(accepted.fingerprint)
          || !fLanguages.slice(1).includes(binding.removed)
          || canonicalJson(binding.languages) !== canonicalJson(fLanguages.filter(lang => lang !== binding.removed))
          || binding.scopeVersion !== scope.scopeVersion || sha256Hex(binding) !== accepted.fingerprint) {
        throw corrupt(accepted?.reason || accepted?.message || 'F 语言移除凭证或成品验证失败，请核对移除决定和剩余页面');
      }
      fLanguages = binding.languages;
      fFingerprint = accepted.fingerprint;
    } else {
      fFingerprint = computeUpstreamFingerprint('f', { state: { scope, fLanguages }, entries });
    }
  }
  if (entries.f) {
    const want = fFingerprint;
    const have = entries.f.fingerprint;
    if (!have || !want || want !== have) { stale.f = true; entries.f = null; }
  }
  if (entries.xdsite.approval) {
    const want = entries.xdsite.build?.sourceFingerprint ?? null;
    const have = entries.xdsite.approval.fingerprint;
    if (!have || !want || want !== have) { stale.xdsite = true; entries.xdsite.approval = null; }
  }

  const gOutcome = entries.h || entries.g ? null : readGOutcomeMarker(runDirReal);
  let stage = currentStage(entries, { isMultilang, gOutcome });
  // Stage A two-step bootstrap: the first a:scope call only validates and
  // prints a fingerprint; the adapter's pending marker IS the human gate until
  // the real second step writes scope.vN + stage-A.
  if (stage === 'empty' && aScopePending && !entries.a) {
    stage = 'A-scope-pending';
  }
  let fingerprint = computeFingerprint(entries, {
    stale, gOutcome, stage, fFingerprint,
    scope: latestScope ? scopeSummary(latestScope) : null,
  });
  if (stage === 'A-scope-pending' && !latestScope && aScopePending) {
    fingerprint = aScopePending.fingerprint;
  }

  // Rework counter drives the engine's maxReworkLoops fuse. Count every
  // executed patch/rebuild round beyond the first pass: each c4.rN is one
  // C4 rework, each e.rN beyond e.r1 is one E rework.
  let reworkCount = 0;
  try {
    const c4Rounds = readdirSync(runDirReal).filter((name) => /^c4\.r[1-9][0-9]*$/.test(name)).length;
    reworkCount += c4Rounds;
  } catch { /* unreadable runDir already threw above */ }
  try {
    if (eRoot) {
      const eRounds = readdirSync(eRoot).filter((name) => /^e\.r[1-9][0-9]*$/.test(name)).length;
      reworkCount += Math.max(0, eRounds - 1);
    }
  } catch { /* sibling e root unreadable -> count 0 extra */ }

  return {
    stage,
    status: statusFor(stage),
    fingerprint,
    rework_count: reworkCount,
    runDir: runDirReal,
    runId,
    identity,
    scope: latestScope ? scopeSummary(latestScope)
      : (aScopePending ? {
          ...aScopePending.summary,
          scopeVersion: aScopePending.fingerprint,
          pendingRunDir: aScopePending.runDir ?? null,
          pendingRunRoot: aScopePending.runRoot ?? null,
          fingerprintPrefix: aScopePending.fingerprintPrefix ?? null,
        } : null),
    isMultilang,
    languages,
    fLanguages,
    baseLanguage,
    b2NeedsInput,
    b2Questions: b2Questions ?? null,
    staleApprovals: stale,
    changedFiles: reviewChanges(stage, stale, entries, dApproval, fApproval),
    gOutcome,
    latestFrozenBySlug,
    entries,
  };
}

function scopeSummary(latestScope) {
  return {
    path: latestScope.path,
    serial: latestScope.serial,
    scopeVersion: latestScope.record.scopeVersion,
    recordDigest: latestScope.record.recordDigest ?? null,
    fileKey: latestScope.record.fileKey ?? null,
    nodeId: latestScope.record.nodeId ?? null,
    fileVersion: latestScope.record.fileVersion ?? null,
    languages: latestScope.record.languages,
    baseLanguage: latestScope.record.baseLanguage,
    platform: latestScope.record.platform ?? null,
    link: latestScope.record.link ?? null,
  };
}

function currentStage(entries, ctx = {}) {
  if (entries.h?.record?.result === 'pass') return 'H-passed';
  if (entries.g?.record?.result === 'pass') return 'G-passed';
  if (entries.g?.record?.result === 'needs-input') return 'G-needs-input';
  if (entries.g?.record?.result === 'stopped') return 'G-stopped';
  // no persisted round: the adapter-recorded terminal outcome is the gate.
  if (ctx.gOutcome?.status === 'needs-input') return 'G-needs-input';
  if (ctx.gOutcome?.status === 'stopped') return 'G-stopped';
  if (entries.xdsite.approval) return 'xdsite-approved';
  if (entries.xdsite.build) return 'xdsite-built';
  if (entries.f) return 'F-passed';
  if (entries.e?.record?.result === 'pass') return 'E-passed';
  if (entries.e?.record?.result === 'skipped') return 'E-skipped';
  if (entries.d) return 'D-passed';
  if (entries.c4?.record?.result === 'pass'
      || (entries.c3?.record?.result === 'pass' && entries.c2?.record?.result === 'pass')) {
    return 'C4-passed';
  }
  if (entries.c2?.record?.result === 'pass') return 'C2-passed';
  if (entries.c1?.record?.result === 'pass') return 'C1-passed';
  if (entries.b3?.record?.result === 'pass') return 'B3-passed';
  if (entries.b2) {
    if (entries.b2.needsInput) return 'B2-needs-input';
    if (entries.b2.record.result === 'pass') return 'B2-passed';
  }
  if (entries.b1) return 'B1-passed';
  if (entries.a) return 'A-passed';
  if (entries.scope) return 'A-scope-pending';
  return 'empty';
}

function statusFor(stage) {
  // 'complete' is reserved for the terminal G-passed end state only.
  // Gates awaiting human confirmation use 'awaiting_human' so the engine's
  // approval-guard accepts `confirm`; every other stage is machine-drivable.
  if (stage === 'H-passed') return 'completed';
  if (stage === 'G-passed') return 'awaiting_human';
  if (['D-passed', 'F-passed', 'xdsite-approved'].includes(stage)) return 'gate_passed';
  if (['A-scope-pending', 'B2-needs-input', 'C4-passed', 'E-passed', 'E-skipped',
       'xdsite-built', 'G-needs-input', 'G-stopped'].includes(stage)) {
    return 'awaiting_human';
  }
  return 'running';
}

function computeFingerprint(entries, ctx = {}) {
  // P0-1: at the D/F human gates the state fingerprint IS the acceptance
  // binding fingerprint (sha256Hex of the real binding object). approval-guard
  // checks the user's shown value against this, and confirmD/confirmF write it
  // into the dialogue credential — d:approve/f:approve reject anything else.
  const scopeCtx = { state: { scope: ctx.scope ?? null }, entries };
  if (ctx.stage === 'C4-passed') {
    const fp = computeUpstreamFingerprint('d', scopeCtx);
    return isDigest(fp) ? fp : null;
  }
  if (ctx.stage === 'E-passed' || ctx.stage === 'E-skipped') {
    const fp = ctx.fFingerprint;
    return isDigest(fp) ? fp : null;
  }
  // Each human gate binds ITS OWN upstream acceptance, not an earlier stage's:
  //   xdsite-built   -> the live build's source fingerprint
  //   xdsite-approved-> the recorded approval fingerprint
  //   A-scope-pending-> the scope version the user was shown
  if (ctx.stage === 'xdsite-built') {
    const fp = entries.xdsite.build?.sourceFingerprint;
    return isDigest(fp) ? fp : null;
  }
  if (ctx.stage === 'xdsite-approved') {
    const fp = entries.xdsite.approval?.fingerprint;
    return isDigest(fp) ? fp : null;
  }
  if (ctx.stage === 'A-scope-pending') {
    const fp = entries.scope?.record?.scopeVersion;
    return isDigest(fp) ? fp : null;
  }
  // G-passed is the H-freeze human gate: bind THIS G round's identity
  // (gManifest.version + gRecord.output.digest) so the freeze confirmation
  // cannot be replayed against a different G.
  if (ctx.stage === 'G-passed') {
    const gVersion = entries.g?.report?.version ?? entries.g?.record?.output?.version;
    const gDigest = entries.g?.record?.output?.digest;
    if (isDigest(gVersion) && isDigest(gDigest)) {
      return sha256Hex({ gVersion, gDigest });
    }
    return null;
  }
  const gate = entries.d?.fingerprint
    ?? entries.f?.fingerprint
    ?? entries.xdsite.approval?.fingerprint
    ?? entries.xdsite.build?.sourceFingerprint;
  if (isDigest(gate)) return gate;
  const candidates = [
    ctx.gOutcome?.fingerprint,
    entries.g?.record?.output?.version,
    entries.xdsite.build?.manifestSha256,
    entries.e?.record?.output?.version,
    entries.c4?.record?.output?.version,
    entries.c3?.record?.output?.version,
    entries.c2?.record?.output?.version,
    entries.c1?.record?.output?.version,
    entries.b3?.record?.output?.version,
    entries.b2?.record?.output?.version,
    entries.b1?.record?.output?.version,
    entries.a?.record?.output?.version,
    entries.scope?.record?.scopeVersion,
  ];
  return candidates.find(isDigest) ?? null;
}
