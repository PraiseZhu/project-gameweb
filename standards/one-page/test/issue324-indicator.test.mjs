import test from 'node:test';
import assert from 'node:assert/strict';
import { deriveObligations, obligationCards } from '../src/obligations.mjs';
import { byteDigest, endFile, matchesHandoffObligations } from '../src/handoff-check.mjs';
import { sha256Hex } from '../src/canonical.mjs';
import { auditObligations, definitionEvidencePaths } from '../src/c-check/source-audit.mjs';
import { verifyDefinitionEvidence } from '../src/c-check/evidence.mjs';

const encode = value => Buffer.from(JSON.stringify(value));
const ref = (id,scope='page') => ({id,scope});
const node = (id,scope,type,role,extra={}) => ({id,name:id,scope,type,role,status:'determined',...extra});
const dots = 'component-set:dots', panels = 'component-set:panels';
const instance = (id,scope,parentId) => node(id,scope,'INSTANCE','ind',{
  componentId:'active',indicatorMode:'static',parentId,ancestorIds:[parentId]
});
function fixture() {
  const inventory = {
    nodes:[node('owner','page','INSTANCE','switch',{componentId:'panel',pagination:{kind:'panels',panels:[ref('panel',panels)]}}),
      instance('outside','page','owner')],
    attachments:{componentSets:[
      {id:'dots',variants:[{id:'active'}],nodes:[
        node('dots',dots,'COMPONENT_SET','ind'),node('active',dots,'COMPONENT','ind',{parentId:'dots'})]},
      {id:'panels',variants:[{id:'panel'}],nodes:[
        node('panels',panels,'COMPONENT_SET','switch'),node('panel',panels,'COMPONENT','switch',{parentId:'panels'}),
        instance('inside',panels,'panel')]}
    ]},
    relations:[{kind:'instance-uses-variant',from:ref('owner'),to:{...ref('panel',panels),componentSetId:'panels'},status:'determined'},
      ...[ref('outside'),ref('inside',panels)].flatMap(from => [
        {kind:'ind',from,to:ref('owner'),status:'determined'},
        {kind:'instance-uses-variant',from,to:{...ref('active',dots),componentSetId:'dots'},status:'determined'}])]
  };
  return {scope:{scopeVersion:'a'.repeat(64),fileVersion:'1',languages:['en']},inventories:{pc:inventory}};
}
const legacy = inputs => deriveObligations(inputs,{legacyIndicatorDefinitions:true});
const indicators = pack => pack.obligations.filter(row => row.kind === 'indicator');
const subjects = pack => indicators(pack).map(row => row.subject.id).sort();

test('only page and panel instances require indicator checks, both whole derivations are accepted', () => {
  const inputs = fixture(), current = deriveObligations(inputs), old = legacy(inputs);
  assert.deepEqual(subjects(current),['inside','outside']);
  assert.deepEqual(subjects(old),['active','dots','inside','outside']);
  assert.equal(obligationCards(current).some(card => card.object === 'indicator'),false);
  assert.ok(obligationCards(old).some(card => card.object === 'indicator'));
  for (const pack of [current,old]) assert.ok(matchesHandoffObligations(pack,inputs));
  for (const mutate of [
    rows => rows.splice(rows.findIndex(row => row.subject.id === 'active'),1),
    rows => rows.splice(rows.findIndex(row => row.subject.id === 'outside'),1),
    rows => { rows[0].basis = 'b'.repeat(64); },
    rows => rows.push({...rows[0],id:'extra'})
  ]) {
    const {digest,...body} = structuredClone(old);
    mutate(body.obligations);
    assert.equal(matchesHandoffObligations({...body,digest:sha256Hex(body)},inputs),false);
  }
});

function auditFixture() {
  const inputs = fixture(), pack = legacy(inputs), bytes = encode(pack);
  const meta = {obligations:{version:pack.ruleVersion,digest:pack.digest,sha256:byteDigest(bytes)},
    nodes:[{end:'pc',scope:'page',nodeId:'owner',domId:'host'},
      ...indicators(pack).filter(row => row.contract).map(({subject}) => ({
        end:'pc',scope:subject.scope,nodeId:subject.id,domId:subject.id,indicator:{mode:'static',owner:'host'}
      }))]};
  const browser = ['outside','inside'].map(id => ({id,status:'pass',target:id+':indicator:static'}));
  const audit = inventories => auditObligations(bytes,meta,{actions:{}},browser,inventories);
  const row = (id,inventories) => audit(inventories).find(item => item.id === indicators(pack).find(r => r.subject.id === id).id);
  return {...inputs,bytes,meta,browser,audit,row,pack};
}

test('only same-end, same-scope, proven direct definitions are exempt', () => {
  const {row,inventories,pack,meta,bytes,audit} = auditFixture();
  for (const id of ['dots','active']) {
    const original = indicators(pack).find(r => r.subject.id === id);
    const proof = row(id,inventories);
    assert.ok(proof.reason);
    assert.deepEqual(proof,{id:original.id,basis:original.basis,status:'n_a',reason:proof.reason,domIds:[],findings:[]});
    assert.equal(row(id).status,'not_run');
    assert.equal(row(id,{mobile:inventories.pc}).status,'not_run');
  }
  for (const mutate of [
    set => { set.nodes[0].role = 'switch'; },
    set => { set.nodes[0].type = 'COMPONENT'; },
    set => { set.nodes[1].scope = 'page'; },
    set => { set.nodes[1].parentId = 'nested'; },
    set => { set.nodes[1].type = 'INSTANCE'; },
    set => { set.variants = [{id:'other'}]; },
    set => { set.nodes.shift(); }
  ]) {
    const changed = fixture();
    mutate(changed.inventories.pc.attachments.componentSets[0]);
    assert.equal(row('active',changed.inventories).status,'not_run');
    assert.ok(subjects(deriveObligations(changed)).includes('active'));
  }
  assert.equal(definitionEvidencePaths(bytes,audit()),undefined);
  meta.obligations.sha256 = '0'.repeat(64);
  assert.throws(() => audit(inventories),/摘要/);
});

test('page and switch panel instances require DOM, binding, mode, owner and browser pass', () => {
  for (const id of ['inside','outside']) {
    for (const change of [
      (node,meta) => meta.nodes.splice(meta.nodes.indexOf(node),1),
      node => { delete node.indicator; },
      node => { node.indicator.mode = 'interactive'; },
      node => { node.indicator.owner = 'other'; },
      (node,meta,browser) => { browser.find(result => result.id === id).status = 'fail'; }
    ]) {
      const {row,inventories,meta,browser} = auditFixture();
      assert.equal(row(id,inventories).status,'pass');
      change(meta.nodes.find(node => node.nodeId === id),meta,browser);
      assert.equal(row(id,inventories).status,'fail');
    }
  }
});

test('definition replay binds fixed paths and exact manifest and inventory bytes', () => {
  const {bytes,meta,inventories,audit} = auditFixture();
  const proof = audit({...inventories,mobile:inventories.pc});
  const paths = definitionEvidencePaths(bytes,proof);
  assert.deepEqual(Object.keys(paths.inventories),['pc']);
  const inventory = encode({inventory:inventories.pc});
  const manifest = encode({ends:['pc'],files:{[endFile('pc')]:{sha256:byteDigest(inventory)}}});
  meta.b3 = {digest:byteDigest(manifest)};
  const files = {[paths.manifest]:manifest,[paths.inventories.pc]:inventory};
  const verify = (definitionEvidence,read = path => files[path]) =>
    verifyDefinitionEvidence({proof,definitionEvidence},bytes,meta,read);
  assert.deepEqual(audit(verify(paths)),proof);
  assert.throws(() => verify(undefined),/路径/);
  assert.throws(() => verify({...paths,manifest:'other.json'}),/路径/);
  assert.throws(() => verify({...paths,inventories:{mobile:paths.inventories.pc}}),/路径/);
  for (const file of Object.keys(files)) assert.throws(() => verify(paths,path =>
    path === file ? Buffer.concat([files[path],Buffer.from(' ')]) : files[path]),/同版/);
});
