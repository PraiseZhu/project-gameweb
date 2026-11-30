import { existsSync, lstatSync, realpathSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join, resolve, sep } from 'node:path';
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

function latestC3CheckDir(runDirReal) {
  let best = null;
  for (const name of readdirSync(runDirReal)) {
    const match = /^c3-check-(.+)$/.exec(name);
    if (!match) continue;
    const path = join(runDirReal, name);
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) throw corrupt(`轮次目录不能是符号链接: ${name}`);
    if (!stat.isDirectory()) continue;
    const mtime = stat.mtimeMs;
    if (!best || mtime > best.mtime) best = { dir: path, name, mtime };
  }
  return best;
}

function latestRoundDir(runDirReal, prefix) {
  let best = null;
  for (const name of readdirSync(runDirReal)) {
    const match = ROUND_DIR_RE.exec(name);
    if (!match || match[1] !== prefix) continue;
    const round = Number(match[2]);
    const path = join(runDirReal, name);
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) throw corrupt(`轮次目录不能是符号链接: ${name}`);
    if (!stat.isDirectory()) continue;
    if (!best || round > best.round) best = { round, dir: path, name };
  }
  return best;
}

function readStageRecordInDir(runDirReal, dir, label) {
  const path = join(dir, 'stage-record.json');
  if (!existsSync(path)) return null;
  const record = readJsonInside(runDirReal, path, label);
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

function outputArtifactReal(rootReal, dirPath, record, label) {
  const rel = record.output?.path;
  if (typeof rel !== 'string' || !rel) return null;
  const abs = resolve(dirPath, rel);
  return assertInsideDir(rootReal, abs, `${label} 成果文件`);
}

function approvalFingerprint(approvalDir) {
  const dirReal = realpathSync(approvalDir.dir);
  const recordPath = join(approvalDir.dir, 'stage-record.json');
  const record = readJsonInside(dirReal, recordPath, 'approval stage-record.json');
  const rel = record.output?.path;
  if (typeof rel !== 'string' || !rel) return null;
  const abs = resolve(approvalDir.dir, rel);
  assertInsideDir(dirReal, abs, 'approval 成果文件');
  // The fingerprint bound by the human confirmation is the *acceptance*
  // fingerprint stored inside the approval manifest, not the file digest.
  try {
    const manifest = JSON.parse(readFileSync(abs, 'utf8'));
    if (isDigest(manifest?.fingerprint)) return manifest.fingerprint;
  } catch {
    /* fall through to file digest */
  }
  return fileDigest(abs);
}

/**
 * Pure read-only scan of a one-page runDir.
 * Throws StateReadError only for corrupted / tampered layout (mapped by the adapter
 * to docs/cards/stage-record-corrupt.md) or missing runDir (mapped to missing-input).
 */
export function readOnePageState(runDir) {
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
  const runDirReal = realpathSync(absolute);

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
  const eRoot = existsSync(runDirReal + '.e') ? realpathSync(runDirReal + '.e') : null;
  const eDir = eRoot ? latestRoundDir(eRoot, 'e') : null;
  const xdsiteDir = latestRoundDir(runDirReal, 'xdsite-deploy');
  const gDir = latestRoundDir(runDirReal, 'g-package');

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

  const b3 = b3Dir ? readStageRecordInDir(runDirReal, b3Dir.dir, 'b3 stage-record.json') : null;
  const c1 = c1Dir ? readStageRecordInDir(runDirReal, c1Dir.dir, 'c1 stage-record.json') : null;
  const c2 = c2Dir ? readStageRecordInDir(runDirReal, c2Dir.dir, 'c2 stage-record.json') : null;
  const c3Dir = latestC3CheckDir(runDirReal);
  const c3 = c3Dir ? readStageRecordInDir(runDirReal, c3Dir.dir, 'c3 stage-record.json') : null;
  const c4 = c4Dir ? readStageRecordInDir(runDirReal, c4Dir.dir, 'c4 stage-record.json') : null;
  const e = eDir ? readStageRecordInDir(eRoot, eDir.dir, 'e stage-record.json') : null;
  const g = gDir ? readStageRecordInDir(runDirReal, gDir.dir, 'g-package stage-record.json') : null;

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
      const manifest = readJsonInside(runDirReal, manifestPath, 'xdsite-manifest.json');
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
    c4: c4 && c4Dir ? { dir: c4Dir, ...c4 } : null,
    d: d && dApproval ? { dir: dApproval, ...d, fingerprint: approvalFingerprint(dApproval) } : null,
    e: e && eDir ? { dir: eDir, ...e } : null,
    f: f && fApproval ? { dir: fApproval, ...f, fingerprint: approvalFingerprint(fApproval) } : null,
    xdsite: {
      build: xdsiteBuild,
      approval: xdsiteAppr && xdsiteApproval
        ? { dir: xdsiteApproval, ...xdsiteAppr, fingerprint: approvalFingerprint(xdsiteApproval) }
        : null,
    },
    g: g && gDir ? { dir: gDir, ...g } : null,
    h: null,
  };

  const stage = currentStage(entries);
  const fingerprint = computeFingerprint(entries);

  return {
    stage,
    status: statusFor(stage),
    fingerprint,
    rework_count: 0,
    runDir: runDirReal,
    runId,
    identity,
    scope: latestScope ? {
      path: latestScope.path,
      serial: latestScope.serial,
      scopeVersion: latestScope.record.scopeVersion,
      recordDigest: latestScope.record.recordDigest ?? null,
      fileKey: latestScope.record.fileKey ?? null,
      nodeId: latestScope.record.nodeId ?? null,
      fileVersion: latestScope.record.fileVersion ?? null,
      languages,
      baseLanguage,
      platform: latestScope.record.platform ?? null,
      link: latestScope.record.link ?? null,
    } : null,
    isMultilang,
    languages,
    baseLanguage,
    b2NeedsInput,
    b2Questions: b2Questions ?? null,
    entries,
  };
}

function currentStage(entries) {
  if (entries.g?.record?.result === 'pass') return 'G-passed';
  if (entries.g?.record?.result === 'needs-input') return 'G-needs-input';
  if (entries.g?.record?.result === 'stopped') return 'G-stopped';
  if (entries.xdsite.approval) return 'xdsite-approved';
  if (entries.xdsite.build) return 'xdsite-built';
  if (entries.f) return 'F-passed';
  if (entries.e?.record?.result === 'pass') return 'E-passed';
  if (entries.e?.record?.result === 'skipped') return 'E-skipped';
  if (entries.d) return 'D-passed';
  if (entries.c4?.record?.result === 'pass' || (entries.c3?.record?.result === 'pass' && entries.c2?.record?.result === 'pass')) return 'C4-passed';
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
  if (['D-passed', 'F-passed', 'xdsite-approved', 'G-passed'].includes(stage)) return 'complete';
  // Human gates where confirm must be accepted by the engine's approval-guard:
  if (['C4-passed', 'E-passed', 'xdsite-built', 'G-needs-input', 'G-stopped', 'A-scope-pending'].includes(stage)) {
    return 'awaiting_human';
  }
  if (stage === 'B2-needs-input') return 'awaiting_human';
  return 'running';
}

function computeFingerprint(entries) {
  const gate = entries.d?.fingerprint ?? entries.f?.fingerprint ?? entries.xdsite.approval?.fingerprint;
  if (gate) return gate;
  const candidates = [
    entries.g?.record?.output?.version,
    entries.xdsite.build?.sourceFingerprint ?? entries.xdsite.build?.manifestSha256,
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
  return candidates.find((value) => typeof value === 'string' && SHA256_RE.test(value)) ?? null;
}
