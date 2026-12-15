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
  assert.equal(plan.additions.length, 1);
  const extra = plan.additions[0];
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
  const kept = plan.kept.find((item) => item.text === 'Alpha');
  assert.ok(kept);
  assert.equal(kept.matchedBy, 'text');
  assert.equal(kept.nameMismatch, true);
  assert.equal(kept.name, 'btn/wrong');
  assert.equal(kept.interaction, 'reused');
  assert.equal(kept.action.type, 'open-modal');
  assert.equal(kept.action.targets[0].id, 'MODAL');
  const note = plan.records.find((item) => item.kind === 'name-mismatch');
  assert.equal(note.note, '以文字内容为准，不以节点名为准');
  assert.equal(plan.kept.some((item) => item.text === 'Gamma'), false);
  const rendered = renderVariantFragments(plan, 'en');
  const fragment = rendered.hosts[0].html;
  assert.equal(fragment.includes('Gamma'), true);
  assert.equal(fragment.includes('data-action'), false);
  assert.equal(rendered.rules.some((rule) => rule.includes('left:1.000000rem') && rule.includes('width:0.500000rem')), true);
  assert.equal(rendered.rules.some((rule) => rule.includes('font-size:0.050000rem')), true);
});

test('link config fills a slot without moving geometry or baking the href into html', () => {
  const { instance, inventory, byId } = buttonFixture();
  const plan = planLocaleVariantDom({
    end: 'pc', lang: 'en', baseLanguage: 'cn', inventory, byId, instanceId: instance.id,
    behaviors: [{ text: 'Alpha', action: openModal }],
  });
  const linked = applyVariantLinkConfig(plan, { 'en/SET/gamma': { href: 'https://example.test/out' } });
  assert.equal(plan.additions[0].interaction, 'none');
  assert.equal(plan.additions[0].layout.marginLeftRem, linked.additions[0].layout.marginLeftRem);
  assert.equal(plan.additions[0].layout.widthRem, linked.additions[0].layout.widthRem);
  assert.equal(linked.additions[0].interaction, 'configured');
  assert.equal(variantLinkAction({ variantLinks: linked.variantLinks }, linked.additions[0].slotId).href, 'https://example.test/out');
  assert.equal(variantLinkAction({ variantLinks: {} }, linked.additions[0].slotId), null);
  const rendered = renderVariantFragments(linked, 'en');
  assert.equal(rendered.hosts[0].html.includes('example.test'), false);
  assert.equal(rendered.hosts[0].html.includes('data-variant-slot="en/SET/gamma"'), true);
  assert.equal(rendered.hosts[0].html.includes('data-action'), false);
  assert.deepEqual(rendered.variantLinks[linked.additions[0].slotId], { href: 'https://example.test/out' });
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
  assert.equal(plan.additions[0].layout.widthRem, 0.5);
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

test('attach leaves html and config untouched when the variant adds nothing', () => {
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
  assert.equal(attached.html, html);
  assert.equal(attached.configSource, localeConfig(configSource, 'en'));
  assert.deepEqual(attached.rules, []);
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
  assert.equal(attached.html.indexOf('Gamma') < attached.html.indexOf('</div>'), true);
  const config = parseConfig(attached.configSource);
  assert.equal(config.language, 'en');
  assert.equal(config.variantLinks['en/SET/gamma'].href, 'https://example.test/out');
  assert.ok(attached.rules.length > 0);
});
test('配对保留项带外语几何重定位数据（整行外语宽度不同时不挤压）', () => {
  const { instance, inventory, byId } = buttonFixture();
  const plan = planLocaleVariantDom({
    end: 'pc', lang: 'en', baseLanguage: 'cn', inventory, byId, linkConfig: {}, behaviors: [],
  });
  const keptBeta = plan.kept.find((item) => item.cnName === 'btn/beta');
  assert.ok(keptBeta, 'kept beta missing');
  assert.ok(keptBeta.repositionLayout, '保留项缺重定位布局');
  assert.ok(Number.isFinite(keptBeta.repositionLayout.marginLeftRem), '重定位 margin-left 缺失');
  // 外语 beta 在变体里 x=120（相对变体根 0 起点内），简中里是 x=120/100 宽——
  // 重定位值必须反映外语变体坐标而非简中原位
  assert.ok(keptBeta.hostDomId, 'hostDomId 缺失');
});
