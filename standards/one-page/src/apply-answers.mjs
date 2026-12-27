import { checkObligationAnswer, flattenedRef, isTestUrl } from './obligations.mjs';
import { langCodeOf } from '../../figma-naming/tool/src/onepage/language-selfnames.mjs';
import { StoppedError } from './stopped.mjs';
import { componentInputValid, sameC2Scope, tabSelectionValid } from './c2-contract.mjs';
import { suggestLinkKey, linkKeyStyle, linkKeysInInventories, nodeById, ancestorsOf, clickNodes } from './inventory-walk.mjs';
import { allNodesOf } from '../../figma-naming/tool/src/inventory.mjs';
import { basename } from 'node:path';
import { assignLibraryFont, faceKey, FONT_CONTEXT, FONT_IMAGE_EXPORT_REASON, rejectionKey, verifyCandidate, verifyManualFont } from './fonts-b2.mjs';
import { confirmedLicenseText, copyProjectFont, registerFonts } from './font-library.mjs';
import { DYNAMIC_NAMING_CARD } from './b-dynamic-naming.mjs';
import { parseDataPath } from '../../figma-naming/tool/src/onepage/paths.mjs';

function asObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new StoppedError('answer-invalid', `${label} 必须是对象`);
  }
  return value;
}

function cardById(questions, id) {
  return (questions || []).find((item) => item.id === id) || null;
}

function remember(meta, card, value, at) {
  if (!meta.answers) meta.answers = {};
  meta.answers[card.componentKey || card.id] = {
    cardId: card.id,
    fingerprint: card.fingerprint,
    type: card.type,
    componentKey: card.componentKey,
    object: card.object,
    locations: card.locations,
    value,
    at,
    status: 'active',
  };
}

function buttonBindKeys(card) {
  const split = String(card.componentKey || '').includes('#');
  if (split) {
    return [...new Set((card.locations || []).map((loc) => (loc.nodeId ? `node:${loc.nodeId}` : null)).filter(Boolean))];
  }
  const componentIds = [...new Set((card.locations || []).map((loc) => loc.componentId).filter(Boolean))];
  if (componentIds.length) return componentIds.map((id) => `component:${id}`);
  return [...new Set((card.locations || []).map((loc) => (loc.nodeId ? `node:${loc.nodeId}` : null)).filter(Boolean))];
}

function modalTargetOf(inventories, nodeId) {
  for (const inv of Object.values(inventories || {})) {
    const byId = nodeById(inv);
    const host = ancestorsOf(byId.get(nodeId), byId).find((parent) => parent.role === 'modal');
    if (host?.label) return `modal/${host.label}`;
  }
  return null;
}

function runtimeNodesOf(inventories) {
  const out = [];
  for (const inv of Object.values(inventories || {})) out.push(...clickNodes(inv));
  return out;
}

function definitionNodesOf(inventories) {
  const out = [];
  for (const inv of Object.values(inventories || {})) {
    for (const node of allNodesOf(inv)) {
      if (typeof node?.scope === 'string' && (node.scope.startsWith('component:') || node.scope.startsWith('component-set:'))) out.push(node);
    }
  }
  return out;
}

function sectionIdOf(inventories, node) {
  if (!node) return null;
  for (const inv of Object.values(inventories || {})) {
    const byId = nodeById(inv);
    if (!byId.has(node.id)) continue;
    const sec = [node, ...ancestorsOf(node, byId)].find((item) => item.role === 'sec');
    return sec?.id ?? node.scope ?? null;
  }
  return node.scope ?? null;
}

function resolveRuntimeTarget(inventories, reference, origin) {
  if (typeof reference !== 'string' || !reference.trim()) return { error: '目标引用必须是非空字符串' };
  const runtimes = runtimeNodesOf(inventories);
  const definitions = definitionNodesOf(inventories);
  if (reference.startsWith('node:')) {
    const id = reference.slice(5);
    const node = runtimes.find((item) => item.id === id);
    if (!node) {
      if (definitions.some((item) => item.id === id) || runtimes.some((item) => item.id === id && item.type === 'COMPONENT_SET')) {
        return { error: `${reference} 指向组件定义节点，不能当运行时目标` };
      }
      return { error: `${reference} 不是当前页面或弹窗里的运行时对象` };
    }
    return { node };
  }
  if (definitions.some((item) => item.id === reference || item.type === 'COMPONENT_SET' && item.id === reference)) {
    return { error: `${reference} 指向组件定义节点，不能当运行时目标` };
  }
  let candidates = runtimes;
  let local = reference;
  const split = reference.split('::');
  if (split.length === 2) {
    const match = /^sec[/]([1-9][0-9]*)$/.exec(split[0]);
    const secs = candidates.filter((item) => item.role === 'sec' && item.scope === 'page' && String(item.label).match(/^[0-9]+/)?.[0] === match?.[1]);
    if (!match || secs.length !== 1) return { error: `跨屏范围不唯一 ${split[0]}` };
    candidates = candidates.filter((item) => sectionIdOf(inventories, item) === secs[0].id);
    local = split[1];
  } else if (split.length > 2) {
    return { error: `无效引用 ${reference}` };
  } else if (!origin) {
    candidates = candidates.filter((item) => item.scope === 'page' || item.role === 'modal');
  } else if (/^(modal|fix)[/]/.test(reference)) {
    candidates = candidates.filter((item) => item.role === 'modal' || item.role === 'fix');
  } else {
    candidates = candidates.filter((item) => item.scope === origin.scope && sectionIdOf(inventories, item) === sectionIdOf(inventories, origin));
  }
  candidates = candidates.filter((item) => `${item.role}/${item.label}` === local);
  if (candidates.length !== 1) return { error: `${reference} 需要唯一且类型正确的运行时对象，命中 ${candidates.length}` };
  return { node: candidates[0] };
}

function variantOptionsOf(inventories, node, property) {
  for (const inv of Object.values(inventories || {})) {
    for (const set of inv.attachments?.componentSets || []) {
      const variantIds = new Set((set.variants || []).map((item) => item.id));
      const owns = variantIds.has(node.componentId) || variantIds.has(node.id) || set.id === node.componentId;
      if (!owns) continue;
      const options = set.componentPropertyDefinitions?.[property]?.variantOptions;
      return Array.isArray(options) ? options : [];
    }
  }
  if (node.componentId) return [];
  return null;
}

function assertResolvedStateTarget(card, inventories, action, origin) {
  const resolved = resolveRuntimeTarget(inventories, action.target, origin);
  if (resolved.error || !resolved.node) {
    throw new StoppedError('answer-invalid', `${card.id} ${resolved.error || '目标不可解析'}`);
  }
  const target = resolved.node;
  if (target.type === 'COMPONENT' || target.type === 'COMPONENT_SET') {
    throw new StoppedError('answer-invalid', `${card.id} 目标 ${action.target} 是组件定义节点，不能当运行时目标`);
  }
  if (['switch', 'modal', 'dropmenu'].includes(target.role) || ['lang', 'language', 'open'].includes(action.property)) {
    throw new StoppedError('answer-invalid', `${card.id} 的变体属性不能绕过语言、开合或分页控制`);
  }
  const options = variantOptionsOf(inventories, target, action.property);
  if (options == null) return target;
  if (!options.length) {
    throw new StoppedError('answer-invalid', `${card.id} 的目标没有变体属性 ${action.property}`);
  }
  if (action.type === 'set-state' && !options.includes(action.value)) {
    throw new StoppedError('answer-invalid', `${card.id} 的变体值不在 ${action.property} 已画出的状态里`);
  }
  return target;
}

function stateActionOrigins(inventories, ref) {
  if (typeof ref !== 'string') return [];
  if (ref.startsWith('node:')) {
    const node = runtimeNodesOf(inventories).find((item) => item.id === ref.slice(5));
    return node ? [node] : [];
  }
  if (ref.startsWith('component:')) {
    const id = ref.slice('component:'.length);
    return runtimeNodesOf(inventories).filter((item) => item.componentId === id);
  }
  return [];
}

function assertStateActionBindings(card, inventories, action, refs) {
  if (!inventories || typeof inventories !== 'object') {
    throw new StoppedError('answer-invalid', `${card.id} 缺少编译上下文，不能校验目标`);
  }
  const origins = [];
  for (const ref of refs) {
    const found = stateActionOrigins(inventories, ref);
    if (!found.length) throw new StoppedError('answer-invalid', `${card.id} 的绑定 ${ref} 对不上运行时对象`);
    origins.push(...found);
  }
  for (const origin of origins) assertResolvedStateTarget(card, inventories, action, origin);
}

function applyButtonAction(config, card, value, style, inventories) {
  const choice = value.choice;
  if (choice === 'split') {
    if (!Array.isArray(config.meta.splitKeys)) config.meta.splitKeys = [];
    if (!config.meta.splitKeys.includes(card.componentKey)) config.meta.splitKeys.push(card.componentKey);
    return;
  }
  if (!config.bindings) config.bindings = {};
  if (choice === 'close-modal') {
    const locs = (card.locations || []).filter((loc) => loc.nodeId);
    if (!locs.length) throw new StoppedError('answer-invalid', `${card.id} 需要所在弹窗`);
    for (const loc of locs) {
      const modal = modalTargetOf(inventories, loc.nodeId);
      if (!modal) throw new StoppedError('answer-invalid', `${card.id} 需要所在弹窗`);
      const ref = `node:${loc.nodeId}`;
      config.bindings[ref] = { ...(config.bindings[ref] || {}), action: { type: 'close-modal', target: modal } };
    }
    return;
  }
  if (choice === 'toggle-state' && value.target === 'self') {
    if (typeof value.property !== 'string' || !value.property) {
      throw new StoppedError('answer-invalid', `${card.id} 需要 target、property`);
    }
    if (Object.hasOwn(value, 'value')) {
      throw new StoppedError('answer-invalid', `${card.id} toggle-state 不带 value；要固定目标值请用 set-state`);
    }
    const locs = (card.locations || []).filter((loc) => loc.nodeId);
    if (!locs.length) throw new StoppedError('answer-invalid', `${card.id} 需要实例位置才能指向自身`);
    for (const loc of locs) {
      const ref = `node:${loc.nodeId}`;
      assertStateActionBindings(card, inventories, { type: 'toggle-state', target: ref, property: value.property }, [ref]);
      if (loc.componentId) delete config.bindings[`component:${loc.componentId}`];
      config.bindings[ref] = { ...(config.bindings[ref] || {}), action: { type: 'toggle-state', target: ref, property: value.property } };
    }
    return;
  }
  for (const ref of buttonBindKeys(card)) {
    if (choice === 'open-link') {
      const key = value.linkKey || card.suggestedLinkKey || suggestLinkKey(card.object, style);
      if (!config.links) config.links = {};
      const url = Object.hasOwn(value, 'url') ? value.url : null;
      if (isTestUrl(url)) throw new StoppedError('answer-invalid', '制作外链不能使用测试地址');
      config.links[key] = { url };
      config.bindings[ref] = { ...(config.bindings[ref] || {}), action: { type: 'open-link', key, url } };
    } else if (choice === 'go-section') {
      const section = Number(value.section);
      if (!Number.isSafeInteger(section) || section < 1) {
        throw new StoppedError('answer-invalid', `${card.id} 需要正整数 section`);
      }
      config.bindings[ref] = { ...(config.bindings[ref] || {}), action: { type: 'go-section', section } };
    } else if (choice === 'next-section') {
      config.bindings[ref] = { ...(config.bindings[ref] || {}), action: { type: 'next-section' } };
    } else if (choice === 'open-modal') {
      // 语言分流弹层：value.modal 可传对象 {target, langTargets}
      // （同一按钮按页面语言打开不同弹层；语言未命中即该语言无动作，issue #231 决办）。
      const modalSpec = value.modal ?? card.suggestedModalLangTargets ?? null;
      const modal = typeof modalSpec === 'object' && modalSpec ? modalSpec.target : modalSpec;
      if (!modal) throw new StoppedError('answer-invalid', `${card.id} 需要 modal`);
      const action = { type: 'open-modal', target: modal };
      if (typeof modalSpec === 'object' && modalSpec?.langTargets) {
        const langTargets = modalSpec.langTargets;
        if (Object.prototype.hasOwnProperty.call(langTargets, modal)) {
          throw new StoppedError('answer-invalid', `${card.id} modal 需要引用键，不是语言码`);
        }
        const targets = [...new Set([modal, ...Object.values(langTargets)])];
        action.targets = targets;
        delete action.target;
        action.langTargets = { ...langTargets };
      }
      config.bindings[ref] = { ...(config.bindings[ref] || {}), action };
    } else if (choice === 'next-page' || choice === 'previous-page') {
      if (!value.switch) throw new StoppedError('answer-invalid', `${card.id} 需要 switch`);
      config.bindings[ref] = {
        ...(config.bindings[ref] || {}),
        action: { type: choice, target: value.switch },
      };
    } else if (choice === 'close-modal') {
      // issue #236 决办：关闭按钮是标准弹窗交互，target 指向所在弹窗
      if (!value.modal) throw new StoppedError('answer-invalid', `${card.id} 需要 modal（所在弹窗）`);
      config.bindings[ref] = { ...(config.bindings[ref] || {}), action: { type: 'close-modal', target: value.modal } };
    } else if (choice === 'set-state') {
      // issue #236 决办：把目标设为固定状态值，目标/属性/值必须显式回答。
      // 来回切换（勾选框）不走 set-state，用 toggle-state。
      if (!value.target || typeof value.property !== 'string' || !value.property || typeof value.value !== 'string' || !value.value) {
        throw new StoppedError('answer-invalid', `${card.id} 需要 target、property、value`);
      }
      assertStateActionBindings(card, inventories, { type: 'set-state', target: value.target, property: value.property, value: value.value }, [ref]);
      config.bindings[ref] = { ...(config.bindings[ref] || {}), action: { type: 'set-state', target: value.target, property: value.property, value: value.value } };
    } else if (choice === 'toggle-state') {
      // issue #236 决办：勾选框来回切换——显式 toggle 语义，不带固定 value；
      // 每次点击按变体轴顺序进到下一态，最后一态回到第一态。
      // target=self 已在上方按实例展开；这里只保留显式跨节点目标。
      if (!value.target || typeof value.property !== 'string' || !value.property) {
        throw new StoppedError('answer-invalid', `${card.id} 需要 target、property`);
      }
      if (Object.hasOwn(value, 'value')) {
        throw new StoppedError('answer-invalid', `${card.id} toggle-state 不带 value；要固定目标值请用 set-state`);
      }
      assertStateActionBindings(card, inventories, { type: 'toggle-state', target: value.target, property: value.property }, [ref]);
      config.bindings[ref] = { ...(config.bindings[ref] || {}), action: { type: 'toggle-state', target: value.target, property: value.property } };
    } else if (choice === 'play-video') {
      // issue #236 决办：弹窗内播放视频，地址走集中配置 config.videos；null 为缺值占位
      const key = value.videoKey;
      if (typeof key !== 'string' || !key.trim()) throw new StoppedError('answer-invalid', `${card.id} 需要 videoKey`);
      if (!config.videos) config.videos = {};
      const url = Object.hasOwn(value, 'url') ? value.url : null;
      if (isTestUrl(url)) throw new StoppedError('answer-invalid', '视频地址不能使用测试地址');
      config.videos[key] = { url };
      config.bindings[ref] = { ...(config.bindings[ref] || {}), action: { type: 'play-video', key } };
    } else if (choice === 'copy-text') {
      if (typeof value.value !== 'string') throw new StoppedError('answer-invalid', `${card.id} 需要 value`);
      config.bindings[ref] = { ...(config.bindings[ref] || {}), action: { type: 'copy-text', value: value.value } };
    } else {
      throw new StoppedError('answer-invalid', `${card.id} 不支持的按钮选项 ${choice}`);
    }
  }
}

function applyCarousel(config, card, value) {
  const kind = value.kind || value.choice;
  for (const loc of card.locations || []) {
    // 按页实例绑定：component: 引用会展开到所有同组件实例，写成节点引用才不会互相覆盖。
    const ref = loc.nodeId ? `node:${loc.nodeId}` : loc.ref;
    if (!ref) continue;
    if (!config.bindings) config.bindings = {};
    if (kind === 'cards') {
      const perPage = value.perPage;
      config.bindings[ref] = {
        ...(config.bindings[ref] || {}),
        pagination: { kind: 'cards', list: value.list, perPage },
      };
    } else if (kind === 'panels') {
      config.bindings[ref] = {
        ...(config.bindings[ref] || {}),
        pagination: { kind: 'panels', panels: value.panels },
      };
    } else {
      throw new StoppedError('answer-invalid', `${card.id} 轮播需要 cards 或 panels`);
    }
  }
}

function applyTab(config, card, value) {
  const target = value.target || value.choice;
  if (!target) throw new StoppedError('answer-invalid', `${card.id} 需要标签目标`);
  if (!config.bindings) config.bindings = {};
  for (const loc of card.locations || []) {
    if (loc.componentId) delete config.bindings[`component:${loc.componentId}`];
    const ref = loc.nodeId ? `node:${loc.nodeId}` : loc.ref;
    if (!ref) continue;
    config.bindings[ref] = { ...(config.bindings[ref] || {}), for: target };
  }
}

function applyC2Declaration(config, card, value) {
  const { end, nodeId } = card.locations[0];
  const previous = config.dataContract?.c2;
  const current = sameC2Scope(previous, card) ? previous : { scopeVersion: card.scopeVersion, fileVersion: card.fileVersion, tabs: [], componentInputs: [] };
  if (card.type === 'tab-panel') {
    const { panelId, source, selection } = value;
    if (!card.panelIds.includes(panelId) || typeof source !== 'string' || !source.trim() || source.length > 500
      || !tabSelectionValid(selection, card.artworkIds)) {
      throw new StoppedError('answer-invalid', '需要已列出的逐 TAB 面板与明确选中图方式及来源');
    }
    if (current.tabs.some((row) => row.end === end && (row.tabId === nodeId
      || row.switchId === card.switchId && (row.panelId === panelId || row.selection.kind !== selection.kind)))) {
      throw new StoppedError('answer-invalid', 'H29 逐 TAB 关系与同版已确认的面板或选中图方式冲突');
    }
    current.tabs.push({ end, tabId:nodeId, switchId:card.switchId, panelId, source, selection });
  } else {
    if (!componentInputValid(value)) throw new StoppedError('answer-invalid', '需要受支持的组件接收器和值约束');
    current.componentInputs.push({ end, nodeId, ...value });
  }
  config.dataContract = { ...config.dataContract, c2: current };
}

function putFontResource(config, resourceId, spec, cardId) {
  const required = ['file', 'weights', 'format', 'source', 'license', 'digest'];
  // licenseReview/licenseConfirmed 随资源保留/更新：已存在资源再次回答也要更新，
  // 答案里没带这两个字段时保留原值（不允许因重复回答被静默丢弃）。
  const existing = config.fonts.resources[resourceId];
  if (!existing) {
    for (const field of required) {
      if (spec[field] == null) throw new StoppedError('answer-invalid', `${cardId} 缺字体资源字段 ${field}`);
    }
    config.fonts.resources[resourceId] = {
      file: spec.file,
      weights: spec.weights,
      format: spec.format,
      source: spec.source,
      license: spec.license,
      digest: spec.digest,
      ...(spec.axes ? { axes: spec.axes } : {}),
      ...(spec.licenseReview != null ? { licenseReview: spec.licenseReview } : {}),
      ...(spec.licenseConfirmed != null ? { licenseConfirmed: spec.licenseConfirmed } : {}),
    };
    return;
  }
  if (spec.licenseReview != null) existing.licenseReview = spec.licenseReview;
  if (spec.licenseConfirmed != null) existing.licenseConfirmed = spec.licenseConfirmed;
}

function applyFontImageExport(config, card, value) {
  const chosen = value?.export === 'image' || value?.choice === 'export-image';
  if (!chosen) return null;
  if (value.resourceId || (value.mappings && typeof value.mappings === 'object')) {
    throw new StoppedError('answer-invalid', `${card.id} 按图片导出不能同时提交字体文件`);
  }
  const reason = Object.hasOwn(value, 'reason') ? value.reason : FONT_IMAGE_EXPORT_REASON;
  if (typeof reason !== 'string' || !reason.trim()) {
    throw new StoppedError('answer-invalid', `${card.id} 按图片导出需要原因`);
  }
  const key = card.object || faceKey(value.family || card.family, value.weight || card.weight);
  if (!config.fontSubstitutions || typeof config.fontSubstitutions !== 'object' || Array.isArray(config.fontSubstitutions)) {
    config.fontSubstitutions = {};
  }
  config.fontSubstitutions[key] = { reason, export: 'image' };
  return { reason, export: 'image' };
}

function applyFont(config, card, value) {
  if (!config.fonts) config.fonts = { faces: {}, resources: {} };
  if (!config.fonts.faces) config.fonts.faces = {};
  if (!config.fonts.resources) config.fonts.resources = {};
  const family = value.family || card.family;
  const weight = value.weight || card.weight;
  const key = card.object || faceKey(family, weight);
  if (!config.fonts.faces[key]) config.fonts.faces[key] = {};
  const mappings = value.mappings && typeof value.mappings === 'object'
    ? value.mappings
    : null;
  if (mappings) {
    for (const [lang, spec] of Object.entries(mappings)) {
      const resourceId = spec.resourceId;
      if (!resourceId) throw new StoppedError('answer-invalid', `${card.id} 需要 ${lang}.resourceId`);
      config.fonts.faces[key][lang] = resourceId;
      putFontResource(config, resourceId, spec, card.id);
    }
    return;
  }
  const langs = card.langs || (value.lang || card.lang ? [value.lang || card.lang] : []);
  const resourceId = value.resourceId;
  if (!langs.length || !resourceId) throw new StoppedError('answer-invalid', `${card.id} 需要 lang 与 resourceId`);
  for (const lang of langs) config.fonts.faces[key][lang] = resourceId;
  putFontResource(config, resourceId, value, card.id);
}

function fontError(message) {
  return new StoppedError('answer-invalid', message);
}

function approveFont(queue, context, asset, { license, evidence, source, needs }) {
  if (!confirmedLicenseText(license)
    || typeof evidence !== 'string' || !evidence.trim()) throw fontError('须明确确认字体可商用并允许网页再分发，提供许可说明及依据');
  queue.push({ context, asset, license, evidence, source, needs });
}

function applyCandidates(config, card, value, queue) {
  const context = card[FONT_CONTEXT];
  if (!context) throw fontError('须使用当前 B2 重新生成的字体候选卡');
  const { confirmed = [], rejected = [] } = value;
  if (!Array.isArray(confirmed) || !Array.isArray(rejected) || !(confirmed.length || rejected.length)) throw fontError('需要 confirmed 或 rejected 数组');
  const seen = new Set();
  const mappings = new Set();
  const choose = (id) => {
    const option = card.options.find((item) => item.id === id);
    if (!option || seen.has(id)) throw fontError('候选 ID 不存在或重复');
    seen.add(id);
    return option;
  };
  for (const id of rejected) {
    const option = choose(id);
    config.meta.fontRejections ??= {};
    for (const need of option.matches) config.meta.fontRejections[rejectionKey(option, need)] = true;
  }
  for (const selection of confirmed) {
    asObject(selection, '字体确认');
    const option = choose(selection.id);
    const needs = selection.mappings === undefined ? option.matches : (
      Array.isArray(selection.mappings) ? selection.mappings.map((mapping) => option.matches.find((need) => need.key === mapping?.key && need.lang === mapping?.lang)) : []
    );
    if (!needs.length || needs.some((need) => !need)) throw fontError('候选确认只接受当前卡片上的家族/字重及语言');
    for (const need of needs) {
      const mapping = JSON.stringify([need.key, need.lang]);
      if (mappings.has(mapping) || Object.hasOwn(config.fonts?.faces?.[need.key] || {}, need.lang)) throw fontError('确认的候选不能重叠或覆盖已有字体映射');
      mappings.add(mapping);
    }
    const asset = verifyCandidate(option);
    approveFont(queue, context, asset, { ...selection, source: '本机扫描：' + basename(asset.path), needs });
  }
}

function registerManual(config, card, value, queue) {
  if (!card[FONT_CONTEXT] || !card.fontNeeds) return;
  const context = card[FONT_CONTEXT];
  if (value.mappings && Object.keys(value.mappings).some((lang) => !card.fontNeeds.some((need) => need.lang === lang))) {
    throw fontError('手工字体只允许回答当前卡片待补的语言');
  }
  for (const need of card.fontNeeds) {
    if (value.mappings && !Object.hasOwn(value.mappings, need.lang)) continue;
    const resource = config.fonts.resources[config.fonts.faces[need.key]?.[need.lang]];
    if (resource?.licenseReview?.status !== 'confirmed') throw fontError('新提供的字体须明确确认可商用与网页再分发，确认前保持待答');
    const asset = verifyManualFont(resource, context.configDir, [need], {
      substitutions: config.fontSubstitutions?.[need.key], resources: config.fonts.resources,
    });
    approveFont(queue, context, asset, { ...resource, evidence: resource.licenseReview.evidence, needs: [need] });
  }
}

function persistFonts(next, queue, at) {
  if (!queue.length) return;
  const { configDir, libraryDir } = queue[0].context;
  if (queue.some(({ context }) => context.configDir !== configDir || context.libraryDir !== libraryDir)) throw fontError('字体答案不属于同一个页面');
  const entries = registerFonts(libraryDir, queue, at);
  next.fonts ??= { faces: {}, resources: {} };
  for (const approved of queue) {
    copyProjectFont(configDir, approved.asset);
    for (const need of approved.needs) assignLibraryFont(next.fonts, need, approved.asset, entries.get(approved.asset.identity.sha256));
  }
}

function revisionLocations(config, componentKey, value) {
  if (Array.isArray(value.locations) && value.locations.length) return value.locations;
  const prior = config.meta?.answers?.[componentKey];
  if (Array.isArray(prior?.locations) && prior.locations.length) return prior.locations;
  if (componentKey.startsWith('node:')) return [{ nodeId: componentKey.slice(5) }];
  return [];
}

function bareComponentKey(componentKey) {
  const bare = String(componentKey || '').split('#')[0];
  return bare.startsWith('component:') ? bare : null;
}

function applyButtonRevision(config, value, style, inventories, at) {
  const componentKey = value.componentKey;
  if (typeof componentKey !== 'string' || !/^(component:|node:)/.test(componentKey)) {
    throw new StoppedError('answer-invalid', 'button-action-revision 需要 component: 或 node: 键');
  }
  const bare = bareComponentKey(componentKey);
  const before = bare ? structuredClone(config.bindings?.[bare] ?? null) : structuredClone(config.bindings?.[componentKey] ?? null);
  if (value.choice === 'split') {
    if (!Array.isArray(config.meta.splitKeys)) config.meta.splitKeys = [];
    for (const key of [componentKey.split('#')[0], componentKey]) {
      if (key && !config.meta.splitKeys.includes(key)) config.meta.splitKeys.push(key);
    }
    if (bare && config.bindings) delete config.bindings[bare];
    if (!Array.isArray(config.meta.buttonActionRevisions)) config.meta.buttonActionRevisions = [];
    config.meta.buttonActionRevisions.push({ at, componentKey, choice: 'split', before, after: null });
    return { choice: 'split', componentKey };
  }
  const locations = revisionLocations(config, componentKey, value);
  const synthetic = {
    id: 'button-action-revision',
    componentKey,
    object: value.object || componentKey,
    locations: locations.map((loc) => ({ ...loc, componentId: loc.componentId || (bare ? bare.slice('component:'.length) : null) })),
    suggestedLinkKey: null,
  };
  if (value.choice === 'toggle-state' && value.target === 'self' && !synthetic.locations.some((loc) => loc.nodeId)) {
    throw new StoppedError('answer-invalid', 'button-action-revision 指向自身时需要实例位置');
  }
  applyButtonAction(config, synthetic, value, style, inventories);
  const after = bare ? structuredClone(config.bindings?.[bare] ?? null) : structuredClone(config.bindings?.[componentKey] ?? null);
  if (!Array.isArray(config.meta.buttonActionRevisions)) config.meta.buttonActionRevisions = [];
  config.meta.buttonActionRevisions.push({ at, componentKey, choice: value.choice, before, after });
  return value;
}

export function applyAnswers({ config, questions, answers, inventories, now }) {
  const next = structuredClone(config || {});
  if (!next.meta) next.meta = {};
  if (!next.meta.answers) next.meta.answers = {};
  if (!next.meta.crossEnd) next.meta.crossEnd = {};
  if (!next.meta.splitKeys) next.meta.splitKeys = [];
  if (!next.meta.staticCopy) next.meta.staticCopy = {};
  if (!next.meta.dynamicNeeded) next.meta.dynamicNeeded = {};
  if (!next.meta.l10n) next.meta.l10n = {};
  const list = Array.isArray(answers) ? answers : answers?.answers;
  if (!Array.isArray(list)) {
    throw new StoppedError('answer-invalid', '答案必须是 answers 数组');
  }
  const style = linkKeyStyle(linkKeysInInventories(inventories)).style;
  const at = now || new Date().toISOString();
  const seenIds = new Set();
  const fontApprovals = [];
  for (const row of list) {
    asObject(row, '答案');
    if (seenIds.has(row.id)) throw new StoppedError('answer-invalid', `答案 ${row.id} 重复`);
    seenIds.add(row.id);
    let card = cardById(questions, row.id);
    if (!card) {
      // l10n-columns 修订通道（2026-12-14 C 任务）：列答案合法后不再发卡，但人还要能
      // 修订（例如加 fallback 补充列）。用保留 id `l10n-columns` 答：合成一张修订卡，
      // 指纹固定为 "l10n-columns-revision"，答题文件照抄这个指纹即可。修订仍走
      // validateSegments 全量校验——修订后非法等于卡回炉，b2 会重新发问。
      if (row.id === 'l10n-columns' && Array.isArray((row.value ?? row).columns)) {
        card = {
          id: 'l10n-columns',
          type: 'l10n-columns',
          object: '翻译表语言列',
          componentKey: 'l10n-columns',
          locations: [],
          options: [],
          fingerprint: 'l10n-columns-revision',
          revision: true,
        };
      } else if (row.id === 'button-action-revision' && (row.value ?? row) && typeof (row.value ?? row) === 'object') {
        // 已答按钮要改动作、或拆卡重答。保留 id `button-action-revision`，指纹固定同名。
        // 按 componentKey / node: 覆盖；choice=split 时清掉旧的 component: 绑定。
        card = {
          id: 'button-action-revision',
          type: 'button-action-revision',
          object: '按钮动作修订',
          componentKey: 'button-action-revision',
          locations: [],
          options: [],
          fingerprint: 'button-action-revision',
          revision: true,
        };
      } else if (row.id === 'font-map-revision' && typeof (row.value ?? row).mappings === 'object') {
        // font-map 修订通道（2026-12-14 追加任务3）：已答字体映射要修订（kr 换 Noto Serif KR
        // 等），跟 l10n-columns 同一机制——保留 id `font-map-revision`，指纹固定
        // "font-map-revision"，value.mappings 形状 { '<family>/<weight>': { '<lang>': spec } }，
        // spec 同 font-map 卡（resourceId + 资源元数据）。审计进 meta.fontMapRevisions。
        card = {
          id: 'font-map-revision',
          type: 'font-map-revision',
          object: '字体映射修订',
          componentKey: 'font-map-revision',
          locations: [],
          options: [],
          fingerprint: 'font-map-revision',
          revision: true,
        };
      } else {
        throw new StoppedError('answer-invalid', `没有这张卡片：${row.id}`);
      }
    }
    if (row.fingerprint !== card.fingerprint) {
      throw new StoppedError('answer-stale', `卡片 ${row.id} 的内容指纹已过期，请用最新一轮卡片重新回答。`);
    }
    const value = row.value && typeof row.value === 'object' ? row.value : row;
    if (card.type === 'button-cross-end') {
      const choice = value.choice;
      if (choice !== 'same' && choice !== 'different') {
        throw new StoppedError('answer-invalid', `${card.id} 需要 same 或 different`);
      }
      next.meta.crossEnd[card.componentKey] = choice;
      if (choice === 'different') {
        for (const loc of card.locations || []) {
          const key = `name:${String(loc.name || '').split('@')[0]}`;
          if (!next.meta.splitKeys.includes(key)) next.meta.splitKeys.push(card.componentKey);
        }
      }
      remember(next.meta, card, { choice }, at);
    } else if (card.type === 'obligation') {
      const decision = card.object === 'next-section' && value.choice && !value.action
        ? card.options?.find((option) => option.id === value.choice)?.value : value;
      if (!checkObligationAnswer(card,decision,card.evidence.validLanguages ?? card.evidence.languages ?? [])) {
        throw new StoppedError('answer-invalid', `${card.id} 缺合法义务确认值`);
      }
      next.dataContract ??= {};
      next.dataContract.obligations ??= {};
      next.dataContract.obligations[card.obligationId] = {basis:card.basis,value:decision};
      remember(next.meta,card,decision,at);
      // 人工指定 locale 的语言行：把该展平页实例行的 open-link(url:null) 写进 node 级绑定，
      // 让 compile 动作与渲染取键路径与普通外链一致（否则 compile 报 ACTION_MISSING、
      // renderer 拿不到动作）。卡面 value.key 已由义务层用 languageLinkKey 给定。
      if (card.object === 'variant-action' && decision?.action === 'open-link' && (decision.language || langCodeOf(decision.locale))
        && card.evidence?.owner?.id && card.locations?.[0]?.nodeId) {
        const refId = flattenedRef(card.evidence.owner.id, card.locations[0].nodeId).id;
        const bindingKey = 'node:' + refId;
        if (next.bindings?.[bindingKey]?.action && next.bindings[bindingKey].action.key !== decision.key) {
          throw new StoppedError('answer-invalid', `${card.id} 与已绑定动作冲突`);
        }
        next.bindings ??= {};
        next.bindings[bindingKey] = { ...(next.bindings[bindingKey] || {}),
          action: { type: 'open-link', key: decision.key, url: null } };
        next.links ??= {};
        if (Object.hasOwn(next.links, decision.key) && next.links[decision.key]?.url !== null) {
          throw new StoppedError('answer-invalid', `${card.id} 链接键已被占用`);
        }
        next.links[decision.key] = { url: null };
        for (const extra of card.evidence?.extraNodes || []) {
          next.bindings['node:' + extra.id] = { ...(next.bindings['node:' + extra.id] || {}),
            action: { type: 'open-link', key: decision.key, url: null } };
        }
      }
      // A9-4 普通值选项（menu-select）：答案写展平页实例行的节点级绑定，
      // 共享组件的不同行按各自 node:I<owner>;<leaf> 区分，不写组件级绑定。
      if (card.object === 'variant-action' && decision?.action === 'menu-select'
        && card.evidence?.owner?.id) {
        const leaf = card.evidence?.subject?.id ?? card.locations?.[0]?.nodeId;
        if (leaf) {
          const refId = flattenedRef(card.evidence.owner.id, leaf).id;
          const bindingKey = 'node:' + refId;
          const hasDyn = Boolean(card.evidence?.menuSelect?.hasDyn);
          const action = { type: 'menu-select', ...(hasDyn ? { value: decision.value } : {}) };
          if (next.bindings?.[bindingKey]?.action
            && (next.bindings[bindingKey].action.type !== 'menu-select'
              || (hasDyn && next.bindings[bindingKey].action.value !== decision.value))) {
            throw new StoppedError('answer-invalid', `${card.id} 与已绑定动作冲突`);
          }
          next.bindings ??= {};
          next.bindings[bindingKey] = { ...(next.bindings[bindingKey] || {}), action };
        }
      }
    } else if (card.type === 'language-visibility') {
      // issue #253：语言可见性人确认。hiddenInLocales 为空数组=所有语言显示（显式确认，
      // 不写绑定）；非空则写 node 级 visibility 绑定，compile 校验语言码并投影进清单。
      const hidden = value.hiddenInLocales;
      if (!Array.isArray(hidden) || new Set(hidden).size !== hidden.length
        || hidden.some((lang) => typeof lang !== 'string' || !/^[a-z]{2}$/.test(lang))) {
        throw new StoppedError('answer-invalid', `${card.id} hiddenInLocales 必须是不重复的小写五码（cn/tw/en/jp/kr）数组，可为空数组`);
      }
      if (hidden.length) {
        const loc = (card.locations || []).find((item) => item.nodeId);
        if (!loc) throw new StoppedError('answer-invalid', `${card.id} 需要节点位置`);
        next.bindings ??= {};
        const key = 'node:' + loc.nodeId;
        if (next.bindings[key]?.visibility && JSON.stringify(next.bindings[key].visibility.hiddenInLocales) !== JSON.stringify(hidden)) {
          throw new StoppedError('answer-invalid', `${card.id} 与已绑定可见性冲突`);
        }
        next.bindings[key] = { ...(next.bindings[key] || {}), visibility: { hiddenInLocales: hidden } };
      }
      remember(next.meta, card, { hiddenInLocales: hidden }, at);
    } else if (card.type === 'button-action') {
      applyButtonAction(next, card, value, style, inventories);
      remember(next.meta, card, value, at);
    } else if (card.type === 'button-action-revision') {
      const revised = applyButtonRevision(next, value, style, inventories, at);
      remember(next.meta, { ...card, componentKey: value.componentKey || card.componentKey, locations: revisionLocations(next, value.componentKey, value) }, revised, at);
    } else if (card.type === 'carousel') {
      applyCarousel(next, card, value);
      remember(next.meta, card, value, at);
    } else if (card.type === 'tab') {
      applyTab(next, card, value);
      remember(next.meta, card, value, at);
    } else if (['tab-panel','component-input'].includes(card.type)) {
      applyC2Declaration(next, card, value);
      remember(next.meta, card, value, at);
    } else if (card.type === 'font-map') {
      const image = applyFontImageExport(next, card, value);
      if (image) {
        remember(next.meta, card, image, at);
      } else {
        applyFont(next, card, value);
        try { registerManual(next, card, value, fontApprovals); }
        catch (error) { throw fontError(error.message); }
        remember(next.meta, card, value, at);
      }
    } else if (card.type === 'font-map-revision') {
      if (!next.fonts) next.fonts = { faces: {}, resources: {} };
      if (!next.fonts.faces) next.fonts.faces = {};
      if (!next.fonts.resources) next.fonts.resources = {};
      const entries = [];
      for (const [key, langMap] of Object.entries(value.mappings)) {
        if (!/^[^/]+\/\d+$/.test(key)) throw new StoppedError('answer-invalid', `${card.id} 的键必须是 family/weight 形状：${key}`);
        if (!langMap || typeof langMap !== 'object') throw new StoppedError('answer-invalid', `${card.id} 的 ${key} 必须是语言映射对象`);
        for (const [lang, spec] of Object.entries(langMap)) {
          const resourceId = spec?.resourceId;
          if (!resourceId) throw new StoppedError('answer-invalid', `${card.id} 的 ${key}.${lang} 缺 resourceId`);
          if (!next.fonts.faces[key]) next.fonts.faces[key] = {};
          entries.push({ key, lang, before: next.fonts.faces[key][lang] ?? null, after: resourceId });
          next.fonts.faces[key][lang] = resourceId;
          putFontResource(next, resourceId, spec, card.id);
        }
      }
      if (!entries.length) throw new StoppedError('answer-invalid', `${card.id} 没有有效的修订项`);
      if (!next.meta.fontMapRevisions) next.meta.fontMapRevisions = [];
      next.meta.fontMapRevisions.push({ at, entries });
      remember(next.meta, card, value, at);
    } else if (card.type === 'font-candidates') {
      try { applyCandidates(next, card, value, fontApprovals); }
      catch (error) { throw fontError(error.message); }
      remember(next.meta, card, value, at);
    } else if (card.type === 'l10n-columns') {
      if (!Array.isArray(value.columns)) throw new StoppedError('answer-invalid', `${card.id} 需要 columns`);
      if (card.revision) {
        if (!next.meta.l10n.columnRevisions) next.meta.l10n.columnRevisions = [];
        next.meta.l10n.columnRevisions.push({
          at,
          before: next.meta.l10n.columns ?? null,
          after: value.columns,
        });
      }
      next.meta.l10n.columns = value.columns;
      remember(next.meta, card, value, at);
    } else if (card.type === 'l10n-batches') {
      if (!Array.isArray(value.batches)) throw new StoppedError('answer-invalid', `${card.id} 需要 batches`);
      const allowed = new Set((card.options || []).map((opt) => opt.id));
      const seen = new Set();
      for (const id of value.batches) {
        if (!allowed.has(id)) throw new StoppedError('answer-invalid', `${card.id} 含未知段落 ${id}`);
        if (seen.has(id)) throw new StoppedError('answer-invalid', `${card.id} 段落重复`);
        seen.add(id);
      }
      next.meta.l10n.batches = value.batches;
      remember(next.meta, card, value, at);
    } else if (card.type === 'l10n-no-table') {
      // 受控无表确认（issue #270）：无表不是默认状态——必须由人显式确认本项目没有
      // 翻译表，记为 not-claimed 受控状态。选 provide-table 不落定（等补抓快照）。
      if (value.choice !== 'not-claimed' && value.choice !== 'provide-table') {
        throw new StoppedError('answer-invalid', `${card.id} 需要 not-claimed 或 provide-table`);
      }
      if (value.choice === 'not-claimed') {
        next.meta.l10n.noTable = { status: 'not-claimed', at };
      }
      remember(next.meta, card, { choice: value.choice }, at);
    } else if (card.type === 'l10n-choice') {
      const picked = (card.options || []).find((opt) => opt.id === value.choice);
      if (!picked) throw new StoppedError('answer-invalid', `${card.id} 选项无效`);
      if (!next.meta.l10n.choices) next.meta.l10n.choices = {};
      next.meta.l10n.choices[card.componentKey] = picked;
      remember(next.meta, card, value, at);
    } else if (card.type === DYNAMIC_NAMING_CARD) {
      if (!card.options.some(option => option.id === value.choice)) throw new StoppedError('answer-invalid', `${card.id} 动态标注选项无效`);
      if (value.choice !== 'static' && (value.path !== undefined || card.apiPaths.length)) {
        try { parseDataPath(value.path); }
        catch (error) { throw new StoppedError('answer-invalid', `${card.id} ${error.message}`); }
      }
      if (value.property !== undefined && !card.candidate.axes?.some(axis => axis.property === value.property)) {
        throw new StoppedError('answer-invalid', `${card.id} 变体属性无效`);
      }
      const { choice, path, property, values } = value;
      remember(next.meta, card, { choice, ...(path === undefined ? {} : { path }),
        ...(property === undefined ? {} : { property }), ...(values === undefined ? {} : { values }) }, at);
    } else if (card.type === 'data-static-or-dynamic') {
      const items = Array.isArray(card.items) && card.items.length
        ? card.items
        : [{ id: 'item-1', bindKey: card.locations?.[0]?.ref || card.locations?.[0]?.nodeId, locations: card.locations, suggested: card.suggested, object: card.object }];
      const itemIds = items.map((item) => item.id);
      let picked;
      if (Array.isArray(value.dynamic)) {
        const seenDyn = new Set();
        for (const id of value.dynamic) {
          if (typeof id !== 'string' || !itemIds.includes(id)) {
            throw new StoppedError('answer-invalid', `${card.id} dynamic 必须是当前卡片条目 ID 的唯一子集`);
          }
          if (seenDyn.has(id)) {
            throw new StoppedError('answer-invalid', `${card.id} dynamic ID 重复`);
          }
          seenDyn.add(id);
        }
        picked = value.dynamic;
      } else if (value.choice === 'dynamic') {
        picked = itemIds;
      } else if (value.choice === 'static' || value.dynamic == null) {
        picked = [];
      } else {
        throw new StoppedError('answer-invalid', `${card.id} dynamic 必须是当前卡片条目 ID 数组`);
      }
      const dynamicIds = new Set(picked);
      for (const item of items) {
        const key = item.bindKey || item.locations?.[0]?.ref || item.nodeId || item.id;
        const loc = item.locations?.[0] || {};
        if (dynamicIds.has(item.id)) {
          next.meta.dynamicNeeded[key] = {
            at,
            cardId: card.id,
            end: loc.end,
            section: loc.section,
            nodeId: loc.nodeId || item.nodeId,
            object: item.object || card.object,
            missing: `会变的数据须在稿上补 ${item.suggested || card.suggested}，不能用配置代替`,
          };
          delete next.meta.staticCopy[key];
        } else {
          next.meta.staticCopy[key] = { at, cardId: card.id, characters: loc.characters || item.characters };
          delete next.meta.dynamicNeeded[key];
        }
      }
      remember(next.meta, card, value, at);
    } else if (card.type === 'data-contract-exception') {
      const choice = value.choice || value.missing;
      if (!['design-default', 'pending'].includes(choice)) {
        throw new StoppedError('answer-invalid', `${card.id} 需要 design-default 或 pending`);
      }
      if (!next.dataContract || typeof next.dataContract !== 'object' || Array.isArray(next.dataContract)) {
        next.dataContract = {};
      }
      if (!next.dataContract.exceptions || typeof next.dataContract.exceptions !== 'object') {
        next.dataContract.exceptions = {};
      }
      const path = card.path || value.path;
      if (!path) throw new StoppedError('answer-invalid', `${card.id} 需要 path`);
      next.dataContract.exceptions[path] = { missing: choice };
      remember(next.meta, card, { choice, path }, at);
    } else {
      throw new StoppedError('answer-invalid', `未知卡片类型 ${card.type}`);
    }
  }
  try { persistFonts(next, fontApprovals, at); }
  catch (error) { throw fontError(error.message); }
  return next;
}
