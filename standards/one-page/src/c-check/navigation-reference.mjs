import { allNodesOf } from '../../../figma-naming/tool/src/inventory.mjs';
import { createRequire } from 'node:module';
import { resolveModule } from '../../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { byteDigest, endFile } from '../handoff-check.mjs';
import { sampleLayer } from './reference-layers.mjs';
import { canonicalJson, sha256Hex } from '../canonical.mjs';
import { caseTargetRegion, criticalModules, pixelScope, viewportScale } from './pixel-scope.mjs';

export const navigationDerivation = 'b2-confirmed-navigation-selection';
export const navigationRule = Object.freeze({version:'confirmed-navigation/v1',originalPixelmatchThreshold:0.1, originalMaxDifference:0.0001, premultipliedChannelError:2});
const same = (a,b) => canonicalJson(a ?? null) === canonicalJson(b ?? null);
const ref = node => ({id:node.id,scope:node.scope});
const key = value => canonicalJson(value);
const unit = n => Math.abs(n-Math.round(n)) < 1e-6;
export const overlaps = (a,b) => a[0]<b[0]+b[2] && b[0]<a[0]+a[2] && a[1]<b[1]+b[3] && b[1]<a[1]+a[3];
const clipRect = (a,b) => {
  const x=Math.max(a[0],b[0]), y=Math.max(a[1],b[1]);
  return [x,y,Math.max(0,Math.min(a[0]+a[2],b[0]+b[2])-x),Math.max(0,Math.min(a[1]+a[3],b[1]+b[3])-y)];
};

export function confirmedNavigationChanges(obligations, screen) {
  const rows = (obligations?.obligations ?? []).filter(row => row.kind === 'navigation-selection' && row.end === screen.end
    && row.screen?.id === screen.nodeId && row.screen.scope === screen.scope && row.evidence.group);
  return [...Map.groupBy(rows,row=>key(row.evidence.group)).values()].flatMap(group => {
    const previous=group.filter(row=>row.evidence.selectedHere === true);
    const next=group.filter(row=>row.status==='determined' && row.contract?.target?.id === screen.nodeId
      && row.contract.target.scope === screen.scope);
    if (next.length !== 1 || previous.some(row=>row.id === next[0].id) || !previous.length) return [];
    const [to]=next;
    const confirmation=to.evidence.confirmation;
    if (previous.length !== 1 || previous[0].status !== 'determined' || !confirmation || !to.basis || confirmation.basis !== to.basis
      || confirmation.value?.target !== to.contract.target.id || confirmation.value?.selectedArt !== to.contract.selectedArt?.id) {
      throw new Error('原稿导航高亮偏移缺有效的 B2 显式确认');
    }
    return [{obligationId:to.id,from:previous[0].subject,to:to.subject,selectedArt:to.contract.selectedArt}];
  });
}

export function navigationLayerPlans({inventories,obligations,meta,state,viewport}) {
  if (state.caseId !== 'default' || state.evidenceType === 'variant-panel') return [];
  const {screen}=state;
  const changes=confirmedNavigationChanges(obligations,screen);
  if (!changes.length) return [];
  const inventory=inventories?.[screen.end];
  if (!inventory) throw new Error('导航派生缺同版 B3 清单');
  const nodes=allNodesOf(inventory);
  const index=new Map(nodes.map(node=>[key(ref(node)),node]));
  const get=reference=>index.get(key(reference));
  const root=get({id:screen.nodeId,scope:screen.scope});
  const visible=node=>node.designVisible!==false && node.visible!==false;
  const children=Map.groupBy(nodes.filter(visible),node=>key({id:node.parentId??null,scope:node.scope}));
  const childrenOf=node=>children.get(key(ref(node)))??[];
  const links=(inventory.relations??[]).filter(row=>row.status==='determined' && row.kind==='instance-uses-variant');
  const variant=node=> {
    const use=links.filter(row=>same(ref(node),{id:row.from.id,scope:row.from.scope}));
    return use.length===1 ? get({id:use[0].to.id,scope:use[0].to.scope}) : null;
  };
  const scale=viewportScale(screen,viewport);
  const view=[0,0,viewport.width,viewport.height];
  const rect=box=>[(box.x-root.box.x)*scale,(box.y-root.box.y)*scale,box.w*scale,box.h*scale];
  const painted=node=>node.renderBox && root.pageBox
    ? [(node.renderBox.x-root.pageBox.x)*scale,(node.renderBox.y-root.pageBox.y)*scale,node.renderBox.w*scale,node.renderBox.h*scale]
    : rect(node.box);
  const layer=(node,clip,box=rect(node.box))=>({nodeId:node.id,box,clip,scale:box.every(unit)?scale:1,...(node.type==='TEXT' ? {text:true} : {})});
  const localBox=(label,owner)=>[label.box.x-owner.box.x,label.box.y-owner.box.y,label.box.w,label.box.h];
  const visualText=node=>{ const {characters,...paint}=node.text; return paint; };
  const copied=(node,master)=>node?.id.startsWith('I') && node.id+';'+master;
  const copies=owner=>nodes.filter(node=>node.scope===owner.scope && node.ancestorIds?.includes(owner.id)
    && node.role==='copy' && node.text?.characters && visible(node));
  function standaloneLabel(owner, source, other) {
    const text=copies(owner);
    const declared=copies(source);
    const alternate=copies(other);
    if (text.length!==1 || declared.length!==1 || alternate.length!==1 || !text[0].box) throw new Error('导航项缺唯一原稿文字层');
    const [label]=text,[current]=declared,[wanted]=alternate;
    if (!same(visualText(label),visualText(current)) || !same(localBox(label,owner),localBox(current,source))
      || !same(localBox(current,source),localBox(wanted,other))) throw new Error('导航文字外观缺同态布局证明');
    if (same(visualText(current),visualText(wanted))) return {label,donor:label};
    const donors=nodes.filter(node=>node.scope===owner.scope && node.role==='btn' && visible(node)
      && variant(node)?.id===other.id).flatMap(candidate=>copies(candidate).filter(copy=>copy.text.characters===label.text.characters
        && same(visualText(copy),visualText(wanted)) && same(localBox(copy,candidate),localBox(label,owner))));
    if (!donors.length) throw new Error('导航项缺同版同文字的选中态或普通态源层');
    return {label,donor:donors[0]};
  }
  const plans=[];
  for (const change of changes) {
    const from=get(change.from), to=get(change.to);
    if (!from?.box || !to?.box || from.parentId!==to.parentId || from.scope!==to.scope
      || !to.ancestorIds?.includes(root.id) || !from.ancestorIds?.includes(root.id)) throw new Error('导航高亮两端缺同屏同组宿主');
    const selected=variant(from), normal=variant(to);
    if (!selected || !normal || normal.id===selected.id || normal.scope!==selected.scope || !same(ref(selected),change.selectedArt)) {
      throw new Error('导航缺同组件集的选中态和普通态');
    }
    const art=childrenOf(selected).filter(node=>node.role==='img' && node.box);
    const source=childrenOf(from).find(node=>node.id===copied(from,art[0]?.id));
    const firstText=standaloneLabel(from,selected,normal);
    const lastText=standaloneLabel(to,normal,selected);
    if (art.length!==1 || !source?.box || !same(source.style,art[0].style)
      || !same(localBox(source,from),localBox(art[0],selected)) || childrenOf(from)[0]!==source) {
      throw new Error('原稿高亮底板无法由确认的同版素材唯一复现');
    }
    const allowed=[{control:from,text:firstText.label,additional:source},{control:to,text:lastText.label}];
    for (const {control,text,additional} of allowed) {
      const extras=childrenOf(control).filter(child=>child!==additional && child.id!==text.id && !text.ancestorIds.includes(child.id));
      if (extras.length) throw new Error('导航项含无法独立迁移的其他可见层');
    }
    const [dx,dy,w,h]=localBox(art[0],selected);
    const oldBox=rect(source.box);
    const newBox=rect({x:to.box.x+dx,y:to.box.y+dy,w,h});
    const drawings=[oldBox,newBox,...[firstText,lastText].filter(({label,donor})=>label!==donor).map(({label})=>rect(label.box))];
    const a=Math.floor(Math.min(...drawings.map(box=>box[0]))+1e-6);
    const b=Math.floor(Math.min(...drawings.map(box=>box[1]))+1e-6);
    const region=clipRect([a,b,Math.ceil(Math.max(...drawings.map(box=>box[0]+box[2]))-1e-6)-a,
      Math.ceil(Math.max(...drawings.map(box=>box[1]+box[3]))-1e-6)-b],view);
    if (!region[2] || !region[3] || plans.some(plan=>overlaps(plan.region,region))) throw new Error('导航派生裁框为空或重复覆盖');
    const affected=criticalModules(meta,screen,state).filter(node=>node.ancestors?.includes(from.parentId)
      && drawings.some(box=>{const v=caseTargetRegion(meta,state,node,viewport);return v && overlaps(v.region,box);}))
      .map(node=>node.domId).sort();
    if (affected.length<2) throw new Error('导航派生缺受影响控制项');
    const split=new Set([...source.ancestorIds,...firstText.label.ancestorIds,...lastText.label.ancestorIds]);
    const replacements=new Map([[firstText.label.id,firstText.donor],[lastText.label.id,lastText.donor]]);
    const before=[], after=[];
    function walk(node,inheritedClip) {
      const clip=node.clipsContent ? clipRect(inheritedClip,rect(node.box)) : inheritedClip;
      const style=node.style??{};
      if ([...(style.fills??[]),...(style.strokes??[]),...(style.effects??[])].some(paint=>paint.visible!==false
        && paint.opacity!==0 && paint.color?.a!==0) || (style.opacity??1)!==1
        || !['PASS_THROUGH','NORMAL'].includes(style.blendMode??'PASS_THROUGH')) {
        throw new Error('导航分层祖容器有不能拆分的绘制：'+node.id);
      }
      if (node===to) after.push(layer(art[0],clip,newBox));
      for(const child of childrenOf(node)) {
        if (!child.box || !overlaps(painted(child),region) || !overlaps(clip,region)) continue;
        if (split.has(child.id)) { walk(child,clip); continue; }
        const native=layer(child,clip);
        if (!['PASS_THROUGH','NORMAL'].includes(child.style?.blendMode??'PASS_THROUGH')) throw new Error('导航重叠源层混合方式不支持');
        before.push(native);
        if (child!==source) after.push(replacements.has(child.id) ? layer(replacements.get(child.id),clip,native.box) : native);
      }
    }
    walk(root,view);
    if (before.filter(row=>row.nodeId===source.id).length!==1 || after.filter(row=>row.nodeId===art[0].id).length!==1) {
      throw new Error('导航原态或确认态缺唯一高亮绘制');
    }
    plans.push({...change,region,scale,affected,before,after});
  }
  return plans;
}

const require=createRequire(import.meta.url);
const pngApi=()=>require(resolveModule('pngjs')).PNG;
const roundRgb = rgb => rgb.map(Math.round);

function composite(stack, scale, x, y) {
  const rgb=[0,0,0];
  let alpha=0, quantized=false, edge=false;
  for (const layer of stack) {
    const sample=sampleLayer(layer.image,layer,scale,x,y);
    const a=sample[3];
    if (a===0) continue;
    for (let channel=0;channel<3;channel++) rgb[channel]=sample[channel]+rgb[channel]*(1-a);
    alpha=a+alpha*(1-a);
    if (a>=1-1e-6) {
      quantized=layer.scale!==scale;
      edge=layer.text===true;
    } else {
      quantized=true;
      edge=true;
    }
  }
  return { rgb:roundRgb(rgb),alpha,quantized,edge };
}

export function composeNavigationSelection(bytes, plans, readSource) {
  const PNG=pngApi();
  const {default:pixelmatch}=require(resolveModule('pixelmatch'));
  const source=PNG.sync.read(bytes);
  const decoded=new Map();
  const open=stack=>stack.map(layer=>{
    if (!decoded.has(layer.path)) decoded.set(layer.path,PNG.sync.read(readSource(layer)));
    return {...layer,image:decoded.get(layer.path)};
  });
  for (const {region,scale,before,after} of plans) {
    const [left,top,width,height]=region;
    if (!region.every(Number.isSafeInteger) || left<0 || top<0 || width<=0 || height<=0
      || left+width>source.width || top+height>source.height) throw new Error('导航派生越出原图');
    const original=open(before), corrected=open(after);
    const locked=Buffer.alloc(width*height*4), rebuilt=Buffer.alloc(locked.length);
    let changed=0;
    for (let dy=0;dy<height;dy++) for (let dx=0;dx<width;dx++) {
      const x=left+dx,y=top+dy;
      const input=(y*source.width+x)*4, crop=(dy*width+dx)*4;
      const initial=composite(original,scale,x,y), next=composite(corrected,scale,x,y);
      if (initial.alpha<1-1e-6 || next.alpha<1-1e-6 || source.data[input+3]!==255) {
        throw new Error('导航独立图层未覆盖原稿底图');
      }
      if (!initial.edge && initial.rgb.some((value,channel)=>Math.abs(value-source.data[input+channel])
        > (initial.quantized ? navigationRule.premultipliedChannelError : 0))) throw new Error('导航独立图层未复现原稿不透明背景');
      locked.set(source.data.subarray(input,input+4),crop);
      rebuilt.set([...initial.rgb,255],crop);
      // Preserve authored pixels where the same independent drawing yields the same value.
      if (next.rgb.some((value,channel)=>value!==initial.rgb[channel])) {
        source.data.set(next.rgb,input);
        changed++;
      }
    }
    const differing=pixelmatch(locked,rebuilt,null,width,height,{
      threshold:navigationRule.originalPixelmatchThreshold,includeAA:true,
    });
    if (!changed || differing/(width*height)>navigationRule.originalMaxDifference) {
      throw new Error('导航独立分层原态自校验未通过：'+differing+'/'+(width*height));
    }
  }
  return PNG.sync.write(source);
}

const stackPlan = stack => stack.map(({path,sha256,...layer})=>layer);
export function replayNavigationProof(proof, plans, screen, fileVersion, read, bytes) {
  if (!plans.length || proof?.derivedFrom!==navigationDerivation || proof.fileVersion!==String(fileVersion)
    || proof.ruleDigest!==sha256Hex(navigationRule) || proof.source?.nodeId!==screen.nodeId
    || !same(proof.plans?.map(({before,after,...plan})=>({...plan,before:stackPlan(before),after:stackPlan(after)})),plans)) {
    throw new Error('导航派生缺有效 B2 确认、同版图层身份或几何');
  }
  const identities=new Map();
  for (const row of [proof.source,...proof.plans.flatMap(plan=>[...plan.before,...plan.after])]) {
    const identity=[row.nodeId,row.sha256,row.scale??null];
    if (identities.has(row.path) && !same(identities.get(row.path),identity)) {
      throw new Error('导航独立源图路径绑定多个图层身份');
    }
    identities.set(row.path,identity);
  }
  const readSource=row=>{
    const data=read(row.path);
    if (byteDigest(data)!==row.sha256) throw new Error('导航独立源图 SHA-256 不符');
    return data;
  };
  const original=readSource(proof.source);
  return composeNavigationSelection(bytes??original,proof.plans,readSource);
}

export function navigationEvidenceFiles(evidence) {
  if (!evidence) return [];
  const sources=evidence.cases.flatMap(({proof})=>[proof.source,...proof.plans.flatMap(plan=>[...plan.before,...plan.after])]);
  return [evidence.manifest,...Object.values(evidence.inventories),...new Set(sources.map(row=>row.path))];
}

export function assertNavigationRegions(before, after) {
  if (before.some(plan=>after.some(region=>overlaps(plan.region,region)))) throw new Error('确认导航裁框不得重叠其他派生或遮罩');
}

function verifyReferenceCrop(expected,actual,region,isFull) {
  const [left,top,width,height]=region;
  if (isFull ? expected.width!==actual.width || expected.height!==actual.height
    : actual.width!==width || actual.height!==height) throw new Error('派生导航图尺寸不符');
  for (let dy=0;dy<height;dy++) {
    const offset=((top+dy)*expected.width+left)*4;
    const actualOffset=isFull ? offset : dy*width*4;
    if (!expected.data.subarray(offset,offset+width*4).equals(actual.data.subarray(actualOffset,actualOffset+width*4))) {
      throw new Error('导航证据须与同版独立合成结果完全一致');
    }
  }
}

export function verifyNavigationEvidence(meta,report,obligations,read) {
  const cases=pixelScope(meta).filter(state=>state.caseId==='default' && state.evidenceType!=='variant-panel' && confirmedNavigationChanges(obligations,state.screen).length);
  const evidence=report.navigationSelection;
  if (!cases.length && !evidence) return;
  if (!evidence || !cases.length || evidence.cases?.length!==cases.length) throw new Error('缺 B2 确认导航证据或存在未经确认的派生');
  const rawManifest=read(evidence.manifest);
  if (byteDigest(rawManifest)!==meta.b3.digest) throw new Error('导航证据缺同版 B3 来源清单');
  const manifest=JSON.parse(rawManifest);
  const fileVersion=manifest.scope.fileVersion;
  const inventories=Object.fromEntries([...new Set(cases.map(state=>state.screen.end))].map(end=>{
    const raw=read(evidence.inventories[end]);
    if (byteDigest(raw)!==manifest.files[endFile(end)]?.sha256) throw new Error('导航证据缺同版原稿图层清单');
    return [end,JSON.parse(raw).inventory];
  }));
  for (const state of cases) {
    const {screen,caseId}=state;
    const match=evidence.cases.filter(row=>row.screenId===screen.domId && row.caseId===caseId);
    if (match.length!==1) throw new Error('同版导航证据缺失或重复');
    const {proof,viewport}=match[0];
    const plans=navigationLayerPlans({meta,state,viewport,inventories,obligations});
    const pixels=report.pixels.filter(row=>row.screenId===screen.domId && row.caseId===caseId);
    const full=pixels.find(row=>row.region===null);
    if (!full || !same(full.viewport,viewport)) throw new Error('同版导航证据缺对应整屏');
    const PNG=pngApi();
    const expected=PNG.sync.read(replayNavigationProof(proof,plans,screen,fileVersion,read));
    const reference=PNG.sync.read(read(full.artifacts.reference));
    const proofDigest=sha256Hex(proof);
    if (pixels.some(row=>row.ready?.navigationSelection!==proofDigest || !same(row.viewport,viewport))) {
      throw new Error('像素状态缺确认导航派生绑定');
    }
    assertNavigationRegions(plans,[...(full.textMasks??[]),...(full.designMasks??[])].map(row=>row.rect));
    for (const plan of plans) {
      verifyReferenceCrop(expected,reference,plan.region,true);
      for (const domId of plan.affected) {
        const local=pixels.find(row=>row.domId===domId && row.region);
        if (!local) throw new Error('确认导航缺受影响的局部证据');
        verifyReferenceCrop(reference,PNG.sync.read(read(local.artifacts.reference)),local.region,false);
      }
    }
  }
}
