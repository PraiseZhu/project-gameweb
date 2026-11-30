# rework-loop-limit

The rework loop or auto-chain safety limit was reached.

Do this:
1. Re-run `status` and read the current stage.
2. Summarize the repeated rework feedback to the user.
3. Ask the user whether to reset the run, change the target, or stop.

Do not issue more `rework` or `next` commands for this run.