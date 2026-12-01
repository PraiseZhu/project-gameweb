# rework-conflict

The rework feedback could not be routed safely.

This gate fires when feedback is ambiguous, conflicts, introduces a new
requirement, mixes routes, or lacks a bound anchor/credential. Do not guess.

What to do:
- Read the `reason` field for the conflicting comment ids / missing inputs.
- Re-ask the stakeholder for a single, explicit rework instruction.
- Resubmit `rework` with one clear route (delta pack, bound design instruction,
  a valid F edit scope, or a complete xdsite triage).
