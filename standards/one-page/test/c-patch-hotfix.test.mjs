import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ASSET_MANIFEST, ASSET_SCHEMA, describeFile, measureAssets } from '../src/assets-manifest.mjs';
import { sha256Hex } from '../src/canonical.mjs';
import { REPORT, SINGLE_PAGE } from '../src/c-check/evidence.mjs';
import { pixelScope } from '../src/c-check/pixel-scope.mjs';
import { assetFiles, checkPage, itemDigest, PAGE_KIND, PAGE_META, PAGE_SCHEMA, PAGE_STAGE, pageInputs } from '../src/c-page-check.mjs';
import { sharedExpansion } from '../src/c-patch-expansion.mjs';
import {
  HOTFIX_DECLARATION_SCHEMA,
  HOTFIX_RECORD,
  HOTFIX_SCHEMA,
  HOTFIX_STAGE,
  HOTFIX_SUMMARY,
  HOTFIX_SUMMARY_SCHEMA,
  resolveHotfixAffectedScope,
  runHotfixGate,
  validateHotfixDeclaration,
  verifyHotfixRound,
} from '../src/c-patch-hotfix.mjs';
import { snapshotDeliveryFiles } from '../src/c-patch-fingerprint.mjs';
import { byteDigest } from '../src/handoff-check.mjs';
import { buildStageRecord } from '../src/stage-record.mjs';

const packageRoot = fileURLToPath(new URL('..', import.meta.url));
const repoRoot = realpathSync.native(fileURLToPath(new URL('../../..', import.meta.url)));
const hotfixCli = fileURLToPath(new URL('../src/c-patch-hotfix.mjs', import.meta.url));

const PNG_1X1 = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
);

function fixtureRoot(context, prefix = 'hotfix-') {
  const temp = join(repoRoot, '_tmp');
  mkdirSync(temp, { recursive: true });
  const dir = mkdtempSync(join(temp, prefix));
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  return realpathSync.native(dir);
}

function writeJson(path, value) {
  const bytes = Buffer.from(JSON.stringify(value, null, 2) + '\n', 'utf8');
  writeFileSync(path, bytes);
  return { path, bytes, sha256: byteDigest(bytes) };
}

function makePixelsForPage(pageMeta) {
  return pixelScope(pageMeta).map(({ screen, caseId, evidenceType, panel }) => ({
    screenId: screen.domId,
    domId: panel?.domId ?? screen.domId,
    caseId,
    ...(evidenceType ? { evidenceType } : {}),
    region: null,
    status: 'pass',
  }));
}

function createSignedC3Stub(root, base, name = 'c3-baseline') {
  const checkDir = join(root, name);
  mkdirSync(checkDir, { recursive: true });
  const reportBody = {
    schema: 'onepage-c-single-page/v1',
    status: 'pass',
    round: 0,
    pageVersion: base.pageVersion,
    scopeVersion: base.scopeVersion,
    files: base.manifest.files,
    findings: [],
    pixels: makePixelsForPage(base.manifest),
  };
  const reportVersion = sha256Hex(reportBody);
  const reportBytes = Buffer.from(JSON.stringify({ ...reportBody, version: reportVersion }, null, 2) + '\n');
  writeFileSync(join(checkDir, REPORT), reportBytes);
  const stage = buildStageRecord({
    stage: 'C',
    round: 1,
    result: 'pass',
    inputs: [{ kind: PAGE_KIND, version: base.pageVersion, scopeVersion: base.scopeVersion }],
    output: { kind: SINGLE_PAGE, version: reportVersion, path: REPORT, digest: byteDigest(reportBytes) },
  });
  const stagePath = join(checkDir, PAGE_STAGE);
  writeFileSync(stagePath, JSON.stringify(stage, null, 2) + '\n');
  return { checkDir, stagePath, checkVersion: reportVersion };
}

function buildCStageFixture(root) {
  const pack = join(root, 'c2.r1');
  const pageDir = join(pack, 'page');
  mkdirSync(join(pageDir, 'css'), { recursive: true });
  mkdirSync(join(pageDir, 'js'), { recursive: true });
  mkdirSync(join(pageDir, 'assets'), { recursive: true });

  const scopeVersion = '1'.repeat(64);
  const b3Version = '2'.repeat(64);
  const b3Digest = '3'.repeat(64);
  const assetPath = 'assets/hero.svg';
  const svgBytes = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#fff"/></svg>\n');
  writeFileSync(join(pageDir, assetPath), svgBytes);

  const assetItem = {
    path: assetPath,
    bytes: svgBytes.length,
    sha256: byteDigest(svgBytes),
    format: 'svg',
    end: 'pc',
    nodeId: '10:3',
    module: '10:2',
    box: { x: 0, y: 0, w: 3840, h: 2160 },
    visualFingerprint: '4'.repeat(64),
    referenced: true,
  };
  const assetManifestBody = {
    schema: ASSET_SCHEMA,
    baseLanguage: 'cn',
    b3: { version: b3Version, scopeVersion, manifestSha256: b3Digest },
    assets: [assetItem],
    fonts: [],
    retained: [],
    measurement: measureAssets([assetItem]),
  };
  const assetManifestVersion = sha256Hex(assetManifestBody);
  const assetManifestBytes = Buffer.from(JSON.stringify({ ...assetManifestBody, version: assetManifestVersion }, null, 2) + '\n');
  writeFileSync(join(pageDir, ASSET_MANIFEST), assetManifestBytes);

  const html = [
    '<!doctype html>',
    '<html lang="zh-CN">',
    '<head><meta charset="utf-8"><link rel="stylesheet" href="css/styles.css"><link rel="stylesheet" href="css/mobile.css"><link rel="stylesheet" href="css/locales.css"></head>',
    '<body>',
    '<div data-device="pc"><section id="sec-pc-1" class="screen is-current" data-screen="1"><img id="img-hero" src="assets/hero.svg" alt="hero"></section></div>',
    '<div data-device="mobile"><section id="sec-mobile-1" class="screen is-current" data-screen="1"><button id="btn-reserve" data-action="btn-reserve">立即预约</button></section></div>',
    '<div id="modal-reserve" role="dialog" hidden><p>预约弹窗内容</p></div>',
    '<script src="js/config.js"></script><script src="js/main.js" defer></script>',
    '</body></html>',
  ].join('\n');
  const stylesCss = 'body { margin: 0; } #sec-pc-1 { display: block; }\n';
  const mobileCss = '@media (max-width: 1024px) { #btn-reserve { padding: 8px; } }\n';
  const localesCss = '/* locales */\n';
  const configJs = 'window.OnePageConfig = JSON.parse(' + JSON.stringify(JSON.stringify({
    language: 'cn',
    links: {},
    languageUrls: {},
    social: {},
    dataUrl: null,
    bindings: {},
    components: {},
    actions: {
      'btn-reserve': { type: 'open-modal', targets: ['modal-reserve'] },
    },
  })) + ');\n';
  const mainJs = 'document.documentElement.dataset.dataState = "unpublished";\n';
  const readmeMd = '# One Page Fixture\n';

  writeFileSync(join(pageDir, 'cn.html'), html);
  writeFileSync(join(pageDir, 'css/styles.css'), stylesCss);
  writeFileSync(join(pageDir, 'css/mobile.css'), mobileCss);
  writeFileSync(join(pageDir, 'css/locales.css'), localesCss);
  writeFileSync(join(pageDir, 'js/config.js'), configJs);
  writeFileSync(join(pageDir, 'js/main.js'), mainJs);
  writeFileSync(join(pageDir, 'README.md'), readmeMd);

  const fileList = [
    'page/cn.html',
    'page/css/styles.css',
    'page/css/mobile.css',
    'page/css/locales.css',
    'page/js/config.js',
    'page/js/main.js',
    'page/README.md',
    'page/' + ASSET_MANIFEST,
    ...assetFiles(assetManifestBody).map((item) => 'page/' + item.path),
  ];
  const files = Object.fromEntries(fileList.map((rel) => [rel, itemDigest(describeFile(pack, rel))]));

  const pageBody = {
    schema: PAGE_SCHEMA,
    scopeVersion,
    baseLanguage: 'cn',
    ends: ['pc', 'mobile'],
    b3: { kind: 'b-handoff', version: b3Version, digest: b3Digest },
    c1: { kind: 'c-assets', version: assetManifestVersion, digest: byteDigest(assetManifestBytes) },
    nodes: [
      { domId: 'sec-pc-1', nodeId: '10:2', end: 'pc', role: 'sec', module: '10:2', designBox: { x: 0, y: 0, w: 3840, h: 2160 } },
      { domId: 'img-hero', nodeId: '10:3', end: 'pc', role: 'img', module: '10:2', asset: assetPath, designBox: { x: 0, y: 0, w: 3840, h: 2160 } },
      { domId: 'sec-mobile-1', nodeId: '20:2', end: 'mobile', role: 'sec', module: '20:2', designBox: { x: 0, y: 0, w: 750, h: 1624 } },
      { domId: 'btn-reserve', nodeId: '20:4', end: 'mobile', role: 'btn', module: '20:2', designBox: { x: 100, y: 200, w: 300, h: 90 } },
      { domId: 'modal-reserve', nodeId: '21:1', end: 'mobile', role: 'modal', module: null, designBox: { x: 40, y: 120, w: 670, h: 900 } },
    ],
    tabBindings: [],
    files,
  };
  const pageVersion = sha256Hex(pageBody);
  const pageBytes = Buffer.from(JSON.stringify({ ...pageBody, version: pageVersion }, null, 2) + '\n');
  writeFileSync(join(pack, PAGE_META), pageBytes);
  const stage = buildStageRecord({
    stage: 'C',
    round: 1,
    result: 'pass',
    inputs: pageInputs(pageBody),
    output: { kind: PAGE_KIND, version: pageVersion, path: PAGE_META, digest: byteDigest(pageBytes) },
  });
  writeFileSync(join(pack, PAGE_STAGE), JSON.stringify(stage, null, 2) + '\n');

  const checked = checkPage({ pack, expectVersion: pageVersion, scopeVersion });
  assert.equal(checked.ok, true, checked.reason);
  return { pack, pageVersion, scopeVersion, manifest: checked.manifest };
}

function buildMultiLangFixture(root) {
  const baseline = join(root, 'multilang-baseline');
  mkdirSync(join(baseline, 'css'), { recursive: true });
  mkdirSync(join(baseline, 'js'), { recursive: true });
  mkdirSync(join(baseline, 'assets'), { recursive: true });
  writeFileSync(join(baseline, 'assets/hero.png'), PNG_1X1);
  writeFileSync(join(baseline, 'css/styles.css'), 'body { margin: 0; }\n');
  writeFileSync(join(baseline, 'css/mobile.css'), '@media (max-width: 1024px) { #btn-reserve { padding: 8px; } }\n');
  writeFileSync(join(baseline, 'css/locales.css'), 'html:lang(en) #btn-reserve { letter-spacing: 0.02em; }\n');
  writeFileSync(join(baseline, 'js/config.js'), 'window.OnePageConfig = JSON.parse(' + JSON.stringify(JSON.stringify({ language: 'cn', links: {}, actions: {} })) + ');\n');
  writeFileSync(join(baseline, 'js/main.js'), 'window.__ok = true;\n');
  const htmlOf = (lang, tag, text) => [
    '<!doctype html>',
    `<html lang="${tag}">`,
    '<head><meta charset="utf-8"><link rel="stylesheet" href="css/styles.css"><link rel="stylesheet" href="css/mobile.css"><link rel="stylesheet" href="css/locales.css"></head>',
    `<body><main><img src="assets/hero.png" alt="hero"><button id="btn-reserve">${text}</button><div id="modal-reserve" hidden>modal</div></main>`,
    '<script src="js/config.js"></script><script src="js/main.js" defer></script></body></html>',
  ].join('\n');
  writeFileSync(join(baseline, 'cn.html'), htmlOf('cn', 'zh-CN', '立即预约'));
  writeFileSync(join(baseline, 'en.html'), htmlOf('en', 'en', 'Pre-register'));
  const snap = snapshotDeliveryFiles(baseline);
  const manifest = writeJson(join(root, 'baseline-manifest.json'), {
    languages: ['cn', 'en'],
    ends: ['pc', 'mobile'],
    files: snap.files,
    version: snap.manifestSha256,
  });
  return { baseline, manifest, snap };
}

function makePassingCCheckStub(onCall) {
  return async (opts) => {
    onCall?.(opts);
    const checked = checkPage({ pack: opts.pack, expectVersion: opts.expectVersion, scopeVersion: opts.scopeVersion });
    assert.equal(checked.ok, true, '传给 runCCheck 的热修 build 必须通过 checkPage：' + checked.reason);
    const checkRoot = join(opts.out, 'c3-check-stub');
    mkdirSync(checkRoot, { recursive: true });
    writeFileSync(join(checkRoot, REPORT), JSON.stringify({ status: 'pass', pixels: makePixelsForPage(checked.manifest) }));
    writeFileSync(join(checkRoot, PAGE_STAGE), JSON.stringify({ stage: 'C', result: 'pass' }));
    return {
      status: 'pass',
      rounds: [{
        root: checkRoot,
        version: '9'.repeat(64),
        pageVersion: opts.expectVersion,
        status: 'pass',
        notRun: [],
        findings: [{ check: 'D04', id: 'D04:sec-mobile-1:default:btn-reserve', status: 'pass' }],
        problems: [],
      }],
    };
  };
}

test('SC1 契约：package.json 与 SKILL.md 登记热修命令 c:hotfix 与落盘文件名', () => {
  const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts['c:hotfix'], 'node src/c-patch-hotfix.mjs');
  const skill = readFileSync(join(packageRoot, 'SKILL.md'), 'utf8');
  for (const token of ['c:hotfix', 'hotfix.r<N>', HOTFIX_RECORD, HOTFIX_SUMMARY, HOTFIX_STAGE, HOTFIX_DECLARATION_SCHEMA]) {
    assert.ok(skill.includes(token), `SKILL.md 缺少热修契约说明：${token}`);
  }
});

test('SC1 单元：变更声明校验覆盖正常、缺字段、越界宽度、重复路径与缺弹窗声明', () => {
  const valid = validateHotfixDeclaration({
    schema: HOTFIX_DECLARATION_SCHEMA,
    reason: '修正手机端预约按钮内边距',
    actor: 'tester',
    stage: 'C',
    changedFiles: ['page/css/mobile.css'],
    affectedScope: {
      stage: 'C',
      languages: ['cn'],
      ends: ['mobile'],
      widths: [750, 390],
      modals: ['modal-reserve'],
      domIds: ['btn-reserve'],
    },
  });
  assert.deepEqual(valid.changedFiles, ['css/mobile.css']);
  assert.deepEqual(valid.affectedScope.widths, [390, 750]);

  assert.throws(() => validateHotfixDeclaration(null), /缺少变更声明/);
  assert.throws(() => validateHotfixDeclaration({ schema: 'wrong' }), /schema/);
  assert.throws(() => validateHotfixDeclaration({
    schema: HOTFIX_DECLARATION_SCHEMA, reason: 'x', actor: 'a', stage: 'C', changedFiles: [],
    affectedScope: { stage: 'C', languages: ['cn'], ends: ['mobile'], widths: [390], modals: [] },
  }), /changedFiles/);
  assert.throws(() => validateHotfixDeclaration({
    schema: HOTFIX_DECLARATION_SCHEMA, reason: 'x', actor: 'a', stage: 'C', changedFiles: ['../outside.css'],
    affectedScope: { stage: 'C', languages: ['cn'], ends: ['mobile'], widths: [390], modals: [] },
  }), /路径非法/);
  assert.throws(() => validateHotfixDeclaration({
    schema: HOTFIX_DECLARATION_SCHEMA, reason: 'x', actor: 'a', stage: 'C', changedFiles: ['css/mobile.css'],
    affectedScope: { stage: 'C', languages: ['cn'], ends: ['mobile'], widths: [1920], modals: [] },
  }), /mobile 端/);
  assert.throws(() => validateHotfixDeclaration({
    schema: HOTFIX_DECLARATION_SCHEMA, reason: 'x', actor: 'a', stage: 'C', changedFiles: ['css/styles.css'],
    affectedScope: { stage: 'C', languages: ['cn'], ends: ['pc', 'mobile'], widths: [1920], modals: [] },
  }), /双端热修/);
  assert.throws(() => validateHotfixDeclaration({
    schema: HOTFIX_DECLARATION_SCHEMA, reason: 'x', actor: 'a', stage: 'C', changedFiles: ['css/mobile.css'],
    affectedScope: { stage: 'C', languages: ['cn'], ends: ['mobile'], widths: [390] },
  }), /modals/);
});

test('SC1 单元：resolveHotfixAffectedScope 覆盖素材反推、弹窗内 module:null 素材、错误端别与虚构节点拦截', (context) => {
  const root = fixtureRoot(context, 'hotfix-scope-');
  const product = join(root, 'page');
  mkdirSync(join(product, 'js'), { recursive: true });
  writeFileSync(join(product, 'js/config.js'), 'window.OnePageConfig = JSON.parse(' + JSON.stringify(JSON.stringify({ language: 'cn', actions: {} })) + ');\n');
  const pageMeta = {
    baseLanguage: 'cn',
    ends: ['pc', 'mobile'],
    nodes: [
      { domId: 'sec-pc-1', nodeId: '10:2', end: 'pc', role: 'sec', module: '10:2' },
      { domId: 'img-hero', nodeId: '10:3', end: 'pc', role: 'img', module: '10:2', asset: 'assets/hero.webp' },
      { domId: 'sec-mobile-1', nodeId: '20:2', end: 'mobile', role: 'sec', module: '20:2' },
      { domId: 'modal-reserve', nodeId: '21:1', end: 'mobile', role: 'modal', module: null },
      { domId: 'img-modal-qr', nodeId: '21:2', end: 'mobile', role: 'img', module: null, ancestors: ['21:1'], asset: 'assets/qr.webp' },
    ],
    tabBindings: [],
  };
  const baseFiles = { 'assets/hero.webp': { bytes: 10, sha256: 'a'.repeat(64) }, 'assets/qr.webp': { bytes: 10, sha256: 'b'.repeat(64) } };
  const nextFiles = { 'assets/hero.webp': { bytes: 10, sha256: 'c'.repeat(64) }, 'assets/qr.webp': { bytes: 10, sha256: 'd'.repeat(64) } };

  // 正常：修改 PC 素材自动通过 affectedDomIds 反推 img-hero
  const pcScope = resolveHotfixAffectedScope({
    declaration: validateHotfixDeclaration({
      schema: HOTFIX_DECLARATION_SCHEMA, reason: '换图', actor: 'a', stage: 'E', changedFiles: ['assets/hero.webp'],
      affectedScope: { stage: 'E', languages: ['cn'], ends: ['pc'], widths: [1920], modals: [] },
    }),
    pageMeta, candidateProductRoot: product, baselineFiles: baseFiles, candidateFiles: nextFiles,
  });
  assert.deepEqual(pcScope.affectedDomIds, ['img-hero']);
  assert.equal(pcScope.scopedTargets.screens[0].screenId, 'sec-pc-1');

  // 反例：修改 PC 素材但只报 mobile 端 -> 拒绝
  assert.throws(() => resolveHotfixAffectedScope({
    declaration: validateHotfixDeclaration({
      schema: HOTFIX_DECLARATION_SCHEMA, reason: '漏端', actor: 'a', stage: 'E', changedFiles: ['assets/hero.webp'],
      affectedScope: { stage: 'E', languages: ['cn'], ends: ['mobile'], widths: [390], modals: [] },
    }),
    pageMeta, candidateProductRoot: product, baselineFiles: baseFiles, candidateFiles: nextFiles,
  }), /命中 pc 端节点 img-hero/);

  // 正常：弹窗内 module:null 素材反推到 img-modal-qr，且要求声明所在弹窗
  const modalScope = resolveHotfixAffectedScope({
    declaration: validateHotfixDeclaration({
      schema: HOTFIX_DECLARATION_SCHEMA, reason: '改弹窗二维码图', actor: 'a', stage: 'E', changedFiles: ['assets/qr.webp'],
      affectedScope: { stage: 'E', languages: ['cn'], ends: ['mobile'], widths: [390], modals: ['modal-reserve'] },
    }),
    pageMeta, candidateProductRoot: product, baselineFiles: baseFiles, candidateFiles: nextFiles,
  });
  assert.deepEqual(modalScope.affectedDomIds, ['img-modal-qr', 'modal-reserve']);

  // 反例：改弹窗内素材但 modals 未声明该弹窗 -> 拒绝
  assert.throws(() => resolveHotfixAffectedScope({
    declaration: validateHotfixDeclaration({
      schema: HOTFIX_DECLARATION_SCHEMA, reason: '改弹窗图漏报弹窗', actor: 'a', stage: 'E', changedFiles: ['assets/qr.webp'],
      affectedScope: { stage: 'E', languages: ['cn'], ends: ['mobile'], widths: [390], modals: [] },
    }),
    pageMeta, candidateProductRoot: product, baselineFiles: baseFiles, candidateFiles: nextFiles,
  }), /位于弹窗 modal-reserve 内/);

  // 反例：虚构 domId / modal / 跨端 relatedModules -> 拒绝
  assert.throws(() => resolveHotfixAffectedScope({
    declaration: validateHotfixDeclaration({
      schema: HOTFIX_DECLARATION_SCHEMA, reason: '虚构', actor: 'a', stage: 'E', changedFiles: ['cn.html'],
      affectedScope: { stage: 'E', languages: ['cn'], ends: ['mobile'], widths: [390], modals: [], domIds: ['nonexistent-dom'] },
    }),
    pageMeta, candidateProductRoot: product, baselineFiles: baseFiles, candidateFiles: nextFiles,
  }), /不存在的 DOM 节点/);
  assert.throws(() => resolveHotfixAffectedScope({
    declaration: validateHotfixDeclaration({
      schema: HOTFIX_DECLARATION_SCHEMA, reason: '跨端模块', actor: 'a', stage: 'E', changedFiles: ['cn.html'],
      affectedScope: { stage: 'E', languages: ['cn'], ends: ['mobile'], widths: [390], modals: [], relatedModules: [{ end: 'pc', nodeId: '10:3' }] },
    }),
    pageMeta, candidateProductRoot: product, baselineFiles: baseFiles, candidateFiles: nextFiles,
  }), /affectedScope\.relatedModules/);
});

test('SC1 正例与全方位防篡改：C 阶段热修通过 affectedDomIds + runCCheck + verifySharedExpansion，并拦截轮次内外任意篡改', async (context) => {
  const root = fixtureRoot(context, 'hotfix-pass-');
  const base = buildCStageFixture(root);
  const baselineBefore = snapshotDeliveryFiles(join(base.pack, 'page')).files;

  const candidate = join(root, 'candidate');
  cpSync(join(base.pack, 'page'), candidate, { recursive: true });
  writeFileSync(join(candidate, 'css/mobile.css'), '@media (max-width: 1024px) { #btn-reserve { padding: 12px; } }\n');

  const decl = writeJson(join(root, 'declaration.json'), {
    schema: HOTFIX_DECLARATION_SCHEMA,
    reason: '热修手机端 390px 预约按钮内边距',
    actor: 'shaoshenze',
    stage: 'C',
    changedFiles: ['page/css/mobile.css'],
    affectedScope: {
      stage: 'C',
      languages: ['cn'],
      ends: ['mobile'],
      widths: [390, 750],
      modals: ['modal-reserve'],
      domIds: ['btn-reserve'],
      relatedModules: [{ end: 'mobile', nodeId: '20:4' }],
    },
  });

  const runDir = join(root, 'runs');
  mkdirSync(runDir);
  let capturedCheckOpts = null;
  const runCCheckStub = makePassingCCheckStub((opts) => { capturedCheckOpts = opts; });

  const result = await runHotfixGate({
    baselinePack: base.pack,
    baselineVersion: base.pageVersion,
    scopeVersion: base.scopeVersion,
    candidateDir: candidate,
    declaration: decl.path,
    declarationSha256: decl.sha256,
    runDir,
    runCCheckImpl: runCCheckStub,
  });

  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.status, 'pass');
  assert.equal(result.round, 1);
  assert.ok(capturedCheckOpts, '必须真实复用 runCCheck 入口');
  assert.deepEqual(capturedCheckOpts.patchSource.hotfix.affectedDomIds, ['btn-reserve', 'modal-reserve']);
  assert.deepEqual(result.affectedDomIds, ['btn-reserve', 'modal-reserve']);
  assert.deepEqual(result.changedFiles, ['css/mobile.css']);

  for (const name of [HOTFIX_RECORD, HOTFIX_SUMMARY, HOTFIX_STAGE, 'declaration.json', 'scoped-check.json']) {
    assert.equal(existsSync(join(result.pack, name)), true, '缺少落盘文件：' + name);
  }
  const record = JSON.parse(readFileSync(result.recordPath, 'utf8'));
  const summary = JSON.parse(readFileSync(result.summaryPath, 'utf8'));
  assert.equal(record.schema, HOTFIX_SCHEMA);
  assert.equal(summary.schema, HOTFIX_SUMMARY_SCHEMA);
  assert.equal(record.diff.modified.length, 1);
  assert.equal(record.diff.modified[0].path, 'css/mobile.css');
  assert.notEqual(record.diff.modified[0].before.sha256, record.diff.modified[0].after.sha256);
  assert.deepEqual(snapshotDeliveryFiles(join(base.pack, 'page')).files, baselineBefore, '原基线不得被修改');

  // 独立验包通过 & CLI --verify 通过
  assert.equal(verifyHotfixRound(result.stagePath, { expectedVersion: result.version }).ok, true);
  const cliOk = JSON.parse(execFileSync(process.execPath, [hotfixCli, '--verify', result.stagePath, '--expected-version', result.version], { encoding: 'utf8' }));
  assert.equal(cliOk.ok, true);

  // 全方位防篡改验证：productDir、build/、scoped-check.json、check/、hotfix-summary.json、目录改名
  const mobileFile = join(result.productDir, 'css/mobile.css');
  const origMobile = readFileSync(mobileFile);
  writeFileSync(mobileFile, Buffer.concat([origMobile, Buffer.from(' ')]));
  assert.match(verifyHotfixRound(result.stagePath, { expectedVersion: result.version }).reason, /SHA-256.*必须重新验收/);
  writeFileSync(mobileFile, origMobile);

  writeFileSync(join(result.productDir, 'sneak.js'), 'console.log(1);');
  assert.match(verifyHotfixRound(result.stagePath, { expectedVersion: result.version }).reason, /新增未登记.*必须重新验收/);
  rmSync(join(result.productDir, 'sneak.js'));

  // build/ 夹带未登记文件
  writeFileSync(join(result.pack, 'build', 'rogue.js'), 'x');
  assert.match(verifyHotfixRound(result.stagePath, { expectedVersion: result.version }).reason, /build\/ 包校验失败.*必须重新验收/);
  rmSync(join(result.pack, 'build', 'rogue.js'));

  // scoped-check.json 篡改与删除
  const scopedPath = join(result.pack, 'scoped-check.json');
  const origScoped = readFileSync(scopedPath);
  writeFileSync(scopedPath, Buffer.concat([origScoped, Buffer.from(' ')]));
  assert.match(verifyHotfixRound(result.stagePath, { expectedVersion: result.version }).reason, /scoped-check\.json.*必须重新验收/);
  rmSync(scopedPath);
  assert.equal(verifyHotfixRound(result.stagePath, { expectedVersion: result.version }).ok, false);
  writeFileSync(scopedPath, origScoped);

  // check/ 证据篡改
  const checkRepPath = join(result.pack, 'check', REPORT);
  const origCheckRep = readFileSync(checkRepPath);
  writeFileSync(checkRepPath, Buffer.concat([origCheckRep, Buffer.from(' ')]));
  assert.match(verifyHotfixRound(result.stagePath, { expectedVersion: result.version }).reason, /c:check 证据目录.*必须重新验收/);
  writeFileSync(checkRepPath, origCheckRep);

  // hotfix-summary.json 篡改 changedFiles
  const origSummary = readFileSync(result.summaryPath);
  writeFileSync(result.summaryPath, JSON.stringify({ ...summary, changedFiles: ['cn.html'] }));
  assert.match(verifyHotfixRound(result.stagePath, { expectedVersion: result.version }).reason, /验收摘要与记录不一致/);
  writeFileSync(result.summaryPath, origSummary);

  // 轮次目录重命名为 hotfix.r99 立即被轮次号校验拦下
  const renamed = join(runDir, 'hotfix.r99');
  renameSync(result.pack, renamed);
  try {
    assert.match(verifyHotfixRound(join(renamed, HOTFIX_STAGE), { expectedVersion: result.version }).reason, /轮次|漂移/);
  } finally {
    renameSync(renamed, result.pack);
  }

  // 第二轮热修自动递增到 hotfix.r2，不覆盖 hotfix.r1
  const second = await runHotfixGate({
    baselinePack: base.pack,
    baselineVersion: base.pageVersion,
    scopeVersion: base.scopeVersion,
    candidateDir: candidate,
    declaration: decl.path,
    declarationSha256: decl.sha256,
    runDir,
    runCCheckImpl: runCCheckStub,
  });
  assert.equal(second.ok, true);
  assert.equal(second.round, 2);
  assert.deepEqual(readdirSync(runDir).sort(), ['hotfix.r1', 'hotfix.r2']);
});

test('SC1 原地模式：必须提供经密码学验签的 --baseline-check 与 --baseline-check-version，伪造凭证拒绝', async (context) => {
  const root = fixtureRoot(context, 'hotfix-inplace-');
  const base = buildCStageFixture(root);
  const c3 = createSignedC3Stub(root, base);

  // 原地修改 base.pack/page/css/mobile.css
  writeFileSync(join(base.pack, 'page/css/mobile.css'), '@media (max-width: 1024px) { #btn-reserve { padding: 16px; } }\n');
  const decl = writeJson(join(root, 'decl.json'), {
    schema: HOTFIX_DECLARATION_SCHEMA,
    reason: '原地热修 C 产物',
    actor: 'shaoshenze',
    stage: 'C',
    changedFiles: ['css/mobile.css'],
    affectedScope: { stage: 'C', languages: ['cn'], ends: ['mobile'], widths: [390], modals: ['modal-reserve'], domIds: ['btn-reserve'] },
  });
  const runDir = join(root, 'runs');
  mkdirSync(runDir);

  // 缺 --baseline-check-version -> 拒绝
  const noVer = await runHotfixGate({
    baselinePack: base.pack,
    baselineCheck: c3.stagePath,
    declaration: decl.path,
    declarationSha256: decl.sha256,
    runDir,
    runCCheckImpl: makePassingCCheckStub(),
  });
  assert.equal(noVer.ok, false);
  assert.match(noVer.reason, /--baseline-check-version/);

  // 伪造 C3 报告（签名不对）-> 拒绝
  const forgedDir = join(root, 'forged-c3');
  mkdirSync(forgedDir);
  writeFileSync(join(forgedDir, REPORT), JSON.stringify({ status: 'pass', pageVersion: base.pageVersion, scopeVersion: base.scopeVersion, files: base.manifest.files }));
  writeFileSync(join(forgedDir, PAGE_STAGE), JSON.stringify({ stage: 'C', result: 'pass', version: '0'.repeat(64) }));
  const forged = await runHotfixGate({
    baselinePack: base.pack,
    baselineCheck: join(forgedDir, PAGE_STAGE),
    baselineCheckVersion: '0'.repeat(64),
    declaration: decl.path,
    declarationSha256: decl.sha256,
    runDir,
    runCCheckImpl: makePassingCCheckStub(),
  });
  assert.equal(forged.ok, false);
  assert.match(forged.reason, /签名|摘要/);

  // 合法签名 --baseline-check + --baseline-check-version -> 通过
  const ok = await runHotfixGate({
    baselinePack: base.pack,
    baselineCheck: c3.stagePath,
    baselineCheckVersion: c3.checkVersion,
    declaration: decl.path,
    declarationSha256: decl.sha256,
    runDir,
    runCCheckImpl: makePassingCCheckStub(),
  });
  assert.equal(ok.ok, true, JSON.stringify(ok));
  assert.equal(verifyHotfixRound(ok.stagePath, { expectedVersion: ok.version }).ok, true);
});

test('SC1 反例 1：缺变更声明、偷改、虚报、跨阶段绕过 c:check、低报范围、C/D 换图与跳过 c:check 全硬失败', async (context) => {
  const root = fixtureRoot(context, 'hotfix-decl-fail-');
  const base = buildCStageFixture(root);
  const candidate = join(root, 'candidate');
  cpSync(join(base.pack, 'page'), candidate, { recursive: true });
  writeFileSync(join(candidate, 'css/mobile.css'), '@media (max-width: 1024px) { #btn-reserve { padding: 14px; } }\n');

  const runDir = join(root, 'runs');
  mkdirSync(runDir);
  const noopCheck = makePassingCCheckStub();

  // 1a. 完全缺少变更声明
  const missingDecl = await runHotfixGate({ baselinePack: base.pack, candidateDir: candidate, runDir, runCCheckImpl: noopCheck });
  assert.equal(missingDecl.ok, false);
  assert.match(missingDecl.reason, /缺少变更声明/);
  assert.deepEqual(readdirSync(runDir), []);

  // 1b. 对 C2 基线谎报 stage='E' 试图绕过 c:check -> 硬阻断
  const spoofStageDecl = writeJson(join(root, 'decl-spoof-e.json'), {
    schema: HOTFIX_DECLARATION_SCHEMA,
    reason: '谎报 E 阶段绕过 c:check',
    actor: 'attacker',
    stage: 'E',
    changedFiles: ['css/mobile.css'],
    affectedScope: { stage: 'E', languages: ['cn'], ends: ['mobile'], widths: [390], modals: [] },
  });
  const spoofRes = await runHotfixGate({
    baselinePack: base.pack,
    candidateDir: candidate,
    declaration: spoofStageDecl.path,
    declarationSha256: spoofStageDecl.sha256,
    runDir,
    scopeVerifier: async () => ({ ok: true, checks: [{ id: 'fake', status: 'pass' }] }),
  });
  assert.equal(spoofRes.ok, false);
  assert.match(spoofRes.reason, /与基线类型 c-page-pack 不匹配.*禁止跨阶段绕过门禁/);
  assert.deepEqual(readdirSync(runDir), []);

  // 1c. 偷改额外文件未声明
  const stealth = join(root, 'candidate-stealth');
  cpSync(candidate, stealth, { recursive: true });
  writeFileSync(join(stealth, 'js/main.js'), 'document.documentElement.dataset.dataState = "ready";\n');
  const partialDecl = writeJson(join(root, 'decl-partial.json'), {
    schema: HOTFIX_DECLARATION_SCHEMA,
    reason: '只声明 mobile.css 但偷改 main.js',
    actor: 'tester',
    stage: 'C',
    changedFiles: ['page/css/mobile.css'],
    affectedScope: { stage: 'C', languages: ['cn'], ends: ['mobile'], widths: [390], modals: [] },
  });
  const stealthRes = await runHotfixGate({
    baselinePack: base.pack, candidateDir: stealth, declaration: partialDecl.path, declarationSha256: partialDecl.sha256, runDir, runCCheckImpl: noopCheck,
  });
  assert.equal(stealthRes.ok, false);
  assert.match(stealthRes.reason, /未声明.*js\/main\.js/);
  assert.deepEqual(readdirSync(runDir), []);

  // 1d. 候选目录实际未改动却声明改动
  const unchanged = join(root, 'candidate-unchanged');
  cpSync(join(base.pack, 'page'), unchanged, { recursive: true });
  const emptyRes = await runHotfixGate({
    baselinePack: base.pack, candidateDir: unchanged, declaration: partialDecl.path, declarationSha256: partialDecl.sha256, runDir, runCCheckImpl: noopCheck,
  });
  assert.equal(emptyRes.ok, false);
  assert.match(emptyRes.reason, /无任何字节变更/);
  assert.deepEqual(readdirSync(runDir), []);

  // 1e. 改动共用 css/styles.css 但漏报 pc 端
  const sharedCandidate = join(root, 'candidate-shared');
  cpSync(join(base.pack, 'page'), sharedCandidate, { recursive: true });
  writeFileSync(join(sharedCandidate, 'css/styles.css'), 'body { margin: 2px; } #sec-pc-1 { display: block; }\n');
  const underScopeDecl = writeJson(join(root, 'decl-under-scope.json'), {
    schema: HOTFIX_DECLARATION_SCHEMA,
    reason: '改共用样式但只报 mobile',
    actor: 'tester',
    stage: 'C',
    changedFiles: ['css/styles.css'],
    affectedScope: { stage: 'C', languages: ['cn'], ends: ['mobile'], widths: [390], modals: [] },
  });
  const underScopeRes = await runHotfixGate({
    baselinePack: base.pack, candidateDir: sharedCandidate, declaration: underScopeDecl.path, declarationSha256: underScopeDecl.sha256, runDir, runCCheckImpl: noopCheck,
  });
  assert.equal(underScopeRes.ok, false);
  assert.match(underScopeRes.reason, /漏报：pc/);
  assert.deepEqual(readdirSync(runDir), []);

  // 1f. C/D 阶段禁止点对点替换素材文件（须走 b:delta -> c:patch）
  const assetCandidate = join(root, 'candidate-asset');
  cpSync(join(base.pack, 'page'), assetCandidate, { recursive: true });
  writeFileSync(join(assetCandidate, 'assets/hero.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><rect width="2" height="2"/></svg>\n');
  const assetDecl = writeJson(join(root, 'decl-asset.json'), {
    schema: HOTFIX_DECLARATION_SCHEMA,
    reason: '尝试在 C 阶段点对点换图',
    actor: 'tester',
    stage: 'C',
    changedFiles: ['assets/hero.svg'],
    affectedScope: { stage: 'C', languages: ['cn'], ends: ['pc'], widths: [1920], modals: [] },
  });
  const assetRes = await runHotfixGate({
    baselinePack: base.pack, candidateDir: assetCandidate, declaration: assetDecl.path, declarationSha256: assetDecl.sha256, runDir, runCCheckImpl: noopCheck,
  });
  assert.equal(assetRes.ok, false);
  assert.match(assetRes.reason, /b:delta → c:patch/);

  // 1g. C 阶段缺 references / handoffPack 试图跳过 c:check 硬阻断
  const skipCheckRes = await runHotfixGate({
    baselinePack: base.pack, candidateDir: candidate, declaration: partialDecl.path, declarationSha256: partialDecl.sha256, runDir,
  });
  assert.equal(skipCheckRes.ok, false);
  assert.match(skipCheckRes.reason, /必须执行 c:check.*禁止跳过/);
  assert.deepEqual(readdirSync(runDir), []);

  // 1h. CLI 缺声明时返回非 0 退出码
  assert.throws(
    () => execFileSync(process.execPath, [hotfixCli, '--baseline-pack', base.pack, '--candidate-dir', candidate, '--run-dir', runDir], { stdio: 'pipe' }),
    (error) => error.status === 1 && /缺少变更声明/.test(String(error.stdout) + String(error.stderr)),
  );
  assert.deepEqual(readdirSync(runDir), []);
});

test('SC1 反例 2：受影响范围检查失败（c:check 失败、not_run、缺共用扩验 pixels、断链、多语言漏报/漏节点、E 范围失败）全拒绝写 pass', async (context) => {
  const root = fixtureRoot(context, 'hotfix-check-fail-');
  const base = buildCStageFixture(root);
  const candidate = join(root, 'candidate');
  cpSync(join(base.pack, 'page'), candidate, { recursive: true });
  writeFileSync(join(candidate, 'css/mobile.css'), '@media (max-width: 1024px) { #btn-reserve { padding: 18px; } }\n');

  const decl = writeJson(join(root, 'decl.json'), {
    schema: HOTFIX_DECLARATION_SCHEMA,
    reason: '测试 c:check 失败拦截',
    actor: 'tester',
    stage: 'C',
    changedFiles: ['page/css/mobile.css'],
    affectedScope: { stage: 'C', languages: ['cn'], ends: ['mobile'], widths: [390], modals: ['modal-reserve'], domIds: ['btn-reserve'] },
  });
  const runDir = join(root, 'runs');
  mkdirSync(runDir);

  // 2a. c:check 返回 fail
  const failedAudit = await runHotfixGate({
    baselinePack: base.pack, candidateDir: candidate, declaration: decl.path, declarationSha256: decl.sha256, runDir,
    runCCheckImpl: async () => ({
      status: 'fail',
      rounds: [{ status: 'fail', notRun: [], findings: [{ check: 'D04', id: 'D04:sec-mobile-1:default:btn-reserve', status: 'fail' }], problems: [{ id: 'D04:sec-mobile-1:default:btn-reserve', status: 'fail' }] }],
    }),
  });
  assert.equal(failedAudit.ok, false);
  assert.match(failedAudit.reason, /未通过.*拒绝写入 pass 凭证/);
  assert.deepEqual(readdirSync(runDir), []);

  // 2b. c:check 返回 pass 但 pixels: [] 缺共用依赖扩验证据 -> verifySharedExpansion 硬拦截
  const emptyPixelsAudit = await runHotfixGate({
    baselinePack: base.pack, candidateDir: candidate, declaration: decl.path, declarationSha256: decl.sha256, runDir,
    runCCheckImpl: async (opts) => {
      const checkRoot = join(opts.out, 'c3-empty-pixels');
      mkdirSync(checkRoot, { recursive: true });
      writeFileSync(join(checkRoot, REPORT), JSON.stringify({ status: 'pass', pixels: [] }));
      return { status: 'pass', rounds: [{ root: checkRoot, status: 'pass', notRun: [], findings: [], problems: [] }] };
    },
  });
  assert.equal(emptyPixelsAudit.ok, false);
  assert.ok(emptyPixelsAudit.problems.some((p) => /共用依赖扩验/.test(p.reason ?? '')));
  assert.deepEqual(readdirSync(runDir), []);

  // 2c. c:check 返回 not_run
  const notRunAudit = await runHotfixGate({
    baselinePack: base.pack, candidateDir: candidate, declaration: decl.path, declarationSha256: decl.sha256, runDir,
    runCCheckImpl: async () => ({
      status: 'pass',
      rounds: [{ status: 'pass', notRun: [{ check: 'D04', targets: ['sec-mobile-1:default'] }], findings: [], problems: [] }],
    }),
  });
  assert.equal(notRunAudit.ok, false);
  assert.deepEqual(readdirSync(runDir), []);

  // 2d. 候选页引入断链（cleanliness 硬拦截）
  const brokenCandidate = join(root, 'candidate-broken-link');
  cpSync(join(base.pack, 'page'), brokenCandidate, { recursive: true });
  writeFileSync(join(brokenCandidate, 'cn.html'), readFileSync(join(brokenCandidate, 'cn.html'), 'utf8').replace('assets/hero.svg', 'assets/missing.svg'));
  const brokenDecl = writeJson(join(root, 'decl-broken.json'), {
    schema: HOTFIX_DECLARATION_SCHEMA,
    reason: '测试断链阻断',
    actor: 'tester',
    stage: 'C',
    changedFiles: ['cn.html'],
    affectedScope: { stage: 'C', languages: ['cn'], ends: ['pc', 'mobile'], widths: [390, 1920], modals: ['modal-reserve'] },
  });
  const brokenRes = await runHotfixGate({
    baselinePack: base.pack, candidateDir: brokenCandidate, declaration: brokenDecl.path, declarationSha256: brokenDecl.sha256, runDir,
    runCCheckImpl: async () => { throw new Error('不应该走到 runCCheck'); },
  });
  assert.equal(brokenRes.ok, false);
  assert.match(brokenRes.reason, /干净度\/本地引用审计未通过/);
  assert.deepEqual(readdirSync(runDir), []);

  // 2e. E 阶段多语言热修：locales.css 漏报语言、单语言页删掉受影响 DOM 节点、受影响范围核验失败与正常通过
  const multi = buildMultiLangFixture(root);
  const multiRunDir = join(root, 'multi-runs');
  mkdirSync(multiRunDir);

  // locales.css 改动但只报 cn（漏报 en）-> 拒绝
  const localesCandidate = join(root, 'locales-candidate');
  cpSync(multi.baseline, localesCandidate, { recursive: true });
  writeFileSync(join(localesCandidate, 'css/locales.css'), 'html:lang(en) #btn-reserve { letter-spacing: 0.04em; }\n');
  const localesUnderDecl = writeJson(join(root, 'decl-locales-under.json'), {
    schema: HOTFIX_DECLARATION_SCHEMA,
    reason: '改 locales.css 漏报 en',
    actor: 'tester',
    stage: 'E',
    changedFiles: ['css/locales.css'],
    affectedScope: { stage: 'E', languages: ['cn'], ends: ['pc', 'mobile'], widths: [390, 1920], modals: [] },
  });
  const localesUnderRes = await runHotfixGate({
    baselinePack: multi.baseline, baselineManifest: multi.manifest.path, baselineManifestSha256: multi.manifest.sha256,
    candidateDir: localesCandidate, declaration: localesUnderDecl.path, declarationSha256: localesUnderDecl.sha256, runDir: multiRunDir,
    scopeVerifier: async () => ({ ok: true, checks: [{ id: 'ok', status: 'pass' }] }),
  });
  assert.equal(localesUnderRes.ok, false);
  assert.match(localesUnderRes.reason, /漏报：en/);

  // 声明 languages: ['cn', 'en'] + domIds: ['btn-reserve']，但 en.html 误删 #btn-reserve -> 硬失败
  const missingDomCandidate = join(root, 'en-missing-dom');
  cpSync(multi.baseline, missingDomCandidate, { recursive: true });
  writeFileSync(join(missingDomCandidate, 'en.html'), readFileSync(join(missingDomCandidate, 'en.html'), 'utf8').replace('id="btn-reserve"', 'id="btn-other"'));
  const missingDomDecl = writeJson(join(root, 'decl-missing-dom.json'), {
    schema: HOTFIX_DECLARATION_SCHEMA,
    reason: '误删 en.html 按钮 ID',
    actor: 'tester',
    stage: 'E',
    changedFiles: ['en.html'],
    affectedScope: { stage: 'E', languages: ['cn', 'en'], ends: ['mobile'], widths: [390], modals: ['modal-reserve'], domIds: ['btn-reserve'] },
  });
  const missingDomRes = await runHotfixGate({
    baselinePack: multi.baseline, baselineManifest: multi.manifest.path, baselineManifestSha256: multi.manifest.sha256,
    candidateDir: missingDomCandidate, declaration: missingDomDecl.path, declarationSha256: missingDomDecl.sha256, runDir: multiRunDir,
    scopeVerifier: async () => ({ ok: true, checks: [{ id: 'ok', status: 'pass' }] }),
  });
  assert.equal(missingDomRes.ok, false);
  assert.ok(missingDomRes.problems.some((p) => /en\.html/.test(p.reason ?? '')));

  // 正常 E 阶段热修：失败阻断 -> 通过落盘且 stage-record.json 精确记录 stage='E'
  const enCandidate = join(root, 'en-candidate');
  cpSync(multi.baseline, enCandidate, { recursive: true });
  writeFileSync(join(enCandidate, 'en.html'), readFileSync(join(enCandidate, 'en.html'), 'utf8').replace('Pre-register', 'Join Now'));
  const enDecl = writeJson(join(root, 'decl-en.json'), {
    schema: HOTFIX_DECLARATION_SCHEMA,
    reason: '英文按钮文案点对点热修',
    actor: 'tester',
    stage: 'E',
    changedFiles: ['en.html'],
    affectedScope: { stage: 'E', languages: ['en'], ends: ['mobile'], widths: [390], modals: ['modal-reserve'], domIds: ['btn-reserve'] },
  });

  const eFail = await runHotfixGate({
    baselinePack: multi.baseline, baselineManifest: multi.manifest.path, baselineManifestSha256: multi.manifest.sha256,
    candidateDir: enCandidate, declaration: enDecl.path, declarationSha256: enDecl.sha256, runDir: multiRunDir,
    scopeVerifier: async () => ({ ok: false, reason: 'en 390px 按钮横向溢出', checks: [{ id: 'en:mobile:390', status: 'fail' }] }),
  });
  assert.equal(eFail.ok, false);
  assert.deepEqual(readdirSync(multiRunDir), []);

  const ePass = await runHotfixGate({
    baselinePack: multi.baseline, baselineManifest: multi.manifest.path, baselineManifestSha256: multi.manifest.sha256,
    candidateDir: enCandidate, declaration: enDecl.path, declarationSha256: enDecl.sha256, runDir: multiRunDir,
    scopeVerifier: async ({ scopedTargets }) => {
      assert.deepEqual(scopedTargets.languages, ['en']);
      assert.deepEqual(scopedTargets.widths, [{ end: 'mobile', width: 390 }]);
      return { ok: true, checks: [{ id: 'en:mobile:390', status: 'pass' }] };
    },
  });
  assert.equal(ePass.ok, true, JSON.stringify(ePass));
  const eStageRecord = JSON.parse(readFileSync(ePass.stagePath, 'utf8'));
  assert.equal(eStageRecord.stage, 'E', 'stage-record.json 必须记录真实热修阶段 E');
  assert.equal(verifyHotfixRound(ePass.stagePath, { expectedVersion: ePass.version }).ok, true);
});

test('SC1 依赖图共享性与输入隔离：非白名单共用 CSS/JS/传递 @import 拦截低报范围，且拒绝 runDir 嵌入输入目录', async (context) => {
  const root = fixtureRoot(context, 'hotfix-dep-graph-');
  const baselineDir = join(root, 'e-baseline');
  mkdirSync(join(baselineDir, 'css'), { recursive: true });
  mkdirSync(join(baselineDir, 'js'), { recursive: true });

  // 无 pageMeta、无 manifest.ends 的多语言产物，引入非白名单 css/theme.css、@import css/tokens.css 与未静态链接的 js/widget.js
  writeFileSync(
    join(baselineDir, 'cn.html'),
    '<!doctype html><html lang="zh-CN"><head><link rel="stylesheet" href="css/theme.css"></head><body><div data-device="pc"><section id="sec-pc">PC</section></div><div data-device="mobile"><section id="sec-m">M</section></div></body></html>\n',
  );
  writeFileSync(
    join(baselineDir, 'en.html'),
    '<!doctype html><html lang="en"><head><link rel="stylesheet" href="css/theme.css"></head><body><div data-device="pc"><section id="sec-pc">PC</section></div><div data-device="mobile"><section id="sec-m">M</section></div></body></html>\n',
  );
  writeFileSync(join(baselineDir, 'css/theme.css'), '@import "./tokens.css";\nbody { color: #111; }\n');
  writeFileSync(join(baselineDir, 'css/tokens.css'), ':root { --brand: #f00; }\n');
  writeFileSync(join(baselineDir, 'js/widget.js'), 'window.__widget = 1;\n');
  const baseFiles = snapshotDeliveryFiles(baselineDir).files;
  const baseManifest = writeJson(join(root, 'e-manifest.json'), { files: baseFiles });
  const runDir = join(root, 'runs');
  mkdirSync(runDir);

  // 1) 修改非白名单 css/theme.css 但只报 cn/mobile -> 依赖图检出 en 与 pc 漏报，硬失败
  const themeCand = join(root, 'cand-theme');
  cpSync(baselineDir, themeCand, { recursive: true });
  writeFileSync(join(themeCand, 'css/theme.css'), '@import "./tokens.css";\nbody { color: #222; }\n');
  const declUnderLang = writeJson(join(root, 'decl-theme-under-lang.json'), {
    schema: HOTFIX_DECLARATION_SCHEMA,
    reason: '修改非白名单主题样式漏报英文',
    actor: 'tester',
    stage: 'E',
    changedFiles: ['css/theme.css'],
    affectedScope: { stage: 'E', languages: ['cn'], ends: ['mobile'], widths: [390], modals: [] },
  });
  const resUnderLang = await runHotfixGate({
    baselinePack: baselineDir,
    baselineManifest: baseManifest.path,
    baselineManifestSha256: baseManifest.sha256,
    candidateDir: themeCand,
    declaration: declUnderLang.path,
    declarationSha256: declUnderLang.sha256,
    runDir,
    scopeVerifier: async () => ({ ok: true, checks: [{ id: 'ok', status: 'pass' }] }),
  });
  assert.equal(resUnderLang.ok, false);
  assert.match(resUnderLang.reason, /漏报：en/);

  const declUnderEnd = writeJson(join(root, 'decl-theme-under-end.json'), {
    schema: HOTFIX_DECLARATION_SCHEMA,
    reason: '修改非白名单主题样式漏报 pc 端',
    actor: 'tester',
    stage: 'E',
    changedFiles: ['css/theme.css'],
    affectedScope: { stage: 'E', languages: ['cn', 'en'], ends: ['mobile'], widths: [390], modals: [] },
  });
  const resUnderEnd = await runHotfixGate({
    baselinePack: baselineDir,
    baselineManifest: baseManifest.path,
    baselineManifestSha256: baseManifest.sha256,
    candidateDir: themeCand,
    declaration: declUnderEnd.path,
    declarationSha256: declUnderEnd.sha256,
    runDir,
    scopeVerifier: async () => ({ ok: true, checks: [{ id: 'ok', status: 'pass' }] }),
  });
  assert.equal(resUnderEnd.ok, false);
  assert.match(resUnderEnd.reason, /漏报：pc/);

  // 2) 修改被 css/theme.css 传递 @import 的 css/tokens.css 且低报 -> 传递依赖照样拦截
  const tokenCand = join(root, 'cand-tokens');
  cpSync(baselineDir, tokenCand, { recursive: true });
  writeFileSync(join(tokenCand, 'css/tokens.css'), ':root { --brand: #00f; }\n');
  const declTokenUnder = writeJson(join(root, 'decl-token-under.json'), {
    schema: HOTFIX_DECLARATION_SCHEMA,
    reason: '修改传递依赖 tokens.css 漏报范围',
    actor: 'tester',
    stage: 'E',
    changedFiles: ['css/tokens.css'],
    affectedScope: { stage: 'E', languages: ['cn'], ends: ['pc'], widths: [1920], modals: [] },
  });
  const resTokenUnder = await runHotfixGate({
    baselinePack: baselineDir,
    baselineManifest: baseManifest.path,
    baselineManifestSha256: baseManifest.sha256,
    candidateDir: tokenCand,
    declaration: declTokenUnder.path,
    declarationSha256: declTokenUnder.sha256,
    runDir,
    scopeVerifier: async () => ({ ok: true, checks: [{ id: 'ok', status: 'pass' }] }),
  });
  assert.equal(resTokenUnder.ok, false);
  assert.match(resTokenUnder.reason, /漏报：en/);

  // 3) 修改未被 HTML 静态链接的 js/widget.js（动态加载脚本）-> fail-closed 覆盖全语言与全端别
  const widgetCand = join(root, 'cand-widget');
  cpSync(baselineDir, widgetCand, { recursive: true });
  writeFileSync(join(widgetCand, 'js/widget.js'), 'window.__widget = 2;\n');
  const declWidgetUnder = writeJson(join(root, 'decl-widget-under.json'), {
    schema: HOTFIX_DECLARATION_SCHEMA,
    reason: '修改动态脚本漏报语言',
    actor: 'tester',
    stage: 'E',
    changedFiles: ['js/widget.js'],
    affectedScope: { stage: 'E', languages: ['cn'], ends: ['pc', 'mobile'], widths: [390, 1920], modals: [] },
  });
  const resWidgetUnder = await runHotfixGate({
    baselinePack: baselineDir,
    baselineManifest: baseManifest.path,
    baselineManifestSha256: baseManifest.sha256,
    candidateDir: widgetCand,
    declaration: declWidgetUnder.path,
    declarationSha256: declWidgetUnder.sha256,
    runDir,
    scopeVerifier: async () => ({ ok: true, checks: [{ id: 'ok', status: 'pass' }] }),
  });
  assert.equal(resWidgetUnder.ok, false);
  assert.match(resWidgetUnder.reason, /漏报：en/);

  // 4) 补齐受影响语言与双端后通过，且 summary.expanded === true
  const declThemeFull = writeJson(join(root, 'decl-theme-full.json'), {
    schema: HOTFIX_DECLARATION_SCHEMA,
    reason: '修改主题样式并覆盖全语言与双端',
    actor: 'tester',
    stage: 'E',
    changedFiles: ['css/theme.css'],
    affectedScope: { stage: 'E', languages: ['cn', 'en'], ends: ['pc', 'mobile'], widths: [390, 1920], modals: [] },
  });
  const resThemeOk = await runHotfixGate({
    baselinePack: baselineDir,
    baselineManifest: baseManifest.path,
    baselineManifestSha256: baseManifest.sha256,
    candidateDir: themeCand,
    declaration: declThemeFull.path,
    declarationSha256: declThemeFull.sha256,
    runDir,
    scopeVerifier: async ({ scopedTargets }) => {
      assert.deepEqual(scopedTargets.languages, ['cn', 'en']);
      assert.deepEqual(scopedTargets.ends, ['mobile', 'pc']);
      return { ok: true, checks: [{ id: 'all', status: 'pass' }] };
    },
  });
  assert.equal(resThemeOk.ok, true, JSON.stringify(resThemeOk));
  assert.equal(JSON.parse(readFileSync(resThemeOk.summaryPath, 'utf8')).expanded, true);

  // 5) sharedExpansion 同样覆盖非白名单 CSS/JS（如 page/css/theme.css、page/js/widget.js）
  const dummyPage = {
    nodes: [{ domId: 'sec-pc', nodeId: 'pc', role: 'sec', end: 'pc' }],
    tabBindings: [],
    files: {
      'page/css/theme.css': { sha256: 'after' },
      'page/js/widget.js': { sha256: 'after' },
      'page/js/config-en.js': { sha256: 'after' },
    },
  };
  const exp = sharedExpansion(dummyPage, {
    'page/css/theme.css': { sha256: 'before' },
    'page/js/widget.js': { sha256: 'before' },
    'page/js/config-en.js': { sha256: 'before' },
  });
  assert.deepEqual(exp.changed, ['page/css/theme.css', 'page/js/widget.js']);
  assert.equal(exp.states.length, 1);

  // 6) 输入目录隔离：runDir 指向或嵌入 handoffPack / references 目录时硬拒绝，不向输入目录写 lock/scratch
  const handoffDir = join(root, 'b3-handoff');
  mkdirSync(handoffDir);
  const refsDir = join(root, 'refs-pack');
  mkdirSync(refsDir);
  const refsIndex = join(refsDir, 'index.json');
  writeFileSync(refsIndex, '{}');
  const resInHandoff = await runHotfixGate({
    baselinePack: baselineDir,
    baselineManifest: baseManifest.path,
    baselineManifestSha256: baseManifest.sha256,
    candidateDir: themeCand,
    declaration: declThemeFull.path,
    declarationSha256: declThemeFull.sha256,
    handoffPack: handoffDir,
    runDir: handoffDir,
    scopeVerifier: async () => ({ ok: true, checks: [{ id: 'ok', status: 'pass' }] }),
  });
  assert.equal(resInHandoff.ok, false);
  assert.match(resInHandoff.reason, /不得位于基线、候选或已验输入目录内/);
  assert.deepEqual(readdirSync(handoffDir), []);

  const resInRefs = await runHotfixGate({
    baselinePack: baselineDir,
    baselineManifest: baseManifest.path,
    baselineManifestSha256: baseManifest.sha256,
    candidateDir: themeCand,
    declaration: declThemeFull.path,
    declarationSha256: declThemeFull.sha256,
    references: refsIndex,
    runDir: refsDir,
    scopeVerifier: async () => ({ ok: true, checks: [{ id: 'ok', status: 'pass' }] }),
  });
  assert.equal(resInRefs.ok, false);
  assert.match(resInRefs.reason, /不得位于基线、候选或已验输入目录内/);
  assert.deepEqual(readdirSync(refsDir), ['index.json']);
});
