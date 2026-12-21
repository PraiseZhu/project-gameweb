import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { deflateSync } from 'node:zlib';
import { runAScope } from '../src/a-scope.mjs';
import { runBExtract } from '../src/b-extract.mjs';
import { runBSupplement } from '../src/b-supplement.mjs';
import { runBHandoff } from '../src/b-handoff.mjs';
import { runCAssets } from '../src/c-assets.mjs';
import { runCGenerate } from '../src/c-page-generate.mjs';
import { overlayProductionChildrenOf, runCReferences } from '../src/c-references.mjs';
import { skipWithoutPngjs } from './helpers/env.mjs';
import { byteDigest, endFile, HANDOFF_CONSUMER } from '../src/handoff-check.mjs';
import { projectConfigPath, writeProjectConfigAtomic } from '../src/project-config.mjs';
import { proveStateHosts } from '../src/state-hosts.mjs';
import { analyzeTabSwitch, resolveTabControl } from '../src/tab-switch-binding.mjs';
import { resolveTabBindings } from '../src/c-page-render.mjs';
import { panelScalarFields } from '../src/debug-data.mjs';
import { collectDataFields, buildDataContractResult } from '../src/data-contract.mjs';
import { collectModalFlexFrames } from '../src/e-multilang/locale-flex-frames.mjs';

const box = (x = 0, y = 0, width = 200, height = 40) => ({ x, y, width, height });
const frame = (id, name, children = [], extra = {}) => ({
  id, name, type: 'FRAME', absoluteBoundingBox: box(), children, ...extra,
});
const text = (id, name, characters, family = 'One Page Fixture', weight = 400, bounds = box()) => ({
  id, name, type: 'TEXT', characters, absoluteBoundingBox: bounds,
  style: { fontFamily: family, fontWeight: weight },
  status: 'determined', role: 'copy',
});

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 4, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

function solidPng(width, height) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * stride;
    raw[row] = 0;
    for (let x = 0; x < width; x += 1) {
      const offset = row + 1 + x * 4;
      raw[offset] = 10;
      raw[offset + 1] = 11;
      raw[offset + 2] = 16;
      raw[offset + 3] = 255;
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function nodeBoxes(document) {
  const map = new Map();
  const walk = (node) => {
    if (!node) return;
    if (node.id && node.absoluteBoundingBox) {
      map.set(node.id, {
        width: Math.max(1, Math.round(node.absoluteBoundingBox.width)),
        height: Math.max(1, Math.round(node.absoluteBoundingBox.height)),
      });
    }
    for (const child of node.children ?? []) walk(child);
  };
  walk(document);
  return map;
}

test('SC1 c:references 弹窗生产子层仅存在于 attachments.modals[].nodes 时仍产出参考图并排除 ref/', { skip: skipWithoutPngjs() }, async (context) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'onepage-286-')));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const producer = join(root, 'producer');
  const nodeId = '1:2';
  const fileKey = 'ISSUE286FIX';
  const version = '28601';
  const tokenValue = 'issue286-fixture-token';
  const document = {
    id: nodeId, name: 'Issue 286 Fixture', type: 'CANVAS',
    children: [frame('10:1', 'cn_pc', [
      frame('10:2', 'sec/1-首页', [
        text('10:3', '页文案', '首页', 'One Page Fixture', 400, box(100, 100, 800, 120)),
        frame('10:4', 'btn/打开@go=modal/说明', [], { absoluteBoundingBox: box(100, 300, 400, 120) }),
      ], { absoluteBoundingBox: box(0, 0, 3840, 2160) }),
      frame('10:5', 'modal/说明', [
        frame('10:6', 'ref/参考稿', [], { absoluteBoundingBox: box(0, 0, 400, 200) }),
        frame('10:7', 'grp/生产内容', [
          text('10:8', '弹窗文案', '金币', 'One Page Fixture', 700, box(120, 140, 500, 80)),
        ], { absoluteBoundingBox: box(100, 100, 800, 300) }),
      ], { absoluteBoundingBox: box(0, 0, 1920, 1080) }),
    ], { absoluteBoundingBox: box(0, 0, 3840, 2160) })],
  };
  const snapshot = { version, nodes: { [nodeId]: { document } } };
  const response = (body) => new Response(JSON.stringify(body));
  const scope = {
    url: `https://www.figma.com/design/${fileKey}/name?node-id=1-2`,
    languages: 'cn', baseLanguage: 'cn', platform: 'pc',
    runRoot: producer, tokenValue, fetchImpl: async () => response(snapshot),
  };
  const draft = await runAScope(scope);
  assert.equal(draft.ok, true, JSON.stringify(draft));
  const { runDir } = draft;
  const confirmed = await runAScope({ ...scope, runDir, shownFp: draft.fingerprintPrefix, confirmQuote: '确认', confirmSource: 'test' });
  assert.equal(confirmed.ok, true, JSON.stringify(confirmed));
  const extract = await runBExtract({ ...scope, runDir });
  assert.equal(extract.ok, true, JSON.stringify(extract));
  const config = projectConfigPath(producer, fileKey, nodeId);
  const staticFont = readFileSync(new URL('./fixtures/fonts/one-page-static.otf', import.meta.url));
  const variableFont = readFileSync(new URL('./fixtures/fonts/one-page-variable.otf', import.meta.url));
  const resource = (file, content, weights) => ({
    file, format: 'otf', weights, source: 'fixture', license: file + ' license', digest: 'sha256:' + byteDigest(content),
  });
  writeProjectConfigAtomic(config, {
    fonts: {
      faces: {
        'One Page Fixture/400': { cn: 'regular' },
        'One Page Fixture/700': { cn: 'bold' },
      },
      resources: {
        regular: resource('regular.otf', staticFont, [400]),
        bold: resource('bold.otf', variableFont, [700]),
      },
    },
  });
  writeFileSync(join(config, '..', 'regular.otf'), staticFont);
  writeFileSync(join(config, '..', 'bold.otf'), variableFont);
  const b2 = await runBSupplement({ ...scope, runDir, fontDiscovery: { directories: [] } });
  assert.equal(b2.ok && b2.result === 'pass', true, JSON.stringify(b2));
  const b3 = runBHandoff({ runDir, b2Version: JSON.parse(readFileSync(b2.supplementPath, 'utf8')).version });
  assert.equal(b3.ok, true, JSON.stringify(b3));
  const isolated = join(root, 'b3');
  cpSync(b3.pack, isolated, { recursive: true });
  rmSync(producer, { recursive: true });
  const fetchImpl = async (address, init) => {
    const url = new URL(address);
    if (url.hostname === 'cdn.issue286.test') {
      const width = Number(url.searchParams.get('w'));
      const height = Number(url.searchParams.get('h'));
      return new Response(solidPng(width, height));
    }
    assert.equal(url.pathname.endsWith('/nodes'), true);
    assert.equal(init.headers['X-Figma-Token'], tokenValue);
    return response(snapshot);
  };
  const c1 = await runCAssets({
    pack: isolated, runDir: join(root, 'runs', 'c1'), expectVersion: b3.version, scopeVersion: b3.scopeVersion,
    consumerContract: HANDOFF_CONSUMER, tokenValue, fetchImpl,
  });
  assert.equal(c1.ok, true, JSON.stringify(c1));
  const c2 = runCGenerate({
    pack: isolated, expectVersion: b3.version, scopeVersion: c1.scopeVersion,
    consumerContract: HANDOFF_CONSUMER, runDir: join(root, 'runs', 'c2'),
    assetsPack: c1.pack, assetsVersion: c1.version, assetsSha256: c1.manifestSha256,
    tokenValue, fetchImpl,
  });
  assert.equal(c2.ok, true, JSON.stringify(c2));

  const inventory = JSON.parse(readFileSync(join(isolated, endFile('pc')), 'utf8')).inventory;
  assert.equal(inventory.nodes.some((node) => node.id === '10:5'), false, '弹窗根不在 inventory.nodes');
  const modal = inventory.attachments.modals.find((item) => item.nodes?.some((node) => node.id === '10:5'));
  assert.ok(modal, '弹窗根只存在于 attachments.modals[].nodes');
  assert.ok(modal.nodes.some((node) => node.id === '10:6' && /^ref\//i.test(node.name ?? '')), '附件内含 ref/ 参考层');
  assert.ok(modal.nodes.some((node) => node.id === '10:7' && node.visible !== false), '附件内含可见生产子层');

  const boxes = nodeBoxes(document);
  const fetchedIds = [];
  const references = await runCReferences({
    handoff: isolated,
    pack: c2.pack,
    out: join(root, 'references'),
    tokenValue,
    fetchImpl: async (address, init) => {
      const url = new URL(address);
      if (url.hostname === 'api.figma.com') {
        const scale = Number(url.searchParams.get('scale') ?? 1);
        const ids = url.searchParams.get('ids').split(',');
        fetchedIds.push(...ids);
        const images = Object.fromEntries(ids.map((id) => {
          const source = boxes.get(id);
          assert.ok(source, '导出请求应命中清单节点：' + id);
          const width = Math.max(1, Math.round(source.width * scale));
          const height = Math.max(1, Math.round(source.height * scale));
          return [id, `https://cdn.issue286.test/render.png?id=${encodeURIComponent(id)}&w=${width}&h=${height}`];
        }));
        return response({ images });
      }
      if (url.hostname === 'cdn.issue286.test') {
        return new Response(solidPng(Number(url.searchParams.get('w')), Number(url.searchParams.get('h'))));
      }
      return fetchImpl(address, init);
    },
  });
  assert.equal(references.ok, true);
  const index = JSON.parse(readFileSync(references.references, 'utf8'));
  const overlay = index.screens.find((screen) => screen.overlayId && screen.nodeId === '10:5');
  assert.ok(overlay, JSON.stringify(index.screens));
  assert.equal(overlay.nodeId, '10:5');
  assert.ok(overlay.viewport.width > 0 && overlay.viewport.height > 0);
  assert.equal(fetchedIds.includes('10:6'), false, 'ref/ 参考层不得被导出或烘进参考图');
  assert.ok(fetchedIds.includes('10:7'), '可见生产子层参与合成');
});

test('SC1 overlayProductionChildrenOf 纯 JS：弹窗附件子层过滤且页面节点路径不受影响', () => {
  const pageModal = { id: 'modal-in-page', scope: 'page', role: 'modal', status: 'determined', type: 'FRAME', parentId: null };
  const inventory = {
    nodes: [
      { id: 'sec-1', scope: 'page', role: 'sec', label: '1', status: 'determined', type: 'FRAME', parentId: null },
      pageModal,
      { id: 'page-prod', scope: 'page', parentId: 'modal-in-page', name: 'grp/页面弹窗子层',
        visible: true, box: { x: 0, y: 0, w: 40, h: 30 } },
      { id: 'page-ref', scope: 'page', parentId: 'modal-in-page', name: 'ref/页面说明',
        visible: true, box: { x: 0, y: 0, w: 40, h: 30 } },
    ],
    attachments: {
      modals: [{
        id: 'modal-1',
        nodes: [
          { id: 'modal-1', scope: 'page', role: 'modal', status: 'determined', type: 'FRAME', parentId: null },
          { id: 'modal-prod', scope: 'page', parentId: 'modal-1', name: 'grp/prod',
            visible: true, box: { x: 0, y: 0, w: 100, h: 50 } },
          { id: 'modal-ref', scope: 'page', parentId: 'modal-1', name: 'ref/说明',
            visible: true, box: { x: 0, y: 0, w: 100, h: 50 } },
          { id: 'modal-hidden', scope: 'page', parentId: 'modal-1', name: 'grp/hidden',
            visible: false, box: { x: 0, y: 0, w: 100, h: 50 } },
          { id: 'modal-zero-w', scope: 'page', parentId: 'modal-1', name: 'grp/zero-w',
            visible: true, box: { x: 0, y: 0, w: 0, h: 50 } },
          { id: 'modal-zero-h', scope: 'page', parentId: 'modal-1', name: 'grp/zero-h',
            visible: true, box: { x: 0, y: 0, w: 100, h: 0 } },
          { id: 'other-page', scope: 'page', parentId: 'sec-1', name: 'grp/页面节点',
            visible: true, box: { x: 0, y: 0, w: 100, h: 50 } },
        ],
      }],
    },
  };
  assert.deepEqual(overlayProductionChildrenOf(inventory, 'modal-1').map((node) => node.id), ['modal-prod']);
  assert.deepEqual(overlayProductionChildrenOf(inventory, 'modal-in-page').map((node) => node.id), ['page-prod']);
});

// ── SC2：其余 6 处下游修复点的合成单测 ──────────────────────────────

const ref = (id, scope = 'page') => ({ id, scope });

function stateHostFixture({ inModal = false } = {}) {
  const node = {
    id: 'state-host', scope: 'page', parentId: 'modal-1', role: 'item', status: 'determined',
    params: { state: 'state' }, type: 'INSTANCE',
  };
  const inventory = {
    nodes: [
      { id: 'modal-1', scope: 'page', role: 'modal', status: 'determined', type: 'FRAME', parentId: null },
    ],
    relations: [{ kind: 'instance-uses-variant', status: 'determined', from: ref('state-host'), to: { id: 'v1', scope: 'component-set:set-1', componentSetId: 'set-1' } }],
    attachments: {
      componentSets: [{
        id: 'set-1', name: 'grp/demo', nodes: [],
        variants: [{ id: 'v1', name: 'State=on', nodes: [] }],
      }],
      modals: [{ id: 'modal-1', nodes: [
        { id: 'modal-1', scope: 'page', role: 'modal', status: 'determined', type: 'FRAME', parentId: null },
        ...(inModal ? [node] : []),
      ] }],
    },
  };
  if (!inModal) inventory.nodes.push(node);
  const fields = [{
    bindingKind: 'state', path: 'demo.state', mapping: { property: 'State', values: { on: 'on' } },
    locations: [{ end: 'pc', nodeId: 'state-host', scope: 'page', section: 1 }],
  }];
  return { inventory, fields };
}

test('SC2 state-hosts findNode 能从弹窗附件解析状态宿主，并保留页面清单路径', () => {
  for (const inModal of [true, false]) {
    const { inventory, fields } = stateHostFixture({ inModal });
    const hosts = proveStateHosts({ inventories: { pc: inventory }, dataContract: { fields } });
    assert.equal(hosts.length, 1, 'inModal=' + inModal);
    assert.equal(hosts[0].hostRef.id, 'state-host');
    assert.equal(hosts[0].componentSetId, 'set-1');
  }
});

function tabSwitchInventory({ inModal = false } = {}) {
  const PANEL_SET = 'pset';
  const TAB_SET = 'tset';
  const pScope = 'component-set:' + PANEL_SET;
  const tScope = 'component-set:' + TAB_SET;
  const values = ['甲', '乙'];
  const tVariants = values.map((value, index) => ({
    id: 'tv' + index, name: 'prop=' + value,
    nodes: values.map((name) => ({
      id: 'leaf' + index + '-' + name, scope: tScope, parentId: 'tv' + index,
      ancestorIds: [TAB_SET, 'tv' + index], role: 'btn', name: 'btn/' + name, label: name,
      type: 'FRAME', status: 'determined',
    })),
  }));
  const panels = values.map((value, index) => {
    const tabInstanceId = 'tabinst' + index;
    const flatBtns = tVariants[index].nodes.map((leaf) => ({
      id: 'I' + tabInstanceId + ';' + leaf.id, scope: pScope, parentId: tabInstanceId,
      ancestorIds: [PANEL_SET, 'pv' + index, tabInstanceId], role: 'btn', name: leaf.name, label: leaf.label,
      type: 'FRAME', status: 'determined',
    }));
    return {
      id: 'pv' + index, name: 'prop=' + value,
      nodes: [
        { id: 'pv' + index, scope: pScope, type: 'COMPONENT', name: 'prop=' + value, parentId: PANEL_SET, ancestorIds: [PANEL_SET], status: 'unknown' },
        { id: tabInstanceId, scope: pScope, parentId: 'pv' + index, ancestorIds: [PANEL_SET, 'pv' + index], role: 'tab',
          name: 'tab/切换', type: 'INSTANCE', status: 'determined',
          componentProperties: { prop: { value, type: 'VARIANT', boundVariables: {} } } },
        ...flatBtns,
      ],
    };
  });
  const host = { id: 'host', scope: 'page', role: 'switch', name: 'switch/模块', status: 'determined', type: 'INSTANCE',
    parentId: 'sec1', ancestorIds: ['sec1'],
    pagination: { kind: 'panels', panels: panels.map((panel) => ({ id: panel.id, scope: pScope })) } };
  const section = { id: 'sec1', scope: 'page', role: 'sec', name: 'sec/1-首页', label: '1', status: 'determined', type: 'FRAME' };
  const flattenedTab = { id: 'Ihost;tabinst0', scope: 'page', role: 'tab', name: 'tab/切换', status: 'determined',
    type: 'INSTANCE', parentId: 'host', ancestorIds: ['sec1', 'host'] };
  const flatPageBtns = values.map((name, index) => ({
    id: 'Ihost;tabinst0;leaf0-' + name, scope: 'page', parentId: 'Ihost;tabinst0',
    ancestorIds: ['sec1', 'host', 'Ihost;tabinst0'], role: 'btn', name: 'btn/' + name, label: name,
    type: 'FRAME', status: 'determined',
    implicitClick: { kind: 'tab-item', tab: ref('Ihost;tabinst0'), switch: ref('host') },
  }));
  const nestedFlat = panels[0].nodes.filter((node) => node.role === 'btn');
  const modalNodes = inModal ? [flattenedTab, ...flatPageBtns, ...nestedFlat] : [];
  const inventory = {
    nodes: [
      section, host,
      ...(inModal ? [] : [flattenedTab, ...flatPageBtns]),
    ],
    relations: [
      { kind: 'tab', from: ref('Ihost;tabinst0'), to: ref('host'), status: 'determined' },
      { kind: 'instance-uses-variant', from: ref('host'), to: { id: 'pv0', scope: pScope, componentSetId: PANEL_SET }, status: 'determined' },
      ...values.map((_, index) => ({
        kind: 'component-set-has-variant', status: 'determined', from: ref(PANEL_SET, pScope), to: ref('pv' + index, pScope),
      })),
      { kind: 'instance-uses-variant', from: ref('Ihost;tabinst0'), to: { id: 'tv0', scope: tScope, componentSetId: TAB_SET }, status: 'determined' },
      ...panels.map((_, index) => ({
        kind: 'instance-uses-variant', status: 'determined',
        from: ref('tabinst' + index, pScope), to: { id: 'tv' + index, scope: tScope, componentSetId: TAB_SET },
      })),
    ],
    attachments: {
      componentSets: [
        { id: PANEL_SET, nodes: panels.flatMap((panel) => panel.nodes), variants: panels,
          componentPropertyDefinitions: { prop: { type: 'VARIANT', variantOptions: values } } },
        { id: TAB_SET, nodes: tVariants.flatMap((variant) => variant.nodes), variants: tVariants,
          componentPropertyDefinitions: { prop: { type: 'VARIANT', variantOptions: values } } },
      ],
      modals: inModal ? [{ id: 'modal-1', nodes: [
        { id: 'modal-1', scope: 'page', role: 'modal', status: 'determined', type: 'FRAME', parentId: null },
        ...modalNodes,
      ] }] : [],
    },
  };
  return { inventory, host, flatBtns: flatPageBtns, nestedFlat };
}

test('SC2 tab-switch-binding analyzeTabSwitch/resolveTabControl 可解析弹窗附件内展平页签节点', () => {
  for (const inModal of [true, false]) {
    const { inventory, host, flatBtns, nestedFlat } = tabSwitchInventory({ inModal });
    const analysis = analyzeTabSwitch(inventory, host, ref('Ihost;tabinst0'));
    assert.equal(analysis.hasEmbeddedTab, true, 'inModal=' + inModal);
    assert.equal(analysis.derivable, true, JSON.stringify(analysis.diagnosis));
    const resolved = resolveTabControl(inventory, host, nestedFlat[0], analysis);
    assert.equal(resolved.resolvable, true, JSON.stringify(resolved));
    assert.equal(resolved.name, '甲');
    assert.equal(resolved.tabInstanceId, 'tabinst0');
    assert.equal(resolved.markerOk, true, '展平节点在弹窗附件内也能找到 implicitClick 标记');
    const flatResolved = resolveTabControl(inventory, host, { ...flatBtns[0], ancestorIds: ['Ihost;tabinst0'] }, analysis);
    assert.equal(flatResolved.resolvable, false);
    assert.equal(flatResolved.reason, 'control-not-in-tab-bar');
  }
});

function resolveTabBindingFixture({ inModal = false, subjectFallback = false } = {}) {
  const pScope = 'component-set:pset';
  const leaf = { id: subjectFallback ? 'leaf-pure' : 'Ihost;tab0;leaf-a', scope: 'page', parentId: 'tab0', ancestorIds: ['tab0'],
    role: 'btn', name: 'btn/甲', label: '甲', type: 'FRAME', status: 'determined' };
  const inventory = {
    nodes: [
      { id: 'sec1', scope: 'page', role: 'sec', label: '1', name: 'sec/1-首页', status: 'determined', type: 'FRAME', parentId: null },
      { id: 'tab0', scope: 'page', role: 'tab', name: 'tab/切换', status: 'determined', type: 'INSTANCE', parentId: 'sec1', ancestorIds: ['sec1'] },
      { id: 'sw', scope: 'page', role: 'switch', name: 'switch/模块', status: 'determined', type: 'INSTANCE', parentId: 'sec1', ancestorIds: ['sec1'],
        pagination: { kind: 'panels', panels: [{ id: 'pv0', scope: pScope }] } },
      ...(inModal ? [] : [leaf]),
    ],
    relations: [
      { kind: 'tab', status: 'determined', from: ref('tab0'), to: ref('sw') },
      { kind: 'component-set-has-variant', status: 'determined', from: ref('pset', pScope), to: ref('pv0', pScope) },
      { kind: 'instance-uses-variant', status: 'determined', from: ref('sw'), to: { id: 'pv0', scope: pScope, componentSetId: 'pset' } },
    ],
    attachments: {
      componentSets: [{
        id: 'pset', nodes: [], variants: [
          { id: 'pv0', name: 'State=甲', nodes: [] },
          { id: 'pv1', name: 'State=乙', nodes: [] },
        ],
      }],
      modals: inModal ? [{ id: 'modal-1', nodes: [
        { id: 'modal-1', scope: 'page', role: 'modal', status: 'determined', type: 'FRAME', parentId: null },
        leaf,
      ] }] : [],
    },
  };
  const obligations = { obligations: [{
    id: 'va1', end: 'pc', kind: 'variant-action', status: 'determined',
    subject: { id: leaf.id, scope: leaf.scope },
    contract: { action: { type: 'switch-tab', owner: { id: 'sw' }, panel: { id: 'pv0', scope: pScope }, source: 'component-set:variant-state' } },
    evidence: subjectFallback ? {} : { tabBinding: { leafId: 'leaf-a' } },
  }] };
  return { inventory, obligations };
}

test('SC2 c-page-render resolveTabBindings 叶子和 subject 可从弹窗附件定位，页面路径保持', () => {
  for (const inModal of [true, false]) {
    for (const subjectFallback of [false, true]) {
      const { inventory, obligations } = resolveTabBindingFixture({ inModal, subjectFallback });
      const bindings = resolveTabBindings({ pc: inventory }, [], 'cn', obligations);
      const expectedId = subjectFallback ? 'leaf-pure' : 'Ihost;tab0;leaf-a';
      assert.equal(bindings.length, 1, `inModal=${inModal}, subjectFallback=${subjectFallback}`);
      assert.equal(bindings[0].tab.id, expectedId);
      assert.equal(bindings[0].tab.role, 'btn', '必须命中附件里的真实节点，不能回退纯引用 subject');
      assert.equal(bindings[0].tab.name, 'btn/甲');
      assert.equal(bindings[0].panel.id, 'pv0');
    }
  }
});

function panelScalarFixture({ inModal = false } = {}) {
  const fieldNode = {
    id: 'field-node', scope: 'component-set:pset', parentId: 'panel-1', role: 'copy', status: 'determined', type: 'TEXT',
    name: 'copy/标题', text: { characters: '示例' }, ancestorIds: ['panel-1'],
  };
  const inventory = {
    nodes: inModal ? [] : [fieldNode],
    attachments: {
      modals: [{ id: 'modal-1', nodes: [
        { id: 'modal-1', scope: 'page', role: 'modal', status: 'determined', type: 'FRAME', parentId: null },
        ...(inModal ? [fieldNode] : []),
      ] }],
    },
  };
  const obligations = { obligations: [{
    id: 'pd1', end: 'pc', kind: 'panel-data', status: 'determined',
    subject: { id: 'panel-1', scope: 'component-set:pset' },
    screen: { id: 'sec1' },
    evidence: {
      owner: { id: 'panel-1', scope: 'component-set:pset' },
      panel: { id: 'panel-1', scope: 'component-set:pset' },
      logicalKey: 'demo',
    },
    contract: { fields: [{ nodeId: 'field-node', scope: 'component-set:pset', path: 'demo.title' }] },
  }] };
  return { inventory, obligations };
}

test('SC2 debug-data panelScalarFields 能从弹窗附件解析标量字段节点', () => {
  for (const inModal of [true, false]) {
    const { inventory, obligations } = panelScalarFixture({ inModal });
    const fields = panelScalarFields(obligations, { pc: inventory });
    assert.equal(fields.length, 1, 'inModal=' + inModal);
    assert.equal(fields[0].path, 'demo.title');
    assert.equal(fields[0].target, 'text');
    assert.equal(fields[0].locations[0].nodeId, 'field-node');
  }
});

test('SC2 data-contract 弹窗附件节点参与 roleHint 与 perPage 反查，页面路径保持', () => {
  for (const inModal of [true, false]) {
    const modalCopy = { id: 'modal-copy', scope: 'page', role: 'copy', status: 'determined', type: 'TEXT', parentId: 'modal-1' };
    const pager = { id: 'pager', scope: 'page', role: null, status: 'determined', type: 'FRAME', parentId: 'modal-1',
      pagination: { kind: 'cards', list: { id: 'list-1' }, perPage: 3 } };
    const listNode = { id: 'list-1', scope: 'page', role: 'list', status: 'determined', type: 'FRAME', parentId: 'sec1',
      dataBinding: { path: ['rewards'], kind: 'list', source: 'figma:name' } };
    const inventory = {
      nodes: [
        { id: 'sec1', scope: 'page', role: 'sec', label: '1', status: 'determined', type: 'FRAME', parentId: null },
        listNode,
        ...(inModal ? [] : [modalCopy, pager]),
      ],
      attachments: {
        modals: [{ id: 'modal-1', nodes: [
          { id: 'modal-1', scope: 'page', role: 'modal', status: 'determined', type: 'FRAME', parentId: null },
          ...(inModal ? [modalCopy, pager] : []),
        ] }],
      },
    };
    const fields = collectDataFields({ pc: inventory }, { languages: ['cn'] });
    const listField = fields.find((field) => field.path === 'rewards');
    assert.ok(listField, 'inModal=' + inModal);
    assert.deepEqual(listField.perPage, { pc: 3 }, 'perPage 从弹窗附件 pager 反查，inModal=' + inModal);

    const obligations = { obligations: [{
      id: 'pd1', end: 'pc', kind: 'panel-data', status: 'determined',
      subject: { id: 'panel-1', scope: 'page' },
      screen: { id: 'sec1' },
      evidence: { projection: { fields: [] } },
      contract: { fields: [{ nodeId: 'modal-copy', path: 'demo.title' }] },
    }] };
    const built = buildDataContractResult({ inventories: { pc: inventory }, config: {}, languages: ['cn'], obligations });
    const field = built.fields.find((row) => row.path === 'demo.title');
    assert.ok(field, 'inModal=' + inModal);
    assert.equal(field.target, 'text', 'roleHint 从弹窗附件节点解析，inModal=' + inModal);
  }
});

function modalFlexFixture({ inModal = false } = {}) {
  const modal = { id: 'M1', type: 'FRAME', role: 'modal', name: 'modal/demo', scope: 'page',
    parentId: null, box: { x: 720, y: 4772, w: 2400, h: 1440 }, layout: {} };
  const grp = { id: 'G1', type: 'FRAME', role: 'grp', name: 'grp/box', scope: 'page',
    parentId: 'M1', ancestorIds: ['M1'], box: { x: 720, y: 4772, w: 2400, h: 1440 }, layout: {} };
  const flex = { id: 'F1', type: 'FRAME', name: '说明区', scope: 'page',
    parentId: 'G1', ancestorIds: ['G1', 'M1'], box: { x: 720, y: 5932, w: 2400, h: 204 },
    layout: { layoutMode: 'VERTICAL', itemSpacing: 10, counterAxisAlignItems: 'CENTER',
      layoutSizingHorizontal: 'HUG', layoutSizingVertical: 'HUG' } };
  const copyA = { id: 'T1', type: 'TEXT', role: 'copy', name: 'copy', scope: 'page',
    parentId: 'F1', ancestorIds: ['F1', 'G1', 'M1'], box: { x: 720, y: 5932, w: 1800, h: 60 },
    layout: { layoutSizingHorizontal: 'FIXED' }, text: { characters: 'line one' } };
  const btn = { id: 'B1', type: 'GROUP', role: 'btn', name: 'btn/下载', scope: 'page',
    parentId: 'F1', ancestorIds: ['F1', 'G1', 'M1'], box: { x: 1100, y: 6002, w: 400, h: 80 }, layout: {} };
  const all = [modal, grp, flex, copyA, btn];
  const modalNodes = [modal, grp, flex, copyA, btn];
  return {
    inventory: {
      nodes: inModal ? [] : modalNodes,
      attachments: { modals: inModal ? [{ id: 'M1', nodes: modalNodes }] : [] },
    },
    all,
  };
}

test('SC2 locale-flex-frames collectModalFlexFrames 未传 byId 时回退扫描弹窗附件', () => {
  for (const inModal of [true, false]) {
    const { inventory } = modalFlexFixture({ inModal });
    const frames = collectModalFlexFrames({ end: 'pc', inventory });
    assert.equal(frames.length, 1, 'inModal=' + inModal);
    assert.equal(frames[0].frameId, 'F1');
    assert.deepEqual(frames[0].directChildIds, ['T1', 'B1']);
  }
});
