import assert from 'node:assert/strict';
import test from 'node:test';
import { compileOnePage } from '../../figma-naming/tool/src/onepage/compile.mjs';
import { nameListHit, socialLinkKey, CLOSE_TERMS, SOCIAL_TERMS } from '../../figma-naming/tool/src/onepage/name-list.mjs';
import { deriveObligations, languageLinkKey } from '../src/obligations.mjs';
import { buildButtonQuestions } from '../src/questions.mjs';
import { applyAnswers } from '../src/apply-answers.mjs';

const SOCIAL = ['社媒', '社交', '关注我们', 'Social', 'SNS', 'Discord', 'Twitter', 'YouTube', 'Facebook', 'Instagram', 'TikTok', '抖音', '微博', '微信', 'B站', 'bilibili', '小红书', 'QQ', 'Reddit', 'Telegram', 'LINE', 'KakaoTalk', 'Twitch'];
const CLOSE = ['关闭', 'close'];

test('名单匹配：关闭、社媒逐词命中，反例不命中', () => {
  assert.deepEqual([...SOCIAL_TERMS], SOCIAL);
  assert.deepEqual([...CLOSE_TERMS], CLOSE);
  const rows = [
    ...SOCIAL.map((word) => [word, SOCIAL_TERMS, true]),
    ...SOCIAL.filter((word) => /[A-Za-z]/.test(word)).map((word) => [word.toLowerCase(), SOCIAL_TERMS, true]),
    ['btn/社媒按钮', SOCIAL_TERMS, true],
    ...CLOSE.map((word) => [word, CLOSE_TERMS, true]),
    ['Close', CLOSE_TERMS, true],
    ['CLOSE', CLOSE_TERMS, true],
    ['btn/关闭按钮', CLOSE_TERMS, true],
    ['timeline', SOCIAL_TERMS, false],
    ['outline', SOCIAL_TERMS, false],
    ['X', SOCIAL_TERMS, false],
    ['x', CLOSE_TERMS, false],
    ['官网', SOCIAL_TERMS, false],
    ['下载', SOCIAL_TERMS, false],
    ['×', CLOSE_TERMS, false],
    ['enclosure', CLOSE_TERMS, false],
  ];
  for (const [text, list, hit] of rows) assert.equal(nameListHit(text, list), hit, text);
  assert.notEqual(socialLinkKey('1:23'), socialLinkKey('12:3'));
  assert.equal(socialLinkKey('1:23'), socialLinkKey('1:23'));
});

const box = { x: 0, y: 0, width: 120, height: 40 };
const frame = (id, name, children = [], extra = {}) => ({ id, name, type: 'FRAME', absoluteBoundingBox: box, children, ...extra });
const text = (id, characters) => ({ id, name: characters, type: 'TEXT', characters, absoluteBoundingBox: box });
const allOf = (inv) => [...inv.nodes, ...(inv.attachments?.modals ?? []).flatMap((modal) => modal.nodes)];

test('弹窗按钮：关闭/语言/社媒自动定，普通按钮出关闭选项，内层按钮不单算', () => {
  const lang = frame('lang', 'modal/语言', [
    frame('en', 'btn/English', [text('en-t', 'English')], { type: 'INSTANCE', componentId: 'lang-row' }),
    frame('ko', 'btn/切换语言', [text('ko-t', '한국인')], { type: 'INSTANCE', componentId: 'lang-row' }),
    frame('shut', 'btn/关闭按钮'),
  ]);
  const other = frame('other', 'modal/其它', [
    frame('cross', 'btn/×'),
    frame('plain', 'btn/普通'),
    frame('soc', 'btn/社媒按钮', [frame('inner', 'btn/社媒-机器人'), frame('more', 'btn/More@link=inner')], { type: 'INSTANCE', componentId: 'soc-a' }),
    frame('soc2', 'btn/社媒按钮', [], { type: 'INSTANCE', componentId: 'soc-b' }),
  ]);
  const page = frame('page', 'cn_pc', [
    frame('s1', 'sec/1-首页'),
    frame('s2', 'sec/2-奖励', [
      frame('open-lang', 'btn/语言@go=modal/语言'),
      frame('open-other', 'btn/更多@go=modal/其它'),
      frame('page-close', 'btn/关闭'),
      frame('site', 'btn/官网'),
      frame('kept', 'btn/Discord@link=kept', [], { type: 'INSTANCE', componentId: 'kept' }),
      frame('old', 'btn/Twitter', [], { type: 'INSTANCE', componentId: 'old' }),
      frame('yt1', 'btn/YouTube', [], { type: 'INSTANCE', componentId: 'yt' }),
      frame('yt2', 'btn/YouTube', [], { type: 'INSTANCE', componentId: 'yt' }),
      frame('box', 'grp/关注我们', [frame('icon', 'btn/图标')]),
      frame('menu', 'dropmenu/语言', [frame('pc-en', 'btn/English')]),
    ]),
    frame('ma', 'modal/A', [frame('xa', 'btn/×', [], { type: 'INSTANCE', componentId: 'x' })]),
    frame('mb', 'modal/B', [frame('xb', 'btn/×', [], { type: 'INSTANCE', componentId: 'x' })]),
    lang, other,
  ]);
  const config = { links: { kept: { url: 'https://example.com/discord' }, inner: { url: null } }, bindings: { 'component:old': { action: { type: 'open-link', key: 'social-1', url: 'https://example.com/twitter' } } } };
  const inv = compileOnePage(page, { requestedNodeId: 'page', config });
  const node = (id) => allOf(inv).find((item) => item.id === id);
  const missing = new Set(inv.issues.filter((issue) => issue.code === 'ACTION_MISSING').map((issue) => issue.nodeId));
  assert.equal(node('shut').action.type, 'close-modal');
  assert.equal(node('shut').action.targets[0].id, 'lang');
  assert.equal(node('page-close').action, null);
  assert.ok(missing.has('page-close') && missing.has('site') && missing.has('cross') && missing.has('plain'));
  assert.equal(missing.has('shut') || missing.has('inner') || missing.has('soc'), false);
  assert.equal(node('en').implicitClick.locale, 'en');
  assert.equal(node('pc-en').implicitClick.locale, 'en');
  assert.equal(node('ko').implicitClick, undefined);
  assert.equal(node('soc').action.type, 'open-link');
  assert.equal(node('soc').action.url, null);
  assert.equal(node('soc').action.identity, undefined);
  assert.equal(node('yt1').action.key, node('yt2').action.key);
  assert.notEqual(node('soc').action.key, node('soc2').action.key);
  assert.equal(node('inner').action, null);
  assert.equal(node('more').action?.type, 'open-link');
  assert.equal(node('more').action?.url, null);
  assert.ok(!missing.has('more'));
  assert.ok(!inv.devTodo.some((row) => row.node?.id === 'more' || row.node?.id === 'inner'));
  assert.equal(node('icon').action.type, 'open-link');
  assert.equal(node('kept').action.key, 'kept');
  assert.equal(node('old').action.key, 'social-1');
  assert.ok(inv.devTodo.some((row) => row.key === node('soc').action.key && row.node.id === 'soc'));
  assert.ok(!inv.devTodo.some((row) => row.node?.id === 'inner'));
  const derived = deriveObligations({ inventories: { pc: inv }, scope: { scopeVersion: 's', fileVersion: 'f', languages: ['cn', 'en'] } });
  const keys = derived.obligations.filter((row) => row.kind === 'language-action' && row.contract?.language === 'en').map((row) => row.contract.key);
  assert.equal(new Set(keys).size, 1);
  assert.equal(keys[0], languageLinkKey(node('pc-en')));
  const cards = buildButtonQuestions({ pc: inv }).questions;
  const ids = cards.flatMap((card) => card.locations.map((loc) => loc.nodeId));
  assert.ok(ids.includes('cross') && ids.includes('plain'));
  assert.ok(!ids.includes('shut') && !ids.includes('soc') && !ids.includes('inner') && !ids.includes('more') && !ids.includes('en'));
  assert.ok(!derived.obligations.some((row) => row.subject?.id === 'more' || row.subject?.id === 'inner'));
  assert.ok(cards.find((card) => card.locations.some((loc) => loc.nodeId === 'cross')).options.some((opt) => opt.id === 'close-modal'));
  const cross = cards.find((card) => card.locations.some((loc) => loc.nodeId === 'cross'));
  const answered = applyAnswers({ config: {}, questions: [{ ...cross, id: 'q-cross' }], inventories: { pc: inv }, answers: [{ id: 'q-cross', fingerprint: cross.fingerprint, value: { choice: 'close-modal' } }] });
  const ref = Object.keys(answered.bindings).find((key) => answered.bindings[key].action?.type === 'close-modal');
  assert.equal(answered.bindings[ref].action.target, 'modal/其它');
  const again = compileOnePage(page, { requestedNodeId: 'page', config: { ...config, bindings: { ...config.bindings, ...answered.bindings } } });
  assert.equal(allOf(again).find((item) => item.id === 'cross').action.type, 'close-modal');
  assert.equal(allOf(again).find((item) => item.id === 'cross').action.targets[0].id, 'other');
  const shared = cards.find((card) => card.locations.some((loc) => loc.nodeId === 'xa'));
  const split = applyAnswers({ config: {}, questions: [{ ...shared, id: 'q-x' }], inventories: { pc: inv }, answers: [{ id: 'q-x', fingerprint: shared.fingerprint, value: { choice: 'close-modal' } }] });
  assert.equal(split.bindings['node:xa'].action.target, 'modal/A');
  assert.equal(split.bindings['node:xb'].action.target, 'modal/B');
  assert.equal(split.bindings['component:x'], undefined);
  const statePage = frame('page2', 'cn_pc', [
    frame('s1b', 'sec/1-首页'),
    frame('s2b', 'sec/2-奖励', [
      frame('oa', 'btn/开A@go=modal/A'),
      frame('ob', 'btn/开B@go=modal/B'),
    ]),
    frame('ma2', 'modal/A', [frame('ca', 'btn/×@state=status', [], { type: 'INSTANCE', componentId: 'xcomp' })]),
    frame('mb2', 'modal/B', [frame('cb', 'btn/×@state=status', [], { type: 'INSTANCE', componentId: 'xcomp' })]),
  ]);
  const stateDoc = frame('root', '货架', [statePage, frame('xset', 'btn/关闭', [
    frame('xcomp', 'value=on', [], { type: 'COMPONENT' }),
  ], { type: 'COMPONENT_SET', componentPropertyDefinitions: { value: { type: 'VARIANT', variantOptions: ['on', 'off'] } } })]);
  const stateConfig = { bindings: { 'component:xcomp': { state: { property: 'value', values: { yes: 'on', no: 'off' } } } } };
  const before = compileOnePage(stateDoc, { requestedNodeId: 'page2', config: stateConfig });
  const stateCard = buildButtonQuestions({ pc: before }).questions.find((card) => card.locations.some((loc) => loc.nodeId === 'ca'));
  const stateAnswer = applyAnswers({ config: stateConfig, questions: [{ ...stateCard, id: 'q-state' }], inventories: { pc: before }, answers: [{ id: 'q-state', fingerprint: stateCard.fingerprint, value: { choice: 'close-modal' } }] });
  const rows = [
    ['组件 state + 节点 action', stateAnswer, false],
    ['组件 open-link + 节点 close-modal', { bindings: {
      'component:xcomp': { action: { type: 'open-link', key: 'kept', url: null } },
      'node:ca': { action: { type: 'close-modal', target: 'modal/A' } },
    } }, true],
    ['同一 state 键不同值', { bindings: {
      'component:xcomp': { state: { property: 'value', values: { yes: 'on', no: 'off' } } },
      'node:ca': { state: { property: 'value', values: { yes: 'closed', no: 'off' } } },
    } }, true],
  ];
  for (const [name, config, conflict] of rows) {
    const compiled = compileOnePage(stateDoc, { requestedNodeId: 'page2', config });
    assert.equal(compiled.issues.some((issue) => issue.code === 'BINDING_DUPLICATE'), conflict, name);
    if (conflict) continue;
    assert.equal(compiled.issues.some((issue) => issue.code === 'STATE_MAPPING'), false);
    assert.equal(allOf(compiled).find((item) => item.id === 'ca').action.targets[0].id, 'ma2');
    assert.equal(allOf(compiled).find((item) => item.id === 'cb').action.targets[0].id, 'mb2');
    assert.equal(allOf(compiled).find((item) => item.id === 'ca').bindings.state.mapping.values.yes, 'on');
  }
});
