import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { readOnePageState, StateReadError } from './state-reader.mjs';
import { createCliRunner, renderCommand } from './cli-runner.mjs';

const SHA256_RE = /^[0-9a-f]{64}$/;
// Shared default for Figma-facing one-page CLIs (a:scope / b:extract):
// real pages can take ~27s just to download, well past one-page's own
// 20s DEFAULT_TIMEOUT_MS. Callers may override via options.timeoutMs.
const DEFAULT_FIGMA_TIMEOUT_MS = 120_000;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// ---------------------------------------------------------------------------
// credential materialization (adapter-owned temp area inside the runDir)
// ---------------------------------------------------------------------------

// Adapter-private scratch lives in the sibling <runDir>.wf-runner/, never
// inside the one-page runDir, so the runDir stays 100% read-only for us.
function runnerScratchDir(runDirReal) {
  const dir = `${runDirReal}.wf-runner`;
  mkdirSync(dir, { recursive: true });
  return dir;
}

function materializeCredential(runDirReal, name, payload) {
  const dir = runnerScratchDir(runDirReal);
  const bytes = Buffer.from(JSON.stringify(payload, null, 2) + '\n', 'utf8');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const path = join(dir, `${name}.json`);
  writeFileSync(path, bytes);
  return { path, sha256 };
}

// ---- Stage A two-step bootstrap scratch --------------------------------------
// The first a:scope call (validate) writes run.json inside the ALLOCATED run
// dir but never scope.vN/stage-A. The pending payload lives in the adapter's
// sibling scratch so both the allocated dir and the originally requested dir
// can resolve the human gate.
const A_SCOPE_PENDING_SCHEMA = 'wf-runner-a-scope-pending/v1';
const A_SCOPE_PENDING_FILE = 'a-scope-pending.json';
// Single-hop redirect marker: when the caller's scratch dir differs from the
// a:scope-allocated run dir, the scratch keeps ONLY this pointer and the state
// reader follows exactly one hop to the authoritative dir. No second pending
// copy exists to drift or deadlock.
const RUN_POINTER_SCHEMA = 'wf-runner-run-pointer/v1';
const RUN_POINTER_FILE = 'run-pointer.json';
function aScopePendingPath(runDirReal) { return join(runnerScratchDir(runDirReal), A_SCOPE_PENDING_FILE); }
function runPointerPath(runDirReal) { return join(runnerScratchDir(runDirReal), RUN_POINTER_FILE); }
function writeAScopePending(runDirReal, pending) {
  writeFileSync(aScopePendingPath(runDirReal), JSON.stringify(pending, null, 2) + '\n');
}
function writeRunPointer(runDirReal, targetRunDir) {
  writeFileSync(runPointerPath(runDirReal), JSON.stringify({
    schema: RUN_POINTER_SCHEMA,
    targetRunDir,
  }, null, 2) + '\n');
}
function clearAScopePending(runDirReal) {
  try { rmSync(aScopePendingPath(runDirReal)); } catch { /* absent */ }
}

// A reply to SHOW_CARD can arrive in a fresh CLI process. Keep incomplete
// inputs out of the run itself and separate from the validated human gate.
function scopeInputPath(runDir) {
  const dir = runDir + '.wf-runner';
  const path = join(dir, 'a-scope-input.json');
  if (lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink()
      || lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new StateReadError('范围补问记录不能经过符号链接');
  }
  return path;
}

// Only node-id is needed from the query. Do not save sharing parameters.
function draftLink(raw) {
  if (!URL.canParse(raw)) return '';
  const url = new URL(raw);
  if (!['https:', 'http:'].includes(url.protocol)) return '';
  const node = url.searchParams.get('node-id');
  url.username = url.password = url.hash = url.search = '';
  if (node) url.searchParams.set('node-id', node);
  return url.href;
}

// Resolve the run-root one-page CLIs expect: --run-root <dir containing runs/>.
// Explicit options.runRoot wins; otherwise a runDir already inside runs/
// implies its grandparent. Returns null when neither applies (callers decide).
function inferRunRoot(runDir, options = {}) {
  if (typeof options?.runRoot === 'string' && options.runRoot.trim()) return options.runRoot;
  if (typeof runDir === 'string' && basename(dirname(runDir)) === 'runs') {
    return dirname(dirname(runDir));
  }
  return null;
}

// Merge adapter options the same way planNext does: explicit call options win,
// persisted state.options keep values from earlier turns.
function mergedOptions(state, options) {
  return { ...(state?.options ?? {}), ...(options ?? {}) };
}

const G_OUTCOME_FILE = 'g-outcome.json';
function gOutcomePath(runDirReal) { return join(runnerScratchDir(runDirReal), G_OUTCOME_FILE); }
function writeGOutcome(runDirReal, parsed) {
  writeFileSync(gOutcomePath(runDirReal), JSON.stringify({
    status: parsed.status ?? parsed.result,
    fingerprint: parsed.fingerprint ?? null,
    warnings: parsed.warnings ?? null,
    top10: parsed.top10 ?? null,
    totalBytes: parsed.totalBytes ?? null,
    problems: parsed.problems ?? null,
    reason: parsed.reason ?? null,
    severity: parsed.severity ?? null,
  }, null, 2) + '\n');
}
function clearGOutcome(runDirReal) {
  try { rmSync(gOutcomePath(runDirReal)); } catch { /* absent */ }
}
export function readGOutcome(runDirReal) {
  try {
    const parsed = JSON.parse(readFileSync(gOutcomePath(runDirReal), 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch { return null; }
}

function parseJsonResult(stdout) {
  const text = String(stdout ?? '').trim();
  if (!text) return null;
  const first = text.indexOf('{');
  const last = text.lastIndexOf('}');
  if (first < 0 || last <= first) return null;
  try {
    return JSON.parse(text.slice(first, last + 1));
  } catch {
    return null;
  }
}

function firstLine(text) {
  return String(text ?? '').split('\n').map((line) => line.trim()).find(Boolean) ?? '';
}

function isDigest(value) {
  return typeof value === 'string' && SHA256_RE.test(value);
}

// ---------------------------------------------------------------------------
// adapter factory
// ---------------------------------------------------------------------------

export function createOnePageAdapter({ onePageDir, execCli, options = {} } = {}) {
  const runner = createCliRunner({ onePageDir, execCli });
  runner.options = options;

  function cmd(binName, args = []) {
    return renderCommand(binName, args, { onePageDir: runner.onePageDir });
  }

  // ---- upstream credential flags -------------------------------------------

  // Flags every D-and-later command re-declares. c4 falls back to c3's check
  // evidence (same kind c-single-page) when no C4 patch round exists.
  function baseUpstreamArgs(state) {
    const e = state.entries;
    const check = e.c4 ?? e.c3;
    if (!check) throw new Error('缺少 C 检查环节记录 (c3/c4)');
    // P0-2: when a C4 patch round exists, its build/ holds the patched page
    // pack AND a recomputed page.version; bind the patched values, never the
    // stale C2 ones.
    const pagePack = e.c4?.build?.pagePack ?? e.c4?.pagePack ?? e.c2.dir.dir;
    const pageVersion = e.c4?.build?.pageVersion ?? e.c2.record.output.version;
    const args = [
      '--check', check.path,
      '--check-version', check.record.output.version,
      '--page-pack', pagePack,
      '--page-version', pageVersion,
      '--scope-version', state.scope.scopeVersion,
      '--handoff-pack', e.b3.dir.dir,
      '--handoff-version', e.b3.record.output.version,
      '--assets-pack', e.c1.dir.dir,
      '--assets-version', e.c1.record.output.version,
      '--assets-sha256', e.c1.record.output.digest,
    ];
    if (state.options?.consumerContract) {
      args.push('--consumer-contract', state.options.consumerContract);
    }
    return args;
  }

  // adds --approval/--approval-version for D+ commands
  function approvalArgs(state) {
    const e = state.entries;
    return [...baseUpstreamArgs(state), '--approval', e.d.path, '--approval-version', e.d.record.output.version];
  }

  function siteArgs(state) {
    const e = state.entries;
    const args = approvalArgs(state);
    if (state.isMultilang) {
      args.push('--e-record', e.e.path, '--e-version', e.e.record.output.version);
      if (e.f) args.push('--f-record', e.f.path, '--f-version', e.f.record.output.version);
      if (state.options?.stripRecord && state.options?.stripVersion) {
        args.push('--strip-record', state.options.stripRecord, '--strip-version', state.options.stripVersion);
      }
    }
    return args;
  }

  // ---- physically-separated output dirs -------------------------------------
  // c1/c2/c4 live inside the runDir, so D/F/xdsite approvals and E/G/xdsite
  // outputs must go to siblings of the runDir (not inside it).

  function approvalOutputDir(state, gate) {
    const parent = dirname(state.runDir);
    const base = `${basename(state.runDir)}.confirm-${gate}`;
    let round = 1;
    let candidate = join(parent, base);
    while (existsSync(candidate)) {
      round += 1;
      candidate = join(parent, `${base}.r${round}`);
    }
    return candidate;
  }

  function eRunDir(state) { return `${state.runDir}.e`; }
  function gOutputParent(state) { return `${state.runDir}.g`; }
  function xdsiteOutputParent(state) { return `${state.runDir}.xdsite`; }
  // one-page resolves --output via realpath on the deepest existing ancestor,
  // so the sibling parent must exist before the CLI runs.
  function ensureDir(path) { mkdirSync(path, { recursive: true }); return path; }

  // ---- detectState -----------------------------------------------------------

  async function detectState(runDir) {
    const state = readOnePageState(runDir, runner.options ?? {});
    state.options = state.options ?? {};
    return state;
  }

  // ---- planNext ---------------------------------------------------------------

  function planNext(state, options = {}) {
    state.options = { ...state.options, ...options };
    const st = state.stage;
    const e = state.entries;

    switch (st) {
      case 'empty': {
        // Stage A cold start: a complete scope input lets the runner drive the
        // a:scope validate step itself instead of bouncing back to the model.
        const merged = mergedOptions(state, options);
        const inputPath = scopeInputPath(state.runDir);
        let previous = existsSync(inputPath) ? JSON.parse(readFileSync(inputPath, 'utf8')) : {};
        const url = String(merged.url ?? previous.url ?? '').trim();
        const link = draftLink(url);
        if (previous.url && link !== previous.url) {
          // A failed validation of a replacement page must not revive the old one.
          previous = {};
          if (!options.status) rmSync(inputPath, { force: true });
        }
        const raw = merged.languages ?? previous.languages;
        const languages = Array.isArray(raw) ? raw
          : (typeof raw === 'string' && raw.trim() ? raw.split(',').map((s) => s.trim()) : []);
        const baseLanguage = String(merged.baseLanguage ?? previous.baseLanguage ?? '').trim();
        const platform = String(merged.platform ?? previous.platform ?? '').trim();
        const missing = [];
        if (!url) missing.push('Figma 页面链接');
        if (!languages.length) missing.push('交付语言');
        if (languages.length > 1 && !baseLanguage) missing.push('基础语言（从已选语言中选择一种）');
        if (!platform) missing.push('端别（pc、mobile 或 pc+mobile）');
        if (!missing.length) {
          // The a:scope validate step needs a run-root (a dir that contains
          // runs/). Caller-supplied runRoot wins; a runDir already inside
          // runs/ implies its grandparent; otherwise the requested dir itself
          // becomes the root so a fresh runs/<runId> is allocated under it.
          const runRoot = inferRunRoot(state.runDir, merged) ?? state.runDir;
          const args = [
            '--url', url,
            '--languages', languages.join(','),
            // Let A validate the language code and infer a missing single-language base.
            ...(baseLanguage ? ['--base-language', baseLanguage] : []),
            '--platform', platform,
            '--run-root', runRoot,
          ];
          // Reuse an already-allocated run dir only when it actually owns a
          // run identity; a bare scratch dir must let a:scope allocate.
          if (existsSync(join(state.runDir, 'run.json'))) {
            args.push('--run-dir', state.runDir);
          }
          if (merged.envFile) args.push('--env-file', merged.envFile);
          args.push('--timeout-ms', String(merged.timeoutMs ?? DEFAULT_FIGMA_TIMEOUT_MS));
          return {
            stage: 'A',
            action: 'RUN_NEXT',
            run_dir: runRoot,
            summary: 'Stage A cold start: run a:scope step 1 to produce the scope summary + fingerprint for human confirmation',
            command: cmd('a-scope', args),
            autoChain: true,
            executeOnStart: true,
            step: { bin: 'a-scope', args, stage: 'A', coldStart: true },
          };
        }
        if (!options.status && (url || languages.length || baseLanguage || platform)) {
          runnerScratchDir(state.runDir);
          writeFileSync(inputPath, JSON.stringify({ url: link, languages, baseLanguage, platform }), { mode: 0o600 });
        }
        return {
          stage: 'A',
          action: 'SHOW_CARD',
          summary: '请补充' + missing.join('、') + '。',
          card_spec: 'scope-confirm',
          reason: 'no scope record found in runDir',
        };
      }

      case 'A-scope-pending': {
        const scope = state.scope;
        const lines = [
          'A 范围校验摘要已生成待确认；用户明确确认后由 confirm 走第二步写记录。',
        ];
        if (scope?.link) lines.push('link: ' + scope.link);
        if (scope?.fileVersion) lines.push('fileVersion: ' + scope.fileVersion);
        if (Array.isArray(scope?.languages) && scope.languages.length) {
          lines.push('languages: ' + scope.languages.join(','));
        }
        if (scope?.baseLanguage) lines.push('baseLanguage: ' + scope.baseLanguage);
        if (scope?.platform) lines.push('platform: ' + scope.platform);
        lines.push('runDir: ' + (scope?.pendingRunDir ?? state.runDir));
        if (scope?.fingerprintPrefix) lines.push('fingerprintPrefix: ' + scope.fingerprintPrefix);
        if (state.fingerprint) lines.push('fingerprint: ' + state.fingerprint);
        return {
          stage: 'A',
          action: 'SHOW_CARD',
          run_dir: scope?.pendingRunDir ?? state.runDir,
          summary: lines.join('\n'),
          card_spec: 'scope-confirm',
          reason: 'scope validate summary pending human confirmation',
        };
      }

      case 'A-passed': {
        const mergedA = mergedOptions(state, options);
        const args = ['--run-dir', state.runDir];
        const rrA = inferRunRoot(state.runDir, mergedA);
        if (rrA) args.push('--run-root', rrA);
        if (mergedA.envFile) args.push('--env-file', mergedA.envFile);
        args.push('--timeout-ms', String(mergedA.timeoutMs ?? DEFAULT_FIGMA_TIMEOUT_MS));
        return run('B1', 'B1 抽取设计稿清单与快照', 'b-extract', args);
      }

      case 'B1-passed': {
        const mergedB = mergedOptions(state, options);
        const args = ['--run-dir', state.runDir];
        const rrB = inferRunRoot(state.runDir, mergedB);
        if (rrB) args.push('--run-root', rrB);
        if (mergedB.envFile) args.push('--env-file', mergedB.envFile);
        if (mergedB.l10nSnapshot) args.push('--l10n-snapshot', mergedB.l10nSnapshot);
        return run('B2', 'B2 收集补充说明与待答问题', 'b-supplement', args);
      }

      case 'B2-needs-input': {
        const count = Array.isArray(state.b2Questions) ? state.b2Questions.length : 0;
        const questionsPath = state.entries?.b2?.questionsPath ?? null;
        return {
          stage: 'B2',
          action: 'SHOW_CARD',
          summary: `B2 有 ${count || '若干'} 项必需信息待用户确认（needs-input），请展示 b2 卡片并用 b:answer 回填`
            + (questionsPath ? `\nquestionsPath: ${questionsPath}` : ''),
          card_spec: 'b2-needs-input',
          reason: 'B2 result=needs-input',
        };
      }

      case 'B2-passed': {
        const args = ['--run-dir', state.runDir, '--b2-version', e.b2.record.output.version];
        return run('B3', 'B3 出交接包', 'b-handoff', args);
      }

      case 'B3-passed': {
        const args = [
          '--pack', e.b3.dir.dir,
          '--expect-version', e.b3.record.output.version,
          '--scope-version', state.scope.scopeVersion,
          ...(state.options?.consumerContract ? ['--consumer-contract', state.options.consumerContract] : []),
          '--run-dir', state.runDir,
        ];
        return run('C1', 'C1 导出素材包', 'c-assets', args);
      }

      case 'C1-passed': {
        const args = [
          '--pack', e.b3.dir.dir,
          '--expect-version', e.b3.record.output.version,
          '--scope-version', state.scope.scopeVersion,
          ...(state.options?.consumerContract ? ['--consumer-contract', state.options.consumerContract] : []),
          '--assets-pack', e.c1.dir.dir,
          '--assets-version', e.c1.record.output.version,
          '--assets-sha256', e.c1.record.output.digest,
          '--run-dir', state.runDir,
        ];
        return run('C2', 'C2 生成单语言页面', 'c-generate', args);
      }

      case 'C2-passed': {
        const args = [
          '--pack', e.c2.dir.dir,
          '--expect-version', e.c2.record.output.version,
          '--scope-version', state.scope.scopeVersion,
          '--out', state.runDir,
          ...(e.b3 ? ['--handoff-pack', e.b3.dir.dir] : []),
          ...(state.options?.consumerContract ? ['--consumer-contract', state.options.consumerContract] : []),
          ...(options.references ? ['--references', options.references] : []),
          ...(options.referencesSha256 ? ['--references-sha256', options.referencesSha256] : []),
        ];
        return run('C3', 'C3 自动检查页面（内嵌修复循环）', 'c-check', args);
      }

      case 'C4-passed':
        return {
          stage: 'D',
          action: 'WAIT_HUMAN',
          summary: 'D 第一验收停靠点：先运行 d:preview 供设计师验收，用户明确确认后 confirm'
            + (state.fingerprint ? '（fingerprint: ' + state.fingerprint + '）' : ''),
          preview_url: options.dPreviewUrl ?? null,
          reason: 'awaiting human confirmation for d:approve',
        };

      case 'D-passed': {
        if (!state.isMultilang) {
          if (options.skipXdsite) return gPlan(state, options, { skipXdsite: true });
          const args = [...siteArgs(state), '--output', ensureDir(xdsiteOutputParent(state))];
          return run('xdsite', '单语跳过 E/F，进入 xdsite 需求方预览构建', 'xdsite-build', args);
        }
        const args = [...approvalArgs(state), '--run-dir', ensureDir(eRunDir(state))];
        return run('E', '多语进入 E 多语言构建', 'e-build', args);
      }

      case 'E-passed':
      case 'E-skipped':
        return {
          stage: 'F',
          action: 'WAIT_HUMAN',
          summary: 'F 第二验收停靠点：先运行 f:preview 供设计师验收，用户明确确认后 confirm'
            + (state.fingerprint ? '（fingerprint: ' + state.fingerprint + '）' : ''),
          preview_url: options.fPreviewUrl ?? null,
          reason: 'awaiting human confirmation for f:approve',
        };

      case 'F-passed': {
        const args = [...siteArgs(state), '--output', ensureDir(xdsiteOutputParent(state))];
        return run('xdsite', 'F 已通过，进入 xdsite 需求方预览构建', 'xdsite-build', args);
      }

      case 'xdsite-built':
        return {
          stage: 'xdsite',
          action: 'WAIT_HUMAN',
          summary: 'xdsite 部署/终审停靠点：请完成 deploy + approve，用户明确确认后 confirm'
            + (state.fingerprint ? '（fingerprint: ' + state.fingerprint + '）' : ''),
          preview_url: options.previewUrl ?? null,
          reason: 'awaiting human deployment & stakeholder approve',
        };

      case 'xdsite-approved':
        return gPlan(state, options, { skipXdsite: false });

      case 'G-needs-input':
        return {
          stage: 'G',
          action: 'WAIT_HUMAN',
          summary: 'G 超限待确认：请核对 g-report 超限明细与指纹，明确确认后 confirm',
          reason: 'g-package returned needs-input (size/over-limit)',
        };

      case 'G-stopped':
        return {
          stage: 'G',
          action: 'WAIT_HUMAN',
          summary: 'G 已停止：交付清洁度或核验未通过，请核对 g-report 后决定返工',
          reason: 'g-package returned stopped',
        };

      case 'G-passed':
        return {
          stage: 'H',
          action: 'WAIT_HUMAN',
          summary: 'G 交付包已通过；请设计师/负责人明确确认冻结发布并提供 slug 与 version 后调用 confirm'
            + (state.fingerprint ? '（fingerprint: ' + state.fingerprint + '）' : ''),
          reason: 'awaiting human freeze confirmation (h-freeze gate)',
        };

      case 'H-passed': {
        const h = state.entries?.h;
        return {
          stage: 'H',
          action: 'WAIT_HUMAN',
          done: true,
          summary: `H freeze delivered: ${h?.slug ?? ''}-${h?.release ?? ''} pack ${h?.pack ?? ''}`,
          reason: 'terminal h-freeze delivered',
        };
      }

      default:
        return {
          stage: st,
          action: 'WAIT_HUMAN',
          summary: `未知阶段 ${st}，留人工判断`,
          reason: 'unrecognized stage',
        };
    }
  }

  function run(stage, summary, bin, args) {
    return {
      stage,
      action: 'RUN_NEXT',
      summary,
      command: cmd(bin, args),
      autoChain: true,
      step: { bin, args, stage },
    };
  }

  function gPlan(state, options, { skipXdsite = false } = {}) {
    const e = state.entries;
    const args = [
      ...siteArgs(state),
      ...(skipXdsite ? ['--skip-xdsite'] : ['--xdsite-record', e.xdsite.approval.path, '--xdsite-version', e.xdsite.approval.record.output.version]),
      ...(options.skipConfirmation ? ['--skip-confirmation', options.skipConfirmation] : []),
      ...(options.skipConfirmationSha256 ? ['--skip-confirmation-sha256', options.skipConfirmationSha256] : []),
      ...(options.sizeConfirmation ? ['--size-confirmation', options.sizeConfirmation] : []),
      ...(options.sizeConfirmationSha256 ? ['--size-confirmation-sha256', options.sizeConfirmationSha256] : []),
      '--output', ensureDir(gOutputParent(state)),
    ];
    return run('G', skipXdsite ? '获明确同意后跳过 xdsite，进入 G 干净交付包' : 'xdsite 已签发，进入 G 干净交付包', 'g-package', args);
  }

  // ---- planRework -------------------------------------------------------------

  async function planRework(state, feedback = {}) {
    return routeRework(state, feedback);
  }


  // ---- rework routing ---------------------------------------------------------

  const MANUAL_EDIT_FILE_RE = /(^|\/|\\)page\/(css|js)\/|(^|\/|\\)page\/[^\/\\]+\.html$|styles\.css|mobile\.css|locales\.css|main\.js/;

  // Hard gate: any feedback that tries to hand-edit produced deliverables is
  // BLOCKED outright (never suggest a direct-edit command).
  function blocksManualEdit(feedback) {
    if (!isPlainObject(feedback)) return null;
    if (feedback.directEdit === true || feedback.manualEdit === true || feedback.mode === 'manual-edit') {
      return 'feedback requests a direct manual edit of deliverables';
    }
    const targets = []
      .concat(Array.isArray(feedback.files) ? feedback.files : [])
      .concat(typeof feedback.path === 'string' ? [feedback.path] : [])
      .concat(typeof feedback.file === 'string' && !feedback.scope ? [feedback.file] : []);
    for (const row of targets) {
      const p = String(row?.path ?? row ?? '');
      if (MANUAL_EDIT_FILE_RE.test(p.replaceAll('\\', '/'))) {
        return `feedback targets deliverable file ${p}`;
      }
    }
    return null;
  }

  function conflict(reason, summary) {
    return {
      stage: 'unknown',
      action: 'WAIT_HUMAN',
      summary: summary ?? '返工反馈存在冲突/新需求/不明确，需人工裁决',
      read_doc: 'rework-conflict',
      reason,
      ambiguous: true,
    };
  }

  function routeTo(stage, summary, bin, args, reworkTarget) {
    return {
      stage,
      action: 'RUN_NEXT',
      summary,
      command: cmd(bin, args),
      rework_target: reworkTarget ?? stage,
      autoChain: true,
      step: { bin, args, stage },
    };
  }

  // C4 patch input: design instruction (d:accept --design) or b-delta pack.
  function c4Args(state, { deltaPack, deltaVersion, designPath, designSha256, decisionChoice, decisionFingerprint } = {}) {
    const e = state.entries;
    const check = e.c4 ?? e.c3;
    const pagePack = e.c4?.build?.pagePack ?? e.c4?.pagePack ?? e.c2.dir.dir;
    const pageVersion = e.c4?.build?.pageVersion ?? e.c2.record.output.version;
    const args = [
      '--base-check', check.path,
      '--base-check-version', check.record.output.version,
      '--page-pack', pagePack,
      '--page-version', pageVersion,
      '--scope-version', state.scope.scopeVersion,
      '--handoff-pack', e.b3.dir.dir,
      '--run-dir', state.runDir,
    ];
    if (state.options?.consumerContract) args.push('--consumer-contract', state.options.consumerContract);
    if (deltaPack && deltaVersion) args.push('--delta-pack', deltaPack, '--delta-version', deltaVersion);
    if (designPath && designSha256) args.push('--design', designPath, '--design-sha256', designSha256);
    if (decisionChoice) args.push('--decision', decisionChoice);
    if (decisionFingerprint) args.push('--decision-fingerprint', decisionFingerprint);
    return args;
  }

  // E rebuild: re-run e-build binding the PREVIOUS e round (--previous-e) plus
  // optional locale locks produced by an earlier F edit.
  function eArgs(state, { localeLocks, localeLocksSha256 } = {}) {
    const e = state.entries;
    const args = [...approvalArgs(state), '--run-dir', state.runDir];
    if (e.e) args.push('--previous-e', e.e.path, '--previous-e-version', e.e.record.output.version);
    if (localeLocks && localeLocksSha256) {
      args.push('--locale-locks', localeLocks, '--locale-locks-sha256', localeLocksSha256);
    }
    return args;
  }

  function bDeltaArgs(state) {
    const e = state.entries;
    const args = [
      '--run-dir', state.runDir,
      '--base-pack', e.b3.dir.dir,
      '--expect-version', e.b3.record.output.version,
      '--scope-version', state.scope.scopeVersion,
    ];
    if (state.options?.consumerContract) args.push('--consumer-contract', state.options.consumerContract);
    return args;
  }

  // d:accept --design flag set (shared base upstream flags, no output dir).
  function designInstructionArgs(state) {
    const e = state.entries;
    const check = e.c4 ?? e.c3;
    const pagePack = e.c4?.build?.pagePack ?? e.c4?.pagePack ?? e.c2.dir.dir;
    const pageVersion = e.c4?.build?.pageVersion ?? e.c2.record.output.version;
    return [
      '--check', check.path,
      '--check-version', check.record.output.version,
      '--page-pack', pagePack,
      '--page-version', pageVersion,
      '--scope-version', state.scope.scopeVersion,
    ];
  }

  // Resolve xdsite comment triage: either consume a caller-supplied
  // onepage-xdsite-triage/v1 object (feedback.triage), or run the real
  // xdsite-triage bin black-box over provided comments/batches paths.
  function resolveTriage(state, feedback) {
    if (isPlainObject(feedback.triage) && feedback.triage.schema === 'onepage-xdsite-triage/v1') {
      // P1-1: a caller-injected triage must be bound to the CURRENT build's
      // manifestSha256, else it is stale and must fail closed.
      const build = state.entries?.xdsite?.build;
      const triageSha = feedback.triage.manifestSha256;
      if (!build || !isDigest(triageSha) || triageSha !== build.manifestSha256) {
        return { error: conflict('xdsite triage manifestSha256 缺失或与当前 build 不符（陈旧归类）') };
      }
      return { comments: feedback.triage.comments ?? [] };
    }
    const batches = Array.isArray(feedback.comments) ? feedback.comments
      : Array.isArray(feedback.batches) ? feedback.batches : null;
    if (batches) {
      const build = state.entries?.xdsite?.build;
      if (!build) return { error: conflict('xdsite 缺 build 轮次，无法归类评论') };
      const args = [
        '--round-dir', build.dir,
        '--manifest-sha256', build.manifestSha256,
        ...batches.flatMap((p) => ['--comments', p]),
      ];
      if (feedback.decisions) args.push('--decisions', feedback.decisions);
      const result = runner.run('xdsite-triage', args);
      if (!result.ok) {
        return { error: conflict('xdsite-triage CLI 执行失败', `xdsite-triage 失败: ${firstLine(result.stderr) || firstLine(result.stdout)}`) };
      }
      const parsed = parseJsonResult(result.stdout);
      if (parsed?.schema !== 'onepage-xdsite-triage/v1') {
        return { error: conflict('xdsite-triage 输出非 onepage-xdsite-triage/v1') };
      }
      return { comments: parsed.comments ?? [] };
    }
    return { comments: [] };
  }

  function routeRework(state, feedback) {
    const st = state.stage;

    // Hard gate first: hand-editing deliverables is never a rework route.
    const blocked = blocksManualEdit(feedback);
    if (blocked) {
      return {
        stage: st,
        action: 'BLOCKED',
        summary: '严禁手改成品；返工只能走 b-delta/c-patch/e-build 受控链',
        read_doc: 'manual-edit-forbidden',
        reason: blocked,
      };
    }

    switch (st) {
      // ---- D acceptance gate (C4-passed / D-passed) -------------------------
      case 'C4-passed':
      case 'D-passed': {
        const kind = feedback.kind ?? feedback.type;
        const conflicted = feedback.conflict === true || feedback.newRequirement === true
          || feedback.ambiguous === true || kind === 'conflict' || kind === 'newRequirement';
        if (conflicted) return conflict('D 返工反馈存在冲突或新需求，需人工裁决');

        // Figma source changed -> a delta pack must exist, else wait for b-delta.
        const deltaPack = feedback.deltaPack ?? feedback.delta?.pack;
        const deltaVersion = feedback.deltaVersion ?? feedback.delta?.version;
        if (kind === 'figma-delta' || deltaPack || feedback.figmaDelta === true) {
          if (deltaPack && isDigest(deltaVersion)) {
            return routeTo('C4', 'Figma 源稿变更 -> c-patch 局部点改 (C4)', 'c-patch',
              c4Args(state, { deltaPack, deltaVersion, decisionChoice: feedback.decision, decisionFingerprint: feedback.decisionFingerprint }), 'C4');
          }
          // No delta pack yet: surface the real b-delta command (fail-closed wait).
          return {
            stage: 'B4',
            action: 'WAIT_HUMAN',
            summary: 'Figma 源稿变更但尚无 delta 包；请先执行 b-delta 增量抓取后再返工',
            command: cmd('b-delta', bDeltaArgs(state)),
            rework_target: 'B4',
            reason: 'delta pack missing for figma-delta rework',
            ambiguous: true,
          };
        }

        // Designer local tweak -> d:accept --design binds a fingerprint-scoped
        // instruction first; its path+sha then feed c-patch --design.
        const designPath = feedback.design ?? feedback.designPath;
        const designSha256 = feedback.designSha256 ?? feedback.designSha;
        if (kind === 'design' || designPath) {
          if (designPath && isDigest(designSha256)) {
            return routeTo('C4', '设计师局部微调 -> c-patch --design (C4)', 'c-patch',
              c4Args(state, { designPath, designSha256 }), 'C4');
          }
          return {
            stage: 'D',
            action: 'WAIT_HUMAN',
            summary: '设计师局部微调需先用 d:accept --design 绑定当前验收指纹，再交 c-patch',
            command: cmd('d-accept', ['accept', ...designInstructionArgs(state), '--design', designPath ?? '<design.json>', '--design-sha256', designSha256 ?? '<sha256>']),
            rework_target: 'D',
            reason: 'design instruction not yet bound (missing design/designSha256)',
            ambiguous: true,
          };
        }
        return conflict('D 返工反馈不明确（缺锚点/kind），无法安全分流');
      }

      // ---- F multi-language gate (E-passed / E-skipped / F-passed) ---------
      case 'E-passed':
      case 'E-skipped':
      case 'F-passed': {
        const scope = feedback.scope ?? feedback.kind;
        const conflicted = feedback.conflict === true || feedback.newRequirement === true || feedback.ambiguous === true;
        if (conflicted) return conflict('F 返工反馈存在冲突或新需求，需人工裁决');
        const removed = state.entries?.f?.binding?.removed === true;

        if (scope === 'shared') {
          const file = feedback.file;
          const note = feedback.note;
          if (!['styles.css', 'mobile.css', 'locales.css', 'main.js'].includes(file) || typeof note !== 'string' || !note.trim()) {
            return conflict('F shared 回改缺少合法 file 或非空 note');
          }
          // shared CSS/JS -> back to C4, then E must be re-run after.
          return routeTo('C4', `F 共用回改(${file}) -> 回 C4 点改，随后需重跑 E`, 'c-patch',
            c4Args(state, { designPath: feedback.design, designSha256: feedback.designSha256 }), 'C4');
        }
        if (scope === 'locale') {
          if (removed || !Array.isArray(feedback.rows) || !feedback.rows.length) {
            return conflict('F locale 回改：未剥离语言包且 rows 为空/非法');
          }
          // Precise E rebuild with locale locks; never back to C4.
          return routeTo('E', 'F 语言包局部手调 -> 精准重跑 E（带 locale locks）', 'e-build',
            eArgs(state, { localeLocks: feedback.localeLocks, localeLocksSha256: feedback.localeLocksSha256 }), 'E');
        }
        if (scope === 'strip-lang') {
          const lang = feedback.lang;
          const decision = feedback.decision;
          const decisionSha256 = feedback.decisionSha256;
          if (lang && decision && isDigest(decisionSha256)) {
            const args = [...siteArgs(state), 'strip-lang', '--lang', lang, '--decision', decision, '--decision-sha256', decisionSha256, '--output', approvalOutputDir(state, 'f-strip')];
            return routeTo('F', `剥离语言包 ${lang} -> f:accept strip-lang`, 'f-accept', args, 'F');
          }
          return conflict('F strip-lang 缺完整 lang 或绑定 decision/decisionSha256');
        }
        return conflict(`F 返工未知 scope: ${String(scope)}`);
      }

      // ---- xdsite stakeholder gate ------------------------------------------
      case 'xdsite-built':
      case 'xdsite-approved': {
        const triage = resolveTriage(state, feedback);
        if (triage.error) return triage.error;
        const comments = triage.comments;
        if (!Array.isArray(comments) || !comments.length) {
          return conflict('xdsite 评论归类为空，需人工裁决', 'xdsite 评论为空，无法自动分流');
        }
        const manual = comments.filter((c) => c.route === 'manual' || (c.conflicts?.length ?? 0) > 0
          || c.decision?.conflict || c.decision?.newRequirement || !['C4-then-E', 'E', 'manual'].includes(c.route));
        if (manual.length) {
          const ids = manual.map((c) => c.commentId).join(', ');
          return conflict(`xdsite 评论需人工裁决: ${ids}`, `xdsite 评论含冲突/人工裁决项 (${ids})`);
        }
        const routes = new Set(comments.map((c) => c.route));
        if (routes.has('C4-then-E')) {
          const summary = state.isMultilang
            ? 'xdsite 评论命中共用规则 -> 回 C4 点改，随后重跑 E'
            : 'xdsite 评论命中共用规则 -> 回 C4 点改（单语回 D->xdsite）';
          return routeTo('C4', summary, 'c-patch', c4Args(state, {}), 'C4');
        }
        if (routes.size === 1 && routes.has('E')) {
          return routeTo('E', 'xdsite 评论均为语言包调整 -> 精准重跑 E', 'e-build', eArgs(state, {}), 'E');
        }
        return conflict('xdsite 评论路由组合不明确');
      }

      // ---- G defect stop ----------------------------------------------------
      case 'G-stopped': {
        const outcome = state.gOutcome ?? {};
        const problems = Array.isArray(outcome.problems) ? outcome.problems : [];
        const routes = new Set(problems.map((p) => p?.returnTo).filter(Boolean));
        const conflicted = feedback.conflict === true || feedback.newRequirement === true || feedback.ambiguous === true;
        if (conflicted) return conflict('G-stopped 返工反馈冲突/新需求');
        if (routes.size === 1 && routes.has('C4')) {
          return routeTo('C4', 'G 缺陷(audit/verify)归属 C4 -> 回 C4 点改', 'c-patch', c4Args(state, {}), 'C4');
        }
        if (routes.size === 1 && routes.has('E')) {
          return routeTo('E', 'G 缺陷归属 E -> 精准重跑 E', 'e-build', eArgs(state, {}), 'E');
        }
        // fail-closed: mixed/unknown defect routes wait for human with the
        // g-outcome diagnostic summary attached.
        return {
          stage: 'G',
          action: 'WAIT_HUMAN',
          summary: 'G stopped, awaiting human: ' + (outcome.reason ?? problems.map((p) => p?.reason).filter(Boolean).join('; ') ?? 'unknown defect'),
          read_doc: 'rework-conflict',
          reason: 'g-stopped defect route ambiguous',
          ambiguous: true,
        };
      }

      default:
        return conflict(`阶段 ${st} 不支持自动返工分流`);
    }
  }

  // ---- executeStep --------------------------------------------------------------

  async function executeStep(step, ctx = {}) {
    const { state, credential, options = {} } = ctx;
    if (step?.type === 'confirm') {
      return executeConfirm(state, credential, options);
    }
    const binName = step?.bin;
    const args = step?.args ?? [];
    if (!binName) throw new Error('executeStep requires step.bin');
    const result = runner.run(binName, args);
    const handled = handleCliResult(binName, result, state);
    if (step.coldStart && handled.runDir) rmSync(scopeInputPath(state.runDir), { force: true });
    return handled;
  }

  function handleCliResult(binName, result, state) {
    const parsed = parseJsonResult(result.stdout);
    const status = parsed?.status ?? parsed?.result;
    // Stage A cold start: a:scope's validate step returns the allocated runDir
    // + scope fingerprint but writes no scope record. Persist the pending
    // payload in BOTH the allocated dir's and the requested dir's sibling
    // scratch so a weak model can keep passing either path. Compare REAL paths
    // so junction/8.3 aliasing cannot bypass the mirror.
    if (binName === 'a-scope' && result.ok && parsed?.ok === true
        && parsed.step === 'validate' && isDigest(parsed.fingerprint)) {
      const allocatedDir = typeof parsed.runDir === 'string' && parsed.runDir.trim()
        ? realpathSync(resolve(parsed.runDir))
        : null;
      if (allocatedDir) {
        const pending = {
          schema: A_SCOPE_PENDING_SCHEMA,
          summary: parsed.summary ?? {},
          fingerprint: parsed.fingerprint,
          fingerprintPrefix: parsed.fingerprintPrefix ?? null,
          runDir: allocatedDir,
          runId: parsed.runId ?? null,
          runRoot: inferRunRoot(allocatedDir, state?.options ?? {})
            ?? (state?.runDir ? resolve(state.runDir) : null),
        };
        // Authoritative pending lives ONLY at the allocated dir; the caller's
        // scratch gets a single-hop run-pointer instead of a second pending
        // copy (two drifting copies deadlocked mixed-path confirm flows).
        writeAScopePending(allocatedDir, pending);
        if (state?.runDir) {
          const callerReal = realpathSync(resolve(state.runDir));
          if (callerReal !== allocatedDir) {
            writeRunPointer(callerReal, allocatedDir);
          }
        }
        return { ok: true, result, parsed, runDir: allocatedDir };
      }
    }
    // g-package writes nothing to disk for needs-input/stopped; persist the
    // terminal outcome so the next detectState exposes the human gate.
    if (binName === 'g-package' && state?.runDir
        && (status === 'needs-input' || status === 'stopped')) {
      writeGOutcome(state.runDir, parsed ?? { status });
      return { ok: true, result, parsed, terminal: status };
    }
    if (binName === 'g-package' && status === 'pass' && state?.runDir) {
      clearGOutcome(state.runDir);
    }
    if (!result.ok) {
      throw cliError(binName, result, parsed);
    }
    if (parsed) {
      // needs-input is a legitimate terminal outcome (e.g. b-supplement
      // exits 0 with { ok:false, result:'needs-input' }): detectState
      // surfaces the B2 questions card on the next plan cycle.
      if (status === 'needs-input') {
        return { ok: true, result, parsed };
      }
      if (status === 'fail' || status === 'stopped' || parsed.ok === false) {
        throw cliError(binName, result, parsed);
      }
    }
    return { ok: true, result, parsed };
  }

  function cliError(name, result, parsed) {
    const detail = parsed?.reason ?? parsed?.message ?? (firstLine(result.stderr) || firstLine(result.stdout));
    const err = new Error(`${name} failed (exit ${result.status}): ${detail}`);
    err.code = 'CLI_STEP_FAILED';
    err.result = result;
    err.parsed = parsed;
    return err;
  }

  // ---- human confirmations --------------------------------------------------------

  function executeConfirm(state, credential, options) {
    const st = state.stage;
    const e = state.entries;
    const quote = String(credential?.confirmation_text ?? '').trim();

    if (st === 'A-scope-pending') {
      return confirmA(state, credential, options);
    }
    if (st === 'B2-needs-input') {
      return confirmB2(state, options);
    }
    if (st === 'C4-passed') {
      return confirmD(state, quote, options);
    }
    if (st === 'E-passed' || st === 'E-skipped') {
      return confirmF(state, quote, options);
    }
    if (st === 'xdsite-built') {
      return confirmXdsite(state, quote, options);
    }
    if (st === 'G-needs-input' || st === 'G-stopped') {
      return confirmG(state, options);
    }
    if (st === 'G-passed') {
      return confirmH(state, quote, options);
    }
    throw new Error(`confirm not supported at stage ${st}`);
  }

  // B2 needs-input confirm: user confirmed the question card; the agent has
  // already written the answers JSON (its path+sha256 come via options).
  function confirmB2(state, options = {}) {
    const merged = mergedOptions(state, options);
    const answers = merged.answers ?? merged.answersPath;
    const args = ['--run-dir', state.runDir];
    const rrB2 = inferRunRoot(state.runDir, merged);
    if (rrB2) args.push('--run-root', rrB2);
    if (merged.envFile) args.push('--env-file', merged.envFile);
    if (answers) args.push('--answers', answers);
    const result = runner.run('b-answer', args);
    if (!result.ok) throw cliError('b:answer', result, parseJsonResult(result.stdout));
    return { ok: true, result };
  }

  // A 范围第二步:写 scope + stage-A 记录。requires the a:scope validate
  // inputs the agent captured in options (url/languages/baseLanguage/platform
  // + shown-fp prefix or full fingerprint).
  function confirmA(state, credential, options) {
    const scope = state.scope;
    // P1-3: --shown-fp is the fingerprint PREFIX the user was shown and must
    // be supplied explicitly by the caller. Never fall back to the on-disk
    // fingerprint, which would rubber-stamp whatever is there.
    const shownFp = options.shownFp ?? options.shown_fp ?? credential?.fingerprint;
    if (typeof shownFp !== 'string' || !/^[0-9a-f]{12,64}$/.test(shownFp)) {
      const err = new Error('A-scope confirm requires the fingerprint prefix the user was shown (options.shownFp); refusing to derive it from disk');
      err.code = 'MISSING_INPUT';
      throw err;
    }
    // The pending validate step may have allocated a DIFFERENT runDir than the
    // one the caller passed (e.g. confirm called against the scratch dir).
    // Bind the second a:scope step to the allocated dir recorded in scope.
    const targetRunDir = scope?.pendingRunDir ?? state.runDir;
    const merged = mergedOptions(state, options);
    const args = [
      '--url', options.url ?? scope?.link ?? '',
      '--languages', options.languages ?? (Array.isArray(scope?.languages) ? scope.languages.join(',') : ''),
      '--base-language', options.baseLanguage ?? scope?.baseLanguage ?? '',
      '--platform', options.platform ?? scope?.platform ?? '',
      '--shown-fp', String(shownFp).slice(0, 64),
      '--confirm-quote', credential?.confirmation_text ?? '',
      '--confirm-source', options.confirmSource ?? 'cindy-card',
      '--run-dir', targetRunDir,
    ];
    const targetRunRoot = merged.runRoot ?? scope?.pendingRunRoot ?? inferRunRoot(targetRunDir, merged);
    if (targetRunRoot) args.push('--run-root', targetRunRoot);
    if (merged.envFile) args.push('--env-file', merged.envFile);
    args.push('--timeout-ms', String(merged.timeoutMs ?? DEFAULT_FIGMA_TIMEOUT_MS));
    const result = runner.run('a-scope', args);
    if (!result.ok) throw cliError('a:scope', result, parseJsonResult(result.stdout));
    // The authoritative pending marker is consumed once scope.vN + stage-A
    // exist. The caller's run-pointer is intentionally kept: after confirm it
    // keeps redirecting scratch -> allocated so mixed-path callers still land
    // on the same run instead of revalidating a second runDir.
    clearAScopePending(targetRunDir);
    return { ok: true, result, runDir: targetRunDir };
  }

  function confirmD(state, quote, options) {
    const e = state.entries;
    // P0-3: bind the acceptance fingerprint for THIS gate. At the pre-D gate
    // entries.d is not present yet, so the fingerprint is whatever the caller
    // verified (options.acceptanceFingerprint) or the live state fingerprint
    // that approval-guard already matched against the user's shown value.
    const fingerprint = options.acceptanceFingerprint ?? state.fingerprint;
    if (!isDigest(fingerprint)) {
      const err = new Error('D confirm requires the live acceptance fingerprint');
      err.code = 'MISSING_INPUT';
      throw err;
    }
    const confirmation = materializeCredential(state.runDir, 'd-confirmation', {
      schema: 'onepage-d-dialogue-confirmation/v1',
      designer: quote,
      basis: quote,
      fingerprint,
    });
    const check = e.c4 ?? e.c3;
    const pagePack = e.c4?.build?.pagePack ?? e.c4?.pagePack ?? e.c2.dir.dir;
    const pageVersion = e.c4?.build?.pageVersion ?? e.c2.record.output.version;
    const args = [
      '--check', check.path,
      '--check-version', check.record.output.version,
      '--page-pack', pagePack,
      '--page-version', pageVersion,
      '--scope-version', state.scope.scopeVersion,
      '--confirmation', confirmation.path,
      '--confirmation-sha256', confirmation.sha256,
      '--output', approvalOutputDir(state, 'd'),
    ];
    const result = runner.run('d-accept', ['approve', ...args]);
    if (!result.ok) throw cliError('d:approve', result, parseJsonResult(result.stdout));
    return { ok: true, result };
  }

  function confirmF(state, quote, options) {
    const e = state.entries;
    const fingerprint = options.acceptanceFingerprint ?? options.fFingerprint ?? state.fingerprint;
    if (!isDigest(fingerprint)) {
      const err = new Error('F confirm requires the live acceptance fingerprint');
      err.code = 'MISSING_INPUT';
      throw err;
    }
    const confirmation = materializeCredential(state.runDir, 'f-confirmation', {
      schema: 'onepage-f-dialogue-confirmation/v1',
      designer: quote,
      basis: quote,
      fingerprint,
      languages: state.languages,
    });
    const args = [
      ...approvalArgs(state),
      '--e-record', e.e.path,
      '--e-version', e.e.record.output.version,
      ...(state.options?.stripRecord ? ['--strip-record', state.options.stripRecord] : []),
      ...(state.options?.stripVersion ? ['--strip-version', state.options.stripVersion] : []),
      '--confirmation', confirmation.path,
      '--confirmation-sha256', confirmation.sha256,
      '--output', approvalOutputDir(state, 'f'),
    ];
    const result = runner.run('f-accept', ['approve', ...args]);
    if (!result.ok) throw cliError('f:approve', result, parseJsonResult(result.stdout));
    return { ok: true, result };
  }

  function confirmXdsite(state, quote, options) {
    const e = state.entries;
    const build = e.xdsite.build;
    if (!build) {
      const err = new Error('xdsite confirm requires a built deploy round');
      err.code = 'MISSING_INPUT';
      throw err;
    }
    // Deploy-confirmation is produced by the xdsite:deploy step / operator and
    // must be handed in via options; we never fabricate it.
    if (typeof options.deployConfirmation !== 'string' || !options.deployConfirmation) {
      const err = new Error('xdsite approve requires --deploy-confirmation (the deploy step credential path) via options.deployConfirmation');
      err.code = 'MISSING_INPUT';
      throw err;
    }
    // The stakeholder dialogue confirmation is the one credential the adapter
    // is allowed to materialize from the user quote.
    const fingerprint = options.acceptanceFingerprint ?? build.sourceFingerprint ?? state.fingerprint;
    const confirmation = materializeCredential(state.runDir, 'xdsite-confirmation', {
      schema: 'onepage-xdsite-stakeholder-dialogue/v1',
      stakeholder: quote,
      basis: quote,
      fingerprint,
      manifestSha256: build.manifestSha256,
      receiptSha256: options.receiptSha256 ?? '',
      previewUrl: options.previewUrl ?? '',
    });
    const args = [
      ...siteArgs(state),
      '--round-dir', build.dir,
      '--manifest-sha256', build.manifestSha256,
      '--target', options.target ?? '',
      '--target-sha256', options.targetSha256 ?? '',
      '--live', options.live ?? '',
      '--live-sha256', options.liveSha256 ?? '',
      '--deploy-confirmation', options.deployConfirmation,
      '--deploy-confirmation-sha256', options.deployConfirmationSha256 ?? '',
      '--receipt', options.receipt ?? '',
      '--receipt-sha256', options.receiptSha256 ?? '',
      '--confirmation', confirmation.path,
      '--confirmation-sha256', confirmation.sha256,
      '--output', approvalOutputDir(state, 'xdsite'),
    ];
    const result = runner.run('xdsite-approve', args);
    if (!result.ok) throw cliError('xdsite:approve', result, parseJsonResult(result.stdout));
    return { ok: true, result };
  }

  function confirmG(state, options) {
    // P0-5: 'G-stopped' is a defect (cleanliness audit / post-pack verify
    // failure), NOT a size-over-limit wait. It must be routed to a human and
    // must never silently re-run g-package, which would just stop again.
    if (state.stage === 'G-stopped') {
      const err = new Error('G stopped on a defect (audit/post-pack-verify); route to a human, do not re-run g-package');
      err.code = 'CLI_STEP_FAILED';
      throw err;
    }
    const e = state.entries;
    const args = [
      ...siteArgs(state),
      '--xdsite-record', e.xdsite.approval.path,
      '--xdsite-version', e.xdsite.approval.record.output.version,
      '--output', ensureDir(gOutputParent(state)),
    ];
    // When the round went needs-input on size, g-package requires a compliant
    // onepage-g-size-confirmation/v1 bound to the current round fingerprint.
    if (state.stage === 'G-needs-input') {
      // Bind the size confirmation to the exact fingerprint/details the
      // g-package run reported (recorded in the outcome marker).
      const outcome = state.gOutcome ?? {};
      const fingerprint = options.sizeFingerprint ?? outcome.fingerprint ?? state.fingerprint;
      const details = options.sizeDetails ?? {
        warnings: outcome.warnings ?? [],
        top10: outcome.top10 ?? [],
        totalBytes: outcome.totalBytes ?? 0,
      };
      const confirmation = options.sizeConfirmation
        ? { path: options.sizeConfirmation, sha256: options.sizeConfirmationSha256 }
        : materializeCredential(state.runDir, 'g-size-confirmation', {
            schema: 'onepage-g-size-confirmation/v1',
            fingerprint,
            actor: options.actor ?? 'user',
            basis: options.basis ?? 'size over limit approved by human',
            details,
          });
      args.push('--size-confirmation', confirmation.path, '--size-confirmation-sha256', confirmation.sha256);
    }
    const result = runner.run('g-package', args);
    const parsed = parseJsonResult(result.stdout);
    const status = parsed?.status ?? parsed?.result;
    if (status === 'needs-input' || status === 'stopped') {
      // Persist the reported fingerprint/details so readOnePageState exposes a
      // stable G-needs-input / G-stopped gate on the next plan cycle.
      writeGOutcome(state.runDir, parsed ?? { status });
      return { ok: true, result, parsed, terminal: status };
    }
    if (!result.ok) throw cliError('g:package', result, parsed);
    clearGOutcome(state.runDir);
    return { ok: true, result };
  }

  // ---- H freeze ---------------------------------------------------------------

  const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
  const H_VER_RE = /^v([1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/;

  function hVersionOrder(version) {
    const match = H_VER_RE.exec(String(version ?? ''));
    return match ? Number(match[1]) * 1_000_000 + Number(match[2]) : 0;
  }

  function hDeliverablesRoot(state, options) {
    if (options?.hOutputDir) return ensureDir(resolve(options.hOutputDir));
    return ensureDir(`${state.runDir}.h`);
  }

  // Build the full h:freeze input JSON. It must carry every upstream field
  // h-freeze.mjs needs for inspectSiteSource + checkGPackage, bound to the
  // CURRENT G round's record + manifest, plus the freeze confirmation
  // credential and an isolated deliverables/ output dir.
  function buildHFreezeInput(state, confirmation, outputDir, options) {
    const e = state.entries;
    const g = e.g;
    const input = {
      slug: options.slug,
      version: options.version,
      gRecord: g.path,
      gVersion: g.record.output.version,
      approval: e.d.path,
      approvalVersion: e.d.record.output.version,
      pagePack: e.c4?.build?.pagePack ?? e.c4?.pagePack ?? e.c2.dir.dir,
      pageVersion: e.c4?.build?.pageVersion ?? e.c2.record.output.version,
      check: (e.c4 ?? e.c3).path,
      checkVersion: (e.c4 ?? e.c3).record.output.version,
      scopeVersion: state.scope.scopeVersion,
      handoffPack: e.b3.dir.dir,
      handoffVersion: e.b3.record.output.version,
      assetsPack: e.c1.dir.dir,
      assetsVersion: e.c1.record.output.version,
      assetsSha256: e.c1.record.output.digest,
      confirmation: confirmation.path,
      confirmationSha256: confirmation.sha256,
      output: outputDir,
    };
    if (state.options?.consumerContract) input.consumerContract = state.options.consumerContract;
    if (state.isMultilang) {
      input.eRecord = e.e.path;
      input.eVersion = e.e.record.output.version;
      if (e.f) { input.fRecord = e.f.path; input.fVersion = e.f.record.output.version; }
      if (state.options?.stripRecord && state.options?.stripVersion) {
        input.stripRecord = state.options.stripRecord;
        input.stripVersion = state.options.stripVersion;
      }
    }
    if (g.skipXdsite === true) {
      // skip-xdsite G rounds: checkGPackage re-verifies via
      // inputConfirmation(options,'skipConfirmation','skip',...,root) and
      // requires the EXACT archived sha of skip-confirmation.json.
      input.skipXdsite = true;
      const skipSha = options.skipConfirmationSha256 ?? g.skipConfirmationSha256;
      if (!isDigest(skipSha)) {
        const err = new Error('skip-xdsite G round requires skipConfirmationSha256');
        err.code = 'MISSING_INPUT';
        throw err;
      }
      input.skipConfirmationSha256 = skipSha;
    } else if (e.xdsite?.approval) {
      input.xdsiteRecord = e.xdsite.approval.path;
      input.xdsiteVersion = e.xdsite.approval.record.output.version;
    }
    // A G round that ran over-size carried a size-confirmation; checkGPackage
    // re-binds it via inputConfirmation(...,'sizeConfirmation','size',...).
    const sizeSha = options.sizeConfirmationSha256 ?? g.sizeConfirmationSha256;
    if (isDigest(sizeSha)) {
      input.sizeConfirmationSha256 = sizeSha;
    }
    return input;
  }

  // confirm at G-passed: mint the onepage-h-freeze-confirmation/v1 credential
  // bound to THIS G, write the h:freeze input JSON (its basename dir must be
  // `deliverables`), then black-box invoke h-freeze --input/--input-sha256.
  function confirmH(state, quote, options) {
    const slug = options?.slug;
    const version = options?.version ?? 'v1.0';
    if (typeof slug !== 'string' || !SLUG_RE.test(slug) || slug.length > 64) {
      const err = new Error('H freeze requires a valid slug (lowercase kebab, <=64)');
      err.code = 'MISSING_INPUT';
      throw err;
    }
    if (!H_VER_RE.test(version)) {
      const err = new Error(`H freeze requires version like v1.0 (got ${version})`);
      err.code = 'MISSING_INPUT';
      throw err;
    }
    const g = state.entries?.g;
    if (!g?.record?.output) {
      const err = new Error('H freeze requires a passed G round');
      err.code = 'MISSING_INPUT';
      throw err;
    }
    const gVersion = g.report?.version ?? g.record.output.version;
    const gDigest = g.record.output.digest;
    // P0-2: upgraded releases must bind the previous same-slug frozen ZIP;
    // the first release must not carry previousZipSha256 at all.
    const bySlug = state.latestFrozenBySlug ?? {};
    const prev = bySlug[slug] ?? null;
    if (prev) {
      const prevOrder = hVersionOrder(prev.release);
      const nextOrder = hVersionOrder(version);
      if (!(nextOrder > prevOrder)) {
        const err = new Error(`H freeze version ${version} must be > latest frozen ${prev.release} for slug ${slug}`);
        err.code = 'MISSING_INPUT';
        throw err;
      }
      if (options.previousZipSha256 !== undefined && options.previousZipSha256 !== prev.zipSha256) {
        const err = new Error('previousZipSha256 mismatch with latest frozen ZIP');
        err.code = 'MISSING_INPUT';
        throw err;
      }
      if (!isDigest(prev.zipSha256)) {
        const err = new Error(`previous frozen ${prev.release} is missing zipSha256`);
        err.code = 'MISSING_INPUT';
        throw err;
      }
    } else {
      if (version !== 'v1.0') {
        const err = new Error(`no frozen ${slug} history; first release must be v1.0`);
        err.code = 'MISSING_INPUT';
        throw err;
      }
      if (options.previousZipSha256 !== undefined) {
        const err = new Error('first release cannot reference a previous ZIP');
        err.code = 'MISSING_INPUT';
        throw err;
      }
    }
    const confirmation = materializeCredential(state.runDir, 'h-freeze-confirmation', {
      schema: 'onepage-h-freeze-confirmation/v1',
      slug,
      version,
      gVersion,
      gDigest,
      actor: options.actor ?? 'user',
      basis: quote || 'freeze release confirmed',
      ...(prev ? { previousZipSha256: prev.zipSha256 } : {}),
    });
    // h-freeze requires options.output's basename dir to literally be
    // `deliverables`; keep it in the isolated sibling <runDir>.h deliverables
    // root so the runDir stays read-only.
    const outputParent = join(hDeliverablesRoot(state, options), 'deliverables');
    ensureDir(outputParent);
    const input = buildHFreezeInput(state, confirmation, outputParent, { ...options, slug, version });
    const inputMat = materializeCredential(state.runDir, 'h-freeze-input', input);
    const result = runner.run('h-freeze', ['--input', inputMat.path, '--input-sha256', inputMat.sha256]);
    const parsed = parseJsonResult(result.stdout);
    if (!result.ok || parsed?.status !== 'pass') {
      throw cliError('h:freeze', result, parsed);
    }
    return { ok: true, result, parsed };
  }

  // ---- mapErrorToCard ------------------------------------------------------------

  function mapErrorToCard(err) {
    if (err instanceof StateReadError) {
      if (err.code === 'MISSING_INPUT') return { card: 'missing-input', reason: err.message };
      return { card: 'stage-record-corrupt', reason: err.message };
    }
    if (err?.code === 'CLI_STEP_FAILED') {
      return { card: 'cli-step-failed', reason: err.message };
    }
    if (err?.code === 'MANUAL_EDIT_FORBIDDEN') {
      return { card: 'manual-edit-forbidden', reason: err.message };
    }
    if (err?.code === 'REWORK_CONFLICT') {
      return { card: 'rework-conflict', reason: err.message };
    }
    const message = String(err?.message ?? err);
    if (/missing|required|not found|不存在|缺|必须/i.test(message)) {
      return { card: 'missing-input', reason: message };
    }
    return { card: 'cli-step-failed', reason: message };
  }

  return {
    id: 'one-page',
    detectState,
    planNext,
    planRework,
    executeStep,
    mapErrorToCard,
    _runner: runner,
  };
}

export const adapter = { id: 'one-page', lazy: true };
let defaultAdapter = null;
export function defaultOnePageAdapter() {
  if (!defaultAdapter) defaultAdapter = createOnePageAdapter();
  return defaultAdapter;
}
