import assert from 'node:assert/strict';
import test from 'node:test';
import { deriveObligations, obligationCards } from '../src/obligations.mjs';
import { inspectC2Contract } from '../src/c2-contract.mjs';
import { analyzeTabSwitch, resolveTabControl } from '../src/tab-switch-binding.mjs';

const scope = { scopeVersion: 'a'.repeat(64), fileVersion: '123', languages: ['cn'] };
const ref = (id, sc = 'page') => ({ id, scope: sc });
const relation = (kind, from, to, status = 'determined') => ({ kind, from, to, status });

/**
 * 真稿同构的最小化 fixture：
 *   switch/模块切换（host）是组件集 panelSet 的实例，三个面板变体 prop值=国服/国际服/亚服；
 *   每个面板变体内嵌一个 tab/ 页签条实例，prop 值与面板变体值同值；
 *   页签条组件集 tabSet 的每个变体里有 btn/国服 btn/国际服 btn/亚服 三颗按钮。
 * 面板变体内按钮的展平 id 形如 I<内嵌tab实例>;<叶子id>，与 inventory 展平规则一致。
 */
function tabSwitchFixture({ embedded = true, mismatch = false, duplicateValue = false, values = ['国服', '国际服', '亚服'] } = {}) {
  const PANEL_SET = 'pset', TAB_SET = 'tset';
  const pScope = 'component-set:' + PANEL_SET, tScope = 'component-set:' + TAB_SET;
  const leafBtns = {};
  const tVariants = values.map((value, vi) => {
    const vid = 'tv' + vi;
    const nodes = values.map((name, bi) => {
      const id = 'leaf' + vi + '-' + name;
      leafBtns[name] = leafBtns[name] ?? id; // 记录第一套叶子 id 作为 canonical leaf
      return { id, scope: tScope, parentId: vid, ancestorIds: [TAB_SET, vid], role: 'btn', name: 'btn/' + name, label: name, type: 'FRAME', status: 'determined' };
    });
    return { id: vid, name: 'prop=' + value, nodes };
  });
  const panels = values.map((value, pi) => {
    const pid = 'pv' + pi;
    const tabInstanceId = 'tabinst' + pi;
    // 展平按钮：I<tabInstanceId>;<canonicalLeafId>
    const flatBtns = values.map((name, bi) => ({
      id: 'I' + tabInstanceId + ';' + (tVariants[pi].nodes[bi].id),
      scope: pScope, parentId: tabInstanceId, ancestorIds: [PANEL_SET, pid, tabInstanceId],
      role: 'btn', name: 'btn/' + name, label: name, type: 'FRAME', status: 'determined',
    }));
    const tabInstance = embedded ? [{
      id: tabInstanceId, scope: pScope, parentId: pid, ancestorIds: [PANEL_SET, pid], role: 'tab', name: 'tab/切换按钮', type: 'INSTANCE', status: 'determined',
      componentProperties: { prop: { value: mismatch && pi === 1 ? '错乱值' : value, type: 'VARIANT', boundVariables: {} } },
    }] : [];
    const ownNodes = values.map((name, bi) => ({ id: 'invariant-' + pi + '-' + bi, scope: pScope, parentId: pid, ancestorIds: [PANEL_SET, pid], role: 'copy', text: { characters: value }, type: 'TEXT', status: 'determined' }));
    const root = { id: pid, scope: pScope, type: 'COMPONENT', name: 'Property 1=' + value, parentId: PANEL_SET, ancestorIds: [PANEL_SET], status: 'unknown' };
    return { id: pid, name: 'Property 1=' + value, nodes: [root, ...ownNodes, ...tabInstance, ...flatBtns] };
  });
  if (duplicateValue) panels[2] = { ...panels[2], name: 'Property 1=' + values[0] };

  const panelSetNodes = panels.flatMap((p) => p.nodes);
  const host = { id: 'host', scope: 'page', role: 'switch', name: 'switch/模块切换', status: 'determined', type: 'INSTANCE', parentId: 'sec1', ancestorIds: ['sec1'],
    pagination: { kind: 'panels', panels: panels.map((p) => ({ id: p.id, scope: pScope })) } };
  const section = { id: 'sec1', scope: 'page', role: 'sec', name: 'sec/1-首页', label: '1', status: 'determined', type: 'FRAME' };
  const flattenedTab = { id: 'Ihost;tabinst0', scope: 'page', role: 'tab', name: 'tab/切换按钮', status: 'determined', type: 'INSTANCE', parentId: 'host', ancestorIds: ['sec1', 'host'] };
  const flatPageBtns = values.map((name, bi) => ({
    id: 'Ihost;tabinst0;' + tVariants[0].nodes[bi].id, scope: 'page', parentId: 'Ihost;tabinst0', ancestorIds: ['sec1', 'host', 'Ihost;tabinst0'],
    role: 'btn', name: 'btn/' + name, label: name, type: 'FRAME', status: 'determined',
    implicitClick: { kind: 'tab-item', tab: ref('Ihost;tabinst0'), switch: ref('host') },
  }));
  const inventory = {
    nodes: [section, host, flattenedTab, ...flatPageBtns],
    relations: [
      relation('tab', ref('Ihost;tabinst0'), ref('host'), 'determined'),
      relation('instance-uses-variant', ref('host'), { id: 'pv0', scope: pScope, componentSetId: PANEL_SET }),
      relation('instance-uses-variant', ref('Ihost;tabinst0'), { id: 'tv0', scope: tScope, componentSetId: TAB_SET }),
      ...(embedded ? values.map((_, pi) => relation('instance-uses-variant', { id: 'tabinst' + pi, scope: pScope }, { id: 'tv' + pi, scope: tScope, componentSetId: TAB_SET })) : []),
      relation('component-set-has-variant', ref(PANEL_SET, pScope), ref('pv0', pScope)),
      relation('component-set-has-variant', ref(PANEL_SET, pScope), ref('pv1', pScope)),
      relation('component-set-has-variant', ref(PANEL_SET, pScope), ref('pv2', pScope)),
    ],
    attachments: {
      componentSets: [
        { id: PANEL_SET, nodes: panelSetNodes, variants: panels.map((p) => ({ id: p.id, name: p.name, nodes: p.nodes })), componentPropertyDefinitions: { 'Property 1': { type: 'VARIANT', variantOptions: values } } },
        { id: TAB_SET, nodes: tVariants.flatMap((v) => v.nodes), variants: tVariants, componentPropertyDefinitions: { prop: { type: 'VARIANT', variantOptions: values } } },
      ],
    },
  };
  return { inventory, panels, values, pScope };
}

const derive = (inventory) => deriveObligations({ scope, inventories: { pc: inventory }, config: {} });

test('tab-item 义务：按钮对象名等于 switch 变体属性值即目标面板，不问人', () => {
  const { inventory, panels, values } = tabSwitchFixture();
  const result = derive(inventory);
  const rows = result.obligations.filter((row) => row.kind === 'variant-action' && row.evidence.tabBinding);
  assert.ok(rows.length >= values.length * panels.length, '每个面板变体内的每颗页签按钮都应产生一行');
  assert.ok(rows.every((row) => row.status === 'determined'), '全部应直接 determined，不出卡');
  for (const row of rows) {
    const action = row.contract.action;
    assert.equal(action.type, 'switch-tab');
    assert.equal(action.owner.id, 'host');
    assert.equal(action.source, 'component-set:variant-state');
    const expected = panels.find((p) => p.name.endsWith('=' + row.evidence.tabBinding.buttonName));
    assert.equal(action.panel.id, expected.id, `按钮「${row.evidence.tabBinding.buttonName}」应切到对应变体面板`);
  }
  assert.ok(rows.every((row) => row.evidence.tabBinding.consistency.every((c) => c.ok)), '一致性校验全过');
  assert.equal(obligationCards(result).filter((card) => card.object === 'variant-action').length, 0);
});

/** 把 fixture 全部作用域（页实例 / 组件集平铺 / 变体内叶子）的按钮统一重命名，构造零命中。 */
const renameFixtureButtons = (fixtureInventory, name) => {
  for (const node of fixtureInventory.nodes) if (node.role === 'btn') { node.name = 'btn/' + name; node.label = name; }
  for (const set of fixtureInventory.attachments.componentSets) {
    for (const node of set.nodes ?? []) if (node.role === 'btn') { node.name = 'btn/' + name; node.label = name; }
    for (const variant of set.variants ?? []) for (const node of variant.nodes ?? []) if (node.role === 'btn') { node.name = 'btn/' + name; node.label = name; }
  }
  return fixtureInventory;
};

/** 零命中 / 多重命中 / 不一致反例的三条直接断言（issue #221）：
 *  1) 不生成合同：行的 contract 为空，且没有任何 switch-tab 合同；
 *  2) 仍出卡：走真实出卡路径 obligationCards()，variant-action 卡实际出现在问题卡里；
 *  3) 卡面或诊断文本写明原因：卡 evidence.tabBinding 带 code/reason，且结构分析诊断消息
 *     用中文写明（零命中 / 多重命中 / 不一致）。 */
const assertTabMismatchFallback = ({ inventory, cardReason, diagnosisRegex, rowFilter }) => {
  const result = derive(inventory);
  const rows = result.obligations.filter((row) => row.kind === 'variant-action' && row.evidence.tabBinding && rowFilter(row));
  assert.ok(rows.length > 0, 'fixture 应产生该形态的 variant-action 行');
  // (1) 不生成合同
  assert.ok(rows.every((row) => row.status === 'needs_b2'), '全部行照旧 needs_b2');
  assert.ok(rows.every((row) => row.contract == null), '不生成合同：行的 contract 为空');
  assert.ok(rows.every((row) => row.contract?.action?.type !== 'switch-tab'), '不生成合同：没有 switch-tab 合同');
  // (2) 仍出卡：走真实出卡路径 obligationCards，卡实际出现在问题卡里
  const cards = obligationCards(result).filter((card) => card.object === 'variant-action');
  assert.ok(cards.length > 0, '仍出卡：obligationCards 里有 variant-action 问题卡');
  const rowIds = new Set(rows.map((row) => row.id));
  assert.ok(cards.some((card) => rowIds.has(card.obligationId)), '出的卡就是这批 mismatch 义务行的卡');
  // (3) 卡面或诊断文本写明原因
  const matchingCards = cards.filter((card) => rowIds.has(card.obligationId));
  assert.ok(matchingCards.every((card) => card.evidence.tabBinding.code === 'TAB_VARIANT_MISMATCH'
    && card.evidence.tabBinding.reason === cardReason), `卡面写明原因（${cardReason}）`);
  const host = inventory.nodes.find((node) => node.id === 'host');
  const analysis = analyzeTabSwitch(inventory, host, ref('Ihost;tabinst0'));
  assert.ok(analysis.diagnosis.some((row) => row.code === 'TAB_VARIANT_MISMATCH'
    && diagnosisRegex.test(row.message ?? '')), `诊断文本写明原因（${diagnosisRegex}）`);
  return { rows, cards, analysis };
};

test('零命中直接断言：变体属性值与按钮对象名对不上 → 不生成合同、仍出卡、卡与诊断写明零命中', () => {
  const zero = tabSwitchFixture();
  renameFixtureButtons(zero.inventory, '其他');
  assertTabMismatchFallback({
    inventory: zero.inventory,
    cardReason: 'no-variant-match',
    diagnosisRegex: /零命中/,
    rowFilter: (row) => row.evidence.tabBinding.buttonName === '其他',
  });
});

test('多重命中直接断言：一名命中多个变体 → 不生成合同、仍出卡、卡与诊断写明多重命中', () => {
  const dup = tabSwitchFixture({ duplicateValue: true });
  assertTabMismatchFallback({
    inventory: dup.inventory,
    cardReason: 'multiple-variant-matches',
    diagnosisRegex: /多重命中/,
    rowFilter: (row) => row.evidence.tabBinding.buttonName === dup.values[0],
  });
});

test('不一致直接断言：内嵌页签条变体值与面板变体值不一致 → 不生成合同、仍出卡、卡与诊断写明不一致', () => {
  const bad = tabSwitchFixture({ mismatch: true });
  // mismatch fixture 把 pv1（面板值「国际服」）内嵌页签条变体值改成「错乱值」，
  // 只有 pv1 里的按钮行按 consistency-failed 处理；pv0/pv2 的行不受影响。
  assertTabMismatchFallback({
    inventory: bad.inventory,
    cardReason: 'consistency-failed',
    diagnosisRegex: /不一致/,
    rowFilter: (row) => row.evidence.tabBinding.buttonName === '国际服' && row.evidence.tabBinding.reason === 'consistency-failed',
  });
});

test('反例：按钮对象名零命中 / 多重命中 / 页签条变体值不一致，照旧出卡并写明原因', () => {
  // 多重命中：两个面板变体同值
  const dup = tabSwitchFixture({ duplicateValue: true });
  const dupRows = derive(dup.inventory).obligations.filter((row) => row.kind === 'variant-action'
    && row.evidence.tabBinding && row.evidence.tabBinding.buttonName === dup.values[0]);
  assert.ok(dupRows.length > 0);
  assert.ok(dupRows.every((row) => row.status === 'needs_b2' && row.evidence.tabBinding.reason === 'multiple-variant-matches'), '多重命中不生成合同');
  // 零命中：变体值集合里没有按钮名
  const miss = tabSwitchFixture({ values: ['甲', '乙', '丙'] });
  // fixture 按钮名随 values 走，构造真正的零命中：按钮名与变体值完全不同
  const zero = tabSwitchFixture({ values: ['国服', '国际服', '亚服'] });
  for (const node of zero.inventory.nodes) if (node.role === 'btn') { node.name = 'btn/其他'; node.label = '其他'; }
  for (const set of zero.inventory.attachments.componentSets) for (const node of set.nodes ?? []) if (node.role === 'btn') { node.name = 'btn/其他'; node.label = '其他'; }
  for (const variant of zero.inventory.attachments.componentSets[1].variants) for (const node of variant.nodes ?? []) if (node.role === 'btn') { node.name = 'btn/其他'; node.label = '其他'; }
  const zeroRows = derive(zero.inventory).obligations.filter((row) => row.kind === 'variant-action' && row.evidence.tabBinding);
  assert.ok(zeroRows.length > 0);
  assert.ok(zeroRows.every((row) => row.status === 'needs_b2' && row.evidence.tabBinding.reason === 'no-variant-match'), '零命中不生成合同');
  // 一致性校验失败：内嵌页签条变体值与面板变体值不一致
  const bad = tabSwitchFixture({ mismatch: true });
  const badRows = derive(bad.inventory).obligations.filter((row) => row.kind === 'variant-action' && row.evidence.tabBinding);
  assert.ok(badRows.length > 0);
  assert.ok(badRows.every((row) => row.status === 'needs_b2' && row.evidence.tabBinding.reason === 'consistency-failed'), '不一致不生成合同');
  assert.ok(badRows.every((row) => row.evidence.tabBinding.code === 'TAB_VARIANT_MISMATCH'), '诊断码写明 TAB_VARIANT_MISMATCH');
  const cards = obligationCards(derive(bad.inventory)).filter((card) => card.object === 'variant-action');
  assert.ok(cards.length > 0, '照旧出卡');
});

test('反例：switch 组件集没有 tab/ 页签条（有视频/空状态类数据状态变体），不进 tab 对应、不报 TAB_VARIANT_MISMATCH、不生成合同', () => {
  const { inventory } = tabSwitchFixture({ embedded: false, values: ['有视频', '空状态'] });
  const host = inventory.nodes.find((node) => node.id === 'host');
  const analysis = analyzeTabSwitch(inventory, host, null);
  assert.equal(analysis.hasEmbeddedTab, false);
  assert.equal(analysis.derivable, false);
  assert.equal(analysis.diagnosis.length, 0, '无 tab/ 页签条的 switch 不产生任何诊断');
  const rows = derive(inventory).obligations.filter((row) => row.kind === 'variant-action');
  assert.ok(rows.every((row) => row.contract?.action?.type !== 'switch-tab'), '不生成 tab 合同');
  assert.ok(rows.every((row) => row.evidence?.tabBinding?.code !== 'TAB_VARIANT_MISMATCH'), '不报 TAB_VARIANT_MISMATCH');
});

test('C2 缩窄：面板对应可由变体推出且一致性校验通过的 tab 组不再发 tab-panel 卡；来源固定值', async () => {
  const { inventory } = tabSwitchFixture();
  const res = inspectC2Contract({ pc: inventory }, undefined, { scopeVersion: scope.scopeVersion, fileVersion: scope.fileVersion, baseLanguage: 'cn' });
  assert.equal(res.questions.filter((q) => q.type === 'tab-panel').length, 0);
  assert.equal(res.faults.length, 0);
  // 一致性校验失败的组：三件事同时成立——没有合同、卡还在、TAB_VARIANT_MISMATCH 诊断存在（含期望/实际值）
  const bad = tabSwitchFixture({ mismatch: true });
  const badRes = inspectC2Contract({ pc: bad.inventory }, undefined, { scopeVersion: scope.scopeVersion, fileVersion: scope.fileVersion, baseLanguage: 'cn' });
  const cards = badRes.questions.filter((q) => q.type === 'tab-panel');
  assert.ok(cards.length > 0, '不一致的组照旧出卡');
  // tabs 里没有这一组的合同（tabs 只收录合法声明，一致性失败组不自动免卡）
  assert.ok(!badRes.tabs.some((row) => row.tabId === 'Ihost;tabinst0'), 'tabs 里没有这一组的合同');
  const mismatchFault = badRes.faults.find((fault) => fault.diagnostic === 'TAB_VARIANT_MISMATCH'
    || String(fault.message ?? '').includes('TAB_VARIANT_MISMATCH'));
  assert.ok(mismatchFault, 'faults 里必须有 TAB_VARIANT_MISMATCH 诊断');
  assert.ok(/期望「国际服」/.test(mismatchFault.message) && /实际「错乱值」/.test(mismatchFault.message),
    '诊断消息带预期值与实际值');
  // 最终编译路径不会拿推断结果兜底：没有合同也没有声明时按 H29 fail-visible，
  // 不会静默按名字匹配把不一致的组拼出来。
  const { resolveTabBindings } = await import('../src/c-page-render.mjs');
  assert.throws(() => resolveTabBindings({ pc: bad.inventory }, [], 'cn', null), /H29/, '不一致的组编译路径 fail-visible，不兜底');
});

test('C2 按钮零命中/多重命中时保留 tab-panel 卡并输出诊断', () => {
  // 多重命中
  const dup = tabSwitchFixture({ duplicateValue: true });
  const dupRes = inspectC2Contract({ pc: dup.inventory }, undefined, { scopeVersion: scope.scopeVersion, fileVersion: scope.fileVersion, baseLanguage: 'cn' });
  assert.ok(dupRes.questions.some((q) => q.type === 'tab-panel'), '多重命中保留发卡');
  assert.ok(dupRes.faults.some((fault) => /TAB_VARIANT_MISMATCH/.test(fault.message ?? '')), '多重命中输出诊断');
  // 零命中
  const zero = tabSwitchFixture();
  for (const node of zero.inventory.nodes) if (node.role === 'btn') { node.name = 'btn/其他'; node.label = '其他'; }
  for (const set of zero.inventory.attachments.componentSets) for (const node of set.nodes ?? []) if (node.role === 'btn') { node.name = 'btn/其他'; node.label = '其他'; }
  for (const variant of zero.inventory.attachments.componentSets[1].variants) for (const node of variant.nodes ?? []) if (node.role === 'btn') { node.name = 'btn/其他'; node.label = '其他'; }
  const zeroRes = inspectC2Contract({ pc: zero.inventory }, undefined, { scopeVersion: scope.scopeVersion, fileVersion: scope.fileVersion, baseLanguage: 'cn' });
  assert.ok(zeroRes.questions.some((q) => q.type === 'tab-panel'), '零命中保留发卡');
  assert.ok(zeroRes.faults.some((fault) => /TAB_VARIANT_MISMATCH/.test(fault.message ?? '')), '零命中输出诊断');
});

test('额外选中机制只认 ind/：普通图片不算，只有 ind/ 视为选中机制', () => {
  const buildRes = (inventory) => inspectC2Contract({ pc: inventory }, undefined, { scopeVersion: scope.scopeVersion, fileVersion: scope.fileVersion, baseLanguage: 'cn' });
  const noCard = (res) => !res.questions.some((q) => q.type === 'tab-panel');
  const cardWith = (res, id) => res.questions.some((q) => q.type === 'tab-panel' && (q.extraSelectionArtwork ?? []).includes(id));

  // 正例 (a)：页签条里展平的额外 ind/（叶子段不在组件集 canonical 集合）→ 出卡
  {
    const { inventory } = tabSwitchFixture();
    inventory.nodes.push({
      id: 'Ihost;tabinst0;sliding-ind', scope: 'page', parentId: 'Ihost;tabinst0', ancestorIds: ['sec1', 'host', 'Ihost;tabinst0'],
      role: 'ind', name: 'ind/滑动指示条', status: 'determined', type: 'FRAME', exportPolicy: 'png',
    });
    assert.ok(cardWith(buildRes(inventory), 'Ihost;tabinst0;sliding-ind'), '页签条内展平额外 ind/ 出卡');
  }

  // 正例 (b)：switch group 内与页签条同级的 ind/（不在面板、不在页签条）→ 出卡
  {
    const { inventory } = tabSwitchFixture();
    inventory.nodes.push({
      id: 'dots1', scope: 'page', parentId: 'host', ancestorIds: ['sec1', 'host'],
      role: 'ind', name: 'ind/页签圆点', status: 'determined', type: 'FRAME', exportPolicy: 'png',
    });
    assert.ok(cardWith(buildRes(inventory), 'dots1'), '同级 ind/ 出卡');
  }

  // 反例 1：tab 子树内放普通 img/（无导出策略）→ 不出卡；普通图片不算选中机制
  {
    const { inventory } = tabSwitchFixture();
    inventory.nodes.push({
      id: 'Ihost;tabinst0;img-deco', scope: 'page', parentId: 'Ihost;tabinst0', ancestorIds: ['sec1', 'host', 'Ihost;tabinst0'],
      role: 'img', name: 'img/装饰', status: 'determined', type: 'FRAME',
    });
    assert.ok(noCard(buildRes(inventory)), 'tab 子树内普通 img/ 不出卡');
  }

  // 反例 2：tab 子树内放普通导出图（img/ 带 exportPolicy）→ 不出卡；导出身份不等于选中机制
  {
    const { inventory } = tabSwitchFixture();
    inventory.nodes.push({
      id: 'Ihost;tabinst0;img-export', scope: 'page', parentId: 'Ihost;tabinst0', ancestorIds: ['sec1', 'host', 'Ihost;tabinst0'],
      role: 'img', name: 'img/底纹', status: 'determined', type: 'FRAME', exportPolicy: 'png',
    });
    assert.ok(noCard(buildRes(inventory)), 'tab 子树内普通导出图不出卡');
  }

  // 反例 3：ind/ 作为页签条组件集变体自带内容 → 不出卡（按决定 12 属变体烘焙）。
  // 叶子同时进变体 nodes、组件集平铺 nodes（canonical 叶子集合的来源），
  // 页面上还有可见的展平实例——实现必须靠 canonical 叶子排除才不把它误判成额外机制。
  {
    const { inventory } = tabSwitchFixture();
    const tabSet = inventory.attachments.componentSets[1];
    for (const variant of tabSet.variants) {
      const leaf = {
        id: `inbar-${variant.id}`, scope: `component-set:${tabSet.id}`, parentId: variant.id,
        ancestorIds: [tabSet.id, variant.id], role: 'ind', name: 'ind/选中点', status: 'determined', type: 'FRAME', exportPolicy: 'png',
      };
      variant.nodes.push(leaf);
      tabSet.nodes.push(leaf);
    }
    // 页面展平实例：visible、role ind、ancestorIds 含 tab.id，id 展平链，末段叶子 = canonical id
    inventory.nodes.push({
      id: 'Ihost;tabinst0;inbar-tv0', scope: 'page', parentId: 'Ihost;tabinst0',
      ancestorIds: ['sec1', 'host', 'Ihost;tabinst0'],
      role: 'ind', name: 'ind/选中点', status: 'determined', type: 'FRAME', exportPolicy: 'png',
    });
    assert.ok(noCard(buildRes(inventory)), 'ind/ 属变体自带内容不出卡');
  }
});

test('精确匹配：btn/国服按钮 对 国服 变体不生成合同，照旧出卡', () => {
  const { inventory } = tabSwitchFixture();
  for (const node of inventory.nodes) if (node.role === 'btn' && node.name === 'btn/国服') node.name = 'btn/国服按钮';
  for (const set of inventory.attachments.componentSets) for (const node of set.nodes ?? []) if (node.role === 'btn' && node.name === 'btn/国服') node.name = 'btn/国服按钮';
  for (const variant of inventory.attachments.componentSets[1].variants) for (const node of variant.nodes ?? []) if (node.role === 'btn' && node.name === 'btn/国服') node.name = 'btn/国服按钮';
  const rows = deriveObligations({ scope, inventories: { pc: inventory }, config: {} }).obligations
    .filter((row) => row.kind === 'variant-action' && row.evidence.tabBinding?.buttonName === '国服按钮');
  assert.ok(rows.length > 0);
  assert.ok(rows.every((row) => row.status === 'needs_b2' && row.evidence.tabBinding.reason === 'no-variant-match'),
    'btn/国服按钮 去前缀后是「国服按钮」，对「国服」变体精确不相等，不生成合同');
});

test('leaf id 相同但祖先不是 tab/ 的控件不生成合同', () => {
  const { inventory } = tabSwitchFixture();
  const host = inventory.nodes.find((node) => node.id === 'host');
  const analysis = analyzeTabSwitch(inventory, host, ref('Ihost;tabinst0'));
  // 同一 leafId，但展平前缀容器不是 tab（比如别的实例）：不生成合同
  const impostor = { id: 'Isomeother;leaf1-国服', label: '国服', name: 'btn/国服', ancestorIds: ['pset', 'pv1'] };
  const resolved = resolveTabControl(inventory, host, impostor, analysis);
  assert.equal(resolved.resolvable, false);
  assert.equal(resolved.reason, 'control-not-in-tab-bar');
});

test('TAB_CONTRACT_CONFLICT：推断与合同面板不一致时以合同为准、输出诊断、页面照常产出', async () => {
  const { resolveTabBindings } = await import('../src/c-page-render.mjs');
  const { inventory } = tabSwitchFixture();
  // 合同里 leaf0-国服 指向 pv1（错的；结构推断应为 pv0），模拟义务合同与结构推断冲突
  const obligations = {
    obligations: [{
      end: 'pc', kind: 'variant-action', status: 'determined',
      contract: { action: { type: 'switch-tab', panel: { id: 'pv1', scope: 'component-set:pset' }, owner: { id: 'host', scope: 'page' } } },
      evidence: { tabBinding: { leafId: 'leaf0-国服', buttonName: '国服' } },
      subject: { id: 'Itabinst0;leaf0-国服', scope: 'component-set:pset' },
    }],
  };
  const bindings = resolveTabBindings({ pc: inventory }, [], 'cn', obligations);
  // 页面照常产出：绑定存在，且用的是合同里的面板（pv1），不是推断的 pv0
  const binding = bindings.find((row) => row.tab.id === 'Ihost;tabinst0;leaf0-国服');
  assert.ok(binding, '合同绑定存在');
  assert.equal(binding.panel.id, 'pv1', '冲突时以合同为准');
  // 诊断能被下游读取
  const conflict = bindings.diagnostics.find((row) => row.code === 'TAB_CONTRACT_CONFLICT');
  assert.ok(conflict, 'TAB_CONTRACT_CONFLICT 诊断存在');
  assert.equal(conflict.inferredPanel, 'pv0');
  assert.equal(conflict.contractPanel, 'pv1');
});

test('合同与结构推断冲突（声明并存场景）：声明消费不重复报 H29，合同为准', async () => {
  const { resolveTabBindings } = await import('../src/c-page-render.mjs');
  const { inventory } = tabSwitchFixture();
  const declaration = { end: 'pc', tab: ref('Ihost;tabinst0'), switch: ref('host'), panel: ref('pv1', 'component-set:pset'), selection: 'none', source: 'component-set:variant-state' };
  // 合同（国服 → pv1）与结构推断（国服 → pv0）冲突：绑定按合同、诊断可见、声明不重复报 H29
  const obligations = {
    obligations: [{
      end: 'pc', kind: 'variant-action', status: 'determined',
      contract: { action: { type: 'switch-tab', panel: { id: 'pv1', scope: 'component-set:pset' }, owner: { id: 'host', scope: 'page' } } },
      evidence: { tabBinding: { leafId: 'leaf0-国服', buttonName: '国服' } },
      subject: { id: 'Itabinst0;leaf0-国服', scope: 'component-set:pset' },
    }],
  };
  // 合同与结构推断冲突（合同国服 → pv1，推断应为 pv0；声明并存但不参与定案）：
  // 不 throw、声明已消费不重复报 H29、绑定按合同出，诊断可见
  assert.doesNotThrow(() => {
    const bindings = resolveTabBindings({ pc: inventory }, [declaration], 'cn', obligations);
    const binding = bindings.find((row) => row.tab.id === 'Ihost;tabinst0;leaf0-国服');
    assert.equal(binding.panel.id, 'pv1', '声明与合同不一致时合同为准');
    assert.ok(bindings.diagnostics.some((row) => row.code === 'TAB_CONTRACT_CONFLICT'), '不一致有诊断');
  });
  // 一致时（声明面板在合同面板集合内、合同与推断也一致）：同样不 throw，诊断应为空
  const consistentDeclaration = { ...declaration, panel: ref('pv0', 'component-set:pset') };
  const consistent = {
    obligations: [{
      end: 'pc', kind: 'variant-action', status: 'determined',
      contract: { action: { type: 'switch-tab', panel: { id: 'pv0', scope: 'component-set:pset' }, owner: { id: 'host', scope: 'page' } } },
      evidence: { tabBinding: { leafId: 'leaf0-国服', buttonName: '国服' } },
      subject: { id: 'Itabinst0;leaf0-国服', scope: 'component-set:pset' },
    }],
  };
  assert.doesNotThrow(() => {
    const bindings = resolveTabBindings({ pc: inventory }, [consistentDeclaration], 'cn', consistent);
    assert.equal(bindings.diagnostics.filter((row) => row.code === 'TAB_CONTRACT_CONFLICT').length, 0, '一致时无冲突诊断');
  });
});

test('声明与合同直接不一致：合同优先、出诊断、声明已消费不重复报 H29', async () => {
  const { resolveTabBindings } = await import('../src/c-page-render.mjs');
  const { inventory } = tabSwitchFixture();
  // 合同与结构推断一致（国服 → pv0），但旧声明指向 pv2：声明与合同不一致
  const declaration = { end: 'pc', tab: ref('Ihost;tabinst0'), switch: ref('host'), panel: ref('pv2', 'component-set:pset'), selection: 'none', source: 'component-set:variant-state' };
  const obligations = {
    obligations: [{
      end: 'pc', kind: 'variant-action', status: 'determined',
      contract: { action: { type: 'switch-tab', panel: { id: 'pv0', scope: 'component-set:pset' }, owner: { id: 'host', scope: 'page' } } },
      evidence: { tabBinding: { leafId: 'leaf0-国服', buttonName: '国服' } },
      subject: { id: 'Itabinst0;leaf0-国服', scope: 'component-set:pset' },
    }],
  };
  assert.doesNotThrow(() => {
    const bindings = resolveTabBindings({ pc: inventory }, [declaration], 'cn', obligations);
    const binding = bindings.find((row) => row.tab.id === 'Ihost;tabinst0;leaf0-国服');
    assert.equal(binding.panel.id, 'pv0', '声明与合同不一致时按合同面板出绑定');
    const diag = bindings.diagnostics.find((row) => row.code === 'TAB_CONTRACT_CONFLICT' && row.declaredPanel === 'pv2');
    assert.ok(diag, '声明与合同不一致的诊断存在且带声明面板');
    assert.equal(diag.contractPanel, 'pv0');
  });
});

test('一一对应反例：同一页签条变体内两个按钮同名 / 某个面板没有按钮 → 不发合同、C2 保留卡', () => {
  // 同一变体内两个按钮同名
  const dup = tabSwitchFixture();
  const set = dup.inventory.attachments.componentSets[1];
  const extra = JSON.parse(JSON.stringify(set.variants[0].nodes.find((node) => node.role === 'btn')));
  extra.id = 'leaf5-国服'; extra.parentId = set.variants[0].id;
  extra.ancestorIds = [set.id, set.variants[0].id];
  set.variants[0].nodes.push(extra);
  set.nodes.push(extra);
  const dupHost = dup.inventory.nodes.find((node) => node.id === 'host');
  const dupAnalysis = analyzeTabSwitch(dup.inventory, dupHost, ref('Ihost;tabinst0'));
  assert.equal(dupAnalysis.derivable, false, '变体内重名不可推出');
  assert.ok(dupAnalysis.diagnosis.some((row) => row.reason === 'duplicate-button-name'), '写明重复原因');
  const dupRows = deriveObligations({ scope, inventories: { pc: dup.inventory }, config: {} }).obligations
    .filter((row) => row.kind === 'variant-action');
  assert.ok(dupRows.every((row) => row.status === 'needs_b2'), '重名时全部照旧出卡');

  // 某个面板没有按钮
  const missing = tabSwitchFixture();
  const mset = missing.inventory.attachments.componentSets[1];
  // 删掉「亚服」按钮（leaf0-亚服/leaf1-亚服/leaf2-亚服），面板 pv2 没按钮
  for (const variant of mset.variants) variant.nodes = variant.nodes.filter((node) => node.name !== 'btn/亚服');
  mset.nodes = mset.nodes.filter((node) => node.name !== 'btn/亚服');
  const missingHost = missing.inventory.nodes.find((node) => node.id === 'host');
  const mAnalysis = analyzeTabSwitch(missing.inventory, missingHost, ref('Ihost;tabinst0'));
  assert.equal(mAnalysis.derivable, false, '面板无按钮不可推出');
  assert.ok(mAnalysis.diagnosis.some((row) => row.reason === 'panel-without-button'), '写明覆盖不全原因');
  const mRes = inspectC2Contract({ pc: missing.inventory }, undefined, { scopeVersion: scope.scopeVersion, fileVersion: scope.fileVersion, baseLanguage: 'cn' });
  assert.ok(mRes.questions.some((q) => q.type === 'tab-panel'), '覆盖不全时 C2 保留发卡');
});

test('trace：义务合同合成的绑定纳入 trace.tabBindings，下游分页判定不把有合同的 switch 当普通分页', async () => {
  const { resolveTabBindings } = await import('../src/c-page-render.mjs');
  const { inventory } = tabSwitchFixture();
  const obligations = {
    obligations: [{
      end: 'pc', kind: 'variant-action', status: 'determined',
      contract: { action: { type: 'switch-tab', panel: { id: 'pv0', scope: 'component-set:pset' }, owner: { id: 'host', scope: 'page' } } },
      evidence: { tabBinding: { leafId: 'leaf0-国服', buttonName: '国服' } },
      subject: { id: 'Itabinst0;leaf0-国服', scope: 'component-set:pset' },
    }],
  };
  const bindings = resolveTabBindings({ pc: inventory }, [], 'cn', obligations);
  const contractBinding = bindings.find((row) => row.tab.id === 'Ihost;tabinst0;leaf0-国服');
  assert.ok(contractBinding, '合同合成绑定存在');
  assert.ok(!contractBinding.inferred, '合同合成绑定不标 inferred（buildPage 会把它纳入 trace.tabBindings）');
  assert.equal(contractBinding.source, 'component-set:variant-state');

  // 下游 requiredTouchPaging：meta.tabBindings 里有同 owner 的合同时，
  // switch 不被当普通分页要求 touch 样本。
  const { requiredTouchPaging } = await import('../src/c-check/pagination-audit.mjs');
  const meta = {
    nodes: [{ end: 'pc', domId: 'dom-host', nodeId: 'host', role: 'switch' }],
    tabBindings: [{ end: 'pc', switch: { id: 'host', scope: 'page' }, panel: { id: 'pv0', scope: 'component-set:pset' } }],
  };
  const config = { bindings: { 'dom-host': { pagination: { list: 'list1', perPage: 1, panels: ['p1', 'p2'] } } } };
  assert.deepEqual(requiredTouchPaging(meta, config, []), [], '有合同的 switch 不产出普通分页要求');
  // 反例：没有合同时同配置会产出要求（panels > 1），证明豁免确实由 tabBindings 提供
  const noContractMeta = { ...meta, tabBindings: [] };
  assert.ok(requiredTouchPaging(noContractMeta, config, []).length > 0, '没有合同时同样的分页配置会产出 touch 要求');
});
