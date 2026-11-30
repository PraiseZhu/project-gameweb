#!/usr/bin/env node
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAdapterRegistry } from '../src/adapter/registry.mjs';
import { createWorkflowEngine } from '../src/core/engine.mjs';
import { createNextAction } from '../src/core/protocol.mjs';

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const COMMANDS = new Set(['start', 'next', 'status', 'confirm', 'rework']);

function usage() {
  return `workflow-run <start|next|status|confirm|rework> --workflow <id> --run-dir <dir> [options]

options:
  --confirmation <text>     human confirmation text for confirm
  --fingerprint <sha256>    expected state fingerprint for confirm
  --feedback-json <json>    JSON payload for rework feedback
  --options-json <json>     extra adapter options as JSON
  --help                    show this help

stdout is always a single workflow-next/v1 JSON object.`;
}

function parseArgs(argv) {
  const args = { command: null, flags: {} };
  const rest = [...argv];
  while (rest.length) {
    const token = rest.shift();
    if (token === '--help' || token === '-h') {
      args.help = true;
      continue;
    }
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const value = rest.length && !rest[0].startsWith('--') ? rest.shift() : null;
      args.flags[key] = value ?? true;
      continue;
    }
    if (!args.command) args.command = token;
  }
  return args;
}

function blocked(workflow, runDir, stage, reason, readDoc = null) {
  return createNextAction({
    workflow: workflow ?? 'unknown',
    run_dir: runDir ?? '',
    stage: stage ?? 'unknown',
    action: 'BLOCKED',
    summary: reason,
    read_doc: readDoc,
    reason,
  });
}

function parseJsonFlag(value, label) {
  if (value === null || value === undefined || value === true) return { ok: true, value: {} };
  try {
    const parsed = JSON.parse(value);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, error: `${label} must be a JSON object` };
    }
    return { ok: true, value: parsed };
  } catch {
    return { ok: false, error: `${label} is not valid JSON` };
  }
}

export async function runCli(argv, deps = {}) {
  const args = parseArgs(argv);
  if (args.help) {
    deps.stdout?.(usage() + '\n');
    return 0;
  }
  const workflow = args.flags.workflow;
  const runDir = args.flags['run-dir'];
  if (!args.command || !COMMANDS.has(args.command)) {
    deps.stdout?.(JSON.stringify(blocked(workflow, runDir, 'cli', `unknown command: ${args.command ?? 'missing'}`)) + '\n');
    return 2;
  }
  if (typeof workflow !== 'string' || !workflow.trim()) {
    deps.stdout?.(JSON.stringify(blocked(workflow, runDir, 'cli', 'missing --workflow')) + '\n');
    return 2;
  }
  if (typeof runDir !== 'string' || !runDir.trim()) {
    deps.stdout?.(JSON.stringify(blocked(workflow, runDir, 'cli', 'missing --run-dir')) + '\n');
    return 2;
  }

  const registry = deps.registry ?? createAdapterRegistry();
  const engine = deps.engine ?? createWorkflowEngine({ registry, packageRoot: PACKAGE_ROOT });
  const optionsJson = parseJsonFlag(args.flags['options-json'], '--options-json');
  if (!optionsJson.ok) {
    deps.stdout?.(JSON.stringify(blocked(workflow, runDir, 'cli', optionsJson.error)) + '\n');
    return 2;
  }
  const feedbackJson = parseJsonFlag(args.flags['feedback-json'], '--feedback-json');
  if (!feedbackJson.ok) {
    deps.stdout?.(JSON.stringify(blocked(workflow, runDir, 'cli', feedbackJson.error)) + '\n');
    return 2;
  }

  const params = {
    workflow: workflow.trim(),
    runDir: runDir.trim(),
    options: optionsJson.value,
    confirmationText: args.flags.confirmation,
    actualFingerprint: args.flags.fingerprint,
    feedback: feedbackJson.value,
  };

  try {
    const result = await engine[args.command](params);
    const out = result ?? blocked(workflow, runDir, 'engine', 'engine returned empty result');
    deps.stdout?.(JSON.stringify(out) + '\n');
    return out.action === 'BLOCKED' ? 1 : 0;
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    deps.stdout?.(JSON.stringify(blocked(workflow, runDir, 'engine', reason)) + '\n');
    return 1;
  }
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (isMain) {
  const code = await runCli(process.argv.slice(2), { stdout: (text) => process.stdout.write(text) });
  process.exit(code);
}