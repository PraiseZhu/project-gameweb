// language-selfnames.mjs — dropmenu 语言行封闭自称表的唯一来源（假定 A9 第 4 条）
// 行内字归一空格与大小写后命中本表即语言选项；判不出不猜中文、不回落 zh-CN。
// key 用页面语言 key（zh-CN / zh-TW / en / ja / ko），与 img/ lang 轴的 cn/tw/en/jp/kr 不是同一套编码。

export const LANGUAGE_SELF_NAMES = Object.freeze({
  'zh-CN': '简体中文',
  'zh-TW': '繁體中文',
  en: 'English',
  ja: '日本語',
  ko: '한국어',
});

const normalizeSelfName = (text) => String(text ?? '').replace(/\s+/g, '').toLowerCase();

const LOOKUP = new Map(Object.entries(LANGUAGE_SELF_NAMES).map(([locale, name]) => [normalizeSelfName(name), locale]));

/**
 * 归一空格与大小写后查封闭自称表。
 * @returns {string|null} 页面语言 key，命中即返回；判不出返回 null（不猜）。
 */
export function localeOfSelfName(text) {
  const normalized = normalizeSelfName(text);
  if (!normalized) return null;
  return LOOKUP.get(normalized) ?? null;
}
