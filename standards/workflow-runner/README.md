# workflow-runner

Flow-agnostic orchestration kernel for driving multi-stage workflows with weak models. It owns no business code: each workflow plugs in through a `WorkflowAdapter` and stays inside its own package.

## Layers

- `bin/workflow-run.mjs` - the only Agent-facing entry. Parses flags, builds the engine, prints exactly one `workflow-next/v1` JSON to stdout, and uses a non-zero exit code for `BLOCKED` or bad invocation.
- `src/core/engine.mjs` - state machine for `start` / `next` / `status` / `confirm` / `rework`. Safe auto-chaining of `RUN_NEXT` steps (`autoChain`), `maxAutoSteps` anti-loop guard, fail-closed human gate, rework loop cap.
- `src/core/protocol.mjs` - `workflow-next/v1` contract: 12 fixed fields, 4 actions (`RUN_NEXT` / `SHOW_CARD` / `WAIT_HUMAN` / `BLOCKED`), runtime validation of every emitted payload.
- `src/core/approval-guard.mjs` - fail-closed human confirmation: rejects missing/placeholder confirmations and fingerprint drift before `executeStep` is ever called.
- `src/core/cards.mjs` - safe `read_doc` resolution: only `docs/cards/<slug>.md` inside this package; rejects traversal and symlink escape.
- `src/adapter/` - `WorkflowAdapter` contract + registry. Adapters are registered by callers/tests; core never hardcodes any workflow's stage names.
- `docs/cards/` - single-topic remediation cards the CLI can point to via `read_doc`.

## workflow-next/v1

Fields: `schema`, `workflow`, `run_dir`, `stage`, `action`, `summary`, `command`, `card_spec`, `preview_url`, `rework_target`, `read_doc`, `reason`.

## WorkflowAdapter

``js
{
  id: 'myflow',                       // slug
  detectState(runDir),                // -> { stage, status, fingerprint?, rework_count?, ... }
  planNext(state, options),           // -> next-action fields + { autoChain?, step?, done?, ambiguous? }
  planRework(state, feedback),        // -> routing plan or { ambiguous: true }
  executeStep(step, ctx),             // performs one step (never called when the human gate fails)
  mapErrorToCard(err),                // -> { card: '<slug>', reason } | null
}
``

Register it and run:

``js
const registry = createAdapterRegistry();
registry.register(myAdapter);
const engine = createWorkflowEngine({ registry, packageRoot });
``

Human gates: an adapter marks a state `status: 'awaiting_human'` and supplies a SHA-256 `fingerprint`. `confirm` verifies the user's own confirmation text plus a matching fingerprint before executing the confirm step.

## State contract

Adapters return a plain state object from `detectState(runDir)`. Core reads these fields:

- `stage` (string, required for useful output): current stage name.
- `status`: `'awaiting_human'` marks a human confirmation gate; `confirm` refuses to run `executeStep` until the gate verifies. Any other value is treated as machine-drivable.
- `fingerprint` (SHA-256 hex): bound to the exact state the user reviewed; drift blocks confirmation.
- `rework_count` (number): drives the `maxReworkLoops` cap.

`executeStep(step, ctx)` must be idempotent for a given state: the engine may re-check `detectState` after each step and never calls `executeStep` when the human gate fails or when a plan is `WAIT_HUMAN` / `BLOCKED` / done. `planNext` returns `autoChain: true` only for steps that are safe to run back-to-back without human review.

## Adapters in this slice

Slice 1 ships no built-in business adapter; `one-page` plugs in during slice 2. To run a real workflow now, pass `--adapter-module <path>` to the CLI. The module must either export `adapter` (a `WorkflowAdapter` object, auto-registered) or `registerAdapters(registry)` to add several at once. Programmatic use: `registry.register(adapter); createWorkflowEngine({ registry, packageRoot })`.