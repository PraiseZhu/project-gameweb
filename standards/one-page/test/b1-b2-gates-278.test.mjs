import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { runAScope } from '../src/a-scope.mjs';
import { runBExtract } from '../src/b-extract.mjs';
import { runBSupplement as runBSupplementRaw } from '../src/b-supplement.mjs';
import { applyAnswers } from '../src/apply-answers.mjs';
import { buildButtonQuestions, numberCards } from '../src/questions.mjs';
import { compileOnePage } from '../../figma-naming/tool/src/onepage/compile.mjs';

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
  tmp = mkdtempSync(join(tmpdir(), 'onepage-b278-'));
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

function checkboxDoc(instances) {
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
      frame('10:1', 'cn_pc', [frame('10:2', 'sec/1-首页', instances)]),
      componentSet,
    ],
  };
}

function questionsFor(doc) {
  const inventory = compileOnePage(doc, { config: {} });
  const questions = numberCards(buildButtonQuestions({ pc: inventory }).questions);
  return { inventory, questions };
}

test('toggle-state target=self 按实例展开，显式跨节点目标仍走原绑定', () => {
  const doc = checkboxDoc([
    { id: 'a', name: 'btn/勾选框', type: 'INSTANCE', absoluteBoundingBox: box, children: [], componentId: 'v-on' },
    { id: 'b', name: 'btn/勾选框', type: 'INSTANCE', absoluteBoundingBox: { ...box, x: 100 }, children: [], componentId: 'v-on' },
  ]);
  const { inventory, questions } = questionsFor(doc);
  const card = questions.find((item) => item.object === 'btn/勾选框');
  assert.ok(card.options.some((opt) => opt.id === 'toggle-state' && /self/.test(opt.hint || '')));
  const self = applyAnswers({
    config: {}, questions, inventories: { pc: inventory },
    answers: [{ id: card.id, fingerprint: card.fingerprint, value: { choice: 'toggle-state', target: 'self', property: 'selected' } }],
  });
  assert.equal(self.bindings['component:v-on'], undefined);
  assert.deepEqual(self.bindings['node:a'].action, { type: 'toggle-state', target: 'node:a', property: 'selected' });
  assert.deepEqual(self.bindings['node:b'].action, { type: 'toggle-state', target: 'node:b', property: 'selected' });
  const one = checkboxDoc([
    { id: 'a', name: 'btn/勾选框', type: 'INSTANCE', absoluteBoundingBox: box, children: [], componentId: 'v-on' },
  ]);
  const again = questionsFor(one);
  const oneCard = again.questions.find((item) => item.object === 'btn/勾选框');
  const explicit = applyAnswers({
    config: {}, questions: again.questions, inventories: { pc: again.inventory },
    answers: [{ id: oneCard.id, fingerprint: oneCard.fingerprint, value: { choice: 'toggle-state', target: 'btn/勾选框', property: 'selected' } }],
  });
  assert.equal(explicit.bindings['component:v-on'].action.type, 'toggle-state');
  assert.equal(explicit.bindings['component:v-on'].action.target, 'btn/勾选框');
  const split = applyAnswers({
    config: {}, questions, inventories: { pc: inventory },
    answers: [{ id: card.id, fingerprint: card.fingerprint, value: { choice: 'split' } }],
  });
  assert.ok(split.meta.splitKeys.includes(card.componentKey));
});

test('toggle-state / set-state 指向组件定义、缺节点或缺变体轴时拒收且不改原配置', () => {
  const doc = checkboxDoc([
    { id: 'a', name: 'btn/勾选框', type: 'INSTANCE', absoluteBoundingBox: box, children: [], componentId: 'v-on' },
  ]);
  const { inventory, questions } = questionsFor(doc);
  const card = questions.find((item) => item.object === 'btn/勾选框');
  const config = { bindings: { keep: { action: { type: 'next-section' } } }, meta: {} };
  for (const value of [
    { choice: 'toggle-state', target: 'set-check', property: 'selected' },
    { choice: 'toggle-state', target: 'node:set-check', property: 'selected' },
    { choice: 'toggle-state', target: 'node:missing', property: 'selected' },
    { choice: 'toggle-state', target: 'btn/勾选框', property: 'missing-axis' },
    { choice: 'set-state', target: 'set-check', property: 'selected', value: 'on' },
    { choice: 'set-state', target: 'btn/勾选框', property: 'selected', value: 'nope' },
  ]) {
    assert.throws(() => applyAnswers({
      config, questions, inventories: { pc: inventory },
      answers: [{ id: card.id, fingerprint: card.fingerprint, value }],
    }), /answer-invalid|变体|组件定义|运行时|不可解析|命中/);
  }
  assert.deepEqual(config.bindings.keep, { action: { type: 'next-section' } });
  assert.equal(config.bindings['component:v-on'], undefined);
});

test('button-action-revision 可改成合法自身切换，或拆卡并清掉组件级脏绑定', () => {
  const doc = checkboxDoc([
    { id: 'a', name: 'btn/勾选框', type: 'INSTANCE', absoluteBoundingBox: box, children: [], componentId: 'v-on' },
    { id: 'b', name: 'btn/勾选框', type: 'INSTANCE', absoluteBoundingBox: { ...box, x: 40 }, children: [], componentId: 'v-on' },
  ]);
  const { inventory, questions } = questionsFor(doc);
  const card = questions.find((item) => item.object === 'btn/勾选框');
  const answered = applyAnswers({
    config: {}, questions, inventories: { pc: inventory },
    answers: [{ id: card.id, fingerprint: card.fingerprint, value: { choice: 'toggle-state', target: 'self', property: 'selected' } }],
  });
  answered.bindings['component:v-on'] = { action: { type: 'toggle-state', target: 'set-check', property: 'selected' } };
  const revised = applyAnswers({
    config: answered, questions: [], inventories: { pc: inventory },
    answers: [{
      id: 'button-action-revision', fingerprint: 'button-action-revision',
      value: { componentKey: 'component:v-on', choice: 'toggle-state', target: 'self', property: 'selected' },
    }],
  });
  assert.equal(revised.bindings['component:v-on'], undefined);
  assert.equal(revised.bindings['node:a'].action.target, 'node:a');
  assert.equal(revised.bindings['node:b'].action.target, 'node:b');
  assert.equal(revised.meta.buttonActionRevisions.at(-1).choice, 'toggle-state');
  const split = applyAnswers({
    config: revised, questions: [], inventories: { pc: inventory },
    answers: [{
      id: 'button-action-revision', fingerprint: 'button-action-revision',
      value: { componentKey: 'component:v-on', choice: 'split' },
    }],
  });
  assert.ok(split.meta.splitKeys.includes('component:v-on'));
  assert.equal(split.meta.buttonActionRevisions.at(-1).choice, 'split');
  assert.throws(() => applyAnswers({
    config: split, questions: [], inventories: { pc: inventory },
    answers: [{ id: 'button-action-revision', fingerprint: 'wrong', value: { componentKey: 'component:v-on', choice: 'split' } }],
  }), /指纹/);
});

test('B1/B2 对分屏重号和重复屏号早停，不再发问答卡', async () => {
  const duplicate = await confirmA({
    body: canvasBody([
      frame('10:1', 'cn_pc', [
        frame('10:2', 'sec/1-首页', [frame('10:4', 'btn/领取')], { absoluteBoundingBox: { x: 0, y: 0, width: 1920, height: 1080 } }),
        frame('10:3', 'sec/1-另一页', [frame('10:5', 'grp/说明')], { absoluteBoundingBox: { x: 0, y: 1200, width: 1920, height: 1080 } }),
      ]),
    ]),
  });
  const extracted = await runBExtract({ runRoot: tmp, runDir: duplicate.runDir, tokenValue: STUB, fetchImpl: duplicate.fetchImpl });
  assert.equal(extracted.result, 'fail');
  assert.match(extracted.message, /设计稿/);
  const problems = readJson(extracted.problemsPath);
  assert.ok(problems.some((item) => item.code === 'SECTIONS'));
  const supplemented = await runBSupplement({ runRoot: tmp, runDir: duplicate.runDir, tokenValue: STUB });
  assert.equal(supplemented.result, 'fail');
  assert.match(supplemented.message, /不再发问答卡片/);
  assert.equal(supplemented.questions.length, 0);

  const paired = await confirmA({
    platform: 'pc+mobile',
    body: canvasBody([
      frame('10:1', 'cn_pc', [
        frame('10:2', 'sec/2-甲', [frame('10:4', 'grp/奖励说明')], { absoluteBoundingBox: { x: 0, y: 0, width: 1920, height: 800 } }),
        frame('10:3', 'sec/2-乙', [frame('10:5', 'grp/别的')], { absoluteBoundingBox: { x: 0, y: 900, width: 1920, height: 800 } }),
      ]),
      frame('20:1', 'cn_mobile', [
        frame('20:2', 'sec/2-甲', [frame('20:4', 'grp/奖励说明')], { absoluteBoundingBox: { x: 0, y: 2000, width: 390, height: 800 } }),
      ], { absoluteBoundingBox: { x: 0, y: 2000, width: 390, height: 800 } }),
    ]),
  });
  const both = await runBExtract({ runRoot: tmp, runDir: paired.runDir, tokenValue: STUB, fetchImpl: paired.fetchImpl });
  assert.equal(both.result, 'fail');
  const pairedProblems = readJson(both.problemsPath);
  assert.ok(pairedProblems.some((item) => item.code === 'pair-ambiguous' && item.missing.includes('duplicate-section')));
  const pairedSupplement = await runBSupplement({ runRoot: tmp, runDir: paired.runDir, tokenValue: STUB });
  assert.equal(pairedSupplement.result, 'fail');
  assert.equal(pairedSupplement.questions.length, 0);
});
