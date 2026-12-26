/**
 * OpenType/TrueType name + OS/2 + fvar. Copied from the EWS inspect algorithm
 * and kept here so one-page does not import a game Skill. Packed woff/woff2
 * WOFF/WOFF2 先经 font-unpack 还原成 sfnt 再走同一套解析。
 */
import { createHash } from 'node:crypto';
import { inspectFontStructure, tableState } from './font-inspect.mjs';

function u16(buf, off) {
  return buf.readUInt16BE(off);
}

function u32(buf, off) {
  return buf.readUInt32BE(off);
}

export function decodeName(buf, platform) {
  if (platform === 3 || platform === 0) {
    if (buf.length % 2) return buf.toString('utf8');
    let out = '';
    for (let i = 0; i < buf.length; i += 2) out += String.fromCharCode(buf.readUInt16BE(i));
    return out.replace(/\u0000/g, '').trim();
  }
  return buf.toString('latin1').replace(/\u0000/g, '').trim();
}

// name 表逐条解码的全部记录：平台 0/3 按 UTF-16BE，其余按单字节（latin1）。
// 身份解析只挑 pick(…) 那几条；G 干净度扫描消费全部记录的文字，同一份解码不另写。
// 默认宽松模式与历史行为一致：单条记录越界跳过、保留其余有效记录；
// strict 模式 fail-closed：format 非 0/1、stringOffset 出表、头损坏、任一记录越界、
// format 1 的 langTag 记录越界、或平台 0/3 记录长度为奇数（UTF-16BE 不可能为奇数，
// 严格模式不退回 UTF-8）都返回 null（不容忍部分读取），
// 只有 G 干净度扫描用它区分「有效空表」与「解析失败」，据此回退整份字节扫描。
export function nameTableRecords(buf, table, { strict = false } = {}) {
  const invalid = strict ? null : [];
  const start = table.offset;
  const end = table.offset + table.length;
  if (table.length < 6 || start + 6 > buf.length || end > buf.length) return invalid;
  const format = u16(buf, start);
  if (strict && format !== 0 && format !== 1) return null;
  const count = u16(buf, start + 2);
  if (start + 6 + count * 12 > end) return invalid;
  const stringOffset = u16(buf, start + 4);
  if (strict && start + stringOffset > end) return null;
  const records = [];
  for (let i = 0; i < count; i += 1) {
    const rec = start + 6 + i * 12;
    const platformID = u16(buf, rec);
    const encodingID = u16(buf, rec + 2);
    const languageID = u16(buf, rec + 4);
    const nameID = u16(buf, rec + 6);
    const length = u16(buf, rec + 8);
    const offset = u16(buf, rec + 10);
    const from = start + stringOffset + offset;
    if (from < start || from + length > end) {
      if (strict) return null;
      continue;
    }
    if (strict && (platformID === 0 || platformID === 3) && length % 2) return null;
    const value = decodeName(buf.subarray(from, from + length), platformID);
    if (value) records.push({ platformID, encodingID, languageID, nameID, value });
  }
  if (strict && format === 1) {
    const langCount = u16(buf, start + 6 + count * 12);
    const langBase = start + 6 + count * 12 + 2;
    if (langBase + langCount * 4 > end) return null;
    for (let i = 0; i < langCount; i += 1) {
      const length = u16(buf, langBase + i * 4);
      const offset = u16(buf, langBase + i * 4 + 2);
      const from = start + stringOffset + offset;
      if (from < start || from + length > end) return null;
    }
  }
  return records;
}

function pickName(records, id) {
  const windows = records.find((row) => row.nameID === id && row.platformID === 3 && (row.languageID === 0x0409 || row.languageID === 0x0804 || row.languageID === 0));
  const anyWin = records.find((row) => row.nameID === id && row.platformID === 3);
  const uni = records.find((row) => row.nameID === id && row.platformID === 0);
  const mac = records.find((row) => row.nameID === id && row.platformID === 1);
  return windows?.value || anyWin?.value || uni?.value || mac?.value || null;
}

function namesOfId(records, id) {
  const values = [];
  const localized = [];
  for (const row of records) {
    if (row.nameID !== id) continue;
    localized.push({ platformID: row.platformID, encodingID: row.encodingID, languageID: row.languageID, value: row.value });
    if (!values.includes(row.value)) values.push(row.value);
  }
  return { values, localized };
}

function familyAliasesFromRecords(records) {
  const aliases = [];
  const add = (value) => {
    if (typeof value !== 'string') return;
    const trimmed = value.trim();
    if (trimmed && !aliases.includes(trimmed)) aliases.push(trimmed);
  };
  add(pickName(records, 16));
  add(pickName(records, 1));
  for (const row of records) {
    if (row.nameID !== 16 && row.nameID !== 1) continue;
    if (row.platformID === 3 || row.platformID === 0 || /^[\x20-\x7E]+$/.test(row.value)) add(row.value);
  }
  return aliases;
}

function parseNameTable(records) {
  return {
    family: pickName(records, 16) || pickName(records, 1),
    familyAliases: familyAliasesFromRecords(records),
    subfamily: pickName(records, 17) || pickName(records, 2),
    fullName: pickName(records, 4),
    postscript: pickName(records, 6),
    variationsPostscriptPrefix: pickName(records, 25),
  };
}

function parseOs2Weight(buf, table) {
  if (!table || table.length < 6) return null;
  if (table.offset + 6 > buf.length || table.offset + table.length > buf.length) return null;
  const weight = u16(buf, table.offset + 4);
  return Number.isFinite(weight) && weight >= 1 && weight <= 1000 ? weight : null;
}

// OS/2 状态必须与缺失区分：存在但短/越界/字重非法是 invalid，
// 不得当 absent 后假装静态字重或走兜底。
function os2State(buf, tables) {
  return tableState(buf, tables, 'OS/2', 6);
}

// 所有读取严格限制在 table.offset..table.offset+table.length 内；
// 任何越界/不一致都视为 fvar 损坏（corrupt:true），axes/instances/namedInstances 清空。
function validAxisTag(buf, off) {
  for (let i = 0; i < 4; i += 1) {
    const code = buf[off + i];
    if (code < 0x20 || code > 0x7e) return null;
  }
  return buf.toString('ascii', off, off + 4);
}

export function parseFvar(buf, table, nameRecords = []) {
  const empty = { axes: {}, instances: [], namedInstances: [], corrupt: true };
  const none = { axes: {}, instances: [], namedInstances: [], corrupt: false };
  if (!table) return none;
  if (!Number.isFinite(table.offset) || !Number.isFinite(table.length)
    || table.offset < 0 || table.offset + table.length > buf.length) return empty;
  if (table.length < 16) return empty;
  const start = table.offset;
  const end = table.offset + table.length;
  // fvar header：majorVersion u16, minorVersion u16, axesArrayOffset u16, reserved u16,
  // axisCount u16, axisSize u16, instanceCount u16, instanceSize u16。
  // 轴记录必须按声明的 axesArrayOffset 读，不能固定从 +16 读（否则填充区可伪造轴）。
  const axesArrayOffset = u16(buf, start + 4);
  const countSizePairs = u16(buf, start + 6);
  const axisCount = u16(buf, start + 8);
  const axisSize = u16(buf, start + 10);
  const instanceCount = u16(buf, start + 12);
  const instanceSize = u16(buf, start + 14);
  if (countSizePairs !== 2) return empty;
  if (axesArrayOffset < 16) return empty;
  if (axisCount < 1 || axisSize < 20) return empty;
  const axisStart = start + axesArrayOffset;
  if (axisStart < start || axisStart >= end) return empty;
  const axesEnd = axisStart + axisCount * axisSize;
  if (axesEnd > end) return empty;
  const minInstanceSize = 4 + axisCount * 4;
  // OpenType fvar 只允许两种标准 InstanceRecord 大小：无 postScriptNameID 的 min，
  // 或带可选 postScriptNameID 的 min+2；填充/其他尺寸一律按损坏处理，不能猜字段位置。
  if (instanceCount > 0 && instanceSize !== minInstanceSize && instanceSize !== minInstanceSize + 2) return empty;
  if (instanceCount > 0 && axesEnd + instanceCount * instanceSize > end) return empty;
  const axes = {};
  const axisBounds = [];
  const axisTags = [];
  let weightAxis = -1;
  for (let i = 0; i < axisCount; i += 1) {
    const off = axisStart + i * axisSize;
    const tag = validAxisTag(buf, off);
    // 非法 tag 或重复 tag 都是损坏的 fvar，不能挑一轴假装其余轴可信。
    if (!tag || Object.hasOwn(axes, tag)) return empty;
    const axis = {
      min: buf.readInt32BE(off + 4) / 65536,
      default: buf.readInt32BE(off + 8) / 65536,
      max: buf.readInt32BE(off + 12) / 65536,
    };
    // 轴范围 min <= default <= max 不满足时整个 fvar 判 invalid，
    // 不得跳过该轴后假装表里其他轴仍可信，也不回退 OS/2 静态兜底。
    if (![axis.min, axis.default, axis.max].every(Number.isFinite)) return empty;
    if (!(axis.min <= axis.default && axis.default <= axis.max)) return empty;
    axes[tag] = axis;
    axisBounds.push(axis);
    axisTags.push(tag);
    if (tag === 'wght') weightAxis = i;
  }
  const instances = [];
  const namedInstances = [];
  for (let i = 0; i < instanceCount; i += 1) {
    const off = axesEnd + i * instanceSize;
    const subfamilyNameID = u16(buf, off);
    if (subfamilyNameID < 1 || subfamilyNameID > 32767) return empty;
    const coords = [];
    const fixed = {};
    for (const [axisIndex, axis] of axisBounds.entries()) {
      const raw = buf.readInt32BE(off + 4 + axisIndex * 4);
      const coordinate = raw / 65536;
      if (!Number.isFinite(coordinate)) return empty;
      if (coordinate < axis.min || coordinate > axis.max) return empty;
      coords.push(coordinate);
      fixed[axisTags[axisIndex]] = raw;
    }
    let postScriptNameID = null;
    if (instanceSize === minInstanceSize + 2) {
      const raw = u16(buf, off + minInstanceSize);
      if (raw !== 0xffff) {
        if (raw < 1 || raw > 32767) return empty;
        postScriptNameID = raw;
      }
    }
    const sub = namesOfId(nameRecords, subfamilyNameID);
    const ps = postScriptNameID == null ? { values: [], localized: [] } : namesOfId(nameRecords, postScriptNameID);
    const coordsByTag = Object.fromEntries(axisTags.map((tag, index) => [tag, coords[index]]));
    instances.push({
      weight: weightAxis >= 0 ? Math.round(coords[weightAxis]) : null,
      coords,
    });
    namedInstances.push({
      subfamilyNameID,
      subfamilyName: pickName(nameRecords, subfamilyNameID) ?? sub.values[0] ?? null,
      aliases: sub.values,
      localizedNames: sub.localized,
      postScriptNameID,
      postScriptName: postScriptNameID == null ? null : (pickName(nameRecords, postScriptNameID) ?? ps.values[0] ?? null),
      postScriptAliases: ps.values,
      localizedPostScriptNames: ps.localized,
      // 按轴记录顺序映射 tag → 16.16 固定坐标（原始 int32），同时保留浮点便利视图与数组视图。
      coordinates: fixed,
      coordsByTag,
      coords,
      weight: weightAxis >= 0 ? Math.round(coords[weightAxis]) : null,
    });
  }
  return { axes, instances, namedInstances, corrupt: false };
}

// 真实容器格式：按文件魔数报 woff/woff2；未打包按 sfnt flavor 报 ttf/otf。
// 未知魔数为 null（与合法容器可区分）。
export { containerFormatOf } from './font-inspect.mjs';
import { containerFormatOf as containerFormatOfImpl } from './font-inspect.mjs';

export function inspectFontBytes(buf) {
  const digest = createHash('sha256').update(buf).digest('hex');
  const base = {
    packed: false,
    sha256: digest,
    family: null,
    familyAliases: [],
    subfamily: null,
    weight: null,
    variable: false,
    axes: {},
    instances: [],
    fvarCorrupt: false,
    variationsPostscriptPrefix: null,
    os2State: 'absent',
    cmapState: 'absent',
  };
  const structure = inspectFontStructure(buf);
  const container = structure.container ?? null;
  if (!structure.ok || !structure.tables) {
    return {
      ok: false,
      ...base,
      packed: structure.packed || false,
      format: structure.kind || null,
      container,
      note: structure.note || (structure.dirCorrupt
        ? 'sfnt 表目录截断或表记录越界，整个文件按损坏处理'
        : structure.packed ? '解包后不是合法 sfnt' : '不是可识别的 sfnt 字体'),
    };
  }
  const sfnt = structure.sfnt;
  const tables = structure.tables;
  const nameRecords = tables.name ? nameTableRecords(sfnt, tables.name) : [];
  const name = tables.name ? parseNameTable(nameRecords) : {};
  const os2 = os2State(sfnt, tables);
  const weight = os2 === 'valid' ? parseOs2Weight(sfnt, tables['OS/2']) : null;
  const os2WeightInvalid = os2 === 'valid' && weight == null;
  const os2FinalState = os2 === 'invalid' || os2WeightInvalid ? 'invalid' : os2;
  const fvar = parseFvar(sfnt, tables.fvar, nameRecords);
  const cmapState = tableState(sfnt, tables, 'cmap', 4);
  return {
    ok: Boolean(name.family) && os2FinalState !== 'invalid',
    packed: false,
    format: structure.kind,
    container,
    ...base,
    family: name.family || null,
    familyAliases: name.familyAliases ?? [],
    variationsPostscriptPrefix: name.variationsPostscriptPrefix || null,
    subfamily: name.subfamily || null,
    fullName: name.fullName || null,
    postscript: name.postscript || null,
    weight,
    variable: Boolean(tables.fvar && !fvar.corrupt),
    axes: fvar.axes,
    instances: fvar.instances.filter((row) => Number.isFinite(row.weight)),
    namedInstances: fvar.corrupt ? [] : fvar.namedInstances,
    fvarCorrupt: fvar.corrupt,
    os2State: os2FinalState,
    cmapState,
    note: fvar.corrupt
      ? 'fvar 表损坏：声明长度、记录越界或轴范围非法，轴信息不可信'
      : os2FinalState === 'invalid'
        ? 'OS/2 表存在但损坏（短表、越界或字重非法），不得按缺失处理'
        : undefined,
  };
}

export function identityNames(identity) {
  return [identity?.family, identity?.fullName, identity?.postscript, identity?.subfamily]
    .filter((item) => typeof item === 'string' && item.trim())
    .map((item) => item.trim());
}

export function namesMatchFace(identity, family) {
  const want = String(family || '').trim();
  if (!want) return false;
  return identityNames(identity).some((name) => name === want);
}

export function fileCoversWeight(identity, weight) {
  const want = Number(weight);
  if (!Number.isFinite(want)) return false;
  if (identity?.packed) return false;
  if (identity?.fvarCorrupt) return false;
  // 损坏 OS/2 不得假装缺失走任何兜底：静态字重与可变轴都不可信
  if (identity?.os2State === 'invalid') return false;
  if (Number(identity?.weight) === want) return true;
  if ((identity?.instances || []).some((row) => Number(row.weight) === want)) return true;
  const axis = identity?.axes?.wght;
  if (axis && Number.isFinite(axis.min) && Number.isFinite(axis.max)) {
    return want >= axis.min && want <= axis.max;
  }
  return false;
}
