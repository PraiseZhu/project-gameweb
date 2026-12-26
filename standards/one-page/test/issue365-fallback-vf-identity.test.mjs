import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { prepareLocale } from '../src/e-multilang/locale-html.mjs';
import { projectLocaleMeta } from '../src/e-multilang/overlay-proof.mjs';
import { verifyLocaleFontRows } from '../src/e-multilang/e-check.mjs';
import { inspectFontBytes } from '../src/font-identity.mjs';
import {
  familyAliasesForResource,
  matchesPlatformFontResource,
  postscriptAliasesForResource,
} from '../src/font-instance.mjs';
import { PACK_FILES, endFile } from '../src/handoff-check.mjs';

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

function cmapTable(chars = 'A字') {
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

function syntheticFont({ family, weight = 400, axes = null, instances = [], nameRecords, omitPostScript = false }) {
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
    ['cmap', cmapTable('A字')],
    ['maxp', maxp],
    ['name', nameTable(records)],
  ];
  if (axes) tables.push(['fvar', fvarTable(axes, instances, { omitPostScript })]);
  return buildSfnt(tables);
}

// ---------- Noto Serif KR 可变字体（nameID 16/1/25 + 200..900 命名实例）----------

const KR_NAMES = [
  { nameID: 1, value: 'Noto Serif KR ExtraLight' },
  { nameID: 16, value: 'Noto Serif KR' },
  { nameID: 2, value: 'Regular' },
  { nameID: 4, value: 'Noto Serif KR Regular' },
  { nameID: 6, value: 'NotoSerifKR-ExtraLight' },
  { nameID: 25, value: 'NotoSerifKR' },
  { nameID: 200, value: 'ExtraLight' },
  { nameID: 201, value: 'NotoSerifKR-ExtraLight' },
  { nameID: 202, value: 'Regular' },
  { nameID: 203, value: 'NotoSerifKR-Regular' },
  { nameID: 204, value: 'Medium' },
  { nameID: 205, value: 'NotoSerifKR-Medium' },
  { nameID: 206, value: 'SemiBold' },
  { nameID: 207, value: 'NotoSerifKR-SemiBold' },
  { nameID: 208, value: 'Bold' },
  { nameID: 209, value: 'NotoSerifKR-Bold' },
];

const KR_AXES = [{ tag: 'wght', min: 200, default: 200, max: 900 }];
const KR_INSTANCES = [
  { subfamilyNameID: 200, postScriptNameID: 201, coords: [200] },
  { subfamilyNameID: 202, postScriptNameID: 203, coords: [400] },
  { subfamilyNameID: 204, postScriptNameID: 205, coords: [500] },
  { subfamilyNameID: 206, postScriptNameID: 207, coords: [600] },
  { subfamilyNameID: 208, postScriptNameID: 209, coords: [700] },
];

function krVariableFont({ omitPostScript = false } = {}) {
  return syntheticFont({
    family: 'Noto Serif KR',
    axes: KR_AXES,
    instances: KR_INSTANCES,
    nameRecords: KR_NAMES,
    omitPostScript,
  });
}

const WEIGHT_NAMES = [
  [400, 'Regular'],
  [500, 'Medium'],
  [600, 'SemiBold'],
  [700, 'Bold'],
];

// ---------- 1. inspectFontBytes + familyAliases + PS 前缀别名 ----------

test('issue365: inspectFontBytes 保留 nameID 16/1 族名别名与 nameID 25 变体 PS 前缀', () => {
  const identity = inspectFontBytes(krVariableFont());
  assert.equal(identity.ok, true);
  assert.equal(identity.variable, true);
  assert.equal(identity.family, 'Noto Serif KR');
  assert.ok(identity.familyAliases.includes('Noto Serif KR'));
  assert.ok(identity.familyAliases.includes('Noto Serif KR ExtraLight'));
  assert.equal(identity.variationsPostscriptPrefix, 'NotoSerifKR');

  const aliases = familyAliasesForResource({ identity });
  assert.deepEqual(aliases, ['Noto Serif KR', 'Noto Serif KR ExtraLight']);
  assert.deepEqual(familyAliasesForResource({ identity: null }), []);

  const staticIdentity = inspectFontBytes(syntheticFont({ family: 'Static KR', axes: null }));
  assert.equal(staticIdentity.variationsPostscriptPrefix, null);
  assert.deepEqual(staticIdentity.familyAliases, ['Static KR']);
});

test('issue365: 无 fvar.postScriptNameID 仍按目标字重生成 nameID 25 前缀 PS 别名且不泄漏其他字重', () => {
  const identity = inspectFontBytes(krVariableFont({ omitPostScript: true }));
  assert.equal(identity.fvarCorrupt, false);
  assert.equal(identity.variationsPostscriptPrefix, 'NotoSerifKR');
  assert.ok(identity.namedInstances.every((item) => item.postScriptNameID === null));

  const allTargetAliases = ['NotoSerifKR-Regular', 'NotoSerifKR-Medium', 'NotoSerifKR-SemiBold', 'NotoSerifKR-Bold'];
  for (const [weight, name] of WEIGHT_NAMES) {
    const aliases = postscriptAliasesForResource({ identity, weight });
    assert.ok(aliases.includes('NotoSerifKR-' + name), 'wght ' + weight + ' 应包含 NotoSerifKR-' + name);
    for (const other of allTargetAliases) {
      if (other === 'NotoSerifKR-' + name) continue;
      assert.equal(aliases.includes(other), false, 'wght ' + weight + ' 不得泄漏 ' + other);
    }
  }
  assert.deepEqual(postscriptAliasesForResource({ identity, weight: 550 }),
    [identity.postscript, 'Noto-Serif-KR']);
});

// ---------- 2. 真实 prepareLocale：fallback 可变字体全字重 ----------

const FIXTURE_PROBE = readFileSync(new URL('./fixtures/fonts/instance-probe.ttf', import.meta.url));
const FIXTURE_FALLBACK = readFileSync(new URL('./fixtures/fonts/instance-probe-fallback.ttf', import.meta.url));

function prepareLocaleFixture({ baseBytes, targetBytes, fallbackBytes = null, weight = 400, translation = 'A' }) {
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
      characters: 'A', fontFamily: 'Instance Probe', fontWeight: weight, fontStyle: 'Wide',
      fontPostScriptName: 'InstanceProbe-Wide', fontSize: 100, lineHeight: 120, autoResize: 'WIDTH_AND_HEIGHT',
    },
  };
  const fonts = {
    faces: [{
      key: 'Instance Probe/' + weight,
      locations: [{ end: 'pc', nodeId: 't1' }],
      langs: { cn: { resource: 'base', digest: baseSha }, en: { resource: 'target', digest: targetSha } },
      ...(fallbackBytes ? { substitution: { reason: '合成补字测试', fallbacks: ['fallback'] } } : {}),
    }, ...(weight !== 400 ? [{
      key: 'Instance Probe/400', locations: [],
      langs: { en: { resource: 'target', digest: targetSha } },
    }] : [])],
    resources: {
      base: resource('resources/fonts/base.ttf', baseSha, { min: 100, max: 900 }),
      target: resource('resources/fonts/target.ttf', targetSha, { min: 100, max: 900 }),
      ...(fallbackBytes ? { fallback: resource('resources/fonts/fallback.ttf', fallbackSha) } : {}),
    },
  };
  const b3 = {
    payloads: new Map([
      [PACK_FILES.fonts, JSON.stringify(fonts)],
      [PACK_FILES.translations, JSON.stringify({
        matched: [{ end: 'pc', nodeId: 't1', characters: 'A', byLang: { en: translation } }], pending: [],
      })],
      [PACK_FILES.assets, JSON.stringify({ assets: [], retained: [] })],
      [endFile('pc'), JSON.stringify({ inventory: { nodes: [node], relations: [], attachments: {} } })],
      ['resources/fonts/base.ttf', baseBytes],
      ['resources/fonts/target.ttf', targetBytes],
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

test('issue365: prepareLocale 补位可变字体缺 axes 仍输出 wght 全范围 @font-face 与 familyAliases/PS 别名', () => {
  const fallbackBytes = krVariableFont({ omitPostScript: true });
  for (const [weight, name] of WEIGHT_NAMES) {
    const { locale } = prepareLocaleFixture({
      baseBytes: FIXTURE_PROBE,
      targetBytes: FIXTURE_FALLBACK,
      fallbackBytes,
      weight,
    });
    const row = locale.rows.find((item) => item.id === 'copy-a');
    assert.equal(row.untranslated, false);
    assert.equal(row.targetFont.resources.length, 2);
    const fallbackResource = row.targetFont.resources[1];
    assert.equal(fallbackResource.primary, false);
    assert.ok(fallbackResource.familyAliases.includes('Noto Serif KR'));
    assert.ok(fallbackResource.familyAliases.includes('Noto Serif KR ExtraLight'));
    const psAliases = fallbackResource.postscriptAliases;
    assert.ok(psAliases.includes('NotoSerifKR-' + name), 'wght ' + weight + ' 应含 NotoSerifKR-' + name);
    for (const [otherWeight, otherName] of WEIGHT_NAMES) {
      if (otherWeight === weight) continue;
      assert.equal(psAliases.includes('NotoSerifKR-' + otherName), false,
        'wght ' + weight + ' 不得混入 ' + otherName);
    }
    // CSS @font-face：配置未写 axes 的 fallback VF 不得退化成单字重。
    const faceRule = [...locale.rules].find((rule) => rule.startsWith('@font-face{font-family:' + fallbackResource.alias + ';'));
    assert.ok(faceRule, '应存在补位字体 @font-face');
    assert.match(faceRule, /font-weight:200 900;/);

    // 平台族名返回 nameID 1（Noto Serif KR ExtraLight）时，正确字重仍放行。
    assert.equal(matchesPlatformFontResource(fallbackResource, {
      familyName: 'Noto Serif KR ExtraLight',
      postScriptName: 'NotoSerifKR-' + name,
    }), true);
  }
});

// ---------- 3. 严禁放宽门禁的反例 ----------

test('issue365: matchesPlatformFontResource 严格拦截错字重与异族字体', () => {
  const fallbackBytes = krVariableFont({ omitPostScript: true });
  const byWeight = {};
  for (const [weight] of WEIGHT_NAMES) {
    const { locale } = prepareLocaleFixture({
      baseBytes: FIXTURE_PROBE, targetBytes: FIXTURE_FALLBACK, fallbackBytes, weight,
    });
    const row = locale.rows.find((item) => item.id === 'copy-a');
    byWeight[weight] = row.targetFont.resources[1];
  }

  // 目标 700：400/500/600 必须被拒。
  for (const other of ['Regular', 'Medium', 'SemiBold']) {
    assert.equal(matchesPlatformFontResource(byWeight[700], {
      familyName: 'Noto Serif KR ExtraLight',
      postScriptName: 'NotoSerifKR-' + other,
    }), false, '目标 700 必须拒绝 ' + other);
  }
  assert.equal(matchesPlatformFontResource(byWeight[700], {
    familyName: 'Noto Serif KR ExtraLight',
    postScriptName: 'NotoSerifKR-Bold',
  }), true);

  // 目标 500：700 必须被拒。
  assert.equal(matchesPlatformFontResource(byWeight[500], {
    familyName: 'Noto Serif KR ExtraLight',
    postScriptName: 'NotoSerifKR-Bold',
  }), false, '目标 500 必须拒绝 Bold');
  assert.equal(matchesPlatformFontResource(byWeight[500], {
    familyName: 'Noto Serif KR ExtraLight',
    postScriptName: 'NotoSerifKR-Medium',
  }), true);

  // 异族 familyName / 异族 postScriptName 必须被拒。
  assert.equal(matchesPlatformFontResource(byWeight[700], {
    familyName: 'Other Serif KR ExtraLight',
    postScriptName: 'NotoSerifKR-Bold',
  }), false, '异族 familyName 必须拒绝');
  assert.equal(matchesPlatformFontResource(byWeight[700], {
    familyName: 'Noto Serif KR ExtraLight',
    postScriptName: 'OtherSerifKR-Bold',
  }), false, '异族 PS 必须拒绝');
});

function mockFontVerifyEnv({ fonts, expectedWeight = 700, loaded = true }) {
  const page = {
    locator() {
      return { evaluate: async () => ({ loaded, fontWeight: expectedWeight }) };
    },
  };
  const session = {
    send: async (method) => {
      if (method === 'DOM.getDocument') return { root: { nodeId: 1 } };
      if (method === 'DOM.querySelector') return { nodeId: 2 };
      if (method === 'CSS.getPlatformFontsForNode') return { fonts };
      return {};
    },
    detach: async () => {},
  };
  return { page, context: { newCDPSession: async () => session } };
}

function verifyRow(weight = 700) {
  const fallbackBytes = krVariableFont({ omitPostScript: true });
  const { locale } = prepareLocaleFixture({
    baseBytes: FIXTURE_PROBE, targetBytes: FIXTURE_FALLBACK, fallbackBytes, weight,
  });
  const row = locale.rows.find((item) => item.id === 'copy-a');
  const targetFont = structuredClone(row.targetFont);
  // 正例走补位可变字体：主资源不覆盖文字，补位资源覆盖。
  targetFont.resources[0].coveredChars = [];
  targetFont.resources[1].coveredChars = ['字'];
  return {
    id: 'copy-test',
    text: '字',
    untranslated: false,
    targetFont,
  };
}

test('issue365: verifyLocaleFontRows mock CDP 正例放行，错字重/系统回退/畸形 familyAliases 全拦截', async () => {
  const row = verifyRow(700);
  assert.ok(row.targetFont.resources[1].postscriptAliases.includes('NotoSerifKR-Bold'));

  const positive = mockFontVerifyEnv({
    fonts: [{
      familyName: 'Noto Serif KR ExtraLight',
      postScriptName: 'NotoSerifKR-Bold',
      isCustomFont: true,
      glyphCount: 6,
    }],
  });
  const proofs = await verifyLocaleFontRows(positive.page, positive.context, [row]);
  assert.equal(proofs.length, 1);
  assert.equal(proofs[0].matched[0], row.targetFont.resources[1].alias);

  const wrongWeight = mockFontVerifyEnv({
    fonts: [{
      familyName: 'Noto Serif KR ExtraLight',
      postScriptName: 'NotoSerifKR-Regular',
      isCustomFont: true,
      glyphCount: 6,
    }],
  });
  await assert.rejects(() => verifyLocaleFontRows(wrongWeight.page, wrongWeight.context, [row]),
    /外语目标字体身份不匹配（未声明或同族错 PS）/);

  const systemFallback = mockFontVerifyEnv({
    fonts: [{
      familyName: 'Noto Serif KR ExtraLight',
      postScriptName: 'NotoSerifKR-Bold',
      isCustomFont: false,
      glyphCount: 6,
    }],
  });
  await assert.rejects(() => verifyLocaleFontRows(systemFallback.page, systemFallback.context, [row]),
    /外语目标发生系统字体回退/);

  const malformed = structuredClone(row);
  malformed.targetFont.resources[1].familyAliases = [];
  const malformedEnv = mockFontVerifyEnv({
    fonts: [{
      familyName: 'Noto Serif KR ExtraLight',
      postScriptName: 'NotoSerifKR-Bold',
      isCustomFont: true,
      glyphCount: 6,
    }],
  });
  await assert.rejects(() => verifyLocaleFontRows(malformedEnv.page, malformedEnv.context, [malformed]),
    /外语目标字体资源缺别名\/覆盖依据/);
});

test('issue365: projectLocaleMeta 对畸形 familyAliases 空数组/空串 fail closed', () => {
  const fallbackBytes = krVariableFont({ omitPostScript: true });
  const { locale, meta } = prepareLocaleFixture({
    baseBytes: FIXTURE_PROBE, targetBytes: FIXTURE_FALLBACK, fallbackBytes, weight: 700,
  });
  // 合法基线可以投影。
  assert.doesNotThrow(() => projectLocaleMeta(meta, locale));
  for (const bad of [[], ['']]) {
    const broken = structuredClone(locale);
    broken.rows.find((item) => item.id === 'copy-a').targetFont.resources[0].familyAliases = bad;
    assert.throws(() => projectLocaleMeta(meta, broken), /外语目标资源证据不完整/);
  }
});
