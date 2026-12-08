import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { resolveModule } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { sha256Hex } from '../src/canonical.mjs';
import { byteDigest } from '../src/handoff-check.mjs';
import { assertNavigationRegions, confirmedNavigationChanges, navigationDerivation, navigationRule,
  replayNavigationProof, verifyNavigationEvidence } from '../src/c-check/navigation-reference.mjs';

const pngPath=resolveModule('pngjs');
const { PNG }=createRequire(pngPath)(pngPath);
const ref=id=>({id,scope:'page'});
const screen={nodeId:'screen',scope:'page',end:'pc',domId:'screen-dom',role:'sec'};
const common={kind:'navigation-selection',status:'determined',screen:ref('screen'),end:'pc'};
const selectedArt={id:'selected',scope:'component-set:nav'};
const confirmed={
  ...common,id:'select-right',subject:ref('right'),basis:'decision',
  evidence:{group:ref('nav'),selectedHere:false,confirmation:{basis:'decision',value:{target:'screen',selectedArt:'selected'}}},
  contract:{target:ref('screen'),selectedArt},
};
const previous={
  ...common,id:'select-left',subject:ref('left'),
  evidence:{group:ref('nav'),selectedHere:true},contract:{target:ref('other'),selectedArt},
};
const obligations={obligations:[previous,confirmed]};

test('导航只消费该屏显式 B2 确认，并拒绝从报告删去整份派生证据', () => {
  assert.deepEqual(confirmedNavigationChanges(obligations,screen),[
    {obligationId:confirmed.id,from:ref('left'),to:ref('right'),selectedArt},
  ]);
  const unsigned=structuredClone(obligations);
  delete unsigned.obligations[1].evidence.confirmation;
  assert.throws(()=>confirmedNavigationChanges(unsigned,screen),/B2 显式确认/);
  const wrong=structuredClone(obligations);
  wrong.obligations[1].evidence.confirmation.value.selectedArt='alternate';
  assert.throws(()=>confirmedNavigationChanges(wrong,screen),/B2 显式确认/);
  const meta={nodes:[screen,{capturePrecondition:{}}],tabBindings:[]};
  assert.throws(()=>verifyNavigationEvidence(meta,{},obligations),/缺 B2 确认导航证据/);
  assert.throws(()=>verifyNavigationEvidence(meta,{navigationSelection:{cases:[]}},{}),/未经确认的派生/);
});

test('确认导航从独立图层复现原图后才迁移，拒绝错底图、篡改图层、坐标及遮罩', () => {
  const bg=[35,45,60,255], bar=[246,174,30,255], text=[254,249,246,255];
  const png=pixels=>PNG.sync.write({width:pixels.length,height:1,data:Buffer.from(pixels.flat())});
  const sources={screen:png([text,bar,bg,text]),base:png([bg,bg,bg,bg]),
    highlight:png([bar,bar]),leftText:png([text]),rightText:png([text])};
  const read=path=>sources[path];
  const clip=[0,0,4,1];
  const layer=(nodeId,x,width)=>({nodeId,box:[x,0,width,1],clip,scale:1});
  const base=layer('base',0,4), left=layer('leftText',0,1), right=layer('rightText',3,1);
  const plan={obligationId:confirmed.id,from:ref('left'),to:ref('right'),selectedArt,
    region:clip,scale:1,affected:['left-dom','right-dom'],
    before:[base,layer('highlight',0,2),left,right],after:[base,left,layer('highlight',2,2),right]};
  const receipt=nodeId=>({nodeId,path:nodeId,sha256:byteDigest(read(nodeId))});
  const bind=stack=>stack.map(row=>({...row,...receipt(row.nodeId)}));
  const proof={derivedFrom:navigationDerivation,fileVersion:'version',ruleDigest:sha256Hex(navigationRule),source:receipt('screen'),
    plans:[{...plan,before:bind(plan.before),after:bind(plan.after)}]};
  const replay=value=>replayNavigationProof(value,[plan],screen,'version',read);
  assert.deepEqual(PNG.sync.read(replay(proof)).data,Buffer.from([text,bg,bar,text].flat()));
  const position=structuredClone(proof);
  position.plans[0].after[2].box[0]=1;
  assert.throws(()=>replay(position),/图层身份或几何/);
  assert.throws(()=>replay({...proof,fileVersion:'old-version'}),/同版图层身份/);
  const alias=structuredClone(proof);
  alias.plans[0].after[2].path='base';
  assert.throws(()=>replay(alias),/路径绑定多个图层身份/);
  sources.base=png([[80,5,10,255],bg,bg,bg]);
  assert.throws(()=>replay(proof),/SHA-256/);
  const forged=structuredClone(proof);
  sources.base=png([bg,bg,[80,5,10,255],bg]);
  for (const stack of [forged.plans[0].before,forged.plans[0].after]) stack[0].sha256=byteDigest(sources.base);
  assert.throws(()=>replay(forged),/未复现原稿/);
  assert.throws(()=>assertNavigationRegions([plan],[[2,0,1,1]]),/不得重叠/);
});
