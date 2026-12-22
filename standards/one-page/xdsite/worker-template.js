function debugAdapterSource(contract, fingerprint) {
  if (!contract?.fields?.length || !/^[a-f0-9]{64}$/.test(fingerprint ?? '')) return '';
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
      if (!Array.isArray(current) && value === 0) continue;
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
      if (pending) window.parent?.postMessage({ type: 'onepage-debug-ack', fingerprint, applySeq: pending.applySeq ?? null, ok: Boolean(verdict?.ok), reason: verdict?.reason ?? '' }, location.origin);
      if (!verdict?.ok) return Response.json(null, { status: 422 });
      for (const [group, values] of Object.entries(verdict.links)) {
        const target = config[group];
        if (!target) continue;
        for (const [key, value] of Object.entries(values)) if (Object.hasOwn(target, key)) target[key] = value;
      }
      return Response.json(verdict.data, { headers: { 'Cache-Control': 'no-store' } });
    };
  }
  return '\n;(' + install.toString() + ')(' + JSON.stringify(contract) + ',' + JSON.stringify(fingerprint) + ',' + validateDraft.toString() + ');\n';
}

const qa = '/qa-preview/';
// 白名单由 xdsite:build 按本轮实际产出的 qa-preview 文件清单生成（占位符在构建时替换）。
// 缺一个被 import 的模块（如 qa-waivers.mjs）就会让整个模块图 404、QA 壳全空——
// 曾有手抄清单漏项的线上事故，故不再手抄维护。
const qaFiles = new Set(['',/*QA_FILES*/'index.html']);
const hiddenQaFiles = new Set(['samples.json']);

// 缓存口径（issue #253-perf / xdsite-first-load）：同事第一次打开链接就要快，回访更要秒开。
// - 内容哈希文件名的产物资产（pc-<sha64>.webp 等）：内容永不变，immutable 一年，回访零请求。
// - QA 壳文件：每次部署是整包替换、同站同路径不会换内容，同样 immutable——
//   壳自身的 mjs 依赖链（5+ 个串行 import）在回访时整个不再走网络。
// - 其余产品路径（html/css/js/config）：no-cache + 透传 ASSETS ETag，回访按 304 重验证，
//   一个 RTT 换正确性，不再全量重下。
// 注意：immutable 依赖「同 URL 内容永不变」。xd-sites 静态资产按内容寻址（etags 随内容变），
// 但 URL 路径不变——若极端情况下平台原地覆盖同路径内容，immutable 会延后生效到 max-age 结束。
// 部署以整轮替换为约定（xdsite-manifest 指纹绑定全部文件 SHA），接受这个前提。
const IMMUTABLE = 'public, max-age=31536000, immutable';
const hashedAssetName = (path) => /^assets\/(?:pc|mobile)-[a-f0-9]{64}\.webp$/.test(path);
function cacheable(response, control) {
  if (!response.ok) return response;
  const headers = new Headers(response.headers);
  headers.set('Cache-Control', control);
  return new Response(response.body, { status: response.status, headers });
}

const COMMENTS_API = '/api/qa-comments';
const MAX_COMMENT_BODY = 4000;
const MAX_COMMENT_PAYLOAD = 160000;
const MAX_REPLIES = 30;
const MAX_META_JSON = 12000;

function commentJson(data, status = 200) {
  return Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
}

function validCommentId(id) {
  return typeof id === 'string' && /^[a-zA-Z0-9_-]{8,100}$/.test(id);
}

function validReplies(replies) {
  if (replies == null) return true;
  if (!Array.isArray(replies) || replies.length > MAX_REPLIES) return false;
  const ids = new Set();
  return replies.every((item) => item && validCommentId(item.id) && !ids.has(item.id)
    && (ids.add(item.id), true)
    && typeof item.body === 'string' && item.body.trim().length > 0 && item.body.length <= MAX_COMMENT_BODY
    && Number.isFinite(Number(item.createdAt)));
}

function mergeReplies(previous, incoming, user, now) {
  const byId = new Map();
  for (const item of previous || []) {
    if (item && validCommentId(item.id)) byId.set(item.id, item);
  }
  for (const item of incoming || []) {
    if (!item || !validCommentId(item.id) || byId.has(item.id)) continue;
    byId.set(item.id, {
      id: item.id,
      body: String(item.body).trim(),
      createdAt: Number(item.createdAt) || now,
      author: { id: String(user.id), name: typeof user.name === 'string' && user.name.trim() ? user.name.trim().slice(0, 80) : '同事' },
    });
  }
  return [...byId.values()].sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
}

function unionReplies(left, right) {
  const byId = new Map();
  for (const item of [...(left || []), ...(right || [])]) {
    if (item && validCommentId(item.id) && !byId.has(item.id)) byId.set(item.id, item);
  }
  return [...byId.values()].sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id)).slice(0, MAX_REPLIES);
}

function validReplyRecord(row, pageKey) {
  return row && row.pageKey === pageKey && validCommentId(row.parentId) && validCommentId(row.id)
    && typeof row.body === 'string' && row.body.trim().length > 0 && row.body.length <= MAX_COMMENT_BODY
    && Number.isFinite(Number(row.createdAt));
}

function replyRecordKey(prefix, commentId, replyId) {
  return prefix + commentId + '/r/' + replyId;
}

function validViewport(viewport) {
  if (viewport == null) return true;
  if (typeof viewport !== 'object' || Array.isArray(viewport)) return false;
  return ['width', 'height'].every((key) => viewport[key] == null || (Number.isFinite(Number(viewport[key])) && Number(viewport[key]) > 0 && Number(viewport[key]) <= 10000));
}

function validCommentMeta(meta) {
  if (meta == null) return true;
  if (typeof meta !== 'object' || Array.isArray(meta)) return false;
  try {
    if (JSON.stringify(meta).length > MAX_META_JSON) return false;
  } catch {
    return false;
  }
  if (meta.version != null && (!Number.isSafeInteger(meta.version) || meta.version <= 0)) return false;
  if (meta.lang != null && (typeof meta.lang !== 'string' || meta.lang.length > 40)) return false;
  if (meta.end != null && !['pc', 'mobile'].includes(meta.end)) return false;
  if (meta.screen != null && (typeof meta.screen !== 'string' || meta.screen.length > 200)) return false;
  if (meta.overlayId != null && (typeof meta.overlayId !== 'string' || meta.overlayId.length > 200)) return false;
  if (meta.debugDraftDigest != null && (typeof meta.debugDraftDigest !== 'string' || !/^[a-f0-9]{8}$/.test(meta.debugDraftDigest))) return false;
  if (meta.location != null && (typeof meta.location !== 'object' || Array.isArray(meta.location))) return false;
  return true;
}

function validCommentCore(row, pageKey) {
  return row && row.pageKey === pageKey && validCommentId(row.id) && typeof row.body === 'string'
    && row.body.trim().length > 0 && row.body.length <= MAX_COMMENT_BODY
    && row.context && ['lang', 'region', 'state', 'composition'].every((key) =>
      typeof row.context[key] === 'string' && row.context[key].length <= 200)
    && row.anchor && Array.isArray(row.anchor.path) && row.anchor.path.length > 0 && row.anchor.path.length <= 50
    && row.anchor.path.every((part) => typeof part === 'string' && part.length > 0 && part.length <= 300)
    && ['u', 'v'].every((key) => Number.isFinite(row.anchor[key]) && row.anchor[key] >= 0 && row.anchor[key] <= 1)
    && typeof row.resolved === 'boolean'
    && validViewport(row.viewport)
    && validCommentMeta(row.meta);
}

function validCommentRow(row, pageKey) {
  return validCommentCore(row, pageKey) && validReplies(row.replies);
}

async function commentPrefixFor(pageKey, version = 'v3') {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(pageKey));
  return 'qa-comments/' + version + '/' + Array.from(new Uint8Array(digest), (x) => x.toString(16).padStart(2, '0')).join('') + '/';
}

async function listCommentPrefix(kv, prefix) {
  const keys = [];
  const timings = { listMs: 0, getMs: 0, pages: 0, keys: 0 };
  const limit = 100 + Math.floor(Date.now() / 1000) % 100;
  timings.limit = limit;
  let cursor;
  const seenCursors = new Set();
  do {
    const started = Date.now();
    const result = await kv.list({ prefix, limit, ...(cursor ? { cursor } : {}) });
    timings.listMs += Date.now() - started;
    timings.pages += 1;
    const batch = (result.keys || []).filter((key) => key.name !== prefix + '__index');
    keys.push(...batch);
    timings.keys += batch.length;
    cursor = result.list_complete ? undefined : result.cursor;
    if (!result.list_complete && (!cursor || seenCursors.has(cursor))) throw new Error('incomplete_listing');
    if (cursor) seenCursors.add(cursor);
  } while (cursor);
  return { keys, timings };
}

async function loadReplyRecords(kv, pageKey, commentId) {
  const prefixes = await Promise.all(['v2', 'v3'].map((version) => commentPrefixFor(pageKey, version)));
  const stored = [];
  for (const prefix of prefixes) {
    const { keys } = await listCommentPrefix(kv, prefix + commentId + '/r/');
    for (const key of keys) {
      const item = await kv.get(key.name, { type: 'json' });
      if (validReplyRecord(item, pageKey) && item.parentId === commentId) stored.push(item);
    }
  }
  return stored;
}

async function readListedComments(kv, pageKey, prefix) {
  const { keys, timings } = await listCommentPrefix(kv, prefix);
  const started = Date.now();
  const commentKeys = keys.filter((key) => !key.name.slice(prefix.length).includes('/r/'));
  const replyKeys = keys.filter((key) => key.name.slice(prefix.length).includes('/r/'));
  const comments = [];
  const replies = [];
  for (let i = 0; i < commentKeys.length; i += 20) {
    const batch = await Promise.all(commentKeys.slice(i, i + 20).map((key) => kv.get(key.name, { type: 'json' })));
    comments.push(...batch.filter((row) => validCommentCore(row, pageKey)));
  }
  for (let i = 0; i < replyKeys.length; i += 20) {
    const batch = await Promise.all(replyKeys.slice(i, i + 20).map((key) => kv.get(key.name, { type: 'json' })));
    replies.push(...batch.filter((item) => validReplyRecord(item, pageKey)));
  }
  timings.getMs = Date.now() - started;
  return { rows: comments, replies, timings };
}

async function readComments(kv, pageKey) {
  const results = await Promise.all(['v2', 'v3'].map(async (version) => ({
    version,
    ...await readListedComments(kv, pageKey, await commentPrefixFor(pageKey, version)),
  })));
  const byId = new Map();
  for (const result of results) for (const row of result.rows) {
    const previous = byId.get(row.id);
    if (!previous || Number(row.updatedAt || 0) >= Number(previous.updatedAt || 0)) byId.set(row.id, row);
  }
  const storedByParent = new Map();
  for (const result of results) for (const item of result.replies || []) {
    const list = storedByParent.get(item.parentId) || [];
    list.push(item);
    storedByParent.set(item.parentId, list);
  }
  for (const row of byId.values()) {
    const stored = storedByParent.get(row.id) || [];
    row.replies = unionReplies(validReplies(row.replies) ? row.replies : [], stored.map((item) => ({
      id: item.id, body: item.body, createdAt: item.createdAt, author: item.author,
    })));
  }
  return {
    rows: [...byId.values()],
    source: 'independent-keys',
    timings: results.map(({ version, timings }) => ({ version, ...timings })),
  };
}

// One key per comment: concurrent writers cannot overwrite a shared array.
export async function handleComments(request, kv, user) {
  const url = new URL(request.url);
  const pageKey = url.searchParams.get('pageKey') || '';
  if (!pageKey || pageKey.length > 300) return commentJson({ error: 'invalid_page_key' }, 400);
  if (request.method === 'GET') {
    const startedAt = Date.now();
    const result = await readComments(kv, pageKey);
    const comments = result.rows;
    comments.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
    return commentJson({
      comments,
      durable: true,
      transport: 'poll',
      pollIntervalMs: 1000,
      source: result.source,
      timings: result.timings,
      readMs: Date.now() - startedAt,
    });
  }
  if (request.method !== 'POST') return commentJson({ error: 'method_not_allowed' }, 405);
  const raw = await request.text();
  if (raw.length > MAX_COMMENT_PAYLOAD) return commentJson({ error: 'comment_too_large' }, 413);
  let input;
  try { input = JSON.parse(raw); } catch { return commentJson({ error: 'invalid_json' }, 400); }
  if (!validCommentRow(input, pageKey)) return commentJson({ error: 'invalid_comment' }, 422);
  const prefix = await commentPrefixFor(pageKey, 'v3');
  const key = prefix + input.id;
  const previous = await kv.get(key, { type: 'json' })
    || await kv.get(await commentPrefixFor(pageKey, 'v2') + input.id, { type: 'json' });
  const now = Date.now();
  const storedReplies = await loadReplyRecords(kv, pageKey, input.id);
  const existingReplies = unionReplies(previous && validReplies(previous.replies) ? previous.replies : [], storedReplies);
  const incomingReplies = mergeReplies([], input.replies, user, now);
  const merged = mergeReplies(existingReplies, input.replies, user, now);
  if (merged.length > MAX_REPLIES) return commentJson({ error: 'too_many_replies' }, 422);
  const author = { id: String(user.id), name: typeof user.name === 'string' && user.name.trim() ? user.name.trim().slice(0, 80) : '同事' };
  const comment = previous ? {
    ...previous,
    resolved: input.resolved,
    replies: merged,
    updatedAt: now,
  } : {
    id: input.id,
    pageKey,
    body: input.body.trim(),
    context: input.context,
    anchor: input.anchor,
    viewport: input.viewport ?? null,
    ...(input.meta ? { meta: input.meta } : {}),
    createdAt: now,
    updatedAt: now,
    resolved: input.resolved,
    replies: incomingReplies,
    author,
  };
  comment.replies = merged;
  await kv.put(key, comment, { type: 'json' });
  for (const item of incomingReplies) {
    if (existingReplies.some((reply) => reply.id === item.id)) continue;
    await kv.put(replyRecordKey(prefix, input.id, item.id), {
      id: item.id, parentId: input.id, pageKey, body: item.body, createdAt: item.createdAt, author: item.author,
    }, { type: 'json' });
  }
  return commentJson({ comment, durable: true });
}

let cachedWorkerSdk = null;
async function loadWorkerSdk() {
  if (cachedWorkerSdk) return cachedWorkerSdk;
  try {
    const mod = await import('@xd-cell/worker-sdk');
    if (typeof mod?.createRuntime === 'function' && typeof mod?.getCurrentUser === 'function') {
      cachedWorkerSdk = mod;
      return mod;
    }
    return null;
  } catch {
    return null;
  }
}

export function createWorker({ getSdk = loadWorkerSdk } = {}) {
  return {
    async fetch(request, env) {
      const url = new URL(request.url);
      const apiPath = url.pathname.replace(/\/$/, '');
      if (apiPath === COMMENTS_API) {
        try {
          const sdk = await getSdk();
          if (!sdk || typeof sdk.getCurrentUser !== 'function' || typeof sdk.createRuntime !== 'function') {
            return commentJson({ error: 'shared_storage_unavailable' }, 503);
          }
          const user = await sdk.getCurrentUser(request);
          if (!user || user.id == null || String(user.id).trim() === '') {
            return commentJson({ error: 'login_required' }, 401);
          }
          const runtime = sdk.createRuntime({ request, env });
          const kv = runtime?.kv;
          if (!kv || typeof kv.get !== 'function' || typeof kv.put !== 'function' || typeof kv.list !== 'function') {
            return commentJson({ error: 'shared_storage_unavailable' }, 503);
          }
          return await handleComments(request, kv, user);
        } catch {
          // A local isolate Map is not shared storage. Fail visibly; never pretend.
          return commentJson({ error: 'shared_storage_unavailable' }, 503);
        }
      }
      if (apiPath.startsWith(COMMENTS_API + '/')) return commentJson({ error: 'not_found' }, 404);
      if (url.pathname === '/qa-preview/debug-image' || url.pathname.startsWith('/qa-preview/debug-image/')) {
        return new Response(JSON.stringify({ error:'image-upload-disabled' }), { status:501, headers:{ 'content-type':'application/json', 'cache-control':'no-store' } });
      }
      if (!['GET','HEAD'].includes(request.method)) return new Response(null,{ status:405 });
      if (url.pathname === '/') return Response.redirect(new URL(qa + url.search,url),302);
      const asset = (path, method = request.method) => env.ASSETS.fetch(new Request(new URL(path,url),{ method,headers:request.headers }));
      if (url.pathname.startsWith(qa)) {
        const name = url.pathname.slice(qa.length);
        if (!qaFiles.has(name) || hiddenQaFiles.has(name)) return new Response(null,{ status:404 });
        const upstream = await asset(url.pathname === qa ? qa + 'index.html' : url.pathname);
        const response = new Response(upstream.body,upstream);
        response.headers.set('Content-Security-Policy',"default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'");
        response.headers.set('X-Content-Type-Options','nosniff');
        response.headers.set('Referrer-Policy','no-referrer');
        if (upstream.ok) response.headers.set('Cache-Control', IMMUTABLE);
        return response;
      }
      const route = /^\/product\/(real|sample-(0|[1-9]\d*)|debug)\/(.+)$/.exec(url.pathname);
      if (!route || route[1] === 'debug' && route[3] === '__data__' || url.search || !route[3].split('/').every((part) => {
        try { return /^[^/\\\x00-\x1f]+$/.test(decodeURIComponent(part)) && !['.','..'].includes(decodeURIComponent(part)); }
        catch { return false; }
      })) return new Response(null,{ status:404 });
      const [,state,index,path] = route;
      let sample;
      if (state !== 'real' && state !== 'debug') {
        const response = await asset(qa + 'samples.json','GET');
        if (!response.ok) return new Response(null,{ status:503 });
        sample = (await response.json())[Number(index)];
        if (!sample || sample.testData !== true) return new Response(null,{ status:404 });
      }
      if (path === '__data__') {
        if (!sample) return new Response(null,{ status:404 });
        const status = ['missing','404'].includes(sample.state) ? 404 : sample.state === 'failure' ? 503 : 200;
        return new Response(request.method === 'HEAD' ? null : JSON.stringify(sample.data ?? null),{
          status,headers:{ 'Content-Type':'application/json','Cache-Control':'no-store' },
        });
      }
      const debugScript = state === 'debug' && request.method === 'GET' && /^js\/config(?:-[a-z]+)?\.js$/.test(path);
      const rewrite = sample && /^js\/config(?:-[a-z]+)?\.js$/.test(path) && request.method === 'GET';
      const response = await asset('/product/' + path);
      const headers = new Headers(response.headers);
      headers.set('Content-Security-Policy',"frame-ancestors 'self'; object-src 'none'; base-uri 'none'");
      headers.set('Referrer-Policy','no-referrer');
      headers.set('X-Content-Type-Options','nosniff');
      if (!response.ok || (!debugScript && !rewrite)) {
        // 直通路径：哈希资产 immutable；其余（html/css/js/config）no-cache 保留上游 ETag，回访 304。
        headers.set('Cache-Control', hashedAssetName(path) ? IMMUTABLE : 'no-cache');
        return new Response(response.body,{ status:response.status,headers });
      }
      // 重写路径（sample/debug 的 config.js）：响应体被改写，上游 ETag 不再代表内容，
      // 继续删除 etag + no-store，避免错误的 304 让浏览器拿到对不上状态的内容。
      // 真实配置（state=real）不走这里——它走上方直通路径的 no-cache+ETag，回访可 304。
      headers.delete('content-length');
      headers.delete('content-encoding');
      headers.delete('etag');
      headers.set('Cache-Control','no-store');
      let suffix = '';
      if (rewrite) {
        const dataUrl = sample.state === 'missing' ? 'null' : 'location.origin + ' + JSON.stringify('/product/' + state + '/__data__');
        suffix = '\nwindow.OnePageConfig.dataUrl = ' + dataUrl + ';\n';
      }
      if (debugScript) {
        const configuration = await asset(qa + 'config.json','GET');
        if (!configuration.ok) return new Response(null,{ status:503 });
        const { dataContract, fingerprint } = await configuration.json();
        suffix += '\n' + debugAdapterSource(dataContract, fingerprint);
      }
      return new Response(await response.text() + suffix,{ status:response.status,headers });
    },
  };
}

export default createWorker();
