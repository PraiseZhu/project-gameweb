import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { StoppedError, isStoppedError, stoppedResult } from './stopped.mjs';
import {
  buildStageRecord,
  buildSupplementRecord,
  loadCurrentB1,
  readJsonFileDigest,
} from './stage-record.mjs';
import {
  hasRunPointer,
  resolveExistingRunDir,
  nextStageRound,
  writeJsonFile,
} from './run-dir.mjs';
import { parseArgv, prepareEnv } from './a-scope.mjs';
import { loadProjectConfig, writeProjectConfigAtomic } from './project-config.mjs';
import { collectB2 } from './b-collect.mjs';
import { fatalDesignProblems } from './problems.mjs';
import { canonicalJson, sha256Hex } from './canonical.mjs';
import { dynamicNamingFiles } from './b-dynamic-naming.mjs';
import { renderCopyShortenMarkdown } from './b-copy-shorten.mjs';

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_RUN_ROOT = resolve(PACKAGE_ROOT, '../..');

export const USAGE = `用法：
  npm --prefix standards/one-page run b:supplement -- --run-dir <A/B1 的运行目录> [--dynamic-naming] [--reselect-l10n-batches]

读最新有效 B1 记录，把稿上定不了的项合并成卡片。可选 --l10n-snapshot <飞书表快照>。字体文件按配置 fonts.resources[].file 相对项目配置目录读取。
不出交接包。`;

function asText(value) {
  if (value == null || value === true || value === false) return '';
  return String(value);
}

function stoppedResultB2(err) {
  const result = stoppedResult(err);
  if (!isStoppedError(err)) result.message = 'B2 补充说明收集失败，已停止。';
  else if (!result.message) result.message = err.message;
  if (isStoppedError(err) && !/B2|B1|卡片/.test(result.message)) {
    result.message = err.message;
  }
  return result;
}

function assertNoSecret(value, secret) {
  if (!secret) return;
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  if (text.includes(secret)) throw new Error('internal: refused to write secret');
}

function writeRawJson(filePath, value) {
  if (existsSync(filePath)) throw new StoppedError('exists', '记录文件已存在，未覆盖。');
  writeFileSync(filePath, `${JSON.stringify(value)}\n`, { encoding: 'utf8', flag: 'wx' });
}

function nextB2Round(dir) {
  let max = 0;
  for (const name of readdirSync(dir)) {
    const match = /^b2\.r(\d+)$/.exec(name);
    if (match) max = Math.max(max, Number(match[1]));
  }
  return max + 1;
}

function allocB2Dir(dir) {
  let round = nextB2Round(dir);
  for (let i = 0; i < 8; i += 1) {
    const outDir = join(dir, `b2.r${round}`);
    if (!existsSync(outDir)) {
      mkdirSync(outDir);
      return { round, outDir };
    }
    round += 1;
  }
  throw new StoppedError('exists', '无法分配 B2 输出目录，请重试。');
}

function latestFatalDesignExtract(dir) {
  let best = null;
  for (const name of readdirSync(dir)) {
    if (!name.startsWith('stage-B-') || !name.endsWith('.json')) continue;
    let record;
    try {
      record = JSON.parse(readFileSync(join(dir, name), 'utf8'));
    } catch {
      continue;
    }
    if (record?.stage !== 'B' || record.output?.kind !== 'b-extract' || record.result !== 'fail') continue;
    const problems = Array.isArray(record.problems) ? record.problems : [];
    if (!fatalDesignProblems(problems).length) continue;
    if (!best || (record.round || 0) >= (best.round || 0)) best = { round: record.round || 0, problems };
  }
  return best;
}

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, 'utf8'));
}

function loadB1Materials(b1) {
  const arts = b1.extract.artifacts;
  const snapshot = readJson(arts.snapshot.path);
  const scope = readJson(arts.scope.path);
  return { snapshot, scope, extract: b1.extract, stagePath: b1.stagePath, record: b1.record };
}

function collectPriorNodeIds(dir, currentB1) {
  const ids = new Set();
  // 当前轮次目录名从成果路径推（b1.r<N>/inventory-pc.json），推不出就保守不排除——
  // 消失位置本来就不在当前清单里，多扫一轮不改变结论，只是稍慢。
  const currentRoundDir = (() => {
    const sample = currentB1?.extract?.artifacts?.inventories?.pc?.path ?? currentB1?.extract?.artifacts?.inventories?.mobile?.path;
    if (typeof sample !== 'string') return null;
    const parts = sample.replace(/\\/g, '/').split('/');
    const hit = parts.find((part) => /^b1\.r\d+$/.test(part));
    return hit ?? null;
  })();
  let entries = [];
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return ids; }
  for (const entry of entries) {
    if (!entry.isDirectory() || !/^b1\.r\d+$/.test(entry.name)) continue;
    if (currentRoundDir && entry.name === currentRoundDir) continue;
    const roundPath = join(dir, entry.name);
    for (const file of ['inventory-pc.json', 'inventory-mobile.json']) {
      const filePath = join(roundPath, file);
      if (!existsSync(filePath)) continue;
      try {
        const inv = JSON.parse(readFileSync(filePath, 'utf8'));
        const payload = inv.inventory ?? inv;
        const walkNodes = (list) => {
          for (const node of list || []) {
            if (node?.id) ids.add(node.id);
          }
        };
        walkNodes(payload.nodes);
        for (const group of Object.values(payload.attachments || {})) {
          for (const item of group || []) {
            walkNodes(item.nodes);
            for (const variant of item.variants || []) walkNodes(variant.nodes);
          }
        }
      } catch { /* 坏的历史清单不作证据，跳过 */ }
    }
  }
  return ids;
}

function loadL10n(path) {
  if (!path) return null;
  if (!existsSync(path)) {
    throw new StoppedError('l10n-missing', `译文快照不存在：${path}`);
  }
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw new StoppedError('l10n-invalid', '译文快照不是合法 JSON');
  }
}

export function loadL10nInput(input) {
  if (!input) return null;
  const paths = Array.isArray(input)
    ? input
    : (typeof input === 'string' && input.includes(',') ? input.split(',').map((part) => part.trim()).filter(Boolean) : [input]);
  if (paths.length > 1) {
    const sheets = paths.map((path, index) => {
      const raw = loadL10n(path);
      if (!raw || typeof raw !== 'object') {
        throw new StoppedError('l10n-invalid', `译文快照第 ${index + 1} 个工作表无法解析`);
      }
      const entry = raw.table && typeof raw.table === 'object' && Array.isArray(raw.table.values) ? raw.table : raw;
      if (!Array.isArray(entry.values)) {
        throw new StoppedError('l10n-invalid', `译文快照第 ${index + 1} 个工作表缺少合法 values 数组`);
      }
      return {
        name: entry.name ?? entry.title ?? raw.name ?? raw.title ?? `sheet-${index + 1}`,
        ...(entry.sheetId != null ? { sheetId: entry.sheetId } : raw.sheetId != null ? { sheetId: raw.sheetId } : {}),
        values: entry.values,
        ...(entry.rowMeta && typeof entry.rowMeta === 'object' ? { rowMeta: entry.rowMeta } : {}),
        ...(raw.source ? { source: raw.source } : {}),
      };
    });
    return { sheets, source: sheets[0]?.source ?? {} };
  }
  return loadL10n(paths[0]);
}

function configsDiffer(a, b) {
  return canonicalJson(a) !== canonicalJson(b);
}

export async function runBSupplement(options = {}) {
  try {
    return await runBSupplementInner(options);
  } catch (err) {
    if (isStoppedError(err)) return stoppedResultB2(err);
    throw err;
  }
}

async function runBSupplementInner(options) {
  const runRoot = options.runRoot ?? DEFAULT_RUN_ROOT;
  if (!hasRunPointer(options)) {
    throw new StoppedError('need-run-dir', '必须带 --run-dir（A 返回的目录）或 --run-id。');
  }
  const existing = resolveExistingRunDir(runRoot, options);
  const dir = existing.dir;
  const secret = options.tokenValue || process.env.FIGMA_ACCESS_TOKEN || '';
  const b1 = loadCurrentB1(dir);
  if (!b1.ok) {
    const fatal = latestFatalDesignExtract(dir);
    if (fatal) {
      return {
        ok: false,
        result: 'fail',
        questions: [],
        problems: fatal.problems,
        message: 'B2 发现设计稿致命结构错误（分屏缺失、分屏重号、重复屏号或状态变体结构覆写），已退回设计稿，不再发问答卡片。',
      };
    }
    const tampered = /已被改动|完整性摘要|不是合法 JSON/.test(b1.reason);
    throw new StoppedError(tampered ? 'b1-tampered' : 'b1-missing', b1.reason);
  }
  const allocated = allocB2Dir(dir);
  const materials = loadB1Materials(b1);
  const loaded = loadProjectConfig(runRoot, materials.scope.fileKey, materials.scope.nodeId);
  const l10nSource = options.l10nSnapshots ?? options.l10nSnapshot
    ?? (existsSync(join(dir, 'l10n-snapshot.json')) ? join(dir, 'l10n-snapshot.json') : null);
  const l10n = l10nSource ? loadL10nInput(l10nSource) : null;

  // 迁移归属证据（2026-12-14 数据损坏修复）：本 run 早前轮次的 b1 清单节点 id 集合。
  // 当前轮清单里的 id 不算（消失位置当然不在）；跨轮目录名按 b1.r<数字> 排序。
  const priorNodeIds = collectPriorNodeIds(dir, b1);
  const collected = collectB2({
    snapshot: materials.snapshot,
    scope: materials.scope,
    priorNodeIds,
    config: options.dynamicNaming === true ? {
      ...loaded.config,
      meta: { ...loaded.config.meta, dynamicNaming: { ...loaded.config.meta?.dynamicNaming, enabled: true } },
    } : loaded.config,
    l10nSnapshot: l10n,
    reselectL10nBatches: options.reselectL10nBatches,
    configDir: dirname(loaded.path),
    fontDiscovery: options.fontDiscovery,
  });

  if (configsDiffer(loaded.config, collected.workingConfig)) {
    writeProjectConfigAtomic(loaded.path, collected.workingConfig);
  }

  const written = writeB2Outputs({
    dir,
    runId: existing.runId,
    allocated,
    materials,
    collected,
    config: collected.workingConfig,
    l10n,
    secret,
    beforePublish:options.beforePublish,
  });
  return {
    ok: collected.result === 'pass',
    result: collected.result,
    ...written,
    questions: collected.questions,
    todos: collected.todos,
    message: collected.result === 'pass'
      ? 'B2 补充说明已齐，可以交 B3。'
      : collected.result === 'needs-input'
        ? 'B2 还有卡片未答完或字体未定，请用 Cindy 卡片确认后再跑 b:answer。'
        : collected.fatalDesign?.length
          ? 'B2 发现设计稿致命结构错误（分屏缺失、分屏重号、重复屏号或状态变体结构覆写），已退回设计稿，不再发问答卡片。'
          : 'B2 发现须退回设计稿的问题。',
  };
}

function artifact(filePath) {
  return filePath ? { path: resolve(filePath), digest: readJsonFileDigest(filePath) } : null;
}

function writeB2Outputs({ dir, runId, allocated, materials, collected, config, l10n, secret, beforePublish }) {
  const outDir = allocated.outDir;
  const questionsPath = join(outDir, 'questions.json');
  const translationsPath = join(outDir, 'translations.json');
  const todosPath = join(outDir, 'todos.json');
  const configPath = join(outDir, 'config.snapshot.json');
  const problemsPath = join(outDir, 'problems.json');
  const fontAuditPath = join(outDir, 'font-audit.json');
  const dataContractPath = join(outDir, 'data-contract.json');
  const sampleIndexPath = join(outDir, 'data-samples.json');
  const dataCheckPath = join(outDir, 'data-check.json');
  const designContractsPath = join(outDir, 'design-contracts.json');
  const copyShortenListPath = join(outDir, 'copy-shorten-list.json');
  const copyShortenListMarkdownPath = join(outDir, 'copy-shorten-list.md');
  const copyShortenListMarkdownJsonPath = join(outDir, 'copy-shorten-list-markdown.json');
  const supplementPath = join(outDir, 'b-supplement.json');
  const namingArtifacts = {};
  const namingFiles = dynamicNamingFiles(collected.dynamicNaming);
  assertNoSecret(namingFiles, secret);
  for (const [end, files] of Object.entries(namingFiles)) {
    const endDir = join(outDir, 'dynamic-naming', end);
    mkdirSync(endDir, { recursive: true });
    namingArtifacts[end] = {};
    for (const [key, { filename, value, text }] of Object.entries(files)) {
      const path = join(endDir, filename);
      if (text) {
        writeFileSync(path, value, { encoding: 'utf8', flag: 'wx' });
        namingArtifacts[end][key] = { path: resolve(path), digest: sha256Hex(value) };
      } else {
        writeJsonFile(path, value);
        namingArtifacts[end][key] = artifact(path);
      }
    }
  }
  let l10nPath = null;
  assertNoSecret(collected.questions, secret);
  assertNoSecret(collected.translations, secret);
  assertNoSecret(collected.todos, secret);
  assertNoSecret(config, secret);
  writeJsonFile(questionsPath, collected.questions);
  writeJsonFile(translationsPath, collected.translations);
  writeJsonFile(todosPath, collected.todos);
  writeJsonFile(configPath, config);
  writeJsonFile(problemsPath, collected.problems);
  writeJsonFile(fontAuditPath, collected.fontAudit);
  writeJsonFile(dataContractPath, collected.dataContract);
  writeJsonFile(sampleIndexPath, collected.sampleIndex);
  writeJsonFile(dataCheckPath, collected.dataCheck);
  assertNoSecret(collected.designContracts, secret);
  assertNoSecret(collected.copyShortenList, secret);
  writeJsonFile(designContractsPath, collected.designContracts);
  writeJsonFile(copyShortenListPath, collected.copyShortenList);
  const copyShortenMarkdown = renderCopyShortenMarkdown(collected.copyShortenList);
  assertNoSecret(copyShortenMarkdown, secret);
  writeFileSync(copyShortenListMarkdownPath, copyShortenMarkdown, { encoding: 'utf8', flag: 'wx' });
  // b-handoff 把所有 supplement.artifacts 当 JSON 读取；md 以 JSON 字符串侧车登记，正文仍是可读 md。
  writeJsonFile(copyShortenListMarkdownJsonPath, copyShortenMarkdown);
  if (l10n) {
    l10nPath = join(outDir, 'l10n-snapshot.json');
    writeRawJson(l10nPath, l10n);
  }
  const supplement = buildSupplementRecord({
    b1Version: materials.extract.version,
    fileVersion: materials.snapshot.fileVersion,
    result: collected.result,
    artifacts: {
      b1: artifact(materials.record.output.path),
      questions: artifact(questionsPath),
      translations: artifact(translationsPath),
      todos: artifact(todosPath),
      config: artifact(configPath),
      problems: artifact(problemsPath),
      l10n: l10nPath ? artifact(l10nPath) : null,
      fontAudit: artifact(fontAuditPath),
      dataContract: artifact(dataContractPath),
      sampleIndex: artifact(sampleIndexPath),
      dataCheck: artifact(dataCheckPath),
      designContracts: artifact(designContractsPath),
      copyShortenList: artifact(copyShortenListPath),
      copyShortenListMarkdown: { path: resolve(copyShortenListMarkdownJsonPath), digest: sha256Hex(copyShortenMarkdown), markdownPath: resolve(copyShortenListMarkdownPath) },
      ...(Object.keys(namingArtifacts).length ? { dynamicNaming: namingArtifacts } : {}),
    },
    completionContract: 'b2-input-completion/v1',
  });
  assertNoSecret(supplement, secret);
  writeJsonFile(supplementPath, supplement);

  const stageRound = nextStageRound(dir, 'B');
  const inputs = [
    {
      kind: 'b-extract',
      version: materials.extract.version,
      path: resolve(materials.record.output.path),
      digest: materials.extract.recordDigest,
    },
    {
      kind: 'config',
      version: readJsonFileDigest(configPath),
      path: resolve(configPath),
      digest: readJsonFileDigest(configPath),
    },
  ];
  if (l10nPath) {
    inputs.push({
      kind: 'l10n-snapshot',
      version: readJsonFileDigest(l10nPath),
      path: resolve(l10nPath),
      digest: readJsonFileDigest(l10nPath),
    });
  }
  for (const font of collected.fontInputs || []) {
    inputs.push({
      kind: 'font-file',
      version: font.digest,
      path: resolve(font.path),
      digest: font.digest,
    });
  }
  const stageDraft = buildStageRecord({
    stage: 'B',
    round: stageRound,
    inputs,
    output: {
      kind: 'b-supplement',
      version: supplement.version,
      path: resolve(supplementPath),
      digest: supplement.recordDigest,
    },
    result: collected.result,
    problems: collected.problems,
    tools: [{ name: 'b-supplement', version: supplement.version, result: collected.result }],
    devTodo: collected.todos.filter((item) => ['link-url-pending','social-identity-pending'].includes(item.kind)),
  });
  assertNoSecret(stageDraft, secret);
  const stagePath = join(dir, `stage-B-${stageDraft.version}.json`);
  if (collected.result === 'pass') beforePublish?.(stagePath,Buffer.from(canonicalJson(stageDraft) + '\n'));
  writeJsonFile(stagePath, stageDraft);
  return {
    runDir: dir,
    runId,
    round: allocated.round,
    outDir,
    questionsPath: resolve(questionsPath),
    translationsPath: resolve(translationsPath),
    todosPath: resolve(todosPath),
    supplementPath: resolve(supplementPath),
    stagePath: resolve(stagePath),
    problemsPath: resolve(problemsPath),
    designContractsPath: resolve(designContractsPath),
    copyShortenListPath: resolve(copyShortenListPath),
    copyShortenListMarkdownPath: resolve(copyShortenListMarkdownPath),
    stageVersion: stageDraft.version,
    problems: collected.problems,
    ...(Object.keys(namingArtifacts).length ? { dynamicNaming: namingArtifacts } : {}),
  };
}

export async function main(argv, extras = {}) {
  const dynamicNaming = argv.includes('--dynamic-naming');
  let args;
  try {
    args = parseArgv(argv.filter(arg => arg !== '--dynamic-naming'));
  } catch (err) {
    return emitStopped(err, extras);
  }
  if (args.help) {
    (extras.log ?? console.log)(USAGE);
    return 0;
  }
  try {
    prepareEnv({ envFile: args.envFile, envDir: extras.envDir });
  } catch (err) {
    return emitStopped(err, extras);
  }
  const result = await runBSupplement({
    runRoot: args.runRoot,
    runDir: args.runDir,
    runId: args.runId,
    dynamicNaming,
    reselectL10nBatches: args.reselectL10nBatches === true,
    l10nSnapshot: args.l10nSnapshot,
    tokenValue: extras.tokenValue,
    fontDiscovery: extras.fontDiscovery,
  });
  const errOut = extras.err ?? console.error;
  const out = extras.log ?? console.log;
  errOut(result.message);
  if (result.ok) errOut(`${result.supplementPath}\n${result.stagePath}`);
  const printable = { ...result };
  if (asText(extras.tokenValue) && JSON.stringify(printable).includes(String(extras.tokenValue))) {
    throw new Error('internal: refused to print secret');
  }
  out(JSON.stringify(printable, null, 2));
  return result.result === 'stopped' ? 1 : 0;
}

function emitStopped(err, extras) {
  const result = stoppedResultB2(err);
  (extras.err ?? console.error)(result.message);
  (extras.log ?? console.log)(JSON.stringify(result, null, 2));
  return 1;
}
