import { missingGlyphs } from '../cmap.mjs';
import { normalizeEnglishQuotesText } from './locale-typography.mjs';

const token = /\{\{\s*[\w.]+\s*\}\}|\{[\w.]+\}|%\d+\$[sdif]|%[sdif]/gu;
const tokens = (text) => [...text.matchAll(token)].map(([match]) => match.replace(/\s/g, '')).sort();
export const localeTags = Object.freeze({ cn:'zh-CN', tw:'zh-TW', en:'en', jp:'ja', kr:'ko' });

export function checkedLocale(lang) {
  if (!Object.hasOwn(localeTags, lang)) throw new Error('不支持的语言（E 不接受 RTL）：' + lang);
  return localeTags[lang];
}

export function auditCopy({ source, translation, font, target, lang = null }) {
  if (translation == null || typeof translation === 'string' && !translation.trim()) {
    return { text:'—', untranslated:true, warnings:[] };
  }
  if (typeof translation !== 'string' || JSON.stringify(tokens(source)) !== JSON.stringify(tokens(translation))) {
    throw new Error('动态占位符不一致：' + target);
  }
  const warnings = [];
  let text = translation;
  if (typeof lang === 'string' && /^en(?:-|$)/i.test(lang)) {
    const normalized = normalizeEnglishQuotesText(text, { lang });
    if (normalized !== text) {
      warnings.push('英文弯引号已规范为 ASCII 直引号');
      text = normalized;
    }
  }
  if (text !== text.trim() || /[\p{Cc}\p{Cf}\uFFFD]/u.test(text.replace(/[\n\t]/g, ''))) warnings.push('译文包含边界空白、控制字符或替换字符');
  if (!font) throw new Error('缺目标语言核验字体：' + target);
  const missing = missingGlyphs(font, text);
  if (missing.length) throw new Error('目标语言字体缺字：' + target + ' / ' + missing.join(' '));
  return { text, untranslated:false, warnings };
}

/** gw #11：临时表未确认译文（confirmed:false 或已标 review=pending）须在预览标记待审。 */
export function isPendingReviewRow(row) {
  return Boolean(row) && (row.confirmed === false || row.review === 'pending');
}

export function translationIndex({ matched, pending }, lang) {
  const values = new Map();
  for (const row of [...matched, ...pending]) {
    const key = JSON.stringify([row.end, row.nodeId]);
    const value = { source:row.characters, translation:row.byLang?.[lang] };
    if (row.confirmed !== undefined) value.confirmed = row.confirmed !== false;
    if (row.sourceVersion !== undefined) value.sourceVersion = row.sourceVersion ?? null;
    const previous = values.get(key);
    if (previous && (previous.source !== value.source || previous.translation !== value.translation)) throw new Error('译文定位冲突：' + key);
    if (previous && previous.confirmed === false) value.confirmed = false;
    values.set(key, value);
  }
  return values;
}

// 翻译表三态合同（issue #270，E 消费端硬闸）：正式表严格核验；临时表允许流转但每条
// 未确认译文必须带 confirmed:false 与来源版本、且在 unconfirmed 交接记录显式标出；
// 无表必须是受控 not-claimed（missing）；空表与未确认的无表严禁流入多语言制作，
// 不得靠空文件静默跳过文案门。返回规范化后的状态信息供调用方记录。
export function assertTranslationTableContract(translations, { languages = [] } = {}) {
  if (!translations || typeof translations !== 'object') {
    throw new Error('翻译表合同缺失：B3 包内没有译文数据');
  }
  const targets = Array.isArray(translations.targetLanguages) ? translations.targetLanguages : [];
  const state = typeof translations.tableState === 'string' ? translations.tableState : null;
  // 旧版包没有 tableState（向后兼容）：有 pending 行即历史受控占位，不追溯状态；
  // 新包必须显式带状态。 empty / missing-unconfirmed 出现在包里即数据损坏或越权打包。
  if (state != null && !['formal', 'provisional', 'missing'].includes(state)) {
    throw new Error('翻译表状态非法或不可流转：' + state + '（空表必须显式报错，未确认无表必须先经 B2 受控确认）');
  }
  const rows = [...(translations.matched ?? []), ...(translations.pending ?? [])];
  const unconfirmed = rows.filter((row) => row.confirmed === false);
  for (const row of unconfirmed) {
    if (typeof row.sourceVersion !== 'string' || !row.sourceVersion.trim()) {
      throw new Error('临时表未确认译文缺来源版本：' + (row.nodeId ?? '?'));
    }
  }
  if (state === 'provisional' || unconfirmed.length) {
    const recorded = Array.isArray(translations.unconfirmed) ? translations.unconfirmed : [];
    const keyOfRow = (row) => row.end + ':' + row.nodeId;
    const need = unconfirmed.map(keyOfRow).sort();
    const got = recorded.map(keyOfRow).sort();
    if (JSON.stringify(need) !== JSON.stringify(got)) {
      throw new Error('临时表未确认译文未在交接记录中显式标出');
    }
  }
  // 槽位豁免只允许显式声明语言且必须在范围目标内——豁免不得超出本语言真源。
  if (Array.isArray(translations.allowEmptyLanguages)) {
    const bad = translations.allowEmptyLanguages.filter((lang) => !targets.includes(lang));
    if (bad.length) throw new Error('槽位豁免语言超出外语目标范围：' + bad.join(','));
  }
  return { state: state ?? (targets.length ? 'missing' : 'formal'), unconfirmed: unconfirmed.length, targets };
}
