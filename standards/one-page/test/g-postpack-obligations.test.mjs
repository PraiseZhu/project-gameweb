import assert from 'node:assert/strict';
import test from 'node:test';
import { auditDataPresentation } from '../src/c-check/data-presentation.mjs';
import { postPackObligations } from '../src/g-package/g-package.mjs';
import { postPackAuditRequest } from '../src/g-package/post-pack-verify.mjs';
import { PACK_FILES } from '../src/handoff-check.mjs';

const version = 'v'.repeat(64);
const digest = 'd'.repeat(64);
const pageMeta = () => ({ b3:{ version,digest }, obligations:{ digest,version,sha256:digest },
  nodes:[{ end:'pc', nodeId:'node', scope:'page', domId:'list' }] });
const pack = (body, patch = {}) => ({ ok:true, version, manifestSha256:digest,
  payloads:new Map([[PACK_FILES.obligations, Buffer.from(JSON.stringify(body))]]), ...patch });
const list = (empty) => ({ obligations:[{ id:'le', kind:'list-empty', end:'pc', subject:{ id:'node', scope:'page' }, contract:{ empty } }] });
const emptyNoneOf = (obligations, meta, end) => Object.fromEntries((obligations?.obligations ?? []).flatMap((row) => {
  if (row.end !== end || row.kind !== 'list-empty' || row.contract?.empty !== 'none') return [];
  const node = meta.nodes.find((item) => item.end === end && item.nodeId === row.subject?.id && item.scope === (row.subject.scope ?? item.scope));
  return node ? [[node.domId, true]] : [];
}));

test('G：交接包读不出、版本或摘要不符、声明了义务却没有清单时停下', () => {
  const cases = [
    ['读不出', () => postPackObligations(pageMeta(), { ok:false, message:'manifest.json：清单不存在' }), /清单不存在/],
    ['版本不符', () => postPackObligations(pageMeta(), pack(list('none'), { version:'e'.repeat(64) })), /不一致/],
    ['摘要不符', () => postPackObligations(pageMeta(), pack(list('none'), { manifestSha256:'e'.repeat(64) })), /不一致/],
    ['没有义务清单', () => postPackObligations(pageMeta(), pack({})), /缺少 B3 义务清单/],
  ];
  for (const [name, run, pattern] of cases) assert.throws(run, pattern, name);
});

function element(spec) {
  const node = { id:spec.id ?? '', hidden:Boolean(spec.hidden), inert:Boolean(spec.inert), textContent:spec.text ?? '',
    dataset:spec.dataset ?? {}, children:spec.children ?? [], attrs:spec.attrs ?? {},
    hasAttribute:(name) => Object.hasOwn(node.attrs, name), getAttribute:(name) => node.attrs[name] ?? null,
    querySelector:() => null, querySelectorAll:() => [],
    getBoundingClientRect:() => ({ width:node.hidden ? 0 : 40, height:node.hidden ? 0 : 20, left:0, top:0 }),
    checkVisibility:() => !node.hidden, closest:(selector) => (selector === '[data-device]' && node.dataset.device) || (selector === '[hidden],[inert]' && (node.hidden || node.inert)) ? node : node.parent?.closest(selector) ?? null };
  for (const child of node.children) child.parent = node;
  return node;
}

test('G：empty:none 空列表不再判 D09 失败，无约定仍要可见空态', async () => {
  const meta = pageMeta();
  const config = { actions:{ next:{ type:'next-page', targets:['owner'] } },
    bindings:{ list:{ data:{ kind:'list', path:['players'] } }, owner:{ pagination:{ list:'list', perPage:4 } } } };
  const sample = { id:'empty', data:{ players:[] } };
  const none = postPackObligations(meta, pack(list('none')));
  const request = postPackAuditRequest('root', meta, config, {}, { samples:[sample], obligations:none });
  assert.equal(request.obligations, none);
  assert.deepEqual(request.referenceCases, []);
  for (const key of ['dataContract', 'sourceInventories', 'sourceRails']) assert.equal(Object.hasOwn(request, key), false, key);
  const empty = element({ hidden:true, text:'暂无', attrs:{ 'data-empty-for':'list' } });
  const button = element({ id:'next', hidden:true, inert:true, text:'下' });
  const listNode = element({ id:'list' });
  const owner = element({ id:'owner', children:[listNode, empty, button] });
  const main = element({ dataset:{ device:'pc' }, children:[owner] });
  main.querySelectorAll = (selector) => [empty, button].filter((item) => Object.hasOwn(item.attrs, selector.slice(1, -1)));
  const nodes = [main, owner, listNode, empty, button];
  const view = { evaluate:(fn, arg) => {
    globalThis.document = { getElementById:(id) => nodes.find((item) => item.id === id) ?? null };
    globalThis.getComputedStyle = () => ({ filter:'', opacity:'1' });
    try { return fn(arg); } finally { delete globalThis.document; delete globalThis.getComputedStyle; }
  } };
  const cases = [['none', none, true], ['text', postPackObligations(meta, pack(list('text'))), false]];
  for (const [emptyKind, obligations, pass] of cases) {
    const results = [];
    await auditDataPresentation({ page:view, end:'pc', config, sample, meta, emptyNone:emptyNoneOf(obligations, meta, 'pc'), add:(_d, _id, ok) => results.push(ok) });
    assert.deepEqual(results, [pass], emptyKind);
  }
});
