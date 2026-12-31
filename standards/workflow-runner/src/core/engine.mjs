import { createNextAction, validateNextAction } from './protocol.mjs';
import { verifyHumanConfirmation } from './approval-guard.mjs';

const TERMINAL_ACTIONS = new Set(['SHOW_CARD', 'WAIT_HUMAN', 'BLOCKED']);

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function stateStage(state) {
  return isNonEmptyString(state?.stage) ? state.stage : 'unknown';
}

function stateFingerprint(state) {
  return isNonEmptyString(state?.fingerprint) ? state.fingerprint : null;
}

function stateReworkCount(state) {
  const value = Number(state?.rework_count);
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
}

export function createWorkflowEngine({
  registry,
  packageRoot,
  maxAutoSteps = 10,
  maxReworkLoops = 3,
}) {
  if (!registry || typeof registry.get !== 'function') {
    throw new Error('engine requires an AdapterRegistry');
  }
  if (!isNonEmptyString(packageRoot)) {
    throw new Error('engine requires packageRoot');
  }

  function fail(action, { workflow, runDir, stage, reason, readDoc }) {
    return createNextAction({
      workflow: isNonEmptyString(workflow) ? workflow : 'unknown',
      run_dir: isNonEmptyString(runDir) ? runDir : 'unknown',
      stage: isNonEmptyString(stage) ? stage : 'unknown',
      action,
      summary: reason || 'blocked',
      read_doc: readDoc ?? null,
      reason: reason ?? null,
    });
  }

  function emit(payload, adapter) {
    const out = createNextAction(payload);
    const check = validateNextAction(out, { packageRoot });
    if (check.ok) return out;
    return fail('BLOCKED', {
      workflow: payload.workflow,
      runDir: payload.run_dir,
      stage: payload.stage,
      reason: `invalid adapter output: ${check.errors.join('; ')}`,
      readDoc: null,
    });
  }

  function normalizePlan(plan, { workflow, runDir, state }) {
    const base = isPlainObject(plan) ? plan : {};
    const mapped = {
      workflow,
      // adapter may legitimately move the run (e.g. a bootstrap step that
      // allocates a fresh run directory); keep the caller's runDir otherwise.
      run_dir: isNonEmptyString(base.run_dir) ? base.run_dir : runDir,
      stage: base.stage ?? stateStage(state),
      action: base.action ?? 'WAIT_HUMAN',
      summary: base.summary ?? null,
      command: base.command ?? null,
      card_spec: base.card_spec ?? null,
      preview_url: base.preview_url ?? null,
      rework_target: base.rework_target ?? null,
      read_doc: base.read_doc ?? null,
      reason: base.reason ?? null,
    };
    return { mapped, meta: { autoChain: base.autoChain === true, step: base.step ?? null, done: base.done === true, ambiguous: base.ambiguous === true, executeOnStart: base.executeOnStart === true } };
  }

  function blockedFromError(err, adapter, { workflow, runDir, stage }) {
    let card = null;
    let reason = err instanceof Error ? err.message : String(err);
    try {
      const mapped = adapter?.mapErrorToCard ? adapter.mapErrorToCard(err) : null;
      if (isPlainObject(mapped)) {
        if (isNonEmptyString(mapped.card)) card = mapped.card;
        if (isNonEmptyString(mapped.reason)) reason = mapped.reason;
      }
    } catch {
      card = null;
    }
    return emit({
      workflow,
      run_dir: runDir,
      stage,
      action: 'BLOCKED',
      summary: reason,
      read_doc: card,
      reason,
    });
  }

  async function resolveAdapter(workflow) {
    const adapter = registry.get(workflow);
    return adapter;
  }

  // Shared auto-chain driver: keep executing adapter steps while the plan
  // says RUN_NEXT + autoChain, stopping at the first human gate (SHOW_CARD /
  // WAIT_HUMAN), a BLOCKED plan, meta.done, a non-autoChain step, or the
  // maxAutoSteps circuit breaker. Both next() and confirm() funnel through
  // this so a single human confirmation resumes the machine-driven stretch.
  async function advanceAutoChain(adapter, { workflow, initialRunDir, options = {}, initialState = null }) {
    let stage = 'unknown';
    let currentRunDir = initialRunDir;
    let state = initialState;
    try {
      if (!state) state = await adapter.detectState(currentRunDir, options);
      if (isNonEmptyString(state?.runDir)) currentRunDir = state.runDir;
      stage = stateStage(state);
      for (let stepIndex = 0; ; stepIndex += 1) {
        const plan = await adapter.planNext(state, options);
        const { mapped, meta } = normalizePlan(plan, { workflow, runDir: currentRunDir, state });
        stage = mapped.stage;
        if (!['RUN_NEXT','SHOW_CARD','WAIT_HUMAN','BLOCKED'].includes(mapped.action)) {
          return fail('BLOCKED', {
            workflow,
            runDir: currentRunDir,
            stage: mapped.stage,
            reason: `invalid adapter action: ${String(mapped.action)}`,
          });
        }
        if (meta.done || TERMINAL_ACTIONS.has(mapped.action) || mapped.action !== 'RUN_NEXT' || !meta.autoChain) {
          return emit(mapped);
        }
        if (stepIndex >= maxAutoSteps) {
          return emit({
            ...mapped,
            action: 'BLOCKED',
            summary: `auto-chain exceeded maxAutoSteps=${maxAutoSteps}`,
            read_doc: 'rework-loop-limit',
            reason: 'auto chain safety limit reached',
          });
        }
        const execResult = await adapter.executeStep(meta.step ?? { stage: mapped.stage }, { state, options });
        if (isNonEmptyString(execResult?.runDir)) currentRunDir = execResult.runDir;
        state = await adapter.detectState(currentRunDir, options);
        if (isNonEmptyString(state?.runDir)) currentRunDir = state.runDir;
        stage = stateStage(state);
      }
    } catch (err) {
      return blockedFromError(err, adapter, { workflow, runDir: currentRunDir, stage });
    }
  }

  async function start({ workflow, runDir, options = {} }) {
    const adapter = await resolveAdapter(workflow);
    if (!adapter) {
      return fail('BLOCKED', { workflow, runDir, stage: 'unknown', reason: `unknown workflow: ${workflow}` });
    }
    try {
      const state = await adapter.detectState(runDir, options);
      const resolvedDir = isNonEmptyString(state?.runDir) ? state.runDir : runDir;
      const plan = await adapter.planNext(state, { ...options, start: true });
      const { mapped, meta } = normalizePlan(plan, { workflow, runDir: resolvedDir, state });
      // Some adapters need to execute one bootstrap step immediately at
      // `start` (e.g. materialize the first summary a human can confirm).
      // `executeOnStart` is opt-in per adapter; when the step relocates the
      // run directory the follow-up detect/plan must use the new location.
      if (mapped.action === 'RUN_NEXT' && meta.executeOnStart && typeof adapter.executeStep === 'function') {
        const execResult = await adapter.executeStep(meta.step ?? { stage: mapped.stage }, { state, options });
        const nextRunDir = isNonEmptyString(execResult?.runDir) ? execResult.runDir : mapped.run_dir;
        const nextState = await adapter.detectState(nextRunDir, options);
        const nextPlan = await adapter.planNext(nextState, { ...options, start: true });
        const { mapped: followUp } = normalizePlan(nextPlan, { workflow, runDir: nextRunDir, state: nextState });
        return emit(followUp);
      }
      return emit(mapped);
    } catch (err) {
      return blockedFromError(err, adapter, { workflow, runDir, stage: 'start' });
    }
  }

  async function next({ workflow, runDir, options = {} }) {
    const adapter = await resolveAdapter(workflow);
    if (!adapter) {
      return fail('BLOCKED', { workflow, runDir, stage: 'unknown', reason: `unknown workflow: ${workflow}` });
    }
    return advanceAutoChain(adapter, { workflow, initialRunDir: runDir, options });
  }

  async function status({ workflow, runDir, options = {} }) {
    const adapter = await resolveAdapter(workflow);
    if (!adapter) {
      return fail('BLOCKED', { workflow, runDir, stage: 'unknown', reason: `unknown workflow: ${workflow}` });
    }
    try {
      const state = await adapter.detectState(runDir, options);
      const resolvedDir = isNonEmptyString(state?.runDir) ? state.runDir : runDir;
      const plan = await adapter.planNext(state, { ...options, status: true });
      const { mapped } = normalizePlan(plan, { workflow, runDir: resolvedDir, state });
      return emit({ ...mapped, command: null });
    } catch (err) {
      return blockedFromError(err, adapter, { workflow, runDir, stage: 'status' });
    }
  }

  async function confirm({ workflow, runDir, confirmationText, actualFingerprint, options = {} }) {
    const adapter = await resolveAdapter(workflow);
    if (!adapter) {
      return fail('BLOCKED', { workflow, runDir, stage: 'unknown', reason: `unknown workflow: ${workflow}` });
    }
    let stage = 'confirm';
    try {
      const state = await adapter.detectState(runDir, options);
      const resolvedDir = isNonEmptyString(state?.runDir) ? state.runDir : runDir;
      stage = stateStage(state);
      if (state?.status !== 'awaiting_human') {
        return emit({
          workflow,
          run_dir: resolvedDir,
          stage,
          action: 'BLOCKED',
          summary: 'state is not at a human confirmation gate',
          reason: 'not_at_human_gate',
        });
      }
      const verdict = verifyHumanConfirmation({
        confirmationText,
        expectedFingerprint: stateFingerprint(state),
        actualFingerprint,
      });
      if (!verdict.ok) {
        return emit({
          workflow,
          run_dir: resolvedDir,
          stage,
          action: 'BLOCKED',
          summary: verdict.reason,
          read_doc: verdict.read_doc,
          reason: verdict.problems.join(', '),
        });
      }
      const execResult = await adapter.executeStep({ type: 'confirm', stage }, { state, credential: verdict.credential, options });
      // A confirm may relocate the run directory (bootstrap confirms can
      // allocate a canonical run dir different from the caller's scratch dir).
      const nextRunDir = isNonEmptyString(execResult?.runDir) ? execResult.runDir : resolvedDir;
      const nextState = await adapter.detectState(nextRunDir, options);
      // The user just confirmed: resume the machine-driven stretch so one
      // confirm call carries the run straight to the NEXT human gate.
      return advanceAutoChain(adapter, { workflow, initialRunDir: nextRunDir, options, initialState: nextState });
    } catch (err) {
      return blockedFromError(err, adapter, { workflow, runDir, stage });
    }
  }

  async function rework({ workflow, runDir, feedback = {}, options = {} }) {
    const adapter = await resolveAdapter(workflow);
    if (!adapter) {
      return fail('BLOCKED', { workflow, runDir, stage: 'unknown', reason: `unknown workflow: ${workflow}` });
    }
    let stage = 'rework';
    try {
      const state = await adapter.detectState(runDir, options);
      stage = stateStage(state);
      if (stateReworkCount(state) >= maxReworkLoops) {
        return emit({
          workflow,
          run_dir: runDir,
          stage,
          action: 'BLOCKED',
          summary: `rework loops reached maxReworkLoops=${maxReworkLoops}`,
          read_doc: 'rework-loop-limit',
          reason: 'rework loop limit reached',
        });
      }
      const plan = await adapter.planRework(state, feedback);
      const { mapped, meta } = normalizePlan(plan, { workflow, runDir, state });
      if (meta.ambiguous) {
        return emit({
          ...mapped,
          action: 'WAIT_HUMAN',
          reason: mapped.reason ?? 'ambiguous rework routing',
        });
      }
      return emit(mapped);
    } catch (err) {
      return blockedFromError(err, adapter, { workflow, runDir, stage });
    }
  }

  return { start, next, status, confirm, rework };
}