import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { buildFontAudit, buildFontQuestions, checkFontFiles, sha256File, verifyManualFont } from '../src/fonts-b2.mjs';
import { missingGlyphs } from '../src/cmap.mjs';

const root = resolve(import.meta.dirname, '../../..');
const primaryPath = 'skills/yise-web-ui/fonts/NotoSans-Variable-latin.woff2';
const mismatchPath = 'standards/one-page/test/fixtures/fonts/one-page-variable.otf';
const scPath = 'skills/torchlight-web/fonts/NotoSansSC-VF.ttf';
const krPath = 'skills/yise-web-ui/fonts/NotoSansKR-VF.ttf';
const primary = readFileSync(join(root, primaryPath));
const mismatchedPrimary = readFileSync(join(root, mismatchPath));
const sc = readFileSync(join(root, scPath));
const kr = readFileSync(join(root, krPath));
const resource = (file, bytes, confirmed = true) => ({
  file,
  format: file.endsWith('.otf') ? 'otf' : file.endsWith('.woff2') ? 'woff2' : 'ttf',
  weights: [100, 400, 500, 700, 900],
  source: 'repository test fixture',
  license: 'SIL Open Font License 1.1',
  digest: 'sha256:' + sha256File(bytes),
  ...(confirmed ? { licenseReview: { status: 'confirmed', evidence: 'checked-in OFL test font' } } : {}),
});
const resources = {
  primary: resource(primaryPath, primary, false),
  mismatched: resource(mismatchPath, mismatchedPrimary, false),
  sc: resource(scPath, sc),
  kr: resource(krPath, kr),
};
const substitutions = {
  'Noto Sans/500': { reason: 'test fallback chain', fallbacks: ['sc', 'kr'] },
};
const config = { faces: { 'Noto Sans/500': { cn: 'primary' } }, resources };
const inventory = (text = 'A汉한', family = 'Noto Sans', weight = 500) => ({ nodes: [{
  id: 'text-1', scope: 'page', name: 'copy/fixture', type: 'TEXT', status: 'determined', role: 'copy', parentId: null,
  text: { characters: text, fontFamily: family, fontWeight: weight },
}] });

test('⑤ fallbacks 按顺序合并字形，KR 单独覆盖 한', () => {
  assert.deepEqual(missingGlyphs(sc, '한'), ['한']);
  assert.deepEqual(missingGlyphs(kr, '한'), []);
  const result = checkFontFiles({ inventories: { pc: inventory() }, languages: ['cn'], baseLanguage: 'cn', fonts: config,
    substitutions, configDir: root });
  assert.deepEqual(result.blockers, []);
  assert.deepEqual(result.fontInputs.map((item) => item.path).sort(), [
    join(root, primaryPath), join(root, scPath), join(root, krPath),
  ].sort());
});

test('⑤ 合并后仍缺字时保留并逐字列出剩余字符', () => {
  const result = checkFontFiles({ inventories: { pc: inventory('A汉한𯿿') }, languages: ['cn'], baseLanguage: 'cn',
    fonts: config, substitutions, configDir: root });
  const gap = result.blockers.find((item) => item.code === 'FONT_GLYPH');
  assert.deepEqual(gap?.glyphs, ['𯿿']);
  assert.match(gap.missing, /𯿿/);
});

test('⑤ 未确认许可的补位资源报 FONT_SOURCE', () => {
  const unsafe = { ...resources, kr: resource(krPath, kr, false) };
  const result = checkFontFiles({ inventories: { pc: inventory() }, languages: ['cn'], baseLanguage: 'cn',
    fonts: { ...config, resources: unsafe }, substitutions, configDir: root });
  assert.ok(result.blockers.some((item) => item.code === 'FONT_SOURCE' && /kr/.test(item.missing)));
});

test('⑤ 手工主字体核验也合并已声明的 fallback', () => {
  const verified = verifyManualFont(resources.primary, root, [{ family: 'Noto Sans', weight: 500, glyphs: [...'A汉한'] }], {
    substitutions: substitutions['Noto Sans/500'], resources,
  });
  assert.equal(verified.identity.family, 'Noto Sans');
  assert.equal(verified.identity.container, 'woff2');
});

test('⑤ fallback 覆盖全部字符也不能豁免主资源 family 身份不符', () => {
  const family = 'Definitely Not The Main Face';
  const key = family + '/500';
  const need = { family, weight: 500, glyphs: [...'A汉한'] };
  const declaration = { reason: 'fallback only', fallbacks: ['sc', 'kr'] };
  let residual = missingGlyphs(mismatchedPrimary, need.glyphs.join(''));
  for (const fallback of [sc, kr]) residual = missingGlyphs(fallback, residual.join(''));
  assert.deepEqual(residual, [], '合法补位链覆盖这条测试文字');

  const mismatchedConfig = { faces: { [key]: { cn: 'mismatched' } }, resources };
  const result = checkFontFiles({ inventories: { pc: inventory('A汉한', family, 500) }, languages: ['cn'], baseLanguage: 'cn',
    fonts: mismatchedConfig, substitutions: { [key]: declaration }, configDir: root });
  assert.ok(result.blockers.some((item) => item.code === 'FONT_IDENTITY' && item.object === key));
  assert.equal(result.blockers.some((item) => item.code === 'FONT_GLYPH' && item.object === key), false);
  assert.throws(() => verifyManualFont(resources.mismatched, root, [need], {
    substitutions: declaration, resources,
  }), /真实身份/);
});

test('⑥ export:image 不要字体资源并在 font-audit 记录节点和 reason', () => {
  const inv = inventory('2026 ETHRIA WORLD SUMMIT', 'Segoe UI Historic', 400);
  const declared = { 'Segoe UI Historic/400': { reason: '系统字体不再分发，用户决定按图片导出', export: 'image' } };
  const check = checkFontFiles({ inventories: { pc: inv }, languages: ['cn'], baseLanguage: 'cn', substitutions: declared });
  assert.deepEqual(check.blockers, []);
  assert.equal(buildFontQuestions({ pc: inv }, { languages: ['cn'], baseLanguage: 'cn', substitutions: declared }).questions.length, 0);
  const audit = buildFontAudit({ fonts: {}, fontCheck: check, inventories: { pc: inv }, languages: ['cn'], baseLanguage: 'cn' });
  assert.deepEqual(audit.faces[0].substitution, { reason: declared['Segoe UI Historic/400'].reason, export: 'image',
    nodes: [{ end: 'pc', scope: 'page', nodeId: 'text-1', alt: '2026 ETHRIA WORLD SUMMIT' }] });
});

test('⑥ 混排字体的 TEXT 整节点导出，其他字体不再触发缺字', () => {
  const node = { id: 'mixed', scope: 'page', name: 'copy/mixed', type: 'TEXT', status: 'determined', role: 'copy', parentId: null,
    text: { characters: 'AB', fontFamily: 'Ordinary Face', fontWeight: 400, characterStyleOverrides: [1, 0],
      styleOverrideTable: { 1: { fontFamily: 'Segoe UI Historic', fontWeight: 400 } } } };
  const inv = { nodes: [node] };
  const declared = { 'Segoe UI Historic/400': { reason: 'mixed image', export: 'image' } };
  const check = checkFontFiles({ inventories: { pc: inv }, languages: ['cn'], baseLanguage: 'cn', substitutions: declared });
  assert.deepEqual(check.blockers, []);
  assert.equal(buildFontQuestions({ pc: inv }, { languages: ['cn'], baseLanguage: 'cn', substitutions: declared }).questions.length, 0);
  const audit = buildFontAudit({ fonts: {}, fontCheck: check, inventories: { pc: inv }, languages: ['cn'], baseLanguage: 'cn' });
  assert.deepEqual(audit.faces.map((face) => face.key), ['Segoe UI Historic/400']);
  assert.equal(audit.faces[0].substitution.nodes[0].alt, 'AB');
});

test('⑥ export 与 fallbacks 互斥，reason 必填，其他字体面不受影响', () => {
  const inv = { nodes: [
    ...inventory('Historic', 'Segoe UI Historic', 400).nodes,
    { id: 'text-2', scope: 'page', type: 'TEXT', status: 'determined', role: 'copy', parentId: null,
      text: { characters: 'ordinary', fontFamily: 'Ordinary Face', fontWeight: 400 } },
  ] };
  for (const declaration of [
    { reason: 'bad', export: 'image', fallbacks: ['sc'] },
    { export: 'image' },
  ]) {
    const result = checkFontFiles({ inventories: { pc: inv }, languages: ['cn'], baseLanguage: 'cn',
      substitutions: { 'Segoe UI Historic/400': declaration } });
    assert.ok(result.blockers.some((item) => item.code === 'FONT_CONFIG'));
    assert.ok(result.blockers.some((item) => item.code === 'FONT_UNSET' && item.object === 'Segoe UI Historic/400'));
  }
  const valid = checkFontFiles({ inventories: { pc: inv }, languages: ['cn'], baseLanguage: 'cn', substitutions: {
    'Segoe UI Historic/400': { reason: 'image', export: 'image' },
  } });
  assert.ok(valid.blockers.some((item) => item.code === 'FONT_UNSET' && item.object === 'Ordinary Face/400'));
  assert.equal(valid.blockers.some((item) => item.object === 'Segoe UI Historic/400'), false);
});

test('⑦ 无 fontSubstitutions 的旧配置继续只报 FONT_UNSET', () => {
  const inv = inventory('A', 'Plain Face', 400);
  const run = (substitutions) => checkFontFiles({ inventories: { pc: inv }, languages: ['cn'], baseLanguage: 'cn',
    fonts: { faces: {}, resources: {} }, ...(substitutions === undefined ? {} : { substitutions }) });
  const absent = run(undefined);
  const empty = run({});
  assert.deepEqual(absent.blockers.map(({ code, object, lang }) => ({ code, object, lang })), [
    { code: 'FONT_UNSET', object: 'Plain Face/400', lang: 'cn' },
  ]);
  assert.deepEqual(empty.blockers, absent.blockers);
  assert.equal(Object.hasOwn(buildFontAudit({ fonts: {}, fontCheck: absent, languages: ['cn'], baseLanguage: 'cn' }).faces[0], 'substitution'), false);
});
