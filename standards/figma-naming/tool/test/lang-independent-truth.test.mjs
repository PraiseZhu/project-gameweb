// Issue #270 轨道 C / 消费假定 A17：多语言独立真源正向规则。
// 每个语言以本语言自己的设计稿、组件变体与翻译表列为唯一依据——允许不同语言拥有
// 不同按钮数量、独有组件或独有文案；跨语言数量不同不出错、不出质疑；变体里
// 没有的元素在该语言下不存在（不存在 ≠ 缺译）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { compileOnePage } from '../src/onepage/compile.mjs';
import { hasLangVariantAxis, unprefixedLangShellSet } from '../src/lang-axis.mjs';

const node = (id, name, children = [], extra = {}) => ({ id, name, type: 'FRAME', absoluteBoundingBox: { x: 40, y: 20, width: 400, height: 300 }, children, ...extra });
const text = (id, name, characters = '示例') => node(id, name, [], { type: 'TEXT', characters });

// list/社媒按钮 lang 组件集：cn 变体 2 个社媒、en 变体 4 个社媒、kr 变体 3 个社媒。
// 跨语言数量不同是合法设计，不是错误。
function socialSet(counts = { cn: 2, en: 4, kr: 3 }) {
  const variant = (lang, count) => node('v-' + lang, 'lang=' + lang,
    Array.from({ length: count }, (_, i) => node(lang + '-icon-' + i, 'btn/社媒' + i, [], { type: 'FRAME' })),
    { type: 'COMPONENT', componentProperties: { lang: { type: 'VARIANT', value: lang } } });
  return node('set', 'list/社媒按钮', Object.entries(counts).map(([lang, count]) => variant(lang, count)), {
    type: 'COMPONENT_SET',
    componentPropertyDefinitions: { lang: { type: 'VARIANT', variantOptions: Object.keys(counts) } },
  });
}

function pageWithInstance(children) {
  return node('page', 'cn_pc', [
    node('s1', 'sec/1-首页'),
    node('s2', 'sec/2-联系', children),
  ]);
}

test('正向规则：lang 轴变体跨语言成员数量不同（cn 2 / en 4 / kr 3）是合法设计', () => {
  const set = socialSet();
  assert.equal(hasLangVariantAxis(set), true, 'lang 轴判定成立');
  const counts = Object.fromEntries((set.children || []).map((v) => [v.name.split('=').at(-1), (v.children || []).length]));
  assert.notEqual(counts.cn, counts.en, '测试前提：跨语言数量本就不同');
  // 编译不因跨语言数量不同报任何错——数量差异不是错误。
  const instance = node('inst', 'list/社媒按钮', [
    node('i0', 'btn/社媒0'), node('i1', 'btn/社媒1'),
  ], { type: 'INSTANCE', componentId: 'v-cn' });
  const inv = compileOnePage(pageWithInstance([instance, set]), { requestedNodeId: 'page' });
  assert.equal(inv.ok, true, JSON.stringify(inv.issues));
});

test('正向规则：未画齐五种语言不构成出清单失败（缺的语言由消费端 fail-visible，不在稿侧拦截）', () => {
  // 只有 cn/en 两个合法变体：A8/A10 的门槛就是「至少两个精确小写五码」，
  // kr/jp/tw 未画是合法稿面——缺语言不做清单失败条件（消费端语义）。
  const set = socialSet({ cn: 2, en: 4 });
  assert.equal(hasLangVariantAxis(set), true);
  const instance = node('inst', 'list/社媒按钮', [node('i0', 'btn/社媒0')], { type: 'INSTANCE', componentId: 'v-cn' });
  const inv = compileOnePage(pageWithInstance([instance, set]), { requestedNodeId: 'page' });
  assert.equal(inv.ok, true, JSON.stringify(inv.issues));
});

test('正向规则：单语独有内容合法——只在一个语言变体里出现的组件不要求其它语言补齐', () => {
  // kr 变体独有 Naver 社媒：cn/en 变体没有对应物是正当内容，不是错误。
  const set = socialSet({ cn: 2, en: 4, kr: 5 });
  const kr = set.children.find((v) => v.name === 'lang=kr');
  assert.equal((kr.children || []).some((child) => child.name === 'btn/社媒4'), true);
  assert.equal(unprefixedLangShellSet(set), false, 'list/ 前缀集合不是无前缀语言壳，不影响判定');
  const instance = node('inst', 'list/社媒按钮', [node('i0', 'btn/社媒0')], { type: 'INSTANCE', componentId: 'v-cn' });
  const inv = compileOnePage(pageWithInstance([instance, set]), { requestedNodeId: 'page' });
  assert.equal(inv.ok, true, JSON.stringify(inv.issues));
});

test('正向规则：非精确小写五码变体值不算合法语言轴（CN/EN 大写不跟语言）', () => {
  const mkVariant = (name) => node('v-' + name, name, [node('x' + name, 'btn/a')], {
    type: 'COMPONENT', componentProperties: { lang: { type: 'VARIANT', value: name.split('=').at(-1) } },
  });
  const upper = node('set', 'list/社媒按钮', [mkVariant('lang=CN'), mkVariant('lang=EN')], {
    type: 'COMPONENT_SET',
    componentPropertyDefinitions: { lang: { type: 'VARIANT', variantOptions: ['CN', 'EN'] } },
  });
  assert.equal(hasLangVariantAxis(upper), false, '大写 CN/EN 不构成合法 lang 轴');
});

test('正向规则：无前缀语言壳（A10）跨语言结构不同合法，缺语言消费端 fail-visible', () => {
  // 无前缀 + lang 轴 ≥2 精确小写五码 = 语言壳。变体内容结构不同（按钮数量不同）合法。
  const shell = node('shell', '语言壳', [
    node('vcn', 'lang=cn', [node('b1', 'btn/官网')], { type: 'COMPONENT', componentProperties: { lang: { type: 'VARIANT', value: 'cn' } } }),
    node('ven', 'lang=en', [node('b2', 'btn/官网'), node('b3', 'btn/预约')], { type: 'COMPONENT', componentProperties: { lang: { type: 'VARIANT', value: 'en' } } }),
  ], {
    type: 'COMPONENT_SET',
    componentPropertyDefinitions: { lang: { type: 'VARIANT', variantOptions: ['cn', 'en'] } },
  });
  assert.equal(unprefixedLangShellSet(shell), true);
  const cnCount = (shell.children[0].children || []).length;
  const enCount = (shell.children[1].children || []).length;
  assert.notEqual(cnCount, enCount, '测试前提：跨语言按钮数量不同');
});
