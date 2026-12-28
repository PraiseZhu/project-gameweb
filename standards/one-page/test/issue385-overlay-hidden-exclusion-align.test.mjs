// Issue #385 回归：语言隐藏弹层的 overlayExclusions 与 hiddenDomIds 真相源对齐。
// 全部为纯 Node 合成夹具（modal-hidden-a / modal-kr-only / modal-kr-sub 等合成 ID），
// 零真实游戏/文案/真实节点 ID/本机路径依赖。
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { computeLocaleHiddenDomIds, hiddenNodeKeysToDomIds, resolveLocaleHiddenNodeKeys } from '../src/locale-visibility.mjs';
import {
  assertOverlayProofCoverage,
  checkEEntry,
  E_BROWSER_RULE,
  E_KIND,
  E_MANIFEST,
  E_SCHEMA,
  E_STAGE,
  fileHashes,
  OVERLAY_EXCLUSION_REASONS,
  resolveHiddenDomIdsByLang,
} from '../src/e-multilang/e-check.mjs';
import { verifyBrowserEvidence } from '../src/f-proof.mjs';
import { endFile } from '../src/handoff-check.mjs';
import { buildStageRecord } from '../src/stage-record.mjs';
import { byteDigest } from '../src/handoff-check.mjs';
import { sha256Hex } from '../src/canonical.mjs';

const DIGEST_A = 'a'.repeat(64);
const DIGEST_B = 'b'.repeat(64);
const TARGETS = ['tw', 'en', 'kr'];
const SCOPE_LANGUAGES = ['cn', 'tw', 'en', 'kr'];
const VIEWPORT = { width: 400, height: 300 };

function png(width, height, shade = 200) {
  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * stride;
    for (let x = 0; x < width; x += 1) {
      const at = row + 1 + x * 4;
      raw[at] = shade;
      raw[at + 1] = shade;
      raw[at + 2] = shade;
      raw[at + 3] = 255;
    }
  }
  const chunk = (type, data) => {
    const head = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    const name = Buffer.from(type, 'ascii');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(Buffer.concat([name, data])) >>> 0);
    return Buffer.concat([head, name, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const PNG_PROOF = png(VIEWPORT.width, VIEWPORT.height);
const PNG_SCREEN = png(1280, 720, 180);
const PNG_SHA = byteDigest(PNG_PROOF);

const inventoryNodes = [
  { id: '10:1', name: 'sec-a', type: 'FRAME', role: 'sec', scope: 'page' },
  // (a) hiddenInLocales 隐藏弹层：tw/en 隐藏，kr 可见。
  { id: '10:10', name: 'modal-hidden-a', type: 'FRAME', role: 'modal', scope: 'modal:hidden', hiddenInLocales: ['tw', 'en'] },
  // (b) 原生 kr 弹窗：由 langTargets 指向，kr 保留，tw/en 隐藏。
  { id: '10:20', name: 'modal-kr-only', type: 'FRAME', role: 'modal', scope: 'modal:kr' },
  // (c) 由 (b) 子树内触发器打开的子弹窗，传递归属为 kr。
  { id: '10:30', name: 'modal-kr-sub', type: 'FRAME', role: 'modal', scope: 'modal:sub' },
  {
    id: '10:40', name: 'btn-open-kr', type: 'INSTANCE', role: 'btn', scope: 'page',
    action: { type: 'open-modal', targets: [], langTargets: { kr: '10:20' } },
  },
  {
    id: '10:50', name: 'btn-open-sub', type: 'INSTANCE', role: 'btn', scope: 'modal_sub',
    parentId: '10:20', ancestorIds: ['10:20'],
    action: { type: 'open-modal', targets: ['10:30'] },
  },
];

const meta = {
  ends: ['pc'],
  baseLanguage: 'cn',
  nodes: [
    { end: 'pc', nodeId: '10:1', domId: 'sec-a', role: 'sec' },
    { end: 'pc', nodeId: '10:10', domId: 'modal-hidden-a', role: 'modal' },
    { end: 'pc', nodeId: '10:20', domId: 'modal-kr-only', role: 'modal' },
    { end: 'pc', nodeId: '10:30', domId: 'modal-kr-sub', role: 'modal' },
  ],
};

const byEnd = {
  pc: new Map(inventoryNodes.map((node) => [node.id, node])),
};

const b3 = {
  payloads: new Map([[endFile('pc'), JSON.stringify({ inventory: { nodes: inventoryNodes, attachments: {} } })]]),
  manifest: { scope: { languages: SCOPE_LANGUAGES } },
};

function obligation(overlayId, nodeId, languages = TARGETS, verifyOn = languages) {
  return {
    overlayId,
    end: 'pc',
    nodeId,
    languages,
    verifyOn,
    figmaReferenceSha256: DIGEST_A,
    referenceSha256: DIGEST_B,
    viewport: { width: 1280, height: 720 },
  };
}

const obligations = [
  obligation('modal-hidden-a', '10:10'),
  obligation('modal-kr-only', '10:20'),
  obligation('modal-kr-sub', '10:30'),
];

function localeHiddenExclusion({ lang, overlayId, nodeId }) {
  return {
    lang,
    overlayId,
    end: 'pc',
    nodeId,
    status: 'excluded',
    reason: 'locale-hidden',
    detail: { overlayId, end: 'pc', nodeId, excluded: true, exclusionReason: 'locale-hidden', source: 'hiddenDomIds' },
  };
}

function proofRow({ lang, overlayId, nodeId }) {
  return {
    lang,
    overlayId,
    end: 'pc',
    nodeId,
    status: 'pass',
    figmaReferenceSha256: DIGEST_A,
    compositeSha256: DIGEST_B,
    fingerprint: DIGEST_B,
    artifacts: {
      reference: 'browser-screenshots/overlay-' + lang + '-' + overlayId + '-reference.png',
      actual: 'browser-screenshots/overlay-' + lang + '-' + overlayId + '-actual.png',
      diff: 'browser-screenshots/overlay-' + lang + '-' + overlayId + '-diff.png',
    },
    detail: { status: 'pass', viewport: VIEWPORT, overlayId, end: 'pc', nodeId },
  };
}

function expectedRows() {
  const proofs = [];
  const exclusions = [];
  for (const row of obligations) {
    for (const lang of TARGETS) {
      if (lang === 'kr') proofs.push(proofRow({ lang, overlayId: row.overlayId, nodeId: row.nodeId }));
      else exclusions.push(localeHiddenExclusion({ lang, overlayId: row.overlayId, nodeId: row.nodeId }));
    }
  }
  return { proofs, exclusions };
}

function makeC3(root) {
  const dir = join(root, 'c3');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'stage-record.json'), '{}');
  writeFileSync(join(dir, 'check-report.json'), JSON.stringify({ deferredOverlayProofs: obligations }));
  return join(dir, 'stage-record.json');
}

function buildEPack({ overlayProofs, overlayExclusions, targets = TARGETS }) {
  const root = mkdtempSync(join(tmpdir(), 'issue385-e-'));
  const scopeVersion = SHA_CONST;
  const write = (path, bytes) => {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, bytes);
  };
  for (const role of ['reference', 'actual', 'diff']) {
    for (const row of overlayProofs) {
      write('browser-screenshots/overlay-' + row.lang + '-' + row.overlayId + '-' + role + '.png', PNG_PROOF);
    }
  }
  for (const lang of targets) write('browser-screenshots/' + lang + '-pc.png', PNG_SCREEN);
  const report = Object.fromEntries(targets.map((lang) => [lang, [{ end: 'pc', width: 1280, height: 720, state: 'sec-a', rows: [] }]]));
  const reportBytes = Buffer.from(JSON.stringify(report));
  write('browser-checks.json', reportBytes);
  write('browser-screenshots.json', Buffer.from(JSON.stringify({
    rule: E_BROWSER_RULE,
    reportSha256: byteDigest(reportBytes),
    screenshots: targets.map((lang) => ({
      lang, end: 'pc', state: 'sec-a', width: 1280, height: 720,
      path: 'browser-screenshots/' + lang + '-pc.png', sha256: byteDigest(PNG_SCREEN),
    })),
    overlayProofs,
    ...(overlayExclusions.length ? { overlayExclusions } : {}),
  })));
  for (const lang of ['cn', ...targets]) {
    write('page/' + lang + '.html', Buffer.from('<!doctype html><html lang="' + lang + '"></html>'));
  }
  write('page/css/locales.css', Buffer.from('body{}\n'));
  write('locale-guide.json', Buffer.from(JSON.stringify(Object.fromEntries(targets.map((lang) => [lang, {
    missingTranslations: [], missingImages: [], translationWarnings: [], adjustments: [],
  }])))));
  write('locale-adjustments.json', Buffer.from(JSON.stringify(Object.fromEntries(targets.map((lang) => [lang, {
    locks: [], adjustments: [],
  }])))));
  const files = fileHashes(root);
  const body = { schema: E_SCHEMA, scopeVersion, baseLanguage: 'cn', targets, inputs: [], files };
  const version = sha256Hex(body);
  const manifestBytes = Buffer.from(JSON.stringify({ ...body, version }));
  write(E_MANIFEST, manifestBytes);
  const record = buildStageRecord({
    stage: 'E', round: 1, inputs: [], result: 'pass',
    output: { kind: E_KIND, version, path: E_MANIFEST, digest: byteDigest(manifestBytes) },
  });
  write(E_STAGE, Buffer.from(JSON.stringify(record)));
  return { root, version, scopeVersion, stagePath: join(root, E_STAGE) };
}
const SHA_CONST = 'c'.repeat(64);

function withTemp(fn) {
  const root = mkdtempSync(join(tmpdir(), 'issue385-'));
  try { return fn(root); } finally { rmSync(root, { recursive: true, force: true }); }
}

// ── 正例：真相源精确输出；kr proof + tw/en locale-hidden 全链通过 ─────────

test('issue385 正例：computeLocaleHiddenDomIds / resolveHiddenDomIdsByLang 精确输出（隐藏标注 + 原生外语传递归属）', () => {
  const tw = computeLocaleHiddenDomIds({ byEnd, meta, lang: 'tw', scopeLanguages: SCOPE_LANGUAGES });
  const en = computeLocaleHiddenDomIds({ byEnd, meta, lang: 'en', scopeLanguages: SCOPE_LANGUAGES });
  const kr = computeLocaleHiddenDomIds({ byEnd, meta, lang: 'kr', scopeLanguages: SCOPE_LANGUAGES });
  assert.deepEqual(new Set(tw.hiddenDomIds), new Set(['modal-hidden-a', 'modal-kr-only', 'modal-kr-sub']));
  assert.deepEqual(new Set(en.hiddenDomIds), new Set(['modal-hidden-a', 'modal-kr-only', 'modal-kr-sub']));
  assert.deepEqual(kr.hiddenDomIds, [], 'kr 页三个弹层都可见，不能被误隐藏');
  // 传递归属弹窗在 kr 保持可见、非目标语种隐藏。
  const resolved = resolveHiddenDomIdsByLang({ b3, meta, targets: TARGETS });
  assert.ok(resolved.tw.has('modal-kr-sub'));
  assert.ok(!resolved.kr.has('modal-kr-sub'));
  assert.ok(!resolved.kr.has('modal-kr-only'));
  assert.ok(!resolved.kr.has('modal-hidden-a'));
  // 节点键转 domId 必须按第一个冒号切分，nodeId 内的冒号不能截断。
  assert.deepEqual(hiddenNodeKeysToDomIds(new Set(['pc:10:10']), meta), ['modal-hidden-a']);
  assert.ok(OVERLAY_EXCLUSION_REASONS.includes('locale-hidden'));
  const keys = resolveLocaleHiddenNodeKeys({ byEnd, meta, lang: 'tw', scopeLanguages: SCOPE_LANGUAGES });
  assert.ok(keys.hiddenNodes.has('pc:10:20'));
  assert.ok(keys.nativeForeign.get('pc').get('10:30').has('kr'));
  // 缺 b3/meta 时真相源必须返回 null，而不是伪造空集合放过。
  assert.equal(resolveHiddenDomIdsByLang({ b3: null, meta, targets: TARGETS }), null);
  assert.equal(resolveHiddenDomIdsByLang({ b3, meta: { ends: ['pc'] }, targets: TARGETS }), null);
});

test('issue385 正例：assertOverlayProofCoverage / checkEEntry / verifyBrowserEvidence 全部通过', () => {
  withTemp((dir) => {
    const { proofs, exclusions } = expectedRows();
    const hidden = resolveHiddenDomIdsByLang({ b3, meta, targets: TARGETS });
    assert.doesNotThrow(() => assertOverlayProofCoverage({
      obligations, targets: TARGETS, overlayProofs: proofs, overlayExclusions: exclusions, hiddenDomIdsByLang: hidden,
    }));
    // 同时兼容数组形态的 hiddenDomIds 真相源。
    const arrays = Object.fromEntries(Object.entries(hidden).map(([lang, set]) => [lang, [...set]]));
    assert.doesNotThrow(() => assertOverlayProofCoverage({
      obligations, targets: TARGETS, overlayProofs: proofs, overlayExclusions: exclusions, hiddenDomIdsByLang: arrays,
    }));
    // 既有三种排除原因不要求 hiddenDomIds 真相源（100% 向后兼容）。
    assert.doesNotThrow(() => assertOverlayProofCoverage({
      obligations: [obligations[0]], targets: TARGETS,
      overlayProofs: proofs.filter((row) => row.overlayId === 'modal-hidden-a' && row.lang === 'kr'),
      overlayExclusions: [
        { lang: 'tw', overlayId: 'modal-hidden-a', end: 'pc', nodeId: '10:10', status: 'excluded', reason: 'unreachable-modal' },
        { lang: 'en', overlayId: 'modal-hidden-a', end: 'pc', nodeId: '10:10', status: 'excluded', reason: 'not-target-locale' },
      ],
    }));
    const built = buildEPack({ overlayProofs: proofs, overlayExclusions: exclusions });
    try {
      const check = makeC3(dir);
      const checked = checkEEntry(built.stagePath, {
        expectedStage: 'E', expectedOutputVersion: built.version, scopeVersion: built.scopeVersion,
        beforePublish: true, check, b3, meta, targets: TARGETS,
      });
      assert.equal(checked.ok, true, checked.reason);
      const index = verifyBrowserEvidence(built.root, TARGETS, meta, { b3 });
      assert.equal(index.overlayExclusions.length, exclusions.length);
    } finally {
      rmSync(built.root, { recursive: true, force: true });
    }
  });
});

// ── 反例 1：未被隐藏的弹层伪造 locale-hidden ─────────────────────────────

test('issue385 反例1：未隐藏弹层伪造 locale-hidden 被四层严格拒绝', () => {
  withTemp((dir) => {
    const { proofs, exclusions } = expectedRows();
    // 篡改：把 kr 可见弹层的 pass proof 换成伪造 locale-hidden。
    const forgedProofs = proofs.filter((row) => !(row.lang === 'kr' && row.overlayId === 'modal-kr-only'));
    const forgedExclusions = [...exclusions, localeHiddenExclusion({ lang: 'kr', overlayId: 'modal-kr-only', nodeId: '10:20' })];
    const hidden = resolveHiddenDomIdsByLang({ b3, meta, targets: TARGETS });
    assert.throws(() => assertOverlayProofCoverage({
      obligations, targets: TARGETS, overlayProofs: forgedProofs, overlayExclusions: forgedExclusions, hiddenDomIdsByLang: hidden,
    }), /与真实隐藏清单不符/);
    const built = buildEPack({ overlayProofs: forgedProofs, overlayExclusions: forgedExclusions });
    try {
      const check = makeC3(dir);
      const checked = checkEEntry(built.stagePath, {
        expectedStage: 'E', expectedOutputVersion: built.version, scopeVersion: built.scopeVersion,
        beforePublish: true, check, b3, meta, targets: TARGETS,
      });
      assert.equal(checked.ok, false);
      assert.match(checked.reason, /与真实隐藏清单不符/);
      assert.throws(() => verifyBrowserEvidence(built.root, TARGETS, meta, { b3 }), /与真实隐藏清单不符/);
    } finally {
      rmSync(built.root, { recursive: true, force: true });
    }
  });
});

// ── 反例 2：省略真相源试图绕过 ──────────────────────────────────────────

test('issue385 反例2：带 locale-hidden 但省略 b3/meta/hiddenDomIds 真相源一律拒绝', () => {
  withTemp((dir) => {
    const { proofs, exclusions } = expectedRows();
    assert.throws(() => assertOverlayProofCoverage({
      obligations, targets: TARGETS, overlayProofs: proofs, overlayExclusions: exclusions,
    }), /缺少可核验的 hiddenDomIds 真相源/);
    const built = buildEPack({ overlayProofs: proofs, overlayExclusions: exclusions });
    try {
      const check = makeC3(dir);
      const checked = checkEEntry(built.stagePath, {
        expectedStage: 'E', expectedOutputVersion: built.version, scopeVersion: built.scopeVersion,
        beforePublish: true, check, targets: TARGETS,
      });
      assert.equal(checked.ok, false);
      assert.match(checked.reason, /缺少可核验的 hiddenDomIds 真相源|与真实隐藏清单不符/);
      assert.throws(() => verifyBrowserEvidence(built.root, TARGETS, meta), /缺少可核验的 hiddenDomIds 真相源/);
      assert.throws(() => verifyBrowserEvidence(built.root, TARGETS, meta, { b3: null }), /缺少可核验的 hiddenDomIds 真相源/);
    } finally {
      rmSync(built.root, { recursive: true, force: true });
    }
  });
});

// ── 反例 3：缺失排除记录 / 缺失 proof（复现 #385 原始失败路径） ───────────

test('issue385 反例3：合法隐藏弹层缺 overlayExclusions 与可见语种缺 proof 均严格报未覆盖', () => {
  withTemp((dir) => {
    const { proofs, exclusions } = expectedRows();
    const hidden = resolveHiddenDomIdsByLang({ b3, meta, targets: TARGETS });
    // 复现 #385 原始失败路径：tw/en 合法隐藏弹层缺失显式排除记录。
    assert.throws(() => assertOverlayProofCoverage({
      obligations, targets: TARGETS, overlayProofs: proofs, overlayExclusions: [], hiddenDomIdsByLang: hidden,
    }), /义务未覆盖/);
    const missingExclusionPack = buildEPack({ overlayProofs: proofs, overlayExclusions: [] });
    try {
      const check = makeC3(dir);
      const checked = checkEEntry(missingExclusionPack.stagePath, {
        expectedStage: 'E', expectedOutputVersion: missingExclusionPack.version, scopeVersion: missingExclusionPack.scopeVersion,
        beforePublish: true, check, b3, meta, targets: TARGETS,
      });
      assert.equal(checked.ok, false);
      assert.match(checked.reason, /义务未覆盖/);
    } finally {
      rmSync(missingExclusionPack.root, { recursive: true, force: true });
    }
    // 可见语种缺失 proof。
    const missingKrProofs = proofs.filter((row) => !(row.lang === 'kr' && row.overlayId === 'modal-hidden-a'));
    assert.throws(() => assertOverlayProofCoverage({
      obligations, targets: TARGETS, overlayProofs: missingKrProofs, overlayExclusions: exclusions, hiddenDomIdsByLang: hidden,
    }), /义务未覆盖.*modal-hidden-a \/ kr/);
    const missingProofPack = buildEPack({ overlayProofs: missingKrProofs, overlayExclusions: exclusions });
    try {
      const check = makeC3(dir);
      const checked = checkEEntry(missingProofPack.stagePath, {
        expectedStage: 'E', expectedOutputVersion: missingProofPack.version, scopeVersion: missingProofPack.scopeVersion,
        beforePublish: true, check, b3, meta, targets: TARGETS,
      });
      assert.equal(checked.ok, false);
      assert.match(checked.reason, /义务未覆盖.*modal-hidden-a \/ kr/);
    } finally {
      rmSync(missingProofPack.root, { recursive: true, force: true });
    }
  });
});

// ── 反例 4：字段篡改 / 重复 / 与 proof 冲突 ─────────────────────────────

test('issue385 反例4：end/nodeId 篡改、重复排除、与 proof 冲突均被严格拒绝', () => {
  withTemp((dir) => {
    const { proofs, exclusions } = expectedRows();
    const hidden = resolveHiddenDomIdsByLang({ b3, meta, targets: TARGETS });
    // end 与义务不符。
    assert.throws(() => assertOverlayProofCoverage({
      obligations, targets: TARGETS, overlayProofs: proofs,
      overlayExclusions: [{ ...exclusions[0], end: 'mobile' }, ...exclusions.slice(1)],
      hiddenDomIdsByLang: hidden,
    }), /端别与义务不符|缺端别或节点/);
    // nodeId 与义务不符。
    assert.throws(() => assertOverlayProofCoverage({
      obligations, targets: TARGETS, overlayProofs: proofs,
      overlayExclusions: [{ ...exclusions[0], nodeId: '10:99' }, ...exclusions.slice(1)],
      hiddenDomIdsByLang: hidden,
    }), /节点与义务不符|缺端别或节点/);
    // locale-hidden 缺 end/nodeId 字段直接拒。
    const missingFields = { ...exclusions[0], end: undefined, nodeId: undefined };
    assert.throws(() => assertOverlayProofCoverage({
      obligations, targets: TARGETS, overlayProofs: proofs,
      overlayExclusions: [missingFields, ...exclusions.slice(1)],
      hiddenDomIdsByLang: hidden,
    }), /缺端别或节点/);

    // verifyBrowserEvidence：end/nodeId 与 meta.nodes 不符。
    const built = buildEPack({ overlayProofs: proofs, overlayExclusions: [...exclusions, { ...exclusions[0], nodeId: '10:99' }] });
    try {
      assert.throws(() => verifyBrowserEvidence(built.root, TARGETS, meta, { b3 }), /不合式/);
    } finally {
      rmSync(built.root, { recursive: true, force: true });
    }
    // 重复排除记录。
    const dupBuilt = buildEPack({ overlayProofs: proofs, overlayExclusions: [...exclusions, exclusions[0]] });
    try {
      assert.throws(() => verifyBrowserEvidence(dupBuilt.root, TARGETS, meta, { b3 }), /重复/);
    } finally {
      rmSync(dupBuilt.root, { recursive: true, force: true });
    }
    // 同 (lang, overlayId) 同时存在于 proof 与 exclusion（即使 proof 合法）也冲突。
    const conflictBuilt = buildEPack({ overlayProofs: proofs, overlayExclusions: [...exclusions, {
      lang: 'kr', overlayId: 'modal-kr-only', end: 'pc', nodeId: '10:20', status: 'excluded', reason: 'unreachable-modal',
    }] });
    try {
      assert.throws(() => verifyBrowserEvidence(conflictBuilt.root, TARGETS, meta, { b3 }), /同时存在核验与排除/);
    } finally {
      rmSync(conflictBuilt.root, { recursive: true, force: true });
    }
    // 既有原因缺少 hiddenDomIds 真相源仍兼容。
    const legacyExclusions = exclusions.map((row, index) => ({
      ...row, reason: index % 2 ? 'not-target-locale' : 'unreachable-modal',
    }));
    const legacyBuilt = buildEPack({ overlayProofs: proofs, overlayExclusions: legacyExclusions });
    try {
      assert.doesNotThrow(() => verifyBrowserEvidence(legacyBuilt.root, TARGETS, meta));
      assert.doesNotThrow(() => verifyBrowserEvidence(legacyBuilt.root, TARGETS, meta, { b3 }));
    } finally {
      rmSync(legacyBuilt.root, { recursive: true, force: true });
    }
  });
});

// ── inspectF 全链：以桩上游驱动真实 f-proof 逻辑（checkEEntry + verifyBrowserEvidence） ──

async function loadInspectF(rootDir, upstream) {
  const fProofPath = fileURLToPath(new URL('../src/f-proof.mjs', import.meta.url));
  const eCheckUrl = pathToFileURL(fileURLToPath(new URL('../src/e-multilang/e-check.mjs', import.meta.url))).href;
  const wrapperPath = join(rootDir, 'e-check-stub.mjs');
  writeFileSync(wrapperPath, 'export * from ' + JSON.stringify(eCheckUrl) + ';\n'
    + 'export const checkInputs = () => globalThis.__issue385Upstream;\n');
  const wrapperUrl = pathToFileURL(wrapperPath).href;
  const source = readFileSync(fProofPath, 'utf8').replace(/from (['"])(\.\.?\/[^'"]+)\1/g, (match, quote, spec) => {
    if (spec === './e-multilang/e-check.mjs') return 'from ' + JSON.stringify(wrapperUrl);
    const absolute = fileURLToPath(new URL(spec, pathToFileURL(fProofPath)));
    return 'from ' + JSON.stringify(pathToFileURL(absolute).href);
  });
  const copyPath = join(rootDir, 'f-proof-copy.mjs');
  writeFileSync(copyPath, source);
  globalThis.__issue385Upstream = upstream;
  const mod = await import(pathToFileURL(copyPath).href + '?issue385=' + Date.now() + Math.random());
  return mod.inspectF;
}

test('issue385 正例：inspectF 全链接受 kr 证明 + tw/en locale-hidden 排除', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'issue385-inspectf-'));
  try {
    const { proofs, exclusions } = expectedRows();
    const built = buildEPack({ overlayProofs: proofs, overlayExclusions: exclusions });
    try {
      const check = makeC3(dir);
      const upstream = { meta: { ...meta, files: {} }, targets: TARGETS, inputs: [], b3 };
      const inspectF = await loadInspectF(dir, upstream);
      const accepted = inspectF({
        eRecord: built.stagePath, eVersion: built.version, scopeVersion: built.scopeVersion,
        check, targets: TARGETS,
      });
      assert.equal(accepted.status, 'pass');
      assert.deepEqual(accepted.binding.languages, ['cn', ...TARGETS]);
    } finally {
      rmSync(built.root, { recursive: true, force: true });
    }
  } finally {
    delete globalThis.__issue385Upstream;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('issue385 反例：inspectF 全链拒绝伪造 locale-hidden、缺真相源与缺排除记录', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'issue385-inspectf-neg-'));
  try {
    const { proofs, exclusions } = expectedRows();
    const check = makeC3(dir);
    // 1) 未隐藏弹层伪造 locale-hidden。
    const forgedProofs = proofs.filter((row) => !(row.lang === 'kr' && row.overlayId === 'modal-kr-only'));
    const forgedExclusions = [...exclusions, localeHiddenExclusion({ lang: 'kr', overlayId: 'modal-kr-only', nodeId: '10:20' })];
    const forgedPack = buildEPack({ overlayProofs: forgedProofs, overlayExclusions: forgedExclusions });
    try {
      mkdirSync(join(dir, 'a'), { recursive: true });
      const inspectF = await loadInspectF(join(dir, 'a'), { meta: { ...meta, files: {} }, targets: TARGETS, inputs: [], b3 });
      assert.throws(() => inspectF({
        eRecord: forgedPack.stagePath, eVersion: forgedPack.version, scopeVersion: forgedPack.scopeVersion,
        check, targets: TARGETS,
      }), /与真实隐藏清单不符/);
    } finally {
      rmSync(forgedPack.root, { recursive: true, force: true });
    }
    // 2) 省略 b3 真相源。
    const noSourcePack = buildEPack({ overlayProofs: proofs, overlayExclusions: exclusions });
    try {
      mkdirSync(join(dir, 'b'), { recursive: true });
      const inspectF = await loadInspectF(join(dir, 'b'), {
        meta: { ...meta, files: {} }, targets: TARGETS, inputs: [], b3: { manifest: { scope: { languages: SCOPE_LANGUAGES } } },
      });
      assert.throws(() => inspectF({
        eRecord: noSourcePack.stagePath, eVersion: noSourcePack.version, scopeVersion: noSourcePack.scopeVersion,
        check, targets: TARGETS,
      }), /缺少可核验的 hiddenDomIds 真相源/);
    } finally {
      rmSync(noSourcePack.root, { recursive: true, force: true });
    }
    // 3) 合法隐藏弹层缺失排除记录。
    const missingPack = buildEPack({ overlayProofs: proofs, overlayExclusions: [] });
    try {
      mkdirSync(join(dir, 'c'), { recursive: true });
      const inspectF = await loadInspectF(join(dir, 'c'), { meta: { ...meta, files: {} }, targets: TARGETS, inputs: [], b3 });
      assert.throws(() => inspectF({
        eRecord: missingPack.stagePath, eVersion: missingPack.version, scopeVersion: missingPack.scopeVersion,
        check, targets: TARGETS,
      }), /义务未覆盖/);
    } finally {
      rmSync(missingPack.root, { recursive: true, force: true });
    }
  } finally {
    delete globalThis.__issue385Upstream;
    rmSync(dir, { recursive: true, force: true });
  }
});
