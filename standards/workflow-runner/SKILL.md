---
name: workflow-runner
description: Generic multi-workflow orchestration driver for weak models. Drives start/next/status/confirm/rework via a single CLI and emits machine-readable workflow-next/v1 JSON.
---

# workflow-runner

Trigger: driving any registered multi-stage workflow (start, next step, status, human confirm, rework routing).

Entry command (the only entry):

```bash
npm --prefix standards/workflow-runner run wf -- <start|next|status|confirm|rework> --workflow <id> --run-dir <dir> [--confirmation <text>] [--fingerprint <sha256>] [--feedback-json <json> | --feedback-file <path>] [--options-json <json> | --options-file <path>]
```

Prefer `--feedback-file`/`--options-file` for JSON payloads to avoid shell quoting. Pick the subcommand by intent: `status` to inspect progress, `next` to advance, `rework` for ANY change/rework request (including "just edit the file") so the kernel routes or blocks it, `confirm` only with the user's real words.

```bash
```

Output is one `workflow-next/v1` JSON object per run. Read `action` and follow exactly one row:

| action | what to do |
|---|---|
| RUN_NEXT | run `command` once, then call `next` again |
| SHOW_CARD | show `card_spec` to the user, stop |
| WAIT_HUMAN | deliver summary and preview_url (if non-null), then stop and wait for the user's real confirmation |
| BLOCKED | stop; read `read_doc` card if non-null, report `reason` |

Hard rules:
- Do not skip stages or invent the next step.
- Do not self-approve: `confirm` needs the user's own words.
- Do not call underlying scripts directly; only use the wf command.
- Do not hand-edit produced HTML/CSS deliverables.
- Only read `read_doc` when it is non-null, then follow that single card.
