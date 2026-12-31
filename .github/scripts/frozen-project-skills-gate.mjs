#!/usr/bin/env node
// 过渡期门禁：禁止修改已冻结的原特定项目 skill。
// 权威测试入口：
//   node --test .github/scripts/frozen-project-skills-gate.test.mjs
//
// CLI：
//   node .github/scripts/frozen-project-skills-gate.mjs --files <p1,p2,...>
//   node .github/scripts/frozen-project-skills-gate.mjs [--file <p> ...]
//   node .github/scripts/frozen-project-skills-gate.mjs [--base <ref>] [--head <ref>] [--working-tree]
//     [--summary <path>]
// 退出码：0 全部放行；1 命中冻结目录；2 fail-closed（参数/base 不可解析/git 失败）。

import { appendFileSync } from 'node:fs';
import { realpathSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const FROZEN_SKILL_PREFIXES = Object.freeze([
  'skills/torchlight-web/',
  'skills/yise-web-ui/',
  'skills/ews-web/',
]);

export const FREEZE_TITLE = 'PR 审核未通过：禁止修改已冻结的原特定项目 skill';
export const FREEZE_SCOPE = 'skills/torchlight-web/、skills/yise-web-ui/、skills/ews-web/';
export const FREEZE_REASON = '原项目 skill 冻结不再使用，也不再接受任何修改（新增、编辑、重命名、删除）；未来统一以 standards/one-page/（及配套公共规范 standards/figma-naming/、standards/workflow-runner/）作为主要输出流程。所有通用问题修复与新需求请改在 standards/one-page/ 等公共层实现。';
export const FREEZE_TEMP_NOTE = '本门禁为过渡期临时脚本，待旧项目 skills/* 正式清理下线后一并退场。';
export const PASS_MESSAGE = '冻结门禁通过：未改动已冻结的原项目 skill。';

function normalizePath(input) {
  let p = String(input ?? '').trim();
  if (!p) return '';
  p = p.replace(/\\/g, '/');
  while (p.startsWith('./')) p = p.slice(2);
  while (p.startsWith('/')) p = p.slice(1);
  return p;
}

export function findFrozenViolations(paths) {
  const hits = new Set();
  for (const raw of paths ?? []) {
    const candidate = typeof raw === 'string' ? raw : raw?.path;
    const p = normalizePath(candidate);
    if (!p) continue;
    const prefix = FROZEN_SKILL_PREFIXES.find((frozen) => p === frozen.slice(0, -1) || p.startsWith(frozen));
    if (prefix) hits.add(p);
  }
  return [...hits].sort();
}

export function formatFreezeReport(violations) {
  const list = (violations ?? []).map((item) => (typeof item === 'string' ? item : item?.path)).filter(Boolean);
  if (list.length === 0) return `${PASS_MESSAGE}\n`;
  const lines = [
    FREEZE_TITLE,
    '',
    `冻结范围：${FREEZE_SCOPE}`,
    `冻结理由：${FREEZE_REASON}`,
    `临时脚本说明：${FREEZE_TEMP_NOTE}`,
    '',
    `命中文件（${list.length}）：`,
    ...list.map((p) => `- ${p}`),
    '',
  ];
  return `${lines.join('\n')}\n`;
}

function formatSummaryMarkdown(violations) {
  const list = violations ?? [];
  const lines = [
    `## ${FREEZE_TITLE}`,
    '',
    `- **冻结范围：** ${FREEZE_SCOPE}`,
    `- **冻结理由：** ${FREEZE_REASON}`,
    `- **临时脚本说明：** ${FREEZE_TEMP_NOTE}`,
    `- **命中文件（${list.length}）：**`,
    ...list.map((p) => `  - \`${p}\``),
    '',
  ];
  if (list.length === 0) lines.push('- 冻结门禁未能完成检查（fail-closed），请查看日志。', '');
  return `${lines.join('\n')}\n`;
}

export function parseChangedPathsFromDiffZ(rawBufferOrString) {
  const text = Buffer.isBuffer(rawBufferOrString)
    ? rawBufferOrString.toString('utf8')
    : String(rawBufferOrString ?? '');
  if (!text) return [];
  const tokens = text.split('\0');
  const paths = [];
  let i = 0;
  while (i < tokens.length) {
    let status = tokens[i];
    i += 1;
    if (status === '') continue;
    // git diff 在 -z 下也可能输出带前缀的状态（如 :100644），这里只取首字符判断。
    status = status.trim();
    if (!status) continue;
    const kind = status[0];
    if (kind === 'R' || kind === 'C') {
      const oldPath = tokens[i] ?? '';
      const newPath = tokens[i + 1] ?? '';
      i += 2;
      if (oldPath) paths.push(oldPath);
      if (newPath) paths.push(newPath);
    } else {
      const p = tokens[i] ?? '';
      i += 1;
      if (p) paths.push(p);
    }
  }
  return paths;
}

function runGit(gitArgs, { cwd, encoding = 'utf8' } = {}) {
  return spawnSync('git', gitArgs, {
    cwd,
    encoding,
    maxBuffer: 64 * 1024 * 1024,
  });
}

function resolveCommit(ref, cwd) {
  if (!ref || !String(ref).trim()) return null;
  const res = runGit(['rev-parse', '--verify', '--quiet', `${String(ref).trim()}^{commit}`], { cwd });
  if (res.status !== 0) return null;
  return String(res.stdout ?? '').trim() || null;
}

function diffPaths(base, head, cwd) {
  let res = runGit(['diff', '--name-status', '-M', '-z', `${base}...${head}`], { cwd, encoding: 'buffer' });
  if (res.status !== 0) {
    res = runGit(['diff', '--name-status', '-M', '-z', `${base}..${head}`], { cwd, encoding: 'buffer' });
  }
  if (res.status !== 0) {
    const stderr = res.stderr ? res.stderr.toString('utf8').trim() : '';
    throw new Error(`git diff 失败（base=${base} head=${head}）：${stderr || '未知错误'}`);
  }
  return parseChangedPathsFromDiffZ(res.stdout ?? '');
}

function workingTreePaths(cwd) {
  const paths = [];
  const staged = runGit(['diff', '--cached', '--name-status', '-M', '-z', 'HEAD'], { cwd, encoding: 'buffer' });
  if (staged.status !== 0) {
    const stderr = staged.stderr ? staged.stderr.toString('utf8').trim() : '';
    throw new Error(`git diff --cached 失败（working-tree）：${stderr || '未知错误'}`);
  }
  paths.push(...parseChangedPathsFromDiffZ(staged.stdout ?? ''));
  const unstaged = runGit(['diff', '--name-status', '-M', '-z'], { cwd, encoding: 'buffer' });
  if (unstaged.status !== 0) {
    const stderr = unstaged.stderr ? unstaged.stderr.toString('utf8').trim() : '';
    throw new Error(`git diff 失败（working-tree）：${stderr || '未知错误'}`);
  }
  paths.push(...parseChangedPathsFromDiffZ(unstaged.stdout ?? ''));
  const untracked = runGit(['ls-files', '--others', '--exclude-standard', '-z'], { cwd, encoding: 'buffer' });
  if (untracked.status !== 0) {
    const stderr = untracked.stderr ? untracked.stderr.toString('utf8').trim() : '';
    throw new Error(`git ls-files 失败（working-tree）：${stderr || '未知错误'}`);
  }
  const raw = untracked.stdout ? untracked.stdout.toString('utf8') : '';
  for (const p of raw.split('\0')) if (p) paths.push(p);
  return paths;
}

export function runFrozenSkillsGate(argv = []) {
  const args = {
    files: [],
    base: undefined,
    head: undefined,
    workingTree: false,
    summary: undefined,
  };
  let explicitDiffRef = false;
  let explicitFiles = false;
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--files') {
      explicitFiles = true;
      const value = argv[i + 1];
      i += 1;
      if (value === undefined) return failClosed('--files 缺路径列表', args.summary);
      args.files.push(...String(value).split(',').map((s) => s.trim()).filter(Boolean));
    } else if (a === '--file') {
      explicitFiles = true;
      const value = argv[i + 1];
      i += 1;
      if (value === undefined) return failClosed('--file 缺路径', args.summary);
      if (String(value).trim()) args.files.push(String(value).trim());
    } else if (a === '--base') {
      args.base = argv[i + 1];
      explicitDiffRef = true;
      i += 1;
      if (args.base === undefined) return failClosed('--base 缺引用', args.summary);
    } else if (a === '--head') {
      args.head = argv[i + 1];
      explicitDiffRef = true;
      i += 1;
      if (args.head === undefined) return failClosed('--head 缺引用', args.summary);
    } else if (a === '--working-tree') {
      args.workingTree = true;
    } else if (a === '--summary') {
      args.summary = argv[i + 1];
      i += 1;
      if (args.summary === undefined) return failClosed('--summary 缺路径');
    } else if (a === '--help' || a === '-h') {
      process.stdout.write('用法：frozen-project-skills-gate.mjs [--files <p1,p2>] [--file <p>] [--base <ref>] [--head <ref>] [--working-tree] [--summary <path>]\n');
      return 0;
    } else if (a === '') {
      return failClosed('收到空参数', args.summary);
    } else {
      return failClosed(`未知参数：${a}`, args.summary);
    }
  }

  if (explicitFiles && args.files.length === 0) {
    return failClosed('--files/--file 路径列表为空', args.summary);
  }

  const useFilesMode = args.files.length > 0 && !explicitDiffRef && !args.workingTree;
  const cwd = process.cwd();
  let paths = [];

  if (useFilesMode) {
    paths = [...args.files];
  } else {
    const base = args.base === undefined ? 'origin/main' : args.base;
    const head = args.head === undefined ? 'HEAD' : args.head;
    if (!base || !String(base).trim()) return failClosed('--base 为空，拒绝判断（fail-closed）', args.summary);
    if (!head || !String(head).trim()) return failClosed('--head 为空，拒绝判断（fail-closed）', args.summary);
    const baseSha = resolveCommit(base, cwd);
    if (!baseSha) return failClosed(`--base 不可解析：${base}（fail-closed，拒绝放行）`, args.summary);
    const headSha = resolveCommit(head, cwd);
    if (!headSha) return failClosed(`--head 不可解析：${head}（fail-closed，拒绝放行）`, args.summary);
    try {
      paths = diffPaths(base, head, cwd);
      if (args.files.length) paths.push(...args.files);
      if (args.workingTree) paths.push(...workingTreePaths(cwd));
    } catch (err) {
      return failClosed(err.message, args.summary);
    }
  }

  const violations = findFrozenViolations(paths);
  if (violations.length > 0) {
    const report = formatFreezeReport(violations);
    process.stdout.write(report);
    if (args.summary) {
      try {
        appendFileSync(args.summary, formatSummaryMarkdown(violations));
      } catch (err) {
        process.stderr.write(`写入 summary 失败：${err.message}\n`);
        return 2;
      }
    }
    return 1;
  }

  process.stdout.write(`${PASS_MESSAGE}\n`);
  return 0;
}

function failClosed(message, summaryPath) {
  process.stderr.write(`冻结门禁 fail-closed：${message}\n`);
  if (summaryPath) {
    try {
      appendFileSync(
        summaryPath,
        `## ${FREEZE_TITLE}\n\n- **冻结范围：** ${FREEZE_SCOPE}\n- **冻结理由：** ${FREEZE_REASON}\n- **临时脚本说明：** ${FREEZE_TEMP_NOTE}\n- **门禁状态：** 未能完成检查（fail-closed）：${message}\n`,
      );
    } catch (err) {
      process.stderr.write(`写入 summary 失败：${err.message}\n`);
    }
  }
  return 2;
}

function isDirectExecution() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isDirectExecution()) {
  try {
    const code = runFrozenSkillsGate(process.argv.slice(2));
    process.exit(code);
  } catch (err) {
    process.stderr.write(`冻结门禁异常（fail-closed）：${err?.message ?? err}\n`);
    process.exit(2);
  }
}
