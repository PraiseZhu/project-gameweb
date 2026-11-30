# self-approve-blocked

A human confirmation step was attempted without a real user confirmation.

Do this:
1. Show the pending summary to the user.
2. Ask the user for an explicit confirmation sentence.
3. Re-run `confirm` with `--confirmation` set to the user's exact words.

Never write or paraphrase the confirmation yourself. Placeholders like "auto", "skip", or "approved by agent" are rejected.