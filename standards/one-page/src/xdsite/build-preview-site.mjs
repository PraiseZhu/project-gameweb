import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { readRegular } from '../c-check/evidence.mjs';
import { shellFiles } from '../../qa-shell/shell-files.mjs';
import { sha256Hex } from '../canonical.mjs';
import { inspectAcceptance, previewCases } from '../d-proof.mjs';
import { checkInputs, equal, fileHashes, need } from '../e-multilang/e-check.mjs';
import { isolatedOutputRoot } from '../e-multilang/e-build.mjs';
import { checkFApproved } from '../f-proof.mjs';
import { byteDigest, endFile, HANDOFF_CONSUMER, PACK_FILES } from '../handoff-check.mjs';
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
    const referenced = corpus.includes(basename(file));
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
  const actual = fileHashes(join(root,'page'));
  need(equal(files,Object.fromEntries(Object.entries(actual).map(([path,hash]) => ['page/' + path,hash]))), '原成品文件集合或 SHA 漂移');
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
    need(version === options.pVersion && report.schema === 'onepage-p-preview-compress/v1' && report.result?.overBudget === false
      && typeof subsetText === 'string' && subsetText.length > 0,'P 压缩报告版本或内容不符');
    need(report.binding?.pageVersion === binding.pageVersion,'P 报告不绑定当前成品版本');
    compression = { parameters:report.parameters,subsetText,estimateBytes:report.result.estimateBytes,budgetBytes:report.parameters?.budgetBytes ?? P_DEFAULTS.budgetBytes };
  }
  return { binding,fingerprint,config,samples,root,sources,...(compression ? { compression } : {}),
    ...(monolingual ? { monolingualPreview:true,deferredForeignObligations:overlayObligations ?? [] } : {}) };
}

export function inspectRound(directory) {
  const roundDir = plainPath(directory);
  const match = /^xdsite-deploy\.r([1-9]\d*)$/.exec(basename(roundDir));
  need(match && Number.isSafeInteger(Number(match[1])), '必须使用已发布的 xdsite 轮次目录');
  const bytes = readRegular(roundDir,SITE_MANIFEST);
  const manifest = JSON.parse(bytes);
  const files = fileHashes(roundDir);
  delete files[SITE_MANIFEST];
  need(manifest.schema === 'onepage-xdsite-preview/v1' && manifest.round === Number(match[1])
    && sha256Hex(manifest.binding) === manifest.fingerprint && equal(files,manifest.files), '预览清单或文件集合/SHA 漂移');
  if (manifest.monolingualPreview === true) {
    need(manifest.binding.languages.length === 1, '单语预览轮语言集合不合法');
    need(Array.isArray(manifest.deferredForeignObligations), '单语预览轮缺外语义务清单');
  }
  if (manifest.compression) {
    need(manifest.compression.actualBytes <= manifest.compression.estimateBytes && manifest.compression.actualBytes <= manifest.compression.budgetBytes,
      '压缩副本超出 P 预估或预算');
    need(Object.entries(files).some(([key]) => key.startsWith('assets/product/')),'压缩副本缺成品文件');
  } else need(equal(Object.fromEntries(Object.entries(files).filter(([key]) => key.startsWith('assets/product/'))
    .map(([path,value]) => ['page/' + path.slice('assets/product/'.length),value])),manifest.binding.files), '副本与已验原成品不一致');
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
      for (const [file,hash] of Object.entries(source.binding.files)) {
        const bytes = readRegular(source.root,file);
        need(hash.bytes === bytes.length && hash.sha256 === byteDigest(bytes),'复制期间原成品漂移：' + file);
        put('assets/product/' + file.slice(5),bytes);
      }
      // 预览死资产裁剪（xdsite-first-load）：只影响部署包，不动原成品与验收凭证。
      // 1) assets/retained/** 是 C1 溯源原件（Figma PNG 原图等），页面/配置/样例/运行时
      //    均不引用——纯部署体积；预览包不应背它。
      // 2) 其余资产按「basename 是否出现在任一静态文本（html/css/js/json/svg，
      //    manifest.json 除外——它登记全部资产，扫它等于白名单）」判定；运行时不拼接
      //    本地资产路径（动态图只走 http 外链），未命中即死资产。覆盖多语言 html——
      //    各语言 html 引用的 lang 变体图按各自语言页命中，不受伤。
      pruneDeadAssets(join(scratch,'assets/product'));
      let compressionEvidence;
      if (source.compression) {
        const productDir = join(scratch,'assets/product');
        recompressWithParams(productDir,{ parameters:source.compression.parameters,subsetText:source.compression.subsetText },{ python:options.python });
        const measure = (dir,prefix='') => {
          let total = 0;
          for (const name of readdirSync(dir)) {
            const stat = lstatSync(join(dir,name));
            total += stat.isDirectory() ? measure(join(dir,name)) : stat.size;
          }
          return total;
        };
        const actualBytes = measure(productDir);
        need(actualBytes <= source.compression.estimateBytes && actualBytes <= source.compression.budgetBytes,
          'XD Site 重压结果超出 P 预估或预算：实际 ' + actualBytes + '，预估 ' + source.compression.estimateBytes + '，预算 ' + source.compression.budgetBytes);
        compressionEvidence = { estimateBytes:source.compression.estimateBytes,budgetBytes:source.compression.budgetBytes,actualBytes,parameters:source.compression.parameters };
      }
      const shell = previewShellFiles({ ...source.config,siteRound:round },source.samples);
      for (const [file,bytes] of shell) put('assets/qa-preview/' + file,bytes);
      put('worker-template.js',renderWorkerTemplate(shell.keys()));
      const manifest = { schema:'onepage-xdsite-preview/v1',round,binding:source.binding,fingerprint:source.fingerprint,
        ...(source.monolingualPreview ? { monolingualPreview:true,deferredForeignObligations:source.deferredForeignObligations } : {}),
        ...(compressionEvidence ? { compression:compressionEvidence } : {}),files:fileHashes(scratch) };
      const bytes = json(manifest);
      put(SITE_MANIFEST,bytes);
      need(inspectSiteSource(options).fingerprint === source.fingerprint,'构建期间原验收凭证漂移');
      options.beforePublish?.(join(roundDir,SITE_MANIFEST),bytes);
      renameSync(scratch,roundDir);
      return { status:'pass',roundDir,manifestSha256:byteDigest(bytes) };
    } finally { rmSync(scratch,{ recursive:true,force:true }); }
  } finally { rmdirSync(lock); }
}
