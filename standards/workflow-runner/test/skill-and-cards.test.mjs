import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const skillPath = join(packageRoot, 'SKILL.md');

test('SKILL.md stays within 100 lines and 3072 UTF-8 bytes', () => {
  const text = readFileSync(skillPath, 'utf8');
  const lines = text.split('\n').length;
  const bytes = Buffer.byteLength(text, 'utf8');
  assert.ok(lines <= 100, `SKILL.md has ${lines} lines`);
  assert.ok(bytes <= 3072, `SKILL.md is ${bytes} bytes`);
});

test('SKILL.md has frontmatter name and description', () => {
  const text = readFileSync(skillPath, 'utf8');
  assert.match(text, /^---\n[\s\S]*name:\s*workflow-runner[\s\S]*description:[\s\S]*---/);
});

test('SKILL.md lists the 4 protocol actions', () => {
  const text = readFileSync(skillPath, 'utf8');
  for (const action of ['RUN_NEXT', 'SHOW_CARD', 'WAIT_HUMAN', 'BLOCKED']) {
    assert.ok(text.includes(action), `missing ${action}`);
  }
});

test('docs/cards contains the required remediation cards', () => {
  const dir = join(packageRoot, 'docs', 'cards');
  const files = readdirSync(dir).sort();
  for (const name of ['missing-input.md', 'self-approve-blocked.md', 'fingerprint-drift.md', 'rework-loop-limit.md']) {
    assert.ok(files.includes(name), `missing card ${name}`);
    const text = readFileSync(join(dir, name), 'utf8');
    assert.ok(text.trim().length > 0);
  }
});

test('core and adapter sources have no one-page stage hardcoding', () => {
  const dirs = [join(packageRoot, 'src', 'core'), join(packageRoot, 'src', 'adapter')];
  const banned = ['one-page', 'onepage', 'one_page', 'b-extract', 'c-page', 'd-accept'];
  for (const dir of dirs) {
    for (const file of readdirSync(dir)) {
      if (!file.endsWith('.mjs')) continue;
      const text = readFileSync(join(dir, file), 'utf8');
      for (const word of banned) {
        assert.ok(!text.includes(word), `${file} contains ${word}`);
      }
    }
  }
});

test('package.json has no dependencies and correct scripts', () => {
  const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
  assert.equal(pkg.name, 'gameweb-workflow-runner');
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.private, true);
  assert.equal(pkg.engines.node, '>=20');
  assert.equal(pkg.scripts.wf, 'node bin/workflow-run.mjs');
  assert.equal(pkg.scripts.test, 'node --test test/*.test.mjs');
  assert.ok(!('dependencies' in pkg) || Object.keys(pkg.dependencies ?? {}).length === 0);
  assert.ok(!('devDependencies' in pkg) || Object.keys(pkg.devDependencies ?? {}).length === 0);
});