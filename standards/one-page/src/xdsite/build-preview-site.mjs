import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { readRegular } from '../c-check/evidence.mjs';
import { validateFileManifest, verifyDeliveryFiles } from '../c-patch-fingerprint.mjs';
import { describeReviewShell } from '../review-shell.mjs';
import { shellFiles, SHELL_VERSION } from '../../qa-shell/shell-files.mjs';
import { sha256Hex } from '../canonical.mjs';
import { inspectAcceptance, previewCases } from '../d-proof.mjs';
import { checkInputs, equal, fileHashes, need } from '../e-multilang/e-check.mjs';
import { isolatedOutputRoot } from '../e-multilang/e-build.mjs';
import { checkFApproved, F_KIND } from '../f-proof.mjs';
import { byteDigest, endFile, HANDOFF_CONSUMER, isDigest, PACK_FILES } from '../handoff-check.mjs';
import { buildDebugUi, compactContract } from '../debug-data.mjs';
import { recompressWithParams, P_REPORT, P_DEFAULTS } from '../p-compress/p-compress.mjs';

export const SITE_MANIFEST = 'xdsite-manifest.json';
const preview = new URL('../../xdsite/',import.meta.url);
export const json = (value) => Buffer.from(JSON.stringify(value,null,2) + '\n');

function normalizePreviewCommentConfig(config) {
  const commentApi = typeof config?.commentApi === 'string' && config.commentApi.startsWith('/') && !config.commentApi.startsWith('//')
    ? config.commentApi : '/api/qa-comments';
  const commentPageId = typeof config?.commentPageId === 'string' && config.commentPageId.trim()
    ? config.commentPageId.trim()
    : 'onepage-' + String(config?.fingerprint || 'preview').slice(0, 24) + (config?.siteRound ? '-r' + config.siteRound : '');
  return { commentApi, commentPageId };
}

function siteReview(config, source) {
  return describeReviewShell(config, 'xdsite:build', {
    monolingualPreview: source.monolingualPreview === true,
    compressed: Boolean(source.compression),
  });
}

function verifySiteReview(manifest, config, source) {
  // 旧轮次没有来源字段，沿用其原有验包规则，不补写当前版本。
  const recorded = Object.hasOwn(manifest, 'reviewShell');
  if (!recorded && !Object.hasOwn(config, 'reviewShellVersion')) return;
  need(recorded && config.reviewShellVersion === SHELL_VERSION
    && equal(manifest.reviewShell, siteReview(config, source)),
    '工具栏来源记录与模板、配置或轮次不一致，请重新构建预览');
}

export function previewShellFiles(config,samples) {
  // entry 进壳 HTML：产品 iframe 初始 src 与 config.json 预取（xdsite-first-load 去串行链）。
  // 同源共享评论配置：commentApi 固定走同源相对路径，commentPageId 稳定隔离页面与轮次。
  const normalizedConfig = config && typeof config === 'object' ? {
    ...config,
    ...normalizePreviewCommentConfig(config),
  } : config;
  const files = shellFiles({remote:true,entry:normalizedConfig?.entry,pageId:normalizedConfig?.reviewShellVersion && normalizedConfig.commentPageId});
  files.set('config.json',json(normalizedConfig));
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
    sources.push(pEvidenceRoot(options.pRecord));
    compression = readVerifiedPReport(options.pRecord, options.pVersion);
    need(compression.pReportBody.binding?.pageVersion === binding.pageVersion, 'P 报告不绑定当前成品版本');
    if (binding.c !== undefined && compression.pReportBody.binding?.checkDigest !== undefined) {
      need(compression.pReportBody.binding.checkDigest === binding.c, 'P 报告不绑定当前 C 验收摘要');
    }
    if (binding.d?.version !== undefined && compression.pReportBody.binding?.approvalVersion !== undefined) {
      need(compression.pReportBody.binding.approvalVersion === binding.d.version, 'P 报告不绑定当前 D 验收版本');
    }
  }
  return { binding,fingerprint,config,samples,root,sources,...(compression ? { compression } : {}),
    ...(monolingual ? { monolingualPreview:true,deferredForeignObligations:overlayObligations ?? [] } : {}) };
}

const COMPRESSIBLE_IMAGE = /\.(png|webp)$/i;
const COMPRESSIBLE_FONT = /\.(ttf|otf|woff|woff2)$/i;
const COMPRESS_TEXTLIKE = /\.(html|css|js|json|txt|md|svg)$/i;
const PRUNE_TEXTLIKE = /\.(html|css|js|json|svg|txt)$/i;

function parseVerifiedPReportBody(pReport, expectedVersion) {
  need(isDigest(expectedVersion), '压缩轮次缺少有效 P 报告版本摘要（pVersion）；必须重新验收');
  need(pReport && typeof pReport === 'object' && !Array.isArray(pReport), '压缩轮次缺少已验 P 报告凭证（pReport）；必须重新验收');
  need(
    !Object.hasOwn(pReport, 'version') && !Object.hasOwn(pReport, 'subsetText'),
    '压缩轮次内嵌 P 报告格式非法；必须重新验收',
  );
  need(sha256Hex(pReport) === expectedVersion, '压缩轮次内嵌 P 报告摘要与 pVersion 不符；必须重新验收');
  need(
    pReport.schema === 'onepage-p-preview-compress/v1' && pReport.result?.overBudget === false,
    '压缩轮次 P 报告格式或超预算状态非法；必须重新验收',
  );
  need(
    Array.isArray(pReport.images) && Array.isArray(pReport.fonts),
    '压缩轮次 P 报告缺 images 或 fonts 清单；必须重新验收',
  );
  need(
    pReport.sourceFiles && typeof pReport.sourceFiles === 'object' && !Array.isArray(pReport.sourceFiles),
    '压缩轮次 P 报告缺 sourceFiles 绑定清单；必须重新验收',
  );

  const pImagesCompressed = new Map();
  const pImagesKept = new Map();
  const seenImageFrom = new Set();
  for (const item of pReport.images) {
    need(item && typeof item === 'object' && typeof item.path === 'string' && item.path.length > 0, 'P 报告图片条目格式非法；必须重新验收');
    if (item.action === 'compressed') {
      need(
        typeof item.from === 'string' && COMPRESSIBLE_IMAGE.test(item.from) && legalCompressionRename(item.from, item.path),
        `P 报告压缩图片条目路径变换非法：${item.from} -> ${item.path}；必须重新验收`,
      );
      need(
        Number.isSafeInteger(item.bytesBefore) && Number.isSafeInteger(item.bytes)
        && item.bytes > 0 && item.bytes < item.bytesBefore && isDigest(item.sha256),
        `P 报告压缩图片条目字节或 SHA-256 非法：${item.path}；必须重新验收`,
      );
      need(
        !pImagesCompressed.has(item.path) && !seenImageFrom.has(item.from),
        `P 报告压缩图片条目存在重复路径或源冲突：${item.path}；必须重新验收`,
      );
      if (pImagesKept.has(item.path) && item.from === item.path) {
        throw new Error(`P 报告图片条目同时声明 compressed 与 kept：${item.path}；必须重新验收`);
      }
      seenImageFrom.add(item.from);
      pImagesCompressed.set(item.path, {
        from: item.from,
        bytesBefore: item.bytesBefore,
        bytes: item.bytes,
        sha256: item.sha256,
      });
    } else if (item.action === 'kept') {
      need(
        COMPRESSIBLE_IMAGE.test(item.path) && Number.isSafeInteger(item.bytesBefore) && item.bytesBefore >= 0,
        `P 报告 kept 图片条目格式非法：${item.path}；必须重新验收`,
      );
      need(!pImagesKept.has(item.path), `P 报告 kept 图片条目重复：${item.path}；必须重新验收`);
      if (pImagesCompressed.has(item.path) && pImagesCompressed.get(item.path).from === item.path) {
        throw new Error(`P 报告图片条目同时声明 compressed 与 kept：${item.path}；必须重新验收`);
      }
      pImagesKept.set(item.path, { bytesBefore: item.bytesBefore });
    } else {
      throw new Error(`P 报告图片条目包含未知 action：${String(item.action)}；必须重新验收`);
    }
  }

  const pFontsCompressed = new Map();
  const seenFontFrom = new Set();
  for (const item of pReport.fonts) {
    need(
      item && typeof item === 'object' && typeof item.path === 'string' && typeof item.from === 'string',
      'P 报告字体条目格式非法；必须重新验收',
    );
    need(
      COMPRESSIBLE_FONT.test(item.from) && legalCompressionRename(item.from, item.path) && item.from !== item.path,
      `P 报告压缩字体条目路径变换非法：${item.from} -> ${item.path}；必须重新验收`,
    );
    need(
      Number.isSafeInteger(item.bytes) && item.bytes > 0 && isDigest(item.sha256),
      `P 报告压缩字体条目字节或 SHA-256 非法：${item.path}；必须重新验收`,
    );
    need(
      !pFontsCompressed.has(item.path) && !seenFontFrom.has(item.from),
      `P 报告压缩字体条目存在重复路径或源冲突：${item.path}；必须重新验收`,
    );
    seenFontFrom.add(item.from);
    pFontsCompressed.set(item.path, { from: item.from, bytes: item.bytes, sha256: item.sha256 });
  }

  return {
    pVersion: expectedVersion,
    pReportBody: pReport,
    pImagesCompressed,
    pImagesKept,
    pFontsCompressed,
    pSourceFiles: pReport.sourceFiles,
  };
}

export function readVerifiedPReport(pRecord, expectedPVersion) {
  const pRoot = pEvidenceRoot(pRecord);
  const report = JSON.parse(readRegular(pRoot, P_REPORT));
  const { version, subsetText, ...pReportBody } = report;
  need(
    version === expectedPVersion && isDigest(version) && typeof subsetText === 'string' && subsetText.length > 0,
    'P 压缩报告版本或内容不符',
  );
  const parsed = parseVerifiedPReportBody(pReportBody, version);
  return {
    ...parsed,
    parameters: pReportBody.parameters,
    subsetText,
    estimateBytes: pReportBody.result.estimateBytes,
    budgetBytes: pReportBody.parameters?.budgetBytes ?? P_DEFAULTS.budgetBytes,
  };
}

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

function isValidWoff2Bytes(bytes) {
  return Buffer.isBuffer(bytes)
    && bytes.length >= 48
    && bytes.subarray(0, 4).toString('ascii') === 'wOF2'
    && bytes.readUInt32BE(8) === bytes.length;
}

function replayCompressAssetManifest(origBytes, orderedRenames, mapping, actualProductFiles, parameters) {
  let text = origBytes.toString('utf8');
  if (orderedRenames.length) {
    text = replayCompressTextRewrite(text, orderedRenames);
  }
  const manifest = JSON.parse(text);
  const renameOf = new Map(Object.entries(mapping));
  const rewrite = (item) => {
    if (!item || typeof item.path !== 'string') return item;
    const moved = renameOf.get(item.path);
    if (!moved) return item;
    const meta = actualProductFiles[moved];
    need(meta, `压缩素材清单引用的压缩产物缺失：${moved}；必须重新验收`);
    return {
      ...item,
      path: moved,
      bytes: meta.bytes,
      sha256: meta.sha256,
      ...(moved.endsWith('.pack.woff2') ? { format: 'woff2' } : moved.endsWith('.webp') ? { format: 'webp' } : {}),
      pCompressed: true,
    };
  };
  manifest.assets = (manifest.assets ?? []).map(rewrite);
  manifest.fonts = (manifest.fonts ?? []).map(rewrite);
  delete manifest.version;
  const quality = parameters?.quality ?? P_DEFAULTS.quality;
  manifest.pCompressed = { quality, budgetBytes: P_DEFAULTS.budgetBytes };
  manifest.version = sha256Hex(manifest);
  return Buffer.from(JSON.stringify(manifest), 'utf8');
}

function isMultilingualEfBinding(manifest) {
  if (manifest?.monolingualPreview === true) return false;
  if (!Array.isArray(manifest?.binding?.languages) || manifest.binding.languages.length <= 1) return false;
  if (manifest?.binding?.approval?.kind !== F_KIND) return false;
  return true;
}

function computeBaselineProductBytes(actualProductFiles, mappedTargets, pSourceFiles) {
  let total = 0;
  for (const [rel, meta] of Object.entries(actualProductFiles)) {
    const sourceRel = mappedTargets.get(rel) ?? rel;
    if (Object.hasOwn(pSourceFiles, 'page/' + sourceRel)) total += meta.bytes;
  }
  return total;
}

function parseLocaleVariantImages(compression, manifest, bindingProductFiles, pBinding, mappedTargets) {
  if (compression.localeVariantImages === undefined) return new Map();
  const raw = compression.localeVariantImages;
  need(raw && typeof raw === 'object' && !Array.isArray(raw) && Object.keys(raw).length > 0,
    'localeVariantImages 必须是非空对象；必须重新验收');
  need(isMultilingualEfBinding(manifest), '单语或非 E/F 多语言轮次禁止声明 localeVariantImages；必须重新验收');
  const { pImagesCompressed, pImagesKept, pSourceFiles } = pBinding;
  const expectedKeys = ['bytes', 'bytesBefore', 'from', 'sha256', 'sha256Before'];
  const variants = new Map();
  for (const [toRel, entry] of Object.entries(raw)) {
    need(entry && typeof entry === 'object' && !Array.isArray(entry)
      && equal(Object.keys(entry).sort(), expectedKeys),
    'localeVariantImages 条目格式非法：' + toRel + '；必须重新验收');
    need(typeof entry.from === 'string' && COMPRESSIBLE_IMAGE.test(entry.from)
      && legalCompressionRename(entry.from, toRel) && toRel.toLowerCase().endsWith('.webp'),
    'localeVariantImages 条目路径变换非法：' + toRel + '；必须重新验收');
    need(Object.hasOwn(bindingProductFiles, entry.from),
      'localeVariantImages 源文件不在 E/F 绑定清单内：' + entry.from + '；必须重新验收');
    need(!Object.hasOwn(pSourceFiles, 'page/' + entry.from)
      && !Object.hasOwn(pSourceFiles, 'page/' + toRel)
      && !pImagesCompressed.has(toRel)
      && !pImagesKept.has(entry.from)
      && !pImagesKept.has(toRel),
    'localeVariantImages 与 P 基线报告冲突：' + toRel + '；必须重新验收');
    need(mappedTargets.get(toRel) === entry.from,
      'localeVariantImages 与压缩映射不一致：' + toRel + '；必须重新验收');
    const origMeta = bindingProductFiles[entry.from];
    need(entry.bytesBefore === origMeta.bytes && entry.sha256Before === origMeta.sha256,
      'localeVariantImages 原件字节或 SHA-256 与 E/F 绑定清单不符：' + entry.from + '；必须重新验收');
    need(Number.isSafeInteger(entry.bytes) && entry.bytes > 0 && entry.bytes < origMeta.bytes,
      'localeVariantImages 压缩产物未有效缩容：' + toRel + '；必须重新验收');
    need(isDigest(entry.sha256) && entry.sha256 !== origMeta.sha256,
      'localeVariantImages 压缩产物 SHA-256 非法：' + toRel + '；必须重新验收');
    variants.set(toRel, entry);
  }
  return variants;
}

const INTERNAL_VERIFIED_P = Symbol('internalVerifiedP');
const ARCHIVED_PINNED_P = Symbol('archivedPinnedP');

function verifyPReportBinding(compression, manifest, options = {}, roundDir = null) {
  const parsed = parseVerifiedPReportBody(compression.pReport, compression.pVersion);
  const report = parsed.pReportBody;
  need(
    compression.estimateBytes === report.result?.estimateBytes
    && compression.budgetBytes === (report.parameters?.budgetBytes ?? P_DEFAULTS.budgetBytes),
    '压缩轮次预算或预估字段与已验 P 报告不一致；必须重新验收',
  );
  need(
    equal(compression.parameters, report.parameters),
    '压缩轮次参数与已验 P 报告不一致；必须重新验收',
  );
  if (manifest.binding?.pageVersion !== undefined) {
    need(report.binding?.pageVersion === manifest.binding.pageVersion, '压缩轮次 P 报告不绑定当前成品 pageVersion；必须重新验收');
  }
  if (manifest.binding?.c !== undefined && report.binding?.checkDigest !== undefined) {
    need(report.binding.checkDigest === manifest.binding.c, '压缩轮次 P 报告不绑定当前 C 验收摘要；必须重新验收');
  }
  if (manifest.binding?.d?.version !== undefined && report.binding?.approvalVersion !== undefined) {
    need(report.binding.approvalVersion === manifest.binding.d.version, '压缩轮次 P 报告不绑定当前 D 验收版本；必须重新验收');
  }

  let verifiedExternal = false;
  if (options.pRecord !== undefined) {
    need(
      isDigest(options.pVersion),
      '压缩轮次核验必须同时提供外部 --p-record 与已验 SHA-256 --p-version（禁止 manifest 自证）；必须重新验收',
    );
    const pRoot = pEvidenceRoot(options.pRecord);
    if (roundDir) {
      const resolvedRound = plainPath(roundDir);
      need(
        pRoot !== resolvedRound
        && !pRoot.startsWith(resolvedRound + sep)
        && !resolvedRound.startsWith(pRoot + sep),
        '外部 P 报告目录不得与部署轮次目录嵌套或重叠（禁止自证）；必须重新验收',
      );
    }
    const ext = readVerifiedPReport(options.pRecord, options.pVersion);
    need(
      compression.pVersion === ext.pVersion && equal(report, ext.pReportBody),
      '部署轮次压缩凭证与外部已验 P 报告不符；必须重新验收',
    );
    verifiedExternal = true;
  } else if (options[INTERNAL_VERIFIED_P] === true) {
    need(
      isDigest(options.pVersion) && options.pReport && typeof options.pReport === 'object' && !Array.isArray(options.pReport)
      && sha256Hex(options.pReport) === options.pVersion,
      '外部预验 P 报告凭证非法；必须重新验收',
    );
    need(
      compression.pVersion === options.pVersion && equal(report, options.pReport),
      '部署轮次压缩版本或内嵌 P 报告与外部已验 --p-version 不符；必须重新验收',
    );
    verifiedExternal = true;
  } else if (roundDir === null && options[ARCHIVED_PINNED_P] === true) {
    need(
      isDigest(options.pinnedPVersion) && compression.pVersion === options.pinnedPVersion,
      '归档压缩轮次版本与已钉死终审凭证 pVersion 不符；必须重新验收',
    );
    verifiedExternal = true;
  }

  need(
    verifiedExternal,
    '压缩轮次核验必须提供 manifest 之外已验 P 报告凭证（--p-record 与 --p-version，禁止 manifest 自证）；必须重新验收',
  );
  return parsed;
}

function verifyRoundNonProductFiles(roundDir, manifest, roundFiles, options = {}) {
  const qaFiles = {};
  let workerMeta = null;
  const nonProductFiles = {};
  for (const [rel, meta] of Object.entries(roundFiles)) {
    if (rel.startsWith('assets/product/')) continue;
    nonProductFiles[rel] = meta;
    if (rel === 'worker-template.js') {
      workerMeta = meta;
    } else if (rel.startsWith('assets/qa-preview/') && rel.length > 'assets/qa-preview/'.length) {
      qaFiles[rel.slice('assets/qa-preview/'.length)] = meta;
    } else {
      throw new Error(`部署轮次包含白名单目录之外的未授权文件：${rel}；必须重新验收`);
    }
  }

  if (options.expectedShell && options.expectedWorker) {
    if (roundDir) verifySiteReview(manifest, JSON.parse(options.expectedShell.get('config.json')), manifest);
    const expected = {
      'worker-template.js': { bytes: options.expectedWorker.length, sha256: byteDigest(options.expectedWorker) },
    };
    for (const [name, buf] of options.expectedShell) {
      expected['assets/qa-preview/' + name] = { bytes: buf.length, sha256: byteDigest(buf) };
    }
    need(
      equal(nonProductFiles, expected),
      '部署轮次 QA 预览壳或 worker-template.js 与确定性生成结果不一致；必须重新验收',
    );
    return;
  }

  const qaNames = Object.keys(qaFiles).sort();
  if (qaNames.length === 0) {
    need(!Object.hasOwn(manifest, 'reviewShell'), '工具栏来源记录缺少预览配置');
    return;
  }
  need(
    Object.hasOwn(qaFiles, 'config.json') && Object.hasOwn(qaFiles, 'samples.json'),
    '部署轮次 QA 预览壳缺少 config.json 或 samples.json；必须重新验收',
  );
  const config = JSON.parse(readRegular(roundDir, 'assets/qa-preview/config.json').toString('utf8'));
  need(
    config?.fingerprint === manifest.fingerprint && config?.siteRound === manifest.round,
    '部署轮次 QA 预览壳 config.json 与清单指纹或轮次不符；必须重新验收',
  );
  const expectedComments = normalizePreviewCommentConfig({ fingerprint: manifest.fingerprint, siteRound: manifest.round });
  need(
    config.commentApi === expectedComments.commentApi && config.commentPageId === expectedComments.commentPageId,
    '部署轮次 QA 预览壳 commentApi 或 commentPageId 与确定性配置不符；必须重新验收',
  );
  const expectedStaticShell = shellFiles({ remote: true, entry: config.entry, pageId: config.reviewShellVersion && config.commentPageId });
  const expectedQaNames = [...expectedStaticShell.keys(), 'config.json', 'samples.json'].sort();
  need(
    equal(qaNames, expectedQaNames),
    '部署轮次 QA 预览壳文件集合与白名单不一致；必须重新验收',
  );
  for (const [name, expectedBuf] of expectedStaticShell) {
    const actual = qaFiles[name];
    need(
      actual && actual.bytes === expectedBuf.length && actual.sha256 === byteDigest(expectedBuf),
      `部署轮次 QA 预览壳文件与确定性模板字节不符：assets/qa-preview/${name}；必须重新验收`,
    );
  }
  const expectedWorker = renderWorkerTemplate(qaNames);
  need(
    workerMeta && workerMeta.bytes === expectedWorker.length && workerMeta.sha256 === byteDigest(expectedWorker),
    '部署轮次 worker-template.js 与确定性模板字节不符；必须重新验收',
  );
  return config;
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

function verifyBoundProductFiles(roundDir, manifest, roundFiles, options = {}) {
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
    observedProductBytes <= compression.budgetBytes,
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
  const pBindingOptions = options[INTERNAL_VERIFIED_P] === true
    ? { [INTERNAL_VERIFIED_P]: true, pVersion: options.pVersion, pReport: options.pReport }
    : { pRecord: options.pRecord, pVersion: options.pVersion };
  const pBinding = verifyPReportBinding(compression, manifest, pBindingOptions, roundDir);
  const { pImagesCompressed, pImagesKept, pFontsCompressed, pSourceFiles } = pBinding;
  const isMultilingual = isMultilingualEfBinding(manifest);
  const baselineProductBytes = computeBaselineProductBytes(actualProductFiles, mappedTargets, pSourceFiles);
  const localeVariants = parseLocaleVariantImages(compression, manifest, bindingProductFiles, pBinding, mappedTargets);
  for (const [fromRel, toRel] of Object.entries(mapping)) {
    if (Object.hasOwn(pSourceFiles, 'page/' + fromRel)) {
      need(
        pSourceFiles['page/' + fromRel] === bindingProductFiles[fromRel].sha256,
        `压缩映射源与 P 报告 sourceFiles 绑定 SHA-256 不符：${fromRel}；必须重新验收`,
      );
    } else {
      need(
        isMultilingual && localeVariants.has(toRel) && localeVariants.get(toRel).from === fromRel,
        `压缩映射源缺少 P 报告或 E/F 外语变体凭证：${fromRel}；必须重新验收`,
      );
    }
  }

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

  // 白名单闭合分类校验：压缩副本 assets/product/** 下每一个文件都必须落入以下 5 类之一，
  // 任何未命中分类的文件默认硬失败，禁止静默跳过。
  //   1) compressed-image-renamed / compressed-image-inplace（P 报告 compressed 图片 SHA-256 + 容器 + 严格缩容）
  //   2) compressed-font（P 报告 fonts SHA-256 + WOFF2 容器）
  //   3) rewritten-text（按 orderedRenames 双向确定性重放字节相等）
  //   4) unmodified-bound（与原绑定文件逐字节相等，含 P 报告 kept 图片）
  //   5) compressed-asset-manifest（原绑定 page/assets/manifest.json 零信任见证 + 确定性重建逐字节相等）
  const classifiedFiles = new Map();
  const deferredAssetManifest = [];
  for (const [rel, actualMeta] of Object.entries(actualProductFiles)) {
    if (rel === 'assets/manifest.json') {
      deferredAssetManifest.push([rel, actualMeta]);
      continue;
    }

    const mappedFrom = mappedTargets.get(rel);
    if (mappedFrom !== undefined) {
      if (COMPRESSIBLE_IMAGE.test(mappedFrom)) {
        const origMeta = bindingProductFiles[mappedFrom];
        need(origMeta && rel.toLowerCase().endsWith('.webp'), `压缩图片目标仅允许原绑定图片压缩为 .webp：${rel}；必须重新验收`);
        if (localeVariants.has(rel)) {
          const variant = localeVariants.get(rel);
          need(variant.from === mappedFrom,
            `外语变体压缩图片映射源不一致：${rel}；必须重新验收`);
          need(
            actualMeta.bytes < origMeta.bytes && actualMeta.sha256 !== origMeta.sha256,
            `外语变体压缩图片未发生有效体积缩减（禁止同长度/1字节篡改绕过）：${rel}；必须重新验收`,
          );
          const diskBytes = readRegular(productDir, rel);
          need(isValidWebpBytes(diskBytes), `外语变体压缩图片产物不是有效 WEBP 图像：${rel}；必须重新验收`);
          need(
            actualMeta.bytes === variant.bytes && actualMeta.sha256 === variant.sha256,
            `外语变体压缩图片与 localeVariantImages SHA-256 不符：${rel}；必须重新验收`,
          );
          if (mappedFrom === rel) {
            need(
              inPlaceProofs && Object.hasOwn(inPlaceProofs, rel),
              `外语变体原地压缩映射缺少证明（inPlaceProofs）：${rel}；必须重新验收`,
            );
            const proof = inPlaceProofs[rel];
            need(
              proof && typeof proof === 'object' && !Array.isArray(proof)
              && proof.bytesBefore === origMeta.bytes && proof.sha256Before === origMeta.sha256
              && proof.bytes === actualMeta.bytes && proof.sha256 === actualMeta.sha256,
              `外语变体原地压缩证明与原绑定或磁盘 SHA-256 不一致：${rel}；必须重新验收`,
            );
            classifiedFiles.set(rel, 'compressed-locale-variant-inplace');
          } else {
            classifiedFiles.set(rel, 'compressed-locale-variant-renamed');
          }
          continue;
        }
        if (mappedFrom === rel) {
          need(!pImagesKept.has(rel), `P 报告标记为 kept 的图片不得伪造原地压缩映射：${rel}；必须重新验收`);
        } else {
          need(!pImagesKept.has(mappedFrom), `P 报告标记为 kept 的图片不得伪造压缩重命名映射：${mappedFrom}；必须重新验收`);
        }
        const pImg = pImagesCompressed.get(rel);
        need(
          pImg && pImg.from === mappedFrom,
          `压缩图片目标缺少已验 P 报告压缩记录（禁止伪造映射或篡改 kept 图片）：${rel}；必须重新验收`,
        );
        need(
          actualMeta.bytes < origMeta.bytes && actualMeta.sha256 !== origMeta.sha256,
          `压缩图片产物未发生有效体积缩减（禁止同长度/1字节篡改绕过）：${rel}；必须重新验收`,
        );
        const diskBytes = readRegular(productDir, rel);
        need(isValidWebpBytes(diskBytes), `压缩图片产物不是有效 WEBP 图像：${rel}；必须重新验收`);
        need(
          pImg.bytesBefore === origMeta.bytes && actualMeta.bytes === pImg.bytes && actualMeta.sha256 === pImg.sha256,
          `压缩图片产物与 P 报告 SHA-256 不符：${rel}；必须重新验收`,
        );
        if (mappedFrom === rel) {
          need(
            inPlaceProofs && Object.hasOwn(inPlaceProofs, rel),
            `原地压缩映射缺少已验 P 报告凭证（pVersion/inPlaceProofs）：${rel}；必须重新验收`,
          );
          const proof = inPlaceProofs[rel];
          need(
            proof && typeof proof === 'object' && !Array.isArray(proof)
            && proof.bytesBefore === origMeta.bytes && proof.sha256Before === origMeta.sha256
            && proof.bytes === actualMeta.bytes && proof.sha256 === actualMeta.sha256,
            `原地压缩证明与原绑定或磁盘 SHA-256 不一致：${rel}；必须重新验收`,
          );
          classifiedFiles.set(rel, 'compressed-image-inplace');
        } else {
          classifiedFiles.set(rel, 'compressed-image-renamed');
        }
        continue;
      }

      if (COMPRESSIBLE_FONT.test(mappedFrom)) {
        const origMeta = bindingProductFiles[mappedFrom];
        need(
          origMeta && mappedFrom !== rel && rel.endsWith('.pack.woff2'),
          `压缩字体目标路径非法：${mappedFrom} -> ${rel}；必须重新验收`,
        );
        const diskBytes = readRegular(productDir, rel);
        need(isValidWoff2Bytes(diskBytes), `压缩字体产物不是有效 WOFF2 容器：${rel}；必须重新验收`);
        const pFont = pFontsCompressed.get(rel);
        need(
          pFont && pFont.from === mappedFrom,
          `压缩字体目标缺少已验 P 报告字体记录：${rel}；必须重新验收`,
        );
        need(
          actualMeta.bytes === pFont.bytes && actualMeta.sha256 === pFont.sha256,
          `压缩字体产物与 P 报告 SHA-256 不符：${rel}；必须重新验收`,
        );
        classifiedFiles.set(rel, 'compressed-font');
        continue;
      }

      throw new Error(`压缩映射目标未落入白名单类别：${mappedFrom} -> ${rel}；必须重新验收`);
    }

    const origMeta = bindingProductFiles[rel];
    need(origMeta, `压缩副本包含未绑定路径：${rel}；必须重新验收`);
    const mayRewriteText = orderedRenames.length > 0 && COMPRESS_TEXTLIKE.test(rel);
    if (mayRewriteText && (actualMeta.bytes !== origMeta.bytes || actualMeta.sha256 !== origMeta.sha256)) {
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
      classifiedFiles.set(rel, 'rewritten-text');
      continue;
    }

    need(
      actualMeta.bytes === origMeta.bytes && actualMeta.sha256 === origMeta.sha256,
      `压缩副本中不可变文件与原绑定 SHA-256 不符：${rel}；必须重新验收`,
    );
    if (pImagesKept.has(rel)) {
      need(
        pSourceFiles['page/' + rel] === origMeta.sha256 && pImagesKept.get(rel).bytesBefore === origMeta.bytes,
        `压缩副本中 kept 图片与 P 报告原件绑定不符：${rel}；必须重新验收`,
      );
    }
    classifiedFiles.set(rel, 'unmodified-bound');
  }

  for (const [rel, actualMeta] of deferredAssetManifest) {
    const origMeta = bindingProductFiles[rel];
    need(origMeta, '压缩副本 assets/manifest.json 缺少原成品绑定记录；必须重新验收');
    need(
      typeof compression.assetManifestSource === 'string',
      '压缩副本 assets/manifest.json 缺少原绑定素材清单见证（assetManifestSource）；必须重新验收',
    );
    const origBytes = Buffer.from(compression.assetManifestSource, 'utf8');
    need(
      origBytes.length === origMeta.bytes && byteDigest(origBytes) === origMeta.sha256,
      '压缩副本 assets/manifest.json 原件见证与原绑定 SHA-256 不符；必须重新验收',
    );
    const expectedBytes = replayCompressAssetManifest(
      origBytes,
      orderedRenames,
      mapping,
      actualProductFiles,
      pBinding.pReportBody.parameters,
    );
    const actualBytes = readRegular(productDir, rel);
    need(
      expectedBytes.length === actualMeta.bytes && expectedBytes.equals(actualBytes),
      '压缩副本 assets/manifest.json 与确定性重建字节不符（禁止改写或注入字段）；必须重新验收',
    );
    classifiedFiles.set(rel, 'compressed-asset-manifest');
  }

  need(
    (isMultilingual ? baselineProductBytes : observedProductBytes) <= compression.estimateBytes
    && observedProductBytes <= compression.budgetBytes,
    '压缩副本超出 P 预估或预算',
  );

  for (const rel of Object.keys(actualProductFiles)) {
    need(classifiedFiles.has(rel), `压缩副本存在未落入任何独立绑定白名单类别的文件：${rel}；必须重新验收`);
  }
}

export function verifyRoundAgainstSource(manifest, source, options = {}) {
  need(manifest && typeof manifest === 'object' && !Array.isArray(manifest), '轮次清单格式非法；必须重新验收');
  validateFileManifest(manifest.files, { label: 'XD Sites 轮次文件清单' });
  const expectedShell = previewShellFiles({ ...source.config, siteRound: manifest.round,
    ...(Object.hasOwn(manifest, 'reviewShell') ? { reviewShellVersion:SHELL_VERSION } : {}) }, source.samples);
  // 归档复核时原 P 目录可能已移走。下方仍须单独核验归档压缩凭证。
  verifySiteReview(manifest, JSON.parse(expectedShell.get('config.json')), {
    monolingualPreview: source.monolingualPreview,
    compression: manifest.compression,
  });
  const expectedWorker = renderWorkerTemplate(expectedShell.keys());
  verifyRoundNonProductFiles(null, manifest, manifest.files, { expectedShell, expectedWorker });

  const bindingProductFiles = {};
  for (const [key, meta] of Object.entries(source.binding.files)) {
    need(key.startsWith('page/') && key.length > 5, `原成品绑定路径缺少 page/ 前缀：${key}；必须重新验收`);
    bindingProductFiles[key.slice(5)] = meta;
  }
  const actualProductFiles = Object.fromEntries(
    Object.entries(manifest.files)
      .filter(([key]) => key.startsWith('assets/product/'))
      .map(([key, meta]) => [key.slice('assets/product/'.length), meta]),
  );
  need(Object.keys(actualProductFiles).length > 0, '轮次清单缺成品文件；必须重新验收');

  if (!manifest.compression) {
    const prunedSet = new Set(manifest.prunedAssets ?? []);
    for (const rel of prunedSet) {
      need(
        typeof rel === 'string' && rel.startsWith('assets/') && rel !== 'assets/manifest.json' && !rel.endsWith('.license.txt')
        && Object.hasOwn(bindingProductFiles, rel),
        `轮次清单包含不可裁剪路径：${rel}；必须重新验收`,
      );
    }
    const expectedProduct = Object.fromEntries(
      Object.entries(bindingProductFiles).filter(([rel]) => !prunedSet.has(rel)),
    );
    need(equal(actualProductFiles, expectedProduct), '轮次清单成品文件与已验原成品不一致；必须重新验收');
    return;
  }

  const compression = manifest.compression;
  const observedProductBytes = Object.values(actualProductFiles).reduce((sum, meta) => sum + meta.bytes, 0);
  need(
    Number.isSafeInteger(compression.actualBytes) && compression.actualBytes === observedProductBytes
    && Number.isSafeInteger(compression.estimateBytes) && Number.isSafeInteger(compression.budgetBytes)
    && observedProductBytes <= compression.budgetBytes,
    '轮次清单压缩字节统计或预算校验失败；必须重新验收',
  );
  const mapping = compression.mapping ?? {};
  need(mapping && typeof mapping === 'object' && !Array.isArray(mapping), '轮次清单压缩映射格式非法；必须重新验收');
  const prunedList = compression.pruned ?? manifest.prunedAssets ?? [];
  need(Array.isArray(prunedList), '轮次清单裁剪列表格式非法；必须重新验收');
  const prunedSet = new Set(prunedList);
  need(prunedSet.size === prunedList.length, '轮次清单裁剪列表含重复项；必须重新验收');
  for (const rel of prunedSet) {
    need(
      typeof rel === 'string' && rel.startsWith('assets/') && rel !== 'assets/manifest.json' && !rel.endsWith('.license.txt')
      && Object.hasOwn(bindingProductFiles, rel) && !Object.hasOwn(mapping, rel),
      `轮次清单裁剪路径非法：${rel}；必须重新验收`,
    );
  }

  const mappedTargets = new Map();
  const renamedPairs = [];
  for (const [fromRel, toRel] of Object.entries(mapping)) {
    need(Object.hasOwn(bindingProductFiles, fromRel) && legalCompressionRename(fromRel, toRel), `轮次清单压缩映射非法：${fromRel} -> ${toRel}；必须重新验收`);
    need(!mappedTargets.has(toRel), `轮次清单压缩映射目标冲突：${toRel}；必须重新验收`);
    if (fromRel !== toRel) {
      need(!Object.hasOwn(bindingProductFiles, toRel) || prunedSet.has(toRel), `轮次清单压缩映射目标覆盖已绑定源：${toRel}；必须重新验收`);
      need(!Object.hasOwn(actualProductFiles, fromRel), `轮次清单残留未压缩源文件：${fromRel}；必须重新验收`);
      renamedPairs.push([fromRel, toRel]);
    }
    need(Object.hasOwn(actualProductFiles, toRel), `轮次清单缺压缩产物：${toRel}；必须重新验收`);
    mappedTargets.set(toRel, fromRel);
  }

  const expectedTargets = new Set();
  for (const origRel of Object.keys(bindingProductFiles)) {
    if (prunedSet.has(origRel)) continue;
    expectedTargets.add(Object.hasOwn(mapping, origRel) ? mapping[origRel] : origRel);
  }
  need(
    equal(Object.keys(actualProductFiles).sort(), [...expectedTargets].sort()),
    '轮次清单压缩副本文件集合与原绑定成品不一致；必须重新验收',
  );

  const orderedRenames = orderCompressionRenames(renamedPairs);
  const pOptions = source.compression
    ? { [INTERNAL_VERIFIED_P]: true, pVersion: source.compression.pVersion, pReport: source.compression.pReportBody }
    : options.allowArchivedP && isDigest(options.pinnedPVersion)
      ? { [ARCHIVED_PINNED_P]: true, pinnedPVersion: options.pinnedPVersion }
      : {};
  const pBinding = verifyPReportBinding(compression, manifest, pOptions);
  const { pImagesCompressed, pImagesKept, pFontsCompressed, pSourceFiles } = pBinding;
  const isMultilingual = isMultilingualEfBinding(manifest);
  const baselineProductBytes = computeBaselineProductBytes(actualProductFiles, mappedTargets, pSourceFiles);
  const localeVariants = parseLocaleVariantImages(compression, manifest, bindingProductFiles, pBinding, mappedTargets);
  for (const [fromRel, toRel] of Object.entries(mapping)) {
    if (Object.hasOwn(pSourceFiles, 'page/' + fromRel)) {
      need(
        pSourceFiles['page/' + fromRel] === bindingProductFiles[fromRel].sha256,
        `轮次清单压缩映射源与 P 报告 sourceFiles 不符：${fromRel}；必须重新验收`,
      );
    } else {
      need(
        isMultilingual && localeVariants.has(toRel) && localeVariants.get(toRel).from === fromRel,
        `轮次清单压缩映射源缺少 P 报告或 E/F 外语变体凭证：${fromRel}；必须重新验收`,
      );
    }
  }

  const verified = new Set();
  for (const [rel, actualMeta] of Object.entries(actualProductFiles)) {
    if (rel === 'assets/manifest.json') continue;
    const mappedFrom = mappedTargets.get(rel);
    if (mappedFrom !== undefined) {
      if (COMPRESSIBLE_IMAGE.test(mappedFrom)) {
        const origMeta = bindingProductFiles[mappedFrom];
        if (localeVariants.has(rel)) {
          const variant = localeVariants.get(rel);
          need(
            variant.from === mappedFrom
            && actualMeta.bytes < origMeta.bytes && actualMeta.sha256 !== origMeta.sha256
            && actualMeta.bytes === variant.bytes && actualMeta.sha256 === variant.sha256,
            `部署轮次外语变体压缩图片与 localeVariantImages SHA-256 不符：${rel}；必须重新验收`,
          );
          if (mappedFrom === rel) {
            const proof = compression.inPlaceProofs?.[rel];
            need(
              proof && proof.bytesBefore === origMeta.bytes && proof.sha256Before === origMeta.sha256
              && proof.bytes === actualMeta.bytes && proof.sha256 === actualMeta.sha256,
              `部署轮次外语变体原地压缩证明不一致：${rel}；必须重新验收`,
            );
          }
          verified.add(rel);
          continue;
        }
        if (mappedFrom === rel) need(!pImagesKept.has(rel), `轮次清单禁止对 P kept 图片声明原地压缩：${rel}；必须重新验收`);
        else need(!pImagesKept.has(mappedFrom), `轮次清单禁止对 P kept 图片声明重命名压缩：${mappedFrom}；必须重新验收`);
        const pImg = pImagesCompressed.get(rel);
        need(
          pImg && pImg.from === mappedFrom && pImg.bytesBefore === origMeta.bytes
          && actualMeta.bytes < origMeta.bytes && actualMeta.sha256 !== origMeta.sha256
          && actualMeta.bytes === pImg.bytes && actualMeta.sha256 === pImg.sha256,
          `部署轮次压缩图片与 P 报告 SHA-256 不符：${rel}；必须重新验收`,
        );
        if (mappedFrom === rel) {
          const proof = compression.inPlaceProofs?.[rel];
          need(
            proof && proof.bytesBefore === origMeta.bytes && proof.sha256Before === origMeta.sha256
            && proof.bytes === actualMeta.bytes && proof.sha256 === actualMeta.sha256,
            `部署轮次原地压缩证明不一致：${rel}；必须重新验收`,
          );
        }
        verified.add(rel);
        continue;
      }
      if (COMPRESSIBLE_FONT.test(mappedFrom)) {
        const pFont = pFontsCompressed.get(rel);
        need(
          mappedFrom !== rel && rel.endsWith('.pack.woff2') && pFont && pFont.from === mappedFrom
          && actualMeta.bytes === pFont.bytes && actualMeta.sha256 === pFont.sha256,
          `部署轮次压缩字体与 P 报告 SHA-256 不符：${rel}；必须重新验收`,
        );
        verified.add(rel);
        continue;
      }
      throw new Error(`轮次清单压缩映射目标未落入白名单类别：${rel}；必须重新验收`);
    }

    const origMeta = bindingProductFiles[rel];
    need(origMeta, `轮次清单包含未绑定路径：${rel}；必须重新验收`);
    const mayRewriteText = orderedRenames.length > 0 && COMPRESS_TEXTLIKE.test(rel);
    if (mayRewriteText && (actualMeta.bytes !== origMeta.bytes || actualMeta.sha256 !== origMeta.sha256)) {
      const origBytes = readRegular(source.root, 'page/' + rel);
      need(origBytes.length === origMeta.bytes && byteDigest(origBytes) === origMeta.sha256, `原成品文本漂移：${rel}；必须重新验收`);
      const expectedBytes = Buffer.from(replayCompressTextRewrite(origBytes.toString('utf8'), orderedRenames), 'utf8');
      need(
        expectedBytes.length === actualMeta.bytes && byteDigest(expectedBytes) === actualMeta.sha256,
        `轮次清单文本文件与原成品确定性重放 SHA-256 不符：${rel}；必须重新验收`,
      );
      verified.add(rel);
      continue;
    }
    need(
      actualMeta.bytes === origMeta.bytes && actualMeta.sha256 === origMeta.sha256,
      `轮次清单不可变文件与原绑定 SHA-256 不符：${rel}；必须重新验收`,
    );
    verified.add(rel);
  }

  if (Object.hasOwn(actualProductFiles, 'assets/manifest.json')) {
    const origMeta = bindingProductFiles['assets/manifest.json'];
    const actualMeta = actualProductFiles['assets/manifest.json'];
    const origBytes = readRegular(source.root, 'page/assets/manifest.json');
    need(origBytes.length === origMeta.bytes && byteDigest(origBytes) === origMeta.sha256, '原成品 assets/manifest.json 漂移；必须重新验收');
    need(
      typeof compression.assetManifestSource === 'string' && Buffer.from(compression.assetManifestSource, 'utf8').equals(origBytes),
      '轮次清单 assets/manifest.json 原件见证与原成品不一致；必须重新验收',
    );
    const expectedBytes = replayCompressAssetManifest(
      origBytes,
      orderedRenames,
      mapping,
      actualProductFiles,
      pBinding.pReportBody.parameters,
    );
    need(
      expectedBytes.length === actualMeta.bytes && byteDigest(expectedBytes) === actualMeta.sha256,
      '轮次清单 assets/manifest.json 与确定性重建 SHA-256 不符；必须重新验收',
    );
    verified.add('assets/manifest.json');
  }

  need(
    (isMultilingual ? baselineProductBytes : observedProductBytes) <= compression.estimateBytes
    && observedProductBytes <= compression.budgetBytes,
    '轮次清单压缩字节统计或预算校验失败；必须重新验收',
  );

  for (const rel of Object.keys(actualProductFiles)) {
    need(verified.has(rel), `轮次清单存在未落入任何独立绑定白名单类别的文件：${rel}；必须重新验收`);
  }
}

export function inspectRound(directory, options = {}) {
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
  const config = verifyRoundNonProductFiles(roundDir, manifest, files);
  verifyBoundProductFiles(roundDir, manifest, files, options);
  if (config) verifySiteReview(manifest, config, manifest);
  return { roundDir,manifest,reviewShell:manifest.reviewShell ?? null,manifestSha256:byteDigest(bytes) };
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
        const isMultilingualEfSource = source.monolingualPreview !== true
          && Array.isArray(source.binding.languages) && source.binding.languages.length > 1
          && source.binding.approval?.kind === F_KIND;
        const origAssetManifestBytes = Object.hasOwn(beforeCompress, 'assets/manifest.json')
          ? readRegular(productDir, 'assets/manifest.json')
          : null;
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
        const localeVariantImages = {};
        for (const rel of Object.keys(beforeCompress)) {
          if (COMPRESSIBLE_IMAGE.test(rel)) {
            const target = rel.replace(COMPRESSIBLE_IMAGE, '.webp');
            const isPTracked = Object.hasOwn(source.compression.pSourceFiles, 'page/' + rel);
            if (isPTracked) {
              if (target !== rel && !Object.hasOwn(afterCompress, rel) && Object.hasOwn(afterCompress, target)) {
                mapping[rel] = target;
                const pImg = source.compression.pImagesCompressed.get(target);
                need(
                  pImg && pImg.from === rel && afterCompress[target].bytes === pImg.bytes && afterCompress[target].sha256 === pImg.sha256,
                  `重压图片产物与 P 报告记录不一致：${target}；必须重新验收`,
                );
              } else if (target === rel && Object.hasOwn(afterCompress, rel) && afterCompress[rel].sha256 !== beforeCompress[rel].sha256) {
                mapping[rel] = rel;
                need(!source.compression.pImagesKept.has(rel), `P 报告标记为 kept 的图片在构建期发生变动：${rel}；必须重新验收`);
                const pImg = source.compression.pImagesCompressed.get(rel);
                need(
                  pImg && pImg.from === rel && afterCompress[rel].bytes === pImg.bytes && afterCompress[rel].sha256 === pImg.sha256,
                  `原地压缩产物与 P 报告记录不一致：${rel}；必须重新验收`,
                );
                inPlaceProofs[rel] = {
                  bytesBefore: beforeCompress[rel].bytes,
                  sha256Before: beforeCompress[rel].sha256,
                  bytes: afterCompress[rel].bytes,
                  sha256: afterCompress[rel].sha256,
                };
              }
            } else if (target !== rel && !Object.hasOwn(afterCompress, rel) && Object.hasOwn(afterCompress, target)) {
              need(isMultilingualEfSource, `重压图片产物与 P 报告记录不一致：${target}；必须重新验收`);
              need(
                !Object.hasOwn(source.compression.pSourceFiles, 'page/' + rel)
                && !Object.hasOwn(source.compression.pSourceFiles, 'page/' + target)
                && !source.compression.pImagesCompressed.has(target)
                && !source.compression.pImagesKept.has(rel)
                && !source.compression.pImagesKept.has(target),
                `外语变体重压图片与 P 基线报告冲突：${target}；必须重新验收`,
              );
              need(
                afterCompress[target].bytes > 0
                && afterCompress[target].bytes < beforeCompress[rel].bytes
                && afterCompress[target].sha256 !== beforeCompress[rel].sha256
                && isValidWebpBytes(readRegular(productDir, target)),
                `外语变体重压图片未有效缩容或不是有效 WEBP：${target}；必须重新验收`,
              );
              mapping[rel] = target;
              localeVariantImages[target] = {
                from: rel,
                bytesBefore: beforeCompress[rel].bytes,
                sha256Before: beforeCompress[rel].sha256,
                bytes: afterCompress[target].bytes,
                sha256: afterCompress[target].sha256,
              };
            } else if (target === rel && Object.hasOwn(afterCompress, rel) && afterCompress[rel].sha256 !== beforeCompress[rel].sha256) {
              need(isMultilingualEfSource, `原地压缩产物与 P 报告记录不一致：${rel}；必须重新验收`);
              need(
                !source.compression.pImagesCompressed.has(rel)
                && !source.compression.pImagesKept.has(rel),
                `外语变体原地重压图片与 P 基线报告冲突：${rel}；必须重新验收`,
              );
              need(
                afterCompress[rel].bytes > 0
                && afterCompress[rel].bytes < beforeCompress[rel].bytes
                && isValidWebpBytes(readRegular(productDir, rel)),
                `外语变体原地重压图片未有效缩容或不是有效 WEBP：${rel}；必须重新验收`,
              );
              mapping[rel] = rel;
              localeVariantImages[rel] = {
                from: rel,
                bytesBefore: beforeCompress[rel].bytes,
                sha256Before: beforeCompress[rel].sha256,
                bytes: afterCompress[rel].bytes,
                sha256: afterCompress[rel].sha256,
              };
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
              const pFont = source.compression.pFontsCompressed.get(target);
              need(
                pFont && pFont.from === rel && afterCompress[target].bytes === pFont.bytes && afterCompress[target].sha256 === pFont.sha256,
                `重压字体产物与 P 报告记录不一致：${target}；必须重新验收`,
              );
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
        const mappedTargets = new Map(Object.entries(mapping).map(([fromRel, toRel]) => [toRel, fromRel]));
        const baselineBytes = computeBaselineProductBytes(afterCompress, mappedTargets, source.compression.pSourceFiles);
        need(isMultilingualEfSource
          ? baselineBytes <= source.compression.estimateBytes && actualBytes <= source.compression.budgetBytes
          : actualBytes <= source.compression.estimateBytes && actualBytes <= source.compression.budgetBytes,
          'XD Site 重压结果超出 P 预估或预算：实际 ' + actualBytes + '，基线 ' + baselineBytes + '，预估 ' + source.compression.estimateBytes + '，预算 ' + source.compression.budgetBytes);
        compressionEvidence = {
          pVersion: source.compression.pVersion,
          pReport: source.compression.pReportBody,
          estimateBytes:source.compression.estimateBytes,
          budgetBytes:source.compression.budgetBytes,
          actualBytes,
          parameters:source.compression.parameters,
          mapping,
          ...(Object.keys(localeVariantImages).length ? { localeVariantImages } : {}),
          ...(Object.keys(inPlaceProofs).length ? { inPlaceProofs } : {}),
          ...(Object.keys(textRewritePreserves).length ? { textRewritePreserves } : {}),
          ...(origAssetManifestBytes ? { assetManifestSource: origAssetManifestBytes.toString('utf8') } : {}),
          ...(pruned.length ? { pruned } : {}),
        };
      }
      const shell = previewShellFiles({ ...source.config,siteRound:round,reviewShellVersion:SHELL_VERSION },source.samples);
      const reviewShell = siteReview(JSON.parse(shell.get('config.json')), source);
      for (const [file,bytes] of shell) put('assets/qa-preview/' + file,bytes);
      const workerBytes = renderWorkerTemplate(shell.keys());
      put('worker-template.js',workerBytes);
      const manifest = { schema:'onepage-xdsite-preview/v1',round,reviewShell,binding:source.binding,fingerprint:source.fingerprint,
        ...(source.monolingualPreview ? { monolingualPreview:true,deferredForeignObligations:source.deferredForeignObligations } : {}),
        ...(!compressionEvidence && pruned.length ? { prunedAssets:pruned } : {}),
        ...(compressionEvidence ? { compression:compressionEvidence } : {}),files:fileHashes(scratch) };
      const bytes = json(manifest);
      put(SITE_MANIFEST,bytes);
      const stagedFiles = verifyDeliveryFiles(scratch,manifest.files,{ ignore:[SITE_MANIFEST],label:'XD Sites 待发布轮次目录' }).files;
      verifyRoundNonProductFiles(scratch,manifest,stagedFiles,{ expectedShell:shell,expectedWorker:workerBytes });
      verifyBoundProductFiles(
        scratch,
        manifest,
        stagedFiles,
        source.compression ? { [INTERNAL_VERIFIED_P]: true, pVersion:source.compression.pVersion,pReport:source.compression.pReportBody } : {},
      );
      need(inspectSiteSource(options).fingerprint === source.fingerprint,'构建期间原验收凭证漂移；必须重新验收');
      options.beforePublish?.(join(roundDir,SITE_MANIFEST),bytes);
      renameSync(scratch,roundDir);
      return { status:'pass',roundDir,reviewShell,manifestSha256:byteDigest(bytes) };
    } finally { rmSync(scratch,{ recursive:true,force:true }); }
  } finally { rmdirSync(lock); }
}
