import assert from 'node:assert/strict';
import { symlinkProbe } from './helpers/symlink.mjs';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { applyAnswers } from '../src/apply-answers.mjs';
import { missingGlyphs } from '../src/cmap.mjs';
import { fingerprintOf } from '../src/questions.mjs';
import { readFontAsset, readFontLibrary, registerFonts } from '../src/font-library.mjs';
import { buildFontQuestions, checkFontFiles, discoverFonts, sha256File } from '../src/fonts-b2.mjs';
import { inspectFontStructure } from '../src/font-inspect.mjs';
import { scanFonts, defaultFontDirectories } from '../src/font-scanner.mjs';

const workspace = new URL('../../../_tmp/', import.meta.url);
const license = 'SIL Open Font License 1.1';
const evidence = '许可文本核对记录 #1（可商用且可随网页交付）';
const now = '2026-11-26T03:00:00.000Z';
const family = 'One Page Fixture';
const makeNode = (id, weight, characters = '首页', fontFamily = family) => ({
  id, type: 'TEXT', status: 'determined', role: 'copy', name: '文案', text: { fontFamily, fontWeight: weight, characters },
});
const fixtureBytes = (name) => readFileSync(new URL('./fixtures/fonts/' + name, import.meta.url));

function fixtureFont() {
  const uint16 = (...values) => {
    const bytes = Buffer.alloc(values.length * 2);
    values.forEach((value, index) => bytes.writeUInt16BE(value, index * 2));
    return bytes;
  };
  const uint32 = (...values) => {
    const bytes = Buffer.alloc(values.length * 4);
    values.forEach((value, index) => bytes.writeUInt32BE(value, index * 4));
    return bytes;
  };
  const familyBytes = Buffer.from(family, 'utf16le').swap16();
  const name = Buffer.concat([uint16(0, 1, 18, 3, 1, 0x0409, 1, familyBytes.length, 0), familyBytes]);
  const points = [...'首页金币'].map((character) => character.codePointAt(0)).sort((left, right) => left - right);
  const cmap = Buffer.concat([
    uint16(0, 1, 3, 10), uint32(12), uint16(12, 0), uint32(16 + points.length * 12, 0, points.length),
    ...points.map((point, index) => uint32(point, point, index + 1)),
  ]);
  const os2 = Buffer.alloc(96);
  os2.writeUInt16BE(4, 0);
  os2.writeUInt16BE(400, 4);
  const maxp = Buffer.alloc(32);
  maxp.writeUInt32BE(0x10000, 0);
  maxp.writeUInt16BE(points.length + 1, 4);
  const fvar = Buffer.concat([uint16(1, 0, 16, 2, 1, 20, 0, 8), Buffer.from('wght'), uint32(100 * 65536, 400 * 65536, 900 * 65536), uint16(0, 256)]);
  const tables = [['OS/2', os2], ['cmap', cmap], ['fvar', fvar], ['maxp', maxp], ['name', name]];
  const directory = Buffer.alloc(tables.length * 16);
  let offset = 12 + directory.length;
  const data = tables.flatMap(([tag, table], index) => {
    const record = index * 16;
    directory.write(tag, record, 'ascii');
    directory.writeUInt32BE(offset, record + 8);
    directory.writeUInt32BE(table.length, record + 12);
    const padding = Buffer.alloc((4 - (table.length % 4)) % 4);
    offset += table.length + padding.length;
    return [table, padding];
  });
  return Buffer.concat([uint32(0x10000), uint16(tables.length, 64, 2, directory.length - 64), directory, ...data]);
}

function fixture(context) {
  mkdirSync(workspace, { recursive: true });
  const root = mkdtempSync(fileURLToPath(new URL('font-discovery-', workspace)));
  context.after(() => rmSync(root, { force: true, recursive: true }));
  const directory = join(root, 'custom', 'EagleApp');
  const configDir = join(root, 'projects', 'page');
  const libraryDir = join(root, 'fonts-library');
  mkdirSync(directory, { recursive: true });
  mkdirSync(configDir, { recursive: true });
  const path = join(directory, 'misleading-name.ttf');
  const bytes = fixtureFont();
  writeFileSync(path, bytes);
  writeFileSync(path + '.license.txt', license);
  const fontDiscovery = { libraryDir, directories: [join(root, 'custom')] };
  const inventories = { pc: { nodes: [makeNode('10:1', 400), makeNode('10:2', 700)] } };
  const input = { inventories, languages: ['cn'], configDir, fontDiscovery };
  return { root, directory, configDir, libraryDir, path, bytes, fontDiscovery, inventories, input };
}

function answer(input, card, value) {
  return applyAnswers({ ...input, config: {}, questions: [{ ...card, id: 'F1' }], answers: [{ id: 'F1', fingerprint: card.fingerprint, value }], now });
}

function verifyRealFormats(context) {
  for (const { format, fontFamily, outline, weights, glyphs, missing } of [
    { format: 'otf', fontFamily: family, outline: 'CFF2', weights: { min: 100, default: 400, max: 900 }, glyphs: '首页金币A', missing: 'B' },
    { format: 'woff', fontFamily: 'One Page Web Fixture', outline: 'glyf', weights: { min: 300, default: 400, max: 800 }, glyphs: '首页金币BC', missing: 'A' },
  ]) {
    const setup = fixture(context);
    const { path, directory, libraryDir, configDir } = setup;
    renameSync(path, path + '.unused');
    const original = fixtureBytes('one-page-variable.' + format);
    const filename = join(realpathSync(directory), 'test-source.' + format);
    const truncated = join(realpathSync(directory), 'broken.' + format);
    const misleading = join(realpathSync(directory), 'wrong-container.ttf');
    writeFileSync(filename, original);
    writeFileSync(truncated, original.subarray(0, 32));
    writeFileSync(misleading, original);
    const structure = inspectFontStructure(original);
    assert.equal(structure.container, format);
    assert.ok(structure.tables[outline]);
    if (format === 'woff') assert.ok(structure.tables.gvar);
    const asset = readFontAsset(filename);
    assert.equal(asset.identity.family, fontFamily);
    assert.equal(asset.identity.weight, 400);
    assert.equal(asset.identity.os2State, 'valid');
    assert.equal(asset.identity.cmapState, 'valid');
    assert.deepEqual(asset.identity.axes.wght, weights);
    assert.deepEqual(missingGlyphs(original, glyphs), []);
    assert.deepEqual(missingGlyphs(original, glyphs + missing), [missing]);
    assert.throws(() => readFontAsset(truncated), /无效/);
    assert.throws(() => readFontAsset(misleading), /无效/);

    const input = { ...setup.input, inventories: { pc: { nodes: [makeNode('10:1', 700, glyphs, fontFamily)] } } };
    const missingInput = { ...input, inventories: { pc: { nodes: [makeNode('10:1', 700, glyphs + missing, fontFamily)] } } };
    assert.deepEqual(discoverFonts(missingInput).missing[0].glyphs, [missing]);
    const [card] = discoverFonts(input).questions;
    assert.deepEqual(card.options.map((option) => option.id), [sha256File(original)]);
    const approved = answer(input, card, { confirmed: [{ id: card.options[0].id, license, evidence }] });
    const [entry] = JSON.parse(readFileSync(join(libraryDir, 'registry.json'))).entries;
    assert.equal(entry.identity.container, format);
    assert.deepEqual(readFileSync(join(libraryDir, entry.file)), original);
    renameSync(filename, filename + '.gone');
    const reused = discoverFonts({ ...input, fontDiscovery: { libraryDir, directories: [] } });
    assert.deepEqual(reused.questions, []);
    assert.deepEqual(reused.fonts, approved.fonts);
    const [resource] = Object.values(reused.fonts.resources);
    assert.equal(resource.format, format);
    assert.deepEqual(readFileSync(join(configDir, resource.file)), original);
    const verification = checkFontFiles({ ...input, fonts: reused.fonts });
    assert.deepEqual(verification.blockers, []);
    assert.equal(verification.fontInputs[0].digest, sha256File(original));
    context.diagnostic(format + ': ' + outline + ' / ' + fontFamily + ' / wght ' + weights.min + '-' + weights.max
      + ' / Level 2→1 + B2 核验通过；截断、扩展名伪装和缺字均拒绝；sha256=' + sha256File(original));
  }
}

test('Level 2 合并单卡；确认才入库；Level 1 断源复用及真实 OTF/WOFF 端到端核验', (context) => {
  const { input, libraryDir, path, bytes, configDir } = fixture(context);
  const found = discoverFonts(input);
  const [card] = found.questions;
  assert.equal(found.questions.length, 1);
  assert.equal(card.type, 'font-candidates');
  assert.equal(card.options.length, 1);
  assert.equal(card.options[0].id, sha256File(bytes));
  assert.deepEqual(card.options[0].matches.map((match) => match.weight), [400, 700]);
  assert.equal(existsSync(join(libraryDir, 'registry.json')), false);
  assert.equal(answer(input, card, { rejected: [card.options[0].id] }).fonts, undefined);
  assert.equal(existsSync(join(libraryDir, 'files')), false);
  const config = answer(input, card, { confirmed: [{ id: card.options[0].id, license, evidence }] });
  const registry = JSON.parse(readFileSync(join(libraryDir, 'registry.json')));
  assert.equal(registry.entries.length, 1);
  const [entry] = registry.entries;
  assert.equal(entry.confirmedAt, now);
  assert.equal(entry.identity.family, family);
  assert.match(entry.file, /^files\/one-page-fixture-VF-[0-9a-f]{8}\.ttf$/);
  assert.equal(lstatSync(join(libraryDir, entry.file)).isSymbolicLink(), false);
  assert.deepEqual(readFileSync(join(libraryDir, entry.file)), bytes);
  assert.equal(readFileSync(join(libraryDir, entry.licenseFile), 'utf8'), license);
  renameSync(path, path + '.gone');
  const reused = discoverFonts({ ...input, fontDiscovery: { libraryDir, directories: [] } });
  assert.deepEqual(reused.questions, []);
  assert.deepEqual(reused.fonts, config.fonts);
  const resource = Object.values(reused.fonts.resources)[0];
  assert.deepEqual(readFileSync(join(configDir, resource.file)), bytes);
  verifyRealFormats(context);
});

test('扫描自定义与 Windows 字体树：递归、缓存失效、TTC、SHA 去重和系统红标', (context) => {
  const { root, path, directory, bytes, fontDiscovery, input } = fixture(context);
  assert.deepEqual(defaultFontDirectories({ platform: 'darwin', home: root }).map((item) => item.path), [join(root, 'Library', 'Fonts'), '/Library/Fonts']);
  const windows = defaultFontDirectories({ platform: 'win32', env: { WINDIR: 'D:/Windows' } });
  assert.deepEqual(windows.map((item) => ({ ...item, path: item.path.split(String.fromCharCode(92)).join('/') })), [{ path: 'D:/Windows/Fonts', system: true }]);
  writeFileSync(join(directory, 'duplicate.ttf'), bytes);
  writeFileSync(join(directory, 'do-not-open.ttc'), bytes);
  const first = scanFonts(fontDiscovery);
  assert.equal(first.index.length, 2);
  assert.equal(first.cacheHits, 0);
  assert.equal(discoverFonts(input).questions[0].options.length, 1);
  assert.equal(scanFonts(fontDiscovery).cacheHits, 2);
  writeFileSync(path, 'broken');
  const after = scanFonts(fontDiscovery);
  assert.equal(after.cacheHits, 1);
  assert.equal(after.index.length, 1);

  const windowsRoot = join(root, 'D-drive', 'Windows', 'Fonts');
  const windowsNested = join(windowsRoot, 'LanguagePack', 'zh-CN');
  mkdirSync(windowsNested, { recursive: true });
  const windowsFont = join(realpathSync(windowsNested), 'windows-fixture.ttf');
  writeFileSync(windowsFont, bytes);
  writeFileSync(windowsFont + '.license.txt', license);
  writeFileSync(join(windowsNested, 'ignore.ttc'), bytes);
  const windowsDiscovery = { libraryDir: join(root, 'windows-library'), directories: [windowsRoot] };
  const firstWindowsScan = scanFonts(windowsDiscovery);
  assert.equal(firstWindowsScan.cacheHits, 0);
  assert.deepEqual(firstWindowsScan.index.map(({ path, system }) => ({ path, system })), [{ path: windowsFont, system: true }]);
  assert.equal(scanFonts(windowsDiscovery).cacheHits, 1);
  const updated = Buffer.from(bytes);
  updated.writeUInt16BE(500, inspectFontStructure(bytes).tables['OS/2'].offset + 4);
  writeFileSync(windowsFont, updated);
  const later = new Date('2026-11-26T04:00:00.000Z');
  utimesSync(windowsFont, later, later);
  const refreshed = scanFonts(windowsDiscovery);
  assert.equal(refreshed.cacheHits, 0);
  assert.equal(refreshed.index[0].identity.sha256, sha256File(updated));
  assert.equal(refreshed.index[0].identity.weight, 500);
  assert.equal(scanFonts(windowsDiscovery).cacheHits, 1);
  const [windowsCard] = discoverFonts({ ...input, fontDiscovery: windowsDiscovery }).questions;
  const [windowsCandidate] = windowsCard.options;
  assert.equal(windowsCandidate.id, sha256File(updated));
  assert.equal(windowsCandidate.severity, 'danger');
  assert.equal(windowsCandidate.warnings.length, 1);
  assert.match(windowsCandidate.warnings[0], /系统字体/);
  assert.equal(existsSync(join(windowsDiscovery.libraryDir, 'registry.json')), false);
});

test('风险候选红标；确认前篡改/软链不写库；Level 3 精确列出外语缺字', async (context) => {
  const { input, path, bytes, libraryDir, directory } = fixture(context);
  writeFileSync(path + '.license.txt', 'Noncommercial / 商用需授权');
  const risky = { ...input, fontDiscovery: { libraryDir, directories: [{ path: directory, system: true }] } };
  const [card] = discoverFonts(risky).questions;
  assert.equal(card.options[0].severity, 'danger');
  assert.match(card.options[0].warnings.join(' '), /系统/);
  assert.match(card.options[0].warnings.join(' '), /非商用|需授权/);
  assert.throws(() => answer(risky, card, { confirmed: [{ id: card.options[0].id, license: '非商用', evidence }] }));
  writeFileSync(path, Buffer.concat([bytes, Buffer.from([0])]));
  assert.throws(() => answer(risky, card, { confirmed: [{ id: card.options[0].id, license, evidence }] }));
  renameSync(path, path + '.target');
  await symlinkProbe(context, '确认前软链不写库', path + '.target', path, () => {
    assert.throws(() => answer(risky, card, { confirmed: [{ id: card.options[0].id, license, evidence }] }));
    assert.equal(existsSync(join(libraryDir, 'registry.json')), false);
  });
  assert.equal(existsSync(join(libraryDir, 'registry.json')), false);
  const missing = discoverFonts({ ...input, languages: ['cn', 'en'], translations: { matched: [{ nodeId: '10:1', byLang: { en: '𐀀' } }] } }).missing;
  const gap = missing.find((row) => row.lang === 'en' && row.weight === 400);
  assert.deepEqual(gap.glyphs, ['𐀀']);
  assert.equal(gap.family, family);
  assert.equal(gap.locations[0].nodeId, '10:1');
});

test('Level 1 复用拒绝登记漂移、软链替换与许可失效', async (context) => {
  const { input, libraryDir, bytes } = fixture(context);
  const [card] = discoverFonts(input).questions;
  const approved = answer(input, card, { confirmed: [{ id: card.options[0].id, license, evidence }] });
  const registryPath = join(libraryDir, 'registry.json');
  const registry = JSON.parse(readFileSync(registryPath));
  const registered = join(libraryDir, registry.entries[0].file);
  const replay = () => discoverFonts({ ...input, fonts: approved.fonts, fontDiscovery: { libraryDir, directories: [] } });
  writeFileSync(registered, Buffer.concat([bytes, Buffer.from([0])]));
  assert.ok(replay().blockers.length);
  writeFileSync(registered, bytes);
  renameSync(registered, registered + '.backup');
  await symlinkProbe(context, 'Level 1 拒绝软链替换', registered + '.backup', registered, () => {
    assert.ok(replay().blockers.length);
    rmSync(registered);
  });
  renameSync(registered + '.backup', registered);
  writeFileSync(join(libraryDir, registry.entries[0].licenseFile), '非商用');
  assert.ok(replay().blockers.length);
});

test('扫描优先能覆盖多字重的 VF，同等静态 TTF 先于 OTF；匹配按实际字形', (context) => {
  const { input, directory, bytes } = fixture(context);
  const staticFont = Buffer.from(bytes);
  for (let index = 0; index < staticFont.readUInt16BE(4); index += 1) {
    const offset = 12 + index * 16;
    if (staticFont.toString('ascii', offset, offset + 4) === 'fvar') staticFont.write('fake', offset);
  }
  const tables = inspectFontStructure(staticFont).tables;
  staticFont.writeUInt16BE(400, tables['OS/2'].offset + 4);
  const { cmap } = tables;
  assert.ok(cmap);
  const staticOtf = fixtureBytes('one-page-static.otf');
  const { tables: otfTables } = inspectFontStructure(staticOtf);
  assert.ok(otfTables['CFF ']);
  assert.equal(otfTables.fvar, undefined);
  const badCmap = Buffer.from(staticFont);
  badCmap.writeUInt16BE(0, cmap.offset + 2);
  writeFileSync(join(directory, 'static.ttf'), staticFont);
  writeFileSync(join(directory, 'fixture-static.otf'), staticOtf);
  writeFileSync(join(directory, 'bad-cmap.ttf'), badCmap);
  const [card] = discoverFonts(input).questions;
  assert.deepEqual(card.options.map((option) => option.identity.container), ['ttf', 'ttf', 'otf']);
  assert.equal(card.options[0].identity.variable, true);
  assert.deepEqual(card.suggested.map((option) => option.id), [sha256File(bytes)]);
});

test('拒绝只记当时的用字范围；其它候选或条目拒绝不会改写许可', (context) => {
  const { input, path, bytes, libraryDir } = fixture(context);
  const [card] = discoverFonts(input).questions;
  const id = card.options[0].id;
  const rejected = answer(input, card, { rejected: [id] });
  const remaining = discoverFonts({ ...input, rejected: rejected.meta.fontRejections });
  assert.deepEqual(remaining.questions, []);
  assert.equal(remaining.missing.length, 2);
  const changed = { pc: { nodes: [makeNode('10:1', 400), makeNode('10:2', 700, '金币')] } };
  const [newCard] = discoverFonts({ ...input, inventories: changed, rejected: rejected.meta.fontRejections }).questions;
  assert.deepEqual(newCard.options[0].matches.map((need) => need.weight), [700]);
  assert.throws(() => answer(input, card, { confirmed: [{ id, license, evidence }, { id: 'not-in-card', license, evidence }] }));
  assert.equal(existsSync(join(libraryDir, 'registry.json')), false);
  writeFileSync(path, Buffer.concat([bytes, Buffer.from([0])]));
  assert.notEqual(discoverFonts(input).questions[0].options[0].id, id);
});

test('手供新原件只有明确确认后才落库；坏摘要不得被规范化洗白', (context) => {
  const { input, inventories, configDir, libraryDir, bytes } = fixture(context);
  const offline = { ...input, fontDiscovery: { libraryDir, directories: [] } };
  const discovery = discoverFonts(offline);
  const [card] = buildFontQuestions(inventories, { languages: ['cn'], discovery }).questions;
  const spec = { resourceId: 'hand-supplied', file: 'provided.ttf', weights: [400], format: 'ttf', source: '设计师原件', license, digest: sha256File(bytes) };
  writeFileSync(join(configDir, spec.file), bytes);
  assert.throws(() => answer(input, card, spec));
  const approved = { ...spec, licenseReview: { status: 'confirmed', evidence } };
  assert.throws(() => answer(input, card, { ...approved, digest: 'bad' }));
  assert.equal(existsSync(join(libraryDir, 'registry.json')), false);
  const first = answer(input, card, approved);
  assert.match(first.fonts.faces[family + '/400'].cn, /^library-/);
  const registry = JSON.parse(readFileSync(join(libraryDir, 'registry.json')));
  assert.equal(registry.entries[0].source, spec.source);
  assert.equal(registry.entries[0].sha256, spec.digest);
});

test('Level 1 拒绝重复身份、登记路径逃逸、坏表、轴登记不符', (context) => {
  const { input, libraryDir, bytes } = fixture(context);
  const [card] = discoverFonts(input).questions;
  answer(input, card, { confirmed: [{ id: card.options[0].id, license, evidence }] });
  const path = join(libraryDir, 'registry.json');
  const registry = JSON.parse(readFileSync(path));
  const [entry] = registry.entries;
  const replay = () => discoverFonts({ ...input, fontDiscovery: { libraryDir, directories: [] } });
  for (const entries of [[entry, entry], [{ ...entry, file: '../elsewhere.ttf' }], [
    { ...entry, identity: { ...entry.identity, axes: { wght: { min: 100, default: 400, max: 999 } } } },
  ]]) {
    writeFileSync(path, JSON.stringify({ ...registry, entries }));
    assert.equal(replay().fonts, undefined);
    assert.equal(replay().missing.length, 2);
  }
  const badBytes = Buffer.from(bytes);
  badBytes.writeUInt16BE(0, inspectFontStructure(bytes).tables.cmap.offset + 2);
  writeFileSync(path, JSON.stringify(registry));
  writeFileSync(join(libraryDir, entry.file), badBytes);
  assert.equal(replay().fonts, undefined);
});

test('v1 静态与多轴字体混合读回，只从原件补齐缺失的命名实例，同 SHA 仍复核', (context) => {
  const { directory, libraryDir } = fixture(context);
  const approvals = ['instance-probe.ttf', 'one-page-static.otf'].map((name) => {
    const path = join(directory, name);
    writeFileSync(path, fixtureBytes(name));
    return { asset: readFontAsset(path), license, evidence, source: 'fixture' };
  });
  registerFonts(libraryDir, approvals, now);
  const path = join(libraryDir, 'registry.json');
  const current = JSON.parse(readFileSync(path));
  const [variable, fixed] = current.entries;
  assert.deepEqual(fixed.identity.namedInstances, []);
  assert.deepEqual(variable.identity.namedInstances, approvals[0].asset.identity.namedInstances);
  assert.deepEqual(Object.keys(variable.identity.namedInstances[1].coordinates).sort(), ['XTRA', 'YTLC', 'wght']);
  for (const legacy of [[], [0], [1], [0, 1]]) {
    const registry = structuredClone(current);
    for (const index of legacy) delete registry.entries[index].identity.namedInstances;
    writeFileSync(path, JSON.stringify(registry, null, 2) + '\n');
    const before = readFileSync(path);
    const { entries } = readFontLibrary(libraryDir);
    assert.equal(entries.length, 2);
    entries.forEach(({ entry, asset, error }, index) => {
      assert.equal(error, undefined);
      assert.deepEqual(entry, registry.entries[index]);
      assert.deepEqual(asset.identity, approvals[index].asset.identity);
    });
    assert.deepEqual(readFileSync(path), before);
    registerFonts(libraryDir, approvals, now);
    assert.deepEqual(readFileSync(path), before);
  }
  const reject = (change, legacy = true) => {
    const registry = structuredClone(current);
    const [entry] = registry.entries;
    if (legacy) delete entry.identity.namedInstances;
    change(entry, registry);
    const bytes = Buffer.from(JSON.stringify(registry));
    writeFileSync(path, bytes);
    const read = readFontLibrary(libraryDir);
    assert.ok(read.error || read.entries[0].error, String(change));
    assert.throws(() => registerFonts(libraryDir, approvals, now));
    assert.deepEqual(readFileSync(path), bytes);
  };
  for (const value of [[], null, {}, 'invalid']) reject(e => { e.identity.namedInstances = value; }, false);
  reject(e => { e.identity.namedInstances[1].coordinates.XTRA++; }, false);
  reject(e => { e.identity.namedInstances[1].subfamilyName = 'Forged'; }, false);
  for (const value of [null, [], {}, 'invalid']) reject(e => { e.identity = value; });
  reject(e => { delete e.identity.instances; });
  reject(e => { e.identity.axes.YTLC.default++; });
  reject(e => { e.identity.extra = true; });
  reject(e => { e.file = '../escape.ttf'; });
  reject(e => { e.licenseFile = '../escape.txt'; });
  reject(e => { e.license = 'personal use only'; });
  reject(e => { e.licenseStatus = 'pending'; });
  reject(e => { e.source = ' '; });
  reject((e, registry) => { registry.version = 2; });
  reject(e => { e.identity.sha256 = '0'.repeat(64); });
  const badDigest = structuredClone(current);
  delete badDigest.entries[0].identity.namedInstances;
  badDigest.entries[0].sha256 = '0'.repeat(64);
  badDigest.entries[0].licenseFile = 'licenses/' + '0'.repeat(64) + '.txt';
  writeFileSync(path, JSON.stringify(badDigest));
  assert.match(readFontLibrary(libraryDir).entries[0].error, /登记与真实字体不一致/);
  writeFileSync(join(libraryDir, variable.licenseFile), 'changed');
  reject(() => {});
  writeFileSync(join(libraryDir, variable.licenseFile), license);
  writeFileSync(join(libraryDir, variable.file), Buffer.concat([approvals[0].asset.bytes, Buffer.of(0)]));
  reject(() => {});
  const broken = Buffer.from(approvals[0].asset.bytes);
  broken.writeUInt16BE(0, inspectFontStructure(broken).tables.fvar.offset + 10);
  writeFileSync(join(libraryDir, variable.file), broken);
  assert.match(readFontLibrary(libraryDir).entries[0].error, /轴或容器无效/);
});

test('旧 v1 登记兼容缺失的衍生身份字段，已登记字段与核心身份仍严格比对', (context) => {
  const { directory, libraryDir } = fixture(context);
  const names = ['instance-probe.ttf', 'instance-probe-fallback.ttf', 'one-page-static.otf'];
  const approvals = names.map((name) => {
    const path = join(directory, name);
    writeFileSync(path, fixtureBytes(name));
    return { asset: readFontAsset(path), license, evidence, source: 'fixture' };
  });
  registerFonts(libraryDir, approvals, now);
  const path = join(libraryDir, 'registry.json');
  const current = JSON.parse(readFileSync(path));
  assert.equal(current.entries.length, 3);
  const derivedFields = ['namedInstances', 'familyAliases', 'variationsPostscriptPrefix'];
  const accept = (label, registry) => {
    writeFileSync(path, JSON.stringify(registry, null, 2) + '\n');
    const before = readFileSync(path);
    const { entries } = readFontLibrary(libraryDir);
    assert.equal(entries.length, 3, label);
    entries.forEach(({ entry, asset, error }, index) => {
      assert.equal(error, undefined, label + ' ' + entry?.file);
      assert.deepEqual(entry, registry.entries[index], label);
      assert.deepEqual(asset.identity, approvals[index].asset.identity, label);
      for (const field of derivedFields) assert.ok(Object.hasOwn(asset.identity, field), label + ' ' + field);
    });
    assert.deepEqual(readFileSync(path), before, label);
    registerFonts(libraryDir, approvals, now);
    assert.deepEqual(readFileSync(path), before, label);
  };

  // 旧 v1：三个衍生字段全缺；中间代：仅含 namedInstances；以及逐个只缺一个衍生字段。
  let registry = structuredClone(current);
  for (const entry of registry.entries) for (const field of derivedFields) delete entry.identity[field];
  accept('missing-all-derived', registry);

  registry = structuredClone(current);
  for (const entry of registry.entries) {
    delete entry.identity.familyAliases;
    delete entry.identity.variationsPostscriptPrefix;
  }
  accept('missing-aliases-and-prefix', registry);

  registry = structuredClone(current);
  for (const entry of registry.entries) delete entry.identity.familyAliases;
  accept('missing-familyAliases', registry);

  registry = structuredClone(current);
  for (const entry of registry.entries) delete entry.identity.variationsPostscriptPrefix;
  accept('missing-variationsPostscriptPrefix', registry);

  registry = structuredClone(current);
  delete registry.entries[0].identity.namedInstances;
  delete registry.entries[1].identity.familyAliases;
  delete registry.entries[2].identity.variationsPostscriptPrefix;
  accept('mixed-missing-derived', registry);

  const reject = (label, change, legacyFields = []) => {
    const registry = structuredClone(current);
    const [entry] = registry.entries;
    for (const field of legacyFields) delete entry.identity[field];
    change(entry, registry);
    const bytes = Buffer.from(JSON.stringify(registry));
    writeFileSync(path, bytes);
    const read = readFontLibrary(libraryDir);
    assert.ok(read.error || read.entries[0].error, label);
    assert.ok(read.entries[0].error, label);
    assert.throws(() => registerFonts(libraryDir, approvals, now), label);
    assert.deepEqual(readFileSync(path), bytes, label);
    return read.entries[0].error;
  };

  for (const value of [[], null, ['Forged'], {}, 'invalid']) {
    for (const legacyFields of [[], ['namedInstances'], ['variationsPostscriptPrefix'], derivedFields.filter((field) => field !== 'familyAliases')]) {
      const error = reject('familyAliases=' + JSON.stringify(value) + ' legacy=' + legacyFields.join(','),
        (entry) => { entry.identity.familyAliases = value; }, legacyFields);
      assert.match(error, /登记与真实字体不一致/);
    }
  }
  for (const value of ['Forged', '', 123, []]) {
    for (const legacyFields of [[], ['namedInstances'], ['familyAliases'], derivedFields.filter((field) => field !== 'variationsPostscriptPrefix')]) {
      const error = reject('variationsPostscriptPrefix=' + JSON.stringify(value) + ' legacy=' + legacyFields.join(','),
        (entry) => { entry.identity.variationsPostscriptPrefix = value; }, legacyFields);
      assert.match(error, /登记与真实字体不一致/);
    }
  }
  for (const field of ['family', 'instances', 'weight', 'os2State', 'cmapState', 'sha256']) {
    reject('missing-' + field, (entry) => { delete entry.identity[field]; }, derivedFields);
  }
  reject('unknown-extra', (entry) => { entry.identity.extra = true; }, derivedFields);
  for (const value of [{}, null, [], 'invalid']) {
    reject('identity=' + JSON.stringify(value), (entry) => { entry.identity = value; });
  }
});

test('未决候选的指纹仍绑定完整 identity，旧指纹与伪造指纹不能确认', (context) => {
  const { input, libraryDir } = fixture(context);
  const [card] = discoverFonts(input).questions;
  assert.equal(fingerprintOf(card), card.fingerprint);
  const old = structuredClone(card);
  delete old.options[0].identity.namedInstances;
  assert.notEqual(fingerprintOf(old), card.fingerprint);
  const staleFingerprints = [fingerprintOf(old), '0'.repeat(64)];
  for (const field of ['familyAliases', 'variationsPostscriptPrefix']) {
    const stale = structuredClone(card);
    delete stale.options[0].identity[field];
    assert.notEqual(fingerprintOf(stale), card.fingerprint);
    staleFingerprints.push(fingerprintOf(stale));
  }
  for (const fingerprint of staleFingerprints) {
    assert.throws(() => applyAnswers({ ...input, config: {}, questions: [{ ...card, id: 'F1' }],
      answers: [{ id: 'F1', fingerprint, value: { confirmed: [{ id: card.options[0].id, license, evidence }] } }], now }), /指纹已过期/);
    assert.equal(existsSync(join(libraryDir, 'registry.json')), false);
  }
});
