import { reviewReply, requireReviewReply } from './review-reply.mjs';
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { byteDigest, isDigest } from './handoff-check.mjs';
import { sha256Hex } from './canonical.mjs';
import { inspectF, checkFApproved, F_FILE, F_KIND, F_SCHEMA, readBound, requireGroupConfirmation } from './f-proof.mjs';
import { LOCK_SCHEMA, lockRule, mergeLocks } from './f-locale-locks.mjs';
import { projectStrip, stripBinding, STRIP_FILE, applyStripRecord, validateStripDecision } from './f-strip-lang.mjs';
import { isolatedOutputRoot } from './e-multilang/e-build.mjs';
import { equal, need } from './e-multilang/e-check.mjs';
import { readRegular } from './c-check/evidence.mjs';
import { verifyDeliveryFiles } from './c-patch-fingerprint.mjs';
import { buildStageRecord } from './stage-record.mjs';
import { inspectAcceptance } from './d-proof.mjs';
import { servePreview } from './d-preview.mjs';

const json = (value) => Buffer.from(JSON.stringify(value,null,2) + '\n');

export function verifyFAcceptanceFiles(accepted, label = 'F 验收成品目录') {
  if (!accepted || accepted.status !== 'pass') return null;
  return verifyDeliveryFiles(join(accepted.root, 'page'), accepted.binding.files, {
    prefix: 'page/',
    label,
  });
}

function publish(options, accepted, files, verify, extra = []) {
  need(options.output,'必须指定外置输出目录');
  const output = isolatedOutputRoot(options.output,[accepted.root,options.pagePack,dirname(options.check),dirname(options.approval),
    dirname(options.eRecord),options.handoffPack,options.assetsPack,...extra]);
  try { lstatSync(output); throw new Error('输出已存在'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const parent = dirname(output);
  need(lstatSync(parent).isDirectory(),'输出的父目录必须存在');
  const scratch = mkdtempSync(join(parent,'.f-writing-'));
  try {
    for (const [path,bytes] of files) {
      const target = join(scratch,path);
      mkdirSync(dirname(target),{ recursive:true });
      writeFileSync(target,bytes,{ flag:'wx' });
    }
    verify(scratch,output);
    try { lstatSync(output); throw new Error('输出已存在'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    renameSync(scratch,output);
    return output;
  } finally { rmSync(scratch,{ recursive:true,force:true }); }
}

export function routeEdit(accepted, edit) {
  need(edit?.fingerprint === accepted.fingerprint,'回改意见不是当前 F 版本');
  verifyFAcceptanceFiles(accepted, 'F 回改基线成品目录');
  if (edit.scope === 'shared') {
    need(['styles.css','mobile.css','locales.css','main.js'].includes(edit.file) && typeof edit.note === 'string' && edit.note.trim(), '公用回改必须指定文件和说明');
    return { returnTo:'C4', next:'E', fingerprint:accepted.fingerprint, file:edit.file, note:edit.note };
  }
  need(edit.scope === 'locale' && Array.isArray(edit.rows) && edit.rows.length && !accepted.binding.removed,'手调要求未剥离的 E 语言组');
  for (const row of edit.rows) lockRule(row,accepted.meta,accepted.binding.languages.slice(1));
  mergeLocks(readRegular(accepted.root,'page/css/locales.css').toString(),edit.rows,accepted.meta,accepted.binding.languages.slice(1));
  return { returnTo:'E', lock:{ schema:LOCK_SCHEMA,eVersion:accepted.binding.e.version,eDigest:accepted.binding.e.digest,d:accepted.binding.d,rows:edit.rows } };
}

export function approveF(options) {
  const accepted = inspectF(options);
  if (accepted.status !== 'pass') return accepted;
  verifyFAcceptanceFiles(accepted, 'F 签收前成品目录');
  const confirmation = readBound(options.confirmation,options.confirmationSha256);
  requireGroupConfirmation(confirmation.value,accepted);
  requireReviewReply('F', accepted.fingerprint, confirmation.value.basis);
  const body = { schema:F_SCHEMA,fingerprint:accepted.fingerprint,binding:accepted.binding,
    confirmation:confirmation.value,confirmationSha256:options.confirmationSha256 };
  const version = sha256Hex(body);
  const manifest = json({ ...body,version });
  const stage = buildStageRecord({ stage:'F',round:1,result:'pass',inputs:[accepted.binding.d,accepted.binding.e],
    output:{ kind:F_KIND,version,path:F_FILE,digest:byteDigest(manifest) } });
  const output = publish(options,accepted,[[F_FILE,manifest],['stage-record.json',json(stage)],['confirmation.json',confirmation.bytes]],(root,destination) => {
    verifyFAcceptanceFiles(accepted, 'F 签收发布前成品目录');
    need(equal(readdirSync(root).sort(),[F_FILE,'confirmation.json','stage-record.json'].sort()),'F 签收目录含未登记文件；必须重新验收');
    const checked = checkFApproved(join(root,'stage-record.json'),{ ...options,expectedStage:'F',expectedOutputVersion:version });
    need(checked.ok,checked.reason);
    options.beforePublish?.(join(destination,'stage-record.json'),json(stage));
  },[options.confirmation]);
  return { status:'pass',version,record:join(output,'stage-record.json') };
}

export function stripF(options) {
  const accepted = inspectF(options);
  need(accepted.status === 'pass' && !accepted.binding.removed,'请从原始 E 包剥离当前外语');
  verifyFAcceptanceFiles(accepted, 'F 剥离前原成品目录');
  const { bytes,value:decision } = readBound(options.decision,options.decisionSha256);
  validateStripDecision(decision,accepted,options.lang);
  const files = projectStrip(accepted,options.lang);
  const binding = stripBinding(accepted,options.lang,files);
  const body = { schema:'onepage-f-strip-lang/v1',source:accepted.fingerprint,removed:options.lang,binding,decision,decisionSha256:options.decisionSha256 };
  const version = sha256Hex(body);
  const output = publish(options,accepted,[...files,[STRIP_FILE,json({ ...body,version })],['strip-decision.json',bytes]],(root) => {
    const current = inspectF(options);
    need(current.fingerprint === accepted.fingerprint,'剥离期间原包变更');
    verifyFAcceptanceFiles(current, 'F 剥离期间原成品目录');
    verifyDeliveryFiles(join(root,'page'),binding.files,{ prefix:'page/',label:'F 剥离输出成品目录' });
    applyStripRecord(current,join(root,STRIP_FILE),version);
  },[options.decision]);
  return { status:'pass',version,record:join(output,STRIP_FILE),languages:binding.languages };
}

export async function previewF(options) {
  const accepted = inspectF(options);
  if (accepted.status !== 'pass') return accepted;
  verifyFAcceptanceFiles(accepted, 'F 预览成品目录');
  const base = inspectAcceptance(options);
  return servePreview({ ...options,pagePack:accepted.root },{ ...base, fingerprint:accepted.fingerprint,
    binding:{ ...base.binding,files:accepted.binding.files },localeReview:{ languages:accepted.binding.languages,guide:accepted.guide } });
}

const common = 'approval approval-version page-pack page-version check check-version scope-version handoff-pack handoff-version consumer-contract assets-pack assets-version assets-sha256 e-record e-version strip-record strip-version';
const extras = { accept:'edit edit-sha256', preview:'port', approve:'confirmation confirmation-sha256 output', 'strip-lang':'lang decision decision-sha256 output' };

export async function main(mode, argv) {
  try {
    need(Object.hasOwn(extras,mode),'未知 F 入口');
    const flags = (common + ' ' + extras[mode]).split(' ');
    const { values } = parseArgs({ args:argv,options:{ help:{ type:'boolean' },...Object.fromEntries(flags.map((flag) => [flag,{ type:'string' }])) } });
    if (values.help) { console.log('f:' + mode + ' ' + flags.map((flag) => '--' + flag + ' <值>').join(' ')); return 0; }
    const options = Object.fromEntries(Object.entries(values).map(([key,value]) => [key.replace(/-([a-z])/g,(_,letter) => letter.toUpperCase()),value]));
    let result;
    if (mode === 'approve') result = approveF(options);
    else if (mode === 'strip-lang') result = stripF(options);
    else if (mode === 'preview') {
      const preview = await previewF(options);
      if (preview.url) for (const signal of ['SIGINT','SIGTERM']) process.once(signal,preview.close);
      result = preview.url ? { status:'pass',url:preview.url, reviewShell:preview.reviewShell,reviewReply:preview.reviewReply } : preview;
    } else {
      const accepted = inspectF(options);
      if (accepted.status !== 'pass') result = accepted;
      else {
        verifyFAcceptanceFiles(accepted, 'F 验收成品目录');
        if (options.edit || options.editSha256) result = { status:'pass',...routeEdit(accepted,readBound(options.edit,options.editSha256).value) };
        else result = { status:'pass',binding:accepted.binding,fingerprint:accepted.fingerprint,guide:accepted.guide,reviewReply:reviewReply('F',accepted.fingerprint) };
      }
    }
    console.log(JSON.stringify(result));
    return 0;
  } catch (error) { console.error(JSON.stringify({ status:'fail',reason:error.message })); return 1; }
}
