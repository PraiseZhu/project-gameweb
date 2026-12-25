import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { buildPage, effectiveTextFont } from '../src/c-page-render.mjs';
import { inspectFontBytes } from '../src/font-identity.mjs';
import {
  FontInstanceError,
  resolveFontInstance,
  parseVariationSettings,
  sameVariationAxes,
  postscriptAliasesForResource,
} from '../src/font-instance.mjs';
import { liveTextProof } from '../src/c-check/browser-audit.mjs';
import { prepareLocale } from '../src/e-multilang/locale-html.mjs';
import { judgeOverlayLiveTextDeferred, projectLocaleMeta } from '../src/e-multilang/overlay-proof.mjs';
import { judgeLocaleFontRow, measureLocale, verifyLocaleFontRows } from '../src/e-multilang/e-check.mjs';
import { localeSelector } from '../src/e-multilang/locale-css-fit.mjs';
import { PACK_FILES, endFile } from '../src/handoff-check.mjs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { combineSkip, loadPngClass, skipWithoutPngjs, skipWithoutPlaywright } from './helpers/env.mjs';

// ---------- 合成 SFNT（name / OS/2 / cmap / maxp / fvar）----------

const u16 = (...values) => {
  const buf = Buffer.alloc(values.length * 2);
  values.forEach((value, index) => buf.writeUInt16BE(value, index * 2));
  return buf;
};
const u32 = (...values) => {
  const buf = Buffer.alloc(values.length * 4);
  values.forEach((value, index) => buf.writeUInt32BE(value >>> 0, index * 4));
  return buf;
};
const fixed = (value) => Math.round(value * 65536);

function nameTable(records) {
  const strings = [];
  const rows = [];
  let stringOffset = 0;
  for (const record of records) {
    const value = Buffer.from(record.value, 'utf16le').swap16();
    rows.push(u16(record.platformID ?? 3, record.encodingID ?? 1, record.languageID ?? 0x0409,
      record.nameID, value.length, stringOffset));
    strings.push(value);
    stringOffset += value.length;
  }
  return Buffer.concat([u16(0, rows.length, 6 + rows.length * 12), ...rows, ...strings]);
}

function fvarTable(axes, instances, { omitPostScript = false } = {}) {
  const hasPost = !omitPostScript;
  const instanceSize = 4 + axes.length * 4 + (hasPost ? 2 : 0);
  const header = u16(1, 0, 16, 2, axes.length, 20, instances.length, instanceSize);
  const axisData = axes.map((axis, index) => Buffer.concat([
    Buffer.from(axis.tag, 'ascii'),
    u32(fixed(axis.min), fixed(axis.default), fixed(axis.max)),
    u16(0, 256 + index),
  ]));
  const instanceData = instances.map((instance) => {
    const coords = instance.coords.map((value) => fixed(value));
    const post = instance.postScriptNameID ?? 0xffff;
    return Buffer.concat([
      u16(instance.subfamilyNameID ?? 2),
      u16(instance.flags ?? 0),
      ...coords.map((value) => u32(value)),
      ...(hasPost ? [u16(post)] : []),
    ]);
  });
  return Buffer.concat([header, ...axisData, ...instanceData]);
}

function tableChecksum(buf) {
  const padded = Buffer.alloc((buf.length + 3) & ~3);
  buf.copy(padded);
  let sum = 0;
  for (let i = 0; i < padded.length; i += 4) sum = (sum + padded.readUInt32BE(i)) >>> 0;
  return sum;
}

function buildSfnt(tables) {
  const numTables = tables.length;
  let entrySelector = 0;
  while ((1 << (entrySelector + 1)) <= numTables) entrySelector += 1;
  const searchRange = 16 * (1 << entrySelector);
  const rangeShift = numTables * 16 - searchRange;
  const header = Buffer.concat([u32(0x00010000), u16(numTables, searchRange, entrySelector, rangeShift)]);
  let offset = 12 + numTables * 16;
  const directory = Buffer.alloc(numTables * 16);
  const data = [];
  let headOffset = null;
  tables.forEach(([tag, table], index) => {
    const pad = (4 - (offset % 4)) % 4;
    offset += pad;
    if (pad) data.push(Buffer.alloc(pad));
    const copy = tag === 'head' && table.length >= 12 ? Buffer.from(table) : table;
    if (tag === 'head' && copy.length >= 12) {
      headOffset = offset;
      copy.writeUInt32BE(0, 8);
    }
    directory.write(tag, index * 16, 'ascii');
    directory.writeUInt32BE(tableChecksum(copy), index * 16 + 4);
    directory.writeUInt32BE(offset, index * 16 + 8);
    directory.writeUInt32BE(table.length, index * 16 + 12);
    data.push(copy);
    offset += table.length;
  });
  const out = Buffer.concat([header, directory, ...data]);
  if (headOffset != null) out.writeUInt32BE(((0xB1B0AFBA - tableChecksum(out)) >>> 0), headOffset + 8);
  return out;
}

function cmapTable(chars = 'A') {
  const codes = [...chars].map((ch) => ch.codePointAt(0)).sort((a, b) => a - b);
  const segments = codes.map((code) => ({ start: code, end: code }));
  segments.push({ start: 0xffff, end: 0xffff });
  const count = segments.length;
  const body = Buffer.concat([
    u16(4), u16(16 + count * 8), u16(0),
    u16(count * 2), u16(2), u16(0), u16(count * 2 - 2),
    Buffer.concat(segments.map((row) => u16(row.end))), u16(0),
    Buffer.concat(segments.map((row) => u16(row.start))),
    Buffer.concat(segments.map((row) => u16(row.start === 0xffff ? 1 : ((1 - row.start) & 0xffff)))),
    Buffer.alloc(count * 2),
  ]);
  return Buffer.concat([u16(0, 1, 3, 1), u32(12), body]);
}

function syntheticFont({
  family = 'Probe Face',
  weight = 400,
  axes = [
    { tag: 'wght', min: 100, default: 400, max: 900 },
    { tag: 'XTRA', min: 0, default: 50, max: 100 },
    { tag: 'YTLC', min: 100, default: 500, max: 1000 },
  ],
  instances = [],
  nameRecords = null,
  omitPostScript = false,
  fvar = null,
} = {}) {
  const records = nameRecords ?? [
    { nameID: 1, value: family },
    { nameID: 2, value: 'Regular' },
    { nameID: 4, value: family + ' Regular' },
    { nameID: 6, value: family.replace(/\s+/g, '') + '-Regular' },
  ];
  const os2 = Buffer.alloc(96);
  os2.writeUInt16BE(4, 0);
  os2.writeUInt16BE(weight, 4);
  const maxp = Buffer.alloc(32);
  maxp.writeUInt32BE(0x10000, 0);
  maxp.writeUInt16BE(2, 4);
  const tables = [
    ['OS/2', os2],
    ['cmap', cmapTable('A')],
    ['maxp', maxp],
    ['name', nameTable(records)],
  ];
  if (axes) tables.push(['fvar', fvar ?? fvarTable(axes, instances, { omitPostScript })]);
  return buildSfnt(tables);
}

const PROBE_AXES = [
  { tag: 'wght', min: 100, default: 400, max: 900 },
  { tag: 'XTRA', min: 0, default: 50, max: 100 },
  { tag: 'YTLC', min: 100, default: 500, max: 1000 },
];

const PROBE_NAMES = [
  { nameID: 1, value: 'Probe Face' },
  { nameID: 2, languageID: 0x0409, value: 'Regular' },
  { nameID: 2, languageID: 0x0804, value: '常规' },
  { nameID: 4, value: 'Probe Face Regular' },
  { nameID: 6, value: 'ProbeFace-Regular' },
  { nameID: 200, languageID: 0x0409, value: 'Wide Tall' },
  { nameID: 200, languageID: 0x0804, value: '宽高' },
  { nameID: 201, value: 'ProbeFace-WideTall' },
  { nameID: 202, languageID: 0x0409, value: 'Wide Short' },
  { nameID: 203, value: 'ProbeFace-WideShort' },
  { nameID: 204, value: 'Narrow' },
  { nameID: 205, value: 'ProbeFace-Narrow' },
  { nameID: 206, value: 'Twin' },
  { nameID: 207, value: 'ProbeFace-TwinA' },
  { nameID: 208, value: 'ProbeFace-TwinB' },
  { nameID: 209, value: 'UnnamedPS' },
];

const PROBE_INSTANCES = [
  { subfamilyNameID: 200, postScriptNameID: 201, coords: [650, 80, 500] },
  { subfamilyNameID: 202, postScriptNameID: 203, coords: [650, 80, 320] },
  { subfamilyNameID: 204, postScriptNameID: 205, coords: [650, 20, 500] },
  { subfamilyNameID: 206, postScriptNameID: 207, coords: [650, 40, 500] },
  { subfamilyNameID: 206, postScriptNameID: 208, coords: [650, 60, 500] },
  { subfamilyNameID: 209, postScriptNameID: 0xffff, coords: [400, 50, 500] },
];

function probeFont(overrides = {}) {
  return syntheticFont({
    family: 'Probe Face',
    axes: PROBE_AXES,
    instances: PROBE_INSTANCES,
    nameRecords: PROBE_NAMES,
    ...overrides,
  });
}

function patchSfntTables(source, replacements) {
  const view = new DataView(source.buffer, source.byteOffset, source.byteLength);
  const count = view.getUint16(4);
  const tables = [];
  for (let index = 0; index < count; index += 1) {
    const offset = 12 + index * 16;
    const tag = source.toString('ascii', offset, offset + 4);
    if (Object.hasOwn(replacements, tag)) continue;
    const tableOffset = view.getUint32(offset + 8);
    const tableLength = view.getUint32(offset + 12);
    tables.push([tag, source.subarray(tableOffset, tableOffset + tableLength)]);
  }
  for (const [tag, table] of Object.entries(replacements)) tables.push([tag, table]);
  tables.sort(([left], [right]) => left.localeCompare(right));
  return buildSfnt(tables);
}

// 复用真实轮廓 TTF 夹具的表，仅替换 name/fvar 成 wght-only + 四个命名实例，
// 这样既是合法可被 Chromium 加载的字体，又覆盖 Noto Serif SC 命名实例形态。
function notoSerifWghtFont() {
  return patchSfntTables(FIXTURE_PROBE, {
    name: nameTable([
      { nameID: 1, value: 'Noto Serif SC' },
      { nameID: 2, value: 'Regular' },
      { nameID: 4, value: 'Noto Serif SC Regular' },
      { nameID: 6, value: 'NotoSerifSC-Regular' },
      { nameID: 200, value: 'ExtraLight' },
      { nameID: 201, value: 'NotoSerifSC-ExtraLight' },
      { nameID: 202, value: 'Regular' },
      { nameID: 203, value: 'NotoSerifSC-Regular' },
      { nameID: 204, value: 'Bold' },
      { nameID: 205, value: 'NotoSerifSC-Bold' },
      { nameID: 205, languageID: 0x0804, value: 'NotoSerifSC-Bold-Alias' },
      { nameID: 206, value: 'Black' },
      { nameID: 207, value: 'NotoSerifSC-Black' },
    ]),
    fvar: fvarTable(
      [{ tag: 'wght', min: 200, default: 400, max: 900 }],
      [
        { subfamilyNameID: 200, postScriptNameID: 201, coords: [200] },
        { subfamilyNameID: 202, postScriptNameID: 203, coords: [400] },
        { subfamilyNameID: 204, postScriptNameID: 205, coords: [700] },
        { subfamilyNameID: 206, postScriptNameID: 207, coords: [900] },
      ],
    ),
  });
}

// ---------- 1. font-identity：fvar / namedInstances / 损坏检查 ----------

test('namedInstances 保留原 instances、全轴 16.16 映射、可选 PS 与本地化别名', () => {
  const identity = inspectFontBytes(probeFont());
  assert.equal(identity.fvarCorrupt, false);
  assert.equal(identity.ok, true);
  assert.deepEqual(identity.instances[0], { weight: 650, coords: [650, 80, 500] });
  assert.equal(identity.instances.length, 6);
  const wide = identity.namedInstances[0];
  assert.equal(wide.subfamilyNameID, 200);
  assert.equal(wide.subfamilyName, 'Wide Tall');
  assert.deepEqual(wide.aliases, ['Wide Tall', '宽高']);
  assert.equal(wide.postScriptNameID, 201);
  assert.equal(wide.postScriptName, 'ProbeFace-WideTall');
  assert.deepEqual(wide.coordinates, {
    wght: 650 * 65536,
    XTRA: 80 * 65536,
    YTLC: 500 * 65536,
  });
  assert.deepEqual(Object.keys(wide.coordinates), ['wght', 'XTRA', 'YTLC']);
  assert.equal(wide.coordsByTag.YTLC, 500);
  const short = identity.namedInstances[1];
  assert.equal(short.postScriptName, 'ProbeFace-WideShort');
  assert.equal(short.coordinates.wght, wide.coordinates.wght);
  assert.equal(short.coordinates.XTRA, wide.coordinates.XTRA);
  assert.equal(short.coordinates.YTLC, 320 * 65536);
  const unnamed = identity.namedInstances.at(-1);
  assert.equal(unnamed.postScriptNameID, null);
  assert.equal(unnamed.postScriptName, null);
  assert.equal(identity.namedInstances[4].aliases.length, 1);
});

test('fvar 缺失可选 PS 字段（instanceSize 正好）也合法；不含 wght 的多轴映射保留全部 tag', () => {
  const axes = [
    { tag: 'XTRA', min: 0, default: 50, max: 100 },
    { tag: 'YTLC', min: 100, default: 500, max: 1000 },
  ];
  const font = syntheticFont({
    axes,
    omitPostScript: true,
    instances: [{ subfamilyNameID: 200, coords: [80, 320] }],
  });
  const identity = inspectFontBytes(font);
  assert.equal(identity.fvarCorrupt, false);
  // 原 instances 接口保持既有「只保留有限 weight」过滤；无 wght 实例在 namedInstances 保留。
  assert.deepEqual(identity.instances, []);
  const named = identity.namedInstances[0];
  assert.equal(named.postScriptNameID, null);
  assert.deepEqual(named.coordinates, { XTRA: 80 * 65536, YTLC: 320 * 65536 });
  assert.deepEqual(Object.keys(named.coordinates), ['XTRA', 'YTLC']);
});

test('fvar 非标准 instanceSize（只允许 min 或 min+2）判损坏', () => {
  const min = 4 + PROBE_AXES.length * 4;
  for (const size of [min + 1, min + 3, min + 4]) {
    const raw = fvarTable(PROBE_AXES, [PROBE_INSTANCES[0]]);
    const forged = Buffer.concat([raw, Buffer.alloc(8)]);
    forged.writeUInt16BE(size, 14);
    const identity = inspectFontBytes(syntheticFont({
      axes: PROBE_AXES, nameRecords: PROBE_NAMES, instances: [PROBE_INSTANCES[0]], fvar: forged,
    }));
    assert.equal(identity.fvarCorrupt, true, 'instanceSize=' + size);
    assert.deepEqual(identity.namedInstances, []);
  }
  const standardMin = fvarTable(PROBE_AXES, [PROBE_INSTANCES[0]], { omitPostScript: true });
  const identity = inspectFontBytes(syntheticFont({
    axes: PROBE_AXES, nameRecords: PROBE_NAMES, instances: [PROBE_INSTANCES[0]], fvar: standardMin,
  }));
  assert.equal(identity.fvarCorrupt, false);
  assert.equal(identity.namedInstances[0].postScriptNameID, null);
});

test('fvar 损坏检查：重复 tag / 非法 tag / 越界坐标 / 非法 nameID / 倒序轴全部 corrupt', () => {
  const cases = [
    syntheticFont({ axes: [{ tag: 'wght', min: 100, default: 400, max: 900 }, { tag: 'wght', min: 0, default: 50, max: 100 }], instances: [] }),
    syntheticFont({ axes: [{ tag: 'w\x01ht', min: 100, default: 400, max: 900 }], instances: [] }),
    syntheticFont({ axes: [{ tag: '\u00ffght', min: 100, default: 400, max: 900 }], instances: [] }),
    syntheticFont({ axes: PROBE_AXES, nameRecords: PROBE_NAMES, instances: [{ subfamilyNameID: 200, postScriptNameID: 201, coords: [650, 80, 1200] }] }),
    syntheticFont({ axes: PROBE_AXES, nameRecords: PROBE_NAMES, instances: [{ subfamilyNameID: 200, postScriptNameID: 40000, coords: [650, 80, 500] }] }),
    syntheticFont({ axes: PROBE_AXES, nameRecords: PROBE_NAMES, instances: [{ subfamilyNameID: 0, postScriptNameID: 201, coords: [650, 80, 500] }] }),
    syntheticFont({ axes: [{ tag: 'wght', min: 900, default: 400, max: 100 }], instances: [] }),
  ];
  for (const font of cases) {
    const identity = inspectFontBytes(font);
    assert.equal(identity.fvarCorrupt, true);
    assert.deepEqual(identity.axes, {});
    assert.deepEqual(identity.instances, []);
    assert.deepEqual(identity.namedInstances, []);
    assert.equal(identity.variable, false);
  }
});

// ---------- 2. font-instance resolver 纯逻辑 ----------

function resolve(identity, text, resource = null) {
  return resolveFontInstance({ identity, resource, text });
}

test('PS 完整唯一匹配优先，并按 wght=650 XTRA=80 区分 YTLC=500 / 320', () => {
  const identity = inspectFontBytes(probeFont());
  const tall = resolve(identity, { fontPostScriptName: 'ProbeFace-WideTall', fontStyle: null, fontWeight: 650 });
  const short = resolve(identity, { fontPostScriptName: 'ProbeFace-WideShort', fontStyle: null, fontWeight: 650 });
  assert.equal(tall.applied, true);
  assert.equal(tall.source, 'postscript');
  assert.deepEqual(tall.axes, { wght: 650, XTRA: 80, YTLC: 500 });
  assert.deepEqual(short.axes, { wght: 650, XTRA: 80, YTLC: 320 });
  assert.equal(short.axes.XTRA, tall.axes.XTRA);
  assert.notEqual(short.axes.YTLC, tall.axes.YTLC);
  assert.equal(short.instance.postScriptName, 'ProbeFace-WideShort');
  assert.match(short.variationSettings, /"wght" 650/);
  assert.match(short.variationSettings, /"XTRA" 80/);
  assert.match(short.variationSettings, /"YTLC" 320/);
});

test('style 规范化精确匹配 + 核 wght：本地化别名可匹配，字重不符拒绝', () => {
  const identity = inspectFontBytes(probeFont());
  const byStyle = resolve(identity, { fontStyle: '  WIDE   tall ', fontWeight: 650 });
  assert.equal(byStyle.source, 'style');
  assert.deepEqual(byStyle.axes, { wght: 650, XTRA: 80, YTLC: 500 });
  const localized = resolve(identity, { fontStyle: '宽高', fontWeight: 650 });
  assert.deepEqual(localized.axes, { wght: 650, XTRA: 80, YTLC: 500 });
  assert.throws(() => resolve(identity, { fontStyle: 'Wide Tall', fontWeight: 400 }),
    (error) => error instanceof FontInstanceError && error.code === 'FONT_INSTANCE_WEIGHT_MISMATCH');
});

test('禁止 contains；PS 仅在无 style 时用已知族前缀后完整子名', () => {
  const identity = inspectFontBytes(probeFont());
  // 该资源命名实例不写 postScriptNameID（0xffff），完整 PS 无命中，
  // 仅在无 style 时用已知族前缀 ProbeFace- 后的完整子名 WideShort 匹配。
  const noPs = inspectFontBytes(syntheticFont({
    axes: PROBE_AXES,
    nameRecords: PROBE_NAMES,
    instances: [{ subfamilyNameID: 202, postScriptNameID: 0xffff, coords: [650, 80, 320] }],
  }));
  const fallback = resolve(noPs, { fontPostScriptName: 'ProbeFace-WideShort', fontStyle: null, fontWeight: 650 });
  assert.equal(fallback.source, 'postscript-subfamily');
  assert.deepEqual(fallback.axes, { wght: 650, XTRA: 80, YTLC: 320 });
  // 有 style 时不再回退 PS 子名；且 "WideTallExtra" 不是精确匹配，不 contains。
  const withStyle = resolve(noPs, { fontStyle: 'WideShortExtra', fontPostScriptName: 'ProbeFace-WideShort', fontWeight: 650 });
  assert.equal(withStyle.source, 'default');
  const extraPS = resolve(noPs, { fontPostScriptName: 'ProbeFace-WideShortExtra', fontStyle: null, fontWeight: 650 });
  assert.equal(extraPS.source, 'default');
});

test('冲突 / 歧义 / 非默认与默认同页场景不猜，诊断明确', () => {
  const identity = inspectFontBytes(probeFont());
  // PS 与 style 指向不同实例：冲突。
  assert.throws(() => resolve(identity, {
    fontPostScriptName: 'ProbeFace-WideShort', fontStyle: 'Wide Tall', fontWeight: 650,
  }), (error) => error.code === 'FONT_INSTANCE_CONFLICT');
  // 两个同名 Twin 且 wght 相同：歧义。
  assert.throws(() => resolve(identity, { fontStyle: 'Twin', fontWeight: 650 }),
    (error) => error.code === 'FONT_INSTANCE_AMBIGUOUS');
});

test('多轴无命名默认按 fvar default + 合法源 weight；仅 wght 与静态保留既有 CSS', () => {
  const identity = inspectFontBytes(probeFont());
  const defaults = resolve(identity, { fontStyle: 'NotARealInstance', fontWeight: 650 });
  assert.equal(defaults.source, 'default');
  assert.deepEqual(defaults.axes, { wght: 650, XTRA: 50, YTLC: 500 });
  const onlyWght = inspectFontBytes(syntheticFont({
    axes: [{ tag: 'wght', min: 100, default: 400, max: 900 }],
    instances: [],
  }));
  const css = resolve(onlyWght, { fontStyle: 'Regular', fontWeight: 700 });
  assert.equal(css.applied, false);
  assert.equal(css.mode, 'css');
  assert.equal(css.css, '');
  const staticFont = inspectFontBytes(syntheticFont({ axes: null }));
  assert.equal(resolve(staticFont, { fontWeight: 400 }).applied, false);
});

test('资源摘要不一致 / 损坏 fvar / 非法轴坐标拒绝；轴顺序按 fvar 记录顺序输出', () => {
  const identity = inspectFontBytes(probeFont());
  assert.throws(() => resolve(identity, { fontStyle: 'Wide Tall', fontWeight: 650 }, { sha256: 'other' }),
    (error) => error.code === 'FONT_INSTANCE_RESOURCE_MISMATCH');
  const corrupt = { ...identity, fvarCorrupt: true };
  assert.throws(() => resolve(corrupt, { fontStyle: 'Wide Tall', fontWeight: 650 }),
    (error) => error.code === 'FONT_INSTANCE_INVALID');
  const reordered = inspectFontBytes(syntheticFont({
    axes: [
      { tag: 'YTLC', min: 100, default: 500, max: 1000 },
      { tag: 'wght', min: 100, default: 400, max: 900 },
      { tag: 'XTRA', min: 0, default: 50, max: 100 },
    ],
    nameRecords: PROBE_NAMES,
    instances: [{ subfamilyNameID: 200, postScriptNameID: 201, coords: [500, 650, 80] }],
  }));
  const out = resolve(reordered, { fontStyle: 'Wide Tall', fontWeight: 650 });
  assert.deepEqual(Object.keys(out.axes), ['YTLC', 'wght', 'XTRA']);
  assert.equal(out.axes.YTLC, 500);
  assert.equal(out.axes.wght, 650);
  assert.equal(out.axes.XTRA, 80);
  assert.equal(parseVariationSettings(out.variationSettings).YTLC, 500);
  assert.equal(sameVariationAxes({ wght: 650, XTRA: 80 }, { XTRA: 80, wght: 650 }), true);
  assert.equal(sameVariationAxes({ wght: 650, XTRA: 80 }, { wght: 650, XTRA: 81 }), false);
});


test('postscriptAliasesForResource：wght-only 可变字体只返回当前字重精确命中的实例别名', () => {
  const identity = inspectFontBytes(notoSerifWghtFont());
  const bold = postscriptAliasesForResource({ identity, weight: 700 });
  assert.ok(bold.includes('NotoSerifSC-Bold'));
  assert.ok(bold.includes('Noto-Serif-SC-Bold'));
  assert.ok(bold.includes(identity.postscript));
  assert.ok(bold.includes('Noto-Serif-SC'));
  assert.equal(bold.includes('Noto-Serif-SC-Regular'), false, '700 不得混入 400 命名实例 slug');
  assert.equal(bold.includes('NotoSerifSC-Black'), false, '700 不得混入 900 PS');
  assert.equal(bold.includes('Noto-Serif-SC-Black'), false, '700 不得混入 900 slug');
  assert.equal(bold.includes('NotoSerifSC-ExtraLight'), false, '700 不得混入 200 PS');
  assert.equal(bold.includes('Noto-Serif-SC-ExtraLight'), false, '700 不得混入 200 slug');

  const black = postscriptAliasesForResource({ identity, weight: 900 });
  assert.ok(black.includes('NotoSerifSC-Black'));
  assert.ok(black.includes('Noto-Serif-SC-Black'));
  assert.equal(black.includes('NotoSerifSC-Bold'), false);
  assert.equal(black.includes('Noto-Serif-SC-Bold'), false);
  assert.equal(black.includes('Noto-Serif-SC-Regular'), false);

  const nonNamed = postscriptAliasesForResource({ identity, weight: 550 });
  assert.deepEqual(nonNamed, [identity.postscript, 'Noto-Serif-SC']);
});

test('postscriptAliasesForResource：多轴只命中全轴匹配实例，排除同 wght 异轴实例', () => {
  const identity = inspectFontBytes(probeFont());
  const aliases = postscriptAliasesForResource({
    identity, weight: 650, axes: { wght: 650, XTRA: 80, YTLC: 500 },
  });
  assert.ok(aliases.includes('ProbeFace-WideTall'));
  assert.equal(aliases.includes('ProbeFace-WideShort'), false, '同 wght 异 YTLC 实例必须排除');
  assert.equal(aliases.includes('ProbeFace-Narrow'), false, '同 wght 异 XTRA 实例必须排除');
  assert.equal(aliases.includes('ProbeFace-TwinA'), false);
  const short = postscriptAliasesForResource({
    identity, weight: 650, axes: { wght: 650, XTRA: 80, YTLC: 320 },
  });
  assert.ok(short.includes('ProbeFace-WideShort'));
  assert.equal(short.includes('ProbeFace-WideTall'), false);
  assert.equal(short.includes('Probe-Face-Wide-Tall'), false);
});

test('postscriptAliasesForResource：静态字体只返回自身 PostScript，空身份返回空数组', () => {
  const staticIdentity = inspectFontBytes(syntheticFont({
    family: 'Static Face', axes: null, nameRecords: faceNames('Static Face', 'StaticFace-Regular'),
  }));
  assert.deepEqual(postscriptAliasesForResource({ identity: staticIdentity, weight: 700 }), ['StaticFace-Regular']);
  assert.deepEqual(postscriptAliasesForResource({ identity: null }), []);
  assert.deepEqual(postscriptAliasesForResource({}), []);
});

// ---------- 3. buildPage 接入：C1 字节读取、局部样式、trace ----------

const FIXTURE_PROBE = readFileSync(new URL('./fixtures/fonts/instance-probe.ttf', import.meta.url));
const FIXTURE_WRONG = readFileSync(new URL('./fixtures/fonts/instance-probe-wrong.ttf', import.meta.url));
// 两份夹具的独立核对 SHA-256（sha256sum 核对后写死，测试不拿生成值自证）。
const FIXTURE_FALLBACK = readFileSync(new URL('./fixtures/fonts/instance-probe-fallback.ttf', import.meta.url));
const PROBE_SHA = '577f1d808119ddd7891cc67fab5f4d6b2fbbc5162903401b46411ac0a423837e';
const WRONG_PROBE_SHA = '6d1cfa19e557dbce52e93d2d8274e8f8fc0cde4e86512ba1d3c8b46cce4c6d72';
const FALLBACK_SHA = '50299dbbe8b1e1475a88e129d3ab77e8dee27df691e42bd946a2163bd5e7baff';

function buildVariablePage() {
  assert.equal(createHash('sha256').update(FIXTURE_PROBE).digest('hex'), PROBE_SHA);
  assert.equal(createHash('sha256').update(FIXTURE_WRONG).digest('hex'), WRONG_PROBE_SHA);
  const sha = PROBE_SHA;
  const root = mkdtempSync(join(tmpdir(), 'onepage-font-instance-'));
  mkdirSync(join(root, 'css/font'), { recursive: true });
  writeFileSync(join(root, 'css/font', sha + '.ttf'), FIXTURE_PROBE);
  const frame = { x: 0, y: 0, w: 750, h: 1200 };
  const textNode = (id, style, y) => ({
    id, name: id, type: 'TEXT', role: 'copy', status: 'determined', scope: 'page', parentId: 'root', ancestorIds: ['root'],
    box: { x: 20, y, w: 400, h: 120 }, parentBox: { x: 20, y, w: 400, h: 120 }, pageBox: { x: 20, y, w: 400, h: 120 },
    renderBox: { x: 20, y, w: 50, h: 70 }, rotation: 0,
    text: { characters: 'A', fontFamily: 'Instance Probe', fontWeight: 400, fontSize: 100, lineHeight: 120, autoResize: 'WIDTH_AND_HEIGHT', ...style },
  });
  const inventory = {
    nodes: [
      { id: 'root', scope: 'page', type: 'FRAME', role: 'sec', name: 'sec/1', label: '1', parentId: null, ancestorIds: [],
        status: 'determined', box: frame, parentBox: frame, pageBox: frame },
      textNode('wide', { fontStyle: 'Wide', fontPostScriptName: 'InstanceProbe-Wide' }, 20),
      textNode('squat', { fontStyle: 'Squat', fontPostScriptName: 'InstanceProbe-Squat' }, 160),
      textNode('regular', { fontStyle: 'Regular', fontPostScriptName: 'InstanceProbe-Regular' }, 300),
    ],
    relations: [],
    fonts: { resources: { probe: { digest: 'sha256:' + sha, axes: { wght: { min: 100, max: 900 } } } } },
  };
  const snapshot = JSON.stringify(inventory);
  const built = buildPage({
    baseLanguage: 'cn', ends: ['pc'], pairing: {},
    inventories: { pc: inventory },
    manifest: {
      assets: [],
      fonts: [{ sha256: sha, path: 'css/font/' + sha + '.ttf', faces: ['Instance Probe/400'] }],
    },
    assetsRoot: root,
  });
  return { built, root, sha, snapshot, inventory };
}

test('buildPage 读 C1 字节一次并按 digest 校验：局部输出全轴 font-variation-settings、保留 font-weight 与 trace', () => {
  const { built, root, snapshot, inventory } = buildVariablePage();
  try {
    const css = built.files['css/styles.css'];
    assert.match(css, /font-variation-settings:"wght" 400, "XTRA" 100, "YTLC" 500/);
    assert.match(css, /font-variation-settings:"wght" 400, "XTRA" 100, "YTLC" 100/);
    assert.match(css, /font-variation-settings:"wght" 400, "XTRA" 50, "YTLC" 500/);
    assert.match(css, /font-weight:400/);
    const traces = built.trace.nodes.filter((row) => row.fontInstance);
    assert.equal(traces.length, 3);
    const wide = traces.find((row) => row.nodeId === 'wide').fontInstance;
    const squat = traces.find((row) => row.nodeId === 'squat').fontInstance;
    assert.deepEqual(wide.expectedAxes, { wght: 400, XTRA: 100, YTLC: 500 });
    assert.deepEqual(squat.expectedAxes, { wght: 400, XTRA: 100, YTLC: 100 });
    assert.equal(wide.expectedAxes.XTRA, squat.expectedAxes.XTRA);
    for (const row of traces) {
      assert.equal(row.fontInstance.firstAlias, 'type-' + PROBE_SHA.slice(0, 16));
      assert.match(row.fontInstance.firstAlias, /^type-[a-f0-9]{16}$/);
      assert.equal(row.fontInstance.postscript, 'InstanceProbe-Regular');
      assert.equal(row.fontInstance.family, 'Instance Probe');
      assert.equal(row.fontInstance.fontSize, 100);
      assert.deepEqual(row.fontInstance.renderBox, { w: 50, h: 70 });
      assert.equal(row.fontInstance.autoResize, 'WIDTH_AND_HEIGHT');
      assert.equal(row.fontInstance.autoWidth, true);
      assert.equal(row.fontInstance.singleLine, true);
    }
    assert.equal(JSON.stringify(inventory), snapshot, '源 inventory 不得被修改');
    assert.equal(JSON.stringify(built.files).includes(root), false, '不得泄漏资源路径');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('buildPage 无 assetsRoot 的合成旧调用保持兼容，不输出可变轴也不产生 trace.fontInstance', () => {
  const sha = 'a'.repeat(64);
  const frame = { x: 0, y: 0, w: 750, h: 1200 };
  const inventory = {
    nodes: [
      { id: 'root', scope: 'page', type: 'FRAME', role: 'sec', name: 'sec/1', label: '1', parentId: null, ancestorIds: [], status: 'determined', box: frame, parentBox: frame, pageBox: frame },
      { id: 'txt', name: 'txt', type: 'TEXT', role: 'copy', status: 'determined', scope: 'page', parentId: 'root', ancestorIds: ['root'],
        box: { x: 20, y: 20, w: 100, h: 50 }, parentBox: { x: 20, y: 20, w: 100, h: 50 }, pageBox: { x: 20, y: 20, w: 100, h: 50 }, renderBox: { x: 20, y: 20, w: 40, h: 40 },
        text: { characters: 'A', fontFamily: 'Fixture', fontWeight: 400, fontSize: 40, lineHeight: 48, fontStyle: 'Wide' } },
    ],
    relations: [],
  };
  const built = buildPage({
    baseLanguage: 'cn', ends: ['pc'], pairing: {},
    inventories: { pc: inventory },
    manifest: { assets: [], fonts: [{ sha256: sha, path: 'css/font/' + sha + '.woff2', faces: ['Fixture/400'] }] },
  });
  assert.doesNotMatch(built.files['css/styles.css'], /font-variation-settings/);
  assert.equal(built.trace.nodes.some((row) => row.fontInstance), false);
});

// ---------- 3b. 富文本 characterStyleOverrides 生效字体 ----------

function faceNames(family, ps) {
  return [
    { nameID: 1, value: family },
    { nameID: 2, value: 'Regular' },
    { nameID: 4, value: family + ' Regular' },
    { nameID: 6, value: ps },
  ];
}

function richPageBuild({ fonts, baseText, overrides = null, text = 'AB', extraTextNodes = [] }) {
  const root = mkdtempSync(join(tmpdir(), 'onepage-font-override-'));
  mkdirSync(join(root, 'css/font'), { recursive: true });
  const manifestFonts = [];
  const aliases = new Map();
  const resources = {};
  for (const font of fonts) {
    const sha = createHash('sha256').update(font.bytes).digest('hex');
    writeFileSync(join(root, 'css/font', sha + '.ttf'), font.bytes);
    const faces = font.faces ?? [font.face];
    manifestFonts.push({ sha256: sha, path: 'css/font/' + sha + '.ttf', faces });
    resources['res-' + sha.slice(0, 8)] = {
      digest: 'sha256:' + sha,
      axes: font.axes ?? { wght: { min: 100, default: 400, max: 900 } },
    };
    for (const face of faces) aliases.set(face, 'type-' + sha.slice(0, 16));
  }
  const frame = { x: 0, y: 0, w: 750, h: 1200 };
  const textNode = (id, y, styleOverride) => ({
    id, name: id, type: 'TEXT', role: 'copy', status: 'determined', scope: 'page', parentId: 'root', ancestorIds: ['root'],
    box: { x: 20, y, w: 400, h: 120 }, parentBox: { x: 20, y, w: 400, h: 120 }, pageBox: { x: 20, y, w: 400, h: 120 },
    renderBox: { x: 20, y, w: 50, h: 70 }, rotation: 0,
    text: {
      characters: text, fontFamily: baseText.fontFamily, fontWeight: baseText.fontWeight,
      fontStyle: baseText.fontStyle ?? null, fontPostScriptName: baseText.fontPostScriptName ?? null,
      fontSize: 100, lineHeight: 120, autoResize: 'WIDTH_AND_HEIGHT',
      ...(styleOverride ? { characterStyleOverrides: styleOverride.overrides, styleOverrideTable: styleOverride.table } : {}),
    },
  });
  const nodes = [
    { id: 'root', scope: 'page', type: 'FRAME', role: 'sec', name: 'sec/1', label: '1', parentId: null, ancestorIds: [],
      status: 'determined', box: frame, parentBox: frame, pageBox: frame },
    textNode('txt', 20, overrides),
    ...extraTextNodes.map((entry, index) => textNode(entry.id, 160 + index * 140, entry.overrides)),
  ];
  const inventory = { nodes, relations: [], fonts: { resources } };
  const snapshot = JSON.stringify(inventory);
  const built = buildPage({
    baseLanguage: 'cn', ends: ['pc'], pairing: {},
    inventories: { pc: inventory },
    manifest: { assets: [], fonts: manifestFonts },
    assetsRoot: root,
  });
  return { built, root, aliases, snapshot, inventory };
}

function nodeRule(css, domId) {
  const match = new RegExp('\\.' + domId + '\\{[^}]*\\}').exec(css);
  assert.ok(match, '找不到节点规则：' + domId);
  return match[0];
}

test('富文本全段 override 到静态或仅 wght 字体：不触发父多轴命名 600 冲突，无父轴且 face 正确', () => {
  const parent = syntheticFont({
    family: 'Parent Face',
    axes: PROBE_AXES,
    nameRecords: faceNames('Parent Face', 'ParentFace-Regular'),
    instances: [{ subfamilyNameID: 2, postScriptNameID: 6, coords: [600, 50, 500] }],
  });
  const staticFace = syntheticFont({
    family: 'Static Face', axes: null, nameRecords: faceNames('Static Face', 'StaticFace-Regular'),
  });
  const onlyWeight = syntheticFont({
    family: 'Only Wght', axes: [{ tag: 'wght', min: 100, default: 400, max: 900 }],
    nameRecords: faceNames('Only Wght', 'OnlyWght-Regular'), instances: [],
  });
  for (const overrideFont of [
    { family: 'Static Face', face: 'Static Face/400', bytes: staticFace },
    { family: 'Only Wght', face: 'Only Wght/400', bytes: onlyWeight },
  ]) {
    const fonts = [
      { face: 'Parent Face/400', bytes: parent },
      { face: overrideFont.face, bytes: overrideFont.bytes },
    ];
    const { built, root, aliases, snapshot, inventory } = richPageBuild({
      fonts,
      baseText: { fontFamily: 'Parent Face', fontWeight: 400, fontStyle: 'Regular', fontPostScriptName: 'ParentFace-Regular' },
      overrides: { overrides: [1, 1], table: { 1: { fontFamily: overrideFont.family, fontWeight: 400 } } },
    });
    try {
      const trace = built.trace.nodes.find((row) => row.nodeId === 'txt');
      const rule = nodeRule(built.files['css/styles.css'], trace.domId);
      const overrideAlias = aliases.get(overrideFont.face);
      assert.match(rule, new RegExp('font-family:var\\(--' + overrideAlias + '\\)'));
      assert.equal(rule.includes(aliases.get('Parent Face/400')), false, '不得绑定父多轴字体 face');
      assert.equal(rule.includes('font-variation-settings'), false, '静态/仅 wght 覆盖字体不得输出父轴样式');
      assert.equal(trace.fontInstance, undefined);
      assert.equal(JSON.stringify(inventory), snapshot, '不得修改源 inventory');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test('富文本全段 override 到多轴字体：按实际生效 family/weight/style/PS 解析，换族不继承旧 PS/style', () => {
  const base = syntheticFont({
    family: 'Base Face', axes: null, nameRecords: faceNames('Base Face', 'BaseFace-Wide'),
  });
  const fonts = [
    { face: 'Base Face/400', bytes: base },
    { face: 'Instance Probe/400', bytes: FIXTURE_PROBE },
  ];
  const { built, root, aliases, snapshot, inventory } = richPageBuild({
    fonts,
    baseText: { fontFamily: 'Base Face', fontWeight: 400, fontStyle: 'Wide', fontPostScriptName: 'BaseFace-Wide' },
    overrides: {
      overrides: [1, 1],
      table: { 1: { fontFamily: 'Instance Probe', fontWeight: 400, fontStyle: 'Wide', fontPostScriptName: 'InstanceProbe-Wide' } },
    },
    extraTextNodes: [{
      id: 'txt-fallback-default',
      overrides: {
        overrides: [1, 1],
        // 只换族/重，不写 style/PS：不得继承父级 Wide PS/style 而误选 Wide 命名实例。
        table: { 1: { fontFamily: 'Instance Probe', fontWeight: 400 } },
      },
    }],
  });
  try {
    const probeAlias = 'type-' + PROBE_SHA.slice(0, 16);
    assert.equal(aliases.get('Instance Probe/400'), probeAlias);
    const wideTrace = built.trace.nodes.find((row) => row.nodeId === 'txt');
    const wideRule = nodeRule(built.files['css/styles.css'], wideTrace.domId);
    assert.match(wideRule, new RegExp('font-family:var\\(--' + probeAlias + '\\)'));
    assert.match(wideRule, /font-variation-settings:"wght" 400, "XTRA" 100, "YTLC" 500/);
    assert.deepEqual(wideTrace.fontInstance.expectedAxes, { wght: 400, XTRA: 100, YTLC: 500 });
    assert.equal(wideTrace.fontInstance.firstAlias, probeAlias);
    assert.equal(wideTrace.fontInstance.effectiveFont.family, 'Instance Probe');
    assert.equal(wideTrace.fontInstance.effectiveFont.style, 'Wide');
    assert.equal(wideTrace.fontInstance.effectiveFont.source, 'override');

    const defaultTrace = built.trace.nodes.find((row) => row.nodeId === 'txt-fallback-default');
    const defaultRule = nodeRule(built.files['css/styles.css'], defaultTrace.domId);
    assert.match(defaultRule, /font-variation-settings:"wght" 400, "XTRA" 50, "YTLC" 500/);
    assert.deepEqual(defaultTrace.fontInstance.expectedAxes, { wght: 400, XTRA: 50, YTLC: 500 });
    assert.equal(defaultTrace.fontInstance.effectiveFont.style, null);
    assert.equal(defaultTrace.fontInstance.effectiveFont.postScriptName, null);
    assert.equal(JSON.stringify(inventory), snapshot, '不得修改源 inventory');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('反例：父级生效冲突仍拦；混合/部分覆盖不得用首字符 override 套整段绕过', () => {
  const parent = syntheticFont({
    family: 'Parent Face',
    axes: PROBE_AXES,
    nameRecords: faceNames('Parent Face', 'ParentFace-Regular'),
    instances: [{ subfamilyNameID: 2, postScriptNameID: 6, coords: [600, 50, 500] }],
  });
  const staticFace = syntheticFont({
    family: 'Static Face', axes: null, nameRecords: faceNames('Static Face', 'StaticFace-Regular'),
  });
  const fonts = [
    { face: 'Parent Face/400', bytes: parent },
    { face: 'Static Face/400', bytes: staticFace },
  ];
  const baseText = { fontFamily: 'Parent Face', fontWeight: 400, fontStyle: 'Regular', fontPostScriptName: 'ParentFace-Regular' };

  // 无覆盖：父级多轴样式实际生效，命名 Regular 是 wght=600，与源 400 冲突仍必须拦。
  let created;
  assert.throws(() => {
    created = richPageBuild({ fonts, baseText });
    return created.built;
  }, (error) => error.code === 'FONT_INSTANCE_WEIGHT_MISMATCH');
  if (created?.root) rmSync(created.root, { recursive: true, force: true });

  // 部分覆盖：首字符是静态 override，第二字符仍走父级冲突字体；混合态不得整体套首字符。
  created = undefined;
  assert.throws(() => {
    created = richPageBuild({
      fonts, baseText,
      overrides: { overrides: [1, 0], table: { 1: { fontFamily: 'Static Face', fontWeight: 400 } } },
    });
    return created.built;
  }, (error) => error.code === 'FONT_INSTANCE_WEIGHT_MISMATCH');
  if (created?.root) rmSync(created.root, { recursive: true, force: true });

  // 覆盖字体本身冲突：父级无冲突，但全段 override 到一个命名 Regular=600 的多轴字体，
  // 生效字重 Regular400 与命名实例 600 不一致仍必须失败，不能因走覆盖分支放宽。
  const baseStatic = syntheticFont({
    family: 'Base Face', axes: null, nameRecords: faceNames('Base Face', 'BaseFace-Regular'),
  });
  const conflictingOverride = syntheticFont({
    family: 'Named Six Override',
    axes: PROBE_AXES,
    nameRecords: faceNames('Named Six Override', 'NamedSixOverride-Regular'),
    instances: [{ subfamilyNameID: 2, postScriptNameID: 6, coords: [600, 50, 500] }],
  });
  created = undefined;
  assert.throws(() => {
    created = richPageBuild({
      fonts: [
        { face: 'Base Face/400', bytes: baseStatic },
        { face: 'Named Six Override/400', bytes: conflictingOverride },
      ],
      baseText: { fontFamily: 'Base Face', fontWeight: 400, fontStyle: 'Regular', fontPostScriptName: 'BaseFace-Regular' },
      overrides: { overrides: [1, 1], table: { 1: {
        fontFamily: 'Named Six Override', fontWeight: 400, fontStyle: 'Regular', fontPostScriptName: 'NamedSixOverride-Regular',
      } } },
    });
    return created.built;
  }, (error) => error.code === 'FONT_INSTANCE_WEIGHT_MISMATCH');
  if (created?.root) rmSync(created.root, { recursive: true, force: true });

  // 混合覆盖：父级静态无冲突，只有第一个字符 override 到冲突多轴字体，第二字符留在父级；
  // 不得因回退父级显示而忽略已生效 override 自身的冲突（必须按错误码拦）。
  created = undefined;
  assert.throws(() => {
    created = richPageBuild({
      fonts: [
        { face: 'Base Face/400', bytes: baseStatic },
        { face: 'Named Six Override/400', bytes: conflictingOverride },
      ],
      baseText: { fontFamily: 'Base Face', fontWeight: 400, fontStyle: 'Regular', fontPostScriptName: 'BaseFace-Regular' },
      overrides: { overrides: [1, 0], table: { 1: {
        fontFamily: 'Named Six Override', fontWeight: 400, fontStyle: 'Regular', fontPostScriptName: 'NamedSixOverride-Regular',
      } } },
    });
    return created.built;
  }, (error) => error.code === 'FONT_INSTANCE_WEIGHT_MISMATCH');
  if (created?.root) rmSync(created.root, { recursive: true, force: true });
});

test('父级多轴仅登记 /900：全段 override 按目标静态/仅 wght 与多轴 Bold900 各自 fvar 合法解析，同族 Regular400 对命名600 仍报错', () => {
  const parent = syntheticFont({
    family: 'Parent Face',
    axes: PROBE_AXES,
    nameRecords: faceNames('Parent Face', 'ParentFace-Regular'),
    instances: [{ subfamilyNameID: 2, postScriptNameID: 6, coords: [600, 50, 500] }],
  });
  const onlyWeight = syntheticFont({
    family: 'Only Wght',
    axes: [{ tag: 'wght', min: 100, default: 400, max: 900 }],
    nameRecords: [
      { nameID: 1, value: 'Only Wght' },
      { nameID: 2, value: 'Regular' },
      { nameID: 4, value: 'Only Wght Regular' },
      { nameID: 6, value: 'OnlyWght-Regular' },
    ],
    instances: [{ subfamilyNameID: 2, postScriptNameID: 6, coords: [400] }],
  });
  const legal = syntheticFont({
    family: 'Legal Face',
    axes: PROBE_AXES,
    nameRecords: [
      { nameID: 1, value: 'Legal Face' },
      { nameID: 2, value: 'Regular' },
      { nameID: 4, value: 'Legal Face Regular' },
      { nameID: 6, value: 'LegalFace-Regular' },
      { nameID: 20, value: 'Bold' },
      { nameID: 21, value: 'LegalFace-Bold' },
    ],
    instances: [
      { subfamilyNameID: 2, postScriptNameID: 6, coords: [400, 50, 500] },
      { subfamilyNameID: 20, postScriptNameID: 21, coords: [900, 80, 500] },
    ],
  });
  const sixHundred = syntheticFont({
    family: 'Six Hundred Face',
    axes: PROBE_AXES,
    nameRecords: faceNames('Six Hundred Face', 'SixHundredFace-Regular'),
    instances: [{ subfamilyNameID: 2, postScriptNameID: 6, coords: [600, 50, 500] }],
  });
  const fonts = [
    { faces: ['Parent Face/900'], bytes: parent },
    { faces: ['Only Wght/400', 'Only Wght/700'], bytes: onlyWeight },
    { faces: ['Legal Face/400', 'Legal Face/900'], bytes: legal },
    { faces: ['Six Hundred Face/600'], bytes: sixHundred },
  ];
  const baseText = { fontFamily: 'Parent Face', fontWeight: 400, fontStyle: 'Regular', fontPostScriptName: 'ParentFace-Regular' };
  const { built, root: builtRoot, aliases } = richPageBuild({
    fonts,
    baseText,
    overrides: { overrides: [1, 1], table: { 1: { fontFamily: 'Only Wght', fontWeight: 400 } } },
    extraTextNodes: [
      { id: 'txt-only-bold700', overrides: { overrides: [1, 1], table: { 1: { fontFamily: 'Only Wght', fontWeight: 700 } } } },
      { id: 'txt-legal-regular400', overrides: { overrides: [1, 1], table: { 1: {
        fontFamily: 'Legal Face', fontWeight: 400, fontStyle: 'Regular', fontPostScriptName: 'LegalFace-Regular',
      } } } },
      { id: 'txt-legal-bold900', overrides: { overrides: [1, 1], table: { 1: {
        fontFamily: 'Legal Face', fontWeight: 900, fontStyle: 'Bold', fontPostScriptName: 'LegalFace-Bold',
      } } } },
      { id: 'txt-six600', overrides: { overrides: [1, 1], table: { 1: {
        fontFamily: 'Six Hundred Face', fontWeight: 600, fontStyle: 'Regular', fontPostScriptName: 'SixHundredFace-Regular',
      } } } },
    ],
  });
  try {
    const css = built.files['css/styles.css'];
    const onlyAlias = aliases.get('Only Wght/400');
    const legalAlias = aliases.get('Legal Face/400');
    const sixAlias = aliases.get('Six Hundred Face/600');
    const parentAlias = aliases.get('Parent Face/900');
    assert.equal(aliases.get('Only Wght/700'), onlyAlias);
    assert.equal(aliases.get('Legal Face/900'), legalAlias);

    const regularTrace = built.trace.nodes.find((row) => row.nodeId === 'txt');
    const regularRule = nodeRule(css, regularTrace.domId);
    assert.match(regularRule, new RegExp('font-family:var\\(--' + onlyAlias + '\\)'));
    assert.match(regularRule, /font-weight:400/);
    assert.equal(regularRule.includes(parentAlias), false);
    assert.equal(regularRule.includes('font-variation-settings'), false);
    assert.equal(regularTrace.fontInstance, undefined);

    const bold700Rule = nodeRule(css, built.trace.nodes.find((row) => row.nodeId === 'txt-only-bold700').domId);
    assert.match(bold700Rule, new RegExp('font-family:var\\(--' + onlyAlias + '\\)'));
    assert.match(bold700Rule, /font-weight:700/);
    assert.equal(bold700Rule.includes(parentAlias), false);
    assert.equal(bold700Rule.includes('font-variation-settings'), false);

    const legalRegular = built.trace.nodes.find((row) => row.nodeId === 'txt-legal-regular400');
    const legalRegularRule = nodeRule(css, legalRegular.domId);
    assert.match(legalRegularRule, new RegExp('font-family:var\\(--' + legalAlias + '\\)'));
    assert.match(legalRegularRule, /font-variation-settings:"wght" 400, "XTRA" 50, "YTLC" 500/);
    assert.deepEqual(legalRegular.fontInstance.expectedAxes, { wght: 400, XTRA: 50, YTLC: 500 });

    const legalBold = built.trace.nodes.find((row) => row.nodeId === 'txt-legal-bold900');
    const legalBoldRule = nodeRule(css, legalBold.domId);
    assert.match(legalBoldRule, new RegExp('font-family:var\\(--' + legalAlias + '\\)'));
    assert.match(legalBoldRule, /font-variation-settings:"wght" 900, "XTRA" 80, "YTLC" 500/);
    assert.deepEqual(legalBold.fontInstance.expectedAxes, { wght: 900, XTRA: 80, YTLC: 500 });
    assert.equal(legalBold.fontInstance.effectiveFont.weight, 900);
    assert.equal(legalBold.fontInstance.effectiveFont.style, 'Bold');

    const six = built.trace.nodes.find((row) => row.nodeId === 'txt-six600');
    const sixRule = nodeRule(css, six.domId);
    assert.match(sixRule, new RegExp('font-family:var\\(--' + sixAlias + '\\)'));
    assert.match(sixRule, /font-variation-settings:"wght" 600, "XTRA" 50, "YTLC" 500/);
    assert.deepEqual(six.fontInstance.expectedAxes, { wght: 600, XTRA: 50, YTLC: 500 });
  } finally {
    rmSync(builtRoot, { recursive: true, force: true });
  }

  // 父级多轴资源仅登记 /900 时，真实生效的同族 Regular400 对命名 Regular600 仍必须报错。
  let failed;
  assert.throws(() => {
    failed = richPageBuild({ fonts: [{ faces: ['Parent Face/900'], bytes: parent }], baseText });
    return failed.built;
  }, (error) => error.code === 'FONT_INSTANCE_WEIGHT_MISMATCH');
  if (failed?.root) rmSync(failed.root, { recursive: true, force: true });
});

test('富文本非 BMP A😀B：按 overrides.length 区分 UTF-16 与码点数组，尾字符冲突两种长度都不漏', () => {
  // 仅改 PS 的 override 不沿用冲突旧 style。
  const onlyPs = effectiveTextFont({
    characters: 'AB', fontFamily: 'Parent Face', fontWeight: 400,
    fontStyle: 'Regular', fontPostScriptName: 'ParentFace-Regular',
    characterStyleOverrides: [1, 1],
    styleOverrideTable: { 1: { fontPostScriptName: 'ParentFace-Other' } },
  });
  assert.equal(onlyPs.uniform, true);
  assert.equal(onlyPs.style, null, '仅改 PS 必须丢掉旧 style');
  assert.equal(onlyPs.postScriptName, 'ParentFace-Other');

  const parent = syntheticFont({
    family: 'Parent Face',
    axes: PROBE_AXES,
    nameRecords: faceNames('Parent Face', 'ParentFace-Regular'),
    instances: [{ subfamilyNameID: 2, postScriptNameID: 6, coords: [600, 50, 500] }],
  });
  const staticFace = syntheticFont({
    family: 'Static Face', axes: null, nameRecords: faceNames('Static Face', 'StaticFace-Regular'),
  });
  const fonts = [
    { face: 'Parent Face/400', bytes: parent },
    { face: 'Static Face/400', bytes: staticFace },
  ];
  const baseText = { fontFamily: 'Parent Face', fontWeight: 400, fontStyle: 'Regular', fontPostScriptName: 'ParentFace-Regular' };

  // 仅改 PS：父命名 Regular=600 与旧 style 冲突，但 PS 覆盖后不继承旧 style => 合法通过。
  const onlyPsBuild = richPageBuild({
    fonts, baseText,
    overrides: { overrides: [1, 1], table: { 1: { fontPostScriptName: 'ParentFace-Other' } } },
  });
  try {
    assert.match(nodeRule(onlyPsBuild.built.files['css/styles.css'], onlyPsBuild.built.trace.nodes.find((row) => row.nodeId === 'txt').domId),
      /font-family:var\(--type-/);
  } finally {
    rmSync(onlyPsBuild.root, { recursive: true, force: true });
  }

  const text = 'A😀B';
  assert.equal(text.length, 4);
  assert.equal([...text].length, 3);
  for (const overrides of [[1, 1, 1, 1], [1, 1, 1]]) {
    const outcome = richPageBuild({
      fonts, baseText, text,
      overrides: { overrides, table: { 1: { fontFamily: 'Static Face', fontWeight: 400 } } },
    });
    try {
      const trace = outcome.built.trace.nodes.find((row) => row.nodeId === 'txt');
      assert.match(nodeRule(outcome.built.files['css/styles.css'], trace.domId),
        new RegExp('font-family:var\\(--' + outcome.aliases.get('Static Face/400') + '\\)'));
    } finally {
      rmSync(outcome.root, { recursive: true, force: true });
    }
  }
  // 尾字符 B 仍留父级冲突：UTF-16 长度 4 与码点长度 3 两种数组都必须拦住，不能读错下标漏掉尾字符。
  for (const overrides of [[1, 1, 1, 0], [1, 1, 0]]) {
    let failed;
    assert.throws(() => {
      failed = richPageBuild({
        fonts, baseText, text,
        overrides: { overrides, table: { 1: { fontFamily: 'Static Face', fontWeight: 400 } } },
      });
      return failed.built;
    }, (error) => error.code === 'FONT_INSTANCE_WEIGHT_MISMATCH');
    if (failed?.root) rmSync(failed.root, { recursive: true, force: true });
  }
});

// ---------- 3c. E 多语言目标字体轴投影 ----------

function prepareLocaleFixture({
  baseBytes, targetBytes, baseFamily = 'Instance Probe', basePS = 'InstanceProbe-Wide', baseStyle = 'Wide',
  translation = 'A', missingTranslation = false, fallbackBytes = null, omitTargetPayload = false,
  weight = 400, targetFormat = 'ttf',
}) {
  const baseSha = createHash('sha256').update(baseBytes).digest('hex');
  const targetSha = createHash('sha256').update(targetBytes).digest('hex');
  const fallbackSha = fallbackBytes ? createHash('sha256').update(fallbackBytes).digest('hex') : null;
  const resource = (path, sha, axes, format = 'ttf') => ({
    path, sha256: sha, format, source: 'test', license: 'OFL',
    licenseReview: { status: 'confirmed', evidence: 'fixture' }, weights: [weight],
    ...(axes ? { axes: { wght: axes } } : {}),
  });
  const node = {
    id: 't1', name: 't1', type: 'TEXT', role: 'copy', status: 'determined', scope: 'page', parentId: 'sec', ancestorIds: ['sec'],
    box: { x: 0, y: 0, w: 400, h: 100 }, parentBox: { x: 0, y: 0, w: 400, h: 100 }, pageBox: { x: 0, y: 0, w: 400, h: 100 },
    renderBox: { x: 0, y: 0, w: 50, h: 70 }, rotation: 0,
    text: {
      characters: 'A', fontFamily: baseFamily, fontWeight: weight, fontStyle: baseStyle, fontPostScriptName: basePS,
      fontSize: 100, lineHeight: 120, autoResize: 'WIDTH_AND_HEIGHT',
    },
  };
  const fonts = {
    faces: [{
      key: baseFamily + '/' + weight,
      locations: [{ end: 'pc', nodeId: 't1' }],
      langs: { cn: { resource: 'base', digest: baseSha }, en: { resource: 'target', digest: targetSha } },
      ...(fallbackBytes ? { substitution: { reason: '合成补字测试', fallbacks: ['fallback'] } } : {}),
    },
    ...(weight !== 400 ? [{
      key: baseFamily + '/400', locations: [],
      langs: { en: { resource: 'target', digest: targetSha } },
    }] : [])],
    resources: {
      base: resource('resources/fonts/base.ttf', baseSha, { min: 100, max: 900 }),
      target: resource('resources/fonts/target.ttf', targetSha, { min: 100, max: 900 }, targetFormat),
      ...(fallbackBytes ? { fallback: resource('resources/fonts/fallback.ttf', fallbackSha) } : {}),
    },
  };
  const b3 = {
    payloads: new Map([
      [PACK_FILES.fonts, JSON.stringify(fonts)],
      [PACK_FILES.translations, JSON.stringify({
        matched: [{ end: 'pc', nodeId: 't1', characters: 'A', byLang: missingTranslation ? {} : { en: translation } }], pending: [],
      })],
      [PACK_FILES.assets, JSON.stringify({ assets: [], retained: [] })],
      [endFile('pc'), JSON.stringify({ inventory: { nodes: [node], relations: [], attachments: {} } })],
      ['resources/fonts/base.ttf', baseBytes],
      ...(omitTargetPayload ? [] : [['resources/fonts/target.ttf', targetBytes]]),
      ...(fallbackBytes ? [['resources/fonts/fallback.ttf', fallbackBytes]] : []),
    ]),
  };
  const meta = {
    ends: ['pc'], baseLanguage: 'cn',
    nodes: [{ end: 'pc', nodeId: 't1', domId: 'copy-a', role: 'copy', module: 'sec', text: 'A',
      ancestors: ['sec'], designBox: { x: 0, y: 0, w: 400, h: 100 } }],
  };
  const locale = prepareLocale({
    b3, meta, lang: 'en', runtimeSource: "const m={en:['A','A']};", originalCss: '', scopeLanguages: ['cn', 'en'],
  });
  return { locale, meta };
}

test('E 基础多轴 → 译文静态：目标 CSS 清基础语残留；投影移除基础语 fontInstance 并更新译文', () => {
  const { locale, meta } = prepareLocaleFixture({
    baseBytes: FIXTURE_PROBE, targetBytes: FIXTURE_FALLBACK, translation: '字',
  });
  const row = locale.rows.find((item) => item.id === 'copy-a');
  assert.equal(row.text, '字');
  assert.equal(row.targetFont.styleApplied, false);
  assert.equal(row.targetFont.expectedAxes, null);
  const rule = [...locale.rules].find((item) => item.startsWith(localeSelector('en', 'copy-a') + '{'));
  assert.ok(rule, '应生成目标 locale 字体规则');
  assert.match(rule, /font-variation-settings:normal;/);
  assert.equal(rule.includes('font-variation-settings:"'), false, '静态目标不得沿用基础语轴');

  const baseMeta = { ...meta, nodes: [{ ...meta.nodes[0], fontInstance: {
    expectedAxes: { wght: 400, XTRA: 100, YTLC: 500 }, firstAlias: 'base-alias',
    postscript: 'InstanceProbe-Wide', family: 'Instance Probe', fontSize: 100,
  } }] };
  const projected = projectLocaleMeta(baseMeta, locale);
  assert.equal(projected.nodes[0].text, '字');
  assert.equal(projected.nodes[0].fontInstance, undefined, '译文静态不得保留基础语多轴 trace');

  assert.throws(() => judgeLocaleFontRow(row, {
    computedFontFamily: row.targetFont.alias + ',sans-serif',
    computedVariation: '"wght" 400, "XTRA" 100, "YTLC" 500',
  }), /未清除基础语多轴残留/);
  assert.equal(judgeLocaleFontRow(row, {
    computedFontFamily: row.targetFont.alias + ',sans-serif', computedVariation: 'normal',
  }).ok, true);
});

test('E wght-only 目标（Noto Serif SC 700）：expectedWeight 与按字重精确 aliases 输出，judge 放行正确字重拦截错误字重', () => {
  const targetBytes = notoSerifWghtFont();
  const { locale } = prepareLocaleFixture({
    baseBytes: FIXTURE_PROBE, targetBytes, translation: 'A', weight: 700,
  });
  const row = locale.rows.find((item) => item.id === 'copy-a');
  assert.equal(row.targetFont.expectedWeight, 700);
  assert.equal(row.targetFont.styleApplied, false);
  assert.ok(row.targetFont.postscriptAliases.includes('NotoSerifSC-Bold'));
  assert.ok(row.targetFont.postscriptAliases.includes('Noto-Serif-SC-Bold'));
  assert.equal(row.targetFont.postscriptAliases.includes('Noto-Serif-SC-Regular'), false);
  assert.equal(row.targetFont.postscriptAliases.includes('NotoSerifSC-Black'), false);

  assert.equal(judgeLocaleFontRow(row, {
    computedFontFamily: row.targetFont.alias + ',sans-serif',
    computedVariation: 'normal',
    computedFontWeight: 700,
  }).ok, true);
  assert.throws(() => judgeLocaleFontRow(row, {
    computedFontFamily: row.targetFont.alias + ',sans-serif',
    computedVariation: 'normal',
    computedFontWeight: 400,
  }), /外语目标字体字重与预期不符/);
});

test('E 译文不同多轴：按目标资源重新解析输出目标轴并投影目标身份/轴 trace；错轴回归拦截', () => {
  const targetBytes = syntheticFont({
    family: 'Target Face',
    axes: PROBE_AXES,
    nameRecords: [
      { nameID: 1, value: 'Target Face' },
      { nameID: 2, value: 'Regular' },
      { nameID: 4, value: 'Target Face Regular' },
      { nameID: 6, value: 'TargetFace-Regular' },
      { nameID: 200, value: 'Wide' },
      { nameID: 201, value: 'TargetFace-Wide' },
      { nameID: 202, value: 'Other' },
      { nameID: 203, value: 'TargetFace-Other' },
    ],
    instances: [
      { subfamilyNameID: 200, postScriptNameID: 201, coords: [400, 80, 300] },
      { subfamilyNameID: 202, postScriptNameID: 203, coords: [400, 20, 800] },
    ],
  });
  const { locale, meta } = prepareLocaleFixture({
    baseBytes: FIXTURE_PROBE, targetBytes, translation: 'A',
    // 源族不同且源 PS 恰好指向目标另一命名实例：若带源 PS 会错选 Other(20/800)，
    // 必须因异族丢掉源 PS 而按 style Wide 选中 Wide(80/300)。
    baseStyle: 'Wide', basePS: 'TargetFace-Other',
  });
  const row = locale.rows.find((item) => item.id === 'copy-a');
  assert.equal(row.targetFont.styleApplied, true);
  assert.deepEqual(row.targetFont.expectedAxes, { wght: 400, XTRA: 80, YTLC: 300 });
  const rule = [...locale.rules].find((item) => item.startsWith(localeSelector('en', 'copy-a') + '{'));
  assert.match(rule, /font-variation-settings:"wght" 400, "XTRA" 80, "YTLC" 300/);

  const baseMeta = { ...meta, nodes: [{ ...meta.nodes[0], fontInstance: {
    expectedAxes: { wght: 400, XTRA: 100, YTLC: 500 }, firstAlias: 'base-alias',
    postscript: 'InstanceProbe-Wide', family: 'Instance Probe', fontSize: 100,
  } }] };
  const projected = projectLocaleMeta(baseMeta, locale);
  const info = projected.nodes[0].fontInstance;
  assert.ok(info, '目标多轴必须生成目标 fontInstance trace');
  assert.deepEqual(info.expectedAxes, { wght: 400, XTRA: 80, YTLC: 300 });
  assert.equal(info.firstAlias, row.targetFont.alias);
  assert.equal(info.postscript, 'TargetFace-Regular');
  assert.equal(info.family, 'Target Face');
  assert.equal(info.projectedTranslation, true);
  assert.equal(info.expectedSampleOnly, true);
  assert.equal(info.renderBox, null);
  assert.equal(info.resources[0].alias, row.targetFont.alias);
  assert.deepEqual(info.resources[0].coveredChars, ['A']);

  assert.equal(judgeLocaleFontRow(row, {
    computedFontFamily: row.targetFont.alias + ',sans-serif',
    computedVariation: '"wght" 400, "XTRA" 80, "YTLC" 300',
  }).ok, true);
  assert.throws(() => judgeLocaleFontRow(row, {
    computedFontFamily: row.targetFont.alias + ',sans-serif',
    computedVariation: '"wght" 400, "XTRA" 100, "YTLC" 500',
  }), /外语目标多轴 computed 轴与预期不符/);
});

test('E 未翻译保留实际显示字体与缺失处置；合法缺字按 face 补位栈输出有序 CSS/资源覆盖', () => {
  const untranslated = prepareLocaleFixture({
    baseBytes: FIXTURE_PROBE, targetBytes: FIXTURE_FALLBACK, missingTranslation: true,
  });
  const row = untranslated.locale.rows.find((item) => item.id === 'copy-a');
  assert.equal(row.text, '—');
  assert.equal(row.untranslated, true);
  assert.equal(untranslated.locale.lists.missingTranslations.some((item) => item.id === 'copy-a'), true);
  assert.equal(row.targetFont.family, 'Fallback Probe');
  assert.equal(row.targetFont.postscript, 'FallbackProbe-Regular');
  const rule = [...untranslated.locale.rules].find((item) => item.startsWith(localeSelector('en', 'copy-a') + '{'));
  assert.match(rule, new RegExp('font-family:' + row.targetFont.alias + ',sans-serif'));
  assert.match(rule, /font-variation-settings:normal;/);
  assert.deepEqual(row.targetFont.resources[0].coveredChars, []);

  const fallback = prepareLocaleFixture({
    baseBytes: FIXTURE_PROBE, targetBytes: FIXTURE_PROBE, fallbackBytes: FIXTURE_FALLBACK,
    translation: 'A字', baseStyle: 'Wide', basePS: 'InstanceProbe-Wide',
  });
  const fallbackRow = fallback.locale.rows.find((item) => item.id === 'copy-a');
  assert.equal(fallbackRow.text, 'A字');
  assert.equal(fallbackRow.untranslated, false);
  assert.equal(fallbackRow.targetFont.resources.length, 2);
  assert.deepEqual(fallbackRow.targetFont.resources[0].coveredChars, ['A']);
  assert.deepEqual(fallbackRow.targetFont.resources[1].coveredChars, ['A', '字']);
  const fallbackRule = [...fallback.locale.rules].find((item) => item.startsWith(localeSelector('en', 'copy-a') + '{'));
  assert.match(fallbackRule, new RegExp([
    'font-family:' + fallbackRow.targetFont.resources[0].alias + ',' + fallbackRow.targetFont.resources[1].alias + ',sans-serif',
  ].join('').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  const projected = projectLocaleMeta(fallback.meta, fallback.locale);
  assert.equal(projected.nodes[0].text, 'A字');
  assert.equal(projected.nodes[0].fontInstance.resources.length, 2);
  assert.equal(projected.nodes[0].fontInstance.resources[0].alias, fallbackRow.targetFont.resources[0].alias);
  assert.equal(projected.nodes[0].fontInstance.resources[1].alias, fallbackRow.targetFont.resources[1].alias);
});

test('E 目标覆盖自身冲突在真实 prepareLocale 即按 FONT_INSTANCE_WEIGHT_MISMATCH 拦截', () => {
  const conflicting = syntheticFont({
    family: 'Target Conflict',
    axes: PROBE_AXES,
    nameRecords: faceNames('Target Conflict', 'TargetConflict-Regular'),
    instances: [{ subfamilyNameID: 2, postScriptNameID: 6, coords: [600, 50, 500] }],
  });
  assert.throws(() => prepareLocaleFixture({
    baseBytes: FIXTURE_PROBE, targetBytes: conflicting,
    baseStyle: 'Regular', basePS: 'InstanceProbe-Regular', translation: 'A',
  }), (error) => error.code === 'FONT_INSTANCE_WEIGHT_MISMATCH');
});

function materializeLocalePage(root, locale, { cssOverride = '', text = null, overlayId = null } = {}) {
  for (const [path, data] of locale.files) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), data);
  }
  writeFileSync(join(root, 'css/locales.css'), [...locale.rules].join('\n') + '\n' + cssOverride);
  const row = locale.rows.find((item) => item.id === 'copy-a');
  const shown = text ?? row.text;
  const escaped = String(shown).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const copy = '<p id="copy-a"' + (row.untranslated ? ' data-untranslated' : '') + '>' + escaped + '</p>';
  const content = overlayId
    ? '<div id="' + String(overlayId).replace(/[&<>"']/g, '') + '" data-overlay>' + copy + '</div>'
    : copy;
  writeFileSync(join(root, 'en.html'), '<!doctype html><html lang="en"><head><meta charset="utf-8">'
    + '<link rel="stylesheet" href="css/locales.css"><style>'
    + 'html{font-size:100px}body{margin:0}[data-device="pc"]{width:800px;height:400px}'
    + '.screen{position:relative;width:800px;height:400px}'
    + '#copy-a{margin:0;font-size:1em;line-height:1.2;width:160px;color:#fff}'
    + '</style></head><body><div data-device="pc"><section class="screen is-current" data-screen="one" id="sec">'
    + content + '</section></div></body></html>');
}

function serveStaticRoot(root) {
  const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.ttf': 'font/ttf', '.otf': 'font/otf', '.woff': 'font/woff', '.woff2': 'font/woff2' };
  const server = createServer((req, res) => {
    const path = new URL(req.url, 'http://x').pathname.replace(/^\/+/, '');
    const file = join(root, path);
    try {
      const bytes = readFileSync(file);
      const ext = file.slice(file.lastIndexOf('.'));
      res.writeHead(200, { 'Content-Type': types[ext] ?? 'application/octet-stream' });
      res.end(bytes);
    } catch {
      res.writeHead(404);
      res.end('not found');
    }
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
    url: 'http://127.0.0.1:' + server.address().port,
    close: () => new Promise((done) => server.close(done)),
  })));
}

test('E 投影拒绝重复制作行、end/lang 串用与无 locale；静态/仅 wght 与多轴缺失证据成对 fail closed', () => {
  const base = prepareLocaleFixture({
    baseBytes: FIXTURE_PROBE, targetBytes: FIXTURE_PROBE,
    translation: 'A', baseStyle: 'Wide', basePS: 'InstanceProbe-Wide',
  });
  const baseMeta = { ...base.meta, nodes: [{ ...base.meta.nodes[0], fontInstance: {
    expectedAxes: { wght: 400, XTRA: 100, YTLC: 500 }, firstAlias: 'base-alias',
    postscript: 'InstanceProbe-Wide', family: 'Instance Probe', fontSize: 100,
  } }] };
  const locale = base.locale;
  assert.equal(locale.lang, 'en');
  assert.ok(locale.rows.every((row) => row.lang === 'en' && row.end === 'pc'));

  // 重复制作行：与 localeHtml visited.has 同约定，不静默取最后。
  assert.throws(() => projectLocaleMeta(baseMeta, { ...locale, rows: [...locale.rows, { ...locale.rows[0] }] }),
    /重复制作锚点：copy-a/);
  // end/lang 归属与串用。
  assert.throws(() => projectLocaleMeta(baseMeta, locale, 'jp'), /语言串用/);
  assert.throws(() => projectLocaleMeta(baseMeta, { ...locale, rows: locale.rows.map((row) => ({ ...row, lang: 'jp' })) }),
    /语言归属不符/);
  assert.throws(() => projectLocaleMeta(baseMeta, { ...locale, rows: locale.rows.map((row) => ({ ...row, end: 'mobile' })) }),
    /end 归属不符/);
  assert.throws(() => projectLocaleMeta(baseMeta, { ...locale, rows: [] }), /缺对应可见翻译行/);
  assert.throws(() => projectLocaleMeta(baseMeta, null), /缺目标 locale 投影/);
  // 多轴目标缺 targetFont / expectedAxes / resources / 覆盖证据不得退成静态。
  for (const [mutate, pattern] of [
    [(row) => { delete row.targetFont; }, /缺已读字体身份证据/],
    [(row) => { delete row.targetFont.expectedAxes; }, /多轴缺预期轴/],
    [(row) => { delete row.targetFont.resources; }, /多轴缺预期轴或资源覆盖证据/],
    [(row) => { delete row.targetFont.resources[0].coveredChars; }, /多轴缺预期轴或资源覆盖证据/],
    [(row) => { row.targetFont.multiAxis = false; row.targetFont.identityMode = 'static'; row.targetFont.expectedAxes = { wght: 400 }; }, /静态\/仅 wght 目标不得携带多轴预期/],
    [(row) => { row.targetFont.multiAxis = false; row.targetFont.identityMode = 'multi-axis'; delete row.targetFont.expectedAxes; }, /多轴缺预期轴或资源覆盖证据/],
    // 首资源身份篡改 / 轴缺失 / 轴冲突：首资源必须与目标 alias、identityMode、预期轴一致。
    [(row) => { row.targetFont.resources[0].alias = 'tampered-alias'; }, /外语目标首资源 alias 与目标不一致/],
    [(row) => {
      row.targetFont.resources[0].identityMode = 'static';
      delete row.targetFont.resources[0].expectedAxes;
    }, /外语目标首资源 identityMode 与目标不一致/],
    [(row) => { delete row.targetFont.resources[0].expectedAxes; }, /外语目标多轴资源缺预期轴证据/],
    [(row) => { row.targetFont.resources[0].expectedAxes = { wght: 400, XTRA: 100, YTLC: 300 }; }, /外语目标首资源预期轴与目标不一致/],
    [(row) => { row.targetFont.resources[0].expectedAxes = { wght: 400, XTRA: 100 }; }, /外语目标首资源预期轴与目标不一致/],
  ]) {
    const rows = locale.rows.map((row) => {
      const copy = structuredClone(row);
      mutate(copy);
      return copy;
    });
    assert.throws(() => projectLocaleMeta(baseMeta, { ...locale, rows }), pattern);
  }
  // 合法多轴投影正常带目标轴；轴 tag 顺序不同但数值一致仍合法（按 tag 无序数值比较）。
  const multi = projectLocaleMeta(baseMeta, locale);
  assert.deepEqual(multi.nodes[0].fontInstance.expectedAxes, { wght: 400, XTRA: 100, YTLC: 500 });
  assert.equal(multi.nodes[0].fontInstance.projectedTranslation, true);
  const reorderedRows = locale.rows.map((row) => {
    const copy = structuredClone(row);
    copy.targetFont.expectedAxes = { YTLC: 500, wght: 400, XTRA: 100 };
    copy.targetFont.resources[0].expectedAxes = { XTRA: 100, YTLC: 500, wght: 400 };
    return copy;
  });
  const reordered = projectLocaleMeta(baseMeta, { ...locale, rows: reorderedRows });
  assert.deepEqual(reordered.nodes[0].fontInstance.expectedAxes, { YTLC: 500, wght: 400, XTRA: 100 });

  // 合法静态/仅 wght 成对：身份明确才清基础轴；其余保持原合同。
  const onlyWghtBytes = syntheticFont({
    family: 'Only Wght Target',
    axes: [{ tag: 'wght', min: 100, default: 400, max: 900 }],
    nameRecords: faceNames('Only Wght Target', 'OnlyWghtTarget-Regular'),
    instances: [{ subfamilyNameID: 2, postScriptNameID: 6, coords: [400] }],
  });
  const wghtCase = prepareLocaleFixture({
    baseBytes: FIXTURE_PROBE, targetBytes: onlyWghtBytes,
    translation: 'A', baseStyle: 'Regular', basePS: 'InstanceProbe-Regular',
  });
  const wghtRow = wghtCase.locale.rows.find((row) => row.id === 'copy-a');
  assert.equal(wghtRow.targetFont.identityMode, 'wght-only');
  assert.equal(wghtRow.targetFont.multiAxis, false);
  assert.equal(wghtRow.targetFont.styleApplied, false);
  const wghtProjected = projectLocaleMeta(baseMeta, wghtCase.locale);
  assert.equal(wghtProjected.nodes[0].fontInstance, undefined);
  const wghtRule = [...wghtCase.locale.rules].find((item) => item.startsWith(localeSelector('en', 'copy-a') + '{'));
  assert.match(wghtRule, /font-variation-settings:normal;/);

  const staticCase = prepareLocaleFixture({
    baseBytes: FIXTURE_PROBE, targetBytes: FIXTURE_FALLBACK, translation: '字',
  });
  const staticRow = staticCase.locale.rows.find((row) => row.id === 'copy-a');
  assert.equal(staticRow.targetFont.identityMode, 'static');
  assert.equal(staticRow.targetFont.multiAxis, false);
  assert.equal(projectLocaleMeta(baseMeta, staticCase.locale).nodes[0].fontInstance, undefined);

  // 隐藏行按原合同原样返回，不要求 targetFont。
  const hiddenRows = wghtCase.locale.rows.map((row) => ({ ...row, hidden: true }));
  delete hiddenRows[0].targetFont;
  const hiddenProjected = projectLocaleMeta(baseMeta, { ...wghtCase.locale, rows: hiddenRows });
  assert.equal(hiddenProjected.nodes[0].text, baseMeta.nodes[0].text);
});

function messageCoverFont() {
  const os2 = Buffer.alloc(96);
  os2.writeUInt16BE(4, 0);
  os2.writeUInt16BE(400, 4);
  const maxp = Buffer.alloc(32);
  maxp.writeUInt32BE(0x10000, 0);
  maxp.writeUInt16BE(0xffff, 4);
  const sub = Buffer.concat([u16(12, 0), u32(28, 0, 1), u32(0, 0xfffd, 1)]);
  const cmap = Buffer.concat([u16(0, 1), u16(3, 10), u32(12), sub]);
  return buildSfnt([
    ['OS/2', os2],
    ['cmap', cmap],
    ['maxp', maxp],
    ['name', nameTable(faceNames('Message Face', 'MessageFace-Regular'))],
  ]);
}

function patchProbeNamedInstance(buffer, instanceIndex, coords) {
  const out = Buffer.from(buffer);
  const numTables = out.readUInt16BE(4);
  let fvar = null;
  for (let i = 0; i < numTables; i += 1) {
    const rec = 12 + i * 16;
    if (out.toString('ascii', rec, rec + 4) === 'fvar') {
      fvar = out.readUInt32BE(rec + 8);
      break;
    }
  }
  assert.ok(fvar != null);
  const axesArrayOffset = out.readUInt16BE(fvar + 4);
  const axisCount = out.readUInt16BE(fvar + 8);
  const axisSize = out.readUInt16BE(fvar + 10);
  const instanceSize = out.readUInt16BE(fvar + 14);
  const axesEnd = fvar + axesArrayOffset + axisCount * axisSize;
  const at = axesEnd + instanceIndex * instanceSize;
  coords.forEach((value, index) => out.writeInt32BE(Math.round(value * 65536), at + 4 + index * 4));
  return out;
}

test('① 真实 runEBuild 生产循环 + measureOverlayProofs 消费双语 locale：每语取本语文字/字体/轴，漏传或串语失败，基础 meta 不变', { skip: combineSkip(skipWithoutPlaywright(), skipWithoutPngjs()) }, () => {
  const root = mkdtempSync(join(tmpdir(), 'onepage-run-e-double-'));
  try {
    const jpBytes = patchProbeNamedInstance(FIXTURE_PROBE, 1, [400, 60, 300]);
    const msgBytes = messageCoverFont();
    const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
    const baseSha = sha(FIXTURE_PROBE);
    const jpSha = sha(jpBytes);
    const fbSha = sha(FIXTURE_FALLBACK);
    const msgSha = sha(msgBytes);
    const res = (path, bytes, axesWght = true) => ({
      path, sha256: sha(bytes), digest: 'sha256:' + sha(bytes), format: 'ttf',
      license: 'OFL', source: 'test', licenseReview: { status: 'confirmed', evidence: 'fixture' }, weights: [400],
      ...(axesWght ? { axes: { wght: { min: 100, max: 900 } } } : {}),
    });
    const pageFiles = {
      'page/cn.html': '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><link rel="stylesheet" href="css/locales.css"><style>'
        + 'html,body{margin:0;width:100%;height:100%;background:#0a0b10}'
        + '[data-device="pc"]{width:400px;height:300px}.screen{position:relative;width:400px;height:300px}'
        + '.overlay{position:fixed;inset:0;margin:0;padding:0;border:0;width:100%;height:100%;max-width:none;max-height:none;background:#0a0b10;z-index:50}'
        + '.overlay[hidden]{display:none!important}.overlay:not([hidden]){display:grid;place-items:stretch}'
        + '.overlay:popover-open{display:grid;position:fixed;inset:0;width:100%;height:100%;max-width:none;max-height:none;margin:0;padding:0;border:0;background:#0a0b10}'
        + '.overlay-fullscreen{background:#0a0b10}.overlay-fullscreen>.overlay-content{display:block;width:100%;max-height:100%;overflow:auto}'
        + '.overlay-layout{display:grid;position:relative;width:400px;height:300px}'
        + '</style><script src="js/config.js" defer></script><script src="js/main.js" defer></script></head>'
        + '<body><main data-stage><div data-device="pc"><section class="screen is-current" data-screen="1" id="sec">'
        + '<div id="modal-box" class="overlay overlay-fullscreen" data-overlay data-dismiss-backdrop hidden inert role="dialog" aria-modal="true" tabindex="-1">'
        + '<div class="overlay-content" data-overlay-content><div class="overlay-layout">'
        + '<p id="copy-modal" class="copy" style="margin:0;position:absolute;left:20px;top:20px;width:200px;font-size:100px;line-height:120px;color:#fff">A</p>'
        + '</div></div></div></section></div></main></body></html>\n',
      'page/css/locales.css': '/* base locale css */\n',
      'page/js/config.js': 'window.OnePageConfig = JSON.parse(' + JSON.stringify(JSON.stringify({
        language: 'zh-CN', links: {}, social: {}, languageUrls: {}, components: {}, bindings: { dataUrl: null },
      })) + ');\n',
      'page/js/main.js': '/* placeholder replaced by runEBuild runtime restamp */\n',
      'page/assets/manifest.json': '{"assets":[]}\n',
    };
    const pagePack = join(root, 'page-pack');
    for (const [path, text] of Object.entries(pageFiles)) {
      mkdirSync(dirname(join(pagePack, path)), { recursive: true });
      writeFileSync(join(pagePack, path), text);
    }
    const files = Object.fromEntries(Object.entries(pageFiles).map(([path, text]) => {
      const bytes = Buffer.from(text);
      return [path, { bytes: bytes.length, sha256: sha(bytes) }];
    }));
    const scopeVersion = 'a'.repeat(64);
    const refWidth = 400, refHeight = 300;
    const PNG = loadPngClass();
    const png = new PNG({ width: refWidth, height: refHeight });
    for (let y = 0; y < refHeight; y += 1) for (let x = 0; x < refWidth; x += 1) {
      const i = (y * refWidth + x) * 4;
      png.data[i] = 10; png.data[i + 1] = 11; png.data[i + 2] = 16; png.data[i + 3] = 255;
    }
    const reference = PNG.sync.write(png);
    const referenceSha = sha(reference);
    const refsDir = join(root, 'refs');
    mkdirSync(refsDir, { recursive: true });
    writeFileSync(join(refsDir, 'modal-box.png'), reference);
    const overlayObligation = {
      overlayId: 'modal-box', end: 'pc', nodeId: 'modal-node', languages: ['direct'], verifyOn: ['en', 'jp'],
      figmaReferenceSha256: referenceSha, referenceSha256: referenceSha, viewport: { width: refWidth, height: refHeight },
    };
    const b3Digest = 'd'.repeat(64);
    const refsIndex = JSON.stringify({
      schema: 'onepage-pixel-reference/v1', baseLanguage: 'cn', scopeVersion, b3Digest,
      screens: [{ overlayId: 'modal-box', end: 'pc', nodeId: 'modal-node', path: 'modal-box.png',
        viewport: { width: refWidth, height: refHeight }, sha256: referenceSha }],
    });
    const refsPath = join(refsDir, 'index.json');
    writeFileSync(refsPath, refsIndex);
    const baseMeta = {
      baseLanguage: 'cn', scopeVersion, ends: ['pc'], files,
      b3: { version: 'b'.repeat(64), digest: b3Digest },
      nodes: [
        { end: 'pc', nodeId: 'sec-node', domId: 'sec', role: 'sec', text: null, module: null, designBox: { x: 0, y: 0, w: 400, h: 300 } },
        { end: 'pc', nodeId: 'modal-node', domId: 'modal-box', role: 'modal', text: null, module: 'sec-node', fullscreen: true,
          ancestors: ['sec-node'], designBox: { x: 0, y: 0, w: 400, h: 300 } },
        { end: 'pc', nodeId: 'copy-node', domId: 'copy-modal', role: 'copy', module: 'sec-node', text: 'A',
          ancestors: ['sec-node', 'modal-node'], designBox: { x: 20, y: 20, w: 200, h: 120 },
          fontInstance: {
            expectedAxes: { wght: 400, XTRA: 50, YTLC: 500 }, variationSettings: '"wght" 400, "XTRA" 50, "YTLC" 500',
            firstAlias: 'base-alias', postscript: 'InstanceProbe-Regular', family: 'Instance Probe',
            resources: [{ alias: 'base-alias', family: 'Instance Probe', postscript: 'InstanceProbe-Regular',
              postscriptAliases: ['InstanceProbe-Regular', 'Instance-Probe'], primary: true,
              expectedAxes: { wght: 400, XTRA: 50, YTLC: 500 }, coveredChars: ['A'] }],
            fontSize: 100, fontWeight: 400, fontItalic: false, letterSpacing: 0, lineHeight: 120, text: 'A',
            renderBox: { w: 50, h: 70 }, layoutWidth: 200, autoResize: 'WIDTH_AND_HEIGHT',
            autoWidth: true, singleLine: true, noRotation: true, noEffects: true, source: 'style',
          } },
      ],
    };
    const inventoryNode = {
      id: 'copy-node', name: 'copy', type: 'TEXT', role: 'copy', status: 'determined', scope: 'page',
      parentId: 'modal-node', ancestorIds: ['sec-node', 'modal-node'],
      box: { x: 20, y: 20, w: 200, h: 120 }, parentBox: { x: 20, y: 20, w: 200, h: 120 }, pageBox: { x: 20, y: 20, w: 200, h: 120 },
      renderBox: { x: 20, y: 20, w: 50, h: 70 }, rotation: 0,
      text: { characters: 'A', fontFamily: 'Instance Probe', fontWeight: 400, fontStyle: 'Wide',
        fontPostScriptName: 'InstanceProbe-Wide', fontSize: 100, lineHeight: 120, autoResize: 'WIDTH_AND_HEIGHT' },
    };
    const fontsIndex = {
      faces: [{
        key: 'Instance Probe/400', locations: [{ end: 'pc', nodeId: 'copy-node' }],
        langs: {
          cn: { resource: 'base', digest: 'sha256:' + baseSha },
          en: { resource: 'base', digest: 'sha256:' + baseSha },
          jp: { resource: 'jp', digest: 'sha256:' + jpSha },
        },
        substitution: { reason: '合成补字', fallbacks: [{ resource: 'fallback', digest: 'sha256:' + fbSha }] },
      }, {
        key: 'Message Face/400', locations: [],
        langs: { cn: { resource: 'msg', digest: 'sha256:' + msgSha }, en: { resource: 'msg', digest: 'sha256:' + msgSha }, jp: { resource: 'msg', digest: 'sha256:' + msgSha } },
      }],
      resources: {
        base: res('resources/fonts/base.ttf', FIXTURE_PROBE),
        jp: res('resources/fonts/jp.ttf', jpBytes),
        fallback: res('resources/fonts/fallback.ttf', FIXTURE_FALLBACK, false),
        msg: res('resources/fonts/msg.ttf', msgBytes, false),
      },
    };
    const payloads = {
      [PACK_FILES.fonts]: Buffer.from(JSON.stringify(fontsIndex)).toString('base64'),
      [PACK_FILES.translations]: Buffer.from(JSON.stringify({
        tableState: 'formal', targetLanguages: ['en', 'jp'],
        matched: [{ end: 'pc', nodeId: 'copy-node', characters: 'A', byLang: { en: 'A', jp: '字' } }], pending: [],
      })).toString('base64'),
      [PACK_FILES.assets]: Buffer.from('[]').toString('base64'),
      [PACK_FILES.dataContract]: Buffer.from(JSON.stringify({ fields: [] })).toString('base64'),
      [PACK_FILES.samples]: Buffer.from(JSON.stringify({ samples: [] })).toString('base64'),
      [endFile('pc')]: Buffer.from(JSON.stringify({
        inventory: { fileKey: 'RUNKEY', scope: { snapshotRootId: 'root' }, page: { id: 'page' }, fonts: fontsIndex,
          nodes: [inventoryNode], relations: [], attachments: {} },
      })).toString('base64'),
      'resources/fonts/base.ttf': FIXTURE_PROBE.toString('base64'),
      'resources/fonts/jp.ttf': jpBytes.toString('base64'),
      'resources/fonts/fallback.ttf': FIXTURE_FALLBACK.toString('base64'),
      'resources/fonts/msg.ttf': msgBytes.toString('base64'),
    };
    const fixture = {
      meta: baseMeta, targets: ['en', 'jp'],
      b3manifest: { scope: { languages: ['cn', 'en', 'jp'], fileKey: 'RUNKEY', baseLanguage: 'cn', nodeId: '0:0', fileVersion: '1', platform: 'pc' } },
      payloads, overlayObligations: [overlayObligation],
      inputs: [{ kind: 'd', version: 'c'.repeat(64), digest: 'e'.repeat(64), scopeVersion }],
    };
    const fixturePath = join(root, 'fixture.json');
    writeFileSync(fixturePath, JSON.stringify(fixture));
    const options = {
      approval: join(root, 'approval', 'stage-record.json'), approvalVersion: 'c'.repeat(64),
      pagePack, pageVersion: 'e'.repeat(64), check: join(root, 'check', 'stage-record.json'), checkVersion: 'f'.repeat(64),
      scopeVersion, handoffPack: join(root, 'handoff'), handoffVersion: '1'.repeat(64),
      assetsPack: join(root, 'assets'), assetsVersion: '2'.repeat(64), assetsSha256: '3'.repeat(64),
      runDir: join(root, 'out'), references: refsPath, referencesSha256: sha(Buffer.from(refsIndex)),
    };
    for (const dir of [dirname(options.approval), dirname(options.check), options.handoffPack, options.assetsPack]) mkdirSync(dir, { recursive: true });
    const optionsPath = join(root, 'options.json');
    writeFileSync(optionsPath, JSON.stringify(options));
    const baseDir = join(process.cwd(), '');
    const realEcheck = pathToFileURL(join(baseDir, 'src/e-multilang/e-check.mjs')).href;
    const realOverlay = pathToFileURL(join(baseDir, 'src/e-multilang/overlay-proof.mjs')).href;
    const ebuildUrl = pathToFileURL(join(baseDir, 'src/e-multilang/e-build.mjs')).href;
    const shimDir = join(root, 'shim');
    mkdirSync(shimDir, { recursive: true });
    writeFileSync(join(shimDir, 'e-check.mjs'), `
import * as real from ${JSON.stringify(realEcheck)};
export const assertOverlayProofCoverage = real.assertOverlayProofCoverage;
export const E_BROWSER_RULE = real.E_BROWSER_RULE;
export const E_KIND = real.E_KIND;
export const E_MANIFEST = real.E_MANIFEST;
export const E_SCHEMA = real.E_SCHEMA;
export const E_STAGE = real.E_STAGE;
export const equal = real.equal;
export const fileHashes = real.fileHashes;
export const languageFilterCases = real.languageFilterCases;
export const measureCnSlots = real.measureCnSlots;
export const measureFlexPin = real.measureFlexPin;
export const need = real.need;
export const obligationTargetLanguages = real.obligationTargetLanguages;
import { readFileSync } from 'node:fs';
const load = () => JSON.parse(readFileSync(globalThis.__eFixturePath, 'utf8'));
export function checkInputs() {
  const f = load();
  if (!globalThis.__metaRef) { globalThis.__metaRef = f.meta; globalThis.__originalMetaJson = JSON.stringify(f.meta); }
  const payloads = new Map(Object.entries(f.payloads).map(([k, v]) => [k, Buffer.from(v, 'base64')]));
  return { meta: f.meta, targets: f.targets, b3: { payloads, manifest: f.b3manifest }, inputs: f.inputs, overlayObligations: f.overlayObligations };
}
export async function measureLocale() { return []; }
export function checkEEntry() { return { ok: true, record: {}, manifest: {}, version: 'x' }; }
`);
    writeFileSync(join(shimDir, 'overlay-proof.mjs'), `
import * as real from ${JSON.stringify(realOverlay)};
export const OVERLAY_PROOF_RULE = real.OVERLAY_PROOF_RULE;
export const projectLocaleMeta = real.projectLocaleMeta;
export async function measureOverlayProofs(args) {
  const before = JSON.stringify(args.meta);
  globalThis.__overlayCalls ??= [];
  const rec = { lang: args.lang, localeLang: args.locale?.lang ?? null,
    rows: (args.locale?.rows ?? []).map((row) => ({ id: row.id, end: row.end, lang: row.lang, text: row.text,
      axes: row.targetFont?.expectedAxes ?? null, alias: row.targetFont?.alias ?? null, mode: row.targetFont?.identityMode ?? null })) };
  let result = null, error = null;
  const mode = process.env.E_TEST_LOCALE_MODE ?? '';
  let callArgs = args;
  if (mode === 'omit' && args.locale) callArgs = { ...args, locale: undefined };
  if (mode === 'swap' && args.locale) callArgs = { ...args, locale: { ...args.locale, lang: args.locale.lang === 'en' ? 'jp' : 'en' } };
  try { result = await real.measureOverlayProofs(callArgs); }
  catch (err) { error = err.message; throw err; }
  finally {
    rec.metaUnchanged = JSON.stringify(args.meta) === before;
    if (result) rec.statuses = result.map((row) => ({ overlayId: row.overlayId, status: row.status, reason: row.detail?.reason ?? null }));
    if (error) rec.error = error;
    globalThis.__overlayCalls.push(rec);
  }
  return result;
}
`);
    const runner = join(root, 'runner.mjs');
    writeFileSync(runner, `
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
globalThis.__eFixturePath = ${JSON.stringify(fixturePath)};
const shimDir = ${JSON.stringify(shimDir)};
registerHooks({
  resolve(specifier, context, nextResolve) {
    if ((specifier === './e-check.mjs' || specifier === './overlay-proof.mjs') && context.parentURL?.includes('/e-build.mjs')) {
      return { url: pathToFileURL(resolve(shimDir, specifier.slice(2))).href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});
const { runEBuild } = await import(${JSON.stringify(ebuildUrl + '?run')});
const options = JSON.parse(readFileSync(process.env.E_TEST_OPTIONS || ${JSON.stringify(optionsPath)}, 'utf8'));
let result;
try { result = await runEBuild(options); } catch (error) { result = { thrown: error.message }; }
console.log(JSON.stringify({
  result,
  overlayCalls: globalThis.__overlayCalls ?? [],
  metaUnchanged: Boolean(globalThis.__originalMetaJson) && JSON.stringify(globalThis.__metaRef) === globalThis.__originalMetaJson,
  metaJsonLength: globalThis.__originalMetaJson?.length ?? 0,
}));
`);
    const child = spawnSync(process.execPath, [runner], { cwd: baseDir, env: process.env, encoding: 'utf8', timeout: 120000 });
    assert.equal(child.status, 0, child.stderr || child.stdout);
    const output = JSON.parse(child.stdout.trim().split('\n').at(-1));
    assert.equal(output.result.result, 'pass', JSON.stringify(output.result));
    assert.equal(output.metaUnchanged, true, '基础 meta 运行前后深比较必须不变');
    assert.equal(output.overlayCalls.length, 2);
    const byLang = Object.fromEntries(output.overlayCalls.map((call) => [call.lang, call]));
    assert.equal(byLang.en.localeLang, 'en');
    assert.equal(byLang.jp.localeLang, 'jp');
    assert.equal(byLang.en.metaUnchanged && byLang.jp.metaUnchanged, true);
    assert.equal(byLang.en.rows[0].text, 'A');
    assert.equal(byLang.jp.rows[0].text, '字');
    assert.deepEqual(byLang.en.rows[0].axes, { wght: 400, XTRA: 100, YTLC: 500 });
    assert.deepEqual(byLang.jp.rows[0].axes, { wght: 400, XTRA: 60, YTLC: 300 });
    assert.notEqual(byLang.en.rows[0].alias, byLang.jp.rows[0].alias);
    assert.equal(byLang.en.statuses[0].status, 'pass', JSON.stringify(byLang.en.statuses));
    assert.equal(byLang.jp.statuses[0].status, 'pass', JSON.stringify(byLang.jp.statuses));

    // 漏传 locale / 串用别语：通过同一生产循环 + measureOverlayProofs 入口明确失败。
    for (const [mode, pattern] of [['omit', /缺目标 locale 投影/], ['swap', /语言串用/]]) {
      const modeOptions = { ...options, runDir: join(root, 'out-' + mode) };
      const modeOptionsPath = join(root, 'options-' + mode + '.json');
      writeFileSync(modeOptionsPath, JSON.stringify(modeOptions));
      const failed = spawnSync(process.execPath, [runner], { cwd: baseDir,
        env: { ...process.env, E_TEST_LOCALE_MODE: mode, E_TEST_OPTIONS: modeOptionsPath }, encoding: 'utf8', timeout: 120000 });
      assert.equal(failed.status, 0, failed.stderr || failed.stdout);
      const failedOut = JSON.parse(failed.stdout.trim().split('\n').at(-1));
      assert.equal(failedOut.result.result, 'stopped', mode + ':' + JSON.stringify(failedOut.result));
      assert.match(failedOut.result.reason, pattern);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('E 真实 prepareLocale + measureLocale/verifyLocaleFontRows：多行正例、毒化残留轴、错 PS/系统回退、仅备用加载均沿检查链成败', { skip: combineSkip(skipWithoutPlaywright(), skipWithoutPngjs()) }, async () => {
  const { browser } = await launchChromium();
  const tempRoot = mkdtempSync(join(tmpdir(), 'onepage-e-font-'));
  const roots = [];
  const makeRoot = () => { const dir = join(tempRoot, 'case-' + roots.length); mkdirSync(dir, { recursive: true }); roots.push(dir); return dir; };
  let server = null;
  try {
    // 正文多行正例：真实 prepareLocale 目标变量 Wide(100/500)，measureLocale 全流程通过。
    const multi = prepareLocaleFixture({
      baseBytes: FIXTURE_PROBE, targetBytes: FIXTURE_PROBE,
      translation: 'AA AA', baseStyle: 'Wide', basePS: 'InstanceProbe-Wide',
    });
    multi.locale.lang = 'en'; multi.locale.tag = 'en'; multi.locale.filterCases = [];
    const multiRow = multi.locale.rows.find((item) => item.id === 'copy-a');
    multiRow.box = { x: 0, y: 0, w: 400, h: 500 };
    assert.deepEqual(multiRow.targetFont.expectedAxes, { wght: 400, XTRA: 100, YTLC: 500 });
    const multiRoot = makeRoot();
    materializeLocalePage(multiRoot, multi.locale);
    const measured = await measureLocale(browser, multiRoot, multi.locale, { ends: ['pc'] });
    assert.ok(measured.length >= 1);
    const measuredRows = measured.flatMap((state) => state.rows).filter((row) => row.id === 'copy-a');
    assert.ok(measuredRows.length >= 1);
    assert.equal(measuredRows.every((row) => row.fontLoaded), true);
    assert.equal(measuredRows.some((row) => row.inkLines >= 2), true, '多行文本应保留多行墨迹证据');

    // 毒化遗留轴：真实 prepareLocale 目标静态本应 normal，注入基础语旧轴后 measureLocale 拒绝。
    const staticCase = prepareLocaleFixture({
      baseBytes: FIXTURE_PROBE, targetBytes: FIXTURE_FALLBACK, translation: '字',
    });
    staticCase.locale.lang = 'en'; staticCase.locale.tag = 'en'; staticCase.locale.filterCases = [];
    staticCase.locale.rows.find((item) => item.id === 'copy-a').box = { x: 0, y: 0, w: 400, h: 500 };
    const staticRoot = makeRoot();
    materializeLocalePage(staticRoot, staticCase.locale, {
      cssOverride: 'html:lang(en) #copy-a{font-variation-settings:"wght" 400,"XTRA" 100,"YTLC" 500;}',
      text: '字',
    });
    await assert.rejects(() => measureLocale(browser, staticRoot, staticCase.locale, { ends: ['pc'] }),
      /未清除基础语多轴残留/);

    // 以下通过真实浏览器 CDP 进入 verifyLocaleFontRows（measureLocale 使用的同一字体检查入口）。
    const openCase = async (root, text = null) => {
      const served = await serveStaticRoot(root);
      const context = await browser.newContext({ viewport: { width: 800, height: 400 }, deviceScaleFactor: 1 });
      const page = await context.newPage();
      await page.goto(served.url + '/en.html');
      await page.evaluate(() => document.fonts.ready);
      const row = await page.locator('#copy-a').evaluate((node) => {
        const st = getComputedStyle(node);
        return { computedFontFamily: st.fontFamily, computedVariation: st.fontVariationSettings, computedFontWeight: Number(st.fontWeight) };
      });
      return { served, context, page, computed: row };
    };

    // 错 PS（同族/异族错误自定义字体覆盖主文件）：CDP 身份不匹配拒绝。
    const wrongCase = prepareLocaleFixture({
      baseBytes: FIXTURE_PROBE, targetBytes: FIXTURE_PROBE, translation: 'A',
      baseStyle: 'Wide', basePS: 'InstanceProbe-Wide',
    });
    wrongCase.locale.lang = 'en'; wrongCase.locale.tag = 'en'; wrongCase.locale.filterCases = [];
    const wrongRow = wrongCase.locale.rows.find((item) => item.id === 'copy-a');
    wrongRow.box = { x: 0, y: 0, w: 400, h: 500 };
    const wrongRoot = makeRoot();
    materializeLocalePage(wrongRoot, wrongCase.locale);
    const wrongFontPath = join(wrongRoot, 'css', 'font', PROBE_SHA + '.ttf');
    writeFileSync(wrongFontPath, FIXTURE_WRONG);
    {
      const opened = await openCase(wrongRoot);
      try {
        judgeLocaleFontRow(wrongRow, opened.computed);
        await assert.rejects(() => verifyLocaleFontRows(opened.page, opened.context, [wrongRow]),
          /身份不匹配|主资源缺失|首字体未加载/);
      } finally { await opened.context.close(); await opened.served.close(); }
    }

    // 系统回退：CSS 强改 sans-serif，首族/computed 检查即拒绝。
    const systemCase = prepareLocaleFixture({
      baseBytes: FIXTURE_PROBE, targetBytes: FIXTURE_PROBE, translation: 'A',
      baseStyle: 'Wide', basePS: 'InstanceProbe-Wide',
    });
    systemCase.locale.lang = 'en'; systemCase.locale.tag = 'en'; systemCase.locale.filterCases = [];
    const systemRow = systemCase.locale.rows.find((item) => item.id === 'copy-a');
    systemRow.box = { x: 0, y: 0, w: 400, h: 500 };
    const systemRoot = makeRoot();
    materializeLocalePage(systemRoot, systemCase.locale, {
      cssOverride: 'html:lang(en) #copy-a{font-family:sans-serif !important;}',
    });
    {
      const opened = await openCase(systemRoot);
      try {
        assert.throws(() => judgeLocaleFontRow(systemRow, opened.computed), /外语目标字族|未清除/);
        await assert.rejects(() => verifyLocaleFontRows(opened.page, opened.context, [systemRow]),
          /系统字体|字族|首资源字体未加载/);
      } finally { await opened.context.close(); await opened.served.close(); }
    }

    // 仅备用加载：目标声明主+补位两资源，主文件被替换成补位字节，CDP 仅命中第二资源 => 拒绝。
    const fallbackCase = prepareLocaleFixture({
      baseBytes: FIXTURE_PROBE, targetBytes: FIXTURE_PROBE, fallbackBytes: FIXTURE_FALLBACK,
      translation: 'A', baseStyle: 'Wide', basePS: 'InstanceProbe-Wide',
    });
    fallbackCase.locale.lang = 'en'; fallbackCase.locale.tag = 'en'; fallbackCase.locale.filterCases = [];
    const fallbackRow = fallbackCase.locale.rows.find((item) => item.id === 'copy-a');
    fallbackRow.box = { x: 0, y: 0, w: 400, h: 500 };
    const fallbackRoot = makeRoot();
    materializeLocalePage(fallbackRoot, fallbackCase.locale);
    writeFileSync(join(fallbackRoot, 'css', 'font', PROBE_SHA + '.ttf'), FIXTURE_FALLBACK);
    {
      const opened = await openCase(fallbackRoot);
      try {
        assert.equal(fallbackRow.targetFont.resources.length, 2);
        judgeLocaleFontRow(fallbackRow, opened.computed);
        await assert.rejects(() => verifyLocaleFontRows(opened.page, opened.context, [fallbackRow]),
          /首字体未加载被整段替换|主资源可覆盖/);
      } finally { await opened.context.close(); await opened.served.close(); }
    }

    // 主动注入测量错误：相关目标节点缺失时 verifyLocaleFontRows 抛错，沿检查入口失败不静默跳过。
    {
      const root = makeRoot();
      materializeLocalePage(root, multi.locale);
      const opened = await openCase(root);
      try {
        const missingRow = { ...multiRow, id: 'copy-missing', targetFont: multiRow.targetFont };
        await assert.rejects(() => verifyLocaleFontRows(opened.page, opened.context, [missingRow]),
          /字体节点缺失/);
      } finally { await opened.context.close(); await opened.served.close(); }
    }
    // 单实例 wght-only 回归：目标 700、CSS font-weight:700 必须通过并按字重校验。
    const wghtTarget = readFileSync(new URL('./fixtures/fonts/one-page-variable.otf', import.meta.url));
    const wghtSha = createHash('sha256').update(wghtTarget).digest('hex');
    const wghtCase = prepareLocaleFixture({
      baseBytes: FIXTURE_PROBE, targetBytes: wghtTarget, translation: 'A', weight: 700, targetFormat: 'otf',
    });
    wghtCase.locale.lang = 'en'; wghtCase.locale.tag = 'en'; wghtCase.locale.filterCases = [];
    const wghtRow = wghtCase.locale.rows.find((item) => item.id === 'copy-a');
    wghtRow.box = { x: 0, y: 0, w: 400, h: 500 };
    assert.equal(wghtRow.targetFont.expectedWeight, 700);
    // 正例：目标 700 且 CSS font-weight:700，CDP 字体身份命中按字重生成的 aliases。
    {
      const root = makeRoot();
      materializeLocalePage(root, wghtCase.locale, {
        cssOverride: 'html:lang(en) #copy-a{font-weight:700;}',
      });
      const opened = await openCase(root);
      try {
        assert.equal(opened.computed.computedFontWeight, 700);
        const proofs = await verifyLocaleFontRows(opened.page, opened.context, [wghtRow]);
        assert.equal(proofs.length, 1);
        assert.ok(proofs[0].platformFonts.length >= 1);
      } finally { await opened.context.close(); await opened.served.close(); }
    }
    // 反例 1：错字重 CSS（页面 400，目标 700）必须拒绝。
    {
      const root = makeRoot();
      materializeLocalePage(root, wghtCase.locale, {
        cssOverride: 'html:lang(en) #copy-a{font-weight:400;}',
      });
      const opened = await openCase(root);
      try {
        assert.equal(opened.computed.computedFontWeight, 400);
        assert.throws(() => judgeLocaleFontRow(wghtRow, opened.computed), /外语目标字体字重与预期不符/);
        await assert.rejects(() => verifyLocaleFontRows(opened.page, opened.context, [wghtRow]),
          /外语目标字体字重与预期不符/);
      } finally { await opened.context.close(); await opened.served.close(); }
    }
    // 反例 2a：页面加载另一字体（字节被换成错字体）必须拒绝。
    {
      const root = makeRoot();
      materializeLocalePage(root, wghtCase.locale, {
        cssOverride: 'html:lang(en) #copy-a{font-weight:700;}',
      });
      writeFileSync(join(root, 'css', 'font', wghtSha + '.otf'), FIXTURE_WRONG);
      const opened = await openCase(root);
      try {
        await assert.rejects(() => verifyLocaleFontRows(opened.page, opened.context, [wghtRow]),
          /身份不匹配|主资源缺失|首字体未加载/);
      } finally { await opened.context.close(); await opened.served.close(); }
    }
    // 反例 2b：目标 700 但 postscriptAliases 不含当前字重实例 PS（只剩 900 Black）必须拒绝。
    {
      const root = makeRoot();
      materializeLocalePage(root, wghtCase.locale, {
        cssOverride: 'html:lang(en) #copy-a{font-weight:700;}',
      });
      const opened = await openCase(root);
      try {
        const wrongAliasRow = {
          ...wghtRow,
          targetFont: {
            ...wghtRow.targetFont,
            resources: wghtRow.targetFont.resources.map((resource, index) => index === 0
              ? { ...resource, postscriptAliases: ['OnePageFixture-Black', 'One-Page-Fixture-Black'] }
              : resource),
          },
        };
        await assert.rejects(() => verifyLocaleFontRows(opened.page, opened.context, [wrongAliasRow]),
          /外语目标字体身份不匹配/);
      } finally { await opened.context.close(); await opened.served.close(); }
    }
  } finally {
    if (server) await server.close().catch(() => {});
    await browser.close();
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

// ---------- 4. 浏览器合成回归：真实字形墨迹测量 ----------

const skipBrowser = combineSkip(skipWithoutPlaywright(), skipWithoutPngjs());
const ALIAS = 'ProbeAlias';

function browserHtml({ css = '', fontUrl = '/probe.ttf', text = 'A', families = ALIAS, width = null, extraFontFace = '',
  background = '#101820', fontSize = '100px', lineHeight = '1.2', pageCss = '', bodyPrefix = '' } = {}) {
  const widthCss = width == null ? '' : 'width:' + width + 'px;';
  return '<!doctype html><html><head><meta charset="utf-8"><style>'
    + '@font-face{font-family:' + ALIAS + ';src:url("' + fontUrl + '") format("truetype");font-weight:100 900;font-display:block}'
    + extraFontFace
    + 'html,body{margin:0;background:' + background + '}#sec{position:relative;width:800px;height:400px}'
    + '#copy-a{margin:20px;color:#fff;font-family:' + families + ';font-size:' + fontSize + ';font-weight:400;line-height:' + lineHeight + ';letter-spacing:0;'
    + widthCss + css + '}'
    + pageCss
    + '</style></head><body>' + bodyPrefix + '<div id="sec" data-screen="1"><p id="copy-a">' + text + '</p></div></body></html>';
}

function browserMeta({
  text = 'A',
  expectedAxes = { wght: 400, XTRA: 50, YTLC: 500 },
  renderBox = { w: 50, h: 70 },
  layoutWidth = 60,
  autoResize = 'WIDTH_AND_HEIGHT',
  postscript = 'InstanceProbe-Regular',
  family = 'Instance Probe',
  firstAlias = ALIAS,
  singleLine = true,
  noEffects = true,
  noRotation = true,
  fontSize = 100,
  lineHeight = 120,
  letterSpacing = 0,
  expectedSampleOnly = false,
  projectedTranslation = false,
} = {}) {
  return {
    nodes: [
      { end: 'pc', nodeId: 'sec', scope: 'page', domId: 'sec', role: 'sec', module: null, text: null },
      {
        end: 'pc', nodeId: 'copy-node', scope: 'page', domId: 'copy-a', role: 'copy', module: 'sec',
        text, asset: null, ancestors: ['sec'], designBox: { x: 20, y: 20, w: 400, h: 120 },
        fontInstance: {
          expectedAxes, variationSettings: '', firstAlias, postscript, family,
          resources: [{
            alias: firstAlias, digest: null, postscript, family,
            postscriptAliases: [postscript, family.replace(/\s+/g, '-')],
            primary: true, expectedAxes,
            coveredChars: [...new Set([...String(text)].filter((ch) => ![10, 13, 32].includes(ch.codePointAt(0))))],
            missingChars: [], coverageError: null,
          }],
          fontSize, fontWeight: 400, fontItalic: false, letterSpacing, lineHeight, text,
          renderBox, layoutWidth, autoResize,
          autoWidth: autoResize === 'WIDTH_AND_HEIGHT', singleLine, noRotation, noEffects,
          ...(expectedSampleOnly ? { expectedSampleOnly: true } : {}),
          ...(projectedTranslation ? { projectedTranslation: true } : {}),
          source: 'style', instance: null,
        },
      },
    ],
  };
}

async function runBrowserTextProof(browser, baseUrl, {
  html, meta, screen = null, textMasks = [], afterLoad = null, scrollY = 0, preparePage = null, inspectPage = null,
}) {
  const context = await browser.newContext({ viewport: { width: 800, height: 400 }, deviceScaleFactor: 1 });
  try {
    const page = await context.newPage();
    await page.goto(baseUrl + '/case?t=' + Math.random(), { waitUntil: 'load' });
    if (afterLoad) await page.evaluate(afterLoad);
    if (scrollY) await page.evaluate((y) => window.scrollTo(0, y), scrollY);
    await page.evaluate(() => document.fonts.ready);
    if (preparePage) await preparePage(page);
    try {
      const result = await liveTextProof(page, context, screen ?? { end: 'pc', nodeId: 'sec', domId: 'sec', textMasks }, meta);
      if (inspectPage) await inspectPage(page, { error: null, result });
      return result;
    } catch (error) {
      if (inspectPage) await inspectPage(page, { error, result: null });
      throw error;
    }
  } finally {
    await context.close();
  }
}

async function startProbeServer() {
  let currentHtml = '';
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/probe.ttf') {
      res.writeHead(200, { 'Content-Type': 'font/ttf' });
      return res.end(FIXTURE_PROBE);
    }
    if (url.pathname === '/wrong.ttf') {
      res.writeHead(200, { 'Content-Type': 'font/ttf' });
      return res.end(FIXTURE_WRONG);
    }
    if (url.pathname === '/fallback.ttf') {
      res.writeHead(200, { 'Content-Type': 'font/ttf' });
      return res.end(FIXTURE_FALLBACK);
    }
    if (url.pathname === '/case') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(currentHtml);
    }
    res.writeHead(404);
    res.end('not found');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    baseUrl: 'http://127.0.0.1:' + server.address().port,
    setHtml(html) { currentHtml = html; },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function textRegionVisibilityDiff(page, selector) {
  const PNG = loadPngClass();
  const locator = page.locator(selector);
  const box = await locator.boundingBox();
  if (!box || !(box.width > 0 && box.height > 0)) throw new Error('文本可见性证据缺盒子：' + selector);
  const clip = {
    x: Math.max(0, Math.floor(box.x)), y: Math.max(0, Math.floor(box.y)),
    width: Math.max(1, Math.ceil(box.x + box.width) - Math.max(0, Math.floor(box.x))),
    height: Math.max(1, Math.ceil(box.y + box.height) - Math.max(0, Math.floor(box.y))),
  };
  const before = PNG.sync.read(await page.screenshot({ clip, scale: 'css' }));
  await locator.evaluate((node) => {
    node.dataset.__visibilityPrev = node.style.visibility;
    node.style.visibility = 'hidden';
  });
  const after = PNG.sync.read(await page.screenshot({ clip, scale: 'css' }));
  await locator.evaluate((node) => {
    node.style.visibility = node.dataset.__visibilityPrev ?? '';
    delete node.dataset.__visibilityPrev;
  });
  if (before.width !== after.width || before.height !== after.height) return Infinity;
  let diff = 0;
  for (let i = 0; i < before.data.length; i += 4) {
    if (Math.abs(before.data[i] - after.data[i]) > 8 || Math.abs(before.data[i + 1] - after.data[i + 1]) > 8
      || Math.abs(before.data[i + 2] - after.data[i + 2]) > 8) diff += 1;
  }
  return diff;
}

function assertTextVisible(diff, label) {
  if (!(diff > 0)) throw new Error(label + ' 文本可见性断言失败：显隐差=0');
}

function assertMeasuredProof(result, label) {
  assert.ok(Array.isArray(result) && result.length > 0, label + ' 必须返回非空 proof');
  for (const row of result) {
    assert.equal(Object.hasOwn(row, 'deferred'), false, label + ' 不得出现 deferred');
    const info = row.measured?.fontInstance;
    assert.ok(info && info.ink && info.ink.w > 0 && info.ink.h > 0, label + ' 墨迹宽高必须 >0');
  }
}

test('浏览器合成回归：正例真实测量 + 去轴 / 同宽变矮 / 窄字 / 错误自定义 / 系统回退 / 宽固定框 / 遮罩下失败', { skip: skipBrowser }, async () => {
  const { browser } = await launchChromium();
  assert.equal(createHash('sha256').update(FIXTURE_WRONG).digest('hex'), WRONG_PROBE_SHA);
  assert.equal(createHash('sha256').update(FIXTURE_FALLBACK).digest('hex'), FALLBACK_SHA);
  const wrongFont = FIXTURE_WRONG;
  let currentHtml = browserHtml({
    css: 'font-variation-settings:"wght" 400,"XTRA" 50,"YTLC" 500;',
  });
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/probe.ttf') {
      res.writeHead(200, { 'Content-Type': 'font/ttf' });
      return res.end(FIXTURE_PROBE);
    }
    if (url.pathname === '/wrong.ttf') {
      res.writeHead(200, { 'Content-Type': 'font/ttf' });
      return res.end(wrongFont);
    }
    if (url.pathname === '/fallback.ttf') {
      res.writeHead(200, { 'Content-Type': 'font/ttf' });
      return res.end(FIXTURE_FALLBACK);
    }
    if (url.pathname === '/case') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(currentHtml);
    }
    res.writeHead(404);
    res.end('not found');
  });
  try {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const baseUrl = 'http://127.0.0.1:' + server.address().port;

    // 正例：实际字形墨迹应约为 50x70 CSS px，且证据写进 measurement。
    const positive = await runBrowserTextProof(browser, baseUrl, {
      html: currentHtml,
      meta: browserMeta(),
    });
    assert.equal(positive.length, 1);
    const evidence = positive[0].measured.fontInstance;
    assert.ok(evidence, '应写入 fontInstance 测量证据');
    assert.deepEqual(evidence.expectedAxes, { wght: 400, XTRA: 50, YTLC: 500 });
    assert.ok(evidence.ink.w >= 48 && evidence.ink.w <= 53, JSON.stringify(evidence.ink));
    assert.ok(evidence.ink.h >= 68 && evidence.ink.h <= 73, JSON.stringify(evidence.ink));
    assert.ok(Math.abs(evidence.normalizedInk.w - 50) <= 2.5);
    assert.ok(Math.abs(evidence.normalizedInk.h - 70) <= 3.5);
    assert.ok(evidence.platformFonts.every((font) => font.isCustomFont && font.glyphCount > 0));

    // 去轴：computed font-variation-settings 变成 normal，必须抛轴错误。
    currentHtml = browserHtml({ css: '' });
    await assert.rejects(() => runBrowserTextProof(browser, baseUrl, { html: currentHtml, meta: browserMeta() }),
      /computed 轴|字体轴/);

    // 同宽变矮：轴声明与实际一致，但墨迹高度 30px 与源 renderBox 70px 偏差超限。
    currentHtml = browserHtml({ css: 'font-variation-settings:"wght" 400,"XTRA" 50,"YTLC" 100;' });
    await assert.rejects(() => runBrowserTextProof(browser, baseUrl, {
      html: currentHtml,
      meta: browserMeta({ expectedAxes: { wght: 400, XTRA: 50, YTLC: 100 }, renderBox: { w: 50, h: 70 } }),
    }), /墨迹宽高|renderBox/);

    // 窄字：轴声明与 computed 一致，但墨迹宽 30px 与源 renderBox 50px 偏差超限。
    currentHtml = browserHtml({ css: 'font-variation-settings:"wght" 400,"XTRA" 0,"YTLC" 500;' });
    await assert.rejects(() => runBrowserTextProof(browser, baseUrl, {
      html: currentHtml,
      meta: browserMeta({ expectedAxes: { wght: 400, XTRA: 0, YTLC: 500 }, renderBox: { w: 50, h: 70 } }),
    }), /墨迹宽高|renderBox/);

    // 错误自定义回退：同一别名加载了另一颗自定义字体，CDP 身份不匹配。
    currentHtml = browserHtml({ fontUrl: '/wrong.ttf', css: 'font-variation-settings:"wght" 400,"XTRA" 50,"YTLC" 500;' });
    await assert.rejects(() => runBrowserTextProof(browser, baseUrl, { html: currentHtml, meta: browserMeta() }),
      /身份不匹配|错误自定义|回退/);

    // 系统回退：自定义字体缺字，文本落到系统字体（或 CDP 报非 custom）必须拒绝。
    currentHtml = browserHtml({ text: '字', css: 'font-variation-settings:"wght" 400,"XTRA" 50,"YTLC" 500;' });
    await assert.rejects(() => runBrowserTextProof(browser, baseUrl, {
      html: currentHtml,
      meta: browserMeta({ text: '字' }),
    }), /系统字体|未加载|实际字体|身份|回退/);

    // 宽固定框：元素盒 400px 宽，但源 renderBox 是 50px 字形墨迹；不把框当字宽，也不做 Range 宽比对。
    currentHtml = browserHtml({ width: 400, css: 'font-variation-settings:"wght" 400,"XTRA" 50,"YTLC" 500;' });
    const fixedBox = await runBrowserTextProof(browser, baseUrl, {
      html: currentHtml,
      meta: browserMeta({ autoResize: 'NONE', layoutWidth: 400 }),
    });
    assert.equal(fixedBox.length, 1);
    assert.ok(fixedBox[0].measured.fontInstance.ink.w <= 53);
    assert.equal(fixedBox[0].measured.fontInstance.autoWidth, false);

    // 遮罩下失败（一）：目标声明了遮罩，但轴错误仍必须先抛错，不得被遮罩/延迟放过。
    currentHtml = browserHtml({ css: 'font-variation-settings:"wght" 400,"XTRA" 50,"YTLC" 100;' });
    await assert.rejects(() => runBrowserTextProof(browser, baseUrl, {
      html: currentHtml,
      meta: browserMeta(),
      screen: { end: 'pc', nodeId: 'sec', domId: 'sec', textMasks: [{ domId: 'copy-a', rect: [19, 29, 62, 102] }] },
    }), (error) => /computed 轴|字体轴/.test(error.message));

    // 遮罩下失败（二）：字形/轴都正确，但声明遮罩与实测元素盒不符仍拒绝。
    currentHtml = browserHtml({ css: 'font-variation-settings:"wght" 400,"XTRA" 50,"YTLC" 500;' });
    await assert.rejects(() => runBrowserTextProof(browser, baseUrl, {
      html: currentHtml,
      meta: browserMeta(),
      screen: { end: 'pc', nodeId: 'sec', domId: 'sec', textMasks: [{ domId: 'copy-a', rect: [10, 10, 100, 100] }] },
    }), /声明遮罩与实测元素盒不符/);

    // 多行固定框：不按框宽当字宽，按预期样本校验真实墨迹、行数与逐行宽度。
    currentHtml = browserHtml({ text: 'AA AA', width: 120, css: 'font-variation-settings:"wght" 400,"XTRA" 50,"YTLC" 500;' });
    const multi = await runBrowserTextProof(browser, baseUrl, {
      html: currentHtml,
      meta: browserMeta({ text: 'AA AA', autoResize: 'NONE', layoutWidth: 120, renderBox: null, singleLine: false }),
    });
    assert.equal(multi.length, 1);
    assert.ok(multi[0].measured.fontInstance.expectedLineCount >= 2, JSON.stringify(multi[0].measured.fontInstance));
    assert.equal(multi[0].measured.fontInstance.domLineCount, multi[0].measured.fontInstance.expectedLineCount);

    // 旋转/特效场景不能跳过校验；错轴仍必须抛错（且不依赖源 renderBox）。
    currentHtml = browserHtml({
      css: 'transform:rotate(3deg);text-shadow:0 0 8px #f00;font-variation-settings:"wght" 400,"XTRA" 50,"YTLC" 100;',
    });
    await assert.rejects(() => runBrowserTextProof(browser, baseUrl, {
      html: currentHtml,
      meta: browserMeta({ noRotation: false, noEffects: true }),
    }), /computed 轴|字体轴/);

    // 缺必要依据 fail closed：缺 renderBox / 缺资源覆盖依据均不得豁免。
    currentHtml = browserHtml({ css: 'font-variation-settings:"wght" 400,"XTRA" 50,"YTLC" 500;' });
    const missingRenderMeta = browserMeta();
    delete missingRenderMeta.nodes[1].fontInstance.renderBox;
    await assert.rejects(() => runBrowserTextProof(browser, baseUrl, { html: currentHtml, meta: missingRenderMeta }),
      /缺可直接比较的源 renderBox/);
    const missingCoverageMeta = browserMeta();
    delete missingCoverageMeta.nodes[1].fontInstance.resources[0].coveredChars;
    await assert.rejects(() => runBrowserTextProof(browser, baseUrl, { html: currentHtml, meta: missingCoverageMeta }),
      /资源缺别名或补字覆盖依据/);

    // 声明补字回退：主资源覆盖 A，声明回退资源承担 字，CDP 两颗 custom 均命中声明栈 => 可认。
    const fallbackFace = '@font-face{font-family:FallbackAlias;src:url("/fallback.ttf") format("truetype");font-weight:100 900;font-display:block}';
    currentHtml = browserHtml({
      text: 'A字', width: 300, families: 'ProbeAlias,FallbackAlias', extraFontFace: fallbackFace,
      css: 'font-variation-settings:"wght" 400,"XTRA" 50,"YTLC" 500;',
    });
    const fallbackMeta = browserMeta({ text: 'A字', autoResize: 'NONE', layoutWidth: 300, renderBox: null, noRotation: false });
    fallbackMeta.nodes[1].fontInstance.resources = [
      {
        alias: ALIAS, digest: null, postscript: 'InstanceProbe-Regular', family: 'Instance Probe',
        postscriptAliases: ['InstanceProbe-Regular', 'Instance-Probe'], primary: true,
        expectedAxes: { wght: 400, XTRA: 50, YTLC: 500 }, coveredChars: ['A'], missingChars: ['字'], coverageError: null,
      },
      {
        alias: 'FallbackAlias', digest: null, postscript: 'FallbackProbe-Regular', family: 'Fallback Probe',
        postscriptAliases: ['FallbackProbe-Regular', 'Fallback-Probe'], primary: false,
        expectedAxes: null, coveredChars: ['A', '字'], missingChars: [], coverageError: null,
      },
    ];
    const fallbackResult = await runBrowserTextProof(browser, baseUrl, { html: currentHtml, meta: fallbackMeta });
    assert.equal(fallbackResult.length, 1);
    assert.equal(fallbackResult[0].measured.fontInstance.matchedResources.length, 2);

    // 未声明自定义回退：主资源声明覆盖全部字符，但实际第二颗 custom 不在声明栈 => 拦。
    const undeclaredMeta = browserMeta({ text: 'A字', autoResize: 'NONE', layoutWidth: 300, renderBox: null, noRotation: false });
    undeclaredMeta.nodes[1].fontInstance.resources[0].coveredChars = ['A', '字'];
    await assert.rejects(() => runBrowserTextProof(browser, baseUrl, { html: currentHtml, meta: undeclaredMeta }),
      /身份不匹配|非声明自定义|主资源缺失/);

    // 主资源缺失/整段被替换：别名首项指向了回退字体，平台字体只命中声明栈第二资源 => 拦。
    currentHtml = browserHtml({
      fontUrl: '/fallback.ttf', text: 'A', width: 300, families: 'ProbeAlias,FallbackAlias', extraFontFace: fallbackFace,
      css: 'font-variation-settings:"wght" 400,"XTRA" 50,"YTLC" 500;',
    });
    const primaryMissingMeta = browserMeta({ text: 'A', autoResize: 'NONE', layoutWidth: 300, renderBox: null, noRotation: false });
    primaryMissingMeta.nodes[1].fontInstance.resources = [
      {
        alias: ALIAS, digest: null, postscript: 'InstanceProbe-Regular', family: 'Instance Probe',
        postscriptAliases: ['InstanceProbe-Regular', 'Instance-Probe'], primary: true,
        expectedAxes: { wght: 400, XTRA: 50, YTLC: 500 }, coveredChars: ['A'], missingChars: [], coverageError: null,
      },
      {
        alias: 'FallbackAlias', digest: null, postscript: 'FallbackProbe-Regular', family: 'Fallback Probe',
        postscriptAliases: ['FallbackProbe-Regular', 'Fallback-Probe'], primary: false,
        expectedAxes: null, coveredChars: ['A', '字'], missingChars: [], coverageError: null,
      },
    ];
    await assert.rejects(() => runBrowserTextProof(browser, baseUrl, { html: currentHtml, meta: primaryMissingMeta }),
      /主资源缺失|整段被补字资源替换/);

    // 异常注入：相关目标 DOM 缺失也必须带 fatal 传出，不被 deferred 当成普通回落吞掉。
    const missingTargetMeta = browserMeta();
    missingTargetMeta.nodes[1].domId = 'copy-missing';
    await assert.rejects(() => runBrowserTextProof(browser, baseUrl, { html: browserHtml({
      css: 'font-variation-settings:"wght" 400,"XTRA" 50,"YTLC" 500;',
    }), meta: missingTargetMeta }), (error) => error.fontInstanceFatal === true && /目标缺失/.test(error.message));

    // E 译文多轴投影到弹层：投影 trace 带目标轴/身份/文字，但实际 CSS 仍是错轴必须拦。
    const localeFixture = prepareLocaleFixture({
      baseBytes: FIXTURE_PROBE, targetBytes: FIXTURE_PROBE, translation: 'A',
    });
    const projectedMeta = projectLocaleMeta(localeFixture.meta, localeFixture.locale);
    const targetAlias = localeFixture.locale.rows.find((item) => item.id === 'copy-a').targetFont.alias;
    currentHtml = browserHtml({
      families: targetAlias,
      css: 'font-variation-settings:"wght" 400,"XTRA" 50,"YTLC" 500;',
      extraFontFace: '@font-face{font-family:' + targetAlias + ';src:url("/probe.ttf") format("truetype");font-weight:100 900;font-display:block}',
    });
    await assert.rejects(() => runBrowserTextProof(browser, baseUrl, {
      html: currentHtml,
      meta: projectedMeta,
      screen: { end: 'pc', nodeId: null, overlayNodeId: 'sec', textMasks: [] },
    }), /computed 轴|字体轴/);

    // E 弹层多行投影正例：按目标预期轴/字体独立对照，真实多行墨迹与行数证据均通过。
    const multiLocale = prepareLocaleFixture({
      baseBytes: FIXTURE_PROBE, targetBytes: FIXTURE_PROBE,
      translation: 'AA\nAA', baseStyle: 'Wide', basePS: 'InstanceProbe-Wide',
    });
    const multiProjected = projectLocaleMeta(multiLocale.meta, multiLocale.locale);
    const multiAlias = multiLocale.locale.rows.find((item) => item.id === 'copy-a').targetFont.alias;
    currentHtml = browserHtml({
      width: 200, text: 'AA\nAA', families: multiAlias,
      css: 'white-space:pre;font-variation-settings:"wght" 400,"XTRA" 100,"YTLC" 500;',
      extraFontFace: '@font-face{font-family:' + multiAlias + ';src:url("/probe.ttf") format("truetype");font-weight:100 900;font-display:block}',
    });
    const multiOverlay = await runBrowserTextProof(browser, baseUrl, {
      html: currentHtml,
      meta: multiProjected,
      screen: { end: 'pc', nodeId: null, overlayNodeId: 'sec', textMasks: [] },
    });
    assert.equal(multiOverlay.length, 1);
    assert.ok(multiOverlay[0].measured.fontInstance.expectedLineCount >= 2);
    assert.equal(multiOverlay[0].measured.fontInstance.projectedTranslation, undefined);
    assert.equal(multiOverlay[0].measured.fontInstance.expectedAxes.XTRA, 100);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await browser.close();
  }
});

test('浏览器测量隔离：亮白底/纯黑底/分数宽高/非整数字号/滚动与顶层弹窗，墨迹一致且原文本可见', { skip: skipBrowser }, async () => {
  const { browser } = await launchChromium();
  const server = await startProbeServer();
  try {
    const htmlFor = (background) => browserHtml({
      background, width: 156.4375, fontSize: '23.4375px', lineHeight: '30.22px', text: 'A',
      css: 'margin:20px auto;color:' + (background === '#ffffff' ? '#111' : '#fff')
        + ';text-align:center;font-variation-settings:"wght" 400,"XTRA" 50,"YTLC" 500;',
      pageCss: 'html,body{height:1600px}#sec{height:1200px;padding-top:520px;box-sizing:border-box}',
    });
    const meta = browserMeta({
      text: 'A', autoResize: 'NONE', layoutWidth: 156.4375, renderBox: null, singleLine: true,
      fontSize: 23.4375, lineHeight: 30.22, expectedSampleOnly: true,
    });
    server.setHtml(htmlFor('#ffffff'));
    let whiteVisible = 0;
    const white = await runBrowserTextProof(browser, server.baseUrl, {
      meta, scrollY: 500,
      afterLoad: () => {
        // 顶层亮白弹窗只占左上 300×200（采样 host 区域），不遮挡右侧原文本区域。
        const over = document.createElement('div');
        over.setAttribute('popover', 'manual');
        over.style.cssText = 'position:fixed;left:0;top:0;width:300px;height:200px;margin:0;border:0;background:#ffffff;z-index:2147483647;';
        document.body.appendChild(over);
        over.showPopover();
      },
      inspectPage: async (page) => { whiteVisible = await textRegionVisibilityDiff(page, '#copy-a'); },
    });
    assertMeasuredProof(white, '亮白底');
    assertTextVisible(whiteVisible, '亮白底');
    const whiteInk = white[0].measured.fontInstance.ink;
    assert.ok(whiteInk.w <= 24 && whiteInk.h <= 28, '墨迹应为字形尺寸，不得覆盖整张采样图：' + JSON.stringify(whiteInk));
    assert.ok(whiteInk.w >= 8 && whiteInk.h >= 10, '仍须测到真实字形墨迹：' + JSON.stringify(whiteInk));

    server.setHtml(htmlFor('#000000'));
    let blackVisible = 0;
    const black = await runBrowserTextProof(browser, server.baseUrl, {
      meta, scrollY: 500,
      inspectPage: async (page) => { blackVisible = await textRegionVisibilityDiff(page, '#copy-a'); },
    });
    assertMeasuredProof(black, '纯黑底');
    assertTextVisible(blackVisible, '纯黑底');
    assert.deepEqual(whiteInk, black[0].measured.fontInstance.ink, '亮白底与纯黑底必须得到相同墨迹');
    assert.ok(white[0].measured.fontInstance.domLineWidths[0] > 0);
    assert.equal(white[0].measured.fontInstance.expectedLineCount, white[0].measured.fontInstance.domLineCount);

    // 无墨迹仍必须拦截（字号 0 时采样层没有可见字形像素）。
    server.setHtml(browserHtml({
      background: '#ffffff', width: 156.4375, fontSize: '0px', lineHeight: '30.22px', text: 'A',
      css: 'margin:20px auto;color:#111;text-align:center;font-variation-settings:"wght" 400,"XTRA" 50,"YTLC" 500;',
      pageCss: 'html,body{height:1600px}#sec{height:1200px;padding-top:520px;box-sizing:border-box}',
    }));
    await assert.rejects(() => runBrowserTextProof(browser, server.baseUrl, { meta, scrollY: 500 }),
      (error) => error.fontInstanceFatal === true && /没有可测墨迹/.test(error.message));
  } finally {
    await server.close();
    await browser.close();
  }
});

test('浏览器测量隔离：仅采样 host 被伪元素/装饰污染时 proof 非空无 deferred、干净与干扰一致且原文字可见', { skip: skipBrowser }, async () => {
  const { browser } = await launchChromium();
  const server = await startProbeServer();
  try {
    const base = {
      background: '#101820', width: 156.4375, fontSize: '23.4375px', lineHeight: '30.22px', text: 'A',
      css: 'margin:20px auto;color:#fff;text-align:center;font-variation-settings:"wght" 400,"XTRA" 50,"YTLC" 500;',
      pageCss: 'html,body{height:1600px}#sec{height:1200px;padding-top:520px;box-sizing:border-box}',
    };
    const meta = browserMeta({
      text: 'A', autoResize: 'NONE', layoutWidth: 156.4375, renderBox: null, singleLine: true,
      fontSize: 23.4375, lineHeight: 30.22, expectedSampleOnly: true,
    });
    server.setHtml(browserHtml(base));
    let cleanVisible = 0;
    const clean = await runBrowserTextProof(browser, server.baseUrl, {
      meta, scrollY: 500,
      inspectPage: async (page) => { cleanVisible = await textRegionVisibilityDiff(page, '#copy-a'); },
    });
    assertMeasuredProof(clean, '干净采样');
    assertTextVisible(cleanVisible, '干净采样');

    // 只污染采样 host（div[id^=__c3-font-ink-] 及其 ::before/::after），原文字/页面不做遮挡。
    server.setHtml(browserHtml({
      ...base,
      pageCss: base.pageCss
        + 'div[id^="__c3-font-ink-"]{background:#ffffff !important;color:#000000 !important;padding:120px !important;border:20px solid #ffffff !important;}'
        + 'div[id^="__c3-font-ink-"]::before{content:"";position:fixed;inset:0;background:#00ff00 !important;z-index:2147483647 !important;}'
        + 'div[id^="__c3-font-ink-"]::after{content:"";position:fixed;inset:0;background:#ffffff !important;z-index:2147483647 !important;}',
    }));
    let dirtyVisible = 0;
    const dirty = await runBrowserTextProof(browser, server.baseUrl, {
      meta, scrollY: 500,
      inspectPage: async (page) => { dirtyVisible = await textRegionVisibilityDiff(page, '#copy-a'); },
    });
    assertMeasuredProof(dirty, 'host 干扰采样');
    assertTextVisible(dirtyVisible, 'host 干扰采样');
    assert.deepEqual(dirty[0].measured.fontInstance.ink, clean[0].measured.fontInstance.ink,
      '采样 host 伪元素/装饰污染不得改变隔离采样墨迹');
  } finally {
    await server.close();
    await browser.close();
  }
});

test('浏览器测量隔离：整页纯白伪元素遮挡时显隐差为零，页面文本可见性断言必须失败（与隔离测量分开）', { skip: skipBrowser }, async () => {
  const { browser } = await launchChromium();
  const server = await startProbeServer();
  try {
    server.setHtml(browserHtml({
      background: '#101820', width: 156.4375, fontSize: '23.4375px', lineHeight: '30.22px', text: 'A',
      css: 'margin:20px auto;color:#fff;text-align:center;font-variation-settings:"wght" 400,"XTRA" 50,"YTLC" 500;',
      pageCss: '#sec{height:1200px;padding-top:120px;box-sizing:border-box}'
        + '#sec::after{content:"";position:fixed;inset:0;background:#ffffff;z-index:2147483647;pointer-events:none;}',
    }));
    const context = await browser.newContext({ viewport: { width: 800, height: 400 }, deviceScaleFactor: 1 });
    try {
      const page = await context.newPage();
      await page.goto(server.baseUrl + '/case?t=' + Math.random(), { waitUntil: 'load' });
      await page.evaluate(() => document.fonts.ready);
      const diff = await textRegionVisibilityDiff(page, '#copy-a');
      assert.equal(diff, 0, '整页纯白伪元素遮挡时文本显隐差必须为零');
      assert.throws(() => assertTextVisible(diff, '整页遮挡页'), /文本可见性断言失败/);
    } finally {
      await context.close();
    }
  } finally {
    await server.close();
    await browser.close();
  }
});

test('浏览器测量隔离：固定多行 content-box/border-box + padding/border + 非整数 scale/transform，采样换行与 DOM 行数一致且仅扣一次布局宽', { skip: skipBrowser }, async (t) => {
  const { browser } = await launchChromium();
  const server = await startProbeServer();
  try {
    const meta = browserMeta({
      text: 'AAAAAAAA', autoResize: 'NONE', layoutWidth: null, renderBox: null, singleLine: false,
      fontSize: 21.4, lineHeight: 25.68, expectedSampleOnly: true, projectedTranslation: true,
    });
    const cases = [
      { name: 'border-box-115', strictContentWidth: 115, width: 132.5, paddingX: 6.75, border: 2 },
      { name: 'content-box-115', strictContentWidth: 115, width: 115, paddingX: 7.25, border: 2 },
      // 旧 2.5px 边框样例：不硬编码取整结果或假定 115px，按实际 computed/几何测量并走同一真实 proof 链路。
      { name: 'legacy-2.5px-border', strictContentWidth: null, width: 132.7, paddingX: 6.4, border: 2.5 },
    ];
    const results = {};
    for (const testCase of cases) {
      const boxSizing = testCase.name === 'content-box-115' ? 'content-box' : 'border-box';
      server.setHtml(browserHtml({
        background: '#101820', fontSize: '29.3px', lineHeight: '35.16px', text: 'AAAAAAAA',
        css: 'margin:20px;color:#fff;text-align:center;word-break:break-all;transform:scale(1.137);transform-origin:left top;'
          + 'text-shadow:0 0 4px #fff;-webkit-text-stroke:1px #fff;text-decoration:underline 3px #fff;outline:2px solid #fff;'
          + 'box-sizing:' + boxSizing + ';width:' + testCase.width + 'px;padding:' + testCase.paddingX + 'px;'
          + 'border:' + testCase.border + 'px solid transparent;'
          + 'font-variation-settings:"wght" 400,"XTRA" 50,"YTLC" 500;',
        pageCss: '#sec{height:600px}',
      }));
      let visible = 0;
      let layout = null;
      const proof = await runBrowserTextProof(browser, server.baseUrl, {
        meta,
        inspectPage: async (page) => {
          visible = await textRegionVisibilityDiff(page, '#copy-a');
          layout = await page.evaluate((selector) => {
            const el = document.querySelector(selector);
            const st = getComputedStyle(el);
            const px = (value) => Number.parseFloat(value) || 0;
            const lineWidths = (range) => {
              const rects = [...range.getClientRects()].filter((rect) => rect.width > 0 && rect.height > 0)
                .map((rect) => ({ left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom }))
                .sort((a, b) => a.top - b.top || a.left - b.left);
              const lines = [];
              for (const rect of rects) {
                const line = lines.find((row) => Math.abs(row.top - rect.top) <= Math.max(2, (rect.bottom - rect.top) * 0.35));
                if (line) {
                  line.left = Math.min(line.left, rect.left);
                  line.right = Math.max(line.right, rect.right);
                  line.top = Math.min(line.top, rect.top);
                  line.bottom = Math.max(line.bottom, rect.bottom);
                } else lines.push({ ...rect });
              }
              return lines.map((line) => line.right - line.left);
            };
            const range = document.createRange();
            range.selectNodeContents(el);
            const rangeLineWidthsRaw = lineWidths(range);
            const previousTransform = el.style.transform;
            el.style.transform = 'none';
            const untransformedBox = el.getBoundingClientRect();
            const rangeLineWidthsUntransformed = lineWidths(range);
            el.style.transform = previousTransform;
            const paddingLeft = px(st.paddingLeft);
            const paddingRight = px(st.paddingRight);
            const borderLeft = px(st.borderLeftWidth);
            const borderRight = px(st.borderRightWidth);
            return {
              boxSizing: st.boxSizing,
              computedWidth: px(st.width),
              paddingLeft, paddingRight, borderLeft, borderRight,
              dpr: window.devicePixelRatio,
              fontSize: px(st.fontSize),
              transform: st.transform,
              untransformedBorderBoxWidth: untransformedBox.width,
              geometricContentWidth: untransformedBox.width - paddingLeft - paddingRight - borderLeft - borderRight,
              rangeLineWidthsRaw,
              rangeLineCountRaw: rangeLineWidthsRaw.length,
              rangeLineWidthsUntransformed,
              rangeLineCountUntransformed: rangeLineWidthsUntransformed.length,
            };
          }, '#copy-a');
        },
      });
      assertMeasuredProof(proof, testCase.name);
      assertTextVisible(visible, testCase.name);
      const info = proof[0].measured.fontInstance;
      assert.ok(info.expectedLineCount >= 2, testCase.name + ' 应为多行：' + JSON.stringify(info));
      assert.equal(layout.boxSizing, boxSizing);
      assert.equal(layout.dpr, 1);
      assert.equal(layout.fontSize, 29.3);
      assert.notEqual(layout.transform, 'none', testCase.name + ' 必须保留非整数 transform');
      assert.ok(Number.isFinite(layout.geometricContentWidth) && layout.geometricContentWidth > 0,
        testCase.name + ' 内容宽必须为正有限值：' + JSON.stringify(layout));
      if (testCase.strictContentWidth != null) {
        assert.equal(layout.paddingLeft, testCase.paddingX);
        assert.equal(layout.paddingRight, testCase.paddingX);
        assert.equal(layout.borderLeft, testCase.border);
        assert.equal(layout.borderRight, testCase.border);
        // 浏览器实际几何：untransformed 内容宽必须精确 115px（border-box/content-box 两种盒模型一致）。
        assert.equal(layout.geometricContentWidth, testCase.strictContentWidth,
          testCase.name + ' untransformed 内容宽必须精确 115px：' + JSON.stringify(layout));
      }
      assert.equal(info.domLineCount, info.expectedLineCount, testCase.name + ' DOM 行数与预期换行不一致');
      assert.equal(info.cloneLineCount, info.expectedLineCount, testCase.name + ' 采样克隆行数与预期换行不一致');
      assert.equal(layout.rangeLineCountRaw, info.expectedLineCount, testCase.name + ' 原 DOM Range 原始行数不一致');
      assert.equal(layout.rangeLineCountUntransformed, info.expectedLineCount, testCase.name + ' 原 DOM Range 去变换行数不一致');
      const fontScale = layout.fontSize / meta.nodes[1].fontInstance.fontSize;
      const domNormalizedUntransformed = layout.rangeLineWidthsUntransformed.map((width) => width / fontScale);
      assert.deepEqual(domNormalizedUntransformed, info.cloneLineWidths,
        testCase.name + ' 去变换 DOM Range 行宽必须与采样 clone 行宽一致');
      for (let index = 0; index < info.expectedLineWidths.length; index += 1) {
        const expectedWidth = info.expectedLineWidths[index];
        assert.ok(Math.abs(info.cloneLineWidths[index] - expectedWidth) <= Math.max(2, expectedWidth * 0.03),
          testCase.name + ' 第' + index + '行 clone/expected 宽超出既有 3% 容差');
      }
      t.diagnostic(testCase.name + ' 实际边框/内容宽/逐行宽：' + JSON.stringify({
        boxSizing: layout.boxSizing,
        computedWidth: layout.computedWidth,
        paddingLeft: layout.paddingLeft,
        paddingRight: layout.paddingRight,
        borderLeft: layout.borderLeft,
        borderRight: layout.borderRight,
        untransformedBorderBoxWidth: layout.untransformedBorderBoxWidth,
        geometricContentWidth: layout.geometricContentWidth,
        dpr: layout.dpr,
        rangeLineWidthsRaw: layout.rangeLineWidthsRaw,
        rangeLineWidthsUntransformed: layout.rangeLineWidthsUntransformed,
        cloneLineWidths: info.cloneLineWidths,
        expectedLineWidths: info.expectedLineWidths,
        ink: info.ink,
      }));
      results[testCase.name] = { info, layout, domNormalizedUntransformed };
    }
    const borderBox = results['border-box-115'];
    const contentBox = results['content-box-115'];
    assert.deepEqual(borderBox.layout.geometricContentWidth, contentBox.layout.geometricContentWidth,
      '两盒模型 untransformed 内容宽必须一致');
    assert.deepEqual(borderBox.layout.rangeLineWidthsRaw, contentBox.layout.rangeLineWidthsRaw,
      '两盒模型原 DOM Range 原始逐行宽必须一致');
    assert.deepEqual(borderBox.layout.rangeLineWidthsUntransformed, contentBox.layout.rangeLineWidthsUntransformed,
      '两盒模型原 DOM Range 去变换逐行宽必须一致');
    assert.deepEqual(borderBox.domNormalizedUntransformed, contentBox.domNormalizedUntransformed,
      '两盒模型 DOM 归一逐行宽必须一致');
    assert.deepEqual(borderBox.info.cloneLineWidths, contentBox.info.cloneLineWidths,
      '两盒模型采样 clone 逐行宽必须一致');
    assert.deepEqual(borderBox.info.expectedLineWidths, contentBox.info.expectedLineWidths,
      '两盒模型 expected 逐行宽必须一致');
    assert.deepEqual(borderBox.info.ink, contentBox.info.ink,
      '115px 两盒模型采样墨迹必须 deepEqual');
    assert.ok(borderBox.info.ink.w > 0 && borderBox.info.ink.h > 0, '115px 两组墨迹必须非空');
    // 旧 2.5px 边框样例不得与不同内容宽的 115px 样例做墨迹相等比较；仅保留其自身 proof/换行/墨迹非空断言。
    assert.ok(results['legacy-2.5px-border'].info.ink.w > 0 && results['legacy-2.5px-border'].info.ink.h > 0,
      '旧 2.5px 样例墨迹必须非空');
  } finally {
    await server.close();
    await browser.close();
  }
});

function statefulPageHtml(variationCss = 'font-variation-settings:"wght" 400,"XTRA" 50,"YTLC" 500;') {
  return browserHtml({
    background: '#101820', width: 156.4375, fontSize: '23.4375px', lineHeight: '30.22px', text: 'A',
    css: 'margin:20px auto;color:#fff;text-align:center;' + variationCss,
    pageCss: '#sec{height:1200px}',
    bodyPrefix: '<div style="height:600px"></div>'
      + '<div id="state-modal" popover="manual" style="position:fixed;left:620px;top:10px;width:120px;height:80px;margin:0;border:0;background:#223;color:#fff">modal</div>'
      + '<input id="state-focus" value="x" style="position:fixed;left:620px;top:100px;width:80px">',
  });
}

async function prepareStatefulPage() {
  const modal = document.getElementById('state-modal');
  modal.showPopover();
  document.getElementById('state-focus').focus();
  window.scrollTo(0, 300);
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  window.__stateBaseline = {
    open: modal.matches(':popover-open'), hidden: modal.hidden, inert: modal.inert,
    focus: document.activeElement?.id ?? null, scrollY: window.scrollY,
  };
}

async function assertCleanStatefulPage(page) {
  const fact = await page.evaluate(() => {
    const modal = document.getElementById('state-modal');
    return {
      open: modal.matches(':popover-open'), hidden: modal.hidden, inert: modal.inert,
      focus: document.activeElement?.id ?? null, scrollY: window.scrollY,
      residue: [...document.querySelectorAll('[id^="__c3-font-ink-"]')].map((node) => node.id),
      baseline: window.__stateBaseline,
    };
  });
  const { baseline, ...actual } = fact;
  assert.ok(baseline && typeof baseline.scrollY === 'number', '状态基线缺失');
  assert.deepEqual(actual, { ...baseline, residue: [] }, '采样后弹层/焦点/滚动状态必须保持且无 host/guard 残留');
}

function statefulMeta() {
  return browserMeta({
    text: 'A', autoResize: 'NONE', layoutWidth: 156.4375, renderBox: null, singleLine: true,
    fontSize: 23.4375, lineHeight: 30.22, expectedSampleOnly: true,
  });
}

test('浏览器测量隔离：成功测量后无采样残留且原弹层 open/hidden/inert/焦点/滚动状态保持', { skip: skipBrowser }, async () => {
  const { browser } = await launchChromium();
  const server = await startProbeServer();
  try {
    server.setHtml(statefulPageHtml());
    let inspected = false;
    const proof = await runBrowserTextProof(browser, server.baseUrl, {
      meta: statefulMeta(), afterLoad: prepareStatefulPage,
      inspectPage: async (page) => { await assertCleanStatefulPage(page); inspected = true; },
    });
    assert.equal(inspected, true);
    assertMeasuredProof(proof, '状态保持正例');
  } finally {
    await server.close();
    await browser.close();
  }
});

test('浏览器测量隔离：同宽错轴必拒（fatal）且无残留、原弹层/焦点/滚动状态保持', { skip: skipBrowser }, async () => {
  const { browser } = await launchChromium();
  const server = await startProbeServer();
  try {
    server.setHtml(statefulPageHtml('font-variation-settings:"wght" 400,"XTRA" 50,"YTLC" 100;'));
    let inspected = false;
    await assert.rejects(() => runBrowserTextProof(browser, server.baseUrl, {
      meta: statefulMeta(), afterLoad: prepareStatefulPage,
      inspectPage: async (page) => { await assertCleanStatefulPage(page); inspected = true; },
    }), (error) => error.fontInstanceFatal === true && /computed 轴|字体轴/.test(error.message));
    assert.equal(inspected, true);
  } finally {
    await server.close();
    await browser.close();
  }
});

test('浏览器测量隔离：注入截图异常必 fatal 且无残留、原弹层/焦点/滚动状态保持', { skip: skipBrowser }, async () => {
  const { browser } = await launchChromium();
  const server = await startProbeServer();
  try {
    server.setHtml(statefulPageHtml());
    let inspected = false;
    await assert.rejects(() => runBrowserTextProof(browser, server.baseUrl, {
      meta: statefulMeta(), afterLoad: prepareStatefulPage,
      preparePage: async (page) => {
        const original = page.locator.bind(page);
        page.locator = (selector, options) => {
          const locator = original(selector, options);
          if (typeof selector === 'string' && selector.startsWith('#__c3-font-ink-')) {
            return new Proxy(locator, {
              get(target, prop) {
                if (prop === 'screenshot') return async () => { throw new Error('injected screenshot failure'); };
                const value = Reflect.get(target, prop, target);
                return typeof value === 'function' ? value.bind(target) : value;
              },
            });
          }
          return locator;
        };
      },
      inspectPage: async (page) => { await assertCleanStatefulPage(page); inspected = true; },
    }), (error) => error.fontInstanceFatal === true && /injected screenshot failure|可变实例验证异常/.test(error.message));
    assert.equal(inspected, true);
  } finally {
    await server.close();
    await browser.close();
  }
});


test('E 缺译占位合同：静态与多轴缺占位字符时 measureLocale/projectMeta→liveTextProof 正例、非缺译失败、占位溢出仍拦', { skip: combineSkip(skipWithoutPlaywright(), skipWithoutPngjs()) }, async () => {
  const { browser } = await launchChromium();
  const tempRoot = mkdtempSync(join(tmpdir(), 'onepage-e-untranslated-'));
  const roots = [];
  const makeRoot = () => { const dir = join(tempRoot, 'case-' + roots.length); mkdirSync(dir, { recursive: true }); roots.push(dir); return dir; };
  try {
    for (const item of [
      { name: 'static', targetBytes: FIXTURE_FALLBACK },
      { name: 'multi', targetBytes: FIXTURE_PROBE },
    ]) {
      const fixture = prepareLocaleFixture({
        baseBytes: FIXTURE_PROBE, targetBytes: item.targetBytes, missingTranslation: true,
        baseStyle: 'Wide', basePS: 'InstanceProbe-Wide',
      });
      fixture.locale.lang = 'en'; fixture.locale.tag = 'en'; fixture.locale.filterCases = [];
      const row = fixture.locale.rows.find((entry) => entry.id === 'copy-a');
      assert.equal(row.untranslated, true, item.name);
      assert.equal(row.text, '—', item.name);
      assert.ok(row.targetFont, item.name + ' prepareLocale 仍保留实际显示字体取证');
      assert.deepEqual(row.targetFont.resources[0].coveredChars, [], item.name + ' 目标字体确实缺占位字符');
      row.box = { x: 0, y: 0, w: 400, h: 500 };
      const baseMeta = { ...fixture.meta, nodes: [{ ...fixture.meta.nodes[0], fontInstance: {
        expectedAxes: { wght: 400, XTRA: 100, YTLC: 500 }, firstAlias: 'base-alias',
        postscript: 'InstanceProbe-Wide', family: 'Instance Probe', fontSize: 100,
      } }] };
      const overlayBaseMeta = { ...baseMeta, nodes: [
        { ...baseMeta.nodes[0], ancestors: ['sec', 'modal-node'] },
      ] };
      const overlayScreen = { end: 'pc', nodeId: null, overlayNodeId: 'modal-node', textMasks: [] };
      // 缺译行可丢失 targetFont：projectLocaleMeta 仍投影占位文本并清掉基础 fontInstance。
      const rowsNoTarget = fixture.locale.rows.map((entry) => {
        const copy = structuredClone(entry);
        delete copy.targetFont;
        return copy;
      });
      const projected = projectLocaleMeta(baseMeta, { ...fixture.locale, rows: rowsNoTarget });
      assert.equal(projected.nodes[0].text, '—', item.name);
      assert.equal(projected.nodes[0].untranslated, true, item.name);
      assert.equal(projected.nodes[0].fontInstance, undefined, item.name);

      // 真实 prepareLocale → measureLocale：无 targetFont 的占位行也不做字体/覆盖/轴/CDP 检查，仍保留溢出入账。
      const root = makeRoot();
      materializeLocalePage(root, fixture.locale, { overlayId: 'modal-node' });
      const measured = await measureLocale(browser, root, { ...fixture.locale, rows: rowsNoTarget }, { ends: ['pc'] });
      const measuredRows = measured.flatMap((state) => state.rows).filter((entry) => entry.id === 'copy-a');
      assert.ok(measuredRows.length >= 1, item.name + ' 缺译行仍须参与 measureLocale');
      assert.equal(measuredRows.every((entry) => entry.fontLoaded), true, item.name);

      const served = await serveStaticRoot(root);
      const context = await browser.newContext({ viewport: { width: 800, height: 400 }, deviceScaleFactor: 1 });
      try {
        const page = await context.newPage();
        await page.goto(served.url + '/en.html');
        await page.evaluate(() => document.fonts.ready);
        const proof = await liveTextProof(page, context, { end: 'pc', nodeId: 'sec', domId: 'sec', textMasks: [] }, projected);
        assert.equal(proof.length, 1, item.name);
        assert.equal(proof[0].deferred, 'untranslated-placeholder', item.name);
        assert.ok(proof[0].rect[2] > 0 && proof[0].rect[3] > 0, item.name + ' 应为元素盒遮罩');

        // 真实 overlayNodeId + 缺译占位正例：投影 meta 带 localeProjection；E 调用方校验 deferred 类型匹配缺译行。
        const projectedOverlay = projectLocaleMeta(overlayBaseMeta, { ...fixture.locale, rows: rowsNoTarget });
        assert.equal(projectedOverlay.localeProjection, true, item.name);
        const overlayProof = await liveTextProof(page, context, overlayScreen, projectedOverlay);
        assert.equal(overlayProof.length, 1, item.name);
        assert.equal(overlayProof[0].deferred, 'untranslated-placeholder', item.name);
        assert.equal(judgeOverlayLiveTextDeferred(overlayProof, projectedOverlay, { end: 'pc', nodeId: 'modal-node' }), true, item.name);
        assert.equal(judgeOverlayLiveTextDeferred([{ domId: 'copy-a', deferred: 'input-placeholder' }], projectedOverlay, { end: 'pc', nodeId: 'modal-node' }), true, item.name);

        // 非缺译同条件：同一 DOM 仍带 data-untranslated 标记，但 trace.untranslated=false，
        // 正常译文不得借标记绕过字体检查/走 deferred。
        const translatedRows = fixture.locale.rows.map((entry) => ({ ...structuredClone(entry), untranslated: false }));
        const translatedRow = translatedRows.find((entry) => entry.id === 'copy-a');
        const translatedMeta = projectLocaleMeta(baseMeta, { ...fixture.locale, rows: translatedRows });
        assert.equal(translatedMeta.nodes[0].untranslated, false, item.name);
        const expectedLiveError = item.name === 'multi'
          ? /已声明资源栈不覆盖活文字全部字符/
          : /同版文字、真实字体或设计几何未通过，不遮罩/;
        await assert.rejects(() => liveTextProof(page, context, { end: 'pc', nodeId: 'sec', domId: 'sec', textMasks: [] }, translatedMeta), expectedLiveError, item.name);
        // 真实 overlayNodeId 下已译行同样失败，且 localeProjection 禁止 font-deferred。
        const translatedOverlay = projectLocaleMeta(overlayBaseMeta, { ...fixture.locale, rows: translatedRows });
        assert.equal(translatedOverlay.localeProjection, true, item.name);
        await assert.rejects(() => liveTextProof(page, context, overlayScreen, translatedOverlay), expectedLiveError, item.name);
        // E 调用方 deferred 合同：font-deferred 拒，untranslated-placeholder 必须对得上缺译行。
        assert.throws(() => judgeOverlayLiveTextDeferred([{ domId: 'copy-a', deferred: 'font-deferred' }], projectedOverlay, { end: 'pc', nodeId: 'modal-node' }),
          /外语弹层禁止 deferred：font-deferred/);
        assert.throws(() => judgeOverlayLiveTextDeferred([{ domId: 'copy-a', deferred: 'untranslated-placeholder' }], translatedOverlay, { end: 'pc', nodeId: 'modal-node' }),
          /不合法 deferred：untranslated-placeholder 与缺译行不匹配/);
        await assert.rejects(() => verifyLocaleFontRows(page, context, [translatedRow]),
          /外语目标已声明资源栈不覆盖显示文字/);
        const missingTarget = structuredClone(translatedRow);
        delete missingTarget.targetFont;
        assert.throws(() => judgeLocaleFontRow(missingTarget, {
          computedFontFamily: 'x,sans-serif', computedVariation: 'normal',
        }), /外语已译行缺目标字体证据/);
        await assert.rejects(() => verifyLocaleFontRows({}, {}, [missingTarget]), /外语已译行缺目标字体证据/);

        // 缺译占位溢出仍拦（元素盒/溢出检查不被缺译豁免）。
        materializeLocalePage(root, fixture.locale, {
          cssOverride: 'html:lang(en) #copy-a{width:2px !important;white-space:nowrap !important;overflow:hidden !important;}',
        });
        const overflowPage = await context.newPage();
        await overflowPage.goto(served.url + '/en.html?overflow=1');
        await overflowPage.evaluate(() => document.fonts.ready);
        await assert.rejects(() => liveTextProof(overflowPage, context, { end: 'pc', nodeId: 'sec', domId: 'sec', textMasks: [] }, projected),
          /同版文字或溢出未通过，不遮罩/);
        await overflowPage.close();
      } finally {
        await context.close();
        await served.close();
      }
      // 缺译占位行 judge/verify 原合同跳过（不需要页面/context）。
      assert.equal(judgeLocaleFontRow({ ...row, untranslated: true, targetFont: undefined }, {}).skipped, true, item.name);
      assert.deepEqual(await verifyLocaleFontRows({}, {}, [{ ...row, untranslated: true, targetFont: undefined }]), [], item.name);
    }

    // 混合一缺译一正常译文弹层：正常行不得借同层缺译/deferred 回退被放过。
    const mixedRoot = makeRoot();
    writeFileSync(join(mixedRoot, 'mixed.html'), '<!doctype html><html lang="en"><body style="margin:0;background:#101820">'
      + '<section id="sec" style="position:relative;width:800px;height:400px">'
      + '<div id="modal-node" data-overlay style="position:relative;width:800px;height:400px">'
      + '<p id="copy-a" data-untranslated style="margin:20px;color:#fff;font-family:sans-serif;font-size:23px">—</p>'
      + '<p id="copy-b" data-untranslated style="margin:20px;color:#fff;font-family:sans-serif;font-size:23px">A</p>'
      + '</div></section></body></html>');
    const mixedServed = await serveStaticRoot(mixedRoot);
    const mixedContext = await browser.newContext({ viewport: { width: 800, height: 400 }, deviceScaleFactor: 1 });
    try {
      const mixedPage = await mixedContext.newPage();
      await mixedPage.goto(mixedServed.url + '/mixed.html');
      await mixedPage.evaluate(() => document.fonts.ready);
      const mixedMeta = {
        localeProjection: true,
        nodes: [
          { end: 'pc', nodeId: 'sec', domId: 'sec', role: 'sec', module: null, text: null },
          { end: 'pc', nodeId: 'copy-a', domId: 'copy-a', role: 'copy', module: 'sec', text: '—',
            untranslated: true, ancestors: ['sec', 'modal-node'] },
          { end: 'pc', nodeId: 'copy-b', domId: 'copy-b', role: 'copy', module: 'sec', text: 'A',
            untranslated: false, ancestors: ['sec', 'modal-node'] },
        ],
      };
      await assert.rejects(() => liveTextProof(mixedPage, mixedContext,
        { end: 'pc', nodeId: null, overlayNodeId: 'modal-node', textMasks: [] }, mixedMeta),
      /同版文字、真实字体或设计几何未通过，不遮罩：copy-b/);
    } finally {
      await mixedContext.close();
      await mixedServed.close();
    }
  } finally {
    await browser.close();
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('E 主字体缺字节不提升备用；已译缺 targetFont/alias 拒绝；畸形静态资源 fail closed，合法静态与隐藏行正反例', async () => {
  // 主资源字节缺失 + 备用字节存在：直接失败，不可静默提升备用。
  assert.throws(() => prepareLocaleFixture({
    baseBytes: FIXTURE_PROBE, targetBytes: FIXTURE_FALLBACK, fallbackBytes: FIXTURE_FALLBACK,
    translation: 'A', omitTargetPayload: true,
  }), /外语目标主字体缺字节/);

  const base = prepareLocaleFixture({ baseBytes: FIXTURE_PROBE, targetBytes: FIXTURE_FALLBACK, translation: '字' });
  const baseRow = base.locale.rows.find((entry) => entry.id === 'copy-a');
  const baseMeta = { ...base.meta, nodes: [{ ...base.meta.nodes[0], fontInstance: {
    expectedAxes: { wght: 400, XTRA: 100, YTLC: 500 }, firstAlias: 'base-alias',
    postscript: 'InstanceProbe-Wide', family: 'Instance Probe', fontSize: 100,
  } }] };
  // 合法静态目标：证据完整才允许清基础 fontInstance；合法静态补字栈保留通过。
  assert.equal(projectLocaleMeta(baseMeta, base.locale).nodes[0].fontInstance, undefined);
  const staticFallback = prepareLocaleFixture({
    baseBytes: FIXTURE_PROBE, targetBytes: FIXTURE_FALLBACK, fallbackBytes: FIXTURE_FALLBACK,
    translation: 'A',
  });
  const staticFallbackRow = staticFallback.locale.rows.find((entry) => entry.id === 'copy-a');
  assert.equal(staticFallbackRow.targetFont.resources.length, 2);
  assert.equal(projectLocaleMeta(baseMeta, staticFallback.locale).nodes[0].fontInstance, undefined);
  // 畸形静态资源逐项拒绝。
  for (const [mutate, pattern] of [
    [(row) => { delete row.targetFont.resources; }, /静态\/仅 wght 缺资源覆盖证据/],
    [(row) => { delete row.targetFont.resources[0].coveredChars; }, /资源证据不完整/],
    [(row) => { delete row.targetFont.resources[0].postscriptAliases; }, /资源证据不完整/],
    [(row) => { row.targetFont.resources[0].postscriptAliases = []; }, /资源证据不完整/],
    [(row) => { delete row.targetFont.resources[0].identityMode; }, /资源证据不完整/],
    [(row) => { row.targetFont.resources[0].expectedAxes = { wght: 400 }; }, /静态\/仅 wght 资源不得携带多轴预期/],
    [(row) => { row.targetFont.identityMode = 'multi-axis'; }, /多轴缺预期轴或资源覆盖证据/],
    [(row) => { row.targetFont.resources[0].identityMode = 'multi-axis'; row.targetFont.resources[0].expectedAxes = { wght: 400 }; }, /静态\/仅 wght 目标资源栈含多轴资源证据/],
    [(row) => { delete row.targetFont; }, /缺已读字体身份证据/],
  ]) {
    const rows = base.locale.rows.map((entry) => {
      const copy = structuredClone(entry);
      mutate(copy);
      return copy;
    });
    assert.throws(() => projectLocaleMeta(baseMeta, { ...base.locale, rows }), pattern);
  }
  // 合法隐藏行：无 targetFont 也按原合同原样返回。
  const hiddenRows = base.locale.rows.map((entry) => {
    const copy = structuredClone(entry);
    copy.hidden = true;
    delete copy.targetFont;
    return copy;
  });
  const hidden = projectLocaleMeta(baseMeta, { ...base.locale, rows: hiddenRows });
  assert.equal(hidden.nodes[0].text, baseMeta.nodes[0].text);
  // 已译生产行丢 targetFont 或 alias：judge/verify 必须失败，不静默跳过。
  for (const mutate of [
    (row) => { delete row.targetFont; },
    (row) => { delete row.targetFont.alias; },
  ]) {
    const translated = structuredClone(baseRow);
    translated.untranslated = false;
    mutate(translated);
    assert.throws(() => judgeLocaleFontRow(translated, { computedFontFamily: 'x,sans-serif', computedVariation: 'normal' }),
      /外语已译行缺目标字体证据/);
    await assert.rejects(() => verifyLocaleFontRows({}, {}, [translated]), /外语已译行缺目标字体证据/);
  }
});

test('浏览器投影对照：适配后固定 px 行高、多行字距收紧与 font-scale 成功，错轴仍失败', { skip: skipBrowser }, async () => {
  const { browser } = await launchChromium();
  const server = await startProbeServer();
  try {
    const meta = browserMeta({
      text: 'AAAAAAAA', autoResize: 'WIDTH_AND_HEIGHT', layoutWidth: null, renderBox: null, singleLine: true,
      fontSize: 33, lineHeight: 50, letterSpacing: 0, expectedSampleOnly: true, projectedTranslation: true,
    });
    const htmlFor = (variation) => browserHtml({
      background: '#101820', text: 'AAAAAAAA', fontSize: '26.4px', lineHeight: '42px',
      css: 'margin:20px;color:#fff;width:100px;white-space:normal;word-break:break-all;letter-spacing:-0.42px;' + variation,
      pageCss: '#sec{height:600px}',
    });
    server.setHtml(htmlFor('font-variation-settings:"wght" 400,"XTRA" 50,"YTLC" 500;'));
    let computed = null;
    const proof = await runBrowserTextProof(browser, server.baseUrl, {
      meta,
      inspectPage: async (page) => {
        computed = await page.evaluate(() => {
          const style = getComputedStyle(document.getElementById('copy-a'));
          return { fontSize: style.fontSize, lineHeight: style.lineHeight, letterSpacing: style.letterSpacing, whiteSpace: style.whiteSpace };
        });
      },
    });
    assertMeasuredProof(proof, '投影适配对照');
    assert.equal(computed.fontSize, '26.4px');
    assert.equal(computed.lineHeight, '42px');
    assert.equal(computed.letterSpacing, '-0.42px');
    assert.equal(computed.whiteSpace, 'normal');
    assert.equal(meta.nodes[1].fontInstance.autoWidth, true, '保留原源 auto 单行合同');
    assert.equal(meta.nodes[1].fontInstance.singleLine, true, '保留原源 auto 单行合同');
    assert.equal(meta.nodes[1].fontInstance.projectedTranslation, true, '投影标记须在源 meta.fontInstance 上严格为 true');
    const info = proof[0].measured.fontInstance;
    assert.ok(info.expectedLineCount >= 2, 'expected 对照必须为多行：' + JSON.stringify(info));
    assert.equal(info.domLineCount, info.expectedLineCount, '原 DOM 行数须等于 expected 多行：' + JSON.stringify(info));
    assert.equal(info.cloneLineCount, info.expectedLineCount, 'actual 采样行数须等于 expected 多行：' + JSON.stringify(info));
    assert.equal(info.domLineWidths.length, info.expectedLineCount, '原 DOM 逐行宽数量：' + JSON.stringify(info));
    assert.equal(info.cloneLineWidths.length, info.expectedLineCount, 'actual 逐行宽数量：' + JSON.stringify(info));
    for (let i = 0; i < info.expectedLineWidths.length; i += 1) {
      const expectedWidth = info.expectedLineWidths[i];
      assert.ok(Number.isFinite(expectedWidth) && expectedWidth > 0, 'expected 逐行宽必须为正有限数：' + JSON.stringify(info));
      const tol = Math.max(2, expectedWidth * 0.03);
      assert.ok(Number.isFinite(info.domLineWidths[i]) && Math.abs(info.domLineWidths[i] - expectedWidth) <= tol,
        '原 DOM 归一化逐行宽与 expected 偏差超限（行 ' + i + '）：' + JSON.stringify(info));
      assert.ok(Number.isFinite(info.cloneLineWidths[i]) && Math.abs(info.cloneLineWidths[i] - expectedWidth) <= tol,
        'actual 归一化逐行宽与 expected 偏差超限（行 ' + i + '）：' + JSON.stringify(info));
    }

    server.setHtml(htmlFor('font-variation-settings:"wght" 400,"XTRA" 50,"YTLC" 100;'));
    await assert.rejects(() => runBrowserTextProof(browser, server.baseUrl, { meta }),
      (error) => error.fontInstanceFatal === true && /computed 轴|字体轴/.test(error.message));
  } finally {
    await server.close();
    await browser.close();
  }
});
