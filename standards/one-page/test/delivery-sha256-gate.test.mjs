import { reviewReply } from '../src/review-reply.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import zlib from 'node:zlib';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parameters } from '../../stop1-figma-pixel/tool/src/one-page-pixel.mjs';
import { runAScope } from '../src/a-scope.mjs';
import { runBAnswer } from '../src/b-answer.mjs';
import { runBExtract } from '../src/b-extract.mjs';
import { runBHandoff } from '../src/b-handoff.mjs';
import { runBSupplement } from '../src/b-supplement.mjs';
import { runCAssets } from '../src/c-assets.mjs';
import { CHECKS, inputBinding, REPORT, SINGLE_PAGE, summarizeChecks } from '../src/c-check/evidence.mjs';
import { targetRegion } from '../src/c-check/pixel-scope.mjs';
import { auditObligations } from '../src/c-check/source-audit.mjs';
import { auditStatic } from '../src/c-check/static-audit.mjs';
import { runCGenerate } from '../src/c-page-generate.mjs';
import { sha256Hex } from '../src/canonical.mjs';
import {
  formatChecksumsSha256,
  snapshotDeliveryFiles,
  verifyChecksumsSha256,
  verifyDeliveryFiles,
} from '../src/c-patch-fingerprint.mjs';
import { approve } from '../src/d-accept.mjs';
import { servePreview } from '../src/d-preview.mjs';
import { inspectAcceptance } from '../src/d-proof.mjs';
import { routeEdit, verifyFAcceptanceFiles } from '../src/f-accept.mjs';
import { assembleDist, deliveryReadme, originalFiles, put } from '../src/g-package/assemble-dist.mjs';
import { auditCleanliness, missingParts } from '../src/g-package/cleanliness-audit.mjs';
import { checkGPackage } from '../src/g-package/g-package.mjs';
import { G_BROWSER_RULE, postPackVerify } from '../src/g-package/post-pack-verify.mjs';
import { checkHFreeze, runHFreeze } from '../src/h-freeze/h-freeze.mjs';
import { packZip } from '../src/h-freeze/zip-pack.mjs';
import { verifyZip } from '../src/h-freeze/zip-verify.mjs';
import { byteDigest, HANDOFF_CONSUMER } from '../src/handoff-check.mjs';
import { runAutoOnePage } from '../src/orchestrator/auto-onepage.mjs';
import { P_REPORT, runPCompress } from '../src/p-compress/p-compress.mjs';
import { buildStageRecord } from '../src/stage-record.mjs';
import {
  buildPreviewSite,
  inspectRound,
  inspectSiteSource,
  previewShellFiles,
  pruneDeadAssets,
  renderWorkerTemplate,
  SITE_MANIFEST,
} from '../src/xdsite/build-preview-site.mjs';
import { buildPlan, checkDeployment, deploymentPlan, verifyDeployRound } from '../src/xdsite/deploy-xdsite.mjs';
import { approveXdsite, checkXdsiteApproved } from '../src/xdsite/xdsite-record.mjs';
import { pillowPython } from './helpers/python.mjs';
import { symlinkProbe } from './helpers/symlink.mjs';

const repoRoot = realpathSync.native(fileURLToPath(new URL('../../..', import.meta.url)));
const PNG_1X1 = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
);

function fixtureRoot(context, prefix = 'sha256-gate-') {
  const temp = join(repoRoot, '_tmp');
  mkdirSync(temp, { recursive: true });
  const dir = mkdtempSync(join(temp, prefix));
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  return realpathSync.native(dir);
}

function flipLastByte(filePath) {
  const original = readFileSync(filePath);
  const mutated = Buffer.from(original);
  mutated[mutated.length - 1] ^= 0x01;
  writeFileSync(filePath, mutated);
  return () => writeFileSync(filePath, original);
}

function createSampleProduct(productDir) {
  mkdirSync(join(productDir, 'css'), { recursive: true });
  mkdirSync(join(productDir, 'js'), { recursive: true });
  mkdirSync(join(productDir, 'assets'), { recursive: true });
  writeFileSync(
    join(productDir, 'cn.html'),
    '<!doctype html><html lang="zh-CN"><head><link rel="stylesheet" href="css/styles.css"></head><body><img src="assets/hero.png"><script src="js/main.js"></script></body></html>\n',
  );
  writeFileSync(join(productDir, 'css/styles.css'), 'body { margin: 0; color: #111; }\n');
  writeFileSync(join(productDir, 'js/main.js'), 'window.__ready = true;\n');
  writeFileSync(join(productDir, 'assets/hero.png'), PNG_1X1);
  return snapshotDeliveryFiles(productDir).files;
}

test('SC2 单元：逐文件 SHA-256 校验拦截 HTML/CSS/JS/资源 1 字节篡改、删文件、新增未登记文件（含隐藏文件）、空目录与符号链接', async (context) => {
  const root = fixtureRoot(context, 'fp-core-');
  const product = join(root, 'product');
  const expected = createSampleProduct(product);

  // 正例
  assert.equal(verifyDeliveryFiles(product, expected, { label: '测试交付目录' }).ok, true);

  // 逐类文件 1 字节同长度篡改（HTML / CSS / JS / 二进制资源）全部硬失败
  for (const rel of ['cn.html', 'css/styles.css', 'js/main.js', 'assets/hero.png']) {
    const restore = flipLastByte(join(product, rel));
    try {
      assert.throws(
        () => verifyDeliveryFiles(product, expected, { label: '测试交付目录' }),
        new RegExp(`SHA-256.*修改\\(1\\): ${rel.replace('/', '\\/')}.*必须重新验收`),
      );
    } finally {
      restore();
    }
  }

  // 新增未登记文件（含 0 字节文件、隐藏 .DS_Store、子目录文件）全部硬失败
  for (const extra of ['unregistered.js', '.DS_Store', 'assets/rogue.png', 'nested/sneak.css']) {
    const target = join(product, extra);
    mkdirSync(join(target, '..'), { recursive: true });
    writeFileSync(target, extra === 'unregistered.js' ? '' : 'rogue');
    try {
      assert.throws(
        () => verifyDeliveryFiles(product, expected, { label: '测试交付目录' }),
        /新增未登记.*必须重新验收/,
      );
    } finally {
      rmSync(extra.includes('/') ? join(product, extra.split('/')[0], extra.split('/')[1]) : target, { force: true });
      if (extra.startsWith('nested/')) rmSync(join(product, 'nested'), { recursive: true, force: true });
    }
  }

  // 删除任意已登记文件硬失败
  const heroBytes = readFileSync(join(product, 'assets/hero.png'));
  rmSync(join(product, 'assets/hero.png'));
  try {
    assert.throws(
      () => verifyDeliveryFiles(product, expected, { label: '测试交付目录' }),
      /缺失\(1\): assets\/hero\.png.*必须重新验收/,
    );
  } finally {
    writeFileSync(join(product, 'assets/hero.png'), heroBytes);
  }

  // 新增空目录硬失败
  mkdirSync(join(product, 'empty-dir'));
  try {
    assert.throws(() => verifyDeliveryFiles(product, expected), /空目录.*必须重新验收/);
  } finally {
    rmSync(join(product, 'empty-dir'), { recursive: true });
  }

  // 符号链接硬失败
  await symlinkProbe(context, '交付目录拒绝符号链接', join(product, 'assets/hero.png'), join(product, 'assets/alias.png'), () => {
    assert.throws(() => verifyDeliveryFiles(product, expected), /符号链接.*必须重新验收/);
  });

  // checksums.sha256 生成与交叉校验
  const checksums = formatChecksumsSha256(expected);
  assert.equal(verifyChecksumsSha256(checksums, expected).ok, true);
  const mutatedChecksum = checksums.toString('utf8').replace(/^([0-9a-f])/, (ch) => (ch === '0' ? '1' : '0'));
  assert.throws(() => verifyChecksumsSha256(mutatedChecksum, expected), /SHA-256.*必须重新验收/);
  assert.throws(() => verifyChecksumsSha256(checksums.toString('utf8') + 'a'.repeat(64) + '  extra.js\n', expected), /新增未登记.*必须重新验收/);
});

test('SC2 契约：d-preview 启动前与请求期均全目录复算 SHA-256，任意篡改/增删立即阻断（含 409）', async (context) => {
  const root = fixtureRoot(context, 'fp-preview-');
  const productRoot = join(root, 'page');
  const rawFiles = createSampleProduct(productRoot);
  const files = Object.fromEntries(Object.entries(rawFiles).map(([rel, hash]) => ['page/' + rel, hash]));
  const accepted = {
    binding: {
      language: 'cn',
      pageVersion: 'a'.repeat(64),
      checkVersion: 'b'.repeat(64),
      checkDigest: 'c'.repeat(64),
      scopeVersion: 'd'.repeat(64),
      files,
    },
    page: {
      nodes: [{ end: 'pc', role: 'sec', domId: 'sec-1', nodeId: '1:1', module: '1:1' }],
      tabBindings: [],
    },
    fingerprint: 'e'.repeat(64),
  };

  // 启动前负例：改 1 字节 CSS 或新增未登记文件，servePreview 直接拒起
  const restoreCssBeforeStart = flipLastByte(join(productRoot, 'css/styles.css'));
  try {
    await assert.rejects(() => servePreview({ pagePack: root }, accepted), /SHA-256.*必须重新验收/);
  } finally {
    restoreCssBeforeStart();
  }
  writeFileSync(join(productRoot, 'unregistered.html'), '<h1>sneak</h1>');
  try {
    await assert.rejects(() => servePreview({ pagePack: root }, accepted), /新增未登记.*必须重新验收/);
  } finally {
    rmSync(join(productRoot, 'unregistered.html'));
  }

  // 正常启动后：运行期对任意文件改 1 字节 / 删文件 / 增文件，即使请求另一个正常文件也立刻 409 阻断
  const preview = await servePreview({ pagePack: root }, accepted);
  const origin = new URL(preview.url).origin;
  try {
    assert.equal((await fetch(origin + '/product/real/cn.html')).status, 200);
    assert.equal((await fetch(origin + '/qa-preview/config.json')).status, 200);

    for (const rel of ['cn.html', 'css/styles.css', 'js/main.js', 'assets/hero.png']) {
      const restore = flipLastByte(join(productRoot, rel));
      try {
        const res = await fetch(origin + '/product/real/cn.html');
        assert.equal(res.status, 409, `篡改 ${rel} 后请求 cn.html 必须 409`);
        assert.match(await res.text(), /必须重新验收/);
        const cfgRes = await fetch(origin + '/qa-preview/config.json');
        assert.equal(cfgRes.status, 409, `篡改 ${rel} 后请求 config.json 必须 409`);
      } finally {
        restore();
      }
    }

    // 新增未登记文件 -> 409
    writeFileSync(join(productRoot, 'assets/injected.png'), PNG_1X1);
    try {
      const res = await fetch(origin + '/product/real/cn.html');
      assert.equal(res.status, 409);
      assert.match(await res.text(), /新增未登记.*必须重新验收/);
    } finally {
      rmSync(join(productRoot, 'assets/injected.png'));
    }

    // 删除已登记资源文件 -> 409
    const heroBackup = readFileSync(join(productRoot, 'assets/hero.png'));
    rmSync(join(productRoot, 'assets/hero.png'));
    try {
      const res = await fetch(origin + '/product/real/cn.html');
      assert.equal(res.status, 409);
      assert.match(await res.text(), /缺失.*必须重新验收/);
    } finally {
      writeFileSync(join(productRoot, 'assets/hero.png'), heroBackup);
    }

    // 恢复后重新正常服务
    assert.equal((await fetch(origin + '/product/real/cn.html')).status, 200);
  } finally {
    await preview.close();
  }
});

test('SC2 契约：f-accept、g-package、h-freeze 打包与复验入口拦截 1 字节篡改、删文件与新增未登记文件', async (context) => {
  const root = fixtureRoot(context, 'fp-fgh-');
  const fRoot = join(root, 'f-pack');
  const fPage = join(fRoot, 'page');
  const rawFiles = createSampleProduct(fPage);
  const prefixedFiles = Object.fromEntries(Object.entries(rawFiles).map(([rel, hash]) => ['page/' + rel, hash]));
  const fAccepted = {
    status: 'pass',
    root: fRoot,
    fingerprint: 'f'.repeat(64),
    binding: { languages: ['cn', 'en'], files: prefixedFiles },
  };

  // F 正例 + 反例（1 字节篡改、新增未登记文件、删文件）
  assert.equal(verifyFAcceptanceFiles(fAccepted).ok, true);
  assert.equal(
    routeEdit(fAccepted, { fingerprint: fAccepted.fingerprint, scope: 'shared', file: 'styles.css', note: '调整边距' }).returnTo,
    'C4',
  );
  const restoreFJs = flipLastByte(join(fPage, 'js/main.js'));
  try {
    assert.throws(() => verifyFAcceptanceFiles(fAccepted), /SHA-256.*必须重新验收/);
    assert.throws(
      () => routeEdit(fAccepted, { fingerprint: fAccepted.fingerprint, scope: 'shared', file: 'styles.css', note: '调整边距' }),
      /SHA-256.*必须重新验收/,
    );
  } finally {
    restoreFJs();
  }
  writeFileSync(join(fPage, 'unregistered.txt'), 'extra');
  try {
    assert.throws(() => verifyFAcceptanceFiles(fAccepted), /新增未登记.*必须重新验收/);
  } finally {
    rmSync(join(fPage, 'unregistered.txt'));
  }

  // G assembleDist：源目录新增未登记文件 / 1 字节篡改 / 删文件均阻断
  const gSource = join(root, 'g-source');
  const gFiles = createSampleProduct(gSource);
  writeFileSync(join(gSource, 'stealth.js'), 'alert(1)');
  try {
    assert.throws(() => assembleDist(gSource, join(root, 'g-dist-fail-1'), gFiles), /新增未登记.*必须重新验收/);
  } finally {
    rmSync(join(gSource, 'stealth.js'));
  }
  const restoreGAsset = flipLastByte(join(gSource, 'assets/hero.png'));
  try {
    assert.throws(() => assembleDist(gSource, join(root, 'g-dist-fail-2'), gFiles), /SHA-256.*必须重新验收/);
  } finally {
    restoreGAsset();
  }

  const gDist = join(root, 'g-dist-ok');
  assembleDist(gSource, gDist, gFiles);
  assert.deepEqual(auditCleanliness(gDist, gFiles).problems, []);

  // G postPackVerify：打包后 dist 若被改 1 字节或加未登记文件，在起浏览器前立即硬失败
  const fakeGSource = { root: fRoot, binding: { files: prefixedFiles, languages: ['cn'] }, samples: [] };
  writeFileSync(join(gDist, 'extra.css'), 'body{}');
  try {
    await assert.rejects(() => postPackVerify(gDist, {}, fakeGSource), /新增未登记.*必须重新验收/);
    assert.throws(() => auditCleanliness(gDist, gFiles), /SHA-256.*必须重新验收/);
  } finally {
    rmSync(join(gDist, 'extra.css'));
  }

  // H packZip + verifyZip：新增未登记文件 / 删文件 / 1 字节篡改全部产出标准化 SHA-256 错误且不写 ZIP
  const rogueZip = join(root, 'rogue.zip');
  writeFileSync(join(gDist, 'unregistered.js'), 'x');
  try {
    assert.throws(() => packZip(gDist, gFiles, rogueZip), /新增未登记.*必须重新验收/);
    assert.equal(existsSync(rogueZip), false, '失败不得写出 ZIP 交付件');
  } finally {
    rmSync(join(gDist, 'unregistered.js'));
  }

  // 删除文件：packZip 必须报标准化「缺失 + 必须重新验收」，而非裸 ENOENT
  const deletedHero = readFileSync(join(gDist, 'assets/hero.png'));
  rmSync(join(gDist, 'assets/hero.png'));
  try {
    assert.throws(() => packZip(gDist, gFiles, rogueZip), /缺失\(1\): assets\/hero\.png.*必须重新验收/);
    assert.equal(existsSync(rogueZip), false);
  } finally {
    writeFileSync(join(gDist, 'assets/hero.png'), deletedHero);
  }

  // 1 字节篡改：packZip 立阻
  const restoreDistHtml = flipLastByte(join(gDist, 'cn.html'));
  try {
    assert.throws(() => packZip(gDist, gFiles, rogueZip), /SHA-256.*修改\(1\): cn\.html.*必须重新验收/);
    assert.equal(existsSync(rogueZip), false);
  } finally {
    restoreDistHtml();
  }

  const okZip = join(root, 'ok.zip');
  packZip(gDist, gFiles, okZip);
  const zipBytes = readFileSync(okZip);
  verifyZip(zipBytes, gFiles);
  const badZip = Buffer.from(zipBytes);
  const firstEntryOffset = 30 + Buffer.byteLength(Object.keys(gFiles).sort()[0]);
  badZip[firstEntryOffset] ^= 0x01;
  assert.throws(() => verifyZip(badZip, gFiles), /ZIP 回验失败.*必须重新验收/);
});

test('SC2 契约：xdsite 轮次清单、部署计划与回执核验拦截 HTML/CSS/JS/资源 1 字节篡改、畸形回执与增删文件', (context) => {
  const root = fixtureRoot(context, 'fp-xdsite-');
  const roundDir = join(root, 'xdsite-deploy.r1');
  const productDir = join(roundDir, 'assets', 'product');
  const qaDir = join(roundDir, 'assets', 'qa-preview');
  const rawFiles = createSampleProduct(productDir);
  const bindingFiles = Object.fromEntries(Object.entries(rawFiles).map(([rel, hash]) => ['page/' + rel, hash]));
  const binding = { project: 'fixture:1:2', languages: ['cn'], files: bindingFiles };
  const fingerprint = sha256Hex(binding);
  const shell = previewShellFiles({ entry: 'cn.html', fingerprint, siteRound: 1 }, []);
  mkdirSync(qaDir, { recursive: true });
  for (const [name, bytes] of shell) writeFileSync(join(qaDir, name), bytes);
  writeFileSync(join(roundDir, 'worker-template.js'), renderWorkerTemplate(shell.keys()));
  const roundFiles = snapshotDeliveryFiles(roundDir, { ignore: [SITE_MANIFEST] }).files;
  const manifest = {
    schema: 'onepage-xdsite-preview/v1',
    round: 1,
    binding,
    fingerprint,
    files: roundFiles,
  };
  const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  const manifestSha256 = byteDigest(manifestBytes);
  writeFileSync(join(roundDir, SITE_MANIFEST), manifestBytes);

  const writeBound = (name, value) => {
    const filePath = join(root, name + '.json');
    const bytes = Buffer.from(JSON.stringify(value), 'utf8');
    writeFileSync(filePath, bytes);
    return { [name]: filePath, [name + 'Sha256']: byteDigest(bytes) };
  };
  const target = {
    siteId: 'site-1',
    slug: 'internal-preview',
    url: 'https://internal-preview.workers.xd.team/',
    project: binding.project,
    exposure: 'internal',
    accessMode: 'org',
    acl: [],
  };
  const live = { schema: 'onepage-xdsite-plugin-readback/v1', ...target, deploymentId: 'dep-0' };
  const confirmation = {
    schema: 'onepage-xdsite-deploy-confirmation/v1',
    target,
    manifestSha256,
    previousDeploymentId: 'dep-0',
    basis: '仅用于 SHA-256 硬门测试',
  };
  const deployOptions = {
    roundDir,
    manifestSha256,
    ...writeBound('target', { schema: 'onepage-xdsite-project-target/v1', ...target }),
    ...writeBound('live', live),
    ...writeBound('confirmation', confirmation),
  };

  // 正例
  assert.equal(verifyDeployRound(roundDir, manifestSha256).manifestSha256, manifestSha256);
  const { plan } = deploymentPlan(deployOptions);
  const receipt = {
    schema: 'onepage-xdsite-plugin-receipt/v1',
    ok: true,
    target,
    previousDeploymentId: 'dep-0',
    manifestSha256,
    verifiedFiles: plan.files,
    previewUrl: plan.previewUrl,
    result: {
      status: 'succeeded',
      site: { slug: target.slug },
      target: { url: target.url },
      deployment: { status: 'succeeded', id: 'dep-1', siteId: target.siteId, buildRevision: plan.sourceRevision },
    },
  };
  assert.equal(checkDeployment(plan, receipt, { roundDir }).deploymentId, 'dep-1');

  // 反例 1：篡改 HTML / CSS / JS / 资源任一文件 1 字节，全部硬失败
  for (const rel of ['cn.html', 'css/styles.css', 'js/main.js', 'assets/hero.png']) {
    const restore = flipLastByte(join(productDir, rel));
    try {
      assert.throws(() => inspectRound(roundDir), /SHA.*必须重新验收/);
      assert.throws(() => verifyDeployRound(roundDir, manifestSha256), /SHA.*必须重新验收/);
      assert.throws(() => deploymentPlan(deployOptions), /SHA.*必须重新验收/);
      assert.throws(() => checkDeployment(plan, receipt, { roundDir }), /SHA.*必须重新验收/);
    } finally {
      restore();
    }
  }

  // 反例 2：新增未登记文件（部署副本内 & 根目录）全部硬失败
  for (const extra of [join(productDir, 'unregistered.js'), join(roundDir, 'rogue.txt')]) {
    writeFileSync(extra, 'sneak');
    try {
      assert.throws(() => deploymentPlan(deployOptions), /新增未登记.*必须重新验收/);
      assert.throws(() => checkDeployment(plan, receipt, { roundDir }), /新增未登记.*必须重新验收/);
    } finally {
      rmSync(extra);
    }
  }

  // 反例 3：删除已登记文件硬失败
  const heroBytes = readFileSync(join(productDir, 'assets/hero.png'));
  rmSync(join(productDir, 'assets/hero.png'));
  try {
    assert.throws(() => deploymentPlan(deployOptions), /缺失.*必须重新验收/);
  } finally {
    writeFileSync(join(productDir, 'assets/hero.png'), heroBytes);
  }

  // 反例 4：回执 verifiedFiles 改 SHA / null 条目 / 夹带未知字段 / 非对象，以及 buildPlan 空清单 -> 全部硬失败
  const badVerified = structuredClone(receipt.verifiedFiles);
  badVerified['assets/product/cn.html'].sha256 = '0'.repeat(64);
  assert.throws(() => checkDeployment(plan, { ...receipt, verifiedFiles: badVerified }), /SHA-256.*必须重新验收/);

  const nullEntryVerified = { ...receipt.verifiedFiles, 'assets/product/cn.html': null };
  assert.throws(() => checkDeployment(plan, { ...receipt, verifiedFiles: nullEntryVerified }), /SHA-256.*必须重新验收/);

  const extraFieldVerified = structuredClone(receipt.verifiedFiles);
  extraFieldVerified['assets/product/cn.html'].unexpected = true;
  assert.throws(() => checkDeployment(plan, { ...receipt, verifiedFiles: extraFieldVerified }), /未预期字段.*必须重新验收/);

  assert.throws(() => checkDeployment(plan, { ...receipt, verifiedFiles: null }), /SHA-256.*必须重新验收/);

  assert.throws(
    () => buildPlan({ manifestSha256, manifest: { ...manifest, files: {} } }, { schema: 'onepage-xdsite-project-target/v1', ...target }, live, confirmation),
    /不能为空.*必须重新验收/,
  );
});

function makeSolidPng(width, height) {
  const raw = Buffer.alloc(height * (width * 4 + 1));
  for (let y = 0; y < height; y++) {
    const row = y * (width * 4 + 1) + 1;
    for (let x = 0; x < width; x++) raw.set([200, 200, 200, 255], row + x * 4);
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

test('SC2 全链路契约：approveXdsite / checkXdsiteApproved / checkGPackage / runHFreeze / checkHFreeze 逐文件 SHA-256 与留档防篡改硬门', async (context) => {
  const root = fixtureRoot(context, 'sha256-e2e-');
  const node = (id, name, x, y, width, height, children = [], extra = {}) => ({
    id,
    name,
    type: 'FRAME',
    children,
    absoluteBoundingBox: { x, y, width, height },
    ...extra,
  });
  const art = node('10:3', 'img/方块', 100, 100, 800, 400, [], { type: 'VECTOR', fills: [{ type: 'SOLID', color: { r: 1, g: 0, b: 0 } }] });
  const first = node('10:2', 'sec/1-首页', 0, 0, 3840, 2160, [art]);
  const document = { id: '1:2', name: 'SHA256 E2E', type: 'CANVAS', children: [node('10:1', 'cn_pc', 0, 0, 3840, 2160, [first])] };
  const fetchImpl = async (address) => {
    const url = new URL(address);
    if (url.hostname === 'e2e.fixture') {
      return new Response('<svg xmlns="http://www.w3.org/2000/svg" width="800" height="400" viewBox="0 0 800 400"><path fill="red" d="M0 0H800V400H0Z"/></svg>');
    }
    if (url.pathname.endsWith('/nodes')) return Response.json({ version: '1', nodes: { '1:2': { document } } });
    return Response.json({ images: { [art.id]: 'https://e2e.fixture/art.svg' } });
  };

  // A -> B1 -> B2 -> B3 -> C1 -> C2（纯 Node，无 Playwright）
  const scope = {
    url: 'https://www.figma.com/design/S2TEST/fixture?node-id=1-2',
    languages: 'cn',
    baseLanguage: 'cn',
    platform: 'pc',
    runRoot: join(root, 'producer'),
    tokenValue: 's2-fixture-token',
    fetchImpl,
  };
  const draft = await runAScope(scope);
  assert.equal(draft.ok, true, JSON.stringify(draft));
  const bArgs = { ...scope, runDir: draft.runDir };
  assert.equal((await runAScope({ ...bArgs, shownFp: draft.fingerprintPrefix, confirmQuote: '合成确认', confirmSource: 'test' })).ok, true);
  assert.equal((await runBExtract(bArgs)).ok, true);
  const b2 = await runBSupplement({ ...bArgs, fontDiscovery: { directories: [] } });
  assert.equal(b2.result, 'pass', JSON.stringify(b2));
  const b3 = runBHandoff({ runDir: bArgs.runDir, b2Version: JSON.parse(readFileSync(b2.supplementPath, 'utf8')).version });
  assert.equal(b3.ok, true, JSON.stringify(b3));

  const upstream = { pack: b3.pack, expectVersion: b3.version, scopeVersion: b3.scopeVersion, consumerContract: HANDOFF_CONSUMER };
  const c1 = await runCAssets({ ...upstream, runDir: join(root, 'c1'), fetchImpl, tokenValue: scope.tokenValue, python: pillowPython() });
  assert.equal(c1.ok, true, JSON.stringify(c1));
  const c2 = runCGenerate({ ...upstream, runDir: join(root, 'c2'), assetsPack: c1.pack, assetsVersion: c1.version, assetsSha256: c1.manifestSha256 });
  assert.equal(c2.ok, true, JSON.stringify(c2));

  // 合成同构 C3 证据包（通过 checkSinglePageEntry & inspectAcceptance）
  const meta = JSON.parse(readFileSync(join(c2.pack, 'c2-build-meta.json'), 'utf8'));
  const screenNode = meta.nodes.find((row) => row.role === 'sec');
  const artNode = meta.nodes.find((row) => row.nodeId === art.id);
  const c3Dir = join(root, 'c3-evidence');
  mkdirSync(c3Dir, { recursive: true });
  const viewport = { width: 1200, height: 675 };
  const fullPng = makeSolidPng(viewport.width, viewport.height);
  const region = targetRegion(meta, screenNode, artNode, viewport).region;
  const localPng = makeSolidPng(region[2], region[3]);
  const pixelFiles = {
    'reference-full.png': fullPng,
    'actual-full.png': fullPng,
    'diff-full.png': fullPng,
    'reference-local.png': localPng,
    'actual-local.png': localPng,
    'diff-local.png': localPng,
  };
  for (const [name, bytes] of Object.entries(pixelFiles)) writeFileSync(join(c3Dir, name), bytes);
  const engine = { name: 'pixelmatch', version: '6.0.0' };
  const pxBinding = '7'.repeat(64);
  const mkPixel = (domId, reg, pngBytes, artifacts) => {
    const sha = byteDigest(pngBytes);
    const fingerprint = byteDigest(Buffer.from(JSON.stringify({
      engine,
      parameters,
      binding: pxBinding,
      viewport,
      region: reg,
      referenceSha256: sha,
      screenshotSha256: sha,
      textMasks: [],
    })));
    return {
      screenId: screenNode.domId,
      caseId: 'default',
      domId,
      status: 'pass',
      fingerprint,
      engine,
      parameters,
      binding: pxBinding,
      viewport,
      region: reg,
      referenceSha256: sha,
      screenshotSha256: sha,
      textMasks: [],
      effectivePixels: 1000,
      differingPixels: 0,
      artifacts,
    };
  };
  const obligationsBytes = readFileSync(join(b3.pack, 'production/obligations.json'));
  writeFileSync(join(c3Dir, 'obligations.json'), obligationsBytes);
  const { config: staticConfig } = auditStatic(c2.pack, meta);
  const baseFindings = [
    ...CHECKS.map((check) => ({ id: `${check}:coverage`, check, target: 'coverage', status: 'pass', detail: {} })),
    { id: 'D02:handoff-binding', check: 'D02', target: 'handoff', status: 'pass', detail: {} },
  ];
  const obligationProof = auditObligations(obligationsBytes, meta, staticConfig, baseFindings);
  const findings = [
    ...baseFindings,
    ...obligationProof.map((row) => ({
      id: 'D13:obligation:' + row.id,
      check: 'D13',
      target: 'obligation:' + row.id,
      status: row.status,
      detail: row.status === 'n_a' ? '单屏无需分屏可见切换' : row,
    })),
  ];
  const logBytes = Buffer.from(JSON.stringify({ environment: { chromium: 'synthetic' }, findings: [baseFindings[0]] }));
  writeFileSync(join(c3Dir, 'browser-log.json'), logBytes);
  const evidenceMap = {};
  for (const rel of ['browser-log.json', 'obligations.json', ...Object.keys(pixelFiles)]) {
    const bytes = readFileSync(join(c3Dir, rel));
    evidenceMap[rel] = { bytes: bytes.length, sha256: byteDigest(bytes) };
  }
  const c3Body = {
    schema: 'onepage-c-single-page/v1',
    status: 'pass',
    notRun: [],
    round: 0,
    pageVersion: c2.version,
    scopeVersion: b3.scopeVersion,
    files: meta.files,
    findings,
    obligations: { source: 'obligations.json', proof: obligationProof },
    pagingSamples: [],
    coverage: summarizeChecks(findings),
    evidence: evidenceMap,
    pixels: [
      mkPixel(screenNode.domId, null, fullPng, { reference: 'reference-full.png', actual: 'actual-full.png', diff: 'diff-full.png' }),
      mkPixel(artNode.domId, region, localPng, { reference: 'reference-local.png', actual: 'actual-local.png', diff: 'diff-local.png' }),
    ],
  };
  const c3Version = sha256Hex(c3Body);
  const c3ReportBytes = Buffer.from(JSON.stringify({ ...c3Body, version: c3Version }));
  writeFileSync(join(c3Dir, REPORT), c3ReportBytes);
  const c3StagePath = join(c3Dir, 'stage-record.json');
  writeFileSync(
    c3StagePath,
    JSON.stringify(
      buildStageRecord({
        stage: 'C',
        round: 1,
        inputs: inputBinding(meta),
        result: 'pass',
        output: { kind: SINGLE_PAGE, version: c3Version, path: REPORT, digest: byteDigest(c3ReportBytes) },
      }),
    ),
  );

  // D 签发
  const dInputs = {
    check: c3StagePath,
    pagePack: c2.pack,
    pageVersion: c2.version,
    checkVersion: c3Version,
    scopeVersion: b3.scopeVersion,
  };
  const accepted = inspectAcceptance(dInputs);
  const confirmDir = join(root, 'confirm');
  mkdirSync(confirmDir, { recursive: true });
  const dConfirmPath = join(confirmDir, 'd-confirm.json');
  const dConfirmBytes = Buffer.from(JSON.stringify({
    schema: 'onepage-d-dialogue-confirmation/v1',
    fingerprint: accepted.fingerprint,
    designer: '合成设计师',
    basis: reviewReply('D', accepted.fingerprint),
  }));
  writeFileSync(dConfirmPath, dConfirmBytes);
  const dOutDir = join(root, 'd-out');
  mkdirSync(dOutDir, { recursive: true });
  const dApproved = approve({
    ...dInputs,
    confirmation: dConfirmPath,
    confirmationSha256: byteDigest(dConfirmBytes),
    output: join(dOutDir, 'd-approved'),
  });

  // xdsite 构建 + 部署计划 + 终审签发 + 验包
  const siteInputs = {
    approval: dApproved.record,
    approvalVersion: dApproved.version,
    pagePack: c2.pack,
    pageVersion: c2.version,
    check: c3StagePath,
    checkVersion: c3Version,
    scopeVersion: b3.scopeVersion,
    handoffPack: b3.pack,
    handoffVersion: b3.version,
    consumerContract: HANDOFF_CONSUMER,
    assetsPack: c1.pack,
    assetsVersion: c1.version,
    assetsSha256: c1.manifestSha256,
  };
  const xdsiteOut = join(root, 'xdsite-out');
  mkdirSync(xdsiteOut);
  const built = buildPreviewSite({ ...siteInputs, output: xdsiteOut });
  const roundInfo = inspectRound(built.roundDir);

  const evDir = join(root, 'ev');
  mkdirSync(evDir, { recursive: true });
  const writeEvidence = (name, value) => {
    const filePath = join(evDir, `ev-${name}.json`);
    const bytes = Buffer.from(JSON.stringify(value), 'utf8');
    writeFileSync(filePath, bytes);
    return { [name]: filePath, [name + 'Sha256']: byteDigest(bytes) };
  };
  const target = {
    siteId: 'site-e2e',
    slug: 'e2e-preview',
    url: 'https://e2e-preview.workers.xd.team/',
    project: roundInfo.manifest.binding.project,
    exposure: 'internal',
    accessMode: 'org',
    acl: [],
  };
  const live = { schema: 'onepage-xdsite-plugin-readback/v1', ...target, deploymentId: 'dep-0' };
  const deployConsent = {
    schema: 'onepage-xdsite-deploy-confirmation/v1',
    target,
    manifestSha256: built.manifestSha256,
    previousDeploymentId: 'dep-0',
    basis: 'SHA-256 E2E 部署确认',
  };
  const deployArgs = {
    roundDir: built.roundDir,
    manifestSha256: built.manifestSha256,
    ...writeEvidence('target', { schema: 'onepage-xdsite-project-target/v1', ...target }),
    ...writeEvidence('live', live),
    ...writeEvidence('confirmation', deployConsent),
  };
  const { plan } = deploymentPlan(deployArgs);
  const receipt = {
    schema: 'onepage-xdsite-plugin-receipt/v1',
    ok: true,
    target,
    previousDeploymentId: 'dep-0',
    manifestSha256: built.manifestSha256,
    verifiedFiles: plan.files,
    previewUrl: plan.previewUrl,
    result: {
      status: 'succeeded',
      site: { slug: target.slug },
      target: { url: target.url },
      deployment: { status: 'succeeded', id: 'dep-1', siteId: target.siteId, buildRevision: plan.sourceRevision },
    },
  };
  const receiptEv = writeEvidence('receipt', receipt);
  const dialogueEv = writeEvidence('confirmation', {
    schema: 'onepage-xdsite-stakeholder-dialogue/v1',
    stakeholder: '合成需求方',
    basis: 'SHA-256 E2E 终审',
    fingerprint: roundInfo.manifest.fingerprint,
    manifestSha256: built.manifestSha256,
    receiptSha256: receiptEv.receiptSha256,
    previewUrl: plan.previewUrl,
  });
  const xdApprovedParent = join(root, 'xd-approved-out');
  mkdirSync(xdApprovedParent, { recursive: true });
  const approveOpts = {
    ...siteInputs,
    ...deployArgs,
    ...writeEvidence('deployConfirmation', deployConsent),
    ...receiptEv,
    ...dialogueEv,
    output: join(xdApprovedParent, 'xdsite-approved'),
  };

  // 反例：approveXdsite 签发前 roundDir 篡改或新增未登记文件立即硬阻断
  const restoreRoundHtml = flipLastByte(join(built.roundDir, 'assets/product/cn.html'));
  try {
    assert.throws(() => approveXdsite({ ...approveOpts, output: join(xdApprovedParent, 'xdsite-approved-fail1') }), /SHA.*必须重新验收/);
  } finally {
    restoreRoundHtml();
  }
  const roundExtra = join(built.roundDir, 'assets/product/unregistered.js');
  writeFileSync(roundExtra, 'rogue');
  try {
    assert.throws(() => approveXdsite({ ...approveOpts, output: join(xdApprovedParent, 'xdsite-approved-fail2') }), /新增未登记.*必须重新验收/);
  } finally {
    rmSync(roundExtra);
  }

  // 正例：approveXdsite 签发成功，checkXdsiteApproved（带与不带 roundDir）均通过
  const xdApproved = approveXdsite(approveOpts);
  assert.equal(xdApproved.status, 'pass');
  const xdCheckOpts = { ...siteInputs, expectedStage: 'xdsite', expectedOutputVersion: xdApproved.version };
  assert.equal(checkXdsiteApproved(xdApproved.record, xdCheckOpts).ok, true);
  assert.equal(checkXdsiteApproved(xdApproved.record, { ...xdCheckOpts, roundDir: built.roundDir }).ok, true);

  // 反例：checkXdsiteApproved 拦截终审凭证目录新增未登记文件
  const approvedExtra = join(dirname(xdApproved.record), 'rogue.txt');
  writeFileSync(approvedExtra, 'sneak');
  try {
    const failed = checkXdsiteApproved(xdApproved.record, xdCheckOpts);
    assert.equal(failed.ok, false);
    assert.match(failed.reason, /新增未登记.*必须重新验收/);
  } finally {
    rmSync(approvedExtra);
  }

  // 反例：checkXdsiteApproved 传入 roundDir 时拦截 roundDir 1 字节篡改与新增未登记文件
  const restoreRoundCss = flipLastByte(join(built.roundDir, 'assets/product/css/styles.css'));
  try {
    const failed = checkXdsiteApproved(xdApproved.record, { ...xdCheckOpts, roundDir: built.roundDir });
    assert.equal(failed.ok, false);
    assert.match(failed.reason, /SHA.*必须重新验收/);
  } finally {
    restoreRoundCss();
  }
  writeFileSync(roundExtra, 'rogue');
  try {
    const failed = checkXdsiteApproved(xdApproved.record, { ...xdCheckOpts, roundDir: built.roundDir });
    assert.equal(failed.ok, false);
    assert.match(failed.reason, /新增未登记.*必须重新验收/);
  } finally {
    rmSync(roundExtra);
  }

  // 反例：原成品目录（c2/page）新增未登记文件时，checkXdsiteApproved 硬失败
  const sourceExtra = join(c2.pack, 'page', 'sneak.js');
  writeFileSync(sourceExtra, 'rogue');
  try {
    const failed = checkXdsiteApproved(xdApproved.record, xdCheckOpts);
    assert.equal(failed.ok, false);
    assert.match(failed.reason, /新增未登记|不一致|漂移/);
  } finally {
    rmSync(sourceExtra);
  }

  // G 轮次构建（纯 Node 组装合法 g-package.r1 并通过 checkGPackage）
  const siteSource = inspectSiteSource(siteInputs);
  const gRoot = join(root, 'g-out', 'g-package.r1');
  const gDist = join(gRoot, 'dist');
  mkdirSync(gDist, { recursive: true });
  const originals = originalFiles(siteSource.binding);
  const gFiles = assembleDist(join(siteSource.root, 'page'), gDist, originals);
  const missing = missingParts(join(siteSource.root, 'page'), originals);
  put(gRoot, 'README.md', deliveryReadme(siteSource.binding.languages, missing));
  const audit = auditCleanliness(gDist, gFiles);
  assert.deepEqual(audit.problems, []);
  const shotBytes = makeSolidPng(1200, 675);
  const shotSha = byteDigest(shotBytes);
  put(gRoot, 'screenshots/cn-pc.png', shotBytes);
  const xdStageRecord = JSON.parse(readFileSync(xdApproved.record, 'utf8'));
  const gBody = {
    schema: 'onepage-g-package/v1',
    round: 1,
    source: siteSource.binding,
    gate: xdStageRecord.output,
    files: gFiles,
    missing,
    audit,
    browser: {
      rule: G_BROWSER_RULE,
      chromium: 'synthetic',
      base: [{ check: 'D01', status: 'pass' }],
      navigation: ['cn'],
      views: [{ lang: 'cn', states: ['real'] }],
    },
    snapshots: [{
      lang: 'cn',
      end: 'pc',
      path: 'screenshots/cn-pc.png',
      bytes: shotBytes.length,
      width: 1200,
      height: 675,
      sha256: shotSha,
      originalSha256: shotSha,
    }],
  };
  const gVersion = sha256Hex(gBody);
  const gReportBytes = Buffer.from(JSON.stringify({ ...gBody, version: gVersion }, null, 2) + '\n');
  put(gRoot, 'g-report.json', gReportBytes);
  const gStage = buildStageRecord({
    stage: 'G',
    round: 1,
    result: 'pass',
    inputs: [siteSource.binding.approval, { kind: xdStageRecord.output.kind, version: xdStageRecord.output.version, digest: xdStageRecord.output.digest }],
    output: { kind: 'g-package', version: gVersion, path: 'g-report.json', digest: byteDigest(gReportBytes) },
    devTodo: missing,
  });
  put(gRoot, 'stage-record.json', Buffer.from(JSON.stringify(gStage, null, 2) + '\n'));
  const gRecordPath = join(gRoot, 'stage-record.json');
  const gCheckOpts = {
    ...siteInputs,
    xdsiteRecord: xdApproved.record,
    xdsiteVersion: xdApproved.version,
    expectedStage: 'G',
    expectedOutputVersion: gVersion,
  };
  assert.equal(checkGPackage(gRecordPath, gCheckOpts).ok, true, JSON.stringify(checkGPackage(gRecordPath, gCheckOpts)));

  // 反例：checkGPackage 拦截 dist/ HTML/CSS/JS/SVG 1 字节篡改、删文件、dist/ 新增与轮次根目录新增未登记文件
  const svgRel = Object.keys(gFiles).find((rel) => rel.endsWith('.svg'));
  assert.ok(svgRel, '应包含 SVG 资源文件');
  for (const rel of ['cn.html', 'css/styles.css', 'js/main.js', svgRel]) {
    const restore = flipLastByte(join(gDist, rel));
    try {
      const failed = checkGPackage(gRecordPath, gCheckOpts);
      assert.equal(failed.ok, false);
      assert.match(failed.reason, /SHA-256.*必须重新验收/);
    } finally {
      restore();
    }
  }
  const gDistExtra = join(gDist, 'rogue.js');
  writeFileSync(gDistExtra, 'rogue');
  try {
    assert.match(checkGPackage(gRecordPath, gCheckOpts).reason, /新增未登记.*必须重新验收/);
  } finally {
    rmSync(gDistExtra);
  }
  const gRootExtra = join(gRoot, 'unregistered-root.txt');
  writeFileSync(gRootExtra, 'sneak');
  try {
    assert.match(checkGPackage(gRecordPath, gCheckOpts).reason, /新增未登记.*必须重新验收/);
  } finally {
    rmSync(gRootExtra);
  }
  const svgBackup = readFileSync(join(gDist, svgRel));
  rmSync(join(gDist, svgRel));
  try {
    assert.match(checkGPackage(gRecordPath, gCheckOpts).reason, /缺失.*必须重新验收/);
  } finally {
    writeFileSync(join(gDist, svgRel), svgBackup);
  }

  // H 冻结：真实调用 runHFreeze + checkHFreeze（readFrozen）
  const deliverables = join(root, 'deliverables');
  mkdirSync(deliverables);
  const hConfirm = writeEvidence('hConfirm', {
    schema: 'onepage-h-freeze-confirmation/v1',
    slug: 'demo',
    version: 'v1.0',
    gVersion,
    gDigest: byteDigest(gReportBytes),
    actor: '合成发版人',
    basis: 'SHA-256 E2E 冻结确认',
  });
  const hInputs = {
    ...siteInputs,
    xdsiteRecord: xdApproved.record,
    xdsiteVersion: xdApproved.version,
    gRecord: gRecordPath,
    gVersion,
    slug: 'demo',
    version: 'v1.0',
    output: deliverables,
    confirmation: hConfirm.hConfirm,
    confirmationSha256: hConfirm.hConfirmSha256,
  };

  // 反例：runHFreeze 前 G 成品目录被篡改 1 字节或新增未登记文件 -> 立即硬失败阻断冻结
  const restoreGHtml = flipLastByte(join(gDist, 'cn.html'));
  try {
    assert.throws(() => runHFreeze(hInputs), /G 验包失败.*SHA-256.*必须重新验收/);
  } finally {
    restoreGHtml();
  }
  writeFileSync(gDistExtra, 'rogue');
  try {
    assert.throws(() => runHFreeze(hInputs), /新增未登记.*必须重新验收/);
  } finally {
    rmSync(gDistExtra);
  }

  // 正例：runHFreeze 成功，checkHFreeze（含 readFrozen）通过
  const frozen = runHFreeze(hInputs);
  assert.equal(frozen.status, 'pass');
  const hCheckOpts = { ...hInputs, expectedStage: 'H', expectedOutputVersion: frozen.version };
  assert.equal(checkHFreeze(frozen.record, hCheckOpts).ok, true, JSON.stringify(checkHFreeze(frozen.record, hCheckOpts)));

  // 反例：checkHFreeze（readFrozen）拦截冻结成品 1 字节篡改、删文件、新增未登记文件
  for (const rel of ['cn.html', 'css/styles.css', 'js/main.js', svgRel]) {
    const restore = flipLastByte(join(frozen.dist, rel));
    try {
      const failed = checkHFreeze(frozen.record, hCheckOpts);
      assert.equal(failed.ok, false);
      assert.match(failed.reason, /必须重新验收/);
    } finally {
      restore();
    }
  }
  const frozenExtra = join(frozen.dist, 'rogue.js');
  writeFileSync(frozenExtra, 'rogue');
  try {
    assert.match(checkHFreeze(frozen.record, hCheckOpts).reason, /新增未登记.*必须重新验收/);
  } finally {
    rmSync(frozenExtra);
  }
  const frozenSvg = readFileSync(join(frozen.dist, svgRel));
  rmSync(join(frozen.dist, svgRel));
  try {
    assert.match(checkHFreeze(frozen.record, hCheckOpts).reason, /缺失.*必须重新验收/);
  } finally {
    writeFileSync(join(frozen.dist, svgRel), frozenSvg);
  }

  // 反例：checkHFreeze（readFrozen）拦截 checksums.sha256 / zip.sha256 / ZIP 字节篡改与 handoff-evidence 新增未登记文件
  const evidenceDir = join(frozen.pack, 'handoff-evidence');
  for (const targetFile of [join(evidenceDir, 'checksums.sha256'), join(evidenceDir, 'zip.sha256'), frozen.zip]) {
    const restore = flipLastByte(targetFile);
    try {
      const failed = checkHFreeze(frozen.record, hCheckOpts);
      assert.equal(failed.ok, false);
      assert.match(failed.reason, /必须重新验收/);
    } finally {
      restore();
    }
  }
  const evidenceExtra = join(evidenceDir, 'rogue.txt');
  writeFileSync(evidenceExtra, 'sneak');
  try {
    assert.match(checkHFreeze(frozen.record, hCheckOpts).reason, /新增未登记.*必须重新验收/);
  } finally {
    rmSync(evidenceExtra);
  }
});

function makeValidWebpBuffer(payloadSize = 32, fillByte = 0x42) {
  const payload = Buffer.alloc(payloadSize, fillByte);
  const riffChunkSize = 4 + 8 + payload.length;
  const header = Buffer.alloc(20);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(riffChunkSize, 4);
  header.write('WEBP', 8, 'ascii');
  header.write('VP8 ', 12, 'ascii');
  header.writeUInt32LE(payload.length, 16);
  return Buffer.concat([header, payload]);
}

function makeValidWoff2Buffer(totalBytes = 64, fillByte = 0x77) {
  const len = Math.max(48, totalBytes);
  const buf = Buffer.alloc(len, fillByte);
  buf.write('wOF2', 0, 'ascii');
  buf.writeUInt32BE(0x00010000, 4);
  buf.writeUInt32BE(len, 8);
  return buf;
}

function makeSyntheticPReport({
  bindingFiles,
  images = [],
  fonts = [],
  mapping = {},
  estimateBytes = 10000,
  budgetBytes = 15_000_000,
  actualBytes = 0,
  quality = 70,
  bindingMeta = {},
}) {
  const parameters = { quality, budgetBytes };
  const pReport = {
    schema: 'onepage-p-preview-compress/v1',
    binding: bindingMeta,
    parameters,
    result: {
      actualBytes,
      estimateBytes,
      overBudget: false,
      breakdown: {
        images: images.reduce((sum, item) => sum + (item.bytes ?? 0), 0),
        fonts: fonts.reduce((sum, item) => sum + (item.bytes ?? 0), 0),
        other: Math.max(0, actualBytes),
      },
      languages: 1,
    },
    images,
    fonts,
    mapping,
    coverage: { missing: 0, required: 0 },
    sourceFiles: Object.fromEntries(Object.entries(bindingFiles).map(([key, meta]) => [key, meta.sha256])),
  };
  return { pReport, pVersion: sha256Hex(pReport), parameters };
}

function writeExternalPReport(parentDir, pReport, pVersion, subsetText = 'A') {
  const pDir = join(parentDir, 'p-evidence');
  mkdirSync(pDir, { recursive: true });
  writeFileSync(join(pDir, P_REPORT), JSON.stringify({ ...pReport, subsetText, version: pVersion }));
  return { pRecord: pDir, pVersion };
}

function makeDeployPlanArgs(evBaseDir, tag, roundDir, manifestSha256, project, extra = {}) {
  const evDir = join(evBaseDir, 'deploy-ev-' + tag);
  mkdirSync(evDir, { recursive: true });
  const writeEv = (name, value) => {
    const p = join(evDir, name + '.json');
    const b = Buffer.from(JSON.stringify(value), 'utf8');
    writeFileSync(p, b);
    return { [name]: p, [name + 'Sha256']: byteDigest(b) };
  };
  const target = {
    siteId: 'site-' + tag,
    slug: 'preview-' + tag.replace(/[^a-z0-9-]/g, '').slice(0, 20),
    url: 'https://preview-' + tag.replace(/[^a-z0-9-]/g, '').slice(0, 20) + '.workers.xd.team/',
    project,
    exposure: 'internal',
    accessMode: 'org',
    acl: [],
  };
  const live = { schema: 'onepage-xdsite-plugin-readback/v1', ...target, deploymentId: 'dep-0' };
  const confirmation = {
    schema: 'onepage-xdsite-deploy-confirmation/v1',
    target,
    manifestSha256,
    previousDeploymentId: 'dep-0',
    basis: '压缩部署计划硬门测试',
  };
  return {
    roundDir,
    manifestSha256,
    ...extra,
    ...writeEv('target', { schema: 'onepage-xdsite-project-target/v1', ...target }),
    ...writeEv('live', live),
    ...writeEv('confirmation', confirmation),
  };
}

test('SC2 压缩轮次契约：XD Sites 压缩副本严格对账原绑定页面结构、重命名映射、死资产裁剪与磁盘 actualBytes', (context) => {
  const root = fixtureRoot(context, 'xdsite-compressed-');
  const buildRound = (name, mutate) => {
    const roundDir = join(root, name, 'xdsite-deploy.r1');
    const productDir = join(roundDir, 'assets', 'product');
    mkdirSync(join(productDir, 'css'), { recursive: true });
    mkdirSync(join(productDir, 'js'), { recursive: true });
    mkdirSync(join(productDir, 'assets'), { recursive: true });

    const origHtml = Buffer.from('<!doctype html><html><head><link rel="stylesheet" href="css/styles.css"></head><body><img src="assets/hero.png"><script src="js/main.js"></script></body></html>\n');
    const compressedHtml = Buffer.from('<!doctype html><html><head><link rel="stylesheet" href="css/styles.css"></head><body><img src="assets/hero.webp"><script src="js/main.js"></script></body></html>\n');
    const cssBytes = Buffer.from('body { margin: 0; }\n');
    const jsBytes = Buffer.from('window.__ok = true;\n');
    const webpBytes = makeValidWebpBuffer(20, 0x41);
    const origPngMeta = { bytes: PNG_1X1.length, sha256: byteDigest(PNG_1X1) };

    writeFileSync(join(productDir, 'cn.html'), compressedHtml);
    writeFileSync(join(productDir, 'css/styles.css'), cssBytes);
    writeFileSync(join(productDir, 'js/main.js'), jsBytes);
    writeFileSync(join(productDir, 'assets/hero.webp'), webpBytes);
    writeFileSync(join(roundDir, 'worker-template.js'), 'export default { fetch() { return new Response("ok"); } };\n');

    const binding = {
      project: 'demo:1:2',
      languages: ['cn'],
      files: {
        'page/cn.html': { bytes: origHtml.length, sha256: byteDigest(origHtml) },
        'page/css/styles.css': { bytes: cssBytes.length, sha256: byteDigest(cssBytes) },
        'page/js/main.js': { bytes: jsBytes.length, sha256: byteDigest(jsBytes) },
        'page/assets/hero.png': origPngMeta,
      },
    };
    const actualBytes = compressedHtml.length + cssBytes.length + jsBytes.length + webpBytes.length;
    const { pReport, pVersion, parameters } = makeSyntheticPReport({
      bindingFiles: binding.files,
      images: [{ path: 'assets/hero.webp', from: 'assets/hero.png', action: 'compressed', bytesBefore: origPngMeta.bytes, bytes: webpBytes.length, sha256: byteDigest(webpBytes) }],
      mapping: { 'assets/hero.png': 'assets/hero.webp' },
      actualBytes,
    });
    const pOptions = writeExternalPReport(join(root, name), pReport, pVersion);
    const compression = {
      pVersion,
      pReport,
      estimateBytes: 10000,
      budgetBytes: 15_000_000,
      actualBytes,
      mapping: { 'assets/hero.png': 'assets/hero.webp' },
      parameters,
    };
    const state = { roundDir, productDir, binding, compression };
    mutate?.(state);

    const files = snapshotDeliveryFiles(roundDir).files;
    const manifest = {
      schema: 'onepage-xdsite-preview/v1',
      round: 1,
      binding: state.binding,
      fingerprint: sha256Hex(state.binding),
      compression: state.compression,
      files,
    };
    const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
    writeFileSync(join(roundDir, SITE_MANIFEST), manifestBytes);
    return { roundDir, manifestSha256: byteDigest(manifestBytes), pOptions };
  };

  // 正例：结构完整、映射合法、未重命名文件 SHA-256 一致、actualBytes 与磁盘一致（带外部 P 凭证）-> 通过
  const okRound = buildRound('ok');
  assert.throws(() => inspectRound(okRound.roundDir), /禁止 manifest 自证.*必须重新验收/);
  assert.equal(inspectRound(okRound.roundDir, okRound.pOptions).manifestSha256, okRound.manifestSha256);
  assert.equal(verifyDeployRound(okRound.roundDir, okRound.manifestSha256, okRound.pOptions).manifestSha256, okRound.manifestSha256);

  // 反例 1：删掉 cn.html 并把 manifest.files / actualBytes 改自洽 -> 依然被原绑定结构校验硬拦
  const droppedHtml = buildRound('drop-html', ({ productDir, compression }) => {
    const htmlLen = readFileSync(join(productDir, 'cn.html')).length;
    rmSync(join(productDir, 'cn.html'));
    compression.actualBytes -= htmlLen;
  });
  assert.throws(() => inspectRound(droppedHtml.roundDir, droppedHtml.pOptions), /压缩副本与原绑定页面结构不一致.*缺失.*cn\.html.*必须重新验收/);
  assert.throws(() => verifyDeployRound(droppedHtml.roundDir, droppedHtml.manifestSha256, droppedHtml.pOptions), /压缩副本与原绑定页面结构不一致.*必须重新验收/);

  // 反例 2：虚报 actualBytes（小于磁盘实际体积）-> 重算磁盘体积硬拦
  const liedBytes = buildRound('lied-bytes', ({ compression }) => {
    compression.actualBytes = 1;
  });
  assert.throws(() => inspectRound(liedBytes.roundDir, liedBytes.pOptions), /actualBytes 与磁盘实际字节数不符.*必须重新验收/);

  // 反例 3：非法压缩重命名映射（试图把 cn.html 改名）-> 硬拦
  const badMap = buildRound('bad-map', ({ productDir, compression }) => {
    const html = readFileSync(join(productDir, 'cn.html'));
    rmSync(join(productDir, 'cn.html'));
    writeFileSync(join(productDir, 'evil.html'), html);
    compression.mapping['cn.html'] = 'evil.html';
  });
  assert.throws(() => inspectRound(badMap.roundDir, badMap.pOptions), /非法路径变换.*必须重新验收/);

  // 反例 4：篡改未命中重命名引用的 js/main.js 1 字节并把 manifest.files 改自洽 -> 硬拦
  const tamperedJs = buildRound('tamper-js', ({ productDir }) => {
    flipLastByte(join(productDir, 'js/main.js'));
  });
  assert.throws(() => inspectRound(tamperedJs.roundDir, tamperedJs.pOptions), /确定性重放不符.*js\/main\.js.*必须重新验收/);

  // 反例 5：把被引用的资产塞进 compression.pruned 试图删掉 -> 硬拦
  const badPrune = buildRound('bad-prune', ({ productDir, binding, compression }) => {
    const extraBytes = Buffer.from('svg-icon');
    binding.files['page/assets/icon.svg'] = { bytes: extraBytes.length, sha256: byteDigest(extraBytes) };
    const htmlWithIcon = Buffer.from(readFileSync(join(productDir, 'cn.html'), 'utf8').replace('</body>', '<img src="assets/icon.svg"></body>'));
    writeFileSync(join(productDir, 'cn.html'), htmlWithIcon);
    compression.actualBytes = Object.values(snapshotDeliveryFiles(productDir).files).reduce((sum, entry) => sum + entry.bytes, 0);
    compression.pruned = ['assets/icon.svg'];
  });
  assert.throws(() => inspectRound(badPrune.roundDir, badPrune.pOptions), /被页面引用的资产不可按死资产裁剪.*必须重新验收/);

  // 反例 6：retained 溯源资产若仍被页面引用，pruneDeadAssets 与 inspectRound 均硬拒绝（不得静默裁剪）
  const retainedProd = join(root, 'retained-referenced');
  mkdirSync(join(retainedProd, 'assets/retained/original'), { recursive: true });
  writeFileSync(join(retainedProd, 'cn.html'), '<img src="assets/retained/original/foo.png">');
  writeFileSync(join(retainedProd, 'assets/retained/original/foo.png'), PNG_1X1);
  assert.throws(() => pruneDeadAssets(retainedProd), /retained 溯源资产被页面文本直接引用.*禁止裁剪/);

  const badRetainedPrune = buildRound('bad-retained-prune', ({ productDir, binding, compression }) => {
    binding.files['page/assets/retained/original/foo.png'] = { bytes: PNG_1X1.length, sha256: byteDigest(PNG_1X1) };
    const htmlWithRetained = Buffer.from(
      readFileSync(join(productDir, 'cn.html'), 'utf8').replace('</body>', '<img src="assets/retained/original/foo.png"></body>'),
    );
    writeFileSync(join(productDir, 'cn.html'), htmlWithRetained);
    compression.actualBytes = Object.values(snapshotDeliveryFiles(productDir).files).reduce((sum, entry) => sum + entry.bytes, 0);
    compression.pruned = ['assets/retained/original/foo.png'];
  });
  assert.throws(() => inspectRound(badRetainedPrune.roundDir, badRetainedPrune.pOptions), /被页面引用的资产不可按死资产裁剪.*必须重新验收/);

  // 反例 7：同名 PNG + WebP 冲突（目标同时是另一未映射绑定源，或双源映射到同一目标）-> 硬拒绝
  const collideUnmapped = buildRound('collide-png-webp-unmapped', ({ binding }) => {
    binding.files['page/assets/hero.webp'] = { bytes: 20, sha256: 'c'.repeat(64) };
  });
  assert.throws(() => inspectRound(collideUnmapped.roundDir, collideUnmapped.pOptions), /目标与原绑定文件冲突.*必须重新验收/);

  const collideBothMapped = buildRound('collide-png-webp-both', ({ binding, compression }) => {
    binding.files['page/assets/hero.webp'] = { bytes: 20, sha256: 'c'.repeat(64) };
    compression.mapping = {
      'assets/hero.webp': 'assets/hero.webp',
      'assets/hero.png': 'assets/hero.webp',
    };
  });
  assert.throws(() => inspectRound(collideBothMapped.roundDir, collideBothMapped.pOptions), /多源映射到同一目标.*必须重新验收/);

  // 反例 8：同名 TTF + OTF 字体均映射到同一 .pack.woff2 -> 硬拒绝
  const collideFont = buildRound('collide-font-ttf-otf', ({ productDir, binding, compression }) => {
    mkdirSync(join(productDir, 'css/font'), { recursive: true });
    const packedFont = makeValidWoff2Buffer(64);
    writeFileSync(join(productDir, 'css/font/brand.pack.woff2'), packedFont);
    binding.files['page/css/font/brand.ttf'] = { bytes: 100, sha256: 'd'.repeat(64) };
    binding.files['page/css/font/brand.otf'] = { bytes: 120, sha256: 'e'.repeat(64) };
    compression.mapping['css/font/brand.ttf'] = 'css/font/brand.pack.woff2';
    compression.mapping['css/font/brand.otf'] = 'css/font/brand.pack.woff2';
    compression.actualBytes = Object.values(snapshotDeliveryFiles(productDir).files).reduce((sum, entry) => sum + entry.bytes, 0);
  });
  assert.throws(() => inspectRound(collideFont.roundDir, collideFont.pOptions), /多源映射到同一目标.*必须重新验收/);

  // 正例 2：原绑定含死的同名 WebP（已裁剪）+ 被引用 PNG 重压改名落到同一 WebP 目标 -> 1:1 绑定对账通过
  const prunedTargetReused = buildRound('pruned-dead-webp-reused', ({ binding, compression }) => {
    const deadWebp = Buffer.from('dead-unreferenced-webp-bytes-old');
    binding.files['page/assets/hero.webp'] = { bytes: deadWebp.length, sha256: byteDigest(deadWebp) };
    compression.pruned = ['assets/hero.webp'];
  });
  assert.equal(inspectRound(prunedTargetReused.roundDir, prunedTargetReused.pOptions).manifestSha256, prunedTargetReused.manifestSha256);
  assert.equal(verifyDeployRound(prunedTargetReused.roundDir, prunedTargetReused.manifestSha256, prunedTargetReused.pOptions).manifestSha256, prunedTargetReused.manifestSha256);

  // 反例 9：声明裁剪的死资产未被压缩产物替换（磁盘仍残留原死资产字节）或无合法 mapping 却残留 -> 硬拒绝
  const prunedNotReplaced = buildRound('pruned-not-replaced', ({ productDir, binding, compression }) => {
    const currentWebp = readFileSync(join(productDir, 'assets/hero.webp'));
    binding.files['page/assets/hero.webp'] = { bytes: currentWebp.length, sha256: byteDigest(currentWebp) };
    compression.pruned = ['assets/hero.webp'];
  });
  assert.throws(() => inspectRound(prunedNotReplaced.roundDir, prunedNotReplaced.pOptions), /未被压缩产物替换.*必须重新验收/);

  const prunedLeftover = buildRound('pruned-leftover', ({ productDir, binding, compression }) => {
    const dead = Buffer.from('unused-dead-asset');
    writeFileSync(join(productDir, 'assets/unused.png'), dead);
    binding.files['page/assets/unused.png'] = { bytes: dead.length, sha256: byteDigest(dead) };
    compression.pruned = ['assets/unused.png'];
    compression.actualBytes = Object.values(snapshotDeliveryFiles(productDir).files).reduce((sum, entry) => sum + entry.bytes, 0);
  });
  assert.throws(() => inspectRound(prunedLeftover.roundDir, prunedLeftover.pOptions), /已声明裁剪的死资产仍残留在副本中.*必须重新验收/);
});

test('SC2 压缩轮次自洽篡改硬门：含重命名引用的 HTML / CSS 改 1 字节或注脚本并同步改 manifest 仍硬阻断，原地 from===to 映射不跳过字节与 P 凭证校验', (context) => {
  const root = fixtureRoot(context, 'xdsite-compressed-tamper-');
  const buildTextRound = (name, mutate) => {
    const roundDir = join(root, name, 'xdsite-deploy.r1');
    const productDir = join(roundDir, 'assets', 'product');
    mkdirSync(join(productDir, 'css'), { recursive: true });
    mkdirSync(join(productDir, 'js'), { recursive: true });
    mkdirSync(join(productDir, 'assets'), { recursive: true });

    const origHtml = Buffer.from('<!doctype html><html><head><link rel="stylesheet" href="css/styles.css"></head><body><img src="assets/hero.png"><script src="js/main.js"></script></body></html>\n');
    const compressedHtml = Buffer.from('<!doctype html><html><head><link rel="stylesheet" href="css/styles.css"></head><body><img src="assets/hero.webp"><script src="js/main.js"></script></body></html>\n');
    const origCss = Buffer.from('.hero { background: url("../assets/hero.png"); color: #111; }\n');
    const compressedCss = Buffer.from('.hero { background: url("../assets/hero.webp"); color: #111; }\n');
    const jsBytes = Buffer.from('window.__ok = true;\n');
    const webpBytes = makeValidWebpBuffer(24, 0x55);

    writeFileSync(join(productDir, 'cn.html'), compressedHtml);
    writeFileSync(join(productDir, 'css/styles.css'), compressedCss);
    writeFileSync(join(productDir, 'js/main.js'), jsBytes);
    writeFileSync(join(productDir, 'assets/hero.webp'), webpBytes);
    writeFileSync(join(roundDir, 'worker-template.js'), 'export default { fetch() { return new Response("ok"); } };\n');

    const binding = {
      project: 'demo:1:2',
      languages: ['cn'],
      files: {
        'page/cn.html': { bytes: origHtml.length, sha256: byteDigest(origHtml) },
        'page/css/styles.css': { bytes: origCss.length, sha256: byteDigest(origCss) },
        'page/js/main.js': { bytes: jsBytes.length, sha256: byteDigest(jsBytes) },
        'page/assets/hero.png': { bytes: PNG_1X1.length, sha256: byteDigest(PNG_1X1) },
      },
    };
    const actualBytes = compressedHtml.length + compressedCss.length + jsBytes.length + webpBytes.length;
    const { pReport, pVersion, parameters } = makeSyntheticPReport({
      bindingFiles: binding.files,
      images: [{ path: 'assets/hero.webp', from: 'assets/hero.png', action: 'compressed', bytesBefore: PNG_1X1.length, bytes: webpBytes.length, sha256: byteDigest(webpBytes) }],
      mapping: { 'assets/hero.png': 'assets/hero.webp' },
      actualBytes,
    });
    const pOptions = writeExternalPReport(join(root, name), pReport, pVersion);
    const compression = {
      pVersion,
      pReport,
      estimateBytes: 10000,
      budgetBytes: 15_000_000,
      actualBytes,
      mapping: { 'assets/hero.png': 'assets/hero.webp' },
      parameters,
    };
    const state = { roundDir, productDir, binding, compression };
    mutate?.(state);

    // 同步改写 manifest.files 与 actualBytes（模拟攻击者把 xdsite-manifest.json 改自洽，但保持 binding/fingerprint 不变）
    const productSnapshot = snapshotDeliveryFiles(productDir).files;
    state.compression.actualBytes = Object.values(productSnapshot).reduce((sum, entry) => sum + entry.bytes, 0);
    const files = snapshotDeliveryFiles(roundDir).files;
    const manifest = {
      schema: 'onepage-xdsite-preview/v1',
      round: 1,
      binding: state.binding,
      fingerprint: sha256Hex(state.binding),
      compression: state.compression,
      files,
    };
    const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
    writeFileSync(join(roundDir, SITE_MANIFEST), manifestBytes);
    return { roundDir, manifestSha256: byteDigest(manifestBytes), pOptions, binding: state.binding };
  };

  // 正例：含重命名引用的 HTML 与 CSS 严格匹配确定性替换重放（带外部已验 P 凭证）-> 通过
  const ok = buildTextRound('ok');
  assert.throws(() => inspectRound(ok.roundDir), /禁止 manifest 自证.*必须重新验收/);
  assert.throws(() => verifyDeployRound(ok.roundDir, ok.manifestSha256), /禁止 manifest 自证.*必须重新验收/);
  assert.throws(() => deploymentPlan(makeDeployPlanArgs(root, 'text-ok-nop', ok.roundDir, ok.manifestSha256, ok.binding.project)), /禁止 manifest 自证.*必须重新验收/);
  assert.equal(inspectRound(ok.roundDir, ok.pOptions).manifestSha256, ok.manifestSha256);
  assert.equal(verifyDeployRound(ok.roundDir, ok.manifestSha256, ok.pOptions).manifestSha256, ok.manifestSha256);
  assert.equal(deploymentPlan(makeDeployPlanArgs(root, 'text-ok', ok.roundDir, ok.manifestSha256, ok.binding.project, ok.pOptions)).status, 'plan-only');

  // 反例 1：篡改含 hero.webp 的 cn.html（注入脚本）并同步改自洽 manifest -> 确定性重放硬拦
  const htmlInjected = buildTextRound('tamper-html-inject', ({ productDir }) => {
    const html = readFileSync(join(productDir, 'cn.html'), 'utf8');
    writeFileSync(join(productDir, 'cn.html'), html.replace('</body>', '<script>alert(1)</script></body>'));
  });
  assert.throws(() => inspectRound(htmlInjected.roundDir, htmlInjected.pOptions), /确定性重放不符.*cn\.html.*必须重新验收/);
  assert.throws(() => verifyDeployRound(htmlInjected.roundDir, htmlInjected.manifestSha256, htmlInjected.pOptions), /确定性重放不符.*cn\.html.*必须重新验收/);

  // 反例 2：篡改含 hero.webp 的 cn.html 1 字节（同长度修改）并同步改自洽 manifest -> 硬拦
  const htmlFlip = buildTextRound('tamper-html-1byte', ({ productDir }) => {
    const html = readFileSync(join(productDir, 'cn.html'), 'utf8');
    writeFileSync(join(productDir, 'cn.html'), html.replace('<!doctype html>', '<!doctype htmL>'));
  });
  assert.throws(() => inspectRound(htmlFlip.roundDir, htmlFlip.pOptions), /确定性重放不符.*cn\.html.*必须重新验收/);

  // 反例 3：篡改含 ../assets/hero.webp 的 css/styles.css 1 字节（#111 -> #112）并同步改自洽 manifest -> 硬拦
  const cssFlip = buildTextRound('tamper-css-1byte', ({ productDir }) => {
    const css = readFileSync(join(productDir, 'css/styles.css'), 'utf8');
    writeFileSync(join(productDir, 'css/styles.css'), css.replace('#111', '#112'));
  });
  assert.throws(() => inspectRound(cssFlip.roundDir, cssFlip.pOptions), /确定性重放不符.*css\/styles\.css.*必须重新验收/);
  assert.throws(() => verifyDeployRound(cssFlip.roundDir, cssFlip.manifestSha256, cssFlip.pOptions), /确定性重放不符.*css\/styles\.css.*必须重新验收/);

  // 反例 4：伪造 textRewritePreserves 试图放行被篡改的 HTML -> 仍被原绑定 SHA-256 或前向重放硬拦
  const forgedPreserve = buildTextRound('tamper-html-preserve', ({ productDir, compression }) => {
    const html = readFileSync(join(productDir, 'cn.html'), 'utf8');
    writeFileSync(join(productDir, 'cn.html'), html.replace('assets/hero.webp', 'assets/hero.webp" data-x="1'));
    compression.textRewritePreserves = { 'cn.html': { '0': [0] } };
  });
  assert.throws(() => inspectRound(forgedPreserve.roundDir, forgedPreserve.pOptions), /确定性重放不符.*cn\.html.*必须重新验收/);

  // 原地映射 from === to 校验（.webp -> .webp）
  const buildInPlaceRound = (name, mutate) => {
    const roundDir = join(root, name, 'xdsite-deploy.r1');
    const productDir = join(roundDir, 'assets', 'product');
    mkdirSync(join(productDir, 'assets'), { recursive: true });
    const htmlBytes = Buffer.from('<!doctype html><html><body><img src="assets/hero.webp"></body></html>\n');
    const origWebp = makeValidWebpBuffer(64, 0x33);
    const compressedWebp = makeValidWebpBuffer(24, 0x44);

    const origAssetManifestBody = {
      schema: 'onepage-c-assets/v1',
      baseLanguage: 'cn',
      assets: [{ path: 'assets/hero.webp', bytes: origWebp.length, sha256: byteDigest(origWebp), format: 'webp' }],
      fonts: [],
    };
    const origAssetManifestBytes = Buffer.from(
      JSON.stringify({ ...origAssetManifestBody, version: sha256Hex(origAssetManifestBody) }),
      'utf8',
    );

    writeFileSync(join(productDir, 'cn.html'), htmlBytes);
    writeFileSync(join(productDir, 'assets/hero.webp'), compressedWebp);
    const writeAssetManifest = (webpBytes) => {
      const assetManifestBody = {
        schema: 'onepage-c-assets/v1',
        baseLanguage: 'cn',
        assets: [{ path: 'assets/hero.webp', bytes: webpBytes.length, sha256: byteDigest(webpBytes), format: 'webp', pCompressed: true }],
        fonts: [],
        pCompressed: { quality: 70, budgetBytes: 15_000_000 },
      };
      writeFileSync(
        join(productDir, 'assets/manifest.json'),
        Buffer.from(JSON.stringify({ ...assetManifestBody, version: sha256Hex(assetManifestBody) })),
      );
    };
    writeAssetManifest(compressedWebp);
    writeFileSync(join(roundDir, 'worker-template.js'), 'export default { fetch() { return new Response("ok"); } };\n');

    const binding = {
      project: 'demo:1:2',
      languages: ['cn'],
      files: {
        'page/cn.html': { bytes: htmlBytes.length, sha256: byteDigest(htmlBytes) },
        'page/assets/hero.webp': { bytes: origWebp.length, sha256: byteDigest(origWebp) },
        'page/assets/manifest.json': { bytes: origAssetManifestBytes.length, sha256: byteDigest(origAssetManifestBytes) },
      },
    };
    const { pReport, pVersion, parameters } = makeSyntheticPReport({
      bindingFiles: binding.files,
      images: [{ path: 'assets/hero.webp', from: 'assets/hero.webp', action: 'compressed', bytesBefore: origWebp.length, bytes: compressedWebp.length, sha256: byteDigest(compressedWebp) }],
      mapping: { 'assets/hero.webp': 'assets/hero.webp' },
      actualBytes: htmlBytes.length + compressedWebp.length,
    });
    const pOptions = writeExternalPReport(join(root, name), pReport, pVersion);
    const compression = {
      pVersion,
      pReport,
      estimateBytes: 10000,
      budgetBytes: 15_000_000,
      actualBytes: 0,
      mapping: { 'assets/hero.webp': 'assets/hero.webp' },
      inPlaceProofs: {
        'assets/hero.webp': {
          bytesBefore: origWebp.length,
          sha256Before: byteDigest(origWebp),
          bytes: compressedWebp.length,
          sha256: byteDigest(compressedWebp),
        },
      },
      assetManifestSource: origAssetManifestBytes.toString('utf8'),
      parameters,
    };
    const state = { roundDir, productDir, binding, compression, origWebp, compressedWebp, writeAssetManifest };
    mutate?.(state);

    const productSnapshot = snapshotDeliveryFiles(productDir).files;
    state.compression.actualBytes = Object.values(productSnapshot).reduce((sum, entry) => sum + entry.bytes, 0);
    const files = snapshotDeliveryFiles(roundDir).files;
    const manifest = {
      schema: 'onepage-xdsite-preview/v1',
      round: 1,
      binding: state.binding,
      fingerprint: sha256Hex(state.binding),
      compression: state.compression,
      files,
    };
    const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
    writeFileSync(join(roundDir, SITE_MANIFEST), manifestBytes);
    return { roundDir, manifestSha256: byteDigest(manifestBytes), pOptions, binding: state.binding };
  };

  // 正例：合法缩小且有效 WEBP 容器 + 外部已验 P 凭证 + 确定性重建一致的 assets/manifest.json -> 通过
  const inPlaceOk = buildInPlaceRound('inplace-ok');
  assert.throws(() => inspectRound(inPlaceOk.roundDir), /禁止 manifest 自证.*必须重新验收/);
  assert.equal(inspectRound(inPlaceOk.roundDir, inPlaceOk.pOptions).manifestSha256, inPlaceOk.manifestSha256);
  assert.equal(deploymentPlan(makeDeployPlanArgs(root, 'inplace-ok', inPlaceOk.roundDir, inPlaceOk.manifestSha256, inPlaceOk.binding.project, inPlaceOk.pOptions)).status, 'plan-only');

  // 反例 5：from === to 同长度 1 字节篡改（体积未缩小）并把 assets/manifest.json + xdsite-manifest.json 全改自洽 -> 硬拦
  const inPlaceSameSize = buildInPlaceRound('inplace-same-size', ({ productDir, origWebp, compression, writeAssetManifest }) => {
    const mutated = Buffer.from(origWebp);
    mutated[mutated.length - 1] ^= 0x01;
    writeFileSync(join(productDir, 'assets/hero.webp'), mutated);
    writeAssetManifest(mutated);
    compression.inPlaceProofs['assets/hero.webp'].bytes = mutated.length;
    compression.inPlaceProofs['assets/hero.webp'].sha256 = byteDigest(mutated);
  });
  assert.throws(() => inspectRound(inPlaceSameSize.roundDir, inPlaceSameSize.pOptions), /未发生有效体积缩减.*必须重新验收/);
  assert.throws(() => verifyDeployRound(inPlaceSameSize.roundDir, inPlaceSameSize.manifestSha256, inPlaceSameSize.pOptions), /未发生有效体积缩减.*必须重新验收/);

  // 反例 6：from === to 塞入更短的非 WEBP 垃圾字节并把两份 manifest 全改自洽 -> 硬拦
  const inPlaceBadMagic = buildInPlaceRound('inplace-bad-magic', ({ productDir, compression, writeAssetManifest }) => {
    const junk = Buffer.from('not-a-webp');
    writeFileSync(join(productDir, 'assets/hero.webp'), junk);
    writeAssetManifest(junk);
    compression.inPlaceProofs['assets/hero.webp'].bytes = junk.length;
    compression.inPlaceProofs['assets/hero.webp'].sha256 = byteDigest(junk);
  });
  assert.throws(() => inspectRound(inPlaceBadMagic.roundDir, inPlaceBadMagic.pOptions), /不是有效 WEBP.*必须重新验收/);

  // 反例 7：from === to 缺 pVersion / pReport / inPlaceProofs 凭证试图豁免校验 -> 硬拦
  const inPlaceNoProof = buildInPlaceRound('inplace-no-proof', ({ compression }) => {
    delete compression.pVersion;
    delete compression.pReport;
    delete compression.inPlaceProofs;
  });
  assert.throws(() => inspectRound(inPlaceNoProof.roundDir, inPlaceNoProof.pOptions), /缺少有效 P 报告版本摘要.*必须重新验收/);

  // 反例 8：压缩轮次篡改 assets/manifest.json 1 字节并同步改 xdsite-manifest.json -> 硬拦
  const badAssetManifest = buildInPlaceRound('inplace-bad-asset-manifest', ({ productDir }) => {
    flipLastByte(join(productDir, 'assets/manifest.json'));
  });
  assert.throws(() => inspectRound(badAssetManifest.roundDir, badAssetManifest.pOptions), /确定性重建字节不符.*必须重新验收/);

  // 反例 9（独立验收 r2 probe-sc2 精确复现）：from === to 压缩后 .webp 改 1 个 payload 字节（仍为合法 WEBP 且小于原件），
  // 同时把 xdsite-manifest.json（files/actualBytes/inPlaceProofs）与 assets/manifest.json（pCompressed+自算 version）全改自洽，
  // 甚至连 manifest 内 pReport + pVersion 一并伪造 -> 不传外部 P 或传真实外部 P 在 inspectRound / verifyDeployRound / deploymentPlan 全部硬拦！
  const inPlaceFlipFull = buildInPlaceRound('inplace-flip-full', ({ productDir, compressedWebp, compression, writeAssetManifest }) => {
    const mutated = Buffer.from(compressedWebp);
    mutated[mutated.length - 1] ^= 0x01;
    writeFileSync(join(productDir, 'assets/hero.webp'), mutated);
    writeAssetManifest(mutated);
    compression.inPlaceProofs['assets/hero.webp'].bytes = mutated.length;
    compression.inPlaceProofs['assets/hero.webp'].sha256 = byteDigest(mutated);
  });
  // 不传外部 P 凭证 -> 禁止 manifest 自证
  assert.throws(() => inspectRound(inPlaceFlipFull.roundDir), /禁止 manifest 自证.*必须重新验收/);
  assert.throws(() => verifyDeployRound(inPlaceFlipFull.roundDir, inPlaceFlipFull.manifestSha256), /禁止 manifest 自证.*必须重新验收/);
  assert.throws(() => deploymentPlan(makeDeployPlanArgs(root, 'flipfull-nop', inPlaceFlipFull.roundDir, inPlaceFlipFull.manifestSha256, inPlaceFlipFull.binding.project)), /禁止 manifest 自证.*必须重新验收/);
  // 传真实外部 P 凭证 -> 磁盘字节与外部已验 P 报告 SHA-256 不符
  assert.throws(() => inspectRound(inPlaceFlipFull.roundDir, inPlaceFlipFull.pOptions), /P 报告 SHA-256 不符.*必须重新验收/);
  assert.throws(() => verifyDeployRound(inPlaceFlipFull.roundDir, inPlaceFlipFull.manifestSha256, inPlaceFlipFull.pOptions), /P 报告 SHA-256 不符.*必须重新验收/);
  assert.throws(() => deploymentPlan(makeDeployPlanArgs(root, 'flipfull-p', inPlaceFlipFull.roundDir, inPlaceFlipFull.manifestSha256, inPlaceFlipFull.binding.project, inPlaceFlipFull.pOptions)), /P 报告 SHA-256 不符.*必须重新验收/);

  // 反例 10（进阶）：攻击者把 1 字节改动的 .webp 连同 manifest 内 pReport + pVersion 一并伪造重算 ->
  // 传真实外部 P 报告时全硬拦；企图把伪造 P 报告塞进 roundDir 内部传 --p-record 也硬拦；仅传 --p-record 缺 --p-version 也硬拦！
  const inPlaceFlipForgedP = buildInPlaceRound('inplace-flip-forged-p', ({ productDir, compressedWebp, compression, writeAssetManifest }) => {
    const mutated = Buffer.from(compressedWebp);
    mutated[mutated.length - 1] ^= 0x01;
    writeFileSync(join(productDir, 'assets/hero.webp'), mutated);
    writeAssetManifest(mutated);
    compression.inPlaceProofs['assets/hero.webp'].bytes = mutated.length;
    compression.inPlaceProofs['assets/hero.webp'].sha256 = byteDigest(mutated);
    const fakeReport = structuredClone(compression.pReport);
    fakeReport.images[0].bytes = mutated.length;
    fakeReport.images[0].sha256 = byteDigest(mutated);
    compression.pReport = fakeReport;
    compression.pVersion = sha256Hex(fakeReport);
  });
  assert.throws(() => inspectRound(inPlaceFlipForgedP.roundDir), /禁止 manifest 自证.*必须重新验收/);
  assert.throws(() => inspectRound(inPlaceFlipForgedP.roundDir, inPlaceFlipForgedP.pOptions), /压缩凭证与外部已验 P 报告不符.*必须重新验收/);
  assert.throws(() => verifyDeployRound(inPlaceFlipForgedP.roundDir, inPlaceFlipForgedP.manifestSha256, inPlaceFlipForgedP.pOptions), /压缩凭证与外部已验 P 报告不符.*必须重新验收/);
  assert.throws(() => deploymentPlan(makeDeployPlanArgs(root, 'flipforgedp', inPlaceFlipForgedP.roundDir, inPlaceFlipForgedP.manifestSha256, inPlaceFlipForgedP.binding.project, inPlaceFlipForgedP.pOptions)), /压缩凭证与外部已验 P 报告不符.*必须重新验收/);
  assert.throws(() => inspectRound(inPlaceFlipForgedP.roundDir, { pRecord: inPlaceFlipForgedP.pOptions.pRecord }), /同时提供外部 --p-record 与已验 SHA-256 --p-version.*必须重新验收/);
  const forgedManifestObj = JSON.parse(readFileSync(join(inPlaceFlipForgedP.roundDir, SITE_MANIFEST), 'utf8'));
  // 任何企图通过伪造 options 字段（requireExternalP:false / pinnedPVersion / 内存 pReport）绕过磁盘外部 P 核验均硬拦
  assert.throws(() => inspectRound(inPlaceFlipForgedP.roundDir, { requireExternalP: false }), /禁止 manifest 自证.*必须重新验收/);
  assert.throws(() => inspectRound(inPlaceFlipForgedP.roundDir, { pinnedPVersion: forgedManifestObj.compression.pVersion }), /禁止 manifest 自证.*必须重新验收/);
  assert.throws(
    () => inspectRound(inPlaceFlipForgedP.roundDir, {
      pReport: forgedManifestObj.compression.pReport,
      pVersion: forgedManifestObj.compression.pVersion,
    }),
    /禁止 manifest 自证.*必须重新验收/,
  );
  assert.throws(
    () => verifyDeployRound(inPlaceFlipForgedP.roundDir, inPlaceFlipForgedP.manifestSha256, {
      pReport: forgedManifestObj.compression.pReport,
      pVersion: forgedManifestObj.compression.pVersion,
    }),
    /禁止 manifest 自证.*必须重新验收/,
  );
  assert.throws(
    () => deploymentPlan(makeDeployPlanArgs(root, 'flipforgedp-mem', inPlaceFlipForgedP.roundDir, inPlaceFlipForgedP.manifestSha256, inPlaceFlipForgedP.binding.project, {
      pReport: forgedManifestObj.compression.pReport,
      pVersion: forgedManifestObj.compression.pVersion,
    })),
    /禁止 manifest 自证.*必须重新验收/,
  );
  const plantedPDir = join(inPlaceFlipForgedP.roundDir, 'planted-p');
  mkdirSync(plantedPDir, { recursive: true });
  writeFileSync(join(plantedPDir, P_REPORT), JSON.stringify({ ...forgedManifestObj.compression.pReport, subsetText: 'A', version: forgedManifestObj.compression.pVersion }));
  assert.throws(() => inspectRound(inPlaceFlipForgedP.roundDir, { pRecord: plantedPDir, pVersion: forgedManifestObj.compression.pVersion }), /新增未登记|不得与部署轮次目录嵌套/);
  rmSync(plantedPDir, { recursive: true, force: true });
  const parentPFile = join(dirname(inPlaceFlipForgedP.roundDir), P_REPORT);
  writeFileSync(parentPFile, JSON.stringify({ ...forgedManifestObj.compression.pReport, subsetText: 'A', version: forgedManifestObj.compression.pVersion }));
  assert.throws(() => inspectRound(inPlaceFlipForgedP.roundDir, { pRecord: dirname(inPlaceFlipForgedP.roundDir), pVersion: forgedManifestObj.compression.pVersion }), /不得与部署轮次目录嵌套或重叠.*必须重新验收/);
  rmSync(parentPFile, { force: true });
});

test('SC2 压缩轮次白名单闭合硬门（纯 Node）：字体 .pack.woff2 替换、P kept 图伪造原地压缩、assets/manifest.json 内容改写、重命名图替换与非成品越界全硬阻断', (context) => {
  const root = fixtureRoot(context, 'xdsite-whitelist-node-');
  const buildFullSyntheticRound = (name, mutate) => {
    const roundDir = join(root, name, 'xdsite-deploy.r1');
    const productDir = join(roundDir, 'assets', 'product');
    mkdirSync(join(productDir, 'assets/fonts'), { recursive: true });
    mkdirSync(join(productDir, 'css'), { recursive: true });

    const origHeroPng = Buffer.alloc(128, 0x21);
    const compressedHeroWebp = makeValidWebpBuffer(24, 0x41);
    const origBgWebp = makeValidWebpBuffer(80, 0x31);
    const compressedBgWebp = makeValidWebpBuffer(28, 0x42);
    const keptTinyWebp = makeValidWebpBuffer(36, 0x51);
    const origFontTtf = Buffer.alloc(160, 0x61);
    const compressedFontWoff2 = makeValidWoff2Buffer(64, 0x71);

    const origHtml = Buffer.from('<!doctype html><html><head><link rel="stylesheet" href="css/styles.css"></head><body><img src="assets/hero.png"><img src="assets/bg.webp"><img src="assets/tiny.webp"></body></html>\n');
    const compressedHtml = Buffer.from('<!doctype html><html><head><link rel="stylesheet" href="css/styles.css"></head><body><img src="assets/hero.webp"><img src="assets/bg.webp"><img src="assets/tiny.webp"></body></html>\n');
    const origCss = Buffer.from("@font-face{font-family:'Demo';src:url(../assets/fonts/demo.ttf)}body{margin:0}\n");
    const compressedCss = Buffer.from("@font-face{font-family:'Demo';src:url(../assets/fonts/demo.pack.woff2)}body{margin:0}\n");

    const origAssetManifestBody = {
      schema: 'onepage-c-assets/v1',
      baseLanguage: 'cn',
      assets: [
        { path: 'assets/hero.png', bytes: origHeroPng.length, sha256: byteDigest(origHeroPng), format: 'png' },
        { path: 'assets/bg.webp', bytes: origBgWebp.length, sha256: byteDigest(origBgWebp), format: 'webp' },
        { path: 'assets/tiny.webp', bytes: keptTinyWebp.length, sha256: byteDigest(keptTinyWebp), format: 'webp' },
      ],
      fonts: [
        { path: 'assets/fonts/demo.ttf', bytes: origFontTtf.length, sha256: byteDigest(origFontTtf), format: 'ttf' },
      ],
    };
    const origAssetManifestBytes = Buffer.from(
      JSON.stringify({ ...origAssetManifestBody, version: sha256Hex(origAssetManifestBody) }),
      'utf8',
    );
    // 精确复现 p-compress.mjs:196-233 的 assets/manifest.json 产物（文本替换后再按 renameOf 更新 from===to 项）
    const compressedAssetManifestBody = {
      schema: 'onepage-c-assets/v1',
      baseLanguage: 'cn',
      assets: [
        { path: 'assets/hero.webp', bytes: origHeroPng.length, sha256: byteDigest(origHeroPng), format: 'png' },
        { path: 'assets/bg.webp', bytes: compressedBgWebp.length, sha256: byteDigest(compressedBgWebp), format: 'webp', pCompressed: true },
        { path: 'assets/tiny.webp', bytes: keptTinyWebp.length, sha256: byteDigest(keptTinyWebp), format: 'webp' },
      ],
      fonts: [
        { path: 'assets/fonts/demo.pack.woff2', bytes: origFontTtf.length, sha256: byteDigest(origFontTtf), format: 'ttf' },
      ],
      pCompressed: { quality: 70, budgetBytes: 15_000_000 },
    };
    const compressedAssetManifestBytes = Buffer.from(
      JSON.stringify({ ...compressedAssetManifestBody, version: sha256Hex(compressedAssetManifestBody) }),
      'utf8',
    );

    writeFileSync(join(productDir, 'cn.html'), compressedHtml);
    writeFileSync(join(productDir, 'css/styles.css'), compressedCss);
    writeFileSync(join(productDir, 'assets/hero.webp'), compressedHeroWebp);
    writeFileSync(join(productDir, 'assets/bg.webp'), compressedBgWebp);
    writeFileSync(join(productDir, 'assets/tiny.webp'), keptTinyWebp);
    writeFileSync(join(productDir, 'assets/fonts/demo.pack.woff2'), compressedFontWoff2);
    writeFileSync(join(productDir, 'assets/manifest.json'), compressedAssetManifestBytes);

    const binding = {
      project: 'demo:1:2',
      languages: ['cn'],
      files: {
        'page/cn.html': { bytes: origHtml.length, sha256: byteDigest(origHtml) },
        'page/css/styles.css': { bytes: origCss.length, sha256: byteDigest(origCss) },
        'page/assets/hero.png': { bytes: origHeroPng.length, sha256: byteDigest(origHeroPng) },
        'page/assets/bg.webp': { bytes: origBgWebp.length, sha256: byteDigest(origBgWebp) },
        'page/assets/tiny.webp': { bytes: keptTinyWebp.length, sha256: byteDigest(keptTinyWebp) },
        'page/assets/fonts/demo.ttf': { bytes: origFontTtf.length, sha256: byteDigest(origFontTtf) },
        'page/assets/manifest.json': { bytes: origAssetManifestBytes.length, sha256: byteDigest(origAssetManifestBytes) },
      },
    };
    const fingerprint = sha256Hex(binding);
    const shell = previewShellFiles({ entry: 'cn.html', fingerprint, siteRound: 1 }, []);
    mkdirSync(join(roundDir, 'assets/qa-preview'), { recursive: true });
    for (const [fileName, bytes] of shell) writeFileSync(join(roundDir, 'assets/qa-preview', fileName), bytes);
    writeFileSync(join(roundDir, 'worker-template.js'), renderWorkerTemplate(shell.keys()));

    const mapping = {
      'assets/hero.png': 'assets/hero.webp',
      'assets/bg.webp': 'assets/bg.webp',
      'assets/fonts/demo.ttf': 'assets/fonts/demo.pack.woff2',
    };
    const { pReport, pVersion, parameters } = makeSyntheticPReport({
      bindingFiles: binding.files,
      images: [
        { path: 'assets/hero.webp', from: 'assets/hero.png', action: 'compressed', bytesBefore: origHeroPng.length, bytes: compressedHeroWebp.length, sha256: byteDigest(compressedHeroWebp) },
        { path: 'assets/bg.webp', from: 'assets/bg.webp', action: 'compressed', bytesBefore: origBgWebp.length, bytes: compressedBgWebp.length, sha256: byteDigest(compressedBgWebp) },
        { path: 'assets/tiny.webp', action: 'kept', bytesBefore: keptTinyWebp.length },
      ],
      fonts: [
        { path: 'assets/fonts/demo.pack.woff2', from: 'assets/fonts/demo.ttf', bytes: compressedFontWoff2.length, sha256: byteDigest(compressedFontWoff2) },
      ],
      mapping,
    });
    const pOptions = writeExternalPReport(join(root, name), pReport, pVersion);
    const compression = {
      pVersion,
      pReport,
      estimateBytes: 10000,
      budgetBytes: 15_000_000,
      actualBytes: 0,
      mapping: { ...mapping },
      inPlaceProofs: {
        'assets/bg.webp': {
          bytesBefore: origBgWebp.length,
          sha256Before: byteDigest(origBgWebp),
          bytes: compressedBgWebp.length,
          sha256: byteDigest(compressedBgWebp),
        },
      },
      assetManifestSource: origAssetManifestBytes.toString('utf8'),
      parameters,
    };

    const state = { roundDir, productDir, binding, compression, keptTinyWebp, origAssetManifestBytes, compressedAssetManifestBody };
    mutate?.(state);

    const productSnapshot = snapshotDeliveryFiles(productDir).files;
    state.compression.actualBytes = Object.values(productSnapshot).reduce((sum, entry) => sum + entry.bytes, 0);
    const files = snapshotDeliveryFiles(roundDir).files;
    const manifest = {
      schema: 'onepage-xdsite-preview/v1',
      round: 1,
      binding: state.binding,
      fingerprint: sha256Hex(state.binding),
      compression: state.compression,
      files,
    };
    const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
    writeFileSync(join(roundDir, SITE_MANIFEST), manifestBytes);
    return { roundDir, manifestSha256: byteDigest(manifestBytes), pVersion, pOptions, binding: state.binding };
  };

  // 正例：含重命名图片 + 原地图片 + kept 图片 + 子集字体 + assets/manifest.json + QA 壳 + worker 全类别闭环通过（必须外传 P 凭证）
  const ok = buildFullSyntheticRound('ok');
  assert.throws(() => inspectRound(ok.roundDir), /禁止 manifest 自证.*必须重新验收/);
  assert.throws(() => verifyDeployRound(ok.roundDir, ok.manifestSha256), /禁止 manifest 自证.*必须重新验收/);
  assert.throws(() => deploymentPlan(makeDeployPlanArgs(root, 'full-ok-nop', ok.roundDir, ok.manifestSha256, ok.binding.project)), /禁止 manifest 自证.*必须重新验收/);
  assert.equal(inspectRound(ok.roundDir, ok.pOptions).manifestSha256, ok.manifestSha256);
  assert.equal(verifyDeployRound(ok.roundDir, ok.manifestSha256, ok.pOptions).manifestSha256, ok.manifestSha256);
  assert.equal(deploymentPlan(makeDeployPlanArgs(root, 'full-ok', ok.roundDir, ok.manifestSha256, ok.binding.project, ok.pOptions)).status, 'plan-only');

  // 反例 1a（R2 缺陷 1）：把压缩字体 .pack.woff2 替换为任意垃圾字节并改自洽 manifest -> 容器校验硬拦
  const fontJunk = buildFullSyntheticRound('font-junk', ({ productDir }) => {
    writeFileSync(join(productDir, 'assets/fonts/demo.pack.woff2'), Buffer.from('TAMPERED-ARBITRARY-BYTES'));
  });
  assert.throws(() => inspectRound(fontJunk.roundDir, fontJunk.pOptions), /不是有效 WOFF2 容器.*必须重新验收/);
  assert.throws(() => verifyDeployRound(fontJunk.roundDir, fontJunk.manifestSha256, fontJunk.pOptions), /不是有效 WOFF2 容器.*必须重新验收/);

  // 反例 1b（R2 缺陷 1）：把压缩字体 .pack.woff2 替换为另一合法 WOFF2 容器并保持 pVersion 不变、改自洽 manifest -> P 报告字体 SHA-256 硬拦
  const fontSwapped = buildFullSyntheticRound('font-swapped-woff2', ({ productDir }) => {
    writeFileSync(join(productDir, 'assets/fonts/demo.pack.woff2'), makeValidWoff2Buffer(64, 0x99));
  });
  assert.throws(() => inspectRound(fontSwapped.roundDir, fontSwapped.pOptions), /压缩字体产物与 P 报告 SHA-256 不符.*demo\.pack\.woff2.*必须重新验收/);
  assert.throws(() => verifyDeployRound(fontSwapped.roundDir, fontSwapped.manifestSha256, fontSwapped.pOptions), /压缩字体产物与 P 报告 SHA-256 不符.*必须重新验收/);

  // 反例 2（R2 缺陷 2）：P 报告为 action:'kept' 的 assets/tiny.webp 伪造 mapping{webp:webp} + 自洽 inPlaceProofs + 更小合法 WEBP -> 硬拦
  const keptForged = buildFullSyntheticRound('kept-forged-inplace', ({ productDir, compression, keptTinyWebp }) => {
    const smallerWebp = makeValidWebpBuffer(16, 0x88);
    writeFileSync(join(productDir, 'assets/tiny.webp'), smallerWebp);
    compression.mapping['assets/tiny.webp'] = 'assets/tiny.webp';
    compression.inPlaceProofs['assets/tiny.webp'] = {
      bytesBefore: keptTinyWebp.length,
      sha256Before: byteDigest(keptTinyWebp),
      bytes: smallerWebp.length,
      sha256: byteDigest(smallerWebp),
    };
  });
  assert.throws(() => inspectRound(keptForged.roundDir, keptForged.pOptions), /P 报告标记为 kept 的图片不得伪造原地压缩映射.*assets\/tiny\.webp.*必须重新验收/);
  assert.throws(() => verifyDeployRound(keptForged.roundDir, keptForged.manifestSha256, keptForged.pOptions), /kept.*必须重新验收/);

  // 反例 3a（R2 缺陷 3）：改写 assets/manifest.json 字段（注入任意字段 / 改 baseLanguage）并重算 version + 自洽 manifest -> 确定性重建硬拦
  const assetManifestInjected = buildFullSyntheticRound('asset-manifest-injected', ({ productDir, compressedAssetManifestBody }) => {
    const injected = { ...compressedAssetManifestBody, baseLanguage: 'evil', injected: { pwn: true } };
    writeFileSync(join(productDir, 'assets/manifest.json'), JSON.stringify({ ...injected, version: sha256Hex(injected) }));
  });
  assert.throws(() => inspectRound(assetManifestInjected.roundDir, assetManifestInjected.pOptions), /assets\/manifest\.json 与确定性重建字节不符.*必须重新验收/);
  assert.throws(() => verifyDeployRound(assetManifestInjected.roundDir, assetManifestInjected.manifestSha256, assetManifestInjected.pOptions), /确定性重建字节不符.*必须重新验收/);

  // 反例 3b（R2 缺陷 3）：删除 assets/manifest.json 条目并重算 version + 自洽 manifest -> 硬拦
  const assetManifestDropped = buildFullSyntheticRound('asset-manifest-dropped', ({ productDir, compressedAssetManifestBody }) => {
    const dropped = { ...compressedAssetManifestBody, fonts: [] };
    writeFileSync(join(productDir, 'assets/manifest.json'), JSON.stringify({ ...dropped, version: sha256Hex(dropped) }));
  });
  assert.throws(() => inspectRound(assetManifestDropped.roundDir, assetManifestDropped.pOptions), /assets\/manifest\.json 与确定性重建字节不符.*必须重新验收/);

  // 反例 3c（R2 缺陷 3）：删掉 compression.assetManifestSource 试图跳过重建校验 -> 硬拦
  const assetManifestNoWitness = buildFullSyntheticRound('asset-manifest-no-witness', ({ compression }) => {
    delete compression.assetManifestSource;
  });
  assert.throws(() => inspectRound(assetManifestNoWitness.roundDir, assetManifestNoWitness.pOptions), /缺少原绑定素材清单见证.*必须重新验收/);

  // 反例 4：重命名压缩图片目标（.png -> .webp）被替换为另一合法更小 WEBP + 自洽 manifest（保持 pVersion）-> P 报告图片 SHA-256 硬拦
  const pngTargetSwapped = buildFullSyntheticRound('png-target-swapped', ({ productDir }) => {
    writeFileSync(join(productDir, 'assets/hero.webp'), makeValidWebpBuffer(20, 0x9a));
  });
  assert.throws(() => inspectRound(pngTargetSwapped.roundDir, pngTargetSwapped.pOptions), /压缩图片产物与 P 报告 SHA-256 不符.*assets\/hero\.webp.*必须重新验收/);

  // 反例 5：篡改 pReport（不改 pVersion）或篡改 compression.parameters.quality -> 硬拦
  const tamperedPReport = buildFullSyntheticRound('tampered-p-report', ({ compression }) => {
    compression.pReport = structuredClone(compression.pReport);
    compression.pReport.fonts[0].sha256 = 'f'.repeat(64);
  });
  assert.throws(() => inspectRound(tamperedPReport.roundDir, tamperedPReport.pOptions), /内嵌 P 报告摘要与 pVersion 不符.*必须重新验收/);

  const tamperedQuality = buildFullSyntheticRound('tampered-quality', ({ compression }) => {
    compression.parameters = { ...compression.parameters, quality: 95 };
  });
  assert.throws(() => inspectRound(tamperedQuality.roundDir, tamperedQuality.pOptions), /压缩轮次参数与已验 P 报告不一致.*必须重新验收/);

  // 反例 6：非成品文件白名单闭合 —— 顶层越界文件 / 篡改 worker-template.js / 篡改 assets/qa-preview/index.html（同步改自洽 manifest.files）-> 全硬拦
  const rogueTopLevel = buildFullSyntheticRound('rogue-top-level', ({ roundDir }) => {
    writeFileSync(join(roundDir, 'rogue.html'), '<html>sneak</html>');
  });
  assert.throws(() => inspectRound(rogueTopLevel.roundDir, rogueTopLevel.pOptions), /白名单目录之外的未授权文件.*rogue\.html.*必须重新验收/);

  const tamperedWorker = buildFullSyntheticRound('tampered-worker', ({ roundDir }) => {
    flipLastByte(join(roundDir, 'worker-template.js'));
  });
  assert.throws(() => inspectRound(tamperedWorker.roundDir, tamperedWorker.pOptions), /worker-template\.js 与确定性模板字节不符.*必须重新验收/);

  const tamperedQaShell = buildFullSyntheticRound('tampered-qa-shell', ({ roundDir }) => {
    flipLastByte(join(roundDir, 'assets/qa-preview/index.html'));
  });
  assert.throws(() => inspectRound(tamperedQaShell.roundDir, tamperedQaShell.pOptions), /QA 预览壳文件与确定性模板字节不符.*index\.html.*必须重新验收/);
});

function hasCompressPythonEnv() {
  try {
    const py = pillowPython();
    execFileSync(py, ['-c', 'import brotli, fontTools; from PIL import Image'], { stdio: 'pipe' });
    return py;
  } catch {
    return null;
  }
}

test('SC2 压缩轮次白名单闭合端到端：真实 P 压缩（原地 WebP / kept 图 / WOFF2 字体 / assets-manifest）+ buildPreviewSite + approveXdsite 正反例闭环', async (context) => {
  const py = hasCompressPythonEnv();
  if (!py) {
    context.skip('需要 Python + Pillow + fontTools + brotli');
    return;
  }
  const root = fixtureRoot(context, 'xdsite-whitelist-e2e-');

  // 生成高细节噪点 PNG（经 C1 转 q90 WebP 后，P q70 原地重压必然缩小）+ 极小纯色 PNG（经 C1 转无损极小 WebP 后，P 必然判 action:'kept'）+ 真实 TTF 字体
  const fontDir = join(root, 'font-src');
  mkdirSync(fontDir, { recursive: true });
  const fontFile = join(fontDir, 'PTestSans-Regular.ttf');
  const noisyPngFile = join(root, 'noisy.png');
  const tinyPngFile = join(root, 'tiny.png');
  execFileSync(py, ['-c', `
import math, os, sys
from PIL import Image
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen

img = Image.new('RGB', (400, 300))
img.putdata([
    (
        int(128 + 110 * math.sin(x / 6.0) * math.cos(y / 7.0)),
        int(128 + 110 * math.cos((x + y) / 9.0)),
        int(128 + 110 * math.sin((x - y) / 5.0)),
    )
    for y in range(300) for x in range(400)
])
img.save(sys.argv[1], 'PNG')

tiny = Image.new('RGBA', (400, 300), (255, 0, 0, 128))
tiny.save(sys.argv[2], 'PNG')

fb = FontBuilder(1000, isTTF=True)
glyphs = ['.notdef'] + ['u%04X' % c for c in range(0x20, 0x7F)] + ['u7532', 'u4E59', 'u6D4B', 'u8BD5']
fb.setupGlyphOrder(glyphs)
cmap = {**{c: 'u%04X' % c for c in range(0x20, 0x7F)}, 0x7532: 'u7532', 0x4E59: 'u4E59', 0x6D4B: 'u6D4B', 0x8BD5: 'u8BD5'}
pen = TTGlyphPen(None)
pen.moveTo((100, 100)); pen.lineTo((400, 100)); pen.lineTo((400, 400)); pen.lineTo((100, 400)); pen.closePath()
g = pen.glyph()
fb.setupGlyf({name: g for name in glyphs})
fb.setupCharacterMap(cmap)
fb.setupHorizontalMetrics({name: (600, 0) for name in glyphs})
fb.setupHorizontalHeader(ascent=800, descent=-200)
fb.setupOS2(usWeightClass=400)
fb.setupNameTable({'familyName': 'PTest Sans', 'styleName': 'Regular'})
fb.setupPost()
fb.setupMaxp()
fb.save(sys.argv[3])
`, noisyPngFile, tinyPngFile, fontFile], { stdio: 'pipe' });
  const noisyPngBytes = readFileSync(noisyPngFile);
  const tinyPngBytes = readFileSync(tinyPngFile);

  const node = (id, name, x, y, width, height, children = [], extra = {}) => ({
    id,
    name,
    type: 'FRAME',
    children,
    absoluteBoundingBox: { x, y, width, height },
    ...extra,
  });
  const noisyImg = node('20:3', 'img/主图', 100, 100, 400, 300, [], { type: 'RECTANGLE', fills: [{ type: 'IMAGE', imageRef: 'img-noisy' }] });
  const tinyImg = node('20:4', 'img/微标', 600, 100, 400, 300, [], { type: 'RECTANGLE', fills: [{ type: 'IMAGE', imageRef: 'img-tiny' }] });
  const titleText = node('20:5', '标题', 100, 400, 400, 60, [], {
    type: 'TEXT',
    characters: '测试甲乙 Title A',
    style: { fontFamily: 'PTest Sans', fontWeight: 400, fontSize: 32, lineHeightPx: 40 },
    fills: [{ type: 'SOLID', color: { r: 0.1, g: 0.1, b: 0.1 } }],
  });
  const first = node('20:2', 'sec/1-首页', 0, 0, 3840, 2160, [noisyImg, tinyImg, titleText]);
  const document = { id: '2:2', name: 'Compressed E2E', type: 'CANVAS', children: [node('20:1', 'cn_pc', 0, 0, 3840, 2160, [first])] };
  const fetchImpl = async (address) => {
    const url = new URL(address);
    if (url.hostname === 'e2e-p.fixture' && url.pathname === '/noisy.png') return new Response(noisyPngBytes);
    if (url.hostname === 'e2e-p.fixture' && url.pathname === '/tiny.png') return new Response(tinyPngBytes);
    if (url.pathname.endsWith('/nodes')) return Response.json({ version: '1', nodes: { '2:2': { document } } });
    return Response.json({ images: { [noisyImg.id]: 'https://e2e-p.fixture/noisy.png', [tinyImg.id]: 'https://e2e-p.fixture/tiny.png' } });
  };

  const scope = {
    url: 'https://www.figma.com/design/S2PTEST/fixture?node-id=2-2',
    languages: 'cn',
    baseLanguage: 'cn',
    platform: 'pc',
    runRoot: join(root, 'producer'),
    tokenValue: 's2p-fixture-token',
    fetchImpl,
  };
  const draft = await runAScope(scope);
  assert.equal(draft.ok, true, JSON.stringify(draft));
  const bArgs = { ...scope, runDir: draft.runDir };
  assert.equal((await runAScope({ ...bArgs, shownFp: draft.fingerprintPrefix, confirmQuote: '合成确认', confirmSource: 'test' })).ok, true);
  assert.equal((await runBExtract(bArgs)).ok, true);
  const fontDiscovery = { directories: [fontDir], libraryDir: join(root, 'font-library') };
  const b2Draft = await runBSupplement({ ...bArgs, fontDiscovery });
  const fontCard = b2Draft.questions.find((item) => item.type === 'font-candidates');
  assert.ok(fontCard?.options?.length, JSON.stringify(b2Draft));
  const answersPath = join(root, 'b2-answers.json');
  writeFileSync(answersPath, JSON.stringify([{
    id: fontCard.id,
    fingerprint: fontCard.fingerprint,
    value: { confirmed: [{ id: fontCard.options[0].id, license: 'SIL Open Font License 1.1', evidence: '合成测试许可' }] },
  }]));
  const b2 = await runBAnswer({
    ...bArgs,
    fontDiscovery,
    answers: answersPath,
    confirmSource: 'user-explicit',
    confirmQuote: '合成确认',
    confirmedAt: '2026-12-18T00:00:00.000Z',
  });
  assert.equal(b2.result, 'pass', JSON.stringify(b2));
  const b3 = runBHandoff({ runDir: bArgs.runDir, b2Version: JSON.parse(readFileSync(b2.supplementPath, 'utf8')).version, fontDiscovery });
  assert.equal(b3.ok, true, JSON.stringify(b3));

  const upstream = { pack: b3.pack, expectVersion: b3.version, scopeVersion: b3.scopeVersion, consumerContract: HANDOFF_CONSUMER };
  const c1 = await runCAssets({ ...upstream, runDir: join(root, 'c1'), fetchImpl, tokenValue: scope.tokenValue, python: py });
  assert.equal(c1.ok, true, JSON.stringify(c1));
  const c2 = runCGenerate({ ...upstream, runDir: join(root, 'c2'), assetsPack: c1.pack, assetsVersion: c1.version, assetsSha256: c1.manifestSha256 });
  assert.equal(c2.ok, true, JSON.stringify(c2));

  // 合成同构 C3 证据包并签发 D
  const meta = JSON.parse(readFileSync(join(c2.pack, 'c2-build-meta.json'), 'utf8'));
  const screenNode = meta.nodes.find((row) => row.role === 'sec');
  const targetNodes = meta.nodes.filter((row) => row.role !== 'sec');
  const c3Dir = join(root, 'c3-evidence');
  mkdirSync(c3Dir, { recursive: true });
  const viewport = { width: 1200, height: 675 };
  const fullPng = makeSolidPng(viewport.width, viewport.height);
  for (const [name, bytes] of Object.entries({
    'reference-full.png': fullPng,
    'actual-full.png': fullPng,
    'diff-full.png': fullPng,
  })) writeFileSync(join(c3Dir, name), bytes);
  const engine = { name: 'pixelmatch', version: '6.0.0' };
  const pxBinding = '8'.repeat(64);
  const mkPixel = (domId, reg, pngBytes, artifacts) => {
    const sha = byteDigest(pngBytes);
    const fingerprint = byteDigest(Buffer.from(JSON.stringify({
      engine, parameters, binding: pxBinding, viewport, region: reg, referenceSha256: sha, screenshotSha256: sha, textMasks: [],
    })));
    return {
      screenId: screenNode.domId, caseId: 'default', domId, status: 'pass', fingerprint, engine, parameters, binding: pxBinding,
      viewport, region: reg, referenceSha256: sha, screenshotSha256: sha, textMasks: [], effectivePixels: 1000, differingPixels: 0, artifacts,
    };
  };
  const pixelFileNames = ['reference-full.png', 'actual-full.png', 'diff-full.png'];
  const localPixels = targetNodes.filter((child) => child.role !== 'text').map((child, idx) => {
    const reg = targetRegion(meta, screenNode, child, viewport).region;
    const pngBytes = makeSolidPng(reg[2], reg[3]);
    const refName = `reference-local-${idx}.png`;
    const actName = `actual-local-${idx}.png`;
    const diffName = `diff-local-${idx}.png`;
    writeFileSync(join(c3Dir, refName), pngBytes);
    writeFileSync(join(c3Dir, actName), pngBytes);
    writeFileSync(join(c3Dir, diffName), pngBytes);
    pixelFileNames.push(refName, actName, diffName);
    return mkPixel(child.domId, reg, pngBytes, { reference: refName, actual: actName, diff: diffName });
  });
  const obligationsBytes = readFileSync(join(b3.pack, 'production/obligations.json'));
  writeFileSync(join(c3Dir, 'obligations.json'), obligationsBytes);
  const { config: staticConfig } = auditStatic(c2.pack, meta);
  const baseFindings = [
    ...CHECKS.map((check) => ({ id: `${check}:coverage`, check, target: 'coverage', status: 'pass', detail: {} })),
    { id: 'D02:handoff-binding', check: 'D02', target: 'handoff', status: 'pass', detail: {} },
  ];
  const obligationProof = auditObligations(obligationsBytes, meta, staticConfig, baseFindings);
  const findings = [
    ...baseFindings,
    ...obligationProof.map((row) => ({
      id: 'D13:obligation:' + row.id,
      check: 'D13',
      target: 'obligation:' + row.id,
      status: row.status,
      detail: row.status === 'n_a' ? '单屏无需分屏可见切换' : row,
    })),
  ];
  const logBytes = Buffer.from(JSON.stringify({ environment: { chromium: 'synthetic' }, findings: [baseFindings[0]] }));
  writeFileSync(join(c3Dir, 'browser-log.json'), logBytes);
  const evidenceMap = {};
  for (const rel of ['browser-log.json', 'obligations.json', ...pixelFileNames]) {
    const bytes = readFileSync(join(c3Dir, rel));
    evidenceMap[rel] = { bytes: bytes.length, sha256: byteDigest(bytes) };
  }
  const reportBody = {
    schema: 'onepage-c-single-page/v1',
    status: 'pass',
    notRun: [],
    round: 0,
    pageVersion: c2.version,
    scopeVersion: b3.scopeVersion,
    files: meta.files,
    findings,
    obligations: { source: 'obligations.json', proof: obligationProof },
    pagingSamples: [],
    coverage: summarizeChecks(findings),
    evidence: evidenceMap,
    pixels: [
      mkPixel(screenNode.domId, null, fullPng, { reference: 'reference-full.png', actual: 'actual-full.png', diff: 'diff-full.png' }),
      ...localPixels,
    ],
  };
  const checkVersion = sha256Hex(reportBody);
  const reportBytes = Buffer.from(JSON.stringify({ ...reportBody, version: checkVersion }));
  writeFileSync(join(c3Dir, REPORT), reportBytes);
  const c3RecordPath = join(c3Dir, 'stage-record.json');
  writeFileSync(
    c3RecordPath,
    JSON.stringify(
      buildStageRecord({
        stage: 'C',
        round: 1,
        inputs: inputBinding(meta),
        result: 'pass',
        output: { kind: SINGLE_PAGE, version: checkVersion, path: REPORT, digest: byteDigest(reportBytes) },
      }),
      null,
      2,
    ) + '\n',
  );

  const acceptOpts = { check: c3RecordPath, checkVersion, pagePack: c2.pack, pageVersion: c2.version, scopeVersion: b3.scopeVersion };
  const inspectedD = inspectAcceptance(acceptOpts);
  const dConfirmDir = join(root, 'confirm');
  mkdirSync(dConfirmDir, { recursive: true });
  const dConfirmPath = join(dConfirmDir, 'd-confirm.json');
  const dConfirmBytes = Buffer.from(JSON.stringify({
    schema: 'onepage-d-dialogue-confirmation/v1',
    basis: reviewReply('D', inspectedD.fingerprint),
    designer: '合成验收',
    fingerprint: inspectedD.fingerprint,
  }));
  writeFileSync(dConfirmPath, dConfirmBytes);
  const dOutDir = join(root, 'd-out');
  mkdirSync(dOutDir, { recursive: true });
  const dApproved = approve({
    ...acceptOpts,
    confirmation: dConfirmPath,
    confirmationSha256: byteDigest(dConfirmBytes),
    output: join(dOutDir, 'd-approved'),
  });
  assert.equal(dApproved.status, 'pass');

  // 真实运行 P 压缩：验证产出包含原地压缩 webp + kept webp + 子集 woff2 字体
  const translationsPath = join(root, 'translations.json');
  writeFileSync(translationsPath, JSON.stringify({
    targetLanguages: ['cn'],
    matched: { cn: { title: '测试甲乙 Title A' } },
    pending: {},
  }));
  const pRes = runPCompress({
    approval: dApproved.record,
    approvalVersion: dApproved.version,
    ...acceptOpts,
    translations: translationsPath,
    output: join(root, 'p-copy'),
    evidence: join(root, 'p-evidence'),
    python: py,
  });
  assert.equal(pRes.status, 'pass', JSON.stringify(pRes));
  const pReportDisk = JSON.parse(readFileSync(join(pRes.evidenceDir, P_REPORT), 'utf8'));
  const compressedInPlace = pReportDisk.images.find((row) => row.action === 'compressed' && row.from === row.path);
  const keptImg = pReportDisk.images.find((row) => row.action === 'kept' && !row.path.startsWith('assets/retained/'));
  const packedFont = pReportDisk.fonts[0];
  assert.ok(compressedInPlace, 'P 报告必须包含至少 1 张原地压缩 webp：' + JSON.stringify(pReportDisk.images));
  assert.ok(keptImg, 'P 报告必须包含至少 1 张 action=kept 图片：' + JSON.stringify(pReportDisk.images));
  assert.ok(packedFont && packedFont.path.endsWith('.pack.woff2'), 'P 报告必须包含压缩字体：' + JSON.stringify(pReportDisk.fonts));

  // 真实运行 buildPreviewSite（带 P 压缩） -> inspectRound -> verifyDeployRound -> deploymentPlan -> approveXdsite -> checkXdsiteApproved
  const baseSiteInputs = {
    approval: dApproved.record,
    approvalVersion: dApproved.version,
    ...acceptOpts,
    handoffPack: b3.pack,
    handoffVersion: b3.version,
    consumerContract: HANDOFF_CONSUMER,
    assetsPack: c1.pack,
    assetsVersion: c1.version,
    assetsSha256: c1.manifestSha256,
    python: py,
  };
  const pSiteInputs = { ...baseSiteInputs, pRecord: pRes.stagePath, pVersion: pRes.version };
  const xdsiteOut = join(root, 'xdsite-out');
  mkdirSync(xdsiteOut);
  const built = buildPreviewSite({ ...pSiteInputs, output: xdsiteOut });
  const roundInfo = inspectRound(built.roundDir, { pRecord: pRes.stagePath, pVersion: pRes.version });
  assert.equal(roundInfo.manifestSha256, built.manifestSha256);

  const makeApproveBundle = (roundDir, manifestSha256, tag, siteOpts = pSiteInputs) => {
    const evDir = join(root, 'ev-' + tag);
    mkdirSync(evDir, { recursive: true });
    const writeEv = (name, value, fileStem = name) => {
      const p = join(evDir, `${fileStem}.json`);
      const b = Buffer.from(JSON.stringify(value), 'utf8');
      writeFileSync(p, b);
      return { [name]: p, [name + 'Sha256']: byteDigest(b) };
    };
    const manifestObj = JSON.parse(readFileSync(join(roundDir, SITE_MANIFEST), 'utf8'));
    const target = {
      siteId: 'site-p-e2e',
      slug: 'p-e2e-preview',
      url: 'https://p-e2e-preview.workers.xd.team/',
      project: manifestObj.binding.project,
      exposure: 'internal',
      accessMode: 'org',
      acl: [],
    };
    const live = { schema: 'onepage-xdsite-plugin-readback/v1', ...target, deploymentId: 'dep-0' };
    const consent = {
      schema: 'onepage-xdsite-deploy-confirmation/v1',
      target,
      manifestSha256,
      previousDeploymentId: 'dep-0',
      basis: '压缩轮次 E2E 部署确认',
    };
    const deployConsentEv = writeEv('confirmation', consent, 'deploy-confirmation');
    const deployArgs = {
      roundDir,
      manifestSha256,
      ...(siteOpts.pRecord ? { pRecord: siteOpts.pRecord, pVersion: siteOpts.pVersion } : {}),
      ...writeEv('target', { schema: 'onepage-xdsite-project-target/v1', ...target }),
      ...writeEv('live', live),
      ...deployConsentEv,
    };
    const previewUrl = new URL('/qa-preview/?v=' + manifestSha256.slice(0, 12), target.url).href;
    const receipt = {
      schema: 'onepage-xdsite-plugin-receipt/v1',
      ok: true,
      target,
      previousDeploymentId: 'dep-0',
      manifestSha256,
      verifiedFiles: manifestObj.files,
      previewUrl,
      result: {
        status: 'succeeded',
        site: { slug: target.slug },
        target: { url: target.url },
        deployment: { status: 'succeeded', id: 'dep-1', siteId: target.siteId, buildRevision: manifestSha256 },
      },
    };
    const receiptEv = writeEv('receipt', receipt);
    const dialogueEv = writeEv('confirmation', {
      schema: 'onepage-xdsite-stakeholder-dialogue/v1',
      stakeholder: '合成需求方',
      basis: '压缩轮次 E2E 终审',
      fingerprint: manifestObj.fingerprint,
      manifestSha256,
      receiptSha256: receiptEv.receiptSha256,
      previewUrl,
    }, 'stakeholder-confirmation');
    return {
      deployArgs,
      approveArgs: {
        ...siteOpts,
        ...deployArgs,
        deployConfirmation: deployConsentEv.confirmation,
        deployConfirmationSha256: deployConsentEv.confirmationSha256,
        ...receiptEv,
        ...dialogueEv,
        output: join(root, 'approved-' + tag),
      },
    };
  };

  // 正例：完整走通 deploymentPlan -> approveXdsite -> checkXdsiteApproved（含带/不带 roundDir 与 pRecord）
  const okBundle = makeApproveBundle(built.roundDir, built.manifestSha256, 'ok');
  assert.equal(deploymentPlan(okBundle.deployArgs).status, 'plan-only');
  const approved = approveXdsite(okBundle.approveArgs);
  assert.equal(approved.status, 'pass');
  assert.equal(
    checkXdsiteApproved(approved.record, { ...pSiteInputs, roundDir: built.roundDir, expectedStage: 'xdsite', expectedOutputVersion: approved.version }).ok,
    true,
  );
  // G 阶段不传 roundDir / pRecord 时，checkXdsiteApproved 仍可基于归档清单完整核验通过
  assert.equal(
    checkXdsiteApproved(approved.record, { ...baseSiteInputs, expectedStage: 'xdsite', expectedOutputVersion: approved.version }).ok,
    true,
  );

  // 反例：对压缩轮次调用 inspectRound / verifyDeployRound / deploymentPlan / approveXdsite 但省略外部 --p-record / --p-version -> 全硬阻断（禁止 manifest 自证）
  const pOptsReal = { pRecord: pRes.stagePath, pVersion: pRes.version };
  const noPBundle = makeApproveBundle(built.roundDir, built.manifestSha256, 'no-p', baseSiteInputs);
  assert.throws(() => inspectRound(built.roundDir), /禁止 manifest 自证.*必须重新验收/);
  assert.throws(() => verifyDeployRound(built.roundDir, built.manifestSha256), /禁止 manifest 自证.*必须重新验收/);
  assert.throws(() => deploymentPlan(noPBundle.deployArgs), /禁止 manifest 自证.*必须重新验收/);
  assert.throws(() => approveXdsite(noPBundle.approveArgs), /禁止 manifest 自证.*必须重新验收/);

  // 辅助：克隆真实已发布轮次并执行自洽 manifest 篡改（保持 binding / fingerprint / pVersion 不变，除显式改写外）
  const tamperClone = (tag, mutate) => {
    const cloneParent = join(root, 'clone-' + tag);
    const cloneDir = join(cloneParent, 'xdsite-deploy.r1');
    mkdirSync(cloneParent, { recursive: true });
    cpSync(built.roundDir, cloneDir, { recursive: true });
    const manifestObj = JSON.parse(readFileSync(join(cloneDir, SITE_MANIFEST), 'utf8'));
    mutate(cloneDir, manifestObj);
    const productSnapshot = snapshotDeliveryFiles(join(cloneDir, 'assets/product')).files;
    manifestObj.compression.actualBytes = Object.values(productSnapshot).reduce((sum, entry) => sum + entry.bytes, 0);
    manifestObj.files = snapshotDeliveryFiles(cloneDir, { ignore: [SITE_MANIFEST] }).files;
    const manifestBytes = Buffer.from(JSON.stringify(manifestObj, null, 2) + '\n');
    writeFileSync(join(cloneDir, SITE_MANIFEST), manifestBytes);
    return { cloneDir, manifestSha256: byteDigest(manifestBytes) };
  };

  // 独立验收 r2 probe-sc2 真实端到端复现：原地 from===to 压缩 .webp 改 1 payload 字节（仍为合法 WEBP 且小于原件），
  // 同时把 xdsite-manifest.json（files/actualBytes/inPlaceProofs + 甚至连 pReport/pVersion 一起伪造）与 assets/manifest.json（含 pCompressed 与自校验 version）全改自洽 ->
  // inspectRound / verifyDeployRound / deploymentPlan / approveXdsite 无论传不传外部 P 均全硬拦！
  const atkInPlace1Byte = tamperClone('r2-inplace-1byte-full', (cloneDir, manifestObj) => {
    const targetPath = join(cloneDir, 'assets/product', compressedInPlace.path);
    const mutated = Buffer.from(readFileSync(targetPath));
    mutated[mutated.length - 1] ^= 0x01;
    writeFileSync(targetPath, mutated);
    manifestObj.compression.inPlaceProofs[compressedInPlace.path].bytes = mutated.length;
    manifestObj.compression.inPlaceProofs[compressedInPlace.path].sha256 = byteDigest(mutated);
    const amPath = join(cloneDir, 'assets/product/assets/manifest.json');
    const am = JSON.parse(readFileSync(amPath, 'utf8'));
    delete am.version;
    for (const item of am.assets ?? []) {
      if (item.path === compressedInPlace.path) {
        item.bytes = mutated.length;
        item.sha256 = byteDigest(mutated);
      }
    }
    am.version = sha256Hex(am);
    writeFileSync(amPath, JSON.stringify(am));
    const fakeReport = structuredClone(manifestObj.compression.pReport);
    for (const row of fakeReport.images) {
      if (row.path === compressedInPlace.path && row.action === 'compressed') {
        row.bytes = mutated.length;
        row.sha256 = byteDigest(mutated);
      }
    }
    manifestObj.compression.pReport = fakeReport;
    manifestObj.compression.pVersion = sha256Hex(fakeReport);
  });
  assert.throws(() => inspectRound(atkInPlace1Byte.cloneDir), /禁止 manifest 自证.*必须重新验收/);
  assert.throws(() => inspectRound(atkInPlace1Byte.cloneDir, pOptsReal), /压缩凭证与外部已验 P 报告不符.*必须重新验收/);
  assert.throws(() => verifyDeployRound(atkInPlace1Byte.cloneDir, atkInPlace1Byte.manifestSha256, pOptsReal), /压缩凭证与外部已验 P 报告不符.*必须重新验收/);
  assert.throws(() => deploymentPlan(makeApproveBundle(atkInPlace1Byte.cloneDir, atkInPlace1Byte.manifestSha256, 'atk-inplace-nop', baseSiteInputs).deployArgs), /禁止 manifest 自证.*必须重新验收/);
  assert.throws(() => deploymentPlan(makeApproveBundle(atkInPlace1Byte.cloneDir, atkInPlace1Byte.manifestSha256, 'atk-inplace-p').deployArgs), /压缩凭证与外部已验 P 报告不符.*必须重新验收/);
  assert.throws(() => approveXdsite(makeApproveBundle(atkInPlace1Byte.cloneDir, atkInPlace1Byte.manifestSha256, 'atk-inplace-approve').approveArgs), /压缩凭证与外部已验 P 报告不符.*必须重新验收/);

  // R2 缺陷 1 实测复现：替换真实压缩字体 .pack.woff2 为另一合法 WOFF2 容器 + 自洽 manifest -> inspectRound / verifyDeployRound / deploymentPlan / approveXdsite 全硬拦
  const atkFont = tamperClone('r2-font-swap', (cloneDir) => {
    writeFileSync(join(cloneDir, 'assets/product', packedFont.path), makeValidWoff2Buffer(packedFont.bytes, 0xaa));
  });
  assert.throws(() => inspectRound(atkFont.cloneDir, pOptsReal), /压缩字体产物与 P 报告 SHA-256 不符.*必须重新验收/);
  assert.throws(() => verifyDeployRound(atkFont.cloneDir, atkFont.manifestSha256, pOptsReal), /压缩字体产物与 P 报告 SHA-256 不符.*必须重新验收/);
  assert.throws(() => deploymentPlan(makeApproveBundle(atkFont.cloneDir, atkFont.manifestSha256, 'atk-font-plan').deployArgs), /压缩字体产物与 P 报告 SHA-256 不符.*必须重新验收/);
  assert.throws(() => approveXdsite(makeApproveBundle(atkFont.cloneDir, atkFont.manifestSha256, 'atk-font').approveArgs), /压缩字体产物与 P 报告 SHA-256 不符.*必须重新验收/);

  // R2 缺陷 1 进阶：即使攻击者连 pReport + pVersion 一起伪造，inspectRound / verifyDeployRound / deploymentPlan / approveXdsite 均硬拦
  const atkForgedP = tamperClone('r2-font-forged-p', (cloneDir, manifestObj) => {
    const fakeWoff2 = makeValidWoff2Buffer(packedFont.bytes, 0xab);
    writeFileSync(join(cloneDir, 'assets/product', packedFont.path), fakeWoff2);
    const fakeReport = structuredClone(manifestObj.compression.pReport);
    fakeReport.fonts[0].bytes = fakeWoff2.length;
    fakeReport.fonts[0].sha256 = byteDigest(fakeWoff2);
    manifestObj.compression.pReport = fakeReport;
    manifestObj.compression.pVersion = sha256Hex(fakeReport);
  });
  assert.throws(() => inspectRound(atkForgedP.cloneDir), /禁止 manifest 自证.*必须重新验收/);
  assert.throws(() => deploymentPlan(makeApproveBundle(atkForgedP.cloneDir, atkForgedP.manifestSha256, 'atk-forged-p-plan').deployArgs), /压缩凭证与外部已验 P 报告不符.*必须重新验收/);
  assert.throws(() => approveXdsite(makeApproveBundle(atkForgedP.cloneDir, atkForgedP.manifestSha256, 'atk-forged-p-approve').approveArgs), /压缩凭证与外部已验 P 报告不符.*必须重新验收/);

  // R2 缺陷 2 实测复现：对真实 P 报告中 action:'kept' 的图片伪造 mapping{webp:webp} + 更小合法 WEBP + 自洽 inPlaceProofs + 有效 pVersion -> 全链路硬拦
  const atkKept = tamperClone('r2-kept-inplace', (cloneDir, manifestObj) => {
    const origKept = readFileSync(join(cloneDir, 'assets/product', keptImg.path));
    const smallerWebp = makeValidWebpBuffer(Math.max(2, origKept.length - 24), 0xbc);
    assert.ok(smallerWebp.length < origKept.length, '构造的伪造 WEBP 必须小于原 kept 图');
    writeFileSync(join(cloneDir, 'assets/product', keptImg.path), smallerWebp);
    manifestObj.compression.mapping[keptImg.path] = keptImg.path;
    manifestObj.compression.inPlaceProofs = manifestObj.compression.inPlaceProofs ?? {};
    manifestObj.compression.inPlaceProofs[keptImg.path] = {
      bytesBefore: origKept.length,
      sha256Before: byteDigest(origKept),
      bytes: smallerWebp.length,
      sha256: byteDigest(smallerWebp),
    };
  });
  assert.throws(() => inspectRound(atkKept.cloneDir, pOptsReal), /kept.*不得伪造原地压缩映射.*必须重新验收/);
  assert.throws(() => verifyDeployRound(atkKept.cloneDir, atkKept.manifestSha256, pOptsReal), /kept.*必须重新验收/);
  assert.throws(() => deploymentPlan(makeApproveBundle(atkKept.cloneDir, atkKept.manifestSha256, 'atk-kept-plan').deployArgs), /kept.*必须重新验收/);
  assert.throws(() => approveXdsite(makeApproveBundle(atkKept.cloneDir, atkKept.manifestSha256, 'atk-kept').approveArgs), /kept.*必须重新验收/);

  // R2 缺陷 3 实测复现：向真实 assets/manifest.json 注入任意字段并重算 version + 自洽 xdsite-manifest.json -> 全链路硬拦
  const atkAssetManifest = tamperClone('r2-asset-manifest', (cloneDir) => {
    const amPath = join(cloneDir, 'assets/product/assets/manifest.json');
    const parsed = JSON.parse(readFileSync(amPath, 'utf8'));
    delete parsed.version;
    parsed.injectedPayload = 'tampered';
    parsed.version = sha256Hex(parsed);
    writeFileSync(amPath, JSON.stringify(parsed));
  });
  assert.throws(() => inspectRound(atkAssetManifest.cloneDir, pOptsReal), /assets\/manifest\.json 与确定性重建字节不符.*必须重新验收/);
  assert.throws(() => verifyDeployRound(atkAssetManifest.cloneDir, atkAssetManifest.manifestSha256, pOptsReal), /assets\/manifest\.json 与确定性重建字节不符.*必须重新验收/);
  assert.throws(() => deploymentPlan(makeApproveBundle(atkAssetManifest.cloneDir, atkAssetManifest.manifestSha256, 'atk-am-plan').deployArgs), /assets\/manifest\.json 与确定性重建字节不符.*必须重新验收/);
  assert.throws(() => approveXdsite(makeApproveBundle(atkAssetManifest.cloneDir, atkAssetManifest.manifestSha256, 'atk-am').approveArgs), /assets\/manifest\.json 与确定性重建字节不符.*必须重新验收/);

  // 非成品文件全类别实测复现：篡改 assets/qa-preview/config.json（保留 fingerprint/siteRound）+ 自洽 manifest -> approveXdsite 确定性再生硬拦
  const changeUpload = (cloneDir) => {
    const cfgPath = join(cloneDir, 'assets/qa-preview/config.json');
    const cfg = JSON.parse(readFileSync(cfgPath, 'utf8'));
    cfg.capabilities = { imageUpload: true };
    writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n');
  };
  // 单改配置应先被来源核对拦截。同步改写来源后，仍须被原始输入重建检查拦截。
  const staleSource = tamperClone('r2-qa-stale-source', changeUpload);
  assert.throws(() => inspectRound(staleSource.cloneDir, pOptsReal), /工具栏来源记录与模板、配置或轮次不一致/);
  const atkConfig = tamperClone('r2-qa-config', (cloneDir, manifest) => {
    changeUpload(cloneDir);
    manifest.reviewShell.imageUpload = true;
  });
  assert.throws(() => approveXdsite(makeApproveBundle(atkConfig.cloneDir, atkConfig.manifestSha256, 'atk-cfg').approveArgs), /工具栏来源记录与模板、配置或轮次不一致/);
  // 来源字段不变时仍应逐字节核对完整配置。
  const changedBytes = tamperClone('r2-qa-config-bytes', (cloneDir) => {
    const cfgPath = join(cloneDir, 'assets/qa-preview/config.json');
    writeFileSync(cfgPath, readFileSync(cfgPath, 'utf8') + '\n');
  });
  assert.throws(() => approveXdsite(makeApproveBundle(changedBytes.cloneDir, changedBytes.manifestSha256, 'atk-cfg-bytes').approveArgs), /QA 预览壳或 worker-template\.js 与确定性生成结果不一致.*必须重新验收/);

  // 仅篡改 commentApi（保留 fingerprint/siteRound）+ 自洽 manifest -> approveXdsite 硬拦
  const atkCommentApi = tamperClone('r2-qa-comment-api', (cloneDir) => {
    const cfgPath = join(cloneDir, 'assets/qa-preview/config.json');
    const cfg = JSON.parse(readFileSync(cfgPath, 'utf8'));
    cfg.commentApi = '/api/tampered-comments';
    writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n');
  });
  assert.throws(() => approveXdsite(makeApproveBundle(atkCommentApi.cloneDir, atkCommentApi.manifestSha256, 'atk-comment-api').approveArgs), /(?:commentApi 或 commentPageId 与确定性配置不符|QA 预览壳或 worker-template\.js 与确定性生成结果不一致).*必须重新验收/);

  // 仅篡改 commentPageId（保留 fingerprint/siteRound）+ 自洽 manifest -> approveXdsite 硬拦
  const atkCommentPage = tamperClone('r2-qa-comment-page', (cloneDir) => {
    const cfgPath = join(cloneDir, 'assets/qa-preview/config.json');
    const cfg = JSON.parse(readFileSync(cfgPath, 'utf8'));
    cfg.commentPageId = 'onepage-tampered-page-key';
    writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n');
  });
  assert.throws(() => approveXdsite(makeApproveBundle(atkCommentPage.cloneDir, atkCommentPage.manifestSha256, 'atk-comment-page').approveArgs), /(?:commentApi 或 commentPageId 与确定性配置不符|QA 预览壳或 worker-template\.js 与确定性生成结果不一致).*必须重新验收/);

  // 非成品文件实测复现：篡改 worker-template.js / assets/qa-preview/index.html + 自洽 manifest -> inspectRound & deploymentPlan & approveXdsite 均硬拦
  const atkWorker = tamperClone('r2-worker', (cloneDir) => {
    flipLastByte(join(cloneDir, 'worker-template.js'));
  });
  assert.throws(() => inspectRound(atkWorker.cloneDir, pOptsReal), /worker-template\.js 与确定性模板字节不符.*必须重新验收/);
  assert.throws(() => deploymentPlan(makeApproveBundle(atkWorker.cloneDir, atkWorker.manifestSha256, 'atk-worker-plan').deployArgs), /worker-template\.js 与确定性模板字节不符.*必须重新验收/);
  assert.throws(() => approveXdsite(makeApproveBundle(atkWorker.cloneDir, atkWorker.manifestSha256, 'atk-worker').approveArgs), /worker-template\.js 与确定性模板字节不符.*必须重新验收/);
});

test('SC2 编排器回归：auto-onepage 压缩轮次 xdsite-preview 中断恢复（reconcile/resume）与 batches 评论分类均自动透传外部 P 凭证，非压缩轮次行为不变', async (context) => {
  const py = hasCompressPythonEnv();
  if (!py) {
    context.skip('需要 Python + Pillow + fontTools + brotli');
    return;
  }
  const root = fixtureRoot(context, 'auto-onepage-compressed-');

  const fontDir = join(root, 'fonts');
  mkdirSync(fontDir, { recursive: true });
  const fontFile = join(fontDir, 'PTestSans-Regular.ttf');
  const noisyPngFile = join(root, 'noisy.png');
  execFileSync(py, ['-c', `
import math, sys
from PIL import Image
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen

img = Image.new('RGB', (400, 300))
img.putdata([
    (
        int(128 + 110 * math.sin(x / 6.0) * math.cos(y / 7.0)),
        int(128 + 110 * math.cos((x + y) / 9.0)),
        int(128 + 110 * math.sin((x - y) / 5.0)),
    )
    for y in range(300) for x in range(400)
])
img.save(sys.argv[1], 'PNG')

fb = FontBuilder(1000, isTTF=True)
glyphs = ['.notdef'] + ['u%04X' % c for c in range(0x20, 0x7F)] + ['u7532', 'u4E59', 'u6D4B', 'u8BD5']
fb.setupGlyphOrder(glyphs)
cmap = {**{c: 'u%04X' % c for c in range(0x20, 0x7F)}, 0x7532: 'u7532', 0x4E59: 'u4E59', 0x6D4B: 'u6D4B', 0x8BD5: 'u8BD5'}
pen = TTGlyphPen(None)
pen.moveTo((100, 100)); pen.lineTo((400, 100)); pen.lineTo((400, 400)); pen.lineTo((100, 400)); pen.closePath()
g = pen.glyph()
fb.setupGlyf({name: g for name in glyphs})
fb.setupCharacterMap(cmap)
fb.setupHorizontalMetrics({name: (600, 0) for name in glyphs})
fb.setupHorizontalHeader(ascent=800, descent=-200)
fb.setupOS2(usWeightClass=400)
fb.setupNameTable({'familyName': 'PTest Sans', 'styleName': 'Regular'})
fb.setupPost()
fb.setupMaxp()
fb.save(sys.argv[2])
`, noisyPngFile, fontFile], { stdio: 'pipe' });
  const noisyPngBytes = readFileSync(noisyPngFile);
  const node = (id, name, x, y, width, height, children = [], extra = {}) => ({
    id,
    name,
    type: 'FRAME',
    absoluteBoundingBox: { x, y, width, height },
    children,
    ...extra,
  });
  const noisyImg = node('30:3', 'img/主视觉', 0, 0, 400, 300, [], { fills: [{ type: 'IMAGE', imageRef: 'auto-noisy' }] });
  const titleText = node('30:4', '标题', 20, 20, 400, 80, [], {
    type: 'TEXT',
    characters: '测试甲乙 Title A',
    style: { fontFamily: 'PTest Sans', fontWeight: 400, fontSize: 32, lineHeightPx: 40 },
    fills: [{ type: 'SOLID', color: { r: 0.1, g: 0.1, b: 0.1 } }],
  });
  const first = node('30:2', 'sec/1-首页', 0, 0, 3840, 2160, [noisyImg, titleText]);
  const document = { id: '3:2', name: 'Auto Compressed', type: 'CANVAS', children: [node('30:1', 'cn_pc', 0, 0, 3840, 2160, [first])] };
  const fetchImpl = async (address) => {
    const url = new URL(address);
    if (url.hostname === 'auto-p.fixture' && url.pathname === '/noisy.png') return new Response(noisyPngBytes);
    if (url.pathname.endsWith('/nodes')) return Response.json({ version: '1', nodes: { '3:2': { document } } });
    return Response.json({ images: { [noisyImg.id]: 'https://auto-p.fixture/noisy.png' } });
  };

  const scope = {
    url: 'https://www.figma.com/design/S2AUTOP/fixture?node-id=3-2',
    languages: 'cn',
    baseLanguage: 'cn',
    platform: 'pc',
    runRoot: join(root, 'producer'),
    tokenValue: 's2auto-fixture-token',
    fetchImpl,
  };
  const draft = await runAScope(scope);
  assert.equal(draft.ok, true, JSON.stringify(draft));
  const bArgs = { ...scope, runDir: draft.runDir };
  const aFinal = await runAScope({ ...bArgs, shownFp: draft.fingerprintPrefix, confirmQuote: '合成确认', confirmSource: 'test' });
  assert.equal(aFinal.ok, true, JSON.stringify(aFinal));
  const b1 = await runBExtract(bArgs);
  assert.equal(b1.ok, true, JSON.stringify(b1));
  const fontDiscovery = { directories: [fontDir], libraryDir: join(root, 'font-library') };
  const b2Draft = await runBSupplement({ ...bArgs, fontDiscovery });
  const fontCard = b2Draft.questions.find((item) => item.type === 'font-candidates');
  assert.ok(fontCard?.options?.length, JSON.stringify(b2Draft));
  const answersPath = join(root, 'b2-answers.json');
  writeFileSync(answersPath, JSON.stringify([{
    id: fontCard.id,
    fingerprint: fontCard.fingerprint,
    value: { confirmed: [{ id: fontCard.options[0].id, license: 'SIL Open Font License 1.1', evidence: '合成测试许可' }] },
  }]));
  const b2 = await runBAnswer({
    ...bArgs,
    fontDiscovery,
    answers: answersPath,
    confirmSource: 'user-explicit',
    confirmQuote: '合成确认',
    confirmedAt: '2026-12-18T00:00:00.000Z',
  });
  assert.equal(b2.result, 'pass', JSON.stringify(b2));
  const b3 = runBHandoff({ runDir: bArgs.runDir, b2Version: JSON.parse(readFileSync(b2.supplementPath, 'utf8')).version, fontDiscovery });
  assert.equal(b3.ok, true, JSON.stringify(b3));

  const upstream = { pack: b3.pack, expectVersion: b3.version, scopeVersion: b3.scopeVersion, consumerContract: HANDOFF_CONSUMER };
  const c1 = await runCAssets({ ...upstream, runDir: join(root, 'c1'), fetchImpl, tokenValue: scope.tokenValue, python: py });
  assert.equal(c1.ok, true, JSON.stringify(c1));
  const c2 = runCGenerate({ ...upstream, runDir: join(root, 'c2'), assetsPack: c1.pack, assetsVersion: c1.version, assetsSha256: c1.manifestSha256 });
  assert.equal(c2.ok, true, JSON.stringify(c2));

  const meta = JSON.parse(readFileSync(join(c2.pack, 'c2-build-meta.json'), 'utf8'));
  const screenNode = meta.nodes.find((row) => row.role === 'sec');
  const targetNodes = meta.nodes.filter((row) => row.role !== 'sec');
  const c3Dir = join(root, 'c3-evidence');
  mkdirSync(c3Dir, { recursive: true });
  const viewport = { width: 1200, height: 675 };
  const fullPng = makeSolidPng(viewport.width, viewport.height);
  for (const [name, bytes] of Object.entries({
    'reference-full.png': fullPng,
    'actual-full.png': fullPng,
    'diff-full.png': fullPng,
  })) writeFileSync(join(c3Dir, name), bytes);
  const engineMeta = { name: 'pixelmatch', version: '6.0.0' };
  const pxBinding = '9'.repeat(64);
  const mkPixel = (domId, reg, pngBytes, artifacts) => {
    const sha = byteDigest(pngBytes);
    const fingerprint = byteDigest(Buffer.from(JSON.stringify({
      engine: engineMeta, parameters, binding: pxBinding, viewport, region: reg, referenceSha256: sha, screenshotSha256: sha, textMasks: [],
    })));
    return {
      screenId: screenNode.domId, caseId: 'default', domId, status: 'pass', fingerprint, engine: engineMeta, parameters, binding: pxBinding,
      viewport, region: reg, referenceSha256: sha, screenshotSha256: sha, textMasks: [], effectivePixels: 1000, differingPixels: 0, artifacts,
    };
  };
  const pixelFileNames = ['reference-full.png', 'actual-full.png', 'diff-full.png'];
  const localPixels = targetNodes.filter((child) => child.role !== 'text').map((child, idx) => {
    const reg = targetRegion(meta, screenNode, child, viewport).region;
    const pngBytes = makeSolidPng(reg[2], reg[3]);
    const refName = `reference-local-${idx}.png`;
    const actName = `actual-local-${idx}.png`;
    const diffName = `diff-local-${idx}.png`;
    writeFileSync(join(c3Dir, refName), pngBytes);
    writeFileSync(join(c3Dir, actName), pngBytes);
    writeFileSync(join(c3Dir, diffName), pngBytes);
    pixelFileNames.push(refName, actName, diffName);
    return mkPixel(child.domId, reg, pngBytes, { reference: refName, actual: actName, diff: diffName });
  });
  const obligationsBytes = readFileSync(join(b3.pack, 'production/obligations.json'));
  writeFileSync(join(c3Dir, 'obligations.json'), obligationsBytes);
  const { config: staticConfig } = auditStatic(c2.pack, meta);
  const baseFindings = [
    ...CHECKS.map((check) => ({ id: `${check}:coverage`, check, target: 'coverage', status: 'pass', detail: {} })),
    { id: 'D02:handoff-binding', check: 'D02', target: 'handoff', status: 'pass', detail: {} },
  ];
  const obligationProof = auditObligations(obligationsBytes, meta, staticConfig, baseFindings);
  const findings = [
    ...baseFindings,
    ...obligationProof.map((row) => ({
      id: 'D13:obligation:' + row.id,
      check: 'D13',
      target: 'obligation:' + row.id,
      status: row.status,
      detail: row.status === 'n_a' ? '单屏无需分屏可见切换' : row,
    })),
  ];
  const logBytes = Buffer.from(JSON.stringify({ environment: { chromium: 'synthetic' }, findings: [baseFindings[0]] }));
  writeFileSync(join(c3Dir, 'browser-log.json'), logBytes);
  const evidenceMap = {};
  for (const rel of ['browser-log.json', 'obligations.json', ...pixelFileNames]) {
    const bytes = readFileSync(join(c3Dir, rel));
    evidenceMap[rel] = { bytes: bytes.length, sha256: byteDigest(bytes) };
  }
  const reportBody = {
    schema: 'onepage-c-single-page/v1',
    status: 'pass',
    notRun: [],
    round: 0,
    pageVersion: c2.version,
    scopeVersion: b3.scopeVersion,
    files: meta.files,
    findings,
    obligations: { source: 'obligations.json', proof: obligationProof },
    pagingSamples: [],
    coverage: summarizeChecks(findings),
    evidence: evidenceMap,
    pixels: [
      mkPixel(screenNode.domId, null, fullPng, { reference: 'reference-full.png', actual: 'actual-full.png', diff: 'diff-full.png' }),
      ...localPixels,
    ],
  };
  const checkVersion = sha256Hex(reportBody);
  const reportBytes = Buffer.from(JSON.stringify({ ...reportBody, version: checkVersion }));
  writeFileSync(join(c3Dir, REPORT), reportBytes);
  const c3RecordPath = join(c3Dir, 'stage-record.json');
  writeFileSync(
    c3RecordPath,
    JSON.stringify(
      buildStageRecord({
        stage: 'C',
        round: 1,
        inputs: inputBinding(meta),
        result: 'pass',
        output: { kind: SINGLE_PAGE, version: checkVersion, path: REPORT, digest: byteDigest(reportBytes) },
      }),
      null,
      2,
    ) + '\n',
  );

  const acceptOpts = { check: c3RecordPath, checkVersion, pagePack: c2.pack, pageVersion: c2.version, scopeVersion: b3.scopeVersion };
  const dConfirmDir = join(root, 'd-confirm');
  mkdirSync(dConfirmDir, { recursive: true });
  const dConfirmPath = join(dConfirmDir, 'd-confirm.json');
  const dConfirmBytes = Buffer.from(JSON.stringify({
    schema: 'onepage-d-dialogue-confirmation/v1',
    basis: reviewReply('D', inspectAcceptance(acceptOpts).fingerprint),
    designer: '合成验收',
    fingerprint: inspectAcceptance(acceptOpts).fingerprint,
  }));
  writeFileSync(dConfirmPath, dConfirmBytes);
  const dOutDir = join(root, 'd-out');
  mkdirSync(dOutDir, { recursive: true });
  const dApproved = approve({
    ...acceptOpts,
    confirmation: dConfirmPath,
    confirmationSha256: byteDigest(dConfirmBytes),
    output: join(dOutDir, 'd-approved'),
  });
  assert.equal(dApproved.status, 'pass');

  const translationsPath = join(root, 'translations.json');
  writeFileSync(translationsPath, JSON.stringify({
    targetLanguages: ['cn'],
    matched: { cn: { title: '测试甲乙 Title A' } },
    pending: {},
  }));
  const pRes = runPCompress({
    approval: dApproved.record,
    approvalVersion: dApproved.version,
    ...acceptOpts,
    translations: translationsPath,
    output: join(root, 'p-copy'),
    evidence: join(root, 'p-evidence'),
    python: py,
  });
  assert.equal(pRes.status, 'pass', JSON.stringify(pRes));

  const receiptEntry = (step, path, ctx = {}) => {
    const bytes = readFileSync(path);
    return { step, path, context: ctx, version: JSON.parse(bytes).output.version, sha256: byteDigest(bytes) };
  };
  const projectConfig = {
    url: scope.url,
    languages: scope.languages,
    baseLanguage: scope.baseLanguage,
    platform: scope.platform,
    runRoot: scope.runRoot,
  };
  const baseReceipts = [
    receiptEntry('A', aFinal.stagePath),
    receiptEntry('B1', b1.stagePath),
    receiptEntry('B2', b2.stagePath),
    receiptEntry('B3', b3.stagePath, { scopeVersion: b3.scopeVersion, consumerContract: HANDOFF_CONSUMER }),
    receiptEntry('C1', c1.stagePath, { scopeVersion: b3.scopeVersion }),
    receiptEntry('C2', c2.stagePath, { scopeVersion: b3.scopeVersion }),
    receiptEntry('C3', c3RecordPath, { pagePack: c2.pack, pageVersion: c2.version, scopeVersion: b3.scopeVersion }),
    receiptEntry('D', dApproved.record, acceptOpts),
  ];
  const compressedReceipts = [
    ...baseReceipts,
    receiptEntry('P', pRes.stagePath, { ...acceptOpts, approval: dApproved.record, approvalVersion: dApproved.version }),
  ];

  const writeSeededState = (stateDir, receipts, extra = {}) => {
    mkdirSync(stateDir, { recursive: true });
    const body = {
      schema: 'onepage-auto/v1',
      project: projectConfig,
      a: { runDir: draft.runDir, fingerprintPrefix: draft.fingerprintPrefix, summary: draft.summary },
      receipts,
      ...extra,
    };
    writeFileSync(join(stateDir, 'auto-onepage.json'), JSON.stringify({ ...body, digest: sha256Hex(body) }, null, 2) + '\n');
  };
  const writeJsonArtifact = (dir, name, obj) => {
    mkdirSync(dir, { recursive: true });
    const path = join(dir, name + '.json');
    const bytes = Buffer.from(JSON.stringify(obj));
    writeFileSync(path, bytes);
    return { path, sha256: byteDigest(bytes) };
  };
  const baseStages = (previewOutput, xdsiteOut, gOut) => ({
    A: { ...projectConfig, shownFp: draft.fingerprintPrefix, confirmQuote: '合成确认', confirmSource: 'test' },
    B2: { fontDiscovery, answers: answersPath, confirmSource: 'user-explicit', confirmQuote: '合成确认', confirmedAt: '2026-12-18T00:00:00.000Z' },
    C1: { runDir: join(root, 'c1') },
    C2: { runDir: join(root, 'c2') },
    C3: { out: c3Dir },
    D: { output: join(dOutDir, 'd-approved'), confirmation: dConfirmPath, confirmationSha256: byteDigest(dConfirmBytes) },
    P: { output: join(root, 'p-copy'), evidence: join(root, 'p-evidence'), translations: translationsPath, python: py },
    E: { runDir: join(root, 'e-unused') },
    xdsite: { previewOutput, output: xdsiteOut, python: py },
    G: { output: gOut },
  });

  // 路径 1（auto-onepage.mjs:151）：压缩轮次 xdsite-preview 在发布后、settle 前中断 -> reconcileOnly 与正常续跑均透传 P 凭证并成功接回
  const runInterruptedPreview = (tag) => {
    const stateDir = join(root, 'state-' + tag);
    const previewOutput = join(root, 'preview-' + tag);
    const gOut = join(root, 'g-' + tag);
    mkdirSync(previewOutput, { recursive: true });
    mkdirSync(gOut, { recursive: true });
    writeSeededState(stateDir, compressedReceipts);
    const engine = { stateDir, stages: baseStages(previewOutput, join(root, 'xdsite-approved-' + tag), gOut) };
    const moduleUrl = new URL('../src/orchestrator/auto-onepage.mjs', import.meta.url).href;
    const childCode = String.raw`
      import fs from 'node:fs';
      import { syncBuiltinESMExports } from 'node:module';
      const origRename = fs.renameSync;
      fs.renameSync = (from, to) => {
        const res = origRename(from, to);
        if (typeof to === 'string' && /xdsite-deploy\.r\d+$/.test(to)) {
          process.exit(99);
        }
        return res;
      };
      syncBuiltinESMExports();
      const { runAutoOnePage } = await import(process.argv[1]);
      await runAutoOnePage(JSON.parse(process.argv[2]));
    `;
    const crashed = spawnSync(process.execPath, ['--input-type=module', '-e', childCode, moduleUrl, JSON.stringify(engine)], {
      encoding: 'utf8',
    });
    assert.equal(crashed.status, 99, `模拟 xdsite-preview 中断须以 99 退出，实际 ${crashed.status}：${crashed.stderr}`);
    const pendingState = JSON.parse(readFileSync(join(stateDir, 'auto-onepage.json'), 'utf8'));
    assert.equal(pendingState.inFlight?.step, 'xdsite-preview');
    assert.ok(pendingState.inFlight?.publication?.path?.endsWith(SITE_MANIFEST));
    const roundManifest = JSON.parse(readFileSync(pendingState.inFlight.publication.path, 'utf8'));
    assert.equal(roundManifest.compression?.pVersion, pRes.version, '中断轮次必须是压缩轮次');
    return { engine, stateDir, previewOutput, roundDir: dirname(pendingState.inFlight.publication.path) };
  };

  const interruptedForReconcile = runInterruptedPreview('reconcile');
  const reconciled = await runAutoOnePage(interruptedForReconcile.engine, {}, { reconcileOnly: true });
  assert.equal(reconciled.status, 'reconciled', JSON.stringify(reconciled));
  assert.equal(reconciled.step, 'xdsite-preview');
  const stateAfterReconcile = JSON.parse(readFileSync(join(interruptedForReconcile.stateDir, 'auto-onepage.json'), 'utf8'));
  assert.equal(stateAfterReconcile.inFlight, undefined);
  assert.equal(stateAfterReconcile.preview?.roundDir, interruptedForReconcile.roundDir);

  // 路径 2（auto-onepage.mjs:151 正常续跑 + auto-onepage.mjs:277 batches 评论分类）：压缩轮次正常接回并跑通 batches -> decisions -> approveXdsite
  const interruptedForResume = runInterruptedPreview('resume-triage');
  const resumed = await runAutoOnePage(interruptedForResume.engine, {});
  assert.equal(resumed.status, 'waiting', JSON.stringify(resumed));
  assert.equal(resumed.group, 4);
  assert.equal(resumed.step, 'xdsite');
  assert.equal(resumed.details.roundDir, interruptedForResume.roundDir);

  const { manifest, manifestSha256 } = inspectRound(resumed.details.roundDir, { pRecord: pRes.stagePath, pVersion: pRes.version });
  assert.equal(manifest.compression?.pVersion, pRes.version);
  const evDir = join(root, 'auto-xdsite-ev');
  const target = {
    siteId: 'synthetic-auto-p',
    slug: 'synthetic-auto-p',
    url: 'https://synthetic-auto-p.workers.xd.team/',
    project: manifest.binding.project,
    exposure: 'internal',
    accessMode: 'org',
    acl: [],
  };
  const attachEv = (key, obj) => {
    const file = writeJsonArtifact(evDir, key, obj);
    interruptedForResume.engine.stages.xdsite[key] = file.path;
    interruptedForResume.engine.stages.xdsite[key + 'Sha256'] = file.sha256;
  };
  attachEv('target', { schema: 'onepage-xdsite-project-target/v1', ...target });
  attachEv('live', { schema: 'onepage-xdsite-plugin-readback/v1', ...target, deploymentId: null });
  attachEv('deployConfirmation', {
    schema: 'onepage-xdsite-deploy-confirmation/v1',
    target,
    manifestSha256,
    previousDeploymentId: null,
    basis: 'auto-onepage 压缩部署确认',
  });
  attachEv('siteLock', { schema: 'onepage-xdsite-site-lock/v1', ...target });
  const planned = await runAutoOnePage(interruptedForResume.engine, {});
  assert.equal(planned.status, 'waiting', JSON.stringify(planned));
  assert.equal(planned.details.status, 'plan-only');
  const { plan } = planned.details;

  attachEv('receipt', {
    schema: 'onepage-xdsite-plugin-receipt/v1',
    ok: true,
    target,
    previousDeploymentId: null,
    manifestSha256,
    verifiedFiles: plan.files,
    previewUrl: plan.previewUrl,
    result: {
      status: 'succeeded',
      site: { slug: target.slug },
      target: { url: target.url },
      deployment: { status: 'succeeded', id: 'auto-p-dep-1', siteId: target.siteId, buildRevision: plan.sourceRevision },
    },
  });
  const commentBatch = writeJsonArtifact(evDir, 'comments', {
    schema: 'onepage-xdsite-comments/v1',
    version: manifest.round,
    fingerprint: manifest.fingerprint,
    comments: [{ commentId: 'c1', version: manifest.round, lang: 'cn', end: 'pc', screen: null, text: '压缩轮次评论分类测试' }],
  });
  interruptedForResume.engine.stages.xdsite.batches = [commentBatch];
  let commentsOffline = true;
  const transport = { xdsite: { fetchImpl: async (url) => {
    const path = new URL(url).pathname;
    if (path === '/qa-preview/config.json') return new Response(readFileSync(join(interruptedForResume.roundDir, 'assets/qa-preview/config.json')));
    if (path === '/api/qa-comments') return commentsOffline ? new Response('offline', { status: 503 }) : Response.json({ durable: true, comments: [] });
    return new Response(path.endsWith('.json') ? '{}' : '<html>preview</html>');
  } } };
  const triaged = await runAutoOnePage(interruptedForResume.engine, transport);
  assert.equal(triaged.delivery.previewUrl, plan.previewUrl);
  assert.match(triaged.delivery.message, /评论异常.*503.*修复.*复验/);
  assert.equal(triaged.status, 'waiting', JSON.stringify(triaged));
  assert.equal(triaged.group, 4);
  assert.equal(triaged.step, 'xdsite');
  assert.equal(triaged.details.comments[0].route, 'manual');

  interruptedForResume.engine.stages.xdsite.decisions = writeJsonArtifact(evDir, 'decisions', {
    c1: { kind: 'base-language', basis: '合成测试已确认分类' },
  });
  commentsOffline = false;
  const waitFinalConfirm = await runAutoOnePage(interruptedForResume.engine, transport);
  assert.equal(waitFinalConfirm.delivery.commentRead, 'passed');
  assert.equal(waitFinalConfirm.status, 'waiting', JSON.stringify(waitFinalConfirm));
  assert.deepEqual(waitFinalConfirm.details, { manifestSha256 });

  attachEv('confirmation', {
    schema: 'onepage-xdsite-stakeholder-dialogue/v1',
    stakeholder: '合成需求方',
    basis: '压缩轮次终审确认',
    fingerprint: manifest.fingerprint,
    manifestSha256,
    receiptSha256: interruptedForResume.engine.stages.xdsite.receiptSha256,
    previewUrl: plan.previewUrl,
  });
  // 上次检查已通过。续跑时若站点配置退回旧轮次，必须重新阻断。
  const stale = await runAutoOnePage(interruptedForResume.engine, { xdsite: {
    fetchImpl: url => new URL(url).pathname === '/qa-preview/config.json'
      ? Response.json({ siteRound: manifest.round - 1 }) : transport.xdsite.fetchImpl(url),
  } });
  assert.equal(stale.status, 'stopped');
  assert.equal(stale.step, 'xdsite');
  assert.equal(stale.delivery.previewUrl, undefined);
  assert.ok(stale.delivery.failures.some(row => row.kind === 'qa-config'));
  const afterXdsite = await runAutoOnePage(interruptedForResume.engine, transport);
  assert.ok(['G', 'H'].includes(afterXdsite.step), '压缩轮次应已顺利通过 xdsite 终审并推进至 G/H：' + JSON.stringify(afterXdsite));
  const finalState = JSON.parse(readFileSync(join(interruptedForResume.stateDir, 'auto-onepage.json'), 'utf8'));
  assert.deepEqual(finalState.previewChecks.map(row => row.commentRead), ['failed', 'passed', 'passed', 'passed']);
  assert.deepEqual(finalState.previewChecks.map(row => row.previewAllowed), [true, true, false, true]);
  // G/H 被阻断时不返回预览地址，评论检查结果仍应保存在本轮记录中。
  const latestCheck = finalState.previewChecks.at(-1);
  assert.equal(latestCheck.commentWrite, 'unverified');
  if (afterXdsite.status === 'stopped') assert.equal(afterXdsite.delivery, undefined);
  else assert.deepEqual(afterXdsite.delivery, latestCheck);
  assert.ok(finalState.receipts.some((entry) => entry.step === 'xdsite'), 'xdsite 终审阶段应已落账');

  // 非压缩轮次（无 P 阶段记录）在 xdsite-preview 中断恢复路径行为不变
  const nonCompPreviewParent = join(root, 'preview-nocomp');
  mkdirSync(nonCompPreviewParent, { recursive: true });
  const nonCompBuilt = buildPreviewSite({
    approval: dApproved.record,
    approvalVersion: dApproved.version,
    ...acceptOpts,
    handoffPack: b3.pack,
    handoffVersion: b3.version,
    consumerContract: HANDOFF_CONSUMER,
    assetsPack: c1.pack,
    assetsVersion: c1.version,
    assetsSha256: c1.manifestSha256,
    output: nonCompPreviewParent,
  });
  const nonCompManifestPath = join(nonCompBuilt.roundDir, SITE_MANIFEST);
  const nonCompManifestBytes = readFileSync(nonCompManifestPath);
  const nonCompStateDir = join(root, 'state-nocomp');
  const nonCompStages = baseStages(nonCompPreviewParent, join(root, 'xdsite-approved-nocomp'), join(root, 'g-nocomp'));
  delete nonCompStages.P;
  const nonCompBinding = sha256Hex({
    step: 'xdsite-preview',
    options: nonCompStages.xdsite,
    common: { consumerContract: HANDOFF_CONSUMER },
    files: [],
    upstream: baseReceipts,
  });
  writeSeededState(nonCompStateDir, baseReceipts, {
    inFlight: {
      step: 'xdsite-preview',
      binding: nonCompBinding,
      publication: {
        step: 'xdsite-preview',
        path: nonCompManifestPath,
        context: {
          ...acceptOpts,
          assetsPack: c1.pack,
          assetsVersion: c1.version,
          assetsSha256: c1.manifestSha256,
          consumerContract: HANDOFF_CONSUMER,
          handoffPack: b3.pack,
          handoffVersion: b3.version,
          approval: dApproved.record,
          approvalVersion: dApproved.version,
        },
        version: undefined,
        sha256: byteDigest(nonCompManifestBytes),
      },
    },
  });
  const nonCompReconciled = await runAutoOnePage({ stateDir: nonCompStateDir, stages: nonCompStages }, {}, { reconcileOnly: true });
  assert.equal(nonCompReconciled.status, 'reconciled', JSON.stringify(nonCompReconciled));
  assert.equal(nonCompReconciled.step, 'xdsite-preview');
});
