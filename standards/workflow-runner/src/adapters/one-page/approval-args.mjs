// Flags every D-and-later command re-declares. c4 falls back to c3's check
// evidence (same kind c-single-page) when no C4 patch round exists.
function baseUpstreamArgs(state) {
  const e = state.entries;
  const check = e.c4 ?? e.c3;
  if (!check) throw new Error('缺少 C 检查环节记录 (c3/c4)');
  // P0-2: when a C4 patch round exists, its build/ holds the patched page
  // pack AND a recomputed page.version; bind the patched values, never the
  // stale C2 ones.
  const pagePack = e.c4?.build?.pagePack ?? e.c4?.pagePack ?? e.c2.dir.dir;
  const pageVersion = e.c4?.build?.pageVersion ?? e.c2.record.output.version;
  const args = [
    '--check', check.path,
    '--check-version', check.record.output.version,
    '--page-pack', pagePack,
    '--page-version', pageVersion,
    '--scope-version', state.scope.scopeVersion,
    '--handoff-pack', e.b3.dir.dir,
    '--handoff-version', e.b3.record.output.version,
    '--assets-pack', e.c1.dir.dir,
    '--assets-version', e.c1.record.output.version,
    '--assets-sha256', e.c1.record.output.digest,
  ];
  if (state.options?.consumerContract) {
    args.push('--consumer-contract', state.options.consumerContract);
  }
  return args;
}

// adds --approval/--approval-version for D+ commands
export function approvalArgs(state) {
  const e = state.entries;
  return [...baseUpstreamArgs(state), '--approval', e.d.path, '--approval-version', e.d.record.output.version];
}

export function fArgs(state) {
  const { e } = state.entries;
  const { stripRecord, stripVersion } = state.options ?? {};
  return [
    ...approvalArgs(state),
    '--e-record', e.path,
    '--e-version', e.record.output.version,
    ...(stripRecord ? ['--strip-record', stripRecord] : []),
    ...(stripVersion ? ['--strip-version', stripVersion] : []),
  ];
}
