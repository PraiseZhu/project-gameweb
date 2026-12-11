/**
 * G 干净度的字体文字提取：用 inspectFontStructure 读表目录（woff/woff2 已解开），
 * 只收集文字信息——name 全部记录、otf CFF 的 Name/String INDEX、Debg、meta。
 * 字形、度量、排版等其他表（glyf/gvar/GPOS/GSUB/cmap/…）一律不看。
 * 统一 fail-closed：解析过程中任何异常或结构不合法（空目录、重复表、表结构不对、
 * 数值越界等）都让 scanFont 返回 failed，调用方对整个字体回退整份字节扫描
 * （woff/woff2 加扫已解包的整份 sfnt——路径可能只在解包后可见）。
 */
import { inspectFontStructure } from '../font-inspect.mjs';
import { nameTableRecords } from '../font-identity.mjs';

function tableBytes(sfnt, table) {
  if (!table || table.offset < 0 || table.offset + table.length > sfnt.length) return null;
  return sfnt.subarray(table.offset, table.offset + table.length);
}

// CFF INDEX：count u16 + offSize + count+1 个偏移 + 数据。
// 偏移数组完整落在表内；首偏移必须恰为 1（否则数据区开头被跳过）、非递减且不超出表尾；
// count 为 0 是有效空 INDEX。违反任一规则返回 null。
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
    strings.push(buf.subarray(dataStart + offsets[i] - 1, dataStart + offsets[i + 1] - 1));
  }
  return { strings, next: dataStart + offsets[count] - 1 };
}

// CFF 里文字只存在于 Name INDEX 与 String INDEX（标准串是规范固定字面量，不含路径）；
// CharStrings 轮廓、DICT 数字不看。任一 INDEX 读不出返回 null。
function cffStrings(buf) {
  if (buf.length < 4) return null;
  const headerSize = buf[2];
  if (headerSize < 4 || headerSize > buf.length) return null;
  const strings = [];
  let at = headerSize;
  const names = parseCffIndex(buf, at);
  if (!names) return null;
  strings.push(...names.strings.map((item) => item.toString('latin1')));
  const topDict = parseCffIndex(buf, names.next);
  if (!topDict) return null;
  const custom = parseCffIndex(buf, topDict.next);
  if (!custom) return null;
  strings.push(...custom.strings.map((item) => item.toString('latin1')));
  return strings;
}

// meta 表真实结构（OpenType/Apple）：16 字节头 version u32(=1) + flags u32 + dataOffset u32
// + numDataMaps u32(+12)；DataMap 记录从 +16 起，每条 tag 4 + dataOffset u32（相对表头）
// + dataLength u32。结构不合法返回 null；合法时每个映射的数据内容是独立文字片段，
// numDataMaps=0 是有效空表。
function metaStrings(buf) {
  if (buf.length < 16 || buf.readUInt32BE(0) !== 1) return null;
  const count = buf.readUInt32BE(12);
  if (!Number.isSafeInteger(count) || 16 + count * 12 > buf.length) return null;
  const strings = [];
  for (let i = 0; i < count; i += 1) {
    const rec = 16 + i * 12;
    const offset = buf.readUInt32BE(rec + 4);
    const length = buf.readUInt32BE(rec + 8);
    if (!Number.isSafeInteger(offset + length) || offset + length > buf.length) return null;
    strings.push(buf.subarray(offset, offset + length).toString('latin1'));
  }
  return strings;
}

// 目录级校验：numTables=0 或 tag 重复都判解析失败（font-inspect 的公共行为不改，
// 这里直接读原始目录记录——tables 对象本身会去重，不能靠它判重复）。
function directoryValid(sfnt) {
  const numTables = sfnt.readUInt16BE(4);
  if (numTables === 0) return false;
  const tags = new Set();
  for (let i = 0; i < numTables; i += 1) {
    const tag = sfnt.toString('ascii', 12 + i * 16, 12 + i * 16 + 4);
    if (tags.has(tag)) return false;
    tags.add(tag);
  }
  return true;
}

// 集中的一次提取：目录异常（空/重复 tag）、表取不到字节、name/CFF/meta 结构不合法、
// 或解析中任何意外异常，统一表现为 parse 抛错 → 上层一次 catch 判解析失败。
function extractSegments(structure) {
  const { sfnt, tables } = structure;
  if (!directoryValid(sfnt)) throw new Error('font directory invalid');
  const segments = [];
  if (tables.name) {
    const records = tableBytes(sfnt, tables.name) && nameTableRecords(sfnt, tables.name, { strict: true });
    if (!records) throw new Error('name table invalid');
    for (const record of records) segments.push(record.value);
  }
  if (tables['CFF ']) {
    const strings = tableBytes(sfnt, tables['CFF ']) && cffStrings(tableBytes(sfnt, tables['CFF ']));
    if (!strings) throw new Error('CFF table invalid');
    segments.push(...strings);
  }
  if (tables.Debg) {
    const raw = tableBytes(sfnt, tables.Debg);
    if (!raw) throw new Error('Debg table invalid');
    segments.push(raw.toString('latin1'));
  }
  if (tables.meta) {
    const strings = tableBytes(sfnt, tables.meta) && metaStrings(tableBytes(sfnt, tables.meta));
    if (!strings) throw new Error('meta table invalid');
    segments.push(...strings);
  }
  return segments;
}

/**
 * 返回 { segments } 或 { failed, sfnt }：
 * 成功时 segments 是全部文字片段；解析失败时 sfnt 是已解包的整份 sfnt
 * （解包失败或本来就是裸 sfnt/非字体时为 null），供回退扫描加扫。
 */
export function scanFont(bytes) {
  const structure = inspectFontStructure(bytes);
  const unpacked = structure.sfnt && structure.sfnt !== bytes ? structure.sfnt : null;
  if (!structure.ok || !structure.tables) return { failed: true, sfnt: unpacked };
  try {
    return { segments: extractSegments(structure) };
  } catch {
    return { failed: true, sfnt: structure.sfnt !== bytes ? structure.sfnt : null };
  }
}
