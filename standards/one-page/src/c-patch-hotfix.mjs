import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, posix, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createSafeStaticServer } from '../../stop1-figma-pixel/tool/src/safe-server.mjs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { sha256Hex } from './canonical.mjs';
import { runCCheck } from './c-check/index.mjs';
import { assertSeparated, checkSinglePageEntry, readRegular, REPORT, SINGLE_PAGE } from './c-check/evidence.mjs';
import { affectedDomIds, overlayCases, pixelScope } from './c-check/pixel-scope.mjs';
import { auditStatic } from './c-check/static-audit.mjs';
import { checkPage, PAGE_KIND, PAGE_META, PAGE_STAGE, pageInputs, validLanguage } from './c-page-check.mjs';
import { sharedExpansion, verifySharedExpansion } from './c-patch-expansion.mjs';
import {
  diffDeliveryFiles,
  readRegularFileBytes,
  snapshotDeliveryFiles,
  validateFileManifest,
  verifyDeliveryFiles,
} from './c-patch-fingerprint.mjs';
import { equal, need } from './e-multilang/e-check.mjs';
import { parseConfig } from './e-multilang/locale-html.mjs';
import { auditCleanliness } from './g-package/cleanliness-audit.mjs';
import { byteDigest, isDigest, safeRelative } from './handoff-check.mjs';
import { buildStageRecord } from './stage-record.mjs';

export const HOTFIX_SCHEMA = 'onepage-c-hotfix/v1';
export const HOTFIX_DECLARATION_SCHEMA = 'onepage-hotfix-declaration/v1';
export const HOTFIX_SUMMARY_SCHEMA = 'onepage-c-hotfix-summary/v1';
export const HOTFIX_KIND = 'c-hotfix';
export const HOTFIX_RECORD = 'hotfix-record.json';
export const HOTFIX_SUMMARY = 'hotfix-summary.json';
export const HOTFIX_STAGE = 'stage-record.json';
export const HOTFIX_STAGES = Object.freeze(['C', 'D', 'E', 'F', 'G', 'xdsite']);
export const HOTFIX_ENDS = Object.freeze(['pc', 'mobile']);

const ALLOWED_STAGES_BY_BASELINE = Object.freeze({
  'c-page-pack': ['C', 'D'],
  'e-multilang': ['E', 'F'],
  'g-package': ['G'],
  'xdsite-round': ['xdsite'],
  manifest: ['E', 'F', 'G', 'xdsite'],
});

const LANG_TAGS = Object.freeze({ cn: 'zh-CN', tw: 'zh-TW', en: 'en', jp: 'ja', kr: 'ko' });
const json = (value) => Buffer.from(JSON.stringify(value, null, 2) + '\n');

function plainDirPath(value, label) {
  need(typeof value === 'string' && value.trim(), `缺${label}路径`);
  const abs = resolve(value);
  let stat;
  try {
    stat = lstatSync(abs);
  } catch (error) {
    throw new Error(`${label}不存在：${value}`, { cause: error });
  }
  need(stat.isDirectory() && !stat.isSymbolicLink() && realpathSync(abs) === abs, `${label}必须是普通目录（禁止符号链接）：${value}`);
  return abs;
}

function plainFilePath(value, label) {
  need(typeof value === 'string' && value.trim(), `缺${label}文件路径`);
  const abs = resolve(value);
  let stat;
  try {
    stat = lstatSync(abs);
  } catch (error) {
    throw new Error(`${label}文件不存在：${value}`, { cause: error });
  }
  need(stat.isFile() && !stat.isSymbolicLink() && realpathSync(abs) === abs, `${label}必须是普通文件（禁止符号链接）：${value}`);
  return abs;
}

function readBoundJson(path, sha256, label) {
  need(isDigest(sha256), `${label}缺有效 SHA-256`);
  const file = plainFilePath(path, label);
  const bytes = readRegular(dirname(file), basename(file));
  need(byteDigest(bytes) === sha256, `${label} SHA-256 摘要不符`);
  let value;
  try {
    value = JSON.parse(bytes.toString('utf8'));
  } catch (error) {
    throw new Error(`${label}不是合法 JSON：${error.message}`, { cause: error });
  }
  return { bytes, value, sha256 };
}

function verifySignedStageRecord(root, { expectedStage, expectedOutputKind, expectedOutputPath, outputBytes, expectedVersion, label }) {
  const stageBytes = readRegular(root, 'stage-record.json');
  const stage = JSON.parse(stageBytes.toString('utf8'));
  const { version: stageVersion, ...stageBody } = stage;
  need(
    stageVersion === sha256Hex(stageBody)
    && stageBody.stage === expectedStage
    && stageBody.result === 'pass'
    && stageBody.output?.kind === expectedOutputKind
    && stageBody.output?.path === expectedOutputPath
    && stageBody.output?.digest === byteDigest(outputBytes)
    && (expectedVersion === undefined || stageBody.output?.version === expectedVersion),
    `${label} stage-record.json 签名、结果或摘要不符`,
  );
  return stage;
}

export function normalizeProductPath(rawPath) {
  need(typeof rawPath === 'string' && rawPath.trim(), '热修变更文件路径不能为空');
  const trimmed = rawPath.trim();
  const stripped = trimmed.startsWith('page/') ? trimmed.slice('page/'.length) : trimmed;
  need(stripped && safeRelative(stripped), `热修变更文件路径非法：${rawPath}`);
  return stripped;
}

function stripPagePrefix(files) {
  const keys = Object.keys(files ?? {});
  if (!keys.length) return {};
  if (keys.every((key) => key.startsWith('page/'))) {
    return Object.fromEntries(keys.sort().map((key) => [key.slice('page/'.length), files[key]]));
  }
  return Object.fromEntries(keys.sort().map((key) => [key, files[key]]));
}

function addPagePrefix(files) {
  return Object.fromEntries(Object.keys(files).sort().map((key) => [key.startsWith('page/') ? key : 'page/' + key, files[key]]));
}

function uniqueSorted(values, label) {
  const seen = new Set();
  for (const value of values) {
    need(!seen.has(value), `${label}存在重复项：${value}`);
    seen.add(value);
  }
  return [...seen].sort();
}

export function validateHotfixDeclaration(declaration) {
  need(declaration && typeof declaration === 'object' && !Array.isArray(declaration), '热修缺少变更声明对象');
  need(declaration.schema === HOTFIX_DECLARATION_SCHEMA, `热修变更声明 schema 必须为 ${HOTFIX_DECLARATION_SCHEMA}`);
  need(typeof declaration.reason === 'string' && declaration.reason.trim().length > 0 && declaration.reason.length <= 500, '热修变更声明缺修改原因（reason）');
  need(typeof declaration.actor === 'string' && declaration.actor.trim().length > 0 && declaration.actor.length <= 120, '热修变更声明缺操作人（actor）');
  need(HOTFIX_STAGES.includes(declaration.stage), `热修变更声明 stage 非法：${declaration.stage}`);
  need(Array.isArray(declaration.changedFiles) && declaration.changedFiles.length > 0, '热修变更声明必须显式列出至少一个修改文件（changedFiles）');

  const changedFiles = uniqueSorted(declaration.changedFiles.map(normalizeProductPath), '热修变更文件 changedFiles');

  const scope = declaration.affectedScope;
  need(scope && typeof scope === 'object' && !Array.isArray(scope), '热修变更声明必须显式提供受影响范围（affectedScope）');
  need(HOTFIX_STAGES.includes(scope.stage) && scope.stage === declaration.stage, '热修受影响范围 stage 缺失或与顶层 stage 不一致');
  need(Array.isArray(scope.languages) && scope.languages.length > 0 && scope.languages.every(validLanguage), '热修受影响范围必须显式声明合法语言列表（affectedScope.languages）');
  const languages = uniqueSorted(scope.languages, 'affectedScope.languages');

  need(Array.isArray(scope.ends) && scope.ends.length > 0 && scope.ends.every((end) => HOTFIX_ENDS.includes(end)), '热修受影响范围必须显式声明合法端别列表（affectedScope.ends）');
  const ends = uniqueSorted(scope.ends, 'affectedScope.ends');

  need(Array.isArray(scope.widths) && scope.widths.length > 0
    && scope.widths.every((width) => Number.isSafeInteger(width) && width >= 320 && width <= 4096),
  '热修受影响范围必须显式声明合法视口宽度列表（affectedScope.widths，整数 320–4096）');
  const widths = [...new Set(scope.widths)].sort((left, right) => left - right);
  need(widths.length === scope.widths.length, 'affectedScope.widths 存在重复项');
  if (ends.length === 1 && ends[0] === 'mobile') {
    need(widths.every((width) => width <= 1024), 'mobile 端热修声明的 widths 不能超过 1024');
  } else if (ends.length === 1 && ends[0] === 'pc') {
    need(widths.every((width) => width >= 1025), 'pc 端热修声明的 widths 不能小于 1025');
  } else {
    need(widths.some((width) => width <= 1024) && widths.some((width) => width >= 1025), '双端热修声明的 widths 必须同时包含手机宽度(<=1024)与 PC 宽度(>=1025)');
  }

  need(Array.isArray(scope.modals) && scope.modals.every((item) => typeof item === 'string' && /^[\w-]+$/.test(item)),
    '热修受影响范围必须显式声明弹窗列表（affectedScope.modals，无弹窗请传空数组 []）');
  const modals = uniqueSorted(scope.modals, 'affectedScope.modals');

  const rawDomIds = scope.domIds ?? [];
  need(Array.isArray(rawDomIds) && rawDomIds.every((item) => typeof item === 'string' && /^[\w-]+$/.test(item)), 'affectedScope.domIds 必须是合法 DOM ID 数组');
  const domIds = uniqueSorted(rawDomIds, 'affectedScope.domIds');

  const validateNodeRefs = (rows, label) => {
    need(Array.isArray(rows), `${label} 必须是数组`);
    return rows.map((row) => {
      need(row && typeof row === 'object' && HOTFIX_ENDS.includes(row.end) && typeof row.nodeId === 'string' && row.nodeId.trim(),
        `${label} 条目必须包含合法 end 与 nodeId`);
      return { end: row.end, nodeId: row.nodeId.trim() };
    });
  };
  const assets = validateNodeRefs(scope.assets ?? [], 'affectedScope.assets');
  const relatedModules = validateNodeRefs(scope.relatedModules ?? [], 'affectedScope.relatedModules');

  return {
    schema: HOTFIX_DECLARATION_SCHEMA,
    reason: declaration.reason.trim(),
    actor: declaration.actor.trim(),
    stage: declaration.stage,
    changedFiles,
    affectedScope: {
      stage: scope.stage,
      languages,
      ends,
      widths,
      modals,
      domIds,
      assets,
      relatedModules,
    },
  };
}

function loadDeclaration(options) {
  if (options.declaration && typeof options.declaration === 'object' && !Array.isArray(options.declaration)) {
    const normalized = validateHotfixDeclaration(options.declaration);
    const bytes = json(options.declaration);
    if (options.declarationSha256 !== undefined) {
      need(isDigest(options.declarationSha256) && byteDigest(bytes) === options.declarationSha256, '热修声明对象摘要不符');
    }
    return { declaration: normalized, declarationSha256: byteDigest(bytes), rawBytes: bytes };
  }
  need(typeof options.declaration === 'string' && options.declaration.trim(), '热修缺少变更声明（必须提供 --declaration 与 --declaration-sha256）');
  const bound = readBoundJson(options.declaration, options.declarationSha256, '热修变更声明');
  return { declaration: validateHotfixDeclaration(bound.value), declarationSha256: bound.sha256, rawBytes: bound.bytes };
}

function inferLanguagesFromFiles(files) {
  const langs = Object.keys(files)
    .map((path) => /^([a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*)\.html$/.exec(path)?.[1])
    .filter(Boolean)
    .sort();
  return [...new Set(langs)];
}

function resolveBaseline(options, declaration) {
  const hasSeparateCandidate = Boolean(options.candidateDir);
  const baselinePack = options.baselinePack ? plainDirPath(options.baselinePack, '热修基线目录') : null;
  let baselineProductRoot = null;
  let baselineFiles = null;
  let baselineKind = null;
  let baselineVersion = null;
  let pageMeta = null;
  let availableLanguages = [];
  let availableEnds = [];
  const isolatedSources = [];

  if (options.baselineManifest) {
    need(!['C', 'D'].includes(declaration.stage), 'C/D 阶段热修禁止用 --baseline-manifest 替代已验 C2/C4 基线包');
    if (baselinePack) {
      need(!existsSync(join(baselinePack, PAGE_META)), '包含 c2-build-meta.json 的 C/D 阶段成品包禁止经由 --baseline-manifest 绕过 c:check');
    }
    const bound = readBoundJson(options.baselineManifest, options.baselineManifestSha256, '热修基线清单');
    const manifest = bound.value;
    const rawFiles = manifest?.files ?? manifest?.binding?.files;
    baselineFiles = validateFileManifest(stripPagePrefix(rawFiles), { label: '热修基线清单' });
    baselineKind = 'manifest';
    baselineVersion = manifest?.version ?? bound.sha256;
    availableLanguages = Array.isArray(manifest?.languages) ? manifest.languages
      : Array.isArray(manifest?.binding?.languages) ? manifest.binding.languages
        : inferLanguagesFromFiles(baselineFiles);
    if (Array.isArray(manifest?.ends)) availableEnds = manifest.ends;
    if (manifest?.pageMeta?.nodes) pageMeta = manifest.pageMeta;
    isolatedSources.push(plainFilePath(options.baselineManifest, '热修基线清单'));
    if (baselinePack) {
      baselineProductRoot = existsSync(join(baselinePack, 'page')) && lstatSync(join(baselinePack, 'page')).isDirectory()
        ? join(baselinePack, 'page')
        : baselinePack;
      isolatedSources.push(baselinePack);
      if (hasSeparateCandidate) {
        verifyDeliveryFiles(baselineProductRoot, baselineFiles, { label: '热修基线目录' });
      }
    }
  } else {
    need(baselinePack, '热修必须提供 --baseline-pack（或 --baseline-manifest）');
    isolatedSources.push(baselinePack);

    if (existsSync(join(baselinePack, PAGE_META))) {
      const topEntries = readdirSync(baselinePack).sort();
      need(equal(topEntries, [PAGE_META, 'page', PAGE_STAGE].sort()), `C2/C4 基线包存在未登记顶层文件或目录：${topEntries.join(', ')}`);
      const metaBytes = readRegular(baselinePack, PAGE_META);
      const parsed = JSON.parse(metaBytes.toString('utf8'));
      const { version: metaVersion, ...metaBody } = parsed;
      need(isDigest(metaVersion) && metaVersion === sha256Hex(metaBody), '热修基线 c2-build-meta.json 自校验摘要不符');
      const expectVersion = options.baselineVersion ?? metaVersion;
      need(isDigest(expectVersion) && expectVersion === metaVersion, '热修基线 C2/C4 版本与 --baseline-version 不符');
      const scopeVersion = options.scopeVersion ?? parsed.scopeVersion;
      need(isDigest(scopeVersion) && scopeVersion === parsed.scopeVersion, '热修基线 scopeVersion 不符');

      if (hasSeparateCandidate) {
        const checked = checkPage({ pack: baselinePack, expectVersion, scopeVersion });
        need(checked.ok, '热修基线 C2/C4 包校验失败：' + checked.reason);
        pageMeta = checked.manifest;
        if (options.baselineCheck) {
          const checkPath = plainFilePath(options.baselineCheck, '基线 C3 凭证');
          const checkVersion = options.baselineCheckVersion ?? JSON.parse(readRegular(dirname(checkPath), basename(checkPath))).output?.version;
          const checkedC3 = checkSinglePageEntry(checkPath, {
            expectedStage: 'C',
            expectedOutputVersion: checkVersion,
            pagePack: baselinePack,
            pageVersion: pageMeta.version,
            scopeVersion: pageMeta.scopeVersion,
          });
          need(checkedC3.ok, '热修基线 C3 凭证校验失败：' + checkedC3.reason);
          isolatedSources.push(dirname(checkPath));
        }
      } else {
        need(options.baselineCheck && isDigest(options.baselineCheckVersion), '原地热修 C/D 阶段产物必须提供已验收的 --baseline-check 与 --baseline-check-version 作为不可变基线');
        const checkPath = plainFilePath(options.baselineCheck, '基线 C3 凭证');
        const checkDir = dirname(checkPath);
        need(basename(checkPath) === PAGE_STAGE, '基线 C3 凭证文件名必须为 stage-record.json');
        assertSeparated(checkDir, baselinePack);
        const reportBytes = readRegular(checkDir, REPORT);
        const report = JSON.parse(reportBytes.toString('utf8'));
        const { version: reportVersion, ...reportBody } = report;
        verifySignedStageRecord(checkDir, {
          expectedStage: 'C',
          expectedOutputKind: SINGLE_PAGE,
          expectedOutputPath: REPORT,
          outputBytes: reportBytes,
          expectedVersion: options.baselineCheckVersion,
          label: '基线 C3',
        });
        need(
          reportVersion === options.baselineCheckVersion
          && reportVersion === sha256Hex(reportBody)
          && reportBody.status === 'pass'
          && reportBody.pageVersion === expectVersion
          && reportBody.scopeVersion === scopeVersion
          && equal(reportBody.files, parsed.files),
          '基线 C3 报告自校验失败、未通过或与基线成品清单不一致',
        );
        verifySignedStageRecord(baselinePack, {
          expectedStage: 'C',
          expectedOutputKind: PAGE_KIND,
          expectedOutputPath: PAGE_META,
          outputBytes: metaBytes,
          expectedVersion: expectVersion,
          label: '基线 C2/C4',
        });
        isolatedSources.push(checkDir);
        pageMeta = parsed;
        baselineFiles = validateFileManifest(stripPagePrefix(reportBody.files), { label: '基线 C3 文件清单' });
      }
      baselineProductRoot = join(baselinePack, 'page');
      baselineFiles ??= validateFileManifest(stripPagePrefix(pageMeta.files), { label: '热修基线 C 成品清单' });
      baselineKind = 'c-page-pack';
      baselineVersion = pageMeta.version;
      availableLanguages = [pageMeta.baseLanguage];
      availableEnds = [...(pageMeta.ends ?? [])];
    } else if (existsSync(join(baselinePack, 'e-manifest.json'))) {
      const eBytes = readRegular(baselinePack, 'e-manifest.json');
      const eManifest = JSON.parse(eBytes.toString('utf8'));
      const { version: eVersion, ...eBody } = eManifest;
      need(isDigest(eVersion) && eVersion === sha256Hex(eBody), '热修基线 e-manifest.json 自校验摘要不符');
      verifySignedStageRecord(baselinePack, {
        expectedStage: 'E',
        expectedOutputKind: 'e-multilang',
        expectedOutputPath: 'e-manifest.json',
        outputBytes: eBytes,
        expectedVersion: eVersion,
        label: '热修基线 E',
      });
      if (!hasSeparateCandidate) {
        need(isDigest(options.baselineVersion), '原地热修 E/F 阶段产物必须外传 --baseline-version 防止篡改基线清单');
      }
      if (options.baselineVersion !== undefined) {
        need(options.baselineVersion === eVersion, '热修基线 E 版本与 --baseline-version 不符');
      }
      const rawPageFiles = Object.fromEntries(Object.entries(eManifest.files ?? {}).filter(([path]) => path.startsWith('page/')));
      baselineFiles = validateFileManifest(stripPagePrefix(rawPageFiles), { label: '热修基线 E 成品清单' });
      baselineProductRoot = join(baselinePack, 'page');
      if (hasSeparateCandidate) {
        verifyDeliveryFiles(baselineProductRoot, baselineFiles, { label: '热修基线 E 目录' });
      }
      baselineKind = 'e-multilang';
      baselineVersion = eVersion;
      availableLanguages = [eManifest.baseLanguage, ...(eManifest.targets ?? [])].filter(Boolean);
    } else if (existsSync(join(baselinePack, 'g-report.json'))) {
      const gBytes = readRegular(baselinePack, 'g-report.json');
      const gReport = JSON.parse(gBytes.toString('utf8'));
      const { version: gVersion, ...gBody } = gReport;
      need(isDigest(gVersion) && gVersion === sha256Hex(gBody), '热修基线 g-report.json 自校验摘要不符');
      verifySignedStageRecord(baselinePack, {
        expectedStage: 'G',
        expectedOutputKind: 'g-package',
        expectedOutputPath: 'g-report.json',
        outputBytes: gBytes,
        expectedVersion: gVersion,
        label: '热修基线 G',
      });
      if (!hasSeparateCandidate) {
        need(isDigest(options.baselineVersion), '原地热修 G 阶段产物必须外传 --baseline-version 防止篡改基线清单');
      }
      if (options.baselineVersion !== undefined) {
        need(options.baselineVersion === gVersion, '热修基线 G 版本与 --baseline-version 不符');
      }
      baselineFiles = validateFileManifest(stripPagePrefix(gReport.files), { label: '热修基线 G 交付清单' });
      baselineProductRoot = join(baselinePack, 'dist');
      if (hasSeparateCandidate) {
        verifyDeliveryFiles(baselineProductRoot, baselineFiles, { label: '热修基线 G dist 目录' });
      }
      baselineKind = 'g-package';
      baselineVersion = gVersion;
      availableLanguages = gReport.source?.languages ?? inferLanguagesFromFiles(baselineFiles);
    } else if (existsSync(join(baselinePack, 'xdsite-manifest.json'))) {
      const xBytes = readRegular(baselinePack, 'xdsite-manifest.json');
      const xManifest = JSON.parse(xBytes.toString('utf8'));
      const xSha256 = byteDigest(xBytes);
      need(
        xManifest?.schema === 'onepage-xdsite-preview/v1'
        && sha256Hex(xManifest.binding) === xManifest.fingerprint,
        '热修基线 xdsite-manifest.json 格式或指纹不符',
      );
      if (!hasSeparateCandidate) {
        need(isDigest(options.baselineVersion), '原地热修 xdsite 产物必须外传 --baseline-version（xdsite-manifest.json SHA-256）防止篡改基线清单');
      }
      if (options.baselineVersion !== undefined) {
        need(options.baselineVersion === xSha256, '热修基线 xdsite 清单摘要与 --baseline-version 不符');
      }
      const rawProductFiles = Object.fromEntries(
        Object.entries(xManifest.files ?? {})
          .filter(([path]) => path.startsWith('assets/product/'))
          .map(([path, hash]) => [path.slice('assets/product/'.length), hash]),
      );
      baselineFiles = validateFileManifest(rawProductFiles, { label: '热修基线 XD Sites 清单' });
      baselineProductRoot = join(baselinePack, 'assets', 'product');
      if (hasSeparateCandidate) {
        verifyDeliveryFiles(baselineProductRoot, baselineFiles, { label: '热修基线 XD Sites 目录' });
      }
      baselineKind = 'xdsite-round';
      baselineVersion = xSha256;
      availableLanguages = xManifest.binding?.languages ?? inferLanguagesFromFiles(baselineFiles);
    } else {
      throw new Error('无法识别热修基线目录类型（缺少 c2-build-meta.json / e-manifest.json / g-report.json / xdsite-manifest.json，或请显式传 --baseline-manifest）');
    }
  }

  // 严格校验声明 stage 与基线产物阶段匹配，禁止对 C/D 基线谎报 E/G 跳过 c:check
  const allowedStages = ALLOWED_STAGES_BY_BASELINE[baselineKind] ?? [];
  need(
    allowedStages.includes(declaration.stage),
    `热修声明 stage=${declaration.stage} 与基线类型 ${baselineKind} 不匹配（仅允许：${allowedStages.join('/')}），禁止跨阶段绕过门禁`,
  );

  if (!pageMeta && options.pagePack) {
    const metaPack = plainDirPath(options.pagePack, '关联 C2 成品目录');
    const parsedMeta = JSON.parse(readRegular(metaPack, PAGE_META).toString('utf8'));
    const { version: v, ...metaBody } = parsedMeta;
    need(isDigest(v) && v === sha256Hex(metaBody), '关联 pagePack 的 c2-build-meta.json 摘要不符');
    pageMeta = parsedMeta;
    isolatedSources.push(metaPack);
  }
  if (!availableEnds.length && pageMeta?.ends?.length) availableEnds = [...pageMeta.ends];
  if (!availableLanguages.length) availableLanguages = inferLanguagesFromFiles(baselineFiles);

  let candidateProductRoot;
  if (hasSeparateCandidate) {
    const candidatePath = plainDirPath(options.candidateDir, '热修候选目录');
    isolatedSources.push(candidatePath);
    if (existsSync(join(candidatePath, 'page')) && lstatSync(join(candidatePath, 'page')).isDirectory()
      && !existsSync(join(candidatePath, 'cn.html')) && !existsSync(join(candidatePath, 'css'))) {
      candidateProductRoot = join(candidatePath, 'page');
    } else if (existsSync(join(candidatePath, 'dist')) && lstatSync(join(candidatePath, 'dist')).isDirectory()
      && existsSync(join(candidatePath, 'g-report.json'))) {
      candidateProductRoot = join(candidatePath, 'dist');
    } else if (existsSync(join(candidatePath, 'assets', 'product')) && lstatSync(join(candidatePath, 'assets', 'product')).isDirectory()
      && existsSync(join(candidatePath, 'xdsite-manifest.json'))) {
      candidateProductRoot = join(candidatePath, 'assets', 'product');
    } else {
      candidateProductRoot = candidatePath;
    }
  } else {
    need(baselineProductRoot, '缺热修候选目录（--candidate-dir）');
    candidateProductRoot = baselineProductRoot;
  }

  if (!availableEnds.length) {
    availableEnds = inferEndsFromProduct([baselineProductRoot, candidateProductRoot].filter(Boolean), baselineFiles);
  }

  return {
    baselinePack,
    baselineProductRoot,
    candidateProductRoot,
    baselineFiles,
    baselineKind,
    baselineVersion,
    pageMeta,
    availableLanguages: [...new Set(availableLanguages)].sort(),
    availableEnds: [...new Set(availableEnds)].sort(),
    isolatedSources,
  };
}

const LANG_HTML_PATTERN = /^([a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*)\.html$/;
const LANG_JS_PATTERN = /^js\/(?:config|main)-([a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*)\.js$/;
const CSS_FILE_PATTERN = /\.css$/i;
const JS_FILE_PATTERN = /\.m?js$/i;
const FONT_FILE_PATTERN = /\.(?:woff2?|ttf|otf)$/i;

function inferEndsFromProduct(productRoots, filesMap) {
  const detected = new Set();
  const htmlFiles = Object.keys(filesMap).filter((rel) => LANG_HTML_PATTERN.test(rel));
  for (const root of productRoots) {
    for (const rel of htmlFiles) {
      if (!existsSync(join(root, rel))) continue;
      let html;
      try {
        html = readRegularFileBytes(root, rel).toString('utf8');
      } catch {
        continue;
      }
      if (/data-device\s*=\s*["']pc["']/i.test(html)) detected.add('pc');
      if (/data-device\s*=\s*["']mobile["']/i.test(html)) detected.add('mobile');
    }
  }
  if (detected.size > 0) {
    if (Object.hasOwn(filesMap, 'css/mobile.css')) detected.add('mobile');
    return [...detected].sort();
  }
  const cssFiles = Object.keys(filesMap).filter((rel) => CSS_FILE_PATTERN.test(rel));
  if (cssFiles.length === 1 && cssFiles[0] === 'css/mobile.css') return ['mobile'];
  // 无法静态证明单端时按 fail-closed 视为双端受影响，杜绝 E/F/G/xdsite 无 pageMeta 时低报端别
  return ['mobile', 'pc'];
}

function normalizeLocalRef(fromFile, rawRef) {
  if (typeof rawRef !== 'string') return null;
  const trimmed = rawRef.trim();
  if (!trimmed || /^(?:https?:|data:|mailto:|tel:|javascript:|blob:|#|\/\/)/i.test(trimmed)) return null;
  const clean = trimmed.split(/[?#]/, 1)[0].trim();
  if (!clean) return null;
  const normalized = clean.startsWith('/')
    ? posix.normalize(clean.replace(/^\/+/, ''))
    : posix.normalize(posix.join(posix.dirname(fromFile), clean));
  if (!normalized || normalized === '.' || normalized.startsWith('..')) return null;
  return normalized;
}

function isMobileOnlyMediaQuery(mediaAttr) {
  if (typeof mediaAttr !== 'string' || !mediaAttr.trim()) return false;
  const normalized = mediaAttr.trim().toLowerCase();
  if (normalized.includes(',') || /\bnot\b/.test(normalized)) return false;
  const maxMatches = [...normalized.matchAll(/max-width\s*:\s*(\d+(?:\.\d+)?)px/g)];
  if (!maxMatches.length) return false;
  if (!maxMatches.every((match) => Number(match[1]) <= 1024)) return false;
  const minMatches = [...normalized.matchAll(/min-width\s*:\s*(\d+(?:\.\d+)?)px/g)];
  if (minMatches.some((match) => Number(match[1]) >= 1025)) return false;
  return true;
}

function isMobileOnlyCssContent(cssText) {
  const stripped = cssText.replace(/\/\*[\s\S]*?\*\//g, '').trim();
  if (!stripped) return false;
  let index = 0;
  let foundMobileBlock = false;
  while (index < stripped.length) {
    while (index < stripped.length && /\s/.test(stripped[index])) index += 1;
    if (index >= stripped.length) break;
    if (!stripped.slice(index).toLowerCase().startsWith('@media')) return false;
    const braceStart = stripped.indexOf('{', index);
    if (braceStart < 0) return false;
    const query = stripped.slice(index + '@media'.length, braceStart).trim();
    if (!isMobileOnlyMediaQuery(query)) return false;
    let depth = 0;
    let cursor = braceStart;
    while (cursor < stripped.length) {
      if (stripped[cursor] === '{') depth += 1;
      else if (stripped[cursor] === '}') {
        depth -= 1;
        if (depth === 0) {
          cursor += 1;
          break;
        }
      }
      cursor += 1;
    }
    if (depth !== 0) return false;
    foundMobileBlock = true;
    index = cursor;
  }
  return foundMobileBlock;
}

function readTagAttr(tag, attr) {
  const pattern = new RegExp(`\\b${attr}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const match = pattern.exec(tag);
  return match ? (match[1] ?? match[2] ?? match[3] ?? '') : null;
}

function extractCssRefs(cssText, cssFile, knownFiles) {
  const stripped = cssText.replace(/\/\*[\s\S]*?\*\//g, '');
  const targets = new Set();
  const addRef = (raw) => {
    const resolved = normalizeLocalRef(cssFile, raw);
    if (resolved && knownFiles.has(resolved)) targets.add(resolved);
  };
  for (const match of stripped.matchAll(/@import\s+(?:url\(\s*)?(?:"([^"]+)"|'([^']+)'|([^"')\s;]+))\s*\)?/gi)) {
    addRef(match[1] ?? match[2] ?? match[3]);
  }
  for (const match of stripped.matchAll(/url\(\s*(?:"([^"]+)"|'([^']+)'|([^"')\s]+))\s*\)/gi)) {
    addRef(match[1] ?? match[2] ?? match[3]);
  }
  return [...targets];
}

function extractJsRefs(jsText, jsFile, knownFiles) {
  const targets = new Set();
  const addCandidate = (raw) => {
    const fromJs = normalizeLocalRef(jsFile, raw);
    if (fromJs && knownFiles.has(fromJs)) targets.add(fromJs);
    const fromRoot = normalizeLocalRef('index.html', raw);
    if (fromRoot && knownFiles.has(fromRoot)) targets.add(fromRoot);
  };
  for (const match of jsText.matchAll(/\b(?:import|export)\s+(?:[^'"]*?\s+from\s+)?["']([^"']+)["']/g)) {
    addCandidate(match[1]);
  }
  for (const match of jsText.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g)) {
    addCandidate(match[1]);
  }
  for (const match of jsText.matchAll(/(?:"([^"\\\n]{1,240})"|'([^'\\\n]{1,240})'|`([^`\\$\n]{1,240})`)/g)) {
    const literal = match[1] ?? match[2] ?? match[3];
    if (literal && (literal.includes('/') || /\.[a-z0-9]{2,6}$/i.test(literal))) {
      addCandidate(literal);
    }
  }
  if (jsText.includes('OnePageConfig')) {
    try {
      const parsed = parseConfig(jsText);
      const walk = (value) => {
        if (typeof value === 'string') addCandidate(value);
        else if (Array.isArray(value)) value.forEach(walk);
        else if (value && typeof value === 'object') Object.values(value).forEach(walk);
      };
      walk(parsed);
    } catch {
      // 配置语法问题交由静态审计阶段统一报告
    }
  }
  return [...targets];
}

function extractHtmlDeviceSegments(htmlNoComments) {
  const segments = { pc: '', mobile: '' };
  for (const end of ['pc', 'mobile']) {
    const pattern = new RegExp(`<([a-z0-9-]+)\\b[^>]*data-device\\s*=\\s*["']${end}["'][^>]*>([\\s\\S]*?)</\\1>`, 'gi');
    for (const match of htmlNoComments.matchAll(pattern)) {
      segments[end] += '\n' + match[0];
    }
  }
  return segments;
}

function analyzeProductDependencies(productRoots, knownFilesSet, availableEnds) {
  // reverseEdges: target -> Array<{ from, ends: string[] | null }>
  const reverseEdges = new Map();
  const cssMobileOnly = new Map();
  const addEdge = (from, target, ends = null) => {
    if (!target || target === from || !knownFilesSet.has(target)) return;
    if (!reverseEdges.has(target)) reverseEdges.set(target, []);
    reverseEdges.get(target).push({ from, ends });
  };

  for (const root of productRoots) {
    for (const file of knownFilesSet) {
      if (!existsSync(join(root, file))) continue;
      if (LANG_HTML_PATTERN.test(file)) {
        let html;
        try {
          html = readRegularFileBytes(root, file).toString('utf8');
        } catch {
          continue;
        }
        const cleanHtml = html.replace(/<!--[\s\S]*?-->/g, '');
        const segments = extractHtmlDeviceSegments(cleanHtml);
        for (const match of cleanHtml.matchAll(/<link\b[^>]*>/gi)) {
          const tag = match[0];
          const href = readTagAttr(tag, 'href');
          const target = normalizeLocalRef(file, href);
          if (!target || !knownFilesSet.has(target)) continue;
          const media = readTagAttr(tag, 'media');
          const ends = isMobileOnlyMediaQuery(media) ? ['mobile'] : [...availableEnds];
          addEdge(file, target, ends);
        }
        for (const match of cleanHtml.matchAll(/<script\b[^>]*>/gi)) {
          const src = readTagAttr(match[0], 'src');
          const target = normalizeLocalRef(file, src);
          if (target && knownFilesSet.has(target)) addEdge(file, target, [...availableEnds]);
        }
        for (const match of cleanHtml.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
          for (const target of extractCssRefs(match[1], file, knownFilesSet)) {
            addEdge(file, target, [...availableEnds]);
          }
        }
        for (const match of cleanHtml.matchAll(/\b(?:src|data-src|data-remote-src|poster|href)\s*=\s*(?:"([^"]+)"|'([^']+)')/gi)) {
          const raw = match[1] ?? match[2];
          const target = normalizeLocalRef(file, raw);
          if (!target || !knownFilesSet.has(target) || CSS_FILE_PATTERN.test(target) || JS_FILE_PATTERN.test(target)) continue;
          const inPc = segments.pc.includes(raw) || segments.pc.includes(target);
          const inMobile = segments.mobile.includes(raw) || segments.mobile.includes(target);
          const ends = inPc && !inMobile ? ['pc'] : inMobile && !inPc ? ['mobile'] : [...availableEnds];
          addEdge(file, target, ends);
        }
        for (const match of cleanHtml.matchAll(/\bsrcset\s*=\s*(?:"([^"]+)"|'([^']+)')/gi)) {
          const rawSet = match[1] ?? match[2];
          for (const part of rawSet.split(',')) {
            const urlToken = part.trim().split(/\s+/)[0];
            const target = normalizeLocalRef(file, urlToken);
            if (target && knownFilesSet.has(target)) addEdge(file, target, [...availableEnds]);
          }
        }
      } else if (CSS_FILE_PATTERN.test(file)) {
        let css;
        try {
          css = readRegularFileBytes(root, file).toString('utf8');
        } catch {
          continue;
        }
        const mobileOnlyHere = isMobileOnlyCssContent(css);
        // 任一版本（基线或候选）含非 mobile 顶层规则即不再判为纯 mobile 样式
        cssMobileOnly.set(file, cssMobileOnly.has(file) ? (cssMobileOnly.get(file) && mobileOnlyHere) : mobileOnlyHere);
        for (const target of extractCssRefs(css, file, knownFilesSet)) {
          addEdge(file, target, mobileOnlyHere ? ['mobile'] : null);
        }
      } else if (JS_FILE_PATTERN.test(file)) {
        let js;
        try {
          js = readRegularFileBytes(root, file).toString('utf8');
        } catch {
          continue;
        }
        for (const target of extractJsRefs(js, file, knownFilesSet)) {
          addEdge(file, target, [...availableEnds]);
        }
      }
    }
  }

  function traceReverseReachability(targetFile) {
    const reachedLangs = new Set();
    const reachedEnds = new Set();
    // BFS 状态带路径端别约束：沿 HTML <link media> / CSS mobile-only 传播
    const visited = new Set();
    const queue = [{ node: targetFile, restrictedEnds: cssMobileOnly.get(targetFile) === true ? ['mobile'] : null }];
    while (queue.length) {
      const { node, restrictedEnds } = queue.shift();
      const key = `${node}::${restrictedEnds ? restrictedEnds.join(',') : '*'}`;
      if (visited.has(key)) continue;
      visited.add(key);

      const edges = reverseEdges.get(node) ?? [];
      for (const edge of edges) {
        let nextEnds = restrictedEnds;
        if (edge.ends) {
          nextEnds = nextEnds
            ? edge.ends.filter((end) => nextEnds.includes(end))
            : [...edge.ends];
        }
        const htmlMatch = LANG_HTML_PATTERN.exec(edge.from);
        if (htmlMatch) {
          reachedLangs.add(htmlMatch[1]);
          const applied = nextEnds && nextEnds.length ? nextEnds : availableEnds;
          for (const end of applied) reachedEnds.add(end);
          continue;
        }
        const langJsMatch = LANG_JS_PATTERN.exec(edge.from);
        if (langJsMatch) {
          reachedLangs.add(langJsMatch[1]);
          for (const end of availableEnds) reachedEnds.add(end);
        }
        queue.push({ node: edge.from, restrictedEnds: nextEnds });
      }
    }
    return { reachedLangs, reachedEnds, mobileOnlyCss: cssMobileOnly.get(targetFile) === true };
  }

  return { traceReverseReachability };
}

function assertDeclarationMatchesDiffAndScope(declaration, baseline, candidateFiles) {
  const actualDiff = diffDeliveryFiles(candidateFiles, baseline.baselineFiles);
  const actualChanged = [...new Set([...actualDiff.modified, ...actualDiff.added, ...actualDiff.missing])].sort();
  need(actualChanged.length > 0, '热修候选产物相对基线无任何字节变更，拒绝空热修');

  const declared = declaration.changedFiles;
  const declaredSet = new Set(declared);
  const actualSet = new Set(actualChanged);
  const undeclared = actualChanged.filter((path) => !declaredSet.has(path));
  const unchangedDeclared = declared.filter((path) => !actualSet.has(path));
  need(undeclared.length === 0, `发现未声明的产物变更（必须显式登记在 changedFiles 中）：${undeclared.join(', ')}`);
  need(unchangedDeclared.length === 0, `变更声明与实际字节差异不符（以下声明文件实际未改动）：${unchangedDeclared.join(', ')}`);

  for (const path of [...actualDiff.modified, ...actualDiff.added]) {
    need(candidateFiles[path].bytes > 0, `热修产物不允许空文件：${path}`);
  }

  // C/D 阶段素材文件与 assets/manifest.json 绑定 C1/B4 溯源链，不可点对点替换
  if (baseline.baselineKind === 'c-page-pack' || ['C', 'D'].includes(declaration.stage)) {
    const assetEdits = declared.filter((path) => path.startsWith('assets/'));
    need(
      assetEdits.length === 0,
      `C/D 阶段素材文件与 assets/manifest.json 绑定 C1/B4 溯源链，不可通过点对点热修直接替换（${assetEdits.join(', ')}）；请走 b:delta → c:patch 换图通道`,
    );
  }

  const scope = declaration.affectedScope;
  if (baseline.availableLanguages.length) {
    for (const lang of scope.languages) {
      need(baseline.availableLanguages.includes(lang), `受影响语言不在基线范围内：${lang}（基线：${baseline.availableLanguages.join(', ')}）`);
    }
  }
  if (baseline.availableEnds.length) {
    for (const end of scope.ends) {
      need(baseline.availableEnds.includes(end), `受影响端别不在基线范围内：${end}（基线：${baseline.availableEnds.join(', ')}）`);
    }
  }

  const productRoots = [...new Set([baseline.baselineProductRoot, baseline.candidateProductRoot].filter(Boolean))];
  const knownFilesSet = new Set([...Object.keys(baseline.baselineFiles), ...Object.keys(candidateFiles)]);
  const depGraph = analyzeProductDependencies(productRoots, knownFilesSet, baseline.availableEnds);

  const requireLanguages = (file, langs, label = '共用文件') => {
    for (const lang of langs) {
      need(scope.languages.includes(lang), `修改${label} ${file} 必须覆盖受影响语言（漏报：${lang}）`);
    }
  };
  const requireEnds = (file, ends, label = '共用文件') => {
    for (const end of ends) {
      need(scope.ends.includes(end), `修改${label} ${file} 必须覆盖受影响端别（漏报：${end}）`);
    }
  };

  const sharedFiles = [];
  for (const file of declared) {
    const htmlMatch = LANG_HTML_PATTERN.exec(file);
    if (htmlMatch) {
      need(scope.languages.includes(htmlMatch[1]), `修改语言页面 ${file} 必须在 affectedScope.languages 声明 ${htmlMatch[1]}`);
      continue;
    }

    const langJsMatch = LANG_JS_PATTERN.exec(file);
    if (langJsMatch) {
      const impact = depGraph.traceReverseReachability(file);
      const requiredLangs = [...new Set([langJsMatch[1], ...impact.reachedLangs])];
      requireLanguages(file, requiredLangs, '语言脚本');
      requireEnds(file, baseline.availableEnds, '语言脚本');
      continue;
    }

    if (file === 'css/styles.css' || file === 'css/locales.css' || file === 'js/main.js' || file === 'js/config.js' || file.startsWith('css/font/')) {
      requireEnds(file, baseline.availableEnds);
      requireLanguages(file, baseline.availableLanguages);
      sharedFiles.push(file);
      continue;
    }

    if (file === 'css/mobile.css') {
      const impact = depGraph.traceReverseReachability(file);
      need(scope.ends.includes('mobile'), '修改 css/mobile.css 必须在 affectedScope.ends 声明 mobile');
      if (impact.reachedEnds.size > 0 && !impact.mobileOnlyCss) {
        requireEnds(file, [...impact.reachedEnds]);
      }
      requireLanguages(file, baseline.availableLanguages);
      sharedFiles.push(file);
      continue;
    }

    const impact = depGraph.traceReverseReachability(file);
    const isCodeOrStyleOrFont = CSS_FILE_PATTERN.test(file)
      || JS_FILE_PATTERN.test(file)
      || FONT_FILE_PATTERN.test(file)
      || file === 'assets/manifest.json';

    if (isCodeOrStyleOrFont) {
      // 基于实际产品依赖图判定共享性；未被 HTML 静态命中（如动态加载）时 fail-closed 覆盖全语言/全端别
      const requiredLangs = impact.reachedLangs.size > 0 ? [...impact.reachedLangs] : baseline.availableLanguages;
      const requiredEnds = CSS_FILE_PATTERN.test(file)
        ? (impact.reachedEnds.size > 0 ? [...impact.reachedEnds] : baseline.availableEnds)
        : baseline.availableEnds;
      requireLanguages(file, requiredLangs);
      requireEnds(file, requiredEnds);
      if (requiredLangs.length > 1 || requiredEnds.length > 1) sharedFiles.push(file);
      continue;
    }

    // 其余资源文件（如 assets/*）：沿依赖图追踪全语言/全端别；无 pageMeta 且静态不可判定时 fail-closed
    const requiredLangs = impact.reachedLangs.size > 0
      ? [...impact.reachedLangs]
      : (!baseline.pageMeta ? baseline.availableLanguages : []);
    if (requiredLangs.length) requireLanguages(file, requiredLangs, '受引用资源');
    const requiredEnds = impact.reachedEnds.size > 0
      ? [...impact.reachedEnds]
      : (!baseline.pageMeta ? baseline.availableEnds : []);
    if (requiredEnds.length) requireEnds(file, requiredEnds, '受引用资源');
    if (requiredLangs.length > 1 || requiredEnds.length > 1) sharedFiles.push(file);
  }

  return { actualDiff, sharedFiles: [...new Set(sharedFiles)].sort() };
}

export function resolveHotfixAffectedScope({ declaration, pageMeta, candidateProductRoot, baselineFiles, candidateFiles }) {
  const scope = declaration.affectedScope;
  let resolvedDomIds = [...scope.domIds];
  let screens = [];
  let modals = [];
  let sharedAudit = null;

  if (pageMeta && Array.isArray(pageMeta.nodes)) {
    for (const domId of scope.domIds) {
      const matched = pageMeta.nodes.find((node) => node.domId === domId);
      need(matched, `affectedScope.domIds 声明了不存在的 DOM 节点：${domId}`);
      need(scope.ends.includes(matched.end), `DOM 节点 ${domId} 属于 ${matched.end} 端，未包含在 affectedScope.ends 中`);
    }
    for (const modalId of scope.modals) {
      const matched = pageMeta.nodes.find((node) => node.domId === modalId && node.role === 'modal');
      need(matched, `affectedScope.modals 声明了不存在的弹窗节点：${modalId}`);
      need(scope.ends.includes(matched.end), `弹窗 ${modalId} 属于 ${matched.end} 端，未包含在 affectedScope.ends 中`);
    }
    for (const ref of scope.assets) {
      need(scope.ends.includes(ref.end), `affectedScope.assets 声明的节点 ${ref.end}:${ref.nodeId} 不在 affectedScope.ends 中`);
    }
    for (const ref of scope.relatedModules) {
      need(scope.ends.includes(ref.end), `affectedScope.relatedModules 声明的节点 ${ref.end}:${ref.nodeId} 不在 affectedScope.ends 中`);
    }

    // 自动关联修改素材对应的节点（含 module 为 null 的弹窗内素材节点），只读复用 affectedDomIds
    const inferredAssets = [];
    const inferredLeaves = [];
    for (const changed of declaration.changedFiles) {
      if (!changed.startsWith('assets/')) continue;
      for (const node of pageMeta.nodes) {
        if (node.asset !== changed) continue;
        need(
          scope.ends.includes(node.end),
          `修改素材 ${changed} 命中 ${node.end} 端节点 ${node.domId}，未包含在 affectedScope.ends 中`,
        );
        if (node.module) {
          inferredAssets.push({ end: node.end, nodeId: node.nodeId });
        } else {
          inferredLeaves.push(node.domId);
          const hostModal = node.role === 'modal'
            ? node
            : (node.ancestors ?? [])
              .map((ancestorId) => pageMeta.nodes.find((row) => row.end === node.end && row.nodeId === ancestorId && row.role === 'modal'))
              .filter(Boolean)
              .at(-1);
          if (hostModal) {
            need(
              scope.modals.includes(hostModal.domId),
              `修改素材 ${changed} 位于弹窗 ${hostModal.domId} 内，必须在 affectedScope.modals 中声明`,
            );
          }
        }
      }
    }
    const dedupRefs = (rows) => {
      const seen = new Set();
      return rows.filter((row) => {
        const key = `${row.end}:${row.nodeId}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    };
    const assets = dedupRefs([...scope.assets, ...inferredAssets]);
    const relatedModules = dedupRefs(scope.relatedModules);
    const leaves = [...new Set([...scope.domIds, ...scope.modals, ...inferredLeaves])].map((domId) => ({ domId }));

    // 只读调用 c-check/pixel-scope.mjs 既有导出 affectedDomIds(page, delta, material)
    resolvedDomIds = affectedDomIds(
      pageMeta,
      { whiteboxScope: { relatedModules } },
      { assets, leaves },
    );

    for (const domId of resolvedDomIds) {
      const node = pageMeta.nodes.find((row) => row.domId === domId);
      if (node) {
        need(scope.ends.includes(node.end), `派生受影响节点 ${domId} 属于 ${node.end} 端，未包含在 affectedScope.ends 中`);
      }
    }

    const nextPageForExpansion = { ...pageMeta, files: addPagePrefix(candidateFiles) };
    sharedAudit = sharedExpansion(nextPageForExpansion, addPagePrefix(baselineFiles));

    const allScopes = pixelScope(pageMeta).filter((state) => scope.ends.includes(state.screen.end));
    const secKeys = new Set(
      pageMeta.nodes
        .filter((node) => node.role === 'sec')
        .map((node) => `${node.end}:${node.nodeId}`),
    );
    const affectedNodes = pageMeta.nodes.filter((node) => resolvedDomIds.includes(node.domId));
    const affectedScreenKeys = new Set(
      affectedNodes
        .filter((node) => node.module && secKeys.has(`${node.end}:${node.module}`))
        .map((node) => `${node.end}:${node.module}`),
    );
    const narrowToAffectedScreens = !sharedAudit.changed.length && affectedScreenKeys.size > 0;
    screens = allScopes
      .filter((state) => !narrowToAffectedScreens || affectedScreenKeys.has(`${state.screen.end}:${state.screen.nodeId}`))
      .map((state) => ({
        end: state.screen.end,
        screenId: state.screen.domId,
        caseId: state.caseId,
        evidenceType: state.evidenceType ?? 'full-screen',
        ...(state.panel?.domId ? { panelDomId: state.panel.domId } : {}),
      }));

    let config = null;
    if (existsSync(join(candidateProductRoot, 'js/config.js'))) {
      config = parseConfig(readRegularFileBytes(candidateProductRoot, 'js/config.js').toString('utf8'));
    }
    const allOverlays = config ? overlayCases(pageMeta, config) : [];
    modals = scope.modals.map((modalId) => {
      const found = allOverlays.find((row) => row.overlayId === modalId);
      if (found) return found;
      const node = pageMeta.nodes.find((row) => row.domId === modalId && row.role === 'modal');
      return { end: node.end, overlayId: node.domId, nodeId: node.nodeId, languages: scope.languages, direct: true, verifyIn: 'current-or-direct' };
    });

    if (pageMeta.nodes.length > 0) {
      need(screens.length > 0 || modals.length > 0, '受影响范围未命中任何可验证屏或弹窗目标');
    }
  } else {
    resolvedDomIds = [...new Set([...scope.domIds, ...scope.modals])].sort();
    modals = scope.modals.map((modalId) => ({ overlayId: modalId, languages: scope.languages }));
  }

  const widths = [];
  for (const end of scope.ends) {
    for (const width of scope.widths) {
      if ((end === 'mobile' && width <= 1024) || (end === 'pc' && width >= 1025)) {
        widths.push({ end, width });
      }
    }
  }
  need(widths.length > 0, '受影响范围的 ends 与 widths 组合为空');

  return {
    affectedDomIds: resolvedDomIds,
    sharedAudit,
    scopedTargets: {
      stage: scope.stage,
      languages: scope.languages,
      ends: scope.ends,
      widths,
      screens,
      modals,
    },
  };
}

function checkScopedHtmlAndConfig(candidateProductRoot, declaration, pageMeta) {
  const problems = [];
  const checked = [];
  const scope = declaration.affectedScope;

  if (existsSync(join(candidateProductRoot, 'js/config.js'))) {
    try {
      const parsed = parseConfig(readRegularFileBytes(candidateProductRoot, 'js/config.js').toString('utf8'));
      need(parsed && typeof parsed === 'object', 'js/config.js 配置无效');
      checked.push({ id: 'config:js/config.js', status: 'pass' });
    } catch (error) {
      problems.push({ id: 'config:js/config.js', status: 'fail', reason: error.message });
    }
  }

  const htmlByLang = new Map();
  for (const lang of scope.languages) {
    const rel = `${lang}.html`;
    if (!existsSync(join(candidateProductRoot, rel))) {
      problems.push({ id: `html:${rel}`, status: 'fail', reason: `缺受影响语言入口文件：${rel}` });
      continue;
    }
    const html = readRegularFileBytes(candidateProductRoot, rel).toString('utf8');
    const expectedTag = LANG_TAGS[lang];
    if (expectedTag && !new RegExp(`<html\\b[^>]*\\blang="${expectedTag}"`, 'i').test(html)) {
      problems.push({ id: `html:${rel}:lang`, status: 'fail', reason: `${rel} 缺少预期的 html[lang="${expectedTag}"] 声明` });
    } else {
      checked.push({ id: `html:${rel}`, status: 'pass' });
    }
    htmlByLang.set(lang, html);

    const langConfig = `js/config-${lang}.js`;
    if (existsSync(join(candidateProductRoot, langConfig))) {
      try {
        const parsed = parseConfig(readRegularFileBytes(candidateProductRoot, langConfig).toString('utf8'));
        need(parsed && typeof parsed === 'object', `${langConfig} 配置无效`);
        checked.push({ id: `config:${langConfig}`, status: 'pass' });
      } catch (error) {
        problems.push({ id: `config:${langConfig}`, status: 'fail', reason: error.message });
      }
    }
  }

  if (htmlByLang.size === 0) {
    return { ok: false, checked, problems };
  }

  const hasElementId = (html, id) => new RegExp(`\\bid="${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`).test(html);
  for (const modalId of scope.modals) {
    const missingLangs = [...htmlByLang.entries()]
      .filter(([, html]) => !hasElementId(html, modalId))
      .map(([lang]) => `${lang}.html`);
    if (missingLangs.length) {
      problems.push({ id: `modal:${modalId}`, status: 'fail', reason: `受影响弹窗节点缺失于：${missingLangs.join(', ')}（${modalId}）` });
    } else {
      checked.push({ id: `modal:${modalId}`, status: 'pass' });
    }
  }
  for (const domId of scope.domIds) {
    const node = pageMeta?.nodes?.find((row) => row.domId === domId);
    if (node && !scope.ends.includes(node.end)) continue;
    const missingLangs = [...htmlByLang.entries()]
      .filter(([, html]) => !hasElementId(html, domId))
      .map(([lang]) => `${lang}.html`);
    if (missingLangs.length) {
      problems.push({ id: `dom:${domId}`, status: 'fail', reason: `受影响 DOM 节点缺失于：${missingLangs.join(', ')}（${domId}）` });
    } else {
      checked.push({ id: `dom:${domId}`, status: 'pass' });
    }
  }

  return { ok: problems.length === 0, checked, problems };
}

async function runScopedBrowserCheck(productDir, scopedTargets, affectedDomIdsList, pageMeta) {
  const { browser } = await launchChromium();
  const server = createSafeStaticServer(productDir);
  const checks = [];
  const problems = [];
  try {
    const origin = await server.listen();
    for (const lang of scopedTargets.languages) {
      for (const { end, width } of scopedTargets.widths) {
        const height = end === 'mobile' ? 844 : 1080;
        const context = await browser.newContext({ viewport: { width, height }, reducedMotion: 'reduce', serviceWorkers: 'block' });
        const pageErrors = [];
        const failedRequests = [];
        try {
          await context.route('**/*', (route) => {
            const url = new URL(route.request().url());
            if (url.origin === origin) return route.continue();
            return route.abort();
          });
          const page = await context.newPage();
          page.setDefaultTimeout(5000);
          page.on('pageerror', (error) => pageErrors.push(error.message));
          page.on('response', (response) => {
            const url = new URL(response.url());
            if (url.origin === origin && response.status() >= 400) {
              failedRequests.push(`${response.status()} ${url.pathname}`);
            }
          });
          const response = await page.goto(`${origin}/${lang}.html`);
          if (!response?.ok()) {
            problems.push({ id: `browser:${lang}:${end}:${width}:load`, status: 'fail', reason: `页面加载失败 (${response?.status() ?? 'no-response'})` });
            continue;
          }
          await page.evaluate(() => document.fonts?.ready?.then(() => undefined) ?? undefined);
          const expectedIds = affectedDomIdsList.filter((id) => {
            if (!pageMeta?.nodes) return true;
            const node = pageMeta.nodes.find((row) => row.domId === id);
            return !node || node.end === end;
          });
          const modalIds = scopedTargets.modals
            .filter((row) => !row.end || row.end === end)
            .map((row) => row.overlayId);
          const inspection = await page.evaluate(({ ids, modals, viewportWidth }) => {
            const missingIds = ids.filter((id) => !document.getElementById(id));
            const missingModals = modals.filter((id) => !document.getElementById(id));
            const overflowX = document.documentElement.scrollWidth - viewportWidth;
            return { missingIds, missingModals, overflowX };
          }, { ids: expectedIds, modals: modalIds, viewportWidth: width });

          const caseProblems = [];
          if (pageErrors.length) caseProblems.push(`运行时异常: ${pageErrors.join('；')}`);
          if (failedRequests.length) caseProblems.push(`本地资源 4xx/5xx: ${failedRequests.join(', ')}`);
          if (inspection.missingIds.length) caseProblems.push(`缺受影响 DOM: ${inspection.missingIds.join(', ')}`);
          if (inspection.missingModals.length) caseProblems.push(`缺受影响弹窗: ${inspection.missingModals.join(', ')}`);
          if (inspection.overflowX > 2) caseProblems.push(`横向溢出 ${inspection.overflowX}px`);

          const id = `browser:${lang}:${end}:${width}`;
          if (caseProblems.length) {
            problems.push({ id, status: 'fail', reason: caseProblems.join(' | ') });
          } else {
            checks.push({ id, status: 'pass', lang, end, width, height });
          }
        } finally {
          await context.close();
        }
      }
    }
  } finally {
    try { await browser.close(); } finally { await server.close(); }
  }
  return { ok: problems.length === 0, checks, problems };
}

function buildHotfixCPageMeta(basePageMeta, nextFiles, round, options = {}) {
  const nextPage = structuredClone(basePageMeta);
  if (nextPage.c4) {
    need(
      Boolean(options.patchSource),
      '基于 C4 改稿产物的 C/D 阶段热修需要提供原 patchSource 证据，或回退到 C2 基线 / 走 c:patch 流程',
    );
  }
  nextPage.files = addPagePrefix(nextFiles);
  delete nextPage.version;
  nextPage.version = sha256Hex(nextPage);
  const metaBytes = json(nextPage);
  const tools = [{ name: 'c:hotfix', version: HOTFIX_SCHEMA, result: 'pass' }];
  if (nextPage.c4) tools.push({ name: 'c:patch', version: 'onepage-c4-patch/v1', result: 'pass' });
  const stageRecord = buildStageRecord({
    stage: 'C',
    round,
    result: 'pass',
    inputs: pageInputs(nextPage),
    output: { kind: PAGE_KIND, version: nextPage.version, path: PAGE_META, digest: byteDigest(metaBytes) },
    tools,
  });
  return { nextPage, metaBytes, stageBytes: json(stageRecord) };
}

function verifyCCheckOutcome(audit, scopedTargets, nextPage, sharedAudit) {
  const problems = [];
  if (!audit || audit.status !== 'pass' || !Array.isArray(audit.rounds) || !audit.rounds.length) {
    const roundProblems = audit?.rounds?.at(-1)?.problems ?? [{ reason: 'c:check 未通过' }];
    return { ok: false, problems: roundProblems, round: audit?.rounds?.at(-1) ?? null };
  }
  const latest = audit.rounds.at(-1);
  if (latest.status !== 'pass') {
    problems.push(...(latest.problems?.length ? latest.problems : [{ reason: `c:check 结果为 ${latest.status}` }]));
  }
  if (Array.isArray(latest.notRun) && latest.notRun.length > 0) {
    problems.push({ id: 'c-check:not_run', status: 'not_run', reason: 'c:check 存在未运行检查项（not_run 不算通过）', detail: latest.notRun });
  }
  const failedFindings = (latest.findings ?? []).filter((row) => !['pass', 'n_a'].includes(row.status));
  if (failedFindings.length) {
    problems.push(...failedFindings);
  }
  if (sharedAudit?.changed?.length) {
    if (!latest.root || !existsSync(join(latest.root, REPORT))) {
      problems.push({ id: 'shared-expansion', status: 'fail', reason: '共用依赖变更必须提供 c:check 整屏像素报告（缺 check-report.json）' });
    } else {
      try {
        const report = JSON.parse(readRegular(latest.root, REPORT).toString('utf8'));
        verifySharedExpansion(nextPage, report, sharedAudit);
      } catch (error) {
        problems.push({ id: 'shared-expansion', status: 'fail', reason: error.message });
      }
    }
  }
  if (scopedTargets.modals.length && Array.isArray(latest.findings)) {
    for (const modal of scopedTargets.modals) {
      const modalFailure = latest.findings.find(
        (row) => !['pass', 'n_a'].includes(row.status) && String(row.target ?? row.id ?? '').includes(modal.overlayId),
      );
      if (modalFailure) problems.push(modalFailure);
    }
  }
  return { ok: problems.length === 0, problems, round: latest };
}

export async function runHotfixGate(options = {}) {
  let scratch;
  let lock;
  try {
    const { declaration, declarationSha256, rawBytes: declarationBytes } = loadDeclaration(options);
    const baseline = resolveBaseline(options, declaration);
    const candidateSnapshot = snapshotDeliveryFiles(baseline.candidateProductRoot, { allowEmpty: true });
    const { actualDiff, sharedFiles } = assertDeclarationMatchesDiffAndScope(declaration, baseline, candidateSnapshot.files);

    const scopeInfo = resolveHotfixAffectedScope({
      declaration,
      pageMeta: baseline.pageMeta,
      candidateProductRoot: baseline.candidateProductRoot,
      baselineFiles: baseline.baselineFiles,
      candidateFiles: candidateSnapshot.files,
    });

    const allIsolatedSources = [...baseline.isolatedSources];
    if (typeof options.declaration === 'string') {
      allIsolatedSources.push(plainFilePath(options.declaration, '热修变更声明'));
    }
    if (typeof options.handoffPack === 'string' && options.handoffPack) {
      allIsolatedSources.push(plainDirPath(options.handoffPack, '热修 B3 交接目录'));
    }
    if (typeof options.references === 'string' && options.references) {
      const refFile = plainFilePath(options.references, '热修参考图索引');
      allIsolatedSources.push(refFile, dirname(refFile));
    }
    if (typeof options.consumerContract === 'string' && options.consumerContract) {
      allIsolatedSources.push(plainFilePath(options.consumerContract, '热修消费者合同'));
    }
    const isolatedSources = [...new Set(allIsolatedSources)];

    const runRoot = plainDirPath(options.runDir, '热修运行输出目录');
    for (const src of isolatedSources) {
      need(runRoot !== src && !runRoot.startsWith(src + sep), '热修输出目录不得位于基线、候选或已验输入目录内');
    }

    const lockCandidate = join(runRoot, '.c-hotfix-lock');
    mkdirSync(lockCandidate);
    lock = lockCandidate;

    const round = 1 + Math.max(
      0,
      ...readdirSync(runRoot).map((name) => Number(/^hotfix\.r([1-9]\d*)$/.exec(name)?.[1] ?? 0)),
    );
    need(Number.isSafeInteger(round), '热修轮次号超出安全范围');

    scratch = mkdtempSync(join(runRoot, '.c-hotfix-writing-'));
    for (const src of isolatedSources) assertSeparated(scratch, src);

    const isCStageBuild = baseline.baselineKind === 'c-page-pack' && Boolean(baseline.pageMeta);
    const productRelDir = isCStageBuild ? 'build/page' : 'page';
    const stagedProductDir = join(scratch, productRelDir);
    let buildDir = null;
    let nextPageMeta = null;

    if (isCStageBuild) {
      buildDir = join(scratch, 'build');
      cpSync(baseline.baselinePack, buildDir, { recursive: true, errorOnExist: true, force: false });
      rmSync(stagedProductDir, { recursive: true, force: true });
      mkdirSync(stagedProductDir, { recursive: true });
    } else {
      mkdirSync(stagedProductDir, { recursive: true });
    }

    // 按候选快照逐文件拷贝到独立暂存产物目录（防止原地污染基线、拒绝符号链接）
    for (const [relPath, expectedHash] of Object.entries(candidateSnapshot.files)) {
      const bytes = readRegularFileBytes(baseline.candidateProductRoot, relPath);
      need(bytes.length === expectedHash.bytes && byteDigest(bytes) === expectedHash.sha256, `复制热修候选文件期间内容漂移：${relPath}`);
      const target = join(stagedProductDir, relPath);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, bytes, { flag: 'wx' });
    }
    const stagedVerified = verifyDeliveryFiles(stagedProductDir, candidateSnapshot.files, { label: '热修暂存成品目录' });

    // 1) 干净度与大小写本地引用审计（零放水）
    const cleanliness = auditCleanliness(stagedProductDir, stagedVerified.files);
    if (cleanliness.problems.length > 0) {
      return {
        ok: false,
        status: 'fail',
        stage: declaration.stage,
        reason: '热修成品干净度/本地引用审计未通过，拒绝写入 pass 凭证',
        problems: cleanliness.problems,
      };
    }

    // 2) 受影响语言 HTML / config / 弹窗 / DOM 存在性核验
    const htmlCheck = checkScopedHtmlAndConfig(stagedProductDir, declaration, baseline.pageMeta);
    if (!htmlCheck.ok) {
      return {
        ok: false,
        status: 'fail',
        stage: declaration.stage,
        reason: '热修受影响范围静态/弹窗核验未通过，拒绝写入 pass 凭证',
        problems: htmlCheck.problems,
      };
    }

    // 3) 若具备 C2 构建元信息，更新并封签 build/c2-build-meta.json 后跑静态审计
    const checkEvidence = {
      cleanliness: { status: 'pass', checkedFiles: Object.keys(stagedVerified.files).length },
      htmlAndConfig: { status: 'pass', checked: htmlCheck.checked },
    };

    if (isCStageBuild) {
      const built = buildHotfixCPageMeta(baseline.pageMeta, stagedVerified.files, round, options);
      nextPageMeta = built.nextPage;
      writeFileSync(join(buildDir, PAGE_META), built.metaBytes);
      writeFileSync(join(buildDir, PAGE_STAGE), built.stageBytes);
      const staticAudit = auditStatic(buildDir, nextPageMeta);
      const staticFailures = staticAudit.results.filter((row) => row.status === 'fail');
      if (staticFailures.length > 0) {
        return {
          ok: false,
          status: 'fail',
          stage: declaration.stage,
          reason: '热修静态结构审计未通过，拒绝写入 pass 凭证',
          problems: staticFailures,
        };
      }
      checkEvidence.staticAudit = { status: 'pass', findings: staticAudit.results.length };
    }

    // 4) 受影响范围重测门禁（C/D 基线强制走 c:check，绝不降级）
    const requiresCCheck = isCStageBuild || ['C', 'D'].includes(declaration.stage) || options.checkMode === 'c-check';
    const hasCCheckInputs = Boolean(options.runCCheckImpl || (options.handoffPack && options.references && options.referencesSha256));
    let cCheckRecord = null;
    let checkFiles = null;

    if (requiresCCheck || (hasCCheckInputs && isCStageBuild)) {
      need(isCStageBuild, `${declaration.stage} 阶段热修需要有效的 C2/C4 基线成品包`);
      if (!options.runCCheckImpl) {
        const scopeVersion = options.scopeVersion ?? nextPageMeta.scopeVersion;
        need(
          isDigest(scopeVersion) && options.handoffPack && options.references && isDigest(options.referencesSha256),
          'C/D 阶段热修小验收必须执行 c:check（缺 handoffPack / scopeVersion / references / referencesSha256），禁止跳过像素与浏览器复验',
        );
      }
      const checkOut = join(scratch, 'checks');
      mkdirSync(checkOut);
      const checkFn = options.runCCheckImpl ?? runCCheck;
      const audit = await checkFn({
        pack: buildDir,
        expectVersion: nextPageMeta.version,
        scopeVersion: options.scopeVersion ?? nextPageMeta.scopeVersion,
        out: checkOut,
        references: options.references,
        referencesSha256: options.referencesSha256,
        handoffPack: options.handoffPack,
        consumerContract: options.consumerContract,
        waivers: options.waivers,
        patchSource: {
          ...(options.patchSource ?? {}),
          hotfix: {
            schema: HOTFIX_SCHEMA,
            declaration,
            affectedDomIds: scopeInfo.affectedDomIds,
            scopedTargets: scopeInfo.scopedTargets,
          },
        },
      });
      const verifiedAudit = verifyCCheckOutcome(audit, scopeInfo.scopedTargets, nextPageMeta, scopeInfo.sharedAudit);
      if (!verifiedAudit.ok) {
        return {
          ok: false,
          status: 'fail',
          stage: declaration.stage,
          reason: '热修 c:check 受影响范围复验未通过，拒绝写入 pass 凭证',
          problems: verifiedAudit.problems,
        };
      }
      if (verifiedAudit.round?.root && existsSync(verifiedAudit.round.root)) {
        const checkReal = realpathSync(verifiedAudit.round.root);
        if (checkReal.startsWith(realpathSync(checkOut) + sep)) {
          renameSync(verifiedAudit.round.root, join(scratch, 'check'));
          checkFiles = snapshotDeliveryFiles(join(scratch, 'check')).files;
        }
      }
      rmSync(checkOut, { recursive: true, force: true });
      cCheckRecord = {
        mode: 'c-check',
        status: 'pass',
        version: verifiedAudit.round?.version ?? null,
        pageVersion: nextPageMeta.version,
        stagePath: existsSync(join(scratch, 'check', PAGE_STAGE)) ? 'check/' + PAGE_STAGE : null,
      };
      checkEvidence.scopedVerification = cCheckRecord;
    } else if (typeof options.scopeVerifier === 'function') {
      const outcome = await options.scopeVerifier({
        productDir: stagedProductDir,
        declaration,
        affectedScope: declaration.affectedScope,
        affectedDomIds: scopeInfo.affectedDomIds,
        scopedTargets: scopeInfo.scopedTargets,
        sharedAudit: scopeInfo.sharedAudit,
        files: stagedVerified.files,
      });
      const checks = Array.isArray(outcome?.checks) ? outcome.checks : [];
      const badChecks = checks.filter((row) => !['pass', 'n_a'].includes(row?.status));
      if (!outcome || outcome.ok !== true || checks.length === 0 || badChecks.length > 0) {
        return {
          ok: false,
          status: 'fail',
          stage: declaration.stage,
          reason: outcome?.reason ?? '热修受影响范围复验未通过，拒绝写入 pass 凭证',
          problems: outcome?.problems ?? (badChecks.length ? badChecks : [{ reason: outcome?.reason ?? 'scoped verifier failed or returned empty checks' }]),
        };
      }
      checkEvidence.scopedVerification = { mode: 'scoped-verifier', status: 'pass', checks };
    } else {
      const browserOutcome = await runScopedBrowserCheck(
        stagedProductDir,
        scopeInfo.scopedTargets,
        scopeInfo.affectedDomIds,
        baseline.pageMeta,
      );
      if (!browserOutcome.ok) {
        return {
          ok: false,
          status: 'fail',
          stage: declaration.stage,
          reason: '热修受影响范围浏览器核验未通过，拒绝写入 pass 凭证',
          problems: browserOutcome.problems,
        };
      }
      checkEvidence.scopedVerification = { mode: 'scoped-browser', status: 'pass', checks: browserOutcome.checks };
    }

    // 5) 发布前再复算一次暂存产物逐文件 SHA-256（防校验期间漂移）
    const finalVerified = verifyDeliveryFiles(stagedProductDir, stagedVerified.files, { label: '热修发布前成品目录' });

    const scopedCheckBytes = json(checkEvidence);
    writeFileSync(join(scratch, 'declaration.json'), declarationBytes, { flag: 'wx' });
    writeFileSync(join(scratch, 'scoped-check.json'), scopedCheckBytes, { flag: 'wx' });

    const diffEntries = {
      modified: actualDiff.modified.map((path) => ({
        path,
        before: baseline.baselineFiles[path],
        after: finalVerified.files[path],
      })),
      added: actualDiff.added.map((path) => ({
        path,
        before: null,
        after: finalVerified.files[path],
      })),
      missing: actualDiff.missing.map((path) => ({
        path,
        before: baseline.baselineFiles[path],
        after: null,
      })),
    };

    const recordBody = {
      schema: HOTFIX_SCHEMA,
      round,
      status: 'pass',
      stage: declaration.stage,
      productDir: productRelDir,
      baseline: {
        kind: baseline.baselineKind,
        version: baseline.baselineVersion,
        filesSha256: sha256Hex(baseline.baselineFiles),
      },
      declaration,
      declarationSha256,
      diff: diffEntries,
      affectedScope: declaration.affectedScope,
      affectedDomIds: scopeInfo.affectedDomIds,
      scopedTargets: scopeInfo.scopedTargets,
      ...(scopeInfo.sharedAudit ? { sharedAudit: scopeInfo.sharedAudit } : {}),
      ...(sharedFiles.length ? { sharedFiles } : {}),
      checks: checkEvidence,
      scopedCheckSha256: byteDigest(scopedCheckBytes),
      ...(checkFiles ? { checkFiles } : {}),
      files: finalVerified.files,
      filesSha256: finalVerified.manifestSha256,
      ...(nextPageMeta ? { pageVersion: nextPageMeta.version, scopeVersion: nextPageMeta.scopeVersion } : {}),
    };
    const version = sha256Hex(recordBody);
    const recordBytes = json({ ...recordBody, version });
    const recordDigest = byteDigest(recordBytes);
    writeFileSync(join(scratch, HOTFIX_RECORD), recordBytes, { flag: 'wx' });

    const summaryBody = {
      schema: HOTFIX_SUMMARY_SCHEMA,
      round,
      status: 'pass',
      stage: declaration.stage,
      reason: declaration.reason,
      actor: declaration.actor,
      changedFiles: declaration.changedFiles,
      affectedScope: declaration.affectedScope,
      affectedDomIds: scopeInfo.affectedDomIds,
      scopedTargets: scopeInfo.scopedTargets,
      expanded: Boolean(scopeInfo.sharedAudit?.changed?.length || sharedFiles.length),
      verificationMode: checkEvidence.scopedVerification.mode,
      filesSha256: finalVerified.manifestSha256,
      recordVersion: version,
      recordDigest,
      ...(nextPageMeta ? { pageVersion: nextPageMeta.version } : {}),
    };
    writeFileSync(join(scratch, HOTFIX_SUMMARY), json(summaryBody), { flag: 'wx' });

    const stageInputs = [
      { kind: baseline.baselineKind, version: baseline.baselineVersion, digest: sha256Hex(baseline.baselineFiles) },
      { kind: 'hotfix-declaration', version: declarationSha256, digest: declarationSha256 },
    ];
    const stageRecord = buildStageRecord({
      stage: declaration.stage,
      round,
      result: 'pass',
      inputs: stageInputs,
      output: { kind: HOTFIX_KIND, version, path: HOTFIX_RECORD, digest: recordDigest },
      tools: [{ name: 'c:hotfix', version: HOTFIX_SCHEMA, result: 'pass' }],
    });
    const stageBytes = json(stageRecord);
    writeFileSync(join(scratch, HOTFIX_STAGE), stageBytes, { flag: 'wx' });

    // 发布前自验（含逐文件 SHA-256、顶层清单、build/check 证据与摘要一致性）
    const selfCheck = verifyHotfixRound(join(scratch, HOTFIX_STAGE), { expectedVersion: version, beforePublish: true });
    need(selfCheck.ok, '热修轮次发布前自验失败：' + selfCheck.reason);

    const roundName = 'hotfix.r' + round;
    need(!readdirSync(runRoot).includes(roundName), '热修禁止覆盖已有轮次目录：' + roundName);
    const target = join(runRoot, roundName);
    options.beforePublish?.(join(target, HOTFIX_STAGE), stageBytes);
    renameSync(scratch, target);
    scratch = undefined;

    return {
      ok: true,
      status: 'pass',
      round,
      pack: target,
      recordPath: join(target, HOTFIX_RECORD),
      summaryPath: join(target, HOTFIX_SUMMARY),
      stagePath: join(target, HOTFIX_STAGE),
      productDir: join(target, productRelDir),
      ...(isCStageBuild ? { pagePack: join(target, 'build'), pageVersion: nextPageMeta.version } : {}),
      ...(cCheckRecord?.stagePath ? { checkStagePath: join(target, cCheckRecord.stagePath), checkVersion: cCheckRecord.version } : {}),
      version,
      filesSha256: finalVerified.manifestSha256,
      changedFiles: declaration.changedFiles,
      affectedScope: declaration.affectedScope,
      affectedDomIds: scopeInfo.affectedDomIds,
    };
  } catch (error) {
    return {
      ok: false,
      status: 'fail',
      reason: error.message,
      problems: [{ reason: error.message }],
    };
  } finally {
    if (scratch) rmSync(scratch, { recursive: true, force: true });
    if (lock) rmdirSync(lock);
  }
}

export function verifyHotfixRound(stageRecordPath, { expectedVersion, beforePublish = false } = {}) {
  try {
    const file = plainFilePath(stageRecordPath, '热修阶段凭证');
    const root = dirname(file);
    need(basename(file) === HOTFIX_STAGE, '热修凭证文件名必须为 stage-record.json');
    let dirRound = null;
    if (!beforePublish) {
      const match = /^hotfix\.r([1-9]\d*)$/.exec(basename(root));
      need(match, '热修凭证必须位于已发布的 hotfix.r<N> 目录内');
      dirRound = Number(match[1]);
    }
    const stageRecord = JSON.parse(readRegular(root, HOTFIX_STAGE).toString('utf8'));
    const { version: stageVersion, ...stageBody } = stageRecord;
    need(
      stageVersion === sha256Hex(stageBody)
      && stageBody.result === 'pass'
      && stageBody.output?.kind === HOTFIX_KIND
      && stageBody.output?.path === HOTFIX_RECORD,
      '热修阶段凭证结构或签名无效',
    );
    const recordBytes = readRegular(root, HOTFIX_RECORD);
    const record = JSON.parse(recordBytes.toString('utf8'));
    const { version, ...body } = record;
    need(
      body.schema === HOTFIX_SCHEMA
      && body.status === 'pass'
      && version === sha256Hex(body)
      && stageBody.stage === body.stage
      && stageBody.round === body.round
      && (dirRound === null || dirRound === body.round)
      && stageBody.output.version === version
      && stageBody.output.digest === byteDigest(recordBytes),
      '热修记录摘要、轮次、阶段或版本漂移',
    );
    if (expectedVersion !== undefined) {
      need(isDigest(expectedVersion) && version === expectedVersion, '热修记录版本与预期不一致');
    }
    const declBytes = readRegular(root, 'declaration.json');
    need(byteDigest(declBytes) === body.declarationSha256, '热修变更声明文件摘要漂移');
    const scopedCheckBytes = readRegular(root, 'scoped-check.json');
    need(
      byteDigest(scopedCheckBytes) === body.scopedCheckSha256
      && equal(JSON.parse(scopedCheckBytes.toString('utf8')), body.checks),
      '热修受影响范围校验记录（scoped-check.json）漂移；必须重新验收',
    );
    const summary = JSON.parse(readRegular(root, HOTFIX_SUMMARY).toString('utf8'));
    need(
      summary.schema === HOTFIX_SUMMARY_SCHEMA
      && summary.status === 'pass'
      && summary.round === body.round
      && summary.stage === body.stage
      && equal(summary.changedFiles, body.declaration.changedFiles)
      && summary.recordVersion === version
      && summary.recordDigest === byteDigest(recordBytes)
      && summary.filesSha256 === body.filesSha256
      && equal(summary.affectedScope, body.affectedScope)
      && equal(summary.affectedDomIds, body.affectedDomIds),
      '热修验收摘要与记录不一致',
    );
    need(typeof body.productDir === 'string' && ['page', 'build/page'].includes(body.productDir), '热修记录产物目录字段非法');
    const expectedTopEntries = [
      HOTFIX_STAGE,
      HOTFIX_RECORD,
      HOTFIX_SUMMARY,
      'declaration.json',
      'scoped-check.json',
      body.productDir === 'build/page' ? 'build' : 'page',
      ...(body.checkFiles ? ['check'] : []),
    ].sort();
    const actualTopEntries = readdirSync(root).sort();
    if (!equal(actualTopEntries, expectedTopEntries)) {
      const extra = actualTopEntries.filter((name) => !expectedTopEntries.includes(name));
      const missing = expectedTopEntries.filter((name) => !actualTopEntries.includes(name));
      const detail = [extra.length ? '新增未登记: ' + extra.join(', ') : '', missing.length ? '缺失: ' + missing.join(', ') : ''].filter(Boolean).join('；');
      throw new Error(`热修轮次目录存在未登记或缺失文件（${detail}）；必须重新验收`);
    }
    const productRoot = join(root, body.productDir);
    const verified = verifyDeliveryFiles(productRoot, body.files, { label: '热修交付产物目录' });
    need(verified.manifestSha256 === body.filesSha256, '热修交付总指纹漂移；必须重新验收');
    if (body.productDir === 'build/page') {
      const checkedBuild = checkPage({
        pack: join(root, 'build'),
        expectVersion: body.pageVersion,
        scopeVersion: body.scopeVersion,
      });
      need(checkedBuild.ok, `热修 build/ 包校验失败（${checkedBuild.reason}）；必须重新验收`);
    }
    if (body.checkFiles) {
      verifyDeliveryFiles(join(root, 'check'), body.checkFiles, { label: '热修 c:check 证据目录' });
    }
    return { ok: true, record, summary, stageRecord, productDir: productRoot };
  } catch (error) {
    return { ok: false, reason: '热修验包失败：' + error.message };
  }
}

const CLI_FLAGS = {
  'baseline-pack': 'baselinePack',
  'baseline-version': 'baselineVersion',
  'baseline-manifest': 'baselineManifest',
  'baseline-manifest-sha256': 'baselineManifestSha256',
  'baseline-check': 'baselineCheck',
  'baseline-check-version': 'baselineCheckVersion',
  'candidate-dir': 'candidateDir',
  'page-pack': 'pagePack',
  declaration: 'declaration',
  'declaration-sha256': 'declarationSha256',
  'run-dir': 'runDir',
  'scope-version': 'scopeVersion',
  'handoff-pack': 'handoffPack',
  'consumer-contract': 'consumerContract',
  references: 'references',
  'references-sha256': 'referencesSha256',
  'check-mode': 'checkMode',
  verify: 'verify',
  'expected-version': 'expectedVersion',
};

export async function main(argv) {
  try {
    const { values } = parseArgs({
      args: argv,
      options: {
        help: { type: 'boolean' },
        ...Object.fromEntries(Object.keys(CLI_FLAGS).map((key) => [key, { type: 'string' }])),
      },
    });
    if (values.help) {
      console.log('c:hotfix ' + Object.keys(CLI_FLAGS).map((key) => `--${key} <值>`).join(' '));
      return 0;
    }
    const options = Object.fromEntries(Object.entries(CLI_FLAGS).map(([flag, name]) => [name, values[flag]]));
    if (options.verify) {
      const checked = verifyHotfixRound(options.verify, { expectedVersion: options.expectedVersion });
      console.log(JSON.stringify(checked));
      return checked.ok ? 0 : 1;
    }
    const result = await runHotfixGate(options);
    console.log(JSON.stringify(result));
    return result.ok ? 0 : 1;
  } catch (error) {
    console.error(JSON.stringify({ ok: false, status: 'fail', reason: error.message }));
    return 1;
  }
}

function isDirectEntry() {
  if (!process.argv[1]) return false;
  const selfPath = fileURLToPath(import.meta.url);
  try {
    return realpathSync.native(resolve(process.argv[1])) === realpathSync.native(selfPath);
  } catch {
    return resolve(process.argv[1]) === resolve(selfPath);
  }
}

if (isDirectEntry()) {
  process.exitCode = await main(process.argv.slice(2));
}
