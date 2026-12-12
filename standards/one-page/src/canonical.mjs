import { createHash } from 'node:crypto';

export function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] === undefined) continue;
      out[key] = canonicalize(value[key]);
    }
    return out;
  }
  return value;
}

export function canonicalJson(value) {
  return JSON.stringify(canonicalize(value));
}

export function sha256Hex(value) {
  const text = typeof value === 'string' ? value : canonicalJson(value);
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

// 严格 ISO 时间（A16 复审加固）：格式完整锚定 YYYY-MM-DDTHH:mm:ss(.sss)?(Z|±HH:mm)，
// 必须带时区；并按年月日时分秒回读校验，防止 Date 归一（2026-02-30 被算成 3 月 2 日
// 这类假合法）混进豁免复核记录。Date.parse 的宽容解析单独使用不算数。
const ISO_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|[+-]\d{2}:\d{2})$/;
export function strictIsoTime(value) {
  if (typeof value !== 'string') return false;
  const match = ISO_TIME.exec(value);
  if (!match) return false;
  const [, year, month, day, hour, minute, second, fraction, zone] = match;
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) return false;
  const offsetMin = zone === 'Z' ? 0
    : (zone[0] === '-' ? -1 : 1) * (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(4, 6)));
  if (zone !== 'Z' && (Number(zone.slice(1, 3)) > 23 || Number(zone.slice(4, 6)) > 59)) return false;
  // 把 UTC 毫秒加回输入时区得到墙钟时间，逐字段比对：任何被 Date 归一的输入
  // （02-30 → 03-02、25:00 → 次日 01:00、13 月）都会在年月日时分秒上对不上。
  const back = new Date(ms + offsetMin * 60000);
  const parts = [year, month, day, hour, minute, second].map(Number);
  if (back.getUTCFullYear() !== parts[0] || back.getUTCMonth() + 1 !== parts[1] || back.getUTCDate() !== parts[2]
    || back.getUTCHours() !== parts[3] || back.getUTCMinutes() !== parts[4] || back.getUTCSeconds() !== parts[5]) return false;
  const millis = Number((fraction ?? '0').padEnd(3, '0'));
  if (back.getUTCMilliseconds() !== millis) return false;
  return true;
}
