import { slotContract } from './foreground-layout.mjs';
import { scopeNodes } from './inventory-walk.mjs';

export const DEBUG_ADAPTER_SCHEMA = 'onepage-debug-adapter/v1';
const MAX_ROWS = 64;
const MAX_TEXT = 4000;

function own(object, key) {
  return object != null && typeof object === 'object' && Object.hasOwn(object, key) ? object[key] : undefined;
}

export function pathTokens(path, slots = {}) {
  const tokens = [];
  let parent = '';
  for (const part of String(path ?? '').split('.')) {
    if (!part) continue;
    if (part === '*') tokens.push({ itemOf: tokens.at(-1) });
    else if (part.startsWith('slot:')) {
      const meta = slots[parent] ?? {};
      const key = part.slice(5);
      tokens.push({ slotOf: parent, kind: meta.slotKind ?? 'key', key: meta.slotKind === 'index' ? Number(key) : key, field: [meta.keyField || 'groupId'], allowedKeys: meta.allowedKeys ?? null, maxSlots: meta.maxSlots ?? null });
    } else tokens.push(part);
    parent = parent ? parent + '.' + part : part;
  }
  return tokens;
}

export function valueAt(root, tokens, row) {
  return tokens.reduce((value, token) => {
    if (typeof token !== 'object') return own(value, token);
    if (token.itemOf && row !== undefined) return row;
    if (!Array.isArray(value)) return undefined;
    if (token.kind === 'index') return Number.isInteger(token.key) && token.key >= 0 ? value[token.key] : undefined;
    if (token.key == null) return value[token.index ?? 0];
    return value.find((item) => own(item, token.field?.[0] ?? 'groupId') === token.key);
  }, root);
}

function setAt(root, tokens, next) {
  if (!tokens.length) return next;
  let cursor = root;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    const last = index === tokens.length - 1;
    if (typeof token === 'object') {
      if (!Array.isArray(cursor)) return root;
      if (token.kind === 'index') {
        const limit = Math.min(token.maxSlots ?? MAX_ROWS, MAX_ROWS);
        const position = token.key;
        if (!Number.isInteger(position) || position < 0 || position >= limit || cursor.length > MAX_ROWS) return root;
        while (cursor.length <= position) {
          if (cursor.length >= limit) return root;
          cursor.push({});
        }
        if (last) cursor[position] = next;
        else cursor = cursor[position];
        continue;
      }
      const position = token.key == null ? token.index ?? 0
        : cursor.findIndex((item) => own(item, token.field?.[0] ?? 'groupId') === token.key);
      if (position < 0) return root;
      if (last) cursor[position] = next;
      else cursor = cursor[position];
      continue;
    }
    if (cursor == null || typeof cursor !== 'object') return root;
    if (last) cursor[token] = next;
    else {
      const child = tokens[index + 1];
      if (typeof child === 'object' && !Array.isArray(cursor[token])) cursor[token] = [];
      else if (cursor[token] == null || typeof cursor[token] !== 'object') cursor[token] = {};
      cursor = cursor[token];
    }
  }
  return root;
}

import { proveStateHosts, stateContractFields } from './state-hosts.mjs';

export function panelScalarFields(obligations, inventories) {
  const fields = [];
  for (const row of obligations?.obligations ?? []) {
    if (row?.status !== 'determined' || row.kind !== 'panel-data' || !inventories?.[row.end]) continue;
    const nodes = [...scopeNodes(inventories[row.end]), ...(inventories[row.end].attachments?.componentSets ?? []).flatMap((set) => set.nodes ?? [])];
    const owner = row.evidence?.owner;
    const panel = row.evidence?.panel;
    for (const field of row.contract?.fields ?? []) {
      const nodeId = field.nodeId || field.node?.id;
      const scope = field.node?.scope || field.scope || row.subject?.scope;
      const path = typeof field.path === 'string' ? field.path : field.field?.raw || field.declaration;
      if (typeof path !== 'string' || !/^[A-Za-z][\w]*(\.[A-Za-z][\w]*)+$/.test(path) || !nodeId || !scope) continue;
      const node = nodes.find((item) => item.id === nodeId && item.scope === scope);
      if (!node) continue;
      const underPanel = scope === panel?.scope || (owner && (node.ancestorIds ?? []).includes(owner.id)) || node.parentId === owner?.id;
      if (panel && owner && !underPanel) continue;
      const target = field.field?.target || (node.text || node.role === 'copy' ? 'text' : node.role === 'img' ? 'image' : null);
      if (!target) continue;
      let existing = fields.find((item) => item.path === path);
      if (existing && existing.target !== target) throw new Error('面板字段冲突：' + path);
      if (!existing) {
        existing = { path, bindingKind: 'field', target, valueTypes: ['string'], language: 'shared', locations: [] };
        fields.push(existing);
      }
      if (!existing.locations.some((item) => item.end === row.end && item.nodeId === nodeId && item.scope === scope)) {
        existing.locations.push({ end: row.end, nodeId, scope, screenId: row.screen?.id, name: (row.evidence?.logicalKey ? row.evidence.logicalKey + ' · ' : '') + path });
      }
    }
  }
  return fields;
}

export function compactContract(dataContract, obligations, inventories = null) {
  const extra = inventories ? stateContractFields(proveStateHosts({ inventories, dataContract })) : [];
  const rows = [...(Array.isArray(dataContract?.fields) ? dataContract.fields : []), ...extra];
  if (inventories) {
    for (const field of panelScalarFields(obligations, inventories)) {
      const prior = rows.find((item) => item.path === field.path);
      if (prior && prior.target !== field.target) throw new Error('面板字段冲突：' + field.path);
      if (!prior) rows.push(field);
    }
  }
  const links = new Map();
  for (const row of obligations?.obligations ?? []) {
    if (row.status !== 'determined') continue;
    if (row.kind === 'external-link' || row.kind === 'language-action') {
      const key = row.contract?.key;
      if (typeof key === 'string' && key && !links.has(key)) {
        links.set(key, { key, group: row.evidence?.social ? 'social' : row.kind === 'language-action' ? 'languageUrls' : 'links' });
      }
    } else if (row.kind === 'video-link' && typeof row.contract?.path === 'string') {
      const list = rows.find((field) => field.bindingKind === 'list' && (field.locations ?? []).some((loc) => loc.nodeId === row.subject?.id && (!row.subject?.scope || !loc.scope || loc.scope === row.subject.scope)));
      if (!list) continue;
      const id = list.path + ':' + row.contract.path;
      if (!links.has(id)) links.set(id, { key: row.contract.path, group: 'field', listPath: list.path });
    }
  }
  const slotIndex = Object.fromEntries(rows.filter((field) => field.bindingKind === 'slots').map((field) => [field.path, slotContract(field)]));
  return {
    schema: 'onepage-debug-contract/v1',
    fields: rows.map((field) => ({
      path: field.path,
      tokens: pathTokens(field.path, slotIndex),
      slot: field.bindingKind === 'slots' ? slotIndex[field.path] : null,
      kind: field.bindingKind,
      target: field.target,
      types: field.valueTypes ?? [],
      language: field.language ?? 'shared',
      states: Object.keys(field.mapping?.values ?? {}),
      stateLabels: field.mapping?.values ?? {},
      perPage: field.perPage ?? null,
    })),
    links: [...links.values()],
  };
}

function fieldOf(contract, path) {
  return contract.fields.find((field) => field.path === path);
}

function parentPath(path) {
  return path.split('.').slice(0, -1).join('.');
}

function accepts(field, value) {
  if (value === undefined || value === null) return true;
  if (field.kind === 'list' || field.kind === 'slots') return Array.isArray(value);
  if (field.kind === 'object') return value && typeof value === 'object' && !Array.isArray(value);
  if (field.kind === 'show') return typeof value === 'boolean';
  if (field.kind === 'state') return field.states?.length ? field.states.includes(value) : field.types.includes(typeof value);
  if (field.target === 'link' || field.target === 'image') return typeof value === 'string';
  if (field.types.includes('number') && typeof value === 'number') return Number.isFinite(value);
  if (field.types.includes('string') && typeof value === 'string') return value.length <= MAX_TEXT;
  if (field.types.includes('boolean') && typeof value === 'boolean') return true;
  return false;
}

function linkValue(value) {
  if (value == null || value === '') return value ?? null;
  if (typeof value !== 'string') return undefined;
  try {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : undefined;
  } catch { return undefined; }
}

export function validateDraft(contract, draft, baseline = {}) {
  const own = (object, key) => object != null && typeof object === 'object' && Object.hasOwn(object, key) ? object[key] : undefined;
  const valueAt = (root, tokens, row) => tokens.reduce((value, token) => {
    if (typeof token !== 'object') return own(value, token);
    if (token.itemOf && row !== undefined) return row;
    if (!Array.isArray(value)) return undefined;
    if (token.kind === 'index') return Number.isInteger(token.key) && token.key >= 0 ? value[token.key] : undefined;
    return token.key == null ? value[token.index ?? 0] : value.find((item) => own(item, token.field?.[0] ?? 'groupId') === token.key);
  }, root);
  const setAt = (root, tokens, next) => {
    let cursor = root;
    for (let index = 0; index < tokens.length; index += 1) {
      const token = tokens[index];
      const last = index === tokens.length - 1;
      if (typeof token === 'object') {
        if (!Array.isArray(cursor)) return;
        const fieldName = token.field?.[0] ?? 'groupId';
        const danger = (key) => key === '__proto__' || key === 'constructor' || key === 'prototype';
        if (danger(fieldName) || danger(token.key)) return false;
        const limit = Math.min(token.maxSlots ?? 64, 64);
        if (token.kind === 'index') {
          const position = token.key;
          if (!Number.isInteger(position) || position < 0 || position >= limit || cursor.length > 64) return false;
          while (cursor.length <= position) {
            if (cursor.length >= limit) return false;
            cursor.push({});
          }
          if (last) cursor[position] = next; else cursor = cursor[position];
          continue;
        }
        if (cursor.filter((item) => own(item, fieldName) === token.key).length > 1) return false;
        let position = cursor.findIndex((item) => own(item, fieldName) === token.key);
        if (position < 0) {
          if (token.allowedKeys && !token.allowedKeys.includes(token.key)) return false;
          if (cursor.length >= limit) return false;
          cursor.push({ [fieldName]: token.key });
          position = cursor.length - 1;
        }
        if (last) cursor[position] = next; else cursor = cursor[position];
      } else {
        if (token === '__proto__' || token === 'constructor' || token === 'prototype' || cursor == null || typeof cursor !== 'object') return false;
        if (last) cursor[token] = next;
        else { if (typeof tokens[index + 1] === 'object' && !Array.isArray(cursor[token])) cursor[token] = []; else if (cursor[token] == null || typeof cursor[token] !== 'object') cursor[token] = {}; cursor = cursor[token]; }
      }
    }
    return true;
  };
  const fieldOf = (path) => contract.fields.find((field) => field.path === path);
  const parentPath = (path) => path.split('.').slice(0, -1).join('.');
  const accepts = (field, value) => {
    if (value === undefined || value === null) return true;
    if (field.kind === 'list' || field.kind === 'slots') return Array.isArray(value);
    if (field.kind === 'object') return value && typeof value === 'object' && !Array.isArray(value);
    if (field.kind === 'show') return typeof value === 'boolean';
    if (field.kind === 'state') return field.states?.length ? field.states.includes(value) : field.types.includes(typeof value);
    if (field.target === 'link') return typeof value === 'string' && (value === '' || linkValue(value) !== undefined);
    if (field.target === 'image') return imageValue(value, valueAt(trusted, field.tokens)) !== undefined;
    if (field.types.includes('number') && typeof value === 'number') return Number.isFinite(value);
    if (field.types.includes('string') && typeof value === 'string') return value.length <= 4000;
    if (field.types.includes('boolean') && typeof value === 'boolean') return true;
    return false;
  };
  const imageValue = (value, prior) => {
    if (value == null) return value;
    if (typeof value !== 'string' || !value || value.length > 4000) return undefined;
    const pathname = value.includes('://') ? (() => { try { return new URL(value).pathname; } catch { return ''; } })() : value;
    const parts = pathname.split('/').filter(Boolean);
    if (parts[0] === 'qa-preview' && parts[1] === 'debug-image') {
      if (!/^[a-f0-9]{32}\.(?:png|jpe?g|webp)$/.test(parts[2] || '')) return undefined;
      return value.includes('://') ? new URL(value).href : value;
    }
    if (prior === value && !value.includes('://')) return value;
    try {
      const url = new URL(value);
      return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : undefined;
    } catch { return undefined; }
  };
  const linkValue = (value) => {
    if (value == null || value === '') return value ?? null;
    if (typeof value !== 'string') return undefined;
    try {
      const url = new URL(value);
      return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : undefined;
    } catch { return undefined; }
  };
  if (!contract?.fields?.length) return { ok: false, reason: '缺同版数据契约' };
  if (!draft || typeof draft !== 'object' || Array.isArray(draft)) return { ok: false, reason: '调试草稿无效' };
  if (!['real', ...Array.from({ length: 100 }, (_, index) => 'sample-' + index)].includes(draft.base)) return { ok: false, reason: '基准场景无效' };
  if (Object.hasOwn(draft, 'data')) return { ok: false, reason: '调试数据无效' };
  const trusted = baseline && typeof baseline === 'object' && !Array.isArray(baseline) ? baseline : {};
  const data = structuredClone(trusted);
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { ok: false, reason: '调试数据无效' };
  for (const field of contract.fields) {
    if (field.kind !== 'slots' || field.slot?.slotKind === 'index') continue;
    const list = valueAt(data, field.tokens);
    if (!Array.isArray(list)) continue;
    const name = field.slot?.keyField || 'groupId';
    if (name === '__proto__' || name === 'constructor' || name === 'prototype' || list.length > 64) return { ok: false, reason: '槽位无效：' + field.path };
    const seen = new Set();
    for (const item of list) {
      const key = own(item, name);
      const id = key == null ? '' : String(key);
      if (!id || key === '__proto__' || key === 'constructor' || key === 'prototype' || seen.has(id)) return { ok: false, reason: '槽位无效：' + field.path };
      if (field.slot?.allowedKeys && !field.slot.allowedKeys.includes(key)) return { ok: false, reason: '槽位无效：' + field.path };
      seen.add(id);
    }
  }
  for (const [path, value] of Object.entries(draft.rows ?? {})) {
    const field = fieldOf(path);
    if (!field || !['list', 'slots'].includes(field.kind) || !Number.isInteger(value) || value < 0 || value > 64) {
      return { ok: false, reason: '列表条数无效：' + path };
    }
    let current = valueAt(data, field.tokens);
    if (!Array.isArray(current)) {
      current = [];
      if (!setAt(data, field.tokens, current)) return { ok: false, reason: '列表条数无效：' + path };
    }
    const next = current.slice(0, value);
    if (field.kind === 'slots' && field.slot?.slotKind !== 'index') {
      const keyField = field.slot?.keyField || 'groupId';
      const allowed = field.slot?.allowedKeys ?? null;
      const used = new Set(next.map((item) => own(item, keyField)));
      const fresh = (allowed ?? []).filter((key) => !used.has(key));
      while (next.length < value) {
        if (!fresh.length || next.length >= 64) return { ok: false, reason: '槽位无效：' + path };
        next.push({ [keyField]: fresh.shift() });
      }
    } else {
      const blank = field.slot?.slotKind === 'index' ? {} : structuredClone(current.at(-1) ?? {});
      while (next.length < value) next.push(structuredClone(blank));
    }
    if (!setAt(data, field.tokens, next)) return { ok: false, reason: '列表条数无效：' + path };
  }
  for (const [path, value] of Object.entries(draft.values ?? {})) {
    const field = fieldOf(path);
    if (!field || ['list', 'slots', 'object'].includes(field.kind) || !accepts(field, value)) return { ok: false, reason: '字段值无效：' + path };
    if (path.includes('.*.')) {
      const head = path.split('.*.')[0];
      const rows = valueAt(data, fieldOf(head)?.tokens ?? []);
      const leaf = path.split('.*.').at(-1);
      if (!Array.isArray(rows)) return { ok: false, reason: '字段值无效：' + path };
      for (const row of rows) if (row && typeof row === 'object') row[leaf] = value;
      continue;
    }
    const parent = fieldOf(parentPath(path));
    if (parent && ['list', 'slots'].includes(parent.kind)) continue;
    if (!setAt(data, field.tokens, value === undefined ? undefined : structuredClone(value))) return { ok: false, reason: '字段值无效：' + path };
  }
  for (const [path, rows] of Object.entries(draft.items ?? {})) {
    const field = fieldOf(path);
    const current = field ? valueAt(data, field.tokens) : null;
    if (Array.isArray(rows) && rows.length === 0) continue;
    if (!field || !Array.isArray(current) || !Array.isArray(rows)) return { ok: false, reason: '行编辑无效：' + path };
    for (const [index, row] of rows.entries()) {
      if (!current[index] || !row || typeof row !== 'object' || Array.isArray(row)) return { ok: false, reason: '行编辑无效：' + path };
      for (const [leaf, value] of Object.entries(row)) {
        const fieldLink = (contract.links ?? []).find((link) => link.group === 'field' && link.listPath === path && link.key === leaf);
        if (fieldLink) {
          if (value === null) { current[index][leaf] = null; continue; }
          const normalized = typeof value === 'string' ? linkValue(value) : undefined;
          if (!normalized) return { ok: false, reason: '外链无效：' + path + '.' + leaf };
          current[index][leaf] = normalized;
          continue;
        }
        const declared = contract.fields.find((item) => item.path.startsWith(path) && item.path.endsWith('.*.' + leaf));
        if (!declared || !accepts(declared, value)) return { ok: false, reason: '字段值无效：' + path + '.' + leaf };
        current[index][leaf] = value;
      }
    }
  }
  for (const field of contract.fields) {
    if (field.kind !== 'slots' || field.slot?.slotKind === 'index') continue;
    const list = valueAt(data, field.tokens);
    if (!Array.isArray(list)) continue;
    const name = field.slot?.keyField || 'groupId';
    if (list.length > 64) return { ok: false, reason: '槽位无效：' + field.path };
    const seen = new Set();
    for (const item of list) {
      const key = own(item, name);
      const id = key == null ? '' : String(key);
      if (!id || seen.has(id)) return { ok: false, reason: '槽位无效：' + field.path };
      if (field.slot?.allowedKeys && !field.slot.allowedKeys.includes(key)) return { ok: false, reason: '槽位无效：' + field.path };
      seen.add(id);
    }
  }
  const links = {};
  for (const [key, value] of Object.entries(draft.links ?? {})) {
    const declared = contract.links.find((link) => link.key === key && link.group !== 'field');
    const normalized = linkValue(value);
    if (!declared || normalized === undefined) return { ok: false, reason: '外链无效：' + key };
    links[declared.group] = { ...links[declared.group], [key]: normalized };
  }
  return { ok: true, base: draft.base, data, links };
}

function install(contract, fingerprint, validateDraft) {
  window.addEventListener('error', (event) => {
    const image = event.target;
    if (!image || image.tagName !== 'IMG') return;
    const parts = String(image.currentSrc || image.src || '').split('/').filter(Boolean);
    const marker = parts.indexOf('debug-image');
    if (parts[marker - 1] !== 'qa-preview') return;
    image.dataset.imageFailed = '1';
    image.removeAttribute('src');
    window.parent?.postMessage({ type: 'onepage-debug-image', ok: false, reason: '上传图片已失效' }, location.origin);
  }, true);
  const ownPath = (document.currentScript?.src ? new URL(document.currentScript.src).pathname : location.pathname);
  const language = ownPath.match(/config-([a-z]+)\.js$/)?.[1] ?? location.pathname.match(/\/([a-z]{2})\.html$/)?.[1];
  if (!ownPath.includes('/product/debug/') || !language) return;
  const pane = window.name === 'peer' ? 'peer' : 'main';
  const active = sessionStorage.getItem('onepage-debug-active:' + fingerprint + ':' + language + ':' + pane);
  let pending = null;
  let stored;
  try {
    pending = JSON.parse(sessionStorage.getItem('onepage-debug-pending:' + fingerprint + ':' + language + ':' + pane) || 'null');
    stored = pending?.draft ?? JSON.parse(sessionStorage.getItem('onepage-debug:' + fingerprint + ':' + language + ':' + active + ':' + pane));
  } catch { return; }
  if (!stored || typeof stored !== 'object') return;
  const debug = '/product/debug/__data__';
  const config = window.OnePageConfig;
  config.dataUrl = location.origin + debug;
  const native = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const request = input instanceof Request ? input : null;
    const url = new URL(request?.url ?? input, location.href);
    const method = (init?.method ?? request?.method ?? 'GET').toUpperCase();
    const query = [...url.searchParams];
    if (url.origin !== location.origin || url.pathname !== debug || method !== 'GET'
      || query.some(([key, value]) => key !== '_t' || !/^\d+$/.test(value)) || query.length > 1) return native(input, init);
    let baseline = {};
    if (stored.base !== 'real') {
      const response = await native('/product/' + stored.base + '/__data__', { credentials: 'omit', cache: 'no-store' });
      if (!response.ok) return response;
      baseline = await response.json();
    }
    let verdict;
    try { verdict = validateDraft(contract, stored, baseline); }
    catch { return Response.json(null, { status: 422 }); }
    const ack = { type: 'onepage-debug-ack', fingerprint, applySeq: pending?.applySeq ?? null, ok: Boolean(verdict?.ok), reason: verdict?.reason ?? '' };
    if (pending) window.parent?.postMessage(ack, location.origin);
    if (!verdict?.ok) return Response.json(null, { status: 422 });
    for (const [group, values] of Object.entries(verdict.links)) {
      const target = config[group];
      if (!target) continue;
      for (const [key, value] of Object.entries(values)) if (Object.hasOwn(target, key)) target[key] = value;
    }
    return Response.json(verdict.data, { headers: { 'Cache-Control': 'no-store' } });
  };
}

export function adapterSource(contract, fingerprint) {
  if (!contract?.fields?.length || !/^[a-f0-9]{64}$/.test(fingerprint ?? '')) return '';
  return '\n;(' + install.toString() + ')(' + JSON.stringify(contract) + ',' + JSON.stringify(fingerprint) + ',' + validateDraft.toString() + ');\n';
}

export function draftDigest(draft) {
  const text = JSON.stringify(draft);
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export function cleanDebugLabel(value) {
  const text = String(value ?? '').replace(/@[a-z0-9_-]+(?:=[^\s]*)?/gi, '').replace(/^(?:copy|list|item|img|btn|sec|title|fix)\//, '').replace(/\s+/g, ' ').trim();
  return /^(?:undefined|null)$/i.test(text) ? '' : text;
}

function readableText(value) {
  const text = cleanDebugLabel(value);
  return /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(text) ? text : '';
}

function shapeOf(path) {
  return String(path).replace(/\.slot:[^.]+/g, '.slot:*').replace(/\.([^.]+)\.groups\b/g, '.*.groups');
}

function idSegments(value) {
  return String(value ?? '').split(';').filter(Boolean);
}

function inventoryNodes(inventories) {
  const rows = [];
  for (const inventory of Object.values(inventories ?? {})) {
    rows.push(...(inventory?.nodes ?? []));
    for (const part of inventory?.attachments?.modals ?? []) rows.push(...(part.nodes ?? []));
  }
  return rows;
}

function screenTitle(screen, page) {
  const copies = (page?.nodes ?? []).filter((node) => node.end === screen.end && node.module === screen.nodeId && node.text);
  const named = copies.map((node) => cleanDebugLabel(node.text)).filter((text) => text && /[\u4e00-\u9fff]/.test(text) && text.length >= 4 && text.length <= 24);
  return named.sort((left, right) => right.length - left.length)[0] ?? '';
}

function subjectLabel(id, inventories, page) {
  const raw = inventoryNodes(inventories).find((node) => node.id === id);
  const fromRaw = cleanDebugLabel(raw?.label || raw?.text?.characters || raw?.name || '');
  if (fromRaw && /[\u4e00-\u9fffA-Za-z]/.test(fromRaw) && !fromRaw.includes('/')) return fromRaw;
  const child = (page?.nodes ?? []).find((node) => node.ancestors?.includes(id) && node.text);
  return cleanDebugLabel(child?.text || fromRaw || '');
}

export function buildDebugUi({ dataContract, obligations, inventories, page } = {}) {
  const raw = dataContract?.fields ? dataContract : { fields: [], links: [] };
  const extra = inventories && raw.fields?.[0]?.locations ? stateContractFields(proveStateHosts({ inventories, dataContract: raw })) : [];
  const panelFields = inventories ? panelScalarFields(obligations, inventories) : [];
  const extended = extra.length || panelFields.length ? { ...raw, fields: [...raw.fields, ...extra, ...panelFields] } : raw;
  const compact = extended.fields?.[0]?.kind ? extended : compactContract(extended, obligations, inventories);
  const source = extended.fields?.[0]?.locations ? extended.fields : compact.fields ?? [];
  const screens = [];
  for (const end of [...new Set((page?.nodes ?? []).filter((node) => node.role === 'sec').map((node) => node.end))]) {
    (page.nodes ?? []).filter((node) => node.role === 'sec' && node.end === end).forEach((node, index) => {
      const title = screenTitle(node, page);
      screens.push({ id: node.domId, end, nodeId: node.nodeId, index: index + 1,
        label: '第 ' + (index + 1) + ' 屏' + (title ? ' · ' + title : '') });
    });
  }
  function panelTitle(field) {
    const ids = new Set((field.locations ?? []).flatMap((location) => idSegments(location.nodeId)));
    for (const row of obligations?.obligations ?? []) {
      if (row.kind !== 'panel-data') continue;
      const title = readableText(row.evidence?.logicalKey);
      const tokens = [row.evidence?.panel?.id, ...(row.evidence?.candidates ?? []).map((item) => item.id)].filter(Boolean);
      if (title && tokens.some((token) => ids.has(token))) return title;
    }
    return '';
  }
  function localName(field) {
    for (const location of field.locations ?? []) {
      const text = readableText(location?.name);
      if (text) return text;
    }
    return '';
  }
  const borrowed = new Map();
  for (const field of source) {
    const text = localName(field);
    const key = shapeOf(field.path);
    if (text && !borrowed.has(key)) borrowed.set(key, text);
  }
  const fields = source.map((field) => {
    const kind = field.kind ?? field.bindingKind;
    const plain = (field.locations ?? []).map((location) => cleanDebugLabel(location?.name)).find(Boolean) || '';
    const prefix = (obligations?.obligations ?? []).find((row) => row.kind === 'panel-data' && row.status === 'determined' && row.evidence?.logicalKey && (row.contract?.fields ?? []).some((item) => (item.path || item.field?.raw || item.declaration) === field.path))?.evidence.logicalKey || '';
    const base = (kind === 'slots' ? panelTitle(field) : '') || localName(field) || borrowed.get(shapeOf(field.path)) || plain || field.path;
    const label = prefix && !String(base).startsWith(prefix) ? prefix + ' · ' + base : base;
    const screenIds = [];
    for (const location of field.locations ?? []) {
      const screen = screens.find((item) => item.end === location.end && (item.nodeId === location.screenId || item.index === Number(location.section)));
      if (screen && !screenIds.includes(screen.id)) screenIds.push(screen.id);
    }
    return { path: field.path, kind, label, screenIds };
  });
  function languageName(key) {
    const subjects = (obligations?.obligations ?? []).filter((row) => row.kind === 'language-action' && row.contract?.key === key).map((row) => row.subject?.id).filter(Boolean);
    const counts = new Map();
    for (const node of inventoryNodes(inventories)) {
      const ids = [node.id, node.parentId, ...(node.ancestorIds ?? [])].flatMap(idSegments);
      if (!subjects.some((id) => ids.includes(id))) continue;
      const text = cleanDebugLabel(node.text?.characters || '');
      if (!text || text.length > 16) continue;
      counts.set(text, (counts.get(text) ?? 0) + 1);
    }
    return [...counts.entries()].sort((left, right) => right[1] - left[1] || left[0].length - right[0].length)[0]?.[0] || '';
  }
  const links = { links: [], languageUrls: [], social: [] };
  for (const link of compact.links ?? []) {
    if (link.group === 'field') continue;
    const duty = (obligations?.obligations ?? []).find((row) => row.contract?.key === link.key && row.kind !== 'video-link');
    const named = link.group === 'languageUrls' ? languageName(link.key) : '';
    let label = named || subjectLabel(duty?.subject?.id, inventories, page) || cleanDebugLabel(link.key) || link.key;
    if (!named) {
      const peers = (compact.links ?? []).filter((item) => item.group === link.group && item.key !== link.key);
      const peerLabel = (item) => {
        const peer = (obligations?.obligations ?? []).find((row) => row.contract?.key === item.key && row.kind !== 'video-link');
        return subjectLabel(peer?.subject?.id, inventories, page) || cleanDebugLabel(item.key);
      };
      if (peers.some((item) => peerLabel(item) === label)) label += ' · ' + link.key;
    }
    const bucket = links[link.group] ?? links.links;
    bucket.push({ key: link.key, group: link.group, label });
  }
  return { screens, fields, links };
}
