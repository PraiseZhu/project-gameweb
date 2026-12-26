import assert from 'node:assert/strict';
import { test } from 'node:test';
import { verifyLocaleFontRows } from '../src/e-multilang/e-check.mjs';
import { inspectFontBytes } from '../src/font-identity.mjs';
import {
  familyAliasesForResource,
  matchesPlatformFontResource,
  postscriptAliasesForResource,
} from '../src/font-instance.mjs';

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

function syntheticFont({ weight = 400, nameRecords, axes, instances, omitPostScript = false }) {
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
    ['name', nameTable(nameRecords)],
  ];
  if (axes) tables.push(['fvar', fvarTable(axes, instances, { omitPostScript })]);
  return buildSfnt(tables);
}

function instanceNames({ subfamilyNameID, postScriptNameID, subfamilyName, postScriptName }) {
  return [
    { nameID: subfamilyNameID, value: subfamilyName },
    { nameID: postScriptNameID, value: postScriptName },
  ];
}

// ---------- Noto Serif KR 可变字体（nameID 25 = NotoSerifKR，200..900）----------

const SERIF_SUBNAMES = {
  200: 'ExtraLight',
  300: 'Light',
  400: 'Regular',
  500: 'Medium',
  600: 'SemiBold',
  700: 'Bold',
  800: 'ExtraBold',
  900: 'Black',
};

function serifVariableFont({ omitPostScript = false } = {}) {
  const nameRecords = [
    { nameID: 1, value: 'Noto Serif KR ExtraLight' },
    { nameID: 16, value: 'Noto Serif KR' },
    { nameID: 2, value: 'Regular' },
    { nameID: 4, value: 'Noto Serif KR Regular' },
    { nameID: 6, value: 'NotoSerifKR-ExtraLight' },
    { nameID: 25, value: 'NotoSerifKR' },
  ];
  const instances = [];
  for (const [index, weight] of [200, 300, 400, 500, 600, 700, 800, 900].entries()) {
    const subfamilyNameID = 300 + index * 2;
    const postScriptNameID = 301 + index * 2;
    const subfamilyName = SERIF_SUBNAMES[weight];
    const postScriptName = 'NotoSerifKR-' + subfamilyName;
    nameRecords.push(...instanceNames({ subfamilyNameID, postScriptNameID, subfamilyName, postScriptName }));
    instances.push({ subfamilyNameID, postScriptNameID, coords: [weight] });
  }
  return syntheticFont({
    nameRecords,
    axes: [{ tag: 'wght', min: 200, default: 200, max: 900 }],
    instances,
    omitPostScript,
  });
}

// ---------- Noto Sans KR 可变字体（nameID 25 = null；缺 600 命名实例）----------

const SANS_WEIGHT_NAMES = [
  [100, 'Thin'],
  [300, 'Light'],
  [350, 'DemiLight'],
  [400, 'Regular'],
  [500, 'Medium'],
  [700, 'Bold'],
  [900, 'Black'],
];

function sansVariableFont({ omitPostScript = false } = {}) {
  const nameRecords = [
    { nameID: 1, value: 'Noto Sans KR' },
    { nameID: 16, value: 'Noto Sans KR' },
    { nameID: 2, value: 'Regular' },
    { nameID: 4, value: 'Noto Sans KR Regular' },
    { nameID: 6, value: 'Noto-Sans-KR' },
  ];
  const instances = [];
  for (const [index, [weight, subfamilyName]] of SANS_WEIGHT_NAMES.entries()) {
    const subfamilyNameID = 400 + index * 2;
    const postScriptNameID = 401 + index * 2;
    const postScriptName = 'Noto-Sans-KR-' + subfamilyName;
    nameRecords.push(...instanceNames({ subfamilyNameID, postScriptNameID, subfamilyName, postScriptName }));
    instances.push({ subfamilyNameID, postScriptNameID, coords: [weight] });
  }
  return syntheticFont({
    nameRecords,
    axes: [{ tag: 'wght', min: 100, default: 400, max: 900 }],
    instances,
    omitPostScript,
  });
}

function customVariableFont({ family, axes, namedInstances, prefix = null, basePostScript = null, extraNames = [] }) {
  const familyCompact = family.replace(/\s+/g, '');
  const nameRecords = [
    { nameID: 1, value: family },
    { nameID: 16, value: family },
    { nameID: 2, value: 'Regular' },
    { nameID: 4, value: family + ' Regular' },
    { nameID: 6, value: basePostScript ?? familyCompact + '-Regular' },
    ...(prefix ? [{ nameID: 25, value: prefix }] : []),
    ...extraNames,
  ];
  const instances = [];
  namedInstances.forEach((entry, index) => {
    const subfamilyNameID = 600 + index * 2;
    const postScriptNameID = 601 + index * 2;
    const subfamilyName = entry.subfamilyName;
    const postScriptName = (prefix ?? familyCompact) + '-' + subfamilyName.replace(/\s+/g, '');
    nameRecords.push(...instanceNames({ subfamilyNameID, postScriptNameID, subfamilyName, postScriptName }));
    instances.push({ subfamilyNameID, postScriptNameID, coords: entry.coords });
  });
  return syntheticFont({ nameRecords, axes, instances });
}

function resourceFor(identity, weight) {
  return {
    alias: 'test-target-alias',
    family: identity.family,
    familyAliases: familyAliasesForResource({ identity }),
    postscript: identity.postscript,
    postscriptAliases: postscriptAliasesForResource({ identity, weight }),
    coveredChars: ['A', '字'],
  };
}

function rowFor(identity, weight) {
  return {
    id: 'copy-367',
    text: '字',
    untranslated: false,
    targetFont: {
      alias: 'test-target-alias',
      expectedWeight: weight,
      resources: [resourceFor(identity, weight)],
    },
  };
}

function mockFontVerifyEnv({ fonts, expectedWeight = 400, loaded = true }) {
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

// ---------- 1. Noto Serif KR：Regular 裸前缀 + 错字重严格拒绝 ----------

for (const omitPostScript of [false, true]) {
  test('issue367: NotoSerifKR 400 放行裸 PS 与 Regular，500/600/700 不泄漏裸前缀（omitPostScript=' + omitPostScript + '）', async () => {
    const identity = inspectFontBytes(serifVariableFont({ omitPostScript }));
    assert.equal(identity.variationsPostscriptPrefix, 'NotoSerifKR');

    const aliases400 = postscriptAliasesForResource({ identity, weight: 400 });
    assert.ok(aliases400.includes('NotoSerifKR'), '400 应放行裸 NotoSerifKR');
    assert.ok(aliases400.includes('NotoSerifKR-Regular'), '400 应放行 NotoSerifKR-Regular');

    assert.ok(postscriptAliasesForResource({ identity, weight: 500 }).includes('NotoSerifKR-Medium'));
    assert.ok(postscriptAliasesForResource({ identity, weight: 600 }).includes('NotoSerifKR-SemiBold'));
    assert.ok(postscriptAliasesForResource({ identity, weight: 700 }).includes('NotoSerifKR-Bold'));

    // 真实 400 现场负载：familyName 走 nameID 1，postScriptName 是裸前缀。
    const resource400 = resourceFor(identity, 400);
    assert.equal(matchesPlatformFontResource(resource400, {
      familyName: 'Noto Serif KR ExtraLight',
      postScriptName: 'NotoSerifKR',
    }), true);
    assert.equal(matchesPlatformFontResource(resource400, {
      familyName: 'Noto Serif KR ExtraLight',
      postScriptName: 'NotoSerifKR-Regular',
    }), true);

    const row400 = rowFor(identity, 400);
    const env400 = mockFontVerifyEnv({
      fonts: [{
        familyName: 'Noto Serif KR ExtraLight',
        postScriptName: 'NotoSerifKR',
        isCustomFont: true,
        glyphCount: 6,
      }],
      expectedWeight: 400,
    });
    const proofs = await verifyLocaleFontRows(env400.page, env400.context, [row400]);
    assert.equal(proofs.length, 1);

    // 严格反例：500/600/700 必须拒绝裸前缀、Regular、Black。
    for (const weight of [500, 600, 700]) {
      const resource = resourceFor(identity, weight);
      for (const badPs of ['NotoSerifKR', 'NotoSerifKR-Regular', 'NotoSerifKR-Black']) {
        assert.equal(postscriptAliasesForResource({ identity, weight }).includes(badPs), false,
          '目标 ' + weight + ' 不得包含 ' + badPs);
        assert.equal(matchesPlatformFontResource(resource, {
          familyName: 'Noto Serif KR ExtraLight',
          postScriptName: badPs,
        }), false, '目标 ' + weight + ' 必须拒绝 ' + badPs);
        const badEnv = mockFontVerifyEnv({
          fonts: [{
            familyName: 'Noto Serif KR ExtraLight',
            postScriptName: badPs,
            isCustomFont: true,
            glyphCount: 6,
          }],
          expectedWeight: weight,
        });
        await assert.rejects(() => verifyLocaleFontRows(badEnv.page, badEnv.context, [rowFor(identity, weight)]),
          /外语目标字体身份不匹配（未声明或同族错 PS）/);
      }
    }

    // 400 必须拒绝 Bold(700) / Black(900)。
    for (const badPs of ['NotoSerifKR-Bold', 'NotoSerifKR-Black']) {
      assert.equal(matchesPlatformFontResource(resource400, {
        familyName: 'Noto Serif KR ExtraLight',
        postScriptName: badPs,
      }), false, '目标 400 必须拒绝 ' + badPs);
    }

    // 异族 familyName / 异族 PS / 系统回退严格拦截。
    const resource700 = resourceFor(identity, 700);
    assert.equal(matchesPlatformFontResource(resource700, {
      familyName: 'Other Serif KR',
      postScriptName: 'NotoSerifKR-Bold',
    }), false, '异族 familyName 必须拒绝');
    assert.equal(matchesPlatformFontResource(resource700, {
      familyName: 'Noto Serif KR ExtraLight',
      postScriptName: 'NotoSerifKR-Medium',
    }), false, '错字重 PS 必须拒绝');
    assert.equal(matchesPlatformFontResource(resource700, {
      familyName: 'Noto Serif KR ExtraLight',
      postScriptName: 'OtherSerifKR-Bold',
    }), false, '异族 PS 必须拒绝');

    const alienEnv = mockFontVerifyEnv({
      fonts: [{
        familyName: 'Other Serif KR',
        postScriptName: 'NotoSerifKR-Bold',
        isCustomFont: true,
        glyphCount: 6,
      }],
      expectedWeight: 700,
    });
    await assert.rejects(() => verifyLocaleFontRows(alienEnv.page, alienEnv.context, [rowFor(identity, 700)]),
      /外语目标字体身份不匹配（未声明或同族错 PS）/);

    const alienPsEnv = mockFontVerifyEnv({
      fonts: [{
        familyName: 'Noto Serif KR ExtraLight',
        postScriptName: 'OtherSerifKR-Bold',
        isCustomFont: true,
        glyphCount: 6,
      }],
      expectedWeight: 700,
    });
    await assert.rejects(() => verifyLocaleFontRows(alienPsEnv.page, alienPsEnv.context, [rowFor(identity, 700)]),
      /外语目标字体身份不匹配（未声明或同族错 PS）/);

    const systemFallbackEnv = mockFontVerifyEnv({
      fonts: [{
        familyName: 'Noto Serif KR ExtraLight',
        postScriptName: 'NotoSerifKR-Bold',
        isCustomFont: false,
        glyphCount: 6,
      }],
      expectedWeight: 700,
    });
    await assert.rejects(() => verifyLocaleFontRows(systemFallbackEnv.page, systemFallbackEnv.context, [rowFor(identity, 700)]),
      /外语目标发生系统字体回退/);
  });
}

// ---------- 2. Noto Sans KR：缺 600 命名实例的百位字重最近邻 ----------

test('issue367: NotoSansKR 百位字重最近邻（600→500/700）且不泄漏 400 裸前缀', () => {
  const identity = inspectFontBytes(sansVariableFont());
  assert.equal(identity.variationsPostscriptPrefix, null);

  const aliases400 = postscriptAliasesForResource({ identity, weight: 400 });
  assert.ok(aliases400.includes('Noto-Sans-KR'));
  assert.ok(aliases400.includes('NotoSansKR'));

  const aliases500 = postscriptAliasesForResource({ identity, weight: 500 });
  assert.ok(aliases500.includes('Noto-Sans-KR-Medium'));
  assert.equal(aliases500.includes('NotoSansKR'), false, '500 不得包含 400 裸前缀');

  const aliases600 = postscriptAliasesForResource({ identity, weight: 600 });
  assert.ok(aliases600.includes('Noto-Sans-KR-Medium'), '600 最近邻应含 500 Medium');
  assert.ok(aliases600.includes('Noto-Sans-KR-Bold'), '600 最近邻应含 700 Bold');
  assert.equal(aliases600.includes('NotoSansKR'), false, '600 不得泄漏 400 裸前缀');
  assert.equal(aliases600.includes('NotoSansKR-Regular'), false, '600 不得泄漏 400 Regular');
  assert.equal(aliases600.includes('Noto-Sans-KR-Black'), false, '600 不得泄漏 900 Black');

  const aliases700 = postscriptAliasesForResource({ identity, weight: 700 });
  assert.ok(aliases700.includes('Noto-Sans-KR-Bold'));
  assert.equal(aliases700.includes('Noto-Sans-KR-Medium'), false, '700 不得包含 500 Medium');
  assert.equal(aliases700.includes('NotoSansKR'), false, '700 不得包含 400 裸前缀');
  assert.equal(aliases700.includes('NotoSansKR-Regular'), false, '700 不得包含 400 Regular');
  assert.equal(aliases700.includes('Noto-Sans-KR-Black'), false, '700 不得包含 900 Black');

  // 平台字体匹配正反例。
  const resource600 = resourceFor(identity, 600);
  for (const allowed of ['Noto-Sans-KR-Medium', 'Noto-Sans-KR-Bold']) {
    assert.equal(matchesPlatformFontResource(resource600, {
      familyName: 'Noto Sans KR',
      postScriptName: allowed,
    }), true, '600 应放行 ' + allowed);
  }
  for (const rejected of ['NotoSansKR-Regular', 'NotoSansKR', 'Noto-Sans-KR-Black']) {
    assert.equal(matchesPlatformFontResource(resource600, {
      familyName: 'Noto Sans KR',
      postScriptName: rejected,
    }), false, '600 必须拒绝 ' + rejected);
  }

  const resource700 = resourceFor(identity, 700);
  assert.equal(matchesPlatformFontResource(resource700, {
    familyName: 'Noto Sans KR',
    postScriptName: 'Noto-Sans-KR-Bold',
  }), true);
  for (const rejected of ['Noto-Sans-KR-Medium', 'NotoSansKR', 'NotoSansKR-Regular', 'Noto-Sans-KR-Black']) {
    assert.equal(matchesPlatformFontResource(resource700, {
      familyName: 'Noto Sans KR',
      postScriptName: rejected,
    }), false, '700 必须拒绝 ' + rejected);
  }
});

// ---------- 3. 非百位字重与越界字重不触发最近邻 ----------

test('issue367: 非百位字重 550 与轴外越界字重 100 不触发最近邻、不泄漏裸前缀', () => {
  const serif = inspectFontBytes(serifVariableFont());
  const serif550 = postscriptAliasesForResource({ identity: serif, weight: 550 });
  assert.deepEqual(serif550, [serif.postscript, 'Noto-Serif-KR']);
  assert.equal(serif550.includes('NotoSerifKR'), false);

  const serif100 = postscriptAliasesForResource({ identity: serif, weight: 100 });
  assert.deepEqual(serif100, [serif.postscript, 'Noto-Serif-KR']);
  assert.equal(serif100.includes('NotoSerifKR'), false);

  const sans = inspectFontBytes(sansVariableFont());
  const sans550 = postscriptAliasesForResource({ identity: sans, weight: 550 });
  assert.deepEqual(sans550, ['Noto-Sans-KR']);
  assert.equal(sans550.includes('NotoSansKR'), false);
  assert.equal(sans550.includes('Noto-Sans-KR-Medium'), false);

  const sans1000 = postscriptAliasesForResource({ identity: sans, weight: 1000 });
  assert.deepEqual(sans1000, ['Noto-Sans-KR']);
  assert.equal(sans1000.includes('Noto-Sans-KR-Black'), false);
});

// ---------- 4. 稀疏命名实例距离上限（<= 100）----------

test('issue367: 稀疏 namedInstances 超过 100 距离不入最近邻候选', () => {
  const axes = [{ tag: 'wght', min: 100, default: 400, max: 900 }];

  // 仅 400 Regular + 900 Black，目标 600 距离分别 200 / 300，均不得放行。
  const regularBlack = inspectFontBytes(customVariableFont({
    family: 'Sparse Face',
    prefix: 'SparseFace',
    basePostScript: 'SparseFace-VF',
    axes,
    namedInstances: [
      { coords: [400], subfamilyName: 'Regular' },
      { coords: [900], subfamilyName: 'Black' },
    ],
  }));
  const aliases600 = postscriptAliasesForResource({ identity: regularBlack, weight: 600 });
  assert.deepEqual(aliases600, ['SparseFace-VF', 'Sparse-Face']);
  for (const bad of ['SparseFace-Regular', 'SparseFace-Black', 'SparseFace',
    'Sparse-Face-Regular', 'Sparse-Face-Black']) {
    assert.equal(aliases600.includes(bad), false, '稀疏 400/900 字体目标 600 不得包含 ' + bad);
  }

  // 仅 100 Thin + 900 Black，目标 600 距离 500 / 300，不得放行 Black。
  const thinBlack = inspectFontBytes(customVariableFont({
    family: 'Sparse Thin Face',
    prefix: 'SparseThinFace',
    basePostScript: 'SparseThinFace-VF',
    axes,
    namedInstances: [
      { coords: [100], subfamilyName: 'Thin' },
      { coords: [900], subfamilyName: 'Black' },
    ],
  }));
  const thinAliases600 = postscriptAliasesForResource({ identity: thinBlack, weight: 600 });
  assert.deepEqual(thinAliases600, ['SparseThinFace-VF', 'Sparse-Thin-Face']);
  assert.equal(thinAliases600.includes('SparseThinFace-Black'), false);
  assert.equal(thinAliases600.includes('Sparse-Thin-Face-Black'), false);

  // 仅 900 Black，目标 400 距离 500，不得放行 Black。
  const onlyBlack = inspectFontBytes(customVariableFont({
    family: 'Sparse Black Face',
    prefix: 'SparseBlackFace',
    basePostScript: 'SparseBlackFace-VF',
    axes,
    namedInstances: [{ coords: [900], subfamilyName: 'Black' }],
  }));
  const blackAliases400 = postscriptAliasesForResource({ identity: onlyBlack, weight: 400 });
  assert.deepEqual(blackAliases400, ['SparseBlackFace-VF', 'Sparse-Black-Face']);
  assert.equal(blackAliases400.includes('SparseBlackFace-Black'), false);
});

// ---------- 5. 多轴字体不传 axes 不得回退最近邻 ----------

test('issue367: 多轴字体未传 axes 时不进入 wght-only 最近邻', () => {
  const identity = inspectFontBytes(customVariableFont({
    family: 'Multi Face',
    prefix: 'MultiFace',
    basePostScript: 'MultiFace-VF',
    axes: [
      { tag: 'wght', min: 100, default: 400, max: 900 },
      { tag: 'wdth', min: 75, default: 100, max: 125 },
    ],
    namedInstances: [{ coords: [700, 100], subfamilyName: 'Bold' }],
  }));
  const aliases = postscriptAliasesForResource({ identity, weight: 600 });
  assert.deepEqual(aliases, ['MultiFace-VF', 'Multi-Face']);
  for (const bad of ['MultiFace-Bold', 'Multi-Face-Bold', 'MultiFace']) {
    assert.equal(aliases.includes(bad), false, '多轴字体未传 axes 不得放行 ' + bad);
  }
});

// ---------- 6. 畸形坐标与轴外越界坐标拒绝 ----------

test('issue367: 畸形坐标 null/空串/负值越界均被拒绝，不生成实例别名', () => {
  const baseIdentity = (namedInstances, axes = { wght: { min: 100, default: 400, max: 900 } }) => ({
    variable: true,
    family: 'Malformed Face',
    postscript: 'MalformedFace-VF',
    variationsPostscriptPrefix: 'MalformedFace',
    axes,
    namedInstances,
  });
  const expectNoInstanceAlias = (aliases) => {
    assert.deepEqual(aliases, ['MalformedFace-VF', 'Malformed-Face']);
  };

  // coordinates.wght = null：旧实现 Number(null) === 0 会误命中 weight=0。
  const zeroAxis = { wght: { min: 0, default: 0, max: 900 } };
  expectNoInstanceAlias(postscriptAliasesForResource({
    identity: baseIdentity([{ coordinates: { wght: null }, subfamilyName: 'Regular' }], zeroAxis),
    weight: 0,
  }));

  // coordinates.wght = ''：旧实现 Number('') === 0 会误命中 weight=0。
  expectNoInstanceAlias(postscriptAliasesForResource({
    identity: baseIdentity([{ coordinates: { wght: '' }, subfamilyName: 'Regular' }], zeroAxis),
    weight: 0,
  }));

  // coordsByTag.wght = -300：落在合法轴范围 [100,900] 外，即使 weight=-300 也不得命中。
  expectNoInstanceAlias(postscriptAliasesForResource({
    identity: baseIdentity([{ coordsByTag: { wght: -300 }, subfamilyName: 'Regular' }]),
    weight: -300,
  }));

  // 轴外越界坐标：实例 wght=950 在 [100,900] 外，目标 900 距离 50 也不得触发最近邻。
  const forged = baseIdentity([{
    coordinates: { wght: 950 * 65536 },
    coordsByTag: { wght: 950 },
    subfamilyName: 'Black',
  }]);
  expectNoInstanceAlias(postscriptAliasesForResource({ identity: forged, weight: 900 }));
});

// ---------- 7. NotoSerifKR 800/900 严格断言 + Regular@700 畸形实例 ----------

test('issue367: NotoSerifKR 800/900 放行自身字重且不含裸前缀/Regular', () => {
  const identity = inspectFontBytes(serifVariableFont());
  const aliases800 = postscriptAliasesForResource({ identity, weight: 800 });
  assert.ok(aliases800.includes('NotoSerifKR-ExtraBold'));
  assert.equal(aliases800.includes('NotoSerifKR'), false);
  assert.equal(aliases800.includes('NotoSerifKR-Regular'), false);

  const aliases900 = postscriptAliasesForResource({ identity, weight: 900 });
  assert.ok(aliases900.includes('NotoSerifKR-Black'));
  assert.equal(aliases900.includes('NotoSerifKR'), false);
  assert.equal(aliases900.includes('NotoSerifKR-Regular'), false);
});

test('issue367: Regular@700 畸形命名实例不得追加裸前缀', () => {
  const identity = inspectFontBytes(customVariableFont({
    family: 'Broken Face',
    prefix: 'BrokenFace',
    basePostScript: 'BrokenFace-VF',
    axes: [{ tag: 'wght', min: 200, default: 400, max: 900 }],
    namedInstances: [{ coords: [700], subfamilyName: 'Regular' }],
  }));
  const aliases = postscriptAliasesForResource({ identity, weight: 700 });
  assert.ok(aliases.includes('BrokenFace-Regular'), '精确命中的 700 实例仍返回带后缀别名');
  assert.equal(aliases.includes('BrokenFace'), false, 'Regular@700 不得追加裸前缀');
});
