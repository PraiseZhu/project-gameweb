import { execFileSync } from 'node:child_process';
import { lstatSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const NODE = process.execPath;
const DEFAULT_ONE_PAGE_DIR = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../one-page',
);

function binPath(binName, onePageDir) {
  return resolve(onePageDir, 'bin', `${binName}.mjs`);
}

function argvFor(binName, args, onePageDir) {
  return [NODE, binPath(binName, onePageDir), ...args.map((arg) => String(arg))];
}

function quote(part) {
  const text = String(part);
  if (text === '') return '""';
  if (!/[\s"\\]/.test(text)) return text;
  return `"${text.replace(/(["\\])/g, '\\$1')}"`;
}

/**
 * Render a readable single-line command for workflow-next/v1 `command`.
 * Paths are shown verbatim; credential *contents* are never embedded because
 * they are always passed as file paths (e.g. --confirmation <file>).
 */
export function renderCommand(binName, args = [], { onePageDir = DEFAULT_ONE_PAGE_DIR } = {}) {
  return argvFor(binName, args, onePageDir).map(quote).join(' ');
}

/**
 * Pure black-box CLI executor for standards/one-page/bin/*.mjs.
 * `execCli(argv, ctx)` is injectable for isolated unit tests; the default
 * uses execFileSync with a strict argv array (never a shell string).
 * The argv array itself is returned so tests can assert exact parameters.
 */
export function createCliRunner({ onePageDir = DEFAULT_ONE_PAGE_DIR, execCli } = {}) {
  const root = resolve(onePageDir);
  let stat;
  try {
    stat = lstatSync(root);
  } catch {
    throw new Error(`one-page directory not found: ${root}`);
  }
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new Error(`one-page directory unsafe: ${root}`);
  }

  function run(binName, args = [], { input } = {}) {
    const argv = argvFor(binName, args, root);
    const command = renderCommand(binName, args, { onePageDir: root });
    if (typeof execCli === 'function') {
      const out = execCli(argv, { binName, cwd: root, input }) ?? {};
      return {
        ok: out.status === 0 || out.ok === true,
        argv,
        command,
        stdout: out.stdout ?? '',
        stderr: out.stderr ?? '',
        status: typeof out.status === 'number' ? out.status : (out.ok === false ? 1 : 0),
        result: out.result ?? null,
      };
    }
    try {
      const stdout = execFileSync(argv[0], argv.slice(1), {
        cwd: root,
        encoding: 'utf8',
        input: input ?? undefined,
        stdio: ['pipe', 'pipe', 'pipe'],
        maxBuffer: 64 * 1024 * 1024,
      });
      return { ok: true, argv, command, stdout, stderr: '', status: 0, result: null };
    } catch (err) {
      return {
        ok: false,
        argv,
        command,
        stdout: err.stdout ?? '',
        stderr: err.stderr ?? String(err.message ?? err),
        status: typeof err.status === 'number' ? err.status : 1,
        result: null,
        error: err,
      };
    }
  }

  return { run, onePageDir: root, binDir: resolve(root, 'bin') };
}
