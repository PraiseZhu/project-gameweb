import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { compileOnePage } from '../../figma-naming/tool/src/onepage/compile.mjs';
import { allNodesOf } from '../../figma-naming/tool/src/inventory.mjs';
import { scopeNodes } from '../src/inventory-walk.mjs';
import { collectFaces, usableTextNodes, missingLangVariants } from '../src/fonts-b2.mjs';
import { collectB2 } from '../src/b-collect.mjs';
import { runAScope } from '../src/a-scope.mjs';
import { runBExtract } from '../src/b-extract.mjs';
import { runBSupplement } from '../src/b-supplement.mjs';
import { runBHandoff } from '../src/b-handoff.mjs';
import { runCAssets } from '../src/c-assets.mjs';
import { runCGenerate } from '../src/c-page-generate.mjs';
import { byteDigest, HANDOFF_CONSUMER } from '../src/handoff-check.mjs';
import { projectConfigPath, writeProjectConfigAtomic } from '../src/project-config.mjs';
import { modalSubscriptionActionForEnd } from '../src/e-multilang/e-build.mjs';

const box = (x = 0, y = 0, width = 200, height = 40) => ({ x, y, width, height });
const frame = (id, name, children = [], extra = {}) => ({
  id, name, type: 'FRAME', absoluteBoundingBox: box(), children, ...extra,
});
const text = (id, name, characters, family = 'Modal Face', weight = 400) => ({
  id, name, type: 'TEXT', characters, absoluteBoundingBox: box(),
  style: { fontFamily: family, fontWeight: weight },
  status: 'determined', role: 'copy',
});

const invText = (id, name, characters, family = 'Modal Face', weight = 400) => ({
  id, name, type: 'TEXT', characters, parentId: null,
  status: 'determined', role: 'copy',
  text: { characters, fontFamily: family, fontWeight: weight },
});

function modalAuditInventory() {
  const set = {
    id: 'set-1', name: 'dropmenu/状态', type: 'COMPONENT_SET',
    componentPropertyDefinitions: { state: { type: 'VARIANT', variantOptions: ['on', 'off'] } },
    variants: [{ id: 'variant-on', name: 'state=on', nodes: [] }],
    nodes: [
      { id: 'set-1', role: null, status: 'determined', type: 'COMPONENT_SET', parentId: null },
      { id: 'variant-on', role: null, status: 'determined', type: 'COMPONENT', parentId: 'set-1' },
      invText('state-copy', '状态文案', 'State Copy', 'State Face', 600),
    ],
  };
  set.variants[0].nodes = set.nodes.filter((node) => node.id !== 'set-1');
  const isolated = {
    id: 'set-isolated', name: 'grp/未引用', type: 'COMPONENT_SET',
    variants: [{ id: 'isolated-v', name: 'state=x', nodes: [] }],
    nodes: [invText('isolated-copy', '孤立文案', 'Isolated', 'Isolated Face', 700)],
  };
  isolated.variants[0].nodes = isolated.nodes;
  const modal = {
    id: 'modal', name: 'modal/说明', nodes: [
      { id: 'modal', role: 'modal', status: 'determined', type: 'FRAME', parentId: null },
      { ...invText('modal-copy', '弹窗文案', 'Modal Copy', 'Modal Face', 500), parentId: 'modal' },
      { id: 'modal-bg', role: 'bg', status: 'determined', type: 'FRAME', parentId: 'modal' },
      { ...invText('modal-bg-copy', '底色文案', 'Bg Copy', 'Modal Bg Face', 400), parentId: 'modal-bg' },
      { id: 'modal-instance', role: null, status: 'determined', type: 'INSTANCE', parentId: 'modal', componentId: 'variant-on' },
    ],
  };
  return {
    nodes: [
      { id: 'sec', role: 'sec', label: '1', status: 'determined', type: 'FRAME', parentId: null },
      invText('page-copy', '页文案', 'Page Copy', 'Page Face', 400),
    ],
    attachments: { modals: [modal], componentSets: [set, isolated] },
  };
}

test('#283 字体审计纳入弹窗文本与被引用组件集变体文本，排除未引用孤立组件集', () => {
  const inv = modalAuditInventory();
  const nodes = usableTextNodes(inv);
  const ids = nodes.map((node) => node.id);
  assert.ok(ids.includes('page-copy'));
  assert.ok(ids.includes('modal-copy'));
  assert.ok(ids.includes('state-copy'));
  assert.equal(ids.includes('isolated-copy'), false, '未引用的孤立组件集不得进入字体核验');
  assert.equal(ids.includes('modal-bg-copy'), false, '弹窗父链应能解析 bg 角色并排除');
  const faces = collectFaces({ pc: inv }).faces;
  const keys = faces.map((face) => `${face.family}/${face.weight}`);
  assert.ok(keys.includes('Modal Face/500'));
  assert.ok(keys.includes('State Face/600'));
  assert.equal(keys.includes('Isolated Face/700'), false);
  assert.equal(keys.some((key) => key.startsWith('Modal Bg Face/')), false);
  const dup = { nodes: [invText('same', '重复', 'Dup')], attachments: { modals: [{ nodes: [invText('same', '重复', 'Dup')] }] } };
  assert.equal(scopeNodes(dup).filter((node) => node.id === 'same').length, 1);
});

test('#283 B2 文案与外链收集纳入弹窗，弹窗内语言变体图同样被检查', () => {
  const document = {
    id: '1:2', name: 'Canvas', type: 'CANVAS',
    children: [frame('10:1', 'cn_pc', [
      frame('10:2', 'sec/1-首页', [
        text('10:3', '页文案', 'Page Copy', 'Page Face', 400),
        frame('10:4', 'btn/打开@go=modal/说明'),
      ]),
      frame('10:5', 'modal/说明', [
        text('10:6', '弹窗文案', 'Modal Copy', 'Modal Face', 500),
        frame('10:7', 'btn/详情@link=modal-link'),
      ]),
    ])],
  };
  const compiled = compileOnePage(document, { config: {} });
  assert.ok(compiled.attachments.modals.some((modal) => modal.id === '10:5'));
  const result = collectB2({
    snapshot: { document },
    scope: { platform: 'pc', languages: ['cn', 'en'], baseLanguage: 'cn' },
    config: {},
    l10nSnapshot: { values: [['简中', '英语'], ['Modal Copy', 'Modal Copy EN']] },
    fontDiscovery: { directories: [] },
  });
  assert.ok(result.auto.links.includes('modal-link'), JSON.stringify(result.auto));
  assert.ok(result.workingConfig.links && Object.hasOwn(result.workingConfig.links, 'modal-link'));
  assert.ok(result.translations.matched.some((row) => row.nodeId === '10:6' && row.byLang?.en === 'Modal Copy EN'),
    JSON.stringify(result.translations.matched));
  const inv = modalAuditInventory();
  inv.attachments.modals[0].nodes.push({
    id: 'modal-img', role: 'img', status: 'determined', type: 'INSTANCE', parentId: 'modal', componentId: 'img-cn', langs: ['cn'],
  });
  inv.attachments.componentSets = [{
    id: 'img-set', name: 'img/标记', type: 'COMPONENT_SET',
    componentPropertyDefinitions: { lang: { type: 'VARIANT', variantOptions: ['cn', 'tw'] } },
    variants: [
      { id: 'img-cn', name: 'lang=cn', componentProperties: { lang: { value: 'cn' } }, nodes: [] },
      { id: 'img-tw', name: 'lang=tw', componentProperties: { lang: { value: 'tw' } }, nodes: [] },
    ],
    nodes: [],
  }];
  const missing = missingLangVariants({ pc: inv }, ['cn', 'en']);
  assert.ok(missing.some((row) => row.locations?.some((loc) => loc.nodeId === 'modal-img' && loc.end === 'pc')),
    JSON.stringify(missing));
});

test('#283 E 阶段节点查找能定位弹窗附件内实例及其 modal 祖先', () => {
  const inv = {
    nodes: [{ id: 'sec', role: 'sec', status: 'determined', type: 'FRAME', parentId: null }],
    attachments: {
      modals: [{
        id: 'modal', nodes: [
          { id: 'modal', role: 'modal', status: 'determined', type: 'FRAME', parentId: null },
          { id: 'wrap', role: 'grp', status: 'determined', type: 'FRAME', parentId: 'modal' },
          { id: 'inst', role: 'btn', status: 'determined', type: 'INSTANCE', parentId: 'wrap', componentId: 'cal-v' },
        ],
      }],
      componentSets: [{
        id: 'cal-set', name: 'list/日历按钮',
        variants: [{ id: 'cal-v', name: 'state=on', nodes: [] }], nodes: [],
      }],
    },
  };
  const meta = { nodes: [{ end: 'pc', nodeId: 'modal', domId: 'dom-modal' }] };
  assert.deepEqual(modalSubscriptionActionForEnd({ inv, meta, end: 'pc' }), { type: 'open-modal', targets: ['dom-modal'] });
});

test('#283 完整 B2 → B3 → C1 → C2 弹窗独有字重不报缺字体', async (context) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'onepage-283-')));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const producer = join(root, 'producer');
  const nodeId = '1:2';
  const fileKey = 'ISSUE283FIX';
  const version = '12345';
  const tokenValue = 'issue283-fixture-token';
  const document = {
    id: nodeId, name: 'Issue 283 Fixture', type: 'CANVAS',
    children: [frame('10:1', 'cn_pc', [
      frame('10:2', 'sec/1-首页', [
        text('10:3', '页文案', '首页', 'One Page Fixture', 400),
        frame('10:4', 'btn/打开@go=modal/说明'),
      ]),
      frame('10:5', 'modal/说明', [
        text('10:6', '弹窗文案', '金币', 'One Page Fixture', 700),
      ]),
    ], { absoluteBoundingBox: box(0, 0, 1440, 900) })],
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
  const html = readFileSync(join(c2.pack, 'page', 'cn.html'), 'utf8');
  assert.match(html, /金币/);
});
