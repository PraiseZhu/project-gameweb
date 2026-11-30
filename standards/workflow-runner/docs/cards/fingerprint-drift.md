# fingerprint-drift

The state fingerprint changed between planning and confirmation.

Do this:
1. Re-run `status` to get the current fingerprint.
2. Re-run `confirm` with `--fingerprint` set to the fresh value.
3. If drift persists, stop and ask the user; the run directory may be modified by another process.

Do not retry with the stale fingerprint.