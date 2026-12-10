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

// 页面语言 tag（zh-CN / zh-TW / en / ja / ko）与 LANG_CODES 五码（cn/tw/en/jp/kr）的
// 共享双向映射。obligations / renderer / compile 共用这一份，不复制。
export const LANGUAGE_TAG_OF_CODE = Object.freeze({ cn: 'zh-CN', tw: 'zh-TW', en: 'en', jp: 'ja', kr: 'ko' });
export const LANGUAGE_CODE_OF_TAG = Object.freeze({ 'zh-CN': 'cn', 'zh-TW': 'tw', en: 'en', ja: 'jp', ko: 'kr' });

/** 五码 → 页面语言 tag；未知输入原样返回（与既有 langTag 行为一致）。 */
export function langTagOf(code) {
  return LANGUAGE_TAG_OF_CODE[code] ?? code;
}

/** 页面语言 tag → 五码；非字符串或未知输入返回 null（不猜）。
 *  必须用自有键检查：直接索引普通对象会把 constructor/toString/__proto__ 当合法 tag。 */
export function langCodeOf(tag) {
  if (typeof tag !== 'string') return null;
  return Object.hasOwn(LANGUAGE_CODE_OF_TAG, tag) ? LANGUAGE_CODE_OF_TAG[tag] : null;
}
