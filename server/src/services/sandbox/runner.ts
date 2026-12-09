// ============================================
// SIEGE Server — Code Sandbox Runner
// ============================================
// Runs untrusted candidate code (JavaScript or Python) in a
// separate, locked-down process:
//
//   * fresh temp directory per run, deleted afterwards
//   * empty environment (no secrets, no PATH leakage)
//   * wall-clock timeout; the whole process group is killed
//   * stdout/stderr capped at 64 KB
//   * JavaScript: Node's permission model (--permission) with
//     read access only to the submission file; no child
//     processes, workers, addons, file writes, or (Node >= 25)
//     network; heap capped with --max-old-space-size
//   * Python: isolated mode (-I), CPU/file-size/address-space
//     rlimits and an audit hook that refuses sockets,
//     subprocesses and file writes (python_boot.py)
//   * at most SANDBOX_MAX_PARALLEL runs at once
//
// This is a process-level sandbox, suitable for a demo or a
// trusted cohort. For hostile production traffic run this
// module inside a container or gVisor (see docs/sandbox.md).
// ============================================

import { spawn } from 'child_process';
import { mkdtemp, writeFile, rm, realpath } from 'fs/promises';
import { tmpdir } from 'os';
import path from 'path';
import { env } from '../../config/env.js';

export type Language = 'javascript' | 'python';
export const SUPPORTED_LANGUAGES: Language[] = ['javascript', 'python'];

export type RunStatus = 'ok' | 'runtime_error' | 'timeout' | 'output_limit' | 'sandbox_error';

export interface RunResult {
  status: RunStatus;
  stdout: string;
  stderr: string;
  exitCode: number | null;
  durationMs: number;
}

export interface RunOptions {
  language: Language;
  code: string;
  stdin?: string;
  timeoutMs?: number;
  memoryMb?: number;
}

const OUTPUT_LIMIT = 64 * 1024;
const MAX_CODE_BYTES = 100_000;
// Resolved relative to this file in both tsx (src/) and compiled (dist/) layouts.
const PYTHON_BOOT = path.resolve(__dirname, 'python_boot.py');

// Node >= 25 can restrict network access under --permission.
const NODE_SUPPORTS_NET_PERMISSION = process.allowedNodeEnvironmentFlags.has('--allow-net');

// --- Simple semaphore so a burst of submissions cannot fork-bomb the host ---
let running = 0;
const waiters: Array<() => void> = [];

async function acquire(): Promise<void> {
  if (running < Math.max(1, env.SANDBOX_MAX_PARALLEL)) {
    running++;
    return;
  }
  await new Promise<void>((resolve) => waiters.push(resolve));
  running++;
}

function release(): void {
  running--;
  const next = waiters.shift();
  if (next) next();
}

function buildCommand(language: Language, file: string, dir: string, memoryMb: number) {
  if (language === 'javascript') {
    return {
      cmd: process.execPath,
      args: [
        '--permission',
        `--allow-fs-read=${file}`,
        `--max-old-space-size=${memoryMb}`,
        '--disallow-code-generation-from-strings',
        '--no-warnings',
        file,
      ],
    };
  }
  return {
    cmd: env.PYTHON_BIN,
    args: ['-I', '-B', PYTHON_BOOT, file],
  };
}

/**
 * Run one program against one stdin.
 */
export async function runCode(opts: RunOptions): Promise<RunResult> {
  const timeoutMs = opts.timeoutMs ?? env.SANDBOX_TIMEOUT_MS;
  const memoryMb = opts.memoryMb ?? env.SANDBOX_MEMORY_MB;

  if (!SUPPORTED_LANGUAGES.includes(opts.language)) {
    return { status: 'sandbox_error', stdout: '', stderr: `Unsupported language: ${opts.language}`, exitCode: null, durationMs: 0 };
  }
  if (Buffer.byteLength(opts.code, 'utf8') > MAX_CODE_BYTES) {
    return { status: 'sandbox_error', stdout: '', stderr: 'Code is too large', exitCode: null, durationMs: 0 };
  }

  await acquire();
  // realpath: on macOS tmpdir() is a symlink, and Node's permission model
  // checks resolved paths.
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), 'siege-run-')));
  try {
    const file = path.join(dir, opts.language === 'javascript' ? 'main.js' : 'main.py');
    await writeFile(file, opts.code, 'utf8');
    const { cmd, args } = buildCommand(opts.language, file, dir, memoryMb);

    return await new Promise<RunResult>((resolve) => {
      const started = process.hrtime.bigint();
      let stdout = '';
      let stderr = '';
      let status: RunStatus = 'ok';
      let settled = false;

      const child = spawn(cmd, args, {
        cwd: dir,
        env: {
          SIEGE_CPU_SECONDS: String(Math.ceil(timeoutMs / 1000)),
          SIEGE_MEMORY_MB: String(memoryMb),
          PYTHONIOENCODING: 'utf-8',
          PYTHONDONTWRITEBYTECODE: '1',
        },
        detached: true, // own process group, so we can kill grandchildren too
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      const killGroup = () => {
        try {
          if (child.pid) process.kill(-child.pid, 'SIGKILL');
        } catch {
          child.kill('SIGKILL');
        }
      };

      const timer = setTimeout(() => {
        status = 'timeout';
        killGroup();
      }, timeoutMs);

      const onData = (which: 'out' | 'err') => (chunk: Buffer) => {
        if (which === 'out') stdout += chunk.toString('utf8');
        else stderr += chunk.toString('utf8');
        if (stdout.length + stderr.length > OUTPUT_LIMIT) {
          status = 'output_limit';
          killGroup();
        }
      };
      child.stdout.on('data', onData('out'));
      child.stderr.on('data', onData('err'));

      const finish = (exitCode: number | null, errMsg?: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const durationMs = Number(process.hrtime.bigint() - started) / 1e6;
        if (errMsg) {
          status = 'sandbox_error';
          stderr += errMsg;
        } else if (status === 'ok' && exitCode !== 0) {
          status = 'runtime_error';
        }
        resolve({
          status,
          stdout: stdout.slice(0, OUTPUT_LIMIT),
          stderr: stderr.slice(0, 4096),
          exitCode,
          durationMs: Math.round(durationMs),
        });
      };

      child.on('error', (err) => finish(null, `Failed to start ${opts.language} runtime: ${err.message}`));
      child.on('close', (code) => finish(code));

      child.stdin.on('error', () => { /* child may exit before reading stdin */ });
      child.stdin.end(opts.stdin ?? '');
    });
  } finally {
    release();
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export function sandboxCapabilities() {
  return {
    languages: SUPPORTED_LANGUAGES,
    nodeNetworkBlocked: NODE_SUPPORTS_NET_PERMISSION,
    timeoutMs: env.SANDBOX_TIMEOUT_MS,
    memoryMb: env.SANDBOX_MEMORY_MB,
    maxParallel: env.SANDBOX_MAX_PARALLEL,
  };
}
