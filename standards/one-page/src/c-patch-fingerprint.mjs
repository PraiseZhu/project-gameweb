import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sha256Hex } from './canonical.mjs';
import { byteDigest, isDigest } from './handoff-check.mjs';

const MAX_REPORTED_PATHS = 10;

export function safeDeliveryPath(path) {
  if (typeof path !== 'string' || !path || Buffer.from(path, 'utf8').toString('utf8') !== path) return false;
  return path.split('/').every((part) => part.length > 0 && part !== '.' && part !== '..'
    && !/[\\:\p{Cc}<>"|?*]/u.test(part));
}

function formatPathList(paths) {
  if (paths.length <= MAX_REPORTED_PATHS) return paths.join(', ');
  return paths.slice(0, MAX_REPORTED_PATHS).join(', ') + ` 等共 ${paths.length} 项`;
}

export function readRegularFileBytes(root, relPath, { allowEmpty = false } = {}) {
  if (typeof root !== 'string' || !root || !lstatSync(root).isDirectory() || lstatSync(root).isSymbolicLink()) {
    throw new Error('交付目录必须是普通目录；必须重新验收');
  }
  if (!safeDeliveryPath(relPath)) {
    throw new Error('交付路径非法：' + relPath + '；必须重新验收');
  }
  const parts = relPath.split('/');
  let target = root;
  for (let index = 0; index < parts.length; index++) {
    target = join(target, parts[index]);
    const stat = lstatSync(target);
    if (stat.isSymbolicLink()) {
      throw new Error('交付目录仅允许普通文件与目录（拒绝符号链接）：' + relPath + '；必须重新验收');
    }
    const isLast = index === parts.length - 1;
    if (!(isLast ? stat.isFile() : stat.isDirectory())) {
      throw new Error('交付目录仅允许普通文件与目录：' + relPath + '；必须重新验收');
    }
  }
  const openFlags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
  const fd = openSync(target, openFlags);
  try {
    if (!fstatSync(fd).isFile()) {
      throw new Error('交付目录仅允许普通文件与目录：' + relPath + '；必须重新验收');
    }
    const bytes = readFileSync(fd);
    if (!allowEmpty && bytes.length === 0) {
      throw new Error('交付文件为空：' + relPath + '；必须重新验收');
    }
    return bytes;
  } finally {
    closeSync(fd);
  }
}

export function snapshotDeliveryFiles(root, { prefix = '', ignore = [], allowEmpty = false, allowEmptyDirs = false } = {}) {
  if (typeof root !== 'string' || !root) {
    throw new Error('缺交付目录路径；必须重新验收');
  }
  let rootStat;
  try {
    rootStat = lstatSync(root);
  } catch (error) {
    throw new Error('交付目录不存在或无法访问：' + error.message + '；必须重新验收', { cause: error });
  }
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
    throw new Error('交付目录必须是普通目录（拒绝符号链接）；必须重新验收');
  }
  const ignoreSet = new Set(ignore);
  const entries = [];
  const emptyDirs = [];

  function walk(relDir) {
    const absDir = relDir ? join(root, relDir) : root;
    const names = readdirSync(absDir).sort();
    let count = 0;
    for (const name of names) {
      const rel = relDir ? relDir + '/' + name : name;
      const key = prefix + rel;
      if (ignoreSet.has(rel) || ignoreSet.has(key)) continue;
      if (!safeDeliveryPath(rel)) {
        throw new Error('交付路径非法：' + key + '；必须重新验收');
      }
      const stat = lstatSync(join(root, rel));
      if (stat.isSymbolicLink()) {
        throw new Error('交付目录仅允许普通文件与目录（拒绝符号链接）：' + key + '；必须重新验收');
      }
      if (stat.isDirectory()) {
        const nestedCount = walk(rel);
        if (nestedCount === 0) {
          if (!allowEmptyDirs) {
            throw new Error('交付目录存在空目录：' + key + '；必须重新验收');
          }
          emptyDirs.push(key);
        }
        count += nestedCount;
      } else if (stat.isFile()) {
        const bytes = readRegularFileBytes(root, rel, { allowEmpty });
        entries.push([key, { bytes: bytes.length, sha256: byteDigest(bytes) }]);
        count += 1;
      } else {
        throw new Error('交付目录仅允许普通文件与目录：' + key + '；必须重新验收');
      }
    }
    return count;
  }

  walk('');
  entries.sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
  const files = Object.fromEntries(entries);
  return { files, manifestSha256: sha256Hex(files), emptyDirs };
}

export function validateFileManifest(expected, { label = '交付清单', requireNonEmpty = true } = {}) {
  if (!expected || typeof expected !== 'object' || Array.isArray(expected)) {
    throw new Error(label + ' 不是合法的逐文件 SHA-256 清单；必须重新验收');
  }
  const keys = Object.keys(expected).sort();
  if (requireNonEmpty && keys.length === 0) {
    throw new Error(label + ' 不能为空；必须重新验收');
  }
  const normalized = {};
  for (const key of keys) {
    if (!safeDeliveryPath(key)) {
      throw new Error(label + ' 包含非法路径：' + key + '；必须重新验收');
    }
    const row = expected[key];
    if (!row || typeof row !== 'object' || Array.isArray(row)
      || !Number.isSafeInteger(row.bytes) || row.bytes <= 0 || !isDigest(row.sha256)) {
      throw new Error(label + ' 条目缺有效字节数或 SHA-256：' + key + '；必须重新验收');
    }
    normalized[key] = { bytes: row.bytes, sha256: row.sha256 };
  }
  return normalized;
}

export function diffDeliveryFiles(actual, expected) {
  const actualObj = actual && typeof actual === 'object' && !Array.isArray(actual) ? actual : {};
  const expectedObj = expected && typeof expected === 'object' && !Array.isArray(expected) ? expected : {};
  const actualKeys = Object.keys(actualObj).sort();
  const expectedKeys = Object.keys(expectedObj).sort();
  const modified = [];
  const added = [];
  const missing = [];
  for (const key of expectedKeys) {
    if (!Object.hasOwn(actualObj, key)) {
      missing.push(key);
      continue;
    }
    const row = actualObj[key];
    if (!row || typeof row !== 'object' || Array.isArray(row)
      || row.bytes !== expectedObj[key].bytes || row.sha256 !== expectedObj[key].sha256) {
      modified.push(key);
    }
  }
  for (const key of actualKeys) {
    if (!Object.hasOwn(expectedObj, key)) added.push(key);
  }
  return {
    ok: modified.length === 0 && added.length === 0 && missing.length === 0,
    modified,
    added,
    missing,
  };
}

export function formatDriftDetail(diff) {
  const parts = [];
  if (diff.modified.length) parts.push(`修改(${diff.modified.length}): ${formatPathList(diff.modified)}`);
  if (diff.added.length) parts.push(`新增未登记(${diff.added.length}): ${formatPathList(diff.added)}`);
  if (diff.missing.length) parts.push(`缺失(${diff.missing.length}): ${formatPathList(diff.missing)}`);
  return parts.join('；');
}

export function verifyDeliveryFiles(root, expected, {
  prefix = '',
  ignore = [],
  label = '交付目录',
  requireNonEmpty = true,
  messagePrefix = '',
} = {}) {
  const normalized = validateFileManifest(expected, { label, requireNonEmpty });
  const { files: actual, manifestSha256, emptyDirs } = snapshotDeliveryFiles(root, {
    prefix,
    ignore,
    allowEmpty: true,
    allowEmptyDirs: true,
  });
  const diff = diffDeliveryFiles(actual, normalized);
  if (!diff.ok) {
    const head = messagePrefix ? messagePrefix + '：' : '';
    throw new Error(`${head}${label} 逐文件 SHA-256 指纹校验失败（${formatDriftDetail(diff)}）；成品已变更，必须重新验收`);
  }
  if (emptyDirs.length) {
    const head = messagePrefix ? messagePrefix + '：' : '';
    throw new Error(`${head}${label} 存在未登记空目录（${formatPathList(emptyDirs)}）；成品已变更，必须重新验收`);
  }
  return { ok: true, files: actual, manifestSha256 };
}

export function formatChecksumsSha256(files) {
  const normalized = validateFileManifest(files, { label: 'checksums 清单' });
  return Buffer.from(
    Object.keys(normalized).sort().map((path) => `${normalized[path].sha256}  ${path}`).join('\n') + '\n',
    'utf8',
  );
}

export function verifyChecksumsSha256(content, expectedFiles, { label = 'checksums.sha256' } = {}) {
  const normalized = validateFileManifest(expectedFiles, { label });
  const text = Buffer.isBuffer(content) ? content.toString('utf8') : String(content ?? '');
  const lines = text.split('\n');
  if (!lines.length || lines.at(-1) !== '') {
    throw new Error(`${label} 缺少结尾换行或格式损坏；必须重新验收`);
  }
  const bodyLines = lines.slice(0, -1);
  const parsed = {};
  for (const line of bodyLines) {
    const match = /^([0-9a-f]{64})  (.+)$/.exec(line);
    if (!match) throw new Error(`${label} 存在非法 SHA-256 行；必须重新验收`);
    const [, sha256, path] = match;
    if (!safeDeliveryPath(path) || Object.hasOwn(parsed, path)) {
      throw new Error(`${label} 存在重复或非法路径：${path}；必须重新验收`);
    }
    parsed[path] = sha256;
  }
  const expectedKeys = Object.keys(normalized).sort();
  const parsedKeys = Object.keys(parsed).sort();
  const added = parsedKeys.filter((key) => !Object.hasOwn(normalized, key));
  const missing = expectedKeys.filter((key) => !Object.hasOwn(parsed, key));
  const modified = expectedKeys.filter((key) => Object.hasOwn(parsed, key) && parsed[key] !== normalized[key].sha256);
  if (added.length || missing.length || modified.length) {
    throw new Error(`${label} 与逐文件 SHA-256 清单不一致（${formatDriftDetail({ modified, added, missing })}）；必须重新验收`);
  }
  return { ok: true, count: expectedKeys.length };
}
