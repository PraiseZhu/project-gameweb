import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { readRegular } from '../c-check/evidence.mjs';
import { validateFileManifest, verifyDeliveryFiles } from '../c-patch-fingerprint.mjs';
import { shellFiles } from '../../qa-shell/shell-files.mjs';
import { sha256Hex } from '../canonical.mjs';
import { inspectAcceptance, previewCases } from '../d-proof.mjs';
import { checkInputs, equal, fileHashes, need } from '../e-multilang/e-check.mjs';
import { isolatedOutputRoot } from '../e-multilang/e-build.mjs';
import { checkFApproved } from '../f-proof.mjs';
import { byteDigest, endFile, HANDOFF_CONSUMER, isDigest, PACK_FILES } from '../handoff-check.mjs';
import { buildDebugUi, compactContract } from '../debug-data.mjs';
import { recompressWithParams, P_REPORT, P_DEFAULTS } from '../p-compress/p-compress.mjs';

export const SITE_MANIFEST = 'xdsite-manifest.json';
const preview = new URL('../../xdsite/',import.meta.url);
export const json = (value) => Buffer.from(JSON.stringify(value,null,2) + '\n');

export function previewShellFiles(config,samples) {
  // entry 进壳 HTML：产品 iframe 初始 src 与 config.json 预取（xdsite-first-load 去串行链）。
  const files = shellFiles({remote:true,entry:config?.entry});
  files.set('config.json',json(config));
  files.set('samples.json',json(samples));
  return files;
}

// worker-template.js 的 qaFiles 白名单占位符按本轮实际产出的 qa-preview 文件清单替换——
// 手抄清单曾漏 qa-waivers.mjs（xdsite-toolbar.mjs 静态 import），线上模块图 404、QA 壳全空。
// 此后新增壳文件不需要再记得到 worker 模板里补名字。
export function renderWorkerTemplate(shellFileNames, templateBytes) {
  const template = Buffer.isBuffer(templateBytes) ? templateBytes.toString('utf8')
    : templateBytes ?? readFileSync(new URL('worker-template.js',preview),'utf8');
  const names = [...new Set(shellFileNames)].sort();
  need(names.every((name) => /^[\w.-]+$/.test(name)), 'qa-preview 文件名含意外字符，不能注入 worker 白名单');
  const list = names.map((name) => JSON.stringify(name)).join(',');
  const rendered = template.replace('/*QA_FILES*/', list + ',');
  need(rendered !== template, 'worker-template.js 缺 QA_FILES 占位符');
  return Buffer.from(rendered);
}

// 预览死资产裁剪（见 buildPreviewSite 调用点注释）。返回裁剪清单供测试/审计核对。
export function pruneDeadAssets(productDir) {
  const dropped = [];
  const walk = (dir, prefix = '') => {
    const out = [];
    for (const name of readdirSync(dir).sort()) {
      const rel = prefix ? prefix + '/' + name : name;
      const stat = lstatSync(join(dir, name));
      if (stat.isDirectory()) out.push(...walk(join(dir, name), rel));
      else if (stat.isFile()) out.push(rel);
    }
    return out;
  };
  const files = walk(productDir);
  const textTypes = /\.(html|css|js|json|svg|txt)$/i;
  const corpus = files
    .filter((file) => textTypes.test(file) && file !== 'assets/manifest.json' && file !== 'README.md')
    .map((file) => readFileSync(join(productDir, file), 'utf8'))
    .join('\n');
  for (const file of files) {
    if (!file.startsWith('assets/')) continue;
    if (file === 'assets/manifest.json') continue;
    // 字体许可文件不裁：体积小但承担再分发合规义务，预览包同样内嵌字体。
    if (file.endsWith('.license.txt')) continue;
    const isRetained = file.startsWith('assets/retained/');
    const referenced = corpus.includes(basename(file)) || corpus.includes(file);
    if (isRetained && referenced) {
      throw new Error('retained 溯源资产被页面文本直接引用，禁止裁剪：' + file + '；必须重新验收');
    }
    if (isRetained || !referenced) {
      rmSync(join(productDir, file));
      dropped.push({ path: file, reason: isRetained ? 'retained-source' : 'unreferenced' });
    }
  }
  // 裁空目录——产物不允许空目录存在。
  const sweep = (dir) => {
    for (const name of readdirSync(dir)) {
      const sub = join(dir, name);
      if (lstatSync(sub).isDirectory() && sweep(sub)) rmdirSync(sub);
    }
    return readdirSync(dir).length === 0;
  };
  for (const name of readdirSync(productDir)) {
    const sub = join(productDir, name);
    if (lstatSync(sub).isDirectory() && sweep(sub)) rmdirSync(sub);
  }
  return dropped;
}

export function plainPath(value) {
  need(typeof value === 'string' && value, '缺工作路径');
  const path = resolve(value);
  need(realpathSync(path) === path && !lstatSync(path).isSymbolicLink(), '禁止符号链接：' + value);
  return path;
}

// P 证据目录定位：--p-record 允许传 stage-record.json 文件路径或目录本身，
// 与 eRecord/fRecord/stripRecord 一贯的消费口径一致——CL1 用户手填的多半是文件。
export function pEvidenceRoot(pRecord) {
  const pPath = plainPath(pRecord);
  return lstatSync(pPath).isFile() ? dirname(pPath) : pPath;
}

export function inspectSiteSource(options) {
  const paths = ['approval','pagePack','check','handoffPack','assetsPack','eRecord','fRecord','stripRecord'];
  if (typeof options.consumerContract === 'string') paths.push('consumerContract');
  else options = { ...options,consumerContract:options.consumerContract ?? HANDOFF_CONSUMER };
  for (const key of paths) if (options[key]) {
    const path = plainPath(options[key]);
    need(!path.split('/').some((part) => /^xdsite-deploy\.r\d+$/.test(part)), '不能消费 xdsite 副本');
  }
  const { meta,targets,b3,inputs,overlayObligations } = checkInputs(options);
  const base = inspectAcceptance(options);
  // 单语预览轮：用户定「简中做完 → P 压缩 → 部署 xdsite 给人看 → 再做多语言」。
  // 显式传 monolingualPreview 才允许绕过 E/F：只消费 D 凭证 + 基础语言成品，
  // manifest 明确标记 monolingualPreview 并随带未消化的外语义务清单——
  // 终审签发（approveXdsite）拒绝此类轮次，deferred 义务不因走过此路而消掉。
  const monolingual = options.monolingualPreview === true || (typeof options.monolingualPreview === 'string' && options.monolingualPreview !== '' && options.monolingualPreview !== 'false');
  let root = options.pagePack;
  let approval = inputs[0];
  let files = base.binding.files;
  let languages = [meta.baseLanguage];
  let guide;
  if (targets.length && !monolingual) {
    const checked = checkFApproved(options.fRecord,{ ...options,expectedStage:'F',expectedOutputVersion:options.fVersion });
    need(checked.ok,checked.reason);
    ({ files,languages } = checked.manifest.binding);
    root = options.stripRecord ? dirname(options.stripRecord) : dirname(options.eRecord);
    guide = JSON.parse(readRegular(dirname(options.eRecord),'locale-guide.json'));
    guide = Object.fromEntries(Object.entries(guide).filter(([lang]) => languages.includes(lang)));
    const { kind,version,digest } = checked.record.output;
    approval = { kind,version,digest,scopeVersion:options.scopeVersion };
  } else {
    need(!['eRecord','eVersion','fRecord','fVersion','stripRecord','stripVersion'].some((key) => options[key] !== undefined), '单语不能消费 E/F');
    if (monolingual) need(languages.length === 1, '单语预览轮只含基础语言');
  }
  verifyDeliveryFiles(join(root,'page'),files,{
    prefix:'page/',
    label:'XD Sites 原成品目录',
    messagePrefix:'原成品文件集合或 SHA 漂移',
  });
  const project = b3.manifest.scope.fileKey + ':' + b3.manifest.scope.nodeId;
  const binding = { project,approval,d:inputs[0],c:base.binding.checkDigest,pageVersion:options.pageVersion,languages,files };
  const fingerprint = sha256Hex(binding);
  const samples = JSON.parse(b3.payloads.get(PACK_FILES.samples)).samples.filter((row) => row.testData === true);
  const config = { entry:meta.baseLanguage + '.html',language:meta.baseLanguage,fingerprint,
    nodes:meta.nodes.map(({ end,module,nodeId,domId,role }) => ({ end,module,nodeId,domId,role })),
    cases:previewCases(meta),
    states:[{ id:'real',label:'真实配置' },...samples.map((sample,index) => ({ id:'sample-' + index,label:sample.id, caption:sample.label ?? sample.coverage?.label ?? sample.scenario }))],
    capabilities:{ imageUpload:false },
    dataContract:compactContract(JSON.parse(b3.payloads.get(PACK_FILES.dataContract)), JSON.parse(b3.payloads.get(PACK_FILES.obligations)), Object.fromEntries((b3.ends ?? []).map((end) => [end, JSON.parse(b3.payloads.get(endFile(end))).inventory]))),
    debugUi:buildDebugUi({ dataContract:JSON.parse(b3.payloads.get(PACK_FILES.dataContract)), obligations:JSON.parse(b3.payloads.get(PACK_FILES.obligations)), inventories:Object.fromEntries((b3.ends ?? []).map((end) => [end, JSON.parse(b3.payloads.get(endFile(end))).inventory])), page:meta }),
    ...(guide ? { languages,guide } : {}) };
  const sources = paths.filter((key) => options[key]).map((key) => ['approval','check','eRecord','fRecord','stripRecord'].includes(key)
    ? dirname(resolve(options[key])) : resolve(options[key]));
  let compression;
  if (options.pRecord) {
    // pRecord 允许传 stage-record.json 文件路径（与 eRecord/fRecord 同口径）或证据目录。
    const pRoot = pEvidenceRoot(options.pRecord);
    const report = JSON.parse(readRegular(pRoot,P_REPORT));
    const { version,subsetText } = report;
    need(version === options.pVersion && isDigest(version)
      && sha256Hex({ ...report, version: undefined, subsetText: undefined }) === version
      && report.schema === 'onepage-p-preview-compress/v1' && report.result?.overBudget === false
      && typeof subsetText === 'string' && subsetText.length > 0,'P 压缩报告版本或内容不符');
    need(report.binding?.pageVersion === binding.pageVersion,'P 报告不绑定当前成品版本');
    compression = {
      pVersion: version,
      parameters: report.parameters,
      subsetText,
      estimateBytes: report.result.estimateBytes,
      budgetBytes: report.parameters?.budgetBytes ?? P_DEFAULTS.budgetBytes,
      pImagesByPath: new Map(
        (report.images ?? [])
          .filter((item) => item?.action === 'compressed' && typeof item.path === 'string' && isDigest(item.sha256))
          .map((item) => [item.path, { from: item.from, bytes: item.bytes, bytesBefore: item.bytesBefore, sha256: item.sha256 }]),
      ),
    };
  }
  return { binding,fingerprint,config,samples,root,sources,...(compression ? { compression } : {}),
    ...(monolingual ? { monolingualPreview:true,deferredForeignObligations:overlayObligations ?? [] } : {}) };
}

const COMPRESSIBLE_IMAGE = /\.(png|webp)$/i;
const COMPRESSIBLE_FONT = /\.(ttf|otf|woff|woff2)$/i;
const COMPRESS_TEXTLIKE = /\.(html|css|js|json|txt|md|svg)$/i;
const PRUNE_TEXTLIKE = /\.(html|css|js|json|svg|txt)$/i;

function compareWalkOrder(a, b) {
  const aParts = a.split('/');
  const bParts = b.split('/');
  const len = Math.min(aParts.length, bParts.length);
  for (let i = 0; i < len; i++) {
    if (aParts[i] !== bParts[i]) return aParts[i] < bParts[i] ? -1 : 1;
  }
  return aParts.length - bParts.length;
}

function orderCompressionRenames(pairs) {
  const images = pairs.filter(([fromRel]) => COMPRESSIBLE_IMAGE.test(fromRel)).sort((a, b) => compareWalkOrder(a[0], b[0]));
  const fonts = pairs.filter(([fromRel]) => !COMPRESSIBLE_IMAGE.test(fromRel)).sort((a, b) => compareWalkOrder(a[0], b[0]));
  return [...images, ...fonts];
}

function replayCompressTextRewrite(text, orderedPairs) {
  let out = text;
  for (const [fromRel, toRel] of orderedPairs) {
    for (const [needle, replacement] of [[fromRel, toRel], [basename(fromRel), basename(toRel)]]) {
      if (out.includes(needle)) out = out.split(needle).join(replacement);
    }
  }
  return out;
}

function computeTextRewritePreserves(beforeText, orderedPairs) {
  let cur = beforeText;
  const preserves = {};
  for (let step = 0; step < orderedPairs.length; step++) {
    const [fromRel, toRel] = orderedPairs[step];
    const fromBase = basename(fromRel);
    const toBase = basename(toRel);
    const keptOrdinals = [];
    if (cur.includes(toBase)) {
      let idx = 0;
      let postOrdinal = 0;
      while (idx < cur.length) {
        const fromPos = cur.indexOf(fromBase, idx);
        const toPos = cur.indexOf(toBase, idx);
        if (fromPos < 0 && toPos < 0) break;
        if (fromPos >= 0 && (toPos < 0 || fromPos < toPos)) {
          idx = fromPos + fromBase.length;
          postOrdinal += 1;
        } else {
          keptOrdinals.push(postOrdinal);
          idx = toPos + toBase.length;
          postOrdinal += 1;
        }
      }
    }
    if (keptOrdinals.length) preserves[String(step)] = keptOrdinals;
    for (const [needle, replacement] of [[fromRel, toRel], [fromBase, toBase]]) {
      if (cur.includes(needle)) cur = cur.split(needle).join(replacement);
    }
  }
  return Object.keys(preserves).length ? preserves : null;
}

function reverseCompressTextRewrite(actualText, orderedPairs, preserveByStep = null) {
  let cur = actualText;
  for (let step = orderedPairs.length - 1; step >= 0; step--) {
    const [fromRel, toRel] = orderedPairs[step];
    const fromBase = basename(fromRel);
    const toBase = basename(toRel);
    const preserveList = preserveByStep?.[String(step)];
    if (preserveList !== undefined) {
      need(
        Array.isArray(preserveList) && preserveList.every((n) => Number.isSafeInteger(n) && n >= 0),
        '压缩文本改写保留位置证明格式非法；必须重新验收',
      );
    }
    const preserveSet = preserveList ? new Set(preserveList) : null;
    if (!cur.includes(toBase)) continue;
    if (!preserveSet || preserveSet.size === 0) {
      cur = cur.split(toBase).join(fromBase);
      continue;
    }
    let out = '';
    let idx = 0;
    let ordinal = 0;
    while (idx < cur.length) {
      const pos = cur.indexOf(toBase, idx);
      if (pos < 0) {
        out += cur.slice(idx);
        break;
      }
      out += cur.slice(idx, pos);
      out += preserveSet.has(ordinal) ? toBase : fromBase;
      idx = pos + toBase.length;
      ordinal += 1;
    }
    cur = out;
  }
  return cur;
}

function isValidWebpBytes(bytes) {
  return Buffer.isBuffer(bytes)
    && bytes.length >= 12
    && bytes.subarray(0, 4).toString('ascii') === 'RIFF'
    && bytes.subarray(8, 12).toString('ascii') === 'WEBP'
    && bytes.readUInt32LE(4) + 8 === bytes.length;
}

function verifyCompressedAssetManifest(productDir, actualProductFiles, bindingProductFiles, mapping) {
  if (!Object.hasOwn(actualProductFiles, 'assets/manifest.json')) return null;
  const manifestBytes = readRegular(productDir, 'assets/manifest.json');
  const parsed = JSON.parse(manifestBytes.toString('utf8'));
  const { version, ...body } = parsed;
  need(
    isDigest(version) && version === sha256Hex(body),
    '压缩副本 assets/manifest.json 自校验摘要不符；必须重新验收',
  );
  const mappedFromByTarget = new Map(Object.entries(mapping).map(([fromRel, toRel]) => [toRel, fromRel]));
  const byPath = new Map();
  for (const list of [parsed.assets ?? [], parsed.fonts ?? []]) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (!item || typeof item.path !== 'string') continue;
      byPath.set(item.path, item);
      if (Object.hasOwn(actualProductFiles, item.path)) {
        const disk = actualProductFiles[item.path];
        const mappedFrom = mappedFromByTarget.get(item.path);
        const matchesDisk = item.bytes === disk.bytes && item.sha256 === disk.sha256;
        // 跨扩展名重命名（from !== to）时，p-compress 会先按文本把 assets/manifest.json 里的旧路径替换为新路径，
        // 导致未标记 pCompressed 的条目可能保留原绑定文件的 bytes/sha256；原地重压（from === to）与未重命名条目必须严格匹配磁盘。
        const orig = mappedFrom && mappedFrom !== item.path ? bindingProductFiles[mappedFrom] : null;
        const matchesRenamedOrig = !item.pCompressed && orig && item.bytes === orig.bytes && item.sha256 === orig.sha256;
        need(
          matchesDisk || matchesRenamedOrig,
          `压缩副本 assets/manifest.json 条目与磁盘 SHA-256 不符：${item.path}；必须重新验收`,
        );
      }
    }
  }
  if (Object.keys(mapping).length === 0 && !parsed.pCompressed) {
    const orig = bindingProductFiles['assets/manifest.json'];
    const actual = actualProductFiles['assets/manifest.json'];
    need(
      orig && actual.bytes === orig.bytes && actual.sha256 === orig.sha256,
      '压缩副本中未发生重压的 assets/manifest.json 发生字节漂移；必须重新验收',
    );
  }
  return { parsed, byPath };
}

function legalCompressionRename(fromRel, toRel) {
  if (typeof fromRel !== 'string' || typeof toRel !== 'string') return false;
  if (COMPRESSIBLE_IMAGE.test(fromRel)) {
    return toRel === fromRel.replace(COMPRESSIBLE_IMAGE, '.webp');
  }
  if (COMPRESSIBLE_FONT.test(fromRel) && !fromRel.endsWith('.pack.woff2') && !fromRel.endsWith('.license.txt')) {
    return toRel === fromRel.replace(COMPRESSIBLE_FONT, '') + '.pack.woff2';
  }
  return false;
}

function verifyPrunedAssets(prunedList, productDir, bindingProductFiles, actualProductFiles, mapping) {
  need(Array.isArray(prunedList), '预览死资产裁剪清单格式非法；必须重新验收');
  const mappingRenameTargets = new Map();
  for (const [fromRel, toRel] of Object.entries(mapping ?? {})) {
    if (fromRel !== toRel && Object.hasOwn(bindingProductFiles, fromRel) && legalCompressionRename(fromRel, toRel)) {
      if (!mappingRenameTargets.has(toRel)) mappingRenameTargets.set(toRel, []);
      mappingRenameTargets.get(toRel).push(fromRel);
    }
  }
  const seen = new Set();
  const mustCheckUnreferenced = [];
  for (const rel of prunedList) {
    need(
      typeof rel === 'string' && rel.startsWith('assets/') && rel !== 'assets/manifest.json' && !rel.endsWith('.license.txt'),
      `预览裁剪清单包含不可裁剪路径：${rel}；必须重新验收`,
    );
    need(!seen.has(rel), `预览裁剪清单包含重复路径：${rel}；必须重新验收`);
    seen.add(rel);
    need(Object.hasOwn(bindingProductFiles, rel), `预览裁剪路径不在原绑定成品内：${rel}；必须重新验收`);
    need(!Object.hasOwn(mapping, rel), `预览裁剪路径与压缩映射冲突：${rel}；必须重新验收`);
    const reuseSources = !rel.startsWith('assets/retained/') ? (mappingRenameTargets.get(rel) ?? []) : [];
    const reusedByUniqueRename = reuseSources.length === 1;
    if (reusedByUniqueRename) {
      // 合法场景：原绑定中的死资产（如未引用 hero.webp）先被裁剪，随后活源（如 hero.png）重压并改名落到同路径
      if (Object.hasOwn(actualProductFiles, rel)) {
        const actual = actualProductFiles[rel];
        const orig = bindingProductFiles[rel];
        need(
          !(actual.bytes === orig.bytes && actual.sha256 === orig.sha256),
          `已声明裁剪的死资产未被压缩产物替换，仍残留原文件：${rel}；必须重新验收`,
        );
      }
    } else {
      need(!Object.hasOwn(actualProductFiles, rel), `已声明裁剪的死资产仍残留在副本中：${rel}；必须重新验收`);
      mustCheckUnreferenced.push(rel);
    }
  }
  if (mustCheckUnreferenced.length) {
    const corpus = Object.keys(actualProductFiles)
      .filter((rel) => PRUNE_TEXTLIKE.test(rel) && rel !== 'assets/manifest.json' && rel !== 'README.md')
      .map((rel) => readRegular(productDir, rel).toString('utf8'))
      .join('\n');
    for (const rel of mustCheckUnreferenced) {
      need(
        !corpus.includes(basename(rel)) && !corpus.includes(rel),
        `被页面引用的资产不可按死资产裁剪：${rel}；必须重新验收`,
      );
    }
  }
  return seen;
}

function verifyBoundProductFiles(roundDir, manifest, roundFiles) {
  const rawBindingFiles = manifest.binding?.files;
  need(rawBindingFiles && typeof rawBindingFiles === 'object' && !Array.isArray(rawBindingFiles) && Object.keys(rawBindingFiles).length > 0,
    '预览清单缺原成品绑定文件清单；必须重新验收');
  const bindingProductFiles = {};
  for (const [key, meta] of Object.entries(rawBindingFiles)) {
    need(key.startsWith('page/') && key.length > 5, `原成品绑定路径缺少 page/ 前缀：${key}；必须重新验收`);
    bindingProductFiles[key.slice(5)] = meta;
  }
  validateFileManifest(bindingProductFiles, { label: 'XD Sites 原成品绑定清单' });

  const productDir = join(roundDir, 'assets', 'product');
  const actualProductFiles = Object.fromEntries(
    Object.entries(roundFiles)
      .filter(([key]) => key.startsWith('assets/product/'))
      .map(([key, meta]) => [key.slice('assets/product/'.length), meta]),
  );
  need(Object.keys(actualProductFiles).length > 0, '预览副本缺成品文件；必须重新验收');

  if (!manifest.compression) {
    const pruned = manifest.prunedAssets ?? [];
    if (pruned.length) {
      const prunedSet = verifyPrunedAssets(pruned, productDir, bindingProductFiles, actualProductFiles, {});
      const expected = Object.fromEntries(
        Object.entries(bindingProductFiles).filter(([rel]) => !prunedSet.has(rel)),
      );
      verifyDeliveryFiles(productDir, expected, {
        label: 'XD Sites 预览产品副本',
        messagePrefix: '副本与已验原成品不一致',
      });
    } else {
      verifyDeliveryFiles(productDir, manifest.binding.files, {
        prefix: 'page/',
        label: 'XD Sites 预览产品副本',
        messagePrefix: '副本与已验原成品不一致',
      });
    }
    return;
  }

  const compression = manifest.compression;
  need(compression && typeof compression === 'object' && !Array.isArray(compression), '压缩元数据格式非法；必须重新验收');
  const observedProductBytes = Object.values(actualProductFiles).reduce((sum, meta) => sum + meta.bytes, 0);
  need(
    Number.isSafeInteger(compression.actualBytes) && compression.actualBytes >= 0
    && Number.isSafeInteger(compression.estimateBytes) && compression.estimateBytes >= 0
    && Number.isSafeInteger(compression.budgetBytes) && compression.budgetBytes > 0,
    '压缩副本字节统计元数据非法；必须重新验收',
  );
  need(
    compression.actualBytes === observedProductBytes,
    `压缩副本 actualBytes 与磁盘实际字节数不符（声明 ${compression.actualBytes}，实际 ${observedProductBytes}）；必须重新验收`,
  );
  need(
    observedProductBytes <= compression.estimateBytes && observedProductBytes <= compression.budgetBytes,
    '压缩副本超出 P 预估或预算',
  );

  const mapping = compression.mapping ?? {};
  need(mapping && typeof mapping === 'object' && !Array.isArray(mapping), '压缩重命名映射格式非法；必须重新验收');
  const prunedSet = verifyPrunedAssets(
    compression.pruned ?? manifest.prunedAssets ?? [],
    productDir,
    bindingProductFiles,
    actualProductFiles,
    mapping,
  );

  const mappedTargets = new Map();
  const renamedPairs = [];
  for (const [fromRel, toRel] of Object.entries(mapping)) {
    need(Object.hasOwn(bindingProductFiles, fromRel), `压缩映射源路径不在原绑定成品内：${fromRel}；必须重新验收`);
    need(legalCompressionRename(fromRel, toRel), `压缩重命名映射包含非法路径变换：${fromRel} -> ${toRel}；必须重新验收`);
    need(
      !mappedTargets.has(toRel),
      `压缩重命名映射目标冲突（多源映射到同一目标 ${toRel}：${mappedTargets.get(toRel)} 与 ${fromRel}）；必须重新验收`,
    );
    if (fromRel !== toRel) {
      need(
        !Object.hasOwn(bindingProductFiles, toRel) || prunedSet.has(toRel),
        `压缩重命名映射目标与原绑定文件冲突（${fromRel} -> ${toRel} 覆盖已绑定源 ${toRel}）；必须重新验收`,
      );
      need(!Object.hasOwn(actualProductFiles, fromRel), `压缩副本残留未压缩源文件：${fromRel}；必须重新验收`);
      renamedPairs.push([fromRel, toRel]);
    }
    need(Object.hasOwn(actualProductFiles, toRel), `压缩副本缺压缩产物：${toRel}；必须重新验收`);
    mappedTargets.set(toRel, fromRel);
  }

  const expectedSourcesByTarget = new Map();
  for (const origRel of Object.keys(bindingProductFiles)) {
    if (prunedSet.has(origRel)) continue;
    const target = Object.hasOwn(mapping, origRel) ? mapping[origRel] : origRel;
    need(
      !expectedSourcesByTarget.has(target),
      `压缩副本存在多源合入同一目标路径的绑定丢失（${expectedSourcesByTarget.get(target)} 与 ${origRel} -> ${target}）；必须重新验收`,
    );
    expectedSourcesByTarget.set(target, origRel);
  }
  const missing = [...expectedSourcesByTarget.keys()].filter((rel) => !Object.hasOwn(actualProductFiles, rel)).sort();
  const extra = Object.keys(actualProductFiles).filter((rel) => !expectedSourcesByTarget.has(rel)).sort();
  if (missing.length || extra.length) {
    const detail = [
      missing.length ? `缺失(${missing.length}): ${missing.join(', ')}` : '',
      extra.length ? `新增未登记(${extra.length}): ${extra.join(', ')}` : '',
    ].filter(Boolean).join('；');
    throw new Error(`压缩副本与原绑定页面结构不一致（${detail}）；必须重新验收`);
  }

  const orderedRenames = orderCompressionRenames(renamedPairs);
  const assetManifestInfo = verifyCompressedAssetManifest(productDir, actualProductFiles, bindingProductFiles, mapping);
  const textRewritePreserves = compression.textRewritePreserves ?? null;
  if (textRewritePreserves !== null) {
    need(
      typeof textRewritePreserves === 'object' && !Array.isArray(textRewritePreserves),
      '压缩文本改写证明格式非法；必须重新验收',
    );
  }
  const inPlaceProofs = compression.inPlaceProofs ?? null;
  if (inPlaceProofs !== null) {
    need(typeof inPlaceProofs === 'object' && !Array.isArray(inPlaceProofs), '原地压缩证明格式非法；必须重新验收');
  }

  for (const [rel, actualMeta] of Object.entries(actualProductFiles)) {
    if (rel === 'assets/manifest.json') continue;
    const mappedFrom = mappedTargets.get(rel);
    if (mappedFrom !== undefined) {
      // 跨扩展名重命名（.png -> .webp / font -> .pack.woff2）与原地重压（.webp -> .webp）分开核验
      if (mappedFrom !== rel) continue;
      // 原地压缩（from === to）绝不跳过校验：仅允许 .webp 且必须严格缩小、有效 WEBP 容器、具备 P 压缩绑定证明
      const origMeta = bindingProductFiles[rel];
      need(origMeta && rel.toLowerCase().endsWith('.webp'), `原地压缩映射仅允许原绑定 .webp 文件：${rel}；必须重新验收`);
      need(
        actualMeta.bytes < origMeta.bytes && actualMeta.sha256 !== origMeta.sha256,
        `原地压缩产物未发生有效体积缩减（禁止同长度/1字节篡改绕过）：${rel}；必须重新验收`,
      );
      const diskBytes = readRegular(productDir, rel);
      need(isValidWebpBytes(diskBytes), `原地压缩产物不是有效 WEBP 图像：${rel}；必须重新验收`);
      need(
        isDigest(compression.pVersion) && inPlaceProofs && Object.hasOwn(inPlaceProofs, rel),
        `原地压缩映射缺少已验 P 报告凭证（pVersion/inPlaceProofs）：${rel}；必须重新验收`,
      );
      const proof = inPlaceProofs[rel];
      need(
        proof && typeof proof === 'object' && !Array.isArray(proof)
        && proof.bytesBefore === origMeta.bytes && proof.sha256Before === origMeta.sha256
        && proof.bytes === actualMeta.bytes && proof.sha256 === actualMeta.sha256,
        `原地压缩证明与原绑定或磁盘 SHA-256 不一致：${rel}；必须重新验收`,
      );
      if (assetManifestInfo?.byPath.has(rel)) {
        const item = assetManifestInfo.byPath.get(rel);
        need(
          item.pCompressed === true && item.bytes === actualMeta.bytes && item.sha256 === actualMeta.sha256,
          `原地压缩产物与 assets/manifest.json 的 pCompressed 记录不符：${rel}；必须重新验收`,
        );
      }
      continue;
    }

    const origMeta = bindingProductFiles[rel];
    need(origMeta, `压缩副本包含未绑定路径：${rel}；必须重新验收`);
    const mayRewriteText = orderedRenames.length > 0 && COMPRESS_TEXTLIKE.test(rel);
    if (!mayRewriteText) {
      need(
        actualMeta.bytes === origMeta.bytes && actualMeta.sha256 === origMeta.sha256,
        `压缩副本中不可变文件与原绑定 SHA-256 不符：${rel}；必须重新验收`,
      );
      continue;
    }
    if (actualMeta.bytes !== origMeta.bytes || actualMeta.sha256 !== origMeta.sha256) {
      const actualBytes = readRegular(productDir, rel);
      const actualText = actualBytes.toString('utf8');
      const preserveByStep = textRewritePreserves?.[rel] ?? null;
      const recoveredText = reverseCompressTextRewrite(actualText, orderedRenames, preserveByStep);
      const recoveredBytes = Buffer.from(recoveredText, 'utf8');
      need(
        recoveredBytes.length === origMeta.bytes && byteDigest(recoveredBytes) === origMeta.sha256,
        `压缩副本中文本文件与原绑定 SHA-256 确定性重放不符（禁止自洽篡改）：${rel}；必须重新验收`,
      );
      const expectedCompressed = Buffer.from(replayCompressTextRewrite(recoveredText, orderedRenames), 'utf8');
      need(
        expectedCompressed.equals(actualBytes),
        `压缩副本中文本文件未严格遵循确定性引用替换规则：${rel}；必须重新验收`,
      );
    }
  }
}

export function inspectRound(directory) {
  const roundDir = plainPath(directory);
  const match = /^xdsite-deploy\.r([1-9]\d*)$/.exec(basename(roundDir));
  need(match && Number.isSafeInteger(Number(match[1])), '必须使用已发布的 xdsite 轮次目录');
  const bytes = readRegular(roundDir,SITE_MANIFEST);
  const manifest = JSON.parse(bytes);
  need(manifest.schema === 'onepage-xdsite-preview/v1' && manifest.round === Number(match[1])
    && sha256Hex(manifest.binding) === manifest.fingerprint, '预览清单或文件集合/SHA 漂移；必须重新验收');
  const { files } = verifyDeliveryFiles(roundDir,manifest.files,{
    ignore:[SITE_MANIFEST],
    label:'XD Sites 预览轮次目录',
    messagePrefix:'预览清单或文件集合/SHA 漂移',
  });
  if (manifest.monolingualPreview === true) {
    need(manifest.binding.languages.length === 1, '单语预览轮语言集合不合法');
    need(Array.isArray(manifest.deferredForeignObligations), '单语预览轮缺外语义务清单');
  }
  verifyBoundProductFiles(roundDir, manifest, files);
  return { roundDir,manifest,manifestSha256:byteDigest(bytes) };
}

export function buildPreviewSite(options) {
  const source = inspectSiteSource(options);
  const parent = isolatedOutputRoot(plainPath(options.output),source.sources);
  const lock = join(parent,'.xdsite-build-lock');
  mkdirSync(lock);
  try {
    const previous = readdirSync(parent).map((name) => /^xdsite-deploy\.r([1-9]\d*)$/.exec(name)).filter(Boolean);
    const round = previous.reduce((max,match) => Math.max(max,Number(match[1])),0) + 1;
    need(Number.isSafeInteger(round),'预览轮次超出范围');
    const roundDir = join(parent,'xdsite-deploy.r' + round);
    const scratch = mkdtempSync(join(parent,'.xdsite-writing-'));
    function put(path,bytes) {
      const target = join(scratch,path);
      mkdirSync(dirname(target),{ recursive:true });
      writeFileSync(target,bytes,{ flag:'wx' });
    }
    try {
      verifyDeliveryFiles(join(source.root,'page'),source.binding.files,{
        prefix:'page/',
        label:'XD Sites 构建前原成品目录',
        messagePrefix:'复制前原成品漂移',
      });
      for (const [file,hash] of Object.entries(source.binding.files)) {
        const bytes = readRegular(source.root,file);
        need(hash.bytes === bytes.length && hash.sha256 === byteDigest(bytes),'复制期间原成品漂移：' + file + '；必须重新验收');
        put('assets/product/' + file.slice(5),bytes);
      }
      // 预览死资产裁剪（xdsite-first-load）：只影响部署包，不动原成品与验收凭证。
      // 1) assets/retained/** 是 C1 溯源原件（Figma PNG 原图等），页面/配置/样例/运行时
      //    均不引用——纯部署体积；预览包不应背它。
      // 2) 其余资产按「basename 是否出现在任一静态文本（html/css/js/json/svg，
      //    manifest.json 除外——它登记全部资产，扫它等于白名单）」判定；运行时不拼接
      //    本地资产路径（动态图只走 http 外链），未命中即死资产。覆盖多语言 html——
      //    各语言 html 引用的 lang 变体图按各自语言页命中，不受伤。
      const pruned = pruneDeadAssets(join(scratch,'assets/product')).map((row) => row.path).sort();
      let compressionEvidence;
      if (source.compression) {
        const productDir = join(scratch,'assets/product');
        const beforeCompress = fileHashes(productDir);
        const beforeTexts = new Map();
        for (const rel of Object.keys(beforeCompress)) {
          if (COMPRESS_TEXTLIKE.test(rel) && rel !== 'assets/manifest.json') {
            beforeTexts.set(rel, readRegular(productDir, rel).toString('utf8'));
          }
        }
        const plannedTargets = new Map();
        for (const rel of Object.keys(beforeCompress)) {
          let target = rel;
          if (COMPRESSIBLE_IMAGE.test(rel)) target = rel.replace(COMPRESSIBLE_IMAGE, '.webp');
          else if (COMPRESSIBLE_FONT.test(rel) && !rel.endsWith('.pack.woff2') && !rel.endsWith('.license.txt')) {
            target = rel.replace(COMPRESSIBLE_FONT, '') + '.pack.woff2';
          }
          need(
            !plannedTargets.has(target),
            `压缩目标路径冲突（${plannedTargets.get(target)} 与 ${rel} 均映射到 ${target}）；必须重新验收`,
          );
          plannedTargets.set(target, rel);
        }
        recompressWithParams(productDir,{ parameters:source.compression.parameters,subsetText:source.compression.subsetText },{ python:options.python });
        const afterCompress = fileHashes(productDir);
        const mapping = {};
        const inPlaceProofs = {};
        for (const rel of Object.keys(beforeCompress)) {
          if (COMPRESSIBLE_IMAGE.test(rel)) {
            const target = rel.replace(COMPRESSIBLE_IMAGE, '.webp');
            if (target !== rel && !Object.hasOwn(afterCompress, rel) && Object.hasOwn(afterCompress, target)) {
              mapping[rel] = target;
            } else if (target === rel && Object.hasOwn(afterCompress, rel) && afterCompress[rel].sha256 !== beforeCompress[rel].sha256) {
              mapping[rel] = rel;
              const pImg = source.compression.pImagesByPath?.get(rel);
              if (pImg) {
                need(
                  afterCompress[rel].bytes === pImg.bytes && afterCompress[rel].sha256 === pImg.sha256,
                  `原地压缩产物与 P 报告记录不一致：${rel}；必须重新验收`,
                );
              }
              inPlaceProofs[rel] = {
                bytesBefore: beforeCompress[rel].bytes,
                sha256Before: beforeCompress[rel].sha256,
                bytes: afterCompress[rel].bytes,
                sha256: afterCompress[rel].sha256,
              };
            }
          } else if (COMPRESSIBLE_FONT.test(rel) && !rel.endsWith('.pack.woff2') && !rel.endsWith('.license.txt')) {
            const target = rel.replace(COMPRESSIBLE_FONT, '') + '.pack.woff2';
            if (!Object.hasOwn(afterCompress, rel) && Object.hasOwn(afterCompress, target)) {
              mapping[rel] = target;
            }
          }
        }
        const orderedRenames = orderCompressionRenames(Object.entries(mapping).filter(([fromRel, toRel]) => fromRel !== toRel));
        const textRewritePreserves = {};
        if (orderedRenames.length) {
          for (const [rel, beforeText] of beforeTexts) {
            if (!Object.hasOwn(afterCompress, rel)) continue;
            if (afterCompress[rel].sha256 === beforeCompress[rel].sha256 && afterCompress[rel].bytes === beforeCompress[rel].bytes) continue;
            const preserves = computeTextRewritePreserves(beforeText, orderedRenames);
            if (preserves) textRewritePreserves[rel] = preserves;
          }
        }
        const actualBytes = Object.values(afterCompress).reduce((sum, entry) => sum + entry.bytes, 0);
        need(actualBytes <= source.compression.estimateBytes && actualBytes <= source.compression.budgetBytes,
          'XD Site 重压结果超出 P 预估或预算：实际 ' + actualBytes + '，预估 ' + source.compression.estimateBytes + '，预算 ' + source.compression.budgetBytes);
        compressionEvidence = {
          pVersion: source.compression.pVersion,
          estimateBytes:source.compression.estimateBytes,
          budgetBytes:source.compression.budgetBytes,
          actualBytes,
          parameters:source.compression.parameters,
          mapping,
          ...(Object.keys(inPlaceProofs).length ? { inPlaceProofs } : {}),
          ...(Object.keys(textRewritePreserves).length ? { textRewritePreserves } : {}),
          ...(pruned.length ? { pruned } : {}),
        };
      }
      const shell = previewShellFiles({ ...source.config,siteRound:round },source.samples);
      for (const [file,bytes] of shell) put('assets/qa-preview/' + file,bytes);
      put('worker-template.js',renderWorkerTemplate(shell.keys()));
      const manifest = { schema:'onepage-xdsite-preview/v1',round,binding:source.binding,fingerprint:source.fingerprint,
        ...(source.monolingualPreview ? { monolingualPreview:true,deferredForeignObligations:source.deferredForeignObligations } : {}),
        ...(!compressionEvidence && pruned.length ? { prunedAssets:pruned } : {}),
        ...(compressionEvidence ? { compression:compressionEvidence } : {}),files:fileHashes(scratch) };
      const bytes = json(manifest);
      put(SITE_MANIFEST,bytes);
      const stagedFiles = verifyDeliveryFiles(scratch,manifest.files,{ ignore:[SITE_MANIFEST],label:'XD Sites 待发布轮次目录' }).files;
      verifyBoundProductFiles(scratch,manifest,stagedFiles);
      need(inspectSiteSource(options).fingerprint === source.fingerprint,'构建期间原验收凭证漂移；必须重新验收');
      options.beforePublish?.(join(roundDir,SITE_MANIFEST),bytes);
      renameSync(scratch,roundDir);
      return { status:'pass',roundDir,manifestSha256:byteDigest(bytes) };
    } finally { rmSync(scratch,{ recursive:true,force:true }); }
  } finally { rmdirSync(lock); }
}
