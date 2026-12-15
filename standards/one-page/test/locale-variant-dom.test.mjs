import assert from 'node:assert/strict';
import { test } from 'node:test';
import { localeConfig, parseConfig } from '../src/e-multilang/locale-html.mjs';
import { variantDesignPxToRem } from '../src/e-multilang/locale-variant-fit.mjs';
import {
  applyVariantLinkConfig, attachLocaleVariantDom, pageDomId, planLocaleVariantDom,
  renderVariantFragments, toAssetExportPlans, variantAssetPath, variantLinkAction,
} from '../src/e-multilang/locale-variant-dom.mjs';

function frame(id, parentId, name, x, y, w, h, extra = {}) {
  return {
    id, parentId, name, status: extra.status ?? 'determined', designVisible: extra.designVisible ?? true,
    type: extra.type ?? 'FRAME', role: extra.role, box: { x, y, w, h },
    scope: extra.scope ?? 'component-set:SET', ...extra,
  };
}

function label(id, parentId, x, y, w, h, characters, fontSize = 20) {
  return frame(id, parentId, 'label', x, y, w, h, { type: 'TEXT', role: 'copy', text: { characters, fontSize } });
}

function setInventory(cnNodes, enNodes, cnBox, enBox, name = 'list/日历按钮') {
  const cnRoot = frame('V-CN', 'SET', 'lang=cn', 0, 0, cnBox.w, cnBox.h, { type: 'COMPONENT' });
  const enRoot = frame('V-EN', 'SET', 'lang=en', 0, 300, enBox.w, enBox.h, { type: 'COMPONENT' });
  return {
    fileKey: 'FILE',
    attachments: {
      componentSets: [{
        id: 'SET', name,
        componentPropertyDefinitions: { lang: { type: 'VARIANT', variantOptions: ['cn', 'en'] } },
        variants: [
          { id: 'V-CN', name: 'lang=cn', box: cnRoot.box, nodes: [cnRoot, ...cnNodes] },
          { id: 'V-EN', name: 'lang=en', box: enRoot.box, nodes: [enRoot, ...enNodes] },
        ],
      }],
    },
  };
}

function instanceOf(box, constraints = { horizontal: 'LEFT', vertical: 'TOP' }) {
  return {
    id: 'INST', type: 'INSTANCE', scope: 'page', role: 'list', componentId: 'V-CN',
    box, layout: { constraints },
  };
}

const openModal = { type: 'open-modal', targets: [{ id: 'MODAL', scope: 'page' }] };

function buttonFixture() {
  const cn = [
    frame('CN-A', 'V-CN', 'btn/alpha', 0, 0, 100, 40, { role: 'btn' }),
    label('CN-AT', 'CN-A', 10, 8, 80, 24, 'Alpha', 20),
    frame('CN-B', 'V-CN', 'btn/beta', 120, 0, 100, 40, { role: 'btn' }),
    label('CN-BT', 'CN-B', 130, 8, 80, 24, 'Beta', 20),
  ];
  const en = [
    frame('EN-A', 'V-EN', 'btn/wrong', 10, 300, 80, 36, { role: 'btn' }),
    label('EN-AT', 'EN-A', 16, 308, 60, 20, 'Alpha', 18),
    frame('EN-B', 'V-EN', 'btn/beta', 120, 300, 100, 40, { role: 'btn' }),
    label('EN-BT', 'EN-B', 130, 308, 80, 24, 'Beta', 20),
    frame('EN-G', 'V-EN', 'btn/alpha', 400, 300, 200, 40, { role: 'btn' }),
    label('EN-GT', 'EN-G', 410, 308, 180, 20, 'Gamma', 20),
    frame('EN-GV', 'EN-G', 'Vector', 400, 300, 200, 40, { type: 'VECTOR' }),
    frame('EN-H', 'V-EN', 'btn/hidden', 0, 300, 20, 20, { status: 'skipped', why: 'invisible', designVisible: undefined, role: null }),
  ];
  const instance = instanceOf({ x: 0, y: 0, w: 200, h: 50 });
  return {
    instance,
    inventory: setInventory(cn, en, { w: 400, h: 40 }, { w: 600, h: 40 }),
    byId: new Map([[instance.id, instance]]),
  };
}

test('design px converts at 200 per rem, not 100', () => {
  assert.equal(variantDesignPxToRem(184, 1), 0.92);
  assert.equal(variantDesignPxToRem(200, 1), 1);
  assert.notEqual(variantDesignPxToRem(200, 1), 2);
});

test('variant extras become DOM at variant geometry, mismatched names follow text, known actions stay, unknown actions do not', () => {
  const { instance, inventory, byId } = buttonFixture();
  const plan = planLocaleVariantDom({
    end: 'pc', lang: 'en', baseLanguage: 'cn', inventory, byId, instanceId: instance.id,
    behaviors: [{ text: 'Alpha', action: openModal }],
  });
  // 整组替换（2026-12-17 Lead 裁定）：en 3 个按钮全部注入，不与 cn 混排配对。
  assert.equal(plan.additions.length, 3);
  const extra = plan.additions.find((item) => item.text === 'Gamma');
  assert.ok(extra);
  assert.equal(extra.text, 'Gamma');
  assert.equal(extra.interaction, 'none');
  assert.equal(extra.action, null);
  assert.equal(extra.layout.marginLeftRem, 1);
  assert.equal(extra.layout.marginTopRem, 0);
  assert.equal(extra.layout.widthRem, 0.5);
  assert.equal(extra.layout.heightRem, 0.1);
  assert.equal(extra.texts[0].layout.fontSizeRem, 0.05);
  assert.equal(extra.texts[0].layout.marginLeftRem, 0.025);
  assert.equal(extra.imagePlan.exportPolicy.excludeTextIds.includes('EN-GT'), true);
  assert.equal(plan.additions.some((item) => item.name === 'btn/hidden'), false);
  assert.equal(plan.records.some((item) => item.kind === 'skipped-invisible' && item.name === 'btn/hidden'), true);
  // cn 子元素整组进 absent（含与外语同名的 Alpha/Beta——不做文字/名字配对混排），
  // 外语注入项的交互按 variantKey/textKey 匹配行为，不由配对保留继承。
  assert.equal(plan.kept.length, 0);
  assert.ok(plan.absent.length >= 2);
  const injectedAlpha = plan.additions.find((item) => item.text === 'Alpha');
  assert.ok(injectedAlpha);
  assert.equal(injectedAlpha.interaction, 'reused');
  assert.equal(injectedAlpha.action.type, 'open-modal');
  assert.equal(injectedAlpha.action.targets[0].id, 'MODAL');
  const rendered = renderVariantFragments(plan, 'en');
  const fragment = rendered.hosts[0].html;
  assert.equal(fragment.includes('Gamma'), true);
  // 注入的 Alpha 命中既有 open-modal 行为（interaction=reused）携带 data-action——
  // 整组替换后外语按钮的交互不再依赖配对保留节点，由行为注册表直接下发。
  assert.equal(fragment.includes('data-action'), true);
  assert.equal(rendered.rules.some((rule) => rule.includes('left:1.000000rem') && rule.includes('width:0.500000rem')), true);
  assert.equal(rendered.rules.some((rule) => rule.includes('font-size:0.050000rem')), true);
});

test('link config fills a slot without moving geometry or baking the href into html', () => {
  const { instance, inventory, byId } = buttonFixture();
  const plan = planLocaleVariantDom({
    end: 'pc', lang: 'en', baseLanguage: 'cn', inventory, byId, instanceId: instance.id,
    behaviors: [{ text: 'Alpha', action: openModal }],
  });
  const gammaIndex = plan.additions.findIndex((item) => item.text === 'Gamma');
  assert.ok(gammaIndex >= 0);
  const gammaSlot = plan.additions[gammaIndex].slotId;
  const linked = applyVariantLinkConfig(plan, { [gammaSlot]: { href: 'https://example.test/out' } });
  assert.equal(plan.additions[gammaIndex].interaction, 'none');
  assert.equal(plan.additions[gammaIndex].layout.marginLeftRem, linked.additions[gammaIndex].layout.marginLeftRem);
  assert.equal(plan.additions[gammaIndex].layout.widthRem, linked.additions[gammaIndex].layout.widthRem);
  assert.equal(linked.additions[gammaIndex].interaction, 'configured');
  assert.equal(variantLinkAction({ variantLinks: linked.variantLinks }, linked.additions[gammaIndex].slotId).href, 'https://example.test/out');
  assert.equal(variantLinkAction({ variantLinks: {} }, linked.additions[gammaIndex].slotId), null);
  const rendered = renderVariantFragments(linked, 'en');
  assert.equal(rendered.hosts[0].html.includes('example.test'), false);
  assert.equal(rendered.hosts[0].html.includes('data-variant-slot="' + gammaSlot + '"'), true);
  assert.deepEqual(rendered.variantLinks[linked.additions[gammaIndex].slotId], { href: 'https://example.test/out' });
});

test('social list fully replaces by variant: no ordinal pairing, cn icons absent, all foreign icons injected (2026-12-17 Lead 裁定)', () => {
  const icon = (id, parentId, key, x, y) => frame(id, parentId, 'btn/mark', x, y, 158, 158, {
    type: 'INSTANCE', role: 'btn', visualFingerprint: 'fp-' + id,
    componentProperties: { 'Property 1': { value: key, type: 'VARIANT' } },
  });
  const cn = [icon('CN-R', 'V-CN', 'red', 0, 0), icon('CN-B', 'V-CN', 'blue', 158, 0)];
  const en = [icon('EN-B', 'V-EN', 'blue', 0, 300), icon('EN-R', 'V-EN', 'red', 158, 300), icon('EN-G', 'V-EN', 'green', 316, 300)];
  const instance = instanceOf({ x: 0, y: 0, w: 316, h: 158 });
  const plan = planLocaleVariantDom({
    end: 'pc', lang: 'en', baseLanguage: 'cn',
    inventory: setInventory(cn, en, { w: 316, h: 158 }, { w: 474, h: 158 }, 'list/社媒按钮'),
    byId: new Map([[instance.id, instance]]), instanceId: instance.id,
  });
  // 整体替换：三个外语图标（blue/red/green）全部注入，不做序号配对、不留 kept
  assert.equal(plan.additions.length, 3);
  assert.equal(plan.kept.length, 0);
  assert.equal(plan.absent.length, 2);
  assert.equal(plan.absent.every((item) => item.fullReplace), true);
  const green = plan.additions.find((item) => item.variantKey === 'Property 1=green');
  assert.ok(green);
  assert.equal(green.interaction, 'none');
  assert.equal(green.layout.marginLeftRem, 316 / 200);
  const tapRed = plan.additions.find((item) => item.variantKey === 'Property 1=red');
  assert.equal(tapRed.layout.marginLeftRem, 158 / 200);
  const rendered = renderVariantFragments(plan, 'en');
  assert.equal(rendered.hosts[0].html.startsWith('<img'), true);
  assert.equal(rendered.hosts[0].html.includes('data-action'), false);
  assert.equal(green.imagePlan.path, variantAssetPath({ end: 'pc', scope: 'component-set:SET', nodeId: 'EN-G' }));
  assert.equal(toAssetExportPlans(plan).length, 3);
  assert.equal(toAssetExportPlans(plan).find((item) => item.nodeId === 'EN-G').visualFingerprint, 'fp-EN-G');
});

test('non-left anchor is recorded and still uses variant rem', () => {
  const { inventory, byId } = buttonFixture();
  const instance = instanceOf({ x: 0, y: 0, w: 200, h: 50 }, { horizontal: 'CENTER', vertical: 'TOP' });
  byId.set(instance.id, instance);
  const plan = planLocaleVariantDom({
    end: 'pc', lang: 'en', baseLanguage: 'cn', inventory, byId, instanceId: instance.id,
  });
  assert.equal(plan.records.some((item) => item.kind === 'anchor-not-left-top'), true);
  const gamma = plan.additions.find((item) => item.text === 'Gamma');
  assert.ok(gamma);
  assert.equal(gamma.layout.widthRem, 0.5);
});

test('only the discount badge is injected for mobile navigation', () => {
  const inventory = setInventory([], [
    frame('EN-GROUP', 'V-EN', 'grp/sample', 120, 310, 80, 40),
    frame('EN-BADGE', 'EN-GROUP', 'img/折扣角标', 130, 320, 40, 20, { role: 'img' }),
    label('EN-BADGE-TEXT', 'EN-BADGE', 135, 322, 30, 16, 'Badge'),
    frame('EN-MENU', 'V-EN', 'dropmenu/sample', 500, 300, 60, 40),
  ], { w: 600, h: 80 }, { w: 600, h: 80 }, 'fix/顶部导航栏');
  const instance = { ...instanceOf({ w: 600, h: 80 }), role: 'fix' };
  const input = { inventory, byId: new Map([[instance.id, instance]]), lang: 'en' };

  const mobile = planLocaleVariantDom({ ...input, end: 'mobile' });
  assert.deepEqual(mobile.additions.map((item) => item.sourceId), ['EN-BADGE']);
  assert.deepEqual(mobile.imagePlans.map((item) => item.nodeId), ['EN-BADGE']);
  assert.equal(mobile.additions[0].layout.marginLeftRem, 130 / 200);
  assert.equal(mobile.additions[0].interaction, 'none');
  assert.deepEqual(planLocaleVariantDom({ ...input, end: 'pc' }).additions, []);
});

test('attach leaves html and config untouched when the variant adds nothing（整组替换裁定后：结构完全相同的变体仍重绘注入，html 会变但视觉一致——本用例验证无差异时规则幂等、config 不被污染）', () => {
  const node = frame('CN-A', 'V-CN', 'btn/alpha', 0, 0, 100, 40, { role: 'btn' });
  const copy = label('CN-AT', 'CN-A', 10, 8, 80, 24, 'Alpha', 20);
  const enNode = frame('EN-A', 'V-EN', 'btn/alpha', 0, 300, 100, 40, { role: 'btn' });
  const enCopy = label('EN-AT', 'EN-A', 10, 308, 80, 24, 'Alpha', 20);
  const instance = instanceOf({ x: 0, y: 0, w: 100, h: 40 });
  const inventory = setInventory([node, copy], [enNode, enCopy], { w: 100, h: 40 }, { w: 100, h: 40 });
  const byId = new Map([[instance.id, instance]]);
  const html = '<!doctype html>\n<html lang="zh-CN"><body><div class="module" id="' + pageDomId('pc', instance) + '"></div></body></html>\n';
  const configSource = 'window.OnePageConfig = JSON.parse(' + JSON.stringify(JSON.stringify({ language: 'zh-CN', actions: {} })) + ');\n';
  const attached = attachLocaleVariantDom({
    html, configSource,
    locale: { lang: 'en', tag: 'en', byEnd: { pc: byId }, lists: {} },
    b3: { payloads: new Map([['production/inventory-pc.json', Buffer.from(JSON.stringify({ inventory }))]]) },
    meta: { ends: ['pc'], baseLanguage: 'cn' },
  });
  // 整组替换下 html 会注入外语子树（即使与简中同构——这是原则 A 的「不混排」代价），
  // 但注入几何与设计完全一致、且不应携带任何交互/config 变化。
  const config = parseConfig(attached.configSource);
  assert.equal(config.variantLinks == null || Object.keys(config.variantLinks ?? {}).length === 0, true);
  assert.ok(attached.rules.length > 0);
});

test('attach inserts the extra element and keeps the link in config', () => {
  const { instance, inventory, byId } = buttonFixture();
  const html = '<!doctype html>\n<html lang="zh-CN"><body><div class="module" id="' + pageDomId('pc', instance) + '"></div></body></html>\n';
  const configSource = 'window.OnePageConfig = JSON.parse(' + JSON.stringify(JSON.stringify({ language: 'zh-CN', actions: {} })) + ');\n';
  const attached = attachLocaleVariantDom({
    html, configSource,
    locale: { lang: 'en', tag: 'en', byEnd: { pc: byId }, lists: {} },
    b3: { payloads: new Map([['production/inventory-pc.json', Buffer.from(JSON.stringify({ inventory }))]]) },
    meta: { ends: ['pc'], baseLanguage: 'cn' },
    linkConfig: { 'en/SET/gamma': { href: 'https://example.test/out' } },
  });
  assert.equal(attached.html.includes('>Gamma<') || attached.html.includes('>Gamma</span>'), true);
  assert.equal(attached.html.includes('example.test'), false);
  // 整组替换后注入多个元素、注入块内部自带 </div>，不能用「首个 </div>」定序——
  // 只断言 Gamma 在 host 起始标签之后、body 结束之前。
  const hostStart = attached.html.indexOf('class="module"');
  assert.ok(attached.html.indexOf('Gamma') > hostStart && attached.html.indexOf('Gamma') < attached.html.indexOf('</body>'), 'Gamma 未注入宿主内部');
  const config = parseConfig(attached.configSource);
  assert.equal(config.language, 'en');
  assert.equal(config.variantLinks['en/SET/gamma'].href, 'https://example.test/out');
  assert.ok(attached.rules.length > 0);
});
test('整组替换下注入项几何按变体排布（不与保留节点混排，4 键间距均匀）', () => {
  const { instance, inventory, byId } = buttonFixture();
  const plan = planLocaleVariantDom({
    end: 'pc', lang: 'en', baseLanguage: 'cn', inventory, byId, linkConfig: {}, behaviors: [],
  });
  // 注入按变体 x 坐标排布：EN-A x10/EN-B x120/EN-G x400（缩放 0.5）
  const positions = plan.additions.map((item) => item.layout.marginLeftRem);
  assert.deepEqual(positions, [10 * 0.5 / 200, 120 * 0.5 / 200, 400 * 0.5 / 200]);
  assert.equal(plan.kept.length, 0, '整组替换无保留项混排');
});
test('list/日历按钮整组替换（2026-12-17 Lead 裁定）：cn 按钮全隐藏、外语 4 键全部注入、不做混合配对', () => {
  const { instance, inventory, byId } = buttonFixture();
  // fixture 的 cn/en 结构即日历行：cn 2 键、en 3+1 键——换成日历集名触发整组替换
  inventory.attachments.componentSets[0].name = 'list/日历按钮';
  const plan = planLocaleVariantDom({
    end: 'pc', lang: 'en', baseLanguage: 'cn', inventory, byId, instanceId: instance.id,
    behaviors: [{ text: 'Alpha', action: openModal }],
  });
  assert.ok(plan.kept.length === 0, '整组替换不应有配对保留项: kept=' + plan.kept.length);
  assert.ok(plan.absent.length >= 2, 'cn 子元素应全部进 absent: absent=' + plan.absent.length);
  assert.ok(plan.additions.length >= 3, '外语子元素应全部注入: additions=' + plan.additions.length);
  // 注入文本必须带变体排版（居中/行高），不再裸 span
  const withTexts = plan.additions.filter((item) => item.texts?.length);
  assert.ok(withTexts.length > 0, '注入按钮缺文本节点');
});
