import { sameModulesOf } from '../../figma-naming/tool/src/handoff.mjs';

function matchesModulePattern(key, pattern) {
  if (!pattern || typeof pattern !== 'string') return false;
  if (key === pattern) return true;
  const suffix = key.includes('::') ? key.split('::').slice(1).join('::') : key;
  if (suffix === pattern) return true;
  // 关键词不带参数时也能命中带动作参数的模块名（btn/顶部导航按钮 命中 btn/顶部导航按钮@sec=1）。
  const bare = suffix.replace(/(?:@[A-Za-z0-9_]+=[^@]*)+$/, '');
  if (bare === pattern) return true;
  if (pattern.endsWith('/') && (key.startsWith(pattern) || suffix.startsWith(pattern) || bare.startsWith(pattern))) return true;
  return false;
}

/**
 * 在 one-page B 入口做双端配对：复用旧交接包「按 sec 限定再唯一同名」规则。
 * 已配对 / 真单端 / 歧义分开记录；双端未匹配不自动当单端。
 * B2 可通过 config.pairing 显式声明单端模块、跨端同名映射或允许同屏多实例的交互角色。
 */
export function pairEnds({ platform, pc = null, mobile = null, pairingConfig = null } = {}) {
  const dual = platform === 'pc+mobile';
  const pcDoc = platform === 'mobile' ? null : pc;
  const mobileDoc = platform === 'pc' ? null : mobile;
  const raw = sameModulesOf(pcDoc, mobileDoc);
  if (!dual || !pairingConfig || typeof pairingConfig !== 'object') {
    return {
      paired: raw.paired,
      trueSingleEnd: dual ? [] : raw.unmatched,
      unmatchedDual: dual ? raw.unmatched : [],
      ambiguous: raw.ambiguous,
    };
  }
  const paired = [...raw.paired];
  const trueSingleEnd = [];
  let unmatchedDual = [...raw.unmatched];
  const ambiguous = [];

  // 1. Explicit PC <-> Mobile key pairs
  for (const pair of Array.isArray(pairingConfig.pairs) ? pairingConfig.pairs : []) {
    if (!pair?.pc || !pair?.mobile) continue;
    const pcRow = unmatchedDual.find((row) => row.end === 'pc-only' && row.key === pair.pc);
    const mobRow = unmatchedDual.find((row) => row.end === 'mobile-only' && row.key === pair.mobile);
    if (pcRow && mobRow) {
      const suffix = pair.pc.includes('::') ? pair.pc.split('::').slice(1).join('::') : pair.pc;
      const role = suffix.split('/')[0] || 'grp';
      paired.push({ key: pair.pc, role, pcId: pcRow.id, mobileId: mobRow.id });
      unmatchedDual = unmatchedDual.filter((row) => row !== pcRow && row !== mobRow);
    }
  }

  // 2. Explicitly declared single-end modules (e.g. desktop-only sidebar/dropdown, mobile-only drawer/modals)
  const singlePatterns = Array.isArray(pairingConfig.singleEnd) ? pairingConfig.singleEnd : [];
  if (singlePatterns.length) {
    const remaining = [];
    for (const row of unmatchedDual) {
      if (singlePatterns.some((pattern) => matchesModulePattern(row.key, pattern))) trueSingleEnd.push(row);
      else remaining.push(row);
    }
    unmatchedDual = remaining;
  }

  // 3. Explicitly allowed repeated interactive roles (e.g. multiple btn/社媒按钮 or btn/切换语言 in one section)
  // 条目可以是组件角色（btn），也可以是模块名（btn/社媒按钮）；带 “/” 的条目按模块名匹配。
  const allowedEntries = Array.isArray(pairingConfig.allowRepeatedRoles) ? pairingConfig.allowRepeatedRoles : [];
  const allowedRoles = new Set(allowedEntries.filter((entry) => typeof entry === 'string' && !entry.includes('/')));
  const allowedPatterns = allowedEntries.filter((entry) => typeof entry === 'string' && entry.includes('/'));
  const repeatedAllowed = (row) => allowedRoles.has(row.role)
    || allowedPatterns.some((pattern) => matchesModulePattern(row.key, pattern));
  for (const row of raw.ambiguous) {
    if (row.reason === 'duplicate-module' && repeatedAllowed(row)) {
      for (const id of row.pcIds || []) trueSingleEnd.push({ key: row.key, end: 'pc-only', id });
      for (const id of row.mobileIds || []) trueSingleEnd.push({ key: row.key, end: 'mobile-only', id });
    } else {
      ambiguous.push(row);
    }
  }

  return { paired, trueSingleEnd, unmatchedDual, ambiguous };
}
