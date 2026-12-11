/**
 * G 干净度的字体文字提取：用 inspectFontStructure 读表目录（woff/woff2 已解开），
 * 只收集文字信息——name 全部记录、otf CFF 的 Name/String INDEX、Debg、meta。
 * 字形、度量、排版等其他表（glyf/gvar/GPOS/GSUB/cmap/…）一律不看。
 * 所有文字表解析都是 fail-closed：目录读不出、或任一在册文字表头损坏/越界，
 * fontTextSegments 整体返回 null，调用方对整个字体回退整份字节扫描，不漏查。
 */
import { inspectFontStructure } from '../font-inspect.mjs';
import { nameTableRecords } from '../font-identity.mjs';

// 表记录已承诺 offset+length 落在 sfnt 内（parseSfntTables 校验），仍防御性复查；
// 取不到就是表损坏，返回 null 触发整份回退。
function tableBytes(sfnt, table) {
  if (!table || table.offset < 0 || table.offset + table.length > sfnt.length) return null;
  return sfnt.subarray(table.offset, table.offset + table.length);
}

// CFF INDEX：count u16 + offSize + count+1 个偏移 + 数据。
// 偏移数组按 (count+1)*offSize 完整校验；首偏移必须恰为 1（否则数据区开头被跳过）、
// 非递减且不超出表尾，否则整个 INDEX 解析失败返回 null；count 为 0 是有效空 INDEX。
function parseCffIndex(buf, at) {
  if (at + 2 > buf.length) return null;
  const count = buf.readUInt16BE(at);
  if (count === 0) return { strings: [], next: at + 2 };
  if (at + 3 > buf.length) return null;
  const offSize = buf[at + 2];
  if (offSize < 1 || offSize > 4) return null;
  const base = at + 3;
  if (base + (count + 1) * offSize > buf.length) return null;
  const offsets = [];
  for (let i = 0; i <= count; i += 1) {
    let value = 0;
    for (let j = 0; j < offSize; j += 1) value = value * 256 + buf[base + i * offSize + j];
    offsets.push(value);
  }
  if (offsets[0] !== 1) return null;
  for (let i = 1; i <= count; i += 1) {
    if (offsets[i] < offsets[i - 1]) return null;
  }
  const dataStart = base + (count + 1) * offSize;
  if (dataStart + offsets[count] - 1 > buf.length) return null;
  const strings = [];
  for (let i = 0; i < count; i += 1) {
    const from = dataStart + offsets[i] - 1;
    const to = dataStart + offsets[i + 1] - 1;
    strings.push(buf.subarray(from, to));
  }
  return { strings, next: dataStart + offsets[count] - 1 };
}

// CFF 里文字只存在于 Name INDEX 与 String INDEX（标准串是规范固定字面量，不含路径）；
// CharStrings 轮廓、DICT 数字不看。表在册但结构读不出返回 null，绝不降级成部分文字。
function cffStrings(buf) {
  const strings = [];
  if (buf.length < 4) return null;
  const headerSize = buf[2];
  if (headerSize < 4 || headerSize > buf.length) return null;
  let at = headerSize;
  const names = parseCffIndex(buf, at);
  if (!names) return null;
  strings.push(...names.strings.map((item) => item.toString('latin1')));
  at = names.next;
  const topDict = parseCffIndex(buf, at);
  if (!topDict) return null;
  at = topDict.next;
  const custom = parseCffIndex(buf, at);
  if (!custom) return null;
  strings.push(...custom.strings.map((item) => item.toString('latin1')));
  return strings;
}

/**
 * 返回字体里全部文字信息片段（数组）；表目录或任一在册文字表（name/CFF/Debg/meta）
 * 解析失败返回 null。Debg/meta 是纯文字表，按 latin1 取整表内容。
 */
export function fontTextSegments(bytes) {
  const structure = inspectFontStructure(bytes);
  if (!structure.ok || !structure.tables) return null;
  const { sfnt, tables } = structure;
  const segments = [];
  if (tables.name) {
    const raw = tableBytes(sfnt, tables.name);
    const records = raw && nameTableRecords(sfnt, tables.name, { strict: true });
    if (!records) return null;
    for (const record of records) segments.push(record.value);
  }
  if (tables['CFF ']) {
    const cff = tableBytes(sfnt, tables['CFF ']);
    const strings = cff && cffStrings(cff);
    if (!strings) return null;
    segments.push(...strings);
  }
  for (const tag of ['Debg', 'meta']) {
    if (!tables[tag]) continue;
    const raw = tableBytes(sfnt, tables[tag]);
    if (!raw) return null;
    segments.push(raw.toString('latin1'));
  }
  return segments;
}
