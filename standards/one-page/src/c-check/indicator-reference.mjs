import { createRequire } from 'node:module';
import { allNodesOf } from '../../../figma-naming/tool/src/inventory.mjs';
import { resolveModule } from '../../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { canonicalJson, sha256Hex } from '../canonical.mjs';
import { byteDigest, endFile } from '../handoff-check.mjs';
import { selectedIndicator } from '../viewport-layout.mjs';
import { initialOwnerPages, pixelScope } from './pixel-scope.mjs';
import { arrowLayerPlan, sampleLayer } from './reference-layers.mjs';
import { overlaps } from './navigation-reference.mjs';

const require = createRequire(import.meta.url);
const PNG = () => require(resolveModule('pngjs')).PNG;
const compare = () => require(resolveModule('pixelmatch')).default;
const same = (a,b) => canonicalJson(a ?? null) === canonicalJson(b ?? null);
const ref = ({id,scope}) => ({id,scope});
const drawn = node => node.designVisible !== false && node.visible !== false;
export const indicatorRule = Object.freeze({
  version:'native-area-indicator/v1', kernel:'uniform-area-1x1-or-2x2', phase:[0,0],
  alpha:'premultiplied-source-over', rounding:'nearest-half-up-after-native-composition-and-area-average',
  channelError:2, threshold:0.1, localMax:0.06,
});
const epsilon = 1e-6;
const activeObligations = (obligations,screen) => (obligations?.obligations ?? []).filter(row => row.kind === 'indicator'
  && row.end === screen.end && row.status === 'determined' && row.contract?.mode === 'interactive'
  && same(row.screen,{id:screen.nodeId,scope:screen.scope}));

export function indicatorPlans({meta,state,viewport,config,inventories,obligations}) {
  if (state.evidenceType === 'variant-panel' || state.caseId !== 'default') return [];
  const {screen} = state;
  const traces = meta.nodes.filter(node => node.end === screen.end && node.module === screen.nodeId);
  const relevant = activeObligations(obligations,screen).flatMap(row => {
    const owner = traces.find(node => same({id:node.nodeId,scope:node.scope},row.contract.owner));
    return owner && initialOwnerPages(owner.domId,screen.end,meta,config)===1 ? [row] : [];
  });
  if (!relevant.length) return [];
  const inventory = inventories?.[screen.end];
  if (!inventory) throw new Error('指示条缺同版独立图层清单');
  const nodes = allNodesOf(inventory).filter(node => node.scope === screen.scope && drawn(node));
  const get = id => nodes.find(node => node.id === id);
  const root = get(screen.nodeId);
  const dimensions = [root.box.w,root.box.h];
  const divisor = dimensions[0]/viewport.width;
  if (![1,2].includes(divisor) || dimensions[1]/viewport.height!==divisor) throw new Error('指示条无可复现整屏采样相位');
  const layout = node => [node.box.x-root.box.x,node.box.y-root.box.y,node.box.w,node.box.h];
  const paint = node => node.renderBox && root.pageBox ? [node.renderBox.x-root.pageBox.x,
    node.renderBox.y-root.pageBox.y,node.renderBox.w,node.renderBox.h] : layout(node);
  const within = (outer,inner) => inner[0]>=outer[0] && inner[1]>=outer[1] && inner[0]+inner[2]<=outer[0]+outer[2]
    && inner[1]+inner[3]<=outer[1]+outer[3];
  return relevant.map(row => {
    const track=get(row.subject.id), owner=get(row.contract.owner.id);
    const trace=traces.find(node => node.nodeId===track?.id);
    const segments=nodes.filter(node => node.parentId===track?.id);
    const active=selectedIndicator(segments);
    if (!track || !owner || !active || !same(ref(track),row.subject) || !same(ref(owner),row.contract.owner)
      || !track.ancestorIds.includes(owner.id) || !same(trace?.singleIndicator,{nodeId:active.id,width:active.parentBox.w,height:active.parentBox.h})) {
      throw new Error('单页指示条缺同版激活段或宿主关系');
    }
    const [x,y,w,h]=paint(track);
    const left=Math.floor(x/divisor)-1, top=Math.floor(y/divisor)-1;
    const region=[left,top,Math.ceil((x+w)/divisor)+1-left,Math.ceil((y+h)/divisor)+1-top];
    const native=region.map(value=>value*divisor);
    if (!within([0,0,...dimensions],native)) throw new Error('指示条裁框越出锁版屏幕');
    const {stack}=arrowLayerPlan(inventory,screen,track.id,native,{width:dimensions[0],height:dimensions[1]});
    const original=stack.find(layer=>layer.stage==='arrow');
    const painted=segments.some(node=>!same(layout(node),paint(node)));
    let old=segments.map(node=>({...original,nodeId:node.id,box:layout(node),scale:1,bounds:'layout'}));
    if (painted) {
      const style=owner.style??{};
      const hasPaint=[...(style.fills??[]),...(style.strokes??[]),...(style.effects??[])].some(p=>
        p.visible!==false && p.opacity!==0 && p.color?.a!==0);
      const isolated=owner.id===track.parentId && !hasPaint && !nodes.some(node =>
        node.parentId===owner.id && node.id!==track.id && node.box && overlaps(paint(node),native));
      if (!isolated) throw new Error('含外溢指示段的宿主无法独立分离');
      old=[{...original,nodeId:owner.id,box:paint(owner),scale:1,bounds:'paint'}];
    }
    const activeBox=painted ? paint(active) : layout(active);
    activeBox[0]+=(layout(track)[2]-layout(active)[2])/2+layout(track)[0]-layout(active)[0];
    if (!within(native,activeBox) || painted && !within(native,paint(track))) throw new Error('居中激活段越出派生边界');
    return {obligationId:row.id,domId:trace.domId,divisor,dimensions,region,
      before:stack.flatMap(layer=>layer.stage==='arrow'?old:[{...layer,bounds:'layout'}]),
      after:stack.flatMap(layer=>layer.stage==='arrow'?[{...original,nodeId:active.id,box:activeBox,scale:1,bounds:painted?'paint':'layout'}]:[{...layer,bounds:'layout'}])};
  });
}

export const indicatorSources = proof => [proof.source,proof.native,...proof.plans.flatMap(plan=>[...plan.before,...plan.after])];
const strip = stack => stack.map(({path,sha256,...geometry})=>geometry);
const sharp = stack => stack.filter(layer => layer.stage==='arrow');
const color = (stack,x,y) => stack.reduce((destination,layer)=>{
  const source=sampleLayer(layer.image,layer,1,x,y);
  return destination.map((value,index)=>source[index]+value*(1-source[3]));
},[0,0,0,0]);

export function replayIndicatorEvidence(proof,plans,screen,fileVersion,read,output,record=false) {
  if (!plans.length || proof?.ruleDigest!==sha256Hex(indicatorRule) || !same(proof.sampler,indicatorRule)
    || proof.fileVersion!==String(fileVersion) || proof.source?.nodeId!==screen.nodeId || proof.native?.nodeId!==screen.nodeId
    || !same(proof.plans?.map(({before,after,stats,...plan})=>({...plan,before:strip(before),after:strip(after)})),plans)) {
    throw new Error('指示条派生的义务、同版来源或几何不符');
  }
  const P=PNG(), match=compare(), images=new Map();
  const sources=new Map();
  for (const row of indicatorSources(proof)) {
    const identity=[row.nodeId,row.sha256,row.scale??null,row.bounds??null];
    if (sources.has(row.path) && !same(sources.get(row.path),identity)) throw new Error('指示条源图路径绑定多个图层身份');
    sources.set(row.path,identity);
    if (images.has(row.path)) continue;
    const bytes=read(row.path);
    if (byteDigest(bytes)!==row.sha256) throw new Error('指示条源图 SHA-256 不符');
    images.set(row.path,P.sync.read(bytes));
  }
  const locked=images.get(proof.source.path), native=images.get(proof.native.path);
  const result=P.sync.read(output ?? read(proof.source.path));
  for (const plan of proof.plans) {
    const {divisor,dimensions,region}=plan;
    const [left,top,width,height]=region;
    if (!same([native.width,native.height],dimensions) || !same([locked.width,locked.height],dimensions.map(n=>n/divisor))
      || !same([result.width,result.height],[locked.width,locked.height])) throw new Error('指示条整屏像素原点或尺寸不符');
    const load=layers=>layers.map(layer=>({...layer,image:images.get(layer.path)}));
    const before=load(plan.before), after=load(plan.after);
    const oldArt=sharp(before), newArt=sharp(after);
    const expected=Buffer.alloc(width*height*4), authored=Buffer.alloc(expected.length);
    const stats={nativeMax:0,nativeOver2:0,targetMax:0,targetOver2:0,partialEdges:0,offEdgeOver2:0,pixelmatch:0,replaced:0};
    for (let y=top;y<top+height;y++) for (let x=left;x<left+width;x++) {
      const old=[0,0,0], single=[0,0,0];
      let oldCoverage=0, newCoverage=0;
      for (let dy=0;dy<divisor;dy++) for (let dx=0;dx<divisor;dx++) {
        const u=x*divisor+dx, v=y*divisor+dy, i=(v*native.width+u)*4;
        const a=color(before,u,v), b=color(after,u,v);
        if (a[3]<1-epsilon || b[3]<1-epsilon || native.data[i+3]!==255) throw new Error('指示条裁框缺独立不透明底图');
        let delta=0;
        for (let c=0;c<3;c++) {
          const channel=Math.round(a[c]);
          delta=Math.max(delta,Math.abs(channel-native.data[i+c]));
          old[c]+=channel;
          single[c]+=Math.round(b[c]);
        }
        stats.nativeMax=Math.max(stats.nativeMax,delta);
        if (delta>indicatorRule.channelError) stats.nativeOver2++;
        oldCoverage+=color(oldArt,u,v)[3];
        newCoverage+=color(newArt,u,v)[3];
      }
      const area=divisor*divisor, edge=oldCoverage>epsilon && oldCoverage<area-epsilon;
      if (edge) stats.partialEdges++;
      const i=(y*locked.width+x)*4, crop=((y-top)*width+x-left)*4;
      if (!result.data.subarray(i,i+4).equals(locked.data.subarray(i,i+4))) throw new Error('指示条与先行派生重叠');
      expected.set(locked.data.subarray(i,i+4),crop);
      const channels=old.map(n=>Math.round(n/area));
      authored.set([...channels,255],crop);
      const delta=Math.max(...channels.map((channel,c)=>Math.abs(channel-locked.data[i+c])));
      stats.targetMax=Math.max(stats.targetMax,delta);
      if (delta>indicatorRule.channelError) {
        stats.targetOver2++;
        if (!edge) stats.offEdgeOver2++;
      }
      if (oldCoverage>epsilon || newCoverage>epsilon) {
        result.data.set(single.map(n=>Math.round(n/area)),i);
        stats.replaced++;
      }
    }
    stats.pixelmatch=match(expected,authored,null,width,height,{threshold:indicatorRule.threshold,includeAA:false});
    if (!stats.replaced || stats.nativeOver2 || stats.offEdgeOver2 || stats.pixelmatch/(width*height)>indicatorRule.localMax) {
      throw new Error('指示条独立原态复算失败：'+JSON.stringify(stats));
    }
    if (record) plan.stats=stats;
    else if (!same(stats,plan.stats)) throw new Error('指示条复算统计与记录不符');
  }
  return P.sync.write(result);
}

export function indicatorEvidenceFiles(evidence) {
  if (!evidence) return [];
  return [evidence.manifest,...Object.values(evidence.inventories),
    ...new Set(evidence.cases.flatMap(({proof})=>indicatorSources(proof).map(row=>row.path)))];
}

export function verifyIndicatorEvidence(meta,report,obligations,config,read) {
  const cases=pixelScope(meta).filter(state=>state.caseId==='default' && state.evidenceType!=='variant-panel'
    && activeObligations(obligations,state.screen).some(row=>meta.nodes.some(node=>node.end===row.end
      && node.nodeId===row.contract.owner.id && node.module===state.screen.nodeId
      && initialOwnerPages(node.domId,node.end,meta,config)===1)));
  const evidence=report.indicatorEvidence;
  if (!cases.length && !evidence) return;
  if (!evidence || cases.length!==evidence.cases?.length) throw new Error('单页指示条证据缺失或不适用');
  const manifestBytes=read(evidence.manifest);
  if (byteDigest(manifestBytes)!==meta.b3.digest) throw new Error('指示条证据缺同版 B3 清单');
  const manifest=JSON.parse(manifestBytes);
  const inventories=Object.fromEntries([...new Set(cases.map(state=>state.screen.end))].map(end=>{
    const bytes=read(evidence.inventories[end]);
    if (byteDigest(bytes)!==manifest.files[endFile(end)]?.sha256) throw new Error('指示条证据缺同版节点清单');
    return [end,JSON.parse(bytes).inventory];
  }));
  const P=PNG();
  function verifyCrop(reference,pixels,region,whole) {
    const [left,top,w,h]=region;
    if (whole ? reference.width!==pixels.width || reference.height!==pixels.height : pixels.width!==w || pixels.height!==h) {
      throw new Error('指示条证据裁框尺寸不符');
    }
    for (let y=0;y<h;y++) {
      const offset=((top+y)*reference.width+left)*4;
      const actual=whole?offset:y*w*4;
      if (!reference.data.subarray(offset,offset+w*4).equals(pixels.data.subarray(actual,actual+w*4))) {
        throw new Error('指示条证据与确定性重放不一致');
      }
    }
  }
  for (const state of cases) {
    const {screen,caseId}=state;
    const matches=evidence.cases.filter(row=>row.screenId===screen.domId && row.caseId===caseId);
    if (matches.length!==1) throw new Error('单页指示条证据重复或缺失');
    const {proof,viewport}=matches[0];
    const plans=indicatorPlans({meta,state,viewport,config,inventories,obligations});
    const pixels=report.pixels.filter(row=>row.screenId===screen.domId && row.caseId===caseId);
    const full=pixels.find(row=>row.region===null);
    if (!full || pixels.some(row=>row.ready?.indicatorEvidence!==sha256Hex(proof) || !same(row.viewport,viewport))) {
      throw new Error('像素状态缺单页指示条派生绑定');
    }
    const binding=sha256Hex({page:report.pageVersion,index:evidence.indexSha256,scopeVersion:report.scopeVersion,
      screen:screen.domId,state:caseId,target:full.domId,ready:full.ready});
    if (binding!==full.binding) throw new Error('指示条像素凭证指纹不符');
    const expected=P.sync.read(replayIndicatorEvidence(proof,plans,screen,manifest.scope.fileVersion,read));
    const reference=P.sync.read(read(full.artifacts.reference));
    for (const plan of plans) {
      if ([...(full.textMasks??[]),...(full.designMasks??[])].some(mask=>overlaps(mask.rect,plan.region))) throw new Error('指示条不能和遮罩重叠');
      verifyCrop(expected,reference,plan.region,true);
      const local=pixels.find(row=>row.domId===plan.domId && row.region);
      if (!local) throw new Error('缺单页指示条局部像素证据');
      verifyCrop(reference,P.sync.read(read(local.artifacts.reference)),local.region,false);
    }
  }
}
