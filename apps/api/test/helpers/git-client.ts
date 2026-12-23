import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

/**
 * The real git client for transport tests (GIT_ENGINE §13). Asynchronous:
 * the server under test runs in the same process, a synchronous spawn would
 * block it. The environment is isolated from the developer's git config and
 * credential helpers.
 */
export interface GitClientResult {
  code: number;
  stdout: string;
  stderr: string;
}

const home = mkdtempSync(join(tmpdir(), 'tayyar-client-'));

export function clientEnv(extra: Record<string, string> = {}): Record<string, string> {
  return {
    PATH: '/usr/bin:/bin',
    HOME: home,
    LC_ALL: 'C',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
    GIT_ASKPASS: '/bin/false',
    GIT_AUTHOR_NAME: 'Client Author',
    GIT_AUTHOR_EMAIL: 'client@example.invalid',
    GIT_COMMITTER_NAME: 'Client Author',
    GIT_COMMITTER_EMAIL: 'client@example.invalid',
    ...extra,
  };
}

export function git(args: string[], opts: { cwd?: string; env?: Record<string, string> } = {}): Promise<GitClientResult> {
  return new Promise((resolve, reject) => {
    const child = spawn('/usr/bin/git', ['-c', 'credential.helper=', ...args], {
      cwd: opts.cwd ?? home,
      env: clientEnv(opts.env),
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c: Buffer) => (stdout += c.toString()));
    child.stderr.on('data', (c: Buffer) => (stderr += c.toString()));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code: code ?? -1, stdout, stderr }));
  });
}

/** Like git(), but fails the test with git's stderr on a non-zero exit. */
export async function gitOk(args: string[], opts: { cwd?: string; env?: Record<string, string> } = {}): Promise<string> {
  const result = await git(args, opts);
  if (result.code !== 0) throw new Error(`git ${args.join(' ')} failed (${result.code}): ${result.stderr}`);
  return result.stdout.trim();
}

/** A fresh working directory with one commit per call of commit(). */
export async function workdir(): Promise<{ dir: string; commit: (file: string, content: string, message?: string) => Promise<string> }> {
  const dir = mkdtempSync(join(tmpdir(), 'tayyar-work-'));
  await gitOk(['init', '-q', '-b', 'main', dir]);
  return {
    dir,
    commit: async (file, content, message = `edit ${file}`) => {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), content);
      await gitOk(['add', '--', file], { cwd: dir });
      await gitOk(['commit', '-q', '-m', message], { cwd: dir });
      return gitOk(['rev-parse', 'HEAD'], { cwd: dir });
    },
  };
}
