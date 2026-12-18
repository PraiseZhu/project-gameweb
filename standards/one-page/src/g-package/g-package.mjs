import { basename, dirname, join, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { readRegular } from '../c-check/evidence.mjs';
import { verifyDeliveryFiles } from '../c-patch-fingerprint.mjs';
import { sha256Hex } from '../canonical.mjs';
import { checkPage } from '../c-page-check.mjs';
import { equal, fileHashes, need } from '../e-multilang/e-check.mjs';
import { isolatedOutputRoot } from '../e-multilang/e-build.mjs';
import { byteDigest, checkHandoff, HANDOFF_CONSUMER, isDigest, PACK_FILES } from '../handoff-check.mjs';
import { handoffObligations } from '../c-check/source-audit.mjs';
import { buildStageRecord } from '../stage-record.mjs';
import { inspectSiteSource, json, plainPath } from '../xdsite/build-preview-site.mjs';
import { boundJson, hasText } from '../xdsite/deploy-xdsite.mjs';
import { checkXdsiteApproved } from '../xdsite/xdsite-record.mjs';
import { assembleDist, deliveryReadme, originalFiles, publishRound, put } from './assemble-dist.mjs';
import { auditCleanliness, missingParts } from './cleanliness-audit.mjs';
import { G_BROWSER_RULE, postPackVerify } from './post-pack-verify.mjs';

const REPORT = 'g-report.json';
const STAGE = 'stage-record.json';
const forbidden = (path) => resolve(path).split(sep).some((name) => /^xdsite-deploy\.r\d+$/i.test(name));
const upstreamPaths = ['approval','pagePack','check','handoffPack','assetsPack','consumerContract','eRecord','fRecord','stripRecord','xdsiteRecord'];

function checkedPath(path) {
  need(typeof path === 'string' && path && !forbidden(path),'路径缺失或指向 XD Sites 部署副本');
  const real = plainPath(path);
  need(!forbidden(real),'不能读取 XD Sites 部署副本');
  return real;
}

export function confirmG({ value, bytes },kind,fingerprint,details) {
  need(value?.schema === 'onepage-g-' + kind + '-confirmation/v1' && value.fingerprint === fingerprint
    && hasText(value.actor) && hasText(value.basis) && equal(value.details,details),'缺当前有效的 G 对话确认：' + kind);
  return { value,sha256:byteDigest(bytes) };
}

function inputConfirmation(options,key,kind,fingerprint,details,root) {
  const expected = options[key + 'Sha256'];
  if (root) {
    need(isDigest(expected),'缺外传的 G 确认摘要：' + kind);
    const bytes = readRegular(root,kind + '-confirmation.json');
    need(byteDigest(bytes) === expected,'G 对话确认摘要漂移：' + kind);
    return { bytes,proof:confirmG({ bytes,value:JSON.parse(bytes) },kind,fingerprint,details) };
  }
  const material = boundJson(checkedPath(options[key]),expected);
  return { bytes:material.bytes,proof:confirmG(material,kind,fingerprint,details) };
}

export function postPackObligations(meta, checked) {
  if (!meta?.obligations && !checked) return null;
  need(checked?.ok, checked?.message ?? 'B3 不属于这份 C2');
  need(meta?.b3?.version === checked.version && meta?.b3?.digest === checked.manifestSha256, 'G B3 交接包与成品记录不一致');
  if (!meta?.obligations && !checked.payloads?.has(PACK_FILES.obligations)) return null;
  let bytes;
  try { bytes = handoffObligations(checked); }
  catch (error) { throw new Error('G 无法读取 B3 义务清单：' + error.message,{ cause:error }); }
  let parsed;
  try { parsed = JSON.parse(bytes); }
  catch (error) { throw new Error('G B3 义务清单不是有效 JSON：' + error.message,{ cause:error }); }
  if (meta?.obligations) need(Array.isArray(parsed?.obligations), 'G 页面声明有义务却缺少 B3 义务清单');
  return parsed;
}

function upstream(options,root) {
  for (const key of upstreamPaths) if (typeof options[key] === 'string') checkedPath(options[key]);
  const source = inspectSiteSource(options);
  const product = join(source.root,'page');
  let gate;
  let skip;
  if (options.skipXdsite === true) {
    need(!options.xdsiteRecord && !options.xdsiteVersion,'不能同时核验和跳过 xdsite');
    skip = inputConfirmation(options,'skipConfirmation','skip',source.fingerprint,source.binding.approval,root);
    gate = { kind:'approved-skip',confirmation:skip.proof };
  } else {
    need(!options.skipConfirmation && !options.skipConfirmationSha256,'跳过 xdsite 必须显式 --skip-xdsite');
    const verified = checkXdsiteApproved(checkedPath(options.xdsiteRecord),{ ...options,expectedStage:'xdsite',expectedOutputVersion:options.xdsiteVersion });
    need(verified.ok && resolve(verified.productRoot) === resolve(product),verified.reason ?? 'xdsite 与原成品不一致');
    gate = verified.record.output;
  }
  return { source,product,gate,skip };
}

function scan(root,source) {
  const dist = join(root,'dist');
  const files = originalFiles(source.binding);
  const missing = missingParts(dist,files);
  const readme = deliveryReadme(source.binding.languages,missing);
  need(readRegular(root,'README.md').equals(readme),'交付 README 或 R243 红头漂移');
  const audit = auditCleanliness(dist,files);
  return { files,missing,audit };
}

const sizeDetails = ({ warnings,top10,totalBytes }) => ({ warnings,top10,totalBytes });
const packageBinding = (source,gate,files) => sha256Hex({ fingerprint:source.fingerprint,gate,files });
const stage = (body,version,bytes) => buildStageRecord({ stage:'G',round:body.round,result:'pass',
  inputs:[body.source.approval,...(body.gate.kind === 'approved-skip' ? [] : [{ kind:body.gate.kind,version:body.gate.version,digest:body.gate.digest }])],
  output:{ kind:'g-package',version,path:REPORT,digest:byteDigest(bytes) },devTodo:body.missing });

function verifyEvidence(root,body,source) {
  const { browser,snapshots } = body;
  need(browser?.rule === G_BROWSER_RULE && hasText(browser.chromium) && Array.isArray(browser.base) && browser.base.length
    && browser.base.some((row) => row.check === 'D01' && row.status === 'pass')
    && browser.base.every((row) => !['fail','not_run'].includes(row.status))
    && equal(browser.navigation,source.binding.languages) && equal(browser.views.map((row) => row.lang),source.binding.languages)
    && browser.views.every((row) => row.states.length),'G 浏览器报告缺失或不通过');
  const ends = [...new Set(source.config.nodes.filter((node) => node.role === 'sec').map((node) => node.end))].sort();
  need(equal(snapshots.map(({lang,end}) => lang + ':' + end).sort(),source.binding.languages.flatMap((lang) => ends.map((end) => lang + ':' + end)).sort()),'G 画面缺损');
  for (const shot of snapshots) {
    const expected = 'screenshots/' + shot.lang + '-' + shot.end + '.png';
    const bytes = readRegular(root,expected);
    need(shot.path === expected && shot.originalSha256 === shot.sha256 && bytes.length === shot.bytes && byteDigest(bytes) === shot.sha256 && bytes.length >= 33
      && bytes.subarray(0,8).toString('hex') === '89504e470d0a1a0a' && bytes.readUInt32BE(16) === shot.width
      && bytes.readUInt32BE(20) === shot.height,'G 画面文件验证失败：' + expected);
  }
}

function verifyRecords(root,options,round) {
  const { source,gate,skip } = upstream(options,root);
  const { files,missing,audit } = scan(root,source);
  need(!audit.problems.length,'G 交付污染或引用错误');
  const acceptance = audit.warnings.length ? inputConfirmation(options,'sizeConfirmation','size',packageBinding(source,gate,files),sizeDetails(audit),root) : undefined;
  const bytes = readRegular(root,REPORT);
  const { version,...body } = JSON.parse(bytes);
  need(body.schema === 'onepage-g-package/v1' && body.round === round && version === options.expectedOutputVersion && version === sha256Hex(body)
    && equal(body.source,source.binding) && equal(body.gate,gate) && equal(body.files,files) && equal(body.audit,audit)
    && equal(body.missing,missing) && equal(body.sizeConfirmation,acceptance?.proof),'G 报告或确认已漂移');
  verifyEvidence(root,body,source);
  const expectedPaths = [REPORT,STAGE,'README.md',...Object.keys(files).map((path) => 'dist/' + path),...body.snapshots.map((row) => row.path),
    ...(skip ? ['skip-confirmation.json'] : []),...(acceptance ? ['size-confirmation.json'] : [])].sort();
  const observedPaths = Object.keys(fileHashes(root)).sort();
  if (!equal(observedPaths,expectedPaths)) {
    const extra = observedPaths.filter((path) => !expectedPaths.includes(path));
    const missingPaths = expectedPaths.filter((path) => !observedPaths.includes(path));
    const detail = [extra.length ? '新增未登记: ' + extra.join(', ') : '', missingPaths.length ? '缺失: ' + missingPaths.join(', ') : ''].filter(Boolean).join('；');
    throw new Error('G 轮次存在缺损或额外文件（' + detail + '）；必须重新验收');
  }
  const record = JSON.parse(readRegular(root,STAGE));
  need(equal(record,stage(body,version,bytes)),'G 阶段凭证漂移');
  return { ok:true,record,manifest:{ ...body,version },dist:join(root,'dist') };
}

export function checkGPackage(path,options) {
  try {
    const file = checkedPath(path);
    const root = dirname(file);
    const round = Number(/^g-package\.r([1-9]\d*)$/.exec(basename(root))?.[1]);
    need(basename(file) === STAGE && options.expectedStage === 'G' && isDigest(options.expectedOutputVersion) && Number.isSafeInteger(round),'G 验包需要阶段、版本和已发布轮次');
    return verifyRecords(root,options,round);
  } catch (error) { return { ok:false,reason:'G 验包失败：' + error.message }; }
}

export async function runGPackage(options) {
  const { source,product,gate,skip } = upstream(options);
  const separate = [...source.sources,...['xdsiteRecord','skipConfirmation','sizeConfirmation'].filter((key) => options[key]).map((key) => checkedPath(options[key]))];
  const parent = isolatedOutputRoot(checkedPath(options.output),separate);
  const meta = checkPage({ pack:options.pagePack,expectVersion:options.pageVersion,scopeVersion:options.scopeVersion });
  need(meta.ok,meta.reason);
  source.obligations = postPackObligations(meta.manifest, checkHandoff({ pack:options.handoffPack, expectVersion:meta.manifest.b3?.version,
    scopeVersion:options.scopeVersion, consumerContract:options.consumerContract ?? HANDOFF_CONSUMER }, { includePayloads:true }));
  return publishRound(parent,async (scratch,round,target) => {
    const dist = join(scratch,'dist');
    const originals = originalFiles(source.binding);
    verifyDeliveryFiles(product,originals,{ label:'G 打包前原成品目录' });
    const missing = missingParts(product,originals);
    const files = assembleDist(product,dist,originals);
    put(scratch,'README.md',deliveryReadme(source.binding.languages,missing));
    const audit = auditCleanliness(dist,files);
    if (audit.problems.length) return { status:'stopped',problems:audit.problems };
    const fingerprint = packageBinding(source,gate,files);
    let size;
    if (audit.warnings.length) {
      try { size = inputConfirmation(options,'sizeConfirmation','size',fingerprint,sizeDetails(audit)); }
      catch (error) { return { status:'needs-input',severity:'yellow',fingerprint,...sizeDetails(audit),reason:error.message }; }
    } else need(!options.sizeConfirmation && !options.sizeConfirmationSha256,'本轮未超限，不接受体积放行');
    let verification;
    try { verification = await postPackVerify(dist,meta.manifest,source); }
    catch (error) { return { status:'stopped',problems:[{ reason:error.message,returnTo:error.message.startsWith('E：') ? 'E' : 'C4' }] }; }
    const snapshots = verification.snapshots.map(({ bytes,...snapshot }) => {
      const path = 'screenshots/' + snapshot.lang + '-' + snapshot.end + '.png';
      put(scratch,path,bytes);
      return { ...snapshot,path,bytes:bytes.length };
    });
    if (skip) put(scratch,'skip-confirmation.json',skip.bytes);
    if (size) put(scratch,'size-confirmation.json',size.bytes);
    const body = { schema:'onepage-g-package/v1',round,source:source.binding,gate,files,missing,audit,sizeConfirmation:size?.proof,
      browser:verification.report,snapshots };
    const version = sha256Hex(body);
    const bytes = json({ ...body,version });
    put(scratch,REPORT,bytes);
    put(scratch,STAGE,json(stage(body,version,bytes)));
    verifyRecords(scratch,{ ...options,expectedOutputVersion:version },round);
    options.beforePublish?.(join(target,STAGE),readRegular(scratch,STAGE));
    return { status:'pass',version,missing };
  });
}

const flags = 'approval approval-version page-pack page-version check check-version scope-version handoff-pack handoff-version consumer-contract assets-pack assets-version assets-sha256 e-record e-version f-record f-version strip-record strip-version xdsite-record xdsite-version skip-confirmation skip-confirmation-sha256 size-confirmation size-confirmation-sha256 output'.split(' ');

export async function main(argv) {
  try {
    const { values } = parseArgs({ args:argv,options:{ help:{ type:'boolean' },'skip-xdsite':{ type:'boolean' },
      ...Object.fromEntries(flags.map((key) => [key,{ type:'string' }])) } });
    if (values.help) { console.log('g:package [--skip-xdsite] ' + flags.map((key) => '--' + key + ' <值>').join(' ')); return 0; }
    const options = Object.fromEntries(Object.entries(values).map(([key,value]) => [key.replace(/-([a-z])/g,(_,letter) => letter.toUpperCase()),value]));
    const result = await runGPackage(options);
    console.log(JSON.stringify(result));
    return result.status === 'pass' ? 0 : 1;
  } catch (error) { console.error(JSON.stringify({ status:'stopped',reason:error.message })); return 1; }
}
