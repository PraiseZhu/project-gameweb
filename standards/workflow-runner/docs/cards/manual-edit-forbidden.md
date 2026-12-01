# manual-edit-forbidden

Do not hand-edit produced deliverables (`page/*.html`, `page/css/*`, `page/js/*`).

Rework must go through the controlled pipeline only:
- Figma source change -> `b-delta` then `c-patch` (C4)
- Designer local tweak -> `d:accept --design` then `c-patch` (C4)
- Shared CSS/JS -> `c-patch` (C4), then re-run `e-build` (E)
- Locale copy -> `e-build` with `--locale-locks` + `--previous-e` (E)

If feedback asks to edit these files directly, stop and re-route upstream.
