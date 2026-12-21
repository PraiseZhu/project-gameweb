import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { runAScope } from '../src/a-scope.mjs';
import { runBExtract } from '../src/b-extract.mjs';
import { runBSupplement as runBSupplementRaw } from '../src/b-supplement.mjs';
import { collectB2 } from '../src/b-collect.mjs';

const ISOLATED_FONT_DISCOVERY = Object.freeze({ directories: [] });
const runBSupplement = (options = {}) => runBSupplementRaw({ fontDiscovery: ISOLATED_FONT_DISCOVERY, ...options });
const CANVAS_ID = '1:2';
const FILE_ID = 'TESTFILEKEY';
const PAGE_URL = `https://www.figma.com/design/${FILE_ID}/name?node-id=1-2`;
const STUB = ['no', 'leak'].join('-');
const VERSION = '4242';
const box = { x: 0, y: 0, width: 80, height: 24 };

let tmp;
let previousToken;

beforeEach(() => {
  previousToken = process.env.FIGMA_ACCESS_TOKEN;
  process.env.FIGMA_ACCESS_TOKEN = STUB;
  tmp = mkdtempSync(join(tmpdir(), 'onepage-override282-'));
});

afterEach(() => {
  if (previousToken === undefined) delete process.env.FIGMA_ACCESS_TOKEN;
  else process.env.FIGMA_ACCESS_TOKEN = previousToken;
  rmSync(tmp, { recursive: true, force: true });
});

function jsonRes(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

function frame(id, name, children = [], extra = {}) {
  return {
    id, name, type: 'FRAME', children,
    absoluteBoundingBox: extra.absoluteBoundingBox || { x: 0, y: 0, width: 1920, height: 1080 },
    ...extra,
  };
}

function canvasBody(children) {
  return { version: VERSION, nodes: { [CANVAS_ID]: { document: { id: CANVAS_ID, name: '规范页', type: 'CANVAS', children } } } };
}

async function confirmA({ platform = 'pc', body }) {
  const fetchImpl = async () => jsonRes(200, body);
  const first = await runAScope({
    url: PAGE_URL, languages: 'cn', baseLanguage: 'cn', platform, runRoot: tmp, tokenValue: STUB, fetchImpl,
  });
  assert.equal(first.ok, true, first.message);
  const confirmed = await runAScope({
    url: PAGE_URL, languages: 'cn', baseLanguage: 'cn', platform, runRoot: tmp, tokenValue: STUB, fetchImpl,
    shownFp: first.fingerprintPrefix, confirmQuote: '确认，按这个范围做', confirmSource: 'cindy-card', runDir: first.runDir,
  });
  assert.equal(confirmed.ok, true, confirmed.message);
  return { ...confirmed, fetchImpl };
}

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, 'utf8'));
}

function dropmenuDesign({ overrides = [], componentProperties = { 'Property 1': { value: 'on', type: 'VARIANT' } } } = {}) {
  const off = { id: '10:11', name: 'Property 1=off', type: 'COMPONENT', absoluteBoundingBox: box, children: [] };
  const on = { id: '10:12', name: 'Property 1=on', type: 'COMPONENT', absoluteBoundingBox: box, children: [] };
  const setNode = {
    id: '10:10', name: 'dropmenu/语言', type: 'COMPONENT_SET', absoluteBoundingBox: box,
    children: [off, on],
    componentPropertyDefinitions: { 'Property 1': { type: 'VARIANT', variantOptions: ['off', 'on'] } },
  };
  const instance = {
    id: '10:20', name: 'dropmenu/语言', type: 'INSTANCE', componentId: '10:12',
    componentProperties, absoluteBoundingBox: box, children: [],
    ...(overrides.length ? { overrides } : {}),
  };
  return frame('10:1', 'cn_pc', [
    frame('10:2', 'sec/1-首页', [instance]),
    frame('10:3', 'sec/2-末屏', []),
    setNode,
  ]);
}

function tabDesign({ overrides = [] } = {}) {
  const variantA = { id: '10:31', name: 'prop=甲', type: 'COMPONENT', absoluteBoundingBox: box, children: [] };
  const variantB = { id: '10:32', name: 'prop=乙', type: 'COMPONENT', absoluteBoundingBox: box, children: [] };
  const setNode = {
    id: '10:30', name: 'tab/切换', type: 'COMPONENT_SET', absoluteBoundingBox: box,
    children: [variantA, variantB],
    componentPropertyDefinitions: { prop: { type: 'VARIANT', variantOptions: ['甲', '乙'] } },
  };
  const instance = {
    id: '10:40', name: 'tab/切换', type: 'INSTANCE', componentId: '10:31',
    componentProperties: { prop: { value: '甲', type: 'VARIANT' } },
    absoluteBoundingBox: box, children: [],
    ...(overrides.length ? { overrides } : {}),
  };
  const switchNode = frame('10:50', 'switch/内容', [instance]);
  return frame('10:1', 'cn_pc', [
    frame('10:2', 'sec/1-首页', [switchNode]),
    frame('10:3', 'sec/2-末屏', []),
    setNode,
  ]);
}

function checkboxDoc(overrides = []) {
  const variantOn = { id: 'v-on', name: 'selected=on', type: 'COMPONENT', absoluteBoundingBox: box, children: [] };
  const variantOff = { id: 'v-off', name: 'selected=off', type: 'COMPONENT', absoluteBoundingBox: box, children: [] };
  const componentSet = {
    id: 'set-check', name: 'btn/勾选', type: 'COMPONENT_SET', absoluteBoundingBox: box,
    children: [variantOn, variantOff],
    componentPropertyDefinitions: { selected: { type: 'VARIANT', variantOptions: ['on', 'off'] } },
  };
  return {
    id: '1:2', name: '规范页', type: 'CANVAS',
    children: [
      frame('10:1', 'cn_pc', [
        frame('10:2', 'sec/1-首页', [
          { id: 'a', name: 'btn/勾选', type: 'INSTANCE', absoluteBoundingBox: box, children: [],
            componentId: 'v-on', overrides },
        ]),
        componentSet,
      ]),
    ],
  };
}

test('SC1/SC3 dropmenu 实例覆写 fills/visible：B1 失败并写明节点与字段，B2 同样早停不发卡', async () => {
  const confirmed = await confirmA({
    body: canvasBody([dropmenuDesign({
      overrides: [{ id: '10:20', overriddenFields: ['fills', 'visible'] }],
    })]),
  });
  const extracted = await runBExtract({ runRoot: tmp, runDir: confirmed.runDir, tokenValue: STUB, fetchImpl: confirmed.fetchImpl });
  assert.equal(extracted.result, 'fail');
  const problems = readJson(extracted.problemsPath);
  const hit = problems.find((item) => item.code === 'VARIANT_OVERRIDE');
  assert.ok(hit, JSON.stringify(problems));
  assert.equal(hit.end, 'pc');
  assert.equal(hit.nodeId, '10:20');
  assert.match(hit.missing, /fills/);
  assert.match(hit.missing, /visible/);
  assert.match(hit.missing, /dropmenu\/语言/);
  assert.match(hit.missing, /sec\/1-首页/);
  assert.match(hit.missing, /重置实例覆写/);

  const supplemented = await runBSupplement({ runRoot: tmp, runDir: confirmed.runDir, tokenValue: STUB });
  assert.equal(supplemented.result, 'fail');
  assert.equal(supplemented.questions.length, 0);
  assert.match(supplemented.message, /不再发问答卡片/);
  const hits = supplemented.problems.filter((item) => item.code === 'VARIANT_OVERRIDE');
  assert.equal(hits.length, 1, 'B2 不得重复产出同一条 VARIANT_OVERRIDE');
  assert.ok(hits.some((item) => item.nodeId === '10:20' && item.missing.includes('fills')));
});

test('SC1/SC4 绑定 toggle-state 的变体实例覆写 fills：B2 直接失败且不发卡', () => {
  const result = collectB2({
    snapshot: { fileKey: FILE_ID, fileVersion: VERSION, document: checkboxDoc([{ id: 'a', overriddenFields: ['fills'] }]) },
    scope: { platform: 'pc', languages: ['cn'], baseLanguage: 'cn' },
    config: { bindings: { 'node:a': { action: { type: 'toggle-state', target: 'node:a', property: 'selected' } } } },
    fontDiscovery: ISOLATED_FONT_DISCOVERY,
  });
  assert.equal(result.result, 'fail');
  assert.equal(result.questions.length, 0);
  assert.equal(result.problems.filter((item) => item.code === 'VARIANT_OVERRIDE').length, 1, 'B2 problems 不得重复');
  assert.equal(result.designProblems.filter((item) => item.code === 'VARIANT_OVERRIDE').length, 1, 'B2 designProblems 不得重复');
  const hit = result.problems.find((item) => item.code === 'VARIANT_OVERRIDE');
  assert.ok(hit, JSON.stringify(result.problems));
  assert.equal(hit.end, 'pc');
  assert.equal(hit.nodeId, 'a');
  assert.match(hit.missing, /fills/);
  assert.match(hit.missing, /btn\/勾选/);
});

test('SC1/SC4 kind=tab 的多变体 INSTANCE 覆写 fills：B1 提前拦截', async () => {
  const confirmed = await confirmA({
    body: canvasBody([tabDesign({ overrides: [{ id: '10:40', overriddenFields: ['fills'] }] })]),
  });
  const extracted = await runBExtract({ runRoot: tmp, runDir: confirmed.runDir, tokenValue: STUB, fetchImpl: confirmed.fetchImpl });
  assert.equal(extracted.result, 'fail');
  const hit = readJson(extracted.problemsPath).find((item) => item.code === 'VARIANT_OVERRIDE');
  assert.ok(hit, JSON.stringify(readJson(extracted.problemsPath)));
  assert.equal(hit.nodeId, '10:40');
  assert.match(hit.missing, /fills/);
  assert.match(hit.missing, /tab\/切换/);
});

test('SC2/SC4 dropmenu 仅覆写 characters 文案：正常放行', async () => {
  const confirmed = await confirmA({
    body: canvasBody([dropmenuDesign({
      overrides: [{ id: '10:20', overriddenFields: ['characters'] }],
    })]),
  });
  const extracted = await runBExtract({ runRoot: tmp, runDir: confirmed.runDir, tokenValue: STUB, fetchImpl: confirmed.fetchImpl });
  assert.equal(extracted.result, 'pass', JSON.stringify(extracted.problems));
  const problems = readJson(extracted.problemsPath);
  assert.equal(problems.some((item) => item.code === 'VARIANT_OVERRIDE'), false);
});

test('SC1/SC3 dropmenu 实例带未在组件集声明的组件属性：B1 失败并写明属性名', async () => {
  const confirmed = await confirmA({
    body: canvasBody([dropmenuDesign({
      componentProperties: {
        'Property 1': { value: 'on', type: 'VARIANT' },
        UnknownProp: { value: 'x', type: 'TEXT' },
      },
    })]),
  });
  const extracted = await runBExtract({ runRoot: tmp, runDir: confirmed.runDir, tokenValue: STUB, fetchImpl: confirmed.fetchImpl });
  assert.equal(extracted.result, 'fail');
  const hit = readJson(extracted.problemsPath).find((item) => item.code === 'VARIANT_OVERRIDE');
  assert.ok(hit, JSON.stringify(readJson(extracted.problemsPath)));
  assert.match(hit.missing, /UnknownProp/);
});

test('SC2/SC4 普通非状态变体实例覆写 width/height：不误报', async () => {
  const doc = {
    id: '1:2', name: '规范页', type: 'CANVAS',
    children: [
      frame('10:1', 'cn_pc', [
        frame('10:2', 'sec/1-首页', [
          { id: 'img-1', name: 'img/按钮背景', type: 'INSTANCE', componentId: 'comp-img',
            absoluteBoundingBox: box, children: [],
            overrides: [{ id: 'img-1', overriddenFields: ['width', 'height'] }] },
        ]),
        { id: 'comp-img', name: 'img/按钮背景', type: 'COMPONENT', absoluteBoundingBox: box, children: [] },
      ]),
    ],
  };
  const confirmed = await confirmA({ body: canvasBody(doc.children) });
  const extracted = await runBExtract({ runRoot: tmp, runDir: confirmed.runDir, tokenValue: STUB, fetchImpl: confirmed.fetchImpl });
  assert.equal(extracted.result, 'pass', JSON.stringify(extracted.problems));
  const problems = readJson(extracted.problemsPath);
  assert.equal(problems.some((item) => item.code === 'VARIANT_OVERRIDE'), false);
});
