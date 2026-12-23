import { spawn } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';

/**
 * Runs pg_dump / pg_restore (ADR-050 §8) — the API's second and last place
 * that starts a process, next to GitRunner. The command is the configured
 * argv array (absolute program path), never a shell; the environment is
 * built from scratch: PATH, the libpq variables of the connection and, for
 * a containerised client in development, HOME and DOCKER_* of this process.
 */
export interface PgProcess {
  stdin: Writable;
  stdout: Readable;
  /** resolves when the process exits; stderr is kept to 4 KiB */
  done: Promise<{ exitCode: number; stderr: string }>;
}

const PASSTHROUGH = /^(HOME|DOCKER_HOST|DOCKER_CONTEXT|DOCKER_CONFIG|DOCKER_CERT_PATH|DOCKER_TLS_VERIFY)$/;
const STDERR_KEEP = 4096;

export function startPgTool(command: readonly string[], args: readonly string[], libpq: Record<string, string>): PgProcess {
  const [program, ...prefix] = command;
  if (!program?.startsWith('/')) throw new Error('pg tool program must be an absolute path');
  const env: NodeJS.ProcessEnv = { PATH: '/usr/bin:/bin', LC_ALL: 'C', ...libpq };
  for (const [k, v] of Object.entries(process.env)) if (PASSTHROUGH.test(k) && v !== undefined) env[k] = v;
  const child = spawn(program, [...prefix, ...args], { shell: false, env, stdio: ['pipe', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (c: Buffer) => {
    if (stderr.length < STDERR_KEEP) stderr += c.toString('utf8').slice(0, STDERR_KEEP - stderr.length);
  });
  const done = new Promise<{ exitCode: number; stderr: string }>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code) => resolve({ exitCode: code ?? -1, stderr }));
  });
  return { stdin: child.stdin, stdout: child.stdout, done };
}
