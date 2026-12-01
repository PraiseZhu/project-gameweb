#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createAdapterRegistry } from '../src/adapter/registry.mjs';
import { createOnePageAdapter } from '../src/adapters/one-page/index.mjs';
import { createWorkflowEngine } from '../src/core/engine.mjs';
import { createNextAction } from '../src/core/protocol.mjs';

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const COMMANDS = new Set(['start', 'next', 'status', 'confirm', 'rework']);
const VALUE_FLAGS = new Set([
  'workflow',
  'run-dir',
  'confirmation',
  'fingerprint',
  'feedback-json',
  'feedback-file',
  'options-json',
  'options-file',
  'adapter-module',
]);

function usage() {
  return `workflow-run <start|next|status|confirm|rework> --workflow <id> --run-dir <dir> [options]

options:
  --confirmation <text>     human confirmation text for confirm
  --fingerprint <sha256>    expected state fingerprint for confirm
  --feedback-json <json>    JSON payload for rework feedback
  --feedback-file <path>    read rework feedback JSON from a file (avoids shell quoting)
  --options-json <json>     extra adapter options as JSON
  --options-file <path>     read adapter options JSON from a file
  --adapter-module <path>   ESM module exporting adapter or registerAdapters(registry)
  --help                    show this help

stdout is always a single workflow-next/v1 JSON object.`;
}

function parseArgs(argv) {
  const args = { command: null, flags: {}, errors: [] };
  const rest = [...argv];
  while (rest.length) {
    const token = rest.shift();
    if (token === '--help' || token === '-h') {
      args.help = true;
      continue;
    }
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const next = rest.length ? rest[0] : null;
      if (VALUE_FLAGS.has(key)) {
        if (next === null || next.startsWith('--')) {
          args.errors.push(`--${key} requires a value`);
          continue;
        }
        args.flags[key] = rest.shift();
      } else {
        if (next !== null && !next.startsWith('--')) {
          args.flags[key] = rest.shift();
        } else {
          args.flags[key] = true;
        }
      }
      continue;
    }
    if (!args.command) args.command = token;
  }
  return args;
}

function blocked(workflow, runDir, stage, reason, readDoc = null) {
  return createNextAction({
    workflow: typeof workflow === 'string' && workflow.trim() ? workflow : 'unknown',
    run_dir: typeof runDir === 'string' && runDir.trim() ? runDir : 'unknown',
    stage: typeof stage === 'string' && stage.trim() ? stage : 'unknown',
    action: 'BLOCKED',
    summary: typeof reason === 'string' && reason.trim() ? reason : 'blocked',
    read_doc: readDoc,
    reason: typeof reason === 'string' && reason.trim() ? reason : 'blocked',
  });
}

function readJsonFileFlag(path, label) {
  if (path === undefined) return { ok: true, value: undefined };
  let text;
  try {
    text = readFileSync(resolve(process.cwd(), String(path)), 'utf8');
  } catch {
    return { ok: false, error: `${label} cannot read file: ${path}` };
  }
  const parsed = parseJsonFlag(text, label);
  if (!parsed.ok) return parsed;
  return { ok: true, value: parsed.value };
}

function parseJsonFlag(value, label) {
  if (value === undefined) return { ok: true, value: {} };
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

async function loadAdapters(registry, modulePath) {
  const abs = isAbsolute(modulePath) ? modulePath : resolve(process.cwd(), modulePath);
  const mod = await import(pathToFileURL(abs).href);
  if (typeof mod.registerAdapters === 'function') {
    await mod.registerAdapters(registry);
    return;
  }
  if (mod.adapter !== undefined) {
    registry.register(mod.adapter);
    return;
  }
  const err = new Error('adapter module must export `adapter` or `registerAdapters`');
  err.code = 'ADAPTER_MODULE_INVALID';
  throw err;
}

export async function runCli(argv, deps = {}) {
  const args = parseArgs(argv);
  const out = deps.stdout ?? (() => {});
  if (args.help) {
    out(usage() + '\n');
    return 0;
  }
  const workflow = args.flags.workflow;
  const runDir = args.flags['run-dir'];
  if (args.errors.length) {
    out(JSON.stringify(blocked(workflow, runDir, 'cli', args.errors.join('; '))) + '\n');
    return 2;
  }
  if (!args.command || !COMMANDS.has(args.command)) {
    out(JSON.stringify(blocked(workflow, runDir, 'cli', `unknown command: ${args.command ?? 'missing'}`)) + '\n');
    return 2;
  }
  if (typeof workflow !== 'string' || !workflow.trim()) {
    out(JSON.stringify(blocked(workflow, runDir, 'cli', 'missing --workflow')) + '\n');
    return 2;
  }
  if (typeof runDir !== 'string' || !runDir.trim()) {
    out(JSON.stringify(blocked(workflow, runDir, 'cli', 'missing --run-dir')) + '\n');
    return 2;
  }

  const registry = deps.registry ?? createAdapterRegistry();
  if (!registry.has('one-page')) {
    try {
      registry.register(createOnePageAdapter());
    } catch {
      /* one-page package may be absent in minimal checkouts; --adapter-module still works */
    }
  }
  if (typeof args.flags['adapter-module'] === 'string') {
    try {
      await loadAdapters(registry, args.flags['adapter-module']);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      out(JSON.stringify(blocked(workflow, runDir, 'cli', `adapter module load failed: ${reason}`)) + '\n');
      return 2;
    }
  }
  const engine = deps.engine ?? createWorkflowEngine({ registry, packageRoot: PACKAGE_ROOT });
  const dual = [
    ['--feedback-json', 'feedback-json', '--feedback-file', 'feedback-file'],
    ['--options-json', 'options-json', '--options-file', 'options-file'],
  ];
  for (const [jsonName, jsonKey, fileName, fileKey] of dual) {
    if (args.flags[jsonKey] !== undefined && args.flags[fileKey] !== undefined) {
      out(JSON.stringify(blocked(workflow, runDir, 'cli', `${jsonName} and ${fileName} cannot be used together`)) + '\n');
      return 2;
    }
  }
  const optionsJson = args.flags['options-file'] !== undefined
    ? readJsonFileFlag(args.flags['options-file'], '--options-file')
    : parseJsonFlag(args.flags['options-json'], '--options-json');
  if (!optionsJson.ok) {
    out(JSON.stringify(blocked(workflow, runDir, 'cli', optionsJson.error)) + '\n');
    return 2;
  }
  const feedbackJson = args.flags['feedback-file'] !== undefined
    ? readJsonFileFlag(args.flags['feedback-file'], '--feedback-file')
    : parseJsonFlag(args.flags['feedback-json'], '--feedback-json');
  if (!feedbackJson.ok) {
    out(JSON.stringify(blocked(workflow, runDir, 'cli', feedbackJson.error)) + '\n');
    return 2;
  }

  const params = {
    workflow: workflow.trim(),
    runDir: runDir.trim(),
    options: optionsJson.value ?? {},
    confirmationText: args.flags.confirmation,
    actualFingerprint: args.flags.fingerprint,
    feedback: feedbackJson.value ?? {},
  };

  try {
    const result = await engine[args.command](params);
    const emitted = result ?? blocked(workflow, runDir, 'engine', 'engine returned empty result');
    out(JSON.stringify(emitted) + '\n');
    return emitted.action === 'BLOCKED' ? 1 : 0;
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    out(JSON.stringify(blocked(workflow, runDir, 'engine', reason)) + '\n');
    return 1;
  }
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (isMain) {
  const code = await runCli(process.argv.slice(2), { stdout: (text) => process.stdout.write(text) });
  process.exit(code);
}