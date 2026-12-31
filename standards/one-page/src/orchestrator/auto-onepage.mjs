import { lstatSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { prepareEnv, runAScope } from '../a-scope.mjs';
import { runBExtract } from '../b-extract.mjs';
import { runBSupplement } from '../b-supplement.mjs';
import { runBAnswer } from '../b-answer.mjs';
import { runBHandoff } from '../b-handoff.mjs';
import { runBDelta } from '../b-delta.mjs';
import { runCAssets } from '../c-assets.mjs';
import { runCGenerate } from '../c-page-generate.mjs';
import { runCCheck } from '../c-check/index.mjs';
import { runCPatch } from '../c-patch.mjs';
import { approve } from '../d-accept.mjs';
import { runPCompress } from '../p-compress/p-compress.mjs';
import { runEBuild } from '../e-multilang/e-build.mjs';
import { approveF } from '../f-accept.mjs';
import { approveXdsite, reviewPreview } from '../xdsite/xdsite-record.mjs';
import { buildPreviewSite, inspectRound, inspectSiteSource, json, plainPath } from '../xdsite/build-preview-site.mjs';
import { boundJson, deploymentPlan } from '../xdsite/deploy-xdsite.mjs';
import { triageComments } from '../xdsite/comment-triage.mjs';
import { runGPackage } from '../g-package/g-package.mjs';
import { runHFreeze } from '../h-freeze/h-freeze.mjs';
import { checkEntry, loadCurrentA } from '../stage-record.mjs';
import { equal, need } from '../e-multilang/e-check.mjs';
import { byteDigest, HANDOFF_CONSUMER } from '../handoff-check.mjs';
import { sha256Hex } from '../canonical.mjs';
import { acquireLocalLock, replaceCheckpoint } from '../h-freeze/recoverable-lock.mjs';

const kinds = { A:['A','scope'],B1:['B','b-extract'],B2:['B','b-supplement'],B3:['B','b-handoff'],
  B4:['B','b-delta-handoff'],C1:['C','c-assets'],C2:['C','c-page-generate'],C3:['C','c-single-page'],C4:['C','c-single-page'],
  D:['D','d-design-approved'],P:['P','p-preview-compress'],E:['E','e-multilang'],F:['F','f-design-approved'],xdsite:['xdsite','xdsite-stakeholder-approved'],
  G:['G','g-package'],H:['H','h-freeze'] };
const steps = ['A','B1','B2','B3','C1','C2','C3','D','P','E','F','xdsite','G','H'];
const retrySteps = ['B4','C4','D','P','E','F','xdsite','G','H'];
const pause = (group,step,details) => ({status:'waiting',group,step,details});
const passed = (result) => result.ok !== false && (result.status ?? result.result ?? 'pass') === 'pass';
const stageKey = (step) => step === 'A-preview' ? 'A' : step === 'xdsite-preview' ? 'xdsite' : step;
const boundFiles = ['answers','l10nSnapshot','references','confirmation','skipConfirmation','sizeConfirmation','deployConfirmation',
  'target','live','receipt','designPath','localeLocks','previousE','stripRecord'];

function bindIntent(step,options,receipts,common) {
  const paths = [...boundFiles.map(key => options[key]),typeof common.consumerContract === 'string' ? common.consumerContract : undefined,
    ...(['xdsite','xdsite-preview'].includes(step) ? [...(options.batches ?? []).map(item => item.path),options.decisions?.path] : [])];
  const files = paths.filter(value => typeof value === 'string').map(path => ({path:plainPath(path),sha256:byteDigest(readFileSync(path))}));
  return sha256Hex({step,options,common,files,upstream:receipts});
}

function readState(path) {
  try {
    need(lstatSync(path).isFile(),'编排检查点须为普通文件');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return {schema:'onepage-auto/v1',receipts:[]};
  }
  const {digest,...state} = JSON.parse(readFileSync(plainPath(path)));
  need(state.schema === 'onepage-auto/v1' && digest === sha256Hex(state) && Array.isArray(state.receipts),'编排记录漂移');
  return state;
}

function recheck(entry,options) {
  const [expectedStage,expectedOutputKind] = kinds[entry.step];
  const path = plainPath(entry.path);
  need(byteDigest(readFileSync(path)) === entry.sha256,'阶段凭证已漂移：' + entry.step);
  const checked = checkEntry(path,{ ...options,...entry.context,expectedStage,expectedOutputKind,expectedOutputVersion:entry.version });
  need(checked.ok,entry.step + '：' + checked.reason);
  return checked;
}

export async function runAutoOnePage(input,local = {},{reconcileOnly = false} = {}) {
  const statePath = join(plainPath(input.stateDir),'auto-onepage.json');
  const lock = acquireLocalLock(statePath + '.lock');
  try {
    mkdirSync(lock.scratch,{mode:0o700});
    const state = readState(statePath);
    const plan = input.stages ?? {};
    const project = { url:plan.A?.url,languages:plan.A?.languages,baseLanguage:plan.A?.baseLanguage,platform:plan.A?.platform,runRoot:plan.A?.runRoot };
    need(project.url && project.runRoot && (!state.project || equal(state.project,project)),'A 范围配置已变；不要续用旧 run');
    state.project = project;
    const persist = () => replaceCheckpoint(statePath,json({ ...state,digest:sha256Hex(state) }),lock.scratch);
    const settle = (result) => {
      if (state.inFlight) { delete state.inFlight; persist(); }
      return result;
    };
    const common = { consumerContract:input.consumerContract ?? HANDOFF_CONSUMER };
    const options = (step) => ({ ...plan[step],...common });
    const verified = new Map();
    const intent = (step) => bindIntent(step,plan[stageKey(step)] ?? {},[...verified.values()].map(result => result.entry),common);
    const begin = (step,binding) => { state.inFlight = {step,binding:binding ?? intent(step)}; persist(); };
    const commitReceipt = (entry) => {
      const {step} = entry;
      const value = recheck(entry,options(step));
      if (step === 'A') {
        const current = loadCurrentA(state.a.runDir);
        need(current.ok && current.stagePath === entry.path,'A 最新范围与断点不一致');
      }
      state.receipts.push(entry);
      verified.set(step,{entry,...value});
      delete state.inFlight;
      persist();
    };
    const remember = (step,path,context = {}) => {
      const bytes = readFileSync(plainPath(path));
      const entry = { step,path,context,version:JSON.parse(bytes).output.version,sha256:byteDigest(bytes) };
      if (step !== 'H') need(equal(entry,state.inFlight?.publication),'正式产物与发布见证不匹配：' + step);
      commitReceipt(entry);
    };
    const restore = (step,entry) => {
      const value = recheck(entry,options(step));
      verified.set(step,{entry,...value});
    };
    const previous = state.revision;
    if (previous) {
      for (const entry of previous.baseline) restore(entry.step,entry);
      need(input.revision?.id === previous.id && input.revision.runDir === previous.runDir,'增量请求与断点不一致');
    }
    const queue = previous ? retrySteps : steps;
    let position = -1;
    for (const entry of state.receipts) {
      const next = queue.indexOf(entry.step);
      need(next > position,'阶段顺序漂移');
      for (const omitted of queue.slice(position + 1,next)) need(['P','E','F','xdsite'].includes(omitted),'阶段记录缺件：' + omitted);
      restore(entry.step,entry);
      position = next;
    }
    if (verified.has('A')) {
      const current = loadCurrentA(state.a.runDir);
      need(current.ok && current.stagePath === verified.get('A').entry.path,'A 最新范围与断点不一致');
    }
    if (!previous && input.revision && !state.inFlight && !reconcileOnly) {
      need(verified.has('H') && typeof input.revision.id === 'string' && input.revision.id && input.revision.runDir,'必须从已冻结断点发起 B4 增量');
      const baseline = state.receipts.filter(entry => ['A','B1','B2','B3','C1','C2','C3'].includes(entry.step));
      state.revision = {id:input.revision.id,runDir:plainPath(input.revision.runDir),baseline,previousH:verified.get('H').entry};
      state.receipts = [];
      delete state.preview;
      persist();
      position = -1;
    }
    const active = state.revision ? retrySteps : steps;
    const interrupted = state.inFlight;
    if (interrupted && interrupted.step !== 'H') {
      const { step,publication } = interrupted;
      const stopped = (reason) => ({status:'stopped',step,reason,expectedPath:publication?.path,
        action:'核对记录与依赖后，使用同一输入运行 auto-onepage --reconcile-only；缺少已发布见证时保留旧运行并从新状态目录发起经确认的新运行'});
      try {
        need(intent(step) === interrupted.binding,'中断阶段输入或上游绑定已变');
        need(publication?.step === step,'没有已登记的发布见证；未重跑阶段');
        const next = active.indexOf(stageKey(step));
        need(next > position && active.slice(position + 1,next).every(item => ['P','E','F','xdsite'].includes(item)),'中断阶段与最新断点不一致');
        if (step === 'xdsite-preview') {
          const preview = inspectRound(dirname(publication.path),verified.has('P') ? {pRecord:dirname(verified.get('P').entry.path),pVersion:verified.get('P').entry.version} : {});
          need(preview.manifestSha256 === publication.sha256 && preview.manifest.fingerprint === inspectSiteSource(publication.context).fingerprint,'预览与发布见证或原验收不一致');
          state.preview = {status:'pass',roundDir:preview.roundDir,manifestSha256:preview.manifestSha256};
          settle();
        } else {
          commitReceipt(publication);
          position = next;
        }
        if (reconcileOnly) return {status:'reconciled',step,receipt:publication};
      } catch (error) { return stopped(error.message); }
    } else if (reconcileOnly) {
      return interrupted ? {status:'stopped',step:'H',reason:'请用同一输入正常续跑 H；核对模式不会创建冻结包'}
        : {status:'reconciled',reason:'没有待接回的发布记录'};
    }
    need(!state.inFlight || active[position + 1] === state.inFlight.step,'中断阶段与最新断点不一致');
    const withDelivery = result => {
      const delivery = state.previewChecks?.at(-1);
      return delivery && verified.has('xdsite') ? { ...result,delivery } : result;
    };
    const get = (step) => verified.get(step).entry;
    const path = (step) => get(step).path;
    const ver = (step) => get(step).version;
    const workspace = () => ({ runDir:state.a.runDir,runRoot:project.runRoot });
    const cInput = () => ({ pack:dirname(path('B3')),expectVersion:ver('B3'),scopeVersion:ver('A'),...common });
    const assets = () => ({ assetsPack:dirname(path('C1')),assetsVersion:ver('C1'),assetsSha256:verified.get('C1').record.output.digest });
    const page = () => verified.has('C4') ? { check:path('C4'),checkVersion:ver('C4'),...get('C4').context }
      : { check:path('C3'),checkVersion:ver('C3'),...get('C3').context };
    const design = () => ({...page(),...assets(),...common,handoffPack:dirname(path('B3')),handoffVersion:ver('B3'),
      approval:path('D'),approvalVersion:ver('D'),...(verified.has('F') ? { fRecord:path('F'),fVersion:ver('F') } : {}),
      ...(verified.has('E') ? { eRecord:path('E'),eVersion:ver('E') } : {}) });
    for (const step of active.slice(position + 1)) {
      let result;
      let context = {};
      const beforePublish = (path,bytes,derived) => {
        const activeStep = state.inFlight.step;
        need(!state.inFlight.publication && stageKey(activeStep) === step,'发布见证与当前阶段不一致');
        const record = JSON.parse(bytes);
        state.inFlight.publication = {step:activeStep,path:resolve(path),context:{...context,...derived},
          version:record.output?.version,sha256:byteDigest(bytes)};
        persist();
      };
      const opts = { ...options(step),beforePublish };
      const localInput = (step) => ({ ...local[step],...opts });
      if (step === 'A') {
        if (!state.a) {
          begin('A-preview');
          const draft = await runAScope({ ...localInput('A'),shownFp:undefined,confirmQuote:undefined,confirmSource:undefined });
          if (!passed(draft)) return settle({status:'stopped',step,result:draft});
          state.a = {runDir:draft.runDir,fingerprintPrefix:draft.fingerprintPrefix,summary:draft.summary};
          settle();
        }
        if (!opts.shownFp || !opts.confirmQuote || !opts.confirmSource) return pause(1,step,state.a);
        need(opts.shownFp === state.a.fingerprintPrefix,'A 确认与暂停时摘要不符');
        begin(step);
        result = await runAScope({ ...localInput('A'),...workspace() });
      } else if (step === 'B1') { begin(step); result = await runBExtract({ ...localInput(step),...workspace() }); }
      else if (step === 'B2') {
        begin(step);
        result = opts.answers ? await runBAnswer({ ...localInput(step),...workspace() }) : await runBSupplement({ ...localInput(step),...workspace() });
        if (result.result === 'needs-input') return settle(pause(2,step,result));
      } else if (step === 'B3') {
        context = {scopeVersion:ver('A'),...common};
        begin(step);
        result = runBHandoff({ ...workspace(),b2Version:ver('B2'),fontDiscovery:plan.B2?.fontDiscovery,beforePublish });
      } else if (step === 'C1') {
        context = {scopeVersion:ver('A')};
        begin(step);
        result = await runCAssets({ ...localInput(step),...cInput() });
      } else if (step === 'C2') {
        context = {scopeVersion:ver('A')};
        begin(step);
        result = runCGenerate({ ...opts,...cInput(),...assets() });
      } else if (step === 'C3') {
        if (!opts.out) return {status:'stopped',step,reason:'缺 C3 证据输出目录'};
        context = {pagePack:dirname(path('C2')),pageVersion:ver('C2'),scopeVersion:ver('A')};
        const repair = local.C3?.repair;
        let repairedPack;
        begin(step);
        result = await runCCheck({ ...opts,pack:context.pagePack,expectVersion:context.pageVersion,scopeVersion:context.scopeVersion,handoffPack:dirname(path('B3')) },{
          repair:repair && (async (request) => { const next = await repair(request); repairedPack = next.pack; return next; }),
        });
        if (result.status === 'needs-human-decision') return settle(pause(3,step,result));
        const final = result.rounds.at(-1);
        if (result.status === 'pass') {
          context = { ...context,pageVersion:final.pageVersion,pagePack:repairedPack ?? context.pagePack };
          result = {status:'pass',stagePath:join(final.root,'stage-record.json')};
        }
      } else if (step === 'B4') {
        context = {basePackVersion:ver('B3'),scopeVersion:ver('A')};
        begin(step);
        result = runBDelta({ ...opts,runDir:state.revision.runDir,basePack:dirname(path('B3')),expectVersion:ver('B3'),scopeVersion:ver('A') });
      } else if (step === 'C4') {
        begin(step);
        result = await runCPatch({ ...localInput(step),baseCheck:path('C3'),baseCheckVersion:ver('C3'),...get('C3').context,
          deltaPack:dirname(path('B4')),deltaVersion:ver('B4'),handoffPack:dirname(path('B3')) });
        if (result.result === 'needs-human-decision') return settle(pause(3,step,result));
        context = {pagePack:result.pagePack,pageVersion:result.pageVersion,scopeVersion:ver('A')};
      } else if (step === 'D' || step === 'F') {
        context = step === 'D' ? page() : design();
        if (step === 'F' && !verified.has('E')) continue;
        if (!opts.confirmation || !opts.confirmationSha256) return pause(3,step,{ inputs:context });
        begin(step);
        result = step === 'D' ? approve({ ...opts,...context }) : approveF({ ...opts,...context });
      } else if (step === 'P') {
        context = { ...page(),approval:path('D'),approvalVersion:ver('D'),scopeVersion:ver('A') };
        if (!opts.output) return pause(3,step,{ inputs:context });
        if (!opts.translations) return {status:'stopped',step,reason:'缺 B3 翻译表路径（translations）'};
        begin(step);
        result = runPCompress({ ...opts,...context,translations:opts.translations });
        if (result.status === 'fail') return settle({status:'stopped',step,result});
      } else if (step === 'E') {
        context = {scopeVersion:ver('A')};
        begin(step);
        result = await runEBuild({ ...localInput(step),...design() });
        if (result.result === 'skipped') { settle(); continue; }
      } else if (step === 'xdsite') {
        context = design();
        if (plan.G?.skipXdsite === true) continue;
        if (!state.preview) {
          begin('xdsite-preview');
          state.preview = buildPreviewSite({ ...context,output:opts.previewOutput,beforePublish,...(verified.has('P') ? {pRecord:dirname(path('P')),pVersion:ver('P')} : {}) });
          settle();
        }
        const deploy = { ...opts,...context,...state.preview,...(verified.has('P') ? {pRecord:dirname(path('P')),pVersion:ver('P')} : {}) };
        if (!opts.deployConfirmation || !opts.deployConfirmationSha256) return pause(4,step,state.preview);
        const publishedPlan = deploymentPlan({ ...deploy,confirmation:opts.deployConfirmation,confirmationSha256:opts.deployConfirmationSha256 });
        if (!opts.receipt || !opts.receiptSha256) return pause(4,step,publishedPlan);
        const delivery = await reviewPreview(publishedPlan.plan,deploy,local.xdsite);
        (state.previewChecks ??= []).push(delivery);
        persist();
        if (!delivery.previewAllowed) return {status:'stopped',step,delivery,reason:delivery.message};
        if (opts.batches?.length) {
          const batches = opts.batches.map(item => boundJson(plainPath(item.path),item.sha256).value);
          const decisions = opts.decisions ? boundJson(plainPath(opts.decisions.path),opts.decisions.sha256).value : {};
          const triage = triageComments({round:inspectRound(deploy.roundDir,verified.has('P') ? {pRecord:dirname(path('P')),pVersion:ver('P')} : {}),batches,decisions});
          if (!opts.decisions || triage.comments.some(item => item.route === 'manual')) return { ...pause(4,step,triage),delivery };
        }
        if (!opts.confirmation || !opts.confirmationSha256) return {delivery,...pause(4,step,{manifestSha256:deploy.manifestSha256})};
        begin(step);
        result = approveXdsite(deploy);
      } else if (step === 'G') {
        context = { ...design(),...(verified.has('xdsite') ? {xdsiteRecord:path('xdsite'),xdsiteVersion:ver('xdsite')} : {}) };
        if (opts.skipXdsite === true && (!opts.skipConfirmation || !opts.skipConfirmationSha256)) return pause(4,step,'缺用户批准的跳过凭证');
        context = {...context,skipXdsite:opts.skipXdsite,skipConfirmationSha256:opts.skipConfirmationSha256,
          sizeConfirmationSha256:opts.sizeConfirmationSha256};
        begin(step);
        result = await runGPackage({ ...opts,...context });
        if (result.status === 'needs-input') return withDelivery(settle(pause(5,step,result)));
      } else if (step === 'H') {
        context = {...get('G').context,gRecord:path('G'),gVersion:ver('G'),slug:opts.slug,version:opts.version,
          confirmationSha256:opts.confirmationSha256};
        if (!opts.confirmation || !opts.confirmationSha256) return withDelivery(pause(5,step,{gVersion:ver('G'),gDigest:verified.get('G').record.output.digest}));
        const freeze = { ...opts,...context };
        const binding = sha256Hex(freeze);
        const resume = state.inFlight?.step === 'H';
        if (resume) need(state.inFlight.binding === binding,'冻结输入已变，不能续用中断请求');
        else begin(step,binding);
        result = runHFreeze(freeze,{resume});
      }
      if (!passed(result)) return settle({status:'stopped',step,result});
      remember(step,result.stagePath ?? result.record,context);
    }
    return withDelivery({status:'pass',record:path('H'),version:ver('H')});
  } finally { try { lock.cleanup(); } finally { lock.release(); } }
}

export async function main(argv) {
  try {
    const {values} = parseArgs({args:argv,options:{input:{type:'string'},'input-sha256':{type:'string'},'reconcile-only':{type:'boolean'},help:{type:'boolean'}}});
    if (values.help) { console.log('auto-onepage --input <JSON> --input-sha256 <SHA-256> [--reconcile-only]'); return 0; }
    prepareEnv();
    const {value} = boundJson(plainPath(values.input),values['input-sha256']);
    const result = await runAutoOnePage(value,{}, {reconcileOnly:values['reconcile-only']});
    console.log(JSON.stringify(result));
    return ['pass','reconciled'].includes(result.status) ? 0 : result.status === 'waiting' ? 2 : 1;
  } catch (error) { console.error(JSON.stringify({status:'stopped',reason:error.message})); return 1; }
}
