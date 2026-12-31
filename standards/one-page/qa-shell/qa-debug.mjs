function draftDigest(draft) {
  const text = JSON.stringify(draft);
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}
function valueAt(root, tokens) {
  return tokens.reduce((value, token) => {
    if (typeof token !== 'object') return value?.[token];
    if (!Array.isArray(value)) return undefined;
    if (token.kind === 'index') return Number.isInteger(token.key) && token.key >= 0 ? value[token.key] : undefined;
    return token.key == null ? value[token.index ?? 0] : value.find((item) => item?.[token.field?.[0] ?? 'groupId'] === token.key);
  }, root);
}
function setAt(root, tokens, next) {
  let cursor = root;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index], last = index === tokens.length - 1;
    if (typeof token === 'object') {
      if (!Array.isArray(cursor)) return;
      if (token.kind === 'index') {
        const limit = Math.min(token.maxSlots ?? 64, 64);
        const position = token.key;
        if (!Number.isInteger(position) || position < 0 || position >= limit || cursor.length > 64) return;
        while (cursor.length <= position) {
          if (cursor.length >= limit) return;
          cursor.push({});
        }
        if (last) cursor[position] = next; else cursor = cursor[position];
        continue;
      }
      const position = token.key == null ? token.index ?? 0 : cursor.findIndex((item) => item?.[token.field?.[0] ?? 'groupId'] === token.key);
      if (position < 0) return;
      if (last) cursor[position] = next; else cursor = cursor[position];
    } else {
      if (cursor == null || typeof cursor !== 'object') return;
      if (last) cursor[token] = next;
      else { if (typeof tokens[index + 1] === 'object' && !Array.isArray(cursor[token])) cursor[token] = []; else if (cursor[token] == null || typeof cursor[token] !== 'object') cursor[token] = {}; cursor = cursor[token]; }
    }
  }
}
function linkOk(value) {
  try { const url = new URL(value); return ['https:','http:'].includes(url.protocol) && !url.username && !url.password; }
  catch { return false; }
}
function validateDraft(contract, draft, baseline = {}) {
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
const SHORTCUTS = [0, 1, 4, 8, 16];

function booleanField(field) {
  return field?.types?.includes('boolean') && !field.types.includes('string') && !field.types.includes('number');
}

function inputFor(field, value) {
  const control = document.createElement((field.kind === 'state' && field.states.length) || booleanField(field) ? 'select' : 'input');
  control.dataset.path = field.path;
  if (control.tagName === 'SELECT') {
    const options = booleanField(field) ? [['保持原值', ''], ['是(true)', 'true'], ['否(false)', 'false']] : [['保持原值', ''], ...field.states.map((state) => {
      const mapped = field.stateLabels?.[state];
      const readable = mapped && mapped !== state ? mapped : (/^[a-z0-9_-]+$/i.test(state) ? state + '（样式值）' : state);
      return [readable, state];
    })];
    for (const [label, option] of options) control.add(new Option(label, option));
    control.value = value === true ? 'true' : value === false ? 'false' : value ?? '';
  } else {
    control.type = field.types.includes('number') && !field.types.includes('string') ? 'number' : field.target === 'link' ? 'url' : 'text';
    if (field.target === 'link') control.dataset.link = field.path.split('.*.').at(-1);
    control.value = value ?? '';
    if ((field.target === 'link' || field.target === 'image') && value === null) control.dataset.cleared = '1';
    control.maxLength = 4000;
  }
  return control;
}

function readControl(field, control) {
  if (!control) return undefined;
  if (control.dataset.cleared === '1') return null;
  if (control.value === '') return undefined;
  if (control.type === 'number') return control.valueAsNumber;
  if (booleanField(field)) return control.value === 'true';
  return control.value;
}

export function visualAddress(win, element) {
  const bindings = win?.OnePageConfig?.bindings ?? {};
  const pane = win.name === 'peer' ? 'peer' : 'main';
  const end = element.closest?.('[data-device]')?.dataset.device ?? '';
  const face = element.closest?.('[data-variant-value]')?.dataset.variantValue ?? null;
  let node = element;
  while (node && node !== win.document?.documentElement) {
    const key = node.dataset?.motionRef || node.id;
    const field = key ? bindings[key]?.fields?.field || bindings[node.id]?.fields?.field : null;
    if (field?.path) {
      const names = field.path.filter((part) => typeof part === 'string');
      const slot = field.path.find((part) => part && typeof part === 'object' && (part.slotOf || Object.hasOwn(part, 'key')));
      const repeated = field.path.some((part) => part && typeof part === 'object' && (part.itemOf || part.slotOf));
      const indexed = element.closest?.('[data-row-index]');
      const rowHost = element.closest?.('[data-carousel-item]');
      const siblings = rowHost?.parentElement ? [...rowHost.parentElement.children].filter((child) => child.hasAttribute?.('data-carousel-item')) : [];
      const fromSibling = siblings.indexOf(rowHost);
      const fromId = String(node.id || '').match(/-(\d+)$/);
      const rowIndex = indexed ? Number(indexed.dataset.rowIndex) : fromSibling >= 0 ? fromSibling : fromId ? Number(fromId[1]) : null;
      const pressed = element.closest?.('[data-carousel]')?.querySelector?.('[data-carousel-page][aria-pressed="true"]');
      return {
        pane, end, face, tokens: field.path,
        kind: repeated ? 'list' : 'scalar',
        target: field.target,
        path: names.join('.'),
        listPath: repeated ? names.slice(0, -1).join('.') : null,
        slotKey: slot?.key ?? null,
        rowIndex: repeated ? rowIndex : null,
        pageIndex: pressed ? Number(pressed.dataset.carouselPage) : null,
        leaf: names.at(-1) ?? null,
      };
    }
    node = node.parentElement;
  }
  let host = element;
  while (host && host !== win.document?.documentElement) {
    const owner = bindings[host.dataset?.motionRef || host.id];
    const listPath = (owner?.data?.path ?? []).filter((part) => typeof part === 'string').join('.');
    if (listPath) {
      const dataRows = host.querySelectorAll('[data-row-index]').length;
      if (dataRows === 0) return { pane, end, kind: 'list', empty: true, listPath, path: listPath, leaf: null, rowIndex: null };
      break;
    }
    host = host.parentElement;
  }
  return null;
}

function hostedImage(value) {
  if (typeof value !== 'string' || !value) return '';
  try {
    const url = new URL(value, location.origin);
    return url.origin === location.origin && url.pathname.startsWith('/qa-preview/debug-image/') ? url.href : '';
  } catch { return ''; }
}

function slotRatio(path) {
  const frame = document.getElementById('product')?.contentWindow;
  const doc = frame?.document;
  if (!doc) return 1;
  const scope = doc.querySelector('[data-device]:not([hidden])') ?? doc;
  const nodes = Object.entries(frame.OnePageConfig?.bindings ?? {}).flatMap(([id, binding]) => {
    const joined = (binding.fields?.field?.path ?? []).filter((part) => typeof part === 'string').join('.');
    if (joined !== path.replace(/\.\*\./g, '.')) return [];
    const clones = [...scope.querySelectorAll('[data-motion-ref="' + CSS.escape(id) + '"]')];
    const direct = doc.getElementById(id);
    return [...clones, ...(direct && scope.contains(direct) ? [direct] : [])];
  });
  const sized = (node) => {
    const image = node.querySelector?.('img') || node;
    const box = image.getBoundingClientRect?.();
    if (box?.width > 1 && box?.height > 1) return { image, ratio: box.width / box.height };
    const style = frame.getComputedStyle(image);
    const width = parseFloat(style.getPropertyValue('--width') || style.width);
    const height = parseFloat(style.getPropertyValue('--height') || style.height);
    return width > 0 && height > 0 ? { image, ratio: width / height } : null;
  };
  const visible = nodes.map(sized).find((item) => item && item.image.getBoundingClientRect().width > 1);
  return (visible ?? nodes.map(sized).find(Boolean))?.ratio ?? 1;
}

export function createQaDebug({ fields, config, comments, reload, useDebugRoute = () => {}, attachImageEditor = null, onOpen = null }) {
  const contract = config.dataContract;
  let placeImage = async () => false;
  let revertLive = () => {};
  let onCommit = () => {};
  let confirmCrop = null;
  const button = fields['debug-data'];
  const panel = fields['debug-panel'];
  if (!contract?.fields?.length && !contract?.links?.length) {
    button.hidden = true;
    button.disabled = true;
    return { active:() => false, digest:() => null };
  }
  button.hidden = false;
  const body = fields['debug-body'];
  const ui = config.debugUi;
  const labelOf = (path) => {
    const label = ui?.fields?.find((field) => field.path === path)?.label;
    return label && !/^(?:undefined|null)$/i.test(label) ? label : path;
  };
  const screensOf = (path) => ui?.fields?.find((field) => field.path === path)?.screenIds ?? [];
  const scoped = Boolean(ui?.fields?.some((field) => field.screenIds?.length));
  let activeTab = 'screen';
  let followed = '';
  const tabs = document.createElement('div');
  tabs.className = 'debug-tabs';
  for (const [id, text] of [['screen', '当前屏'], ['all', '全部模块'], ['links', '跳转与外链']]) {
    const tab = document.createElement('button');
    tab.type = 'button';
    tab.dataset.debugTab = id;
    tab.textContent = text;
    tab.addEventListener('click', () => { activeTab = id; showTabs(); });
    tabs.append(tab);
  }
  const note = document.createElement('p');
  note.className = 'debug-note';
  note.hidden = true;
  note.textContent = '这一屏没有可调数据。可以改去看全部模块，或看跳转与外链。';
  const dirty = document.createElement('p');
  dirty.className = 'debug-dirty';
  dirty.hidden = true;
  dirty.textContent = '有未应用改动';
  body.append(tabs, note, dirty);
  body.addEventListener('input', () => { dirty.hidden = false; });
  function showTabs() {
    for (const tab of tabs.children) tab.setAttribute('aria-pressed', String(tab.dataset.debugTab === activeTab));
    const blocks = [...body.querySelectorAll('section')];
    for (const block of blocks) {
      const links = block.dataset.debugKind === 'links';
      const ids = (block.dataset.debugScreens || '').split(' ').filter(Boolean);
      const onScreen = !scoped || (ids.length > 0 && (!followed || ids.includes(followed)));
      block.hidden = activeTab === 'links' ? !links : links || (activeTab === 'screen' && !onScreen);
    }
    note.hidden = activeTab !== 'screen' || blocks.some((block) => block.dataset.debugKind !== 'links' && !block.hidden);
  }
  const lists = contract.fields.filter((field) => field.kind === 'list');
  const leaves = contract.fields.filter((field) => !['list', 'slots', 'object'].includes(field.kind));
  const controls = new Map();
  function section(title, screenIds = [], kind = 'module') {
    const block = document.createElement('section');
    block.dataset.debugScreens = (Array.isArray(screenIds) ? screenIds : [screenIds]).filter(Boolean).join(' ');
    block.dataset.debugKind = kind;
    const heading = document.createElement('h3');
    heading.textContent = title && !/^(?:undefined|null)$/i.test(String(title)) ? title : '分组';
    block.append(heading);
    body.append(block);
    return block;
  }
  const plainLists = [];
  const slotGroups = new Map();
  for (const list of lists) {
    const slot = list.path.match(/^(.*)\.slot:([^.]+)\./);
    if (!slot) { plainLists.push(list); continue; }
    const bucket = slotGroups.get(slot[1]) ?? [];
    bucket.push({ list, key: slot[2] });
    slotGroups.set(slot[1], bucket);
  }
  function mountList(list, block) {
    const count = document.createElement('output');
    count.dataset.listCount = list.path;
    const row = document.createElement('div');
    row.className = 'debug-row';
    const names = { 0:'空(0)', 1:'1 条', 4:'4 条', 8:'8 条', 16:'16 条' };
    for (const size of SHORTCUTS) {
      const choice = document.createElement('button');
      choice.type = 'button';
      choice.textContent = names[size];
      choice.addEventListener('click', () => { const rows = snapshotRows(list); count.value = String(size); renderRows(list, size, rows); touchList(list.path); dirty.hidden = false; });
      row.append(choice);
    }
    for (const [label, delta] of [['+', 1], ['-', -1]]) {
      const choice = document.createElement('button');
      choice.type = 'button';
      choice.textContent = label;
      choice.addEventListener('click', () => { const rows = snapshotRows(list); renderRows(list, Math.max(0, Math.min(64, Number(count.value || 0) + delta)), rows); touchList(list.path); dirty.hidden = false; });
      row.append(choice);
    }
    row.append(count);
    block.append(row);
    const rows = document.createElement('div');
    rows.dataset.listRows = list.path;
    block.append(rows);
  }
  for (const list of plainLists) {
    const block = section(labelOf(list.path), screensOf(list.path));
    mountList(list, block);
  }
  for (const [parent, entries] of slotGroups) {
    const block = section(labelOf(parent), screensOf(entries[0].list.path));
    const tabs = document.createElement('div');
    tabs.className = 'debug-tabs';
    entries.forEach((entry, index) => {
      const tab = document.createElement('button');
      tab.type = 'button';
      tab.textContent = entry.key + ' 组';
      tab.setAttribute('aria-pressed', String(index === 0));
      const panel = document.createElement('div');
      panel.hidden = index !== 0;
      tab.addEventListener('click', () => {
        for (const button of tabs.children) button.setAttribute('aria-pressed', 'false');
        tab.setAttribute('aria-pressed', 'true');
        for (const child of block.querySelectorAll('[data-slot-panel]')) child.hidden = true;
        panel.hidden = false;
      });
      panel.dataset.slotPanel = entry.key;
      mountList(entry.list, panel);
      tabs.append(tab);
      block.append(panel);
    });
    block.insertBefore(tabs, block.children[1] ?? null);
  }
  const branches = leaves.filter((field) => !field.path.includes('.*'));
  const branchGroups = new Map();
  for (const field of branches) {
    const ids = screensOf(field.path);
    const key = ids.join(' ') || 'unscoped';
    const bucket = branchGroups.get(key) ?? [];
    bucket.push(field);
    branchGroups.set(key, bucket);
  }
  for (const [key, fields] of branchGroups) {
    const ids = key === 'unscoped' ? [] : key.split(' ');
    const block = section('本屏字段', ids);
    for (const field of fields) {
      const label = document.createElement('label');
      label.textContent = labelOf(field.path);
      const control = inputFor(field);
      controls.set(field.path, control);
      label.append(control);
      if (field.target === 'image' && attachImageEditor) attachImageEditor(control, { upload: config.capabilities?.imageUpload !== false, ratio: slotRatio(field.path), label: labelOf(field.path), place: (blob) => placeImage(blob, control) });
      block.append(label);
    }
  }
  const siteLinks = (contract.links ?? []).filter((link) => link.group !== 'field');
  if (siteLinks.length) {
    const block = section('跳转与外链', [], 'links');
    const titles = { links: '按钮跳转', languageUrls: '多语言切换', social: '社媒图标' };
    for (const group of ['links', 'languageUrls', 'social']) {
      const rows = siteLinks.filter((link) => link.group === group);
      if (!rows.length) continue;
      const heading = document.createElement('h4');
      heading.textContent = titles[group];
      block.append(heading);
      for (const link of rows) {
        const known = ui?.links?.[group]?.find((item) => item.key === link.key);
        const wrap = document.createElement('article');
        wrap.className = 'debug-link';
        const head = document.createElement('div');
        head.className = 'debug-link-head';
        const name = document.createElement('span');
        name.textContent = known?.label || link.key;
        const state = document.createElement('span');
        state.className = 'debug-link-state';
        state.textContent = '未配置';
        head.append(name, state);
        const line = document.createElement('div');
        line.className = 'debug-link-line';
        const control = document.createElement('input');
        control.type = 'url';
        control.dataset.link = link.key;
        control.dataset.linkGroup = link.group;
        controls.set('link:' + link.key, control);
        control.addEventListener('input', () => { state.textContent = control.value.trim() ? '已配置' : '未配置'; });
        const clear = document.createElement('button');
        clear.type = 'button';
        clear.textContent = '清空';
        clear.addEventListener('click', () => { control.value = ''; control.dataset.cleared = '1'; control.dispatchEvent(new Event('input', { bubbles: true })); });
        control.addEventListener('input', () => { if (control.value.trim()) delete control.dataset.cleared; });
        line.append(control, clear);
        wrap.append(head, line);
        block.append(wrap);
      }
    }
  }
  function snapshotRows(list) {
    return [...body.querySelectorAll('[data-list-rows="' + CSS.escape(list.path) + '"] details')].map((item) => {
      const row = {};
      for (const control of item.querySelectorAll('[data-leaf]')) {
        const field = contract.fields.find((entry) => entry.path.startsWith(list.path) && entry.path.endsWith('.*.' + control.dataset.leaf));
        const value = readControl(field, control);
        if (value !== undefined && !Number.isNaN(value)) row[control.dataset.leaf] = value;
      }
      return row;
    });
  }
  function renderRows(list, count, rows = []) {
    const host = body.querySelector('[data-list-rows="' + CSS.escape(list.path) + '"]');
    const output = body.querySelector('[data-list-count="' + CSS.escape(list.path) + '"]');
    output.value = String(count);
    for (const button of output.parentElement?.querySelectorAll('button') ?? []) {
      const size = button.textContent === '空(0)' ? 0 : Number.parseInt(button.textContent, 10);
      button.setAttribute('aria-pressed', String(Number.isInteger(size) && size === count));
    }
    const children = contract.fields.filter((field) => field.path.startsWith(list.path + '.') && field.path.includes('.*'));
    host.replaceChildren();
    const rowLinks = (contract.links ?? []).filter((link) => link.group === 'field' && link.listPath === list.path
      && !children.some((field) => field.path.endsWith('.*.' + link.key)));
    for (let index = 0; index < count; index += 1) {
      const item = document.createElement('details');
      item.className = 'debug-card';
      if (index < 2) item.open = true;
      const summary = document.createElement('summary');
      const stateValues = new Set(children.filter((field) => field.kind === 'state').flatMap((field) => field.states ?? []));
      const preview = children.map((field) => {
        if (field.kind === 'state' || field.target === 'image' || field.target === 'link') return '';
        const value = rows[index]?.[field.path.split('.*.').at(-1)];
        return value != null && value !== '' && !stateValues.has(value) ? String(value) : '';
      }).find(Boolean);
      summary.textContent = '#' + (index + 1) + (preview ? ' · ' + preview : '');
      item.append(summary);
      for (const field of children) {
        const leaf = field.path.split('.*.').at(-1);
        const known = labelOf(field.path);
        const label = document.createElement('label');
        const shown = known && known !== field.path ? known : leaf;
        label.textContent = field.kind === 'state' && !/[\u4e00-\u9fff]/.test(shown) ? shown + ' · 样式状态' : shown;
        const control = inputFor(field, rows[index]?.[leaf]);
        control.dataset.path = field.path;
        control.dataset.listPath = list.path;
        control.dataset.row = String(index);
        control.dataset.leaf = leaf;
        control.title = field.path;
        item.append(label, control);
        if (field.target === 'image' && attachImageEditor) attachImageEditor(control, { upload: config.capabilities?.imageUpload !== false, ratio: slotRatio(field.path), label: shown, place: (blob) => placeImage(blob, control) });
      }
      for (const link of rowLinks) {
        const line = document.createElement('div');
        line.className = 'debug-link-line';
        const control = document.createElement('input');
        control.type = 'url';
        control.dataset.link = link.key;
        control.dataset.leaf = link.key;
        control.dataset.row = String(index);
        control.placeholder = '视频链接';
        const linkValue = rows[index]?.[link.key];
        control.value = linkValue ?? '';
        if (linkValue === null) control.dataset.cleared = '1';
        control.addEventListener('input', () => { if (control.value.trim()) delete control.dataset.cleared; });
        const clear = document.createElement('button');
        clear.type = 'button';
        clear.textContent = '清空';
        clear.addEventListener('click', () => { control.value = ''; control.dataset.cleared = '1'; dirty.hidden = false; });
        line.append(control, clear);
        item.append(line);
      }
      host.append(item);
    }
  }
  const touchedLists = new Set();
  const touchList = (path) => { if (path) touchedLists.add(path); };
  let lastLanguage = config.language;
  let baseData = null;
  let applySeq = 0;
  let applyTimer = 0;
  let currentPending = null;
  function writeCommitted(draft, language) {
    for (const pane of ['main', 'peer']) {
      sessionStorage.setItem('onepage-debug-active:' + config.fingerprint + ':' + language + ':' + pane, draft.base);
      sessionStorage.setItem('onepage-debug:' + config.fingerprint + ':' + language + ':' + draft.base + ':' + pane, JSON.stringify(draft));
      sessionStorage.removeItem('onepage-debug-pending:' + config.fingerprint + ':' + language + ':' + pane);
    }
  }
  function commitPending() {
    if (!currentPending) return;
    const { draft, language } = currentPending;
    clearTimeout(applyTimer);
    writeCommitted(draft, language);
    committed = { draft, language };
    activeDraft = draft;
    currentPending = null;
    dirty.hidden = true;
    fields.simulation.hidden = false;
    fields.simulation.textContent = '自定义调试数据（已应用，非正式数据）';
    onCommit();
  }
  function rollbackPending(reason) {
    if (!currentPending) return;
    const { language, panes } = currentPending;
    for (const pane of panes) sessionStorage.removeItem('onepage-debug-pending:' + config.fingerprint + ':' + language + ':' + pane);
    currentPending = null;
    clearTimeout(applyTimer);
    const states = document.getElementById('states');
    if (!committed) {
      activeDraft = null;
      useDebugRoute(false);
      if (states) states.value = originState || 'real';
      fields.simulation.hidden = true;
      fields.simulation.textContent = '';
    } else {
      activeDraft = committed.draft;
      writeCommitted(committed.draft, committed.language);
      useDebugRoute(true);
      if (states) states.value = 'debug';
      fields.simulation.hidden = false;
      fields.simulation.textContent = '自定义调试数据（已应用，非正式数据）';
      dirty.hidden = false;
    }
    fields.status.textContent = reason;
    reload();
  }
  window.addEventListener('message', (event) => {
    if (event.origin !== location.origin || !currentPending) return;
    const main = document.getElementById('product')?.contentWindow;
    const peer = document.querySelector('.qa-view iframe')?.contentWindow;
    const pane = event.source === main ? 'main' : event.source === peer ? 'peer' : null;
    if (!pane || !currentPending.panes.has(pane)) return;
    const data = event.data ?? {};
    if (data.type !== 'onepage-debug-ack' || data.fingerprint !== config.fingerprint || data.applySeq !== currentPending.seq) return;
    if (!data.ok) { rollbackPending(data.reason || '画布没有接受这次修改'); return; }
    currentPending.got.add(pane);
    if ([...currentPending.panes].every((item) => currentPending.got.has(item))) commitPending();
  });
  function currentBase() {
    const route = new URL(document.getElementById('product').src, location.href).pathname.split('/')[2];
    return route === 'debug' ? (sessionStorage.getItem('onepage-debug-base:' + config.fingerprint) || 'sample-0') : route;
  }
  async function baselineData() {
    const sample = currentBase();
    if (sample === 'real') return {};
    const response = await fetch('/product/' + sample + '/__data__', { cache:'no-store' });
    if (!response.ok) return {};
    return response.json();
  }
  function storedDraft() {
    const language = config.languages ? document.getElementById('languages')?.value : config.language;
    const raw = sessionStorage.getItem('onepage-debug:' + config.fingerprint + ':' + language + ':' + currentBase() + ':main');
    if (!raw) return null;
    try { return JSON.parse(raw); } catch { return null; }
  }
  function committedDraft() {
    if (committed?.draft?.base === currentBase()) return committed.draft;
    const saved = storedDraft();
    return saved?.base === currentBase() ? saved : null;
  }
  async function paintData(data) {
    for (const list of lists) {
      const rows = valueAt(data, list.tokens);
      renderRows(list, Array.isArray(rows) ? rows.length : 0, Array.isArray(rows) ? rows : []);
    }
    for (const field of branches) {
      const control = controls.get(field.path);
      const value = valueAt(data, field.tokens);
      if (!control) continue;
      if ((field.target === 'link' || field.target === 'image') && value === null) {
        control.value = '';
        control.dataset.cleared = '1';
      } else {
        control.value = value == null ? '' : String(value);
        delete control.dataset.cleared;
      }
    }
    const pageConfig = document.getElementById('product')?.contentWindow?.OnePageConfig ?? {};
    for (const link of siteLinks) {
      const control = controls.get('link:' + link.key);
      const raw = pageConfig[link.group]?.[link.key];
      const value = typeof raw === 'string' ? raw : (raw && typeof raw === 'object' ? raw.url ?? '' : '');
      if (!control) continue;
      control.value = value || '';
      delete control.dataset.cleared;
      const state = control.closest('.debug-link')?.querySelector('.debug-link-state');
      if (state) state.textContent = control.value.trim() ? '已配置' : '未配置';
    }
  }
  async function rememberBase() {
    baseData = await baselineData();
    return baseData;
  }
  async function fillFromBaseline() {
    await paintData(await rememberBase());
  }
  async function fillDrawer() {
    const base = await rememberBase();
    const draft = committedDraft();
    revertLive();
    if (!draft) { await paintData(base); touchedLists.clear(); return; }
    const data = structuredClone(base);
    for (const [path, rows] of Object.entries(draft.items ?? {})) {
      const field = contract.fields.find((item) => item.path === path);
      if (field && Array.isArray(rows)) setAt(data, field.tokens, structuredClone(rows));
    }
    for (const [path, value] of Object.entries(draft.values ?? {})) {
      const field = contract.fields.find((item) => item.path === path);
      if (field) setAt(data, field.tokens, value);
    }
    revertLive();
    await paintData(data);
    for (const [key, value] of Object.entries(draft.links ?? {})) {
      const control = controls.get('link:' + key);
      if (!control) continue;
      if (value === null) { control.value = ''; control.dataset.cleared = '1'; }
      else if (typeof value === 'string') { control.value = value; delete control.dataset.cleared; }
      const state = control.closest('.debug-link')?.querySelector('.debug-link-state');
      if (state) state.textContent = control.dataset.cleared === '1' || !control.value.trim() ? '未配置' : '已配置';
    }
    dirty.hidden = true;
    touchedLists.clear();
    for (const path of Object.keys(committedDraft()?.rows ?? {})) touchedLists.add(path);
  }
  function currentDraft() {
    const rows = {}, values = {}, items = {}, links = {};
    for (const list of lists) {
      const count = Number(body.querySelector('[data-list-count="' + CSS.escape(list.path) + '"]')?.value);
      const original = valueAt(baseData, list.tokens);
      const changed = Array.isArray(original) && original.length !== count;
      if (Number.isInteger(count) && (touchedLists.has(list.path) || changed)) rows[list.path] = count;
      const target = Object.hasOwn(rows, list.path) ? rows[list.path] : (Array.isArray(original) ? original.length : 0);
      if (target > 0) {
        items[list.path] = [...body.querySelectorAll('[data-list-rows="' + CSS.escape(list.path) + '"] details')].slice(0, target).map((item) => {
          const row = {};
          for (const control of item.querySelectorAll('[data-leaf]')) {
            const value = readControl(contract.fields.find((field) => field.path.endsWith('.*.' + control.dataset.leaf)), control);
            if (value !== undefined && !Number.isNaN(value)) row[control.dataset.leaf] = value;
          }
          return row;
        });
      }
    }
    for (const field of branches) {
      const value = readControl(field, controls.get(field.path));
      if (value !== undefined && !Number.isNaN(value)) values[field.path] = value;
    }
    for (const link of contract.links ?? []) {
      if (link.group === 'field') continue;
      const control = controls.get('link:' + link.key);
      const value = control?.value?.trim();
      if (control?.dataset.cleared === '1') links[link.key] = null;
      else if (value) links[link.key] = value;
    }
    return { base:currentBase(), rows, values, items, links };
  }
  let activeDraft = null;
  let committed = null;
  let originState = null;
  const setOpen = (open) => {
    button.setAttribute('aria-expanded', String(open));
    panel.hidden = !open;
    panel.inert = !open;
    panel.setAttribute('aria-hidden', String(!open));
    if (open) { onOpen?.(); comments.close(); }
    if (!open) revertLive();
  };
  button.addEventListener('click', async () => {
    const open = button.getAttribute('aria-expanded') !== 'true';
    if (open) await fillDrawer();
    setOpen(open);
  });
  fields['close-debug'].addEventListener('click', () => { button.focus(); setOpen(false); });
  async function applyDraft() {
    showError('');
    if (confirmCrop && await confirmCrop() === false) return fail(fields.status.textContent || '图片还没准备好');
    if (!baseData) await rememberBase();
    for (const control of body.querySelectorAll('[data-link]')) {
      const value = control.value.trim();
      if (value && !linkOk(value)) return fail('外链无效：' + control.dataset.link);
    }
    const draft = currentDraft();
    const data = structuredClone(baseData ?? {});
    for (const [path, count] of Object.entries(draft.rows)) {
      const field = contract.fields.find((item) => item.path === path);
      const original = valueAt(baseData, field.tokens);
      if (Array.isArray(original) && original.length === count) continue;
      let current = valueAt(data, field.tokens);
      if (!Array.isArray(current)) { current = []; setAt(data, field.tokens, current); }
      const next = current.slice(0, count);
      while (next.length < count) next.push(structuredClone(current.at(-1) ?? {}));
      setAt(data, field.tokens, next);
    }
    for (const [path, value] of Object.entries(draft.values)) {
      const field = contract.fields.find((item) => item.path === path);
      if (field) setAt(data, field.tokens, value);
    }
    for (const link of contract.links ?? []) {
      if (link.group !== 'field') continue;
      if (body.querySelector('[data-leaf="' + link.key + '"]')) continue;
      const value = controls.get('link:' + link.key)?.value?.trim();
      if (!value) continue;
      if (!linkOk(value)) return fail('外链无效：' + link.key);
      const field = contract.fields.find((item) => item.path === link.key || item.path.endsWith('.*.' + link.key));
      if (!field) return fail('外链无效：' + link.key);
      if (field.path.includes('.*.')) {
        const parent = contract.fields.find((item) => field.path.startsWith(item.path + '.*.'));
        const rows = parent ? valueAt(data, parent.tokens) : null;
        if (Array.isArray(rows)) for (const row of rows) if (row && typeof row === 'object') row[link.key] = value;
      } else setAt(data, field.tokens, value);
      draft.values[field.path] = value;
    }
    for (const [path, rows] of Object.entries(draft.items)) {
      const field = contract.fields.find((item) => item.path === path);
      const current = valueAt(data, field.tokens);
      rows.forEach((row, index) => { if (current?.[index]) Object.assign(current[index], row); });
    }
    draft.rows = Object.fromEntries(Object.entries(draft.rows).filter(([path, count]) => {
      const field = contract.fields.find((item) => item.path === path);
      const original = valueAt(baseData, field.tokens);
      return !Array.isArray(original) || original.length !== count;
    }));
    const verdict = validateDraft(contract, draft, baseData ?? {});
    if (!verdict.ok) return fail(verdict.reason);
    const hosted = [];
    const visit = (value) => { const hostedUrl = hostedImage(value); if (hostedUrl) hosted.push(hostedUrl); };
    for (const value of Object.values(draft.values ?? {})) visit(value);
    for (const rows of Object.values(draft.items ?? {})) for (const row of rows ?? []) if (row) for (const value of Object.values(row)) visit(value);
    for (const path of hosted) {
      const response = await fetch(path, { cache: 'no-store', credentials: 'same-origin' });
      if (!response.ok) return fail('上传图片已失效');
    }
    if (!committed) {
      const states = document.getElementById('states');
      if (states && states.value !== 'debug') originState = states.value;
    }
    const language = config.languages ? document.getElementById('languages').value : config.language;
    lastLanguage = language;
    sessionStorage.setItem('onepage-debug-base:' + config.fingerprint, draft.base);
    const seq = ++applySeq;
    const panes = new Set(['main', ...(document.querySelector('.qa-view iframe') ? ['peer'] : [])]);
    currentPending = { seq, panes, got: new Set(), draft, language };
    for (const pane of panes) sessionStorage.setItem('onepage-debug-pending:' + config.fingerprint + ':' + language + ':' + pane, JSON.stringify({ applySeq: seq, draft }));
    clearTimeout(applyTimer);
    applyTimer = setTimeout(() => { if (currentPending?.seq === seq) rollbackPending('画布没有确认这次修改'); }, 8000);
    fields.simulation.hidden = false;
    fields.simulation.textContent = '自定义调试数据（已应用，非正式数据）';
    const states = document.getElementById('states');
    if (![...states.options].some((option) => option.value === 'debug')) states.add(new Option('调试数据','debug'));
    states.value = 'debug';
    useDebugRoute(true);
    showError('');
    reload();
  }
  const error = document.createElement('p');
  error.className = 'debug-error';
  error.hidden = true;
  fields['apply-debug']?.parentElement?.before(error);
  const showError = (message) => {
    error.hidden = !message;
    error.textContent = message || '';
    if (message) fields.status.textContent = message;
  };
  const fail = (message) => { showError(message); return false; };
  fields['apply-debug'].addEventListener('click', () => applyDraft());
  fields['reset-debug'].addEventListener('click', () => {
    activeDraft = null;
    committed = null;
    originState = null;
    useDebugRoute(false);
    const baseKey = 'onepage-debug-base:' + config.fingerprint;
    if (document.getElementById('states').value === 'debug') document.getElementById('states').value = sessionStorage.getItem(baseKey) || 'real';
    for (const key of Object.keys(sessionStorage)) {
      if (key === baseKey || key.startsWith('onepage-debug:' + config.fingerprint + ':') || key.startsWith('onepage-debug-active:' + config.fingerprint + ':')) sessionStorage.removeItem(key);
    }
    touchedLists.clear();
    revertLive();
    showError('');
    reload();
  });
  document.getElementById('product')?.addEventListener('load', () => {
    touchedLists.clear();
    if (panel.hidden) {
      for (const host of body.querySelectorAll('[data-list-rows]')) host.replaceChildren();
    } else fillDrawer();
  });
  showTabs();
  return {
    active:() => Boolean(activeDraft),
    base:() => activeDraft?.base || sessionStorage.getItem('onepage-debug-base:' + config.fingerprint) || 'real',
    digest:() => activeDraft ? draftDigest(activeDraft) : null,
    applied:() => Boolean(committed),
    syncCommitted() {
      if (committed) writeCommitted(committed.draft, committed.language);
    },
    followScreen(id) {
      followed = id || '';
      if (activeTab === 'screen') showTabs();
    },
    async setLeaf(address, value) {
      const match = () => address.kind === 'list'
        ? [...body.querySelectorAll('[data-list-path]')].find((item) => item.dataset.listPath === address.listPath && item.dataset.leaf === address.leaf && item.dataset.row === String(address.rowIndex ?? ''))
        : controls.get(address.path) || [...body.querySelectorAll('[data-path]')].find((item) => item.dataset.path === address.path && !item.dataset.listPath);
      if (!baseData || !match()) await fillDrawer();
      if (address.kind === 'list') {
        const list = lists.find((item) => item.path === address.listPath);
        const rows = list ? snapshotRows(list) : [];
        const need = (address.rowIndex ?? 0) + 1;
        if (list && rows.length < need) {
          while (rows.length < need) rows.push({});
          renderRows(list, rows.length, rows);
          touchList(list.path);
        }
      }
      const control = match();
      if (!control) return false;
      if (value == null) { control.value = ''; control.dataset.cleared = '1'; }
      else { control.value = String(value); delete control.dataset.cleared; }
      const thumb = control.nextElementSibling?.classList.contains('image-card') ? control.nextElementSibling.querySelector('img') : null;
      if (thumb) {
        if (value == null || value === '') thumb.hidden = true;
        else { thumb.src = String(value); thumb.hidden = false; }
      }
      dirty.hidden = false;
      return true;
    },
    applyDraft,
    setPlaceImage(fn) { placeImage = fn; },
    setRevertLive(fn) { revertLive = fn; },
    setOnCommit(fn) { onCommit = fn; },
    setConfirmCrop(fn) { confirmCrop = fn; },
    showError,
    close() { setOpen(false); },
    addRow(address) {
      const list = lists.find((item) => item.path === address.listPath);
      if (!list) return null;
      renderRows(list, 1, [{}]);
      touchList(list.path);
      dirty.hidden = false;
      const leaf = contract.fields.find((field) => field.path.startsWith(list.path + '.*.') && field.target === 'text');
      return { ...address, empty: false, kind: 'list', rowIndex: 0, leaf: leaf ? leaf.path.split('.*.').at(-1) : null, path: leaf?.path ?? address.path };
    },
    replayLanguage(next) {
      if (!activeDraft || !next || next === lastLanguage) { lastLanguage = next || lastLanguage; return; }
      for (const pane of ['main', 'peer']) {
        const raw = sessionStorage.getItem('onepage-debug:' + config.fingerprint + ':' + lastLanguage + ':' + activeDraft.base + ':' + pane);
        if (!raw) continue;
        sessionStorage.setItem('onepage-debug-active:' + config.fingerprint + ':' + next + ':' + pane, activeDraft.base);
        sessionStorage.setItem('onepage-debug:' + config.fingerprint + ':' + next + ':' + activeDraft.base + ':' + pane, raw);
      }
      lastLanguage = next;
    },
  };
}
