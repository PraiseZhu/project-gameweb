import { lstatSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { readRegular } from '../c-check/evidence.mjs';
import { verifyDeliveryFiles } from '../c-patch-fingerprint.mjs';
import { sha256Hex } from '../canonical.mjs';
import { equal, need } from '../e-multilang/e-check.mjs';
import { isolatedOutputRoot } from '../e-multilang/e-build.mjs';
import { byteDigest, isDigest } from '../handoff-check.mjs';
import { buildStageRecord } from '../stage-record.mjs';
import { buildPreviewSite, inspectRound, inspectSiteSource, json, plainPath, SITE_MANIFEST, verifyRoundAgainstSource } from './build-preview-site.mjs';
import { boundJson, buildPlan, checkDeployment, deploymentPlan, hasText, verifyDeployRound } from './deploy-xdsite.mjs';
import { checkPreviewDelivery } from './post-deploy-smoke.mjs';
import { triageComments } from './comment-triage.mjs';
import { XDSITE_KIND } from './kind.mjs';

const RECORD = XDSITE_KIND + '.json';
const STAGE = 'stage-record.json';
const names = ['target','live','deployConfirmation','receipt','confirmation'];

function approvalBody(source, round, evidence, roundDir, verifyOptions = {}) {
  const { target,live,deployConfirmation,receipt,confirmation } = Object.fromEntries(names.map((key) => [key,evidence[key].value]));
  need(round.manifest.monolingualPreview !== true, '单语预览轮不能作为终审交付：仅供简中阶段给人看，多语言交付必须先完成 E/F 验包');
  need(equal(round.manifest.binding,source.binding),'部署轮次不绑定当前原成品');
  verifyRoundAgainstSource(round.manifest, source, verifyOptions);
  const plan = buildPlan(round,target,live,deployConfirmation);
  const deployment = checkDeployment(plan,receipt,roundDir ? { roundDir } : {});
  const evidenceSha256 = Object.fromEntries(names.map((key) => [key,byteDigest(evidence[key].bytes)]));
  need(confirmation?.schema === 'onepage-xdsite-stakeholder-dialogue/v1'
    && hasText(confirmation.stakeholder) && hasText(confirmation.basis)
    && confirmation.fingerprint === source.fingerprint && confirmation.manifestSha256 === round.manifestSha256
    && confirmation.receiptSha256 === evidenceSha256.receipt && confirmation.previewUrl === deployment.previewUrl,
  '缺当前原成品和已验部署的需求方终审对话确认');
  return { schema:'onepage-xdsite-stakeholder-approved/v1',binding:source.binding,round:round.manifest.round,
    manifestSha256:round.manifestSha256,
    ...(round.manifest.compression ? { pVersion:round.manifest.compression.pVersion } : {}),
    evidenceSha256,...deployment };
}

export function checkXdsiteApproved(recordPath,options) {
  try {
    const recordFile = plainPath(recordPath);
    need(basename(recordFile) === STAGE && options.expectedStage === 'xdsite' && isDigest(options.expectedOutputVersion),'缺 xdsite 阶段或批准版本');
    const root = dirname(recordFile);
    const source = inspectSiteSource(options);
    isolatedOutputRoot(root,source.sources);
    const expectedEntries = [RECORD,STAGE,SITE_MANIFEST,...names.map((key) => key + '.json')].sort();
    const observedEntries = readdirSync(root).sort();
    if (!equal(observedEntries,expectedEntries)) {
      const extra = observedEntries.filter((name) => !expectedEntries.includes(name));
      const missing = expectedEntries.filter((name) => !observedEntries.includes(name));
      const detail = [extra.length ? '新增未登记: ' + extra.join(', ') : '', missing.length ? '缺失: ' + missing.join(', ') : ''].filter(Boolean).join('；');
      throw new Error('终审凭证目录存在缺损或未登记文件（' + detail + '）；必须重新验收');
    }
    const bytes = readRegular(root,RECORD);
    const manifest = JSON.parse(bytes);
    const snapshot = readRegular(root,SITE_MANIFEST);
    const savedRound = { manifest:JSON.parse(snapshot),manifestSha256:byteDigest(snapshot) };
    need(savedRound.manifest.schema === 'onepage-xdsite-preview/v1'
      && savedRound.manifest.fingerprint === source.fingerprint && savedRound.manifestSha256 === manifest.manifestSha256,'已归档轮次清单漂移；必须重新验收');
    if (options.roundDir) {
      const pOptions = source.compression
        ? { pRecord: options.pRecord, pVersion: source.compression.pVersion }
        : {};
      const liveRound = verifyDeployRound(options.roundDir,manifest.manifestSha256,pOptions);
      need(equal(liveRound.manifest.files,savedRound.manifest.files),'轮次目录文件清单与已归档终审清单不一致；必须重新验收');
    }
    const evidence = Object.fromEntries(names.map((key) => [key,boundJson(join(root,key + '.json'),manifest.evidenceSha256[key])]));
    const body = approvalBody(source,savedRound,evidence,options.roundDir,{
      allowArchivedP: !options.roundDir,
      pinnedPVersion: manifest.pVersion,
    });
    const version = sha256Hex(body);
    const record = JSON.parse(readRegular(root,STAGE));
    const expected = stage(body,version,byteDigest(bytes));
    need(version === options.expectedOutputVersion && equal(manifest,{ ...body,version }) && equal(record,expected),'终审凭证或阶段记录已漂移；必须重新验收');
    return { ok:true,manifest,record,productRoot:join(source.root,'page') };
  } catch (error) { return { ok:false,reason:'xdsite 验包失败：' + error.message }; }
}

function stage(body,version,digest) {
  return buildStageRecord({ stage:'xdsite',round:body.round,result:'pass',inputs:[body.binding.approval],
    output:{ kind:XDSITE_KIND,version,path:RECORD,digest } });
}

export function approveXdsite(options) {
  const source = inspectSiteSource(options);
  const pOptions = source.compression
    ? { pRecord: options.pRecord, pVersion: source.compression.pVersion }
    : {};
  const round = verifyDeployRound(options.roundDir,options.manifestSha256,pOptions);
  if (round.manifest.compression) {
    need(Boolean(source.compression), '压缩部署轮次终审签发必须提供已验 --p-record 与 --p-version 凭证；必须重新验收');
  }
  const evidence = Object.fromEntries(names.map((key) => [key,boundJson(options[key],options[key + 'Sha256'])]));
  const body = approvalBody(source,round,evidence,round.roundDir);
  const version = sha256Hex(body);
  const bytes = json({ ...body,version });
  const output = isolatedOutputRoot(options.output,[...source.sources,round.roundDir,...names.map((key) => options[key])]);
  const absent = () => {
    try { lstatSync(output); }
    catch (error) { if (error.code === 'ENOENT') return; throw error; }
    throw new Error('终审输出不得覆写');
  };
  absent();
  const scratch = mkdtempSync(join(plainPath(dirname(output)),'.xdsite-approval-'));
  try {
    for (const [path,data] of [[RECORD,bytes],[STAGE,json(stage(body,version,byteDigest(bytes)))],
      [SITE_MANIFEST,readRegular(round.roundDir,SITE_MANIFEST)],...names.map((key) => [key + '.json',evidence[key].bytes])]) {
      writeFileSync(join(scratch,path),data,{ flag:'wx' });
    }
    const checked = checkXdsiteApproved(join(scratch,STAGE),{ ...options,expectedStage:'xdsite',expectedOutputVersion:version });
    need(checked.ok,checked.reason);
    verifyDeployRound(round.roundDir,round.manifestSha256,pOptions);
    verifyDeliveryFiles(join(source.root,'page'),source.binding.files,{ prefix:'page/',label:'XD Sites 终审签发前原成品目录' });
    absent();
    options.beforePublish?.(join(output,STAGE),readRegular(scratch,STAGE));
    renameSync(scratch,output);
    return { status:'pass',record:join(output,STAGE),version,previewUrl:body.previewUrl };
  } finally { rmSync(scratch,{ recursive:true,force:true }); }
}

const inputs = 'p-record p-version python approval approval-version page-pack page-version check check-version scope-version handoff-pack handoff-version consumer-contract assets-pack assets-version assets-sha256 e-record e-version f-record f-version strip-record strip-version monolingual-preview';
const deploy = 'round-dir manifest-sha256 target target-sha256 live live-sha256 confirmation confirmation-sha256';
const flags = { build:inputs + ' output',deploy:deploy + ' receipt receipt-sha256 p-record p-version site-lock site-lock-sha256',triage:'round-dir manifest-sha256 comments decisions p-record p-version',
  approve:inputs + ' ' + deploy + ' deploy-confirmation deploy-confirmation-sha256 receipt receipt-sha256 output' };

function readInput(path) {
  const file = plainPath(path);
  return JSON.parse(readRegular(dirname(file),basename(file)));
}

export function reviewPreview(plan,options,transport) {
  const receipt = boundJson(options.receipt,options.receiptSha256).value;
  return checkPreviewDelivery(plan,receipt,options.roundDir,transport);
}

export function main(mode,argv,transport) {
  try {
    const keys = flags[mode].split(' ');
    const { values } = parseArgs({ args:argv,options:{ help:{ type:'boolean' },...Object.fromEntries(keys.map((key) => [key,{ type:'string',multiple:key === 'comments' }])) } });
    if (values.help) { console.log('xdsite:' + mode + ' ' + keys.map((key) => '--' + key + ' <值>').join(' ')); return 0; }
    const options = Object.fromEntries(Object.entries(values).map(([key,value]) => [key.replace(/-([a-z])/g,(_,letter) => letter.toUpperCase()),value]));
    let result;
    if (mode === 'build') result = buildPreviewSite(options);
    else if (mode === 'deploy') {
      result = deploymentPlan(options);
      if (options.receipt || options.receiptSha256) {
        return reviewPreview(result.plan,options,transport).then(delivery => {
          console.log(JSON.stringify({ status:delivery.previewAllowed ? 'preview' : 'stopped',delivery }));
          return delivery.previewAllowed ? 0 : 1;
        }).catch(error => {
          console.error(JSON.stringify({ status:'fail',reason:error.message }));
          return 1;
        });
      }
    }
    else if (mode === 'approve') result = approveXdsite(options);
    else {
      const pOptions = {};
      if (options.pRecord !== undefined) pOptions.pRecord = options.pRecord;
      if (options.pVersion !== undefined) pOptions.pVersion = options.pVersion;
      const round = inspectRound(options.roundDir, pOptions);
      need(round.manifestSha256 === options.manifestSha256,'评论轮次 SHA-256 漂移');
      result = triageComments({ round,batches:options.comments?.map(readInput),decisions:options.decisions ? readInput(options.decisions) : {} });
    }
    console.log(JSON.stringify(result));
    return 0;
  } catch (error) { console.error(JSON.stringify({ status:'fail',reason:error.message })); return 1; }
}
