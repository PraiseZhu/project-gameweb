// Wave 2-C 多语言文字排版与字重规范（纯函数 + 真实 Chromium 行断核验）。
// 所有输入输出均为合成/脱敏接口，不包含任何项目真实文案或路径。
import {
  COPY_SHORTEN_SCHEMA,
  READABLE_FONT_FLOOR_PX,
  estimateCopyShrink,
  renderCopyShortenMarkdown,
} from '../b-copy-shorten.mjs';
import { missingGlyphs } from '../cmap.mjs';
import {
  SLOT_KIND,
  classifyTypographySlot,
  groupLockKey,
  localeSelector,
  readableFloorPxForEnd,
} from './locale-css-fit.mjs';

export { SLOT_KIND, classifyTypographySlot, groupLockKey, readableFloorPxForEnd };

function mergedFloors(floors) {
  return {
    mobile: Number(floors?.mobile ?? READABLE_FONT_FLOOR_PX.mobile),
    desktop: Number(floors?.desktop ?? READABLE_FONT_FLOOR_PX.desktop),
  };
}

export function buildSlotShortenReport({ rows = [], lang = 'en', end = 'desktop', floors = READABLE_FONT_FLOOR_PX } = {}) {
  const resolvedFloors = mergedFloors(floors);
  const items = [];
  let totalChecked = 0;
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const baseFontSizePx = Number(row.baseFontSizePx ?? row.fontPx ?? row.designFontPx ?? row.fontSize ?? NaN);
    const targetText = String(row.targetText ?? row.text ?? row.translation ?? '');
    const sourceText = String(row.sourceText ?? row.source ?? '');
    const slotWidthPx = Number(row.slotWidthPx ?? row.box?.w ?? row.ceiling?.w ?? 0) || 0;
    const slotHeightPx = Number(row.slotHeightPx ?? row.box?.h ?? row.ceiling?.h ?? 0) || 0;
    const lineHeightPx = Number(row.lineHeightPx ?? row.lineHeight ?? 0) || 0;
    const rowEnd = row.end ?? end;
    const targetLang = row.targetLang ?? row.lang ?? lang;
    totalChecked += 1;
    const estimate = Number.isFinite(baseFontSizePx) && baseFontSizePx > 0
      ? estimateCopyShrink({
        sourceText,
        targetText,
        baseFontSizePx,
        slotWidthPx,
        slotHeightPx,
        lineHeightPx,
        end: rowEnd,
        targetLang,
        maxLines: 1,
        floors: resolvedFloors,
      })
      : { floorPx: rowEnd === 'mobile' ? resolvedFloors.mobile : resolvedFloors.desktop,
        estimatedFontSizePx: null, shrinkRatio: 1, maxLines: 1, slotWidthPx, slotHeightPx,
        exceedsFloor: false, suggestedMaxChars: null, suggestedShortenPercent: null,
        actionRequired: null };
    const flagged = estimate.exceedsFloor === true || row.forceShortenFlag === true;
    if (!flagged) continue;
    items.push({
      end: rowEnd,
      nodeId: row.nodeId ?? row.id ?? null,
      nodeName: row.nodeName ?? row.name ?? null,
      section: row.section ?? null,
      targetLang,
      sourceText,
      targetText,
      baseFontSizePx: Number.isFinite(baseFontSizePx) ? baseFontSizePx : null,
      estimatedFontSizePx: estimate.estimatedFontSizePx,
      floorPx: estimate.floorPx,
      shrinkRatio: estimate.shrinkRatio,
      maxLines: estimate.maxLines ?? 1,
      slotWidthPx,
      slotHeightPx,
      exceedsFloor: true,
      suggestedMaxChars: estimate.suggestedMaxChars,
      suggestedShortenPercent: estimate.suggestedShortenPercent,
      actionRequired: estimate.actionRequired ?? 'human-copy-shorten',
      ...(row.forceShortenFlag === true ? { forceShortenFlag: true } : {}),
    });
  }
  const report = {
    schema: COPY_SHORTEN_SCHEMA,
    floors: resolvedFloors,
    totalChecked,
    flaggedCount: items.length,
    items,
  };
  return { ...report, markdown: renderCopyShortenMarkdown(report) };
}

export function buildVerticalCenterRules({ tag, verticalCenterRegions = [], domIdByNodeId = new Map(), byEnd = null } = {}) {
  if (!tag) throw new Error('缺垂直居中规则语言标签');
  const lookup = domIdByNodeId instanceof Map
    ? domIdByNodeId
    : new Map(Object.entries(domIdByNodeId ?? {}));
  const mapFor = (region) => {
    if (!byEnd) return null;
    if (byEnd instanceof Map) return byEnd;
    if (region?.end && byEnd[region.end] instanceof Map) return byEnd[region.end];
    for (const map of Object.values(byEnd)) {
      if (map instanceof Map && map.has(region?.nodeId)) return map;
    }
    return null;
  };
  const nodeFor = (region) => mapFor(region)?.get(region?.nodeId) ?? null;
  const rules = [];
  const seen = new Set();
  for (const region of verticalCenterRegions ?? []) {
    if (region?.align !== 'v-center') continue;
    const domId = region.domId ?? lookup.get((region.end ?? '') + ':' + region.nodeId) ?? lookup.get(region.nodeId);
    if (!domId) continue;
    const selector = localeSelector(tag, domId);
    if (seen.has(selector)) continue;
    seen.add(selector);
    const node = nodeFor(region);
    const layoutMode = node?.layout?.layoutMode ?? null;
    const pureText = node?.type === 'TEXT' || region.role === 'copy';
    if (pureText || layoutMode === 'VERTICAL' || (!node && !layoutMode)) {
      rules.push(selector + '{display:flex;flex-direction:column;justify-content:center}');
    } else if (layoutMode === 'HORIZONTAL') {
      rules.push(selector + '{display:flex;flex-direction:row;align-items:center}');
    } else {
      // C2 普通 grid 容器：保持 grid 布局用 align-content 居中；子节点恢复独立自动网格行
      // （不沿用 C2 的 grid-area:1/1，避免多子节点叠进同一个 cell），并中和 margin-top 偏移。
      let gap = null;
      const map = mapFor(region);
      if (map && node) {
        const children = [...map.values()]
          .filter((item) => item?.parentId === node.id && Number.isFinite(item?.box?.y) && Number.isFinite(item?.box?.h))
          .sort((a, b) => a.box.y - b.box.y);
        for (let i = 0; i + 1 < children.length; i += 1) {
          const delta = children[i + 1].box.y - (children[i].box.y + children[i].box.h);
          if (Number.isFinite(delta) && delta >= 0) gap = gap == null ? delta : Math.min(gap, delta);
        }
      }
      const gapDecl = gap != null && gap > 0 ? ';row-gap:' + (gap / 200).toFixed(4) + 'rem' : '';
      rules.push(selector + '{display:grid;align-content:center' + gapDecl + '}');
      rules.push(selector + ' > *{grid-area:auto;margin-top:0}');
    }
  }
  return rules;
}

function rectCenterY(value) {
  if (!value || typeof value !== 'object') return NaN;
  if (Number.isFinite(value.centerY)) return value.centerY;
  if (Number.isFinite(value.top) && Number.isFinite(value.bottom)) return (value.top + value.bottom) / 2;
  if (Number.isFinite(value.y) && Number.isFinite(value.height)) return value.y + value.height / 2;
  if (Number.isFinite(value.y) && Number.isFinite(value.h)) return value.y + value.h / 2;
  return NaN;
}

export function auditDecoratedTitleCentering({ left, title, right }, { tolerancePx = 2 } = {}) {
  const leftY = rectCenterY(left);
  const titleY = rectCenterY(title);
  const rightY = rectCenterY(right);
  const deltaLeftPx = Math.abs(leftY - titleY);
  const deltaRightPx = Math.abs(rightY - titleY);
  const deltaSidesPx = Math.abs(leftY - rightY);
  const maxDeltaPx = Math.max(deltaLeftPx, deltaRightPx, deltaSidesPx);
  return {
    ok: Number.isFinite(maxDeltaPx) && maxDeltaPx <= tolerancePx,
    maxDeltaPx,
    deltaLeftPx,
    deltaRightPx,
    deltaSidesPx,
  };
}

export function auditGroupLockConsistency(measuredRows, { tolerancePx = 0.01 } = {}) {
  const groups = new Map();
  for (const row of measuredRows ?? []) {
    const key = groupLockKey(row);
    if (key == null) continue;
    const list = groups.get(key) ?? [];
    list.push(row);
    groups.set(key, list);
  }
  const violations = [];
  const fields = [
    ['fontSizePx', (row) => Number(row.fontSizePx ?? row.fontPx)],
    ['lineHeightPx', (row) => Number(row.lineHeightPx ?? row.lineHeight ?? 0)],
    ['letterSpacingPx', (row) => Number(row.letterSpacingPx ?? row.letterSpacing ?? 0)],
  ];
  for (const [key, group] of groups) {
    if (group.length < 2) continue;
    const reference = group[0];
    for (const [field, read] of fields) {
      const expected = read(reference);
      for (const member of group.slice(1)) {
        const actual = read(member);
        if (!Number.isFinite(expected) || !Number.isFinite(actual) || Math.abs(expected - actual) > tolerancePx) {
          violations.push({
            key,
            field,
            referenceId: reference.id ?? null,
            id: member.id ?? null,
            expected,
            actual,
            delta: Number.isFinite(expected) && Number.isFinite(actual) ? Math.abs(expected - actual) : null,
          });
        }
      }
    }
  }
  return { ok: violations.length === 0, groupsChecked: groups.size, violations };
}

const QUOTE_RULES = [
  [/[\u2018\u2019\uFF07]/g, "'"],
  [/[\u201C\u201D\uFF02]/g, '"'],
];

export function normalizeEnglishQuotes(text, { lang = 'en' } = {}) {
  const value = String(text ?? '');
  if (!/^en(?:-|$)/i.test(String(lang || ''))) {
    return { text: value, normalized: false, count: 0 };
  }
  let out = value;
  let count = 0;
  for (const [pattern, replacement] of QUOTE_RULES) {
    out = out.replace(pattern, () => { count += 1; return replacement; });
  }
  return { text: out, normalized: count > 0, count };
}

export function normalizeEnglishQuotesText(text, opts) {
  return normalizeEnglishQuotes(text, opts).text;
}

export const LANG_WEIGHT_MAP_SCHEMA = 'onepage-lang-weight-map/v1';
export const LANG_WEIGHT_SLOTS = Object.freeze(['heading', 'subheading', 'body', 'caption', 'button']);
export const LANG_WEIGHT_LANGUAGES = Object.freeze(['zh-CN', 'zh-TW', 'en', 'ja', 'ko']);

function weightsContainer(templateObj) {
  if (templateObj?.languages && typeof templateObj.languages === 'object' && !Array.isArray(templateObj.languages)) {
    return templateObj.languages;
  }
  return templateObj;
}

export function validateLangWeightMapTemplate(templateObj) {
  const errors = [];
  if (!templateObj || typeof templateObj !== 'object' || Array.isArray(templateObj)) {
    return { ok: false, errors: ['字重映射模板必须是对象'] };
  }
  if (templateObj.schema !== LANG_WEIGHT_MAP_SCHEMA) {
    errors.push('字重映射模板 schema 必须为 ' + LANG_WEIGHT_MAP_SCHEMA);
  }
  if (!Object.hasOwn(templateObj, 'projectOverrides')) {
    errors.push('字重映射模板缺 projectOverrides');
  } else {
    const overrides = templateObj.projectOverrides;
    if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides) || Object.keys(overrides).length) {
      errors.push('标准仓字重映射模板 projectOverrides 必须为空对象');
    }
  }
  const container = weightsContainer(templateObj);
  for (const lang of LANG_WEIGHT_LANGUAGES) {
    const entry = container?.[lang];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      errors.push('字重映射模板缺语言映射：' + lang);
      continue;
    }
    for (const slot of LANG_WEIGHT_SLOTS) {
      const weight = entry[slot];
      if (typeof weight !== 'number' || !Number.isFinite(weight) || weight < 100 || weight > 900) {
        errors.push('字重映射非法：' + lang + '.' + slot + '=' + String(weight));
      }
    }
  }
  return { ok: errors.length === 0, errors };
}

export function renderLangWeightMapCss(weightMap) {
  const container = weightsContainer(weightMap);
  const rules = [];
  if (!container || typeof container !== 'object') return rules;
  for (const [lang, entry] of Object.entries(container)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    if (!/^[a-zA-Z-]+$/.test(lang)) continue;
    const declarations = [];
    for (const slot of LANG_WEIGHT_SLOTS) {
      const weight = entry[slot];
      if (typeof weight !== 'number' || !Number.isFinite(weight)) continue;
      declarations.push('--weight-' + slot + ':' + weight);
    }
    if (!declarations.length) continue;
    rules.push('html:lang(' + lang + '){' + declarations.join(';') + '}');
  }
  return rules;
}

function isKoreanTag(tag) {
  const value = String(tag || '').toLowerCase();
  return value === 'ko' || value === 'kr' || value.startsWith('ko-') || value.startsWith('kr-');
}

export function semanticWrapCssForLang(tag) {
  if (isKoreanTag(tag)) {
    return 'white-space:pre-wrap;overflow-wrap:normal;word-break:keep-all;line-break:strict';
  }
  return 'white-space:pre-wrap;overflow-wrap:normal;word-break:normal;line-break:strict';
}

const MONTHS = 'Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec';
const ATOMIC_NUMBER_SOURCE = '\\d+(?:[.,]\\d+)?';
const ATOMIC_UNIT_PATTERN_SOURCE = '(' + ATOMIC_NUMBER_SOURCE + ')[ \\t\\u00A0\\u2060]+(%|FPS|fps|GB|MB|KB|TB|ms|min|hrs?|days?|px|em|rem|pt|cm|mm|kg|km|ml|[hmsLg])(?=$|[^A-Za-z0-9_])';
const ATOMIC_DATE_PATTERN_SOURCE = '\\b(' + MONTHS + ')[ \\t\\u00A0\\u2060]+(\\d{1,2})(?![A-Za-z0-9])';

function supportsInsertedChar(supportedChars, ch) {
  if (supportedChars == null) return true;
  if (supportedChars instanceof Set) return supportedChars.has(ch);
  if (Array.isArray(supportedChars)) return supportedChars.includes(ch);
  if (typeof supportedChars === 'string') return supportedChars.includes(ch);
  return true;
}

export function isAtomicHyphenPair(left, right) {
  return /^[A-Z]/.test(String(left ?? ''))
    || /^\d/.test(String(right ?? ''))
    || /^[A-Z]$/.test(String(right ?? ''));
}

export function protectAtomicTokens(text, { supportedChars = null } = {}) {
  let out = String(text ?? '');
  const allowNbHyphen = supportsInsertedChar(supportedChars, '\u2011');
  // U+2060 是零宽格式控制符，本来就没有可见字形，永不按 cmap / supportedChars 跳过。
  const wordJoiner = '\u2060';
  const hyphenBind = allowNbHyphen ? '\u2011' : wordJoiner + '-' + wordJoiner;
  // 未传 supportedChars 或字体真实覆盖 NBSP 时用 \u00A0 绑定（不断行、保空格宽）；
  // 显式传入 supportedChars 且字体 cmap 缺 \u00A0 时保留 ASCII 空格，不吞空格也不制造系统回退。
  const joiningBind = supportsInsertedChar(supportedChars, '\u00A0') ? '\u00A0' : ' ';
  // 显式传入 supportedChars 且字体缺 U+2011 时，文本中已存在的 U+2011 同样回退为 WJ 夹 ASCII 连字符。
  if (supportedChars != null && !allowNbHyphen) {
    out = out.replace(/\u2011/g, wordJoiner + '-' + wordJoiner);
  }
  // ISO 日期：连字符绑定（优先不间断连字符，缺字时 Word Joiner 夹住 ASCII 连字符）。
  out = out.replace(/\b(\d{4})-(\d{2})-(\d{2})\b/g,
    (match, y, m, d) => y + hyphenBind + m + hyphenBind + d);
  // 型号 / 专有连字符：大写开头、数字段或单字母后缀改用不间断绑定。
  out = out.replace(/\b([A-Za-z][A-Za-z0-9]*)-([A-Za-z0-9]+)\b/g, (match, left, right) => {
    if (isAtomicHyphenPair(left, right)) return left + hyphenBind + right;
    return match;
  });
  // 乘号 + 数字：无空格用 word joiner 绑定（×10 → ×\u206010）；
  // 原带空格保留可见空格语义（有 NBSP 用 NBSP，缺 NBSP 用 WJ+空格+WJ），绝不吞空格。
  out = out.replace(/(\u00D7)([ \t\u00A0\u2060]*)(\d+)/g, (match, sign, spacing, digits) =>
    sign + (spacing ? joiningBind : wordJoiner) + digits);
  out = out.replace(/(^|[^\p{L}\p{N}])([xX])[ \t\u00A0\u2060]+(\d+)/gu, (match, prefix, sign, digits) => prefix + sign + joiningBind + digits);
  // 数字 + 单位与英文月 + 日：统一 NBSP 绑定（与审计共用同一正则源码）。
  out = out.replace(new RegExp(ATOMIC_UNIT_PATTERN_SOURCE, 'g'), '$1' + joiningBind + '$2');
  out = out.replace(new RegExp(ATOMIC_DATE_PATTERN_SOURCE, 'g'), '$1' + joiningBind + '$2');
  return out;
}

export function applySemanticCopyPreparation(text, { lang = 'en', supportedChars = null } = {}) {
  const normalized = normalizeEnglishQuotesText(text, { lang });
  return protectAtomicTokens(normalized, { supportedChars });
}

const RAW_ATOMIC_TOKEN_PATTERNS = [
  { kind: 'times', pattern: /(\u00D7)[ \t\u00A0\u2060]*(\d+)/g },
  { kind: 'times', pattern: /(^|[^\p{L}\p{N}])([xX][ \t\u00A0\u2060]+\d+)/gu, prefix: true },
  { kind: 'date', pattern: new RegExp('\\b(?:' + MONTHS + ')[ \\t\\u00A0\\u2060]+\\d{1,2}(?![A-Za-z0-9])', 'g') },
  { kind: 'iso', pattern: /\b\d{4}-\d{2}-\d{2}\b/g },
  { kind: 'hyphen', pattern: /\b([A-Za-z][A-Za-z0-9]*)-([A-Za-z0-9]+)\b/g, hyphen: true },
  { kind: 'unit', pattern: new RegExp('(?:' + ATOMIC_NUMBER_SOURCE + ')[ \\t\\u00A0\\u2060]+(?:%|FPS|fps|GB|MB|KB|TB|ms|min|hrs?|days?|px|em|rem|pt|cm|mm|kg|km|ml|[hmsLg])(?=$|[^A-Za-z0-9_])', 'g') },
];

export function extractAtomicTokenRanges(text) {
  const source = String(text ?? '');
  const ranges = [];
  for (const def of RAW_ATOMIC_TOKEN_PATTERNS) {
    def.pattern.lastIndex = 0;
    for (const match of source.matchAll(def.pattern)) {
      if (def.hyphen && !isAtomicHyphenPair(match[1], match[2])) continue;
      const raw = match[0];
      const prefixLen = def.prefix && typeof match[1] === 'string' ? match[1].length : 0;
      const start = match.index + prefixLen;
      const end = match.index + raw.length;
      if (end <= start) continue;
      ranges.push({ start, end, kind: def.kind });
    }
  }
  ranges.sort((a, b) => a.start - b.start || b.end - a.end);
  const out = [];
  let cursor = 0;
  for (const range of ranges) {
    if (range.start < cursor) continue;
    out.push(range);
    cursor = range.end;
  }
  return out;
}

export function wrapAtomicTokensHtml(escapedText) {
  const text = String(escapedText ?? '').replace(/\u00A0/g, ' ').replace(/\u2060/g, '').replace(/\u2011/g, '-');
  const ranges = extractAtomicTokenRanges(text);
  if (!ranges.length) return text;
  let out = '';
  let pos = 0;
  for (const range of ranges) {
    out += text.slice(pos, range.start);
    out += '<span data-atomic-token style="white-space:nowrap">' + text.slice(range.start, range.end) + '</span>';
    pos = range.end;
  }
  out += text.slice(pos);
  return '<span data-atomic-flow style="display:inline">' + out + '</span>';
}

const ATOMIC_PATTERNS = [
  { pattern: new RegExp('(?:^|[^\\p{L}\\p{N}])[\\u00D7xX][ \\t\\u00A0\\u2060]*\\d+', 'gu') },
  { pattern: new RegExp(ATOMIC_DATE_PATTERN_SOURCE, 'g') },
  { pattern: /\b([A-Za-z][A-Za-z0-9]*)(?:\u2060)?[-\u2011](?:\u2060)?([A-Za-z0-9]+)\b/g, hyphen: true },
  { pattern: /\b\d{4}(?:\u2060)?[-\u2011](?:\u2060)?\d{2}(?:\u2060)?[-\u2011](?:\u2060)?\d{2}\b/g },
  { pattern: new RegExp(ATOMIC_UNIT_PATTERN_SOURCE, 'g') },
];

function isHangulSyllable(ch) {
  if (!ch) return false;
  const code = ch.codePointAt(0);
  return code >= 0xAC00 && code <= 0xD7A3;
}

function collectAtomicTokens(text, provided) {
  const tokens = [];
  const seen = new Set();
  const add = (token, index) => {
    if (!token) return;
    const key = index + ':' + token;
    if (seen.has(key)) return;
    seen.add(key);
    tokens.push({ token, index });
  };
  for (const token of provided ?? []) {
    if (typeof token !== 'string' || !token) continue;
    let from = 0;
    for (;;) {
      const index = text.indexOf(token, from);
      if (index < 0) break;
      add(token, index);
      from = index + token.length;
    }
  }
  for (const def of ATOMIC_PATTERNS) {
    const pattern = def.pattern;
    pattern.lastIndex = 0;
    const matches = text.matchAll(pattern);
    for (const match of matches) {
      if (def.hyphen && !isAtomicHyphenPair(match[1], match[2])) continue;
      const raw = match[0];
      const leading = /^[^\p{L}\p{N}×xX]/u.test(raw) ? 1 : 0;
      const token = raw.slice(leading).trimStart();
      add(token, match.index + leading + (raw.slice(leading).length - raw.slice(leading).trimStart().length));
    }
  }
  return tokens;
}

function fontBytesForAlias(locale, b3, alias) {
  const sha = /^locale-[^-]+-([0-9a-f]{8,})$/.exec(String(alias ?? ''))?.[1] ?? null;
  if (sha) {
    if (locale?.files instanceof Map) {
      for (const [path, bytes] of locale.files) {
        const clean = String(path).replace(/\\/g, '/');
        if (clean.includes('/font/' + sha + '.') || clean.startsWith('font/' + sha + '.')) return bytes;
      }
    }
    for (const [key, bytes] of b3?.payloads ?? []) {
      if (String(key).includes(sha)) return bytes;
    }
  }
  return null;
}

export function enrichLocaleRowsTypography(locale, { meta = null, designContracts = null, b3 = null } = {}) {
  if (!locale || !Array.isArray(locale.rows)) return locale;
  const byEnd = locale.byEnd ?? {};
  for (const row of locale.rows) {
    if (!row || typeof row !== 'object') continue;
    const nodeMap = byEnd[row.end];
    const node = nodeMap?.get?.(row.nodeId) ?? null;
    const ancestors = (node?.ancestorIds ?? []).map((id) => nodeMap?.get?.(id)).filter(Boolean);
    const chain = [node, ...ancestors].filter(Boolean);
    if (row.name == null) row.name = node?.name ?? ancestors.find((item) => item?.name)?.name ?? null;
    row.layoutSizingVertical = row.layoutSizingVertical ?? node?.layout?.layoutSizingVertical ?? null;
    if (row.rotated == null) {
      row.rotated = Boolean(node?.rotated || (Number(node?.rotation ?? 0) % 360 !== 0));
    }
    row.insideBtn = row.insideBtn ?? chain.some((item) => item?.role === 'btn' || /^btn\//i.test(item?.name ?? ''));
    const parentNode = node?.parentId ? nodeMap?.get?.(node.parentId) ?? null : ancestors[0] ?? null;
    row.parentRole = row.parentRole ?? parentNode?.role ?? null;
    row.unboundedHeight = row.unboundedHeight ?? (
      row.layoutSizingVertical === 'HUG'
      || node?.layout?.layoutSizingVertical === 'HUG'
      || node?.text?.autoResize === 'HEIGHT'
      || node?.text?.textAutoResize === 'HEIGHT'
      || row.fontGeometry?.autoResize === 'HEIGHT'
    );
    if (row.singleLine == null) {
      if (typeof node?.singleLine === 'boolean') row.singleLine = node.singleLine;
      else if (node?.text?.autoResize === 'WIDTH_AND_HEIGHT') row.singleLine = true;
      else if (row.fontGeometry?.singleLine === true && (row.fontGeometry?.autoWidth === true || row.insideBtn)) row.singleLine = true;
      else row.singleLine = false;
    }
    const slotName = (() => {
      let raw = String(row.name ?? node?.name ?? '');
      raw = raw.replace(/@[^\s/]*/g, '').trim();
      raw = raw.replace(/^(?:copy|text|label|btn|button)(?:\/|$)/i, '').trim();
      raw = raw.replace(/^\/+/, '').trim();
      return raw || String(row.role ?? 'copy');
    })();
    const switchAncestor = chain.find((item) => item?.role === 'switch' || /^switch(?:\/|$)/i.test(item?.name ?? ''));
    if (row.switchGroup == null && switchAncestor) {
      row.switchGroup = String(switchAncestor.id ?? switchAncestor.name) + ':' + slotName;
    }
    const navAncestor = chain.find((item) => item?.role === 'nav' || /^(?:nav|menu|sidebar)(?:\/|$)/i.test(item?.name ?? ''));
    if (row.navColumnGroup == null && navAncestor) {
      row.navColumnGroup = String(navAncestor.id ?? navAncestor.name);
    }
    const cardAncestor = ancestors.find((item) => /(?:^|\/)(?:card|item|tile)(?:\/|$)/i.test(item?.name ?? ''));
    const rowContainer = (() => {
      if (cardAncestor) {
        const cardIndex = chain.indexOf(cardAncestor);
        const above = [
          ...(cardAncestor.ancestorIds ?? []).map((id) => nodeMap?.get?.(id)).filter(Boolean),
          ...(cardIndex >= 0 ? chain.slice(cardIndex + 1) : []),
        ];
        return above.find((item) => item && item.id !== cardAncestor.id && item.layout?.layoutMode === 'HORIZONTAL') ?? null;
      }
      return chain.find((item) => {
        if (!item || item.id === node?.id || item.layout?.layoutMode !== 'HORIZONTAL') return false;
        if (item.role === 'card' || /card|row|item|list|grid/i.test(item.name ?? '')) return true;
        if (item.role && item.role !== 'grp' && item.role !== 'sec') return true;
        if (!nodeMap?.values) return false;
        let siblings = 0;
        for (const candidate of nodeMap.values()) if (candidate?.parentId === item.id) siblings += 1;
        return siblings >= 2;
      }) ?? null;
    })();
    if (row.cardRowGroup == null && rowContainer) {
      row.cardRowGroup = String(rowContainer.id) + ':' + slotName;
    }
    row.slotKind = classifyTypographySlot(row);
    // unboundedHeight 只属于 unbounded-wrap；HARD_SINGLE_LINE 即使带 HUG / HEIGHT 也不得豁免 overflowH。
    row.unboundedHeight = row.slotKind === SLOT_KIND.UNBOUNDED_WRAP;

    if (typeof row.text === 'string' && row.text) {
      const resources = Array.isArray(row.targetFont?.resources) ? row.targetFont.resources : [];
      const bytesList = resources.map((resource) => fontBytesForAlias(locale, b3, resource?.alias)).filter(Boolean);
      let supportedChars = null;
      if (bytesList.length) {
        supportedChars = new Set();
        for (const ch of ['\u00A0', '\u2011', '\u2060']) {
          const covered = bytesList.some((bytes) => {
            try { return missingGlyphs(bytes, ch).length === 0; } catch { return false; }
          });
          if (covered) supportedChars.add(ch);
        }
      }
      const textLang = locale.tag ?? locale.lang ?? '';
      const normalizedText = normalizeEnglishQuotesText(
        String(row.text ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n'), { lang: textLang });
      const candidateRanges = extractAtomicTokenRanges(normalizedText);
      const lacksNbsp = supportedChars != null && !supportedChars.has('\u00A0');
      const hasSpaceToken = candidateRanges.some((range) => /[ \t\u00A0]/.test(normalizedText.slice(range.start, range.end)));
      const wrapAtomicTokens = Boolean(candidateRanges.length && lacksNbsp && hasSpaceToken);
      let prepared;
      if (wrapAtomicTokens) {
        // 目标字体缺 NBSP 时：row.text 归一为 ASCII 空格 + 原 ASCII 词元（清除 NBSP/WJ/U+2011），
        // 由 localeHtml 按 atomicTokenRanges 包裹 <span data-atomic-token style="white-space:nowrap">。
        prepared = normalizedText
          .replace(/\u00A0/g, ' ')
          .replace(/\u2060/g, '')
          .replace(/\u2011/g, '-');
        row.wrapAtomicTokens = true;
        row.atomicTokenRanges = extractAtomicTokenRanges(prepared);
      } else {
        row.wrapAtomicTokens = false;
        delete row.atomicTokenRanges;
        prepared = protectAtomicTokens(normalizedText, { supportedChars });
      }
      if (prepared !== row.text) {
        row.text = prepared;
        if (resources.length) {
          const textChars = [...new Set([...String(row.text)].filter((ch) => ![10, 13, 32, 0x2060].includes(ch.codePointAt(0))))];
          for (const resource of resources) {
            if (!Array.isArray(resource?.coveredChars)) continue;
            const bytes = fontBytesForAlias(locale, b3, resource.alias);
            if (!bytes) continue;
            let missing = [];
            try { missing = missingGlyphs(bytes, textChars.join('')); } catch { continue; }
            const missingSet = new Set(missing);
            const merged = new Set(resource.coveredChars);
            for (const ch of textChars) if (!missingSet.has(ch)) merged.add(ch);
            resource.coveredChars = [...merged];
          }
        }
      }
    }
    // 仅 U+2060 零宽格式控制符：不按 cmap 过滤，显式纳入主资源 declaredCoverage；
    // U+00A0 必须由字体真实 cmap 覆盖，绝不伪造写入 coveredChars。
    if (typeof row.text === 'string' && row.text.includes('\u2060')) {
      const primary = row.targetFont?.resources?.[0];
      if (primary && Array.isArray(primary.coveredChars) && !primary.coveredChars.includes('\u2060')) {
        primary.coveredChars = [...new Set([...primary.coveredChars, '\u2060'])];
      }
    }
  }
  void meta;
  void designContracts;
  return locale;
}

export async function auditRenderedLineBreaks(page, {
  selectors = [],
  orphanRatio = 0.25,
  lang = '',
  atomicTokens = [],
  ignoreOverflow = false,
} = {}) {
  const report = await page.evaluate(({ selectors, orphanRatio, lang, atomicTokens, atomicHyphenSource, atomicUnitSource, atomicDateSource }) => {
    const HANGUL = (ch) => {
      if (!ch) return false;
      const code = ch.codePointAt(0);
      return code >= 0xAC00 && code <= 0xD7A3;
    };
    const orphanRatioValue = Number.isFinite(Number(orphanRatio)) && Number(orphanRatio) > 0 ? Number(orphanRatio) : 0.25;
    const isKorean = /^(?:ko|kr)(?:-|$)/i.test(String(lang || ''));
    const results = [];
    const violations = [];
    const MONTHS = 'Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec';
    const atomicHyphen = (0, eval)('(' + atomicHyphenSource + ')');
    const tokenPatterns = [
      { pattern: new RegExp('(?:^|[^\\p{L}\\p{N}])[\\u00D7xX][ \\t\\u00A0\\u2060]*\\d+', 'gu') },
      { pattern: new RegExp(atomicDateSource, 'g') },
      { pattern: /\b([A-Za-z][A-Za-z0-9]*)(?:\u2060)?[-\u2011](?:\u2060)?([A-Za-z0-9]+)\b/g, hyphen: true },
      { pattern: /\b\d{4}(?:\u2060)?[-\u2011](?:\u2060)?\d{2}(?:\u2060)?[-\u2011](?:\u2060)?\d{2}\b/g },
      { pattern: new RegExp(atomicUnitSource, 'g') },
    ];
    for (const selector of selectors) {
      const el = document.querySelector(selector);
      if (!el) {
        results.push({ selector, found: false });
        violations.push({ type: 'selector-missing', selector, message: '找不到待检节点：' + selector });
        continue;
      }
      const style = getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      const overflow = el.scrollWidth > el.clientWidth + 1;
      const rotated = (() => {
        for (let current = el; current && current.nodeType === 1; current = current.parentElement) {
          const transform = getComputedStyle(current).transform;
          if (!transform || transform === 'none') continue;
          const matrix = /^matrix\(([^)]+)\)$/.exec(transform);
          if (matrix) {
            const parts = matrix[1].split(',').map(Number);
            if (Math.abs(parts[1]) > 1e-4 || Math.abs(parts[2]) > 1e-4) return true;
          }
          const matrix3d = /^matrix3d\(([^)]+)\)$/.exec(transform);
          if (matrix3d) {
            const parts = matrix3d[1].split(',').map(Number);
            if (Math.abs(parts[1]) > 1e-4 || Math.abs(parts[2]) > 1e-4) return true;
          }
        }
        return false;
      })();
      if (rotated) {
        results.push({
          selector, found: true, text: el.textContent, rotated: true,
          lineCount: 0, lines: [], overflow, orphan: false, krWordSplit: false, atomicSplits: [],
          fontSize: style.fontSize, boxWidth: rect.width,
        });
        if (overflow) {
          violations.push({ type: 'overflow', selector, message: '节点存在水平溢出',
            scrollWidth: el.scrollWidth, clientWidth: el.clientWidth });
        }
        continue;
      }
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
      const chars = [];
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node.nodeType === Node.ELEMENT_NODE) {
          if (node.tagName === 'BR' && !node.closest('[hidden],[inert]')) {
            chars.push({ ch: '\n', textNode: null, index: -1, top: -Infinity, left: 0, right: 0, width: 0, sentinel: true });
          }
          continue;
        }
        if (node.parentElement?.closest('[hidden],[inert]')) continue;
        const data = node.data;
        for (let i = 0; i < data.length; i += 1) {
          const ch = data[i];
          const range = document.createRange();
          range.setStart(node, i);
          range.setEnd(node, i + 1);
          const rects = range.getClientRects();
          const r = rects.length ? rects[0] : range.getBoundingClientRect();
          if (r.width === 0 && r.height === 0) continue;
          chars.push({ ch, textNode: node, index: i, top: r.top, left: r.left, right: r.right, width: r.width });
        }
      }
      const lines = [];
      for (const item of chars) {
        if (item.ch === '\n') {
          lines.push({ chars: [], top: item.top });
          continue;
        }
        const current = lines.at(-1);
        if (!current || Math.abs(item.top - current.top) > 2) {
          lines.push({ chars: [item], top: item.top });
        } else {
          current.chars.push(item);
        }
      }
      const filtered = lines.filter((line) => line.chars.length > 0);
      const lineFacts = filtered.map((line) => {
        const charsInLine = line.chars;
        const nonSpace = charsInLine.filter((item) => !/\s/.test(item.ch));
        const left = Math.min(...(nonSpace.length ? nonSpace : charsInLine).map((c) => c.left));
        const right = Math.max(...(nonSpace.length ? nonSpace : charsInLine).map((c) => c.right));
        return {
          text: charsInLine.map((c) => c.ch).join(''),
          width: Math.max(0, right - left),
          top: line.top,
          chars: charsInLine,
        };
      });
      const lineOf = new Map();
      for (let lineIndex = 0; lineIndex < filtered.length; lineIndex += 1) {
        for (const item of filtered[lineIndex].chars) lineOf.set(item, lineIndex);
      }
      const orphan = (() => {
        if (lineFacts.length < 2) return false;
        const last = lineFacts.at(-1).width;
        const prev = lineFacts.at(-2).width;
        return prev > 0 && last / prev < orphanRatioValue;
      })();
      if (orphan) {
        violations.push({ type: 'orphan', selector, message: '末行孤字：末行宽度/前行宽度 < ' + orphanRatioValue,
          lastWidth: lineFacts.at(-1).width, prevWidth: lineFacts.at(-2).width });
      }
      if (overflow) violations.push({ type: 'overflow', selector, message: '节点存在水平溢出',
        scrollWidth: el.scrollWidth, clientWidth: el.clientWidth });
      let krWordSplit = false;
      if (isKorean) {
        for (let i = 0; i + 1 < filtered.length; i += 1) {
          const a = filtered[i].chars;
          const b = filtered[i + 1].chars;
          const last = a.at(-1);
          const first = b[0];
          if (!last || !first) continue;
          if (!HANGUL(last.ch) || !HANGUL(first.ch)) continue;
          if (last.textNode === first.textNode && first.index === last.index + 1) {
            krWordSplit = true;
            violations.push({ type: 'kr-word-split', selector, line: i + 1,
              message: '韩语词内被拆行：' + last.ch + first.ch });
          }
        }
      }
      const fullText = chars.map((c) => c.ch).join('');
      const tokens = [];
      const seenTokens = new Set();
      const addToken = (token, startIndex) => {
        if (!token) return;
        const key = startIndex + ':' + token;
        if (seenTokens.has(key)) return;
        seenTokens.add(key);
        tokens.push({ token, startIndex });
      };
      for (const token of atomicTokens) {
        if (typeof token !== 'string' || !token) continue;
        let from = 0;
        for (;;) {
          const at = fullText.indexOf(token, from);
          if (at < 0) break;
          addToken(token, at);
          from = at + token.length;
        }
      }
      for (const def of tokenPatterns) {
        const pattern = def.pattern;
        pattern.lastIndex = 0;
        for (const match of fullText.matchAll(pattern)) {
          if (def.hyphen && !atomicHyphen(match[1], match[2])) continue;
          const raw = match[0];
          const leadingMatch = /^[^\p{L}\p{N}×xX]/u.exec(raw);
          const leading = leadingMatch ? leadingMatch[0].length : 0;
          const trimmed = raw.slice(leading).trimStart();
          const offset = leading + (raw.slice(leading).length - raw.slice(leading).trimStart().length);
          addToken(trimmed, match.index + offset);
        }
      }
      const atomicSplits = [];
      for (const { token, startIndex } of tokens) {
        const indices = new Set();
        for (let i = startIndex; i < startIndex + token.length; i += 1) {
          const lineIndex = lineOf.get(chars[i]);
          if (lineIndex != null) indices.add(lineIndex);
        }
        if (indices.size > 1) {
          atomicSplits.push({ token, startIndex, lines: [...indices] });
          violations.push({ type: 'atomic-token-split', selector, token,
            message: '不间断词元被拆行：' + token });
        }
      }
      results.push({
        selector,
        found: true,
        rotated: false,
        text: el.textContent,
        lineCount: lineFacts.length,
        lines: lineFacts.map(({ text, width, top }) => ({ text, width, top })),
        overflow,
        orphan,
        krWordSplit,
        atomicSplits,
        fontSize: style.fontSize,
        boxWidth: rect.width,
      });
    }
    return { results, violations };
  }, { selectors, orphanRatio, lang, atomicTokens, atomicHyphenSource: isAtomicHyphenPair.toString(), atomicUnitSource: ATOMIC_UNIT_PATTERN_SOURCE, atomicDateSource: ATOMIC_DATE_PATTERN_SOURCE });
  const violations = ignoreOverflow
    ? report.violations.filter((item) => item?.type !== 'overflow')
    : report.violations;
  return { ok: violations.length === 0, results: report.results, violations };
}

export function assertRenderedLineBreaksClean(reportOrPage, options) {
  if (typeof reportOrPage?.evaluate === 'function') {
    return auditRenderedLineBreaks(reportOrPage, options).then((report) => assertRenderedLineBreaksClean(report));
  }
  const report = reportOrPage;
  if (!report?.ok) {
    const detail = (report?.violations ?? []).map((item) => item.type + '@' + item.selector + ':' + item.message).join('；');
    throw new Error('多语渲染断行核验未通过：' + (detail || '未知违规'));
  }
  return report;
}
