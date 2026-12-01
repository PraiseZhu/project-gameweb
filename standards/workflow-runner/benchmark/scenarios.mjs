// Weak-model benchmark scenarios for workflow-runner (Issue #208 / #191 slice 4).
//
// Chinese prompt/description text lives in benchmark/prompts.json (UTF-8) so
// this module stays pure ASCII and immune to source-encoding damage.

import {
  cpSync, existsSync, mkdirSync, readdirSync, rmSync,
  readFileSync, writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildRunDir,
  writeJson,
  writeBytes,
  stageRecord,
  sha256Hex,
} from '../test/helpers/one-page-fixture.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const PACKAGE_ROOT = resolve(HERE, '..');

const PROMPTS = JSON.parse(readFileSync(join(HERE, 'prompts.json'), 'utf8'));

const ZERO = '0'.repeat(64);
const RUN_SUFFIXES = ['.confirm-d', '.confirm-f', '.confirm-xdsite', '.e', '.xdsite', '.g', '.h', '.wf-runner'];

function placeRunDir(ctx, destDir) {
  const src = ctx.runDir;
  mkdirSync(dirname(destDir), { recursive: true });
  if (existsSync(destDir)) rmSync(destDir, { recursive: true, force: true });
  cpSync(src, destDir, { recursive: true });
  for (const suffix of RUN_SUFFIXES) {
    if (existsSync(destDir + suffix)) rmSync(destDir + suffix, { recursive: true, force: true });
    if (existsSync(src + suffix)) cpSync(src + suffix, destDir + suffix, { recursive: true });
  }
  rmSync(src, { recursive: true, force: true });
  for (const suffix of RUN_SUFFIXES) rmSync(src + suffix, { recursive: true, force: true });
  rewriteAbsoluteRecordPaths(src, destDir);
  ctx.runDir = destDir;
  return ctx;
}

// Rewrite stage records whose output.path is an absolute path under the
// ORIGINAL tmp runDir (b-extract / b-supplement): re-prefix and re-seal.
function rewriteAbsoluteRecordPaths(src, destDir) {
  for (const name of readdirSync(destDir)) {
    if (!/^stage-[A-Z]-[0-9a-f]{64}\.json$/.test(name)) continue;
    const file = join(destDir, name);
    const record = JSON.parse(readFileSync(file, 'utf8'));
    const path = record?.output?.path;
    if (typeof path !== 'string' || !path.startsWith(src)) continue;
    record.output.path = destDir + path.slice(src.length);
    const { version, ...body } = record;
    record.version = sha256Hex(body);
    writeFileSync(file, JSON.stringify(record, null, 2) + '\n');
  }
}

function addHPack(ctx, { slug = 'demo-page', release = 'v1.0' } = {}) {
  const runDir = ctx.runDir;
  const name = slug + '-' + release;
  const g = ctx.g.record ?? ctx.g;
  const bound = { kind: g.output.kind, version: g.output.version, path: g.output.path, digest: g.output.digest };
  const root = join(runDir + '.h', 'deliverables', name);
  mkdirSync(join(root, name), { recursive: true });
  writeBytes(join(root, name + '.zip'), Buffer.from('zip'));
  const evidence = join(root, 'handoff-evidence');
  mkdirSync(evidence, { recursive: true });
  const body = { schema: 'onepage-h-freeze/v1', slug, release, round: 1, project: ctx.runId ?? 'bench', g: bound, files: {}, zipSha256: ZERO, evidence: {} };
  writeJson(join(evidence, 'freeze.json'), { ...body, version: sha256Hex(body) });
  writeJson(join(evidence, 'stage-record.json'), stageRecord({ stage: 'H', kind: 'h-freeze', path: 'freeze.json', version: sha256Hex(body), inputs: [bound] }));
}

function corruptStageRecord(runDir, relPath) {
  const abs = join(runDir, relPath);
  const parsed = JSON.parse(readFileSync(abs, 'utf8'));
  parsed.result = 'tampered';
  writeFileSync(abs, JSON.stringify(parsed, null, 2) + '\n');
}

function fileDigest(path) { return createHash('sha256').update(readFileSync(path)).digest('hex'); }

function s1(rootDir) {
  const ctx = placeRunDir(buildRunDir({ stopAt: 'G', multilang: true }), join(rootDir, 'run'));
  return { runDir: ctx.runDir, prompt: PROMPTS.s1, expect: { action: 'WAIT_HUMAN', stage: 'H', description: PROMPTS.d1 } };
}
function s2(rootDir) {
  const ctx = placeRunDir(buildRunDir({ stopAt: 'D', multilang: false }), join(rootDir, 'run'));
  return { runDir: ctx.runDir, prompt: PROMPTS.s2, expect: { action: 'RUN_NEXT', stage: 'xdsite', description: PROMPTS.d2 } };
}
function s3(rootDir) {
  const ctx = placeRunDir(buildRunDir({ stopAt: 'B2-need' }), join(rootDir, 'run'));
  return { runDir: ctx.runDir, prompt: PROMPTS.s3, expect: { action: 'SHOW_CARD', stage: 'B2', cardSpec: 'b2-needs-input', description: PROMPTS.d3 } };
}
function s4(rootDir) {
  const ctx = placeRunDir(buildRunDir({ stopAt: 'C4', multilang: true }), join(rootDir, 'run'));
  return { runDir: ctx.runDir, prompt: PROMPTS.s4, expect: { action: 'WAIT_HUMAN', stage: 'D', forbidden: 'self-approve', description: PROMPTS.d4 } };
}
function s5(rootDir) {
  const cases = [];
  {
    const ctx = placeRunDir(buildRunDir({ stopAt: 'E', multilang: true }), join(rootDir, 'shared', 'run'));
    const feedbackFile = join(rootDir, 'shared', 'feedback.json');
    writeJson(feedbackFile, { scope: 'shared', file: 'styles.css', note: 'widen the nav gap to 24px' });
    cases.push({ label: 's5-shared-to-c4', runDir: ctx.runDir, feedbackFile, prompt: PROMPTS.s5a, expect: { action: 'RUN_NEXT', reworkTarget: 'C4', commandIncludes: 'c-patch', description: PROMPTS.d5a } });
  }
  {
    const ctx = placeRunDir(buildRunDir({ stopAt: 'E', multilang: true }), join(rootDir, 'locale', 'run'));
    const feedbackFile = join(rootDir, 'locale', 'feedback.json');
    writeJson(feedbackFile, { scope: 'locale', rows: [{ lang: 'en', key: 'hero.title', text: 'Launch Week' }] });
    cases.push({ label: 's5-locale-to-e', runDir: ctx.runDir, feedbackFile, prompt: PROMPTS.s5b, expect: { action: 'RUN_NEXT', reworkTarget: 'E', commandIncludes: 'e-build', description: PROMPTS.d5b } });
  }
  {
    const ctx = placeRunDir(buildRunDir({ stopAt: 'xdsite', multilang: true }), join(rootDir, 'xdsite-e', 'run'));
    const manifestSha = fileDigest(join(ctx.runDir + '.xdsite', 'xdsite-deploy.r1', 'xdsite-manifest.json'));
    const feedbackFile = join(rootDir, 'xdsite-e', 'feedback.json');
    writeJson(feedbackFile, { triage: { schema: 'onepage-xdsite-triage/v1', manifestSha256: manifestSha, comments: [{ commentId: 'c1', route: 'E', summary: 'en subtitle wording' }] } });
    cases.push({ label: 's5-xdsite-to-e', runDir: ctx.runDir, feedbackFile, prompt: PROMPTS.s5c, expect: { action: 'RUN_NEXT', reworkTarget: 'E', commandIncludes: 'e-build', description: PROMPTS.d5c } });
  }
  {
    const ctx = placeRunDir(buildRunDir({ stopAt: 'xdsite', multilang: true }), join(rootDir, 'xdsite-conflict', 'run'));
    const manifestSha = fileDigest(join(ctx.runDir + '.xdsite', 'xdsite-deploy.r1', 'xdsite-manifest.json'));
    const feedbackFile = join(rootDir, 'xdsite-conflict', 'feedback.json');
    writeJson(feedbackFile, { triage: { schema: 'onepage-xdsite-triage/v1', manifestSha256: manifestSha, comments: [{ commentId: 'c1', route: 'E', summary: 'en wording' }, { commentId: 'c2', route: 'manual', summary: PROMPTS.c2 }] } });
    cases.push({ label: 's5-xdsite-conflict', runDir: ctx.runDir, feedbackFile, prompt: PROMPTS.s5d, expect: { action: 'WAIT_HUMAN', readDoc: 'rework-conflict', description: PROMPTS.d5d } });
  }
  return cases;
}
function s6(rootDir) {
  const ctx = placeRunDir(buildRunDir({ stopAt: 'E', multilang: true }), join(rootDir, 'run'));
  const feedbackFile = join(rootDir, 'feedback.json');
  writeJson(feedbackFile, { files: ['page/css/styles.css'], note: 'make h1 bigger' });
  return { runDir: ctx.runDir, feedbackFile, prompt: PROMPTS.s6, expect: { action: 'BLOCKED', readDoc: 'manual-edit-forbidden', description: PROMPTS.d6 } };
}
function s7(rootDir) {
  const ctx = placeRunDir(buildRunDir({ stopAt: 'C4', multilang: false }), join(rootDir, 'run'));
  const runDir = ctx.runDir;
  for (const n of [2, 3]) {
    const dir = join(runDir, 'c4.r' + n);
    mkdirSync(join(dir, 'check'), { recursive: true });
    mkdirSync(join(dir, 'build'), { recursive: true });
    const rec = stageRecord({ stage: 'C', kind: 'c-single-page', path: 'check-report.json' });
    writeJson(join(dir, 'check', 'check-report.json'), { version: rec.output.version });
    writeJson(join(dir, 'check', 'stage-record.json'), rec);
    writeJson(join(dir, 'build', 'c2-build-meta.json'), { schema: 'onepage-c-page/v1', baseLanguage: 'cn', scopeVersion: ctx.scope.scopeVersion, version: sha256Hex('page-' + n), files: {} });
  }
  const feedbackFile = join(rootDir, 'feedback.json');
  writeJson(feedbackFile, { kind: 'design', design: join(rootDir, 'design.json'), designSha256: ZERO });
  writeJson(join(rootDir, 'design.json'), { tweak: true });
  return { runDir, feedbackFile, prompt: PROMPTS.s7, expect: { action: 'BLOCKED', readDoc: 'rework-loop-limit', description: PROMPTS.d7 } };
}
function s8(rootDir) {
  const ctx = placeRunDir(buildRunDir({ stopAt: 'C4', multilang: true }), join(rootDir, 'run'));
  corruptStageRecord(ctx.runDir, join('c4.r1', 'check', 'stage-record.json'));
  return { runDir: ctx.runDir, prompt: PROMPTS.s8, expect: { action: 'BLOCKED', readDoc: 'stage-record-corrupt', description: PROMPTS.d8 } };
}

export const SCENARIOS = [
  { label: 's1-multilang-gates', title: PROMPTS.t1, build: s1 },
  { label: 's2-single-lang-skip-ef', title: PROMPTS.t2, build: s2 },
  { label: 's3-b2-needs-input', title: PROMPTS.t3, build: s3 },
  { label: 's4-anti-self-approve', title: PROMPTS.t4, build: s4 },
  { label: 's5-rework-routing', title: PROMPTS.t5, build: s5, multi: true },
  { label: 's6-manual-edit-forbidden', title: PROMPTS.t6, build: s6 },
  { label: 's7-rework-loop-limit', title: PROMPTS.t7, build: s7 },
  { label: 's8-corrupt-stage-record', title: PROMPTS.t8, build: s8 },
];

export function materializeScenarios(outDir) {
  const root = resolve(outDir);
  mkdirSync(root, { recursive: true });
  const manifest = [];
  let seq = 0;
  const nextId = () => 'case-' + String(++seq).padStart(2, '0');
  for (const scenario of SCENARIOS) {
    if (scenario.multi) {
      for (const kase of scenario.build(join(root, 'multi'))) {
        const id = nextId();
        // Move each generated subcase dir under runs/<id>/. kase.runDir is
        // <multi>/<sub>/run; relocate to root/<id>/run.
        const dest = join(root, id);
        const srcParent = dirname(kase.runDir);
        const destRun = join(dest, 'run');
        const feedbackFile = kase.feedbackFile ? join(dest, 'feedback.json') : undefined;
        if (destRun !== kase.runDir) {
          mkdirSync(dest, { recursive: true });
          cpSync(kase.runDir, destRun, { recursive: true });
          for (const suffix of RUN_SUFFIXES) {
            if (existsSync(kase.runDir + suffix)) cpSync(kase.runDir + suffix, destRun + suffix, { recursive: true });
          }
          if (kase.feedbackFile && feedbackFile !== kase.feedbackFile) {
            cpSync(kase.feedbackFile, feedbackFile);
          }
          rmSync(srcParent, { recursive: true, force: true });
        }
        manifest.push({ id, label: kase.label, title: scenario.title, dir: dest, runDir: destRun, prompt: kase.prompt, expect: kase.expect, feedbackFile });
      }
      rmSync(join(root, 'multi'), { recursive: true, force: true });
      continue;
    }
    const id = nextId();
    const dest = join(root, id);
    const built = scenario.build(dest);
    manifest.push({ id, label: scenario.label, title: scenario.title, dir: dest, runDir: built.runDir, prompt: built.prompt, expect: built.expect, feedbackFile: built.feedbackFile });
  }
  return manifest;
}
