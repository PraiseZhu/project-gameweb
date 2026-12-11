/**
 * G 干净度的字体文字提取：用 inspectFontStructure 读表目录（woff/woff2 已解开），
 * 只收集文字信息——name 全部记录、otf CFF 的 Name/String INDEX、Debg、meta。
 * 字形、度量、排版等其他表（glyf/gvar/GPOS/GSUB/cmap/…）一律不看。
 * scanFontBytes 对解析失败的输入返回 null，由调用方退回整份字节扫描。
 */
import { inspectFontStructure } from '../font-inspect.mjs';
import { nameTableRecords } from '../font-identity.mjs';

function tableBytes(sfnt, table) {
  if (!table || table.offset + table.length > sfnt.length) return null;
  return sfnt.subarray(table.offset, table.offset + table.length);
}

// CFF INDEX：count u16 + offSize + count+1 个偏移 + 数据。越界/截断返回 null。
function parseCffIndex(buf, at) {
  if (at + 2 > buf.length) return null;
  const count = buf.readUInt16BE(at);
  if (count === 0) return { strings: [], next: at + 2 };
  if (at + 3 + count + 1 > buf.length) return null;
  const offSize = buf[at + 2];
  if (offSize < 1 || offSize > 4) return null;
  const base = at + 3;
  const offsets = [];
  for (let i = 0; i <= count; i += 1) {
    let value = 0;
    for (let j = 0; j < offSize; j += 1) value = value * 256 + buf[base + i * offSize + j];
    offsets.push(value);
  }
  const dataStart = base + (count + 1) * offSize;
  const strings = [];
  for (let i = 0; i < count; i += 1) {
    const from = dataStart + offsets[i] - 1;
    const to = dataStart + offsets[i + 1] - 1;
    if (offsets[i] < 1 || from < dataStart || to > buf.length || to < from) return null;
    strings.push(buf.subarray(from, to));
  }
  return { strings, next: dataStart + offsets[count] - 1 };
}

// CFF 里文字只存在于 Name INDEX 与 String INDEX（标准串是规范固定字面量，不含路径）；
// CharStrings 轮廓、DICT 数字不看。结构读不出就当作没有文字，绝不放宽到其他字节。
function cffStrings(buf) {
  const strings = [];
  if (buf.length < 4) return strings;
  const headerSize = buf[2];
  if (headerSize < 4 || headerSize > buf.length) return strings;
  let at = headerSize;
  const names = parseCffIndex(buf, at);
  if (!names) return strings;
  strings.push(...names.strings.map((item) => item.toString('latin1')));
  at = names.next;
  const topDict = parseCffIndex(buf, at);
  if (!topDict) return strings;
  at = topDict.next;
  const custom = parseCffIndex(buf, at);
  if (!custom) return strings;
  strings.push(...custom.strings.map((item) => item.toString('latin1')));
  return strings;
}

/**
 * 返回字体里全部文字信息片段（数组）；读不出表目录返回 null。
 * Debg/meta 是纯文字表，按 latin1 取整表内容。
 */
export function fontTextSegments(bytes) {
  const structure = inspectFontStructure(bytes);
  if (!structure.ok || !structure.tables) return null;
  const { sfnt, tables } = structure;
  const segments = [];
  if (tables.name) {
    for (const record of nameTableRecords(sfnt, tables.name)) segments.push(record.value);
  }
  const cff = tableBytes(sfnt, tables['CFF ']);
  if (cff) segments.push(...cffStrings(cff));
  for (const tag of ['Debg', 'meta']) {
    const raw = tableBytes(sfnt, tables[tag]);
    if (raw) segments.push(raw.toString('latin1'));
  }
  return segments;
}
