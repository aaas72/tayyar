import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { APP_CONFIG } from '../../core/config/config.module.js';
import type { AppConfig } from '../../core/config/env.js';
import { GitCommandError, GitError, GitOutputTooLargeError, GitTimeoutError, GitUnavailableError } from './git.errors.js';
import { Semaphore } from './semaphore.js';

/**
 * GIT_ENGINE_DESIGN §4.2 rule 2. `upload-archive` is deliberately absent
 * (ADR-033); `hash-object` and `mktree` write the initial README commit
 * (ADR-039); `pack-objects` copies a template's tree (ADR-065 §4);
 * `maintenance`, `fsck` and `count-objects` are the scheduled repository
 * maintenance (GIT_ENGINE_DESIGN §11, ADR-081).
 */
export const GIT_SUBCOMMANDS: ReadonlySet<string> = new Set([
  'maintenance',
  'fsck',
  'count-objects',
  'init',
  'config',
  'rev-parse',
  'rev-list',
  'for-each-ref',
  'show-ref',
  'symbolic-ref',
  'ls-tree',
  'cat-file',
  'log',
  'diff',
  'diff-tree',
  'merge-base',
  'merge-tree',
  'hash-object',
  'mktree',
  'commit-tree',
  'update-ref',
  'tag',
  'check-ref-format',
  'upload-pack',
  'receive-pack',
  'archive',
  'count-objects',
  'fsck',
  'maintenance',
  'bundle',
  'pack-objects',
  'blame',
]);

/** Variables a caller may add to the clean environment: identity, protocol v2, hook context, quarantine objects. */
export const EXTRA_ENV_KEYS: ReadonlySet<string> = new Set([
  'GIT_PROTOCOL',
  'TAYYAR_HOOK_TOKEN',
  'TAYYAR_INTERNAL_API',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_AUTHOR_NAME',
  'GIT_AUTHOR_EMAIL',
  'GIT_AUTHOR_DATE',
  'GIT_COMMITTER_NAME',
  'GIT_COMMITTER_EMAIL',
  'GIT_COMMITTER_DATE',
]);

/** Variables holding paths: each must lie inside the storage root (`:`-separated lists too). */
const PATH_ENV_KEYS: ReadonlySet<string> = new Set(['GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES']);

/** The only commands served to Git clients (ADR-012, ADR-013); `upload-archive` is not one (ADR-033). */
export const TRANSPORT_SUBCOMMANDS: ReadonlySet<string> = new Set(['upload-pack', 'receive-pack']);

/** §4.2 rule 5: no fsmonitor, no transports, no ssh, no arbitrary wants. */
const HARDENING = [
  '-c', 'core.fsmonitor=false',
  '-c', 'protocol.allow=never',
  '-c', 'core.sshCommand=false',
  '-c', 'uploadpack.allowAnySHA1InWant=false',
];

const MIN_VERSION = [2, 45] as const;
const KILL_GRACE_MS = 2_000;
const STDERR_KEEP = 4_096;
const DEFAULT_MAX_OUTPUT = 10 * 1024 * 1024;
const WRITE_CONCURRENCY = 4;
const QUEUE_PER_SLOT = 16;
const ARCHIVE_QUEUE_PER_SLOT = 4;
/**
 * Blame is the same on every installation: no marks for ignored lines (ADR-069 §2).
 * The ignore list itself is dropped by GitReader.blame (`--ignore-revs-file=`), textconv per call.
 */
const BLAME_HARDENING = ['-c', 'blame.markUnblamableLines=false', '-c', 'blame.markIgnoredLines=false'];
/** Git's own gzip: no external compressor runs, whatever a config says (ADR-044 §8). */
const ARCHIVE_HARDENING = ['-c', 'tar.tar.gz.command=git archive gzip', '-c', 'tar.tgz.command=git archive gzip', '-c', 'tar.umask=0022'];

export interface GitRunOptions {
  /** [subcommand, ...flags]; never one string. User values go after `--end-of-options` or `--`. */
  args: readonly string[];
  /** Absolute repository path inside GIT_STORAGE_ROOT (from RepoStorage). */
  gitDir?: string;
  stdin?: Buffer | string;
  timeoutMs?: number;
  maxOutputBytes?: number;
  signal?: AbortSignal;
  extraEnv?: Readonly<Record<string, string>>;
  pool?: 'read' | 'write';
}

export interface GitStreamOptions {
  /** ['upload-pack' | 'receive-pack', ...flags]; the repository path is appended. */
  args: readonly string[];
  /** Absolute repository path inside GIT_STORAGE_ROOT (from RepoStorage). */
  gitDir: string;
  /** Request body, already decompressed. */
  input: Readable;
  /** Receives stdout; not ended here, the caller ends it. */
  output: Writable;
  /** Aborts the process, e.g. when the client disconnects. */
  signal?: AbortSignal;
  extraEnv?: Readonly<Record<string, string>>;
}

export interface GitArchiveOptions {
  /** Absolute repository path inside GIT_STORAGE_ROOT (from RepoStorage). */
  gitDir: string;
  /** Flags after `archive`; the commit goes after `--end-of-options`. */
  args: readonly string[];
  /** New file inside GIT_STORAGE_ROOT; created exclusively, never overwritten. */
  outputPath: string;
  maxBytes: number;
  timeoutMs: number;
}

export interface GitResult {
  stdout: Buffer;
  /** First 4 KiB only; for logs, never for clients (§4.2 rule 10). */
  stderr: string;
  exitCode: number;
}

/**
 * The only way the codebase runs `git` (GIT_ENGINE_DESIGN §4): no shell,
 * absolute binary, allowlisted subcommands, a clean environment, a timeout
 * with SIGTERM then SIGKILL, an output limit and bounded concurrency.
 * `scripts/check-forbidden-apis.mjs` keeps process spawning in this file.
 */
@Injectable()
export class GitRunner implements OnModuleInit {
  private readonly logger = new Logger(GitRunner.name);
  private readonly root: string;
  private readonly home: string;
  private readonly pools: Record<'read' | 'write' | 'transport' | 'archive', Semaphore>;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {
    this.root = resolve(config.GIT_STORAGE_ROOT);
    this.home = join(this.root, 'home');
    this.pools = {
      read: new Semaphore(config.GIT_READ_CONCURRENCY, config.GIT_READ_CONCURRENCY * QUEUE_PER_SLOT),
      write: new Semaphore(WRITE_CONCURRENCY, WRITE_CONCURRENCY * QUEUE_PER_SLOT),
      transport: new Semaphore(config.GIT_TRANSPORT_CONCURRENCY, config.GIT_TRANSPORT_CONCURRENCY * QUEUE_PER_SLOT),
      archive: new Semaphore(config.GIT_ARCHIVE_CONCURRENCY, config.GIT_ARCHIVE_CONCURRENCY * ARCHIVE_QUEUE_PER_SLOT),
    };
  }

  async onModuleInit(): Promise<void> {
    await mkdir(this.home, { recursive: true, mode: 0o700 });
    const version = await this.version();
    const [major, minor] = version;
    if (major < MIN_VERSION[0] || (major === MIN_VERSION[0] && minor < MIN_VERSION[1])) {
      throw new GitError(`git ${version.join('.')} is too old; ${MIN_VERSION.join('.')} or newer is required`);
    }
  }

  /** [major, minor, patch] of the configured binary. */
  async version(): Promise<[number, number, number]> {
    const { stdout, exitCode } = await this.spawnGit(['--version'], {});
    const match = /^git version (\d+)\.(\d+)(?:\.(\d+))?/.exec(stdout.toString('utf8'));
    if (exitCode !== 0 || !match) throw new GitUnavailableError('git --version failed');
    return [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)];
  }

  async run(opts: GitRunOptions): Promise<GitResult> {
    const [subcommand] = opts.args;
    if (subcommand === undefined || !GIT_SUBCOMMANDS.has(subcommand)) {
      throw new GitError(`git subcommand not allowed: ${JSON.stringify(subcommand ?? null)}`);
    }
    const prefix = [...this.pushHardening(subcommand)];
    if (opts.gitDir !== undefined) prefix.push(`--git-dir=${this.insideRoot(opts.gitDir)}`);
    this.checkExtraEnv(opts.extraEnv);
    const release = await this.pools[opts.pool ?? 'read'].acquire();
    try {
      return await this.spawnGit([...HARDENING, ...prefix, ...opts.args], opts);
    } finally {
      release();
    }
  }

  /**
   * Serves a Git client (GIT_ENGINE §4.1 `stream`): `upload-pack` or
   * `receive-pack` on one repository, stdin from the request, stdout to the
   * response. Separate pool; killed after GIT_TRANSPORT_IDLE_TIMEOUT_MS
   * without data either way, or when `signal` aborts. Resolves with the exit
   * code once stdout is drained; rejects on timeout/abort (the caller then
   * drops the connection, a status line may already be out).
   */
  async stream(opts: GitStreamOptions): Promise<{ exitCode: number; stderr: string }> {
    const [subcommand] = opts.args;
    if (subcommand === undefined || !TRANSPORT_SUBCOMMANDS.has(subcommand)) {
      throw new GitError(`transport command not allowed: ${JSON.stringify(subcommand ?? null)}`);
    }
    const gitDir = this.insideRoot(opts.gitDir);
    this.checkExtraEnv(opts.extraEnv);
    const release = await this.pools.transport.acquire();
    try {
      return await this.spawnTransport([...HARDENING, ...this.pushHardening(subcommand), ...opts.args, gitDir], opts);
    } finally {
      release();
    }
  }

  /**
   * `git archive` written to a file (ADR-044 §8), never buffered: own pool
   * (GIT_ARCHIVE_CONCURRENCY), a timeout, a size limit (the process is
   * killed past it) and an exclusive output file inside the storage root.
   * The caller removes the file when this rejects.
   */
  async archive(opts: GitArchiveOptions): Promise<void> {
    const gitDir = this.insideRoot(opts.gitDir);
    const outputPath = this.insideRoot(opts.outputPath);
    const release = await this.pools.archive.acquire();
    try {
      await this.spawnToFile([...HARDENING, ...ARCHIVE_HARDENING, `--git-dir=${gitDir}`, 'archive', ...opts.args], outputPath, opts);
    } finally {
      release();
    }
  }

  /**
   * receive-pack always runs the platform hooks, whatever the repository's
   * own config says (ADR-040 §7), and refuses packs above the push limit.
   * receive.autogc=false: otherwise receive-pack starts a detached
   * `git maintenance run --auto` after every push; the orphan is re-parented
   * to the container's PID 1 and, never reaped, one zombie per push fills
   * pids_limit until no git can start (load test 2026-12, ADR-076).
   */
  private pushHardening(subcommand: string): string[] {
    if (subcommand === 'blame') return [...BLAME_HARDENING];
    if (subcommand !== 'receive-pack') return [];
    return ['-c', `core.hooksPath=${join(this.root, 'hooks')}`, '-c', `receive.maxInputSize=${this.config.GIT_PUSH_MAX_BYTES}`, '-c', 'receive.autogc=false'];
  }

  private insideRoot(path: string): string {
    const full = resolve(path);
    if (!full.startsWith(this.root + sep)) throw new GitError('path outside the storage root');
    return full;
  }

  private checkExtraEnv(extra: Readonly<Record<string, string>> = {}): void {
    for (const [key, value] of Object.entries(extra)) {
      if (!EXTRA_ENV_KEYS.has(key)) throw new GitError(`environment variable not allowed: ${key}`);
      if (/[\0\n]/.test(value)) throw new GitError(`invalid value for ${key}`);
      if (PATH_ENV_KEYS.has(key)) for (const part of value.split(':')) this.insideRoot(part);
    }
  }

  /** §4.2 rule 4: the environment is built from scratch, nothing is inherited. */
  private environment(extra: Readonly<Record<string, string>> = {}): NodeJS.ProcessEnv {
    return {
      PATH: '/usr/bin:/bin',
      HOME: this.home,
      LC_ALL: 'C',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_TERMINAL_PROMPT: '0',
      GIT_LITERAL_PATHSPECS: '1',
      GIT_NO_REPLACE_OBJECTS: '1',
      GIT_ATTR_NOSYSTEM: '1',
      ...extra,
    };
  }

  private spawnGit(argv: string[], opts: Omit<GitRunOptions, 'args'>): Promise<GitResult> {
    const timeoutMs = opts.timeoutMs ?? this.config.GIT_READ_TIMEOUT_MS;
    const maxOutput = opts.maxOutputBytes ?? DEFAULT_MAX_OUTPUT;
    const name = argv.find((a, i) => GIT_SUBCOMMANDS.has(a) && argv[i - 1] !== '-c') ?? argv[0] ?? '';

    return new Promise<GitResult>((resolvePromise, reject) => {
      if (opts.signal?.aborted) {
        reject(new GitError('aborted'));
        return;
      }
      const child = spawn(this.config.GIT_BINARY, argv, {
        shell: false,
        cwd: this.home,
        env: this.environment(opts.extraEnv),
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });

      const chunks: Buffer[] = [];
      let size = 0;
      let stderr = '';
      let failure: GitError | null = null;
      let killTimer: NodeJS.Timeout | undefined;

      const stop = (error: GitError, signal: NodeJS.Signals) => {
        if (failure) return;
        failure = error;
        child.kill(signal);
        if (signal === 'SIGTERM') killTimer = setTimeout(() => child.kill('SIGKILL'), KILL_GRACE_MS);
      };
      const timer = setTimeout(() => stop(new GitTimeoutError(`git ${name} timed out after ${timeoutMs} ms`), 'SIGTERM'), timeoutMs);
      const onAbort = () => stop(new GitError('aborted'), 'SIGTERM');
      opts.signal?.addEventListener('abort', onAbort, { once: true });

      child.stdout.on('data', (chunk: Buffer) => {
        if (failure) return;
        size += chunk.length;
        if (size > maxOutput) {
          stop(new GitOutputTooLargeError(`git ${name} output exceeded ${maxOutput} bytes`), 'SIGKILL');
          return;
        }
        chunks.push(chunk);
      });
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (text: string) => {
        if (stderr.length < STDERR_KEEP) stderr = (stderr + text).slice(0, STDERR_KEEP);
      });
      // The child may exit before reading all of stdin (EPIPE): its exit code tells the story.
      child.stdin.on('error', () => undefined);
      if (opts.stdin !== undefined) child.stdin.end(opts.stdin);
      else child.stdin.end();

      let settled = false;
      const settle = (code: number | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearTimeout(killTimer);
        opts.signal?.removeEventListener('abort', onAbort);
        if (failure) {
          if (!(failure instanceof GitUnavailableError)) {
            this.logger.warn(`${failure.message}${stderr ? `; stderr: ${stderr.slice(0, 512)}` : ''}`);
          }
          reject(failure);
          return;
        }
        resolvePromise({ stdout: Buffer.concat(chunks), stderr, exitCode: code ?? -1 });
      };
      child.on('error', (error: NodeJS.ErrnoException) => {
        failure ??= new GitUnavailableError(`git could not be started (${error.code ?? 'error'})`);
        // A process that never started emits no further events worth waiting for.
        if (child.pid === undefined) settle(null);
      });
      child.on('close', (code) => settle(code));
    });
  }

  private spawnToFile(argv: string[], outputPath: string, opts: { maxBytes: number; timeoutMs: number }): Promise<void> {
    return new Promise<void>((resolvePromise, reject) => {
      const file = createWriteStream(outputPath, { flags: 'wx', mode: 0o600 });
      const child = spawn(this.config.GIT_BINARY, argv, {
        shell: false,
        cwd: this.home,
        env: this.environment(),
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      let size = 0;
      let stderr = '';
      let failure: GitError | null = null;
      let killTimer: NodeJS.Timeout | undefined;
      let exitCode: number | null | undefined;
      let fileClosed = false;

      const stop = (error: GitError, signal: NodeJS.Signals) => {
        if (failure) return;
        failure = error;
        child.kill(signal);
        if (signal === 'SIGTERM') killTimer = setTimeout(() => child.kill('SIGKILL'), KILL_GRACE_MS);
      };
      const timer = setTimeout(() => stop(new GitTimeoutError(`git archive timed out after ${opts.timeoutMs} ms`), 'SIGTERM'), opts.timeoutMs);
      const done = () => {
        if (exitCode === undefined || !fileClosed) return;
        clearTimeout(timer);
        clearTimeout(killTimer);
        if (failure) {
          if (!(failure instanceof GitUnavailableError)) this.logger.warn(`${failure.message}${stderr ? `; stderr: ${stderr.slice(0, 512)}` : ''}`);
          reject(failure);
        } else if (exitCode !== 0) {
          reject(new GitCommandError('archive', exitCode ?? -1));
        } else {
          resolvePromise();
        }
      };

      child.stdout.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > opts.maxBytes) stop(new GitOutputTooLargeError(`git archive output exceeded ${opts.maxBytes} bytes`), 'SIGKILL');
      });
      child.stdout.pipe(file);
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (text: string) => {
        if (stderr.length < STDERR_KEEP) stderr = (stderr + text).slice(0, STDERR_KEEP);
      });
      file.on('error', (error: NodeJS.ErrnoException) => stop(new GitError(`archive output could not be written (${error.code ?? 'error'})`), 'SIGKILL'));
      file.on('close', () => {
        fileClosed = true;
        done();
      });
      child.on('error', (error: NodeJS.ErrnoException) => {
        failure ??= new GitUnavailableError(`git could not be started (${error.code ?? 'error'})`);
        if (child.pid === undefined) {
          exitCode = null;
          file.destroy();
        }
      });
      child.on('close', (code) => {
        exitCode = code;
        done();
      });
    });
  }

  private spawnTransport(argv: string[], opts: GitStreamOptions): Promise<{ exitCode: number; stderr: string }> {
    const idleMs = this.config.GIT_TRANSPORT_IDLE_TIMEOUT_MS;
    const name = opts.args[0] ?? '';
    return new Promise((resolvePromise, reject) => {
      if (opts.signal?.aborted) {
        reject(new GitError('aborted'));
        return;
      }
      const child = spawn(this.config.GIT_BINARY, argv, {
        shell: false,
        cwd: this.home,
        env: this.environment(opts.extraEnv),
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
      let stderr = '';
      let failure: GitError | null = null;
      let killTimer: NodeJS.Timeout | undefined;
      let idleTimer: NodeJS.Timeout | undefined;

      const stop = (error: GitError) => {
        if (failure) return;
        failure = error;
        opts.input.unpipe(child.stdin);
        child.kill('SIGTERM');
        killTimer = setTimeout(() => child.kill('SIGKILL'), KILL_GRACE_MS);
      };
      const touch = () => {
        clearTimeout(idleTimer);
        idleTimer = setTimeout(() => stop(new GitTimeoutError(`git ${name} idle for ${idleMs} ms`)), idleMs);
      };
      touch();
      const onAbort = () => stop(new GitError('aborted'));
      opts.signal?.addEventListener('abort', onAbort, { once: true });

      child.stdin.on('error', () => undefined);
      opts.input.on('data', touch);
      opts.input.on('error', () => stop(new GitError('request body failed')));
      opts.input.pipe(child.stdin);
      child.stdout.on('data', touch);
      child.stdout.pipe(opts.output, { end: false });
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (text: string) => {
        if (stderr.length < STDERR_KEEP) stderr = (stderr + text).slice(0, STDERR_KEEP);
      });

      let settled = false;
      const settle = (code: number | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(idleTimer);
        clearTimeout(killTimer);
        opts.signal?.removeEventListener('abort', onAbort);
        opts.input.off('data', touch);
        if (failure) {
          if (!(failure instanceof GitUnavailableError)) this.logger.warn(`${failure.message}${stderr ? `; stderr: ${stderr.slice(0, 512)}` : ''}`);
          reject(failure);
          return;
        }
        resolvePromise({ exitCode: code ?? -1, stderr });
      };
      child.on('error', (error: NodeJS.ErrnoException) => {
        failure ??= new GitUnavailableError(`git could not be started (${error.code ?? 'error'})`);
        if (child.pid === undefined) settle(null);
      });
      // 'close' fires after stdout has ended, so everything reached `output`'s buffer.
      child.on('close', (code) => settle(code));
    });
  }
}
