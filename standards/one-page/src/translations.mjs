import { createHash } from 'node:crypto';
import { LANG_CODES, LANG_CODE_SET } from './validate-inputs.mjs';
import { canonicalJson, sha256Hex } from './canonical.mjs';

const HEADER_ALIASES = [
  { lang: 'cn', tests: [/^(简中|简体|中文|cn|zh-?cn|zh|simplified)/i] },
  { lang: 'tw', tests: [/^(繁中|繁體|繁体|台灣|台湾|tw|zh-?tw|traditional)/i] },
  { lang: 'en', tests: [/^(英语|英文|en|eng|english)/i] },
  { lang: 'jp', tests: [/^(日语|日文|日本語|jp|ja|japanese)/i] },
  { lang: 'kr', tests: [/^(韩语|韓語|韩文|韓文|한국어|kr|ko|korean)/i] },
];

const LEADING_MARKS = /^[\s"'“”‘’·•※＊*【】\[\]（）()「」『』—\-–~～]+/;

export // 全半角标点归一表（2026-12-14 任务3）：设计稿与翻译表常一边半角一边全角
// （mobile 稿「?」表里「？」）。比较时统一折成半角；写回永远用表格原文，不动译文。
const PUNCT_FOLD = new Map(Object.entries({
  '？': '?', '！': '!', '：': ':', '；': ';', '，': ',', '。': '.',
  '（': '(', '）': ')', '【': '[', '】': ']', '“': '"', '”': '"', '‘': "'", '’': "'",
  '、': ',', '…': '...', '—': '-', '－': '-', '～': '~', '·': '.',
  '＆': '&',
  '　': ' ',
}));
function foldPunctuation(text) {
  let out = '';
  for (const ch of String(text)) out += PUNCT_FOLD.get(ch) ?? ch;
  return out;
}

const OUTER_BRACKET_PAIRS = [['【', '】'], ['[', ']'], ['（', '）'], ['(', ')'], ['「', '」'], ['『', '』'], ['《', '》']];
export function unwrapOuterBrackets(text) {
  let value = String(text ?? '').trim();
  for (;;) {
    if (value.length < 3) break;
    const hit = OUTER_BRACKET_PAIRS.find(([open, close]) => value.startsWith(open) && value.endsWith(close));
    if (!hit) break;
    const inner = value.slice(1, -1);
    if (inner.includes(hit[1])) break;
    value = inner.trim();
  }
  return value;
}

function normalizeSentence(text) {
  // 顺序：先剥前导标记（含 ·），再折全半角标点——· 在折叠表里映射成 '.'，
  // 先折后剥会让前导 · 变成 '.' 而逃过剥离（测试实证）。
  const joined = String(text ?? '')
    .replace(/\r\n|\r|\u2028|\u2029/g, '\n')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .join('\n');
  return foldPunctuation(unwrapOuterBrackets(joined)
    .replace(LEADING_MARKS, ''))
    .replace(/\s+/g, ' ')
    .trim();
}

function flattenWhitespace(text) {
  return normalizeSentence(text).replace(/\s+/g, ' ').trim();
}

function stripAllWhitespace(text) {
  // 空白全剥 + 首尾孤立引号/引号残留剥离（2026-12-14 实证：表格导出单元格尾部
  // 常多一个无配对的直引号，是复制/导出口音不是文案内容）。只在比较层剥，写回永远原文。
  return normalizeSentence(text).replace(/\s+/g, '').replace(/^["'“”‘’]+|["'“”‘’]+$/g, '');
}

// 稿面错别字一次性容忍清单（2026-12-15 Lead 裁定，回 report so8mnvyu291og6dw7gp7clxu）：
// mobile 1944:12854 稿上一处同音错别字，与表格同行正确写法是同一句。只有登记的这一对
// 允许规范化后整句相差恰好一个字符；Lead 已记录并转告用户，简中页不改。
// 公开仓库清洁（c23d87a 清洁曾把登记对换成中性词导致真实句不再命中，2026-12-18 修复）：
// 真实文案不得入仓——登记改为整句 stripAllWhitespace 形态的 SHA-256 哈希对（无序比较），
// 哈希不可逆推出文案本身。新增条目必须有 Lead 裁定记录，按同一哈希流程登记，不得扩充。
const TYPO_TOLERANCE_HASHES = [
  ['f8cd736191b6bcf7b9c453b15d2188f711c91f2c89397ab4fa48bd9bedddab92',
   '323b399e9ee3a2757282cbb69ad5b4848a0adb787d9e15f358f267194a46b4ab'],
];
export const typoHashOf = (text) => createHash('sha256').update(stripAllWhitespace(text), 'utf8').digest('hex');
const typoToleranceHit = (a, b, registry = TYPO_TOLERANCE_HASHES) => {
  const pair = [createHash('sha256').update(a, 'utf8').digest('hex'), createHash('sha256').update(b, 'utf8').digest('hex')].sort();
  return registry.some(([x, y]) => [x, y].sort().every((hash, index) => hash === pair[index]));
};

function differByExactlyOneChar(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) diff++;
  return diff === 1;
}

export function sameSentence(a, b, options) {
  const na = normalizeSentence(a);
  if (!na) return false;
  if (na === normalizeSentence(b)) return true;
  // 换行差异归一（2026-12-14 回放实证）：设计稿手动换行、表格整句不换行是同一句文案。
  // 行结构归一仍不相等时，全扁平（所有空白含换行折成单空格）再比一次。
  if (flattenWhitespace(a) === flattenWhitespace(b) && flattenWhitespace(a) !== '') return true;
  // 再退一步：中文文案里的空白基本没有语义，稿上换行在表里可能连空格都不留
  // （适龄长文实证：稿上 "产品。\n2、" 表里 "产品。2、"）——空白全剥再比。
  if (stripAllWhitespace(a) === stripAllWhitespace(b) && stripAllWhitespace(a) !== '') return true;
  // 错别字一次性容忍：仅容忍清单内的字对，且整句必须恰好只差这一个字。
  const sa = stripAllWhitespace(a);
  const sb = stripAllWhitespace(b);
  if (sa && sb && differByExactlyOneChar(sa, sb) && typoToleranceHit(sa, sb, options?.typoHashes)) return true;
  return false;
}

export function sentenceMatchBasis(source, cell, options) {
  if (source === cell) return 'exact';
  if (sameSentence(source, cell, options)) return 'whitespace-or-leading-marks';
  // 子句包含匹配（2026-12-17 Lead 裁定，回 report uxurns2ufv2r840gck0wh7hn 驳回第 2 条）：
  // 表格 cn 格把「订阅弹窗引言 + 赛季开启日期」合并成一句（原表「直播、、赛季开启日期日期」
  // 双逗号正是拼接口音），稿面只保留引言部分。用户此前确认过 tw 译文照表原样用、
  // 保留「賽季開啟日期」——即表格整格译文就是该节点译文。稿面文字规范化后是表格格
  // 规范化文本的连续子串（且长度不低于半数，防止短句误吞长格），按整格命中取整格译文。
  // 写回永远用表格译文原文，不改译文。
  if (source && cell) {
    const ss = stripAllWhitespace(source);
    const cs = stripAllWhitespace(cell);
    // 弱匹配只服务单行格对单行源（2026-12-17 实证：多行格的拼接/整格扫描会把
    // 「节点=第2、3行」误判成整格子串，撞出三个不同译文的假 choice）。多行格
    // 的对应关系全由拆行/连行拼接的行序号机制负责，不走弱匹配。
    if (!String(cell).includes('\n')
      && ss.length >= 12 && cs.includes(ss) && ss.length * 2 >= cs.length) return 'substring-of-cell';
    // 单次插入片段扣除（同裁定）：表格 cn 格在稿面句子中段拼入了别处的碎片
    // （「直播、、赛季开启日期日期直接同步」= 稿面「直播」+「直接同步」中间插入
    // 「、、赛季开启日期」）。表格规范化文本去掉一段连续片段后与稿面规范化全等，
    // 且稿面长度不低于表格半数、稿面不少于 12 字，按整格命中。
    if (ss.length >= 12 && ss.length * 2 >= cs.length && cs.length > ss.length) {
      const diff = cs.length - ss.length;
      // 多行格不参与：拆行/连行拼接匹配有自己的行序号对应语义，
      // 整格吞掉会让节点拿到其它行的译文（translations-multiline 测试实证）。
      if (diff <= 24 && !String(cell).includes('\n')) {
        for (let i = 0; i + diff <= cs.length; i += 1) {
          if (cs.slice(0, i) + cs.slice(i + diff) === ss) return 'cell-insertion-removed';
        }
      }
    }
  }
  return null;
}

export function validateConfirmedColumns(header, confirmed) {
  if (!Array.isArray(confirmed) || !confirmed.length) {
    return { ok: false, reason: '译文列确认不能为空' };
  }
  const seen = new Set();
  const columns = [];
  for (const col of confirmed) {
    const index = col?.index;
    if (!Number.isInteger(index) || index < 0 || index >= header.length) {
      return { ok: false, reason: `列索引不存在：${index}` };
    }
    if (seen.has(index)) return { ok: false, reason: `列索引重复：${index}` };
    seen.add(index);
    if (!LANG_CODE_SET.has(col.lang)) {
      return { ok: false, reason: `语言码不合法：${col.lang}` };
    }
    // 槽位豁免（issue #270）：人在语言列确认里可显式声明该语言该列允许为空
    // （allowEmpty: true）——跨语言合法差异不算缺译。只允许外语列，cn 源列不得豁免。
    let allowEmpty = false;
    if (Object.hasOwn(col, 'allowEmpty')) {
      if (col.allowEmpty !== true) return { ok: false, reason: `allowEmpty 只能是 true（列 ${index}）` };
      if (col.lang === 'cn') return { ok: false, reason: 'cn 源列不得声明允许为空' };
      allowEmpty = true;
    }
    columns.push({
      index,
      lang: col.lang,
      header: header[index] != null ? String(header[index]) : col.header,
      ...(allowEmpty ? { allowEmpty: true } : {}),
    });
  }
  const cnCount = columns.filter((col) => col.lang === 'cn').length;
  if (cnCount !== 1) return { ok: false, reason: '必须有且只有一个 cn 源列' };
  return { ok: true, columns };
}

// 槽位豁免集合：columns 里所有声明 allowEmpty 的语言。豁免语言空槽不计缺译、
// 不出缺译待办；未豁免语言的空槽仍 fail-visible。
export function emptyAllowedLanguages(columns = [], segments = null) {
  const langs = new Set();
  if (Array.isArray(segments) && segments.length) {
    for (const seg of segments) {
      for (const col of seg.columns ?? []) {
        if (col.allowEmpty === true && col.lang !== 'cn') langs.add(col.lang);
      }
    }
    return langs;
  }
  for (const col of columns) {
    if (col?.allowEmpty === true && col.lang !== 'cn') langs.add(col.lang);
  }
  return langs;
}

// ---------- 按段表头（#249） ----------
// 表头行由模型/人确认，代码只做硬校验。自动发现只做非破坏性的初步提示：
// 一行里有 ≥2 个语言别名格即候选表头行；语言格右侧紧邻的空格算该语言的成对延续列
// （如阶段二导航行的「导航名 + 按钮文字」两列）。延续列与首列属于同一语言，
// 读取时按位置对齐（cn 取本组第 k 个非空格，其他语言也取本组第 k 个非空格）。

function headerRowScan(values, rowIndex) {
  const row = values?.[rowIndex] || [];
  const cols = [];
  const unknown = [];
  for (let i = 0; i < row.length; i += 1) {
    const cell = row[i];
    if (cell == null || String(cell).trim() === '') continue;
    const lang = headerLang(cell);
    if (!lang) unknown.push({ index: i, header: String(cell) });
    else cols.push({ index: i, lang, header: String(cell) });
  }
  return { cols, unknown, width: row.length };
}

function expandPairs(row, cols) {
  // 语言格右侧紧邻的空格（不是任何已知语言的表头格）归为该语言的延续列。
  const claimed = new Set(cols.map((col) => col.index));
  return cols.map((col) => {
    const indices = [col.index];
    // 成对延续列至多一个（如导航行的「导航名 + 按钮文字」），不吞噬表尾的空列区。
    const next = col.index + 1;
    if (!claimed.has(next) && next < row.length && (row[next] == null || String(row[next]).trim() === '')) {
      indices.push(next);
    }
    return { lang: col.lang, indices, header: col.header };
  });
}

export function detectHeaderRows(values, options = null) {
  // 返回候选表头行号（行内 ≥2 个不同语言别名格）。只读 values，不猜内容语义。
  // multiSheet / scanAll 模式全量扫描，避免合并后第二张表表头落在 400 行后漏检。
  const rows = [];
  const total = values?.length ?? 0;
  const scanLimit = options?.scanAll ? total : Math.min(total, 400);
  for (let r = 0; r < scanLimit; r += 1) {
    const { cols } = headerRowScan(values, r);
    if (new Set(cols.map((col) => col.lang)).size >= 2) rows.push(r);
  }
  return rows;
}

export function segmentsFromConfirmed(values, confirmedColumns) {
  // 人确认格式（扁平，向后兼容旧卡）：每行 {index, lang}，可选 row（表头行号，默认 0）、skip: true。
  // 输出段结构：[{ row, end, columns: [{lang, indices, header}] }]，end 为下一段表头行号（含）。
  const active = (confirmedColumns || []).filter((col) => !col.skip);
  const rows = [...new Set(active.map((col) => (Number.isInteger(col.row) ? col.row : 0)))].sort((a, b) => a - b);
  const segments = rows.map((row, i) => {
    const inRow = active.filter((col) => (Number.isInteger(col.row) ? col.row : 0) === row);
    const headerRow = values[row] || [];
    const byLang = new Map();
    for (const col of inRow) {
      if (!byLang.has(col.lang)) byLang.set(col.lang, []);
      byLang.get(col.lang).push(col.index);
    }
    const columns = [...byLang.entries()].map(([lang, idx]) => {
      const inLang = inRow.filter((col) => col.lang === lang);
      // 补充/回退列（2026-12-13 用户决定，通用机制，不绑定任何具体阶段）：人在卡片里
      // 显式指定 fallback 列号数组——该语言在 primary 列查不到文案时，再按位序查 fallback
      // 列。fallback 表头不要求是规范语言名（阶段专有列常用「1.5阶段」等命名），但必须
      // 由人明确指定，绝不自动猜。fallback 列不得与任何 primary/延续列重叠。
      const fallbacks = [...new Set(inLang.flatMap((col) => Array.isArray(col.fallback) ? col.fallback : []))];
      // 槽位豁免（issue #270）：人在语言列确认里显式声明该语言允许为空，随段结构流转。
      const allowEmpty = inLang.some((col) => col.allowEmpty === true);
      return {
        lang,
        // 保留确认顺序：第一列必须是表头语言格，其后是成对/附加列（表头格为空）。
        indices: [...idx],
        header: headerRow[idx[0]] != null ? String(headerRow[idx[0]]) : '',
        ...(fallbacks.length ? { fallback: fallbacks } : {}),
        ...(allowEmpty ? { allowEmpty: true } : {}),
      };
    });
    return { row, end: rows[i + 1] ?? values.length, columns };
  });
  return segments;
}

export function validateSegments(values, segments) {
  // 硬校验：表头格确实是对应语言名（延续列须为空格）、列号在表内、各段行区间不重叠、
  // 每段恰好一个 cn 语言组。
  for (let s = 0; s < segments.length; s += 1) {
    const seg = segments[s];
    if (!Number.isInteger(seg.row) || seg.row < 0 || seg.row >= values.length) {
      return { ok: false, reason: `段表头行不存在：${seg.row}` };
    }
    if (s && segments[s - 1].row >= seg.row) {
      return { ok: false, reason: '段表头行必须递增且不重叠' };
    }
    const headerRow = values[seg.row] || [];
    const seenCols = new Set();
    for (const col of seg.columns) {
      if (!LANG_CODE_SET.has(col.lang)) return { ok: false, reason: `语言码不合法：${col.lang}` };
      for (const index of col.indices) {
        if (!Number.isInteger(index) || index < 0 || index >= headerRow.length) {
          return { ok: false, reason: `列索引不存在：${seg.row} 行 ${index} 列` };
        }
        if (seenCols.has(index)) return { ok: false, reason: `列索引重复：${index}` };
        seenCols.add(index);
      }
      const first = headerRow[col.indices[0]];
      // 2026-12-14 Lead 决定（用户授权全权推进）：组首列表头格为空时放宽——segments 只可能
      // 来自人工确认（segmentsFromConfirmed 消费 l10n-columns 卡片/修订通道的答案），列号本身
      // 就是人明确指定的，空格不代表未指定。表头格写了别的语言名的照旧拒收；自动发现路径
      // （autoSegments）不经此函数，不受影响。
      const firstEmpty = first == null || String(first).trim() === '';
      if (!firstEmpty && headerLang(first) !== col.lang) {
        return { ok: false, reason: `表头格不是对应语言名：${seg.row} 行 ${col.indices[0]} 列（${JSON.stringify(first)}）` };
      }
      for (const extra of col.indices.slice(1)) {
        const cell = headerRow[extra];
        if (cell != null && String(cell).trim() !== '') {
          return { ok: false, reason: `延续列表头格必须为空：${seg.row} 行 ${extra} 列（${JSON.stringify(cell)}）` };
        }
      }
      if (Object.hasOwn(col, 'allowEmpty')) {
        if (col.allowEmpty !== true) return { ok: false, reason: `allowEmpty 只能是 true（${col.lang}）` };
        if (col.lang === 'cn') return { ok: false, reason: 'cn 源列不得声明允许为空' };
      }
      if (Array.isArray(col.fallback) && col.fallback.length) {
        // cn 与外语同一机制（2026-12-14 用户决办）：所有语言先看基准列、空时看人工指定的
        // 补充列（如 1.5 列）。fallback 永远只来自人工指定，系统不猜。
        for (const index of col.fallback) {
          if (!Number.isInteger(index) || index < 0 || index >= headerRow.length) {
            return { ok: false, reason: `fallback 列索引不存在：${seg.row} 行 ${index} 列` };
          }
          if (seenCols.has(index)) return { ok: false, reason: `fallback 列与 primary 列重叠：${index}` };
          seenCols.add(index);
        }
      }
    }
    const cnCount = seg.columns.filter((col) => col.lang === 'cn').length;
    if (cnCount !== 1) return { ok: false, reason: `第 ${s + 1} 段必须有且只有一个 cn 源列` };
  }
  return { ok: true };
}

function autoSegments(values, headerOptions = null) {
  // 自动发现段表头（初步提示，人未确认时只在无歧义时直接使用）。
  const rows = detectHeaderRows(values, headerOptions);
  if (!rows.length) {
    // 兼容：没有多语言表头行时按第一行单列识别（旧单语言别名小表）。
    const { cols, unknown } = headerRowScan(values, 0);
    return { rows: [0], segments: cols.length ? [{ row: 0, end: values.length, columns: expandPairs(values[0] || [], cols) }] : [], unknown, auto: true };
  }
  const unknown = [];
  const segments = rows.map((row, i) => {
    const { cols, unknown: rowUnknown } = headerRowScan(values, row);
    for (const u of rowUnknown) unknown.push({ ...u, row });
    return { row, end: rows[i + 1] ?? values.length, columns: expandPairs(values[row] || [], cols) };
  });
  return { rows, segments, unknown, auto: true };
}

export function segmentOfRow(segments, rowIndex) {
  for (const seg of segments) {
    if (rowIndex > seg.row && rowIndex < seg.end) return seg;
  }
  return null;
}

export function segmentColumnsForRow(segments, rowIndex) {
  return segmentOfRow(segments, rowIndex)?.columns ?? null;
}

function textsForLang(rowCells, column) {
  // 语言组按列位序的非空格列表（primary 列）。
  const texts = [];
  for (const index of column.indices) {
    const text = String(rowCells?.[index] ?? '');
    if (text.trim()) texts.push(text);
  }
  return texts;
}

function fallbackTextsForLang(rowCells, column) {
  // 补充/回退列的非空格列表（fallback，位序对齐 primary）。
  const texts = [];
  for (const index of column.fallback ?? []) {
    const text = String(rowCells?.[index] ?? '');
    if (text.trim()) texts.push(text);
  }
  return texts;
}

function rowTranslationHits(row, segments, cnColOf, targetLanguages) {
  // 行按所在段的列映射展开：cn 组里每个非空格各成一条候选（成对列场景）。
  // 其他语言按该 cn 格在本行非空 cn 格中的位序（按列号排序后的名次）取同位序译文列：
  // 如导航行 cn 第 1 格（导航名）对其他语言第 1 列、cn 第 2 格（按钮文字）对其他语言第 2 列。
  const seg = segmentOfRow(segments, row.row);
  if (!seg) return [];
  const cn = cnColOf(seg);
  if (!cn) return [];
  // cn 基准列优先：cn primary 有文案就用 primary；整行 primary 无文案时，
  // 回退到人工指定的 cn 补充列（如 1.5 列）——与外语同一机制（2026-12-14 用户决办）。
  // 没有 cn fallback 时行为与原来完全一致。
  const cnCells = [];
  const sortedCnSlots = [...(cn.indices || [])].sort((a, b) => a - b);
  for (const index of cn.indices || []) {
    const text = String(row.cells?.[index] ?? '');
    if (!text.trim()) continue;
    cnCells.push({ index, text, fromFallback: false, slot: sortedCnSlots.indexOf(index) });
  }
  const hasPrimaryCn = cnCells.some((cell) => !cell.fromFallback);
  if (Array.isArray(cn.fallback) && cn.fallback.length) {
    for (let fbSlot = 0; fbSlot < cn.fallback.length; fbSlot += 1) {
      const fbColIndex = cn.fallback[fbSlot];
      const fbText = String(row.cells?.[fbColIndex] ?? '');
      if (!fbText.trim()) continue;
      const primaryIdx = sortedCnSlots[fbSlot];
      const primaryText = primaryIdx != null ? String(row.cells?.[primaryIdx] ?? '') : '';
      if (primaryText.trim() && sameSentence(primaryText, fbText)) continue;
      cnCells.push({ index: fbColIndex, text: fbText, fromFallback: true, slot: fbSlot });
    }
  }
  if (!cnCells.length) return [];
  cnCells.sort((a, b) => a.index - b.index);
  const targets = new Set(targetLanguages || []);
  const hits = [];
  for (let rank = 0; rank < cnCells.length; rank += 1) {
    const cnCell = cnCells[rank];
    const sortedSlots = (indices) => [...(indices || [])].sort((a, b) => a - b);
    const slot = cnCell.slot;
    const byLang = {};
    for (const col of seg.columns) {
      if (col.lang === 'cn' || !targets.has(col.lang)) continue;
      const slotText = (indices) => {
        if (slot < 0) return '';
        const idx = sortedSlots(indices)[slot];
        if (idx == null) return '';
        return String(row.cells?.[idx] ?? '');
      };
      let picked = '';
      if (!cnCell.fromFallback) {
        // primary 槽位：cn primary 槽 k → 外语 primary 槽 k。
        // primary 整行无文案时才回退 fallback（2026-12-13 用户决定：补充列是该阶段专有文案）。
        picked = slotText(col.indices);
        const primaryRowEmpty = (col.indices || []).every((idx) => !String(row.cells?.[idx] ?? '').trim());
        if (!picked.trim() && primaryRowEmpty && Array.isArray(col.fallback) && col.fallback.length) {
          picked = slotText(col.fallback);
        }
      } else if (Array.isArray(col.fallback) && col.fallback.length && slotText(col.fallback).trim()) {
        // cn fallback 槽：对外语 fallback 同槽优先（如 row 8 的 1.5 阶段列）。
        picked = slotText(col.fallback);
      } else {
        // 无外语 fallback（或该槽为空）时回退外语 primary 同槽（如导航栏 C 列）。
        picked = slotText(col.indices);
      }
      if (picked.trim()) byLang[col.lang] = picked;
    }
    if (cnCell.fromFallback && hasPrimaryCn && Object.keys(byLang).length === 0) continue;
    hits.push({ cnText: cnCell.text, byLang, pickIndex: rank });
  }
  // cn 组多格文本相同（镜像列）时去重，避免同文同译变成“多种译法”。
  const seen = new Set();
  return hits.filter((hit) => {
    const key = hit.cnText + '\u0000' + canonicalJson(hit.byLang);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function headerLang(cell) {
  const text = String(cell ?? '').trim();
  if (!text) return null;
  for (const row of HEADER_ALIASES) {
    if (row.tests.some((re) => re.test(text))) return row.lang;
  }
  return null;
}

// ---------- 翻译表状态与行级元数据（issue #270 轨道 C，2026-12-18） ----------
// 四态唯一语义：formal（正式表，严格核验）/ provisional（临时表，每条带 confirmed 与
// 来源版本，未确认项显式标出）/ missing（无表，须经人显式确认为受控 not-claimed，
// 不得静默滑过文案门）/ empty（空表，显式报错，严禁放空文件静默跳过）。
// 翻译表四态 + 异常态全集。missing-unconfirmed 与 invalid 不进入交接包
//（B2 不 pass），但属于状态机的可区分取值，导出常量与状态机保持一致。
export const L10N_TABLE_STATES = Object.freeze(['formal', 'provisional', 'missing', 'missing-unconfirmed', 'empty', 'invalid']);

function isBlankText(value) {
  return value == null || String(value).trim() === '';
}

// 空表判定（explicit）：values 为空数组、没有任何一行、或除表头外全是空白/占位符行
// （占位符只认 /、-、—、N/A 一类记号）。空表必须显式报错，不得静默放行。
export function isEmptyTranslationTable(values) {
  if (!Array.isArray(values) || !values.length) return true;
  const headerRows = new Set(detectHeaderRows(values, { scanAll: true }));
  const dataRows = values.slice(1).filter((row, offset) => !headerRows.has(offset + 1) && Array.isArray(row)
    && row.some((cell) => !isBlankText(cell) && !/^\s*(\/|-|—|–|n\/a)\s*$/i.test(String(cell))));
  return dataRows.length === 0;
}

// 行级元数据来源：快照层 rowMeta（对象按 0-based values 行号登记）
// { "<row>": { confirmed: false, sourceVersion: "v3", allowEmpty: ["kr"] } }
// 校验规则：confirmed 必须布尔、sourceVersion 非空字符串（confirmed:false 时必填）、
// allowEmpty 数组只能含合法五码。行号必须落在数据区（>0 且 < values.length）。
export function validateRowMeta(rowMeta, values) {
  if (rowMeta == null) return { ok: true, meta: {}, unconfirmedRows: [] };
  if (typeof rowMeta !== 'object' || Array.isArray(rowMeta)) {
    return { ok: false, reason: 'rowMeta 必须是对象（按行号登记）' };
  }
  const meta = {};
  const unconfirmedRows = [];
  for (const [key, entry] of Object.entries(rowMeta)) {
    const row = Number(key);
    if (!Number.isInteger(row) || String(row) !== key || row < 1 || row >= (values?.length ?? 0)) {
      return { ok: false, reason: `rowMeta 行号非法或越界：${key}` };
    }
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return { ok: false, reason: `rowMeta 第 ${key} 行必须是对象` };
    }
    const normalized = {};
    if (Object.hasOwn(entry, 'confirmed')) {
      if (typeof entry.confirmed !== 'boolean') return { ok: false, reason: `rowMeta 第 ${key} 行 confirmed 必须是布尔` };
      normalized.confirmed = entry.confirmed;
      if (entry.confirmed === false) unconfirmedRows.push(row);
    }
    if (Object.hasOwn(entry, 'sourceVersion')) {
      if (typeof entry.sourceVersion !== 'string' || !entry.sourceVersion.trim() || entry.sourceVersion.length > 200) {
        return { ok: false, reason: `rowMeta 第 ${key} 行 sourceVersion 必须是非空字符串` };
      }
      normalized.sourceVersion = entry.sourceVersion;
    }
    if (normalized.confirmed === false && !normalized.sourceVersion) {
      return { ok: false, reason: `rowMeta 第 ${key} 行未确认译文必须带来源版本` };
    }
    if (Object.hasOwn(entry, 'allowEmpty')) {
      if (!Array.isArray(entry.allowEmpty) || entry.allowEmpty.some((lang) => !LANG_CODE_SET.has(lang))) {
        return { ok: false, reason: `rowMeta 第 ${key} 行 allowEmpty 只能含合法语言码` };
      }
      normalized.allowEmpty = [...new Set(entry.allowEmpty)].sort();
    }
    meta[row] = normalized;
  }
  return { ok: true, meta, unconfirmedRows: unconfirmedRows.sort((a, b) => a - b) };
}

// 表状态判定。入参为已解包的快照内容；仅作纯函数，不决定流程走向。
// meta 是项目配置 meta.l10n（人确认态）。
export function classifyTableState({ unwrapped, targetLanguages = [], meta = null }) {
  const targets = [...targetLanguages];
  if (unwrapped == null) {
    // 无表：没有人确认的受控声明时，流程必须出卡问人（missing-unconfirmed），
    // 人确认 not-claimed 后是受控无表（missing），两者都不是静默。
    // 无外语目标：单端单语言项目根本无需翻译表，标 formal（无表正当形态），
  // 不误标为受控无表 missing——missing 的语义是「人确认过本项目无翻译表」。
  if (!targets.length) return { state: 'formal', controlled: true, reason: 'no-target-languages' };
    const declared = meta?.noTable?.status === 'not-claimed';
    return declared
      ? { state: 'missing', controlled: true, confirmedAt: meta.noTable.at ?? null }
      : { state: 'missing-unconfirmed', controlled: false };
  }
  if (isEmptyTranslationTable(unwrapped.values)) return { state: 'empty', controlled: false };
  const checked = validateRowMeta(unwrapped.rowMeta, unwrapped.values);
  if (!checked.ok) return { state: 'invalid', controlled: false, reason: checked.reason };
  if (checked.unconfirmedRows.length) {
    return { state: 'provisional', controlled: true, unconfirmedRows: checked.unconfirmedRows };
  }
  return { state: 'formal', controlled: true, unconfirmedRows: [] };
}

export function digestTable(values) {
  return sha256Hex(values);
}

function unwrapMultiSheet(entries, topSource) {
  if (!Array.isArray(entries) || !entries.length) return null;
  const sheetEntries = [];
  for (const entry of entries) {
    // 任一工作表结构损坏（缺 values 数组）显式失败，不静默丢表。
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) || !Array.isArray(entry.values)) return null;
    sheetEntries.push(entry);
  }
  const mergedValues = [];
  const mergedRowMeta = {};
  const sheets = [];
  for (let index = 0; index < sheetEntries.length; index += 1) {
    const entry = sheetEntries[index];
    const rowOffset = mergedValues.length;
    const rowCount = entry.values.length;
    for (const row of entry.values) mergedValues.push(row);
    if (Object.hasOwn(entry, 'rowMeta') && entry.rowMeta != null) {
      if (typeof entry.rowMeta !== 'object' || Array.isArray(entry.rowMeta)) return null;
      for (const [key, value] of Object.entries(entry.rowMeta)) {
        const row = Number(key);
        if (!Number.isInteger(row) || String(row) !== key || row < 1 || row >= rowCount) return null;
        mergedRowMeta[String(rowOffset + row)] = value;
      }
    }
    sheets.push({
      index,
      name: entry.name ?? entry.title ?? null,
      sheetId: entry.sheetId ?? null,
      rowOffset,
      rowCount,
      source: entry.source ?? null,
    });
  }
  return {
    values: mergedValues,
    source: topSource ?? {},
    ...(Object.keys(mergedRowMeta).length ? { rowMeta: mergedRowMeta } : {}),
    sheets,
    multiSheet: sheetEntries.length > 1,
  };
}

export function unwrapSnapshot(raw) {
  if (Array.isArray(raw)) return unwrapMultiSheet(raw, null);
  if (!raw || typeof raw !== 'object') return null;
  if (Array.isArray(raw.sheets)) return unwrapMultiSheet(raw.sheets, raw.source ?? {});
  if (Array.isArray(raw.tables)) return unwrapMultiSheet(raw.tables, raw.source ?? {});
  if (Array.isArray(raw.values)) {
    return {
      values: raw.values,
      source: raw.source ?? {
        spreadsheetToken: raw.spreadsheet_token ?? null,
        range: raw.range ?? null,
        readAt: raw.readAt ?? null,
      },
      // 行级元数据（issue #270）：按行号登记 confirmed / sourceVersion / allowEmpty，
      // 不属于表格内容本身，不进 digest 比较语义的可以各自携带。
      ...(raw.rowMeta && typeof raw.rowMeta === 'object' && !Array.isArray(raw.rowMeta) ? { rowMeta: raw.rowMeta } : {}),
    };
  }
  if (raw.table && Array.isArray(raw.table.values)) {
    return {
      values: raw.table.values,
      source: raw.source ?? {},
      ...(raw.rowMeta && typeof raw.rowMeta === 'object' && !Array.isArray(raw.rowMeta) ? { rowMeta: raw.rowMeta }
        : raw.table.rowMeta && typeof raw.table.rowMeta === 'object' && !Array.isArray(raw.table.rowMeta) ? { rowMeta: raw.table.rowMeta } : {}),
    };
  }
  return null;
}

function flatDetected(header) {
  const detected = [];
  const unknown = [];
  for (let i = 0; i < header.length; i += 1) {
    const cell = header[i];
    if (cell == null || String(cell).trim() === '') continue;
    const lang = headerLang(cell);
    if (!lang) unknown.push({ index: i, header: String(cell) });
    else detected.push({ index: i, lang, header: String(cell) });
  }
  return { detected, unknown };
}

export function identifyLanguageColumns(values, confirmed = null, options = null) {
  const targetLanguages = [...new Set(
    (Array.isArray(options?.targetLanguages) ? options.targetLanguages : [])
      .filter((lang) => typeof lang === 'string' && lang && lang !== 'cn'),
  )];
  const header = values?.[0] || [];
  const { detected, unknown } = flatDetected(header);
  const byLang = new Map();
  for (const col of detected) {
    if (!byLang.has(col.lang)) byLang.set(col.lang, []);
    byLang.get(col.lang).push(col);
  }
  const duplicates = [...byLang.entries()]
    .filter(([, cols]) => cols.length > 1)
    .map(([lang, cols]) => ({ lang, columns: cols }));

  const headerOptions = options?.multiSheet === true ? { scanAll: true } : null;
  const headerRows = detectHeaderRows(values, headerOptions);
  const needsSegments = headerRows.length > 1
    || (headerRows.length === 1 && headerRows[0] !== 0);

  const buildAutoScan = () => {
    if (!needsSegments) {
      return {
        columns: detected,
        unknown,
        duplicates,
        segmented: false,
        scannedLangs: new Set(detected.map((col) => col.lang)),
      };
    }
    const auto = autoSegments(values, headerOptions);
    return {
      columns: detected,
      unknown: [...unknown, ...auto.unknown],
      duplicates,
      segmented: true,
      autoSegments: auto.segments.map((seg) => ({
        row: seg.row,
        end: seg.end,
        columns: seg.columns.map((col) => ({ lang: col.lang, indices: col.indices, header: col.header })),
      })),
      scannedLangs: new Set(auto.segments.flatMap((seg) => seg.columns.map((col) => col.lang))),
    };
  };

  if (confirmed?.columns) {
    const segments = segmentsFromConfirmed(values, confirmed.columns);
    const validated = validateSegments(values, segments);
    if (!validated.ok) {
      const scan = buildAutoScan();
      return {
        ok: false,
        need: 'l10n-columns',
        reason: validated.reason,
        columns: detected,
        unknown: scan.unknown,
        duplicates,
        segmented: needsSegments,
        ...(scan.autoSegments ? { autoSegments: scan.autoSegments } : {}),
      };
    }
    if (targetLanguages.length > 0) {
      const coveredLangs = new Set(segments.flatMap((seg) => seg.columns.map((col) => col.lang)));
      const missingTargetLanguages = targetLanguages.filter((lang) => !coveredLangs.has(lang));
      if (missingTargetLanguages.length > 0) {
        const scan = buildAutoScan();
        const absentInSnapshot = missingTargetLanguages.filter((lang) => !scan.scannedLangs.has(lang));
        return {
          ok: false,
          need: 'l10n-columns',
          ...(absentInSnapshot.length ? {
            reason: `已确认的翻译表列布局缺少目标语种（${missingTargetLanguages.join('、')}），且最新快照表头未识别到对应语言列（${absentInSnapshot.join('、')}），请更新含新语种列的翻译表快照或人工指定对应列`,
          } : {}),
          columns: scan.columns,
          unknown: scan.unknown,
          duplicates: scan.duplicates,
          segmented: scan.segmented,
          ...(scan.autoSegments ? { autoSegments: scan.autoSegments } : {}),
          missingTargetLanguages,
          absentInSnapshot,
        };
      }
    }
    const flat = [];
    for (const seg of segments) {
      for (const col of seg.columns) {
        for (const index of col.indices) {
          flat.push({
            index,
            lang: col.lang,
            header: (values[seg.row] || [])[index] != null ? String((values[seg.row] || [])[index]) : col.header,
            row: seg.row,
            ...(Array.isArray(col.fallback) && col.fallback.length ? { fallbackIndex: col.fallback[0] } : {}),
            ...(col.allowEmpty === true ? { allowEmpty: true } : {}),
          });
        }
      }
    }
    return { ok: true, columns: flat, segments, unknown: [], duplicates: [], segmented: segments.length > 1 || segments[0]?.row !== 0 };
  }

  if (needsSegments) {
    const scan = buildAutoScan();
    // 多工作表（SC-A3）：仅当显式声明 multiSheet 且自动分段无任何歧义时直通；
    // 单表行为 100% 保持不变，任何 unknown/duplicates/缺 cn/缺目标语种照旧出卡。
    if (options?.multiSheet === true && scan.autoSegments?.length) {
      const autoSegs = segmentsFromAutoSegments(values, scan.autoSegments);
      const segValid = validateSegments(values, autoSegs);
      const segmentDupes = autoSegs.some((seg) => {
        const counts = new Map();
        for (const col of seg.columns) counts.set(col.lang, (counts.get(col.lang) ?? 0) + 1);
        return [...counts.values()].some((count) => count > 1);
      });
      const covered = new Set(autoSegs.flatMap((seg) => seg.columns.map((col) => col.lang)));
      const coversTargets = targetLanguages.every((lang) => covered.has(lang));
      if (segValid.ok && !segmentDupes && !scan.unknown.length && !duplicates.length
        && autoSegs.every((seg) => seg.columns.filter((col) => col.lang === 'cn').length === 1)
        && coversTargets) {
        const flat = [];
        for (const seg of autoSegs) {
          for (const col of seg.columns) {
            for (const index of col.indices) {
              flat.push({
                index,
                lang: col.lang,
                header: (values[seg.row] || [])[index] != null ? String((values[seg.row] || [])[index]) : col.header,
                row: seg.row,
              });
            }
          }
        }
        return { ok: true, columns: flat, segments: autoSegs, unknown: [], duplicates: [], segmented: true };
      }
    }
    // 多段/首行非表头：自动发现只做提示，必须出卡由人确认，不静默猜。
    const absentInSnapshot = targetLanguages.filter((lang) => !scan.scannedLangs.has(lang));
    return {
      ok: false,
      need: 'l10n-columns',
      ...(absentInSnapshot.length ? {
        reason: `最新快照表头未识别到目标语种列（${absentInSnapshot.join('、')}），请更新含对应语言列的翻译表快照或人工指定对应列`,
      } : {}),
      columns: scan.columns,
      unknown: scan.unknown,
      duplicates: scan.duplicates,
      segmented: scan.segmented,
      ...(scan.autoSegments ? { autoSegments: scan.autoSegments } : {}),
      ...(absentInSnapshot.length ? { missingTargetLanguages: absentInSnapshot, absentInSnapshot } : {}),
    };
  }

  if (unknown.length || duplicates.length) {
    const detectedLangs = new Set(detected.map((col) => col.lang));
    const absentInSnapshot = targetLanguages.filter((lang) => !detectedLangs.has(lang));
    return {
      ok: false,
      need: 'l10n-columns',
      ...(absentInSnapshot.length ? {
        reason: `最新快照表头未识别到目标语种列（${absentInSnapshot.join('、')}），请更新含对应语言列的翻译表快照或人工指定对应列`,
      } : {}),
      columns: detected,
      unknown,
      duplicates,
      ...(absentInSnapshot.length ? { missingTargetLanguages: absentInSnapshot, absentInSnapshot } : {}),
    };
  }
  const detectedLangs = new Set(detected.map((col) => col.lang));
  const missingTargetLanguages = targetLanguages.filter((lang) => !detectedLangs.has(lang));
  if (missingTargetLanguages.length > 0) {
    return {
      ok: false,
      need: 'l10n-columns',
      reason: `翻译表表头未识别到目标语种列（${missingTargetLanguages.join('、')}），请更新含对应语言列的翻译表快照或人工指定对应列`,
      columns: detected,
      unknown,
      duplicates,
      missingTargetLanguages,
      absentInSnapshot: missingTargetLanguages,
    };
  }
  return { ok: true, columns: detected, unknown: [], duplicates: [] };
}

export function cellText(cell) {
  // 飞书富文本单元格会导出成段数组（[{id,type:"embed-image"}]、[{type:"text",text:"..."}] 等）。
  // String() 直接给 "[object Object]"（2026-12-14 D 任务事故：batch-4 标题格是图片段）。
  // 规则：文本段拼接，非文本段（图片/链接等）按占位符 [图片] 记，保证标签可读不撞对象字面量。
  if (cell == null) return '';
  if (Array.isArray(cell)) {
    const parts = [];
    for (const seg of cell) {
      if (seg == null) continue;
      if (typeof seg === 'string') { parts.push(seg); continue; }
      if (typeof seg === 'object') {
        if (typeof seg.text === 'string' && seg.text) parts.push(seg.text);
        else if (seg.type && seg.type !== 'text') parts.push(`[${seg.type === 'embed-image' ? '图片' : seg.type}]`);
        continue;
      }
      parts.push(String(seg));
    }
    return parts.join('');
  }
  if (typeof cell === 'object') {
    if (typeof cell.text === 'string') return cell.text;
    return '';
  }
  return String(cell);
}

function rowText(row, index) {
  return cellText(row?.[index]);
}

export function findBatchCandidates(values, languageColumns = []) {
  const langCols = languageColumns || [];
  const langIndexes = langCols.map((col) => col.index).filter((index) => Number.isInteger(index));
  const cnIndexes = new Set(langCols.filter((col) => col.lang === 'cn').map((col) => col.index));
  const langSet = new Set(langIndexes);
  if (!langIndexes.length) return [];
  const titles = [];
  for (let i = 1; i < values.length; i += 1) {
    const nonempty = [];
    const row = values[i] || [];
    for (let j = 0; j < row.length; j += 1) {
      const text = rowText(row, j).trim();
      if (text) nonempty.push({ index: j, text });
    }
    if (nonempty.length !== 1) continue;
    const cell = nonempty[0];
    if (!langSet.has(cell.index)) {
      titles.push({ row: i, title: cell.text, maybeBody: false });
    } else if (cnIndexes.has(cell.index)) {
      titles.push({ row: i, title: cell.text, maybeBody: true });
    }
  }
  return titles;
}

export function detectBatches(values, languageColumns = []) {
  const titles = findBatchCandidates(values, languageColumns);
  if (!titles.length) {
    return [{ id: 'batch-1', title: '全文', start: 1, end: values.length - 1, row: null, maybeBody: false }];
  }
  return titles.map((item, index) => ({
    id: `batch-${index + 1}`,
    title: item.title,
    row: item.row,
    maybeBody: item.maybeBody,
    start: item.row,
    end: (titles[index + 1]?.row ?? values.length) - 1,
  }));
}

function segmentsFromAutoSegments(values, autoSegments) {
  return autoSegments.map((seg, index) => ({
    row: seg.row,
    end: seg.end ?? autoSegments[index + 1]?.row ?? values.length,
    columns: seg.columns.map((col) => ({ lang: col.lang, indices: [...col.indices], header: col.header })),
  }));
}

export function rowsForSelectedBatches(values, batches, selectedIds) {
  const wanted = new Set(selectedIds || []);
  const titleBatches = (batches || [])
    .filter((batch) => Number.isInteger(batch.row))
    .sort((a, b) => a.row - b.row);
  const selected = titleBatches.filter((batch) => wanted.has(batch.id));
  const skip = new Set(selected.map((batch) => batch.row));
  const headerRows = new Set(detectHeaderRows(values, { scanAll: true }));
  // 真实段落边界行：被勾选的标题行，以及未勾选但非语言列（maybeBody === false）的标题行。
  // 未勾选的 maybeBody === true 行（源列单格行）不是段落边界，不得截断正文。
  const boundaryRows = titleBatches
    .filter((batch) => wanted.has(batch.id) || !batch.maybeBody)
    .map((batch) => batch.row)
    .sort((a, b) => a - b);
  const nextBoundaryAfter = (row) => {
    for (const boundary of boundaryRows) if (boundary > row) return boundary;
    return values.length;
  };
  const rows = [];
  const seen = new Set();
  const pushRow = (row, batchId) => {
    if (seen.has(row) || skip.has(row) || row < 1 || row >= values.length) return;
    seen.add(row);
    rows.push({ row, batchId, cells: values[row] || [] });
  };
  const pushMaybeBodyRows = () => {
    for (const batch of titleBatches) {
      if (wanted.has(batch.id) || !batch.maybeBody) continue;
      pushRow(batch.row, batch.id);
    }
  };
  const explicitEmpty = Array.isArray(selectedIds) && selectedIds.length === 0 && titleBatches.length > 0;
  if (explicitEmpty) {
    pushMaybeBodyRows();
    return rows.sort((a, b) => a.row - b.row);
  }
  if (!selected.length) {
    for (let i = 1; i < values.length; i += 1) {
      if (headerRows.has(i)) continue;
      pushRow(i, 'batch-1');
    }
    return rows;
  }
  // 隐式首段：第一个候选标题行之前的数据行参与匹配，避免未选前序批次正文串入造成多译。
  const firstTitleRow = titleBatches.length ? titleBatches[0].row : null;
  if (Number.isInteger(firstTitleRow)) {
    for (let row = 1; row < firstTitleRow; row += 1) {
      if (headerRows.has(row)) continue;
      pushRow(row, 'batch-head-implicit');
    }
  }
  for (const batch of selected) {
    const from = batch.row + 1;
    const to = Math.min(nextBoundaryAfter(batch.row) - 1, values.length - 1);
    for (let row = from; row <= to; row += 1) {
      if (headerRows.has(row)) continue;
      pushRow(row, batch.id);
    }
  }
  pushMaybeBodyRows();
  return rows.sort((a, b) => a.row - b.row);
}

export function targetLanguagesOf(languages = [], baseLanguage = 'cn') {
  const base = baseLanguage || 'cn';
  return [...languages].filter((lang) => lang && lang !== base);
}

export function classifyCompleteness(byLang, targetLanguages = []) {
  const targets = [...targetLanguages];
  const filtered = {};
  for (const lang of targets) {
    const text = byLang?.[lang];
    if (typeof text === 'string' && text.trim()) filtered[lang] = text;
  }
  const missingLanguages = targets.filter((lang) => !Object.hasOwn(filtered, lang));
  if (!targets.length) return { kind: 'complete', byLang: {}, missingLanguages: [] };
  if (!missingLanguages.length) return { kind: 'complete', byLang: filtered, missingLanguages: [] };
  if (Object.keys(filtered).length) return { kind: 'partial', byLang: filtered, missingLanguages };
  return { kind: 'empty', byLang: {}, missingLanguages: targets };
}

function normalizeSegmentsForLookup(values, columns, segments) {
  // 统一为段结构。segments 缺省时把扁平 columns 合成单段（row 0 或列上的 row 字段），向后兼容。
  if (Array.isArray(segments) && segments.length) return segments;
  const cols = Array.isArray(columns) ? columns : [];
  const grouped = new Map();
  for (const col of cols) {
    const row = Number.isInteger(col.row) ? col.row : 0;
    const key = row + ':' + col.lang;
    if (!grouped.has(key)) grouped.set(key, { row, lang: col.lang, indices: [], header: col.header });
    const indices = Number.isInteger(col.indices?.[0]) ? col.indices : [col.index];
    for (const index of indices) if (!grouped.get(key).indices.includes(index)) grouped.get(key).indices.push(index);
  }
  const rows = [...new Set([...grouped.values()].map((col) => col.row))].sort((a, b) => a - b);
  return rows.map((row, i) => ({
    row,
    end: rows[i + 1] ?? values.length,
    columns: [...grouped.values()].filter((col) => col.row === row)
      .map((col) => ({ lang: col.lang, indices: col.indices, header: col.header ?? '' })),
  }));
}

// 行级命中压过整格弱匹配（2026-12-17 实证，translations-multiline 测试）：节点命中多行格
// 某一行时，同格的整格弱匹配（substring-of-cell / cell-insertion-removed）译文会带进
// 其它行内容，是错误译文。有任一行级命中时，丢弃非 exact 的整格命中（exact 整格=节点即整句，
// 行为不变优先）。
function suppressWeakCellHits(exact, normalized) {
  const hasLine = exact.some((hit) => hit.level === 'line') || normalized.some((hit) => hit.level === 'line');
  if (hasLine) {
    for (let i = exact.length - 1; i >= 0; i -= 1) {
      if (exact[i].level === 'cell' && exact[i].basis !== 'exact') exact.splice(i, 1);
    }
    for (let i = normalized.length - 1; i >= 0; i -= 1) {
      if (normalized[i].level === 'cell') normalized.splice(i, 1);
    }
  }
  // 单行命中压过连行拼接弱命中（2026-12-17 实证）：节点精确/规范化命中某一行时，
  // 拼接匹配的弱命中（substring/插入扣除）只是巧合包含进整格其余行，必须丢弃——
  // 否则「节点=第一行」会拿到两行整格译文。拼接的强命中（exact/whitespace）说明
  // 节点确实跨行，保留。
  const hasSingle = exact.some((hit) => hit.level === 'line' && hit.span === 1)
    || normalized.some((hit) => hit.level === 'line' && hit.span === 1
      && hit.basis === 'whitespace-or-leading-marks');
  if (hasSingle) {
    const weakConcat = (hit) => hit.level === 'line' && hit.span >= 2
      && hit.basis !== 'exact' && hit.basis !== 'whitespace-or-leading-marks';
    for (let i = exact.length - 1; i >= 0; i -= 1) if (weakConcat(exact[i])) exact.splice(i, 1);
    for (let i = normalized.length - 1; i >= 0; i -= 1) if (weakConcat(normalized[i])) normalized.splice(i, 1);
  }
}

function translationsForSource(source, rows, columns, cnIndex, targetLanguages, segments = null, values = null, matchOptions = null) {
  const exact = [];
  const normalized = [];
  const targets = new Set(targetLanguages || []);
  // 多行格拆行匹配（2026-12-14 Lead 裁定）：表格一格内多行文案（\n 分隔），稿上拆成
  // 多个节点时，节点文字等于某格某一行（按规范化比较：空白、标点、大小写不计）即命中，
  // 取外语格同序号那一行。行数不一致是数据损坏，显式拦下报错，不静默退回整格。
  const recordHits = (candidate, rowNumber, batchId) => {
    const whole = sentenceMatchBasis(source, candidate.cnText, matchOptions);
    if (whole) {
      const hit = { row: rowNumber, batchId, basis: whole, byLang: candidate.byLang, source: candidate.cnText, level: 'cell' };
      (whole === 'exact' ? exact : normalized).push(hit);
      // 强匹配（exact / whitespace）整格即定稿，不再拆行（行为不变）；
      // 弱匹配（substring / 插入扣除）不能拦截拆行——整格弱命中可能只是巧合包含，
      // 行级命中才是节点真正的对应译文（translations-multiline 三处实证）。
      if (whole === 'exact' || whole === 'whitespace-or-leading-marks') return;
    }
    if (!candidate.cnText.includes('\n')) return;
    const cnLines = candidate.cnText.split('\n').map((line) => line.trim()).filter(Boolean);
    if (cnLines.length < 2) return;
    cnLines.forEach((line, lineIndex) => {
      const basis = sentenceMatchBasis(source, line, matchOptions);
      if (!basis) return;
      const byLang = {};
      for (const [lang, cell] of Object.entries(candidate.byLang)) {
        const langLines = String(cell).split('\n').map((item) => item.trim()).filter(Boolean);
        if (langLines.length !== cnLines.length) {
          throw new Error('多行格译文行数与简中不一致，无法按行对应（' + lang + ' ' + langLines.length + ' 行 vs 简中 ' + cnLines.length + ' 行，源：' + line.slice(0, 20) + '）');
        }
        if (langLines[lineIndex]) byLang[lang] = langLines[lineIndex];
      }
      const hit = { row: rowNumber, batchId, basis, byLang, source: line, level: 'line', span: 1 };
      (basis === 'exact' ? exact : normalized).push(hit);
    });
    // 连续行拼接匹配（2026-12-15 Lead 裁定，回 report so8mnvyu291og6dw7gp7clxu）：
    // 稿面把同一多行格里连续几行并成一个节点（pc 1944:12358 实证：第 2、3 行合一，
    // 节点文字带 \r\n 换行）。节点文字规范化后等于连续若干行的拼接时，外语取
    // 同序号同范围的几行、用换行拼接写回。行数对不上仍是数据损坏，拦下不猜。
    for (let span = 2; span <= cnLines.length; span++) {
      for (let start = 0; start + span <= cnLines.length; start++) {
        const concat = cnLines.slice(start, start + span).join('\n');
        const basis = sentenceMatchBasis(source, concat, matchOptions);
        if (!basis) continue;
        const byLang = {};
        for (const [lang, cell] of Object.entries(candidate.byLang)) {
          const langLines = String(cell).split('\n').map((item) => item.trim()).filter(Boolean);
          if (langLines.length !== cnLines.length) {
            throw new Error('多行格译文行数与简中不一致，无法按行对应（' + lang + ' ' + langLines.length + ' 行 vs 简中 ' + cnLines.length + ' 行，源：' + concat.slice(0, 20) + '）');
          }
          const picked = langLines.slice(start, start + span).filter(Boolean);
          if (picked.length === span) byLang[lang] = picked.join('\n');
        }
        const hit = { row: rowNumber, batchId, basis, byLang, source: concat, level: 'line', span };
        (basis === 'exact' ? exact : normalized).push(hit);
      }
    }
  };
  if (!segments) {
    for (const row of rows) {
      const cn = rowText(row.cells, cnIndex);
      const byLangPre = {};
      for (const col of columns) {
        if (col.lang === 'cn' || !targets.has(col.lang)) continue;
        let text = rowText(row.cells, col.index);
        if (!text.trim() && Number.isInteger(col.fallbackIndex)) text = rowText(row.cells, col.fallbackIndex);
        if (text.trim()) byLangPre[col.lang] = text;
      }
      recordHits({ cnText: cn, byLang: byLangPre }, row.row, row.batchId);
    }
    suppressWeakCellHits(exact, normalized);
    return { exact, normalized };
  }
  const cnColOf = (seg) => seg.columns.find((col) => col.lang === 'cn');
  for (const row of rows) {
    const candidates = rowTranslationHits(row, segments, cnColOf, targets);
    for (const candidate of candidates) {
      recordHits(candidate, row.row, row.batchId);
    }
  }
  suppressWeakCellHits(exact, normalized);
  return { exact, normalized };
}

function uniqueByLangMaps(hits) {
  const seen = new Map();
  for (const hit of hits) {
    // 换行口音归一并组（2026-12-17 实证：表格同一文案两行（弹窗三/弹窗四）kr 译文
    // 仅差一个换行，规范化后是同一句——拆成两个 choice 会出卡问人，而用户早已确认
    // 「照翻译表原样用」。换行归一相等即视为同一译法；写回仍用各自行原文）。
    const normalized = {};
    for (const [lang, text] of Object.entries(hit.byLang ?? {})) {
      // 全剥空白：换行/空格在译文里不承载分组语义（sheet 同行不同行仅差换行或空格
      // 是导出/录入口音），写回不受影响——并组只是避免同一译法出卡问人。
      normalized[lang] = String(text).replace(/\s+/g, '');
    }
    const key = canonicalJson(normalized);
    if (!seen.has(key)) seen.set(key, []);
    seen.get(key).push(hit);
  }
  return [...seen.values()];
}

// 豁免语言过滤（issue #270）：显式声明 allowEmpty 的语言，空槽不计缺译、不产生
// 跨语言质疑——有效目标集 = 目标语言减去「既豁免又确实无译文」的语言。豁免但有
// 译文的语言照常核验。豁免只作用于缺译判定，绝不复用他语译文填充。
function exemptedMissing(byLang, targetLanguages, emptyAllowed) {
  if (!emptyAllowed?.size) return [];
  return (targetLanguages || []).filter((lang) => emptyAllowed.has(lang)
    && !(typeof byLang?.[lang] === 'string' && byLang[lang].trim()));
}

// 行级豁免（issue #270）：rowMeta 行级 allowEmpty 只作用于该行匹配的译文条目。
// 命中行的豁免语言与列级豁免取并集——两处口径同源（都是显式声明），行级豁免
// 意味着「这句在这个语言本来就不翻译」（如单语独有的品牌词）。
function rowLevelExempted(rows, rowMeta) {
  if (!rowMeta || !Array.isArray(rows) || !rows.length) return [];
  const out = new Set();
  for (const row of rows) {
    const entry = rowMeta[row];
    if (!Array.isArray(entry?.allowEmpty)) continue;
    for (const lang of entry.allowEmpty) out.add(lang);
  }
  return [...out];
}

// 临时表行级确认状态（issue #270）：命中的所有源行都被登记为 confirmed:false 时，
// 该译文条目携带未确认标记与来源版本，交接记录里显式标出。多行混合按已确认处理（不放大）。
// choice 落定路径与自动匹配路径必须使用同一口径。
export function unconfirmedMarkFor(rows, rowMeta) {
  if (!rowMeta || !Array.isArray(rows) || !rows.length) return null;
  const entries = rows.map((row) => rowMeta[row]).filter(Boolean);
  if (!entries.length || !entries.every((entry) => entry.confirmed === false)) return null;
  const versions = [...new Set(entries.map((entry) => entry.sourceVersion).filter(Boolean))];
  return { confirmed: false, sourceVersion: versions.join(' / ') || null };
}

function applyClassified(item, hit, targetLanguages, matched, pending, options = null) {
  const emptyAllowed = options?.emptyAllowed ?? null;
  const rowMeta = options?.rowMeta ?? null;
  // 列级豁免与行级豁免并集（同一显式声明语义），合成该条目的有效豁免集合。
  const mergedEmptyAllowed = (() => {
    const rowLevel = rowLevelExempted(hit?.rows, rowMeta);
    if (!rowLevel.length) return emptyAllowed;
    const merged = new Set(emptyAllowed ? [...emptyAllowed] : []);
    for (const lang of rowLevel) merged.add(lang);
    return merged;
  })();
  const exempted = exemptedMissing(hit?.byLang, targetLanguages, mergedEmptyAllowed);
  const effectiveTargets = exempted.length
    ? targetLanguages.filter((lang) => !exempted.includes(lang))
    : targetLanguages;
  const unconfirmed = unconfirmedMarkFor(hit?.rows, rowMeta);
  const extras = {
    ...(exempted.length ? { allowEmpty: [...exempted].sort() } : {}),
    ...(unconfirmed ? { confirmed: false, sourceVersion: unconfirmed.sourceVersion ?? null } : {}),
  };
  const classified = classifyCompleteness(hit?.byLang || {}, effectiveTargets);
  if (classified.kind === 'complete') {
    matched.push({
      ...item,
      status: 'matched',
      byLang: classified.byLang,
      missingLanguages: [],
      basis: hit?.basis,
      rows: hit?.rows,
      ...extras,
    });
    return classified;
  }
  if (classified.kind === 'partial') {
    matched.push({
      ...item,
      status: 'matched',
      byLang: classified.byLang,
      missingLanguages: classified.missingLanguages,
      basis: hit?.basis,
      rows: hit?.rows,
      ...extras,
    });
  }
  pending.push({
    ...item,
    status: 'pending',
    byLang: classified.byLang,
    missingLanguages: classified.missingLanguages,
    basis: hit?.basis,
    rows: hit?.rows,
    ...extras,
  });
  return classified;
}

// 标题+日期成对拆分（2026-12-14 Lead 裁定，回 report pcd9f0cj8o4f49d8eoqmpqg8）：
// 稿面把多行格的行拆成「标题」「日期」两个相邻节点（pc 1944:12236~40 / mobile
// 1944:13331~35 实证），行级匹配永远命不中。确定性规则：
// 简中行按连续空白切成正好两段、且两段分别等于稿上相邻两个节点文字（规范化比较，
// 忽略空白）时，外语同序号行按第一个冒号（: 或 ：）切成正好两段、去首尾空白，
// 前段给标题节点、后段给日期节点。外语日期写法（时区/日期语序因语言而异）照抄原文，
// 不要求与简中节点同形态。有一处对不上就拦下报错，不猜：外语行没有冒号、或有多个
// 冒号切法不唯一、或简中侧不是两段、或对不上相邻节点。

function splitCnPairLine(line) {
  // 简中行按 2+ 连续空白切；必须正好两段
  const parts = String(line).split(/\s{2,}/).map((p) => p.trim()).filter(Boolean);
  return parts.length === 2 ? parts : null;
}

function splitForeignPairLine(line) {
  // 外语行标题/日期分隔冒号的唯一性判定（2026-12-14 Lead 裁定细化）：
  // 时间本身含冒号（如 "8:00" 一类时间写法）， digit 前后的冒号是时间不是分隔。
  // 分隔候选 = 前一个字符不是数字的半/全角冒号。必须正好一个候选，否则拦（不猜）。
  const s = String(line);
  const candidates = [];
  for (let i = 0; i < s.length; i += 1) {
    if (s[i] !== ':' && s[i] !== '：') continue;
    if (i > 0 && /\d/.test(s[i - 1])) continue;
    candidates.push(i);
  }
  if (candidates.length !== 1) return null;
  const idx = candidates[0];
  const head = s.slice(0, idx).trim();
  const tail = s.slice(idx + 1).trim();
  if (!head || !tail) return null;
  // 尾部必须含数字（日期/时间）；标题段不含时间形态
  if (!/\d/.test(tail)) return null;
  if (/\d\s*[:：]\s*\d/.test(head)) return null;
  return [head, tail];
}

/**
 * 在多行格行集合里为「标题+日期」相邻节点对找译文碎片。
 * @returns {null|{byLangPair:Map<string,{title:string,date:string}>,rows:number[],basis:string}}
 *   唯一命中返回映射；无命中 null；数据不自洽抛错（外语行冒号缺失/不唯一、行数不符）。
 */
function findPairFragments(titleText, dateText, rows, cnIndex, columns, targets, segments, matchOptions = null) {
  const cnCol = segments ? null : columns.find((col) => col.lang === 'cn');
  const useIndex = segments ? null : cnIndex;
  const matches = [];
  for (const row of rows) {
    const candidates = segments
      ? rowTranslationHits(row, segments, (seg) => seg.columns.find((col) => col.lang === 'cn'), targets)
      : [{
          cnText: rowText(row.cells, useIndex),
          byLang: Object.fromEntries(columns
            .filter((col) => col.lang !== 'cn' && targets.has(col.lang))
            .map((col) => {
              let text = rowText(row.cells, col.index);
              if (!text.trim() && Number.isInteger(col.fallbackIndex)) text = rowText(row.cells, col.fallbackIndex);
              return [col.lang, text];
            }).filter(([, text]) => String(text).trim())),
        }];
    for (const candidate of candidates) {
      const cnText = candidate.cnText;
      if (!cnText.includes('\n')) continue;
      const cnLines = cnText.split('\n').map((l) => l.trim()).filter(Boolean);
      if (cnLines.length < 2) continue;
      cnLines.forEach((line, lineIndex) => {
        const cnPair = splitCnPairLine(line);
        if (!cnPair) return;
        if (!sentenceMatchBasis(titleText, cnPair[0], matchOptions) || !sentenceMatchBasis(dateText, cnPair[1], matchOptions)) return;
        const byLangPair = {};
        for (const [lang, cell] of Object.entries(candidate.byLang)) {
          const langLines = String(cell).split('\n').map((l) => l.trim()).filter(Boolean);
          if (langLines.length !== cnLines.length) {
            throw new Error('多行格译文行数与简中不一致，无法按行对应（' + lang + ' ' + langLines.length + ' 行 vs 简中 ' + cnLines.length + ' 行）');
          }
          const foreign = splitForeignPairLine(langLines[lineIndex]);
          if (!foreign) {
            throw new Error('成对拆分外行分隔冒号缺失或不唯一，无法拆出标题/日期（' + lang + ' 行：' + String(langLines[lineIndex]).slice(0, 40) + '）');
          }
          byLangPair[lang] = { title: foreign[0], date: foreign[1] };
        }
        matches.push({ row: row.row, lineIndex, byLangPair, basis: 'pair-split' });
      });
    }
  }
  if (!matches.length) return null;
  // 多行命中同一句：译文碎片必须完全一致，否则是表内歧义，拦下报错不猜
  const first = canonicalJson(matches[0].byLangPair);
  if (!matches.every((m) => canonicalJson(m.byLangPair) === first)) {
    throw new Error('成对拆分多行命中但译文不一致（rows ' + matches.map((m) => m.row).join('/') + '），请人工核对翻译表');
  }
  return { byLangPair: matches[0].byLangPair, rows: matches.map((m) => m.row), basis: 'pair-split' };
}

export function matchTranslations({
  values,
  columns,
  batches,
  selectedBatchIds,
  texts,
  targetLanguages,
  segments = null,
  matchOptions = null,
  emptyAllowed: emptyAllowedInput = null,
  rowMeta = null,
}) {
  const cnCol = columns.find((col) => col.lang === 'cn');
  if (!cnCol) {
    return { ok: false, reason: '没有中文列' };
  }
  const lookupSegments = normalizeSegmentsForLookup(values, columns, segments);
  const targets = Array.isArray(targetLanguages)
    ? targetLanguages
    : (columns || []).map((col) => col.lang).filter((lang) => lang && lang !== 'cn');
  // 槽位豁免集合：优先显式传入，未传时从列确认/段结构推导。
  const emptyAllowed = emptyAllowedInput instanceof Set
    ? emptyAllowedInput
    : emptyAllowedLanguages(columns, Array.isArray(segments) && segments.length ? segments : lookupSegments);
  const classifyOptions = { emptyAllowed, rowMeta };
  const rows = rowsForSelectedBatches(values, batches, selectedBatchIds)
    .filter((row) => segmentOfRow(lookupSegments, row.row));
  const matched = [];
  const pending = [];
  const choices = [];
  // 成对拆分预扫描：相邻（texts 顺序相连、同端同屏）标题+日期节点对，先整体解出碎片译文。
  // 命中后两个节点各自按碎片命中，不再走单行匹配。
  const pairByNode = new Map();
  for (let i = 0; i + 1 < texts.length; i += 1) {
    const a = texts[i];
    const b = texts[i + 1];
    if (pairByNode.has(a.nodeId) || a.end !== b.end || a.section !== b.section) continue;
    if (!a.characters || !b.characters) continue;
    let found = null;
    try {
      found = findPairFragments(a.characters, b.characters, rows, cnCol.index, columns, new Set(targets), lookupSegments, matchOptions);
    } catch (err) {
      err.message = '成对拆分拦截（' + a.nodeId + '/' + b.nodeId + '）：' + err.message;
      throw err;
    }
    if (!found) continue;
    const forTitle = {};
    const forDate = {};
    for (const [lang, pair] of Object.entries(found.byLangPair)) {
      forTitle[lang] = pair.title;
      forDate[lang] = pair.date;
    }
    pairByNode.set(a.nodeId, { byLang: forTitle, rows: found.rows, basis: found.basis, part: 'title' });
    pairByNode.set(b.nodeId, { byLang: forDate, rows: found.rows, basis: found.basis, part: 'date' });
  }
  for (const item of texts) {
    const pairHit = pairByNode.get(item.nodeId);
    if (pairHit) {
      applyClassified(item, { byLang: pairHit.byLang, basis: pairHit.basis, rows: pairHit.rows }, targets, matched, pending, classifyOptions);
      continue;
    }
    const hits = translationsForSource(item.characters, rows, columns, cnCol.index, targets, lookupSegments, values, matchOptions);
    const pool = [...hits.exact, ...hits.normalized];
    if (!pool.length) {
      // 表里根本没有这句：豁免语言仍不计缺译；全部目标都豁免时缺译清单为空
      // （该语言按设计不出现/不需译，不算缺槽），pending 保留 fail-visible 事实轨迹。
      const exempted = exemptedMissing({}, targets, emptyAllowed);
      pending.push({
        ...item,
        status: 'pending',
        byLang: {},
        missingLanguages: targets.filter((lang) => !exempted.includes(lang)),
        ...(exempted.length ? { allowEmpty: [...exempted].sort() } : {}),
      });
      continue;
    }
    const groups = uniqueByLangMaps(pool);
    if (groups.length > 1) {
      choices.push({
        ...item,
        options: groups.map((group) => {
          const classified = classifyCompleteness(group[0].byLang, targets);
          return {
            byLang: classified.byLang,
            missingLanguages: classified.missingLanguages,
            basis: group[0].basis,
            rows: group.map((hit) => hit.row),
          };
        }),
      });
      continue;
    }
    applyClassified(item, {
      byLang: groups[0][0].byLang,
      basis: groups[0][0].basis,
      rows: groups[0].map((hit) => hit.row),
    }, targets, matched, pending, classifyOptions);
  }
  return { ok: true, matched, pending, choices };
}

export function snapshotDigest(raw) {
  const unwrapped = unwrapSnapshot(raw);
  if (!unwrapped) return createHash('sha256').update('null').digest('hex');
  return sha256Hex({
    values: unwrapped.values,
    source: unwrapped.source,
    ...(unwrapped.sheets ? { sheets: unwrapped.sheets } : {}),
  });
}

export { LANG_CODES, LANG_CODE_SET };
