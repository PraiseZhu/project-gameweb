import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { checkSiteLock, boundJson, checkDeployment } from './deploy-xdsite.mjs';

export const SMOKE_SCHEMA = 'onepage-xdsite-smoke-report/v1';

const withTrailingSlash = (value) => (value.endsWith('/') ? value : value + '/');
const assetKind = (rel) => /^js\/.+\.js$/i.test(rel) || /^css\/.+\.css$/i.test(rel) || rel === 'assets/manifest.json';

export function collectSmokeTargets({
  baseUrl,
  languages,
  commentPageId,
  commentApi = '/api/qa-comments',
  criticalAssets = [],
  manifest = null,
  productPrefix = '/product/real/',
  checkQaShell = true,
}) {
  const base = new URL(baseUrl);
  if (base.protocol !== 'http:' && base.protocol !== 'https:') throw new Error('baseUrl 必须为 http/https URL');
  const root = withTrailingSlash(base.href);
  const prefix = productPrefix.startsWith('/') ? productPrefix : '/' + productPrefix;
  const prefixNormalized = prefix.endsWith('/') ? prefix : prefix + '/';
  const targets = [];
  const seen = new Set();
  const add = (entry) => {
    if (seen.has(entry.url)) return;
    seen.add(entry.url);
    targets.push(entry);
  };

  for (const language of Array.isArray(languages) ? languages : []) {
    if (typeof language !== 'string' || !language) continue;
    const path = prefixNormalized + language + '.html';
    add({ kind: 'html', language, path, url: new URL(path, root).href, json: false });
  }

  if (commentApi) {
    const url = new URL(commentApi, root);
    if (commentPageId?.trim()) url.searchParams.set('pageKey', commentPageId);
    add({ kind: 'comment-api', path: url.pathname + url.search, url: url.href, json: true });
  }

  const assetPaths = new Set();
  const manifestFiles = manifest?.files && typeof manifest.files === 'object' && !Array.isArray(manifest.files)
    ? Object.keys(manifest.files) : [];
  for (const key of manifestFiles) {
    const rel = key.startsWith('assets/product/') ? key.slice('assets/product/'.length) : key;
    if (assetKind(rel)) assetPaths.add(rel);
  }
  for (const item of Array.isArray(criticalAssets) ? criticalAssets : []) {
    if (typeof item !== 'string' || !item) continue;
    if (/^https?:\/\//i.test(item)) {
      add({ kind: 'asset', path: new URL(item).pathname, url: item, json: new URL(item).pathname.toLowerCase().endsWith('.json') });
      continue;
    }
    if (item.startsWith('/')) {
      const url = new URL(item, root);
      add({ kind: 'asset', path: url.pathname, url: url.href, json: url.pathname.toLowerCase().endsWith('.json') });
      continue;
    }
    const rel = item.startsWith('assets/product/') ? item.slice('assets/product/'.length) : item;
    assetPaths.add(rel);
  }
  for (const rel of [...assetPaths].sort()) {
    const path = prefixNormalized + rel;
    add({ kind: 'asset', path, url: new URL(path, root).href, json: rel.toLowerCase().endsWith('.json') });
  }

  if (checkQaShell) {
    add({ kind: 'qa-shell', path: '/qa-preview/', url: new URL('/qa-preview/', root).href, json: false });
  }
  return targets;
}

// 严格检查记录每一项失败，只有评论问题可以单独放行预览。
function deliveryStatus(results, lock, pageKey) {
  const comment = results.find(row => row.kind === 'comment-api');
  const previewAllowed = Boolean(lock) && results.some(row => row.kind === 'html')
    && results.some(row => row.kind === 'qa-shell')
    && results.every(row => row.kind === 'comment-api' || row.ok);
  const commentRead = !comment || !pageKey?.trim() ? 'unverified' : comment.ok ? 'passed' : 'failed';
  const action = [401,403].includes(comment?.status) ? '请登录并检查访问权限，仍异常时修复后复验。'
    : '请修复共享评论后复验读取、发布和定位。';
  const notice = commentRead === 'failed' ? '共享评论异常（' + comment.reason + '），' + action
    : commentRead === 'passed' ? '共享评论读取正常，写入未验证。' : '评论未验证，请核对本轮配置并补测。';
  return { previewAllowed, commentRead, commentWrite:'unverified',
    message:(previewAllowed ? '预览可交付。' : '预览交付已阻断。') + notice };
}

function blockedBySiteLock(reason) {
  return {
    schema: SMOKE_SCHEMA,
    ok: false,
    blockedBy: 'site-lock',
    delivery: deliveryStatus([]),
    reason,
    checkedCount: 0,
    passedCount: 0,
    failedCount: 1,
    results: [],
    failures: [{ kind: 'site-lock', reason }],
    summary: reason,
  };
}

function inputFailure(reason) {
  return {
    schema: SMOKE_SCHEMA,
    ok: false,
    blockedBy: 'input',
    delivery: deliveryStatus([]),
    reason,
    checkedCount: 0,
    passedCount: 0,
    failedCount: 1,
    results: [],
    failures: [{ kind: 'input', reason }],
    summary: reason,
  };
}

export async function runPostDeploySmoke({
  baseUrl,
  languages,
  commentPageId,
  commentApi = '/api/qa-comments',
  criticalAssets = [],
  manifest = null,
  expectedConfig = null,
  roundDir = null,
  siteLock,
  target,
  requireSiteLock = true,
  headers = {},
  timeoutMs = 10_000,
  productPrefix = '/product/real/',
  checkQaShell = true,
  fetchImpl = fetch,
}) {
  let smokeManifest = manifest;
  if (!smokeManifest && roundDir) {
    try {
      smokeManifest = JSON.parse(readFileSync(join(roundDir, 'xdsite-manifest.json'), 'utf8'));
    } catch { /* 没有轮次清单时仅按显式参数探测 */ }
  }
  let lockSummary = null;
  if (requireSiteLock) {
    try {
      lockSummary = checkSiteLock(siteLock, target, smokeManifest);
    } catch (error) {
      return blockedBySiteLock(error.message);
    }
  }

  let parsedBase;
  try {
    parsedBase = new URL(baseUrl);
    if (parsedBase.protocol !== 'http:' && parsedBase.protocol !== 'https:') throw new Error('baseUrl 必须为 http/https URL');
  } catch (error) {
    return inputFailure('baseUrl 非法：' + error.message);
  }
  if (!Array.isArray(languages) || languages.length === 0 || !languages.every((lang) => typeof lang === 'string' && lang.length > 0)) {
    return inputFailure('languages 必须是非空语种数组');
  }

  const baseForCollect = baseUrl;
  let targets;
  try {
    targets = collectSmokeTargets({
      baseUrl: baseForCollect,
      languages,
      commentPageId,
      commentApi,
      criticalAssets,
      manifest: smokeManifest,
      productPrefix,
      checkQaShell,
    });
  } catch (error) {
    return inputFailure('冒烟目标生成失败：' + error.message);
  }

  if (expectedConfig) {
    const path = '/qa-preview/config.json';
    targets.push({ kind:'qa-config', path, url:new URL(path, parsedBase).href, json:true });
  }
  const results = [];
  const failures = [];
  for (const item of targets) {
    let result;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      if (item.kind === 'comment-api' && !commentPageId?.trim()) throw new Error('缺少本轮页面编号');
      const response = await fetchImpl(item.url, { method: 'GET', headers, signal: controller.signal, redirect: 'manual' });
      const status = response.status;
      const text = await response.text();
      let reason = null;
      if (status !== 200) reason = 'HTTP 状态非 200：' + status;
      else if (!text || text.length === 0) reason = '响应体为空';
      else if (['html','qa-shell'].includes(item.kind) && !/<html/i.test(text) && !/<!doctype/i.test(text)) reason = 'HTML 响应缺少 <html 或 <!doctype';
      else if (item.json || /\.json(?:$|\?)/i.test(item.url)) {
        try {
          const data = JSON.parse(text);
          if (item.kind === 'qa-config' && !isDeepStrictEqual(data, expectedConfig)) {
            reason = data?.siteRound !== expectedConfig.siteRound
              ? '站点预览轮次与本次部署不符' : '站点预览配置与本次组装包不符';
          }
          if (item.kind === 'comment-api' && (data?.durable !== true || !Array.isArray(data.comments))) {
            reason = '未确认持久化或缺少评论列表';
          }
        } catch { reason = '响应体不是合法 JSON'; }
      }
      result = {
        kind: item.kind,
        ...(item.language ? { language: item.language } : {}),
        path: item.path,
        url: item.url,
        status,
        bytes: text.length,
        ok: reason === null,
        ...(reason ? { reason, timedOut: controller.signal.aborted === true } : {}),
      };
      if (reason) failures.push({ kind: item.kind, ...(item.language ? { language: item.language } : {}), path: item.path, url: item.url, status, reason });
    } catch (error) {
      const reason = '请求失败：' + (error?.message ?? String(error));
      result = {
        kind: item.kind,
        ...(item.language ? { language: item.language } : {}),
        path: item.path,
        url: item.url,
        status: null,
        bytes: 0,
        ok: false,
        reason,
        timedOut: controller.signal.aborted === true,
      };
      failures.push({ kind: item.kind, ...(item.language ? { language: item.language } : {}), path: item.path, url: item.url, status: null, reason });
    } finally {
      clearTimeout(timer);
    }
    results.push(result);
  }
  const checkedCount = results.length;
  const passedCount = results.filter((row) => row.ok).length;
  const failedCount = failures.length;
  const ok = failedCount === 0;
  const summary = ok
    ? '部署后冒烟通过：' + passedCount + '/' + checkedCount + ' 项'
    : '部署后冒烟失败：' + failedCount + ' 项未通过（' + failures.slice(0, 3).map((row) => (row.url ?? row.kind) + '：' + row.reason).join('；') + '）';
  return {
    schema: SMOKE_SCHEMA,
    ok,
    baseUrl: parsedBase.href,
    checkedCount,
    passedCount,
    failedCount,
    siteLock: lockSummary,
    delivery: deliveryStatus(results, lockSummary, commentPageId),
    results,
    failures,
    summary,
  };
}

// 仅在部署回执与本地轮次均核对通过后发起只读检查，不在评审站写测试评论。
export async function checkPreviewDelivery(plan, receipt, roundDir, { fetchImpl, headers } = {}) {
  const deployment = checkDeployment(plan,receipt,{ roundDir });
  const config = JSON.parse(readFileSync(join(roundDir,'assets/qa-preview/config.json'),'utf8'));
  const manifest = JSON.parse(readFileSync(join(roundDir,'xdsite-manifest.json'),'utf8'));
  if (config.siteRound !== plan.round || manifest.round !== plan.round || config.fingerprint !== manifest.fingerprint) {
    throw new Error('预览配置与部署轮次不符');
  }
  const report = await runPostDeploySmoke({
    baseUrl:plan.target.url, target:plan.target, siteLock:plan.siteLock, manifest,
    expectedConfig:config, languages:manifest.binding.languages, commentPageId:config.commentPageId, commentApi:config.commentApi,
    fetchImpl, headers,
  });
  const { previewAllowed, message } = report.delivery;
  return {
    ...report.delivery, deploymentId:deployment.deploymentId, round:plan.round, commentPageId:config.commentPageId,
    checkedAt:new Date().toISOString(), failures:report.failures,
    ...(previewAllowed ? { previewUrl:deployment.previewUrl } : {}),
    message:previewAllowed ? deployment.previewUrl + ' ' + message : message + ' ' + report.summary,
  };
}

export async function assertPostDeploySmoke(options) {
  const report = await runPostDeploySmoke(options);
  if (!report.ok) {
    const detail = report.failures.length
      ? report.failures.map((row) => (row.kind ?? 'target') + ' ' + (row.url ?? '') + ' ' + (row.reason ?? '')).join('；')
      : report.summary;
    throw new Error('部署后冒烟校验未通过：' + detail);
  }
  return report;
}

export function main(argv) {
  return (async () => {
    try {
      const { values } = parseArgs({
        args: argv,
        options: {
          'base-url': { type: 'string' },
          languages: { type: 'string' },
          'comment-page-id': { type: 'string' },
          'comment-api': { type: 'string' },
          'critical-assets': { type: 'string', multiple: true },
          manifest: { type: 'string' },
          'manifest-sha256': { type: 'string' },
          'round-dir': { type: 'string' },
          'site-lock': { type: 'string' },
          'site-lock-sha256': { type: 'string' },
          target: { type: 'string' },
          'target-sha256': { type: 'string' },
          'require-site-lock': { type: 'string' },
          headers: { type: 'string' },
          'timeout-ms': { type: 'string' },
          'product-prefix': { type: 'string' },
          'qa-shell': { type: 'string' },
          help: { type: 'boolean' },
        },
      });
      if (values.help) {
        console.log('xdsite:smoke --base-url <URL> --languages cn,en [--comment-page-id <key>] [--site-lock <json> --site-lock-sha256 <sha>] [--target <json> --target-sha256 <sha>] [--manifest <json>] [--round-dir <dir>] [--critical-assets a.js,b.css] [--require-site-lock true|false]');
        return 0;
      }
      const loadBound = (path, sha) => {
        if (!path) return undefined;
        if (sha) return boundJson(path, sha).value;
        return JSON.parse(readFileSync(path, 'utf8'));
      };
      const manifest = loadBound(values.manifest, values['manifest-sha256']);
      const siteLock = loadBound(values['site-lock'], values['site-lock-sha256']);
      const target = loadBound(values.target, values['target-sha256']);
      const languages = values.languages ? values.languages.split(',').map((item) => item.trim()).filter(Boolean) : [];
      const criticalAssets = (values['critical-assets'] ?? []).flatMap((item) => String(item).split(',')).map((item) => item.trim()).filter(Boolean);
      const requireSiteLock = values['require-site-lock'] === undefined ? true : values['require-site-lock'] !== 'false';
      const report = await runPostDeploySmoke({
        baseUrl: values['base-url'],
        languages,
        commentPageId: values['comment-page-id'],
        commentApi: values['comment-api'] ?? '/api/qa-comments',
        criticalAssets,
        manifest,
        roundDir: values['round-dir'],
        siteLock,
        target,
        requireSiteLock,
        headers: values.headers ? JSON.parse(values.headers) : {},
        timeoutMs: values['timeout-ms'] ? Number(values['timeout-ms']) : 10_000,
        productPrefix: values['product-prefix'] ?? '/product/real/',
        checkQaShell: values['qa-shell'] === undefined ? true : values['qa-shell'] !== 'false',
      });
      console.log(JSON.stringify(report));
      return report.ok ? 0 : 1;
    } catch (error) {
      console.error(JSON.stringify({ schema: SMOKE_SCHEMA, ok: false, reason: error.message }));
      return 1;
    }
  })();
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}
