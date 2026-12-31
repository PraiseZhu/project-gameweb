// workflow-runner 独立发布，按 one-page 的 D/F 回复格式生成按钮内容。
// D/F 的回复必须来自本轮展示的选项。仅用于匹配版本，不作身份认证。
export function reviewReply(stage, version) {
  if (!['D', 'F'].includes(stage) || !/^[a-f0-9]{64}$/.test(version)) throw new Error('缺少有效验收版本');
  const label = Buffer.from(version, 'hex').toString('base64url').slice(0, 12);
  return '确认通过 ' + stage + '-' + label;
}

export function reviewSummary(stage, state, options) {
  const lines = ['先运行 ' + stage.toLowerCase() + ':preview，向用户展示本版预览和以下改动。'];
  const changes = options.reviewChanges ?? [];
  if (!Array.isArray(changes)) throw new Error('reviewChanges 应为改动列表');
  const user = [], extra = [], known = new Set();
  for (const row of changes) {
    if (typeof row?.path !== 'string' || !row.path.trim() ||
        typeof row.note !== 'string' || !row.note.trim()) throw new Error('每项改动须提供 path 和 note');
    const item = JSON.stringify(row.path) + ' ' + JSON.stringify(row.note);
    if (row.source === 'user') user.push(item);
    else extra.push((row.source === 'model' ? '模型额外改动，须单独提示：' : '来源待核对：') + item);
    known.add(row.path);
  }
  if (state.staleApprovals?.[stage.toLowerCase()]) lines.push('旧确认已失效，须重新验收。');
  if (user.length) lines.push('用户要求的改动：' + user.join('；'));
  lines.push(...extra);
  if (state.changedFiles === null) lines.push('缺少可比较的清单，请核对改动来源。');
  for (const path of state.changedFiles ?? []) {
    if (!known.has(path)) lines.push('来源待核对：' + JSON.stringify(path));
  }
  if (!state.fingerprint) return lines.concat('缺少有效验收版本，不能确认。').join('\n');
  lines.push('请提供本版确认选项“' + reviewReply(stage, state.fingerprint) + '”，等待用户选择。禁止代填或改写旧回复。');
  // 保留现有 CLI 调用方读取的版本字段。
  return lines.join('\n') + '（fingerprint: ' + state.fingerprint + '）';
}
