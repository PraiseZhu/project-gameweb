import { mkdirSync, readdirSync, renameSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { sha256Hex } from '../canonical.mjs';
import { verifyChecksumsSha256, verifyDeliveryFiles } from '../c-patch-fingerprint.mjs';
import { fileHashes, equal, need } from '../e-multilang/e-check.mjs';
import { isolatedOutputRoot } from '../e-multilang/e-build.mjs';
import { checkGPackage } from '../g-package/g-package.mjs';
import { put } from '../g-package/assemble-dist.mjs';
import { byteDigest, isDigest } from '../handoff-check.mjs';
import { buildStageRecord } from '../stage-record.mjs';
import { json, plainPath } from '../xdsite/build-preview-site.mjs';
import { boundJson, hasText } from '../xdsite/deploy-xdsite.mjs';
import { freezeEvidence } from './evidence-bundle.mjs';
import { packZip, readZipInput } from './zip-pack.mjs';
import { verifyZip } from './zip-verify.mjs';
import { acquireLocalLock } from './recoverable-lock.mjs';

const REPORT = 'freeze.json';
const STAGE = 'stage-record.json';
const EVIDENCE = 'handoff-evidence';
const versionPattern = /^v([1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/;
const versionOrder = (value) => Number(versionPattern.exec(value)[1]) * 1_000_000 + Number(versionPattern.exec(value)[2]);
const stage = (body,bytes) => buildStageRecord({ stage:'H',round:body.round,result:'pass',inputs:[body.g],
  output:{ kind:'h-freeze',version:sha256Hex(body),path:REPORT,digest:byteDigest(bytes) } });

function readFrozen(root,slug,version) {
  const key = slug + '-' + version;
  const evidence = join(root,EVIDENCE);
  need(equal(readdirSync(root).sort(),[key,key + '.zip',EVIDENCE].sort()),'H 三分区不完整');
  const bytes = readZipInput(evidence,REPORT);
  const { version:proof,...body } = JSON.parse(bytes);
  const record = JSON.parse(readZipInput(evidence,STAGE));
  need(body.schema === 'onepage-h-freeze/v1' && body.slug === slug && body.release === version
    && proof === sha256Hex(body) && equal(record,stage(body,bytes)),'冻结报告或阶段记录漂移');
  verifyDeliveryFiles(join(root,key),body.files,{ label:'H 冻结成品目录',messagePrefix:'冻结成品路径/SHA 漂移' });
  const zip = readZipInput(root,key + '.zip');
  need(byteDigest(zip) === body.zipSha256,'冻结 ZIP 摘要漂移；必须重新验收');
  verifyZip(zip,body.files);
  verifyDeliveryFiles(evidence,body.evidence,{ ignore:[REPORT,STAGE],label:'H 冻结留档目录',messagePrefix:'内部留档缺损或漂移' });
  verifyChecksumsSha256(readZipInput(evidence,'checksums.sha256'),body.files,{ label:'H 冻结 checksums.sha256' });
  need(readZipInput(evidence,'zip.sha256').toString('utf8') === body.zipSha256 + '  ' + key + '.zip\n','H 冻结 zip.sha256 与 ZIP 摘要不符；必须重新验收');
  return { body,record,proof };
}

function checkedG(options) {
  const checked = checkGPackage(options.gRecord,{ ...options,expectedStage:'G',expectedOutputVersion:options.gVersion });
  need(checked.ok,checked.reason);
  return checked;
}

function confirmation(options,checked) {
  const { value,bytes } = boundJson(options.confirmation,options.confirmationSha256);
  need(value.schema === 'onepage-h-freeze-confirmation/v1' && value.slug === options.slug && value.version === options.version
    && value.gVersion === checked.manifest.version && value.gDigest === checked.record.output.digest
    && hasText(value.actor) && hasText(value.basis),'缺当前 G 成品与发布版本的冻结确认');
  return { value,bytes };
}

export function checkHFreeze(path,options) {
  try {
    const file = plainPath(path);
    const root = dirname(dirname(file));
    need(basename(file) === STAGE && basename(dirname(file)) === EVIDENCE && options.expectedStage === 'H'
      && isDigest(options.expectedOutputVersion),'缺 H 阶段记录或版本');
    const checked = checkedG(options);
    const { slug,version } = options;
    need(/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) && slug.length <= 64 && versionPattern.test(version)
      && basename(root) === slug + '-' + version,'冻结名称不符');
    const frozen = readFrozen(root,slug,version);
    const confirm = confirmation({ ...options,confirmation:join(root,EVIDENCE,'confirmation.json') },checked);
    need(frozen.proof === options.expectedOutputVersion && equal(frozen.body.g,checked.record.output)
      && equal(frozen.body.files,checked.manifest.files) && frozen.body.project === checked.manifest.source.project
      && frozen.body.evidence['confirmation.json']?.sha256 === byteDigest(confirm.bytes),'冻结包与当前 G 或确认不一致');
    return {ok:true,record:frozen.record,manifest:frozen.body};
  } catch (error) { return {ok:false,reason:'H 验包失败：' + error.message}; }
}

export function runHFreeze(options,{resume = false} = {}) {
  const { slug,version } = options;
  need(/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) && slug.length <= 64 && versionPattern.test(version),'slug 或版本无效（例如 project-v1.0）');
  const checked = checkedG(options);
  const confirm = confirmation(options,checked);
  const inputs = ['gRecord','approval','pagePack','check','handoffPack','assetsPack','consumerContract','eRecord','fRecord','stripRecord','xdsiteRecord','confirmation'];
  const parent = isolatedOutputRoot(plainPath(options.output),inputs.flatMap(key => typeof options[key] === 'string'
    ? [plainPath(options[key]),...(key === 'gRecord' ? [dirname(plainPath(options[key]))] : [])] : []));
  need(basename(parent) === 'deliverables','输出必须是 deliverables 目录');
  const lock = acquireLocalLock(join(parent,'.' + slug + '-h-lock'));
  try {
    const prefix = slug + '-';
    const name = prefix + version;
    const target = join(parent,name);
    const versions = readdirSync(parent).filter(name => name.startsWith(prefix)).map(name => name.slice(prefix.length))
      .filter(name => versionPattern.test(name)).sort((left,right) => versionOrder(right) - versionOrder(left));
    const latest = versions[0];
    if (resume && latest === version) {
      const record = join(target,EVIDENCE,STAGE);
      const archived = readFrozen(plainPath(target),slug,version);
      const checked = checkHFreeze(record,{ ...options,expectedStage:'H',expectedOutputVersion:archived.proof });
      need(checked.ok,checked.reason);
      return {status:'pass',pack:target,dist:join(target,name),zip:join(target,name + '.zip'),record,version:archived.proof};
    }
    need(latest ? versionOrder(version) > versionOrder(latest) : version === 'v1.0','禁止覆写、倒退或跳过首次 v1.0');
    const previous = latest ? readFrozen(plainPath(join(parent,prefix + latest)),slug,latest).body : undefined;
    if (previous) need(previous.project === checked.manifest.source.project && confirm.value.previousZipSha256 === previous.zipSha256,
      '新版确认必须绑定同项目最后冻结版 ZIP');
    else need(confirm.value.previousZipSha256 === undefined,'初版不能引用旧 ZIP');
    const round = (previous?.round ?? 0) + 1;
    const scratch = lock.scratch;
    mkdirSync(scratch,{mode:0o700});
    const dist = join(scratch,name);
    const zip = join(scratch,name + '.zip');
    verifyDeliveryFiles(checked.dist,checked.manifest.files,{ label:'H 冻结前 G 成品目录' });
    packZip(checked.dist,checked.manifest.files,zip);
    const archive = readZipInput(scratch,name + '.zip');
    mkdirSync(dist);
    verifyZip(archive,checked.manifest.files,dist);
    verifyDeliveryFiles(dist,checked.manifest.files,{ label:'H 冻结隔离解压目录',messagePrefix:'隔离解压后 SHA 不符' });
    const zipSha256 = byteDigest(archive);
    const evidence = join(scratch,EVIDENCE);
    for (const [path,bytes] of freezeEvidence(options,checked,round,previous ? { ...previous,version:latest } : undefined,zipSha256)) put(evidence,path,bytes);
    put(evidence,'confirmation.json',confirm.bytes);
    const body = { schema:'onepage-h-freeze/v1',slug,release:version,round,project:checked.manifest.source.project,
      g:checked.record.output,files:checked.manifest.files,zipSha256,evidence:fileHashes(evidence) };
    const proof = sha256Hex(body);
    const bytes = json({ ...body,version:proof });
    put(evidence,REPORT,bytes);
    put(evidence,STAGE,json(stage(body,bytes)));
    readFrozen(scratch,slug,version);
    const latestG = checkedG(options);
    need(equal(latestG.record,checked.record),'冻结期间 G 已漂移；必须重新验收');
    verifyDeliveryFiles(latestG.dist,checked.manifest.files,{ label:'H 发布前 G 成品目录' });
    need(!readdirSync(parent).includes(name),'禁止覆写冻结目录');
    renameSync(scratch,target);
    return { status:'pass',pack:target,dist:join(target,name),zip:join(target,name + '.zip'),record:join(target,EVIDENCE,STAGE),version:proof };
  } finally { try { lock.cleanup(); } finally { lock.release(); } }
}

export function main(argv) {
  try {
    const {values} = parseArgs({args:argv,options:{input:{type:'string'},'input-sha256':{type:'string'},help:{type:'boolean'}}});
    if (values.help) { console.log('h:freeze --input <JSON> --input-sha256 <SHA-256>'); return 0; }
    const input = boundJson(plainPath(values.input),values['input-sha256']);
    console.log(JSON.stringify(runHFreeze(input.value)));
    return 0;
  } catch (error) { console.error(JSON.stringify({status:'stopped',reason:error.message})); return 1; }
}
