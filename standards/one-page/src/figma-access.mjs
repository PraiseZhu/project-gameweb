import { token } from '../../figma-naming/tool/src/figma.mjs';
import { StoppedError } from './stopped.mjs';

const API = 'https://api.figma.com';
export const DEFAULT_TIMEOUT_MS = 20_000;

function readToken(tokenValue) {
  if (tokenValue != null && String(tokenValue) !== '') {
    const value = String(tokenValue);
    if (/^figd_x+$/.test(value)) {
      throw new StoppedError(
        'token-missing',
        '未配置 FIGMA_ACCESS_TOKEN。请在 standards/figma-naming/tool/.env 写入有效 token 后重试。',
      );
    }
    return value;
  }
  try {
    return token();
  } catch {
    throw new StoppedError(
      'token-missing',
      '未配置 FIGMA_ACCESS_TOKEN。请在 standards/figma-naming/tool/.env 写入有效 token 后重试。',
    );
  }
}

function abortError() {
  const err = new Error('aborted');
  err.name = 'AbortError';
  return err;
}

function waitForAbort(signal) {
  return new Promise((_, reject) => {
    const fail = () => reject(abortError());
    if (signal.aborted) {
      fail();
      return;
    }
    signal.addEventListener('abort', fail, { once: true });
  });
}

async function readJson(res, signal) {
  return Promise.race([res.json(), waitForAbort(signal)]);
}

function canvasFromNodes(data, nodeId) {
  const document = data.nodes?.[nodeId]?.document;
  if (!document) {
    throw new StoppedError(
      'http-404',
      'Figma 文件或节点不存在。请核对链接里的 fileKey 与 node-id 是否仍有效。',
    );
  }
  if (document.type === 'FRAME') {
    throw new StoppedError(
      'not-canvas',
      '这个 node 是 Frame，不是页面（CANVAS）。请改给 Figma 左侧页面链接，不要用画布里的 Frame。本命令不会自动上找页面。',
    );
  }
  if (document.type !== 'CANVAS') {
    throw new StoppedError(
      'not-canvas',
      `这个 node 是 ${document.type}，不是页面（CANVAS）。请改给 Figma 左侧页面链接。本命令不会自动上找页面。`,
    );
  }
  if (data.version == null || String(data.version) === '') {
    throw new StoppedError('no-version', 'Figma 没有返回文件 version。请稍后重试。');
  }
  return {
    fileVersion: String(data.version),
    nodeType: document.type,
    nodeName: document.name ?? '',
    document,
  };
}

async function figmaGet(path, { fetchImpl, timeoutMs, tokenValue, redirect }) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    let res;
    try {
      res = await fetchImpl(`${API}${path}`, {
        headers: { 'X-Figma-Token': tokenValue },
        signal: ac.signal,
        redirect,
      });
    } catch (err) {
      if (ac.signal.aborted || err?.name === 'AbortError') {
        throw new StoppedError('timeout', '访问 Figma 网络超时。请检查网络后重试。');
      }
      throw new StoppedError('network', '无法连接 Figma。请检查网络后重试。');
    }

    if (res.status === 401) {
      throw new StoppedError(
        'http-401',
        'Figma token 已过期或无效。请到 Figma 重新生成 Personal Access Token，写入 standards/figma-naming/tool/.env 的 FIGMA_ACCESS_TOKEN 后重试。',
      );
    }
    if (res.status === 403) {
      throw new StoppedError(
        'http-403',
        '当前 token 对该文件没有权限。请让文件所有者开通访问，或更换有权限的 token 后重试。',
      );
    }
    if (res.status === 404) {
      throw new StoppedError(
        'http-404',
        'Figma 文件或节点不存在。请核对链接里的 fileKey 与 node-id 是否仍有效。',
      );
    }
    if (!res.ok) {
      throw new StoppedError(
        `http-${res.status}`,
        `访问 Figma 失败（HTTP ${res.status}）。请稍后重试。`,
      );
    }

    try {
      return await readJson(res, ac.signal);
    } catch (err) {
      if (ac.signal.aborted || err?.name === 'AbortError') {
        throw new StoppedError('timeout', '访问 Figma 网络超时。请检查网络后重试。');
      }
      throw new StoppedError('network', '无法连接 Figma。请检查网络后重试。');
    }
  } finally {
    clearTimeout(timer);
  }
}

export async function probeFigmaPage({
  fileKey,
  nodeId,
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  tokenValue,
} = {}) {
  const secret = readToken(tokenValue);
  const path = `/v1/files/${encodeURIComponent(fileKey)}/nodes?ids=${encodeURIComponent(nodeId)}&depth=1`;
  const data = await figmaGet(path, { fetchImpl, timeoutMs, tokenValue: secret });
  const canvas = canvasFromNodes(data, nodeId);
  return {
    fileVersion: canvas.fileVersion,
    nodeType: canvas.nodeType,
    nodeName: canvas.nodeName,
  };
}

export async function fetchFigmaSnapshot({
  fileKey,
  nodeId,
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  tokenValue,
  fileVersion,
} = {}) {
  const secret = readToken(tokenValue);
  const path = `/v1/files/${encodeURIComponent(fileKey)}/nodes?ids=${encodeURIComponent(nodeId)}&geometry=paths`;
  const query = fileVersion ? '&version=' + encodeURIComponent(fileVersion) : '';
  const data = await figmaGet(path + query, { fetchImpl, timeoutMs, tokenValue: secret, redirect: fileVersion ? 'error' : undefined });
  return canvasFromNodes(data, nodeId);
}

export async function fetchFigmaRender({ fileKey, fileVersion, nodeId, format, absoluteBounds,
  fetchImpl = globalThis.fetch, timeoutMs = DEFAULT_TIMEOUT_MS, tokenValue }) {
  const secret = readToken(tokenValue);
  const query = new URLSearchParams({ ids: nodeId, version: fileVersion, format, scale: '1',
    contents_only: 'true', use_absolute_bounds: String(absoluteBounds), svg_outline_text: 'true' });
  const data = await figmaGet('/v1/images/' + encodeURIComponent(fileKey) + '?' + query,
    { fetchImpl, timeoutMs, tokenValue: secret, redirect: 'error' });
  const address = data?.images?.[nodeId];
  const url = typeof address === 'string' && URL.canParse(address) ? new URL(address) : null;
  if (data?.err || url?.protocol !== 'https:' || url.username || url.password) {
    throw new StoppedError('render-missing', 'Figma 没有返回有效的素材导出地址。');
  }
  try {
    const response = await fetchImpl(url.href, { signal: AbortSignal.timeout(timeoutMs), redirect: 'error' });
    if (!response.ok) throw new Error();
    return Buffer.from(await response.arrayBuffer());
  } catch {
    throw new StoppedError('render-download', '无法下载 Figma 导出素材。');
  }
}

export async function fetchFigmaRenderBatch({ fileKey, fileVersion, nodeIds, format, absoluteBounds,
  fetchImpl = globalThis.fetch, timeoutMs = 120_000, tokenValue, chunkSize = 40, concurrency = 8 }) {
  const secret = readToken(tokenValue);
  const unique = [...new Set(nodeIds)].filter(Boolean);
  const results = new Map();
  if (!unique.length) return results;
  const urls = new Map();
  for (let i = 0; i < unique.length; i += chunkSize) {
    const chunk = unique.slice(i, i + chunkSize);
    const query = new URLSearchParams({ ids: chunk.join(','), version: fileVersion, format, scale: '1',
      contents_only: 'true', use_absolute_bounds: String(absoluteBounds), svg_outline_text: 'true' });
    const data = await figmaGet('/v1/images/' + encodeURIComponent(fileKey) + '?' + query,
      { fetchImpl, timeoutMs, tokenValue: secret, redirect: 'error' });
    if (data?.err) throw new StoppedError('render-missing', 'Figma 批量导出返回错误。');
    for (const id of chunk) {
      const address = data?.images?.[id];
      const url = typeof address === 'string' && URL.canParse(address) ? new URL(address) : null;
      if (url?.protocol === 'https:' && !url.username && !url.password) urls.set(id, url.href);
    }
  }
  const entries = [...urls.entries()];
  let cursor = 0;
  async function worker() {
    while (cursor < entries.length) {
      const idx = cursor++;
      const [id, href] = entries[idx];
      let lastErr;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const response = await fetchImpl(href, { signal: AbortSignal.timeout(timeoutMs), redirect: 'error' });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          results.set(id, Buffer.from(await response.arrayBuffer()));
          lastErr = null;
          break;
        } catch (err) {
          lastErr = err;
          await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
        }
      }
      if (lastErr) throw new StoppedError('render-download', `无法下载 Figma 导出素材：${id}`);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, entries.length) }, () => worker()));
  return results;
}
