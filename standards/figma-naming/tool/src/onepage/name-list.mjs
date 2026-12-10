// 中文按包含；英文不分大小写、前后不能是英文字母。关闭名单和社媒名单共用这一份。
export const CLOSE_TERMS = Object.freeze(['关闭', 'close']);
export const SOCIAL_TERMS = Object.freeze([
  '社媒', '社交', '关注我们', 'Social', 'SNS',
  'Discord', 'Twitter', 'YouTube', 'Facebook', 'Instagram', 'TikTok',
  '抖音', '微博', '微信', 'B站', 'bilibili', '小红书', 'QQ',
  'Reddit', 'Telegram', 'LINE', 'KakaoTalk', 'Twitch',
]);

export function socialLinkKey(id) {
  return 's' + Buffer.from(String(id ?? ''), 'utf8').toString('hex');
}

export function nameListHit(text, terms) {
  const raw = String(text ?? '');
  for (const term of terms || []) {
    if (!term) continue;
    if (/[A-Za-z]/.test(term)) {
      const body = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (new RegExp(`(?<![A-Za-z])${body}(?![A-Za-z])`, 'i').test(raw)) return true;
    } else if (raw.includes(term)) return true;
  }
  return false;
}
