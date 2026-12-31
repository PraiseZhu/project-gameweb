import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  FROZEN_SKILL_PREFIXES,
  findFrozenViolations,
  formatFreezeReport,
  parseChangedPathsFromDiffZ,
  runFrozenSkillsGate,
} from './frozen-project-skills-gate.mjs';

const SCRIPT = fileURLToPath(new URL('./frozen-project-skills-gate.mjs', import.meta.url));
const YAML = fileURLToPath(new URL('../workflows/pr-gate.yml', import.meta.url));
const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const ISO_ROOT = resolve(REPO_ROOT, '..', 'iso');

function runCli(args, options = {}) {
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: 'utf8',
    ...options,
  });
}

function git(cwd, args) {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(res.status, 0, `git ${args.join(' ')} failed: ${res.stderr}`);
  return res.stdout.trim();
}

function makeGitRepo(dir) {
  mkdirSync(dir, { recursive: true });
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'user.email', 'rehearsal@example.com']);
  git(dir, ['config', 'user.name', 'Rehearsal']);
  return dir;
}

function withIsoDir(prefix, run) {
  mkdirSync(ISO_ROOT, { recursive: true });
  const dir = mkdtempSync(join(ISO_ROOT, prefix));
  try {
    return run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('test 1: all three frozen project skills are blocked for add/modify/delete/rename', () => {
  const statuses = ['A', 'M', 'D'];
  for (const prefix of FROZEN_SKILL_PREFIXES) {
    for (const status of statuses) {
      const path = `${prefix}SKILL.md`;
      const violations = findFrozenViolations([path]);
      assert.equal(violations.length, 1, `${status} ${path} must be blocked`);
      const diff = `${status}\0${path}\0`;
      const parsed = parseChangedPathsFromDiffZ(diff);
      assert.ok(parsed.includes(path));
      const report = formatFreezeReport(findFrozenViolations(parsed));
      assert.match(report, /原项目 skill 冻结不再使用/);
      assert.match(report, /standards\/one-page\//);
      assert.ok(report.includes(path));
    }
    // rename out of frozen dir (old path frozen)
    const oldPath = `${prefix}old/SKILL.md`;
    const newPath = 'standards/one-page/moved/SKILL.md';
    const renameOut = parseChangedPathsFromDiffZ(`R100\0${oldPath}\0${newPath}\0`);
    assert.deepEqual(findFrozenViolations(renameOut), [oldPath]);
    // rename into frozen dir (new path frozen)
    const intoOld = 'standards/one-page/src/SKILL.md';
    const intoNew = `${prefix}new/SKILL.md`;
    const renameIn = parseChangedPathsFromDiffZ(`R090\0${intoOld}\0${intoNew}\0`);
    assert.deepEqual(findFrozenViolations(renameIn), [intoNew]);
    // copy into frozen dir (new path frozen)
    const copyIn = parseChangedPathsFromDiffZ(`C100\0${intoOld}\0${intoNew}\0`);
    assert.deepEqual(findFrozenViolations(copyIn), [intoNew]);
  }
});

test('test 2: standards and shared files pass with exit 0', () => {
  const allowed = [
    'standards/one-page/SKILL.md',
    'standards/figma-naming/spec/a.md',
    'standards/workflow-runner/src/index.mjs',
    '.github/scripts/frozen-project-skills-gate.mjs',
    'CLAUDE.md',
  ];
  assert.deepEqual(findFrozenViolations(allowed), []);
  const code = runFrozenSkillsGate(['--files', allowed.join(',')]);
  assert.equal(code, 0);
  const viaCli = runCli(['--files', allowed.join(',')]);
  assert.equal(viaCli.status, 0, viaCli.stderr);
  assert.match(viaCli.stdout, /冻结门禁通过/);
  assert.doesNotMatch(viaCli.stdout, /PR 审核未通过/);
});

test('test 3: fail-closed on missing or empty --base', () => {
  const missing = runCli(['--base', 'refs/heads/definitely-not-exists-xyz', '--head', 'HEAD']);
  assert.notEqual(missing.status, 0);
  assert.equal(missing.status, 2);
  assert.doesNotMatch(`${missing.stdout}${missing.stderr}`, /冻结门禁通过/);
  assert.match(missing.stderr, /fail-closed/);

  const empty = runCli(['--base', '', '--head', 'HEAD']);
  assert.notEqual(empty.status, 0);
  assert.equal(empty.status, 2);
  assert.doesNotMatch(`${empty.stdout}${empty.stderr}`, /冻结门禁通过/);
  assert.match(empty.stderr, /fail-closed/);
});

test('test 4: real git repo positive and negative CLI runs with summary', () => {
  withIsoDir('gate-repo-', (dir) => {
    makeGitRepo(dir);
    mkdirSync(join(dir, 'standards/one-page'), { recursive: true });
    mkdirSync(join(dir, 'skills/torchlight-web'), { recursive: true });
    mkdirSync(join(dir, 'skills/yise-web-ui'), { recursive: true });
    mkdirSync(join(dir, 'skills/ews-web'), { recursive: true });
    writeFileSync(join(dir, 'standards/one-page/SKILL.md'), 'v1\n');
    writeFileSync(join(dir, 'skills/torchlight-web/SKILL.md'), 'v1\n');
    writeFileSync(join(dir, 'skills/yise-web-ui/SKILL.md'), 'v1\n');
    writeFileSync(join(dir, 'skills/ews-web/SKILL.md'), 'v1\n');
    git(dir, ['add', '-A']);
    git(dir, ['commit', '-q', '-m', 'base']);
    const baseSha = git(dir, ['rev-parse', 'HEAD']);

    // positive: change standards/one-page only
    writeFileSync(join(dir, 'standards/one-page/SKILL.md'), 'v2\n');
    git(dir, ['add', '-A']);
    git(dir, ['commit', '-q', '-m', 'allowed change']);
    const positive = spawnSync(process.execPath, [SCRIPT, '--base', baseSha, '--head', 'HEAD'], {
      cwd: dir,
      encoding: 'utf8',
    });
    assert.equal(positive.status, 0, positive.stderr);
    assert.match(positive.stdout, /冻结门禁通过/);

    // negative cases: one commit per frozen skill
    const negatives = [
      ['skills/torchlight-web/SKILL.md', 'modify'],
      ['skills/yise-web-ui/SKILL.md', 'modify'],
      ['skills/ews-web/SKILL.md', 'rename'],
    ];
    let currentBase = baseSha;
    for (const [file, mode] of negatives) {
      if (mode === 'modify') {
        writeFileSync(join(dir, file), `changed ${Date.now()}\n`);
      } else {
        git(dir, ['mv', file, 'standards/one-page/renamed-ews.md']);
      }
      git(dir, ['add', '-A']);
      git(dir, ['commit', '-q', '-m', `negative ${file}`]);
      const summary = join(dir, `summary-${mode}-${file.replace(/\//g, '_')}.md`);
      const res = spawnSync(
        process.execPath,
        [SCRIPT, '--base', currentBase, '--head', 'HEAD', '--summary', summary],
        { cwd: dir, encoding: 'utf8' },
      );
      assert.equal(res.status, 1, `expected exit 1 for ${file}: ${res.stderr}`);
      assert.match(res.stdout, /原项目 skill 冻结不再使用/);
      assert.match(res.stdout, /standards\/one-page\//);
      assert.ok(res.stdout.includes(file), `report should include ${file}`);
      assert.ok(existsSync(summary), 'summary file must be written');
      const md = readFileSync(summary, 'utf8');
      assert.match(md, /原项目 skill 冻结不再使用/);
      assert.match(md, /standards\/one-page\//);
      assert.ok(md.includes(file), `summary should include ${file}`);
      currentBase = git(dir, ['rev-parse', 'HEAD']);
    }
  });
});

test('test 5: pr-gate workflow wires frozen gate tests, direct failing freeze step and original protection steps', () => {
  const yml = readFileSync(YAML, 'utf8');
  assert.match(yml, /Run frozen project-skills gate tests/);
  assert.match(yml, /frozen-project-skills-gate\.test\.mjs/);
  assert.match(yml, /frozen-project-skills-gate\.mjs/);
  assert.match(yml, /name: Write PR summary/);
  assert.match(yml, /name: Fail job when health or summary failed/);
  assert.match(yml, /name: Check frozen project-specific skills/);
  assert.match(yml, /fetch-depth:\s*0/);
  assert.match(yml, /FREEZE_BASE_SHA:\s*\$\{\{ github\.event\.pull_request\.base\.sha \|\| github\.event\.merge_group\.base_sha \}\}/);
  assert.match(yml, /--base "\$FREEZE_BASE_SHA" --head HEAD --summary "\$GITHUB_STEP_SUMMARY"/);
  const freezeStart = yml.indexOf('name: Check frozen project-specific skills');
  const healthStart = yml.indexOf('name: Run nightly health on this PR');
  assert.ok(freezeStart >= 0 && healthStart > freezeStart, 'freeze step must stay before nightly health step');
  const freezeStep = yml.slice(freezeStart, healthStart);
  assert.doesNotMatch(freezeStep, /continue-on-error:\s*true/);
  assert.doesNotMatch(freezeStep, /set \+e/);
  assert.doesNotMatch(freezeStep, /exit_code/);
});

test('test 6: empty explicit --files/--file fails closed instead of falling back to git diff', () => {
  const emptyFiles = runCli(['--files', '']);
  assert.equal(emptyFiles.status, 2);
  assert.match(emptyFiles.stderr, /--files\/--file 路径列表为空/);
  assert.doesNotMatch(`${emptyFiles.stdout}${emptyFiles.stderr}`, /冻结门禁通过/);

  const emptyFile = runCli(['--file', '']);
  assert.equal(emptyFile.status, 2);
  assert.match(emptyFile.stderr, /--files\/--file 路径列表为空/);
  assert.doesNotMatch(`${emptyFile.stdout}${emptyFile.stderr}`, /冻结门禁通过/);
});

test('test 7: fail-closed writes failure notice into --summary when provided', () => {
  withIsoDir('gate-fail-summary-', (dir) => {
    const summary = join(dir, 'fail-summary.md');
    const res = runCli(['--base', 'refs/heads/no-such-base', '--head', 'HEAD', '--summary', summary]);
    assert.equal(res.status, 2);
    assert.ok(existsSync(summary), 'fail-closed summary must be written');
    const md = readFileSync(summary, 'utf8');
    assert.match(md, /PR 审核未通过：禁止修改已冻结的原特定项目 skill/);
    assert.match(md, /原项目 skill 冻结不再使用/);
    assert.match(md, /fail-closed/);
    assert.match(md, /refs\/heads\/no-such-base/);
  });
});

test('test 8: --working-tree fails closed with exit 2 when git enumeration fails', () => {
  withIsoDir('gate-working-tree-', (dir) => {
    makeGitRepo(dir);
    writeFileSync(join(dir, 'CLAUDE.md'), 'base\n');
    git(dir, ['add', '-A']);
    git(dir, ['commit', '-q', '-m', 'base']);
    const baseSha = git(dir, ['rev-parse', 'HEAD']);
    const brokenIndex = join(dir, 'broken-index');
    writeFileSync(brokenIndex, 'not a git index\n');
    const res = spawnSync(
      process.execPath,
      [SCRIPT, '--base', baseSha, '--head', 'HEAD', '--working-tree'],
      {
        cwd: dir,
        encoding: 'utf8',
        env: { ...process.env, GIT_INDEX_FILE: brokenIndex, GIT_OPTIONAL_LOCKS: '0' },
      },
    );
    assert.notEqual(res.status, 0, `expected non-zero, got ${res.status}: ${res.stdout}${res.stderr}`);
    assert.equal(res.status, 2, `expected exit 2: ${res.stdout}${res.stderr}`);
    assert.match(res.stderr, /fail-closed/);
    assert.match(res.stderr, /git /);
    assert.doesNotMatch(`${res.stdout}${res.stderr}`, /冻结门禁通过/);
  });
});
