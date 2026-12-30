// P 预览压缩（issue #250）：D 验收之后、E 之前，只为 XD Site 预览产出旁路压缩副本。
// 主链（D/F/E/G/H）继续消费未压缩成品；G 交付包仍是完整字库与 q90/无损 WebP（H19/H22）。
// 压缩只作用在副本上：有损 WebP（默认 quality 70、保留 alpha 通道）、字体子集
// （全部目标语言文案 + ASCII，输出 woff2），引用原地改写，体积预算默认 15,000,000 字节。
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { sha256Hex } from '../canonical.mjs';
import { byteDigest, isDigest } from '../handoff-check.mjs';
import { checkDesignApproved } from '../d-proof.mjs';
import { buildStageRecord } from '../stage-record-builder.mjs';
import { ASSET_MANIFEST } from '../assets-manifest.mjs';

export const P_KIND = 'p-preview-compress';
export const P_REPORT = 'compression-report.json';
export const P_STAGE = 'stage-record.json';
export const P_SCHEMA = 'onepage-p-preview-compress/v1';
export const P_DEFAULTS = Object.freeze({ quality: 70, method: 6, budgetBytes: 15_000_000, maxMeanError: 24 });
const IMAGE = /\.(png|webp)$/i;
const FONT = /\.(ttf|otf|woff|woff2)$/i;
const TEXTLIKE = /\.(html|css|js|json|txt|md|svg)$/i;
const helper = fileURLToPath(new URL('./p-compress-helper.py', import.meta.url));

/** assets/retained/** 是溯源留档原件，不参与预览压缩与副本体积统计。 */
export const isRetainedPath = (rel) => typeof rel === 'string' && rel.startsWith('assets/retained/');

export function requireP(condition, message) {
  if (!condition) throw new Error(message);
}

// STATUS_DLL_INIT_FAILED（0xC0000142 = 3221225794）：Windows 在用户对象/桌面堆耗尽时
// 对新进程 DLL 初始化的瞬时崩溃，与素材内容无关（实证 2026-12-15：同一字节素材独立
// 复跑 30/30 成功，顺序复跑 0 失败，仅在长链高并发时零星 3/173 命中）。
// 窄门重试：只认这一个状态码，重试有上限；编码/核验类真实失败（非零且非此码）原样抛出。
const DLL_INIT_FAILED = 3221225794;
/**
 * DLL_INIT_FAILED 窄门重试 + 壳层 fallback 驱动（可注入 invoke 便于单测）：
 * 1. 直 spawn 最多 maxDirect 次，只在 status===DLL_INIT_FAILED 时重试（指数退避）；
 * 2. 直 spawn 耗尽仍是 DLL_INIT_FAILED 才进壳层 fallback（最多 maxShell 次）；
 * 3. 其他一切状态码（含 0 与非零真实失败）立即放行，不重试不兜底——
 *    编码/核验类失败必须原样暴露，fallback 不是错误遮罩。
 * 返回 { result, directAttempts, fallbackAttempts }。sleep 注入便于测试免等待。
 */
export function drivePythonSpawn(invokeDirect, invokeShell, { maxDirect = 8, maxShell = 3, sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) } = {}) {
  let result;
  let directAttempts = 0;
  for (;;) {
    directAttempts += 1;
    result = invokeDirect();
    if (result.status !== DLL_INIT_FAILED || directAttempts >= maxDirect) break;
    // 退避等待：瞬时资源（桌面堆/用户对象）需要时间被系统回收；同步阻塞退避
    // 不改变压缩语义——素材核验、字节比较、画质阈值全部只对最终成功的那次运行生效。
    sleep(Math.min(200 * 2 ** directAttempts, 3000));
  }
  // 壳层 fallback（2026-12-15 Lead 裁定，report r043i45tw5yx5fbrvj07dkhf 回执）：
  // 只在 exit=0xC0000142 且窄门重试耗尽后启用——cmd.exe 壳层 spawn 做进程树隔离，
  // 绕过父进程句柄/桌面堆继承路径。其他退出码照旧失败。每次启用记入返回值，
  // 由调用方写进 P 记录（素材、原始退出码、fallback 次数）。核验只看最终成功那次。
  let fallbackAttempts = 0;
  if (result.status === DLL_INIT_FAILED) {
    for (;;) {
      fallbackAttempts += 1;
      result = invokeShell();
      if (result.status !== DLL_INIT_FAILED || fallbackAttempts >= maxShell) break;
      sleep(Math.min(500 * fallbackAttempts, 2000));
    }
  }
  return { result, directAttempts, fallbackAttempts };
}

function pythonRun(args, python = 'python3') {
  // windowsHide：每个 python.exe 控制台子进程默认会占用桌面堆分配控制台窗口，
  // 长链 200+ 次 spawn 耗尽桌面堆后即 0xC0000142。隐藏窗口不分配该资源（2026-12-15
  // Lead 裁定精神：先把并发/资源占用降下来；本链本来就是串行 spawn，并发已是 1）。
  const invokeDirect = () => spawnSync(python, ['-B', helper, ...args], { encoding: 'utf8', timeout: 300_000, maxBuffer: 64 * 1024 * 1024, windowsHide: true });
  const shellQuote = (value) => '"' + String(value).replace(/"/g, '""') + '"';
  const command = [python, '-B', helper, ...args].map(shellQuote).join(' ');
  const invokeShell = () => spawnSync(command, { encoding: 'utf8', timeout: 300_000, maxBuffer: 64 * 1024 * 1024, shell: true, windowsHide: true });
  const { result, fallbackAttempts } = drivePythonSpawn(invokeDirect, invokeShell);
  if (result.error?.code === 'ENOENT' || result.status === 3) {
    throw new Error('P 需要现有 Python 3、Pillow（含 WebP）与 fontTools（含 brotli），未发布压缩副本。');
  }
  requireP(result.status === 0, '压缩或字体子集核验失败：' + (result.status != null && result.status !== 0 ? 'exit=' + result.status + ' ' : '') + String(result.stderr || result.stdout || '').slice(0, 400));
  const facts = JSON.parse(result.stdout);
  // 壳层 fallback 启用证据（Lead 裁定 2026-12-15）：素材、原始退出码、fallback 次数随
  // 核验事实返回，由压缩报告携带——隐藏掉它会让人看不到系统级崩溃被绕过的事实。
  if (fallbackAttempts) facts.shellFallback = { attempts: fallbackAttempts, originalExit: DLL_INIT_FAILED };
  return facts;
}

function walk(root, prefix = '') {
  const paths = [];
  for (const name of readdirSync(join(root, prefix)).sort()) {
    const path = prefix ? prefix + '/' + name : name;
    const stat = lstatSync(join(root, path));
    requireP(!stat.isSymbolicLink(), '副本不允许符号链接');
    if (stat.isDirectory()) paths.push(...walk(root, path));
    else if (stat.isFile()) paths.push(path);
  }
  return paths;
}

const ASCII = [...Array(95)].map((_, index) => String.fromCharCode(32 + index)).join('');

/** 递归收集 JSON 里所有字符串的字符（translations 形状不固化为合同，P 只取字不取义）。 */
// 不需要字形的字符不进子集/覆盖核验：C0/C1 控制符与 DEL（含 \r\n 等换行——
// 翻译文案里的换行是排版指令不是可绘制字符，字体的 cmap 通常不映射它们）、
// 零宽不可见格式符（软连字符、ZWSP/ZWNJ/ZWJ、word joiner、BOM）。
// 这些字符即使出现在文案里也不产生墨迹，字体缺少它们的 cmap 条目不是缺陷；
// 真实可见字符缺字照样 fail（覆盖核验语义不变）。
export const GLYPHLESS = new Set([0x00ad, 0x200b, 0x200c, 0x200d, 0x2060, 0xfeff]);
export function needsGlyph(char) {
  const cp = char.codePointAt(0);
  if (cp <= 0x1f || (cp >= 0x7f && cp <= 0x9f)) return false;
  return !GLYPHLESS.has(cp);
}

export function collectChars(value, into = new Set()) {
  if (typeof value === 'string') for (const char of value) { if (needsGlyph(char)) into.add(char); }
  else if (Array.isArray(value)) for (const item of value) collectChars(item, into);
  else if (value && typeof value === 'object') for (const item of Object.values(value)) collectChars(item, into);
  return into;
}

/** 子集文字来源 = 全部目标语言文案（translations.json 全文字符）+ ASCII。 */
export function subsetChars(translationsJson) {
  const chars = collectChars(typeof translationsJson === 'string' ? JSON.parse(translationsJson) : translationsJson);
  for (const char of ASCII) chars.add(char);
  return [...chars].sort().join('');
}

/** 在副本内压缩：返回 { mapping, images, fonts, referencesRewritten }。纯函数式，可复用于 xdsite 重压。 */
export function compressTree(root, { quality = P_DEFAULTS.quality, chars, python = 'python3', maxMeanError = P_DEFAULTS.maxMeanError }) {
  requireP(typeof chars === 'string' && chars.trim(), '缺字体子集文字来源');
  const files = walk(root);
  const mapping = {};
  const images = [];
  const fonts = [];
  const renames = [];
  const charsFile = join(root, '.p-chars.txt');
  writeFileSync(charsFile, chars);

  for (const path of files) {
    if (!IMAGE.test(path) || isRetainedPath(path)) continue;
    const source = join(root, path);
    const target = path.replace(IMAGE, '.webp');
    const before = statSync(source).size;
    try {
      let facts;
      try {
        facts = pythonRun(['webp', source, join(root, target) + '.tmp', String(quality)], python);
      } catch (cause) {
        throw new Error(path + '：' + cause.message);
      }
      const after = statSync(join(root, target) + '.tmp').size;
      if (after >= before) {
        rmSync(join(root, target) + '.tmp', { force: true });
        images.push({ path, action: 'kept', bytesBefore: before });
        continue;
      }
      requireP(facts.meanAbsoluteError.every((v) => v <= maxMeanError), `有损画质超出阈值：${path} mean=${facts.meanAbsoluteError.map((v) => v.toFixed(1)).join(',')}`);
      renameSync(join(root, target) + '.tmp', join(root, target));
      // 原地压缩（C1 素材本身就是 webp，from===to）：源即产物，不删源；
      // 仍登记进 renames/mapping（from===to），验包据此识别「已压缩」而非「残留源文件」。
      if (target !== path) rmSync(source);
      renames.push([path, target]);
      const bytes = readFileSync(join(root, target));
      images.push({ path: target, from: path, action: 'compressed', bytesBefore: before, bytes: after,
        quality, meanError: facts.meanAbsoluteError.map((v) => Math.round(v * 100) / 100), sha256: byteDigest(bytes) });
    } catch (error) {
      rmSync(join(root, target) + '.tmp', { force: true });
      throw error;
    }
  }

  const fontJobs = [];
  for (const path of walk(root)) {
    if (!FONT.test(path) || path.endsWith('.pack.woff2') || path.endsWith('.license.txt') || isRetainedPath(path)) continue;
    fontJobs.push(path);
  }
  for (const path of fontJobs) {
    const target = path.replace(FONT, '') + '.pack.woff2';
    let facts;
    try {
      facts = pythonRun(['subset', join(root, path), join(root, target), charsFile], python);
    } catch (cause) {
      throw new Error(path + '：' + cause.message);
    }
    rmSync(join(root, path));
    renames.push([path, target]);
    const bytes = readFileSync(join(root, target));
    fonts.push({ path: target, from: path, family: facts.after.family, weightClass: facts.after.weightClass,
      glyphs: facts.after.glyphs, bytes: bytes.length, sha256: byteDigest(bytes) });
  }
  rmSync(charsFile, { force: true });

  // 引用原地改写：旧 basename（png/sha 命名）在文本文件中全量替换为新名。
  if (renames.length) {
    for (const path of walk(root)) {
      if (!TEXTLIKE.test(path)) continue;
      const file = join(root, path);
      let text = readFileSync(file, 'utf8');
      let changed = false;
      for (const [from, to] of renames) {
        // 引用形态不定（相对 css/、绝对 /、裸 basename）；basename 是 sha 唯一名，按名替换最稳。
        const pair = [[from, to], [basename(from), basename(to)]];
        for (const [needle, replacement] of pair) {
          if (text.includes(needle)) { text = text.split(needle).join(replacement); changed = true; }
        }
      }
      if (changed) writeFileSync(file, text);
    }
  }

  // 素材清单同步：路径/字节/SHA 以压缩后为准，并记录 P 来源（不冒充 C1 口径）。
  const manifestPath = join(root, ASSET_MANIFEST);
  if (existsSync(manifestPath)) {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    const renameOf = new Map(renames);
    const rewrite = (item) => {
      if (!item || typeof item.path !== 'string') return item;
      const moved = renameOf.get(item.path);
      if (!moved) return item;
      const bytes = readFileSync(join(root, moved));
      return { ...item, path: moved, bytes: bytes.length, sha256: byteDigest(bytes),
        ...(moved.endsWith('.pack.woff2') ? { format: 'woff2' } : moved.endsWith('.webp') ? { format: 'webp' } : {}),
        pCompressed: true };
    };
    manifest.assets = (manifest.assets ?? []).map(rewrite);
    manifest.fonts = (manifest.fonts ?? []).map(rewrite);
    delete manifest.version;
    manifest.pCompressed = { quality, budgetBytes: P_DEFAULTS.budgetBytes };
    manifest.version = sha256Hex(manifest);
    writeFileSync(manifestPath, JSON.stringify(manifest));
  }

  for (const [from, to] of renames) mapping[from] = to;
  return { mapping, images, fonts };
}

/** 字体无缺字核验：子集文字必须被子集后字体族联合覆盖。 */
export function verifyCoverage(root, chars, fonts, python = 'python3') {
  const charsFile = join(root, '.p-coverage-chars.txt');
  writeFileSync(charsFile, chars);
  try {
    const facts = pythonRun(['coverage', charsFile, ...fonts.map((font) => join(root, font.path))], python);
    requireP(facts.missing === 0, `字体子集缺字：缺 ${facts.missing} 字（如 ${(facts.missingSample ?? []).slice(0, 5).join(' ')}）`);
    return facts;
  } finally { rmSync(charsFile, { force: true }); }
}

export function directoryBytes(root, { excludeRetained = true } = {}) {
  return walk(root).reduce((sum, path) => (excludeRetained && isRetainedPath(path) ? sum : sum + statSync(join(root, path)).size), 0);
}

function recordJson(value) {
  return Buffer.from(JSON.stringify(value, null, 2) + '\n');
}

export function runPCompress(options) {
  const { approval, approvalVersion, output, translations } = options;
  requireP(typeof output === 'string' && output, '缺 P 副本输出目录');
  requireP(!existsSync(output) || lstatSync(output).isDirectory(), 'P 输出必须是未占用目录');
  const checked = checkDesignApproved(approval, { ...options, expectedStage: 'D', expectedOutputKind: 'd-design-approved', expectedOutputVersion: approvalVersion });
  requireP(checked.ok, checked.reason);
  const binding = checked.manifest.binding;
  requireP(typeof translations === 'string' && translations, '缺 B3 翻译表路径（--translations）');
  const translationsBytes = readFileSync(translations);
  const chars = subsetChars(translationsBytes.toString('utf8'));
  const quality = options.quality == null ? P_DEFAULTS.quality : Number(options.quality);
  requireP(Number.isInteger(quality) && quality >= 1 && quality <= 100, 'quality 必须是 1-100 整数');
  const budgetBytes = options.budgetBytes == null ? P_DEFAULTS.budgetBytes : Number(options.budgetBytes);
  requireP(Number.isSafeInteger(budgetBytes) && budgetBytes > 0, '预算必须是正整数');

  // 主链字节不变：先取指纹，全程只读原成品，压缩完再复核。
  const sourceRoot = resolve(options.pagePack);
  const fingerprintBefore = Object.fromEntries(Object.entries(binding.files).map(([path, hash]) => [path, hash.sha256]));

  const parent = dirname(resolve(output));
  requireP(lstatSync(parent).isDirectory(), 'P 输出父路径必须是普通目录');
  requireP(realpathSync(parent) !== realpathSync(sourceRoot) && !resolve(output).startsWith(realpathSync(sourceRoot) + sep), 'P 副本不能落在主链成品内');
  const scratch = mkdtempSync(join(parent, '.p-writing-'));
  try {
    const excludedRetained = [];
    for (const [path, hash] of Object.entries(binding.files)) {
      const rel = path.slice('page/'.length);
      const source = join(sourceRoot, path);
      const bytes = readFileSync(source);
      requireP(byteDigest(bytes) === hash.sha256 && bytes.length === hash.bytes, '原成品 SHA 漂移：' + path);
      if (isRetainedPath(rel)) {
        excludedRetained.push({ path: rel, bytes: hash.bytes, sha256: hash.sha256 });
        continue;
      }
      const target = join(scratch, rel);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, bytes);
    }
    excludedRetained.sort((left, right) => left.path.localeCompare(right.path));
    const excludedRetainedBytes = excludedRetained.reduce((sum, item) => sum + item.bytes, 0);
    if (excludedRetained.length) {
      const textTypes = /\.(html|css|js|json|svg|txt)$/i;
      const corpus = walk(scratch)
        .filter((rel) => textTypes.test(rel) && rel !== 'assets/manifest.json' && rel !== 'README.md')
        .map((rel) => readFileSync(join(scratch, rel), 'utf8'))
        .join('\n');
      for (const item of excludedRetained) {
        if (corpus.includes(item.path) || corpus.includes(basename(item.path))) {
          throw new Error('retained 溯源资产被页面文本直接引用，禁止排除：' + item.path + '；必须重新验收');
        }
      }
    }
    const compressed = compressTree(scratch, { quality, chars, python: options.python });
    const coverage = verifyCoverage(scratch, chars, compressed.fonts, options.python);

    // 全语言预估（简中阶段）：图片含 C1 已导出的全部变体（单包内），字体子集已按全语言
    // 文案计算；副本按单语言成品复制，故预估 = 实测字节 ×（1 + 其他语言页文本余量系数）。
    // 余量系数取保守固定值 1 + 0.05 × (目标语言数 - 1)；语言数来自翻译表 targetLanguages。
    let targetLanguages = [];
    try { targetLanguages = JSON.parse(translationsBytes).targetLanguages ?? []; } catch { /* 形状非法时按单语 */ }
    const actualBytes = directoryBytes(scratch);
    const estimateBytes = Math.round(actualBytes * (1 + 0.05 * Math.max(0, targetLanguages.length - 1)));
    const overBudget = estimateBytes > budgetBytes;
    const breakdown = {
      images: compressed.images.reduce((sum, item) => sum + (item.bytes ?? 0), 0),
      fonts: compressed.fonts.reduce((sum, item) => sum + item.bytes, 0),
      other: actualBytes - compressed.images.reduce((sum, item) => sum + (item.bytes ?? 0), 0) - compressed.fonts.reduce((sum, item) => sum + item.bytes, 0),
    };

    const reportBody = {
      schema: P_SCHEMA,
      binding: { approvalVersion, pageVersion: binding.pageVersion, checkDigest: binding.checkDigest, scopeVersion: binding.scopeVersion },
      parameters: { quality, method: P_DEFAULTS.method, budgetBytes, maxMeanError: P_DEFAULTS.maxMeanError,
        subsetTextSource: { translationsSha256: byteDigest(translationsBytes), chars: chars.length, targetLanguages } },
      result: { actualBytes, estimateBytes, overBudget, breakdown, languages: targetLanguages.length || 1,
        ...(excludedRetained.length ? { excludedRetainedBytes } : {}) },
      subsetText: chars,
      images: compressed.images,
      fonts: compressed.fonts,
      mapping: compressed.mapping,
      coverage: { missing: coverage.missing, required: coverage.required },
      sourceFiles: Object.fromEntries(Object.entries(binding.files).map(([path, hash]) => [path, hash.sha256])),
      ...(excludedRetained.length ? { excludedRetained } : {}),
    };
    const version = sha256Hex({ ...reportBody, subsetText: undefined }) ;
    const report = { ...reportBody, version };
    const reportBytes = recordJson(report);
    const record = buildStageRecord({
      stage: 'P', round: 1, result: overBudget ? 'fail' : 'pass',
      inputs: [{ kind: 'd-design-approved', version: approvalVersion, digest: checked.record.output.digest, scopeVersion: binding.scopeVersion }],
      problems: overBudget ? [{ type: 'budget-exceeded', stage: 'P', detail: `预估 ${estimateBytes} 超过预算 ${budgetBytes}，请调 quality 或按语言拆目录` }] : [],
      output: { kind: P_KIND, version, path: P_REPORT, digest: byteDigest(reportBytes) },
    });
    // 证据放在副本目录之外：evidence 目录与副本同级输出（--evidence），默认 parent/p-evidence。
    const evidenceDir = resolve(options.evidence ?? join(parent, 'p-evidence'));
    requireP(!existsSync(evidenceDir), 'P 证据目录已存在');
    mkdirSync(evidenceDir, { recursive: true });
    writeFileSync(join(evidenceDir, P_REPORT), reportBytes, { flag: 'wx' });
    writeFileSync(join(evidenceDir, P_STAGE), recordJson(record), { flag: 'wx' });
    writeFileSync(join(evidenceDir, 'size-evidence.json'), recordJson({
      files: walk(scratch).map((path) => ({ path, bytes: statSync(join(scratch, path)).size, sha256: byteDigest(readFileSync(join(scratch, path))) })),
      totalBytes: actualBytes,
    }), { flag: 'wx' });

    renameSync(scratch, resolve(output));

    // 主链字节不变复核
    for (const [path, sha] of Object.entries(fingerprintBefore)) {
      const bytes = readFileSync(join(sourceRoot, path));
      requireP(byteDigest(bytes) === sha, '主链成品被改动：' + path);
    }
    if (!overBudget) {
      const verified = checkPEntry(join(evidenceDir, P_STAGE), { ...options, expectedOutputVersion: version, copyDir: resolve(output) });
      requireP(verified.ok, verified.reason);
    }
    return { status: overBudget ? 'fail' : 'pass', version, copyDir: resolve(output), evidenceDir,
      stagePath: join(evidenceDir, P_STAGE), actualBytes, estimateBytes, budgetBytes, excludedRetainedBytes,
      ...(overBudget ? { reason: '预估体积超过预算，停下等人处理' } : {}) };
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}

/** xdsite:build 重压：按 P 记录参数对 product/ 副本原地重压，返回实际字节。 */
export function recompressWithParams(root, record, { python } = {}) {
  const { parameters, subsetText } = record;
  requireP(parameters && typeof subsetText === 'string', 'P 记录缺参数或子集文字');
  compressTree(root, { quality: parameters.quality, chars: subsetText, python, maxMeanError: parameters.maxMeanError });
  return directoryBytes(root);
}

export function checkPEntry(recordPath, options = {}) {
  try {
    requireP(isDigest(options.expectedOutputVersion), '必须外传 P 版本');
    const root = dirname(resolve(recordPath));
    const record = JSON.parse(readFileSync(join(root, P_STAGE), 'utf8'));
    const { version: recordVersion, ...stageBody } = record;
    requireP(recordVersion === sha256Hex(stageBody) && record.stage === 'P' && record.result === 'pass', 'P 环节记录损坏或未通过');
    const reportBytes = readFileSync(join(root, P_REPORT));
    const report = JSON.parse(reportBytes);
    const { version, subsetText, ...reportBody } = report;
    requireP(version === options.expectedOutputVersion && version === sha256Hex({ ...reportBody, subsetText: undefined })
      && record.output.kind === P_KIND && record.output.version === version && record.output.digest === byteDigest(reportBytes),
      'P 压缩报告与环节记录不一致');
    requireP(report.schema === P_SCHEMA && report.result.overBudget === false, 'P 报告超预算或未通过');
    if (options.copyDir) {
      const copyRoot = resolve(options.copyDir);
      requireP(realpathSync(copyRoot) === copyRoot && lstatSync(copyRoot).isDirectory(), 'P 副本目录不合法');
      // 副本不许残留未压缩原图/原字体：所有压缩映射目标存在，源文件已移除。
      // 原地压缩（from===to，C1 素材本身是 webp）时源即产物，不要求源缺席。
      for (const [from, to] of Object.entries(report.mapping)) {
        if (from !== to) requireP(!existsSync(join(copyRoot, from)), '副本残留未压缩源文件：' + from);
        requireP(existsSync(join(copyRoot, to)), '副本缺压缩产物：' + to);
      }
      for (const font of report.fonts) {
        const bytes = readFileSync(join(copyRoot, font.path));
        requireP(byteDigest(bytes) === font.sha256, '副本字体 SHA 漂移：' + font.path);
      }
      // 压缩产物字节级复核：原地压缩项也必须与报告 SHA 一致（webp 原地压缩后字节已变）。
      for (const image of report.images) {
        if (image.action !== 'compressed' || !image.sha256) continue;
        const bytes = readFileSync(join(copyRoot, image.path));
        requireP(byteDigest(bytes) === image.sha256, '副本图片 SHA 漂移：' + image.path);
      }
      requireP(!walk(copyRoot).some(isRetainedPath), 'P 副本不得残留 assets/retained/** 留档原件');
    }
    return { ok: true, record, report };
  } catch (error) {
    return { ok: false, reason: 'P 验包失败：' + error.message };
  }
}
