# stage-record-corrupt

A run directory record could not be read, failed integrity checks, or escaped the run directory.

Do this:
1. Re-run `status` and read the `reason` in the BLOCKED JSON.
2. Check whether another process or a manual edit touched `runs/<run>/` (scope.vN, stage-*.json, b1.rN/b2/b3/c1/c2/c4/e/xdsite-deploy/g-package round dirs, or their stage-record.json / manifest.json / questions.json files).
3. Verify every JSON parses and each `stage-record.json` `version` equals the canonical SHA-256 of its body.
4. Restore the run directory from the last good state, or start a fresh run; do not hand-edit records to pass the check.

Never patch a corrupted stage-record or symlink a record in from outside the run directory.