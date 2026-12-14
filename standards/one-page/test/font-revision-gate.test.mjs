// fontMapRevisions 身份闸测试（2026-12-14 Lead 决定）：
// 已在修订通道登记过的 family/weight/lang → resourceId 映射，核验按登记的目标字体走。
// 「文件身份与稿面 family 不一致」豁免（这正是修订目的）；字形覆盖、字重、文件可用性
// 与摘要照常用目标字体查。未登记修订的行仍按稿面 family 核身份。
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { checkFontFiles, revisionTargets } from '../src/fonts-b2.mjs';

const WT = resolve(import.meta.dirname, '../../..');
const SANS = readFileSync(join(WT, 'skills/torchlight-web/fonts/NotoSansSC-VF.ttf'));   // 目标字体 Noto Sans SC
const SERIF = readFileSync(join(WT, 'skills/torchlight-web/fonts/NotoSerifSC-VF.ttf')); // 稿面字体 Noto Serif SC

function sha256(buf) { return `sha256:${createHash('sha256').update(buf).digest('hex')}`; }

const FAMILY = 'Noto Serif SC';
const KEY = `${FAMILY}/700`;

/** 构造：稿面 Noto Serif SC/700；cn 用真 serif，kr 修订改指 sans（family 不同）。 */
function fixture({ krText = '不韩', revision = true, cnText = '首页' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'font-rev-'));
  writeFileSync(join(dir, 'sans.ttf'), SANS);
  writeFileSync(join(dir, 'serif.ttf'), SERIF);
  const inv = {
    nodes: [{ id: 't1', name: 'copy/文', type: 'TEXT', status: 'determined', role: 'copy', parentId: null,
      text: { characters: cnText, fontFamily: FAMILY, fontWeight: 700 } }],
  };
  const translations = { matched: [{ nodeId: 't1', byLang: { kr: krText } }] };
  const fonts = {
    faces: { [KEY]: { cn: 'serif-res', kr: 'sans-res' } },
    resources: {
      'serif-res': { file: 'serif.ttf', digest: sha256(SERIF), format: 'ttf', source: 'test', license: 'OFL',
        licenseReview: { status: 'confirmed', evidence: 'fixture' } },
      'sans-res': { file: 'sans.ttf', digest: sha256(SANS), format: 'ttf', source: 'test', license: 'OFL',
        licenseReview: { status: 'confirmed', evidence: 'fixture' } },
    },
  };
  const fontMapRevisions = revision ? [{ at: '2026-12-14T08:00:00.000Z', entries: [{ key: KEY, lang: 'kr', before: null, after: 'sans-res' }] }] : null;
  return {
    dir,
    check: () => checkFontFiles({
      inventories: { pc: inv },
      languages: ['cn', 'kr'], baseLanguage: 'cn',
      fonts, configDir: dir, translations, fontMapRevisions,
    }),
  };
}

test('revisionTargets：键按 family/weight|lang，取最新一条修订', () => {
  const targets = revisionTargets([
    { entries: [{ key: KEY, lang: 'kr', after: 'old-res' }] },
    { entries: [{ key: KEY, lang: 'kr', after: 'new-res' }, { key: KEY, lang: 'tw', after: 'tw-res' }] },
  ]);
  assert.equal(targets.get(KEY + '|kr'), 'new-res');
  assert.equal(targets.get(KEY + '|tw'), 'tw-res');
  assert.equal(revisionTargets(null).size, 0);
  assert.equal(revisionTargets('garbage').size, 0);
});

test('未修订时目标字体 family 不符 → FONT_IDENTITY 拦（回归对照）', () => {
  const blockers = fixture({ revision: false }).check().blockers;
  const identity = blockers.filter((row) => row.code === 'FONT_IDENTITY' && row.lang === 'kr');
  assert.ok(identity.length, `未修订必须拦身份不符：${JSON.stringify(blockers.map((b) => b.code))}`);
  assert.match(identity[0].missing, /Noto Sans SC/);
});

test('修订登记后：身份豁免，且字形/摘要/容器全部照常用目标字体查 → 无 blocker', () => {
  const res = fixture({ revision: true }).check();
  assert.deepEqual(res.blockers, [], JSON.stringify(res.blockers.map((b) => [b.code, b.lang, b.missing])));
});

test('修订不豁免字形覆盖：目标字体缺的字仍 FONT_GLYPH', () => {
  // ♞（U+265E）不在 Noto Sans SC cmap 中
  const blockers = fixture({ revision: true, krText: '不♞' }).check().blockers;
  const glyph = blockers.filter((row) => row.code === 'FONT_GLYPH' && row.lang === 'kr');
  assert.ok(glyph.length, `修订不得豁免缺字：${JSON.stringify(blockers.map((b) => b.code))}`);
  assert.match(glyph[0].missing, /缺字/);
});

test('修订只影响登记的 lang：同 key 未登记的 cn 行不受豁免影响（cn 用真 serif 本就通过）', () => {
  // cn 映射换成 sans（family 不符）但修订只覆盖 kr → cn 必须仍拦
  const dir = mkdtempSync(join(tmpdir(), 'font-rev-cn-'));
  writeFileSync(join(dir, 'sans.ttf'), SANS);
  const inv = { nodes: [{ id: 't1', name: 'copy/文', type: 'TEXT', status: 'determined', role: 'copy', parentId: null,
    text: { characters: '首页', fontFamily: FAMILY, fontWeight: 700 } }] };
  const blockers = checkFontFiles({
    inventories: { pc: inv },
    languages: ['cn', 'kr'], baseLanguage: 'cn',
    fonts: {
      faces: { [KEY]: { cn: 'sans-res', kr: 'sans-res' } },
      resources: { 'sans-res': { file: 'sans.ttf', digest: sha256(SANS), format: 'ttf', source: 'test', license: 'OFL',
        licenseReview: { status: 'confirmed', evidence: 'fixture' } } },
    },
    configDir: dir,
    translations: { matched: [{ nodeId: 't1', byLang: { kr: '不韩' } }] },
    fontMapRevisions: [{ at: '2026-12-14T08:00:00.000Z', entries: [{ key: KEY, lang: 'kr', before: null, after: 'sans-res' }] }],
  }).blockers;
  const cnIdentity = blockers.filter((row) => row.code === 'FONT_IDENTITY' && row.lang === 'cn');
  const krIdentity = blockers.filter((row) => row.code === 'FONT_IDENTITY' && row.lang === 'kr');
  assert.ok(cnIdentity.length, '修订 kr 不得顺带豁免 cn');
  assert.equal(krIdentity.length, 0, '修订 kr 行应豁免');
});

test('当前映射与修订目标不一致（改指其它资源）→ 不豁免', () => {
  const dir = mkdtempSync(join(tmpdir(), 'font-rev-drift-'));
  writeFileSync(join(dir, 'sans.ttf'), SANS);
  const inv = { nodes: [{ id: 't1', name: 'copy/文', type: 'TEXT', status: 'determined', role: 'copy', parentId: null,
    text: { characters: '首页', fontFamily: FAMILY, fontWeight: 700 } }] };
  const blockers = checkFontFiles({
    inventories: { pc: inv },
    languages: ['cn', 'kr'], baseLanguage: 'cn',
    fonts: {
      faces: { [KEY]: { cn: 'sans-res', kr: 'other-res' } },
      resources: {
        'sans-res': { file: 'sans.ttf', digest: sha256(SANS), format: 'ttf', source: 'test', license: 'OFL',
          licenseReview: { status: 'confirmed', evidence: 'fixture' } },
        'other-res': { file: 'sans.ttf', digest: sha256(SANS), format: 'ttf', source: 'test', license: 'OFL',
          licenseReview: { status: 'confirmed', evidence: 'fixture' } },
      },
    },
    configDir: dir,
    translations: { matched: [{ nodeId: 't1', byLang: { kr: '不韩' } }] },
    fontMapRevisions: [{ entries: [{ key: KEY, lang: 'kr', before: null, after: 'sans-res' }] }],
  }).blockers;
  assert.ok(blockers.some((row) => row.code === 'FONT_IDENTITY' && row.lang === 'kr'),
    '映射漂移到未登记资源不得豁免：' + JSON.stringify(blockers.map((b) => b.code)));
});
