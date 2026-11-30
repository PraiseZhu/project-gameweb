import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { readOnePageState, StateReadError } from './state-reader.mjs';
import { createCliRunner, renderCommand } from './cli-runner.mjs';

const SHA256_RE = /^[0-9a-f]{64}$/;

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

export function createOnePageAdapter({ onePageDir, execCli } = {}) {
  const runner = createCliRunner({ onePageDir, execCli });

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
    const state = readOnePageState(runDir);
    state.options = state.options ?? {};
    return state;
  }

  // ---- planNext ---------------------------------------------------------------

  function planNext(state, options = {}) {
    state.options = { ...state.options, ...options };
    const st = state.stage;
    const e = state.entries;

    switch (st) {
      case 'empty':
        return {
          stage: 'A',
          action: 'SHOW_CARD',
          summary: 'one-page 范围确认：请提供 Figma 页面链接、语言集合、基础语言与端别',
          card_spec: 'scope-confirm',
          reason: 'no scope record found in runDir',
        };

      case 'A-scope-pending':
        return {
          stage: 'A',
          action: 'SHOW_CARD',
          summary: 'A 范围校验摘要已生成待确认；用户明确确认后由 confirm 走第二步写记录',
          card_spec: 'scope-confirm',
          reason: 'scope.vN present but stage-A record missing',
        };

      case 'A-passed': {
        const args = ['--run-dir', state.runDir];
        return run('B1', 'B1 抽取设计稿清单与快照', 'b-extract', args);
      }

      case 'B1-passed': {
        const args = ['--run-dir', state.runDir];
        if (options.l10nSnapshot) args.push('--l10n-snapshot', options.l10nSnapshot);
        return run('B2', 'B2 收集补充说明与待答问题', 'b-supplement', args);
      }

      case 'B2-needs-input': {
        const count = Array.isArray(state.b2Questions) ? state.b2Questions.length : 0;
        return {
          stage: 'B2',
          action: 'SHOW_CARD',
          summary: `B2 有 ${count || '若干'} 项必需信息待用户确认（needs-input），请展示 b2 卡片并用 b:answer 回填`,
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
          summary: 'D 第一验收停靠点：先运行 d:preview 供设计师验收，用户明确确认后 confirm',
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
          summary: 'F 第二验收停靠点：先运行 f:preview 供设计师验收，用户明确确认后 confirm',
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
          summary: 'xdsite 部署/终审停靠点：请完成 deploy + approve，用户明确确认后 confirm',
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
          summary: 'G 交付包已通过；H 冻结交付为预留人工/待接态，等待下游签收',
          reason: 'h-freeze reserved (CLI not yet landed)',
        };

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

  async function planRework(state) {
    // 完整 D/F/xdsite 返工分流留切片 3；本期对未知/冲突反馈稳定返回 WAIT_HUMAN，
    // 严禁引导手改成品 HTML/CSS。
    return {
      stage: state.stage,
      action: 'WAIT_HUMAN',
      summary: '返工分流未在本切片覆盖，请人工确认返工目标（严禁手改成品 HTML/CSS）',
      reason: 'rework routing reserved for slice 3',
      ambiguous: true,
    };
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
    return handleCliResult(binName, result, state);
  }

  function handleCliResult(binName, result, state) {
    const parsed = parseJsonResult(result.stdout);
    const status = parsed?.status ?? parsed?.result;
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
      if (status === 'fail' || status === 'stopped' || parsed.ok === false) {
        throw cliError(binName, result, parsed);
      }
      // needs-input is a legitimate terminal outcome (e.g. b-supplement):
      // detectState will surface it on the next plan cycle.
      if (status === 'needs-input') {
        return { ok: true, result, parsed };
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
    throw new Error(`confirm not supported at stage ${st}`);
  }

  // B2 needs-input confirm: user confirmed the question card; the agent has
  // already written the answers JSON (its path+sha256 come via options).
  function confirmB2(state, options) {
    const answers = options.answers ?? options.answersPath;
    const args = ['--run-dir', state.runDir];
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
    if (typeof shownFp !== 'string' || !/^[0-9a-f]{8,64}$/.test(shownFp)) {
      const err = new Error('A-scope confirm requires the fingerprint prefix the user was shown (options.shownFp); refusing to derive it from disk');
      err.code = 'MISSING_INPUT';
      throw err;
    }
    const args = [
      '--url', options.url ?? scope?.link ?? '',
      '--languages', options.languages ?? (scope?.languages ?? []).join(','),
      '--base-language', options.baseLanguage ?? scope?.baseLanguage ?? '',
      '--platform', options.platform ?? scope?.platform ?? '',
      '--shown-fp', String(shownFp).slice(0, 64),
      '--confirm-quote', credential?.confirmation_text ?? '',
      '--confirm-source', options.confirmSource ?? 'cindy-card',
      '--run-dir', state.runDir,
      ...(options.envFile ? ['--env-file', options.envFile] : []),
      ...(options.runRoot ? ['--run-root', options.runRoot] : []),
      ...(options.timeoutMs ? ['--timeout-ms', String(options.timeoutMs)] : []),
    ];
    const result = runner.run('a-scope', args);
    if (!result.ok) throw cliError('a:scope', result, parseJsonResult(result.stdout));
    return { ok: true, result };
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

  // ---- mapErrorToCard ------------------------------------------------------------

  function mapErrorToCard(err) {
    if (err instanceof StateReadError) {
      if (err.code === 'MISSING_INPUT') return { card: 'missing-input', reason: err.message };
      return { card: 'stage-record-corrupt', reason: err.message };
    }
    if (err?.code === 'CLI_STEP_FAILED') {
      return { card: 'cli-step-failed', reason: err.message };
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
