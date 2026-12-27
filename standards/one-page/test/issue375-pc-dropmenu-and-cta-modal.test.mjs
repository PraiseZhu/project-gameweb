// issue #375 回归：PC 多语言 dropmenu 位于 lang 轴组件集变体内、CTA 按钮多语言预约弹窗分流。
// 夹具均为通用合成，不引用真实项目节点号或业务数据。
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  foreignCatalog,
  planForeignNodes,
  variantForeignDropmenus,
} from '../src/e-multilang/locale-foreign-nodes.mjs';
import { buildButtonQuestions, detectModalLangTargets, fingerprintOf } from '../src/questions.mjs';
import { applyAnswers } from '../src/apply-answers.mjs';

const box = (x, y, w, h) => ({ x, y, w, h });
const solid = (r, g, b) => [{ type: 'SOLID', visible: true, opacity: 1, color: { r, g, b, a: 1 } }];

function dropmenuSet({ optionTexts = ['English', '繁體中文', '한국어'] } = {}) {
  const scope = 'component-set:dm-set';
  const offRoot = {
    id: 'dm-off', scope, type: 'COMPONENT', role: 'dropmenu', name: 'Property 1=off', status: 'determined',
    componentProperties: { 'Property 1': 'off' }, pageBox: box(120, 0, 90, 60), parentBox: box(120, 0, 90, 60),
    parentId: 'dm-set', ancestorIds: ['dm-set'], fills: solid(0.2, 0.2, 0.2),
  };
  const onRoot = {
    id: 'dm-on', scope, type: 'COMPONENT', role: 'dropmenu', name: 'Property 1=on', status: 'determined',
    componentProperties: { 'Property 1': 'on' }, pageBox: box(120, 100, 90, 120), parentBox: box(120, 100, 90, 120),
    parentId: 'dm-set', ancestorIds: ['dm-set'], fills: solid(0.1, 0.1, 0.1),
  };
  const options = optionTexts.map((text, index) => {
    const id = 'opt-' + (index + 1);
    const b = box(120, 100 + index * 34, 90, 34);
    const btn = {
      id, scope, type: 'INSTANCE', role: 'btn', name: 'btn/语言' + (index + 1), status: 'determined',
      label: '语言' + (index + 1), pageBox: b, parentBox: b, parentId: 'dm-on',
      ancestorIds: ['dm-set', 'dm-on'], fills: solid(0.3, 0.4 + index * 0.1, 0.7),
    };
    const copy = {
      id: 'I' + id + ';txt', scope, type: 'TEXT', role: 'copy', status: 'determined',
      name: '语言', pageBox: b, parentBox: b, parentId: id,
      ancestorIds: ['dm-set', 'dm-on', id], text: { characters: text, fontSize: 20, color: { r: 1, g: 1, b: 1, a: 1 } },
    };
    return { btn, copy };
  });
  const onNodes = [onRoot, ...options.flatMap((item) => [item.btn, item.copy])];
  const componentSet = {
    id: 'dm-set', scope, type: 'COMPONENT_SET', role: 'dropmenu', name: 'dropmenu/多语言', status: 'determined',
    componentPropertyDefinitions: { 'Property 1': { type: 'VARIANT', defaultValue: 'off', variantOptions: ['off', 'on'] } },
    pageBox: box(120, 0, 90, 220),
    variants: [
      { id: 'dm-off', name: 'Property 1=off', componentProperties: { 'Property 1': 'off' }, nodes: [offRoot] },
      { id: 'dm-on', name: 'Property 1=on', componentProperties: { 'Property 1': 'on' }, nodes: onNodes },
    ],
    nodes: [offRoot, ...onNodes],
  };
  return { componentSet, relations: options.map((item) => ({
    kind: 'instance-uses-variant', status: 'determined',
    from: { id: item.btn.id, scope }, to: { id: 'dm-off', scope, componentSetId: 'dm-set' },
  })) };
}

function pcFixture({ optionTexts, baseVisibleDropmenu = false, instanceBox = null, pageLevelDropmenu = false } = {}) {
  const dm = dropmenuSet({ optionTexts });
  const secs = [1, 2].map((index) => ({
    id: 'sec-' + index, scope: 'page', type: 'FRAME', role: 'sec', label: String(index), name: 'sec/' + index,
    status: 'determined', pageBox: box(0, (index - 1) * 2140, 3840, 2140), parentId: null, ancestorIds: [],
  }));
  const fixes = [1, 2].map((index) => ({
    id: 'fix-' + index, scope: 'page', type: 'INSTANCE', role: 'fix', name: 'fix/顶部导航栏', status: 'determined',
    componentId: 'nav-cn',
    pageBox: instanceBox
      ? box(instanceBox.x ?? 0, (index - 1) * 2140, instanceBox.w, instanceBox.h)
      : box(0, (index - 1) * 2140, 3840, 229),
    parentBox: instanceBox ? box(instanceBox.x ?? 0, 0, instanceBox.w, instanceBox.h) : box(0, 0, 3840, 229),
    parentId: 'sec-' + index, ancestorIds: ['sec-' + index],
  }));
  const relations = [];
  const foreignDescriptions = { en: { y: 73 }, kr: { y: 80 }, tw: { y: 90 } };
  const variants = [];
  const setNodes = [];
  const navRoot = (id, y) => ({
    id, scope: 'component-set:nav-set', type: 'COMPONENT', name: 'lang=' + id.slice(4), status: 'determined',
    pageBox: box(0, y, 3840, 229), parentBox: box(0, y, 3840, 229), parentId: 'nav-set', ancestorIds: ['nav-set'],
  });
  const cnRoot = navRoot('nav-cn', 0);
  const cnNodes = [cnRoot];
  if (baseVisibleDropmenu) {
    const baseDm = {
      id: 'dm-cn', scope: 'component-set:nav-set', type: 'INSTANCE', role: 'dropmenu', name: 'dropmenu/多语言',
      status: 'determined', pageBox: box(3664, 342, 90, 60), parentBox: box(3664, 342, 90, 60),
      parentId: 'nav-cn', ancestorIds: ['nav-set', 'nav-cn'], designVisible: true,
    };
    cnNodes.push(baseDm);
    relations.push({ kind: 'instance-uses-variant', status: 'determined',
      from: { id: baseDm.id, scope: 'component-set:nav-set' },
      to: { id: 'dm-off', scope: 'component-set:dm-set', componentSetId: 'dm-set' } });
  }
  variants.push({ id: 'nav-cn', name: 'lang=cn', componentProperties: { lang: { value: 'cn' } }, nodes: cnNodes });
  setNodes.push(...cnNodes);
  for (const [lang, { y }] of Object.entries(foreignDescriptions)) {
    const rootId = 'nav-' + lang;
    const root = navRoot(rootId, 269);
    const absY = 269 + y;
    const group = {
      id: 'grp-' + lang, scope: 'component-set:nav-set', type: 'FRAME', role: null, name: 'list/顶部导航按钮',
      status: 'determined', pageBox: box(3600, absY, 200, 80), parentBox: box(3600, absY, 200, 80),
      parentId: rootId, ancestorIds: ['nav-set', rootId],
    };
    const dmNode = {
      id: 'dm-' + lang, scope: 'component-set:nav-set', type: 'INSTANCE', role: 'dropmenu', name: 'dropmenu/多语言',
      status: 'determined', designVisible: true, pageBox: box(3664, absY, 90, 60), parentBox: box(3664, absY, 90, 60),
      parentId: group.id, ancestorIds: ['nav-set', rootId, group.id], componentId: 'dm-off',
    };
    variants.push({
      id: rootId,
      name: 'lang=' + lang,
      // 同时覆盖对象形态与字符串形态的 variant 语言读取。
      componentProperties: lang === 'en' ? { lang: { value: lang } } : { lang },
      nodes: [root, group, dmNode],
    });
    setNodes.push(root, group, dmNode);
    relations.push({ kind: 'instance-uses-variant', status: 'determined',
      from: { id: dmNode.id, scope: 'component-set:nav-set' },
      to: { id: 'dm-off', scope: 'component-set:dm-set', componentSetId: 'dm-set' } });
  }
  const navSet = {
    id: 'nav-set', scope: 'component-set:nav-set', type: 'COMPONENT_SET', name: 'fix/顶部导航栏',
    status: 'determined', pageBox: box(0, 0, 3840, 1000),
    componentPropertyDefinitions: { lang: { type: 'VARIANT', defaultValue: 'cn', variantOptions: ['cn', 'en', 'kr', 'tw'] } },
    variants, nodes: setNodes,
  };
  const pageDropmenu = pageLevelDropmenu ? {
    id: 'dm-page', scope: 'page', type: 'INSTANCE', role: 'dropmenu', name: 'dropmenu/多语言@lang=en,kr,tw',
    status: 'determined', langs: ['en', 'kr', 'tw'], designVisible: true, componentId: 'dm-off',
    pageBox: box(3664, 342, 90, 60), parentId: 'sec-1', ancestorIds: ['sec-1'],
  } : null;
  if (pageDropmenu) {
    relations.push({ kind: 'instance-uses-variant', status: 'determined',
      from: { id: pageDropmenu.id, scope: 'page' },
      to: { id: 'dm-off', scope: 'component-set:dm-set', componentSetId: 'dm-set' } });
  }
  const inventory = {
    nodes: [...secs, ...(pageDropmenu ? [pageDropmenu] : []), ...fixes],
    attachments: { componentSets: [navSet, dm.componentSet] },
    relations: [
      ...relations,
      ...fixes.map((fix) => ({ kind: 'instance-uses-variant', status: 'determined',
        from: { id: fix.id, scope: 'page' }, to: { id: 'nav-cn', scope: 'component-set:nav-set', componentSetId: 'nav-set' } })),
      ...dm.relations,
    ],
  };
  const meta = {
    ends: ['pc'], baseLanguage: 'cn',
    nodes: [
      { end: 'pc', role: 'sec', nodeId: 'sec-1', domId: 'sec-dom', scope: 'page',
        designBox: { x: 0, y: 0, w: 3840, h: 2140 } },
      { end: 'pc', role: 'sec', nodeId: 'sec-2', domId: 'sec-dom-2', scope: 'page',
        designBox: { x: 0, y: 2140, w: 3840, h: 2140 } },
      ...fixes.map((fix, index) => ({
        end: 'pc', role: 'fix', nodeId: fix.id, domId: 'fix-dom-' + (index + 1), scope: 'page',
        designBox: { x: 0, y: index * 2140, w: 3840, h: 229 },
      })),
    ],
  };
  const plan = (lang) => planForeignNodes({
    end: 'pc', lang, baseLanguage: 'cn', languages: ['cn', 'tw', 'en', 'kr'],
    inventory, meta, obligations: { obligations: [] },
    translations: { matched: [], pending: [] }, fileKey: 'FIXTURE', fontFamily: 'Fixture Sans', tag: lang,
  });
  return { inventory, meta, plan };
}

test('issue #375 问题1 正例：lang 轴导航变体内的 dropmenu/多语言 在多外语页逐屏注入', () => {
  const { inventory, meta, plan } = pcFixture();
  const entries = variantForeignDropmenus({ inventory, baseLanguage: 'cn' });
  assert.equal(entries.length, 2, '两个 PC fix 实例各一行');
  for (const entry of entries) {
    assert.equal(entry.name, 'dropmenu/多语言');
    assert.deepEqual(entry.langs, ['tw', 'en', 'kr']);
    assert.deepEqual([...entry.byLang.keys()].sort(), ['en', 'kr', 'tw']);
    assert.equal(entry.setId, 'dm-set');
  }
  const catalog = foreignCatalog({ meta, inventories: { pc: inventory }, baseLanguage: 'cn' });
  assert.equal(catalog.length, 2);
  assert.equal(new Set(catalog.map((row) => row.domId)).size, 2, '每屏 dropmenu 的 domId 必须唯一');
  assert.ok(catalog.every((row) => row.role === 'dropmenu' && row.scope === 'page'));

  for (const lang of ['tw', 'en', 'kr']) {
    const planned = plan(lang);
    assert.equal(planned.records.length, 2, lang + ' 应注入两个屏的 dropmenu');
    assert.ok(planned.records.every((row) => row.inserted === true && row.role === 'dropmenu'));
    assert.equal(new Set(planned.records.map((row) => row.domId)).size, 2);
    const css = planned.rules.join('\n');
    assert.match(css, /var\(--fix-unit\)/, 'fix 宿主内按 fix-unit 缩放定位');
    assert.match(css, /z-index:20/);
    for (const record of planned.records) {
      const toggle = planned.actions[record.toggleDomId];
      assert.deepEqual(toggle, { type: 'toggle-menu', targets: [record.panelDomId] });
      const options = record.options.filter((item) => item.actionType === 'open-link');
      assert.equal(options.length, 3);
      assert.deepEqual(new Set(options.map((item) => item.language)), new Set(['en', 'tw', 'kr']));
    }
    assert.ok(planned.languageUrls);
    assert.ok(Object.values(planned.languageUrls).includes('en.html'));
    assert.ok(Object.values(planned.languageUrls).includes('tw.html'));
    assert.ok(Object.values(planned.languageUrls).includes('kr.html'));
  }
  const cn = plan('cn');
  assert.equal(cn.records.length, 0, '基础语言页不注入外语专属 dropmenu');
});

test('issue #375 问题1 反例：基语 cn 已可见的 dropmenu 不被重复识别', () => {
  const { inventory } = pcFixture({ baseVisibleDropmenu: true });
  assert.deepEqual(variantForeignDropmenus({ inventory, baseLanguage: 'cn' }), []);
});

test('issue #375 问题1 MEDIUM-1：同屏页级 dropmenu 已存在时跳过变体 dropmenu，不重复注入', () => {
  const { inventory, meta, plan } = pcFixture({ pageLevelDropmenu: true });
  const entries = variantForeignDropmenus({ inventory, baseLanguage: 'cn' });
  assert.equal(entries.length, 1, '仅无页级 dropmenu 的第二屏保留变体 dropmenu');
  assert.equal(entries[0].pageInstance.id, 'fix-2');
  const planned = plan('en');
  const dropmenus = planned.records.filter((record) => record.role === 'dropmenu');
  assert.equal(dropmenus.length, 2, '页级 dropmenu + 第二屏变体 dropmenu 各一，无重复');
  assert.equal(new Set(dropmenus.map((record) => record.nodeId)).size, 2);
  assert.ok(dropmenus.some((record) => record.nodeId === 'dm-page'));
  assert.ok(dropmenus.some((record) => record.nodeId === 'Ifix-2;dm-set'));
  assert.ok(!dropmenus.some((record) => record.nodeId === 'Ifix-1;dm-set'));
  const catalog = foreignCatalog({ meta, inventories: { pc: inventory }, baseLanguage: 'cn' });
  assert.equal(catalog.filter((entry) => entry.role === 'dropmenu').length, 2);
});

test('issue #375 问题1 MEDIUM-2：非 1 缩放按 scaleX/scaleY 精确输出坐标尺寸', () => {
  const { plan } = pcFixture({ instanceBox: { x: 0, y: 0, w: 1920, h: 114.5 } });
  const planned = plan('en');
  const record = planned.records.find((row) => row.nodeId === 'Ifix-1;dm-set');
  assert.ok(record);
  const rule = planned.rules.find((line) => line.includes('#' + record.domId + '{position:absolute'));
  assert.ok(rule, '应生成 dropmenu 定位规则');
  assert.ok(rule.includes('left:calc(9.160000 * var(--fix-unit));top:calc(0.182500 * var(--fix-unit));width:calc(0.225000 * var(--fix-unit));height:calc(0.150000 * var(--fix-unit))'),
    '1920x114.5 实例相对 3840x229 变体应精确按 0.5 双轴缩放：' + rule);
});

test('issue #375 问题1 反例：选项文案不在封闭自称表内时不猜测语言、不绑定 languageUrls', () => {
  const { plan } = pcFixture({ optionTexts: ['Custom', 'Another', 'Unknown'] });
  const planned = plan('en');
  assert.equal(planned.records.length, 2);
  assert.deepEqual(planned.languageUrls, {});
  assert.equal(Object.values(planned.actions).filter((action) => action.type === 'open-link').length, 0);
  for (const record of planned.records) {
    assert.equal(record.options.filter((item) => item.actionType).length, 0);
  }
});

function modalNode(end, label) {
  return {
    id: `modal-${label}`, scope: `modal:modal-${label}`, type: 'FRAME', role: 'modal',
    label, name: `modal/${label}`, status: 'determined',
    pageBox: box(0, 0, 800, 600), parentId: null, ancestorIds: [],
  };
}

function ctaInventory(end, { labels, extraButtons = [], insideModal = false } = {}) {
  const secId = `${end}-sec`;
  const sec = {
    id: secId, scope: 'page', type: 'FRAME', role: 'sec', label: '1', name: 'sec/1', status: 'determined',
    pageBox: box(0, 0, 3840, 2160), parentId: null, ancestorIds: [],
  };
  const btn = {
    id: `${end}-cta`, scope: 'page', type: 'INSTANCE', role: 'btn', componentId: 'comp-download-booking',
    label: '下载预约按钮', name: 'btn/下载预约按钮', status: 'determined',
    params: {}, declaration: { raw: 'btn/下载预约按钮', params: {}, source: 'figma:name' },
    pageBox: box(100, 100, 200, 80), parentId: secId, ancestorIds: [secId],
  };
  const modals = labels.map((label) => modalNode(end, label));
  const nodes = [sec, btn, ...modals, ...extraButtons];
  if (insideModal && modals[0]) {
    nodes.push({
      id: `${end}-confirm`, scope: modals[0].scope, type: 'INSTANCE', role: 'btn', componentId: 'comp-confirm',
      label: '预约确认', name: 'btn/预约确认', status: 'determined', params: {},
      pageBox: box(10, 10, 120, 50), parentId: modals[0].id, ancestorIds: [modals[0].id],
    });
  }
  return { nodes, attachments: { componentSets: [], modals: [] }, relations: [] };
}

function downloadCalButton(end) {
  return {
    id: `${end}-cal`, scope: 'page', type: 'INSTANCE', role: 'btn', componentId: 'comp-download-cal',
    label: '下载日历文件', name: 'btn/下载日历文件', status: 'determined',
    params: {}, declaration: { raw: 'btn/下载日历文件', params: {}, source: 'figma:name' },
    pageBox: box(400, 100, 200, 80), parentId: `${end}-sec`, ancestorIds: [`${end}-sec`],
  };
}

function ctaInventories() {
  const labelsPc = ['pc_tw预约弹窗', 'pc_en预约弹窗', 'pc_kr预约弹窗'];
  const labelsMobile = ['mobile_tw预约弹窗', 'mobile_en预约弹窗', 'mobile_kr预约弹窗'];
  return {
    pc: ctaInventory('pc', { labels: labelsPc, extraButtons: [downloadCalButton('pc')] }),
    mobile: ctaInventory('mobile', { labels: labelsMobile }),
  };
}

test('issue #375 问题5 正例：下载预约按钮按端拆卡并建议多语言预约弹窗分流', () => {
  const inventories = ctaInventories();
  const { questions } = buildButtonQuestions(inventories);
  const ctaCards = questions.filter((question) => question.type === 'button-action'
    && question.object === 'btn/下载预约按钮');
  assert.equal(ctaCards.length, 2, 'PC / Mobile 应自动拆为两张卡');
  const pcCard = ctaCards.find((question) => question.locations[0].end === 'pc');
  const mobileCard = ctaCards.find((question) => question.locations[0].end === 'mobile');
  assert.ok(pcCard && mobileCard);
  assert.equal(pcCard.componentKey, 'component:comp-download-booking#pc-cta');
  assert.equal(mobileCard.componentKey, 'component:comp-download-booking#mobile-cta');
  assert.ok(pcCard.suggested.startsWith('btn/下载预约按钮@go=modal/pc_tw预约弹窗'));
  assert.ok(mobileCard.suggested.startsWith('btn/下载预约按钮@go=modal/mobile_tw预约弹窗'));
  assert.deepEqual(pcCard.suggestedModalLangTargets.langTargets, {
    tw: 'modal/pc_tw预约弹窗', en: 'modal/pc_en预约弹窗', kr: 'modal/pc_kr预约弹窗',
  });
  assert.deepEqual(mobileCard.suggestedModalLangTargets.langTargets, {
    tw: 'modal/mobile_tw预约弹窗', en: 'modal/mobile_en预约弹窗', kr: 'modal/mobile_kr预约弹窗',
  });
  const openModalOption = pcCard.options.find((opt) => opt.id === 'open-modal');
  assert.equal(openModalOption.suggestedTarget, 'modal/pc_tw预约弹窗');
  assert.deepEqual(openModalOption.suggestedLangTargets, pcCard.suggestedModalLangTargets.langTargets);
  assert.equal(pcCard.options.find((opt) => opt.id === 'open-link').suggested, '@link=download');

  // 省写采纳建议：只答 choice，仍写入 target + langTargets。
  const questionsWithIds = ctaCards.map((question, index) => ({ id: `q-${index + 1}`, ...question }));
  for (const card of questionsWithIds) {
    const result = applyAnswers({
      config: {}, questions: questionsWithIds,
      answers: { answers: [{ id: card.id, fingerprint: card.fingerprint, value: { choice: 'open-modal' } }] },
      inventories,
    });
    const end = card.locations[0].end;
    const ref = `node:${end}-cta`;
    assert.equal(result.bindings[ref].action.type, 'open-modal');
    assert.deepEqual(result.bindings[ref].action.targets, [
      `modal/${end}_tw预约弹窗`, `modal/${end}_en预约弹窗`, `modal/${end}_kr预约弹窗`,
    ]);
    assert.deepEqual(result.bindings[ref].action.langTargets, card.suggestedModalLangTargets.langTargets);
  }

  // 显式传入 modal 对象也写入 node 级绑定。
  const pcCardWithId = questionsWithIds.find((question) => question.locations[0].end === 'pc');
  const explicit = applyAnswers({
    config: {}, questions: questionsWithIds,
    answers: { answers: [{ id: pcCardWithId.id, fingerprint: pcCardWithId.fingerprint,
      value: { choice: 'open-modal', modal: 'modal/pc_播放弹窗' } }] },
    inventories,
  });
  const pcRef = 'node:pc-cta';
  assert.deepEqual(explicit.bindings[pcRef].action, { type: 'open-modal', target: 'modal/pc_播放弹窗' },
    '显式 value.modal 必须覆盖卡片建议，且不写建议的 langTargets');
});

test('issue #375 问题5 LOW-2：answeredKeys 排除已答拆卡、普通卡指纹不含 suggestedModalLangTargets', () => {
  const inventories = ctaInventories();
  const allCta = buildButtonQuestions(inventories).questions
    .filter((question) => question.object === 'btn/下载预约按钮');
  assert.equal(allCta.length, 2);
  const pcCard = allCta.find((question) => question.locations[0].end === 'pc');
  const remaining = buildButtonQuestions(inventories, { answeredKeys: new Set([pcCard.componentKey]) }).questions
    .filter((question) => question.object === 'btn/下载预约按钮');
  assert.equal(remaining.length, 1, 'PC 拆卡已答后仅剩 Mobile 拆卡');
  assert.equal(remaining[0].locations[0].end, 'mobile');
  assert.equal(remaining[0].componentKey, 'component:comp-download-booking#mobile-cta');

  const calendar = buildButtonQuestions(inventories).questions
    .find((question) => question.object === 'btn/下载日历文件');
  assert.equal(Object.hasOwn(calendar, 'suggestedModalLangTargets'), false);
  assert.equal(calendar.fingerprint, fingerprintOf(calendar));
  assert.notEqual(calendar.fingerprint,
    fingerprintOf({ ...calendar, suggestedModalLangTargets: { target: 'modal/x', langTargets: { en: 'modal/x' } } }),
    '无建议不应产生带 suggestedModalLangTargets 的指纹');
});

test('issue #375 问题5 反例：弹窗内按钮、单语/歧义弹窗、普通下载按钮与缺 modal 答卡', () => {
  const pc = ctaInventory('pc', {
    labels: ['pc_tw预约弹窗', 'pc_en预约弹窗', 'pc_kr预约弹窗'], insideModal: true,
  });
  assert.equal(detectModalLangTargets('btn/预约确认', pc, { nodeId: 'pc-confirm' }), null,
    '弹窗内部按钮绝不误匹配外层预约弹窗组');

  const mono = ctaInventory('pc', { labels: ['pc_tw预约弹窗'] });
  assert.equal(detectModalLangTargets('btn/下载预约按钮', mono), null,
    '词干命中预约但仅单语弹窗不触发多语言分流');

  const duplicate = ctaInventory('pc', { labels: ['pc_tw预约弹窗', 'pc_tw_预约弹窗'] });
  assert.equal(detectModalLangTargets('btn/下载预约按钮', duplicate), null,
    '同语言重复弹窗必须标记歧义并返回 null');

  const inventories = ctaInventories();
  const { questions } = buildButtonQuestions(inventories);
  const calendar = questions.find((question) => question.object === 'btn/下载日历文件');
  assert.ok(calendar);
  assert.equal(calendar.suggested, 'btn/下载日历文件@link=download');
  assert.equal(calendar.suggestedModalLangTargets, undefined);

  const card = {
    id: 'q-1', type: 'button-action', object: 'btn/无建议', componentKey: 'component:c-none',
    locations: [{ end: 'pc', nodeId: 'pc-cta', componentId: 'comp-download-booking', name: 'btn/无建议', ref: 'component:c-none', section: 1 }],
    options: [], fingerprint: 'fp-plain',
  };
  assert.throws(() => applyAnswers({
    config: {}, questions: [card],
    answers: { answers: [{ id: 'q-1', fingerprint: 'fp-plain', value: { choice: 'open-modal' } }] },
    inventories,
  }), /需要 modal/);
});
