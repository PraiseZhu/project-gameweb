import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { readRegular } from '../c-check/evidence.mjs';
import { pixelScope } from '../c-check/pixel-scope.mjs';
import { sha256Hex } from '../canonical.mjs';
import { inspectAcceptance } from '../d-proof.mjs';
import { checkInputs, equal, fileHashes, need } from '../e-multilang/e-check.mjs';
import { isolatedOutputRoot } from '../e-multilang/e-build.mjs';
import { checkFApproved } from '../f-proof.mjs';
import { byteDigest, HANDOFF_CONSUMER, PACK_FILES } from '../handoff-check.mjs';

export const SITE_MANIFEST = 'xdsite-manifest.json';
const shell = new URL('../../qa-shell/',import.meta.url);
const preview = new URL('../../xdsite/',import.meta.url);
const shellFiles = ['qa-chrome.mjs','qa-comments.mjs','qa-devices.json','qa.css','locale-switcher.mjs','multilang-guide.mjs'];
export const json = (value) => Buffer.from(JSON.stringify(value,null,2) + '\n');

export function previewShellFiles(config,samples) {
  return new Map([
    ...shellFiles.map((file) => [file,readFileSync(new URL(file,shell))]),
    ['index.html',readFileSync(new URL('index.html',shell),'utf8')
      .replaceAll('One Page · 设计验收','One Page · 需求方预览')
      .replace('<label>数据 <select id="states"></select></label>', '<details id="data-menu" hidden><summary>预览选项</summary><label>数据 <select id="states"></select></label></details><button id="share" type="button">复制分享链接</button>')
      .replace('请使用 d:preview 提供的本机 HTTP 地址；不支持 file://。','请使用内部预览链接；不支持 file://。')
      .replace('src="qa-toolbar.mjs"','src="xdsite-toolbar.mjs"')],
    ['xdsite-toolbar.mjs',readFileSync(new URL('toolbar.mjs',preview))],
    ['config.json',json(config)],['samples.json',json(samples)],
  ]);
}

export function plainPath(value) {
  need(typeof value === 'string' && value, '缺工作路径');
  const path = resolve(value);
  need(realpathSync(path) === path && !lstatSync(path).isSymbolicLink(), '禁止符号链接：' + value);
  return path;
}

export function inspectSiteSource(options) {
  const paths = ['approval','pagePack','check','handoffPack','assetsPack','eRecord','fRecord','stripRecord'];
  if (typeof options.consumerContract === 'string') paths.push('consumerContract');
  else options = { ...options,consumerContract:options.consumerContract ?? HANDOFF_CONSUMER };
  for (const key of paths) if (options[key]) {
    const path = plainPath(options[key]);
    need(!path.split('/').some((part) => /^xdsite-deploy\.r\d+$/.test(part)), '不能消费 xdsite 副本');
  }
  const { meta,targets,b3,inputs } = checkInputs(options);
  const base = inspectAcceptance(options);
  let root = options.pagePack;
  let approval = inputs[0];
  let files = base.binding.files;
  let languages = [meta.baseLanguage];
  let guide;
  if (targets.length) {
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
  }
  const actual = fileHashes(join(root,'page'));
  need(equal(files,Object.fromEntries(Object.entries(actual).map(([path,hash]) => ['page/' + path,hash]))), '原成品文件集合或 SHA 漂移');
  const project = b3.manifest.scope.fileKey + ':' + b3.manifest.scope.nodeId;
  const binding = { project,approval,d:inputs[0],c:base.binding.checkDigest,pageVersion:options.pageVersion,languages,files };
  const fingerprint = sha256Hex(binding);
  const samples = JSON.parse(b3.payloads.get(PACK_FILES.samples)).samples.filter((row) => row.testData === true);
  const config = { entry:meta.baseLanguage + '.html',language:meta.baseLanguage,fingerprint,
    nodes:meta.nodes.map(({ end,module,nodeId,domId,role }) => ({ end,module,nodeId,domId,role })),
    cases:pixelScope(meta).map(({ screen,caseId,selectedTabs }) => ({ screen:screen.domId,caseId,selectedTabs })),
    states:[{ id:'real',label:'真实配置' },...samples.map((sample,index) => ({ id:'sample-' + index,label:sample.id }))],
    ...(guide ? { languages,guide } : {}) };
  const sources = paths.filter((key) => options[key]).map((key) => ['approval','check','eRecord','fRecord','stripRecord'].includes(key)
    ? dirname(resolve(options[key])) : resolve(options[key]));
  return { binding,fingerprint,config,samples,root,sources };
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
  need(equal(Object.fromEntries(Object.entries(files).filter(([key]) => key.startsWith('assets/product/'))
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
      for (const [file,bytes] of previewShellFiles({ ...source.config,siteRound:round },source.samples)) put('assets/qa-preview/' + file,bytes);
      put('worker-template.js',readFileSync(new URL('worker-template.js',preview)));
      const manifest = { schema:'onepage-xdsite-preview/v1',round,binding:source.binding,fingerprint:source.fingerprint,files:fileHashes(scratch) };
      const bytes = json(manifest);
      put(SITE_MANIFEST,bytes);
      need(inspectSiteSource(options).fingerprint === source.fingerprint,'构建期间原验收凭证漂移');
      options.beforePublish?.(join(roundDir,SITE_MANIFEST),bytes);
      renameSync(scratch,roundDir);
      return { status:'pass',roundDir,manifestSha256:byteDigest(bytes) };
    } finally { rmSync(scratch,{ recursive:true,force:true }); }
  } finally { rmdirSync(lock); }
}
