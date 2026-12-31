// D/F 的回复必须来自本轮展示的选项。仅用于匹配版本，不作身份认证。
export function reviewReply(stage, version) {
  if (!['D', 'F'].includes(stage) || !/^[a-f0-9]{64}$/.test(version)) throw new Error('缺少有效验收版本');
  const label = Buffer.from(version, 'hex').toString('base64url').slice(0, 12);
  return '确认通过 ' + stage + '-' + label;
}

// 只在新签发时检查，已归档的 v1 凭证仍按原规则复验。
export function requireReviewReply(stage, version, basis) {
  if (basis.trim() !== reviewReply(stage, version)) {
    throw new Error('未收到本版验收回复。请先展示最新预览与改动，再请用户选择本版确认项。不得改写旧回复。');
  }
}
