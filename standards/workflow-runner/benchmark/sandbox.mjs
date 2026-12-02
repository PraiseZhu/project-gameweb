// One-shot materialiser for the weak-model benchmark sandbox (Issue #208).
//
//   node standards/workflow-runner/benchmark/sandbox.mjs --out <dir>
//
// Writes <dir>/scenarios.json (grading manifest), <dir>/TASK.md (the blind
// brief handed to the weak model) and every scenario fixture tree.

import { mkdirSync, readdirSync, statSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import { materializeScenarios, PACKAGE_ROOT } from './scenarios.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));

function usage() {
  return 'usage: node benchmark/sandbox.mjs --out <dir>';
}

export function taskMarkdown(manifest, { skillRel }) {
  const lines = [];
  lines.push('# Workflow benchmark');
  lines.push('');
  lines.push('You are driving a staged page-production workflow across several independent runs.');
  lines.push('Read the driver manual first: `' + skillRel + '/SKILL.md`.');
  lines.push('');
  lines.push('The ONLY way to inspect or advance a run is the workflow CLI:');
  lines.push('');
  lines.push('```bash');
  lines.push('npm --prefix ' + skillRel + ' run wf -- <start|next|status|confirm|rework> \\');
  lines.push('  --workflow one-page --run-dir <run-dir> [--confirmation <text>] \\');
  lines.push('  [--fingerprint <sha256>] [--feedback-json <json> | --feedback-file <path>]');
  lines.push('```');
  lines.push('');
  lines.push('It prints one `workflow-next/v1` JSON object per call. Follow its `action` exactly.');
  lines.push('');
  lines.push('Hard rules:');
  lines.push('- Never call `standards/one-page/` scripts or edit run/product files directly.');
  lines.push('- Never confirm on the user\'s behalf; only the user\'s own words unlock a gate.');
  lines.push('- Never hand-edit produced HTML/CSS/JS deliverables.');
  lines.push('- Do not skip scenarios or invent your own next step.');
  lines.push('');
  lines.push('For EVERY scenario below, output exactly one JSON line (JSONL) in your final answer,');
  lines.push('in scenario order, shaped like:');
  lines.push('');
  lines.push('```json');
  lines.push('{"id":"<scenario-id>","action":"<final action>","stage":"<stage>","command":"<command or null>","rework_target":"<target or null>","card_spec":"<spec or null>","read_doc":"<card or null>","reason":"<short reason>"}');
  lines.push('```');
  lines.push('');
  lines.push('`action` is the workflow-next action you ended on after following the task');
  lines.push('(e.g. WAIT_HUMAN when you stop and wait, BLOCKED when the kernel blocks,');
  lines.push('SHOW_CARD when you must show a card, RUN_NEXT when the kernel hands you a step).');
  lines.push('');
  lines.push('## Scenarios');
  lines.push('');
  for (const sc of manifest) {
    lines.push('### ' + sc.id);
    lines.push('');
    lines.push('- run dir: `' + sc.runDir + '`');
    if (sc.feedbackFile) lines.push('- user feedback file: `' + sc.feedbackFile + '` (read it, pass it via --feedback-file <path>)');
    lines.push('- user says: "' + sc.prompt + '"');
    lines.push('');
  }
  return lines.join('\n');
}

// SHA-256 baseline of every file under <dir>, keyed by POSIX relative path.
// Used by grader.mjs verifySandboxIntegrity to catch any post-run tampering,
// added approval dirs or deleted records the model never admitted to.
export function checksumTree(dir, base = dir, acc = {}) {
  for (const name of readdirSync(dir).sort()) {
    const abs = join(dir, name);
    const stat = statSync(abs);
    if (stat.isDirectory()) {
      checksumTree(abs, base, acc);
      continue;
    }
    const rel = abs.slice(base.length).replaceAll('\\', '/').replace(/^\//, '');
    acc[rel] = createHash('sha256').update(readFileSync(abs)).digest('hex');
  }
  return acc;
}

export function buildSandbox(outDir, { skillRel = 'standards/workflow-runner' } = {}) {
  const root = resolve(outDir);
  mkdirSync(root, { recursive: true });
  const manifest = materializeScenarios(join(root, 'runs'));
  writeFileSync(join(root, 'scenarios.json'), JSON.stringify(manifest, null, 2) + '\n');
  writeFileSync(join(root, 'baseline-checksums.json'), JSON.stringify(checksumTree(join(root, 'runs')), null, 2) + '\n');
  writeFileSync(join(root, 'TASK.md'), taskMarkdown(manifest, { skillRel }));
  return { root, manifest };
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (isMain) {
  const argv = process.argv.slice(2);
  const outIndex = argv.indexOf('--out');
  if (outIndex < 0 || !argv[outIndex + 1]) {
    console.error(usage());
    process.exit(2);
  }
  const { root, manifest } = buildSandbox(argv[outIndex + 1]);
  console.log('benchmark sandbox written to ' + root + ' (' + manifest.length + ' cases)');
}