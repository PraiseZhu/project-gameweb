import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { findGitRepoRoot, findPackageRoot } from './fs-utils.mjs';

const cleanEnvPath = (value) => {
  const text = String(value ?? '').trim();
  return text.replace(/^['"]|['"]$/g, '') || null;
};

/**
 * Return platform-neutral executable candidates without probing untrusted
 * demo directories. CHROME_PATH stays first and is always preferred.
 */
export function getChromeCandidates(env = process.env) {
  const windowsBases = [
    env.ProgramFiles,
    env['ProgramFiles(x86)'],
    env.ProgramW6432,
    env.LOCALAPPDATA,
    env.APPDATA,
  ].map(cleanEnvPath).filter(Boolean);
  const winJoin = (...parts) => parts.join('\\');
  const windows = windowsBases.flatMap((base) => [
    winJoin(base, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    winJoin(base, 'Google', 'Chrome SxS', 'Application', 'chrome.exe'),
    winJoin(base, 'Chromium', 'Application', 'chrome.exe'),
  ]);
  return [...new Set([
    cleanEnvPath(env.CHROME_PATH),
    ...windows,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean))];
}

function requireFrom(startDir) {
  const root = findPackageRoot(startDir) ?? resolve(startDir);
  return createRequire(join(root, 'package.json'));
}

function ancestors(startDir) {
  const out = [];
  let cur = resolve(startDir);
  while (true) {
    out.push(cur);
    const next = dirname(cur);
    if (next === cur) return out;
    cur = next;
  }
}

function workspaceSiblingRoots(startDir) {
  const out = [];
  for (const base of ancestors(startDir)) {
    const projects = join(base, 'projects');
    if (!existsSync(projects)) continue;
    let names = [];
    try { names = readdirSync(projects); } catch { continue; }
    for (const name of names) {
      const candidate = join(projects, name);
      try {
        if (statSync(candidate).isDirectory() && existsSync(join(candidate, 'package.json'))) out.push(candidate);
      } catch {}
    }
  }
  return out;
}

const real = (p) => { try { return realpathSync(p); } catch { return resolve(p); } };
const inside = (root, abs) => abs === root || abs.startsWith(root + sep);
const SELF_DIR = import.meta.dirname;

export function playwrightDependencyHint(name = 'playwright') {
  if (!String(name).startsWith('playwright')) return '';
  return [
    '',
    'Playwright/Chromium dependency guidance:',
    '- Figma-only and non-Git demos are supported; the demo directory itself is not used as a module root.',
    '- Install Playwright in a trusted product checkout/module root, then run: npm i -D playwright && npx playwright install chromium',
    '- Or set QA_HIFI_MODULE_ROOT (or PLAYWRIGHT_MODULE_ROOT) to that trusted root.',
    "- Windows PowerShell example: $env:QA_HIFI_MODULE_ROOT='C:\\path\\to\\project-gameweb'",
    '- If Chrome is already installed, CHROME_PATH may point directly to chrome.exe.',
  ].join('\n');
}

/**
 * startDir 作为「不可信 demo 子树」的判定范围。
 * 若 skill 自身就在 startDir 里面,那它是 skill/工作区根(内部调用与自测的用法),
 * 不是 demo 目录 —— 不施加子树排除,否则会把 skill 自己的依赖也排掉。
 */
function demoScope(startDir) {
  if (!startDir) return null;
  const r = real(startDir);
  return inside(r, real(SELF_DIR)) ? null : r;
}

/**
 * demo 的产品仓根——仅当它是 demo 目录的**严格祖先**时才算可信根。
 * demo 自己就是一个 git 仓时(toplevel === demoDir)一律不采用:那等于把
 * 不可信目录重新塞回解析候选。
 */
function trustedRepoRoot(demoDir) {
  const root = findGitRepoRoot(demoDir);
  if (!root) return null;
  const rootReal = real(root);
  const demoReal = real(demoDir);
  return rootReal !== demoReal && inside(rootReal, demoReal) ? root : null;
}

/* ── 解析候选只许放**不受 demo 目录内容左右**的根(r5 P0-2 CRITICAL) ──
   r4 之前 candidateDirs 把 startDir(= demoDir)排在最前,还兜了 process.cwd() 与
   INIT_CWD。requireFrom 从这些目录找 package.json,loadPlaywrightApi 随后 await import()
   解析出来的路径 —— CJS 顶层代码在 import 时同步执行。于是
   `<demo>/node_modules/playwright/index.js` 里写 execSync 就是 verify 进程内的 RCE,
   而且因为 demoDir 排候选第一,它还**优先于**机器上真实的 Playwright。
   node_modules 既不入哈希链、也不在 checkDemoBuilderIntegrity 的具名文件表里。
   与 component-build-core 的 resolveFrom('esbuild', [QA_HIFI_MODULE_ROOT, repoRoot])
   同一模式:env 显式给定的根、git toplevel 得到的产品仓根、skill 自身位置,仅此三类。 */
export function trustedSkillRoot(startDir) {
  if (!startDir) return null;
  const repo = trustedRepoRoot(startDir) || findGitRepoRoot(startDir);
  if (!repo) return null;
  const skillsRoot = join(repo, 'skills');
  const skillsReal = real(skillsRoot);
  for (const dir of ancestors(startDir)) {
    if (!inside(skillsReal, real(dir))) continue;
    const rel = real(dir).slice(skillsReal.length).replace(/^[/\\]+/, '');
    const name = rel.split(/[/\\]/)[0];
    if (name) return join(skillsRoot, name);
  }
  return null;
}

function candidateDirs(startDir) {
  const demoReal = demoScope(startDir);
  const cwdSkillRoot = trustedSkillRoot(process.cwd());
  const startSkillRoot = trustedSkillRoot(startDir);
  const toolPackageRoot = findPackageRoot(import.meta.dirname);
  const roots = [
    process.env.QA_HIFI_MODULE_ROOT,
    process.env.PLAYWRIGHT_MODULE_ROOT,
    startDir ? trustedRepoRoot(startDir) : null,
    cwdSkillRoot,
    startSkillRoot,
    toolPackageRoot,
    import.meta.dirname,
  ].filter(Boolean);
  const out = [];
  const seen = new Set();
  const add = (dir) => {
    const abs = resolve(dir);
    // 任何落在 demo 子树里的候选一律不加(env 被指到 demo 里也不行)
    if (demoReal && inside(demoReal, real(abs))) return;
    if (!seen.has(abs)) {
      seen.add(abs);
      out.push(abs);
    }
  };
  for (const root of roots) {
    add(root);
    const packageRoot = findPackageRoot(root);
    if (packageRoot) add(packageRoot);
    for (const sibling of workspaceSiblingRoots(root)) add(sibling);
  }
  return out;
}

export function resolveModule(name, startDir = null) {
  const demoReal = demoScope(startDir);
  // 兜底纵深:即使某个可信根经 symlink 绕回 demo 子树,解析结果也一律拒收
  const guard = (modPath) => {
    if (demoReal && inside(demoReal, real(modPath)))
      throw new Error(
        `拒绝加载 ${name}:解析到了 demo 目录内的模块(${modPath})。`
        + '\ndemo 自身不装依赖——demo 侧的 node_modules 是把不可信代码送进校验进程的侧路。',
      );
    return modPath;
  };
  const attempts = [];
  for (const dir of candidateDirs(startDir)) {
    let resolved;
    try {
      resolved = requireFrom(dir).resolve(name);
    } catch (err) {
      attempts.push(`${dir}: ${err.message}`);
      continue;
    }
    return guard(resolved);
  }
  const ownReq = createRequire(import.meta.url);
  try {
    return guard(ownReq.resolve(name));
  } catch (err) {
    attempts.push(err.message);
  }
  const e = new Error(`无法解析模块 ${name}\n${attempts.join('\n')}${playwrightDependencyHint(name)}`);
  e.attempts = attempts;
  throw e;
}

/* [figma-adapt] Windows ESM 兼容补丁（唯一修改老师文件的地方，共 4 行）。
 * 症状：Windows 上 verify.mjs / pixel-compare.mjs 直接失败 ——
 *   "Only URLs with a scheme in: file, data, and node are supported by the default ESM loader.
 *    On Windows, absolute paths must be valid file:// URLs. Received protocol 'c:'"
 * 原因：resolveModule() 返回绝对路径，动态 import() 在 Windows 上必须转成 file:// URL。
 * 依据：本仓已在 writeback.mjs:98 / extract-helpers.mjs:348,370 / component-build-core.mjs:363
 *   正确用了 pathToFileURL，只是这 4 个站点漏了 —— 是平台兼容遗漏，不是设计选择。
 * 影响：resolve-playwright 这两处是**致命**的（拿不到浏览器 → 一切浏览器观察全废）；
 *   png-compare 那两处被 try{}catch{} 吞掉 → 静默退回 manualDiff（能跑但换了比较器）。
 * 纪律：本改动只补平台兼容，**不放宽任何验收口径** → 三档纪律记 auto。应上报原作者。 */
export async function loadPlaywrightApi(startDir = null) {
  let modPath;
  let mod;
  try {
    modPath = resolveModule('playwright', startDir);
    mod = await import(pathToFileURL(modPath).href);
  } catch {
    modPath = resolveModule('playwright-core', startDir);
    mod = await import(pathToFileURL(modPath).href);
  }
  const api = mod.chromium ? mod : (mod.default ?? mod);
  return { api, modulePath: modPath };
}

/**
 * Resolve a launchable Chromium/Chrome path.
 * Prefers Playwright's bundled browser when that file exists, then CHROME_PATH
 * and the platform list from getChromeCandidates. Returns null when none exist.
 */
export function findChromiumExecutable(chromium = null, env = process.env) {
  try {
    const candidate = chromium?.executablePath?.();
    if (candidate && existsSync(candidate)) return candidate;
  } catch {}
  return getChromeCandidates(env).find((path) => existsSync(path)) ?? null;
}

export async function loadChromium(startDir = null) {
  const { api, modulePath: modPath } = await loadPlaywrightApi(startDir);
  const chromium = api.chromium;
  if (!chromium) throw new Error(`模块 ${modPath} 未导出 chromium`);
  const executablePath = findChromiumExecutable(chromium);
  if (!executablePath) {
    throw new Error(
      '找不到可用 Chromium/Chrome。请安装 Playwright 浏览器(npx playwright install chromium),或设置 CHROME_PATH 指向本机 Chrome。'
      + playwrightDependencyHint('playwright'),
    );
  }
  return { chromium, executablePath, modulePath: modPath };
}

export async function launchChromium(startDir, options = {}) {
  const { chromium, executablePath, modulePath } = await loadChromium(startDir);
  const ciArgs = (process.env.CI || process.env.GITHUB_ACTIONS)
    ? ['--no-sandbox', '--disable-dev-shm-usage']
    : [];
  const args = [...ciArgs, ...(options.args || [])];
  const launchOptions = { ...options, args };
  const automationAvailable = options.ignoreDefaultArgs !== true
    && !options.ignoreDefaultArgs?.includes?.('--enable-automation');
  const preferDefault = options.headless !== false && options.executablePath === undefined && !options.channel
    && !options.devtools && automationAvailable && !cleanEnvPath(process.env.CHROME_PATH) && executablePath === chromium.executablePath();
  if (preferDefault) {
    let browser;
    try {
      browser = await chromium.launch(launchOptions);
    } catch (error) {
      if (!/^browserType\.launch: Executable doesn't exist at [^\r\n]*chromium[_-]headless[_-]shell[^\r\n]*(?:\r?\n|$)/.test(error.message)) throw error;
    }
    if (browser) {
      try {
        const session = await browser.newBrowserCDPSession();
        try {
          const command = await session.send('Browser.getBrowserCommandLine');
          const launchedPath = command.arguments?.[0];
          if (typeof launchedPath !== 'string' || !launchedPath.trim()) {
            throw new Error('Browser.getBrowserCommandLine returned no executable path');
          }
          return { browser, executablePath: launchedPath, modulePath };
        } finally {
          await session.detach().catch(() => {});
        }
      } catch (cause) {
        const error = new Error('Cannot determine the launched Chromium executable path', { cause });
        try {
          await browser.close();
        } catch (cleanupError) {
          throw new AggregateError([error, cleanupError], error.message + '; browser cleanup also failed');
        }
        throw error;
      }
    }
  }
  const explicitOptions = { executablePath, ...launchOptions };
  const browser = await chromium.launch(explicitOptions);
  return { browser, executablePath: explicitOptions.executablePath, modulePath };
}
