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

Slice 2 registers a built-in `one-page` adapter so `workflow-run` drives the real `standards/one-page` A~H forward chain out of the box (no `--adapter-module` needed). Other workflows still plug in via `--adapter-module <path>`: the module must either export `adapter` (a `WorkflowAdapter` object, auto-registered) or `registerAdapters(registry)` to add several at once. Programmatic use: `registry.register(adapter); createWorkflowEngine({ registry, packageRoot })`.

### one-page adapter (built-in)

- `src/adapters/one-page/state-reader.mjs` - pure read-only scanner of a `runs/<run>/` directory. Reads `run.json`, `scope.vN`, root `stage-A-*/stage-B-*` records and per-round `b1.rN / b2 / b3 / c1 / c2 / c4 / e / xdsite-deploy / g-package` `stage-record.json` files (plus sibling `<runId>.confirm-{d,f,xdsite}` approval dirs). Every record is self-verified against the canonical SHA-256 of its body; corrupted JSON, missing fields, symlink escapes or out-of-runDir paths fail closed via `docs/cards/stage-record-corrupt.md`.
- `src/adapters/one-page/cli-runner.mjs` - black-box executor for `standards/one-page/bin/*.mjs` via `execFileSync` (strict argv array, never a shell string). `execCli` is injectable for fully isolated unit tests; the same call also produces the readable `command` string returned in `workflow-next/v1`.
- `src/adapters/one-page/index.mjs` - the `WorkflowAdapter` (`id: 'one-page'`) that maps the forward chain `A -> B1 -> B2 -> B3 -> C1 -> C2 -> C3 -> D -> [E -> F] -> xdsite -> G -> [H reserved]` onto engine actions: consecutive non-human steps return `RUN_NEXT` + `autoChain`; `B2 needs-input` returns `SHOW_CARD`; `D / F / xdsite / G over-limit` return `WAIT_HUMAN`. Single-language scopes skip E/F to xdsite (or G with `options.skipXdsite` + confirmation). Human approvals never call `executeStep` until the kernel `approval-guard` verifies the user's own confirmation text plus the live SHA-256 fingerprint. The adapter exposes `rework_count` as a reserved read-only field (full rework counting and D/F/xdsite routing is wired up in slice 3); for now rework always returns `WAIT_HUMAN` and never guides hand-edits of finished HTML/CSS.

Boundary: the adapter never `import`s anything from `standards/one-page/` - it only reads the on-disk record contract and executes `bin/*.mjs` as a subprocess. Approval output dirs are placed beside (never inside) the runDir because one-page requires physical separation from product inputs.
## One-page D/F 改版复验

先运行本轮预览，展示改动和预览链接。通过 `--options-file` 的 `reviewChanges` 传入修改说明，例如
```json
{"reviewChanges":[{"source":"user","path":"page/en.html","note":"按要求把 Home 改为 Welcome"},{"source":"model","path":"page/css/styles.css","note":"按钮文字溢出，间距从 12 调到 8"}]}
```
用户要求的修改合并显示，模型额外改动逐项提示。来源根据任务记录填写，不能仅根据文件名推断。旧确认失效时，未声明的变化文件标为待核对。无法定位到具体对象时，先说明情况并核实。

把本轮验收选项作为按钮发送内容，用户可点击确认或继续修改。只将用户本轮实际选择的完整回复交给 `--confirmation`。版本变化后重开预览并重新询问。版本选项能识别旧回复，不能证明某个人看过预览或验证消息身份。不要代用户生成回复。
