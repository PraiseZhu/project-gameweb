# cli-step-failed

A `standards/one-page` CLI step exited non-zero or reported `fail`/`stopped` in its JSON output.

Do this:
1. Re-run `status` to confirm which stage produced the failure.
2. Read the `reason` in the BLOCKED JSON: it carries the CLI's first error line.
3. Re-run the printed `command` manually to see the full stdout/stderr, then fix the input or environment problem it names.
4. Resume with `next` once the underlying step succeeds; do not skip the stage or hand-edit its outputs.

Common causes: missing upstream credential file/version, Figma token absent or expired, B3/C1 input drift, or a physically-overlapping `--output` directory.