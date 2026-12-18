import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parameters } from '../../stop1-figma-pixel/tool/src/one-page-pixel.mjs';
import { runAScope } from '../src/a-scope.mjs';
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
import { buildStageRecord } from '../src/stage-record.mjs';
import { buildPreviewSite, inspectRound, inspectSiteSource, pruneDeadAssets, SITE_MANIFEST } from '../src/xdsite/build-preview-site.mjs';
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
  mkdirSync(qaDir, { recursive: true });
  writeFileSync(join(qaDir, 'index.html'), '<!doctype html><title>QA</title>\n');
  writeFileSync(join(roundDir, 'worker-template.js'), 'export default { fetch() { return new Response("ok"); } };\n');

  const bindingFiles = Object.fromEntries(Object.entries(rawFiles).map(([rel, hash]) => ['page/' + rel, hash]));
  const binding = { project: 'fixture:1:2', languages: ['cn'], files: bindingFiles };
  const roundFiles = snapshotDeliveryFiles(roundDir, { ignore: [SITE_MANIFEST] }).files;
  const manifest = {
    schema: 'onepage-xdsite-preview/v1',
    round: 1,
    binding,
    fingerprint: sha256Hex(binding),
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
    basis: 'SHA-256 全链路测试确认',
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
    const webpBytes = Buffer.from('RIFF-fake-webp-bytes');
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
    const compression = {
      estimateBytes: 10000,
      budgetBytes: 15_000_000,
      actualBytes: compressedHtml.length + cssBytes.length + jsBytes.length + webpBytes.length,
      mapping: { 'assets/hero.png': 'assets/hero.webp' },
      parameters: { quality: 70 },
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
    return { roundDir, manifestSha256: byteDigest(manifestBytes) };
  };

  // 正例：结构完整、映射合法、未重命名文件 SHA-256 一致、actualBytes 与磁盘一致 -> 通过
  const okRound = buildRound('ok');
  assert.equal(inspectRound(okRound.roundDir).manifestSha256, okRound.manifestSha256);
  assert.equal(verifyDeployRound(okRound.roundDir, okRound.manifestSha256).manifestSha256, okRound.manifestSha256);

  // 反例 1：删掉 cn.html 并把 manifest.files / actualBytes 改自洽 -> 依然被原绑定结构校验硬拦
  const droppedHtml = buildRound('drop-html', ({ productDir, compression }) => {
    const htmlLen = readFileSync(join(productDir, 'cn.html')).length;
    rmSync(join(productDir, 'cn.html'));
    compression.actualBytes -= htmlLen;
  });
  assert.throws(() => inspectRound(droppedHtml.roundDir), /压缩副本与原绑定页面结构不一致.*缺失.*cn\.html.*必须重新验收/);
  assert.throws(() => verifyDeployRound(droppedHtml.roundDir, droppedHtml.manifestSha256), /压缩副本与原绑定页面结构不一致.*必须重新验收/);

  // 反例 2：虚报 actualBytes（小于磁盘实际体积）-> 重算磁盘体积硬拦
  const liedBytes = buildRound('lied-bytes', ({ compression }) => {
    compression.actualBytes = 1;
  });
  assert.throws(() => inspectRound(liedBytes.roundDir), /actualBytes 与磁盘实际字节数不符.*必须重新验收/);

  // 反例 3：非法压缩重命名映射（试图把 cn.html 改名）-> 硬拦
  const badMap = buildRound('bad-map', ({ productDir, compression }) => {
    const html = readFileSync(join(productDir, 'cn.html'));
    rmSync(join(productDir, 'cn.html'));
    writeFileSync(join(productDir, 'evil.html'), html);
    compression.mapping['cn.html'] = 'evil.html';
  });
  assert.throws(() => inspectRound(badMap.roundDir), /非法路径变换.*必须重新验收/);

  // 反例 4：篡改未命中重命名引用的 js/main.js 1 字节并把 manifest.files 改自洽 -> 硬拦
  const tamperedJs = buildRound('tamper-js', ({ productDir }) => {
    flipLastByte(join(productDir, 'js/main.js'));
  });
  assert.throws(() => inspectRound(tamperedJs.roundDir), /确定性重放不符.*js\/main\.js.*必须重新验收/);

  // 反例 5：把被引用的资产塞进 compression.pruned 试图删掉 -> 硬拦
  const badPrune = buildRound('bad-prune', ({ productDir, binding, compression }) => {
    const extraBytes = Buffer.from('svg-icon');
    binding.files['page/assets/icon.svg'] = { bytes: extraBytes.length, sha256: byteDigest(extraBytes) };
    const htmlWithIcon = Buffer.from(readFileSync(join(productDir, 'cn.html'), 'utf8').replace('</body>', '<img src="assets/icon.svg"></body>'));
    writeFileSync(join(productDir, 'cn.html'), htmlWithIcon);
    compression.actualBytes = Object.values(snapshotDeliveryFiles(productDir).files).reduce((sum, entry) => sum + entry.bytes, 0);
    compression.pruned = ['assets/icon.svg'];
  });
  assert.throws(() => inspectRound(badPrune.roundDir), /被页面引用的资产不可按死资产裁剪.*必须重新验收/);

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
  assert.throws(() => inspectRound(badRetainedPrune.roundDir), /被页面引用的资产不可按死资产裁剪.*必须重新验收/);

  // 反例 7：同名 PNG + WebP 冲突（目标同时是另一未映射绑定源，或双源映射到同一目标）-> 硬拒绝
  const collideUnmapped = buildRound('collide-png-webp-unmapped', ({ binding }) => {
    binding.files['page/assets/hero.webp'] = { bytes: 20, sha256: 'c'.repeat(64) };
  });
  assert.throws(() => inspectRound(collideUnmapped.roundDir), /目标与原绑定文件冲突.*必须重新验收/);

  const collideBothMapped = buildRound('collide-png-webp-both', ({ binding, compression }) => {
    binding.files['page/assets/hero.webp'] = { bytes: 20, sha256: 'c'.repeat(64) };
    compression.mapping = {
      'assets/hero.webp': 'assets/hero.webp',
      'assets/hero.png': 'assets/hero.webp',
    };
  });
  assert.throws(() => inspectRound(collideBothMapped.roundDir), /多源映射到同一目标.*必须重新验收/);

  // 反例 8：同名 TTF + OTF 字体均映射到同一 .pack.woff2 -> 硬拒绝
  const collideFont = buildRound('collide-font-ttf-otf', ({ productDir, binding, compression }) => {
    mkdirSync(join(productDir, 'css/font'), { recursive: true });
    const packedFont = Buffer.from('wOF2-subset-font');
    writeFileSync(join(productDir, 'css/font/brand.pack.woff2'), packedFont);
    binding.files['page/css/font/brand.ttf'] = { bytes: 100, sha256: 'd'.repeat(64) };
    binding.files['page/css/font/brand.otf'] = { bytes: 120, sha256: 'e'.repeat(64) };
    compression.mapping['css/font/brand.ttf'] = 'css/font/brand.pack.woff2';
    compression.mapping['css/font/brand.otf'] = 'css/font/brand.pack.woff2';
    compression.actualBytes = Object.values(snapshotDeliveryFiles(productDir).files).reduce((sum, entry) => sum + entry.bytes, 0);
  });
  assert.throws(() => inspectRound(collideFont.roundDir), /多源映射到同一目标.*必须重新验收/);

  // 正例 2：原绑定含死的同名 WebP（已裁剪）+ 被引用 PNG 重压改名落到同一 WebP 目标 -> 1:1 绑定对账通过
  const prunedTargetReused = buildRound('pruned-dead-webp-reused', ({ binding, compression }) => {
    const deadWebp = Buffer.from('dead-unreferenced-webp-bytes-old');
    binding.files['page/assets/hero.webp'] = { bytes: deadWebp.length, sha256: byteDigest(deadWebp) };
    compression.pruned = ['assets/hero.webp'];
  });
  assert.equal(inspectRound(prunedTargetReused.roundDir).manifestSha256, prunedTargetReused.manifestSha256);
  assert.equal(verifyDeployRound(prunedTargetReused.roundDir, prunedTargetReused.manifestSha256).manifestSha256, prunedTargetReused.manifestSha256);

  // 反例 9：声明裁剪的死资产未被压缩产物替换（磁盘仍残留原死资产字节）或无合法 mapping 却残留 -> 硬拒绝
  const prunedNotReplaced = buildRound('pruned-not-replaced', ({ productDir, binding, compression }) => {
    const currentWebp = readFileSync(join(productDir, 'assets/hero.webp'));
    binding.files['page/assets/hero.webp'] = { bytes: currentWebp.length, sha256: byteDigest(currentWebp) };
    compression.pruned = ['assets/hero.webp'];
  });
  assert.throws(() => inspectRound(prunedNotReplaced.roundDir), /未被压缩产物替换.*必须重新验收/);

  const prunedLeftover = buildRound('pruned-leftover', ({ productDir, binding, compression }) => {
    const dead = Buffer.from('unused-dead-asset');
    writeFileSync(join(productDir, 'assets/unused.png'), dead);
    binding.files['page/assets/unused.png'] = { bytes: dead.length, sha256: byteDigest(dead) };
    compression.pruned = ['assets/unused.png'];
    compression.actualBytes = Object.values(snapshotDeliveryFiles(productDir).files).reduce((sum, entry) => sum + entry.bytes, 0);
  });
  assert.throws(() => inspectRound(prunedLeftover.roundDir), /已声明裁剪的死资产仍残留在副本中.*必须重新验收/);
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
    const compression = {
      estimateBytes: 10000,
      budgetBytes: 15_000_000,
      actualBytes: compressedHtml.length + compressedCss.length + jsBytes.length + webpBytes.length,
      mapping: { 'assets/hero.png': 'assets/hero.webp' },
      parameters: { quality: 70 },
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
    return { roundDir, manifestSha256: byteDigest(manifestBytes) };
  };

  // 正例：含重命名引用的 HTML 与 CSS 严格匹配确定性替换重放 -> 通过
  const ok = buildTextRound('ok');
  assert.equal(inspectRound(ok.roundDir).manifestSha256, ok.manifestSha256);
  assert.equal(verifyDeployRound(ok.roundDir, ok.manifestSha256).manifestSha256, ok.manifestSha256);

  // 反例 1：篡改含 hero.webp 的 cn.html（注入脚本）并同步改自洽 manifest -> 确定性重放硬拦
  const htmlInjected = buildTextRound('tamper-html-inject', ({ productDir }) => {
    const html = readFileSync(join(productDir, 'cn.html'), 'utf8');
    writeFileSync(join(productDir, 'cn.html'), html.replace('</body>', '<script>alert(1)</script></body>'));
  });
  assert.throws(() => inspectRound(htmlInjected.roundDir), /确定性重放不符.*cn\.html.*必须重新验收/);
  assert.throws(() => verifyDeployRound(htmlInjected.roundDir, htmlInjected.manifestSha256), /确定性重放不符.*cn\.html.*必须重新验收/);

  // 反例 2：篡改含 hero.webp 的 cn.html 1 字节（同长度修改）并同步改自洽 manifest -> 硬拦
  const htmlFlip = buildTextRound('tamper-html-1byte', ({ productDir }) => {
    const html = readFileSync(join(productDir, 'cn.html'), 'utf8');
    writeFileSync(join(productDir, 'cn.html'), html.replace('<!doctype html>', '<!doctype htmL>'));
  });
  assert.throws(() => inspectRound(htmlFlip.roundDir), /确定性重放不符.*cn\.html.*必须重新验收/);

  // 反例 3：篡改含 ../assets/hero.webp 的 css/styles.css 1 字节（#111 -> #112）并同步改自洽 manifest -> 硬拦
  const cssFlip = buildTextRound('tamper-css-1byte', ({ productDir }) => {
    const css = readFileSync(join(productDir, 'css/styles.css'), 'utf8');
    writeFileSync(join(productDir, 'css/styles.css'), css.replace('#111', '#112'));
  });
  assert.throws(() => inspectRound(cssFlip.roundDir), /确定性重放不符.*css\/styles\.css.*必须重新验收/);
  assert.throws(() => verifyDeployRound(cssFlip.roundDir, cssFlip.manifestSha256), /确定性重放不符.*css\/styles\.css.*必须重新验收/);

  // 反例 4：伪造 textRewritePreserves 试图放行被篡改的 HTML -> 仍被原绑定 SHA-256 或前向重放硬拦
  const forgedPreserve = buildTextRound('tamper-html-preserve', ({ productDir, compression }) => {
    const html = readFileSync(join(productDir, 'cn.html'), 'utf8');
    writeFileSync(join(productDir, 'cn.html'), html.replace('assets/hero.webp', 'assets/hero.webp" data-x="1'));
    compression.textRewritePreserves = { 'cn.html': { '0': [0] } };
  });
  assert.throws(() => inspectRound(forgedPreserve.roundDir), /确定性重放不符.*cn\.html.*必须重新验收/);

  // 原地映射 from === to 校验（.webp -> .webp）
  const buildInPlaceRound = (name, mutate) => {
    const roundDir = join(root, name, 'xdsite-deploy.r1');
    const productDir = join(roundDir, 'assets', 'product');
    mkdirSync(join(productDir, 'assets'), { recursive: true });
    const htmlBytes = Buffer.from('<!doctype html><html><body><img src="assets/hero.webp"></body></html>\n');
    const origWebp = makeValidWebpBuffer(64, 0x33);
    const compressedWebp = makeValidWebpBuffer(24, 0x44);
    const pVersion = '9'.repeat(64);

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
        'page/assets/manifest.json': { bytes: 10, sha256: '1'.repeat(64) },
      },
    };
    const compression = {
      pVersion,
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
      parameters: { quality: 70 },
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
    return { roundDir, manifestSha256: byteDigest(manifestBytes) };
  };

  // 正例：合法缩小且有效 WEBP 容器 + 完整 P 凭证 + 自校验一致的 assets/manifest.json -> 通过
  const inPlaceOk = buildInPlaceRound('inplace-ok');
  assert.equal(inspectRound(inPlaceOk.roundDir).manifestSha256, inPlaceOk.manifestSha256);

  // 反例 5：from === to 同长度 1 字节篡改（体积未缩小）并把 assets/manifest.json + xdsite-manifest.json 全改自洽 -> 硬拦
  const inPlaceSameSize = buildInPlaceRound('inplace-same-size', ({ productDir, origWebp, compression, writeAssetManifest }) => {
    const mutated = Buffer.from(origWebp);
    mutated[mutated.length - 1] ^= 0x01;
    writeFileSync(join(productDir, 'assets/hero.webp'), mutated);
    writeAssetManifest(mutated);
    compression.inPlaceProofs['assets/hero.webp'].bytes = mutated.length;
    compression.inPlaceProofs['assets/hero.webp'].sha256 = byteDigest(mutated);
  });
  assert.throws(() => inspectRound(inPlaceSameSize.roundDir), /未发生有效体积缩减.*必须重新验收/);
  assert.throws(() => verifyDeployRound(inPlaceSameSize.roundDir, inPlaceSameSize.manifestSha256), /未发生有效体积缩减.*必须重新验收/);

  // 反例 6：from === to 塞入更短的非 WEBP 垃圾字节并把两份 manifest 全改自洽 -> 硬拦
  const inPlaceBadMagic = buildInPlaceRound('inplace-bad-magic', ({ productDir, compression, writeAssetManifest }) => {
    const junk = Buffer.from('not-a-webp');
    writeFileSync(join(productDir, 'assets/hero.webp'), junk);
    writeAssetManifest(junk);
    compression.inPlaceProofs['assets/hero.webp'].bytes = junk.length;
    compression.inPlaceProofs['assets/hero.webp'].sha256 = byteDigest(junk);
  });
  assert.throws(() => inspectRound(inPlaceBadMagic.roundDir), /不是有效 WEBP.*必须重新验收/);

  // 反例 7：from === to 缺 pVersion / inPlaceProofs 凭证试图豁免校验 -> 硬拦
  const inPlaceNoProof = buildInPlaceRound('inplace-no-proof', ({ compression }) => {
    delete compression.pVersion;
    delete compression.inPlaceProofs;
  });
  assert.throws(() => inspectRound(inPlaceNoProof.roundDir), /缺少已验 P 报告凭证.*必须重新验收/);

  // 反例 8：压缩轮次篡改 assets/manifest.json 1 字节并同步改 xdsite-manifest.json -> 硬拦
  const badAssetManifest = buildInPlaceRound('inplace-bad-asset-manifest', ({ productDir }) => {
    flipLastByte(join(productDir, 'assets/manifest.json'));
  });
  assert.throws(() => inspectRound(badAssetManifest.roundDir), /assets\/manifest\.json|JSON/);

  // 反例 9：原地压缩产物与 assets/manifest.json 摘要不一致（仅改 webp 和 xdsite-manifest.json）-> 硬拦
  const mismatchedAssetManifest = buildInPlaceRound('inplace-mismatch-asset-manifest', ({ productDir, compression }) => {
    const otherWebp = makeValidWebpBuffer(50, 0x55);
    writeFileSync(join(productDir, 'assets/hero.webp'), otherWebp);
    compression.inPlaceProofs['assets/hero.webp'].bytes = otherWebp.length;
    compression.inPlaceProofs['assets/hero.webp'].sha256 = byteDigest(otherWebp);
  });
  assert.throws(() => inspectRound(mismatchedAssetManifest.roundDir), /assets\/manifest\.json 条目与磁盘 SHA-256 不符.*必须重新验收/);
});
